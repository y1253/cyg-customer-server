import type { PrismaService } from '../prisma/prisma.service';
export type QboPushState = 'OFF' | 'ON' | 'RECONNECT';
export declare function qboPushState(prisma: PrismaService, companyId: number | null | undefined): Promise<QboPushState>;
export declare function qboConnected(prisma: PrismaService, companyId: number | null | undefined): Promise<boolean>;
