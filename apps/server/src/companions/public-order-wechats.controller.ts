import { Controller, Get, Query } from '@nestjs/common';
import type { ApiResponse } from '@chunlv/shared';
import { PrismaService } from '../prisma/prisma.service';

/**
 * 公众号「点单」H5 的公开接口：返回客服企业微信二维码。
 *
 * 这里的二维码来自 OrderCsQr（企业微信客服码），不读取陪玩管理客户端里的个人工作微信。
 * 绑定了客服的二维码按考勤过滤：当天已上班（loginAt 有值、logoutAt 为空）才展示；
 * 没绑定客服的二维码视为常驻展示。
 */
@Controller()
export class PublicOrderWechatsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('public/order-wechats')
  async list(@Query('studioId') studioId?: string): Promise<ApiResponse<unknown>> {
    const qrs = await this.prisma.orderCsQr.findMany({
      where: { enabled: true, ...(studioId ? { studioId } : {}) },
      orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, name: true, notice: true, csUserId: true, qrCodeUrl: true, studioId: true },
    });
    if (!qrs.length) return { code: 200, message: 'ok', data: [] };

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const attendance = await this.prisma.staffAttendance.findMany({
      where: {
        date: today,
        loginAt: { not: null },
        logoutAt: null,
        ...(studioId ? { userId: { in: (await this.prisma.user.findMany({ where: { studioId }, select: { id: true } })).map((u) => u.id) } } : {}),
      },
      select: { userId: true },
    });
    const onDuty = new Set(attendance.map((a) => a.userId));

    const visible = qrs.filter((q) => !q.csUserId || onDuty.has(q.csUserId));
    if (!visible.length) return { code: 200, message: 'ok', data: [] };

    return {
      code: 200,
      message: 'ok',
      data: visible.map((q) => ({
        id: q.id,
        notice: q.notice || '',
        qrCodeUrl: q.qrCodeUrl,
      })),
    };
  }
}
