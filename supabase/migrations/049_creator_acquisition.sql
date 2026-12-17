-- Automated creator outreach: pillar 2 of the creator acquisition plan
-- ("Automated Creator Outreach: Campaign Brief", 15 Dec 2026;
-- server/lib/creator-acquisition.js). UGC creators, micro-influencers and
-- content creators in the UK and the US, found on Influencers Club in eight
-- verticals, scored by Claude out of 100 (70 qualifies), and handed to our
-- own sender with the wording "creator_acquisition" (three emails, days 1,
-- 4 and 8).
--
-- status: found (from a search) -> enriched (bio and a confirmed address) or
--   no_email -> qualified or rejected (the five scores) -> enrolled (in
--   prospector_outbox) or skipped (already written to, already on Linkable,
--   in the creator partner campaign, or asked us to stop).

create table if not exists public.creator_acquisition_candidates (
  id            uuid primary key default gen_random_uuid(),
  handle        text not null,
  platform      text not null check (platform in ('instagram', 'tiktok')),
  country       text not null check (country in ('UK', 'US')),
  -- The vertical the search was for, and the keyword it used.
  sought        text,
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
  -- {content, experience, intent, engagement, consistency}, each 0 to 100;
  -- score is their weighted total (30/25/25/10/10).
  scores        jsonb,
  score         integer,
  -- beauty | wellness | fashion | fitness | food | home | pets | baby
  vertical      text,
  -- ugc | influencer | creator
  creator_type  text,
  reason        text,
  -- An earlier collaboration or piece of content, in a few words.
  evidence      text,
  -- The three brands named in their second email.
  brands        jsonb,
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

create unique index if not exists creator_acquisition_candidates_platform_handle_key on public.creator_acquisition_candidates (platform, handle);
create index if not exists creator_acquisition_candidates_status_idx on public.creator_acquisition_candidates (status, updated_at desc);
create index if not exists creator_acquisition_candidates_score_idx on public.creator_acquisition_candidates (score desc) where status = 'qualified';
create index if not exists creator_acquisition_candidates_found_idx on public.creator_acquisition_candidates (found_at) where status = 'found';

alter table public.creator_acquisition_candidates enable row level security;

-- Provider credits and Claude dollars spent per day, so a day never goes
-- over its number.
create table if not exists public.creator_acquisition_spend (
  day        date primary key,
  credits    numeric not null default 0,
  ai_usd     numeric not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.creator_acquisition_spend enable row level security;

-- Its own run, every half hour of the working day, and its own rounds of the
-- sender at twenty to the hour. Both do nothing while the team's switches
-- (prospector_settings.acquisition_pipeline, acquisition_auto_send) are off.
select cron.unschedule(jobid) from cron.job where jobname = 'creator-acquisition';
select cron.schedule('creator-acquisition', '15,45 7-17 * * 1-5', $$select public.run_ops_cron('creator-acquisition')$$);
select cron.unschedule(jobid) from cron.job where jobname = 'creator-acquisition-outreach';
select cron.schedule('creator-acquisition-outreach', '40 9,11,13,15 * * 1-5', $$select public.run_ops_cron('creator-acquisition-outreach')$$);
