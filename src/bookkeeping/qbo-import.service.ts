import { Injectable, Logger } from '@nestjs/common';
import { toE164 } from '../customer-auth/phone-number.util';
import { PrismaService } from '../prisma/prisma.service';
import { pushedRowsOf, rekeyQboPayees } from '../quickbooks-sync/qbo-refs';
import { chartTwinOf } from './category-key.util';
import { groupForQboType } from './qbo-group-lock';
import { normalizeAccount, UNCATEGORIZED } from './chart-of-accounts';
import {
  CustomColumnsService,
  qboColumnKind,
  type QboColumnKind,
} from './custom-columns.service';
import { CustomerAccountsService } from './customer-accounts.service';
import { NameMemoryService } from './name-memory.service';
import { cleanName } from './name-memory.util';
import {
  accountTypeOf,
  analyze,
  cleanTxns,
  isUncategorizedQbo,
  isMixPayee,
  nameKey,
  type BookRow,
  type ExistingRule,
  type ImportAnalysis,
  type QboMatch,
} from './qbo-import.util';
import { bookLabel, scopeWhere, type BookScope } from './scope';
import { ensureSubName, ledgerNameId, wrapperNames } from './sub-name-parents';
import { SubNamesService } from './sub-names.service';
import { parseNameFields, TaxService, type NameField } from './tax.service';

/** What the admin decided — the rules to make (built by the internal API). */
export interface ImportPlan {
  categories: Array<{ name: string; type: string | null }>;
  names: Array<{
    payee: string;
    /** Our names renamed to the payee. */
    aliases: string[];
    /** Its one category; null = none. */
    category: string | null;
    /** Sub-names instead of one category: each description → its category. */
    split: Array<{ key: string; category: string }> | null;
    /** The categories it gets a sub-name for (split only). */
    splitCategories: string[];
  }>;
  descriptions: Array<{ key: string; payee: string; category: string | null }>;
  /** step11 part 3: QuickBooks' class / custom fields → linked columns of the book. */
  columns: Array<{
    kind: QboColumnKind;
    /** FIELD: the DefinitionId. */
    ref: string | null;
    name: string;
    options: string[];
  }>;
  /** Each payee's (category set = its sub-name's) most used class / field value. */
  defaults: Array<{
    payee: string;
    category: string | null;
    kind: QboColumnKind;
    ref: string | null;
    value: string;
  }>;
  /** step11 part 4: a matched transaction's (or split's) own value — empty cells only. */
  cells: Array<{
    transactionId: number;
    kind: QboColumnKind;
    ref: string | null;
    value: string;
  }>;
  /** step11 part 5: QuickBooks' sales taxes as split rules (In = SALES, Out = PURCHASE)… */
  splitRules: Array<{
    name: string;
    rates: Array<{ kind: 'SALES' | 'PURCHASE'; rate: number }>;
  }>;
  /** …a tax code of several rates as a split group of those rules… */
  splitGroups: Array<{ name: string; rules: string[] }>;
  /** …and each payee's (or its sub-name's) usual tax as its pick. */
  namePicks: Array<{
    payee: string;
    category: string | null;
    group: string | null;
    rule: string | null;
    alone: boolean;
  }>;
  /** step11 part 5: each payee's QuickBooks profile and the payee it is there. */
  profiles: Array<{
    payee: string;
    qboId: string;
    qboType: 'Vendor' | 'Customer' | 'Employee';
    fields: NameField[];
  }>;
}

export interface ImportResult {
  rules: number;
  categoriesCreated: string[];
  subNames: number;
  errors: string[];
  /** step11 part 3: linked columns made or found, and name defaults set. */
  columns: number;
  defaults: number;
  /** step11 part 4: transaction cells filled with their own QuickBooks value. */
  cells: number;
  /** step11 part 5: split rules made, names / sub-names given one, profiles filled. */
  splitRules: number;
  namePicks: number;
  profiles: number;
}

/**
 * 2026-12-02: the plan without the payees our push made (a sub-name's own vendor, a "-mix"
 * one) — a plan made before the analysis skipped them must not rename, make or fill a name for
 * them either. Aliases naming one are dropped too.
 */
export function withoutOwnPayees(
  plan: ImportPlan,
  own: ReadonlySet<string>,
): ImportPlan {
  const ours = (payee: string): boolean =>
    own.has(nameKey(payee)) || isMixPayee(payee);
  return {
    ...plan,
    names: plan.names
      .filter((n) => !ours(n.payee))
      .map((n) => ({ ...n, aliases: n.aliases.filter((a) => !ours(a)) })),
    descriptions: plan.descriptions.filter((d) => !ours(d.payee)),
    defaults: plan.defaults.filter((d) => !ours(d.payee)),
    namePicks: plan.namePicks.filter((p) => !ours(p.payee)),
    profiles: plan.profiles.filter((p) => !ours(p.payee)),
  };
}

