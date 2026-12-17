// Brand matching numbers: the performance tracking of Federico's "AI Brand
// Matching: Product Brief" (15 Dec 2026), section 13, read from the main
// app's database. Read-only: nothing here writes anywhere.
//
// The eleven KPIs of the brief, over the last 7, 30 or 90 days, split by the
// creator's first category and her country where that says something. A KPI
// the app does not record is shown as "Not recorded yet" with what is
// missing: nothing here is estimated.
//
// What the app records, and where (service-grpc):
//   - who can be shown a category row: Discover's own rule for a brand
//     (creator_discover.go discoverBrandWhere and categoryRefs), which the
//     supply job counts the same way (brand_supply.go supplyCellAvailable);
//   - a sent pitch, its reply and its collaboration: pitches.sent_at,
//     replied_at, accepted_at; Auto Pitch: pitches.auto_pitch;
//   - the weekly email (CE31) and its clicks: pitch_suggestions, one row per
//     brand shown, opened_at when she opened that brand from the email
//     (the links carry ?from=ce31.<week>);
//   - Discover opened: creator_discover_visits (one row per creator, the
//     last time). Which row or card a pitch started from is not recorded;
//   - Pitch Pro: creator_plans; a pitched brand that signed up:
//     pitches.brand_user_id.

import { cloudSqlQuery } from "./cloudsql.js";
import { COUNTRY_CODES } from "./country-codes.js";

export const PERIODS = [7, 30, 90];
export const DEFAULT_PERIOD = 30;

// The brief's number of brands per category and market, and the fewest
// brands a category row shows with (discoverMinCards).
export const SUPPLY_TARGET = 24;
export const ROW_MIN = 4;
// A creator gets a row for her first five categories (matchCategoryRows).
export const CATEGORY_ROWS = 5;

// The brief's eight categories (section 3), in its order.
export const CATEGORIES = [
  ["BEAUTY_SKINCARE", "Beauty & Skincare"], ["HEALTH_WELLNESS", "Health & Wellness"],
  ["FASHION_ACCESSORIES", "Fashion & Accessories"], ["FITNESS_SPORTS", "Fitness & Sports"],
  ["FOOD_BEVERAGE", "Food & Drink"], ["HOME_LIVING", "Home & Living"], ["PETS", "Pets"],
  ["BABY_PARENTING", "Baby & Parenting"], ["OTHER", "Other or none"],
];
export const COUNTRIES = [["UK", "UK"], ["US", "US"], ["OTHER", "Other"]];
// The markets the supply job keeps in stock (brandSupplyMarkets).
export const MARKETS = [["GB", "UK"], ["US", "US"]];

const CATEGORY_KEYS = CATEGORIES.slice(0, 8).map(([k]) => k);
const SWITCHES = ["brand_matching", "brand_supply", "pitch_brand_quality_check"];

// ------------------------------------------------------------ the maths --

/** The period asked for, in days: 7, 30 or 90; anything else is 30. Pure. */
export function parsePeriod(value) {
  const n = Number.parseInt(value, 10);
  return PERIODS.includes(n) ? n : DEFAULT_PERIOD;
}

