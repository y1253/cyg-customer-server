import { withAiUsage } from '../ai/ai-usage.context';
import { changeFeed } from '../assistant/change-feed';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  AttachmentStatus,
  Prisma,
  StatementStatus,
  type BankStatement,
} from '@prisma/client';
import { RulesService } from '../assistant/rules.service';
import { SubscriptionService } from '../billing/subscription.service';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { canonicalAccountName } from './account-identity.util';
import { buildLedgerRows, parseIsoDate, type LedgerRow } from './ledger.util';
import {
  findDuplicateRows,
  matchWindow,
  storedDuplicates,
  type NewRowKey,
  type StoredDuplicate,
} from './duplicate-rows.util';
import { FEED_SOURCES } from './statement-source';
import { NameMemoryService } from './name-memory.service';
import { describeCheck } from './reconcile.util';
import { loadChainHint, queueChainRereads } from './statement-continuity';
import { needsReviewText } from './statement-problem.util';
import {
  StatementExtractor,
  UnreadableStatementError,
} from './statement-extractor';
import { ERROR_DETAIL_MAX, failureReason } from './statement-errors';
import { relinkPlan, type LinkedRow } from './reread-relink.util';
import { StatementImagesService } from './statement-images.service';
import { sweepStaleStaging } from './statement-uploads';
import { SplitRulesService } from './split-rules.service';
import { TaxService } from './tax.service';
import { claimableAt, MAX_ATTEMPTS } from './queue-retry';
import { scopeOf, scopeWhere, type BookScope } from './scope';
import { StatementErrorsService } from './statement-errors.service';
import { chronological } from './statement-order.util';

export { claimableAt, MAX_ATTEMPTS };

const CONCURRENCY = 2;
const BATCH = 6;
/** A row stuck in PROCESSING this long (a restart mid-read) is picked up again. */
const STALE_PROCESSING_MS = 15 * 60_000;

/**
 * Turns uploaded statements into ledger rows.
 *
 * The PENDING rows ARE the queue — the internal app's `CallSummaryService` pattern — so an
 * upload survives a restart. `processSoon` starts work immediately after an upload; the
 * cron is the backstop and the retry path. Each statement is CLAIMED with a conditional
 * update before any OpenAI call, so two ticks (or a tick racing `processSoon`) can never
 * pay to read the same statement twice.
 */
