// Shared helpers for scenarios. Scenarios run against DATABASE_URL_TEST only;
// it never falls back to DATABASE_URL, so a scenario can't wipe the dev database.
// Importing this file also points DATABASE_URL (used by src/lib/db) at the test
// database, so app code called from a scenario uses it too.

import pg from "pg";

import { migrate } from "../../migrate-lib.mjs";

try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: rely on the environment.
}

const url = process.env.DATABASE_URL_TEST;
if (!url) {
  throw new Error(
    "DATABASE_URL_TEST is not set. Run `createdb arrears_desk_test` and set DATABASE_URL_TEST in .env.local " +
      "(see .env.example); scenarios apply the migrations themselves.",
  );
}
process.env.DATABASE_URL = url;

export const testPool = new pg.Pool({ connectionString: url, max: 4 });

let migrated: Promise<void> | null = null;

/** Brings the test database up to date once per process: a fresh database gets every migration, an old one only the new files. */
function migrateTestDb(): Promise<void> {
  migrated ??= migrate(url!, (line) => console.log(`scenarios: test database: ${line}`)).then(() => undefined);
  return migrated;
}

/** Applies any pending migrations to the test database, then empties every business table in one TRUNCATE (append-only triggers don't fire on TRUNCATE). */
export async function resetDb(): Promise<void> {
  await migrateTestDb();
  const { rows } = await testPool.query<{ tablename: string }>(
    `select tablename from pg_tables
      where schemaname = current_schema()
        and tablename not in ('app_clock', 'schema_migrations')`,
  );
  if (rows.length === 0) throw new Error("No tables found in DATABASE_URL_TEST even after migrating; is migrations/ empty?");
  const names = rows.map((r) => `"${r.tablename.replace(/"/g, '""')}"`).join(", ");
  // Table names come from pg_tables, not from user input.
  await testPool.query(`truncate ${names} restart identity cascade`);
}

/** Asserts that `promise` rejects with a Postgres error whose `constraint` is `name`. */
export async function expectConstraint(promise: Promise<unknown>, name: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const actual = (error as { constraint?: string }).constraint;
    if (actual === name) return;
    throw new Error(`expected constraint "${name}" to fail, got ${actual ? `"${actual}"` : String(error)}`);
  }
  throw new Error(`expected constraint "${name}" to fail, but the statement succeeded`);
}

/** Asserts that `promise` rejects with message containing `text`. */
export async function expectError(promise: Promise<unknown>, text: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes(text)) return;
    throw new Error(`expected an error containing "${text}", got: ${message}`);
  }
  throw new Error(`expected an error containing "${text}", but the statement succeeded`);
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`check failed: ${message}`);
}
