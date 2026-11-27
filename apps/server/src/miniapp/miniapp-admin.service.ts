import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MiniPrismaService } from './mini-prisma.service';
import { MINI_ORDER_STATUS_TEXT, formatDateTime, yuan } from './miniapp.env';

interface ProductPayload {
  gameKey?: string;
  gameTitle?: string;
  categoryKey?: string;
  categoryTitle?: string;
  title?: string;
  describe?: string;
  priceCents?: number;
  originalPriceCents?: number;
  tag?: string | null;
  coverColor?: number;
  coverUrl?: string | null;
  images?: string[];
  contents?: string | null;
  enabled?: boolean;
  sortOrder?: number;
  skus?: {
    id?: number;
    name: string;
    durationMin: number;
    priceCents: number;
    originalPriceCents?: number;
    desc?: string | null;
    sortOrder?: number;
    enabled?: boolean;
  }[];
}

/** 允许的后台改状态迁移（防止手滑把已完成单改成待支付） */
const ADMIN_STATUS_FLOW: Record<string, string[]> = {
  PENDING_PAY: ['CANCELLED'],
  PAID: ['DISPATCHED', 'CANCELLED', 'REFUNDING'],
  DISPATCHED: ['IN_SERVICE', 'CANCELLED', 'REFUNDING'],
  IN_SERVICE: ['DONE', 'REFUNDING'],
  DONE: ['REFUNDING'],
  CANCELLED: [],
  REFUNDING: ['CANCELLED', 'DONE'],
};

/**
 * 小程序后台管理：价目表（商品 + 规格）、小程序订单、首页配置
 */
@Injectable()
export class MiniAdminService {
  constructor(private readonly prisma: MiniPrismaService) {}

  async overview() {
    const [products, enabledProducts, pendingOrders, todayOrders] = await this.prisma.$transaction([
      this.prisma.miniProduct.count(),
      this.prisma.miniProduct.count({ where: { enabled: true } }),
      this.prisma.miniOrder.count({ where: { status: 'PENDING_PAY' } }),
      this.prisma.miniOrder.count({
        where: { createdAt: { gte: new Date(new Date().setHours(0, 0, 0, 0)) } },
      }),
    ]);
    return { products, enabledProducts, pendingOrders, todayOrders };
  }

  /* ---------------------------- 价目表 ---------------------------- */

