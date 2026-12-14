// Money is always an integer number of cents. This module is the only place
// that may turn text into money (scripts/check-rules.mjs bans parseFloat,
// Number() and unary + everywhere else).

/** An integer amount in euro cents. Negative for credit notes. */
export type Cents = number & { readonly __brand: "Cents" };

// TODO: parse amounts from the import ("1,340.00", "1.340,00", "€85") into
// Cents. Per PRODUCT_RULES rule 1, an ambiguous amount must return an error
// with a reason, never a guess.

export type MoneyParseFailure = "empty_amount" | "ambiguous_amount" | "invalid_amount";

export type MoneyParse = { ok: true; cents: Cents } | { ok: false; reason: MoneyParseFailure };

/**
 * Turn amount text into cents. Accepts "1495", "1495.5", "1,495.00", "€1,495.00",
 * "-120.00". Refuses to guess: "1.340,00", "1.340" and "1,34" could mean two
 * different amounts, so they are `ambiguous_amount`. Anything that is not a
 * number, or has more than two decimals, is `invalid_amount`.
 */
export function parseCents(text: string): MoneyParse {
  let s = text.replace(/\s+/g, "");
  if (s === "") return { ok: false, reason: "empty_amount" };
  s = s.replace(/€/g, "");
  let negative = false;
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }
  if (s === "") return { ok: false, reason: "invalid_amount" };

  let whole: string;
  let frac = "";
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d+)(?:\.(\d{1,2}))?$/))) {
    whole = m[1];
    frac = m[2] ?? "";
  } else if ((m = s.match(/^(\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/))) {
    whole = m[1].replace(/,/g, "");
    frac = m[2] ?? "";
  } else if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s) || /^\d+,\d{1,2}$/.test(s)) {
    // European style or a lone group of three digits: two readings, so no guess.
    return { ok: false, reason: "ambiguous_amount" };
  } else if (/^\d[\d.,]*$/.test(s) && /[.,]/.test(s)) {
    // Mixed or over-long decimals ("12.3456", "1,34,5"): not a clean amount.
    return { ok: false, reason: /^\d+\.\d{3,}$/.test(s) ? "invalid_amount" : "ambiguous_amount" };
  } else {
    return { ok: false, reason: "invalid_amount" };
  }

  const cents = Number.parseInt(whole, 10) * 100 + Number.parseInt(frac.padEnd(2, "0") || "0", 10);
  if (!Number.isSafeInteger(cents)) return { ok: false, reason: "invalid_amount" };
  return { ok: true, cents: (negative ? -cents : cents) as Cents };
}

/** Read a bigint column (pg returns int8 as text) as cents; anything that is not a safe integer is a bug, so it throws. */
export function centsFromDb(text: string): Cents {
  if (!/^-?\d+$/.test(text)) throw new Error(`not an integer amount: ${text}`);
  const n = Number.parseInt(text, 10);
  if (!Number.isSafeInteger(n)) throw new Error(`amount out of range: ${text}`);
  return n as Cents;
}

/** Display form of an amount: "€1,234.50" (negative: "-€10.00"). */
export function formatCents(cents: number): string {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (abs % 100).toString().padStart(2, "0");
  return `${cents < 0 ? "-" : ""}€${whole}.${frac}`;
}
