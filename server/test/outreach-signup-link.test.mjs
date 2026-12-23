import { test } from "node:test";
import assert from "node:assert/strict";
import { startLinkFor, withSignupLink } from "../lib/outreach-answers.js";

// 30 Nov 2026: the bare app address opened the brand log in page, and the two
// creators who asked for the link never signed up.
test("a creator gets the website's creators page, marked as outreach", () => {
  const url = new URL(startLinkFor({ audience: "creator", to_email: "yasmine@gmail.com" }));
  assert.equal(url.origin + url.pathname, "https://www.linkable.link/creators");
  assert.equal(url.searchParams.get("email"), null);
  assert.equal(url.searchParams.get("utm_source"), "outreach");
  assert.equal(url.searchParams.get("utm_campaign"), "creator_reply");
});

test("a brand gets the website's home page", () => {
  const url = new URL(startLinkFor({ audience: "brand", to_email: "info@shop.com" }));
  assert.equal(url.origin + url.pathname, "https://www.linkable.link/");
  assert.equal(url.searchParams.get("utm_campaign"), "brand_reply");
});

test("only the bare app address is swapped, wherever it sits in the sentence", () => {
  const row = { audience: "creator", to_email: "a@b.com" };
  const link = startLinkFor(row);
  assert.equal(withSignupLink("Sure, here it is: https://app.linkable.link\n\nIt takes a few minutes.", row),
    `Sure, here it is: ${link}\n\nIt takes a few minutes.`);
  assert.equal(withSignupLink("Start here: https://app.linkable.link.", row), `Start here: ${link}.`);
  assert.equal(withSignupLink("See https://www.linkable.link/pitch", row), "See https://www.linkable.link/pitch");
  assert.equal(withSignupLink("https://app.linkable.link/influencers/pitch", row), "https://app.linkable.link/influencers/pitch");
});
