import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  QuickBooksSyncService,
  type QboRenameResult,
} from '../quickbooks-sync/quickbooks-sync.service';
import { CustomerAccountsService } from './customer-accounts.service';
import {
  CustomColumnsService,
  type CustomColumnView,
  type CustomNameAnswerView,
} from './custom-columns.service';
import {
  AddColumnOptionDto,
  CustomNameAnswerDto,
} from './dto/custom-column.dto';
import {
  CreateAccountDto,
  CreateAgencyDto,
  NameGroupDto,
  SplitGroupDto,
  UpdateAgencyDto,
  UpdateSplitGroupDto,
  SetNameAgenciesDto,
  SetNameFieldsDto,
  SetNameGroupDto,
  SetSubNameCategoryDto,
  SubNameSettingsDto,
  MergeNamesDto,
  ResetNameRuleDto,
  ResetProductRuleDto,
  SaveNameRuleDto,
  MergeProductsDto,
  SaveProductRuleDto,
} from './dto/agency.dto';
import { NameMemoryService } from './name-memory.service';
import { ProductMemoryService } from './product-memory.service';
import {
  mergeNamesAndQuickBooks,
  staffNames,
  type StaffNameView,
} from './merge-names';
import { bookLabel } from './scope';
import { Staff, StaffBookGuard, type StaffBook } from './staff-book.guard';
import {
  NamesPageDto,
  namesPageOf,
  PayeesPageDto,
  SeparatePayeeDto,
} from './dto/names-page.dto';
import { parsePayeeFilter } from './payees.util';
import {
  StaffRulesService,
  type StaffItemsPage,
  type StaffNamesPage,
  type StaffPayeesPage,
  type StaffRulesView,
} from './staff-rules.service';
import { SubNamesService, type SubNameView } from './sub-names.service';
import {
  TaxService,
  type NamesView,
  type TaxSettingsView,
} from './tax.service';

/**
 * 2026-11-27: everything the customer site's Names tab shows, for the internal Rules tab's
 * name editor — the names (descriptions, group, profile, split-rule picks), the sub-names,
 * the split rules / groups, and the book's own columns with each name's default answer.
 */
export interface StaffNamesFull {
  /** step8 (2026-12-03): after a rename — what QuickBooks did (absent = nothing to do). */
  quickbooks?: QboRenameResult;
  names: NamesView;
  subNames: SubNameView[];
  tax: TaxSettingsView;
  columns: CustomColumnView[];
  nameAnswers: CustomNameAnswerView[];
}

/**
 * `/api/staff/books/:companyId/rules` — the customer's own rules for one company's book,
 * for the internal app's "Rules" tab (step2). Called ONLY by the internal API, which checks
 * the staff member's access and role and signs a `staff-book` token (`StaffBookGuard`).
 * Saving and removing run the customer's own code paths, so their rows are re-filed now.
 */
@Controller('staff/books/:companyId/rules')
@UseGuards(StaffBookGuard)
export class StaffRulesController {
  private readonly logger = new Logger(StaffRulesController.name);

  constructor(
    private readonly rules: StaffRulesService,
    private readonly accounts: CustomerAccountsService,
    private readonly nameMemory: NameMemoryService,
    private readonly productMemory: ProductMemoryService,
    private readonly qbo: QuickBooksSyncService,
    private readonly tax: TaxService,
    private readonly subNames: SubNamesService,
    private readonly columns: CustomColumnsService,
    private readonly prisma: PrismaService,
  ) {}

  private async full(staff: StaffBook): Promise<StaffNamesFull> {
    const [names, subNames, tax, columns] = await Promise.all([
      this.tax.names(staff.scope),
      this.subNames.list(staff.scope),
      this.tax.settings(staff.scope),
      this.columns.view(staff.scope),
    ]);
    return {
      names,
      subNames,
      tax,
      columns: columns.columns,
      nameAnswers: columns.nameAnswers,
    };
  }

