// "Direct brand acquisition via DMs" (the founder's board, Pillar 4, Dec
// 2026): everything that happens after a brand answers a DM.
//
//   Private invitation  the founder shares a sign-up link that gives the brand
//                       30 days of complimentary access. The main app makes
//                       the link (lib/brandInvites.js); ops keeps it, shows
//                       how far it got, and says when it is about to end.
//   Campaign Activation guidance by DM while the brand has no live campaign:
//                       two days after sign-up, once more at day 7, and one
//                       congratulation when the first campaign goes live.
//   Strategy Check-in   day 15: an optional 20-minute call. One call per
//                       brand, ever.
//   Conversion Follow-up day 25: what they did, and choosing a plan before
//                       the access ends.
//   Brand Monetisation  read, never messaged: "Paying since ...".
//
// Nothing here writes to a brand. Each message is drafted for a person, who
// copies it into Instagram and marks it sent, like a first DM: Meta only lets
// software answer inside 24 hours of the brand's last message.
//
// Team settings, both off until somebody turns them on:
//   dm_private_invites  making, cancelling and following private links.
//   dm_after_signup     the after sign-up steps and their drafts.
// And dm_after_ai_usd_per_day, the most Claude may cost for those drafts.

import { claudeMessage, cachedSystem } from "./anthropic.js";
import { sanitizeStyle, findStyleIssues } from "../automation/conversation-ai.js";
import {
  DM_MODEL, DRAFT_TOOL, LANGUAGES, URL_RE, brandNameFor, costOf, languageFor, signature,
} from "./instagram-dm-writer.js";
import { DM_COLUMNS, SETTINGS, SETTING_DEFAULTS, readSettings, shapeDm } from "./instagram-dm-queue.js";
import { INVITE_MATCH } from "./dm-conversions.js";
import { planState } from "./brand-health.js";
import { NOT_LIVE_YET } from "./brandInvites.js";

export const TABLE = "prospector_leads";
export const STEPS = "prospector_dm_steps";
const SPEND_KEY = "dm_after_ai_spend";
const DAY = 86_400_000;

// The board's days.
export const GUIDANCE_1_DAY = 2;
export const GUIDANCE_2_DAY = 7;
export const CHECKIN_FROM_DAY = 15;
export const CHECKIN_TO_DAY = 20;
export const CONVERSION_FROM_DAY = 25;
// Complimentary access lasts this long; also the window for a brand whose
// access end the app does not state.
export const ACCESS_DAYS = 30;
export const CALL_MINUTES = 20;
// A link with this many days left, still unused, is a thing to do.
export const LINK_ENDING_DAYS = 5;

export const STEP_NAMES = ["guidance_1", "guidance_2", "campaign_live", "checkin", "conversion"];
export const STEP_LABELS = {
  guidance_1: "Help them launch",
  guidance_2: "Help them launch, second and last time",
  campaign_live: "Their first campaign is live",
  checkin: "Day 15 check-in",
  conversion: "Day 25 follow-up",
};

// The only links an after sign-up message may carry, and which step may.
export const APP_LINK = "https://app.linkable.link";
export const CALL_LINK = "https://calendly.com/federico-linkable/linkable-demo?utm_source=instagram_dm&utm_medium=dm&utm_campaign=day15_checkin";
export const STEP_LINK = { guidance_1: APP_LINK, guidance_2: APP_LINK, checkin: CALL_LINK };
// The check-in is the offer of the call, so its link must be there.
const LINK_REQUIRED = { checkin: true };

// The body, before the signature and not counting a link the step requires.
export const STEP_TARGET_CHARS = 420;
export const STEP_MAX_CHARS = 500;

// A run answers inside the 60 seconds a function has.
const RUN_MS = 40_000;
const DRAFT_BY_MS = 30_000;
const INVITES_MS = 12_000;
export const STEP_DRAFTS_PER_RUN = 6;
export const INVITES_PER_RUN = 40;
// A brand past this many days since sign-up has nothing left to be due.
const LOOK_BACK_DAYS = 60;

const iso = (d) => new Date(d).toISOString();
const ymd = (d) => iso(d).slice(0, 10);
const who = (admin) => admin?.name || admin?.email || null;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const usd = (n) => Math.round(n * 10000) / 10000;

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const longDate = (d, language = "en") => new Intl.DateTimeFormat(language === "it" ? "it-IT" : "en-GB", {
  day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
}).format(new Date(d));

// ------------------------------------------------------------------ storage --
//
// The few reads and writes this file makes, so a test can hand in a list held
// in memory.

async function supa() {
  return (await import("./supabase.js")).supabase;
}

const realDb = {
  async lead(handle) {
    const { data, error } = await (await supa()).from(TABLE).select(DM_COLUMNS).eq("handle", handle).maybeSingle();
    if (error) throw new Error(error.message);
    return data || null;
  },
  async saveLead(handle, patch) {
    const { data, error } = await (await supa()).from(TABLE).update(patch).eq("handle", handle).select(DM_COLUMNS).maybeSingle();
    if (error) throw new Error(error.message);
    return data || null;
  },
  /** Links that may still change: longest unchecked first. */
  async openInvites(limit) {
    const { data, error } = await (await supa()).from(TABLE).select(DM_COLUMNS)
      .in("dm_invite_status", ["live", "opened"])
      .order("dm_invite_checked_at", { ascending: true, nullsFirst: true }).limit(limit);
    if (error) throw new Error(error.message);
    return data || [];
  },
  async signedUpSince(since, limit = 500) {
    const { data, error } = await (await supa()).from(TABLE).select(DM_COLUMNS)
      .gte("converted_at", since).order("converted_at", { ascending: false }).limit(limit);
    if (error) throw new Error(error.message);
    return data || [];
  },
  async steps(leadIds) {
    if (!leadIds.length) return [];
    const { data, error } = await (await supa()).from(STEPS).select("*").in("lead_id", leadIds);
    if (error) throw new Error(error.message);
    return data || [];
  },
  async saveStep(leadId, step, patch) {
    const { data, error } = await (await supa()).from(STEPS)
      .upsert({ lead_id: leadId, step, ...patch, updated_at: new Date().toISOString() }, { onConflict: "lead_id,step" })
      .select("*").single();
    if (error) throw new Error(error.message);
    return data;
  },
  async value(key) {
    const { data } = await (await supa()).from(SETTINGS).select("value").eq("key", key).maybeSingle();
    return data?.value ?? null;
  },
  async saveValue(key, value) {
    const { error } = await (await supa()).from(SETTINGS)
      .upsert({ key, value, updated_at: new Date().toISOString(), updated_by: "instagram-dm-after" }, { onConflict: "key" });
    if (error) throw new Error(error.message);
  },
};

