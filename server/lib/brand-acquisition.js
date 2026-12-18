// The Brand Acquisition Sequence ("Brand Acquisition: 6-touchpoint sequence",
// Federico, 15 Dec 2026).
//
// Creators pitch brands through Linkable. A brand that neither registered
// nor is talking to a creator gets, five days after the creators' own
// outreach to it has ended, six emails from the team over 30 days (days 1,
// 4, 8, 14, 21 and 30). The wording is lib/brand-acquisition-copy.js, word
// for word from the spec; our own sender (lib/direct-outreach.js) sends it
// from brand@ in rounds of its own.
//
// This file is everything around the emails, in the spec's order:
//   find     - the brands creators pitched, read from the main app (read
//              only), and why each one may or may not be written to
//              (`eligibility`, `dedupe`). No scoring: the rules and nothing
//              else.
//   analyse  - one Claude call per brand, from the brand's own facts only,
//              for the words the spec leaves open (creator type, product,
//              industry, four subjects, a sentence per creator). Never the
//              creator who pitched, never the pitch.
//   enrol    - once per brand, ever (the ledger, by brand and by domain),
//              with three creators already on Linkable for email 2.
//   hold     - before every send: registered brands stop, a brand a creator
//              is writing to again waits, a live conversation waits, a dead
//              or opted-out address stops (`checkHolds`).
//   replies  - founder-led. The sequence stops, and the founder gets the
//              reply, the exchange and a suggested answer. Nothing is ever
//              sent to the brand automatically (`founderReply`).
//
// Team settings, all OFF until somebody turns them on:
//   brand_acquisition           - look up, analyse and enrol.
//   brand_acquisition_auto_send - write to them. While it is off a brand
//                                 that is ready waits, analysed and readable
//                                 on the page, and no email of this sequence
//                                 leaves.
// And: brand_acquisition_new_per_day, brand_acquisition_ai_usd_per_day,
// brand_acquisition_replies_to.

import { claudeMessage } from "./anthropic.js";
import { store, rate, readSignups } from "./brand-newsletter.js";
import { normalizeDomain } from "./outbound-attribution.js";
import { refusal } from "./outreach-quality.js";
import { loadCreatorPool, pickCreators } from "./outreach-matches.js";
import { pickCaseStudy } from "./case-studies.js";
import { askJson, SENDER } from "./strategic-partners.js";
import { decide, exchange } from "./outreach-answers.js";
import {
  SEQUENCES, BRAND_ACQUISITION_LANE, callBack as callBackTimed, claimRound, compose, deliver, onWorkingDay, sendDue,
} from "./direct-outreach.js";
import {
  BRAND_ACQUISITION_SEQUENCE, CATEGORY_WORDS, firstNameOf, followerWords, nicheWords, sequenceDays,
} from "./brand-acquisition-copy.js";

export const LEDGER = "brand_acquisition_brands";
export const SPEND = "brand_acquisition_spend";
const SETTINGS = "prospector_settings";
const OUTBOX = "prospector_outbox";
const EMAILS = "prospector_outbox_emails";
const SUPPRESSIONS = "ai_suppressions";

// The board: "Starts five days after the creator's outreach ends."
export const COOL_OFF_DAYS = 5;
// A brand that answered a creator is in a conversation until it has been
// quiet this long (the board's "conversation goes inactive").
export const CONVERSATION_QUIET_DAYS = 14;
// pitches.lemlist_state (service-grpc/services/pitch_lemlist.go).
export const RUNNING_STATES = ["pending", "queued", "enrolled", "no_contact"];
export const SENT_STATES = ["enrolled", "ended"];

export const ANALYSIS_MODEL = "claude-opus-5-5";
// US dollars per million tokens.
const ANALYSIS_PRICE = { in: 4, out: 20 };

export const DEFAULTS = {
  brand_acquisition: false,
  brand_acquisition_auto_send: false,
  brand_acquisition_new_per_day: 10,
  brand_acquisition_ai_usd_per_day: 3,
  brand_acquisition_replies_to: "federico@linkable.link",
};
// The most a person can set, so a typo cannot write to everybody at once.
export const LIMITS = { brand_acquisition_new_per_day: 40, brand_acquisition_ai_usd_per_day: 20 };

// A run answers inside the 60 seconds a function has: no new analysis after
// ANALYSE_BY_MS (one can take ten seconds), nothing new at all after RUN_MS.
const RUN_MS = 45_000;
const ANALYSE_BY_MS = 32_000;
const ANALYSES_PER_RUN = 6;
const DAY = 86400000;

const iso = (d) => new Date(d).toISOString();
const ymd = (d) => iso(d).slice(0, 10);
const lower = (v) => String(v || "").trim().toLowerCase();
const who = (admin) => admin?.name || admin?.email || null;

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// The main app's database, read only. Always production: these are real
// brands whichever database the person looking at ops has chosen.
async function appQuery(text, params) {
  const { cloudSqlQuery } = await import("./cloudsql.js");
  return cloudSqlQuery(text, params, "prod");
}

/** What each function uses to reach the outside. A test replaces any of them. */
function using(deps = {}) {
  const query = deps.query || appQuery;
  return {
    db: store,
    ask: claudeMessage,
    send: deliver,
    pool: () => loadCreatorPool(query),
    callBack: callBackTimed,
    signups: (emails) => readSignups(emails, query),
    ...deps,
    query,
  };
}

// ---------------------------------------------------------------- settings --

const ADDRESS = /^[^\s@<>(),;:"']+@linkable\.link$/i;

export function settingProblem(key, value) {
  if (!(key in DEFAULTS)) return "That setting doesn’t exist.";
  if (typeof DEFAULTS[key] === "boolean") return typeof value === "boolean" ? "" : "Choose on or off.";
  if (key === "brand_acquisition_replies_to") {
    // Replies from brands are leads: they only ever go to one of our own addresses.
    return typeof value === "string" && ADDRESS.test(value.trim()) ? "" : "Use a linkable.link email address.";
  }
  if (!Number.isInteger(value) || value < 1 || value > LIMITS[key]) return `Choose a whole number from 1 to ${LIMITS[key]}.`;
  return "";
}

export async function readSettings({ deps = {} } = {}) {
  const { db } = using(deps);
  const out = { ...DEFAULTS };
  let rows = [];
  try {
    rows = await db.all(SETTINGS, { where: { key: Object.keys(DEFAULTS) }, columns: "key,value", order: "key" });
  } catch {
    return out;
  }
  for (const row of rows) if (!settingProblem(row.key, row.value)) out[row.key] = row.value;
  return out;
}

export async function saveSetting(key, value, admin, { deps = {}, now = new Date() } = {}) {
  const clean = key === "brand_acquisition_replies_to" && typeof value === "string" ? value.trim().toLowerCase() : value;
  const problem = settingProblem(key, clean);
  if (problem) throw fail(400, problem);
  const { db } = using(deps);
  const row = { key, value: clean, updated_at: iso(now), updated_by: who(admin) };
  if (!(await db.insert(SETTINGS, row))) await db.update(SETTINGS, { key }, row);
  return readSettings({ deps });
}

// ---------------------------------------------------------------- spending --

export async function spentToday(now = new Date(), { deps = {} } = {}) {
  const { db } = using(deps);
  const rows = await db.all(SPEND, { where: { day: ymd(now) }, order: "day" });
  return Number(rows[0]?.ai_usd) || 0;
}

/** What Claude cost, added to the day's total. Never fails the caller. */
export async function addSpend(usd, now = new Date(), { deps = {} } = {}) {
  if (!(usd > 0)) return;
  const { db } = using(deps);
  try {
    const day = ymd(now);
    const have = (await db.all(SPEND, { where: { day }, order: "day" }))[0];
    const ai_usd = Math.round(((Number(have?.ai_usd) || 0) + usd) * 10000) / 10000;
    if (have) await db.update(SPEND, { day }, { ai_usd, updated_at: iso(now) });
    else if (!(await db.insert(SPEND, { day, ai_usd, updated_at: iso(now) }))) await db.update(SPEND, { day }, { ai_usd, updated_at: iso(now) });
  } catch (err) {
    console.error("[brand-acquisition] recording the spend failed:", err.message);
  }
}

// ----------------------------------------------------------------- domains --

// Endings where the company's own name is the third part: glow.co.uk.
const TWO_PART_ENDING = /^(co|com|org|net|ac|gov|edu|ltd|plc|me)\.[a-z]{2}$/;

/** The domain a company registered: shop.glow.co.uk and www.glow.co.uk are
 *  both glow.co.uk. A myshopify.com address is a store of its own. "" when
 *  there is none. Pure. */
export function registrableDomain(value) {
  const host = normalizeDomain(value);
  if (!host) return "";
  if (host.endsWith(".myshopify.com")) return host;
  const parts = host.split(".");
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join(".");
  return parts.slice(TWO_PART_ENDING.test(lastTwo) ? -3 : -2).join(".");
}

const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "yahoo.com", "yahoo.co.uk", "icloud.com", "live.com", "me.com", "aol.com", "proton.me", "protonmail.com"]);

