import { Injectable, NotFoundException } from '@nestjs/common';
import { MiniPrismaService } from './mini-prisma.service';
import {
  MINI_CATEGORIES,
  MINI_GAMES,
  categoryById,
  parseTypenameId,
  typenameId,
  yuan,
} from './miniapp.env';

interface ListQuery {
  game_id?: string;
  typename_id?: string;
  keyword?: string;
  page?: string;
  pageSize?: string;
}

/**
 * 小程序商品（护航 / 陪练 …）
 *
 * 对客户端统一返回「元」用于展示，同时附带 *Cents 供后续接内部系统。
 */
@Injectable()
export class MiniCatalogService {
  constructor(private readonly prisma: MiniPrismaService) {}

  /** 首页配置：公告 / banner / 客服 + 游戏与分类 */
  async homeConfig() {
    const rows = await this.prisma.miniConfig.findMany();
    const map = new Map(rows.map((r) => [r.key, r.value as any]));

    const categories = await this.prisma.miniProduct.groupBy({
      by: ['gameKey', 'categoryKey'],
      where: { enabled: true },
      _count: { _all: true },
    });
    const availableKeys = new Set(categories.map((c) => `${c.gameKey}:${c.categoryKey}`));

    const typenames = [] as { id: number; title: string; game_id: number }[];
    for (const game of MINI_GAMES) {
      for (const cat of MINI_CATEGORIES) {
        if (!availableKeys.has(`${game.key}:${cat.key}`)) continue;
        typenames.push({ id: typenameId(game.id, cat.id), title: cat.title, game_id: game.id });
      }
    }

    return {
      notice: map.get('notice') || '',
      banners: map.get('banners') || [],
      kefu_wechat: map.get('kefu_wechat') || '',
      games: MINI_GAMES.map((g) => ({
        id: g.id,
        title: g.title,
        key: g.key,
        image: '',
        hot: true,
      })),
      typenames,
    };
  }

  /** 商品列表（分页） */
  async list(query: ListQuery, userId?: string | null) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20));

    const where: any = { enabled: true };

    const gameId = Number(query.game_id) || 0;
    const typeId = Number(query.typename_id) || 0;
    if (typeId) {
      const { gameId: gId, categoryId } = parseTypenameId(typeId);
      const game = MINI_GAMES.find((g) => g.id === gId);
      const cat = categoryById(categoryId);
      if (game) where.gameKey = game.key;
      if (cat) where.categoryKey = cat.key;
    } else {
      const game = MINI_GAMES.find((g) => g.id === gameId);
      if (game) where.gameKey = game.key;
    }

    const keyword = (query.keyword || '').trim();
    if (keyword) {
      where.OR = [{ title: { contains: keyword } }, { describe: { contains: keyword } }];
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.miniProduct.count({ where }),
      this.prisma.miniProduct.findMany({
        where,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const favorites = userId ? await this.favoriteIds(userId, rows.map((r) => r.id)) : new Set<number>();

    return {
      items: rows.map((r) => this.toCard(r, favorites)),
      total,
      page,
      has_more: page * pageSize < total,
    };
  }

  /** 商品详情 */
  async detail(id: number, userId?: string | null) {
    const product = await this.prisma.miniProduct.findFirst({
      where: { id, enabled: true },
      include: { skus: { where: { enabled: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
    });
    if (!product) throw new NotFoundException('商品不存在或已下架');

    const favorites = userId ? await this.favoriteIds(userId, [product.id]) : new Set<number>();
    return {
      ...this.toCard(product, favorites),
      images: Array.isArray(product.images) ? product.images : [],
      cover_url: product.coverUrl || '',
      contents: product.contents || '',
      servers: product.skus.map((s) => this.toSpec(s)),
      skus_count: product.skus.length,
    };
  }

  /** 规格列表（选择服务页） */
  async specs(id: number) {
    const product = await this.prisma.miniProduct.findFirst({
      where: { id, enabled: true },
      include: { skus: { where: { enabled: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
    });
    if (!product) throw new NotFoundException('商品不存在或已下架');
    return {
      convoy_id: product.id,
      title: product.title,
      specs: product.skus.map((s) => this.toSpec(s)),
    };
  }

  /** 收藏 / 取消收藏 */
  async toggleFavorite(userId: string, productId: number) {
    const product = await this.prisma.miniProduct.findFirst({ where: { id: productId, enabled: true } });
    if (!product) throw new NotFoundException('商品不存在或已下架');

    const exist = await this.prisma.miniFavorite.findUnique({
      where: { userId_productId: { userId, productId } },
    });
    if (exist) {
      await this.prisma.miniFavorite.delete({ where: { id: exist.id } });
      return { is_favorites: 0 };
    }
    await this.prisma.miniFavorite.create({ data: { userId, productId } });
    return { is_favorites: 1 };
  }

  /** 搜索：热门词 + 结果 */
  async search(keyword: string, userId?: string | null) {
    const kw = (keyword || '').trim();
    const hot = await this.hotKeywords();
    const result = await this.list({ keyword: kw, page: '1', pageSize: '30' }, userId);
    return { hot, items: result.items, keyword: kw, total: result.total };
  }

  private async hotKeywords(): Promise<string[]> {
    const rows = await this.prisma.miniConfig.findUnique({ where: { key: 'search_hot' } });
    if (rows && Array.isArray(rows.value)) return rows.value as string[];
    return ['护航', '陪练', '包夜', '带新', '改枪', '特勤处'];
  }

  private async favoriteIds(userId: string, productIds: number[]): Promise<Set<number>> {
    if (!productIds.length) return new Set();
    const rows = await this.prisma.miniFavorite.findMany({
      where: { userId, productId: { in: productIds } },
      select: { productId: true },
    });
    return new Set(rows.map((r) => r.productId));
  }

  private toCard(p: any, favorites: Set<number>) {
    const category = categoryById(
      MINI_CATEGORIES.find((c) => c.key === p.categoryKey)?.id ?? 0,
    );
    const game = MINI_GAMES.find((g) => g.key === p.gameKey);
    return {
      id: p.id,
      title: p.title,
      describe: p.describe,
      price: yuan(p.priceCents),
      virtual_price: p.originalPriceCents ? yuan(p.originalPriceCents) : 0,
      priceCents: p.priceCents,
      virtualPriceCents: p.originalPriceCents,
      sale: p.saleCount,
      tag: p.tag || '',
      color: p.coverColor,
      typename: category ? category.title : p.categoryTitle,
      typename_id: game && category ? typenameId(game.id, category.id) : 0,
      game_id: game ? game.id : 0,
      game_title: p.gameTitle,
      cover_url: p.coverUrl || '',
      is_favorites: favorites.has(p.id) ? 1 : 0,
    };
  }

  private toSpec(s: any) {
    return {
      id: s.id,
      name: s.name,
      duration: s.durationMin,
      price: yuan(s.priceCents),
      orig_price: s.originalPriceCents ? yuan(s.originalPriceCents) : 0,
      priceCents: s.priceCents,
      desc: s.desc || '',
    };
  }
}
