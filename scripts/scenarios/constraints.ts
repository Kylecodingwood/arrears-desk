// Negative tests for the 14 constraints that carry business rules (plus the
// append-only guard). Each case resets the test database, builds the minimum
// data, makes one forbidden write and asserts the Postgres constraint name.

import { check, expectConstraint, expectError, resetDb, testPool } from "./_lib/db";

const AT = new Date("2026-03-02T10:00:00Z");
const q = <T extends object = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  testPool.query<T>(sql, params);
const idOf = async (sql: string, params: unknown[] = []): Promise<number> =>
  Number.parseInt((await q<{ id: string }>(sql, params)).rows[0].id, 10);

// --- builders ----------------------------------------------------------------

let seq = 0;
const next = () => ++seq;

const batch = () =>
  idOf(
    `insert into import_batch (file_name, file_sha256, file_content, row_count, status, created_at)
     values ('f.csv', $1, 'a,b', 1, 'uploaded', $2) returning id`,
    ["a".repeat(64), AT],
  );
const client = (name = `client ${next()}`) =>
  idOf("insert into client (name, name_key, created_at) values ($1, lower($1), $2) returning id", [name, AT]);
const development = (clientId: number) =>
  idOf(
    `insert into development (client_id, name, name_key, created_at) values ($1, 'Dev', 'dev', $2)
     on conflict (client_id, name_key) do update set name = excluded.name returning id`,
    [clientId, AT],
  );
const unit = async (clientId: number, ref = `U-${next()}`) =>
  idOf(
    "insert into unit (client_id, development_id, unit_ref, created_at) values ($1, $2, $3, $4) returning id",
    [clientId, await development(clientId), ref, AT],
  );
const owner = (name = `Owner ${next()}`) =>
  idOf(
    `insert into owner (display_name, name_key, email_status, phone_status, created_at, updated_at)
     values ($1, lower($1), 'missing', 'missing', $2, $2) returning id`,
    [name, AT],
  );
const receivable = (clientId: number, unitId: number, batchId: number, ref = `D-${next()}`, amount = 100_000) =>
  idOf(
    `insert into receivable (client_id, unit_id, demand_ref, demand_type, amount_cents, due_date,
                             created_batch_id, last_batch_id, created_at, updated_at)
     values ($1, $2, $3, 'Service charge', $4, '2026-01-01', $5, $5, $6, $6) returning id`,
    [clientId, unitId, ref, amount, batchId, AT],
  );
const commitment = (ownerId: number, clientId: number) =>
  idOf(
    `insert into commitment (owner_id, client_id, kind, total_cents, recorded_at)
     values ($1, $2, 'single', 50000, $3) returning id`,
    [ownerId, clientId, AT],
  );
const outbound = (ownerId: number, clientId: number, extra: { source?: string; enrollment?: [number, number, string] } = {}) => {
  const n = next();
  const [enrollmentId, automationId, stepId] = extra.enrollment ?? [null, null, null];
  return idOf(
    `insert into message (owner_id, client_id, direction, source, automation_id, enrollment_id, step_id,
                          subject, body_text, to_address, reply_token, idempotency_key, status, created_at)
     values ($1, $2, 'outbound', $3, $4, $5, $6, 's', 'b', 'x@example.com', $7, $8, 'sending', $9) returning id`,
    [ownerId, clientId, extra.source ?? "manual", automationId, enrollmentId, stepId, `token${String(n).padStart(20, "0")}`, `key-${n}`, AT],
  );
};
const enrollment = async (ownerId: number, clientId: number) => {
  const canvas = JSON.stringify({ nodes: [], edges: [] });
  const automationId = await idOf(
    "insert into automation (name, canvas, created_at, updated_at) values ('A', $1, $2, $2) returning id",
    [canvas, AT],
  );
  const enrollmentId = await idOf(
    `insert into automation_enrollment (automation_id, owner_id, client_id, current_step_id, current_step_type,
                                        entered_step_at, next_run_at, started_at)
     values ($1, $2, $3, 's1', 'send', $4, $4, $4) returning id`,
    [automationId, ownerId, clientId, AT],
  );
  return { automationId, enrollmentId };
};
const inbound = (id: string) =>
  q(
    `insert into inbound_email (provider_email_id, svix_id, from_address, to_addresses, received_at, match_result)
     values ($1, 'svix', 'a@example.com', '[]', $2, 'matched')`,
    [id, AT],
  );

