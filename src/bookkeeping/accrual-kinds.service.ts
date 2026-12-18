import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccrualType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { type BookScope, scopeWhere } from './scope';

/** The built-in names a kind may not take (any case) — they would read as two types. */
const BUILT_IN = [
  'invoice',
  'estimate',
  'bill',
  'purchase order',
  'facture',
  'soumission',
  'facture fournisseur',
  'bon de commande',
];

export interface AccrualKindView {
  id: number;
  name: string;
  baseType: AccrualType;
}

/** The built-in type a kind behaves as: money in or out, posts or on record only. */
export function baseTypeOf(incoming: boolean, posts: boolean): AccrualType {
  if (incoming) return posts ? AccrualType.INVOICE : AccrualType.ESTIMATE;
  return posts ? AccrualType.BILL : AccrualType.PURCHASE_ORDER;
}

/**
 * step8 (2026-12-18, request #25): the customer's own accrual types per book ("Credit memo").
 * A kind is a NAME on one of the four built-ins (`baseType`) — posting, reports and totals read
 * the row's `accrualType` as before; only the label shown is the kind's.
 */
@Injectable()
export class AccrualKindsService {
  constructor(private readonly prisma: PrismaService) {}

  list(scope: BookScope): Promise<AccrualKindView[]> {
    return this.prisma.accrualKind.findMany({
      where: { ...scopeWhere(scope), deletedAt: null },
      select: { id: true, name: true, baseType: true },
      orderBy: { name: 'asc' },
    });
  }

  async create(
    scope: BookScope,
    input: { name: string; incoming: boolean; posts: boolean },
  ): Promise<AccrualKindView> {
    const name = await this.freeName(scope, input.name);
    return this.prisma.accrualKind.create({
      data: {
        ...scopeWhere(scope),
        name,
        baseType: baseTypeOf(input.incoming, input.posts),
      },
      select: { id: true, name: true, baseType: true },
    });
  }

  /** Its rows store only the id, so every one of them follows. */
  async rename(scope: BookScope, id: number, raw: string): Promise<void> {
    await this.find(scope, id);
    const name = await this.freeName(scope, raw, id);
    await this.prisma.accrualKind.update({ where: { id }, data: { name } });
  }

  /** Soft: its rows keep their `accrualType` and show the built-in name. */
  async remove(scope: BookScope, id: number): Promise<void> {
    await this.find(scope, id);
    await this.prisma.accrualKind.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  /** One of the book's live kinds — or a 404. */
  async find(scope: BookScope, id: number): Promise<AccrualKindView> {
    const kind = await this.prisma.accrualKind.findFirst({
      where: { id, ...scopeWhere(scope), deletedAt: null },
      select: { id: true, name: true, baseType: true },
    });
    if (!kind) throw new NotFoundException('Accrual type not found');
    return kind;
  }

  private async freeName(
    scope: BookScope,
    raw: string,
    exceptId?: number,
  ): Promise<string> {
    const name = raw.trim().replace(/\s+/g, ' ');
    if (!name) throw new BadRequestException('Give the type a name');
    if (BUILT_IN.includes(name.toLowerCase())) {
      throw new BadRequestException(`“${name}” is already a built-in type`);
    }
    const live = await this.list(scope);
    if (
      live.some(
        (k) => k.id !== exceptId && k.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw new BadRequestException(`You already have a type “${name}”`);
    }
    return name;
  }
}
