import { test } from "node:test";
import { creatorAcquisitionLink } from "../lib/outreach-links.js";
import assert from "node:assert/strict";
import { SEQUENCES, ACQUISITION_SEQUENCE, PARTNER_SEQUENCE, LANES, compose, nextDue, choosePartnerLane } from "../lib/direct-outreach.js";
import {
  VERTICALS, TOTAL, WEIGHTS, SEARCHES, DEFAULTS, LIMITS, QUALIFY_AT, PRIORITY_AT,
  cellShare, nextSearch, verdict, creatorProblem, outboxRow, pickBrands, brandLines,
  roomToday, chooseCreators, settingProblem, kpiRow, lastPostWords, brandsFor,
} from "../lib/creator-acquisition.js";
import { kpiCell, KPI_COLUMNS, runSummary, acquisitionCostLine } from "../../src/components/gtm/creatorAcquisition.js";

// "Automated Creator Outreach: Campaign Brief" (Federico, 15 Dec 2026): UGC
// creators and micro-influencers in the UK and the US, eight verticals,
// scored out of 100 (70 qualifies), three emails over eight days.

const candidate = {
  id: "22222222-2222-4222-8222-222222222222", handle: "glow.by.amy", platform: "instagram", country: "UK",
  email: "amy@glowbyamy.co.uk", first_name: "Amy", vertical: "beauty", creator_type: "ugc", score: 81, evidence: "UGC for a skincare brand",
};
const BRANDS = ["Glow Lab", "Dew Skin", "Petal & Co"];
const row = (extra = {}) => ({ ...outboxRow({ ...candidate, ...extra.candidate }, BRANDS), id: "o1", step: 0, thread: [], unsub_token: "a".repeat(32), ...extra });

// ---- the three emails, in the brief's words ----

test("three emails on days 1, 4 and 8", () => {
  const steps = SEQUENCES[ACQUISITION_SEQUENCE].steps;
  assert.equal(steps.length, 3);
  let dayNo = 1;
  assert.deepEqual(steps.map((s) => (dayNo += s.afterDays)), [1, 4, 8]);
  assert.equal(nextDue(ACQUISITION_SEQUENCE, 2, new Date("2027-01-25T09:40:00Z")), null);
});

test("email 1 is the brief's introduction, with their category and their link", () => {
  const got = compose(row(), 0);
  assert.equal(got.problem, undefined);
  assert.equal(got.subject, "Paid partnerships with beauty and skincare brands");
  assert.ok(got.text.startsWith("Hey Amy,\n\nWe came across your content and thought Linkable could be particularly relevant to you."));
  assert.ok(got.text.includes("We've built a platform that helps creators discover relevant beauty and skincare brands, reach their decision-makers directly and send personalised pitches to secure more paid partnerships."));
  assert.ok(got.text.includes("It's free to get started!"));
  assert.ok(got.text.includes("Would you be interested in giving it a try?\nhttps://www.linkable.link/creators?utm_source=outreach&utm_medium=email&utm_campaign=creator_acquisition&utm_content=beauty_uk"));
  assert.ok(got.text.includes("Best,\nThe Linkable Team"));
});

test("email 2 names three brands and email 3 is about time, both in the brief's words", () => {
  const two = compose(row({ step: 1 }), 1);
  assert.equal(two.problem, undefined);
  assert.ok(two.text.includes("Given your focus on beauty and skincare, we thought these brands could be particularly relevant to you:\n\n• Glow Lab\n• Dew Skin\n• Petal & Co"));
  assert.ok(two.text.includes("With Linkable, you can reach their decision-makers and send personalised pitches directly, without spending hours researching contact details."));
  assert.ok(two.text.includes("You can start pitching brands for free."));
  const three = compose(row({ step: 2 }), 2);
  assert.equal(three.problem, undefined);
  assert.ok(three.text.includes("Finding relevant brands, researching contacts, writing pitches and following up can take hours every week."));
  assert.ok(three.text.includes("You can give it a try here:\nhttps://www.linkable.link/creators?utm_source=outreach&utm_medium=email&utm_campaign=creator_acquisition&utm_content=beauty_uk"));
});

