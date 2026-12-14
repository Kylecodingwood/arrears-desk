-- Controllable application clock (see src/lib/clock.ts).
-- No row = real time. One row = virtual time:
--   now = virtual_anchor + (real time - real_anchor) * speed
-- speed 0 freezes time; speed 288 makes a day last 5 minutes.
create table app_clock (
  id boolean primary key default true check (id),
  virtual_anchor timestamptz not null,
  real_anchor timestamptz not null,
  speed double precision not null default 1 check (speed >= 0),
  updated_at timestamptz not null default now()
);
