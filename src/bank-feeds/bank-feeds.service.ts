import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PlaidAccount, PlaidItem } from '@prisma/client';
import { scopeWhere, type BookScope } from '../bookkeeping/scope';
import { PrismaService } from '../prisma/prisma.service';
import { QuickBooksSyncService } from '../quickbooks-sync/quickbooks-sync.service';
import { BankFeedSyncService, type ItemStatus } from './bank-feed-sync.service';
import { decrypt, encrypt } from './crypto.util';
import { earlierConnections } from './earlier-connections';
import {
  changedChoices,
  qboChoiceProblem,
  type QboChoice,
} from './qbo-account-choice.util';
import {
  PlaidApiError,
  PlaidClient,
  type PlaidAccountData,
} from './plaid.client';
import {
  webhookKeyId,
  verifyPlaidWebhook,
  type PlaidJwk,
} from './plaid-webhook.util';
import { explainPlaidError, plaidErrorDetail } from './plaid-error.util';

/** Plaid keeps up to 2 years of history for Transactions; ask for all of it. */
const DAYS_REQUESTED = 730;
const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

export interface BankConnectionView {
  id: number;
  institutionName: string | null;
  status: ItemStatus;
  /**
   * LOGIN_REQUIRED / ERROR: what happened and what to do, in plain words (step8,
   * `explainPlaidError`). ACTIVE: the "waiting on the bank" note, or null.
   */
  error: string | null;
  /** step8: Plaid's raw `CODE: message` behind `error` — the "Details". */
  errorDetail: string | null;
  /** All past transactions (up to 2 years) have arrived. */
  historyDone: boolean;
  lastSyncAt: Date | null;
  createdAt: Date;
  /** When the start dates were confirmed; null = nothing is filed until they are. */
  setupAt: Date | null;
  /** A sync is running right now. */
  syncing: boolean;
  /**
   * Only on a "Refresh now" answer: why the bank was not asked again right now (TD lets
   * Plaid collect only at set hours). Null otherwise.
   */
  refreshNote?: string | null;
  /** The bank has an account the customer has not shared yet ("Change accounts"). */
  newAccounts: boolean;
  /** YYYY-MM-DD — the oldest day Plaid can give (2 years before connecting). */
  earliestDate: string;
  /** The accounts the customer shared in Plaid Link. */
  accounts: Array<{
    id: number;
    name: string;
    mask: string | null;
    kind: string;
    /** The folder its months are filed under. */
    accountName: string;
    currency: string | null;
    currentBalance: number | null;
    /** YYYY-MM-DD — the first day filed; null = all the history there is. */
    startDate: string | null;
    /** The QuickBooks account its transactions go to; null = found or made at the first send. */
    qboAccountId: string | null;
  }>;
}

/** Request #46 (2026-12-22): the QuickBooks accounts staff may pick for a bank. */
export interface QboAccountsView {
  /** false = QuickBooks is not connected or cannot be read (`reason`). */
  connected: boolean;
  reason: string | null;
  accounts: Array<{
    id: string;
    name: string;
    acctNum: string | null;
    type: string;
    /** The connected bank account that posts to it now. */
    usedBy: { id: number; name: string } | null;
  }>;
  /**
   * step12 (request #48): connected bank account id → QuickBooks account id → how many of its
   * transactions are there now (earlier connections of the same card included).
   */
  sent: Record<number, Record<string, number>>;
}

function viewOf(
  item: PlaidItem & { accounts: PlaidAccount[] },
  syncing: boolean,
): BankConnectionView {
  return {
    id: item.id,
    institutionName: item.institutionName,
    status: item.status as ItemStatus,
    error: item.error,
    errorDetail: item.errorDetail,
    historyDone: item.historyDone,
    lastSyncAt: item.lastSyncAt,
    createdAt: item.createdAt,
    setupAt: item.setupAt,
    syncing,
    newAccounts: item.newAccounts,
    earliestDate: isoDay(
      new Date(item.createdAt.getTime() - DAYS_REQUESTED * DAY_MS),
    ),
    accounts: item.accounts
      .filter((a) => a.shared)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((a) => ({
        id: a.id,
        name: a.name,
        mask: a.mask,
        kind: a.kind,
        accountName: a.accountName,
        currency: a.currency,
        currentBalance:
          a.currentBalance === null ? null : Number(a.currentBalance),
        startDate: a.startDate ? isoDay(a.startDate) : null,
        qboAccountId: a.qboAccountId,
      })),
  };
}

