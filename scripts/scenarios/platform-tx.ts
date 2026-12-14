// withTx rolls back when the callback throws: write a timeline event, then throw; no row remains.
// Also: a normal run commits.

import { check, resetDb, testPool } from "./_lib/db";

async function main() {
  const { withTx } = await import("@/db/tx");
  const { appendTimeline } = await import("@/services/timeline");

  await resetDb();
  const at = new Date("2026-03-02T10:00:00Z");
  const { rows } = await testPool.query<{ id: string }>(
    `insert into owner (display_name, name_key, email_status, phone_status, created_at, updated_at)
     values ('Kate Murphy', 'kate murphy', 'missing', 'missing', $1, $1) returning id`,
    [at],
  );
  const ownerId = Number.parseInt(rows[0].id, 10);
  const count = async () =>
    Number.parseInt((await testPool.query<{ n: string }>("select count(*) as n from timeline_event")).rows[0].n, 10);

  let thrown = false;
  try {
    await withTx(async (tx) => {
      await appendTimeline({ tx, ownerId, type: "owner.paused", at });
      throw new Error("boom");
    });
  } catch (error) {
    thrown = error instanceof Error && error.message === "boom";
  }
  check(thrown, "withTx rethrows the callback's error");
  check((await count()) === 0, "rolled back: no timeline row after a throw");

  await withTx((tx) => appendTimeline({ tx, ownerId, type: "owner.paused", at }));
  check((await count()) === 1, "committed: one timeline row after a normal run");

  console.log("platform-tx: OK");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await testPool.end();
    const { pool } = await import("@/lib/db");
    await pool.end();
  });
