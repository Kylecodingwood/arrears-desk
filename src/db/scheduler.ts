import { pool } from "@/lib/db";

// One number for the whole app; any process that holds it is the one running the tick.
const TICK_LOCK_KEY = 7_340_017;

export type TickLock = { release: () => Promise<void> };

/**
 * Takes the tick lock if nobody else has it, on a connection of its own. The lock belongs to that connection, so
 * if the process dies the database frees it and the next tick, anywhere, can take over.
 */
export async function tryTakeTickLock(): Promise<TickLock | null> {
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ got: boolean }>("select pg_try_advisory_lock($1) as got", [TICK_LOCK_KEY]);
    if (!rows[0].got) {
      client.release();
      return null;
    }
  } catch (error) {
    client.release(true);
    throw error;
  }
  return {
    release: async () => {
      try {
        await client.query("select pg_advisory_unlock($1)", [TICK_LOCK_KEY]);
        client.release();
      } catch {
        client.release(true);
      }
    },
  };
}
