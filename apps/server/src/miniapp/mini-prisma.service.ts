import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient as GeneratedMiniClient } from '../../generated/mini-client';

/**
 * 小程序专用的 Prisma 客户端（独立连接池、独立 schema）
 *
 * 只认识 MiniAppUser / MiniConfig / MiniProduct / MiniProductSku / MiniFavorite / MiniOrder 六张表。
 * 与员工侧 PrismaService 完全隔离：主 client 不重新生成，主 schema 也不改，
 * 避免把生产仓库里别人未提交的 schema 重构一并带上线。
 */
@Injectable()
export class MiniPrismaService extends GeneratedMiniClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
