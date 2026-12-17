// Strategic partners found outside the social platforms: owners of creator
// communities, people who sell creator courses and resources, newsletters and
// podcasts for creators ("Pillar 1: Creator Partners", 16 Dec 2026, which
// asks for communities and public-web research beside the social search).
//
//   research - once a working day, Claude searches the web for one kind of
//              person in one country and names the ones it found, each with
//              their own site. Behind its own team switch
//              (partner_web_research), off until somebody turns it on.
//   address  - we read their site ourselves and take an address that is
//              published on it, never one a model gave us; Hunter then has
//              to call it valid. No published, valid address: left out.
// From there they are judged and written to like everybody else
// (lib/strategic-partners.js).

import { lookup as dnsLookup } from "node:dns/promises";
import { supabase } from "./supabase.js";
import { claudeMessage } from "./anthropic.js";
import { hunterVerify } from "./founder-address.js";
import { TABLE, COUNTRIES, kept, keep, patch, costOf, addAiSpend, readSettings } from "./strategic-partners.js";

// We say who we are, as the main app does when it reads a brand's site.
export const USER_AGENT = "Mozilla/5.0 (compatible; LinkableBot/1.0; +https://www.linkable.link/bot)";
// Long pages keep their address in the footer, so a page is read whole up to this.
const PAGE_BYTES = 2_500_000;

/** Why an address must not be fetched; "" when it may. Only public https
 *  pages by name: nothing local, no bare IP, no odd port. Pure. */
export function urlProblem(raw) {
  let u;
  try { u = new URL(String(raw || "")); } catch { return "not an address"; }
  if (u.protocol !== "https:") return "not https";
  if (u.port && u.port !== "443") return "an unusual port";
  if (u.username || u.password) return "carries a login";
  const host = u.hostname.toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return "not a public site name";
  if (/(^|\.)(localhost|local|internal|lan|home|corp)$/.test(host)) return "not a public site name";
  return "";
}

/** An address on a private, local or link-local network. Pure. */
export function privateAddress(ip) {
  const a = String(ip || "").toLowerCase();
  if (a.includes(":")) {
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return privateAddress(mapped[1]);
    return a === "::" || a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
  }
  const n = a.split(".").map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  return n[0] === 0 || n[0] === 10 || n[0] === 127 || n[0] >= 224
    || (n[0] === 100 && n[1] >= 64 && n[1] <= 127)
    || (n[0] === 169 && n[1] === 254)
    || (n[0] === 172 && n[1] >= 16 && n[1] <= 31)
    || (n[0] === 192 && n[1] === 168);
}

/** Whether a public-looking name leads somewhere public. */
async function leadsOutside(url, resolve) {
  try {
    const found = await resolve(new URL(url).hostname, { all: true });
    return found.length > 0 && found.every((f) => !privateAddress(f.address));
  } catch {
    return false;
  }
}

const HOPS = 3;

/**
 * A public page's text, or "" when it cannot be read. Never throws. Every
 * address on the way, the first and each redirect, has to be a public https
 * page by name that does not lead to a private network.
 */
