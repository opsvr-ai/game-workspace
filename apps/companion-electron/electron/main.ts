// craftsman-ignore: TS001,TS003
import { app, BrowserWindow, Menu, ipcMain, safeStorage, powerMonitor, shell, session, screen } from 'electron';
import path from 'path';
import fs from 'fs';
import { execFile, execFileSync, spawn } from 'child_process';

import { store } from './store';
import { getServerUrl } from './config';
import { logger } from './logger';
import { connectWebSocket, disconnectWebSocket, emitStatus, onWsEvent, isConnected } from './websocket';
import { handleUpdateCommand, checkForUpdates, getClientUpdateState } from './updater';
import { createTray, destroyTray, setTrayReloadHandler, updateTrayRole } from './tray';
import { PAGE_BUSY_PROBE, decidePageReload } from './reload-policy';
import {
  SHELL_BRAND,
  isCompanionRole,
  isStaffRole,
  normalizeShellRole,
  shellTitle,
  shouldStartCapture,
  type ShellRole,
} from './role-policy';
import { startCapture, stopCaptureAndFlush, cleanupStaleCaptures, flushAllPending, pauseCapture, resumeCapture, captureNow } from './capture';
import { handleStatusChanged, handleIdleRestSleep, ensureHibernateEnabled, setAppPassword, setAppPasswordHash, verifyAppPassword } from './screen-lock';
import {
  decideBannerRoute,
  isFullscreenKicked,
  resolveBannerMode,
  type BannerFsMode,
  type ForegroundProbe,
} from './banner-policy';

// 机器台账 / 远程一键诊断：把这块电脑报给服务端，并领远程任务回来执行。
// 说明见 electron/machine-agent.js（和客服端同一套实现）。
const { createMachineAgent } = require('./machine-agent');

// 老机器 GPU 崩溃后，下一次启动直接走软件渲染；正常机器不受影响。
if (process.env.CHUNLV_DISABLE_GPU === '1' || store.get('disableGpu') === true) {
  app.disableHardwareAcceleration();
}
let rendererCrashTimes: number[] = [];

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
// 统一客户端（2026-10-17）：一个安装包按网页登录角色自适应，不再按包名写死身份。
// 初始必须是 UNKNOWN —— 老代码写死 'COMPANION'，未登录/会话过期的机器会被当成陪玩
// 去改电源设置、开截图、按陪玩口径上报。真实角色由网页 auth:setRole 写进来。
let currentRole: ShellRole = 'UNKNOWN';
// 网页 setStudioName 写进来的工作室名（持久化，重启后标题仍能带品牌）。
let currentStudioName = '';
// 托盘实例：托盘没建起来（返回 null）时不能走「关窗口=隐藏」，否则窗口再也叫不回来。
let companionTray: ReturnType<typeof createTray> = null;

// 语音提醒必须在没有用户点击的情况下也能播：Electron 默认按 Chromium 自动播放策略
// 会把到点提醒的 Audio.play() 静默拦掉，表现就是「弹窗有、语音一点没有」。
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// 允许局域网 http 地址使用麦克风/媒体接口
app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', getServerUrl().replace(/\/$/, ''));

// 主进程未捕获异常兜底：不要让原生 Electron “Error” 弹窗卡住客户端。
// EPIPE 等日志管道错误已经在上层吞掉，这里只记录，不弹窗、不闪退。
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception in main process', {
    error: String(err?.stack || err?.message || err),
  });
});

/** 清空本地登录状态和“记住账号密码”，避免下次启动自动登录旧账号。 */
function clearAuthState(): void {
  store.set('token', '');
  store.set('refreshToken', '');
  store.set('companionId', '');
  store.set('savedCredentials', '');
  store.set('username', '');
  store.set('companionName', '');
  store.set('lastStatus', '');
  store.set('screenLocked', '');
  disconnectWebSocket();
}

/** 角色 / 工作室名变化后刷新所有用户可见的品牌文案（中性「蠢驴电竞」）。 */
function refreshShellUi(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitle(shellTitle(currentRole, currentStudioName, app.getVersion()));
  }
  updateTrayRole(currentRole, currentStudioName);
}

/**
 * 把主窗口从托盘 / 最小化 / 任务栏后面拉回前台。
 * 桌面图标第二次启动、点托盘、点横幅都走这里：
 * 只 show() 不 restore() 的话，窗口最小化时 show 不会还原（老板 2026-10-21：
 * 孙可双击桌面图标没界面，点托盘才出来）。
 */
function showMainWindow(): boolean {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return false;
  try {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    // Windows 前台锁定：只 focus 有时还会被游戏/资源管理器压在后面。
    // 用 alwaysOnTop 闪一下强制激活，再恢复普通层级（和聊天窗口同一套做法）。
    win.setAlwaysOnTop(true);
    win.setAlwaysOnTop(false);
    return true;
  } catch {
    return false;
  }
}

/**
 * 把「当前角色」应用到整个外壳：持久化、窗口标题、托盘提示/菜单、陪玩专属能力。
 *
 * 统一客户端的角色切换**全部**走这一个入口：网页 auth:setRole、退出登录（→ UNKNOWN）、
 * 启动恢复。客服账号登进来时，陪玩专属能力（休眠/截图/状态托盘/退出密码）一条都不会挂上。
 */
function applyRole(role: unknown, opts: { persist?: boolean } = {}): void {
  const previous = currentRole;
  const next = normalizeShellRole(role);
  currentRole = next;
  if (opts.persist !== false) store.set('currentRole', next);
  refreshShellUi();
  if (isCompanionRole(next)) {
    // 「休息 = 整机休眠」是陪玩专属：只有真正登进来的陪玩才动这台机器的电源设置。
    // 以前这段在 whenReady 里无条件执行，客服机器也被一起改了（老板 2026-10-17 统一客户端）。
    // 只在角色真的变化时执行，页面热更/会话续期重复调 setRole 时不必反复跑 powercfg。
    if (previous !== next) ensureHibernateEnabled();
  } else if (isCompanionRole(previous)) {
    // 从陪玩切成员工 / 未登录：立刻停掉工作记录截图，别让客服机器继续录屏；
    // 已经截下的按正常流程补传，不留脏数据。
    void stopCaptureAndFlush();
  }
  logger.info('Shell role applied', { role: next, previous, persisted: opts.persist !== false });
}

/**
 * 启动时恢复上次的角色（只恢复「安全的部分」）。
 *
 * - 上次是客服 / 店长 / 老板：直接按员工角色起 —— 本来就没有陪玩能力，安全；
 * - 上次是陪玩、或没有记录：先按 UNKNOWN（中性）起，等网页 auth:setRole 再打开陪玩能力。
 *   不能让「还没登录 / 会话已过期」的机器被当成陪玩去改电源设置、开截图。
 */
function restoreShellState(): void {
  currentStudioName = String(store.get('studioName') || '');
  const lastRole = normalizeShellRole(store.get('currentRole'));
  currentRole = isStaffRole(lastRole) ? lastRole : 'UNKNOWN';
  logger.info('Shell role restored at startup', { stored: lastRole, effective: currentRole });
}

/**
 * 清掉历史遗留的错误启动项：曾把映射盘 Z:\Program Files\... 写进 Startup，
 * 导致的后果是每次开机弹「系统找不到指定的驱动器」。正常启动由 SystemHelper
 * 在用户会话里拉起客户端，不需要这个 bat。
 */
function repairBrokenStartupEntry(): void {
  try {
    const startup = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    if (!fs.existsSync(startup)) return;
    for (const name of fs.readdirSync(startup)) {
      if (!/\.(bat|cmd)$/i.test(name)) continue;
      const file = path.join(startup, name);
      let text = '';
      try { text = fs.readFileSync(file, 'utf-8'); } catch { continue; }
      if (/Z:\\Program Files|Z:\\Program Files \(x86\)/i.test(text)) {
        try {
          fs.unlinkSync(file);
          logger.warn('Removed broken Z: startup entry', { file });
        } catch { /* 没有权限就留给下一次 */ }
      }
    }
  } catch (e: any) {
    logger.debug('Startup entry repair skipped', { error: e?.message || String(e) });
  }
}

// WebSocket 优先用 7 天有效期的 refreshToken，避免 accessToken 过期后主进程连不上
function getWsToken(): string {
  return (store.get('refreshToken') as string) || (store.get('token') as string) || '';
}

/** 从服务端同步全店统一的客户端管理员密码哈希（只存哈希，不存明文）。 */
async function syncClientAdminPassword(): Promise<boolean> {
  try {
    // 这个接口 AuthGuard 要的是 access token；以前发送 refreshToken 每次都被 401，
    // 结果全店密码改了客户端也同步不到。
    let token = (store.get('token') as string) || '';
    if (!token) token = await refreshAccessToken();
    if (!token) return false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`${getServerUrl()}/api/auth/client-admin-password`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && attempt === 0) {
        token = await refreshAccessToken();
        if (!token) return false;
        continue;
      }
      if (!res.ok) return false;
      const body: any = await res.json();
      const hash = String(body?.data?.hash || '');
      if (hash) {
        setAppPasswordHash(hash);
        return true;
      }
      return false;
    }
  } catch { /* 网络失败就用本机缓存 */ }
  return false;
}

/** 随客户端打包的「电脑清理」脚本路径（开发时用 public 下的同一份）。 */
function cleanupScriptPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'cleanup-leftovers.ps1');
  return path.join(__dirname, '../public/cleanup-leftovers.ps1');
}

/** 读取脚本刚写出的 JSON 报告（桌面 uninstalled-leftovers-*.json）。 */
function readCleanupReport(): any[] {
  try {
    const dir = app.getPath('desktop');
    const files = fs.readdirSync(dir)
      .filter((n) => /^uninstalled-leftovers-.*\.json$/i.test(n))
      .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    if (!files.length) return [];
    const raw = fs.readFileSync(path.join(dir, files[0].n), 'utf8').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function runCleanupScript(quarantine: boolean | 'purge'): Promise<{ ok: boolean; items?: any[]; output?: string; error?: string }> {
  const script = cleanupScriptPath();
  if (!fs.existsSync(script)) return { ok: false, error: `清理脚本不存在：${script}` };
  return await new Promise((resolve) => {
    const args = ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', script];
    if (quarantine === 'purge') args.push('-Purge');
    else if (quarantine) args.push('-Quarantine');
    execFile('powershell.exe', args, {
      windowsHide: true,
      timeout: 5 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      const text = String(stdout || '');
      if (err && !quarantine) {
        resolve({ ok: false, error: String(stderr || err.message || err).trim().slice(0, 2000) });
        return;
      }
      resolve({
        ok: true,
        items: readCleanupReport(),
        output: text.trim().slice(-3000) || String(stderr || '').trim().slice(-1000),
      });
    });
  });
}

/** 深度清理脚本：失效快捷方式 / 服务 / 计划任务 / 卸载项。 */
function deepCleanupScriptPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'deep-cleanup-uninstalled.ps1');
  return path.join(__dirname, '../public/deep-cleanup-uninstalled.ps1');
}

function readDeepCleanupReport(): any[] {
  try {
    const dir = app.getPath('desktop');
    const files = fs.readdirSync(dir)
      .filter((n) => /^deep-cleanup-.*\.json$/i.test(n))
      .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    if (!files.length) return [];
    const raw = fs.readFileSync(path.join(dir, files[0].n), 'utf8').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function runDeepCleanupScript(apply: boolean): Promise<{ ok: boolean; items?: any[]; output?: string; error?: string }> {
  const script = deepCleanupScriptPath();
  if (!fs.existsSync(script)) return { ok: false, error: `深度清理脚本不存在：${script}` };
  return await new Promise((resolve) => {
    const args = ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', script];
    if (apply) args.push('-Apply');
    execFile('powershell.exe', args, {
      windowsHide: true,
      timeout: 5 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, error: String(stderr || err.message || err).trim().slice(0, 2000) });
        return;
      }
      resolve({ ok: true, items: readDeepCleanupReport(), output: String(stdout || '').trim().slice(-3000) });
    });
  });
}

/** 图片/视频清理脚本：只扫用户目录，-Apply 移动到隔离目录。 */
function mediaCleanupScriptPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'media-cleanup-uninstalled.ps1');
  return path.join(__dirname, '../public/media-cleanup-uninstalled.ps1');
}

function readMediaCleanupReport(): any[] {
  try {
    const dir = app.getPath('desktop');
    const files = fs.readdirSync(dir)
      .filter((n) => /^media-cleanup-.*\.json$/i.test(n))
      .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    if (!files.length) return [];
    const raw = fs.readFileSync(path.join(dir, files[0].n), 'utf8').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function runMediaCleanupScript(apply: boolean): Promise<{ ok: boolean; items?: any[]; output?: string; error?: string }> {
  const script = mediaCleanupScriptPath();
  if (!fs.existsSync(script)) return { ok: false, error: `图片视频清理脚本不存在：${script}` };
  return await new Promise((resolve) => {
    const args = ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', script];
    if (apply) args.push('-Apply');
    execFile('powershell.exe', args, {
      windowsHide: true,
      timeout: 10 * 60 * 1000,
      maxBuffer: 32 * 1024 * 1024,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, error: String(stderr || err.message || err).trim().slice(0, 2000) });
        return;
      }
      resolve({ ok: true, items: readMediaCleanupReport(), output: String(stdout || '').trim().slice(-3000) });
    });
  });
}

type SavedWindowBounds = {
  width?: number;
  height?: number;
  x?: number;
  y?: number;
};

function getWindowBoundsKey(userId?: string): string {
  return `window.bounds:${userId || 'default'}`;
}

function loadWindowBounds(userId?: string): SavedWindowBounds {
  const key = getWindowBoundsKey(userId);
  try {
    const raw = store.get(key);
    if (raw && typeof raw === 'object') {
      const b = raw as SavedWindowBounds;
      if (Number.isFinite(b.width) && Number.isFinite(b.height)) {
        return b;
      }
    }
  } catch {}
  return { width: 1280, height: 800 };
}

function clampBoundsToDisplay(bounds: SavedWindowBounds): SavedWindowBounds {
  const work = screen.getPrimaryDisplay().workArea;
  const width = Math.max(900, Math.min(bounds.width || 1280, work.width));
  const height = Math.max(600, Math.min(bounds.height || 800, work.height));
  const x = bounds.x == null ? undefined : Math.max(work.x, Math.min(bounds.x, work.x + work.width - width));
  const y = bounds.y == null ? undefined : Math.max(work.y, Math.min(bounds.y, work.y + work.height - height));
  return { width, height, x, y };
}

let saveWindowBoundsTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSaveWindowBounds(win: BrowserWindow): void {
  if (!win || win.isDestroyed()) return;
  if (saveWindowBoundsTimer) clearTimeout(saveWindowBoundsTimer);
  saveWindowBoundsTimer = setTimeout(() => {
    const userId = (store.get('currentUserId') as string) || '';
    if (!userId || !win || win.isDestroyed()) return;
    const bounds = win.getBounds();
    store.set(getWindowBoundsKey(userId), bounds);
  }, 600);
}

// 登录页地址带版本号做 cache-busting，避免 Electron 会话缓存返回旧前端。
function getLoginUrl(): string {
  const base = getServerUrl().replace(/\/$/, '') + '/login';
  // 每次启动都带时间戳，确保即使历史磁盘缓存残留，也一定加载最新 index.html。
  return `${base}?v=${app.getVersion()}&t=${Date.now()}`;
}

// ── 连不上服务器时的兜底（2026-10-17 从客服端外壳移植）─────────────────────
// 老板报过「客服端窗口整片深蓝，一个字都没有」：那是页面根本没加载成功，
// 老客户端什么都不显示，看着像电脑坏了。现在补三件事（和客服端保持同一套行为）：
//   ① 每次登录页加载失败/超时都写日志 + 回传 /api/agent/client-error，以后有据可查；
//   ② 窗口里直接显示人话（连不上服务器 + 原因 + 重试按钮），不再是空白窗口；
//   ③ 每 10 秒自动重试一次，托盘里也能点「重新加载页面」。
// 关键约束：**只在登录页加载失败时动手**，正常页面（含正在使用的页面）一律不打断。
let loadAttempts = 0;
let loadOk = false;
// Chromium 失败时也会提交一张错误页并触发 did-finish-load，而 getURL() 还报着原地址 ——
// 只看 URL 会把失败当成功，把重试计数和自动重试一起清掉。
let loadFailed = false;
let loadWatchdog: ReturnType<typeof setTimeout> | null = null;
let autoRetryTimer: ReturnType<typeof setTimeout> | null = null;
// 连不上服务器时不要每 10 秒无限重拉整个登录页：退避到最多 5 分钟一次。
// 2026-11-27 老板：10 个 Electron 进程不停重试，把网卡带宽打满。
let retryDelayMs = 10_000;
const MAX_RETRY_DELAY_MS = 5 * 60_000;

