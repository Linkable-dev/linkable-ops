// Creators for brands nobody was seen posting about (30 Nov 2026).
//
// 74 brands in our countries had no creator tagging them in 90 days: the
// worker already paid to read their tagged posts when it scored them, so
// reading again would mostly buy the same nothing. Most of them asked for
// creators themselves (an open call or a creator programme page). What we can
// truthfully offer them is creators already on Linkable, in their country,
// who post about what they sell. Free: it reads the product database.
//
// They get the "matches" email, a sibling of the names email
// (outreach-names.js): three creators by handle, and their profiles on a "yes"
// (variables.creatorList, which the reply agent sends by itself).

import crypto from "node:crypto";
import { postDate } from "./outreach-quality.js";

export const MATCHES_SEQUENCE = "brand_matches";
const CALL_FRESH_DAYS = 60;
const PICK_FROM = 30; // rotate among the best this many, so brands do not all get the same three

const COUNTRY = {
  GB: { word: "UK", names: ["UNITED KINGDOM", "UK", "GB", "GREAT BRITAIN", "ENGLAND", "SCOTLAND", "WALES", "NORTHERN IRELAND"] },
  US: { word: "US", names: ["UNITED STATES", "US", "USA", "UNITED STATES OF AMERICA"] },
};

const VERTICAL_WORDS = {
  FASHION_ACCESSORIES: "fashion and accessories",
  BEAUTY_SKINCARE: "beauty and skincare",
  BABY_PARENTING: "baby and parenting",
  HEALTH_WELLNESS: "health and wellness",
  HOME_LIVING: "home and interiors",
  FOOD_BEVERAGE: "food and drink",
  FITNESS_SPORTS: "fitness",
  PETS: "pets",
  TECHNOLOGY: "tech",
  LUXURY: "luxury",
  TRAVEL: "travel",
};

const num = (v) => {
  const n = Number.parseFloat(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

/** Live, completed creators with an Instagram handle, from the product database. */
export async function loadCreatorPool(query) {
  const run = query || (await import("./cloudsql.js")).cloudSqlQuery;
  const { rows } = await run(
    `SELECT LOWER(i.instagram_username) AS handle,
            UPPER(COALESCE(NULLIF(i.location_country, ''), NULLIF(i.country, ''), '')) AS country,
            COALESCE(i.niche, '') AS niche,
            i.instagram_followers_count AS followers,
            i.instagram_engagement_rate AS engagement
       FROM influencers i
       JOIN users u ON u.id = i.user_id
      WHERE u.deleted = 'infinity' AND u.status = 7
        AND i.deleted = '-infinity' AND i.disqualified_at IS NULL
        AND COALESCE(i.instagram_username, '') <> ''`,
    [], "prod");
  return rows.map((r) => ({
    handle: String(r.handle || "").replace(/^@/, "").trim(),
    country: r.country,
    niches: String(r.niche).split("|").map((s) => s.trim()).filter(Boolean),
    followers: num(r.followers),
    engagement: num(r.engagement),
  })).filter((c) => /^[\w.]{2,30}$/.test(c.handle));
}

/** Three creators for one brand, or fewer when the pool is thin. Pure. */
export function pickCreators(pool, { country, vertical, seed, n = 3 }) {
  const place = COUNTRY[String(country || "").toUpperCase()];
  if (!place || !vertical) return [];
  const fits = pool
    .filter((c) => place.names.includes(c.country) && c.niches.includes(vertical) && c.followers >= 1000)
    // Reach that is real: followers, weighted by how many of them engage.
    .map((c) => ({ ...c, score: Math.log10(c.followers) * (1 + Math.min(c.engagement, 15) / 5) }))
    .sort((a, b) => b.score - a.score || a.handle.localeCompare(b.handle))
    .slice(0, PICK_FROM);
  if (fits.length < n) return fits;
  const start = crypto.createHash("sha1").update(String(seed)).digest().readUInt32BE(0) % fits.length;
  const step = Math.max(1, Math.floor(fits.length / n));
  return Array.from({ length: n }, (_, i) => fits[(start + i * step) % fits.length]);
}

/** Whether this brand gets the matches email. `lead` is its prospector_leads row. */
export function matchesEligible(row, lead) {
  if (row?.audience !== "brand" || (row.step || 0) !== 0) return false;
  if (!["brand_a", "brand_b"].includes(row.sequence)) return false;
  if (String(row.variables?.language || "en").toLowerCase() !== "en") return false;
  return !!(lead && COUNTRY[String(lead.country || "").toUpperCase()] && VERTICAL_WORDS[lead.vertical_effective]);
}

/** The variables the matches email reads. */
export function matchesVariables(row, lead, creators, now = new Date()) {
  const v = row.variables || {};
  const brand = String(v.companyName || "").trim() || "your shop";
  const call = lead?.intent_signal === "open_call" ? (lead.intent_posted_at ? new Date(lead.intent_posted_at) : postDate(lead.intent_post_url)) : null;
  const freshCall = call && (new Date(now) - call) / 86400000 <= CALL_FRESH_DAYS;
  const intro = freshCall
    ? "Saw you're looking for creators."
    : lead?.intent_signal === "program_page"
      ? "Saw you run a creator programme."
      : `Had a look at ${brand}.`;
  const words = VERTICAL_WORDS[lead.vertical_effective];
  const place = COUNTRY[String(lead.country).toUpperCase()].word;
  const handles = creators.map((c) => `@${c.handle}`);
  const count = ["", "One creator", "Two creators", "Three creators"][handles.length] || `${handles.length} creators`;
  return {
    ...v,
    matchesSubject: `${words} creators for ${brand}`.replace(/^./, (c) => c.toUpperCase()),
    matchesIntro: intro,
    matchesLine: `${count} on Linkable who post about ${words} in the ${place}:\n${handles.join("\n")}`,
    matchesHow: "They apply for whatever you offer: free product, a fee or commission. There's nothing to pay up front.",
    matchesOffer: handles.length > 1 ? "Want me to send their profiles over?" : "Want me to send their profile over?",
    matchesNudge: `Did you get a chance to look at ${handles.join(", ").replace(/, ([^,]*)$/, " and $1")}? Happy to send their profiles over if it's useful.`,
    // What the reply agent sends on a "yes".
    creatorList: creators.map((c) => `@${c.handle} https://www.instagram.com/${c.handle}/`).join("\n"),
    matchedCreators: handles.join(","),
  };
}
