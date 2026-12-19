// TP-11 — seeded SSN/EIN fixtures; also feeds the TP-15 security
// checklist item "archive PII detect-pass exercised".
import { describe, it, expect } from 'vitest';
import { detectPii, compileNames } from './detect.js';
import { applyRedactions, maskRepeats, maskAll } from './redact.js';

describe('detectPii', () => {
  it('finds dashed SSNs anywhere', () => {
    const hits = detectPii(['The taxpayer, SSN 123-45-6789, filed jointly.']);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.kind).toBe('ssn');
    expect(hits[0]!.match).toBe('123-45-6789');
  });

  it('finds dashed EINs with or without a label', () => {
    expect(detectPii(['Their EIN is 12-3456789.'])).toHaveLength(1);
    expect(detectPii(['Ref 12-3456789 on the invoice.'])[0]!.kind).toBe('ein');
    // A phone number is not an EIN, and core detection leaves it alone.
    expect(detectPii(['Call 800-829-1040.'])).toHaveLength(0);
  });

  it('finds a spaced SSN and an ITIN only with a label', () => {
    expect(detectPii(['SSN 123 45 6789'])[0]!.kind).toBe('ssn');
    expect(detectPii(['ITIN: 912345678'])[0]!.kind).toBe('ssn');
    // Unlabelled it is a row of figures, at either level.
    expect(detectPii(['wages 234 00 2023'], { extended: true })).toHaveLength(0);
    expect(detectPii(['PLR 202312345 – TIN matching relief'])).toHaveLength(0);
  });

  it('extended: contact details, birth dates and addresses', () => {
    const text =
      'JOHN Q SMITH 123 MAIN ST APT 4 SPRINGFIELD, MO 65807 (417) 555-0100 js@example.com DOB 04/15/1970 filed 03/01/2024';
    const kinds = detectPii([text], { extended: true }).map((h) => h.kind);
    expect(kinds.sort()).toEqual(['address', 'dob', 'email', 'phone']);
    expect(maskAll(text, { extended: true })).toBe(
      'JOHN Q SMITH [REDACTED-ADDRESS] MO [REDACTED-PHONE] [REDACTED-EMAIL] DOB [REDACTED-DOB] filed 03/01/2024',
    );
    // Ordinary prose with a number and a street word is not an address.
    expect(detectPii(['held for 5 years in a way that'], { extended: true })).toHaveLength(0);
    expect(detectPii([text])).toHaveLength(0);
  });

  it('masks the names it is given, in the forms a return prints them', () => {
    const names = [{ name: 'John Smith', person: true }, { name: 'Acme Holdings, LLC' }];
    const mask = (t: string) => maskAll(t, { names });
    expect(mask('JOHN Q SMITH and Smith, John')).toBe('[REDACTED-NAME] and [REDACTED-NAME]');
    expect(mask("Mr. Smith's basis; Jane Smith")).toBe(
      'Mr. [REDACTED-NAME] basis; Jane [REDACTED-NAME]',
    );
    expect(mask('acme holdings paid; other holdings did not')).toBe(
      '[REDACTED-NAME] paid; other holdings did not',
    );
    // A surname is only masked written as a name, and a short one never alone.
    expect(mask('the blacksmith and smithing')).toBe('the blacksmith and smithing');
    expect(maskAll('Li paid', { names: [{ name: 'Wei Li', person: true }] })).toBe('Li paid');
    expect(
      maskAll('John and Jane Smith; Jane Smith', {
        names: [{ name: 'John and Jane Smith', person: true }],
      }),
    ).toBe('[REDACTED-NAME]; [REDACTED-NAME]');
  });

  it('finds bare 9-digit runs only when labelled', () => {
    const ssn = detectPii(['social security number: 123456789']);
    expect(ssn).toHaveLength(1);
    expect(ssn[0]!.kind).toBe('ssn');
    expect(detectPii(['Order number 123456789 shipped.'])).toHaveLength(0);
  });

  it('finds account numbers only near account/routing labels', () => {
    const hits = detectPii(['Wire to account 123456789012, routing 021000021.']);
    expect(hits.map((h) => h.kind)).toEqual(['account', 'account']);
    expect(detectPii(['The year 20250101120000 appears here.'])).toHaveLength(0);
  });

  it('does not double-claim a span already matched as SSN', () => {
    const hits = detectPii(['SSN 123-45-6789 for the account holder.']);
    expect(hits).toHaveLength(1);
  });

  it('reports per-message locations', () => {
    const hits = detectPii(['clean text', 'SSN 123-45-6789']);
    expect(hits[0]!.location.message_index).toBe(1);
  });
});

