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

test("only an English first email with a recent named creator gets the names email", () => {
  assert.equal(namesEligible(brand(`@a ${RECENT}`), NOW), true);
  assert.equal(namesEligible(brand(`@a ${OLD}`), NOW), false, "post too old");
  assert.equal(namesEligible(brand(""), NOW), false, "nobody to name");
  assert.equal(namesEligible({ ...brand(`@a ${RECENT}`), step: 1 }, NOW), false, "already started");
  assert.equal(namesEligible(brand(`@a ${RECENT}`, { language: "it" }), NOW), false);
  assert.equal(namesEligible({ ...brand(`@a ${RECENT}`), audience: "creator" }, NOW), false);
});

test("one creator: named, linked, and the offer is how it works", () => {
  const row = { ...brand(`@gqueralezf ${RECENT}`, { distinctCreators: "1" }), sequence: NAMES_SEQUENCE };
  const out = compose(row, 0);
  assert.equal(out.subject, "@gqueralezf posted about ZENOTTIC Eyewear");
  assert.match(out.text, /^Hi,\n\n@gqueralezf posted about ZENOTTIC Eyewear recently:\nhttps:\/\/www\.instagram\.com\/p\/DgCvUhuDI8Y\/\n\nYou run GoAffPro/);
  assert.match(out.text, /Want me to show you how to get creators like that posting for you every month\?/);
  assert.ok(!/pay commission only on sales/.test(out.text), "a shop with an affiliate app already has that");
  const noApp = compose({ ...row, variables: { ...row.variables, affiliateApp: "none" } }, 0);
  assert.match(noApp.text, /their own link, so you see what they sell and pay commission only on sales\. Want me to show you how it works\?/);
  assert.ok(!/\{\{|undefined/.test(out.text));
});

test("several creators: up to three named, the rest counted, and the list offered", () => {
  const list = [1, 2, 3, 4].map((i) => `@c${i} ${RECENT}`).join("\n");
  const v = namesVariables(brand(list, { distinctCreators: "6", affiliateApp: "none" }));
  assert.match(v.namesLine, /^@c\d, @c\d, @c\d and 3 others posted about ZENOTTIC Eyewear in the last 90 days\./);
  assert.match(v.namesWhy, /^I couldn't see an affiliate programme/);
  assert.match(v.namesOffer, /Want the list, with a link to each post\?$/);
  const two = namesVariables(brand(`@a ${RECENT}\n@b ${RECENT}`, { distinctCreators: "2" }));
  assert.match(two.namesLine, /^@a and @b posted|^@b and @a posted/);
});

test("the names email follows up on the same days as the old one", () => {
  const sent = new Date("2026-11-30T10:00:00Z");
  assert.deepEqual(nextDue(NAMES_SEQUENCE, 0, sent), nextDue("brand_b", 0, sent));
  const row = { ...brand(`@a ${RECENT}`), sequence: NAMES_SEQUENCE, step: 1, subject: "@a posted about ZENOTTIC Eyewear" };
  const follow = compose(row, 1);
  assert.equal(follow.subject, "Re: @a posted about ZENOTTIC Eyewear");
  assert.match(follow.text, /Did you get a chance to look at @a's post\?/);
});

test("a help-desk receipt is an auto-reply, a person's answer is not", () => {
  assert.equal(looksLikeAutoReply({}, "Hi , Thanks for reaching out! One of our stylists will be in touch with you shortly. In a hurry? In the meantime, feel free to browse through our help resources below"), true);
  assert.equal(looksLikeAutoReply({}, "We've received your message and our team will get back to you within 2 business days."), true);
  assert.equal(looksLikeAutoReply({}, "Hi Luca, yes please send the list over. Thanks, Anna"), false);
});
