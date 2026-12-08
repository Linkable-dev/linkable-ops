// Brand emails to the founder's own address, not the shop's support inbox.
//
// By 8 Dec 2026, 81 brands had been emailed with no real reply. 44 of the 63
// live ones went to info@ or hello@, which at a small shop is the customer
// support queue: the one "reply" was Mother Root's help desk asking us to rate
// its service. The founder reads their own address.
//
// How the address is found, cheapest first, and nothing is ever sent to a guess:
//   1. A name: the company's current directors from the UK register (the
//      prospector worker writes them on the lead, `directors`), else the
//      founder name read off the shop's About page.
//   2. A guess on the brand's own domain: first@, first.last@, firstlast@.
//      Only patterns that contain the first name, so the greeting fits the
//      address (outreach-quality.js drops a name the address contradicts).
//   3. A check of each guess with Hunter's verifier (credits already paid
//      for). Only "valid" is kept. A domain that accepts every address
//      ("accept_all") cannot be checked, so nothing is guessed there: one
//      bounce pauses ALL sending, the app's own mail shares the domain.
//
// Then the person is moved (moveToFounders): a brand not yet written to is
// readdressed before its first email; a brand already written to at the old
// inbox starts again at the founder's address and the old one stops.

import { supabase } from "./supabase.js";

const LEADS = "prospector_leads";
const OUTBOX = "prospector_outbox";
const SETTINGS = "prospector_settings";

const DEFAULT_COUNTRIES = ["GB", "US", "IT", "ES"];
// Checks per run, and the run's own clock (the function has 60 s).
export const CHECKS_PER_RUN = 12;
export const MAX_CHECKS_PER_BRAND = 4;
const RUN_BUDGET_MS = 45_000;

// Inboxes that are not a person. A named address (lucy@, emma@) is left alone.
const GENERIC_LOCAL = /^(info|hello|hi|hey|contact|contactus|team|support|help|sales|admin|enquiries|enquiry|inquiries|office|mail|email|collab|collabs|business|partnerships?|pr|brand|brands|bookings?|management|marketing|shop|store|service|customerservice|customercare|care|orders?|website|web|family|learn|hydrate|woof|social|community|press|wholesale|studio|official|online|general|ask|questions?|us|you|yo|howdy|holla|love|thehive)$/i;
const WEBMAIL = /^(gmail|googlemail|hotmail|outlook|live|yahoo|icloud|me|aol|proton|protonmail|msn|ymail|mail)\./i;

// Words a scraper takes for a name ("Customer Customer Reviews", "Where", "Hello").
const NOT_A_NAME = new Set(["customer", "customers", "where", "hello", "hi", "team", "there", "our", "the", "we", "shop", "store", "founder", "owner", "reviews", "about", "meet", "made", "when", "making", "contact", "welcome", "home"]);

export function isGenericInbox(email) {
  const [local = "", domain = ""] = String(email || "").toLowerCase().split("@");
  return GENERIC_LOCAL.test(local.split("+")[0]) || WEBMAIL.test(domain);
}

const ascii = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z-]/g, "");

