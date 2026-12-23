import { Injectable, Logger } from '@nestjs/common';
import { Prisma, StatementStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  changedInQbo,
  receivableRefile,
  cleanPullTxns,
  groupLookAlikes,
  lookAlikeKey,
  mixBase,
  monthBounds,
  monthLabel,
  parentNameOf,
  payeeCategories,
  payeeKey,
  type PullPayee,
  type PullTxn,
} from '../quickbooks-sync/qbo-pull.util';
import type { QboRowRefs } from '../quickbooks-sync/qbo-refs.util';
import {
  QBO_PULLED_HASH,
  QuickBooksSyncService,
} from '../quickbooks-sync/quickbooks-sync.service';
import { UNCATEGORIZED } from './chart-of-accounts';
import { doubleEntry } from './ledger.util';
import { mergeNamesAndQuickBooks } from './merge-names';
import { NameMemoryService } from './name-memory.service';
import { groupForQboType } from './qbo-group-lock';
import { QboImportService } from './qbo-import.service';
import { matchTxns, type BookRow, type QboHistoryTxn } from './qbo-import.util';
import { bookLabel, scopeWhere, type BookScope } from './scope';
import { ensureSubName, ledgerNameId } from './sub-name-parents';
import { SubNamesService } from './sub-names.service';

/** What "Sync from QuickBooks" did — shown to the admin. */
export interface PullResult {
  transactions: number;
  created: number;
  /** Rows that took QuickBooks' payee / category (changed there, or newly matched). */
  updated: number;
  /** Bank rows found to be a QuickBooks transaction (linked, then updated). */
  linked: number;
  unchanged: number;
  /** Rows brought in from QuickBooks whose transaction is gone there. */
  deleted: number;
  /** Payees that look like one business, now sub-names of one name. */
  grouped: number;
  /** Our names moved under such a name. */
  merged: number;
  errors: string[];
}

/** Where a payee's rows go in our books, per our category ('' = any). */
interface Target {
  name: string;
  subNameId: number | null;
}

const ROW_SELECT = {
  id: true,
  qboId: true,
  qboType: true,
  qboSyncedAt: true,
  postingDate: true,
  pendingDate: true,
  amount: true,
  description: true,
  name: true,
  offsetAccount: true,
  debitAccount: true,
  creditAccount: true,
  statement: {
    select: {
      source: true,
      accountName: true,
      plaidAccount: { select: { qboAccountId: true } },
    },
  },
} satisfies Prisma.BankTransactionSelect;

type Row = Prisma.BankTransactionGetPayload<{ select: typeof ROW_SELECT }>;

const qboKey = (type: string, id: string) => `${type}:${id}`;
const money = (cents: number) => (cents / 100).toFixed(2);
const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * step11 part 8 (2026-11-30): "Sync from QuickBooks" on the customer side — the book mirrors
 * the QuickBooks transactions the internal API sends. Called by the internal API only
 * (`POST /api/staff/books/:companyId/qbo-pull`). Never writes to QuickBooks: every row it
 * writes is marked `QBO_PULLED_HASH`, so the push adopts it instead of sending it back.
 */