// The main app's database, read only.
async function appQuery(text, params, target = "prod") {
  const { cloudSqlQuery } = await import("./cloudsql.js");
  return cloudSqlQuery(text, params, target);
}

/** What each function uses to reach the outside. A test replaces any of them. */
function using(deps = {}) {
  return {
    db: realDb,
    settings: readSettings,
    ask: claudeMessage,
    invites: {
      create: async (...a) => (await import("./brandInvites.js")).createBrandInvite(...a),
      get: async (...a) => (await import("./brandInvites.js")).getBrandInvite(...a),
      revoke: async (...a) => (await import("./brandInvites.js")).revokeBrandInvite(...a),
    },
    progress: async (userIds, target) => (await import("./brand-health.js")).loadBrandProgress(userIds, { query: appQuery, target }),
    conversions: async () => (await import("./dm-conversions.js")).refreshConversions(),
    ...deps,
  };
}

// ------------------------------------------------------- private invitation --

export const inviteRef = (lead) => `ops:instagram_dm:${lead.id}`;
const targetOf = (lead) => (lead?.dm_invite_target === "dev" ? "dev" : "prod");

const INVITES_OFF = "Turn on “Private invitation links” first.";

/** Why a brand cannot be given a link now; "" when it can. Pure. */
export function inviteProblem(lead) {
  if (!lead) return "That brand isn’t on the list.";
  if (!["sent", "replied"].includes(lead.dm_state)) return "A private link is for a brand that has been written to. Mark the DM sent first.";
  if (lead.dm_invite_claimed_at) return "This brand has already signed up with its link.";
  if (lead.dm_declined_at) return "This brand said no. Undo that first if they changed their mind.";
  return "";
}

/** The lead's link fields for an answer of the app. Pure. */
export function inviteFields(invite, { by = null, target = "prod", now = new Date() } = {}) {
  return {
    dm_invite_url: invite.url,
    dm_invite_created_at: invite.created_at || iso(now),
    dm_invite_expires_at: invite.expires_at || iso(new Date(now).getTime() + ACCESS_DAYS * DAY),
    dm_invite_by: by,
    dm_invite_target: target === "dev" ? "dev" : "prod",
    dm_invite_status: "live",
    dm_invite_checked_at: iso(now),
    // A new link starts again: the one before it no longer works.
    dm_invite_sent_at: null, dm_invite_opened_at: null, dm_invite_open_count: 0,
    dm_invite_claimed_at: null, dm_invite_user_id: null,
  };
}

/**
 * "Make private link" (and "Make a new link": asking again ends the earlier
 * one in the app, and the new link takes its place here).
 */
