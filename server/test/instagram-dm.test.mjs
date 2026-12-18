// The rules the Instagram DM writer enforces in code rather than trusting the
// model with. Pure functions, no network:
//   cd server && npm test
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  brandNameFor, factSheet, finishDraft, languageFor, signature, withGreetingGap, CREATOR_CLAIM, MAX_DM_CHARS,
} from "../lib/instagram-dm-writer.js";
import {
  isDmOpen, followupDueAt, isFollowupDue, followupLastDay, shapeDm, FOLLOWUP_FROM_DAYS, FOLLOWUP_BY_DAYS,
} from "../lib/instagram-dm-queue.js";

const lead = {
  handle: "wildmoor",
  brand_name: "wildmoor skincare",
  country: "GB",
  domain: "wildmoor.co.uk",
  intent_signal: "open_call",
  intent_caption: "We're looking for UGC creators for our autumn launch!",
  top_creators: "@annaglow, @skinbyjo",
  distinct_creators_90d: 4,
  affiliate_app: "none",
  ig_category: "None",
};

test("a link is refused, a handle ending in a TLD is not a link", () => {
  const linked = finishDraft("Saw your call for creators. More at https://linkable.link/brands", lead);
  assert.ok(linked.problems.some((p) => p.startsWith("wrote a link")));
  const bare = finishDraft("Have a look at linkable.link when you can.", lead);
  assert.ok(bare.problems.some((p) => p.startsWith("wrote a link")));

  const handle = finishDraft("@skinbyjo.shop already posts about you. Worth a look?",
                             { ...lead, top_creators: "@skinbyjo.shop" });
  assert.deepEqual(handle.problems, []);
});

test("a handle it was not given is refused", () => {
  const { problems } = finishDraft("@madeupcreator loves your serum. Want to see how it works?", lead);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /madeupcreator/);
});

test("the brand's own handle and the creators it was given are allowed", () => {
  const { problems } = finishDraft("Hi @wildmoor, @annaglow posted about you last week.", lead);
  assert.deepEqual(problems, []);
});

test("an overlong message is refused rather than trimmed mid-sentence", () => {
  const { problems } = finishDraft("word ".repeat(MAX_DM_CHARS), lead);
  assert.ok(problems.some((p) => p.startsWith("too long")));
});

test("Italian brands are written to in Italian, everyone else in English", () => {
  assert.equal(languageFor({ country: "IT" }), "it");
  assert.equal(languageFor({ country: "it" }), "it");
  assert.equal(languageFor({ country: "GB" }), "en");
  assert.equal(languageFor({}), "en");
});

test("the fact sheet carries the call and the language, and no creator count", () => {
  const facts = factSheet(lead, { language: "it" });
  assert.match(facts, /looking for UGC creators/);
  assert.match(facts, /Write in: Italian/);
  assert.doesNotMatch(facts, /Creators on Linkable|all niches/);
  // The profile scraper's "None" is not a category.
  assert.doesNotMatch(facts, /Instagram category/);
});

test("a draft pitched as affiliate, or quoting another creator number, is refused", () => {
  const ok = finishDraft(`Hey Wildmoor!\nJust came across your post looking for UGC creators.\nWe have ${CREATOR_CLAIM} creators on Linkable who can apply to collaborate with Wildmoor.\n\nBrands typically start receiving creator applications within 24 hours.`, lead);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(finishDraft("Ciao Wildmoor! Abbiamo 10.000+ creator su Linkable.", lead).problems, []);

  const commission = finishDraft(`We have ${CREATOR_CLAIM} creators who promote them on a commission basis.`, lead);
  assert.ok(commission.problems.some((p) => p.startsWith("pitched it as affiliate")));
  const other = finishDraft("We have 600+ beauty creators on Linkable.", lead);
  assert.ok(other.problems.some((p) => p.includes("600+")));
  // A number that is part of the brand's own name is not a claim.
  assert.deepEqual(finishDraft("Hey Studio 54!", { ...lead, brand_name: "Studio 54" }).problems, []);
  assert.deepEqual(finishDraft("You make 9ct gold jewellery.", { ...lead, ig_biography: "Sterling Silver, 9ct Gold" }).problems, []);
});