  /** A staff change to a name's settings: logged, QuickBooks follows, the fresh view back. */
  private async changed(
    staff: StaffBook,
    what: string,
  ): Promise<StaffNamesFull> {
    this.log(staff, what);
    this.qbo.syncSoon(staff.scope.bookId);
    return this.full(staff);
  }

  /** 2026-11-27: the whole Names-tab view, for the internal name editor. */
  @Get('names-full')
  namesFull(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
  ): Promise<StaffNamesFull> {
    return this.full(staff);
  }

  @Put('names/group')
  async setNameGroup(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: SetNameGroupDto,
  ): Promise<StaffNamesFull> {
    await this.tax.setNameGroup(staff.scope, dto.name, dto.group ?? null);
    return this.changed(
      staff,
      `put "${dto.name}" in group ${dto.group ?? '(its category)'}`,
    );
  }

  @Put('names/fields')
  async setNameFields(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: SetNameFieldsDto,
  ): Promise<StaffNamesFull> {
    await this.tax.setNameFields(staff.scope, dto.name, dto.fields);
    this.qbo.pushProfileSoon(staff.scope, { name: dto.name });
    return this.changed(staff, `saved the profile of "${dto.name}"`);
  }

  @Post('name-groups')
  async createNameGroup(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: NameGroupDto,
  ): Promise<StaffNamesFull> {
    await this.tax.createNameGroup(staff.scope, dto.name);
    return this.changed(staff, `made the name group "${dto.name}"`);
  }

  @Put('names/agencies')
  async setNameAgencies(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: SetNameAgenciesDto,
  ): Promise<StaffNamesFull> {
    await this.tax.setNameAgencies(
      staff.scope,
      dto.name,
      dto.agencyIds,
      dto.alone === true,
    );
    return this.changed(
      staff,
      `set the split rules of "${dto.name}" to [${dto.agencyIds.join(', ')}]`,
    );
  }

  /**
   * A description (DESCRIPTION) or a "description contains" text (CONTAINS) tied to a name
   * or a sub-name — the customer's own rule path; another name's link is a 409 unless
   * `replace`.
   */
  @Put('names/description-rule')
  async saveDescriptionRule(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: SaveNameRuleDto,
  ): Promise<StaffNamesFull> {
    const { name, category } = await this.accounts.editValues(staff.scope, dto);
    await this.nameMemory.saveRule(staff.scope, {
      matchType: dto.matchType,
      matchKey: dto.matchKey,
      name,
      category,
      scope: 'ALWAYS',
      replace: dto.replace,
      subNameId: dto.subNameId ?? null,
    });
    return this.changed(
      staff,
      `saved ${dto.matchType} rule "${dto.matchKey}" → ${name ?? '—'}`,
    );
  }

  @Delete('names/description-rule')
  async resetDescriptionRule(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: ResetNameRuleDto,
  ): Promise<StaffNamesFull> {
    await this.nameMemory.resetRule(staff.scope, dto);
    return this.changed(
      staff,
      `removed ${dto.matchType} rule "${dto.matchKey}"`,
    );
  }

  @Patch('sub-names/:id/settings')
  async setSubNameSettings(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('id', ParseIntPipe) id: number,
    @Staff() staff: StaffBook,
    @Body() dto: SubNameSettingsDto,
  ): Promise<StaffNamesFull> {
    await this.subNames.setSettings(staff.scope, id, dto);
    // step8 (2026-12-03): a linked sub-name's new name reaches QuickBooks, push on or off;
    // staff see when QuickBooks did not take it (`quickbooks`).
    const quickbooks =
      dto.name !== undefined
        ? await this.qbo.renameLinked(staff.scope, { subNameId: id })
        : null;
    this.qbo.pushProfileSoon(staff.scope, { subNameId: id });
    return {
      ...(await this.changed(staff, `changed the settings of sub-name #${id}`)),
      ...(quickbooks && { quickbooks }),
    };
  }

  /** step11 part 5 (2026-11-29): a sub-name's category — every row of it moves. */
  @Patch('sub-names/:id')
  async setSubNameCategory(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('id', ParseIntPipe) id: number,
    @Staff() staff: StaffBook,
    @Body() dto: SetSubNameCategoryDto,
  ): Promise<StaffNamesFull> {
    await this.subNames.setCategory(staff.scope, id, dto.category);
    return this.changed(
      staff,
      `moved sub-name #${id} to category "${dto.category}"`,
    );
  }

