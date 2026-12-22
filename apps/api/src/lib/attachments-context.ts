// What the assistant is given of each file attached to a chat. One function
// decides it for both the prompt and the page, so the chip on screen always
// says what the model really receives.
import type { AttachmentCoverage } from '@vibe/shared';
import type { Masker } from './pii/chat-mask.js';

const PER_DOC_CHARS = 60_000;
const TOTAL_CHARS = 180_000;
/** Below this a slice of a document is not worth sending. */
const MIN_SLICE_CHARS = 200;
/** A PDF with less text than this is a scan: the parser found no text layer. */
const MIN_PDF_CHARS = 32;

export interface AttachmentSource {
  filename: string;
  mime_type: string;
  summary: string | null;
  full_text: string | null;
}

interface PlannedAttachment {
  coverage: AttachmentCoverage;
  text: string;
  summary: string;
}

function isUnreadable(a: AttachmentSource, text: string): boolean {
  if (text.length === 0) return true;
  if (text.startsWith('(empty spreadsheet:')) return true;
  const pdf = a.mime_type.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(a.filename);
  return pdf && text.length < MIN_PDF_CHARS;
}

/**
 * Full text whenever it fits, in upload order. A file too long for its share is
 * cut, and its summary goes along so the model knows what the rest holds. A
 * file that no longer fits at all is represented by its summary.
 */
function plan(rows: AttachmentSource[]): PlannedAttachment[] {
  let left = TOTAL_CHARS;
  return rows.map((a) => {
    const text = (a.full_text ?? '').trim();
    const summary = (a.summary ?? '').trim();
    const total_chars = text.length;
    if (isUnreadable(a, text)) {
      return {
        coverage: { state: 'unreadable', used_chars: 0, total_chars },
        text: '',
        summary: '',
      };
    }
    const cap = Math.min(PER_DOC_CHARS, left);
    if (total_chars <= cap) {
      left -= total_chars;
      return {
        coverage: { state: 'full', used_chars: total_chars, total_chars },
        text,
        summary: '',
      };
    }
    if (cap < MIN_SLICE_CHARS) {
      return {
        coverage: { state: summary ? 'summary' : 'skipped', used_chars: 0, total_chars },
        text: '',
        summary,
      };
    }
    left -= cap;
    return { coverage: { state: 'partial', used_chars: cap, total_chars }, text, summary };
  });
}

export function attachmentCoverage(rows: AttachmentSource[]): AttachmentCoverage[] {
  return plan(rows).map((p) => p.coverage);
}

/** The system-prompt block for a chat's attachments; empty without any. */
export function buildAttachmentPreamble(rows: AttachmentSource[], mask: Masker): string {
  if (rows.length === 0) return '';
  const parts: string[] = [
    'The user has attached the following document(s) to this chat. Treat them as primary context the user has shared with you. When the user references "the attached document", "the file", "the PDF", etc., it means the documents below. Quote them verbatim when accuracy matters; cite by filename. Where a document is marked incomplete, say so if the answer could depend on the part you were not given.',
    '',
  ];
  plan(rows).forEach((p, i) => {
    const a = rows[i]!;
    const { state, used_chars, total_chars } = p.coverage;
    parts.push(`<document filename="${mask(a.filename)}" type="${a.mime_type}">`);
    if (state === 'unreadable') {
      parts.push(
        '[No readable text: a photo, a scan or an unsupported file type. You cannot see its contents. Tell the user so if the question depends on it.]',
      );
    } else if (state === 'skipped') {
      parts.push('[Not included: earlier documents filled the space available.]');
    } else {
      if (state !== 'full' && p.summary) {
        parts.push(`[Machine-written summary of the whole document]\n${mask(p.summary)}\n`);
      }
      if (state === 'full') {
        parts.push(mask(p.text));
      } else if (state === 'partial') {
        // Mask a little past the cut, so an identifier it would split in half
        // is still recognised.
        const slice = mask(p.text.slice(0, used_chars + 64)).slice(0, used_chars);
        parts.push(`[Incomplete: the first ${used_chars} of ${total_chars} characters]\n${slice}`);
      } else {
        parts.push('[Incomplete: only the summary above is included]');
      }
    }
    parts.push('</document>', '');
  });
  return parts.join('\n');
}