  async listProducts(query: { keyword?: string; enabled?: string }) {
    const where: any = {};
    if (query.keyword) {
      where.OR = [
        { title: { contains: query.keyword } },
        { describe: { contains: query.keyword } },
      ];
    }
    if (query.enabled === 'true' || query.enabled === 'false') {
      where.enabled = query.enabled === 'true';
    }
    const rows = await this.prisma.miniProduct.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      include: { skus: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
    });
    return rows.map((r) => this.toAdminProduct(r));
  }

  async createProduct(payload: ProductPayload) {
    const data = this.normalizeProduct(payload, true);
    const product = await this.prisma.miniProduct.create({
      data: {
        ...data,
        skus: {
          create: (payload.skus || []).map((s, i) => ({
            name: s.name,
            durationMin: Math.max(1, Number(s.durationMin) || 60),
            priceCents: Math.max(0, Number(s.priceCents) || 0),
            originalPriceCents: Math.max(0, Number(s.originalPriceCents) || 0),
            desc: s.desc || null,
            sortOrder: Number(s.sortOrder) || (i + 1) * 10,
            enabled: s.enabled !== false,
          })),
        },
      },
      include: { skus: true },
    });
    return this.toAdminProduct(product);
  }

  async updateProduct(id: number, payload: ProductPayload) {
    const exist = await this.prisma.miniProduct.findUnique({ where: { id } });
    if (!exist) throw new NotFoundException('商品不存在');

    const data = this.normalizeProduct(payload, false);
    const product = await this.prisma.$transaction(async (tx) => {
      await tx.miniProduct.update({ where: { id }, data });
      if (Array.isArray(payload.skus)) {
        // 规格整体替换：先删没被引用的旧规格，再 upsert 新的
        const incomingIds = payload.skus.map((s) => Number(s.id)).filter((n) => !!n);
        await tx.miniProductSku.deleteMany({
          where: { productId: id, id: { notIn: incomingIds.length ? incomingIds : [-1] } },
        });
        for (let i = 0; i < payload.skus.length; i++) {
          const s = payload.skus[i];
          const skuData = {
            name: s.name,
            durationMin: Math.max(1, Number(s.durationMin) || 60),
            priceCents: Math.max(0, Number(s.priceCents) || 0),
            originalPriceCents: Math.max(0, Number(s.originalPriceCents) || 0),
            desc: s.desc || null,
            sortOrder: Number(s.sortOrder) || (i + 1) * 10,
            enabled: s.enabled !== false,
          };
          if (s.id) {
            await tx.miniProductSku.upsert({
              where: { id: Number(s.id) },
              create: { ...skuData, productId: id },
              update: skuData,
            });
          } else {
            await tx.miniProductSku.create({ data: { ...skuData, productId: id } });
          }
        }
      }
      return tx.miniProduct.findUnique({ where: { id }, include: { skus: true } });
    });
    return this.toAdminProduct(product as any);
  }

  async removeProduct(id: number) {
    const exist = await this.prisma.miniProduct.findUnique({ where: { id } });
    if (!exist) throw new NotFoundException('商品不存在');
    // 软下架：订单里还有引用，不能物理删
    await this.prisma.miniProduct.update({ where: { id }, data: { enabled: false } });
    return { ok: true };
  }

  /* ---------------------------- 订单 ---------------------------- */

  async listOrders(query: { status?: string; keyword?: string; page?: string; pageSize?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: any = {};
    if (query.status && query.status !== 'ALL') where.status = query.status;
    if (query.keyword) {
      where.OR = [
        { no: { contains: query.keyword } },
        { productTitle: { contains: query.keyword } },
        { user: { nickname: { contains: query.keyword } } },
      ];
    }
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.miniOrder.count({ where }),
      this.prisma.miniOrder.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { user: { select: { id: true, nickname: true, openid: true, phone: true } } },
      }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        no: r.no,
        status: r.status,
        status_text: MINI_ORDER_STATUS_TEXT[r.status] || r.status,
        product_title: r.productTitle,
        sku_name: r.skuName,
        count: r.count,
        total: yuan(r.totalCents),
        totalCents: r.totalCents,
        remark: r.remark || '',
        customer_nickname: r.user?.nickname || '',
        customer_phone: r.user?.phone || '',
        created_at: formatDateTime(r.createdAt),
        paid_at: formatDateTime(r.paidAt),
        internal_order_id: r.internalOrderId || '',
      })),
      total,
      page,
      pageSize,
    };
  }

  async updateOrderStatus(id: number, next: string) {
    const order = await this.prisma.miniOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('订单不存在');
    const allow = ADMIN_STATUS_FLOW[order.status] || [];
    const target = String(next || '').toUpperCase();
    if (!allow.includes(target)) {
      throw new BadRequestException(
        `状态不能从「${MINI_ORDER_STATUS_TEXT[order.status] || order.status}」改成「${MINI_ORDER_STATUS_TEXT[target] || target}」`,
      );
    }
    const data: any = { status: target };
    if (target === 'CANCELLED' && order.status !== 'PENDING_PAY') {
      // 已付款的单后台手动取消，等同人工退款，标记退款中更准确
      data.status = 'REFUNDING';
    }
    const updated = await this.prisma.miniOrder.update({ where: { id }, data });
    return { id: updated.id, status: updated.status, status_text: MINI_ORDER_STATUS_TEXT[updated.status] };
  }

  /* ---------------------------- 首页配置 ---------------------------- */

  async getConfig() {
    const rows = await this.prisma.miniConfig.findMany();
    const map = new Map(rows.map((r) => [r.key, r.value]));
    return {
      notice: map.get('notice') || '',
      banners: map.get('banners') || [],
      kefu_wechat: map.get('kefu_wechat') || '',
      search_hot: map.get('search_hot') || [],
    };
  }

  async saveConfig(payload: Record<string, any>) {
    const allowed = ['notice', 'banners', 'kefu_wechat', 'search_hot'];
    for (const key of allowed) {
      if (payload[key] === undefined) continue;
      await this.prisma.miniConfig.upsert({
        where: { key },
        create: { key, value: payload[key] },
        update: { value: payload[key] },
      });
    }
    return this.getConfig();
  }

  /* ---------------------------- 内部 ---------------------------- */

  private normalizeProduct(payload: ProductPayload, requireCore: boolean) {
    const data: any = {};
    const strFields: (keyof ProductPayload)[] = ['gameKey', 'gameTitle', 'categoryKey', 'categoryTitle', 'title'];
    for (const f of strFields) {
      if (payload[f] !== undefined) data[f] = String(payload[f]);
    }
    if (requireCore) {
      for (const f of ['gameKey', 'gameTitle', 'categoryKey', 'categoryTitle', 'title']) {
        if (!payload[f as keyof ProductPayload]) throw new BadRequestException(`缺少 ${f}`);
      }
      data.priceCents = Math.max(0, Number(payload.priceCents) || 0);
    } else if (payload.priceCents !== undefined) {
      data.priceCents = Math.max(0, Number(payload.priceCents) || 0);
    }
    if (payload.describe !== undefined) data.describe = String(payload.describe);
    if (payload.contents !== undefined) data.contents = payload.contents;
    if (payload.coverUrl !== undefined) data.coverUrl = payload.coverUrl || null;
    if (payload.images !== undefined) {
      data.images = Array.isArray(payload.images) ? payload.images.filter((x) => typeof x === 'string' && !!x).slice(0, 6) : [];
    }
    if (payload.tag !== undefined) data.tag = payload.tag || null;
    if (payload.originalPriceCents !== undefined) {
      data.originalPriceCents = Math.max(0, Number(payload.originalPriceCents) || 0);
    }
    if (payload.coverColor !== undefined) data.coverColor = Math.min(6, Math.max(1, Number(payload.coverColor) || 1));
    if (payload.enabled !== undefined) data.enabled = !!payload.enabled;
    if (payload.sortOrder !== undefined) data.sortOrder = Number(payload.sortOrder) || 0;
    return data;
  }

  private toAdminProduct(p: any) {
    return {
      id: p.id,
      gameKey: p.gameKey,
      gameTitle: p.gameTitle,
      categoryKey: p.categoryKey,
      categoryTitle: p.categoryTitle,
      title: p.title,
      describe: p.describe,
      priceCents: p.priceCents,
      price: yuan(p.priceCents),
      originalPriceCents: p.originalPriceCents,
      originalPrice: yuan(p.originalPriceCents),
      tag: p.tag || '',
      coverColor: p.coverColor,
      coverUrl: p.coverUrl || '',
      images: Array.isArray(p.images) ? p.images : [],
      contents: p.contents || '',
      saleCount: p.saleCount,
      sortOrder: p.sortOrder,
      enabled: p.enabled,
      skus: (p.skus || []).map((s: any) => ({
        id: s.id,
        name: s.name,
        durationMin: s.durationMin,
        priceCents: s.priceCents,
        price: yuan(s.priceCents),
        originalPriceCents: s.originalPriceCents,
        originalPrice: yuan(s.originalPriceCents),
        desc: s.desc || '',
        sortOrder: s.sortOrder,
        enabled: s.enabled,
      })),
    };
  }
  /* ---------------------------- P2：退款 / 投诉 / 评价 ---------------------------- */

  async listRefunds(query: { status?: string; page?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const where: any = {};
    if (query.status && query.status !== 'ALL') where.status = query.status;
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.miniRefund.count({ where }),
      this.prisma.miniRefund.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * 20,
        take: 20,
        include: { order: { select: { no: true, productTitle: true, status: true } }, user: { select: { nickname: true } } },
      }),
    ]);
    return {
      items: rows.map((r: any) => ({
        id: r.id,
        order_id: r.orderId,
        order_no: r.order?.no || '',
        product_title: r.order?.productTitle || '',
        order_status: r.order?.status || '',
        customer_nickname: r.user?.nickname || '',
        reason: r.reason,
        description: r.description || '',
        amount: yuan(r.amountCents),
        status: r.status,
        reply: r.reply || '',
        created_at: formatDateTime(r.createdAt),
      })),
      total,
      page,
    };
  }

  async handleRefund(id: number, action: string, reply?: string) {
    const refund = await this.prisma.miniRefund.findUnique({ where: { id } });
    if (!refund) throw new NotFoundException('退款申请不存在');
    if (refund.status !== 'PENDING') throw new BadRequestException('这条退款已经处理过了');

    const approve = String(action).toLowerCase() === 'approve';
    const data: any = {
      status: approve ? 'APPROVED' : 'REJECTED',
      reply: (reply || '').slice(0, 300) || null,
      handledAt: new Date(),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.miniRefund.update({ where: { id }, data });
      // 同意退款：订单落 CANCELLED（钱在商户平台人工退）；驳回：订单回到已完成
      await tx.miniOrder.update({
        where: { id: refund.orderId },
        data: { status: approve ? 'CANCELLED' : 'DONE' },
      });
    });
    return { id, status: data.status };
  }

  async listComplaints(query: { status?: string; page?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const where: any = {};
    if (query.status && query.status !== 'ALL') where.status = query.status;
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.miniComplaint.count({ where }),
      this.prisma.miniComplaint.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * 20,
        take: 20,
        include: { user: { select: { nickname: true, phone: true } } },
      }),
    ]);
    return {
      items: rows.map((r: any) => ({
        id: r.id,
        order_id: r.orderId,
        type: r.type,
        content: r.content,
        contact: r.contact || '',
        customer_nickname: r.user?.nickname || '',
        customer_phone: r.user?.phone || '',
        status: r.status,
        reply: r.reply || '',
        created_at: formatDateTime(r.createdAt),
      })),
      total,
      page,
    };
  }

  async handleComplaint(id: number, status: string, reply?: string) {
    const exist = await this.prisma.miniComplaint.findUnique({ where: { id } });
    if (!exist) throw new NotFoundException('投诉不存在');
    const target = String(status || 'HANDLED').toUpperCase();
    if (!['HANDLED', 'CLOSED', 'PENDING'].includes(target)) throw new BadRequestException('状态不合法');
    await this.prisma.miniComplaint.update({
      where: { id },
      data: { status: target, reply: (reply || '').slice(0, 300) || null, handledAt: new Date() },
    });
    return { id, status: target };
  }

  async listReviews(productId: number) {
    const rows = await this.prisma.miniReview.findMany({
      where: { productId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { user: { select: { nickname: true } } },
    });
    return {
      items: rows.map((r: any) => ({
        id: r.id,
        order_id: r.orderId,
        nickname: r.user?.nickname || '',
        rating: r.rating,
        content: r.content || '',
        created_at: formatDateTime(r.createdAt),
      })),
    };
  }
  /* ---------------------------- 经营数据（看板） ---------------------------- */

  async stats(days?: string) {
    const rangeDays = Math.min(90, Math.max(1, Number(days) || 7));
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const since = new Date(startOfToday.getTime() - (rangeDays - 1) * 86400000);

    const rows = await this.prisma.miniOrder.findMany({
      where: { createdAt: { gte: since } },
      select: { createdAt: true, totalCents: true, status: true, productId: true, productTitle: true },
    });

    const PAID_STATUSES = ['PAID', 'DISPATCHED', 'IN_SERVICE', 'DONE'];
    const isPaid = (s: string) => PAID_STATUSES.includes(s);
    const todayRows = rows.filter((r) => r.createdAt >= startOfToday);

    const buckets = new Map<string, { orders: number; amount: number }>();
    for (let i = 0; i < rangeDays; i++) {
      const d = new Date(since.getTime() + i * 86400000);
      buckets.set(formatDateTime(d).slice(0, 10), { orders: 0, amount: 0 });
    }
    const byProduct = new Map<number, { title: string; orders: number; amount: number }>();

    for (const r of rows) {
      const key = formatDateTime(r.createdAt).slice(0, 10);
      const b = buckets.get(key);
      if (b) {
        b.orders += 1;
        if (isPaid(r.status)) b.amount += r.totalCents;
      }
      if (isPaid(r.status)) {
        const p = byProduct.get(r.productId) || { title: r.productTitle, orders: 0, amount: 0 };
        p.orders += 1;
        p.amount += r.totalCents;
        byProduct.set(r.productId, p);
      }
    }

    return {
      today: {
        orders: todayRows.length,
        paid_orders: todayRows.filter((r) => isPaid(r.status)).length,
        amount: yuan(todayRows.filter((r) => isPaid(r.status)).reduce((a, r) => a + r.totalCents, 0)),
        pending_pay: todayRows.filter((r) => r.status === 'PENDING_PAY').length,
        refunding: rows.filter((r) => r.status === 'REFUNDING').length,
      },
      range: {
        days: rangeDays,
        orders: rows.length,
        amount: yuan(rows.filter((r) => isPaid(r.status)).reduce((a, r) => a + r.totalCents, 0)),
      },
      series: Array.from(buckets.entries()).map(([date, v]) => ({
        date,
        orders: v.orders,
        amount: yuan(v.amount),
      })),
      top_products: Array.from(byProduct.entries())
        .map(([productId, v]) => ({
          product_id: productId,
          title: v.title,
          orders: v.orders,
          amount: yuan(v.amount),
        }))
        .sort((x, y) => y.amount - x.amount)
        .slice(0, 5),
    };
  }
  /* ---------------------------- 优惠券管理 ---------------------------- */

  async listCoupons() {
    const rows = await this.prisma.miniCoupon.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }] });
    return rows.map((c) => ({
      id: c.id,
      title: c.title,
      type: c.type,
      amountCents: c.amountCents,
      amount: yuan(c.amountCents),
      percentOff: c.percentOff,
      minAmountCents: c.minAmountCents,
      minAmount: yuan(c.minAmountCents),
      totalQty: c.totalQty,
      claimedQty: c.claimedQty,
      perUserLimit: c.perUserLimit,
      validFrom: formatDateTime(c.validFrom),
      validTo: formatDateTime(c.validTo),
      enabled: c.enabled,
      sortOrder: c.sortOrder,
    }));
  }

  async createCoupon(body: any) {
    const coupon = await this.prisma.miniCoupon.create({ data: this.normalizeCoupon(body, true) });
    return { id: coupon.id };
  }

  async updateCoupon(id: number, body: any) {
    const exist = await this.prisma.miniCoupon.findUnique({ where: { id } });
    if (!exist) throw new NotFoundException('优惠券不存在');
    await this.prisma.miniCoupon.update({ where: { id }, data: this.normalizeCoupon(body, false) });
    return { id };
  }

  async removeCoupon(id: number) {
    const exist = await this.prisma.miniCoupon.findUnique({ where: { id } });
    if (!exist) throw new NotFoundException('优惠券不存在');
    await this.prisma.miniCoupon.update({ where: { id }, data: { enabled: false } });
    return { ok: true };
  }

  async listUserCoupons(query: { couponId?: string; status?: string; page?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const where: any = {};
    if (query.couponId) where.couponId = Number(query.couponId);
    if (query.status && query.status !== 'ALL') where.status = query.status;
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.miniUserCoupon.count({ where }),
      this.prisma.miniUserCoupon.findMany({
        where,
        orderBy: { claimedAt: 'desc' },
        skip: (page - 1) * 20,
        take: 20,
        include: { coupon: { select: { title: true } }, user: { select: { nickname: true } } },
      }),
    ]);
    return {
      items: rows.map((r: any) => ({
        id: r.id,
        coupon_id: r.couponId,
        title: r.coupon?.title || '',
        customer_nickname: r.user?.nickname || '',
        status: r.status,
        order_id: r.orderId || '',
        claimed_at: formatDateTime(r.claimedAt),
        used_at: r.usedAt ? formatDateTime(r.usedAt) : '',
      })),
      total,
      page,
    };
  }

  private normalizeCoupon(body: any, requireCore: boolean) {
    const data: any = {};
    if (body.title !== undefined || requireCore) {
      if (!body.title) throw new BadRequestException('缺少优惠券名称');
      data.title = String(body.title).slice(0, 30);
    }
    if (body.type !== undefined) data.type = String(body.type).toUpperCase() === 'PERCENT' ? 'PERCENT' : 'AMOUNT';
    if (body.amountCents !== undefined) data.amountCents = Math.max(0, Number(body.amountCents) || 0);
    if (body.percentOff !== undefined) data.percentOff = Math.min(100, Math.max(0, Number(body.percentOff) || 0));
    if (body.minAmountCents !== undefined) data.minAmountCents = Math.max(0, Number(body.minAmountCents) || 0);
    if (body.totalQty !== undefined) data.totalQty = Math.max(0, Number(body.totalQty) || 0);
    if (body.perUserLimit !== undefined) data.perUserLimit = Math.max(1, Number(body.perUserLimit) || 1);
    if (body.validFrom !== undefined) data.validFrom = body.validFrom ? new Date(body.validFrom) : null;
    if (body.validTo !== undefined) data.validTo = body.validTo ? new Date(body.validTo) : null;
    if (body.enabled !== undefined) data.enabled = !!body.enabled;
    if (body.sortOrder !== undefined) data.sortOrder = Number(body.sortOrder) || 0;
    return data;
  }
}