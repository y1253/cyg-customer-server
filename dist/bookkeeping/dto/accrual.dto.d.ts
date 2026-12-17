import { AccrualType } from '@prisma/client';
export declare class CreateAccrualDto {
    type: AccrualType;
    party: string;
    date: string;
    amount: number;
    category: string;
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
