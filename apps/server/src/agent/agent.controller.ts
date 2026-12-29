// craftsman-ignore: TS001,TS003
import { Controller, Get, Post, Res, Req, UseGuards, Body } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Response } from 'express';
import { JwtService } from '@nestjs/jwt';
import { RolesGuard, Roles } from '../auth/roles.guard';
import { UserRole } from '@chunlv/shared';
import { AgentService } from './agent.service';
import type { UpdateWaiter } from './agent.service';
import { ONBOARD_REPORT_TOKEN } from './agent-token';
import { WsGateway } from '../ws/ws.gateway';
import { logger } from '../common/logger';
import { streamFileThrottled } from '../common/throttled-file';
import type { ApiResponse } from '@chunlv/shared';
import * as fs from 'fs';
import * as os from 'os';
import { execSync } from 'child_process';
import { createHash } from 'crypto';
import { join } from 'path';

// 更新整包指纹：客户端下载/复用缓存前必须核对，避免半截包、损坏包被反复拿去解压失败，
// 导致看门狗每隔 30 分钟把客户端杀掉重拉、右下角留下成堆已退出的托盘图标。
let companionZipHashCache: { mtimeMs: number; size: number; sha256: string } | null = null;
function companionZipSha256(): string | undefined {
  try {
    const file = join(process.cwd(), '..', '..', 'uploads', 'chunlv-latest.zip');
    const st = fs.statSync(file);
    if (
      companionZipHashCache &&
      companionZipHashCache.mtimeMs === st.mtimeMs &&
      companionZipHashCache.size === st.size
    ) {
      return companionZipHashCache.sha256;
    }
    const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    companionZipHashCache = { mtimeMs: st.mtimeMs, size: st.size, sha256 };
    return sha256;
  } catch {
    return undefined;
  }
}

/** 同一台机器两次「去更新」叫号之间的最小间隔。 */
const UPDATE_PUSH_COOLDOWN_MS = 10 * 60 * 1000;

/** 谁刚被叫过号、什么时候叫的（进程内存，重启即清）。 */
const lastUpdatePushAt = new Map<string, number>();

/**
 * Resolve the server URL reachable from other machines on the LAN.
 * If the request host is localhost, fall back to the server's LAN IP.
 */
function resolveServerUrl(req: any): string {
  const host = req.get('host') as string;
  // If already using a real IP/hostname, use it as-is
  if (host && !host.startsWith('localhost') && !host.startsWith('127.') && !host.startsWith('[::1]')) {
    return `${req.protocol}://${host}`;
  }
  // Detect LAN IP — prefer 192.168.x.x or 10.x.x.x, skip Docker bridges
  const nets = os.networkInterfaces();
  const candidates: string[] = [];
  for (const iface of Object.values(nets)) {
    if (!iface) continue;
    for (const addr of iface) {
      if (addr.family === 'IPv4' && !addr.internal) {
        candidates.push(addr.address);
      }
    }
  }
  // Prefer real LAN IPs over Docker bridges (172.17-19.x.x)
  const lan = candidates.find((ip) => ip.startsWith('192.168.') || ip.startsWith('10.'));
  const selected = lan || candidates[0] || '127.0.0.1';
  return `${req.protocol}://${selected}:3001`;
}

// 共享令牌已挪到 agent-token.ts（机器台账那边也要用同一把）。

