// TP-11 — pattern detection of personal data. Two levels:
//
//   - core (default): taxpayer and account identifiers. This is the list a
//     person reviews in the archive dialog, so it has to stay short and
//     precise.
//   - extended: also contact details, birth dates, street addresses and the
//     names it is told about. For text that is stored as derived text or sent
//     to another service (client documents, the question that is embedded),
//     where every hit is masked without review.
//
// It is pattern matching, not understanding: a name it was not given, or an
// address written unusually, passes through. Nothing downstream may describe
// its output as free of personal data.
//
// The other failure matters as much: this runs over tax documents, where a
// row of figures, a box code or the words "Tax Court" must come through
// intact. Every pattern below is written against that text, and the tests
// hold both directions.

export type PiiKind = 'ssn' | 'ein' | 'account' | 'phone' | 'email' | 'dob' | 'address' | 'name';

export interface PiiHit {
  id: string;
  kind: PiiKind;
  match: string;
  /** ±40 chars around the match for the review UI. */
  context: string;
  location: { message_index: number; start: number; end: number };
}

export interface KnownName {
  name: string;
  /** A person's name: the surname alone is masked too. */
  person?: boolean;
}

interface NamePatterns {
  full: RegExp[];
  alone: RegExp[];
}

/** A known name prepared for matching; see compileNames. */
export interface CompiledName {
  /** Lower-case word every pattern needs: a text without it is skipped. */
  needle: string;
  /** Built the first time the needle turns up in a text, then kept. */
  patterns(): NamePatterns;
}

export interface DetectOptions {
  extended?: boolean;
  /** Names to mask wherever they appear: the client and their contacts. */
  names?: KnownName[] | CompiledName[];
}

const SSN_DASHED = /\b\d{3}-\d{2}-\d{4}\b/g;
// "123 45 6789" and "123.45.6789", as tax software often prints them. Always
// wants its label: three spaced groups are also a row of figures.
const SSN_SPACED = /\b\d{3}[ .]\d{2}[ .]\d{4}\b/g;
const EIN_DASHED = /\b\d{2}-\d{7}\b/g;
const BARE_9 = /\b\d{9}\b/g;
const ACCOUNT_RUN = /\b\d{8,17}\b/g;

// Not a bare "TIN": "TIN matching" is a tax topic, and a ruling number beside
// it is not a taxpayer's number.
const SSN_LABEL = /\b(ssn|social security|itin|taxpayer identification|taxpayer id)\b/i;
const EIN_LABEL = /\b(ein|employer identification|fein|tax id)\b/i;
const ACCOUNT_LABEL = /\b(account|acct|routing|iban)\b/i;
const DOB_LABEL = /\b(dob|d\.o\.b\.?|date of birth|birth ?date|born)\b/gi;
const PHONE_LABEL = /\b(phone|telephone|tel|cell|mobile|fax)\b/i;

const EMAIL = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,4}\b/g;
// Written as a phone number: brackets, dashes or dots.
const PHONE =
  /(?<![\d-])(?:\+?1[-. ]?)?(?:\(\d{3}\)\s?\d{3}[-. ]|\d{3}[-.]\d{3}[-.])\d{4}(?![\d-])/g;
// Only spaces: also a row of figures, so it wants a label.
const PHONE_SPACED = /(?<![\d-])\d{3} \d{3} \d{4}(?![\d-])/g;
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?';
const DATE = new RegExp(
  `\\b(?:\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|${MONTH} \\d{1,2},? \\d{4})\\b`,
  'gi',
);

// Street addresses. Case-sensitive on purpose: the words before the suffix
// must be capitalised (or all caps, as on a printed return), which keeps
// "5 years in a way" from matching "Way".
const SUFFIXES = [
  'Street',
  'St',
  'Avenue',
  'Ave',
  'Road',
  'Rd',
  'Boulevard',
  'Blvd',
  'Drive',
  'Dr',
  'Lane',
  'Ln',
  'Court',
  'Ct',
  'Way',
  'Place',
  'Pl',
  'Circle',
  'Cir',
  'Terrace',
  'Ter',
  'Parkway',
  'Pkwy',
  'Highway',
  'Hwy',
  'Trail',
  'Trl',
  'Loop',
];
const SUFFIX = SUFFIXES.flatMap((s) => [s, s.toUpperCase()]).join('|');
// "In 2023 Tax Court held": a court is not a street.
const COURTS = ['Tax', 'Supreme', 'District', 'Circuit', 'Appeals', 'Claims', 'Bankruptcy'];
const NOT_A_COURT = COURTS.flatMap((c) => [c, c.toUpperCase()])
  .map((c) => `(?<!${c} )`)
  .join('');
const STATES =
  'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|PR|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY';