  /** step11 part 5: a name's LAST sub-name removed — its rows go back to the name. */
  @Delete('sub-names/:id')
  async removeSubName(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('id', ParseIntPipe) id: number,
    @Staff() staff: StaffBook,
  ): Promise<StaffNamesFull> {
    await this.subNames.remove(staff.scope, id);
    return this.changed(staff, `removed sub-name #${id}`);
  }

  /** A name's / sub-name's default answer in one of the book's columns (fills its empty cells). */
  @Put('custom-columns/:id/names')
  async setNameAnswer(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('id', ParseIntPipe) id: number,
    @Staff() staff: StaffBook,
    @Body() dto: CustomNameAnswerDto,
  ): Promise<StaffNamesFull> {
    await this.columns.setNameAnswer(
      staff.scope,
      id,
      { name: dto.name, subNameId: dto.subNameId },
      { value: dto.value ?? null, dropDownId: dto.dropDownId ?? null },
    );
    return this.changed(
      staff,
      `set column #${id}'s default for ${dto.name ?? `sub-name #${dto.subNameId}`}`,
    );
  }

  /**
   * 2026-12-01: the Rules tab's Names list one page at a time (40), searched here — the
   * customer site's own `names/page`, every group.
   */
  @Get('names-page')
  namesPage(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Query() dto: NamesPageDto,
  ): Promise<StaffNamesPage> {
    const { q, offset, limit } = namesPageOf(dto);
    return this.rules.namesPage(staff.scope, q, offset, limit);
  }

  /**
   * step8 (2026-12-03): the Names list as QuickBooks lays out its payees — no parent and
   * sub-name tree (the customer site keeps it).
   */
  @Get('payees-page')
  payeesPage(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Query() dto: PayeesPageDto,
  ): Promise<StaffPayeesPage> {
    const { q, offset, limit } = namesPageOf(dto);
    return this.rules.payeesPage(
      staff.scope,
      q,
      parsePayeeFilter(dto.type),
      offset,
      limit,
    );
  }

  /**
   * step8 part 2: a QuickBooks payee with no transactions gets its (linked) book name, so its
   * editor has every option. Write route — the guard needs `canEdit`.
   */
  @Post('payees/:qboId/name')
  adoptPayee(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('qboId') qboId: string,
    @Staff() staff: StaffBook,
  ): Promise<{ name: string }> {
    if (!/^\d{1,20}$/.test(qboId))
      throw new BadRequestException('Not a QuickBooks id');
    return this.rules.adoptPayee(staff.scope, qboId);
  }

  /**
   * step12 (request #49): a payee our categories share becomes one QuickBooks payee per category.
   * Write route — the guard needs `canEdit`.
   */
  @Post('payees/:qboId/separate')
  separatePayee(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('qboId') qboId: string,
    @Staff() staff: StaffBook,
    @Body() dto: SeparatePayeeDto,
  ): Promise<{ names: string[]; moved: number; locked: number }> {
    if (!/^\d{1,20}$/.test(qboId))
      throw new BadRequestException('Not a QuickBooks id');
    return this.rules.separatePayee(staff.scope, qboId, dto.history);
  }

  /** 2026-12-01: the Rules tab's Receipt items one page at a time (100), searched here. */
  @Get('items-page')
  itemsPage(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Query() dto: NamesPageDto,
  ): Promise<StaffItemsPage> {
    const { q, offset } = namesPageOf(dto);
    const limit = Math.min(Math.max(Number(dto.limit ?? 100), 1), 200);
    return this.rules.itemsPage(staff.scope, q, offset, limit);
  }

  /** step11 part 2 (2026-11-26): every name with its sub-names — the Rules tab's drag list. */
  @Get('names-list')
  namesList(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
  ): Promise<StaffNameView[]> {
    return staffNames(this.tax, this.subNames, staff.scope);
  }

