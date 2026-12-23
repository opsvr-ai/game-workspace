import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { resolveConfigsRaw } from '../common/studio-config';

export interface CustomerProfitRow {
  customerId: string;
  customerCode?: string;
  wechatId?: string;
  orders: number;
  profitYuan: number;
  baselineYuan: number;
  score: number;
  qualified: boolean;
}

export interface CustomerProfitResult {
  companionId: string;
  customers: CustomerProfitRow[];
  qualifiedCount: number;
  averageScore: number;
  /** 基础分 = 已审核业绩总额折算工作室利润 ÷ 客户数，再对及格基准算分。 */
  baseScore: number;
  totalProfitYuan: number;
  totalBaselineYuan: number;
  orders: number;
  studioShareRate: number;
  referralBonusPct: number;
  profitPerOrderYuan: number;
  /** 已审核业绩总额（客户实付）。 */
  approvedRevenueYuan: number;
  /** 纳入考核的「近 30 天新增客户数」；老客户后续业绩不增加分母。 */
  customerCount: number;
  /** 每客户给工作室创造的利润。 */
  perCustomerProfitYuan: number;
  /** 近30天系统计时小时数 / 业绩金额折算小时数 / 差额小时数。 */
  systemHours: number;
  reportedHours: number;
  durationGapHours: number;
  /** 时长差额扣分（差多少小时 × 每小时扣多少分）。 */
  timeDeduction: number;
  battleBonus: number;
  compositeScore: number;
  tier: 'TOP' | 'MIDDLE' | 'LOW';
}

/**
 * 客户利润评分（2026-11-05 定稿）：
 * - 不认陪玩自己填的每单金额；
 * - 只认店长审核通过（APPROVED）的扫码业绩总额；
 * - 客户数 = 最近 30 天在系统里首次出现的新客户（按首单/首次关联算），不靠手动点添加成功；
 * - 老客户重新消费：业绩计入，但首单在 30 天前，不增加客户数；
 * - 每客户利润 = 近 30 天已审核业绩 × 工作室比例 ÷ 近 30 天新增客户数；
 * - 截图只加综合分，不改段位。
 */
@Injectable()
export class CustomerProfitService {
  constructor(private readonly prisma: PrismaService) {}

  private scoreOf(profit: number, baseline: number): number {
    if (baseline <= 0) return 0;
    if (profit < baseline) return Math.max(0, (profit / baseline) * 60);
    return Math.min(100, 60 + 40 * ((profit - baseline) / baseline));
  }

