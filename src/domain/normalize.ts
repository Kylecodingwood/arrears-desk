// Cleaning text from the file into comparison keys and tidy display values.
// Keys are only for matching; the raw value is always kept by the caller.

/** Trim and collapse runs of whitespace. */
export function cleanText(s: string): string {
  return s.trim().replace(/\s+/g, " ");
}

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "");
}

function foldKey(s: string): string {
  return stripAccents(cleanText(s)).toLowerCase();
}

export function clientKey(s: string): string {
  return foldKey(s);
}

/** Ignores case, accents and all spacing: `Harbourview` and `Harbour View` match. */
export function developmentKey(s: string): string {
  return foldKey(s).replace(/\s+/g, "");
}

export function unitRef(s: string): string {
  return cleanText(s).toUpperCase();
}

export function demandRef(s: string): string {
  return cleanText(s).toUpperCase();
}

/** Same person, different spelling: case, accents, apostrophes, hyphens and spacing are ignored. */
export function personNameKey(s: string): string {
  return foldKey(s)
    .replace(/['’`.]/g, "")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Display name: an ALL CAPS or all lower case name becomes Title Case
 * (`FERGAL QUINN` -> `Fergal Quinn`, `O'BRIEN` -> `O'Brien`); a name that
 * already has mixed case is left alone.
 */
export function cleanPersonName(s: string): string {
  const t = cleanText(s);
  if (t === t.toLowerCase() || t === t.toUpperCase()) {
    return t
      .toLowerCase()
      .replace(/(^|[\s'’-])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
  }
  return t;
}

export type Contact = {
  /** Cleaned value, or null when there is nothing usable. */
  value: string | null;
  status: "ok" | "empty" | "invalid";
  /** The value exactly as it appeared in the file. */
  raw: string;
};

const EMAIL = /^[^\s@.]+(?:\.[^\s@.]+)*@[^\s@.]+(?:\.[^\s@.]+)+$/;

export function normalizeEmail(raw: string): Contact {
  const cleaned = raw.replace(/\s+/g, "").toLowerCase();
  if (cleaned === "") return { value: null, status: "empty", raw };
  if (!EMAIL.test(cleaned)) return { value: null, status: "invalid", raw };
  return { value: cleaned, status: "ok", raw };
}

/** Whitespace removed for comparison; 9 to 15 digits (optional leading +) counts as a phone number. */
export function normalizePhone(raw: string): Contact {
  const cleaned = raw.replace(/[\s\-()]/g, "");
  if (cleaned === "") return { value: null, status: "empty", raw };
  if (!/^\+?\d{9,15}$/.test(cleaned)) return { value: null, status: "invalid", raw };
  return { value: cleaned, status: "ok", raw };
}
