import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import { typeFor, type TypeContext } from '../bookkeeping/chart-of-accounts';
import { scopeWhere, type BookScope } from '../bookkeeping/scope';
import { takeOverRow } from '../bookkeeping/row-takeover';
import { ledgerNameId } from '../bookkeeping/sub-name-parents';
import { parseNameFields, TaxService } from '../bookkeeping/tax.service';
import { PrismaService } from '../prisma/prisma.service';
import { groupForQboType } from '../bookkeeping/qbo-group-lock';
import {
  familyHash,
  familyLines,
  foldTaxSplits,
  ownPayeeSubNames,
  pickQboAccount,
  qboAccountType,
  qboEntityTypeFor,
  qboBody,
  qboCategoryName,
  qboPayeeName,
  qboPayeeOf,
  mayRenamePayee,
  qboProfileBody,
  qboProfileSame,
  qboQuote,
  qboText,
  qboTypeOf,
  type QboAccountRow,
  type QboBodyOmit,
  type QboFamily,
  type QboFieldValue,
  type QboPayeeLink,
  type QboProfileField,
  type QboRefs,
} from './qbo-mapping.util';
import {
  acceptMatch,
  candidatesFor,
  verifyMatch,
  type DatedCents,
  type QboBankAccount,
} from './qbo-bank-match.util';
import {
  DEPOSIT_UPDATES_HELD,
  depositProblem,
  depositUpdate,
  depositUpdatesOn,
  type LiveDeposit,
} from './qbo-deposit.util';
import { qboPushState } from './qbo-push-state';
import {
  refLinkPlan,
  relinkKey,
  relinkPlan,
  wrapperQboType,
  type PayeeRefRow,
  type QboPayee,
} from './qbo-relink.util';
import {
  parseQboRefs,
  rekeyPayee,
  reusableAccount,
  reusablePayee,
  type QboRowRefs,
} from './qbo-refs.util';
import { QboCallError, QboSystemClient } from './qbo-system.client';

/** At most this many QuickBooks writes per book per run — the next run takes the rest. */
const MAX_PER_RUN = 150;
const DEBOUNCE_MS = 2_000;
/** step12 (2026-12-23): a row QuickBooks refused is sent again, unchanged, only this often. */
const REFUSED_RETRY_MS = 6 * 3_600_000;
/** How far apart a bank row and the QuickBooks transaction it already is may be dated. */
const EXISTING_DAYS = 3;
/** step11 part 3: how far back a bank account's transactions are compared (days). */
const MATCH_DAYS = 90;
/** QuickBooks transactions read per query for that comparison (its maximum). */
const MATCH_PAGE = 1000;
/** step8 (2026-12-03): how long a company's live payee list is kept in memory. */
const PAYEE_CACHE_MS = 2 * 60_000;

type EntityType = 'Vendor' | 'Customer' | 'Employee';

/** step8 (2026-12-03): what a rename did in QuickBooks (shown to staff when it did not). */
export type QboRenameResult =
  | { renamed: true }
  | { renamed: false; reason: string };

const ENTITY_TYPES: readonly string[] = ['Vendor', 'Customer', 'Employee'];
const isEntityType = (t: string | null | undefined): t is EntityType =>
  !!t && ENTITY_TYPES.includes(t);

/** step11 part 5: a name / sub-name with its QuickBooks link and profile. */
interface LinkedName {
  /** The name it is pushed under (the sub-name's own, or the name). */
  name: string;
  qboId: string | null;
  qboType: string | null;
  /** step11 part 8: our name when it was linked (null = before part 8). */
  linkedAs: string | null;
  fields: QboProfileField[];
  /** step11 part 6: its group (a sub-name's own, else its parent's) — what a new payee is made as. */
  group: string | null;
}

/** step11 part 6: a QuickBooks tax code with the rates of each side (percent). */
interface QboTaxCode {
  id: string;
  sales: number[];
  purchase: number[];
}

/** step11 part 6: the sub-names of a run — their names, and which are their own payee. */
interface RunSubNames {
  names: Map<number, string>;
  own: Set<number>;
}

/** Thrown to stop a book's run: QuickBooks is off or needs a reconnect (409 / 404). */
class StopRun extends Error {}

/**
 * step11 part 8: `qboHash` of a row "Sync from QuickBooks" just wrote from QuickBooks — the push
 * ADOPTS its hash (nothing written), so only a later edit here goes back to QuickBooks.
 */
export const QBO_PULLED_HASH = 'pulled';

const ROW_SELECT = {
  id: true,
  externalId: true,
  amount: true,
  postingDate: true,
  pendingDate: true,
  description: true,
  memo: true,
  name: true,
  subNameId: true,
  offsetAccount: true,
  qboId: true,
  qboType: true,
  qboHash: true,
  qboRefs: true,
  qboError: true,
  statementId: true,
  position: true,
  statement: {
    select: {
      source: true,
      accountName: true,
      plaidAccount: {
        select: { id: true, kind: true, accountName: true, qboAccountId: true },
      },
    },
  },
  splits: {
    select: {
      id: true,
      amount: true,
      offsetAccount: true,
      name: true,
      subNameId: true,
      splitRuleId: true,
      ruleSourceId: true,
    },
  },
} satisfies Prisma.BankTransactionSelect;

type Row = Prisma.BankTransactionGetPayload<{ select: typeof ROW_SELECT }>;

/** What one run of a book has looked up in QuickBooks already. */
interface RunCache {
  accounts: Map<string, string>;
  entities: Map<string, { id: string; type: EntityType } | null>;
  types: TypeContext;
  /** step11 part 3: class name → QuickBooks Class id (null = none could be found / made). */
  classes: Map<string, string | null>;
  /** step11 part 4: location → Department id, customer → Customer id (null = none). */
  locations: Map<string, string | null>;
  customers: Map<string, string | null>;
  /** step11 part 3: QuickBooks' Bank + Credit Card accounts (read once a run). */
  bankAccounts?: QboBankAccount[];
  /** QuickBooks transactions of the last MATCH_DAYS, by their bank account id. */
  recent?: Map<string, DatedCents[]>;
  /** step11 part 6: QuickBooks' live accounts (read once a run, made ones added). */
  qboAccounts?: QboAccountRow[];
  /** step11 part 6: tax code name → id + rates (read once a run, only when a row has one). */
  taxCodes?: Map<string, QboTaxCode>;
}

/** step11 part 3: the answers of the book's QuickBooks-linked columns, per transaction id. */
interface LinkedAnswers {
  classOf: Map<number, string>;
  fieldsOf: Map<number, QboFieldValue[]>;
  /** step11 part 4 */
  locationOf: Map<number, string>;
  customerOf: Map<number, string>;
  /** step11 part 6: the TAXCODE column. */
  taxCodeOf: Map<number, string>;
}

const noLinkedAnswers = (): LinkedAnswers => ({
  classOf: new Map(),
  fieldsOf: new Map(),
  locationOf: new Map(),
  customerOf: new Map(),
  taxCodeOf: new Map(),
});

/** step11 part 6: how a run decides a family's tax — the tax rules and QuickBooks' codes. */
interface TaxContext {
  /** Split rules with no category of their own — a tax cut ("GST"). */
  ruleIds: Set<number>;
  codes: Map<string, QboTaxCode> | null;
}

const day = (d: Date): string => d.toISOString().slice(0, 10);

/** A profile body for a NEW payee: only the parts that have a value. */
const filled = (body: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(body).filter(([, v]) =>
      typeof v === 'string' ? !!v : Object.values(v as object).some(Boolean),
    ),
  );

/**
 * step11 (internal, 2026-11-23): pushes a company's bank-feed transactions to its QuickBooks
 * file while an ADMIN has turned it on (`QuickBooksAccount.updateQuickbooks`, the moment it
 * was turned on). Only the customer API writes these rows, so it is the one that keeps
 * QuickBooks in step:
 * - a NEW Plaid row (created since the switch) → a Purchase / Deposit with its splits as
 *   lines, the payee as vendor / customer, the category as the account (made if missing);
 * - a pushed row whose name / category / splits / amount changed (`qboHash`) → updated;
 * - a pushed row whose statement was deleted, or that the bank took back → deleted there.
 * Triggered right after new rows are categorized and after a staff edit (`syncSoon`); a
 * cron every 2 minutes catches every other edit path (rules, merges, renames).
 */
