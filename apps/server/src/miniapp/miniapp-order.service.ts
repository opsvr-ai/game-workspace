import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MiniPrismaService } from './mini-prisma.service';
import { MiniCreateOrderDto } from './dto/miniapp.dto';
import { MiniInternalService } from './miniapp-internal.service';
import { MiniCouponService } from './miniapp-coupon.service';
import {
  MINI_ORDER_STATUS_TEXT,
  MINI_PAY_TTL_MINUTES,
  MINI_STATUS_GROUPS,
  formatDateTime,
  isMiniPayDevMode,
  yuan,
} from './miniapp.env';

/**
 * 小程序订单：下单 / 列表 / 详情 / 支付 / 取消
 *
 * 价格只在这里算（前端传过来的价格一律不采信）。
 * 支付：真实微信支付需要商户号（P3 接入），当前未配置时明确报「未开通」，
 * 开发环境可用 MINI_PAY_DEV_MODE=true 模拟支付成功。
 */
@Injectable()
export class MiniOrderService {
  constructor(
    private readonly prisma: MiniPrismaService,
    private readonly internal: MiniInternalService,
    private readonly coupons: MiniCouponService,
  ) {}

  async create(userId: string, dto: MiniCreateOrderDto) {
    const product = await this.prisma.miniProduct.findFirst({
      where: { id: dto.convoy_id, enabled: true },
    });
    if (!product) throw new NotFoundException('商品不存在或已下架');

    const sku = await this.prisma.miniProductSku.findFirst({
      where: { id: dto.spec_id, productId: product.id, enabled: true },
    });
    if (!sku) throw new BadRequestException('规格不存在或已下架');

    const count = Math.max(1, Math.min(10, Number(dto.count) || 1));
    const grossCents = sku.priceCents * count;

    // 优惠券：金额由服务端算，客户端只传券 id
    let discountCents = 0;
    let userCouponId: number | null = null;
    if (dto.user_coupon_id) {
      const calc = await this.coupons.calcAndValidate(userId, Number(dto.user_coupon_id), grossCents);
      discountCents = calc.discountCents;
      userCouponId = calc.userCouponId;
    }
    const totalCents = grossCents - discountCents;
    const payExpireAt = new Date(Date.now() + MINI_PAY_TTL_MINUTES * 60 * 1000);

    const order = await this.createWithUniqueNo({
      userId,
      productId: product.id,
      skuId: sku.id,
      productTitle: product.title,
      skuName: sku.name,
      count,
      unitPriceCents: sku.priceCents,
      totalCents,
      discountCents,
      userCouponId,
      remark: dto.remark || null,
      payExpireAt,
    });

    return {
      order_id: order.id,
      no: order.no,
      total: yuan(order.totalCents),
      totalCents: order.totalCents,
      discount: yuan(order.discountCents || 0),
      discountCents: order.discountCents || 0,
      status: order.status,
      pay_expire_at: formatDateTime(order.payExpireAt),
    };
  }

  private async createWithUniqueNo(data: any) {
    let lastErr: any = null;
    for (let i = 0; i < 5; i++) {
      const no = this.randomNo();
      try {
        return await this.prisma.miniOrder.create({ data: { ...data, no } });
      } catch (err: any) {
        lastErr = err;
        if (err?.code !== 'P2002') throw err;
      }
    }
    throw new ConflictException(`下单失败，请重试${lastErr ? '' : ''}`);
  }

  private randomNo(): string {
    const d = new Date();
    const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    const day = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
    const seq = String(Math.floor(Math.random() * 9000) + 1000);
    return `CL${day}${seq}`;
  }

  /** 列表：status 支持 ALL / PENDING_PAY / ACTIVE / DONE / CANCELLED */
  async list(userId: string, status?: string) {
    await this.expireStale(userId);

    const key = (status || 'ALL').toUpperCase();
    const allow = MINI_STATUS_GROUPS[key] ?? null;
    if (key !== 'ALL' && allow === null) throw new BadRequestException('未知的订单状态');

    const where: any = { userId };
    if (allow) where.status = { in: allow };

    const rows = await this.prisma.miniOrder.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { items: rows.map((r) => this.toItem(r)), total: rows.length };
  }

  async detail(userId: string, id: number) {
    await this.expireStale(userId);
    await this.internal.sync(id).catch(() => undefined);
    const order = await this.prisma.miniOrder.findFirst({ where: { id, userId } });
    if (!order) throw new NotFoundException('订单不存在');

    const item: any = this.toItem(order, true);

    // P2：带上评价与退款状态，客户端据此决定显示「评价 / 申请退款 / 退款处理中」
    const [review, refund] = await Promise.all([
      this.prisma.miniReview.findUnique({ where: { orderId: id } }),
      this.prisma.miniRefund.findFirst({ where: { orderId: id }, orderBy: { createdAt: 'desc' } }),
    ]);
    item.review = review
      ? {
          id: review.id,
          rating: review.rating,
          content: review.content || '',
          created_at: formatDateTime(review.createdAt),
        }
      : null;
    item.refund = refund
      ? {
          id: refund.id,
          status: refund.status,
          reason: refund.reason,
          amount: yuan(refund.amountCents),
          reply: refund.reply || '',
          created_at: formatDateTime(refund.createdAt),
        }
      : null;
    item.reviewable = order.status === 'DONE' && !review;
    return item;
  }

