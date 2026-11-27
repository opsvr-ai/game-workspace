import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MiniPrismaService } from './mini-prisma.service';
import { formatDateTime, yuan } from './miniapp.env';

export interface CouponCalcResult {
  userCouponId: number;
  couponId: number;
  title: string;
  discountCents: number;
}

/**
 * 优惠券（客户侧）
 *
 * 规则：
 * - 领券：券模板 enabled、在有效期内、未发完、每人限领
 * - 用券：下单时校验（未使用、未过期、满足门槛），抵扣金额由服务端算
 * - 核销：支付成功后置 USED；取消不退券（券在支付前一直 UNUSED）；退款审核通过后回退成 UNUSED
 */
@Injectable()
export class MiniCouponService {
  constructor(private readonly prisma: MiniPrismaService) {}

  /** 领券中心：可领取 + 我的可用 */
  async center(userId: string) {
    const now = new Date();
    const [templates, mine] = await Promise.all([
      this.prisma.miniCoupon.findMany({
        where: { enabled: true },
        orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
        take: 50,
      }),
      this.prisma.miniUserCoupon.findMany({
        where: { userId, status: 'UNUSED' },
        include: { coupon: true },
        orderBy: { claimedAt: 'desc' },
      }),
    ]);

    const claimedCount = new Map<number, number>();
    const all = await this.prisma.miniUserCoupon.findMany({ where: { userId }, select: { couponId: true } });
    for (const c of all) claimedCount.set(c.couponId, (claimedCount.get(c.couponId) || 0) + 1);

    return {
      claimable: templates
        .filter((t) => this.isClaimable(t, now, claimedCount.get(t.id) || 0))
        .map((t) => this.toTemplate(t)),
      mine: mine.map((uc) => this.toUserCoupon(uc, uc.coupon)),
    };
  }

  async myCoupons(userId: string, status?: string) {
    const where: any = { userId };
    if (status && status !== 'ALL') where.status = String(status).toUpperCase();
    const rows = await this.prisma.miniUserCoupon.findMany({
      where,
      include: { coupon: true },
      orderBy: { claimedAt: 'desc' },
      take: 100,
    });
    return { items: rows.map((uc) => this.toUserCoupon(uc, uc.coupon)) };
  }

  async claim(userId: string, couponId: number) {
    const now = new Date();
    const coupon = await this.prisma.miniCoupon.findUnique({ where: { id: couponId } });
    if (!coupon || !coupon.enabled) throw new NotFoundException('优惠券不存在或已下架');

    const claimed = await this.prisma.miniUserCoupon.count({ where: { userId, couponId } });
    if (!this.isClaimable(coupon, now, claimed)) {
      throw new ConflictException('这张券已经领过或已领完');
    }

    const [userCoupon] = await this.prisma.$transaction([
      this.prisma.miniUserCoupon.create({
        data: { couponId, userId, status: 'UNUSED', expireAt: coupon.validTo || null },
      }),
      this.prisma.miniCoupon.update({ where: { id: couponId }, data: { claimedQty: { increment: 1 } } }),
    ]);
    return this.toUserCoupon({ ...userCoupon, claimedAt: new Date() }, coupon);
  }