export async function readPage(url, { fetchImpl = fetch, ms = 8000, resolve = dnsLookup } = {}) {
  const signal = AbortSignal.timeout(ms);
  let at = String(url || "");
  try {
    for (let hop = 0; hop <= HOPS; hop++) {
      if (urlProblem(at) || !await leadsOutside(at, resolve)) return "";
      const res = await fetchImpl(at, {
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
        redirect: "manual", signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get("location");
        if (!next) return "";
        at = new URL(next, at).toString();
        continue;
      }
      if (!res.ok) return "";
      if (!/html|text|json/i.test(res.headers.get("content-type") || "html")) return "";
      const text = await res.text();
      return text.slice(0, PAGE_BYTES);
    }
    return "";
  } catch {
    return "";
  }
}

const NOT_A_MAILBOX = /\.(png|jpe?g|gif|webp|svg|css|js)$/i;
const NOT_THEIRS = /(^|\.)(sentry\.io|wixpress\.com|example\.(com|org)|domain\.com|email\.com|godaddy\.com|squarespace\.com|shopify\.com|mailchimp\.com)$/i;
const NO_REPLY = /^(no-?reply|do-?not-?reply|noreply|mailer-daemon|postmaster|abuse|privacy|legal|dpo|billing|accounts?|jobs|careers|press)@/i;
const SHARED = /^(info|hello|hi|hey|contact|team|support|admin|office|enquir(y|ies)|inquir(y|ies)|mail|help)@/i;

/** An address hidden by Cloudflare's "email protection": hex bytes, the
 *  first one the key every other is XORed with. "" when it is not one. Pure. */
export function shieldedEmail(hex) {
  const h = String(hex || "");
  if (!/^([0-9a-f]{2}){6,130}$/i.test(h)) return "";
  const key = parseInt(h.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < h.length; i += 2) out += String.fromCharCode(parseInt(h.slice(i, i + 2), 16) ^ key);
  return /^[\x21-\x7e]+@[\x21-\x7e]+$/.test(out) ? out : "";
}

/** The addresses published on a page, the most personal first. Pure. */
export function emailsIn(html, site = "") {
  const text = String(html || "")
    .replace(/(?:data-cfemail=["']|\/cdn-cgi\/l\/email-protection#)([0-9a-f]+)/gi, (all, hex) => `${all} ${shieldedEmail(hex)} `)
    .replace(/&#64;|&#x40;|&commat;/gi, "@").replace(/%40/g, "@");
  const found = new Set();
  for (const m of text.matchAll(/[a-z0-9][a-z0-9._%+-]{0,62}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi)) {
    const email = m[0].toLowerCase().replace(/^(mailto:)/, "");
    const domain = email.split("@")[1];
    if (NOT_A_MAILBOX.test(email) || NOT_THEIRS.test(domain) || NO_REPLY.test(email)) continue;
    found.add(email);
  }
  const own = String(site || "").toLowerCase().replace(/^www\./, "");
  const rank = (e) => (SHARED.test(e) ? 2 : 0) + (own && e.endsWith(`@${own}`) ? 0 : 1);
  return [...found].sort((a, b) => rank(a) - rank(b)).slice(0, 5);
}

/** "skool.com/ugc-club": a page's address as the name we know it by. Pure. */
export function pageKey(raw) {
  try {
    const u = new URL(String(raw || ""));
    const path = u.pathname.replace(/\/+$/, "").toLowerCase();
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${path}`.slice(0, 180);
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- research --

// What is looked for, in turn. `kind` is only a hint for the reader of the
// list: the segment is decided later, with everybody else's.
export const WEB_TOPICS = [
  { kind: "community", text: "communities for content creators, UGC creators or influencers (on Skool, Circle, Discord, Facebook groups, or a paid membership) that help members land brand deals" },
  { kind: "course", text: "online courses, templates, media kit or pitch template shops and other paid resources that teach creators how to pitch brands and get paid partnerships" },
  { kind: "newsletter", text: "newsletters and blogs written for content creators about the creator economy, brand deals and creator income, run by a named person with their own site" },
  { kind: "coach", text: "coaches and mentors for UGC creators and influencers who have their own website and a coaching programme" },
  { kind: "ugc", text: "UGC coaches and UGC educators: people who teach beginners how to become a UGC creator and get paid by brands, with their own website" },
  { kind: "podcast", text: "podcasts and YouTube channels for content creators about getting brand deals and earning as a creator, whose host has their own website" },
  { kind: "influencer-coach", text: "influencer coaches and Instagram or TikTok growth educators who teach influencers how to work with brands and monetise, with their own website" },
  { kind: "media-kit", text: "people who sell media kit templates, rate cards, pitch email templates or brand outreach guides to content creators from their own site" },
  { kind: "micro", text: "educators who teach micro-influencers and small creators (under 10k followers) how to land their first paid brand collaborations" },
  { kind: "niche", text: "creators who teach other creators in one niche (travel, food, beauty, fashion, fitness, parenting or books) how to pitch and work with brands in that niche" },
];
// Finding people is the small model's work (17 Dec 2026: the same look cost
// about 4 cents on it and about 25 on the model that scores, and found people
// just as fitting). Scoring each person stays on QUALIFY_MODEL.
export const WEB_MODEL = "claude-haiku-5-5";
const WEB_PRICE = { in: 0.1, out: 0.5 };
const WEB_PEOPLE = 6;
const WEB_SEARCHES = 4;
// The web is where these people are found (Luca, 17 Dec 2026), so it runs
// through the working day: a look every half hour while fewer than
// WEB_WAITING_ENOUGH people wait to be read, each a different kind of person
// or country. A look costs about 30 cents.
export const WEB_RUNS_A_DAY = 28;
const WEB_WAITING_ENOUGH = 40;

// Pages on somebody else's platform: no contact address of the person's own
// is published there, so they are not a "website" we can read one from.
const PLATFORM_HOSTS = /(^|\.)(apple\.com|spotify\.com|youtube\.com|youtu\.be|instagram\.com|tiktok\.com|facebook\.com|linkedin\.com|x\.com|twitter\.com|pinterest\.com|substack\.com|beehiiv\.com|medium\.com|skool\.com|circle\.so|discord\.(com|gg)|patreon\.com|gumroad\.com|stan\.store|linktr\.ee|beacons\.ai|etsy\.com|amazon\.[a-z.]+|udemy\.com|skillshare\.com|teachable\.com|thinkific\.com|kajabi\.com|podia\.com|netlify\.app|vercel\.app|carrd\.co|notion\.site|google\.com)$/i;

/** Whether an address is a person's or business's own site. Pure. */
export function ownSite(raw) {
  try { return !PLATFORM_HOSTS.test(new URL(String(raw || "")).hostname.toLowerCase().replace(/^www\./, "")); } catch { return false; }
}

export function nextWebSearch(state = {}) {
  let best = null;
  WEB_TOPICS.forEach((t, i) => {
    for (const country of Object.keys(COUNTRIES)) {
      const key = `${i}:${country}`;
      const runs = Number(state[key]) || 0;
      if (!best || runs < best.runs) best = { key, country, runs, ...t };
    }
  });
  return best;
}

const WEB_RULES = `You research for Linkable, whose tool Pitch helps content creators find brands and send them pitches. We are looking for people who teach or lead OTHER content creators, to invite them to try Pitch.

Search the web for the kind of person described in the request. We prefer people based in the country given, and most pages do not say where somebody is based: keep a person whose country you could not tell, and leave out only those the pages show are based somewhere else. Do not spend a search on checking a country. For each one you are confident teaches or leads creators, give:
- name: the person's name, or the name of the community, course or publication when no person is named.
- first_name: the person's first name when a person is plainly named; otherwise an empty string.
- url: the page of the community, course, newsletter or programme itself.
- website: the person's or the business's OWN website on their own domain, where a contact address is likely to be published (a contact or about page). It can be the same as url. Not a social profile, a podcast or newsletter platform page, a marketplace or a course platform. Somebody with no website of their own is left out.
- audience: the number of members, subscribers or students when the page states one; otherwise 0.
- country: "UK" or "US" when the pages show where they are based; otherwise an empty string.
- description: two or three plain sentences on who they teach and what, from what the pages say. No praise, no guesses.

Leave out: brands, agencies that sell to brands, tools and software, large media companies, anyone who does not teach or lead creators, anyone the pages show is based in another country, and anyone on the "already known" list. Never invent a person, a page or a number: if you did not see it in a search result, leave it out. Fewer real people is better than more doubtful ones.

End your answer with a JSON array in a \`\`\`json block and nothing after it. An empty array when you found nobody.`;

/** The people in the model's answer. Anything that is not a plain record
 *  with a public page is dropped. Pure. */
export function peopleIn(text) {
  const body = String(text || "");
  const fenced = [...body.matchAll(/```json\s*([\s\S]*?)```/g)].pop()?.[1];
  const raw = fenced ?? body.slice(body.lastIndexOf("["), body.lastIndexOf("]") + 1);
  let list;
  try { list = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const p of list) {
    if (!p || typeof p !== "object") continue;
    const url = String(p.url || "").trim();
    const website = String(p.website || url).trim();
    if (urlProblem(url) || urlProblem(website) || !ownSite(website)) continue;
    const name = String(p.name || "").replace(/\s+/g, " ").trim().slice(0, 120);
    const description = String(p.description || "").replace(/\s+/g, " ").trim().slice(0, 900);
    if (!name || description.length < 30) continue;
    out.push({
      name, url, website, description,
      first_name: /^[\p{L}'-]{2,20}$/u.test(String(p.first_name || "").trim()) ? String(p.first_name).trim() : "",
      audience: Number.isFinite(Number(p.audience)) && Number(p.audience) > 0 ? Math.round(Number(p.audience)) : null,
      country: ["UK", "US"].includes(p.country) ? p.country : "",
    });
  }
  return out.slice(0, WEB_PEOPLE);
}

const day = (now = new Date()) => new Date(now).toISOString().slice(0, 10);

/**
 * One web search for one kind of person in one country, WEB_RUNS_A_DAY times a day at most
 * and only while the team's switch is on. The people it names are kept as
 * "found"; nobody is written to from here.
 */
export async function researchWeb({ ask = claudeMessage, now = new Date(), force = false } = {}) {
  const settings = await readSettings();
  if (!settings.partner_web_research) return { off: true };
  const value = await kept("partner_web_state");
  const state = value && typeof value === "object" ? value : {};
  const today = state.day === day(now) ? Number(state.count) || 1 : 0;
  if (!force && today >= WEB_RUNS_A_DAY) return { skipped: "already looked today" };
  if (!force) {
    const { count } = await supabase.from(TABLE).select("id", { count: "exact", head: true }).eq("platform", "web").in("status", ["found", "enriched"]);
    if ((count || 0) >= WEB_WAITING_ENOUGH) return { skipped: "enough people are waiting to be read" };
  }
  const pick = nextWebSearch(state.runs || {});

  const { data: knownRows } = await supabase.from(TABLE).select("handle,full_name").eq("platform", "web").order("found_at", { ascending: false }).limit(2000);
  const known = (knownRows || []).map((r) => r.handle);
  const knownNames = (knownRows || []).map((r) => (r.full_name ? `${r.full_name} (${r.handle})` : r.handle));
  // The day is taken before the search: a run that is cut short must not be
  // paid for again an hour later.
  await keep("partner_web_state", { ...state, day: day(now), count: today + 1, runs: { ...(state.runs || {}), [pick.key]: pick.runs + 1 } });

  const res = await ask({
    model: WEB_MODEL,
    system: WEB_RULES,
    maxTokens: 6000,
    temperature: null, // not accepted by this model
    outputConfig: { effort: "low" },
    tools: [{ type: "web_search_20260318", name: "web_search", max_uses: WEB_SEARCHES }],
    messages: [{
      role: "user",
      content: `Find up to ${WEB_PEOPLE}: ${pick.text}.\nCountry: ${COUNTRIES[pick.country]}.\n\nAlready known, leave these out:\n${knownNames.slice(0, 400).join("\n") || "(nobody yet)"}`,
    }],
    signal: AbortSignal.timeout(50_000),
  });
  const cost = costOf(res.usage, WEB_PRICE) + (Number(res.usage?.server_tool_use?.web_search_requests) || 0) * 0.01;
  await addAiSpend(cost, now);
  // A turn the service paused part-way has no list yet; it is not resumed
  // (the function has a minute) and tomorrow's search starts afresh.
  if (res.stop_reason !== "end_turn") return { topic: pick.kind, country: pick.country, found: 0, stopped: res.stop_reason, cost };

  const text = (res.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const seen = new Set(known);
  const rows = [];
  for (const p of peopleIn(text)) {
    const handle = pageKey(p.url);
    if (!handle || seen.has(handle)) continue;
    seen.add(handle);
    rows.push({
      handle, platform: "web", country: p.country || pick.country, search: `web: ${pick.kind}`, source_url: p.url,
      full_name: p.name, first_name: p.first_name || null, followers: p.audience, biography: p.description,
      category: pick.kind, links: [p.website], status: "found",
      // On every row: a key missing from one row of a list is sent as null.
      ai_cost_usd: rows.length ? 0 : Math.round(cost * 10000) / 10000,
    });
  }
  if (rows.length) {
    const { error } = await supabase.from(TABLE).upsert(rows, { onConflict: "platform,handle", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return { topic: pick.kind, country: pick.country, found: rows.length, cost };
}

// ---------------------------------------------------------------- address --

// Where a site says how to reach its owner, the likeliest first.
const CONTACT_WORDS = [/contact|get[-_\s]?in[-_\s]?touch|say[-_\s]?hello|email[-_\s]?me|reach/i, /work[-_\s]?with|collab|partner|hire|booking|enquir|inquir/i, /about|meet|hello|bio|story|press|media/i];
const CONTACT_PATHS = ["/contact", "/about", "/contact-us", "/work-with-me", "/about-me"];
// Pages read for one person, and the time they may take in all.
const PAGES_EACH = 7;
const PAGES_MS = 14_000;

/** The pages of a site worth reading for an address: the links on a page
 *  that go to the same site and look like "contact", "work with me" or
 *  "about", the likeliest first. Pure. */
export function contactLinks(html, pageUrl) {
  let base;
  try { base = new URL(pageUrl); } catch { return []; }
  const host = base.hostname.toLowerCase().replace(/^www\./, "");
  const found = new Map();
  for (const m of String(html || "").matchAll(/<a\b[^>]*?href=["']([^"'#\s]+)[^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    let u;
    try { u = new URL(m[1].replace(/&amp;/g, "&"), base); } catch { continue; }
    if (u.protocol !== "https:" || u.hostname.toLowerCase().replace(/^www\./, "") !== host) continue;
    if (/\.(pdf|jpe?g|png|gif|webp|zip|mp4|mp3)$/i.test(u.pathname) || u.pathname === "/" ) continue;
    const words = `${u.pathname} ${m[2].replace(/<[^>]+>/g, " ")}`;
    const rank = CONTACT_WORDS.findIndex((re) => re.test(words));
    if (rank < 0) continue;
    u.hash = ""; u.search = "";
    const key = u.toString();
    if (!found.has(key) || found.get(key) > rank) found.set(key, rank);
  }
  return [...found].sort((a, b) => a[1] - b[1] || a[0].length - b[0].length).map(([url]) => url).slice(0, 6);
}
const ADDRESS_PER_RUN = 4;
const VERIFY_MS = 20_000;

/** Whether an address is on the person's own site's domain
 *  ("ada@ada.com" for ada.com or learn.ada.com). Pure. */
export function ownDomain(email, website) {
  let host;
  try { host = new URL(String(website || "")).hostname.toLowerCase().replace(/^www\./, ""); } catch { return false; }
  const domain = String(email || "").toLowerCase().split("@")[1] || "";
  return Boolean(domain) && (host === domain || host.endsWith(`.${domain}`));
}

/** An address we write to: one the checker confirms, or one the person
 *  publishes on their own domain whose mail server accepts everything, so
 *  the checker cannot tell (Luca, 17 Dec 2026). Pure. */
export function addressAccepted(verdict, email, website) {
  return verdict === "valid" || (verdict === "accept_all" && ownDomain(email, website));
}

/** "ada@adateaches.com" for Ada at adateaches.com (or shop.adateaches.com):
 *  the likeliest address of a named person on their own site. "" when there
 *  is no plain first name or the site is not their own. Pure. */
export function guessedEmail(firstName, website) {
  const first = String(firstName || "").trim().toLowerCase();
  if (!/^[a-z]{2,20}$/.test(first) || !ownSite(website)) return "";
  let host;
  try { host = new URL(String(website)).hostname.toLowerCase(); } catch { return ""; }
  host = host.replace(/^(www|shop|store|learn|courses?|academy|app|go|join|members?|community|blog)\./, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? `${first}@${host}` : "";
}

/** The checker's verdict, or "timeout" when it takes too long to wait for. */
async function inTime(verify, email) {
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r("timeout"), VERIFY_MS); });
  try { return await Promise.race([verify(email), late]); } finally { clearTimeout(timer); }
}

/** The address published on a person's own site, read by us. */
export async function publishedEmail(website, { read = (u) => readPage(u, { ms: 4000 }), also = "", now = Date.now } = {}) {
  let base;
  try { base = new URL(website); } catch { return ""; }
  const site = base.hostname.toLowerCase().replace(/^www\./, "");
  const started = now();
  const seen = new Set();
  // The site's own front page and the page the person was found on first,
  // then the pages they link to as "contact" or "about", then the usual
  // addresses of such pages for a site whose menu we could not read.
  const queue = [website, also].filter(Boolean);
  const usual = CONTACT_PATHS.map((p) => `${base.origin}${p}`);
  let linked = false;
  while (queue.length && seen.size < PAGES_EACH && now() - started < PAGES_MS) {
    const page = queue.shift();
    const key = page.replace(/\/+$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    const html = await read(page);
    const emails = emailsIn(html, site);
    if (emails.length) return emails[0];
    if (!linked && html) { linked = true; queue.push(...contactLinks(html, page), ...usual); }
    if (!queue.length && !linked) { linked = true; queue.push(...usual); }
  }
  return "";
}

/** An address for the people research found: published on their site and
 *  called valid by Hunter, or they are left out. */
export async function addressWebCandidates({ read, verify = hunterVerify, limit = ADDRESS_PER_RUN, until = Infinity } = {}) {
  // Least recently touched first, so one that had to wait goes to the back.
  const { data, error } = await supabase.from(TABLE).select("id,handle,links,source_url,first_name").eq("platform", "web").eq("status", "found")
    .order("updated_at", { ascending: true }).limit(limit);
  if (error) throw new Error(error.message);
  const out = { looked: 0, kept: 0 };
  for (const row of data || []) {
    if (Date.now() > until) break;
    const website = row.links?.[0] || row.source_url;
    const email = await publishedEmail(website, { ...(read ? { read } : {}), also: row.source_url || "" });
    out.looked += 1;
    const at = new Date().toISOString();
    if (!email) {
      // No address on the site: a named person on their own domain is tried
      // at firstname@, and kept only when the checker confirms the mailbox.
      const guess = guessedEmail(row.first_name, website);
      const sure = guess ? await inTime(verify, guess) : "";
      if (sure === "stop") { out.stopped = "the address checker"; out.looked -= 1; break; }
      if (sure === "valid") {
        out.kept += 1; out.guessed = (out.guessed || 0) + 1;
        await patch(row.id, { status: "enriched", email: guess, email_status: "valid", skip_reason: null, enriched_at: at });
        continue;
      }
      await patch(row.id, { status: "no_email", skip_reason: "No address is published on their site.", enriched_at: at });
      continue;
    }
    const verdict = await inTime(verify, email);
    // The checker is out of credits or refusing us: try this person again later.
    if (verdict === "stop") { out.stopped = "the address checker"; out.looked -= 1; break; }
    // Too slow to wait for inside this run: they stay, and go to the back.
    if (verdict === "timeout") { await patch(row.id, { email }); out.looked -= 1; out.waiting = (out.waiting || 0) + 1; continue; }
    const valid = addressAccepted(verdict, email, website);
    if (valid) out.kept += 1;
    await patch(row.id, {
      status: valid ? "enriched" : "no_email", email, email_status: verdict,
      skip_reason: valid ? null : "The address could not be confirmed.", enriched_at: at,
    });
  }
  return out;
}