test("no email states a price, a plan limit or a gift, and every one says how to stop", () => {
  for (const i of [0, 1, 2]) {
    const { text } = compose(row({ step: i }), i);
    assert.doesNotMatch(text, /\$|£|€|per month|a month|ten pitches|10 pitches|pitch pro|gift|discount|% off/i);
    assert.match(text, /Reply 'no thanks' and we won't write to you again\.$/);
  }
});

test("a creator with no usable first name is greeted without one; pets read as pet brands", () => {
  const got = compose(row({ candidate: { first_name: null, vertical: "pets" } }), 0);
  assert.ok(got.text.startsWith("Hey,\n\n"));
  assert.equal(got.subject, "Paid partnerships with pet brands");
  assert.ok(compose(row({ candidate: { vertical: "pets" }, step: 1 }), 1).text.includes("Given your focus on pets,"));
});

test("the link is the website's creators page, marked as this campaign with their vertical and country", () => {
  const url = new URL(creatorAcquisitionLink(candidate));
  assert.equal(url.origin + url.pathname, "https://www.linkable.link/creators");
  assert.equal(url.searchParams.get("utm_campaign"), "creator_acquisition");
  assert.equal(url.searchParams.get("utm_content"), "beauty_uk");
  assert.equal(url.searchParams.get("email"), null);
});

test("somebody enrolled with the old sign-up link gets the website in their next email", () => {
  const old = row({ step: 1 });
  old.variables.link = "https://app.linkable.link/auth/creator/sign-up?utm_source=outreach&email=amy%40glowbyamy.co.uk";
  const { text } = compose(old, 1);
  assert.doesNotMatch(text, /app\.linkable\.link/);
  assert.ok(text.includes("https://www.linkable.link/creators?"));
});

// ---- who and how many ----

test("the verticals add up to the brief's 5,000 and the 500 keep the proportions", () => {
  assert.equal(Object.values(VERTICALS).reduce((a, v) => a + v.share, 0), TOTAL);
  assert.equal(cellShare("beauty", 500), 50);
  assert.equal(cellShare("wellness", 500), 38);
  assert.equal(cellShare("pets", 500), 25);
  assert.equal(cellShare("beauty", 5000), 500);
  assert.equal(DEFAULTS.acquisition_target, 500);
});

test("the next search is for the vertical and country furthest behind its share", () => {
  const first = nextSearch({}, { have: {}, waiting: {} }, 500);
  assert.ok(first.vertical in VERTICALS);
  // Everything full but fitness in the US.
  const have = {};
  for (const v of Object.keys(VERTICALS)) for (const c of ["UK", "US"]) have[`${v}:${c}`] = cellShare(v, 500);
  have["fitness:US"] = 3;
  const pick = nextSearch({}, { have, waiting: {} }, 500);
  assert.equal(pick.vertical, "fitness");
  assert.equal(pick.country, "US");
  have["fitness:US"] = 25;
  assert.equal(nextSearch({}, { have, waiting: {} }, 500), null);
});

test("a high priority keyword runs twice as often, and platforms take turns", () => {
  const counts = { have: {}, waiting: {} };
  const state = {};
  const seen = {};
  for (let i = 0; i < 26; i++) {
    const pick = nextSearch(state, counts, 500);
    state[pick.key] = pick.runs + 1;
    seen[pick.text] = (seen[pick.text] || 0) + 1;
  }
  const high = SEARCHES.find((s) => s.priority === "high").text;
  const medium = SEARCHES.find((s) => s.priority === "medium").text;
  assert.ok(seen[high] >= 2 * seen[medium], `${seen[high]} against ${seen[medium]}`);
});

// ---- the score ----

test("the brief's example scores 81 and qualifies", () => {
  const out = { content: 80, experience: 80, intent: 90, engagement: 60, consistency: 80, vertical: "beauty", creator_type: "ugc" };
  const v = verdict(out, { engagement: 0.4 });
  assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b, 0), 100);
  assert.equal(v.total, 81);
  assert.equal(v.qualified, true);
  assert.equal(v.priority, false);
});

