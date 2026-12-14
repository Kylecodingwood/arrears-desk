-- Ledger: client, development, unit, owner, unit_ownership, receivable, field_override.
-- owner.stopped_by_reply_message_id and owner.merged_by_suggestion_id get their
-- foreign keys in 008 and 005.
create table client (
  id bigint generated always as identity primary key,
  name text not null,
  name_key text not null,
  created_at timestamptz not null,
  created_batch_id bigint references import_batch (id),
  constraint client_name_key_uq unique (name_key),
  constraint client_name_key_ck check (name_key <> '' and name_key = lower(name_key))
);

create table development (
  id bigint generated always as identity primary key,
  client_id bigint not null references client (id),
  name text not null,
  name_key text not null,
  created_at timestamptz not null,
  created_batch_id bigint references import_batch (id),
  constraint development_client_name_key_uq unique (client_id, name_key),
  constraint development_client_id_uq unique (client_id, id)
);

create table unit (
  id bigint generated always as identity primary key,
  client_id bigint not null,
  development_id bigint not null,
  unit_ref text not null,
  block text,
  is_sold boolean not null default false,
  sold_note text,
  sold_at timestamptz,
  archived_at timestamptz,
  archived_batch_id bigint references import_batch (id),
  created_at timestamptz not null,
  created_batch_id bigint references import_batch (id),
  constraint unit_development_fk
    foreign key (client_id, development_id) references development (client_id, id),
  constraint unit_client_unit_ref_uq unique (client_id, unit_ref),
  constraint unit_client_id_uq unique (client_id, id),
  constraint unit_unit_ref_ck check (unit_ref = upper(unit_ref) and unit_ref <> ''),
  constraint unit_archived_ck check ((archived_at is null) = (archived_batch_id is null)),
  constraint unit_sold_ck check (not is_sold or (sold_note is not null and sold_at is not null))
);

