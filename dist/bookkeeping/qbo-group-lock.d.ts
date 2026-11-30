import type { PrismaService } from '../prisma/prisma.service';
import { type BookScope } from './scope';
export declare const EMPLOYEES_GROUP = "Employees";
export declare function groupForQboType(prisma: PrismaService, scope: BookScope, type: string | null): Promise<string | null>;
export declare function qboGroupLock(prisma: PrismaService, scope: BookScope, target: {
    name: string;
} | {
    subNameId: number;
}): Promise<string | null>;
export declare function refuseQboGroupChange(prisma: PrismaService, scope: BookScope, target: {
    name: string;
} | {
    subNameId: number;
}, current: string | null, wanted: string | null): Promise<void>;
