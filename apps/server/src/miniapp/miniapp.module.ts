import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MiniPrismaService } from './mini-prisma.service';
import { OrdersModule } from '../orders/orders.module';
import { MiniappController } from './miniapp.controller';
import { MiniappAdminController } from './miniapp-admin.controller';
import { MiniAuthService } from './miniapp-auth.service';
import { MiniCatalogService } from './miniapp-catalog.service';
import { MiniOrderService } from './miniapp-order.service';
import { MiniUserService } from './miniapp-user.service';
import { MiniAdminService } from './miniapp-admin.service';
import { MiniP2Service } from './miniapp-p2.service';
import { MiniInternalService } from './miniapp-internal.service';
import { MiniCouponService } from './miniapp-coupon.service';
import { MiniAuthGuard, OptionalMiniAuthGuard } from './miniapp.guard';

/**
 * 小程序（C 端）模块
 *
 * 独立 JWT：与员工侧共用 JWT_SECRET，但载荷带 typ='mini'，两个方向互不认。
 * 独立表：MiniAppUser / MiniConfig / MiniProduct / MiniProductSku / MiniFavorite / MiniOrder，
 * 不动现有员工侧任何表。
 */
@Module({
  imports: [
    OrdersModule,
    JwtModule.register({
      secret:
        process.env.JWT_SECRET ??
        (() => {
          throw new Error('FATAL: JWT_SECRET environment variable is not set');
        })(),
      signOptions: { expiresIn: '30d' },
    }),
  ],
  controllers: [MiniappController, MiniappAdminController],
  providers: [
    MiniPrismaService,
    MiniAuthService,
    MiniCatalogService,
    MiniOrderService,
    MiniUserService,
    MiniAdminService,
    MiniP2Service,
    MiniInternalService,
    MiniCouponService,
    MiniAuthGuard,
    OptionalMiniAuthGuard,
  ],
})
export class MiniappModule {}
