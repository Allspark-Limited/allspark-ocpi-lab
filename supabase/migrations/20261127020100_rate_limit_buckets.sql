-- Durable fixed-window rate limiting, shared across app instances and restarts.
create table lab_private.rate_limit_buckets (
  key text primary key,
  window_start timestamptz not null,
  count integer not null default 0 check (count >= 0),
  updated_at timestamptz not null default now()
);

alter table lab_private.rate_limit_buckets enable row level security;
revoke all on lab_private.rate_limit_buckets from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on lab_private.rate_limit_buckets from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on lab_private.rate_limit_buckets from authenticated;
  end if;
end;
$$;

-- Atomically consume one unit from the bucket for key within a fixed window.
-- Returns whether the request is allowed, the remaining allowance, and the window reset time.
create or replace function lab_private.rate_limit_consume(bucket_key text, max_count integer, window_seconds integer)
returns table (allowed boolean, remaining integer, reset_at timestamptz)
language plpgsql
security definer
set search_path = lab_private, pg_temp
as $$
declare
  current_window timestamptz := to_timestamp(floor(extract(epoch from now()) / window_seconds) * window_seconds);
  row_count integer;
begin
  insert into lab_private.rate_limit_buckets (key, window_start, count, updated_at)
    values (bucket_key, current_window, 1, now())
  on conflict (key) do update
    set count = case
        when lab_private.rate_limit_buckets.window_start + make_interval(secs => window_seconds) <= now()
          then 1
        else lab_private.rate_limit_buckets.count + 1
      end,
      window_start = case
        when lab_private.rate_limit_buckets.window_start + make_interval(secs => window_seconds) <= now()
          then current_window
        else lab_private.rate_limit_buckets.window_start
      end,
      updated_at = now()
    returning count into row_count;
  return query
    select row_count <= max_count,
           greatest(max_count - row_count, 0),
           (select window_start + make_interval(secs => window_seconds) from lab_private.rate_limit_buckets where key = bucket_key);
end;
$$;

revoke execute on function lab_private.rate_limit_consume(text, integer, integer) from public;
grant execute on function lab_private.rate_limit_consume(text, integer, integer) to anon, authenticated;
