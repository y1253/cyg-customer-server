import { CustomColumnsController } from './custom-columns.controller';
import { CustomColumnsService } from './custom-columns.service';
import { LedgerQueryService } from './ledger-query.service';
import { QboSystemClient } from '../quickbooks-sync/qbo-system.client';
import { QuickBooksSyncService } from '../quickbooks-sync/quickbooks-sync.service';
import { StaffTransactionsController } from './staff-transactions.controller';
import { NamesQueryService } from './names-query.service';
import { FileLinkController, FileLinkService } from './file-links';
import { Module } from '@nestjs/common';
import { OpenAiClient } from '../ai/openai.client';
import { InstructionsService } from '../assistant/instructions.service';
import { RulesService } from '../assistant/rules.service';
import { CustomerAuthModule } from '../customer-auth/customer-auth.module';
import { AttachmentExtractor } from './attachment-extractor';
import { AttachmentProcessorService } from './attachment-processor.service';
import { AttachmentsService } from './attachments.service';
import { BookScopeGuard } from './book-scope.guard';
import { BooksController } from './books.controller';
import { BookkeepingController } from './bookkeeping.controller';
import { BookkeepingService } from './bookkeeping.service';
import { LedgerExportService } from './export.service';
import { FxService } from './fx.service';
import { CustomerAccountsService } from './customer-accounts.service';
import {
  NameFilesController,
  PhoneUploadController,
} from './name-files.controller';
import { NameFilesService } from './name-files.service';
import { NameMemoryService } from './name-memory.service';
import { ProductCategorizer } from './product-categorizer';
import { ProductMemoryService } from './product-memory.service';
import { ReportsService } from './reports.service';
import { SplitsService } from './splits.service';
import { AccrualsService } from './accruals.service';
import { AccrualKindsService } from './accrual-kinds.service';
import { SubNamesService } from './sub-names.service';
import { StaffBookGuard } from './staff-book.guard';
import { StaffRulesController } from './staff-rules.controller';
import { StaffRulesService } from './staff-rules.service';
import { StatementExtractor } from './statement-extractor';
import { StatementImagesService } from './statement-images.service';
import { StatementProcessorService } from './statement-processor.service';
import { StatementErrorsService } from './statement-errors.service';
import { TaxService } from './tax.service';
import { CommunicationsService } from './communications.service';
import { DocumentPipeline } from './pipeline/document-pipeline';
import { OcrService } from './pipeline/ocr.service';
import { SplitRulesService } from './split-rules.service';

import { QboImportService } from './qbo-import.service';
import { QboPullService } from './qbo-pull.service';
import { StaffQboImportController } from './staff-qbo-import.controller';
@Module({
  imports: [CustomerAuthModule],
  controllers: [
    BooksController,
    BookkeepingController,
    CustomColumnsController,
    StaffRulesController,
    StaffQboImportController,
    StaffTransactionsController,
    FileLinkController,
    NameFilesController,
    PhoneUploadController,
  ],
  providers: [
    LedgerQueryService,
    NamesQueryService,
    AttachmentExtractor,
    AttachmentProcessorService,
    AttachmentsService,
    BookkeepingService,
    BookScopeGuard,
    CommunicationsService,
    CustomerAccountsService,
    CustomColumnsService,
    DocumentPipeline,
    FileLinkService,
    FxService,
    InstructionsService,
    LedgerExportService,
    NameFilesService,
    NameMemoryService,
    OcrService,
    OpenAiClient,
    ProductCategorizer,
    ProductMemoryService,
    ReportsService,
    RulesService,
    SplitRulesService,
    SplitsService,
    AccrualsService,
    AccrualKindsService,
    SubNamesService,
    QboSystemClient,
    QuickBooksSyncService,
    QboImportService,
    QboPullService,
    StaffBookGuard,
    StaffRulesService,
    StatementErrorsService,
    StatementExtractor,
    StatementImagesService,
    StatementProcessorService,
    TaxService,
  ],
  // The AI assistant (step11) works through the same services the website uses.
  exports: [
    AttachmentProcessorService,
    AttachmentsService,
    BookkeepingService,
    BookScopeGuard,
    CustomerAccountsService,
    CustomColumnsService,
    FileLinkService,
    InstructionsService,
    LedgerExportService,
    NameMemoryService,
    ReportsService,
    RulesService,
    SplitRulesService,
    QuickBooksSyncService,
    SplitsService,
    StaffBookGuard,
    StatementErrorsService,
    SubNamesService,
    TaxService,
  ],
})
export class BookkeepingModule {}