/** 版本号比较：1.0.20260924 > 1.0.20260923。 */
function compareVersionStrings(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

@Controller('agent')
export class AgentController {
  /** 叫号是异步的，autoQueue、pushUpdate、release 可能同时触发；没有锁会一次给同店多台发命令。 */
  private pumpQueueRunning = false;
  private pumpQueueAgain = false;

  constructor(
    private readonly agentService: AgentService,
    private readonly wsGateway: WsGateway,
    private readonly jwt: JwtService,
  ) {
    // 名额一空就叫下一位排队的人来下载（正在接单的跳过）。
    // 没有这一步的话，一台下完名额就空着，其他人要等 30 分钟才来问一次，
    // 一次发布要几小时才能铺开。
    this.agentService.setUpdateNotifier(() => this.pumpUpdateQueue());
    // 排队不是只等“名额释放”那一下：接单中的机器被跳过会重新排队，
    // 这里每分钟再看一眼，打完游戏空闲下来就能自动轮到它下载。
    const timer = setInterval(() => {
      void this.autoQueueQueuedRollout();
      void this.pumpUpdateQueue();
    }, 60_000);
    timer.unref?.();
  }

  /**
   * 发布时把 target version 放在 agent.queued_version，不碰 agent.latest_version：
   * 旧客户端轮询 /agent/version 仍然拿到 1.0.0，不会在接单中自己下载；
   * 这里只把在线机器排进服务端队列，队列按空闲/休息逐台推。
   */
  private async autoQueueQueuedRollout(): Promise<void> {
    try {
      const { version } = await this.agentService.getQueuedVersion();
      if (!version || version === '1.0.0') return;
      const targets = await this.agentService.getOnlineCompanionTargets();
      for (const target of targets) {
        if (target.agentVersion === version) continue;
        const scope = await this.agentService.resolveUpdateScope(target.companionId);
        this.agentService.enqueueUpdateWaiter(target.companionId, scope);
      }
    } catch (err: any) {
      logger.warn(`Auto queue rollout failed: ${err?.message || err}`);
    }
  }

  /**
   * 叫号：按排队先后问一遍，跳过正在接单（不能打断）和已经是最新版本的机器，
   * 把「去更新」推给第一台能更新的机器；剩下的等下一次 release 继续叫。
   */
  private async pumpUpdateQueue(): Promise<void> {
    if (this.pumpQueueRunning) {
      this.pumpQueueAgain = true;
      return;
    }
    this.pumpQueueRunning = true;
    try {
      await this.pumpUpdateQueueOnce();
    } finally {
      this.pumpQueueRunning = false;
      if (this.pumpQueueAgain) {
        this.pumpQueueAgain = false;
        // 本轮结束后再补一次；不要在 finally 里无限同步递归。
        setTimeout(() => void this.pumpUpdateQueue(), 0);
      }
    }
  }

  private async pumpUpdateQueueOnce(): Promise<void> {
    const skipped: UpdateWaiter[] = [];
    try {
      const { version, downloadUrl } = await this.agentService.getQueuedVersion();
      for (let i = 0; i < 50; i += 1) {
        const next = this.agentService.takeNextUpdateWaiter();
        if (!next) break;
        // P0-6 名额按店隔离：这家店已经有别的机器在下载 → 放回队列，别去抢（也不打断它）。
        // 一家店在升级不再挡住别的店：别的店的排队机器会被下面继续挑到。
        if (this.agentService.isUpdateScopeBusy(next.scope)) {
          skipped.push(next);
          continue;
        }
        // 刚叫过号的机器，10 分钟内不再叫第二遍。
        // 2026-10-01 线上实测：一台机器被反复叫号时，每次都要把 123MB 整包重下一遍（限速约 3 分钟），
        // 于是全网唯一的更新名额被它和自己的循环占用，队列里别的机器一直「名额被占、不更新」。
        const pushedAt = lastUpdatePushAt.get(next.companionId) || 0;
        if (Date.now() - pushedAt < UPDATE_PUSH_COOLDOWN_MS) {
          logger.info('Update queue: recently notified, skip this round', {
            companionId: next.companionId,
            pushedAgoMs: Date.now() - pushedAt,
          });
          skipped.push(next);
          continue;
        }
        // 2026-10-27 老板明确：接单中也可以静默升级，不能因为正在服务就一直跳过。
        // 下载限速、安装由客户端静默完成，不再等服务结束。
        const [target] = await this.agentService.getCompanionTargetsByIds([next.companionId]);
        if (target && compareVersionStrings(target.agentVersion, version) >= 0) {
          logger.info('Update queue: already on latest, skip', {
            companionId: next.companionId,
            agentVersion: target.agentVersion,
            version,
          });
          continue;
        }
        const sent = this.wsGateway.sendCommand(next.companionId, 'update', { downloadUrl, version });
        logger.info('Update queue: notify next waiter', {
          companionId: next.companionId,
          name: target?.name,
          sent,
          version,
        });
        if (sent) {
          lastUpdatePushAt.set(next.companionId, Date.now());
          // 先把名额留给它：被叫到的机器要错峰几秒才来申请，这几十秒里名额经常被别的机器抢走，
          // 抢不到它就整轮放弃、排队位置也丢了（老板 2026-10-03 报的「徐泽宁一直不升级」）。
          this.agentService.reserveUpdateSlot(next.companionId, next.scope);
          return;
        }
        // 推不出去（离线 / WS 没连上）：放回队列，别把它的排队位置吃掉。
        skipped.push(next);
      }
    } catch (err: any) {
      logger.warn(`Update queue pump error: ${err?.message || err}`);
    } finally {
      for (const waiter of skipped) this.agentService.requeueUpdateWaiter(waiter);
    }
  }

  /** 客户端更新时带的是 refreshToken（7 天），而标准 JWT 守卫只认 accessToken（15 分钟）。
   *  这里手动用双密钥验证，避免 update/acquire 因 401 卡住导致永远无法更新。 */
  private resolveCompanionId(req: any): string {
    const auth = (req.headers?.authorization || req.headers?.Authorization || '') as string;
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return '';
    let payload: any;
    try {
      payload = this.jwt.verify(token, { secret: process.env.JWT_SECRET });
    } catch {
      try {
        payload = this.jwt.verify(token, { secret: process.env.JWT_REFRESH_SECRET });
      } catch {
        return '';
      }
    }
    return payload?.companionId || payload?.sub || '';
  }

  // Public: companion calls this on startup (no auth needed)
  @Get('version')
  async getVersion(): Promise<ApiResponse<unknown>> {
    const data: any = await this.agentService.getLatestVersion();
    // 只有下载地址指向陪玩端整包时才附带指纹（客服客户端走另一条更新通道，不认这个字段）
    if (String(data?.downloadUrl || '').includes('/api/agent/download/latest') || String(data?.downloadUrl || '').includes('chunlv-latest.zip')) {
      const sha256 = companionZipSha256();
      if (sha256) data.sha256 = sha256;
    }
    return { code: 200, message: 'ok', data };
  }

  // Public: companion polls this to reload the web page when a new frontend is deployed.
  @Get('frontend-version')
  async getFrontendVersion(@Req() req: any): Promise<ApiResponse<unknown>> {
    // 2026-10-25：陪玩端外壳每次发网页版都会 webContents.reload()，钱鸿鸣接邀请时
    // 正赶上连续发版，被刷得反复掉线。外壳这一侧先固定一个稳定版号，不再自动刷；
    // 浏览器/管理端仍拿真实版号，用右下角「新版本已就绪」提示手动更新。
    const ua = String(req?.headers?.['user-agent'] || '');
    if (/companion-electron/i.test(ua)) {
      return { code: 200, message: 'ok', data: { version: 'client-stable-v1' } };
    }
    const data = await this.agentService.getFrontendVersion();
    return { code: 200, message: 'ok', data };
  }

  // Public (shared token): a freshly onboarded PC reports the remote-support account it just
  // created, so the machine stays remotely reachable without asking its owner for the password.
  @Post('onboard-report')
  async onboardReport(@Body() body: any, @Req() req: any): Promise<ApiResponse<unknown>> {
    const token = String(req.headers?.['x-onboard-token'] || '');
    if (token !== ONBOARD_REPORT_TOKEN) {
      return { code: 403, message: 'forbidden', data: null };
    }
    const data = this.agentService.recordOnboardReport(body);
    return { code: 200, message: 'ok', data };
  }

  // Public: 前端把「请求根本没到服务器」的网络层故障回传上来。
  // 服务端日志看不到这类失败（连接都没建立），只能靠前端上报，落到 client-errors/。
  @Post('client-error')
  async clientError(@Body() body: any, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = this.agentService.recordClientError({ ...(body || {}), ip: req.ip });
    return { code: 200, message: 'ok', data };
  }

  // Public (shared token): 运维诊断回传。
  // 一键修复脚本 / 看门狗在客户端起不来的机器上也能跑，所以不能要求登录令牌；
  // 用和装机回传同一个共享令牌，内容落到 onboard-reports/diag/，公网下不到。
  @Post('diag-report')
  async diagReport(@Body() body: any, @Req() req: any): Promise<ApiResponse<unknown>> {
    const token = String(req.headers?.['x-onboard-token'] || '');
    if (token !== ONBOARD_REPORT_TOKEN) {
      return { code: 403, message: 'forbidden', data: null };
    }
    const data = this.agentService.recordDiagReport({ ...(body || {}), ip: req.ip });
    return { code: 200, message: 'ok', data };
  }

  // Public: CS client checks for its own updates
  @Get('cs-version')
  async getCsVersion(): Promise<ApiResponse<unknown>> {
    const data = await this.agentService.getCsLatestVersion();
    return { code: 200, message: 'ok', data };
  }

  @Post('cs-heartbeat')
  @UseGuards(AuthGuard('jwt'))
  async csHeartbeat(
    @Req() req: any,
    @Body() body: { agentVersion?: string; clientKind?: string },
  ): Promise<ApiResponse<unknown>> {
    if (!req.user?.id) return { code: 401, message: '未登录', data: null };
    // 记下这台电脑的 IP：客服端老版本不会上报机器指纹，管理端至少要知道「人在哪台机器」，
    // 排查时不用再问「你电脑 IP 是多少」。
    await this.agentService.reportCsVersion(req.user.id, body?.agentVersion || '0.0.0', {
      ip: req.ip,
      clientKind: body?.clientKind,
    });
    return { code: 200, message: 'ok', data: null };
  }

  @Get('cs-version-status')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async csVersionStatus(): Promise<ApiResponse<unknown>> {
    const data = await this.agentService.listCsVersionStatus();
    return { code: 200, message: 'ok', data };
  }

  // Companion client reports heartbeat/version over REST as a reliable fallback
  @Post('heartbeat')
  @UseGuards(AuthGuard('jwt'))
  async heartbeat(@Req() req: any, @Body() body: { agentVersion?: string }): Promise<ApiResponse<unknown>> {
    const user = req.user;
    if (!user?.companionId) {
      return { code: 200, message: 'ok', data: { webBuildId: this.agentService.deployId } };
    }
    const [data, inService] = await Promise.all([
      this.agentService.recordHeartbeat(user.companionId, body?.agentVersion),
      this.agentService.isCompanionInService(user.companionId),
    ]);
    return {
      code: 200,
      message: 'ok',
      data: { ...data, webBuildId: this.agentService.deployId, inService },
    };
  }

  // 远程自测：让陪玩端自杀进程，验证看门狗是否会自动拉起
  @Post('test-watchdog')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async testWatchdog(@Body() body: { companionId: string }): Promise<ApiResponse<unknown>> {
    if (!body?.companionId) {
      return { code: 400, message: '缺少陪玩ID', data: null };
    }
    this.wsGateway.sendCommand(body.companionId, 'test_watchdog', {});
    return { code: 200, message: '自测指令已发送', data: { companionId: body.companionId } };
  }

  // 陪玩端上报本地日志（排查掉线/看门狗用），服务端只落日志便于运维检索。
  @Post('logs/report')
  @UseGuards(AuthGuard('jwt'))
  async reportLogs(
    @Req() req: any,
    @Body() body: { source?: string; lines?: string },
  ): Promise<ApiResponse<unknown>> {
    const companionId = req.user?.companionId || req.user?.id || '';
    const lines = body?.lines || '';
    logger.info('RECV client logs', {
      companionId,
      source: body?.source || '',
      len: lines.length,
    });
    // 每条一行写进 combined.log，方便用 companionId 检索
    for (const line of lines.split(/\r?\n/)) {
      if (line.trim()) logger.info('CLIENT_LOG', { companionId, source: body?.source || '', line });
    }
    return { code: 200, message: 'ok', data: null };
  }

  // 陪玩端下载更新前先申请名额，服务端串行放行，避免多台同时下载抢带宽。
  @Post('update/acquire')
  async acquireUpdateSlot(@Req() req: any): Promise<ApiResponse<unknown>> {
    // 新机器装完还没登录，拿不到令牌：用 IP 兜底给它一个排队身份。
    // 否则客户端只能打印「Update slot busy」，版本卡死在装机包那一版。
    const companionId = this.resolveCompanionId(req) || `anon:${req.ip || 'unknown'}`;
    // P0-6：名额按店隔离，先解析出这台机器归属的店（未登录的 anon:* 落到共享名额）。
    const scope = await this.agentService.resolveUpdateScope(companionId);
    const result = this.agentService.acquireUpdateSlot(companionId, scope);
    return { code: 200, message: 'ok', data: result };
  }

  @Post('update/release')
  async releaseUpdateSlot(@Req() req: any): Promise<ApiResponse<unknown>> {
    const companionId = this.resolveCompanionId(req);
    const scope = await this.agentService.resolveUpdateScope(companionId);
    this.agentService.releaseUpdateSlot(companionId, scope);
    return { code: 200, message: 'ok', data: null };
  }

  // Public: 自动更新专用 —— 返回 win-unpacked 的 zip，SystemHelper 服务按 zip 解压覆盖安装目录。
  // 限速下发：全速下发会把办公室那条网占满，别的陪玩接口请求超时（看起来像掉线）。
  @Get('download/latest')
  async downloadLatest(@Res() res: Response): Promise<void> {
    const zipPath = this.agentService.getLatestZipPath();
    if (!fs.existsSync(zipPath)) {
      res.status(404).json({ code: 404, message: '更新包不存在，请先构建', data: null });
      return;
    }
    await streamFileThrottled(zipPath, 'chunlv-latest.zip', res);
  }

  // Public: 全新安装 / 远程部署专用 —— 返回 NSIS 安装器。
  @Get('download/exe')
  async downloadExe(@Res() res: Response): Promise<void> {
    const exePath = this.agentService.getLatestExePath();
    if (!fs.existsSync(exePath)) {
      res.status(404).json({ code: 404, message: '安装包不存在，请先构建', data: null });
      return;
    }
    // 2026-10-18：安装器显示名统一「蠢驴电竞」，下载文件名也用中性名。
    res.download(exePath, '蠢驴电竞-Setup.exe');
  }

  // Public: 客服端自动更新专用 —— 返回 win-unpacked 的 zip。
  // 客服端下载后交给 SystemHelper 服务（系统权限）解压换装，全程不弹 UAC；
  // 老客服端不认识这个地址，会继续用下面的 download/cs。
  @Get('download/cs-zip')
  async downloadCsZip(@Res() res: Response): Promise<void> {
    const zipPath = this.agentService.getLatestCsZipPath();
    if (!fs.existsSync(zipPath)) {
      res.status(404).json({ code: 404, message: '客服端更新包不存在，请先构建', data: null });
      return;
    }
    await streamFileThrottled(zipPath, 'chunlv-cs-latest.zip', res);
  }

  // Public: CS client downloads its own installer
  @Get('download/cs')
  async downloadCs(@Res() res: Response): Promise<void> {
    const exePath = this.agentService.getLatestCsExePath();
    if (!fs.existsSync(exePath)) {
      res.status(404).json({ code: 404, message: '客服端安装包不存在，请先构建', data: null });
      return;
    }
    res.download(exePath, '客服管理-Setup.exe');
  }

  // Admin only: view version distribution
  @Get('version-status')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async getVersionStatus(): Promise<ApiResponse<unknown>> {
    const data = await this.agentService.getVersionStatus();
    return { code: 200, message: 'ok', data };
  }

  // Admin only: 看更新队列（谁在下载、几台在排队），发布时用来盯铺开进度
  @Get('update/queue')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async getUpdateQueue(): Promise<ApiResponse<unknown>> {
    return {
      code: 200,
      message: 'ok',
      // 老字段（共享名额）形状不变，另加 byScope：发布时能看清「哪家店在下载、还有几台在排队」
      data: { ...this.agentService.getUpdateSlot(), byScope: this.agentService.getUpdateScopes() },
    };
  }

  // Admin only: trigger build and push
  @Post('build-and-push')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async buildAndPush(@Req() req: any): Promise<ApiResponse<unknown>> {
    const result = await this.agentService.buildAndPush();

    if (result.success) {
      if (req.user?.studioId) {
        this.wsGateway.broadcastToStudio(req.user.studioId, 'pc:command', {
          command: 'update',
          downloadUrl: '/api/agent/download/latest',
          version: result.version,
        });
      }
      return { code: 200, message: '构建成功，已推送到在线陪玩', data: result };
    }

    return { code: 500, message: '构建失败', data: result };
  }

  // Admin only: push update to specific companions
  @Post('update/push')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async pushUpdate(@Body() body: { companionIds: string[] }): Promise<ApiResponse<unknown>> {
    const { companionIds } = body;
    if (!companionIds || companionIds.length === 0) {
      return { code: 400, message: '请选择至少一个陪玩', data: null };
    }

    const { version } = await this.agentService.getLatestVersion();
    const targets = await this.agentService.getCompanionTargetsByIds(companionIds);
    // 不直接让客户端下载，全部进服务端队列：接单中跳过，空闲一台一台下，
    // 避免同一时间多台电脑抢满办公室网络。
    for (const target of targets) {
      const scope = await this.agentService.resolveUpdateScope(target.companionId);
      this.agentService.enqueueUpdateWaiter(target.companionId, scope);
    }

    return {
      code: 200,
      message: `已加入更新队列 ${targets.length} 台，按空闲状态逐台下载`,
      data: { queued: targets.length, version, results: targets },
    };
  }

  // Admin only: push update to entire studio (OWNER pushes to all companions)
  @Post('update/push-studio')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async pushUpdateStudio(@Req() req: any): Promise<ApiResponse<unknown>> {
    const { version } = await this.agentService.getLatestVersion();
    const studioId = req.user?.studioId;

    if (!studioId && req.user?.role !== 'OWNER') {
      return { code: 400, message: '未找到所属工作室', data: null };
    }

    const targets = await this.agentService.getOnlineCompanionTargets(studioId || undefined);
    for (const target of targets) {
      const scope = await this.agentService.resolveUpdateScope(target.companionId);
      this.agentService.enqueueUpdateWaiter(target.companionId, scope);
    }

    return {
      code: 200,
      message: `已加入更新队列 ${targets.length} 台，按空闲状态逐台下载`,
      data: { queued: targets.length, version, results: targets },
    };
  }

  // Admin only: generate deploy script
  @Get('deploy/script')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async getDeployScript(@Req() req: any): Promise<ApiResponse<unknown>> {
    const serverUrl = resolveServerUrl(req);
    const script = this.agentService.generateDeployScript(serverUrl);
    const downloadUrl = `${serverUrl}/api/agent/download/exe`;

    return {
      code: 200,
      message: 'ok',
      data: { script, downloadUrl, serverUrl },
    };
  }

  // Scan LAN — ping sweep subnet, then detect Windows via SMB port
  @Get('deploy/scan-lan')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async scanLan(): Promise<ApiResponse<unknown>> {
    const hosts: { ip: string; mac?: string }[] = [];
    const seen = new Set<string>();

    // 读取宿主机 ARP 表（容器通过只读挂载 /proc/net/arp 共享）
    try {
      if (fs.existsSync('/host-arp')) {
        const raw = fs.readFileSync('/host-arp', 'utf-8');
        for (const line of raw.split('\n')) {
          const parts = line.trim().split(/\s+/);
          const ip = parts[0];
          const mac = parts[3];
          if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !seen.has(ip)) {
            seen.add(ip);
            hosts.push({ ip, mac: mac && mac !== '00:00:00:00:00:00' ? mac : undefined });
          }
        }
      }
    } catch {}

    // ARP table (fast, already-communicated devices)
    try {
      const raw = execSync('arp -a', { timeout: 3000, encoding: 'utf-8' }) as string;
      for (const line of raw.split('\n')) {
        const m = line.match(/\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-f:]+)/i);
        if (m && !seen.has(m[1])) {
          seen.add(m[1]);
          hosts.push({ ip: m[1], mac: m[2] });
        }
      }
    } catch {}

    // 安全慢速扫描常见局域网段。
    // 之前用 `fping -r 1` 对两个 /24 一次性高速打 ICMP，廉价路由器/交换机很容易瞬间拥塞。
    // 改为 `-c 1 -i 50`：每个 IP 只 ping 一次，间隔 50ms，单个 /24 约 13 秒，不会再形成 ping 风暴。
    try {
      const subnets = ['192.168.0.0/24', '192.168.1.0/24'];
      for (const subnet of subnets) {
        try {
          const result = execSync(`fping -a -c 1 -i 50 -t 300 -g ${subnet} 2>/dev/null || true`, {
            timeout: 20000,
            encoding: 'utf-8',
          }) as string;
          for (const line of result.split('\n')) {
            const ip = line.trim();
            if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !seen.has(ip)) {
              seen.add(ip);
              hosts.push({ ip });
            }
          }
        } catch {}
      }
    } catch {}

    // 容器里没有主机网卡时，再用当前进程网卡补充一次（慢速，且跳过 docker 网段）。
    try {
      const nets = os.networkInterfaces();
      const scanned = new Set<string>();
      for (const iface of Object.values(nets) as any[]) {
        for (const addr of iface as any[]) {
          if (addr.family !== 'IPv4' || addr.internal) continue;
          const ip = addr.address;
          if (!/^192\.168\.\d+\.\d+$/.test(ip)) continue;
          const subnet = ip.split('.').slice(0, 3).join('.');
          if (scanned.has(subnet)) continue;
          scanned.add(subnet);
          try {
            const result = execSync(`fping -a -c 1 -i 50 -t 300 -g ${subnet}.0/24 2>/dev/null || true`, {
              timeout: 20000,
              encoding: 'utf-8',
            }) as string;
            for (const line of result.split('\n')) {
              const found = line.trim();
              if (found && !seen.has(found) && /^\d+\.\d+\.\d+\.\d+$/.test(found)) {
                seen.add(found);
                hosts.push({ ip: found });
              }
            }
          } catch {}
        }
      }
    } catch {}

    // 3. Sort by IP
    hosts.sort((a, b) => {
      const aParts = a.ip.split('.').map(Number);
      const bParts = b.ip.split('.').map(Number);
      for (let i = 0; i < 4; i++) {
        if (aParts[i] !== bParts[i]) return aParts[i] - bParts[i];
      }
      return 0;
    });

    return { code: 200, message: `发现 ${hosts.length} 台设备`, data: hosts };
  }

  // Admin only: generate PsExec remote deploy script
  @Post('deploy/remote-script')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async getRemoteDeployScript(
    @Body() body: { targetIPs: string[]; adminUser: string; adminPass: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const { targetIPs, adminUser, adminPass } = body;
    if (!targetIPs || targetIPs.length === 0) {
      return { code: 400, message: '请输入目标电脑 IP', data: null };
    }
    if (!adminUser) {
      return { code: 400, message: '请输入管理员账号', data: null };
    }

    const serverUrl = resolveServerUrl(req);
    const script = this.agentService.generateRemoteDeployScript({
      targetIPs,
      adminUser,
      adminPass,
      serverUrl,
    });
    const downloadUrl = `${serverUrl}/api/agent/download/exe`;

    return {
      code: 200,
      message: 'ok',
      data: { script, downloadUrl, serverUrl, targetCount: targetIPs.length },
    };
  }

  // Admin only: execute remote deploy directly from server (no manual step needed)
  @Post('deploy/execute')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async executeRemoteDeploy(
    @Body() body: { targetIPs: string[]; adminUser?: string; adminPass?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const { targetIPs, adminUser, adminPass } = body;
    if (!targetIPs || targetIPs.length === 0) {
      return { code: 400, message: '请输入目标电脑 IP', data: null };
    }

    const serverUrl = resolveServerUrl(req);
    const result = await this.agentService.executeRemoteDeploy({
      targetIPs,
      adminUser: adminUser || 'Administrator',
      adminPass: adminPass || '',
      serverUrl,
    });

    const okCount = result.results.filter((r) => r.status === 'OK').length;
    return {
      code: 200,
      message: `部署完成: ${okCount}/${result.results.length} 成功`,
      data: result,
    };
  }
}
