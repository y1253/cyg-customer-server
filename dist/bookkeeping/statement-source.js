"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isFeedSource = exports.FEED_SOURCES = exports.ACCRUAL_SOURCE = void 0;
exports.ACCRUAL_SOURCE = 'ACCRUAL';
exports.FEED_SOURCES = ['PLAID', 'QUICKBOOKS', exports.ACCRUAL_SOURCE];
const isFeedSource = (source) => !!source && exports.FEED_SOURCES.includes(source);
exports.isFeedSource = isFeedSource;
//# sourceMappingURL=statement-source.js.map