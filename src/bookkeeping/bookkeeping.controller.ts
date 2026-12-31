import { QuickBooksSyncService } from '../quickbooks-sync/quickbooks-sync.service';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CustomerAuthService } from '../customer-auth/customer-auth.service';
import { CustomerJwtGuard } from '../customer-auth/customer-jwt.guard';
import { PrismaService } from '../prisma/prisma.service';
import { Book, BookScopeGuard } from './book-scope.guard';
import { bookOwnerName } from './books';
import { mergeNamesAndQuickBooks } from './merge-names';
import { scopeWhere, type BookScope } from './scope';
import {
  AttachmentsService,
  type AttachmentView,
  type IntakeView,
} from './attachments.service';
import {
  ATTACHMENT_UPLOAD_OPTIONS,
  MAX_FILES_PER_REQUEST as MAX_ATTACHMENTS_PER_REQUEST,
} from './attachment-uploads';
import {
  BookkeepingService,
  type StatementView,
  type TransactionView,
} from './bookkeeping.service';
import {
  CustomerAccountsService,
  type AccountView,
} from './customer-accounts.service';
import {
  CommunicationsService,
  type ChannelSummary,
  type CommPage,
} from './communications.service';
import { isCommChannel } from './communications.util';
import { NameMemoryService } from './name-memory.service';
import { AccrualsService } from './accruals.service';
import {
  CreateAccrualDto,
  CreateAccrualKindDto,
  DuplicateSplitDto,
  EditAccrualDto,
  RenameAccrualKindDto,
} from './dto/accrual.dto';
import {
  AccrualKindsService,
  type AccrualKindView,
} from './accrual-kinds.service';
import { ProductMemoryService } from './product-memory.service';
import type { ProductView } from './product-memory.util';
import {
  ApplySplitRuleDto,
  CreateAccountDto,
  CreateAgencyDto,
  EditTransactionDto,
  MoveStatementDto,
  ResetNameRuleDto,
  ResetAccountTypeDto,
  MergeAccountsDto,
  RenameAccountDto,
  MergeNamesDto,
  NameGroupDto,
  SetNameFieldsDto,
  SetNameGroupDto,
  SetAccountCurrencyDto,
  ResetProductRuleDto,
  SaveSplitsDto,
  EditSplitDto,
  SetMemoDto,
  SetProductDto,
  SetSubNameCategoryDto,
  SetSubNameParentDto,
  SubNameSettingsDto,
  SetAccountTypeDto,
  SaveNameRuleDto,
  MergeProductsDto,
  SaveProductRuleDto,
  SetAttachmentTransactionDto,
  SetCurrencyDto,
  SetNameAgenciesDto,
  SplitGroupDto,
  UpdateSplitGroupDto,
  UpdateAgencyDto,
} from './dto/agency.dto';
import { ReportsQueryDto } from './dto/reports-query.dto';
import { LedgerQueryDto, ledgerQueryOf } from './dto/ledger-query.dto';
import { LedgerQueryService, type LedgerPage } from './ledger-query.service';
import type { LedgerSummary } from './ledger-query.util';
import {
  NamesPageDto,
  NamesSearchDto,
  namesPageOf,
} from './dto/names-page.dto';
import { NamesQueryService, type NamesPage } from './names-query.service';
import { RetryAttachmentsDto } from './dto/retry-attachments.dto';
import { LedgerExportService } from './export.service';
import { FxService } from './fx.service';
import { ReportsService } from './reports.service';
import { SplitRulesService, type OneTimeResult } from './split-rules.service';
import { SplitsService } from './splits.service';
import { SubNamesService, type SubNameView } from './sub-names.service';
import {
  TaxService,
  type AgencyView,
  type NamesView,
  type SplitGroupView,
  type TaxSettingsView,
} from './tax.service';
import type { ReportsView } from './reports.util';
import {
  MAX_FILES_PER_REQUEST,
  STATEMENT_UPLOAD_OPTIONS,
} from './statement-uploads';

/** RFC 5987 filename for Content-Disposition, safe for any characters. */
function attachment(filename: string, inline = false): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * `/api/bookkeeping` — every route needs a signed-in customer and acts only on ONE of
 * their books: the general one, or a business of theirs named by `?companyId=`
 * (`BookScopeGuard`, class-level so no route can forget it).
 */
