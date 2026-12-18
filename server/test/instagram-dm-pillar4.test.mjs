// "Direct brand acquisition via DMs" (Pillar 4 of the founder's board, Dec
// 2026): the targets, the offer in the first DM, the private link, the steps
// after a brand signs up, the results and the run. Pure functions, and lists
// held in memory in place of the database, the app and Claude. No network:
//   cd server && npm test
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SETTING_DEFAULTS, settingProblem, dmTargets, targetsFromCounts, draftsNeeded, sentProblem, draftForToday, draftAllMissing,
  draftIsStale,
} from "../lib/instagram-dm-queue.js";
import {
  DM_MODEL, MAX_DM_CHARS, systemPrompt, followupInstruction, finishDraft, maxDmChars, draftInstagramDm, signature,
} from "../lib/instagram-dm-writer.js";
import {
  BRAND_INVITE, NOT_LIVE_YET, encodeCreate, encodeLookup, decodeInvite, inviteError, createBrandInvite, getBrandInvite,
  revokeBrandInvite,
} from "../lib/brandInvites.js";
import { GrpcError, GRPC } from "../lib/mainAppGrpc.js";
import { planConversions } from "../lib/dm-conversions.js";
import { messageUpdate } from "../routes/instagram-webhook.js";
import {
  APP_LINK, CALL_LINK, STEP_LINK, STEP_INSTRUCTIONS, STEP_MAX_CHARS, STEP_DRAFTS_PER_RUN, LINK_ENDING_DAYS, BOTH_OFF,
  GUIDANCE_1_DAY, GUIDANCE_2_DAY, CHECKIN_FROM_DAY, CHECKIN_TO_DAY, CONVERSION_FROM_DAY,
  inviteRef, makeInvite, markInviteSent, cancelInvite, inviteStatusPatch, refreshInvites, linkEnding, progressOf, dayNumber,
  askedToStop, nextStep, stepFacts, stepFactLines, finishStepDraft, draftStep, spentToday, writeStep, editStep, stepSent,
  skipStep, markCall, markDeclined, signedUpRows, prepareSteps, refreshProgress, runAfter, share, pillarResults,
} from "../lib/instagram-dm-after.js";
import {
  PILLAR_COLUMNS, callLine, canMarkCall, dayLine, firstDmsOpen, inviteLine, inviteMessage, linkWorks, pillarCell, progressLine,
  draftIsStale as pageStale,
} from "../../src/components/gtm/dmPillarText.js";

// The writer as it was on origin/main before the offer setting existed (18
// Dec 2026): its rules, its follow-up instruction, and what finishDraft
// answered for a set of drafts. With the setting off, nothing may differ.
const BASELINE = {
  SYSTEM: "You write the first Instagram DM from Linkable to an ecommerce brand\nthat has never heard of us. It is sent by Federico, Linkable's founder, from his\nown account, and it must read like the ones he writes by hand.\n\nHis template, which is the house style:\n\n---\nHey DDG!\n\nJust came across your post looking for new brand ambassadors.\nWe have 10,000+ creators on Linkable who can apply to collaborate with DDG, create content around your products and introduce the brand to their audiences.\n\nBrands typically start receiving creator applications within 24 hours.\n\nWould you be open to giving it a try?\n---\n\nThe shape, every time:\n1. \"Hey {brand}!\" with the brand's name as the brand itself writes it (keep\n   their casing, drop taglines after | or -), alone on the first line, then a\n   blank line. When there is no post to mention, add \"Quick question.\" after\n   the greeting.\n2. When the facts include a post where they asked for creators, ambassadors or\n   UGC: \"Just came across your post looking for ...\" naming what the post\n   actually asked for, in a few words (new brand ambassadors, UGC creators,\n   influencers...). Never claim a post the facts do not give.\n2a. No \"your post\" line when the facts give no post. Instead: when they have\n   recently gifted products to creators, \"Saw you've been gifting to creators\n   lately.\"; when they run a creator or ambassador programme on their site,\n   \"Just came across your ambassador programme.\" naming it as their page does\n   (ambassador programme, creator programme, affiliate programme); when their\n   own posts feature creators, \"Saw you've been sharing creator content\n   lately.\" Never name the creator who posted about them.\n2b. When the facts say creators already on Linkable have posted about them:\n   one line of its own, straight after the post line (or after the greeting\n   when there is no post): \"{N} creators on Linkable already post about\n   {brand}, including @a and @b.\" with N and the handles exactly as the facts\n   give them (\"1 creator ... posts\", and no \"including\" when no handle is\n   given). This is the strongest line in the message; never inflate it.\n3. The creator line, word for word apart from the brand name: \"We have\n   10,000+ creators on Linkable who can apply to collaborate with\n   {brand}, create content around your products and introduce the brand to\n   their audiences.\" Always 10,000+, never another number, and no\n   niche words: the same line for every category. Never say \"commission\" or\n   \"affiliate\".\n4. A blank line, then \"Brands typically start receiving creator applications\n   within 24 hours.\"\n5. A blank line, then \"Would you be open to giving it a try?\"\n\nRules:\n- Body under 380 characters. Do NOT sign it: the signature is\n  added after you.\n- No other claims about Linkable: no prices, no free trial, no \"free to get\n  started\", no features, no numbers except 10,000+.\n- You cannot see their posts, photos or videos. Never compliment their content.\n- Never write a URL, an email address or a phone number, and never mention a\n  handle.\n- No markdown, no hashtags, no em dashes. The only exclamation mark is the one\n  after the greeting.\n- Write in the language you are told to use. In Italian keep the same shape in\n  natural Italian (\"Ciao {brand}!\", \"voi\" for the brand, \"10.000+\"), not a\n  word-for-word translation.\n\nCall draft_dm with the finished body.",
  FOLLOWUP: "This is a FOLLOW-UP to the first message below, which got no answer. Write at most three short lines, with no greeting paragraph: open with \"Hey {brand}\", then bring the first message back in one line from a different angle (for example that setting up a campaign takes a few minutes, or that they only choose the creators they like), then an easy yes/no question. Make no claim that is not in the first message or the facts. Do not apologise for following up and do not say \"just checking in\".",
  lead: {"handle": "wildmoor", "brand_name": "wildmoor skincare", "country": "GB", "domain": "wildmoor.co.uk", "intent_signal": "open_call", "intent_caption": "We're looking for 5 UGC creators for our autumn launch!", "top_creators": "@annaglow, @skinbyjo", "linkable_creator_count": 3},
  cases: [
 {
  "input": "Hey Wildmoor!\n\nJust came across your post looking for UGC creators.\nWe have 10,000+ creators on Linkable who can apply to collaborate with Wildmoor, create content around your products and introduce the brand to their audiences.\n\nBrands typically start receiving creator applications within 24 hours.\n\nWould you be open to giving it a try?",
  "message": "Hey Wildmoor!\n\nJust came across your post looking for UGC creators.\nWe have 10,000+ creators on Linkable who can apply to collaborate with Wildmoor, create content around your products and introduce the brand to their audiences.\n\nBrands typically start receiving creator applications within 24 hours.\n\nWould you be open to giving it a try?",
  "problems": []
 },
 {
  "input": "Hey Wildmoor!\n\nYou would get 30 days of complimentary access to Linkable and help setting up your first campaign.\n\nWould you be open to giving it a try?",
  "message": "Hey Wildmoor!\n\nYou would get 30 days of complimentary access to Linkable and help setting up your first campaign.\n\nWould you be open to giving it a try?",
  "problems": [
   "quoted a number other than 10,000+: 30"
  ]
 },
 {
  "input": "Hey Wildmoor! You get 14 days to try it.",
  "message": "Hey Wildmoor! You get 14 days to try it.",
  "problems": [
   "quoted a number other than 10,000+: 14"
  ]
 },
 {
  "input": "Hey Wildmoor! More at https://app.linkable.link",
  "message": "Hey Wildmoor! More at https://app.linkable.link",
  "problems": [
   "wrote a link: https://app.linkable.link"
  ]
 },
 {
  "input": "Have a look at linkable.link when you can.",
  "message": "Have a look at linkable.link when you can.",
  "problems": [
   "wrote a link: linkable.link"
  ]
 },
 {
  "input": "Hey Wildmoor! Start a free trial today.",
  "message": "Hey Wildmoor! Start a free trial today.",
  "problems": []
 },
 {
  "input": "We have 600+ beauty creators on Linkable.",
  "message": "We have 600+ beauty creators on Linkable.",
  "problems": [
   "quoted a number other than 10,000+: 600+"
  ]
 },
 {
  "input": "3 creators on Linkable already post about Wildmoor, including @annaglow and @skinbyjo.",
  "message": "3 creators on Linkable already post about Wildmoor, including @annaglow and @skinbyjo.",
  "problems": []
 },
 {
  "input": "@madeupcreator loves your serum.",
  "message": "@madeupcreator loves your serum.",
  "problems": [
   "mentions handles it was not given: madeupcreator"
  ]
 },
 {
  "input": "We pay creators on a commission basis.",
  "message": "We pay creators on a commission basis.",
  "problems": [
   "pitched it as affiliate: commission"
  ]
 },
 {
  "input": "Ciao Wildmoor! Abbiamo 10.000+ creator su Linkable. 30 giorni di accesso gratuito.",
  "message": "Ciao Wildmoor! Abbiamo 10.000+ creator su Linkable. 30 giorni di accesso gratuito.",
  "problems": [
   "quoted a number other than 10,000+: 30"
  ]
 },
 {
  "input": "Hey Wildmoor!\n\n\n\nLine two.   \nFederico\nFounder @ Linkable",
  "message": "Hey Wildmoor!\n\nLine two.",
  "problems": []
 },
 {
  "input": "",
  "message": "",
  "problems": [
   "empty message"
  ]
 },
 {
  "input": "word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word ",
  "message": "word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word",
  "problems": [
   "too long (999 characters)"
  ]
 }
],
};

// ---- helpers ----

const DAY = 86400000;
const at = (s) => new Date(s);
const NOW = at("2027-01-13T10:00:00Z"); // a Wednesday
const daysAgo = (n, from = NOW) => new Date(from.getTime() - n * DAY).toISOString();

const LEAD = (extra = {}) => ({
  id: 41, handle: "glowlab", brand_name: "glow lab", ig_full_name: "Glow Lab", country: "GB", contact_email: "anna@glowlab.co.uk",
  domain: "glowlab.co.uk", dm_state: "replied", dm_sent_at: daysAgo(20), dm_language: "en", ...extra,
});

const SETTINGS = (extra = {}) => ({ ...SETTING_DEFAULTS, ...extra });

