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
  /** Text kept beside the mask: the state of a masked address. */
  keep?: string;
}

export interface KnownName {
  name: string;
  /** A person's name: the surname alone is masked too. */
  person?: boolean;
}

interface NamePatterns {
  /** The full name, written as a name. */
  full: RegExp[];
  /** The full name in any letter case, its words adjacent. */
  loose: RegExp[];
  /** The surname where the context says name: after a title, or possessive. */
  marked: RegExp[];
  /** The surname (or a one-word business name) alone, written as a name. */
  alone: RegExp[];
  /** As `alone`, for a question checked against the whole firm's names. */
  firmAlone: RegExp[];
  /** The given name: finding it in the text is evidence for `alone`. */
  given: RegExp | null;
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
  /**
   * Whose names these are. 'client' (default): the names on the record the
   * text belongs to. 'firm': every client's names against a typed question,
   * where a surname alone is masked only with evidence that it is a name.
   */
  nameScope?: 'client' | 'firm';
}

const SSN_DASHED = /\b\d{3}-\d{2}-\d{4}\b/g;
// "123 45 6789" and "123.45.6789", as tax software often prints them. Always
// wants its label: three spaced groups are also a row of figures.
// The same separator twice, and not the start of a decimal: "589.00 9500.00"
// is two amounts.
const SSN_SPACED = /(?<![\d.,])\b\d{3}([ .])\d{2}\1\d{4}\b(?![.,]\d)/g;
const EIN_DASHED = /\b\d{2}-\d{7}\b/g;
const BARE_9 = /\b\d{9}\b/g;
const ACCOUNT_RUN = /\b\d{8,17}\b/g;

// Not a bare "TIN": "TIN matching" is a tax topic, and a ruling number beside
// it is not a taxpayer's number.
const SSN_LABEL = /\b(ssn|social security|itin|taxpayer identification|taxpayer id)\b/i;
// For the spaced form the label must say number: "Social security tax withheld"
// labels a row of W-2 amounts.
const SSN_NUMBER_LABEL =
  /\b(ssn|ss#|social\s+security\s+(?:number|no\b|#)|itin|taxpayer\s+id(?:entification)?(?:\s+number|\s+no\b)?)/i;
const EIN_LABEL = /\b(ein|employer identification|fein|tax id)\b/i;
const ACCOUNT_LABEL = /\b(account|acct|routing|iban)\b/i;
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
// "15 State CT" is box 15 of a Connecticut W-2.
const SUFFIX = SUFFIXES.flatMap((s) => [s, s.toUpperCase()])
  .map((s) => (s.toLowerCase() === 'ct' ? `(?<!State\\s+)(?<!STATE\\s+)${s}` : s))
  .join('|');
// A word of a street name: starts with a letter, or is an ordinal ("5TH").
// Never a bare number, which is a figure in the next column.
// A bare number only directly before the suffix ("W 42 ST"), never as a
// figure in the next column.
const STREET_WORD = `(?:[A-Z][A-Za-z.'-]*|\\d+(?:[Ss][Tt]|[Nn][Dd]|[Rr][Dd]|[Tt][Hh])|\\d{1,3}(?=\\s+(?:${SUFFIX})\\b))`;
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
  // The house number is a whole number of its own, not the tail of an
  // identifier or an amount ("123-45-6789 123 MAIN ST", "4100.00 123 OAK ST").
  // A hyphenated house number is one number ("86-10 Roosevelt Ave"). The
  // fewest words that reach a suffix, so "123 MAIN ST HARTFORD CT 06103" ends
  // its street at ST and takes the city line whole.
  `(?<!\\d)(?<!\\d[.,-])\\b\\d{1,6}(?:-\\d{1,6})?\\s+(?:${STREET_WORD}\\s+){1,4}?${NOT_A_COURT}(?:${SUFFIX})\\b\\.?${UNIT}${AFTER_STREET}`,
  'g',
);
const PO_BOX = new RegExp(`\\bP\\.?\\s?O\\.?\\s+(?:Box|BOX)\\s+\\d+${AFTER_STREET}`, 'g');
// Standing alone it needs the comma and a real state: "Code DD 12500" and
// "INCOME IS 85000" are a box code and a total.
const CITY_LINE = new RegExp(`\\b${CITY},\\s*(?:${STATES})\\s+${ZIP}\\b`, 'g');

const ADDRESS_STATE = new RegExp(`\\b(${STATES})\\s+${ZIP}$`);
// A birth date is a date that directly follows its label; any other date
// nearby (a filing date, a tax year end) is left alone.
const BIRTH_DATE = new RegExp(
  `(?<=\\b(?:dob|d\\.o\\.b\\.?|date of birth|birth ?date|born)\\b[^\\d\\n]{0,20}(?:\\n[^\\d\\n]{0,20})?)${DATE.source}`,
  'gi',
);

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

