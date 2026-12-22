import { describe, expect, it } from 'vitest';
import {
  attachmentCoverage,
  buildAttachmentPreamble,
  type AttachmentSource,
} from './attachments-context.js';
import { maskAll } from './pii/redact.js';

const same = (t: string) => t;
const file = (over: Partial<AttachmentSource>): AttachmentSource => ({
  filename: 'letter.txt',
  mime_type: 'text/plain',
  summary: null,
  full_text: 'Short letter.',
  ...over,
});

describe('attachment coverage', () => {
  it('sends the full text when it fits, even once a summary exists', () => {
    const rows = [file({ summary: 'A summary.', full_text: 'Line 7 is $1,234.' })];
    expect(attachmentCoverage(rows)[0]!.state).toBe('full');
    const prompt = buildAttachmentPreamble(rows, same);
    expect(prompt).toContain('Line 7 is $1,234.');
    expect(prompt).not.toContain('A summary.');
  });

  it('marks photos, scans and empty files as unreadable', () => {
    const rows = [
      file({ filename: 'w2.png', mime_type: 'image/png', full_text: '' }),
      file({ filename: 'scan.pdf', mime_type: 'application/pdf', full_text: '\n\n 1 \n' }),
      file({ filename: 'x.xlsx', mime_type: '', full_text: '(empty spreadsheet: x.xlsx)' }),
      file({ filename: 'hi.txt', full_text: 'hi' }),
    ];
    expect(attachmentCoverage(rows).map((c) => c.state)).toEqual([
      'unreadable',
      'unreadable',
      'unreadable',
      'full',
    ]);
    expect(buildAttachmentPreamble(rows, same)).toContain('You cannot see its contents');
  });

  it('cuts a long file, says so, and adds the summary', () => {
    const rows = [file({ full_text: 'a'.repeat(100_000), summary: 'About depreciation.' })];
    expect(attachmentCoverage(rows)[0]).toEqual({
      state: 'partial',
      used_chars: 60_000,
      total_chars: 100_000,
    });
    const prompt = buildAttachmentPreamble(rows, same);
    expect(prompt).toContain('the first 60000 of 100000 characters');
    expect(prompt).toContain('About depreciation.');
  });

  it('falls back to the summary, or nothing, once the space is used up', () => {
    const big = file({ full_text: 'a'.repeat(60_000) });
    const rows = [big, big, big, file({ summary: 'Fourth.' }), file({})];
    expect(attachmentCoverage(rows).map((c) => c.state)).toEqual([
      'full',
      'full',
      'full',
      'summary',
      'skipped',
    ]);
    expect(buildAttachmentPreamble(rows, same)).toContain('Fourth.');
  });

  it('masks text, summary and file name, including an identifier the cut would split', () => {
    const full_text = `${'a'.repeat(59_990)} SSN 123-45-6789 ${'b'.repeat(500)}`;
    const prompt = buildAttachmentPreamble(
      [file({ filename: 'W2 123-45-6789.txt', full_text, summary: 'EIN 12-3456789.' })],
      (t) => maskAll(t),
    );
    expect(prompt).not.toMatch(/123-|12-3456789/);
  });
});
