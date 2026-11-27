import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { MiniCouponService } from '../miniapp/miniapp-coupon.service';

function createFakePrisma() {
  const state = { coupons: [] as any[], userCoupons: [] as any[] };
  const prisma: any = {
    __state: state,
    miniCoupon: {
      findUnique: vi.fn(async ({ where }: any) => state.coupons.find((c) => c.id === where.id) || null),
      findMany: vi.fn(async () => state.coupons),
      update: vi.fn(async ({ where, data }: any) => {
        const c = state.coupons.find((x) => x.id === where.id);
        if (c && data.claimedQty?.increment) c.claimedQty += data.claimedQty.increment;
        else Object.assign(c || {}, data);
        return c;
      }),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: state.coupons.length + 1, claimedQty: 0, enabled: true, ...data };
        state.coupons.push(row);
        return row;
      }),
    },
    miniUserCoupon: {
      findFirst: vi.fn(async ({ where }: any) =>
        state.userCoupons.find(
          (u) => u.id === where.id && u.userId === where.userId,
        ) || null,
      ),
      findMany: vi.fn(async ({ where }: any = {}) =>
        state.userCoupons.filter((u) => !where.userId || u.userId === where.userId),
      ),
      count: vi.fn(async ({ where }: any = {}) =>
        state.userCoupons.filter((u) => u.userId === where.userId && u.couponId === where.couponId).length,
      ),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: state.userCoupons.length + 1, claimedAt: new Date(), status: 'UNUSED', ...data };
        state.userCoupons.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const u = state.userCoupons.find((x) => x.id === where.id);
        Object.assign(u, data);
        return u;
      }),
    },
    $transaction: vi.fn(async (arg: any) => (Array.isArray(arg) ? Promise.all(arg) : arg(prisma))),
  };
  return prisma;
}

function coupon(overrides: any = {}) {
  return {
    id: 1,
    title: '新客立减 10 元',
    type: 'AMOUNT',
    amountCents: 1000,
    percentOff: 0,
    minAmountCents: 5800,
    totalQty: 100,
    claimedQty: 0,
    perUserLimit: 1,
    validFrom: null,
    validTo: null,
    enabled: true,
    ...overrides,
  };
}

function userCoupon(overrides: any = {}) {
  return { id: 1, couponId: 1, userId: 'u1', status: 'UNUSED', expireAt: null, ...overrides };
}

describe('优惠券 · 领取', () => {
  let prisma: any;
  let service: MiniCouponService;
  beforeEach(() => {
    prisma = createFakePrisma();
    service = new MiniCouponService(prisma);
  });

  it('可以领券，领完数量 +1', async () => {
    prisma.__state.coupons.push(coupon());
    await service.claim('u1', 1);
    expect(prisma.__state.userCoupons).toHaveLength(1);
    expect(prisma.__state.coupons[0].claimedQty).toBe(1);
  });

  it('每人限领 1 张，第二次拒绝', async () => {
    prisma.__state.coupons.push(coupon());
    await service.claim('u1', 1);
    await expect(service.claim('u1', 1)).rejects.toBeInstanceOf(ConflictException);
  });

  it('已停用的券不能领', async () => {
    prisma.__state.coupons.push(coupon({ enabled: false }));
    await expect(service.claim('u1', 1)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('发完的券不能领', async () => {
    prisma.__state.coupons.push(coupon({ totalQty: 1, claimedQty: 1 }));
    await expect(service.claim('u1', 1)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('优惠券 · 下单抵扣校验', () => {
  let prisma: any;
  let service: MiniCouponService;
  beforeEach(() => {
    prisma = createFakePrisma();
    service = new MiniCouponService(prisma);
    prisma.__state.coupons.push(coupon());
    prisma.__state.userCoupons.push({ ...userCoupon(), coupon: prisma.__state.coupons[0] });
  });

  it('满足门槛的固定金额券：减 10 元', async () => {
    const res = await service.calcAndValidate('u1', 1, 5800);
    expect(res.discountCents).toBe(1000);
  });

  it('未达门槛拒绝', async () => {
    await expect(service.calcAndValidate('u1', 1, 3900)).rejects.toBeInstanceOf(ConflictException);
  });

  it('已用过的券拒绝', async () => {
    prisma.__state.userCoupons[0].status = 'USED';
    await expect(service.calcAndValidate('u1', 1, 5800)).rejects.toBeInstanceOf(ConflictException);
  });

  it('过期券拒绝', async () => {
    prisma.__state.userCoupons[0].expireAt = new Date(Date.now() - 1000);
    await expect(service.calcAndValidate('u1', 1, 5800)).rejects.toBeInstanceOf(ConflictException);
  });

  it('不是自己的券查不到', async () => {
    await expect(service.calcAndValidate('u2', 1, 5800)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('折扣券按百分比算，且不超过订单金额', async () => {
    prisma.__state.coupons[0] = coupon({ type: 'PERCENT', percentOff: 20, minAmountCents: 0 });
    prisma.__state.userCoupons[0].coupon = prisma.__state.coupons[0];
    const res = await service.calcAndValidate('u1', 1, 10000);
    expect(res.discountCents).toBe(2000);
  });

  it('抵扣完等于 0 时拒绝（避免 0 元单）', async () => {
    prisma.__state.coupons[0] = coupon({ amountCents: 5800, minAmountCents: 0 });
    prisma.__state.userCoupons[0].coupon = prisma.__state.coupons[0];
    await expect(service.calcAndValidate('u1', 1, 5800)).rejects.toBeInstanceOf(ConflictException);
  });
});