const UNIT = '(?:[,\\s]+(?:Apt|APT|Suite|SUITE|Ste|STE|Unit|UNIT|#)\\.?\\s*[A-Za-z0-9-]+)?';
const CITY = "[A-Z][A-Za-z.'-]+(?:\\s[A-Z][A-Za-z.'-]+){0,2}";
const ZIP = '\\d{5}(?:-\\d{4})?';
// After a street line the comma is optional ("SPRINGFIELD MO 65807").
const AFTER_STREET = `(?:[,\\s]+${CITY},?\\s+(?:${STATES})\\s+${ZIP})?`;
const STREET = new RegExp(
  `\\b\\d{1,6}\\s+(?:[A-Z0-9][A-Za-z0-9.'-]*\\s+){1,4}${NOT_A_COURT}(?:${SUFFIX})\\b\\.?${UNIT}${AFTER_STREET}`,
  'g',
);
const PO_BOX = new RegExp(`\\bP\\.?\\s?O\\.?\\s+(?:Box|BOX)\\s+\\d+${AFTER_STREET}`, 'g');
// Standing alone it needs the comma and a real state: "Code DD 12500" and
// "INCOME IS 85000" are a box code and a total.
const CITY_LINE = new RegExp(`\\b${CITY},\\s*(?:${STATES})\\s+${ZIP}\\b`, 'g');

const CONTEXT_RADIUS = 40;

function contextAround(text: string, start: number, end: number): string {
  return text.slice(
    Math.max(0, start - CONTEXT_RADIUS),
    Math.min(text.length, end + CONTEXT_RADIUS),
  );
}

function labelNear(text: string, start: number, end: number, label: RegExp): boolean {
  return label.test(contextAround(text, start, end));
}

// Words in an entity's name that say nothing about who it is.
const NAME_NOISE =
  /^(llc|inc|incorporated|corp|corporation|co|company|lp|llp|ltd|pllc|pc|the|and|of|mr|mrs|ms|dr|jr|sr|ii|iii)$/i;

// Surnames and one-word business names that are also words a tax document is
// full of. Masking them wherever they stand would wreck the text ("Long-term
// capital gains" for a client named Long), so they are only masked where the
// context says name.
const ORDINARY_WORDS = new Set(
  (
    'long short page gross capital price young cash gain gains loss trust bond stock sales bill ' +
    'cost field form line box hill may march april june august wages wage tax income net total ' +
    'basis grant law court case rule code day west east north south lane street park white black ' +
    'green brown gold silver rich small little best good major minor first second early late ' +
    'bank banks fund funds estate gift gifts rent rents interest credit credits check checks ' +
    'cross sharp fair fine free even level round square prior post senior junior chase stone ' +
    'rose wood woods lake rivers bridge church temple school college power service ' +
    'services partner partners holding holdings group global national american united general ' +
    'property properties management consulting associates enterprises solutions ventures'
  ).split(' '),
);

const WORD_START = '(?<![\\p{L}\\p{N}])';
const WORD_END = '(?![\\p{L}\\p{N}])';
// A name on its own is not the start of a compound ("Long-term").
const NAME_END = '(?![\\p{L}\\p{N}]|-\\p{L})';
const POSSESSIVE = "(?:['’]s)?";

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Patterns for one known name. `full`: the words in order (a middle name or
 * initial may sit between them), "Last, First", and for several given names
 * each with the surname. `alone`: a person's surname by itself, written as a
 * name. Null when the name is too short or too ordinary to match safely.
 */
function compileName(known: KnownName): CompiledName | null {
  const words = nameWords(known);
  if (words.length === 0) return null;
  const surname = words[words.length - 1]!;
  const ordinary = ORDINARY_WORDS.has(surname.toLowerCase());
  if (words.length === 1 && (surname.length < 4 || ordinary)) return null;
  let built: NamePatterns | undefined;
  return {
    needle: surname.toLowerCase(),
    patterns: () => (built ??= buildPatterns(known, words, ordinary)),
  };
}

