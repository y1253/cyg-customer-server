import { Injectable, Optional } from '@nestjs/common';
import { StatementStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { loadOpeningStatements } from './opening-balance.query';
import {
  isCreditCard,
  PAYABLE,
  openingChain,
  openingRows,
  startsByAccount,
} from './opening-balance.util';
import {
  buildReports,
  type AccountStatementError,
  type ReportRow,
  type ReportStart,
  type ReportsView,
} from './reports.util';
import { CustomerAccountsService } from './customer-accounts.service';
import type { FxEntry } from './fx.service';
import { remainderOf, splitTotals } from './splits.util';
import { bankSideOf, POSTS_WHERE } from './accruals.util';
import { FxService } from './fx.service';
import { scopeWhere, type BookScope } from './scope';
import {
  StatementErrorsService,
  type StatementErrorView,
} from './statement-errors.service';
import { statementLabel } from './statement-label';
import { TaxService } from './tax.service';

const day = (d: Date | null): string | null =>
  d ? d.toISOString().slice(0, 10) : null;

/**
 * Chart of accounts, income statement and balance sheet over the customer's DONE
 * statements — the same rows the ledger shows. The maths is `buildReports` (pure).
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tax: TaxService,
    private readonly accounts: CustomerAccountsService,
    private readonly fx: FxService,
    @Optional() private readonly errors?: StatementErrorsService,
  ) {}

  async reports(
    scope: BookScope,
    from: string | null,
    to: string | null,
  ): Promise<ReportsView> {
    const done = {
      ...scopeWhere(scope),
      deletedAt: null,
      status: StatementStatus.DONE,
    };
    const [rows, statements, agencies, customTypes, overrides] =
      await Promise.all([
        this.prisma.bankTransaction.findMany({
          // step8 (2026-12-17): an estimate / purchase order never reaches a report.
          where: { ...scopeWhere(scope), statement: done, ...POSTS_WHERE },
          select: {
            id: true,
            splitOfId: true,
            name: true,
            amount: true,
            offsetAccount: true,
            debitAccount: true,
            creditAccount: true,
            postingDate: true,
            pendingDate: true,
            statementId: true,
            accrualType: true,
            statement: { select: { periodEnd: true } },
          },
        }),
        loadOpeningStatements(this.prisma, scope),
        this.tax.agencyNames(scope),
        this.accounts.types(scope),
        this.accounts.overrides(scope),
      ]);
    const creditCards = new Set(
      statements
        // step8 (2026-12-17): a payable is a liability like a card.
        .filter((s) => isCreditCard(s.accountKind) || s.accountKind === PAYABLE)
        .map((s) => s.accountName ?? 'Bank account'),
    );

    // Every amount in the home currency: a foreign statement's rows at their own day's
    // rate, and a revaluation at each foreign statement's end (`FxContext`).
    const fx = await this.fx.context(scope, statements);
    const entries: FxEntry[] = [];
    /** The row's amount converted, plus the original when its statement is foreign. */
    const home = (
      statementId: number,
      date: string | null,
      amount: number,
      bankAccount: string,
    ): { amount: number; foreign?: number } => {
      const { home: converted } = fx.convert(statementId, date, amount);
      entries.push({ statementId, bankAccount, amount, home: converted });
      return fx.isForeign(statementId)
        ? { amount: converted, foreign: amount }
        : { amount: converted };
    };
    // Each statement account's currency — one only when all its statements agree.
    const seen = new Map<string, Set<string>>();
    for (const s of statements) {
      const bank = s.accountName ?? 'Bank account';
      seen.set(bank, (seen.get(bank) ?? new Set()).add(fx.currencyOf(s.id)));
    }
    const bankCurrencies = new Map(
      [...seen]
        .filter(([, cs]) => cs.size === 1)
        .map(([bank, cs]) => {
          const currency = [...cs][0];
          return [bank, { currency, foreign: currency !== fx.home }] as const;
        }),
    );

    // The printed starting balances — the same "Starting balance" rows the ledger shows.
    const openings = openingRows(statements).map((o) => ({
      ...home(o.statementId, day(o.postingDate), o.amount, o.bankAccount),
      offsetAccount: o.offsetAccount,
      bankAccount: o.bankAccount,
      date: day(o.postingDate),
    }));

    // A split-off part counts in its own category; its parent only with what is left.
    const totals = splitTotals(
      rows.map((r) => ({ splitOfId: r.splitOfId, amount: Number(r.amount) })),
    );

    const ledgerRows: ReportRow[] = [
      ...openings,
      ...rows.flatMap((r): ReportRow[] => {
        const amount = remainderOf({ ...r, amount: Number(r.amount) }, totals);
        const date =
          day(r.postingDate) ??
          day(r.pendingDate) ??
          day(r.statement.periodEnd);
        // The bank is whichever side is not the offset (see `doubleEntry`).
        const bankAccount = bankSideOf(
          Number(r.amount),
          r.debitAccount,
          r.creditAccount,
          r.accrualType,
        );
        const rowDate = day(r.postingDate) ?? day(r.pendingDate);
        return [
          {
            ...home(r.statementId, rowDate, amount, bankAccount),
            offsetAccount: r.offsetAccount,
            bankAccount,
            date,
            name: r.name,
          },
        ];
      }),
    ];
    const revaluations = fx.revaluations(entries).map(
      (f): ReportRow => ({
        amount: f.homeAmount,
        offsetAccount: f.offsetAccount,
        bankAccount: f.bankAccount,
        date: f.date,
        // step11: never "Unclarified name" — the row is named by its account.
        name: f.offsetAccount,
        ...(fx.isForeign(f.statementId) && { foreign: 0 }),
      }),
    );
    const view = buildReports([...ledgerRows, ...revaluations], from, to, {
      liabilityAccounts: agencies,
      customTypes,
      overrides,
      creditCards,
      bankCurrencies,
    });
    // Where each statement account's books start, as of the period's end — with the amount
    // (step2, 2026-11-12), on the side its balance is shown: a card's amount OWED.
    const starts = startsByAccount(openingChain(statements));
    const startsOf = (name: string): ReportStart[] | undefined => {
      const list = (starts.get(name) ?? []).filter(
        (s) => !to || !s.date || s.date <= to,
      );
      const sign = creditCards.has(name) ? -1 : 1;
      return list.length
        ? list.map((s) => ({
            date: s.date,
            amount: sign * s.amount || 0,
            // Not read: worked out from its closing balance, or $0 (step2, 2026-11-13).
            ...(s.derived && { derived: s.derived }),
            ...(s.reason && { reason: s.reason }),
          }))
        : undefined;
    };
    const sheet = view.balanceSheet;
    for (const line of [
      ...sheet.assets,
      ...sheet.liabilities,
      ...sheet.equity,
      ...view.accounts,
    ]) {
      if (!line.bank) continue;
      const list = startsOf(line.name);
      if (list) line.starts = list;
    }
    // step9 (2026-11-15): every open statement error, under its account on the balance
    // sheet and the chart — read (DONE) and needs-review statements alike.
    const errors = await this.accountErrors(scope, [
      ...statements,
      ...statements.bridges,
    ]);
    for (const line of [
      ...sheet.assets,
      ...sheet.liabilities,
      ...sheet.equity,
      ...view.accounts,
    ]) {
      const list = line.bank ? errors.get(line.name) : undefined;
      if (list?.length) line.errors = list;
    }
    return view;
  }

  /** The open statement errors of these statements, by account name, newest statement first. */
  private async accountErrors(
    scope: BookScope,
    statements: Array<{
      id: number;
      accountName: string | null;
      bankName?: string | null;
      filename?: string;
      periodStart: Date | null;
      periodEnd?: Date | null;
    }>,
  ): Promise<Map<string, AccountStatementError[]>> {
    const out = new Map<string, AccountStatementError[]>();
    if (!this.errors || !statements.length) return out;
    const open = await this.errors
      .openFor(
        scope,
        statements.map((s) => s.id),
      )
      .catch(() => new Map<number, StatementErrorView[]>());
    const newest = [...statements].sort(
      (a, b) =>
        (b.periodEnd?.getTime() ?? 0) - (a.periodEnd?.getTime() ?? 0) ||
        b.id - a.id,
    );
    for (const s of newest) {
      const list = open.get(s.id);
      if (!list?.length) continue;
      const account = s.accountName ?? 'Bank account';
      const statement = statementLabel({
        accountName: s.accountName,
        bankName: s.bankName,
        filename: s.filename ?? '',
        periodStart: s.periodStart,
        periodEnd: s.periodEnd ?? null,
      });
      const into = out.get(account) ?? [];
      for (const e of list)
        into.push({
          statementId: s.id,
          statement,
          kind: e.kind,
          title: e.title,
          text: e.text,
          source: e.source,
        });
      out.set(account, into);
    }
    return out;
  }
}
