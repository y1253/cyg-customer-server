import type { Prisma } from '@prisma/client';
import { type BookScope } from '../bookkeeping/scope';
import { TaxService } from '../bookkeeping/tax.service';
import { PrismaService } from '../prisma/prisma.service';
import { qboAccountType, type QboPayeeLink } from './qbo-mapping.util';
import { type QboBankAccount } from './qbo-bank-match.util';
import { type QboPayee } from './qbo-relink.util';
import { QboSystemClient } from './qbo-system.client';
export type QboRenameResult = {
    renamed: true;
} | {
    renamed: false;
    reason: string;
};
export declare const QBO_PULLED_HASH = "pulled";
export declare class QuickBooksSyncService {
    private readonly prisma;
    private readonly client;
    private readonly tax;
    private readonly logger;
    private readonly running;
    private readonly again;
    private readonly timers;
    private sweeping;
    private readonly refused;
    private readonly groupsSynced;
    private readonly payeeReads;
    private readonly payeeCache;
    constructor(prisma: PrismaService, client: QboSystemClient, tax: TaxService);
    syncSoon(bookId: number): void;
    onApplicationBootstrap(): void;
    relinkConnected(): Promise<void>;
    sweep(): Promise<void>;
    sync(bookId: number): Promise<void>;
    forgetRows(where: Prisma.BankTransactionWhereInput): Promise<void>;
    pushedPayee(scope: BookScope, matchKey: string): Promise<string | null>;
    renamePayee(scope: BookScope, from: string | null, to: string | null): void;
    private renameNow;
    renameLinked(scope: BookScope, target: {
        name: string;
    } | {
        subNameId: number;
    }): Promise<QboRenameResult | null>;
    renameName(scope: BookScope, pushedAs: string | null, newName: string | null): Promise<QboRenameResult | null>;
    private displayNameOf;
    private renameMix;
    private findEntity;
    private runBook;
    private removeOrphans;
    private subNamesOf;
    ensureAccount(scope: BookScope, name: string, type: Parameters<typeof qboAccountType>[1]): Promise<boolean>;
    ensureClass(scope: BookScope, name: string): Promise<boolean>;
    private ensureNow;
    relinkNames(scope: BookScope): Promise<number>;
    private payeeRefRows;
    private groupWrappers;
    livePayees(companyId: number): Promise<QboPayee[]>;
    forgetPayees(companyId: number): void;
    private qboPayees;
    private syncLinkedGroups;
    private taxCodes;
    private linkedAnswers;
    private familyOf;
    private push;
    private takeExisting;
    private write;
    private liveDeposit;
    private classId;
    private listId;
    private refsFor;
    private accountId;
    private qboAccounts;
    private bankAccountId;
    private matchBankAccount;
    bankAccountChoices(companyId: number): Promise<QboBankAccount[]>;
    createBankAccount(companyId: number, name: string, type: 'Bank' | 'Credit Card'): Promise<string>;
    setBankAccount(account: {
        id: number;
        kind: string;
        qboAccountId: string | null;
    }, qboAccountId: string | null, options?: {
        moveSent?: boolean;
        earlier?: ReadonlyArray<{
            id: number;
            qboAccountId: string | null;
        }>;
    }): Promise<void>;
    sentByBankAccount(accountIds: readonly number[]): Promise<Record<string, number>>;
    separatePayee(scope: BookScope, payee: QboPayee, subs: ReadonlyArray<{
        id: number;
        name: string;
    }>, history: 'ALL' | 'NEW'): Promise<{
        names: string[];
        moved: number;
        locked: number;
    }>;
    private qboBankAccounts;
    private recentQboTxns;
    private entityFor;
    private linkOf;
    private saveLink;
    private entityById;
    private renameEntity;
    private sendProfile;
    pushProfileSoon(scope: BookScope, link: QboPayeeLink): void;
    private pushProfile;
    private findOne;
    private created;
    private removeQuietly;
    private fail;
    private stopOn;
    private isNotFound;
}