@Injectable()
export class StatementProcessorService {
  private readonly logger = new Logger(StatementProcessorService.name);
  private sweeping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorageService,
    private readonly extractor: StatementExtractor,
    private readonly tax: TaxService,
    private readonly names: NameMemoryService,
    private readonly images: StatementImagesService,
    /** step11: the book's learned rules, read before the statement is. Optional for specs. */
    @Optional() private readonly rules?: RulesService,
    /** step9: the book's saved statement errors follow every read. Optional for specs. */
    @Optional() private readonly errors?: StatementErrorsService,
    /** step9 part 4: the names' split rules split the new rows. Optional for specs. */
    @Optional() private readonly splitRules?: SplitRulesService,
    /** 2026-11-25: the monthly / trial transaction limit. Optional for specs. */
    @Optional() private readonly subscriptions?: SubscriptionService,
  ) {}

  /** Kick the queue now, without waiting. Never throws. */
  processSoon(): void {
    void this.sweep().catch(() => undefined);
  }

  /**
   * step2 (2026-11-11): re-read on the strong model both sides of every balance that does
   * not carry over in these accounts (`queueChainRereads`) — after a statement is read,
   * moved or deleted. Never throws.
   */
  async recheckChains(
    scope: BookScope,
    accountNames: Array<string | null> | null,
  ): Promise<void> {
    const queued = await queueChainRereads(this.prisma, scope, accountNames);
    if (!queued) return;
    this.logger.log(
      `book ${scope.bookId}: ${queued} statement(s) queued for a strong re-read — their balances do not carry over`,
    );
    changeFeed.bump(scope.customerId);
    this.processSoon();
  }

  /** 2026-12-30: the names' split rules on rows added outside a read (a kept duplicate). Never throws. */
  async applySplitRules(scope: BookScope, ids: number[]): Promise<void> {
    if (!ids.length || !this.splitRules) return;
    await this.splitRules.applyToNew(scope, ids).catch(() => undefined);
  }

  /** Staged uploads are deleted by the upload itself; this catches an aborted request or a restart. */
  @Cron(CronExpression.EVERY_HOUR)
  async cleanStaging(): Promise<void> {
    const removed = await sweepStaleStaging(6 * 60 * 60_000);
    if (removed) this.logger.log(`removed ${removed} stale staged upload(s)`);
  }

  @Cron(CronExpression.EVERY_30_SECONDS)
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      await this.runSweep();
    } catch (err) {
      this.logger.error(
        `sweep failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.sweeping = false;
    }
  }

  private async runSweep(): Promise<void> {
    const now = Date.now();
    const candidates = await this.prisma.bankStatement.findMany({
      where: {
        deletedAt: null,
        OR: [
          { status: StatementStatus.PENDING },
          {
            status: StatementStatus.PROCESSING,
            updatedAt: { lt: new Date(now - STALE_PROCESSING_MS) },
          },
        ],
      },
      orderBy: { updatedAt: 'asc' },
      take: BATCH * 4,
    });
    const due = candidates
      .filter(
        (s) =>
          s.status === StatementStatus.PROCESSING ||
          claimableAt(s.updatedAt, s.attempts) <= now,
      )
      .slice(0, BATCH);
    if (!due.length) return;

    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < due.length) {
        const row = due[next++];
        await withAiUsage({ ...scopeOf(row), feature: 'STATEMENT' }, () =>
          this.processOne(row),
        );
        // step12h: an open page of this customer refreshes by itself.
        changeFeed.bump(row.customerId);
        // step9: its (and its neighbours') saved errors follow the new reading.
        this.errors?.refreshSoon(scopeOf(row));
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, due.length) }, worker),
    );
    // More may be waiting (a bulk upload); keep going without waiting for the next tick.
    if (due.length === BATCH) setTimeout(() => this.processSoon(), 0);
  }

  private async processOne(row: BankStatement): Promise<void> {
    // 2026-11-25: a statement never read before waits while the customer has no
    // transactions left this month (or in the free trial). A re-read never waits.
    if (await this.overLimit(row)) return;
    // Claim: only one runner moves a row out of its current state.
    const claimed = await this.prisma.bankStatement.updateMany({
      where: {
        id: row.id,
        status: row.status,
        updatedAt: row.updatedAt,
        deletedAt: null,
      },
      data: {
        status: StatementStatus.PROCESSING,
        error: null,
        errorDetail: null,
      },
    });
    if (claimed.count === 0) return;

    const started = Date.now();
    // The statement's OWN book: a company's statement is read against that company's
    // accounts, rules and categories, never the customer's general ones.
    const scope = scopeOf(row);
    try {
      const pdf = await this.storage.getBuffer(row.storageKey);
      // One run does every re-read (at most MAX_REREADS); each round refreshes updatedAt
      // so a long run is not mistaken for a crashed one and claimed again.
      const learned =
        (await this.rules?.promptBlock(scope, undefined, 'STATEMENT_READER')) ??
        '';
      const rules = withCustomerNote(learned, row.customerNote);
      // step2: queued because its balances do not carry over to / from a neighbour — this
      // run reads it on the strong model, told where the neighbours end and start.
      const strong =
        row.chainRereadAt !== null &&
        (row.processedAt === null || row.processedAt < row.chainRereadAt);
      const hint = strong ? await loadChainHint(this.prisma, scope, row) : null;
      const extracted = await this.extractor.extract(pdf, row.filename, {
        rules,
        strong,
        hint,
        onRound: async () => {
          await this.prisma.bankStatement.updateMany({
            where: { id: row.id, status: StatementStatus.PROCESSING },
            data: { updatedAt: new Date() },
          });
        },
      });
      // The AI's account name is free text ("TD 5234" on one statement, "TD 5234496" on
      // the next) and an account IS its name everywhere downstream — so file the statement
      // under the account the customer already has when it is the same one
      // (`account-identity.util.ts`).
      // A statement the customer filed under an account themselves stays there.
      const accountName =
        row.accountNameByCustomer ??
        canonicalAccountName(
          extracted,
          await this.knownAccounts(scope, row.id),
        );
      if (accountName !== extracted.accountName) {
        this.logger.log(
          `statement #${row.id}: account "${extracted.accountName}" filed as "${accountName}"`,
        );
      }
      const bank = accountName ?? 'Bank account';
      // The customer's own rules first, then the firm memory, then the AI's guess — and
      // the memory learns this statement's new descriptions (`name-memory.util.ts`). Bank
      // fees and interest with no payee are named after the bank.
      // step9: the statement id lets the customer's one-time edits (EXCEPTION rules) find
      // their rows again on a re-read.
      // 2026-11-16: saved oldest first whatever order the bank printed (Wise prints the
      // newest at the top of page 1), so `position` follows the dates.
      const { lines, customAccounts } = await this.names.resolveStatement(
        scope,
        chronological(extracted.transactions),
        extracted.bankName,
        row.id,
      );
      const rows = buildLedgerRows(lines, bank, customAccounts);
      // 2026-12-30: rows already in the books from another statement of this account (an
      // upload of the same statement, a cropped copy, an overlapping period) are not posted
      // again — listed on the statement instead, where the customer can keep one anyway.
      const dupes = await this.duplicatesOf(scope, row, accountName, rows);
      const skippedAt = new Set(dupes.skipped.map((d) => d.index));
      const posted = rows.filter((_, i) => !skippedAt.has(i));
      const allDuplicate = rows.length > 0 && posted.length === 0;
      const { verification, checks } = extracted.verification;
      const runs = row.runs + 1;
      // step2: the strong re-read of a statement that was in the books never takes it out
      // or makes it worse — the earlier reading stays when this one checks out less well.
      if (
        strong &&
        RANK[verification] < RANK[row.verification ?? 'UNVERIFIED']
      ) {
        await this.prisma.bankStatement.update({
          where: { id: row.id },
          data: { status: StatementStatus.DONE, runs, processedAt: new Date() },
        });
        this.logger.warn(
          `statement #${row.id}: strong re-read came out ${verification}, worse than the stored ${row.verification} — kept the earlier reading`,
        );
        return;
      }
      // Every row already in the books: nothing of it to review — it posts nothing.
      const mismatch = verification === 'MISMATCH' && !allDuplicate;
      // Still off after every re-read → set aside with a readable reason. Its rows never
      // reach a customer: the ledger and the exports read DONE statements only. A
      // statement with nothing comparable printed (UNVERIFIED) is released as it is.
      const status = mismatch
        ? StatementStatus.NEEDS_REVIEW
        : StatementStatus.DONE;
      const failed = checks.filter((c) => !c.ok && !c.skipped);
      const money = (n: number | null) => (n === null ? null : n.toFixed(2));
      // step2: the receipts on a statement read before (a re-read of a DONE one) — put
      // back on the same transactions after its rows are replaced.
      const linked = await this.linkedReceipts(row.id);
      const customerSet = customerBalances(row.customerNote);

      await this.prisma.$transaction([
        // Idempotent: a retry after a crash mid-write replaces, never duplicates.
        this.prisma.bankTransaction.deleteMany({
          where: { statementId: row.id },
        }),
        this.prisma.bankTransaction.createMany({
          data: posted.map((r) => ({
            ...r,
            statementId: row.id,
            ...scopeWhere(scope),
          })),
        }),
        this.prisma.bankStatement.update({
          where: { id: row.id },
          data: {
            status,
            runs,
            accountName,
            // A customer-filed statement keeps the kind of the folder it was put in.
            accountKind: row.accountNameByCustomer
              ? (row.accountKind ?? extracted.accountKind)
              : extracted.accountKind,
            currency: extracted.currency,
            bankName: extracted.bankName,
            periodStart: parseIsoDate(extracted.periodStart),
            periodEnd: parseIsoDate(extracted.periodEnd),
            // The balances the customer set (`setBalances`) stand when the reader
            // finds none — a re-read used to wipe them (2026-11-11).
            openingBalance: money(
              extracted.stated.openingBalance ?? customerSet.opening,
            ),
            closingBalance: money(
              extracted.stated.closingBalance ?? customerSet.closing,
            ),
            statedDeposits: money(extracted.stated.totalDeposits),
            statedWithdrawals: money(extracted.stated.totalWithdrawals),
            statedDepositCount: extracted.stated.depositCount,
            statedWithdrawalCount: extracted.stated.withdrawalCount,
            verification,
            verificationDetail: checks.map((c) => ({
              ...c,
              text: describeCheck(c),
            })),
            transactionCount: posted.length,
            duplicateRows: dupes.stored.length
              ? (dupes.stored as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
            duplicateNet: dupes.net,
            duplicateOfStatementId: allDuplicate ? dupes.mainStatementId : null,
            processedAt: new Date(),
            error: mismatch
              ? needsReviewText({
                  rereads: extracted.rereads,
                  checks,
                  openingBalance: extracted.stated.openingBalance,
                  amounts: extracted.transactions.map((t) => t.amount),
                })
              : null,
          },
        }),
      ]);
      if (linked.length) await this.relinkReceipts(row.id, linked, !mismatch);
      // 2026-11-25: its first DONE read counts its transactions (once — a re-read never).
      if (!mismatch)
        await this.subscriptions?.recordUsage(
          scope,
          'STATEMENT',
          posted.length,
          {
            statementId: row.id,
          },
        );
      if (!mismatch && this.splitRules) {
        // step9 part 4: every new row gets its name's split rules, once (never throws).
        const made = await this.prisma.bankTransaction.findMany({
          where: { statementId: row.id, splitOfId: null },
          select: { id: true },
        });
        await this.splitRules.applyToNew(
          scope,
          made.map((m) => m.id),
        );
      }
      if (!mismatch) {
        // Cheque / deposit-slip images become attachments on their rows (never fails).
        await this.images.harvest(
          {
            ...row,
            accountName,
            accountKind: row.accountNameByCustomer
              ? (row.accountKind ?? extracted.accountKind)
              : extracted.accountKind,
            bankName: extracted.bankName,
            periodStart: parseIsoDate(extracted.periodStart),
            periodEnd: parseIsoDate(extracted.periodEnd),
          },
          pdf,
          extracted.imagePages,
        );
      }
      // step2: does it carry over from / to its neighbours? Both sides of a break are
      // re-read once on the strong model.
      if (!mismatch) await this.recheckChains(scope, [bank]);
      const level = mismatch ? 'warn' : 'log';
      this.logger[level](
        `statement #${row.id} ${status} (${verification}, run ${runs}): ${posted.length} transactions` +
          (dupes.skipped.length
            ? ` (${dupes.skipped.length} already in the books, skipped${allDuplicate ? ` — all of it, statement #${dupes.mainStatementId}` : ''})`
            : '') +
          `, ` +
          `${extracted.rereads} re-read(s), ${extracted.calls} OpenAI call(s), ${Date.now() - started}ms` +
          (mismatch ? ` — ${failed.map(describeCheck).join('; ')}` : ''),
      );
    } catch (err) {
      // step2: a failed strong re-read leaves the statement as it was (in the books).
      if (
        row.chainRereadAt !== null &&
        (row.processedAt === null || row.processedAt < row.chainRereadAt) &&
        row.verification !== null
      ) {
        this.logger.warn(
          `statement #${row.id}: strong re-read failed (${err instanceof Error ? err.message : String(err)}) — kept the earlier reading`,
        );
        await this.prisma.bankStatement
          .update({
            where: { id: row.id },
            data: { status: StatementStatus.DONE, processedAt: new Date() },
          })
          .catch(() => undefined);
        return;
      }
      await this.recordFailure(row, err);
    }
  }

  /**
   * True = the statement went back to UPLOADED because the customer is at the limit (or has
   * no active plan). Only for a statement that was never counted; never throws.
   */
  private async overLimit(row: BankStatement): Promise<boolean> {
    if (!this.subscriptions || row.status !== StatementStatus.PENDING) return false;
    try {
      if (await this.subscriptions.statementCounted(row.id)) return false;
      if ((await this.subscriptions.remainingTransactions(row.customerId)) > 0)
        return false;
      const state = await this.subscriptions.state(row.customerId);
      const when = state.monthly
        ? new Date(state.monthly.resetsAt).toLocaleDateString('en-CA', {
            timeZone: 'America/Toronto',
            month: 'long',
            day: 'numeric',
          })
        : null;
      const message = !state.active
        ? 'Waiting — your plan is not active. Subscribe, then click Generate.'
        : state.cost?.resetsAt
          ? `Waiting — this month's plan is used up. Click Generate after ${new Date(state.cost.resetsAt).toLocaleDateString('en-CA', { timeZone: 'America/Toronto', month: 'long', day: 'numeric' })}.`
          : when
            ? `Waiting — monthly transaction limit reached. Click Generate after ${when}.`
            : "Waiting — your free trial's transactions are used up. Subscribe, then click Generate.";
      const { count } = await this.prisma.bankStatement.updateMany({
        where: { id: row.id, status: StatementStatus.PENDING },
        data: { status: StatementStatus.UPLOADED, error: message },
      });
      if (count)
        this.logger.log(`statement #${row.id} waits: ${message}`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 2026-12-30: the rows of this reading that are already in the books — from the account's
   * OTHER read (DONE) uploaded statements; a bank-feed / QuickBooks / accrual month never
   * counts (the feed already gives way to an uploaded statement). Rows the customer kept
   * before stay posted (`duplicate-rows.util.ts`). `stored` = what `duplicateRows` saves:
   * the skipped rows plus the kept ones, so a later re-read still keeps them.
   */
  private async duplicatesOf(
    scope: BookScope,
    row: BankStatement,
    accountName: string | null,
    rows: LedgerRow[],
  ): Promise<{
    skipped: StoredDuplicate<LedgerRow>[];
    stored: StoredDuplicate[];
    net: string | null;
    mainStatementId: number | null;
  }> {
    const kept = storedDuplicates(row.duplicateRows).filter((d) => d.kept);
    const none = {
      skipped: [],
      stored: kept,
      net: null,
      mainStatementId: null,
    };
    if (!accountName || !rows.length) return none;
    const keys: NewRowKey[] = rows.map((r, index) => ({
      index,
      day: isoDay(r.postingDate ?? r.pendingDate),
      cents: Math.round(Number(r.amount) * 100),
      description: r.description,
    }));
    const window = matchWindow(keys);
    if (!window) return none;
    const range = { gte: window.from, lte: window.to };
    const existing = await this.prisma.bankTransaction.findMany({
      where: {
        ...scopeWhere(scope),
        splitOfId: null,
        statementId: { not: row.id },
        statement: {
          ...scopeWhere(scope),
          deletedAt: null,
          status: StatementStatus.DONE,
          accountName,
          source: { notIn: FEED_SOURCES },
        },
        OR: [{ postingDate: range }, { postingDate: null, pendingDate: range }],
      },
      select: {
        id: true,
        statementId: true,
        postingDate: true,
        pendingDate: true,
        amount: true,
        description: true,
      },
      orderBy: [{ statementId: 'asc' }, { position: 'asc' }],
    });
    if (!existing.length) return none;
    const matches = findDuplicateRows(
      keys,
      existing.map((e) => ({
        id: e.id,
        statementId: e.statementId,
        day: isoDay(e.postingDate ?? e.pendingDate),
        cents: Math.round(Number(e.amount) * 100),
        description: e.description,
      })),
      kept.map((d) => keptKey(d.row)),
    );
    if (!matches.length) return none;
    const skipped = matches.map((m) => ({
      index: m.index,
      row: rows[m.index],
      matchedTransactionId: m.matchedTransactionId,
      matchedStatementId: m.matchedStatementId,
    }));
    const cents = skipped.reduce(
      (sum, d) => sum + Math.round(Number(d.row.amount) * 100),
      0,
    );
    const byStatement = new Map<number, number>();
    for (const m of matches)
      byStatement.set(
        m.matchedStatementId,
        (byStatement.get(m.matchedStatementId) ?? 0) + 1,
      );
    const mainStatementId = [...byStatement.entries()].sort(
      (a, b) => b[1] - a[1],
    )[0][0];
    return {
      skipped,
      stored: [...(skipped as unknown as StoredDuplicate[]), ...kept],
      net: (cents / 100).toFixed(2),
      mainStatementId,
    };
  }

  /** The book's accounts from its OTHER read statements (name + kind). */
  private async knownAccounts(scope: BookScope, exceptId: number) {
    const rows = await this.prisma.bankStatement.findMany({
      where: {
        ...scopeWhere(scope),
        id: { not: exceptId },
        deletedAt: null,
        accountName: { not: null },
      },
      distinct: ['accountName', 'accountKind'],
      select: { accountName: true, accountKind: true },
    });
    return rows.map((r) => ({ name: r.accountName!, kind: r.accountKind }));
  }

  private async recordFailure(row: BankStatement, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    const attempts = row.attempts + 1;
    // An unreadable file fails the same way every time — no point paying to retry it.
    const final =
      err instanceof UnreadableStatementError || attempts >= MAX_ATTEMPTS;
    this.logger.warn(
      `statement #${row.id} attempt ${attempts} failed${final ? ' (final)' : ''}: ${message}`,
    );
    await this.prisma.bankStatement
      .update({
        where: { id: row.id },
        data: {
          attempts,
          status: final ? StatementStatus.FAILED : StatementStatus.PENDING,
          error: final
            ? err instanceof UnreadableStatementError
              ? message
              : failureReason(message)
            : null,
          // step2: the raw reason, shown under "Details" on Bank feeds.
          errorDetail: final ? message.slice(0, ERROR_DETAIL_MAX) : null,
        },
      })
      .catch(() => undefined);
  }

  /** The receipts (not cut from this statement) on this statement's rows, before a re-read. */
  private async linkedReceipts(statementId: number): Promise<LinkedRow[]> {
    const rows = await this.prisma.transactionAttachment.findMany({
      where: {
        deletedAt: null,
        transaction: { statementId },
        NOT: { sourceRef: { startsWith: `stmt:${statementId}:` } },
      },
      select: {
        id: true,
        transaction: {
          select: {
            amount: true,
            postingDate: true,
            pendingDate: true,
            description: true,
          },
        },
      },
    });
    return rows.flatMap((a) =>
      a.transaction
        ? [
            {
              attachmentId: a.id,
              amountCents: Math.round(Number(a.transaction.amount) * 100),
              day: isoDay(
                a.transaction.postingDate ?? a.transaction.pendingDate,
              ),
              description: a.transaction.description,
            },
          ]
        : [],
    );
  }

  /**
   * Put the receipts back on the re-read rows. One with no clear match (or a statement that
   * now needs review, whose rows are out of the ledger) waits UNMATCHED for the customer.
   */
  private async relinkReceipts(
    statementId: number,
    linked: LinkedRow[],
    done: boolean,
  ): Promise<void> {
    try {
      const fresh = done
        ? await this.prisma.bankTransaction.findMany({
            where: { statementId, splitOfId: null },
            select: {
              id: true,
              amount: true,
              postingDate: true,
              pendingDate: true,
              description: true,
            },
          })
        : [];
      const plan = relinkPlan(
        linked,
        fresh.map((r) => ({
          id: r.id,
          amountCents: Math.round(Number(r.amount) * 100),
          day: isoDay(r.postingDate ?? r.pendingDate),
          description: r.description,
        })),
      );
      for (const a of linked) {
        const transactionId = plan.get(a.attachmentId);
        await this.prisma.transactionAttachment.update({
          where: { id: a.attachmentId },
          data: transactionId
            ? { transactionId }
            : {
                status: AttachmentStatus.UNMATCHED,
                matchNote:
                  'Its statement was read again and the transaction changed — pick it again.',
              },
        });
      }
      this.logger.log(
        `statement #${statementId}: ${plan.size} of ${linked.length} receipt(s) put back after the re-read`,
      );
    } catch (err) {
      this.logger.warn(
        `statement #${statementId}: receipts not put back: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

/** YYYY-MM-DD of a @db.Date column, or null. */
/** A kept row's key, from the JSON it was stored as (its dates are ISO strings there). */
function keptKey(row: Record<string, unknown>): {
  day: string | null;
  cents: number;
  description: string;
} {
  const date = (row.postingDate ?? row.pendingDate) as
    | string
    | null
    | undefined;
  return {
    day: typeof date === 'string' ? date.slice(0, 10) : null,
    cents: Math.round(Number(row.amount) * 100),
    description: typeof row.description === 'string' ? row.description : '',
  };
}

function isoDay(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

/** How well a reading checked out — a strong re-read may never go down (step2). */
const RANK: Record<string, number> = {
  MISMATCH: 0,
  UNVERIFIED: 1,
  VERIFIED: 2,
};

/**
 * step8: what the customer said was wrong with THIS statement (its chat on Bank feeds) goes
 * to the reader after the learned rules, on every re-read of it.
 */
export function withCustomerNote(rules: string, note: string | null): string {
  const text = note?.trim();
  if (!text) return rules;
  // Like every other block appended to the reader's prompt, it starts on a fresh paragraph.
  return `${rules}\n\nThe customer says about THIS statement (follow it when reading it):\n${text}`;
}

/**
 * The opening / closing balance the customer gave for this statement — the LAST
 * "The opening balance is X and closing balance is Y (customer: …)" line `setBalances`
 * wrote into its note ("not printed" or never set = null). Pure.
 */
export function customerBalances(note: string | null): {
  opening: number | null;
  closing: number | null;
} {
  const out: { opening: number | null; closing: number | null } = {
    opening: null,
    closing: null,
  };
  for (const line of (note ?? '').split('\n')) {
    if (!/^The (opening|closing) balance is /.test(line)) continue;
    const head = line.split(' (customer:')[0];
    for (const key of ['opening', 'closing'] as const) {
      const m = new RegExp(
        `${key} balance is (-?\\d+(?:\\.\\d+)?|not printed)`,
      ).exec(head);
      if (m) out[key] = m[1] === 'not printed' ? null : Number(m[1]);
    }
  }
  return out;
}