@Controller('bookkeeping')
@UseGuards(CustomerJwtGuard, BookScopeGuard)
export class BookkeepingController {
  constructor(
    private readonly bookkeeping: BookkeepingService,
    private readonly exporter: LedgerExportService,
    private readonly customers: CustomerAuthService,
    private readonly reportsService: ReportsService,
    private readonly tax: TaxService,
    private readonly nameMemory: NameMemoryService,
    private readonly accounts: CustomerAccountsService,
    private readonly splits: SplitsService,
    private readonly subNames: SubNamesService,
    private readonly attachments: AttachmentsService,
    private readonly productMemory: ProductMemoryService,
    private readonly fx: FxService,
    private readonly ledgerQuery: LedgerQueryService,
    private readonly namesQuery: NamesQueryService,
    private readonly prisma: PrismaService,
    private readonly communications: CommunicationsService,
    private readonly splitRules: SplitRulesService,
    private readonly qbo: QuickBooksSyncService,
    private readonly accruals: AccrualsService,
    private readonly accrualKinds: AccrualKindsService,
  ) {}

  /** Whose name heads an export: the book's (the company's) name. */
  private ownerName(scope: BookScope): Promise<string> {
    return bookOwnerName(this.prisma, scope);
  }

  /**
   * Reads every UPLOADED statement. 429 while the month's (or the free trial's) transaction
   * limit is reached.
   */
  @Post('generate')
  generate(
    @Book() scope: BookScope,
  ): Promise<{ queued: number; taxing: boolean }> {
    return this.bookkeeping.generateChecked(scope);
  }

  @Get('tax')
  taxSettings(@Book() scope: BookScope): Promise<TaxSettingsView> {
    return this.tax.settings(scope);
  }

  @Post('agencies')
  createAgency(
    @Book() scope: BookScope,
    @Body() dto: CreateAgencyDto,
  ): Promise<AgencyView> {
    return this.tax.createAgency(scope, dto);
  }

  @Patch('agencies/:id')
  updateAgency(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAgencyDto,
  ): Promise<AgencyView> {
    return this.tax.updateAgency(scope, id, dto);
  }

  @Delete('agencies/:id')
  @HttpCode(204)
  removeAgency(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.tax.removeAgency(scope, id);
  }

  /** step9 (2026-11-17): split groups — rules that run together on the same amount. */
  @Post('split-groups')
  createSplitGroup(
    @Book() scope: BookScope,
    @Body() dto: SplitGroupDto,
  ): Promise<SplitGroupView> {
    return this.tax.createGroup(scope, dto);
  }

  @Patch('split-groups/:id')
  updateSplitGroup(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSplitGroupDto,
  ): Promise<SplitGroupView> {
    return this.tax.updateGroup(scope, id, dto);
  }

  /** Its rules become individual rules; names keep them. */
  @Delete('split-groups/:id')
  @HttpCode(204)
  removeSplitGroup(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.tax.removeGroup(scope, id);
  }

  /** Every payee name the AI read (category, type, tax switch, rule) plus the unnamed rows. */
  @Get('names')
  names(@Book() scope: BookScope): Promise<NamesView> {
    return this.tax.names(scope);
  }

  /**
   * step11 (2026-11-23, user's request): the Names tab page by page — filtered and searched
   * here; the first page also carries the chip counts, Unclarified and the groups.
   */
  @Get('names/page')
  namesPage(
    @Book() scope: BookScope,
    @Query() dto: NamesPageDto,
  ): Promise<NamesPage> {
    const { filter, q, offset, limit } = namesPageOf(dto);
    return this.namesQuery.page(scope, { filter, q }, offset, limit);
  }

  /** step11 (2026-11-23): the nameless descriptions — loaded only when the tab shows them. */
  @Get('names/unrecognized')
  namesUnrecognized(@Book() scope: BookScope, @Query() dto: NamesSearchDto) {
    return this.namesQuery.unrecognized(scope, dto.q);
  }