  /**
   * 下单时校验并计算抵扣（供 MiniOrderService 调用）
   * 不合格直接抛错，让下单失败——不让客户以为用上了券。
   */
  async calcAndValidate(userId: string, userCouponId: number, amountCents: number): Promise<CouponCalcResult> {
    const uc = await this.prisma.miniUserCoupon.findFirst({
      where: { id: userCouponId, userId },
      include: { coupon: true },
    });
    if (!uc) throw new NotFoundException('优惠券不存在');
    if (uc.status !== 'UNUSED') throw new ConflictException('这张券已经用过了');
    if (uc.expireAt && uc.expireAt.getTime() < Date.now()) {
      await this.prisma.miniUserCoupon.update({ where: { id: uc.id }, data: { status: 'EXPIRED' } });
      throw new ConflictException('优惠券已过期');
    }
    const coupon = uc.coupon;
    if (!coupon || !coupon.enabled) throw new ConflictException('优惠券已下架');
    if (coupon.validFrom && coupon.validFrom.getTime() > Date.now()) {
      throw new ConflictException('优惠券还没到可用时间');
    }
    if (coupon.validTo && coupon.validTo.getTime() < Date.now()) {
      throw new ConflictException('优惠券已过期');
    }
    if (amountCents < coupon.minAmountCents) {
      throw new ConflictException(`订单满 ¥${yuan(coupon.minAmountCents)} 才能用这张券`);
    }

    let discount = 0;
    if (coupon.type === 'PERCENT') {
      const pct = Math.min(100, Math.max(0, coupon.percentOff));
      discount = Math.floor((amountCents * pct) / 100);
    } else {
      discount = Math.min(amountCents, coupon.amountCents);
    }
    if (discount <= 0) throw new ConflictException('这张券不可用');
    if (discount >= amountCents) {
      throw new ConflictException('优惠后金额为 0，请增加数量或换一张券');
    }
    return { userCouponId: uc.id, couponId: coupon.id, title: coupon.title, discountCents: discount };
  }

  /** 支付成功后核销 */
  async markUsed(userCouponId: number, orderId: number) {
    await this.prisma.miniUserCoupon
      .update({ where: { id: userCouponId }, data: { status: 'USED', usedAt: new Date(), orderId } })
      .catch(() => undefined);
  }

  /** 退款审核通过后回退 */
  async restore(userCouponId: number) {
    await this.prisma.miniUserCoupon
      .update({ where: { id: userCouponId }, data: { status: 'UNUSED', usedAt: null, orderId: null } })
      .catch(() => undefined);
  }

  private isClaimable(coupon: any, now: Date, claimedByUser: number): boolean {
    if (!coupon || !coupon.enabled) return false;
    if (coupon.validFrom && coupon.validFrom.getTime() > now.getTime()) return false;
    if (coupon.validTo && coupon.validTo.getTime() < now.getTime()) return false;
    if (coupon.totalQty > 0 && coupon.claimedQty >= coupon.totalQty) return false;
    if (claimedByUser >= (coupon.perUserLimit || 1)) return false;
    return true;
  }

  private toTemplate(c: any) {
    return {
      id: c.id,
      title: c.title,
      type: c.type,
      amount: yuan(c.amountCents),
      percent_off: c.percentOff,
      min_amount: yuan(c.minAmountCents),
      valid_from: formatDateTime(c.validFrom),
      valid_to: formatDateTime(c.validTo),
      remain: c.totalQty > 0 ? Math.max(0, c.totalQty - c.claimedQty) : -1,
      desc:
        c.type === 'PERCENT'
          ? `满 ¥${yuan(c.minAmountCents)} 打 ${100 - c.percentOff} 折`
          : `满 ¥${yuan(c.minAmountCents)} 减 ¥${yuan(c.amountCents)}`,
    };
  }

  private toUserCoupon(uc: any, coupon: any) {
    return {
      id: uc.id,
      coupon_id: uc.couponId,
      title: coupon?.title || '',
      type: coupon?.type || 'AMOUNT',
      amount: yuan(coupon?.amountCents || 0),
      percent_off: coupon?.percentOff || 0,
      min_amount: yuan(coupon?.minAmountCents || 0),
      status: uc.status,
      claimed_at: formatDateTime(uc.claimedAt),
      expire_at: formatDateTime(uc.expireAt || coupon?.validTo || null),
      desc:
        coupon?.type === 'PERCENT'
          ? `满 ¥${yuan(coupon.minAmountCents)} 打 ${100 - coupon.percentOff} 折`
          : `满 ¥${yuan(coupon?.minAmountCents || 0)} 减 ¥${yuan(coupon?.amountCents || 0)}`,
    };
  }
}