test("under 70 is left out, 85 is high priority, and no vertical is left out", () => {
  const base = { content: 70, experience: 70, intent: 70, engagement: 60, consistency: 60, vertical: "food", creator_type: "creator" };
  assert.equal(verdict(base).total, 68);
  assert.match(verdict(base).why, /under 70/);
  assert.equal(QUALIFY_AT, 70);
  const top = verdict({ ...base, content: 90, experience: 90, intent: 90, consistency: 90 });
  assert.equal(top.priority, true);
  assert.ok(top.total >= PRIORITY_AT);
  assert.match(verdict({ ...base, content: 90, experience: 90, intent: 90, vertical: "none" }).why, /eight verticals/);
});

test("the 1% engagement minimum is for influencers, not for UGC creators", () => {
  const good = { content: 85, experience: 80, intent: 80, engagement: 60, consistency: 80, vertical: "fashion" };
  assert.match(verdict({ ...good, creator_type: "influencer" }, { engagement: 0.6 }).why, /under 1%/);
  assert.equal(verdict({ ...good, creator_type: "ugc" }, { engagement: 0.6 }).qualified, true);
  assert.equal(verdict({ ...good, creator_type: "influencer" }, { engagement: 2.1 }).qualified, true);
});

test("a profile needs a confirmed address, a recent post and 1,000 to 100,000 followers", () => {
  const now = new Date("2027-01-20T10:00:00Z");
  const ok = { email: "a@b.co", emailStatus: "valid", lastPostAt: "2027-01-10T00:00:00Z", followers: 12000 };
  assert.equal(creatorProblem(ok, now), "");
  assert.match(creatorProblem({ ...ok, emailStatus: "risky" }, now), /confirmed/);
  assert.match(creatorProblem({ ...ok, lastPostAt: "2026-11-01T00:00:00Z" }, now), /30 days/);
  assert.match(creatorProblem({ ...ok, followers: 250000 }, now), /1,000 to 100,000/);
});

// ---- brands and enrolling ----

test("three different brands are picked, and fewer than three means none", () => {
  const rows = ["A", "B", "b", "C", "D", "E"].map((name) => ({ name }));
  const picked = pickBrands(rows, () => 0);
  assert.deepEqual(picked, ["A", "B", "C"]);
  assert.equal(new Set(pickBrands(rows, Math.random)).size, 3);
  assert.equal(pickBrands([{ name: "A" }, { name: "a" }, { name: "B" }]), null);
  assert.equal(brandLines(["A", "B", "C"]), "• A\n• B\n• C");
});

test("the row for the sender carries what the brief personalises on", () => {
  const r = outboxRow(candidate, BRANDS);
  assert.equal(r.sequence, ACQUISITION_SEQUENCE);
  assert.equal(r.audience, "creator");
  assert.equal(r.variables.signature, "The Linkable Team");
  assert.equal(r.variables.vertical, "beauty");
  assert.equal(r.variables.creatorType, "ugc");
  assert.equal(r.variables.country, "UK");
  assert.equal(r.variables.acquisitionCandidate, candidate.id);
});

test("best score first, inside each vertical's share for each country", () => {
  const people = [
    { id: 1, score: 90, vertical: "pets", country: "UK" }, { id: 2, score: 88, vertical: "pets", country: "UK" },
    { id: 3, score: 75, vertical: "beauty", country: "US" }, { id: 4, score: 72, vertical: "pets", country: "US" },
  ];
  // Pets in the UK has one place left of its 25.
  const chosen = chooseCreators(people, { "pets:UK": 24 }, 10, 500);
  assert.deepEqual(chosen.map((c) => c.id), [1, 3, 4]);
  assert.equal(chooseCreators(people, {}, 2, 500).length, 2);
});

test("the day's number, never past the target, and nothing at the weekend", () => {
  const monday = new Date("2027-01-18T10:00:00Z");
  assert.equal(roomToday({ enrolledEver: 0, enrolledToday: 0, dailyMost: 25, target: 500, now: monday }), 25);
  assert.equal(roomToday({ enrolledEver: 490, enrolledToday: 5, dailyMost: 25, target: 500, now: monday }), 10);
  assert.equal(roomToday({ enrolledEver: 100, enrolledToday: 25, dailyMost: 25, target: 500, now: monday }), 0);
  assert.equal(roomToday({ enrolledEver: 0, enrolledToday: 0, dailyMost: 25, target: 500, now: new Date("2027-01-17T10:00:00Z") }), 0);
});

