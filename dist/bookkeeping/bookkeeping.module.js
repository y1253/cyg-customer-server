"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BookkeepingModule = void 0;
const custom_columns_controller_1 = require("./custom-columns.controller");
const custom_columns_service_1 = require("./custom-columns.service");
const ledger_query_service_1 = require("./ledger-query.service");
const qbo_system_client_1 = require("../quickbooks-sync/qbo-system.client");
const quickbooks_sync_service_1 = require("../quickbooks-sync/quickbooks-sync.service");
const staff_transactions_controller_1 = require("./staff-transactions.controller");
const names_query_service_1 = require("./names-query.service");
const file_links_1 = require("./file-links");
const common_1 = require("@nestjs/common");
const openai_client_1 = require("../ai/openai.client");
const instructions_service_1 = require("../assistant/instructions.service");
const rules_service_1 = require("../assistant/rules.service");
const customer_auth_module_1 = require("../customer-auth/customer-auth.module");
const attachment_extractor_1 = require("./attachment-extractor");
const attachment_processor_service_1 = require("./attachment-processor.service");
const attachments_service_1 = require("./attachments.service");
const book_scope_guard_1 = require("./book-scope.guard");
const books_controller_1 = require("./books.controller");
const bookkeeping_controller_1 = require("./bookkeeping.controller");
const bookkeeping_service_1 = require("./bookkeeping.service");
const export_service_1 = require("./export.service");
const fx_service_1 = require("./fx.service");
const customer_accounts_service_1 = require("./customer-accounts.service");
const name_files_controller_1 = require("./name-files.controller");
const name_files_service_1 = require("./name-files.service");
const name_memory_service_1 = require("./name-memory.service");
const product_categorizer_1 = require("./product-categorizer");
const product_memory_service_1 = require("./product-memory.service");
const reports_service_1 = require("./reports.service");
const splits_service_1 = require("./splits.service");
const accruals_service_1 = require("./accruals.service");
const accrual_kinds_service_1 = require("./accrual-kinds.service");
const sub_names_service_1 = require("./sub-names.service");
const staff_book_guard_1 = require("./staff-book.guard");
const staff_rules_controller_1 = require("./staff-rules.controller");
const staff_rules_service_1 = require("./staff-rules.service");
const statement_extractor_1 = require("./statement-extractor");
const statement_images_service_1 = require("./statement-images.service");
const statement_processor_service_1 = require("./statement-processor.service");
const statement_errors_service_1 = require("./statement-errors.service");
const tax_service_1 = require("./tax.service");
const communications_service_1 = require("./communications.service");
const document_pipeline_1 = require("./pipeline/document-pipeline");
const ocr_service_1 = require("./pipeline/ocr.service");
const split_rules_service_1 = require("./split-rules.service");
const qbo_import_service_1 = require("./qbo-import.service");
const qbo_pull_service_1 = require("./qbo-pull.service");
const staff_qbo_import_controller_1 = require("./staff-qbo-import.controller");
let BookkeepingModule = class BookkeepingModule {
};
exports.BookkeepingModule = BookkeepingModule;
exports.BookkeepingModule = BookkeepingModule = __decorate([
    (0, common_1.Module)({
        imports: [customer_auth_module_1.CustomerAuthModule],
        controllers: [
            books_controller_1.BooksController,
            bookkeeping_controller_1.BookkeepingController,
            custom_columns_controller_1.CustomColumnsController,
            staff_rules_controller_1.StaffRulesController,
            staff_qbo_import_controller_1.StaffQboImportController,
            staff_transactions_controller_1.StaffTransactionsController,
            file_links_1.FileLinkController,
            name_files_controller_1.NameFilesController,
            name_files_controller_1.PhoneUploadController,
        ],
        providers: [
            ledger_query_service_1.LedgerQueryService,
            names_query_service_1.NamesQueryService,
            attachment_extractor_1.AttachmentExtractor,
            attachment_processor_service_1.AttachmentProcessorService,
            attachments_service_1.AttachmentsService,
            bookkeeping_service_1.BookkeepingService,
            book_scope_guard_1.BookScopeGuard,
            communications_service_1.CommunicationsService,
            customer_accounts_service_1.CustomerAccountsService,
            custom_columns_service_1.CustomColumnsService,
            document_pipeline_1.DocumentPipeline,
            file_links_1.FileLinkService,
            fx_service_1.FxService,
            instructions_service_1.InstructionsService,
            export_service_1.LedgerExportService,
            name_files_service_1.NameFilesService,
            name_memory_service_1.NameMemoryService,
            ocr_service_1.OcrService,
            openai_client_1.OpenAiClient,
            product_categorizer_1.ProductCategorizer,
            product_memory_service_1.ProductMemoryService,
            reports_service_1.ReportsService,
            rules_service_1.RulesService,
            split_rules_service_1.SplitRulesService,
            splits_service_1.SplitsService,
            accruals_service_1.AccrualsService,
            accrual_kinds_service_1.AccrualKindsService,
            sub_names_service_1.SubNamesService,
            qbo_system_client_1.QboSystemClient,
            quickbooks_sync_service_1.QuickBooksSyncService,
            qbo_import_service_1.QboImportService,
            qbo_pull_service_1.QboPullService,
            staff_book_guard_1.StaffBookGuard,
            staff_rules_service_1.StaffRulesService,
            statement_errors_service_1.StatementErrorsService,
            statement_extractor_1.StatementExtractor,
            statement_images_service_1.StatementImagesService,
            statement_processor_service_1.StatementProcessorService,
            tax_service_1.TaxService,
        ],
        exports: [
            attachment_processor_service_1.AttachmentProcessorService,
            attachments_service_1.AttachmentsService,
            bookkeeping_service_1.BookkeepingService,
            book_scope_guard_1.BookScopeGuard,
            customer_accounts_service_1.CustomerAccountsService,
            custom_columns_service_1.CustomColumnsService,
            file_links_1.FileLinkService,
            instructions_service_1.InstructionsService,
            export_service_1.LedgerExportService,
            name_memory_service_1.NameMemoryService,
            reports_service_1.ReportsService,
            rules_service_1.RulesService,
            split_rules_service_1.SplitRulesService,
            quickbooks_sync_service_1.QuickBooksSyncService,
            splits_service_1.SplitsService,
            staff_book_guard_1.StaffBookGuard,
            statement_errors_service_1.StatementErrorsService,
            sub_names_service_1.SubNamesService,
            tax_service_1.TaxService,
        ],
    })
], BookkeepingModule);
//# sourceMappingURL=bookkeeping.module.js.map