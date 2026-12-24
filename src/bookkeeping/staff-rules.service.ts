import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { groupForQboType } from './qbo-group-lock';
import { PrismaService } from '../prisma/prisma.service';
import {
  CustomerAccountsService,
  type AccountView,
} from './customer-accounts.service';
import {
  CustomColumnsService,
  type CustomColumnView,
  type CustomNameAnswerView,
} from './custom-columns.service';
import { NameMemoryService } from './name-memory.service';
import { NamesQueryService, type NamesPage } from './names-query.service';
import { pageOfNames, pickSubs } from './names-query.util';
import { ProductMemoryService } from './product-memory.service';
import type { ProductView } from './product-memory.util';
import {
  cleanName,
  descriptionContains,
  descriptionKey,
  nameKey,
} from './name-memory.util';
import { scopeWhere, type BookScope } from './scope';
import {
  filterProducts,
  orphanItemRules,
  orphanNameRuleIds,
  rulesInQuickBooks,
} from './staff-rules-pages.util';
import {
  TaxService,
  type NameGroupView,
  type NamesView,
  type TaxSettingsView,
} from './tax.service';
import {
  QuickBooksSyncService,
  type QboRenameResult,
} from '../quickbooks-sync/quickbooks-sync.service';
import type { QboPayee } from '../quickbooks-sync/qbo-relink.util';
import { nameTaxKey } from './tax.util';
import {
  buildPayeeRows,
  payeeCounts,
  payeeFilterOf,
  payeeMatches,
  type PayeeFilter,
  type PayeeRow,
  type StoredLink,
} from './payees.util';

/** One of the customer's name / description rules, as staff see it. */
export interface StaffNameRuleView {
  id: number;
  matchType: 'NAME' | 'DESCRIPTION' | 'CONTAINS';
  /**
   * The payee name (NAME), the description key (DESCRIPTION) or the lower-cased text a
   * description must contain (CONTAINS, step2 — listed with the descriptions).
   */
  matchKey: string;
  /** A real bank description it matches — the key alone has its digits stripped. */
  example: string | null;
  /** The name it gives; null = leaves the name as it is. */
  name: string | null;
  /** Its own category; null = leaves it (or, with a name, the name's category). */
  category: string | null;
  /** The category the rows end up in: its own, else the name's. */
  effectiveCategory: string | null;
  /** Ledger rows it covers now. */
  rows: number;
  updatedAt: string;
}

export interface StaffItemRuleView {
  id: number;
  itemKey: string;
  category: string;
  /** 2026-11-27: merged into this item (its lines are renamed to it); null = not merged. */
  name: string | null;
  updatedAt: string;
}

export interface StaffRulesView {
  /** step8 (2026-12-03): after a rename — what QuickBooks did (absent = nothing to do). */
  quickbooks?: QboRenameResult;
  descriptions: StaffNameRuleView[];
  names: StaffNameRuleView[];
  items: StaffItemRuleView[];
  /**
   * 2026-11-27: every item on the customer's receipts. 2026-12-01: no longer sent — the Rules
   * tab pages them (`itemsPage`).
   */
  products?: ProductView[];
  /** What a category may be set to: the chart plus the customer's own. */
  categories: AccountView[];
}

/**
 * 2026-12-01: one page of the internal Rules tab's Names list (`NamesQueryService`, the
 * customer site's own paging). Page 0 also carries what the name editor needs around it.
 */
export interface StaffNamesPage extends NamesPage {
  staffHead?: {
    tax: TaxSettingsView;
    columns: CustomColumnView[];
    nameAnswers: CustomNameAnswerView[];
    /**
     * The Names badge, whatever the search: QuickBooks' payees (not connected: every name of
     * the book) plus the orphan NAME rules.
     */
    count: number;
    /**
     * NAME rules for names the book does not have (no transactions yet). Connected to
     * QuickBooks: only those QuickBooks has a payee for (request #45).
     */
    orphanRuleIds: number[];
  };
}

/**
 * step8 (2026-12-03): one page of the internal Rules tab's QuickBooks-style list (`payees.util`).
 * Page 0 also carries the chips' counts and what the name editor needs around it;
 * `connected: false` = QuickBooks cannot be read (the tab shows the usual names list).
 */
export interface StaffPayeesPage {
  rows: PayeeRow[];
  nextOffset: number | null;
  total: number;
  subDescriptions: NamesView['subDescriptions'];
  subContains: NamesView['subContains'];
  head?: {
    connected: boolean;
    /** Why QuickBooks could not be read (connected false). */
    reason: string | null;
    counts: Record<string, number>;
    groups: NameGroupView[];
    tax: TaxSettingsView;
    columns: CustomColumnView[];
    nameAnswers: CustomNameAnswerView[];
  };
}

