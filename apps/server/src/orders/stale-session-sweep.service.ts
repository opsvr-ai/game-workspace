// craftsman-ignore: TS001,TS003
import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WsGateway } from '../ws/ws.gateway';
import { logger } from '../common/logger';

/**
 * 清理长期挂着的 ACTIVE 服务会话。
 * 例如陪玩结束服务时客户端异常、断网、忘记点结束，导致状态一直 BUSY，
 * 后续急单只推送给 AVAILABLE，这些人就永远看不到新订单。
 */
@Injectable()
export class StaleSessionSweepService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wsGateway: WsGateway,
  ) {}

  onModuleInit(): void {
    setInterval(() => this.tick().catch(() => {}), 5 * 60 * 1000);
    setTimeout(() => this.tick().catch(() => {}), 30 * 1000);
    // 抢到 / 确认了但一直没开始的单，单独快扫：每小时清一次，避免白天高峰期卡住下一单。
    setInterval(() => this.cleanupStaleUnstarted().catch(() => {}), 60 * 1000);
    setTimeout(() => this.cleanupStaleUnstarted().catch(() => {}), 10 * 1000);
  }

  /**
   * 根治「抢到单 / 确认单但一直没开始服务」残留：
   *  - 这些单没有真正开始过（没有任何 startedAt 的会话），却会占着陪玩的待开始列表、反复提醒“有订单未完成”；
   *  - 之前只有再建新单时才顺手作废，且不会被定时清扫；陪玩点另外一张单开始，就可能被旧单挡住。
   * 现在服务端每 60 秒清理超时未开始的单（默认 2 小时，可用 service.stale_unstarted_hours 配置），
   * 同时删掉半截的“已建但 startedAt 为空”的 ACTIVE 会话，让待开始列表和提醒都恢复干净。
   * 真实已开始的服务会话不受影响（只清 startedAt IS NULL 的）。
   */
  async cleanupStaleUnstarted(): Promise<void> {
    const cfg = await this.prisma.systemConfig.findUnique({
      where: { key: 'service.stale_unstarted_hours' },
    }).catch(() => null);
    const rawHours = Number((cfg?.value as any) ?? 2);
    const maxHours = Number.isFinite(rawHours) && rawHours > 0 ? rawHours : 2;
    const cutoff = new Date(Date.now() - maxHours * 3600 * 1000);

    // 1) 清掉半截会话：ACTIVE 但从未 startedAt，超时即删（这类会话不计时、不产生业绩）。
    const orphanSessions = await this.prisma.orderSession.findMany({
      where: { status: 'ACTIVE', startedAt: null, createdAt: { lt: cutoff } },
      select: { id: true, parentOrderId: true },
      take: 1000,
    });
    if (orphanSessions.length) {
      await this.prisma.orderSession.deleteMany({
        where: { id: { in: orphanSessions.map((s) => s.id) }, status: 'ACTIVE', startedAt: null },
      }).catch(() => {});
      logger.warn('Stale unstarted sessions auto-removed', { count: orphanSessions.length });
    }

    // 2) 取消超过阈值仍没有任何“已开始会话”的 GRABBED / CONFIRMED 单，释放陪玩待办与提醒。
    const staleOrders = await this.prisma.order.findMany({
      where: {
        status: { in: ['GRABBED', 'CONFIRMED'] },
        companionId: { not: null },
        refundedAt: null,
        outcome: null,
        createdAt: { lt: cutoff },
        // 预约单还没到预约时间的不能清；过了预约时间仍未开始的才按超时处理。
        OR: [{ scheduledAt: null }, { scheduledAt: { lte: new Date() } }],
        sessions: { none: { startedAt: { not: null } } },
      },
      select: { id: true, orderCode: true, studioId: true, companionId: true, coCompanionId: true, notes: true },
      take: 500,
    });
    for (const o of staleOrders) {
      // 先删它名下剩余的未开始 ACTIVE 会话，再作废订单；用条件更新防并发重复处理。
      await this.prisma.orderSession.deleteMany({
        where: { parentOrderId: o.id, status: 'ACTIVE', startedAt: null },
      }).catch(() => {});
      const upd = await this.prisma.order.updateMany({
        where: { id: o.id, status: { in: ['GRABBED', 'CONFIRMED'] } },
        data: {
          status: 'CANCELLED',
          notes: `${o.notes ? `${o.notes}；` : ''}超过 ${maxHours} 小时未开始服务，系统自动作废（原单号 ${o.orderCode || ''}）`,
        },
      }).catch(() => ({ count: 0 }));
      if (!upd.count) continue;
      const ids = [o.companionId, o.coCompanionId].filter(Boolean) as string[];
      for (const companionId of ids) {
        await this.releaseCompanion(companionId, o.id, o.studioId || '');
      }
      logger.warn('Stale unstarted order auto-cancelled', {
        orderId: o.id, orderCode: o.orderCode || '', companionId: o.companionId, ageHours: maxHours,
      });
    }
  }

  async tick(): Promise<void> {
    const cfg = await this.prisma.systemConfig.findUnique({
      where: { key: 'service.stale_session_hours' },
    });
    const maxHours = Number(cfg?.value ?? 24);
    if (!Number.isFinite(maxHours) || maxHours <= 0) return;
    const cutoff = new Date(Date.now() - maxHours * 3600 * 1000);

    const sessions = await this.prisma.orderSession.findMany({
      where: {
        status: 'ACTIVE',
        startedAt: { not: null, lt: cutoff },
      },
      select: {
        id: true,
        companionId: true,
        coCompanionId: true,
        startedAt: true,
        totalPausedSec: true,
        parentOrder: { select: { studioId: true, orderCode: true } },
      },
    });

    for (const s of sessions) {
      await this.prisma.orderSession
        .update({
          where: { id: s.id },
          data: { status: 'DONE', endedAt: new Date() },
        })
        .catch(() => {});

      const ids = [s.companionId, s.coCompanionId].filter(Boolean) as string[];
      for (const companionId of ids) {
        await this.releaseCompanion(companionId, s.id, s.parentOrder?.studioId || '');
      }

      logger.warn('Stale active session auto-ended', {
        sessionId: s.id,
        orderCode: s.parentOrder?.orderCode || '',
        startedAt: s.startedAt,
        pausedSec: s.totalPausedSec,
        companionId: s.companionId,
        coCompanionId: s.coCompanionId,
      });
    }
  }

  private async releaseCompanion(companionId: string, endedSessionId: string, studioId: string): Promise<void> {
    const stillActive = await this.prisma.orderSession.count({
      where: {
        id: { not: endedSessionId },
        status: 'ACTIVE',
        startedAt: { not: null },
        OR: [{ companionId }, { coCompanionId: companionId }],
      },
    });
    if (stillActive > 0) return;

    const companion = await this.prisma.companion.findUnique({
      where: { id: companionId },
      select: { id: true, status: true, pc: { select: { lastHeartbeat: true } } },
    });
    if (!companion || companion.status !== 'BUSY') return;

    const stale = new Date(Date.now() - 3 * 60 * 1000);
    const recent = companion.pc?.lastHeartbeat && companion.pc.lastHeartbeat >= stale;
    const nextStatus = recent ? 'AVAILABLE' : 'OFFLINE';
    await this.prisma.companion.update({
      where: { id: companionId },
      data: { status: nextStatus },
    }).catch(() => {});

    if (studioId) {
      this.wsGateway.broadcastToStudio(studioId, 'status:broadcast', {
        companionId,
        status: nextStatus,
      });
    }
  }
}
