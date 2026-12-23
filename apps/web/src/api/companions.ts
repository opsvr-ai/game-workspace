import http from './client';

export const companionsApi = {
  listWorkWechats: () => http.get('/companions/work-wechats'),
  list: (params?: any) => http.get('/companions', { params }),
  listPersonnel: (params?: any) => http.get('/personnel', { params }),
  /** 实时看板：谁跟谁在接单中 / 谁娱乐 / 谁空闲 + 在打什么游戏、打了多久（管理端） */
  liveBoard: (days = 1) => http.get('/companions/live-board', { params: { days } }),
  getById: (id: string) => http.get(`/companions/${id}`),
  updateStatus: (id: string, status: string) =>
    http.put(`/companions/${id}/status`, { status }),
  ranking: () => http.get('/companions/ranking'),
  customerProfit: () => http.get('/companions/me/customer-profit'),
  customerProfitRanking: () => http.get('/companions/customer-profit-ranking'),
  sendCommand: (id: string, command: string, params?: unknown) =>
    http.post(`/companions/${id}/command`, { command, params }),
  kick: (id: string) => http.post(`/companions/${id}/kick`),
  /** 店长 / 老板：人卡在「接单中」时，把在跑的会话收尾、放回空闲（不碰钱，老板 2026-10-11） */
  releaseSession: (id: string) => http.post(`/companions/${id}/release-session`),
  workbench: () => http.get('/companions/me/workbench'),
  todaySessions: (params?: { day?: string }) =>
    http.get('/companions/me/today-sessions', { params }),
  reportableSessions: (params?: { day?: string; unreported?: string }) =>
    http.get('/companions/me/reportable-sessions', { params }),
  dormantCustomers: () => http.get('/companions/me/dormant-customers'),
  notifyPrefs: () => http.get('/companions/me/notify-prefs'),
  setNotifyPrefs: (data: { notifyWhileBusy?: boolean; notifyWhileEntertainment?: boolean }) =>
    http.put('/companions/me/notify-prefs', data),
  wallet: () => http.get('/companions/me/wallet'),
  /** 我的业绩微信码（陪玩自己上传的收款码） */
  payoutQr: () => http.get('/companions/me/payout-qr'),
  setPayoutQr: (url: string) => http.put('/companions/me/payout-qr', { url }),
  requestWithdraw: (amount: number) => http.post('/companions/me/withdraw', { amount }),
  resign: (id: string) => http.post(`/companions/${id}/resign`),
  updateFinance: (id: string, data: { todayRevenue?: number; totalRevenue?: number; totalWithdrawn?: number; pendingWithdraw?: number; deposit?: number; note?: string }) => http.put(`/companions/${id}/finance`, data),
  /** 他一条条业绩记录（老板 2026-10-11）：他打的单 + 钱包记录，店长 / 老板可改可删 */
  moneyRecords: (id: string) => http.get(`/companions/${id}/money-records`),
  /** 改他这一单算的业绩 / 作废 / 恢复（`voided` 传 true / false） */
  updateMoneyOrderRecord: (
    id: string,
    orderId: string,
    data: { amount?: number; voided?: boolean; note?: string },
  ) => http.patch(`/companions/${id}/money-records/orders/${orderId}`, data),
  updateMoneyWalletRecord: (
    id: string,
    recordId: string,
    data: { amount?: number; createdAt?: string; note?: string },
  ) => http.patch(`/companions/${id}/money-records/wallet/${recordId}`, data),
  deleteMoneyWalletRecord: (id: string, recordId: string) =>
    http.delete(`/companions/${id}/money-records/wallet/${recordId}`),
  setSeniorStaff: (id: string, isSeniorStaff: boolean) => http.put(`/companions/${id}/senior-staff`, { isSeniorStaff }),
  requestProofNoCustomer: (note: string) => http.post('/companions/me/proof-no-customer', { note }),
  // Status blacklist
  getStatusBlacklist: (status: string) =>
    http.get('/companions/status-blacklist', { params: { status } }),
  listStatusBlacklists: () => http.get('/companions/status-blacklists'),
  addStatusBlacklist: (data: { status: string; processName: string; displayName?: string }) =>
    http.post('/companions/status-blacklist', data),
  removeStatusBlacklist: (entryId: string) =>
    http.delete(`/companions/status-blacklist/${entryId}`),
};
