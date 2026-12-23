import type { QboBankAccount } from '../quickbooks-sync/qbo-bank-match.util';
export interface ChoiceAccount {
    id: number;
    name: string;
    kind: string;
    qboAccountId: string | null;
}
export interface QboChoice {
    id: number;
    qboAccountId?: string | null;
    qboCreate?: {
        name: string;
        type: 'Bank' | 'Credit Card';
    };
    moveSent?: boolean;
}
export declare const qboTypeForKind: (kind: string) => "Bank" | "Credit Card";
export declare function changedChoices(own: readonly ChoiceAccount[], choices: readonly QboChoice[]): QboChoice[];
export declare function qboChoiceProblem(own: readonly ChoiceAccount[], choices: readonly QboChoice[], live: readonly QboBankAccount[], usedElsewhere: ReadonlyMap<string, string>): string | null;
