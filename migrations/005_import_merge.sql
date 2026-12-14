-- Merge suggestions and import decisions; adds the foreign keys that point at them.
create table merge_suggestion (
  id bigint generated always as identity primary key,
  name_key text not null,
  anchor_a text not null,
  anchor_b text not null,
  evidence jsonb not null,
  decision text not null default 'pending',
  decided_at timestamptz,
  decided_batch_id bigint references import_batch (id),
  owner_a_id bigint references owner (id),
  owner_b_id bigint references owner (id),
  first_batch_id bigint not null references import_batch (id),
  last_seen_batch_id bigint not null references import_batch (id),
  constraint merge_suggestion_anchors_uq unique (anchor_a, anchor_b),
  constraint merge_suggestion_order_ck check (anchor_a < anchor_b),
  constraint merge_suggestion_distinct_unit_ck
    check (split_part(anchor_a, '|', 1) || '|' || split_part(anchor_a, '|', 2)
           <> split_part(anchor_b, '|', 1) || '|' || split_part(anchor_b, '|', 2)),
  constraint merge_suggestion_name_key_ck check (position('|' in name_key) = 0 and name_key <> ''),
  constraint merge_suggestion_decision_ck
    check (decision in ('pending', 'merge', 'distinct')
           and (decision = 'pending') = (decided_at is null)
           and (decided_at is null) = (decided_batch_id is null))
);

create index merge_suggestion_pending_idx on merge_suggestion (name_key) where decision = 'pending';

create table import_decision (
  id bigint generated always as identity primary key,
  batch_id bigint not null references import_batch (id) on delete cascade,
  kind text not null,
  subject_key text not null,
  choice jsonb not null,
  decided_at timestamptz not null,
  constraint import_decision_kind_ck
    check (kind in ('unit_owner_conflict', 'contact_conflict', 'missing_unit')),
  constraint import_decision_subject_uq unique (batch_id, kind, subject_key)
);

alter table import_row
  add constraint import_row_receivable_fk foreign key (receivable_id) references receivable (id);

alter table owner
  add constraint owner_merged_by_suggestion_fk
  foreign key (merged_by_suggestion_id) references merge_suggestion (id);
