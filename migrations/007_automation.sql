-- Automations (canvas kept as jsonb; live automations run from `graph`) and enrollments.
create table automation (
  id bigint generated always as identity primary key,
  name text not null,
  status text not null default 'draft',
  canvas jsonb not null,
  validation jsonb,
  validated_at timestamptz,
  graph jsonb,
  copied_from_id bigint references automation (id),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  live_at timestamptz,
  stopped_at timestamptz,
  constraint automation_name_ck check (btrim(name) <> ''),
  constraint automation_status_ck check (status in ('draft', 'live', 'stopped')),
  constraint automation_live_ck check ((status = 'draft') = (live_at is null)),
  constraint automation_stopped_ck check ((status = 'stopped') = (stopped_at is not null)),
  constraint automation_validated_ck
    check (status = 'draft' or coalesce((validation ->> 'ok')::boolean, false)),
  constraint automation_graph_ck check ((status = 'draft') = (graph is null))
);

create table automation_enrollment (
  id bigint generated always as identity primary key,
  automation_id bigint not null,
  owner_id bigint not null references owner (id),
  client_id bigint not null references client (id),
  status text not null default 'running',
  current_step_id text not null,
  current_step_type text not null,
  entered_step_at timestamptz not null,
  next_run_at timestamptz,
  wait_until timestamptz,
  hold_code text,
  hold_detail text,
  held_since timestamptz,
  defer_code text,
  failure_reason text,
  failed_at timestamptz,
  started_at timestamptz not null,
  ended_at timestamptz,
  end_reason text,
  join_group_id uuid,
  constraint automation_enrollment_automation_fk foreign key (automation_id) references automation (id),
  constraint automation_enrollment_status_ck
    check (status in ('running', 'held', 'failed', 'completed', 'cancelled')),
  constraint automation_enrollment_running_ck check (status <> 'running' or next_run_at is not null),
  constraint automation_enrollment_held_ck
    check ((status = 'held') = (hold_code is not null) and (hold_code is null) = (held_since is null)),
  constraint automation_enrollment_failed_ck
    check ((status = 'failed') = (failure_reason is not null) and (failure_reason is null) = (failed_at is null)),
  constraint automation_enrollment_ended_ck
    check ((status in ('completed', 'cancelled')) = (ended_at is not null)
           and (ended_at is null) = (end_reason is null)),
  constraint automation_enrollment_completed_ck
    check (status <> 'completed' or (end_reason = 'completed' and current_step_type = 'end')),
  constraint automation_enrollment_wait_ck check (wait_until is null or current_step_type = 'wait'),
  constraint automation_enrollment_defer_ck
    check (defer_code is null or (status = 'running' and defer_code in ('outside_window', 'daily_cap'))),
  constraint automation_enrollment_identity_uq unique (id, owner_id, client_id, automation_id)
);

create unique index automation_enrollment_one_open_uq on automation_enrollment (automation_id, owner_id, client_id)
  where status in ('running', 'held', 'failed');
create index automation_enrollment_due_idx on automation_enrollment (next_run_at) where status = 'running';
create index automation_enrollment_held_idx on automation_enrollment (owner_id) where status = 'held';
create index automation_enrollment_owner_idx on automation_enrollment (owner_id);
