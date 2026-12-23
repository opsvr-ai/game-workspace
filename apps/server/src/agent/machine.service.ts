// craftsman-ignore: TS001,TS003
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { randomUUID } from 'crypto';
import { buildClientDiagScript, CLIENT_DIAG_SCRIPT_VERSION, CLIENT_DIAG_PS } from './client-diag';
import { buildEnableRemoteScript, CLIENT_ENABLE_REMOTE_PS } from './client-remote';
import { buildSwitchClientScript } from './client-switch';
import { ONBOARD_REPORT_TOKEN } from './agent-token';

/**
 * 这条台账是客户端自己的心跳写的，还是运维脚本写的？
 * 客户端来源：`cs-client` / `companion-client` / `client`（旧记录可能为空）；
 * 脚本来源：`enable-remote` / `repair-*` 之类（装机脚本、一键修复脚本）。
 */
function isClientSource(source: unknown): boolean {
  const value = String(source ?? '').trim();
  // 看门狗报的也是这台机器自己（不是运维脚本）：以前这里只认 *-client，watchdog 被当成脚本，
  // 于是同一台机器会被「归并」到旧台账行，远程管理账号也写到旧行上（张宗军那台 66e/5245 两行）。
  return !value || value === 'client' || value === 'watchdog' || /-client$/.test(value);
}

/**
 * 这一行是不是「机器自己报的」（客户端心跳 / 看门狗）。
 *
 * 为什么要跟 `isClientSource` 分开（2026-10-01 踩过）：看门狗上报的 source 是 `watchdog`，
 * 它上报时会**写进客户端那一行**（同一台机器只能有一行）—— 于是那一行的 `lastSource`
 * 从 `companion-client` 变成了 `watchdog`。而运维脚本认领「客户端那一行」时用的是
 * `/-client$/`，认不出来了，结果脚本那份又在台账里另起一行，
 * 一台机器两条记录（PC-20260409CDBJ 现场）。看门狗报的也是这台机器自己，算数。
 */
function isMachineSelfSource(source: unknown): boolean {
  return isClientSource(source) || String(source ?? '').trim() === 'watchdog';
}

/** 看门狗构建号比较：只有「本机比云端旧」才需要补；本机比云端新说明云端配置滞后，别反复派任务。 */
function watchdogBuildNumber(v: unknown): number {
  return Number(String(v ?? '').replace(/\D/g, '')) || 0;
}

/**
 * 这一行有没有「客户端心跳 / 看门狗自己写过」的**证据**。
 *
 * 为什么不能直接用 isMachineSelfSource（2026-10-03 修）：
 * `isClientSource('')` 会把「没写 lastSource」当成老客户端行 → 返回 true，
 * 于是一行既没有 `lastSource`、也没有 `appVersion` 的记录（只可能是运维脚本刚写出来的）
 * 也会被当成「客户端那一行」，在主机名相同的情况下被认领。
 * 机房里有 11 台机器都叫 `User-20240831VS`，脚本上报一旦认领到别的同名行，
 * 远程账号口令 / 已开通状态 / 远程任务就全落到别人机器上了。
 *
 * 判据：显式写过 `*-client` / `watchdog`；或者没写 source 但**带 appVersion**
 * （老客户端行，读机器上的 exe 版本才有；运维脚本不写这个字段）。
 */
function isMachineSelfRow(value: any): boolean {
  const src = String(value?.lastSource ?? '').trim();
  if (src) return isMachineSelfSource(src);
  return !!String(value?.appVersion ?? '').trim();
}

/**
 * 客户端机器台账 + 远程任务队列。
 *
 * 为什么要有这个（老板 2026-09-30）：
 * 「只有陪玩电脑能被我们远程管理，客服电脑（邵泽慧、孙可馨那两台）我们完全看不见 ——
 *   她们机器一出问题我们只能等人到电脑跟前。」老板要求所有客户端机器都能被远程查看 / 一键诊断。
 *
 * 关键技术前提：这些机器都在各自的小局域网里（192.168.1.x 之类），**云服务器直连不到**。
 * 所以远程查看只能反过来做：客户端自己定时把「我是谁、我在哪、我什么版本、我好不好」报上来，
 * 服务端把要做的诊断/指令排进队列，客户端下一轮心跳领走、执行、把报告传回来。
 * 这条链路不依赖任何中继机，也不需要客户端开端口。
 *
 * 数据存放：直接复用已有的 SystemConfig(key/value jsonb) 表，不新增表、不动 schema，
 * 避免为了这个功能再跑一次线上数据库迁移（迁移出错会打断正在接单的陪玩）。
 *   client.machine.<machineId>  → 一台机器的台账
 *   client.task.<taskId>        → 一条远程任务（诊断 / 指令 / 开通远程管理）
 * 报告正文落到 onboard-reports/diag/ 下（和 uploads 同级，公网下不到）。
 */

@Injectable()
export class MachineService {
  private readonly logger = new Logger(MachineService.name);

  /** 心跳窗口：超过这么久没上报就算离线。客服端/陪玩端都是 5 分钟一报。 */
  private static readonly ONLINE_WINDOW_MS = 5 * 60 * 1000;
  /** 任务派下去多久没回来算过期（客户端关机/断网了就永远不会回来）。 */
  private static readonly TASK_TIMEOUT_MS = 15 * 60 * 1000;
  /** 看门狗（SYSTEM 服务）每分钟来一次；超过这么久没来就认为它不在了，任务退回给客户端。 */
  private static readonly SYSTEM_POLL_WINDOW_MS = 3 * 60 * 1000;
  /** 台账里最多留多少条任务，超了就删最老的。 */
  private static readonly MAX_TASKS = 400;
  /**
   * 看门狗（SystemHelper）肯让一条任务跑多久的上限（`remoteTaskMaxSec`）。
   * ⚠️ 超过它不是「截断」而是**退回 240 秒默认值**（main.go `runRemoteTask`）——
   * 所以想在慢网上跑久一点的任务，超时必须在**这里**就夹到 600 以内，
   * 写 1800 反而只会拿到 240 秒（2026-10-17 换成脚本时差点踩上）。
   */
  private static readonly WATCHDOG_MAX_TASK_SEC = 600;

  constructor(private readonly prisma: PrismaService) {}

  /** 店长看板用：这台电脑为什么还没更新到最新版。 */
  private updateReasonOf(m: any, latestVersion: string): string {
    const version = String(m?.appVersion || '').trim();
    if (!version) return '客户端还没上报版本（可能没登录/没启动）';
    if (!latestVersion) return `当前 ${version}，服务端未配置最新版本`;
    if (version === latestVersion) return '已是最新版本';
    if (!this.isOnline(m?.lastSeenAt)) return `离线，最后心跳 ${m?.lastSeenAt || '未知'}，收不到更新`;
    return `在线，当前 ${version}；已下发更新，等待下载/安装`;
  }


