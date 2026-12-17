import { test } from "node:test";
import assert from "node:assert/strict";
import { SEQUENCES, PARTNER_SEQUENCE, compose, nextDue } from "../lib/direct-outreach.js";
import {
  nextSearch, SEARCHES, openingProblem, firstNameFrom, verdict, brandsLine, outboxRow, settingProblem, DEFAULTS, GOALS,
} from "../lib/strategic-partners.js";
import {
  PARTNER_INVITE_LINK, partnerLinkProblem, withPartnerInvite, answerMessage, answerProblem, knownFor, known, isPartner,
} from "../lib/outreach-answers.js";
import { buildFilters, enrichProfile } from "../lib/influencers-club.js";

// Pillar 1 of the creator acquisition plan: creator educators are offered
// three months of Pitch Pro in four emails over 21 days, and a yes gets a
// private invitation link.

const OPENING = "I came across your profile while looking for people who teach creators how to work with brands, and your UGC coaching programme is exactly that.";
const candidate = {
  id: "11111111-1111-4111-8111-111111111111", handle: "ugc.coach", country: "UK", email: "maya@example.com",
  first_name: "Maya", opening: OPENING,
};
const sender = { signature: "Luca", senderName: "Luca from Linkable", footer: "Not for you? Reply 'no thanks' and I won't follow up." };
const row = (extra = {}) => ({ ...outboxRow(candidate, { sender, brands: ["Glow Lab", "Oat & Co", "Trail Foods"] }), id: "o1", step: 0, thread: [], unsub_token: "a".repeat(32), ...extra });

test("four emails over 21 days: days 0, 4, 11 and 21", () => {
  const steps = SEQUENCES[PARTNER_SEQUENCE].steps;
  assert.equal(steps.length, 4);
  let dayNo = 0;
  const days = steps.map((s) => (dayNo += s.afterDays));
  assert.deepEqual(days, [0, 4, 11, 21]);
  // A Monday start: the second email is due that Friday.
  assert.equal(nextDue(PARTNER_SEQUENCE, 0, new Date("2027-01-04T09:10:00Z")).toISOString().slice(0, 10), "2027-01-08");
  assert.equal(nextDue(PARTNER_SEQUENCE, 3, new Date("2027-01-25T09:10:00Z")), null);
});

