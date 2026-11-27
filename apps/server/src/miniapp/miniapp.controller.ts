// craftsman-ignore: TS001,TS003
import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { ApiResponse } from '@chunlv/shared';
import { MiniAuthGuard, OptionalMiniAuthGuard } from './miniapp.guard';
import { MiniAuthService } from './miniapp-auth.service';
import { MiniCatalogService } from './miniapp-catalog.service';
import { MiniOrderService } from './miniapp-order.service';
import { MiniUserService } from './miniapp-user.service';
import { MiniP2Service } from './miniapp-p2.service';
import { MiniCouponService } from './miniapp-coupon.service';
import {
  MiniComplaintDto,
  MiniCreateOrderDto,
  MiniLoginDto,
  MiniRefundDto,
  MiniReviewDto,
  MiniUpdateProfileDto,
} from './dto/miniapp.dto';

/**
 * 小程序（C 端）接口
 *
 * 与员工侧完全隔离：/api/mini/* 一身独立守卫，令牌必须是 typ='mini'。
 * 公共接口（首页/列表/详情/搜索）走可选登录，登录后顺带返回收藏状态。
 */
@Controller('mini')
export class MiniappController {
  constructor(
    private readonly auth: MiniAuthService,
    private readonly catalog: MiniCatalogService,
    private readonly orders: MiniOrderService,
    private readonly users: MiniUserService,
    private readonly p2: MiniP2Service,
    private readonly coupons: MiniCouponService,
  ) {}

  /* ---------------- 登录 ---------------- */

  @Post('auth/login')
  async login(@Body() dto: MiniLoginDto): Promise<ApiResponse<unknown>> {
    const data = await this.auth.login(dto.code);
    return { code: 201, message: '登录成功', data };
  }

  /* ---------------- 首页 / 商品 ---------------- */

  @Get('home/config')
  async homeConfig(): Promise<ApiResponse<unknown>> {
    const data = await this.catalog.homeConfig();
    return { code: 200, message: 'ok', data };
  }

  @Get('convoys')
  @UseGuards(OptionalMiniAuthGuard)
  async list(@Query() query: any, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.catalog.list(query, req.miniUser?.id);
    return { code: 200, message: 'ok', data };
  }

  @Get('convoys/:id')
  @UseGuards(OptionalMiniAuthGuard)
  async detail(@Param('id', ParseIntPipe) id: number, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.catalog.detail(id, req.miniUser?.id);
    return { code: 200, message: 'ok', data };
  }

  @Get('convoys/:id/specs')
  async specs(@Param('id', ParseIntPipe) id: number): Promise<ApiResponse<unknown>> {
    const data = await this.catalog.specs(id);
    return { code: 200, message: 'ok', data };
  }

  @Post('convoys/:id/favorite')
  @UseGuards(MiniAuthGuard)
  async favorite(@Param('id', ParseIntPipe) id: number, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.catalog.toggleFavorite(req.miniUser.id, id);
    return { code: 200, message: 'ok', data };
  }

  @Get('search')
  @UseGuards(OptionalMiniAuthGuard)
  async search(@Query('keyword') keyword: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.catalog.search(keyword || '', req.miniUser?.id);
    return { code: 200, message: 'ok', data };
  }

  /* ---------------- 订单 ---------------- */

  @Post('orders')
  @UseGuards(MiniAuthGuard)
  async createOrder(@Body() dto: MiniCreateOrderDto, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.orders.create(req.miniUser.id, dto);
    return { code: 201, message: '下单成功', data };
  }

  @Get('orders')
  @UseGuards(MiniAuthGuard)
  async listOrders(@Query('status') status: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.orders.list(req.miniUser.id, status);
    return { code: 200, message: 'ok', data };
  }

  @Get('orders/:id')
  @UseGuards(MiniAuthGuard)
  async orderDetail(@Param('id', ParseIntPipe) id: number, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.orders.detail(req.miniUser.id, id);
    return { code: 200, message: 'ok', data };
  }

  @Post('orders/:id/pay')
  @UseGuards(MiniAuthGuard)
  async pay(@Param('id', ParseIntPipe) id: number, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.orders.pay(req.miniUser.id, id);
    return { code: 200, message: 'ok', data };
  }

  @Post('orders/:id/cancel')
  @UseGuards(MiniAuthGuard)
  async cancel(@Param('id', ParseIntPipe) id: number, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.orders.cancel(req.miniUser.id, id);
    return { code: 200, message: 'ok', data };
  }

  /* ---------------- 用户 ---------------- */

  @Get('user/profile')
  @UseGuards(MiniAuthGuard)
  async profile(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.users.profile(req.miniUser.id);
    if (!data) throw new UnauthorizedException('用户不存在');
    return { code: 200, message: 'ok', data };
  }

  @Put('user/profile')
  @UseGuards(MiniAuthGuard)
  async updateProfile(@Body() dto: MiniUpdateProfileDto, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.users.update(req.miniUser.id, dto);
    return { code: 200, message: '保存成功', data };
  }
  /* ---------------- P2：评价 / 退款 / 投诉 ---------------- */

  @Post('orders/:id/review')
  @UseGuards(MiniAuthGuard)
  async review(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MiniReviewDto,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.p2.review(req.miniUser.id, id, dto);
    return { code: 201, message: '评价成功', data };
  }

  @Get('products/:id/reviews')
  async productReviews(
    @Param('id', ParseIntPipe) id: number,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.p2.listProductReviews(id, Number(page) || 1, Number(pageSize) || 10);
    return { code: 200, message: 'ok', data };
  }

  @Post('orders/:id/refund')
  @UseGuards(MiniAuthGuard)
  async applyRefund(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MiniRefundDto,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.p2.applyRefund(req.miniUser.id, id, dto);
    return { code: 201, message: '退款申请已提交', data };
  }

  @Get('refunds')
  @UseGuards(MiniAuthGuard)
  async myRefunds(@Req() req: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.p2.myRefunds(req.miniUser.id) };
  }

  @Post('complaints')
  @UseGuards(MiniAuthGuard)
  async createComplaint(@Body() dto: MiniComplaintDto, @Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.p2.createComplaint(req.miniUser.id, dto);
    return { code: 201, message: '投诉已提交', data };
  }

  @Get('complaints')
  @UseGuards(MiniAuthGuard)
  async myComplaints(@Req() req: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.p2.myComplaints(req.miniUser.id) };
  }
  /* ---------------- 优惠券 ---------------- */

  @Get('coupons')
  @UseGuards(MiniAuthGuard)
  async couponCenter(@Req() req: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.coupons.center(req.miniUser.id) };
  }

  @Post('coupons/:id/claim')
  @UseGuards(MiniAuthGuard)
  async claimCoupon(@Param('id', ParseIntPipe) id: number, @Req() req: any): Promise<ApiResponse<unknown>> {
    return { code: 201, message: '领取成功', data: await this.coupons.claim(req.miniUser.id, id) };
  }

  @Get('my-coupons')
  @UseGuards(MiniAuthGuard)
  async myCoupons(@Query('status') status: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    return { code: 200, message: 'ok', data: await this.coupons.myCoupons(req.miniUser.id, status) };
  }
}