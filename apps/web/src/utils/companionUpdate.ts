/**
 * 陪玩端更新（老板 2026-12-22 定稿规则）：
 *  - 客户端开机后先静默更新，新版装好才进入工作；
 *  - 更新进行中，陪玩点「接单 / 开始服务 / 娱乐」等入口，统一提示「正在更新」，不进入模式；
 *  - 不再把更新推迟到空闲后，也不让接单/娱乐打断更新。
 *  - 前端的 5 秒热更倒计时 + 主进程静默更新状态（electronAPI.onUpdateState）都算「正在更新」。
 */
import { message } from './feedback';

let timer: ReturnType<typeof setTimeout> | null = null;
let scheduledBuild = '';
let desktopUpdating = false;

/** 主进程广播/查询到的静默更新状态。 */
export function setDesktopUpdateState(state: { updating?: boolean } | null | undefined): void {
  desktopUpdating = !!state?.updating;
}

export function isCompanionUpdating(): boolean {
  return !!timer || desktopUpdating;
}

export function scheduleCompanionUpdate(buildId: string): void {
  if (!buildId || scheduledBuild === buildId || timer) return;
  scheduledBuild = buildId;
  timer = setTimeout(() => {
    timer = null;
    scheduledBuild = '';
    try {
      localStorage.setItem('webBuildId', buildId);
      localStorage.setItem('webBuildReloadAt', String(Date.now()));
    } catch {
      /* ignore */
    }
    window.location.reload();
  }, 5000);
}

export function isCompanionUpdateScheduled(): boolean {
  return isCompanionUpdating();
}

/** 更新中有人尝试进入接单/娱乐：不取消更新，返回 true 让调用方提示「正在更新」。 */
export function cancelCompanionUpdateForService(): boolean {
  return isCompanionUpdating();
}

/**
 * 更新期间，所有「进入接单/娱乐」的入口统一拦住并提示「正在更新」：
 * 开始首单 / 续单 / 复购 / 接受邀请 / 代打 / 抢单 / 继续服务，以及模式按钮「接单 / 空闲 / 娱乐」。
 */
const SERVICE_ACTION_RE = /开始首单|开始服务|续单|复购|接受邀请|接受代打|同意邀请|抢单|立即接单|继续服务/;
const MODE_BUTTON_RE = /^(接单|空闲|娱乐)(中|模式|等单)?$/;

export function installCompanionUpdateClickGuard(): () => void {
  if (typeof document === 'undefined') return () => {};
  const handler = (event: Event) => {
    if (!isCompanionUpdating()) return;
    const target = event.target as HTMLElement | null;
    const el = target?.closest?.('button, [role="button"], a') as HTMLElement | null;
    const text = `${el?.innerText || el?.textContent || ''} ${target?.innerText || target?.textContent || ''}`.trim();
    const compact = (el?.innerText || el?.textContent || '').replace(/\s+/g, '');
    if (!SERVICE_ACTION_RE.test(text) && !MODE_BUTTON_RE.test(compact)) return;
    event.preventDefault();
    event.stopPropagation();
    void (event as any).stopImmediatePropagation?.();
    message.warning('正在更新');
  };
  document.addEventListener('click', handler, true);
  return () => document.removeEventListener('click', handler, true);
}