// --- cases -------------------------------------------------------------------

const cases: Array<[string, () => Promise<void>]> = [
  ["1 receivable_client_demand_ref_uq", async () => {
    const c = await client(), u = await unit(c), b = await batch();
    await receivable(c, u, b, "D-1");
    await expectConstraint(receivable(c, u, b, "D-1"), "receivable_client_demand_ref_uq");
  }],

  ["2 unit_client_unit_ref_uq", async () => {
    const c = await client();
    await unit(c, "RI-N06");
    await expectConstraint(unit(c, "RI-N06"), "unit_client_unit_ref_uq");
  }],

  ["3 unit_ownership_one_current_uq", async () => {
    const c = await client(), u = await unit(c), o = await owner(), b = await batch();
    const sql = `insert into unit_ownership (unit_id, owner_id, started_at, started_batch_id) values ($1, $2, $3, $4)`;
    await q(sql, [u, o, AT, b]);
    await expectConstraint(q(sql, [u, o, AT, b]), "unit_ownership_one_current_uq");
  }],

  ["4 import_batch_mapping_ck", async () => {
    const b = await batch();
    await q(`update import_batch set column_mapping = '{"client":0}' where id = $1`, [b]);
    await expectConstraint(
      q("update import_batch set status = 'mapped', mapped_at = $2 where id = $1", [b, AT]),
      "import_batch_mapping_ck",
    );
  }],

  ["5 import_row_skip_ck", async () => {
    const b = await batch();
    await expectConstraint(
      q(`insert into import_row (batch_id, row_number, raw_cells, outcome, skip_reasons)
         values ($1, 2, '[]', 'skipped', '[]')`, [b]),
      "import_row_skip_ck",
    );
  }],

  ["6 owner_dnc_source_ck", async () => {
    await expectConstraint(
      q(`insert into owner (display_name, name_key, email_status, phone_status, created_at, updated_at,
                            dnc, dnc_source, dnc_note, dnc_changed_at)
         values ('O', 'o', 'missing', 'missing', $1, $1, true, 'note', null, $1)`, [AT]),
      "owner_dnc_source_ck",
    );
  }],

  ["7 receivable_disputed_ck", async () => {
    const c = await client(), u = await unit(c), b = await batch(), r = await receivable(c, u, b);
    await expectConstraint(q("update receivable set disputed = true where id = $1", [r]), "receivable_disputed_ck");
  }],

  ["8 commitment_one_active_per_client_uq", async () => {
    const c = await client(), o = await owner();
    await commitment(o, c);
    await expectConstraint(commitment(o, c), "commitment_one_active_per_client_uq");
  }],

  ["9 commitment_receivable_receivable_fk", async () => {
    const a = await client(), other = await client(), u = await unit(other), b = await batch();
    const o = await owner(), r = await receivable(other, u, b), cm = await commitment(o, a);
    await expectConstraint(
      q(`insert into commitment_receivable (commitment_id, receivable_id, client_id, commitment_status, outstanding_at_record_cents)
         values ($1, $2, $3, 'active', 100)`, [cm, r, a]),
      "commitment_receivable_receivable_fk",
    );
  }],

  ["10 commitment_receivable_one_active_uq (+ status cascade)", async () => {
    const c = await client(), u = await unit(c), b = await batch(), r = await receivable(c, u, b);
    const c1 = await commitment(await owner(), c), c2 = await commitment(await owner(), c);
    const sql = `insert into commitment_receivable (commitment_id, receivable_id, client_id, commitment_status, outstanding_at_record_cents)
                 values ($1, $2, $3, 'active', 100)`;
    await q(sql, [c1, r, c]);
    await expectConstraint(q(sql, [c2, r, c]), "commitment_receivable_one_active_uq");
    await q("update commitment set status = 'broken', ended_at = $2 where id = $1", [c1, AT]);
    const cascaded = await q<{ commitment_status: string }>(
      "select commitment_status from commitment_receivable where commitment_id = $1", [c1]);
    check(cascaded.rows[0].commitment_status === "broken", "commitment status cascades to commitment_receivable");
    await q(sql, [c2, r, c]); // no longer covered by an active commitment
  }],

  ["11 instalment_seq_ck", async () => {
    const cm = await commitment(await owner(), await client());
    await expectConstraint(
      q("insert into instalment (commitment_id, seq, due_date, amount_cents) values ($1, 13, '2026-04-01', 100)", [cm]),
      "instalment_seq_ck",
    );
  }],

  ["12 automation_daily_quota_pkey + automation_daily_quota_message_fk", async () => {
    const c = await client(), o = await owner();
    const { automationId, enrollmentId } = await enrollment(o, c);
    const m1 = await outbound(o, c, { source: "automation", enrollment: [enrollmentId, automationId, "s1"] });
    const m2 = await outbound(o, c, { source: "automation", enrollment: [enrollmentId, automationId, "s2"] });
    const manual = await outbound(o, c);
    const sql = "insert into automation_daily_quota (owner_id, irish_date, message_id, claimed_at) values ($1, $2, $3, $4)";
    await q(sql, [o, "2026-03-02", m1, AT]);
    await expectConstraint(q(sql, [o, "2026-03-02", m2, AT]), "automation_daily_quota_pkey");
    await expectConstraint(q(sql, [o, "2026-03-03", manual, AT]), "automation_daily_quota_message_fk");
  }],

  ["13 message_one_per_step_uq", async () => {
    const c = await client(), o = await owner();
    const { automationId, enrollmentId } = await enrollment(o, c);
    const first = await outbound(o, c, { source: "automation", enrollment: [enrollmentId, automationId, "s1"] });
    await expectConstraint(
      outbound(o, c, { source: "automation", enrollment: [enrollmentId, automationId, "s1"] }),
      "message_one_per_step_uq",
    );
    await q("update message set status = 'cancelled', cancel_reason = 'test' where id = $1", [first]);
    await outbound(o, c, { source: "automation", enrollment: [enrollmentId, automationId, "s1"] });
  }],

  ["14 inbound_email_pkey + message_inbound_email_uq", async () => {
    await inbound("email-1");
    await expectConstraint(inbound("email-1"), "inbound_email_pkey");
    const o1 = await owner(), o2 = await owner();
    const sql = `insert into message (owner_id, direction, source, inbound_email_id, received_at, created_at)
                 values ($1, 'inbound', 'reply', 'email-1', $2, $2)`;
    await q(sql, [o1, AT]);
    await expectConstraint(q(sql, [o2, AT]), "message_inbound_email_uq");
  }],
];

