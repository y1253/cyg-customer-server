// Its own file (2026-12-24) so the bank-row categorizer and the statement extractor can both
// import it without importing each other.
/**
 * How the AI names the payee of a line. Shared with the backfill script
 * (`scripts/backfill-transaction-names.ts`) so the two never drift apart.
 */
export const NAME_RULE =
  'name: the merchant, payee or payer in the description, as a short clean company or person name — e.g. "WALMART SUPERCENTER #1234 TORONTO" -> "Walmart", "STRIPE TRANSFER ST-X9Y8" -> "Stripe", "GOOGLE *WORKSPACE" -> "Google Workspace". Leave out store numbers, card digits, dates, cities and reference codes. null when no name can be identified (e.g. "SERVICE CHARGE", "TRANSFER 0042", "INTEREST").';
