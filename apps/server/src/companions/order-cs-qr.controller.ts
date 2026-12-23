import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { RolesGuard, Roles } from '../auth/roles.guard';
import { UserRole } from '@chunlv/shared';
import type { ApiResponse } from '@chunlv/shared';
import { PrismaService } from '../prisma/prisma.service';

/**
 * 公众号「点单」页面的客服企业微信二维码管理。
 *
 * 这套二维码和小程序/客户端的个人工作微信无关：这里只存企业微信客服码，
 * 客服换码时在这里换，公众号菜单地址不用动。
 */
@Controller()
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class OrderCsQrController {
  constructor(private readonly prisma: PrismaService) {}

  private studioOf(req: any): string {
    const studioId = req?.user?.studioId;
    if (!studioId) throw new NotFoundException('找不到工作室');
    return studioId;
  }

  private cleanUrl(url?: string): string {
    const value = String(url || '').trim();
    if (!value.startsWith('/uploads/')) throw new NotFoundException('二维码地址不合法');
    return value;
  }

  @Get('order-cs-qrs')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async list(@Req() req: any): Promise<ApiResponse<unknown>> {
    const rows = await this.prisma.orderCsQr.findMany({
      where: { studioId: this.studioOf(req) },
      orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }],
    });
    return { code: 200, message: 'ok', data: rows };
  }

  @Post('order-cs-qrs')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async create(
    @Req() req: any,
    @Body() dto: { name?: string; notice?: string; csUserId?: string; qrCodeUrl?: string; sort?: number },
  ): Promise<ApiResponse<unknown>> {
    const row = await this.prisma.orderCsQr.create({
      data: {
        studioId: this.studioOf(req),
        name: String(dto?.name || '客服').trim() || '客服',
        notice: dto?.notice ? String(dto.notice).trim() : null,
        csUserId: dto?.csUserId || null,
        qrCodeUrl: this.cleanUrl(dto?.qrCodeUrl),
        sort: Number(dto?.sort) || 0,
      },
    });
    return { code: 200, message: 'ok', data: row };
  }

  @Put('order-cs-qrs/:id')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async update(
    @Req() req: any,
    @Param('id') id: string,
    @Body()
    dto: {
      name?: string;
      notice?: string;
      csUserId?: string | null;
      qrCodeUrl?: string;
      enabled?: boolean;
      sort?: number;
    },
  ): Promise<ApiResponse<unknown>> {
    const old = await this.prisma.orderCsQr.findFirst({
      where: { id, studioId: this.studioOf(req) },
    });
    if (!old) throw new NotFoundException('二维码不存在');
    const row = await this.prisma.orderCsQr.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: String(dto.name).trim() || '客服' } : {}),
        ...(dto.notice !== undefined ? { notice: dto.notice ? String(dto.notice).trim() : null } : {}),
        ...(dto.csUserId !== undefined ? { csUserId: dto.csUserId || null } : {}),
        ...(dto.qrCodeUrl !== undefined ? { qrCodeUrl: this.cleanUrl(dto.qrCodeUrl) } : {}),
        ...(dto.enabled !== undefined ? { enabled: !!dto.enabled } : {}),
        ...(dto.sort !== undefined ? { sort: Number(dto.sort) || 0 } : {}),
      },
    });
    return { code: 200, message: 'ok', data: row };
  }

  @Delete('order-cs-qrs/:id')
  @Roles(UserRole.ADMIN, UserRole.OWNER)
  async remove(@Req() req: any, @Param('id') id: string): Promise<ApiResponse<unknown>> {
    const old = await this.prisma.orderCsQr.findFirst({
      where: { id, studioId: this.studioOf(req) },
    });
    if (!old) throw new NotFoundException('二维码不存在');
    await this.prisma.orderCsQr.delete({ where: { id } });
    return { code: 200, message: 'ok', data: { id } };
  }
}
