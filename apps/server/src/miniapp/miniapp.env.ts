/**
 * 小程序（C 端）公共常量与工具
 *
 * 对外 id 规划（前端会 toInt，所以必须稳定的小整数）：
 * - 游戏：1 = 三角洲手游，2 = 三角洲端游
 * - 分类：1 = 护航，2 = 陪练，3 = 带新，4 = 组队，5 = 教学
 * - 分类 tab 的对外 id = 游戏 id * 100 + 分类 id（例：手游-护航 = 101），
 *   这样前端只传一个 typename_id 就能同时表达「哪个游戏 + 哪个分类」。
 *
 * 金额：库里一律存「分」，接口对客户端同时返回：
 * - price / virtual_price / unit_price / total —— 元（数字），前端直接展示；
 * - priceCents 等 —— 分（整数），后续接内部系统用。
 */

export const MINI_GAMES = [
  { id: 1, key: 'delta_mobile', title: '三角洲手游' },
  { id: 2, key: 'delta_pc', title: '三角洲端游' },
] as const;

export const MINI_CATEGORIES = [
  { id: 1, key: 'huhang', title: '护航' },
  { id: 2, key: 'peilian', title: '陪练' },
  { id: 3, key: 'daixin', title: '带新' },
  { id: 4, key: 'zudui', title: '组队' },
  { id: 5, key: 'jiaoxue', title: '教学' },
] as const;

export const MINI_ORDER_STATUS_TEXT: Record<string, string> = {
  PENDING_PAY: '待支付',
  PAID: '待接单',
  DISPATCHED: '已接单',
  IN_SERVICE: '服务中',
  DONE: '已完成',
  CANCELLED: '已取消',
  REFUNDING: '退款中',
};

/** 订单列表 tab → 状态集合（与前端 utils/theme.js 的 tabList 对齐） */
export const MINI_STATUS_GROUPS: Record<string, string[] | null> = {
  ALL: null,
  PENDING_PAY: ['PENDING_PAY'],
  ACTIVE: ['PAID', 'DISPATCHED', 'IN_SERVICE'],
  DONE: ['DONE'],
  CANCELLED: ['CANCELLED', 'REFUNDING'],
};

/** 未支付订单保留时长（分钟） */
export const MINI_PAY_TTL_MINUTES = 30;

/** 分 → 元（数字，保留两位小数） */
export function yuan(cents: number): number {
  return Math.round(Number(cents) || 0) / 100;
}

export function gameById(id: number) {
  return MINI_GAMES.find((g) => g.id === id) || null;
}

export function categoryById(id: number) {
  return MINI_CATEGORIES.find((c) => c.id === id) || null;
}

/** 分类 tab 对外 id */
export function typenameId(gameId: number, categoryId: number): number {
  return gameId * 100 + categoryId;
}

/** 对外 typename_id → { gameId, categoryId } */
export function parseTypenameId(id: number): { gameId: number; categoryId: number } {
  const n = Math.trunc(Number(id) || 0);
  return { gameId: Math.floor(n / 100), categoryId: n % 100 };
}

/** 订单号：CL + yyyyMMdd + 4 位序号（序号用自增 id 兜底，超出 4 位不截断） */
export function buildOrderNo(seq: number): string {
  const d = new Date();
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  const day = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  return `CL${day}${String(1000 + (seq % 9000))}`;
}

/** 数据库时间 → 前端要的 'YYYY-MM-DD HH:mm' */
export function formatDateTime(value?: Date | null): string {
  if (!value) return '';
  const d = new Date(value);
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 微信支付是否处于「开发模拟」模式：只在非生产 + 显式开关时生效 */
export function isMiniPayDevMode(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.MINI_PAY_DEV_MODE === 'true';
}

export function wechatMiniConfig(): { appId: string; appSecret: string } {
  return {
    appId: process.env.WECHAT_MINI_APPID || '',
    appSecret: process.env.WECHAT_MINI_SECRET || '',
  };
}
