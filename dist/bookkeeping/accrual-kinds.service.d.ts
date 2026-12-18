import { AccrualType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { type BookScope } from './scope';
export interface AccrualKindView {
    id: number;
    name: string;
    baseType: AccrualType;
}
export declare function baseTypeOf(incoming: boolean, posts: boolean): AccrualType;
export declare class AccrualKindsService {
    private readonly prisma;
    constructor(prisma: PrismaService);
    list(scope: BookScope): Promise<AccrualKindView[]>;
    create(scope: BookScope, input: {
        name: string;
        incoming: boolean;
        posts: boolean;
    }): Promise<AccrualKindView>;
    rename(scope: BookScope, id: number, raw: string): Promise<void>;
    remove(scope: BookScope, id: number): Promise<void>;
    find(scope: BookScope, id: number): Promise<AccrualKindView>;
    private freeName;
}
