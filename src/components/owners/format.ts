import { irishParts } from "@/lib/irish-time";

const two = (n: number) => String(n).padStart(2, "0");

/** "27/11/2026 14:05" in Irish time. */
export function formatDateTime(d: Date): string {
  const p = irishParts(d);
  return `${two(p.day)}/${two(p.month)}/${p.year} ${two(p.hour)}:${two(p.minute)}`;
}

/** "2026-11-27" -> "27/11/2026". */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}
