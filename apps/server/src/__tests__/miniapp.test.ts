import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { MiniOrderService } from '../miniapp/miniapp-order.service';
import { MiniCatalogService } from '../miniapp/miniapp-catalog.service';
import {
  MINI_PAY_TTL_MINUTES,
  formatDateTime,
  parseTypenameId,
  typenameId,
  yuan,
} from '../miniapp/miniapp.env';

// ---------------------------------------------------------------------------
// 本地假 prisma（只覆盖小程序用到的模型，避免动共用 mock）
// ---------------------------------------------------------------------------

function createFakePrisma(seed: { products?: any[]; skus?: any[]; orders?: any[]; configs?: any[] } = {}) {
  const state = {
    products: seed.products || [],
    skus: seed.skus || [],
    orders: seed.orders || [],
    configs: seed.configs || [],
    favorites: [] as any[],
  };

  const prisma: any = {
    __state: state,
    miniProduct: {
      findMany: vi.fn(async ({ where, skip = 0, take = 20 }: any = {}) => {
        let rows = state.products.filter((p) => matches(p, where));
        rows = rows.slice(skip, skip + take);
        return rows;
      }),
      count: vi.fn(async ({ where }: any = {}) => state.products.filter((p) => matches(p, where)).length),
      findFirst: vi.fn(async ({ where }: any = {}) => state.products.find((p) => matches(p, where)) || null),
      groupBy: vi.fn(async () => []),
    },
    miniProductSku: {
      findFirst: vi.fn(async ({ where }: any = {}) => state.skus.find((s) => matches(s, where)) || null),
    },
    miniFavorite: {
      findMany: vi.fn(async ({ where }: any = {}) =>
        state.favorites.filter((f) => f.userId === where.userId && where.productId.in.includes(f.productId)),
      ),
      findUnique: vi.fn(async ({ where }: any) => {
        const k = where.userId_productId;
        return state.favorites.find((f) => f.userId === k.userId && f.productId === k.productId) || null;
      }),
      create: vi.fn(async ({ data }: any) => {
        state.favorites.push(data);
        return data;
      }),
      delete: vi.fn(async () => ({})),
    },
    miniOrder: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: state.orders.length + 1,
          status: 'PENDING_PAY',
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.orders.push(row);
        return row;
      }),
      findFirst: vi.fn(async ({ where }: any = {}) => state.orders.find((o) => matches(o, where)) || null),
      findMany: vi.fn(async ({ where }: any = {}) => state.orders.filter((o) => matches(o, where))),
      update: vi.fn(async ({ where, data }: any) => {
        const o = state.orders.find((x) => x.id === where.id);
        Object.assign(o, data);
        return o;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let n = 0;
        for (const o of state.orders) {
          if (o.status === where.status && where.payExpireAt && o.payExpireAt < where.payExpireAt.lt) {
            Object.assign(o, data);
            n++;
          }
        }
        return { count: n };
      }),
    },
    miniConfig: {
      findMany: vi.fn(async () => state.configs),
      findUnique: vi.fn(async ({ where }: any) => state.configs.find((c) => c.key === where.key) || null),
    },
    $transaction: vi.fn(async (arg: any) => (Array.isArray(arg) ? Promise.all(arg) : arg(prisma))),
  };

  // 事务里的数组式调用要真的执行
  prisma.miniProduct.count = prisma.miniProduct.count;
  return prisma;
}

/** 极简 where 匹配：只支持本测试用到的等值 / in / contains / 直接可调用 */
function matches(row: any, where: any = {}) {
  return Object.keys(where || {}).every((key) => {
    const cond = where[key];
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      if ('in' in cond) return cond.in.includes(row[key]);
      if ('lt' in cond) return row[key] < cond.lt;
      if ('contains' in cond) return String(row[key] || '').includes(cond.contains);
      return true;
    }
    return row[key] === cond;
  });
}

