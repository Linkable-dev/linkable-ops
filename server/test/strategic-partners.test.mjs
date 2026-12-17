import { test } from "node:test";
import assert from "node:assert/strict";
import { SEQUENCES, PARTNER_SEQUENCE, compose, nextDue } from "../lib/direct-outreach.js";
import {
  nextSearch, SEARCHES, SEGMENTS, WEIGHTS, WEEKLY, GOALS, DEFAULTS, SENDER, BRAND_COPY,
  topicProblem, cleanTopic, firstNameFrom, verdict, profileProblem, outboxRow, settingProblem,
  roomToday, choosePartners, brandSource, brandPicksProblem, brandBlock,
} from "../lib/strategic-partners.js";
import {
  PARTNER_INVITE_LINK, partnerLinkProblem, withPartnerInvite, answerMessage, answerProblem, knownFor, known, isPartner,
} from "../lib/outreach-answers.js";
import { buildFilters, enrichProfile } from "../lib/influencers-club.js";

// "Pillar 1: Creator Partners" (Federico, 16 Dec 2026): people who teach or
// lead other creators are offered three months of Pitch Pro in four emails
// over 21 days, and a yes gets a private invitation link.

const candidate = {
  id: "11111111-1111-4111-8111-111111111111", handle: "ugc.coach", country: "UK", email: "maya@example.com",
  first_name: "Maya", topic: "pitching brands as a UGC creator", segment: "coach",
};
const BRANDS2 = "Glow Lab\nA skincare brand asking for UGC creators in the UK. A before and after routine video would show the product working.";
const BRANDS3 = "Trail Foods\nA snack brand open to gifted collaborations. A what I pack for a hike video fits how they sell.";
const row = (extra = {}) => {
  const r = outboxRow(candidate);
  return {
    ...r, id: "o1", step: 0, thread: [], unsub_token: "a".repeat(32), ...extra,
    variables: {
      ...r.variables,
      subject2: BRAND_COPY.calls[2].subject, intro2: BRAND_COPY.calls[2].intro, brands2: BRANDS2,
      subject3: BRAND_COPY.calls[3].subject, intro3: BRAND_COPY.calls[3].intro, brands3: BRANDS3,
      ...(extra.variables || {}),
    },
  };
};

// ---- the four emails, in the plan's words ----

test("four emails on days 1, 5, 12 and 21", () => {
  const steps = SEQUENCES[PARTNER_SEQUENCE].steps;
  assert.equal(steps.length, 4);
  let dayNo = 1;
  assert.deepEqual(steps.map((s) => (dayNo += s.afterDays)), [1, 5, 12, 21]);
  assert.equal(nextDue(PARTNER_SEQUENCE, 3, new Date("2027-01-25T09:10:00Z")), null);
});

test("email 1 is the plan's invitation, word for word", () => {
  const out = compose(row(), 0);
  assert.equal(out.subject, "A gift from Linkable");
  assert.equal(out.text, [
    "Hey Maya,",
    "We came across your content on pitching brands as a UGC creator and really liked how you're helping creators secure more brand partnerships.",
    "We've built Linkable to help creators discover relevant brands worldwide, reach their decision-makers directly and send personalised pitches.",
    "We'd love to gift you three months of Pitch Pro, with absolutely no strings attached or expectation of content in return.",
    "Would you be interested in trying it out?",
    "Best,\nThe Linkable Team",
    "Not interested? Reply 'no thanks' and we won't write to you again.",
  ].join("\n\n"));
});

