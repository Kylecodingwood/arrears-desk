import { pool } from "@/lib/db";

/** The Postgres server version string. Throws if the database is unreachable. */
export async function selectDatabaseVersion(): Promise<string> {
  const { rows } = await pool.query<{ version: string }>("select version()");
  return rows[0].version;
}
