/**
 * Checks a firm's license key (format VMF1). A SUBSET, copied from Kisaes' own
 * license key library, commit 65bb3467551f7a671f3125b1b0af27e6b5695d49.
 *
 * Kept: checking a key and the list of canceled keys, which of two keys is newer,
 * and the "Licensed to" text. Left out, because nothing here uses it: what a
 * product line allows, seats, grace and trials (parts of rules.ts, date.ts and
 * model.ts). What signs keys was never copied. The code that was kept is
 * unchanged; only imports (".js", and "zod/v4", which the installed zod 3
 * carries), comments and formatting differ. Take a new copy instead of editing
 * it, with its vectors (test/license-vectors, only the key, list and newer-key
 * ones).
 */
export { newerKey } from './rules.js';
export type { KeyPayload, RevocationList, VerifyReason } from './model.js';
export { verifyKey, verifyRevocations } from './verify.js';