/** The brand an outbox row is about, as a domain: the one the worker kept,
 *  else the address's own when it is not a free mailbox. Pure. */
export function outboxDomain(row) {
  const site = registrableDomain(row?.variables?.companyDomain);
  if (site) return site;
  const mail = registrableDomain(String(row?.to_email || "").split("@").pop());
  return mail && !FREE_MAIL.has(mail) ? mail : "";
}

// ------------------------------------------------------------- eligibility --

// The app's own rule for the list brand outreach is on (OptedOutOfListSQL in
// service-grpc/utils/utils_emails.go, with the list "outreach"): the list or
// "all" among the row's lists, or a row with no lists at all, whoever made it.
const optedOutSql = (email) => `EXISTS (SELECT 1 FROM email_opt_outs o
            WHERE o.email = ${email}
              AND ('outreach' = ANY(o.lists) OR 'all' = ANY(o.lists) OR o.lists IS NULL))`;

const quoted = (list) => list.map((s) => `'${s}'`).join(", ");

// What is counted over a brand's pitches. A reply counts when a person at
// the brand wrote it (the app's pitchNoAutoReplySQL in pitch_relay.go).
const PITCH_FACTS = `
           count(*)::int AS pitches_count,
           count(*) FILTER (WHERE p.contact_email <> '' AND p.lemlist_state IN (${quoted(SENT_STATES)}))::int AS sent_count,
           count(*) FILTER (WHERE p.lemlist_state IN (${quoted(RUNNING_STATES)}))::int AS running_count,
           max(COALESCE(p.lemlist_ended_at, CASE WHEN p.lemlist_state = 'ended' THEN p.updated END)) AS last_ended_at,
           count(*) FILTER (WHERE p.declined_at IS NOT NULL)::int AS declined_count,
           count(*) FILTER (WHERE p.brand_user_id IS NOT NULL OR p.accept_started_at IS NOT NULL)::int AS accepted_count,
           (SELECT max(x.received_at) FROM pitch_replies x JOIN pitches p2 ON p2.id = x.pitch_id
             WHERE p2.pitch_brand_id = pb.id AND x.direction = 'brand' AND NOT x.auto_reply) AS last_reply_at`;

/**
 * Every brand creators pitched where at least one pitch went out to a
 * contact (rule 1), with what the other rules are decided from. The rules
 * themselves are `eligibility`, in code, so each brand left out has a reason.
 */
export const CANDIDATES_SQL = `
  SELECT pb.id::text AS id, pb.name, pb.domain, pb.store_url, pb.category, pb.country, pb.description,
         pb.latest_product_title, lower(trim(pb.contact_email)) AS contact_email, pb.contact_name, pb.contact_role,
         pb.contact_verified, pb.contact_source, pb.contact_bounced, pb.contact_bad_at, pb.declined_until,
         pb.linkable_brand_user_id::text AS linkable_brand_user_id, pb.removed_by, pb.quality_status,
         (pb.deleted = '-infinity') AS live,
         s.pitches_count, s.sent_count, s.running_count, s.last_ended_at, s.declined_count, s.accepted_count, s.last_reply_at,
         (pb.contact_email <> '' AND EXISTS (SELECT 1 FROM users u
             WHERE u.deleted = 'infinity' AND lower(u.email) = lower(trim(pb.contact_email)))) AS email_registered,
         ${optedOutSql("lower(trim(pb.contact_email))")} AS opted_out
    FROM pitch_brands pb
    JOIN LATERAL (
      SELECT ${PITCH_FACTS}
        FROM pitches p
       WHERE p.pitch_brand_id = pb.id AND p.deleted = '-infinity'
    ) s ON true
   WHERE pb.deleted = '-infinity' AND s.sent_count > 0
   ORDER BY s.last_ended_at ASC NULLS LAST
   LIMIT 5000`;

export const NOT_ENOUGH_KNOWN = "We don't know enough about this brand to write to it.";
export const NOT_ENOUGH_CREATORS = "Not enough matching creators yet.";
export const ALREADY_WRITTEN = "Already written to by another sequence.";
export const READY_WAITING = "Ready. Waiting for sending to be turned on.";
const ANOTHER_ACTIVE = "Another sequence is writing to this brand now.";
const ONCE_ONLY = "This brand has been in the sequence once already.";
const HANDING_OVER = "Being handed to the sender.";

const time = (v) => (v ? new Date(v).getTime() : null);
const usd = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
const sameDay = (v, now) => !!v && ymd(v) === ymd(now);

/**
 * Why a brand may not start the sequence, in a sentence; "" when it may.
 * `brand` is a row of CANDIDATES_SQL, with `suppressed` added when its
 * address is on our own do-not-write list. Rules 1 to 5 of the brief; the
 * once-per-brand rule and the other sequences are `dedupe`. Pure.
 */
export function eligibility(brand, now = new Date()) {
  const b = brand || {};
  const at = new Date(now).getTime();
  // Rule 5 first where it is about the brand itself: a removed brand is nobody's.
  if (b.live === false || String(b.removed_by || "") !== "") return "The brand was removed from the brand list.";
  // 1. Pitched, and a pitch actually went out to a contact.
  if (!(Number(b.sent_count) > 0)) return "No creator's pitch has gone out to this brand yet.";
  // 2. Not registered.
  if (b.linkable_brand_user_id || b.email_registered || Number(b.accepted_count) > 0) return "They are already on Linkable.";
  // 3. The creators' own outreach is over, and has been for five days.
  if (Number(b.running_count) > 0) return "A creator's outreach to them is still running.";
  const ended = time(b.last_ended_at);
  if (ended == null) return "We can't tell when the creator's outreach ended.";
  if (at - ended < COOL_OFF_DAYS * DAY) return `The creator's outreach ended less than ${COOL_OFF_DAYS} days ago.`;
  // 4. No live conversation, and nobody who said no.
  if (Number(b.declined_count) > 0) return "They declined a creator's pitch.";
  const until = time(b.declined_until);
  if (until != null && until > at) return "They asked not to be contacted for now.";
  const replied = time(b.last_reply_at);
  if (replied != null && at - replied < CONVERSATION_QUIET_DAYS * DAY) return `They replied to a creator in the last ${CONVERSATION_QUIET_DAYS} days.`;
  // 5. A contact we can use.
  const email = lower(b.contact_email);
  if (!email) return "There is no contact address for this brand.";
  if ((b.contact_bounced || []).some((x) => lower(x) === email)) return "The contact address bounced.";
  if (b.contact_bad_at) return "The contact address was marked as not working.";
  if (b.opted_out) return "They opted out of our emails.";
  if (b.suppressed) return "They are on our do-not-write list.";
  // The sender's own last look (outreach-quality.js): it would refuse these
  // at the first email, so they are not analysed or enrolled either.
  const refused = refusal({ audience: "brand", to_email: email, variables: {} }, now);
  if (refused) return `The contact address can't be written to (${refused}).`;
  return "";
}

