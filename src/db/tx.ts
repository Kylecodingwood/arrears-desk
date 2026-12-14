import type { PoolClient } from "pg";

import { pool } from "@/lib/db";

/** A connection inside an open transaction. Every db function in a write path takes the same `tx`. */
export type Tx = PoolClient;

/** Thrown when a state update finds the row no longer in the expected state (0 rows updated). */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** Runs `fn` in one transaction: commit when it returns, roll back when it throws. */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    try {
      const value = await fn(client);
      await client.query("commit");
      return value;
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  } finally {
    client.release();
  }
}

/** For `update ... where status = $old`: exactly one row must have changed, else ConflictError. */
export function expectOneRow(rowCount: number | null, what: string): void {
  if (rowCount !== 1) throw new ConflictError(`${what}: expected to change 1 row, changed ${rowCount ?? 0}`);
}