test("a signature the model wrote is removed; the real one is added by code", () => {
  const { message } = finishDraft("Hey Wildmoor!\n\nWould you be open to giving it a try?\n\nFederico\nFounder @ Linkable", lead);
  assert.equal(message, "Hey Wildmoor!\n\nWould you be open to giving it a try?");
  assert.equal(signature(), "Federico\nFounder @ Linkable");
});

test("a lower-case store name is title-cased, a shouted one is left alone", () => {
  assert.equal(brandNameFor(lead), "Wildmoor Skincare");
  assert.equal(brandNameFor({ handle: "promixx", brand_name: "PROMIXX" }), "PROMIXX");
});

test("a brand not on Shopify is never pitched the Shopify integration", () => {
  const facts = factSheet({ ...lead, status: "not_shopify", domain: "wildmoor.com" }, { language: "en" });
  assert.match(facts, /is NOT on Shopify/);
  assert.doesNotMatch(facts, /a Shopify store/);
  assert.doesNotMatch(facts, /affiliate/);
});

test("with no country, the language comes from what the brand wrote", () => {
  assert.equal(languageFor({ intent_caption: "Cerchiamo creator per la nostra nuova collezione, scrivici!" }), "it");
  assert.equal(languageFor({ intent_caption: "We're looking for creators for our new collection" }), "en");
  // A country, when there is one, wins over the words.
  assert.equal(languageFor({ country: "GB", intent_caption: "Cerchiamo creator per la nostra nuova collezione" }), "en");
});

test("the brand's vertical reaches the prompt", () => {
  const facts = factSheet({ ...lead, vertical: "BEAUTY_SKINCARE" }, { language: "en" });
  assert.match(facts, /Their vertical: Beauty & skincare/);
  assert.doesNotMatch(factSheet({ ...lead, vertical: "NOT_REAL" }, { language: "en" }), /Their vertical/);
});

test("a creator call over two weeks old is left out of the facts", () => {
  const old = { ...lead, intent_posted_at: new Date(Date.now() - 20 * 86_400_000).toISOString() };
  assert.doesNotMatch(factSheet(old, { language: "en" }), /looking for UGC creators/);
  const fresh = { ...lead, intent_posted_at: new Date(Date.now() - 3 * 86_400_000).toISOString() };
  assert.match(factSheet(fresh, { language: "en" }), /looking for UGC creators/);
});

test("the DM queue drops a brand whose creator call is over two weeks old", () => {
  const open = { ...lead, tier: "A", dm_state: "none" };
  const opts = { nonShopify: false };
  const daysAgo = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
  assert.equal(isDmOpen({ ...open, intent_posted_at: daysAgo(2) }, opts), true);
  assert.equal(isDmOpen({ ...open, intent_posted_at: daysAgo(20) }, opts), false);
  // Found another way, with no dated call: still in the queue.
  assert.equal(isDmOpen({ ...open, intent_posted_at: null }, opts), true);
});

test("the greeting gets a blank line under it, once", () => {
  const body = "Hey Boutique England!\nJust came across your post looking for new content creators.\nWe have 10,000+ creators.";
  assert.equal(withGreetingGap(body),
    "Hey Boutique England!\n\nJust came across your post looking for new content creators.\nWe have 10,000+ creators.");
  // Already spaced, or spaced too much: exactly one blank line.
  assert.equal(withGreetingGap("Hey X!\n\nBody."), "Hey X!\n\nBody.");
  assert.equal(withGreetingGap("Hey X!\n\n\nBody."), "Hey X!\n\nBody.");
  // Nothing after the greeting: left alone.
  assert.equal(withGreetingGap("Hey X!"), "Hey X!");
});

test("a creator call the brand has closed is not in the queue", () => {
  // Modern Piggy, 29 Sep 2026: recent, so it sorted first, and already full.
  const opts = { nonShopify: false, countries: [] };
  const open = { dm_state: "none", tier: "A", status: "routed", intent_posted_at: new Date().toISOString() };
  for (const caption of [
    "🔸CLOSED🔸 ALL SPOTS HAVE BEEN FILLED 🔸 CALLING FOR CONTENT CREATORS!",
    "Applications are now closed, thank you to everyone who applied",
    "We are no longer accepting new creators for this campaign",
  ]) assert.equal(isDmOpen({ ...open, intent_caption: caption }, opts), false, caption);
  for (const caption of [
    "We're looking for UGC creators! Our shop is closed on Sundays, DM us",
    "Calling all creators, comment CREATOR to apply",
    null,
  ]) assert.equal(isDmOpen({ ...open, intent_caption: caption }, opts), true, String(caption));
});


