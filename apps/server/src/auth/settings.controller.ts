// craftsman-ignore: TS001
import {
  Controller,
  Get,
  Put,
  Delete,
  Body,
  Query,
  Req,
  UseGuards,
  BadRequestException,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationService } from './authorization.service';
import { RolesGuard, Roles } from './roles.guard';
import { UserRole } from '@chunlv/shared';
import type { ApiResponse } from '@chunlv/shared';
import { WsGateway } from '../ws/ws.gateway';
import { normalizeShareTiers } from '../common/percent-split';
import { splitRoles } from '../common/order-split';

import {
  DEFAULT_CONFIGS,
  STUDIO_SCOPED_KEYS,
  OWNER_ONLY_KEYS,
  OWNER_ONLY_PREFIXES,
} from '../common/default-config';
import { assertValidConfigEntries, configDefault } from '../common/config-keys';
import { actorOfStudio, scopeWhere } from '../common/scope';
import {
  resolveConfigsDetailed,
  resetStudioConfigs,
  saveConfigsByRole,
} from '../common/studio-config';

/** 公告栏按页面单独设置；key 与前端页面一一对应。 */
const ANNOUNCEMENT_SLOTS = [
  'companion-home',
  'order-pool',
  'orders',
  'customers',
  'billing',
] as const;
const ANNOUNCEMENT_LEGACY_KEY = 'announcement.text';
const announcementKeyOf = (slot: string) => `announcement.${slot}.text`;

