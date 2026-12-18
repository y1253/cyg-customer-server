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
import { qboConnected } from '../quickbooks-sync/qbo-push-state';
import { refuseQboGroupChange } from './qbo-group-lock';
import type { NameFieldDto } from './dto/agency.dto';
import { bankSideOf, entryFor } from './accruals.util';
import { NameMemoryService } from './name-memory.service';
import { cleanName, nameKey } from './name-memory.util';
import { UNCLARIFIED_NAME } from './reports.util';
import { scopeWhere, type BookScope } from './scope';
import { remainderOf, splitTotals } from './splits.util';
import { splitLabelOf, splitSubNameOf, subNameOf } from './sub-names.util';
import {
  copyParentPicks,
  deleteSubName,
  ensureSubName,
  ledgerNameId,
  syncParentSubNames,
} from './sub-name-parents';
import {
  cleanNameFields,
  parseNameFields,
  TaxService,
  type NameField,
} from './tax.service';
import { nameTaxKey } from './tax.util';

/** A sub-name as the Names tab shows it under its parent. */
export interface SubNameView {
  id: number;
  /** The parent name, as its `LedgerName` spells it. */
  parent: string;
  /** "Walmart - Maintenance". */
  name: string;
  category: string;
  rows: number;
  /**
   * step9 (2026-11-15): Σ of its money, in the bank's sign — a row its own share (a split its
   * amount, a transaction what its splits leave).
   */
  total: number;
  /**
   * step9 part 3 (2026-11-15): every setting a name has. `group` null = the parent's;
   * `renamed` = the customer named it (a category change keeps the name); `ownAgencies` =
   * split by `agencyIds` (its own split rules, step9 part 4), else by the parent's.
   */
  group: string | null;
  fields: NameField[];
  renamed: boolean;
  ownAgencies: boolean;
  agencyIds: number[];
  /** step9 (2026-11-19): its pick is one rule of a split group taken on its own. */
  agencyAlone: boolean;
  /**
   * step9 (2026-11-17): it holds a split rule's splits ("Walmart - GST"). step9 (2026-11-18):
   * informational only — it merges like any sub-name.
   */
  fromRule: boolean;
  /**
   * step11 part 6: the QuickBooks payee type it is pushed as (its own link, else its
   * parent's) and whether that fixes its group (the company's push is on).
   */
  qboType: string | null;
  groupLocked: boolean;
}

/** step9 part 3: what `PATCH sub-names/:id/settings` may change (absent = unchanged). */
export interface SubNameSettings {
  /** '' = back to "<parent> - <category>". */
  name?: string;
  group?: string | null;
  fields?: NameFieldDto[];
  /** null = follow the parent's split rules again; [] = none. */
  agencyIds?: number[] | null;
  /** step9 (2026-11-19): `agencyIds` is one rule of a group picked on its own. */
  alone?: boolean;
}

/**
 * step2 (2026-11-15): sub-names. A split the customer moves to another category "only for
 * this" keeps its parent's `name` (so the Names tab, the reports and the chart of accounts
 * still count it under that name) and points at a `SubName` — "<name> - <category>" — whose
 * category it takes. One sub-name per (name, category) in a book; changing a sub-name's
 * category moves every row of it, removing it puts them back in the name's category.
 * step9 (2026-11-15): the transaction a sub-named split came from gets its own sub-name,
 * "<name> - <its category>" (`syncParentSubNames`), so the Names tab lists every part of it.
 */