/** When the period starts. Pure. */
export function periodStart(days, now = new Date()) {
  return new Date(now.getTime() - days * 86400000);
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round1 = (n) => Math.round(n * 10) / 10;

/** a of b as a percentage with one decimal; nothing to divide by: null. Pure. */
export function pct(a, b) {
  return num(b) > 0 ? round1((num(a) / num(b)) * 100) : null;
}

/** a for each b, one decimal; nothing to divide by: null. Pure. */
export function each(a, b) {
  return num(b) > 0 ? round1(num(a) / num(b)) : null;
}

// How a KPI's number is worked out from one counted row. Each gives the
// number, its unit, and the counts behind it in words.
export const MEASURES = {
  coverage: (r) => ({ value: pct(r.covered, r.creators), unit: "percent", detail: `${num(r.covered)} of ${num(r.creators)} creators` }),
  discover_to_pitch: (r) => ({ value: pct(r.pitched, r.visitors), unit: "percent", detail: `${num(r.pitched)} of ${num(r.visitors)} creators who opened Discover` }),
  time_to_first_pitch: (r) => ({
    value: r.median_days == null ? null : round1(Math.max(0, num(r.median_days))), unit: "days",
    detail: `${num(r.pitched)} of ${num(r.signed_up)} new creators have sent a pitch`,
  }),
  email_click_rate: (r) => ({ value: pct(r.clicked, r.emailed), unit: "percent", detail: `${num(r.clicked)} of ${num(r.emailed)} emails` }),
  pitches_per_creator: (r) => ({ value: each(r.pitches, r.senders), unit: "each", detail: `${num(r.pitches)} pitches from ${num(r.senders)} creators` }),
  reply_rate: (r) => ({ value: pct(r.replied, r.pitches), unit: "percent", detail: `${num(r.replied)} of ${num(r.pitches)} pitches` }),
  collaborations: (r) => ({ value: num(r.collaborations), unit: "count", detail: "" }),
  pro_conversions: (r) => ({ value: num(r.started), unit: "count", detail: `${num(r.paying)} paying now` }),
  brands_registered: (r) => ({ value: num(r.registered), unit: "count", detail: "" }),
  brands_paid: (r) => ({ value: num(r.paid), unit: "count", detail: `of ${num(r.registered)} that signed up` }),
};

// The brief's eleven KPIs (section 13), in its order, with its objective and
// what the number here means, in one line.
export const KPIS = [
  { key: "coverage", label: "Creators receiving relevant matches", objective: "Matching coverage", when: "now",
    meaning: `Creators who finished signing up and have at least one category row to see: ${ROW_MIN} or more brands in one of their categories, in their country.` },
  { key: "collection_engagement", label: "Category collection engagement", objective: "Discovery relevance" },
  { key: "discover_to_pitch", label: "Discover-to-pitch conversion", objective: "Recommendation effectiveness",
    meaning: "Of the creators who opened Discover in the period, those who sent a pitch in it. Auto Pitch is left out." },
  { key: "time_to_first_pitch", label: "Time to first pitch", objective: "Creator activation",
    meaning: "Days from finishing sign-up to the first pitch sent, for creators who signed up in the period. The middle value." },
  { key: "email_click_rate", label: "Weekly email click-through rate", objective: "Email relevance",
    meaning: "Weekly brand emails sent in the period where the creator opened a brand from it with Pitch this brand." },
  { key: "pitches_per_creator", label: "Pitches sent per creator", objective: "Product engagement",
    meaning: "Pitches sent in the period, for each creator who sent at least one. Auto Pitch is counted." },
  { key: "reply_rate", label: "Brand reply rate", objective: "Brand and pitch quality",
    meaning: "Pitches sent in the period that the brand has answered." },
  { key: "collaborations", label: "Collaborations started", objective: "Creator success",
    meaning: "Pitches a brand accepted in the period." },
  { key: "pro_conversions", label: "Pitch Pro conversions", objective: "Creator monetisation",
    meaning: "Creators who started a Pitch Pro subscription in the period. Pitch Pro given for free is left out." },
  { key: "brands_registered", label: "External brands registered", objective: "Brand acquisition", split: false,
    meaning: "Brands that signed up on Linkable in the period after a creator pitched them." },
  { key: "brands_paid", label: "External brands converted to paid", objective: "Brand monetisation", split: false,
    meaning: "Of those brands, the ones on a paid plan now with their trial over." },
];

// What the app does not record, per KPI, in one sentence.
export const NOT_RECORDED = {
  collection_engagement:
    "The app does not record which Discover row a creator looks at, or the brand cards and View all she opens. Only the last time she opened Discover is kept.",
};
// What a measured KPI leaves out because the app does not record it.
export const CAVEATS = {
  discover_to_pitch: "The row or card a pitch started from is not recorded, so a pitch started from the search counts too.",
  email_click_rate: "Clicks on Discover more brands are not recorded.",
};

const UNREADABLE = "These numbers could not be read just now.";

/** A KPI the app does not record: its row says what is missing. Pure. */
export function notRecordedRow(kpi, missing = NOT_RECORDED[kpi.key]) {
  return {
    key: kpi.key, label: kpi.label, objective: kpi.objective, recorded: false,
    value: null, unit: "", detail: "", meaning: "Not recorded yet", missing: missing || "The app does not record this yet.",
    by_category: [], by_country: [],
  };
}

/** Counted rows (one for all, one per category, one per country) by what
 *  they are. Each row says what it is grouped by: g_category and g_country
 *  are 1 when that column is not part of the row. Pure. */
export function splitRows(rows) {
  const out = { all: null, category: new Map(), country: new Map() };
  for (const r of rows || []) {
    const noCategory = num(r.g_category) === 1;
    const noCountry = num(r.g_country) === 1;
    if (noCategory && noCountry) out.all = r;
    else if (noCountry) out.category.set(String(r.category || "OTHER"), r);
    else if (noCategory) out.country.set(String(r.country || "OTHER"), r);
  }
  return out;
}

/** A measured KPI: its number for everyone, by category and by country.
 *  A group with no row counts as nothing (zeros). Pure. */
export function measuredRow(kpi, rows, measure = MEASURES[kpi.key]) {
  const split = splitRows(rows);
  const line = (list, found) => list.map(([key, label]) => ({ key, label, ...measure(found.get(key) || {}) }));
  const splits = kpi.split !== false;
  return {
    key: kpi.key, label: kpi.label, objective: kpi.objective, recorded: true, when: kpi.when || "period",
    ...measure(split.all || {}), meaning: kpi.meaning, caveat: CAVEATS[kpi.key] || "",
    by_category: splits ? line(CATEGORIES, split.category) : [],
    by_country: splits ? line(COUNTRIES, split.country) : [],
  };
}

/** A KPI whose numbers could not be read: said plainly, no number. Pure. */
export function unreadRow(kpi) {
  return {
    key: kpi.key, label: kpi.label, objective: kpi.objective, recorded: true, when: kpi.when || "period",
    value: null, unit: "", detail: "", meaning: kpi.meaning, caveat: "", error: UNREADABLE, by_category: [], by_country: [],
  };
}

/** Brands a creator can be shown per category and market, against the
 *  brief's 24: one line per category, a cell per market. Pure. */
export function supplyGrid(rows) {
  const found = new Map((rows || []).map((r) => [`${r.category}|${r.country}`, r]));
  return CATEGORIES.slice(0, 8).map(([key, label]) => ({
    key, label,
    cells: MARKETS.map(([code, market]) => {
      const r = found.get(`${key}|${code}`) || {};
      const available = num(r.available);
      return {
        market, available, waiting: num(r.waiting), creators: num(r.creators),
        short: Math.max(0, SUPPLY_TARGET - available), shows: available >= ROW_MIN,
      };
    }),
  }));
}

/** One run of the supply job as the page lists it. Pure. */
export function supplyRunRow(r) {
  const category = CATEGORIES.find(([k]) => k === r.category);
  const market = MARKETS.find(([code]) => code === r.country);
  return {
    at: r.started_at, category: category ? category[1] : String(r.category || ""), market: market ? market[1] : String(r.country || ""),
    source: String(r.source || ""), available: num(r.available), wanted: num(r.wanted),
    found: num(r.found), kept: num(r.kept), note: String(r.note || ""),
  };
}

/** A table the app has not made yet (Postgres 42P01). Pure. */
export function tableMissing(err) {
  return err?.code === "42P01" || /relation .* does not exist/i.test(String(err?.message || ""));
}

// ------------------------------------------------------------- the SQL --
//
// Every query reads the main app's database and counts there. $1 is the
// start of the period wherever a period applies.

// A creator's country as an ISO code, the way the app reads it
// (countryCodeOf, then upperCountry): two letters as they are, else the
// country's name, alone or after a town ("London, United Kingdom"). `names`
// is the parameter holding the names as JSON.
const countryOf = (column, names) => `(case when length(trim(coalesce(${column}, ''))) = 2 then upper(trim(${column}))
    else coalesce(${names}::jsonb ->> trim(coalesce(${column}, '')),
                  ${names}::jsonb ->> trim(substring(coalesce(${column}, '') from '([^,]*,[^,]*)$')),
                  ${names}::jsonb ->> trim(regexp_replace(coalesce(${column}, ''), '^.*,', '')), '') end)`;
const creatorCountry = (names) => `(select case x.code when 'UK' then 'GB' else x.code end
    from (select coalesce(nullif(${countryOf("i.location_country", names)}, ''), ${countryOf("i.country", names)}) as code) x)`;

// Her categories as brand category keys, in her order (brandFitCategories):
// "A | B" split, the two keys from before September 2026 as what they stood
// for, never OTHER.
const CATEGORY_LIST = `unnest(string_to_array(coalesce(i.niche, ''), '|')) with ordinality n(raw, ord)
    cross join lateral unnest(case upper(trim(n.raw))
        when 'FASHION' then array['FASHION_ACCESSORIES', 'BEAUTY_SKINCARE']
        when 'HEALTH' then array['HEALTH_WELLNESS', 'FITNESS_SPORTS']
        else array[upper(trim(n.raw))] end) with ordinality k(category, sub)`;

// Every creator with the two things the numbers are split by: her first
// category (one of the brief's eight, else OTHER) and UK, US or OTHER.
const dims = (categories = "$2", names = "$3") => `dims as (
    select u.id, u.status, u.deleted, coalesce(u.signup_completed_at, u.created) as joined,
           coalesce((select case when k.category = any(${categories}::text[]) then k.category else 'OTHER' end
                       from ${CATEGORY_LIST}
                      where k.category not in ('', 'OTHER') order by n.ord, k.sub limit 1), 'OTHER') as category,
           case ${creatorCountry(names)} when 'GB' then 'UK' when 'US' then 'US' else 'OTHER' end as country
      from users u
      join influencers i on i.user_id = u.id and i.deleted = '-infinity'
     where u.role = 3)`;
const GROUPS = "grouping(d.category)::int as g_category, grouping(d.country)::int as g_country, d.category, d.country";
const GROUP_BY = "group by grouping sets ((), (d.category), (d.country))";

// A brand a creator who has pitched nobody may be shown on Discover:
// discoverBrandWhere for supplyNobody, written out. Kept in step with
// service-grpc by hand: creator_discover.go, pitch_prepare.go
// (brandPickable, brandIsShopify), pitch_contacts.go
// (pitchBrandNoContactSQL), pitch_brand_quality.go, pitch_signal_photos.go.
const PHOTO = `((coalesce(b.images[1], '') like 'http%' and b.images[1] not like '%solidbackgrounds.com%')
    or coalesce(b.images[1], '') like 'pitch/brands/%' or coalesce(b.images[1], '') like 'pitch/signals/%')`;
const BRAND_ACCOUNTS = `from users u join brands br on br.user_id = u.id and br.deleted = '-infinity'
    where u.deleted = 'infinity' and u.role = 2`;
export const LISTED_BRAND = `
    b.deleted = '-infinity' and b.name <> ''
    and not coalesce(b.linkable_brand_user_id is null and (b.contact_bad_at is not null
          or (b.contact_none_at > current_timestamp - interval '2160 hours'
              and (b.contact_lookup_at is null or b.contact_lookup_version >= 2)
              and b.contact_email = ''
              and not coalesce(lower(b.domain) ~ '^(www\\.)?[a-z0-9-]+(\\.[a-z0-9-]+)+$'
                               and lower(b.domain) !~ '(^|\\.)(myshopify|shopify)\\.com$', false))), false)
    and (b.declined_until is null or b.declined_until < current_timestamp)
    and (b.linkable_brand_user_id is not null or (
          (b.myshopify_domain = '' or b.myshopify_domain not in (select u.shopify_shop ${BRAND_ACCOUNTS} and u.shopify_shop is not null))
          and b.domain not in (select lower(regexp_replace(br.store_website, '^(https?://)?(www\\.)?|/.*$', '', 'g'))
                                 ${BRAND_ACCOUNTS} and br.store_website is not null)))
    and (b.linkable_brand_user_id is null or not exists (
          select 1 from brands lb where lb.user_id = b.linkable_brand_user_id and lb.deleted = '-infinity' and not lb.accept_pitches))
    and (coalesce(b.is_shopify, b.source <> 'creator') or b.source in ('creator', 'web_search'))
    and (not (b.source = 'ugc_call' and b.prospector_lead_id is null and b.linkable_brand_user_id is null) or ${PHOTO})
    and (b.source not in ('creator', 'web_search') or (b.pitched_at is not null and b.quality_status in ('passed', 'approved')))
    and (not (select on_quality from sw) or b.quality_status in ('', 'passed', 'approved'))
    and not b.is_target`;

// 1. Coverage now, and the brands per category and market. $1 the brief's
// categories, $2 the country names, $3 the markets, $4 the fewest brands a
// row shows with, $5 the rows a creator gets.
export const SQL_COVERAGE = `
  with sw as (
    select coalesce(bool_or(enabled) filter (where key = 'pitch_brand_quality_check'), false) as on_quality,
           coalesce(bool_or(enabled) filter (where key = 'brand_matching'), false) as on_matching
      from feature_switches),
  creators as (
    select u.id, coalesce(i.niche, '') as niche, ${creatorCountry("$2")} as country
      from users u
      join influencers i on i.user_id = u.id and i.deleted = '-infinity'
     where u.deleted = 'infinity' and u.role = 3 and u.status = 7),
  ranked as (
    select x.id, x.country, x.category, row_number() over (partition by x.id order by x.pos) as place
      from (select c.id, c.country, k.category, min(n.ord * 10 + k.sub) as pos
              from creators c
              join influencers i on i.user_id = c.id and i.deleted = '-infinity'
             cross join lateral ${CATEGORY_LIST}
             where k.category not in ('', 'OTHER')
             group by c.id, c.country, k.category) x),
  hers as (select id, country, category, place from ranked where place <= $5),
  listed as materialized (
    select b.id, b.category, upper(coalesce(b.country, '')) as country, b.ships_to
      from pitch_brands b
     where ${LISTED_BRAND}),
  cells as (
    select distinct category, country from hers
    union
    select c, m from unnest($1::text[]) c cross join unnest($3::text[]) m),
  stock as (
    select ce.category, ce.country, count(l.id)::int as available
      from cells ce
      left join listed l on l.category = ce.category
           and (ce.country = '' or l.country = ce.country
                or ((select on_matching from sw)
                    and coalesce(l.ships_to && array[ce.country]::text[] or '*' = any(l.ships_to), false)))
     group by ce.category, ce.country),
  waiting as (
    select b.category, upper(coalesce(b.country, '')) as country, count(*)::int as waiting
      from pitch_brands b
     where b.deleted = '-infinity' and b.source = 'supply' and b.quality_status = 'pending'
     group by 1, 2),
  covered as (
    select distinct h.id
      from hers h
      join stock s on s.category = h.category and s.country = h.country
     where s.available >= $4),
  placed as (select category, country, count(*)::int as creators from hers group by 1, 2),
  d as (
    select c.id,
           case when f.category = any($1::text[]) then f.category else 'OTHER' end as category,
           case c.country when 'GB' then 'UK' when 'US' then 'US' else 'OTHER' end as country,
           (v.id is not null) as covered
      from creators c
      left join hers f on f.id = c.id and f.place = 1
      left join covered v on v.id = c.id)
  select 'cell' as kind, 0 as g_category, 0 as g_country, s.category, s.country,
         s.available, coalesce(w.waiting, 0) as waiting,
         coalesce(pl.creators, 0) as creators, 0 as covered
    from stock s
    left join waiting w on w.category = s.category and w.country = s.country
    left join placed pl on pl.category = s.category and pl.country = s.country
   where s.category = any($1::text[]) and s.country = any($3::text[])
  union all
  select 'coverage', grouping(d.category)::int, grouping(d.country)::int, d.category, d.country,
         0, 0, count(*)::int, (count(*) filter (where d.covered))::int
    from d ${GROUP_BY}`;

// 3. Discover to pitch. $1 the period's start, $2 categories, $3 names.
export const SQL_DISCOVER = `
  with ${dims()}
  select ${GROUPS}, count(*)::int as visitors,
         (count(*) filter (where exists (
            select 1 from pitches p
             where p.creator_user_id = v.user_id and p.deleted = '-infinity' and p.sent_at >= $1 and not p.auto_pitch)))::int as pitched
    from creator_discover_visits v
    join dims d on d.id = v.user_id
   where v.last_at >= $1
   ${GROUP_BY}`;

// 4. Time to first pitch, for creators who finished signing up in the period.
export const SQL_FIRST_PITCH = `
  with ${dims()}
  select ${GROUPS}, count(*)::int as signed_up, count(f.at)::int as pitched,
         percentile_cont(0.5) within group (order by extract(epoch from (f.at - d.joined)) / 86400.0)
           filter (where f.at is not null) as median_days
    from dims d
    left join lateral (
      select min(p.sent_at) as at from pitches p
       where p.creator_user_id = d.id and p.deleted = '-infinity' and p.sent_at is not null) f on true
   where d.deleted = 'infinity' and d.status = 7 and d.joined >= $1
   ${GROUP_BY}`;

// 5. The weekly brand email (CE31): one email per creator and week.
export const SQL_EMAIL = `
  with ${dims()},
  emails as (
    select s.creator_user_id, s.period, bool_or(s.opened_at is not null) as clicked
      from pitch_suggestions s
     where s.kind = 'ce31' and s.created >= $1
     group by s.creator_user_id, s.period)
  select ${GROUPS}, count(*)::int as emailed, (count(*) filter (where e.clicked))::int as clicked
    from emails e
    join dims d on d.id = e.creator_user_id
   ${GROUP_BY}`;

// 6, 7 and 8. Pitches sent, answered and accepted.
export const SQL_PITCHES = `
  with ${dims()}
  select ${GROUPS},
         (count(*) filter (where p.sent_at >= $1))::int as pitches,
         (count(distinct p.creator_user_id) filter (where p.sent_at >= $1))::int as senders,
         (count(*) filter (where p.sent_at >= $1 and p.replied_at is not null))::int as replied,
         (count(*) filter (where p.accepted_at >= $1))::int as collaborations
    from pitches p
    join dims d on d.id = p.creator_user_id
   where p.deleted = '-infinity' and (p.sent_at >= $1 or p.accepted_at >= $1)
   ${GROUP_BY}`;

// 9. Pitch Pro subscriptions started in the period (never Pitch Pro given
// for free, which has no subscription, and never one whose first payment
// did not go through).
export const SQL_PRO = `
  with ${dims()}
  select ${GROUPS}, count(distinct c.user_id)::int as started,
         (count(distinct c.user_id) filter (where c.status = 'active'))::int as paying
    from creator_plans c
    join dims d on d.id = c.user_id
   where c.plan = 'pro' and c.stripe_subscription_id is not null and not c.refund_due
     and c.status not in ('incomplete', 'incomplete_expired') and c.created >= $1
   ${GROUP_BY}`;

// 10 and 11. Brands that made an account in the period after a creator
// pitched them, and the ones on a paid plan now with their trial over (the
// app's own rule for a paying brand: recordPitchBrandsPaid).
export const SQL_BRANDS = `
  select count(*)::int as registered,
         (count(*) filter (where coalesce(u.account_id, '') not in ('', 'free_plan', 'shopify_free_plan')
                             and (br.trial_expiration_date is null or br.trial_expiration_date < current_timestamp)))::int as paid
    from users u
    join brands br on br.user_id = u.id and br.deleted = '-infinity'
   where u.deleted = 'infinity' and u.role = 2 and u.created >= $1
     and exists (select 1 from pitches p
                  where p.brand_user_id = u.id and p.deleted = '-infinity' and p.sent_at is not null and p.sent_at < u.created)`;

// The supply job's last runs. The table is made by the app the first time
// the job's code is deployed: it may not be there yet.
export const SQL_SUPPLY_RUNS = `
  select started_at, category, country, source, available, wanted, found, kept, note
    from brand_supply_runs order by started_at desc limit 20`;

export const SQL_SWITCHES = "select key, enabled from feature_switches where key = any($1::text[])";

// ------------------------------------------------------------ the page --

/** Everything the page shows, counted by the database in one go. A part
 *  that cannot be read says so and leaves the others standing. */
export async function summary({ days = DEFAULT_PERIOD, query = cloudSqlQuery, target = "prod", now = new Date() } = {}) {
  const period = parsePeriod(days);
  const since = periodStart(period, now).toISOString();
  const names = JSON.stringify(COUNTRY_CODES);
  const split = [since, CATEGORY_KEYS, names];
  const read = async (name, text, params) => {
    try { return { rows: (await query(text, params, target)).rows }; } catch (err) {
      if (!tableMissing(err)) console.error(`[brand-matching-numbers] ${name}:`, err.message);
      return { error: err };
    }
  };
  const [coverage, discover, firstPitch, email, pitches, pro, brands, runs, switches] = await Promise.all([
    read("coverage", SQL_COVERAGE, [CATEGORY_KEYS, names, MARKETS.map(([code]) => code), ROW_MIN, CATEGORY_ROWS]),
    read("discover", SQL_DISCOVER, split),
    read("first pitch", SQL_FIRST_PITCH, split),
    read("weekly email", SQL_EMAIL, split),
    read("pitches", SQL_PITCHES, split),
    read("pitch pro", SQL_PRO, split),
    read("brands", SQL_BRANDS, [since]),
    read("supply runs", SQL_SUPPLY_RUNS, []),
    read("switches", SQL_SWITCHES, [SWITCHES]),
  ]);

  const from = {
    coverage: coverage.rows && coverage.rows.filter((r) => r.kind === "coverage"),
    discover_to_pitch: discover.rows, time_to_first_pitch: firstPitch.rows, email_click_rate: email.rows,
    pitches_per_creator: pitches.rows, reply_rate: pitches.rows, collaborations: pitches.rows, pro_conversions: pro.rows,
    // One row for everything: no split.
    brands_registered: brands.rows && brands.rows.map((r) => ({ ...r, g_category: 1, g_country: 1 })),
    brands_paid: brands.rows && brands.rows.map((r) => ({ ...r, g_category: 1, g_country: 1 })),
  };
  const kpis = KPIS.map((kpi) => {
    if (!MEASURES[kpi.key]) return notRecordedRow(kpi);
    return from[kpi.key] ? measuredRow(kpi, from[kpi.key]) : unreadRow(kpi);
  });

  const on = Object.fromEntries((switches.rows || []).map((r) => [r.key, !!r.enabled]));
  return {
    period: { days: period, since, options: PERIODS },
    kpis,
    supply: {
      target: SUPPLY_TARGET, row_min: ROW_MIN,
      grid: coverage.rows ? supplyGrid(coverage.rows.filter((r) => r.kind === "cell")) : [],
      error: coverage.rows ? "" : UNREADABLE,
      runs: (runs.rows || []).map(supplyRunRow),
      runs_note: runs.rows ? (runs.rows.length ? "" : "The supply job has not run yet.")
        : tableMissing(runs.error) ? "The supply job has not run yet." : "The supply job’s runs could not be read just now.",
    },
    switches: switches.rows ? { brand_matching: !!on.brand_matching, brand_supply: !!on.brand_supply } : null,
  };
}
