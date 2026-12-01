// The brand email that names the creators (test from 30 Nov 2026).
//
// The first brand email asked a question ("how will you know which creators
// sold?") and 41 brands gave 0 replies. This one opens with the thing we
// actually have: the creators we saw posting about the brand, by handle, with
// one of their posts. A "yes" is answered by the reply agent with the list
// (variables.creatorList), so the whole loop runs with nobody touching it.
//
// Who gets it: an English-language brand with at least one named creator whose
// newest post is from the last 90 days. Everyone else keeps the old email.
// Pure: the variables are worked out from what the worker already handed over.

import { postDate } from "./outreach-quality.js";

export const NAMES_SEQUENCE = "brand_names";
const RECENT_DAYS = 90;

/** The creators in a row's list: [{ handle, url, at }], newest post first. */
export function namedCreators(row) {
  const lines = String(row?.variables?.creatorList || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (const line of lines) {
    const [handle, url = ""] = line.split(/\s+/);
    if (!/^@[\w.]+$/.test(handle || "")) continue;
    if (out.some((c) => c.handle === handle)) continue;
    out.push({ handle, url, at: postDate(url) });
  }
  return out.sort((a, b) => (b.at?.getTime() || 0) - (a.at?.getTime() || 0));
}

/** Whether this person should get the names email instead of the old one.
 *  Any step: since 1 Dec 2026 a brand part-way through the old email switches
 *  to this one at its next step. */
export function namesEligible(row, now = new Date()) {
  if (row?.audience !== "brand") return false;
  if (!["brand_a", "brand_b"].includes(row.sequence)) return false;
  if (String(row.variables?.language || "en").toLowerCase() !== "en") return false;
  const [newest] = namedCreators(row);
  if (!newest?.url || !newest.at) return false;
  return (new Date(now) - newest.at) / 86400000 <= RECENT_DAYS;
}

const joinHandles = (hs) => (hs.length < 2 ? hs.join("") : `${hs.slice(0, -1).join(", ")} and ${hs[hs.length - 1]}`);

/** The brand sign up, address filled in, marked as this email. */
export function brandSignupLink(row, campaign) {
  const params = new URLSearchParams({ utm_source: "outreach", utm_medium: "email", utm_campaign: campaign });
  const email = String(row?.to_email || "").trim();
  if (email) params.set("email", email);
  return `https://app.linkable.link/auth/brand/sign-up?${params}`;
}

/**
 * The variables the names email reads, added to what the worker sent.
 *
 * Rewritten 1 Dec 2026 after 0 replies from 48 brands: no more telling the
 * brand what its affiliate app gets wrong. It opens with the creators, says
 * in one sentence what Linkable does with them, and asks one small question.
 * Every follow-up stands on its own, because a brand switched over from the
 * old email never saw the first one.
 */
export function namesVariables(row) {
  const v = row.variables || {};
  const brand = String(v.companyName || "").trim() || "your shop";
  const creators = namedCreators(row);
  const shown = creators.slice(0, 3).map((c) => c.handle);
  const total = Math.max(Number.parseInt(v.distinctCreators, 10) || 0, creators.length);
  const others = total - shown.length;
  const who = others > 0
    ? `${shown.join(", ")} and ${others} ${others === 1 ? "other" : "others"}`
    : joinHandles(shown);
  const many = shown.length + Math.max(0, others) > 1;
  const link = brandSignupLink(row, "brand_names");
  return {
    ...v,
    namesSubject: `${shown[0]} posted about ${brand}`,
    namesLine: many
      ? `${who} posted about ${brand} in the last few months. The most recent:\n${creators[0].url}`
      : `${shown[0]} posted about ${brand} recently:\n${creators[0].url}`,
    namesWhy: `Creators who post without being asked are the easiest ones to turn into regulars. With Linkable you send them one link, they apply, and you choose what they get: free product, a fee or commission. There's no monthly fee for creators you bring yourself.`,
    // What a "yes" gets is what the reply agent can send by itself: the list
    // when there is one, otherwise the sign up link.
    namesOffer: many ? "Want the full list, with a link to each post?" : "Want me to send you the link to set it up?",
    namesNudge: `In case this got buried: ${shown[0]} posted about ${brand} here\n${creators[0].url}\n\nIf you'd like more posts like that, you can invite ${many ? "them" : shown[0]} on Linkable for free product or commission, and see what each one sells. No card needed to start:\n${link}`,
    namesLast: `If you ever want ${shown[0]} and creators like them posting about ${brand} regularly, this is where to start:\n${link}`,
  };
}
