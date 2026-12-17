-- Strategic partners: pillar 1 of the creator acquisition plan
-- ("Pillar 1: Creator Partners", 16 Dec 2026; server/lib/strategic-partners.js).
-- People who teach or lead other creators, in the UK and the US, found on
-- Influencers Club, scored by Claude out of 100 (80 qualifies), and handed
-- to our own sender with the wording "creator_partner".
--
-- prospector_outbox.sequence gains the value creator_partner (no constraint
-- on that column, so nothing to alter).
--
-- status: found (from a search) -> enriched (bio and a confirmed address) or
--   no_email -> qualified or rejected (the three scores) -> enrolled (in
--   prospector_outbox) or skipped (already written to, already on Linkable,
--   or asked us to stop).

create table if not exists public.strategic_partner_candidates (
  id            uuid primary key default gen_random_uuid(),
  handle        text not null,
  country       text not null check (country in ('UK', 'US')),
  search        text,
  full_name     text,
  first_name    text,
  followers     bigint,
  engagement    numeric,
  status        text not null default 'found'
                check (status in ('found', 'enriched', 'no_email', 'qualified', 'rejected', 'enrolled', 'skipped')),
  email         text,
  email_status  text,
  biography     text,
  category      text,
  verified      boolean,
  links         jsonb not null default '[]'::jsonb,
  last_post_at  timestamptz,
  -- {audience, authority, alignment, engagement, distribution}, each 0 to
  -- 100; score is their weighted total (35/25/20/10/10).
  scores        jsonb,
  score         integer,
  -- educator | coach | community | creator_economy | course
  segment       text,
  reason        text,
  -- What their content teaches, for the first email ("your content on ...").
  topic         text,
  skip_reason   text,
  outbox_id     uuid,
  -- What this person cost: provider credits and Claude, in US dollars.
  credits       numeric not null default 0,
  ai_cost_usd   numeric not null default 0,
  decided_by    text,
  found_at      timestamptz not null default now(),
  enriched_at   timestamptz,
  qualified_at  timestamptz,
  enrolled_at   timestamptz,
  updated_at    timestamptz not null default now()
);

create unique index if not exists strategic_partner_candidates_handle_key on public.strategic_partner_candidates (handle);
create index if not exists strategic_partner_candidates_status_idx on public.strategic_partner_candidates (status, updated_at desc);
create index if not exists strategic_partner_candidates_score_idx on public.strategic_partner_candidates (score desc) where status = 'qualified';

alter table public.strategic_partner_candidates enable row level security;

-- Provider credits spent per day, so a day never goes over its number.
create table if not exists public.strategic_partner_spend (
  day        date primary key,
  credits    numeric not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.strategic_partner_spend enable row level security;

-- Its own run, on the hour through the working day. The endpoint does nothing
-- while the team's switch (prospector_settings.partner_pipeline) is off.
create or replace function public.run_strategic_partners() returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  secret text;
begin
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'ops_cron_secret';
  if secret is null then
    raise exception 'ops_cron_secret is not in the vault';
  end if;
  return net.http_get(
    url := 'https://linkable-ops.vercel.app/api/cron/strategic-partners',
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret),
    timeout_milliseconds := 60000
  );
end $$;

revoke all on function public.run_strategic_partners() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'strategic-partners';
select cron.schedule('strategic-partners', '30 7-16 * * 1-5', 'select public.run_strategic_partners()');
