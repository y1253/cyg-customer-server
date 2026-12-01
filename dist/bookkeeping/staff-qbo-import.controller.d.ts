import { QboImportService, type ImportResult } from './qbo-import.service';
import { QboPullService, type PullResult } from './qbo-pull.service';
import type { ImportAnalysis } from './qbo-import.util';
import { type StaffBook } from './staff-book.guard';
declare class AnalyzeImportDto {
    since?: unknown;
    txns?: unknown;
}
declare class ApplyImportDto {
    plan?: unknown;
}
declare class PullDto {
    since?: unknown;
    txns?: unknown;
}
export declare class StaffQboImportController {
    private readonly imports;
    private readonly pulls;
    constructor(imports: QboImportService, pulls: QboPullService);
    analyze(_companyId: number, staff: StaffBook, dto: AnalyzeImportDto): Promise<ImportAnalysis>;
    apply(_companyId: number, staff: StaffBook, dto: ApplyImportDto): Promise<ImportResult>;
    pull(_companyId: number, staff: StaffBook, dto: PullDto): Promise<PullResult>;
}
export {};