create table owner (
  id bigint generated always as identity primary key,
  display_name text not null,
  name_key text not null,
  email text,
  email_raw text,
  email_status text not null,
  phone text,
  phone_raw text,
  phone_status text not null,
  corr_address_1 text,
  corr_address_2 text,
  corr_town text,
  corr_county text,
  corr_postcode text,
  dnc boolean not null default false,
  dnc_source text,
  dnc_note text,
  dnc_reason text,
  dnc_changed_at timestamptz,
  deceased boolean not null default false,
  deceased_note text,
  automation_paused boolean not null default false,
  automation_paused_reason text,
  automation_paused_at timestamptz,
  stopped_by_reply_at timestamptz,
  stopped_by_reply_message_id bigint,
  merged_into_owner_id bigint,
  merged_by_suggestion_id bigint,
  merged_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  created_batch_id bigint references import_batch (id),
  constraint owner_email_status_ck
    check (email_status in ('valid', 'invalid', 'missing')
           and (email_status <> 'valid' or email is not null)
           and (email_status <> 'invalid' or (email is null and email_raw is not null))
           and (email_status <> 'missing' or (email is null and email_raw is null))),
  constraint owner_email_format_ck
    check (email is null or (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  constraint owner_phone_status_ck
    check (phone_status in ('valid', 'invalid', 'missing')
           and (phone_status <> 'valid' or phone is not null)
           and (phone_status <> 'invalid' or (phone is null and phone_raw is not null))
           and (phone_status <> 'missing' or (phone is null and phone_raw is null))),
  constraint owner_dnc_ck
    check (dnc = (dnc_source is not null) and dnc = (dnc_changed_at is not null)),
  constraint owner_dnc_source_ck
    check (dnc_source is null
           or (dnc_source = 'note' and dnc_note is not null)
           or (dnc_source = 'staff' and dnc_reason is not null)),
  constraint owner_deceased_ck check (not deceased or deceased_note is not null),
  constraint owner_paused_ck
    check (automation_paused = (automation_paused_reason is not null)
           and automation_paused = (automation_paused_at is not null)
           and (automation_paused_reason is null or automation_paused_reason in ('staff', 'deceased'))),
  constraint owner_deceased_paused_ck check (not deceased or automation_paused),
  constraint owner_stopped_by_reply_ck
    check ((stopped_by_reply_at is null) = (stopped_by_reply_message_id is null)),
  constraint owner_merged_ck
    check ((merged_into_owner_id is null) = (merged_at is null)
           and (merged_into_owner_id is null) = (merged_by_suggestion_id is null)
           and merged_into_owner_id is distinct from id),
  constraint owner_merged_into_fk foreign key (merged_into_owner_id) references owner (id)
);

create index owner_name_key_idx on owner (name_key);
create index owner_active_idx on owner (id) where merged_into_owner_id is null;

create table unit_ownership (
  id bigint generated always as identity primary key,
  unit_id bigint not null references unit (id),
  owner_id bigint not null references owner (id),
  file_position smallint,
  started_at timestamptz not null,
  started_batch_id bigint not null references import_batch (id),
  ended_at timestamptz,
  ended_batch_id bigint references import_batch (id),
  constraint unit_ownership_file_position_ck check (file_position is null or file_position in (1, 2)),
  constraint unit_ownership_end_ck
    check ((ended_at is null) = (ended_batch_id is null)
           and (ended_at is null or ended_at >= started_at))
);

create unique index unit_ownership_one_current_uq on unit_ownership (unit_id, owner_id) where ended_at is null;
create index unit_ownership_owner_current_idx on unit_ownership (owner_id) where ended_at is null;

create table receivable (
  id bigint generated always as identity primary key,
  client_id bigint not null,
  unit_id bigint not null,
  demand_ref text not null,
  demand_type text not null,
  period text,
  amount_cents bigint not null,
  paid_cents bigint not null default 0,
  outstanding_cents bigint generated always as (amount_cents - paid_cents) stored,
  due_date date not null,
  notes text,
  disputed boolean not null default false,
  disputed_source text,
  disputed_note text,
  disputed_reason text,
  disputed_changed_at timestamptz,
  created_batch_id bigint not null references import_batch (id),
  last_batch_id bigint not null references import_batch (id),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  constraint receivable_unit_fk foreign key (client_id, unit_id) references unit (client_id, id),
  constraint receivable_client_demand_ref_uq unique (client_id, demand_ref),
  constraint receivable_id_client_uq unique (id, client_id),
  constraint receivable_demand_ref_ck check (demand_ref = upper(demand_ref) and demand_ref <> ''),
  constraint receivable_paid_ck check (paid_cents >= 0),
  constraint receivable_disputed_ck
    check (disputed = (disputed_source is not null)
           and disputed = (disputed_changed_at is not null)
           and (disputed_source is null
                or (disputed_source = 'note' and disputed_note is not null)
                or (disputed_source = 'staff' and disputed_reason is not null)))
);

create index receivable_unit_idx on receivable (unit_id);

create table field_override (
  id bigint generated always as identity primary key,
  owner_id bigint references owner (id),
  receivable_id bigint references receivable (id),
  field text not null,
  staff_value jsonb not null,
  file_value jsonb,
  set_at timestamptz not null,
  updated_at timestamptz not null,
  superseded_at timestamptz,
  superseded_batch_id bigint references import_batch (id),
  constraint field_override_target_ck check (num_nonnulls(owner_id, receivable_id) = 1),
  constraint field_override_field_ck
    check ((owner_id is not null and field in ('email', 'phone', 'address', 'dnc', 'deceased'))
           or (receivable_id is not null and field = 'disputed')),
  constraint field_override_superseded_ck check ((superseded_at is null) = (superseded_batch_id is null))
);

create unique index field_override_owner_current_uq on field_override (owner_id, field)
  where superseded_at is null and owner_id is not null;
create unique index field_override_receivable_current_uq on field_override (receivable_id, field)
  where superseded_at is null and receivable_id is not null;