@Injectable()
export class QuickBooksSyncService {
  private readonly logger = new Logger(QuickBooksSyncService.name);
  private readonly running = new Map<number, Promise<void>>();
  private readonly again = new Set<number>();
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private sweeping = false;
  /** Rows QuickBooks refused, with the version refused (in memory: a restart tries once more). */
  private readonly refused = new Map<number, { hash: string; at: number }>();
  /** step11 part 6: books whose linked names took QuickBooks' group since this process started. */
  private readonly groupsSynced = new Set<number>();
  /** Payee reads under way, by company. */
  private readonly payeeReads = new Map<number, Promise<QboPayee[]>>();
  private readonly payeeCache = new Map<
    number,
    { at: number; payees: QboPayee[] }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: QboSystemClient,
    private readonly tax: TaxService,
  ) {}

  /** Push this book soon (debounced). Never throws. */
  syncSoon(bookId: number): void {
    clearTimeout(this.timers.get(bookId));
    this.timers.set(
      bookId,
      setTimeout(() => {
        this.timers.delete(bookId);
        void this.sync(bookId).catch(() => undefined);
      }, DEBOUNCE_MS),
    );
  }

  /**
   * step8 (2026-12-03): two minutes after a start, every book of a connected QuickBooks file
   * (push on or off) is relinked once — names imported before the sub-customer / deposit fixes
   * take their QuickBooks payee and group without waiting for a push or a "Sync from QuickBooks".
   */
  onApplicationBootstrap(): void {
    setTimeout(() => void this.relinkConnected(), 120_000).unref();
  }

  async relinkConnected(): Promise<void> {
    try {
      const files = await this.prisma.quickBooksAccount.findMany({
        where: { lastError: null, transferOn: null },
        select: { companyId: true },
      });
      if (!files.length) return;
      const books = await this.prisma.book.findMany({
        where: {
          companyId: { in: files.map((f) => f.companyId) },
          deletedAt: null,
        },
        select: { id: true, customerId: true, companyId: true },
      });
      for (const b of books) {
        if (!b.companyId) continue;
        this.groupsSynced.add(b.id);
        await this.relinkNames({
          customerId: b.customerId,
          bookId: b.id,
          companyId: b.companyId,
        });
      }
    } catch (err) {
      this.logger.warn(`QuickBooks boot relink failed: ${String(err)}`);
    }
  }

  @Cron('30 */2 * * * *')
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const on = await this.prisma.quickBooksAccount.findMany({
        where: {
          updateQuickbooks: { not: null },
          lastError: null,
          transferOn: null,
        },
        select: { companyId: true },
      });
      if (!on.length) return;
      const books = await this.prisma.book.findMany({
        where: {
          companyId: { in: on.map((o) => o.companyId) },
          deletedAt: null,
        },
        select: { id: true },
      });
      for (const b of books) await this.sync(b.id).catch(() => undefined);
    } finally {
      this.sweeping = false;
    }
  }

  /** One run per book at a time; a call during a run makes it run once more. */
  async sync(bookId: number): Promise<void> {
    const current = this.running.get(bookId);
    if (current) {
      this.again.add(bookId);
      return current;
    }
    const run = (async () => {
      try {
        do {
          this.again.delete(bookId);
          await this.runBook(bookId);
        } while (this.again.has(bookId));
      } catch (err) {
        this.logger.warn(
          `book #${bookId}: QuickBooks push failed: ${String(err)}`,
        );
      } finally {
        this.running.delete(bookId);
      }
    })();
    this.running.set(bookId, run);
    return run;
  }

  /**
   * Rows about to be hard-deleted (the bank took them back, a feed month an upload now
   * covers, an account no longer shared): their QuickBooks transactions are deleted too,
   * in the background. Call BEFORE the delete. Never throws.
   */
  async forgetRows(where: Prisma.BankTransactionWhereInput): Promise<void> {
    try {
      const rows = await this.prisma.bankTransaction.findMany({
        where: { ...where, qboId: { not: null }, companyId: { not: null } },
        select: { companyId: true, qboId: true, qboType: true },
      });
      for (const r of rows) {
        void this.client
          .remove(
            r.companyId!,
            r.qboType === 'Deposit' ? 'Deposit' : 'Purchase',
            r.qboId!,
          )
          .catch((err) =>
            this.logger.warn(
              `company #${r.companyId}: QuickBooks ${r.qboType} ${r.qboId} not removed: ${String(err)}`,
            ),
          );
      }
    } catch (err) {
      this.logger.warn(`forgetRows failed: ${String(err)}`);
    }
  }

  // ── step11.md (2026-11-25): a payee renamed in our books is renamed in QuickBooks ──

  /**
   * The name a payee's rows were last pushed under, before a NAME rule for `matchKey`
   * renames them: the rule's current name (an earlier rename), else the key itself. Read it
   * BEFORE the rule is saved. null = nothing of it was pushed yet (nothing to rename there).
   */
  async pushedPayee(
    scope: BookScope,
    matchKey: string,
  ): Promise<string | null> {
    try {
      const key = matchKey.trim().toLowerCase();
      if (!key || !scope.companyId) return null;
      const rule = await this.prisma.customerNameRule.findFirst({
        where: { ...scopeWhere(scope), matchType: 'NAME', matchKey: key },
        select: { name: true },
      });
      const names = [key, ...(rule?.name ? [rule.name] : [])];
      const row = await this.prisma.bankTransaction.findFirst({
        where: {
          ...scopeWhere(scope),
          splitOfId: null,
          qboId: { not: null },
          name: { in: names },
        },
        select: { name: true },
        orderBy: { qboSyncedAt: 'desc' },
      });
      return row?.name ?? null;
    } catch (err) {
      this.logger.warn(`pushedPayee failed: ${String(err)}`);
      return null;
    }
  }

  /**
   * Renames the payee in QuickBooks (its Vendor / Customer / Employee DisplayName) and pushes
   * the book's rows now. When QuickBooks already has a payee called `to`, nothing is renamed
   * — the push then moves the rows onto it. Runs in the background; never throws.
   */
  renamePayee(scope: BookScope, from: string | null, to: string | null): void {
    if (!from || !to || !scope.companyId) return;
    if (from.trim() === to.trim()) return;
    void this.renameNow(scope.bookId, scope.companyId, from, to)
      .catch((err) =>
        this.logger.warn(
          `book #${scope.bookId}: QuickBooks rename "${from}" → "${to}" failed: ${String(err)}`,
        ),
      )
      .finally(() => this.syncSoon(scope.bookId));
  }

  private async renameNow(
    bookId: number,
    companyId: number,
    from: string,
    to: string,
  ): Promise<void> {
    if ((await qboPushState(this.prisma, companyId)) !== 'ON') return;
    // The plain name and its "-mix" form: whichever QuickBooks has is renamed.
    for (const mixed of [false, true]) {
      const oldName = qboPayeeName(from, mixed);
      const newName = qboPayeeName(to, mixed);
      if (oldName === newName) continue;
      const found = await this.findEntity(companyId, oldName);
      if (!found) continue;
      const taken = await this.findEntity(companyId, newName);
      // (QuickBooks compares names without case: "walmart" → "Walmart" finds itself.)
      if (taken && taken.id !== found.id) {
        this.logger.log(
          `book #${bookId}: QuickBooks already has "${newName}" — the rows move onto it`,
        );
        continue;
      }
      await this.client.update(companyId, found.type, found.id, {
        DisplayName: newName,
      });
      this.logger.log(
        `book #${bookId}: renamed QuickBooks ${found.type} ${found.id} "${oldName}" → "${newName}"`,
      );
    }
  }

  /**
   * step8 (2026-12-03, user: "when updating a name it should be updated in QuickBooks as well"):
   * a LINKED name / sub-name renamed here renames its QuickBooks payee by its id, whenever the
   * file is connected (push on or off — user's decision), and its "<name>-mix" twin when there
   * is one. `{name}` = the name's NEW spelling (a rename moves the link onto it, `copyNameRow`);
   * `{subNameId}` = the sub-name, already renamed. null = nothing linked / no file (the caller
   * falls back to `renamePayee`); otherwise whether it was renamed, and why not. Never throws.
   */
  async renameLinked(
    scope: BookScope,
    target: { name: string } | { subNameId: number },
  ): Promise<QboRenameResult | null> {
    const companyId = scope.companyId;
    if (!companyId) return null;
    try {
      const file = await this.prisma.quickBooksAccount.findUnique({
        where: { companyId },
        select: { lastError: true, transferOn: true },
      });
      if (!file || file.transferOn) return null;
      const row =
        'subNameId' in target
          ? await this.prisma.subName.findFirst({
              where: { id: target.subNameId, bookId: scope.bookId },
              select: { id: true, name: true, qboId: true, qboType: true },
            })
          : await this.prisma.ledgerName.findFirst({
              where: { bookId: scope.bookId, name: target.name },
              select: { id: true, name: true, qboId: true, qboType: true },
            });
      const type = row?.qboType;
      if (
        !row?.qboId ||
        (type !== 'Vendor' && type !== 'Customer' && type !== 'Employee')
      )
        return null;
      if (file.lastError)
        return {
          renamed: false,
          reason:
            'QuickBooks needs to be reconnected — it was not renamed there.',
        };
      const wanted = qboText(row.name);
      const current = await this.displayNameOf(companyId, type, row.qboId);
      if (!current)
        return {
          renamed: false,
          reason:
            'Its QuickBooks payee is gone or inactive — nothing was renamed there.',
        };
      const save = (linkedAs: string) =>
        'subNameId' in target
          ? this.prisma.subName.update({
              where: { id: row.id },
              data: { qboLinkedAs: linkedAs },
            })
          : this.prisma.ledgerName.update({
              where: { id: row.id },
              data: { qboLinkedAs: linkedAs },
            });
      if (current === wanted) {
        await save(wanted);
        return { renamed: true };
      }
      // A person typed this name, so "Acme" → "Acme Inc" is fine here (`mayRenamePayee` guards
      // the push's automatic renames — the step11 part 9 loop); only a split's "-mix" form is ours.
      if (/-mix\s*$/i.test(wanted))
        return {
          renamed: false,
          reason: `"${wanted}" is the form QuickBooks uses for split transactions — it was not renamed there.`,
        };
      const taken = await this.findEntity(companyId, wanted);
      if (taken && taken.id !== row.qboId)
        return {
          renamed: false,
          reason: `QuickBooks already has a payee named "${wanted}" — it was not renamed there.`,
        };
      await this.client.renamePayee(companyId, type, row.qboId, wanted);
      await save(wanted);
      this.forgetPayees(companyId);
      this.logger.log(
        `book #${scope.bookId}: renamed QuickBooks ${type} ${row.qboId} "${current}" → "${wanted}"`,
      );
      await this.renameMix(companyId, current, wanted);
      this.syncSoon(scope.bookId);
      return { renamed: true };
    } catch (err) {
      this.logger.warn(
        `book #${scope.bookId}: QuickBooks rename failed: ${String(err)}`,
      );
      return {
        renamed: false,
        reason:
          err instanceof QboCallError
            ? `QuickBooks refused the new name: ${err.message}`
            : 'QuickBooks could not be reached — it was not renamed there.',
      };
    }
  }

  /**
   * step8 (2026-12-03): after a NAME rule renamed a payee — its link renames the QuickBooks
   * payee (any push state); an unlinked one keeps the old way (`renamePayee`: by its pushed
   * DisplayName, only while the push is on). Never throws.
   */
  async renameName(
    scope: BookScope,
    pushedAs: string | null,
    newName: string | null,
  ): Promise<QboRenameResult | null> {
    if (!newName) return null;
    const linked = await this.renameLinked(scope, { name: newName });
    if (linked) return linked;
    this.renamePayee(scope, pushedAs, newName);
    return null;
  }

  /** A live payee's DisplayName by its id (QuickBooks lists only active ones); null = none. */
  private async displayNameOf(
    companyId: number,
    type: EntityType,
    id: string,
  ): Promise<string | null> {
    const res = await this.client.query<Record<string, unknown>>(
      companyId,
      `select * from ${type} where Id = ${qboQuote(id)}`,
    );
    const list = res[type] as Array<{ DisplayName?: unknown }> | undefined;
    const name = list?.[0]?.DisplayName;
    return typeof name === 'string' ? name : null;
  }

  /** The "<old>-mix" payee follows a rename, when QuickBooks has one and the new form is free. */
  private async renameMix(
    companyId: number,
    from: string,
    to: string,
  ): Promise<void> {
    const oldMix = qboPayeeName(from, true);
    const newMix = qboPayeeName(to, true);
    if (oldMix === newMix) return;
    const found = await this.findEntity(companyId, oldMix);
    if (!found) return;
    const taken = await this.findEntity(companyId, newMix);
    if (taken && taken.id !== found.id) return;
    await this.client.renamePayee(companyId, found.type, found.id, newMix);
  }

  private async findEntity(
    companyId: number,
    name: string,
  ): Promise<{ id: string; type: EntityType } | null> {
    for (const type of ['Vendor', 'Customer', 'Employee'] as const) {
      const id = await this.findOne(
        companyId,
        type,
        `DisplayName = ${qboQuote(name)}`,
      );
      if (id) return { id, type };
    }
    return null;
  }

  // ── A book's run ─────────────────────────────────────────────────────────

  private async runBook(bookId: number): Promise<void> {
    const book = await this.prisma.book.findUnique({
      where: { id: bookId },
      select: { customerId: true, companyId: true, deletedAt: true },
    });
    if (!book?.companyId || book.deletedAt) return;
    const companyId = book.companyId;
    const qbo = await this.prisma.quickBooksAccount.findUnique({
      where: { companyId },
      select: { updateQuickbooks: true, lastError: true, transferOn: true },
    });
    if (!qbo?.updateQuickbooks || qbo.lastError || qbo.transferOn) return;
    const scope: BookScope = { customerId: book.customerId, bookId, companyId };

    let writes = 0;
    try {
      writes += await this.removeOrphans(bookId, companyId);
      const rows = await this.prisma.bankTransaction.findMany({
        where: {
          bookId,
          splitOfId: null,
          externalId: { not: null },
          OR: [
            {
              statement: { source: 'PLAID', status: 'DONE', deletedAt: null },
              OR: [
                { qboId: { not: null } },
                { createdAt: { gte: qbo.updateQuickbooks } },
              ],
            },
            // step11 part 8: rows brought in from QuickBooks — only ever UPDATED there.
            {
              statement: {
                source: 'QUICKBOOKS',
                status: 'DONE',
                deletedAt: null,
              },
              qboId: { not: null },
            },
          ],
        },
        select: ROW_SELECT,
        orderBy: { id: 'asc' },
      });
      await this.syncLinkedGroups(scope);
      const subNames = await this.subNamesOf(bookId, rows);
      const linked = await this.linkedAnswers(bookId, rows);
      let cache: RunCache | null = null;
      const newCache = async (): Promise<RunCache> => ({
        accounts: new Map(),
        entities: new Map(),
        types: await this.tax.typeContext(scope),
        classes: new Map(),
        locations: new Map(),
        customers: new Map(),
      });
      // step11 part 6: QuickBooks' tax codes are read only when a row has one.
      const tax: TaxContext = { ruleIds: new Set(), codes: null };
      if (linked.taxCodeOf.size) {
        cache = await newCache();
        tax.codes = await this.taxCodes(companyId, cache);
        tax.ruleIds = new Set(
          (
            await this.prisma.taxAgency.findMany({
              where: { bookId, category: null },
              select: { id: true },
            })
          ).map((a) => a.id),
        );
      }
      // step12 (2026-12-23): new and changed rows first, then those QuickBooks refused before —
      // 330 refused rows, tried again every run, kept company 93's new ones from ever being sent.
      const fresh: Array<{ row: Row; family: QboFamily; hash: string }> = [];
      const retries: typeof fresh = [];
      for (const row of rows) {
        if (parseQboRefs(row.qboRefs).locked) continue;
        const family = this.familyOf(row, subNames, linked, tax);
        if (!family) continue;
        const hash = familyHash(family);
        if (row.qboId && row.qboHash === hash) continue;
        if (row.qboId && row.qboHash === QBO_PULLED_HASH) {
          // step11 part 8: just written FROM QuickBooks — nothing to send back.
          await this.prisma.bankTransaction.update({
            where: { id: row.id },
            data: { qboHash: hash },
          });
          continue;
        }
        const before = this.refused.get(row.id);
        if (before?.hash === hash) {
          if (Date.now() - before.at >= REFUSED_RETRY_MS)
            retries.push({ row, family, hash });
        } else if (row.qboError && !before) retries.push({ row, family, hash });
        else fresh.push({ row, family, hash });
      }
      for (const { row, family, hash } of [...fresh, ...retries]) {
        if (writes >= MAX_PER_RUN) {
          this.again.add(bookId);
          break;
        }
        cache ??= await newCache();
        writes++;
        await this.push(companyId, scope, row, family, hash, cache);
      }
    } catch (err) {
      if (err instanceof StopRun) return;
      throw err;
    }
    if (writes) {
      this.logger.log(
        `book #${bookId} (company #${companyId}): ${writes} QuickBooks write(s)`,
      );
    }
  }

  /** A pushed row whose statement was deleted leaves QuickBooks too. */
  private async removeOrphans(
    bookId: number,
    companyId: number,
  ): Promise<number> {
    const rows = await this.prisma.bankTransaction.findMany({
      where: {
        bookId,
        qboId: { not: null },
        // step11 part 8: a QuickBooks transaction we only mirror is never deleted from here.
        statement: { source: { not: 'QUICKBOOKS' } },
        OR: [
          { statement: { deletedAt: { not: null } } },
          { statement: { status: { not: 'DONE' } } },
        ],
      },
      select: { id: true, qboId: true, qboType: true },
      take: MAX_PER_RUN,
    });
    for (const r of rows) {
      try {
        await this.client.remove(
          companyId,
          r.qboType === 'Deposit' ? 'Deposit' : 'Purchase',
          r.qboId!,
        );
      } catch (err) {
        this.stopOn(err);
        if (!this.isNotFound(err)) {
          await this.fail(r.id, err);
          continue;
        }
      }
      await this.prisma.bankTransaction.update({
        where: { id: r.id },
        data: {
          qboId: null,
          qboType: null,
          qboHash: null,
          qboSyncedAt: null,
          qboError: null,
        },
      });
    }
    return rows.length;
  }

  /**
   * The rows' sub-names, and which of them are their own QuickBooks payee — step11 part 7:
   * every ordinary one (`ownPayeeSubNames`).
   */
  private async subNamesOf(bookId: number, rows: Row[]): Promise<RunSubNames> {
    const ids = new Set<number>();
    for (const r of rows) {
      if (r.subNameId) ids.add(r.subNameId);
      for (const s of r.splits) if (s.subNameId) ids.add(s.subNameId);
    }
    if (!ids.size) return { names: new Map(), own: new Set() };
    const found = await this.prisma.subName.findMany({
      where: { bookId, id: { in: [...ids] } },
      select: { id: true, name: true, splitKey: true },
    });
    return {
      names: new Map(found.map((s) => [s.id, s.name])),
      own: ownPayeeSubNames(found),
    };
  }

  /**
   * step8 (2026-12-02): a category staff just made is made in QuickBooks too (found there by
   * name first, never twice), with its type's AccountType. Only while the push is on — off,
   * the first row pushed under it makes it, as before. Never throws.
   */
  async ensureAccount(
    scope: BookScope,
    name: string,
    type: Parameters<typeof qboAccountType>[1],
  ): Promise<boolean> {
    return this.ensureNow(scope, `category "${name}"`, async (cache) => {
      await this.accountId(
        scope.companyId!,
        qboCategoryName(name, type !== 'INCOME'),
        type,
        cache,
        type !== 'INCOME',
      );
    });
  }

  /** step8: a class staff just added is made in QuickBooks too (found first). Never throws. */
  async ensureClass(scope: BookScope, name: string): Promise<boolean> {
    return this.ensureNow(scope, `class "${name}"`, async (cache) => {
      if (!(await this.classId(scope.companyId!, name, cache)))
        throw new Error('QuickBooks did not take it');
    });
  }

  private async ensureNow(
    scope: BookScope,
    what: string,
    run: (cache: RunCache) => Promise<void>,
  ): Promise<boolean> {
    if (!scope.companyId) return false;
    if ((await qboPushState(this.prisma, scope.companyId)) !== 'ON')
      return false;
    try {
      await run({
        accounts: new Map(),
        entities: new Map(),
        types: await this.tax.typeContext(scope),
        classes: new Map(),
        locations: new Map(),
        customers: new Map(),
      });
      this.logger.log(`book #${scope.bookId}: ${what} is in QuickBooks`);
      return true;
    } catch (err) {
      this.logger.warn(
        `book #${scope.bookId}: ${what} not made in QuickBooks: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  /**
   * step8 (2026-12-02): every name / sub-name of the book takes the QuickBooks payee of EXACTLY
   * its name (`relinkPlan`) — a wrong link (a Vendor made for a QuickBooks Customer) is
   * corrected — and its group follows that payee's type. Runs once per book and process with
   * the push, after the import and after "Sync from QuickBooks". Reads only (a connected file
   * is enough, the push may be off); never throws.
   */
  async relinkNames(scope: BookScope): Promise<number> {
    if (!scope.companyId) return 0;
    try {
      const payees = await this.qboPayees(scope.companyId);
      this.payeeCache.set(scope.companyId, { at: Date.now(), payees });
      if (!payees.length) return 0;
      const [names, subs] = await Promise.all([
        this.prisma.ledgerName.findMany({
          where: { bookId: scope.bookId },
          select: { id: true, name: true, qboId: true, qboType: true },
        }),
        this.prisma.subName.findMany({
          where: { bookId: scope.bookId, splitKey: '' },
          select: { id: true, name: true, qboId: true, qboType: true },
        }),
      ]);
      // Names that only live on rows (no LedgerName yet) can be linked too.
      const known = new Set(names.map((n) => relinkKey(n.name)));
      const rowNames = await this.prisma.bankTransaction.findMany({
        where: { bookId: scope.bookId, name: { not: null }, splitOfId: null },
        distinct: ['name'],
        select: { name: true },
      });
      const extra = rowNames
        .map((r) => r.name!)
        .filter((n) => !known.has(relinkKey(n)));
      const nameChanges = relinkPlan(
        [
          ...names,
          ...extra.map((name, i) => ({
            id: -1 - i,
            name,
            qboId: null,
            qboType: null,
          })),
        ],
        payees,
      );
      const subChanges = relinkPlan(subs, payees);
      for (const c of nameChanges) {
        const group = await groupForQboType(this.prisma, scope, c.qboType);
        const data = {
          qboId: c.qboId,
          qboType: c.qboType,
          qboLinkedAs: c.linkedAs,
          ...(group ? { group } : {}),
        };
        const id =
          c.id > 0
            ? c.id
            : await ledgerNameId(this.prisma, scope, extra[-1 - c.id]);
        await this.prisma.ledgerName.update({ where: { id }, data });
      }
      for (const c of subChanges) {
        const group = await groupForQboType(this.prisma, scope, c.qboType);
        await this.prisma.subName.update({
          where: { id: c.id },
          data: {
            qboId: c.qboId,
            qboType: c.qboType,
            qboLinkedAs: c.linkedAs,
            ...(group ? { group } : {}),
          },
        });
      }
      // step8 (2026-12-03): names the spelling could not link — by the payee their rows carry.
      const linkedNames = new Set(
        nameChanges.filter((c) => c.id > 0).map((c) => c.id),
      );
      const linkedSubs = new Set(subChanges.map((c) => c.id));
      const unlinkedName = new Map<string, number>();
      for (const n of names)
        if (!n.qboId && !linkedNames.has(n.id))
          unlinkedName.set(`n:${relinkKey(n.name)}`, n.id);
      const unlinked = new Set<string>(unlinkedName.keys());
      for (const sub of subs)
        if (!sub.qboId && !linkedSubs.has(sub.id)) unlinked.add(`s:${sub.id}`);
      const refs = refLinkPlan(
        await this.payeeRefRows(scope.bookId),
        payees,
        unlinked,
      );
      for (const [owner, payee] of refs) {
        const group = await groupForQboType(this.prisma, scope, payee.type);
        const data = {
          qboId: payee.id,
          qboType: payee.type,
          qboLinkedAs: payee.name,
          ...(group ? { group } : {}),
        };
        if (owner.startsWith('s:'))
          await this.prisma.subName.update({
            where: { id: Number(owner.slice(2)) },
            data,
          });
        else {
          const id = unlinkedName.get(owner);
          if (id) await this.prisma.ledgerName.update({ where: { id }, data });
        }
      }
      const wrappers = await this.groupWrappers(scope);
      const changed = nameChanges.length + subChanges.length + refs.size;
      if (changed || wrappers)
        this.logger.log(
          `book #${scope.bookId}: linked ${nameChanges.length} name(s) and ${subChanges.length} sub-name(s) to their QuickBooks payee by name, ${refs.size} by their rows; ${wrappers} name(s) with sub-names took their sub-names' group`,
        );
      return changed;
    } catch (err) {
      this.logger.warn(
        `book #${scope.bookId}: QuickBooks names not linked: ${String(err)}`,
      );
      return 0;
    }
  }

  /**
   * step8 (2026-12-03): the payee each top-level row was pushed / pulled with, grouped by whose
   * row it is (a sub-name's, else its name's) — `refLinkPlan`'s input.
   */
  private async payeeRefRows(bookId: number): Promise<PayeeRefRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        name: string | null;
        subNameId: number | null;
        pid: string | null;
        mix: string | null;
      }>
    >`SELECT name, subNameId,
        JSON_UNQUOTE(JSON_EXTRACT(qboRefs, '$.payee.id')) AS pid,
        JSON_UNQUOTE(JSON_EXTRACT(qboRefs, '$.payee.mix')) AS mix
      FROM BankTransaction
      WHERE bookId = ${bookId} AND splitOfId IS NULL AND qboRefs IS NOT NULL
      GROUP BY name, subNameId, pid, mix`;
    const out: PayeeRefRow[] = [];
    for (const r of rows) {
      const owner = r.subNameId
        ? `s:${r.subNameId}`
        : r.name
          ? `n:${relinkKey(r.name)}`
          : null;
      if (!owner) continue;
      const pid = r.pid && r.pid !== 'null' ? r.pid : null;
      out.push({ owner, payeeId: pid, mix: r.mix === 'true' });
    }
    return out;
  }

  /**
   * step8 (2026-12-03): every unlinked name with sub-names takes the group its sub-names'
   * QuickBooks type gives (`wrapperQboType`) — the Names filter places a name by its own group.
   * Answers how many changed.
   */
  private async groupWrappers(scope: BookScope): Promise<number> {
    const subs = await this.prisma.subName.findMany({
      where: { bookId: scope.bookId },
      select: { nameId: true, qboType: true },
    });
    const byName = new Map<number, Array<string | null>>();
    for (const s of subs) {
      const list = byName.get(s.nameId) ?? [];
      list.push(s.qboType);
      byName.set(s.nameId, list);
    }
    if (!byName.size) return 0;
    const parents = await this.prisma.ledgerName.findMany({
      where: { id: { in: [...byName.keys()] }, qboId: null },
      select: { id: true, group: true },
    });
    let changed = 0;
    for (const n of parents) {
      const type = wrapperQboType(byName.get(n.id) ?? []);
      if (!type) continue;
      const group = await groupForQboType(this.prisma, scope, type);
      if (!group || group === n.group) continue;
      await this.prisma.ledgerName.update({
        where: { id: n.id },
        data: { group },
      });
      changed++;
    }
    return changed;
  }

  /**
   * step8: every live Vendor / Customer / Employee (paged, at most 5 000 of each). step8
   * (2026-12-03): kept 2 minutes per company — the Rules tab's QuickBooks-style list reads it too.
   */
  async livePayees(companyId: number): Promise<QboPayee[]> {
    const hit = this.payeeCache.get(companyId);
    if (hit && Date.now() - hit.at < PAYEE_CACHE_MS) return hit.payees;
    // The Rules tab asks from several requests at once: one read answers them all.
    const running = this.payeeReads.get(companyId);
    if (running) return running;
    const read = this.qboPayees(companyId)
      .then((payees) => {
        this.payeeCache.set(companyId, { at: Date.now(), payees });
        return payees;
      })
      .finally(() => this.payeeReads.delete(companyId));
    this.payeeReads.set(companyId, read);
    return read;
  }

  /** Drops the cached payee list (after a rename here). */
  forgetPayees(companyId: number): void {
    this.payeeCache.delete(companyId);
  }

  private async qboPayees(companyId: number): Promise<QboPayee[]> {
    const out: QboPayee[] = [];
    for (const type of ['Vendor', 'Customer', 'Employee'] as const) {
      for (let page = 0; page < 5; page++) {
        const res = await this.client.query<Record<string, unknown>>(
          companyId,
          `select * from ${type} STARTPOSITION ${page * MATCH_PAGE + 1} MAXRESULTS ${MATCH_PAGE}`,
        );
        const list = (res[type] as Array<Record<string, unknown>>) ?? [];
        for (const e of list) {
          if (typeof e.Id !== 'string' || e.Active === false) continue;
          if (typeof e.DisplayName !== 'string') continue;
          out.push({
            id: e.Id,
            type,
            name: e.DisplayName,
            ...(typeof e.FullyQualifiedName === 'string' &&
            e.FullyQualifiedName !== e.DisplayName
              ? { fullName: e.FullyQualifiedName }
              : {}),
          });
        }
        if (list.length < MATCH_PAGE) break;
      }
    }
    return out;
  }

  /**
   * step11 part 6: once per book and process, every linked name / sub-name takes the group
   * its QuickBooks payee type stands for (names linked before groups came from QuickBooks).
   */
  private async syncLinkedGroups(scope: BookScope): Promise<void> {
    if (this.groupsSynced.has(scope.bookId)) return;
    this.groupsSynced.add(scope.bookId);
    await this.relinkNames(scope);
    try {
      const [names, subs] = await Promise.all([
        this.prisma.ledgerName.findMany({
          where: { bookId: scope.bookId, qboType: { not: null } },
          select: { id: true, group: true, qboType: true },
        }),
        this.prisma.subName.findMany({
          where: { bookId: scope.bookId, qboType: { not: null } },
          select: { id: true, group: true, qboType: true },
        }),
      ]);
      for (const n of names) {
        const group = await groupForQboType(this.prisma, scope, n.qboType);
        if (group && group !== n.group)
          await this.prisma.ledgerName.update({
            where: { id: n.id },
            data: { group },
          });
      }
      for (const s of subs) {
        const group = await groupForQboType(this.prisma, scope, s.qboType);
        if (group && group !== s.group)
          await this.prisma.subName.update({
            where: { id: s.id },
            data: { group },
          });
      }
    } catch (err) {
      this.logger.warn(
        `book #${scope.bookId}: QuickBooks groups not synced: ${String(err)}`,
      );
    }
  }

  /** step11 part 6: QuickBooks' tax codes with each side's rates (percent), once a run. */
  private async taxCodes(
    companyId: number,
    cache: RunCache,
  ): Promise<Map<string, QboTaxCode>> {
    if (cache.taxCodes) return cache.taxCodes;
    const out = new Map<string, QboTaxCode>();
    try {
      const [codes, rates] = await Promise.all([
        this.client.query<Record<string, unknown>>(
          companyId,
          'select * from TaxCode MAXRESULTS 1000',
        ),
        this.client.query<Record<string, unknown>>(
          companyId,
          'select * from TaxRate MAXRESULTS 1000',
        ),
      ]);
      const rateOf = new Map<string, number>();
      for (const r of (rates.TaxRate as Array<Record<string, unknown>>) ?? [])
        if (typeof r.Id === 'string')
          rateOf.set(r.Id, Number(r.RateValue ?? 0) || 0);
      const listOf = (list: unknown): number[] => {
        const details =
          ((list as { TaxRateDetail?: unknown[] } | undefined)
            ?.TaxRateDetail as Array<Record<string, unknown>>) ?? [];
        return details.flatMap((d) => {
          const id = (d.TaxRateRef as { value?: string } | undefined)?.value;
          const rate = id ? rateOf.get(id) : undefined;
          return rate ? [rate] : [];
        });
      };
      for (const c of (codes.TaxCode as Array<Record<string, unknown>>) ?? []) {
        if (typeof c.Id !== 'string' || typeof c.Name !== 'string') continue;
        out.set(c.Name, {
          id: c.Id,
          sales: listOf(c.SalesTaxRateList),
          purchase: listOf(c.PurchaseTaxRateList),
        });
      }
    } catch (err) {
      this.stopOn(err);
      this.logger.warn(
        `company #${companyId}: QuickBooks tax codes not read: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    cache.taxCodes = out;
    return out;
  }

  /**
   * step11 part 3: the answers of the book's columns linked to QuickBooks (a CLASS dropdown,
   * FIELD columns) for these rows and their splits. No linked column = nothing read.
   */
  private async linkedAnswers(
    bookId: number,
    rows: readonly Row[],
  ): Promise<LinkedAnswers> {
    const out = noLinkedAnswers();
    if (!rows.length) return out;
    const columns = await this.prisma.customColumn.findMany({
      where: { bookId, deletedAt: null, qboKind: { not: null } },
      select: { id: true, qboKind: true, qboRef: true },
    });
    if (!columns.length) return out;
    const byId = new Map(columns.map((c) => [c.id, c]));
    const ids = rows.flatMap((r) => [r.id, ...r.splits.map((s) => s.id)]);
    for (let i = 0; i < ids.length; i += 1000) {
      const answers = await this.prisma.customColumnAnswer.findMany({
        where: {
          customColumnId: { in: [...byId.keys()] },
          transactionId: { in: ids.slice(i, i + 1000) },
        },
        select: {
          customColumnId: true,
          transactionId: true,
          value: true,
          dropDown: { select: { label: true, deletedAt: true } },
        },
      });
      for (const a of answers) {
        const col = byId.get(a.customColumnId);
        if (!col) continue;
        const value = (
          a.dropDown && !a.dropDown.deletedAt
            ? a.dropDown.label
            : (a.value ?? '')
        ).trim();
        if (!value) continue;
        if (col.qboKind === 'CLASS') {
          out.classOf.set(a.transactionId, value);
        } else if (col.qboKind === 'LOCATION') {
          out.locationOf.set(a.transactionId, value);
        } else if (col.qboKind === 'CUSTOMER') {
          out.customerOf.set(a.transactionId, value);
        } else if (col.qboKind === 'TAXCODE') {
          out.taxCodeOf.set(a.transactionId, value);
        } else if (col.qboKind === 'FIELD' && col.qboRef) {
          const list = out.fieldsOf.get(a.transactionId) ?? [];
          list.push({ ref: col.qboRef, value });
          out.fieldsOf.set(a.transactionId, list);
        }
      }
    }
    for (const list of out.fieldsOf.values())
      list.sort((x, y) => x.ref.localeCompare(y.ref));
    return out;
  }

  private familyOf(
    row: Row,
    subNames: RunSubNames = { names: new Map(), own: new Set() },
    linked: LinkedAnswers = noLinkedAnswers(),
    tax: TaxContext = { ruleIds: new Set(), codes: null },
  ): QboFamily | null {
    // step11 part 8: a row brought in from QuickBooks has no Plaid account — its QuickBooks one.
    const bank = parseQboRefs(row.qboRefs).bank;
    const account = row.statement.plaidAccount
      ? {
          id: row.statement.plaidAccount.id,
          kind: row.statement.plaidAccount.kind,
        }
      : bank
        ? { id: 0, kind: bank.kind }
        : null;
    const date = row.postingDate ?? row.pendingDate;
    const amount = Number(row.amount);
    if (!account || !date || !row.externalId || !amount) return null;
    const label = (subNameId: number | null, name: string | null) =>
      (subNameId ? subNames.names.get(subNameId) : null) ??
      (name && name !== row.name ? name : null);
    // step11 part 6: a line's tax code — the split's own, else the transaction's — only when
    // QuickBooks has it with a rate on this side (or none at all: Exempt, Zero-rated).
    const moneyIn = amount > 0 && account.kind !== 'CREDIT_CARD';
    const codeOf = (id: number): string | null => {
      const code = linked.taxCodeOf.get(id) ?? linked.taxCodeOf.get(row.id);
      const found = code ? tax.codes?.get(code) : undefined;
      if (!code || !found) return null;
      const mine = moneyIn ? found.sales : found.purchase;
      const other = moneyIn ? found.purchase : found.sales;
      return mine.length || !other.length ? code : null;
    };
    const plain = row.splits.map((s) => ({ ...s, amount: Number(s.amount) }));
    const build = (
      splits: typeof plain,
      withTax: boolean,
    ): ReturnType<typeof familyLines> =>
      familyLines(
        {
          amount,
          category: row.offsetAccount,
          description: label(row.subNameId, null),
          className: linked.classOf.get(row.id) ?? null,
          customerName: linked.customerOf.get(row.id) ?? null,
          taxCode: withTax ? codeOf(row.id) : null,
        },
        splits.map((s) => ({
          amount: s.amount,
          category: s.offsetAccount,
          description: label(s.subNameId, s.name),
          className: linked.classOf.get(s.id) ?? null,
          customerName: linked.customerOf.get(s.id) ?? null,
          taxCode: withTax ? codeOf(s.id) : null,
        })),
      );
    const untaxed = build(plain, false);
    let lines = untaxed;
    if (tax.codes && linked.taxCodeOf.size) {
      const taxedLines = build(
        foldTaxSplits(plain, tax.ruleIds, (sourceId) => !!codeOf(sourceId)),
        true,
      );
      if (taxedLines.some((l) => l.taxCode)) lines = taxedLines;
    }
    // step11 part 5: a divided transaction is "<name>-mix"; else (step11 part 6) its sub-name
    // when that is its own payee, else its name.
    const subName =
      row.subNameId && subNames.own.has(row.subNameId)
        ? (subNames.names.get(row.subNameId) ?? null)
        : null;
    const name = qboPayeeOf(row.name, subName, lines);
    const mix = !!name && new Set(lines.map((l) => l.category)).size > 1;
    return {
      rowId: row.id,
      externalId: row.externalId,
      date: day(date),
      cents: Math.round(amount * 100),
      name,
      description: row.description,
      ...(row.memo?.trim() ? { memo: row.memo.trim() } : {}),
      kind: account.kind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK',
      plaidAccountId: account.id,
      lines,
      ...(lines !== untaxed ? { untaxedLines: untaxed } : {}),
      link:
        !name || mix
          ? null
          : subName && row.subNameId
            ? { subNameId: row.subNameId }
            : { name: row.name! },
      ...(linked.fieldsOf.get(row.id)?.length
        ? { fields: linked.fieldsOf.get(row.id) }
        : {}),
      ...(linked.locationOf.get(row.id)
        ? { location: linked.locationOf.get(row.id) }
        : {}),
    };
  }

  /** Creates or updates the row's QuickBooks transaction; a failure is kept on the row. */
  private async push(
    companyId: number,
    scope: BookScope,
    row: Row,
    family: QboFamily,
    hash: string,
    cache: RunCache,
  ): Promise<void> {
    const type = qboTypeOf(family);
    try {
      if (await this.takeExisting(companyId, scope, row, cache)) return;
      const { refs, stored } = await this.refsFor(
        companyId,
        scope,
        row,
        family,
        cache,
      );
      let id = row.qboId;
      if (id && row.qboType !== type) {
        await this.removeQuietly(companyId, row.qboType, id);
        id = null;
      }
      // step11 part 3: a file whose plan takes no custom fields on expenses, or with class
      // tracking off, refuses the write — it is sent again without them (and logged).
      const omit: QboBodyOmit = {};
      const hasClass = !!refs.classIds?.size;
      const hasLocation = !!refs.departmentId;
      const hasCustomer = !!refs.customerIds?.size;
      const hasTax = !!family.untaxedLines;
      let total: number | null = null;
      for (;;) {
        try {
          const done = await this.write(
            companyId,
            type,
            id,
            qboBody(family, refs, omit),
          );
          id = done.id;
          total = done.total;
          break;
        } catch (err) {
          this.stopOn(err);
          const message = err instanceof Error ? err.message : String(err);
          if (!omit.taxes && hasTax && /tax/i.test(message)) {
            // step11 part 6: tax codes refused — sent as before, the tax as its own lines.
            omit.taxes = true;
          } else if (
            !omit.fields &&
            family.fields?.length &&
            /custom ?field/i.test(message)
          ) {
            omit.fields = true;
          } else if (!omit.classes && hasClass && /class/i.test(message)) {
            omit.classes = true;
          } else if (
            !omit.locations &&
            hasLocation &&
            /department|location/i.test(message)
          ) {
            // step11 part 4: location tracking off in this file.
            omit.locations = true;
          } else if (
            !omit.customers &&
            hasCustomer &&
            /customer|project/i.test(message)
          ) {
            omit.customers = true;
          } else {
            throw err;
          }
          this.logger.warn(
            `row #${row.id}: QuickBooks refused part of it (${message}) — sending it without ${[
              omit.taxes && 'the tax codes',
              omit.fields && 'the custom fields',
              omit.classes && 'the class',
              omit.locations && 'the location',
              omit.customers && 'the customer',
            ]
              .filter(Boolean)
              .join(', ')}`,
          );
        }
      }
      // step11 part 6: QuickBooks worked the tax out — its total must still be the bank's.
      const bank = Math.abs(family.cents);
      const off =
        total !== null && Math.abs(Math.round(total * 100) - bank) > 1
          ? `QuickBooks total ${total.toFixed(2)} ≠ bank amount ${(bank / 100).toFixed(2)}`
          : null;
      if (off) this.logger.warn(`row #${row.id}: ${off}`);
      await this.prisma.bankTransaction.update({
        where: { id: row.id },
        data: {
          qboId: id,
          qboType: type,
          qboHash: hash,
          qboSyncedAt: new Date(),
          qboError: off,
          qboRefs: stored as unknown as Prisma.InputJsonValue,
        },
      });
      this.refused.delete(row.id);
    } catch (err) {
      this.stopOn(err);
      // Busy (429) or down (5xx) is not a refusal — the next run tries it again.
      if (
        !(err instanceof QboCallError) ||
        (err.status < 500 && err.status !== 429)
      )
        this.refused.set(row.id, { hash, at: Date.now() });
      await this.fail(row.id, err);
    }
  }

  /**
   * step12 (2026-12-23, request #48): a bank row not sent yet that QuickBooks already HAS in the
   * same account (typed there by hand; the book holds it as a row brought in from QuickBooks) is
   * never added a second time: that row takes the bank row's place, with QuickBooks' name and
   * category, and stays linked. Same amount, at most EXISTING_DAYS apart, each used once.
   */
  private async takeExisting(
    companyId: number,
    scope: BookScope,
    row: Row,
    cache: RunCache,
  ): Promise<boolean> {
    const account = row.statement.plaidAccount;
    const date = row.postingDate ?? row.pendingDate;
    if (row.qboId || !account || !row.externalId || !date) return false;
    const bankId = await this.bankAccountId(companyId, scope, row, cache);
    const span = EXISTING_DAYS * 86_400_000;
    const same = await this.prisma.bankTransaction.findMany({
      where: {
        bookId: scope.bookId,
        splitOfId: null,
        qboId: { not: null },
        amount: row.amount,
        postingDate: {
          gte: new Date(date.getTime() - span),
          lte: new Date(date.getTime() + span),
        },
        statement: { source: 'QUICKBOOKS', deletedAt: null },
      },
      select: { id: true, postingDate: true, qboId: true, qboRefs: true },
      orderBy: { id: 'asc' },
    });
    const apart = (r: { postingDate: Date | null }) =>
      Math.abs((r.postingDate?.getTime() ?? 0) - date.getTime());
    const [found] = same
      .filter((r) => parseQboRefs(r.qboRefs).bank?.id === bankId)
      .sort((a, b) => apart(a) - apart(b));
    if (!found) return false;
    await this.prisma.$transaction((tx) =>
      takeOverRow(
        tx,
        found.id,
        {
          externalId: row.externalId!,
          statementId: row.statementId,
          accountName: row.statement.accountName ?? account.accountName,
          position: row.position,
          postingDate: row.postingDate,
          pendingDate: row.pendingDate,
          description: row.description,
        },
        // Just as QuickBooks has it: the next run adopts it, nothing is written there.
        { dropId: row.id, data: { qboHash: QBO_PULLED_HASH } },
      ),
    );
    this.logger.log(
      `book #${scope.bookId}: bank row #${row.id} is already in QuickBooks (${found.qboId}) — linked, not added`,
    );
    return true;
  }

  /** Updates the QuickBooks transaction, or creates it (again); answers its id and total. */
  private async write(
    companyId: number,
    type: 'Purchase' | 'Deposit',
    id: string | null,
    body: Record<string, unknown>,
  ): Promise<{ id: string; total: number | null }> {
    const totalOf = (res: unknown): number | null => {
      const t = (res as Record<string, { TotalAmt?: unknown } | undefined>)?.[
        type
      ]?.TotalAmt;
      return typeof t === 'number' ? t : null;
    };
    if (id) {
      try {
        if (type === 'Deposit') {
          const live = await this.liveDeposit(companyId, id);
          if (live) {
            if (!depositUpdatesOn()) throw new Error(DEPOSIT_UPDATES_HELD);
            const problem = depositProblem(live);
            if (problem) throw new Error(problem);
            const next = depositUpdate(live, body);
            const res = await this.client.update(
              companyId,
              type,
              id,
              next.body,
              next.full,
            );
            return { id, total: totalOf(res) };
          }
          throw new QboCallError(400, 'Object not found');
        }
        const res = await this.client.update(companyId, type, id, body);
        return { id, total: totalOf(res) };
      } catch (err) {
        this.stopOn(err);
        if (!this.isNotFound(err)) throw err;
        // deleted in QuickBooks by hand — make it again
      }
    }
    const res = await this.client.create(companyId, type, body);
    const made = res[type]?.Id ?? null;
    if (!made)
      throw new Error(`QuickBooks did not return the new ${type}'s id`);
    return { id: made, total: totalOf(res) };
  }

  private async liveDeposit(
    companyId: number,
    id: string,
  ): Promise<LiveDeposit | null> {
    const res = await this.client.query<{ Deposit?: LiveDeposit[] }>(
      companyId,
      `select * from Deposit where Id = ${qboQuote(id)}`,
    );
    return res.Deposit?.[0] ?? null;
  }

  /**
   * step11 part 3: the QuickBooks Class of a name — by its full name ("Parent:Child"), else
   * made (a plain name only; a sub-class is never made). Null = no class on the line.
   */
  private async classId(
    companyId: number,
    name: string,
    cache: RunCache,
  ): Promise<string | null> {
    if (cache.classes.has(name)) return cache.classes.get(name) ?? null;
    let id: string | null = null;
    try {
      id = await this.findOne(
        companyId,
        'Class',
        `FullyQualifiedName = ${qboQuote(name)}`,
      );
      if (!id && !name.includes(':')) {
        id = await this.created(companyId, 'Class', {
          Name: name.slice(0, 100),
        });
      }
    } catch (err) {
      this.stopOn(err);
      this.logger.warn(
        `company #${companyId}: QuickBooks class "${name}" not found or made: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    cache.classes.set(name, id);
    return id;
  }

  /**
   * step11 part 4: the QuickBooks Department (location) of a name — found, else made (a plain
   * name only). The Customer of a line's customer / project — found by DisplayName (or its
   * full "Parent:Job" name), never made: a customer is more than a name. Null = none.
   */
  private async listId(
    companyId: number,
    entity: 'Department' | 'Customer',
    name: string,
    cache: Map<string, string | null>,
  ): Promise<string | null> {
    if (cache.has(name)) return cache.get(name) ?? null;
    let id: string | null = null;
    try {
      id =
        entity === 'Department'
          ? await this.findOne(
              companyId,
              'Department',
              `FullyQualifiedName = ${qboQuote(name)}`,
            )
          : ((await this.findOne(
              companyId,
              'Customer',
              `DisplayName = ${qboQuote(name)}`,
            )) ??
            (name.includes(':')
              ? await this.findOne(
                  companyId,
                  'Customer',
                  `FullyQualifiedName = ${qboQuote(name)}`,
                )
              : null));
      if (!id && entity === 'Department' && !name.includes(':')) {
        id = await this.created(companyId, 'Department', {
          Name: name.slice(0, 100),
        });
      }
      if (!id && entity === 'Customer')
        this.logger.warn(
          `company #${companyId}: QuickBooks has no customer "${name}" — lines sent without it`,
        );
    } catch (err) {
      this.stopOn(err);
      this.logger.warn(
        `company #${companyId}: QuickBooks ${entity === 'Department' ? 'location' : 'customer'} "${name}" not found or made: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    cache.set(name, id);
    return id;
  }

  /**
   * The QuickBooks ids of a family, and (step11 part 7) what to remember of them on the row:
   * a category / payee the row was pushed with before (still the same here — a merge re-keys
   * them) keeps its QuickBooks account / payee; anything new is found by its exact name.
   */
  private async refsFor(
    companyId: number,
    scope: BookScope,
    row: Row,
    family: QboFamily,
    cache: RunCache,
  ): Promise<{ refs: QboRefs; stored: QboRowRefs }> {
    const moneyOut = family.cents < 0;
    const before = parseQboRefs(row.qboRefs);
    const stored: QboRowRefs = { payee: null, accounts: {} };
    // step8 (2026-12-22): the account a row is in there stays with it (a row brought in from
    // QuickBooks has no other; a bank whose account was changed keeps its sent rows there).
    if (before.bank && (row.qboId || !row.statement.plaidAccount))
      stored.bank = before.bank;
    const accountIds = new Map<string, string>();
    let live: Set<string> | null = null;
    for (const line of [...family.lines, ...(family.untaxedLines ?? [])]) {
      const name = qboCategoryName(line.category, moneyOut);
      if (!name || line.category in stored.accounts) continue;
      let id: string | null = null;
      if (before.accounts[line.category]) {
        cache.qboAccounts ??= await this.qboAccounts(companyId);
        live ??= new Set(cache.qboAccounts.map((a) => a.id));
        id = reusableAccount(before, line.category, live);
      }
      id ??=
        accountIds.get(name) ??
        (await this.accountId(
          companyId,
          name,
          typeFor(line.category, cache.types),
          cache,
          moneyOut,
        ));
      stored.accounts[line.category] = id;
      if (!accountIds.has(name)) accountIds.set(name, id);
    }
    const classIds = new Map<string, string>();
    for (const line of family.lines) {
      if (!line.className || classIds.has(line.className)) continue;
      const id = await this.classId(companyId, line.className, cache);
      if (id) classIds.set(line.className, id);
    }
    const customerIds = new Map<string, string>();
    if (qboTypeOf(family) === 'Purchase') {
      for (const line of family.lines) {
        if (!line.customerName || customerIds.has(line.customerName)) continue;
        const id = await this.listId(
          companyId,
          'Customer',
          line.customerName,
          cache.customers,
        );
        if (id) customerIds.set(line.customerName, id);
      }
    }
    const departmentId = family.location
      ? await this.listId(
          companyId,
          'Department',
          family.location,
          cache.locations,
        )
      : null;
    // step11 part 6: the lines' tax codes with this side's rates (sales in, purchase out).
    const taxCodes = new Map<string, { id: string; rates: number[] }>();
    if (family.untaxedLines) {
      const codes = await this.taxCodes(companyId, cache);
      const deposit = qboTypeOf(family) === 'Deposit';
      for (const line of family.lines) {
        const code = line.taxCode ? codes.get(line.taxCode) : undefined;
        if (code)
          taxCodes.set(line.taxCode!, {
            id: code.id,
            rates: deposit ? code.sales : code.purchase,
          });
      }
    }
    const payeeKey = {
      name: row.name,
      subNameId: row.subNameId,
      mix:
        !!family.name && new Set(family.lines.map((l) => l.category)).size > 1,
    };
    const entity = family.name
      ? (reusablePayee(before, payeeKey) ??
        (await this.entityFor(
          companyId,
          scope,
          family.name,
          moneyOut,
          cache,
          family.link ?? null,
        )))
      : null;
    if (entity) stored.payee = { ...payeeKey, ...entity };
    return {
      refs: {
        departmentId,
        customerIds,
        taxCodes,
        bankAccountId: await this.bankAccountId(companyId, scope, row, cache),
        entity,
        accountIds,
        classIds,
      },
      stored,
    };
  }

  /** The QuickBooks account of a category — found by name, else created. */
  private async accountId(
    companyId: number,
    name: string,
    type: Parameters<typeof qboAccountType>[1],
    cache: RunCache,
    moneyOut: boolean,
  ): Promise<string> {
    const known = cache.accounts.get(name);
    if (known) return known;
    // step11 part 6: QuickBooks' own account first — also one spelled another way ("Office
    // Expense" = "Office expenses") or a sub-account by its full name; never a near-twin made.
    cache.qboAccounts ??= await this.qboAccounts(companyId);
    const picked = pickQboAccount(name, cache.qboAccounts, moneyOut);
    if (
      picked &&
      picked.name.trim().toLowerCase() !== name.trim().toLowerCase()
    )
      this.logger.log(
        `company #${companyId}: category "${name}" → QuickBooks account ${picked.id} "${picked.fqn}"`,
      );
    let id = picked?.id ?? null;
    // 2026-12-02: "X (deleted)" is how QuickBooks names an INACTIVE account on old transactions;
    // the sync brought it in as a category, and the push then made a new account of that name.
    if (!id && /\(deleted\)\s*$/i.test(name))
      throw new Error(
        `"${name}" is an inactive QuickBooks account — make it active there, or move these rows to another category`,
      );
    if (!id) {
      const created = qboAccountType(name, type);
      id = await this.created(companyId, 'Account', {
        Name: name,
        ...created,
      });
      cache.qboAccounts.push({
        id,
        name,
        fqn: name,
        type: created.AccountType,
      });
    }
    cache.accounts.set(name, id);
    return id;
  }

  /** step11 part 6: QuickBooks' live accounts (paged, at most 5 000). */
  private async qboAccounts(companyId: number): Promise<QboAccountRow[]> {
    const out: QboAccountRow[] = [];
    for (let page = 0; page < 5; page++) {
      const res = await this.client.query<Record<string, unknown>>(
        companyId,
        `select * from Account STARTPOSITION ${page * MATCH_PAGE + 1} MAXRESULTS ${MATCH_PAGE}`,
      );
      const list = (res.Account as Array<Record<string, unknown>>) ?? [];
      for (const a of list) {
        if (typeof a.Id !== 'string' || a.Active === false) continue;
        const name = typeof a.Name === 'string' ? a.Name : '';
        out.push({
          id: a.Id,
          name,
          fqn:
            typeof a.FullyQualifiedName === 'string'
              ? a.FullyQualifiedName
              : name,
          type: typeof a.AccountType === 'string' ? a.AccountType : '',
        });
      }
      if (list.length < MATCH_PAGE) break;
    }
    return out;
  }

  /**
   * The bank / credit card account the Plaid account posts to (remembered on it). step11
   * part 3: first the one QuickBooks already has — candidates by name, proven by the
   * transactions both sides hold (`matchBankAccount`); else found by our name; else made.
   */
  private async bankAccountId(
    companyId: number,
    scope: BookScope,
    row: Row,
    cache: RunCache,
  ): Promise<string> {
    const account = row.statement.plaidAccount;
    const bank = parseQboRefs(row.qboRefs).bank;
    // Request #46 (2026-12-22): already in QuickBooks = it stays in the account it is in.
    if (account && row.qboId && bank) return bank.id;
    if (!account) {
      if (!bank) throw new Error('No QuickBooks bank account for this row');
      return bank.id;
    }
    if (account.qboAccountId) return account.qboAccountId;
    const name = qboText(account.accountName) || `Bank account ${account.id}`;
    const id =
      (await this.matchBankAccount(companyId, scope, account.id, cache)) ??
      (await this.findOne(companyId, 'Account', `Name = ${qboQuote(name)}`)) ??
      (await this.created(companyId, 'Account', {
        Name: name,
        AccountType: account.kind === 'CREDIT_CARD' ? 'Credit Card' : 'Bank',
      }));
    await this.prisma.plaidAccount.update({
      where: { id: account.id },
      data: { qboAccountId: id },
    });
    row.statement.plaidAccount!.qboAccountId = id;
    return id;
  }

  /**
   * step11 part 3: the QuickBooks account this Plaid account already is, or null. Never
   * throws (a failed look = null, the old exact-name / create path then runs).
   */
  private async matchBankAccount(
    companyId: number,
    scope: BookScope,
    plaidAccountId: number,
    cache: RunCache,
  ): Promise<string | null> {
    try {
      const plaid = await this.prisma.plaidAccount.findUnique({
        where: { id: plaidAccountId },
        select: {
          accountName: true,
          mask: true,
          kind: true,
          item: { select: { institutionName: true } },
        },
      });
      if (!plaid) return null;
      cache.bankAccounts ??= await this.qboBankAccounts(companyId);
      // An account another of the book's Plaid accounts already posts to is not a candidate.
      const taken = new Set(
        (
          await this.prisma.plaidAccount.findMany({
            where: {
              qboAccountId: { not: null },
              // 2026-12-22: a disconnected bank no longer holds its account — connected
              // again, it must find it (it made a duplicate).
              shared: true,
              item: { bookId: scope.bookId, deletedAt: null },
              id: { not: plaidAccountId },
            },
            select: { qboAccountId: true },
          })
        ).map((a) => a.qboAccountId!),
      );
      const ours = {
        accountName: plaid.accountName,
        mask: plaid.mask,
        institution: plaid.item.institutionName,
        kind: plaid.kind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK',
      } as const;
      const candidates = candidatesFor(
        ours,
        cache.bankAccounts.filter((a) => !taken.has(a.id)),
      );
      if (!candidates.length) return null;
      const since = new Date(Date.now() - MATCH_DAYS * 86_400_000);
      const ourRows: DatedCents[] = (
        await this.prisma.bankTransaction.findMany({
          where: {
            splitOfId: null,
            statement: { plaidAccountId, deletedAt: null },
            OR: [
              { postingDate: { gte: since } },
              { pendingDate: { gte: since } },
            ],
          },
          select: { amount: true, postingDate: true, pendingDate: true },
        })
      ).flatMap((r) => {
        const d = r.postingDate ?? r.pendingDate;
        return d
          ? [{ date: day(d), cents: Math.round(Number(r.amount) * 100) }]
          : [];
      });
      cache.recent ??= await this.recentQboTxns(companyId, day(since));
      for (const { account, score } of candidates) {
        const theirs = cache.recent.get(account.id) ?? [];
        const v = verifyMatch(ourRows, theirs);
        if (acceptMatch(score, v, theirs.length)) {
          this.logger.log(
            `company #${companyId}: Plaid account #${plaidAccountId} (${plaid.accountName}) is QuickBooks account ${account.id} "${account.name}" (name score ${score}, ${v.matched} of ${v.compared} transactions found)`,
          );
          return account.id;
        }
      }
      this.logger.log(
        `company #${companyId}: no QuickBooks account matched ${plaid.accountName} (checked ${candidates.map((c) => `"${c.account.name}"`).join(', ')})`,
      );
      return null;
    } catch (err) {
      this.stopOn(err);
      this.logger.warn(
        `company #${companyId}: QuickBooks account match failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * Request #46 (2026-12-22): QuickBooks' live Bank / Credit Card accounts, for staff to pick
   * the one a connected bank posts to. Throws when QuickBooks cannot be read.
   */
  bankAccountChoices(companyId: number): Promise<QboBankAccount[]> {
    return this.qboBankAccounts(companyId);
  }

  /** Request #46: a new Bank / Credit Card account in QuickBooks (the push on or off). */
  async createBankAccount(
    companyId: number,
    name: string,
    type: 'Bank' | 'Credit Card',
  ): Promise<string> {
    const res = await this.client.createBankAccount(companyId, name, type);
    const id = res.Account?.Id;
    if (!id) throw new Error("QuickBooks did not return the new account's id");
    this.logger.log(
      `company #${companyId}: created QuickBooks ${type} account ${id} "${name}" (picked by staff)`,
    );
    return id;
  }

  /**
   * Request #46: the QuickBooks account a connected bank account posts to from now on (null =
   * found or made at the next send). User's decision: what was already sent stays where it is —
   * those rows are marked with the old account, so a later edit does not move them either.
   * step12 (2026-12-23, request #48): unless staff ask to MOVE them (`moveSent`): then every sent
   * row that is in another account is sent again, and QuickBooks moves the same transaction.
   * `earlier` = the disconnected connections of the same card, whose rows it takes over.
   */
  async setBankAccount(
    account: { id: number; kind: string; qboAccountId: string | null },
    qboAccountId: string | null,
    options: {
      moveSent?: boolean;
      earlier?: ReadonlyArray<{ id: number; qboAccountId: string | null }>;
    } = {},
  ): Promise<void> {
    const kind = account.kind === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BANK';
    const all = [account, ...(options.earlier ?? [])];
    if (options.moveSent && qboAccountId) {
      await this.prisma.$transaction(async (tx) => {
        for (const a of all) {
          await tx.$executeRaw`
            UPDATE BankTransaction t
            JOIN BankStatement s ON s.id = t.statementId
            SET t.qboRefs = JSON_REMOVE(t.qboRefs, '$.bank'), t.qboHash = NULL
            WHERE s.plaidAccountId = ${a.id}
              AND s.deletedAt IS NULL
              AND t.qboId IS NOT NULL
              AND COALESCE(
                JSON_UNQUOTE(JSON_EXTRACT(t.qboRefs, '$.bank.id')),
                ${a.qboAccountId ?? ''}) <> ${qboAccountId}`;
          await tx.plaidAccount.update({
            where: { id: a.id },
            data: { qboAccountId },
          });
        }
      });
      return;
    }
    if (account.qboAccountId === qboAccountId) return;
    await this.prisma.$transaction(async (tx) => {
      for (const a of all) {
        if (!a.qboAccountId || a.qboAccountId === qboAccountId) continue;
        await tx.$executeRaw`
          UPDATE BankTransaction t
          JOIN BankStatement s ON s.id = t.statementId
          SET t.qboRefs = JSON_SET(
            IF(JSON_TYPE(t.qboRefs) = 'OBJECT', t.qboRefs,
               JSON_OBJECT('payee', NULL, 'accounts', JSON_OBJECT())),
            '$.bank', JSON_OBJECT('id', ${a.qboAccountId}, 'kind', ${kind}))
          WHERE s.plaidAccountId = ${a.id}
            AND t.qboId IS NOT NULL
            AND (t.qboRefs IS NULL OR JSON_EXTRACT(t.qboRefs, '$.bank') IS NULL)`;
      }
      await tx.plaidAccount.update({
        where: { id: account.id },
        data: { qboAccountId },
      });
    });
  }

  /**
   * step12 (request #48): how many rows of these connections are in which QuickBooks account
   * (its id → how many) — what "move the ones already sent" would move.
   */
  async sentByBankAccount(
    accountIds: readonly number[],
  ): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const id of accountIds) {
      const rows = await this.prisma.$queryRaw<
        Array<{ bank: string | null; n: bigint }>
      >`SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(t.qboRefs, '$.bank.id')), a.qboAccountId) AS bank,
          COUNT(*) AS n
        FROM BankTransaction t
        JOIN BankStatement s ON s.id = t.statementId
        JOIN PlaidAccount a ON a.id = s.plaidAccountId
        WHERE a.id = ${id} AND s.deletedAt IS NULL
          AND t.splitOfId IS NULL AND t.qboId IS NOT NULL
        GROUP BY bank`;
      for (const r of rows)
        if (r.bank) out[r.bank] = (out[r.bank] ?? 0) + Number(r.n);
    }
    return out;
  }

  /**
   * step12 (2026-12-23, request #49): a QuickBooks payee that several of our category sub-names
   * share ("BP Pharmacy" for Office expenses AND Owners Loan Card) is separated: each sub-name
   * gets a payee of its own there, by its own name (found, else made, of the same type).
   * `history` — staff choose each time: ALL = the transactions already there move to them (the
   * name only); NEW = they keep the old payee, only later ones go to the new. A "-mix"
   * transaction is left as it is.
   */
  async separatePayee(
    scope: BookScope,
    payee: QboPayee,
    subs: ReadonlyArray<{ id: number; name: string }>,
    history: 'ALL' | 'NEW',
  ): Promise<{ names: string[]; moved: number; locked: number }> {
    const companyId = scope.companyId!;
    // Every payee first: one QuickBooks refuses = nothing of ours has changed.
    const made: Array<{
      sub: { id: number; name: string };
      entity: { id: string; type: EntityType };
    }> = [];
    for (const sub of subs) {
      const name = qboText(sub.name);
      if (!name || relinkKey(name) === relinkKey(payee.name)) continue;
      const entity = (await this.findEntity(companyId, name)) ?? {
        id: await this.created(companyId, payee.type, { DisplayName: name }),
        type: payee.type,
      };
      made.push({ sub, entity });
    }
    let moved = 0;
    let locked = 0;
    for (const { sub, entity } of made) {
      const rows = await this.prisma.bankTransaction.findMany({
        where: {
          bookId: scope.bookId,
          subNameId: sub.id,
          splitOfId: null,
          qboId: { not: null },
        },
        select: { id: true, name: true, subNameId: true, qboRefs: true },
      });
      for (const row of rows) {
        const refs = parseQboRefs(row.qboRefs);
        if (refs.payee?.mix) continue;
        if (refs.payee && refs.payee.id !== payee.id) continue;
        if (history === 'NEW') {
          // It stays: the payee is kept under the name / sub-name the row has now.
          const next = refs.payee
            ? rekeyPayee(refs, row)
            : {
                ...refs,
                payee: {
                  name: row.name,
                  subNameId: row.subNameId,
                  mix: false,
                  id: payee.id,
                  type: payee.type,
                },
              };
          if (next)
            await this.prisma.bankTransaction.update({
              where: { id: row.id },
              data: { qboRefs: next as unknown as Prisma.InputJsonValue },
            });
          continue;
        }
        if (refs.locked) {
          locked++;
          continue;
        }
        await this.prisma.bankTransaction.update({
          where: { id: row.id },
          data: {
            qboRefs: {
              ...refs,
              payee: null,
            } as unknown as Prisma.InputJsonValue,
            qboHash: null,
          },
        });
        this.refused.delete(row.id);
        moved++;
      }
      await this.saveLink(scope, { subNameId: sub.id }, entity, sub.name);
    }
    this.forgetPayees(companyId);
    this.logger.log(
      `book #${scope.bookId}: QuickBooks "${payee.name}" separated into ${made.map((m) => `"${m.sub.name}"`).join(', ')} (${history}: ${moved} to move, ${locked} locked)`,
    );
    this.syncSoon(scope.bookId);
    return { names: made.map((m) => m.sub.name), moved, locked };
  }

  /** QuickBooks' live Bank and Credit Card accounts. */
  private async qboBankAccounts(companyId: number): Promise<QboBankAccount[]> {
    const out: QboBankAccount[] = [];
    for (const type of ['Bank', 'Credit Card']) {
      const res = await this.client.query<Record<string, unknown>>(
        companyId,
        `select * from Account where AccountType = ${qboQuote(type)} MAXRESULTS ${MATCH_PAGE}`,
      );
      for (const a of (res.Account as Array<Record<string, unknown>>) ?? []) {
        if (typeof a.Id !== 'string' || a.Active === false) continue;
        out.push({
          id: a.Id,
          name: typeof a.Name === 'string' ? a.Name : '',
          acctNum: typeof a.AcctNum === 'string' ? a.AcctNum : null,
          type,
        });
      }
    }
    return out;
  }

  /**
   * QuickBooks' Purchases and Deposits since a day, by the bank account they are in (a
   * Purchase in its `AccountRef`, a Deposit in its `DepositToAccountRef`); + = money in.
   * QuickBooks cannot filter on those refs, so the whole period is paged (≤ 10 pages each).
   */
  private async recentQboTxns(
    companyId: number,
    since: string,
  ): Promise<Map<string, DatedCents[]>> {
    const out = new Map<string, DatedCents[]>();
    const add = (account: unknown, date: unknown, cents: number) => {
      const id = (account as { value?: string } | undefined)?.value;
      if (!id || typeof date !== 'string' || !cents) return;
      const list = out.get(id) ?? [];
      list.push({ date: date.slice(0, 10), cents });
      out.set(id, list);
    };
    for (const type of ['Purchase', 'Deposit'] as const) {
      for (let page = 0; page < 10; page++) {
        const res = await this.client.query<Record<string, unknown>>(
          companyId,
          `select * from ${type} where TxnDate >= ${qboQuote(since)} STARTPOSITION ${page * MATCH_PAGE + 1} MAXRESULTS ${MATCH_PAGE}`,
        );
        const list = (res[type] as Array<Record<string, unknown>>) ?? [];
        for (const t of list) {
          const total = Math.round(Math.abs(Number(t.TotalAmt ?? 0)) * 100);
          if (type === 'Purchase') {
            add(t.AccountRef, t.TxnDate, t.Credit === true ? total : -total);
          } else {
            add(t.DepositToAccountRef, t.TxnDate, total);
          }
        }
        if (list.length < MATCH_PAGE) break;
      }
    }
    return out;
  }

  /**
   * The payee. step11 part 5: the vendor / customer / employee the name or sub-name is linked
   * to (`qboId`, renamed there when our name changed), else one with that DisplayName, else a
   * new one carrying its profile. The link is saved on the name / sub-name.
   */
  private async entityFor(
    companyId: number,
    scope: BookScope,
    name: string,
    moneyOut: boolean,
    cache: RunCache,
    link: QboPayeeLink | null = null,
  ): Promise<{ id: string; type: EntityType }> {
    const known = cache.entities.get(name);
    if (known) return known;
    const ours = link ? await this.linkOf(scope, link) : null;
    let entity: { id: string; type: EntityType } | null = null;
    if (ours?.qboId && isEntityType(ours.qboType)) {
      const found = await this.entityById(companyId, ours.qboType, ours.qboId);
      if (found) {
        entity = { id: ours.qboId, type: ours.qboType };
        // step11 part 8: renamed there only once OUR name changed since it was linked — a
        // name linked under another label (a sub-name of a QuickBooks payee) keeps theirs.
        if (
          found.DisplayName !== name &&
          (ours.linkedAs === null || ours.linkedAs !== name)
        ) {
          if (
            await this.renameEntity(companyId, entity, found.DisplayName, name)
          )
            if (link) await this.saveLink(scope, link, entity, name);
        }
      }
    }
    entity ??= await this.findEntity(companyId, name);
    if (!entity) {
      // step11 part 6: its group decides what it is made as (a Supplier = a Vendor).
      const type: EntityType = qboEntityTypeFor(ours?.group, moneyOut);
      entity = {
        id: await this.created(companyId, type, {
          DisplayName: name,
          ...filled(qboProfileBody(type, ours?.fields ?? [])),
        }),
        type,
      };
    } else if (ours && ours.qboId !== entity.id && ours.fields.length) {
      // Linked for the first time to one QuickBooks already had: our profile goes there.
      await this.sendProfile(companyId, entity, ours, null).catch((err) =>
        this.logger.warn(
          `company #${companyId}: profile of "${name}" not sent: ${String(err)}`,
        ),
      );
    }
    if (link && (ours?.qboId !== entity.id || ours?.qboType !== entity.type)) {
      await this.saveLink(scope, link, entity, name);
    }
    cache.entities.set(name, entity);
    return entity;
  }

  // ── step11 part 5 (2026-11-29): a name's QuickBooks link and profile ──────

  /** The name / sub-name behind a payee, with its link and profile; null = none. */
  private async linkOf(
    scope: BookScope,
    link: QboPayeeLink,
  ): Promise<LinkedName | null> {
    if ('subNameId' in link) {
      const sub = await this.prisma.subName.findFirst({
        where: { id: link.subNameId, bookId: scope.bookId },
        select: {
          name: true,
          qboId: true,
          qboType: true,
          qboLinkedAs: true,
          fields: true,
          group: true,
          nameId: true,
        },
      });
      if (!sub) return null;
      const parent = sub.group
        ? null
        : await this.prisma.ledgerName.findFirst({
            where: { id: sub.nameId },
            select: { group: true },
          });
      return {
        name: sub.name,
        qboId: sub.qboId,
        qboType: sub.qboType,
        linkedAs: sub.qboLinkedAs,
        fields: parseNameFields(sub.fields),
        group: sub.group ?? parent?.group ?? null,
      };
    }
    const row = await this.prisma.ledgerName.findFirst({
      where: { ...scopeWhere(scope), name: link.name },
      select: {
        qboId: true,
        qboType: true,
        qboLinkedAs: true,
        fields: true,
        group: true,
      },
    });
    return {
      name: link.name,
      qboId: row?.qboId ?? null,
      qboType: row?.qboType ?? null,
      linkedAs: row?.qboLinkedAs ?? null,
      fields: parseNameFields(row?.fields),
      group: row?.group ?? null,
    };
  }

  private async saveLink(
    scope: BookScope,
    link: QboPayeeLink,
    entity: { id: string; type: EntityType },
    linkedAs: string,
  ): Promise<void> {
    // step11 part 6: the group is QuickBooks' from now on (a Vendor = a Supplier).
    const group = await groupForQboType(this.prisma, scope, entity.type);
    const data = {
      qboId: entity.id,
      qboType: entity.type,
      qboLinkedAs: linkedAs,
      ...(group ? { group } : {}),
    };
    if ('subNameId' in link) {
      await this.prisma.subName.updateMany({
        where: { id: link.subNameId, bookId: scope.bookId },
        data,
      });
      return;
    }
    await this.prisma.ledgerName.update({
      where: { id: await ledgerNameId(this.prisma, scope, link.name) },
      data,
    });
  }

  /** A live payee by its id (null = gone or inactive). */
  private async entityById(
    companyId: number,
    type: EntityType,
    id: string,
  ): Promise<Record<string, unknown> | null> {
    const res = await this.client.query<Record<string, unknown>>(
      companyId,
      `select * from ${type} where Id = ${qboQuote(id)}`,
    );
    const found = (
      res[type] as Array<Record<string, unknown>> | undefined
    )?.[0];
    return found && found.Active !== false ? found : null;
  }

  /**
   * Renames a linked payee; a name QuickBooks already has elsewhere is logged, not forced.
   * 2026-12-02: never to its own name plus a suffix ("Fidelity" → "Fidelity-mix - …") — that is
   * our own sub-name / "-mix" naming leaking onto the customer's real vendor (`mayRenamePayee`).
   * Answers whether it was renamed.
   */
  private async renameEntity(
    companyId: number,
    entity: { id: string; type: EntityType },
    from: unknown,
    name: string,
  ): Promise<boolean> {
    if (typeof from === 'string' && !mayRenamePayee(from, name)) return false;
    try {
      await this.client.update(companyId, entity.type, entity.id, {
        DisplayName: name,
      });
      this.logger.log(
        `company #${companyId}: renamed QuickBooks ${entity.type} ${entity.id} to "${name}"`,
      );
      return true;
    } catch (err) {
      this.stopOn(err);
      this.logger.warn(
        `company #${companyId}: QuickBooks ${entity.type} ${entity.id} not renamed to "${name}": ${String(err)}`,
      );
      return false;
    }
  }

  /** Sends a profile when QuickBooks shows something else (and the name, when given). */
  private async sendProfile(
    companyId: number,
    entity: { id: string; type: EntityType },
    ours: LinkedName,
    current: Record<string, unknown> | null,
  ): Promise<boolean> {
    const found =
      current ?? (await this.entityById(companyId, entity.type, entity.id));
    if (!found) return false;
    const body = qboProfileBody(entity.type, ours.fields);
    if (qboProfileSame(found, body)) return false;
    await this.client.update(companyId, entity.type, entity.id, body);
    this.logger.log(
      `company #${companyId}: profile of "${ours.name}" sent to QuickBooks ${entity.type} ${entity.id}`,
    );
    return true;
  }

  /**
   * step11 part 5: a name's / sub-name's profile (and a sub-name's new name) changed here →
   * the QuickBooks payee it is linked to (else the one with its name) gets it. One it has
   * not been pushed as yet gets it when the push makes it. Background; never throws; only
   * while the push is on.
   */
  pushProfileSoon(scope: BookScope, link: QboPayeeLink): void {
    if (!scope.companyId) return;
    const companyId = scope.companyId;
    void this.pushProfile(companyId, scope, link).catch((err) =>
      this.logger.warn(
        `book #${scope.bookId}: QuickBooks profile not sent: ${String(err)}`,
      ),
    );
  }

  private async pushProfile(
    companyId: number,
    scope: BookScope,
    link: QboPayeeLink,
  ): Promise<void> {
    if ((await qboPushState(this.prisma, companyId)) !== 'ON') return;
    const ours = await this.linkOf(scope, link);
    if (!ours) return;
    const name = qboText(ours.name);
    let entity =
      ours.qboId && isEntityType(ours.qboType)
        ? { id: ours.qboId, type: ours.qboType }
        : null;
    let current = entity
      ? await this.entityById(companyId, entity.type, entity.id)
      : null;
    if (!current) {
      entity = await this.findEntity(companyId, name);
      if (!entity) return;
      current = await this.entityById(companyId, entity.type, entity.id);
      if (!current) return;
      await this.saveLink(scope, link, entity, name);
    } else if (
      'subNameId' in link &&
      current.DisplayName !== name &&
      (ours.linkedAs === null || ours.linkedAs !== name)
    ) {
      // step11 part 8: only a sub-name renamed here since it was linked renames its payee.
      if (
        await this.renameEntity(companyId, entity!, current.DisplayName, name)
      )
        await this.saveLink(scope, link, entity!, name);
    }
    await this.sendProfile(companyId, entity!, ours, current);
  }

  private async findOne(
    companyId: number,
    entity: 'Account' | 'Class' | 'Department' | EntityType,
    where: string,
  ): Promise<string | null> {
    const res = await this.client.query<Record<string, unknown>>(
      companyId,
      `select * from ${entity} where ${where} MAXRESULTS 1`,
    );
    const list = res[entity] as Array<{ Id?: string }> | undefined;
    return list?.[0]?.Id ?? null;
  }

  private async created(
    companyId: number,
    entity: 'Account' | 'Class' | 'Department' | EntityType,
    body: Record<string, unknown>,
  ): Promise<string> {
    const res = await this.client.create(companyId, entity, body);
    const id = res[entity]?.Id;
    if (!id)
      throw new Error(`QuickBooks did not return the new ${entity}'s id`);
    this.logger.log(
      `company #${companyId}: created QuickBooks ${entity} ${id} (${JSON.stringify(body)})`,
    );
    return id;
  }

  private async removeQuietly(
    companyId: number,
    type: string | null,
    id: string,
  ): Promise<void> {
    try {
      await this.client.remove(
        companyId,
        type === 'Deposit' ? 'Deposit' : 'Purchase',
        id,
      );
    } catch (err) {
      this.stopOn(err);
      if (!this.isNotFound(err)) throw err;
    }
  }

  private async fail(rowId: number, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    this.logger.warn(`row #${rowId}: QuickBooks push failed: ${message}`);
    await this.prisma.bankTransaction
      .update({
        where: { id: rowId },
        data: { qboError: message.slice(0, 2000) },
      })
      .catch(() => undefined);
  }

  /** QuickBooks is off for the company, not connected or needs a reconnect: stop the run. */
  private stopOn(err: unknown): void {
    if (
      err instanceof QboCallError &&
      (err.status === 409 || err.status === 401 || err.status === 0)
    ) {
      this.logger.warn(`QuickBooks push stopped: ${err.message}`);
      throw new StopRun(err.message);
    }
    if (
      err instanceof QboCallError &&
      err.status === 404 &&
      /not connected/i.test(err.message)
    ) {
      throw new StopRun(err.message);
    }
  }

  /** The QuickBooks transaction is gone already (deleted there by hand). */
  private isNotFound(err: unknown): boolean {
    return (
      err instanceof QboCallError &&
      /object not found|610|has been deleted|not found/i.test(err.message)
    );
  }
}
