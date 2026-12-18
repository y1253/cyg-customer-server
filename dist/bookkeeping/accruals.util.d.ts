import { AccrualType } from '@prisma/client';
export declare const RECORD_ONLY: AccrualType[];
export declare const isRecordOnly: (t: AccrualType | null | undefined) => boolean;
export declare const isIncoming: (t: AccrualType) => boolean;
export declare function accrualAccount(type: AccrualType, party: string): string;
export declare function accrualAmount(type: AccrualType, amount: number): number;
export declare function entryFor(amount: number, bankAccount: string, offsetAccount: string, accrualType?: AccrualType | null): {
    debitAccount: string;
    creditAccount: string;
};
export declare function bankSideOf(amount: number, debitAccount: string, creditAccount: string, accrualType?: AccrualType | null): string;
export declare function grownTotal(type: AccrualType, amount: number, lines: number[]): number | null;
export declare const POSTS_WHERE: {
    OR: ({
        accrualType: null;
    } | {
        accrualType: {
            notIn: import("@prisma/client").$Enums.AccrualType[];
        };
    })[];
};
