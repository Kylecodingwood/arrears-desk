-- Import batches and their rows. import_row.receivable_id gets its foreign key in 005.
create table import_batch (
  id bigint generated always as identity primary key,
  file_name text not null,
  file_sha256 text not null,
  file_content text not null,
  row_count integer not null,
  status text not null,
  column_mapping jsonb,
  date_format text,
  date_format_evidence jsonb,
  preview_fingerprint text,
  summary jsonb,
  error text,
  created_at timestamptz not null,
  mapped_at timestamptz,
  previewed_at timestamptz,
  committed_at timestamptz,
  cancelled_at timestamptz,
  constraint import_batch_status_ck
    check (status in ('uploaded', 'mapped', 'previewed', 'committed', 'cancelled')),
  constraint import_batch_sha256_ck check (file_sha256 ~ '^[0-9a-f]{64}$'),
  constraint import_batch_mapping_ck
    check (status not in ('mapped', 'previewed', 'committed')
           or (column_mapping is not null and date_format is not null)),
  constraint import_batch_date_format_ck
    check (date_format is null or date_format in ('DMY', 'MDY')),
  constraint import_batch_preview_ck
    check (status not in ('previewed', 'committed')
           or (preview_fingerprint is not null and previewed_at is not null)),
  constraint import_batch_committed_ck check ((status = 'committed') = (committed_at is not null)),
  constraint import_batch_cancelled_ck check ((status = 'cancelled') = (cancelled_at is not null))
);

create index import_batch_sha256_idx on import_batch (file_sha256);
create index import_batch_committed_idx on import_batch (committed_at desc) where status = 'committed';

create table import_row (
  batch_id bigint not null references import_batch (id) on delete cascade,
  row_number integer not null,
  raw_cells jsonb not null,
  client_key text,
  unit_ref_key text,
  demand_ref_key text,
  normalized jsonb,
  outcome text not null,
  cleanings jsonb not null default '[]',
  skip_reasons jsonb not null default '[]',
  receivable_id bigint,
  constraint import_row_pkey primary key (batch_id, row_number),
  constraint import_row_row_number_ck check (row_number >= 2),
  constraint import_row_outcome_ck
    check (outcome in ('create', 'update', 'unchanged', 'deduplicated', 'skipped')),
  constraint import_row_skip_ck
    check ((outcome = 'skipped') = (jsonb_array_length(skip_reasons) > 0)),
  constraint import_row_skipped_no_receivable_ck
    check (outcome <> 'skipped' or receivable_id is null)
);

create index import_row_scope_idx on import_row (batch_id, client_key, unit_ref_key);
create index import_row_demand_idx on import_row (demand_ref_key);
