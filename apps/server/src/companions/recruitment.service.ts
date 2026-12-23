import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** 增员架构 + 增员提奖。 */
@Injectable()
export class RecruitmentService {
  constructor(private readonly prisma: PrismaService) {}

  private monthRange(month?: string) {
    const now = new Date();
    const [y, m] = (month || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
      .split('-').map(Number);
    const start = new Date(y, (m || 1) - 1, 1);
    const end = new Date(y, m || 1, 1);
    return { start, end };
  }

  async list(studioId: string) {
    const rows = await this.prisma.companionRecruit.findMany({
      where: { studioId },
      include: {
        recruiter: { select: { id: true, user: { select: { displayName: true, username: true } } } },
        recruited: { select: { id: true, user: { select: { displayName: true, username: true } } } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      recruiterCompanionId: r.recruiterCompanionId,
      recruiterName: r.recruiter?.user?.displayName || r.recruiter?.user?.username || '',
      recruitedCompanionId: r.recruitedCompanionId,
      recruitedName: r.recruited?.user?.displayName || r.recruited?.user?.username || '',
      bonusPct: Math.round(Number(r.bonusPct) * 1000) / 10,
    }));
  }

  async create(studioId: string, createdById: string | undefined, body: any) {
    const recruiterCompanionId = String(body?.recruiterCompanionId || '');
    const recruitedCompanionId = String(body?.recruitedCompanionId || '');
    if (!recruiterCompanionId || !recruitedCompanionId) {
      throw new BadRequestException('增员人和被增员人都要选');
    }
    if (recruiterCompanionId === recruitedCompanionId) {
      throw new BadRequestException('自己不能增员自己');
    }
    const found = await this.prisma.companion.findMany({
      where: { id: { in: [recruiterCompanionId, recruitedCompanionId] }, studioId },
      select: { id: true },
    });
    if (found.length !== 2) throw new BadRequestException('只能选本店陪玩');
    const exists = await this.prisma.companionRecruit.findUnique({
      where: { recruitedCompanionId },
      select: { id: true },
    });
    if (exists) throw new BadRequestException('这个人已经有增员人了，先删掉原关系再改');
    // 防止 A→B→A 这种环
    let cursor: string | null = recruiterCompanionId;
    for (let i = 0; i < 20 && cursor; i += 1) {
      if (cursor === recruitedCompanionId) throw new BadRequestException('增员关系不能成环');
      const up: any = await this.prisma.companionRecruit.findUnique({
        where: { recruitedCompanionId: cursor },
        select: { recruiterCompanionId: true },
      });
      cursor = up?.recruiterCompanionId || null;
    }
    const raw = Number(body?.bonusPct ?? 10);
    const pct = Math.min(50, Math.max(0, Number.isFinite(raw) ? raw : 10)) / 100;
    const created = await this.prisma.companionRecruit.create({
      data: {
        studioId,
        recruiterCompanionId,
        recruitedCompanionId,
        bonusPct: pct,
        createdById: createdById || null,
      },
    });
    return { id: created.id };
  }

  async updateBonus(studioId: string, id: string, bonusPct: number) {
    const row = await this.prisma.companionRecruit.findFirst({ where: { id, studioId } });
    if (!row) throw new NotFoundException('增员关系不存在');
    const pct = Math.min(50, Math.max(0, Number.isFinite(Number(bonusPct)) ? Number(bonusPct) : 10)) / 100;
    await this.prisma.companionRecruit.update({ where: { id }, data: { bonusPct: pct } });
    return { ok: true, bonusPct: Math.round(pct * 1000) / 10 };
  }

  async remove(studioId: string, id: string) {
    const row = await this.prisma.companionRecruit.findFirst({ where: { id, studioId } });
    if (!row) throw new NotFoundException('增员关系不存在');
    await this.prisma.companionRecruit.delete({ where: { id } });
    return { ok: true };
  }

  /** 某个增员人本月从被增员人身上拿到的提奖。 */
  async bonusForCompanion(companionId: string, month?: string) {
    const { start, end } = this.monthRange(month);
    const rels = await this.prisma.companionRecruit.findMany({
      where: { recruiterCompanionId: companionId },
      include: { recruited: { select: { id: true, user: { select: { displayName: true, username: true } } } } },
    });
    if (!rels.length) return { totalBonusYuan: 0, rows: [] };
    const byRecruited = new Map(rels.map((r) => [r.recruitedCompanionId, r]));
    const orders = await this.prisma.order.findMany({
      where: {
        status: 'DONE',
        createdAt: { gte: start, lt: end },
        OR: [{ companionId: { in: [...byRecruited.keys()] } }, { coCompanionId: { in: [...byRecruited.keys()] } }],
      },
      select: { companionId: true, coCompanionId: true, amount: true, coAmount: true },
    });
    const rows = new Map<string, { recruitedCompanionId: string; recruitedName: string; bonusPct: number; customerPaidYuan: number; bonusYuan: number }>();
    for (const o of orders) {
      for (const cid of [o.companionId, o.coCompanionId]) {
        if (!cid || !byRecruited.has(cid)) continue;
        const rel = byRecruited.get(cid)!;
        const paid = cid === o.companionId ? Number(o.amount) || 0 : Number(o.coAmount) || 0;
        const item = rows.get(cid) || {
          recruitedCompanionId: cid,
          recruitedName: rel.recruited?.user?.displayName || rel.recruited?.user?.username || '',
          bonusPct: Math.round(Number(rel.bonusPct) * 1000) / 10,
          customerPaidYuan: 0,
          bonusYuan: 0,
        };
        item.customerPaidYuan += paid;
        item.bonusYuan += paid * Number(rel.bonusPct);
        rows.set(cid, item);
      }
    }
    const list = [...rows.values()].map((r) => ({
      ...r,
      customerPaidYuan: Math.round(r.customerPaidYuan * 100) / 100,
      bonusYuan: Math.round(r.bonusYuan * 100) / 100,
    }));
    return {
      month: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`,
      totalBonusYuan: Math.round(list.reduce((s, r) => s + r.bonusYuan, 0) * 100) / 100,
      rows: list,
    };
  }

  /** 管理端：所有增员人本月提奖。 */
  async overview(studioId: string, month?: string) {
    const rels = await this.prisma.companionRecruit.findMany({
      where: { studioId },
      select: { recruiterCompanionId: true },
    });
    const ids = [...new Set(rels.map((r) => r.recruiterCompanionId))];
    const out: any[] = [];
    for (const id of ids) {
      const c = await this.prisma.companion.findUnique({
        where: { id },
        select: { id: true, user: { select: { displayName: true, username: true } } },
      });
      const data = await this.bonusForCompanion(id, month);
      out.push({
        companionId: id,
        name: c?.user?.displayName || c?.user?.username || '',
        totalBonusYuan: data.totalBonusYuan,
        rows: data.rows,
      });
    }
    return out.sort((a, b) => b.totalBonusYuan - a.totalBonusYuan);
  }
}