// Words in a name that say nothing about who it is.
const NAME_NOISE =
  /^(llc|inc|incorporated|corp|corporation|co|company|lp|llp|ltd|pllc|pc|the|and|of|mr|mrs|ms|dr|miss)$/i;
// After a person's name: generation and credentials. "John Smith MD" is John Smith.
const PERSON_NOISE = /^(jr|sr|ii|iii|iv|md|cpa|dds|dmd|esq|phd|jd|rn|dvm|ea)$/i;

// Names that are also words a tax document or a tax question is full of.
// Masking them wherever they stand would wreck the text ("Long-term capital
// gains" for a client named Long, "Roth IRA" for one named Roth), so they are
// only masked where the context says name: after a title, or as a possessive.
// The list cannot be complete. It only has to cover a client's OWN documents:
// a typed question never has a lone surname masked without evidence (below).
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
    'property properties management consulting associates enterprises solutions ventures ' +
    'roth child children head able simple hope pell keogh will wills mark foundation schedule ' +
    'state states federal saving savings exempt dependent single married farm farms home office ' +
    'city county worker workers employee employer payer payee owner member agent trustee donor ' +
    'buyer seller lender holder farmer labor medical health dental energy vehicle mineral timber ' +
    'royalty dividend dividends pension annuity security securities equity option options ' +
    'future futures swap note notes lease loan loans mortgage refund penalty return returns ' +
    'report summary statement amount amounts balance payment payments deposit deposits transfer ' +
    'exchange sale purchase other others subtotal medicare section part parts class unit units'
  ).split(' '),
);

const WORD_START = '(?<![\\p{L}\\p{N}])';
const WORD_END = '(?![\\p{L}\\p{N}])';
// A name on its own is not the start of a compound ("Long-term").
const NAME_END = '(?![\\p{L}\\p{N}]|-\\p{L})';
const POSSESSIVE = "(?:['’]s)?";
const TITLE = '(?<=\\b(?:Mr|Mrs|Ms|Dr|Miss|MR|MRS|MS|DR|MISS)\\.?\\s)';
// "United States v. Davis", "Welch v. Helvering": a case, not the client.
// Lower case with its full stop only: "TINA V. SMITH" is a middle initial.
const NOT_A_CASE = '(?<!\\bvs?\\.\\s)';
const NOT_A_CASE_AFTER = '(?!\\s+vs?\\.\\s)';
// Between the words of a name: a middle name or initial, or "and" / "&".
// Also the small words a record's name is stripped of ("Estate of John Smith",
// "Friends of the Library"): up to two words in all.
const GAP =
  "[\\s,.&]+(?:(?:and|And|AND|of|Of|OF|the|The|THE|\\p{Lu}[\\p{L}'’-]*\\.?)[\\s,.&]+){0,2}";

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A word as a name is written: a capital first, the rest in either case, so
 *  "McDonald", "Mcdonald" and "MCDONALD" are one name whatever the record's
 *  casing. Never all lower case, which is a word. Either apostrophe. */
function written(word: string): string {
  return [...word]
    .map((ch, i) => {
      if (ch === "'" || ch === '’') return "['’]";
      const upper = ch.toUpperCase();
      const lower = ch.toLowerCase();
      if (upper === lower) return escapeRe(ch);
      // A particle recorded in lower case ("de", "van") may stay so.
      if (i === 0) return ch === lower ? `[${escapeRe(upper)}${escapeRe(lower)}]` : escapeRe(upper);
      return `[${escapeRe(upper)}${escapeRe(lower)}]`;
    })
    .join('');
}

