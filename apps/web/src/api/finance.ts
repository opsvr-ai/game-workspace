import http from './client';

export const financeApi = {
  // ── 价格规则 ──
  priceRules: {
    list: (studioId?: string) => http.get('/finance/price-rules', { params: { studioId } }),
    create: (data: Record<string, unknown>) => http.post('/finance/price-rules', data),
    update: (id: string, data: Record<string, unknown>) => http.patch(`/finance/price-rules/${id}`, data),
    builtinModes: () => http.get('/finance/price-rules/builtin'),
  },

  // ── 客服/店长提成 ──
  commission: {
    listRules: (studioId?: string) => http.get('/finance/commission/rules', { params: { studioId } }),
    upsertRule: (data: Record<string, unknown>) => http.post('/finance/commission/rules', data),
    calculate: (month: string, studioId?: string) => http.post(`/finance/commission/calculate/${month}`, undefined, { params: { studioId } }),
    list: (month: string, studioId?: string) => http.get(`/finance/commission/${month}`, { params: { studioId } }),
    setLedgerStatus: (id: string, status: string) => http.patch(`/finance/commission/ledgers/${id}/status`, { status }),
    today: () => http.get('/finance/commission/today'),
    /** 只存「每日桥接目标」；两个「未达标惩罚比例」2026-09-30 已整条去掉 */
    saveBridgeRule: (data: { bridgeTarget: number }) =>
      http.put('/finance/commission/bridge-rule', data),
    /** 客服档位：按人存的默认派单范围 + 底薪（老板 2026-09-29） */
    csProfiles: () => http.get('/finance/commission/cs-profiles'),
    /**
     * 存某个客服的档位：默认派单范围 + 底薪 + 可选「这个人单独一套提成」
     * （老板 2026-09-30：「孙也照用，还是他单独一套？」→「我自己填写」）。
     * `commissionConfig` 传 null / 空对象 = 回到本店那一套；结构见后端 `common/cs-commission.ts`。
     */
    saveCsProfile: (data: {
      userId: string;
      poolScope?: string;
      csGroup?: string;
      baseSalaryYuan?: number | null;
      commissionConfig?: Record<string, number | string> | null;
    }) => http.put('/finance/commission/cs-profiles', data),
    /** 今日看板点开一行：这个客服今天发出的单 + 每张单的结果 */
    csTodayOrders: (userId?: string) =>
      http.get('/finance/commission/cs-today-orders', { params: { userId } }),
    /** 「今天我们店接的单」（老板 2026-09-30）：桥接店 / 线上俱乐部自己看今天接了多少、成功多少、不成功多少 */
    receivedToday: () => http.get('/finance/received-today'),
  },

  // ── 每日到账对账 ──
  reconciliation: {
    get: (day: string, studioId?: string) => http.get('/finance/reconciliation', { params: { day, studioId } }),
  },

  // ── 线上+桥接日历汇总 ──
  bridgeOnlineDaily: (month: string, studioId?: string) =>
    http.get('/finance/bridge-online-daily', { params: { month, studioId } }),

  profitDaily: (month: string, studioId?: string) =>
    http.get('/finance/profit-daily', { params: { month, studioId } }),

  /** 店长端「陪玩收益对比」：派给这个陪玩 vs 派到桥接/线上做首单不结，哪个挣得多。 */
  companionCompare: (month: string, studioId?: string) =>
    http.get('/finance/companion-compare', { params: { month, studioId } }),

  // ── 桥接返还台账 ──
  bridgeReturns: {
    list: (month: string) => http.get('/finance/bridge-returns', { params: { month } }),
    create: (data: { amount: number; date?: string; note?: string }) =>
      http.post('/finance/bridge-returns', data),
    remove: (id: string) => http.delete(`/finance/bridge-returns/${id}`),
  },

  // ── 每月固定支出项（房租/水电/网络/电话/其他）──
  expenseItems: {
    list: () => http.get('/finance/expense-items'),
    save: (items: Array<{ id?: string; name?: string; amount?: number }>) =>
      http.put('/finance/expense-items', { items }),
  },

  // ── 客户画像 / 私单风险工作台 ──
  riskQueue: {
    get: (studioId?: string) => http.get('/finance/risk-queue', { params: { studioId } }),
  },
  /** 低价搭档组合（老板 2026-10-04）：主陪 + 同一个搭档反复填最低价，拿这个去重点盯这 2 个人 */
  lowPricePairs: {
    get: (days?: number, studioId?: string) =>
      http.get('/finance/risk/low-price-pairs', { params: { days, studioId } }),
  },
};
