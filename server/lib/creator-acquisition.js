// Automated creator outreach: pillar 2 of the creator acquisition plan
// ("Automated Creator Outreach: Campaign Brief", Federico, 15 Dec 2026).
//
// The brief: write to 5,000 qualified UGC creators, micro-influencers and
// content creators, half in the UK and half in the US, across eight
// verticals, starting with 500. They are offered nothing but the product:
// no gift, no discount. Three emails over eight days.
//
// This file is the part before the emails, in the brief's order:
//   find     - searches Influencers Club with the brief's keywords, one
//              vertical and one country at a time, on Instagram and TikTok
//              (0.01 credits each). The cell furthest behind its share first.
//   enrich   - bio, a confirmed address and the date of the last post
//              (0.2 credits each). No post in 30 days: left out.
//   qualify  - Claude scores five things from 0 to 100; the weights, the
//              total and the 70 cut-off are applied here, in code.
//   enrol    - hands a qualified creator to our own sender
//              (lib/direct-outreach.js, wording "creator_acquisition") with
//              three brands of their category and country for email 2, best
//              score first, inside each vertical's and country's share.
// Registration stops the emails (trackOutcomes in direct-outreach.js); what
// happens after it (Discover, the first pitch, Pitch Pro) is the main app's.
//
// Team settings, all OFF until somebody turns them on:
//   acquisition_pipeline   - find, enrich and qualify by itself (spends credits).
//   acquisition_auto_send  - enrol qualified creators without a person's Send.
// And three numbers: acquisition_target (how many to write to in all: the
// brief starts with 500), acquisition_daily_credits and acquisition_daily_new.

import { supabase } from "./supabase.js";
import { cloudSqlQuery } from "./cloudsql.js";
import { claudeMessage } from "./anthropic.js";
import { discover, enrichProfile, COSTS } from "./influencers-club.js";
import { ACQUISITION_SEQUENCE } from "./direct-outreach.js";
import { COUNTRIES, askJson, firstNameFrom, profileProblem, SENDER } from "./strategic-partners.js";

export const TABLE = "creator_acquisition_candidates";
const SPEND = "creator_acquisition_spend";
const SETTINGS = "prospector_settings";
const OUTBOX = "prospector_outbox";
const PARTNERS = "strategic_partner_candidates";

// The brief's 5,000, and the 500 it starts with.
export const TOTAL = 5000;

// The brief's verticals and how many of the 5,000 each is. `brands` and
// `focus` are how the category reads in the emails ("relevant ___ brands",
// "your focus on ___"); `category` is the brand database's own name for it;
// `words` are what such a creator's posts are about, for the search.
export const VERTICALS = {
  beauty: { label: "Beauty & Skincare", share: 1000, brands: "beauty and skincare", focus: "beauty and skincare", category: "BEAUTY_SKINCARE",
    words: ["skincare", "makeup", "beauty", "haircare"] },
  wellness: { label: "Health & Wellness", share: 750, brands: "health and wellness", focus: "health and wellness", category: "HEALTH_WELLNESS",
    words: ["wellness", "supplements", "self care", "healthy living"] },
  fashion: { label: "Fashion & Accessories", share: 750, brands: "fashion and accessories", focus: "fashion and accessories", category: "FASHION_ACCESSORIES",
    words: ["fashion", "outfit", "style", "jewellery"] },
  fitness: { label: "Fitness & Sports", share: 500, brands: "fitness and sports", focus: "fitness and sports", category: "FITNESS_SPORTS",
    words: ["fitness", "workout", "gym", "activewear"] },
  food: { label: "Food & Drink", share: 500, brands: "food and drink", focus: "food and drink", category: "FOOD_BEVERAGE",
    words: ["food", "recipe", "foodie", "drinks"] },
  home: { label: "Home & Living", share: 500, brands: "home and living", focus: "home and living", category: "HOME_LIVING",
    words: ["home decor", "interiors", "homeware", "home styling"] },
  pets: { label: "Pets", share: 500, brands: "pet", focus: "pets", category: "PETS",
    words: ["dog", "cat", "pets", "puppy"] },
  baby: { label: "Baby & Parenting", share: 500, brands: "baby and parenting", focus: "baby and parenting", category: "BABY_PARENTING",
    words: ["mum life", "mom life", "baby", "parenting"] },
};

export const CREATOR_TYPES = { ugc: "UGC creator", influencer: "Micro-influencer", creator: "Content creator" };
export const ACQ_PLATFORMS = ["instagram", "tiktok"];
// The brand database's country codes.
const BRAND_COUNTRY = { UK: "GB", US: "US" };

export const DEFAULTS = {
  acquisition_pipeline: false,
  acquisition_auto_send: false,
  acquisition_target: 500,
  acquisition_daily_credits: 10,
  acquisition_daily_new: 25,
};
// The most a person can set, so a typo cannot spend the balance.
export const LIMITS = { acquisition_target: TOTAL, acquisition_daily_credits: 60, acquisition_daily_new: 30 };

// Scoring reads a written profile and fills a form: the small model's work.
export const SCORE_MODEL = "claude-haiku-5-5";
const SCORE_PRICE = { in: 0.1, out: 0.5 };