/** A list held in memory, in place of the database. */
function fakeDb(leads = [], steps = []) {
  const db = {
    leads: leads.map((l) => structuredClone(l)), stepRows: steps.map((s) => structuredClone(s)), values: {}, writes: [],
    async lead(handle) { const l = db.leads.find((x) => x.handle === handle); return l ? structuredClone(l) : null; },
    async saveLead(handle, patch) {
      const l = db.leads.find((x) => x.handle === handle);
      if (!l) return null;
      Object.assign(l, patch); db.writes.push(`lead ${handle}`);
      return structuredClone(l);
    },
    async openInvites(limit) { return db.leads.filter((l) => ["live", "opened"].includes(l.dm_invite_status)).slice(0, limit).map((l) => structuredClone(l)); },
    async signedUpSince(since) { return db.leads.filter((l) => l.converted_at && l.converted_at >= since).map((l) => structuredClone(l)); },
    async steps(ids) { return db.stepRows.filter((s) => ids.map(String).includes(String(s.lead_id))).map((s) => structuredClone(s)); },
    async saveStep(leadId, step, patch) {
      let row = db.stepRows.find((s) => String(s.lead_id) === String(leadId) && s.step === step);
      if (!row) { row = { lead_id: leadId, step, ai_cost_usd: 0 }; db.stepRows.push(row); }
      Object.assign(row, patch); db.writes.push(`step ${step}`);
      return structuredClone(row);
    },
    async value(key) { return db.values[key] ?? null; },
    async saveValue(key, value) { db.values[key] = value; db.writes.push(`value ${key}`); },
  };
  return db;
}

/** The app's row for a brand, as loadBrandProgress returns it. */
const APP_ROW = (extra = {}) => ({
  user_id: "u-1", email: "anna@glowlab.co.uk", store_name: "Glow Lab", signed_up_at: daysAgo(3), account_id: "",
  trial_activation_date: daysAgo(3), trial_expiration_date: new Date(NOW.getTime() + 27 * DAY).toISOString(), trial_plan_name: "starter",
  trial_not_counted: false, sub_status: null, sub_test: false, sub_provider: null, sub_stripe_status: null, paid_since: null,
  store_connected: true, campaigns_created: 0, active_campaigns: 0, first_campaign_at: null,
  creators_applied: 0, creators_accepted: 0, sample_orders: 0, sales: 0, ...extra,
});

/** A brand that signed up `day` days ago with its link, and what the app says of it. */
function signedUp(day, appExtra = {}, leadExtra = {}) {
  const converted = daysAgo(day);
  const lead = LEAD({ converted_at: converted, converted_match: "invite", converted_user_id: "u-1", dm_invite_user_id: "u-1", ...leadExtra });
  const row = APP_ROW({
    signed_up_at: converted, trial_activation_date: converted,
    trial_expiration_date: new Date(new Date(converted).getTime() + 30 * DAY).toISOString(), ...appExtra,
  });
  return { lead, row, progress: progressOf(row, lead, NOW) };
}

const toolAnswer = (message, usage = { input_tokens: 1000, output_tokens: 100 }) => ({ toolCalls: [{ name: "draft_dm", input: { message } }], usage });

/** Everything the feature reaches outside for, replaced. */
function world({ leads = [], steps = [], settings = {}, rows = [], answers = [], invites = {} } = {}) {
  const db = fakeDb(leads, steps);
  const asked = [];
  const calls = [];
  const deps = {
    db,
    settings: async () => SETTINGS(settings),
    ask: async (req) => { asked.push(req); const next = answers.length > 1 ? answers.shift() : answers[0]; return toolAnswer(next ?? "Hey Glow Lab, how is the set-up going?"); },
    invites: {
      create: async (req, target) => { calls.push(["create", req, target]); return (invites.create || (() => ({ status: "ok", url: `https://app.linkable.link/invite/brand/tok${calls.length}`, expires_at: new Date(NOW.getTime() + 30 * DAY).toISOString(), created_at: NOW.toISOString() })))(req, target); },
      get: async (req, target) => { calls.push(["get", req, target]); return (invites.get || (() => ({ status: "live" })))(req, target); },
      revoke: async (req, target) => { calls.push(["revoke", req, target]); return (invites.revoke || (() => ({ status: "revoked" })))(req, target); },
    },
    progress: async (ids, target) => { calls.push(["progress", ids, target]); return rows.filter((r) => ids.includes(r.user_id)); },
    conversions: async () => { calls.push(["conversions"]); return { checked: 0, converted: [] }; },
  };
  return { db, deps, asked, calls };
}

const soft = (status, message) => Object.assign(new Error(message), { status, soft: true });
const rejects = (promise, status, pattern) => assert.rejects(promise, (e) => {
  assert.equal(e.status, status, e.message);
  if (pattern) assert.match(e.message, pattern);
  return true;
});

// ---- A. targets ----

test("first DMs are counted by UTC day, Monday-to-Sunday week and calendar month", () => {
  const now = at("2027-02-01T00:00:01Z"); // a Monday, and the first of the month
  const t = dmTargets([
    "2027-02-01T00:00:00Z", // today, this week, this month
    "2027-01-31T23:59:59Z", // yesterday: Sunday of last week, last month
    "2027-01-25T00:00:00Z", // last week's Monday
    null,
  ], SETTINGS(), now);
  assert.deepEqual([t.today, t.week, t.month], [1, 1, 1]);

  const midweek = dmTargets([
    "2027-01-13T00:00:00Z", "2027-01-12T23:59:59Z", "2027-01-11T00:00:00Z", "2027-01-10T23:59:59Z", "2027-01-01T00:00:00Z", "2026-12-31T23:59:59Z",
  ], SETTINGS(), NOW);
  assert.deepEqual([midweek.today, midweek.week, midweek.month], [1, 3, 5]);
  assert.equal(midweek.line, "Today 1 of 50 · This week 3 of 250 · This month 5 of 1,000");
  assert.equal(midweek.remaining, 49);
  assert.equal(midweek.done, null);
  assert.equal(midweek.message, null);
});

test("a week that runs over the end of a month counts in both", () => {
  // Wed 3 Feb 2027: the week began Mon 1 Feb; one earlier week began in January.
  const t = dmTargets(["2027-01-31T12:00:00Z", "2027-02-02T12:00:00Z"], SETTINGS(), at("2027-02-03T09:00:00Z"));
  assert.deepEqual([t.today, t.week, t.month], [0, 1, 1]);
  // Thu 1 Apr 2027: the week began Mon 29 Mar, in the month before.
  const april = dmTargets(["2027-03-30T12:00:00Z", "2027-04-01T08:00:00Z"], SETTINGS(), at("2027-04-01T09:00:00Z"));
  assert.deepEqual([april.today, april.week, april.month], [1, 2, 1]);
});

test("the day is done at the daily number, and says when the next ones open", () => {
  const t = targetsFromCounts({ today: 50, week: 120, month: 400 }, SETTINGS(), NOW);
  assert.equal(t.done, "day");
  assert.equal(t.remaining, 0);
  assert.equal(t.opensAt, "2027-01-14T00:00:00.000Z");
  assert.equal(t.message, "Today's 50 DMs are done. The next ones open on Thursday 14 January. Follow-ups and answers can still go out.");
  assert.equal(firstDmsOpen(t), false);
  assert.equal(targetsFromCounts({ today: 49, week: 120, month: 400 }, SETTINGS(), NOW).done, null);
  assert.equal(firstDmsOpen(targetsFromCounts({ today: 49, week: 120, month: 400 }, SETTINGS(), NOW)), true);
});

