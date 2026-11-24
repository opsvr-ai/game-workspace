import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { MiniP2Service } from '../miniapp/miniapp-p2.service';

/** 极简假 prisma：只覆盖 P2 用到的三张表 + 订单查询 */
function createFakePrisma() {
  const state = { orders: [] as any[], reviews: [] as any[], refunds: [] as any[], complaints: [] as any[] };
  const prisma: any = {
    __state: state,
    miniOrder: {
      findFirst: vi.fn(async ({ where }: any = {}) =>
        state.orders.find((o) => Object.keys(where).every((k) => (k === 'id' || k === 'userId' ? o[k] === where[k] : true))) || null,
      ),
      update: vi.fn(async ({ where, data }: any) => {
        const o = state.orders.find((x) => x.id === where.id);
        Object.assign(o, data);
        return o;
      }),
    },
    miniReview: {
      findUnique: vi.fn(async ({ where }: any) => state.reviews.find((r) => r.orderId === where.orderId) || null),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: state.reviews.length + 1, createdAt: new Date(), ...data };
        state.reviews.push(row);
        return row;
      }),
      count: vi.fn(async () => state.reviews.length),
      findMany: vi.fn(async ({ take = 10, skip = 0 }: any = {}) => state.reviews.slice(skip, skip + take)),
      aggregate: vi.fn(async () => ({
        _avg: { rating: state.reviews.length ? state.reviews.reduce((a, r) => a + r.rating, 0) / state.reviews.length : null },
      })),
    },
    miniRefund: {
      findFirst: vi.fn(async ({ where }: any = {}) =>
        state.refunds.find((r) => r.orderId === where.orderId && r.status === where.status) || null,
      ),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: state.refunds.length + 1, createdAt: new Date(), ...data };
        state.refunds.push(row);
        return row;
      }),
      findMany: vi.fn(async () => state.refunds),
    },
    miniComplaint: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: state.complaints.length + 1, status: 'PENDING', createdAt: new Date(), ...data };
        state.complaints.push(row);
        return row;
      }),
      findMany: vi.fn(async () => state.complaints),
    },
    $transaction: vi.fn(async (arg: any) => (Array.isArray(arg) ? Promise.all(arg) : arg(prisma))),
  };
  return prisma;
}

function order(overrides: any = {}) {
  return {
    id: 1,
    userId: 'u1',
    productId: 1001,
    status: 'DONE',
    totalCents: 11600,
    no: 'CL202611240001',
    productTitle: '烽火地带 · 护航一小时',
    ...overrides,
  };
}

describe('P2 · 评价', () => {
  let prisma: any;
  let service: MiniP2Service;
  beforeEach(() => {
    prisma = createFakePrisma();
    service = new MiniP2Service(prisma);
  });

  it('只有已完成的订单能评价', async () => {
    prisma.__state.orders.push(order({ status: 'IN_SERVICE' }));
    await expect(service.review('u1', 1, { rating: 5 })).rejects.toBeInstanceOf(ConflictException);
  });

  it('一单只能评一次', async () => {
    prisma.__state.orders.push(order());
    await service.review('u1', 1, { rating: 5, content: '不错' });
    await expect(service.review('u1', 1, { rating: 4 })).rejects.toBeInstanceOf(ConflictException);
  });

  it('评分必须在 1~5', async () => {
    prisma.__state.orders.push(order());
    await expect(service.review('u1', 1, { rating: 6 })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('别人的订单不能评', async () => {
    prisma.__state.orders.push(order({ userId: 'u2' }));
    await expect(service.review('u1', 1, { rating: 5 })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('商品评价列表会算平均分', async () => {
    prisma.__state.orders.push(order({ id: 1 }), order({ id: 2 }));
    await service.review('u1', 1, { rating: 5 });
    await service.review('u1', 2, { rating: 4 });
    const res = await service.listProductReviews(1001);
    expect(res.total).toBe(2);
    expect(res.rating_avg).toBe(4.5);
  });
});

describe('P2 · 退款', () => {
  let prisma: any;
  let service: MiniP2Service;
  beforeEach(() => {
    prisma = createFakePrisma();
    service = new MiniP2Service(prisma);
  });

  it('待支付的单不让申请退款（直接取消即可）', async () => {
    prisma.__state.orders.push(order({ status: 'PENDING_PAY' }));
    await expect(service.applyRefund('u1', 1, { reason: '时间冲突' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('申请成功后订单进 REFUNDING，金额取订单总额', async () => {
    prisma.__state.orders.push(order({ status: 'PAID' }));
    const res = await service.applyRefund('u1', 1, { reason: '时间冲突', description: '临时有事' });
    expect(res.amount).toBe(116);
    expect(res.status).toBe('PENDING');
    expect(prisma.__state.orders[0].status).toBe('REFUNDING');
  });

  it('同一单不能重复申请', async () => {
    prisma.__state.orders.push(order({ status: 'PAID' }));
    await service.applyRefund('u1', 1, { reason: '时间冲突' });
    await expect(service.applyRefund('u1', 1, { reason: '其他' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('退款原因必填', async () => {
    prisma.__state.orders.push(order({ status: 'PAID' }));
    await expect(service.applyRefund('u1', 1, { reason: '  ' })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('P2 · 投诉', () => {
  let prisma: any;
  let service: MiniP2Service;
  beforeEach(() => {
    prisma = createFakePrisma();
    service = new MiniP2Service(prisma);
  });

  it('内容必填', async () => {
    await expect(service.createComplaint('u1', { type: 'ORDER', content: '' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('挂订单时要校验是自己的单', async () => {
    prisma.__state.orders.push(order({ userId: 'u2' }));
    await expect(
      service.createComplaint('u1', { orderId: 1, type: 'ORDER', content: '服务太差' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('可以提交并查到自己的投诉', async () => {
    prisma.__state.orders.push(order());
    const c = await service.createComplaint('u1', { orderId: 1, type: 'ORDER', content: '服务太差', contact: '138' });
    expect(c.status).toBe('PENDING');
    const mine = await service.myComplaints('u1');
    expect(mine.items).toHaveLength(1);
  });
});