describe('applyRedactions', () => {
  it('replaces accepted hits with typed placeholders', () => {
    const texts = ['SSN 123-45-6789 and EIN 12-3456789 on file.'];
    const hits = detectPii(texts);
    expect(hits).toHaveLength(2);
    const out = applyRedactions(texts, hits);
    expect(out[0]).toBe('SSN [REDACTED-SSN] and EIN [REDACTED-EIN] on file.');
  });

  it('handles multiple hits in one message end-to-start', () => {
    const texts = ['SSN 111-22-3333 then SSN 444-55-6666.'];
    const out = applyRedactions(texts, detectPii(texts));
    expect(out[0]).toBe('SSN [REDACTED-SSN] then SSN [REDACTED-SSN].');
  });

  it('leaves unaccepted hits in place', () => {
    const texts = ['SSN 111-22-3333 then SSN 444-55-6666.'];
    const hits = detectPii(texts);
    const out = applyRedactions(texts, [hits[0]!]);
    expect(out[0]).toBe('SSN [REDACTED-SSN] then SSN 444-55-6666.');
  });
});

describe('maskRepeats', () => {
  it('masks an accepted value where it recurs without its label', () => {
    const texts = ['Their EIN is 12-3456789.', '12-3456789 exempt status', 'id=123456789'];
    const hits = detectPii(texts);
    expect(hits).toHaveLength(2);
    expect(maskRepeats(applyRedactions(texts, hits), hits, 1).slice(1)).toEqual([
      '[REDACTED-EIN] exempt status',
      'id=[REDACTED-EIN]',
    ]);
    expect(maskRepeats(texts, [], 1)).toEqual(texts);
  });

  it('masks a dashed repeat of an undashed value, but not a longer number', () => {
    const texts = ['EIN 123456789', '12-3456789 status', 'q=12%2D3456789', '9123456789'];
    expect(maskRepeats(texts, detectPii(texts.slice(0, 1)), 1).slice(1)).toEqual([
      '[REDACTED-EIN] status',
      'q=[REDACTED-EIN]',
      '9123456789',
    ]);
  });

  it('repeats of a name or an email are matched as written', () => {
    const texts = ['Client js@example.com', 'again JS@EXAMPLE.COM here'];
    const hits = detectPii(texts.slice(0, 1), { extended: true });
    expect(maskRepeats(texts, hits, 1)[1]).toBe('again [REDACTED-EMAIL] here');
  });

  it('leaves tax figures, box codes and courts alone', () => {
    for (const text of [
      'Box 12 Code DD 12500.00',
      'TOTAL INCOME IS 85000',
      'wages 234 00 2023',
      'line 125 300 4500',
      'In 2023 Tax Court held that',
    ]) {
      expect(maskAll(text, { extended: true })).toBe(text);
    }
    expect(maskAll('Phone 417 555 0100; Springfield, MO 65807', { extended: true })).toBe(
      'Phone [REDACTED-PHONE]; [REDACTED-ADDRESS] MO',
    );
  });

  it('a contact who shares the surname is masked whole', () => {
    const names = [
      { name: 'John Smith', person: true },
      { name: 'Jane Smith', person: true },
    ];
    expect(maskAll('Jane Smith and John Smith filed jointly. JANE A SMITH', { names })).toBe(
      '[REDACTED-NAME] and [REDACTED-NAME] filed jointly. [REDACTED-NAME]',
    );
  });

  it('knows a surname as it is written on the record, and "Last, First" records', () => {
    const names = [
      { name: 'Ronald McDonald', person: true },
      { name: "Pat O'Brien", person: true },
      { name: 'Garcia, Maria L', person: true },
    ];
    expect(maskAll("Mr. McDonald's basis; O'Brien said; MARIA GARCIA; Ms. Garcia", { names })).toBe(
      'Mr. [REDACTED-NAME] basis; [REDACTED-NAME] said; [REDACTED-NAME]; Ms. [REDACTED-NAME]',
    );
  });

  it('a name that is an ordinary tax word is only masked where it reads as a name', () => {
    const names = [
      { name: 'Mary Long', person: true },
      { name: 'Tom Page', person: true },
      { name: 'Al Gross', person: true },
      { name: 'Capital LLC' },
    ];
    const text = 'Long-term capital gains. PAGE 2 Gross income';
    expect(maskAll(text, { names })).toBe(text);
    expect(maskAll("Mary Long; Mr. Long; Long's return", { names })).toBe(
      '[REDACTED-NAME]; Mr. [REDACTED-NAME]; [REDACTED-NAME] return',
    );
  });

  it('compiled names give the same result and skip texts without the name', () => {
    const names = [{ name: 'John Smith', person: true }];
    const compiled = compileNames(names);
    expect(maskAll('Smith paid', { names: compiled })).toBe(maskAll('Smith paid', { names }));
    expect(detectPii(['nothing here'], { names: compiled })).toHaveLength(0);
  });
});
