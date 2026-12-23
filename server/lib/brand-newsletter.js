// The weekly Brand Newsletter ("Brand Newsletter: Campaign Brief", Federico,
// 15 Dec 2026).
//
// The brief: one email a week, every Thursday, to brands. It carries what the
// website already published that week: two or three blog articles and, when
// there are any, what is new at Linkable. Nothing is written for it but a
// subject line, a short introduction and one line per article. The two
// buttons at the end follow where the brand is with us (not registered, no
// campaign yet, free, paying, left).
//
// In the brief's order:
//   audience  - one list of addresses (brand_newsletter_subscribers): brands
//               that finished one of our outreach sequences, brands registered
//               on Linkable, and people who signed up on the website. One row
//               per address. Anyone who unsubscribed, bounced or complained
//               stays out for good.
//   prepare   - Tuesday 08:10 UTC: the list is brought up to date and Claude
//               writes Thursday's edition from the week's articles and
//               updates. With nothing published, the week is skipped.
//   approve   - a person reads it on the Brand newsletter page, changes what
//               they like and approves it. Nothing is sent without that.
//   send      - Thursday, every five minutes from 09:00 UTC, in batches.
//   numbers   - deliveries, opens, clicks and what the readers went on to do.
//
// Team settings (prospector_settings), all OFF until somebody turns them on:
//   brand_newsletter                  - the whole thing: writing and sending.
//   brand_newsletter_batch            - emails per five-minute run.
//   brand_newsletter_disengaged_after - editions in a row somebody did not
//                                       open before we stop writing to them
//                                       (the brief's "sustained disengagement").

import crypto from "node:crypto";
import { supabase } from "./supabase.js";
import { claudeMessage } from "./anthropic.js";
import { askJson } from "./strategic-partners.js";
import { MAILBOXES, deliver, publicBase } from "./direct-outreach.js";
import { nudgeReplyTo } from "./nudge-mailer.js";
import { sandboxRecipient } from "./outbound-sandbox.js";
import { planState } from "./brand-health.js";

export const SUBS = "brand_newsletter_subscribers";
export const EDITIONS = "brand_newsletter_editions";
export const SENDS = "brand_newsletter_sends";
export const UPDATES = "product_updates";
const SETTINGS = "prospector_settings";
const OUTBOX = "prospector_outbox";
const SUPPRESSIONS = "ai_suppressions";

export const DEFAULTS = {
  brand_newsletter: false,
  brand_newsletter_batch: 80,
  brand_newsletter_disengaged_after: 12,
};
// The most a person can set, so a typo cannot empty the list in one run.
export const LIMITS = { brand_newsletter_batch: 200, brand_newsletter_disengaged_after: 52 };

// One call a week that chooses and writes for every brand we know: the
// careful model's work.
export const NEWSLETTER_MODEL = "claude-opus-5-5";
const NEWSLETTER_PRICE = { in: 4, out: 20 };

export const LIFECYCLES = ["unregistered", "inactive", "free", "paying", "former"];
export const LIFECYCLE_LABELS = {
  unregistered: "Not registered", inactive: "Registered, no campaign yet", free: "Free plan",
  paying: "Paying", former: "Former customer",
};

export const TEXT_LIMITS = { subject: 60, preview: 110, intro: 300, summary: 140, update: 240 };
export const MAX_ARTICLES = 3;
const MAX_UPDATES = 3;
const MAX_ATTEMPTS = 3;
// A run answers inside the 60 seconds it has: no new recipient after this.
const SEND_BUDGET_MS = 45_000;
const DAY = 86_400_000;

export const NOTHING_NOTE = "Nothing was published this week, so no newsletter goes out.";
const REMOVED_BY_TEAM = "removed by the team";
const DEFAULT_SUBJECT = "Your weekly creator marketing insights";
const DEFAULT_INTRO = "The latest strategies, insights and product updates to help you build more successful creator partnerships.";

const APP = "https://app.linkable.link";
const SITE = "https://www.linkable.link";
const BOOK_CALL = "https://calendly.com/federico-linkable/linkable-demo";
export const WHATS_NEW_URL = `${SITE}/whats-new`;
// The landing site's own footer links.
const LINKEDIN = "https://www.linkedin.com/company/joinlinkable/";
const INSTAGRAM = "https://www.instagram.com/linkable.link/";
// Where a registered brand turns its emails on and off in the app.
const APP_PREFERENCES = `${APP}/brands/settings/personal`;
// The same as blog-core.js's CREATOR_CATEGORY. Not imported from there: that
// file loads the whole article writer.
const CREATOR_CATEGORY = "For creators";

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const iso = (d) => new Date(d).toISOString();
const normalEmail = (email) => String(email || "").trim().toLowerCase();
const who = (admin) => admin?.name || admin?.email || null;

// ------------------------------------------------------------------ storage --
//
// Everything below reads and writes through five small calls, so a test can
// hand in a list held in memory. `where` is {column: value}: a value matches
// exactly, an array matches any of its values, null matches "not set".

function matching(q, where = {}) {
  for (const [col, v] of Object.entries(where)) {
    if (v === null) q = q.is(col, null);
    else if (Array.isArray(v)) q = q.in(col, v);
    else q = q.eq(col, v);
  }
  return q;
}

const CHUNK = 100;
const bigList = (where) => Object.entries(where).find(([, v]) => Array.isArray(v) && v.length > CHUNK);
const emptyList = (where) => Object.values(where).some((v) => Array.isArray(v) && v.length === 0);

export const store = {
  async all(table, { where = {}, columns = "*", order = "id" } = {}) {
    if (emptyList(where)) return [];
    const big = bigList(where);
    if (big) {
      const out = [];
      for (let i = 0; i < big[1].length; i += CHUNK) {
        out.push(...await this.all(table, { where: { ...where, [big[0]]: big[1].slice(i, i + CHUNK) }, columns, order }));
      }
      return out;
    }
    const out = [];
    for (let from = 0; from < 200_000; from += 1000) {
      const { data, error } = await matching(supabase.from(table).select(columns), where)
        .order(order, { ascending: true }).range(from, from + 999);
      if (error) throw new Error(error.message);
      out.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return out;
  },

  /** The new row, or null when it already exists (the unique key said no). */
  async insert(table, row) {
    const { data, error } = await supabase.from(table).insert(row).select("*").single();
    if (error?.code === "23505") return null;
    if (error) throw new Error(error.message);
    return data;
  },

  async insertMany(table, rows) {
    let n = 0;
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const { error } = await supabase.from(table).insert(chunk);
      if (!error) { n += chunk.length; continue; }
      // One of them exists already: one at a time, leaving that one out.
      for (const row of chunk) if (await this.insert(table, row)) n += 1;
    }
    return n;
  },

  /** The rows that were changed. */
  async update(table, where, patch) {
    if (emptyList(where)) return [];
    const big = bigList(where);
    if (big) {
      const out = [];
      for (let i = 0; i < big[1].length; i += CHUNK) {
        out.push(...await this.update(table, { ...where, [big[0]]: big[1].slice(i, i + CHUNK) }, patch));
      }
      return out;
    }
    const { data, error } = await matching(supabase.from(table).update(patch), where).select("*");
    if (error) throw new Error(error.message);
    return data || [];
  },

  async remove(table, where) {
    const { error } = await matching(supabase.from(table).delete(), where);
    if (error) throw new Error(error.message);
  },

  /** One page of a long list, and how many there are in all. */
  async page(table, { where = {}, search = null, order = "created_at", from = 0, size = 50 } = {}) {
    let q = matching(supabase.from(table).select("*", { count: "exact" }), where);
    const text = String(search?.text || "").replace(/[,()%*\\]/g, " ").trim();
    if (text) q = q.or(search.columns.map((c) => `${c}.ilike.%${text}%`).join(","));
    const { data, error, count } = await q.order(order, { ascending: false }).range(from, from + size - 1);
    if (error) throw new Error(error.message);
    return { items: data || [], total: count || 0 };
  },
};

// The main app's database. Always production: the newsletter is about real
// brands whichever database the person looking at ops has chosen.
async function appQuery(text, params) {
  const { cloudSqlQuery } = await import("./cloudsql.js");
  return cloudSqlQuery(text, params, "prod");
}

// The same list the app reads before every optional email (email_opt_outs).
async function readOptOuts(emails, query) {
  if (!emails.length) return [];
  const { rows } = await query(
    `SELECT email, lists, source FROM email_opt_outs WHERE email = ANY($1::text[])`, [emails]);
  return rows;
}

// One row per registered brand, with what its lifecycle stage is read from.
// The same brands as brand-health.js's loadBrandFacts: role 2, not deleted,
// not hidden, not the stand-ins made for brands' open calls.
async function readBrandFacts(query) {
  const { mainAppSchema } = await import("./mainAppSchema.js");
  const { subscriptionLateral, trialLacksCardSql } = await import("./mainAppSql.js");
  const { cardTrialSwitchOn } = await import("./featureSwitches.js");
  const schema = await mainAppSchema("prod");
  const cardTrialOn = await cardTrialSwitchOn("prod");
  const subCols = schema.appSubscriptions
    ? `asub.status AS sub_status, COALESCE(asub.test, false) AS sub_test, asub.stripe_status AS sub_stripe_status,
       EXISTS (SELECT 1 FROM app_subscriptions gone WHERE gone.user_id = u.id
                AND gone.status IN ('CANCELLED', 'EXPIRED')) AS had_cancelled,`
    : `NULL::text AS sub_status, false AS sub_test, NULL::text AS sub_stripe_status, false AS had_cancelled,`;
  const { rows } = await query(`
    SELECT u.id::text AS user_id, LOWER(TRIM(u.email)) AS email, u.account_id,
           b.store_name, b.first_name, b.location, b.niche,
           b.trial_expiration_date, b.trial_plan_name,
           (${trialLacksCardSql(schema)} AND ${cardTrialOn ? "true" : "false"}) AS trial_not_counted,
           ${subCols}
           EXISTS (SELECT 1 FROM products p WHERE p.user_id = u.id AND p.status IN (2, 3, 4)) AS launched
      FROM users u
      JOIN brands b ON b.user_id = u.id
      ${subscriptionLateral(schema, "status, test")}
     WHERE u.role = 2 AND u.deleted = 'infinity'::timestamptz AND b.deleted = '-infinity'::timestamptz
       AND u.email NOT LIKE '%@external-calls.linkable.invalid'
       AND COALESCE(b.hidden, false) = false`, []);
  return rows;
}