  /** step9: which names have rows whose bank description contains `q` (the Names-tab search). */
  @Get('names/search')
  searchNames(@Book() scope: BookScope, @Query('q') q?: string) {
    return this.tax.searchDescriptions(scope, String(q ?? '').slice(0, 100));
  }

  /** step9: put a name in a Names-tab group (Customers, Suppliers, Other, their own). */
  @Put('names/group')
  async setNameGroup(
    @Book() scope: BookScope,
    @Body() dto: SetNameGroupDto,
  ): Promise<NamesView> {
    await this.tax.setNameGroup(scope, dto.name, dto.group ?? null);
    return this.tax.names(scope);
  }

  /** step2 (2026-11-09): a name's own profile fields (phone, email, address, …). */
  @Put('names/fields')
  async setNameFields(
    @Book() scope: BookScope,
    @Body() dto: SetNameFieldsDto,
  ): Promise<NamesView> {
    await this.tax.setNameFields(scope, dto.name, dto.fields);
    this.qbo.pushProfileSoon(scope, { name: dto.name });
    return this.tax.names(scope);
  }

  @Post('name-groups')
  async createNameGroup(
    @Book() scope: BookScope,
    @Body() dto: NameGroupDto,
  ): Promise<NamesView> {
    await this.tax.createNameGroup(scope, dto.name);
    return this.tax.names(scope);
  }

  @Patch('name-groups/:id')
  async renameNameGroup(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: NameGroupDto,
  ): Promise<NamesView> {
    await this.tax.renameNameGroup(scope, id, dto.name);
    return this.tax.names(scope);
  }

