-- Brand emails to the founder's own address, not the shop's support inbox
-- (server/lib/founder-address.js). 8 Dec 2026: 0 real replies from 81 brands,
-- 44 of the 63 live ones written to at info@ or hello@.
--
-- directors: the company's current directors from the UK register, written by
--   the prospector worker ([] = looked up, nobody listed).
-- founder_*: what the address check found, so no lead is checked twice.

alter table public.prospector_leads
  add column if not exists directors jsonb,
  add column if not exists founder_email text,
  add column if not exists founder_first_name text,
  add column if not exists founder_status text,
  add column if not exists founder_checks integer,
  add column if not exists founder_checked_at timestamptz,
  add column if not exists founder_moved_at timestamptz;

create index if not exists prospector_leads_founder_todo_idx
  on public.prospector_leads (first_seen_at desc) where founder_checked_at is null;

-- Its own run, 20 minutes before each send round (039_direct_outreach_timer).
create or replace function public.run_founder_addresses() returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  secret text;
begin
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'ops_cron_secret';
  if secret is null then
    raise exception 'ops_cron_secret is not in the vault';
  end if;
  return net.http_get(
    url := 'https://linkable-ops.vercel.app/api/cron/founder-addresses',
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret),
    timeout_milliseconds := 60000
  );
end $$;

revoke all on function public.run_founder_addresses() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'founder-addresses';
select cron.schedule('founder-addresses', '50 8,10,12,14 * * 1-5', 'select public.run_founder_addresses()');
