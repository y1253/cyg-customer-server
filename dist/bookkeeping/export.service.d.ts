import { PrismaService } from '../prisma/prisma.service';
import { FxService } from './fx.service';
import { CustomColumnsService } from './custom-columns.service';
import { type BookScope } from './scope';
export interface LedgerExportRow {
    id: number | null;
    rowId?: number;
    pendingDate: Date | null;
    postingDate: Date | null;
    name: string;
    description: string;
    product?: string;
    amount: number;
    debitAccount: string;
    creditAccount: string;
    statement: string;
    tax?: boolean;
    split?: boolean;
    recordOnly?: boolean;
    statementId?: number;
    currency?: string;
    fxRate?: number | null;
    homeAmount?: number;
}
export interface ExportCustomColumns {
    headers: string[];
    cells: Map<number, string[]>;
    types?: string[];
}
export declare function excelCustomCell(type: string | undefined, value: string): string | Date;
export declare function netOf(rows: Array<{
    amount: number;
    recordOnly?: boolean;
}>): number;
export declare class LedgerExportService {
    private readonly prisma;
    private readonly fx;
    private readonly customColumns?;
    constructor(prisma: PrismaService, fx: FxService, customColumns?: CustomColumnsService | undefined);
    customFor(scope: BookScope): Promise<ExportCustomColumns | undefined>;
    rowsFor(scope: BookScope): Promise<LedgerExportRow[]>;
    excel(rows: LedgerExportRow[], customerName: string, custom?: ExportCustomColumns): Promise<Buffer>;
    pdf(rows: LedgerExportRow[], customerName: string, custom?: ExportCustomColumns): Promise<Buffer>;
}