@Controller()
export class SettingsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authzService: AuthorizationService,
    @Inject(forwardRef(() => WsGateway)) private readonly wsGateway: WsGateway,
  ) {}

  /**
   * 公告栏：每个页面单独一份内容。
   * GET 不带 slot → 返回五个页面的全部内容（后台设置用）；
   * GET 带 slot → 返回该页面当前要滚动的文字（页面顶栏用）。
   */
  @Get('announcement')
  @UseGuards(AuthGuard('jwt'))
  async getAnnouncement(
    @Req() req: any,
    @Query('slot') slot?: string,
  ): Promise<ApiResponse<unknown>> {
    if (slot && !(ANNOUNCEMENT_SLOTS as readonly string[]).includes(slot)) {
      throw new BadRequestException('公告位置不正确');
    }
    const studioId = (req?.user?.studioId as string) || null;
    const keys = [
      ...ANNOUNCEMENT_SLOTS.map(announcementKeyOf),
      ANNOUNCEMENT_LEGACY_KEY,
    ];
    const map = new Map<string, string>();
    if (studioId) {
      const rows = await this.prisma.studioConfig.findMany({
        where: { studioId, key: { in: keys } },
        select: { key: true, value: true },
      });
      for (const row of rows) {
        if (typeof row.value === 'string') map.set(row.key, row.value);
      }
    } else {
      const rows = await this.prisma.systemConfig.findMany({
        where: { key: { in: keys } },
      });
      for (const row of rows) {
        if (typeof row.value === 'string') map.set(row.key, row.value);
      }
    }
    // 兼容上一版只有一条公告的老数据：新版页面没单独设置时先沿用老公告。
    const legacy = map.get(ANNOUNCEMENT_LEGACY_KEY) || '';
    if (slot) {
      return {
        code: 200,
        message: 'ok',
        data: { slot, text: map.get(announcementKeyOf(slot)) || legacy },
      };
    }
    const items: Record<string, string> = {};
    for (const s of ANNOUNCEMENT_SLOTS) {
      items[s] = map.get(announcementKeyOf(s)) || legacy;
    }
    return { code: 200, message: 'ok', data: { items } };
  }

  @Put('announcement')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async updateAnnouncement(
    @Body() body: { slot?: string; text?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const slot = String(body?.slot || '').trim();
    if (!(ANNOUNCEMENT_SLOTS as readonly string[]).includes(slot)) {
      throw new BadRequestException('公告位置不正确');
    }
    const text = String(body?.text ?? '').trim().slice(0, 500);
    const key = announcementKeyOf(slot);
    const studioId = (req?.user?.studioId as string) || null;
    if (studioId) {
      await this.prisma.studioConfig.upsert({
        where: { studioId_key: { studioId, key } },
        create: { studioId, key, value: text },
        update: { value: text },
      });
    } else {
      await this.prisma.systemConfig.upsert({
        where: { key },
        create: { key, value: text },
        update: { value: text },
      });
    }
    return { code: 200, message: '公告已保存', data: { slot, text } };
  }

  @Get('settings')
  async getSettings(): Promise<ApiResponse<unknown>> {
    return this.getConfig('games,ranks');
  }

  @Put('settings')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async updateSettings(@Body() body: { games?: string[]; ranks?: string[] }): Promise<ApiResponse<unknown>> {
    await this.updateConfig(body);
    return { code: 200, message: '配置已更新', data: null };
  }

  /**
   * 通用配置 GET — 敏感键（identity.* / jwt.* / secret）只有老板能读。
   *
   * 老板 2026-09-21：以后进来的租赁线下工作室 / 线上俱乐部，数据由他们自己的店长填。
   * 所以这里返回的是「**这家店**的生效值**」**：店长填过的优先，没填就是老板的全局默认。
   * 另外附带 `_meta`，告诉界面哪些键是本店自定义的（好标「本店自定义 / 恢复默认」）。
   */
  @Get('config')
  @UseGuards(AuthGuard('jwt'))
  async getConfig(
    @Query('keys') keysStr?: string,
    @Req() req?: any,
    @Query('studioId') studioIdParam?: string,
  ): Promise<ApiResponse<unknown>> {
    // 密钥 / 凭据类：不只是「不能改」，连值都不该给店长看到（老板 2026-09-21 的安全与稳定口径）
    const SENSITIVE_PREFIXES = ['identity.', 'jwt.', 'secret', 'ai.', 'turn.'];
    const keys = keysStr ? keysStr.split(',').map((k) => k.trim()) : Object.keys(DEFAULT_CONFIGS);
    const isOwner = req?.user?.role === 'OWNER';
    const isAdmin = req?.user?.role === 'ADMIN';
    // 手机号管理只给店长看：老板 / 客服 / 陪玩即使直接调接口也拿不到真实内容。
    const safeKeys = keys.filter(
      (k) =>
        (isOwner || !SENSITIVE_PREFIXES.some((p) => k.startsWith(p))) &&
        (k !== 'traffic.phone_numbers' || isAdmin),
    );
    // 老板可以多传一个 studioId 去看某家店的生效值（用来查看 / 恢复那家店的自定义）
    const studioId = isOwner
      ? studioIdParam || (req?.user?.studioId as string) || null
      : (req?.user?.studioId as string) || null;
    const resolved = await resolveConfigsDetailed(this.prisma, studioId, safeKeys);
    const result: Record<string, any> = {};
    for (const k of keys) {
      result[k] = safeKeys.includes(k) ? resolved.values[k] ?? null : configDefault(k) ?? null;
    }
    result['_meta'] = {
      role: req?.user?.role ?? null,
      studioId,
      /** 店长保存写本店（studio），老板保存写全局（global） */
      scope: studioId ? 'studio' : 'global',
      /** 本店自己填过的键 */
      overridden: resolved.overridden,
      /** 哪些键店长可以自己填 */
      studioScopedKeys: [...STUDIO_SCOPED_KEYS],
      /** 哪些键只有老板能改（密钥 / 一份值绑住全站的开关），店长保存时会被跳过 */
      ownerOnlyKeys: [...OWNER_ONLY_KEYS],
      ownerOnlyPrefixes: [...OWNER_ONLY_PREFIXES],
    };
    return { code: 200, message: 'ok', data: result };
  }

  /** 取出「当前生效值」的读法：老板看全局，店长看本店。 */
  private async effectiveValueGetter(
    req: any,
    keys: string[],
  ): Promise<(key: string) => any> {
    const isOwner = req?.user?.role === 'OWNER';
    const studioId = (req?.user?.studioId as string) || null;
    if (isOwner || !studioId) {
      const records = await this.prisma.systemConfig.findMany({ where: { key: { in: keys } } });
      const map = new Map<string, any>(records.map((r) => [r.key, r.value]));
      return (key: string) => (map.has(key) ? map.get(key) : DEFAULT_CONFIGS[key]);
    }
    const resolved = await resolveConfigsDetailed(this.prisma, studioId, keys);
    return (key: string) => resolved.values[key];
  }

  /**
   * 通用配置 PUT。写到哪里看身份：
   * - **老板（OWNER）** → 写全局默认（SystemConfig），影响所有店；
   * - **店长（ADMIN 且带 studioId）** → 只写本店覆盖（StudioConfig），只影响自己店；
   *   身上没有的全局项（杀黑名单开关、AI 密钥、前端版本等）不会被改，
   *   但也不会报错拒绝整次保存，而是原样返回在 `data.skipped` 里让界面提示。
   *
   * 为什么不直接报 400：设置页一次保存会带上好几个键，
   * 一个全局键就把整页店长能改的都卡死，店长就什么都改不了。
   */
  @Put('config')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async updateConfig(
    @Body() body: Record<string, any>,
    @Req() req?: any,
  ): Promise<ApiResponse<unknown>> {
    // 综合评分（老板 2026-10-04）：每一项「取达到的最高一档」的分，不叠加；
    // 四项满分之和不能超过 100 —— 超了直接拦下来并给出算式（前端也会实时提醒）。
    // 以前那套「权重占比」（excellence.*_weight）已经整条去掉：分数直接由档位分决定，不再乘比例。
    const scoreTierKeys = [
      'excellence.revenue_tiers',
      'excellence.renew_tiers',
      'excellence.repurchase_tiers',
      'excellence.first_success_tiers',
    ];
    if (scoreTierKeys.some((k) => body[k] !== undefined)) {
      const getTiers = await this.effectiveValueGetter(req, scoreTierKeys);
      const maxOfTiers = (v: any): number => {
        if (!Array.isArray(v) || v.length === 0) return 0;
        return v.reduce((m: number, t: any) => Math.max(m, Number(t?.score) || 0), 0);
      };
      const maxes = scoreTierKeys.map((k) => maxOfTiers(body[k] !== undefined ? body[k] : getTiers(k)));
      const total = maxes.reduce((sum, n) => sum + n, 0);
      if (total > 100) {
        const [rev, renew, rep, first] = maxes;
        throw new BadRequestException(
          `四项评分满分加起来不能超过 100 分（当前 ${total} 分）：最近 30 天业绩 ${rev} + 续单率 ${renew} + 复购率 ${rep} + 首单成功率 ${first}`,
        );
      }
    }

    // 分成阶梯的「工作室 / 陪玩」是一对，必须刚好 100%（老板 2026-09-21 要求「避免超过百分百」）：
    // 陪玩那一栏才真正参与算钱，工作室 = 剩余份额，这里统一归一化，
    // 这样任何客户端（网页、陪玩端、脚本）都写不进「60 / 60 = 120%」这种配置。
    if (body['revenue.share_tiers'] !== undefined) {
      if (!Array.isArray(body['revenue.share_tiers'])) {
        throw new BadRequestException('分成阶梯格式不正确');
      }
      // 工作室那一栏 = 100 − 陪玩 − 客服 − 店长（店长 / 客服拿的也是工作室那份）。
      // 把店长 / 客服的现取值（本次提交里带了就用提交的）一并减掉，
      // 这样存进库的 studio 就是「工作室真正到手」，页面显示与对账口径不会打架。
      const getRolePct = await this.effectiveValueGetter(req, [
        'commission.cs_offline_rate_percent',
        'commission.admin_offline_rate_percent',
      ]);
      const rolePct = (key: string) =>
        Number(body[key] !== undefined ? body[key] : getRolePct(key) ?? 0);
      const deduct = rolePct('commission.cs_offline_rate_percent') + rolePct('commission.admin_offline_rate_percent');
      body['revenue.share_tiers'] = normalizeShareTiers(body['revenue.share_tiers'], deduct);
    }

    // 四个人的分成加起来不能超过 100%（老板 2026-09-21）：工作室拿剩下的，剩不下就是配错了。
    // 线下按**陪玩最高档**校验（最不利的一档），线上按俱乐部固定比例校验。
    const rolePercentKeys = [
      'commission.cs_offline_rate_percent',
      'commission.admin_offline_rate_percent',
      'commission.admin_online_rate_percent',
    ];
    if (rolePercentKeys.some((k) => body[k] !== undefined)) {
      const keys = [...rolePercentKeys, 'revenue.share_tiers', 'revenue.club_companion_share'];
      const get1 = await this.effectiveValueGetter(req, keys);
      const pick = (k: string) => (body[k] !== undefined ? body[k] : get1(k));
      const tiers = (body['revenue.share_tiers'] as any[]) ?? (get1('revenue.share_tiers') as any[]) ?? DEFAULT_CONFIGS['revenue.share_tiers'];
      const maxCompanion = Math.max(0, ...tiers.map((t) => Number(t?.companion) || 0));
      splitRoles({
        companion: maxCompanion,
        cs: pick('commission.cs_offline_rate_percent') ?? DEFAULT_CONFIGS['commission.cs_offline_rate_percent'],
        admin: pick('commission.admin_offline_rate_percent') ?? 0,
      });
      splitRoles({
        companion: Number(pick('revenue.club_companion_share') ?? 80),
        admin: pick('commission.admin_online_rate_percent') ?? 0,
      });
    }

    // 保存前的类型化校验（唯一 schema 入口 `common/config-keys.ts`）：
    // 非法值整次不落库，错误消息里点出所有出问题的键名（`BadRequestException`）。
    // 放在业务校验 / 归一化之后，校验的就是**真正要写进库的**那份值
    // （例如分成阶梯已经被 normalizeShareTiers 归一化过）；
    // 未知动态键（服务端自己写的 `counter.global_code` 之类）沿用老行为放行。
    assertValidConfigEntries(body);

    // 写到哪里看身份（老板拍板：店跟店相互独立，默认全部归分店）：
    // - 老板 → 全局默认（SystemConfig），所有店跟着变；
    // - 店长 → 本店覆盖（StudioConfig），只影响自己店；
    //   混进来的「老板专属键」（AI 密钥、客户端版本、单据编号…）不报错也不静默，
    //   跳过并列在 `data.skipped` 里，界面照着提示「这些要找老板改」。
    const result = await saveConfigsByRole(this.prisma, req?.user ?? {}, body);
    // 「本店黑名单是否生效」开关（或「按人特批」表）一改就当场重推名单
    // （老板 2026-09-24 已经把全站总开关 `blacklist.auto_kill` 整条去掉，只剩本店开关这一道闸；
    //  2026-10-02 又在它之外加了「按人特批」，同样是改完就推）。
    // 只看**真的写进去**的键（`result.saved`）：店长一次保存里混进老板专属键时，
    // 那个键并没有改动，也就没什么要重推的（以前用 skipped.length===0 判断，会漏掉这种情况）。
    const killSwitched = result.saved.some(
      (key) => key === 'blacklist.enabled' || key === 'blacklist.companion_overrides',
    );
    if (killSwitched) {
      // 老板改的是全站默认值 → 各店都可能跟着变，全部重推；店长只影响自己店 → 只推本店，不打扰别家。
      const isOwner = req?.user?.role === 'OWNER';
      await this.pushBlacklistAfterToggle(
        isOwner ? undefined : (req?.user?.studioId as string) || undefined,
      );
    }
    return {
      code: 200,
      message:
        result.skipped.length > 0
          ? `本店设置已保存 ${result.saved.length} 项，${result.skipped.length} 项只有老板能改，未改动`
          : 'ok',
      data: result,
    };
  }

  /**
   * 「恢复用老板的默认」：删掉本店自己填的覆盖。
   *
   * `keys` 不传 = 本店全部恢复默认。
   * 老板想替某家店恢复时，可以多传一个 `studioId`。
   */
  @Delete('config/studio-overrides')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async resetStudioOverrides(
    @Req() req: any,
    @Query('keys') keysStr?: string,
    @Query('studioId') studioIdParam?: string,
  ): Promise<ApiResponse<unknown>> {
    const isOwner = req?.user?.role === 'OWNER';
    const studioId = isOwner
      ? studioIdParam || (req?.user?.studioId as string) || ''
      : (req?.user?.studioId as string) || '';
    if (!studioId) throw new BadRequestException('没有可用的工作室，无法恢复默认');
    const keys = keysStr
      ? keysStr.split(',').map((k) => k.trim()).filter(Boolean)
      : [];
    const removed = await resetStudioConfigs(this.prisma, studioId, keys);
    // 「恢复默认」也可能把杀进程开关恢复回默认值（本店开关默认是「不生效」）：
    // 同样要当场重推一次名单，否则本店陪玩手里还是旧名单，得等下一次状态变化才纠正。
    if (removed > 0 && (!keys.length || keys.includes('blacklist.enabled'))) {
      await this.pushBlacklistAfterToggle(studioId);
    }
    return { code: 200, message: `已恢复用老板默认（${removed} 项）`, data: { removed } };
  }

  /**
   * 本店「黑名单是否生效」开关一改，立刻把新名单推给陪玩端。
   *
   * 客户端只在收到推送时才会更新本地的杀进程名单：不推的话，
   * 「关掉开关」要等下一次状态变化才生效，紧急止血会慢半拍，
   * 正在玩游戏的人会多挨几分钟。
   *
   * `studioId` 只推这一家店（店长拨本店开关时用）；不传 = 推所有店
   * （老板拨全站默认值时用：那是各店没自己拨过时的默认值）。
   */
  private async pushBlacklistAfterToggle(studioId?: string): Promise<void> {
    try {
      // 先让缓存失效，保证推出去的名单已经按新开关算过。
      this.wsGateway.invalidateBlacklistSwitchCache();
      const companions = await this.prisma.companion.findMany({
        // 统一作用域：传了店只看那家店；老板（不传店）保持老写法 `undefined` = 不加过滤推所有店
        where: studioId ? scopeWhere(actorOfStudio(studioId)) : undefined,
        select: { id: true, studioId: true },
      });
      for (const c of companions) {
        if (!c.studioId) continue;
        await this.wsGateway.pushCurrentBlacklist(c.id, c.studioId, false);
      }
    } catch {
      /* 推送失败不影响配置保存：下次状态切换会重新推。 */
    }
  }

  // ── Tenant Authorization ──

  @Get('tenant/authorizations')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN)
  async getAuthorizations(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.authzService.getAuthorizations(req.user.studioId);
    return { code: 200, message: 'ok', data };
  }

  @Put('tenant/authorizations')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN)
  async updateAuthorization(@Req() req: any, @Body() dto: { csUserId: string } & any): Promise<ApiResponse<unknown>> {
    const data = await this.authzService.updateAuthorization(req.user.studioId, dto.csUserId, dto);
    return { code: 200, message: 'ok', data };
  }
}
