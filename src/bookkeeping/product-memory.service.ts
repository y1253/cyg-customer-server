import { withAiUsage } from '../ai/ai-usage.context';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { RulesService } from '../assistant/rules.service';
import { StatementStatus, type AccrualType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CustomerAccountsService } from './customer-accounts.service';
import { bankSideOf, entryFor } from './accruals.util';
import { ProductCategorizer } from './product-categorizer';
import {
  groupProducts,
  itemsToAsk,
  productMemoryWrites,
  resolveItem,
  type ProductView,
} from './product-memory.util';
import { itemKey } from './receipt-items.util';
import { bookLabel, scopeWhere, type BookScope } from './scope';
import { TaxService } from './tax.service';

/**
 * The two memories of which category a receipt item ("product") goes in — the item
 * counterpart of `NameMemoryService`:
 *
 * - `ProductMemory` — FIRM-WIDE, what the AI chose for an item the first time anyone's
 *   receipt had it. Looked up BEFORE the AI is asked, so a known item is never sent again.
 * - `CustomerItemRule` — one customer's OWN choice (Products tab, or "Always" in the Split
 *   dialog), which wins over the memory for that customer only and never leaks into it.
 *
 * The rules themselves are pure (`product-memory.util.ts`); this is only the IO around them.
 */
@Injectable()
export class ProductMemoryService {
  private readonly logger = new Logger(ProductMemoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: CustomerAccountsService,
    private readonly categorizer: ProductCategorizer,
    private readonly tax: TaxService,
    /** step11: the book's learned rules, read before the AI categorises. Optional for specs. */
    @Optional() private readonly rules?: RulesService,
  ) {}

  /**
   * The category for each of a receipt's items: the customer's rule, else the firm memory,
   * else — for items neither knows — the AI, whose answers the memory then keeps; else the
   * transaction's own category. Never throws: an AI or memory outage keeps the parent's.
   */
  async categoriesFor(
    scope: BookScope,
    names: readonly string[],
    context: { store?: string | null; parentCategory: string },
  ): Promise<(itemName: string) => string> {
    const fallback = () => context.parentCategory;
    try {
      const keys = [...new Set(names.map(itemKey).filter(Boolean))];
      const [rules, memory] = await Promise.all([
        this.itemRules(scope),
        this.memoryFor(keys),
      ]);
      const ask = itemsToAsk(names, rules, memory);
      if (ask.length && this.categorizer.configured) {
        try {
          const rules =
            (await this.rules?.promptBlock(
              scope,
              'CATEGORY',
              'PRODUCT_CATEGORIZER',
            )) ?? '';
          const answers = await withAiUsage(
            { ...scope, feature: 'PRODUCTS' },
            () =>
              this.categorizer.categorize(ask, {
                store: context.store,
                category: context.parentCategory,
                rules,
              }),
          );
          const named = ask.flatMap((a) => {
            const category = answers.get(a.key);
            return category ? [{ ...a, category }] : [];
          });
          await this.learn(named, memory);
          // Every asked key was unknown or Uncategorized, so the answer is what applies now.
          for (const w of named) memory.set(w.key, w.category);
        } catch (err) {
          this.logger.warn(
            `item categories for ${bookLabel(scope)} failed: ${(err as Error).message}`,
          );
        }
      }
      const reused = keys.filter(
        (k) => !rules.has(k) && !ask.some((a) => a.key === k) && memory.has(k),
      );
      if (reused.length) {
        await this.prisma.productMemory.updateMany({
          where: { itemKey: { in: reused } },
          data: { hits: { increment: 1 } },
        });
      }
      return (name) =>
        resolveItem(itemKey(name), rules, memory, context.parentCategory)
          .category;
    } catch (err) {
      this.logger.error(
        `item memory for ${bookLabel(scope)} failed: ${(err as Error).message}`,
      );
      return fallback;
    }
  }

  /** The category each of the customer's remembered items goes in, keyed by `itemKey`. */
  async itemRules(scope: BookScope): Promise<Map<string, string>> {
    const rules = await this.prisma.customerItemRule.findMany({
      where: scopeWhere(scope),
      select: { itemKey: true, category: true },
    });
    return new Map(rules.map((r) => [r.itemKey, r.category]));
  }

