import type { PrismaService } from '../prisma/prisma.service';
import { pushedRowsOf, rekeyQboPayees } from '../quickbooks-sync/qbo-refs';
import type { QuickBooksSyncService } from '../quickbooks-sync/quickbooks-sync.service';
import type { BookScope } from './scope';
import type { SubNamesService } from './sub-names.service';
import type { TaxService } from './tax.service';

export interface MergeNamesInput {
  from?: string;
  fromSubNameId?: number;
  into?: string;
  intoSubNameId?: number;
}

/**
 * A name / sub-name merge (Names tab drag — the customer's own, or staff's from the internal
 * Rules tab), then the push. step11 part 7 (2026-11-30): QuickBooks is NEVER merged (user's
 * rule — part 2's full payee merge is gone): the rows moved keep the payee they were pushed
 * under (`rekeyQboPayees` re-keys `BankTransaction.qboRefs` to their new name / sub-name);
 * rows never pushed go under their new payee.
 */
export async function mergeNamesAndQuickBooks(
  prisma: PrismaService,
  subNames: SubNamesService,
  qbo: QuickBooksSyncService,
  scope: BookScope,
  input: MergeNamesInput,
): Promise<void> {
  const moved = await pushedRowsOf(prisma, scope.bookId, {
    name: input.from ?? null,
    subNameId: input.fromSubNameId ?? null,
  });
  await subNames.merge(scope, input);
  await rekeyQboPayees(prisma, moved);
  qbo.syncSoon(scope.bookId);
}

/** One name of the internal Rules tab's drag list (no descriptions — staff do not need them). */
export interface StaffNameView {
  name: string;
  category: string;
  rows: number;
  total: number;
  group: string;
  /** Has sub-names: its rows live on them, it cannot be merged away. */
  wrapper: boolean;
  unclarified: boolean;
  subNames: Array<{
    id: number;
    name: string;
    category: string;
    rows: number;
    total: number;
  }>;
}

/** The Names tab's names with their sub-names, trimmed for the internal Rules tab. */
export async function staffNames(
  tax: TaxService,
  subNames: SubNamesService,
  scope: BookScope,
): Promise<StaffNameView[]> {
  const [view, subs] = await Promise.all([
    tax.names(scope),
    subNames.list(scope),
  ]);
  const subsOf = new Map<string, StaffNameView['subNames']>();
  for (const s of subs) {
    const key = s.parent.toLowerCase();
    const list = subsOf.get(key) ?? [];
    list.push({
      id: s.id,
      name: s.name,
      category: s.category,
      rows: s.rows,
      total: s.total,
    });
    subsOf.set(key, list);
  }
  return view.names.map((n) => {
    const own = subsOf.get(n.name.toLowerCase()) ?? [];
    return {
      name: n.name,
      category: n.category,
      rows: n.rows,
      total: n.total,
      group: n.group,
      wrapper: own.length > 0,
      unclarified: n.unclarified === true,
      subNames: own,
    };
  });
}