test("the first email offers three months of Pitch Pro with nothing asked, and asks before sending a link", () => {
  const out = compose(row(), 0);
  assert.equal(out.problem, undefined);
  assert.equal(out.subject, "three months of Pitch Pro for you");
  assert.ok(out.text.startsWith(`Hi Maya,\n\n${OPENING}\n\n`));
  assert.match(out.text, /three months of Pitch Pro, free: 100 pitches a month and Auto Pitch/);
  assert.match(out.text, /No commitment and nothing to post\./);
  assert.match(out.text, /Want me to send you your invitation link\?/);
  assert.ok(!/https?:\/\//.test(out.text), "no link until they say yes");
  assert.ok(out.text.endsWith("Luca\nlinkable.link\n\nNot for you? Reply 'no thanks' and I won't follow up."));
});

test("every follow-up can be written, and the second names brands asking for creators", () => {
  const r = row({ subject: "three months of Pitch Pro for you" });
  for (let i = 1; i < 4; i++) {
    const out = compose(r, i);
    assert.equal(out.problem, undefined, `step ${i + 1}`);
    assert.equal(out.subject, "Re: three months of Pitch Pro for you");
  }
  assert.match(compose(r, 1).text, /Brands asking for creators right now include Glow Lab, Oat & Co and Trail Foods\./);
  assert.match(compose(r, 3).text, /Last one from me/);
});

test("with no name the greeting is plain, and with no brand calls the line still reads", () => {
  const r = { ...outboxRow({ ...candidate, first_name: null }, { sender, brands: [] }), step: 0, thread: [], subject: "x" };
  assert.equal(r.variables.greeting, "Hi,");
  assert.equal(compose(r, 1).problem, undefined);
  assert.equal(brandsLine(["Only One"]), brandsLine([]));
  assert.match(brandsLine(["A", "B"]), /include A and B\./);
});

test("searches take turns, the UK and the US apart", () => {
  const first = nextSearch({});
  assert.equal(first.key, "0:UK");
  assert.equal(nextSearch({ "0:UK": 1 }).key, "0:US");
  const all = {};
  for (let i = 0; i < SEARCHES.length; i++) { all[`${i}:UK`] = 1; all[`${i}:US`] = 1; }
  assert.equal(nextSearch({ ...all, "3:US": 0 }).key, "3:US");
  for (const s of SEARCHES) assert.ok(s.length >= 3 && s.length <= 150, s);
});

test("a first line is refused when it flatters, counts or is not one sentence", () => {
  assert.equal(openingProblem(OPENING), "");
  assert.match(openingProblem("I came across your profile and I love your course on pitching brands as a small creator."), /flatters/);
  assert.match(openingProblem("I came across your profile and your community of 12,000 creators learning brand deals is what we look for."), /number/);
  assert.match(openingProblem("I came across your profile while looking for creator coaches. Your programme teaches brand pitching well."), /more than one sentence/);
  assert.match(openingProblem("Your UGC coaching programme caught my eye while I was looking for people who teach creators."), /does not start/);
  assert.match(openingProblem("I came across your profile."), /too short/);
});

test("the greeting name must be in the profile's own name", () => {
  assert.equal(firstNameFrom("maya", "Maya Patel | UGC Coach"), "Maya");
  assert.equal(firstNameFrom("Sarah", "The Creator Club"), "");
  assert.equal(firstNameFrom("UGC", "UGC 4 You"), "");
  assert.equal(firstNameFrom("", "Maya Patel"), "");
});

test("the verdict is taken from the scores, not from the model's word", () => {
  const good = { audience: 5, credibility: 4, distribution: 4, teaches_creators: true, opening: OPENING };
  assert.equal(verdict(good).qualified, true);
  assert.equal(verdict({ ...good, distribution: 2 }).qualified, false);
  assert.equal(verdict({ ...good, audience: 3, credibility: 3, distribution: 4 }).qualified, false); // 10 of 15
  assert.equal(verdict({ ...good, teaches_creators: false }).qualified, false);
  assert.equal(verdict({ ...good, opening: "Hello!" }).qualified, false);
  assert.equal(verdict({ ...good, audience: 9 }).qualified, false); // not a score
});

test("both switches start off, and the numbers have a ceiling", () => {
  assert.equal(DEFAULTS.partner_pipeline, false);
  assert.equal(DEFAULTS.partner_auto_send, false);
  assert.equal(settingProblem("partner_pipeline", true), "");
  assert.notEqual(settingProblem("partner_pipeline", "yes"), "");
  assert.equal(settingProblem("partner_daily_credits", 10), "");
  assert.notEqual(settingProblem("partner_daily_credits", 500), "");
  assert.notEqual(settingProblem("partner_daily_new", 0), "");
  assert.notEqual(settingProblem("direct_send_paused", true), "");
  assert.deepEqual(GOALS, { reached: 500, activations: 200, promoting: 75, monthlyPitches: 7500 });
});

// ---- the yes ----

test("a partner who says yes must be given the invitation address, and nobody else may be", () => {
  const partner = row();
  const other = { audience: "creator", sequence: "creator_cold", to_email: "x@example.com" };
  assert.equal(isPartner(partner), true);
  assert.equal(isPartner(other), false);
  const yes = `Hi Maya,\n\nHere it is: ${PARTNER_INVITE_LINK}\n\nIt's your private link and works for 24 hours.`;
  assert.equal(partnerLinkProblem(yes, partner, "interested"), "");
  assert.match(partnerLinkProblem("Hi Maya,\n\nGreat, I'll send it over shortly.", partner, "interested"), /must carry/);
  assert.equal(partnerLinkProblem("Hi Maya,\n\nYes, it's free for three months.", partner, "question"), "");
  assert.match(partnerLinkProblem(yes, other, "interested"), /not for this person/);
  // The address passes the ordinary checks: it is one of ours, and one link.
  assert.equal(answerProblem(yes, knownFor(partner)), "");
});

test("the partner facts are given to partners only, and allow the 50% to be stated", () => {
  const partner = row();
  assert.ok(knownFor(partner).includes("The strategic partner invitation"));
  assert.ok(!known().includes("The strategic partner invitation"));
  const text = "Hi Maya,\n\nYes. Your partner link pays you 50% of what each paying subscriber you refer pays, for 12 months.";
  assert.equal(answerProblem(text, knownFor(partner)), "");
  assert.match(answerProblem(text, known()), /percentage/);
});

test("the private link is in the email that leaves and nowhere else", () => {
  const partner = row({ subject: "three months of Pitch Pro for you", conversation: [{ from: "them", at: "2027-01-05T10:00:00Z", subject: "Re: three months of Pitch Pro for you", text: "Yes please", message_id: "<m1@x>" }] });
  const reply = `Hi Maya,\n\nHere it is: ${PARTNER_INVITE_LINK}\n\nIt works for 24 hours.`;
  const url = "https://app.linkable.link/partners/invite/AbCdEfGhIjKlMnOpQrStUvWx";
  const message = answerMessage(partner, reply, new Date("2027-01-05T10:12:00Z"), url);
  assert.ok(message.payload.text.includes(`Here it is: ${url}\n`));
  assert.ok(message.payload.html.includes(url));
  assert.equal(message.payload.to[0], "maya@example.com");
  assert.equal(withPartnerInvite(reply, url).includes(`${PARTNER_INVITE_LINK}\n`), false);
  // An ordinary creator's answer is untouched.
  const plain = answerMessage({ ...partner, sequence: "creator_cold" }, "Hi,\n\nSure, here you go.", new Date("2027-01-05T10:12:00Z"));
  assert.ok(plain.payload.text.startsWith("Hi,\n\nSure, here you go."));
});

// ---- the provider ----

test("a search leaves out the handles already seen", () => {
  const f = buildFilters({ ai_search: SEARCHES[0], locations: ["United Kingdom"], followers_min: 3000, exclude_handles: ["a", "b"] });
  assert.deepEqual(f.exclude_handles, ["a", "b"]);
  assert.equal(f.ai_search, SEARCHES[0]);
  assert.equal(buildFilters({}).exclude_handles, undefined);
});

test("a profile read returns the address and bio, and a provider stop is not retried", async () => {
  process.env.INFLUENCERS_CLUB_SOURCING_API_KEY = "test";
  let calls = 0;
  const ok = async (url, init) => {
    calls += 1;
    assert.match(url, /\/public\/v1\/creators\/enrich\/handle\/profile\/$/);
    assert.deepEqual(JSON.parse(init.body), { handle: "ugc.coach", platform: "instagram", email_required: "must_have" });
    return new Response(JSON.stringify({ credits_cost: 0.2, result: { email: "Maya@Example.com", email_status: "valid", instagram: { full_name: "Maya Patel", biography: "I teach UGC creators", follower_count: 12000 } } }), { status: 200 });
  };
  const got = await enrichProfile("ugc.coach", { fetchImpl: ok });
  assert.equal(got.ok, true);
  assert.equal(got.email, "maya@example.com");
  assert.equal(got.creditsSpent, 0.2);
  assert.equal(got.biography, "I teach UGC creators");

  const capped = await enrichProfile("x", { fetchImpl: async () => { calls += 1; return new Response("{}", { status: 429 }); } });
  assert.deepEqual([capped.ok, capped.stop, capped.code], [false, true, "fair_use"]);
  const gone = await enrichProfile("x", { fetchImpl: async () => new Response(JSON.stringify({ error_code: "not_found" }), { status: 404 }) });
  assert.deepEqual([gone.ok, gone.stop], [false, false]);
  assert.equal(calls, 2);
});