// The brief's search keywords, as the words a creator writes in their own
// bio. The high priority ones run twice as often.
export const SEARCHES = [
  ["UGC creator", "high", ["ugc creator", "ugc content creator", "ugc"]],
  ["UGC portfolio", "high", ["ugc portfolio", "portfolio"]],
  ["Content creator", "high", ["content creator", "digital creator"]],
  ["Brand collaborations", "high", ["collabs", "collaborations", "brand collaborations", "collab"]],
  ["Paid partnerships", "high", ["paid partnerships", "partnerships", "pr friendly", "business enquiries"]],
  ["Micro-influencer", "medium", ["micro influencer", "microinfluencer", "influencer"]],
  ["Lifestyle creator", "medium", ["lifestyle creator", "lifestyle content"]],
  ["Brand ambassador", "medium", ["brand ambassador", "ambassador"]],
].map(([text, priority, bio]) => ({ text, priority, bio }));
const SEARCH_SIZE = 50;
// The brief: 1,000 to 100,000 followers, at least 1% engagement for influencers.
const FOLLOWERS = { min: 1000, max: 100000 };
const MIN_ENGAGEMENT = 1;
const ENRICH_PER_RUN = 15;
const QUALIFY_PER_RUN = 20;
const RUN_MS = 42_000;
// Enrolling stops here, so a run always answers inside the 60 seconds it has.
const ENROL_BY_MS = 52_000;
// Found and not yet looked at: with this many waiting, no new search.
const BACKLOG_ENOUGH = 80;

// ---------------------------------------------------------------- settings --

export function settingProblem(key, value) {
  if (!(key in DEFAULTS)) return "That setting doesn’t exist.";
  if (typeof DEFAULTS[key] === "boolean") return typeof value === "boolean" ? "" : "Choose on or off.";
  if (!Number.isInteger(value) || value < 1 || value > LIMITS[key]) return `Choose a whole number from 1 to ${LIMITS[key].toLocaleString("en-GB")}.`;
  return "";
}

export async function readSettings() {
  const { data, error } = await supabase.from(SETTINGS).select("key,value").in("key", Object.keys(DEFAULTS));
  const out = { ...DEFAULTS };
  if (error) return out;
  for (const row of data || []) if (!settingProblem(row.key, row.value)) out[row.key] = row.value;
  return out;
}

export async function saveSetting(key, value, admin) {
  const problem = settingProblem(key, value);
  if (problem) { const e = new Error(problem); e.status = 400; throw e; }
  const { error } = await supabase.from(SETTINGS).upsert({
    key, value, updated_at: new Date().toISOString(), updated_by: admin?.name || admin?.email || null,
  }, { onConflict: "key" });
  if (error) throw new Error(error.message);
  return readSettings();
}

async function kept(key) {
  const { data } = await supabase.from(SETTINGS).select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

async function keep(key, value) {
  const { error } = await supabase.from(SETTINGS).upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) console.error(`[creator-acquisition] saving ${key} failed:`, error.message);
}

// ---------------------------------------------------------------- spending --

const day = (now = new Date()) => new Date(now).toISOString().slice(0, 10);

export async function spentToday(now = new Date()) {
  const { data } = await supabase.from(SPEND).select("credits").eq("day", day(now)).maybeSingle();
  return Number(data?.credits) || 0;
}

/** The day's ledger: the provider's credits and what Claude cost in dollars. */
export async function addSpend(credits, now = new Date(), aiUsd = 0) {
  if (!(credits > 0) && !(aiUsd > 0)) return;
  const { data } = await supabase.from(SPEND).select("credits,ai_usd").eq("day", day(now)).maybeSingle();
  const { error } = await supabase.from(SPEND).upsert(
    {
      day: day(now),
      credits: Math.round(((Number(data?.credits) || 0) + (credits > 0 ? credits : 0)) * 1000) / 1000,
      ai_usd: Math.round(((Number(data?.ai_usd) || 0) + (aiUsd > 0 ? aiUsd : 0)) * 10000) / 10000,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "day" },
  );
  if (error) console.error("[creator-acquisition] recording the spend failed:", error.message);
}

// ---------------------------------------------------------------- shares --

/** How many of `target` one vertical is in one country: the brief's shares,
 *  each split equally between the UK and the US. Pure. */
export function cellShare(vertical, target = DEFAULTS.acquisition_target) {
  const v = VERTICALS[vertical];
  return v ? Math.round((v.share / TOTAL) * target / Object.keys(COUNTRIES).length) : 0;
}

const cellKey = (vertical, country) => `${vertical}:${country}`;

/** People per vertical and country: `have` counts those written to or ready
 *  to be, `waiting` those found and not yet judged. */
