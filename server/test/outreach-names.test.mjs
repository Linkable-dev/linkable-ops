import { test } from "node:test";
import assert from "node:assert/strict";
import { namedCreators, namesEligible, namesVariables, NAMES_SEQUENCE } from "../lib/outreach-names.js";
import { compose, nextDue } from "../lib/direct-outreach.js";
import { looksLikeAutoReply } from "../automation/inbound-parser.js";

const NOW = new Date("2026-11-30T12:00:00Z");
const RECENT = "https://www.instagram.com/p/DgCvUhuDI8Y/"; // late Nov 2026
const OLD = "https://www.instagram.com/p/CCURAevDRvh/";    // July 2020
const brand = (creatorList, extra = {}) => ({
  audience: "brand", sequence: "brand_b", step: 0, to_email: "info@zenottic.com",
  variables: { greeting: "Hi,", companyName: "ZENOTTIC Eyewear", affiliateApp: "GoAffPro", language: "en",
    signature: "Luca", footer: "Not for you? Reply 'no thanks' and I won't follow up.", creatorList, ...extra },
});

test("creators are read from the list, newest post first", () => {
  const cs = namedCreators(brand(`@old ${OLD}\n@new ${RECENT}\nnot a line`));
  assert.deepEqual(cs.map((c) => c.handle), ["@new", "@old"]);
});

test("an English brand on the old email with a recent named creator gets the names email, at any step", () => {
  assert.equal(namesEligible(brand(`@a ${RECENT}`), NOW), true);
  assert.equal(namesEligible(brand(`@a ${OLD}`), NOW), false, "post too old");
  assert.equal(namesEligible(brand(""), NOW), false, "nobody to name");
  assert.equal(namesEligible({ ...brand(`@a ${RECENT}`), step: 2 }, NOW), true, "part-way through the old email");
  assert.equal(namesEligible({ ...brand(`@a ${RECENT}`), sequence: NAMES_SEQUENCE }, NOW), false, "already on it");
  assert.equal(namesEligible(brand(`@a ${RECENT}`, { language: "it" }), NOW), false);
  assert.equal(namesEligible({ ...brand(`@a ${RECENT}`), audience: "creator" }, NOW), false);
});

test("one creator: named, linked, what Linkable does in a sentence, and one small question", () => {
  const row = { ...brand(`@gqueralezf ${RECENT}`, { distinctCreators: "1" }), sequence: NAMES_SEQUENCE };
  const out = compose(row, 0);
  assert.equal(out.subject, "@gqueralezf posted about ZENOTTIC Eyewear");
  assert.match(out.text, /^Hi,\n\n@gqueralezf posted about ZENOTTIC Eyewear recently:\nhttps:\/\/www\.instagram\.com\/p\/DgCvUhuDI8Y\/\n\nCreators who post without being asked/);
  assert.match(out.text, /free product, a fee or commission\. There's no monthly fee for creators you bring yourself\.\n\nWant me to send you the link to set it up\?/);
  assert.ok(!/GoAffPro/.test(out.text), "no more telling them what their affiliate app gets wrong");
  assert.ok(!/\{\{|undefined/.test(out.text));
});

test("several creators: up to three named, the rest counted, and the list offered", () => {
  const list = [1, 2, 3, 4].map((i) => `@c${i} ${RECENT}`).join("\n");
  const v = namesVariables(brand(list, { distinctCreators: "6", affiliateApp: "none" }));
  assert.match(v.namesLine, /^@c\d, @c\d, @c\d and 3 others posted about ZENOTTIC Eyewear in the last few months\./);
  assert.match(v.namesOffer, /Want the full list, with a link to each post\?$/);
  const two = namesVariables(brand(`@a ${RECENT}\n@b ${RECENT}`, { distinctCreators: "2" }));
  assert.match(two.namesLine, /^@a and @b posted|^@b and @a posted/);
});

test("the names email follows up on the same days as the old one", () => {
  const sent = new Date("2026-11-30T10:00:00Z");
  assert.deepEqual(nextDue(NAMES_SEQUENCE, 0, sent), nextDue("brand_b", 0, sent));
  const row = { ...brand(`@a ${RECENT}`), sequence: NAMES_SEQUENCE, step: 1, subject: "@a posted about ZENOTTIC Eyewear" };
  const follow = compose(row, 1);
  assert.equal(follow.subject, "Re: @a posted about ZENOTTIC Eyewear");
  assert.match(follow.text, /In case this got buried: @a posted about ZENOTTIC Eyewear here\nhttps:\/\/www\.instagram\.com\/p\/DgCvUhuDI8Y\//);
  assert.match(follow.text, /No card needed to start:\nhttps:\/\/app\.linkable\.link\/auth\/brand\/sign-up\?utm_source=outreach&utm_medium=email&utm_campaign=brand_names&email=info%40zenottic\.com/);
});

test("a help-desk receipt is an auto-reply, a person's answer is not", () => {
  assert.equal(looksLikeAutoReply({}, "Hi , Thanks for reaching out! One of our stylists will be in touch with you shortly. In a hurry? In the meantime, feel free to browse through our help resources below"), true);
  assert.equal(looksLikeAutoReply({}, "We've received your message and our team will get back to you within 2 business days."), true);
  assert.equal(looksLikeAutoReply({}, "Hi Luca, yes please send the list over. Thanks, Anna"), false);
});

test("a brand switched from the old email at its third email sees the creators first", async () => {
  const { switchedFrom, sequenceAtStep } = await import("../lib/direct-outreach.js");
  const old = { ...brand(`@a ${RECENT}`), step: 2, subject: "ZENOTTIC + GoAffPro" };
  const row = { ...old, sequence: NAMES_SEQUENCE, variables: switchedFrom(old) };
  assert.equal(row.variables.previousSequence, "brand_b");
  assert.equal(sequenceAtStep(row, 1), "brand_b", "the reply agent rebuilds what they really got");
  assert.equal(sequenceAtStep(row, 2), NAMES_SEQUENCE);
  const next = compose(row, 2);
  assert.equal(next.subject, "Re: ZENOTTIC + GoAffPro");
  assert.match(next.text, /@a posted about ZENOTTIC Eyewear here/);
  assert.match(compose(row, 3).text, /Last one from me/);
  assert.equal(switchedFrom({ ...old, step: 0 }).previousSequence, undefined, "a first email has nothing to remember");
});
