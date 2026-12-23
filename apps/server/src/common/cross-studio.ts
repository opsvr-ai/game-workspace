import { PrismaService } from '../prisma/prisma.service';

/**
 * 老板指定的跨工作室店长：线下的 hanlei1 可以在「蠢驴电竞」和蠢驴电竞线上俱乐部之间
 * 调整工作室账号归属、客服工作微信，不用先走桥接/换店。
 *
 * 只给明确账号开这个口子，其他店长仍然严格按自己工作室隔离。
 */
export function isCrossStudioManager(user: any): boolean {
  return user?.role === 'ADMIN' && user?.username === 'hanlei1';
}

/** 跨店店长可见的工作室：自己的工作室 + 所有线上俱乐部（目前就是蠢驴电竞线上俱乐部）。 */
export async function crossStudioIds(prisma: PrismaService, user: any): Promise<string[]> {
  if (!isCrossStudioManager(user) || !user.studioId) return [];
  const rentals = await prisma.studio
    .findMany({ where: { type: 'RENTAL' }, select: { id: true } })
    .catch(() => []);
  return [user.studioId, ...rentals.map((s) => s.id).filter((id) => id !== user.studioId)];
}
