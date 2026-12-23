// craftsman-ignore: TS001
import {
  Controller,
  Get,
  Put,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Req,
  Query,
  Res,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '@nestjs/passport';
import { RolesGuard, Roles } from '../auth/roles.guard';
import { CompanionsService } from './companions.service';
import { RestingMonitorService } from './resting-monitor.service';
import { PrismaService } from '../prisma/prisma.service';
import { WsGateway } from '../ws/ws.gateway';
import { logger } from '../common/logger';
import { switchCompanionStatus } from '../common/companion-status-switch';
import { ChatService } from '../chat/chat.service';
import { ExcellenceService } from './excellence.service';
import { CustomerProfitService } from './customer-profit.service';
import { RecruitmentService } from './recruitment.service';
import { VoiceTtsService } from './voice-tts.service';
import { UserRole } from '@chunlv/shared';
import type { ApiResponse } from '@chunlv/shared';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync, mkdirSync } from 'fs';

@Controller()
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class CompanionsController {
  constructor(
    private readonly companionsService: CompanionsService,
    private readonly wsGateway: WsGateway,
    private readonly prisma: PrismaService,
    private readonly restingMonitor: RestingMonitorService,
    private readonly chatService: ChatService,
    private readonly excellence: ExcellenceService,
    private readonly customerProfit: CustomerProfitService,
    private readonly recruitment: RecruitmentService,
    private readonly voiceTts: VoiceTtsService,
  ) {}

  // 老板(OWNER)可能没有 studioId，回退到第一个工作室，保证微信等数据能正确归属
  private async sid(req: any): Promise<string> {
    if (req.user.studioId) return req.user.studioId;
    const studio = await this.prisma.studio.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } });
    return studio?.id || '';
  }

  @Get('companions')
  async findAll(
    @Req() req: any,
    @Query('includeBridged') includeBridged?: string,
    @Query('includeResigned') includeResigned?: string,
    @Query('includeOnline') includeOnline?: string,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.findAll(
      req.user,
      includeBridged === 'true',
      includeResigned === 'true',
      includeOnline === 'true',
    );
    return { code: 200, message: 'ok', data };
  }

  @Get('personnel')
  async listPersonnel(
    @Req() req: any,
    @Query('includeBridged') includeBridged?: string,
    @Query('includeResigned') includeResigned?: string,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.listPersonnel(
      req.user,
      includeBridged === 'true',
      includeResigned === 'true',
    );
    return { code: 200, message: 'ok', data };
  }

  @Get('companions/ranking')
  async getRanking(@Req() req: any, @Query('type') type?: string): Promise<ApiResponse<unknown>> {
    // 全站老板（OWNER）没挂工作室 → 看全站排行榜；其他人只看本店 + 桥接店（老板 2026-10-04）。
    const data = await this.companionsService.getRanking(
      req.user.studioId ?? null,
      type || 'revenue',
      req.user.role === 'OWNER',
    );
    return { code: 200, message: 'ok', data };
  }

  // 实时看板：谁跟谁在接单中 / 谁娱乐 / 谁空闲 + 在打什么游戏、打了多久（老板 2026-10-03）。
  // 2026-10-04 起也开放给陪玩端（老板：「也给他们加上，方便提前预约快打完的人 / 邀请桥接工作室的陪玩」）：
  // 陪玩只看到本店 + 桥接工作室的人，且只有自己那一格显示业绩，别人只给订单信息。
  @Get('companions/live-board')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS, UserRole.COMPANION)
  async liveBoard(@Req() req: any, @Query('days') days?: string, @Query('scope') scope?: string): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.liveBoard(req.user, Number(days) || 1, scope);
    return { code: 200, message: 'ok', data };
  }

  // Chat: get pending messages (DB-backed, survives restarts)
  @Get('companions/chat-pending')
  async chatPending(@Req() req: any, @Query('orderId') orderId?: string): Promise<ApiResponse<unknown>> {
    const studioId = req.user?.studioId;
    if (!studioId) return { code: 200, message: 'ok', data: { hasNew: false, messages: [] } };

    // Check for recent messages (last 30 seconds) as "new" indicator
    const since = new Date(Date.now() - 30000);
    const recentMsgs = await this.chatService.getRecentMessages(studioId, since);

    const otherMsgs = recentMsgs.filter((m) => m.senderId !== req.user.id);
    const hasNew = otherMsgs.length > 0;

    // Use the most recent other message's orderId if none specified
    const effectiveOrderId = orderId || otherMsgs[0]?.orderId || '';

    // Look up companion name from the most recent other sender
    let otherName: string | undefined;
    if (otherMsgs[0]) {
      try {
        const sender = await this.prisma.user.findUnique({
          where: { id: otherMsgs[0].senderId },
          select: { username: true, displayName: true },
        });
        otherName = sender?.displayName || sender?.username || undefined;
      } catch {
        /* ignore */
      }
    }

    // Get messages — prefer by orderId, but fall back to recent messages
    let messages: { text: string; from: string; time: string; senderId?: string; senderRole?: string }[] = [];
    if (effectiveOrderId) {
      const dbMsgs = await this.chatService.getMessages(studioId, effectiveOrderId);
      messages = dbMsgs.map((m) => ({
        text: m.text,
        from: m.senderId === req.user.id ? 'me' : 'them',
        time: m.createdAt.toISOString(),
        senderId: m.senderId,
        senderRole: m.senderRole,
      }));
    } else if (hasNew) {
      // No orderId available (chat messages from ChatModal) — use recent messages directly
      messages = recentMsgs.map((m) => ({
        text: m.text,
        from: m.senderId === req.user.id ? 'me' : 'them',
        time: m.createdAt.toISOString(),
        senderId: m.senderId,
        senderRole: m.senderRole,
      }));
    }

    // Find the most recent message not from this user for notification info
    const lastOther = otherMsgs[0];

    return {
      code: 200,
      message: 'ok',
      data: {
        hasNew,
        companionName: otherName,
        companionId: lastOther?.senderId,
        orderId: effectiveOrderId || undefined,
        avatar: null,
        messages,
      },
    };
  }

  @Get('companions/chat-history/:companionId')
  async chatHistory(@Req() req: any, @Param('companionId') companionId: string) {
    const user = req.user;
    if (!user?.studioId) {
      throw new UnauthorizedException('未登录');
    }
    const messages = await this.chatService.getMessagesByCompanion(user.studioId, companionId, user.id, 200);
    return { data: { companionId, messages } };
  }

  /** 陪玩端偏好：接单中 / 娱乐中是否也接收新单弹窗（老板 2026-10-01：娱乐中默认开） */
  @Post('companions/me/voice-report')
  @Roles(UserRole.COMPANION)
  async reportVoice(
    @Req() req: any,
    @Body() body: { ok?: boolean; event?: string; error?: string; preset?: string; text?: string; sessionId?: string },
  ): Promise<ApiResponse<unknown>> {
    const companionId = req.user?.companionId;
    if (companionId) {
      const value = {
        at: new Date().toISOString(),
        ok: body?.ok === true,
        event: String(body?.event || ''),
        error: String(body?.error || '').slice(0, 300),
        preset: String(body?.preset || ''),
        text: String(body?.text || '').slice(0, 120),
        sessionId: String(body?.sessionId || ''),
        appVersion: String(req.headers?.['x-client-version'] || ''),
      };
      await this.prisma.systemConfig.upsert({
        where: { key: `companion.voice_report.${companionId}` },
        create: { key: `companion.voice_report.${companionId}`, value: value as any },
        update: { value: value as any },
      }).catch(() => {});
    }
    return { code: 200, message: 'ok', data: null };
  }

  @Get('companions/me/voice-reminder')
  @Roles(UserRole.COMPANION)
  async getVoiceReminder(
    @Query('text') text: string,
    @Query('preset') preset: string,
    @Res() res: any,
  ): Promise<void> {
    const audio = await this.voiceTts.synthesize(String(text || ''), String(preset || 'female_tianmei'));
    if (!audio) {
      res.status(503).json({ code: 503, message: '语音生成失败', data: null });
      return;
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(audio);
  }

  @Get('companions/me/notify-prefs')
  @Roles(UserRole.COMPANION)
  async getNotifyPrefs(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getNotifyPrefs(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/me/notify-prefs')
  @Roles(UserRole.COMPANION)
  async setNotifyPrefs(
    @Req() req: any,
    @Body() body: { notifyWhileBusy?: boolean; notifyWhileEntertainment?: boolean },
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.setNotifyPrefs(req.user.companionId, body || {});
    return { code: 200, message: 'ok', data };
  }

  @Get('companions/me/today-sessions')
  @Roles(UserRole.COMPANION)
  async getTodaySessions(@Req() req: any, @Query('day') day?: string): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getTodaySessions(req.user.companionId, day);
    return { code: 200, message: 'ok', data };
  }

  /**
   * 业绩取数：默认当前营业日；传 day=YYYY-MM-DD 取那一天（补报）；
   * 传 unreported=1 取最近 14 天所有还没报过账的场次。
   */
  @Get('companions/me/reportable-sessions')
  @Roles(UserRole.COMPANION)
  async getReportableSessions(
    @Req() req: any,
    @Query('day') day?: string,
    @Query('unreported') unreported?: string,
  ): Promise<ApiResponse<unknown>> {
    const data =
      unreported === '1'
        ? await this.companionsService.getUnreportedSessions(req.user.companionId)
        : await this.companionsService.getTodaySessions(req.user.companionId, day);
    return { code: 200, message: 'ok', data };
  }

  @Get('companions/me/dormant-customers')
  @Roles(UserRole.COMPANION)
  async getDormantCustomers(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getDormantCustomers(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  @Get('companions/me/workbench')
  @Roles(UserRole.COMPANION)
  async getWorkbench(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getWorkbench(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  @Get('companions/me/excellence')
  @Roles(UserRole.COMPANION)
  async getMyExcellence(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.excellence.computeOne(req.user.companionId);
    // 今日加减分（老板 2026-10-04）：跟「昨天定点那一刻」比，让陪玩心知肚明自己为什么加/扣。
    const scoreDelta = await this.excellence
      .getScoreDelta(req.user.companionId, data)
      .catch(() => null);
    return { code: 200, message: 'ok', data: { ...(data as any), scoreDelta } };
  }

  @Get('companions/me/customer-profit')
  @Roles(UserRole.COMPANION)
  async getMyCustomerProfit(@Req() req: any): Promise<ApiResponse<unknown>> {
    try {
      const companionId = req.user?.companionId
        || (await this.prisma.companion.findUnique({ where: { userId: req.user.id }, select: { id: true } }))?.id;
      const data = companionId ? await this.customerProfit.computeOne(companionId) : null;
      // 被增员人不能知道增员人拿提成，也不能从比例反推；这两个字段只在管理端返回。
      if (data) {
        delete (data as any).referralBonusPct;
        delete (data as any).studioShareRate;
      }
      return { code: 200, message: 'ok', data };
    } catch (e: any) {
      logger.error('Customer profit compute failed', {
        companionId: req.user?.companionId,
        error: e?.message,
        stack: e?.stack,
      });
      throw e;
    }
  }

  @Get('companions/recruitments')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async listRecruitments(@Req() req: any): Promise<ApiResponse<unknown>> {
    const studioId = await this.sid(req);
    return { code: 200, message: 'ok', data: await this.recruitment.list(studioId) };
  }

  @Post('companions/recruitments')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async createRecruitment(@Req() req: any, @Body() body: any): Promise<ApiResponse<unknown>> {
    const studioId = await this.sid(req);
    return { code: 201, message: '增员关系已保存', data: await this.recruitment.create(studioId, req.user?.id, body) };
  }

  @Delete('companions/recruitments/:id')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async deleteRecruitment(@Req() req: any, @Param('id') id: string): Promise<ApiResponse<unknown>> {
    const studioId = await this.sid(req);
    return { code: 200, message: '已删除增员关系', data: await this.recruitment.remove(studioId, id) };
  }

  @Patch('companions/recruitments/:id')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async updateRecruitment(@Req() req: any, @Param('id') id: string, @Body() body: any): Promise<ApiResponse<unknown>> {
    const studioId = await this.sid(req);
    return { code: 200, message: '已修改提成比例', data: await this.recruitment.updateBonus(studioId, id, body?.bonusPct) };
  }

  @Get('companions/me/referral-bonus')
  @Roles(UserRole.COMPANION)
  async myReferralBonus(@Req() req: any, @Query('month') month?: string): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.recruitment.bonusForCompanion(req.user.companionId, month) };
  }

  @Get('companions/referral-bonus-overview')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async referralBonusOverview(@Req() req: any, @Query('month') month?: string): Promise<ApiResponse<unknown>> {
    const studioId = await this.sid(req);
    return { code: 200, message: 'ok', data: await this.recruitment.overview(studioId, month) };
  }

  @Get('companions/customer-profit-ranking')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async getCustomerProfitRanking(@Req() req: any): Promise<ApiResponse<unknown>> {
    const studioId = await this.sid(req);
    const companions = await this.prisma.companion.findMany({
      where: { isResigned: false, studioId },
      select: { id: true, user: { select: { username: true, displayName: true } } },
    });
    const result = await this.customerProfit.computeForCompanions(companions.map((c) => c.id));
    const rows = companions.map((c) => ({
      ...(result.get(c.id) || {
        qualifiedCount: 0, averageScore: 0, baseScore: 0, totalProfitYuan: 0,
        totalBaselineYuan: 0, orders: 0, profitPerOrderYuan: 0,
        approvedRevenueYuan: 0, customerCount: 0, perCustomerProfitYuan: 0,
        systemHours: 0, reportedHours: 0, durationGapHours: 0, timeDeduction: 0,
        battleBonus: 0, compositeScore: 0, tier: 'LOW', customers: [],
      }),
      companionId: c.id,
      name: c.user?.displayName || c.user?.username || '',
    })).sort((a, b) =>
      b.baseScore - a.baseScore
      || a.customerCount - b.customerCount
      || b.approvedRevenueYuan - a.approvedRevenueYuan
      || b.totalProfitYuan - a.totalProfitYuan,
    );
    return { code: 200, message: 'ok', data: rows };
  }

  @Get('companions/me/wallet')
  @Roles(UserRole.COMPANION)
  async getWallet(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getWallet(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  @Get('companions/me/payout-qr')
  @Roles(UserRole.COMPANION)
  async getMyPayoutQr(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getMyPayoutQr(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/me/payout-qr')
  @Roles(UserRole.COMPANION)
  async setMyPayoutQr(
    @Req() req: any,
    @Body() body: { url?: string },
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.setMyPayoutQr(req.user.companionId, body?.url);
    return { code: 200, message: '业绩微信码已保存', data };
  }

  @Post('companions/me/withdraw')
  @Roles(UserRole.COMPANION)
  async requestWithdraw(@Req() req: any, @Body() dto: { amount: number; note?: string }): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.requestWithdraw(req.user.companionId, dto.amount, dto.note);
    // 管理端要实时知道有人申请支取（老板 2026-10-04：交互双方都要有提示）
    this.wsGateway.notifyManagers(req.user.studioId, {
      title: '待审批：陪玩支取申请',
      desc: `有陪玩申请支取 ¥${dto.amount}，去「财务 → 支取审批」处理`,
      icon: '💰',
      kind: 'finance',
      hrefKey: 'billing',
      dedupeKey: `withdraw-${req.user.companionId}`,
      dedupeMs: 30 * 1000,
    });
    return { code: 201, message: '支取申请已提交', data };
  }

  // TASK-08: No-customer proof upload
  @Post('companions/me/proof-no-customer')
  @Roles(UserRole.COMPANION)
  async requestProofNoCustomer(@Req() req: any, @Body() dto: { note: string }): Promise<ApiResponse<unknown>> {
    await this.companionsService.requestProofNoCustomer(req.user.companionId, dto.note);
    return { code: 201, message: '解锁申请已提交，请等待管理员审核', data: null };
  }

  // ── Attendance ──

  @Get('companions/attendance')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async getAttendance(
    @Query('companionId') companionId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    // 考勤管理页发的是 startDate / endDate，这里一并收下，免得筛选静默失效。
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getAttendance({
      companionId,
      dateFrom: dateFrom ?? startDate,
      dateTo: dateTo ?? endDate,
    });
    return { code: 200, message: 'ok', data };
  }

  /** 客服 / 店长考勤明细（老板 2026-10-04）。店长只看本店，老板看全部。 */
  @Get('companions/staff-attendance')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async getStaffAttendance(
    @Req() req: any,
    @Query('userId') userId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ): Promise<ApiResponse<unknown>> {
    const isOwner = req.user?.role === UserRole.OWNER;
    const data = await this.companionsService.getStaffAttendance({
      studioId: isOwner ? null : (req.user?.studioId as string) || null,
      userId,
      dateFrom: dateFrom ?? startDate,
      dateTo: dateTo ?? endDate,
    });
    return { code: 200, message: 'ok', data };
  }

  /** 今日考勤汇总（运营看板用）：谁迟到、谁早退、谁没打卡。老板看全站，店长/客服看本店。 */
  @Get('companions/attendance-today')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async getAttendanceToday(@Req() req: any): Promise<ApiResponse<unknown>> {
    const isOwner = req.user?.role === UserRole.OWNER;
    const data = await this.companionsService.getAttendanceToday(
      isOwner ? null : (req.user?.studioId as string) || null,
    );
    return { code: 200, message: 'ok', data };
  }

  /** 我（陪玩）今天的考勤 —— 陪玩端首页那个小徽章。 */
  @Get('companions/me/attendance-today')
  @Roles(UserRole.COMPANION)
  async getMyAttendanceToday(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getMyAttendanceToday(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  // ── Work WeChat Management (MUST be before :id routes) ──

  @Get('companions/all-work-wechats')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async listAllWorkWechats(): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.companionsService.listAllWorkWechats() };
  }

  @Get('companions/work-wechats')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS, UserRole.COMPANION)
  async listWorkWechats(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.listWorkWechats(await this.sid(req), req.user);
    return { code: 200, message: 'ok', data };
  }

  @Post('companions/work-wechats')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async addWorkWechat(@Req() req: any, @Body() dto: { wechatId: string; type?: string }): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.addWorkWechat(await this.sid(req), dto.wechatId, dto.type);
    return { code: 201, message: 'ok', data };
  }

  @Put('companions/work-wechats/:id/nickname')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async updateWorkWechatNickname(
    @Param('id') id: string,
    @Body() dto: { nickname?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.updateWorkWechatNickname(id, dto?.nickname || '', req.user);
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/work-wechats/:id/bind')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async bindWechat(@Param('id') id: string, @Body() dto: { companionId: string }): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.bindWechat(id, dto.companionId);
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/work-wechats/:id/unbind')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async unbindWechat(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.unbindWechat(id);
    return { code: 200, message: 'ok', data };
  }

  // 老板 2026-10-05：「客服更换工作微信需要店长同意吧？」——客服**不能**自己换号 / 自己绑到
  // 名下，只有店长（ADMIN）/ 老板（OWNER）能绑。客服在界面上保留查看，按钮已隐藏。
  @Put('companions/work-wechats/:id/bind-cs')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async bindCsUser(@Param('id') id: string, @Body() dto: { csUserId: string }, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.bindCsUser(id, dto.csUserId, req.user);
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/work-wechats/:id/unbind-cs')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async unbindCsUser(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.unbindCsUser(id);
    return { code: 200, message: 'ok', data };
  }

  @Delete('companions/work-wechats/:id')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async deleteWorkWechat(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    await this.companionsService.deleteWorkWechat(id, req.user);
    return { code: 200, message: '已删除', data: null };
  }

  // ── 陪玩自己提交工作微信 + 管理端审核（老板 2026-10-02）──
  //
  // 老板原话：「让陪玩自己填写自己的微信号，但是需要管理端审核，
  //   以后想换可以换，但是管理端审核过了以后才显示新的。」
  // 陪玩提交只是申请；真正生效的仍是管理端审核通过后写进 WorkWechat 的那一条。

  /** 陪玩看自己的工作微信（生效的 + 审核中的） */
  @Get('companions/me/work-wechat')
  @Roles(UserRole.COMPANION)
  async getMyWorkWechat(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getMyWorkWechat(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  /** 陪玩提交 / 修改自己的工作微信（进待审核，不直接生效） */
  @Post('companions/me/work-wechat')
  @Roles(UserRole.COMPANION)
  async submitMyWorkWechat(
    @Req() req: any,
    @Body() dto: { wechatId?: string },
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.submitMyWorkWechat(req.user.companionId, dto?.wechatId);
    try {
      const studioId = await this.sid(req);
      const reviewers = await this.prisma.user.findMany({
        where: {
          isAuthorized: true,
          role: { in: [UserRole.OWNER, UserRole.ADMIN, UserRole.CS] },
          OR: [{ studioId }, { role: UserRole.OWNER, studioId: null }],
        },
        select: { id: true },
      });
      for (const reviewer of reviewers) {
        this.wsGateway.notifyUser(reviewer.id, 'work-wechat:request', {
          companionId: req.user.companionId,
          wechatId: data.wechatId,
        });
      }
    } catch (e) {
      // 通知失败不影响提交本身
      logger.warn?.('notify work-wechat:request failed', e as any);
    }
    return { code: 200, message: '已提交，等管理端审核', data };
  }

  /**
   * 管理端：待审核的陪玩工作微信号数量。
   *
   * 左侧栏「陪玩工作微信」用它挂服务端角标 —— 不能只靠 socket 那一下：
   * 客户端重连 / 刷新 / 当时没在线都会漏掉实时消息，页面自己的 30 秒轮询又会
   * 让店长以为「没提示」，等看到时往往已经审完了（2026-10-17 hanlei2 的徐瑜申请）。
   */
  @Get('companions/work-wechat-requests/pending-count')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async pendingWorkWechatCount(@Req() req: any): Promise<ApiResponse<unknown>> {
    // 老板看全站；店长 / 客服只看本店。老板账号 studioId 可能为空，
    // 不能走 sid()（它会退化成「第一个工作室」，等于只算一家店）。
    const allStudios = req.user?.role === UserRole.OWNER;
    const count = await this.companionsService.countPendingWorkWechatRequests(
      allStudios ? '' : await this.sid(req),
    );
    return { code: 200, message: 'ok', data: { count } };
  }

  /** 管理端：陪玩提交的微信号申请列表 */
  @Get('companions/work-wechat-requests')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async listWorkWechatRequests(
    @Req() req: any,
    @Query('status') status?: string,
  ): Promise<ApiResponse<unknown>> {
    // 全站老板（OWNER，账号上没挂 studioId）看**所有**工作室的提交；店长 / 客服看自己店
    const allStudios = req.user?.role === UserRole.OWNER;
    const data = await this.companionsService.listWorkWechatRequests(await this.sid(req), status, {
      allStudios,
    });
    return { code: 200, message: 'ok', data };
  }

  /** 管理端审核通过：把这个微信号绑给陪玩（此后才生效） */
  @Put('companions/work-wechat-requests/:id/approve')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async approveWorkWechatRequest(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.approveWorkWechatRequest(id, req.user?.id);
    try {
      this.wsGateway.notifyCompanion(data.companionId, 'work-wechat:updated', {
        wechatId: data.wechatId,
        status: 'APPROVED',
      });
    } catch {
      /* 通知失败不影响审核 */
    }
    return { code: 200, message: '已通过', data };
  }

  /** 管理端驳回：当前生效的号不变 */
  @Put('companions/work-wechat-requests/:id/reject')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async rejectWorkWechatRequest(
    @Param('id') id: string,
    @Body() dto: { reason?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.rejectWorkWechatRequest(id, dto?.reason, req.user?.id);
    try {
      this.wsGateway.notifyCompanion(data.companionId, 'work-wechat:updated', {
        status: 'REJECTED',
        reason: dto?.reason || null,
      });
    } catch {
      /* 通知失败不影响审核 */
    }
    return { code: 200, message: '已驳回', data };
  }

  // ── Resignation (MUST be before :id routes) ──

  @Post('companions/:id/resign')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async resignCompanion(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    await this.companionsService.resignCompanion(id);
    // 立即踢下线并清掉客户端本地登录，防止离职后还能自动登录。
    this.wsGateway.sendCommand(id, 'kick', { reason: '离职处理' });
    return { code: 200, message: '陪玩已离职，工位和微信已释放', data: null };
  }

  // ── Status Blacklist CRUD (MUST be before :id routes) ──
  @Get('companions/status-blacklist')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async getStatusBlacklist(@Req() req: any, @Query('status') status: string): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getStatusBlacklist(req.user.studioId, status);
    return { code: 200, message: 'ok', data };
  }

  @Post('companions/status-blacklist')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async addStatusBlacklist(
    @Req() req: any,
    @Body() dto: { status: string; processName: string; displayName?: string },
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.addStatusBlacklist(req.user.studioId, dto.status, dto.processName, dto.displayName);
    return { code: 201, message: 'ok', data };
  }

  @Delete('companions/status-blacklist/:entryId')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async removeStatusBlacklist(@Param('entryId') entryId: string): Promise<ApiResponse<unknown>> {
    await this.companionsService.removeStatusBlacklist(entryId);
    return { code: 200, message: 'ok', data: null };
  }

  @Get('companions/status-blacklists')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async listStatusBlacklists(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.listStatusBlacklists(req.user.studioId);
    return { code: 200, message: 'ok', data };
  }

  @Get('companions/:id')
  async findOne(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.findOne(id);
    return { code: 200, message: 'ok', data };
  }

  // ── Me endpoints (self-service shortcuts, MUST be before :id routes) ──

  /**
   * 陪玩端每 60 秒发一次：只补「当前状态」的计时日志，不切换状态。
   * 用于修复老客户端一直空闲、从不写状态日志导致看板「空闲 0 分钟」的问题。
   */
  @Post('companions/me/status-heartbeat')
  @Roles(UserRole.COMPANION)
  async statusHeartbeat(@Req() req: any): Promise<ApiResponse<unknown>> {
    const id = req.user.companionId;
    if (!id) return { code: 400, message: '当前用户不是陪玩', data: null };
    const data = await this.companionsService.heartbeatCurrentStatus(id);
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/me/status')
  @Roles(UserRole.COMPANION)
  async updateMyStatus(@Body('status') status: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const id = req.user.companionId;
    if (!id) return { code: 400, message: '当前用户不是陪玩', data: null };

    logger.info('REST status update (me)', { companionId: id, username: req.user.username, status });
    const data = await this.companionsService.updateStatus(id, status, req.user);
    // 状态变化后，把新状态对应的黑名单推给客户端，确保空闲时能立刻杀掉该状态下的进程。
    // 这是陪玩本人开的状态，属于权威状态。
    await this.wsGateway.pushCurrentBlacklist(id, req.user?.studioId || null, true);
    if (status === 'RESTING') this.restingMonitor.startResting(id);
    else this.restingMonitor.clearTimer(id);
    // Broadcast to studio for real-time sync
    if (req.user?.studioId) {
      this.wsGateway.broadcastToStudio(req.user.studioId, 'status:broadcast', {
        companionId: id,
        status,
      });
    }
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/me/sleep')
  @Roles(UserRole.COMPANION)
  async sleep(@Req() req: any, @Body() body: { reason?: string }): Promise<ApiResponse<unknown>> {
    const id = req.user.companionId;
    if (!id) return { code: 400, message: '当前用户不是陪玩', data: null };
    const data = await this.companionsService.markSleeping(id, req.user, body?.reason);
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/me/wake')
  @Roles(UserRole.COMPANION)
  async wake(@Req() req: any): Promise<ApiResponse<unknown>> {
    const id = req.user.companionId;
    if (!id) return { code: 400, message: '当前用户不是陪玩', data: null };
    const data = await this.companionsService.clearSleeping(id, req.user);
    return { code: 200, message: 'ok', data };
  }

  /**
   * 陪玩端「无操作 1 小时」自动休息（客户端本地检测到鼠标键盘 1 小时没动后调用）。
   * 只能从「空闲」进休息；娱乐中 / 接单中一律拒绝（见 service.autoRestOnIdle）。
   */
  @Put('companions/me/idle-rest')
  @Roles(UserRole.COMPANION)
  async idleRest(@Req() req: any): Promise<ApiResponse<unknown>> {
    const id = req.user.companionId;
    if (!id) return { code: 400, message: '当前用户不是陪玩', data: null };

    logger.info('REST idle auto-rest', { companionId: id, username: req.user.username });
    const data = await this.companionsService.autoRestOnIdle(id, req.user);
    await this.wsGateway.pushCurrentBlacklist(id, req.user?.studioId || null, true);
    this.restingMonitor.startResting(id);
    if (req.user?.studioId) {
      this.wsGateway.broadcastToStudio(req.user.studioId, 'status:broadcast', {
        companionId: id,
        status: 'RESTING',
      });
    }
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/:id/status')
  @Roles(UserRole.COMPANION)
  async updateStatus(
    @Param('id') id: string,
    @Body('status') status: string,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.updateStatus(id, status, req.user);
    await this.wsGateway.pushCurrentBlacklist(id, req.user?.studioId || null, true);
    if (status === 'RESTING') this.restingMonitor.startResting(id);
    else this.restingMonitor.clearTimer(id);
    // Broadcast to studio for real-time sync
    if (req.user?.studioId) {
      this.wsGateway.broadcastToStudio(req.user.studioId, 'status:broadcast', {
        companionId: id,
        status,
      });
    }
    return { code: 200, message: 'ok', data };
  }

  @Put('companions/:id/profile')
  @Roles(UserRole.COMPANION)
  async updateProfile(
    @Param('id') id: string,
    @Body() body: { gameProfiles?: { game: string; rank: string; hasAccount: boolean }[] },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    if (req.user.companionId !== id) throw new ForbiddenException('只能更新自己的资料');
    const data = await this.prisma.companion.update({
      where: { id },
      data: {
        games: body.gameProfiles ?? undefined,
      },
    });
    return { code: 200, message: '资料已更新', data };
  }

  @Get('companions/:id/revenue')
  async getRevenue(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.getRevenue(id);
    return { code: 200, message: 'ok', data };
  }

  @Post('companions/:id/command')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async sendCommand(
    @Param('id') id: string,
    @Body('command') command: string,
    @Body('params') params?: unknown,
  ): Promise<ApiResponse<unknown>> {
    this.wsGateway.sendCommand(id, command, params);
    return { code: 200, message: '指令已发送', data: { command, params } };
  }

  // Go Agent 通过 REST 上报心跳，解决 WebSocket 握手兼容问题
  @Post('companions/agent-heartbeat')
  @Roles(UserRole.COMPANION)
  async agentHeartbeat(
    @Req() req: any,
    @Body()
    body: {
      agentVersion?: string;
      currentMode?: string;
      workSec?: number;
      isThrottled?: boolean;
      throttleLimitKB?: number;
    },
  ): Promise<ApiResponse<unknown>> {
    const companionId = req.user.companionId;
    if (!companionId) {
      return { code: 400, message: '当前用户不是陪玩', data: null };
    }

    logger.debug('REST heartbeat', {
      companionId,
      username: req.user.username,
      mode: body.currentMode,
      workSec: body.workSec,
    });

    // 1. 更新在线状态（仅当离线时设为在线，避免覆盖用户主动设置的状态）
    const companion = await this.prisma.companion.findUnique({ where: { id: companionId }, select: { status: true } });
    const currentStatus = companion?.status || 'UNKNOWN';
    const nextStatus = await this.companionsService.resolvePresenceStatus(companionId, companion?.status);
    if (!companion || nextStatus !== currentStatus) {
      await this.prisma.companion.update({
        where: { id: companionId },
        data: { status: nextStatus },
      });
      logger.info('Heartbeat presence resolved', { companionId, previousStatus: currentStatus, nextStatus });
    } else {
      logger.debug('Heartbeat status preserved', { companionId, status: currentStatus });
    }

    // 2. 更新 PC 状态
    await this.prisma.companionPC.upsert({
      where: { companionId },
      create: {
        companionId,
        agentVersion: body.agentVersion ?? '0.0.0',
        lastHeartbeat: new Date(),
        currentMode: body.currentMode ?? 'ENTERTAINMENT',
        isThrottled: body.isThrottled ?? false,
        throttleLimitKB: body.throttleLimitKB ?? null,
      },
      update: {
        agentVersion: body.agentVersion ?? undefined,
        lastHeartbeat: new Date(),
        currentMode: body.currentMode ?? undefined,
        isThrottled: body.isThrottled ?? undefined,
        throttleLimitKB: body.throttleLimitKB ?? undefined,
      },
    });

    // 3. 记录计时日志
    if (body.workSec && body.workSec > 0) {
      const now = new Date();
      await this.prisma.companionTimeLog.create({
        data: {
          companionId,
          mode: body.currentMode ?? 'ENTERTAINMENT',
          startedAt: new Date(now.getTime() - body.workSec * 1000),
          endedAt: now,
          durationSeconds: body.workSec,
        },
      });
    }

    // 4. 通知 Studio
    if (req.user.studioId) {
      this.wsGateway.broadcastToStudio(req.user.studioId, 'status:broadcast', {
        companionId,
        status: nextStatus,
        mode: body.currentMode,
      });
    }

    return { code: 200, message: 'ok', data: { companionId, status: nextStatus } };
  }

  // 踢出陪玩：强制下线
  @Post('companions/:id/kick')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async kickCompanion(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    // 1. 发送踢出指令给 Agent
    this.wsGateway.sendCommand(id, 'kick', { reason: '管理员强制下线' });

    // 2. 更新数据库状态为离线
    // 统一入口：踢人时把计时日志一并封口，别让在线时长继续涨。
    await switchCompanionStatus(this.prisma, id, 'OFFLINE');

    // 3. 通知 Studio
    if (req.user.studioId) {
      this.wsGateway.broadcastToStudio(req.user.studioId, 'status:broadcast', {
        companionId: id,
        status: 'OFFLINE',
        reason: 'kicked',
      });
    }

    return { code: 200, message: '已踢出陪玩', data: { companionId: id, status: 'OFFLINE' } };
  }

  /**
   * 店长 / 老板：把卡在「接单中」的陪玩放回空闲（老板 2026-10-11）。
   *
   * 为什么会卡：陪玩点完「结束服务」、客户端却没把那段会话收尾（断网 / 客户端被关 /
   * 老单在客户管理里翻不到、界面上压根没有「结束服务」按钮），他就一直挂在「接单中」；
   * 急单只推给空闲的人，他从此再也抢不到单。管理端以前没有任何口子能救 ——
   * 只能干等 24 小时兜底（StaleSessionSweepService 每小时扫一次）。
   *
   * 这条只解决「人卡住」：把他在跑的段收尾（status=DONE、endedAt=now），
   * **不碰钱**（不写审核金额、不改订单金额 / 业绩），订单状态也照旧；
   * 钱的事仍旧走「订单管理 → 报结果 / 补单」那条路。
   */
  @Post('companions/:id/release-session')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async releaseStuckSessions(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const now = new Date();
    // ① 他自己当主陪的段：整段收尾（他才是卡住的那个人）
    const asMain = await this.prisma.orderSession.findMany({
      where: { companionId: id, status: 'ACTIVE' },
      select: { id: true },
    });
    for (const s of asMain) {
      await this.prisma.orderSession
        .update({ where: { id: s.id }, data: { status: 'DONE', endedAt: now } })
        .catch(() => {});
    }
    // ② 他只是别人的搭档：把人从这一段摘掉就行，主陪照常打
    const asCo = await this.prisma.orderSession.findMany({
      where: { coCompanionId: id, status: 'ACTIVE' },
      select: { id: true },
    });
    for (const s of asCo) {
      await this.prisma.orderSession
        .update({ where: { id: s.id }, data: { coCompanionId: null } })
        .catch(() => {});
    }
    const ended = asMain.length + asCo.length;

    // ③ 他还有别的段真在跑（双开），就别动状态 —— 那不是在卡，是真在接单
    const stillActive = await this.prisma.orderSession.count({
      where: {
        status: 'ACTIVE',
        startedAt: { not: null },
        OR: [{ companionId: id }, { coCompanionId: id }],
      },
    });
    if (stillActive > 0) {
      return {
        code: 200,
        message: '这个人还有进行中的服务，只收掉了卡住的那段，状态没动',
        data: { ended, status: null },
      };
    }

    // ④ 电脑 3 分钟内有心跳 = 人还在 → 放回空闲；否则就是离线（跟兜底清理同一套判断）
    const companion = await this.prisma.companion.findUnique({
      where: { id },
      select: { status: true, pc: { select: { lastHeartbeat: true } } },
    });
    if (!companion) return { code: 404, message: '陪玩不存在', data: null };
    if (companion.status !== 'BUSY') {
      return { code: 200, message: '已收掉卡住的会话（他本来就不在接单中，状态没动）', data: { ended, status: companion.status } };
    }
    const recent = !!companion.pc?.lastHeartbeat && companion.pc.lastHeartbeat >= new Date(Date.now() - 3 * 60 * 1000);
    const nextStatus = recent ? 'AVAILABLE' : 'OFFLINE';
    await switchCompanionStatus(this.prisma, id, nextStatus);
    if (req.user?.studioId) {
      this.wsGateway.broadcastToStudio(req.user.studioId, 'status:broadcast', {
        companionId: id,
        status: nextStatus,
        reason: 'released',
      });
    }
    logger.warn('Admin released stuck sessions', {
      companionId: id,
      ended,
      nextStatus,
      by: req.user?.username || req.user?.id,
    });
    return {
      code: 200,
      message: nextStatus === 'AVAILABLE' ? '已放回空闲' : '已放回（电脑不在线，标了离线）',
      data: { ended, status: nextStatus },
    };
  }

  // 聊天通知：陪玩端发送消息时通知客服
  @Post('companions/chat-notify')
  @Roles(UserRole.COMPANION, UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async chatNotify(
    @Req() req: any,
    @Body() body: { orderId?: string; message?: string; time?: string; companionId?: string },
  ): Promise<ApiResponse<unknown>> {
    const username = req.user.username || 'unknown';
    const studioId = req.user.studioId;
    if (!studioId) return { code: 400, message: 'error', data: null };

    const senderId = req.user.id || req.user.userId || username;
    const msgText = body.message || '发来一条消息';

    // Persist to database via ChatService
    const saved = await this.chatService.saveMessage({
      studioId,
      orderId: body.orderId || undefined,
      senderId,
      senderRole: req.user.role || 'COMPANION',
      text: msgText,
    });

    // Push via WebSocket for real-time delivery
    this.wsGateway.notifyChatMessage(studioId, {
      text: saved.text,
      senderId: saved.senderId,
      senderRole: saved.senderRole,
      senderName: username,
      orderId: saved.orderId || null,
      companionId: body.companionId || req.user.companionId || undefined,
      timestamp: saved.createdAt.toISOString(),
    });

    return { code: 200, message: 'ok', data: null };
  }

  @Post('companions/chat-upload')
  @Roles(UserRole.COMPANION, UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dir = join(process.cwd(), '../../uploads/chat');
          if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (_req, file, cb) => {
          const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${extname(file.originalname)}`;
          cb(null, name);
        },
      }),
      limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
    }),
  )
  async chatUpload(
    @UploadedFile() file: Express.Multer.File,
  ): Promise<ApiResponse<{ url: string; name: string; size: number; type: string }>> {
    if (!file) return { code: 400, message: '未选择文件', data: null as any };
    return {
      code: 200,
      message: 'ok',
      data: {
        url: `/uploads/chat/${file.filename}`,
        name: file.originalname,
        size: file.size,
        type: file.mimetype,
      },
    };
  }

  @Put('companions/:id/finance')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async updateFinance(
    @Param('id') id: string,
    @Body()
    dto: {
      todayRevenue?: number;
      totalRevenue?: number;
      totalWithdrawn?: number;
      pendingWithdraw?: number;
      withdrawable?: number;
      deposit?: number;
      note?: string;
    },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.updateFinance(id, dto, req.user.id);
    return { code: 200, message: '财务数据已更新', data };
  }

  // ── 他一条条业绩记录：看得见、改得动（老板 2026-10-11，店长 + 老板）────────────
  // 老板：「我要改的是某个陪玩的业绩，因为业绩会以后差错 我要去修改」→「都能改」。
  // 数字走 /finance，这里管一条条记录：他打的单（改业绩 / 作废 / 恢复）+ 钱包记录（改 / 删）。

  @Get('companions/:id/money-records')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async getMoneyRecords(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.listMoneyRecords(id);
    return { code: 200, message: 'ok', data };
  }

  @Patch('companions/:id/money-records/orders/:orderId')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async patchMoneyOrderRecord(
    @Param('id') id: string,
    @Param('orderId') orderId: string,
    @Body() dto: { amount?: number; voided?: boolean; note?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.updateOrderRevenueRecord(
      id,
      orderId,
      dto,
      req.user.username,
    );
    const msg = dto.voided === true ? '已作废（不计业绩）' : dto.voided === false ? '已恢复' : '业绩已更正';
    return { code: 200, message: msg, data };
  }

  @Patch('companions/:id/money-records/wallet/:recordId')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async patchWalletRecord(
    @Param('id') id: string,
    @Param('recordId') recordId: string,
    @Body() dto: { amount?: number; createdAt?: string; note?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.updateWalletRecord(id, recordId, dto, req.user.username);
    return { code: 200, message: '记录已更正', data };
  }

  @Delete('companions/:id/money-records/wallet/:recordId')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async removeWalletRecord(
    @Param('id') id: string,
    @Param('recordId') recordId: string,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.deleteWalletRecord(id, recordId, req.user.username);
    return { code: 200, message: '记录已删除', data };
  }

  @Put('companions/:id/senior-staff')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async setSeniorStaff(
    @Param('id') id: string,
    @Body() dto: { isSeniorStaff: boolean },
  ): Promise<ApiResponse<unknown>> {
    const data = await this.companionsService.setSeniorStaff(id, !!dto.isSeniorStaff);
    return { code: 200, message: dto.isSeniorStaff ? '已标记为老员工' : '已取消老员工标记', data };
  }
}
