import { qboText } from './qbo-mapping.util';

/** A QuickBooks payee as the relink sees it. */
export interface QboPayee {
  id: string;
  type: 'Vendor' | 'Customer' | 'Employee';
  name: string;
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