test("emails 2 and 3 carry their own subject and three brands; email 4 is the final invitation", () => {
  const r = row({ subject: "A gift from Linkable" });
  const two = compose(r, 1);
  assert.equal(two.subject, "3 brands currently looking for creators");
  assert.ok(two.text.includes("We thought we'd share a few brands currently looking to work with creators that could be particularly relevant to you and your community.\n\nGlow Lab\n"));
  assert.ok(two.text.includes("We'd love to give you complimentary access so you can explore these opportunities yourself.\n\nWould you be interested?\n\nBest,\nThe Linkable Team"));
  const three = compose(r, 2);
  assert.equal(three.subject, "3 more brands worth pitching");
  assert.ok(three.text.includes("Trail Foods\n"));
  assert.ok(three.text.includes("One way to stand out when pitching is to lead with a specific content idea and explain how it could benefit the brand, rather than simply introducing yourself."));
  assert.ok(three.text.includes("Our invitation to try Pitch Pro for three months remains open if you'd like to explore it."));
  const four = compose(r, 3);
  assert.equal(four.subject, "Your invitation to Pitch Pro");
  assert.ok(four.text.includes("Just wanted to follow up one final time on our invitation."));
  assert.ok(four.text.includes("There's absolutely no commitment or expectation of anything in return.\n\nWould you like us to set you up?"));
});

