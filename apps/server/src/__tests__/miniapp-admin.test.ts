import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MiniAdminService } from '../miniapp/miniapp-admin.service';

// ---------------------------------------------------------------------------
// 假的 prisma（只覆盖后台管理用到的模型）
// ---------------------------------------------------------------------------

function createFakePrisma() {
  const state = {
    products: [] as any[],
    skus: [] as any[],
    orders: [] as any[],
    configs: [] as any[],
  };

  const prisma: any = {
    __state: state,
    miniProduct: {
      count: vi.fn(async () => state.products.length),
      findMany: vi.fn(async ({ where }: any = {}) => state.products.filter((p) => match(p, where))),
      findUnique: vi.fn(async ({ where }: any) => {
        const p = state.products.find((x) => x.id === where.id);
        if (!p) return null;
        return { ...p, skus: state.skus.filter((s) => s.productId === p.id) };
      }),
      create: vi.fn(async ({ data }: any) => {
        const { skus, ...rest } = data;
        const row = { id: state.products.length + 1, ...rest };
        state.products.push(row);
        for (const s of skus?.create || []) state.skus.push({ id: state.skus.length + 100, productId: row.id, ...s });
        return { ...row, skus: state.skus.filter((s) => s.productId === row.id) };
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const p = state.products.find((x) => x.id === where.id);
        Object.assign(p, data);
        return p;
      }),
    },
    miniProductSku: {
      deleteMany: vi.fn(async ({ where }: any) => {
        state.skus = state.skus.filter(
          (s) => !(s.productId === where.productId && !(where.id?.notIn || []).includes(s.id)),
        );
        return { count: 0 };
      }),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const exist = state.skus.find((s) => s.id === where.id);
        if (exist) Object.assign(exist, update);
        else state.skus.push({ id: where.id, ...create });
        return exist;
      }),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: state.skus.length + 100, ...data };
        state.skus.push(row);
        return row;
      }),
    },
    miniOrder: {
      count: vi.fn(async ({ where }: any = {}) => state.orders.filter((o) => match(o, where)).length),
      findMany: vi.fn(async ({ where, skip = 0, take = 20 }: any = {}) =>
        state.orders.filter((o) => match(o, where)).slice(skip, skip + take),
      ),
      findUnique: vi.fn(async ({ where }: any) => state.orders.find((o) => o.id === where.id) || null),
      update: vi.fn(async ({ where, data }: any) => {
        const o = state.orders.find((x) => x.id === where.id);
        Object.assign(o, data);
        return o;
      }),
    },
    miniConfig: {
      findMany: vi.fn(async () => state.configs),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const exist = state.configs.find((c) => c.key === where.key);
        if (exist) Object.assign(exist, update);
        else state.configs.push(create);
      }),
    },
    $transaction: vi.fn(async (arg: any) => (Array.isArray(arg) ? Promise.all(arg) : arg(prisma))),
  };
  return prisma;
}

function match(row: any, where: any = {}) {
  return Object.keys(where || {}).every((key) => {
    const cond = where[key];
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('contains' in cond) return String(row[key] || '').includes(cond.contains);
      if ('gte' in cond) return row[key] >= cond.gte;
      if ('in' in cond) return cond.in.includes(row[key]);
      return true;
    }
    return row[key] === cond;
  });
}

function seedOrder(overrides: any = {}) {
  return {
    id: 1,
    no: 'CL202611231001',
    status: 'PENDING_PAY',
    productTitle: '烽火地带 · 护航一小时',
    skuName: '一小时',
    count: 1,
    totalCents: 5800,
    unitPriceCents: 5800,
    remark: '',
    createdAt: new Date('2026-11-23T00:00:00Z'),
    paidAt: null,
    user: { id: 'u1', nickname: '蠢驴老兵', openid: 'o1', phone: '' },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------

describe('小程序后台 · 订单状态迁移', () => {
  let prisma: any;
  let service: MiniAdminService;

  beforeEach(() => {
    prisma = createFakePrisma();
    service = new MiniAdminService(prisma);
  });

  it('待支付可以后台取消', async () => {
    prisma.__state.orders.push(seedOrder({ status: 'PENDING_PAY' }));
    const res = await service.updateOrderStatus(1, 'CANCELLED');
    expect(res.status).toBe('CANCELLED');
  });

  it('待支付不能直接改成已完成', async () => {
    prisma.__state.orders.push(seedOrder({ status: 'PENDING_PAY' }));
    await expect(service.updateOrderStatus(1, 'DONE')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.__state.orders[0].status).toBe('PENDING_PAY');
  });

  it('已付款的单后台取消 → 走退款中，避免账对不上', async () => {
    prisma.__state.orders.push(seedOrder({ status: 'PAID' }));
    const res = await service.updateOrderStatus(1, 'CANCELLED');
    expect(res.status).toBe('REFUNDING');
  });

  it('已接单 → 服务中 → 已完成 合法', async () => {
    prisma.__state.orders.push(seedOrder({ status: 'DISPATCHED' }));
    expect((await service.updateOrderStatus(1, 'IN_SERVICE')).status).toBe('IN_SERVICE');
    expect((await service.updateOrderStatus(1, 'DONE')).status).toBe('DONE');
  });

  it('订单不存在报 404', async () => {
    await expect(service.updateOrderStatus(99, 'DONE')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('小程序后台 · 价目表', () => {
  let prisma: any;
  let service: MiniAdminService;

  beforeEach(() => {
    prisma = createFakePrisma();
    service = new MiniAdminService(prisma);
  });

  it('新建商品必须带齐核心字段', async () => {
    await expect(service.createProduct({ title: '只有标题' } as any)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('新建商品会一起写入规格，色号夹在 1~6', async () => {
    const created = await service.createProduct({
      gameKey: 'delta_mobile',
      gameTitle: '三角洲手游',
      categoryKey: 'huhang',
      categoryTitle: '护航',
      title: '测试商品',
      priceCents: 1000,
      coverColor: 99,
      skus: [{ name: '一小时', durationMin: 60, priceCents: 1000 }],
    } as any);

    expect(created.id).toBe(1);
    expect(created.coverColor).toBe(6);
    expect(created.skus).toHaveLength(1);
    expect(created.skus[0].price).toBe(10);
    expect(prisma.__state.skus[0].productId).toBe(1);
  });

  it('下架是软下架（enabled=false），不物理删', async () => {
    prisma.__state.products.push({ id: 1, title: 't', enabled: true });
    await service.removeProduct(1);
    expect(prisma.__state.products[0].enabled).toBe(false);
  });

  it('订单列表把金额换算成元并带分', async () => {
    prisma.__state.orders.push(seedOrder({ totalCents: 11600, count: 2 }));
    const res = await service.listOrders({ page: '1', pageSize: '20' });
    expect(res.items[0].total).toBe(116);
    expect(res.items[0].totalCents).toBe(11600);
    expect(res.items[0].customer_nickname).toBe('蠢驴老兵');
  });
});

describe('小程序后台 · 首页配置', () => {
  it('只保存白名单里的键', async () => {
    const prisma = createFakePrisma();
    const service = new MiniAdminService(prisma);
    await service.saveConfig({ notice: '公告', hacked: 'x' } as any);
    expect(prisma.__state.configs).toHaveLength(1);
    expect(prisma.__state.configs[0].key).toBe('notice');
  });
});