// The brands whose sign-up carries the newsletter's tag, or whose address is
// one of `emails` (the readers who clicked), with what they did since.
export async function readSignups(emails, query) {
  const { mainAppSchema } = await import("./mainAppSchema.js");
  const { notTeamSeatSql } = await import("./mainAppSql.js");
  const schema = await mainAppSchema("prod");
  const tag = schema.signupAttributions ? "sa.utm_source, sa.utm_campaign" : "NULL::text AS utm_source, NULL::text AS utm_campaign";
  const join = schema.signupAttributions ? "LEFT JOIN signup_attributions sa ON sa.user_id = u.id" : "";
  const tagged = schema.signupAttributions ? "LOWER(COALESCE(sa.utm_source, '')) = 'newsletter' OR" : "";
  const paid = schema.appSubscriptions
    ? `(SELECT MIN(${schema.cardBilling ? "COALESCE(s.shopify_created_at, s.created)" : "s.shopify_created_at"})
          FROM app_subscriptions s WHERE s.user_id = u.id AND s.status = 'ACTIVE' AND COALESCE(s.test, false) = false)`
    : "NULL::timestamptz";
  const { rows } = await query(`
    SELECT u.id::text AS user_id, LOWER(TRIM(u.email)) AS email, u.created, ${tag},
           (SELECT MIN(pr.activated_at) FROM products pr WHERE pr.user_id = u.id) AS first_campaign_at,
           ${paid} AS paid_since
      FROM users u ${join}
     WHERE u.role = 2 AND (${tagged} LOWER(TRIM(u.email)) = ANY($1::text[]))
       AND ${notTeamSeatSql(schema)}`, [emails]);
  return rows;
}

async function readBlog({ since, until }) {
  const { blogDb } = await import("./blog-supabase.js");
  const { data, error } = await blogDb.from("blog_posts")
    .select("slug,title,description,excerpt,category,status,source,published_at,hero_image")
    .eq("status", "published").gte("published_at", since).lte("published_at", until)
    .order("published_at", { ascending: false }).limit(50);
  if (error) throw new Error(error.message);
  return data || [];
}

// The ops "never write to this address again" list (bounces, spam reports).
async function addSuppression({ email, reason, detail }) {
  const { getDefaultTeamId, upsertSuppression } = await import("../automation/conversation-state.js");
  return upsertSuppression({ teamId: await getDefaultTeamId(), email, reason, detail });
}

/** What each function uses to reach the outside. A test replaces any of them. */
function using(deps = {}) {
  const query = deps.query || appQuery;
  return {
    db: store,
    query,
    ask: claudeMessage,
    send: deliver,
    read: readBlog,
    facts: () => readBrandFacts(query),
    optOuts: (emails) => readOptOuts(emails, query),
    signups: (emails) => readSignups(emails, query),
    suppress: addSuppression,
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    // The website's rebuild (blog-writer.js, which the blog uses too). Loaded
    // when it is first needed: that file brings the whole article writer.
    rebuild: async (reason) => (await import("./blog-writer.js")).triggerSiteRebuild(reason),
    ...deps,
  };
}

// ----------------------------------------------------------------- settings --

export function settingProblem(key, value) {
  if (!(key in DEFAULTS)) return "That setting doesn’t exist.";
  if (typeof DEFAULTS[key] === "boolean") return typeof value === "boolean" ? "" : "Choose on or off.";
  if (!Number.isInteger(value) || value < 1 || value > LIMITS[key]) return `Choose a whole number from 1 to ${LIMITS[key].toLocaleString("en-GB")}.`;
  return "";
}

/** The newsletter's settings, and whether all our sending is paused for the
 *  mailboxes' health (direct_send_paused): then this does not send either. */
export async function readSettings(db = store) {
  const out = { ...DEFAULTS, direct_send_paused: false };
  let rows = [];
  try {
    rows = await db.all(SETTINGS, { where: { key: [...Object.keys(DEFAULTS), "direct_send_paused"] }, columns: "key,value", order: "key" });
  } catch {
    return out;
  }
  for (const row of rows) {
    if (row.key === "direct_send_paused") out.direct_send_paused = row.value === true;
    else if (!settingProblem(row.key, row.value)) out[row.key] = row.value;
  }
  return out;
}

async function keepSetting(db, key, value, admin) {
  const row = { key, value, updated_at: iso(new Date()), updated_by: who(admin) };
  const changed = await db.update(SETTINGS, { key }, { value: row.value, updated_at: row.updated_at, updated_by: row.updated_by });
  if (!changed.length) await db.insert(SETTINGS, row);
}

export async function saveSetting(key, value, admin, { deps = {} } = {}) {
  const problem = settingProblem(key, value);
  if (problem) throw fail(400, problem);
  const { db } = using(deps);
  await keepSetting(db, key, value, admin);
  return readSettings(db);
}

// ------------------------------------------------------------------ the week --

/** The Thursday an edition made on `date` is for: that day when it is a
 *  Thursday, else the next one. In UTC, like the timers. */
function thursdayFor(date = new Date()) {
  const d = new Date(date);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + ((4 - t.getUTCDay() + 7) % 7));
  return t;
}

/** The ISO week of that Thursday, "2026-W52". An ISO week belongs to the year
 *  its Thursday is in, so the week is simply which Thursday of the year. */