/** 2026-12-01: one page of the Rules tab's Receipt items list. */
export interface StaffItemsPage {
  products: ProductView[];
  nextOffset: number | null;
  /** Items the search keeps. */
  total: number;
  /**
   * Page 0: every item of the book plus the rules of items with no receipt lines (the badge),
   * and those rules (searched).
   */
  count?: number;
  orphanItemRules?: StaffItemRuleView[];
}

/**
 * The customer's own rules for ONE company's book, read for the internal "Rules" tab
 * (step2). Edits do NOT happen here — they go through `NameMemoryService` /
 * `ProductMemoryService` exactly as the customer's own do, so the rows are re-filed the
 * same way.
 */
@Injectable()
export class StaffRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: CustomerAccountsService,
    private readonly nameMemory: NameMemoryService,
    private readonly productMemory: ProductMemoryService,
    private readonly namesQuery: NamesQueryService,
    private readonly tax: TaxService,
    private readonly columns: CustomColumnsService,
    private readonly qbo: QuickBooksSyncService,
  ) {}

  /**
   * step8 part 2 (2026-12-03, user: "names with no transactions should have all the options"):
   * a QuickBooks payee nothing of the book stands for gets its book name — made by hand
   * (`manual`), linked to it, its group from QuickBooks — so the name editor can open on it.
   * A payee already linked answers the name / sub-name it is linked to. Never a "-mix" payee
   * (one transaction in several categories — it is no name of its own).
   */
  async adoptPayee(scope: BookScope, qboId: string): Promise<{ name: string }> {
    if (!scope.companyId)
      throw new BadRequestException('This book has no company.');
    const payee = (await this.qbo.livePayees(scope.companyId)).find(
      (p) => p.id === qboId,
    );
    if (!payee) throw new NotFoundException('QuickBooks has no such payee.');
    if (/-mix\s*$/i.test(payee.name))
      throw new BadRequestException(
        `${payee.name} is a QuickBooks payee for transactions split into several categories — edit its name instead.`,
      );
    const linked =
      (await this.prisma.ledgerName.findFirst({
        where: { bookId: scope.bookId, qboId },
        select: { name: true },
      })) ??
      (await this.prisma.subName.findFirst({
        where: { bookId: scope.bookId, qboId },
        select: { name: true },
      }));
    if (linked) return { name: linked.name };
    const name = await this.tax.addName(scope, payee.name, null);
    const group = await groupForQboType(this.prisma, scope, payee.type);
    await this.prisma.ledgerName.updateMany({
      where: { ...scopeWhere(scope), name },
      data: {
        qboId: payee.id,
        qboType: payee.type,
        qboLinkedAs: payee.name,
        group,
      },
    });
    return { name };
  }

  /**
   * step12 (2026-12-23, request #49): one QuickBooks payee our category sub-names share becomes a
   * payee per category ("BP Pharmacy - Office expenses", "… - Owners Loan Card").
   * `QuickBooksSyncService.separatePayee` says what `history` does.
   */
  async separatePayee(
    scope: BookScope,
    qboId: string,
    history: 'ALL' | 'NEW',
  ): Promise<{ names: string[]; moved: number; locked: number }> {
    const read = await this.readPayees(scope.companyId);
    if (!read.payees) throw new BadRequestException(read.reason);
    const payee = read.payees.find((p) => p.id === qboId);
    if (!payee) throw new NotFoundException('QuickBooks has no such payee');
    if (/-mix\s*$/i.test(payee.name))
      throw new BadRequestException(
        `${payee.name} is for transactions split into several categories — it cannot be separated.`,
      );
    const file = await this.prisma.quickBooksAccount.findUnique({
      where: { companyId: scope.companyId! },
      select: { updateQuickbooks: true, transferOn: true },
    });
    if (!file?.updateQuickbooks || file.transferOn)
      throw new BadRequestException(
        'Turn on sending to QuickBooks first — the new names are made there.',
      );
    const subs = await this.prisma.subName.findMany({
      where: { bookId: scope.bookId, qboId, splitKey: '' },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    });
    if (subs.length < 2)
      throw new BadRequestException(
        `${payee.name} has one category here — there is nothing to separate.`,
      );
    try {
      return await this.qbo.separatePayee(scope, payee, subs, history);
    } catch (err) {
      throw new BadRequestException(
        `QuickBooks did not make the new names: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** QuickBooks' live payees, or why they cannot be read. */
  private async readPayees(
    companyId: number | null,
  ): Promise<{ payees: QboPayee[] } | { payees: null; reason: string }> {
    const no = (reason: string) => ({ payees: null, reason });
    if (!companyId) return no('This book has no company.');
    const file = await this.prisma.quickBooksAccount.findUnique({
      where: { companyId },
      select: { lastError: true, transferOn: true },
    });
    if (!file || file.transferOn) return no('QuickBooks is not connected.');
    if (file.lastError) return no('QuickBooks needs to be reconnected.');
    try {
      return { payees: await this.qbo.livePayees(companyId) };
    } catch (err) {
      return no(`QuickBooks could not be read: ${String(err)}`);
    }
  }

  /** step8 (2026-12-03): the Names list as QuickBooks lays out its payees (`buildPayeeRows`). */
  async payeesPage(
    scope: BookScope,
    q: string,
    filter: PayeeFilter,
    offset: number,
    limit: number,
  ): Promise<StaffPayeesPage> {
    const empty = (reason: string): StaffPayeesPage => ({
      rows: [],
      nextOffset: null,
      total: 0,
      subDescriptions: {},
      subContains: {},
      ...(offset === 0 && {
        head: {
          connected: false,
          reason,
          counts: {},
          groups: [],
          tax: null as unknown as TaxSettingsView,
          columns: [],
          nameAnswers: [],
        },
      }),
    });
    if (!scope.companyId) return empty('This book has no company.');
    const read = await this.readPayees(scope.companyId);
    if (!read.payees) return empty(read.reason);
    const { payees } = read;
    const [loaded, names, subs] = await Promise.all([
      this.namesQuery.load(scope, q),
      this.prisma.ledgerName.findMany({
        where: { bookId: scope.bookId },
        select: { name: true, qboId: true },
      }),
      this.prisma.subName.findMany({
        where: { bookId: scope.bookId },
        select: { id: true, qboId: true, splitKey: true },
      }),
    ]);
    const nameLinks = new Map<string, StoredLink>(
      names.map((n) => [nameTaxKey(n.name), { qboId: n.qboId }]),
    );
    const subLinks = new Map<number, StoredLink>(
      subs.map((s) => [s.id, { qboId: s.qboId, splitKey: s.splitKey }]),
    );
    const all = buildPayeeRows({
      payees,
      names: loaded.view.names,
      subs: [...loaded.subs.values()].flat(),
      nameLinks,
      subLinks,
    });
    const searched = all.filter((r) =>
      payeeMatches(r, loaded.view, { q: loaded.q, hits: loaded.hits }),
    );
    const list =
      filter === 'ALL'
        ? searched
        : searched.filter((r) => payeeFilterOf(r) === filter);
    const { items, nextOffset } = pageOfNames(list, offset, limit);
    const ids = items.flatMap((r) =>
      r.entries.flatMap((e) => (e.kind === 'sub' ? [e.sub.id] : [])),
    );
    const page: StaffPayeesPage = {
      rows: items,
      nextOffset,
      total: list.length,
      subDescriptions: pickSubs(loaded.view.subDescriptions, ids),
      subContains: pickSubs(loaded.view.subContains, ids),
    };
    if (offset !== 0) return page;
    const [tax, columns] = await Promise.all([
      this.tax.settings(scope),
      this.columns.view(scope),
    ]);
    return {
      ...page,
      head: {
        connected: true,
        reason: null,
        counts: payeeCounts(searched),
        groups: loaded.view.groups,
        tax,
        columns: columns.columns,
        nameAnswers: columns.nameAnswers,
      },
    };
  }

  async namesPage(
    scope: BookScope,
    q: string,
    offset: number,
    limit: number,
  ): Promise<StaffNamesPage> {
    const { page, view } = await this.namesQuery.pageWithView(
      scope,
      { filter: 'ALL', q },
      offset,
      limit,
    );
    if (offset !== 0) return page;
    const [tax, columns, rules, { payees }] = await Promise.all([
      this.tax.settings(scope),
      this.columns.view(scope),
      this.prisma.customerNameRule.findMany({
        where: { ...scopeWhere(scope), matchType: 'NAME' },
        select: { id: true, matchKey: true, name: true },
      }),
      this.readPayees(scope.companyId),
    ]);
    const orphanRuleIds = orphanNameRuleIds(
      payees ? rulesInQuickBooks(rules, payees) : rules,
      view.names,
    );
    return {
      ...page,
      staffHead: {
        tax,
        columns: columns.columns,
        nameAnswers: columns.nameAnswers,
        count: (payees ?? view.names).length + orphanRuleIds.length,
        orphanRuleIds,
      },
    };
  }

  async itemsPage(
    scope: BookScope,
    q: string,
    offset: number,
    limit: number,
  ): Promise<StaffItemsPage> {
    const all = await this.productMemory.products(scope);
    const list = filterProducts(all, q);
    const { items, nextOffset } = pageOfNames(list, offset, limit);
    if (offset !== 0)
      return { products: items, nextOffset, total: list.length };
    const rules = await this.prisma.customerItemRule.findMany({
      where: scopeWhere(scope),
      orderBy: { updatedAt: 'desc' },
    });
    return {
      products: items,
      nextOffset,
      total: list.length,
      // The tab lists these rules too, so the badge counts them (C Y G INC: 0 items, 73 rules).
      count: all.length + orphanItemRules(rules, all, '').length,
      orphanItemRules: orphanItemRules(rules, all, q).map((i) => ({
        id: i.id,
        itemKey: i.itemKey,
        category: i.category,
        name: i.name,
        updatedAt: i.updatedAt.toISOString(),
      })),
    };
  }

  async view(scope: BookScope): Promise<StaffRulesView> {
    const [rules, items, rows, categories, { payees }] = await Promise.all([
      this.prisma.customerNameRule.findMany({
        // step9: a one-time edit of one row (EXCEPTION) is not a rule staff manage.
        where: { ...scopeWhere(scope), matchType: { not: 'EXCEPTION' } },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.customerItemRule.findMany({
        where: scopeWhere(scope),
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.bankTransaction.findMany({
        where: { ...scopeWhere(scope), splitOfId: null },
        select: { description: true, name: true },
      }),
      this.accounts.list(scope),
      this.readPayees(scope.companyId),
    ]);

    const byDescription = new Map<string, { rows: number; example: string }>();
    const byName = new Map<string, number>();
    for (const r of rows) {
      const key = descriptionKey(r.description);
      if (key) {
        const hit = byDescription.get(key);
        if (hit) hit.rows++;
        else byDescription.set(key, { rows: 1, example: r.description });
      }
      const name = cleanName(r.name);
      if (name) byName.set(nameKey(name), (byName.get(nameKey(name)) ?? 0) + 1);
    }

    const views = await Promise.all(
      rules.map(async (r): Promise<StaffNameRuleView> => {
        const name = cleanName(r.name);
        const description =
          r.matchType === 'DESCRIPTION'
            ? byDescription.get(r.matchKey)
            : undefined;
        const names = new Set([r.matchKey, ...(name ? [nameKey(name)] : [])]);
        const contains = r.matchType === 'CONTAINS';
        const rowCount = contains
          ? rows.filter((t) => descriptionContains(t.description, r.matchKey))
              .length
          : r.matchType === 'DESCRIPTION'
            ? (description?.rows ?? 0)
            : [...names].reduce((n, k) => n + (byName.get(k) ?? 0), 0);
        return {
          id: r.id,
          matchType: contains
            ? 'CONTAINS'
            : r.matchType === 'NAME'
              ? 'NAME'
              : 'DESCRIPTION',
          matchKey: r.matchKey,
          example: contains
            ? `Contains "${r.includeChars ?? r.matchKey}"`
            : (description?.example ?? null),
          name,
          category: r.category,
          effectiveCategory:
            r.category ??
            (name ? await this.nameMemory.categoryOfName(scope, name) : null),
          rows: rowCount,
          updatedAt: r.updatedAt.toISOString(),
        };
      }),
    );

    // Request #45 (2026-12-22): connected to QuickBooks, a rule for a name with no transactions
    // that QuickBooks does not have is not served. It stays saved, and still files new rows.
    const nameViews = views.filter((v) => v.matchType === 'NAME');
    const known = payees
      ? new Set(rulesInQuickBooks(nameViews, payees).map((v) => v.id))
      : null;
    return {
      descriptions: views.filter((v) => v.matchType !== 'NAME'),
      names: nameViews.filter((v) => v.rows > 0 || !known || known.has(v.id)),
      items: items.map((i) => ({
        id: i.id,
        itemKey: i.itemKey,
        category: i.category,
        name: i.name,
        updatedAt: i.updatedAt.toISOString(),
      })),
      categories,
    };
  }
}
