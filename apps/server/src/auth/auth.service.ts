import { Injectable, UnauthorizedException, ForbiddenException, BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { WsGateway } from '../ws/ws.gateway';
import { assertCanManage } from '../common/role-hierarchy';
import { actorOfStudio, scopeWhere } from '../common/scope';
import {
  isResignedUser,
  pendingReviewWhere,
  RESIGNED_LOGIN_MESSAGE,
} from '../common/offboarding';
import { LoginDto } from './dto/login.dto';
import type { UserInfo, LoginResponse } from '@chunlv/shared';
import { UserRole } from '@chunlv/shared';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly wsGateway: WsGateway,
  ) {}

  async login(dto: LoginDto): Promise<LoginResponse> {
    const user = await this.prisma.user.findUnique({
      where: { username: dto.username },
      include: {
        companion: { select: { id: true, reviewStatus: true, isResigned: true } },
        studio: { select: { name: true, displayName: true, type: true } },
        csProfile: { select: { csGroup: true } },
      },
    });

    if (!user) {
      throw new UnauthorizedException('用户名或密码错误');
    }

    const passwordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordValid) {
      throw new UnauthorizedException('用户名或密码错误');
    }

    // 已离职账号（陪玩 / 客服 / 店长通用）不允许登录，避免离职后仍可进入系统。
    if (isResignedUser(user)) {
      throw new ForbiddenException(RESIGNED_LOGIN_MESSAGE);
    }

    // 审核双系统同步兜底：如果陪玩审核已通过但账号未授权，自动补授权，避免“审核过了还登录不了”
    if (user.role === UserRole.COMPANION && user.companion?.reviewStatus === 'APPROVED' && !user.isAuthorized) {
      await this.prisma.user.update({ where: { id: user.id }, data: { isAuthorized: true } });
      user.isAuthorized = true;
    }

    const rolesRequiringAuth: UserRole[] = [UserRole.CS, UserRole.COMPANION, UserRole.ADMIN];
    if (rolesRequiringAuth.includes(user.role as UserRole) && !user.isAuthorized) {
      throw new ForbiddenException('账号尚未通过审核，请联系管理员');
    }

    // 单点登录（老板 2026-10-30 定稿）：所有账号都只能一台电脑在线。
    // 新电脑登录 sessionVersion +1，并踢掉旧连接；旧电脑下一次请求 401，
    // 前端提示「已在别处登录」并回登录页。
    let sessionVersion = user.sessionVersion;
    {
      const bumped = await this.prisma.user.update({
        where: { id: user.id },
        data: { sessionVersion: { increment: 1 } },
        select: { sessionVersion: true },
      });
      sessionVersion = bumped.sessionVersion;
      // 已经连着的旧连接也要断掉，否则被顶掉的那台还能收实时消息 / 弹窗。
      try {
        this.wsGateway.kickUser(user.id);
      } catch { /* 跳号才会走这里，不能影响登录 */ }
    }

    const payload: JwtPayload = {
      sub: user.id,
      username: user.username,
      role: user.role as UserRole,
      studioId: user.studioId,
      companionId: user.companion?.id,
      isAuthorized: user.isAuthorized,
      sv: sessionVersion,
    };

    const accessToken = this.jwtService.sign(payload, {
      secret: process.env.JWT_SECRET,
      expiresIn: '15m',
    });

    const refreshToken = this.jwtService.sign(payload, {
      secret: process.env.JWT_REFRESH_SECRET,
      // 陪玩端是“一人一台机器”的常驻客户端：refresh token 给到 10 年，
      // 只要机器没主动退出/没被离职，就不会因为 7 天过期掉回登录页。
      expiresIn: user.role === UserRole.COMPANION ? '3650d' : '7d',
    });

    // Include pending count for OWNER/ADMIN
    let pendingReviewCount = 0;
    if (user.role === 'OWNER' || user.role === 'ADMIN') {
      if (user.role === 'ADMIN' && user.studioId) {
        pendingReviewCount = await this.prisma.user.count({
          where: { ...pendingReviewWhere(), ...scopeWhere(actorOfStudio(user.studioId, 'ADMIN')) },
        });
      } else {
        pendingReviewCount = await this.prisma.user.count({ where: pendingReviewWhere() });
      }
    }

    const userInfo: UserInfo = {
      id: user.id,
      username: user.username,
      role: user.role as UserRole,
      studioId: user.studioId,
      studioName: user.studio?.displayName || user.studio?.name || null,
      studioType: user.studio?.type || null,
      companionId: user.companion?.id,
      displayName: user.displayName,
      avatar: user.avatar,
      pendingReviewCount,
      csGroup:
        user.role === 'CS' && user.studio?.type === 'RENTAL'
          ? ((user as any).csProfile?.csGroup === 'LEAD' ||
              (user as any).csProfile?.csGroup === 'DISPATCH' ||
              (user as any).csProfile?.csGroup === 'BOTH'
              ? ((user as any).csProfile?.csGroup as 'LEAD' | 'DISPATCH' | 'BOTH')
              : null)
          : null,
    };

    // 记录软件登录时间：只记最近一次登录，用于看板区分「开机 / 登录软件 / 上线」。
    await this.recordCompanionLogin(user);

    return {
      accessToken,
      refreshToken,
      user: userInfo,
    };
  }

  /**
   * 老板端「代登录」：不修改任何人的密码，直接签发一张 10 分钟的目标账号令牌。
   * 只允许 OWNER；写审计记录；不返回 refreshToken，过期自动失效。
   */
  async impersonate(targetUserId: string, actor: { id: string; username: string; role: string }) {
    if (actor.role !== UserRole.OWNER) throw new ForbiddenException('只有老板可以代登录');
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      include: { companion: { select: { id: true, isResigned: true } } },
    });
    if (!target) throw new NotFoundException('用户不存在');
    if (target.role === UserRole.OWNER) throw new ForbiddenException('不能代登录老板账号');
    if (isResignedUser(target)) throw new ForbiddenException('该账号已离职，不能代登录');

    const payload: JwtPayload = {
      sub: target.id,
      username: target.username,
      role: target.role as UserRole,
      studioId: target.studioId,
      companionId: target.companion?.id,
      isAuthorized: target.isAuthorized,
      sv: target.sessionVersion,
      imp: { by: actor.id, name: actor.username, at: Date.now() },
    };
    const accessToken = this.jwtService.sign(payload, {
      secret: process.env.JWT_SECRET,
      expiresIn: '10m',
    });
    const user = await this.getMe(target.id);
    const auditKey = `audit.impersonate.${Date.now()}.${Math.random().toString(36).slice(2, 10)}`;
    await this.prisma.systemConfig
      .create({
        data: {
          key: auditKey,
          value: {
            at: new Date().toISOString(),
            actorId: actor.id,
            actorName: actor.username,
            targetId: target.id,
            targetName: target.username,
            targetRole: target.role,
          },
        },
      })
      .catch(() => {});
    return { accessToken, user, expiresInSec: 600 };
  }

  async refresh(token: string): Promise<{ accessToken: string; refreshToken: string }> {
    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify<JwtPayload>(token, {
        secret: process.env.JWT_REFRESH_SECRET,
      });
    } catch {
      throw new UnauthorizedException('refreshToken 无效或已过期');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { companion: { select: { id: true, reviewStatus: true, isResigned: true } } },
    });

    if (!user) {
      throw new UnauthorizedException('用户不存在');
    }

    // 已离职账号（陪玩 / 客服 / 店长通用）不允许刷新登录态。
    if (isResignedUser(user)) {
      throw new ForbiddenException(RESIGNED_LOGIN_MESSAGE);
    }

    // 单点登录（老板 2026-10-01）：refreshToken 里带着登录时的号码，
    // 对不上就是已经被别的电脑顶掉了 —— 不能再续，也不能反过来把新的那台顶掉。
    if (typeof payload.sv === 'number' && payload.sv !== user.sessionVersion) {
      throw new UnauthorizedException({
        message: '该账号已在别的电脑上登录，请重新登录',
        reason: 'SESSION_REPLACED',
      });
    }

    if (user.role === UserRole.COMPANION && user.companion?.reviewStatus === 'APPROVED' && !user.isAuthorized) {
      await this.prisma.user.update({ where: { id: user.id }, data: { isAuthorized: true } });
      user.isAuthorized = true;
    }

    const rolesRequiringAuth: UserRole[] = [UserRole.CS, UserRole.COMPANION, UserRole.ADMIN];
    if (rolesRequiringAuth.includes(user.role as UserRole) && !user.isAuthorized) {
      throw new ForbiddenException('账号尚未通过审核或已被禁用');
    }

    const newPayload: JwtPayload = {
      sub: user.id,
      username: user.username,
      role: user.role as UserRole,
      studioId: user.studioId,
      companionId: user.companion?.id,
      isAuthorized: user.isAuthorized,
      // 续期不会 +1，只把当前号码带下去，否则自己把自己顶掉。
      sv: user.sessionVersion,
    };

    const accessToken = this.jwtService.sign(newPayload, {
      secret: process.env.JWT_SECRET,
      expiresIn: '15m',
    });

    const refreshToken = this.jwtService.sign(newPayload, {
      secret: process.env.JWT_REFRESH_SECRET,
      expiresIn: user.role === UserRole.COMPANION ? '3650d' : '7d',
    });

    return { accessToken, refreshToken };
  }

  async getMe(userId: string): Promise<UserInfo> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        companion: { select: { id: true, isResigned: true } },
        studio: { select: { name: true, displayName: true, type: true } },
      },
    });
    if (!user) throw new UnauthorizedException('用户不存在');
    if (isResignedUser(user)) {
      throw new UnauthorizedException('该账号已离职');
    }
    // Include pending review count for OWNER/ADMIN
    let pendingReviewCount = 0;
    if (user.role === 'OWNER' || user.role === 'ADMIN') {
      if (user.role === 'ADMIN' && user.studioId) {
        pendingReviewCount = await this.prisma.user.count({
          where: { ...pendingReviewWhere(), ...scopeWhere(actorOfStudio(user.studioId, 'ADMIN')) },
        });
      } else {
        pendingReviewCount = await this.prisma.user.count({ where: pendingReviewWhere() });
      }
    }
    return {
      id: user.id,
      username: user.username,
      role: user.role as UserRole,
      studioId: user.studioId,
      studioName: user.studio?.displayName || user.studio?.name || null,
      companionId: user.companion?.id,
      displayName: user.displayName,
      avatar: user.avatar,
      pendingReviewCount,
    };
  }

  async authorizeUser(userId: string, reviewerStudioId?: string, reviewerRole?: string): Promise<void> {
    if (reviewerRole && reviewerRole !== 'OWNER') {
      const target = await this.prisma.user.findUnique({ where: { id: userId }, select: { studioId: true, role: true } });
      if (!target) throw new ForbiddenException('用户不存在');
      assertCanManage(reviewerRole, target.role, reviewerStudioId, target.studioId);
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { isAuthorized: true },
    });
    // Also update companion reviewStatus if exists (unify dual approval systems)
    const companion = await this.prisma.companion.findUnique({ where: { userId }, select: { id: true } });
    if (companion) {
      await this.prisma.companion.update({
        where: { userId },
        data: { reviewStatus: 'APPROVED' },
      });
    }
    // Notify the user their registration was approved
    this.wsGateway.notifyUser(userId, 'user:authorized', {
      message: '您的注册申请已通过审核，请重新登录',
    });
  }

  async rejectUser(userId: string, reason: string, reviewerStudioId?: string, reviewerRole?: string, reviewerId?: string): Promise<void> {
    const targetUser = await this.prisma.user.findUnique({ where: { id: userId }, select: { studioId: true, role: true, username: true } });
    if (!targetUser) throw new ForbiddenException('用户不存在');
    if (reviewerRole && reviewerRole !== 'OWNER') {
      assertCanManage(reviewerRole, targetUser.role, reviewerStudioId, targetUser.studioId);
    }
    // 老板 2026-10-27：审核「拒绝」不能删账号。以前这是给新注册垃圾账号收尾用的，
    // 但已通过的人被退回待审核后再点拒绝，会把真实员工、订单、客户关联一起删掉。
    // 现在只撤销授权并记录驳回原因，账号和数据都保留；要删人走「离职/员工删除」明确入口。
    await this.prisma.user.update({ where: { id: userId }, data: { isAuthorized: false } }).catch(() => {});
    await this.prisma.companion.updateMany({
      where: { userId },
      data: {
        reviewStatus: 'REJECTED',
        reviewNote: reason || null,
        reviewedAt: new Date(),
        ...(reviewerId ? { reviewedById: reviewerId } : {}),
      },
    }).catch(() => {});
    // 驳回后把旧用户名归档，释放原用户名，允许本人重新注册并重传身份证；
    // 原账号/订单/客户仍保留在归档账号下，不删业务数据。
    if (targetUser.username && !/_已驳回_\d+$/.test(targetUser.username)) {
      const archived = `${targetUser.username}_已驳回_${Date.now()}`.slice(0, 60);
      await this.prisma.user.update({ where: { id: userId }, data: { username: archived } }).catch(() => {});
    }
    // 身份证号也被归档账号占着时，重新注册仍会提示「已注册」；归档时清掉证件信息。
    await this.prisma.companion.updateMany({
      where: { userId },
      data: { idNumber: null, idCardFront: null, idCardBack: null },
    }).catch(() => {});
    await this.prisma.user.update({
      where: { id: userId },
      data: { idNumber: null, idCardFront: null, idCardBack: null },
    }).catch(() => {});
    this.wsGateway.notifyUser(userId, 'user:rejected', {
      message: `您的实名审核未通过${reason ? '：' + reason : ''}，资料已保留，请重新提交`,
    });
  }

  async changePassword(userId: string, oldPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('用户不存在');
    const valid = await bcrypt.compare(oldPassword, user.passwordHash);
    if (!valid) throw new BadRequestException('旧密码错误');
    const passwordHash = await bcrypt.hash(newPassword, 10);
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash } });
  }

  /**
   * 客户端管理员密码（退出 / 锁屏）统一由服务端下发，一台电脑改完全店生效。
   * 存 SHA-256，不下发明文。
   */
  private clientAdminHash(password: string): string {
    return createHash('sha256').update(String(password || '')).digest('hex');
  }

  /**
   * 历史脏数据兼容：以前保存时用了 JSON.stringify，配置里存成了
   * `"abc..."`（带外层引号）。旧逻辑拿它和裸 hash 比较永远不相等，
   * 表现就是「输对管理员密码也退不出去 / 改不了密码」。
   * 读取和比较时统一剥掉外层引号。
   */
  private normalizeClientAdminHash(value: unknown): string {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === 'string') return parsed.trim();
      } catch {
        /* 不是合法 JSON 字符串就按下面兜底 */
      }
    }
    return raw.replace(/^"+|"+$/g, '').trim();
  }

  private clientAdminConfigKey(studioId?: string | null): string {
    return `client.admin_password_hash.${studioId || 'global'}`;
  }

  async getClientAdminPasswordHash(studioId?: string | null): Promise<string> {
    const row = await this.prisma.systemConfig
      .findUnique({ where: { key: this.clientAdminConfigKey(studioId) } })
      .catch(() => null);
    let value = this.normalizeClientAdminHash(row?.value);
    // 老板账号没有 studioId：他改的是全店默认，店长没单独设置时必须继承这个值，
    // 否则老板改完、客户端仍读 123456。
    if (!value) {
      const globalRow = await this.prisma.systemConfig
        .findUnique({ where: { key: 'client.admin_password_hash' } })
        .catch(() => null);
      value = this.normalizeClientAdminHash(globalRow?.value);
    }
    return value || this.clientAdminHash('123456');
  }

  async setClientAdminPassword(studioId: string | null | undefined, oldPassword: string, newPassword: string): Promise<void> {
    if (!newPassword || newPassword.length < 4) throw new BadRequestException('新密码至少 4 位');
    const current = await this.getClientAdminPasswordHash(studioId);
    if (current !== this.clientAdminHash(oldPassword)) throw new BadRequestException('旧管理员密码错误');
    const hash = this.clientAdminHash(newPassword);
    const keys = [this.clientAdminConfigKey(studioId)];
    // OWNER（studioId 为空）同时写旧全局键，兼容老客户端。
    if (!studioId) keys.push('client.admin_password_hash');
    for (const key of keys) {
      await this.prisma.systemConfig.upsert({
        where: { key },
        create: { key, value: hash },
        update: { value: hash },
      });
    }
  }

  /** 店长 / 老板忘记旧密码时直接重设（必须已经用店长 / 老板账号登录）。 */
  async resetClientAdminPassword(studioId: string | null | undefined, newPassword: string): Promise<void> {
    if (!newPassword || newPassword.length < 4) throw new BadRequestException('新密码至少 4 位');
    const hash = this.clientAdminHash(newPassword);
    const keys = [this.clientAdminConfigKey(studioId)];
    if (!studioId) keys.push('client.admin_password_hash');
    for (const key of keys) {
      await this.prisma.systemConfig.upsert({
        where: { key },
        create: { key, value: hash },
        update: { value: hash },
      });
    }
  }
  async resetPasswordByIdNumber(username: string, idNumber: string, newPassword: string): Promise<void> {
    if (!username?.trim() || !idNumber?.trim() || !newPassword?.trim()) {
      throw new BadRequestException('用户名、身份证号和新密码均不能为空');
    }
    if (newPassword.length < 6) {
      throw new BadRequestException('新密码至少6位');
    }

    const user = await this.prisma.user.findUnique({
      where: { username: username.trim() },
      include: { companion: { select: { idNumber: true } } },
    });
    if (!user) {
      throw new BadRequestException('未找到该账号，请确认登录姓名');
    }

    const stored = (user.idNumber || user.companion?.idNumber || '').trim().toUpperCase();
    const input = idNumber.trim().toUpperCase();
    if (!stored) {
      throw new BadRequestException('该账号未登记身份证号，请联系管理员重置密码');
    }
    if (stored !== input) {
      throw new BadRequestException('身份证号验证不通过');
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });
  }

  async updateProfile(userId: string, displayName?: string) {
    const data: any = {};
    if (displayName !== undefined) data.displayName = displayName;
    return this.prisma.user.update({ where: { id: userId }, data });
  }

  async updateAvatar(userId: string, filename: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { avatar: filename },
    });
  }

  async getCustomEmojis(userId: string): Promise<string[]> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { customEmojis: true },
    });
    return (user?.customEmojis as string[]) ?? [];
  }

  async updateCustomEmojis(userId: string, emojis: string[]): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { customEmojis: emojis },
    });
  }

  async verifySecondPassword(userId: string, password: string): Promise<{ secondToken: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.secondPasswordHash) {
      throw new UnauthorizedException('未设置二次密码');
    }

    const valid = await bcrypt.compare(password, user.secondPasswordHash);
    if (!valid) {
      throw new UnauthorizedException('二次密码错误');
    }

    const secondToken = this.jwtService.sign(
      { sub: user.id, secondVerified: true },
      {
        secret: process.env.JWT_SECRET,
        expiresIn: '5m',
      },
    );

    return { secondToken };
  }

  /**
   * 陪玩端登录成功时记录「最近一次软件登录时间」。
   *
   * 以前 `CompanionTimeLog` 只能算出第一次状态上报（上线），无法区分电脑开机和软件登录。
   * 这里写到 SystemConfig（不需要改表结构），key = companion.lastLogin.<companionId>。
   * 只保留最近一次，不写登录历史；看板读取后显示「软件登录 HH:mm」。
   */
  private async recordCompanionLogin(user: any): Promise<void> {
    const companionId = user?.companion?.id;
    if (!companionId || user.role !== UserRole.COMPANION) return;
    const key = `companion.lastLogin.${companionId}`;
    const value = {
      at: new Date().toISOString(),
      userId: user.id,
      username: user.username,
    };
    try {
      await this.prisma.systemConfig.upsert({
        where: { key },
        create: { key, value },
        update: { value },
      });
    } catch {
      // 登录成功不受登录时间记录影响
    }
  }
}

export interface JwtPayload {
  sub: string;
  username: string;
  role: UserRole;
  studioId: string | null;
  companionId?: string;
  isAuthorized?: boolean;
  /** 单点登录号码（老板 2026-10-01）：对不上 User.sessionVersion 就是被顶掉了。老令牌没有这个字段。 */
  sv?: number;
  /** 老板代登录标记：by=老板用户 id，name=老板用户名，at=签发时间。 */
  imp?: { by: string; name: string; at: number };
}

/**
 * 2026-10-30 老板定稿：所有账号（含陪玩）都只能一台电脑在线；
 * 新电脑登录会顶掉旧电脑。
 */
