-- Messaging: inbound_email, message, send_attempt, plus automation_daily_quota (needs message)
-- and the owner.stopped_by_reply_message_id foreign key.
create table inbound_email (
  provider_email_id text not null,
  svix_id text not null,
  from_address text not null,
  to_addresses jsonb not null,
  subject text,
  text_body text,
  html_body text,
  headers jsonb not null default '{}',
  rfc_message_id text,
  received_at timestamptz not null,
  provider_received_at timestamptz,
  match_result text not null,
  unmatched_reason text,
  constraint inbound_email_pkey primary key (provider_email_id),
  constraint inbound_email_result_ck check (match_result in ('matched', 'unmatched')),
  constraint inbound_email_unmatched_ck check ((match_result = 'unmatched') = (unmatched_reason is not null))
);

create trigger inbound_email_forbid_update_delete_trg
  before update or delete on inbound_email
  for each row execute function forbid_update_delete();

create index inbound_email_unmatched_idx on inbound_email (received_at desc) where match_result = 'unmatched';

create table message (
  id bigint generated always as identity primary key,
  owner_id bigint not null references owner (id),
  client_id bigint references client (id),
  direction text not null,
  source text not null,
  template_key text,
  automation_id bigint,
  enrollment_id bigint,
  step_id text,
  commitment_id bigint,
  send_group_id uuid,
  subject text,
  body_text text,
  to_address text,
  reply_token text,
  idempotency_key text,
  status text,
  failure_reason text,
  cancel_reason text,
  attempt_count integer not null default 0,
  first_attempt_at timestamptz,
  first_attempt_real_at timestamptz,
  next_retry_at timestamptz,
  sent_at timestamptz,
  provider_message_id text,
  inbound_email_id text,
  in_reply_to_message_id bigint,
  received_at timestamptz,
  created_at timestamptz not null,
  constraint message_direction_ck
    check ((direction = 'outbound'
            and client_id is not null and subject is not null and body_text is not null
            and to_address is not null and reply_token is not null and idempotency_key is not null
            and status is not null
            and inbound_email_id is null and received_at is null and in_reply_to_message_id is null)
        or (direction = 'inbound'
            and inbound_email_id is not null and received_at is not null
            and status is null and idempotency_key is null and reply_token is null)),
  constraint message_source_ck
    check ((direction = 'outbound' and source in ('manual', 'template', 'automation', 'commitment_confirmation'))
        or (direction = 'inbound' and source in ('reply', 'unmatched_attach'))),
  constraint message_automation_ck
    check ((source = 'automation') = (enrollment_id is not null)
           and (enrollment_id is null) = (automation_id is null)
           and (enrollment_id is null) = (step_id is null)),
  constraint message_confirmation_ck check ((source = 'commitment_confirmation') = (commitment_id is not null)),
  constraint message_template_ck
    check (source not in ('template', 'commitment_confirmation') or template_key is not null),
  constraint message_status_ck check (status is null or status in ('sending', 'sent', 'failed', 'cancelled')),
  constraint message_sent_ck
    check ((status = 'sent') = (sent_at is not null) and (sent_at is null) = (provider_message_id is null)),
  constraint message_failed_ck check ((status = 'failed') = (failure_reason is not null)),
  constraint message_cancelled_ck check ((status = 'cancelled') = (cancel_reason is not null)),
  constraint message_retry_ck check (next_retry_at is null or status = 'sending'),
  constraint message_attempt_ck
    check (attempt_count >= 0
           and (attempt_count = 0) = (first_attempt_at is null)
           and (first_attempt_at is null) = (first_attempt_real_at is null)),
  constraint message_reply_token_ck check (reply_token is null or reply_token ~ '^[a-z0-9]{20,64}$'),
  constraint message_inbound_email_uq unique (inbound_email_id),
  constraint message_reply_token_uq unique (reply_token),
  constraint message_id_owner_source_uq unique (id, owner_id, source),
  constraint message_id_owner_uq unique (id, owner_id),
  constraint message_id_idempotency_uq unique (id, idempotency_key),
  constraint message_enrollment_fk
    foreign key (enrollment_id, owner_id, client_id, automation_id)
    references automation_enrollment (id, owner_id, client_id, automation_id),
  constraint message_commitment_fk
    foreign key (commitment_id, client_id) references commitment (id, client_id),
  constraint message_in_reply_to_fk
    foreign key (in_reply_to_message_id, owner_id) references message (id, owner_id),
  constraint message_inbound_fk foreign key (inbound_email_id) references inbound_email (provider_email_id)
);

create unique index message_one_per_step_uq on message (enrollment_id, step_id) where status <> 'cancelled';
create unique index message_idempotency_key_uq on message (idempotency_key) where status <> 'cancelled';
create unique index message_one_confirmation_uq on message (commitment_id, owner_id)
  where source = 'commitment_confirmation' and status <> 'cancelled';
create index message_owner_time_idx on message (owner_id, created_at desc);
create index message_retry_idx on message (next_retry_at) where status = 'sending';
create index message_owner_last_inbound_idx on message (owner_id, received_at desc) where direction = 'inbound';

alter table owner
  add constraint owner_stopped_by_reply_fk
  foreign key (stopped_by_reply_message_id, id) references message (id, owner_id);

create table send_attempt (
  message_id bigint not null,
  attempt_no integer not null,
  idempotency_key text not null,
  attempted_at timestamptz not null,
  attempted_real_at timestamptz not null default now(),
  outcome text not null,
  error_message text,
  provider_message_id text,
  constraint send_attempt_pkey primary key (message_id, attempt_no),
  constraint send_attempt_no_ck check (attempt_no > 0),
  constraint send_attempt_message_fk
    foreign key (message_id, idempotency_key) references message (id, idempotency_key),
  constraint send_attempt_outcome_ck
    check (outcome in ('success', 'retryable_error', 'permanent_error')
           and (outcome = 'success') = (provider_message_id is not null)
           and (outcome = 'success' or error_message is not null))
);

create trigger send_attempt_forbid_update_delete_trg
  before update or delete on send_attempt
  for each row execute function forbid_update_delete();

create table automation_daily_quota (
  owner_id bigint not null references owner (id),
  irish_date date not null,
  message_id bigint not null,
  message_source text not null default 'automation',
  claimed_at timestamptz not null,
  constraint automation_daily_quota_pkey primary key (owner_id, irish_date),
  constraint automation_daily_quota_message_uq unique (message_id),
  constraint automation_daily_quota_message_fk
    foreign key (message_id, owner_id, message_source) references message (id, owner_id, source),
  constraint automation_daily_quota_source_ck check (message_source = 'automation')
);