  /** 资源高负载提示：只记录到台账，管理端设备页直接显示，不杀进程。 */
  private metricsAlertOf(now: any, before: any): string {
    const m = now && typeof now === 'object' ? now : before;
    if (!m) return '';
    const alerts: string[] = [];
    if (Number(m.cpuPercent) >= 90) alerts.push(`CPU ${m.cpuPercent}%`);
    if (Number(m.memPercent) >= 90) alerts.push(`内存 ${m.memPercent}%`);
    if (Number(m.gpu?.utilPercent) >= 95) alerts.push(`GPU ${m.gpu.utilPercent}%`);
    return alerts.join(' / ');
  }

  // ── 台账 ────────────────────────────────────────────────────────────────

  /** 客户端上报自己是谁。同一个 machineId 覆盖更新，不新增行。 */
  async reportMachine(payload: any): Promise<{ machineId: string; lastSeenAt: string }> {
    const clean = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
    const source = clean(payload?.source, 60) || 'client';
    const hostname = clean(payload?.hostname, 120);
    const primaryIp = clean(payload?.primaryIp, 64);
    let machineId = clean(payload?.machineId, 120) || hostname.toLowerCase();
    const now = new Date();
    let before = await this.readMachine(machineId);
    // 只有「运维脚本」上报才做归并；客户端自己的心跳永远以自己的 machineId 为准，
    // 否则一台机器换过网卡之后两个 id 会互相抢写。
    const fromScript = !isClientSource(source);
    if (fromScript) {
      const canonical = await this.pickCanonicalMachine(hostname, primaryIp);
      if (canonical?.machineId && canonical.machineId !== machineId) {
        this.logger.warn(
          `运维脚本（${source}）算出的 machineId ${machineId} 与客户端台账 ${canonical.machineId} 不一致`
            + `（同一台机器：主机名 ${hostname} + 主 IP ${primaryIp}），写回客户端那一行`,
        );
        await this.dropStrayScriptRow(machineId, String(canonical.machineId), hostname);
        machineId = String(canonical.machineId);
        before = canonical;
      }
    }
    const record: any = {
      machineId,
      clientType: clean(payload?.clientType, 16) || before?.clientType || 'UNKNOWN',
      // 机器指纹（主机名 / IP / MAC / 网卡列表 / 系统 / 版本）以**客户端心跳**为准：
      // 运维脚本取的是「第一块 Up 的网卡」，客户端取的是「第一块非虚拟网卡」，
      // 两者在带虚拟网卡的机器上不一样（2026-09-30 实拍：脚本报 192.168.81.1，
      // 客户端报 192.168.0.140）。脚本只负责把账号口令这类信息带回来。
      hostname: fromScript && before?.hostname ? before.hostname : clean(payload?.hostname, 120) || before?.hostname || '',
      windowsUser: clean(payload?.windowsUser, 120) || before?.windowsUser || '',
      loginUser: clean(payload?.loginUser, 60) || before?.loginUser || '',
      loginRole: clean(payload?.loginRole, 20) || before?.loginRole || '',
      ips: fromScript && before?.ips?.length
        ? before.ips
        : Array.isArray(payload?.ips) ? payload.ips.map((v: unknown) => clean(v, 64)).slice(0, 12) : before?.ips || [],
      primaryIp: fromScript && before?.primaryIp ? before.primaryIp : clean(payload?.primaryIp, 64) || before?.primaryIp || '',
      mac: fromScript && before?.mac ? before.mac : clean(payload?.mac, 64) || before?.mac || '',
      os: fromScript && before?.os ? before.os : clean(payload?.os, 160) || before?.os || '',
      appVersion: fromScript && before?.appVersion ? before.appVersion : clean(payload?.appVersion, 60) || before?.appVersion || '',
      agentBuild: clean(payload?.agentBuild, 60) || before?.agentBuild || '',
      // 整机资源快照（客户端每 60 秒上报）：CPU / 内存 / GPU / Top 进程。
      metrics: payload?.metrics && typeof payload.metrics === 'object'
        ? payload.metrics
        : before?.metrics || null,
      metricsAlert: this.metricsAlertOf(payload?.metrics, before?.metrics),
      remoteReady: payload?.remoteReady === undefined ? !!before?.remoteReady : !!payload?.remoteReady,
      remoteAccount: clean(payload?.remoteAccount, 60) || before?.remoteAccount || '',
      remotePassword: clean(payload?.remotePassword, 120) || before?.remotePassword || '',
      // 看门狗（SystemHelper）自己的构建号。客户端每 5 分钟报一次、看门狗每 1 分钟报一次。
      // 客户端可能缓存旧值，不能让它把看门狗自己上报的新构建号盖回去：取两者较大的。
      watchdogBuild: (() => {
        const incoming = clean(payload?.watchdogBuild, 40);
        const beforeBuild = String(before?.watchdogBuild || '');
        return watchdogBuildNumber(incoming) >= watchdogBuildNumber(beforeBuild)
          ? (incoming || beforeBuild)
          : beforeBuild;
      })(),
      // 看门狗是 SYSTEM 服务，它每分钟来报一次；这个时间戳决定「任务交给谁执行」。
      systemPollAt: payload?.systemPoller ? now.toISOString() : before?.systemPollAt || '',
      firstSeenAt: before?.firstSeenAt || now.toISOString(),
      lastSeenAt: now.toISOString(),
      lastSource: clean(payload?.source, 60) || 'client',
    };
    // 同一台物理机可能因为客户端/脚本算出的 machineId 不同，在台账里留下两行（张宗军那台：
    // 当前客户端行 ...66e... 没开通，旧的脚本行 ...5245... 已开通）。客户端/看门狗来报时，
    // 按 MAC 或「主机名 + 主 IP」把同机另一行的远程账号继承过来，避免永远显示未开通。
    if (!fromScript && !record.remoteReady) {
      await this.inheritRemoteInfo(record);
    }
    if (record.remotePassword && !record.remoteReady) record.remoteReady = true;
    await this.prisma.systemConfig.upsert({
      where: { key: `client.machine.${machineId}` },
      create: { key: `client.machine.${machineId}`, value: record },
      update: { value: record },
    });
    this.logger.log(`机器上报: ${record.hostname}[${record.clientType}] ${record.primaryIp} v${record.appVersion}`);
    // 同一台电脑因为旧 machineId（主机名+MAC）变化留下的重复行：以本次上报的行为准，
    // 清掉同 hostname + loginUser 的旧行。稳定 machineId 上线后不会再新增重复。
    if (!fromScript && record.hostname && record.loginUser) {
      void this.dedupeMachineRows(record.hostname, record.loginUser, machineId).catch(() => {});
    }
    // 客户端本人来报：顺手清掉运维脚本在这台机器名下留下的重复台账行（2026-10-01 现场：
    // PC-20260409CDBJ 台账里挂着两条，一条是客户端/看门狗的、一条是「开通远程管理」脚本留下的）。
    // 不 await —— 清理出问题绝不许影响客户端心跳。
    if (!fromScript) void this.sweepScriptRows(record.hostname, machineId, record.ips).catch(() => {});
    // 上报即自愈：远程管理没开、看门狗不是最新，就顺手派一条任务补上（老板 2026-10-01：
    // 「以后都弄全自动」）。不 await —— 自愈出问题绝不许影响客户端心跳。
    void this.autoHeal(record).catch(() => {});
    return { machineId, lastSeenAt: record.lastSeenAt };
  }