export async function cellCounts() {
  const out = { have: {}, waiting: {}, enrolled: {}, total: 0, today: 0, first: null };
  for (let from = 0; from < 40000; from += 1000) {
    const { data, error } = await supabase.from(TABLE).select("vertical,sought,country,status,enrolled_at")
      .in("status", ["found", "enriched", "qualified", "enrolled"]).range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of data || []) {
      if (r.status === "found" || r.status === "enriched") {
        const k = cellKey(r.sought, r.country);
        out.waiting[k] = (out.waiting[k] || 0) + 1;
        continue;
      }
      const k = cellKey(r.vertical, r.country);
      out.have[k] = (out.have[k] || 0) + 1;
      if (r.status !== "enrolled") continue;
      out.enrolled[k] = (out.enrolled[k] || 0) + 1;
      out.total += 1;
      if (r.enrolled_at >= `${day()}T00:00:00`) out.today += 1;
      if (!out.first || r.enrolled_at < out.first) out.first = r.enrolled_at;
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}

// ---------------------------------------------------------------- finding --

/**
 * Which search runs next: the vertical and country furthest behind its
 * share (counting a fifth of the people still waiting to be judged, about
 * what qualifies), then, for that cell, the keyword and platform searched
 * least, a high priority keyword counting half as much per run. Null when
 * every cell has its share. Pure.
 */
export function nextSearch(state = {}, counts = { have: {}, waiting: {} }, target = DEFAULTS.acquisition_target) {
  let cell = null;
  for (const vertical of Object.keys(VERTICALS)) {
    for (const country of Object.keys(COUNTRIES)) {
      const share = cellShare(vertical, target);
      const k = cellKey(vertical, country);
      const have = (counts.have[k] || 0) + (counts.waiting[k] || 0) / 5;
      const need = share ? (share - have) / share : 0;
      if (need > 0 && (!cell || need > cell.need)) cell = { vertical, country, need };
    }
  }
  if (!cell) return null;
  let best = null;
  SEARCHES.forEach((s, i) => {
    for (const platform of ACQ_PLATFORMS) {
      const key = `${cell.vertical}:${cell.country}:${i}:${platform}`;
      const runs = Number(state[key]) || 0;
      const weight = s.priority === "high" ? runs : runs * 2 + 1;
      if (!best || weight < best.weight) best = { key, text: s.text, bio: s.bio, platform, runs, weight, ...cell };
    }
  });
  return best;
}

async function allHandles(platform) {
  const out = [];
  for (let from = 0; from < 60000; from += 1000) {
    const { data, error } = await supabase.from(TABLE).select("handle").eq("platform", platform).range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []).map((r) => r.handle));
    if (!data || data.length < 1000) break;
  }
  // The gifted campaign's people (pillar 1) are left out of this one.
  const { data: partners } = await supabase.from(PARTNERS).select("handle").eq("platform", platform).limit(5000);
  out.push(...(partners || []).map((r) => r.handle));
  return out;
}

