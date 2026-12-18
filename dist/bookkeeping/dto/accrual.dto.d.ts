import { AccrualType } from '@prisma/client';
export declare class CreateAccrualDto {
    type: AccrualType;
    kindId?: number;
    party: string;
    date?: string;
    amount?: number;
    category?: string;
    description?: string;
    docNumber?: string;
    dueDate?: string;
}
export declare class EditAccrualDto {
    party?: string;
    date?: string;
    amount?: number;
    category?: string;
    description?: string;
    docNumber?: string;
    dueDate?: string;
}
export declare class CreateAccrualKindDto {
    name: string;
    incoming: boolean;
    posts: boolean;
}
export declare class RenameAccrualKindDto {
    name: string;
}
export declare class DuplicateSplitDto {
    count?: number;
}