/**
 * Rules 6 and 7: once per brand, ever, and never alongside another of our
 * sequences. `seen` holds what is already there:
 *   ledger        - Map of pitch_brand_id -> ledger row
 *   ledgerDomains - Map of domain -> ledger row
 *   outboxEmails  - Set of every address our sender has ever had
 *   activeDomains - Set of the domains of brands a sequence is writing to now
 * Returns "" when the brand may go on, or { reason, record } where `record`
 * is the ledger status to keep it under (null: nothing to write). Pure.
 */
export function dedupe(brand, seen = {}) {
  const domain = registrableDomain(brand.domain || brand.store_url);
  const mine = seen.ledger?.get(brand.id);
  if (mine && mine.status !== "waiting") return { reason: ONCE_ONLY, record: null };
  const sameDomain = domain ? seen.ledgerDomains?.get(domain) : null;
  if (sameDomain && sameDomain.pitch_brand_id !== brand.id) return { reason: ONCE_ONLY, record: null };
  if (seen.outboxEmails?.has(lower(brand.contact_email))) return { reason: ALREADY_WRITTEN, record: "skipped" };
  if (domain && seen.activeDomains?.has(domain)) return { reason: ANOTHER_ACTIVE, record: "waiting" };
  return "";
}

// ---------------------------------------------------------------- analysis --

export const TEXT_CAPS = { creatorType: 60, specificProduct: 60, industry: 40, subject: 60, note: 160 };

const ANALYSIS_RULES = `You help Linkable, a platform where ecommerce brands and creators work together, write to one brand. You are given the brand's own facts and three creators already on Linkable. You fill a few short blanks in emails the team has already written. You never write to anybody yourself.

Use only what is in the facts. Never state or imply anything about the brand that is not there: no awards, no sales, no customers, no claims about quality. If the facts do not name a real product or range, say so by leaving specificProduct empty rather than guessing.

British spelling. No emojis. No exclamation marks. No quotation marks. No links.

creatorType: fills "a great opportunity to work with ___". A lower-case noun phrase for the kind of creators who would suit this brand, for example "skincare and beauty creators". At most 60 characters.

specificProduct: fills both "promote your ___" and "Given the brand's focus on ___". The brand's real product or range, taken from the facts, in lower case unless it is a proper name, for example "vitamin C serums". It must read correctly in both sentences. At most 60 characters. Empty when the facts do not name one.

industry: fills "other brands in the ___ space". One or two lower-case words, for example "skincare". At most 40 characters.

subject1, subject3, subject5, subject6: subject lines for four emails. Short and plain, at most 60 characters each, no clickbait, no "Re:", no capital letters for emphasis. They may name the brand.
- subject1: our first email. It says there could be a good opportunity for the brand to work with creators to make content and promote its product.
- subject3: an email asking whether they have considered a creator affiliate programme.
- subject5: an email about finding creators and managing partnerships in one place instead of across emails, DMs and spreadsheets.
- subject6: our last email, offering help to plan and launch their creator programme, and a call.

creatorNotes: exactly three sentences, one per creator, in the order the creators are given. Each says why that creator suits this brand and one collaboration idea, in at most 160 characters. Build each only from the creator's content category, the size of their following and the brand's product. Never invent anything about a creator: no past collaborations, no audience demographics, no results, no engagement figures, no personality. You do not know whether a creator is a man or a woman: never write he, she, his or her; write "their" or describe the content. Do not repeat the creator's handle or follower count: they are printed above your sentence.`;

const ANALYSIS_SCHEMA = {
  type: "object",
  properties: {
    creatorType: { type: "string" },
    specificProduct: { type: "string" },
    industry: { type: "string" },
    subject1: { type: "string" },
    subject3: { type: "string" },
    subject5: { type: "string" },
    subject6: { type: "string" },
    creatorNotes: { type: "array", items: { type: "string" } },
  },
  required: ["creatorType", "specificProduct", "industry", "subject1", "subject3", "subject5", "subject6", "creatorNotes"],
  additionalProperties: false,
};

const categoryKey = (brand) => String(brand?.category || "").trim().toUpperCase();

/** No description and no product title: nothing to name a real product from. Pure. */
export const factsThin = (brand) => !String(brand?.description || "").trim() && !String(brand?.latest_product_title || "").trim();

/** Whether there is anything to write to this brand with: its own facts, or
 *  at least a category we have fixed wording for. Pure. */
export const knowsEnough = (brand) => !factsThin(brand) || !!CATEGORY_WORDS[categoryKey(brand)];

/** What the model is given: the brand's own facts and the three creators.
 *  Nothing about who pitched it, or about any pitch. Pure. */
export function analysisInput(brand, creators) {
  const line = (label, value) => `${label}: ${String(value || "").trim() || "(not known)"}`;
  return [
    "The brand",
    line("Name", brand.name),
    line("Website", brand.domain || brand.store_url),
    line("Category", nicheWords(brand.category) || String(brand.category || "").replace(/_/g, " ").toLowerCase()),
    line("Country", brand.country),
    line("Latest product", brand.latest_product_title),
    line("How it describes itself", String(brand.description || "").slice(0, 1200)),
    "",
    "The three creators, in order",
    ...creators.map((c, i) => `${i + 1}. posts about ${c.category}, ${followerWords(c.followers)}`),
  ].join("\n");
}

const PICTURES = /\p{Extended_Pictographic}/u;

/** A short phrase from the model, tidied; "" when it cannot be used. Pure. */
function cleanPhrase(value, max, { lowerFirst = false } = {}) {
  let text = String(value ?? "").replace(/\s+/g, " ").trim().replace(/[.,;:]+$/, "");
  if (text.length < 2 || text.length > max) return "";
  if (PICTURES.test(text) || /[!"“”[\]{}<>]|https?:|www\./i.test(text)) return "";
  // "Skincare creators" in the middle of a sentence: the first letter only,
  // and only when the word is an ordinary one ("UGC" stays).
  if (lowerFirst && /^[A-Z][a-z]/.test(text)) text = text[0].toLowerCase() + text.slice(1);
  return text;
}

function cleanSubject(value) {
  const text = cleanPhrase(value, TEXT_CAPS.subject);
  if (!text || /^(re|fwd?):/i.test(text) || /\bpitch(ed|es)?\b/i.test(text)) return "";
  // Capitals for emphasis: more than one word of four or more letters in capitals.
  if ((text.match(/\b[A-Z]{4,}\b/g) || []).length > 1) return "";
  return text;
}

// What a sentence about a creator may not claim: we know their category and
// the size of their following, and nothing else.
const INVENTED = /%|\b(worked with|has worked|collaborated|partnered with|previous(ly)?|past (work|collaborations?|campaigns?)|demographics?|audience (is|are|of)|engagement rate|proven|track record|results?|sales|award)\b/i;

function cleanNote(value) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length < 20 || text.length > TEXT_CAPS.note) return "";
  if (PICTURES.test(text) || /[!@[\]{}<>]|https?:|www\./i.test(text) || INVENTED.test(text)) return "";
  // We do not know who the creator is beyond their category and following.
  if (/\b(she|her|hers|he|his|him)\b/i.test(text)) return "";
  return /[.?]$/.test(text) ? text : `${text}.`;
}

/** The sentence used when the model's cannot be: category, following and the
 *  brand's product, and nothing else. Pure. */
export function fallbackNote(creator, product) {
  const long = `Posts ${creator.category} content to ${followerWords(creator.followers)}; a short video of your ${product} in use would fit.`;
  return long.length <= TEXT_CAPS.note ? long : `Posts ${creator.category} content to ${followerWords(creator.followers)}; a short product video would fit.`;
}

const within = (text, fallback) => (text.length <= TEXT_CAPS.subject ? text : fallback);

/** Plain subjects for when the model's cannot be used. Pure. */
export function fallbackSubjects(name) {
  const brand = String(name || "").trim();
  return {
    subject1: brand ? within(`Creators for ${brand}`, "Working with creators") : "Working with creators",
    subject3: brand ? within(`A creator affiliate programme for ${brand}`, "A creator affiliate programme") : "A creator affiliate programme",
    subject5: "Finding and managing creators in one place",
    subject6: brand ? within(`Creator partnerships at ${brand}`, "Help launching your creator programme") : "Help launching your creator programme",
  };
}

/** Whether a product the model named is in the brand's own facts: one of its
 *  words, give or take an ending. Pure. */
