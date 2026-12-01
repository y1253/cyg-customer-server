/**
 * step11 part 7 (2026-11-30): what a row was last pushed to QuickBooks with
 * (`BankTransaction.qboRefs`) — its payee and the account of each of its categories.
 *
 * User's rule: QuickBooks keeps its own payees and accounts. A merge in our books (two names,
 * two sub-names, two categories) never moves a transaction already in QuickBooks — the merge
 * re-keys these refs to the row's new name / category, so the push finds them again. A real
 * change (another category, another name) no longer matches, and the push resolves it anew.
 */

/** Who the row was pushed under: our side of it (the key) and QuickBooks' payee. */
export interface QboPayeeRef {
  name: string | null;
  subNameId: number | null;
  mix: boolean;
  id: string;
  type: 'Vendor' | 'Customer' | 'Employee';
}

export interface QboRowRefs {
  payee: QboPayeeRef | null;
  /** Our category → the QuickBooks account id it was sent to. */
  accounts: Record<string, string>;
  /**
   * step11 part 8: a row brought in FROM QuickBooks (no Plaid account) — the QuickBooks bank /
   * card account it is in.
   */
  bank?: { id: string; kind: 'BANK' | 'CREDIT_CARD' };
  /**
   * step11 part 8: QuickBooks holds lines we cannot rebuild (items) — the push never writes it,
   * so an edit here does not wipe them there.
   */
  locked?: boolean;
}

/** Our side of a payee: the row's name and sub-name, and whether it went as "-mix". */
export interface QboPayeeKey {
  name: string | null;
  subNameId: number | null;
  mix: boolean;
}

const PAYEE_TYPES = ['Vendor', 'Customer', 'Employee'];

/** The stored JSON, checked — anything malformed counts as nothing stored. */
export function parseQboRefs(value: unknown): QboRowRefs {
  const out: QboRowRefs = { payee: null, accounts: {} };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const v = value as Record<string, unknown>;
  const p = v.payee as Record<string, unknown> | null | undefined;
  if (
    p &&
    typeof p === 'object' &&
    typeof p.id === 'string' &&
    typeof p.type === 'string' &&
    PAYEE_TYPES.includes(p.type)
  ) {
    out.payee = {
      name: typeof p.name === 'string' ? p.name : null,
      subNameId: typeof p.subNameId === 'number' ? p.subNameId : null,
      mix: p.mix === true,
      id: p.id,
      type: p.type as QboPayeeRef['type'],
    };
  }
  const a = v.accounts;
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    for (const [category, id] of Object.entries(a as Record<string, unknown>))
      if (typeof id === 'string' && id) out.accounts[category] = id;
  }
  const bank = v.bank as Record<string, unknown> | null | undefined;
  if (bank && typeof bank === 'object' && typeof bank.id === 'string')
    out.bank = {
      id: bank.id,
      kind: bank.kind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK',
    };
  if (v.locked === true) out.locked = true;
  return out;
}

const sameName = (a: string | null, b: string | null): boolean =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** The stored payee, while the row is still the same name / sub-name / mix. */
export function reusablePayee(
  refs: QboRowRefs,
  key: QboPayeeKey,
): { id: string; type: QboPayeeRef['type'] } | null {
  const p = refs.payee;
  if (!p) return null;
  if (
    !sameName(p.name, key.name) ||
    p.subNameId !== key.subNameId ||
    p.mix !== key.mix
  )
    return null;
  return { id: p.id, type: p.type };
}

/** The stored account of a category, while QuickBooks still has it (`live` = its active ids). */
export function reusableAccount(
  refs: QboRowRefs,
  category: string,
  live: ReadonlySet<string>,
): string | null {
  const id = refs.accounts[category];
  return id && live.has(id) ? id : null;
}

/** A category renamed / merged away in our books: its account follows (`to` already there wins). */
export function rekeyAccounts(
  refs: QboRowRefs,
  from: string,
  to: string,
): QboRowRefs | null {
  const key = Object.keys(refs.accounts).find(
    (c) => c.toLowerCase() === from.toLowerCase(),
  );
  if (key === undefined || key === to) return null;
  const accounts = { ...refs.accounts };
  const id = accounts[key];
  delete accounts[key];
  if (!(to in accounts)) accounts[to] = id;
  return { ...refs, accounts };
}

/** A row moved by a name / sub-name merge: it keeps its payee under its new name. */
export function rekeyPayee(
  refs: QboRowRefs,
  now: { name: string | null; subNameId: number | null },
): QboRowRefs | null {
  if (!refs.payee) return null;
  if (
    sameName(refs.payee.name, now.name) &&
    refs.payee.subNameId === now.subNameId
  )
    return null;
  return {
    ...refs,
    payee: { ...refs.payee, name: now.name, subNameId: now.subNameId },
  };
}