@Injectable()
export class QboPullService {
  private readonly logger = new Logger(QboPullService.name);
  private readonly running = new Set<number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly imports: QboImportService,
    private readonly names: NameMemoryService,
    private readonly subNames: SubNamesService,
    private readonly qbo: QuickBooksSyncService,
  ) {}

  async pull(
    scope: BookScope,
    input: { since?: unknown; txns?: unknown },
  ): Promise<PullResult> {
    if (this.running.has(scope.bookId))
      return { ...empty(), errors: ['A sync of this book is already running'] };
    this.running.add(scope.bookId);
    try {
      return await this.run(scope, input);
    } finally {
      this.running.delete(scope.bookId);
    }
  }

  private async run(
    scope: BookScope,
    input: { since?: unknown; txns?: unknown },
  ): Promise<PullResult> {
    const since =
      typeof input.since === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input.since)
        ? input.since.slice(0, 10)
        : null;
    const txns = cleanPullTxns(input.txns);
    const result: PullResult = { ...empty(), transactions: txns.length };
    const { errors } = result;

    // 1. QuickBooks' accounts → our categories (made when we have none of that name).
    const catList = new Map<string, string | null>();
    for (const t of txns)
      for (const l of t.lines) catList.set(l.category, l.categoryType);
    const { map: catMap } = await this.imports.categories(
      scope,
      [...catList.entries()].map(([name, type]) => ({ name, type })),
      errors,
    );
    const ours = (c: string) => catMap.get(c.toLowerCase()) ?? UNCATEGORIZED;

    // 2. Payees → names / sub-names (look-alikes under one name). Merges come after the rows.
    const { targets, merges, renames } = await this.planPayees(
      scope,
      txns,
      ours,
      result,
    );
    const targetOf = (t: PullTxn): Target | null => {
      if (!t.payee) return null;
      const cat = t.lines[0] ? ours(t.lines[0].category) : UNCATEGORIZED;
      const m = targets.get(payeeKey(t.payee));
      return m ? (m.get(cat) ?? m.get('') ?? null) : null;
    };

    // 3. Rows: linked → updated where QuickBooks changed; matched → linked; else made.
    const rows = await this.prisma.bankTransaction.findMany({
      // step8 (2026-12-17): an accrual is never a QuickBooks Purchase / Deposit.
      where: { ...scopeWhere(scope), splitOfId: null, accrualType: null },
      select: ROW_SELECT,
    });
    const byQbo = new Map<string, Row>();
    for (const r of rows)
      if (r.qboId && r.qboType) byQbo.set(qboKey(r.qboType, r.qboId), r);
    const unlinked = txns.filter((t) => !byQbo.has(qboKey(t.type, t.qboId)));
    const matched = matchTxns(
      unlinked.map(toHistory),
      rows
        .filter((r) => !r.qboId && r.statement.source !== 'QUICKBOOKS')
        .map(toBookRow),
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const toCreate: PullTxn[] = [];
    for (const t of txns) {
      let row = byQbo.get(qboKey(t.type, t.qboId));
      const isNew = !row;
      if (!row) {
        const m = matched.get(t.qboId);
        row = m ? byId.get(m.id) : undefined;
      }
      if (!row) {
        toCreate.push(t);
        continue;
      }
      const fromQbo = row.statement.source === 'QUICKBOOKS';
      // A row already linked takes QuickBooks' version only when QuickBooks changed it since we
      // last synced it — an edit made here and not yet pushed is never wiped.
      if (
        !isNew &&
        !changedInQbo(t.updatedAt, row.qboSyncedAt) &&
        !receivableRefile(t, row.offsetAccount, ours)
      ) {
        result.unchanged++;
        continue;
      }
      try {
        await this.updateRow(scope, row, t, targetOf(t), ours, fromQbo);
        if (isNew) result.linked++;
        else result.updated++;
      } catch (err) {
        errors.push(`transaction ${t.type} ${t.qboId}: ${msg(err)}`);
      }
    }
    result.created = await this.createRows(
      scope,
      toCreate,
      targetOf,
      ours,
      errors,
    );
    result.deleted = await this.deleteGone(scope, txns, since);
    await this.recount(scope);

    // 4. Our own names that are one of those businesses move under it (QuickBooks unmoved).
    for (const m of merges) {
      try {
        await mergeNamesAndQuickBooks(
          this.prisma,
          this.subNames,
          this.qbo,
          scope,
          {
            from: m.from,
            into: m.into,
          },
        );
        result.merged++;
      } catch (err) {
        errors.push(`moving “${m.from}” under “${m.into}”: ${msg(err)}`);
      }
    }
    // 5. Each sub-name takes its QuickBooks payee's own name, and remembers it (no rename there).
    for (const r of renames) {
      let name = r.name;
      try {
        await this.subNames.setSettings(scope, r.id, { name: r.name });
      } catch (err) {
        const sub = await this.prisma.subName.findUnique({
          where: { id: r.id },
          select: { name: true },
        });
        name = sub?.name ?? r.name;
        this.logger.log(
          `${bookLabel(scope)}: sub-name #${r.id} kept “${name}” (${msg(err)})`,
        );
      }
      await this.prisma.subName.updateMany({
        where: { id: r.id, bookId: scope.bookId },
        data: { qboLinkedAs: name },
      });
    }

    // step8: every name follows the QuickBooks payee of exactly its name (group too).
    await this.qbo.relinkNames(scope);
    await this.names.syncProvenance(scope);
    this.qbo.syncSoon(scope.bookId);
    this.logger.log(
      `${bookLabel(scope)}: QuickBooks sync — ${txns.length} transaction(s): ${result.created} made, ` +
        `${result.updated} updated, ${result.linked} linked, ${result.unchanged} unchanged, ` +
        `${result.deleted} deleted, ${result.grouped} payee group(s), ${result.merged} name(s) moved, ` +
        `${errors.length} problem(s)`,
    );
    return result;
  }

  /**
   * Each payee's place in our books, by our category. A payee linked to a sub-name stays
   * there; look-alikes become sub-names (named as QuickBooks names them) of one name; a payee
   * alone is a name of its own (with a sub-name per category when it has several).
   */
  private async planPayees(
    scope: BookScope,
    txns: readonly PullTxn[],
    ours: (c: string) => string,
    result: PullResult,
  ): Promise<{
    targets: Map<string, Map<string, Target>>;
    merges: Array<{ from: string; into: string }>;
    renames: Array<{ id: number; name: string }>;
  }> {
    const targets = new Map<string, Map<string, Target>>();
    const merges: Array<{ from: string; into: string }> = [];
    const renames: Array<{ id: number; name: string }> = [];
    const [names, subs] = await Promise.all([
      this.prisma.ledgerName.findMany({
        where: scopeWhere(scope),
        select: { id: true, name: true, qboId: true, qboType: true },
      }),
      this.prisma.subName.findMany({
        where: { bookId: scope.bookId },
        select: {
          id: true,
          nameId: true,
          name: true,
          category: true,
          splitKey: true,
          qboId: true,
          qboType: true,
          qboLinkedAs: true,
        },
      }),
    ]);
    const nameById = new Map(names.map((n) => [n.id, n.name]));
    const linkedName = new Map<string, string>();
    for (const n of names)
      if (n.qboId && n.qboType)
        linkedName.set(qboKey(n.qboType, n.qboId), n.name);
    const linkedSub = new Map<string, (typeof subs)[number]>();
    for (const s of subs)
      if (s.qboId && s.qboType && !linkedSub.has(qboKey(s.qboType, s.qboId)))
        linkedSub.set(qboKey(s.qboType, s.qboId), s);
    const nameByKey = new Map(names.map((n) => [n.name.toLowerCase(), n.name]));
    // 2026-12-02: a payee spelled like one of our sub-names is that sub-name's own payee (our
    // push made it, step11 part 7) — it goes back to that sub-name and is never a name, a group
    // member or a merge. On company 93 it renamed "abc office equipment" after its sub-name.
    const ownSub = new Map<string, (typeof subs)[number]>();
    for (const s of subs)
      for (const n of [s.name, s.qboLinkedAs])
        if (n && !ownSub.has(n.trim().toLowerCase()))
          ownSub.set(n.trim().toLowerCase(), s);

    const set = (key: string, cat: string, t: Target) => {
      const m = targets.get(key) ?? new Map<string, Target>();
      if (!m.has(cat)) m.set(cat, t);
      targets.set(key, m);
    };
    const link = async (
      where: { nameId: number } | { subNameId: number },
      payee: PullPayee,
      linkedAs: string,
    ) => {
      const group = await groupForQboType(this.prisma, scope, payee.type);
      const data = {
        qboId: payee.id,
        qboType: payee.type,
        qboLinkedAs: linkedAs,
        ...(group ? { group } : {}),
      };
      if ('nameId' in where)
        await this.prisma.ledgerName.updateMany({
          where: { id: where.nameId, qboId: null },
          data,
        });
      else
        await this.prisma.subName.updateMany({
          where: { id: where.subNameId, bookId: scope.bookId, qboId: null },
          data,
        });
    };

    const all = [...payeeCategories(txns).values()];
    // "<payee>-mix" (a divided transaction, made by our push) goes to its payee's name.
    const plain = all.filter((p) => {
      const sub =
        linkedSub.get(payeeKey(p.payee)) ??
        ownSub.get(p.payee.name.trim().toLowerCase());
      if (sub && ownSub.get(p.payee.name.trim().toLowerCase()) === sub) {
        const parent = nameById.get(sub.nameId);
        if (parent) {
          set(payeeKey(p.payee), '', { name: parent, subNameId: sub.id });
          return false;
        }
      }
      let base = mixBase(p.payee.name);
      // "x-mix-mix" (a "-mix" payee mixed again) is still x.
      for (let b = base && mixBase(base); b; b = mixBase(b)) base = b;
      if (!base) return true;
      set(payeeKey(p.payee), '', {
        name: nameByKey.get(base.toLowerCase()) ?? base,
        subNameId: null,
      });
      return false;
    });

    for (const idx of groupLookAlikes(plain.map((p) => p.payee.name))) {
      const members = idx
        .map((i) => plain[i])
        .sort((a, b) => b.count - a.count);
      // A member already filed under a sub-name keeps its group's name as the parent.
      const anchored = members
        .map((m) => linkedSub.get(payeeKey(m.payee)))
        .find(Boolean);
      const existingOf = (p: PullPayee) => {
        const n =
          linkedName.get(payeeKey(p)) ??
          nameByKey.get(p.name.toLowerCase()) ??
          null;
        // A name spelled like one of our sub-names is a leftover of that sub-name's payee.
        return n && !ownSub.has(n.trim().toLowerCase()) ? n : null;
      };

      if (members.length === 1 && !anchored) {
        const { payee, categories } = members[0];
        const name = existingOf(payee) ?? payee.name;
        const nameId = await ledgerNameId(this.prisma, scope, name);
        await link({ nameId }, payee, name);
        const cats = [...new Set(categories.map(ours))];
        if (cats.length < 2) {
          set(payeeKey(payee), '', { name, subNameId: null });
          continue;
        }
        for (const c of cats) {
          const sub = await ensureSubName(this.prisma, scope, name, c);
          await link({ subNameId: sub.id }, payee, sub.name);
          set(payeeKey(payee), c, { name, subNameId: sub.id });
        }
        set(payeeKey(payee), '', { name, subNameId: null });
        continue;
      }

      const parent = anchored
        ? (nameById.get(anchored.nameId) ?? members[0].payee.name)
        : parentNameOf(
            members.map((m) => ({ name: m.payee.name, count: m.count })),
          );
      await ledgerNameId(this.prisma, scope, parent);
      if (members.length > 1) result.grouped++;
      const taken = new Set<string>();
      for (const m of members) {
        const key = payeeKey(m.payee);
        const own = linkedSub.get(key);
        const cats = [...new Set(m.categories.map(ours))];
        for (let i = 0; i < cats.length; i++) {
          const c = cats[i];
          if (
            own &&
            own.category === c &&
            nameById.get(own.nameId) === parent
          ) {
            set(key, c, { name: parent, subNameId: own.id });
            taken.add(c);
            continue;
          }
          const sub = await ensureSubName(this.prisma, scope, parent, c);
          set(key, c, { name: parent, subNameId: sub.id });
          if (taken.has(c)) continue; // shared with a busier look-alike — that one names it
          taken.add(c);
          const wanted =
            lookAlikeKey(m.payee.name) === lookAlikeKey(parent)
              ? sub.name
              : i === 0
                ? m.payee.name
                : `${m.payee.name} - ${c}`;
          await link({ subNameId: sub.id }, m.payee, wanted);
          if (wanted !== sub.name) renames.push({ id: sub.id, name: wanted });
        }
        const first = targets.get(key)?.get(cats[0] ?? '');
        if (first) set(key, '', first);
        // Our own name for this payee (linked, or spelled as QuickBooks spells it) moves under.
        const existing = existingOf(m.payee);
        if (
          existing &&
          lookAlikeKey(existing) !== lookAlikeKey(parent) &&
          !merges.some((x) => x.from === existing)
        )
          merges.push({ from: existing, into: parent });
      }
    }
    return { targets, merges, renames };
  }

  /** A row takes QuickBooks' payee and category (a row we made takes its amount, date and lines too). */
  private async updateRow(
    scope: BookScope,
    row: Row,
    t: PullTxn,
    target: Target | null,
    ours: (c: string) => string,
    fromQbo: boolean,
  ): Promise<void> {
    const amount = fromQbo ? t.cents / 100 : Number(row.amount);
    const category = t.lines[0] ? ours(t.lines[0].category) : UNCATEGORIZED;
    const bank = Number(row.amount) < 0 ? row.creditAccount : row.debitAccount;
    await this.prisma.bankTransaction.update({
      where: { id: row.id },
      data: {
        name: target?.name ?? row.name,
        subNameId: target ? target.subNameId : undefined,
        offsetAccount: category,
        ...doubleEntry(amount, bank, category),
        ...(fromQbo
          ? {
              amount: money(t.cents),
              postingDate: new Date(`${t.date}T00:00:00Z`),
              description: (t.memo ?? t.payee?.name ?? row.description).slice(
                0,
                512,
              ),
            }
          : {}),
        ...this.qboFields(t, target, ours),
      },
    });
    if (fromQbo) await this.writeSplits(scope, [{ id: row.id, txn: t }], ours);
  }

  private qboFields(
    t: PullTxn,
    target: Target | null,
    ours: (c: string) => string,
  ) {
    const accounts: Record<string, string> = {};
    for (const l of t.lines)
      if (l.accountId && !(ours(l.category) in accounts))
        accounts[ours(l.category)] = l.accountId;
    const refs: QboRowRefs = {
      payee:
        t.payee && target
          ? {
              name: target.name,
              subNameId: target.subNameId,
              mix: new Set(t.lines.map((l) => ours(l.category))).size > 1,
              id: t.payee.id,
              type: t.payee.type,
            }
          : null,
      accounts,
      // 2026-12-22 (request #46): a bank-feed row too — it stays in the account it is in there.
      ...(t.bankAccountId
        ? { bank: { id: t.bankAccountId, kind: t.bankKind } }
        : {}),
      ...(t.locked ? { locked: true } : {}),
    };
    return {
      qboId: t.qboId,
      qboType: t.type,
      qboHash: QBO_PULLED_HASH,
      qboSyncedAt: new Date(),
      qboError: null,
      qboRefs: refs as unknown as Prisma.InputJsonValue,
    };
  }

  /** New rows, in one statement per QuickBooks bank account and month (made when missing). */
  private async createRows(
    scope: BookScope,
    txns: readonly PullTxn[],
    targetOf: (t: PullTxn) => Target | null,
    ours: (c: string) => string,
    errors: string[],
  ): Promise<number> {
    if (!txns.length) return 0;
    // A QuickBooks account with the name of a bank-feed folder keeps its own folder, so the
    // feed's starting balances are never mixed with QuickBooks' history.
    const feedFolders = new Set(
      (
        await this.prisma.plaidAccount.findMany({
          where: { item: { bookId: scope.bookId } },
          select: { accountName: true },
        })
      ).map((a) => a.accountName.toLowerCase()),
    );
    const folderOf = (t: PullTxn) => {
      const name = (t.bankAccountName ?? 'QuickBooks').slice(0, 170);
      return feedFolders.has(name.toLowerCase())
        ? `${name} (QuickBooks)`
        : name;
    };
    const statements = new Map<string, number>();
    const existing = await this.prisma.bankStatement.findMany({
      where: { ...scopeWhere(scope), source: 'QUICKBOOKS', deletedAt: null },
      select: { id: true, accountName: true, periodStart: true },
    });
    for (const s of existing)
      if (s.accountName && s.periodStart)
        statements.set(
          `${s.accountName.toLowerCase()}|${day(s.periodStart)}`,
          s.id,
        );

    const data: Prisma.BankTransactionCreateManyInput[] = [];
    let position = 0;
    for (const t of [...txns].sort((a, b) => a.date.localeCompare(b.date))) {
      try {
        const folder = folderOf(t);
        const { start, end } = monthBounds(t.date);
        const key = `${folder.toLowerCase()}|${start}`;
        let statementId = statements.get(key);
        if (!statementId) {
          statementId = (
            await this.prisma.bankStatement.create({
              data: {
                ...scopeWhere(scope),
                filename: `${folder} · ${monthLabel(t.date)}`.slice(0, 191),
                storageKey: '',
                sizeBytes: 0,
                source: 'QUICKBOOKS',
                status: StatementStatus.DONE,
                verification: 'UNVERIFIED',
                accountName: folder,
                accountKind: t.bankKind,
                periodStart: new Date(`${start}T00:00:00Z`),
                periodEnd: new Date(`${end}T00:00:00Z`),
                processedAt: new Date(),
              },
              select: { id: true },
            })
          ).id;
          statements.set(key, statementId);
        }
        const target = targetOf(t);
        const category = t.lines[0] ? ours(t.lines[0].category) : UNCATEGORIZED;
        const amount = t.cents / 100;
        data.push({
          ...scopeWhere(scope),
          statementId,
          position: position++,
          postingDate: new Date(`${t.date}T00:00:00Z`),
          description: (
            t.memo ??
            t.payee?.name ??
            'QuickBooks transaction'
          ).slice(0, 512),
          name: target?.name ?? null,
          subNameId: target?.subNameId ?? null,
          amount: money(t.cents),
          offsetAccount: category,
          ...doubleEntry(amount, folder, category),
          externalId: `qbo:${t.type}:${t.qboId}`,
          ...this.qboFields(t, target, ours),
        });
      } catch (err) {
        errors.push(`transaction ${t.type} ${t.qboId}: ${msg(err)}`);
      }
    }
    for (let i = 0; i < data.length; i += 500)
      await this.prisma.bankTransaction.createMany({
        data: data.slice(i, i + 500),
        skipDuplicates: true,
      });
    const made = await this.prisma.bankTransaction.findMany({
      where: {
        ...scopeWhere(scope),
        externalId: { in: data.map((d) => d.externalId!) },
      },
      select: { id: true, externalId: true },
    });
    const byExt = new Map(txns.map((t) => [`qbo:${t.type}:${t.qboId}`, t]));
    await this.writeSplits(
      scope,
      made.flatMap((m) => {
        const txn = byExt.get(m.externalId!);
        return txn ? [{ id: m.id, txn }] : [];
      }),
      ours,
    );
    return made.length;
  }

  /**
   * A transaction of several QuickBooks lines: its row keeps the first line (what is left of
   * it), each other line is a split. Only rows brought in from QuickBooks — a bank row's splits
   * are the customer's.
   */
  private async writeSplits(
    scope: BookScope,
    rows: ReadonlyArray<{ id: number; txn: PullTxn }>,
    ours: (c: string) => string,
  ): Promise<void> {
    const many = rows.filter((r) => r.txn.lines.length > 1);
    const ids = rows.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 1000)
      await this.prisma.bankTransaction.deleteMany({
        where: { splitOfId: { in: ids.slice(i, i + 1000) } },
      });
    if (!many.length) return;
    const parents = await this.prisma.bankTransaction.findMany({
      where: { id: { in: many.map((m) => m.id) } },
      select: {
        id: true,
        statementId: true,
        position: true,
        postingDate: true,
        description: true,
        name: true,
        debitAccount: true,
        creditAccount: true,
        amount: true,
      },
    });
    const byId = new Map(parents.map((p) => [p.id, p]));
    const data: Prisma.BankTransactionCreateManyInput[] = [];
    for (const { id, txn } of many) {
      const p = byId.get(id);
      if (!p) continue;
      const sign = Number(p.amount) < 0 ? -1 : 1;
      const bank = sign < 0 ? p.creditAccount : p.debitAccount;
      for (const l of txn.lines.slice(1)) {
        const category = ours(l.category);
        const amount = (sign * l.cents) / 100;
        data.push({
          ...scopeWhere(scope),
          statementId: p.statementId,
          position: p.position,
          postingDate: p.postingDate,
          description: p.description,
          name: p.name,
          amount: amount.toFixed(2),
          offsetAccount: category,
          ...doubleEntry(sign, bank, category),
          manualEdit: true,
          splitOfId: id,
        });
      }
    }
    for (let i = 0; i < data.length; i += 500)
      await this.prisma.bankTransaction.createMany({
        data: data.slice(i, i + 500),
      });
  }

  /** Rows brought in from QuickBooks whose transaction QuickBooks no longer has. */
  private async deleteGone(
    scope: BookScope,
    txns: readonly PullTxn[],
    since: string | null,
  ): Promise<number> {
    const live = new Set(txns.map((t) => qboKey(t.type, t.qboId)));
    const ours = await this.prisma.bankTransaction.findMany({
      where: {
        ...scopeWhere(scope),
        splitOfId: null,
        statement: { source: 'QUICKBOOKS' },
        ...(since
          ? { postingDate: { gte: new Date(`${since}T00:00:00Z`) } }
          : {}),
      },
      select: { id: true, qboId: true, qboType: true },
    });
    const gone = ours
      .filter(
        (r) => !r.qboId || !r.qboType || !live.has(qboKey(r.qboType, r.qboId)),
      )
      .map((r) => r.id);
    for (let i = 0; i < gone.length; i += 1000)
      await this.prisma.bankTransaction.deleteMany({
        where: { id: { in: gone.slice(i, i + 1000) } },
      });
    return gone.length;
  }

  /** Each QuickBooks statement's row count. */
  private async recount(scope: BookScope): Promise<void> {
    const counts = await this.prisma.bankTransaction.groupBy({
      by: ['statementId'],
      where: {
        ...scopeWhere(scope),
        splitOfId: null,
        statement: { source: 'QUICKBOOKS' },
      },
      _count: { _all: true },
    });
    for (const c of counts)
      await this.prisma.bankStatement.update({
        where: { id: c.statementId },
        data: { transactionCount: c._count._all },
      });
  }
}

const empty = (): PullResult => ({
  transactions: 0,
  created: 0,
  updated: 0,
  linked: 0,
  unchanged: 0,
  deleted: 0,
  grouped: 0,
  merged: 0,
  errors: [],
});

const msg = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

function toHistory(t: PullTxn): QboHistoryTxn {
  return {
    qboId: t.qboId,
    type: t.type,
    date: t.date,
    cents: t.cents,
    bankAccountId: t.bankAccountId,
    bankAccountName: t.bankAccountName,
    payee: t.payee?.name ?? null,
    lines: t.lines.map((l) => ({
      category: l.category,
      categoryType: l.categoryType,
      cents: l.cents,
    })),
  };
}

function toBookRow(r: Row): BookRow {
  const d = r.postingDate ?? r.pendingDate;
  return {
    id: r.id,
    date: d ? day(d) : null,
    cents: Math.round(Number(r.amount) * 100),
    description: r.description,
    name: r.name,
    category: '',
    qboAccountId: r.statement.plaidAccount?.qboAccountId ?? null,
    accountName: r.statement.accountName,
  };
}
