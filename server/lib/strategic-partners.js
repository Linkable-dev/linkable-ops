// Strategic partners: pillar 1 of the creator acquisition plan.
//
// The plan: reach 500 creator educators, coaches and community owners in the
// UK and the US over eight weeks; the goal is 200 Pitch Pro activations, 75
// partners who promote Linkable and 7,500 pitches a month.
//
// This file is the part before the invitation:
//   find     - searches Influencers Club for people who teach creators
//              (0.01 credits each), UK and US apart.
//   enrich   - their bio and an email address (0.2 credits each).
//   qualify  - Claude reads the bio and scores audience relevance,
//              credibility and reach; the verdict is taken here, in code.
//   enrol    - hands a qualified person to our own sender
//              (lib/direct-outreach.js, wording "creator_partner").
// A yes to those emails gets a private invitation link from the reply
// (lib/outreach-answers.js). What happens after the link is the main app's.
//
// Two team settings, both OFF until somebody turns them on:
//   partner_pipeline   - find, enrich and qualify by itself (spends credits).
//   partner_auto_send  - enrol qualified people without a person's Send.
// And two numbers: partner_daily_credits (the most to spend in a day) and
// partner_daily_new (the most people to start writing to in a day).

import { supabase } from "./supabase.js";
import { cloudSqlQuery } from "./cloudsql.js";
import { claudeMessage, cachedSystem } from "./anthropic.js";
import { discover, enrichProfile, COSTS } from "./influencers-club.js";
import { PARTNER_SEQUENCE } from "./direct-outreach.js";

export const TABLE = "strategic_partner_candidates";
const SPEND = "strategic_partner_spend";
const SETTINGS = "prospector_settings";
const OUTBOX = "prospector_outbox";

export const GOALS = { reached: 500, activations: 200, promoting: 75, monthlyPitches: 7500 };

export const DEFAULTS = {
  partner_pipeline: false,
  partner_auto_send: false,
  partner_daily_credits: 8,
  partner_daily_new: 20,
};
// The most a person can set, so a typo cannot spend the balance.
export const LIMITS = { partner_daily_credits: 50, partner_daily_new: 40 };

export const QUALIFY_MODEL = "claude-opus-5-5";
// US dollars per million tokens, for the cost kept on each candidate.
const PRICE = { in: 4, out: 20 };

// What is searched for. Plain descriptions, 3 to 150 characters each (the
// provider's limit); each runs once for the UK and once for the US.
export const SEARCHES = [
  "Coach who teaches content creators how to land brand deals and grow as an influencer",
  "UGC coach teaching creators how to get paid brand collaborations",
  "Creator educator with a course or a community for aspiring influencers",
  "Mentor running a membership or community for content creators and influencers",
  "Social media coach helping small creators monetise and pitch brands",
];
export const COUNTRIES = { UK: "United Kingdom", US: "United States" };
const SEARCH_SIZE = 50;
const MIN_FOLLOWERS = 3000;
// Per run. A run also stops by the clock (RUN_MS): the function it runs in
// has 60 seconds, and the timer starts it every hour of the working day.
const ENRICH_PER_RUN = 12;
const QUALIFY_PER_RUN = 12;
const RUN_MS = 40_000;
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

// ---------------------------------------------------------------- spending --

const day = (now = new Date()) => new Date(now).toISOString().slice(0, 10);

export async function spentToday(now = new Date()) {
  const { data } = await supabase.from(SPEND).select("credits").eq("day", day(now)).maybeSingle();
  return Number(data?.credits) || 0;
}

async function addSpend(credits, now = new Date()) {
  if (!(credits > 0)) return;
  const before = await spentToday(now);
  const { error } = await supabase.from(SPEND).upsert(
    { day: day(now), credits: Math.round((before + credits) * 1000) / 1000, updated_at: new Date().toISOString() },
    { onConflict: "day" },
  );
  if (error) console.error("[strategic-partners] recording the spend failed:", error.message);
}

// ---------------------------------------------------------------- finding --

/** Which search runs next: the one that has run least. Pure. */
export function nextSearch(state = {}) {
  let best = null;
  SEARCHES.forEach((text, i) => {
    for (const country of Object.keys(COUNTRIES)) {
      const key = `${i}:${country}`;
      const runs = Number(state[key]) || 0;
      if (!best || runs < best.runs) best = { key, text, country, runs };
    }
  });
  return best;
}

