import { Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import axios from 'axios';
import { createHash } from 'crypto';
import { MiniPrismaService } from './mini-prisma.service';
import { wechatMiniConfig } from './miniapp.env';

export interface MiniLoginResult {
  token: string;
  user: { id: string; nickname: string | null; avatarUrl: string | null };
}

/** 小程序登录：wx.login 的 code → openid → 签自己的 JWT（30 天） */
@Injectable()
export class MiniAuthService {
  private readonly logger = new Logger(MiniAuthService.name);

  constructor(
    private readonly prisma: MiniPrismaService,
    private readonly jwt: JwtService,
  ) {}

  async login(code: string): Promise<MiniLoginResult> {
    const openid = await this.resolveOpenid(code);
    const user = await this.prisma.miniAppUser.upsert({
      where: { openid },
      create: { openid, nickname: '恋屿用户', lastLoginAt: new Date() },
      update: { lastLoginAt: new Date() },
    });
    const token = await this.jwt.signAsync({ sub: user.id, typ: 'mini' }, { expiresIn: '30d' });
    return { token, user: { id: user.id, nickname: user.nickname, avatarUrl: user.avatarUrl } };
  }

  private async resolveOpenid(code: string): Promise<string> {
    const { appId, appSecret } = wechatMiniConfig();
    if (appId && appSecret) {
      try {
        const { data } = await axios.get('https://api.weixin.qq.com/sns/jscode2session', {
          params: { appid: appId, secret: appSecret, js_code: code, grant_type: 'authorization_code' },
          timeout: 8000,
        });
        if (data?.errcode) {
          this.logger.warn(`jscode2session 失败: ${data.errcode} ${data.errmsg}`);
          throw new UnauthorizedException('微信登录失败，请重试');
        }
        if (!data?.openid) throw new UnauthorizedException('微信登录失败：没有拿到 openid');
        return String(data.openid);
      } catch (err: any) {
        if (err instanceof UnauthorizedException) throw err;
        this.logger.error(`调用微信登录接口异常: ${err?.message || err}`);
        throw new ServiceUnavailableException('微信登录服务暂不可用');
      }
    }

    // 没配 AppID/Secret 时：只允许非生产 + 显式开关，用于本地/联调
    if (process.env.NODE_ENV === 'production' && process.env.MINI_DEV_LOGIN !== 'true') {
      throw new ServiceUnavailableException('小程序登录未配置（缺少 WECHAT_MINI_APPID / WECHAT_MINI_SECRET）');
    }
    this.logger.warn('小程序登录走开发兜底 openid（未配置微信 AppID）');
    return `dev_${createHash('sha1').update(String(code || 'anonymous')).digest('hex').slice(0, 24)}`;
  }
}
