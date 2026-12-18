import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccrualType, StatementStatus } from '@prisma/client';
import { AccrualKindsService } from './accrual-kinds.service';
import { PrismaService } from '../prisma/prisma.service';
import { monthBounds } from '../quickbooks-sync/qbo-pull.util';
import { monthLabel } from '../bank-feeds/bank-feed.util';
import {
  accrualAccount,
  accrualAmount,
  entryFor,
  isIncoming,
} from './accruals.util';
import { CustomerAccountsService } from './customer-accounts.service';
import { NameMemoryService } from './name-memory.service';
import { cleanName } from './name-memory.util';
import { type BookScope, scopeWhere } from './scope';
import { SplitRulesService } from './split-rules.service';
import { ACCRUAL_SOURCE } from './statement-source';
import type { CreateAccrualDto, EditAccrualDto } from './dto/accrual.dto';

const DONE_STATEMENT = { deletedAt: null, status: StatementStatus.DONE };

/**
 * step8 (2026-12-17): accruals added by hand on the ledger (`accruals.util.ts`). Each is a
 * top-level `BankTransaction` on a synthetic statement (source ACCRUAL) — one per
 * "<party> - Receivable|Payable" account and month, like the QuickBooks pull's months — so it
 * splits, takes names, columns and files, and shows in the reports like any bank row.
 */