  async computeForCompanions(companionIds: string[]): Promise<Map<string, CustomerProfitResult>> {
    const result = new Map<string, CustomerProfitResult>();
    if (!companionIds.length) return result;
    const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const companionRows = await this.prisma.companion.findMany({
      where: { id: { in: companionIds } },
      select: { id: true, isSeniorStaff: true, revenueShare: true, studioId: true, manualTier: true },
    });
    const configOf = new Map<string, any>();
    for (const c of companionRows) {
      configOf.set(c.id, await resolveConfigsRaw(this.prisma, c.studioId, [
        'customer_profit.jimi_baseline',
        'customer_profit.middle_threshold',
        'customer_profit.top_threshold',
        'customer_profit.duration_gap_threshold_hours',
        'customer_profit.duration_gap_deduct_per_hour',
      ]));
    }

    const recruitRows = await this.prisma.companionRecruit.findMany({
      where: { recruitedCompanionId: { in: companionIds } },
      select: { recruitedCompanionId: true, bonusPct: true },
    });
    const referralMap = new Map(recruitRows.map((r) => [r.recruitedCompanionId, Number(r.bonusPct) || 0]));
    const rateOf = (c: any) => {
      const base = c.isSeniorStaff ? 0.3 : Math.min(0.9, Math.max(0.05, 1 - Number(c.revenueShare ?? 0.6)));
      return Math.min(0.9, Math.max(0.05, base - (referralMap.get(c.id) || 0)));
    };

    // 只认店长审核通过的「今日业绩」总额。
    const [reportSums, recentOrderRows, shotRows, sessionRows] = await Promise.all([
      this.prisma.expenseReport.groupBy({
        by: ['companionId'],
        where: {
          companionId: { in: companionIds },
          type: 'TODAY_REVENUE',
          status: 'APPROVED',
          createdAt: { gte: start },
        },
        _sum: { amount: true },
      }),
      // 客户数按「系统里首次出现这个客户的订单」算，不按手动点添加成功。
      this.prisma.order.findMany({
        where: { companionId: { in: companionIds }, customerId: { not: '' }, createdAt: { gte: start } },
        select: { companionId: true, customerId: true },
      }),
      this.prisma.battleScreenshot.findMany({
        where: { companionId: { in: companionIds }, createdAt: { gte: start } },
        select: { companionId: true, images: true, imageStatuses: true, status: true },
      }),
      this.prisma.orderSession.findMany({
        where: { companionId: { in: companionIds }, status: 'DONE', startedAt: { gte: start } },
        select: { companionId: true, duration: true, amount: true, startedAt: true, endedAt: true, totalPausedSec: true },
      }),
    ]);
    const oldOrderRows = await this.prisma.order.findMany({
      where: { companionId: { in: companionIds }, customerId: { not: '' }, createdAt: { lt: start } },
      select: { companionId: true, customerId: true },
    });
    const approvedRevenue = new Map<string, number>();
    for (const r of reportSums) if (r.companionId) approvedRevenue.set(r.companionId, Number(r._sum.amount || 0));
    const oldCustomerSet = new Map<string, Set<string>>();
    for (const o of oldOrderRows) {
      if (!o.companionId || !o.customerId) continue;
      const set = oldCustomerSet.get(o.companionId) || new Set<string>();
      set.add(o.customerId);
      oldCustomerSet.set(o.companionId, set);
    }
    const customerSetByCompanion = new Map<string, Set<string>>();
    for (const o of recentOrderRows) {
      if (!o.companionId || !o.customerId) continue;
      if (oldCustomerSet.get(o.companionId)?.has(o.customerId)) continue;
      const set = customerSetByCompanion.get(o.companionId) || new Set<string>();
      set.add(o.customerId);
      customerSetByCompanion.set(o.companionId, set);
    }
    const customerCount = new Map<string, number>();
    for (const [cid, set] of customerSetByCompanion) customerCount.set(cid, set.size);
    const shotCount = new Map<string, number>();
    for (const s of shotRows) {
      const statuses = Array.isArray(s.imageStatuses) ? (s.imageStatuses as string[]) : [];
      const n = statuses.length
        ? statuses.filter((x) => x === 'APPROVED').length
        : s.status === 'APPROVED' ? s.images.length : 0;
      shotCount.set(s.companionId, (shotCount.get(s.companionId) || 0) + n);
    }
    const sessionHours = new Map<string, number>();
    const sessionAmount = new Map<string, number>();
    for (const s of sessionRows) {
      if (!s.companionId || !s.startedAt) continue;
      const ended = s.endedAt ? new Date(s.endedAt).getTime() : Date.now();
      const sec = Math.max(0, (ended - new Date(s.startedAt).getTime()) / 1000 - Number(s.totalPausedSec || 0));
      const hours = sec / 3600;
      sessionHours.set(s.companionId, (sessionHours.get(s.companionId) || 0) + hours);
      sessionAmount.set(s.companionId, (sessionAmount.get(s.companionId) || 0) + Number(s.amount || 0));
    }

    for (const c of companionRows) {
      const cfg = configOf.get(c.id) || {};
      const middleThreshold = Number(cfg['customer_profit.middle_threshold'] ?? 60);
      const topThreshold = Number(cfg['customer_profit.top_threshold'] ?? 80);
      const baseline = Number(cfg['customer_profit.jimi_baseline'] ?? 35);
      const gapThreshold = Number(cfg['customer_profit.duration_gap_threshold_hours'] ?? 1);
      const deductPerHour = Number(cfg['customer_profit.duration_gap_deduct_per_hour'] ?? 5);
      const revenue = approvedRevenue.get(c.id) || 0;
      const customers = customerCount.get(c.id) || 0;
      const countForAvg = Math.max(1, customers);
      const rate = rateOf(c);
      const totalProfit = Math.round(revenue * rate * 100) / 100;
      const perCustomerProfit = Math.round((totalProfit / countForAvg) * 100) / 100;
      const rawBaseScore = revenue > 0 ? Math.round(this.scoreOf(perCustomerProfit, baseline) * 10) / 10 : 0;
      const systemHours = Math.round((sessionHours.get(c.id) || 0) * 10) / 10;
      const avgHourly = systemHours > 0 ? (sessionAmount.get(c.id) || 0) / systemHours : 0;
      const reportedHours = avgHourly > 0 ? Math.round((revenue / avgHourly) * 10) / 10 : 0;
      const durationGapHours = Math.max(0, Math.round((systemHours - reportedHours) * 10) / 10);
      const timeDeduction = durationGapHours > gapThreshold
        ? Math.round(durationGapHours * deductPerHour * 10) / 10
        : 0;
      const baseScore = Math.max(0, Math.round((rawBaseScore - timeDeduction) * 10) / 10);
      const battleBonus = Math.round(Math.min(8, (shotCount.get(c.id) || 0) / 30) * 10) / 10;
      const compositeScore = Math.min(100, Math.round((baseScore + battleBonus) * 10) / 10);
      let tier: 'TOP' | 'MIDDLE' | 'LOW' = baseScore >= topThreshold
        ? 'TOP'
        : baseScore >= middleThreshold
          ? 'MIDDLE'
          : 'LOW';
      // 新人还没有任何已审核业绩：先中等马起步。报过一次账之后完全按真实能力。
      const manualTier = (c as any).manualTier as string | null;
      if (manualTier && revenue <= 0) tier = manualTier as any;

      result.set(c.id, {
        companionId: c.id,
        customers: [],
        qualifiedCount: baseScore >= middleThreshold ? customers : 0,
        averageScore: baseScore,
        baseScore,
        totalProfitYuan: totalProfit,
        totalBaselineYuan: Math.round(baseline * countForAvg * 100) / 100,
        orders: customers,
        studioShareRate: Math.round(rate * 100),
        referralBonusPct: Math.round((referralMap.get(c.id) || 0) * 100),
        profitPerOrderYuan: perCustomerProfit,
        approvedRevenueYuan: Math.round(revenue * 100) / 100,
        customerCount: customers,
        perCustomerProfitYuan: perCustomerProfit,
        systemHours,
        reportedHours,
        durationGapHours,
        timeDeduction,
        battleBonus,
        compositeScore,
        tier,
      });
    }
    return result;
  }

  async computeOne(companionId: string): Promise<CustomerProfitResult | null> {
    return (await this.computeForCompanions([companionId])).get(companionId) || null;
  }
}