/** One search, when there is budget for it and not enough people waiting. */
export async function findCandidates({ budget, target = DEFAULTS.acquisition_target, search = discover, now = new Date() } = {}) {
  const cost = SEARCH_SIZE * COSTS.CREDITS_PER_CREATOR;
  if (budget < cost) return { skipped: "the day’s credits are used" };
  const counts = await cellCounts();
  const waiting = Object.values(counts.waiting).reduce((a, b) => a + b, 0);
  if (waiting >= BACKLOG_ENOUGH) return { skipped: "enough people are waiting to be looked at" };

  const value = await kept("acquisition_search_state");
  const state = value && typeof value === "object" ? value : {};
  const pick = nextSearch(state, counts, target);
  if (!pick) return { skipped: "every vertical has its share" };
  const known = await allHandles(pick.platform);
  const found = await search({
    platform: pick.platform,
    bio_keywords: pick.bio, caption_keywords: VERTICALS[pick.vertical].words, locations: [COUNTRIES[pick.country]],
    followers_min: FOLLOWERS.min, followers_max: FOLLOWERS.max,
    // The provider's shortest window; the 30 days are checked on the profile.
    last_post: "90", has_email: true, exclude_handles: known,
  }, SEARCH_SIZE);
  await addSpend(found.creditsSpent, now);
  await keep("acquisition_search_state", { ...state, [pick.key]: pick.runs + 1 });

  const seen = new Set(known);
  const rows = found.creators.filter((c) => !seen.has(c.handle)).map((c) => ({
    handle: c.handle, platform: pick.platform, country: pick.country, sought: pick.vertical, search: pick.text,
    full_name: c.full_name, followers: c.followers, engagement: c.engagement, status: "found",
    credits: COSTS.CREDITS_PER_CREATOR,
  }));
  if (rows.length) {
    const { error } = await supabase.from(TABLE).upsert(rows, { onConflict: "platform,handle", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return { search: pick.text, vertical: pick.vertical, platform: pick.platform, country: pick.country, found: rows.length, credits: found.creditsSpent };
}

// ---------------------------------------------------------------- enriching --

export async function patch(id, fields) {
  const { error } = await supabase.from(TABLE).update({ ...fields, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Why a profile that was read is not looked at further; "" when it is. Pure. */
export function creatorProblem(got, now = new Date()) {
  const why = profileProblem(got, now);
  if (why) return why;
  if (got.followers && (got.followers < FOLLOWERS.min || got.followers > FOLLOWERS.max)) return "Their following is outside 1,000 to 100,000.";
  return "";
}

/** Bio and email for the people found, oldest first, within the budget. */
export async function enrichCandidates({ budget, lookup = enrichProfile, limit = ENRICH_PER_RUN, now = new Date(), until = Infinity } = {}) {
  const most = Math.min(limit, Math.floor(budget / COSTS.CREDITS_PER_PROFILE));
  if (most < 1) return { skipped: "the day’s credits are used" };
  const { data, error } = await supabase.from(TABLE).select("id,handle,platform,credits").eq("status", "found")
    .order("found_at", { ascending: true }).limit(most);
  if (error) throw new Error(error.message);
  const out = { looked: 0, kept: 0, credits: 0 };
  for (const row of data || []) {
    if (Date.now() > until) break;
    const got = await lookup(row.handle, { platform: row.platform });
    if (!got.ok) {
      // Stopped by the provider (no credits, the day's limit, fair use):
      // leave everyone as they are and try again at the next run.
      if (got.stop) { out.stopped = got.code; break; }
      await patch(row.id, { status: "no_email", skip_reason: `The profile could not be read (${got.code}).`, enriched_at: new Date().toISOString() });
      continue;
    }
    out.looked += 1;
    out.credits += got.creditsSpent;
    await addSpend(got.creditsSpent, now);
    const why = creatorProblem(got, now);
    if (!why) out.kept += 1;
    await patch(row.id, {
      status: why ? "no_email" : "enriched",
      skip_reason: why || null,
      email: got.email || null, email_status: got.emailStatus, biography: got.biography,
      full_name: got.fullName || undefined, followers: got.followers || undefined,
      engagement: got.engagement ?? undefined, category: got.category, verified: got.verified,
      links: got.links, last_post_at: got.lastPostAt || null, credits: Number(row.credits || 0) + got.creditsSpent,
      enriched_at: new Date().toISOString(),
    });
  }
  return out;
}

// ---------------------------------------------------------------- qualifying --

// The brief's five criteria and their weights (they add up to 100).
export const WEIGHTS = { content: 30, experience: 25, intent: 25, engagement: 10, consistency: 10 };
export const QUALIFY_AT = 70;
export const PRIORITY_AT = 85;

const QUALIFY_RULES = `You help Linkable choose which content creators to write to. Linkable's tool Pitch helps creators find brands, reach the decision-maker there and send personalised pitches to win paid partnerships. We are looking for independent UGC creators, micro-influencers and content creators who already treat content as a business and are likely to pitch brands themselves. A brand, a shop, an agency, a talent manager, a meme or repost page, a personal account with no commercial side, or someone who teaches other creators for a living is not who we want.

You are given one profile from Instagram or TikTok: name, bio, the platform's category, followers, engagement rate, links, how long ago they last posted, and what the search that found them was looking for. Judge only from what is there. A bio is a few lines: it rarely lists clients or shows the work itself, so when the profile is silent on something, score it in the middle as told below instead of low. Score low only for what the profile shows against them.

Score each from 0 to 100:
- content: how original and commercially usable their content is likely to be. A creator who names a clear niche and describes what they make (a UGC creator in beauty, product demos, recipes) scores 75 or more; with a portfolio or a described style, 85 or more. When the bio itself names no niche (you only know their subject from the search), score 60. A vague or empty profile scores 50 or less.
- experience: evidence of earlier brand work. A named brand, an "as seen with" line, a management or agency contact, a UGC portfolio, an ambassador role or a brand's discount code scores 80 or more. Someone who presents as a working UGC creator or takes business enquiries, with no client named, scores 65: that is the usual case. Score under 50 only when the profile shows a beginner or a hobby account.
- intent: signs they want paid brand work now: "UGC creator", a portfolio or media kit link, a business email in the bio, "collabs", "PR friendly", "open to partnerships", rates. Two or more of these score 85 or more; one scores 70. When their main business is plainly something else (selling courses or lessons, a salon, a shop, a service), score 45 whatever else the bio says.
- engagement: authentic, relevant interaction with their audience, from the engagement rate and the size of the following. For a UGC creator, who sells content rather than reach, give 65 whatever the rate, unless the following looks bought (over 20,000 followers with a rate under 0.2%), which scores 15. For an influencer: under 1% scores 40, 1% to 3% scores 65, above 3% scores 80 or more.
- consistency: how regularly and recently they post. A post in the last 7 days scores 85, in the last 30 days 70, older 40, unknown 60.

vertical: the one their content fits best: "beauty" (beauty and skincare), "wellness" (health and wellness), "fashion" (fashion and accessories), "fitness" (fitness and sports), "food" (food and drink), "home" (home and living), "pets", "baby" (baby and parenting). When the bio names several, take the first that is one of these. When the bio names none, take the one the search was looking for, because their posts are about it. Use "none" only when the profile shows their subject is something else.

creator_type: "ugc" (makes content for brands to use, whatever their following), "influencer" (posts to their own audience), "creator" (a content creator who is neither plainly).

first_name: the person's first name when the profile's name is plainly a person's name; otherwise an empty string.

evidence: the one earlier collaboration or piece of content from the profile that best shows who they are, in under 12 words, or an empty string when the profile shows none.

reason: one plain sentence a colleague can read to see why you scored it this way.`;

const QUALIFY_SCHEMA = {
  type: "object",
  properties: {
    content: { type: "integer" },
    experience: { type: "integer" },
    intent: { type: "integer" },
    engagement: { type: "integer" },
    consistency: { type: "integer" },
    vertical: { type: "string", enum: [...Object.keys(VERTICALS), "none"] },
    creator_type: { type: "string", enum: Object.keys(CREATOR_TYPES) },
    first_name: { type: "string" },
    evidence: { type: "string" },
    reason: { type: "string" },
  },
  required: ["content", "experience", "intent", "engagement", "consistency", "vertical", "creator_type", "first_name", "evidence", "reason"],
  additionalProperties: false,
};

const points = (n) => (Number.isInteger(n) && n >= 0 && n <= 100 ? n : 0);

/** The verdict on one answer from the model: the brief's weights and its 70
 *  cut-off, applied here. Pure. */
export function verdict(out, profile = {}) {
  const scores = Object.fromEntries(Object.keys(WEIGHTS).map((k) => [k, points(out[k])]));
  const total = Math.round(Object.entries(WEIGHTS).reduce((sum, [k, w]) => sum + scores[k] * w, 0) / 100);
  const vertical = out.vertical in VERTICALS ? out.vertical : "";
  const type = out.creator_type in CREATOR_TYPES ? out.creator_type : "creator";
  const rate = Number(profile.engagement);
  let why = "";
  if (!vertical) why = "Their content is not in one of the eight verticals.";
  else if (total < QUALIFY_AT) why = `Scored ${total} of 100, under ${QUALIFY_AT}.`;
  // The brief's 1% is for influencers; a UGC creator sells content, not reach.
  else if (type === "influencer" && Number.isFinite(rate) && rate > 0 && rate < MIN_ENGAGEMENT) why = `Engagement is under ${MIN_ENGAGEMENT}%.`;
  return { qualified: !why, priority: !why && total >= PRIORITY_AT, scores, total, vertical, type, why };
}

/** "3 days ago", from the date of the last post. Pure. */
export function lastPostWords(lastPostAt, now = new Date()) {
  if (!lastPostAt) return "unknown";
  const days = Math.floor((new Date(now).getTime() - new Date(lastPostAt).getTime()) / 86400000);
  if (!Number.isFinite(days)) return "unknown";
  return days <= 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
}

function profileText(row, now = new Date()) {
  const sought = VERTICALS[row.sought];
  return [
    `Found on: ${row.platform === "tiktok" ? "TikTok" : "Instagram"}`,
    `Handle: @${row.handle}`,
    `Name: ${row.full_name || "(none)"}`,
    `Country: ${COUNTRIES[row.country] || row.country}`,
    `Category: ${row.category || "(none)"}`,
    `Followers: ${row.followers || "unknown"}`,
    `Engagement rate: ${row.engagement != null ? `${row.engagement}%` : "unknown"}`,
    `Last post: ${lastPostWords(row.last_post_at, now)}`,
    `Found by a search for: "${row.search || ""}" in the bio and posts about ${sought ? sought.words.join(", ") : "(unknown)"}`,
    `Links: ${(row.links || []).join(", ") || "(none)"}`,
    `Bio:\n${row.biography || "(empty)"}`,
  ].join("\n");
}

/** Claude reads each enriched profile; the verdict is taken in code. */
export async function qualifyCandidates({ ask = claudeMessage, limit = QUALIFY_PER_RUN, until = Infinity, now = new Date() } = {}) {
  const { data, error } = await supabase.from(TABLE).select("*").eq("status", "enriched")
    .order("enriched_at", { ascending: true }).limit(limit);
  if (error) throw new Error(error.message);
  const out = { read: 0, qualified: 0, rejected: 0 };
  for (const row of data || []) {
    if (Date.now() > until) break;
    let got;
    try {
      got = await askJson(ask, QUALIFY_RULES, profileText(row, now), QUALIFY_SCHEMA, { model: SCORE_MODEL, price: SCORE_PRICE });
    } catch (err) {
      out.error = String(err.message).slice(0, 160);
      break; // the key or the service: the next run tries again
    }
    out.read += 1;
    await addSpend(0, now, got.cost);
    if (!got.answer) {
      await patch(row.id, { status: "rejected", reason: "The profile could not be judged.", ai_cost_usd: got.cost, qualified_at: new Date().toISOString() });
      out.rejected += 1;
      continue;
    }
    const v = verdict(got.answer, row);
    await patch(row.id, {
      status: v.qualified ? "qualified" : "rejected",
      scores: v.scores, score: v.total, vertical: v.vertical || null, creator_type: v.type,
      reason: [String(got.answer.reason || "").slice(0, 300), v.why].filter(Boolean).join(" "),
      evidence: String(got.answer.evidence || "").slice(0, 160) || null,
      first_name: firstNameFrom(got.answer.first_name, row.full_name) || null,
      ai_cost_usd: got.cost,
      qualified_at: new Date().toISOString(),
    });
    out[v.qualified ? "qualified" : "rejected"] += 1;
  }
  return out;
}

// ---------------------------------------------------------------- brands --
//
// Email 2 names three brands of the creator's category and country, from
// the product's own brand database. Names only: nothing says a brand is
// looking for creators.

/** Brands of one category a creator in one country could pitch, theirs first. */
export async function brandsFor(vertical, country, query = cloudSqlQuery) {
  const { rows } = await query(
    `select name, country from pitch_brands
      where deleted = '-infinity' and coalesce(removed_by, '') = '' and category = $1
        and name <> '' and length(name) <= 40 and name !~ '[@/|]'
        and (declined_until is null or declined_until < now())
      order by (country = $2) desc, contact_verified desc, is_target desc, updated desc
      limit 18`, [VERTICALS[vertical].category, BRAND_COUNTRY[country] || country], "prod");
  return rows;
}

/** Three of them, different each time, the nearest to the top most often. Pure. */
export function pickBrands(rows, random = Math.random) {
  const seen = new Set();
  const names = [];
  for (const r of rows || []) {
    const name = String(r.name || "").trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  if (names.length < 3) return null;
  const pool = names.slice(0, 12);
  const picked = [];
  while (picked.length < 3) picked.push(pool.splice(Math.floor(random() * pool.length), 1)[0]);
  return picked;
}

export const brandLines = (names) => names.map((n) => `• ${n}`).join("\n");

// ---------------------------------------------------------------- enrolling --

const SIGNUP = "https://app.linkable.link/auth/creator/sign-up";

/** Their own link to the creator sign-up: the address filled in and the
 *  visit marked as this campaign (signup_attributions). A click on it is
 *  reported by the mail service (clicked_at on the outbox row). Pure. */
export function signupLink(c) {
  const params = new URLSearchParams({
    utm_source: "outreach", utm_medium: "email", utm_campaign: "creator_acquisition",
    utm_content: `${c.vertical || ""}_${String(c.country || "").toLowerCase()}`,
  });
  if (c.email) params.set("email", c.email);
  return `${SIGNUP}?${params}`;
}

/** The row our sender reads for one candidate. Pure. */
export function outboxRow(c, brands) {
  const v = VERTICALS[c.vertical];
  return {
    audience: "creator",
    sequence: ACQUISITION_SEQUENCE,
    to_email: c.email,
    handle: c.handle,
    auto: !c.decided_by,
    variables: {
      greeting: c.first_name ? `Hey ${c.first_name},` : "Hey,",
      categoryBrands: v.brands,
      categoryFocus: v.focus,
      brands2: brandLines(brands),
      link: signupLink(c),
      ...SENDER,
      firstName: c.first_name || "",
      country: c.country,
      vertical: c.vertical,
      creatorType: c.creator_type || "",
      evidence: c.evidence || "",
      score: c.score ?? null,
      platform: c.platform,
      acquisitionCandidate: c.id,
    },
  };
}

async function skip(c, why) {
  await patch(c.id, { status: "skipped", skip_reason: why });
  return { handle: c.handle, skipped: why };
}

async function enrolOne(c, { query, brands, random }) {
  const email = String(c.email || "").toLowerCase();
  const { data: stopped } = await supabase.from("ai_suppressions").select("reason").ilike("email", email).limit(1);
  if (stopped?.[0]) return skip(c, "They asked us not to write to them.");
  const { data: there } = await supabase.from(OUTBOX).select("id").ilike("to_email", email).limit(1);
  if (there?.[0]) return skip(c, "We have already written to this address.");
  // In the gifted campaign (pillar 1), under this address or this handle.
  const { data: gifted } = await supabase.from(PARTNERS).select("id").or(`email.ilike.${email.replace(/[,()]/g, "")},handle.eq.${String(c.handle).replace(/[,()]/g, "")}`).limit(1);
  if (gifted?.[0]) return skip(c, "They are in the creator partner campaign.");
  // The app's own list of people who asked for no email (email_opt_outs).
  const { rows: asked } = await query("select 1 from email_opt_outs where email = $1 limit 1", [email], "prod");
  if (asked.length) return skip(c, "They asked us not to write to them.");
  // Already on Linkable, by address or by handle.
  const { rows } = await query(
    `select 1 from users u left join influencers i on i.user_id = u.id
      where u.deleted = 'infinity' and (lower(u.email) = $1 or lower(coalesce(nullif(i.instagram_username, ''), i.username)) = $2) limit 1`,
    [email, String(c.handle).toLowerCase()], "prod");
  if (rows.length) return skip(c, "They are already on Linkable.");

  const names = pickBrands(await brands(c.vertical, c.country), random);
  if (!names) return { handle: c.handle, waiting: "there are not three brands in their category yet" };

  const { data, error } = await supabase.from(OUTBOX).insert(outboxRow(c, names)).select("id").single();
  if (error) {
    if (/duplicate|unique/i.test(error.message)) return skip(c, "We have already written to this address.");
    throw new Error(error.message);
  }
  await patch(c.id, { status: "enrolled", outbox_id: data.id, enrolled_at: new Date().toISOString(), decided_by: c.decided_by || null, brands: names });
  return { handle: c.handle, enrolled: true };
}

/** How many may be started today: the day's number, and never past the target. Pure. */
export function roomToday({ enrolledEver, enrolledToday, dailyMost, target, now = new Date() }) {
  const dow = new Date(now).getUTCDay();
  if (dow === 0 || dow === 6) return 0;
  return Math.max(0, Math.min(dailyMost - enrolledToday, target - enrolledEver));
}

/** The next creators to write to: best score first, leaving out a vertical
 *  and country that has its share. Pure. */
export function chooseCreators(candidates, enrolled, room, target) {
  const cells = { ...enrolled };
  const chosen = [];
  for (const c of [...candidates].sort((a, b) => (b.score || 0) - (a.score || 0))) {
    if (chosen.length >= room) break;
    const k = cellKey(c.vertical, c.country);
    if ((cells[k] || 0) >= cellShare(c.vertical, target)) continue;
    cells[k] = (cells[k] || 0) + 1;
    chosen.push(c);
  }
  return chosen;
}

/**
 * Hand qualified creators to the sender. With `ids`, the ones a person chose
 * (their Send, which may go past a vertical's share but not past the day's
 * number); without, the best scored first inside every share.
 */
export async function enrolCandidates({ ids = null, settings = DEFAULTS, admin = null, query = cloudSqlQuery, brands = null, random = Math.random, now = new Date(), until = Infinity } = {}) {
  const counts = await cellCounts();
  const target = settings.acquisition_target;
  const room = roomToday({ enrolledEver: counts.total, enrolledToday: counts.today, dailyMost: settings.acquisition_daily_new, target, now });
  if (room < 1) return { enrolled: 0, skipped: 0, full: true };
  let q = supabase.from(TABLE).select("*").eq("status", "qualified");
  q = ids ? q.in("id", ids).limit(room) : q.order("score", { ascending: false }).limit(400);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const people = ids ? (data || []) : chooseCreators(data || [], counts.enrolled, room, target);
  const out = { enrolled: 0, skipped: 0, waiting: 0 };
  const by = admin ? (admin.name || admin.email) : null;
  // One read of the brand database per vertical and country in a run.
  const cache = new Map();
  const read = brands || ((vertical, country) => {
    const k = cellKey(vertical, country);
    if (!cache.has(k)) cache.set(k, brandsFor(vertical, country, query));
    return cache.get(k);
  });
  for (const c of people) {
    // Out of time for this run: the rest wait for the next one, whole.
    if (Date.now() > until) break;
    const res = await enrolOne({ ...c, decided_by: by }, { query, brands: read, random });
    out[res.enrolled ? "enrolled" : res.waiting ? "waiting" : "skipped"] += 1;
  }
  return out;
}

/** A person's "Not for us" on a qualified candidate. */
export async function rejectCandidate(id, admin) {
  const { data, error } = await supabase.from(TABLE).update({
    status: "rejected", skip_reason: "Removed by the team.", decided_by: admin?.name || admin?.email || null,
    updated_at: new Date().toISOString(),
  }).eq("id", id).eq("status", "qualified").select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) { const e = new Error("That person is no longer waiting. Reload the list."); e.status = 409; throw e; }
  return { ok: true };
}

// ---------------------------------------------------------------- the run --

/** The hourly run: search, enrich, qualify, and enrol when that is on. */
export async function runPipeline({ now = new Date(), deps = {} } = {}) {
  const settings = await readSettings();
  if (!settings.acquisition_pipeline) return { off: true };
  const out = {};
  const started = Date.now();
  const until = started + RUN_MS;
  const left = async () => Math.max(0, settings.acquisition_daily_credits - await spentToday(now));
  const counts = await cellCounts();
  // Stop looking once the target has been written to.
  const full = counts.total >= settings.acquisition_target;
  if (full) return { full: true };
  out.find = await findCandidates({ budget: await left(), target: settings.acquisition_target, now, search: deps.search }).catch((e) => ({ error: e.message }));
  out.enrich = await enrichCandidates({ budget: await left(), now, lookup: deps.lookup, until: Date.now() + RUN_MS / 2 }).catch((e) => ({ error: e.message }));
  out.qualify = await qualifyCandidates({ ask: deps.ask, until, now }).catch((e) => ({ error: e.message }));
  if (settings.acquisition_auto_send) {
    out.enrol = await enrolCandidates({ settings, query: deps.query, now, until: started + ENROL_BY_MS }).catch((e) => ({ error: e.message }));
  }
  out.credits_today = await spentToday(now);
  return out;
}

// ---------------------------------------------------------------- reading --

export const VIEWS = {
  qualified: ["qualified"],
  enrolled: ["enrolled"],
  waiting: ["found", "enriched"],
  rejected: ["rejected", "no_email", "skipped"],
};

const LIST_COLUMNS = "id,handle,platform,country,vertical,sought,creator_type,full_name,first_name,followers,engagement,status,email,score,scores,reason,evidence,skip_reason,brands,found_at,qualified_at,enrolled_at,decided_by";

export async function listCandidates({ view = "qualified", limit = 25, offset = 0 } = {}) {
  const statuses = VIEWS[view] || VIEWS.qualified;
  let q = supabase.from(TABLE).select(LIST_COLUMNS, { count: "exact" }).in("status", statuses);
  q = view === "qualified" ? q.order("score", { ascending: false }) : q.order("updated_at", { ascending: false });
  const { data, error, count } = await q.range(offset, offset + limit - 1);
  if (error) throw new Error(error.message);
  return { items: data || [], total: count || 0, limit, offset };
}

const band = (score) => (score >= PRIORITY_AT ? "85 to 100" : "70 to 84");

/** One line of the brief's tracking table for a group of creators. Pure. */
export function kpiRow(label, people) {
  const sent = people.filter((p) => p.reached);
  const n = (f) => sent.filter(f).length;
  const delivered = n((p) => p.delivered);
  const signed = n((p) => p.signed_up);
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
  return {
    label,
    qualified: people.length,
    written: sent.length,
    delivery_rate: pct(delivered, sent.length),
    click_rate: pct(n((p) => p.clicked), delivered),
    registration_rate: pct(signed, delivered),
    registered: signed,
    first_pitch: n((p) => p.pitched),
    pitches_per_creator: signed ? Math.round((sent.reduce((a, p) => a + (p.pitches || 0), 0) / signed) * 10) / 10 : null,
    pro: n((p) => p.pro),
    mrr: Math.round(sent.reduce((a, p) => a + (p.mrr || 0), 0) * 100) / 100,
  };
}

/** What registered creators went on to do, from the product database. */
async function productNumbers(userIds, query, target) {
  if (!userIds.length) return new Map();
  const { rows } = await query(
    `select u.id::text as id,
            (select count(*) from pitches p where p.creator_user_id = u.id and p.sent_at is not null) as pitches,
            (select max(case when c.billing_interval = 'year' then c.amount_minor / 12.0 else c.amount_minor end)
               from creator_plans c
              where c.user_id = u.id and not c.refund_due and c.plan = 'pro'
                and c.stripe_subscription_id is not null and c.status in ('active', 'past_due')) as monthly_minor
       from users u where u.id::text = any($1)`, [userIds], target);
  return new Map(rows.map((r) => [r.id, { pitches: Number(r.pitches) || 0, pro: r.monthly_minor != null, mrr: (Number(r.monthly_minor) || 0) / 100 }]));
}

/** Everyone who qualified, with what happened to their emails and after. */
async function qualifiedPeople(query, target) {
  const people = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase.from(TABLE).select("id,vertical,country,creator_type,score,outbox_id,status")
      .in("status", ["qualified", "enrolled"]).range(from, from + 999);
    if (error) throw new Error(error.message);
    people.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const boxes = new Map();
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase.from(OUTBOX)
      .select("id,status,step,first_sent_at,signed_up_at,signed_up_user_id,clicked_at,stop_reason")
      .eq("sequence", ACQUISITION_SEQUENCE).range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const b of data || []) boxes.set(b.id, b);
    if (!data || data.length < 1000) break;
  }
  let product = new Map();
  let productError = "";
  try {
    product = await productNumbers([...boxes.values()].map((b) => b.signed_up_user_id).filter(Boolean), query, target);
  } catch (err) {
    productError = "The main app’s numbers could not be read just now.";
    console.error("[creator-acquisition]", err.message);
  }
  const rows = people.map((p) => {
    const b = boxes.get(p.outbox_id) || {};
    const used = product.get(b.signed_up_user_id) || {};
    return {
      vertical: p.vertical, country: p.country, type: p.creator_type || "creator", band: band(p.score || 0),
      reached: !!b.first_sent_at, delivered: !!b.first_sent_at && b.status !== "bounced",
      clicked: !!b.clicked_at, signed_up: !!b.signed_up_at,
      replied: b.status === "replied", opted_out: b.status === "unsubscribed",
      pitched: (used.pitches || 0) > 0, pitches: used.pitches || 0, pro: !!used.pro, mrr: used.mrr || 0,
    };
  });
  return { rows, productError };
}

async function countWhere(build) {
  const { count, error } = await build(supabase.from(TABLE).select("id", { count: "exact", head: true }));
  if (error) throw new Error(error.message);
  return count || 0;
}

async function costNumbers(query, target) {
  const { data } = await supabase.from(SPEND).select("credits,ai_usd").limit(3000);
  let credits = 0;
  let aiUsd = 0;
  for (const r of data || []) { credits += Number(r.credits) || 0; aiUsd += Number(r.ai_usd) || 0; }
  let rate = null;
  try {
    const { rows } = await query("select unit_cost::text as unit_cost, currency from provider_costs where provider = 'influencers_club' and unit = 'credit' limit 1", [], target);
    if (rows[0]?.unit_cost != null && String(rows[0].currency || "").toUpperCase() === "USD") rate = Number(rows[0].unit_cost);
  } catch (err) { console.error("[creator-acquisition] reading the credit rate failed:", err.message); }
  const round = (n) => Math.round(n * 100) / 100;
  return { credits: round(credits), ai_usd: round(aiUsd), rate, total: rate != null ? round(credits * rate + aiUsd) : null };
}

/** The numbers on top of the page: the funnel, the shares, the brief's
 *  tracking table by vertical, country, creator type and score, the spend. */
export async function summary({ query = cloudSqlQuery, target = "prod", now = new Date() } = {}) {
  const [settings, found, withEmail, rejected, credits, counts, people, cost] = await Promise.all([
    readSettings(),
    countWhere((q) => q),
    countWhere((q) => q.not("email", "is", null)),
    countWhere((q) => q.in("status", VIEWS.rejected)),
    spentToday(now),
    cellCounts(),
    qualifiedPeople(query, target),
    costNumbers(query, target),
  ]);
  const all = kpiRow("All", people.rows);
  const group = (key, labels) => Object.entries(labels).map(([k, label]) => kpiRow(label, people.rows.filter((p) => p[key] === k)));
  return {
    settings, limits: LIMITS, total: TOTAL,
    funnel: {
      found, with_email: withEmail, qualified: people.rows.length, rejected, enrolled: counts.total,
      written: all.written, registered: all.registered, first_pitch: all.first_pitch, pro: all.pro,
      replied: people.rows.filter((p) => p.replied).length, opted_out: people.rows.filter((p) => p.opted_out).length,
    },
    all,
    by_vertical: group("vertical", Object.fromEntries(Object.entries(VERTICALS).map(([k, v]) => [k, v.label]))),
    by_country: group("country", COUNTRIES),
    by_type: group("type", CREATOR_TYPES),
    by_score: group("band", { "85 to 100": "85 to 100", "70 to 84": "70 to 84" }),
    shares: Object.entries(VERTICALS).map(([key, v]) => ({
      key, label: v.label,
      countries: Object.keys(COUNTRIES).map((c) => ({ key: c, share: cellShare(key, settings.acquisition_target), enrolled: counts.enrolled[cellKey(key, c)] || 0 })),
    })),
    cost: { ...cost, per_pro: cost.total != null && all.pro > 0 ? Math.round((cost.total / all.pro) * 100) / 100 : null },
    room_today: roomToday({ enrolledEver: counts.total, enrolledToday: counts.today, dailyMost: settings.acquisition_daily_new, target: settings.acquisition_target, now }),
    credits_today: credits,
    productError: people.productError,
  };
}