function grounded(product, brand) {
  const facts = `${brand.name || ""} ${brand.description || ""} ${brand.latest_product_title || ""} ${nicheWords(brand.category)}`.toLowerCase();
  const words = product.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 4);
  return words.some((w) => facts.includes(w.slice(0, Math.max(4, w.length - 2))));
}

/**
 * The model's answer made safe to print: every blank checked and capped, and
 * replaced from the fixed category wording (or a plain sentence) when it
 * fails. A brand whose facts are too thin to name a product gets the
 * category wording outright. Returns { fields, creators, fallbacks } or
 * { problem } when there is nothing to write with. Pure.
 */
export function applyAnalysis(answer, brand, creators) {
  const table = CATEGORY_WORDS[categoryKey(brand)] || null;
  const thin = factsThin(brand);
  const got = answer && typeof answer === "object" ? answer : {};
  const fallbacks = [];
  const blank = (key, max, opts) => {
    let text = thin ? "" : cleanPhrase(got[key], max, opts);
    if (text && key === "specificProduct" && !grounded(text, brand)) text = "";
    if (text) return text;
    fallbacks.push(key);
    return table?.[key] || "";
  };
  const fields = {
    creatorType: blank("creatorType", TEXT_CAPS.creatorType, { lowerFirst: true }),
    specificProduct: blank("specificProduct", TEXT_CAPS.specificProduct),
    industry: blank("industry", TEXT_CAPS.industry, { lowerFirst: true }),
  };
  if (!fields.creatorType || !fields.specificProduct || !fields.industry) return { problem: NOT_ENOUGH_KNOWN };
  const spare = fallbackSubjects(brand.name);
  for (const key of ["subject1", "subject3", "subject5", "subject6"]) {
    fields[key] = cleanSubject(got[key]);
    if (!fields[key]) { fields[key] = spare[key]; fallbacks.push(key); }
  }
  const notes = Array.isArray(got.creatorNotes) ? got.creatorNotes : [];
  const withNotes = creators.map((c, i) => {
    const note = cleanNote(notes[i]);
    if (!note) fallbacks.push(`creatorNote${i + 1}`);
    return { handle: c.handle, followers: Math.round(Number(c.followers) || 0), category: c.category, note: note || fallbackNote(c, fields.specificProduct) };
  });
  return { fields, creators: withNotes, fallbacks };
}

/** One Claude call for one brand. Returns { answer, cost }; the answer is
 *  null when it could not be read, and `applyAnalysis` then falls back. */
export async function analyseBrand(brand, creators, { ask = claudeMessage } = {}) {
  return askJson(ask, ANALYSIS_RULES, analysisInput(brand, creators), ANALYSIS_SCHEMA, { model: ANALYSIS_MODEL, price: ANALYSIS_PRICE });
}

// ---------------------------------------------------------------- creators --

/**
 * Three creators already on Linkable for one brand: its country and
 * category first, then its category in any country we work in. Rotated by
 * the brand's own name so brands do not all get the same three
 * (pickCreators in outreach-matches.js). Null when there are not three. Pure.
 */
export function pickThree(pool, brand) {
  const vertical = categoryKey(brand);
  const words = nicheWords(vertical);
  if (!words) return null;
  const seed = registrableDomain(brand.domain || brand.store_url) || brand.id || brand.name;
  let picked = pickCreators(pool, { country: brand.country, vertical, seed });
  if (picked.length < 3) picked = pickCreators(pool, { country: brand.country, vertical, seed, anyCountry: true });
  if (picked.length < 3) return null;
  return picked.slice(0, 3).map((c) => ({ handle: c.handle, followers: c.followers, category: words }));
}

// ---------------------------------------------------------------- enrolling --

/** The row our sender reads for one brand. Pure. */
export function outboxRow(brand, fields, creators, { ledgerId = null, now = new Date() } = {}) {
  const email = lower(brand.contact_email || brand.to_email);
  const name = String(brand.name || brand.brand_name || "").trim();
  const study = pickCaseStudy(brand);
  return {
    audience: "brand",
    sequence: BRAND_ACQUISITION_SEQUENCE,
    to_email: email,
    auto: true,
    status: "active",
    step: 0,
    next_at: iso(now),
    variables: {
      companyName: name,
      companyDomain: registrableDomain(brand.domain || brand.store_url),
      firstName: firstNameOf(brand.contact_name, email, name),
      language: "en",
      category: categoryKey(brand),
      country: String(brand.country || "").toUpperCase(),
      ...fields,
      caseStudy: study.key,
      creators,
      ...SENDER,
      pitchBrandId: brand.id || brand.pitch_brand_id || null,
      brandAcquisition: ledgerId,
    },
  };
}

/** How many brands may still start today. Nothing at the weekend. Pure. */
export function roomToday({ startedToday = 0, perDay = DEFAULTS.brand_acquisition_new_per_day, now = new Date() } = {}) {
  const dow = new Date(now).getUTCDay();
  if (dow === 0 || dow === 6) return 0;
  return Math.max(0, perDay - startedToday);
}

function ledgerFields(brand, now) {
  return {
    pitch_brand_id: brand.id,
    domain: registrableDomain(brand.domain || brand.store_url),
    brand_name: String(brand.name || "").trim().slice(0, 200) || null,
    to_email: lower(brand.contact_email) || null,
    contact_name: String(brand.contact_name || "").trim().slice(0, 120) || null,
    category: categoryKey(brand) || null,
    country: String(brand.country || "").toUpperCase() || null,
    pitches_count: Number(brand.pitches_count) || 0,
    last_pitch_ended_at: brand.last_ended_at ? iso(brand.last_ended_at) : null,
    updated_at: iso(now),
  };
}

/** Keep a brand in the ledger. False when its domain is already there under
 *  another brand (the once-per-domain rule, held by the database). */
async function keep(db, existing, brand, fields, now) {
  const row = { ...ledgerFields(brand, now), ...fields };
  if (existing) {
    await db.update(LEDGER, { id: existing.id }, row);
    return { ...existing, ...row };
  }
  return db.insert(LEDGER, { ...row, created_at: iso(now) });
}

async function readSeen(db) {
  const ledgerRows = await db.all(LEDGER);
  const outbox = await db.all(OUTBOX, { columns: "id,to_email" });
  const active = await db.all(OUTBOX, { where: { audience: "brand", status: "active" }, columns: "id,to_email,variables,sequence" });
  return {
    ledgerRows,
    ledger: new Map(ledgerRows.map((r) => [r.pitch_brand_id, r])),
    ledgerDomains: new Map(ledgerRows.filter((r) => r.domain).map((r) => [r.domain, r])),
    outboxEmails: new Set(outbox.map((r) => lower(r.to_email))),
    activeDomains: new Set(active.map(outboxDomain).filter(Boolean)),
  };
}

/**
 * The run: find the brands that may start, analyse them and enrol them, a
 * few at a time. Does nothing while `brand_acquisition` is off. With
 * `dryRun` it lists who would start and why the others would not, without
 * asking Claude or writing anything.
 */
