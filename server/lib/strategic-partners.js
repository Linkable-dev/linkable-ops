// Strategic partners: pillar 1 of the creator acquisition plan
// ("Pillar 1: Creator Partners", Federico, 16 Dec 2026).
//
// The plan: write to 500 qualified people who teach or lead other creators,
// half in the UK and half in the US, over an eight-week validation period.
// They are offered three months of Pitch Pro with nothing asked in return.
//
// This file is the part before the invitation, in the plan's order:
//   find     - searches Influencers Club with the plan's keywords
//              (0.01 credits each), UK and US apart, on Instagram, TikTok
//              and YouTube in turn.
//   enrich   - bio, a confirmed address and the date of the last post
//              (0.2 credits each). No post in 30 days: left out.
//   qualify  - Claude scores five things from 0 to 100; the weights, the
//              total and the 80 cut-off are applied here, in code.
//   enrol    - hands a qualified person to our own sender
//              (lib/direct-outreach.js, wording "creator_partner"), best
//              score first, inside the week's number and each segment's share.
//   brands   - before emails 2 and 3, three brands for this person with a
//              pitching angle, from the calls that are live that day.
// A yes to those emails gets a private invitation link from the reply
// (lib/outreach-answers.js). What happens after the link is the main app's.
//
// Beside this file: people found on the web (lib/partner-web.js), the pages
// partners put their link on (lib/partner-placements.js), what partners tell
// us, sorted (lib/partner-feedback.js), and the partners' own rounds of the
// sender (PARTNER_LANE in lib/direct-outreach.js).
//
// Two team settings, both OFF until somebody turns them on:
//   partner_pipeline   - find, enrich and qualify by itself (spends credits).
//   partner_auto_send  - enrol qualified people without a person's Send.
// And two numbers: partner_daily_credits (the most to spend in a day) and
// partner_daily_new (the most people to start writing to in a day).

import { supabase } from "./supabase.js";
import { cloudSqlQuery } from "./cloudsql.js";
import { claudeMessage, cachedSystem } from "./anthropic.js";
import { discover, enrichProfile, COSTS, PLATFORMS } from "./influencers-club.js";
import { PARTNER_SEQUENCE } from "./direct-outreach.js";

export const TABLE = "strategic_partner_candidates";
const SPEND = "strategic_partner_spend";
const SETTINGS = "prospector_settings";
const OUTBOX = "prospector_outbox";

// End of week 8 targets, from the plan.
export const GOALS = {
  reached: 500, activations: 200, activePartners: 150, publishing: 100, placements: 75,
  referred: 2000, payingReferred: 100, monthlyPitches: 7500, brandTrials: 100, payingBrands: 30,
};

// New people written to per week (the plan's table).
export const WEEKLY = [50, 75, 100, 125, 150];

// Who the 500 are, by kind (the plan's shares), and half in each country.
export const SEGMENTS = {
  educator: { label: "Creator educators", share: 150 },
  coach: { label: "Creator and influencer coaches", share: 100 },
  community: { label: "Creator community owners", share: 100 },
  creator_economy: { label: "Creator economy content creators", share: 100 },
  course: { label: "Creator course and resource providers", share: 50 },
};
export const COUNTRIES = { UK: "United Kingdom", US: "United States" };
export const PER_COUNTRY = GOALS.reached / 2;

export const DEFAULTS = {
  partner_pipeline: false,
  partner_auto_send: false,
  // Web research for communities, courses and newsletters (lib/partner-web.js).
  partner_web_research: false,
  // The provider's search of Instagram, TikTok and YouTube. Off by default:
  // on its first day it found nobody who teaches creators (0 of 23 read).
  partner_social_search: false,
  partner_daily_credits: 8,
  partner_daily_new: 30,
};
// The most a person can set, so a typo cannot spend the balance.
export const LIMITS = { partner_daily_credits: 50, partner_daily_new: 40 };

export const QUALIFY_MODEL = "claude-opus-5-5";
// US dollars per million tokens, for the cost kept on each candidate.
const PRICE = { in: 4, out: 20 };

// The plan's search keywords: the high priority ones run twice as often.
// Each of the plan's keywords, with the words such a person writes in their
// own bio. The search asks for those words in the bio: the provider's "niche"
// search returned ordinary creators for these phrases (17 Dec 2026: none of
// the first ten read taught anybody).
export const SEARCHES = [
  ["Creator educator", "high", ["creator educator", "creator education", "teaching creators", "helping creators"]],
  ["Creator coach", "high", ["creator coach", "coach for creators", "content creator coach", "coaching creators"]],
  ["Influencer coach", "high", ["influencer coach", "influencer coaching", "influencer mentor"]],
  ["UGC educator", "high", ["ugc coach", "ugc educator", "ugc mentor", "teaching ugc"]],
  ["Creator community", "high", ["creator community", "ugc community", "community for creators", "influencer community"]],
  ["Creator monetisation", "high", ["creator monetisation", "creator monetization", "monetise your content", "monetize your content"]],
  ["How to pitch brands", "high", ["pitch brands", "pitching brands", "pitch to brands", "brand pitching"]],
  ["Brand contacts for creators", "high", ["brand contacts", "land brand deals", "brand deals for creators"]],
  ["How to get brand deals", "high", ["get brand deals", "brand deal coach", "landing brand deals", "paid brand deals"]],
  ["Creator mentorship", "high", ["creator mentor", "creator mentorship", "mentoring creators"]],
  ["Creator course", "medium", ["creator course", "ugc course", "influencer course", "course for creators"]],
  ["Creator newsletter", "medium", ["creator newsletter", "newsletter for creators", "creator economy"]],
  ["Influencer marketing education", "medium", ["influencer marketing educator", "influencer education", "influencer marketing tips"]],
  ["Creator resources", "medium", ["creator resources", "resources for creators", "templates for creators", "media kit templates"]],
].map(([text, priority, bio]) => ({ text, priority, bio }));
const SEARCH_SIZE = 50;
// The plan's guideline: 1,000 to 100,000 followers, at least 1% engagement.
const FOLLOWERS = { min: 1000, max: 100000 };
const MIN_ENGAGEMENT = 1;
const ACTIVE_WITHIN_DAYS = 30;
// Per run. A run also stops by the clock (RUN_MS): the function it runs in
// has 60 seconds, and the timer starts it every hour of the working day.
const ENRICH_PER_RUN = 12;
const QUALIFY_PER_RUN = 10;
const BRANDS_PER_RUN = 6;
const RUN_MS = 42_000;
// Found and not yet looked at: with this many waiting, no new search.
const BACKLOG_ENOUGH = 60;

