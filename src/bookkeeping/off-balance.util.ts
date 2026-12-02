/**
 * 2026-12-02: lines that do NOT move the balance a statement prints.
 *
 * A mortgage / loan statement (EastRise "Loan Payment Notice", customer 42, book 128) prints
 * the PRINCIPAL owed, and lists the whole payment in parts:
 *
 *   Starting Principal Balance                       402,166.56
 *   Dividends                            0.07
 *   Regular Payment - Note Interest  2,348.27
 *   Regular Payment - Note Balance     584.27        401,582.29
 *   Regular Payment - Escrow Balance   827.52
 *
 * Only the Note Balance (principal) line moves the balance; interest, escrow, escrow tax
 * disbursements and dividends paid into escrow are printed but never reach it. All nine of
 * that customer's statements failed "opening + rows = closing" by exactly the interest +
 * escrow, and no re-read could fix it. The reader now flags such a line `outsideBalance`,
 * and it is set aside here, before any check, and never booked (the payment itself is in
 * the chequing account the money left). PURE.
 */

interface OffBalancePage<T> {
  transactions: T[];
}

/**
 * The pages without their `outsideBalance` rows, and those rows. Pages that lose nothing
 * are returned as they are.
 */
export function setAsideOffBalance<
  T extends { outsideBalance?: boolean },
  P extends OffBalancePage<T>,
>(pages: readonly P[]): { pages: P[]; setAside: T[] } {
  const setAside: T[] = [];
  const out = pages.map((p) => {
    const keep = p.transactions.filter((t) => {
      if (t.outsideBalance !== true) return true;
      setAside.push(t);
      return false;
    });
    return keep.length === p.transactions.length
      ? p
      : { ...p, transactions: keep };
  });
  return { pages: out, setAside };
}