function seedProduct(overrides: any = {}) {
  return {
    id: 1,
    gameKey: 'delta_mobile',
    gameTitle: '三角洲手游',
    categoryKey: 'huhang',
    categoryTitle: '护航',
    title: '烽火地带 · 护航一小时',
    describe: '白金以上陪练',
    priceCents: 5800,
    originalPriceCents: 8800,
    tag: '热销',
    coverColor: 1,
    contents: '<p>详情</p>',
    saleCount: 326,
    sortOrder: 10,
    enabled: true,
    ...overrides,
  };
}

function seedSku(overrides: any = {}) {
  return {
    id: 11,
    productId: 1,
    name: '一小时',
    durationMin: 60,
    priceCents: 5800,
    originalPriceCents: 8800,
    desc: '1 小时连护航',
    sortOrder: 10,
    enabled: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------

describe('小程序 · 纯函数', () => {
  it('分转元保留两位', () => {
    expect(yuan(5800)).toBe(58);
    expect(yuan(5850)).toBe(58.5);
    expect(yuan(0)).toBe(0);
  });

  it('分类 tab id 可双向解析', () => {
    expect(typenameId(1, 1)).toBe(101);
    expect(parseTypenameId(101)).toEqual({ gameId: 1, categoryId: 1 });
    expect(parseTypenameId(205)).toEqual({ gameId: 2, categoryId: 5 });
  });

  it('时间格式化带补零', () => {
    const text = formatDateTime(new Date(2026, 0, 2, 3, 4));
    expect(text).toBe('2026-01-02 03:04');
    expect(formatDateTime(null)).toBe('');
  });
});

describe('小程序 · 商品', () => {
  it('列表把分换算成元，并给 has_more', async () => {
    const rows = [seedProduct({ id: 1 }), seedProduct({ id: 2, sortOrder: 20 })];
    const prisma = createFakePrisma({ products: rows });
    const service = new MiniCatalogService(prisma);

    const res = await service.list({ page: '1', pageSize: '1' });
    expect(res.items).toHaveLength(1);
    expect(res.total).toBe(2);
    expect(res.has_more).toBe(true);
    expect(res.items[0].price).toBe(58);
    expect(res.items[0].virtual_price).toBe(88);
    expect(res.items[0].typename).toBe('护航');
    expect(res.items[0].typename_id).toBe(101);
    expect(res.items[0].game_id).toBe(1);
  });

  it('typename_id 同时约束游戏与分类', async () => {
    const prisma = createFakePrisma({
      products: [
        seedProduct({ id: 1, gameKey: 'delta_mobile', categoryKey: 'huhang' }),
        seedProduct({ id: 2, gameKey: 'delta_pc', categoryKey: 'zudui' }),
      ],
    });
    const service = new MiniCatalogService(prisma);

    const res = await service.list({ typename_id: '204' });
    expect(res.items).toHaveLength(1);
    expect(res.items[0].id).toBe(2);
    expect(res.items[0].typename_id).toBe(204);
  });

  it('详情带规格，且没登录时收藏态为 0', async () => {
    const prisma = createFakePrisma({
      products: [seedProduct()],
      skus: [seedSku(), seedSku({ id: 12, name: '两小时', priceCents: 10800, sortOrder: 20 })],
    });
    const service = new MiniCatalogService(prisma);
    // findFirst 带 include 的返回要自己拼上 skus
    prisma.miniProduct.findFirst.mockImplementation(async () => ({
      ...seedProduct(),
      skus: prisma.__state.skus,
    }));

    const detail = await service.detail(1);
    expect(detail.servers).toHaveLength(2);
    expect(detail.servers[0].price).toBe(58);
    expect(detail.is_favorites).toBe(0);
    expect(detail.contents).toContain('详情');
  });

  it('商品不存在时报 404', async () => {
    const prisma = createFakePrisma({ products: [] });
    const service = new MiniCatalogService(prisma);
    await expect(service.detail(999)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('小程序 · 订单', () => {
  let prisma: any;
  let service: MiniOrderService;

  beforeEach(() => {
    prisma = createFakePrisma({ products: [seedProduct()], skus: [seedSku()] });
    service = new MiniOrderService(prisma, { push: vi.fn(async () => null), sync: vi.fn(async () => undefined) } as any, { calcAndValidate: vi.fn(), markUsed: vi.fn(), restore: vi.fn() } as any);
  });

  afterEach(() => {
    delete process.env.MINI_PAY_DEV_MODE;
    vi.useRealTimers();
  });

  it('价格由服务端按规格算，前端传什么价都不采信', async () => {
    const res = await service.create('user-1', {
      convoy_id: 1,
      spec_id: 11,
      count: 2,
      remark: '',
      // 故意塞一个前端价，服务端必须忽略
      price: 1,
      total: 1,
    } as any);

    expect(res.totalCents).toBe(5800 * 2);
    expect(res.total).toBe(116);
    expect(res.status).toBe('PENDING_PAY');

    const created = prisma.__state.orders[0];
    expect(created.totalCents).toBe(11600);
    expect(created.unitPriceCents).toBe(5800);
    expect(created.productTitle).toBe('烽火地带 · 护航一小时');
    expect(created.payExpireAt.getTime()).toBeGreaterThan(Date.now() + (MINI_PAY_TTL_MINUTES - 1) * 60 * 1000);
  });

  it('数量超过 10 会夹到 10', async () => {
    const res = await service.create('user-1', { convoy_id: 1, spec_id: 11, count: 99 } as any);
    expect(prisma.__state.orders[0].count).toBe(10);
    expect(res.totalCents).toBe(58000);
  });

  it('规格不属于该商品时拒绝', async () => {
    await expect(
      service.create('user-1', { convoy_id: 1, spec_id: 999 } as any),
    ).rejects.toThrow('规格不存在或已下架');
  });

  it('开发模式支付：订单流转为已支付', async () => {
    process.env.NODE_ENV = 'test';
    process.env.MINI_PAY_DEV_MODE = 'true';

    await service.create('user-1', { convoy_id: 1, spec_id: 11, count: 1 } as any);
    const res: any = await service.pay('user-1', 1);

    expect(res.dev).toBe(true);
    expect(res.payParams.package).toContain('prepay_id=dev_');
    expect(prisma.__state.orders[0].status).toBe('PAID');
    expect(prisma.__state.orders[0].paidAt).toBeInstanceOf(Date);
  });

  it('没配商户号又没开发开关：支付明确报未开通（不能假装成功）', async () => {
    process.env.NODE_ENV = 'test';
    await service.create('user-1', { convoy_id: 1, spec_id: 11, count: 1 } as any);
    await expect(service.pay('user-1', 1)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.__state.orders[0].status).toBe('PENDING_PAY');
  });

  it('已支付的单不能再次支付', async () => {
    await service.create('user-1', { convoy_id: 1, spec_id: 11 } as any);
    prisma.__state.orders[0].status = 'PAID';
    await expect(service.pay('user-1', 1)).rejects.toBeInstanceOf(ConflictException);
  });

  it('只有待支付能取消', async () => {
    await service.create('user-1', { convoy_id: 1, spec_id: 11 } as any);
    await service.cancel('user-1', 1);
    expect(prisma.__state.orders[0].status).toBe('CANCELLED');
    await expect(service.cancel('user-1', 1)).rejects.toBeInstanceOf(ConflictException);
  });

  it('别人的订单查不到（租户隔离）', async () => {
    await service.create('user-1', { convoy_id: 1, spec_id: 11 } as any);
    await expect(service.detail('user-2', 1)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('列表按状态分组过滤', async () => {
    await service.create('user-1', { convoy_id: 1, spec_id: 11 } as any);
    prisma.__state.orders[0].status = 'DONE';
    await service.create('user-1', { convoy_id: 1, spec_id: 11 } as any);

    const done = await service.list('user-1', 'DONE');
    expect(done.items).toHaveLength(1);
    const active = await service.list('user-1', 'ACTIVE');
    expect(active.items).toHaveLength(0);
    const all = await service.list('user-1');
    expect(all.items).toHaveLength(2);
  });
});