// ---------------------------------------------------------------- settings --

export function settingProblem(key, value) {
  if (!(key in DEFAULTS)) return "That setting doesn’t exist.";
  if (typeof DEFAULTS[key] === "boolean") return typeof value === "boolean" ? "" : "Choose on or off.";
  if (!Number.isInteger(value) || value < 1 || value > LIMITS[key]) return `Choose a whole number from 1 to ${LIMITS[key]}.`;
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

export async function kept(key) {
  const { data } = await supabase.from(SETTINGS).select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

export async function keep(key, value) {
  const { error } = await supabase.from(SETTINGS).upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) console.error(`[strategic-partners] saving ${key} failed:`, error.message);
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
  if (error) console.error("[strategic-partners] recording the spend failed:", error.message);
}

export const addAiSpend = (usd, now = new Date()) => addSpend(0, now, usd);

// ---------------------------------------------------------------- finding --

/** Which search runs next: the one furthest behind, a high priority keyword
 *  counting half as much per run as a medium one. Pure. */
export function nextSearch(state = {}) {
  let best = null;
  SEARCHES.forEach((s, i) => {
    for (const country of Object.keys(COUNTRIES)) {
      for (const platform of PLATFORMS) {
        const key = `${i}:${country}:${platform}`;
        const runs = Number(state[key]) || 0;
        // A tie goes to the platform searched least so far, so the rounds
        // take each platform in turn.
        const weight = (s.priority === "high" ? runs : runs * 2 + 1) + platformRuns(state, platform) / 1000;
        if (!best || weight < best.weight) best = { key, text: s.text, bio: s.bio, country, platform, runs, weight };
      }
    }
  });
  return best;
}

function platformRuns(state, platform) {
  let n = 0;
  for (const [key, runs] of Object.entries(state)) if (key.endsWith(`:${platform}`)) n += Number(runs) || 0;
  return n;
}

async function allHandles(platform) {
  const out = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase.from(TABLE).select("handle").eq("platform", platform).range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []).map((r) => r.handle));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** One search, when there is budget for it and not enough people waiting. */
