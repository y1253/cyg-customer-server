import type { QboBankAccount } from '../quickbooks-sync/qbo-bank-match.util';

/** One of the connection's accounts as it is now. */
export interface ChoiceAccount {
  id: number;
  name: string;
  /** BANK | CREDIT_CARD */
  kind: string;
  qboAccountId: string | null;
}

/** What staff picked for it. */
export interface QboChoice {
  id: number;
  /** undefined = as it is; null = automatic. */
  qboAccountId?: string | null;
  qboCreate?: { name: string; type: 'Bank' | 'Credit Card' };
  /** step12 (request #48): the transactions already sent move to the picked account too. */
  moveSent?: boolean;
}

/** The QuickBooks account type a feed posts to: QuickBooks refuses a card expense on a bank account. */
export const qboTypeForKind = (kind: string): 'Bank' | 'Credit Card' =>
  kind === 'CREDIT_CARD' ? 'Credit Card' : 'Bank';

const key = (name: string) => name.trim().toLowerCase();

/** The choices that change something. */
export function changedChoices(
  own: readonly ChoiceAccount[],
  choices: readonly QboChoice[],
): QboChoice[] {
  const now = new Map(own.map((a) => [a.id, a.qboAccountId]));
  return choices.filter(
    (c) =>
      !!c.qboCreate ||
      (c.qboAccountId !== undefined && c.qboAccountId !== now.get(c.id)),
  );
}

/**
 * Request #46 (2026-12-22): why these picks cannot be saved, or null. `live` = QuickBooks'
 * Bank / Credit Card accounts; `usedElsewhere` = QuickBooks account id → the other connected
 * bank account that posts to it. Everything is checked before anything is saved.
 */
export function qboChoiceProblem(
  own: readonly ChoiceAccount[],
  choices: readonly QboChoice[],
  live: readonly QboBankAccount[],
  usedElsewhere: ReadonlyMap<string, string>,
): string | null {
  const byId = new Map(own.map((a) => [a.id, a]));
  const liveById = new Map(live.map((a) => [a.id, a]));
  const names = new Set(live.map((a) => key(a.name)));
  // What each account ends up with, so two accounts never share one.
  const final = new Map<number, string | null>(
    own.map((a) => [a.id, a.qboAccountId]),
  );
  for (const c of changedChoices(own, choices)) {
    const account = byId.get(c.id);
    if (!account) return 'Account not found';
    const wanted = qboTypeForKind(account.kind);
    if (c.qboCreate) {
      if (c.qboCreate.type !== wanted)
        return `${account.name} is a ${wanted.toLowerCase()} account, so its QuickBooks account must be a ${wanted} account.`;
      const name = key(c.qboCreate.name);
      if (names.has(name))
        return `QuickBooks already has an account called "${c.qboCreate.name.trim()}" — choose it from the list.`;
      names.add(name);
      final.set(c.id, null);
      continue;
    }
    if (!c.qboAccountId) {
      final.set(c.id, null);
      continue;
    }
    const picked = liveById.get(c.qboAccountId);
    if (!picked)
      return `QuickBooks no longer has the account picked for ${account.name}.`;
    if (picked.type !== wanted)
      return `"${picked.name}" is a ${picked.type} account in QuickBooks, but ${account.name} needs a ${wanted} account.`;
    const user = usedElsewhere.get(picked.id);
    if (user) return `"${picked.name}" is already used by ${user}.`;
    final.set(c.id, picked.id);
  }
  const used = new Set<string>();
  for (const id of final.values()) {
    if (!id) continue;
    if (used.has(id))
      return `"${liveById.get(id)?.name ?? 'That account'}" is picked for two bank accounts.`;
    used.add(id);
  }
  return null;
}