export async function runFinder({ now = new Date(), deps = {}, dryRun = false } = {}) {
  const d = using(deps);
  const { db } = d;
  const settings = await readSettings({ deps });
  if (!settings.brand_acquisition) return { off: true };
  const started = Date.now();
  const out = {
    dry_run: dryRun, looked_at: 0, enrolled: 0, ready: 0, waiting: 0, skipped: 0, already_once: 0, held_for_tomorrow: 0,
    not_eligible: {}, would_enrol: [], not_now: [], sending_on: settings.brand_acquisition_auto_send,
  };
  if (!dryRun) out.ledger = await syncLedger({ deps, now }).catch((e) => ({ error: String(e.message).slice(0, 160) }));

  const { rows: found } = await d.query(CANDIDATES_SQL, []);
  const seen = await readSeen(db);
  const emails = [...new Set(found.map((b) => lower(b.contact_email)).filter(Boolean))];
  const suppressed = new Set((await db.all(SUPPRESSIONS, { where: { email: emails }, columns: "email", order: "email" })).map((r) => lower(r.email)));

  let room = roomToday({
    startedToday: seen.ledgerRows.filter((r) => sameDay(r.enrolled_at, now)).length,
    perDay: settings.brand_acquisition_new_per_day, now,
  });
  let spent = await spentToday(now, { deps });
  let ready = seen.ledgerRows.filter((r) => r.status === "waiting" && r.analysis && r.reason === READY_WAITING).length;
  let analysed = 0;
  let pool = null;
  const note = (list, brand, reason) => { if (list.length < 200) list.push({ brand: brand.name || brand.domain, email: lower(brand.contact_email), ...(reason ? { reason } : {}) }); };
  const leftOut = (brand, reason) => { out.not_eligible[reason] = (out.not_eligible[reason] || 0) + 1; if (dryRun) note(out.not_now, brand, reason); };

  // A brand already analysed and waiting for sending comes first: it costs nothing.
  const isReady = (b) => !!seen.ledger.get(b.id)?.analysis;
  const brands = [...found].sort((a, b) => Number(isReady(b)) - Number(isReady(a)));

  for (const raw of brands) {
    if (Date.now() - started > RUN_MS) { out.out_of_time = true; break; }
    const brand = { ...raw, suppressed: suppressed.has(lower(raw.contact_email)) };
    const existing = seen.ledger.get(brand.id) || null;
    out.looked_at += 1;

    const twice = dedupe(brand, seen);
    if (twice && !twice.record) { out.already_once += 1; continue; }
    const why = eligibility(brand, now);
    if (why) {
      leftOut(brand, why);
      // Somebody who was ready and no longer is: the page should say why.
      if (existing && !dryRun && existing.reason !== why) await keep(db, existing, brand, { status: "waiting", reason: why }, now);
      continue;
    }
    if (twice) {
      leftOut(brand, twice.reason);
      out[twice.record === "skipped" ? "skipped" : "waiting"] += 1;
      if (!dryRun && (existing?.status !== twice.record || existing?.reason !== twice.reason)) {
        await keep(db, existing, brand, { status: twice.record, reason: twice.reason }, now);
      }
      continue;
    }
    if (!knowsEnough(brand)) {
      leftOut(brand, NOT_ENOUGH_KNOWN);
      out.waiting += 1;
      if (!dryRun && existing?.reason !== NOT_ENOUGH_KNOWN) await keep(db, existing, brand, { status: "waiting", reason: NOT_ENOUGH_KNOWN }, now);
      continue;
    }

    // What email 2 shows, before the analysis, so it can write about them.
    let fields = existing?.analysis || null;
    let creators = Array.isArray(existing?.creators) && existing.creators.length === 3 ? existing.creators : null;
    let cost = 0;
    if (!fields || !creators) {
      pool = pool || await d.pool();
      const three = pickThree(pool, brand);
      if (!three) {
        leftOut(brand, NOT_ENOUGH_CREATORS);
        out.waiting += 1;
        if (!dryRun && existing?.reason !== NOT_ENOUGH_CREATORS) await keep(db, existing, brand, { status: "waiting", reason: NOT_ENOUGH_CREATORS }, now);
        continue;
      }
      if (dryRun) {
        if (room - out.would_enrol.length > 0) note(out.would_enrol, brand);
        else out.held_for_tomorrow += 1;
        continue;
      }
      // With sending off, brands are made ready a couple of days ahead and no further.
      const ahead = !settings.brand_acquisition_auto_send && ready >= settings.brand_acquisition_new_per_day * 2;
      if (settings.brand_acquisition_auto_send && room < 1) { out.held_for_tomorrow += 1; continue; }
      if (ahead) { out.held_for_tomorrow += 1; continue; }
      if (analysed >= ANALYSES_PER_RUN || Date.now() - started > ANALYSE_BY_MS) { out.held_for_next_run = (out.held_for_next_run || 0) + 1; continue; }
      if (spent >= settings.brand_acquisition_ai_usd_per_day) { out.ai_budget_used = true; out.held_for_tomorrow += 1; continue; }
      let got;
      try {
        got = await analyseBrand(brand, three, { ask: d.ask });
      } catch (err) {
        out.error = `The analysis could not be written (${String(err.message).slice(0, 120)}).`;
        break; // the key or the service: the next run tries again
      }
      analysed += 1;
      cost = got.cost || 0;
      spent += cost;
      await addSpend(cost, now, { deps });
      const applied = applyAnalysis(got.answer, brand, three);
      if (applied.problem) {
        out.waiting += 1;
        leftOut(brand, applied.problem);
        await keep(db, existing, brand, { status: "waiting", reason: applied.problem, ai_cost_usd: usd(Number(existing?.ai_cost_usd || 0) + cost) }, now);
        continue;
      }
      fields = applied.fields;
      creators = applied.creators;
    } else if (dryRun) {
      if (room - out.would_enrol.length > 0) note(out.would_enrol, brand);
      else out.held_for_tomorrow += 1;
      continue;
    }

    const study = pickCaseStudy(brand);
    const kept = { analysis: fields, creators, case_study: study.key, ai_cost_usd: usd(Number(existing?.ai_cost_usd || 0) + cost) };
    if (!settings.brand_acquisition_auto_send || room < 1) {
      // Analysed and readable on the page. No email exists for it yet.
      const reason = settings.brand_acquisition_auto_send ? "Ready. Today's number of new brands is reached." : READY_WAITING;
      if (!existing || existing.reason !== reason || !existing.analysis) {
        const row = await keep(db, existing, brand, { ...kept, status: "waiting", reason }, now);
        if (!row) { out.already_once += 1; continue; }
        seen.ledger.set(brand.id, row);
        if (row.domain) seen.ledgerDomains.set(row.domain, row);
        if (!existing?.analysis) ready += 1;
      }
      out[settings.brand_acquisition_auto_send ? "held_for_tomorrow" : "ready"] += 1;
      continue;
    }

    // Enrol: the ledger row first (it holds the once-per-domain rule), then
    // the sender's row.
    const row = await keep(db, existing, brand, { ...kept, status: "waiting", reason: HANDING_OVER }, now);
    if (!row) { out.already_once += 1; continue; }
    // Another row of the main app on the same domain, later in this run, is
    // the same brand: it is not analysed a second time.
    if (row.domain) seen.ledgerDomains.set(row.domain, row);
    const sent = await db.insert(OUTBOX, { ...outboxRow(brand, fields, creators, { ledgerId: row.id, now }), created_at: iso(now), updated_at: iso(now) });
    if (!sent) {
      // The address is in the outbox after all (the unique key said no).
      await db.update(LEDGER, { id: row.id }, { status: "skipped", reason: ALREADY_WRITTEN, updated_at: iso(now) });
      out.skipped += 1;
      continue;
    }
    await db.update(LEDGER, { id: row.id }, { status: "enrolled", reason: null, outbox_id: sent.id, enrolled_at: iso(now), updated_at: iso(now) });
    seen.ledger.set(brand.id, { ...row, status: "enrolled" });
    seen.outboxEmails.add(lower(brand.contact_email));
    out.enrolled += 1;
    room -= 1;
  }
  out.room_left_today = Math.max(0, room - (dryRun ? out.would_enrol.length : 0));
  out.ai_usd_today = Math.round(spent * 10000) / 10000;
  if (!dryRun) { delete out.would_enrol; delete out.not_now; }
  return out;
}

// ------------------------------------------------------------------- holds --

/** What the holds are decided from, for the brands of the emails that are
 *  due: one read of the main app. $1 the brands' ids, $2 their addresses, in
 *  the same order. */
