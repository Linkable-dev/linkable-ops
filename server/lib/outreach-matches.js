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

export const VERTICAL_WORDS = {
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

/** Three creators for one brand, or fewer when the pool is thin. With
 *  `anyCountry`, creators in any country we work in count (the brand
 *  acquisition emails widen to that when a brand's own country is thin). Pure. */
export function pickCreators(pool, { country, vertical, seed, n = 3, anyCountry = false }) {
  const place = anyCountry
    ? { names: Object.values(COUNTRY).flatMap((c) => c.names) }
    : COUNTRY[String(country || "").toUpperCase()];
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

/** Whether this brand gets the matches email. `lead` is its prospector_leads
 *  row. Any step: since 1 Dec 2026 a brand part-way through the old email
 *  switches to this one at its next step. */
export function matchesEligible(row, lead) {
  if (row?.audience !== "brand") return false;
  if (!["brand_a", "brand_b"].includes(row.sequence)) return false;
  if (String(row.variables?.language || "en").toLowerCase() !== "en") return false;
  return !!(lead && COUNTRY[String(lead.country || "").toUpperCase()] && VERTICAL_WORDS[lead.vertical_effective]);
}

/** "12k", "1.4k", "950". */
export function followersShort(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v < 1e7 ? 1 : 0).replace(/\.0$/, "")}m`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(v < 1e4 ? 1 : 0).replace(/\.0$/, "")}k`;
  return String(Math.round(v));
}

/** What the matches email needs, kept on the row: who, and the facts about
 *  them. The sentences are written at send time (matchesCopy), so the wording
 *  can change without touching rows already waiting. */
export function matchesVariables(row, lead, creators, now = new Date()) {
  const v = row.variables || {};
  const brand = String(v.companyName || "").trim() || "your shop";
  const call = lead?.intent_signal === "open_call" ? (lead.intent_posted_at ? new Date(lead.intent_posted_at) : postDate(lead.intent_post_url)) : null;
  const freshCall = call && (new Date(now) - call) / 86400000 <= CALL_FRESH_DAYS;
  const intro = freshCall
    ? "Saw you're looking for creators."
    : lead?.intent_signal === "program_page"
      ? "Saw you run a creator programme."
      : "";
  return {
    ...v,
    companyName: v.companyName || brand,
    matchesIntro: intro,
    matchesWords: VERTICAL_WORDS[lead.vertical_effective],
    matchesPlace: COUNTRY[String(lead.country).toUpperCase()].word,
    matchedCreators: creators.map((c) => `@${c.handle}`).join(","),
    matchedFollowers: creators.map((c) => Math.round(Number(c.followers) || 0)).join(","),
    // What the reply agent sends on a "yes".
    creatorList: creators.map((c) => `@${c.handle} https://www.instagram.com/${c.handle}/`).join("\n"),
  };
}

/**
 * The sentences of the matches email, from what matchesVariables kept.
 *
 * Rewritten 1 Dec 2026 after 0 replies from 48 brands: the profiles are in
 * the email itself, with their size, so the brand can judge them without
 * writing back; the one question is whether they want to start. Every
 * follow-up stands on its own, because a brand switched over from the old
 * email never saw the first one.
 */
export function matchesCopy(row, signupLink) {
  const v = row.variables || {};
  const brand = String(v.companyName || "").trim() || "your shop";
  const handles = String(v.matchedCreators || "").split(",").map((h) => h.trim()).filter(Boolean);
  const followers = String(v.matchedFollowers || "").split(",").map((n) => Number(n) || 0);
  const words = v.matchesWords;
  const place = v.matchesPlace;
  if (!handles.length || !words || !place) return v;
  const count = ["", "One creator", "Two creators", "Three creators"][handles.length] || `${handles.length} creators`;
  const profiles = handles.map((h, i) => {
    const size = followers[i] ? `, ${followersShort(followers[i])} followers` : "";
    return `${h}${size}\nhttps://www.instagram.com/${h.slice(1)}/`;
  }).join("\n");
  const opening = [v.matchesIntro, `${count} on Linkable who post about ${words} in the ${place}:`].filter(Boolean).join(" ");
  return {
    ...v,
    matchesSubject: `${place} creators for ${brand}`,
    matchesOpening: opening,
    matchesProfiles: profiles,
    matchesHow: `If ${brand} posts a campaign, creators like them apply for whatever you offer: free product, a fee or commission. Applications usually start within a day, and the first 30 days are free.`,
    matchesOffer: "Want the link to set it up?",
    matchesNudge: `${count} on Linkable who post about ${words} in the ${place}, in case they're useful for ${brand}:\n${profiles}\n\nYou can post a campaign for creators like them in a few minutes, free for the first 30 days:\n${signupLink}`,
    matchesLast: `If you ever want ${words} creators in the ${place} posting about ${brand}, this is where to start:\n${signupLink}`,
  };
}