export function plausible(first) {
  const f = String(first || "").trim();
  return /^[\p{L}][\p{L}'-]{1,14}$/u.test(f) && !NOT_A_NAME.has(f.toLowerCase());
}

/** The people to try, best first: a director who is also the named founder,
 *  the other directors, then the named founder alone. At most two. */
export function namesFor(lead) {
  const founder = String(lead.founder_name || "").trim().split(/\s+/);
  const founderFirst = plausible(founder[0]) ? founder[0] : "";
  const founderLast = founderFirst && founder.length > 1 && plausible(founder[founder.length - 1]) ? founder[founder.length - 1] : "";
  const directors = (Array.isArray(lead.directors) ? lead.directors : [])
    .filter((d) => plausible(d?.first))
    .map((d) => ({ first: d.first, last: String(d.last || "").split(/\s+/).pop() || "" }));
  const same = (d) => founderFirst && d.first.toLowerCase() === founderFirst.toLowerCase();
  const people = [...directors.filter(same), ...directors.filter((d) => !same(d))];
  if (founderFirst && !people.some(same)) people.push({ first: founderFirst, last: founderLast });
  // A name found on the web with a source that says this person founded or
  // owns the brand (founder-names.js) goes first: it was looked up for this.
  const found = plausible(lead.founder_found_first)
    ? [{ first: lead.founder_found_first, last: String(lead.founder_found_last || "").split(/\s+/).pop() || "" }] : [];
  const seen = new Set(found.map((p) => p.first.toLowerCase()));
  return [...found, ...people.filter((p) => !seen.has(p.first.toLowerCase()))].slice(0, 2);
}

/** The brand's own mail domains: the inbox's (it receives mail), then the
 *  shop's, never a webmail provider. */
export function domainsFor(lead) {
  const out = [];
  const fromEmail = String(lead.contact_email || "").toLowerCase().split("@")[1] || "";
  const site = String(lead.domain || "").toLowerCase().replace(/^www\./, "");
  for (const d of [fromEmail, site]) {
    if (d && !WEBMAIL.test(d) && !out.includes(d)) out.push(d);
  }
  return out;
}

/** The guesses, in the order they are checked. */
export function guessesFor(lead) {
  const people = namesFor(lead);
  const domains = domainsFor(lead);
  const out = [];
  for (const domain of domains) {
    for (const p of people) {
      const f = ascii(p.first);
      const l = ascii(p.last);
      if (f.length < 2) continue;
      out.push({ email: `${f}@${domain}`, first: p.first, domain });
      if (l.length >= 2) {
        out.push({ email: `${f}.${l}@${domain}`, first: p.first, domain });
        out.push({ email: `${f}${l}@${domain}`, first: p.first, domain });
      }
    }
  }
  // Each person's plainest guess first, on every domain, then the rest.
  const plain = out.filter((g) => !g.email.split("@")[0].includes(".") && people.some((p) => ascii(p.first) === g.email.split("@")[0]));
  return [...plain, ...out.filter((g) => !plain.includes(g))].slice(0, MAX_CHECKS_PER_BRAND);
}

/** Hunter's verdict on one address: valid, invalid, accept_all, webmail,
 *  disposable, unknown; or "stop" when Hunter refuses (no key, no credits). */
export async function hunterVerify(email, { fetchImpl = fetch, key = process.env.HUNTER_API_KEY } = {}) {
  if (!key) return "stop";
  const url = `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}&api_key=${key}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(25_000) }).catch(() => null);
    if (!res) return "unknown";
    // 202: still checking, ask again once.
    if (res.status === 202 && attempt === 0) { await new Promise((r) => setTimeout(r, 3000)); continue; }
    if ([401, 403, 429].includes(res.status)) return "stop";
    if (!res.ok) return "unknown";
    const body = await res.json().catch(() => ({}));
    return String(body?.data?.status || "unknown");
  }
  return "unknown";
}

async function countries() {
  const { data } = await supabase.from(SETTINGS).select("value").eq("key", "outreach_countries").maybeSingle();
  const v = data?.value;
  return Array.isArray(v) && v.length && v.every((c) => typeof c === "string" && c.length === 2) ? v.map((c) => c.toUpperCase()) : DEFAULT_COUNTRIES;
}

/** Leads worth a look: ours to write to, with a shop inbox, never looked at.
 *  Brands already in the outbox first: they are being written to right now. */
async function candidates(limit = 60) {
  const { data, error } = await supabase.from(LEADS)
    .select("handle,brand_name,domain,contact_email,founder_name,directors,country,tier,company_number,founder_found_first,founder_found_last")
    .in("tier", ["A", "B"]).in("country", await countries())
    .not("contact_email", "is", null).is("founder_checked_at", null)
    .order("first_seen_at", { ascending: false }).limit(400);
  if (error) throw new Error(error.message);
  const leads = data || [];
  const emails = leads.map((l) => String(l.contact_email).toLowerCase());
  const inOutbox = new Set();
  for (let i = 0; i < emails.length; i += 100) {
    const { data: rows } = await supabase.from(OUTBOX).select("to_email").in("to_email", emails.slice(i, i + 100));
    for (const r of rows || []) inOutbox.add(String(r.to_email).toLowerCase());
  }
  return leads
    .sort((a, b) => Number(inOutbox.has(String(b.contact_email).toLowerCase())) - Number(inOutbox.has(String(a.contact_email).toLowerCase())))
    .slice(0, limit);
}

async function mark(handle, fields) {
  const { error } = await supabase.from(LEADS).update({ founder_checked_at: new Date().toISOString(), ...fields }).eq("handle", handle);
  if (error) console.error("founder-address: saving a lead failed:", error.message);
}

/** Look for founder addresses, spending at most `checks` verifications. */
export async function findFounders({ checks = CHECKS_PER_RUN, verify = hunterVerify, deadline = Date.now() + RUN_BUDGET_MS } = {}) {
  const out = { looked: 0, found: 0, accept_all: 0, not_found: 0, no_name: 0, personal: 0, checks: 0, log: [] };
  for (const lead of await candidates()) {
    if (out.checks >= checks || Date.now() > deadline) break;
    if (!isGenericInbox(lead.contact_email)) {
      await mark(lead.handle, { founder_status: "personal_already" });
      out.personal += 1;
      continue;
    }
    // A UK company whose directors the worker has not read yet: wait for them.
    if (lead.company_number && lead.directors == null) continue;
    const guesses = guessesFor(lead);
    if (!guesses.length) {
      await mark(lead.handle, { founder_status: "no_name" });
      out.no_name += 1;
      continue;
    }
    if (out.checks + Math.min(guesses.length, 2) > checks) break;
    out.looked += 1;
    let found = null;
    let spent = 0;
    const catchAll = new Set();
    let stopped = false;
    for (const g of guesses) {
      if (catchAll.has(g.domain)) continue;
      const verdict = await verify(g.email);
      if (verdict === "stop") { stopped = true; break; }
      spent += 1;
      if (verdict === "valid") { found = g; break; }
      if (verdict === "accept_all") catchAll.add(g.domain);
    }
    out.checks += spent;
    if (stopped) { out.stopped = "the address checker refused (no key or no credits left)"; break; }
    if (found) {
      await mark(lead.handle, { founder_status: "found", founder_email: found.email, founder_first_name: found.first, founder_checks: spent });
      out.found += 1;
      out.log.push(`${lead.contact_email} -> ${found.email}`);
    } else {
      const status = catchAll.size ? "accept_all" : "not_found";
      await mark(lead.handle, { founder_status: status, founder_checks: spent });
      out[status] += 1;
    }
  }
  return out;
}

// Variables the sender keeps for itself about where a row has been; a new
// row starts clean of them (direct-outreach.js switchedFrom).
const ROW_STATE = ["previousSequence", "switchedAtStep"];

/** The row's variables, addressed to the founder. */
export function readdressed(variables, firstName, oldEmail) {
  const v = { ...(variables || {}) };
  for (const k of ROW_STATE) delete v[k];
  const word = String(v.greeting || "Hi").trim().split(/\s+/)[0].replace(/,$/, "") || "Hi";
  v.greeting = `${word} ${firstName},`;
  v.firstName = firstName;
  v.previousAddress = oldEmail;
  return v;
}

// A row in one of these states is not moved: they answered, asked us to stop,
// or the address was refused. Their wish covers the whole brand.
const LEAVE = new Set(["replied", "unsubscribed", "bounced"]);

/** Send each found founder the brand email instead of the shop inbox. */
export async function moveToFounders({ dryRun = false, now = new Date() } = {}) {
  const out = { moved_before_first: 0, restarted: 0, left: 0, waiting: 0, log: [] };
  const { data: leads, error } = await supabase.from(LEADS)
    .select("handle,contact_email,founder_email,founder_first_name")
    .eq("founder_status", "found").is("founder_moved_at", null).limit(100);
  if (error) throw new Error(error.message);
  for (const lead of leads || []) {
    const oldEmail = String(lead.contact_email || "").toLowerCase();
    const { data: rows } = await supabase.from(OUTBOX).select("*").in("to_email", [lead.contact_email, oldEmail]).limit(1);
    const row = rows?.[0];
    // Not handed over yet: the row is readdressed when it arrives.
    if (!row) { out.waiting += 1; continue; }
    const stamp = new Date(now).toISOString();
    if (LEAVE.has(row.status) || row.audience !== "brand") {
      if (!dryRun) await supabase.from(LEADS).update({ founder_moved_at: stamp, founder_status: `left: ${row.status}` }).eq("handle", lead.handle);
      out.left += 1;
      continue;
    }
    // Already being written to at that address (another lead shares it).
    const { data: taken } = await supabase.from(OUTBOX).select("id").eq("to_email", lead.founder_email).limit(1);
    if (taken?.length) {
      if (!dryRun) await supabase.from(LEADS).update({ founder_moved_at: stamp, founder_status: "left: founder already written to" }).eq("handle", lead.handle);
      out.left += 1;
      continue;
    }
    const variables = readdressed(row.variables, lead.founder_first_name, row.to_email);
    if ((row.step || 0) === 0 && row.status === "active") {
      out.log.push(`${row.to_email} -> ${lead.founder_email} (before the first email)`);
      out.moved_before_first += 1;
      if (dryRun) continue;
      const { error: e } = await supabase.from(OUTBOX).update({ to_email: lead.founder_email, variables, updated_at: stamp }).eq("id", row.id);
      if (e) { console.error("founder-address: readdressing failed:", e.message); continue; }
    } else {
      out.log.push(`${row.to_email} -> ${lead.founder_email} (starts again, old inbox stopped)`);
      out.restarted += 1;
      if (dryRun) continue;
      const { error: e } = await supabase.from(OUTBOX).insert({
        audience: "brand", sequence: row.sequence, to_email: lead.founder_email, handle: row.handle,
        variables, auto: row.auto, status: "active", step: 0, next_at: stamp,
      });
      if (e) { console.error("founder-address: starting the founder failed:", e.message); continue; }
      if (row.status === "active") {
        await supabase.from(OUTBOX).update({ status: "done", stop_reason: "moved to the founder's own address", updated_at: stamp }).eq("id", row.id);
      }
    }
    await supabase.from(LEADS).update({ founder_moved_at: stamp }).eq("handle", lead.handle);
  }
  return out;
}

/** First emails to hold back this round: brands handed over in the last day
 *  to a shop inbox whose founder has not been looked for yet. Held, not
 *  stopped: the next round sends them, to whichever address was found. */
export async function founderHolds(now = new Date()) {
  const since = new Date(new Date(now).getTime() - 24 * 3600 * 1000).toISOString();
  const { data: rows } = await supabase.from(OUTBOX).select("to_email")
    .eq("audience", "brand").eq("status", "active").eq("step", 0).gte("created_at", since).limit(200);
  const inboxes = (rows || []).map((r) => r.to_email).filter(isGenericInbox);
  if (!inboxes.length) return new Set();
  const { data: leads } = await supabase.from(LEADS).select("contact_email")
    .in("contact_email", inboxes).is("founder_checked_at", null).in("tier", ["A", "B"]);
  return new Set((leads || []).map((l) => String(l.contact_email).toLowerCase()));
}