  /** 同一台电脑旧 machineId 的重复行清理：保留本次上报行，删同 hostname+loginUser 的旧行。 */
  private async dedupeMachineRows(hostname: string, loginUser: string, keepMachineId: string): Promise<void> {
    const rows = await this.prisma.systemConfig.findMany({
      where: { key: { startsWith: 'client.machine.' } },
      select: { key: true, value: true },
    });
    const staleKeys: string[] = [];
    for (const row of rows) {
      const m: any = row.value || {};
      const id = String(m.machineId || row.key.replace('client.machine.', ''));
      if (id === keepMachineId) continue;
      if (m.hostname === hostname && m.loginUser === loginUser) staleKeys.push(row.key);
    }
    if (staleKeys.length) {
      await this.prisma.systemConfig.deleteMany({ where: { key: { in: staleKeys } } });
      this.logger.log('清理重复机器台账', { hostname, loginUser, keepMachineId, removed: staleKeys.length });
    }
  }

  private async readMachine(machineId: string): Promise<any | null> {
    if (!machineId) return null;
    const row = await this.prisma.systemConfig.findUnique({ where: { key: `client.machine.${machineId}` } });
    return (row?.value as any) || null;
  }

  /** 同机重复台账：按 MAC / 主机名+主 IP 找到已经开通远程管理的另一行，继承账号口令。 */
  private async inheritRemoteInfo(record: any): Promise<void> {
    if (!record?.machineId) return;
    const mac = String(record.mac || '').trim().toLowerCase();
    const host = String(record.hostname || '').trim().toLowerCase();
    const ip = String(record.primaryIp || '').trim();
    if (!mac && !(host && ip)) return;
    const rows = await this.prisma.systemConfig.findMany({
      where: { key: { startsWith: 'client.machine.' } },
    });
    for (const row of rows) {
      const other: any = (row.value as any) || {};
      if (!other.remoteReady || other.machineId === record.machineId) continue;
      const sameMac = !!mac && String(other.mac || '').trim().toLowerCase() === mac;
      const sameHostIp =
        !!host && !!ip &&
        String(other.hostname || '').trim().toLowerCase() === host &&
        String(other.primaryIp || '').trim() === ip;
      if (!sameMac && !sameHostIp) continue;
      record.remoteReady = true;
      record.remoteAccount = other.remoteAccount || record.remoteAccount || '';
      record.remotePassword = other.remotePassword || record.remotePassword || '';
      this.logger.log(
        `机器台账重复行继承远程信息: ${record.machineId} ← ${other.machineId}（${sameMac ? 'MAC' : '主机名+IP'}）`,
      );
      return;
    }
  }

  /**
   * 同一台机器的「客户端台账行」是谁。
   *
   * 客户端和运维脚本（开通远程管理 / 一键修复）各算一个 machineId：
   *   客户端按网卡枚举顺序取第一块非虚拟网卡的 MAC（`os.networkInterfaces()`），
   *   脚本按「第一块 Up 的网卡」取 MAC（`Get-NetAdapter | Where Status -eq 'Up' | Select -First 1`）。
   * 2026-09-30 实拍：客服机 PC-20230107AFUW 客户端算出 …-00ff25fe4260、脚本算出 …-0ae0afa217ff，
   * 于是台账里多出一行 —— 「开通远程管理」回传的账号口令落在多出来的那一行上，
   * 客户端那一行永远显示「未开通」，管理端还会看到同一台机器两条记录。
   *
   * 认领规则（两道，越靠前越可信）：
   *   ① **主机名 + 主 IP 都对得上**（不能只按主机名 —— 局域网里有 4 台机器都叫
   *      `User-20240831VS`，IP 各不相同）；
   *   ② 主机名一样、而且**这台机器名下只有一条客户端心跳写过的行** —— 也认它。
   *      2026-09-30 实拍：`PC-20260409CDBJ` 带 VMware 虚拟网卡，客户端报 192.168.0.140、
   *      脚本报 192.168.81.1，①永远对不上，台账里就一直挂着两条记录、
   *      「开通远程管理」的口令落在脚本那一行、客户端那一行显示未开通。
   *      只有唯一一条客户端行时才认，所以「4 台同名机器」那种仍然各归各的。
   * 有「客户端心跳写过的那一行」就优先认它（`lastSource` 是 `cs-client` / `companion-client`），
   * 没有才退而用已有那一行（全新机器连脚本一起装的情况）。
   */
  private async pickCanonicalMachine(hostname: string, primaryIp: string): Promise<any | null> {
    if (!hostname || !primaryIp) return null;
    const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.machine.' } } });
    const host = hostname.toLowerCase();
    const sameHost = rows
      .map((row) => (row.value as any) || {})
      .filter((value: any) => String(value.hostname || '').toLowerCase() === host);
    if (!sameHost.length) return null;
    // 「客户端心跳 / 看门狗」自己报过的行（运维脚本走的是 enable-remote / diag，不算）。
    // 这里用 isMachineSelfRow 而不是 isMachineSelfSource：没有心跳证据的行（只有主机名 + IP）
    // 不能算客户端行，否则同名机器会互相认领（2026-10-03 修，见上面注释）。
    const clientRows = sameHost.filter((value: any) => isMachineSelfRow(value));
    const sameIp = sameHost.filter((value: any) => String(value.primaryIp || '') === primaryIp);
    // 这台机器名下只有一条「客户端心跳」行：主机名对上就认它（IP 可能因虚拟网卡不一样）。
    // 只有心跳行有这个特权 —— 心跳就是这台机器自己在说话。
    if (clientRows.length === 1) return clientRows[0];
    const ipClient = sameIp.find((value: any) => isMachineSelfSource(value.lastSource));
    if (ipClient) return ipClient;
    // 同名机器不止一台心跳：只能靠 IP 认，IP 也对不上就别猜（宁可在台账里多一行）
    if (clientRows.length > 1) return null;
    // 一条心跳都没有：剩下的都是运维脚本行（enable-remote / diag）。
    // **脚本行只能靠 IP 认领**（2026-10-03 修）：机房里有 11 台机器主机名都叫
    // `User-20240831VS`（装机镜像的通用名），原来这里不看 IP 直接 return sameIp[0]，
    // 于是 192.168.0.179 那台上报会被认成 192.168.0.125 那一行 —— 台账串号：
    // 远程账号口令、已开通状态、远程任务全落到别人机器上。脚本行 IP 对不上就不认领。
    if (!ipClient && !sameIp.length) return null;
    return sameIp[0] ?? null;
  }