test("creators already on Linkable reach the facts, and only their real count and names pass", () => {
  const withProof = { ...lead, linkable_creator_count: 3, linkable_creators: "@ada.makes, @bea_home, @cy" };
  const facts = factSheet(withProof, { language: "en" });
  assert.match(facts, /Creators already on Linkable who have posted about them: 3 \(you may name: @ada\.makes and @bea_home\)/);
  assert.doesNotMatch(facts, /@cy/, "two handles at most");

  const ok = finishDraft(`Hey Wildmoor!\n\n3 creators on Linkable already post about Wildmoor, including @ada.makes and @bea_home.`, withProof);
  assert.deepEqual(ok.problems, []);
  const inflated = finishDraft("Hey Wildmoor!\n\n7 creators on Linkable already post about Wildmoor.", withProof);
  assert.ok(inflated.problems.some((p) => p.includes("number")), "a count the facts do not give is refused");
  const invented = finishDraft("Hey Wildmoor!\n\n3 creators, including @someone_else, post about you.", withProof);
  assert.ok(invented.problems.some((p) => p.includes("handles")), "a creator the facts do not name is refused");
  assert.doesNotMatch(factSheet(lead, { language: "en" }), /Creators already on Linkable/);
});


test("a gifting brand and a programme-page brand each get their own opening fact", () => {
  const gifting = { ...lead, intent_signal: "gifting", intent_caption: "haul from @x",
                    intent_posted_at: new Date(Date.now() - 2 * 86_400_000).toISOString() };
  assert.match(factSheet(gifting, { language: "en" }), /recently gifted products to creators/);
  assert.doesNotMatch(factSheet(gifting, { language: "en" }), /haul from @x/, "the creator's post is not quoted");
  const program = { ...lead, intent_signal: "program_page", intent_caption: "Ambassador Programme - Wildmoor" };
  assert.match(factSheet(program, { language: "en" }), /creator \/ ambassador programme on their own site/);
  assert.match(factSheet(program, { language: "en" }), /Ambassador Programme - Wildmoor/);
  const content = { ...lead, intent_signal: "creator_content", intent_caption: "@ella.styles spotted wearing" };
  assert.match(factSheet(content, { language: "en" }), /own recent Instagram posts feature creators/);
  assert.doesNotMatch(factSheet(content, { language: "en" }), /ella\.styles/, "the creator is not named");
});


test("a brand the pipeline rejected after it was published is not offered", () => {
  const opts = { nonShopify: false, countries: [] };
  const open = { dm_state: "none", tier: "C", status: "routed" };
  assert.equal(isDmOpen(open, opts), true);
  assert.equal(isDmOpen({ ...open, status: "rejected", tier: "reject" }, opts), false);
  assert.equal(isDmOpen({ ...open, status: "rejected" }, opts), false);
});


test("digits in a creator's handle are not a quoted number", () => {
  const withProof = { ...lead, linkable_creator_count: 1, linkable_creators: "@alicia13eche" };
  const ok = finishDraft("Hey Wildmoor!\n\n1 creator on Linkable already posts about Wildmoor, including @alicia13eche.", withProof);
  assert.deepEqual(ok.problems, []);
  const bad = finishDraft("Hey Wildmoor!\n\n13 creators on Linkable already post about Wildmoor.", withProof);
  assert.ok(bad.problems.some((p) => p.includes("number")), "a real 13 is still refused");
});

// A query builder that records what it was asked, for the filter and sort tests.
const recorder = () => {
  const calls = [];
  const qy = new Proxy({}, { get: (_t, op) => (...args) => { calls.push([op, ...args]); return qy; } });
  return { qy, calls };
};

test("each discovery source belongs to one path, and an unknown one to OTHER", async () => {
  const { pathOf, PATHS, OTHER_PATH } = await import("../lib/instagram-dm-queue.js");
  assert.equal(pathOf({ source: "linkable_creators" }), "linkable");
  assert.equal(pathOf({ source: "gifted_posts" }), "gifted");
  assert.equal(pathOf({ source: "program_pages" }), "programme");
  assert.equal(pathOf({ source: "store_list" }), "stores");
  assert.equal(pathOf({ source: "feed" }), "calls");
  assert.equal(pathOf({ source: "something_new" }), OTHER_PATH);
  assert.equal(pathOf({ source: null }), OTHER_PATH);
  const all = Object.values(PATHS).flatMap((p) => p.sources);
  assert.equal(new Set(all).size, all.length, "a source is in one path only");
});