const str = (v: unknown, max = 191): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';

/**
 * step11.md (2026-11-25): the QuickBooks import on the customer side — the book's rows and
 * rules for the analysis, and the rules the admin's answers make. Called only by the
 * internal API (`/api/staff/books/:companyId/qbo-import/*`).
 */
@Injectable()
export class QboImportService {
  private readonly logger = new Logger(QboImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: CustomerAccountsService,
    private readonly names: NameMemoryService,
    private readonly columns: CustomColumnsService,
    private readonly tax: TaxService,
    private readonly subNames: SubNamesService,
  ) {}

  async analyze(
    scope: BookScope,
    input: { since?: unknown; txns?: unknown },
  ): Promise<ImportAnalysis> {
    const since =
      typeof input.since === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input.since)
        ? input.since.slice(0, 10)
        : null;
    const txns = cleanTxns(input.txns);
    const [rows, rules, ownPayees] = await Promise.all([
      this.rowsSince(scope, since),
      this.rules(scope),
      this.ownPayees(scope),
    ]);
    const result = analyze({ since, txns, rows, rules, ownPayees });
    await this.withSplits(result.matches);
    this.logger.log(
      `${bookLabel(scope)}: QuickBooks import analysed ${txns.length} transaction(s), ` +
        `${result.stats.matched} matched, ${result.names.length} payee(s), ` +
        `${result.questions.length} question(s)`,
    );
    return result;
  }

  /** step11 part 4: each matched row's splits (their own QuickBooks values go on them). */
  private async withSplits(matches: QboMatch[]): Promise<void> {
    const byRow = new Map(matches.map((m) => [m.transactionId, m]));
    for (let i = 0; i < matches.length; i += 1000) {
      const splits = await this.prisma.bankTransaction.findMany({
        where: {
          splitOfId: {
            in: matches.slice(i, i + 1000).map((m) => m.transactionId),
          },
        },
        select: { id: true, splitOfId: true, offsetAccount: true },
      });
      for (const sp of splits)
        byRow
          .get(sp.splitOfId!)
          ?.splits.push({ id: sp.id, category: sp.offsetAccount });
    }
  }

  private async rowsSince(
    scope: BookScope,
    since: string | null,
  ): Promise<BookRow[]> {
    const from = since ? new Date(`${since}T00:00:00Z`) : null;
    const rows = await this.prisma.bankTransaction.findMany({
      where: {
        ...scopeWhere(scope),
        splitOfId: null,
        // step8 (2026-12-17): an accrual is not a bank transaction QuickBooks could match.
        accrualType: null,
        statement: { status: 'DONE', deletedAt: null },
        ...(from
          ? {
              OR: [
                { postingDate: { gte: from } },
                { pendingDate: { gte: from } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        postingDate: true,
        pendingDate: true,
        amount: true,
        description: true,
        name: true,
        offsetAccount: true,
        statement: {
          select: {
            accountName: true,
            plaidAccount: { select: { qboAccountId: true } },
          },
        },
      },
    });
    return rows.map((r) => {
      const date = r.postingDate ?? r.pendingDate;
      return {
        id: r.id,
        date: date ? date.toISOString().slice(0, 10) : null,
        cents: Math.round(Number(r.amount) * 100),
        description: r.description,
        name: r.name,
        category: r.offsetAccount,
        qboAccountId: r.statement.plaidAccount?.qboAccountId ?? null,
        accountName: r.statement.accountName,
      };
    });
  }

  /**
   * 2026-12-02: the QuickBooks payees our push made for this book's sub-names (each is its own
   * payee, step11 part 7) — by the sub-name's name and the name it was linked as. They come
   * back from QuickBooks looking like names of their own; they never are.
   */
  private async ownPayees(scope: BookScope): Promise<Set<string>> {
    const subs = await this.prisma.subName.findMany({
      where: { bookId: scope.bookId },
      select: { name: true, qboLinkedAs: true },
    });
    const keys = new Set<string>();
    for (const s of subs) {
      keys.add(nameKey(s.name));
      if (s.qboLinkedAs) keys.add(nameKey(s.qboLinkedAs));
    }
    return keys;
  }

  private async rules(scope: BookScope): Promise<ExistingRule[]> {
    const rows = await this.prisma.customerNameRule.findMany({
      where: {
        ...scopeWhere(scope),
        matchType: { in: ['NAME', 'DESCRIPTION'] },
      },
      select: { matchType: true, matchKey: true, name: true, category: true },
    });
    return rows.map((r) => ({
      matchType: r.matchType === 'NAME' ? 'NAME' : 'DESCRIPTION',
      matchKey: r.matchKey,
      name: r.name,
      category: r.category,
    }));
  }

  /**
   * Makes the rules. Order matters: categories first (a rule may only name a category the
   * book has), then the sub-names of split payees (so their description rules can point at
   * them), then renames, categories and description rules — all saved by `NameMemoryService`
   * the way the customer's own edits are, so their rows are re-filed now.
   */
  async apply(scope: BookScope, raw: unknown): Promise<ImportResult> {
    const plan = withoutOwnPayees(cleanPlan(raw), await this.ownPayees(scope));
    const errors: string[] = [];
    const { map, created } = await this.categories(
      scope,
      plan.categories,
      errors,
    );
    // step11 part 6: QuickBooks' spelling wins over the built-in chart's ("Office expenses"
    // over "Office Expense"), so a name is never split in two by spelling alone.
    await this.adoptQboSpellings(scope, [...new Set(map.values())], errors);
    const ours = (c: string | null): string | null =>
      c ? (map.get(c.toLowerCase()) ?? null) : null;

    // Sub-names of the split payees.
    let subNames = 0;
    const subOf = new Map<string, number>(); // `${payeeKey}\u0000${category}` → id
    const ensure = async (
      payee: string,
      category: string,
    ): Promise<number | null> => {
      const k = `${nameKey(payee)}\u0000${category.toLowerCase()}`;
      const known = subOf.get(k);
      if (known) return known;
      try {
        const sub = await ensureSubName(this.prisma, scope, payee, category);
        subOf.set(k, sub.id);
        subNames++;
        return sub.id;
      } catch (err) {
        errors.push(`sub-name ${payee} - ${category}: ${String(err)}`);
        return null;
      }
    };
    for (const n of plan.names) {
      if (!n.split) continue;
      for (const c of n.splitCategories) {
        const cat = ours(c);
        if (cat && cat !== UNCATEGORIZED) await ensure(n.payee, cat);
      }
    }
    const wrappers = await wrapperNames(this.prisma, scope);

    type Op = Parameters<NameMemoryService['saveImported']>[1][number];
    const ops: Op[] = [];
    for (const n of plan.names) {
      for (const alias of n.aliases) {
        if (nameKey(alias) === nameKey(n.payee)) continue;
        ops.push({
          kind: 'RULE',
          input: {
            matchType: 'NAME',
            matchKey: alias,
            name: n.payee,
            category: null,
            scope: 'ALWAYS',
          },
        });
      }
      if (n.split) {
        for (const d of n.split) {
          const cat = ours(d.category);
          if (!cat || cat === UNCATEGORIZED) continue;
          const subNameId = await ensure(n.payee, cat);
          if (!subNameId) continue;
          ops.push({
            kind: 'RULE',
            input: {
              matchType: 'DESCRIPTION',
              matchKey: d.key,
              name: n.payee,
              category: null,
              scope: 'ALWAYS',
              replace: true,
              subNameId,
            },
          });
        }
        continue;
      }
      const cat = ours(n.category);
      if (cat && cat !== UNCATEGORIZED) {
        if (wrappers.has(nameKey(n.payee))) {
          errors.push(
            `${n.payee} has sub-names, so its category is set on each sub-name — left as it is`,
          );
        } else {
          ops.push({ kind: 'CATEGORY', name: n.payee, category: cat });
        }
      }
    }
    for (const d of plan.descriptions) {
      const cat = ours(d.category);
      // A payee with sub-names takes a description only into one of them.
      let subNameId: number | null = null;
      const payeeKey = nameKey(d.payee);
      const isWrapper =
        wrappers.has(payeeKey) ||
        [...subOf.keys()].some((k) => k.startsWith(`${payeeKey}\u0000`));
      if (isWrapper) {
        if (!cat || cat === UNCATEGORIZED) {
          errors.push(
            `“${d.key}”: ${d.payee} has sub-names and QuickBooks gave no one category — left as it is`,
          );
          continue;
        }
        subNameId = await ensure(d.payee, cat);
        if (!subNameId) continue;
      }
      ops.push({
        kind: 'RULE',
        input: {
          matchType: 'DESCRIPTION',
          matchKey: d.key,
          name: d.payee,
          category: subNameId
            ? null
            : cat && cat !== UNCATEGORIZED
              ? cat
              : null,
          scope: 'ALWAYS',
          replace: true,
          subNameId,
        },
      });
    }

    errors.push(...(await this.names.saveImported(scope, ops)));

    // step11 part 3: QuickBooks' class / custom fields as linked columns, each payee's most
    // used value as its default (a split payee's per sub-name). After the rules, so the
    // defaults fill the rows where the rules just put them.
    const columnIds = new Map<string, number>();
    for (const col of plan.columns) {
      // Make sure every value a default uses is an option, even past the first 100.
      const used = [...plan.defaults, ...plan.cells]
        .filter((d) => d.kind === col.kind && d.ref === col.ref)
        .map((d) => d.value);
      try {
        const id = await this.columns.ensureQboColumn(scope, {
          ...col,
          options: [...used, ...col.options],
        });
        columnIds.set(`${col.kind}:${col.ref ?? ''}`, id);
      } catch (err) {
        errors.push(
          `column “${col.name}”: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    // step11 part 4: each matched transaction's own value first (empty cells only), so the
    // name defaults below fill only what QuickBooks said nothing about.
    let cells = 0;
    const cellsByColumn = new Map<number, ImportPlan['cells']>();
    for (const cell of plan.cells) {
      const columnId = columnIds.get(`${cell.kind}:${cell.ref ?? ''}`);
      if (!columnId) continue;
      const list = cellsByColumn.get(columnId) ?? [];
      list.push(cell);
      cellsByColumn.set(columnId, list);
    }
    for (const [columnId, list] of cellsByColumn) {
      try {
        cells += await this.columns.fillEmpty(scope, columnId, list);
      } catch (err) {
        errors.push(
          `${kindLabel(list[0].kind)} values: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    let defaults = 0;
    // A name with sub-names keeps its settings on them: its default goes on each of its
    // sub-names that QuickBooks gave no value of their own (the per-category ones first).
    const nowWrappers = await wrapperNames(this.prisma, scope);
    const given = new Set<string>(); // `${column}:${subNameId}`
    const ordered = [
      ...plan.defaults.filter((d) => d.category),
      ...plan.defaults.filter((d) => !d.category),
    ];
    for (const d of ordered) {
      const columnId = columnIds.get(`${d.kind}:${d.ref ?? ''}`);
      if (!columnId) continue;
      let targets: Array<{ name?: string; subNameId?: number }> = [
        { name: d.payee },
      ];
      if (d.category) {
        const cat = ours(d.category);
        if (!cat || cat === UNCATEGORIZED) continue;
        const subNameId = await ensure(d.payee, cat);
        if (!subNameId) continue;
        targets = [{ subNameId }];
      } else if (nowWrappers.has(nameKey(d.payee))) {
        targets = (await this.subNamesOf(scope, d.payee))
          .filter((id) => !given.has(`${columnId}:${id}`))
          .map((subNameId) => ({ subNameId }));
      } else if (!(await this.bookHasName(scope, d.payee))) {
        continue; // a QuickBooks payee none of the book's rows carry — no empty name made
      }
      for (const target of targets) {
        try {
          await this.columns.setNameAnswer(
            scope,
            columnId,
            target,
            d.kind === 'FIELD' ? { value: d.value } : { option: d.value },
          );
          if (target.subNameId) given.add(`${columnId}:${target.subNameId}`);
          defaults++;
        } catch (err) {
          errors.push(
            `${d.payee}${d.category ? ` (${d.category})` : ''} ${kindLabel(d.kind)} “${d.value}”: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    // step11 part 5: profiles BEFORE the split rules — a pick cuts the name's rows into
    // sub-names, after which its own profile can no longer be set.
    const profiles = await this.applyProfiles(scope, plan.profiles, errors);
    const tax = await this.applyTax(scope, plan, ours, ensure, errors);

    this.logger.log(
      `${bookLabel(scope)}: QuickBooks import saved ${ops.length} rule(s), ` +
        `${created.length} new categor${created.length === 1 ? 'y' : 'ies'}, ` +
        `${subNames} sub-name(s), ${columnIds.size} QuickBooks column(s), ` +
        `${defaults} name default(s), ${cells} transaction value(s), ` +
        `${tax.rules} split rule(s), ${tax.picks} tax pick(s), ${profiles} profile(s), ` +
        `${errors.length} problem(s)`,
    );
    return {
      rules: ops.length,
      categoriesCreated: created,
      subNames,
      errors,
      columns: columnIds.size,
      defaults,
      cells,
      splitRules: tax.rules,
      namePicks: tax.picks,
      profiles,
    };
  }

  /**
   * step11 part 5: each payee's QuickBooks profile fills what its name has none of (a wrapper:
   * each of its sub-names), and the name is linked to that QuickBooks payee (`qboId`) so the
   * push and every later profile edit go to it. A phone that will not read as a number is kept
   * as text. A payee no row of the book carries is skipped (no empty name made).
   */
  private async applyProfiles(
    scope: BookScope,
    profiles: ImportPlan['profiles'],
    errors: string[],
  ): Promise<number> {
    let done = 0;
    const wrappers = await wrapperNames(this.prisma, scope);
    const own = await this.ownPayees(scope);
    for (const p of profiles) {
      try {
        // A payee our push made for a sub-name (or a "-mix" one) is never a name of its own.
        if (own.has(nameKey(p.payee)) || isMixPayee(p.payee)) continue;
        if (!(await this.bookHasName(scope, p.payee))) continue;
        const theirs = usableFields(p.fields);
        if (wrappers.has(nameKey(p.payee))) {
          for (const id of await this.subNamesOf(scope, p.payee)) {
            const sub = await this.prisma.subName.findUnique({
              where: { id },
              select: { fields: true },
            });
            const own = parseNameFields(sub?.fields);
            const merged = fillMissing(own, theirs);
            if (merged.length > own.length)
              await this.subNames.setSettings(scope, id, { fields: merged });
          }
        } else {
          const row = await this.prisma.ledgerName.findFirst({
            where: { ...scopeWhere(scope), name: p.payee },
            select: { fields: true },
          });
          const own = parseNameFields(row?.fields);
          const merged = fillMissing(own, theirs);
          if (merged.length > own.length)
            await this.tax.setNameFields(scope, p.payee, merged);
        }
        const id = await ledgerNameId(this.prisma, scope, p.payee);
        // step11 part 6: linked → its group is QuickBooks' (a Vendor = a Supplier).
        const group = await groupForQboType(this.prisma, scope, p.qboType);
        await this.prisma.ledgerName.updateMany({
          where: { id, qboId: null },
          data: { qboId: p.qboId, qboType: p.qboType, ...(group && { group }) },
        });
        done++;
      } catch (err) {
        errors.push(
          `profile of ${p.payee}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return done;
  }

  /**
   * step11 part 5: QuickBooks' sales taxes as split rules (one of that name is reused), a
   * multi-rate code as a split group, then each payee's usual tax picked on it — a split payee
   * per category on its sub-name, a wrapper on each of its sub-names — only where nothing is
   * picked yet. A pick splits the name's rows like any pick.
   */
  private async applyTax(
    scope: BookScope,
    plan: ImportPlan,
    ours: (c: string | null) => string | null,
    ensure: (payee: string, category: string) => Promise<number | null>,
    errors: string[],
  ): Promise<{ rules: number; picks: number }> {
    if (!plan.splitRules.length) return { rules: 0, picks: 0 };
    let rules = 0;
    const settings = await this.tax.settings(scope);
    const ruleIds = new Map(
      settings.agencies.map((a) => [a.name.toLowerCase(), a.id]),
    );
    for (const r of plan.splitRules) {
      if (ruleIds.has(r.name.toLowerCase())) continue;
      try {
        const made = await this.tax.createAgency(scope, {
          name: r.name,
          rates: r.rates.map((x) => ({
            kind: x.kind,
            mode: 'PERCENT',
            rate: x.rate,
          })),
          active: true,
        });
        ruleIds.set(r.name.toLowerCase(), made.id);
        rules++;
      } catch (err) {
        errors.push(
          `split rule “${r.name}”: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const groupIds = new Map(
      settings.groups.map((g) => [g.name.toLowerCase(), g.id]),
    );
    const groupOf = new Map(
      settings.agencies.map((a) => [a.id, a.groupId ?? null]),
    );
    for (const g of plan.splitGroups) {
      try {
        let id = groupIds.get(g.name.toLowerCase());
        if (!id) {
          id = (
            await this.tax.createGroup(scope, { name: g.name, active: true })
          ).id;
          groupIds.set(g.name.toLowerCase(), id);
        }
        for (const ruleName of g.rules) {
          const ruleId = ruleIds.get(ruleName.toLowerCase());
          // A rule is in ONE group: one already in another stays there.
          if (!ruleId || groupOf.get(ruleId)) continue;
          await this.tax.updateAgency(scope, ruleId, { groupId: id });
          groupOf.set(ruleId, id);
        }
      } catch (err) {
        errors.push(
          `split group “${g.name}”: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const unitIds = (p: ImportPlan['namePicks'][number]): number[] => {
      if (p.group) {
        const id = groupIds.get(p.group.toLowerCase());
        return id
          ? [...groupOf].filter(([, g]) => g === id).map(([rule]) => rule)
          : [];
      }
      const id = p.rule ? ruleIds.get(p.rule.toLowerCase()) : undefined;
      return id ? [id] : [];
    };
    const picked = async (name: string): Promise<boolean> =>
      !!(await this.prisma.ledgerNameAgency.findFirst({
        where: { ...scopeWhere(scope), name },
        select: { id: true },
      }));

    let picks = 0;
    const wrappers = await wrapperNames(this.prisma, scope);
    for (const p of plan.namePicks) {
      const ids = unitIds(p);
      if (!ids.length) continue;
      const alone = p.alone && ids.length === 1;
      try {
        let subs: number[] = [];
        if (p.category) {
          const cat = ours(p.category);
          if (!cat || cat === UNCATEGORIZED) continue;
          const sub = await ensure(p.payee, cat);
          if (!sub) continue;
          subs = [sub];
        } else if (wrappers.has(nameKey(p.payee))) {
          subs = await this.subNamesOf(scope, p.payee);
        } else {
          if (!(await this.bookHasName(scope, p.payee))) continue;
          if (await picked(p.payee)) continue;
          await this.tax.setNameAgencies(scope, p.payee, ids, alone);
          picks++;
          continue;
        }
        for (const id of subs) {
          const sub = await this.prisma.subName.findUnique({
            where: { id },
            select: { name: true },
          });
          if (!sub || (await picked(sub.name))) continue;
          await this.subNames.setSettings(scope, id, { agencyIds: ids, alone });
          picks++;
        }
      } catch (err) {
        errors.push(
          `${p.payee}${p.category ? ` (${p.category})` : ''} tax: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { rules, picks };
  }

  /** Does any row of the book carry this name (or the book keep it as a name)? */
  private async bookHasName(scope: BookScope, name: string): Promise<boolean> {
    const row = await this.prisma.bankTransaction.findFirst({
      where: { ...scopeWhere(scope), name },
      select: { id: true },
    });
    if (row) return true;
    return !!(await this.prisma.ledgerName.findFirst({
      where: { ...scopeWhere(scope), name },
      select: { id: true },
    }));
  }

  /** The ordinary sub-names of a name (none = []). */
  private async subNamesOf(scope: BookScope, name: string): Promise<number[]> {
    const ledger = await this.prisma.ledgerName.findFirst({
      where: { ...scopeWhere(scope), name },
      select: { id: true },
    });
    if (!ledger) return [];
    const subs = await this.prisma.subName.findMany({
      where: { bookId: scope.bookId, nameId: ledger.id, splitKey: '' },
      select: { id: true },
    });
    return subs.map((x) => x.id);
  }

  /**
   * QuickBooks' categories as ours: a chart account (any case) as it is, QuickBooks'
   * uncategorized ones as Uncategorized, anything else made one of the book's own.
   */
  /**
   * step11 part 6 (2026-11-29): for each of the book's OWN categories that is a built-in
   * chart account spelled another way ("Office expenses" / "Office Expense", `chartTwinOf`):
   * the built-in one is merged into it (rows, rules, settings — `mergeAccounts`, only when
   * anything uses it), it REPLACES the built-in one from now on (`replaces`: what the AI or a
   * rule files under the built-in name lands in it), and sub-names in the built-in category
   * move to it (joining one already there). Skipped when another own category already
   * replaces that built-in one. A failure is reported, never fatal. Answers how many.
   */
  async adoptQboSpellings(
    scope: BookScope,
    names: readonly string[],
    errors: string[],
  ): Promise<number> {
    const own = await this.prisma.customerAccount.findMany({
      where: { ...scopeWhere(scope), name: { in: [...names] } },
      select: { id: true, name: true, replaces: true },
    });
    let done = 0;
    for (const acc of own) {
      const twin = chartTwinOf(acc.name);
      if (!twin || acc.replaces === twin) continue;
      try {
        const taken = await this.prisma.customerAccount.findFirst({
          where: { ...scopeWhere(scope), replaces: twin, id: { not: acc.id } },
          select: { name: true },
        });
        if (taken) continue;
        const used = await this.prisma.bankTransaction.count({
          where: {
            ...scopeWhere(scope),
            OR: [
              { offsetAccount: twin },
              { debitAccount: twin },
              { creditAccount: twin },
            ],
          },
        });
        if (used) {
          await this.accounts.mergeAccounts(scope, twin, acc.name);
        } else {
          // Nothing filed under it — only the rules naming it follow.
          await this.prisma.customerNameRule.updateMany({
            where: { ...scopeWhere(scope), category: twin },
            data: { category: acc.name },
          });
          await this.prisma.customerItemRule.updateMany({
            where: { ...scopeWhere(scope), category: twin },
            data: { category: acc.name },
          });
        }
        await this.prisma.customerAccount.update({
          where: { id: acc.id },
          data: { replaces: twin },
        });
        const subs = await this.prisma.subName.findMany({
          where: { bookId: scope.bookId, category: twin },
          select: { id: true },
        });
        for (const s of subs) {
          // step11 part 7: a sub-name joining its twin keeps its QuickBooks payee.
          const moved = await pushedRowsOf(this.prisma, scope.bookId, {
            subNameId: s.id,
          });
          await this.subNames.setCategory(scope, s.id, acc.name);
          await rekeyQboPayees(this.prisma, moved);
        }
        done++;
      } catch (err) {
        errors.push(
          `category “${acc.name}” in place of “${twin}”: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return done;
  }

  /** QuickBooks' accounts → our categories (made when missing). step11 part 8: also the pull's. */
  async categories(
    scope: BookScope,
    list: ImportPlan['categories'],
    errors: string[],
  ): Promise<{ map: Map<string, string>; created: string[] }> {
    const own = new Set(
      (await this.accounts.list(scope))
        .filter((a) => a.custom)
        .map((a) => a.name),
    );
    const map = new Map<string, string>();
    const created: string[] = [];
    for (const c of list) {
      const name = cleanName(c.name);
      if (!name) continue;
      if (isUncategorizedQbo(name)) {
        map.set(name.toLowerCase(), UNCATEGORIZED);
        continue;
      }
      const known = normalizeAccount(name, own);
      if (known !== UNCATEGORIZED) {
        map.set(name.toLowerCase(), known);
        continue;
      }
      try {
        const made = await this.accounts.create(scope, {
          name,
          type: accountTypeOf(c.type),
        });
        own.add(made.name);
        created.push(made.name);
        map.set(name.toLowerCase(), made.name);
      } catch (err) {
        errors.push(
          `category “${name}”: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { map, created };
  }
}

/** The plan as sent, cleaned: anything malformed is dropped. */
export function cleanPlan(raw: unknown): ImportPlan {
  const p = (raw ?? {}) as Record<string, unknown>;
  const arr = (v: unknown): Array<Record<string, unknown>> =>
    Array.isArray(v)
      ? (v as Array<Record<string, unknown>>).filter(
          (x) => x && typeof x === 'object',
        )
      : [];
  return {
    categories: arr(p.categories)
      .map((c) => ({
        name: str(c.name, 120),
        type: typeof c.type === 'string' ? c.type : null,
      }))
      .filter((c) => c.name),
    names: arr(p.names)
      .map((n) => ({
        payee: str(n.payee, 100),
        aliases: Array.isArray(n.aliases)
          ? (n.aliases as unknown[]).map((a) => str(a)).filter(Boolean)
          : [],
        category: str(n.category, 120) || null,
        split: Array.isArray(n.split)
          ? arr(n.split)
              .map((d) => ({
                key: str(d.key, 255),
                category: str(d.category, 120),
              }))
              .filter((d) => d.key && d.category)
          : null,
        splitCategories: Array.isArray(n.splitCategories)
          ? (n.splitCategories as unknown[])
              .map((c) => str(c, 120))
              .filter(Boolean)
          : [],
      }))
      .filter((n) => n.payee),
    descriptions: arr(p.descriptions)
      .map((d) => ({
        key: str(d.key, 255),
        payee: str(d.payee, 100),
        category: str(d.category, 120) || null,
      }))
      .filter((d) => d.key && d.payee),
    columns: arr(p.columns)
      .map((c) => ({
        kind: qboKind(c.kind),
        ref: str(c.ref, 64) || null,
        name: str(c.name, 64),
        options: Array.isArray(c.options)
          ? (c.options as unknown[])
              .map((o) => str(o, 120))
              .filter(Boolean)
              .slice(0, 1000)
          : [],
      }))
      .filter(
        (c): c is ImportPlan['columns'][number] =>
          !!c.kind && !!c.name && (c.kind !== 'FIELD' || !!c.ref),
      )
      .map((c) => (c.kind !== 'FIELD' ? { ...c, ref: null } : c)),
    defaults: arr(p.defaults)
      .map((d) => ({
        payee: str(d.payee, 100),
        category: str(d.category, 120) || null,
        kind: qboKind(d.kind),
        ref: str(d.ref, 64) || null,
        value: str(d.value, 255),
      }))
      .filter(
        (d): d is ImportPlan['defaults'][number] =>
          !!d.kind && !!d.payee && !!d.value,
      )
      .map((d) => (d.kind !== 'FIELD' ? { ...d, ref: null } : d)),
    cells: arr(p.cells)
      .map((c) => ({
        transactionId: Number(c.transactionId),
        kind: qboKind(c.kind),
        ref: str(c.ref, 64) || null,
        value: str(c.value, 255),
      }))
      .filter(
        (c): c is ImportPlan['cells'][number] =>
          Number.isInteger(c.transactionId) &&
          c.transactionId > 0 &&
          !!c.kind &&
          !!c.value &&
          (c.kind !== 'FIELD' || !!c.ref),
      )
      .map((c) => (c.kind !== 'FIELD' ? { ...c, ref: null } : c))
      .slice(0, 50_000),
    splitRules: arr(p.splitRules)
      .map((r) => ({
        name: str(r.name, 100),
        rates: arr(r.rates)
          .map((x) => ({
            kind: x.kind === 'SALES' || x.kind === 'PURCHASE' ? x.kind : null,
            rate: Math.round(Number(x.rate) * 1000) / 1000,
          }))
          .filter(
            (x): x is { kind: 'SALES' | 'PURCHASE'; rate: number } =>
              !!x.kind &&
              Number.isFinite(x.rate) &&
              x.rate > 0 &&
              x.rate <= 100,
          )
          .filter((x, i, all) => all.findIndex((y) => y.kind === x.kind) === i),
      }))
      .filter((r) => r.name && r.rates.length)
      .slice(0, 100),
    splitGroups: arr(p.splitGroups)
      .map((g) => ({
        name: str(g.name, 100),
        rules: Array.isArray(g.rules)
          ? (g.rules as unknown[]).map((r) => str(r, 100)).filter(Boolean)
          : [],
      }))
      .filter((g) => g.name && g.rules.length > 1)
      .slice(0, 50),
    namePicks: arr(p.namePicks)
      .map((n) => ({
        payee: str(n.payee, 100),
        category: str(n.category, 120) || null,
        group: str(n.group, 100) || null,
        rule: str(n.rule, 100) || null,
        alone: n.alone === true,
      }))
      .filter((n) => n.payee && (n.group || n.rule))
      .slice(0, 20_000),
    profiles: arr(p.profiles)
      .map((x) => ({
        payee: str(x.payee, 100),
        qboId: str(x.qboId, 32),
        qboType:
          x.qboType === 'Vendor' ||
          x.qboType === 'Customer' ||
          x.qboType === 'Employee'
            ? x.qboType
            : null,
        fields: parseNameFields(x.fields).slice(0, 30),
      }))
      .filter(
        (x): x is ImportPlan['profiles'][number] =>
          !!x.payee && !!x.qboId && !!x.qboType,
      )
      .slice(0, 20_000),
  };
}

/** A profile's phones that do not read as a number are kept as text (they would refuse). */
export function usableFields(fields: readonly NameField[]): NameField[] {
  return fields.map((f) =>
    f.kind === 'PHONE' && !toE164(f.value)
      ? { kind: 'TEXT', label: f.label || 'Phone', value: f.value }
      : f,
  );
}

/** Ours, plus each of theirs whose kind + label ours has none of (nothing overwritten). */
export function fillMissing(
  own: readonly NameField[],
  theirs: readonly NameField[],
): NameField[] {
  const out = [...own];
  const slot = (f: NameField) => `${f.kind}:${f.label.trim().toLowerCase()}`;
  const value = (f: NameField) => f.value.trim().toLowerCase();
  for (const f of theirs) {
    if (out.some((o) => slot(o) === slot(f) || value(o) === value(f))) continue;
    out.push(f);
  }
  return out.slice(0, 30);
}

const qboKind = qboColumnKind;

const kindLabel = (kind: QboColumnKind): string =>
  ({
    CLASS: 'class',
    FIELD: 'field',
    LOCATION: 'location',
    CUSTOMER: 'customer',
    TAXCODE: 'tax code',
  })[kind];
