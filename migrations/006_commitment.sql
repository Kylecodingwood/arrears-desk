-- Commitments, the receivables they cover, and instalments.
create table commitment (
  id bigint generated always as identity primary key,
  owner_id bigint not null references owner (id),
  client_id bigint not null references client (id),
  kind text not null,
  status text not null default 'active',
  total_cents bigint not null,
  recorded_at timestamptz not null,
  ended_at timestamptz,
  cancel_reason text,
  constraint commitment_kind_ck check (kind in ('single', 'plan')),
  constraint commitment_status_ck check (status in ('active', 'completed', 'broken', 'cancelled')),
  constraint commitment_total_ck check (total_cents > 0),
  constraint commitment_id_client_status_uq unique (id, client_id, status),
  constraint commitment_id_client_uq unique (id, client_id),
  constraint commitment_ended_ck check ((status = 'active') = (ended_at is null)),
  constraint commitment_cancel_ck check ((status = 'cancelled') = (cancel_reason is not null))
);

create unique index commitment_one_active_per_client_uq on commitment (owner_id, client_id)
  where status = 'active';
create index commitment_owner_idx on commitment (owner_id);

create table commitment_receivable (
  commitment_id bigint not null,
  receivable_id bigint not null,
  client_id bigint not null,
  commitment_status text not null,
  outstanding_at_record_cents bigint not null,
  constraint commitment_receivable_pkey primary key (commitment_id, receivable_id),
  constraint commitment_receivable_commitment_fk
    foreign key (commitment_id, client_id, commitment_status)
    references commitment (id, client_id, status) on update cascade,
  constraint commitment_receivable_receivable_fk
    foreign key (receivable_id, client_id) references receivable (id, client_id),
  constraint commitment_receivable_outstanding_ck check (outstanding_at_record_cents > 0)
);

create unique index commitment_receivable_one_active_uq on commitment_receivable (receivable_id)
  where commitment_status = 'active';

create table instalment (
  commitment_id bigint not null references commitment (id),
  seq smallint not null,
  due_date date not null,
  amount_cents bigint not null,
  status text not null default 'due',
  paid_at timestamptz,
  missed_at timestamptz,
  constraint instalment_pkey primary key (commitment_id, seq),
  constraint instalment_seq_ck check (seq between 1 and 12),
  constraint instalment_date_uq unique (commitment_id, due_date),
  constraint instalment_amount_ck check (amount_cents > 0),
  constraint instalment_status_ck
    check (status in ('due', 'paid', 'missed')
           and (status <> 'due' or (paid_at is null and missed_at is null))
           and (status <> 'paid' or paid_at is not null)
           and (status <> 'missed' or (missed_at is not null and paid_at is null)))
);

create index instalment_due_scan_idx on instalment (due_date) where status = 'due';
