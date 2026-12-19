// Two fixtures hold the detector from both sides. Lines off real form layouts
// (synthetic values) that masking must leave exactly as they are, whoever the
// client is; and lines that must not survive it. A pattern change that fixes
// one example and breaks a form shows up here.
import { describe, expect, it } from 'vitest';
import { compileNames, type KnownName } from './detect.js';
import { maskAll } from './redact.js';

// Clients whose names are ordinary words, tax terms or famous cases.
const AWKWARD: KnownName[] = [
  { name: 'Mary Roth', person: true },
  { name: 'Tom Long', person: true },
  { name: 'Ann Page', person: true },
  { name: 'Al Gross', person: true },
  { name: 'Will Grant', person: true },
  { name: 'June Child', person: true },
  { name: 'Hope Head', person: true },
  { name: 'Sam Davis', person: true },
  { name: 'Lee Welch', person: true },
  { name: 'Will', person: true },
  { name: 'Foundation, Inc' },
  { name: 'Capital LLC' },
  { name: 'Simple Trust' },
  { name: 'State Farm Holdings' },
];

const FORM_LINES = [
  // W-2
  '1 Wages, tips, other compensation 52000.00 2 Federal income tax withheld 4100.00',
  '3 Social security wages 52000.00 4 Social security tax withheld 3224.00',
  'Social security tax withheld 589.00 9500.00',
  '5 Medicare wages and tips 52000.00 6 Medicare tax withheld 754.00',
  '12a Code DD 12500.00 12b Code D 6000.00',
  'Box 12 Code DD 12500.00',
  '15 State CT Employer state ID number 16 State wages 52000.00 17 State income tax 2100.00',
  '13 Statutory employee Retirement plan Third-party sick pay',
  // 1040
  'Filing Status Single Married filing jointly Head of household',
  '1a Total amount from Form(s) W-2, box 1 85000',
  'TOTAL INCOME IS 85000',
  '6a Social security benefits 24000 b Taxable amount 20400',
  '7 Capital gain or (loss). Attach Schedule D if required 3200',
  '19 Child tax credit or credit for other dependents from Schedule 8812 2000',
  '2 FORM 1040 LN 8 Additional income from Schedule 1, line 10',
  'wages 234 00 2023',
  'line 125 300 4500',
  'Long-term capital gains and qualified dividends 4100 1250',
  'Roth IRA contribution 6500; Roth conversion 20000; SIMPLE IRA 0',
  'PAGE 2 Gross income 91000 Net profit 12000',
  // Schedule K-1
  "Part III Partner's Share of Current Year Income, Deductions, Credits, and Other Items",
  '1 Ordinary business income (loss) 41250 14 Self-employment earnings (loss) 41250',
  '20 Other information Code Z 41250 Code AH 300',
  'J Partner share of profit, loss, and capital Beginning 25.000000 Ending 25.000000',
  // SSA-1099
  'Box 3 Benefits paid in 2023 24000.00 Box 4 Benefits repaid to SSA in 2023 0.00',
  'Box 5 Net benefits for 2023 (Box 3 minus Box 4) 24000.00',
];

// Research text and questions: checked against the whole firm's names.
const RESEARCH_LINES = [
  'In 2023 Tax Court held that the Davis factors apply; see United States v. Davis, 370 U.S. 65',
  'Welch v. Helvering, 290 U.S. 111 (1933), on ordinary and necessary expenses',
  'PLR 202312345 – TIN matching relief under Rev. Proc. 2023-15',
  'Should she do a Roth conversion before the 2026 sunset?',
  'What will the private foundation owe on net investment income?',
  'The court will grant relief only where the Child Tax Credit was claimed.',
  'held for 5 years in a way that satisfies section 1202',
];

