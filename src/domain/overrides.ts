// Staff edits and the file (pure). When staff change a field we remember what
// the file said at that moment; a later file only wins if it says something
// different from that.
import { cleanText, normalizeEmail, normalizePhone } from "@/domain/normalize";
import type { Address, FieldWrite } from "@/domain/reconcile";

export type ContactField = "email" | "phone" | "address";
export type ContactValue = string | Address;

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Has the file changed this field since staff edited it? Then the file wins and the edit ends. */
export function shouldFileOverride(prevFileValue: unknown, newFileValue: unknown): boolean {
  return stable(prevFileValue ?? null) !== stable(newFileValue ?? null);
}

/**
 * The file value to record with a staff edit. A live edit keeps the file value
 * it already has (the file has not spoken since); the first edit records what
 * the field holds now, which came from the file (null when the file never gave one).
 */
export function applyStaffEdit(current: { fileValue: unknown } | null, fileValue: unknown): { fileValue: unknown } {
  return { fileValue: current ? (current.fileValue ?? null) : (fileValue ?? null) };
}

/** The comparison key of an Owner's contact field, in the same form the import uses for the file's value. */
export function contactKey(
  field: ContactField,
  o: {
    email: string | null; emailRaw: string | null; emailStatus: string;
    phone: string | null; phoneRaw: string | null; phoneStatus: string;
    address: Address | null;
  },
): string | null {
  if (field === "address") {
    if (!o.address) return null;
    const parts = [o.address.line1, o.address.line2, o.address.town, o.address.county, o.address.postcode].map((p) => cleanText(p).toLowerCase());
    return parts.every((p) => p === "") ? null : parts.join(" | ");
  }
  const [value, raw, status] = field === "email" ? [o.email, o.emailRaw, o.emailStatus] : [o.phone, o.phoneRaw, o.phoneStatus];
  if (status === "valid") return value;
  if (status === "invalid" && raw !== null) return `!${raw.replace(/\s+/g, "").toLowerCase()}`;
  return null;
}

export type ContactInput = { ok: true; write: FieldWrite } | { ok: false; code: string; message: string };

/**
 * Check what staff typed. A bad email is refused; a phone number that looks
 * wrong is kept but marked invalid (a hint only). Blank clears the field.
 */
export function parseContactInput(field: ContactField, value: ContactValue): ContactInput {
  if (field === "address") {
    if (typeof value === "string") return { ok: false, code: "invalid_address", message: "An address needs its separate lines." };
    const a: Address = {
      line1: cleanText(value.line1), line2: cleanText(value.line2), town: cleanText(value.town),
      county: cleanText(value.county), postcode: cleanText(value.postcode),
    };
    const blank = Object.values(a).every((p) => p === "");
    return blank
      ? { ok: true, write: { status: "missing", value: null, raw: null, address: null } }
      : { ok: true, write: { status: "valid", value: null, raw: null, address: a } };
  }
  if (typeof value !== "string") return { ok: false, code: `invalid_${field}`, message: `Enter the ${field} as text.` };
  const c = field === "email" ? normalizeEmail(value) : normalizePhone(value);
  if (c.status === "empty") return { ok: true, write: { status: "missing", value: null, raw: null, address: null } };
  if (c.status === "invalid") {
    return field === "email"
      ? { ok: false, code: "invalid_email", message: `"${value.trim()}" is not a valid email address.` }
      : { ok: true, write: { status: "invalid", value: null, raw: value.trim(), address: null } };
  }
  return { ok: true, write: { status: "valid", value: c.value, raw: c.raw, address: null } };
}
