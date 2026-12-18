-- The weekly Brand Newsletter ("Brand Newsletter: Campaign Brief", Federico,
-- 15 Dec 2026; server/lib/brand-newsletter.js). One email every Thursday to
-- brands: two or three of the week's blog articles and, when there are any,
-- what is new at Linkable. Written by Claude on Tuesday, approved by a person,
-- sent on Thursday. Everything is off until the team switch
-- (prospector_settings.brand_newsletter) is turned on.

-- One row per address, ever: the centralised audience. Addresses are kept in
-- lower case.
--   source: acquisition (finished one of our outreach sequences), organic
--     (the website's sign-up form), linkable (a registered brand).
--   status: subscribed, or why not: unsubscribed (their link, or removed by
--     the team), bounced, complained (marked as spam), disengaged (opened
--     none of the last N editions).
--   lifecycle: unregistered | inactive | free | paying | former, as last
--     worked out. Worked out again at every send.
create table if not exists public.brand_newsletter_subscribers (
  id              uuid primary key default gen_random_uuid(),
  email           text not null,
  source          text not null check (source in ('acquisition', 'organic', 'linkable')),
  -- The outreach sequence they finished, or the website page they signed up on.
  source_detail   text,
  status          text not null default 'subscribed'
                  check (status in ('subscribed', 'unsubscribed', 'bounced', 'complained', 'disengaged')),
  status_reason   text,
  -- When the status last changed, for the weekly net growth.
  status_at       timestamptz,
  unsub_token     text not null default replace(gen_random_uuid()::text, '-', ''),
  brand_user_id   uuid,
  brand_name      text,
  first_name      text,
  country         text,
  category        text,
  lifecycle       text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unsubscribed_at timestamptz,
  last_sent_at    timestamptz,
  sends           integer not null default 0,
  last_opened_at  timestamptz,
  last_clicked_at timestamptz,
  -- Editions in a row they got and did not open.
  unopened_streak integer not null default 0
);

create unique index if not exists brand_newsletter_subscribers_email_key on public.brand_newsletter_subscribers (lower(email));
create unique index if not exists brand_newsletter_subscribers_token_key on public.brand_newsletter_subscribers (unsub_token);
create index if not exists brand_newsletter_subscribers_status_idx on public.brand_newsletter_subscribers (status, created_at);

alter table public.brand_newsletter_subscribers enable row level security;

-- One edition per ISO week (the week of its Thursday, e.g. 2026-W52).
--   status: draft (written, waiting for a person) -> approved -> sending ->
--     sent; or skipped (nothing was published, or a person skipped it).
--   articles: [{slug, title, summary, url, image}]
--   updates:  [{id, title, summary, url}]
create table if not exists public.brand_newsletter_editions (
  id                 uuid primary key default gen_random_uuid(),
  period             text not null unique,
  send_on            date not null,
  status             text not null default 'draft'
                     check (status in ('draft', 'approved', 'sending', 'sent', 'skipped')),
  subject            text,
  preview            text,
  intro              text,
  articles           jsonb not null default '[]'::jsonb,
  updates            jsonb not null default '[]'::jsonb,
  -- Why it was skipped or stopped, or what the writer chose.
  note               text,
  ai_cost_usd        numeric not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  edited_by          text,
  approved_by        text,
  approved_at        timestamptz,
  sending_started_at timestamptz,
  sent_at            timestamptz
);

alter table public.brand_newsletter_editions enable row level security;

-- One row per edition and person. The row is made BEFORE the email leaves
-- (the unique key is what stops two overlapping runs from writing twice).
-- sent_at is set when the mail service took it; failed_at when it did not,
-- and the next run tries again, three times at most (attempts).
create table if not exists public.brand_newsletter_sends (
  id              uuid primary key default gen_random_uuid(),
  edition_id      uuid not null references public.brand_newsletter_editions (id) on delete cascade,
  subscriber_id   uuid not null references public.brand_newsletter_subscribers (id) on delete cascade,
  to_email        text not null,
  lifecycle       text,
  resend_id       text unique,
  attempts        integer not null default 1,
  error           text,
  created_at      timestamptz not null default now(),
  sent_at         timestamptz,
  failed_at       timestamptz,
  delivered_at    timestamptz,
  bounced_at      timestamptz,
  bounce_reason   text,
  complained_at   timestamptz,
  opened_at       timestamptz,
  opens           integer not null default 0,
  clicked_at      timestamptz,
  clicks          integer not null default 0,
  -- Which links they clicked (the utm_content of each: article-1, book-call ...).
  clicked_slots   text[] not null default '{}',
  -- Set when they unsubscribed after this edition, for its unsubscribe rate.
  unsubscribed_at timestamptz,
  unique (edition_id, subscriber_id)
);

create index if not exists brand_newsletter_sends_resend_idx on public.brand_newsletter_sends (resend_id);
create index if not exists brand_newsletter_sends_subscriber_idx on public.brand_newsletter_sends (subscriber_id, created_at desc);

alter table public.brand_newsletter_sends enable row level security;

-- What is behind "What's new at Linkable": product updates the team writes
-- and publishes. Only published ones are ever put in a newsletter.
create table if not exists public.product_updates (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  summary      text not null default '',
  url          text not null default 'https://www.linkable.link/whats-new',
  published_on date,
  status       text not null default 'draft' check (status in ('draft', 'published')),
  created_by   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists product_updates_published_idx on public.product_updates (published_on desc) where status = 'published';

alter table public.product_updates enable row level security;

-- Tuesday 08:10 UTC: bring the audience up to date and write Thursday's
-- edition, which leaves two days to approve it. Wednesday and Thursday the
-- same call brings the audience up to date again and writes nothing when the
-- edition is already there.
select cron.unschedule(jobid) from cron.job where jobname = 'brand-newsletter-prepare';
select cron.schedule('brand-newsletter-prepare', '10 8 * * 2-4', $$select public.run_ops_cron('brand-newsletter-prepare')$$);
-- Thursdays, every five minutes from 09:00 to 16:55 UTC: the approved edition
-- goes out in batches until everyone has it. Does nothing while the switch is
-- off or nobody approved the edition.
select cron.unschedule(jobid) from cron.job where jobname = 'brand-newsletter-send';
select cron.schedule('brand-newsletter-send', '*/5 9-16 * * 4', $$select public.run_ops_cron('brand-newsletter-send')$$);