function wordsOf(text: string, person: boolean): string[] {
  return text
    .split(/[\s,]+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((w) => w.length >= 2 && !NAME_NOISE.test(w) && !(person && PERSON_NOISE.test(w)));
}

/**
 * The people or the business a record names, each as its words. A person's
 * record may hold two people ("John and Jane Smith", "John Smith & Jane Doe")
 * and may be written surname first ("Smith, John Q"); a business name is one
 * name however many surnames it carries ("Smith & Jones LLP").
 */
function namesOn(known: KnownName): { people: string[][]; record: string[] } {
  if (!known.person) {
    const words = wordsOf(known.name, false);
    return { people: words.length > 0 ? [words] : [], record: words };
  }
  // Each person apart first, then surname-first turned round: "Smith, John &
  // Doe, Jane", "De La Cruz, Maria".
  const parts = known.name.split(/\s+(?:and|&)\s+|\s*&\s*/i).map((part) => {
    const comma = /^([^,]+),\s*(\S.*)$/.exec(part.trim());
    return comma && !PERSON_NOISE.test(comma[2]!.trim()) ? `${comma[2]} ${comma[1]}` : part;
  });
  const raw = parts.join(' ');
  const people = parts.map((part) => wordsOf(part, true)).filter((words) => words.length > 0);
  // "John and Jane Smith": John takes the surname of the last person.
  const last = people[people.length - 1];
  if (last && last.length > 1) {
    const surname = last[last.length - 1]!;
    for (const p of people.slice(0, -1)) if (p.length === 1) p.push(surname);
  }
  return { people, record: wordsOf(raw, true) };
}

function compileOne(words: string[], person: boolean): CompiledName | null {
  const surname = words[words.length - 1]!;
  const ordinary = ORDINARY_WORDS.has(surname.toLowerCase());
  // One word: a business too ordinary or too short to tell from a word, or a
  // person known by so little that only "Mr. Li" or "Li's" says name.
  if (words.length === 1 && !person && (surname.length < 4 || ordinary)) return null;
  if (words.length === 1 && surname.length < 2) return null;
  let built: NamePatterns | undefined;
  return {
    needle: surname.toLowerCase().replace(/’/g, "'"),
    patterns: () => (built ??= buildPatterns(words, person, ordinary)),
  };
}

function buildPatterns(words: string[], person: boolean, ordinary: boolean): NamePatterns {
  const surname = words[words.length - 1]!;
  const last = written(surname);
  const re = (source: string, flags = 'gu') => new RegExp(source, flags);
  const marked = [re(`(?:${TITLE}${last}${POSSESSIVE}|${WORD_START}${last}['’]s)${NAME_END}`)];
  const lone = `${WORD_START}${NOT_A_CASE}${last}${POSSESSIVE}${NAME_END}${NOT_A_CASE_AFTER}`;

  if (words.length === 1) {
    // A person on the record by one word ("J. Smith" keeps only Smith): on
    // their own pages that word is them, like any surname.
    const distinct = surname.length >= 4 && !ordinary;
    if (person) {
      return {
        full: [],
        loose: [],
        marked,
        alone: distinct ? [re(lone)] : [],
        firmAlone: [],
        given: null,
      };
    }
    // A one-word business name: in a question, in any letter case. Short and
    // ordinary ones never get this far.
    const anyCase = `${WORD_START}${escapeRe(surname)}${POSSESSIVE}${NAME_END}`;
    return {
      full: [],
      loose: [],
      marked,
      alone: [re(lone)],
      firmAlone: [re(anyCase, 'giu')],
      given: null,
    };
  }

  const first = written(words[0]!);
  const full = [
    re(`${WORD_START}${words.map(written).join(GAP)}${POSSESSIVE}${WORD_END}`),
    // "SMITH, JOHN Q" and "Smith John", as transcripts and K-1s print it.
    re(`${WORD_START}${last}[\\s,]+${first}(?:[\\s,.]+\\p{Lu}\\.?)?${WORD_END}`),
  ];
  // Each given name with the surname: "John Quincy Smith" is also "John Smith".
  if (person && words.length > 2) {
    for (const given of words.slice(0, -1)) {
      full.push(re(`${WORD_START}${written(given)}${GAP}${last}${POSSESSIVE}${WORD_END}`));
    }
  }
  // In any letter case, as a question is typed. Adjacent words only, and not
  // for a name made of ordinary words ("the court will grant relief").
  const loose = words.every((w) => ORDINARY_WORDS.has(w.toLowerCase()))
    ? []
    : [
        re(`${WORD_START}${words.map(escapeRe).join('[\\s,.]+')}${POSSESSIVE}${WORD_END}`, 'giu'),
        // "smith, john": surname first needs its comma in this form.
        re(`${WORD_START}${escapeRe(surname)},\\s*${escapeRe(words[0]!)}${WORD_END}`, 'giu'),
      ];
  return {
    full,
    loose,
    marked: person ? marked : [],
    alone: person && surname.length >= 4 && !ordinary ? [re(lone)] : [],
    firmAlone: [],
    given: person && words[0]!.length >= 3 ? re(`${WORD_START}${first}${WORD_END}`, 'u') : null,
  };
}

/** Prepare once and reuse. Cheap for a firm's whole client list: a name's
 *  patterns are only built when its surname appears in a text. */
export function compileNames(names: KnownName[]): CompiledName[] {
  const out: CompiledName[] = [];
  for (const known of names) {
    const { people, record } = namesOn(known);
    for (const words of people) {
      const one = compileOne(words, known.person === true);
      if (one) out.push(one);
    }
    // The record as it is written, whole: "John and Jane Smith".
    if (people.length > 1 && record.length > 1) {
      const whole = compileOne(record, false);
      if (whole) out.push(whole);
    }
  }
  return out;
}

function isCompiled(names: KnownName[] | CompiledName[]): names is CompiledName[] {
  return names.length > 0 && 'needle' in names[0]!;
}

export function detectPii(texts: string[], options: DetectOptions = {}): PiiHit[] {
  const hits: PiiHit[] = [];
  let seq = 0;
  const given = options.names ?? [];
  const names = isCompiled(given) ? given : compileNames(given as KnownName[]);
  const firm = options.nameScope === 'firm';

  for (let messageIndex = 0; messageIndex < texts.length; messageIndex++) {
    const text = texts[messageIndex]!;
    // Spans already claimed by a higher-precision pattern; lower-precision
    // patterns skip anything overlapping them.
    const claimed: Array<[number, number]> = [];
    const overlaps = (s: number, e: number) => claimed.some(([cs, ce]) => s < ce && e > cs);

    const claim = (kind: PiiKind, start: number, end: number, match: string) => {
      if (end === start || overlaps(start, end)) return;
      claimed.push([start, end]);
      // A state is not what makes an address personal, and the fact schema
      // needs it (stateFootprint), so it is kept beside the mask.
      const state = kind === 'address' ? ADDRESS_STATE.exec(match)?.[1] : undefined;
      hits.push({
        id: `pii-${messageIndex}-${seq++}`,
        kind,
        match,
        context: contextAround(text, start, end),
        location: { message_index: messageIndex, start, end },
        ...(state ? { keep: state } : {}),
      });
    };
    const each = (re: RegExp, kind: PiiKind, label?: RegExp) => {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        const start = m.index;
        const end = start + m[0].length;
        // By code point: on a /u pattern an index inside a surrogate pair
        // snaps back and finds the same match for ever.
        const next = start + ((text.codePointAt(start) ?? 0) > 0xffff ? 2 : 1);
        if (end === start) {
          re.lastIndex = next;
          continue;
        }
        if (label && !labelNear(text, start, end, label)) continue;
        if (overlaps(start, end)) {
          // Not dropped whole: what it should have found may start later
          // ("…6789 123 MAIN ST" behind a claimed SSN).
          re.lastIndex = next;
          continue;
        }
        claim(kind, start, end, m[0]);
      }
    };

    each(SSN_DASHED, 'ssn');
    // Nothing else in tax text is written NN-NNNNNNN, so no label is needed.
    each(EIN_DASHED, 'ein');
    each(BARE_9, 'ssn', SSN_LABEL);
    each(BARE_9, 'ein', EIN_LABEL);
    each(SSN_SPACED, 'ssn', SSN_NUMBER_LABEL);
    each(ACCOUNT_RUN, 'account', ACCOUNT_LABEL);

    if (options.extended) {
      each(EMAIL, 'email');
      each(PHONE, 'phone');
      each(PHONE_SPACED, 'phone', PHONE_LABEL);
      each(BIRTH_DATE, 'dob');
      each(STREET, 'address');
      each(PO_BOX, 'address');
      each(CITY_LINE, 'address');
    }

    if (names.length > 0) {
      const lower = text.toLowerCase().replace(/’/g, "'");
      const present = names.filter((n) => lower.includes(n.needle)).map((n) => n.patterns());
      // Every full name before any surname alone: "Jane Smith" must be taken
      // whole before the client's "Smith" pattern claims half of it. Longest
      // first among the full names themselves: "John and Jane Smith" before
      // "Jane Smith".
      const whole: RegExpExecArray[] = [];
      for (const p of present) {
        for (const re of [...p.full, ...p.loose]) {
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(text))) whole.push(m);
        }
      }
      whole.sort((a, b) => b[0].length - a[0].length || a.index - b.index);
      for (const m of whole) claim('name', m.index, m.index + m[0].length, m[0]);
      for (const p of present) for (const re of p.marked) each(re, 'name');
      for (const p of present) {
        // A client's own pages: the surname alone is that client. A question
        // checked against every client of the firm: only with evidence, since
        // somebody's surname is always also a term or a case ("Roth
        // conversion", "the Davis factors").
        const evidence = !firm || (p.given !== null && p.given.test(text));
        for (const re of evidence ? p.alone : p.firmAlone) each(re, 'name');
      }
    }
  }
  return hits;
}
