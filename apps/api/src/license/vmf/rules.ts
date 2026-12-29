/**
 * Pure rules over a verified key: a subset of the original (see index.ts).
 */
import type { KeyPayload } from './model.js';

/** The display string, `"Licensed to <firm name>"`. */
export function licensedTo(payload: KeyPayload): string {
  return `Licensed to ${payload.firm.name}`;
}

/** Orders keys by `issued`, then `seq`: negative, zero or positive. */
export function compareKeys(a: KeyPayload, b: KeyPayload): number {
  if (a.issued !== b.issued) return a.issued < b.issued ? -1 : 1;
  return Math.sign(a.seq - b.seq);
}

/**
 * Whether `a` is strictly newer than `b`. Replace the held key `k` with a
 * candidate `c` only if `newerKey(c, k)`; an equal key is not a replacement.
 */
export function newerKey(a: KeyPayload, b: KeyPayload): boolean {
  return compareKeys(a, b) > 0;
}
