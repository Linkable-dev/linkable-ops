import { test } from "node:test";
import assert from "node:assert/strict";
import { signupLinkFor, withSignupLink } from "../lib/outreach-answers.js";

// 30 Nov 2026: the bare app address opened the brand log in page, and the two
// creators who asked for the link never signed up.
test("a creator gets the creator sign up, filled in and marked as outreach", () => {
  const url = new URL(signupLinkFor({ audience: "creator", to_email: "yasmine@gmail.com" }));
  assert.equal(url.origin + url.pathname, "https://app.linkable.link/auth/creator/sign-up");
  assert.equal(url.searchParams.get("email"), "yasmine@gmail.com");
  assert.equal(url.searchParams.get("utm_source"), "outreach");
  assert.equal(url.searchParams.get("utm_campaign"), "creator_reply");
});

test("a brand gets the brand sign up", () => {
  const url = new URL(signupLinkFor({ audience: "brand", to_email: "info@shop.com" }));
  assert.equal(url.pathname, "/auth/brand/sign-up");
  assert.equal(url.searchParams.get("utm_campaign"), "brand_reply");
});

test("only the bare app address is swapped, wherever it sits in the sentence", () => {
  const row = { audience: "creator", to_email: "a@b.com" };
  const link = signupLinkFor(row);
  assert.equal(withSignupLink("Sure, here it is: https://app.linkable.link\n\nIt takes a few minutes.", row),
    `Sure, here it is: ${link}\n\nIt takes a few minutes.`);
  assert.equal(withSignupLink("Start here: https://app.linkable.link.", row), `Start here: ${link}.`);
  assert.equal(withSignupLink("See https://www.linkable.link/pitch", row), "See https://www.linkable.link/pitch");
  assert.equal(withSignupLink("https://app.linkable.link/influencers/pitch", row), "https://app.linkable.link/influencers/pitch");
});