@Injectable()
export class AccrualsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: CustomerAccountsService,
    private readonly splitRules: SplitRulesService,
    private readonly kinds: AccrualKindsService,
    private readonly names: NameMemoryService,
  ) {}

  async create(
    scope: BookScope,
    dto: CreateAccrualDto,
  ): Promise<{ id: number }> {
    const party = this.party(dto.party);
    // step8 (2026-12-18): the customer's own type behaves as its base type.
    const kind = dto.kindId ? await this.kinds.find(scope, dto.kindId) : null;
    const type = kind?.baseType ?? dto.type;
    // step8 (2026-12-18, request #26): only the type and the name are asked — today, $0.00
    // and the name's own category until the customer fills them in on the ledger.
    const date = dto.date ?? today();
    const category = await this.accounts.validCategory(
      scope,
      dto.category ??
        (await this.names.categoryOfName(scope, party)) ??
        'Uncategorized',
    );
    const account = accrualAccount(type, party);
    const statementId = await this.statementFor(scope, type, account, date);
    const last = await this.prisma.bankTransaction.findFirst({
      where: { statementId },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    const amount = accrualAmount(type, dto.amount ?? 0);
    const description =
      dto.description?.trim() ||
      defaultDescription({ ...dto, type, label: kind?.name });
    const made = await this.prisma.bankTransaction.create({
      data: {
        ...scopeWhere(scope),
        statementId,
        position: (last?.position ?? -1) + 1,
        postingDate: new Date(`${date}T00:00:00Z`),
        description,
        name: party,
        ruleName: party,
        amount: amount.toFixed(2),
        offsetAccount: category,
        ...entryFor(amount, account, category, type),
        // Typed by the customer: no rule ever rewrites it.
        manualEdit: true,
        accrualType: type,
        accrualKindId: kind?.id ?? null,
        docNumber: dto.docNumber?.trim() || null,
        dueDate: dto.dueDate ? new Date(`${dto.dueDate}T00:00:00Z`) : null,
      },
      select: { id: true },
    });
    // Its name's split rules (GST / QST …), once — the same as a new bank row.
    await this.splitRules.applyToNew(scope, [made.id]);
    await this.refreshStatement(statementId);
    return made;
  }

  async edit(scope: BookScope, id: number, dto: EditAccrualDto): Promise<void> {
    const row = await this.find(scope, id);
    const type = row.accrualType!;
    const family = await this.prisma.bankTransaction.findMany({
      where: { splitOfId: row.id },
      select: {
        id: true,
        name: true,
        amount: true,
        parentSplitId: true,
        debitAccount: true,
        creditAccount: true,
      },
    });

    const amount =
      dto.amount !== undefined
        ? accrualAmount(type, dto.amount)
        : Number(row.amount);
    if (dto.amount !== undefined && family.length) {
      // Its lines may not add up to more than the total typed (they grow it, never the
      // other way round).
      const lines = family
        .filter((s) => s.parentSplitId === null)
        .reduce((n, s) => n + Math.round(Math.abs(Number(s.amount)) * 100), 0);
      if (lines > Math.round(Math.abs(amount) * 100)) {
        throw new BadRequestException(
          `Its lines add up to $${(lines / 100).toFixed(2)}, more than $${Math.abs(amount).toFixed(2)}`,
        );
      }
    }

    const oldParty = row.name ?? '';
    const party = dto.party !== undefined ? this.party(dto.party) : oldParty;
    const oldAccount = isIncoming(type) ? row.debitAccount : row.creditAccount;
    const account =
      dto.party !== undefined ? accrualAccount(type, party) : oldAccount;
    const date =
      dto.date ?? row.postingDate?.toISOString().slice(0, 10) ?? today();
    const statementId =
      account !== oldAccount || dto.date !== undefined
        ? await this.statementFor(scope, type, account, date)
        : row.statementId;
    const category =
      dto.category !== undefined
        ? await this.accounts.validCategory(scope, dto.category)
        : row.offsetAccount;
    const swap = (side: string) => (side === oldAccount ? account : side);
    const postingDate = new Date(`${date}T00:00:00Z`);

    const label = await this.labelOf(row.accrualKindId);
    await this.prisma.$transaction([
      this.prisma.bankTransaction.update({
        where: { id: row.id },
        data: {
          statementId,
          postingDate,
          name: party,
          ruleName: party,
          amount: amount.toFixed(2),
          offsetAccount: category,
          ...entryFor(amount, account, category, type),
          ...(dto.description !== undefined && {
            description:
              dto.description || defaultDescription({ type, party, label }),
          }),
          ...(dto.docNumber !== undefined && {
            docNumber: dto.docNumber || null,
          }),
          ...(dto.dueDate !== undefined && {
            dueDate: dto.dueDate ? new Date(`${dto.dueDate}T00:00:00Z`) : null,
          }),
        },
      }),
      // Its splits stay on it: same statement and date, the account swapped on their side.
      ...family.map((s) =>
        this.prisma.bankTransaction.update({
          where: { id: s.id },
          data: {
            statementId,
            postingDate,
            debitAccount: swap(s.debitAccount),
            creditAccount: swap(s.creditAccount),
            ...(s.name === oldParty && party !== oldParty && { name: party }),
          },
        }),
      ),
    ]);
    if (statementId !== row.statementId) {
      await this.refreshStatement(statementId);
      await this.refreshStatement(row.statementId);
    }
  }

  async remove(scope: BookScope, id: number): Promise<void> {
    const row = await this.find(scope, id);
    // The FK cascades to its splits, their columns and taxes.
    await this.prisma.bankTransaction.delete({ where: { id: row.id } });
    await this.refreshStatement(row.statementId);
  }

  private async find(scope: BookScope, id: number) {
    const row = await this.prisma.bankTransaction.findFirst({
      where: {
        id,
        ...scopeWhere(scope),
        splitOfId: null,
        accrualType: { not: null },
        statement: DONE_STATEMENT,
      },
    });
    if (!row) throw new NotFoundException('Accrual not found');
    return row;
  }

  private async labelOf(kindId: number | null): Promise<string | undefined> {
    if (kindId === null) return undefined;
    const kind = await this.prisma.accrualKind.findUnique({
      where: { id: kindId },
      select: { name: true },
    });
    return kind?.name;
  }

  private party(raw: string): string {
    const party = cleanName(raw);
    if (!party) throw new BadRequestException('Who is it for?');
    return party;
  }

  /** The ACCRUAL month statement of this account — found, or made. */
  private async statementFor(
    scope: BookScope,
    type: AccrualType,
    account: string,
    date: string,
  ): Promise<number> {
    const { start, end } = monthBounds(date);
    const periodStart = new Date(`${start}T00:00:00Z`);
    const found = await this.prisma.bankStatement.findFirst({
      where: {
        ...scopeWhere(scope),
        source: ACCRUAL_SOURCE,
        accountName: account,
        periodStart,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (found) return found.id;
    const made = await this.prisma.bankStatement.create({
      data: {
        ...scopeWhere(scope),
        filename: `${account} · ${monthLabel(start)}`.slice(0, 191),
        storageKey: '',
        sizeBytes: 0,
        source: ACCRUAL_SOURCE,
        status: StatementStatus.DONE,
        verification: 'UNVERIFIED',
        accountName: account,
        accountNameByCustomer: account,
        accountKind: isIncoming(type) ? 'RECEIVABLE' : 'PAYABLE',
        periodStart,
        periodEnd: new Date(`${end}T00:00:00Z`),
        processedAt: new Date(),
      },
      select: { id: true },
    });
    return made.id;
  }

  /** Its row count kept right; an empty month is soft-deleted. */
  private async refreshStatement(statementId: number): Promise<void> {
    const count = await this.prisma.bankTransaction.count({
      where: { statementId, splitOfId: null },
    });
    await this.prisma.bankStatement.update({
      where: { id: statementId },
      data: count
        ? { transactionCount: count }
        : { transactionCount: 0, deletedAt: new Date() },
    });
  }
}

const LABELS: Record<AccrualType, string> = {
  INVOICE: 'Invoice',
  ESTIMATE: 'Estimate',
  BILL: 'Bill',
  PURCHASE_ORDER: 'Purchase order',
};

/** "Invoice #1024 - Acme" when the customer typed no description; a kind's own name first. */
function defaultDescription(a: {
  type: AccrualType;
  party: string;
  docNumber?: string;
  label?: string;
}): string {
  const no = a.docNumber?.trim() ? ` #${a.docNumber.trim()}` : '';
  return `${a.label ?? LABELS[a.type]}${no} - ${a.party.trim()}`.slice(0, 512);
}

/** Today in Toronto, YYYY-MM-DD. */
const today = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
