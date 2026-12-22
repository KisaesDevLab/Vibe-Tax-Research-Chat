// Masking of chat text (the `pii_strip_enabled` setting: on for new installs,
// off on installs older than that default).
//
// Core level only: SSN / ITIN, EIN and account numbers. The extended level
// (names, dates, addresses) is for text nobody asks questions about; a research
// question depends on its dates and places.
//
// Like all of lib/pii this is pattern matching. Nothing that describes this
// setting to a user may promise more than "numbers that look like…".
import { SETTING_KEYS } from '@vibe/db/schema';
import { getSetting } from '../settings-store.js';
import { maskAll } from './redact.js';

export type Masker = (text: string) => string;

const identity: Masker = (text) => text;

/**
 * The masker for this turn or job: identity while the setting is off. A failed
 * settings read throws. The caller must not send the text in that case, since
 * the firm may have asked for it to be masked.
 */
export async function chatMasker(): Promise<Masker> {
  const enabled = await getSetting<boolean>(SETTING_KEYS.PII_STRIP_ENABLED);
  return enabled === true ? (text) => maskAll(text) : identity;
}