test("settings: switches are on or off, numbers stay inside their limits", () => {
  assert.equal(settingProblem("acquisition_pipeline", true), "");
  assert.notEqual(settingProblem("acquisition_pipeline", 1), "");
  assert.equal(settingProblem("acquisition_target", 5000), "");
  assert.match(settingProblem("acquisition_target", 5001), /1 to 5,000/);
  assert.notEqual(settingProblem("acquisition_daily_new", LIMITS.acquisition_daily_new + 1), "");
  assert.notEqual(settingProblem("nothing", 1), "");
  assert.equal(DEFAULTS.acquisition_pipeline, false);
  assert.equal(DEFAULTS.acquisition_auto_send, false);
});

// ---- its own lane in the sender ----

test("these emails go in rounds of their own, apart from partners and everyone else", () => {
  assert.equal(LANES.acquisition.sequence, ACQUISITION_SEQUENCE);
  assert.equal(LANES.partner.sequence, PARTNER_SEQUENCE);
  assert.notEqual(LANES.acquisition.key, LANES.partner.key);
  const rows = [...Array(50)].map((_, i) => ({ id: i, step: i < 10 ? 1 : 0 }));
  const first = choosePartnerLane(rows, { sent_today: 0, started_today: 0 }, new Date("2027-01-18T09:40:00Z"), 40, LANES.acquisition);
  // Follow-ups first, then a quarter of the day's 30 new creators.
  assert.equal(first.chosen.filter((r) => r.step > 0).length, 10);
  assert.equal(first.chosen.filter((r) => r.step === 0).length, 8);
});

// ---- the tracking table ----

test("a line of the tracking table: rates are of the creators written to", () => {
  const people = [
    { reached: true, delivered: true, clicked: true, signed_up: true, pitched: true, pitches: 4, pro: true, mrr: 19 },
    { reached: true, delivered: true, clicked: false, signed_up: false },
    { reached: true, delivered: false },
    { reached: false },
  ];
  const r = kpiRow("Beauty & Skincare", people);
  assert.equal(r.qualified, 4);
  assert.equal(r.written, 3);
  assert.equal(r.delivery_rate, 66.7);
  assert.equal(r.click_rate, 50);
  assert.equal(r.registration_rate, 50);
  assert.equal(r.first_pitch, 1);
  assert.equal(r.pitches_per_creator, 4);
  assert.equal(r.pro, 1);
  assert.equal(r.mrr, 19);
  const empty = kpiRow("Pets", []);
  assert.equal(empty.delivery_rate, null);
  assert.equal(kpiCell(empty, KPI_COLUMNS.find((c) => c.key === "delivery_rate")), "–");
  assert.equal(kpiCell(r, KPI_COLUMNS.find((c) => c.key === "delivery_rate")), "66.7%");
});

test("the notice after a run and the cost line read as sentences", () => {
  assert.equal(runSummary({ find: { found: 40 }, enrich: { looked: 15 }, qualify: { read: 12, qualified: 5 }, credits_today: 3.5 }),
    "40 found, 15 profiles read, 5 of 12 qualified. 3.50 credits used today.");
  assert.match(runSummary({ full: true }), /has been reached/);
  assert.match(acquisitionCostLine({ credits: 10, ai_usd: 1.5, total: null }), /Set the credit rate/);
  assert.match(acquisitionCostLine({ credits: 10, ai_usd: 1.5, total: 61.5, per_pro: 30.75 }), /\$30\.75 per paying creator/);
});

test("the last post is given to the scorer as days ago, so it needs no calendar", () => {
  const now = new Date("2027-01-20T10:00:00Z");
  assert.equal(lastPostWords("2027-01-20T08:00:00Z", now), "today");
  assert.equal(lastPostWords("2027-01-19T08:00:00Z", now), "1 day ago");
  assert.equal(lastPostWords("2027-01-08T10:00:00Z", now), "12 days ago");
  assert.equal(lastPostWords(null, now), "unknown");
});

test("brands are read with the blank 'removed by', which is how a live brand is stored", async () => {
  let sql = "";
  const rows = await brandsFor("beauty", "UK", async (text, params) => { sql = text; return { rows: [{ name: "A", country: params[1] }] }; });
  assert.equal(rows[0].country, "GB");
  assert.doesNotMatch(sql, /removed_by is null/);
  assert.match(sql, /coalesce\(removed_by, ''\) = ''/);
});
