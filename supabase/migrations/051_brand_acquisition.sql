-- The Brand Acquisition Sequence ("Brand Acquisition: 6-touchpoint sequence",
-- Federico, 15 Dec 2026; server/lib/brand-acquisition.js). Brands that
-- creators pitched through Linkable, and that neither registered nor are in
-- a live conversation, get six emails from the team over 30 days (days 1, 4,
-- 8, 14, 21 and 30), starting five days after the creators' own outreach to
-- them has ended. Our own sender sends them with the wording
-- "brand_acquisition" (prospector_outbox). Everything is off until the team
-- switches (prospector_settings.brand_acquisition and
-- brand_acquisition_auto_send) are turned on.

-- One row per brand, ever: the once-per-brand ledger, and the page's list.
-- A brand never enters twice however many creators pitch it, and two brand
-- rows of the main app on the same domain count as one.
--   status: waiting  (looked at, not started: `reason` says what it is
--                     waiting for; with `analysis` set it is ready and waits
--                     for sending to be turned on or for the day's room)
--           enrolled (handed to the sender: `outbox_id`)
--           skipped  (never to be written to: by the team, or because
--                     another sequence already wrote to the address)
--           done     (all six emails sent, or the brand registered)
--           stopped  (they replied, booked a call, asked us to stop, the
--                     address stopped working, or the app says to stop)
create table if not exists public.brand_acquisition_brands (
  id                  uuid primary key default gen_random_uuid(),
  -- pitch_brands.id in the main app.
  pitch_brand_id      uuid not null unique,
  -- The registrable domain (glow.co.uk), '' when the brand has none.
  domain              text not null default '',
  brand_name          text,
  to_email            text,
  contact_name        text,
  category            text,
  country             text,
  status              text not null default 'waiting'
                      check (status in ('waiting', 'enrolled', 'skipped', 'done', 'stopped')),
  -- A plain sentence for waiting, skipped and stopped.
  reason              text,
  outbox_id           uuid,
  -- The words written for this brand: creatorType, specificProduct,
  -- industry and the subjects of emails 1, 3, 5 and 6.
  analysis            jsonb,
  -- The three creators of email 2: [{handle, followers, category, note}].
  creators            jsonb,
  -- The key of the case study in email 4 (server/lib/case-studies.js).
  case_study          text,
  ai_cost_usd         numeric not null default 0,
  -- How many pitches creators made to this brand. Kept for analysis only:
  -- how the earlier pitches did decides nothing.
  pitches_count       integer,
  last_pitch_ended_at timestamptz,
  enrolled_at         timestamptz,
  -- "They booked a call", marked by a person: nothing we can read says so.
  booked_at           timestamptz,
  decided_by          text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create unique index if not exists brand_acquisition_brands_domain_key on public.brand_acquisition_brands (lower(domain)) where domain <> '';
create index if not exists brand_acquisition_brands_status_idx on public.brand_acquisition_brands (status, updated_at desc);
create index if not exists brand_acquisition_brands_outbox_idx on public.brand_acquisition_brands (outbox_id) where outbox_id is not null;

alter table public.brand_acquisition_brands enable row level security;

-- What Claude cost per day (the brand analysis and the suggested replies),
-- so a day never goes over its number.
create table if not exists public.brand_acquisition_spend (
  day        date primary key,
  ai_usd     numeric not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.brand_acquisition_spend enable row level security;

-- The answer suggested to the founder for a reply to this sequence. Never
-- sent by itself (founder-led replies).
alter table public.prospector_outbox add column if not exists suggested_reply text;

-- Its own run, at twenty-five past the hour of the working day (find the
-- brands that may start, analyse a few, enrol them), and its own rounds of
-- the sender at ten to the hour. Both do nothing while the team's switches
-- are off.
select cron.unschedule(jobid) from cron.job where jobname = 'brand-acquisition';
select cron.schedule('brand-acquisition', '25 7-16 * * 1-5', $$select public.run_ops_cron('brand-acquisition')$$);
select cron.unschedule(jobid) from cron.job where jobname = 'brand-acquisition-outreach';
select cron.schedule('brand-acquisition-outreach', '50 9,11,13,15 * * 1-5', $$select public.run_ops_cron('brand-acquisition-outreach')$$);
