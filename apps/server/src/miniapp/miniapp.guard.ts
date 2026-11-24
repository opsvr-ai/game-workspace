import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MiniPrismaService } from './mini-prisma.service';

export interface MiniJwtPayload {
  sub: string;
  typ: 'mini';
}

/**
 * 小程序登录态解析
 *
 * 与员工 JWT 完全隔离：载荷必须带 typ: 'mini'，且 sub 指向 MiniAppUser。
 * 员工令牌即使签名正确也进不来（没有 typ 字段直接拒），避免两边权限串味。
 */
abstract class MiniTokenResolver {
  constructor(
    protected readonly jwt: JwtService,
    protected readonly prisma: MiniPrismaService,
  ) {}

  protected extractToken(req: any): string {
    const header = String(req?.headers?.authorization || '');
    return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  }

  protected async resolveUser(req: any) {
    const token = this.extractToken(req);
    if (!token) return null;
    let payload: MiniJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<MiniJwtPayload>(token);
    } catch {
      return null;
    }
    if (!payload || payload.typ !== 'mini' || !payload.sub) return null;
    const user = await this.prisma.miniAppUser.findUnique({ where: { id: payload.sub } });
    return user || null;
  }
}

/** 必须登录：订单、支付、收藏、改资料 */
@Injectable()
export class MiniAuthGuard extends MiniTokenResolver implements CanActivate {
  // 显式构造器：否则 Nest 拿不到 design:paramtypes，会注入 undefined（踩过）
  constructor(jwt: JwtService, prisma: MiniPrismaService) {
    super(jwt, prisma);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const user = await this.resolveUser(req);
    if (!user) throw new UnauthorizedException('登录已过期，请重新进入小程序');
    req.miniUser = user;
    return true;
  }
}

/** 可选登录：首页 / 列表 / 详情（有 token 就带收藏状态，没 token 也能看） */
@Injectable()
export class OptionalMiniAuthGuard extends MiniTokenResolver implements CanActivate {
  constructor(jwt: JwtService, prisma: MiniPrismaService) {
    super(jwt, prisma);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    req.miniUser = (await this.resolveUser(req)) || null;
    return true;
  }
}
