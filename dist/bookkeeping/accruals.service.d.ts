import { AccrualKindsService } from './accrual-kinds.service';
import { PrismaService } from '../prisma/prisma.service';
import { CustomerAccountsService } from './customer-accounts.service';
import { NameMemoryService } from './name-memory.service';
import { type BookScope } from './scope';
import { SplitRulesService } from './split-rules.service';
import type { CreateAccrualDto, EditAccrualDto } from './dto/accrual.dto';
export declare class AccrualsService {
    private readonly prisma;
    private readonly accounts;
    private readonly splitRules;
    private readonly kinds;
    private readonly names;
    constructor(prisma: PrismaService, accounts: CustomerAccountsService, splitRules: SplitRulesService, kinds: AccrualKindsService, names: NameMemoryService);
    create(scope: BookScope, dto: CreateAccrualDto): Promise<{
        id: number;
    }>;
    edit(scope: BookScope, id: number, dto: EditAccrualDto): Promise<void>;
    remove(scope: BookScope, id: number): Promise<void>;
    private find;
    private labelOf;
    private party;
    private statementFor;
    private refreshStatement;
}