  /**
   * step11 part 2: a name / sub-name dragged onto another in the Rules tab — the customer's
   * own merge (`SubNamesService.merge`), then the push (`mergeNamesAndQuickBooks` — step11
   * part 7: QuickBooks itself is never merged).
   */
  @Post('names/merge')
  @HttpCode(200)
  async mergeNames(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: MergeNamesDto,
  ): Promise<StaffNameView[]> {
    await mergeNamesAndQuickBooks(
      this.prisma,
      this.subNames,
      this.qbo,
      staff.scope,
      dto,
    );
    this.log(
      staff,
      `merged ${dto.from ?? `sub-name #${dto.fromSubNameId}`} into ${dto.into ?? `sub-name #${dto.intoSubNameId}`}`,
    );
    return staffNames(this.tax, this.subNames, staff.scope);
  }

  @Get()
  view(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
  ): Promise<StaffRulesView> {
    return this.rules.view(staff.scope);
  }

  @Put('names')
  async saveNameRule(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: SaveNameRuleDto,
  ): Promise<StaffRulesView> {
    const { name, category } = await this.accounts.editValues(staff.scope, dto);
    // step11.md (2026-11-25): a renamed payee is renamed in QuickBooks too.
    const pushedAs =
      dto.matchType === 'NAME' && name
        ? await this.qbo.pushedPayee(staff.scope, dto.matchKey)
        : null;
    // Staff always edit the saved rule, never a one-time change — and their word moves a
    // description already linked to another name (step2: no RULE_CONFLICT for staff).
    await this.nameMemory.saveRule(staff.scope, {
      matchType: dto.matchType,
      matchKey: dto.matchKey,
      name,
      category,
      scope: 'ALWAYS',
      replace: true,
    });
    // step8 (2026-12-03): a linked payee is renamed by its id, push on or off; staff see
    // when QuickBooks did not take the new name (`quickbooks`).
    const quickbooks =
      dto.matchType === 'NAME'
        ? await this.qbo.renameName(staff.scope, pushedAs, name)
        : null;
    // step11 part 4: a new category (or name) re-files rows — they go to QuickBooks now.
    this.qbo.syncSoon(staff.scope.bookId);
    this.log(staff, `saved ${dto.matchType} rule "${dto.matchKey}"`);
    return {
      ...(await this.rules.view(staff.scope)),
      ...(quickbooks && { quickbooks }),
    };
  }

  @Delete('names')
  async resetNameRule(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: ResetNameRuleDto,
  ): Promise<StaffRulesView> {
    await this.nameMemory.resetRule(staff.scope, dto);
    this.qbo.syncSoon(staff.scope.bookId);
    this.log(staff, `removed ${dto.matchType} rule "${dto.matchKey}"`);
    return this.rules.view(staff.scope);
  }

  @Put('items')
  async saveItemRule(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: SaveProductRuleDto,
  ): Promise<StaffRulesView> {
    await this.productMemory.saveRule(staff.scope, dto.itemKey, dto.category);
    this.log(staff, `saved item rule "${dto.itemKey}"`);
    return this.rules.view(staff.scope);
  }

  /** 2026-11-27: a receipt item dragged onto another in the Rules tab — one product. */
  @Post('items/merge')
  @HttpCode(200)
  async mergeItems(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: MergeProductsDto,
  ): Promise<StaffRulesView> {
    await this.productMemory.mergeItems(staff.scope, dto.from, dto.into);
    this.qbo.syncSoon(staff.scope.bookId);
    this.log(staff, `merged item "${dto.from}" into "${dto.into}"`);
    return this.rules.view(staff.scope);
  }

  @Delete('items')
  async resetItemRule(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: ResetProductRuleDto,
  ): Promise<StaffRulesView> {
    await this.productMemory.resetRule(staff.scope, dto.itemKey);
    this.log(staff, `removed item rule "${dto.itemKey}"`);
    return this.rules.view(staff.scope);
  }

  // ── step8 (2026-12-02): new categories / class options, split rules and groups ──