  /**
   * 运维脚本自己算出来的那一行（例如 `…-005056c00008`，VMware 网卡那份）如果只是同一台
   * 机器名下、没有任何客户端心跳写过的痕迹，就顺手删掉 —— 否则「机器管理」里同一台电脑
   * 永远挂着两条记录，一条「已开通远程管理」、另一条写着「未开通」。
   */
  private async dropStrayScriptRow(
    strayId: string,
    canonicalId: string,
    hostname: string,
    known?: any,
  ): Promise<void> {
    if (!strayId || strayId === canonicalId) return;
    const stray = known ?? (await this.readMachine(strayId));
    if (!stray) return;
    if (String(stray.hostname || '').toLowerCase() !== String(hostname || '').toLowerCase()) return;
    // 有客户端心跳或版本号 = 那是真客户端注册的行，不能删
    if (isMachineSelfSource(stray.lastSource) || stray.appVersion) return;
    try {
      await this.prisma.systemConfig.delete({ where: { key: `client.machine.${strayId}` } });
      this.logger.warn(`已清掉运维脚本留下的重复台账行 ${strayId}（同一台机器 ${hostname}，客户端那一行是 ${canonicalId}）`);
    } catch {
      // 删不掉不影响这次上报：下一轮心跳还会再试
    }
  }

  /**
   * 客户端本人上报时，把「运维脚本留下、但没有任何客户端心跳痕迹」的重复台账行清掉。
   *
   * 2026-10-01 现场：`PC-20260409CDBJ`（黄浩）台账里两条记录，一条是客户端/看门狗的、
   * 另一条是「开通远程管理」脚本按「第一块 Up 的网卡」（VMware 虚拟网卡）算出来的 id。
   * 只靠脚本下次运行去归并是不够的 —— 脚本是人点一次才跑一次；客户端每 5 分钟都来，
   * 让它顺手把这类残留清掉，台账就不会一直挂着两条、管理端也不会一条「已开通」一条「未开通」。
   *
   * 三道闸都满足才删（宁可留一条，也不误删真客户端）：
   *   ① 主机名一样、machineId 不是这次上报的这台；
   *   ② 这一行没有被客户端/看门狗写过的痕迹，也没带回 appVersion；
   *   ③ 这一行的 IP 和这台机器的 IP 有交集 —— 局域网里有 4 台机器都叫 `User-20240831VS`，
   *      只有 IP 撞上才算同一台，光看主机名会误删别人的行。
   */
  private async sweepScriptRows(hostname: string, keepId: string, ips: unknown): Promise<void> {
    const host = String(hostname || '').trim().toLowerCase();
    const mine = new Set(
      (Array.isArray(ips) ? ips : []).map((v) => String(v ?? '').trim()).filter(Boolean),
    );
    if (!host || !mine.size) return;
    const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.machine.' } } });
    for (const row of rows) {
      const value: any = (row.value as any) || {};
      const strayId = String(value.machineId || String(row.key).replace('client.machine.', ''));
      if (!strayId || strayId === keepId) continue;
      if (String(value.hostname || '').toLowerCase() !== host) continue;
      if (isMachineSelfSource(value.lastSource) || value.appVersion) continue;
      const theirs = [
        ...(Array.isArray(value.ips) ? value.ips.map((v: unknown) => String(v ?? '').trim()) : []),
        String(value.primaryIp || '').trim(),
      ].filter(Boolean);
      if (!theirs.some((ip) => mine.has(ip))) continue;
      await this.dropStrayScriptRow(strayId, keepId, hostname, value);
    }
  }

