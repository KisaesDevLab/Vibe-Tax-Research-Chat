// TP-11 — applies accepted PII hits to the message texts before the
// snapshot freezes. Replacements happen end-to-start per message so the
// recorded offsets stay valid while editing.
import { detectPii, type DetectOptions, type PiiHit, type PiiKind } from './detect.js';

const PLACEHOLDER: Record<PiiKind, string> = {
  ssn: '[REDACTED-SSN]',
  ein: '[REDACTED-EIN]',
  account: '[REDACTED-ACCOUNT]',
  phone: '[REDACTED-PHONE]',
  email: '[REDACTED-EMAIL]',
  dob: '[REDACTED-DOB]',
  address: '[REDACTED-ADDRESS]',
  name: '[REDACTED-NAME]',
};

/** One text with everything detection finds masked: for text nobody reviews. */
export function maskAll(text: string, options: DetectOptions = {}): string {
  if (!text) return text;
  return applyRedactions([text], detectPii([text], options))[0] ?? text;
}

export function applyRedactions(texts: string[], accepted: PiiHit[]): string[] {
  const byMessage = new Map<number, PiiHit[]>();
  for (const hit of accepted) {
    const list = byMessage.get(hit.location.message_index) ?? [];
    list.push(hit);
    byMessage.set(hit.location.message_index, list);
  }
  return texts.map((text, i) => {
    const hitsHere = byMessage.get(i);
    if (!hitsHere || hitsHere.length === 0) return text;
    let out = text;
    for (const hit of [...hitsHere].sort((a, b) => b.location.start - a.location.start)) {
      const mask = hit.keep ? `${PLACEHOLDER[hit.kind]} ${hit.keep}` : PLACEHOLDER[hit.kind];
      out = out.slice(0, hit.location.start) + mask + out.slice(hit.location.end);
    }
    return out;
  });
}

/**
 * Masks repeats of already accepted values in `texts[from..]`. A search query
 * tends to carry the bare number without the "EIN" or "SSN" label detection
 * needs, so accepting the hit in the message has to cover it there too.
 */
export function maskRepeats(texts: string[], accepted: PiiHit[], from: number): string[] {
  return texts.map((text, i) => {
    if (i < from) return text;
    let out = text;
    for (const hit of accepted) {
      // The same number may be written with or without separators, or encoded
      // in a URL, so match on its digits. (?<!\d) and (?!\d) keep it from
      // matching inside a longer number.
      const digits = hit.match.replace(/\D/g, '').split('');
      // Kinds that are not numbers (a name, an email) repeat as written.
      const numeric = ['ssn', 'ein', 'account', 'phone'].includes(hit.kind) && digits.length >= 4;
      const pattern = numeric
        ? `(?<!\\d)${digits.join('(?:[-\\s.+]|%20|%2D)?')}(?!\\d)`
        : hit.match.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!pattern) continue;
      out = out.replace(new RegExp(pattern, 'gi'), PLACEHOLDER[hit.kind]);
    }
    return out;
  });
}
