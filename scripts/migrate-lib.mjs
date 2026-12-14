// The migration runner shared by `npm run db:migrate` (scripts/migrate.mjs,
// DATABASE_URL) and the scenarios' resetDb (DATABASE_URL_TEST). Applies
// migrations/*.sql in filename order. Each file runs in its own transaction
// and is recorded in schema_migrations, so running it again is safe: applied
// files are skipped. An applied file whose contents changed is an error: add a
// new migration instead of editing an old one.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import pg from "pg";

const MIGRATIONS_DIR = path.join(process.cwd(), "migrations");
// Arbitrary constant so two migrate runs can't interleave.
const LOCK_ID = 7_348_201;

/**
 * Applies every migration not yet recorded in `connectionString`'s schema_migrations.
 * `log` receives one line per applied file. Returns how many ran and how many exist.
 */
export async function migrate(connectionString, log = () => {}) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [LOCK_ID]);
    try {
      await client.query(`
        create table if not exists schema_migrations (
          filename text primary key,
          checksum text not null,
          applied_at timestamptz not null default now()
        )`);

      const { rows } = await client.query("select filename, checksum from schema_migrations");
      const applied = new Map(rows.map((r) => [r.filename, r.checksum]));

      const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
      let ran = 0;

      for (const file of files) {
        const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
        const checksum = createHash("sha256").update(sql).digest("hex");

        if (applied.has(file)) {
          if (applied.get(file) !== checksum) {
            throw new Error(
              `${file} was already applied but its contents have changed. ` +
                "Never edit an applied migration; add a new one (e.g. the next number) instead.",
            );
          }
          continue;
        }

        await client.query("begin");
        try {
          await client.query(sql);
          await client.query("insert into schema_migrations (filename, checksum) values ($1, $2)", [file, checksum]);
          await client.query("commit");
        } catch (error) {
          await client.query("rollback");
          throw new Error(`${file} failed and was rolled back: ${error.message}`);
        }
        log(`applied ${file}`);
        ran += 1;
      }
      return { ran, total: files.length };
    } finally {
      await client.query("select pg_advisory_unlock($1)", [LOCK_ID]).catch(() => {});
    }
  } finally {
    await client.end();
  }
}