/** 把「登录页加载失败」回传服务端，落到 client-errors/（客服端同款接口，公开不用令牌）。 */
function reportLoadFailure(desc: string, code: number | string): void {
  try {
    const base = getServerUrl().replace(/\/$/, '');
    const payload = {
      ip: '',
      user: String(store.get('currentUsername') || ''),
      // 统一客户端：这里报真实角色（未登录/旧网页不报时才落 UNKNOWN）。
      role: currentRole,
      appVersion: app.getVersion(),
      page: 'companion-shell',
      url: getLoginUrl(),
      phase: 'companion-page-load',
      status: code === 'timeout' ? null : typeof code === 'number' ? code : null,
      message: String(desc || ''),
      detail: `attempts=${loadAttempts} code=${code}`,
      ua: '',
    };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    fetch(`${base}/api/agent/client-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
  } catch {
    /* 上报失败不影响兜底页 */
  }
}

/**
 * 兜底页：深蓝底 + 人话 + 重试按钮（点按钮走 IPC app:reload，不整页刷新）。
 * 文案用中性品牌「蠢驴电竞客户端」，不再写「陪玩 / 客服」。
 */
function buildLoadErrorHtml(detail: string): string {
  const serverUrl = getServerUrl().replace(/\/$/, '');
  const loginUrl = `${serverUrl}/login`;
  const html =
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<title>蠢驴电竞客户端 · 连不上服务器</title><style>' +
    'body{margin:0;height:100vh;background:#0B1024;color:#e6e9f5;font-family:"Microsoft YaHei","微软雅黑",Arial,sans-serif;display:flex;align-items:center;justify-content:center}' +
    '.box{max-width:640px;padding:0 28px;text-align:center}' +
    '.icon{font-size:44px}h1{font-size:20px;margin:14px 0 10px;font-weight:600}' +
    'p{font-size:13px;line-height:1.9;color:#aeb6d4;margin:6px 0}' +
    'code{color:#8fb2ff;word-break:break-all}' +
    'button{margin-top:18px;padding:10px 26px;font-size:15px;border:0;border-radius:8px;background:#1677ff;color:#fff;cursor:pointer}' +
    'button:hover{background:#0958d9}' +
    '.tip{margin-top:18px;font-size:12px;color:#7b83a3;line-height:1.9}' +
    '</style></head><body><div class="box"><div class="icon">📡</div>' +
    '<h1>连不上服务器，页面没打开</h1>' +
    '<p>服务器地址：<code>' + escapeHtml(loginUrl) + '</code></p>' +
    '<p>原因：' + escapeHtml(detail || '未知') + '</p>' +
    '<p>已经重试 <b>' + loadAttempts + '</b> 次，每 10 秒会自动再试一次。</p>' +
    '<button id="r">立即重新加载</button>' +
    '<div class="tip">先确认这台电脑能上网、把 VPN / 代理（v2rayN、加速器之类）关掉再点重试。<br>' +
    '一直不行就把这张页面拍给管理员，或在这台电脑上重装一次蠢驴电竞客户端。</div>' +
    '<script>document.getElementById("r").onclick=function(){if(window.electronAPI&&window.electronAPI.reloadApp){window.electronAPI.reloadApp();}};</script>' +
    '</div></body></html>';
  return 'data:text/html;charset=utf-8;base64,' + Buffer.from(html, 'utf-8').toString('base64');
}

/** 加载登录页（启动 / 重试 / 托盘 / 兜底页按钮 / 退出登录都走这里）。 */
function loadLoginPage(reason: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  loadOk = false;
  loadFailed = false;
  if (loadWatchdog) clearTimeout(loadWatchdog);
  // 只保留一个重试定时器，防止失败回调叠出多个并行重试。
  if (autoRetryTimer) clearTimeout(autoRetryTimer);
  // 30 秒还没加载完就当成失败（服务器没响应时 Chromium 可能一直转圈、不报错）。
  loadWatchdog = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed() || loadOk) return;
    onPageLoadFailure('页面加载超时（服务器没响应）', 'timeout');
  }, 30000);
  logger.info('Load login page', { reason, attempt: loadAttempts });
  mainWindow.loadURL(getLoginUrl());
}

/** 登录页加载失败：记日志 / 上报 / 显示兜底页 / 退避重试。 */
function onPageLoadFailure(desc: string, code: number | string): void {
  loadAttempts += 1;
  loadFailed = true;
  if (loadWatchdog) clearTimeout(loadWatchdog);
  logger.warn('Login page load failed', { attempt: loadAttempts, code, desc, retryDelayMs });
  reportLoadFailure(desc, code);
  // 先把 Chromium 里还没结束的导航停掉，避免超时后旧请求继续占带宽。
  try {
    mainWindow?.webContents.stop();
  } catch { /* ignore */ }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.loadURL(buildLoadErrorHtml(`${desc}（${code}）`));
  }
  if (autoRetryTimer) clearTimeout(autoRetryTimer);
  autoRetryTimer = setTimeout(() => loadLoginPage('auto-retry'), retryDelayMs);
  retryDelayMs = Math.min(MAX_RETRY_DELAY_MS, retryDelayMs * 2);
}

/**
 * 陪玩接单中不自动更新，避免更新时退出进程打断服务计时/截图。
 * 但别再像以前那样「接单中直接跳过整轮检查」：开机时正好在接单的话，这一轮就不查了，
 * 得再等 30 分钟（老板 2026-10-03 要「每次开机都能更新成功」）。
 * 现在照样发起检查，performUpdate 里的 waitUntilIdle 会等这单结束再动手。
 */
function maybeCheckUpdates(): void {
  void checkForUpdates();
}

// 更新流程是由看门狗把 zip 直接覆盖解压到 C:\Program Files\陪玩管理，
// 不会再跑一次 NSIS 安装器。老机器如果快捷方式还指向旧目录
// （陪玩管理 / 客服管理 / 蠢驴电竞 / @chunlvcompanion-electron），更新后快捷方式就会变空白或消失。
// 因此客户端每次启动时，都在当前用户桌面 / 开始菜单重建/校正「蠢驴电竞」快捷方式，
// 确保它永远指向本次正在运行的 exe。
// 注意：安装目录 / exe 名不动（看门狗和自动更新都用它），安装器/开始菜单显示名已改「蠢驴电竞」；
// 这里把存量机器（自动更新不跑安装器）的开始菜单也补成中性名。
function ensureDesktopShortcut(): void {
  // 开发模式（electron.exe）不创建快捷方式，避免污染开发机桌面。
  if (!app.isPackaged) return;

  let target = '';
  try {
    target = app.getPath('exe');
  } catch {
    return;
  }
  if (!target || !fs.existsSync(target)) return;

  let desktop = '';
  try {
    desktop = app.getPath('desktop');
  } catch {
    return;
  }
  // 统一客户端只保留一个中性品牌：桌面 / 开始菜单都叫「蠢驴电竞」。
  const desktopLnk = path.join(desktop, '蠢驴电竞.lnk');
  const dir = path.dirname(target);
  let publicDesktop = '';
  try {
    publicDesktop = path.join(path.dirname(app.getPath('home')), 'Public', 'Desktop');
  } catch {
    publicDesktop = '';
  }
  // 当前用户的开始菜单（普通权限可写）；公共开始菜单只清理（perMachine 安装的那份需要管理员，删不掉就留给安装器）。
  let userStartMenu = '';
  let commonStartMenu = '';
  try {
    userStartMenu = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  } catch {
    userStartMenu = '';
  }
  try {
    commonStartMenu = path.join(String(process.env.ProgramData || 'C:\\ProgramData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  } catch {
    commonStartMenu = '';
  }
  const userStartLnk = userStartMenu ? path.join(userStartMenu, '蠢驴电竞.lnk') : '';
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const script = [
    `$ErrorActionPreference='SilentlyContinue'`,
    `$w=New-Object -ComObject WScript.Shell`,
    `$s=$w.CreateShortcut(${q(desktopLnk)})`,
    `$s.TargetPath=${q(target)}`,
    `$s.WorkingDirectory=${q(dir)}`,
    `$s.IconLocation=${q(`${target},0`)}`,
    `$s.Description='蠢驴电竞'`,
    `$s.Save()`,
    // 开始菜单：新装机器的安装器已经建了公共「蠢驴电竞.lnk」；存量机器（自动更新不跑安装器）只有旧的
    // 「陪玩管理.lnk」，这里补一个用户级「蠢驴电竞.lnk」。已有中性快捷方式时不再重复建，避免两个入口。
    `$startDirs = @(${q(userStartMenu)}${commonStartMenu ? `,${q(commonStartMenu)}` : ''})`,
    `$hasNeutral = $false`,
    `foreach($d in $startDirs){ if (Test-Path -LiteralPath (Join-Path $d '蠢驴电竞.lnk')) { $hasNeutral = $true } }`,
    `if (-not $hasNeutral -and ${userStartLnk ? `(Test-Path -LiteralPath ${q(userStartMenu)})` : '$false'}) {`,
    `  $u=$w.CreateShortcut(${q(userStartLnk)})`,
    `  $u.TargetPath=${q(target)}`,
    `  $u.WorkingDirectory=${q(dir)}`,
    `  $u.IconLocation=${q(`${target},0`)}`,
    `  $u.Description='蠢驴电竞'`,
    `  $u.Save()`,
    `}`,
    // 清理旧名称/旧目录造成的失效或重复快捷方式，避免桌面出现空白图标或三四个一样的图标。
    // 旧名字包含：陪玩管理（老陪玩端）、客服管理（客服端）、蠢驴电竞（更老的品牌）、chunlv（旧目录名）。
    // 注意：枚举快捷方式必须用 -Path，不能用 -LiteralPath，否则 *.lnk 不会被展开，
    // 旧快捷方式就一直删不掉，才会出现桌面上两个图标。
    `$desktops = @(${q(desktop)}${publicDesktop ? `,${q(publicDesktop)}` : ''})`,
    `foreach($d in $desktops){`,
    `  Get-ChildItem -Path (Join-Path $d '*.lnk') -File -ErrorAction SilentlyContinue | ForEach-Object {`,
    // 旧品牌快捷方式：不管它当前指向的旧 exe 还在不在，一律删掉。
    // 以前只在「目标不存在 / 指向当前 exe」时才删，结果旧的「陪玩管理」指向旧目录仍然有效，
    // 于是桌面上一直同时有「蠢驴电竞」和「陪玩管理」两个图标。
    `    if ($_.Name -match '陪玩管理|客服管理|chunlv') { Remove-Item -LiteralPath $_.FullName -Force; return }`,
    `    if ($_.Name -notmatch '蠢驴电竞') { return }`,
    `    if ($_.FullName -eq ${q(desktopLnk)}) { return }`,
    // 只有确认本机标准快捷方式已经存在，才清理另一个桌面上的重复项；
    // 否则「本机快捷方式没建出来、公共桌面那个又被删了」就会一个图标都不剩。
    `    if (-not (Test-Path -LiteralPath ${q(desktopLnk)})) { return }`,
    `    $t=$w.CreateShortcut($_.FullName).TargetPath`,
    `    if (-not $t -or -not (Test-Path -LiteralPath $t) -or ($t -ieq ${q(target)})) { Remove-Item -LiteralPath $_.FullName -Force }`,
    `  }`,
    `}`,
    `foreach($d in $startDirs){`,
    `  if (-not (Test-Path -LiteralPath $d)) { continue }`,
    `  Get-ChildItem -Path (Join-Path $d '*.lnk') -File -ErrorAction SilentlyContinue | ForEach-Object {`,
    `    if ($_.Name -match '陪玩管理|客服管理|chunlv') { Remove-Item -LiteralPath $_.FullName -Force }`,
    `  }`,
    `}`,
  ].join(';');

  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true },
    (err) => {
      if (err) logger.warn('Shortcut repair failed', { target, error: err?.message || String(err) });
    },
  );
}

// 看门狗更新完会等客户端自报「我起来了」（C:\ProgramData\chunlv\client-healthy.json）：
// 等不到就整目录回滚到更新前那一版。这个是「这次更新到底有没有把客户端搞坏」的判据，
// 所以只要主进程起来了就写，之后每分钟刷新一次时间戳。
function writeHealthMarker(): void {
  try {
    const dir = 'C:\\ProgramData\\chunlv';
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'client-healthy.json'),
      JSON.stringify({ version: app.getVersion(), exePath: app.getPath('exe'), at: Date.now() }),
      'utf-8',
    );
  } catch {
    // 写不了就算了：没见过这个标记的机器上，看门狗不会按它回滚，只是少一层保护。
  }
}

/**
 * 问页面一句「现在有没有还没提交的内容」（登记处见 apps/web/src/utils/busyGuard.ts）。
 *
 * 为什么要问：老板 2026-10-08 报「发布订单或者聊天的时候 软件经常会刷新一下 然后好不容易输入的东西就全没了」。
 * 主进程够不着网页的模块，只能 executeJavaScript 问 window 上那个口子（名字见 reload-policy.ts）。
 *
 * **问不到就当「没在写」**：页面还没加载完 / 还是更老的网页 / 渲染进程崩了，都会走到这里。
 * 那时候按老办法正常换版 —— 「偶尔多刷一下」比「机器永远卡在旧版本」轻得多。
 */
async function pageHasUnsavedInput(): Promise<boolean> {
  const wc = mainWindow?.webContents;
  if (!wc || wc.isDestroyed()) return false;
  try {
    const busy = await wc.executeJavaScript(PAGE_BUSY_PROBE, true);
    return busy === true;
  } catch {
    return false;
  }
}

// 前端热更：陪玩不需要彻底退出客户端。主进程定时询问服务器最新前端版本，
// 一旦发现变了，只刷新当前页面（webContents.reload），不杀进程、不弹 UAC。
async function checkFrontendVersion(): Promise<void> {
  try {
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/api/agent/frontend-version`);
    const json = (await res.json()) as any;
    const version = json?.data?.version;
    if (!version) return;

    const previous = (store.get('webVersion') as string) || '';
    if (!previous) {
      store.set('webVersion', version);
      return;
    }
    if (previous !== version) {
      const decision = decidePageReload({
        kind: 'frontend-version',
        hasWindow: Boolean(mainWindow && !mainWindow.isDestroyed()),
        quitting: isQuitting,
        pageBusy: await pageHasUnsavedInput(),
      });
      if (decision.deferred) {
        // 页面在写：**版号先不记**，下一个周期再发现一次换版。
        // （记了就不会重试 —— 网页那边 beforeunload 把这次 reload 拦掉，机器就永远停在旧界面。）
        logger.info('Frontend version changed, but page is busy — defer reload', { previous, version });
        return;
      }
      store.set('webVersion', version);
      if (!decision.reload) {
        // 窗口没了 / 正在退出：没什么可刷的，版号照记（下次开窗口本来就会重新拉最新页面）。
        logger.info('Frontend version changed, nothing to reload', { previous, version, reason: decision.reason });
        return;
      }
      logger.info('Frontend version changed, reloading page', { previous, version });
      mainWindow!.webContents.reload();
    }
  } catch (err: any) {
    logger.warn('Frontend version check failed (non-fatal)', { error: err?.message });
  }
}

// 每次启动先清一次 HTTP 缓存，确保加载到服务端最新前端。
async function clearSessionCache(): Promise<void> {
  try {
    await session.defaultSession.clearCache();
  } catch {
    // 忽略清理失败，不阻塞启动
  }
}