test("the path filter reaches the query", async () => {
  const { filterPaths } = await import("../lib/instagram-dm-queue.js");
  let r = recorder();
  filterPaths(r.qy, []);
  assert.deepEqual(r.calls, [], "no paths chosen, no filter");
  r = recorder();
  filterPaths(r.qy, ["linkable", "programme"]);
  assert.deepEqual(r.calls, [["in", "source", ["linkable_creators", "program_pages"]]]);
  r = recorder();
  filterPaths(r.qy, ["gifted", "OTHER"]);
  assert.equal(r.calls[0][0], "or");
  assert.match(r.calls[0][1], /^source\.in\.\(gifted_posts\),source\.is\.null,source\.not\.in\.\(/);
});

test("every sort ends on handle, so pages neither repeat nor skip a brand", async () => {
  const { DM_SORTS, sortDm } = await import("../lib/instagram-dm-queue.js");
  for (const key of Object.keys(DM_SORTS)) {
    const r = recorder();
    sortDm(r.qy, key);
    assert.deepEqual(r.calls.at(-1), ["order", "handle", { ascending: true }], key);
  }
});

test("the one follow-up is due from day 5, not day 3, and is on its last day from day 7", () => {
  const now = new Date("2027-01-13T10:00:00Z");
  const sent = (days, extra = {}) => ({ dm_state: "sent", dm_sent_at: new Date(now.getTime() - days * 86400000).toISOString(), ...extra });
  assert.deepEqual([FOLLOWUP_FROM_DAYS, FOLLOWUP_BY_DAYS], [5, 7]);
  assert.equal(followupDueAt(sent(3), now), false);
  assert.equal(followupDueAt(sent(4.9), now), false);
  assert.equal(followupDueAt(sent(5), now), false, "exactly five days: the next moment it is due");
  assert.equal(followupDueAt(sent(5.01), now), true);
  assert.equal(followupLastDay(sent(5.01), now), false);
  assert.equal(followupLastDay(sent(6.9), now), false);
  assert.equal(followupLastDay(sent(7), now), true);
  assert.equal(followupDueAt(sent(30), now), true, "still owed after day 7, and still the last day");
  assert.equal(followupLastDay(sent(30), now), true);
});

test("exactly one follow-up, ever, and never to a brand that answered", () => {
  const now = new Date("2027-01-13T10:00:00Z");
  const old = new Date(now.getTime() - 9 * 86400000).toISOString();
  assert.equal(followupDueAt({ dm_state: "sent", dm_sent_at: old, dm_followup_sent_at: now.toISOString() }, now), false);
  assert.equal(followupLastDay({ dm_state: "sent", dm_sent_at: old, dm_followup_sent_at: now.toISOString() }, now), false);
  assert.equal(followupDueAt({ dm_state: "replied", dm_sent_at: old }, now), false);
  assert.equal(followupDueAt({ dm_state: "drafted", dm_sent_at: null }, now), false);
  assert.equal(followupDueAt({ dm_state: "skipped", dm_sent_at: old }, now), false);
  // Handed to Array.filter and Array.map, which pass an index as the second
  // argument: it must not be read as the time.
  const rows = [{ dm_state: "sent", dm_sent_at: "2020-01-01T00:00:00Z" }, { dm_state: "sent", dm_sent_at: new Date().toISOString() }];
  assert.deepEqual(rows.filter(isFollowupDue).length, 1);
  assert.deepEqual(rows.map(shapeDm).map((r) => r.followup_last_day), [true, false]);
});

test("the offer is checked only when the setting is on", () => {
  const text = "Hey Wildmoor!\n\nYou'd get 30 days of complimentary access to Linkable and help setting up your first campaign.";
  assert.deepEqual(finishDraft(text, lead).problems, ["quoted a number other than 10,000+: 30"]);
  assert.deepEqual(finishDraft(text, lead, { offer: true }).problems, []);
  assert.ok(finishDraft(text.replace("30", "60"), lead, { offer: true }).problems.some((p) => p.includes("60")));
});