export const HOLDS_SQL = `
  SELECT d.id::text AS id, d.email,
         pb.id IS NOT NULL AS found,
         (pb.deleted = '-infinity' AND COALESCE(pb.removed_by, '') = '') AS live,
         pb.linkable_brand_user_id::text AS linkable_brand_user_id,
         lower(trim(pb.contact_email)) AS contact_email, pb.contact_bounced, pb.contact_bad_at,
         s.running_count, s.accepted_count, s.last_reply_at, s.last_declined_at,
         u.id::text AS user_id, u.created AS user_created,
         ${optedOutSql("d.email")} AS opted_out
    FROM unnest($1::uuid[], $2::text[]) AS d(id, email)
    LEFT JOIN pitch_brands pb ON pb.id = d.id
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE p.lemlist_state IN (${quoted(RUNNING_STATES)}))::int AS running_count,
             count(*) FILTER (WHERE p.brand_user_id IS NOT NULL OR p.accept_started_at IS NOT NULL)::int AS accepted_count,
             max(p.declined_at) AS last_declined_at,
             (SELECT max(x.received_at) FROM pitch_replies x JOIN pitches p2 ON p2.id = x.pitch_id
               WHERE p2.pitch_brand_id = pb.id AND x.direction = 'brand' AND NOT x.auto_reply) AS last_reply_at
        FROM pitches p
       WHERE p.pitch_brand_id = pb.id AND p.deleted = '-infinity'
    ) s ON true
    LEFT JOIN LATERAL (
      SELECT u.id, u.created FROM users u
       WHERE u.deleted = 'infinity' AND (u.id = pb.linkable_brand_user_id OR lower(u.email) = d.email)
       ORDER BY u.created ASC LIMIT 1
    ) u ON true`;

/**
 * What to do with one email that is due, from what the main app says about
 * its brand now (a row of HOLDS_SQL):
 *   { action: "send" }
 *   { action: "stop", status, stop_reason, reason }   - never another email
 *   { action: "wait", until, reason }                 - not now
 * Pure.
 */
export function holdDecision(row, facts, now = new Date()) {
  const at = new Date(now).getTime();
  const f = facts || {};
  const email = lower(row.to_email);
  // Registered: the house "signed up" ending (trackOutcomes in direct-outreach.js).
  if (f.linkable_brand_user_id || f.user_id || Number(f.accepted_count) > 0) {
    return { action: "stop", status: "done", stop_reason: "signed up", reason: "They registered on Linkable.", user_id: f.user_id || f.linkable_brand_user_id || null, user_created: f.user_created || null };
  }
  if (!f.found || f.live === false) return { action: "stop", status: "skipped", stop_reason: "the brand was removed in the app", reason: "The brand was removed from the brand list." };
  if ((f.contact_bounced || []).some((x) => lower(x) === email)) return { action: "stop", status: "skipped", stop_reason: "the address bounced in the app", reason: "The contact address bounced." };
  if (f.contact_bad_at) return { action: "stop", status: "skipped", stop_reason: "the address was marked as not working in the app", reason: "The contact address was marked as not working." };
  if (f.opted_out) return { action: "stop", status: "skipped", stop_reason: "they opted out in the app", reason: "They opted out of our emails." };
  const enrolled = time(row.created_at) ?? 0;
  const declined = time(f.last_declined_at);
  if (declined != null && declined >= enrolled) return { action: "stop", status: "skipped", stop_reason: "they declined a creator's pitch", reason: "They declined a creator's pitch." };
  // "Never while creator follow-ups are active": looked at again tomorrow.
  if (Number(f.running_count) > 0) return { action: "wait", until: onWorkingDay(new Date(at + DAY)), reason: "A creator's outreach to them is running again." };
  const replied = time(f.last_reply_at);
  if (replied != null && at - replied < CONVERSATION_QUIET_DAYS * DAY) {
    return { action: "wait", until: onWorkingDay(new Date(replied + CONVERSATION_QUIET_DAYS * DAY)), reason: "They are in a conversation with a creator." };
  }
  return { action: "send" };
}

/**
 * The look before every send. Stops and waits are written to the rows
 * (unless `dryRun`); `wait` is the ids that must not be sent in this round
 * either way. A failed read of the main app throws: nothing is sent on a
 * guess.
 */
export async function checkHolds({ now = new Date(), deps = {}, dryRun = false } = {}) {
  const d = using(deps);
  const { db } = d;
  const stamp = iso(now);
  const due = (await db.all(OUTBOX, { where: { sequence: BRAND_ACQUISITION_SEQUENCE, status: "active" } }))
    .filter((r) => !r.next_at || new Date(r.next_at).getTime() <= new Date(now).getTime());
  const out = { due: due.length, registered: 0, stopped: 0, waiting_creator_outreach: 0, waiting_conversation: 0, wait: new Set(), log: [] };
  const known = due.filter((r) => r.variables?.pitchBrandId);
  const facts = new Map();
  if (known.length) {
    const { rows } = await d.query(HOLDS_SQL, [known.map((r) => r.variables.pitchBrandId), known.map((r) => lower(r.to_email))]);
    for (const f of rows) facts.set(f.id, f);
  }
  for (const row of due) {
    const decision = holdDecision(row, facts.get(row.variables?.pitchBrandId), now);
    if (decision.action === "send") continue;
    out.wait.add(row.id);
    out.log.push(`${row.to_email}: ${decision.reason}`);
    const ledger = row.variables?.brandAcquisition;
    if (decision.action === "wait") {
      out[/conversation/.test(decision.reason) ? "waiting_conversation" : "waiting_creator_outreach"] += 1;
      if (!dryRun) await db.update(OUTBOX, { id: row.id }, { next_at: iso(decision.until), updated_at: stamp });
      continue;
    }
    out[decision.status === "done" ? "registered" : "stopped"] += 1;
    if (dryRun) continue;
    const patch = { status: decision.status, stop_reason: decision.stop_reason, updated_at: stamp };
    if (decision.status === "done" && !row.signed_up_at && decision.user_created) {
      patch.signed_up_at = iso(decision.user_created);
      patch.signed_up_user_id = decision.user_id;
    }
    await db.update(OUTBOX, { id: row.id }, patch);
    if (ledger) await db.update(LEDGER, { id: ledger }, { status: decision.status === "done" ? "done" : "stopped", reason: decision.reason, updated_at: stamp });
  }
  return out;
}

// How a brand's ledger row reads once its emails have ended, by the outbox
// row's status.
const ENDINGS = {
  replied: ["stopped", "They replied. The founder has their message."],
  unsubscribed: ["stopped", "They asked us to stop."],
  bounced: ["stopped", "The email bounced."],
  failed: ["stopped", "An email could not be sent."],
};

/** What a ledger row should say, from its outbox row. Null: no change. Pure. */
export function ledgerEnding(outbox) {
  if (!outbox || outbox.status === "active") return null;
  if (outbox.status === "done") {
    if (outbox.stop_reason === "signed up") return ["done", "They registered on Linkable."];
    if (outbox.stop_reason === "booked a call") return ["stopped", "They booked a call."];
    return ["done", "All six emails were sent."];
  }
  if (outbox.status === "skipped") return ["stopped", `Stopped: ${outbox.stop_reason || "left out by the sender"}.`];
  return ENDINGS[outbox.status] || null;
}

/** Bring the ledger up to date with what happened to each brand's emails. */
export async function syncLedger({ deps = {}, now = new Date() } = {}) {
  const { db } = using(deps);
  let changed = 0;
  // A brand whose emails exist but whose ledger row never heard (a run cut
  // short between the two writes): it is enrolled.
  const half = await db.all(LEDGER, { where: { status: "waiting", outbox_id: null, reason: HANDING_OVER } });
  if (half.length) {
    const mine = await db.all(OUTBOX, { where: { sequence: BRAND_ACQUISITION_SEQUENCE }, columns: "id,variables,created_at" });
    for (const row of half) {
      const box = mine.find((b) => b.variables?.brandAcquisition === row.id);
      if (!box) continue;
      await db.update(LEDGER, { id: row.id }, { status: "enrolled", reason: null, outbox_id: box.id, enrolled_at: box.created_at || iso(now), updated_at: iso(now) });
      changed += 1;
    }
  }
  const open = await db.all(LEDGER, { where: { status: "enrolled" } });
  const ids = open.map((r) => r.outbox_id).filter(Boolean);
  const boxes = new Map((await db.all(OUTBOX, { where: { id: ids }, columns: "id,status,stop_reason" })).map((b) => [b.id, b]));
  for (const row of open) {
    const ending = ledgerEnding(boxes.get(row.outbox_id));
    if (!ending) continue;
    await db.update(LEDGER, { id: row.id }, { status: ending[0], reason: ending[1], updated_at: iso(now) });
    changed += 1;
  }
  return { open: open.length, changed };
}

