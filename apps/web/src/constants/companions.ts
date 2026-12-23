/**
 * 陪玩/员工管理统一常量 — 所有角色共用
 *
 * 之前 ONLINE/BUSY 颜色在 CompanionListPage 中与 admin/CS 端相反，
 * 现在统一：ONLINE=red, IDLE=green, BUSY=gold, OFFLINE=default
 */

import { CompanionStatus } from '@chunlv/shared';
import { TEXT, SEMANTIC } from '../styles/tokens';

export const companionStatusConfig: Record<string, { color: string; label: string }> = {
  // 统一口径：AVAILABLE 只是在线等单，BUSY 是真的有订单在服务；避免把「空闲等单」误当成「正在接单」。
  AVAILABLE:     { color: 'green',  label: '空闲等单' },
  BUSY:          { color: 'red',    label: '服务中' },
  ENTERTAINMENT: { color: 'gold',   label: '娱乐中' },
  RESTING:       { color: 'orange', label: '休息中' },
  OFFLINE:       { color: 'default',label: '离线' },
};

/** 状态排序权重（用于列表排序，空闲排最前） */
export const STATUS_SORT: Record<string, number> = {
  AVAILABLE: 0,
  BUSY: 1,
  ENTERTAINMENT: 3,
  RESTING: 4,
  OFFLINE: 5,
};

export const modeLabels: Record<string, string> = {
  ENTERTAINMENT: '娱乐模式',
  WORK: '工作模式',
};

/** 心跳超时阈值（毫秒），超过此时间视为离线 */
export const HEARTBEAT_THRESHOLD = 120_000;

/**
 * 客服 / 店长 / 老板 的离线阈值放宽到 5 分钟。
 *
 * 老板 2026-09-21 报「hanlei1 又掉线了」：陪玩端主进程每 30 秒发一次心跳（不看窗口
 * 可见性），而客服端只有「窗口可见时」每 60 秒上报一次 cs-heartbeat。窗口最小化、
 * 收进托盘、或者某一次请求卡住，2 分钟就被判成离线，看起来就是「又掉线了」。
 * 陪玩仍然是 2 分钟（心跳密，超 2 分钟确实不正常）。
 */
export const STAFF_HEARTBEAT_THRESHOLD = 300_000;

export interface PersonnelLike {
  id?: string | null;
  role?: string | null;
  status?: string | null;
  lastHeartbeat?: string | null;
  /** 服务端按服务器时间算好的在线标记（/personnel 会下发）；有它就以它为准。 */
  isOnline?: boolean | null;
}

/**
 * 该人员当前是否在线。
 *
 * 优先用服务端下发的 isOnline：以前这里用「本机时间 - 心跳时间」来算，
 * 客户机系统时间只要偏了几分钟，整张人员列表就会全变成离线。
 * 没有 isOnline（老接口/别的列表）时才退回本地按心跳判断。
 */
export function isPersonnelOnline(p: PersonnelLike): boolean {
  if (typeof p.isOnline === 'boolean') return p.isOnline;
  if (p.lastHeartbeat) {
    const isStaff = !!p.role && p.role !== 'COMPANION';
    const limit = isStaff ? STAFF_HEARTBEAT_THRESHOLD : HEARTBEAT_THRESHOLD;
    return Date.now() - new Date(p.lastHeartbeat).getTime() < limit;
  }
  if (p.status) return p.status !== CompanionStatus.OFFLINE;
  return false;
}

/**
 * 人员列表分组权重 — 列表自上而下依次为：
 * 群聊（各页面单独固定在列表最上方，不走这里）→ 客服 → 店长/老板 →
 * 在线且空闲的陪玩 → 在线且接单中的陪玩 → 在线且娱乐中的陪玩 → 离线人员。
 *
 * 说明：只要处于离线状态，不论角色一律归到最后的「离线人员」，
 * 避免早已不上线的客服/店长长期占在最上面。
 */
export function personnelGroupRank(p: PersonnelLike): number {
  if (!isPersonnelOnline(p)) return 90; // 离线人员
  switch (p.role) {
    case 'CS':
      return 10; // 客服
    case 'ADMIN':
    case 'OWNER':
      return 20; // 店长 / 老板
    case 'COMPANION':
      switch (p.status) {
        case CompanionStatus.AVAILABLE:
          return 30; // 在线且空闲
        case CompanionStatus.BUSY:
          return 40; // 在线且接单中
        case CompanionStatus.ENTERTAINMENT:
          return 50; // 在线且娱乐中
        case CompanionStatus.RESTING:
          return 60; // 在线但休息，排在离线之前
        default:
          return 65; // 在线但状态未知
      }
    default:
      return 70;
  }
}

/** 状态圆点用的色值（配合头像右下角的状态点，比一排彩色 Tag 更清爽、易读） */
export const STATUS_DOT: Record<string, string> = {
  green: '#22C55E',
  red: SEMANTIC.danger,
  gold: SEMANTIC.warning,
  orange: '#F97316',
  default: TEXT.tertiary,
};

/**
 * 人员对外展示的状态：离线优先（心跳超时即离线），其次查状态字典，
 * 最后兜底「在线」。
 */
export function displayStatus(p: PersonnelLike): { label: string; color: string } {
  if (!isPersonnelOnline(p)) return { label: '离线', color: 'default' };
  if (p.status && p.status !== CompanionStatus.OFFLINE) {
    return companionStatusConfig[p.status] || { label: p.status, color: 'default' };
  }
  return { label: '在线', color: 'green' };
}

/** 人员状态圆点颜色（取 displayStatus 的 color 再映射成色值） */
export function statusDotColor(p: PersonnelLike): string {
  return STATUS_DOT[displayStatus(p).color] || TEXT.tertiary;
}
