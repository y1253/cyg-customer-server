import type { PrismaService } from '../prisma/prisma.service';
export type QboPushState = 'OFF' | 'ON' | 'RECONNECT';
export declare function qboPushState(prisma: PrismaService, companyId: number | null | undefined): Promise<QboPushState>;
