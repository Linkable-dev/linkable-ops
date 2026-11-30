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

/** Whether this person should get the names email instead of the old one. */
export function namesEligible(row, now = new Date()) {
  if (row?.audience !== "brand" || (row.step || 0) !== 0) return false;
  if (!["brand_a", "brand_b"].includes(row.sequence)) return false;
  if (String(row.variables?.language || "en").toLowerCase() !== "en") return false;
  const [newest] = namedCreators(row);
  if (!newest?.url || !newest.at) return false;
  return (new Date(now) - newest.at) / 86400000 <= RECENT_DAYS;
}

const joinHandles = (hs) => (hs.length < 2 ? hs.join("") : `${hs.slice(0, -1).join(", ")} and ${hs[hs.length - 1]}`);

/** The variables the names email reads, added to what the worker sent. */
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
  const app = String(v.affiliateApp || "").trim();
  const hasApp = app && app.toLowerCase() !== "none";
  return {
    ...v,
    namesSubject: `${shown[0]} posted about ${brand}`,
    namesLine: many
      ? `${who} posted about ${brand} in the last 90 days. The most recent:\n${creators[0].url}`
      : `${who} posted about ${brand} recently:\n${creators[0].url}`,
    namesWhy: hasApp
      ? `You run ${app}, but as far as I can tell they haven't joined it, so they get nothing back when someone buys because of them.`
      : "I couldn't see an affiliate programme on your site, so as far as I can tell they get nothing back when someone buys because of them.",
    // What a "yes" gets is what the reply agent can send by itself: the list
    // when there is one, otherwise how to start.
    // A shop that runs an affiliate app already has links and commission, so
    // it is not told about them.
    namesOffer: many
      ? "Creators who post without being asked are the easiest ones to turn into regulars. Want the list, with a link to each post?"
      : hasApp
        ? "Creators who post without being asked are the easiest ones to turn into regulars. Want me to show you how to get creators like that posting for you every month?"
        : "Creators who post without being asked are the easiest ones to turn into regulars. Linkable gives each one their own link, so you see what they sell and pay commission only on sales. Want me to show you how it works?",
    namesNudge: many
      ? `Did you get a chance to look at ${shown[0]}'s post? Happy to send the list over if it's useful.`
      : `Did you get a chance to look at ${shown[0]}'s post? Happy to show you how to turn that into regular posts if it's useful.`,
  };
}
