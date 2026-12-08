import { test } from "node:test";
import assert from "node:assert/strict";
import { guessesFor, hunterVerify, isGenericInbox, namesFor, readdressed } from "../lib/founder-address.js";
import { cleanGreeting } from "../lib/outreach-quality.js";

// 8 Dec 2026: 0 real replies from 81 brands, most written to at info@/hello@.

test("a shop inbox is generic, a person's address is not", () => {
  assert.equal(isGenericInbox("info@zenottic.com"), true);
  assert.equal(isGenericInbox("hello@cleolifestyle.com"), true);
  assert.equal(isGenericInbox("contactus@cambridgesatchel.com"), true);
  assert.equal(isGenericInbox("pantryhair@gmail.com"), true); // webmail: the shop's domain is better
  assert.equal(isGenericInbox("lucy@happylinencompany.co.uk"), false);
  assert.equal(isGenericInbox("emma@laceeze.co.uk"), false);
});

test("the director who is the named founder goes first; scraper words are not names", () => {
  const lead = {
    founder_name: "Bethan",
    directors: [{ first: "Alice", last: "Galsworthy" }, { first: "Anthony", last: "Higson" }, { first: "Bethan", last: "Higson" }],
  };
  assert.deepEqual(namesFor(lead), [{ first: "Bethan", last: "Higson" }, { first: "Alice", last: "Galsworthy" }]);
  assert.deepEqual(namesFor({ founder_name: "Customer Customer Reviews", directors: [] }), []);
  assert.deepEqual(namesFor({ founder_name: "Where" }), []);
  assert.deepEqual(namesFor({ founder_name: "Catherine Farrant" }), [{ first: "Catherine", last: "Farrant" }]);
});

test("guesses: the inbox's domain then the shop's, plainest first, never webmail, at most four", () => {
  const g = guessesFor({
    contact_email: "hello@motherroot.london", domain: "motherroot.com",
    directors: [{ first: "Bethan", last: "Higson" }],
  }).map((x) => x.email);
  assert.deepEqual(g, ["bethan@motherroot.london", "bethan@motherroot.com", "bethan.higson@motherroot.london", "bethanhigson@motherroot.london"]);
  const webmail = guessesFor({ contact_email: "pantryhair@gmail.com", domain: "thehairpantry.com", directors: [{ first: "Omer", last: "Farooq" }] });
  assert.ok(webmail.every((x) => x.email.endsWith("@thehairpantry.com")));
  const accents = guessesFor({ contact_email: "info@x.com", domain: "x.com", founder_name: "Begüm Salman" });
  assert.equal(accents[0].email, "begum@x.com");
});

test("the founder's greeting survives the address check", () => {
  const variables = readdressed({ greeting: "Hi,", previousSequence: "brand_a", switchedAtStep: 2, brandName: "Fierce Nature" }, "Catherine", "hello@fiercenature.co.uk");
  assert.equal(variables.greeting, "Hi Catherine,");
  assert.equal(variables.previousSequence, undefined);
  assert.equal(variables.previousAddress, "hello@fiercenature.co.uk");
  for (const to of ["catherine@fiercenature.co.uk", "catherine.farrant@fiercenature.co.uk", "catherinefarrant@fiercenature.co.uk"]) {
    assert.equal(cleanGreeting({ audience: "brand", to_email: to, variables }), "Hi Catherine,");
  }
  assert.equal(readdressed({ greeting: "Ciao Mario,", language: "it" }, "Giulia", "info@x.it").greeting, "Ciao Giulia,");
});

test("the checker: valid passes through, a refusal stops, 202 is asked again", async () => {
  const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  assert.equal(await hunterVerify("a@b.com", { key: "k", fetchImpl: async () => reply(200, { data: { status: "valid" } }) }), "valid");
  assert.equal(await hunterVerify("a@b.com", { key: "k", fetchImpl: async () => reply(429, {}) }), "stop");
  assert.equal(await hunterVerify("a@b.com", { key: "" }), "stop");
  let calls = 0;
  const slow = async () => (calls++ === 0 ? reply(202, {}) : reply(200, { data: { status: "accept_all" } }));
  assert.equal(await hunterVerify("a@b.com", { key: "k", fetchImpl: slow }), "accept_all");
});