const STORE_KEYS = new Set([
  'token',
  'refreshToken',
  'companionId',
  'currentUserId',
  'currentUsername',
  // 统一客户端：上次登录角色 + 上次的工作室名（重启后先恢复品牌文案用）。
  // 角色只决定「UI/能力口径」，真正的陪玩能力仍要等网页 auth:setRole 确认。
  'currentRole',
  'studioName',
  'appPassword',
  'notificationPrefs',
  'notifyWhileBusy',
  'disableGpu',
  'notifSound',
  'notifVolume',
  // 全屏打游戏时弹不弹窗：三档设置 + 本机学习标记 + 「本机陪玩端是新策略」的能力标记。
  // 老键 bannerMuteWhileFullscreen 只留作读迁移，新代码不再写它（2026-10-08）。
  'bannerMuteWhileFullscreen',
  'bannerFullscreenMode',
  'bannerKicksGame',
  'bannerPolicyVersion',
  'screenLocked',
  'lastStatus',
  'username',
  'companionName',
]);

let blacklistGuardTimer: ReturnType<typeof setInterval> | null = null;
let activeBlacklist: string[] = [];
let activeWhitelist: string[] = [];

/**
 * 上报一次自动杀进程，服务端「进程黑名单管理」里能看到是谁、什么时候、杀了什么进程。
 * 以前杀完不留痕迹，出现“游戏怎么突然掉了”时根本查不到原因。
 */
function reportAutoKill(processName: string, success: boolean, resultText?: string): void {
  // 启动器「杀了就立刻拉起」时，事件监听会一秒内连着命中好几次，这里按进程名限流。
  const now = Date.now();
  if (now - (killReportAt.get(processName) || 0) < KILL_REPORT_COOLDOWN_MS) return;
  killReportAt.set(processName, now);
  void (async () => {
    try {
      const token = await refreshAccessToken();
      if (!token) return;
      // 路径必须是 /api/processes/kill-report：服务端那个控制器是 @Controller('processes')，
      // 这里以前写成 /api/process-blacklist/kill-report（404），于是杀进程日志一条都没记上
      // —— 老板 2026-10-03 报「杀了查不出来」就是这个。web 端一直用的是 /processes/reports，是对的。
      await fetch(`${getServerUrl()}/api/processes/kill-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ processName, pid: 0, success, resultText, triggeredBy: 'AUTO_IDLE' }),
      });
    } catch {
      /* 上报失败不影响杀进程 */
    }
  })();
}

/**
 * 黑名单杀进程的提示。
 *
 * 老板 2026-10-03 报「杀的时候右下角怎么没提示」：以前这里走 Electron 系统通知
 * （new Notification），Windows 的「专注助手」/ 通知总开关一关就什么都看不见，
 * 全屏打游戏时更是直接被系统吞掉。改成陪玩端已有的右下角置顶小窗
 * （跟群聊广播、新单提醒同一套，全屏游戏里也压在最上层），保证「看得见」。
 *
 * 老板再报「右下角还是一直弹提示」：老版本（1.0.20261003）每 10 秒弹一次，完全没去重；
 * 上一版改成按「进程名」去重也不对 —— 进程名从头到尾都没变，怎么限流都会重复弹。
 * 现在按「进程实例」（PID）去重：一个实例只杀一次、只提示一次；
 * 进程被启动器重新拉起来（新 PID）才算新的一次，这时才再杀、再提示。
 *
 * 老板要的「杀进程倒计时提示」也在这里：每次真要动手前，先在右下角弹一个
 * 5 秒倒计时小窗（进度条走完就杀）；杀成功不再补弹第二个窗，
 * 所以「一次启动」＝「一次杀 + 一次提示」。
 */
/** 提示冷却：同一进程名的提示别挤在一起（启动器一秒拉起好几次时兜底）。 */
const killNoticeAt = new Map<string, number>();
const KILL_NOTICE_COOLDOWN_MS = 60 * 1000;
/** 处理过的进程实例：processName -> 处理过的 PID 集合（按实例去重的关键）。 */
const handledPids = new Map<string, Set<number>>();
/** 正有一个实例在倒计时/执行中的进程名，别让事件和兜底扫描同时安排两次。 */
const handlingNames = new Set<string>();
/** 杀之前的倒计时秒数（右下角进度条正好走完）。 */
const KILL_COUNTDOWN_SECONDS = 5;
/** 杀进程上报也要限流：启动器「杀了又拉起」时一秒能刷出好几条日志。 */
const killReportAt = new Map<string, number>();
const KILL_REPORT_COOLDOWN_MS = 30 * 1000;
/** 兜底扫描间隔：监听器好用就 60 秒，起不来就退回 3 秒快扫（见 scheduleProcessWatcherRestart）。 */
let blacklistSweepIntervalMs = 60_000;
/** 守卫还在跑上一轮（tasklist / taskkill 没回来）时，别叠加下一轮。 */
let blacklistGuardRunning = false;
/** 进程启动监听器（常驻 PowerShell 子进程）的状态。 */
let processWatcher: ReturnType<typeof spawn> | null = null;
let processWatcherReady = false;
let processWatcherFailures = 0;
let processWatcherRestart: ReturnType<typeof setTimeout> | null = null;
let processWatcherOut = '';

function popupNotice(title: string, body: string, icon: string, hint?: string, seconds = 8): void {
  try {
    showBroadcastPopup({ title, body, icon, hint, seconds });
  } catch (err) {
    // 老板 2026-10-25：彻底不要 Windows Toast；横幅失败就只记日志，不退回系统通知。
    logger.warn('Kill notice popup failed', { error: (err as Error)?.message });
  }
}

/** 这个进程名现在该不该弹提示（按进程名限流，见 KILL_NOTICE_COOLDOWN_MS）。 */
function shouldNotice(processName: string): boolean {
  const now = Date.now();
  if (now - (killNoticeAt.get(processName) || 0) < KILL_NOTICE_COOLDOWN_MS) return false;
  killNoticeAt.set(processName, now);
  return true;
}

function startBlacklistGuard(blacklist: Array<{ processName: string; processPath?: string | null }>, whitelist: Array<{ processName: string }>) {
  activeBlacklist = (blacklist || []).map((b) => b.processName).filter(Boolean);
  activeWhitelist = (whitelist || []).map((w) => w.processName).filter(Boolean);
  // 名单变了：只清掉「已经不在黑名单里」的实例记录，名单没变就别重置，
  // 否则服务端重推一次 blacklist:update，同一次启动就会被再杀一遍、再弹一次。
  for (const name of Array.from(handledPids.keys())) {
    if (!activeBlacklist.includes(name)) handledPids.delete(name);
  }
  // 以前这里不留任何痕迹，游戏被杀了也查不出是谁干的，这里补上。
  logger.info('Blacklist guard updated', {
    blacklist: activeBlacklist,
    whitelistCount: activeWhitelist.length,
    lastStatus: store.get('lastStatus') || '',
    armed: activeBlacklist.length > 0 && guardArmed(),
  });
  if (activeBlacklist.length === 0) {
    stopProcessWatcher();
    if (blacklistGuardTimer) {
      clearInterval(blacklistGuardTimer);
      blacklistGuardTimer = null;
    }
    return;
  }
  // 主力：常驻监听进程启动事件；兜底：低频扫描（监听器起不来时自动变成 3 秒快扫）。
  ensureProcessWatcher();
  setBlacklistSweepInterval(blacklistSweepIntervalMs);
  // 名单刚变（比如刚从接单切成空闲）时立刻扫一次，已经在跑的游戏不用等下一个周期。
  void runBlacklistGuard();
}

/**
 * 这个进程现在有哪些 PID 在跑。
 * 黑名单里存的是进程名，但「去重」必须按实例（PID）来 —— 进程名从头到尾不变，
 * 只按进程名限流就会出现老板报的「一直弹」。
 */
function listRunningPids(image: string): Promise<number[]> {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/NH', '/FO', 'CSV'], (err, stdout) => {
      if (err) return resolve([]);
      const pids: number[] = [];
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const m = line.match(/^"([^"]+)","(\d+)"/);
        if (m && m[1].toLowerCase() === image.toLowerCase()) pids.push(Number(m[2]));
      }
      resolve(pids);
    });
  });
}

/** 黑名单里存的是进程名，统一补成 xxx.exe 再比对。 */
function toImageName(name: string): string {
  const trimmed = (name || '').trim();
  return trimmed.toLowerCase().endsWith('.exe') ? trimmed : `${trimmed}.exe`;
}

/**
 * 登录成功就按服务端下发的名单动手。
 *
 * 名单本身已经由服务端按「陪玩当前状态」算好了（空闲杀什么、娱乐杀什么、
 * 休息杀什么，都是管理端按状态分别配的），客户端不用再自己按状态判断该不该动手。
 * 老板 2026-10-04 报的「娱乐中不杀 python.exe」就是这里的老毛病：
 * 以前写死只有本机 lastStatus === 'AVAILABLE' 才动手，娱乐中的名单等于白下发。
 * 该不该杀、杀谁，全看服务端下发的 blacklist 内容。
 */
function guardArmed(): boolean {
  // 没登录（拿不到令牌）时一律不动手。
  return !!store.get('token');
}

/**
 * 黑名单进程被发现了（进程启动事件，或兜底扫描扫到）。
 *
 * 「启动一次杀一次、一次提示」都在这里：
 *   1) 先看这台机器上这个进程有哪些 PID，只处理「没见过的新实例」，处理过的直接跳过；
 *   2) 真要动手前先弹 5 秒倒计时（老板要的“倒计时提示”），到点再杀；
 *   3) 杀成功不再补弹第二个窗，所以一次启动就只有这一次提示。
 */
async function handleBlacklistedProcess(name: string): Promise<void> {
  // 事件和兜底扫描可能同时到：同一个进程名只让一个流程在跑。
  if (handlingNames.has(name)) return;
  const image = toImageName(name);
  const running = await listRunningPids(image);
  if (running.length === 0) return;
  const handled = handledPids.get(name) || new Set<number>();
  const fresh = running.filter((pid) => !handled.has(pid));
  if (fresh.length === 0) return; // 这批实例处理过了：不重复杀、不重复弹
  for (const pid of fresh) handled.add(pid);
  handledPids.set(name, handled);
  handlingNames.add(name);
  try {
    // 提示按进程名限流：启动器一秒拉起好几次时只弹第一条，但每一条都照杀。
    const notice = shouldNotice(name);
    if (notice) {
      logger.info('Blacklist countdown started', { processName: name, pids: Array.from(fresh) });
      popupNotice(
        '黑名单进程即将结束',
        `检测到「${name}」，${KILL_COUNTDOWN_SECONDS} 秒后自动结束。`,
        '🛡️',
        '倒计时走完会自动结束，无需手动操作',
        KILL_COUNTDOWN_SECONDS,
      );
      await new Promise((r) => setTimeout(r, KILL_COUNTDOWN_SECONDS * 1000));
    }
    // 倒计时这几秒里它可能自己退了，也可能状态已切回接单、黑名单被撤掉：
    // 退过 / 已不在当前名单里都不再动手，避免“已经开始服务还被杀”。
    if (!activeBlacklist.includes(name)) return;
    if ((await listRunningPids(image)).length === 0) return;
    logger.warn('Killing blacklisted process', {
      processName: name,
      pids: Array.from(fresh),
      reason: 'process start detected',
    });
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/F', '/IM', image, '/T'], (err) => {
        if (err) logger.warn('Kill blacklisted process failed', { processName: name, error: err.message });
        reportAutoKill(name, !err, err?.message);
        // 成功时倒计时小窗已经把话说清楚了；只有失败才补一条，别弹两次。
        if (err) popupNotice('黑名单执行失败', `没能结束「${name}」（${err.message}）`, '⚠️');
        resolve();
      });
    });
  } finally {
    handlingNames.delete(name);
  }
}

/** 兜底扫描：登录后按服务端下发的名单动手（启动事件没抓到的靠它补）。 */
async function runBlacklistGuard(): Promise<void> {
  if (!guardArmed()) return;
  if (blacklistGuardRunning) return;
  blacklistGuardRunning = true;
  try {
    for (const name of activeBlacklist) {
      if (activeWhitelist.includes(name)) continue;
      await handleBlacklistedProcess(name);
    }
  } finally {
    blacklistGuardRunning = false;
  }
}

/** 换兜底扫描的频率（监听器起来/挂掉时都要换）。 */
function setBlacklistSweepInterval(ms: number): void {
  if (blacklistGuardTimer && blacklistSweepIntervalMs === ms) return;
  blacklistSweepIntervalMs = ms;
  if (blacklistGuardTimer) clearInterval(blacklistGuardTimer);
  blacklistGuardTimer = setInterval(() => {
    void runBlacklistGuard();
  }, ms);
}

/**
 * 进程启动监听：老板 2026-10-03「不要每 10 秒杀一次，检测到启动了再杀」。
 *
 * 以前每 10 秒 tasklist 全表扫一遍：游戏被启动器重新拉起来后最多能跑 10 秒
 * （人都进到登录界面了），而且这一轮杀完下一轮又扫到，提示也跟着刷。
 * 现在改成一个常驻 PowerShell 子进程订阅 WMI 的进程创建事件，事件一到就 taskkill：
 *   1) Win32_ProcessStartTrace —— 内核事件，谁启动的进程都能立刻看到（要管理员权限）；
 *   2) 拿不到就退到 __InstanceCreationEvent(WITHIN 1) —— 同样是 WMI 在 C++ 那边等，
 *      不用我们自己反复起进程；
 *   3) 两个都订阅不上（普通用户权限受限最常见）才退回 3 秒一次的 tasklist 快扫。
 */
const PROCESS_WATCH_SCRIPT = `
$ErrorActionPreference = 'Continue'
$mode = ''
try {
  Register-WmiEvent -Class Win32_ProcessStartTrace -SourceIdentifier chunlvProcStart -ErrorAction Stop | Out-Null
  $mode = 'TRACE'
} catch {
  Write-Output ('ERR trace-subscribe-failed: ' + $_.Exception.Message)
}
if (-not $mode) {
  try {
    $q = "SELECT * FROM __InstanceCreationEvent WITHIN 1 WHERE TargetInstance ISA 'Win32_Process'"
    Register-WmiEvent -Query $q -SourceIdentifier chunlvProcStart -ErrorAction Stop | Out-Null
    $mode = 'POLL1S'
  } catch {
    Write-Output ('ERR poll-subscribe-failed: ' + $_.Exception.Message)
  }
}
if (-not $mode) { exit 3 }
Write-Output ('READY ' + $mode)
[Console]::Out.Flush()
while ($true) {
  $ev = $null
  try { $ev = Wait-Event -SourceIdentifier chunlvProcStart -Timeout 60 -ErrorAction Stop } catch {
    Write-Output ('ERR wait-failed: ' + $_.Exception.Message)
    exit 4
  }
  if ($null -eq $ev) { Write-Output 'PING'; [Console]::Out.Flush(); continue }
  foreach ($e in @($ev)) {
    $n = ''
    try { $n = $e.SourceEventArgs.NewEvent.ProcessName } catch {}
    if (-not $n) { try { $n = $e.SourceEventArgs.NewEvent.TargetInstance.Name } catch {} }
    if ($n) { Write-Output ('START ' + $n) }
    Remove-Event -EventIdentifier $e.EventIdentifier -ErrorAction SilentlyContinue
  }
  [Console]::Out.Flush()
}
`;

/** 监听器吐出来的一行：READY/START/PING/ERR。 */
function handleProcessWatcherLine(line: string): void {
  if (line.startsWith('READY ')) {
    processWatcherReady = true;
    processWatcherFailures = 0;
    setBlacklistSweepInterval(60_000);
    logger.info('Process-start watcher ready', { mode: line.slice(6).trim(), blacklist: activeBlacklist });
    return;
  }
  if (line.startsWith('START ')) {
    const name = line.slice(6).trim();
    if (!name || !guardArmed()) return;
    if (activeWhitelist.some((w) => w.toLowerCase() === name.toLowerCase())) return;
    const hit = activeBlacklist.find((b) => toImageName(b).toLowerCase() === name.toLowerCase());
    if (!hit) return;
    logger.info('Blacklisted process start detected', { processName: name });
    void handleBlacklistedProcess(hit);
    return;
  }
  if (line.startsWith('ERR ')) {
    logger.warn('Process-start watcher reported error', { line: line.slice(0, 300) });
    return;
  }
  if (line && line !== 'PING') logger.info('Process-start watcher line', { line: line.slice(0, 200) });
}

/** 关掉监听器（黑名单清空了、或者客户端要退出）。 */
function stopProcessWatcher(): void {
  if (processWatcherRestart) {
    clearTimeout(processWatcherRestart);
    processWatcherRestart = null;
  }
  const child = processWatcher;
  processWatcher = null;
  processWatcherReady = false;
  processWatcherOut = '';
  if (child) {
    try { child.kill(); } catch { /* ignore */ }
    logger.info('Process-start watcher stopped');
  }
}

/** 监听器挂了：退避重启；连着起不来就先退到 3 秒快扫，保证「还能杀」。 */
function scheduleProcessWatcherRestart(): void {
  if (processWatcherRestart) return;
  if (activeBlacklist.length === 0) return;
  processWatcherFailures += 1;
  // 连着 3 次起不来（多半是普通用户权限订阅不了 WMI）：别每 5 秒重试一次，
  // 先退到 3 秒快扫，监听器 10 分钟后再试一次。
  const degraded = processWatcherFailures >= 3;
  if (degraded) setBlacklistSweepInterval(3_000);
  const delay = degraded ? 10 * 60 * 1000 : Math.min(5_000 * processWatcherFailures, 60_000);
  logger.warn('Process-start watcher restart scheduled', { delayMs: delay, failures: processWatcherFailures });
  processWatcherRestart = setTimeout(() => {
    processWatcherRestart = null;
    ensureProcessWatcher();
  }, delay);
}

/** 起监听器（已经在跑就什么都不做）。 */
function ensureProcessWatcher(): void {
  if (activeBlacklist.length === 0) {
    stopProcessWatcher();
    return;
  }
  if (processWatcher || processWatcherRestart) return;
  let child: ReturnType<typeof spawn>;
  try {
    // 以前这里用 -EncodedCommand（base64）传脚本，结果在装了安全软件（360 等）的机器上
    // 会被直接拦掉：powershell 立刻退出、退出码 0xFFFFFFFF、一个字都不输出
    // —— 老板 2026-10-03 报「王甲振那台一直不按新逻辑走」就是它（详见 CHANGELOG）。
    // 改成把脚本落地成 .ps1 再用 -File 跑，同一份脚本在所有机器上都能起来。
    const scriptPath = path.join(app.getPath('userData'), 'process-watch.ps1');
    try {
      // 加 BOM：PowerShell 5.1 没 BOM 时会按 GBK 读，脚本里的中文/特殊字符会乱掉。
      fs.writeFileSync(scriptPath, `\uFEFF${PROCESS_WATCH_SCRIPT}`, 'utf8');
    } catch (werr: any) {
      logger.warn('Failed to write process watcher script', { error: werr?.message || werr });
    }
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err: any) {
    logger.warn('Failed to start process-start watcher', { error: err?.message || err });
    scheduleProcessWatcherRestart();
    return;
  }
  processWatcher = child;
  processWatcherReady = false;
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    processWatcherOut += chunk;
    let idx = processWatcherOut.indexOf('\n');
    while (idx >= 0) {
      const raw = processWatcherOut.slice(0, idx);
      processWatcherOut = processWatcherOut.slice(idx + 1);
      const line = raw.replace(/\r$/, '').trim();
      if (line) handleProcessWatcherLine(line);
      idx = processWatcherOut.indexOf('\n');
    }
    // 万一脚本一直不换行，别让缓冲无限涨。
    if (processWatcherOut.length > 8192) processWatcherOut = '';
  });
  child.stderr?.on('data', (chunk: any) => {
    const text = String(chunk || '').trim();
    if (text) logger.warn('Process-start watcher stderr', { text: text.slice(0, 300) });
  });
  child.on('error', (err) => {
    logger.warn('Process-start watcher error', { error: err?.message });
  });
  child.on('exit', (code) => {
    processWatcher = null;
    processWatcherReady = false;
    logger.warn('Process-start watcher exited', { code, blacklistCount: activeBlacklist.length });
    scheduleProcessWatcherRestart();
  });
  logger.info('Process-start watcher starting', { blacklist: activeBlacklist });
}

/** 用 7 天有效期的 refreshToken 换一个新的 accessToken，避免采集上传时 token 已过期。 */
async function refreshAccessToken(): Promise<string> {
  const refreshToken = (store.get('refreshToken') as string) || '';
  if (!refreshToken) return (store.get('token') as string) || '';
  try {
    const res = await fetch(`${getServerUrl()}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    const json = (await res.json()) as any;
    const accessToken = json?.data?.accessToken as string | undefined;
    if (accessToken) {
      store.set('token', accessToken);
      return accessToken;
    }
  } catch {}
  return (store.get('token') as string) || '';
}

// WebSocket 被服务端拒绝（accessToken 15 分钟过期最典型）时：换新令牌再连。
// 之前主进程只会傻重连，拿着过期令牌连一天都连不上，弹窗也就一整天收不到。
let wsReloginAt = 0;
async function refreshWsTokenAndReconnect(): Promise<void> {
  const now = Date.now();
  // 换令牌要打接口，失败时不要死循环狂刷
  if (now - wsReloginAt < 30_000) return;
  wsReloginAt = now;
  const next = await refreshAccessToken();
  if (!next) return;
  logger.warn('WS reconnecting with refreshed token');
  connectWebSocket(getServerUrl(), next, (store.get('companionId') || '') as string, refreshWsTokenAndReconnect);
}

let lastCollectAt = 0;
async function collectAndReportProcesses(tokenOverride?: string) {
  const token = tokenOverride || (store.get('token') as string);
  if (!token) return;
  // 页面里多个 useSocket 实例都会收到 pc:command，这里在 IPC 汇聚点做 5 秒去重，
  // 避免同一指令被重复上报。token 校验放在去重之前，防止无 token 的空调用误占去重位。
  const collectNow = Date.now();
  if (collectNow - lastCollectAt < 5000) return;
  lastCollectAt = collectNow;
  // 同时采集「正在运行的进程」和「已安装软件」，用已安装软件的中文名给运行进程配中文显示名。
  const psCmd = String.raw`$paths = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
$installed = Get-ItemProperty $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.DisplayName -notmatch '更新|Update|Hotfix|补丁|Driver|驱动|Runtime|Redistributable|SDK|Language|语言' } | ForEach-Object {
  $exe = ''
  if ($_.DisplayIcon) { try { $i = ($_.DisplayIcon -split ',')[0]; if ($i -match '\.exe$' -and $i -notmatch '(?i)unins|setup|install') { $exe = [IO.Path]::GetFileName($i) } } catch {} }
  [PSCustomObject]@{ name = $_.DisplayName; exe = $exe }
}
$running = Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
  $p = $_
  $exe = ''
  try {
    if ($p.Path) { $exe = [IO.Path]::GetFileName($p.Path) }
  } catch {}
  if (-not $exe) {
    $exe = $p.ProcessName
    if ($exe -and $exe -notmatch '(?i)\.exe$') { $exe = "$exe.exe" }
  }
  if ($exe) { [PSCustomObject]@{ name = $exe; exe = $exe } }
} | Sort-Object exe -Unique
[PSCustomObject]@{ running = @($running); installed = @($installed) } | ConvertTo-Json -Depth 4 -Compress`;
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psCmd],
    { windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    async (err, stdout) => {
      if (err) return;
      let running: Array<{ name: string; exe: string }> = [];
      let installed: Array<{ name: string; exe: string }> = [];
      try {
        const parsed = JSON.parse(stdout);
        running = (parsed.running || []) as Array<{ name: string; exe: string }>;
        installed = (parsed.installed || []) as Array<{ name: string; exe: string }>;
      } catch {
        return;
      }
      // 建立 exe（小写）→ 中文名的映射
      const nameMap = new Map<string, string>();
      for (const s of installed) {
        const exe = (s.exe || '').trim();
        if (exe) nameMap.set(exe.toLowerCase(), s.name);
      }
      const seen = new Set<string>();
      const processes: Array<{ name: string; exe: string }> = [];
      // 运行中的进程优先（用中文名），匹配不到就用 exe
      for (const r of running) {
        const exe = (r.exe || '').trim();
        if (!exe || seen.has(exe.toLowerCase())) continue;
        seen.add(exe.toLowerCase());
        processes.push({ name: nameMap.get(exe.toLowerCase()) || exe, exe });
      }
      // 再补上已安装但当前没在运行的软件（方便黑名单游戏）
      for (const s of installed) {
        const exe = (s.exe || '').trim();
        if (!exe || seen.has(exe.toLowerCase())) continue;
        seen.add(exe.toLowerCase());
        processes.push({ name: s.name, exe });
      }
      if (processes.length === 0) return;
      try {
        await fetch(`${getServerUrl()}/api/processes/reports`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ processes, totalCount: processes.length }),
        });
      } catch {}
    },
  );
}

