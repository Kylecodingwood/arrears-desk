// What a service returns. Expected refusals (not allowed, conflict, invalid
// input) are `ok: false` with a stable English `code` and a `message` for staff;
// they are not thrown.
export type Failure = { ok: false; code: string; message: string; detail?: unknown };
export type Result<T> = { ok: true; value: T } | Failure;

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail(code: string, message: string, detail?: unknown): Failure {
  return detail === undefined ? { ok: false, code, message } : { ok: false, code, message, detail };
}