/**
 * One sending round of this sequence (the cron's). Nothing leaves unless
 * both switches are on. The holds are checked first, then the house sender
 * sends what is left in this sequence's own lane.
 */
export async function sendRound({ now = new Date(), deps = {}, dryRun = false, paused = false, force = false, send = sendDue, claim = claimRound } = {}) {
  const settings = await readSettings({ deps });
  if (!settings.brand_acquisition || !settings.brand_acquisition_auto_send) return { off: true, due: 0, sent: 0 };
  if (paused) return { paused: true, due: 0, sent: 0 };
  const holds = await checkHolds({ now, deps, dryRun });
  const mine = dryRun || force || await claim(new Date(now), BRAND_ACQUISITION_LANE);
  const result = mine
    ? await send({ dryRun, paused, now, lane: "brand_acquisition", limit: 40, wait: holds.wait, starts: settings.brand_acquisition_new_per_day })
    : { due: 0, sent: 0, already_ran: true };
  const { wait: _wait, ...held } = holds;
  result.holds = held;
  if (!dryRun) result.ledger = await syncLedger({ deps, now }).catch((e) => ({ error: String(e.message).slice(0, 160) }));
  return result;
}

// ----------------------------------------------------------------- replies --

export const INTENT_WORDS = {
  interested: "Interested",
  question: "Asked a question",
  not_interested: "Not interested",
  not_now: "Not now",
  wrong_person: "Says they are the wrong person",
  other: "Something else",
};

const replyTo = () => process.env.LINKABLE_REPLY_ADDRESS || "replies@reply.linkable.link";
const dateWords = (at) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * The email the founder gets when a brand answers this sequence: who, what
 * kind of reply it is, their words, everything said so far, and a suggested
 * answer that was not sent. Answering it writes to the brand. Pure.
 */
export function founderNote(row, suggestion, { to, now = new Date() } = {}) {
  const v = row.variables || {};
  const brand = String(v.companyName || "").trim() || "a brand";
  const theirs = [...(row.conversation || [])].reverse().find((m) => m.from === "them") || {};
  const name = String(v.firstName || "").trim();
  const history = exchange(row, now).map((m) =>
    `--- ${m.from === "us" ? "We wrote" : "They wrote"}, ${dateWords(m.at)}${m.subject ? `, subject "${m.subject}"` : ""}:\n${m.text || "(no text)"}`);
  const draft = String(suggestion?.reply || "").trim();
  const body = [
    `${name ? `${name} (${row.to_email})` : row.to_email} at ${brand} replied to the Brand Acquisition Sequence.`,
    `What kind of reply: ${INTENT_WORDS[suggestion?.intent] || INTENT_WORDS.other}`,
    `Their reply:\n${theirs.text || "(no text)"}`,
    `The conversation so far, oldest first:\n\n${history.join("\n\n")}`,
    draft
      ? `Suggested reply (not sent):\n${draft}`
      : `Suggested reply (not sent): none was written.${suggestion?.action === "no_answer" ? " They said no and asked nothing." : ""}`,
    [suggestion?.reason ? `Note: ${suggestion.reason}` : "", suggestion?.draftProblem ? `Check before using the suggestion: ${suggestion.draftProblem}.` : ""].filter(Boolean).join("\n"),
    "--\nAnswer this email to write to them directly. Their sequence has stopped, and nothing was sent to them automatically.",
  ].filter(Boolean);
  return {
    // The house mailer for internal notes (noteToMailbox in outreach-answers.js).
    from: `Linkable replies <${replyTo()}>`,
    to: [to || DEFAULTS.brand_acquisition_replies_to],
    reply_to: row.to_email,
    subject: `Reply from ${brand}: ${theirs.subject || row.subject || "(no subject)"}`,
    text: body.join("\n\n"),
  };
}

/**
 * A brand answered this sequence (called by onReply in direct-outreach.js,
 * which has already stopped the sequence and kept their words). Classify
 * the reply and write a suggestion, keep both on the row, and send the
 * founder the note. It never sends anything to the brand.
 */