test("a full week waits for Monday and a full month for the first, whichever is further", () => {
  const week = targetsFromCounts({ today: 10, week: 250, month: 600 }, SETTINGS(), NOW);
  assert.equal(week.done, "week");
  assert.equal(week.opensAt, "2027-01-18T00:00:00.000Z");
  assert.match(week.message, /^This week's 250 DMs are done\. The next ones open on Monday 18 January\./);
  const month = targetsFromCounts({ today: 50, week: 250, month: 1000 }, SETTINGS(), NOW);
  assert.equal(month.done, "month");
  assert.equal(month.opensAt, "2027-02-01T00:00:00.000Z");
  assert.match(month.message, /^This month's 1,000 DMs are done\. The next ones open on Monday 1 February\./);
  // December rolls into the next year.
  assert.equal(targetsFromCounts({ today: 1, week: 1, month: 1000 }, SETTINGS(), at("2026-12-18T10:00:00Z")).opensAt, "2027-01-01T00:00:00.000Z");
  // The room left today is the tightest of the three.
  assert.equal(targetsFromCounts({ today: 10, week: 245, month: 600 }, SETTINGS(), NOW).remaining, 5);
});

test("the team's own targets are used, and a bad stored value falls back to the board's", () => {
  const t = targetsFromCounts({ today: 20, week: 20, month: 20 }, SETTINGS({ dm_daily_target: 20, dm_weekly_target: "lots" }), NOW);
  assert.equal(t.daily, 20);
  assert.equal(t.weekly, 250);
  assert.equal(t.done, "day");
});

test("recording a DM that was sent is never refused for the count", () => {
  const full = targetsFromCounts({ today: 500, week: 5000, month: 50000 }, SETTINGS(), NOW);
  assert.equal(full.done, "month");
  // "Mark sent": the only reasons are the lead's own, and the targets are not asked.
  assert.equal(sentProblem.length, 1);
  assert.equal(sentProblem({ dm_state: "drafted" }), null);
  assert.equal(sentProblem({ dm_state: "none" }), null);
  assert.equal(sentProblem({ dm_state: "sent" }), "already marked");
  assert.equal(sentProblem({ dm_state: "drafted", pushed_at: daysAgo(1) }), "this brand was already handed to the email sequence");
  // Meta's echo of a first DM sent from the app.
  assert.equal(messageUpdate.length, 2);
  assert.deepEqual(messageUpdate({ dm_state: "drafted" }, { direction: "out", at: NOW.toISOString(), text: "Hey" }),
    { dm_state: "sent", dm_sent_at: NOW.toISOString(), dm_sent_by: "instagram" });
});

test("the morning run writes what the day's target still needs and no more", async () => {
  assert.equal(draftsNeeded({ remaining: 50 }, 12), 38);
  assert.equal(draftsNeeded({ remaining: 5 }, 12), 0);
  assert.equal(draftsNeeded({ remaining: 0 }, 0), 0);

  const asked = [];
  const run = (counts, ready) => draftForToday({
    now: NOW,
    deps: {
      settings: async () => SETTINGS(),
      targets: async (settings, now) => targetsFromCounts(counts, settings, now),
      readyCount: async () => ready,
      draftAll: async (opts) => { asked.push(opts); return { drafted: opts.max, failed: 0, costUsd: 0.1, batches: 1 }; },
    },
  });
  const some = await run({ today: 10, week: 10, month: 10 }, 15);
  assert.equal(some.needed, 25);
  assert.equal(asked[0].max, 25);
  const none = await run({ today: 50, week: 50, month: 50 }, 0);
  assert.equal(none.needed, 0);
  assert.equal(none.drafted, 0);
  assert.equal(asked.length, 1, "a finished day asks Claude nothing");
  const stocked = await run({ today: 0, week: 0, month: 0 }, 80);
  assert.equal(stocked.needed, 0);
  assert.equal(asked.length, 1);
});

test("drafting stops at the number asked for, batch by batch", async () => {
  const limits = [];
  const out = await draftAllMissing({
    max: 13,
    batch: async ({ limit }) => { limits.push(limit); return { drafted: Array.from({ length: limit }), failed: [], costUsd: 0.01 }; },
  });
  assert.deepEqual(limits, [10, 3]);
  assert.equal(out.drafted, 13);
});

test("targets and the new switches are validated", () => {
  assert.equal(settingProblem("dm_daily_target", 50), null);
  assert.equal(settingProblem("dm_daily_target", 1), null);
  assert.equal(settingProblem("dm_daily_target", 100), null);
  assert.match(settingProblem("dm_daily_target", 0), /whole number from 1 to 100/);
  assert.match(settingProblem("dm_daily_target", 101), /whole number from 1 to 100/);
  assert.match(settingProblem("dm_daily_target", 12.5), /whole number/);
  assert.match(settingProblem("dm_daily_target", "50"), /whole number/);
  assert.equal(settingProblem("dm_weekly_target", 250), null);
  assert.match(settingProblem("dm_weekly_target", 501), /1 to 500/);
  assert.equal(settingProblem("dm_monthly_target", 1000), null);
  assert.match(settingProblem("dm_monthly_target", 2001), /1 to 2,000/);
  for (const key of ["dm_offer_complimentary", "dm_private_invites", "dm_after_signup"]) {
    assert.equal(SETTING_DEFAULTS[key], false, `${key} is off until somebody turns it on`);
    assert.equal(settingProblem(key, true), null);
    assert.ok(settingProblem(key, "yes"));
  }
  assert.equal(SETTING_DEFAULTS.dm_after_ai_usd_per_day, 2);
  assert.equal(settingProblem("dm_after_ai_usd_per_day", 1.5), null);
  assert.ok(settingProblem("dm_after_ai_usd_per_day", 0));
  assert.ok(settingProblem("dm_after_ai_usd_per_day", 21));
  assert.deepEqual([SETTING_DEFAULTS.dm_daily_target, SETTING_DEFAULTS.dm_weekly_target, SETTING_DEFAULTS.dm_monthly_target], [50, 250, 1000]);
});

// ---- C. the offer ----

test("with the offer off, the writer's rules are today's, character for character", () => {
  assert.equal(systemPrompt(), BASELINE.SYSTEM);
  assert.equal(systemPrompt({ offer: false }), BASELINE.SYSTEM);
  assert.equal(followupInstruction(), BASELINE.FOLLOWUP);
  assert.equal(maxDmChars(false), MAX_DM_CHARS);
  assert.equal(MAX_DM_CHARS, 520);
});

test("with the offer off, finishDraft answers exactly as it did before", () => {
  for (const c of BASELINE.cases) {
    for (const got of [finishDraft(c.input, BASELINE.lead), finishDraft(c.input, BASELINE.lead, { offer: false })]) {
      assert.equal(got.message, c.message, c.input.slice(0, 40));
      assert.deepEqual(got.problems, c.problems, c.input.slice(0, 40));
    }
  }
  // Among them: the 30 days is still a number it refuses, and so is any link.
  const thirty = BASELINE.cases.find((c) => c.input.includes("30 days of complimentary"));
  assert.deepEqual(thirty.problems, ["quoted a number other than 10,000+: 30"]);
});

test("with the offer on, only the offer changes in the rules", () => {
  const on = systemPrompt({ offer: true });
  assert.notEqual(on, BASELINE.SYSTEM);
  assert.match(on, /30 days of complimentary access to Linkable and help\s+setting up its first campaign/);
  assert.match(on, /never "free\s+trial"/);
  assert.match(on, /no prices, no free trial/);
  assert.match(on, /no numbers except 10,000\+ and the 30 days of\s+complimentary access/);
  assert.match(on, /Never write a URL/);
  // Every line of today's rules is still there but the two the offer touches:
  // the length, and the numbers the message may use.
  const gone = BASELINE.SYSTEM.split("\n").filter((line) => !on.split("\n").includes(line));
  assert.deepEqual(gone, ["- Body under 380 characters. Do NOT sign it: the signature is", '  started", no features, no numbers except 10,000+.']);
  assert.ok(followupInstruction({ offer: true }).startsWith(BASELINE.FOLLOWUP));
  assert.match(followupInstruction({ offer: true }), /30 days of complimentary access/);
});

test("with the offer on, exactly 30 is allowed and everything else is still refused", () => {
  const lead = BASELINE.lead;
  const offer = "Hey Wildmoor!\n\nWe have 10,000+ creators on Linkable who can apply to collaborate with Wildmoor.\n\nYou'd get 30 days of complimentary access to Linkable and help setting up your first campaign.\n\nWould you be open to giving it a try?";
  assert.deepEqual(finishDraft(offer, lead, { offer: true }).problems, []);
  assert.deepEqual(finishDraft("Ciao Wildmoor!\n\nAbbiamo 10.000+ creator su Linkable. Avreste 30 giorni di accesso in omaggio a Linkable e un aiuto per la prima campagna.", lead, { offer: true }).problems, []);

  const problems = (text) => finishDraft(text, lead, { offer: true }).problems;
  assert.ok(problems(offer.replace("30 days", "14 days")).some((p) => p.includes("14")), "another number of days");
  assert.ok(problems(offer.replace("30 days", "300 days")).some((p) => p.includes("300")));
  assert.ok(problems(`${offer} Over 600+ brands use it.`).some((p) => p.includes("600+")));
  assert.ok(problems(`${offer} https://app.linkable.link`).some((p) => p.startsWith("wrote a link")));
  assert.ok(problems(`${offer} See linkable.link`).some((p) => p.startsWith("wrote a link")));
  assert.ok(problems(offer.replace("complimentary access to Linkable", "complimentary access, a free trial of Linkable")).some((p) => p.startsWith("called it a free trial")));
  assert.ok(problems("Ciao Wildmoor! 30 giorni di accesso in omaggio, una prova gratuita.").some((p) => p.startsWith("called it a free trial")));
  assert.ok(problems("Hey Wildmoor!\n\nWould you be open to giving it a try?").some((p) => p.includes("left out the 30 days")));
  assert.ok(problems(`${offer} We pay on a commission basis.`).some((p) => p.startsWith("pitched it as affiliate")));
  assert.ok(problems(`${offer} @madeup loves you.`).some((p) => p.includes("handles")));
  assert.equal(maxDmChars(true), 620);
  assert.ok(problems(`${offer}\n${"word ".repeat(130)}`).some((p) => p.startsWith("too long")));
});

test("the writer is given the rules of the setting, and says which it wrote under", async () => {
  const seen = [];
  const ask = async (req) => { seen.push(req); return toolAnswer("Hey Wildmoor!\n\nYou'd get 30 days of complimentary access to Linkable and help setting up your first campaign.\n\nWould you be open to giving it a try?"); };
  const on = await draftInstagramDm(BASELINE.lead, { offer: true, ask });
  assert.equal(on.offer, true);
  assert.equal(seen[0].system[0].text, systemPrompt({ offer: true }));
  const plain = async (req) => { seen.push(req); return toolAnswer("Hey Wildmoor!\n\nWould you be open to giving it a try?"); };
  const off = await draftInstagramDm(BASELINE.lead, { ask: plain });
  assert.equal(off.offer, false);
  assert.equal(seen[1].system[0].text, BASELINE.SYSTEM);
  assert.ok(off.costUsd > 0);
});

test("a draft written under the other setting is stale, only before it is sent", () => {
  assert.equal(draftIsStale({ dm_text: "x", dm_state: "drafted", dm_offer: null }, true), true);
  assert.equal(draftIsStale({ dm_text: "x", dm_state: "drafted", dm_offer: false }, true), true);
  assert.equal(draftIsStale({ dm_text: "x", dm_state: "drafted", dm_offer: true }, true), false);
  assert.equal(draftIsStale({ dm_text: "x", dm_state: "drafted", dm_offer: true }, false), true);
  assert.equal(draftIsStale({ dm_text: "x", dm_state: "drafted", dm_offer: null }, false), false);
  assert.equal(draftIsStale({ dm_text: "x", dm_state: "sent", dm_offer: false }, true), false, "a sent DM is never rewritten");
  assert.equal(draftIsStale({ dm_text: null, dm_state: "none" }, true), false);
  assert.equal(pageStale({ dm_text: "x", dm_state: "drafted", dm_offer: false }, true), true, "the page reads it the same way");
});

// ---- D. the private link ----

// Hand-built protobuf: (field << 3 | wire type), a length, then the bytes.
const str = (field, text) => { const b = Buffer.from(text, "utf8"); return Buffer.concat([Buffer.from([(field << 3) | 2, b.length]), b]); };
const int = (field, n) => Buffer.from([(field << 3) | 0, n]);

test("CreateBrandInvite is encoded with the proto's field numbers", () => {
  const bytes = encodeCreate({ label: "Glow Lab", instagramHandle: "@GlowLab", email: "Anna@GlowLab.co.uk", trialDays: 45, ref: "ops:instagram_dm:41", actor: "luca@linkable.link" });
  assert.deepEqual(bytes, Buffer.concat([
    str(1, "Glow Lab"), str(2, "glowlab"), str(3, "anna@glowlab.co.uk"), int(4, 45), str(5, "ops:instagram_dm:41"), str(6, "luca@linkable.link"),
  ]));
  // 0 (and the default 30) is the app's own 30 days: nothing on the wire.
  const plain = Buffer.concat([str(1, "Glow Lab"), str(2, "glowlab"), str(5, "ops:instagram_dm:41")]);
  assert.deepEqual(encodeCreate({ label: "Glow Lab", instagramHandle: "glowlab", ref: "ops:instagram_dm:41" }), plain);
  assert.deepEqual(encodeCreate({ label: "Glow Lab", instagramHandle: "glowlab", ref: "ops:instagram_dm:41", trialDays: 30 }), plain);
});

test("GetBrandInvite and RevokeBrandInvite send a BrandInviteLookup", () => {
  assert.deepEqual(encodeLookup({ ref: "ops:instagram_dm:41", instagramHandle: "glowlab", actor: "luca@linkable.link" }),
    Buffer.concat([str(1, "ops:instagram_dm:41"), str(2, "glowlab"), str(3, "luca@linkable.link")]));
  assert.deepEqual(encodeLookup({ instagramHandle: "@GlowLab" }), str(2, "glowlab"));
});

test("a BrandInvite is read by field number", () => {
  const bytes = Buffer.concat([
    str(1, "claimed"), str(2, "https://app.linkable.link/invite/brand/abc"), str(3, "2027-02-12T10:00:00Z"), str(4, "Glow Lab"),
    int(5, 30), str(6, "glowlab"), str(7, "ops:instagram_dm:41"), str(8, "2027-01-13T10:00:00Z"), str(9, "2027-01-14T08:00:00Z"),
    int(10, 2), str(11, "2027-01-15T09:00:00Z"), str(12, "u-1"), str(13, ""), str(14, ""), str(15, "2027-02-14T09:00:00Z"),
    // Field 99 needs a two-byte tag: (99 << 3 | 2) = 794 as a varint.
    Buffer.concat([Buffer.from([0x9a, 0x06, 4]), Buffer.from("next")]),
  ]);
  assert.deepEqual(decodeInvite(bytes), {
    status: "claimed", url: "https://app.linkable.link/invite/brand/abc", expires_at: "2027-02-12T10:00:00Z", label: "Glow Lab",
    trial_days: 30, instagram_handle: "glowlab", ref: "ops:instagram_dm:41", created_at: "2027-01-13T10:00:00Z",
    opened_at: "2027-01-14T08:00:00Z", open_count: 2, claimed_at: "2027-01-15T09:00:00Z", claimed_by: "u-1", revoked_at: "",
    cannot_claim: "", access_until: "2027-02-14T09:00:00Z",
  });
  assert.equal(decodeInvite(Buffer.alloc(0)).status, "");
  assert.equal(BRAND_INVITE[12][0], "claimed_by");
  assert.equal(BRAND_INVITE[15][0], "access_until");
});

test("the three calls go to UsersService and read the answer", async () => {
  const sent = [];
  const transport = { configured: () => true, unary: async (path, body, opts) => { sent.push([path, body, opts]); return Buffer.concat([str(1, "ok"), str(2, "https://app.linkable.link/invite/brand/abc"), str(3, "2027-02-12T10:00:00Z")]); } };
  const made = await createBrandInvite({ label: "Glow Lab", instagramHandle: "glowlab", ref: "ops:instagram_dm:41", actor: "luca@linkable.link" }, "dev", transport);
  assert.equal(made.url, "https://app.linkable.link/invite/brand/abc");
  assert.equal(sent[0][0], "/proto.UsersService/CreateBrandInvite");
  assert.deepEqual(sent[0][2], { target: "dev" });
  await getBrandInvite({ ref: "ops:instagram_dm:41" }, "prod", transport);
  await revokeBrandInvite({ ref: "ops:instagram_dm:41", actor: "luca@linkable.link" }, "prod", transport);
  assert.deepEqual(sent.slice(1).map((s) => s[0]), ["/proto.UsersService/GetBrandInvite", "/proto.UsersService/RevokeBrandInvite"]);
  assert.deepEqual(sent[2][1], Buffer.concat([str(1, "ops:instagram_dm:41"), str(3, "luca@linkable.link")]));
  await rejects(createBrandInvite({ instagramHandle: "glowlab", trialDays: 91 }, "prod", transport), 400, /1 to 90 days/);
  await rejects(getBrandInvite({}, "prod", transport), 400);
});

test("an app that does not have the calls, has them off, or is unreachable is a plain sentence", async () => {
  const failing = (code, message) => ({ configured: () => true, unary: async () => { throw new GrpcError(code, message); } });
  const req = { label: "Glow Lab", instagramHandle: "glowlab", ref: "ops:instagram_dm:41" };
  const soften = async (deps) => createBrandInvite(req, "prod", deps).then(() => null, (e) => e);

  const missing = await soften(failing(GRPC.UNIMPLEMENTED, "unknown method CreateBrandInvite"));
  assert.equal(missing.message, "Private links aren't available yet. The app update that makes them has not gone live.");
  assert.deepEqual([missing.status, missing.soft], [409, true]);
  const off = await soften(failing(GRPC.FAILED_PRECONDITION, "Private brand invitations are switched off at the moment."));
  assert.match(off.message, /switched off in the app/);
  assert.deepEqual([off.status, off.soft], [409, true]);
  const down = await soften(failing(GRPC.UNAVAILABLE, "Could not reach the main app: ECONNREFUSED"));
  assert.match(down.message, /could not be reached just now/);
  assert.deepEqual([down.status, down.soft], [503, true]);
  assert.doesNotMatch(down.message, /ECONNREFUSED/);
  const refused = await soften(failing(GRPC.UNAUTHENTICATED, "token"));
  assert.deepEqual([refused.status, refused.soft], [502, true]);
  const noKey = await soften({ configured: () => false, unary: async () => { throw new Error("never called"); } });
  assert.deepEqual([noKey.status, noKey.soft], [503, true]);
  assert.match(noKey.message, /service key/);
  // The app's own sentence for a handle it does not accept reaches the person.
  const bad = await soften(failing(GRPC.INVALID_ARGUMENT, "That Instagram handle doesn’t look right. Use the name after the @."));
  assert.equal(bad.status, 400);
  assert.match(bad.message, /handle doesn’t look right/);
  const noUrl = await soften({ configured: () => true, unary: async () => str(1, "ok") });
  assert.equal(noUrl.status, 502);
  assert.equal(inviteError(new TypeError("x")).name, "TypeError", "anything else is left as it is");
});

test("making a link stores it on the lead, with who made it and until when", async () => {
  const w = world({ leads: [LEAD()], settings: { dm_private_invites: true } });
  const out = await makeInvite("glowlab", { email: "luca@linkable.link", name: "Luca" }, { deps: w.deps, now: NOW });
  assert.deepEqual(w.calls[0], ["create", { label: "Glow Lab", instagramHandle: "glowlab", email: "anna@glowlab.co.uk", ref: "ops:instagram_dm:41", actor: "luca@linkable.link" }, "prod"]);
  assert.equal(out.dm_invite_url, "https://app.linkable.link/invite/brand/tok1");
  assert.equal(out.dm_invite_created_at, NOW.toISOString());
  assert.equal(out.dm_invite_expires_at, "2027-02-12T10:00:00.000Z");
  assert.equal(out.dm_invite_by, "Luca");
  assert.equal(out.dm_invite_status, "live");
  assert.equal(out.dm_invite_target, "prod");
  assert.equal(inviteRef(LEAD()), "ops:instagram_dm:41");
});

test("a new link replaces the earlier one, and starts its history again", async () => {
  const w = world({ leads: [LEAD({ dm_state: "sent" })], settings: { dm_private_invites: true } });
  await makeInvite("glowlab", { email: "a@linkable.link" }, { deps: w.deps, now: NOW });
  await w.db.saveLead("glowlab", { dm_invite_sent_at: NOW.toISOString(), dm_invite_opened_at: NOW.toISOString(), dm_invite_open_count: 3, dm_invite_status: "opened" });
  const second = await makeInvite("glowlab", { email: "a@linkable.link" }, { target: "dev", deps: w.deps, now: NOW });
  assert.equal(second.dm_invite_url, "https://app.linkable.link/invite/brand/tok2");
  assert.deepEqual([second.dm_invite_sent_at, second.dm_invite_opened_at, second.dm_invite_open_count, second.dm_invite_status], [null, null, 0, "live"]);
  assert.equal(second.dm_invite_target, "dev");
  assert.equal(w.calls.filter((c) => c[0] === "create").length, 2, "the app ends the earlier link when asked again");
});

test("a link is only for a brand that was written to, with the setting on, and not twice used", async () => {
  const off = world({ leads: [LEAD()] });
  await rejects(makeInvite("glowlab", null, { deps: off.deps }), 409, /Private invitation links/);
  assert.equal(off.calls.length, 0);
  const on = { dm_private_invites: true };
  await rejects(makeInvite("glowlab", null, { deps: world({ leads: [LEAD({ dm_state: "drafted" })], settings: on }).deps }), 409, /Mark the DM sent first/);
  await rejects(makeInvite("glowlab", null, { deps: world({ leads: [LEAD({ dm_invite_claimed_at: daysAgo(1) })], settings: on }).deps }), 409, /already signed up/);
  await rejects(makeInvite("glowlab", null, { deps: world({ leads: [LEAD({ dm_declined_at: daysAgo(1) })], settings: on }).deps }), 409, /said no/);
  await rejects(makeInvite("nobody", null, { deps: world({ settings: on }).deps }), 404);
});

test("when the app cannot make the link, the person reads why and the lead is untouched", async () => {
  const w = world({
    leads: [LEAD()], settings: { dm_private_invites: true },
    invites: { create: () => { throw soft(409, NOT_LIVE_YET); } },
  });
  await rejects(makeInvite("glowlab", null, { deps: w.deps }), 409, /has not gone live/);
  assert.deepEqual(w.db.writes, []);
  assert.equal((await w.db.lead("glowlab")).dm_invite_url, undefined);
});

test("link sent is recorded once; cancel ends the link in the app", async () => {
  const w = world({ leads: [LEAD()], settings: { dm_private_invites: true } });
  await rejects(markInviteSent("glowlab", null, { deps: w.deps }), 409, /Make one first/);
  await makeInvite("glowlab", { email: "a@linkable.link" }, { deps: w.deps, now: NOW });
  const sent = await markInviteSent("glowlab", null, { deps: w.deps, now: NOW });
  assert.equal(sent.dm_invite_sent_at, NOW.toISOString());
  const again = await markInviteSent("glowlab", null, { deps: w.deps, now: at("2027-01-20T10:00:00Z") });
  assert.equal(again.dm_invite_sent_at, NOW.toISOString());

  const cancelled = await cancelInvite("glowlab", { email: "a@linkable.link" }, { deps: w.deps, now: NOW });
  assert.equal(cancelled.dm_invite_status, "revoked");
  assert.deepEqual(w.calls.at(-1), ["revoke", { ref: "ops:instagram_dm:41", instagramHandle: "glowlab", actor: "a@linkable.link" }, "prod"]);
  await rejects(markInviteSent("glowlab", null, { deps: w.deps }), 409);
  assert.equal(linkWorks(cancelled), false);
});

test("a link used while it was being cancelled stays a sign-up", async () => {
  const w = world({
    leads: [LEAD({ dm_invite_url: "https://app.linkable.link/invite/brand/x", dm_invite_status: "live" })],
    settings: { dm_private_invites: true },
    invites: { revoke: () => ({ status: "claimed", claimed_at: "2027-01-13T09:59:00Z", claimed_by: "u-1" }) },
  });
  const out = await cancelInvite("glowlab", null, { deps: w.deps, now: NOW });
  assert.equal(out.dm_invite_status, "claimed");
  assert.equal(out.converted_match, "invite");
  await rejects(cancelInvite("glowlab", null, { deps: w.deps }), 409, /already signed up/);
});

test("the status of a link is read from the app: opened, used, ended", async () => {
  const link = (handle, id, extra = {}) => LEAD({ handle, id, dm_invite_url: `https://app.linkable.link/invite/brand/${handle}`, dm_invite_status: "live", dm_invite_created_at: daysAgo(5), ...extra });
  const answers = {
    opened: { status: "opened", opened_at: "2027-01-12T08:00:00Z", open_count: 2, expires_at: "2027-02-08T10:00:00Z" },
    claimed: { status: "claimed", opened_at: "2027-01-11T08:00:00Z", open_count: 1, claimed_at: "2027-01-12T09:00:00Z", claimed_by: "u-9" },
    expired: { status: "expired" },
    revoked: { status: "revoked" },
    quiet: { status: "live" },
    gone: { status: "none" },
  };
  const w = world({
    leads: [link("opened", 1), link("claimed", 2, { dm_invite_target: "dev" }), link("expired", 3), link("revoked", 4), link("quiet", 5), link("gone", 6),
      LEAD({ handle: "nolink", id: 7 }), link("done", 8, { dm_invite_status: "claimed" })],
    settings: { dm_private_invites: true },
    invites: { get: (req) => answers[req.instagramHandle] },
  });
  const out = await refreshInvites({ deps: w.deps, now: NOW });
  assert.equal(out.checked, 6, "only links that can still change are asked about");
  assert.deepEqual([out.opened, out.claimed, out.expired, out.revoked], [1, ["claimed"], 1, 1]);
  assert.deepEqual(w.calls.find((c) => c[1].instagramHandle === "claimed"), ["get", { ref: "ops:instagram_dm:2", instagramHandle: "claimed", actor: "ops" }, "dev"]);

  const opened = await w.db.lead("opened");
  assert.deepEqual([opened.dm_invite_status, opened.dm_invite_opened_at, opened.dm_invite_open_count, opened.dm_invite_expires_at],
    ["opened", "2027-01-12T08:00:00Z", 2, "2027-02-08T10:00:00Z"]);
  assert.equal(opened.converted_at, undefined);
  const claimed = await w.db.lead("claimed");
  assert.deepEqual([claimed.dm_invite_status, claimed.dm_invite_claimed_at, claimed.dm_invite_user_id], ["claimed", "2027-01-12T09:00:00Z", "u-9"]);
  assert.deepEqual([claimed.converted_at, claimed.converted_match, claimed.converted_user_id], ["2027-01-12T09:00:00Z", "invite", "u-9"]);
  assert.equal((await w.db.lead("expired")).dm_invite_status, "expired");
  assert.equal((await w.db.lead("revoked")).dm_invite_status, "revoked");
  assert.equal((await w.db.lead("gone")).dm_invite_status, "live", "an app with no such link teaches nothing");
  assert.equal((await w.db.lead("quiet")).dm_invite_checked_at, NOW.toISOString());
});

test("a dry run reads the links and writes nothing; an app without the call ends the round quietly", async () => {
  const lead = LEAD({ dm_invite_url: "https://app.linkable.link/invite/brand/x", dm_invite_status: "live" });
  const dry = world({ leads: [lead], invites: { get: () => ({ status: "claimed", claimed_at: NOW.toISOString(), claimed_by: "u-1" }) } });
  const out = await refreshInvites({ deps: dry.deps, now: NOW, dryRun: true });
  assert.deepEqual(out.claimed, ["glowlab"]);
  assert.deepEqual(dry.db.writes, []);

  const down = world({ leads: [lead, LEAD({ ...lead, handle: "other", id: 2 })], invites: { get: () => { throw soft(409, NOT_LIVE_YET); } } });
  const quiet = await refreshInvites({ deps: down.deps, now: NOW });
  assert.equal(quiet.note, NOT_LIVE_YET);
  assert.equal(quiet.checked, 0);
  assert.equal(down.calls.length, 1, "the same answer would come for the next link");
  assert.deepEqual(down.db.writes, []);
});

test("a sign-up by link is the conversion: not replaced by a weaker match, never counted twice", () => {
  const signups = [
    { user_id: "u-1", email: "anna@glowlab.co.uk", store_website: "glowlab.co.uk", created: daysAgo(2) },
    { user_id: "u-2", email: "hi@other.com", store_website: "other.com", created: daysAgo(1) },
  ];
  const invited = LEAD({ converted_at: daysAgo(2), converted_match: "invite", converted_user_id: "u-1", dm_invite_user_id: "u-1" });
  assert.deepEqual(planConversions([invited], signups), [], "left alone");
  // A second lead with the same domain does not also take that account.
  const twin = LEAD({ handle: "glowlab.uk", id: 42, converted_at: null });
  assert.deepEqual(planConversions([invited, twin], signups), []);
  // A lead matched before its link is used keeps one conversion: the link's.
  const matched = LEAD({ converted_at: daysAgo(2), converted_match: "domain", converted_user_id: "u-1" });
  const patch = inviteStatusPatch(matched, { status: "claimed", claimed_at: "2027-01-12T09:00:00Z", claimed_by: "u-1" }, NOW);
  assert.deepEqual([patch.converted_at, patch.converted_match, patch.converted_user_id], ["2027-01-12T09:00:00Z", "invite", "u-1"]);
  assert.equal(pillarResults([{ ...matched, ...patch }]).total.signedUp, 1);

  // A brand that signed up another way is matched once, with its account.
  const other = LEAD({ handle: "other", id: 43, domain: "other.com", contact_email: null, converted_at: null });
  const out = planConversions([invited, other], signups);
  assert.deepEqual(out, [{ handle: "other", how: "domain", fresh: true, patch: { converted_at: new Date(daysAgo(1)).toISOString(), converted_match: "domain", converted_user_id: "u-2" } }]);
  // One matched before accounts were kept gets only its account.
  const old = LEAD({ handle: "other", id: 43, domain: "other.com", contact_email: null, converted_at: daysAgo(1), converted_match: "domain", converted_user_id: null });
  assert.deepEqual(planConversions([old], signups.slice(1)), [{ handle: "other", how: "domain", fresh: false, patch: { converted_user_id: "u-2" } }]);
  // A sign-up from before the DM is not a conversion.
  assert.deepEqual(planConversions([LEAD({ converted_at: null, dm_sent_at: daysAgo(1) })], [signups[0]]), []);
});

test("a link about to end unused is a thing to do", () => {
  const link = (daysLeft, extra = {}) => LEAD({
    dm_invite_url: "https://app.linkable.link/invite/brand/x", dm_invite_status: "live",
    dm_invite_expires_at: new Date(NOW.getTime() + daysLeft * DAY).toISOString(), ...extra,
  });
  assert.equal(LINK_ENDING_DAYS, 5);
  assert.equal(linkEnding(link(6), NOW), null);
  assert.equal(linkEnding(link(5.01), NOW), null);
  const due = linkEnding(link(5), NOW);
  assert.deepEqual([due.handle, due.opened, due.text], ["glowlab", false, "Their link ends on 18 January 2027."]);
  assert.equal(linkEnding(link(1, { dm_invite_status: "opened", dm_invite_open_count: 2 }), NOW).opened, true);
  assert.equal(linkEnding(link(0), NOW), null, "ended already");
  assert.equal(linkEnding(link(2, { dm_invite_claimed_at: daysAgo(1) }), NOW), null);
  assert.equal(linkEnding(link(2, { dm_invite_status: "revoked" }), NOW), null);
  assert.equal(linkEnding(LEAD(), NOW), null);
});

test("our own message carrying the link marks it sent; it is not taken for the follow-up", () => {
  const url = "https://app.linkable.link/invite/brand/x";
  const lead = LEAD({ dm_state: "sent", dm_sent_at: daysAgo(6), dm_invite_url: url, dm_invite_created_at: daysAgo(1) });
  assert.deepEqual(messageUpdate(lead, { direction: "out", at: NOW.toISOString(), text: `Here's your private link: ${url}` }), { dm_invite_sent_at: NOW.toISOString() });
  assert.equal(messageUpdate(lead, { direction: "out", at: NOW.toISOString(), text: "Any thoughts?" }), null, "the conversation has moved on");
  assert.deepEqual(messageUpdate(LEAD({ dm_state: "sent", dm_sent_at: daysAgo(6) }), { direction: "out", at: NOW.toISOString(), text: "Hey again" }),
    { dm_followup_sent_at: NOW.toISOString() });
  assert.equal(messageUpdate(LEAD({ dm_state: "sent", dm_sent_at: daysAgo(6), dm_followup_sent_at: daysAgo(1) }), { direction: "out", at: NOW.toISOString(), text: "Hey" }), null,
    "one follow-up, ever");
});

test("the fixed message with the link, in English and Italian", () => {
  const lead = LEAD({ dm_invite_url: "https://app.linkable.link/invite/brand/abc", dm_invite_expires_at: "2027-02-12T10:00:00Z", dm_invite_status: "live" });
  assert.equal(inviteMessage(lead, "en"),
    "Here's your private link: https://app.linkable.link/invite/brand/abc\n"
    + "It gives Glow Lab 30 days of complimentary access, no card needed. It works once and is valid until 12 February 2027. "
    + "Tell me when you're in and I'll help you set up your first campaign.");
  assert.equal(inviteMessage(lead, "it"),
    "Ecco il vostro link privato: https://app.linkable.link/invite/brand/abc\n"
    + "Dà a Glow Lab 30 giorni di accesso in omaggio, senza carta. Funziona una sola volta ed è valido fino al 12 febbraio 2027. "
    + "Scrivetemi quando siete dentro e vi aiuto a impostare la prima campagna.");
  assert.equal(linkWorks(lead), true);
});

test("how far a link got, in plain words", () => {
  const base = { dm_invite_url: "u", dm_invite_created_at: "2027-01-03T10:00:00Z", dm_invite_expires_at: "2027-02-02T10:00:00Z", dm_invite_status: "opened", dm_invite_sent_at: "2027-01-03T11:00:00Z" };
  assert.equal(inviteLine({ ...base, dm_invite_open_count: 2 }), "Link made 3 Jan · opened twice · not used yet · valid until 2 Feb");
  assert.equal(inviteLine({ ...base, dm_invite_open_count: 1 }), "Link made 3 Jan · opened once · not used yet · valid until 2 Feb");
  assert.equal(inviteLine({ ...base, dm_invite_open_count: 5 }), "Link made 3 Jan · opened 5 times · not used yet · valid until 2 Feb");
  assert.equal(inviteLine({ ...base, dm_invite_status: "live", dm_invite_sent_at: null }), "Link made 3 Jan · not sent yet · not opened yet · not used yet · valid until 2 Feb");
  assert.equal(inviteLine({ ...base, dm_invite_claimed_at: "2027-01-05T10:00:00Z" }), "Signed up 5 Jan");
  assert.equal(inviteLine({ ...base, dm_invite_status: "revoked" }), "Link made 3 Jan · cancelled, it no longer works");
  assert.equal(inviteLine({ ...base, dm_invite_status: "expired", dm_invite_open_count: 0 }), "Link made 3 Jan · not opened yet · ended 2 Feb without being used");
  assert.equal(inviteLine({}), "");
});

// ---- E. after sign-up ----

test("what a brand did is read from the app's row and nothing else", () => {
  const { progress } = signedUp(3, { campaigns_created: 2, active_campaigns: 1, first_campaign_at: daysAgo(1), creators_applied: 4, creators_accepted: 1, sample_orders: 1, sales: 0 });
  assert.deepEqual(progress, {
    user_id: "u-1", store_name: "Glow Lab", signed_up_at: daysAgo(3), store_connected: true, campaigns_created: 2, campaigns_live: 1,
    first_campaign_at: daysAgo(1), creators_applied: 4, creators_accepted: 1, sample_orders: 1, sales: 0, plan: "complimentary",
    paid_since: null, access_until: new Date(NOW.getTime() + 27 * DAY).toISOString(), read_at: NOW.toISOString(),
  });
  assert.equal(progressOf(null), null);
  // The plan, in the four words the page uses.
  assert.equal(signedUp(3, {}, { converted_match: "domain" }).progress.plan, "complimentary", "a named trial with no card is one somebody gave");
  assert.equal(signedUp(3, { trial_plan_name: "" }, { converted_match: "domain" }).progress.plan, "trial");
  assert.equal(signedUp(3, { account_id: "stripe_starter_monthly", sub_stripe_status: "trialing" }).progress.plan, "trial");
  assert.equal(signedUp(3, { trial_not_counted: true, trial_plan_name: "" }, { converted_match: "email" }).progress.plan, "free");
  assert.equal(signedUp(40).progress.plan, "free");
  const paying = signedUp(20, { account_id: "stripe_growth_monthly", sub_stripe_status: "active", sub_status: "ACTIVE", paid_since: daysAgo(2) }).progress;
  assert.deepEqual([paying.plan, paying.paid_since], ["paying", daysAgo(2)]);
  assert.equal(signedUp(3, { account_id: "shopify_99_monthly", sub_status: "ACTIVE", sub_test: true, trial_expiration_date: daysAgo(1) }).progress.plan, "free", "a test charge is nobody paying");
  assert.equal(dayNumber({ converted_at: daysAgo(0.5) }, NOW), 0);
  assert.equal(dayNumber({ converted_at: daysAgo(15.2) }, NOW), 15);
});

const stepOn = (day, app = {}, lead = {}, steps = []) => {
  const s = signedUp(day, app, lead);
  return nextStep(s.lead, s.progress, steps.map((x) => ({ lead_id: 41, ...x })), NOW);
};
const LIVE = { campaigns_created: 1, active_campaigns: 1 };
const live = (liveDaysAgo) => ({ ...LIVE, first_campaign_at: daysAgo(liveDaysAgo) });
const done = (step, sentDaysAgo = 0) => ({ step, sent_at: daysAgo(sentDaysAgo) });
const skipped = (step) => ({ step, skipped_at: daysAgo(0) });

test("help them launch: from day 2, again from day 7, two nudges at most", () => {
  assert.deepEqual([GUIDANCE_1_DAY, GUIDANCE_2_DAY], [2, 7]);
  assert.equal(stepOn(0).step, undefined);
  assert.equal(stepOn(1).none, "Nothing is due today.");
  assert.equal(stepOn(1.99).step, undefined);
  const first = stepOn(2);
  assert.deepEqual([first.step, first.label, first.due_at], ["guidance_1", "Help them launch", daysAgo(0)]);
  assert.equal(stepOn(6).step, "guidance_1");
  assert.equal(stepOn(6, {}, {}, [done("guidance_1")]).step, undefined, "sent: nothing more until day 7");
  assert.equal(stepOn(6, {}, {}, [skipped("guidance_1")]).step, undefined);
  assert.equal(stepOn(7).step, "guidance_2", "day 7 is the second nudge whether or not the first went");
  assert.equal(stepOn(7, {}, {}, [done("guidance_1", 5)]).step, "guidance_2");
  assert.equal(stepOn(14).step, "guidance_2");
  assert.equal(stepOn(9, {}, {}, [done("guidance_1", 7), done("guidance_2", 2)]).step, undefined, "never a third");
  assert.equal(stepOn(9, {}, {}, [skipped("guidance_2")]).step, undefined);
});

test("a live campaign ends the nudges: one congratulation, once", () => {
  assert.equal(stepOn(2, live(0)).step, "campaign_live");
  assert.equal(stepOn(7, live(3)).step, "campaign_live");
  assert.equal(stepOn(1, live(0)).step, "campaign_live", "launched on day one: still congratulated");
  assert.equal(stepOn(7, live(3), {}, [done("campaign_live", 2)]).step, undefined);
  assert.match(stepOn(7, live(3), {}, [done("campaign_live", 2)]).none, /campaign is live/);
  assert.equal(stepOn(7, live(3), {}, [skipped("campaign_live")]).step, undefined);
  // A campaign that went live and was paused since is not nudged to launch.
  assert.equal(stepOn(8, { campaigns_created: 1, active_campaigns: 0, first_campaign_at: daysAgo(4) }, {}, [done("campaign_live", 3)]).step, undefined);
  // Went live before the check-in was sent: the check-in covered it.
  assert.equal(stepOn(21, live(8), {}, [done("checkin", 4)]).step, undefined);
  // Went live after it: the congratulation is still owed.
  assert.equal(stepOn(21, live(1), {}, [done("checkin", 4)]).step, "campaign_live");
});

test("the day 15 check-in is due from day 15 to day 20", () => {
  assert.deepEqual([CHECKIN_FROM_DAY, CHECKIN_TO_DAY], [15, 20]);
  assert.equal(stepOn(14, live(5), {}, [done("campaign_live", 4)]).step, undefined);
  assert.equal(stepOn(14).step, "guidance_2");
  const checkin = stepOn(15);
  assert.deepEqual([checkin.step, checkin.label, checkin.due_at], ["checkin", "Day 15 check-in", daysAgo(0)]);
  assert.equal(stepOn(15, live(5)).step, "checkin", "before the congratulation when both are due");
  assert.equal(stepOn(20.9).step, "checkin");
  assert.equal(stepOn(21).step, undefined, "the window has passed and no nudge is left");
  assert.equal(stepOn(16, {}, {}, [done("checkin", 1)]).step, undefined);
  assert.equal(stepOn(16, {}, {}, [skipped("checkin")]).step, undefined);
});

test("one call per brand, ever: once offered, no step offers it again", () => {
  assert.equal(stepOn(16, {}, { dm_call_offered_at: daysAgo(3) }).step, undefined);
  assert.equal(stepOn(16, live(5), { dm_call_offered_at: daysAgo(3) }).step, "campaign_live");
  // No other step's message may offer a call either: the check in code.
  for (const step of ["guidance_1", "guidance_2", "campaign_live", "conversion"]) {
    const facts = stepFacts(signedUp(5).lead, signedUp(5).progress, step, { now: NOW });
    assert.ok(finishStepDraft("Hey Glow Lab, shall we jump on a call?", step, facts).problems.some((p) => p.startsWith("offered a call")), step);
    assert.ok(finishStepDraft(`Hey Glow Lab, book here: ${CALL_LINK}`, step, facts).problems.length > 0, step);
  }
});

test("the day 25 follow-up is due from day 25 until the access ends", () => {
  assert.equal(CONVERSION_FROM_DAY, 25);
  assert.equal(stepOn(24).step, undefined);
  const conversion = stepOn(25);
  assert.deepEqual([conversion.step, conversion.label, conversion.due_at], ["conversion", "Day 25 follow-up", daysAgo(0)]);
  assert.equal(stepOn(25, live(10)).step, "conversion", "before anything else");
  assert.equal(stepOn(29.9).step, "conversion");
  assert.equal(stepOn(27, {}, {}, [done("conversion", 1)]).step, undefined);
  assert.equal(stepOn(27, {}, {}, [skipped("conversion")]).step, undefined);
  const ended = stepOn(30);
  assert.deepEqual([ended.step, ended.outcome], [undefined, "ended"]);
  assert.equal(ended.text, "Access ended on 13 January 2027, on Free.");
  assert.equal(stepOn(45).outcome, "ended", "nothing is ever due after the access ended");
  assert.equal(stepOn(45, live(40)).outcome, "ended");
});

test("a paying brand gets no step: the outcome is read, not messaged", () => {
  const paying = { account_id: "stripe_growth_monthly", sub_stripe_status: "active", sub_status: "ACTIVE", paid_since: "2027-01-10T09:00:00Z" };
  for (const day of [2, 7, 15, 25, 40]) {
    const out = stepOn(day, paying);
    assert.deepEqual([out.step, out.outcome, out.text], [undefined, "paying", "Paying since 10 January 2027."], `day ${day}`);
  }
  assert.equal(stepOn(16, { ...paying, ...live(5) }).outcome, "paying");
});

test("a brand that asked us to stop gets nothing", () => {
  for (const mark of [{ dm_declined_at: daysAgo(1) }, { decision: "hide" }, { dm_state: "skipped" }]) {
    for (const day of [2, 7, 15, 25]) {
      const out = stepOn(day, {}, mark);
      assert.equal(out.step, undefined);
      assert.match(out.none, /asked us to stop/);
    }
    assert.equal(stepOn(3, live(1), mark).step, undefined);
  }
  assert.equal(askedToStop(LEAD()), false);
});

test("a brand the app gives no end date for has its first 30 days", () => {
  const free = { trial_expiration_date: null, trial_activation_date: null, trial_plan_name: "" };
  assert.equal(stepOn(3, free, { converted_match: "email" }).step, "guidance_1");
  assert.equal(stepOn(26, free, { converted_match: "email" }).step, "conversion");
  const ended = stepOn(31, free, { converted_match: "email" });
  assert.equal(ended.outcome, "ended");
  assert.match(ended.text, /^Their first 30 days ended on /);
  // A standard trial that ran out early: over, whatever the day.
  assert.equal(stepOn(16, { trial_expiration_date: daysAgo(2), trial_plan_name: "" }, { converted_match: "domain" }).outcome, "ended");
  assert.match(nextStep(LEAD({ converted_at: daysAgo(3) }), null, [], NOW).none, /could not be read/);
  assert.match(nextStep(LEAD(), null, [], NOW).none, /has not signed up/);
});

test("each step's message may carry its own link and no other", () => {
  const { lead, progress } = signedUp(16, { campaigns_created: 1, creators_applied: 3 });
  const facts = (step) => stepFacts(lead, progress, step, { now: NOW });
  const check = (text, step) => finishStepDraft(text, step, facts(step)).problems;

  assert.equal(APP_LINK, "https://app.linkable.link");
  assert.equal(CALL_LINK, "https://calendly.com/federico-linkable/linkable-demo?utm_source=instagram_dm&utm_medium=dm&utm_campaign=day15_checkin");
  // Guidance: the app link, or none.
  for (const step of ["guidance_1", "guidance_2"]) {
    assert.deepEqual(check(`Hey Glow Lab, your first campaign is a few clicks away: ${APP_LINK}. What is holding it up?`, step), []);
    assert.deepEqual(check("Hey Glow Lab, which product would you start with?", step), []);
    assert.ok(check("Hey Glow Lab, start here: https://www.linkable.link/pricing", step).some((p) => p.startsWith("wrote a link it may not")));
    assert.ok(check(`Hey Glow Lab, start here: ${APP_LINK}/signup`, step).some((p) => p.startsWith("wrote a link it may not")));
    assert.ok(check(`Hey Glow Lab: ${APP_LINK} or ${APP_LINK}`, step).some((p) => p === "wrote more than one link"));
    assert.ok(check(`Hey Glow Lab, here: ${CALL_LINK}`, step).length > 0);
  }
  // Check-in: the booking link, exactly, and it must be there.
  assert.deepEqual(check(`Hey Glow Lab, 3 creators have applied so far. If a 20-minute call to go through it would help, it is optional:\n${CALL_LINK}`, "checkin"), []);
  assert.ok(check("Hey Glow Lab, would an optional 20-minute call help?", "checkin").includes("left out the booking link"));
  assert.ok(check("Hey Glow Lab, book a call: https://calendly.com/federico-linkable/linkable-demo", "checkin").some((p) => p.startsWith("wrote a link it may not")));
  assert.ok(check(`Hey Glow Lab, book a call: ${CALL_LINK} or see ${APP_LINK}`, "checkin").some((p) => p.startsWith("wrote a link it may not")));
  // The congratulation and the day 25 follow-up: no link at all.
  for (const step of ["campaign_live", "conversion"]) {
    assert.deepEqual(check("Hey Glow Lab, 3 creators have applied. Choosing a plan in Settings, Plan keeps it going.", step), []);
    assert.ok(check(`Hey Glow Lab, choose a plan: ${APP_LINK}`, step).some((p) => p.startsWith("wrote a link it may not")), step);
    assert.ok(check("Hey Glow Lab, more at linkable.link", step).some((p) => p.startsWith("wrote a link it may not")), step);
  }
  assert.deepEqual(STEP_LINK, { guidance_1: APP_LINK, guidance_2: APP_LINK, checkin: CALL_LINK });
});

test("a step's message keeps to the facts: real numbers, no prices, no free trial", () => {
  const { lead, progress } = signedUp(26, { campaigns_created: 2, active_campaigns: 1, first_campaign_at: daysAgo(9), creators_applied: 7, creators_accepted: 3, sample_orders: 2, sales: 1 });
  const facts = stepFacts(lead, progress, "conversion", { now: NOW });
  const check = (text) => finishStepDraft(text, "conversion", facts).problems;
  assert.deepEqual(check("Hey Glow Lab, 7 creators applied, 3 are on board and 2 sample orders have gone out. Your access ends on 17 January 2027: choosing a plan in Settings, Plan keeps the campaign running."), []);
  assert.ok(check("Hey Glow Lab, 12 creators applied.").some((p) => p.includes("12")), "a number the app did not give");
  assert.ok(check("Hey Glow Lab, 7 creators applied, a 40% lift on most brands.").some((p) => p.includes("40")));
  assert.ok(check("Hey Glow Lab, plans start at $99 a month.").includes("quoted a price"));
  assert.ok(check("Hey Glow Lab, your free trial ends soon.").includes("called it a free trial"));
  assert.ok(check("Hey Glow Lab, @someone applied.").some((p) => p.includes("handles")));
  assert.ok(check("").includes("empty message"));
  assert.ok(check(`Hey Glow Lab, ${"word ".repeat(110)}`).some((p) => p.startsWith("too long")));
  assert.equal(STEP_MAX_CHARS, 500);
  // The call's 20 minutes is a number only the check-in may use.
  assert.ok(check("Hey Glow Lab, 20 creators applied.").some((p) => p.includes("20")));
  // A signature the model wrote comes off.
  assert.equal(finishStepDraft("Hey Glow Lab, well done.\n\nFederico\nFounder @ Linkable", "campaign_live", facts).message, "Hey Glow Lab, well done.");
});

test("the writer is given the progress read and nothing else", async () => {
  const app = { campaigns_created: 2, active_campaigns: 1, first_campaign_at: daysAgo(9), creators_applied: 7, creators_accepted: 3, sample_orders: 2, sales: 1 };
  const { lead, progress } = signedUp(16, app);
  const seen = [];
  const ask = async (req) => { seen.push(req); return toolAnswer(`Hey Glow Lab, 7 creators applied and 3 are on board. An optional 20-minute call if useful:\n${CALL_LINK}`); };
  const out = await draftStep(lead, progress, "checkin", { ask, now: NOW });

  assert.deepEqual(out.facts, {
    step: "checkin", brand: "Glow Lab", handle: "glowlab", language: "en", days_since_signup: 16, store_connected: true,
    campaigns_created: 2, campaigns_live: 1, creators_applied: 7, creators_accepted: 3, sample_orders: 2, sales: 1,
    plan: "complimentary", access_until: progress.access_until,
  });
  const content = seen[0].messages[0].content;
  const given = content.slice(content.indexOf("Facts:"), content.indexOf("What to write:"));
  // Every number the writer reads is one the progress read returned, the day
  // count, or part of the access date.
  const allowed = new Set(["16", "2", "1", "7", "3", "27", "2027"]);
  const numbers = given.match(/\d+/g);
  assert.ok(numbers.length >= 9);
  for (const n of numbers) assert.ok(allowed.has(n), `the facts carry ${n}, which the app did not give`);
  assert.match(given, /Creators who applied: 7\n/);
  assert.match(given, /Complimentary access ends on: 27 January 2027/);
  assert.doesNotMatch(given, /\$|£|€|price|Starter|Growth/i);
  assert.equal(content.slice(content.indexOf("What to write:")).includes(STEP_INSTRUCTIONS.checkin), true);
  assert.equal(seen[0].model, DM_MODEL);
  assert.ok(out.message.endsWith(`\n\n${signature()}`), "the same signature as a first DM");
  assert.equal(out.language, "en");
  assert.ok(out.costUsd > 0);

  // No end date from the app: the facts say so and give no date.
  const free = signedUp(26, { trial_expiration_date: null, trial_plan_name: "" }, { converted_match: "email", country: "IT", dm_language: null });
  const lines = stepFactLines(stepFacts(free.lead, free.progress, "conversion", { now: NOW }));
  assert.match(lines, /Complimentary access end date: not known/);
  assert.match(lines, /Write in: Italian/);
  assert.doesNotMatch(lines, /2027/);
});

test("a draft that breaks a rule twice is not kept, and its cost is still counted", async () => {
  const { lead, progress } = signedUp(3);
  let calls = 0;
  const ask = async () => { calls += 1; return toolAnswer("Hey Glow Lab, 400 brands launched this week. Book a call?"); };
  await assert.rejects(draftStep(lead, progress, "guidance_1", { ask, now: NOW }), (e) => {
    assert.equal(e.status, 502);
    assert.match(e.message, /broke a rule/);
    assert.ok(e.costUsd > 0);
    return true;
  });
  assert.equal(calls, 2);
  await rejects(draftStep(lead, progress, "nonsense", { ask, now: NOW }), 400);
});

test("Write it drafts the due step, keeps what it was written from, and counts the spend", async () => {
  const s = signedUp(3);
  const w = world({ leads: [s.lead], rows: [s.row], settings: { dm_after_signup: true } });
  const row = await writeStep("glowlab", "guidance_1", { email: "a@linkable.link" }, { deps: w.deps, now: NOW });
  assert.equal(row.next.step, "guidance_1");
  assert.ok(row.next.text.startsWith("Hey Glow Lab, how is the set-up going?"));
  const kept = w.db.stepRows[0];
  assert.deepEqual([kept.lead_id, kept.step, kept.language, kept.drafted_at, kept.due_at], [41, "guidance_1", "en", NOW.toISOString(), daysAgo(1)]);
  assert.equal(kept.facts.campaigns_created, 0);
  assert.ok(kept.ai_cost_usd > 0);
  assert.equal(await spentToday(NOW, { deps: w.deps }), kept.ai_cost_usd);
  assert.equal(await spentToday(at("2027-01-14T10:00:00Z"), { deps: w.deps }), 0, "a new day starts at nothing");

  await rejects(writeStep("glowlab", "checkin", null, { deps: w.deps, now: NOW }), 409, /not due|Nothing is due/);
  await rejects(writeStep("glowlab", "guidance_1", null, { deps: world({ leads: [s.lead], rows: [s.row] }).deps, now: NOW }), 409, /After sign-up steps/);
  const spent = world({ leads: [s.lead], rows: [s.row], settings: { dm_after_signup: true } });
  spent.db.values.dm_after_ai_spend = { day: "2027-01-13", usd: 2 };
  await rejects(writeStep("glowlab", "guidance_1", null, { deps: spent.deps, now: NOW }), 429, /budget/);
  assert.equal(spent.asked.length, 0);
});

test("marking the check-in sent records that the call was offered; the call is marked by hand, once", async () => {
  const s = signedUp(16);
  const w = world({ leads: [s.lead], rows: [s.row], settings: { dm_after_signup: true } });
  await rejects(markCall("glowlab", "booked", null, { deps: w.deps }), 409, /not been offered/);
  const edited = await editStep("glowlab", "checkin", "  My own words.  ", null, { deps: w.deps, now: NOW });
  assert.equal(edited.next.text, "My own words.");
  const after = await stepSent("glowlab", "checkin", { name: "Federico" }, { deps: w.deps, now: NOW });
  assert.equal((await w.db.lead("glowlab")).dm_call_offered_at, NOW.toISOString());
  assert.deepEqual(after.steps_done.map((x) => [x.step, x.sent_at, x.sent_by]), [["checkin", NOW.toISOString(), "Federico"]]);
  assert.equal(after.next, null, "the call is not offered again");
  assert.equal(after.call.offered_at, NOW.toISOString());
  await rejects(stepSent("glowlab", "checkin", null, { deps: w.deps, now: NOW }), 409, /already been marked sent/);

  const none = await markCall("glowlab", "none", { name: "Federico" }, { deps: w.deps, now: NOW });
  assert.equal(none.dm_call_declined_at, NOW.toISOString());
  const booked = await markCall("glowlab", "booked", { name: "Federico" }, { deps: w.deps, now: NOW });
  assert.deepEqual([booked.dm_call_booked_at, booked.dm_call_declined_at, booked.dm_call_marked_by], [NOW.toISOString(), null, "Federico"]);
  await rejects(markCall("glowlab", "booked", null, { deps: w.deps }), 409, /One call per brand/);
  await rejects(markCall("glowlab", "maybe", null, { deps: w.deps }), 400);
  assert.equal(callLine({ offered_at: NOW.toISOString(), booked_at: NOW.toISOString() }), "Call booked 13 Jan (marked by the team)");
  assert.equal(canMarkCall({ offered_at: NOW.toISOString(), booked_at: NOW.toISOString() }), false);
  assert.equal(canMarkCall({ offered_at: NOW.toISOString() }), true);
  assert.equal(canMarkCall({}), false);
});

test("a skipped step never comes back, and they-said-no stops everything", async () => {
  const s = signedUp(3);
  const w = world({ leads: [s.lead], rows: [s.row], settings: { dm_after_signup: true } });
  const out = await skipStep("glowlab", "guidance_1", { name: "Luca" }, { deps: w.deps, now: NOW });
  assert.equal(out.next, null);
  assert.deepEqual(out.steps_done.map((x) => [x.step, x.skipped_at]), [["guidance_1", NOW.toISOString()]]);
  await rejects(skipStep("glowlab", "guidance_1", null, { deps: w.deps, now: NOW }), 409, /skipped/);
  await rejects(skipStep("glowlab", "nonsense", null, { deps: w.deps, now: NOW }), 400);

  const no = await markDeclined("glowlab", true, null, { deps: w.deps, now: NOW });
  assert.equal(no.dm_declined_at, NOW.toISOString());
  const page = await signedUpRows([await w.db.lead("glowlab")], { deps: w.deps, now: at("2027-01-18T10:00:00Z") });
  assert.equal(page.leads[0].next, null);
  assert.match(page.leads[0].nothing_due, /asked us to stop/);
  assert.equal((await markDeclined("glowlab", false, null, { deps: w.deps })).dm_declined_at, null);
});

test("the Signed up tab shows each brand's day, access end, progress and one next step", async () => {
  const a = signedUp(16, { campaigns_created: 1, creators_applied: 3 });
  const b = signedUp(3, {}, { handle: "other", id: 42, converted_user_id: "u-2", converted_match: "domain", brand_name: "Other" });
  b.row.user_id = "u-2";
  const unknown = LEAD({ handle: "nouser", id: 43, converted_at: daysAgo(4), converted_match: "email", converted_user_id: null });
  const w = world({ leads: [a.lead, b.lead, unknown], rows: [a.row, b.row], settings: { dm_after_signup: true }, steps: [{ lead_id: 41, step: "checkin", text: "Drafted.", language: "en", drafted_at: daysAgo(0) }] });
  const page = await signedUpRows([a.lead, b.lead, unknown], { deps: w.deps, now: NOW });
  assert.equal(page.note, null);
  const [first, second, third] = page.leads;
  assert.deepEqual([first.day, first.plan_label, first.next.step, first.next.text, first.access_until_known], [16, "Complimentary access", "checkin", "Drafted.", true]);
  assert.equal(first.access_until, new Date(NOW.getTime() + 14 * DAY).toISOString());
  assert.equal(progressLine(first.progress), "Shopify store connected · 1 campaign created, 0 live · 3 creators applied · 0 accepted · 0 sample orders · 0 sales");
  assert.equal(dayLine(first), "Day 16 since sign-up · access ends 27 Jan");
  assert.deepEqual([second.day, second.next.step, second.next.text], [3, "guidance_1", ""]);
  assert.equal(third.progress, null);
  assert.equal(third.next, null);
  assert.equal(progressLine(null), "Their account has not been read yet.");
  // The account of a link made on dev is read on dev; the others on production.
  const dev = signedUp(3, {}, { dm_invite_target: "dev" });
  const wd = world({ leads: [dev.lead], rows: [dev.row], settings: { dm_after_signup: true } });
  await signedUpRows([dev.lead], { deps: wd.deps, now: NOW });
  assert.deepEqual(wd.calls[0], ["progress", ["u-1"], "dev"]);
  assert.deepEqual(w.calls[0], ["progress", ["u-1", "u-2"], "prod"]);
});

test("with the steps switched off the brands are listed and no step is offered; an unreadable app shows the last numbers", async () => {
  const s = signedUp(3);
  const off = world({ leads: [s.lead], rows: [s.row] });
  const page = await signedUpRows([s.lead], { deps: off.deps, now: NOW });
  assert.equal(page.leads[0].next, null);
  assert.equal(page.leads[0].nothing_due, "After sign-up steps are switched off.");
  assert.equal(page.leads[0].progress.store_connected, true);

  const kept = { ...s.lead, dm_progress: { ...s.progress, creators_applied: 2, read_at: daysAgo(1) } };
  const down = world({ leads: [kept], settings: { dm_after_signup: true } });
  down.deps.progress = async () => { throw new Error("connection refused"); };
  const stale = await signedUpRows([kept], { deps: down.deps, now: NOW });
  assert.match(stale.note, /could not be read just now/);
  assert.deepEqual([stale.leads[0].progress.creators_applied, stale.leads[0].progress_live], [2, false]);
});

// ---- F. results ----

test("the board's funnel, in total and by the week of the first DM", () => {
  const rows = [
    { dm_sent_at: "2027-01-04T10:00:00Z", dm_state: "replied", dm_invite_created_at: "x", dm_invite_opened_at: "x", converted_at: "x", converted_match: "invite", dm_call_offered_at: "x", dm_call_booked_at: "x", dm_progress: { first_campaign_at: "x", plan: "paying" } },
    { dm_sent_at: "2027-01-05T10:00:00Z", dm_state: "replied", dm_invite_created_at: "x", dm_invite_open_count: 0 },
    { dm_sent_at: "2027-01-10T23:59:59Z", dm_state: "sent", converted_at: "x", converted_match: "domain", dm_progress: { first_campaign_at: null, plan: "free" } },
    { dm_sent_at: "2027-01-11T00:00:00Z", dm_state: "sent" },
    { dm_sent_at: null, dm_state: "drafted" },
  ];
  const out = pillarResults(rows);
  assert.deepEqual(out.total, {
    sent: 4, replies: 2, linksMade: 2, linksOpened: 1, signedUp: 2, signedUpByLink: 1, signedUpOtherWay: 1, firstCampaignLive: 1,
    callsOffered: 1, callsBooked: 1, paying: 1,
    replyRate: 50, linkOpenRate: 50, linkSignUpRate: 50, signUpRate: 50, campaignRate: 50, callBookedRate: 100, payingRate: 50,
  });
  assert.deepEqual(out.byWeek.map((w) => [w.key, w.label, w.sent]), [["2027-01-11", "Week of 2027-01-11", 1], ["2027-01-04", "Week of 2027-01-04", 3]]);
});

test("a rate with nothing to divide by is null, and the page shows a dash", () => {
  const empty = pillarResults([]);
  assert.equal(empty.total.sent, 0);
  for (const rate of ["replyRate", "linkOpenRate", "linkSignUpRate", "signUpRate", "campaignRate", "callBookedRate", "payingRate"]) {
    assert.equal(empty.total[rate], null, rate);
  }
  assert.deepEqual(empty.byWeek, []);
  const quiet = pillarResults([{ dm_sent_at: "2027-01-04T10:00:00Z", dm_state: "sent" }]).total;
  assert.deepEqual([quiet.replyRate, quiet.signUpRate], [0, 0], "a real zero is a zero");
  assert.deepEqual([quiet.linkOpenRate, quiet.callBookedRate, quiet.payingRate, quiet.campaignRate], [null, null, null, null]);
  assert.equal(share(1, 0), null);
  assert.equal(share(1, 3), 33.3);
  assert.equal(pillarCell(quiet, PILLAR_COLUMNS.find((c) => c.key === "paying")), "0 (–)");
  assert.equal(pillarCell(quiet, PILLAR_COLUMNS.find((c) => c.key === "replies")), "0 (0%)");
  assert.equal(pillarCell(quiet, PILLAR_COLUMNS.find((c) => c.key === "sent")), "1");
  assert.deepEqual(PILLAR_COLUMNS.map((c) => c.label), ["First DMs", "Replies", "Links made", "Links opened", "Signed up by link",
    "Signed up another way", "First campaign live", "Calls offered", "Calls booked", "Paying"]);
});

// ---- G. the run ----

test("with both settings off the run does nothing and says so", async () => {
  const s = signedUp(3);
  const w = world({ leads: [{ ...s.lead, dm_invite_url: "u", dm_invite_status: "live" }], rows: [s.row] });
  const out = await runAfter({ deps: w.deps, now: NOW });
  assert.deepEqual(out, { off: true, note: BOTH_OFF });
  assert.match(out.note, /both switched off, so nothing was done/);
  assert.deepEqual(w.calls, []);
  assert.deepEqual(w.asked, []);
  assert.deepEqual(w.db.writes, []);
});

test("each setting runs its own half", async () => {
  const s = signedUp(3);
  const lead = { ...s.lead, dm_invite_url: "u", dm_invite_status: "live" };
  const links = world({ leads: [lead], rows: [s.row], settings: { dm_private_invites: true } });
  const a = await runAfter({ deps: links.deps, now: NOW });
  assert.equal(a.invites.checked, 1);
  assert.deepEqual(a.steps, { off: true });
  assert.deepEqual(links.asked, []);
  assert.equal(links.calls.some((c) => c[0] === "progress" || c[0] === "conversions"), false);

  const steps = world({ leads: [lead], rows: [s.row], settings: { dm_after_signup: true } });
  const b = await runAfter({ deps: steps.deps, now: NOW });
  assert.deepEqual(b.invites, { off: true });
  assert.equal(steps.calls.some((c) => c[0] === "get"), false);
  assert.deepEqual(b.steps.drafted, [{ handle: "glowlab", step: "guidance_1" }]);
  assert.equal((await steps.db.lead("glowlab")).dm_progress.plan, "complimentary");
  assert.equal(steps.calls.filter((c) => c[0] === "conversions").length, 1);
});

test("the run writes a few messages, inside the day's AI number, and never one already written", async () => {
  const brands = Array.from({ length: 9 }, (_, i) => {
    const s = signedUp(3, {}, { handle: `brand${i}`, id: 100 + i, converted_user_id: `u-${i}`, brand_name: "Glow Lab" });
    return { lead: s.lead, row: { ...s.row, user_id: `u-${i}` } };
  });
  const w = world({
    leads: brands.map((b) => b.lead), rows: brands.map((b) => b.row), settings: { dm_after_signup: true },
    steps: [{ lead_id: 100, step: "guidance_1", text: "Already written." }],
  });
  const out = await prepareSteps({ deps: w.deps, now: NOW });
  assert.equal(out.checked, 9);
  assert.equal(out.due.length, 9);
  assert.equal(out.drafted.length, STEP_DRAFTS_PER_RUN);
  assert.equal(w.asked.length, 6);
  assert.equal(out.drafted.some((d) => d.handle === "brand0"), false);
  assert.ok(out.spentToday > 0);

  const capped = world({ leads: brands.map((b) => b.lead), rows: brands.map((b) => b.row), settings: { dm_after_signup: true, dm_after_ai_usd_per_day: 0.005 } });
  const few = await prepareSteps({ deps: capped.deps, now: NOW });
  assert.equal(few.drafted.length, 2, "0.003 a draft: the third would start over the day's number");
  assert.match(few.note, /budget/);

  // Paying and ended brands are counted, not written to.
  const paying = signedUp(10, { account_id: "stripe_growth_monthly", sub_stripe_status: "active", sub_status: "ACTIVE", paid_since: daysAgo(1) });
  const ended = signedUp(40, {}, { handle: "ended", id: 2, converted_user_id: "u-e" });
  const o = world({ leads: [paying.lead, ended.lead], rows: [paying.row, { ...ended.row, user_id: "u-e" }], settings: { dm_after_signup: true } });
  const quiet = await prepareSteps({ deps: o.deps, now: NOW });
  assert.deepEqual([quiet.outcomes, quiet.due, o.asked.length], [{ paying: 1, ended: 1 }, [], 0]);
});

test("a dry run lists what is due, asks Claude nothing and writes nothing", async () => {
  const s = signedUp(3);
  const w = world({ leads: [{ ...s.lead, dm_invite_url: "u", dm_invite_status: "live" }], rows: [s.row], settings: { dm_after_signup: true, dm_private_invites: true } });
  const out = await runAfter({ deps: w.deps, now: NOW, dryRun: true });
  assert.equal(out.dryRun, true);
  assert.deepEqual(out.steps.due, [{ handle: "glowlab", step: "guidance_1", drafted: false }]);
  assert.deepEqual(out.steps.drafted, []);
  assert.deepEqual(out.conversions, { skipped: true });
  assert.deepEqual(w.asked, []);
  assert.deepEqual(w.db.writes, []);
});

test("when the app's numbers cannot be read the run says so and writes nothing", async () => {
  const s = signedUp(3);
  const w = world({ leads: [s.lead], settings: { dm_after_signup: true } });
  w.deps.progress = async () => { throw new Error("connection refused"); };
  const out = await runAfter({ deps: w.deps, now: NOW });
  assert.match(out.steps.note, /could not be read/);
  assert.deepEqual(w.asked, []);
  assert.deepEqual(w.db.writes, []);
});

test("the results keep what each sign-up went on to do", async () => {
  const s = signedUp(3, { ...live(1) });
  const w = world({ leads: [s.lead, LEAD({ handle: "nouser", id: 9, converted_at: daysAgo(2), converted_user_id: null })], rows: [s.row] });
  const out = await refreshProgress({ deps: w.deps, now: NOW });
  assert.deepEqual(out, { checked: 2, kept: 1 });
  const kept = await w.db.lead("glowlab");
  assert.equal(kept.dm_progress.first_campaign_at, daysAgo(1));
  assert.equal(pillarResults([kept]).total.firstCampaignLive, 1);
});
