import type { PageReading } from '../statement-extractor';
export interface Word {
    text: string;
    x0: number;
    x1: number;
    y: number;
    size: number;
}
export interface TableStatement {
    pages: PageReading[];
    types: Array<Array<string | null>>;
    rows: number;
}
export declare function parseNumber(text: string): number | null;
export declare function lines(words: readonly Word[]): Word[][];
export declare function accountFromFilename(filename: string): {
    bankName: string;
    accountName: string;
} | null;
export declare function readTableStatement(pages: ReadonlyArray<readonly Word[]>, filename: string): TableStatement | null;
export declare function tableWords(pdf: Buffer): Promise<Word[][] | null>;
