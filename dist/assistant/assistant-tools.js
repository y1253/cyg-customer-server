"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
var AssistantTools_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.AssistantTools = exports.WRITE_TOOL_NAMES = exports.ASSISTANT_TOOLS = exports.READ_TOOLS = exports.NOT_UNDERSTOOD_WARNING = void 0;
exports.toolsFor = toolsFor;
const custom_columns_service_1 = require("../bookkeeping/custom-columns.service");
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const prisma_service_1 = require("../prisma/prisma.service");
const attachment_processor_service_1 = require("../bookkeeping/attachment-processor.service");
const attachments_service_1 = require("../bookkeeping/attachments.service");
const bookkeeping_service_1 = require("../bookkeeping/bookkeeping.service");
const statement_errors_service_1 = require("../bookkeeping/statement-errors.service");
const sub_names_service_1 = require("../bookkeeping/sub-names.service");
const customer_accounts_service_1 = require("../bookkeeping/customer-accounts.service");
const name_memory_service_1 = require("../bookkeeping/name-memory.service");
const reports_service_1 = require("../bookkeeping/reports.service");
const scope_1 = require("../bookkeeping/scope");
const splits_service_1 = require("../bookkeeping/splits.service");
const tax_service_1 = require("../bookkeeping/tax.service");
const file_links_1 = require("../bookkeeping/file-links");
const assistant_prompt_1 = require("./assistant-prompt");
const book_switch_1 = require("./book-switch");
const customer_messenger_service_1 = require("../messaging/customer-messenger.service");
const rules_service_1 = require("./rules.service");
const ai_schedules_store_1 = require("../schedules/ai-schedules.store");
const rules_util_1 = require("./rules.util");
const transaction_filter_util_1 = require("./transaction-filter.util");
const statement_list_util_1 = require("./statement-list.util");
const links_util_1 = require("./links.util");
const communications_history_service_1 = require("./communications-history.service");
const customer_outbox_service_1 = require("./customer-outbox.service");
const ai_contacts_service_1 = require("../ai-contacts/ai-contacts.service");
const phone_number_util_1 = require("../customer-auth/phone-number.util");
const feature_requests_store_1 = require("../feature-requests/feature-requests.store");
const request_filer_service_1 = require("../feature-requests/request-filer.service");
function textsToOthersPerDay() {
    const n = Number(process.env.AI_TEXTS_TO_OTHERS_PER_DAY);
    return Number.isFinite(n) && n >= 0 ? n : 10;
}
const MAX_RESULT_CHARS = 12_000;
exports.NOT_UNDERSTOOD_WARNING = "Filed where you said, but I couldn't see why it matches — please double-check.";
const str = { type: 'string' };
const int = { type: 'integer' };
const num = { type: 'number' };
const day = { type: 'string', description: 'YYYY-MM-DD' };
const obj = (properties, required = []) => ({
    type: 'object',
    properties,
    required,
    additionalProperties: false,
});
exports.READ_TOOLS = [
    {
        name: 'list_custom_columns',
        description: 'The customer\'s OWN ledger columns in this book (step8: e.g. "Business" with options 1 / 2 / 3): each column\'s id, name, type (TEXT any text, LETTERS text only, NUMBER number only, DROPDOWN one of its options, DATE a date YYYY-MM-DD), min / max characters and options, plus how many transactions have an answer and (step9) the names / sub-names with a DEFAULT answer in it. Read it before set_custom_column.',
        parameters: obj({}),
    },
    {
        name: 'list_statements',
        description: 'This book\'s bank / card statements: first ONE line per account (every account, always), then the statements (id, account, period, status, rows), newest period first. Filter by account (words of its name, e.g. "american express 1004"), period or status — never conclude a statement is missing from a cut list; filter by its account instead.',
        parameters: obj({
            account: {
                type: 'string',
                description: 'account name contains these words',
            },
            from: day,
            to: day,
            status: {
                type: 'string',
                enum: [
                    'UPLOADED',
                    'PENDING',
                    'PROCESSING',
                    'DONE',
                    'NEEDS_REVIEW',
                    'FAILED',
                ],
            },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
        }),
    },
    {
        name: 'list_statement_errors',
        description: "step9: the statements' SAVED errors (each with errorId, statementId, kind, title, the customer's text, source SYSTEM = a check found it / AI = recorded by an AI). Open ones only unless includeResolved. Kinds: BALANCE (rows don't match its balances — needs review), ENDING (opening ± rows ≠ closing), RUNNING (the running balance on its last row ≠ its closing), MISMATCH / MISSING (doesn't carry over from the statement before / a gap), NO_OPENING (no starting balance printed and none could be worked out), NO_BALANCES (balances not read, nothing checked), OTHER (an AI recorded it). A check's error clears by itself once its cause is fixed. Read it after every statement fix and say only what it shows.",
        parameters: obj({
            statementId: int,
            includeResolved: { type: 'boolean' },
        }),
    },
    {
        name: 'search_transactions',
        description: 'Find transactions (and splits) in this book. All filters optional. Returns the count and total of ALL matches plus up to `limit` rows (newest first). Use for questions like "transactions from March" or "how much at Costco".',
        parameters: obj({
            from: day,
            to: day,
            name: { type: 'string', description: 'payee name contains' },
            category: { type: 'string', description: 'category contains' },
            text: {
                type: 'string',
                description: 'name, description or item contains',
            },
            minAmount: num,
            maxAmount: num,
            direction: { type: 'string', enum: ['in', 'out'] },
            limit: { type: 'integer', minimum: 1, maximum: 200 },
        }),
    },
    {
        name: 'get_reports',
        description: 'Chart of accounts, income statement and balance sheet for a period (dates optional = everything).',
        parameters: obj({ from: day, to: day }),
    },
    {
        name: 'list_names',
        description: 'Every payee name with its category and row count (the Names tab).',
        parameters: obj({}),
    },
    {
        name: 'list_categories',
        description: 'Every category the customer may use: the chart plus their own.',
        parameters: obj({}),
    },
    {
        name: 'list_attachments',
        description: 'Receipts, cheques, voice notes and other files (letters, screenshots — status DOCUMENT) in this book, newest first.',
        parameters: obj({
            status: {
                type: 'string',
                enum: [
                    'PENDING',
                    'PROCESSING',
                    'MATCHED',
                    'UNMATCHED',
                    'FAILED',
                    'DOCUMENT',
                ],
            },
        }),
    },
    {
        name: 'get_attachment',
        description: 'One attachment: what was read off it, its status and why it matched or not.',
        parameters: obj({ attachmentId: int }, ['attachmentId']),
    },
    {
        name: 'look_at_file',
        description: "Look at a picture or PDF of this book again with the vision model and get the answer to your question about it: what it says (any language — Yiddish, Hebrew too), a translation, what a letter / request / screenshot asks. A file's writtenOnIt / reading.text already holds its words — answer from those first (translate them yourself) and call this only when they are missing or the customer needs more. The result repeats writtenOnIt. You CAN read pictures: never tell the customer you cannot read or translate one. Nothing is changed. Takes a few seconds.",
        parameters: obj({
            attachmentId: int,
            question: {
                type: 'string',
                description: 'What you want to know, e.g. "Translate it to English" or "What is the total?"',
            },
        }, ['attachmentId', 'question']),
    },
    {
        name: 'find_match_candidates',
        description: "Search transactions an attachment could belong to, wider than the automatic matcher. Use the customer's hints (date range, amount, a word from the payee or description).",
        parameters: obj({ attachmentId: int, from: day, to: day, amount: num, text: str }, ['attachmentId']),
    },
    {
        name: 'list_rules',
        description: 'The rules learned for this book.',
        parameters: obj({}),
    },
    {
        name: 'get_link',
        description: 'A link the customer can open (no sign-in, works 7 days) to a file of this book: a statement PDF (statementId), an attachment (attachmentId), the financial report for a period (from/to), or the whole ledger (format pdf or xlsx). Use when they want to see, download or forward something.',
        parameters: obj({
            type: {
                type: 'string',
                enum: ['statement', 'attachment', 'report', 'ledger'],
            },
            statementId: int,
            attachmentId: int,
            from: day,
            to: day,
            format: { type: 'string', enum: ['pdf', 'xlsx'] },
        }, ['type']),
    },
    {
        name: 'list_schedules',
        description: 'The messages this book sends the customer on a schedule: the two built-ins (account status, financial report — set in the Schedules tab) and the ones made with create_schedule (id, title, task, when, channel, active, next run).',
        parameters: obj({}),
    },
    {
        name: 'search_communications',
        description: 'Look up what this customer and you said or sent on ANY channel — website chat, texts, WhatsApp, email, phone calls (transcripts) — in any of their books. Use when they refer to an earlier conversation (“the docs I told you about on the phone”, “what you emailed me last week”) and it is not in the RECENT ON THE CUSTOMER’S OTHER CHANNELS block. Each hit has its files (attachment ids) and linksSent (get_link arguments to make the same link again). channel VOICE also lists the calls.',
        parameters: obj({
            channel: {
                type: 'string',
                enum: ['BOT', 'SMS', 'WHATSAPP', 'EMAIL', 'VOICE'],
                description: 'BOT = website chat, VOICE = phone calls',
            },
            query: {
                type: 'string',
                description: 'Word(s) to find in the messages — short, e.g. "lease"',
            },
            from: day,
            to: day,
            limit: { type: 'integer', minimum: 1, maximum: 30 },
        }),
    },
];
const SWITCH_BOOK_TOOL = {
    name: 'switch_book',
    description: "Change which books this chat works on (the customer's personal books or one of their businesses), when the customer asks to switch. book = the number from the list or the business's name.",
    parameters: obj({ book: str }, ['book']),
};
const WRITE_TOOLS = [
    {
        name: 'set_custom_column',
        description: "Fill one of the customer's own ledger columns (list_custom_columns) on one or more transactions (search_transactions for their ids; at most 200 at a time) — e.g. \"mark all Uber rows as business 2\". Or (step9) give `name` (a payee name, list_names) or `subNameId` instead of transactionIds to set that name's DEFAULT answer: every EMPTY cell of its rows gets it now, and every row of it that arrives later — answers already there stay; a name with sub-names takes defaults only on its sub-names. DROPDOWN: option = the option's label exactly. Others: value, which must follow the column's rules (the tool says why it refused). Empty value = clear the cell (or remove the default). Tell the customer how many rows were filled.",
        parameters: obj({
            columnId: int,
            transactionIds: { type: 'array', items: int },
            name: str,
            subNameId: int,
            value: str,
            option: str,
        }, ['columnId']),
    },
    {
        name: 'attach_receipt',
        description: 'Attach a receipt / cheque / voice note to a transaction. understood=false when the customer told you where it goes but you cannot see why it matches.',
        parameters: obj({
            attachmentId: int,
            transactionId: int,
            understood: { type: 'boolean' },
            reason: str,
            customerSaysWrong: {
                type: 'boolean',
                description: 'true ONLY when the customer said this file is on the wrong transaction. A cheque already on the transaction printing its number is never moved without it.',
            },
        }, ['attachmentId', 'transactionId', 'understood']),
    },
    {
        name: 'detach_receipt',
        description: 'Take an attachment off its transaction (back to "Not filed yet").',
        parameters: obj({ attachmentId: int }, ['attachmentId']),
    },
    {
        name: 'edit_transaction',
        description: 'Rename a transaction and/or change its category. always=true applies it to every row with this description, now and later; false only this row. When the description is already linked to ANOTHER name the tool fails with "Already linked to …": tell the customer which name has it and ask whether to take it away from that name (then call again with replace=true) or change only this row (always=false). Never set replace without their yes.',
        parameters: obj({
            transactionId: int,
            name: str,
            category: str,
            always: { type: 'boolean' },
            replace: { type: 'boolean' },
        }, ['transactionId', 'always']),
    },
    {
        name: 'save_name_rule',
        description: "Set a payee name's category (and optionally rename it) everywhere — every row with that name, now and later.",
        parameters: obj({ name: str, newName: str, category: str }, ['name']),
    },
    {
        name: 'set_name_group',
        description: 'Put a payee name in a Names-tab group: CUSTOMER, SUPPLIER, OTHER, or one of the customer\'s own groups by its key ("g12", from list_names → groups). A label only — its categories and split rules do not change. Leave group out to make it follow its category again. To make a new group (e.g. "Employees") pass newGroup instead.',
        parameters: obj({
            name: str,
            group: str,
            newGroup: {
                type: 'string',
                description: 'Create this group and put the name in it',
            },
        }, ['name']),
    },
    {
        name: 'merge_names',
        description: 'Merge payee name "from" into payee name "into" (both from list_names): every row of "from" takes the name, category and split rules of "into", and later rows follow (a "from" with sub-names: each sub-name joins the sub-name of "into" with the same category, or moves under "into" keeping its category). Split rules and "Unclarified name" cannot be merged. Only when the customer asks to merge / combine two names.',
        parameters: obj({ from: str, into: str }, ['from', 'into']),
    },
    {
        name: 'merge_accounts',
        description: 'Merge account "from" into account "into" (categories, or two bank / card accounts with a Bank feeds folder — never a folder account with one without a folder): every row, rule and statement of "from" moves to "into". name = what the merged account is called (optional, default "into"; for two bank folders the site suggests both last-4s, e.g. "TD 4562 & 5845" or "TD 4562 & BMO 5352"). Split rule accounts cannot be merged. Cannot be undone; only when the customer asks to merge / combine two accounts.',
        parameters: obj({ from: str, into: str, name: str }, ['from', 'into']),
    },
    {
        name: 'rename_account',
        description: `Rename an account (a category, or a bank / card account and its Bank feeds folder): every row, rule, statement and setting of "from" takes the new name "to"; the connected bank files under it too. A standard chart category becomes the customer's own under the new name and keeps catching new rows. Not for split rules, Uncategorized, Owner's Loan, Exchange Gain or Loss or Retained Earnings. A name already in use is refused — merge_accounts instead. Only when the customer asks to rename an account.`,
        parameters: obj({ from: str, to: str }, ['from', 'to']),
    },
    {
        name: 'create_category',
        description: "Create a category of the customer's own.",
        parameters: obj({ name: str, type: { type: 'string', enum: [...customer_accounts_service_1.ACCOUNT_TYPES] } }, ['name', 'type']),
    },
    {
        name: 'save_splits',
        description: 'Split a transaction into parts (each with a category and an amount of $0.00 or more; the parts may not exceed the transaction). An empty list removes its splits.',
        parameters: obj({
            transactionId: int,
            splits: {
                type: 'array',
                items: obj({ name: str, category: str, amount: num }, [
                    'category',
                    'amount',
                ]),
            },
        }, ['transactionId', 'splits']),
    },
    {
        name: 'move_statement',
        description: 'File a statement under another bank / card account (by name).',
        parameters: obj({ statementId: int, accountName: str }, [
            'statementId',
            'accountName',
        ]),
    },
    {
        name: 'retry_attachment',
        description: 'Read a failed or unmatched attachment (receipt, cheque, voice note…) again. Not for a bank statement: use retry_statement.',
        parameters: obj({ attachmentId: int }, ['attachmentId']),
    },
    {
        name: 'reread_attachment',
        description: 'step9: read ANY attachment again from scratch — also one already attached (the customer says it was read or attached wrong, or one image holds two cheques that were filed as one). It and every other document read off the same image are taken off their transactions and read again; an image with several cheques is cut into one file per cheque, each matched on its own. note = what the customer says is wrong with THIS file (given to the reader). Takes a minute.',
        parameters: obj({
            attachmentId: int,
            note: {
                type: 'string',
                description: "What is wrong with this file, in the customer's words — only for THIS file",
            },
        }, ['attachmentId']),
    },
    {
        name: 'retry_statement',
        description: 'Read a bank / card statement again from its PDF — one we could not read, one that needs review, or one already read that the customer says was read wrong (statementId from list_statements; not a bank-feed month). Free; it takes a few minutes, and the statement is out of the books until it is read. Receipts on a read statement are put back on the same transactions after. note = what the customer said is wrong with THIS statement (e.g. "page 3 withdrawals were read as deposits"); the reader follows it on this and every later re-read. Leave note out to keep the one it has; "" clears it. For only a wrong opening / closing balance use set_statement_balances instead. The recent words of the customer in this conversation are always passed to the reader too. sameAccount: true = also read again EVERY other statement of the same account that we could not read (failed / needs review) or whose transactions were never checked (verification UNVERIFIED), with the same note — use it whenever the customer asks to fix "all" the statements of that account; never say you fixed others without it.',
        parameters: obj({
            statementId: int,
            note: {
                type: 'string',
                description: 'What is wrong with this statement, in the customer\'s OWN words (quote them — keep their figures, e.g. "payments $9,750 + other credits $1,605.06 = deposits $11,355.06"). Never your own theory of the cause.',
            },
            sameAccount: { type: 'boolean' },
        }, ['statementId']),
    },
    {
        name: 'set_statement_balances',
        description: "Set a READ statement's opening and/or closing balance to the figure the customer gives (they say it was read wrong, or the starting balances do not carry over). As printed on the statement — a credit card: the balance owed, positive. The starting balances follow at once; the customer's reason is kept for later re-reads. Repeat the number back and get a yes first. Not for a bank-feed month (its balances come from the bank) or a statement not read yet (use retry_statement with a note). The result says whether opening + the transactions now reach the closing balance — tell the customer; when it gives advice, follow it. Never to make a Starting balance go away (set an opening the statement does not print), and not for a statement with verification UNVERIFIED whose balances were not read — its transactions are suspect too: retry_statement with the printed balances in the note.",
        parameters: obj({
            statementId: int,
            openingBalance: {
                type: 'number',
                description: 'The right opening balance; leave out to keep it',
            },
            closingBalance: {
                type: 'number',
                description: 'The right closing balance; leave out to keep it',
            },
            reason: {
                type: 'string',
                description: "Why, in the customer's words",
            },
        }, ['statementId', 'reason']),
    },
    {
        name: 'add_statement_error',
        description: 'step9: record a problem with a statement that no check sees — the customer says something on it is wrong (a transaction missing, a wrong date…) and it is not fixed yet. Shown on the statement on Bank feeds until resolved. Never for something list_statement_errors already lists.',
        parameters: obj({
            statementId: int,
            title: {
                type: 'string',
                description: 'A few words, e.g. "Missing a deposit"',
            },
            text: {
                type: 'string',
                description: 'One or two plain sentences for the customer: what is wrong and what will fix it',
            },
            note: { type: 'string', description: "Why — the customer's words" },
        }, ['statementId', 'title', 'text']),
    },
    {
        name: 'resolve_statement_error',
        description: "step9: mark a statement error fixed. A check's error (source SYSTEM) is checked again first: when the check still fails it stays open and the result says why — fix the cause (set_statement_balances with the printed figures, or retry_statement) instead. An error an AI recorded is resolved on your word — only once it really is fixed.",
        parameters: obj({
            errorId: int,
            note: { type: 'string', description: 'What fixed it' },
        }, ['errorId']),
    },
    {
        name: 'delete_attachment',
        description: 'Delete an attachment the customer does not want filed.',
        parameters: obj({ attachmentId: int }, ['attachmentId']),
    },
    {
        name: 'file_pdf_as_statement',
        description: 'A PDF attachment that is really a BANK STATEMENT: file it as a statement instead (the customer clicks Generate to read it).',
        parameters: obj({ attachmentId: int }, ['attachmentId']),
    },
    {
        name: 'create_schedule',
        description: 'The customer asks for something sent to them REPEATEDLY ("text me my financial report every day at 6am", "email me unmatched receipts every Friday") or ONCE LATER ("call me tomorrow at 3pm about my taxes", "remind me on the 30th"). Saves a schedule in this book; each time it fires, an assistant answers `task` with the read tools and sends the answer — with channel CALL it phones them and says it. Ask first when the time or day is missing. time = "HH:mm" 24 h in their time zone; ONCE needs date (YYYY-MM-DD, worked out from today). channel: SMS for "text me", EMAIL for "email me", CALL for "call me", omit for their preferred contact. For "call me now" use call_me instead. Confirm back what you saved in words (e.g. "every day at 6:00 AM by text").',
        parameters: obj({
            title: {
                type: 'string',
                description: 'Short name, e.g. "Daily financial report"',
            },
            task: {
                type: 'string',
                description: 'What to look up and send each time, as an instruction, e.g. "Summarise income, expenses and net for this month so far, with a link to the report"',
            },
            frequency: {
                type: 'string',
                enum: ['DAILY', 'WEEKLY', 'MONTHLY', 'ONCE'],
            },
            date: { type: 'string', description: 'ONCE only: YYYY-MM-DD' },
            weekday: {
                type: 'integer',
                minimum: 0,
                maximum: 6,
                description: 'WEEKLY only: 0 = Sunday … 6 = Saturday',
            },
            monthDay: {
                type: 'integer',
                minimum: 0,
                maximum: 28,
                description: 'MONTHLY only: 1–28, or 0 = the last day',
            },
            time: { type: 'string', description: 'HH:mm, 24 h' },
            channel: { type: 'string', enum: ['SMS', 'EMAIL', 'CALL'] },
        }, ['title', 'task', 'frequency', 'time']),
    },
    {
        name: 'update_schedule',
        description: 'Change a schedule made with create_schedule (id from list_schedules): any field, or active=false to pause / true to resume. channel PREFERRED = their preferred contact.',
        parameters: obj({
            scheduleId: int,
            title: str,
            task: str,
            frequency: {
                type: 'string',
                enum: ['DAILY', 'WEEKLY', 'MONTHLY', 'ONCE'],
            },
            date: { type: 'string', description: 'ONCE only: YYYY-MM-DD' },
            weekday: { type: 'integer', minimum: 0, maximum: 6 },
            monthDay: { type: 'integer', minimum: 0, maximum: 28 },
            time: { type: 'string', description: 'HH:mm, 24 h' },
            channel: {
                type: 'string',
                enum: ['SMS', 'EMAIL', 'CALL', 'PREFERRED'],
            },
            active: { type: 'boolean' },
        }, ['scheduleId']),
    },
    {
        name: 'delete_schedule',
        description: 'Stop and remove a schedule made with create_schedule (the built-ins are turned off in the Schedules tab, not here).',
        parameters: obj({ scheduleId: int }, ['scheduleId']),
    },
    {
        name: 'save_rule',
        description: "Remember a lesson so the AI gets it right next time. Shortest wording possible (max 15 words). scope 'customer' = about this customer's own habits, names or private details; 'global' = would help every customer (staff approve it first).",
        parameters: obj({
            text: str,
            scope: { type: 'string', enum: ['customer', 'global'] },
            topic: { type: 'string', enum: [...rules_util_1.RULE_TOPICS] },
        }, ['text', 'scope', 'topic']),
    },
];
const SEND_TEXT_TOOL = {
    name: 'send_text',
    description: 'Text the customer (the phone they are calling from) — a link from get_link, a list, or details too long to say. Tell them you sent it.',
    parameters: obj({ text: str }, ['text']),
};
const SEND_MESSAGE_TOOL = {
    name: 'send_message',
    description: 'Send the customer a message on a channel OTHER than this conversation — EMAIL (“email me the docs”), SMS (“text me the link”) or WHATSAPP — always to their own email / phone on the account. On a phone call or a text this is how you email them (channel EMAIL); it only ever goes to the email saved on their account — never ask for, take or use an address they say. Put links from get_link in the text. To answer in this conversation, just reply instead. Tell them where you sent it; if it fails, say so and offer another channel.',
    parameters: obj({
        channel: { type: 'string', enum: ['EMAIL', 'SMS', 'WHATSAPP'] },
        text: str,
        subject: { type: 'string', description: 'EMAIL only: a short subject' },
    }, ['channel', 'text']),
};
const CALL_ME_TOOL = {
    name: 'call_me',
    description: 'Phone the customer NOW on their own number, when they ask you to call them ("call me", "can you call me about this"). The call is the same assistant by voice; about = what to talk about, in a sentence (it opens the call). For a call at a later time use create_schedule with channel CALL. Only ever the customer — never anyone else.',
    parameters: obj({
        about: {
            type: 'string',
            description: 'What they want to talk about, e.g. "the three receipts that did not match"',
        },
    }, ['about']),
};
const LIST_CONTACTS_TOOL = {
    name: 'list_contacts',
    description: 'The customer\'s saved contacts (people you call or text for them) — id, name, phone, email. Use it to find who "call John" means.',
    parameters: obj({}),
};
const SAVE_CONTACT_TOOL = {
    name: 'save_contact',
    description: 'Save (or rename / fill in) a contact of the customer — someone you call or text for them. Only when the customer gave the name and agreed to save it. A contact with the same phone is updated.',
    parameters: obj({ name: str, phone: str, email: str, note: str }, ['name']),
};
const UPDATE_MY_PROFILE_TOOL = {
    name: 'update_my_profile',
    description: 'Save the customer\'s own name on their account, when they tell you it ("I\'m Sarah Cohen"), and/or turn their bank transaction alerts (a message with each new bank transaction and its category) off or on ("stop texting me every transaction" → transactionAlerts false). Never their email or phone — they change those on the Account page.',
    parameters: obj({ name: str, transactionAlerts: { type: 'boolean' } }),
};
const PERSON = {
    contactId: {
        type: 'integer',
        description: 'A saved contact (list_contacts)',
    },
    phone: {
        type: 'string',
        description: 'The number to reach, when it is not a saved contact',
    },
    name: {
        type: 'string',
        description: 'Their name, if the customer said it',
    },
};
const TEXT_PERSON_TOOL = {
    name: 'text_person',
    description: 'Text someone OTHER than the customer for them ("text John that I\'m running late"). Give contactId, or phone (+ name). The text says it is from the customer via CYG Finance. Before sending, repeat who and what back to the customer and get a yes. If the person is not a saved contact, ask their name and offer to save them (save_contact) — then their reply reaches the customer. Never put the customer\'s financial details in it unless they asked for exactly that.',
    parameters: obj({ ...PERSON, message: str }, ['message']),
};
const CALL_PERSON_TOOL = {
    name: 'call_person',
    description: 'Phone someone OTHER than the customer for them and pass on a message ("call 514 555 1234 and tell him the meeting moved to 3"). Give contactId, or phone (+ name). You (the same assistant, by voice) say you are calling for the customer, give the message and note any reply; the customer is told how it went. Before calling, repeat who and what back and get a yes. If the person is not a saved contact, ask their name and offer to save them (save_contact). For calling the customer themselves use call_me.',
    parameters: obj({ ...PERSON, message: str }, ['message']),
};
const REPORT_ISSUE_TOOL = {
    name: 'report_ai_issue',
    description: 'The customer says the AI got something wrong (a file read wrong, a receipt attached to the wrong transaction or not attached, a wrong category or answer, something they said ignored). NOT for a new request or a change of mind. A specialist checks what happened and may fix how we work; follow what it returns.',
    parameters: obj({
        complaint: {
            type: 'string',
            description: "The customer's complaint in their own words",
        },
        whatWentWrong: {
            type: 'string',
            description: 'What you think the AI did wrong, as far as you can tell',
        },
        attachmentIds: { type: 'array', items: int },
        transactionIds: { type: 'array', items: int },
        statementIds: { type: 'array', items: int },
    }, ['complaint', 'whatWentWrong']),
};
const REQUEST_FEATURE_TOOL = {
    name: 'request_feature',
    description: 'The customer asks for something none of your tools can do and the app does not offer yet. Logs it for the team; the customer can follow it under "Building together". NOT for a mistake we made (report_ai_issue) or something you or the website can already do.',
    parameters: obj({
        request: {
            type: 'string',
            description: 'What the customer asked for, in their own words',
        },
        summary: {
            type: 'string',
            description: 'A short title for it (under 12 words)',
        },
        type: {
            type: 'string',
            enum: ['BUG', 'FEATURE'],
            description: 'BUG = something in the app is broken (not an AI mistake); FEATURE (default) = something new they want',
        },
    }, ['request', 'summary']),
};
const PEOPLE_TOOLS = [
    LIST_CONTACTS_TOOL,
    SAVE_CONTACT_TOOL,
    UPDATE_MY_PROFILE_TOOL,
    TEXT_PERSON_TOOL,
    CALL_PERSON_TOOL,
];
exports.ASSISTANT_TOOLS = [
    ...exports.READ_TOOLS,
    ...WRITE_TOOLS,
    ...PEOPLE_TOOLS,
    REPORT_ISSUE_TOOL,
    REQUEST_FEATURE_TOOL,
];
exports.WRITE_TOOL_NAMES = new Set([
    ...WRITE_TOOLS.map((t) => t.name),
    ...PEOPLE_TOOLS.filter((t) => t !== LIST_CONTACTS_TOOL).map((t) => t.name),
    REPORT_ISSUE_TOOL.name,
    REQUEST_FEATURE_TOOL.name,
    SWITCH_BOOK_TOOL.name,
    SEND_TEXT_TOOL.name,
    SEND_MESSAGE_TOOL.name,
    CALL_ME_TOOL.name,
]);
function toolsFor(channel) {
    if (channel === 'BOT')
        return [...exports.ASSISTANT_TOOLS, SEND_MESSAGE_TOOL, CALL_ME_TOOL];
    if (channel === 'VOICE')
        return [
            ...exports.ASSISTANT_TOOLS,
            SWITCH_BOOK_TOOL,
            SEND_TEXT_TOOL,
            SEND_MESSAGE_TOOL,
        ];
    return [
        ...exports.ASSISTANT_TOOLS,
        SWITCH_BOOK_TOOL,
        SEND_MESSAGE_TOOL,
        CALL_ME_TOOL,
    ];
}
const SHOWN_ON_FAILURE = new Set([...exports.WRITE_TOOL_NAMES, 'get_link']);
const ALL_TOOL_NAMES = new Set([
    ...exports.ASSISTANT_TOOLS,
    SWITCH_BOOK_TOOL,
    SEND_TEXT_TOOL,
    SEND_MESSAGE_TOOL,
    CALL_ME_TOOL,
].map((t) => t.name));
const s = (v) => typeof v === 'string' && v.trim() ? v.trim() : null;
const n = (v) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const id = (v) => {
    const x = n(v);
    if (x === null || !Number.isInteger(x) || x <= 0)
        throw new Error('a valid id is required');
    return x;
};
const scheduleInput = (a) => {
    const out = {};
    if (typeof a.title === 'string')
        out.title = a.title;
    if (typeof a.task === 'string')
        out.task = a.task;
    if (a.frequency === 'DAILY' ||
        a.frequency === 'WEEKLY' ||
        a.frequency === 'MONTHLY')
        out.frequency = a.frequency;
    if (typeof a.weekday === 'number')
        out.weekday = a.weekday;
    if (typeof a.monthDay === 'number')
        out.monthDay = a.monthDay;
    if (typeof a.time === 'string')
        out.time = a.time;
    if (typeof a.date === 'string')
        out.date = a.date;
    if (a.frequency === 'ONCE')
        out.frequency = 'ONCE';
    if (a.channel === 'SMS' || a.channel === 'EMAIL' || a.channel === 'CALL')
        out.channel = a.channel;
    if (a.channel === 'PREFERRED')
        out.channel = null;
    if (typeof a.active === 'boolean')
        out.active = a.active;
    return out;
};
const linkLabel = (ref) => {
    const v = (x, none) => typeof x === 'string' || typeof x === 'number' ? String(x) : none;
    const period = ref.from || ref.to ? ` ${v(ref.from, '…')} – ${v(ref.to, '…')}` : '';
    if (ref.type === 'statement')
        return `statement #${v(ref.statementId, '?')}`;
    if (ref.type === 'attachment')
        return `file #${v(ref.attachmentId, '?')}`;
    if (ref.type === 'report')
        return `the financial report${period}`;
    return `the ledger (${v(ref.format, 'pdf')})${period}`;
};
const json = (v) => {
    const text = JSON.stringify(v);
    return text.length > MAX_RESULT_CHARS
        ? `${text.slice(0, MAX_RESULT_CHARS)}… (cut — narrow the search)`
        : text;
};
let AssistantTools = AssistantTools_1 = class AssistantTools {
    prisma;
    bookkeeping;
    reports;
    tax;
    accounts;
    attachments;
    processor;
    names;
    splits;
    rules;
    links;
    messenger;
    aiSchedules;
    history;
    outbox;
    contacts;
    customColumns;
    constructor(prisma, bookkeeping, reports, tax, accounts, attachments, processor, names, splits, rules, links, messenger, aiSchedules, history, outbox, contacts, customColumns) {
        this.prisma = prisma;
        this.bookkeeping = bookkeeping;
        this.reports = reports;
        this.tax = tax;
        this.accounts = accounts;
        this.attachments = attachments;
        this.processor = processor;
        this.names = names;
        this.splits = splits;
        this.rules = rules;
        this.links = links;
        this.messenger = messenger;
        this.aiSchedules = aiSchedules;
        this.history = history;
        this.outbox = outbox;
        this.contacts = contacts;
        this.customColumns = customColumns;
    }
    get statementErrors() {
        if (!this.errorsService)
            throw new Error('statement errors are not available');
        return this.errorsService;
    }
    errorsService;
    subNames;
    requestFiler;
    logger = new common_1.Logger(AssistantTools_1.name);
    issueHandler = null;
    setIssueHandler(handler) {
        this.issueHandler = handler;
    }
    callHandler = null;
    setCallHandler(handler) {
        this.callHandler = handler;
    }
    personCallHandler = null;
    setPersonCallHandler(handler) {
        this.personCallHandler = handler;
    }
    textsToOthers = new Map();
    contactsService() {
        if (!this.contacts)
            throw new Error('contacts are not available');
        return this.contacts;
    }
    async person(customerId, a) {
        const contacts = this.contactsService();
        if (n(a.contactId) !== null) {
            const c = await contacts.get(customerId, id(a.contactId));
            if (!c.phoneE164)
                throw new Error(`${c.name} has no phone number saved`);
            return { phone: c.phoneE164, contactId: c.id, name: c.name };
        }
        const raw = s(a.phone);
        if (!raw)
            throw new Error('say who: a contactId from list_contacts, or a phone number');
        const phone = (0, phone_number_util_1.toE164)(raw);
        if (!phone)
            throw new Error('that is not a phone number I can dial — ask for it with the area code (and the country code outside Canada / the US)');
        const ours = await this.prisma.intakeNumber.findFirst({
            where: { phoneNumber: phone },
            select: { id: true },
        });
        if (ours)
            throw new Error('that is our own number');
        const saved = await contacts.byPhone(customerId, phone);
        return {
            phone,
            contactId: saved?.id ?? null,
            name: saved?.name ?? s(a.name),
        };
    }
    schedulesStore() {
        if (!this.aiSchedules)
            throw new Error('schedules are not available');
        return this.aiSchedules;
    }
    async schedulesList(scope) {
        const builtIn = await this.prisma.bookSchedule.findMany({
            where: (0, scope_1.scopeWhere)(scope),
            select: { type: true, enabled: true, nextRunAt: true },
        });
        const own = await this.schedulesStore().list(scope);
        return {
            builtIn: builtIn.map((b) => ({
                type: b.type,
                on: b.enabled,
                nextRunAt: b.nextRunAt?.toISOString() ?? null,
            })),
            schedules: own.map((r) => ({
                id: r.id,
                title: r.title,
                task: r.task,
                when: this.schedulesStore().describe(r),
                channel: r.channel ?? 'preferred contact',
                active: r.active,
                nextRunAt: r.nextRunAt?.toISOString() ?? null,
            })),
        };
    }
    async run(name, rawArgs, ctx) {
        let args;
        try {
            args = (JSON.parse(rawArgs || '{}') ?? {});
        }
        catch {
            return { content: json({ error: 'arguments were not valid JSON' }) };
        }
        if (!ALL_TOOL_NAMES.has(name)) {
            return { content: json({ error: `unknown tool ${name}` }) };
        }
        try {
            return await this.exec(name, args, ctx);
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.warn(`tool ${name} failed (conversation ${ctx.conversation?.id ?? '-'}): ${message}`);
            return {
                content: json({ error: message }),
                ...(SHOWN_ON_FAILURE.has(name) && {
                    action: {
                        tool: name,
                        ok: false,
                        summary: `Could not ${name.replace(/_/g, ' ')}: ${message}`,
                    },
                }),
            };
        }
    }
    async customerWords(ctx) {
        if (!ctx.conversation || !this.prisma.aiMessage)
            return '';
        const rows = await this.prisma.aiMessage.findMany({
            where: {
                conversationId: ctx.conversation.id,
                role: 'USER',
                createdAt: { gte: new Date(Date.now() - 2 * 3600_000) },
            },
            orderBy: { id: 'desc' },
            take: 4,
            select: { text: true },
        });
        const text = rows
            .reverse()
            .map((r) => r.text.trim())
            .filter(Boolean)
            .join(' / ');
        return text ? `The customer said: "${text.slice(0, 1500)}"` : '';
    }
    async exec(name, a, ctx) {
        const { scope } = ctx;
        const done = (summary, data = { ok: true }) => ({
            content: json(data),
            action: { tool: name, ok: true, summary },
            ...(typeof a.attachmentId === 'number' && a.attachmentId > 0
                ? { attachmentId: a.attachmentId }
                : {}),
        });
        switch (name) {
            case 'list_custom_columns': {
                if (!this.customColumns)
                    throw new Error('custom columns are not available');
                const v = await this.customColumns.view(scope);
                const filled = (id) => Object.values(v.answers).filter((byCol) => byCol[id]).length;
                return {
                    content: json(v.columns.map((c) => ({
                        id: c.id,
                        name: c.name,
                        type: c.type,
                        minChars: c.minChars,
                        maxChars: c.maxChars,
                        options: c.options.map((o) => o.label),
                        answered: filled(c.id),
                        nameDefaults: v.nameAnswers
                            .filter((d) => d.columnId === c.id)
                            .map((d) => ({
                            name: d.name,
                            subNameId: d.subNameId,
                            answer: d.value,
                        })),
                    }))),
                };
            }
            case 'set_custom_column': {
                if (!this.customColumns)
                    throw new Error('custom columns are not available');
                const what = (typeof a.option === 'string' && a.option) ||
                    (typeof a.value === 'string' && a.value) ||
                    '';
                const forName = typeof a.name === 'string' && a.name.trim();
                const forSub = typeof a.subNameId === 'number' && a.subNameId > 0
                    ? a.subNameId
                    : undefined;
                if (forName || forSub) {
                    const n = await this.customColumns.setNameAnswer(scope, id(a.columnId), { name: forName || undefined, subNameId: forSub }, {
                        value: typeof a.value === 'string' ? a.value : null,
                        option: typeof a.option === 'string' ? a.option : undefined,
                    });
                    const who = forName || `sub-name ${forSub}`;
                    return done(what
                        ? `Default “${what}” for ${who} — filled ${n} empty cell${n === 1 ? '' : 's'}`
                        : `Removed the default for ${who}`);
                }
                const ids = Array.isArray(a.transactionIds)
                    ? a.transactionIds.filter((x) => typeof x === 'number' && Number.isInteger(x) && x > 0)
                    : [];
                if (!ids.length)
                    throw new Error('give the transaction ids');
                if (ids.length > 200)
                    throw new Error('at most 200 transactions at a time');
                const n = await this.customColumns.answer(scope, ids, id(a.columnId), {
                    value: typeof a.value === 'string' ? a.value : null,
                    option: typeof a.option === 'string' ? a.option : undefined,
                });
                return done(what
                    ? `Set “${what}” on ${n} transaction${n === 1 ? '' : 's'}`
                    : `Cleared ${n} transaction${n === 1 ? '' : 's'}`);
            }
            case 'list_statements': {
                const list = await this.bookkeeping.list(scope);
                return {
                    content: json((0, statement_list_util_1.listStatements)(list, {
                        account: s(a.account),
                        from: s(a.from),
                        to: s(a.to),
                        status: s(a.status),
                        limit: n(a.limit),
                    })),
                };
            }
            case 'list_statement_errors': {
                const statementId = n(a.statementId);
                return {
                    content: json({
                        errors: await this.statementErrors.list(scope, {
                            ...(statementId && { statementId }),
                            includeResolved: a.includeResolved === true,
                        }),
                    }),
                };
            }
            case 'search_transactions': {
                const rows = (await this.bookkeeping.transactions(scope));
                return {
                    content: json((0, transaction_filter_util_1.filterTransactions)(rows, {
                        from: s(a.from),
                        to: s(a.to),
                        name: s(a.name),
                        category: s(a.category),
                        text: s(a.text),
                        minAmount: n(a.minAmount),
                        maxAmount: n(a.maxAmount),
                        direction: a.direction === 'in' || a.direction === 'out'
                            ? a.direction
                            : null,
                        limit: n(a.limit),
                    })),
                };
            }
            case 'get_reports':
                return {
                    content: json(await this.reports.reports(scope, s(a.from), s(a.to))),
                };
            case 'list_names':
                return { content: json(await this.tax.names(scope)) };
            case 'list_categories':
                return {
                    content: json((await this.accounts.list(scope)).map((c) => ({
                        name: c.name,
                        type: c.type,
                    }))),
                };
            case 'list_attachments': {
                const status = s(a.status);
                const list = (await this.attachments.list(scope))
                    .filter((x) => !status || x.status === status)
                    .slice(0, 60);
                return {
                    content: json(list.map((x) => ({
                        id: x.id,
                        kind: x.kind,
                        status: x.status,
                        filename: x.filename,
                        vendor: x.reading?.vendor ?? x.reading?.payee ?? null,
                        date: x.reading?.date ?? null,
                        total: x.total,
                        note: x.matchNote,
                        transaction: x.transaction
                            ? {
                                id: x.transaction.id,
                                name: x.transaction.name,
                                amount: x.transaction.amount,
                            }
                            : null,
                        received: x.createdAt,
                    }))),
                };
            }
            case 'get_attachment':
                return {
                    content: json(await this.attachments.get(scope, id(a.attachmentId))),
                };
            case 'look_at_file':
                return {
                    content: json(await this.processor.lookAt(scope, id(a.attachmentId), s(a.question) ?? 'What does it say?')),
                };
            case 'find_match_candidates':
                return {
                    content: json(await this.processor.candidatesFor(scope, id(a.attachmentId), {
                        from: s(a.from),
                        to: s(a.to),
                        amount: n(a.amount),
                        text: s(a.text),
                    })),
                };
            case 'list_rules':
                return { content: json(await this.rules.listCustomerRules(scope)) };
            case 'get_link': {
                const type = s(a.type);
                if (type !== 'statement' &&
                    type !== 'attachment' &&
                    type !== 'report' &&
                    type !== 'ledger') {
                    throw new Error('type must be statement, attachment, report or ledger');
                }
                const url = await this.links.link(scope, {
                    kind: type,
                    id: type === 'statement'
                        ? id(a.statementId)
                        : type === 'attachment'
                            ? id(a.attachmentId)
                            : undefined,
                    from: s(a.from),
                    to: s(a.to),
                    format: a.format === 'xlsx' ? 'xlsx' : 'pdf',
                });
                const ref = { type };
                if (type === 'statement')
                    ref.statementId = id(a.statementId);
                if (type === 'attachment')
                    ref.attachmentId = id(a.attachmentId);
                if (s(a.from))
                    ref.from = s(a.from);
                if (s(a.to))
                    ref.to = s(a.to);
                if (type === 'ledger')
                    ref.format = a.format === 'xlsx' ? 'xlsx' : 'pdf';
                const shared = {
                    tool: 'get_link',
                    ok: true,
                    summary: `Shared a link to ${linkLabel(ref)}`,
                    ref,
                };
                if (ctx.links) {
                    return {
                        content: json({
                            link: (0, links_util_1.addLink)(ctx.links, url),
                            expiresInDays: 7,
                            note: 'Write this placeholder exactly where the link goes; it is replaced with the real link when your answer is sent. Never write a link yourself.',
                        }),
                        action: shared,
                        ...(type === 'attachment'
                            ? { attachmentId: id(a.attachmentId) }
                            : {}),
                    };
                }
                return {
                    content: json({ url, expiresInDays: 7 }),
                    action: shared,
                    ...(type === 'attachment'
                        ? { attachmentId: id(a.attachmentId) }
                        : {}),
                };
            }
            case 'switch_book':
                return this.switchBook(ctx, s(a.book));
            case 'report_ai_issue': {
                const ids = (v) => Array.isArray(v)
                    ? v.filter((x) => Number.isInteger(x) && x > 0)
                    : [];
                const report = {
                    complaint: s(a.complaint) ?? '',
                    whatWentWrong: s(a.whatWentWrong) ?? '',
                    attachmentIds: ids(a.attachmentIds),
                    transactionIds: ids(a.transactionIds),
                    statementIds: ids(a.statementIds),
                };
                const outcome = this.issueHandler
                    ? await this.issueHandler(ctx, report)
                    : {
                        instructions: 'Nobody can check this right now. Apologise, fix what the customer asked with your tools, and continue as you normally would.',
                        summary: 'Problem noted',
                        ok: true,
                    };
                return {
                    content: json({ result: outcome.instructions }),
                    action: {
                        tool: 'report_ai_issue',
                        ok: outcome.ok,
                        summary: outcome.summary,
                    },
                };
            }
            case 'request_feature': {
                const request = s(a.request);
                if (!request)
                    throw new Error('say what the customer asked for');
                if (!this.requestFiler)
                    throw new Error('requests are not available');
                const saved = await this.requestFiler.file({
                    scope,
                    conversationId: ctx.conversation?.id ?? null,
                    channel: ctx.conversation?.channel ?? 'BOT',
                    messageId: ctx.messageId,
                    request,
                    summary: s(a.summary) ?? request,
                    type: (0, feature_requests_store_1.cleanType)(a.type),
                });
                return done(`Saved your request: ${saved.summary}`, {
                    ok: true,
                    requestId: saved.id,
                    alreadyAskedByOthers: saved.joined,
                    result: `${saved.joined ? 'Others already asked for the same thing — say we added them to it, so it counts for more. ' : ''}Tell the customer we noted it, the team will look at it, and they can follow it — and see its place in line — under "Building together" on the website. Do not promise it will be built.`,
                });
            }
            case 'send_text': {
                const raw = s(a.text);
                const body = raw ? (0, links_util_1.fillLinks)(raw, ctx.links) : raw;
                const peer = ctx.conversation?.peer;
                if (!body)
                    throw new Error('nothing to text');
                if (!peer || !this.messenger)
                    throw new Error('texting is not available');
                const outcome = await this.messenger.send({
                    channel: 'SMS',
                    to: peer,
                    body,
                    meta: { ...scope, purpose: 'SEND_TEXT' },
                });
                if (outcome !== 'sent')
                    throw new Error(`the text was not sent (${outcome})`);
                return done('Texted the customer', { ok: true });
            }
            case 'send_message': {
                const channel = a.channel;
                if (channel !== 'EMAIL' && channel !== 'SMS' && channel !== 'WHATSAPP')
                    throw new Error('channel must be EMAIL, SMS or WHATSAPP');
                const raw = s(a.text);
                if (!raw)
                    throw new Error('nothing to send');
                if (!this.outbox)
                    throw new Error('sending is not available');
                const sent = await this.outbox.send(scope, channel, (0, links_util_1.fillLinks)(raw, ctx.links), s(a.subject));
                if (!sent.ok)
                    throw new Error(sent.error);
                const how = channel === 'EMAIL'
                    ? `Emailed ${sent.to}`
                    : channel === 'SMS'
                        ? 'Texted the customer'
                        : 'WhatsApped the customer';
                return done(how, { ok: true, sentTo: sent.to });
            }
            case 'call_me': {
                const about = s(a.about);
                if (!about)
                    throw new Error('say what the call is about');
                if (!this.callHandler)
                    throw new Error('phone calls are not available');
                const placed = await this.callHandler(ctx, about.slice(0, 500));
                if (!placed.ok)
                    throw new Error(placed.error);
                return done(placed.summary, {
                    ok: true,
                    note: 'Their phone rings in a few seconds. Tell them to pick up — keep this reply short.',
                });
            }
            case 'list_contacts': {
                const list = await this.contactsService().list(scope.customerId);
                return {
                    content: json(list.map((c) => ({
                        id: c.id,
                        name: c.name,
                        phone: c.phone,
                        email: c.email,
                        note: c.note,
                    }))),
                };
            }
            case 'save_contact': {
                const name = s(a.name);
                if (!name)
                    throw new Error('a contact needs a name');
                const saved = await this.contactsService().save(scope.customerId, {
                    name,
                    ...(s(a.phone) ? { phone: s(a.phone) } : {}),
                    ...(s(a.email) ? { email: s(a.email) } : {}),
                    ...(s(a.note) ? { note: s(a.note) } : {}),
                });
                return done(`Saved ${saved.name} to your contacts`, {
                    ok: true,
                    contactId: saved.id,
                });
            }
            case 'update_my_profile': {
                const name = s(a.name)?.slice(0, 120);
                const alerts = typeof a.transactionAlerts === 'boolean'
                    ? a.transactionAlerts
                    : undefined;
                if (!name && alerts === undefined)
                    throw new Error('say the name to save, or transactionAlerts');
                await this.prisma.customer.update({
                    where: { id: scope.customerId },
                    data: {
                        ...(name ? { name } : {}),
                        ...(alerts !== undefined ? { transactionAlerts: alerts } : {}),
                    },
                });
                return done([
                    name ? `Saved your name as ${name}` : null,
                    alerts === undefined
                        ? null
                        : `Transaction alerts are ${alerts ? 'on' : 'off'}`,
                ]
                    .filter(Boolean)
                    .join('. '));
            }
            case 'text_person': {
                const message = s(a.message);
                if (!message)
                    throw new Error('nothing to text');
                if (!this.messenger)
                    throw new Error('texting is not available');
                const who = await this.person(scope.customerId, a);
                const key = `${scope.customerId}:${new Date().toISOString().slice(0, 10)}`;
                const sentToday = this.textsToOthers.get(key) ?? 0;
                if (sentToday >= textsToOthersPerDay()) {
                    throw new Error("today's limit of texts to other people is reached — try again tomorrow");
                }
                const me = await this.prisma.customer.findUnique({
                    where: { id: scope.customerId },
                    select: { name: true },
                });
                const from = me?.name?.trim() || 'A CYG Finance customer';
                const outcome = await this.messenger.send({
                    channel: 'SMS',
                    to: who.phone,
                    body: `From ${from} (sent by CYG Finance's assistant): ${(0, links_util_1.fillLinks)(message, ctx.links)}`,
                    meta: { ...scope, purpose: 'TEXT_PERSON' },
                });
                if (outcome !== 'sent')
                    throw new Error(`the text was not sent (${outcome})`);
                this.textsToOthers.set(key, sentToday + 1);
                if (who.contactId)
                    await this.contactsService().touched(who.contactId);
                return done(`Texted ${who.name ?? who.phone} (${who.phone})`, {
                    ok: true,
                    savedContact: !!who.contactId,
                });
            }
            case 'call_person': {
                const message = s(a.message);
                if (!message)
                    throw new Error('say what to tell them');
                if (!this.personCallHandler)
                    throw new Error('phone calls are not available');
                const who = await this.person(scope.customerId, a);
                const placed = await this.personCallHandler(ctx, who, message.slice(0, 1000));
                if (!placed.ok)
                    throw new Error(placed.error);
                if (who.contactId)
                    await this.contactsService().touched(who.contactId);
                return done(placed.summary, {
                    ok: true,
                    note: 'The call starts in a few seconds. Tell the customer you will let them know how it went.',
                });
            }
            case 'search_communications': {
                if (!this.history)
                    throw new Error('history is not available');
                return {
                    content: json(await this.history.search(scope.customerId, {
                        channel: s(a.channel),
                        query: s(a.query),
                        from: s(a.from),
                        to: s(a.to),
                        limit: n(a.limit),
                    })),
                };
            }
            case 'attach_receipt': {
                if (a.customerSaysWrong !== true) {
                    const kept = await this.attachments.chequeKeptOn(scope, id(a.attachmentId), id(a.transactionId));
                    if (kept) {
                        return {
                            content: json({ ok: false, error: kept }),
                            action: { tool: name, ok: false, summary: kept },
                        };
                    }
                }
                const view = await this.attachments.setTransaction(scope, id(a.attachmentId), id(a.transactionId));
                const understood = a.understood !== false;
                const t = view.transaction;
                const out = done(`Attached ${view.filename} to ${t?.name ?? t?.description ?? `transaction ${id(a.transactionId)}`}${t ? ` ($${Math.abs(t.amount).toFixed(2)})` : ''}`);
                return understood ? out : { ...out, warning: exports.NOT_UNDERSTOOD_WARNING };
            }
            case 'detach_receipt': {
                const view = await this.attachments.setTransaction(scope, id(a.attachmentId), null);
                return done(`Took ${view.filename} off its transaction`);
            }
            case 'edit_transaction': {
                const values = await this.accounts.editValues(scope, {
                    name: s(a.name),
                    category: s(a.category),
                });
                const always = a.always === true;
                await this.names.editTransaction(scope, id(a.transactionId), {
                    ...values,
                    scope: always ? 'ALWAYS' : 'ONCE',
                    replace: a.replace === true,
                });
                const what = [
                    values.name && `renamed to ${values.name}`,
                    values.category && `filed under ${values.category}`,
                ]
                    .filter(Boolean)
                    .join(' and ');
                return done(`Transaction ${id(a.transactionId)} ${what}${always ? ' (every row like it)' : ''}`);
            }
            case 'save_name_rule': {
                const from = s(a.name);
                if (!from)
                    throw new Error('which name?');
                const values = await this.accounts.editValues(scope, {
                    name: s(a.newName) ?? from,
                    category: s(a.category),
                });
                await this.names.saveRule(scope, {
                    matchType: 'NAME',
                    matchKey: from,
                    name: values.name,
                    category: values.category,
                    scope: 'ALWAYS',
                });
                return done(`${from}${values.name && values.name !== from ? ` → ${values.name}` : ''}${values.category ? ` filed under ${values.category}` : ''} everywhere`);
            }
            case 'set_name_group': {
                const name = s(a.name);
                if (!name)
                    throw new Error('which name?');
                const created = s(a.newGroup)
                    ? await this.tax.createNameGroup(scope, s(a.newGroup))
                    : null;
                const group = created?.key ?? s(a.group);
                await this.tax.setNameGroup(scope, name, group);
                return done(group
                    ? `${name} is now listed under ${created?.label ?? group}`
                    : `${name} follows its category again`);
            }
            case 'merge_names': {
                const from = s(a.from);
                const into = s(a.into);
                if (!from || !into)
                    throw new Error('which two names?');
                if (this.subNames)
                    await this.subNames.merge(scope, { from, into });
                else
                    await this.names.mergeNames(scope, from, into);
                return done(`Merged ${from} into ${into}`);
            }
            case 'merge_accounts': {
                const from = s(a.from);
                const into = s(a.into);
                if (!from || !into)
                    throw new Error('which two accounts?');
                const name = s(a.name) ?? into;
                await this.accounts.mergeAccounts(scope, from, into, name);
                return done(name === into
                    ? `Merged the account ${from} into ${into}`
                    : `Merged the accounts ${from} and ${into} as ${name}`);
            }
            case 'rename_account': {
                const from = s(a.from);
                const to = s(a.to);
                if (!from || !to)
                    throw new Error('which account, and its new name?');
                await this.accounts.renameAccount(scope, from, to);
                return done(`Renamed the account ${from} to ${to}`);
            }
            case 'create_category': {
                const type = s(a.type);
                if (!type || !customer_accounts_service_1.ACCOUNT_TYPES.includes(type))
                    throw new Error('choose the kind of account');
                const created = await this.accounts.create(scope, {
                    name: s(a.name) ?? '',
                    type,
                });
                return done(`Created the category ${created.name}`);
            }
            case 'save_splits': {
                const list = Array.isArray(a.splits) ? a.splits : [];
                await this.splits.save(scope, id(a.transactionId), list.map((x) => ({
                    name: s(x.name),
                    category: s(x.category) ?? '',
                    amount: n(x.amount) ?? 0,
                })));
                return done(list.length
                    ? `Split transaction ${id(a.transactionId)} into ${list.length} part${list.length === 1 ? '' : 's'}`
                    : `Removed the splits of transaction ${id(a.transactionId)}`);
            }
            case 'move_statement': {
                const view = await this.bookkeeping.moveStatement(scope, id(a.statementId), s(a.accountName) ?? '');
                return done(`Moved ${view.label} to ${view.accountName}`);
            }
            case 'retry_attachment': {
                const view = await this.attachments.retry(scope, id(a.attachmentId));
                return done(`Reading ${view.filename} again`);
            }
            case 'reread_attachment': {
                const note = typeof a.note === 'string' ? a.note : undefined;
                const view = await this.attachments.reread(scope, id(a.attachmentId), note);
                return done(`Reading ${view.filename} again${note?.trim() ? ' with your note' : ''}`, {
                    ok: true,
                    queued: true,
                    note: 'Only queued: nothing is read, split or attached yet. Say it is being read again; never say it is split or matched until the result comes back (on a call a system note brings it; elsewhere get_attachment shows it).',
                });
            }
            case 'retry_statement': {
                const said = await this.customerWords(ctx);
                const typed = typeof a.note === 'string' ? a.note : undefined;
                const note = typed === undefined && !said
                    ? undefined
                    : [typed?.trim(), said].filter(Boolean).join('\n\n');
                const ids = a.sameAccount
                    ? await this.bookkeeping.sameAccountToRetry(scope, id(a.statementId))
                    : [id(a.statementId)];
                const labels = [];
                for (const sid of ids) {
                    const view = await this.bookkeeping.retry(scope, sid, note, {
                        append: true,
                    });
                    labels.push(view.label);
                }
                return done(`Reading ${labels.join(', ')} again${note?.trim() ? ' with your note' : ''}`);
            }
            case 'set_statement_balances': {
                const amount = (v) => v === null
                    ? null
                    : typeof v === 'number' && Number.isFinite(v)
                        ? v
                        : undefined;
                const reason = s(a.reason);
                if (!reason)
                    throw new Error("say why, in the customer's words");
                const result = await this.bookkeeping.setBalances(scope, id(a.statementId), {
                    openingBalance: amount(a.openingBalance),
                    closingBalance: amount(a.closingBalance),
                    reason,
                });
                const set = [
                    a.openingBalance !== undefined ? 'opening' : '',
                    a.closingBalance !== undefined ? 'closing' : '',
                ]
                    .filter(Boolean)
                    .join(' and ');
                return done(`Set the ${set} balance of ${result.statement.label}`, {
                    ok: true,
                    balancesMatch: result.balancesMatch,
                    expectedClosing: result.expectedClosing,
                    ...(result.advice && { advice: result.advice }),
                    openErrors: (result.statement.errors ?? []).map((e) => ({
                        errorId: e.id,
                        title: e.title,
                        text: e.text,
                    })),
                });
            }
            case 'add_statement_error': {
                const title = s(a.title);
                const text = s(a.text);
                if (!title || !text)
                    throw new Error('give a title and a text');
                const error = await this.statementErrors.add(scope, {
                    statementId: id(a.statementId),
                    title,
                    text,
                    note: s(a.note) ?? undefined,
                });
                return done(`Noted a problem on statement #${error.statementId}: ${error.title}`, {
                    ok: true,
                    error,
                });
            }
            case 'resolve_statement_error': {
                const result = await this.statementErrors.resolve(scope, id(a.errorId), s(a.note) ?? undefined);
                if (!result.resolved) {
                    return {
                        content: json({ ok: false, ...result }),
                        action: {
                            tool: name,
                            ok: false,
                            summary: `Statement error #${result.error.id} is still there`,
                        },
                    };
                }
                return done(`Marked fixed: ${result.error.title}`, {
                    ok: true,
                    error: result.error,
                });
            }
            case 'delete_attachment': {
                const view = await this.attachments.get(scope, id(a.attachmentId));
                await this.attachments.remove(scope, view.id);
                return done(`Deleted ${view.filename}`);
            }
            case 'file_pdf_as_statement':
                return done(await this.fileAsStatement(scope, id(a.attachmentId)));
            case 'list_schedules':
                return { content: json(await this.schedulesList(scope)) };
            case 'create_schedule': {
                const row = await this.schedulesStore().create(scope, scheduleInput(a), { createdBy: 'AI', conversationId: ctx.conversation?.id ?? null });
                const when = this.schedulesStore().describe(row);
                return done(`Scheduled "${row.title}" — ${when}`, {
                    ok: true,
                    id: row.id,
                    when,
                    channel: row.channel ?? 'preferred contact',
                    nextRunAt: row.nextRunAt?.toISOString() ?? null,
                });
            }
            case 'update_schedule': {
                const row = await this.schedulesStore().update(scope, id(a.scheduleId), scheduleInput(a));
                const when = this.schedulesStore().describe(row);
                return done(`Updated "${row.title}" — ${row.active ? when : 'paused'}`, {
                    ok: true,
                    id: row.id,
                    when,
                    active: row.active,
                });
            }
            case 'delete_schedule': {
                const row = await this.schedulesStore().remove(scope, id(a.scheduleId));
                return done(`Removed the schedule "${row.title}"`);
            }
            case 'save_rule': {
                const text = s(a.text);
                if (!text)
                    throw new Error('the rule needs words');
                const global = a.scope === 'global';
                const saved = global
                    ? await this.rules.proposeGlobalRule(text, a.topic, scope.customerId, ctx.messageId)
                    : await this.rules.saveCustomerRule(scope, text, a.topic, ctx.messageId);
                return done(!saved
                    ? `Already knew: "${text}"`
                    : global
                        ? `Suggested to the CYG team: "${text}"`
                        : `Learned for next time: "${text}"`);
            }
        }
        return { content: json({ error: `unknown tool ${name}` }) };
    }
    async switchBook(ctx, book) {
        const conversation = ctx.conversation;
        if (!conversation || conversation.channel === 'BOT' || !conversation.peer) {
            throw new Error('books are switched on the website with the book picker');
        }
        const options = await (0, book_switch_1.bookOptions)(this.prisma, conversation.customerId);
        const found = (0, assistant_prompt_1.bookCandidates)(book, options);
        if (found.length !== 1) {
            return {
                content: json({
                    error: found.length
                        ? (0, assistant_prompt_1.whichBookQuestion)(found, options)
                        : `No book called "${book ?? ''}". The books are: ${options.map((o, i) => `${i + 1} ${o.name}`).join(', ')}`,
                }),
            };
        }
        const choice = found[0];
        const updated = await (0, book_switch_1.chooseBook)(this.prisma, conversation, choice);
        const { moved, reread } = await (0, book_switch_1.moveRecentFiles)(this.prisma, updated, conversation.peer, choice);
        if (reread)
            this.processor.processSoon();
        return {
            content: json({ ok: true, book: choice.name, filesMoved: moved }),
            action: {
                tool: 'switch_book',
                ok: true,
                summary: `This chat now works on ${choice.name}${moved ? ` (moved ${moved} file${moved === 1 ? '' : 's'} there)` : ''}`,
            },
        };
    }
    async fileAsStatement(scope, attachmentId) {
        const a = await this.prisma.transactionAttachment.findFirst({
            where: { id: attachmentId, ...(0, scope_1.scopeWhere)(scope), deletedAt: null },
        });
        if (!a)
            throw new Error('attachment not found');
        if (a.mimeType !== 'application/pdf')
            throw new Error('only a PDF can be a statement');
        if (a.status === client_1.AttachmentStatus.PROCESSING)
            throw new Error('it is being read right now');
        await this.prisma.$transaction([
            this.prisma.bankStatement.create({
                data: {
                    ...(0, scope_1.scopeWhere)(scope),
                    filename: a.filename.slice(0, 191),
                    storageKey: a.storageKey,
                    sizeBytes: a.size,
                    source: a.source === 'STATEMENT' ? 'UPLOAD' : a.source,
                    status: client_1.StatementStatus.UPLOADED,
                },
            }),
            this.prisma.transactionAttachment.update({
                where: { id: a.id },
                data: { deletedAt: new Date() },
            }),
        ]);
        return `Filed ${a.filename} as a bank statement — click Generate on the Bank feeds tab to read it`;
    }
};
exports.AssistantTools = AssistantTools;
__decorate([
    (0, common_1.Optional)(),
    (0, common_1.Inject)(statement_errors_service_1.StatementErrorsService),
    __metadata("design:type", statement_errors_service_1.StatementErrorsService)
], AssistantTools.prototype, "errorsService", void 0);
__decorate([
    (0, common_1.Optional)(),
    (0, common_1.Inject)(sub_names_service_1.SubNamesService),
    __metadata("design:type", sub_names_service_1.SubNamesService)
], AssistantTools.prototype, "subNames", void 0);
__decorate([
    (0, common_1.Optional)(),
    (0, common_1.Inject)(request_filer_service_1.RequestFilerService),
    __metadata("design:type", request_filer_service_1.RequestFilerService)
], AssistantTools.prototype, "requestFiler", void 0);
exports.AssistantTools = AssistantTools = AssistantTools_1 = __decorate([
    (0, common_1.Injectable)(),
    __param(12, (0, common_1.Optional)()),
    __param(13, (0, common_1.Optional)()),
    __param(14, (0, common_1.Optional)()),
    __param(15, (0, common_1.Optional)()),
    __param(16, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        bookkeeping_service_1.BookkeepingService,
        reports_service_1.ReportsService,
        tax_service_1.TaxService,
        customer_accounts_service_1.CustomerAccountsService,
        attachments_service_1.AttachmentsService,
        attachment_processor_service_1.AttachmentProcessorService,
        name_memory_service_1.NameMemoryService,
        splits_service_1.SplitsService,
        rules_service_1.RulesService,
        file_links_1.FileLinkService,
        customer_messenger_service_1.CustomerMessenger,
        ai_schedules_store_1.AiSchedulesStore,
        communications_history_service_1.CommunicationsHistory,
        customer_outbox_service_1.CustomerOutbox,
        ai_contacts_service_1.AiContactsService,
        custom_columns_service_1.CustomColumnsService])
], AssistantTools);
//# sourceMappingURL=assistant-tools.js.map