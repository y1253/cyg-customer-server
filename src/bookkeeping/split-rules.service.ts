import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Prisma, StatementStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CustomerAccountsService } from './customer-accounts.service';
import { fillNameAnswers } from './custom-column-defaults';
import { bankSideOf, entryFor } from './accruals.util';
import { scopeWhere, type BookScope } from './scope';
import { ruleSplits, stepSplits, type SplitRule } from './split-rules.util';
import { remainderOf, signedLike, splitTotals } from './splits.util';
import { cleanName } from './name-memory.util';
import {
  dropUnusedSubName,
  ensureSplitSubName,
  ensureSubName,
  fileUnderSubNames,
  syncParentSubNames,
} from './sub-name-parents';
import {
  includedTaxes,
  nameTaxKey,
  nameTaxLines,
  type Agency,
} from './tax.util';

const DONE = { deletedAt: null, status: StatementStatus.DONE };

/** What `apply` works on (absent = every row of the book). */
export interface ApplyTarget {
  /** Only these rules (newly picked); absent = every rule picked for the line's name. */
  ruleIds?: number[];
  /** Only rows of these names / sub-names (any case). */
  names?: string[];
  /** Only these transactions (parents) — the rows a statement read just created. */
  transactionIds?: number[];
}

/** step12 (2026-11-22): the split group or the one rule a one-time split uses. */
export type OneTimeUnit = { groupId: number } | { agencyId: number };

/** step12: the rows a one-time split cuts — one transaction, or every row of a name. */
export type OneTimeRows = { transactionId: number } | { name: string };

/** step12: how a one-time split went. */
export interface OneTimeResult {
  /** Transactions cut now. */
  split: number;
  /** Transactions this group / rule had already cut, or with nothing left to cut. */
  skipped: number;
}

/** The one line a rule can split: a transaction, what is left of it. */
interface Line {
  parentId: number;
  /** The row the rule split is carved from — always the transaction itself (step9). */
  sourceId: number;
  /** The key its rules are picked under (its name, or its own-rules sub-name's name). */
  key: string;
  amount: number;
}

type ParentRow = Prisma.BankTransactionGetPayload<{
  include: { splits: true };
}>;

/**
 * step9 part 4 (2026-11-15): split rules (were tax agencies) WRITE splits. A rule picked
 * for a name (`LedgerNameAgency`) splits every existing row of the name once when it is
 * picked, and each new row once when it arrives (statement read, bank feed) — after that
 * they are regular splits the customer edits like any other (user's decisions). Removing a
 * pick leaves the splits it made. A transaction with a sub-name that has its own rules
 * (`SubName.ownAgencies`) is split by that sub-name's picks.
 *
 * step9 (2026-11-17, second request — "all split rules should only apply to root not to a
 * split because if not it never ends"): the system never splits a split. A rule cuts only
 * the transaction itself (what is left of it); a split — the customer's, at any depth, or a
 * rule's — is never cut, whatever its category or sub-name.
 *
 * step9 (2026-11-17): rules run in STEPS (`stepSplits`) — an individual rule cuts what the
 * rules before it left, a split group's rules (`TaxAgency.groupId`) cut the same amount
 * together — so picking rules one at a time or all at once gives the same splits.
 *
 * A rule split is a child `BankTransaction` (`splitRuleId`, `ruleSourceId` = the transaction
 * it was carved from); it simply lowers what the transaction has left. (`ruleSourceId`,
 * `splitRuleId`) makes it once only.
 */