async function allHandles() {
  const out = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase.from(TABLE).select("handle").range(from, from + 999);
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

  const { data: kept } = await supabase.from(SETTINGS).select("value").eq("key", "partner_search_state").maybeSingle();
  const state = kept?.value && typeof kept.value === "object" ? kept.value : {};
  const pick = nextSearch(state);
  const known = await allHandles();
  const found = await search({
    ai_search: pick.text, locations: [COUNTRIES[pick.country]], followers_min: MIN_FOLLOWERS,
    has_email: true, exclude_handles: known,
  }, SEARCH_SIZE);
  await addSpend(found.creditsSpent, now);
  await supabase.from(SETTINGS).upsert(
    { key: "partner_search_state", value: { ...state, [pick.key]: pick.runs + 1 }, updated_at: new Date().toISOString() },
    { onConflict: "key" },
  );

  const seen = new Set(known);
  const rows = found.creators.filter((c) => !seen.has(c.handle)).map((c) => ({
    handle: c.handle, country: pick.country, search: pick.text, full_name: c.full_name,
    followers: c.followers, engagement: c.engagement, status: "found",
    credits: COSTS.CREDITS_PER_CREATOR,
  }));
  if (rows.length) {
    const { error } = await supabase.from(TABLE).upsert(rows, { onConflict: "handle", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return { search: pick.text, country: pick.country, found: rows.length, credits: found.creditsSpent };
}

// ---------------------------------------------------------------- enriching --

async function patch(id, fields) {
  const { error } = await supabase.from(TABLE).update({ ...fields, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Bio and email for the people found, oldest first, within the budget. */
export async function enrichCandidates({ budget, lookup = enrichProfile, limit = ENRICH_PER_RUN, now = new Date(), until = Infinity } = {}) {
  const most = Math.min(limit, Math.floor(budget / COSTS.CREDITS_PER_PROFILE));
  if (most < 1) return { skipped: "the day’s credits are used" };
  const { data, error } = await supabase.from(TABLE).select("id,handle,credits").eq("status", "found")
    .order("found_at", { ascending: true }).limit(most);
  if (error) throw new Error(error.message);
  const out = { looked: 0, with_email: 0, credits: 0 };
  for (const row of data || []) {
    if (Date.now() > until) break;
    const got = await lookup(row.handle);
    if (!got.ok) {
      // Stopped by the provider (no credits, the day's limit, fair use):
      // leave everyone as they are and try again on the next working day.
      if (got.stop) { out.stopped = got.code; break; }
      await patch(row.id, { status: "no_email", skip_reason: `The profile could not be read (${got.code}).`, enriched_at: new Date().toISOString() });
      continue;
    }
    out.looked += 1;
    out.credits += got.creditsSpent;
    await addSpend(got.creditsSpent, now);
    const usable = got.email && got.emailStatus === "valid";
    if (usable) out.with_email += 1;
    await patch(row.id, {
      status: usable ? "enriched" : "no_email",
      skip_reason: usable ? null : (got.email ? "The address could not be confirmed." : "No email address was found."),
      email: got.email || null, email_status: got.emailStatus, biography: got.biography,
      full_name: got.fullName || undefined, followers: got.followers || undefined,
      engagement: got.engagement ?? undefined, category: got.category, verified: got.verified,
      links: got.links, credits: Number(row.credits || 0) + got.creditsSpent,
      enriched_at: new Date().toISOString(),
    });
  }
  return out;
}

// ---------------------------------------------------------------- qualifying --

const QUALIFY_RULES = `You help Linkable choose who to invite as a strategic partner. Linkable's tool Pitch lets a creator pitch any brand they would like to work with. We are looking for people who TEACH or LEAD other content creators: creator educators, coaches, UGC mentors, and owners of creator communities, courses or memberships. Their audience is other creators. A person who is only a creator themselves, a brand, an agency selling to brands, or a business coach for non-creators is not who we want.

You are given one Instagram profile: name, bio, category, followers, links. Judge only from what is written there.

Score each from 1 (no) to 5 (clearly yes):
- audience: the people who follow them are content creators or people trying to become one.
- credibility: they look like a real, established teacher or community owner (a named course, programme, community, results, press, a clear offer), not a beginner or a get-rich-quick account.
- distribution: they have a way to reach those creators beyond posts (a community, a membership, a newsletter, a course, a podcast, a sizeable following).

teaches_creators: true only when the bio itself shows they teach, coach or lead other creators.

first_name: the person's first name when the profile's name is plainly a person's name; otherwise an empty string.

opening: ONE sentence, 60 to 200 characters, that we put at the top of our first email to say why we are writing to this person in particular. It must be built only from what their bio says they teach or run. Write it in the first person as a Linkable team member, plainly, in British English. Start with "I came across your profile". Do not flatter, do not use numbers, do not use an exclamation mark, an emoji or a link, do not say you follow them, watched their content, bought their course or are a fan. Example: "I came across your profile while looking for people who teach creators how to work with brands, and your UGC coaching programme is exactly that."

reason: one plain sentence a colleague can read to see why you scored it this way.`;

const QUALIFY_SCHEMA = {
  type: "object",
  properties: {
    audience: { type: "integer" },
    credibility: { type: "integer" },
    distribution: { type: "integer" },
    teaches_creators: { type: "boolean" },
    first_name: { type: "string" },
    opening: { type: "string" },
    reason: { type: "string" },
  },
  required: ["audience", "credibility", "distribution", "teaches_creators", "first_name", "opening", "reason"],
  additionalProperties: false,
};

/** Why an opening sentence may not go in an email; "" when it may. Pure. */
export function openingProblem(opening) {
  const text = String(opening || "").trim();
  if (text.length < 60 || text.length > 220) return "the opening is too short or too long";
  if (!/^I came across your profile\b/.test(text)) return "the opening does not start as asked";
  if (/\d/.test(text)) return "the opening has a number";
  if (/https?:|www\.|@/.test(text)) return "the opening has a link or a handle";
  if (/!|\p{Extended_Pictographic}/u.test(text)) return "the opening has an exclamation mark or an emoji";
  if ((text.match(/[.?]/g) || []).length > 1 || /\n/.test(text)) return "the opening is more than one sentence";
  if (/\b(love|loved|fan|follow(ing|ed)?|watch(ed|ing)?|bought|inspir\w+|amazing|incredible|impress\w+)\b/i.test(text)) {
    return "the opening flatters or claims something that did not happen";
  }
  return "";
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

const score = (n) => (Number.isInteger(n) && n >= 1 && n <= 5 ? n : 0);

/** The verdict on one answer from the model. Pure. */
export function verdict(out) {
  const scores = { audience: score(out.audience), credibility: score(out.credibility), distribution: score(out.distribution) };
  const total = scores.audience + scores.credibility + scores.distribution;
  let why = "";
  if (out.teaches_creators !== true) why = "The bio does not show they teach or lead other creators.";
  else if (Math.min(scores.audience, scores.credibility, scores.distribution) < 3) why = "One of the three scores is under 3.";
  else if (total < 11) why = "The three scores add up to less than 11 of 15.";
  else if (openingProblem(out.opening)) why = `No usable first line: ${openingProblem(out.opening)}.`;
  return { qualified: !why, scores, total, why };
}

function profileText(row) {
  return [
    `Handle: @${row.handle}`,
    `Name: ${row.full_name || "(none)"}`,
    `Category: ${row.category || "(none)"}`,
    `Followers: ${row.followers || "unknown"}`,
    `Verified: ${row.verified ? "yes" : "no"}`,
    `Links: ${(row.links || []).join(", ") || "(none)"}`,
    `Bio:\n${row.biography || "(empty)"}`,
  ].join("\n");
}

/** Claude reads each enriched profile; the verdict is taken in code. */
export async function qualifyCandidates({ ask = claudeMessage, limit = QUALIFY_PER_RUN, until = Infinity } = {}) {
  const { data, error } = await supabase.from(TABLE).select("*").eq("status", "enriched")
    .order("enriched_at", { ascending: true }).limit(limit);
  if (error) throw new Error(error.message);
  const out = { read: 0, qualified: 0, rejected: 0 };
  for (const row of data || []) {
    if (Date.now() > until) break;
    let res;
    try {
      res = await ask({
        model: QUALIFY_MODEL,
        system: cachedSystem(QUALIFY_RULES),
        maxTokens: 2000,
        temperature: null, // not accepted by this model
        outputConfig: { effort: "low", format: { type: "json_schema", schema: QUALIFY_SCHEMA } },
        messages: [{ role: "user", content: profileText(row) }],
      });
    } catch (err) {
      out.error = String(err.message).slice(0, 160);
      break; // the key or the service: the next run tries again
    }
    const u = res.usage || {};
    const cost = ((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1) / 1e6 * PRICE.in
      + (u.output_tokens || 0) / 1e6 * PRICE.out;
    let answer = null;
    try { answer = JSON.parse(res.text); } catch { /* handled below */ }
    out.read += 1;
    if (!answer) {
      await patch(row.id, { status: "rejected", reason: "The profile could not be judged.", ai_cost_usd: cost, qualified_at: new Date().toISOString() });
      out.rejected += 1;
      continue;
    }
    const v = verdict(answer);
    await patch(row.id, {
      status: v.qualified ? "qualified" : "rejected",
      scores: v.scores,
      reason: [String(answer.reason || "").slice(0, 300), v.why].filter(Boolean).join(" "),
      opening: v.qualified ? String(answer.opening).trim() : null,
      first_name: firstNameFrom(answer.first_name, row.full_name) || null,
      ai_cost_usd: cost,
      qualified_at: new Date().toISOString(),
    });
    out[v.qualified ? "qualified" : "rejected"] += 1;
  }
  return out;
}

// ---------------------------------------------------------------- enrolling --

const FALLBACK_BRANDS = "Brands post calls for creators every week, and Linkable lists the open ones for you to pitch.";

/** "Brands asking for creators right now include A, B and C." Pure. */
export function brandsLine(names) {
  const list = [...new Set((names || []).map((n) => String(n || "").trim()).filter((n) => n && n.length <= 40))].slice(0, 3);
  if (list.length < 2) return FALLBACK_BRANDS;
  const said = list.length === 2 ? `${list[0]} and ${list[1]}` : `${list[0]}, ${list[1]} and ${list[2]}`;
  return `Brands asking for creators right now include ${said}. Each of them can be pitched from Linkable.`;
}

async function liveBrandCalls(query) {
  try {
    const { rows } = await query(
      `select brand_name from pitch_signals
        where status = 'live' and is_brand_call and brand_name <> ''
        order by posted_at desc nulls last limit 12`, [], "prod");
    return rows.map((r) => r.brand_name);
  } catch (err) {
    console.error("[strategic-partners] reading brand calls failed:", err.message);
    return [];
  }
}

/** Who signs the emails and the way out under them: the same as the last
 *  creator the worker handed over, so both read as one sender. */
async function senderLines() {
  const { data } = await supabase.from(OUTBOX).select("variables").eq("audience", "creator")
    .neq("sequence", PARTNER_SEQUENCE).order("created_at", { ascending: false }).limit(1);
  const v = data?.[0]?.variables || {};
  return {
    signature: String(v.signature || "").trim(),
    senderName: String(v.senderName || "").trim(),
    footer: String(v.footer || "").trim() || "Not for you? Reply 'no thanks' and I won't follow up.",
  };
}

/** The row our sender reads for one candidate. Pure. */
export function outboxRow(c, { sender, brands }) {
  return {
    audience: "creator",
    sequence: PARTNER_SEQUENCE,
    to_email: c.email,
    handle: c.handle,
    auto: c.decided_by ? false : true,
    variables: {
      greeting: c.first_name ? `Hi ${c.first_name},` : "Hi,",
      opening: c.opening,
      brandsLine: brandsLine(brands),
      signature: sender.signature,
      senderName: sender.senderName,
      footer: sender.footer,
      firstName: c.first_name || "",
      country: c.country,
      partnerCandidate: c.id,
    },
  };
}

async function skip(c, why) {
  await patch(c.id, { status: "skipped", skip_reason: why });
  return { handle: c.handle, skipped: why };
}

async function enrolOne(c, { sender, brands, query }) {
  const email = String(c.email || "").toLowerCase();
  const { data: stopped } = await supabase.from("ai_suppressions").select("reason").ilike("email", email).limit(1);
  if (stopped?.[0]) return skip(c, "They asked us not to write to them.");
  const { data: there } = await supabase.from(OUTBOX).select("id").ilike("to_email", email).limit(1);
  if (there?.[0]) return skip(c, "We have already written to this address.");
  // Already on Linkable: an invitation to join would read as a mistake.
  const { rows } = await query("select 1 from users where lower(email) = $1 and deleted = 'infinity' limit 1", [email], "prod");
  if (rows.length) return skip(c, "They are already on Linkable.");

  const { data, error } = await supabase.from(OUTBOX).insert(outboxRow(c, { sender, brands })).select("id").single();
  if (error) {
    if (/duplicate|unique/i.test(error.message)) return skip(c, "We have already written to this address.");
    throw new Error(error.message);
  }
  await patch(c.id, { status: "enrolled", outbox_id: data.id, enrolled_at: new Date().toISOString() });
  return { handle: c.handle, enrolled: true };
}

async function enrolledToday(now = new Date()) {
  const { count } = await supabase.from(TABLE).select("id", { count: "exact", head: true })
    .gte("enrolled_at", `${day(now)}T00:00:00Z`);
  return count || 0;
}

async function enrolledEver() {
  const { count } = await supabase.from(TABLE).select("id", { count: "exact", head: true }).not("enrolled_at", "is", null);
  return count || 0;
}

/**
 * Hand qualified people to the sender. With `ids`, the ones a person chose
 * (their Send); without, the best scored first, up to the day's number.
 * Never more than the plan's 500 in all.
 */
export async function enrolCandidates({ ids = null, dailyNew = DEFAULTS.partner_daily_new, admin = null, query = cloudSqlQuery, now = new Date() } = {}) {
  const room = Math.min(dailyNew - await enrolledToday(now), GOALS.reached - await enrolledEver());
  if (room < 1) return { enrolled: 0, skipped: 0, full: true };
  let q = supabase.from(TABLE).select("*").eq("status", "qualified");
  q = ids ? q.in("id", ids) : q.order("qualified_at", { ascending: true });
  const { data, error } = await q.limit(ids ? Math.min(ids.length, room) : room);
  if (error) throw new Error(error.message);
  if (!data?.length) return { enrolled: 0, skipped: 0 };

  const sender = await senderLines();
  if (!sender.signature) {
    const e = new Error("No creator has been written to yet, so there is no sender name to sign with. Send one creator email first.");
    e.status = 409;
    throw e;
  }
  const brands = await liveBrandCalls(query);
  const out = { enrolled: 0, skipped: 0 };
  for (const c of data) {
    const res = await enrolOne({ ...c, decided_by: admin ? (admin.name || admin.email) : null }, { sender, brands, query });
    if (admin && res.enrolled) await patch(c.id, { decided_by: admin.name || admin.email });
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

// ---------------------------------------------------------------- the run --

/** The daily run: search, enrich, qualify, and enrol when that is on. */
export async function runPipeline({ now = new Date(), deps = {} } = {}) {
  const settings = await readSettings();
  if (!settings.partner_pipeline) return { off: true };
  const out = {};
  const until = Date.now() + RUN_MS;
  const left = async () => Math.max(0, settings.partner_daily_credits - await spentToday(now));
  // Stop looking once the plan's 500 have been written to.
  const full = await enrolledEver() >= GOALS.reached;
  if (!full) {
    out.find = await findCandidates({ budget: await left(), now, search: deps.search }).catch((e) => ({ error: e.message }));
    // Half the time each, so reading profiles cannot starve judging them.
    out.enrich = await enrichCandidates({ budget: await left(), now, lookup: deps.lookup, until: Date.now() + RUN_MS / 2 }).catch((e) => ({ error: e.message }));
    out.qualify = await qualifyCandidates({ ask: deps.ask, until }).catch((e) => ({ error: e.message }));
  } else {
    out.full = true;
  }
  if (settings.partner_auto_send && !full) {
    out.enrol = await enrolCandidates({ dailyNew: settings.partner_daily_new, query: deps.query, now }).catch((e) => ({ error: e.message }));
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

const LIST_COLUMNS = "id,handle,country,full_name,first_name,followers,engagement,status,email,biography,category,"
  + "scores,reason,opening,skip_reason,outbox_id,found_at,qualified_at,enrolled_at,decided_by";

/** One view of the candidates, paged by the server. */
export async function listCandidates({ view = "qualified", limit = 25, offset = 0 } = {}) {
  const statuses = VIEWS[view] || VIEWS.qualified;
  const order = view === "enrolled" ? "enrolled_at" : view === "qualified" ? "qualified_at" : "updated_at";
  const { data, error, count } = await supabase.from(TABLE).select(LIST_COLUMNS, { count: "exact" })
    .in("status", statuses).order(order, { ascending: false, nullsFirst: false }).range(offset, offset + limit - 1);
  if (error) throw new Error(error.message);
  const items = data || [];
  // Where each enrolled person is in the emails.
  const boxes = items.map((i) => i.outbox_id).filter(Boolean);
  if (boxes.length) {
    const { data: rows } = await supabase.from(OUTBOX).select("id,status,step,intent,needs_person,reply_at,last_sent_at").in("id", boxes);
    const by = Object.fromEntries((rows || []).map((r) => [r.id, r]));
    for (const i of items) i.outreach = by[i.outbox_id] || null;
  }
  return { view, items, total: count || 0 };
}

async function countWhere(build) {
  const { count } = await build(supabase.from(TABLE).select("id", { count: "exact", head: true }));
  return count || 0;
}

/** What the main app knows about the invited partners, for the goals. */
export async function partnerNumbers(query = cloudSqlQuery, target = "prod") {
  const { rows } = await query(
    `select
       (select count(*) from partner_invites where programme = 'strategic') as invited,
       count(*) filter (where p.activated_at is not null) as activations,
       count(*) filter (where p.activated_at is not null and (
         p.video_status = 'verified'
         or exists (select 1 from pitch_partner_referrals r where r.partner_user_id = p.user_id)
       )) as promoting,
       coalesce(sum((select count(*) from pitches x
                      where x.creator_user_id = p.user_id and x.sent_at >= now() - interval '30 days')), 0) as monthly_pitches,
       count(*) filter (where p.activated_at is not null and exists (
         select 1 from pitches x where x.creator_user_id = p.user_id and x.sent_at >= p.activated_at)) as active
     from pitch_partners p
     where p.programme = 'strategic'`, [], target);
  const r = rows[0] || {};
  return {
    invited: Number(r.invited) || 0, activations: Number(r.activations) || 0, promoting: Number(r.promoting) || 0,
    monthlyPitches: Number(r.monthly_pitches) || 0, active: Number(r.active) || 0,
  };
}

/** The numbers on top of the page: the funnel, the goals, the spend. */
export async function summary({ query = cloudSqlQuery, target = "prod", now = new Date() } = {}) {
  const [settings, found, withEmail, qualified, enrolled, rejected, credits] = await Promise.all([
    readSettings(),
    countWhere((q) => q),
    countWhere((q) => q.not("email", "is", null)),
    countWhere((q) => q.eq("status", "qualified")),
    countWhere((q) => q.not("enrolled_at", "is", null)),
    countWhere((q) => q.in("status", VIEWS.rejected)),
    spentToday(now),
  ]);
  const { data: boxes } = await supabase.from(OUTBOX).select("status,step,intent").eq("sequence", PARTNER_SEQUENCE).limit(2000);
  const reached = (boxes || []).filter((b) => b.step > 0).length;
  const replied = (boxes || []).filter((b) => b.status === "replied").length;
  const interested = (boxes || []).filter((b) => b.intent === "interested").length;
  const optedOut = (boxes || []).filter((b) => b.status === "unsubscribed").length;
  let partners = null;
  let partnersError = "";
  try { partners = await partnerNumbers(query, target); } catch (err) { partnersError = "The main app’s numbers could not be read just now."; console.error("[strategic-partners]", err.message); }
  return {
    settings, limits: LIMITS, goals: GOALS,
    funnel: { found, with_email: withEmail, qualified, enrolled, rejected, reached, replied, interested, opted_out: optedOut },
    partners, partnersError,
    credits_today: credits,
  };
}