// --- append-only tables --------------------------------------------------------

async function appendOnly(): Promise<void> {
  const c = await client(), o = await owner();
  const m = await outbound(o, c);
  await q(
    `insert into timeline_event (owner_id, occurred_at, type, summary) values ($1, $2, 'owner.paused', 's')`, [o, AT]);
  await inbound("email-ao");
  await q(
    `insert into send_attempt (message_id, attempt_no, idempotency_key, attempted_at, outcome, provider_message_id)
     select id, 1, idempotency_key, $2, 'success', 'p1' from message where id = $1`, [m, AT]);

  const targets: Array<[string, string, string]> = [
    ["timeline_event", "summary = 'x'", "id is not null"],
    ["inbound_email", "subject = 'x'", "provider_email_id is not null"],
    ["send_attempt", "error_message = 'x'", "attempt_no = 1"],
  ];
  for (const [table, set, where] of targets) {
    await expectError(q(`update ${table} set ${set} where ${where}`), "append-only");
    await expectError(q(`delete from ${table} where ${where}`), "append-only");
  }
  await resetDb();
  for (const [table] of targets) {
    const n = Number.parseInt((await q<{ n: string }>(`select count(*) as n from ${table}`)).rows[0].n, 10);
    check(n === 0, `${table} is empty after resetDb (TRUNCATE is not blocked)`);
  }
}

async function main() {
  let failures = 0;
  const all: Array<[string, () => Promise<void>]> = [...cases, ["append-only tables + TRUNCATE", appendOnly]];
  for (const [name, run] of all) {
    await resetDb();
    try {
      await run();
      console.log(`PASS ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await testPool.end();
  if (failures > 0) {
    console.error(`constraints: ${failures} failed`);
    process.exit(1);
  }
  console.log(`constraints: all ${all.length} cases OK`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