function nameWords(known: KnownName): string[] {
  let raw = known.name;
  // A person recorded as "Smith, John Q": the surname is the first word.
  const comma = /^([^,\s]+),\s*(\S.*)$/.exec(raw);
  if (known.person && comma) raw = `${comma[2]} ${comma[1]}`;
  const words = raw
    .split(/[\s,]+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((w) => w.length >= 2 && !NAME_NOISE.test(w));
  return words;
}

function buildPatterns(known: KnownName, words: string[], ordinary: boolean): NamePatterns {
  const esc = words.map(escapeRe);
  const surname = words[words.length - 1]!;
  if (words.length === 1) {
    return { full: [new RegExp(`${WORD_START}${esc[0]}${NAME_END}`, 'giu')], alone: [] };
  }

  const gap = '[\\s,.]+(?:\\p{L}+\\.?[\\s,.]+)?';
  const first = esc[0]!;
  const last = esc[esc.length - 1]!;
  const full = [
    new RegExp(`${WORD_START}${esc.join(gap)}${POSSESSIVE}${WORD_END}`, 'giu'),
    new RegExp(`${WORD_START}${last}[\\s,]+${first}(?:[\\s,.]+\\p{L}\\.?)?${WORD_END}`, 'giu'),
  ];
  // "John and Jane Smith": each of them with the surname.
  if (known.person && words.length > 2) {
    for (const given of esc.slice(0, -1)) {
      full.push(new RegExp(`${WORD_START}${given}${gap}${last}${POSSESSIVE}${WORD_END}`, 'giu'));
    }
  }

  const alone: RegExp[] = [];
  if (known.person && surname.length >= 4) {
    // As a name is written: as it is on the record ("McDonald", "O'Brien"),
    // capitalised, or all capitals. Never lower case, which is a word.
    const title = surname[0]!.toUpperCase() + surname.slice(1).toLowerCase();
    const forms = [...new Set([surname, title, surname.toUpperCase()])]
      .filter((f) => f !== f.toLowerCase())
      .map(escapeRe)
      .join('|');
    if (forms) {
      const written = `(?:${forms})`;
      alone.push(
        ordinary
          ? // "Mr. Long" and "Long's", never "Long-term capital gains".
            new RegExp(
              `(?:(?<=\\b(?:Mr|Mrs|Ms|Dr|Miss)\\.?\\s)${written}${POSSESSIVE}|${WORD_START}${written}['’]s)${NAME_END}`,
              'gu',
            )
          : new RegExp(`${WORD_START}${written}${POSSESSIVE}${NAME_END}`, 'gu'),
      );
    }
  }
  return { full, alone };
}

/** Prepare once and reuse. Cheap for a firm's whole client list: a name's
 *  patterns are only built when its surname appears in a text. */
export function compileNames(names: KnownName[]): CompiledName[] {
  return names.flatMap((n) => compileName(n) ?? []);
}

function isCompiled(names: KnownName[] | CompiledName[]): names is CompiledName[] {
  return names.length > 0 && 'needle' in names[0]!;
}

export function detectPii(texts: string[], options: DetectOptions = {}): PiiHit[] {
  const hits: PiiHit[] = [];
  let seq = 0;
  const given = options.names ?? [];
  const names = isCompiled(given) ? given : compileNames(given as KnownName[]);

  for (let messageIndex = 0; messageIndex < texts.length; messageIndex++) {
    const text = texts[messageIndex]!;
    // Spans already claimed by a higher-precision pattern; lower-precision
    // patterns skip anything overlapping them.
    const claimed: Array<[number, number]> = [];
    const overlaps = (s: number, e: number) => claimed.some(([cs, ce]) => s < ce && e > cs);

    const push = (kind: PiiKind, m: RegExpExecArray) => {
      const start = m.index!;
      const end = start + m[0].length;
      if (end === start || overlaps(start, end)) return;
      claimed.push([start, end]);
      hits.push({
        id: `pii-${messageIndex}-${seq++}`,
        kind,
        match: m[0],
        context: contextAround(text, start, end),
        location: { message_index: messageIndex, start, end },
      });
    };
    const each = (re: RegExp, kind: PiiKind, label?: RegExp) => {
      for (const m of text.matchAll(re)) {
        const start = m.index!;
        if (label && !labelNear(text, start, start + m[0].length, label)) continue;
        push(kind, m as RegExpExecArray);
      }
    };

    each(SSN_DASHED, 'ssn');
    // Nothing else in tax text is written NN-NNNNNNN, so no label is needed.
    each(EIN_DASHED, 'ein');
    each(BARE_9, 'ssn', SSN_LABEL);
    each(BARE_9, 'ein', EIN_LABEL);
    each(SSN_SPACED, 'ssn', SSN_LABEL);
    each(ACCOUNT_RUN, 'account', ACCOUNT_LABEL);

    if (options.extended) {
      each(EMAIL, 'email');
      each(PHONE, 'phone');
      each(PHONE_SPACED, 'phone', PHONE_LABEL);
      // A birth date is a date that directly follows its label; any other date
      // nearby (a filing date, a tax year end) is left alone.
      for (const m of text.matchAll(DATE)) {
        const before = text.slice(Math.max(0, m.index! - 30), m.index!);
        const label = [...before.matchAll(DOB_LABEL)].pop();
        if (!label) continue;
        const between = before.slice(label.index! + label[0].length);
        if (!/\d/.test(between)) push('dob', m as RegExpExecArray);
      }
      each(STREET, 'address');
      each(PO_BOX, 'address');
      each(CITY_LINE, 'address');
    }

    if (names.length > 0) {
      const lower = text.toLowerCase();
      const present = names.filter((n) => lower.includes(n.needle));
      // Every full name before any surname alone: "Jane Smith" must be taken
      // whole before the client's "Smith" pattern claims half of it.
      for (const n of present) for (const re of n.patterns().full) each(re, 'name');
      for (const n of present) for (const re of n.patterns().alone) each(re, 'name');
    }
  }
  return hits;
}
