-- Founder names found on the web for brands the UK register cannot name
-- (server/lib/founder-names.js). Kept apart from founder_name, which the
-- prospector worker overwrites on every push.
alter table public.prospector_leads
  add column if not exists founder_found_first text,
  add column if not exists founder_found_last text,
  add column if not exists founder_found_source text,
  add column if not exists founder_searched_at timestamptz;