export function periodFor(date = new Date()) {
  const t = thursdayFor(date);
  const week = Math.floor((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / DAY / 7) + 1;
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** The Thursday of a period, "2026-12-24". Null when it is not a period. */
export function sendDateFor(period) {
  const m = /^(\d{4})-W(\d{2})$/.exec(String(period || ""));
  if (!m) return null;
  const first = new Date(Date.UTC(Number(m[1]), 0, 1));
  first.setUTCDate(1 + ((4 - first.getUTCDay() + 7) % 7));
  return ymd(first.getTime() + (Number(m[2]) - 1) * 7 * DAY);
}

// ------------------------------------------------------------------- people --

const ADDRESS = /^[^\s@<>(),;:"']+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
// Addresses that are nobody: test and placeholder domains, and mailboxes no
// person reads.
const PLACEHOLDER_DOMAIN = /(^|\.)(invalid|test|example|local|localhost)$|^example\.(com|org|net)$|^mailinator\.com$/;
const NOBODY = /^(no-?reply|do-?not-?reply|donotreply|postmaster|mailer-daemon|bounces?|abuse)$/;

/** Why an address cannot be on the list, in a sentence; "" when it can. Pure. */
export function emailProblem(email) {
  const address = normalEmail(email);
  if (!address || address.length > 254 || !ADDRESS.test(address)) return "That email address doesn’t look right. Check it and try again.";
  const [name, domain] = [address.slice(0, address.lastIndexOf("@")), address.slice(address.lastIndexOf("@") + 1)];
  if (PLACEHOLDER_DOMAIN.test(domain) || NOBODY.test(name)) return "That address can’t receive our newsletter. Use one a person reads.";
  return "";
}

/**
 * Whether a row of the app's opt-out list stops the brand newsletter. The
 * same rule as the app's own (OptedOutOfListSQL in service-grpc
 * utils/utils_emails.go, for the list "product_news"): the list or "all"
 * among its lists, or no lists at all on a row the person or the team made
 * (an unsubscribe link, a "please stop" reply, ops). A row with no lists
 * from anywhere else stops outreach only. Pure.
 */
export function optOutApplies(row) {
  if (!row) return false;
  if (Array.isArray(row.lists)) return row.lists.includes("product_news") || row.lists.includes("all");
  return ["unsubscribe_link", "ops", "reply"].includes(row.source);
}

/**
 * Where a brand is with us, from the app's facts about it (null when the
 * address has no account). In this order, first match wins:
 *   paying       - pays for a plan now. Wins over everything.
 *   former       - cancelled a plan, or let one run out, and holds none now.
 *                  Wins over "inactive": somebody who paid and left is asked
 *                  back, not shown how to start.
 *   inactive     - registered and never launched a campaign.
 *   free         - everybody else: on the free plan or in a trial, with a
 *                  campaign launched.
 * Pure.
 */
export function lifecycleOf(facts) {
  if (!facts) return "unregistered";
  const plan = planState(facts);
  if (plan.paying) return "paying";
  if (facts.had_cancelled && !plan.hasPlan && !plan.inTrial) return "former";
  if (!facts.launched) return "inactive";
  return "free";
}

const factsByEmail = (rows) => new Map((rows || []).map((r) => [normalEmail(r.email), r]));
const short = (v, n = 120) => { const s = String(v ?? "").trim(); return s ? s.slice(0, n) : null; };
const newToken = () => crypto.randomBytes(16).toString("hex");

/** What the app's facts say about a subscriber. */
function brandFields(facts) {
  if (!facts) return {};
  return {
    brand_user_id: facts.user_id || null, brand_name: short(facts.store_name), first_name: short(facts.first_name, 60),
    country: short(facts.location, 80), category: short(facts.niche, 80),
  };
}

/**
 * Everybody who could be on the list, one per address: registered brands
 * first (source "linkable"), then brands that finished an outreach sequence
 * (source "acquisition", with the sequence's name). Addresses are compared
 * in lower case. Pure.
 */
export function gatherAudience({ finished = [], brands = [] }) {
  const out = new Map();
  for (const b of brands) {
    const email = normalEmail(b.email);
    if (!email || out.has(email)) continue;
    out.set(email, { email, source: "linkable", source_detail: null, ...brandFields(b) });
  }
  for (const row of finished) {
    const email = normalEmail(row.to_email);
    if (!email || out.has(email)) continue;
    out.set(email, {
      email, source: "acquisition", source_detail: row.sequence || null,
      brand_name: short(row.variables?.companyName), first_name: short(row.variables?.firstName, 60),
    });
  }
  return [...out.values()];
}

/**
 * Brings the list up to date. New addresses are added as subscribed; a row
 * that is already there keeps its status whatever it is (somebody who
 * unsubscribed, bounced or complained is never put back) and only has its
 * brand details and stage refreshed. People who signed up on the website are
 * added by `subscribe`, not here.
 */
export async function refreshAudience({ now = new Date(), deps = {} } = {}) {
  const d = using(deps);
  const { db } = d;
  // Brands that finished one of our sequences. The warm six-email sequence,
  // when it exists, is one more brand sequence here and needs nothing new.
  const finished = await db.all(OUTBOX, { where: { audience: "brand", status: "done" }, columns: "to_email,sequence,variables" });
  const brands = await d.facts();
  const facts = factsByEmail(brands);
  const existing = new Map((await db.all(SUBS)).map((r) => [normalEmail(r.email), r]));

  const fresh = gatherAudience({ finished, brands }).filter((p) => !existing.has(p.email) && !emailProblem(p.email));
  const emails = fresh.map((p) => p.email);
  const suppressed = new Set((await db.all(SUPPRESSIONS, { where: { email: emails }, columns: "email", order: "email" })).map((r) => normalEmail(r.email)));
  const optedOut = new Set((await d.optOuts(emails)).filter(optOutApplies).map((r) => normalEmail(r.email)));
  const stamp = iso(now);
  const add = fresh.filter((p) => !suppressed.has(p.email) && !optedOut.has(p.email)).map((p) => ({
    brand_user_id: null, brand_name: null, first_name: null, country: null, category: null,
    ...p, status: "subscribed", unsub_token: newToken(), lifecycle: lifecycleOf(facts.get(p.email)),
    created_at: stamp, updated_at: stamp,
  }));
  const added = add.length ? await db.insertMany(SUBS, add) : 0;

  // Rows already there: the brand's details and stage, when they changed.
  let updated = 0;
  for (const [email, row] of existing) {
    const f = facts.get(email);
    const next = { ...brandFields(f), lifecycle: lifecycleOf(f) };
    const changed = Object.keys(next).filter((k) => (row[k] ?? null) !== (next[k] ?? null));
    if (!changed.length) continue;
    await db.update(SUBS, { id: row.id }, { ...Object.fromEntries(changed.map((k) => [k, next[k]])), updated_at: stamp });
    updated += 1;
  }
  return { added, updated, left_out: fresh.length - add.length, known: existing.size };
}

// ------------------------------------------------------------------ buttons --

/** A link with the newsletter's tags, so the website and the app can tell
 *  where a visit came from. `slot` says which link it was. Email and
 *  unsubscribe links are left as they are. Pure. */
export function withUtm(url, period, slot) {
  let u;
  try { u = new URL(url); } catch { return url; }
  if (!/^https?:$/.test(u.protocol)) return url;
  u.searchParams.set("utm_source", "newsletter");
  u.searchParams.set("utm_medium", "email");
  u.searchParams.set("utm_campaign", `brand-${period}`);
  u.searchParams.set("utm_content", slot);
  return u.toString();
}

// The brief's table (section 6): the two buttons per stage.
const CTAS = {
  // The website, not the sign up, which opens on a log in; it passes the utm
  // tags on (outreach-links.js).
  unregistered: [["Get started for free", `${SITE}/`, "get-started"], ["Book a call", BOOK_CALL, "book-call"]],
  // The campaigns page is where a brand starts a campaign: there is no page
  // of its own for a new one.
  inactive: [["Launch a campaign", `${APP}/brands/dashboard/campaigns`, "launch-campaign"], ["Book a call", BOOK_CALL, "book-call"]],
  free: [["Discover creators", `${APP}/brands/discover`, "discover-creators"], ["Explore plans", `${SITE}/pricing`, "explore-plans"]],
  paying: [["Explore Linkable", APP, "explore-linkable"], ["View product updates", WHATS_NEW_URL, "product-updates"]],
  former: [["Return to Linkable", APP, "return"], ["Book a call", BOOK_CALL, "book-call"]],
};

/** The two buttons at the end, for a stage. Pure. */
export function ctasFor(lifecycle, { period } = {}) {
  const [first, second] = CTAS[lifecycle] || CTAS.unregistered;
  const button = ([label, url, slot]) => ({ label, url: period ? withUtm(url, period, slot) : url });
  return { primary: button(first), secondary: button(second) };
}

// ------------------------------------------------------------------ content --

/** Brand articles among `rows`, newest first, without the ones an earlier
 *  edition used: published, written by us (not the old Framer site's), and
 *  not one of the articles for creators. Pure. */
export function brandArticles(rows, used = new Set()) {
  return (rows || [])
    .filter((r) => r.status === "published" && r.source !== "framer" && r.category !== CREATOR_CATEGORY && r.slug && !used.has(r.slug))
    .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
}

/** The week's brand articles: published from `since` to `until` (both days
 *  included) and in no earlier edition. */
export async function weekArticles({ since, until, read = readBlog, used = new Set() }) {
  return brandArticles(await read({ since, until }), used);
}

/** The week's product updates: published by the team in the same days and in
 *  no earlier edition. */
export async function weekUpdates({ since, until, list, used = new Set() }) {
  return (await list())
    .filter((u) => u.status === "published" && u.published_on && u.published_on >= since && u.published_on <= until && !used.has(u.id))
    .sort((a, b) => String(b.published_on).localeCompare(String(a.published_on)));
}

// Emojis and exclamation marks never go out, whoever wrote them.
const tidy = (text) => String(text ?? "")
  .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, "")
  .replace(/!+/g, ".").replace(/([.?])\.+/g, "$1")
  .replace(/\s+/g, " ").trim();

/** At most `max` characters, cut at the end of a word. Pure. */
export function trimTo(text, max) {
  const s = tidy(text);
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return (at > max / 2 ? cut.slice(0, at) : s.slice(0, max)).replace(/[\s,;:–-]+$/, "");
}

const firstSentences = (text, n) => tidy(text).split(/(?<=[.?])\s+/).slice(0, n).join(" ");
// A summary never names a price or what a plan allows: those change, and the
// pricing page is where they are right.
const NAMES_A_PRICE = /[£$€]\s?\d|\d\s?(gbp|usd|eur)\b|\bper month\b|\ba month\b|\bplan limit/i;
const safeLine = (text, max) => { const s = trimTo(text, max); return NAMES_A_PRICE.test(s) ? "" : s; };

const httpsOnly = (url) => {
  const s = String(url || "").trim();
  if (s.startsWith("/")) return `${SITE}${s}`;
  return /^https:\/\/[^\s"<>]+$/.test(s) ? s : null;
};

const articleEntry = (a, summary) => ({
  slug: a.slug, title: tidy(a.title),
  summary: safeLine(summary, TEXT_LIMITS.summary) || safeLine(a.description || a.excerpt, TEXT_LIMITS.summary),
  url: `${SITE}/blog/${a.slug}`, image: httpsOnly(a.hero_image?.src),
});
const updateEntry = (u, summary) => ({
  id: u.id, title: tidy(u.title),
  summary: safeLine(firstSentences(summary, 2), TEXT_LIMITS.update) || safeLine(firstSentences(u.summary, 2), TEXT_LIMITS.update),
  url: httpsOnly(u.url) || WHATS_NEW_URL,
});

/**
 * What Claude answered, held to the rules in code. Articles it named that
 * are not among the week's are dropped; never more than three; with two or
 * more published at least two go in (the newest fill the gap); every text is
 * cut to its length at a word. Every published update goes in: the team
 * wrote and published those. `answer` null (Claude could not be reached)
 * gives the newest articles with their own descriptions. Pure.
 */
export function applyDraft({ answer, articles = [], updates = [] }) {
  const bySlug = new Map(articles.map((a) => [a.slug, a]));
  const chosen = [];
  for (const pick of Array.isArray(answer?.articles) ? answer.articles : []) {
    const a = bySlug.get(String(pick?.slug || ""));
    if (!a || chosen.some((c) => c.slug === a.slug) || chosen.length >= MAX_ARTICLES) continue;
    chosen.push(articleEntry(a, pick.summary));
  }
  const least = answer ? Math.min(2, articles.length) : Math.min(MAX_ARTICLES, articles.length);
  for (const a of articles) {
    if (chosen.length >= least) break;
    if (!chosen.some((c) => c.slug === a.slug)) chosen.push(articleEntry(a, ""));
  }
  const written = new Map((Array.isArray(answer?.updates) ? answer.updates : []).map((u) => [String(u?.id || ""), u?.summary]));
  const news = updates.slice(0, MAX_UPDATES).map((u) => updateEntry(u, written.get(u.id) || ""));
  return {
    subject: trimTo(answer?.subject, TEXT_LIMITS.subject) || DEFAULT_SUBJECT,
    preview: trimTo(answer?.preview, TEXT_LIMITS.preview) || trimTo(DEFAULT_INTRO, TEXT_LIMITS.preview),
    intro: trimTo(firstSentences(answer?.intro, 2), TEXT_LIMITS.intro) || DEFAULT_INTRO,
    articles: chosen,
    updates: news,
  };
}

const DRAFT_RULES = `You put together Linkable's weekly newsletter for brands. Linkable is a platform where brands find creators, work with them and manage those partnerships. The readers are people who run consumer brands: some use Linkable, some have only heard of it.

You are given the brand articles published on the Linkable blog this week and, when there are any, the product updates published this week. You write nothing new about the subjects themselves. You choose and you summarise.

What to return:
- articles: the 2 or 3 articles most useful to somebody who runs a brand and works with creators, each with its slug exactly as given and a one-sentence summary of at most 140 characters. With fewer than 2 articles, return the ones there are. Never return an article that is not in the list.
- updates: one entry for every product update given, with its id exactly as given and a summary of one or two sentences.
- subject: the email's subject line, at most 60 characters, about what is inside this week.
- preview: the line shown next to the subject in an inbox, at most 110 characters. It adds to the subject and does not repeat it.
- intro: one or two sentences that open the email and say what this week's edition covers.
- note: one sentence for the team on why you chose these articles.

Rules, all of them:
- A summary says only what the article's own title, description and excerpt say. An update's summary says only what the update's own text says. Never add a fact, a number, a name or a claim that is not in the text you were given.
- Never mention a price, a fee, a discount, or what a plan includes or limits.
- British spelling (programme, personalised, organise).
- No emojis. No exclamation marks. No hashtags.
- Plain, calm sentences. No hype words (unlock, supercharge, game-changing, revolutionary, skyrocket). Do not address the reader by name.`;

const DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["subject", "preview", "intro", "articles", "updates", "note"],
  properties: {
    subject: { type: "string" },
    preview: { type: "string" },
    intro: { type: "string" },
    articles: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["slug", "summary"],
        properties: { slug: { type: "string" }, summary: { type: "string" } },
      },
    },
    updates: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["id", "summary"],
        properties: { id: { type: "string" }, summary: { type: "string" } },
      },
    },
    note: { type: "string" },
  },
};

const draftInput = (period, articles, updates) => JSON.stringify({
  edition: period,
  articles: articles.map((a) => ({ slug: a.slug, title: a.title, description: a.description || "", excerpt: a.excerpt || "", published: a.published_at })),
  product_updates: updates.slice(0, MAX_UPDATES).map((u) => ({ id: u.id, title: u.title, text: u.summary || "" })),
}, null, 1);

/**
 * The week's edition, written with one call to Claude and checked in code.
 * With nothing published it is skipped and Claude is not asked: an edition
 * is never filled with older articles or with anything made up.
 */
export async function draftEdition({ period, articles = [], updates = [], ask = claudeMessage }) {
  if (!articles.length && !updates.length) {
    return { status: "skipped", subject: null, preview: null, intro: null, articles: [], updates: [], note: NOTHING_NOTE, cost: 0 };
  }
  let got = { answer: null, cost: 0 };
  let unreachable = false;
  try {
    got = await askJson(ask, DRAFT_RULES, draftInput(period, articles, updates), DRAFT_SCHEMA, { model: NEWSLETTER_MODEL, price: NEWSLETTER_PRICE });
  } catch (err) {
    console.error("[brand-newsletter] writing the edition failed:", err.message);
    unreachable = true;
  }
  const draft = applyDraft({ answer: got.answer, articles, updates });
  const note = got.answer
    ? trimTo(got.answer.note, 300) || null
    : `${unreachable ? "The writer could not be reached" : "The writer’s answer could not be read"}, so this draft uses the articles’ own descriptions. Read it before approving.`;
  return { status: "draft", ...draft, note, cost: got.cost || 0 };
}

/** Articles and updates that an earlier edition carried. A skipped edition
 *  went to nobody, so what was in it is free again. Pure. */
