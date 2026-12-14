export const receiptRetentionMs = 7 * 24 * 60 * 60 * 1000;
export const receiptSweepIntervalMs = 60 * 60 * 1000;
export const maxReceipts = 50000;
export const validTime = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
export const validId = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-f0-9]{32}$/.test(s);
export type TraceSettlement = 'transport-accepted' | 'rejected' | 'partial' | 'unknown';
