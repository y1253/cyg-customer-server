import { ConfigService } from '@nestjs/config';
import { type BookScope } from '../bookkeeping/scope';
import { PrismaService } from '../prisma/prisma.service';
import { QuickBooksSyncService } from '../quickbooks-sync/quickbooks-sync.service';
import { BankFeedSyncService, type ItemStatus } from './bank-feed-sync.service';
import { type QboChoice } from './qbo-account-choice.util';
import { PlaidClient } from './plaid.client';
export interface BankConnectionView {
    id: number;
    institutionName: string | null;
    status: ItemStatus;
    error: string | null;
    errorDetail: string | null;
    historyDone: boolean;
    lastSyncAt: Date | null;
    createdAt: Date;
    setupAt: Date | null;
    syncing: boolean;
    refreshNote?: string | null;
    newAccounts: boolean;
    earliestDate: string;
    accounts: Array<{
        id: number;
        name: string;
        mask: string | null;
        kind: string;
        accountName: string;
        currency: string | null;
        currentBalance: number | null;
        startDate: string | null;
        qboAccountId: string | null;
    }>;
}
export interface QboAccountsView {
    connected: boolean;
    reason: string | null;
    accounts: Array<{
        id: string;
        name: string;
        acctNum: string | null;
        type: string;
        usedBy: {
            id: number;
            name: string;
        } | null;
    }>;
    sent: Record<number, Record<string, number>>;
}
export declare class BankFeedsService {
    private readonly prisma;
    private readonly plaid;
    private readonly sync;
    private readonly config;
    private readonly qbo;
    private readonly logger;
    private readonly keys;
    constructor(prisma: PrismaService, plaid: PlaidClient, sync: BankFeedSyncService, config: ConfigService, qbo: QuickBooksSyncService);
    private get key();
    get enabled(): boolean;
    list(scope: BookScope): Promise<BankConnectionView[]>;
    private owned;
    private view;
    linkToken(scope: BookScope, itemId?: number, chooseAccounts?: boolean, staff?: boolean): Promise<{
        linkToken: string;
    }>;
    exchange(scope: BookScope, publicToken: string): Promise<BankConnectionView>;
    reconnected(scope: BookScope, id: number): Promise<BankConnectionView>;
    refresh(scope: BookScope, id: number): Promise<BankConnectionView>;
    private checkStartDates;
    setStartDates(scope: BookScope, id: number, accounts: ReadonlyArray<{
        id: number;
        startDate?: string | null;
    }>): Promise<BankConnectionView>;
    private qboUse;
    private sentCounts;
    qboAccounts(scope: BookScope): Promise<QboAccountsView>;
    setupAccounts(scope: BookScope, id: number, accounts: ReadonlyArray<QboChoice & {
        startDate?: string | null;
    }>): Promise<BankConnectionView>;
    remove(scope: BookScope, id: number): Promise<void>;
    private call;
    verify(token: string | undefined, rawBody: Buffer | undefined): Promise<string | null>;
    forward(itemId: string | undefined, token: string, rawBody: Buffer, waits?: readonly number[]): Promise<boolean>;
    handle(body: {
        webhook_type?: string;
        webhook_code?: string;
        item_id?: string;
        historical_update_complete?: boolean;
        error?: {
            error_code?: string;
            display_message?: string | null;
            error_message?: string;
        } | null;
    }): Promise<void>;
}