/** The internal API may be restarting: a company bank's webhook is passed on again after these. All within the 5 minutes its signature is accepted. */
const FORWARD_WAITS_MS = [5_000, 30_000, 120_000];

/**
 * The customer side of bank feeds (step11): Plaid Link tokens, connecting a bank to ONE
 * book, the list of connections, Refresh and Disconnect — plus the Plaid webhook.
 * Every route is book-scoped; another book's connection answers 404.
 */
@Injectable()
export class BankFeedsService {
  private readonly logger = new Logger(BankFeedsService.name);
  /** Plaid webhook keys by `kid` — fetched once each. */
  private readonly keys = new Map<string, PlaidJwk>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly plaid: PlaidClient,
    private readonly sync: BankFeedSyncService,
    private readonly config: ConfigService,
    private readonly qbo: QuickBooksSyncService,
  ) {}

  private get key(): string {
    return (
      this.config.get<string>('ENCRYPTION_KEY')?.replace(/^"|"$/g, '').trim() ??
      ''
    );
  }

  get enabled(): boolean {
    return this.plaid.configured && Boolean(this.key);
  }

  async list(scope: BookScope): Promise<BankConnectionView[]> {
    const items = await this.prisma.plaidItem.findMany({
      where: { ...scopeWhere(scope), deletedAt: null },
      include: { accounts: true },
      orderBy: { createdAt: 'asc' },
    });
    return items.map((i) => viewOf(i, this.sync.isRunning(i.id)));
  }

  private async owned(scope: BookScope, id: number): Promise<PlaidItem> {
    const item = await this.prisma.plaidItem.findFirst({
      where: { id, ...scopeWhere(scope), deletedAt: null },
    });
    if (!item) throw new NotFoundException('Bank connection not found');
    return item;
  }

  private async view(id: number): Promise<BankConnectionView> {
    const item = await this.prisma.plaidItem.findUniqueOrThrow({
      where: { id },
      include: { accounts: true },
    });
    return viewOf(item, this.sync.isRunning(item.id));
  }

  /**
   * A Plaid Link token. With `itemId` it opens Link in UPDATE mode, so the customer signs
   * in to that bank again (status LOGIN_REQUIRED) without making a new connection — and,
   * with `chooseAccounts`, picks again which of its accounts are shared with us.
   * Which accounts a NEW connection shares is Link's Account Select screen (set to "Multi
   * select" in the Plaid dashboard's Link customization).
   */
  async linkToken(
    scope: BookScope,
    itemId?: number,
    chooseAccounts = false,
    staff = false,
  ): Promise<{ linkToken: string }> {
    // step11 (internal, 2026-11-23): Link opened from the INTERNAL app comes back to its own
    // domain, which is not an allowed Plaid redirect — so no redirect unless one is set for it.
    const redirectUri = staff
      ? this.config.get<string>('PLAID_STAFF_REDIRECT_URI')?.trim() || null
      : this.plaid.redirectUri;
    const base: Record<string, unknown> = {
      client_name: 'CYG Finance',
      language: 'en',
      country_codes: this.plaid.countryCodes,
      user: { client_user_id: `customer-${scope.customerId}` },
      ...(this.plaid.webhookUrl ? { webhook: this.plaid.webhookUrl } : {}),
      ...(redirectUri ? { redirect_uri: redirectUri } : {}),
      ...(this.plaid.linkCustomization
        ? { link_customization_name: this.plaid.linkCustomization }
        : {}),
    };
    const body = itemId
      ? {
          ...base,
          access_token: decrypt(
            (await this.owned(scope, itemId)).accessToken,
            this.key,
          ),
          ...(chooseAccounts
            ? { update: { account_selection_enabled: true } }
            : {}),
        }
      : {
          ...base,
          products: ['transactions'],
          transactions: { days_requested: DAYS_REQUESTED },
        };
    const res = await this.call<{ link_token: string }>(
      '/link/token/create',
      body,
    );
    return { linkToken: res.link_token };
  }

  /** Link succeeded: keep the connection (token encrypted) and start the first sync. */
  async exchange(
    scope: BookScope,
    publicToken: string,
  ): Promise<BankConnectionView> {
    const { access_token, item_id } = await this.call<{
      access_token: string;
      item_id: string;
    }>('/item/public_token/exchange', { public_token: publicToken });

    const { item, accounts } = await this.call<{
      item: { institution_id: string | null };
      accounts: PlaidAccountData[];
    }>('/accounts/get', { access_token });
    let institutionName: string | null = null;
    if (item.institution_id) {
      const inst = await this.call<{ institution: { name: string } }>(
        '/institutions/get_by_id',
        {
          institution_id: item.institution_id,
          country_codes: this.plaid.countryCodes,
        },
      ).catch(() => null);
      institutionName = inst?.institution.name ?? null;
    }

    // The same bank login twice would put every transaction in the ledger twice.
    const masks = new Set(accounts.map((a) => a.mask).filter(Boolean));
    const twin = item.institution_id
      ? await this.prisma.plaidItem.findFirst({
          where: {
            ...scopeWhere(scope),
            deletedAt: null,
            institutionId: item.institution_id,
            accounts: {
              some: { shared: true, mask: { in: [...masks] as string[] } },
            },
          },
        })
      : null;
    if (twin) {
      await this.plaid
        .call('/item/remove', { access_token })
        .catch(() => undefined);
      throw new ConflictException(
        `${institutionName ?? 'This bank'} is already connected here. Use "Sign in again" on it instead.`,
      );
    }

    const saved = await this.prisma.plaidItem.create({
      data: {
        ...scopeWhere(scope),
        itemId: item_id,
        accessToken: encrypt(access_token, this.key),
        institutionId: item.institution_id?.slice(0, 32) ?? null,
        institutionName: institutionName?.slice(0, 191) ?? null,
      },
    });
    this.logger.log(
      `item #${saved.id} connected (${institutionName ?? 'unknown bank'})`,
    );
    // Saved now, so the start-date dialog can list them; `setupAt` stays null until the
    // customer confirms it, and no month is filed before that.
    await this.sync.saveAccounts(saved, accounts);
    this.sync.syncSoon(saved.id);
    return this.view(saved.id);
  }

  /**
   * Link update mode finished (signed in again, or picked the accounts again): back to
   * ACTIVE. The accounts are read before answering, so the answer lists what is shared now.
   */
  async reconnected(scope: BookScope, id: number): Promise<BankConnectionView> {
    const item = await this.owned(scope, id);
    await this.prisma.plaidItem.update({
      where: { id: item.id },
      data: {
        status: 'ACTIVE',
        error: null,
        errorDetail: null,
        newAccounts: false,
      },
    });
    try {
      const { accounts } = await this.plaid.call<{
        accounts: PlaidAccountData[];
      }>('/accounts/get', {
        access_token: decrypt(item.accessToken, this.key),
      });
      await this.sync.saveAccounts(item, accounts);
    } catch (err) {
      this.logger.warn(`item #${item.id} /accounts/get: ${String(err)}`);
    }
    this.sync.syncSoon(item.id);
    return this.view(item.id);
  }

  /**
   * "Refresh now": asks Plaid to go to the bank again (`/transactions/refresh`, step12 —
   * it used to only re-read Plaid's cache), starts a sync and answers at once (the list
   * shows `syncing`). `refreshNote` says when the bank's hours did not allow it.
   */
  async refresh(scope: BookScope, id: number): Promise<BankConnectionView> {
    const item = await this.owned(scope, id);
    if (item.status === 'LOGIN_REQUIRED') {
      throw new BadRequestException('Sign in to your bank again first');
    }
    const refreshNote = await this.sync.refreshNow(item.id);
    return { ...(await this.view(item.id)), refreshNote };
  }

  /** Every account is one this connection shares, and no start date is in the future. */
  private async checkStartDates(
    itemId: number,
    accounts: ReadonlyArray<{ id: number; startDate?: string | null }>,
  ): Promise<void> {
    const own = new Set(
      (
        await this.prisma.plaidAccount.findMany({
          where: { plaidItemId: itemId, shared: true },
          select: { id: true },
        })
      ).map((a) => a.id),
    );
    const today = isoDay(new Date());
    for (const a of accounts) {
      if (!own.has(a.id)) throw new NotFoundException('Account not found');
      if (a.startDate && a.startDate > today) {
        throw new BadRequestException('A start date cannot be in the future');
      }
    }
  }

  /**
   * The customer's first day per account (null = all the history). Confirms the setup
   * (`setupAt`), so the months are filed from now on; a later date removes earlier ones.
   */
  async setStartDates(
    scope: BookScope,
    id: number,
    accounts: ReadonlyArray<{ id: number; startDate?: string | null }>,
  ): Promise<BankConnectionView> {
    const item = await this.owned(scope, id);
    await this.checkStartDates(item.id, accounts);
    for (const a of accounts) {
      await this.prisma.plaidAccount.update({
        where: { id: a.id },
        data: {
          startDate: a.startDate ? new Date(`${a.startDate}T00:00:00Z`) : null,
        },
      });
    }
    if (!item.setupAt) {
      await this.prisma.plaidItem.update({
        where: { id: item.id },
        data: { setupAt: new Date() },
      });
    }
    // The sync rebuilds the months afterwards, one run at a time with any in progress.
    this.sync.syncSoon(item.id);
    return this.view(item.id);
  }

  /** Which connected bank account of the book posts to each QuickBooks account. */
  private async qboUse(scope: BookScope) {
    const rows = await this.prisma.plaidAccount.findMany({
      where: {
        shared: true,
        qboAccountId: { not: null },
        item: { bookId: scope.bookId, deletedAt: null },
      },
      select: {
        id: true,
        plaidItemId: true,
        name: true,
        mask: true,
        qboAccountId: true,
      },
    });
    return rows.map((r) => ({
      id: r.id,
      itemId: r.plaidItemId,
      name: r.mask ? `${r.name} ••${r.mask}` : r.name,
      qboAccountId: r.qboAccountId!,
    }));
  }

  /** step12 (request #48): per connected account, how many sent rows are in which QuickBooks one. */
  private async sentCounts(scope: BookScope): Promise<QboAccountsView['sent']> {
    const accounts = await this.prisma.plaidAccount.findMany({
      where: { shared: true, item: { bookId: scope.bookId, deletedAt: null } },
      select: {
        id: true,
        mask: true,
        kind: true,
        item: { select: { bookId: true, institutionId: true } },
      },
    });
    const out: QboAccountsView['sent'] = {};
    for (const a of accounts) {
      const earlier = await earlierConnections(this.prisma, a, a.item);
      out[a.id] = await this.qbo.sentByBankAccount([
        a.id,
        ...earlier.map((e) => e.id),
      ]);
    }
    return out;
  }

  /** Request #46: QuickBooks' Bank / Credit Card accounts and who uses each. */
  async qboAccounts(scope: BookScope): Promise<QboAccountsView> {
    const no = (reason: string) => ({
      connected: false,
      reason,
      accounts: [],
      sent: {},
    });
    if (!scope.companyId) return no('This book has no company.');
    const file = await this.prisma.quickBooksAccount.findUnique({
      where: { companyId: scope.companyId },
      select: { lastError: true, transferOn: true },
    });
    if (!file || file.transferOn) return no('QuickBooks is not connected.');
    if (file.lastError) return no('QuickBooks needs to be reconnected.');
    try {
      const [live, use, sent] = await Promise.all([
        this.qbo.bankAccountChoices(scope.companyId),
        this.qboUse(scope),
        this.sentCounts(scope),
      ]);
      return {
        connected: true,
        reason: null,
        accounts: live
          .map((a) => {
            const by = use.find((u) => u.qboAccountId === a.id);
            return { ...a, usedBy: by ? { id: by.id, name: by.name } : null };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
        sent,
      };
    } catch (err) {
      return no(
        `QuickBooks could not be read: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Request #46: STAFF's account setup — the start dates plus the QuickBooks account each bank
   * account posts to. The QuickBooks part goes first: once the dates are saved the months are
   * filed and sent, and they must already go to the right account.
   */
  async setupAccounts(
    scope: BookScope,
    id: number,
    accounts: ReadonlyArray<QboChoice & { startDate?: string | null }>,
  ): Promise<BankConnectionView> {
    const item = await this.owned(scope, id);
    const own = await this.prisma.plaidAccount.findMany({
      where: { plaidItemId: item.id, shared: true },
      select: {
        id: true,
        name: true,
        kind: true,
        mask: true,
        qboAccountId: true,
      },
    });
    await this.checkStartDates(item.id, accounts);
    const changed = changedChoices(own, accounts);
    if (changed.length) {
      const view = await this.qboAccounts(scope);
      if (!view.connected || !scope.companyId)
        throw new BadRequestException(
          view.reason ?? 'QuickBooks is not connected.',
        );
      const elsewhere = new Map(
        (await this.qboUse(scope))
          .filter((u) => u.itemId !== item.id)
          .map((u) => [u.qboAccountId, u.name]),
      );
      const problem = qboChoiceProblem(own, changed, view.accounts, elsewhere);
      if (problem) throw new BadRequestException(problem);
      for (const c of changed) {
        const account = own.find((a) => a.id === c.id)!;
        let qboAccountId = c.qboAccountId ?? null;
        if (c.qboCreate) {
          try {
            qboAccountId = await this.qbo.createBankAccount(
              scope.companyId,
              c.qboCreate.name.trim(),
              c.qboCreate.type,
            );
          } catch (err) {
            throw new BadRequestException(
              `QuickBooks did not make the account: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        await this.qbo.setBankAccount(account, qboAccountId, {
          moveSent: c.moveSent,
          earlier: await earlierConnections(this.prisma, account, item),
        });
      }
    }
    // step12 (request #48): the pick may be right already, with older transactions elsewhere.
    const moving = accounts.filter(
      (c) => c.moveSent && !changed.some((x) => x.id === c.id),
    );
    for (const c of moving) {
      const account = own.find((a) => a.id === c.id)!;
      if (!account.qboAccountId) continue;
      await this.qbo.setBankAccount(account, account.qboAccountId, {
        moveSent: true,
        earlier: await earlierConnections(this.prisma, account, item),
      });
    }
    if (accounts.some((a) => a.moveSent)) this.qbo.syncSoon(scope.bookId);
    return this.setStartDates(scope, id, accounts);
  }

  /**
   * Disconnect: Plaid forgets the login and we delete the access token. The statements
   * already imported stay in the books.
   */
  async remove(scope: BookScope, id: number): Promise<void> {
    const item = await this.owned(scope, id);
    try {
      await this.plaid.call('/item/remove', {
        access_token: decrypt(item.accessToken, this.key),
      });
    } catch (err) {
      // Already gone at Plaid is fine; anything else is logged, the disconnect still holds.
      this.logger.warn(`item #${item.id} /item/remove: ${String(err)}`);
    }
    await this.prisma.plaidItem.update({
      where: { id: item.id },
      data: {
        status: 'REMOVED',
        deletedAt: new Date(),
        accessToken: '',
        cursor: null,
      },
    });
  }

  /** Plaid errors as a customer-readable 400 (their display message when they gave one). */
  private async call<T>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    try {
      return await this.plaid.call<T>(path, body);
    } catch (err) {
      if (err instanceof PlaidApiError) {
        this.logger.warn(`${path}: ${err.code} ${err.message}`);
        throw new BadRequestException(
          err.displayMessage ??
            'We could not reach your bank through Plaid. Please try again.',
        );
      }
      throw err;
    }
  }

  // ── Webhook ──────────────────────────────────────────────────────────────────

  /** Verifies a Plaid webhook. Null = genuine, else why not. */
  async verify(
    token: string | undefined,
    rawBody: Buffer | undefined,
  ): Promise<string | null> {
    if (!token || !rawBody) return 'missing signature or body';
    const kid = webhookKeyId(token);
    if (!kid) return 'not an ES256 token';
    let key = this.keys.get(kid);
    if (!key) {
      const res = await this.plaid
        .call<{
          key: PlaidJwk;
        }>('/webhook_verification_key/get', { key_id: kid })
        .catch(() => null);
      if (!res) return 'unknown key';
      key = res.key;
      this.keys.set(kid, key);
    }
    return verifyPlaidWebhook(token, key, rawBody);
  }

  /**
   * step9 (2026-12-23): Plaid has ONE address, this one. A bank staff connected for a company in
   * the internal app is passed on as it came — the internal API checks Plaid's signature itself.
   * True = it was one.
   */
  async forward(
    itemId: string | undefined,
    token: string,
    rawBody: Buffer,
    waits: readonly number[] = FORWARD_WAITS_MS,
  ): Promise<boolean> {
    if (!itemId) return false;
    const item = await this.prisma.companyBankItem.findUnique({
      where: { itemId },
      select: { id: true },
    });
    if (!item) return false;
    const base = (
      this.config.get<string>('INTERNAL_API_URL') ?? 'http://localhost:3000/api'
    ).replace(/\/+$/, '');
    for (let attempt = 0; ; attempt++) {
      let problem: string;
      let permanent = false;
      try {
        const res = await fetch(`${base}/plaid/webhook`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'plaid-verification': token,
          },
          body: new Uint8Array(rawBody),
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) return true;
        problem = `the internal API answered ${res.status} for its webhook`;
        // It read the update and refused it: the same bytes are refused again.
        permanent = res.status >= 400 && res.status < 500;
      } catch (err) {
        problem = `the internal API was not reached for its webhook: ${String(err)}`;
      }
      if (permanent || attempt >= waits.length) throw new Error(problem);
      await new Promise((done) => setTimeout(done, waits[attempt]).unref());
    }
  }

  /** A verified webhook. Answers fast; the sync runs in the background. */
  async handle(body: {
    webhook_type?: string;
    webhook_code?: string;
    item_id?: string;
    historical_update_complete?: boolean;
    error?: {
      error_code?: string;
      display_message?: string | null;
      error_message?: string;
    } | null;
  }): Promise<void> {
    if (!body.item_id) return;
    const item = await this.prisma.plaidItem.findUnique({
      where: { itemId: body.item_id },
    });
    if (!item || item.deletedAt) return;
    const type = body.webhook_type;
    const code = body.webhook_code;
    this.logger.log(`webhook ${type}/${code} for item #${item.id}`);

    if (type === 'TRANSACTIONS') {
      if (body.historical_update_complete && !item.historyDone) {
        await this.prisma.plaidItem.update({
          where: { id: item.id },
          data: { historyDone: true },
        });
      }
      this.sync.syncSoon(item.id);
      return;
    }
    if (type !== 'ITEM') return;
    if (code === 'NEW_ACCOUNTS_AVAILABLE') {
      await this.prisma.plaidItem.update({
        where: { id: item.id },
        data: { newAccounts: true },
      });
      return;
    }
    if (code === 'LOGIN_REPAIRED') {
      await this.prisma.plaidItem.update({
        where: { id: item.id },
        data: { status: 'ACTIVE', error: null, errorDetail: null },
      });
      this.sync.syncSoon(item.id);
      return;
    }
    // step8: `error` = what happened and what to do, in plain words; Plaid's own text is
    // kept as `errorDetail` ("Details" on the Bank feeds tab).
    const detail = plaidErrorDetail(
      body.error?.error_code ?? code,
      body.error?.display_message || body.error?.error_message,
    );
    if (code === 'PENDING_EXPIRATION' || code === 'PENDING_DISCONNECT') {
      await this.prisma.plaidItem.update({
        where: { id: item.id },
        data: {
          status: 'LOGIN_REQUIRED',
          error: explainPlaidError(code),
          errorDetail: detail,
        },
      });
    } else if (
      code === 'USER_PERMISSION_REVOKED' ||
      code === 'USER_ACCOUNT_REVOKED'
    ) {
      await this.prisma.plaidItem.update({
        where: { id: item.id },
        data: {
          status: 'ERROR',
          error: explainPlaidError(code),
          errorDetail: detail,
        },
      });
    } else if (code === 'ERROR') {
      const login = body.error?.error_code === 'ITEM_LOGIN_REQUIRED';
      await this.prisma.plaidItem.update({
        where: { id: item.id },
        data: {
          status: login ? 'LOGIN_REQUIRED' : 'ERROR',
          error: explainPlaidError(body.error?.error_code),
          errorDetail: detail,
        },
      });
    }
  }
}