export function usedContent(editions, exceptPeriod) {
  const slugs = new Set();
  const ids = new Set();
  for (const e of editions || []) {
    if (e.period === exceptPeriod || e.status === "skipped") continue;
    for (const a of e.articles || []) slugs.add(a.slug);
    for (const u of e.updates || []) ids.add(u.id);
  }
  return { slugs, ids };
}

/** The first day whose articles this edition may carry: the day the edition
 *  before it was written (what came out later that day missed it), or eight
 *  days before its Thursday when there is none in the last two weeks. With
 *  the Tuesday timer that is Wednesday to Tuesday: seven days. Pure. */
export function contentSince(sendOn, editions = []) {
  const usual = ymd(new Date(`${sendOn}T00:00:00Z`).getTime() - 8 * DAY);
  const floor = ymd(new Date(`${sendOn}T00:00:00Z`).getTime() - 14 * DAY);
  const before = editions.filter((e) => e.send_on < sendOn && e.created_at).map((e) => ymd(e.created_at)).sort().pop();
  return before && before >= floor ? before : usual;
}

/** Editions whose Thursday has gone by are closed: one that was still going
 *  out is done, one nobody approved did not go out. */
async function closeOld({ now, db }) {
  const today = ymd(now);
  const open = (await db.all(EDITIONS, { where: { status: ["draft", "approved", "sending"] }, order: "send_on" })).filter((e) => e.send_on < today);
  for (const e of open) {
    const stamp = iso(now);
    if (e.status === "sending") {
      await db.update(EDITIONS, { id: e.id }, { status: "sent", sent_at: stamp, updated_at: stamp, note: "Sending stopped at the end of its Thursday. Anyone not reached by then did not get this edition." });
    } else {
      await db.update(EDITIONS, { id: e.id }, { status: "skipped", updated_at: stamp, note: "Nobody approved it by Thursday, so it did not go out." });
    }
  }
  return open.length;
}

/**
 * Thursday's edition: the list brought up to date, the week's content
 * gathered and written, kept as a draft for a person to approve. Does
 * nothing while the switch is off (unless a person asked: `force`), and
 * writes nothing when the week's edition is already there (unless a person
 * asked for it again: `redraft`, only while it is a draft or was skipped).
 * It never sends.
 */
export async function prepareEdition({ now = new Date(), deps = {}, force = false, redraft = false, admin = null, dryRun = false } = {}) {
  const d = using(deps);
  const { db } = d;
  const settings = await readSettings(db);
  if (dryRun) {
    // What a run would find, with nothing written and Claude not asked.
    const period = periodFor(now);
    const editions = await db.all(EDITIONS, { order: "send_on" });
    const existing = editions.find((e) => e.period === period) || null;
    const used = usedContent(editions, period);
    const since = contentSince(sendDateFor(period), editions.filter((e) => e.period !== period));
    const articles = await weekArticles({ since, until: ymd(now), read: d.read, used: used.slugs });
    const updates = await weekUpdates({ since, until: ymd(now), list: () => db.all(UPDATES, { where: { status: "published" } }), used: used.ids });
    return {
      dryRun: true, switch_on: settings.brand_newsletter, period, send_on: sendDateFor(period),
      edition: existing ? existing.status : "none", would_write: settings.brand_newsletter && !existing,
      considered: { articles: articles.map((a) => a.slug), updates: updates.map((u) => u.title), since, until: ymd(now) },
    };
  }
  if (!settings.brand_newsletter && !force) return { off: true };
  await closeOld({ now, db });

  // The list first: a brand that registered yesterday gets Thursday's email.
  const audience = await refreshAudience({ now, deps }).catch((err) => {
    console.error("[brand-newsletter] refreshing the audience failed:", err.message);
    return { error: "The list of brands could not be brought up to date this time." };
  });

  const period = periodFor(now);
  const sendOn = sendDateFor(period);
  const editions = await db.all(EDITIONS, { order: "send_on" });
  const existing = editions.find((e) => e.period === period) || null;
  if (existing && !redraft) return { edition: existing, existing: true, audience };
  if (existing && !["draft", "skipped"].includes(existing.status)) {
    throw fail(409, "This week’s edition is already approved or sent, so it can’t be written again. Take back the approval first.");
  }

  const used = usedContent(editions, period);
  const since = contentSince(sendOn, editions.filter((e) => e.period !== period));
  const until = ymd(now);
  const articles = await weekArticles({ since, until, read: d.read, used: used.slugs });
  const updates = await weekUpdates({ since, until, list: () => db.all(UPDATES, { where: { status: "published" } }), used: used.ids });
  const draft = await draftEdition({ period, articles, updates, ask: d.ask });

  const stamp = iso(now);
  const row = {
    period, send_on: sendOn, status: draft.status, subject: draft.subject, preview: draft.preview, intro: draft.intro,
    articles: draft.articles, updates: draft.updates, note: draft.note,
    ai_cost_usd: Math.round(((Number(existing?.ai_cost_usd) || 0) + draft.cost) * 10000) / 10000,
    updated_at: stamp, edited_by: redraft ? who(admin) : null, approved_by: null, approved_at: null,
  };
  let edition;
  if (existing) [edition] = await db.update(EDITIONS, { id: existing.id }, row);
  else edition = await db.insert(EDITIONS, { ...row, created_at: stamp });
  // Another run wrote it in the meantime: theirs stands.
  if (!edition) edition = (await db.all(EDITIONS, { where: { period } }))[0];
  return { edition, audience, considered: { articles: articles.length, updates: updates.length, since, until } };
}

// ---------------------------------------------------------------- the email --

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// The look of every Linkable email (service-grpc templates/email/html/layout.html):
// a white card on a warm grey page, near-black ink, round dark buttons.
const INK = "#232323";
const SUB = "#4A4946";
const MUTED = "#666563";
const LINE = "#ECEAE5";
const FONT = "Satoshi,Arial,sans-serif";

const darkButton = (label, url) => `<table role="presentation" cellspacing="0" cellpadding="0" border="0" class="btn-table"><tr><td align="center" bgcolor="${INK}" style="border-radius:999px;background:${INK}"><a class="btn-a" href="${esc(url)}" target="_blank" style="display:inline-block;padding:12px 24px;border-radius:999px;background:${INK};color:#FFFEFB;font-family:${FONT};font-size:15px;font-weight:600;line-height:22px;text-decoration:none">${esc(label)}</a></td></tr></table>`;
const lineButton = (label, url) => `<table role="presentation" cellspacing="0" cellpadding="0" border="0" class="btn-table" style="border-collapse:separate"><tr><td align="center" style="border-radius:999px;border:1px solid ${INK}"><a class="btn-a" href="${esc(url)}" target="_blank" style="display:inline-block;padding:11px 23px;border-radius:999px;color:${INK};font-family:${FONT};font-size:15px;font-weight:600;line-height:22px;text-decoration:none">${esc(label)}</a></td></tr></table>`;
const heading = (text) => `<tr><td style="padding:8px 0 4px;border-top:1px solid ${LINE}"><h2 style="margin:24px 0 0;font-family:${FONT};font-size:20px;font-weight:600;letter-spacing:-0.01em;line-height:1.3;color:${INK}">${esc(text)}</h2></td></tr>`;

function itemHtml({ title, summary, image, url, button }) {
  const picture = image
    ? `<a href="${esc(url)}" target="_blank" style="display:block;padding:0 0 14px"><img src="${esc(image)}" width="504" alt="" style="display:block;width:100%;max-width:504px;height:auto;border-radius:12px;border:1px solid ${LINE};background:#E8E1D5"></a>`
    : "";
  return `<tr><td style="padding:20px 0 8px">${picture}<div style="font-family:${FONT};font-size:18px;font-weight:600;line-height:1.35;color:${INK}">${esc(title)}</div>${summary ? `<div style="padding:6px 0 0;font-family:${FONT};font-size:15px;line-height:1.6;color:${SUB}">${esc(summary)}</div>` : ""}<div style="padding:14px 0 0">${darkButton(button, url)}</div></td></tr>`;
}

// Padding after the preview line, so an inbox does not carry on with the
// first words of the email.
const PREHEADER_PAD = "&#847;&zwnj;&nbsp;".repeat(60);

/**
 * One edition as the email one person gets: the same template for everybody,
 * with the two closing buttons of their stage and their own unsubscribe
 * link. Returns the subject, the HTML and the same in plain text. Pure.
 */
