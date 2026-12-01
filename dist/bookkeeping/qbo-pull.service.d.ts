import { PrismaService } from '../prisma/prisma.service';
import { QuickBooksSyncService } from '../quickbooks-sync/quickbooks-sync.service';
import { NameMemoryService } from './name-memory.service';
import { QboImportService } from './qbo-import.service';
import { type BookScope } from './scope';
import { SubNamesService } from './sub-names.service';
export interface PullResult {
    transactions: number;
    created: number;
    updated: number;
    linked: number;
    unchanged: number;
    deleted: number;
    grouped: number;
    merged: number;
    errors: string[];
}
export declare class QboPullService {
    private readonly prisma;
    private readonly imports;
    private readonly names;
    private readonly subNames;
    private readonly qbo;
    private readonly logger;
    private readonly running;
    constructor(prisma: PrismaService, imports: QboImportService, names: NameMemoryService, subNames: SubNamesService, qbo: QuickBooksSyncService);
    pull(scope: BookScope, input: {
        since?: unknown;
        txns?: unknown;
    }): Promise<PullResult>;
    private run;
    private planPayees;
    private updateRow;
    private qboFields;
    private createRows;
    private writeSplits;
    private deleteGone;
    private recount;
}
