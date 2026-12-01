import { test } from "node:test";
import assert from "node:assert/strict";
import { pickCreators, matchesEligible, matchesVariables, MATCHES_SEQUENCE } from "../lib/outreach-matches.js";
import { compose, nextDue, assignMatches } from "../lib/direct-outreach.js";

const pool = [
  ...Array.from({ length: 20 }, (_, i) => ({ handle: `uk_fashion_${i}`, country: "UNITED KINGDOM", niches: ["FASHION_ACCESSORIES"], followers: 2000 + i * 1000, engagement: 3 })),
  { handle: "us_fashion", country: "UNITED STATES", niches: ["FASHION_ACCESSORIES"], followers: 9000, engagement: 4 },
  { handle: "uk_beauty", country: "UNITED KINGDOM", niches: ["BEAUTY_SKINCARE", "FASHION_ACCESSORIES"], followers: 800, engagement: 9 },
];
const lead = { handle: "molleln", country: "GB", vertical_effective: "FASHION_ACCESSORIES", intent_signal: "program_page" };
const row = { audience: "brand", sequence: "brand_a", step: 0, handle: "molleln", to_email: "info@molleln.com",
  variables: { greeting: "Hi,", companyName: "Molleln", language: "en", signature: "Luca", footer: "Not for you? Reply 'no thanks' and I won't follow up." } };

test("three creators from the brand's country and category, varied by brand, never under 1,000 followers", () => {
  const a = pickCreators(pool, { country: "GB", vertical: "FASHION_ACCESSORIES", seed: "molleln" });
  assert.equal(a.length, 3);
  assert.ok(a.every((c) => c.handle.startsWith("uk_fashion_")), "UK, fashion, and uk_beauty is too small");
  assert.equal(new Set(a.map((c) => c.handle)).size, 3);
  const others = new Set(["one", "two", "three", "four", "five"].flatMap((seed) => pickCreators(pool, { country: "GB", vertical: "FASHION_ACCESSORIES", seed }).map((c) => c.handle)));
  assert.ok(others.size > 3, "different brands do not all get the same three");
  assert.deepEqual(pickCreators(pool, { country: "IT", vertical: "FASHION_ACCESSORIES", seed: "x" }), []);
  assert.deepEqual(pickCreators(pool, { country: "GB", vertical: "PETS", seed: "x" }), []);
});

test("an English UK or US brand with a known category, at any step of the old email", () => {
  assert.equal(matchesEligible(row, lead), true);
  assert.equal(matchesEligible(row, { ...lead, country: "PK" }), false);
  assert.equal(matchesEligible(row, { ...lead, vertical_effective: null }), false);
  assert.equal(matchesEligible({ ...row, step: 2 }, lead), true);
  assert.equal(matchesEligible({ ...row, sequence: MATCHES_SEQUENCE }, lead), false);
  assert.equal(matchesEligible({ ...row, variables: { ...row.variables, language: "es" } }, lead), false);
});

test("the email shows their profiles and size, says what they work for, and asks one small question", () => {
  const picked = pickCreators(pool, { country: "GB", vertical: "FASHION_ACCESSORIES", seed: "molleln" });
  const variables = matchesVariables(row, lead, picked, new Date("2026-11-30T12:00:00Z"));
  const out = compose({ ...row, sequence: MATCHES_SEQUENCE, variables }, 0);
  assert.equal(out.subject, "UK creators for Molleln");
  assert.match(out.text, /^Hi,\n\nSaw you run a creator programme\. Three creators on Linkable who post about fashion and accessories in the UK:\n@uk_fashion_\d+, \d+k followers\nhttps:\/\/www\.instagram\.com\/uk_fashion_\d+\/\n/);
  assert.match(out.text, /If Molleln posts a campaign, creators like them apply for whatever you offer: free product, a fee or commission\. Applications usually start within a day, and the first 30 days are free\.\n\nWant the link to set it up\?/);
  assert.equal(variables.creatorList.split("\n").length, 3);
  assert.match(variables.creatorList, /^@uk_fashion_\d+ https:\/\/www\.instagram\.com\/uk_fashion_\d+\/$/m);
  assert.ok(!/\{\{|undefined/.test(out.text));
});

test("a fresh call is mentioned, an old one is not", () => {
  const picked = pool.slice(0, 3);
  const fresh = matchesVariables(row, { ...lead, intent_signal: "open_call", intent_posted_at: "2026-11-20T00:00:00Z" }, picked, new Date("2026-11-30T12:00:00Z"));
  assert.equal(fresh.matchesIntro, "Saw you're looking for creators.");
  const old = matchesVariables(row, { ...lead, intent_signal: "open_call", intent_posted_at: "2026-06-01T00:00:00Z" }, picked, new Date("2026-11-30T12:00:00Z"));
  assert.equal(old.matchesIntro, "");
  const out = compose({ ...row, sequence: MATCHES_SEQUENCE, variables: old }, 0);
  assert.match(out.text, /^Hi,\n\nThree creators on Linkable/);
});

test("same days apart as the old email, and the follow-up names them again", () => {
  const sent = new Date("2026-11-30T10:00:00Z");
  assert.deepEqual(nextDue(MATCHES_SEQUENCE, 0, sent), nextDue("brand_a", 0, sent));
  const variables = matchesVariables(row, lead, pool.slice(0, 3), sent);
  const follow = compose({ ...row, sequence: MATCHES_SEQUENCE, variables, step: 1, subject: "Fashion and accessories creators for Molleln" }, 1);
  assert.match(follow.text, /in case they're useful for Molleln:\n@uk_fashion_0, 2k followers\nhttps:\/\/www\.instagram\.com\/uk_fashion_0\/\n/);
  assert.match(follow.text, /free for the first 30 days:\nhttps:\/\/app\.linkable\.link\/auth\/brand\/sign-up\?utm_source=outreach&utm_medium=email&utm_campaign=brand_matches&email=info%40molleln\.com/);
});

test("assignMatches leaves a brand alone when the creators cannot be read", async () => {
  const r = { ...row, variables: { ...row.variables } };
  const n = await assignMatches([r], { dryRun: true, pool: null });
  assert.equal(n, 0);
  assert.equal(r.sequence, "brand_a");
});

test("sizes read like people write them", async () => {
  const { followersShort } = await import("../lib/outreach-matches.js");
  assert.equal(followersShort(815000), "815k");
  assert.equal(followersShort(8200), "8.2k");
  assert.equal(followersShort(10000), "10k");
  assert.equal(followersShort(1400000), "1.4m");
  assert.equal(followersShort(950), "950");
});