export async function founderReply(row, { deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  const { db } = d;
  if (!SEQUENCES[row.sequence]?.founderLed) return { noted: false };
  const settings = await readSettings({ deps });
  // Suggest only: the answer agent's reading and draft, never its sending.
  const suggestion = await decide(row, { ask: d.ask, now, suggestOnly: true })
    .catch((err) => ({ action: "hand_over", intent: "other", reply: "", reason: `No suggestion could be written (${String(err.message).slice(0, 120)}).`, cost: 0 }));
  await addSpend(suggestion.cost, now, { deps });
  const stamp = iso(now);
  await db.update(OUTBOX, { id: row.id }, {
    intent: suggestion.intent,
    suggested_reply: suggestion.reply || null,
    needs_person: true,
    needs_person_reason: "Founder-led: the reply was sent to the founder with a suggested answer.",
    answer_pending_since: null,
    answer_cost_usd: usd(Number(row.answer_cost_usd || 0) + (suggestion.cost || 0)),
    updated_at: stamp,
  }).catch((err) => console.error("[brand-acquisition] keeping the suggestion failed:", err.message));
  const ledger = row.variables?.brandAcquisition;
  if (ledger) {
    await db.update(LEDGER, { id: ledger }, { status: "stopped", reason: ENDINGS.replied[1], updated_at: stamp })
      .catch((err) => console.error("[brand-acquisition] marking the reply failed:", err.message));
  }
  const note = await d.send(founderNote(row, suggestion, { to: settings.brand_acquisition_replies_to, now }));
  return { noted: !!note?.ok, intent: suggestion.intent, action: suggestion.action, cost: suggestion.cost || 0 };
}

// ----------------------------------------------------------------- reading --

export const STATUSES = ["waiting", "enrolled", "skipped", "done", "stopped"];
export const BRANDS_PAGE = 50;

/** One page of the brands, 50 at a time, filtered by the database. */
export async function listBrands({ page = 1, status = "", q = "", deps = {} } = {}) {
  const { db } = using(deps);
  const where = STATUSES.includes(status) ? { status } : {};
  const n = Math.max(1, Number.parseInt(page, 10) || 1);
  const got = await db.page(LEDGER, {
    where, search: { text: String(q || "").slice(0, 80), columns: ["brand_name", "to_email", "domain"] },
    order: "updated_at", from: (n - 1) * BRANDS_PAGE, size: BRANDS_PAGE,
  });
  const ids = got.items.map((r) => r.outbox_id).filter(Boolean);
  const boxes = new Map((await db.all(OUTBOX, { where: { id: ids }, columns: "id,status,step,next_at,last_sent_at" })).map((b) => [b.id, b]));
  return {
    page: n, page_size: BRANDS_PAGE, total: got.total,
    items: got.items.map((r) => {
      const box = boxes.get(r.outbox_id);
      return {
        id: r.id, brand_name: r.brand_name, domain: r.domain, to_email: r.to_email, contact_name: r.contact_name,
        category: r.category, country: r.country, status: r.status, reason: r.reason,
        emails_sent: box ? box.step || 0 : 0, next_at: box?.status === "active" ? box.next_at : null,
        sending: box?.status === "active", has_analysis: !!r.analysis,
        pitches_count: r.pitches_count, enrolled_at: r.enrolled_at, booked_at: r.booked_at || null, updated_at: r.updated_at,
      };
    }),
  };
}

async function ledgerRow(db, id) {
  const row = (await db.all(LEDGER, { where: { id } }))[0];
  if (!row) throw fail(404, "That brand isn’t on the list.");
  return row;
}

/**
 * The six emails for one brand exactly as they would be sent: subject and
 * text. For a brand that is not enrolled yet they are written from its
 * analysis; without one, it says what is missing.
 */
export async function previewBrand(id, { deps = {}, now = new Date() } = {}) {
  const { db } = using(deps);
  const row = await ledgerRow(db, id);
  let box = row.outbox_id ? (await db.all(OUTBOX, { where: { id: row.outbox_id } }))[0] : null;
  if (!box) {
    if (!row.analysis || !Array.isArray(row.creators) || row.creators.length !== 3) {
      return { brand_name: row.brand_name, to_email: row.to_email, emails: [], missing: row.reason || "This brand has not been analysed yet. It is looked at on the next run." };
    }
    box = { ...outboxRow({ ...row, id: row.pitch_brand_id, name: row.brand_name, contact_email: row.to_email }, row.analysis, row.creators, { ledgerId: row.id, now }), unsub_token: "", thread: [] };
  }
  const days = sequenceDays();
  const emails = days.map((day, i) => {
    const composed = compose({ ...box, subject: box.subject || "" }, i);
    return composed.problem
      ? { number: i + 1, day, problem: `This email can’t be written yet: ${composed.problem}.` }
      : { number: i + 1, day, subject: composed.subject, text: composed.text, sent: i < (box.step || 0) };
  });
  return { brand_name: row.brand_name, to_email: row.to_email, emails, missing: "" };
}

/** Stop a brand's emails now, calling back any that is timed and has not left. */
async function stopOutbox(d, row, patch, now) {
  if (!row.outbox_id) return null;
  const box = (await d.db.all(OUTBOX, { where: { id: row.outbox_id } }))[0];
  if (!box || box.status !== "active") return box || null;
  await Promise.resolve(d.callBack(box)).catch((err) => console.error("[brand-acquisition] calling back a timed email failed:", err.message));
  await d.db.update(OUTBOX, { id: box.id }, { ...patch, updated_at: iso(now) });
  return box;
}

/** "Skip": this brand never gets the sequence (or no more of it). */
export async function skipBrand(id, admin = null, { deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  const row = await ledgerRow(d.db, id);
  if (!["waiting", "enrolled"].includes(row.status)) throw fail(409, "That brand has already finished. Reload the list.");
  await stopOutbox(d, row, { status: "skipped", stop_reason: "skipped by the team" }, now);
  await d.db.update(LEDGER, { id }, { status: "skipped", reason: "Skipped by the team.", decided_by: who(admin), updated_at: iso(now) });
  return { id, status: "skipped" };
}

/** "They booked a call": a person's mark, because nothing we can read says
 *  so (Calendly is not connected to anything). The sequence stops. */
export async function bookedCall(id, admin = null, { deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  const row = await ledgerRow(d.db, id);
  if (row.booked_at) return { id, status: row.status, booked_at: row.booked_at };
  if (!row.outbox_id) throw fail(409, "That brand has not been written to yet, so there is no sequence to stop.");
  await stopOutbox(d, row, { status: "done", stop_reason: "booked a call" }, now);
  await d.db.update(LEDGER, { id }, { status: "stopped", reason: "They booked a call.", booked_at: iso(now), decided_by: who(admin), updated_at: iso(now) });
  return { id, status: "stopped", booked_at: iso(now) };
}

// ----------------------------------------------------------------- numbers --

/**
 * The spec's four measures (reply rate, registrations, campaign launches,
 * paid conversions) and what leads to them, from the rows. `boxes` are the
 * sequence's outbox rows, `emails` its rows of prospector_outbox_emails,
 * `ledger` the ledger, `paid` the outbox ids of brands that started paying
 * (null when the app could not be read). A rate with nothing to divide by is
 * null, never NaN. Pure.
 */
export function funnelNumbers({ boxes = [], emails = [], ledger = [], paid = null } = {}) {
  const written = boxes.filter((b) => b.first_sent_at);
  const after = (b, v) => !!v && new Date(v).getTime() >= new Date(b.first_sent_at).getTime();
  const replied = written.filter((b) => b.reply_at && b.status === "replied");
  const registered = written.filter((b) => after(b, b.signed_up_at));
  const launched = registered.filter((b) => after(b, b.activated_at));
  const sent = emails.filter((e) => (e.kind || "sequence") === "sequence" && !e.cancelled_at);
  const delivered = sent.filter((e) => e.delivered_at);
  const bounced = sent.filter((e) => e.bounced_at);
  const unsubscribed = written.filter((b) => b.status === "unsubscribed");
  const steps = sequenceDays().map((day, i) => {
    const mine = sent.filter((e) => e.step === i + 1);
    const got = mine.filter((e) => e.delivered_at).length;
    const answers = replied.filter((b) => Number(b.replied_step) === i + 1).length;
    return {
      number: i + 1, day, sent: mine.length, delivered: got, bounced: mine.filter((e) => e.bounced_at).length,
      replies: answers, reply_rate: rate(answers, got),
      // Stopped by them after this many emails.
      unsubscribes: unsubscribed.filter((b) => Number(b.step) === i + 1).length,
      registrations: registered.filter((b) => Number(b.step) === i + 1).length,
    };
  });
  return {
    enrolled: boxes.length,
    written_to: written.length,
    emails_sent: sent.length,
    delivered: delivered.length,
    delivery_rate: rate(delivered.length, sent.length),
    bounced: bounced.length,
    bounce_rate: rate(bounced.length, sent.length),
    replies: replied.length,
    reply_rate: rate(replied.length, written.length),
    unsubscribes: unsubscribed.length,
    unsubscribe_rate: rate(unsubscribed.length, written.length),
    registrations: registered.length,
    registration_rate: rate(registered.length, written.length),
    campaign_launches: launched.length,
    paid_conversions: paid == null ? null : written.filter((b) => paid.has(b.id)).length,
    // Marked by the team on the page: nothing we can read says a call was booked.
    calls_booked: ledger.filter((r) => r.booked_at).length,
    steps,
  };
}

/** The page's top: settings, the ledger by status, today's spend, the numbers. */
export async function overview({ deps = {}, now = new Date() } = {}) {
  const d = using(deps);
  const { db } = d;
  const settings = await readSettings({ deps });
  const ledger = await db.all(LEDGER, { columns: "id,status,reason,analysis,booked_at,enrolled_at" });
  const boxes = await db.all(OUTBOX, {
    where: { sequence: BRAND_ACQUISITION_SEQUENCE },
    columns: "id,to_email,status,step,stop_reason,first_sent_at,reply_at,replied_step,signed_up_at,signed_up_user_id,activated_at",
  });
  const emails = await db.all(EMAILS, { where: { sequence: BRAND_ACQUISITION_SEQUENCE }, columns: "id,outbox_id,step,kind,delivered_at,bounced_at,cancelled_at" });

  // Paid conversions: the brands that registered and started a paid plan
  // after our first email (the app's own subscriptions, read the way the
  // brand newsletter reads them).
  let paid = null;
  let note = "";
  const registered = boxes.filter((b) => b.first_sent_at && b.signed_up_at);
  try {
    const users = registered.length ? await d.signups(registered.map((b) => lower(b.to_email))) : [];
    const since = new Map(users.filter((u) => u.paid_since).map((u) => [lower(u.email), new Date(u.paid_since).getTime()]));
    const ids = new Map(users.filter((u) => u.paid_since).map((u) => [String(u.user_id), new Date(u.paid_since).getTime()]));
    paid = new Set(registered.filter((b) => {
      const at = ids.get(String(b.signed_up_user_id)) ?? since.get(lower(b.to_email));
      return at != null && at >= new Date(b.first_sent_at).getTime();
    }).map((b) => b.id));
  } catch (err) {
    console.error("[brand-acquisition]", err.message);
    note = "The app’s database could not be read just now, so paid conversions are missing.";
  }

  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of ledger) if (r.status in counts) counts[r.status] += 1;
  const startedToday = ledger.filter((r) => sameDay(r.enrolled_at, now)).length;
  return {
    settings, limits: LIMITS, counts,
    ready: ledger.filter((r) => r.status === "waiting" && r.analysis).length,
    ai_usd_today: await spentToday(now, { deps }),
    started_today: startedToday,
    room_today: roomToday({ startedToday, perDay: settings.brand_acquisition_new_per_day, now }),
    days: sequenceDays(),
    lane: { ceiling: BRAND_ACQUISITION_LANE.ceiling, hours: BRAND_ACQUISITION_LANE.hours },
    numbers: funnelNumbers({ boxes, emails, ledger, paid }),
    note,
  };
}
