// Replaces gst2.0's src/domain/rates.js (that one reads an HSN file from disk, Node only). tax-engine.js only needs
// isStandardRate, and only to warn. Slabs as of GST 2.0 (22 Sep 2025): 0, 5, 18, 40, plus the special metal rates;
// 12 and 28 kept so older invoices still compute without a warning.
export const RATE_SLABS = Object.freeze([0, 0.1, 0.25, 1.5, 3, 5, 12, 18, 28, 40]);
export function isStandardRate(rate) { return RATE_SLABS.includes(Number(rate)); }
