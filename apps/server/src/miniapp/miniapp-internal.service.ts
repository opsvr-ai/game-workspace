import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { MiniPrismaService } from './mini-prisma.service';

/** 小程序分类 → 内部派单的服务类型（ServiceType 枚举） */
const SERVICE_TYPE_MAP: Record<string, string> = {
  huhang: 'ESCORT',
  peilian: 'PLAY_WITH',
  daixin: 'PLAY_WITH',
  zudui: 'PLAY_WITH',
  jiaoxue: 'PLAY_WITH',
};

/** 内部订单状态 → 小程序订单状态（客户只关心这几个） */
const INTERNAL_TO_MINI: Record<string, string> = {
  PENDING: 'PAID',
  CLAIMED: 'PAID',
  GRABBED: 'DISPATCHED',
  CONFIRMED: 'DISPATCHED',
  DONE: 'DONE',
  CANCELLED: 'CANCELLED',
};

/**
 * 小程序订单 → 内部派单池（P3）
 *
 * 客户付完款，自动在现有派单系统里生成一张「派单池」订单，客服/店长照旧在
 * /admin/orders 里看到、陪玩照旧抢单；小程序这边通过 internalOrderId 关联，
 * 展示时懒同步状态（不侵入他们原有的订单状态机，避免动到佣金/统计）。
 *
 * 需要两个环境变量（不配就自动取第一个工作室 + 该工作室的老板账号）：
 *   MINI_INTERNAL_STUDIO_ID     — 内部单挂哪个工作室
 *   MINI_INTERNAL_ACTOR_USER_ID — 以哪个员工身份建单（客服/店长/老板都行）
 */
@Injectable()
export class MiniInternalService {
  private readonly logger = new Logger(MiniInternalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly miniPrisma: MiniPrismaService,
    private readonly orders: OrdersService,
  ) {}

  /** 把已支付的小程序订单推进内部派单池（幂等） */
  async push(miniOrderId: number) {
    const order = await this.miniPrisma.miniOrder.findUnique({ where: { id: miniOrderId } });
    if (!order) return null;
    if (order.internalOrderId) {
      return { internalOrderId: order.internalOrderId, skipped: true };
    }
    if (!['PAID', 'DISPATCHED', 'IN_SERVICE', 'DONE'].includes(order.status)) {
      return null;
    }

    const ctx = await this.resolveContext();
    if (!ctx) {
      this.logger.warn(`小程序单 ${order.no} 未能进派单池：找不到工作室或建单账号`);
      return null;
    }

    const [product, sku, user] = await Promise.all([
      this.miniPrisma.miniProduct.findUnique({ where: { id: order.productId } }),
      this.miniPrisma.miniProductSku.findUnique({ where: { id: order.skuId } }),
      this.miniPrisma.miniAppUser.findUnique({ where: { id: order.userId } }),
    ]);

    try {
      const created = await this.orders.create({
        type: 'NEW',
        studioId: ctx.studioId,
        csUserId: ctx.actorUserId,
        dispatchType: 'POOL',
        // 内部系统的金额单位是「元」
        amount: order.totalCents / 100,
        gameName: product?.gameTitle || '三角洲行动',
        duration: sku?.durationMin,
        serviceType: SERVICE_TYPE_MAP[product?.categoryKey || ''] || 'PLAY_WITH',
        // 客户微信：用 openid 脱敏占位，客服后续在客户管理里补真实微信
        customerWechat: user?.openid ? `小程序_${String(user.openid).slice(-8)}` : '小程序客户',
        customFields: {
          source: 'MINI_APP',
          miniOrderId: order.id,
          miniOrderNo: order.no,
          title: order.productTitle,
          spec: order.skuName,
          count: order.count,
          remark: order.remark || '',
        },
      } as any);

      await this.miniPrisma.miniOrder.update({
        where: { id: order.id },
        data: { internalOrderId: created.id },
      });
      this.logger.log(`小程序单 ${order.no} 已进入派单池：内部单 ${created.orderCode || created.id}`);
      return { internalOrderId: created.id, orderCode: created.orderCode };
    } catch (err: any) {
      this.logger.error(`小程序单 ${order.no} 进派单池失败: ${err?.message || err}`);
      return null;
    }
  }

  /** 懒同步：客户查看订单时，把内部单状态映射回来 */
  async sync(miniOrderId: number) {
    const order = await this.miniPrisma.miniOrder.findUnique({ where: { id: miniOrderId } });
    if (!order || !order.internalOrderId) return;
    if (!['PAID', 'DISPATCHED', 'IN_SERVICE'].includes(order.status)) return;

    const internal = await this.prisma.order
      .findUnique({ where: { id: order.internalOrderId }, select: { status: true } })
      .catch(() => null);
    if (!internal) return;

    const next = INTERNAL_TO_MINI[internal.status];
    if (!next || next === order.status) return;
    await this.miniPrisma.miniOrder.update({ where: { id: order.id }, data: { status: next } });
  }

  private async resolveContext(): Promise<{ studioId: string; actorUserId: string } | null> {
    let studioId = process.env.MINI_INTERNAL_STUDIO_ID || '';
    if (!studioId) {
      const studio = await this.prisma.studio
        .findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } })
        .catch(() => null);
      studioId = studio?.id || '';
    }
    if (!studioId) return null;

    let actorUserId = process.env.MINI_INTERNAL_ACTOR_USER_ID || '';
    if (!actorUserId) {
      const owner = await this.prisma.user
        .findFirst({ where: { studioId, role: 'OWNER' }, select: { id: true } })
        .catch(() => null);
      if (owner) {
        actorUserId = owner.id;
      } else {
        const admin = await this.prisma.user
          .findFirst({ where: { studioId, role: 'ADMIN' }, select: { id: true } })
          .catch(() => null);
        actorUserId = admin?.id || '';
      }
    }
    if (!actorUserId) return null;
    return { studioId, actorUserId };
  }
}
