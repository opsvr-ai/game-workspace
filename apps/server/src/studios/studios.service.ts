// craftsman-ignore: TS001,TS003
import { Injectable, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { assertCanManage } from '../common/role-hierarchy';
import { actorOfStudio, scopeWhere } from '../common/scope';
import * as bcrypt from 'bcryptjs';
import { currentBusinessDayRange } from '../common/business-day';

@Injectable()
export class StudiosService {
  constructor(private prisma: PrismaService) {}

  async listPublic() {
    return this.prisma.studio.findMany({
      select: { id: true, name: true, type: true },
      orderBy: { name: 'asc' },
    });
  }

  // 直接新增一个线上俱乐部（RENTAL 工作室）并自动桥接到指定工作室。
  // 老板账号没有固定工作室，必须显式指定桥接目标；先校验再建，避免建到一半留下孤儿工作室。
  async createOnlineClub(ownerStudioId: string, name: string, displayName?: string) {
    if (!name || !name.trim()) throw new ForbiddenException('请填写线上俱乐部名称');
    if (!ownerStudioId) throw new ForbiddenException('请先选择要桥接的工作室');
    const target = await this.prisma.studio.findUnique({ where: { id: ownerStudioId }, select: { id: true } });
    if (!target) throw new ForbiddenException('要桥接的工作室不存在');
    const allFunctions = ['ORDERS', 'POOL', 'CUSTOMERS', 'BILLING', 'KPI'];
    return this.prisma.$transaction(async (tx) => {
      const onlineClub = await tx.studio.create({
        data: { name: name.trim(), type: 'RENTAL', displayName: displayName?.trim() || null, splitMode: 'FIXED' },
      });
      const [a, b] = [ownerStudioId, onlineClub.id].sort();
      await tx.studioBridge.create({
        data: {
          studioAId: a,
          studioBId: b,
          proposedBy: ownerStudioId,
          status: 'ACTIVE',
          acceptedAt: new Date(),
          permissions: {
            create: allFunctions.map((f) => ({ function: f, acceptedA: true, acceptedB: true })),
          },
        },
      });
      return onlineClub;
    });
  }

  async createInviteToken(token: string, ownerUserId: string) {
    await this.prisma.systemConfig.create({
      data: {
        key: `invite.${token}`,
        value: JSON.stringify({ ownerUserId, createdAt: new Date().toISOString(), used: false }),
      },
    });
  }

  // 邀请注册：合作伙伴/租客自行填写工作室名+店长账号密码，自动创建并桥接到主工作室
  async registerViaInvite(
    token: string,
    studioName: string,
    managerUsername: string,
    managerPassword: string,
    managerDisplayName?: string,
    address?: string,
    managerIdCardFront?: string | null,
    managerIdCardBack?: string | null,
  ) {
    const inviteCfg = await this.prisma.systemConfig.findUnique({ where: { key: `invite.${token}` } });
    if (!inviteCfg) throw new ForbiddenException('邀请链接无效');
    const invite = (inviteCfg.value as any) || {};
    if (invite.used) throw new ForbiddenException('邀请链接已被使用');

    const passwordHash = await bcrypt.hash(managerPassword, 10);
    const result = await this.prisma.$transaction(async (tx) => {
      const studio = await tx.studio.create({
        data: { name: studioName.trim(), type: 'DIRECT', splitMode: 'TIERED', address: address?.trim() || null },
      });
      const manager = await tx.user.create({
        data: {
          username: managerUsername.trim(),
          passwordHash,
          role: 'ADMIN',
          studioId: studio.id,
          isAuthorized: true,
          displayName: managerDisplayName?.trim() || null,
          // 店长的身份证正反面（老板 2026-10-10：开工作室也要传，缺一张进不来）。
          // 以前这里连字段都没有，自助开出来的店长在「实名审核」里是一片空白。
          idCardFront: managerIdCardFront ?? null,
          idCardBack: managerIdCardBack ?? null,
        },
      });
      return { studio, manager };
    });

    await this.prisma.systemConfig.update({
      where: { key: `invite.${token}` },
      data: { value: JSON.stringify({ ...invite, used: true, usedAt: new Date().toISOString() }) },
    });

    return { studioId: result.studio.id, username: result.manager.username };
  }

  async listOnlineClubs(studioId: string) {
    if (!studioId) return [];
    const bridges = await this.prisma.studioBridge.findMany({
      where: { status: 'ACTIVE', OR: [{ studioAId: studioId }, { studioBId: studioId }] },
      include: {
        studioA: { select: { id: true, name: true, displayName: true, type: true } },
        studioB: { select: { id: true, name: true, displayName: true, type: true } },
      },
    });
    const clubs: Array<{ id: string; name: string; displayName?: string | null; type: string }> = [];
    for (const b of bridges) {
      const other = b.studioAId === studioId ? b.studioB : b.studioA;
      if (other && other.type === 'RENTAL') {
        clubs.push({ id: other.id, name: other.name, displayName: other.displayName, type: other.type });
      }
    }
    return clubs;
  }

  async findAll() {
    return this.prisma.studio.findMany({
      include: {
        _count: { select: { users: true, companions: true } },
        users: { select: { id: true, username: true, role: true, displayName: true, realName: true, phone: true, idNumber: true, address: true, leaseContractUrl: true, createdAt: true }, take: 10, orderBy: { createdAt: 'desc' } },
      },
    });
  }

  async create(
    name: string,
    type: string,
    managerUsername: string,
    managerPassword: string,
    managerDisplayName?: string,
    splitMode?: string,
    address?: string,
    leaseContractUrl?: string,
  ) {
    const passwordHash = await bcrypt.hash(managerPassword, 10);
    return this.prisma.$transaction(async (tx) => {
      const studio = await tx.studio.create({ data: { name, type, splitMode: splitMode ?? 'TIERED', address, leaseContractUrl } });
      await tx.user.create({
        data: {
          username: managerUsername,
          passwordHash,
          role: 'ADMIN',
          studioId: studio.id,
          isAuthorized: true,
          displayName: managerDisplayName ?? null,
        },
      });
      return studio;
    });
  }

  async update(id: string, name?: string, type?: string, splitMode?: string, address?: string, displayName?: string, logoUrl?: string) {
    const data: any = {};
    if (name !== undefined) data.name = name;
    if (type !== undefined) data.type = type;
    if (splitMode !== undefined) data.splitMode = splitMode;
    if (address !== undefined) data.address = address;
    if (displayName !== undefined) data.displayName = displayName;
    if (logoUrl !== undefined) data.logoUrl = logoUrl;
    return this.prisma.studio.update({ where: { id }, data });
  }

  async getEmployees(studioId?: string, studioType?: string, roleFilter?: string) {
    const where: any = { role: { not: 'OWNER' } };
    // 统一作用域：老板（不传店）看全部，传了店只看那家店（老代码 `if (studioId)` 同口径）
    if (studioId) Object.assign(where, scopeWhere(actorOfStudio(studioId)));
    if (roleFilter) where.role = roleFilter;
    if (studioType) {
      where.studio = { type: studioType };
    }
    const users = await this.prisma.user.findMany({
      where,
      select: {
        id: true,
        username: true,
        role: true,
        studioId: true,
        isAuthorized: true,
        resignedAt: true,
        createdAt: true,
        displayName: true,
        realName: true,
        idNumber: true,
        phone: true,
        idCardFront: true,
        idCardBack: true,
        address: true,
        leaseContractUrl: true,
        studio: { select: { id: true, name: true, type: true } },
        companion: { select: { id: true, status: true, monthlyRevenue: true, deposit: true, balance: true, frozen: true, games: true, billingCode: true, realName: true, idNumber: true, phone: true, idCardFront: true, idCardBack: true, isResigned: true, isSeniorStaff: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Add today's order counts per companion（营业日 12:00 至次日 12:00）
    const { start: todayStart, end: todayEnd } = currentBusinessDayRange();
    const companionIds = users.filter((u: any) => u.companion?.id).map((u: any) => u.companion!.id);
    if (companionIds.length > 0) {
      const todayOrders = await this.prisma.order.groupBy({
        by: ['companionId'],
        where: { companionId: { in: companionIds }, createdAt: { gte: todayStart, lt: todayEnd }, status: { not: 'CANCELLED' } },
        _count: { id: true },
      });
      const counts = new Map(todayOrders.map((o: any) => [o.companionId, o._count.id]));
      // Add budan counts
      const budanData = await this.prisma.order.findMany({
        where: { companionId: { in: companionIds }, createdAt: { gte: todayStart, lt: todayEnd } },
        select: { companionId: true, customFields: true, notes: true },
      });
      const budanCounts = new Map<string, number>();
      budanData.forEach((o: any) => {
        if ((o.customFields as any)?.deltaNote?.includes('补单') || o.notes?.includes('补单')) {
          budanCounts.set(o.companionId!, (budanCounts.get(o.companionId!) || 0) + 1);
        }
      });
      users.forEach((u: any) => {
        if (u.companion) u.companion.todayOrderCount = (counts.get(u.companion.id) || 0) + (budanCounts.get(u.companion.id) || 0);
      });
    }

    return users;
  }

  async createEmployee(studioId: string, dto: { username: string; password: string; role: string }) {
    const passwordHash = await bcrypt.hash(dto.password, 10);
    return this.prisma.user.create({
      data: {
        username: dto.username,
        passwordHash,
        role: dto.role,
        studioId,
        isAuthorized: true, // 老板创建的账号直接授权
        companion: dto.role === 'COMPANION'
          ? { create: { studioId, billingCode: `Z${Date.now().toString(36).toUpperCase()}` } }
          : undefined,
      },
    });
  }

  async resetPassword(userId: string, newPassword: string, adminStudioId?: string, adminRole?: string) {
    if (adminRole && adminRole !== 'OWNER') {
      const target = await this.prisma.user.findUnique({ where: { id: userId }, select: { studioId: true, role: true } });
      if (!target) throw new ForbiddenException('用户不存在');
      assertCanManage(adminRole, target.role, adminStudioId, target.studioId);
    }
    const passwordHash = await bcrypt.hash(newPassword, 10);
    return this.prisma.user.update({ where: { id: userId }, data: { passwordHash } });
  }

  async delete(id: string) {
    return this.prisma.$transaction(async (tx) => {
      // Delete all related records in dependency order
      const companionIds = (await tx.companion.findMany({ where: { studioId: id }, select: { id: true } })).map((c: { id: string }) => c.id);
      await tx.processKillLog.deleteMany({ where: { companionId: { in: companionIds } } });
      await tx.companionProcessReport.deleteMany({ where: { companionId: { in: companionIds } } });
      await tx.companionStatusBlacklist.deleteMany({ where: { studioId: id } });
      await tx.companionBlacklistOverride.deleteMany({ where: { companionId: { in: companionIds } } });
      await tx.companionTimeLog.deleteMany({ where: { companionId: { in: companionIds } } });
      await tx.companionAttendance.deleteMany({ where: { companionId: { in: companionIds } } });
      await tx.pCOperationLog.deleteMany({ where: { pc: { companionId: { in: companionIds } } } });
      await tx.companionPC.deleteMany({ where: { companionId: { in: companionIds } } });
      await tx.walletTransaction.deleteMany({ where: { companionId: { in: companionIds } } });
      await tx.expenseReport.deleteMany({ where: { companionId: { in: companionIds } } });

      const orderIds = (await tx.order.findMany({ where: { studioId: id }, select: { id: true } })).map((o: { id: string }) => o.id);
      if (orderIds.length > 0) {
        await tx.transaction.deleteMany({ where: { orderId: { in: orderIds } } });
        await tx.order.deleteMany({ where: { studioId: id } });
      }
      await tx.customerFollowUp.deleteMany({ where: { customer: { studioId: id } } });
      await tx.customerProfile.deleteMany({ where: { customer: { studioId: id } } });
      await tx.customer.deleteMany({ where: { studioId: id } });
      await tx.tenantAuthorization.deleteMany({ where: { studioId: id } });
      await tx.expense.deleteMany({ where: { studioId: id } });
      await tx.workWechat.deleteMany({ where: { studioId: id } });
      await tx.processBlacklist.deleteMany({ where: { studioId: id } });
      await tx.processWhitelist.deleteMany({ where: { studioId: id } });
      await tx.chatMessageLegacy.deleteMany({ where: { studioId: id } });
      await tx.companion.deleteMany({ where: { studioId: id } });
      await tx.user.deleteMany({ where: { studioId: id } });
      return tx.studio.delete({ where: { id } });
    });
  }

  async deleteEmployee(userId: string, adminStudioId?: string, role?: string) {
    if (role && role !== 'OWNER') {
      const target = await this.prisma.user.findUnique({ where: { id: userId }, select: { studioId: true, role: true } });
      if (!target) return;
      assertCanManage(role, target.role, adminStudioId, target.studioId);
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, companion: { select: { id: true } } },
    });
    if (!user) return;
    // 先删陪玩档案再删账号：Companion.userId 是必填外键，不先删会直接报「数据操作失败」
    // （2026-09-26 验证时踩到：删除陪玩账号 100% 失败）。陪玩有订单/业绩等历史时会继续报错，
    // 这是有意的 —— 有历史的人应该走「离职」，而不是「删除」。
    await this.prisma.$transaction(async (tx) => {
      const companionId = user.companion?.id;
      if (companionId) {
        await tx.workWechat.updateMany({ where: { companionId }, data: { companionId: null, status: 'AVAILABLE' } });
        await tx.companionPC.deleteMany({ where: { companionId } });
        await tx.companion.delete({ where: { id: companionId } });
      }
      await tx.chatRoomMember.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });
  }

  // ── 离职 / 复职（陪玩 / 客服 / 店长通用） ──

  /**
   * 办理离职。
   *
   * 老板 2026-09-26 反馈「点了离职没反应」：老代码只把陪玩自己的几个字段清零，
   * 既没停账号、也没真的释放工位和工作微信（可弹窗上却写着「工位和微信已释放」），
   * 人在各种名单里照旧出现。现在统一成：停登录 + 踢下线 + 陪玩额外清账、释放工位与微信。
   */
  async resignEmployee(userId: string, adminStudioId?: string, adminRole?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, studioId: true, companion: { select: { id: true } } },
    });
    if (!user) return { success: false };
    if (user.role === 'OWNER') throw new ForbiddenException('老板账号不能办理离职');
    if (adminRole && adminRole !== 'OWNER') {
      assertCanManage(adminRole, user.role, adminStudioId, user.studioId);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        // 离职时把会话版本 +1：即使客户端当前没连上、没收到 kick，
        // 它本地留着的旧 token / refreshToken 也会立刻失效，重启后只能回登录页。
        data: { resignedAt: new Date(), isAuthorized: false, sessionVersion: { increment: 1 } },
      });
      const companionId = user.companion?.id;
      if (!companionId) return;
      // 工作微信是资产不是个人物品，离职必须交回（先解绑再置为可用）
      await tx.workWechat.updateMany({
        where: { companionId },
        data: { companionId: null, status: 'AVAILABLE' },
      });
      // 释放工位：陪玩端的机器绑定由心跳在下次登录时重建
      await tx.pCOperationLog.deleteMany({ where: { pc: { companionId } } });
      await tx.companionPC.deleteMany({ where: { companionId } });
      await tx.companion.update({
        where: { id: companionId },
        data: { status: 'OFFLINE', balance: 0, deposit: 0, frozen: 0, monthlyRevenue: 0, isResigned: true },
      });
    });
    return { success: true };
  }

  /** 撤销离职（点错了用）：恢复登录。已清零的业绩、已释放的工位和微信不自动还原。 */
  async restoreEmployee(userId: string, adminStudioId?: string, adminRole?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, studioId: true, companion: { select: { id: true } } },
    });
    if (!user) return { success: false };
    if (adminRole && adminRole !== 'OWNER') {
      assertCanManage(adminRole, user.role, adminStudioId, user.studioId);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { resignedAt: null, isAuthorized: true } });
      if (user.companion?.id) {
        await tx.companion.update({ where: { id: user.companion.id }, data: { isResigned: false } });
      }
    });
    return { success: true };
  }

  // ── Payment Accounts ──

  async getPaymentAccounts(studioId?: string) {
    return this.prisma.studioPaymentAccount.findMany({
      // 统一作用域：老板（不传店）看全站，传了店只看那家店（null 时与老代码 `undefined` 等价：不加过滤）
      where: scopeWhere(actorOfStudio(studioId)),
      orderBy: { createdAt: 'asc' },
    });
  }

  async createPaymentAccount(dto: { studioId: string; type: string; accountName: string; accountNumber: string }) {
    return this.prisma.studioPaymentAccount.create({ data: dto });
  }
}
