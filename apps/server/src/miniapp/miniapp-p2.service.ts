import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MiniPrismaService } from './mini-prisma.service';

export interface ReviewPayload {
  rating: number;
  content?: string;
}

export interface RefundPayload {
  reason: string;
  description?: string;
}

export interface ComplaintPayload {
  orderId?: number;
  type?: string;
  content: string;
  contact?: string;
}

/**
 * P2：评价 / 退款 / 投诉（客户侧）
 *
 * 规则：
 * - 评价：只有 DONE 的订单能评，一单一条，评分 1~5；
 * - 退款：待支付不能申请（直接取消）；已支付/服务中/已完成都能申请，
 *   申请后订单进 REFUNDING（后台审核，真正退款走商户平台人工操作）；
 * - 投诉：可挂订单也可不挂，状态 PENDING → HANDLED/CLOSED。
 */
@Injectable()
export class MiniP2Service {
  constructor(private readonly prisma: MiniPrismaService) {}

  /* ---------------- 评价 ---------------- */

  async review(userId: string, orderId: number, payload: ReviewPayload) {
    const rating = Math.round(Number(payload.rating));
    if (!(rating >= 1 && rating <= 5)) throw new BadRequestException('评分必须是 1~5');

    const order = await this.prisma.miniOrder.findFirst({ where: { id: orderId, userId } });
    if (!order) throw new NotFoundException('订单不存在');
    if (order.status !== 'DONE') throw new ConflictException('只有已完成的订单才能评价');

    const exist = await this.prisma.miniReview.findUnique({ where: { orderId } });
    if (exist) throw new ConflictException('这一单已经评价过了');

    const review = await this.prisma.miniReview.create({
      data: {
        orderId,
        userId,
        productId: order.productId,
        rating,
        content: (payload.content || '').slice(0, 500) || null,
      },
    });
    return this.toReview(review, '我');
  }

  /** 商品详情页用：评价列表 + 平均分 */
  async listProductReviews(productId: number, page = 1, pageSize = 10) {
    const p = Math.max(1, Number(page) || 1);
    const size = Math.min(50, Math.max(1, Number(pageSize) || 10));
    const [total, rows, agg] = await this.prisma.$transaction([
      this.prisma.miniReview.count({ where: { productId } }),
      this.prisma.miniReview.findMany({
        where: { productId },
        orderBy: { createdAt: 'desc' },
        skip: (p - 1) * size,
        take: size,
        include: { user: { select: { nickname: true } } },
      }),
      this.prisma.miniReview.aggregate({ where: { productId }, _avg: { rating: true } }),
    ]);
    return {
      items: rows.map((r: any) => this.toReview(r, r.user?.nickname || '蠢驴用户')),
      total,
      page: p,
      rating_avg: agg._avg.rating ? Math.round(agg._avg.rating * 10) / 10 : 0,
      rating_count: total,
    };
  }

  /* ---------------- 退款 ---------------- */

  async applyRefund(userId: string, orderId: number, payload: RefundPayload) {
    const reason = String(payload.reason || '').trim();
    if (!reason) throw new BadRequestException('请选择退款原因');

    const order = await this.prisma.miniOrder.findFirst({ where: { id: orderId, userId } });
    if (!order) throw new NotFoundException('订单不存在');
    if (order.status === 'PENDING_PAY') throw new ConflictException('未支付的订单直接取消即可，不用申请退款');
    if (order.status === 'CANCELLED') throw new ConflictException('订单已取消');
    if (order.status === 'REFUNDING') throw new ConflictException('退款申请处理中，请耐心等待');

    const pending = await this.prisma.miniRefund.findFirst({
      where: { orderId, status: 'PENDING' },
    });
    if (pending) throw new ConflictException('已经提交过退款申请了');

    const refund = await this.prisma.$transaction(async (tx) => {
      const created = await tx.miniRefund.create({
        data: {
          orderId,
          userId,
          reason,
          description: (payload.description || '').slice(0, 500) || null,
          amountCents: order.totalCents,
          status: 'PENDING',
        },
      });
      await tx.miniOrder.update({ where: { id: orderId }, data: { status: 'REFUNDING' } });
      return created;
    });

    return {
      id: refund.id,
      order_id: orderId,
      status: refund.status,
      amount: refund.amountCents / 100,
      reason: refund.reason,
    };
  }

  async myRefunds(userId: string) {
    const rows = await this.prisma.miniRefund.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return { items: rows.map((r) => this.toRefund(r)) };
  }

  /* ---------------- 投诉 ---------------- */

  async createComplaint(userId: string, payload: ComplaintPayload) {
    const content = String(payload.content || '').trim();
    if (!content) throw new BadRequestException('请填写投诉内容');
    if (content.length > 500) throw new BadRequestException('投诉内容最多 500 字');

    let orderId: number | null = null;
    if (payload.orderId) {
      const order = await this.prisma.miniOrder.findFirst({
        where: { id: Number(payload.orderId), userId },
      });
      if (!order) throw new NotFoundException('订单不存在');
      orderId = order.id;
    }

    const complaint = await this.prisma.miniComplaint.create({
      data: {
        userId,
        orderId,
        type: String(payload.type || 'ORDER').slice(0, 20),
        content,
        contact: (payload.contact || '').slice(0, 50) || null,
      },
    });
    return this.toComplaint(complaint);
  }

  async myComplaints(userId: string) {
    const rows = await this.prisma.miniComplaint.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return { items: rows.map((r) => this.toComplaint(r)) };
  }

  /* ---------------- 内部 ---------------- */

  private toReview(r: any, nickname: string) {
    return {
      id: r.id,
      order_id: r.orderId,
      nickname,
      rating: r.rating,
      content: r.content || '',
      created_at: r.createdAt ? this.fmt(r.createdAt) : '',
    };
  }

  private toRefund(r: any) {
    return {
      id: r.id,
      order_id: r.orderId,
      reason: r.reason,
      description: r.description || '',
      amount: r.amountCents / 100,
      amountCents: r.amountCents,
      status: r.status,
      reply: r.reply || '',
      created_at: this.fmt(r.createdAt),
      handled_at: r.handledAt ? this.fmt(r.handledAt) : '',
    };
  }

  private toComplaint(r: any) {
    return {
      id: r.id,
      order_id: r.orderId,
      type: r.type,
      content: r.content,
      contact: r.contact || '',
      status: r.status,
      reply: r.reply || '',
      created_at: this.fmt(r.createdAt),
      handled_at: r.handledAt ? this.fmt(r.handledAt) : '',
    };
  }

  private fmt(d: Date) {
    const t = new Date(d);
    const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
  }
}
