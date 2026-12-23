import { PrismaService } from '../prisma/prisma.service';
import { switchCompanionStatus } from './companion-status-switch';

/**
 * 服务结束后把陪玩放回「空闲」。
 *
 * 为什么要专门做这一步：结束会话只是把 orderSession 标成 DONE，陪玩本身的 status
 * 不会自己变回来。以前靠两个兜底任务（60 秒扫一次「BUSY 但没有进行中会话」）慢慢纠，
 * 结果陪玩点完「结束」之后还会挂着一分钟的「接单中」，而急单/广播只推给空闲的人，
 * 等于结束服务后还要白等一分钟才收得到新单。
 *
 * 这里在结束的那一刻直接放回空闲；只有确实没有别的进行中会话时才放，
 * 避免副陪还在服务、或者一个人同时挂两单时被误标成空闲。
 *
 * @returns 是否真的改了状态（调用方可以据此决定要不要广播）
 */
export async function releaseCompanionIfIdle(
  prisma: PrismaService,
  companionId?: string | null,
  excludeSessionId?: string,
): Promise<boolean> {
  if (!companionId) return false;

  const stillActive = await prisma.orderSession
    .findFirst({
      where: {
        ...(excludeSessionId ? { id: { not: excludeSessionId } } : {}),
        status: 'ACTIVE',
        startedAt: { not: null },
        OR: [{ companionId }, { coCompanionId: companionId }],
      },
      select: { id: true },
    })
    .catch(() => null);
  if (stillActive) return false;

  const companion = await prisma.companion
    .findUnique({ where: { id: companionId }, select: { status: true } })
    .catch(() => null);
  // 只处理「接单中」：娱乐中/休息中的人不该被这里改掉。
  if (companion?.status !== 'BUSY') return false;

  // 走统一入口：改状态的同时把「接单中」那段计时日志封口、接上「空闲」这一段。
  // 裸露的 update 会让接单时长缺段 —— 看板的接单率就是从这里取数的（老板 2026-10-07）。
  await switchCompanionStatus(prisma, companionId, 'AVAILABLE');
  return true;
}

/**
 * 服务结束后的 3 分钟缓冲：先保持 BUSY，不触发客户端空闲黑名单杀游戏；
 * 3 分钟内没有新服务才放回 AVAILABLE。老板 2026-10-25：点完结束服务要留时间切模式。
 */
const pendingReleaseTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** 本人切到娱乐/休息/空闲时，取消“结束服务 3 分钟后自动放空闲”的定时器，避免它把人从娱乐状态拉回空闲后杀游戏。 */
export function cancelScheduledRelease(companionId?: string | null): void {
  if (!companionId) return;
  const timer = pendingReleaseTimers.get(companionId);
  if (timer) {
    clearTimeout(timer);
    pendingReleaseTimers.delete(companionId);
  }
}

export function scheduleReleaseCompanionIfIdle(
  prisma: PrismaService,
  companionId?: string | null,
  excludeSessionId?: string,
  delayMs = 3 * 60 * 1000,
): void {
  if (!companionId) return;
  cancelScheduledRelease(companionId);
  const timer = setTimeout(() => {
    pendingReleaseTimers.delete(companionId);
    void releaseCompanionIfIdle(prisma, companionId, excludeSessionId).catch(() => {});
  }, delayMs);
  timer.unref?.();
  pendingReleaseTimers.set(companionId, timer);
}
