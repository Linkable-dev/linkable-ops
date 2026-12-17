// Where a strategic partner has put their link ("permanent link placements",
// one of the plan's week-8 targets: 75).
//
// A partner's link is linkable.link/r/<their handle or code>. For every
// partner who has activated we keep a short list of their pages and look at
// them again every few days:
//   page    - a page we can read ourselves: the links in their bio when we
//             found them (a link-in-bio page, their site), the page research
//             found them on, and any page a person on the team adds. Free.
//   profile - their social profile, read through the provider (0.2 credits),
//             a fortnight after they activate and then once a month, inside
//             the day's credits. It also brings bio links that are new.
// A placement counts while the link was there the last time we looked.

import { supabase } from "./supabase.js";
import { cloudSqlQuery } from "./cloudsql.js";
import { enrichProfile, COSTS, PLATFORMS } from "./influencers-club.js";
import { TABLE as CANDIDATES, readSettings, spentToday, addSpend } from "./strategic-partners.js";
import { readPage, urlProblem } from "./partner-web.js";

export const PLACEMENTS = "strategic_partner_placements";
const PAGE_EVERY_DAYS = 3;
const PROFILE_FIRST_AFTER_DAYS = 14;
const PROFILE_EVERY_DAYS = 30;
const PAGES_PER_RUN = 10;
const PROFILES_PER_RUN = 3;
const PROFILE_URL = {
  instagram: (h) => `https://www.instagram.com/${h}/`,
  tiktok: (h) => `https://www.tiktok.com/@${h}`,
  youtube: (h) => `https://www.youtube.com/@${h}`,
};

/** The names a partner's link can end in, lower case. Pure. */
export function linkNames(partner) {
  return [partner.handle, partner.code].map((v) => String(v || "").trim().toLowerCase()).filter((v) => v.length >= 2);
}

