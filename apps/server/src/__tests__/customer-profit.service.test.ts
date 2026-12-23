import { describe, it, expect, vi } from 'vitest';
import { CustomerProfitService } from '../companions/customer-profit.service';

describe('CustomerProfitService 业绩总额/客户数', () => {
  it('同样 10000 业绩：1 个客户强于 10 个客户；客户多但业绩低会不及格', async () => {
    const prisma: any = {
      companion: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'a', isSeniorStaff: false, revenueShare: 0.6, studioId: 's', manualTier: 'MIDDLE' },
          { id: 'b', isSeniorStaff: false, revenueShare: 0.6, studioId: 's', manualTier: 'MIDDLE' },
          { id: 'c', isSeniorStaff: false, revenueShare: 0.6, studioId: 's', manualTier: 'MIDDLE' },
        ]),
      },
      expenseReport: {
        groupBy: vi.fn().mockResolvedValue([
          { companionId: 'a', _sum: { amount: 10000 } },
          { companionId: 'b', _sum: { amount: 10000 } },
          { companionId: 'c', _sum: { amount: 700 } },
        ]),
      },
      order: {
        findMany: vi.fn()
          .mockResolvedValueOnce([
            { id: 'oa1', companionId: 'a', customerId: 'ca1' },
            ...Array.from({ length: 10 }, (_, i) => ({ id: `ob${i}`, companionId: 'b', customerId: `cb${i}` })),
            ...Array.from({ length: 10 }, (_, i) => ({ id: `oc${i}`, companionId: 'c', customerId: `cc${i}` })),
          ])
          .mockResolvedValueOnce([]),
      },
      battleScreenshot: { findMany: vi.fn().mockResolvedValue([]) },
      orderSession: { findMany: vi.fn().mockResolvedValue([]) },
      companionRecruit: { findMany: vi.fn().mockResolvedValue([]) },
      systemConfig: { findMany: vi.fn().mockResolvedValue([]) },
      studioConfig: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new CustomerProfitService(prisma);
    const map = await service.computeForCompanions(['a', 'b', 'c']);
    const a = map.get('a')!; const b = map.get('b')!; const c = map.get('c')!;
    expect(a.customerCount).toBe(1);
    expect(b.customerCount).toBe(10);
    expect(a.baseScore).toBe(100);
    expect(b.baseScore).toBe(100);
    expect(c.perCustomerProfitYuan).toBe(28);
    expect(c.baseScore).toBeLessThan(60);
    expect(a.baseScore).toBeGreaterThan(c.baseScore);
    expect(b.approvedRevenueYuan).toBe(10000);
  });
});