export async function makeInvite(handle, admin = null, { target = "prod", deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  if ((await d.settings()).dm_private_invites !== true) throw fail(409, INVITES_OFF);
  const lead = await d.db.lead(handle);
  const problem = inviteProblem(lead);
  if (problem) throw fail(lead ? 409 : 404, problem);
  const invite = await d.invites.create({
    label: brandNameFor(lead) || `@${lead.handle}`,
    instagramHandle: lead.handle,
    email: lead.contact_email || "",
    ref: inviteRef(lead),
    actor: admin?.email || "",
  }, target);
  return shapeDm(await d.db.saveLead(handle, inviteFields(invite, { by: who(admin), target, now })));
}

/** "Link sent": a person pasted it into the conversation. */
export async function markInviteSent(handle, _admin = null, { deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  const lead = await d.db.lead(handle);
  if (!lead) throw fail(404, "That brand isn’t on the list.");
  if (!lead.dm_invite_url || !["live", "opened"].includes(lead.dm_invite_status)) {
    throw fail(409, "There is no working link for this brand. Make one first.");
  }
  return shapeDm(await d.db.saveLead(handle, { dm_invite_sent_at: lead.dm_invite_sent_at || iso(now) }));
}

/** "Cancel link": it stops working at once. A link already used is kept. */
export async function cancelInvite(handle, admin = null, { deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  if ((await d.settings()).dm_private_invites !== true) throw fail(409, INVITES_OFF);
  const lead = await d.db.lead(handle);
  if (!lead) throw fail(404, "That brand isn’t on the list.");
  if (!lead.dm_invite_url) throw fail(409, "This brand has no link to cancel.");
  if (lead.dm_invite_claimed_at) throw fail(409, "This brand has already signed up with its link, so it cannot be cancelled.");
  const invite = await d.invites.revoke({ ref: inviteRef(lead), instagramHandle: lead.handle, actor: admin?.email || "" }, targetOf(lead));
  // The app answers with the newest link: used in the meantime, it stays used.
  const patch = invite.status === "claimed"
    ? inviteStatusPatch(lead, invite, now)
    : { dm_invite_status: "revoked", dm_invite_checked_at: iso(now) };
  return shapeDm(await d.db.saveLead(handle, patch));
}

/**
 * What to write on the lead for the app's answer about its link. A link that
 * was used is the brand's sign-up: the date, how we know ("invite") and the
 * account, so the conversion and the results see it. Pure.
 */
export function inviteStatusPatch(lead, invite, now = new Date()) {
  const patch = { dm_invite_checked_at: iso(now) };
  const status = String(invite?.status || "");
  // "none": the app has no link under this reference. Nothing to learn.
  if (!["live", "opened", "claimed", "expired", "revoked"].includes(status)) return patch;
  patch.dm_invite_status = status;
  if (invite.expires_at) patch.dm_invite_expires_at = invite.expires_at;
  if (invite.opened_at) patch.dm_invite_opened_at = invite.opened_at;
  if (invite.open_count) patch.dm_invite_open_count = invite.open_count;
  if (status === "claimed") {
    const at = invite.claimed_at || iso(now);
    Object.assign(patch, {
      dm_invite_claimed_at: at,
      dm_invite_user_id: invite.claimed_by || null,
      converted_at: at,
      converted_match: INVITE_MATCH,
      converted_user_id: invite.claimed_by || lead?.converted_user_id || null,
    });
  }
  return patch;
}

/**
 * Asks the app how far each working link got. A link the app does not answer
 * for (not live yet, switched off, unreachable) ends the round with a plain
 * sentence; nothing is changed for it.
 */
export async function refreshInvites({ now = new Date(), deps = {}, dryRun = false, budgetMs = INVITES_MS, limit = INVITES_PER_RUN } = {}) {
  const d = using(deps);
  const started = Date.now();
  const leads = await d.db.openInvites(limit);
  const out = { checked: 0, opened: 0, claimed: [], expired: 0, revoked: 0, note: null };
  for (const lead of leads) {
    if (Date.now() - started > budgetMs) break;
    let invite;
    try {
      invite = await d.invites.get({ ref: inviteRef(lead), instagramHandle: lead.handle, actor: "ops" }, targetOf(lead));
    } catch (err) {
      // The same answer would come for every other link: stop asking.
      out.note = err.status ? err.message : NOT_LIVE_YET;
      if (!err.status) console.error("[instagram-dm-after] reading a link failed:", err.message);
      break;
    }
    out.checked += 1;
    const patch = inviteStatusPatch(lead, invite, now);
    if (patch.dm_invite_status === "opened" && lead.dm_invite_status !== "opened") out.opened += 1;
    if (patch.dm_invite_status === "claimed") out.claimed.push(lead.handle);
    if (patch.dm_invite_status === "expired") out.expired += 1;
    if (patch.dm_invite_status === "revoked") out.revoked += 1;
    if (!dryRun) await d.db.saveLead(lead.handle, patch);
  }
  return out;
}

/** A working link with five days or fewer left, still unused. Pure. */
export function linkEnding(lead, now = new Date()) {
  if (!lead?.dm_invite_url || lead.dm_invite_claimed_at || !lead.dm_invite_expires_at) return null;
  if (!["live", "opened"].includes(lead.dm_invite_status || "live")) return null;
  const left = new Date(lead.dm_invite_expires_at).getTime() - new Date(now).getTime();
  if (left <= 0 || left > LINK_ENDING_DAYS * DAY) return null;
  return {
    handle: lead.handle,
    brand_name: lead.brand_name || lead.ig_full_name || lead.handle,
    expires_at: lead.dm_invite_expires_at,
    opened: num(lead.dm_invite_open_count) > 0,
    text: `Their link ends on ${longDate(lead.dm_invite_expires_at)}.`,
  };
}

// ----------------------------------------------------------------- progress --

export const PLAN_LABELS = { paying: "Paying", complimentary: "Complimentary access", trial: "Trial", free: "Free" };

/**
 * What a brand has done, from the app's row for it (loadBrandProgress in
 * lib/brand-health.js). Only what the row states: a number that is not in it
 * is not in here. Pure.
 */
export function progressOf(row, lead = {}, now = new Date()) {
  if (!row) return null;
  const state = planState(row, now);
  const invited = lead.converted_match === INVITE_MATCH;
  const plan = state.paying ? "paying"
    : state.inTrial ? (!state.hasPlan && (invited || state.granted) ? "complimentary" : "trial")
      : "free";
  const accessUntil = row.trial_expiration_date ? iso(row.trial_expiration_date) : null;
  return {
    user_id: String(row.user_id),
    store_name: row.store_name || null,
    signed_up_at: row.signed_up_at ? iso(row.signed_up_at) : null,
    store_connected: row.store_connected === true,
    campaigns_created: num(row.campaigns_created),
    campaigns_live: num(row.active_campaigns),
    first_campaign_at: row.first_campaign_at ? iso(row.first_campaign_at) : null,
    creators_applied: num(row.creators_applied),
    creators_accepted: num(row.creators_accepted),
    sample_orders: num(row.sample_orders),
    sales: num(row.sales),
    plan,
    paid_since: plan === "paying" && row.paid_since ? iso(row.paid_since) : null,
    access_until: accessUntil,
    read_at: iso(now),
  };
}

/** Day 0 is the day they signed up. Pure. */
export const dayNumber = (lead, now = new Date()) => Math.max(0, Math.floor((new Date(now).getTime() - new Date(lead.converted_at).getTime()) / DAY));

/** When the access ends: the app's date, else 30 days from sign-up. Pure. */
export const accessEnd = (lead, progress) => (progress?.access_until
  ? new Date(progress.access_until)
  : new Date(new Date(lead.converted_at).getTime() + ACCESS_DAYS * DAY));

const launched = (p) => Boolean(p?.first_campaign_at) || num(p?.campaigns_live) > 0;

/** A brand we do not write to any more. Pure. */
export const askedToStop = (lead) => Boolean(lead?.dm_declined_at) || lead?.dm_state === "skipped" || lead?.decision === "hide";

const handled = (steps, name) => (steps || []).find((s) => s.step === name && (s.sent_at || s.skipped_at));
const dueAt = (lead, day) => iso(new Date(lead.converted_at).getTime() + day * DAY);

/**
 * The one next step that is due for a brand that signed up, or why there is
 * none. Pure.
 *   → { step, label, due_at }            a message to send
 *   → { outcome, text }                  the end of the road: paying, or
 *                                        access ended. Nothing is ever due after.
 *   → { none: "..." }                    nothing now, in a plain sentence
 */
export function nextStep(lead, progress, steps = [], now = new Date()) {
  if (!lead?.converted_at) return { none: "This brand has not signed up." };
  if (!progress) return { none: "Their account could not be read, so no step is offered." };
  // The outcomes come first: they are read, not messaged, and final.
  if (progress.plan === "paying") {
    return { outcome: "paying", text: progress.paid_since ? `Paying since ${longDate(progress.paid_since)}.` : "Paying." };
  }
  // Ended: no plan and no trial of any kind, and the access date has passed
  // (for a brand the app gives no date for, its first 30 days).
  const end = accessEnd(lead, progress);
  if (progress.plan === "free" && end.getTime() <= new Date(now).getTime()) {
    return {
      outcome: "ended",
      text: progress.access_until ? `Access ended on ${longDate(end)}, on Free.` : `Their first ${ACCESS_DAYS} days ended on ${longDate(end)}, on Free.`,
    };
  }
  if (askedToStop(lead)) return { none: "They asked us to stop, so nothing more is sent." };

  const day = dayNumber(lead, now);
  const due = (step, from) => ({ step, label: STEP_LABELS[step], due_at: dueAt(lead, from) });

  // Day 25 until the access ends: the conversion follow-up.
  if (day >= CONVERSION_FROM_DAY && !handled(steps, "conversion")) return due("conversion", CONVERSION_FROM_DAY);
  // Day 15 to 20: the optional call. One call per brand, ever: once it has
  // been offered no step offers it again.
  if (day >= CHECKIN_FROM_DAY && day <= CHECKIN_TO_DAY && !handled(steps, "checkin") && !lead.dm_call_offered_at) {
    return due("checkin", CHECKIN_FROM_DAY);
  }
  if (launched(progress)) {
    // One congratulation, once, unless a later message already covered it.
    const liveAt = progress.first_campaign_at ? new Date(progress.first_campaign_at).getTime() : 0;
    const covered = (steps || []).some((s) => ["checkin", "conversion"].includes(s.step) && s.sent_at
      && new Date(s.sent_at).getTime() >= liveAt);
    if (!handled(steps, "campaign_live") && !covered) {
      return { step: "campaign_live", label: STEP_LABELS.campaign_live, due_at: progress.first_campaign_at || iso(now) };
    }
    return { none: "Their campaign is live. Nothing to send until the next step." };
  }
  // No live campaign: at most two nudges, the second from day 7.
  if (day >= GUIDANCE_2_DAY && day < CHECKIN_FROM_DAY && !handled(steps, "guidance_2")) return due("guidance_2", GUIDANCE_2_DAY);
  if (day >= GUIDANCE_1_DAY && day < GUIDANCE_2_DAY && !handled(steps, "guidance_1")) return due("guidance_1", GUIDANCE_1_DAY);
  return { none: "Nothing is due today." };
}

// ---------------------------------------------------------- the step writer --

const STEP_SYSTEM = `You write one short Instagram DM from Federico, Linkable's founder, to an
ecommerce brand that has already signed up to Linkable after talking to him on
Instagram. He sends it himself, from his own account, in a conversation that
is already open, so it must read like a quick personal message and not like a
newsletter or a reminder from a system.

Rules:
- Use only the facts you are given. Every number you write must be one of the
  numbers in the facts, written the same way. Never estimate or round, and
  never add a result, a benchmark, a promise or a deadline the facts do not
  state.
- A zero is not an achievement. Leave it out, or say plainly that it has not
  happened yet; never present it as progress.
- No prices, no plan names, no discounts, and never the words "free trial".
- At most one link, and only the one the instruction names, written exactly as
  given. No other URL, no email address, no phone number, no @handle.
- Body under ${STEP_TARGET_CHARS} characters, not counting the link. Plain text: no markdown,
  no hashtags, no emoji, no em dashes, at most one exclamation mark.
- Open with "Hey {brand}" (in Italian "Ciao {brand}"), with the brand's name
  as the facts give it. Do NOT sign it: the signature is added after you.
- British spelling. Write in the language you are told to use; in Italian
  write natural Italian, with "voi" for the brand.
- Never say "checking in", "following up" or "just", never apologise, never
  say this message was planned, and never name a day number.
- Only offer a call when the instruction tells you to.

Call draft_dm with the finished body.`;

export const STEP_INSTRUCTIONS = {
  guidance_1: `This brand signed up and has not launched a campaign yet. Offer to help them get their first campaign live, here in DMs. Name the one next thing to do, from the facts: create their first campaign if none exists, otherwise launch the one they started. Do not tell them to connect a store: Linkable works with Shopify, WooCommerce, Squarespace, Stripe or no store at all, and we only know about Shopify. End with one easy question about what is holding them up. You may give this link, once: ${APP_LINK}`,
  guidance_2: `This brand still has not launched a campaign, and this is the last time we bring it up, so keep it lighter and shorter than a reminder. Offer to set the first campaign up with them here in DMs, and ask one question that takes one line to answer (for example which product they would start with). You may give this link, once: ${APP_LINK}`,
  campaign_live: "Their first campaign is live. Congratulate them in one line, then give exactly one practical tip, the one that fits the facts best: answer creator applications within a day; or send accepted creators their product promptly; or share the campaign on their own Instagram so creators who already like the brand apply. No link, and no claim about what the tip will achieve.",
  checkin: `They are about half way through their complimentary access. Say in one line where they stand, with the real numbers from the facts. Then offer an OPTIONAL ${CALL_MINUTES}-minute call to review progress and give them recommendations, and make it clear that carrying on here in DMs is just as good. Give the booking link exactly as written, on its own line: ${CALL_LINK}`,
  conversion: "Their complimentary access ends on the date in the facts. Review what they did in one or two lines, with the real numbers from the facts only. Then encourage them to keep going by choosing a plan in Settings, Plan before that date. If the facts give no end date, do not name one. No prices, no plan names, no link, and do not offer a call.",
};

/**
 * What a step's message is written from: the progress read and nothing else.
 * Kept on the step (facts) so anybody can see what a draft was based on. Pure.
 */
export function stepFacts(lead, progress, step, { now = new Date(), language } = {}) {
  const lang = LANGUAGES[language] ? language : (LANGUAGES[lead.dm_language] ? lead.dm_language : languageFor(lead));
  return {
    step,
    brand: brandNameFor(lead),
    handle: lead.handle,
    language: lang,
    days_since_signup: dayNumber(lead, now),
    store_connected: progress.store_connected === true,
    campaigns_created: num(progress.campaigns_created),
    campaigns_live: num(progress.campaigns_live),
    creators_applied: num(progress.creators_applied),
    creators_accepted: num(progress.creators_accepted),
    sample_orders: num(progress.sample_orders),
    sales: num(progress.sales),
    plan: progress.plan,
    // Only the app's own date: with none, the message names no date.
    access_until: progress.access_until || null,
  };
}

/** The facts as the writer reads them. Pure. */
export function stepFactLines(facts) {
  const lines = [
    `Brand: ${facts.brand} (@${facts.handle} on Instagram)`,
    `Signed up to Linkable: ${facts.days_since_signup} day${facts.days_since_signup === 1 ? "" : "s"} ago`,
    // Only Shopify is read, so "no" would be wrong for other stores: said only when yes.
    ...(facts.store_connected ? ["Shopify store connected: yes"] : []),
    `Campaigns created: ${facts.campaigns_created}`,
    `Campaigns live now: ${facts.campaigns_live}`,
    `Creators who applied: ${facts.creators_applied}`,
    `Creators accepted: ${facts.creators_accepted}`,
    `Sample orders: ${facts.sample_orders}`,
    `Sales through creator links: ${facts.sales}`,
    facts.access_until
      ? `Complimentary access ends on: ${longDate(facts.access_until, facts.language)}`
      : "Complimentary access end date: not known",
    "",
    `Write in: ${LANGUAGES[facts.language] || LANGUAGES.en}`,
  ];
  return lines.join("\n");
}

const numbersIn = (text) => (String(text || "").match(/\d[\d.,]*/g) || []).map((n) => n.replace(/[.,]+$/, "")).filter(Boolean);
const trimLink = (url) => url.replace(/[).,;!?]+$/, "");

/**
 * What the model returned for a step, checked before anybody pastes it.
 * `facts` is what it was written from (stepFacts). Pure.
 */
export function finishStepDraft(raw, step, facts) {
  let message = sanitizeStyle(String(raw || "").replace(/[ \t]+\n/g, "\n"));
  message = message.replace(/\n{3,}/g, "\n\n").trim();
  const [sender] = signature().split("\n");
  message = message.replace(new RegExp(`\\n+${sender}\\b[\\s\\S]*$`), "").trim();

  const problems = [];
  if (!message) problems.push("empty message");
  // Exactly the link this step may carry, at most once, and no other.
  const allowed = STEP_LINK[step] || null;
  const links = (message.match(URL_RE) || []).map(trimLink);
  const wrong = links.filter((l) => l !== allowed && l !== `${allowed}/`);
  if (wrong.length) problems.push(`wrote a link it may not: ${wrong.join(", ")}`);
  if (links.length > 1) problems.push("wrote more than one link");
  if (LINK_REQUIRED[step] && !links.includes(allowed)) problems.push("left out the booking link");

  const body = links.reduce((text, l) => text.split(l).join(""), message);
  if (body.length > STEP_MAX_CHARS) problems.push(`too long (${body.length} characters)`);
  if (/[$£€]\s?\d|\d\s?(usd|gbp|eur|dollars|pounds|euros?)\b/i.test(body)) problems.push("quoted a price");
  if (/\bfree[- ]trial\b|\bprova gratuita\b/i.test(body)) problems.push("called it a free trial");
  // One call per brand, ever, and only the check-in offers it.
  if (step !== "checkin" && /\b(call|calendly|chiamata|videochiamata|telefonata)\b/i.test(body)) problems.push("offered a call, which only the check-in may");
  const handles = [...body.matchAll(/@([A-Za-z0-9._]+)/g)].map((m) => m[1].replace(/\.$/, "").toLowerCase())
    .filter((h) => h !== String(facts?.handle || "").toLowerCase());
  if (handles.length) problems.push(`mentions handles it was not given: ${handles.join(", ")}`);

  // Every number must be one the facts state (a number in the brand's own
  // name is theirs), plus the call's 20 minutes in the check-in.
  const known = new Set([
    ...numbersIn(stepFactLines(facts || {})), ...numbersIn(facts?.brand),
    ...(step === "checkin" ? [String(CALL_MINUTES)] : []),
  ]);
  const invented = numbersIn(body.replace(/@[A-Za-z0-9._]+/g, "")).filter((n) => !known.has(n));
  if (invented.length) problems.push(`wrote a number that is not in the facts: ${invented.join(", ")}`);

  return { message, problems, styleIssues: findStyleIssues(message) };
}

/** One step's message. → { message, language, costUsd, facts, styleIssues } */
export async function draftStep(lead, progress, step, { ask = claudeMessage, now = new Date(), language } = {}) {
  if (!STEP_INSTRUCTIONS[step]) throw fail(400, "That step doesn’t exist.");
  const facts = stepFacts(lead, progress, step, { now, language });
  let last;
  let cost = 0;
  // Two attempts, as for a first DM: the second only when the first broke a
  // rule checked in code.
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await ask({
      model: DM_MODEL,
      system: cachedSystem(STEP_SYSTEM),
      maxTokens: 600,
      temperature: null, // rejected by claude-sonnet-5
      tools: [DRAFT_TOOL],
      toolChoice: { type: "tool", name: "draft_dm" },
      messages: [{ role: "user", content: `Facts:\n\n${stepFactLines(facts)}\n\nWhat to write:\n\n${STEP_INSTRUCTIONS[step]}\n\nWrite the DM.` }],
    });
    cost += costOf(res.usage);
    const call = (res.toolCalls || []).find((t) => t.name === "draft_dm");
    last = finishStepDraft(call?.input?.message, step, facts);
    if (!last.problems.length) break;
  }
  if (last.problems.length) {
    const e = new Error(`The draft broke a rule and was not kept: ${last.problems.join("; ")}.`);
    e.status = 502;
    e.costUsd = usd(cost);
    throw e;
  }
  return { message: `${last.message}\n\n${signature()}`, language: facts.language, costUsd: usd(cost), facts, styleIssues: last.styleIssues };
}

// ----------------------------------------------------------------- spending --

export async function spentToday(now = new Date(), { deps = {} } = {}) {
  const have = await using(deps).db.value(SPEND_KEY);
  return have?.day === ymd(now) ? Number(have.usd) || 0 : 0;
}

/** What Claude cost, added to the day's total. Never fails the caller. */
export async function addSpend(amount, now = new Date(), { deps = {} } = {}) {
  if (!(amount > 0)) return;
  try {
    const d = using(deps);
    await d.db.saveValue(SPEND_KEY, { day: ymd(now), usd: usd((await spentToday(now, { deps })) + amount) });
  } catch (err) {
    console.error("[instagram-dm-after] recording the spend failed:", err.message);
  }
}

const ceilingOf = (settings) => (Number(settings?.dm_after_ai_usd_per_day) > 0
  ? Number(settings.dm_after_ai_usd_per_day) : SETTING_DEFAULTS.dm_after_ai_usd_per_day);

const BUDGET_USED = "Today’s AI budget for these messages is used up. It opens again tomorrow; the message can still be written by hand.";

// ---------------------------------------------------------- signed-up brands --

async function progressFor(d, leads, now) {
  // The account a link was used on lives in the app the link was made on.
  const byTarget = new Map();
  for (const lead of leads) {
    if (!lead.converted_user_id) continue;
    const target = lead.converted_match === INVITE_MATCH ? targetOf(lead) : "prod";
    if (!byTarget.has(target)) byTarget.set(target, []);
    byTarget.get(target).push(lead);
  }
  const out = new Map();
  for (const [target, group] of byTarget) {
    const rows = await d.progress(group.map((l) => l.converted_user_id), target);
    const byUser = new Map((rows || []).map((r) => [String(r.user_id), r]));
    for (const lead of group) {
      const row = byUser.get(String(lead.converted_user_id));
      if (row) out.set(lead.handle, progressOf(row, lead, now));
    }
  }
  return out;
}

const stepView = (row) => (row ? {
  step: row.step, label: STEP_LABELS[row.step], text: row.text || "", language: row.language || null,
  drafted_at: row.drafted_at || null, sent_at: row.sent_at || null, sent_by: row.sent_by || null,
  skipped_at: row.skipped_at || null,
} : null);

/** One signed-up brand as the page shows it. Pure. */
export function signedUpRow(lead, progress, steps, { now = new Date(), afterOn = true, live = true } = {}) {
  const mine = (steps || []).filter((s) => String(s.lead_id) === String(lead.id));
  const decision = nextStep(lead, progress, mine, now);
  const drafted = decision.step ? mine.find((s) => s.step === decision.step) : null;
  return {
    ...shapeDm(lead),
    day: dayNumber(lead, now),
    access_until: progress ? iso(accessEnd(lead, progress)) : null,
    access_until_known: Boolean(progress?.access_until),
    progress: progress || null,
    // Whether the numbers were read now or are the last ones kept.
    progress_live: live,
    plan_label: progress ? PLAN_LABELS[progress.plan] : null,
    outcome: decision.outcome ? decision.text : null,
    nothing_due: decision.none || (!afterOn && decision.step ? "After sign-up steps are switched off." : null),
    next: afterOn && decision.step ? { ...decision, ...(stepView(drafted) || { text: "", language: null, drafted_at: null }), label: decision.label } : null,
    steps_done: mine.filter((s) => s.sent_at || s.skipped_at).map(stepView)
      .sort((a, b) => String(a.sent_at || a.skipped_at).localeCompare(String(b.sent_at || b.skipped_at))),
    call: {
      offered_at: lead.dm_call_offered_at || null, booked_at: lead.dm_call_booked_at || null,
      declined_at: lead.dm_call_declined_at || null, marked_by: lead.dm_call_marked_by || null,
    },
  };
}

/**
 * A page of the "Signed up" tab, from the leads the list query already read:
 * each brand with its progress (read now from the app; the last numbers kept
 * when the app cannot be read), and its one next step.
 */
export async function signedUpRows(leads, { settings = null, deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  const s = settings || await d.settings();
  let live = true;
  let note = null;
  let progress = new Map();
  try {
    progress = await progressFor(d, leads, now);
  } catch (err) {
    live = false;
    note = "The app’s numbers could not be read just now. These are the last ones kept.";
    console.error("[instagram-dm-after] progress read failed:", err.message);
  }
  const steps = await d.db.steps(leads.map((l) => l.id).filter((id) => id != null)).catch(() => []);
  return {
    leads: leads.map((lead) => signedUpRow(lead, progress.get(lead.handle) || (live ? null : lead.dm_progress || null), steps,
      { now, afterOn: s.dm_after_signup === true, live: live && progress.has(lead.handle) })),
    note,
  };
}

async function leadWithProgress(d, handle, now) {
  const lead = await d.db.lead(handle);
  if (!lead) throw fail(404, "That brand isn’t on the list.");
  if (!lead.converted_at) throw fail(409, "This brand has not signed up yet.");
  if (!lead.converted_user_id) throw fail(409, "We know they signed up, but not yet on which account. It is looked up on the next round.");
  let progress;
  try {
    progress = (await progressFor(d, [lead], now)).get(lead.handle) || null;
  } catch (err) {
    console.error("[instagram-dm-after] progress read failed:", err.message);
    throw fail(503, "The app’s numbers could not be read just now, so the message was not written. Try again in a moment.");
  }
  if (!progress) throw fail(409, "Their account could not be found in the app.");
  return { lead, progress, steps: await d.db.steps([lead.id]) };
}

const AFTER_OFF = "Turn on “After sign-up steps” first.";

/** "Write it": the due step's message, now. */
export async function writeStep(handle, step, _admin = null, { deps = {}, now = new Date(), language } = {}) {
  const d = using(deps);
  const settings = await d.settings();
  if (settings.dm_after_signup !== true) throw fail(409, AFTER_OFF);
  const { lead, progress, steps } = await leadWithProgress(d, handle, now);
  const due = nextStep(lead, progress, steps, now);
  if (due.step !== step) throw fail(409, due.outcome ? due.text : (due.none || "That step is not due for this brand now."));
  if ((await spentToday(now, { deps })) >= ceilingOf(settings)) throw fail(429, BUDGET_USED);
  const had = steps.find((s) => s.step === step);
  let out;
  try {
    out = await draftStep(lead, progress, step, { ask: d.ask, now, language });
  } catch (err) {
    await addSpend(err.costUsd || 0, now, { deps });
    if (/ANTHROPIC_API_KEY/.test(err?.message || "")) throw fail(503, "Writing is not set up on this server (ANTHROPIC_API_KEY is missing).");
    throw err.status ? err : fail(502, "The message could not be written just now. Try again in a moment.");
  }
  await addSpend(out.costUsd, now, { deps });
  await d.db.saveStep(lead.id, step, {
    due_at: due.due_at, text: out.message, language: out.language, drafted_at: iso(now), facts: out.facts,
    ai_cost_usd: usd(num(had?.ai_cost_usd) + out.costUsd),
  });
  return signedUpRow(lead, progress, await d.db.steps([lead.id]), { now });
}

async function stepChange(handle, step, { deps, now }, change) {
  if (!STEP_NAMES.includes(step)) throw fail(400, "That step doesn’t exist.");
  const d = using(deps);
  const { lead, progress, steps } = await leadWithProgress(d, handle, now);
  const row = steps.find((s) => s.step === step);
  if (row?.sent_at) throw fail(409, "That message has already been marked sent.");
  if (row?.skipped_at) throw fail(409, "That step was skipped.");
  const due = nextStep(lead, progress, steps, now);
  const patch = await change({ d, lead, row, due });
  await d.db.saveStep(lead.id, step, { due_at: row?.due_at || (due.step === step ? due.due_at : iso(now)), ...patch });
  const fresh = await d.db.lead(handle);
  return signedUpRow(fresh, progress, await d.db.steps([lead.id]), { now });
}

/** The person's own wording, kept. */
export function editStep(handle, step, text, _admin = null, { deps = {}, now = new Date() } = {}) {
  const clean = String(text ?? "").trim();
  if (clean.length > 1000) return Promise.reject(fail(400, "Instagram stops at 1,000 characters."));
  return stepChange(handle, step, { deps, now }, async () => ({ text: clean || null }));
}

/**
 * "Mark sent, next": a person sent it. Recorded whatever else is true, since
 * it happened. The check-in is the offer of the call, so it also records that
 * the call was offered: nothing offers it again.
 */
export function stepSent(handle, step, admin = null, { deps = {}, now = new Date() } = {}) {
  return stepChange(handle, step, { deps, now }, async ({ d, lead }) => {
    if (step === "checkin" && !lead.dm_call_offered_at) await d.db.saveLead(handle, { dm_call_offered_at: iso(now) });
    return { sent_at: iso(now), sent_by: who(admin) };
  });
}

/** "Skip this step": it is never offered again. */
export function skipStep(handle, step, admin = null, { deps = {}, now = new Date() } = {}) {
  return stepChange(handle, step, { deps, now }, async () => ({ skipped_at: iso(now), sent_by: who(admin) }));
}

/**
 * "Call booked" and "No call". Nothing reads Calendly, so a person marks it;
 * one call per brand, so a booked call cannot be booked again.
 */
export async function markCall(handle, mark, admin = null, { deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  const lead = await d.db.lead(handle);
  if (!lead) throw fail(404, "That brand isn’t on the list.");
  if (!["booked", "none"].includes(mark)) throw fail(400, "Choose “Call booked” or “No call”.");
  if (!lead.dm_call_offered_at) throw fail(409, "The call has not been offered to this brand yet. It is offered in the day 15 check-in.");
  if (lead.dm_call_booked_at) throw fail(409, "A call is already marked as booked for this brand. One call per brand.");
  const patch = mark === "booked"
    ? { dm_call_booked_at: iso(now), dm_call_declined_at: null, dm_call_marked_by: who(admin) }
    : { dm_call_declined_at: iso(now), dm_call_marked_by: who(admin) };
  return shapeDm(await d.db.saveLead(handle, patch));
}

/** "They said no" and its undo: no link and no step for this brand. */
export async function markDeclined(handle, on, _admin = null, { deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  const lead = await d.db.lead(handle);
  if (!lead) throw fail(404, "That brand isn’t on the list.");
  if (!["sent", "replied"].includes(lead.dm_state)) throw fail(409, "This is for a brand that has been written to.");
  return shapeDm(await d.db.saveLead(handle, { dm_declined_at: on ? (lead.dm_declined_at || iso(now)) : null }));
}

// -------------------------------------------------------------------- the run --

/**
 * Looks at every recent sign-up: keeps what the app says they did, works out
 * the step that is due, and writes a few of the missing messages, inside the
 * time a function has and the day's AI number.
 */
export async function prepareSteps({ now = new Date(), deps = {}, dryRun = false, budgetMs = DRAFT_BY_MS, settings = null } = {}) {
  const d = using(deps);
  const s = settings || await d.settings();
  const started = Date.now();
  const out = { checked: 0, due: [], drafted: [], failed: [], outcomes: { paying: 0, ended: 0 }, spentToday: 0, note: null };
  const leads = await d.db.signedUpSince(iso(new Date(now).getTime() - LOOK_BACK_DAYS * DAY));
  out.checked = leads.length;
  if (!leads.length) return out;

  let progress;
  try {
    progress = await progressFor(d, leads, now);
  } catch (err) {
    console.error("[instagram-dm-after] progress read failed:", err.message);
    out.note = "The app’s numbers could not be read, so no step was worked out this time.";
    return out;
  }
  const steps = await d.db.steps(leads.map((l) => l.id));
  const ceiling = ceilingOf(s);
  let spent = await spentToday(now, { deps });
  let written = 0;

  for (const lead of leads) {
    const p = progress.get(lead.handle);
    if (!p) continue;
    if (!dryRun) await d.db.saveLead(lead.handle, { dm_progress: p, dm_progress_at: iso(now) });
    const mine = steps.filter((x) => String(x.lead_id) === String(lead.id));
    const due = nextStep(lead, p, mine, now);
    if (due.outcome) { out.outcomes[due.outcome] += 1; continue; }
    if (!due.step) continue;
    const row = mine.find((x) => x.step === due.step);
    out.due.push({ handle: lead.handle, step: due.step, drafted: Boolean(row?.text) });
    if (row?.text || dryRun) continue;
    if (written >= STEP_DRAFTS_PER_RUN || Date.now() - started > budgetMs) continue;
    if (spent >= ceiling) { out.note = BUDGET_USED; continue; }
    try {
      const draft = await draftStep(lead, p, due.step, { ask: d.ask, now });
      spent = usd(spent + draft.costUsd);
      await addSpend(draft.costUsd, now, { deps });
      await d.db.saveStep(lead.id, due.step, {
        due_at: due.due_at, text: draft.message, language: draft.language, drafted_at: iso(now), facts: draft.facts,
        ai_cost_usd: usd(num(row?.ai_cost_usd) + draft.costUsd),
      });
      written += 1;
      out.drafted.push({ handle: lead.handle, step: due.step });
    } catch (err) {
      if (err.costUsd) { spent = usd(spent + err.costUsd); await addSpend(err.costUsd, now, { deps }); }
      written += 1;
      out.failed.push({ handle: lead.handle, step: due.step, error: err.message });
    }
  }
  out.spentToday = spent;
  return out;
}

/**
 * Keeps what the app says every signed-up brand has done (dm_progress), so
 * the results can count first campaigns and paying brands without asking the
 * app for each row. Reads only. → { checked, kept }
 */
export async function refreshProgress({ now = new Date(), deps = {} } = {}) {
  const d = using(deps);
  const leads = await d.db.signedUpSince("1970-01-01T00:00:00.000Z", 1000);
  const progress = await progressFor(d, leads, now);
  let kept = 0;
  for (const lead of leads) {
    const p = progress.get(lead.handle);
    if (!p) continue;
    await d.db.saveLead(lead.handle, { dm_progress: p, dm_progress_at: iso(now) });
    kept += 1;
  }
  return { checked: leads.length, kept };
}

export const BOTH_OFF = "Private invitation links and the after sign-up steps are both switched off, so nothing was done.";

/**
 * The timer's run (GET /api/cron/instagram-dm-after). With both settings off
 * it does nothing and says so. With `dryRun` it lists what it would do and
 * writes nothing, asks Claude nothing and changes nothing in the app.
 */
export async function runAfter({ now = new Date(), deps = {}, dryRun = false } = {}) {
  const d = using(deps);
  const settings = await d.settings();
  const invitesOn = settings.dm_private_invites === true;
  const afterOn = settings.dm_after_signup === true;
  if (!invitesOn && !afterOn) return { off: true, note: BOTH_OFF };
  const started = Date.now();
  const out = { dryRun, invites: { off: true }, conversions: null, steps: { off: true } };
  if (invitesOn) {
    out.invites = await refreshInvites({ now, deps, dryRun }).catch((err) => {
      console.error("[instagram-dm-after] links:", err.message);
      return { note: "The links could not be checked this time." };
    });
  }
  if (afterOn) {
    // Sign-ups matched by store or email. A dry run reads nothing new.
    out.conversions = dryRun ? { skipped: true } : await d.conversions().catch((err) => {
      console.error("[instagram-dm-after] conversions:", err.message);
      return { note: "Sign-ups could not be matched this time." };
    });
    out.steps = await prepareSteps({
      now, deps, dryRun, settings, budgetMs: Math.max(0, Math.min(DRAFT_BY_MS, RUN_MS - (Date.now() - started))),
    });
  }
  return out;
}

// ------------------------------------------------------------------- results --

const weekOf = (at) => {
  const d = new Date(at);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/** A share in percent, one decimal; null when there is nothing to divide by. Pure. */
export const share = (n, of) => (of > 0 ? Math.round((n / of) * 1000) / 10 : null);

/** The board's funnel for a set of brands that were sent a first DM. Pure. */
export function pillarFunnel(rows) {
  const n = (test) => rows.filter(test).length;
  const out = {
    sent: rows.length,
    replies: n((r) => r.dm_state === "replied" || r.dm_replied_at),
    linksMade: n((r) => r.dm_invite_created_at),
    linksOpened: n((r) => r.dm_invite_opened_at || num(r.dm_invite_open_count) > 0 || r.dm_invite_claimed_at),
    signedUp: n((r) => r.converted_at),
    signedUpByLink: n((r) => r.converted_at && r.converted_match === INVITE_MATCH),
    signedUpOtherWay: n((r) => r.converted_at && r.converted_match !== INVITE_MATCH),
    firstCampaignLive: n((r) => r.converted_at && r.dm_progress?.first_campaign_at),
    callsOffered: n((r) => r.dm_call_offered_at),
    callsBooked: n((r) => r.dm_call_booked_at),
    paying: n((r) => r.converted_at && r.dm_progress?.plan === "paying"),
  };
  return {
    ...out,
    replyRate: share(out.replies, out.sent),
    linkOpenRate: share(out.linksOpened, out.linksMade),
    linkSignUpRate: share(out.signedUpByLink, out.linksMade),
    signUpRate: share(out.signedUp, out.sent),
    campaignRate: share(out.firstCampaignLive, out.signedUp),
    callBookedRate: share(out.callsBooked, out.callsOffered),
    payingRate: share(out.paying, out.signedUp),
  };
}

/** In total, and by the week the first DM went (Monday, UTC), newest first. Pure. */
export function pillarResults(rows) {
  const sent = (rows || []).filter((r) => r.dm_sent_at);
  const weeks = new Map();
  for (const r of sent) {
    const key = weekOf(r.dm_sent_at);
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key).push(r);
  }
  return {
    total: pillarFunnel(sent),
    byWeek: [...weeks.entries()].sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, list]) => ({ key, label: `Week of ${key}`, ...pillarFunnel(list) })),
  };
}
