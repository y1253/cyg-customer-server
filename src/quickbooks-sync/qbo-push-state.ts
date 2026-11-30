import type { PrismaService } from '../prisma/prisma.service';

/**
 * step11 part 6 (2026-11-29): whether a company's bank transactions go to QuickBooks — OFF
 * (no file or never turned on), ON, or RECONNECT (on, but QuickBooks needs a reconnect:
 * nothing is sent, yet what QuickBooks decides — a payee's group — stays QuickBooks').
 */
export type QboPushState = 'OFF' | 'ON' | 'RECONNECT';

export async function qboPushState(
  prisma: PrismaService,
  companyId: number | null | undefined,
): Promise<QboPushState> {
  if (!companyId) return 'OFF';
  const row = await prisma.quickBooksAccount.findUnique({
    where: { companyId },
    select: { updateQuickbooks: true, lastError: true },
  });
  if (!row?.updateQuickbooks) return 'OFF';
  return row.lastError ? 'RECONNECT' : 'ON';
}