export async function findCandidates({ budget, search = discover, now = new Date() } = {}) {
  const cost = SEARCH_SIZE * COSTS.CREDITS_PER_CREATOR;
  if (budget < cost) return { skipped: "the day’s credits are used" };
  const { count } = await supabase.from(TABLE).select("id", { count: "exact", head: true }).eq("status", "found");
  if ((count || 0) >= BACKLOG_ENOUGH) return { skipped: "enough people are waiting to be looked at" };

  const value = await kept("partner_search_state");
  const state = value && typeof value === "object" ? value : {};
  const pick = nextSearch(state);
  const known = await allHandles(pick.platform);
  const found = await search({
    platform: pick.platform,
    bio_keywords: pick.bio, locations: [COUNTRIES[pick.country]],
    followers_min: FOLLOWERS.min, followers_max: FOLLOWERS.max, engagement_min: MIN_ENGAGEMENT,
    // The provider's shortest window; the 30 days are checked on the profile.
    last_post: "90", has_email: true, exclude_handles: known,
  }, SEARCH_SIZE);
  await addSpend(found.creditsSpent, now);
  await keep("partner_search_state", { ...state, [pick.key]: pick.runs + 1 });

  const seen = new Set(known);
  const rows = found.creators.filter((c) => !seen.has(c.handle)).map((c) => ({
    handle: c.handle, platform: pick.platform, country: pick.country, search: pick.text, full_name: c.full_name,
    followers: c.followers, engagement: c.engagement, status: "found",
    credits: COSTS.CREDITS_PER_CREATOR,
  }));
  if (rows.length) {
    const { error } = await supabase.from(TABLE).upsert(rows, { onConflict: "platform,handle", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return { search: pick.text, platform: pick.platform, country: pick.country, found: rows.length, credits: found.creditsSpent };
}

// ---------------------------------------------------------------- enriching --

export async function patch(id, fields) {
  const { error } = await supabase.from(TABLE).update({ ...fields, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Why a profile that was read is not looked at further; "" when it is. Pure. */
export function profileProblem(got, now = new Date()) {
  if (!got.email) return "No email address was found.";
  if (got.emailStatus !== "valid") return "The address could not be confirmed.";
  if (got.lastPostAt) {
    const age = (new Date(now).getTime() - new Date(got.lastPostAt).getTime()) / 86400000;
    if (age > ACTIVE_WITHIN_DAYS) return `No post in the last ${ACTIVE_WITHIN_DAYS} days.`;
  }
  return "";
}

/** Bio and email for the people found, oldest first, within the budget. */
export async function enrichCandidates({ budget, lookup = enrichProfile, limit = ENRICH_PER_RUN, now = new Date(), until = Infinity } = {}) {
  const most = Math.min(limit, Math.floor(budget / COSTS.CREDITS_PER_PROFILE));
  if (most < 1) return { skipped: "the day’s credits are used" };
  const { data, error } = await supabase.from(TABLE).select("id,handle,platform,credits").eq("status", "found")
    .in("platform", PLATFORMS).order("found_at", { ascending: true }).limit(most);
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
    const why = profileProblem(got, now);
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

// The plan's five criteria and their weights (they add up to 100).
export const WEIGHTS = { audience: 35, authority: 25, alignment: 20, engagement: 10, distribution: 10 };
export const PLATFORM_NAMES = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", web: "the web" };
export const QUALIFY_AT = 80;
// A page on the web shows little about its audience's size, so good fits land
// just under the plan's 80: for those the bar is 70 (Luca, 17 Dec 2026).
export const QUALIFY_AT_WEB = 70;
export const PRIORITY_AT = 90;

const QUALIFY_RULES = `You help Linkable choose who to invite as a creator partner. Linkable's tool Pitch helps creators find brands, reach the decision-maker there and send personalised pitches. We are looking for people whose audience is OTHER content creators and who already teach them how to earn from brands: creator educators, creator and influencer coaches, owners of creator communities, people who make content about the creator economy, and people who sell creator courses or resources. A person who is only a creator themselves, a brand, an agency selling to brands, or a business coach for non-creators is not who we want.

You are given one profile, from Instagram, TikTok or YouTube (name, bio, category, followers, engagement rate, links) or from the public web (a community, course, newsletter or site, with a description of it). Judge only from what is written there. Do not assume anything the profile does not show.

Score each from 0 to 100:
- audience: how much of their audience is content creators, influencers, UGC creators, affiliates or people trying to become one.
- authority: their expertise, educational content and the trust their community shows (a named course, programme or community, results, press, a clear offer). A beginner or a get-rich-quick account scores low.
- alignment: how much of what they publish is about brand partnerships, pitching brands and creator monetisation: brand contact lists, pitching templates, brand deal advice, recommended tools.
- engagement: meaningful interaction with their audience, from the engagement rate given and what the profile shows.
- distribution: their ways to reach creators: social reach, a newsletter, a course, a community, a podcast. A community owner or course provider can score high here with a small following.

segment: the one that fits best: "educator" (teaches creators through content), "coach" (coaches or mentors creators one to one or in a programme), "community" (owns a creator community or membership), "creator_economy" (makes content about the creator economy), "course" (sells creator courses, templates or resources). Use "none" when the person does not teach or lead other creators.

first_name: the person's first name when the profile's name is plainly a person's name; otherwise an empty string.

topic: what their content teaches creators, as a short phrase that completes the sentence "We came across your content on ___". 3 to 8 words, lower case, no full stop, no numbers, no brand names, no handle, built only from their bio or description. Examples: "pitching brands as a UGC creator", "landing paid brand deals", "growing as a micro influencer".

reason: one plain sentence a colleague can read to see why you scored it this way.`;

const QUALIFY_SCHEMA = {
  type: "object",
  properties: {
    audience: { type: "integer" },
    authority: { type: "integer" },
    alignment: { type: "integer" },
    engagement: { type: "integer" },
    distribution: { type: "integer" },
    segment: { type: "string", enum: [...Object.keys(SEGMENTS), "none"] },
    first_name: { type: "string" },
    topic: { type: "string" },
    reason: { type: "string" },
  },
  required: ["audience", "authority", "alignment", "engagement", "distribution", "segment", "first_name", "topic", "reason"],
  additionalProperties: false,
};

/** Why a topic may not go in the first email; "" when it may. Pure. */
export function topicProblem(topic) {
  const text = String(topic || "").trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (text.length < 10 || text.length > 70 || words.length < 3 || words.length > 9) return "the topic is too short or too long";
  if (/\d/.test(text)) return "the topic has a number";
  if (/https?:|www\.|@|#/.test(text)) return "the topic has a link, a handle or a hashtag";
  if (/[.!?:;"“”]|\p{Extended_Pictographic}/u.test(text) || /\n/.test(text)) return "the topic is not a plain phrase";
  if (!/^[a-zA-Z]/.test(text)) return "the topic does not start with a word";
  return "";
}

/** "landing paid brand deals": lower case at the start unless it is a name like UGC. Pure. */
export function cleanTopic(topic) {
  const text = String(topic || "").trim().replace(/\s+/g, " ");
  const first = text.split(" ")[0] || "";
  return first === first.toUpperCase() && first.length > 1 ? text : text[0].toLowerCase() + text.slice(1);
}

const NOT_FIRST_NAMES = new Set(["the", "ugc", "creator", "creators", "coach", "coaching", "club", "social", "media", "content",
  "academy", "community", "influencer", "brand", "brands", "studio", "team", "official", "with", "your", "mentor"]);

/** The name to greet them by, when the model's is really in their profile name. Pure. */
export function firstNameFrom(given, fullName) {
  const name = String(given || "").trim();
  if (!/^[\p{L}'-]{2,12}$/u.test(name)) return "";
  const word = String(fullName || "").split(/[^\p{L}'-]+/u).find((w) => w.toLowerCase() === name.toLowerCase());
  if (!word) return "";
  // "UGC 4 You", "The Creator Club": a word of an account's name, not a person's.
  if (word.length <= 4 && word === word.toUpperCase()) return "";
  if (NOT_FIRST_NAMES.has(name.toLowerCase())) return "";
  return name[0].toUpperCase() + name.slice(1).toLowerCase();
}

const points = (n) => (Number.isInteger(n) && n >= 0 && n <= 100 ? n : 0);

/** The verdict on one answer from the model: the plan's weights and its 80
 *  cut-off, applied here. Pure. */
export function verdict(out, profile = {}) {
  const scores = Object.fromEntries(Object.keys(WEIGHTS).map((k) => [k, points(out[k])]));
  // A page on the web has no engagement rate to judge: its share is left out
  // and the other four make up the hundred.
  const counted = Object.entries(WEIGHTS).filter(([k]) => !(profile.platform === "web" && k === "engagement"));
  const total = Math.round(counted.reduce((sum, [k, w]) => sum + scores[k] * w, 0) / counted.reduce((sum, [, w]) => sum + w, 0));
  const segment = out.segment in SEGMENTS ? out.segment : "";
  // Community owners and course providers count with a small or quiet
  // social following; everyone else needs the plan's 1% engagement.
  const social = segment && segment !== "community" && segment !== "course";
  const rate = Number(profile.engagement);
  const bar = profile.platform === "web" ? QUALIFY_AT_WEB : QUALIFY_AT;
  let why = "";
  if (!segment) why = "They do not teach or lead other creators.";
  else if (total < bar) why = `Scored ${total} of 100, under ${bar}.`;
  else if (social && Number.isFinite(rate) && rate > 0 && rate < MIN_ENGAGEMENT) why = `Engagement is under ${MIN_ENGAGEMENT}%.`;
  else if (topicProblem(out.topic)) why = `No usable topic for the first email: ${topicProblem(out.topic)}.`;
  return { qualified: !why, priority: !why && total >= PRIORITY_AT, scores, total, segment, why };
}

function profileText(row) {
  if (row.platform === "web") {
    return [
      "Found on: the public web",
      `Page: ${row.source_url || row.handle}`,
      `Name: ${row.full_name || "(none)"}`,
      `Country: ${COUNTRIES[row.country] || row.country}`,
      `Kind: ${row.category || "(none)"}`,
      `Audience size: ${row.followers || "unknown"}`,
      `Description:\n${row.biography || "(empty)"}`,
    ].join("\n");
  }
  return [
    `Found on: ${PLATFORM_NAMES[row.platform] || "Instagram"}`,
    `Handle: @${row.handle}`,
    `Name: ${row.full_name || "(none)"}`,
    `Country: ${COUNTRIES[row.country] || row.country}`,
    `Category: ${row.category || "(none)"}`,
    `Followers: ${row.followers || "unknown"}`,
    `Engagement rate: ${row.engagement != null ? `${row.engagement}%` : "unknown"}`,
    `Verified: ${row.verified ? "yes" : "no"}`,
    `Links: ${(row.links || []).join(", ") || "(none)"}`,
    `Bio:\n${row.biography || "(empty)"}`,
  ].join("\n");
}

export const costOf = (usage, price = PRICE) => {
  const u = usage || {};
  return ((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1) / 1e6 * price.in
    + (u.output_tokens || 0) / 1e6 * price.out;
};

export async function askJson(ask, system, content, schema, { model = QUALIFY_MODEL, price = PRICE } = {}) {
  const res = await ask({
    model,
    system: cachedSystem(system),
    maxTokens: 3000,
    temperature: null, // not accepted by this model
    outputConfig: { effort: "low", format: { type: "json_schema", schema } },
    messages: [{ role: "user", content }],
  });
  let answer = null;
  try { answer = JSON.parse(res.text); } catch { /* the caller handles null */ }
  return { answer, cost: costOf(res.usage, price) };
}

/** Claude reads each enriched profile; the verdict is taken in code. */
export async function qualifyCandidates({ ask = claudeMessage, limit = QUALIFY_PER_RUN, until = Infinity } = {}) {
  const { data, error } = await supabase.from(TABLE).select("*").eq("status", "enriched")
    .order("enriched_at", { ascending: true }).limit(limit);
  if (error) throw new Error(error.message);
  const out = { read: 0, qualified: 0, rejected: 0 };
  for (const row of data || []) {
    if (Date.now() > until) break;
    let got;
    try {
      got = await askJson(ask, QUALIFY_RULES, profileText(row), QUALIFY_SCHEMA);
    } catch (err) {
      out.error = String(err.message).slice(0, 160);
      break; // the key or the service: the next run tries again
    }
    out.read += 1;
    await addAiSpend(got.cost);
    if (!got.answer) {
      await patch(row.id, { status: "rejected", reason: "The profile could not be judged.", ai_cost_usd: got.cost, qualified_at: new Date().toISOString() });
      out.rejected += 1;
      continue;
    }
    const v = verdict(got.answer, row);
    await patch(row.id, {
      status: v.qualified ? "qualified" : "rejected",
      scores: v.scores, score: v.total, segment: v.segment || null,
      reason: [String(got.answer.reason || "").slice(0, 300), v.why].filter(Boolean).join(" "),
      topic: v.qualified ? cleanTopic(got.answer.topic) : null,
      first_name: firstNameFrom(got.answer.first_name, row.full_name) || null,
      ai_cost_usd: got.cost,
      qualified_at: new Date().toISOString(),
    });
    out[v.qualified ? "qualified" : "rejected"] += 1;
  }
  return out;
}

// ---------------------------------------------------------------- the week --

const monday = (d) => {
  const m = new Date(d);
  m.setUTCHours(0, 0, 0, 0);
  m.setUTCDate(m.getUTCDate() - ((m.getUTCDay() + 6) % 7));
  return m;
};

/**
 * How many people may be started today. The plan's weeks (50, 75, 100, 125,
 * 150) count from the Monday of the week the first person was written to; a
 * week that fell short is caught up later, never past 500. What is left for
 * the week is shared over its remaining working days. Pure.
 */
export function roomToday({ startedAt, enrolledEver, enrolledToday, dailyMost, now = new Date() }) {
  const start = monday(startedAt || now);
  const week = Math.max(0, Math.floor((monday(now).getTime() - start.getTime()) / (7 * 86400000)));
  const planned = WEEKLY.slice(0, week + 1).reduce((a, b) => a + b, 0);
  const dow = new Date(now).getUTCDay();
  const daysLeft = dow === 0 || dow === 6 ? 0 : 6 - dow; // Monday 5 ... Friday 1
  const before = enrolledEver - enrolledToday;
  const forToday = daysLeft ? Math.ceil(Math.max(0, planned - before) / daysLeft) : 0;
  const room = Math.max(0, Math.min(forToday, dailyMost, GOALS.reached - before) - enrolledToday);
  return { week: week + 1, planned: Math.min(planned, GOALS.reached), room };
}

// ---------------------------------------------------------------- enrolling --

/** Who signs the emails and the way out under them. The plan's emails are
 *  from the team ("The Linkable Team"), not from one person. */
export const SENDER = {
  signature: "The Linkable Team",
  senderName: "Linkable Team",
  footer: "Not interested? Reply 'no thanks' and we won't write to you again.",
};

/** The row our sender reads for one candidate. Pure. */
export function outboxRow(c) {
  return {
    audience: "creator",
    sequence: PARTNER_SEQUENCE,
    to_email: c.email,
    handle: c.handle,
    auto: !c.decided_by,
    variables: {
      greeting: c.first_name ? `Hey ${c.first_name},` : "Hey,",
      topic: c.topic,
      ...SENDER,
      firstName: c.first_name || "",
      country: c.country,
      segment: c.segment || "",
      partnerCandidate: c.id,
    },
  };
}

async function skip(c, why) {
  await patch(c.id, { status: "skipped", skip_reason: why });
  return { handle: c.handle, skipped: why };
}

async function enrolOne(c, { query }) {
  const email = String(c.email || "").toLowerCase();
  const { data: stopped } = await supabase.from("ai_suppressions").select("reason").ilike("email", email).limit(1);
  if (stopped?.[0]) return skip(c, "They asked us not to write to them.");
  const { data: there } = await supabase.from(OUTBOX).select("id").ilike("to_email", email).limit(1);
  if (there?.[0]) return skip(c, "We have already written to this address.");
  // The app's own list of people who asked for no email (email_opt_outs).
  const { rows: asked } = await query("select 1 from email_opt_outs where email = $1 limit 1", [email], "prod");
  if (asked.length) return skip(c, "They asked us not to write to them.");
  // Already on Linkable: an invitation to join would read as a mistake.
  const { rows } = await query("select 1 from users where lower(email) = $1 and deleted = 'infinity' limit 1", [email], "prod");
  if (rows.length) return skip(c, "They are already on Linkable.");

  const { data, error } = await supabase.from(OUTBOX).insert(outboxRow(c)).select("id").single();
  if (error) {
    if (/duplicate|unique/i.test(error.message)) return skip(c, "We have already written to this address.");
    throw new Error(error.message);
  }
  await patch(c.id, { status: "enrolled", outbox_id: data.id, enrolled_at: new Date().toISOString(), decided_by: c.decided_by || null });
  return { handle: c.handle, enrolled: true };
}

/** How many have been handed over, in all, today, and by kind and country. */
export async function enrolledCounts(now = new Date()) {
  const { data, error } = await supabase.from(TABLE).select("segment,country,enrolled_at").not("enrolled_at", "is", null).limit(2000);
  if (error) throw new Error(error.message);
  const out = { ever: 0, today: 0, first: null, segments: {}, countries: {} };
  for (const r of data || []) {
    out.ever += 1;
    if (r.enrolled_at >= `${day(now)}T00:00:00`) out.today += 1;
    if (!out.first || r.enrolled_at < out.first) out.first = r.enrolled_at;
    out.segments[r.segment || ""] = (out.segments[r.segment || ""] || 0) + 1;
    out.countries[r.country] = (out.countries[r.country] || 0) + 1;
  }
  return out;
}

/** The next people to write to: best score first, leaving out a kind or a
 *  country that has its share. Pure. */
export function choosePartners(candidates, counts, room) {
  const segments = { ...counts.segments };
  const countries = { ...counts.countries };
  const chosen = [];
  for (const c of [...candidates].sort((a, b) => (b.score || 0) - (a.score || 0))) {
    if (chosen.length >= room) break;
    const share = SEGMENTS[c.segment]?.share;
    if (share == null || (segments[c.segment] || 0) >= share) continue;
    if ((countries[c.country] || 0) >= PER_COUNTRY) continue;
    segments[c.segment] = (segments[c.segment] || 0) + 1;
    countries[c.country] = (countries[c.country] || 0) + 1;
    chosen.push(c);
  }
  return chosen;
}

/**
 * Hand qualified people to the sender. With `ids`, the ones a person chose
 * (their Send, which may go past a kind's share but not past the week's
 * number); without, the best scored first inside every share.
 */
export async function enrolCandidates({ ids = null, dailyMost = DEFAULTS.partner_daily_new, admin = null, query = cloudSqlQuery, now = new Date() } = {}) {
  const counts = await enrolledCounts(now);
  const { room, week, planned } = roomToday({
    startedAt: counts.first, enrolledEver: counts.ever, enrolledToday: counts.today, dailyMost, now,
  });
  if (room < 1) return { enrolled: 0, skipped: 0, full: true, week, planned };
  let q = supabase.from(TABLE).select("*").eq("status", "qualified");
  q = ids ? q.in("id", ids).limit(room) : q.order("score", { ascending: false }).limit(300);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const people = ids ? (data || []) : choosePartners(data || [], counts, room);
  const out = { enrolled: 0, skipped: 0, week, planned };
  const by = admin ? (admin.name || admin.email) : null;
  for (const c of people) {
    const res = await enrolOne({ ...c, decided_by: by }, { query });
    out[res.enrolled ? "enrolled" : "skipped"] += 1;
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

// ---------------------------------------------------------------- brands --
//
// Emails 2 and 3 each carry three brands for this person with a pitching
// angle. The brands come from the product database on the day: calls that
// are live (pitch_signals), or, when there are not three, brands worth
// pitching (pitch_brands), said without implying they are recruiting.

// Which email (by steps already sent) gets which variables.
export const BRAND_STEPS = { 1: "2", 2: "3" };

export const BRAND_COPY = {
  calls: {
    2: { subject: "3 brands currently looking for creators",
         intro: "We thought we'd share a few brands currently looking to work with creators that could be particularly relevant to you and your community." },
    3: { subject: "3 more brands worth pitching",
         intro: "We've identified a few more brand opportunities that we thought might be interesting to you and your community." },
  },
  brands: {
    2: { subject: "3 brands worth pitching",
         intro: "We thought we'd share a few brands that could be worth pitching for you and your community." },
    3: { subject: "3 more brands worth pitching",
         intro: "We've picked out a few more brands that we thought could be worth pitching for you and your community." },
  },
};

async function liveCalls(query) {
  const { rows } = await query(
    `select brand_name as name, website, ig_category as category, wants, asks, offers,
            array_to_string(niches, ', ') as niches, array_to_string(regions, ', ') as regions, deadline::text as deadline
       from pitch_signals
      where status = 'live' and is_brand_call and brand_name <> ''
        and (live_until is null or live_until > now())
        and (deadline is null or deadline >= current_date)
      order by posted_at desc nulls last limit 40`, [], "prod");
  return rows;
}

async function brandsWorthPitching(query) {
  const { rows } = await query(
    `select name, category, country, store_url as website
       from pitch_brands
      where deleted = '-infinity' and name <> '' and category <> '' and contact_verified
        and (declined_until is null or declined_until < now())
      order by is_target desc, updated desc limit 40`, [], "prod");
  return rows;
}

const BRAND_RULES = `You write one part of an email from Linkable to a person who teaches or leads other content creators. The part is three brands that this person, and the creators they teach, could pitch, each with a short suggestion.

You are given the person's profile and a numbered list of brands with what is known about each. Choose the three that fit this person and their community best (their country, what their creators post about). Use only brands from the list, each once.

For each brand write:
- opportunity: one sentence on what the brand is and what it is open to, using only what the list says about it. When "kind" is "calls", the brand is asking for creators now and you may say so. When "kind" is "brands", the brand has NOT said it is looking for creators: describe the brand and why it suits their creators, and do not say or imply it is recruiting, hiring, casting or looking.
- angle: one sentence with a specific idea for a pitch or a piece of content a creator could offer this brand, and why the brand would care.

Rules: plain British English, no exclamation marks, no emoji, no links, no hashtags, no handles. Do not state any number, price, deadline or fact that is not in the list. Do not promise a result. Each sentence under 200 characters.`;

const BRAND_SCHEMA = {
  type: "object",
  properties: {
    picks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          number: { type: "integer" },
          opportunity: { type: "string" },
          angle: { type: "string" },
        },
        required: ["number", "opportunity", "angle"],
        additionalProperties: false,
      },
    },
  },
  required: ["picks"],
  additionalProperties: false,
};

const RECRUITING = /\b(looking for|is looking|are looking|seeking|recruit\w*|casting|hiring|open call|call for|wants? creators|needs? creators|applications?)\b/i;

/** Why three picks may not go in an email; "" when they may. `listed` is
 *  what the model was shown, in the same order. Pure. */
export function brandPicksProblem(picks, listed, kind) {
  if (!Array.isArray(picks) || picks.length !== 3) return "it is not three brands";
  const seen = new Set();
  for (const p of picks) {
    const source = listed[p.number - 1];
    if (!source) return "a brand is not from the list";
    if (seen.has(p.number)) return "a brand is there twice";
    seen.add(p.number);
    const known = Object.values(source).join(" ");
    for (const text of [p.opportunity, p.angle]) {
      const t = String(text || "").trim();
      if (t.length < 25 || t.length > 240) return "a sentence is too short or too long";
      if (/https?:|www\.|[@#!]|\p{Extended_Pictographic}/u.test(t) || /\n/.test(t)) return "a sentence has a link, a handle, an exclamation mark or an emoji";
      for (const n of t.match(/\d[\d,.]*/g) || []) {
        if (!known.includes(n.replace(/[.,]$/, ""))) return `a sentence states ${n}, which is not known about that brand`;
      }
      if (/guarantee|will definitely|sure to/i.test(t)) return "a sentence promises a result";
      if (kind === "brands" && RECRUITING.test(t)) return "a sentence implies the brand is looking for creators, which is not known";
    }
  }
  return "";
}

/** The three brands as they read in the email. Pure. */
export function brandBlock(picks, listed) {
  return picks.map((p) => `${listed[p.number - 1].name}\n${String(p.opportunity).trim()} ${String(p.angle).trim()}`).join("\n\n");
}

/** Calls when three unused ones are live, else brands worth pitching. Pure. */
export function brandSource(calls, brands, used) {
  const fresh = (list) => {
    const seen = new Set(used.map((n) => String(n).toLowerCase()));
    return list.filter((b) => {
      const key = String(b.name || "").trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const live = fresh(calls);
  if (live.length >= 3) return { kind: "calls", listed: live.slice(0, 15) };
  const rest = fresh(brands);
  return rest.length >= 3 ? { kind: "brands", listed: rest.slice(0, 15) } : null;
}

function listText(kind, listed) {
  return listed.map((b, i) => {
    const facts = Object.entries(b).filter(([k, v]) => k !== "name" && v != null && String(v).trim())
      .map(([k, v]) => `${k}: ${String(v).trim().slice(0, 300)}`).join(" | ");
    return `${i + 1}. ${b.name} (kind: ${kind})${facts ? ` | ${facts}` : ""}`;
  }).join("\n");
}

const MAX_BRAND_TRIES = 3;

/**
 * Write the brands for the people whose email 2 or 3 is due within a day.
 * Saved on their outbox row; until it is there the email waits (holds()).
 */
export async function prepareBrandEmails({ ask = claudeMessage, query = cloudSqlQuery, now = new Date(), limit = BRANDS_PER_RUN, until = Infinity } = {}) {
  const soon = new Date(new Date(now).getTime() + 26 * 3600000).toISOString();
  const { data, error } = await supabase.from(OUTBOX).select("id,step,variables,to_email,handle")
    .eq("sequence", PARTNER_SEQUENCE).eq("status", "active").in("step", [1, 2]).lte("next_at", soon)
    .order("next_at", { ascending: true }).limit(60);
  if (error) throw new Error(error.message);
  const todo = (data || []).filter((r) => !r.variables?.[`brands${BRAND_STEPS[r.step]}`] && !(Number(r.variables?.brandTries) >= MAX_BRAND_TRIES)).slice(0, limit);
  const out = { due: todo.length, written: 0, failed: 0 };
  if (!todo.length) return out;

  let calls = [];
  let brands = [];
  try { calls = await liveCalls(query); } catch (err) { console.error("[strategic-partners] reading calls failed:", err.message); }
  try { brands = await brandsWorthPitching(query); } catch (err) { console.error("[strategic-partners] reading brands failed:", err.message); }

  for (const row of todo) {
    if (Date.now() > until) break;
    const n = BRAND_STEPS[row.step];
    const v = row.variables || {};
    const used = Array.isArray(v.brandsUsed) ? v.brandsUsed : [];
    const source = brandSource(calls, brands, used);
    let problem = source ? "" : "there are not three brands to suggest";
    let picks = null;
    if (source) {
      const { data: cand } = await supabase.from(TABLE).select("*").eq("id", v.partnerCandidate).maybeSingle();
      const who = cand ? profileText(cand) : `Handle: @${row.handle}\nCountry: ${v.country || ""}`;
      try {
        const got = await askJson(ask, BRAND_RULES, `The person:\n${who}\nWhat they teach: ${v.topic || ""}\n\nThe brands:\n${listText(source.kind, source.listed)}`, BRAND_SCHEMA);
        await addAiSpend(got.cost, now);
        picks = got.answer?.picks;
        problem = brandPicksProblem(picks, source.listed, source.kind);
      } catch (err) {
        out.error = String(err.message).slice(0, 160);
        break;
      }
    }
    const fields = problem
      ? { variables: { ...v, brandTries: (Number(v.brandTries) || 0) + 1 } }
      : { variables: {
          ...v, brandTries: 0,
          [`subject${n}`]: BRAND_COPY[source.kind][n].subject,
          [`intro${n}`]: BRAND_COPY[source.kind][n].intro,
          [`brands${n}`]: brandBlock(picks, source.listed),
          brandsUsed: [...used, ...picks.map((p) => source.listed[p.number - 1].name)],
        } };
    // After three tries a person has to look: the email keeps waiting.
    if (problem && fields.variables.brandTries >= MAX_BRAND_TRIES) {
      fields.needs_person = true;
      fields.needs_person_reason = `The three brands for email ${n} could not be written (${problem}). Their emails are waiting.`;
    }
    await supabase.from(OUTBOX).update({ ...fields, updated_at: new Date().toISOString() }).eq("id", row.id);
    out[problem ? "failed" : "written"] += 1;
  }
  return out;
}

/** The outbox rows whose next email has no brands yet: the sender leaves
 *  them for the next round instead of failing them. */
export async function holds() {
  const { data, error } = await supabase.from(OUTBOX).select("id,step,variables")
    .eq("sequence", PARTNER_SEQUENCE).eq("status", "active").in("step", [1, 2]).limit(1000);
  if (error) throw new Error(error.message);
  return new Set((data || []).filter((r) => !r.variables?.[`brands${BRAND_STEPS[r.step]}`]).map((r) => r.id));
}

// ---------------------------------------------------------------- the run --

/** The hourly run: the brands for the next emails, then search, enrich,
 *  qualify, and enrol when that is on. */
export async function runPipeline({ now = new Date(), deps = {} } = {}) {
  const settings = await readSettings();
  const out = {};
  const until = Date.now() + RUN_MS;
  // People already being written to get their brands whatever the switches say.
  out.brands = await prepareBrandEmails({ ask: deps.ask, query: deps.query, now, until: Date.now() + RUN_MS / 3 }).catch((e) => ({ error: e.message }));
  if (!settings.partner_pipeline) return { ...out, off: true };
  const left = async () => Math.max(0, settings.partner_daily_credits - await spentToday(now));
  const counts = await enrolledCounts(now);
  // Stop looking once the plan's 500 have been written to.
  const full = counts.ever >= GOALS.reached;
  if (!full) {
    if (settings.partner_social_search) {
      out.find = await findCandidates({ budget: await left(), now, search: deps.search }).catch((e) => ({ error: e.message }));
      out.enrich = await enrichCandidates({ budget: await left(), now, lookup: deps.lookup, until: Date.now() + RUN_MS / 3 }).catch((e) => ({ error: e.message }));
    }
    out.qualify = await qualifyCandidates({ ask: deps.ask, until }).catch((e) => ({ error: e.message }));
  } else {
    out.full = true;
  }
  if (settings.partner_auto_send && !full) {
    out.enrol = await enrolCandidates({ dailyMost: settings.partner_daily_new, query: deps.query, now }).catch((e) => ({ error: e.message }));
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

const LIST_COLUMNS = "id,handle,platform,source_url,country,full_name,first_name,followers,engagement,status,email,biography,category,"
  + "scores,score,segment,reason,topic,skip_reason,outbox_id,found_at,qualified_at,enrolled_at,decided_by";

/** One view of the candidates, paged by the server. */
export async function listCandidates({ view = "qualified", limit = 25, offset = 0 } = {}) {
  const statuses = VIEWS[view] || VIEWS.qualified;
  const order = view === "enrolled" ? "enrolled_at" : view === "qualified" ? "score" : "updated_at";
  const { data, error, count } = await supabase.from(TABLE).select(LIST_COLUMNS, { count: "exact" })
    .in("status", statuses).order(order, { ascending: false, nullsFirst: false }).order("id", { ascending: true })
    .range(offset, offset + limit - 1);
  if (error) throw new Error(error.message);
  const items = data || [];
  // Where each enrolled person is in the emails.
  const boxes = items.map((i) => i.outbox_id).filter(Boolean);
  if (boxes.length) {
    const { data: rows } = await supabase.from(OUTBOX).select("id,status,step,intent,needs_person,reply_at,last_sent_at,stop_reason").in("id", boxes);
    const by = Object.fromEntries((rows || []).map((r) => [r.id, r]));
    for (const i of items) i.outreach = by[i.outbox_id] || null;
  }
  return { view, items, total: count || 0 };
}

async function platformCounts() {
  const out = [];
  for (const platform of [...PLATFORMS, "web"]) {
    out.push({
      platform, label: PLATFORM_NAMES[platform],
      found: await countWhere((q) => q.eq("platform", platform)),
      written: await countWhere((q) => q.eq("platform", platform).eq("status", "enrolled")),
    });
  }
  return out;
}

async function countWhere(build) {
  const { count } = await build(supabase.from(TABLE).select("id", { count: "exact", head: true }));
  return count || 0;
}

/** What the main app knows about the invited partners, for the goals. */
export async function partnerNumbers(query = cloudSqlQuery, target = "prod") {
  const { rows } = await query(
    `with partners as (
       select p.user_id, p.video_status from pitch_partners p
        where p.programme = 'strategic' and p.activated_at is not null
     ), referred as (
       select r.referee_user_id as user_id from pitch_partner_referrals r join partners p on p.user_id = r.partner_user_id
     ), recent as (
       select x.creator_user_id as user_id, count(*) as n from pitches x
        where x.sent_at >= now() - interval '30 days' group by 1
     ), creators as (
       select user_id from partners union select user_id from referred
     ), won as (
       -- Brands that opened an account from one of these creators' pitches:
       -- the brand acted on the pitch, or signed up through it.
       select x.brand_user_id as user_id from pitches x join creators c on c.user_id = x.creator_user_id
        where x.brand_user_id is not null and x.deleted = '-infinity'
       union
       select b.referee_user_id from brand_referrals b join creators c on c.user_id = b.referrer_user_id
        where b.referral_code = 'pitch' and b.referee_user_id is not null
     )
     select
       (select count(*) from partner_invites where programme = 'strategic') as invited,
       (select count(*) from partners) as activations,
       (select count(*) from partners p join recent c on c.user_id = p.user_id) as active_partners,
       (select count(*) from partners where video_status = 'verified') as publishing,
       (select count(*) from referred) as referred,
       (select count(*) from referred f where exists (
          select 1 from creator_plans c where c.user_id = f.user_id and not c.refund_due and (
            (c.plan = 'founding' and c.status = 'paid') or
            (c.plan = 'pro' and c.stripe_subscription_id is not null and c.status in ('active', 'past_due'))))) as paying_referred,
       (select coalesce(sum(c.n), 0) from partners p join recent c on c.user_id = p.user_id) as partner_pitches,
       (select coalesce(sum(c.n), 0) from referred f join recent c on c.user_id = f.user_id) as referred_pitches,
       (select count(*) from won w where
          exists (select 1 from app_subscriptions s where s.user_id::text = w.user_id::text and not coalesce(s.test, false))
          or exists (select 1 from brands br where br.user_id = w.user_id and br.trial_activation_date is not null)) as brand_trials,
       (select count(*) from won w where exists (
          select 1 from app_subscriptions s where s.user_id::text = w.user_id::text and not coalesce(s.test, false) and (
            (s.provider = 'stripe' and s.stripe_status in ('active', 'past_due')) or
            (s.provider = 'shopify' and s.status = 'ACTIVE' and (s.trial_ends_at is null or s.trial_ends_at < now()))))) as paying_brands`, [], target);
  const r = rows[0] || {};
  const n = (v) => Number(v) || 0;
  return {
    invited: n(r.invited), activations: n(r.activations), activePartners: n(r.active_partners), publishing: n(r.publishing),
    referred: n(r.referred), payingReferred: n(r.paying_referred),
    partnerPitches: n(r.partner_pitches), referredPitches: n(r.referred_pitches),
    monthlyPitches: n(r.partner_pitches) + n(r.referred_pitches),
    brandTrials: n(r.brand_trials), payingBrands: n(r.paying_brands),
  };
}

/**
 * What the programme has cost and what that is per person. Credits are
 * valued at the rate on the Costs page (provider_costs in the main app); with
 * no rate there, or one not in dollars, the total is left out, not guessed.
 * Pure.
 */
export function costPer({ credits = 0, aiUsd = 0, rate = null, currency = "" } = {}, { written = 0, activations = 0 } = {}) {
  const known = Number.isFinite(rate) && rate >= 0 && currency === "USD";
  const round = (n) => Math.round(n * 100) / 100;
  const total = known ? round(credits * rate + aiUsd) : null;
  return {
    credits: Math.round(credits * 100) / 100, ai_usd: round(aiUsd), rate: known ? rate : null,
    total,
    per_written: total != null && written > 0 ? round(total / written) : null,
    per_activation: total != null && activations > 0 ? round(total / activations) : null,
  };
}

async function costNumbers(query, target) {
  const { data } = await supabase.from(SPEND).select("credits,ai_usd").limit(3000);
  let credits = 0;
  let aiUsd = 0;
  for (const r of data || []) { credits += Number(r.credits) || 0; aiUsd += Number(r.ai_usd) || 0; }
  let rate = null;
  let currency = "";
  try {
    const { rows } = await query("select unit_cost::text as unit_cost, currency from provider_costs where provider = 'influencers_club' and unit = 'credit' limit 1", [], target);
    if (rows[0]?.unit_cost != null) { rate = Number(rows[0].unit_cost); currency = String(rows[0].currency || "").toUpperCase(); }
  } catch (err) { console.error("[strategic-partners] reading the credit rate failed:", err.message); }
  return { credits, aiUsd, rate, currency };
}

/** The numbers on top of the page: the funnel, the goals, the week, the spend. */
export async function summary({ query = cloudSqlQuery, target = "prod", now = new Date() } = {}) {
  const [settings, found, withEmail, qualified, rejected, credits, counts] = await Promise.all([
    readSettings(),
    countWhere((q) => q),
    countWhere((q) => q.not("email", "is", null)),
    countWhere((q) => q.eq("status", "qualified")),
    countWhere((q) => q.in("status", VIEWS.rejected)),
    spentToday(now),
    enrolledCounts(now),
  ]);
  const { data: boxes } = await supabase.from(OUTBOX).select("status,step,intent,signed_up_at").eq("sequence", PARTNER_SEQUENCE).limit(2000);
  const all = boxes || [];
  const week = roomToday({ startedAt: counts.first, enrolledEver: counts.ever, enrolledToday: counts.today, dailyMost: settings.partner_daily_new, now });
  let partners = null;
  let partnersError = "";
  try { partners = await partnerNumbers(query, target); } catch (err) { partnersError = "The main app’s numbers could not be read just now."; console.error("[strategic-partners]", err.message); }
  const reached = all.filter((b) => b.step > 0).length;
  const cost = costPer(await costNumbers(query, target), { written: reached, activations: partners?.activations || 0 });
  return {
    settings, limits: LIMITS, goals: GOALS, cost,
    by_platform: await platformCounts(),
    funnel: {
      found, with_email: withEmail, qualified, enrolled: counts.ever, rejected,
      reached,
      replied: all.filter((b) => b.status === "replied").length,
      interested: all.filter((b) => b.intent === "interested").length,
      signed_up: all.filter((b) => b.signed_up_at).length,
      opted_out: all.filter((b) => b.status === "unsubscribed").length,
    },
    week: { number: week.week, planned: week.planned, room_today: week.room, started: !!counts.first },
    segments: Object.entries(SEGMENTS).map(([key, s]) => ({ key, label: s.label, share: s.share, enrolled: counts.segments[key] || 0 })),
    countries: Object.keys(COUNTRIES).map((key) => ({ key, share: PER_COUNTRY, enrolled: counts.countries[key] || 0 })),
    partners, partnersError,
    credits_today: credits,
  };
}
