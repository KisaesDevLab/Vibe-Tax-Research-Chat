// What the page says about how much of an attached file the assistant gets.
import type { AttachmentCoverage } from '@vibe/shared';

/** File picker filter: exactly what api/src/lib/parsers/index.ts can read. */
export const ACCEPT_ATTACHMENT_TYPES =
  '.pdf,.docx,.xlsx,.xls,.xlsm,.ods,.csv,.tsv,.txt,.md,.markdown,.html,.htm,.json';

/** Short warning for the file's chip; null when all of it is read. */
export function coverageLabel(c: AttachmentCoverage | undefined): string | null {
  switch (c?.state) {
    case 'unreadable':
      return 'cannot be read';
    case 'partial':
      return `only first ${Math.max(1, Math.floor((c.used_chars / c.total_chars) * 100))}% read`;
    case 'summary':
      return 'summary only';
    case 'skipped':
      return 'not read';
    default:
      return null;
  }
}

/** The explanation under the chips, for the files that need one. */
export function coverageNotes(coverages: Array<AttachmentCoverage | undefined>): string[] {
  const states = new Set(coverages.map((c) => c?.state));
  const notes: string[] = [];
  if (states.has('unreadable')) {
    notes.push(
      'The assistant cannot read a file marked “cannot be read”: photos, scans, password-protected files and some file types have no text it can use. Type or paste the figures you need instead.',
    );
  }
  if (states.has('partial') || states.has('summary') || states.has('skipped')) {
    notes.push(
      'These files hold more text than fits in one question, so the assistant does not see all of it. Attach only the pages you need, or paste the passage that matters.',
    );
  }
  return notes;
}