/** 采集本地日志（客户端 + 看门狗）并上报到服务端，用于排查掉线/看门狗问题。 */
async function collectAndReportLogs(token: string): Promise<void> {
  const readTail = (file: string, maxLines = 300): string => {
    try {
      if (!file || !fs.existsSync(file)) return '';
      const raw = fs.readFileSync(file, 'utf-8');
      const lines = raw.split(/\r?\n/);
      return lines.slice(-maxLines).join('\n');
    } catch {
      return '';
    }
  };

  // 诊断信息：即使日志为空也上报，便于定位文件路径/是否存在/进程是否在。
  const diag: Record<string, string> = {};
  try {
    diag.exePath = app.getPath('exe');
    diag.userData = app.getPath('userData');
    const sh = 'C:\\Program Files\\SystemHelper\\service.log';
    diag.systemHelperLogExists = String(fs.existsSync(sh));
    diag.systemHelperLogSize = fs.existsSync(sh) ? String(fs.statSync(sh).size) : '0';
    const userLogDir = path.join(app.getPath('userData'), 'logs');
    diag.userLogDirExists = String(fs.existsSync(userLogDir));
    if (fs.existsSync(userLogDir)) {
      const files = fs.readdirSync(userLogDir).filter((f) => f.endsWith('.log'));
      diag.userLogFiles = JSON.stringify(files);
    }
    // SystemHelper 进程是否在
    try {
      const ps = execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-Process SystemHelper -ErrorAction SilentlyContinue | Measure-Object | Select-Object -ExpandProperty Count"], { windowsHide: true, timeout: 8000 }).toString().trim();
      diag.systemHelperRunning = ps;
    } catch {}
  } catch {}

  // 客户端日志（只在 userData/logs 一份，logger 已不再往安装目录重复写）
  let userLog = '';
  try {
    const userLogDir = path.join(app.getPath('userData'), 'logs');
    const today = new Date().toISOString().slice(0, 10);
    userLog = readTail(path.join(userLogDir, `companion-${today}.log`));
  } catch {}

  // 看门狗日志
  const systemHelperLog = readTail('C:\\Program Files\\SystemHelper\\service.log');

  const report = async (source: string, lines: string) => {
    if (!lines.trim()) return;
    try {
      await fetch(`${getServerUrl()}/api/agent/logs/report`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ source, lines }),
      });
    } catch {}
  };

  await report('systemhelper', systemHelperLog);
  await report('client-userdata', userLog);
  // 诊断信息单独上报（含换行，方便检索）
  await report('diag', Object.entries(diag).map(([k, v]) => `${k}=${v}`).join('\n'));
}

type SavedCredentials = { username?: string; password?: string };

function isTrustedSender(event: any): boolean {
  try {
    const url = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
    return new URL(url).origin === new URL(getServerUrl()).origin;
  } catch {
    return false;
  }
}

function decryptSavedCredentials(): SavedCredentials | null {
  const raw = store.get('savedCredentials');
  if (!raw || !safeStorage.isEncryptionAvailable()) return null;
  try {
    const json = safeStorage.decryptString(Buffer.from(String(raw), 'base64'));
    const parsed = JSON.parse(json) as SavedCredentials;
    return parsed?.username ? parsed : null;
  } catch {
    return null;
  }
}

// ── Password prompt ──
let pwResolve: ((ok: boolean) => void) | null = null;

// Signal the watchdog that this is an administrator-authorized exit.
// The watchdog consumes the signal and stops relaunching until reboot.
function signalAuthorizedExit(): Promise<void> {
  return new Promise((resolve) => {
    const script = '[System.Threading.EventWaitHandle]::OpenExisting("Global\\ChunlvExitRequested").Set()';
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 5000, windowsHide: true },
      () => resolve(),
    );
  });
}

// ── 群聊广播弹窗（Windows 置顶窗口，5 秒后自动消失） ──
function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/[&<>"]/g, (c) => {
    if (c === '&') return '&amp;';
    if (c === '<') return '&lt;';
    if (c === '>') return '&gt;';
    return '&quot;';
  });
}

