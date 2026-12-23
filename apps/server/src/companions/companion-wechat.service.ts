import { Injectable, ForbiddenException, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { actorOfStudio, scopeWhere } from '../common/scope';
import { crossStudioIds } from '../common/cross-studio';

@Injectable()
export class CompanionWechatService {
  constructor(private prisma: PrismaService) {}

  /** 店长 / 老板：本店 + 桥接 + 线上俱乐部所有工作微信（订单收款微信下拉用）。 */
  async listAllWorkWechats() {
    const rows = await this.prisma.workWechat.findMany({
      include: {
        companion: { include: { user: { select: { username: true, displayName: true } } } },
      },
    });
    const studioIds = [...new Set(rows.map((r) => r.studioId).filter((id): id is string => !!id))];
    const studios = await this.prisma.studio.findMany({
      where: { id: { in: studioIds } },
      select: { id: true, name: true, type: true },
    });
    const studioMap = new Map(studios.map((s) => [s.id, s]));
    return rows.map((w) => ({
      id: w.id,
      wechatId: w.wechatId,
      nickname: w.nickname || '',
      type: w.type,
      studioId: w.studioId,
      studioName: (w.studioId ? studioMap.get(w.studioId)?.name : '') || '',
      studioType: (w.studioId ? studioMap.get(w.studioId)?.type : '') || '',
      companionName: w.companion?.user?.displayName || w.companion?.user?.username || '',
    }));
  }

  async listWorkWechats(studioId: string, user?: any) {
    // 统一作用域：严格本店（没有店就一条都不给；老代码 `{ studioId }` 的 null 语义不变）
    const where: any = scopeWhere(actorOfStudio(studioId, 'ADMIN'));
    // 老板指定 hanlei1 可以在线下工作室和线上俱乐部之间调工作微信归属
    const crossIds = await crossStudioIds(this.prisma, user);
    if (crossIds.length) where.studioId = { in: crossIds };
    // 客服（老板 2026-10-03 报「邵泽慧怎么不显示陪玩的微信列表？」）：
    //  - 「陪玩工作微信」是本店的全部都要能看（客服本来就要在这张表上审核陪玩提的号，
    //    也要知道哪个号在谁手里）——以前这里一刀切成 `type='STUDIO' AND csUserId=我`，
    //    于是「陪玩工作微信」那一栏永远是空的；
    //  - 「客服工作微信」仍然只看绑给自己的那些（别去动别的客服的号）。
    if (user?.role === 'CS') {
      // 「陪玩工作微信」本店的全部都要能看；「客服工作微信」看绑给自己的。
      // 线上俱乐部客服可能被线下店长跨店划拨微信：她绑定的 STUDIO 微信不管属于哪个店都要显示。
      where.OR = [
        { studioId: user.studioId, type: 'COMPANION' },
        { type: 'STUDIO', csUserId: user.id },
      ];
      delete where.studioId;
    }
    // 陪玩选择微信：俱乐部里的陪玩只看自己的微信，工作室里的陪玩只看本工作室的陪玩微信
    else if (user?.role === 'COMPANION' && user.companionId) {
      const companion = await this.prisma.companion.findUnique({
        where: { id: user.companionId },
        select: { studio: { select: { type: true } } },
      });
      if (companion?.studio?.type === 'RENTAL') {
        where.companionId = user.companionId;
      } else {
        where.type = 'COMPANION';
      }
    }
    return this.prisma.workWechat.findMany({
      where,
      include: { companion: { include: { user: { select: { username: true, avatar: true, displayName: true } } } } },
    });
  }

  async addWorkWechat(studioId: string, wechatId: string, type?: string) {
    const id = (wechatId || '').trim();
    if (!id) throw new BadRequestException('请输入微信号');
    const existing = await this.prisma.workWechat.findUnique({ where: { wechatId: id } });
    if (existing) throw new ConflictException('该微信号已存在，请勿重复添加');
    return this.prisma.workWechat.create({ data: { studioId, wechatId: id, type: type || 'COMPANION' } });
  }

  async updateWorkWechatNickname(id: string, nickname: string, user?: any) {
    const wechat = await this.prisma.workWechat.findUnique({ where: { id } });
    if (!wechat) throw new NotFoundException('微信不存在');
    // 客服能改本店陪玩微信的备注；「客服工作微信」才限定只能改自己那份。
    if (user?.role === 'CS' && wechat.type === 'STUDIO' && wechat.csUserId !== user.id) {
      throw new ForbiddenException('客服只能修改绑定给自己的微信');
    }
    return this.prisma.workWechat.update({
      where: { id },
      data: { nickname: nickname?.trim() || null },
    });
  }

  async bindWechat(id: string, companionId: string) {
    // 隐私：微信和陪玩必须属于同一工作室，禁止跨工作室/俱乐部绑定
    const wechat = await this.prisma.workWechat.findUnique({ where: { id } });
    if (!wechat) throw new NotFoundException('微信不存在');
    const companion = await this.prisma.companion.findUnique({
      where: { id: companionId },
      select: { studioId: true },
    });
    if (!companion) throw new NotFoundException('陪玩不存在');
    if (wechat.studioId && wechat.studioId !== companion.studioId) {
      throw new ForbiddenException('微信与陪玩不属于同一工作室，禁止跨工作室绑定');
    }
    // Unbind any existing wechat already bound to this companion
    await this.prisma.workWechat.updateMany({
      where: { companionId },
      data: { companionId: null, status: 'AVAILABLE' },
    });
    return this.prisma.workWechat.update({
      where: { id },
      data: { type: 'COMPANION', companionId, csUserId: null, status: 'BOUND', studioId: companion.studioId },
    });
  }

  async unbindWechat(id: string) {
    // 老板 2026-12-08：「解绑就是解除一切」——陪玩、客服、工作室归属全部清掉，
    // 这个微信号回到未分配状态，不再挂在任何店名下。
    return this.prisma.workWechat.update({
      where: { id },
      data: { companionId: null, csUserId: null, status: 'AVAILABLE', studioId: null },
    });
  }

  async bindCsUser(id: string, csUserId: string, actor?: any) {
    // 隐私：微信和客服必须属于同一工作室，禁止跨工作室/俱乐部绑定。
    // 例外：老板指定的 hanlei1 可以在自己的线下工作室和线上俱乐部之间调配客服微信。
    const wechat = await this.prisma.workWechat.findUnique({ where: { id } });
    if (!wechat) throw new NotFoundException('微信不存在');
    const csUser = await this.prisma.user.findUnique({
      where: { id: csUserId },
      select: { studioId: true },
    });
    if (!csUser) throw new NotFoundException('客服不存在');
    const crossIds = await crossStudioIds(this.prisma, actor);
    const crossAllowed =
      !wechat.studioId ||
      (crossIds.includes(wechat.studioId) && crossIds.includes(csUser.studioId || ''));
    if (wechat.studioId && wechat.studioId !== csUser.studioId && !crossAllowed) {
      throw new ForbiddenException('微信与客服不属于同一工作室，禁止跨工作室绑定');
    }
    // 一个工作微信只能绑定给一个客服，但一个客服可以绑定多个工作微信。
    // 这里不再解绑该客服名下其他微信，避免绑定新微信时把旧的自动挤掉。
    return this.prisma.workWechat.update({
      where: { id },
      data: {
        type: 'STUDIO',
        csUserId,
        companionId: null,
        status: 'BOUND',
        // 老板 2026-12-08：跨店划拨给线上客服后，微信要跟着人走；
        // 不能还挂在线下工作室，否则客服列表和统计都会按旧店算。
        studioId: csUser.studioId || wechat.studioId || null,
      },
    });
  }

  async unbindCsUser(id: string) {
    // 同上：解绑就是解除一切，公众号 / 工作室 / 客服绑定全部清空
    return this.prisma.workWechat.update({
      where: { id },
      data: { companionId: null, csUserId: null, status: 'AVAILABLE', studioId: null },
    });
  }

  async deleteWorkWechat(id: string, user?: any) {
    const wechat = await this.prisma.workWechat.findUnique({ where: { id } });
    if (!wechat) throw new NotFoundException('微信不存在');
    // 同上：陪玩微信本店的都能删，客服微信只能删自己那份。
    if (user?.role === 'CS' && wechat.type === 'STUDIO' && wechat.csUserId !== user.id) {
      throw new ForbiddenException('客服只能删除绑定给自己的微信');
    }
    return this.prisma.workWechat.delete({ where: { id } });
  }

  // ── 陪玩自己提交工作微信 + 管理端审核（老板 2026-10-02） ──
  //
  // 老板原话：「让陪玩自己填写自己的微信号，但是需要管理端审核，
  //   以后想换可以换，但是管理端审核过了以后才显示新的。」
  //
  // 口径：陪玩提交只是「申请」（WorkWechatRequest）；真正生效、界面上显示、
  // 抢单判重用的仍是 WorkWechat 上绑定的那一条 —— 只有管理端审核通过才会去改。
  // 所以「换了号但还没过审」不会影响当前生效的号。

  private normalizeWechatId(raw?: string | null) {
    const id = String(raw || '').trim();
    if (!id) throw new BadRequestException('请输入微信号');
    if (/\s/.test(id)) throw new BadRequestException('微信号里不能有空格');
    if (id.length < 2 || id.length > 32) throw new BadRequestException('微信号长度不对（2~32 个字符）');
    return id;
  }

  /** 陪玩看自己的：当前生效的微信号 + 正在审核的申请 + 最近一条被驳回 */
  async getMyWorkWechat(companionId: string) {
    if (!companionId) throw new ForbiddenException('只有陪玩可以查看自己的工作微信');
    const [bound, pending, lastRejected] = await Promise.all([
      this.prisma.workWechat
        .findUnique({ where: { companionId }, select: { wechatId: true, nickname: true } })
        .catch(() => null),
      this.prisma.workWechatRequest
        .findFirst({ where: { companionId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } })
        .catch(() => null),
      this.prisma.workWechatRequest
        .findFirst({ where: { companionId, status: 'REJECTED' }, orderBy: { reviewedAt: 'desc' } })
        .catch(() => null),
    ]);
    return {
      effective: String(bound?.wechatId || '') || null,
      effectiveNickname: bound?.nickname || null,
      pending: pending
        ? { id: pending.id, wechatId: pending.wechatId, createdAt: pending.createdAt }
        : null,
      lastRejected: lastRejected
        ? {
            id: lastRejected.id,
            wechatId: lastRejected.wechatId,
            reason: lastRejected.rejectReason || null,
            reviewedAt: lastRejected.reviewedAt,
          }
        : null,
    };
  }

  /** 陪玩提交 / 修改自己的微信号：进待审核，不直接生效 */
  async submitMyWorkWechat(companionId: string, rawWechatId?: string | null) {
    if (!companionId) throw new ForbiddenException('只有陪玩可以提交工作微信');
    const wechatId = this.normalizeWechatId(rawWechatId);
    const companion = await this.prisma.companion.findUnique({
      where: { id: companionId },
      select: { studioId: true },
    });
    if (!companion) throw new NotFoundException('陪玩不存在');

    // 就是现在生效的那个号 → 不用再提交
    const bound = await this.prisma.workWechat.findUnique({
      where: { companionId },
      select: { wechatId: true },
    });
    if (bound && String(bound.wechatId || '').trim() === wechatId) {
      throw new ConflictException('这个微信号就是你当前绑定的，不用再提交');
    }

    await this.assertWechatUsable(wechatId, companionId);

    // 已有待审核的申请就直接改成新的（不重复堆）
    const existingPending = await this.prisma.workWechatRequest.findFirst({
      where: { companionId, status: 'PENDING' },
    });
    if (existingPending) {
      return this.prisma.workWechatRequest.update({
        where: { id: existingPending.id },
        data: { wechatId, rejectReason: null, createdAt: new Date() },
      });
    }
    return this.prisma.workWechatRequest.create({
      data: { studioId: companion.studioId, companionId, wechatId, status: 'PENDING' },
    });
  }

  /** 这个微信号能不能给这个陪玩用（别人的/客服的都不行） */
  private async assertWechatUsable(
    wechatId: string,
    companionId: string,
    opts: { allowMoveFromCs?: boolean } = {},
  ) {
    const occupied = await this.prisma.workWechat.findUnique({
      where: { wechatId },
      select: { companionId: true, csUserId: true, type: true },
    });
    if (!occupied) return;
    if (occupied.companionId && occupied.companionId !== companionId) {
      throw new ConflictException('这个微信号已经绑给别的陪玩了，请联系管理端');
    }
    if (occupied.csUserId && !opts.allowMoveFromCs) {
      throw new ConflictException('这个微信号是客服在用，不能作为陪玩工作微信');
    }
    if (!occupied.companionId && occupied.type === 'STUDIO' && !opts.allowMoveFromCs) {
      throw new ConflictException('这个微信号是客服工作微信，不能作为陪玩工作微信');
    }
  }

  /**
   * 管理端：列出陪玩提交的微信号申请（默认本店，可按状态筛）。
   *
   * `allStudios`：老板（OWNER）是全站老板、账号上没有 studioId，默认那条 `sid()` 只会退化成
   * 「第一个工作室」，他就只能看到一家的申请 —— 三个店的提交要各自店长去审。所以老板这里
   * 不按工作室过滤，并且每条附上工作室名字，跨店看的时候能分清是哪家。
   */
  async listWorkWechatRequests(
    studioId: string,
    status?: string,
    opts: { allStudios?: boolean } = {},
  ) {
    const where: any = {};
    // 统一作用域：老板（allStudios）不过滤工作室；店长 / 客服只看本店
    if (!opts.allStudios && studioId) Object.assign(where, scopeWhere(actorOfStudio(studioId)));
    if (status) where.status = status;
    const rows =
      (await this.prisma.workWechatRequest.findMany({
        where,
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        take: 200,
        include: {
          companion: {
            include: { user: { select: { username: true, displayName: true, avatar: true } } },
          },
        },
      })) || [];

    // 附上工作室名字（老板跨店看的时候要能分清是哪家）
    const ids = [...new Set(rows.map((r: any) => r.studioId).filter(Boolean))];
    if (!ids.length) return rows;
    const studios =
      (await this.prisma.studio
        .findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
        .catch(() => [] as Array<{ id: string; name: string }>)) || [];
    const nameOf = new Map(studios.map((s: any) => [s.id, s.name]));
    return rows.map((r: any) => ({ ...r, studioName: nameOf.get(r.studioId) || null }));
  }

  /** 管理端：待审核数量（界面上的红标） */
  async countPendingWorkWechatRequests(studioId: string) {
    const where: any = { status: 'PENDING' };
    // 统一作用域：老板（studioId 为空）数全站，店长 / 客服只数本店
    if (studioId) Object.assign(where, scopeWhere(actorOfStudio(studioId)));
    return this.prisma.workWechatRequest.count({ where });
  }

  /**
   * 管理端审核通过：把申请里的微信号绑给这个陪玩。
   * 他原来绑的号自动退下来（一个陪玩只有一个工作微信）。
   */
  async approveWorkWechatRequest(id: string, reviewerId?: string) {
    const req = await this.prisma.workWechatRequest.findUnique({ where: { id } });
    if (!req) throw new NotFoundException('申请不存在');
    if (req.status === 'APPROVED') throw new ConflictException('这条申请已经通过过了');
    const companion = await this.prisma.companion.findUnique({
      where: { id: req.companionId },
      select: { studioId: true },
    });
    if (!companion) throw new NotFoundException('陪玩不存在');
    await this.assertWechatUsable(req.wechatId, req.companionId, { allowMoveFromCs: true });

    const existing = await this.prisma.workWechat.findUnique({ where: { wechatId: req.wechatId } });
    const reviewedAt = new Date();
    const reviewedById = reviewerId || null;

    await this.prisma.$transaction(async (tx: any) => {
      // 这个陪玩原来绑的号先退下来
      await tx.workWechat.updateMany({
        where: { companionId: req.companionId, wechatId: { not: req.wechatId } },
        data: { companionId: null, status: 'AVAILABLE' },
      });
      if (existing) {
        await tx.workWechat.update({
          where: { id: existing.id },
          data: { type: 'COMPANION', companionId: req.companionId, csUserId: null, status: 'BOUND' },
        });
      } else {
        await tx.workWechat.create({
          data: {
            studioId: companion.studioId,
            wechatId: req.wechatId,
            type: 'COMPANION',
            companionId: req.companionId,
            status: 'BOUND',
          },
        });
      }
      await tx.workWechatRequest.update({
        where: { id },
        data: { status: 'APPROVED', rejectReason: null, reviewedById, reviewedAt },
      });
      // 同一个人其它的待审核申请一并作废（旧的换号申请）
      await tx.workWechatRequest.updateMany({
        where: { companionId: req.companionId, status: 'PENDING', id: { not: id } },
        data: { status: 'REJECTED', rejectReason: '已被新的审核结果取代', reviewedById, reviewedAt },
      });
    });

    return {
      id: req.id,
      companionId: req.companionId,
      wechatId: req.wechatId,
      status: 'APPROVED',
    };
  }

  /** 管理端驳回：当前生效的号不变 */
  async rejectWorkWechatRequest(id: string, reason?: string, reviewerId?: string) {
    const req = await this.prisma.workWechatRequest.findUnique({ where: { id } });
    if (!req) throw new NotFoundException('申请不存在');
    const updated = await this.prisma.workWechatRequest.update({
      where: { id },
      data: {
        status: 'REJECTED',
        rejectReason: String(reason || '').trim() || null,
        reviewedById: reviewerId || null,
        reviewedAt: new Date(),
      },
    });
    return {
      id: updated.id,
      companionId: updated.companionId,
      wechatId: updated.wechatId,
      status: updated.status,
    };
  }
}
