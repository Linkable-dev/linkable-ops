-- "Direct brand acquisition via DMs" (Pillar 4 of the founder's board, Dec
-- 2026): the Instagram DM queue grows into the whole flow. A first DM, one
-- follow-up after 5 to 7 days, a private sign-up link for a brand that
-- answers (30 days of complimentary access, made by the main app), then help
-- launching, an optional call at day 15 and a follow-up at day 25, each
-- drafted for a person to send. server/lib/instagram-dm-after.js,
-- server/lib/brandInvites.js, server/lib/instagram-dm-queue.js.
--
-- Nothing here sends anything. Everything new is behind team settings
-- (prospector_settings: dm_offer_complimentary, dm_private_invites,
-- dm_after_signup), all off until somebody turns them on.

alter table public.prospector_leads
  -- Ops-owned. Whether the first message was written with the offer of
  -- complimentary access (the dm_offer_complimentary setting at the time).
  -- A draft written under the other setting is stale and is written again.
  add column if not exists dm_offer              boolean,

  -- Ops-owned. The brand account in the main app (users.id) that the
  -- conversion was matched to, and "they said no".
  add column if not exists converted_user_id     text,
  add column if not exists dm_declined_at        timestamptz,

  -- Ops-owned. The brand's private sign-up link. The main app keeps only a
  -- hash of it, so the link itself lives here. `dm_invite_status`: live,
  -- opened, claimed (used: the brand signed up), expired, revoked (cancelled
  -- by the team). `dm_invite_target` is the app it was made on (prod, or dev
  -- when somebody tried it there).
  add column if not exists dm_invite_url         text,
  add column if not exists dm_invite_created_at  timestamptz,
  add column if not exists dm_invite_expires_at  timestamptz,
  add column if not exists dm_invite_by          text,
  add column if not exists dm_invite_sent_at     timestamptz,
  add column if not exists dm_invite_opened_at   timestamptz,
  add column if not exists dm_invite_open_count  integer not null default 0,
  add column if not exists dm_invite_claimed_at  timestamptz,
  add column if not exists dm_invite_user_id     text,
  add column if not exists dm_invite_status      text,
  add column if not exists dm_invite_checked_at  timestamptz,
  add column if not exists dm_invite_target      text,

  -- Ops-owned. The one call a brand may be offered (the day 15 check-in),
  -- and what a person marked about it: nothing reads the calendar.
  add column if not exists dm_call_offered_at    timestamptz,
  add column if not exists dm_call_booked_at     timestamptz,
  add column if not exists dm_call_declined_at   timestamptz,
  add column if not exists dm_call_marked_by     text,

  -- Ops-owned. What the main app said the brand had done when it was last
  -- read (store, campaigns, creators, sample orders, sales, plan), for the
  -- results and for when the app cannot be read.
  add column if not exists dm_progress           jsonb,
  add column if not exists dm_progress_at        timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'prospector_leads_dm_invite_status_check') then
    alter table public.prospector_leads add constraint prospector_leads_dm_invite_status_check
      check (dm_invite_status is null or dm_invite_status in ('live', 'opened', 'claimed', 'expired', 'revoked'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'prospector_leads_dm_invite_target_check') then
    alter table public.prospector_leads add constraint prospector_leads_dm_invite_target_check
      check (dm_invite_target is null or dm_invite_target in ('prod', 'dev'));
  end if;
end $$;

create index if not exists idx_prospector_leads_dm_sent_at on public.prospector_leads (dm_sent_at) where dm_sent_at is not null;
create index if not exists idx_prospector_leads_converted_at on public.prospector_leads (converted_at desc) where converted_at is not null;
create index if not exists idx_prospector_leads_dm_invite_status on public.prospector_leads (dm_invite_status, dm_invite_checked_at) where dm_invite_status is not null;

-- One row per brand and step, ever: a step is drafted, then sent by a person
-- or skipped, and never offered twice.
--   guidance_1    no live campaign two days after sign-up
--   guidance_2    still none at day 7 (the second and last nudge)
--   campaign_live the first campaign is live: one congratulation
--   checkin       day 15 to 20: the optional 20-minute call
--   conversion    day 25 until the access ends
create table if not exists public.prospector_dm_steps (
  id          uuid primary key default gen_random_uuid(),
  lead_id     bigint not null references public.prospector_leads(id) on delete cascade,
  step        text not null check (step in ('guidance_1', 'guidance_2', 'campaign_live', 'checkin', 'conversion')),
  due_at      timestamptz,
  text        text,
  language    text,
  drafted_at  timestamptz,
  sent_at     timestamptz,
  sent_by     text,
  skipped_at  timestamptz,
  -- What the draft was written from: the brand's progress as read then.
  facts       jsonb,
  ai_cost_usd numeric not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (lead_id, step)
);

create index if not exists prospector_dm_steps_lead_idx on public.prospector_dm_steps (lead_id);

alter table public.prospector_dm_steps enable row level security;

-- Its own run, at a quarter past the hour of the working day: how far the
-- private links got, who signed up and what they did since, which step is
-- due, and a few of the missing messages. It does nothing while both
-- dm_private_invites and dm_after_signup are off.
select cron.unschedule(jobid) from cron.job where jobname = 'instagram-dm-after';
select cron.schedule('instagram-dm-after', '15 8-17 * * 1-5', $$select public.run_ops_cron('instagram-dm-after')$$);