export function renderEdition(edition, { lifecycle = "unregistered", unsubUrl, prefsUrl, period } = {}) {
  const p = period || edition.period;
  const articles = edition.articles || [];
  const updates = edition.updates || [];
  const cta = ctasFor(lifecycle, { period: p });
  const subject = edition.subject || DEFAULT_SUBJECT;
  const intro = edition.intro || DEFAULT_INTRO;
  const preview = edition.preview || "";
  const prefs = prefsUrl || unsubUrl;
  const site = withUtm(SITE, p, "footer-website");

  const articleRows = articles.map((a, i) => itemHtml({ ...a, url: withUtm(a.url, p, `article-${i + 1}`), button: "Read article" })).join("");
  const updateRows = updates.map((u, i) => itemHtml({ ...u, image: null, url: withUtm(u.url, p, `update-${i + 1}`), button: "Explore what’s new" })).join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
<title>${esc(subject)}</title>
<style>
body{margin:0;padding:0;width:100%;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;background:#F3F2EE}
table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}
img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}
@media only screen and (max-width:620px){
.page{padding:20px 10px!important}
.card{border-radius:16px!important}
.pad{padding-left:24px!important;padding-right:24px!important}
.h1{font-size:25px!important}
.btn-two td{display:block!important;width:100%!important;padding-left:0!important}
.btn-two .btn-2nd{padding-top:12px!important}
.btn-two .btn-table{width:100%!important}
.btn-two .btn-a{display:block!important;text-align:center!important}
}
</style>
</head>
<body style="margin:0;padding:0;background:#F3F2EE">
${preview ? `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:#F3F2EE">${esc(preview)}${PREHEADER_PAD}</div>` : ""}
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#F3F2EE">
<tr><td class="page" align="center" style="padding:48px 24px">
<table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" class="card" style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid ${LINE};border-radius:20px;border-collapse:separate;overflow:hidden">
<tr><td class="pad" style="padding:32px 48px 0;font-family:${FONT};font-size:26px;font-weight:700;letter-spacing:-0.04em;line-height:1;color:${INK}">linkable.</td></tr>
<tr><td class="pad" style="padding:28px 48px 8px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
<tr><td style="font-family:${FONT};font-size:12px;font-weight:600;letter-spacing:0.12em;line-height:1.4;color:${MUTED}">THE WEEKLY BRAND EDITION</td></tr>
<tr><td style="padding:10px 0 0"><h1 class="h1" style="margin:0;font-family:${FONT};font-size:30px;font-weight:500;letter-spacing:-0.02em;line-height:1.2;color:${INK}">Your weekly creator marketing insights</h1></td></tr>
<tr><td style="padding:14px 0 24px"><p style="margin:0;font-family:${FONT};font-size:16px;line-height:1.6;color:${SUB}">${esc(intro)}</p></td></tr>
${articles.length ? `${heading("This week on the blog")}${articleRows}<tr><td style="padding:0 0 16px;font-size:0;line-height:0">&nbsp;</td></tr>` : ""}
${updates.length ? `${heading("What’s new at Linkable")}${updateRows}<tr><td style="padding:0 0 16px;font-size:0;line-height:0">&nbsp;</td></tr>` : ""}
<tr><td style="padding:8px 0 24px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate"><tr><td style="padding:24px;border-radius:16px;background:#F7F6F2">
<div style="font-family:${FONT};font-size:18px;font-weight:600;line-height:1.4;color:${INK}">Build better creator partnerships</div>
<div style="padding:4px 0 16px;font-family:${FONT};font-size:15px;line-height:1.6;color:${SUB}">Discover, collaborate with and manage creators, all in one place.</div>
<table role="presentation" cellspacing="0" cellpadding="0" border="0" class="btn-two"><tr><td>${darkButton(cta.primary.label, cta.primary.url)}</td><td class="btn-2nd" style="padding:0 0 0 12px">${lineButton(cta.secondary.label, cta.secondary.url)}</td></tr></table>
</td></tr></table></td></tr>
</table>
</td></tr>
<tr><td class="pad" style="padding:20px 48px 24px;border-top:1px solid ${LINE};background:#FBFAF7;font-family:${FONT};font-size:13px;line-height:1.9;color:${MUTED}">
<a href="${esc(LINKEDIN)}" target="_blank" style="color:${MUTED}">LinkedIn</a> · <a href="${esc(INSTAGRAM)}" target="_blank" style="color:${MUTED}">Instagram</a> · <a href="${esc(site)}" target="_blank" style="color:${MUTED}">Website</a><br>
<a href="${esc(prefs)}" target="_blank" style="color:${MUTED}">Manage preferences</a> · <a href="${esc(unsubUrl)}" target="_blank" style="color:${MUTED}">Unsubscribe</a><br>
You get this weekly email because you are in touch with Linkable or signed up on our website.<br>
© ${new Date().getUTCFullYear()} Linkable Ltd · 10 Esprit Court, 21 Brune Street, London E1&nbsp;7ND,&nbsp;UK
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const lines = ["linkable.", "", "THE WEEKLY BRAND EDITION", "Your weekly creator marketing insights", "", intro, ""];
  if (articles.length) {
    lines.push("This week on the blog", "");
    articles.forEach((a, i) => lines.push(a.title, ...(a.summary ? [a.summary] : []), `Read article: ${withUtm(a.url, p, `article-${i + 1}`)}`, ""));
  }
  if (updates.length) {
    lines.push("What’s new at Linkable", "");
    updates.forEach((u, i) => lines.push(u.title, ...(u.summary ? [u.summary] : []), `Explore what’s new: ${withUtm(u.url, p, `update-${i + 1}`)}`, ""));
  }
  lines.push(
    "Build better creator partnerships", "Discover, collaborate with and manage creators, all in one place.",
    `${cta.primary.label}: ${cta.primary.url}`, `${cta.secondary.label}: ${cta.secondary.url}`, "",
    `LinkedIn: ${LINKEDIN}`, `Instagram: ${INSTAGRAM}`, `Website: ${site}`, "",
    `Manage preferences: ${prefs}`, `Unsubscribe: ${unsubUrl}`, "",
    "You get this weekly email because you are in touch with Linkable or signed up on our website.",
    `© ${new Date().getUTCFullYear()} Linkable Ltd · 10 Esprit Court, 21 Brune Street, London E1 7ND, UK`,
  );
  return { subject, html, text: lines.join("\n") };
}

export const unsubscribeUrl = (token) => `${publicBase()}/api/newsletter/unsubscribe?t=${token}`;

