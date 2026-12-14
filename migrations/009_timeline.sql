-- Owner timeline. Append-only.
create table timeline_event (
  id bigint generated always as identity primary key,
  owner_id bigint not null,
  occurred_at timestamptz not null,
  recorded_real_at timestamptz not null default now(),
  type text not null,
  summary text not null,
  detail jsonb not null default '{}',
  import_batch_id bigint,
  message_id bigint,
  commitment_id bigint,
  enrollment_id bigint,
  constraint timeline_event_owner_fk foreign key (owner_id) references owner (id),
  constraint timeline_event_batch_fk foreign key (import_batch_id) references import_batch (id),
  constraint timeline_event_message_fk foreign key (message_id) references message (id),
  constraint timeline_event_commitment_fk foreign key (commitment_id) references commitment (id),
  constraint timeline_event_enrollment_fk foreign key (enrollment_id) references automation_enrollment (id),
  constraint timeline_event_type_ck check (type ~ '^[a-z_]+(\.[a-z_]+)+$')
);

create trigger timeline_event_forbid_update_delete_trg
  before update or delete on timeline_event
  for each row execute function forbid_update_delete();

create index timeline_event_owner_time_idx on timeline_event (owner_id, occurred_at desc, id desc);
