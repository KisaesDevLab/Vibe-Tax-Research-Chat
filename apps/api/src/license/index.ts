/**
 * "Licensed to <firm name>" — all a license key does in this version of Vibe Tax
 * Research. Nothing asks for a key, and nothing is limited or unlocked by one, so no
 * other part of the app may depend on this folder. ANY valid firm key that is not
 * canceled gives the name; its product lines are never looked at. Keys are checked
 * on this server only; nothing is sent anywhere.
 *
 * A key is saved by an admin (Admin → Settings → License) or mounted read-only as a file.
 * The newest valid one wins. Key text is never logged, audited or sent back.
 */
import { open } from 'node:fs/promises';
import type { ShippedLicensing } from './shipped.js';
import {
  newerKey,
  verifyKey,
  verifyRevocations,
  type KeyPayload,
  type RevocationList,
  type VerifyReason,
} from './vmf/index.js';

/** What the `license_key` setting holds. No route returns the key text. */
export interface SavedKey {
  key: string;
  key_id: string;
}

export interface Licensing {
  keys: ShippedLicensing['keys'];
  revoked: RevocationList | null;
}

interface Log {
  warn(obj: object, msg: string): void;
}

/** What the version ships, ready to use; null (dormant) while it trusts no signing key. */
export function licensing(shipped: ShippedLicensing, log: Log): Licensing | null {
  if (Object.keys(shipped.keys).length === 0) return null;
  let revoked: RevocationList | null = null;
  if (shipped.revocations) {
    try {
      const r = verifyRevocations(shipped.revocations, shipped.keys);
      if (r.ok) revoked = r.list;
      else log.warn({ reason: r.reason }, 'the list of cancelled license keys cannot be used');
    } catch {
      log.warn({}, 'the list of cancelled license keys cannot be used');
    }
  }
  return { keys: shipped.keys, revoked };
}

const INCOMPLETE = 'This is not a whole license key. Copy all of it and try again.';
/** Why a key cannot be used, for the admin who entered it. */
const SAY: Record<VerifyReason, string> = {
  bad_prefix: 'This is not a license key. A key starts with VMF1.',
  bad_format: INCOMPLETE,
  bad_base64: INCOMPLETE,
  bad_json: INCOMPLETE,
  bad_signature: 'Part of this license key was changed or lost. Copy all of it and try again.',
  unknown_kid:
    'This version of Vibe Tax Research cannot check this license key. Update the app, then try again.',
  bad_field:
    'This version of Vibe Tax Research cannot read this license key. Update the app, then try again.',
  revoked: 'This license key was canceled. If your firm has a newer one, use that.',
};

export type Checked = { ok: true; payload: KeyPayload } | { ok: false; problem: string };
export function checkKey(l: Licensing, text: string): Checked {
  try {
    const r = verifyKey(text, {
      trustedKeys: l.keys,
      ...(l.revoked ? { revocations: l.revoked } : {}),
    });
    return r.ok ? r : { ok: false, problem: SAY[r.reason] };
  } catch {
    // only a malformed key in shipped.ts; a test keeps that from shipping
    return { ok: false, problem: SAY.unknown_kid };
  }
}

/** More than any key plus a final newline (a key is under 6 KB). */
const MAX_FILE_BYTES = 16_384;
/** The mounted key file's text; null when there is none. */
export async function readKeyFile(path: string): Promise<string | null> {
  let f;
  try {
    f = await open(path, 'r');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
  try {
    const s = await f.stat();
    if (!s.isFile() || s.size > MAX_FILE_BYTES) return '';
    return await f.readFile('utf8');
  } finally {
    await f.close();
  }
}

export interface LicenseState {
  /** The key in use: the newest valid one. */
  in_use: KeyPayload | null;
  /** The key an admin saved, and why it cannot be used if so. */
  saved: { key_id: string; problem: string | null } | null;
  /** The mounted file, if there is one. */
  file: { key_id: string | null; problem: string | null } | null;
}

/** Read and checked every time, so a replaced file or a restored database needs no restart. */
export async function licenseState(
  l: Licensing,
  readSaved: () => Promise<unknown>,
  keyFile: string,
): Promise<LicenseState> {
  const raw = (await readSaved()) as Partial<SavedKey> | null | undefined;
  const savedCheck = typeof raw?.key === 'string' ? checkKey(l, raw.key) : null;
  let fileCheck: Checked | null = null;
  try {
    const text = await readKeyFile(keyFile);
    if (text !== null) fileCheck = checkKey(l, text);
  } catch {
    fileCheck = { ok: false, problem: 'The key file cannot be read.' };
  }
  let in_use: KeyPayload | null = null;
  for (const c of [savedCheck, fileCheck])
    if (c?.ok && (!in_use || newerKey(c.payload, in_use))) in_use = c.payload;
  const problem = (c: Checked) => (c.ok ? null : c.problem);
  return {
    in_use,
    saved: savedCheck && {
      key_id: savedCheck.ok ? savedCheck.payload.key_id : String(raw?.key_id ?? 'unknown'),
      problem: problem(savedCheck),
    },
    file: fileCheck && {
      key_id: fileCheck.ok ? fileCheck.payload.key_id : null,
      problem: problem(fileCheck),
    },
  };
}
