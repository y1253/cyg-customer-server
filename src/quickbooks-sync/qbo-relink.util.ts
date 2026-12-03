import { qboText } from './qbo-mapping.util';

/** A QuickBooks payee as the relink sees it. */
export interface QboPayee {
  id: string;
  type: 'Vendor' | 'Customer' | 'Employee';
  name: string;
  /** step8 (2026-12-03): "Parent:Child" for a sub-customer — what its transactions call it. */
  fullName?: string;
}

/** A name or sub-name of ours with its current link (null = not linked). */
export interface RelinkTarget {
  id: number;
  name: string;
  qboId: string | null;
  qboType: string | null;
}

export interface RelinkChange {
  id: number;
  qboId: string;
  qboType: QboPayee['type'];
  linkedAs: string;
}

/** How a name is compared with a QuickBooks DisplayName (QuickBooks ignores case). */
export const relinkKey = (name: string): string =>
  qboText(name).toLowerCase();

const isMix = (name: string): boolean => /-mix\s*$/i.test(name);

/**
 * step8 (2026-12-02): which of our names / sub-names QuickBooks has a payee of EXACTLY that
 * name, and is not yet linked to it. QuickBooks' DisplayName is unique across Vendor /
 * Customer / Employee, so an exact match is the payee — a stale or wrong link (a Vendor the
 * push once made for a QuickBooks Customer) is overwritten. A "<name>-mix" payee is ours
 * (a split's payee) and never links anything; a name with no exact match is left alone,
 * whatever it is linked to (a sub-name linked under QuickBooks' own spelling stays linked).
 */
export function relinkPlan(
  targets: readonly RelinkTarget[],
  payees: readonly QboPayee[],
): RelinkChange[] {
  const byKey = new Map<string, QboPayee | null>();
  for (const p of payees) {
    if (!p.id || !p.name || isMix(p.name)) continue;
    const key = relinkKey(p.name);
    if (!key) continue;
    // Two payees of one spelling (QuickBooks should refuse it): match neither.
    byKey.set(key, byKey.has(key) ? null : p);
  }
  // step8 (2026-12-03): a sub-customer is also found by its "Parent:Child" name (what the
  // import and the pull call it); a DisplayName of that spelling always wins.
  for (const p of payees) {
    if (!p.id || !p.fullName || isMix(p.name)) continue;
    const key = relinkKey(p.fullName);
    if (key && key !== relinkKey(p.name) && !byKey.has(key)) byKey.set(key, p);
  }
  const out: RelinkChange[] = [];
  for (const t of targets) {
    const key = relinkKey(t.name);
    if (!key || isMix(t.name)) continue;
    const p = byKey.get(key);
    if (!p) continue;
    if (t.qboId === p.id && t.qboType === p.type) continue;
    out.push({ id: t.id, qboId: p.id, qboType: p.type, linkedAs: p.name });
  }
  return out;
}

/** One group of a book's top-level rows: whose they are and the QuickBooks payee they carry. */
export interface PayeeRefRow {
  /** `n:<name key>` for a name's own rows, `s:<sub-name id>` for a sub-name's. */
  owner: string;
  /** `qboRefs.payee.id` — null when the row carries none. */
  payeeId: string | null;
  /** `qboRefs.payee.mix` — a "<name>-mix" payee never links a name. */
  mix: boolean;
}

/**
 * step8 (2026-12-03): links a name / sub-name the spelling could not — every one of its rows
 * that carries a QuickBooks payee (`qboRefs.payee`, written by the push and by "Sync from
 * QuickBooks") points at the SAME live payee, so that payee is it. Two payees, a "-mix"
 * payee, or a payee QuickBooks no longer has = left alone. Only unlinked owners are asked.
 */
export function refLinkPlan(
  rows: readonly PayeeRefRow[],
  payees: readonly QboPayee[],
  unlinked: ReadonlySet<string>,
): Map<string, QboPayee> {
  const live = new Map(
    payees.filter((p) => p.id && !isMix(p.name)).map((p) => [p.id, p]),
  );
  const seen = new Map<string, Set<string> | null>();
  for (const r of rows) {
    if (!unlinked.has(r.owner) || !r.payeeId) continue;
    if (seen.get(r.owner) === null) continue;
    if (r.mix) {
      seen.set(r.owner, null);
      continue;
    }
    const ids = seen.get(r.owner) ?? new Set<string>();
    ids.add(r.payeeId);
    seen.set(r.owner, ids);
  }
  const out = new Map<string, QboPayee>();
  for (const [owner, ids] of seen) {
    if (!ids || ids.size !== 1) continue;
    const payee = live.get([...ids][0]);
    if (payee) out.set(owner, payee);
  }
  return out;
}

/**
 * step8 (2026-12-03): a name with sub-names is never a QuickBooks payee itself, so it has no
 * link — but the Names filter places it by its OWN group. It takes the type its linked
 * sub-names share (all one type); mixed types or none = null (its category decides, as before).
 */
export function wrapperQboType(
  subTypes: ReadonlyArray<string | null>,
): QboPayee['type'] | null {
  const types = new Set(subTypes.filter((t): t is string => !!t));
  if (types.size !== 1) return null;
  const [type] = [...types];
  return type === 'Vendor' || type === 'Customer' || type === 'Employee'
    ? type
    : null;
}