  /**
   * 2026-11-27: the name a receipt line gets — the item it was merged into (`CustomerItemRule.name`,
   * the internal Rules tab's drag), else the name as printed.
   */
  async itemNameFor(scope: BookScope): Promise<(printed: string) => string> {
    const rules = await this.prisma.customerItemRule.findMany({
      where: { ...scopeWhere(scope), name: { not: null } },
      select: { itemKey: true, name: true },
    });
    const names = new Map(rules.map((r) => [r.itemKey, r.name ?? '']));
    return (printed) => names.get(itemKey(printed)) || printed;
  }

  /**
   * 2026-11-27 (internal Rules tab, user: "the receipt items should be draggable"): item
   * `from` merged into `into` — one product. Every receipt line of `from` takes `into`'s
   * name, and its splits `into`'s category; `from`'s rule renames later receipts' lines to
   * `into` (with that category), and items merged into `from` before follow it.
   */
  async mergeItems(
    scope: BookScope,
    rawFrom: string,
    rawInto: string,
  ): Promise<void> {
    const from = itemKey(rawFrom) || rawFrom.trim().toLowerCase();
    const into = itemKey(rawInto) || rawInto.trim().toLowerCase();
    if (!from || !into) throw new BadRequestException('Pick two items');
    if (from === into) throw new BadRequestException('That is the same item');
    const products = await this.products(scope);
    const target = products.find((p) => p.itemKey === into);
    if (!target) throw new NotFoundException('That item has no receipt lines');
    if (!products.some((p) => p.itemKey === from))
      throw new NotFoundException('That item has no receipt lines');
    const { name, category } = target;
    const rules = await this.prisma.customerItemRule.findMany({
      where: scopeWhere(scope),
      select: { id: true, itemKey: true, name: true },
    });
    const own = rules.find((r) => r.itemKey === from);
    if (own) {
      await this.prisma.customerItemRule.update({
        where: { id: own.id },
        data: { name, category },
      });
    } else {
      await this.prisma.customerItemRule.create({
        data: { ...scopeWhere(scope), itemKey: from, name, category },
      });
    }
    // Items merged into `from` earlier now lead to `into`.
    const chained = rules
      .filter((r) => r.name && itemKey(r.name) === from && r.itemKey !== into)
      .map((r) => r.id);
    if (chained.length)
      await this.prisma.customerItemRule.updateMany({
        where: { id: { in: chained } },
        data: { name, category },
      });
    // A rule renaming `into` to `from` would loop — it goes.
    await this.prisma.customerItemRule.updateMany({
      where: {
        ...scopeWhere(scope),
        itemKey: into,
        name: { not: null },
      },
      data: { name: null },
    });
    const ids = (await this.itemRows(scope, true))
      .filter((r) => itemKey(r.itemName) === from)
      .map((r) => r.id);
    if (ids.length)
      await this.prisma.bankTransaction.updateMany({
        where: { id: { in: ids } },
        data: { itemName: name },
      });
    // Only splits move category: a whole transaction keeps its name's one category.
    const splits = (await this.itemRows(scope)).filter((r) =>
      ids.includes(r.id),
    );
    await this.writeRows(scope, splits, () => category);
    this.logger.log(
      `${bookLabel(scope)}: item "${from}" merged into "${name}" (${ids.length} line(s))`,
    );
  }

  /** The Products tab: every item on the customer's receipts, with its category. */
  async products(scope: BookScope): Promise<ProductView[]> {
    const rows = await this.itemRows(scope, true);
    const keys = [...new Set(rows.map((r) => itemKey(r.itemName)))];
    const [rules, memory] = await Promise.all([
      this.itemRules(scope),
      this.memoryFor(keys),
    ]);
    return groupProducts(rows, rules, memory);
  }

  /**
   * "Always put this item in this category": saved as the customer's rule, and their
   * existing rows of it are moved at once (taxes re-decided), so the ledger and reports are
   * right without a Generate. Every later receipt gets it too.
   */
  async saveRule(
    scope: BookScope,
    rawKey: string,
    rawCategory: string,
  ): Promise<void> {
    const key = itemKey(rawKey) || rawKey.trim().toLowerCase().slice(0, 191);
    if (!key) throw new NotFoundException('That product has no name');
    const category = await this.accounts.validCategory(scope, rawCategory);
    // Not an upsert: the unique key holds a nullable companyId (see scope.ts).
    const existing = await this.prisma.customerItemRule.findFirst({
      where: { ...scopeWhere(scope), itemKey: key },
      select: { id: true },
    });
    if (existing) {
      await this.prisma.customerItemRule.update({
        where: { id: existing.id },
        data: { category },
      });
    } else {
      await this.prisma.customerItemRule.create({
        data: { ...scopeWhere(scope), itemKey: key, category },
      });
    }
    const rows = (await this.itemRows(scope)).filter(
      (r) => itemKey(r.itemName) === key,
    );
    await this.writeRows(scope, rows, () => category);
  }