@Injectable()
export class SubNamesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SubNamesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly names: NameMemoryService,
    private readonly accounts: CustomerAccountsService,
    private readonly tax: TaxService,
  ) {}

  /**
   * step9: transactions split before their own sub-name existed get it — 70 s after start,
   * every book with a split or a sub-name (idempotent: nothing changes once they have it).
   * step9 (2026-11-17, second request): and every row of a wrapper name its category's
   * sub-name (`fileUnderSubNames`), and a sub-name that followed its parent's split rules
   * gets its own copy of them (`adoptParentPicks`).
   */
  onApplicationBootstrap(): void {
    setTimeout(() => void this.backfillParents(), 70_000).unref();
  }

  async backfillParents(): Promise<void> {
    try {
      const [split, named] = await Promise.all([
        this.prisma.bankTransaction.groupBy({
          by: ['customerId', 'bookId', 'companyId'],
          where: { splitOfId: { not: null }, splitRuleId: null },
        }),
        this.prisma.subName.groupBy({
          by: ['customerId', 'bookId', 'companyId'],
        }),
      ]);
      const books = new Map(
        [...split, ...named].map((b) => [b.bookId, b] as const),
      );
      let changed = 0;
      for (const b of books.values()) {
        await this.adoptParentPicks(b);
        changed += await syncParentSubNames(this.prisma, b);
      }
      if (changed) {
        this.logger.log(`filed ${changed} row(s) under their sub-name`);
      }
    } catch (err) {
      this.logger.warn(
        `parent sub-names not synced: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * step9 (2026-11-17, second request): a sub-name made before sub-names had their own split
   * rules (`ownAgencies` false = followed its parent's) gets a copy of its parent's picks —
   * the parent is a wrapper now, with no settings of its own. A split rule's own sub-name
   * (only rule splits under it) takes none.
   */
  private async adoptParentPicks(scope: BookScope): Promise<void> {
    const subs = await this.prisma.subName.findMany({
      where: { bookId: scope.bookId, ownAgencies: false },
      select: { id: true, nameId: true, name: true },
    });
    for (const s of subs) {
      const hand = await this.prisma.bankTransaction.count({
        where: { bookId: scope.bookId, subNameId: s.id, splitRuleId: null },
      });
      const parent = hand ? await this.parentName(s.nameId) : null;
      if (parent) await copyParentPicks(this.prisma, scope, parent, s.name);
      await this.prisma.subName.update({
        where: { id: s.id },
        data: { ownAgencies: true },
      });
    }
  }

  /** The sub-name of `parent` in `category`, made (with the parent's `LedgerName`) if new. */
  async ensure(
    scope: BookScope,
    parent: string,
    category: string,
  ): Promise<{ id: number; name: string }> {
    return ensureSubName(this.prisma, scope, parent, category);
  }

  /** The parent name of a sub-name of the book (null = no such sub-name). */
  async parentOfSubName(scope: BookScope, id: number): Promise<string | null> {
    const sub = await this.prisma.subName.findFirst({
      where: { id, bookId: scope.bookId },
      select: { nameId: true },
    });
    return sub ? this.parentName(sub.nameId) : null;
  }

  /** Every sub-name of the book with its parent, how many rows it has and its total. */
  async list(scope: BookScope): Promise<SubNameView[]> {
    const subs = await this.prisma.subName.findMany({
      where: { bookId: scope.bookId },
      orderBy: { name: 'asc' },
    });
    if (!subs.length) return [];
    const [parents, counts, ruled] = await Promise.all([
      this.prisma.ledgerName.findMany({
        where: { id: { in: [...new Set(subs.map((s) => s.nameId))] } },
        select: { id: true, name: true, qboType: true },
      }),
      this.prisma.bankTransaction.groupBy({
        by: ['subNameId'],
        where: {
          ...scopeWhere(scope),
          subNameId: { in: subs.map((s) => s.id) },
          statement: { deletedAt: null },
        },
        _count: { _all: true },
      }),
      this.prisma.bankTransaction.groupBy({
        by: ['subNameId'],
        where: {
          bookId: scope.bookId,
          subNameId: { in: subs.map((s) => s.id) },
          splitRuleId: { not: null },
        },
      }),
    ]);
    const fromRule = new Set(ruled.map((r) => r.subNameId));
    const parentOf = new Map(parents.map((p) => [p.id, p.name]));
    const parentQbo = new Map(parents.map((p) => [p.id, p.qboType]));
    const connected = await qboConnected(this.prisma, scope.companyId);
    const rowsOf = new Map(counts.map((c) => [c.subNameId, c._count._all]));
    const picks = await this.prisma.ledgerNameAgency.findMany({
      where: { ...scopeWhere(scope), agency: { deletedAt: null } },
      select: { name: true, agencyId: true, alone: true },
      orderBy: { agencyId: 'asc' },
    });
    const picksOf = (name: string) =>
      picks
        .filter((p) => nameTaxKey(p.name) === nameTaxKey(name))
        .map((p) => p.agencyId);
    const aloneOf = (name: string) =>
      picks.some((p) => p.alone && nameTaxKey(p.name) === nameTaxKey(name));
    const rowTotals = await this.rowTotals(
      scope,
      subs.map((s) => s.id),
    );
    return subs.flatMap((s) => {
      const parent = parentOf.get(s.nameId);
      return parent
        ? [
            {
              id: s.id,
              parent,
              name: s.name,
              category: s.category,
              rows: rowsOf.get(s.id) ?? 0,
              total: (rowTotals.get(s.id) ?? 0) / 100,
              group: s.group,
              fields: parseNameFields(s.fields),
              renamed: s.renamed,
              ownAgencies: s.ownAgencies,
              agencyIds: s.ownAgencies ? picksOf(s.name) : [],
              agencyAlone: s.ownAgencies && aloneOf(s.name),
              fromRule: fromRule.has(s.id),
              qboType: s.qboType ?? parentQbo.get(s.nameId) ?? null,
              groupLocked:
                connected && !!(s.qboType ?? parentQbo.get(s.nameId)),
            },
          ]
        : [];
    });
  }

  /**
   * Per sub-name: Σ of its rows' own shares in cents — a split its amount, a transaction
   * what its splits leave (`remainderOf`, the Names tab's rule) — so nothing counts twice.
   */
  private async rowTotals(
    scope: BookScope,
    ids: number[],
  ): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    if (!ids.length) return out;
    const read = { deletedAt: null, status: StatementStatus.DONE };
    const rows = await this.prisma.bankTransaction.findMany({
      where: { ...scopeWhere(scope), subNameId: { in: ids }, statement: read },
      select: { id: true, amount: true, splitOfId: true, subNameId: true },
    });
    const parentIds = rows.filter((r) => r.splitOfId === null).map((r) => r.id);
    const splits = parentIds.length
      ? await this.prisma.bankTransaction.findMany({
          where: { ...scopeWhere(scope), splitOfId: { in: parentIds } },
          select: { amount: true, splitOfId: true },
        })
      : [];
    const totals = splitTotals(
      splits.map((r) => ({ splitOfId: r.splitOfId, amount: Number(r.amount) })),
    );
    for (const r of rows) {
      const cents = Math.round(
        remainderOf({ ...r, amount: Number(r.amount) }, totals) * 100,
      );
      out.set(r.subNameId!, (out.get(r.subNameId!) ?? 0) + cents);
    }
    return out;
  }

  /**
   * A sub-name's category: renamed to "<parent> - <category>" and every row of it moves.
   * Another sub-name of the parent already in that category → the rows join it. step9
   * (2026-11-17, second request): the parent's own category no longer removes it — every row
   * of a wrapper name sits under a sub-name.
   */
  async setCategory(
    scope: BookScope,
    id: number,
    rawCategory: string,
  ): Promise<void> {
    const sub = await this.get(scope, id);
    const category = await this.accounts.validCategory(scope, rawCategory);
    const parent = await this.parentName(sub.nameId);
    const other = await this.prisma.subName.findFirst({
      where: {
        bookId: scope.bookId,
        nameId: sub.nameId,
        category,
        // step12: a one-time split's sub-name joins only one of the same split group / rule.
        splitKey: sub.splitKey,
        id: { not: id },
      },
      select: { id: true },
    });
    const target = other?.id ?? id;
    if (!other) {
      // step9 part 3: a name the customer gave it stays; its settings follow a new one.
      const name =
        parent && !sub.renamed
          ? sub.splitKey
            ? splitSubNameOf(
                parent,
                category,
                splitLabelOf(sub.name, parent, sub.category),
              )
            : subNameOf(parent, category)
          : sub.name;
      await this.prisma.subName.update({
        where: { id },
        data: { category, name },
      });
      await this.tax.moveSubNameKeys(scope, sub.name, name);
    }
    await this.moveRows(scope, id, target, category);
    if (other) {
      // Joining another sub-name: its own settings win; this one's fill what it lacks.
      const into = await this.get(scope, other.id);
      await this.prisma.subName.update({
        where: { id: into.id },
        data: {
          ...(!into.group && sub.group && { group: sub.group }),
          ...(into.fields == null &&
            sub.fields != null && {
              fields: sub.fields as Prisma.InputJsonValue,
            }),
        },
      });
      await this.tax.moveSubNameKeys(scope, sub.name, into.name);
      await this.prisma.subName.delete({ where: { id } });
    }
    await syncParentSubNames(this.prisma, scope);
  }

  /**
   * step9 part 3 (user: "a subname should have all the settings like a regular name has"):
   * its own name, group, profile and split rules (step9 part 4: a rule given to it splits
   * its rows once, now). Its folder is keyed by its name like a name's (files / folders
   * follow a rename).
   */
  async setSettings(
    scope: BookScope,
    id: number,
    input: SubNameSettings,
  ): Promise<void> {
    const sub = await this.get(scope, id);
    const parent = await this.parentName(sub.nameId);
    let name = sub.name;
    const data: Prisma.SubNameUpdateInput = {};
    if (input.name !== undefined) {
      const auto = subNameOf(parent ?? sub.name, sub.category);
      const typed = input.name.replace(/\s+/g, ' ').trim().slice(0, 191);
      name = typed || auto;
      if (nameKey(name) !== nameKey(sub.name))
        await this.refuseTaken(scope, name, id);
      data.name = name;
      data.renamed = nameKey(name) !== nameKey(auto);
    }
    if (input.group !== undefined) {
      await this.tax.checkGroup(scope, input.group);
      // step11 part 6: a sub-name linked to a QuickBooks payee keeps QuickBooks' group.
      await refuseQboGroupChange(
        this.prisma,
        scope,
        { subNameId: id },
        sub.group,
        input.group,
      );
      data.group = input.group;
    }
    if (input.fields !== undefined) data.fields = cleanNameFields(input.fields);
    if (input.agencyIds !== undefined)
      data.ownAgencies = input.agencyIds !== null;
    await this.prisma.subName.update({ where: { id }, data });
    if (name !== sub.name)
      await this.tax.moveSubNameKeys(scope, sub.name, name);
    if (input.agencyIds !== undefined)
      await this.tax.writePicks(
        scope,
        name,
        input.agencyIds ?? [],
        input.alone === true,
      );
  }

  /** A sub-name's own name may not be another name's or sub-name's of the book. */
  private async refuseTaken(
    scope: BookScope,
    name: string,
    id: number,
  ): Promise<void> {
    // MySQL compares names case-insensitively.
    const [asName, asSub] = await Promise.all([
      this.prisma.ledgerName.findFirst({
        where: { ...scopeWhere(scope), name },
        select: { id: true },
      }),
      this.prisma.subName.findFirst({
        where: { bookId: scope.bookId, name, id: { not: id } },
        select: { id: true },
      }),
    ]);
    const used =
      asName ||
      asSub ||
      (await this.prisma.bankTransaction.findFirst({
        where: { ...scopeWhere(scope), name },
        select: { id: true },
      }));
    if (used)
      throw new BadRequestException(
        `“${name}” is already a name — pick another`,
      );
  }

  /**
   * Remove a sub-name: its rows go back to the parent name's category. step9 (2026-11-17,
   * second request): only its parent's LAST sub-name, and only while no transaction of the
   * parent is split (a split names its transaction) — the parent is a regular name again.
   * Otherwise its category joins it to another sub-name.
   */
  async remove(scope: BookScope, id: number): Promise<void> {
    const sub = await this.get(scope, id);
    const parent = await this.parentName(sub.nameId);
    const others = await this.prisma.subName.count({
      where: { bookId: scope.bookId, nameId: sub.nameId, id: { not: id } },
    });
    if (others)
      throw new BadRequestException(
        'Change its category to join another sub-name — every row of the name stays under one',
      );
    const split = parent
      ? await this.prisma.bankTransaction.count({
          where: {
            ...scopeWhere(scope),
            name: parent,
            splitOfId: null,
            splits: { some: { splitRuleId: null } },
          },
        })
      : 0;
    if (split)
      throw new BadRequestException(
        `“${parent}” has split transactions — they keep it under sub-names`,
      );
    const category =
      (parent && (await this.names.categoryOfName(scope, parent))) ??
      sub.category;
    await this.moveRows(scope, id, null, category);
    await deleteSubName(this.prisma, id);
    await syncParentSubNames(this.prisma, scope);
  }

  /**
   * step9 (2026-11-17, third request): a sub-name works like a name on the Names tab — drag
   * a name or sub-name onto a name or sub-name — `NameMemoryService` (`mergeNames`,
   * `mergeIntoSubName`, `mergeSubName`).
   */
  async merge(
    scope: BookScope,
    input: {
      from?: string;
      fromSubNameId?: number;
      into?: string;
      intoSubNameId?: number;
    },
  ): Promise<void> {
    const fromSub = input.fromSubNameId ?? null;
    const intoSub = input.intoSubNameId ?? null;
    if (
      (input.from == null) === (fromSub == null) ||
      (input.into == null) === (intoSub == null)
    )
      throw new BadRequestException(
        'Pick one name or sub-name, and the one to merge it into',
      );
    // 2026-11-27 (user: "it's not possible to drag one name into another"): almost every
    // name is a wrapper since split rules give it sub-names — a wrapper merges sub by sub.
    if (fromSub == null && (await this.names.isWrapper(scope, input.from!)))
      return this.mergeWrapper(scope, input.from!, {
        name: input.into,
        subNameId: intoSub ?? undefined,
      });
    if (fromSub == null && intoSub == null)
      return this.names.mergeNames(scope, input.from!, input.into!);
    if (fromSub == null)
      return this.names.mergeIntoSubName(scope, input.from!, intoSub!);
    // step9 (2026-11-18, part 2): onto a sub-name of the SAME name too — the dropped-on
    // sub-name by id (a lookup by category could miss and leave the dragged one standing).
    return this.names.mergeSubName(scope, fromSub, {
      name: input.into,
      subNameId: intoSub ?? undefined,
    });
  }

  /**
   * 2026-11-27: a WRAPPER name (one with sub-names) dropped on a name or a sub-name. Onto a
   * sub-name, every one of its sub-names merges into it. Onto a name, each sub-name goes to
   * the target's sub-name of the same category (and split rule) when it has one, else moves
   * under the target with its own category (`setParent` — a plain target becomes a wrapper),
   * so no split is re-filed under another category. Then the emptied name merges as usual:
   * its rules, files, profile and folder go to the target, and it is removed.
   */
  private async mergeWrapper(
    scope: BookScope,
    rawFrom: string,
    into: { name?: string; subNameId?: number },
  ): Promise<void> {
    const from = cleanName(rawFrom);
    if (!from) throw new BadRequestException('Pick two names.');
    const fromId = await ledgerNameId(this.prisma, scope, from);
    const subs = await this.prisma.subName.findMany({
      where: { bookId: scope.bookId, nameId: fromId },
      orderBy: { id: 'asc' },
    });
    if (into.subNameId != null) {
      const target = await this.get(scope, into.subNameId);
      if (subs.some((s) => s.id === target.id))
        throw new BadRequestException(
          `It is already under “${from}” — drop it on another name.`,
        );
      for (const sub of subs)
        await this.names.mergeSubName(scope, sub.id, {
          subNameId: target.id,
        });
      return this.names.mergeIntoSubName(scope, from, target.id);
    }
    const target = cleanName(into.name);
    if (!target) throw new BadRequestException('Pick a name to merge it into.');
    if (nameKey(target) === nameKey(from))
      throw new BadRequestException('That is the same name.');
    if (nameKey(target) === nameKey(UNCLARIFIED_NAME))
      throw new BadRequestException(
        '"Unclarified name" cannot be merged — give its rows a name instead.',
      );
    if (
      await this.prisma.subName.findFirst({
        where: { bookId: scope.bookId, name: target },
        select: { id: true },
      })
    )
      throw new BadRequestException(
        `"${target}" is a sub-name — drop it on a name instead.`,
      );
    const agencies = await this.prisma.taxAgency.findMany({
      where: { ...scopeWhere(scope), deletedAt: null },
      select: { name: true },
    });
    if (agencies.some((a) => nameKey(a.name) === nameKey(target)))
      throw new BadRequestException(
        `"${target}" is a split rule — split rules cannot be merged.`,
      );
    const targetId = await ledgerNameId(this.prisma, scope, target);
    for (const sub of subs) {
      const same = await this.prisma.subName.findFirst({
        where: {
          bookId: scope.bookId,
          nameId: targetId,
          category: sub.category,
          splitKey: sub.splitKey,
        },
        select: { id: true },
      });
      if (same)
        await this.names.mergeSubName(scope, sub.id, { subNameId: same.id });
      else await this.setParent(scope, sub.id, target);
    }
    await this.names.mergeNames(scope, from, target);
  }

  /**
   * step9 (2026-11-23, user: "the user can change the parent of a sub"): a sub-name dropped on
   * a name and kept as a sub-name — it moves under that name with its rows, category, rules,
   * split rules, files and profile; only `nameId` (and the name made from it) changes. A
   * target that already has a sub-name of this category keeps it: this one stays separate
   * ("Target - Office - Walmart", `splitKey` `m<id>`). A target with no sub-names becomes a
   * wrapper (`fileUnderSubNames` files its own rows).
   */
  async setParent(
    scope: BookScope,
    id: number,
    rawParent: string,
  ): Promise<void> {
    const sub = await this.get(scope, id);
    const oldParent = await this.parentName(sub.nameId);
    const parent = cleanName(rawParent);
    if (!parent) throw new BadRequestException('Pick a name to move it under.');
    if (nameKey(parent) === nameKey(UNCLARIFIED_NAME))
      throw new BadRequestException(
        '"Unclarified name" cannot have sub-names — give its rows a name instead.',
      );
    if (oldParent && nameKey(parent) === nameKey(oldParent))
      throw new BadRequestException(`It is already under “${oldParent}”.`);
    if (nameKey(parent) === nameKey(sub.name))
      throw new BadRequestException('A sub-name cannot go under itself.');
    const agencies = await this.prisma.taxAgency.findMany({
      where: { ...scopeWhere(scope), deletedAt: null },
      select: { name: true },
    });
    if (agencies.some((a) => nameKey(a.name) === nameKey(parent)))
      throw new BadRequestException(
        `"${parent}" is a split rule — it cannot have sub-names.`,
      );
    if (
      await this.prisma.subName.findFirst({
        where: { bookId: scope.bookId, name: parent },
        select: { id: true },
      })
    )
      throw new BadRequestException(
        `"${parent}" is a sub-name — drop it on a name instead.`,
      );

    const nameId = await ledgerNameId(this.prisma, scope, parent);
    const clash = await this.prisma.subName.findFirst({
      where: {
        bookId: scope.bookId,
        nameId,
        category: sub.category,
        splitKey: sub.splitKey,
        id: { not: id },
      },
      select: { id: true },
    });
    const splitKey = clash ? `m${id}` : sub.splitKey;
    const name = sub.renamed
      ? sub.name
      : clash
        ? splitSubNameOf(parent, sub.category, oldParent ?? sub.name)
        : sub.splitKey
          ? splitSubNameOf(
              parent,
              sub.category,
              splitLabelOf(sub.name, oldParent ?? '', sub.category),
            )
          : subNameOf(parent, sub.category);
    if (nameKey(name) !== nameKey(sub.name))
      await this.refuseTaken(scope, name, id);
    await this.prisma.subName.update({
      where: { id },
      data: { nameId, name, splitKey },
    });
    if (name !== sub.name)
      await this.tax.moveSubNameKeys(scope, sub.name, name);
    await this.names.reparentSubNameRows(scope, id, parent);
  }

  private async get(scope: BookScope, id: number) {
    const sub = await this.prisma.subName.findFirst({
      where: { id, bookId: scope.bookId, customerId: scope.customerId },
    });
    if (!sub) throw new NotFoundException('Sub-name not found');
    return sub;
  }

  private async parentName(nameId: number): Promise<string | null> {
    const row = await this.prisma.ledgerName.findUnique({
      where: { id: nameId },
      select: { name: true },
    });
    return row?.name ?? null;
  }

  /** Every row of sub-name `from`: to sub-name `to` (null = none) and `category`. */
  private async moveRows(
    scope: BookScope,
    from: number,
    to: number | null,
    category: string,
  ): Promise<void> {
    // step9 (2026-11-17): a description rule that files rows under it follows them.
    await this.prisma.customerNameRule.updateMany({
      where: { ...scopeWhere(scope), subNameId: from },
      data:
        to === null
          ? { subNameId: null, category: null }
          : { subNameId: to, category },
    });
    const rows = await this.prisma.bankTransaction.findMany({
      where: { ...scopeWhere(scope), subNameId: from },
      select: {
        id: true,
        amount: true,
        debitAccount: true,
        creditAccount: true,
        accrualType: true,
        splitOf: {
          select: { amount: true, debitAccount: true, creditAccount: true },
        },
      },
    });
    if (!rows.length) return;
    await this.prisma.$transaction(
      rows.map((r) => {
        // The bank side never changes; only the offset does. A split's sides follow its
        // transaction's sign (it may be $0.00).
        const of = r.splitOf ?? r;
        const amount = Number(of.amount);
        const bank = bankSideOf(
          amount,
          of.debitAccount,
          of.creditAccount,
          r.accrualType,
        );
        return this.prisma.bankTransaction.update({
          where: { id: r.id },
          data: {
            subNameId: to,
            offsetAccount: category,
            ...entryFor(amount, bank, category, r.accrualType),
          },
        });
      }),
    );
  }
}
