import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateCustomerLocationDto } from './dto/create-customer-location.dto';

/** At most one row per customer this often — a client bug or a script cannot flood the table. */
export const LOCATION_MIN_GAP_MS = 60_000;

/**
 * 2026-12-20: where the customer's browser said they were, asked once after each sign-in.
 * History only (`CustomerLocation`), never updated; staff read it, the AI does not.
 */
@Injectable()
export class CustomerLocationService {
  constructor(private readonly prisma: PrismaService) {}

  /** Saves one report. Returns false when one was saved less than a minute ago (nothing written). */
  async create(
    customerId: number,
    dto: CreateCustomerLocationDto,
    ip: string | undefined,
    userAgent: string | undefined,
  ): Promise<boolean> {
    const recent = await this.prisma.customerLocation.findFirst({
      where: {
        customerId,
        createdAt: { gt: new Date(Date.now() - LOCATION_MIN_GAP_MS) },
      },
      select: { id: true },
    });
    if (recent) return false;
    await this.prisma.customerLocation.create({
      data: {
        customerId,
        latitude: dto.latitude,
        longitude: dto.longitude,
        accuracy: dto.accuracy ?? null,
        ip: ip ? ip.slice(0, 64) : null,
        userAgent: userAgent ? userAgent.slice(0, 512) : null,
      },
    });
    return true;
  }
}
