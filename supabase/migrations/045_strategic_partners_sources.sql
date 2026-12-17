-- Strategic partners, second part ("Pillar 1: Creator Partners", 16 Dec 2026):
-- people found outside Instagram, the pages where a partner has put their
-- link, what partners tell us, what it all costs, and rounds of the sender
-- of their own.

-- Where a person was found. "web" is a community, course, newsletter or site
-- found by research (lib/partner-web.js); its handle is the page's address
-- without the scheme, and source_url the page itself.
alter table public.strategic_partner_candidates
  add column if not exists platform text not null default 'instagram'
    check (platform in ('instagram', 'tiktok', 'youtube', 'web')),
  add column if not exists source_url text;

-- The same handle can be two people on two platforms.
drop index if exists public.strategic_partner_candidates_handle_key;
create unique index if not exists strategic_partner_candidates_platform_handle_key
  on public.strategic_partner_candidates (platform, handle);

-- What Claude cost that day, in US dollars, beside the provider's credits.
alter table public.strategic_partner_spend
  add column if not exists ai_usd numeric not null default 0;

-- Pages watched for a partner's link (lib/partner-placements.js). kind
-- "page" is a page we can read ourselves (a link-in-bio page, their site);
-- "profile" is their social profile, read through the provider once a month
-- (0.2 credits). A placement counts while the link was there at the last look.
create table if not exists public.strategic_partner_placements (
  id              uuid primary key default gen_random_uuid(),
  user_id         text not null,   -- the partner's id in the main app
  email           text,
  kind            text not null default 'page' check (kind in ('page', 'profile')),
  url             text not null,
  platform        text,
  handle          text,
  added_by        text not null default 'auto',
  first_seen_at   timestamptz,
  last_seen_at    timestamptz,
  last_checked_at timestamptz,
  checks          integer not null default 0,
  note            text,
  created_at      timestamptz not null default now()
);

create unique index if not exists strategic_partner_placements_user_url_key
  on public.strategic_partner_placements (user_id, url);
create index if not exists strategic_partner_placements_checked_idx
  on public.strategic_partner_placements (last_checked_at nulls first);

alter table public.strategic_partner_placements enable row level security;

-- What partners answer to "How is pitching going?", sorted by what it is
-- about for the people building Pitch (lib/partner-feedback.js).
create table if not exists public.strategic_partner_feedback (
  id          uuid primary key default gen_random_uuid(),
  user_id     text,
  email       text not null,
  message_id  text,
  received_at timestamptz not null default now(),
  text        text not null,
  category    text,
  sentiment   text check (sentiment in ('positive', 'mixed', 'negative')),
  summary     text,
  ai_cost_usd numeric not null default 0
);

create unique index if not exists strategic_partner_feedback_message_key
  on public.strategic_partner_feedback (message_id) where message_id is not null;
create index if not exists strategic_partner_feedback_category_idx
  on public.strategic_partner_feedback (category, received_at desc);

alter table public.strategic_partner_feedback enable row level security;

-- One caller for the timers below: the path under /api/cron/.
create or replace function public.run_ops_cron(path text) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  secret text;
begin
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'ops_cron_secret';
  if secret is null then
    raise exception 'ops_cron_secret is not in the vault';
  end if;
  return net.http_get(
    url := 'https://linkable-ops.vercel.app/api/cron/' || path,
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret),
    timeout_milliseconds := 60000
  );
end $$;

revoke all on function public.run_ops_cron(text) from public, anon, authenticated;

-- Partner emails leave in rounds of their own, between the other rounds
-- (PARTNER_LANE in lib/direct-outreach.js). Nothing leaves while nobody is
-- enrolled, and enrolling is behind the team's switches.
select cron.unschedule(jobid) from cron.job where jobname = 'partner-outreach';
select cron.schedule('partner-outreach', '10 10,12,14,16 * * 1-5', $$select public.run_ops_cron('partner-outreach')$$);

-- Web research (once a day, behind its own switch), the addresses of the
-- people it found, and the look at partners' pages.
select cron.unschedule(jobid) from cron.job where jobname = 'partner-extras';
select cron.schedule('partner-extras', '50 7-16 * * 1-5', $$select public.run_ops_cron('partner-extras')$$);