/** Whether a page's text carries this partner's link. Pure. */
export function hasPartnerLink(text, names) {
  if (!names.length) return false;
  const body = String(text || "").replace(/\\\//g, "/").replace(/%2F/gi, "/");
  for (const m of body.matchAll(/linkable\.link\/r\/([a-z0-9._-]{2,40})/gi)) {
    if (names.includes(m[1].toLowerCase().replace(/[.]+$/, ""))) return true;
  }
  return false;
}

/** Partners who have activated, with what their link ends in. */
export async function activePartners(query = cloudSqlQuery, target = "prod") {
  const { rows } = await query(
    `select p.user_id::text as user_id, lower(u.email) as email, p.activated_at, p.link_expires_at,
            lower(coalesce(nullif(i.instagram_username, ''), i.username)) as handle,
            (select r.referral_code from referrals r
              where r.referrer_user_id = p.user_id and r.deleted = '-infinity' limit 1) as code
       from pitch_partners p
       join users u on u.id = p.user_id and u.deleted = 'infinity'
       left join influencers i on i.user_id = p.user_id
      where p.programme = 'strategic' and p.status = 'approved' and p.activated_at is not null`, [], target);
  return rows;
}

async function watch(rows) {
  if (!rows.length) return 0;
  const { error, data } = await supabase.from(PLACEMENTS).upsert(rows, { onConflict: "user_id,url", ignoreDuplicates: true }).select("id");
  if (error) throw new Error(error.message);
  return data?.length || 0;
}

/** Start watching the pages we already know for each partner. */
export async function seedPlacements(partners) {
  const emails = partners.map((p) => p.email).filter(Boolean);
  if (!emails.length) return 0;
  const { data, error } = await supabase.from(CANDIDATES).select("email,platform,handle,links,source_url").in("email", emails);
  if (error) throw new Error(error.message);
  const byEmail = new Map((data || []).map((c) => [String(c.email).toLowerCase(), c]));
  const rows = [];
  for (const p of partners) {
    const c = byEmail.get(p.email);
    if (!c) continue;
    const pages = [...(Array.isArray(c.links) ? c.links : []), c.source_url].filter((u) => u && !urlProblem(u));
    for (const url of [...new Set(pages)].slice(0, 6)) rows.push({ user_id: p.user_id, email: p.email, kind: "page", url });
    if (PLATFORMS.includes(c.platform)) {
      rows.push({ user_id: p.user_id, email: p.email, kind: "profile", url: PROFILE_URL[c.platform](c.handle), platform: c.platform, handle: c.handle });
    }
  }
  return watch(rows);
}

const daysAgo = (n, now) => new Date(new Date(now).getTime() - n * 86400000).toISOString();

async function record(row, seen, now, note = null) {
  const at = new Date(now).toISOString();
  const { error } = await supabase.from(PLACEMENTS).update({
    last_checked_at: at, checks: (row.checks || 0) + 1, note,
    ...(seen ? { last_seen_at: at, first_seen_at: row.first_seen_at || at } : {}),
  }).eq("id", row.id);
  if (error) throw new Error(error.message);
}

/**
 * Look at the pages that are due. Pages are free; profiles cost credits and
 * are only read while the pipeline switch is on and the day has credits left.
 */
export async function checkPlacements({ query = cloudSqlQuery, read = readPage, lookup = enrichProfile, now = new Date(), until = Infinity } = {}) {
  const partners = await activePartners(query);
  const out = { partners: partners.length, added: 0, pages: 0, profiles: 0, found: 0 };
  if (!partners.length) return out;
  out.added = await seedPlacements(partners);
  const byUser = new Map(partners.map((p) => [p.user_id, p]));

  const { data: pages, error } = await supabase.from(PLACEMENTS).select("*").eq("kind", "page")
    .or(`last_checked_at.is.null,last_checked_at.lt.${daysAgo(PAGE_EVERY_DAYS, now)}`)
    .order("last_checked_at", { ascending: true, nullsFirst: true }).limit(PAGES_PER_RUN);
  if (error) throw new Error(error.message);
  for (const row of pages || []) {
    if (Date.now() > until) break;
    const partner = byUser.get(row.user_id);
    if (!partner) { await record(row, false, now, "No longer a partner."); continue; }
    const text = await read(row.url);
    const seen = hasPartnerLink(text, linkNames(partner));
    await record(row, seen, now, text ? null : "The page could not be read.");
    out.pages += 1;
    if (seen) out.found += 1;
  }

  const settings = await readSettings();
  if (!settings.partner_pipeline) return out;
  let budget = settings.partner_daily_credits - await spentToday(now);
  // The first look waits a fortnight: time to have put the link somewhere.
  // Asked for by id, so newer partners cannot crowd the ones that are due.
  const oldEnough = partners.filter((p) => new Date(p.activated_at).toISOString() <= daysAgo(PROFILE_FIRST_AFTER_DAYS, now)).map((p) => p.user_id);
  if (!oldEnough.length) return out;
  const { data: profiles, error: e2 } = await supabase.from(PLACEMENTS).select("*").eq("kind", "profile").in("user_id", oldEnough)
    .or(`last_checked_at.is.null,last_checked_at.lt.${daysAgo(PROFILE_EVERY_DAYS, now)}`)
    .order("last_checked_at", { ascending: true, nullsFirst: true }).limit(20);
  if (e2) throw new Error(e2.message);
  for (const row of profiles || []) {
    if (Date.now() > until || out.profiles >= PROFILES_PER_RUN || budget < COSTS.CREDITS_PER_PROFILE) break;
    const partner = byUser.get(row.user_id);
    if (!partner) { await record(row, false, now, "No longer a partner."); continue; }
    const got = await lookup(row.handle, { platform: row.platform });
    if (!got.ok) {
      if (got.stop) { out.stopped = got.code; break; }
      await record(row, false, now, `The profile could not be read (${got.code}).`);
      continue;
    }
    budget -= got.creditsSpent;
    await addSpend(got.creditsSpent, now);
    out.profiles += 1;
    const names = linkNames(partner);
    const seen = hasPartnerLink(`${got.biography} ${got.links.join(" ")}`, names);
    await record(row, seen, now);
    if (seen) out.found += 1;
    // Bio links we have not seen before are worth a look of their own.
    out.added += await watch(got.links.filter((u) => !urlProblem(u) && !/linkable\.link\/r\//i.test(u))
      .map((url) => ({ user_id: row.user_id, email: row.email, kind: "page", url })));
  }
  return out;
}

/** A page a person on the team adds for a partner, by the partner's email. */
export async function addPlacementPage({ email, url, admin = null, query = cloudSqlQuery } = {}) {
  const fail = (message, status = 400) => { const e = new Error(message); e.status = status; throw e; };
  const address = String(email || "").trim().toLowerCase();
  const page = String(url || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) fail("Enter the partner’s email address.");
  if (urlProblem(page)) fail("Enter the full address of a public page, starting with https://.");
  const partner = (await activePartners(query)).find((p) => p.email === address);
  if (!partner) fail("Nobody with that address has activated a partner invitation.", 404);
  const added = await watch([{ user_id: partner.user_id, email: address, kind: "page", url: page, added_by: admin?.name || admin?.email || "team" }]);
  if (!added) fail("That page is already being watched for this partner.", 409);
  return { ok: true };
}

/** For the goals: partners whose link was there at the last look. */
export async function placementNumbers() {
  const { data, error } = await supabase.from(PLACEMENTS).select("user_id,last_seen_at,last_checked_at").limit(5000);
  if (error) throw new Error(error.message);
  const placed = new Set();
  const watched = new Set();
  let pages = 0;
  for (const r of data || []) {
    watched.add(r.user_id);
    if (r.last_seen_at && r.last_seen_at === r.last_checked_at) { placed.add(r.user_id); pages += 1; }
  }
  return { partners: placed.size, pages, watched: watched.size };
}

/** The pages where a link is, newest first, paged by the server. */
export async function listPlacements({ limit = 25, offset = 0 } = {}) {
  const { data, error, count } = await supabase.from(PLACEMENTS)
    .select("id,email,kind,url,added_by,first_seen_at,last_seen_at,last_checked_at", { count: "exact" })
    .not("last_seen_at", "is", null).order("last_seen_at", { ascending: false }).order("id", { ascending: true })
    .range(offset, offset + limit - 1);
  if (error) throw new Error(error.message);
  return { items: (data || []).map((r) => ({ ...r, there: r.last_seen_at === r.last_checked_at })), total: count || 0 };
}