/** What is handed to the mail service for one person. Pure. */
export function buildMessage(edition, subscriber, lifecycle) {
  const unsubUrl = unsubscribeUrl(subscriber.unsub_token);
  const mail = renderEdition(edition, {
    lifecycle, unsubUrl, period: edition.period,
    // A registered brand turns its emails on and off in the app; anybody
    // else has the newsletter's own page.
    prefsUrl: lifecycle === "unregistered" ? unsubUrl : APP_PREFERENCES,
  });
  // With OUTBOUND_TEST_RECIPIENT set, this goes to the tester instead.
  const target = sandboxRecipient({ to: subscriber.email, subject: mail.subject });
  return {
    from: `Linkable <${MAILBOXES.brand}>`,
    to: [target.to],
    // Answers go to the mailbox the team reads (the one its notes to brands
    // use), not to the outreach reply reader, which only knows sequences.
    reply_to: nudgeReplyTo(),
    subject: target.subject,
    html: mail.html,
    text: mail.text,
    headers: {
      "List-Unsubscribe": `<${unsubUrl}>, <mailto:unsubscribe@linkable.link?subject=Unsubscribe>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

// ------------------------------------------------------------------ sending --

// An edition stops itself at the first sign of trouble, before a mail
// provider decides for us: more than 4 in 100 bounced once 50 have an
// answer, or three people pressed "spam".
export const NEWSLETTER_HEALTH = { minPeople: 50, maxBounceRate: 0.04, maxComplaints: 3 };

/** Why an edition must stop, in a sentence; null when it need not. Pure. */
export function editionTrouble(sends) {
  const delivered = sends.filter((s) => s.delivered_at).length;
  const bounced = sends.filter((s) => s.bounced_at).length;
  const complaints = sends.filter((s) => s.complained_at).length;
  if (complaints >= NEWSLETTER_HEALTH.maxComplaints) return `${complaints} people marked this edition as spam.`;
  const answered = delivered + bounced;
  if (answered >= NEWSLETTER_HEALTH.minPeople && bounced / answered > NEWSLETTER_HEALTH.maxBounceRate) {
    return `${bounced} of the first ${answered} emails of this edition bounced, more than 4 in 100.`;
  }
  return null;
}

/**
 * Why somebody on the list does not get this week's email; "" when they do.
 * Checked again at the moment of sending, whatever the list said on Tuesday.
 * `ctx` holds lower-case address sets: suppressed (ops's do-not-write list),
 * optedOut (the app's list), inSequence (still getting an outreach
 * sequence: the brief's "never while in an active acquisition sequence").
 * Pure.
 */
export function sendProblem(subscriber, ctx, now = new Date()) {
  const email = normalEmail(subscriber.email);
  if (subscriber.status !== "subscribed") return "not subscribed";
  if (emailProblem(email)) return "not an address a person reads";
  if (ctx.suppressed?.has(email)) return "on our do-not-write list";
  if (ctx.optedOut?.has(email)) return "turned these emails off in the app";
  if (ctx.inSequence?.has(email)) return "still in an outreach sequence";
  // One a week at most, whatever else happens.
  if (subscriber.last_sent_at && new Date(now).getTime() - new Date(subscriber.last_sent_at).getTime() < 6 * DAY) return "already had a newsletter this week";
  return "";
}

/** Who still has to get an edition, and who is left out this week and why. */
async function recipients({ edition, sends, now, d }) {
  const { db } = d;
  const byPerson = new Map(sends.map((s) => [s.subscriber_id, s]));
  const waiting = (await db.all(SUBS, { where: { status: "subscribed" } })).filter((s) => {
    const row = byPerson.get(s.id);
    if (!row) return true;
    // Tried and failed: again, three times at most.
    return !row.sent_at && !!row.failed_at && (row.attempts || 1) < MAX_ATTEMPTS;
  });
  const emails = waiting.map((s) => normalEmail(s.email));
  const ctx = {
    suppressed: new Set((await db.all(SUPPRESSIONS, { where: { email: emails }, columns: "email", order: "email" })).map((r) => normalEmail(r.email))),
    optedOut: new Set((await d.optOuts(emails)).filter(optOutApplies).map((r) => normalEmail(r.email))),
    inSequence: new Set((await db.all(OUTBOX, { where: { status: "active" }, columns: "to_email" })).map((r) => normalEmail(r.to_email))),
  };
  const ready = [];
  const leftOut = {};
  for (const s of waiting) {
    const why = sendProblem(s, ctx, now);
    if (!why) ready.push({ subscriber: s, earlier: byPerson.get(s.id) || null });
    else leftOut[why] = (leftOut[why] || 0) + 1;
  }
  return { ready, leftOut, editionId: edition.id };
}

/** Opened none of the last editions: after `threshold` in a row we stop
 *  writing to them. Judged when the next edition is done, so everybody had a
 *  week to open the one before. Opens are counted by a picture the mail
 *  program may or may not load, so they are a direction, not a measure. */
async function markDisengaged({ edition, db, threshold, now }) {
  const before = (await db.all(EDITIONS, { where: { status: "sent" }, order: "send_on" })).filter((e) => e.send_on < edition.send_on).pop();
  if (!before) return { judged: 0, stopped: 0 };
  const unopened = (await db.all(SENDS, { where: { edition_id: before.id }, columns: "subscriber_id,sent_at,opened_at,clicked_at" }))
    .filter((s) => s.sent_at && !s.opened_at && !s.clicked_at).map((s) => s.subscriber_id);
  const people = await db.all(SUBS, { where: { id: unopened, status: "subscribed" }, columns: "id,unopened_streak" });
  const byStreak = new Map();
  for (const p of people) {
    const n = Number(p.unopened_streak) || 0;
    byStreak.set(n, [...(byStreak.get(n) || []), p.id]);
  }
  let stopped = 0;
  const stamp = iso(now);
  for (const [n, ids] of byStreak) {
    const next = n + 1;
    const gone = next >= threshold;
    await db.update(SUBS, { id: ids }, gone
      ? { unopened_streak: next, status: "disengaged", status_reason: `Opened none of the last ${next} editions.`, status_at: stamp, updated_at: stamp }
      : { unopened_streak: next, updated_at: stamp });
    if (gone) stopped += ids.length;
  }
  return { judged: people.length, stopped };
}

/**
 * Thursday's batch. Sends the approved edition to the next `limit` people
 * who have not had it, and marks the edition sent when nobody is left.
 *
 * It does nothing unless all of these hold: the switch is on, our sending is
 * not paused for the mailboxes' health, today is the edition's Thursday, and
 * a person approved it. Each person is checked again at this moment (see
 * sendProblem) and their stage is read fresh from the app, so the buttons
 * follow a brand that upgraded yesterday.
 *
 * Two runs can overlap. A person's row for this edition is made before their
 * email leaves, and its unique key lets only one run make it. When the mail
 * service refuses, the row is marked failed and the next run takes it again,
 * three times at most.
 *
 * `dryRun` sends nothing and changes nothing: it lists who would get it.
 */
export async function sendApproved({ now = new Date(), deps = {}, limit = null, dryRun = false, gapMs = 550, budgetMs = SEND_BUDGET_MS } = {}) {
  const d = using(deps);
  const { db } = d;
  const started = Date.now();
  const settings = await readSettings(db);
  const today = ymd(now);
  const edition = (await db.all(EDITIONS, { where: { period: periodFor(now) } }))[0] || null;
  const gates = {
    switch_on: settings.brand_newsletter, sending_paused: settings.direct_send_paused,
    edition: edition ? edition.status : "none", send_day: !!edition && edition.send_on === today,
  };
  if (!dryRun) {
    if (!settings.brand_newsletter) return { off: true };
    if (settings.direct_send_paused) return { paused: true };
    if (!edition) return { nothing: "There is no edition for this week." };
    if (edition.send_on !== today) return { not_today: true, send_on: edition.send_on };
    if (!["approved", "sending"].includes(edition.status)) return { waiting: edition.status };
  } else if (!edition || !["draft", "approved", "sending"].includes(edition.status)) {
    return { dryRun: true, gates, would_send: 0, people: [] };
  }

  const sends = await db.all(SENDS, { where: { edition_id: edition.id } });
  if (!dryRun) {
    const why = editionTrouble(sends);
    if (why) {
      // A person has to look before it carries on: the switch goes off.
      await keepSetting(db, "brand_newsletter", false, { name: "the newsletter itself" });
      await db.update(EDITIONS, { id: edition.id }, { note: `Stopped itself: ${why} The newsletter was switched off. Look into it before turning it back on.`, updated_at: iso(now) });
      return { stopped: why };
    }
  }

  const most = Math.max(1, limit || settings.brand_newsletter_batch);
  const { ready, leftOut } = await recipients({ edition, sends, now, d });
  const facts = factsByEmail(await d.facts());
  const stageOf = (s) => lifecycleOf(facts.get(normalEmail(s.email)));

  if (dryRun) {
    return {
      dryRun: true, gates, would_send: ready.length, left_out: leftOut,
      people: ready.slice(0, most).map(({ subscriber: s }) => ({ email: s.email, stage: stageOf(s) })),
    };
  }

  if (edition.status === "approved") {
    await db.update(EDITIONS, { id: edition.id, status: "approved" }, { status: "sending", sending_started_at: iso(now), updated_at: iso(now) });
  }

  const out = { sent: 0, failed: 0, taken: 0, left_out: leftOut, waiting: ready.length };
  let handled = 0;
  for (const { subscriber, earlier } of ready.slice(0, most)) {
    if (Date.now() - started > budgetMs) { out.out_of_time = true; break; }
    handled += 1;
    const lifecycle = stageOf(subscriber);
    const claim = earlier
      ? (await db.update(SENDS, { id: earlier.id, attempts: earlier.attempts || 1, sent_at: null }, { failed_at: null, attempts: (earlier.attempts || 1) + 1, lifecycle }))[0]
      : await db.insert(SENDS, { edition_id: edition.id, subscriber_id: subscriber.id, to_email: subscriber.email, lifecycle, attempts: 1 });
    // Another run has this person.
    if (!claim) { out.taken += 1; continue; }
    let res;
    try {
      res = await d.send(buildMessage(edition, subscriber, lifecycle));
    } catch (err) {
      res = { ok: false, error: err.message };
    }
    const stamp = iso(new Date());
    if (res?.ok) {
      await db.update(SENDS, { id: claim.id }, { resend_id: res.id || null, sent_at: stamp, error: null });
      await db.update(SUBS, { id: subscriber.id }, { last_sent_at: stamp, sends: (Number(subscriber.sends) || 0) + 1, lifecycle, updated_at: stamp });
      out.sent += 1;
    } else {
      await db.update(SENDS, { id: claim.id }, { failed_at: stamp, error: String(res?.error || "the mail service did not take it").slice(0, 300) });
      out.failed += 1;
    }
    // Under the mail service's two a second.
    if (gapMs) await d.wait(gapMs);
  }

  out.waiting = Math.max(0, ready.length - handled);
  // Done when nobody is left and no other run is in the middle of somebody.
  if (out.waiting === 0 && out.failed === 0 && out.taken === 0 && !out.out_of_time) {
    const stamp = iso(new Date());
    const done = await db.update(EDITIONS, { id: edition.id, status: "sending" }, { status: "sent", sent_at: stamp, updated_at: stamp });
    if (done.length) {
      out.finished = true;
      out.disengaged = await markDisengaged({ edition, db, threshold: settings.brand_newsletter_disengaged_after, now })
        .catch((err) => ({ error: String(err.message).slice(0, 160) }));
    }
  }
  return out;
}

// ------------------------------------------------------------------- events --

/** Which link was clicked: the utm_content we put on it. */
export function slotOf(link) {
  try { return new URL(String(link)).searchParams.get("utm_content") || null; } catch { return null; }
}

/**
 * What the mail service says happened to one newsletter email, written onto
 * its row and onto the person. Returns null when the email is not one of the
 * newsletter's, so the caller's other senders are not disturbed.
 */
export async function onNewsletterEvent({ resendId, type, data = {}, at = new Date(), deps = {} }) {
  if (!resendId) return null;
  const d = using(deps);
  const { db } = d;
  const row = (await db.all(SENDS, { where: { resend_id: resendId } }))[0];
  if (!row) return null;
  const stamp = iso(at);
  const person = { id: row.subscriber_id };

  if (type === "email.delivered") {
    if (!row.delivered_at) await db.update(SENDS, { id: row.id }, { delivered_at: stamp });
  } else if (type === "email.bounced") {
    const reason = String(data?.bounce?.message || data?.reason || "bounced").slice(0, 500);
    await db.update(SENDS, { id: row.id }, { bounced_at: row.bounced_at || stamp, bounce_reason: reason });
    await db.update(SUBS, { ...person, status: ["subscribed", "disengaged"] }, { status: "bounced", status_reason: reason.slice(0, 200), status_at: stamp, updated_at: stamp });
    await d.suppress({ email: row.to_email, reason: "bounce", detail: reason });
  } else if (type === "email.complained") {
    await db.update(SENDS, { id: row.id }, { complained_at: row.complained_at || stamp });
    await db.update(SUBS, person, { status: "complained", status_reason: "Marked the newsletter as spam.", status_at: stamp, updated_at: stamp });
    await d.suppress({ email: row.to_email, reason: "complaint", detail: "spam complaint (brand newsletter)" });
  } else if (type === "email.opened") {
    // An open is a picture being loaded: some mail programs load it for
    // everybody, some for nobody. A direction, not a measure.
    await db.update(SENDS, { id: row.id }, { opened_at: row.opened_at || stamp, opens: (Number(row.opens) || 0) + 1 });
    await db.update(SUBS, person, { last_opened_at: stamp, unopened_streak: 0 });
  } else if (type === "email.clicked") {
    const slot = slotOf(data?.click?.link);
    const slots = Array.isArray(row.clicked_slots) ? row.clicked_slots : [];
    await db.update(SENDS, { id: row.id }, {
      clicked_at: row.clicked_at || stamp, clicks: (Number(row.clicks) || 0) + 1,
      clicked_slots: slot && !slots.includes(slot) ? [...slots, slot] : slots,
    });
    await db.update(SUBS, person, { last_clicked_at: stamp, unopened_streak: 0 });
  } else {
    return null;
  }
  return { id: row.id, subscriber_id: row.subscriber_id };
}

// -------------------------------------------------------------- unsubscribe --

const APP_NOTE = "brand newsletter (linkable-ops)";

// The app's own way of turning one list off (TurnEmailListOff in service-grpc
// services/email_preferences.go): add "product_news" to the address's lists;
// a row that already stops everything stays as it is. A row with no lists
// from anywhere else stops outreach only, so it keeps that and gains this.
const APP_OPT_OUT_SQL = `
  INSERT INTO email_opt_outs (email, source, note, lists)
  VALUES (lower(trim($1)), 'unsubscribe_link', $2, ARRAY['product_news'])
  ON CONFLICT (email) DO UPDATE SET lists = CASE
    WHEN email_opt_outs.lists IS NULL AND email_opt_outs.source IN ('unsubscribe_link', 'ops', 'reply') THEN NULL
    WHEN email_opt_outs.lists IS NULL THEN ARRAY['outreach', 'product_news']
    ELSE array_append(array_remove(email_opt_outs.lists, 'product_news'), 'product_news') END`;

// Signing up again takes back only what the newsletter's own unsubscribe
// link wrote. A choice made in the app's settings is the brand's, and stays.
const APP_OPT_IN_SQL = `
  DELETE FROM email_opt_outs
   WHERE email = lower(trim($1)) AND source = 'unsubscribe_link' AND note = $2 AND lists = ARRAY['product_news']`;

async function tellApp(sql, email, query) {
  try {
    await query(sql, [email, APP_NOTE]);
    return true;
  } catch (err) {
    console.error("[brand-newsletter] telling the app about a newsletter choice failed:", err.message);
    return false;
  }
}

/**
 * The link in every newsletter. Leaving the newsletter stops the newsletter
 * and the app's own product news, and nothing else: the address is not put
 * on the do-not-write list, so a conversation the brand started with us
 * carries on. Answers the same whether the link is known or not, and doing
 * it twice changes nothing.
 */
export async function unsubscribeNewsletter(token, { now = new Date(), deps = {}, reason = "Used the unsubscribe link." } = {}) {
  if (!/^[a-f0-9]{32}$/.test(String(token || ""))) return { found: false };
  const d = using(deps);
  const { db } = d;
  const person = (await db.all(SUBS, { where: { unsub_token: token } }))[0];
  if (!person) return { found: false };
  if (person.status !== "unsubscribed") {
    const stamp = iso(now);
    await db.update(SUBS, { id: person.id }, { status: "unsubscribed", status_reason: reason, status_at: stamp, unsubscribed_at: stamp, updated_at: stamp });
    // On the last edition they got, for that edition's unsubscribe rate.
    const last = (await db.all(SENDS, { where: { subscriber_id: person.id }, order: "created_at" })).filter((s) => s.sent_at).pop();
    if (last && !last.unsubscribed_at) await db.update(SENDS, { id: last.id }, { unsubscribed_at: stamp });
  }
  await tellApp(APP_OPT_OUT_SQL, person.email, d.query);
  return { found: true };
}

const THANKS = "Thanks. You’re on the list for our weekly newsletter.";

/**
 * The website's sign-up form. Anybody can call it, so it does very little:
 * one address onto the list as "organic". An address that left through the
 * unsubscribe link may come back this way (it is their own doing); one that
 * bounced, complained or was removed by the team stays out. The answer is
 * the same in every case, so the form cannot be used to find out who is on
 * the list. `company` is a field people never see: only a robot fills it.
 */
export async function subscribe({ email, page, company, now = new Date(), deps = {} } = {}) {
  if (String(company || "").trim()) return { ok: true, message: THANKS, ignored: true };
  const address = normalEmail(email);
  const problem = emailProblem(address);
  if (problem) throw fail(400, problem);
  const d = using(deps);
  const { db } = d;
  const stamp = iso(now);
  const where = short([...String(page || "")].filter((c) => c >= " " && c !== "<" && c !== ">").join(""), 200);
  const existing = (await db.all(SUBS, { where: { email: address } }))[0];
  if (!existing) {
    await db.insert(SUBS, {
      email: address, source: "organic", source_detail: where, status: "subscribed", unsub_token: newToken(),
      lifecycle: null, created_at: stamp, updated_at: stamp,
    });
  } else if (["unsubscribed", "disengaged"].includes(existing.status) && existing.status_reason !== REMOVED_BY_TEAM) {
    await db.update(SUBS, { id: existing.id }, {
      status: "subscribed", status_reason: "Signed up again on the website.", status_at: stamp, unsubscribed_at: null,
      unopened_streak: 0, updated_at: stamp,
    });
    await tellApp(APP_OPT_IN_SQL, address, d.query);
  }
  return { ok: true, message: THANKS };
}

// ------------------------------------------------------------------ numbers --

/** n out of d as a percentage with one decimal; null when there is nothing
 *  to divide by, so the page shows a dash and never "NaN". Pure. */
export function rate(n, d) {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}

/** One edition's numbers from its rows. Pure. */
export function editionNumbers(sends) {
  const sent = sends.filter((s) => s.sent_at);
  const count = (key) => sent.filter((s) => s[key]).length;
  const clickedOn = (test) => sent.filter((s) => (s.clicked_slots || []).some(test)).length;
  const delivered = count("delivered_at");
  const out = {
    sent: sent.length, delivered, bounces: count("bounced_at"), complaints: count("complained_at"),
    opened: count("opened_at"), clicked: count("clicked_at"), unsubscribed: count("unsubscribed_at"),
    // The two the brief asks for that nothing records (website visits, calls
    // booked): the clicks that lead to them are shown in their place.
    blog_clicks: clickedOn((slot) => slot.startsWith("article-")),
    call_clicks: clickedOn((slot) => slot === "book-call"),
  };
  return {
    ...out,
    delivery_rate: rate(delivered, sent.length),
    open_rate: rate(out.opened, delivered),
    click_rate: rate(out.clicked, delivered),
    unsubscribe_rate: rate(out.unsubscribed, delivered),
  };
}

/**
 * What an edition's readers went on to do, from the app: brands that
 * registered, launched their first campaign or started paying after the
 * edition went out, and that either clicked a link in it or signed up with
 * its tag (utm_campaign "brand-<period>"). Pure.
 */
export function editionOutcomes(edition, clickers, users, facts) {
  const from = edition.sending_started_at ? new Date(edition.sending_started_at).getTime() : null;
  const out = { registrations: 0, campaigns_activated: 0, paid_conversions: 0 };
  if (from == null) return out;
  const after = (v) => !!v && new Date(v).getTime() >= from;
  for (const u of users || []) {
    const tagged = String(u.utm_source || "").toLowerCase() === "newsletter" && u.utm_campaign === `brand-${edition.period}`;
    if (!tagged && !clickers.has(normalEmail(u.email))) continue;
    if (after(u.created)) out.registrations += 1;
    if (after(u.first_campaign_at)) out.campaigns_activated += 1;
    const f = facts.get(normalEmail(u.email));
    if (after(u.paid_since) && f && planState(f).paying) out.paid_conversions += 1;
  }
  return out;
}

const mondayOf = (date) => {
  const d = new Date(date);
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  m.setUTCDate(m.getUTCDate() - ((m.getUTCDay() + 6) % 7));
  return m;
};

/** People added and people lost per week, newest week first. Pure. */
export function growthByWeek(subscribers, now = new Date(), weeks = 8) {
  const out = [];
  const first = mondayOf(now).getTime();
  for (let i = 0; i < weeks; i++) {
    const start = first - i * 7 * DAY;
    const within = (v) => { const t = v ? new Date(v).getTime() : NaN; return t >= start && t < start + 7 * DAY; };
    const added = subscribers.filter((s) => within(s.created_at)).length;
    const lost = subscribers.filter((s) => s.status !== "subscribed" && within(s.status_at || s.unsubscribed_at)).length;
    out.push({ week: periodFor(new Date(start)), from: ymd(start), added, lost, net: added - lost });
  }
  return out;
}

const NOT_RECORDED = "Visits to the blog and calls booked are not recorded anywhere we can read: the website has no visit counter we can ask, and the calendar is not connected. Clicks on the articles and on “Book a call” are shown in their place.";

/** The brief's numbers (section 12) for the page. */
export async function numbers({ weeks = 12, now = new Date(), deps = {}, subscribers = null } = {}) {
  const d = using(deps);
  const { db } = d;
  const people = subscribers || await db.all(SUBS, { columns: "id,status,source,lifecycle,created_at,status_at,unsubscribed_at" });
  const since = ymd(new Date(now).getTime() - weeks * 7 * DAY);
  const editions = (await db.all(EDITIONS, { order: "send_on" })).filter((e) => e.send_on >= since).reverse();
  const went = editions.filter((e) => ["sending", "sent"].includes(e.status));
  const rows = await db.all(SENDS, {
    where: { edition_id: went.map((e) => e.id) },
    columns: "edition_id,to_email,sent_at,delivered_at,bounced_at,complained_at,opened_at,clicked_at,clicked_slots,unsubscribed_at",
  });
  const byEdition = new Map();
  for (const r of rows) byEdition.set(r.edition_id, [...(byEdition.get(r.edition_id) || []), r]);

  // What the readers went on to do, from the app. Missing when the app's
  // database cannot be read: the rest of the page still shows.
  let users = null;
  let facts = new Map();
  let outcomesNote = "";
  try {
    const clicked = [...new Set(rows.filter((r) => r.clicked_at).map((r) => normalEmail(r.to_email)))];
    users = went.length ? await d.signups(clicked) : [];
    facts = users.length ? factsByEmail(await d.facts()) : facts;
  } catch (err) {
    console.error("[brand-newsletter] reading outcomes from the app failed:", err.message);
    outcomesNote = "The app’s database could not be read just now, so registrations, campaigns and paid conversions are missing.";
  }

  const list = editions.map((e) => {
    const mine = byEdition.get(e.id) || [];
    const clickers = new Set(mine.filter((r) => r.clicked_at).map((r) => normalEmail(r.to_email)));
    return {
      id: e.id, period: e.period, send_on: e.send_on, status: e.status, subject: e.subject, note: e.note,
      ...editionNumbers(mine),
      ...(users ? editionOutcomes(e, clickers, users, facts) : { registrations: null, campaigns_activated: null, paid_conversions: null }),
    };
  });
  const sum = (key) => (list.some((e) => e[key] != null) ? list.reduce((n, e) => n + (Number(e[key]) || 0), 0) : null);
  const totals = Object.fromEntries(["sent", "delivered", "bounces", "complaints", "opened", "clicked", "unsubscribed",
    "blog_clicks", "call_clicks", "registrations", "campaigns_activated", "paid_conversions"].map((k) => [k, sum(k)]));
  return {
    total_subscribers: people.filter((s) => s.status === "subscribed").length,
    growth: growthByWeek(people, now, Math.min(weeks, 8)),
    editions: list,
    totals: {
      ...totals,
      delivery_rate: rate(totals.delivered, totals.sent), open_rate: rate(totals.opened, totals.delivered),
      click_rate: rate(totals.clicked, totals.delivered), unsubscribe_rate: rate(totals.unsubscribed, totals.delivered),
    },
    blog_traffic: null,
    calls_booked: null,
    note: NOT_RECORDED,
    outcomes_note: outcomesNote,
  };
}

/** How many people are on the list, by status, and the subscribed ones by
 *  where they came from and by stage. Pure. */
export function audienceCounts(subscribers) {
  const out = { total: subscribers.length, by_status: {}, by_source: {}, by_lifecycle: {} };
  const add = (bag, key) => { bag[key] = (bag[key] || 0) + 1; };
  for (const s of subscribers) {
    add(out.by_status, s.status);
    if (s.status !== "subscribed") continue;
    add(out.by_source, s.source);
    add(out.by_lifecycle, s.lifecycle || "unregistered");
  }
  return out;
}

// --------------------------------------------------------------- the page --

const PREVIEW_TOKEN = "0".repeat(32);

/** The email as one kind of reader gets it, for the page and for a test. */
function previewOf(edition, as) {
  const lifecycle = LIFECYCLES.includes(as) ? as : "unregistered";
  const unsubUrl = unsubscribeUrl(PREVIEW_TOKEN);
  return { as: lifecycle, ...renderEdition(edition, { lifecycle, unsubUrl, prefsUrl: lifecycle === "unregistered" ? unsubUrl : APP_PREFERENCES }) };
}

/** Everything the Brand newsletter page shows. */
export async function overview({ as = "unregistered", now = new Date(), deps = {} } = {}) {
  const d = using(deps);
  const { db } = d;
  const settings = await readSettings(db);
  const period = periodFor(now);
  const edition = (await db.all(EDITIONS, { where: { period } }))[0] || null;
  const people = await db.all(SUBS, { columns: "id,status,source,lifecycle,created_at,status_at,unsubscribed_at" });
  const hasContent = !!edition && ((edition.articles || []).length > 0 || (edition.updates || []).length > 0);
  return {
    settings, limits: LIMITS, text_limits: TEXT_LIMITS,
    period, send_on: sendDateFor(period), today: ymd(now),
    edition,
    preview: hasContent ? (({ as: a, subject, html }) => ({ as: a, subject, html }))(previewOf(edition, as)) : null,
    stages: LIFECYCLES.map((key) => ({ key, label: LIFECYCLE_LABELS[key] })),
    audience: audienceCounts(people),
    numbers: await numbers({ now, deps, subscribers: people }),
  };
}

async function editionById(db, id) {
  const edition = (await db.all(EDITIONS, { where: { id } }))[0];
  if (!edition) throw fail(404, "That edition doesn’t exist.");
  return edition;
}

const tooLong = (label, max) => fail(400, `Keep the ${label} to ${max} characters or fewer.`);
const written = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * A person's changes to an edition: the subject, the preview line, the
 * introduction, each summary, and which articles and updates stay (one left
 * out of the list is removed; nothing can be added). Only before it starts
 * going out. Changing an approved edition takes the approval back: what was
 * approved is no longer what would be sent.
 */
export async function editEdition(id, body = {}, admin = null, { deps = {}, now = new Date() } = {}) {
  const { db } = using(deps);
  const edition = await editionById(db, id);
  if (!["draft", "approved"].includes(edition.status)) throw fail(409, "This edition is already going out or finished, so it can’t be changed.");
  const patch = {};
  for (const [key, label] of [["subject", "subject line"], ["preview", "preview line"], ["intro", "introduction"]]) {
    if (!(key in body)) continue;
    const text = written(body[key]);
    if (!text && key !== "preview") throw fail(400, `Write the ${label}.`);
    if (text.length > TEXT_LIMITS[key]) throw tooLong(label, TEXT_LIMITS[key]);
    patch[key] = text;
  }
  const keep = (current, given, idKey, max) => {
    if (!Array.isArray(given)) return current;
    const out = [];
    for (const g of given) {
      const item = current.find((c) => String(c[idKey]) === String(g?.[idKey]));
      if (!item || out.some((o) => o[idKey] === item[idKey])) continue;
      const summary = "summary" in (g || {}) ? written(g.summary) : item.summary;
      if (summary.length > max) throw tooLong(`summary of “${item.title}”`, max);
      out.push({ ...item, summary });
    }
    return out;
  };
  const articles = keep(edition.articles || [], body.articles, "slug", TEXT_LIMITS.summary);
  const updates = keep(edition.updates || [], body.updates, "id", TEXT_LIMITS.update);
  if (!articles.length && !updates.length) throw fail(400, "An edition needs at least one article or update. To send nothing this week, skip it.");
  const stamp = iso(now);
  const [saved] = await db.update(EDITIONS, { id: edition.id, status: edition.status }, {
    ...patch, articles, updates, status: "draft", approved_by: null, approved_at: null, edited_by: who(admin), updated_at: stamp,
  });
  if (!saved) throw fail(409, "This edition changed while you were editing. Reload the page and try again.");
  return { edition: saved, approval_taken_back: edition.status === "approved" };
}

/** A person's yes. Without it nothing goes out. */
export async function approveEdition(id, admin = null, { deps = {}, now = new Date() } = {}) {
  const { db } = using(deps);
  const edition = await editionById(db, id);
  if (edition.status === "approved") return { edition };
  if (edition.status !== "draft") throw fail(409, "Only a draft can be approved.");
  if (edition.send_on < ymd(now)) throw fail(409, "This edition’s Thursday has passed, so it can no longer be sent.");
  if (!(edition.articles || []).length && !(edition.updates || []).length) throw fail(400, "There is nothing in this edition to send.");
  if (!written(edition.subject)) throw fail(400, "Write the subject line first.");
  const stamp = iso(now);
  const [saved] = await db.update(EDITIONS, { id: edition.id, status: "draft" }, { status: "approved", approved_by: who(admin), approved_at: stamp, updated_at: stamp });
  if (!saved) throw fail(409, "This edition changed just now. Reload the page and try again.");
  return { edition: saved };
}

export async function unapproveEdition(id, admin = null, { deps = {}, now = new Date() } = {}) {
  const { db } = using(deps);
  const edition = await editionById(db, id);
  if (edition.status === "draft") return { edition };
  if (edition.status === "sending") throw fail(409, "It has started going out. To stop it, turn the newsletter switch off.");
  if (edition.status !== "approved") throw fail(409, "This edition is not waiting to be sent.");
  const [saved] = await db.update(EDITIONS, { id: edition.id, status: "approved" }, { status: "draft", approved_by: null, approved_at: null, edited_by: who(admin), updated_at: iso(now) });
  if (!saved) throw fail(409, "It has just started going out. To stop it, turn the newsletter switch off.");
  return { edition: saved };
}

export async function skipEdition(id, admin = null, { deps = {}, now = new Date() } = {}) {
  const { db } = using(deps);
  const edition = await editionById(db, id);
  if (edition.status === "skipped") return { edition };
  if (!["draft", "approved"].includes(edition.status)) throw fail(409, "It has started going out, so it can’t be skipped. To stop it, turn the newsletter switch off.");
  const [saved] = await db.update(EDITIONS, { id: edition.id, status: edition.status }, {
    status: "skipped", approved_by: null, approved_at: null, updated_at: iso(now),
    note: `Skipped by ${who(admin) || "the team"}. No newsletter goes out this week.`,
  });
  if (!saved) throw fail(409, "This edition changed just now. Reload the page and try again.");
  return { edition: saved };
}

/** The edition as one kind of reader gets it, to the signed-in person's own
 *  address and nobody else. Kept off every record. */
export async function sendTest(id, { as = "unregistered", admin = null, deps = {} } = {}) {
  const d = using(deps);
  const edition = await editionById(d.db, id);
  const to = normalEmail(admin?.email);
  if (emailProblem(to)) throw fail(400, "Your account has no email address to send a test to.");
  if (!(edition.articles || []).length && !(edition.updates || []).length) throw fail(400, "There is nothing in this edition to send.");
  const mail = previewOf(edition, as);
  const res = await d.send({
    from: `Linkable <${MAILBOXES.brand}>`, to: [to], reply_to: nudgeReplyTo(),
    subject: `[Test] ${mail.subject}`, html: mail.html, text: mail.text,
  });
  if (!res?.ok) {
    console.error("[brand-newsletter] the test email failed:", res?.error);
    throw fail(502, "The test email could not be sent. Try again in a moment.");
  }
  return { sent_to: to, as: mail.as };
}

const STATUSES = ["subscribed", "unsubscribed", "bounced", "complained", "disengaged"];
const SOURCES = ["acquisition", "organic", "linkable"];
export const SUBSCRIBERS_PAGE = 50;

/** One page of the list, 50 at a time, filtered by the database. */
export async function listSubscribers({ page = 1, status = "", source = "", q = "", deps = {} } = {}) {
  const { db } = using(deps);
  const where = {};
  if (STATUSES.includes(status)) where.status = status;
  if (SOURCES.includes(source)) where.source = source;
  const n = Math.max(1, Number.parseInt(page, 10) || 1);
  const got = await db.page(SUBS, {
    where, search: { text: String(q || "").slice(0, 80), columns: ["email", "brand_name"] },
    order: "created_at", from: (n - 1) * SUBSCRIBERS_PAGE, size: SUBSCRIBERS_PAGE,
  });
  return {
    page: n, page_size: SUBSCRIBERS_PAGE, total: got.total,
    items: got.items.map(({ unsub_token: _token, ...rest }) => rest),
  };
}

/** Taken off the list by the team. They stay off: the weekly refresh never
 *  puts anybody back, and the website's form does not either. */
export async function removeSubscriber(id, admin = null, { deps = {}, now = new Date() } = {}) {
  const { db } = using(deps);
  const person = (await db.all(SUBS, { where: { id } }))[0];
  if (!person) throw fail(404, "That person isn’t on the list.");
  if (person.status === "unsubscribed") return { id, status: person.status };
  const stamp = iso(now);
  await db.update(SUBS, { id }, { status: "unsubscribed", status_reason: REMOVED_BY_TEAM, status_at: stamp, unsubscribed_at: stamp, updated_at: stamp });
  return { id, status: "unsubscribed", by: who(admin) };
}

// ---------------------------------------------------------- product updates --

/** Why an update cannot be saved; "" when it can. Pure. */
export function updateProblem({ title, summary, url, status }) {
  if (!written(title)) return "Give the update a title.";
  if (written(title).length > 80) return "Keep the title to 80 characters or fewer.";
  if (written(summary).length > 400) return "Keep the text to 400 characters or fewer.";
  if (status === "published" && !written(summary)) return "Write what changed before publishing: the newsletter’s summary is made from this text only.";
  // Only our own pages: the newsletter links to what we published, nothing else.
  if (!/^https:\/\/((www|app)\.)?linkable\.link(\/[^\s"<>]*)?$/.test(String(url || ""))) return "The link must be a page on linkable.link, starting with https://.";
  if (status && !["draft", "published"].includes(status)) return "An update is either a draft or published.";
  return "";
}

export async function listUpdates({ deps = {} } = {}) {
  const { db } = using(deps);
  const items = await db.all(UPDATES, { order: "created_at" });
  return { items: items.reverse() };
}

/** Where an update sits on the website's What's new page: `u-` and the
 *  first eight characters of its id, so the link never changes when the
 *  title does. Pure. */
export function slugOf(update) {
  return `u-${String(update?.id ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8)}`;
}

/** The link an update is saved with. One left on the page's own address (or
 *  empty) points at the update's own entry there, so the newsletter's button
 *  lands on it; any other page of ours is kept as written. Pure. */
export function updateUrl(update, url) {
  const given = String(url || "").trim();
  return !given || given === WHATS_NEW_URL ? `${WHATS_NEW_URL}#${slugOf(update)}` : given;
}

/** Asks the website to draw its What's new page again. The update is saved
 *  whether or not that works: the website also checks on its own schedule. */
async function redrawSite(rebuild, reason) {
  try {
    await rebuild(reason);
  } catch (e) {
    console.error("[brand-newsletter] the website was not asked to rebuild:", e.message);
  }
}

/**
 * What the website's What's new page shows, for anybody who asks: published
 * updates whose day has come, newest first, 100 at most. Only what is
 * already public: no drafts, nobody's name, no times of writing.
 */
export async function publicUpdates({ deps = {}, now = new Date() } = {}) {
  const { db } = using(deps);
  const today = ymd(now);
  const rows = await db.all(UPDATES, { where: { status: "published" } });
  const updates = rows
    .filter((u) => u.status === "published" && u.published_on && String(u.published_on) <= today)
    .sort((a, b) => String(b.published_on).localeCompare(String(a.published_on)) || String(b.created_at || "").localeCompare(String(a.created_at || "")))
    .slice(0, 100)
    .map((u) => ({ id: u.id, title: u.title, summary: u.summary || "", url: u.url || WHATS_NEW_URL, published_on: String(u.published_on).slice(0, 10), anchor: slugOf(u) }));
  return { updates };
}

/** A new update (`id` null) or a change to one: its words, its link, and
 *  whether it is published. Published today unless a day is given. Anything
 *  that changes what the website shows (publishing, taking back, a change to
 *  a published update) asks the website to rebuild. */
export async function saveUpdate(id, body = {}, admin = null, { deps = {}, now = new Date() } = {}) {
  const { db, rebuild } = using(deps);
  const current = id ? (await db.all(UPDATES, { where: { id } }))[0] : null;
  if (id && !current) throw fail(404, "That update doesn’t exist.");
  const next = {
    title: written(body.title ?? current?.title), summary: written(body.summary ?? current?.summary),
    url: String(body.url ?? current?.url ?? WHATS_NEW_URL).trim() || WHATS_NEW_URL,
    status: body.status ?? current?.status ?? "draft",
  };
  const problem = updateProblem(next);
  if (problem) throw fail(400, problem);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.published_on || "")) ? body.published_on : current?.published_on || null;
  next.published_on = next.status === "published" ? day || ymd(now) : day;
  next.updated_at = iso(now);
  let update;
  if (current) {
    next.url = updateUrl(current, next.url);
    update = (await db.update(UPDATES, { id }, next))[0];
  } else {
    // The entry's place on the page is made from its id, which the database
    // gives out: save first, then write the link.
    update = await db.insert(UPDATES, { ...next, created_by: who(admin), created_at: iso(now) });
    const url = update ? updateUrl(update, next.url) : next.url;
    if (update && url !== update.url) update = (await db.update(UPDATES, { id: update.id }, { url }))[0] || { ...update, url };
  }
  if (current?.status === "published" || next.status === "published") await redrawSite(rebuild, "product update saved");
  return { update };
}

export async function deleteUpdate(id, { deps = {} } = {}) {
  const { db, rebuild } = using(deps);
  const current = (await db.all(UPDATES, { where: { id } }))[0];
  await db.remove(UPDATES, { id });
  if (current?.status === "published") await redrawSite(rebuild, "product update deleted");
  return { deleted: id };
}