@Injectable()
export class SplitRulesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SplitRulesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: CustomerAccountsService,
  ) {}

  /** The book's live rules, by id. */
  async rules(scope: BookScope): Promise<Map<number, SplitRule>> {
    const rows = await this.prisma.taxAgency.findMany({
      where: {
        ...scopeWhere(scope),
        deletedAt: null,
        // step9 (2026-11-18): a rule in a group is on / off with its group.
        OR: [{ groupId: null, active: true }, { group: { active: true } }],
      },
      include: { rates: true },
      orderBy: { createdAt: 'asc' },
    });
    return new Map(
      rows.map((a) => [
        a.id,
        {
          id: a.id,
          name: a.name,
          category: a.category,
          groupId: a.groupId,
          rates: a.rates.map((r) => ({
            kind: r.kind,
            mode: r.mode,
            rate: Number(r.rate),
            amount: r.amount === null ? null : Number(r.amount),
          })),
        },
      ]),
    );
  }

  /** Split the rows `target` names by their names' rules. Returns how many splits were made. */
  async apply(scope: BookScope, target: ApplyTarget = {}): Promise<number> {
    const rules = await this.rules(scope);
    if (!rules.size) return 0;
    // A pick from before split rules waits for its conversion (`convertBook`).
    const picks = await this.prisma.ledgerNameAgency.findMany({
      where: { ...scopeWhere(scope), appliedAt: { not: null } },
      select: { name: true, agencyId: true, alone: true },
      orderBy: { agencyId: 'asc' },
    });
    const wantRule = (id: number) =>
      rules.has(id) && (!target.ruleIds || target.ruleIds.includes(id));
    // step9 (2026-11-19): a group's rule picked ON ITS OWN cuts like an individual rule.
    const rulesOf = new Map<string, SplitRule[]>();
    for (const p of picks) {
      if (!wantRule(p.agencyId)) continue;
      const k = nameTaxKey(p.name);
      const rule = rules.get(p.agencyId)!;
      rulesOf.set(k, [
        ...(rulesOf.get(k) ?? []),
        p.alone ? { ...rule, groupId: null } : rule,
      ]);
    }
    if (!rulesOf.size) return 0;
    const ownSubs = await this.ownRuleSubNames(scope);
    const parents = await this.parentsFor(scope, target, ownSubs);
    let made = 0;
    const touched: number[] = [];
    for (const p of parents) {
      const lines = [this.lineOf(p, ownSubs)];
      const done = new Set(
        p.splits
          .filter((s) => s.splitRuleId !== null)
          .map((s) => `${s.ruleSourceId}:${s.splitRuleId}`),
      );
      let n = 0;
      for (const line of lines) {
        const todo = (rulesOf.get(line.key) ?? []).filter(
          (r) => !done.has(`${line.sourceId}:${r.id}`),
        );
        if (!todo.length) continue;
        // step9 (2026-11-17): individual rules one after another, a group together.
        const splits = stepSplits(line.amount, todo);
        if (!splits.length) continue;
        n += await this.write(scope, p, line, splits);
      }
      if (n) {
        made += n;
        touched.push(p.id);
      }
    }
    if (touched.length) await syncParentSubNames(this.prisma, scope, touched);
    return made;
  }

  /**
   * step12 (2026-11-22, user's request): a ONE-TIME split from the ledger — a split group or
   * one rule cuts one transaction, or every EXISTING row of a name, with no pick saved (later
   * rows are not cut). The usual once-only guard (`ruleSourceId`, `splitRuleId`) skips a
   * transaction it already cut.
   *
   * step12 (2026-11-23, user's request): the TRANSACTION goes under "<name> - <its category> -
   * <group or rule>" (`ensureSplitSubName`, reused by every later one-time split by it), and
   * that sub-name has the group / rule as its own pick (applied, so nothing is cut twice). The
   * pieces get the usual names, like any rule split ("Walmart - GST").
   */
  async applyOnce(
    scope: BookScope,
    unit: OneTimeUnit,
    rows: OneTimeRows,
  ): Promise<OneTimeResult> {
    const { todo, key, label, alone } = await this.oneTimeRules(scope, unit);
    const parents = await this.parentsFor(
      scope,
      'transactionId' in rows
        ? { transactionIds: [rows.transactionId] }
        : { names: [rows.name] },
      new Map(),
    );
    if ('transactionId' in rows && !parents.length)
      throw new BadRequestException(
        'Split rules cut a whole transaction of a read statement — not a split',
      );
    let split = 0;
    const touched: number[] = [];
    const left = new Set<number>();
    const picked = new Set<number>();
    for (const p of parents) {
      const line = this.lineOf(p, new Map());
      const done = new Set(
        p.splits
          .filter((s) => s.splitRuleId !== null)
          .map((s) => `${s.ruleSourceId}:${s.splitRuleId}`),
      );
      const rules = todo.filter((r) => !done.has(`${line.sourceId}:${r.id}`));
      const splits = rules.length ? stepSplits(line.amount, rules) : [];
      if (!splits.length) continue;
      const name = cleanName(p.name);
      if (name) {
        const sub = await ensureSplitSubName(
          this.prisma,
          scope,
          name,
          p.offsetAccount,
          key,
          label,
        );
        if (!picked.has(sub.id)) {
          await this.pickOnce(scope, sub.name, todo, alone);
          picked.add(sub.id);
        }
        if (p.subNameId !== sub.id) {
          await this.prisma.bankTransaction.update({
            where: { id: p.id },
            data: { subNameId: sub.id },
          });
          if (p.subNameId !== null) left.add(p.subNameId);
        }
      }
      await this.write(scope, p, line, splits);
      split++;
      touched.push(p.id);
    }
    for (const id of left) await dropUnusedSubName(this.prisma, scope, id);
    if (touched.length) await syncParentSubNames(this.prisma, scope, touched);
    return { split, skipped: parents.length - split };
  }

  /**
   * step12 (2026-11-23): a one-time split's sub-name has the group / rule as its own pick —
   * marked applied (`applyOnce` cuts now; the once-only guard keeps it from cutting again).
   */
  private async pickOnce(
    scope: BookScope,
    subName: string,
    todo: SplitRule[],
    alone: boolean,
  ): Promise<void> {
    // MySQL compares names case-insensitively.
    const has = await this.prisma.ledgerNameAgency.findMany({
      where: { ...scopeWhere(scope), name: subName },
      select: { agencyId: true },
    });
    const ids = new Set(has.map((h) => h.agencyId));
    const data = todo
      .filter((r) => !ids.has(r.id))
      .map((r) => ({
        ...scopeWhere(scope),
        name: subName,
        agencyId: r.id,
        alone,
        appliedAt: new Date(),
      }));
    if (data.length) await this.prisma.ledgerNameAgency.createMany({ data });
  }

  /**
   * step12: a one-time split's live rules, its sub-name key and its label. `alone` = one rule
   * of a group used on its own (its pick says so).
   */
  private async oneTimeRules(
    scope: BookScope,
    unit: OneTimeUnit,
  ): Promise<{
    todo: SplitRule[];
    key: string;
    label: string;
    alone: boolean;
  }> {
    const rules = await this.rules(scope);
    if ('groupId' in unit) {
      const group = await this.prisma.splitGroup.findFirst({
        where: { id: unit.groupId, ...scopeWhere(scope), deletedAt: null },
        select: { id: true, name: true, active: true },
      });
      if (!group) throw new NotFoundException('Split group not found');
      if (!group.active)
        throw new BadRequestException(`“${group.name}” is switched off`);
      const todo = [...rules.values()].filter((r) => r.groupId === group.id);
      if (!todo.length)
        throw new BadRequestException(`“${group.name}” has no split rules`);
      return { todo, key: `g${group.id}`, label: group.name, alone: false };
    }
    const agency = await this.prisma.taxAgency.findFirst({
      where: { id: unit.agencyId, ...scopeWhere(scope), deletedAt: null },
      select: { id: true, name: true },
    });
    if (!agency) throw new NotFoundException('Split rule not found');
    const rule = rules.get(agency.id);
    if (!rule)
      throw new BadRequestException(`“${agency.name}” is switched off`);
    // One rule of a group used on its own cuts like an individual rule.
    return {
      todo: [{ ...rule, groupId: null }],
      key: `r${agency.id}`,
      label: agency.name,
      alone: rule.groupId !== null,
    };
  }

  /** The rows a statement read / bank feed just created get their names' rules (never throws). */
  async applyToNew(scope: BookScope, transactionIds: number[]): Promise<void> {
    if (!transactionIds.length) return;
    try {
      // step9 (2026-11-17, second request): a wrapper name's new rows take their sub-name
      // first, so its own rules decide.
      await fileUnderSubNames(this.prisma, scope);
      const made = await this.apply(scope, { transactionIds });
      // step9 (2026-11-19): the new rows' names' default answers in the custom columns.
      await fillNameAnswers(this.prisma, scope, { transactionIds });
      if (made)
        this.logger.log(
          `book ${scope.bookId}: ${made} rule split(s) on ${transactionIds.length} new row(s)`,
        );
    } catch (err) {
      this.logger.warn(
        `book ${scope.bookId}: split rules not applied to new rows: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Sub-names with their own rules: id → the name their picks are keyed by. */
  private async ownRuleSubNames(
    scope: BookScope,
  ): Promise<Map<number, string>> {
    const subs = await this.prisma.subName.findMany({
      where: { bookId: scope.bookId, ownAgencies: true },
      select: { id: true, name: true },
    });
    return new Map(subs.map((s) => [s.id, s.name]));
  }

  private async parentsFor(
    scope: BookScope,
    target: ApplyTarget,
    ownSubs: ReadonlyMap<number, string>,
  ): Promise<ParentRow[]> {
    const or: Prisma.BankTransactionWhereInput[] = [];
    if (target.names) {
      const keys = new Set(target.names.map(nameTaxKey));
      const subIds = [...ownSubs]
        .filter(([, name]) => keys.has(nameTaxKey(name)))
        .map(([id]) => id);
      // MySQL compares names case-insensitively.
      or.push({ name: { in: target.names } });
      if (keys.has(nameTaxKey(null))) or.push({ name: null });
      if (subIds.length) or.push({ subNameId: { in: subIds } });
    }
    return this.prisma.bankTransaction.findMany({
      where: {
        ...scopeWhere(scope),
        splitOfId: null,
        statement: DONE,
        ...(target.transactionIds && { id: { in: target.transactionIds } }),
        ...(or.length && { OR: or }),
      },
      include: { splits: { orderBy: { id: 'asc' } } },
    });
  }

  /**
   * A transaction's one line: what is left of it — the line holding the description — keyed
   * by its sub-name when that has its own rules, else by its name. step9 (2026-11-17, second
   * request): its splits are never lines; the system never splits a split.
   */
  private lineOf(p: ParentRow, ownSubs: ReadonlyMap<number, string>): Line {
    const totals = splitTotals(
      p.splits.map((s) => ({
        splitOfId: s.splitOfId,
        amount: Number(s.amount),
      })),
    );
    return {
      parentId: p.id,
      sourceId: p.id,
      key: nameTaxKey(
        (p.subNameId !== null && ownSubs.get(p.subNameId)) || p.name,
      ),
      amount: remainderOf({ ...p, amount: Number(p.amount) }, totals),
    };
  }

  /** Writes a line's rule splits. Returns how many. */
  private async write(
    scope: BookScope,
    p: ParentRow,
    line: Line,
    splits: ReturnType<typeof ruleSplits>,
    names: ReadonlyArray<string | null> = [],
  ): Promise<number> {
    const parentAmount = Number(p.amount);
    const bank = bankSideOf(
      parentAmount,
      p.debitAccount,
      p.creditAccount,
      p.accrualType,
    );
    const subOf = new Map<string, number | null>();
    for (const s of splits) {
      if (subOf.has(s.category)) continue;
      // The name's own category needs no sub-name ("Walmart - GST" otherwise).
      subOf.set(
        s.category,
        p.name && s.category !== p.offsetAccount
          ? (await ensureSubName(this.prisma, scope, p.name, s.category, false))
              .id
          : null,
      );
    }
    await this.prisma.$transaction(
      splits.map((s, i) =>
        this.prisma.bankTransaction.create({
          data: {
            ...scopeWhere(scope),
            statementId: p.statementId,
            position: p.position,
            pendingDate: p.pendingDate,
            postingDate: p.postingDate,
            description: p.description,
            name: names[i] ?? p.name,
            subNameId: names[i] ? null : subOf.get(s.category),
            amount: signedLike(parentAmount, s.amount, p.accrualType).toFixed(
              2,
            ),
            offsetAccount: s.category,
            // The transaction's sign decides the sides.
            ...entryFor(parentAmount, bank, s.category, p.accrualType),
            manualEdit: true,
            splitOfId: p.id,
            accrualType: p.accrualType,
            accrualKindId: p.accrualKindId,
            splitRuleId: s.ruleId,
            ruleSourceId: line.sourceId,
          },
        }),
      ),
    );
    return splits.length;
  }

  // ---- step9 part 4: the one-time conversion of the tax lines computed on read ----

  /**
   * Until step9 part 4 a name's agencies taxed its rows ON READ. Each book's lines are
   * written once as real rule splits — the same amounts the ledger showed (`includedTaxes`
   * over the line's rates, the line's category type deciding sales / purchase), the line's
   * custom name (one-time `TransactionTax.name`, else the "Always" `lineName`) as the
   * split's name — so no book changes. 80 s after start, every book with a pick not yet
   * applied (`LedgerNameAgency.appliedAt` null — every pick made since is applied at once);
   * then its picks are marked applied and its `TransactionTax` rows (they only held those
   * names) deleted, so it runs once.
   */
  onApplicationBootstrap(): void {
    setTimeout(() => void this.convertAll(), 80_000).unref();
  }

  async convertAll(): Promise<void> {
    try {
      const books = await this.prisma.ledgerNameAgency.groupBy({
        by: ['customerId', 'bookId', 'companyId'],
        where: { appliedAt: null },
      });
      for (const b of books) {
        const made = await this.convertBook(b);
        if (made)
          this.logger.log(
            `book ${b.bookId}: ${made} tax line(s) written as rule splits`,
          );
      }
    } catch (err) {
      this.logger.warn(
        `tax lines not converted: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async convertBook(scope: BookScope): Promise<number> {
    const picks = await this.prisma.ledgerNameAgency.findMany({
      where: { ...scopeWhere(scope), appliedAt: null },
      select: { name: true, agencyId: true, lineName: true },
    });
    if (!picks.length) return 0;
    const [agencyRows, named, ctx, ownSubs] = await Promise.all([
      this.prisma.taxAgency.findMany({
        where: {
          ...scopeWhere(scope),
          deletedAt: null,
          // step9 (2026-11-18): a rule in a group is on / off with its group.
          OR: [{ groupId: null, active: true }, { group: { active: true } }],
        },
        include: { rates: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.transactionTax.findMany({
        where: { ...scopeWhere(scope), name: { not: null } },
        select: { transactionId: true, agencyId: true, name: true },
      }),
      this.typeContext(scope),
      this.ownRuleSubNames(scope),
    ]);
    // The old rates were percents only.
    const agencies: Agency[] = agencyRows.map((a) => ({
      id: a.id,
      name: a.name,
      rates: Object.fromEntries(
        a.rates
          .filter((r) => r.mode === 'PERCENT')
          .map((r) => [r.kind, Number(r.rate)]),
      ),
    }));
    const agenciesOf = new Map<string, number[]>();
    for (const p of picks) {
      const key = nameTaxKey(p.name);
      agenciesOf.set(key, [...(agenciesOf.get(key) ?? []), p.agencyId]);
    }
    const nameOf = new Map(
      named.map((n) => [`${n.transactionId}:${n.agencyId}`, n.name]),
    );
    const alwaysOf = new Map(
      picks.flatMap((p) =>
        p.lineName
          ? [[`${nameTaxKey(p.name)}:${p.agencyId}`, p.lineName] as const]
          : [],
      ),
    );
    const parents = await this.prisma.bankTransaction.findMany({
      where: { ...scopeWhere(scope), splitOfId: null, statement: DONE },
      include: { splits: { orderBy: { id: 'asc' } } },
    });
    let made = 0;
    for (const p of parents) {
      // step9 (2026-11-17, second request): the transaction only, never its splits.
      const lines = [this.lineOf(p, ownSubs)];
      const taxed = nameTaxLines(
        lines.map((l) => ({
          id: l.sourceId,
          name: l.key,
          // The old rule: the line's own category decides sales / purchase.
          offsetAccount: p.offsetAccount,
          amount: l.amount,
        })),
        agenciesOf,
        agencies,
        ctx,
      );
      if (!taxed.size) continue;
      for (const line of lines) {
        const tl = taxed.get(line.sourceId);
        if (!tl?.length) continue;
        const amounts = includedTaxes(
          line.amount,
          tl.map((t) => t.rate),
        );
        const splits = tl
          .map((t, i) => ({
            ruleId: t.agencyId,
            category: t.agency,
            amount: amounts[i],
          }))
          .filter((s) => s.amount > 0);
        if (!splits.length) continue;
        const names = tl.map(
          (t) =>
            nameOf.get(`${line.sourceId}:${t.agencyId}`) ??
            alwaysOf.get(`${line.key}:${t.agencyId}`) ??
            null,
        );
        made += await this.write(scope, p, line, splits, names);
      }
    }
    await this.prisma.$transaction([
      this.prisma.ledgerNameAgency.updateMany({
        where: { ...scopeWhere(scope), appliedAt: null },
        data: { appliedAt: new Date() },
      }),
      this.prisma.transactionTax.deleteMany({ where: scopeWhere(scope) }),
    ]);
    // Tax sub-names made ahead for names whose rows had no line: nothing points at them.
    const used = await this.prisma.bankTransaction.groupBy({
      by: ['subNameId'],
      where: { ...scopeWhere(scope), subNameId: { not: null } },
    });
    const usedIds = new Set(used.map((u) => u.subNameId));
    const names = new Set(agencyRows.map((a) => a.name));
    const empty = (
      await this.prisma.subName.findMany({
        where: { bookId: scope.bookId },
        select: { id: true, category: true },
      })
    ).filter((s) => names.has(s.category) && !usedIds.has(s.id));
    if (empty.length)
      await this.prisma.subName.deleteMany({
        where: { id: { in: empty.map((s) => s.id) } },
      });
    await syncParentSubNames(this.prisma, scope);
    return made;
  }

  private async typeContext(scope: BookScope) {
    const [overrides, custom, agencies] = await Promise.all([
      this.accounts.overrides(scope),
      this.accounts.types(scope),
      this.prisma.taxAgency.findMany({
        where: scopeWhere(scope),
        select: { name: true },
      }),
    ]);
    return {
      overrides,
      custom,
      liabilities: new Set(agencies.map((a) => a.name)),
    };
  }
}
