import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { resolveConfigsRaw } from '../common/studio-config';
import { actorOfStudio, scopeWhere } from '../common/scope';
import { businessDayKey } from '../common/business-day';

@Injectable()
export class BattleScreenshotsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(params: {
    studioId: string;
    companionId: string;
    customerId?: string | null;
    images: string[];
  }) {
    if (!params.images || params.images.length < 3) {
      throw new BadRequestException('最少上传 3 张战绩图为一组');
    }
    if (params.customerId) {
      // 校验客户属于同一工作室（且归属该陪玩，避免乱挂客户）
      const customer = await this.prisma.customer.findUnique({
        where: { id: params.customerId },
        select: { studioId: true, companionId: true },
      });
      if (!customer || customer.studioId !== params.studioId) {
        throw new BadRequestException('客户不存在或不属于当前工作室');
      }
      if (customer.companionId && customer.companionId !== params.companionId) {
        throw new ForbiddenException('只能关联属于自己的客户');
      }
    }
    return this.prisma.battleScreenshot.create({
      data: {
        studioId: params.studioId,
        companionId: params.companionId,
        customerId: params.customerId || null,
        images: params.images,
        imageStatuses: params.images.map(() => 'PENDING'),
        status: 'PENDING',
      },
    });
  }

  async listMine(companionId: string) {
    return this.prisma.battleScreenshot.findMany({
      where: { companionId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listAll(studioId: string, status?: string) {
    return this.prisma.battleScreenshot.findMany({
      // 统一作用域：严格本店（没有店就一条都不给，老代码 `{ studioId }` 的 null 语义不变）
      where: {
        ...scopeWhere(actorOfStudio(studioId, 'ADMIN')),
        ...(status && status !== 'ALL' ? { status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        companion: { include: { user: { select: { username: true, displayName: true, avatar: true } } } },
        customer: { select: { customerCode: true, wechatId: true } },
        reviewedBy: { select: { username: true, displayName: true } },
      },
    });
  }

  async review(
    id: string,
    reviewerUserId: string,
    action: 'approve' | 'reject',
    note?: string,
    reviewer?: { role?: string; studioId?: string | null },
  ) {
    const item = await this.prisma.battleScreenshot.findUnique({ where: { id } });
    if (!item) throw new NotFoundException('记录不存在');
    // 客服也能采纳 / 驳回（老板 2026-10-09）—— 但他们只动得了本店的图：
    // 没有这道锁，任何客服账号拿到别家的记录 id 就能给人加分 / 驳回。
    if (reviewer && reviewer.role !== 'OWNER' && reviewer.studioId && item.studioId !== reviewer.studioId) {
      throw new ForbiddenException('无权处理其他工作室的战绩图');
    }
    if (item.status !== 'PENDING') throw new BadRequestException('该记录已处理');

    const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
    // 原子抢占：两个人同时点采纳时，只有第一个 updateMany 能命中 PENDING；
    // 第二个 count=0 直接报「已处理」，不会重复加综合分。
    const updated = await this.prisma.battleScreenshot.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status,
        reviewedById: reviewerUserId,
        reviewedAt: new Date(),
        note: note || undefined,
      },
    });
    if (updated.count === 0) throw new BadRequestException('该记录已处理');

    let bonusApplied = 0;
    if (action === 'approve') {
      // 采纳后给陪玩综合分加分（每采纳一组 +1 分，可通过配置调整）。
      const bonus = await this.getBonusPerApproval(item.studioId);
      bonusApplied = bonus;
      await this.prisma.companion.update({
        where: { id: item.companionId },
        data: { bonusScore: { increment: bonus } },
      }).catch(() => {});
    }

    // 带上 companionId / 加分值，控制器要拿它给陪玩本人推「审核结果」实时提示。
    return {
      id,
      status,
      companionId: item.companionId,
      studioId: item.studioId,
      bonus: bonusApplied,
    };
  }

  async reviewImage(
    id: string,
    index: number,
    reviewerUserId: string,
    action: 'approve' | 'reject',
    note?: string,
    reviewer?: { role?: string; studioId?: string | null },
  ) {
    const item = await this.prisma.battleScreenshot.findUnique({ where: { id } });
    if (!item) throw new NotFoundException('记录不存在');
    if (reviewer && reviewer.role !== 'OWNER' && reviewer.studioId && item.studioId !== reviewer.studioId) {
      throw new ForbiddenException('无权处理其他工作室的战绩图');
    }
    if (!Number.isInteger(index) || index < 0 || index >= item.images.length) {
      throw new BadRequestException('图片序号不正确');
    }
    const statuses = Array.isArray(item.imageStatuses)
      ? [...(item.imageStatuses as string[])]
      : item.images.map(() => 'PENDING');
    if (statuses[index] && statuses[index] !== 'PENDING') {
      throw new BadRequestException('这张图已经处理过');
    }
    statuses[index] = action === 'approve' ? 'APPROVED' : 'REJECTED';
    const groupStatus = statuses.every((v) => v === 'APPROVED')
      ? 'APPROVED'
      : statuses.every((v) => v === 'REJECTED')
        ? 'REJECTED'
        : 'PARTIAL';
    await this.prisma.battleScreenshot.update({
      where: { id },
      data: {
        imageStatuses: statuses,
        status: groupStatus,
        reviewedById: reviewerUserId,
        reviewedAt: new Date(),
        note: note || item.note || undefined,
      },
    });
    return { id, status: groupStatus, imageStatuses: statuses, companionId: item.companionId, studioId: item.studioId };
  }

  async materialPoints(companionId: string) {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const dayKey = businessDayKey(now);
    const [items, monthLogs, todayLogs] = await Promise.all([
      this.prisma.battleScreenshot.findMany({
        where: { companionId, createdAt: { gte: monthStart } },
        select: { images: true, imageStatuses: true, status: true },
      }),
      this.prisma.companionQuotaLog.count({
        where: { companionId, reason: 'MATERIAL', createdAt: { gte: monthStart } },
      }),
      this.prisma.companionQuotaLog.count({
        where: { companionId, reason: 'MATERIAL', dayKey },
      }),
    ]);
    let approved = 0;
    for (const item of items) {
      const statuses = Array.isArray(item.imageStatuses) ? (item.imageStatuses as string[]) : [];
      if (statuses.length) approved += statuses.filter((s) => s === 'APPROVED').length;
      else if (item.status === 'APPROVED') approved += item.images.length;
    }
    const points = Math.max(0, approved - monthLogs * 6);
    return { approved, used: monthLogs * 6, points, exchanges: monthLogs, todayExchanges: todayLogs, dayKey };
  }

  async exchangeQuota(companionId: string, studioId: string | null) {
    const info = await this.materialPoints(companionId);
    if (info.todayExchanges >= 2) throw new BadRequestException('今天最多兑换 2 个名额');
    if (info.points < 6) throw new BadRequestException(`素材分不足，还差 ${6 - info.points} 分`);
    await this.prisma.$transaction([
      this.prisma.companionQuotaLog.create({
        data: {
          companionId,
          studioId,
          delta: 1,
          reason: 'MATERIAL',
          note: '6 素材分兑换 1 个抢单名额',
          dayKey: info.dayKey,
        },
      }),
      this.prisma.companion.update({
        where: { id: companionId },
        data: { quotaBalance: { increment: 1 } },
      }),
    ]);
    return this.materialPoints(companionId);
  }

  private async getBonusPerApproval(studioId?: string | null): Promise<number> {
    const scoped = await resolveConfigsRaw(this.prisma, studioId ?? null, [
      'excellence.battle_screenshot_bonus',
    ]);
    const v = Number(scoped['excellence.battle_screenshot_bonus'] ?? 1);
    return Number.isFinite(v) && v > 0 ? v : 1;
  }
}
