import { Injectable } from '@nestjs/common';
import { MiniPrismaService } from './mini-prisma.service';
import { MiniUpdateProfileDto } from './dto/miniapp.dto';

/** 小程序用户资料 + 订单角标 */
@Injectable()
export class MiniUserService {
  constructor(private readonly prisma: MiniPrismaService) {}

  async profile(userId: string) {
    const [user, pending, active, done] = await this.prisma.$transaction([
      this.prisma.miniAppUser.findUnique({ where: { id: userId } }),
      this.prisma.miniOrder.count({ where: { userId, status: 'PENDING_PAY' } }),
      this.prisma.miniOrder.count({
        where: { userId, status: { in: ['PAID', 'DISPATCHED', 'IN_SERVICE'] } },
      }),
      this.prisma.miniOrder.count({ where: { userId, status: 'DONE' } }),
    ]);
    if (!user) return null;
    return {
      id: user.id,
      nickname: user.nickname || '蠢驴用户',
      avatarUrl: user.avatarUrl || '',
      phone: user.phone || '',
      level: '',
      coupon: 0,
      balance: 0,
      order_count: { pending, active, done },
    };
  }

  async update(userId: string, dto: MiniUpdateProfileDto) {
    const data: any = {};
    if (typeof dto.nickname === 'string' && dto.nickname.trim()) data.nickname = dto.nickname.trim();
    if (typeof dto.avatarUrl === 'string') data.avatarUrl = dto.avatarUrl;
    if (!Object.keys(data).length) return this.profile(userId);
    await this.prisma.miniAppUser.update({ where: { id: userId }, data });
    return this.profile(userId);
  }
}
