// craftsman-ignore: TS001,TS003
import { Controller, Get, Post, Put, Param, Body, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { RolesGuard, Roles } from '../auth/roles.guard';
import { OrdersService } from './orders.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { UserRole } from '@chunlv/shared';
import type { ApiResponse } from '@chunlv/shared';
import { CustomerSourceMaskInterceptor } from '../common/customer-source-mask.interceptor';
import { maskCustomerForDispatchGroup } from '../common/order-privacy';

@Controller()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@UseInterceptors(CustomerSourceMaskInterceptor)
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get('orders/anomaly-ranking')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async anomalyRanking(@Req() req: any, @Query('days') days?: string): Promise<ApiResponse<unknown>> {
    const range = Math.min(90, Math.max(1, Number(days) || 7));
    const since = new Date(Date.now() - range * 24 * 3600 * 1000);
    const where: any = {
      startedAt: { gte: since },
      companionId: { not: null },
      OR: [{ pauseCount: { gt: 0 } }, { overtimeAlertCount: { gt: 0 } }],
    };
    if (req.user.role !== 'OWNER') where.parentOrder = { studioId: req.user.studioId || null };
    const data = await this.ordersService.anomalyRanking(where);
    return { code: 200, message: 'ok', data };
  }

  @Post('orders')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER, UserRole.COMPANION)
  async create(@Body() dto: CreateOrderDto, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.create({ ...dto, csUserId: req.user.id });
    return { code: 201, message: '创建成功', data };
  }

  @Get('orders/pool')
  async findPool(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.findPool(req.user?.companionId, req.user?.studioId);
    if (req.user?.role === 'CS' && (await this.ordersService.isOnlineClubOf(req.user.id))) {
      const group = await this.ordersService.csGroupOf(req.user.id);
      // 线上俱乐部客服还没被店长分组：先不给订单池，等分组后再看
      if (!group) return { code: 200, message: 'ok', data: [] };
      if (group === 'DISPATCH') {
        return { code: 200, message: 'ok', data: (data as any[]).map(maskCustomerForDispatchGroup) };
      }
    }
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/urgent')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async urgent(@Req() req: any): Promise<ApiResponse<unknown>> {
    if (req.user?.role === 'CS' && (await this.ordersService.isOnlineClubOf(req.user.id))) {
      if (!(await this.ordersService.csGroupOf(req.user.id))) {
        return { code: 200, message: 'ok', data: [] };
      }
    }
    const data = await this.ordersService.findUrgent(req.user?.studioId, req.user);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/pending-start')
  @Roles(UserRole.COMPANION)
  async pendingStart(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.findPendingStart(req.user?.companionId);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/my-active-session')
  @Roles(UserRole.COMPANION)
  async myActiveSession(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.findMyActiveSession(req.user?.companionId);
    return { code: 200, message: 'ok', data };
  }

  @Put('orders/:id/cs-contact')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async markCsContact(
    @Param('id') id: string,
    @Body()
    body: {
      status: string;
      evidenceUrl?: string;
      workWechatId?: string;
      workWechatName?: string;
      addResult?: string;
      failReason?: string;
      note?: string;
    },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.markCsContact(id, body?.status || 'added', body?.evidenceUrl, {
      workWechatId: body?.workWechatId,
      workWechatName: body?.workWechatName,
      addResult: body?.addResult,
      failReason: body?.failReason,
      note: body?.note,
    }, req.user);
    return { code: 200, message: '已记录客服联系状态', data };
  }

  @Put('orders/:id')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER, UserRole.COMPANION)
  async updateOrder(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.updateOrderInfo(id, req.user, body);
    return { code: 200, message: '订单信息已更新', data };
  }

  @Post('orders/:id/redispatch')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async redispatch(
    @Param('id') id: string,
    @Body() body: { poolScope?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.redispatch(
      id,
      req.user?.studioId || undefined,
      req.user,
      body,
    );
    return { code: 200, message: '已重新派到抢单池', data };
  }

  @Post('orders/:id/pool-handled')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async markPoolHandled(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.markPoolHandled(id, req.user);
    return { code: 200, message: '已标记处理完成', data };
  }

  /**
   * 工作微信客户里的「添加成功」单，实际已经被某个陪玩接走（可能后来另发了一张正式单）。
   * 不新增订单、不重复算业绩，只把这一行标成「已接走 · 张宗军 · 1459」。
   */
  @Post('orders/:id/cultivated-taken')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async markCultivatedTaken(
    @Param('id') id: string,
    @Body() body: { companionId?: string; actualOrderCode?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.markCultivatedTaken(id, req.user, body || {});
    return { code: 200, message: '已标记被接走', data };
  }

  @Get('orders/cs-followup')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async csFollowup(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listCsFollowup(req.user.studioId, req.user);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/cs-converted')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async csConverted(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listCsConverted(req.user.studioId, req.user);
    return { code: 200, message: 'ok', data };
  }

  /**
   * 「线下→线上流转」的单，线下没人接被桥接工作室 / 线上俱乐部接走的统计 + 标注（老板 2026-09-29）。
   */
  @Get('orders/escalated-pool')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async escalatedPool(
    @Req() req: any,
    @Query('month') month?: string,
    @Query('csUserId') csUserId?: string,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listEscalatedPoolOrders(req.user.studioId, {
      month,
      // 客服只能看/导出自己发的（跟订单列表同一个口径）；店长、老板可以按客服筛。
      csUserId: req.user.role === UserRole.CS ? req.user.id : csUserId,
    });
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/:id/money-flows')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async listMoneyFlows(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listMoneyFlows(id);
    return { code: 200, message: 'ok', data };
  }

  @Post('orders/:id/money-flows')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async addMoneyFlow(
    @Param('id') id: string,
    @Body() body: { direction: string; amount: number; counterpart: string; counterpartId?: string; note?: string },
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.addMoneyFlow(id, body);
    return { code: 201, message: '已记录', data };
  }

  @Post('orders/:id/check-cs-anomaly')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async checkCsAnomaly(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    await this.ordersService.checkAndNotifyCsAnomaly(id);
    return { code: 200, message: 'ok', data: null };
  }

  @Get('orders/money-reconciliation')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async moneyReconciliation(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listMoneyReconciliation(req.user.studioId);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/cs-wechat-balances')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async csWechatBalances(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listCsWechatBalances(
      req.user.studioId,
      req.user.role === UserRole.CS ? req.user.id : undefined,
    );
    return { code: 200, message: 'ok', data };
  }

  @Post('orders/cs-wechat-balances/:workWechatId/clear')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async clearCsWechatBalance(
    @Param('workWechatId') workWechatId: string,
    @Req() req: any,
    @Body() body: { note?: string },
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.clearCsWechatBalance(req.user.studioId, workWechatId, body?.note);
    return { code: 200, message: '余额已清零', data };
  }

  @Get('orders/cs-wechat-balances/summary')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async csWechatBalanceSummary(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.getCsWechatBalanceSummary(req.user.studioId);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/cs-wechat-flow')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async csWechatFlow(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listCsWechatFlow(req.user.studioId);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.COMPANION, UserRole.OWNER)
  async findAll(
    @Req() req: any,
    @Query('status') status?: string,
    @Query('scope') scope?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('q') q?: string,
    @Query('type') type?: string,
    @Query('dispatchType') dispatchType?: string,
    @Query('serviceType') serviceType?: string,
    @Query('deltaMission') deltaMission?: string,
    @Query('deltaCount') deltaCount?: string,
    @Query('urgency') urgency?: string,
    @Query('contactStatus') contactStatus?: string,
    @Query('outcome') outcome?: string,
    @Query('supplement') supplement?: string,
    @Query('transfer') transfer?: string,
    @Query('stuck') stuck?: string,
    @Query('customerSource') customerSource?: string,
    @Query('date') date?: string,
    @Query('companionId') companionId?: string,
    @Query('csUserId') csUserId?: string,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.findAll(
      req.user,
      status,
      scope,
      page ? Number(page) : undefined,
      pageSize ? Number(pageSize) : undefined,
      {
        q,
        type,
        dispatchType,
        serviceType,
        deltaMission,
        deltaCount,
        urgency,
        contactStatus,
        outcome,
        supplement,
        transfer,
        stuck,
        customerSource,
        date,
        companionId,
        csUserId,
      },
    );
    return { code: 200, message: 'ok', data };
  }

  @Post('orders/:id/grab')
  @Roles(UserRole.COMPANION)
  async grab(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.grab(id, req.user.companionId);
    return { code: 200, message: '抢单成功', data };
  }

  @Put('orders/:id/amount')
  @Roles(UserRole.COMPANION)
  async updateAmount(
    @Param('id') id: string,
    @Body('amount') amount: number,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.updateAmount(id, req.user.companionId, amount);
    return { code: 200, message: '已改价', data };
  }

  @Put('orders/:id/contact')
  @Roles(UserRole.COMPANION)
  async updateContact(@Param('id') id: string, @Body() body: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.updateContact(id, body);
    return { code: 200, message: '已更新', data };
  }

  /**
   * 「进游戏对接」：房间码单专用（老板 2026-10-11）—— 记添加成功 + 把陪玩切成「接单中」，
   * 空闲黑名单不再杀游戏，他才能进房间对接客户。
   */
  @Post('orders/:id/room-join')
  @Roles(UserRole.COMPANION)
  async joinRoom(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.joinRoom(id, req.user);
    return { code: 200, message: '已进游戏对接', data };
  }

  /** 补单申请：scope=pending 待审 / due 到期要核查；不传看全部（客服 / 店长 / 老板）。 */
  @Get('orders/supplements')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async listSupplements(@Query('scope') scope: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listSupplements(req.user, (scope || 'all') as any);
    return { code: 200, message: 'ok', data };
  }

  /** 管理端红点：待审几条、到期要核查几条。 */
  @Get('orders/supplements/summary')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async supplementSummary(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.supplementSummary(req.user);
    return { code: 200, message: 'ok', data };
  }

  /** 审核补单：decision=APPROVE 同意（次数 +1）/ REJECT 驳回。 */
  @Post('orders/supplements/:id/decide')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async decideSupplement(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.decideSupplement(id, body?.decision, body?.note, req.user);
    return { code: 200, message: '已处理', data };
  }

  /** 到期核查：result=ACCEPTED 客户其实通过了（系统改成「已添加」）/ STILL_NOT 仍未通过。 */
  @Post('orders/supplements/:id/review')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async reviewSupplement(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.reviewSupplement(id, body?.result, req.user);
    return { code: 200, message: '已记录', data };
  }

  /**
   * 管理端补单（老板 2026-10-08）：订单管理里那颗「补单」按钮 ——
   * 点一下给这张单的陪玩名额 +1，并留一条补单记录。
   * 这张单上如果已经有陪玩提交的补单申请（待审），点它就等于「核对 + 同意」那一下：
   * 保留陪玩写的原因 / 截图，补上谁批的、什么时候批的，陪玩端同步收到「已通过」提示。
   * 客服 / 店长 / 老板都能点（老板 2026-10-08 删掉了原先给客服 / 店长的直接退款口子，换成这个）；
   * 陪玩不能给自己补。
   */
  @Post('orders/:id/supplement')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async supplementOrder(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.supplementOrder(id, req.user, body || {});
    return { code: 200, message: '已补单，该陪玩抢单次数 +1', data };
  }

  /**
   * 陪玩发起转让申请（老板 2026-09-29 引入转让、2026-10-03 改成「要对方同意」）。
   *
   * 「抢单超时自动回收」已整条删除 —— 是谁抢的就是谁的；换手只剩这条路：
   * 接单陪玩自己把单转给同工作室的另一个人。但**不是点一下就换手**：这里只发一条申请，
   * 被转让方在陪玩端点「同意」才真正换手（那时才写 OrderTransfer 留痕，转出方的接单记录
   * 里这张单不消失、标成「已于某时转让给某人」，客户管理同步显示）。
   */
  @Post('orders/:id/transfer')
  @Roles(UserRole.COMPANION)
  async transfer(
    @Param('id') id: string,
    @Body('toCompanionId') toCompanionId: string,
    @Body('reason') reason: string,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.requestTransfer(id, req.user.companionId, toCompanionId, reason);
    return { code: 200, message: '已发出转让申请，等对方同意', data };
  }

  /** 我这个陪玩名下待处理的转让申请：incoming（要我同意）/ outgoing（我发起的，能撤回）。 */
  @Get('orders/transfer-requests/mine')
  @Roles(UserRole.COMPANION)
  async myTransferRequests(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.listMyTransferRequests(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  /** 被转让方同意：这时才真正换手。 */
  @Post('orders/transfer-requests/:id/accept')
  @Roles(UserRole.COMPANION)
  async acceptTransferRequest(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.acceptTransferRequest(id, req.user.companionId);
    return { code: 200, message: '已同意转让', data };
  }

  /** 被转让方拒绝：申请作废，订单不动。 */
  @Post('orders/transfer-requests/:id/reject')
  @Roles(UserRole.COMPANION)
  async rejectTransferRequest(
    @Param('id') id: string,
    @Body('reason') reason: string,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.rejectTransferRequest(id, req.user.companionId, reason);
    return { code: 200, message: '已拒绝转让', data };
  }

  /** 发起人撤回还没被确认的转让申请。 */
  @Post('orders/transfer-requests/:id/cancel')
  @Roles(UserRole.COMPANION)
  async cancelTransferRequest(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.cancelTransferRequest(id, req.user.companionId);
    return { code: 200, message: '已撤回转让申请', data };
  }

  /** 「线上→线下流转」的单：放给本店线下陪玩（老板 2026-10-01）。 */
  @Post('orders/:id/release-to-offline')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async releaseToOffline(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.releaseToOffline(id, req.user);
    return { code: 200, message: '已放给本店线下', data };
  }

  /**
   * 订单结果反馈：成功 / 不成功（老板 2026-10-06：接单方自己点）。
   * 「不成功」必须带截图（evidence: string[]，走 /upload/screenshot 上传后拿到的 URL）。
   */
  @Post('orders/:id/outflow')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async setOutflow(@Param('id') id: string, @Body() body: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.setOutflow(
      id,
      String(body?.counterpart || ''),
      Number(body?.amount) || 0,
      body?.workWechatId,
    );
    return { code: 200, message: '已更新转出', data };
  }

  @Post('orders/:id/customer-inflow')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async setCustomerInflow(@Param('id') id: string, @Body() body: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.setCustomerInflow(id, Number(body?.amount) || 0, body?.workWechatId);
    return { code: 200, message: '已更新客户转入', data };
  }

  @Post('orders/:id/outcome')
  @Roles(UserRole.COMPANION, UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async recordOutcome(@Param('id') id: string, @Req() req: any, @Body() body: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.recordOutcome(id, req.user, body || {});
    return { code: 200, message: '已记录结果', data };
  }

  /** 店长 / 老板拍板：这张「不成功」到底是谁的问题（谁的问题就去找谁）。 */
  @Post('orders/:id/review')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async reviewOrderOutcome(
    @Param('id') id: string,
    @Req() req: any,
    @Body() body: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.reviewOrderOutcome(id, req.user, body || {});
    return { code: 200, message: '已拍板', data };
  }

  /** 店长 / 老板「打回重写」：接单方报的「不成功」说明糊弄 / 写不清楚 → 退回去让他重填（老板 2026-10-06）。 */
  @Post('orders/:id/review-reject')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async rejectOrderOutcome(
    @Param('id') id: string,
    @Req() req: any,
    @Body() body: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.rejectOrderOutcome(id, req.user, body || {});
    return { code: 200, message: '已打回，等接单方重新填', data };
  }

  /** 发单本人确认「已跟接单方核对、双方无异议」—— 失败单先过这一步才轮到店长拍板（老板 2026-10-06）。 */
  @Post('orders/:id/cs-confirm')
  @Roles(UserRole.COMPANION, UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async confirmOutcomeWithCs(
    @Param('id') id: string,
    @Req() req: any,
    @Body() body: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.confirmOutcomeWithCs(id, req.user, body || {});
    return { code: 200, message: '已确认，等店长拍板', data };
  }

  /** 成交核对清单：waiting 待拍板的失败单 / recheck 抢了没结果的 / decided 已拍板。 */
  @Get('orders/reviews')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async listOrderReviews(
    @Req() req: any,
    @Query('scope') scope?: string,
  ): Promise<ApiResponse<unknown>> {
    const wanted =
      scope === 'recheck' || scope === 'archived' || scope === 'decided' ? scope : 'waiting';
    const data = await this.ordersService.listOrderReviews(req.user, wanted);
    return { code: 200, message: 'ok', data };
  }

  /** 成交核对条数（管理端菜单红点 / 每天提醒）。 */
  @Get('orders/reviews/summary')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async orderReviewSummary(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.orderReviewSummary(req.user);
    return { code: 200, message: 'ok', data };
  }

  /** 「催一下」：线上 / 桥接单一直没反馈结果时，发单的客服催接单工作室给个说法。 */
  @Post('orders/:id/chase-feedback')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async chaseFeedback(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.chaseFeedback(id, req.user);
    return { code: 200, message: '已催接单工作室反馈', data };
  }

  @Post('orders/:id/compensate-customer')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async compensateCustomer(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    await this.ordersService.compensateCustomer(id);
    return { code: 200, message: '已补客户', data: null };
  }

  @Get('orders/pool/status')
  @Roles(UserRole.COMPANION)
  async getPoolStatus(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.getPoolStatus(req.user.companionId);
    return { code: 200, message: 'ok', data };
  }

  /**
   * 派单工作台顶上的「今日新增 / 已抢」两个数字。
   *
   * 2026-10-17（老板报「孙可馨的电脑店派单管理怎么没反应」）：以前前端是拉整份订单列表
   * 自己数这两个数（`GET /orders` = 全店全量，606 张单原始 2.5MB），那条宽带上就这一个
   * 请求会跑到 25 秒超时。现在服务端直接 count，响应体几百字节。
   * 注意：必须排在 `orders/:id` 前面，否则会被那条通配路由吃掉。
   */
  @Get('orders/dispatch-summary')
  async dispatchSummary(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.dispatchSummary(req.user);
    return { code: 200, message: 'ok', data };
  }

  @Post('orders/:id/assign')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async assign(
    @Param('id') id: string,
    @Body('companionId') companionId: string,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.assign(id, companionId, req.user?.studioId);
    return { code: 200, message: '指派成功', data };
  }

  @Post('orders/:id/confirm')
  @Roles(UserRole.COMPANION)
  async confirm(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.confirm(id, req.user.companionId);
    return { code: 200, message: '确认成功', data };
  }

  @Post('orders/:id/complete')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.COMPANION)
  async complete(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.complete(id, req.user?.studioId, req.user?.companionId, req.user?.role);
    return { code: 200, message: '完成成功', data };
  }

  // 老板 2026-10-08：原来的 `POST /orders/:id/refund`（客服 / 店长的**直接退款**口子）整条删除，
  // 换成 `POST /orders/:id/supplement`（补单：名额 +1 + 留记录 + 通知陪玩）。
  // 「退款」只剩「陪玩申请退单 → 客服核对 → 店长拍板」那一条（见 /orders/:id/refund-request），
  // 钱的事必须两段式，谁也不能一键把打过的单退掉。

  /**
   * 陪玩发起「退单」（老板 2026-10-08）：「客户同意了但是没打成」（客户没转钱 / 转钱了最后不打）。
   * 写清原因 + 传截图 → 生成一条退单申请，跟「添加失败」走同一个审核入口：
   * 客服先核对（无异议 → 转店长），店长 / 老板拍板；同意 = 这单按退款处理（不计利润与提成、不参与 KPI 计算）+ 名额 +1。
   *
   * 单独开一个接口（不改原来的 /refund）的原因：陪玩端要的是「申请」，钱的事必须有客服 + 店长把关，
   * 不能让陪玩自己把单退掉 —— 老板原话「陪玩端要退款也没用」，有用的是「退单申请」。
   */
  @Post('orders/:id/refund-request')
  @Roles(UserRole.COMPANION)
  async requestRefund(
    @Param('id') id: string,
    @Body() body: { reason?: string; evidenceUrl?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.requestRefund(id, req.user, body || {});
    return { code: 201, message: '退单申请已提交，等客服核对 / 店长拍板', data };
  }

  @Post('orders/:id/deposit')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER, UserRole.COMPANION)
  async deposit(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.markDeposit(id, req.user?.companionId);
    return { code: 200, message: '已存单', data };
  }

  @Post('orders/:id/cancel')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER, UserRole.COMPANION)
  async cancel(@Param('id') id: string, @Req() req: any, @Body() body: { reason?: string }): Promise<ApiResponse<unknown>> {
    if (req.user?.role === 'COMPANION' && !body?.reason?.trim()) {
      return { code: 400, message: '请填写取消原因', data: null };
    }
    const data = await this.ordersService.cancel(
      id,
      req.user?.studioId,
      req.user?.companionId,
      req.user?.role,
      body?.reason?.trim(),
    );
    return { code: 200, message: '取消成功', data };
  }

  @Post('orders/:id/accept-assignment')
  @Roles(UserRole.COMPANION)
  async acceptAssignment(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.acceptAssignment(id, req.user.companionId);
    return { code: 200, message: '已抢到订单', data };
  }

  @Get('orders/:id/sessions')
  @Roles(UserRole.COMPANION, UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async getSessions(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.getSessions(id);
    return { code: 200, message: 'ok', data };
  }

  @Post('orders/:id/sessions')
  @Roles(UserRole.COMPANION)
  async addSession(@Param('id') id: string, @Body() body: any, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.addSession(id, {
      // 发起人从登录态取：body 里的 companionId 只是「主陪可换人」的目标，不能当身份用
      actorCompanionId: req.user.companionId,
      companionId: body.companionId || req.user.companionId,
      coCompanionId: body.coCompanionId,
      amount: body.amount,
      coAmount: body.coAmount,
      duration: body.duration,
      claimedMode: body.claimedMode,
      claimedPrice: body.claimedPrice,
      transferScreenshotUrl: body.transferScreenshotUrl,
      autoStart: body.autoStart,
      proxyMode: body.proxyMode === true,
    });
    return { code: 200, message: '续费成功', data };
  }

  @Post('sessions/:sessionId/partner-accept')
  @Roles(UserRole.COMPANION)
  async acceptPartnerInvite(@Param('sessionId') sessionId: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.acceptPartnerInvite(sessionId, req.user.companionId);
    return { code: 200, message: '已接受搭档邀请，开始计时', data };
  }

  @Post('sessions/:sessionId/partner-reject')
  @Roles(UserRole.COMPANION)
  async rejectPartnerInvite(@Param('sessionId') sessionId: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.rejectPartnerInvite(sessionId, req.user.companionId);
    return { code: 200, message: '已拒绝搭档邀请', data };
  }

  @Post('sessions/:sessionId/partner-broadcast')
  @Roles(UserRole.COMPANION)
  async broadcastPartnerInvite(@Param('sessionId') sessionId: string): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.broadcastPartnerInvite(sessionId);
    return { code: 200, message: '已广播找搭档', data };
  }

  @Put('sessions/:sessionId/start-single')
  @Roles(UserRole.COMPANION)
  async startSingleSession(@Param('sessionId') id: string, @Req() req: any, @Body() body: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.startSingleSession(id, req.user.companionId, {
      claimedMode: body?.claimedMode,
      claimedPrice: body?.claimedPrice,
      transferScreenshotUrl: body?.transferScreenshotUrl,
      duration: body?.duration,
      useDeposit: body?.useDeposit,
    });
    return { code: 200, message: '已按单陪开始', data };
  }

  @Put('sessions/:sessionId/start')
  @Roles(UserRole.COMPANION)
  async startSession(@Param('sessionId') id: string, @Req() req: any, @Body() body: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.startSession(id, req.user.companionId, {
      claimedMode: body?.claimedMode,
      claimedPrice: body?.claimedPrice,
      transferScreenshotUrl: body?.transferScreenshotUrl,
      duration: body?.duration,
    });
    return { code: 200, message: '计时开始', data };
  }

  @Put('sessions/:sessionId/pause')
  @Roles(UserRole.COMPANION)
  async pauseSession(@Param('sessionId') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.pauseSession(id, req.user.companionId);
    return { code: 200, message: '已暂停', data };
  }

  @Put('sessions/:sessionId/resume')
  @Roles(UserRole.COMPANION)
  async resumeSession(@Param('sessionId') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.resumeSession(id, req.user.companionId);
    return { code: 200, message: '已继续', data };
  }

  @Put('sessions/:sessionId/end')
  @Roles(UserRole.COMPANION)
  async endSession(@Param('sessionId') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.endSession(id, req.user.companionId);
    return { code: 200, message: '计时结束', data };
  }

  @Post('orders/:id/continue')
  @Roles(UserRole.COMPANION)
  async continueService(
    @Param('id') id: string,
    @Body() body: { duration?: number; price?: number; coPrice?: number; claimedMode?: string; useDeposit?: boolean; mode?: 'RENEW' | 'REPURCHASE' },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.continueSession(id, req.user.companionId, body || {});
    return { code: 200, message: '已加时，继续服务', data };
  }

  @Post('orders/:id/decline-assignment')
  @Roles(UserRole.COMPANION)
  async declineAssignment(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.declineAssignment(id, req.user.companionId);
    return { code: 200, message: '已拒绝', data };
  }

  @Post('orders/:id/quick-grab')
  @Roles(UserRole.COMPANION)
  async quickGrab(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.quickGrab(id, req.user.companionId);
    return { code: 200, message: '抢单成功', data };
  }

  @Post('orders/:id/claim')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async claim(@Param('id') id: string, @Body() body: any, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.claim(
      id,
      req.user.id,
      {
        workWechatId: body?.workWechatId,
        workWechatName: body?.workWechatName,
        customerPaidTo: body?.customerPaidTo,
        customerPaymentAccountId: body?.customerPaymentAccountId,
        customerPaymentAccountName: body?.customerPaymentAccountName,
      },
      req.user?.studioId,
    );
    return { code: 200, message: '认领成功', data };
  }

  @Post('orders/:id/release')
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async releaseClaim(
    @Param('id') id: string,
    @Body('urgency') urgency: string,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.releaseClaim(id, req.user.id, req.user?.studioId, req.user?.role, urgency);
    return { code: 200, message: '已放回抢单池', data };
  }

  @Put('orders/:id/payment')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async updatePayment(
    @Param('id') id: string,
    @Body()
    body: {
      paymentAccountId?: string;
      companionFeeStatus?: string;
      companionFeeMethod?: string;
      companionFeeAccount?: string;
      companionFeeAmount?: number;
      customerPaidTo?: string;
      customerPaymentAccountId?: string;
      customerPaymentAccountName?: string;
    },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.updatePayment(id, body, req.user);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/pending-contact-count')
  @Roles(UserRole.ADMIN, UserRole.OWNER, UserRole.CS)
  async pendingContactCount(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.countPendingContact(req.user.studioId);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/:id')
  async findOne(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.ordersService.findOne(id, req.user);
    return { code: 200, message: 'ok', data };
  }
}