  /**
   * Remove the customer's rule: their rows of that item go back to what the firm memory
   * says, else to the category of the transaction they were split from.
   */
  async resetRule(scope: BookScope, rawKey: string): Promise<void> {
    const key = itemKey(rawKey) || rawKey.trim().toLowerCase();
    const where = { ...scopeWhere(scope), itemKey: key };
    const rule = await this.prisma.customerItemRule.findFirst({ where });
    if (!rule)
      throw new NotFoundException('That product has no saved category');
    await this.prisma.customerItemRule.deleteMany({ where });
    const rows = (await this.itemRows(scope)).filter(
      (r) => itemKey(r.itemName) === key,
    );
    const memory = await this.memoryFor([key]);
    await this.writeRows(
      scope,
      rows,
      (r) => resolveItem(key, new Map(), memory, r.parentCategory).category,
    );
  }

  /** The firm memory for these keys, `itemKey` → category. */
  private async memoryFor(
    keys: readonly string[],
  ): Promise<Map<string, string>> {
    if (!keys.length) return new Map();
    const found = await this.prisma.productMemory.findMany({
      where: { itemKey: { in: [...keys] } },
      select: { itemKey: true, category: true },
    });
    return new Map(found.map((m) => [m.itemKey, m.category]));
  }

  /** Store the AI's answers the memory lacks; fill the ones it held as Uncategorized. */
  private async learn(
    answers: ReadonlyArray<{ key: string; name: string; category: string }>,
    memory: ReadonlyMap<string, string>,
  ): Promise<void> {
    const { creates, fills } = productMemoryWrites(answers, memory);
    if (creates.length) {
      await this.prisma.productMemory.createMany({
        data: creates,
        skipDuplicates: true,
      });
    }
    for (const f of fills) {
      await this.prisma.productMemory.update({
        where: { itemKey: f.itemKey },
        data: { category: f.category },
      });
    }
  }

  /**
   * The customer's item rows: splits with a receipt line, on statements in the ledger.
   * `withProducts`: also the transactions whose Product column is filled (a one-item
   * receipt, step2 2026-11-15) — listed on the Products tab, but never moved by a product
   * rule: a whole transaction keeps its name's one category.
   */
  private async itemRows(
    scope: BookScope,
    withProducts = false,
  ): Promise<ItemRow[]> {
    const rows = await this.prisma.bankTransaction.findMany({
      where: {
        ...scopeWhere(scope),
        ...(!withProducts && { splitOfId: { not: null } }),
        itemName: { not: null },
        statement: { deletedAt: null, status: StatementStatus.DONE },
      },
      select: {
        id: true,
        itemName: true,
        amount: true,
        offsetAccount: true,
        debitAccount: true,
        creditAccount: true,
        accrualType: true,
        splitOf: { select: { offsetAccount: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      itemName: r.itemName ?? '',
      amount: Number(r.amount),
      offsetAccount: r.offsetAccount,
      debitAccount: r.debitAccount,
      creditAccount: r.creditAccount,
      accrualType: r.accrualType,
      parentCategory: r.splitOf?.offsetAccount ?? r.offsetAccount,
    }));
  }

  /** Move these rows to `next`'s category, then re-decide THEIR taxes at once. */
  private async writeRows(
    scope: BookScope,
    rows: readonly ItemRow[],
    next: (row: ItemRow) => string,
  ): Promise<void> {
    const updates = rows.flatMap((row) => {
      const category = next(row);
      if (category === row.offsetAccount) return [];
      // The bank side never changes; only the offset does, so re-derive both columns.
      const bank = bankSideOf(
        row.amount,
        row.debitAccount,
        row.creditAccount,
        row.accrualType,
      );
      return [
        this.prisma.bankTransaction.update({
          where: { id: row.id },
          data: {
            offsetAccount: category,
            ...entryFor(row.amount, bank, category, row.accrualType),
          },
        }),
      ];
    });
    if (!updates.length) return;
    await this.prisma.$transaction(updates);
  }
}

interface ItemRow {
  id: number;
  itemName: string;
  amount: number;
  offsetAccount: string;
  debitAccount: string;
  creditAccount: string;
  accrualType: AccrualType | null;
  /** The category of the transaction this item was split from. */
  parentCategory: string;
}
