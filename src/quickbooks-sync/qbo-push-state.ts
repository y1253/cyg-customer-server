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

/**
 * step8 (2026-12-02): whether the company has a QuickBooks file connected at all. A linked
 * name's group follows QuickBooks — and is locked — whenever it is, push on or off (user's rule).
 */
export async function qboConnected(
  prisma: PrismaService,
  companyId: number | null | undefined,
): Promise<boolean> {
  if (!companyId) return false;
  const row = await prisma.quickBooksAccount.findUnique({
    where: { companyId },
    select: { id: true },
  });
  return !!row;
}