  @Delete('name-groups/:id')
  async deleteNameGroup(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<NamesView> {
    await this.tax.deleteNameGroup(scope, id);
    return this.tax.names(scope);
  }

  /** Which tax agencies tax one name — the whole set; [] = not taxed (the default). */
  @Put('names/agencies')
  setNameAgencies(
    @Book() scope: BookScope,
    @Body() dto: SetNameAgenciesDto,
  ): Promise<NamesView> {
    return this.tax.setNameAgencies(
      scope,
      dto.name,
      dto.agencyIds,
      dto.alone === true,
    );
  }

  /**
   * Save the customer's own name and/or category. Applied to their existing rows at once
   * and to every statement they read from now on (`NameMemoryService`).
   */
  @Put('names/rule')
  async saveNameRule(
    @Book() scope: BookScope,
    @Body() dto: SaveNameRuleDto,
  ): Promise<NamesView> {
    const { name, category } = await this.accounts.editValues(scope, dto);
    // step11.md (2026-11-25): a renamed payee is renamed in QuickBooks too.
    const pushedAs =
      dto.matchType === 'NAME' && name
        ? await this.qbo.pushedPayee(scope, dto.matchKey)
        : null;
    await this.nameMemory.saveRule(scope, {
      matchType: dto.matchType,
      matchKey: dto.matchKey,
      name,
      category,
      scope: dto.scope ?? 'ALWAYS',
      replace: dto.replace,
      subNameId: dto.subNameId ?? null,
    });
    // step8 (2026-12-03): a linked payee is renamed by its id, push on or off.
    if (dto.matchType === 'NAME')
      void this.qbo.renameName(scope, pushedAs, name).catch(() => undefined);
    return this.tax.names(scope);
  }

  /**
   * Change ONE ledger row's name and/or category. The name goes on just that row (`ONCE`)
   * or on every row with its description (`ALWAYS`); a category is always the name's one
   * category, so every row of that name moves.
   */
  @Patch('transactions/:id')
  @HttpCode(204)
  async editTransaction(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditTransactionDto,
  ): Promise<void> {
    const { name, category } = await this.accounts.editValues(scope, dto);
    await this.nameMemory.editTransaction(scope, id, {
      name,
      category,
      scope: dto.scope,
      replace: dto.replace,
    });
  }

  /**
   * Split a transaction by hand: its whole set of splits, each with an amount, a name and
   * a category. They may not add up to more than the transaction.
   */
  @Put('transactions/:id/splits')
  @HttpCode(204)
  saveSplits(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveSplitsDto,
  ): Promise<void> {
    return this.splits.save(scope, id, dto.splits);
  }

  /**
   * step8 (2026-12-17): an accrual added by hand — an invoice / estimate (receivable) or a
   * bill / purchase order (payable). It splits like any row (the routes above).
   */
  @Post('accruals')
  createAccrual(
    @Book() scope: BookScope,
    @Body() dto: CreateAccrualDto,
  ): Promise<{ id: number }> {
    return this.accruals.create(scope, dto);
  }

  @Patch('accruals/:id')
  @HttpCode(204)
  editAccrual(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditAccrualDto,
  ): Promise<void> {
    return this.accruals.edit(scope, id, dto);
  }

  @Delete('accruals/:id')
  @HttpCode(204)
  deleteAccrual(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.accruals.remove(scope, id);
  }

  /** step8 (2026-12-18, request #25): the customer's own accrual types. */
  @Get('accrual-kinds')
  accrualKindList(@Book() scope: BookScope): Promise<AccrualKindView[]> {
    return this.accrualKinds.list(scope);
  }

  @Post('accrual-kinds')
  createAccrualKind(
    @Book() scope: BookScope,
    @Body() dto: CreateAccrualKindDto,
  ): Promise<AccrualKindView> {
    return this.accrualKinds.create(scope, dto);
  }

  @Patch('accrual-kinds/:id')
  @HttpCode(204)
  renameAccrualKind(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RenameAccrualKindDto,
  ): Promise<void> {
    return this.accrualKinds.rename(scope, id, dto.name);
  }

  @Delete('accrual-kinds/:id')
  @HttpCode(204)
  deleteAccrualKind(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.accrualKinds.remove(scope, id);
  }

  /**
   * step2 (2026-11-15): Split in the ledger — one more split at $0.00, a copy of the row.
   * step8 (2026-12-18, request #29): `count` = that many identical rows at once.
   */
  @Post('transactions/:id/splits/duplicate')
  duplicateSplit(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DuplicateSplitDto,
  ): Promise<{ id: number; ids: number[] }> {
    return this.splits.duplicate(scope, id, dto.count ?? 1);
  }

  /** step2 (2026-11-15): one split edited in place (amount, name, category, product). */
  @Patch('transactions/:id/split')
  @HttpCode(204)
  editSplit(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditSplitDto,
  ): Promise<void> {
    return this.splits.edit(scope, id, dto);
  }

  /** step2 (2026-11-15): remove one split. */
  @Delete('transactions/:id/split')
  @HttpCode(204)
  deleteSplit(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.splits.remove(scope, id);
  }

  /**
   * step12 (2026-11-22): a ONE-TIME split by a split group / rule from the ledger — this
   * transaction, or every existing row of its name; no pick saved.
   */
  @Post('transactions/:id/split-rule')
  async applySplitRule(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApplySplitRuleDto,
  ): Promise<OneTimeResult> {
    if (!dto.agencyId === !dto.groupId)
      throw new BadRequestException('Pick one split rule or one split group');
    const unit = dto.groupId
      ? { groupId: dto.groupId }
      : { agencyId: dto.agencyId! };
    if (dto.scope === 'ONE')
      return this.splitRules.applyOnce(scope, unit, { transactionId: id });
    const row = await this.prisma.bankTransaction.findFirst({
      where: { id, ...scopeWhere(scope) },
      select: { name: true },
    });
    if (!row) throw new NotFoundException('Transaction not found');
    if (!row.name?.trim())
      throw new BadRequestException('This transaction has no name');
    return this.splitRules.applyOnce(scope, unit, { name: row.name });
  }

  /** step2 (2026-11-15): a transaction's Product column. */
  @Patch('transactions/:id/product')
  @HttpCode(204)
  setProduct(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetProductDto,
  ): Promise<void> {
    return this.splits.setProduct(scope, id, dto.itemName);
  }

  /** step11 part 6: a transaction's own description (QuickBooks' memo), then QuickBooks. */
  @Patch('transactions/:id/memo')
  async setMemo(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetMemoDto,
  ): Promise<{ memo: string | null }> {
    const memo = await this.bookkeeping.setMemo(scope, id, dto.memo);
    this.qbo.syncSoon(scope.bookId);
    return { memo };
  }

  /** step2 (2026-11-15): the book's sub-names ("Walmart - Maintenance"), for the Names tab. */
  @Get('sub-names')
  subNameList(@Book() scope: BookScope): Promise<SubNameView[]> {
    return this.subNames.list(scope);
  }

  /** step2 (2026-11-15): a sub-name's category — every row of it moves. */
  @Patch('sub-names/:id')
  @HttpCode(204)
  setSubNameCategory(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetSubNameCategoryDto,
  ): Promise<void> {
    return this.subNames.setCategory(scope, id, dto.category);
  }

  /** step9 part 3 (2026-11-15): a sub-name's own name, group, profile and agencies. */
  @Patch('sub-names/:id/settings')
  @HttpCode(204)
  async setSubNameSettings(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SubNameSettingsDto,
  ): Promise<void> {
    await this.subNames.setSettings(scope, id, dto);
    // step8 (2026-12-03): a linked sub-name's new name reaches QuickBooks, push on or off.
    if (dto.name !== undefined)
      await this.qbo.renameLinked(scope, { subNameId: id });
    // step11 part 5: its name and profile follow in QuickBooks.
    this.qbo.pushProfileSoon(scope, { subNameId: id });
  }

  /**
   * step9 (2026-11-23): a sub-name moves under another name — it keeps its rows, category,
   * rules and settings; only its parent changes.
   */
  @Patch('sub-names/:id/parent')
  @HttpCode(204)
  setSubNameParent(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetSubNameParentDto,
  ): Promise<void> {
    return this.subNames.setParent(scope, id, dto.name);
  }

  /** step2 (2026-11-15): remove a sub-name — its rows go back to the name's category. */
  @Delete('sub-names/:id')
  @HttpCode(204)
  deleteSubName(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.subNames.remove(scope, id);
  }

  /**
   * step8: merge one name into another (Names tab: drag one onto the other) — its rows take
   * the target's name, category and tax. Tax agencies cannot be merged.
   * step9 (2026-11-17, third request): sub-names too (`fromSubNameId` / `intoSubNameId`).
   */
  @Post('names/merge')
  @HttpCode(200)
  async mergeNames(
    @Book() scope: BookScope,
    @Body() dto: MergeNamesDto,
  ): Promise<NamesView> {
    // step11 part 7: the push follows; QuickBooks keeps the rows' payees (never merged).
    await mergeNamesAndQuickBooks(
      this.prisma,
      this.subNames,
      this.qbo,
      scope,
      dto,
    );
    return this.tax.names(scope);
  }

  /** Drop the customer's own rule: their rows go back to the default. */
  @Delete('names/rule')
  async resetNameRule(
    @Book() scope: BookScope,
    @Body() dto: ResetNameRuleDto,
  ): Promise<NamesView> {
    await this.nameMemory.resetRule(scope, dto);
    return this.tax.names(scope);
  }

  /** Every item on the customer's receipts, with its category and where that came from. */
  @Get('products')
  products(@Book() scope: BookScope): Promise<ProductView[]> {
    return this.productMemory.products(scope);
  }

  /**
   * Always put this item in this category: saved as the customer's rule, applied to their
   * existing rows of it at once and to every later receipt (`ProductMemoryService`).
   */
  @Put('products/rule')
  async saveProductRule(
    @Book() scope: BookScope,
    @Body() dto: SaveProductRuleDto,
  ): Promise<ProductView[]> {
    await this.productMemory.saveRule(scope, dto.itemKey, dto.category);
    return this.productMemory.products(scope);
  }

  /** 2026-11-27: one item merged into another (`ProductMemoryService.mergeItems`). */
  @Post('products/merge')
  @HttpCode(200)
  async mergeProducts(
    @Book() scope: BookScope,
    @Body() dto: MergeProductsDto,
  ): Promise<ProductView[]> {
    await this.productMemory.mergeItems(scope, dto.from, dto.into);
    this.qbo.syncSoon(scope.bookId);
    return this.productMemory.products(scope);
  }

  /** Drop the customer's rule: their rows go back to the memory's / the transaction's category. */
  @Delete('products/rule')
  async resetProductRule(
    @Book() scope: BookScope,
    @Body() dto: ResetProductRuleDto,
  ): Promise<ProductView[]> {
    await this.productMemory.resetRule(scope, dto.itemKey);
    return this.productMemory.products(scope);
  }

  /**
   * Receipts, cheques and voice notes. Read and matched to a transaction in the
   * background (free). `transactionId` (a form field) adds them to that transaction.
   */
  @Post('attachments')
  @UseInterceptors(
    FilesInterceptor(
      'files',
      MAX_ATTACHMENTS_PER_REQUEST,
      ATTACHMENT_UPLOAD_OPTIONS,
    ),
  )
  uploadAttachments(
    @Book() scope: BookScope,
    @UploadedFiles() files: Express.Multer.File[],
    @Body('transactionId') rawTransactionId?: string,
    /** step2 (2026-11-11): uploaded inside a name's folder (and subfolder) on the Names tab. */
    @Body('name') name?: string,
    @Body('folderId') rawFolderId?: string,
  ): Promise<AttachmentView[]> {
    const transactionId = rawTransactionId ? Number(rawTransactionId) : null;
    if (
      transactionId !== null &&
      (!Number.isInteger(transactionId) || transactionId < 1)
    ) {
      throw new BadRequestException('transactionId must be a transaction id');
    }
    const folderId = rawFolderId ? Number(rawFolderId) : null;
    if (folderId !== null && (!Number.isInteger(folderId) || folderId < 1)) {
      throw new BadRequestException('folderId must be a folder id');
    }
    return this.attachments.upload(scope, files, transactionId, {
      name: typeof name === 'string' ? name : null,
      folderId,
    });
  }

  /** The Communication tab (step12): one row per channel, newest message first. */
  @Get('communications')
  communicationChannels(@Book() scope: BookScope): Promise<ChannelSummary[]> {
    return this.communications.channels(scope);
  }

  /** One channel's chat, newest first; `before` (ISO) pages back. */
  @Get('communications/:channel')
  communicationPage(
    @Book() scope: BookScope,
    @Param('channel') channel: string,
    @Query('before') before?: string,
  ): Promise<CommPage> {
    if (!isCommChannel(channel)) throw new NotFoundException();
    const at = before ? new Date(before) : null;
    if (at && Number.isNaN(at.getTime()))
      throw new BadRequestException('before must be a date');
    return this.communications.page(scope, channel, at);
  }

  /** Where to text receipts, and whether this customer's texts will be recognised. */
  @Get('intake')
  intake(@Book() scope: BookScope): Promise<IntakeView> {
    return this.attachments.intake(scope);
  }

  @Get('attachments')
  listAttachments(@Book() scope: BookScope): Promise<AttachmentView[]> {
    return this.attachments.list(scope);
  }

  @Get('attachments/:id/file')
  async attachmentFile(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Res({ passthrough: true }) res: Response,
    /** step9: `?original=1` = the whole image a cropped cheque was cut out of. */
    @Query('original') original?: string,
    /** step2 (2026-11-13): `?raw=1` = the picture as it arrived, before the clean-up pass. */
    @Query('raw') raw?: string,
  ): Promise<StreamableFile> {
    const f = await this.attachments.file(
      scope,
      id,
      original === '1',
      raw === '1',
    );
    res.set({
      'Content-Type': f.mimeType,
      'Content-Length': String(f.size),
      'Content-Disposition': attachment(f.filename, true),
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(f.stream);
  }

  @Patch('attachments/:id')
  setAttachmentTransaction(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetAttachmentTransactionDto,
  ): Promise<AttachmentView> {
    return this.attachments.setTransaction(
      scope,
      id,
      dto.transactionId ?? null,
    );
  }

  /** Replace the transaction's splits with the receipt's items. */
  @Post('attachments/:id/apply-items')
  applyAttachmentItems(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<AttachmentView> {
    return this.attachments.applyItems(scope, id);
  }

  /** "Read all again" over the files we could not read / link (`retryAll`). */
  @Post('attachments/retry-all')
  retryAttachments(
    @Book() scope: BookScope,
    @Body() dto: RetryAttachmentsDto,
  ): Promise<{ queued: number }> {
    return this.attachments.retryAll(scope, dto.ids);
  }

  @Post('attachments/:id/retry')
  retryAttachment(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<AttachmentView> {
    return this.attachments.retry(scope, id);
  }

  @Delete('attachments/:id')
  @HttpCode(204)
  removeAttachment(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.attachments.remove(scope, id);
  }

  @Post('statements')
  @UseInterceptors(
    FilesInterceptor('files', MAX_FILES_PER_REQUEST, STATEMENT_UPLOAD_OPTIONS),
  )
  upload(
    @Book() scope: BookScope,
    @UploadedFiles() files: Express.Multer.File[],
  ): Promise<StatementView[]> {
    return this.bookkeeping.upload(scope, files);
  }

  @Get('statements')
  list(@Book() scope: BookScope): Promise<StatementView[]> {
    return this.bookkeeping.list(scope);
  }

  /**
   * step11 (2026-11-23): the ledger one page of families at a time, filtered, searched and
   * sorted here (`LedgerQueryService`).
   */
  @Get('transactions/page')
  transactionPage(
    @Book() scope: BookScope,
    @Query() dto: LedgerQueryDto,
  ): Promise<LedgerPage> {
    const { query, offset, limit } = ledgerQueryOf(dto);
    return this.ledgerQuery.page(scope, query, offset, limit);
  }

  /** step11 (2026-11-23): the totals of the same query — counts, net, per category. */
  @Get('transactions/summary')
  transactionSummary(
    @Book() scope: BookScope,
    @Query() dto: LedgerQueryDto,
  ): Promise<LedgerSummary> {
    return this.ledgerQuery.summary(scope, ledgerQueryOf(dto).query);
  }

  @Get('transactions')
  transactions(
    @Book() scope: BookScope,
    @Query('statementIds') statementIds?: string,
  ): Promise<TransactionView[]> {
    const ids = statementIds
      ? statementIds
          .split(',')
          .map((s) => Number(s))
          .filter((n) => Number.isInteger(n) && n > 0)
      : undefined;
    return this.bookkeeping.transactions(scope, ids);
  }

  @Get('statements/:id/file')
  async file(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const f = await this.bookkeeping.file(scope, id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': String(f.size),
      'Content-Disposition': attachment(f.filename, true),
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(f.stream);
  }

  @Patch('statements/:id/account')
  moveStatement(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MoveStatementDto,
  ): Promise<StatementView> {
    return this.bookkeeping.moveStatement(scope, id, dto.accountName);
  }

  /** "Re-read all" under the Problems filter (`retryProblems`). */
  @Post('statements/retry-problems')
  retryProblems(@Book() scope: BookScope): Promise<{ queued: number }> {
    return this.bookkeeping.retryProblems(scope);
  }

  @Post('statements/:id/retry')
  retry(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StatementView> {
    return this.bookkeeping.retry(scope, id);
  }

  /** 2026-12-30: post a row that was skipped as already in the books (`keepDuplicate`). */
  @Post('statements/:id/duplicates/:index/keep')
  keepDuplicate(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
    @Param('index', ParseIntPipe) index: number,
  ): Promise<StatementView> {
    return this.bookkeeping.keepDuplicate(scope, id, index);
  }

  @Delete('statements/:id')
  @HttpCode(204)
  remove(
    @Book() scope: BookScope,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.bookkeeping.remove(scope, id);
  }

  /** The whole ledger, ALWAYS every statement combined. */
  @Get('export')
  async export(
    @Book() scope: BookScope,
    @Query('format') format: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (format !== 'xlsx' && format !== 'pdf') {
      throw new BadRequestException('format must be xlsx or pdf');
    }
    const owner = await this.ownerName(scope);
    const rows = await this.exporter.rowsFor(scope);
    const custom = await this.exporter.customFor(scope);
    const stamp = new Date().toISOString().slice(0, 10);
    const buf =
      format === 'xlsx'
        ? await this.exporter.excel(rows, owner, custom)
        : await this.exporter.pdf(rows, owner, custom);
    res.set({
      'Content-Type':
        format === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/pdf',
      'Content-Disposition': attachment(`ledger-${stamp}.${format}`),
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(buf);
  }

  /** Chart of accounts + income statement for `from…to`; balance sheet as of `to`. */
  @Get('reports')
  reports(
    @Book() scope: BookScope,
    @Query() q: ReportsQueryDto,
  ): Promise<ReportsView> {
    if (q.from && q.to && q.from > q.to) {
      throw new BadRequestException('from must be on or before to');
    }
    return this.reportsService.reports(scope, q.from ?? null, q.to ?? null);
  }

  /** The categories this customer may pick: the fixed chart, then their own. */
  @Get('accounts')
  accountList(@Book() scope: BookScope): Promise<AccountView[]> {
    return this.accounts.list(scope);
  }

  /** A category of the customer's own, for when nothing in the chart fits. */
  @Post('accounts')
  createAccount(
    @Book() scope: BookScope,
    @Body() dto: CreateAccountDto,
  ): Promise<AccountView> {
    return this.accounts.create(scope, dto);
  }

  /**
   * Move an account to another section ("drag it to Liabilities"). Its rows never change;
   * every report, the tax kind and the Names tab read the new type at once.
   */
  @Put('accounts/type')
  @HttpCode(204)
  setAccountType(
    @Book() scope: BookScope,
    @Body() dto: SetAccountTypeDto,
  ): Promise<void> {
    return this.accounts.setType(scope, dto.account, dto.type);
  }

  /**
   * step8: merge one account into another (Chart of accounts / Balance sheet: drag one onto
   * the other). A bank / card account with a folder only merges with another folder account.
   */
  @Post('accounts/merge')
  @HttpCode(204)
  mergeAccounts(
    @Book() scope: BookScope,
    @Body() dto: MergeAccountsDto,
  ): Promise<void> {
    return this.accounts.mergeAccounts(scope, dto.from, dto.into, dto.name);
  }

  /**
   * step2 (2026-11-08): rename an account (click its name on the Balance sheet / Income
   * statement, or a Bank feeds folder). 409 when the name is already an account (merge them).
   */
  @Post('accounts/rename')
  @HttpCode(204)
  renameAccount(
    @Book() scope: BookScope,
    @Body() dto: RenameAccountDto,
  ): Promise<void> {
    return this.accounts.renameAccount(scope, dto.from, dto.to);
  }

  /** Put a moved account back where the chart (or their own category) puts it. */
  @Delete('accounts/type')
  @HttpCode(204)
  resetAccountType(
    @Book() scope: BookScope,
    @Body() dto: ResetAccountTypeDto,
  ): Promise<void> {
    return this.accounts.resetType(scope, dto.account);
  }

  /** Set the currency of a statement account; its statements are converted from it. */
  @Put('accounts/currency')
  @HttpCode(204)
  setAccountCurrency(
    @Book() scope: BookScope,
    @Body() dto: SetAccountCurrencyDto,
  ): Promise<void> {
    return this.accounts.setCurrency(scope, dto.account, dto.currency);
  }

  /** Back to the currency read off each of the account's statements. */
  @Delete('accounts/currency')
  @HttpCode(204)
  resetAccountCurrency(
    @Book() scope: BookScope,
    @Body() dto: ResetAccountTypeDto,
  ): Promise<void> {
    return this.accounts.resetCurrency(scope, dto.account);
  }

  /** The currency the books are kept in, and the ones we have daily rates for. */
  @Get('currency')
  async currency(
    @Book() scope: BookScope,
  ): Promise<{ home: string; currencies: readonly string[] }> {
    return {
      home: await this.fx.home(scope),
      currencies: this.fx.currencies(),
    };
  }

  /**
   * Change the home currency. Nothing is rewritten: every reader converts on read, so the
   * ledger, reports and exports follow at once.
   */
  @Put('currency')
  async setCurrency(
    @Book() scope: BookScope,
    @Body() dto: SetCurrencyDto,
  ): Promise<{ home: string; currencies: readonly string[] }> {
    return {
      home: await this.fx.setHome(scope, dto.home),
      currencies: this.fx.currencies(),
    };
  }
}
