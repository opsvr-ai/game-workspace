// craftsman-ignore: TS001,TS002,TS003
import { Injectable, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { businessDayOf } from '../common/business-day';
import { CompanionQuotaService } from '../orders/companion-quota.service';
import { UserRole } from '@chunlv/shared';
import { resolveConfigsRaw } from '../common/studio-config';
import { actorOfStudio, scopeWhere } from '../common/scope';

interface AuthUser {
  id: string;
  username: string;
  role: UserRole;
  studioId: string | null;
  companionId?: string;
}

const CONTACT_RESULTS = ['NOW', 'RESCHEDULE', 'REJECT', 'NO_REPLY', 'DELETED', 'DONGGU', 'REFUND'];
const TRACK_TYPES = ['TEXT', 'IMAGE', 'TEXT_IMAGE'];

@Injectable()
export class CustomerTrackingService {
  constructor(
    private prisma: PrismaService,
    private readonly quota: CompanionQuotaService,
  ) {}

  async registerContact(user: AuthUser, dto: any) {
    const companionId = user.companionId ?? dto.companionId;
    if (!companionId) throw new ForbiddenException('缺少陪玩标识');
    if (!CONTACT_RESULTS.includes(dto.result)) throw new ForbiddenException('无效联系结果');

    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('客户不存在');

    return this.prisma.customerContact.create({
      data: {
        studioId: customer.studioId,
        companionId,
        customerId: dto.customerId,
        orderId: dto.orderId ?? null,
        result: dto.result,
        evidenceUrl: dto.evidenceUrl ?? null,
        note: dto.note ?? null,
      },
    });
  }

  async getStatus(user: AuthUser) {
    const companionId = user.companionId;
    if (!companionId) throw new ForbiddenException('仅陪玩可查看抢单状态');

    // 抢单资格：老板 2026-09-20 起只看「每日立即打名额」，
    // 原来的「业绩门槛」已删除；成功率门槛保留但默认关闭（线上没配置时不再误报受限）。
    const keys = ['pool.success_rate_gate_enabled', 'pool.success_rate_gate_threshold'];
    const cfg = await resolveConfigsRaw(this.prisma, user.studioId ?? null, keys);

    const bool = (k: string, def: boolean) => (cfg[k] === undefined ? def : cfg[k] === true || cfg[k] === 'true');
    const num = (k: string, def: number) => {
      const v = cfg[k];
      return typeof v === 'number' && Number.isFinite(v) ? v : def;
    };

    const day = businessDayOf(new Date());
    const next = new Date(day);
    next.setDate(next.getDate() + 1);

    const todayValid = await this.prisma.customerContact.count({
      where: { companionId, result: 'NOW', createdAt: { gte: day, lt: next } },
    });

    const success = await this.computeSuccess(companionId);
    const successEnabled = bool('pool.success_rate_gate_enabled', false);
    const successThreshold = num('pool.success_rate_gate_threshold', 90);

    const quota = await this.quota.status(companionId);

    const reasons: string[] = [];
    if (successEnabled && success.sum < successThreshold) {
      reasons.push(`综合成功率 ${success.sum}% 低于 ${successThreshold}%`);
    }
    if (quota.remaining <= 0) {
      reasons.push(`今天的「立即打」名额用完了（${quota.tier} 每天 ${quota.dailyLimit} 个），明天自动补`);
    }

    return {
      config: { successEnabled, successThreshold },
      quota,
      todayValidCustomers: todayValid,
      success,
      allowed: reasons.length === 0,
      reasons,
    };
  }

  async computeSuccess(companionId: string) {
    const orders = await this.prisma.order.findMany({
      where: { companionId, status: { not: 'CANCELLED' } },
      select: { type: true, status: true },
    });
    const total = orders.length;
    const renew = orders.filter((o) => o.type === 'RENEW').length;
    const repurchase = orders.filter((o) => o.type === 'REPURCHASE').length;
    const newOrders = orders.filter((o) => o.type === 'NEW');
    const newDone = newOrders.filter((o) => o.status === 'DONE').length;
    const renewRate = total > 0 ? Math.round((renew / total) * 100) : 0;
    const repurchaseRate = total > 0 ? Math.round((repurchase / total) * 100) : 0;
    const firstSuccessRate = newOrders.length > 0 ? Math.round((newDone / newOrders.length) * 100) : 0;
    return { renewRate, repurchaseRate, firstSuccessRate, sum: renewRate + repurchaseRate + firstSuccessRate };
  }

  async addTrack(user: AuthUser, dto: any) {
    const companionId = user.companionId ?? dto.companionId;
    if (!companionId) throw new ForbiddenException('缺少陪玩标识');
    if (!TRACK_TYPES.includes(dto.type)) throw new ForbiddenException('无效追踪类型');

    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('客户不存在');

    return this.prisma.customerTrack.create({
      data: {
        studioId: customer.studioId,
        companionId,
        customerId: dto.customerId,
        type: dto.type,
        content: dto.content ?? null,
        images: dto.images ?? [],
      },
    });
  }

  async listTracks(user: AuthUser, customerId?: string) {
    const where: any = {};
    if (customerId) where.customerId = customerId;
    if (user.companionId) {
      where.companionId = user.companionId;
    } else if (user.studioId) {
      // 统一作用域：本店（值确定非空，等价于老的 `where.studioId = user.studioId`）
      Object.assign(where, scopeWhere(actorOfStudio(user.studioId)));
    }
    return this.prisma.customerTrack.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        companion: { include: { user: { select: { username: true, displayName: true } } } },
        customer: { select: { id: true, wechatId: true } },
      },
    });
  }

  async listReminders(user: AuthUser) {
    const where: any = { isDeletedByCustomer: false, totalSpent: { lte: 0 } };
    if (user.companionId) {
      where.companionId = user.companionId;
    } else if (user.studioId) {
      // 统一作用域：本店
      Object.assign(where, scopeWhere(actorOfStudio(user.studioId)));
    }
    return this.prisma.customer.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      include: {
        companion: { include: { user: { select: { username: true, displayName: true } } } },
        contacts: { orderBy: { createdAt: 'desc' }, take: 1 },
        tracks: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
  }

  /** 客户全链路轨迹：把进入系统、派单/重派、抢单、服务、联系、资金等按时间串联成一条时间线。 */
  async getJourney(user: AuthUser, customerId: string) {
    const where: any = { id: customerId };
    if (user.role !== 'OWNER' && user.studioId) {
      // 统一作用域：本店（老板不传店 = 全站，跟老逻辑一致）
      Object.assign(where, scopeWhere(actorOfStudio(user.studioId)));
    }

    const customer = await this.prisma.customer.findUnique({
      where,
      include: {
        companion: { include: { user: { select: { username: true, displayName: true } } } },
        orders: {
          orderBy: { createdAt: 'asc' },
          include: {
            companion: { include: { user: { select: { username: true, displayName: true, resignedAt: true } } } },
            csUser: { select: { username: true, displayName: true } },
            sessions: { orderBy: { seq: 'asc' }, include: { companion: { include: { user: { select: { username: true } } } } } },
            moneyFlows: { orderBy: { createdAt: 'asc' } },
          },
        },
        contacts: { orderBy: { createdAt: 'asc' }, include: { companion: { include: { user: { select: { username: true } } } } } },
        tracks: { orderBy: { createdAt: 'asc' }, include: { companion: { include: { user: { select: { username: true } } } } } },
      },
    });
    if (!customer) throw new NotFoundException('客户不存在');
    const orderIds = customer.orders.map((o) => o.id);
    const supplementRows = orderIds.length
      ? await this.prisma.supplementRequest.findMany({
          where: { orderId: { in: orderIds } },
          orderBy: { createdAt: 'asc' },
        })
      : [];

    const events: Array<{ at: string; type: string; label: string; detail?: string }> = [];
    const push = (at: Date | string | null | undefined, type: string, label: string, detail?: string) => {
      if (!at) return;
      const t = new Date(at);
      if (Number.isNaN(t.getTime())) return;
      events.push({ at: t.toISOString(), type, label, detail });
    };

    push(customer.createdAt, 'CUSTOMER', '客户进入系统', customer.wechatId || customer.customerCode || '');

    const contactLabel: Record<string, string> = {
      NOW: '现在打', RESCHEDULE: '改天', REJECT: '不同意', NO_REPLY: '未回复', DELETED: '已删除', DONGGU: '存单', REFUND: '退款',
    };

    for (const o of customer.orders) {
      const cf = (o.customFields as any) || {};
      const csName = o.csUser?.displayName || o.csUser?.username || '';
      push(
        o.createdAt,
        cf.directAdd === true ? '客户录入工作微信' : '订单发布',
        [csName, cf.csWorkWechatName ? `工作微信 ${cf.csWorkWechatName}` : ''].filter(Boolean).join(' · '),
      );
      if (cf.csContactAt) {
        const contactMap: Record<string, string> = { added: '添加成功', failed: '添加失败', pending: '待添加', dispatched: '已派单' };
        push(cf.csContactAt, contactMap[String(o.contactStatus)] || '记录添加情况', '');
      }
      for (const d of cf.dispatchHistory || []) {
        push(d.at, d.action === 'REDISPATCH' ? 'REDISPATCH' : 'DISPATCH', d.action === 'REDISPATCH' ? '重新派单' : '派单', `${o.gameName} · ¥${o.amount}`);
      }
      if (o.grabbedAt) {
        const name = o.companion?.user?.displayName || o.companion?.user?.username || '陪玩';
        push(o.grabbedAt, 'GRAB', '陪玩抢单', `${name} · ${o.gameName}`);
      }
      if (o.status === 'DONE') {
        push(o.updatedAt || o.createdAt, 'DONE', '订单完成', `${o.gameName} · ¥${o.amount}`);
      } else if (o.status === 'CANCELLED') {
        const isRefund = (o.notes || '').includes('退款');
        push(o.updatedAt || o.createdAt, isRefund ? 'REFUND' : 'CANCEL', isRefund ? '退款' : '取消订单', o.notes || '');
      } else if (o.status === 'DEPOSITED') {
        push(o.updatedAt || o.createdAt, 'DEPOSIT', '存单', `¥${o.amount}`);
      }
      for (const s of o.sessions) {
        if (s.startedAt) push(s.startedAt, 'SERVICE_START', '开始服务', `${o.gameName} · ${s.duration || 1}h`);
        if (s.endedAt) push(s.endedAt, 'SERVICE_END', '结束服务', `${o.gameName}`);
      }
      for (const mf of o.moneyFlows) {
        push(mf.createdAt, 'MONEY', mf.direction === 'IN' ? '资金转入' : '资金转出', `¥${mf.amount} · ${mf.counterpart || ''}`);
      }
    }

    for (const s of supplementRows) {
      const kind = s.type === 'REFUND' ? '退单申请' : '补单申请';
      const statusLabel: Record<string, string> = { PENDING: '待审核', APPROVED: '已通过', REJECTED: '已驳回' };
      push(s.createdAt, s.type === 'REFUND' ? 'REFUND' : 'SUPPLEMENT', `${kind} · ${statusLabel[s.status] || s.status}`, s.reason || '');
    }
    for (const o of customer.orders) {
      if (o.refundedAt) push(o.refundedAt, 'REFUND', '退单', o.refundReason || '');
    }

    for (const c of customer.contacts) {
      const name = c.companion?.user?.username || '陪玩';
      push(c.createdAt, 'CONTACT', `联系结果：${contactLabel[c.result] || c.result}`, `${name}${c.note ? ' · ' + c.note : ''}`);
    }

    for (const t of customer.tracks) {
      const name = t.companion?.user?.username || '';
      push(t.createdAt, 'TRACK', '追踪记录', `${name}${t.content ? ' · ' + t.content : ''}`);
    }

    events.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());

    return {
      customer: {
        id: customer.id,
        wechatId: customer.wechatId,
        customerCode: customer.customerCode,
        status: customer.status,
        totalSpent: customer.totalSpent,
        companion: customer.companion?.user?.displayName || customer.companion?.user?.username || null,
      },
      events,
    };
  }

  async submitDeleteRequest(user: AuthUser, dto: any) {
    const companionId = user.companionId ?? dto.companionId;
    if (!companionId) throw new ForbiddenException('缺少陪玩标识');
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('客户不存在');

    const existing = await this.prisma.deletionRequest.findFirst({
      where: { companionId, targetType: 'CUSTOMER', targetId: dto.customerId, status: 'PENDING' },
    });
    if (existing) return existing;

    return this.prisma.deletionRequest.create({
      data: {
        studioId: customer.studioId,
        companionId,
        targetType: 'CUSTOMER',
        targetId: dto.customerId,
        customerId: dto.customerId,
        reason: dto.reason ?? null,
        evidenceUrl: dto.evidenceUrl ?? null,
      },
    });
  }

  /**
   * 陪玩申请删掉自己发的一条聊天消息（老板 2026-10-11：陪玩端不留任何直接删除按钮）。
   * 以前 2 分钟内点「撤回」就当场删了；现在一律走申请 —— 客服 / 店长 / 老板点头才真的删，
   * 原消息内容快照进 payload，审核页看得到原文，留痕也查得到「删了什么」。
   */
  async submitMessageDeleteRequest(user: AuthUser, dto: any) {
    const companionId = user.companionId ?? dto.companionId;
    if (!companionId) throw new ForbiddenException('缺少陪玩标识');
    const roomId = dto.roomId;
    const messageId = dto.messageId;
    if (!roomId || !messageId) throw new ForbiddenException('缺少要删除的消息');

    const msg = await this.prisma.chatMessageV3.findUnique({ where: { id: messageId } });
    if (!msg || msg.roomId !== roomId) throw new NotFoundException('消息不存在');
    if (msg.senderId !== user.id) throw new ForbiddenException('只能申请删除自己发的消息');
    if (msg.deletedAt) throw new ForbiddenException('这条消息已经删掉了');

    const reason = String(dto.reason ?? '').trim();
    if (!reason) throw new ForbiddenException('请填写申请删除的原因');

    const room = await this.prisma.chatRoom.findUnique({ where: { id: roomId } });
    const studioId = user.studioId || room?.studioId;
    if (!studioId) throw new ForbiddenException('缺少店铺标识');

    const existing = await this.prisma.deletionRequest.findFirst({
      where: { companionId, targetType: 'CHAT_MESSAGE', targetId: messageId, status: 'PENDING' },
    });
    if (existing) return existing;

    const sender = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { displayName: true, username: true },
    });
    return this.prisma.deletionRequest.create({
      data: {
        studioId,
        companionId,
        targetType: 'CHAT_MESSAGE',
        targetId: messageId,
        reason,
        evidenceUrl: dto.evidenceUrl ?? null,
        payload: {
          roomId,
          text: msg.content ?? '',
          senderId: msg.senderId,
          senderName: sender?.displayName || sender?.username || '',
          sentAt: msg.createdAt.toISOString(),
        },
      },
    });
  }

  async listDeleteRequests(user: AuthUser, status?: string) {
    const where: any = {};
    if (status) where.status = status;
    if (user.companionId) {
      where.companionId = user.companionId;
    } else if (user.studioId) {
      // 统一作用域：本店
      Object.assign(where, scopeWhere(actorOfStudio(user.studioId)));
    }
    return this.prisma.deletionRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        companion: { include: { user: { select: { username: true, displayName: true } } } },
        customer: { select: { id: true, wechatId: true } },
        reviewer: { select: { username: true, displayName: true } },
      },
    });
  }

  async reviewDeleteRequest(user: AuthUser, id: string, approve: boolean, rejectReason?: string) {
    const request = await this.prisma.deletionRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException('删除申请不存在');

    const updated = await this.prisma.deletionRequest.update({
      where: { id },
      data: {
        status: approve ? 'APPROVED' : 'REJECTED',
        reviewedById: user.id,
        reviewedAt: new Date(),
        rejectReason: approve ? null : rejectReason ?? null,
      },
    });

    const payload: any = (request.payload as any) ?? {};
    if (request.targetType === 'CHAT_MESSAGE') {
      if (approve && request.targetId) {
        await this.prisma.chatMessageV3
          .update({ where: { id: request.targetId }, data: { deletedAt: new Date() } })
          .catch(() => {});
      }
      // 留痕：批没批都写进聊天审计日志（老板 2026-10-11：删除必须记录在案、可追责）
      await this.prisma.chatAuditLog
        .create({
          data: {
            roomId: payload.roomId || '',
            userId: user.id,
            action: approve ? 'DELETE' : 'DELETE_REJECTED',
            metadata: {
              messageId: request.targetId,
              requestId: request.id,
              requestedBy: request.companionId,
              approved: approve,
              rejectReason: approve ? null : rejectReason ?? null,
              text: payload.text ?? null,
            },
          },
        })
        .catch(() => {});
    } else if (approve && request.customerId) {
      await this.prisma.customer.update({
        where: { id: request.customerId },
        data: { isDeletedByCustomer: true },
      });
    }
    return updated;
  }

  async getKpi(user: AuthUser) {
    const studioWhere: any = scopeWhere(actorOfStudio(user.studioId));
    const [totalCustomers, consumedCustomers, retainedCustomers, trackedRecent, noReply, deletePending, notConsumed, trackedTimelyCustomers] =
      await Promise.all([
        this.prisma.customer.count({ where: studioWhere }),
        this.prisma.customer.count({ where: { ...studioWhere, totalSpent: { gt: 0 } } }),
        this.prisma.customer.count({ where: { ...studioWhere, isDeletedByCustomer: false } }),
        this.prisma.customerTrack.count({
          where: { ...studioWhere, createdAt: { gte: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) } },
        }),
        this.prisma.customerContact.count({ where: { ...studioWhere, result: 'NO_REPLY' } }),
        this.prisma.deletionRequest.count({
          where: { ...studioWhere, status: 'PENDING', targetType: 'CUSTOMER' },
        }),
        this.prisma.customer.count({ where: { ...studioWhere, totalSpent: { lte: 0 }, isDeletedByCustomer: false } }),
        this.prisma.customerTrack.findMany({
          where: { ...studioWhere, createdAt: { gte: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) } },
          distinct: ['customerId'],
          select: { customerId: true },
        }),
      ]);

    return {
      totalCustomers,
      consumedCustomers,
      retainedCustomers,
      retentionRate: totalCustomers > 0 ? Math.round((retainedCustomers / totalCustomers) * 100) : 0,
      conversionRate: totalCustomers > 0 ? Math.round((consumedCustomers / totalCustomers) * 100) : 0,
      trackedRecentCount: trackedRecent,
      trackingTimelyRate: notConsumed > 0 ? Math.round((trackedTimelyCustomers.length / notConsumed) * 100) : 0,
      responseRiskCount: noReply + deletePending,
    };
  }

  async listAnomalies(user: AuthUser) {
    const studioWhere: any = scopeWhere(actorOfStudio(user.studioId));
    const keys = ['anomaly.spend_drop_percent', 'anomaly.revenue_drop_percent', 'anomaly.hours_drop_percent'];
    const cfg = await resolveConfigsRaw(this.prisma, user.studioId ?? null, keys);
    const pct = typeof cfg['anomaly.spend_drop_percent'] === 'number' ? cfg['anomaly.spend_drop_percent'] : 50;

    const customers = await this.prisma.customer.findMany({
      where: studioWhere,
      include: {
        companion: { include: { user: { select: { username: true, displayName: true } } } },
        orders: { select: { createdAt: true, amount: true } },
      },
    });

    const now = Date.now();
    const week = 7 * 24 * 60 * 60 * 1000;
    const out: any[] = [];

    for (const c of customers) {
      const recent = c.orders.filter((o) => now - new Date(o.createdAt).getTime() <= week);
      const prev = c.orders.filter((o) => {
        const t = new Date(o.createdAt).getTime();
        return now - t > week && now - t <= 5 * week;
      });
      const recentSpend = recent.reduce((s, o) => s + (o.amount || 0), 0);
      const prevAvg = prev.length > 0 ? prev.reduce((s, o) => s + (o.amount || 0), 0) / prev.length : 0;
      if (prevAvg > 0 && recentSpend < prevAvg * (1 - pct / 100)) {
        out.push({
          customerId: c.id,
          wechatId: c.wechatId,
          companion: c.companion,
          recentSpend,
          baselineWeekly: prevAvg,
          dropPercent: Math.round((1 - recentSpend / prevAvg) * 100),
        });
      }
    }

    return out.sort((a, b) => b.dropPercent - a.dropPercent);
  }
}