const MUST_MASK: Array<[text: string, names: KnownName[], gone: string[], kept?: string]> = [
  [
    'JOHN Q SMITH 123-45-6789 123 MAIN ST SPRINGFIELD, MO 65807',
    [{ name: 'John Smith', person: true }],
    ['JOHN', 'SMITH', '6789', 'MAIN', 'SPRINGFIELD', '65807'],
    'MO',
  ],
  ['52000.00 4100.00 123 OAK ST', [], ['OAK'], '52000.00 4100.00 '],
  [
    'Home: 4521 5TH AVE APT 3B, Kansas City, KS 66101',
    [],
    ['4521', '5TH', 'Kansas', '66101'],
    'KS',
  ],
  ['PO Box 1182, Joplin, MO 64802', [], ['1182', 'Joplin'], 'MO'],
  ['JOHN SMITH MD and JOHN Q SMITH', [{ name: 'John Smith MD', person: true }], ['SMITH', 'JOHN']],
  ['John Smith IV', [{ name: 'John Smith IV', person: true }], ['Smith']],
  [
    'John Smith and Jane Doe; DOE, JANE; Mr. Smith',
    [{ name: 'John Smith & Jane Doe', person: true }],
    ['Smith', 'Doe', 'DOE', 'JANE'],
  ],
  [
    'John and Jane Smith; Jane Smith; John Smith',
    [{ name: 'John and Jane Smith', person: true }],
    ['Smith', 'Jane', 'John'],
  ],
  ['Smith & Jones LLP engagement', [{ name: 'Smith & Jones LLP' }], ['Smith', 'Jones']],
  ["Mary Roth; Ms. Roth; Roth's basis", AWKWARD, ['Roth', 'Mary']],
  ["Mr. Will and Will's return", AWKWARD, ['Will']],
  [
    'SSN 123 45 6789 DOB 04/12/1961 tel (417) 555-0100 a.b@example.com',
    [],
    ['6789', '1961', '0100', 'example'],
  ],
  ['86-10 Roosevelt Ave, Jackson Heights, NY 11372', [], ['86-10', 'Roosevelt', '11372'], 'NY'],
  ['John Smith,123 Main St,Springfield,MO 65807', [], ['Main']],
  ['350 W 42 ST NEW YORK NY 10036', [], ['42 ST', 'YORK', '10036'], 'NY'],
  ['4521 5Th Ave', [], ['5Th']],
  ['123 MAIN ST HARTFORD CT 06103', [], ['MAIN', 'HARTFORD', '06103'], 'CT'],
  ['social security\nnumber 123 45 6789', [], ['6789']],
  ['Date of birth\n04/12/1961', [], ['1961']],
  [
    'J. SMITH 2023 W-2; Smith wages 52000',
    [{ name: 'J. Smith', person: true }],
    ['SMITH', 'Smith'],
  ],
  ['Estate of John Smith, deceased', [{ name: 'Estate of John Smith' }], ['John', 'Smith']],
  [
    'Friends of the Library annual',
    [{ name: 'Friends of the Library Inc' }],
    ['Friends', 'Library'],
  ],
  ['Ronald J McDonald', [{ name: 'RONALD MCDONALD', person: true }], ['Ronald', 'McDonald']],
  ['RONALD J McDONALD', [{ name: 'Ronald McDonald', person: true }], ['RONALD', 'McDONALD']],
  ['Pat O’Brien; O’Brien', [{ name: "Pat O'Brien", person: true }], ['Brien']],
  ['TINA V. SMITH; JACK V SMITH', [{ name: 'John Smith', person: true }], ['SMITH']],
  [
    'Maria De La Cruz; DE LA CRUZ, MARIA',
    [{ name: 'De La Cruz, Maria', person: true }],
    ['Maria', 'Cruz', 'CRUZ'],
  ],
  [
    'Jane Doe; DOE, JANE',
    [{ name: 'Smith, John & Doe, Jane', person: true }],
    ['Doe', 'DOE', 'JANE'],
  ],
];

describe('detector corpus', () => {
  it('finishes on a name outside the basic plane', () => {
    const names = [{ name: '太郎 𠮷田川', person: true }];
    expect(maskAll('太郎 𠮷田川 filed; 𠮷田川 paid', { names })).toBe(
      '[REDACTED-NAME] filed; [REDACTED-NAME] paid',
    );
  });

  it('leaves form and research lines alone, whoever the clients are', () => {
    const compiled = compileNames(AWKWARD);
    for (const line of FORM_LINES) {
      expect(maskAll(line, { extended: true })).toBe(line);
      expect(maskAll(line, { extended: true, names: compiled })).toBe(line);
    }
    for (const line of [...FORM_LINES, ...RESEARCH_LINES]) {
      expect(maskAll(line, { extended: true })).toBe(line);
      expect(maskAll(line, { extended: true, names: compiled, nameScope: 'firm' })).toBe(line);
    }
  });

  it('masks addresses, identifiers and the names on the record', () => {
    for (const [text, names, gone, kept] of MUST_MASK) {
      const out = maskAll(text, { extended: true, names });
      for (const piece of gone) expect(out, `${text} → ${out}`).not.toContain(piece);
      if (kept) expect(out, `${text} → ${out}`).toContain(kept);
    }
  });

  it('a typed question: full names in any case, a surname alone only with evidence', () => {
    const names = compileNames([
      { name: 'John Smith', person: true },
      { name: 'Sam Davis', person: true },
      { name: 'Acme LLC' },
    ]);
    const ask = (t: string) => maskAll(t, { extended: true, names, nameScope: 'firm' });
    expect(ask('basis for john smith after the sale')).toBe(
      'basis for [REDACTED-NAME] after the sale',
    );
    expect(ask("Mr. Smith's K-1 and Smith's basis")).toBe(
      'Mr. [REDACTED-NAME] K-1 and [REDACTED-NAME] basis',
    );
    expect(ask('John called; does Smith owe SE tax?')).toBe(
      'John called; does [REDACTED-NAME] owe SE tax?',
    );
    // No evidence that it is the client: a case, a term, anybody's surname.
    expect(ask('Do the Davis factors apply?')).toBe('Do the Davis factors apply?');
    expect(ask('Does Smith control here?')).toBe('Does Smith control here?');
    expect(ask('does Acme qualify for 199A')).toBe('does [REDACTED-NAME] qualify for 199A');
    expect(ask('Acme wants S status. does acme owe?')).toBe(
      '[REDACTED-NAME] wants S status. does [REDACTED-NAME] owe?',
    );
    expect(ask('basis for smith, john')).toBe('basis for [REDACTED-NAME]');
  });

  it("a client's own pages: the surname alone is the client, except in a case name", () => {
    const names = [{ name: 'Sam Davis', person: true }];
    expect(maskAll('DAVIS 2023 K-1; Davis Family Trust', { names })).toBe(
      '[REDACTED-NAME] 2023 K-1; [REDACTED-NAME] Family Trust',
    );
    expect(maskAll('United States v. Davis', { names })).toBe('United States v. Davis');
  });
});