  /**
   * A category of the customer's own (Income / Expense / Asset / Liability / Equity), made in
   * QuickBooks too while the push is on. Answers the account, whether QuickBooks has it now.
   */
  @Post('accounts')
  @HttpCode(200)
  async createAccount(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: CreateAccountDto,
  ): Promise<{ name: string; type: string; inQuickBooks: boolean }> {
    const account = await this.accounts.create(staff.scope, dto);
    const inQuickBooks = await this.qbo.ensureAccount(
      staff.scope,
      account.name,
      account.type,
    );
    this.log(staff, `made the ${account.type} category "${account.name}"`);
    return { name: account.name, type: account.type, inQuickBooks };
  }

  /** One more option of a dropdown column — a class is made in QuickBooks too. */
  @Post('custom-columns/:columnId/options')
  @HttpCode(200)
  async addColumnOption(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('columnId', ParseIntPipe) columnId: number,
    @Staff() staff: StaffBook,
    @Body() dto: AddColumnOptionDto,
  ): Promise<{ id: number; label: string; inQuickBooks: boolean }> {
    const option = await this.columns.addOption(
      staff.scope,
      columnId,
      dto.label,
    );
    const inQuickBooks =
      option.qboKind === 'CLASS'
        ? await this.qbo.ensureClass(staff.scope, option.label)
        : false;
    this.log(staff, `added option "${option.label}" to column #${columnId}`);
    return { id: option.id, label: option.label, inQuickBooks };
  }

  /** A split rule (the customer site's "New split rule"). Answers its id with the view. */
  @Post('agencies')
  @HttpCode(200)
  async createAgency(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: CreateAgencyDto,
  ): Promise<StaffNamesFull & { createdId: number }> {
    const made = await this.tax.createAgency(staff.scope, dto);
    const full = await this.changed(
      staff,
      `made the split rule "${made.name}"`,
    );
    return { ...full, createdId: made.id };
  }

  @Patch('agencies/:id')
  async updateAgency(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('id', ParseIntPipe) id: number,
    @Staff() staff: StaffBook,
    @Body() dto: UpdateAgencyDto,
  ): Promise<StaffNamesFull> {
    await this.tax.updateAgency(staff.scope, id, dto);
    return this.changed(staff, `changed split rule #${id}`);
  }

  @Delete('agencies/:id')
  async removeAgency(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('id', ParseIntPipe) id: number,
    @Staff() staff: StaffBook,
  ): Promise<StaffNamesFull> {
    await this.tax.removeAgency(staff.scope, id);
    return this.changed(staff, `removed split rule #${id}`);
  }

  /** A split group (rules that cut the same amount together). Answers its id with the view. */
  @Post('split-groups')
  @HttpCode(200)
  async createSplitGroup(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Staff() staff: StaffBook,
    @Body() dto: SplitGroupDto,
  ): Promise<StaffNamesFull & { createdId: number }> {
    const made = await this.tax.createGroup(staff.scope, dto);
    const full = await this.changed(
      staff,
      `made the split group "${made.name}"`,
    );
    return { ...full, createdId: made.id };
  }

  @Patch('split-groups/:id')
  async updateSplitGroup(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('id', ParseIntPipe) id: number,
    @Staff() staff: StaffBook,
    @Body() dto: UpdateSplitGroupDto,
  ): Promise<StaffNamesFull> {
    await this.tax.updateGroup(staff.scope, id, dto);
    return this.changed(staff, `changed split group #${id}`);
  }

  @Delete('split-groups/:id')
  async removeSplitGroup(
    @Param('companyId', ParseIntPipe) _companyId: number,
    @Param('id', ParseIntPipe) id: number,
    @Staff() staff: StaffBook,
  ): Promise<StaffNamesFull> {
    await this.tax.removeGroup(staff.scope, id);
    return this.changed(staff, `removed split group #${id}`);
  }

  private log(staff: StaffBook, what: string): void {
    this.logger.log(
      `staff user #${staff.staffUserId} ${what} for ${bookLabel(staff.scope)}`,
    );
  }
}
