// craftsman-ignore: TS001,TS003
import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { RolesGuard, Roles } from '../auth/roles.guard';
import { UserRole } from '@chunlv/shared';
import type { ApiResponse } from '@chunlv/shared';
import { MiniAdminService } from './miniapp-admin.service';
import { MiniInternalService } from './miniapp-internal.service';

/**
 * 小程序后台管理（员工侧）
 *
 * 只有老板 / 店长能进：改价目表、看小程序订单、改订单状态、改首页配置。
 * 复用员工 JWT + RolesGuard，和 /api/mini/* 的客户令牌完全隔离。
 */
@Controller('mini-admin')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(UserRole.OWNER, UserRole.ADMIN)
export class MiniappAdminController {
  constructor(
    private readonly service: MiniAdminService,
    private readonly internal: MiniInternalService,
  ) {}

  @Get('overview')
  async overview(): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.overview() };
  }

  /* ---------------- 价目表 ---------------- */

  @Get('products')
  async listProducts(@Query() query: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.listProducts(query) };
  }

  @Post('products')
  async createProduct(@Body() body: any): Promise<ApiResponse<unknown>> {
    return { code: 201, message: '创建成功', data: await this.service.createProduct(body) };
  }

  @Put('products/:id')
  async updateProduct(@Param('id', ParseIntPipe) id: number, @Body() body: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: '保存成功', data: await this.service.updateProduct(id, body) };
  }

  @Delete('products/:id')
  async removeProduct(@Param('id', ParseIntPipe) id: number): Promise<ApiResponse<unknown>> {
    return { code: 200, message: '已下架', data: await this.service.removeProduct(id) };
  }

  /* ---------------- 订单 ---------------- */

  @Get('orders')
  async listOrders(@Query() query: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.listOrders(query) };
  }

  @Put('orders/:id/status')
  async updateOrderStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body('status') status: string,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    // req.user 里带着操作人，暂不落审计表（P2 再接）
    void req;
    return { code: 200, message: '已更新', data: await this.service.updateOrderStatus(id, status) };
  }

  /* ---------------- 首页配置 ---------------- */

  @Get('config')
  async getConfig(): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.getConfig() };
  }

  @Put('config')
  async saveConfig(@Body() body: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: '保存成功', data: await this.service.saveConfig(body) };
  }
  /* ---------------- P2：退款 / 投诉 / 评价 ---------------- */

  @Get('refunds')
  async listRefunds(@Query() query: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.listRefunds(query) };
  }

  @Put('refunds/:id')
  async handleRefund(
    @Param('id', ParseIntPipe) id: number,
    @Body('action') action: string,
    @Body('reply') reply?: string,
  ): Promise<ApiResponse<unknown>> {
    return { code: 200, message: '已处理', data: await this.service.handleRefund(id, action, reply) };
  }

  @Get('complaints')
  async listComplaints(@Query() query: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.listComplaints(query) };
  }

  @Put('complaints/:id')
  async handleComplaint(
    @Param('id', ParseIntPipe) id: number,
    @Body('status') status: string,
    @Body('reply') reply?: string,
  ): Promise<ApiResponse<unknown>> {
    return { code: 200, message: '已处理', data: await this.service.handleComplaint(id, status, reply) };
  }

  @Get('reviews')
  async listReviews(@Query('productId') productId: string): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.listReviews(Number(productId) || 0) };
  }
  /** 手动把某张小程序订单推进内部派单池（自动推失败时补推） */
  @Post('orders/:id/to-internal')
  async pushToInternal(@Param('id', ParseIntPipe) id: number): Promise<ApiResponse<unknown>> {
    const data = await this.internal.push(id);
    return { code: 200, message: data ? '已进入派单池' : '推送失败（看服务端日志）', data };
  }
  /** 经营数据看板：今日 / 近 N 天 / 趋势 / 热销商品 */
  @Get('stats')
  async stats(@Query('days') days?: string): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.stats(days) };
  }
  /* ---------------- 优惠券 ---------------- */

  @Get('coupons')
  async listCoupons(): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.listCoupons() };
  }

  @Post('coupons')
  async createCoupon(@Body() body: any): Promise<ApiResponse<unknown>> {
    return { code: 201, message: '创建成功', data: await this.service.createCoupon(body) };
  }

  @Put('coupons/:id')
  async updateCoupon(@Param('id', ParseIntPipe) id: number, @Body() body: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: '保存成功', data: await this.service.updateCoupon(id, body) };
  }

  @Delete('coupons/:id')
  async removeCoupon(@Param('id', ParseIntPipe) id: number): Promise<ApiResponse<unknown>> {
    return { code: 200, message: '已停用', data: await this.service.removeCoupon(id) };
  }

  @Get('user-coupons')
  async listUserCoupons(@Query() query: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.service.listUserCoupons(query) };
  }
}