  async cancel(userId: string, id: number) {
    const order = await this.prisma.miniOrder.findFirst({ where: { id, userId } });
    if (!order) throw new NotFoundException('订单不存在');
    if (order.status !== 'PENDING_PAY') throw new ConflictException('当前订单状态不可取消');
    const updated = await this.prisma.miniOrder.update({
      where: { id: order.id },
      data: { status: 'CANCELLED' },
    });
    return this.toItem(updated, true);
  }

  /**
   * 发起支付
   * - MINI_PAY_DEV_MODE=true（仅非生产）：直接把订单置为已支付，返回假参数
   * - 未配置商户号：明确报未开通，避免前端以为支付成功
   */
  async pay(userId: string, id: number) {
    const order = await this.prisma.miniOrder.findFirst({ where: { id, userId } });
    if (!order) throw new NotFoundException('订单不存在');
    if (order.status !== 'PENDING_PAY') throw new ConflictException('当前订单状态不可支付');
    if (order.payExpireAt && order.payExpireAt.getTime() < Date.now()) {
      await this.prisma.miniOrder.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
      throw new ConflictException('订单已超时取消，请重新下单');
    }

    if (isMiniPayDevMode()) {
      await this.prisma.miniOrder.update({
        where: { id: order.id },
        data: { status: 'PAID', paidAt: new Date(), wxTransactionId: `dev_${order.no}` },
      });
      // 付成功就推进内部派单池（失败不影响支付结果，后台有手动补推入口）
      if (order.userCouponId) {
        await this.coupons.markUsed(order.userCouponId, order.id);
      }
      await this.internal.push(order.id).catch(() => undefined);
      return {
        payParams: {
          timeStamp: String(Math.floor(Date.now() / 1000)),
          nonceStr: `dev_${order.no}`,
          package: `prepay_id=dev_${order.no}`,
          signType: 'MD5' as const,
          paySign: 'dev_sign',
        },
        dev: true,
      };
    }

    throw new ServiceUnavailableException(
      '微信支付未开通（需要小程序认证 + 微信支付商户号）；已下单的订单会在 30 分钟后自动取消',
    );
  }

  /** 懒过期：把这名用户已超时未支付的单置为已取消 */
  private async expireStale(userId: string) {
    await this.prisma.miniOrder.updateMany({
      where: { userId, status: 'PENDING_PAY', payExpireAt: { lt: new Date() } },
      data: { status: 'CANCELLED' },
    });
  }

  private toItem(o: any, withDetail = false) {
    const item: any = {
      id: o.id,
      no: o.no,
      status: o.status,
      status_text: MINI_ORDER_STATUS_TEXT[o.status] || o.status,
      convoy_id: o.productId,
      convoy_title: o.productTitle,
      convoy_color: 1,
      spec_name: o.skuName,
      count: o.count,
      unit_price: yuan(o.unitPriceCents),
      unit_priceCents: o.unitPriceCents,
      total: yuan(o.totalCents),
      totalCents: o.totalCents,
      discount: yuan(o.discountCents || 0),
      discountCents: o.discountCents || 0,
      created_at: formatDateTime(o.createdAt),
      pay_expire_at: formatDateTime(o.payExpireAt),
      paid_at: formatDateTime(o.paidAt),
      companion_name: '',
    };
    if (!withDetail) return item;
    item.remark = o.remark || '';
    item.timeline = this.buildTimeline(o);
    return item;
  }

  private buildTimeline(o: any) {
    const t: { time: string; text: string }[] = [{ time: formatDateTime(o.createdAt), text: '订单创建' }];
    if (o.paidAt) t.push({ time: formatDateTime(o.paidAt), text: '支付成功，等待接单' });
    if (o.status === 'DISPATCHED') t.push({ time: formatDateTime(o.updatedAt), text: '陪练已接单' });
    if (o.status === 'IN_SERVICE') {
      t.push({ time: formatDateTime(o.updatedAt), text: '陪练已接单' });
      t.push({ time: formatDateTime(o.updatedAt), text: '服务开始' });
    }
    if (o.status === 'DONE') t.push({ time: formatDateTime(o.updatedAt), text: '服务完成' });
    if (o.status === 'CANCELLED') t.push({ time: formatDateTime(o.updatedAt), text: '订单已取消' });
    return t;
  }
}