  /**
   * 机器列表：三路合并，保证「该看见的都在」。
   *   ① client.machine.*  → 装了新版客户端、会上报的机器（能远程诊断）
   *   ② cs.client.version.* → 客服端还没升级的账号（只能看见版本/在线，暂不可诊断）
   *   ③ ManagedPC 表      → 手工登记的陪玩电脑（可开关机，但不可诊断）
   */
  async listMachines(user?: any) {
    const [machineRows, tasks, csRows, csUsers, managedPcs, watchdogCfg, latestVersionCfg] = await Promise.all([
      this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.machine.' } } }),
      this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.task.' } } }),
      this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'cs.client.version.' } } }),
      this.prisma.user.findMany({ select: { id: true, username: true, role: true, studioId: true } }),
      this.prisma.managedPC.findMany({ orderBy: { ip: 'asc' } }),
      this.prisma.systemConfig.findUnique({ where: { key: 'watchdog.latest_build' } }),
      this.prisma.systemConfig.findUnique({ where: { key: 'agent.latest_version' } }),
    ]);
    const latestVersion = String(latestVersionCfg?.value || '').replace(/^"|"$/g, '');

    const userById = new Map(csUsers.map((u) => [u.id, u]));
    const taskList = tasks.map((t) => (t.value as any) || {}).filter((t) => t && t.id);
    const taskStats = new Map<string, { pending: number; lastAt: string | null; lastStatus: string | null }>();
    for (const t of taskList) {
      const st = taskStats.get(t.machineId) || { pending: 0, lastAt: null, lastStatus: null };
      if (t.status === 'pending' || t.status === 'running') st.pending += 1;
      const at = t.finishedAt || t.createdAt || null;
      if (at && (!st.lastAt || at > st.lastAt)) {
        st.lastAt = at;
        st.lastStatus = t.status || null;
      }
      taskStats.set(t.machineId, st);
    }

    const seenLogins = new Set<string>();
    let items: any[] = [];
    for (const row of machineRows) {
      const m = (row.value as any) || {};
      if (!m.machineId) continue;
      if (m.loginUser) seenLogins.add(m.loginUser);
      const st = taskStats.get(m.machineId);
      items.push({
        machineId: m.machineId,
        source: 'machine',
        clientType: m.clientType || 'UNKNOWN',
        hostname: m.hostname || '',
        label: m.hostname || m.machineId,
        windowsUser: m.windowsUser || '',
        loginUser: m.loginUser || '',
        loginRole: m.loginRole || '',
        ips: m.ips || [],
        primaryIp: m.primaryIp || '',
        mac: m.mac || '',
        os: m.os || '',
        appVersion: m.appVersion || '',
        latestVersion,
        updateReason: this.updateReasonOf(m, latestVersion),
        metrics: m.metrics || null,
        metricsAlert: m.metricsAlert || '',
        watchdogBuild: m.watchdogBuild || '',
        remoteReady: !!m.remoteReady,
        remoteAccount: m.remoteAccount || '',
        remotePassword: m.remotePassword || '',
        firstSeenAt: m.firstSeenAt || null,
        lastSeenAt: m.lastSeenAt || null,
        online: this.isOnline(m.lastSeenAt),
        diagnosable: true,
        pendingTasks: st?.pending ?? 0,
        lastTaskAt: st?.lastAt ?? null,
        lastTaskStatus: st?.lastStatus ?? null,
      });
    }

    for (const row of csRows) {
      const userId = row.key.replace('cs.client.version.', '');
      const value: any = row.value || {};
      const user = userById.get(userId);
      if (!user) continue;
      if (seenLogins.has(user.username)) continue;
      const machineId = `user-${userId}`;
      items.push({
        machineId,
        source: 'cs-user',
        clientType: 'CS',
        hostname: '',
        label: `${user.username} 的电脑`,
        windowsUser: '',
        loginUser: user.username,
        loginRole: user.role,
        ips: [],
        primaryIp: '',
        mac: '',
        os: '',
        appVersion: value.version || '',
        watchdogBuild: '',
        remoteReady: false,
        remoteAccount: '',
        remotePassword: '',
        firstSeenAt: null,
        lastSeenAt: value.lastSeen || null,
        online: this.isOnline(value.lastSeen),
        diagnosable: false,
        pendingTasks: 0,
        lastTaskAt: null,
        lastTaskStatus: null,
      });
    }

    for (const pc of managedPcs) {
      // 手工登记的电脑：这个使用人已经有真机器在上报了（上面那一组）就别再列一条 ——
      // 否则同一台电脑既在「真机器」里、又在「没有客户端」那组里出现两次，
      // 看起来还是「很多人没开远程管理」（2026-10-01 老板报的正是这个观感）。
      // 跟旧客服端版本行用的是同一条规则（seenLogins）。
      if (pc.loginAccount && seenLogins.has(pc.loginAccount)) continue;
      items.push({
        machineId: `managedpc-${pc.id}`,
        source: 'managed-pc',
        clientType: 'COMPANION',
        hostname: pc.label || '',
        label: pc.label || pc.loginAccount,
        windowsUser: '',
        loginUser: pc.loginAccount,
        loginRole: 'COMPANION',
        ips: pc.ip ? [pc.ip] : [],
        primaryIp: pc.ip,
        mac: pc.macAddress || '',
        os: '',
        appVersion: '',
        watchdogBuild: '',
        remoteReady: false,
        remoteAccount: '',
        remotePassword: '',
        firstSeenAt: null,
        lastSeenAt: null,
        online: false,
        diagnosable: false,
        pendingTasks: 0,
        lastTaskAt: pc.lastActionAt || null,
        lastTaskStatus: pc.lastAction || null,
      });
    }

    // 历史重复行在列表里再兜底去重：同一 hostname + loginUser 只保留最近上报的一条。
    // 数据库清理是异步的，列表先保证老板看不到一串重复机器。
    const grouped = new Map<string, any>();
    const nonMachine: any[] = [];
    for (const item of items) {
      if (item.source !== 'machine') {
        nonMachine.push(item);
        continue;
      }
      const key = `${item.clientType}|${item.hostname}|${item.loginUser}`;
      const prev = grouped.get(key);
      if (!prev || String(item.lastSeenAt || '') > String(prev.lastSeenAt || '')) grouped.set(key, item);
    }
    items = [...grouped.values(), ...nonMachine];

    items.sort((a, b) => {
      // 真有客户端上报的机器排最前（那些才点得动「一键诊断」），其次是旧版客服端账号行、
      // 最后是手工登记的陪玩电脑。
      // 同一组内按「使用人 / 主机名 / machineId」固定排序，不再按在线状态和 lastSeen 排 ——
      // 否则一次心跳超时整行就跳到最下面，看起来就是「一直上来下去」（2026-10-19）。
      const ra = a.source === 'machine' ? 0 : 1;
      const rb = b.source === 'machine' ? 0 : 1;
      if (ra !== rb) return ra - rb;
      const la = String(a.loginUser || '').localeCompare(String(b.loginUser || ''), 'zh-Hans-CN');
      if (la !== 0) return la;
      const ha = String(a.hostname || a.label || '').localeCompare(String(b.hostname || b.label || ''), 'zh-Hans-CN');
      if (ha !== 0) return ha;
      return String(a.machineId || '').localeCompare(String(b.machineId || ''));
    });

    // 店长只应看到本店电脑；以前这里返回全站台账，而 /companions 只返回本店陪玩，
    // 于是别的店的机器全被标成「不是陪玩账号」（2026-10-19 老板截图）。
    const scopedItems =
      user?.role === 'ADMIN' && user?.studioId
        ? items.filter((i) => {
            if (!i.loginUser) return false;
            return csUsers.some(
              (u) => u.studioId === user.studioId && u.username === i.loginUser,
            );
          })
        : items;

    // 统计只算「真有客户端在上报的机器」（source === 'machine'）：旧的客服端版本记录、
    // 手工登记的电脑都不是真机器，把它们算进总数会让老板以为「很多人没开远程管理」
    // （2026-10-01 老板原话：「你一眼看到的就是『22 台真机器，21 台已开通』，不会再像『很多人没开』」）。
    const realMachines = scopedItems.filter((i) => i.source === 'machine');
    return {
      diagScriptVersion: CLIENT_DIAG_SCRIPT_VERSION,
      watchdogLatestBuild: (() => {
        const raw: any = watchdogCfg?.value;
        const value = typeof raw === 'string' ? raw : raw?.value;
        return String(value ?? '').trim();
      })(),
      total: realMachines.length,
      onlineCount: realMachines.filter((i) => i.online).length,
      remoteReadyCount: realMachines.filter((i) => i.remoteReady).length,
      clientlessCount: scopedItems.length - realMachines.length,
      items: scopedItems,
    };
  }

  private isOnline(lastSeenAt?: string | null): boolean {
    if (!lastSeenAt) return false;
    const t = new Date(lastSeenAt).getTime();
    if (!Number.isFinite(t)) return false;
    return Date.now() - t < MachineService.ONLINE_WINDOW_MS;
  }

  /** 看门狗（SYSTEM 服务）最近有没有来领过任务。 */
  private systemPollerAlive(machine: any): boolean {
    const raw = String(machine?.systemPollAt || '');
    if (!raw) return false;
    const t = new Date(raw).getTime();
    if (!Number.isFinite(t)) return false;
    return Date.now() - t < MachineService.SYSTEM_POLL_WINDOW_MS;
  }

  /** 云端那份看门狗的构建号（发布脚本写进配置；没有就只按「远程管理开没开」判断）。 */
  private async watchdogTargetBuild(): Promise<string> {
    const row = await this.prisma.systemConfig.findUnique({ where: { key: 'watchdog.latest_build' } });
    const raw: any = row?.value;
    const value = typeof raw === 'string' ? raw : raw?.value;
    return String(value ?? '').trim();
  }

  /**
   * 上报即自愈（老板 2026-10-01：「你看看还谁不是全自动的……以后都弄全自动好么？」）。
   *
   * 客户端 / 看门狗一上报，就顺手判断这台机器缺什么：
   *   ① 远程管理没开通（`remoteReady=false`）→ 补一条「开通远程管理」；
   *   ② 看门狗构建号跟云端对不上（含「老看门狗压根不认识构建号」）→ 同一条任务里补上，
   *      脚本会把看门狗换成云端最新那份。
   * 这条任务由看门狗（SYSTEM 服务）执行，所以不需要人点、不需要人在电脑跟前、
   * 也不需要登录账号是管理员。同一条任务 6 小时内只补一次，避免反复派。
   */
  private async autoHeal(record: any): Promise<void> {
    const machineId = String(record?.machineId || '');
    if (!machineId) return;
    // 连类型都不知道的行（手工登记的陪玩电脑之类）别去碰。
    if (String(record.clientType || '').toUpperCase() === 'UNKNOWN') return;
    // 云端点名要换端的机器（老板 2026-10-17：「现在就换」）—— 跟下面两条自愈并列。
    await this.autoSwitchClient(record);
    // 2026-10-18 老板：「开机全部能按照顺序清理、安装、更新到最新版即可」。
    // 给每台机器一次性铺一个开机自愈任务：脚本会停看门狗 → 杀旧客户端 → 清旧目录/快捷方式/自启 →
    // 比较服务端版本 → 静默装最新安装包 → 拉起看门狗和客户端。装完把标记写进 SystemConfig，只铺一次。
    await this.autoBootFix(record);
    const target = await this.watchdogTargetBuild();
    const build = String(record.watchdogBuild || '');
    const needsRemote = !record.remoteReady;
    // 2026-10-18：以前用 `build !== target` 判断，云端配置（watchdog.latest_build）一旦滞后于
    // 客户端实际构建号，就会永远判「待更新」，每 2 小时派一次 enable-remote 白折腾。
    // 现在只在本机确实比云端旧、或本机没报构建号时才补。
    const targetNum = watchdogBuildNumber(target);
    const buildNum = watchdogBuildNumber(build);
    const needsWatchdog = !!target && (!buildNum || buildNum < targetNum);
    if (!needsRemote && !needsWatchdog) return;

    const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.task.' } } });
    const mine = rows
      .map((r) => (r.value as any) || {})
      .filter((t) => t && t.machineId === machineId && t.type === 'enable-remote');
    if (mine.some((t) => t.status === 'pending' || t.status === 'running')) return;
    // 冷却：远程管理这条走「每 6 小时体检一次」；看门狗这条 2 小时一次 —— 它一旦补上去，
    // 看门狗下一分钟就会把新构建号报上来，条件自己就没了，不会一直补。
    const cooldownMs = needsRemote ? 6 * 60 * 60 * 1000 : 2 * 60 * 60 * 1000;
    const last = mine.map((t) => String(t.createdAt || '')).sort().pop() || '';
    if (last && Date.now() - new Date(last).getTime() < cooldownMs) return;

    await this.createTask({
      machineId,
      type: 'enable-remote',
      reason: needsRemote ? '自动自愈：开通远程管理' : '自动自愈：看门狗换成云端最新那份',
      actor: { username: 'system', id: '' },
    });
  }

  /**
   * 开机自愈一次性铺开（老板 2026-10-18：「不论你怎么弄，开机全部能按照顺序清理、安装、
   * 更新到最新版即可」）。
   *
   * 看门狗是开机必起的 SYSTEM 服务，但它只保活/换文件，不会清旧客户端目录，也不会主动重装。
   * 这里给每台上报过的机器补一条 **shell 任务**（看门狗以 SYSTEM 执行）：
   *   ① 把 `boot-reconcile.ps1` 下载到 `C:\ProgramData\chunlv\`；
   *   ② 注册/覆盖 `ChunlvBootReconcile` 计划任务（ONSTART、SYSTEM、开机延迟 40 秒）；
   *   ③ 立刻 `/Run` 一次，让这台机器当天就完成「清理 → 安装 → 更新」。
   * 脚本之后每次开机都会自己跑；服务端用 `client.bootfix.<machineId>` 记录已铺过，不重复派。
   */
  private async autoBootFix(record: any): Promise<void> {
    const machineId = String(record?.machineId || '');
    if (!machineId) return;
    if (String(record.clientType || '').toUpperCase() === 'UNKNOWN') return;
    const markerKey = `client.bootfix2.${machineId}`;
    const marker = await this.prisma.systemConfig.findUnique({ where: { key: markerKey } });
    if (marker) return;
    const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.task.' } } });
    const mine = rows
      .map((r) => (r.value as any) || {})
      .filter(
        (t) =>
          t &&
          t.machineId === machineId &&
          t.type === 'shell' &&
          String(t.reason || '').startsWith('开机自愈'),
      );
    if (mine.some((t) => t.status === 'pending' || t.status === 'running')) return;

    const command = [
      "$p='C:\\ProgramData\\chunlv'",
      'New-Item -ItemType Directory -Force -Path $p | Out-Null',
      "(New-Object System.Net.WebClient).DownloadFile('http://1.117.229.36:3001/uploads/boot-reconcile.ps1',(Join-Path $p 'boot-reconcile.ps1'))",
      "schtasks /Create /TN ChunlvBootReconcile /SC ONSTART /RU SYSTEM /RL HIGHEST /DELAY 0000:40 /F /TR 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\ProgramData\\chunlv\\boot-reconcile.ps1'",
      'schtasks /Run /TN ChunlvBootReconcile',
    ].join('; ');
    const task = await this.createTask({
      machineId,
      type: 'shell',
      command,
      timeoutSec: 180,
      reason: '开机自愈：清理旧客户端并安装最新版',
      actor: { username: 'system', id: '' },
    });
    try {
      await this.prisma.systemConfig.create({
        data: { key: markerKey, value: { at: new Date().toISOString(), taskId: task.id } as any },
      });
    } catch {
      /* 并发上报时可能已被另一条报告写过，忽略 */
    }
  }

  /**
   * 「这台机器应该跑哪种客户端」—— 云端点名（`client.wanted_kind.<machineId>`）。
   * 值可以是 `"cs"` / `"companion"`，也可以是 `{"kind":"cs"}`；没点名返回空串。
   */
  private async wantedClientKind(machineId: string): Promise<string> {
    const row = await this.prisma.systemConfig.findUnique({ where: { key: `client.wanted_kind.${machineId}` } });
    const raw: any = row?.value;
    const value = typeof raw === 'string' ? raw : raw?.kind;
    return String(value ?? '').trim().toLowerCase();
  }

  /**
   * 上报即换端（老板 2026-10-17：「现在就换」）。
   *
   * 起因：孙可馨用**陪玩端程序**登**客服账号** —— 界面是客服的，底层跑的是陪玩端的壳
   * （看门狗按陪玩端守、跑陪玩的进程管控与录制、走陪玩端更新通道），台账也只能按陪玩端记，
   * 于是「机器管理」里认不出她是客服。以前这种事只能人到电脑跟前双击安装包；
   * 现在云端点个名就够：这台机器下次上报时，只要它报的还是另一种端，就自动补一条「换端」任务，
   * 由看门狗以 SYSTEM 权限执行（下载安装包 → /S 静默装 → 退掉旧端 → 搬账号密码）。
   * 点名**不撤**：它就是「这台电脑应该是客服端」的目标状态。换成功后上报的 clientType 已经
   * 等于目标端，这条分支直接返回、什么都不做（每次心跳多一次 findUnique，可忽略）。
   * 留着它是有用的：万一有人又去点旧端的快捷方式（换端脚本已经把快捷方式和旧目录都清了，
   * 但没法保证绝对），下一次心跳就又会自动换回来 —— 声明式的目标状态比「换一次就不管了」稳。
   * 真要摘掉这台机器的点名，删掉 `client.wanted_kind.<machineId>` 这一行即可。
   * 冷却 60 分钟：换端要下 80MB，比诊断慢得多；失败了（比如当时网不好）一小时内再试一次。
   */
  private async autoSwitchClient(record: any): Promise<void> {
    const machineId = String(record?.machineId || '');
    if (!machineId) return;
    const wanted = await this.wantedClientKind(machineId);
    if (!wanted) return;
    // 上报的就是目标端 —— 已经是我们要的样子，什么都不用做。
    if (wanted === String(record?.clientType || '').toLowerCase()) return;
    const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.task.' } } });
    const mine = rows
      .map((r) => (r.value as any) || {})
      .filter((t) => t && t.machineId === machineId && t.type === 'switch-client');
    if (mine.some((t) => t.status === 'pending' || t.status === 'running')) return;
    const last = mine.map((t) => String(t.createdAt || '')).sort().pop() || '';
    if (last && Date.now() - new Date(last).getTime() < 60 * 60 * 1000) return;
    await this.createTask({
      machineId,
      type: 'switch-client',
      clientKind: wanted,
      timeoutSec: MachineService.WATCHDOG_MAX_TASK_SEC,
      reason: `自动换端：换成${wanted === 'companion' ? '陪玩端' : '客服端'}`,
      actor: { username: 'system', id: '' },
    });
  }

  // ── 任务队列 ────────────────────────────────────────────────────────────

  async createTask(input: {
    machineId: string;
    type: 'diag' | 'shell' | 'enable-remote' | 'switch-client';
    command?: string;
    /** 只有 switch-client 用：要换成哪一种客户端（cs / companion）。 */
    clientKind?: string;
    /** 覆盖默认超时（秒）。换端要下载 80MB 安装包，默认 300 秒不够。 */
    timeoutSec?: number;
    reason?: string;
    actor?: { id?: string; username?: string };
  }): Promise<any> {
    const machine = await this.readMachine(input.machineId);
    if (!machine) {
      // 允许对已存在但还没上报过的台账行下发任务没有意义，直接说清楚。
      const err: any = new Error('这台机器还没上报过信息，暂时没法远程诊断');
      err.status = 404;
      throw err;
    }
    if (input.type === 'shell' && !String(input.command || '').trim()) {
      const err: any = new Error('请填写要执行的命令');
      err.status = 400;
      throw err;
    }
    const now = new Date();
    const task = {
      id: randomUUID(),
      machineId: input.machineId,
      machineLabel: machine.hostname || input.machineId,
      clientType: machine.clientType || 'UNKNOWN',
      type: input.type,
      command: input.type === 'shell' ? String(input.command || '').slice(0, 4000) : '',
      clientKind: input.type === 'switch-client' ? String(input.clientKind || '').slice(0, 20) : '',
      timeoutSec: Number(input.timeoutSec) || 0,
      reason: String(input.reason || '').slice(0, 200),
      createdBy: input.actor?.username || '',
      createdById: input.actor?.id || '',
      createdAt: now.toISOString(),
      status: 'pending',
      startedAt: null as string | null,
      finishedAt: null as string | null,
      exitCode: null as number | null,
      reportFile: '',
      reportPreview: '',
      error: '',
    };
    await this.prisma.systemConfig.create({
      data: { key: `client.task.${task.id}`, value: task as any },
    });
    this.logger.warn(`远程任务已排队: ${input.type} → ${task.machineLabel}(${input.machineId}) by ${task.createdBy || '未知'}`);
    void this.pruneTasks();
    return task;
  }

  /**
   * 客户端 / 看门狗来领任务：只领自己名下的 pending，领走即置 running，避免重复执行。
   *
   * 谁有权执行：管理端下发的诊断 / 指令 / 开通远程管理都要管理员权限，而客户端是以
   * **登录用户**身份跑的。2026-10-01 实拍：叶号那台（WIN-20260311RKT）登录的 Windows 账号
   * 不是管理员，脚本第一行就是「是不是管理员: False」，任务白派。所以现在改成
   * **看门狗（SYSTEM 服务）优先**：只要它近 3 分钟来领过任务，客户端就领不到 ——
   * 没人登录、登录的是普通账号，任务照样以系统权限执行。
   */
  async takeTasks(machineId: string, limit = 3, as: 'system' | 'user' = 'user') {
    const wanted = Math.max(1, Math.min(5, Number(limit) || 3));
    const machine = await this.readMachine(machineId);
    if (!machine) return { tasks: [] as any[], serverTime: new Date().toISOString() };
    if (as === 'user' && this.systemPollerAlive(machine)) {
      return { tasks: [] as any[], serverTime: new Date().toISOString(), executedBy: 'system' };
    }
    await this.expireStaleTasks();
    const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.task.' } } });
    const mine = rows
      .map((r) => (r.value as any) || {})
      .filter((t) => t && t.machineId === machineId && t.status === 'pending')
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .slice(0, wanted);

    const out: any[] = [];
    for (const task of mine) {
      const startedAt = new Date().toISOString();
      const next = { ...task, status: 'running', startedAt };
      await this.prisma.systemConfig.update({ where: { key: `client.task.${task.id}` }, data: { value: next as any } });
      out.push(this.buildTaskPayload(next, machine));
    }
    return { tasks: out, serverTime: new Date().toISOString() };
  }

  /** 把任务翻译成客户端能直接执行的东西。 */
  private buildTaskPayload(task: any, machine: any) {
    const base = {
      id: task.id,
      type: task.type,
      reason: task.reason || '',
      createdAt: task.createdAt,
      // 换端要下 80MB 安装包，单靠 shell 那个 300 秒会在慢网上被掐掉，所以允许任务自带超时；
      // 但必须夹在看门狗的上限以内 —— 超过它看门狗会退回 240 秒（不是截断），反而更短。
      timeoutSec: Math.min(
        MachineService.WATCHDOG_MAX_TASK_SEC,
        Number(task.timeoutSec) || (task.type === 'shell' ? 300 : 240),
      ),
    };
    if (task.type === 'switch-client') {
      const kind = String(task.clientKind || 'cs').toLowerCase() === 'companion' ? 'companion' : 'cs';
      // -TaskId / -Token：换端脚本自己把结果 POST 回来。装机包中途会 sc stop + sc delete 看门狗，
      // 看门狗那条「跑完任务再回报」的路会断在半路（任务永远停在「执行中」），所以不能指望它。
      return {
        ...base,
        mode: 'script',
        script: buildSwitchClientScript(),
        args: ['-ServerUrl', '__SERVER__', '-Kind', kind, '-TaskId', task.id, '-Token', ONBOARD_REPORT_TOKEN],
      };
    }
    if (task.type === 'diag') {
      return { ...base, mode: 'script', script: buildClientDiagScript(ONBOARD_REPORT_TOKEN), args: ['-OutFile', '__OUT__', '-ServerUrl', '__SERVER__', '-TaskId', task.id, '-Reason', task.reason || '远程一键诊断'] };
    }
    if (task.type === 'enable-remote') {
      // -ReportedWatchdogBuild：台账里这台机器上报的看门狗构建号。脚本拿它跟磁盘上那份比 ——
      // 老看门狗换文件时只 stage、不重启自己（service.log 里那句 takes effect on next service start），
      // 文件新了、服务还跑着老进程，只有「重启」这一步能让新版本真正生效（老板 2026-10-03）。
      return { ...base, mode: 'script', script: buildEnableRemoteScript(ONBOARD_REPORT_TOKEN), args: ['-ServerUrl', '__SERVER__', '-ClientType', machine?.clientType || '', '-ReportedWatchdogBuild', String(machine?.watchdogBuild || '')] };
    }
    return { ...base, mode: 'command', command: task.command || '' };
  }

  /** 客户端把执行结果交回来。 */
  async finishTask(payload: any) {
    const taskId = String(payload?.taskId || '').trim();
    if (!taskId) return { saved: false, reason: 'missing taskId' };
    const row = await this.prisma.systemConfig.findUnique({ where: { key: `client.task.${taskId}` } });
    if (!row) return { saved: false, reason: '任务不存在' };
    const task: any = (row.value as any) || {};
    const lines = String(payload?.lines || '').slice(0, 400_000);
    const machineId = String(payload?.machineId || task.machineId || '');
    const machine = await this.readMachine(machineId);
    const hostname = (machine?.hostname as string) || (payload?.hostname as string) || machineId || 'unknown';
    let reportFile = '';
    try {
      const dir = path.join(this.resolveDataDir('onboard-reports'), 'diag');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      reportFile = path.join(dir, `${hostname}-${stamp}-task-${task.type}.log`);
      const header = [
        `taskId=${taskId}`,
        `machineId=${machineId}`,
        `hostname=${hostname}`,
        `type=${task.type}`,
        `command=${task.command || ''}`,
        `requestedBy=${task.createdBy || ''}`,
        `requestedAt=${task.createdAt || ''}`,
        `at=${new Date().toISOString()}`,
        `exitCode=${payload?.exitCode ?? ''}`,
        `error=${String(payload?.error || '').slice(0, 500)}`,
        '',
      ].join('\n');
      fs.writeFileSync(reportFile, header + lines + '\n', 'utf8');
    } catch (err: any) {
      this.logger.error(`诊断报告落盘失败: ${err?.message || err}`);
    }
    const status = String(payload?.status || '').toLowerCase() === 'ok' ? 'done' : 'failed';
    const next = {
      ...task,
      status,
      finishedAt: new Date().toISOString(),
      exitCode: typeof payload?.exitCode === 'number' ? payload.exitCode : null,
      reportFile,
      reportPreview: lines.slice(0, 600),
      reportLines: lines ? lines.split('\n').length : 0,
      error: String(payload?.error || '').slice(0, 500),
      tookMs: typeof payload?.tookMs === 'number' ? payload.tookMs : null,
    };
    await this.prisma.systemConfig.update({ where: { key: `client.task.${taskId}` }, data: { value: next as any } });
    this.logger.warn(`远程任务完成: ${task.type} → ${hostname} [${status}] ${next.reportLines || 0} 行`);
    return { saved: true, status, reportFile, lines: next.reportLines || 0 };
  }

  async listTasks(machineId: string, limit = 30) {
    const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.task.' } } });
    return rows
      .map((r) => (r.value as any) || {})
      .filter((t) => t && t.machineId === machineId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, Math.max(1, Math.min(200, limit)));
  }

  /** 读某一趟诊断的报告正文。 */
  async readReport(taskId: string) {
    const row = await this.prisma.systemConfig.findUnique({ where: { key: `client.task.${taskId}` } });
    const task: any = (row?.value as any) || null;
    if (!task) return null;
    let text = '';
    try {
      if (task.reportFile && fs.existsSync(task.reportFile)) text = fs.readFileSync(task.reportFile, 'utf8');
    } catch (err: any) {
      text = `读取报告失败: ${err?.message || err}`;
    }
    return { task, text };
  }

  /** 超时没回来的任务标成失败，别让界面一直显示「执行中」。 */
  async expireStaleTasks(): Promise<void> {
    try {
      const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.task.' } } });
      const now = Date.now();
      for (const r of rows) {
        const t: any = (r.value as any) || {};
        if (!t.id || t.status !== 'running') continue;
        const at = new Date(t.startedAt || t.createdAt).getTime();
        if (!Number.isFinite(at) || now - at < MachineService.TASK_TIMEOUT_MS) continue;
        await this.prisma.systemConfig.update({
          where: { key: r.key },
          data: { value: { ...t, status: 'failed', finishedAt: new Date().toISOString(), error: '客户端超时没有回报（电脑关机 / 断网 / 客户端没在跑）' } as any },
        });
      }
    } catch (err: any) {
      this.logger.warn(`清理超时任务失败: ${err?.message || err}`);
    }
  }

  /** 任务台账只留最近的，避免 SystemConfig 无限长大。 */
  private async pruneTasks(): Promise<void> {
    try {
      const rows = await this.prisma.systemConfig.findMany({ where: { key: { startsWith: 'client.task.' } } });
      if (rows.length <= MachineService.MAX_TASKS) return;
      const sorted = rows
        .map((r) => ({ key: r.key, at: String(((r.value as any) || {}).createdAt || '') }))
        .sort((a: any, b: any) => a.at.localeCompare(b.at));
      const drop = sorted.slice(0, sorted.length - MachineService.MAX_TASKS);
      for (const d of drop) await this.prisma.systemConfig.delete({ where: { key: d.key } });
      this.logger.log(`清理了 ${drop.length} 条旧远程任务`);
    } catch (err: any) {
      this.logger.warn(`清理旧任务失败: ${err?.message || err}`);
    }
  }

  /** 给手工下载用的脚本正文（客户端点「下载诊断脚本」/ 客服自己双击跑）。 */
  getDiagScriptText(): string {
    return buildClientDiagScript(ONBOARD_REPORT_TOKEN);
  }

  getEnableRemoteScriptText(): string {
    return buildEnableRemoteScript(ONBOARD_REPORT_TOKEN);
  }

  /** 数据落盘目录：和 uploads 同级（部署在 repo 根目录），公网下不到。 */
  private resolveDataDir(name: string): string {
    let dir = __dirname;
    for (let depth = 0; depth < 6; depth += 1) {
      if (fs.existsSync(path.join(dir, 'uploads'))) return path.join(dir, name);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return path.join(os.tmpdir(), `chunlv-${name}`);
  }

  /** 诊断脚本正文（给控制器做「下载 .ps1」用）。 */
  get diagPsBody(): string {
    return CLIENT_DIAG_PS;
  }

  get enableRemotePsBody(): string {
    return CLIENT_ENABLE_REMOTE_PS;
  }
}
