import { PrismaService } from '../prisma/prisma.service';
import { CustomerAccountsService } from './customer-accounts.service';
import { type BookScope } from './scope';
import { SplitRulesService } from './split-rules.service';
import type { CreateAccrualDto, EditAccrualDto } from './dto/accrual.dto';
export declare class AccrualsService {
    private readonly prisma;
    private readonly accounts;
    private readonly splitRules;
    constructor(prisma: PrismaService, accounts: CustomerAccountsService, splitRules: SplitRulesService);
    create(scope: BookScope, dto: CreateAccrualDto): Promise<{
        id: number;
    }>;
    edit(scope: BookScope, id: number, dto: EditAccrualDto): Promise<void>;
    remove(scope: BookScope, id: number): Promise<void>;
    private find;
    private party;
    private statementFor;
    private refreshStatement;
}