test("no email mentions the affiliate side, the extension or a link", () => {
  const r = row({ subject: "A gift from Linkable" });
  for (let i = 0; i < 4; i++) {
    const text = compose(r, i).text;
    assert.ok(!/affiliate|commission|12 months|twelve months|extend|https?:\/\//i.test(text), `email ${i + 1}`);
  }
});

test("an email with no brands written yet cannot be composed, so it has to wait", () => {
  const bare = { ...outboxRow(candidate), step: 1, thread: [], subject: "A gift from Linkable" };
  assert.match(compose(bare, 1).problem, /subject2|intro2|brands2/);
  assert.equal(compose(bare, 3).problem, undefined);
  assert.equal(outboxRow({ ...candidate, first_name: null }).variables.greeting, "Hey,");
  assert.equal(SENDER.signature, "The Linkable Team");
});

test("when no calls are live the wording does not say brands are looking", () => {
  assert.equal(BRAND_COPY.brands[2].subject, "3 brands worth pitching");
  for (const n of [2, 3]) assert.ok(!/looking|opportunit/i.test(BRAND_COPY.brands[n].subject + BRAND_COPY.brands[n].intro));
});

// ---- who ----

test("the plan's keywords are searched, high priority twice as often, UK and US apart", () => {
  assert.equal(SEARCHES.length, 14);
  assert.equal(SEARCHES.filter((s) => s.priority === "high").length, 10);
  assert.deepEqual(nextSearch({}), { key: "0:UK:instagram", text: "Creator educator", bio: SEARCHES[0].bio, country: "UK", platform: "instagram", runs: 0, weight: 0 });
  for (const s of SEARCHES) assert.ok(s.bio.length >= 3 && s.bio.every((w) => w === w.toLowerCase() && w.length >= 5), s.text);
  // Each platform in turn, then the other country.
  assert.equal(nextSearch({ "0:UK:instagram": 1 }).key, "0:UK:tiktok");
  assert.equal(nextSearch({ "0:UK:instagram": 1, "0:UK:tiktok": 1 }).key, "0:UK:youtube");
  assert.equal(nextSearch({ "0:UK:instagram": 1, "0:UK:tiktok": 1, "0:UK:youtube": 1 }).key, "0:US:instagram");
  // Every high keyword twice everywhere: the mediums get their first turn.
  const once = {};
  SEARCHES.forEach((s, i) => {
    if (s.priority !== "high") return;
    for (const c of ["UK", "US"]) for (const p of ["instagram", "tiktok", "youtube"]) once[`${i}:${c}:${p}`] = 2;
  });
  assert.equal(nextSearch(once).text, "Creator course");
  for (const s of SEARCHES) assert.ok(s.text.length >= 3 && s.text.length <= 150, s.text);
});

test("the weights are the plan's and 80 qualifies, 90 goes first", () => {
  assert.deepEqual(WEIGHTS, { audience: 35, authority: 25, alignment: 20, engagement: 10, distribution: 10 });
  const good = { audience: 90, authority: 80, alignment: 85, engagement: 60, distribution: 70, segment: "coach", topic: "pitching brands as a UGC creator" };
  const v = verdict(good, { engagement: 2.4 });
  assert.equal(v.total, 82); // 31.5 + 20 + 17 + 6 + 7
  assert.deepEqual([v.qualified, v.priority, v.segment], [true, false, "coach"]);
  assert.equal(verdict({ ...good, audience: 100, authority: 95, alignment: 95 }, {}).priority, true);
  assert.equal(verdict({ ...good, audience: 80 }, {}).qualified, false); // 78
  // A page on the web has no engagement rate: the other four make the hundred.
  const page = { ...good, audience: 90, authority: 65, alignment: 95, engagement: 50, distribution: 60 };
  assert.equal(verdict(page, {}).total, 78);
  assert.equal(verdict(page, { platform: "web" }).total, 81);
  assert.equal(verdict(page, { platform: "web" }).qualified, true);
  // On the web the bar is 70; a social profile still needs 80.
  const fair = { ...good, audience: 75, authority: 70, alignment: 80, engagement: 50, distribution: 60 };
  assert.equal(verdict(fair, { platform: "web" }).total, 73);
  assert.equal(verdict(fair, { platform: "web" }).qualified, true);
  assert.equal(verdict(fair, {}).qualified, false);
  assert.equal(verdict({ ...fair, audience: 60 }, { platform: "web" }).qualified, false); // 67
  assert.equal(verdict({ ...good, segment: "none" }, {}).qualified, false);
  assert.equal(verdict({ ...good, topic: "Brand deals!" }, {}).qualified, false);
  assert.equal(verdict({ ...good, audience: 900 }, {}).qualified, false); // not a score
});

test("under 1% engagement leaves out a social account, not a community or a course", () => {
  const good = { audience: 95, authority: 90, alignment: 90, engagement: 40, distribution: 90, topic: "landing paid brand deals" };
  assert.equal(verdict({ ...good, segment: "educator" }, { engagement: 0.4 }).qualified, false);
  assert.equal(verdict({ ...good, segment: "community" }, { engagement: 0.4 }).qualified, true);
  assert.equal(verdict({ ...good, segment: "course" }, { engagement: 0.4 }).qualified, true);
  assert.equal(verdict({ ...good, segment: "educator" }, { engagement: null }).qualified, true);
});

test("a profile needs a confirmed address and a post in the last 30 days", () => {
  const now = new Date("2027-01-31T00:00:00Z");
  const ok = { email: "a@b.com", emailStatus: "valid", lastPostAt: "2027-01-20T00:00:00Z" };
  assert.equal(profileProblem(ok, now), "");
  assert.match(profileProblem({ ...ok, lastPostAt: "2026-12-20T00:00:00Z" }, now), /30 days/);
  assert.match(profileProblem({ ...ok, emailStatus: "unknown" }, now), /confirmed/);
  assert.match(profileProblem({ ...ok, email: "" }, now), /No email/);
  assert.equal(profileProblem({ ...ok, lastPostAt: null }, now), "");
});

test("the topic must read as a plain phrase after 'your content on'", () => {
  assert.equal(topicProblem("pitching brands as a UGC creator"), "");
  assert.notEqual(topicProblem("Brand deals."), "");
  assert.notEqual(topicProblem("getting 10k brand deals fast"), "");
  assert.notEqual(topicProblem("brand deals with @glossier and more"), "");
  assert.notEqual(topicProblem("deals"), "");
  assert.equal(cleanTopic("Landing paid brand deals"), "landing paid brand deals");
  assert.equal(cleanTopic("UGC pitching for beginners"), "UGC pitching for beginners");
});

test("the greeting name must be in the profile's own name", () => {
  assert.equal(firstNameFrom("maya", "Maya Patel | UGC Coach"), "Maya");
  assert.equal(firstNameFrom("Sarah", "The Creator Club"), "");
  assert.equal(firstNameFrom("UGC", "UGC 4 You"), "");
  assert.equal(firstNameFrom("", "Maya Patel"), "");
});

// ---- how many ----

test("the weeks are 50, 75, 100, 125 and 150, shared over the days left", () => {
  assert.deepEqual(WEEKLY, [50, 75, 100, 125, 150]);
  assert.equal(WEEKLY.reduce((a, b) => a + b, 0), GOALS.reached);
  const mon = new Date("2027-01-04T08:00:00Z");
  // Nobody yet: week 1 starts today, 50 over five days.
  assert.deepEqual(roomToday({ startedAt: null, enrolledEver: 0, enrolledToday: 0, dailyMost: 30, now: mon }), { week: 1, planned: 50, room: 10 });
  // Friday of week 1 with 38 done: the last 12.
  assert.equal(roomToday({ startedAt: mon, enrolledEver: 38, enrolledToday: 0, dailyMost: 30, now: new Date("2027-01-08T08:00:00Z") }).room, 12);
  // Today's share already sent.
  assert.equal(roomToday({ startedAt: mon, enrolledEver: 10, enrolledToday: 10, dailyMost: 30, now: mon }).room, 0);
  // Week 2, Monday, week 1 fell 10 short: 125 planned, 85 to go over 5 days.
  const w2 = roomToday({ startedAt: mon, enrolledEver: 40, enrolledToday: 0, dailyMost: 30, now: new Date("2027-01-11T08:00:00Z") });
  assert.deepEqual(w2, { week: 2, planned: 125, room: 17 });
  // The day's ceiling holds, weekends send nothing, and 500 is the end.
  assert.equal(roomToday({ startedAt: mon, enrolledEver: 200, enrolledToday: 0, dailyMost: 30, now: new Date("2027-02-05T08:00:00Z") }).room, 30);
  assert.equal(roomToday({ startedAt: mon, enrolledEver: 0, enrolledToday: 0, dailyMost: 30, now: new Date("2027-01-09T08:00:00Z") }).room, 0);
  assert.equal(roomToday({ startedAt: mon, enrolledEver: 500, enrolledToday: 0, dailyMost: 30, now: new Date("2027-03-01T08:00:00Z") }).room, 0);
  assert.equal(roomToday({ startedAt: mon, enrolledEver: 495, enrolledToday: 0, dailyMost: 30, now: new Date("2027-03-05T08:00:00Z") }).room, 5);
});

test("the best score goes first, inside each kind's share and each country's half", () => {
  assert.equal(Object.values(SEGMENTS).reduce((a, s) => a + s.share, 0), 500);
  const people = [
    { id: "a", score: 84, segment: "coach", country: "UK" },
    { id: "b", score: 95, segment: "course", country: "US" },
    { id: "c", score: 90, segment: "educator", country: "UK" },
    { id: "d", score: 99, segment: "", country: "UK" },
  ];
  assert.deepEqual(choosePartners(people, { segments: {}, countries: {} }, 2).map((p) => p.id), ["b", "c"]);
  // Courses have their 50 and the UK its 250: only what still has room.
  assert.deepEqual(choosePartners(people, { segments: { course: 50 }, countries: { UK: 250 } }, 5).map((p) => p.id), []);
  assert.deepEqual(choosePartners(people, { segments: { course: 50 }, countries: {} }, 5).map((p) => p.id), ["c", "a"]);
});

test("both switches start off, and the numbers have a ceiling", () => {
  assert.equal(DEFAULTS.partner_pipeline, false);
  assert.equal(DEFAULTS.partner_auto_send, false);
  assert.equal(settingProblem("partner_pipeline", true), "");
  assert.notEqual(settingProblem("partner_pipeline", "yes"), "");
  assert.notEqual(settingProblem("partner_daily_credits", 500), "");
  assert.notEqual(settingProblem("partner_daily_new", 0), "");
  assert.notEqual(settingProblem("direct_send_paused", true), "");
});

// ---- the three brands ----

const calls = [
  { name: "Glow Lab", wants: "UGC creators in the UK", offers: "gifted product and £50" },
  { name: "Oat & Co", wants: "food creators", offers: "commission" },
  { name: "Trail Foods", wants: "outdoor creators" },
  { name: "Mono Bags", wants: "fashion creators" },
];
const worth = [{ name: "Nord Tea", category: "Food & drink" }, { name: "Loop Yoga", category: "Fitness" }, { name: "Pine Soap", category: "Beauty" }];
const pick = (number, opportunity, angle) => ({ number, opportunity, angle });
const fine = [
  pick(1, "A skincare brand asking for UGC creators in the UK, with gifted product and £50.", "A before and after routine video would show the product doing its job."),
  pick(2, "A food brand asking for food creators and paying commission.", "A week of breakfasts series gives them five posts from one shoot."),
  pick(3, "A snack brand asking for outdoor creators.", "A what I pack for a hike video fits how they already sell."),
];

test("live calls are used when three are unused, otherwise brands worth pitching", () => {
  assert.equal(brandSource(calls, worth, []).kind, "calls");
  // Email 3 never repeats email 2's brands: only one call is left, so it falls back.
  const later = brandSource(calls, worth, ["Glow Lab", "oat & co", "Trail Foods"]);
  assert.equal(later.kind, "brands");
  assert.deepEqual(later.listed.map((b) => b.name), ["Nord Tea", "Loop Yoga", "Pine Soap"]);
  assert.equal(brandSource(calls.slice(0, 2), worth.slice(0, 2), []), null);
});

test("three picks are refused when they invent a fact or imply a brand is recruiting", () => {
  assert.equal(brandPicksProblem(fine, calls, "calls"), "");
  assert.match(brandPicksProblem(fine.slice(0, 2), calls, "calls"), /not three/);
  assert.match(brandPicksProblem([fine[0], fine[0], fine[2]], calls, "calls"), /twice/);
  assert.match(brandPicksProblem([fine[0], fine[1], pick(9, fine[2].opportunity, fine[2].angle)], calls, "calls"), /not from the list/);
  assert.match(brandPicksProblem([fine[0], fine[1], pick(3, "A snack brand paying £200 to outdoor creators this month.", fine[2].angle)], calls, "calls"), /200/);
  assert.match(brandPicksProblem([fine[0], fine[1], pick(3, "A snack brand, see https://trail.example for the brief.", fine[2].angle)], calls, "calls"), /link/);
  const quiet = [
    pick(1, "A tea brand whose calm, everyday products suit lifestyle creators.", "A morning routine reel would show the tea as part of a day."),
    pick(2, "A yoga studio brand with a clear look that fitness creators can match.", "A ten minute flow filmed in their kit shows it in use."),
    pick(3, "A soap maker with products that film well up close.", "A slow unboxing with texture shots would suit their feed."),
  ];
  assert.equal(brandPicksProblem(quiet, worth, "brands"), "");
  assert.match(brandPicksProblem([pick(1, "A tea brand currently looking for lifestyle creators to work with.", quiet[0].angle), quiet[1], quiet[2]], worth, "brands"), /implies/);
  assert.equal(brandBlock(fine, calls).split("\n\n").length, 3);
  assert.ok(brandBlock(fine, calls).startsWith("Glow Lab\nA skincare brand"));
});

// ---- the yes ----

test("a partner who says yes must be given the invitation address, and nobody else may be", () => {
  const partner = row();
  const other = { audience: "creator", sequence: "creator_cold", to_email: "x@example.com" };
  assert.equal(isPartner(partner), true);
  assert.equal(isPartner(other), false);
  const yes = `Hey Maya,\n\nHere it is: ${PARTNER_INVITE_LINK}\n\nIt's your private link and works for 24 hours.`;
  assert.equal(partnerLinkProblem(yes, partner, "interested"), "");
  assert.match(partnerLinkProblem("Hey Maya,\n\nGreat, we'll send it over shortly.", partner, "interested"), /must carry/);
  assert.equal(partnerLinkProblem("Hey Maya,\n\nYes, it's free for three months.", partner, "question"), "");
  assert.match(partnerLinkProblem(yes, other, "interested"), /not for this person/);
  assert.equal(answerProblem(yes, knownFor(partner)), "");
});

test("an answer to a partner never brings up the affiliate side", () => {
  const partner = row();
  for (const text of [
    "Hey Maya,\n\nYes, and there's an affiliate programme too.",
    "Hey Maya,\n\nYou'd earn 50% commission on referrals.",
    "Hey Maya,\n\nPost a video and it becomes twelve months.",
  ]) assert.match(partnerLinkProblem(text, partner, "question"), /affiliate side/);
  assert.ok(knownFor(partner).includes("The creator partner invitation"));
  assert.ok(!known().includes("The creator partner invitation"));
  assert.ok(!/affiliate|commission|50%/i.test(knownFor(partner).split("The creator partner invitation")[1]));
});

test("the private link is in the email that leaves and nowhere else", () => {
  const partner = row({ subject: "A gift from Linkable", conversation: [{ from: "them", at: "2027-01-05T10:00:00Z", subject: "Re: A gift from Linkable", text: "Yes please", message_id: "<m1@x>" }] });
  const reply = `Hey Maya,\n\nHere it is: ${PARTNER_INVITE_LINK}\n\nIt works for 24 hours.`;
  const url = "https://app.linkable.link/partners/invite/AbCdEfGhIjKlMnOpQrStUvWx";
  const message = answerMessage(partner, reply, new Date("2027-01-05T10:12:00Z"), url);
  assert.ok(message.payload.text.includes(`Here it is: ${url}\n`));
  assert.ok(message.payload.text.endsWith("The Linkable Team"));
  assert.ok(message.payload.from.startsWith("Linkable Team <"));
  assert.ok(message.payload.html.includes(url));
  assert.equal(message.payload.to[0], "maya@example.com");
  assert.equal(withPartnerInvite(reply, url).includes(`${PARTNER_INVITE_LINK}\n`), false);
  const plain = answerMessage({ ...partner, sequence: "creator_cold" }, "Hi,\n\nSure, here you go.", new Date("2027-01-05T10:12:00Z"));
  assert.ok(plain.payload.text.startsWith("Hi,\n\nSure, here you go."));
});

// ---- the provider ----

test("a search takes the plan's audience and leaves out the handles already seen", () => {
  const f = buildFilters({ ai_search: "Creator coach", locations: ["United Kingdom"], followers_min: 1000, followers_max: 100000, engagement_min: 1, last_post: "90", exclude_handles: ["a", "b"] });
  assert.deepEqual(f.exclude_handles, ["a", "b"]);
  assert.deepEqual(f.number_of_followers, { min: 1000, max: 100000 });
  assert.equal(f.engagement_percent.min, 1);
  assert.equal(f.last_post, "90");
  // Only the provider's own values are sent.
  assert.equal(buildFilters({ last_post: "30" }).last_post, "365");
  assert.equal(buildFilters({}).exclude_handles, undefined);
});

test("a profile read returns the address, the bio and the last post, and a provider stop is not retried", async () => {
  process.env.INFLUENCERS_CLUB_SOURCING_API_KEY = "test";
  let calls2 = 0;
  const ok = async (url, init) => {
    calls2 += 1;
    assert.match(url, /\/public\/v1\/creators\/enrich\/handle\/profile\/$/);
    assert.deepEqual(JSON.parse(init.body), { handle: "ugc.coach", platform: "instagram", email_required: "must_have" });
    return new Response(JSON.stringify({ credits_cost: 0.2, result: { email: "Maya@Example.com", email_status: "valid", instagram: { full_name: "Maya Patel", biography: "I teach UGC creators", follower_count: 12000, most_recent_post_date: "2027-01-20" } } }), { status: 200 });
  };
  const got = await enrichProfile("ugc.coach", { fetchImpl: ok });
  assert.deepEqual([got.ok, got.email, got.creditsSpent, got.biography, got.lastPostAt], [true, "maya@example.com", 0.2, "I teach UGC creators", "2027-01-20"]);
  const capped = await enrichProfile("x", { fetchImpl: async () => { calls2 += 1; return new Response("{}", { status: 429 }); } });
  assert.deepEqual([capped.ok, capped.stop, capped.code], [false, true, "fair_use"]);
  const gone = await enrichProfile("x", { fetchImpl: async () => new Response(JSON.stringify({ error_code: "not_found" }), { status: 404 }) });
  assert.deepEqual([gone.ok, gone.stop], [false, false]);
  assert.equal(calls2, 2);
});
