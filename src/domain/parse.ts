// Turning raw file text into values: CSV cells, amounts and dates. Nothing is
// guessed (PRODUCT_RULES rule 1): an ambiguous amount or date comes back as a
// skip reason, never as a value.
import { parseCents, type Cents, type MoneyParseFailure } from "./money";

export type ParsedCsv = { header: string[]; rows: string[][] };

/** Parse CSV text (RFC 4180 quoting, CRLF or LF, optional BOM). Row lengths are kept as found. */
export function parseCsv(content: string): ParsedCsv {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let sawAny = false;

  const endRow = () => {
    row.push(cell);
    cell = "";
    // A completely blank line is not a record.
    if (!(row.length === 1 && row[0] === "")) records.push(row);
    row = [];
    sawAny = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    sawAny = true;
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else cell += ch;
  }
  if (sawAny || cell !== "" || row.length > 0) endRow();

  const [header = [], ...rows] = records;
  return { header, rows };
}

export type AmountParse =
  | { ok: true; cents: Cents }
  | { ok: false; reason: MoneyParseFailure };

export function parseAmount(text: string): AmountParse {
  return parseCents(text);
}

// ---------------------------------------------------------------- dates

/** A calendar date as YYYY-MM-DD. */
export type IsoDate = string & { readonly __brand: "IsoDate" };

export type DateFormat = "DD/MM" | "MM/DD";

export type DateFormatInference = {
  /** One format when the file proves it; empty when staff must choose. */
  candidates: DateFormat[];
  evidence: {
    firstOver12: number;
    secondOver12: number;
    firstExample: string | null;
    secondExample: string | null;
  };
};

const SLASH_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/** Look at NN/NN/YYYY values: a first part above 12 can only be a day, a second part above 12 only a day too. */
export function inferDateFormat(cells: string[]): DateFormatInference {
  let firstOver12 = 0;
  let secondOver12 = 0;
  let firstExample: string | null = null;
  let secondExample: string | null = null;
  for (const raw of cells) {
    const m = raw.trim().match(SLASH_DATE);
    if (!m) continue;
    if (Number.parseInt(m[1], 10) > 12) {
      firstOver12++;
      firstExample ??= raw.trim();
    }
    if (Number.parseInt(m[2], 10) > 12) {
      secondOver12++;
      secondExample ??= raw.trim();
    }
  }
  let candidates: DateFormat[] = [];
  if (firstOver12 > 0 && secondOver12 === 0) candidates = ["DD/MM"];
  else if (secondOver12 > 0 && firstOver12 === 0) candidates = ["MM/DD"];
  return { candidates, evidence: { firstOver12, secondOver12, firstExample, secondExample } };
}

export type DateFailure = "empty_date" | "invalid_date" | "ambiguous_date" | "unparseable_date";

export type DateParse = { ok: true; date: IsoDate } | { ok: false; reason: DateFailure };

const MONTHS = [
  "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function build(year: number, month: number, day: number): DateParse {
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return { ok: false, reason: "invalid_date" };
  }
  const pad = (n: number, w: number) => String(n).padStart(w, "0");
  return { ok: true, date: `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` as IsoDate };
}

/**
 * `NN/NN/YYYY` is read with the format staff confirmed; with no confirmed
 * format it is `ambiguous_date`. `2026-10-01` and `1 Oct 2026` are unambiguous.
 * A date that does not exist (31/09/2026) is `invalid_date`.
 */
export function parseDate(text: string, format: DateFormat | null): DateParse {
  const s = text.trim().replace(/\s+/g, " ");
  if (s === "") return { ok: false, reason: "empty_date" };

  let m = s.match(SLASH_DATE);
  if (m) {
    if (format === null) return { ok: false, reason: "ambiguous_date" };
    const a = Number.parseInt(m[1], 10);
    const b = Number.parseInt(m[2], 10);
    const year = Number.parseInt(m[3], 10);
    return format === "DD/MM" ? build(year, b, a) : build(year, a, b);
  }
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return build(Number.parseInt(m[1], 10), Number.parseInt(m[2], 10), Number.parseInt(m[3], 10));
  m = s.match(/^(\d{1,2}) ([A-Za-z]{3,9}),? (\d{4})$/);
  if (m) {
    const month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    if (month > 0) return build(Number.parseInt(m[3], 10), month, Number.parseInt(m[1], 10));
  }
  return { ok: false, reason: "unparseable_date" };
}

/** CSV text for rows of cells: cells with a comma, quote or line break are quoted. Lines end with CRLF. */
export function toCsv(rows: string[][]): string {
  const cell = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  return rows.map((r) => r.map(cell).join(",") + "\r\n").join("");
}
