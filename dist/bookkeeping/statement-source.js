"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isFeedSource = exports.FEED_SOURCES = void 0;
exports.FEED_SOURCES = ['PLAID', 'QUICKBOOKS'];
const isFeedSource = (source) => source === 'PLAID' || source === 'QUICKBOOKS';
exports.isFeedSource = isFeedSource;
//# sourceMappingURL=statement-source.js.map