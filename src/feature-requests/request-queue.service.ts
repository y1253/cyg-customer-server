import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { queueOrder, QUEUED_STATUSES } from './request-queue.util';

/**
 * step8 (2026-12-10): keeps `RequestQueue.position` true. The internal API has a copy (pins,
 * status changes); both take one MySQL lock so two recomputes never interleave.
 */
@Injectable()
export class RequestQueueService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RequestQueueService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Positions written by the step8 migration are 0 — the first start fills them. */
  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => void this.recompute(), 20_000).unref();
  }

  /** Puts an open request in the queue (no-op when it already has a live row). */
  async enqueue(requestId: number, type: string): Promise<void> {
    const live = await this.prisma.requestQueue.findFirst({
      where: { featureRequestId: requestId, deletedAt: null },
      select: { id: true },
    });
    if (!live)
      await this.prisma.requestQueue.create({
        data: { featureRequestId: requestId, type },
      });
  }

  /** Rewrites every live row's position. Never throws. */
  async recompute(): Promise<void> {
    try {
      await this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT GET_LOCK('cyg_request_queue', 10)`;
          try {
            await recomputeIn(tx);
          } finally {
            await tx.$queryRaw`SELECT RELEASE_LOCK('cyg_request_queue')`;
          }
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      this.logger.warn(
        `queue not recomputed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

/** The work of `recompute`, on one connection. */
async function recomputeIn(tx: Prisma.TransactionClient): Promise<void> {
  const rows = await tx.requestQueue.findMany({
    where: {
      deletedAt: null,
      featureRequest: { status: { in: [...QUEUED_STATUSES] } },
    },
    select: {
      id: true,
      position: true,
      pinnedPosition: true,
      featureRequest: {
        select: {
          type: true,
          createdAt: true,
          _count: { select: { customers: true } },
        },
      },
    },
  });
  const order = queueOrder(
    rows.map((r) => ({
      id: r.id,
      type: r.featureRequest.type,
      people: r.featureRequest._count.customers,
      createdAt: r.featureRequest.createdAt,
      pinnedPosition: r.pinnedPosition,
    })),
  );
  const current = new Map(rows.map((r) => [r.id, r.position]));
  for (const [i, id] of order.entries()) {
    if (current.get(id) !== i + 1)
      await tx.requestQueue.update({
        where: { id },
        data: { position: i + 1 },
      });
  }
}