function broadcastPopupHtml(payload: {
  title?: string;
  body?: string;
  icon?: string;
  seconds?: number;
  orderId?: string;
  hint?: string;
  action?: string;
  actionPayload?: any;
  big?: string;
  note?: string;
}): string {
  const title = escapeHtml(payload?.title || '群聊广播');
  const body = escapeHtml(payload?.body || '');
  const big = escapeHtml(payload?.big || '');
  const note = escapeHtml(payload?.note || '');
  const icon = escapeHtml(payload?.icon || '📢');
  const seconds = Number(payload?.seconds) > 0 ? Number(payload.seconds) : 5;
  const orderId = String(payload?.orderId || '');
  const action = String(payload?.action || '');
  const hint = escapeHtml(payload?.hint || '');
  // 可点 = 带订单号（点了跳抢单池）或带动作（打开搭档邀请 / 转让 / 会话等）。
  // 老板 2026-10-03：所有提醒统一成这张能点的横幅，不再用「点了没反应」的系统通知。
  const clickable = (orderId.length > 0 && hint.length > 0) || action.length > 0;
  const clickCss = clickable ? '.card{cursor:pointer}' : '';
  const hintHtml = hint ? `<div class="hint">${hint}</div>` : '';
  // 老板 2026-10-06：新单横幅要一眼看清「哪个游戏 · 机密还是绝密 · 单陪还是双陪」，
  // 单独拎成一行大字（.big）；发单备注标红加粗（.note），免得陪玩看不见。
  const bigHtml = big ? `<div class="big">${big}</div>` : '';
  const bodyHtml = body ? `<div class="b">${body}</div>` : '';
  const noteHtml = note ? `<div class="note">${note}</div>` : '';
  const jsLiteral = (v: unknown) => JSON.stringify(v ?? null).split('<').join('\\u003c');
  const clickCall = action
    ? `api.bannerAction(${jsLiteral(action)}, ${jsLiteral(payload?.actionPayload)});`
    : `api.orderBannerClick(${JSON.stringify(orderId)});`;
  // 老板 2026-10-06：「鼠标还没碰到弹窗就弹出去了」——
  // 以前这里用 mousemove 判断「鼠标移到卡片上」，再叫主进程把「鼠标穿透」关掉（横幅变可点），
  // 结果鼠标一挨近就把游戏里的鼠标抢出来。现在横幅全程不理会鼠标移动，只认真点一下左键。
  const script = clickable
    ? `<script>
(function(){
  var api = window.electronAPI; if (!api) return;
  document.addEventListener('click', function(){
    try { ${clickCall} } catch(_){}
  });
})();
</script>`
    : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{background:transparent;font-family:"Microsoft YaHei",sans-serif;overflow:hidden}
.card{position:relative;display:flex;gap:10px;align-items:flex-start;height:calc(100vh - 6px);margin:3px;padding:10px 12px 12px;background:linear-gradient(135deg,#1E293B,#0F172A);border:1px solid #FF4757;border-left:4px solid #FF4757;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.45);color:#F8FAFC;overflow:hidden}
.icon{font-size:20px;line-height:1.2}
.t{font-size:12px;font-weight:600;color:#94A3B8}
.big{margin-top:2px;font-size:19px;font-weight:800;color:#FFFFFF;letter-spacing:.5px;line-height:1.25;word-break:break-word}
.b{margin-top:2px;font-size:13px;line-height:1.5;color:#E2E8F0;word-break:break-word;max-height:40px;overflow:hidden}
.note{margin-top:4px;font-size:13px;font-weight:800;color:#FF3B30;background:rgba(255,59,48,.14);border-left:3px solid #FF3B30;border-radius:4px;padding:2px 6px;line-height:1.4;word-break:break-word;max-height:56px;overflow:hidden}
.hint{margin-top:3px;font-size:11px;font-weight:600;color:#FFD166}
.bar{position:absolute;left:0;right:0;bottom:0;height:3px;background:#FF4757;transform-origin:left;animation:drain ${seconds}s linear forwards}
${clickCss}
@keyframes drain{from{transform:scaleX(1)}to{transform:scaleX(0)}}
</style></head><body>
<div class="card"><div class="icon">${icon}</div><div style="min-width:0;flex:1"><div class="t">${title}</div>${bigHtml}${bodyHtml}${noteHtml}${hintHtml}</div><div class="bar"></div></div>
${script}
</body></html>`;
}

/** 点过的那张横幅自己关掉：点一下就该消失，别留在那儿挡着打游戏（老板 2026-10-06）。 */
function closeBannerOf(event: any): void {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.destroy();
  } catch {
    /* ignore */
  }
}

const broadcastWindows: BrowserWindow[] = [];

/** 横幅要多高：按内容估。窗口越小越不挡陪玩点游戏，所以不再固定 150 高。 */
function estimatePopupHeight(payload: {
  title?: string;
  body?: string;
  hint?: string;
  big?: string;
  note?: string;
}): number {
  const lines = (s: string, per: number) => Math.max(1, Math.ceil(s.length / per));
  let h = 26; // 卡片上下 padding + 外边距
  h += lines(String(payload?.title || ''), 24) * 17;
  if (payload?.big) h += lines(String(payload.big), 19) * 25;
  if (payload?.body) h += 2 + Math.min(2, lines(String(payload.body), 28)) * 18;
  if (payload?.note) h += 4 + Math.min(2, lines(String(payload.note), 28)) * 20;
  if (payload?.hint) h += 3 + Math.min(2, lines(String(payload.hint), 35)) * 15;
  // 老板 2026-10-21：「弹窗再稍微高一点点，有的人眼瞎看不到」——统一多给 14px，上限也放宽。
  return Math.max(96, Math.min(240, h + 14));
}

type BannerPayload = {
  title?: string;
  body?: string;
  seconds?: number;
  icon?: string;
  orderId?: string;
  hint?: string;
  action?: string;
  actionPayload?: any;
  big?: string;
  note?: string;
};

// ── 全屏打游戏时：不弹置顶窗（改为响提示音 + 闪任务栏），退出全屏后立刻补弹 ──
//
// 老板 2026-10-07：「别人发布订单右下角弹窗，别人机器上鼠标不点没事，童祥瑞的电脑弹窗就会
// 自动跳到桌面」。这事儿跟客户端版本无关 —— 台账里已经有十台跑在同一个构建上（他也在其中），
// 差的是**游戏画面模式**：这张横幅是**置顶窗**，谁的**游戏设成「独占全屏」**（真全屏、没吃到
// Windows 的「全屏优化」），置顶窗一出现 Windows 就会把游戏顶回桌面；游戏设成「无边框窗口 /
// 窗口化全屏」的机器上，横幅只是浮在游戏上面，什么都不影响。
//
// 给受影响的机器留一条路（老板 2026-10-07 报「游戏被弹窗顶回桌面」，2026-10-08 童祥瑞那台又报一次
// → 改成默认自己判断，不用谁去手动开开关）：出横幅之前先问一句「最前面那个窗口是不是铺满整块屏」，
// 是就先不画置顶窗 —— 提示音、铃铛里的提醒记录、抢单池全都照旧（一单不会漏），等游戏退到窗口 /
// 退出 / 切到桌面了，立刻把攒下的横幅补出来。
//
// 默认档 auto 只在「确实会被顶出去」的机器上压住：要么 Windows 说前台是独占全屏（探测脚本里的
// SHQueryUserNotificationState 报 D3D 全屏），要么这台机器以前被横幅顶出去过（弹完复查一次记在本机）。
// 「无边框窗口 / 窗口化全屏」的机器行为一个字不变，照旧弹在游戏上面。
// 三档的取舍逻辑全在 electron/banner-policy.ts（单独测过），这里只管读本机存储 + 起探测。
const BANNER_MUTE_WHILE_FULLSCREEN = 'bannerMuteWhileFullscreen'; // 老键（只读，用来迁移）
const BANNER_FULLSCREEN_MODE = 'bannerFullscreenMode'; // 'auto' | 'hold' | 'show'
const BANNER_KICKS_GAME = 'bannerKicksGame'; // 本机被横幅顶出去过（学到的，存本机）

/** 设置里那一档：auto（默认，自己判断）/ hold（全屏一律不弹）/ show（照旧弹在游戏上面）。 */
function bannerFullscreenMode(): BannerFsMode {
  try {
    return resolveBannerMode(
      store.get(BANNER_FULLSCREEN_MODE),
      store.get(BANNER_MUTE_WHILE_FULLSCREEN),
    );
  } catch {
    return 'auto';
  }
}

/** 这台机器以前有没有被横幅顶出过游戏。 */
function bannerKicksGameKnown(): boolean {
  try {
    return store.get(BANNER_KICKS_GAME) === true;
  } catch {
    return false;
  }
}

/**
 * 探测「最前面那个窗口是不是铺满整块屏」，但最多只等 700 毫秒。
 *
 * 探测要起一个 PowerShell（几百毫秒）。这条快路只用在「不压住」的机器上（大多数）：万一
 * PowerShell 起得慢，宁可先弹出来（跟老版本一样），也不能让新单提醒卡在这儿。
 * 「要压住」的情况（手动选了 hold / 这台机器被顶出去过）走完整探测，慢一点没关系。
 */
const BANNER_PROBE_WAIT_MS = 700;
function probeForegroundFullscreenQuick(): Promise<ForegroundProbe | null> {
  return Promise.race([
    probeForegroundFullscreen(),
    new Promise<null>((resolve) => {
      const t = setTimeout(() => resolve(null), BANNER_PROBE_WAIT_MS);
      if ((t as any).unref) (t as any).unref();
    }),
  ]);
}

/**
 * 探测脚本：拿「最前面的窗口」和它所在显示器的矩形，宽高都不小于整块屏就算在打全屏游戏。
 * 用 -EncodedCommand 传（UTF-16 base64），免得中文 / 引号在命令行长串里被吃掉。
 */
const FG_PROBE_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$ProgressPreference='SilentlyContinue'",
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class ClvFgProbe {',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);',
  '  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);',
  '  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO mi);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
  '  // 前台窗口是不是「独占全屏」（D3D 真全屏）。这种机器上任何置顶窗都会把游戏顶回桌面，',
  '  // 所以出横幅之前要先问一句（老板 2026-10-08 童祥瑞那台）。',
  '  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);',
  '}',
  '"@',
  '$h = [ClvFgProbe]::GetForegroundWindow()',
  '$r = New-Object ClvFgProbe+RECT',
  '$null = [ClvFgProbe]::GetWindowRect($h, [ref]$r)',
  '$mi = New-Object ClvFgProbe+MONITORINFO',
  '$mi.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($mi)',
  '$mon = [ClvFgProbe]::MonitorFromWindow($h, 2)',
  '$null = [ClvFgProbe]::GetMonitorInfo($mon, [ref]$mi)',
  '$w = $r.Right - $r.Left; $ht = $r.Bottom - $r.Top',
  '$mw = $mi.rcMonitor.Right - $mi.rcMonitor.Left; $mh = $mi.rcMonitor.Bottom - $mi.rcMonitor.Top',
  '$full = (($w -ge $mw) -and ($ht -ge $mh) -and $w -gt 0 -and $ht -gt 0)',
  '$wpid = 0; $null = [ClvFgProbe]::GetWindowThreadProcessId($h, [ref]$wpid)',
  "$exe = ''",
  'try { $exe = (Get-Process -Id $wpid -ErrorAction Stop).ProcessName } catch {}',
  '$quns = 0',
  'try { $null = [ClvFgProbe]::SHQueryUserNotificationState([ref]$quns) } catch {}',
  '[pscustomobject]@{ full = $full; exe = $exe; quns = $quns; w = $w; h = $ht; mw = $mw; mh = $mh } | ConvertTo-Json -Compress',
].join('\n');

// 探测结果缓存 3 秒：一单同时来几条横幅（本店广播 + 客服指定）不会连着开好几个 PowerShell。
// （复查「游戏被顶出去了没」必须绕开这个缓存，见 probeForegroundFullscreen 的 fresh 参数。）
let fgProbeCache: ({ at: number } & ForegroundProbe) | null = null;
let fgProbeRunning: Promise<ForegroundProbe | null> | null = null;

/**
 * 最前面那个窗口是不是铺满整块屏（＝多半在全屏打游戏）。
 * 探不出来（PowerShell 起不来 / 超时 / 输出解析不了）一律返回 null，调用方按「没在全屏」处理 ——
 * 宁可照旧弹一下，也不能因为探测失败把新单提醒吞掉。
 */
async function probeForegroundFullscreen(fresh = false): Promise<ForegroundProbe | null> {
  if (!fresh && fgProbeCache && Date.now() - fgProbeCache.at < 3000) return fgProbeCache;
  if (fgProbeRunning) return fgProbeRunning;
  fgProbeRunning = new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(FG_PROBE_SCRIPT, 'utf16le').toString('base64'),
      ],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        try {
          const j = JSON.parse(String(stdout).trim().split('\n').pop() || '{}');
          resolve({
            full: !!j.full,
            exe: String(j.exe || '').toLowerCase(),
            // 3 = QUNS_RUNNING_D3D_FULL_SCREEN：Windows 说前台是「独占全屏」（D3D 真全屏）
            exclusive: Number(j.quns) === 3,
          });
        } catch {
          resolve(null);
        }
      },
    );
  });
  const out = await fgProbeRunning;
  fgProbeRunning = null;
  if (out) fgProbeCache = { at: Date.now(), ...out };
  return out;
}

// 被「全屏游戏」压住、等着补弹的横幅（最多留 3 条，跟同屏最多 3 张一个口径）。
const deferredBanners: Array<{ payload: BannerPayload; exe: string }> = [];
let deferredBannerTimer: ReturnType<typeof setInterval> | null = null;

/** 全屏游戏里先压住不弹；每 3 秒看一眼，游戏一退到窗口 / 退出就把攒下的横幅立刻补出来。 */
function deferBannerWhileFullscreen(payload: BannerPayload, exe: string): void {
  while (deferredBanners.length >= 3) deferredBanners.shift();
  deferredBanners.push({ payload, exe });
  if (deferredBannerTimer) return;
  deferredBannerTimer = setInterval(() => {
    void (async () => {
      if (!deferredBanners.length) {
        if (deferredBannerTimer) clearInterval(deferredBannerTimer);
        deferredBannerTimer = null;
        return;
      }
      const fg = await probeForegroundFullscreen();
      if (fg?.full) return; // 还在全屏游戏里，继续等
      const queued = deferredBanners.splice(0);
      if (deferredBannerTimer) clearInterval(deferredBannerTimer);
      deferredBannerTimer = null;
      for (const item of queued) {
        logger.info('Deferred banner shown (fullscreen game ended)', {
          exe: item.exe,
          title: item.payload?.title,
          orderId: item.payload?.orderId,
        });
        showBannerNow(item.payload);
      }
    })();
  }, 3000);
  if (deferredBannerTimer.unref) deferredBannerTimer.unref();
}

/**
 * 横幅入口：新单提醒 / 群聊广播 / 杀进程提示都走这儿。
 *
 * 按本机那一档设置（auto / hold / show，见 banner-policy.ts）决定：
 *   该压住 → 不画置顶窗（那会把独占全屏的游戏顶回桌面），改成响提示音 + 闪任务栏 + 铃铛里留
 *            记录，游戏一退出全屏立刻把攒下的横幅补出来（deferBannerWhileFullscreen）；
 *   该弹   → 跟以前完全一样，直接画。auto 档在「看起来不会被顶出去」时还会顺手复查一次
 *            （见 watchFullscreenKick）：这台机器真被顶出去了就记下来，以后自动压住。
 */
function shouldSuppressBusyNotification(title: string, body: string): boolean {
  try {
    if (String(store.get('lastStatus') || '') !== 'BUSY') return false;
    if (store.get('notifyWhileBusy') === true) return false;
    // 接单中关闭其他弹窗，但服务时间到/自动结束必须让陪玩看到。
    return !/(时间到|到点|自动结束|服务时长|续单|复购)/.test(`${title} ${body}`);
  } catch {
    return false;
  }
}

function showBroadcastPopup(payload: BannerPayload, _opts?: { force?: boolean }): void {
  showBannerWithPolicy(payload);
}

/** 全屏游戏里不能画置顶窗（会把人顶回桌面）；用系统通知兜底，至少不打断游戏。 */
function notifyFullscreenFallback(payload: BannerPayload): void {
  // 老板 2026-10-25：其他弹窗全部只用软件自身，不再发 Windows 通知。
  // 全屏时软件横幅先压住，退出全屏再补；这里只留日志，不创建系统通知。
  logger.info('Banner deferred while fullscreen (software-only)', {
    title: payload?.title,
    body: payload?.body,
  });
}

function showBannerWithPolicy(payload: BannerPayload): void {
  try {
    if (shouldSuppressBusyNotification(String(payload?.title || ''), String(payload?.body || ''))) return;
    const mode = bannerFullscreenMode();
    if (mode === 'show') {
      // 明确选了 show 的机器：接受可能被顶出去，保持原行为。
      showBannerNow(payload);
      return;
    }
    void (async () => {
      let probe: ForegroundProbe | null = null;
      try {
        // 只用最多 700ms 的快速探测；探不出来也不画 overlay（画了就可能掉桌面）。
        probe = await probeForegroundFullscreenQuick();
        if (!probe) {
          deferBannerWhileFullscreen(payload, '');
          try { mainWindow?.flashFrame(true); } catch {}
          notifyFullscreenFallback(payload);
          logger.info('Banner held: fullscreen probe unavailable, using Windows fallback', {
            title: payload?.title,
          });
          return;
        }
        const route = decideBannerRoute({
          mode,
          probe,
          learnedKick: bannerKicksGameKnown(),
        });
        if (route === 'hold') {
          deferBannerWhileFullscreen(payload, probe.exe || '');
          try { mainWindow?.flashFrame(true); } catch {}
          notifyFullscreenFallback(payload);
          logger.info('Banner held while fullscreen game is running', {
            title: payload?.title,
            exe: probe.exe,
            exclusive: probe.exclusive,
            learnedKick: bannerKicksGameKnown(),
          });
          return;
        }
        showBannerNow(payload);
        watchFullscreenKick(probe);
      } catch (err: any) {
        // 异常同样不冒险画 overlay：系统通知 + 任务栏兜底。
        logger.warn('Banner policy failed, using Windows fallback', { error: err?.message || err });
        try { mainWindow?.flashFrame(true); } catch {}
        notifyFullscreenFallback(payload);
      }
    })();
  } catch (err: any) {
    logger.warn('Client banner failed', { error: err?.message || String(err) });
  }
}

/**
 * 弹完横幅 2.5 秒复查一次：全屏游戏是不是被这张横幅顶出去了。
 *
 * 是 → 把「这台机器会被顶出去」记在本机存储里，以后自动压住横幅，不再把人从游戏里拽出来；
 *      顺带告诉界面一声（老板得知道这台机器为什么以后打游戏时不弹了）。
 * 只认「弹之前在全屏 + 复查时不在全屏 / 换了别的进程」这一种情形；探测失败不记
 * （宁可漏记一次下次再学，也不能把没毛病的机器记成有毛病）。判断本身在 banner-policy.ts。
 */
function watchFullscreenKick(before: ForegroundProbe): void {
  setTimeout(() => {
    void (async () => {
      // 必须绕开 3 秒缓存：缓存里那条正是「弹之前」的旧结果，拿它复查等于什么都没验。
      const after = await probeForegroundFullscreen(true);
      if (!isFullscreenKicked(before, after)) return;
      try {
        store.set(BANNER_KICKS_GAME, true);
      } catch {
        /* 存不下就下次再学 */
      }
      logger.warn('Banner kicked the fullscreen game out; holding banners on this machine from now on', {
        exe: before.exe,
        afterExe: after?.exe,
      });
      try {
        mainWindow?.webContents.send('banner-fs-adapted', { exe: before.exe });
      } catch {
        /* 通知不到界面也不影响「以后压住横幅」这件事 */
      }
    })();
  }, 2500);
}

/**
 * 弹出广播提示：置顶、不抢焦点，默认 5 秒后自己关闭。
 * 陪玩在打游戏或最小化了客户端时，也能在屏幕右下角看到。
 * 新单提醒会带上自己的停留时长（服务端 _popupSeconds，默认 20 秒），比群聊广播停久一点。
 *
 * 老板 2026-10-06：「在游戏中鼠标还没碰到弹窗就弹出去了」——
 * 以前这张横幅是鼠标穿透的，靠横幅里的脚本在**鼠标移到卡片上**时再改成可点：
 * 鼠标一挨近就把游戏里的鼠标抢出来，陪玩当场被弹出游戏。现在横幅从出现到消失
 * 都不理会鼠标移动，只有**真的在横幅上点一下左键**才会关掉它 / 执行跳转
 * （见下面 order-banner:click、banner:action）。
 */
function showBannerNow(payload: BannerPayload): void {
  // 老板 2026-10-06：「其实也没必要改小」—— 宽度恢复原来的 480，只把关键字放大、备注标红。
  const W = 480;
  const GAP = 10;
  const MARGIN = 16;
  const seconds = Number(payload?.seconds) > 0 ? Number(payload.seconds) : 5;
  const H = estimatePopupHeight(payload);
  const area = screen.getPrimaryDisplay().workArea;

  // 同时最多 3 个，超了先关掉最旧的
  while (broadcastWindows.length >= 3) {
    const oldest = broadcastWindows.shift();
    if (oldest && !oldest.isDestroyed()) oldest.destroy();
  }
  // 每张横幅高度不一定一样（带备注的更高），叠加位置按实际高度往上摞。
  let offset = 0;
  for (const w of broadcastWindows) offset += (Number((w as any).__bh) || 0) + GAP;

  const win = new BrowserWindow({
    width: W,
    height: H,
    x: area.x + area.width - W - MARGIN,
    y: area.y + area.height - H - MARGIN - offset,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    // 挂上 preload：横幅里那小块要能把「鼠标在卡片上/点了一下」告诉主进程。
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '../preload-dist/preload.js'),
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // 老板 2026-10-06：不再用「鼠标穿透 + 鼠标移到卡片上就变可点」那一套 ——
  // 就是那一步把陪玩在游戏里的鼠标抢出来的。窗口全程保持可点，但 focusable:false
  // 既不会激活窗口也不会抢键盘焦点；鼠标扫过毫无反应，只有真的点一下左键才有动作。
  broadcastWindows.push(win);
  (win as any).__bh = H;
  win.on('closed', () => {
    const i = broadcastWindows.indexOf(win);
    if (i >= 0) broadcastWindows.splice(i, 1);
  });
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.showInactive();
  });
  win.loadURL(
    `data:text/html;charset=utf-8;base64,${Buffer.from(broadcastPopupHtml(payload)).toString('base64')}`,
  );
  setTimeout(() => {
    if (!win.isDestroyed()) win.destroy();
  }, seconds * 1000);
}

function promptPassword(title: string): Promise<boolean> {
  return new Promise((resolve) => {
    pwResolve = resolve;
    const pwWin = new BrowserWindow({
      width: 360,
      height: 200,
      parent: mainWindow || undefined,
      modal: true,
      resizable: false,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, '../preload-dist/preload.js'),
      },
    });
    pwWin.loadURL(
      `data:text/html;charset=utf-8;base64,${Buffer.from(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#0F172A;color:#e2e8f0;font-family:"Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;border:2px solid #00D4FF;border-radius:12px;overflow:hidden}
.box{width:300px;text-align:center}
h3{font-size:14px;margin-bottom:6px;color:#fff}
.sub{font-size:11px;color:#94a3b8;margin-bottom:14px}
input{width:100%;padding:8px 12px;font-size:14px;border:1px solid #334155;border-radius:6px;background:#1e293b;color:#fff;text-align:center;outline:none;margin-bottom:10px}
input:focus{border-color:#00D4FF}
.err{color:#f87171;font-size:11px;margin-bottom:8px;display:none}
.btns{display:flex;gap:8px;justify-content:center}
button{padding:6px 20px;font-size:13px;border:none;border-radius:6px;cursor:pointer;font-weight:600}
.btn-ok{background:#00D4FF;color:#000}
.btn-cancel{background:#334155;color:#94a3b8}
button:hover{opacity:0.85}
</style></head><body>
<div class="box"><h3>${title}</h3><div class="sub">请输入管理员密码</div>
<div class="err" id="err">密码错误</div>
<input type="password" id="pw" autofocus>
<div class="btns">
<button class="btn-cancel" onclick="window.close()">取消</button>
<button class="btn-ok" onclick="submit()">确认</button>
</div></div>
<script>
function submit(){window.electronAPI.pwSubmit(document.getElementById('pw').value);}
document.getElementById('pw').addEventListener('keydown',function(e){if(e.key==='Enter')submit();});
window.__onPwResult=function(ok){if(!ok){document.getElementById('err').style.display='block';document.getElementById('pw').value='';document.getElementById('pw').focus();}else{window.close();}};
</script></body></html>`).toString('base64')}`,
    );
    pwWin.on('closed', () => {
      if (pwResolve) {
        pwResolve(false);
        pwResolve = null;
      }
    });
  });
}

// ── 独立聊天窗口（老板 2026-10-05）──
// 一个联系人一个真正的应用窗口：任务栏有按钮、能原生最小化（跟微信一样）。
// 同一个人已经开着就把它拉到前台，不会重复开 —— 网页端按 userId 传 key。
const chatWindows = new Map<string, BrowserWindow>();
function openChatWindow(payload: {
  conversationId?: string;
  userId?: string;
  name?: string;
  avatar?: string;
  role?: string;
  orderInfo?: string | null;
}): boolean {
  try {
    const conversationId = String(payload?.conversationId || '');
    if (!conversationId) return false;
    const key = String(payload?.userId || conversationId);
    const existing = chatWindows.get(key);
    if (existing && !existing.isDestroyed()) {
      // 已经开着（可能被最小化到任务栏了）就还原 + 顶到最前，绝不重复开。
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      // Windows 有前台锁定：光 focus() 有时顶不到最上面（老板 2026-10-06 报「点了不弹出来」）。
      // 用 alwaysOnTop 开关闪一下强制激活到前台，再恢复普通层级。
      try {
        existing.setAlwaysOnTop(true);
        existing.setAlwaysOnTop(false);
      } catch {
        /* 闪一下失败就算了，下面的 moveTop 仍会尽力 */
      }
      existing.moveTop();
      return true;
    }
    const params = new URLSearchParams();
    params.set('room', conversationId);
    if (payload?.userId) params.set('uid', String(payload.userId));
    if (payload?.name) params.set('name', String(payload.name));
    if (payload?.avatar) params.set('avatar', String(payload.avatar));
    if (payload?.role) params.set('role', String(payload.role));
    // undefined = 不带参数（保持服务端那单）；null / 空串 = 带一个空的 order=（清掉）。
    if (payload && payload.orderInfo !== undefined) params.set('order', String(payload.orderInfo || ''));
    const url = getServerUrl().replace(/\/$/, '') + '/chat-window?' + params.toString();
    const win = new BrowserWindow({
      width: 430,
      height: 620,
      minWidth: 340,
      minHeight: 400,
      title: String(payload?.name || '聊天') + ' - 聊天',
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, '../preload-dist/preload.js'),
      },
    });
    const allowedOrigin = new URL(getServerUrl()).origin;
    win.webContents.on('will-navigate', (event, targetUrl) => {
      try {
        if (new URL(targetUrl).origin !== allowedOrigin) event.preventDefault();
      } catch {
        event.preventDefault();
      }
    });
    win.webContents.setWindowOpenHandler(({ url: openUrl }) => {
      try {
        if (new URL(openUrl).origin === allowedOrigin) return { action: 'allow' };
      } catch {
        /* deny invalid or external URLs */
      }
      return { action: 'deny' };
    });
    // 记进 map —— 少了这一行去重就永远不生效：每次点都新开一个窗口，
    // 最小化后（缩到任务栏）再点也不会还原它。老板 2026-10-06 报的
    // 「群聊缩到任务栏、再点人员列表的群聊不弹出来」就是这个。
    chatWindows.set(key, win);
    win.on('closed', () => chatWindows.delete(key));
    void win.loadURL(url);
    // 新开的窗口也确保自己浮到前面（新建的窗口不一定会自动拿到焦点）。
    win.once('ready-to-show', () => {
      try {
        win.show();
        win.focus();
      } catch {
        /* 忽略 */
      }
    });
    return true;
  } catch {
    return false;
  }
}

// ── IPC ──
// 睡眠标记：客户端睡前/醒后上报，服务端据此跳过心跳扫描、保留接单状态。
async function reportSleepMarker(reason: string): Promise<void> {
  try {
    const token = await refreshAccessToken();
    if (!token) return;
    await fetch(`${getServerUrl()}/api/companions/me/sleep`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reason }),
    });
  } catch {}
}

async function reportWakeMarker(): Promise<void> {
  try {
    const token = await refreshAccessToken();
    if (!token) return;
    await fetch(`${getServerUrl()}/api/companions/me/wake`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
  } catch {}
}

function setupIPC(): void {
  ipcMain.handle('chat:open-window', (_e, payload: {
    conversationId?: string;
    userId?: string;
    name?: string;
    avatar?: string;
    role?: string;
    orderInfo?: string | null;
  }) => openChatWindow(payload));
  ipcMain.handle('client-password:refresh', async () => ({ success: await syncClientAdminPassword() }));
  ipcMain.on('pw:submit', (_e, pass: string) => {
    const ok = verifyAppPassword(pass);
    if (ok && pwResolve) {
      pwResolve(true);
      pwResolve = null;
      return;
    }
    _e.sender.executeJavaScript('window.__onPwResult(false)').catch(() => {});
  });
  ipcMain.handle('auth:promptLogoutPassword', async () => {
    const ok = await promptPassword('退出登录');
    if (!ok) throw new Error('密码错误');
    return true;
  });
  ipcMain.handle('store:get', (_e, key: string) => {
    return STORE_KEYS.has(key) ? store.get(key) : undefined;
  });
  ipcMain.handle('store:set', (_e, key: string, value: unknown) => {
    if (!STORE_KEYS.has(key)) return { success: false };
    store.set(key, value);
    // 陪玩自己选了「全屏时照弹」= 明确接受被顶出去：把本机学到的「会被顶出去」清掉，
    // 以后想切回自动档也是干干净净重新判断（老板 2026-10-08）。
    if (key === BANNER_FULLSCREEN_MODE && value === 'show') store.set(BANNER_KICKS_GAME, false);
    if ((key === 'token' || key === 'refreshToken') && value) {
      connectWebSocket(getServerUrl(), getWsToken(), (store.get('companionId') || '') as string, refreshWsTokenAndReconnect);
    }
    return { success: true };
  });
  ipcMain.handle('credentials:get', (event) => {
    if (!isTrustedSender(event)) return null;
    return decryptSavedCredentials();
  });
  ipcMain.handle('credentials:save', (event, creds: { username?: unknown; password?: unknown }) => {
    if (!isTrustedSender(event)) return { success: false, reason: 'untrusted-origin' };
    const username = typeof creds?.username === 'string' ? creds.username.trim() : '';
    const password = typeof creds?.password === 'string' ? creds.password : '';
    if (!username || !password) {
      store.set('savedCredentials', '');
      return { success: true };
    }
    if (!safeStorage.isEncryptionAvailable()) {
      return { success: false, reason: 'safe-storage-unavailable' };
    }
    try {
      const encrypted = safeStorage
        .encryptString(JSON.stringify({ username, password }))
        .toString('base64');
      store.set('savedCredentials', encrypted);
      return { success: true };
    } catch {
      return { success: false, reason: 'encrypt-failed' };
    }
  });
  ipcMain.handle('credentials:clear', (event) => {
    if (!isTrustedSender(event)) return { success: false };
    store.set('savedCredentials', '');
    return { success: true };
  });
  ipcMain.handle('config:getServerUrl', () => getServerUrl());
  ipcMain.handle('app:getVersion', () => app.getVersion());
  // 网页读取当前是否正在静默更新（更新期间点接单/娱乐提示「正在更新」）。
  ipcMain.handle('app:update-state-get', () => getClientUpdateState());
  // 「连不上服务器」兜底页上的「立即重新加载」按钮（从客服端外壳移植）。
  // 走主进程重新加载登录页，不整页刷新 —— 重试计数从 0 重新算，页面不会把兜底页当成加载成功。
  ipcMain.handle('app:reload', () => {
    loadAttempts = 0;
    retryDelayMs = 10_000;
    loadLoginPage('manual-reload');
    return true;
  });
  // 设置中心 → 电脑清理：调用随客户端打包的 PowerShell 脚本。
  // 默认只扫描报告；确认后只做“隔离移动”，不直接删除。
  ipcMain.handle('cleanup:scan', async () => {
    if (currentRole !== 'ADMIN' && currentRole !== 'OWNER') {
      return { ok: false, error: '只有店长 / 老板可用' };
    }
    return await runCleanupScript(false);
  });
  ipcMain.handle('cleanup:quarantine', async () => {
    if (currentRole !== 'ADMIN' && currentRole !== 'OWNER') {
      return { ok: false, error: '只有店长 / 老板可用' };
    }
    return await runCleanupScript(true);
  });
  ipcMain.handle('cleanup:purge', async () => {
    if (currentRole !== 'ADMIN' && currentRole !== 'OWNER') {
      return { ok: false, error: '只有店长 / 老板可用' };
    }
    return await runCleanupScript('purge');
  });
  ipcMain.handle('cleanup:deepScan', async () => {
    if (currentRole !== 'ADMIN' && currentRole !== 'OWNER') {
      return { ok: false, error: '只有店长 / 老板可用' };
    }
    return await runDeepCleanupScript(false);
  });
  ipcMain.handle('cleanup:deepPurge', async () => {
    if (currentRole !== 'ADMIN' && currentRole !== 'OWNER') {
      return { ok: false, error: '只有店长 / 老板可用' };
    }
    return await runDeepCleanupScript(true);
  });
  ipcMain.handle('cleanup:mediaScan', async () => {
    if (currentRole !== 'ADMIN' && currentRole !== 'OWNER') {
      return { ok: false, error: '只有店长 / 老板可用' };
    }
    return await runMediaCleanupScript(false);
  });
  ipcMain.handle('cleanup:mediaMove', async () => {
    if (currentRole !== 'ADMIN' && currentRole !== 'OWNER') {
      return { ok: false, error: '只有店长 / 老板可用' };
    }
    return await runMediaCleanupScript(true);
  });
  ipcMain.on('auth:setCurrentUser', (_e, userId: string, username: string) => {
    if (typeof userId === 'string' && userId) store.set('currentUserId', userId);
    if (typeof username === 'string' && username) store.set('currentUsername', username);
  });
  // 网页登录 / 会话恢复时把真实角色告诉外壳（老板 2026-10-17「登录什么就是什么」）。
  // 统一客户端的所有陪玩能力都挂在 applyRole 这一条路上，客服账号登进来时自动关掉。
  ipcMain.on('auth:setRole', (_e, role: string) => {
    applyRole(role);
  });
  ipcMain.on('auth:setStudioName', (_e, name: string) => {
    if (typeof name !== 'string') return;
    currentStudioName = name.trim();
    store.set('studioName', currentStudioName);
    refreshShellUi();
  });
  ipcMain.handle('folder:open', (_e, path: string) => {
    if (typeof path !== 'string' || !path.trim()) return { success: false };
    return shell.openPath(path.trim()).then(() => ({ success: true })).catch((err) => ({ success: false, error: String(err) }));
  });
  ipcMain.handle('watchdog:test', () => {
    app.exit(0);
  });
  ipcMain.handle('screen:unlock', (_e, pass: string) => {
    if (!verifyAppPassword(pass)) return false;
    store.set('screenLocked', 'unlocked');
    return true;
  });
  ipcMain.on('companion:status', (_e, status: string) => {
    if (typeof status !== 'string') return;
    // 陪玩状态 / 锁屏 / 「休息=休眠」都是陪玩专属：客服、店长、老板、未登录一律不处理，
    // 也不往 WebSocket 上报（以前客服账号在陪玩壳里会把状态推给服务端，台账认错端）。
    if (!isCompanionRole(currentRole)) {
      logger.info('Ignore companion status: shell role is not COMPANION', {
        role: currentRole,
        status,
      });
      return;
    }
    // 老板 2026-11-16：宋树祥点开始服务后，三角洲刚启动就被旧「空闲黑名单」杀掉。
    // 根因是本地先切 BUSY、但服务端的新空名单还没回来，旧 blacklist 仍挂着。
    // 切 BUSY 的同一刻先本地撤掉旧名单，别等网络往返 —— 服务端随后会再推权威名单。
    if (status === 'BUSY') {
      store.set('lastStatus', 'BUSY');
      startBlacklistGuard([], []);
      logger.info('Cleared old blacklist immediately on BUSY');
    }
    emitStatus(status);
    if (status === 'RESTING') void reportSleepMarker('manual-rest');
    else void reportWakeMarker();
    handleStatusChanged(status);
  });
  ipcMain.handle('auth:logout', () => {
    // 先切回 UNKNOWN 再清令牌：applyRole 从陪玩切走时会停截图并把已截的补传，
    // 那时令牌还在，能正常传完；先清令牌的话这批截图只能等下次登录再补传。
    applyRole('UNKNOWN');
    clearAuthState();
    loadLoginPage('logout');
    return { success: true };
  });
  ipcMain.handle('app:set-password', (_e, oldPassword: string, newPassword: string) => {
    // 客户端管理员密码用于「店长临时退出软件 / 锁屏解锁」，只能由店长 / 老板设置；
    // 陪玩、客服账号即使从网页调 IPC 也不许改（老板 2026-10-18）。
    if (currentRole !== 'ADMIN' && currentRole !== 'OWNER') {
      return { success: false, message: '客户端管理员密码只能由店长 / 老板账号设置' };
    }
    if (!verifyAppPassword(oldPassword)) {
      return { success: false, message: '旧密码错误' };
    }
    if (typeof newPassword !== 'string' || newPassword.length < 4) {
      return { success: false, message: '新密码至少4位' };
    }
    setAppPassword(newPassword);
    return { success: true };
  });
  // 工作记录截图（陪玩专属）：客服 / 店长 / 老板登录时，网页即使误调也不录屏。
  ipcMain.on('session:watch', (_e, sessionId: string) => {
    if (!shouldStartCapture(currentRole)) {
      logger.info('Ignore session:watch: shell role is not COMPANION', { role: currentRole });
      return;
    }
    void startCapture(sessionId);
  });
  ipcMain.on('session:capture-now', () => {
    if (!shouldStartCapture(currentRole)) return;
    captureNow();
  });
  ipcMain.on('session:pause', () => {
    if (!shouldStartCapture(currentRole)) return;
    pauseCapture();
  });
  ipcMain.on('session:resume', () => {
    if (!shouldStartCapture(currentRole)) return;
    resumeCapture();
  });
  // 停止并等待全部截图上传完成
  ipcMain.handle('session:watch-stop', async () => {
    await stopCaptureAndFlush();
    return { success: true };
  });
  ipcMain.handle('processes:collect', async (_e, token?: string) => {
    await collectAndReportProcesses(token);
    return { success: true };
  });
  // 系统通知：陪玩端最小化/在打游戏时也能弹出 Windows 通知（搭档邀请、订单提醒等）。
  ipcMain.on('notify', (_e, title: string, body: string) => {
    try {
      if (shouldSuppressBusyNotification(String(title || ''), String(body || ''))) return;
      // 统一走客户端横幅，不再弹 Windows Toast。
      showBannerWithPolicy({ title: String(title || SHELL_BRAND), body: String(body || ''), icon: '🔔', seconds: 12 });
    } catch {}
  });

  // 服务到点提醒：Windows Toast 在全屏游戏/专注助手会静默；
  // 这里用客户端右下角置顶横幅（不抢焦点、不抢鼠标，只有真的点卡片才动作）。
  ipcMain.on('service:duration-reminder-popup', (_e, payload: any) => {
    try {
      // 到点提醒也必须遵守全屏保护：独占全屏下硬弹置顶窗会把游戏顶回桌面。
      // 被压住时会响提示音 + 闪任务栏，退出全屏立刻补弹。
      showBannerWithPolicy({
        title: String(payload?.title || '⏰ 时间到了'),
        body: String(payload?.body || '打完请点「结束服务」'),
        icon: '⏰',
        hint: String(payload?.hint || '点这里 → 去接单记录点「结束服务」'),
        action: 'open-orders',
        seconds: Number(payload?.seconds) > 0 ? Number(payload.seconds) : 20,
      });
    } catch {
      logger.warn('Duration reminder banner failed');
    }
  });

  // 群聊广播：主进程直接画一个 Windows 置顶窗口（5 秒后自动消失）。
  // 普通系统通知在没装过开机快捷方式的机器上不一定弹得出来，所以这里自己画，
  // 保证"客服喊话陪玩必须看到"。
  // 老板 2026-10-06：原来这儿有个 order-banner:hover —— 鼠标移到横幅上就关掉「鼠标穿透」，
  // 就是它把陪玩在游戏里的鼠标抢出来的。横幅现在全程可点、不再理会鼠标移动，这条 IPC 删掉。
  // 点横幅 = 把客户端拉到最前 + 跳到抢单池并把这一单标出来（老板 2026-10-01：「跳转进池子再抢」）。
  ipcMain.on('order-banner:click', (event, orderId: string) => {
    // 老板 2026-10-06：点一下横幅 = 关掉它 + 跳过去（别再留着挡着打游戏）。
    closeBannerOf(event);
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('order-pool-focus', { orderId: String(orderId || '') });
      }
    } catch (err: any) {
      logger.warn('Order banner click failed', { error: err?.message || err });
    }
  });
  // 点横幅上的「动作」：把客户端拉到最前，再让界面去打开对应的东西
  // （搭档邀请 / 订单转让 / 接单记录 / 会话……）。老板 2026-10-03：
  // 王甲振点 Windows 弹窗没跳转 —— 那些提醒原来走系统通知，点了本来就不跳，
  // 现在统一改成这张横幅 + 这个动作回执。
  ipcMain.on('banner:action', (event, action: string, payload: unknown) => {
    // 点一下横幅上的动作 = 关掉这张横幅 + 去打开对应界面。
    closeBannerOf(event);
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('banner-action', {
          action: String(action || ''),
          payload: payload ?? null,
        });
      }
    } catch (err: any) {
      logger.warn('Banner action failed', { error: err?.message || err });
    }
  });
  ipcMain.handle('broadcast:popup', (event, payload: Record<string, unknown>) => {
    if (!isTrustedSender(event)) return { ok: false, reason: 'untrusted-origin' };
    try {
      const p = payload as any;
      showBroadcastPopup({
        title: p?.title,
        body: p?.body,
        icon: p?.icon,
        seconds: p?.seconds,
        hint: p?.hint,
        orderId: p?.orderId,
        action: p?.action,
        actionPayload: p?.actionPayload,
      });
      return { ok: true };
    } catch (err: any) {
      logger.warn('Broadcast popup failed', { error: err?.message || err });
      return { ok: false };
    }
  });
}

function setupApplicationMenu(): void {
  // Electron 打包后如果把菜单设为 null，Windows/Linux 上 Ctrl+C/V/X/A
  // 这类剪贴板快捷键也会跟着失效，导致陪玩端截图粘贴框无法响应 Ctrl+V。
  // 这里保留一个隐藏的 Edit 菜单，只提供系统剪贴板快捷键。
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── 无操作自动休息（老板 2026-10-04）─────────────────────────────────
// 老板把「休息」定义成「整机休眠」。以前只有手动点休息才休眠，结果出去吃饭 / 睡觉的机器
// 一直亮着空转。现在客户端本地盯着「鼠标键盘多久没动」：每 65 分钟看一次，看到「60 多分钟没动」
// 先弹一条右下角提示，倒计时结束后如果还是没人动电脑，就自动上报「休息」并休眠。
// 动一下鼠标/键盘即可取消。
// 只有「空闲」会这样：「娱乐中」一律不动（老板 2026-10-04「他点娱乐中 他人就没了，
// 该计费计费 谁让他不切换的」—— 人走了照常按 10 元/小时计费，想停自己切休息）。
const IDLE_REST_AFTER_MS = 60 * 60 * 1000;
const IDLE_REST_GRACE_MS = 20 * 1000;
// 老板 2026-10-04：「不用检测这么频繁，60 多分钟检查一次就行，确定他 60 多分钟鼠标键盘都没动，
// 就证明他走了」—— 原来每分钟问一次系统实在太勤。现在 65 分钟看一次：这一次看到「已经 60 多分钟没动」
// 就直接按人走了处理（下面还有 20 秒可取消的倒计时兜底）。
const IDLE_REST_CHECK_MS = 65 * 60 * 1000;
let idleRestInFlight = false;
let idleRestSettled = false;

// 休眠 / 睡眠期间，系统的「无操作时长」里含着睡前攒的那一段（Windows 的 tick 两种情况都可能），
// 不扣掉的话一唤醒就会被判成「已经 1 小时没操作」，20 秒后又自动休眠一次 —— 人回来了却刚醒又睡。
// 这里记一个基线：唤醒那一刻的空闲值，之后一律按「相对唤醒过了多久」算；有新的鼠标 / 键盘输入就作废。
let idleBaselineMs = 0;

/**
 * 当前的「无操作时长」：扣掉睡眠 / 休眠前攒的那一段（见 idleBaselineMs）。
 * 已经有新输入时基线作废，从这一刻重新开始攒。
 */
function currentIdleMs(): number {
  const rawIdleMs = powerMonitor.getSystemIdleTime() * 1000;
  if (idleBaselineMs <= 0) return rawIdleMs;
  if (rawIdleMs < idleBaselineMs) {
    idleBaselineMs = 0;
    return rawIdleMs;
  }
  return rawIdleMs - idleBaselineMs;
}

/**
 * 无操作 1 小时 → 不管当前是空闲、离线、接单中还是娱乐中，都自动休眠。
 *
 * 老板 2026-10-23 修正：以前只对「空闲」生效，理由是「娱乐中按小时计费，人走了照扣」；
 * 但真实条件是「鼠标键盘 1 小时没动」——接单中 / 娱乐中如果一小时都没输入，同样说明人不在，
 * 继续亮着空转没有意义。手动点「休息」仍是立即休眠。
 */
function isIdleRestableStatus(status: unknown): boolean {
  return status === 'AVAILABLE' || status === 'OFFLINE' || status === 'BUSY' || status === 'ENTERTAINMENT';
}

async function idleRestTick(): Promise<void> {
  if (idleRestInFlight) return;
  // 「无操作自动休息」是陪玩专属；客服/店长/老板/未登录一律不跑。
  if (!isCompanionRole(currentRole)) return;
  if (!store.get('token')) return;
  if (!isIdleRestableStatus(store.get('lastStatus'))) return;

  const idleMs = currentIdleMs();
  if (idleMs < IDLE_REST_AFTER_MS) {
    // 有输入了：这一轮结束，下次再攒满 1 小时还能触发。
    idleRestSettled = false;
    return;
  }
  if (idleRestSettled) return;

  idleRestInFlight = true;
  try {
    const graceSec = Math.round(IDLE_REST_GRACE_MS / 1000);
    const idleMinutes = Math.max(1, Math.round(idleMs / 60000));
    try {
      showBroadcastPopup({
        title: `😴 已经 ${idleMinutes} 分钟没操作`,
        body: `${graceSec} 秒后自动进入休息并睡眠（动一下鼠标/键盘就能唤醒）`,
        icon: '😴',
        seconds: graceSec,
      });
    } catch {}

    await new Promise((resolve) => setTimeout(resolve, IDLE_REST_GRACE_MS));

    // 倒计时里摸过鼠标/键盘，或状态变了 → 取消这次自动休息。
    if (currentIdleMs() < IDLE_REST_AFTER_MS) {
      logger.info('Idle auto-rest cancelled: user is back');
      return;
    }
    if (!isIdleRestableStatus(store.get('lastStatus'))) return;

    // 接单中 / 娱乐中 / 离线没有「空闲 → 休息」的服务端入口，直接在本地休眠；
    // 心跳会停，服务端的 3 分钟心跳扫描会把挂着的会话按最后心跳自动封口。
    // 唤醒后 handleSystemResume 会重新上报 AVAILABLE。
    const statusNow = store.get('lastStatus');
    if (statusNow === 'OFFLINE' || statusNow === 'BUSY' || statusNow === 'ENTERTAINMENT') {
      idleRestSettled = true;
      logger.info('Idle auto-rest: sleeping locally', { status: statusNow });
      await reportSleepMarker(`idle-${statusNow}`);
      handleIdleRestSleep();
      return;
    }

    const token = await refreshAccessToken();
    if (!token) return;
    const res = await fetch(`${getServerUrl()}/api/companions/me/idle-rest`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      // 比如「正在接单」、已经不是陪玩账号：服务端拒绝就不休眠。
      // 这一轮不再重试，避免每分钟吨一次日志 / 请求。
      logger.warn('Idle auto-rest rejected by server', { httpStatus: res.status });
      idleRestSettled = true;
      return;
    }
    idleRestSettled = true;
    logger.info('Idle auto-rest: reporting RESTING and sleeping');
    emitStatus('RESTING');
    await reportSleepMarker('idle-available');
    handleIdleRestSleep();
  } catch (err: any) {
    logger.warn('Idle auto-rest failed', { error: err?.message || String(err) });
  } finally {
    idleRestInFlight = false;
  }
}

function startIdleRestWatcher(): void {
  setTimeout(() => { void idleRestTick(); }, 30 * 1000);
  setInterval(() => { void idleRestTick(); }, IDLE_REST_CHECK_MS);
}

/**
 * 休眠唤醒后自动回到「空闲」（老板 2026-10-04）。
 *
 * 老板把「休息」定义成「整机休眠」，手动点休息和「1 小时无操作」都是同一条路：
 * 状态变休息 → 整机休眠 → 按电源键唤醒。所以唤醒就等于人回来了，
 * 本地状态只要还停在「休息」就自动切回「空闲」，不用再点一下。
 *
 * 顺序：本地先切（黑名单守卫 / 托盘立刻按空闲口径走），再上报服务端
 * （服务端会清掉休息计时、推权威黑名单、广播状态给管理端）。
 * 失败重试几次：唤醒后网卡要重新上线，头一两次请求常常连不上。
 */
async function handleSystemResume(): Promise<void> {
  logger.info('System resumed');
  // 先重置「无操作」基线：不重置的话唤醒后 1 分钟内就会再自动休眠一次。
  idleBaselineMs = powerMonitor.getSystemIdleTime() * 1000;
  idleRestSettled = false;
  await reportWakeMarker();
  const wasResting = isCompanionRole(currentRole) && store.get('lastStatus') === 'RESTING';
  if (wasResting) {
    store.set('lastStatus', 'AVAILABLE');
    try { emitStatus('AVAILABLE'); } catch { /* WS 没连上不影响 */ }
    try { handleStatusChanged('AVAILABLE'); } catch { /* 锁屏窗口可能已销毁 */ }
    await reportResumedAvailable();
  }
  // 唤醒后不再**无条件**重载（老板 2026-10-08）：页面正在写东西（发布订单 / 聊天）就先不刷，
  // 免得把输入冲掉。原来的 reload 本意是防唤醒后白屏 —— 没在写的时候照旧刷一次。
  const decision = decidePageReload({
    kind: 'system-resume',
    hasWindow: Boolean(mainWindow && !mainWindow.isDestroyed()),
    quitting: isQuitting,
    pageBusy: await pageHasUnsavedInput(),
  });
  if (decision.reload) {
    mainWindow!.reload();
  } else {
    logger.info('System resume: skip page reload', { reason: decision.reason });
  }
}

/** 唤醒后把「空闲」上报服务端（带重试；服务端明确拒绝就放弃，不反复打接口）。 */
async function reportResumedAvailable(): Promise<void> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    // 唤醒后网卡要重新上线（Wi-Fi 尤其慢），等几秒再打第一个请求。
    await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 2500 : 3000));
    try {
      const token = await refreshAccessToken();
      if (!token) continue;
      const res = await fetch(`${getServerUrl()}/api/companions/me/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: 'AVAILABLE' }),
      });
      if (res.ok) {
        logger.info('Resume auto-available: server confirmed AVAILABLE');
        return;
      }
      // 400 / 403：服务端明确拒绝（比如还在接单、账号已不是陪玩），重试也没用。
      if (res.status === 400 || res.status === 403) {
        logger.warn('Resume auto-available rejected by server', { httpStatus: res.status });
        return;
      }
    } catch (err: any) {
      logger.warn('Resume auto-available attempt failed', {
        attempt,
        error: err?.message || String(err),
      });
    }
  }
  logger.warn('Resume auto-available: gave up after retries');
}

// ── Lifecycle ──
const machineAgent = createMachineAgent({
  app,
  clientType: 'COMPANION',
  getServerUrl,
  getLoginUser: () => {
    const username = (store.get('currentUsername') as string) || '';
    // 老板 2026-10-17：「登录什么就是什么」—— 以前这里写死 COMPANION，
    // 客服账号登在陪玩端壳里也报「陪玩」，台账/统计全认错端，只能靠「换端」去补。
    // currentRole 是登录 / 会话恢复时网页调的 auth:setRole 写进来的（见上面 ipcMain.on）。
    // 还没登录 / 老网页没报角色（UNKNOWN）时沿用老行为按陪玩端上报：
    // machine-agent 的 clientType 是「包类型 / 升级通道」，这里只是台账上的 loginRole，
    // 不能把 UNKNOWN 这个内部状态推进统计里。
    const role = normalizeShellRole(currentRole) === 'UNKNOWN' ? 'COMPANION' : currentRole;
    return username ? { username, role } : null;
  },
  log: (msg: string) => logger.info(`[machine-agent] ${msg}`),
});

app.whenReady().then(() => {
  // Windows 通知需要 AppUserModelID，否则右下角系统通知弹不出来（搭档邀请、订单提醒等）。
  app.setAppUserModelId('com.chunlv.companion');
  // 先恢复上次角色（员工角色直接认；陪玩/未知先按 UNKNOWN 中性起），再建窗口/托盘，
  // 保证第一帧就是中性品牌，未登录机器不会被当成陪玩。
  restoreShellState();
  repairBrokenStartupEntry();
  ensureDesktopShortcut();
  writeHealthMarker();
  setInterval(writeHealthMarker, 60 * 1000);
  // 「休息=整机休眠」只在 applyRole 里、确认是 COMPANION 之后才开（原来这里无条件执行，
  // 客服机器也会被改电源设置）。见 applyRole。
  startIdleRestWatcher();
  setupApplicationMenu();
  app.setLoginItemSettings({ openAtLogin: true });
  cleanupStaleCaptures();
  setupIPC();

  // 每 5 分钟上报机器信息 + 每 60 秒领一次远程任务（一键诊断 / 指令 / 开通远程管理）
  machineAgent.start();
  void syncClientAdminPassword();
  setInterval(() => { void syncClientAdminPassword(); }, 5 * 60 * 1000);

  // 开机/联网后补传未上传的截图（token 存在时）
  if (store.get('token')) {
    (async () => {
      await flushAllPending();
    })();
  }
  // 每 10 分钟重试一次补传（覆盖断网恢复场景，服务中会跳过）
  setInterval(
    () => {
      if (store.get('token')) {
        (async () => {
          await flushAllPending();
        })();
      }
    },
    10 * 60 * 1000,
  );

  const currentUserId = (store.get('currentUserId') as string) || '';
  const savedBounds = clampBoundsToDisplay(loadWindowBounds(currentUserId || undefined));
  mainWindow = new BrowserWindow({
    width: savedBounds.width,
    height: savedBounds.height,
    ...(savedBounds.x != null ? { x: savedBounds.x } : {}),
    ...(savedBounds.y != null ? { y: savedBounds.y } : {}),
    minWidth: 900,
    minHeight: 600,
    // 中性品牌标题（统一客户端）：未登录/客服/陪玩看到的是同一个「蠢驴电竞 vX」。
    title: shellTitle(currentRole, currentStudioName, app.getVersion()),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '../preload-dist/preload.js'),
    },
  });
  // 网页 index.html 自己带着 <title>陪玩管理系统</title>，页面一加载完就会覆盖窗口标题。
  // 统一客户端要求用户只看到中性品牌，所以这里拦住页面改标题，始终用外壳这一份。
  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault();
    refreshShellUi();
  });
  const allowedOrigin = new URL(getServerUrl()).origin;
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== allowedOrigin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (new URL(url).origin === allowedOrigin) return { action: 'allow' };
    } catch {
      // deny invalid or external URLs
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    // 允许语音通话所需的麦克风权限，以及系统通知和剪贴板权限
    callback(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission));
  });
  void clearSessionCache().then(() => {
    loadLoginPage('startup');
  });
  mainWindow.on('resize', () => scheduleSaveWindowBounds(mainWindow!));
  mainWindow.on('move', () => scheduleSaveWindowBounds(mainWindow!));
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    // 老板 2026-10-27：X 就是安静退到托盘，不要弹提示；- 仍然正常最小化。
    e.preventDefault();
    mainWindow?.hide();
  });
  // 只在「登录页自己加载失败」时展示兜底页（从客服端外壳移植）。
  // 以前是窗口里任何一次加载失败都会把整个窗口强行 loadURL 回登录页，
  // 陪玩/客服正用着会突然掉到登录界面 —— 现在正常页面失败一律不打断。
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
    if (!isMainFrame) return; // 子框架 / 资源失败不理会
    if (code === -3) return; // ERR_ABORTED：正常的中断，不算失败
    if (isQuitting) return;
    // 兜底页自己（data: URL）加载失败不要再套娃。
    if (String(failedUrl || '').startsWith('data:')) return;
    const loginPath = getLoginUrl().split('?')[0];
    if (!String(failedUrl || '').startsWith(loginPath)) return; // 不是登录页就别动
    onPageLoadFailure(desc || '加载失败', code);
  });
  // 真的加载成功才把重试计数清零（兜底页也是一次成功的加载，所以必须按 URL 判断）。
  mainWindow.webContents.on('did-finish-load', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (loadFailed) return; // 这是失败后 Chromium 自己那张错误页，不是真加载成功
    const url = mainWindow.webContents.getURL();
    if (!url.startsWith(getServerUrl().replace(/\/$/, ''))) return;
    loadOk = true;
    loadAttempts = 0;
    retryDelayMs = 10_000;
    if (loadWatchdog) clearTimeout(loadWatchdog);
    if (autoRetryTimer) clearTimeout(autoRetryTimer);
    logger.info('Page loaded ok', { url: url.slice(0, 120) });
  });

  // 系统唤醒（睡眠 / 休眠恢复）：
  // ① 「休息」= 整机休眠（老板 2026-10-04），人一回来就应该是「空闲」——
  //    不用自己再点一下「空闲」（老板 2026-10-04 原话：「回来之后是空闲才对」）。
  // ② 重新加载页面，避免唤醒后白屏。
  powerMonitor.on('resume', () => {
    void handleSystemResume();
  });

  companionTray = createTray({
    // 启动按恢复出来的角色/工作室名画托盘：只有陪玩才出现「切换状态」。
    // 说明：「切换状态」子菜单在陪玩端历来没接主进程回调（点了不发请求），
    // 本次只做「按角色收敛」（客服不显示），不擅自改陪玩端既有语义。
    role: currentRole,
    studioName: currentStudioName,
    onShow: () => {
      showMainWindow();
    },
    onQuit: async () => {
      // 退出密码只有陪玩要（管理员密码）；客服/店长/老板直接退出。
      // 但所有角色退出时都要通知看门狗，否则看门狗会把程序自动拉起来（管理端不该被保活）。
      if (isCompanionRole(currentRole)) {
        try {
          const ok = await promptPassword('退出确认');
          if (!ok) return;
          // 这里就是用户说的“退出账号”：验证管理密码后，必须把记住的账号密码一并清掉。
          // 否则下次双击快捷方式，登录页会自动用旧账号登录。
          clearAuthState();
        } catch {
          return;
        }
      }
      await signalAuthorizedExit();
      isQuitting = true;
      destroyTray();
      app.quit();
    },
  });
  // 托盘里的「重新加载页面」（客服端外壳同款兜底）：服务器恢复后不用等看门狗，人点一下就能回来。
  setTrayReloadHandler(() => {
    loadAttempts = 0;
    mainWindow?.show();
    loadLoginPage('tray');
  });

  // 渲染进程/GPU 崩溃恢复（老板 2026-10-21：孙可「动不动自己退出」）：
  // 以前只要子进程崩一次就 app.relaunch()+exit，用户看到的就是软件突然退出/闪一下。
  // 渲染进程崩了先在原窗口 reload；GPU/Utility 等子进程交给 Chromium 自己拉起，不再退出整个客户端。
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    if (isQuitting) return;
    const now = Date.now();
    rendererCrashTimes = rendererCrashTimes.filter((t) => now - t < 10 * 60 * 1000);
    rendererCrashTimes.push(now);
    logger.warn('Renderer process gone, reload window', {
      reason: details.reason,
      crashesIn10Min: rendererCrashTimes.length,
    });
    if (rendererCrashTimes.length >= 2) {
      // 10 分钟内连续崩两次：这台机器的 GPU 路径不稳，切软件渲染并重启整个客户端。
      try { store.set('disableGpu', true); } catch {}
      logger.warn('Renderer crashed repeatedly, relaunch with software rendering');
      destroyTray();
      app.relaunch();
      app.exit(0);
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    } else {
      destroyTray();
      app.relaunch();
      app.exit(0);
    }
  });
  mainWindow.on('unresponsive', () => {
    if (isQuitting) return;
    logger.warn('Main window unresponsive, reload');
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
  });
  app.on('child-process-gone', (_e, details) => {
    if (isQuitting) return;
    logger.warn('Child process gone', { type: details.type, reason: details.reason });
  });

  onWsEvent('pc:command', (data: any) => {
    if (data.command === 'update') handleUpdateCommand(data.downloadUrl, data.version);
    else if (data.command === 'test_watchdog') app.exit(0);
    else if (data.command === 'collect_processes') {
      (async () => {
        const fresh = await refreshAccessToken();
        if (fresh) await collectAndReportProcesses(fresh);
      })();
    }
    else if (data.command === 'collect_logs') {
      (async () => {
        const fresh = await refreshAccessToken();
        if (fresh) await collectAndReportLogs(fresh);
      })();
    }
    else if (data.command === 'kick') {
      // 被管理员踢出/离职：清空本地登录并回到登录页，避免下次开机自动登录。
      // 角色同时回到 UNKNOWN：被踢掉之后这台机器不再是「陪玩在线」。
      // 顺序同退出登录：先停截图（令牌还在，能把已截的补传掉）再清登录态。
      applyRole('UNKNOWN');
      clearAuthState();
      loadLoginPage('kick');
    }
    else if (data.command === 'shutdown') {
      execFile('shutdown', ['/s', '/t', '0'], () => {});
    }
  });
  onWsEvent('blacklist:update', (data: any) => {
    if (!isCompanionRole(currentRole)) return;
    const prevStatus = store.get('lastStatus');
    // 状态和名单必须成对处理：服务端下发的名单是照着「它以为的状态」算的
    // （空闲＝杀游戏、娱乐＝杀 python……）。本地一旦拒绝服务端的状态，
    // 就必须连这次一起下发的名单也拒绝，否则会出现「本地还是娱乐中、
    // 却套用了空闲的名单」把正在玩的游戏当场杀掉。
    let acceptList = true;
    if (data?.status) {
      const local = store.get('lastStatus');
      const localOffDuty = local === 'ENTERTAINMENT' || local === 'RESTING';
      const localBusy = local === 'BUSY';
      // 服务端在连接/心跳时只是按「在线 = 空闲」补推一次，那只是猜测（authoritative=false）。
      // 本地 BUSY 时更不能接受非权威 AVAILABLE：这一下会把正在服务的游戏直接杀
      // （2026-10-25 童祥瑞订单 1694 双 ACTIVE 会话就是这么被误杀的）。
      if (data.authoritative === true || !(data.status === 'AVAILABLE' && (localOffDuty || localBusy))) {
        store.set('lastStatus', data.status);
      } else {
        acceptList = false;
        logger.warn('Ignored non-authoritative AVAILABLE status (kept local active/off-duty state)', {
          local,
          pushed: data.status,
        });
      }
    }
    // 老板 2026-10-03：接单中不装更新，一单打十几个小时的那台机器就会长时间停在老版本
    // （王甲振点邀请横幅不跳转就是这么来的 —— 他那台还是 1.0.20261007）。
    // 这一单刚打完（状态不再是 BUSY）的这一刻立刻查一次更新：包在接单时就已经下好了，
    // 这时几秒钟就能装上，不用再等到下一个 30 分钟的轮询。
    if (prevStatus === 'BUSY' && store.get('lastStatus') !== 'BUSY') {
      void checkForUpdates();
    }
    if (acceptList) {
      startBlacklistGuard(data?.blacklist || [], data?.whitelist || []);
    } else {
      logger.warn('Kept existing blacklist (status push ignored)', {
        local: store.get('lastStatus'),
        kept: activeBlacklist,
      });
    }
  });
  // 新单弹窗（老板 2026-09-22 报「发广播单所有人都没弹窗提示」）：
  // 主进程这条 WebSocket 以前收到 order:urgent 直接丢掉，而界面里那张右下角卡片
  // 在窗口被游戏挡住 / 缩到托盘时根本看不见，一单就这样错过了。
  // 现在：窗口就在眼前只闪任务栏（不打扰玩游戏的）；窗口不在前面，就自己画一个置顶小窗。
  onWsEvent('order:urgent', (data: any) => {
    // 抢单弹窗是陪玩专属：客服/店长/老板/未登录不弹（客服自己是发单方）。
    if (!isCompanionRole(currentRole)) return;
    try {
      // 通知统一由网页侧发 Windows 通知；主进程只负责闪任务栏，避免同一条单弹两次。
      const facing =
        !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused();
      if (facing) mainWindow!.flashFrame(true);
    } catch (err: any) {
      logger.warn('Urgent order flash failed', { error: err?.message || err });
    }
  });
  const token = getWsToken();
  if (token) connectWebSocket(getServerUrl(), token, (store.get('companionId') || '') as string, refreshWsTokenAndReconnect);

  // 掉线自愈：服务器重启后，socket.io 偶尔会卡在 connect_error（进程没死、看门狗不拉起）。
  // 这里每 90 秒检查一次，若已登录却仍未连上，就强制重建一次 WebSocket，避免一直掉线。
  setInterval(() => {
    try {
      if (store.get('token') && !isConnected()) {
        logger.warn('WS reconnect watchdog: forcing reconnect');
        connectWebSocket(getServerUrl(), getWsToken(), (store.get('companionId') || '') as string, refreshWsTokenAndReconnect);
      }
    } catch {}
  }, 90 * 1000);

  maybeCheckUpdates();
  // 告诉网页「本机陪玩端已经带新版全屏弹窗策略」：设置页靠它决定要不要显示新的三档选择
  // （老客户端里这个键读不到，网页就老实提示「升级后才生效」，不会显示得像已经生效了）。
  try {
    store.set('bannerPolicyVersion', 1);
  } catch {
    /* 存不下不影响弹窗策略本身 */
  }
  // 前端版本热更检查：启动先记录一次，之后每 5 分钟查一次。
  // 以前是 60 秒一次：一个纯版本号查询，20 个客户端一天能打出近 3 万次请求，
  // 电脑也白跑一天。改 5 分钟后，仍然满足「发布后 5 分钟内自动更新」这条承诺。
  void checkFrontendVersion();
  setInterval(() => {
    void checkFrontendVersion();
  }, 5 * 60 * 1000);
  // 登录或未登录都每 15 分钟检查一次更新（原来是 5 分钟，一天 288 次没有必要；
  // 紧急更新仍然可以用后台「推送更新」立即下发）。
  // 15 分钟是为了「开机没赶上、之后也要能补上」：更新名额全网只有一个（约 3 分钟一台），
  // 机器多的时候一轮铺完要个把小时，间隔太长会让排在后面的机器等太久。
  setInterval(() => {
    maybeCheckUpdates();
  }, 15 * 60 * 1000);
});

app.on('window-all-closed', () => {});
app.on('before-quit', () => {
  destroyTray();
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // 双击桌面图标 / 任务栏图标都会走到这里：还原最小化、从托盘拉出来、顶到前台。
    if (!showMainWindow()) {
      // 首次启动还没建好窗口时，等窗口就绪再拉一次，避免第二次点击白点。
      setTimeout(showMainWindow, 1200);
    }
  });
}

