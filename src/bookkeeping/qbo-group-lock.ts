import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { qboConnected } from '../quickbooks-sync/qbo-push-state';
import { qboGroupOf } from '../quickbooks-sync/qbo-mapping.util';
import { scopeWhere, type BookScope } from './scope';

/** step11 part 6: what the "Employees" group is called (made when QuickBooks first links an employee). */
export const EMPLOYEES_GROUP = 'Employees';

/**
 * step11 part 6 (2026-11-29): the group key a QuickBooks payee type stands for in this book —
 * Vendor → SUPPLIER, Customer → CUSTOMER, Employee → the book's "Employees" group (made).
 */
export async function groupForQboType(
  prisma: PrismaService,
  scope: BookScope,
  type: string | null,
): Promise<string | null> {
  if (type !== 'Employee') return qboGroupOf(type, '');
  const found = await prisma.customerNameGroup.findFirst({
    where: { ...scopeWhere(scope), deletedAt: null, name: EMPLOYEES_GROUP },
    select: { id: true },
  });
  if (found) return `g${found.id}`;
  const all = await prisma.customerNameGroup.findMany({
    where: { ...scopeWhere(scope), deletedAt: null },
    select: { sortOrder: true },
  });
  const made = await prisma.customerNameGroup.create({
    data: {
      ...scopeWhere(scope),
      name: EMPLOYEES_GROUP,
      sortOrder: all.reduce((n, g) => Math.max(n, g.sortOrder + 1), 0),
    },
  });
  return `g${made.id}`;
}

/**
 * The QuickBooks type that fixes a name's / sub-name's group, or null = editable. Fixed while
 * the company has QuickBooks connected (step8: push on or off) and the name — or for a sub-name, itself,
 * else its parent — is linked to a QuickBooks payee.
 */
export async function qboGroupLock(
  prisma: PrismaService,
  scope: BookScope,
  target: { name: string } | { subNameId: number },
): Promise<string | null> {
  if (!(await qboConnected(prisma, scope.companyId))) return null;
  if ('subNameId' in target) {
    const sub = await prisma.subName.findFirst({
      where: { id: target.subNameId, bookId: scope.bookId },
      select: { qboType: true, nameId: true },
    });
    if (!sub) return null;
    if (sub.qboType) return sub.qboType;
    const parent = await prisma.ledgerName.findFirst({
      where: { id: sub.nameId },
      select: { qboType: true },
    });
    return parent?.qboType ?? null;
  }
  const row = await prisma.ledgerName.findFirst({
    where: { ...scopeWhere(scope), name: target.name },
    select: { qboType: true },
  });
  return row?.qboType ?? null;
}

/** Refuses a group change of a name / sub-name whose group comes from QuickBooks. */
export async function refuseQboGroupChange(
  prisma: PrismaService,
  scope: BookScope,
  target: { name: string } | { subNameId: number },
  current: string | null,
  wanted: string | null,
): Promise<void> {
  if ((current ?? null) === (wanted ?? null)) return;
  const type = await qboGroupLock(prisma, scope, target);
  if (type)
    throw new BadRequestException(
      `Its group comes from QuickBooks (${type}) and can't be changed here.`,
    );
}
