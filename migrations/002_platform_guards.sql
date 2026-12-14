-- The only trigger function in the schema (append-only tables).
-- TRUNCATE does not fire row triggers, so the test database can still be reset.
create function forbid_update_delete() returns trigger
language plpgsql as $$
begin
  raise exception '% on % is not allowed: the table is append-only', tg_op, tg_table_name
    using errcode = 'restrict_violation';
end;
$$;
