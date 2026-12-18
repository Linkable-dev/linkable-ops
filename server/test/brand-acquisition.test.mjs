import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SEQUENCES, LANES, BRAND_ACQUISITION_LANE, MAILBOXES, compose, buildMessage, nextDue, asHtml, choosePartnerLane, replyPlan,
  tellAppOptOut,
} from "../lib/direct-outreach.js";
import {
  BRAND_ACQUISITION_SEQUENCE, BRAND_ACQUISITION_STEPS, CATEGORY_WORDS, CALL_URL, sequenceDays, firstNameOf, plainLinks,
  linkPieces, creatorsBlock, acquisitionCopy, callLink, signupLink,
} from "../lib/brand-acquisition-copy.js";
import { CASE_STUDIES, DEFAULT_CASE_STUDY, pickCaseStudy, caseStudyFits } from "../lib/case-studies.js";
import {
  LEDGER, SPEND, DEFAULTS, LIMITS, COOL_OFF_DAYS, CONVERSATION_QUIET_DAYS, ANALYSIS_MODEL, TEXT_CAPS, CANDIDATES_SQL, HOLDS_SQL,
  NOT_ENOUGH_KNOWN, NOT_ENOUGH_CREATORS, ALREADY_WRITTEN, READY_WAITING,
  settingProblem, readSettings, saveSetting, eligibility, dedupe, registrableDomain, outboxDomain, factsThin, knowsEnough,
  analysisInput, applyAnalysis, fallbackNote, fallbackSubjects, pickThree, outboxRow, roomToday, runFinder, holdDecision,
  checkHolds, ledgerEnding, syncLedger, sendRound, founderNote, founderReply, listBrands, previewBrand, skipBrand, bookedCall,
  funnelNumbers, overview,
} from "../lib/brand-acquisition.js";
import { answerPerson, decide } from "../lib/outreach-answers.js";
import { pickCreators } from "../lib/outreach-matches.js";
import {
  statusLabel, progressLine, canSkip, canMarkCall, percent, maybe, headlineCell, HEADLINE, stepCell, STEP_COLUMNS,
  deliveryLine, runSummary, dryRunLines, emailHeading,
} from "../../src/components/gtm/brandAcquisition.js";

// "Brand Acquisition: 6-touchpoint sequence" (Federico, 15 Dec 2026): six
// emails over 30 days to brands creators pitched through Linkable, in the
// spec's own words.

const MONDAY = new Date("2027-01-11T09:00:00Z");
const daysAgo = (n, from = MONDAY) => new Date(new Date(from).getTime() - n * 86400000).toISOString();

const BRAND_ID = "11111111-1111-4111-8111-111111111111";
/** A brand creators pitched that may start: every rule passes. */
const brand = (extra = {}) => ({
  id: BRAND_ID, name: "Glow Lab", domain: "glowlab.co.uk", store_url: "https://www.glowlab.co.uk", category: "BEAUTY_SKINCARE", country: "GB",
  description: "Glow Lab makes vitamin C serums and daily moisturisers for sensitive skin, made in small batches in Bristol.",
  latest_product_title: "Vitamin C Brightening Serum",
  contact_email: "anna@glowlab.co.uk", contact_name: "Anna Reed", contact_role: "Founder", contact_verified: true, contact_source: "hunter",
  contact_bounced: [], contact_bad_at: null, declined_until: null, linkable_brand_user_id: null, removed_by: "", live: true,
  pitches_count: 2, sent_count: 2, running_count: 0, last_ended_at: daysAgo(9), declined_count: 0, accepted_count: 0, last_reply_at: null,
  email_registered: false, opted_out: false,
  ...extra,
});

const creatorIn = (i, country = "UNITED KINGDOM", niche = "BEAUTY_SKINCARE") => ({
  handle: `skin.creator${i}`, country, niches: [niche], followers: 4200 + i * 3900, engagement: 2 + i / 4,
});
const POOL = Array.from({ length: 8 }, (_, i) => creatorIn(i + 1));

const ANSWER = {
  creatorType: "skincare and beauty creators", specificProduct: "vitamin C serums", industry: "skincare",
  subject1: "Creators for Glow Lab's vitamin C serums", subject3: "A creator affiliate programme for Glow Lab",
  subject5: "Finding and managing creators in one place", subject6: "Planning Glow Lab's creator programme",
  creatorNotes: [
    "Skincare routines to a mid-sized following suit a morning routine video built around your vitamin C serums.",
    "A smaller skincare following fits a two-week trial diary of your serums.",
    "Beauty content at this size would suit a simple evening routine featuring your serums.",
  ],
};

const THREE = pickThree(POOL, brand());
const APPLIED = applyAnalysis(ANSWER, brand(), THREE);
const outbox = (extra = {}, b = brand()) => {
  const a = applyAnalysis(ANSWER, b, THREE);
  return { ...outboxRow(b, a.fields, a.creators, { ledgerId: "l1", now: MONDAY }), id: "o1", thread: [], unsub_token: "a".repeat(32), created_at: MONDAY.toISOString(), ...extra };
};

const SIGNUP = (n, email = "anna%40glowlab.co.uk") => `https://app.linkable.link/auth/brand/sign-up?utm_source=outreach&utm_medium=email&utm_campaign=brand-acquisition-${n}&email=${email}`;
const CALL = (n) => `https://calendly.com/federico-linkable/linkable-demo?utm_source=outreach&utm_medium=email&utm_campaign=brand-acquisition-${n}`;
const SIGN_OFF = "Best,\nThe Linkable Team";
const FOOTER = "Not interested? Reply 'no thanks' and we won't write to you again.";

// ---- a list held in memory, in place of the database ----

const UNIQUE = {
  [LEDGER]: [(r) => r.pitch_brand_id, (r) => (r.domain ? `d:${r.domain}` : null)],
  prospector_outbox: [(r) => String(r.to_email || "").toLowerCase()],
  prospector_settings: [(r) => r.key],
  [SPEND]: [(r) => r.day],
};

function fakeDb(seed = {}) {
  const tables = { [LEDGER]: [], [SPEND]: [], prospector_settings: [], prospector_outbox: [], prospector_outbox_emails: [], ai_suppressions: [] };
  let n = 0;
  const copy = (r) => structuredClone(r);
  const hit = (where) => (row) => Object.entries(where).every(([k, v]) => (v === null ? row[k] == null : Array.isArray(v) ? v.includes(row[k]) : row[k] === v));
  const clash = (table, row) => (UNIQUE[table] || []).some((key) => key(row) != null && tables[table].some((r) => key(r) === key(row)));
  const db = {
    tables,
    writes: [],
    async all(table, { where = {} } = {}) {
      if (Object.values(where).some((v) => Array.isArray(v) && v.length === 0)) return [];
      return tables[table].filter(hit(where)).map(copy);
    },
    async insert(table, row) {
      if (clash(table, row)) return null;
      const full = { id: row.id || `${table}-${++n}`, ...row };
      tables[table].push(full);
      db.writes.push(`insert ${table}`);
      return copy(full);
    },
    async update(table, where, patch) {
      const rows = tables[table].filter(hit(where));
      rows.forEach((r) => Object.assign(r, patch));
      if (rows.length) db.writes.push(`update ${table}`);
      return rows.map(copy);
    },
    async page(table, { where = {}, search, from = 0, size = 50 } = {}) {
      const text = String(search?.text || "").toLowerCase();
      const rows = tables[table].filter(hit(where)).filter((r) => !text || search.columns.some((c) => String(r[c] || "").toLowerCase().includes(text)));
      return { items: rows.slice(from, from + size).map(copy), total: rows.length };
    },
  };
  for (const [table, rows] of Object.entries(seed)) for (const row of rows) tables[table].push(structuredClone(row));
  return db;
}

const setting = (key, value) => ({ key, value });
const ON = [setting("brand_acquisition", true)];
const SENDING = [...ON, setting("brand_acquisition_auto_send", true)];

/** Everything the feature reaches outside for, replaced. */
function world(seed = {}, extra = {}) {
  const db = fakeDb(seed);
  const sent = [];
  const asked = [];
  const queries = [];
  const calledBack = [];
  const usage = { input_tokens: 2000, output_tokens: 300 };
  const deps = {
    db,
    query: async (text, params) => {
      queries.push({ text, params });
      if (text === CANDIDATES_SQL) return { rows: (extra.brands || []).map((b) => structuredClone(b)) };
      if (text === HOLDS_SQL) return { rows: (extra.holds || []).map((f) => structuredClone(f)) };
      return { rows: [] };
    },
    pool: async () => extra.pool || POOL,
    ask: extra.ask || (async (req) => { asked.push(req); return { text: JSON.stringify(extra.answer || ANSWER), usage, stop_reason: "end_turn" }; }),
    send: extra.send || (async (payload) => { sent.push(payload); return { ok: true, id: `re_${sent.length}` }; }),
    callBack: async (row) => { calledBack.push(row.id); return 0; },
    signups: async () => extra.signups || [],
  };
  return { db, deps, sent, asked, queries, calledBack };
}

// ---- the six emails, in the spec's words ----

test("six emails on days 1, 4, 8, 14, 21 and 30, each a conversation of its own", () => {
  const sequence = SEQUENCES[BRAND_ACQUISITION_SEQUENCE];
  assert.equal(sequence.audience, "brand");
  assert.equal(sequence.steps, BRAND_ACQUISITION_STEPS);
  assert.equal(sequence.steps.length, 6);
  assert.deepEqual(sequence.steps.map((s) => s.afterDays), [0, 3, 4, 6, 7, 9]);
  assert.deepEqual(sequenceDays(), [1, 4, 8, 14, 21, 30]);
  for (const step of sequence.steps) assert.ok(step.subject, "every email has its own subject");
  // Email 1 on Monday 11 Jan 2027: email 2 three days on, and nothing after the sixth.
  assert.equal(nextDue(BRAND_ACQUISITION_SEQUENCE, 0, MONDAY).toISOString().slice(0, 10), "2027-01-14");
  assert.equal(nextDue(BRAND_ACQUISITION_SEQUENCE, 5, MONDAY), null);
});

test("email 1 is the spec's introduction, word for word", () => {
  const got = compose(outbox(), 0);
  assert.equal(got.problem, undefined);
  assert.equal(got.subject, "Creators for Glow Lab's vitamin C serums");
  assert.equal(got.text, [
    "Hi Anna,",
    "We came across Glow Lab and thought there could be a great opportunity to work with skincare and beauty creators to generate content and promote your vitamin C serums.",
    "We've built Linkable to help brands discover relevant creators, establish partnerships and drive sales through content and affiliate programmes.",
    "Are you currently looking to work with more creators?",
    `You can explore Linkable for free here (${SIGNUP(1)}), or we'd be happy to walk you through the platform.`,
    SIGN_OFF,
    FOOTER,
  ].join("\n\n"));
});

test("email 2 is the spec's three creators, word for word", () => {
  const got = compose(outbox(), 1);
  const [a, b, c] = APPLIED.creators;
  const line = (x) => `@${x.handle} (https://www.instagram.com/${x.handle}/) — ${x.followers >= 10000 ? `${Math.round(x.followers / 1000)}k` : `${(x.followers / 1000).toFixed(1)}k`} followers · beauty and skincare\n${x.note}`;
  assert.equal(got.subject, "3 creators we think could be a great fit for Glow Lab");
  assert.equal(got.text, [
    "Hi Anna,",
    "Given Glow Lab's focus on vitamin C serums, we've identified a few creators who we think could be a great fit for your brand:",
    line(a), line(b), line(c),
    "With Linkable, you can discover more creators like these, access detailed audience demographics, engagement data and previous brand collaborations, and choose who to work with based on your objectives.",
    `Get started for free (${SIGNUP(2)})`,
    `Alternatively, we'd be happy to discuss your creator strategy over a quick call (${CALL(2)}).`,
    SIGN_OFF,
    FOOTER,
  ].join("\n\n"));
  assert.deepEqual(APPLIED.creators.map((x) => x.note), ANSWER.creatorNotes);
});

test("emails 3, 5 and 6 are the spec's, word for word", () => {
  const three = compose(outbox(), 2);
  assert.equal(three.subject, "A creator affiliate programme for Glow Lab");
  assert.equal(three.text, [
    "Hi Anna,",
    "Have you considered building a creator affiliate programme for Glow Lab?",
    "Linkable helps you establish performance-driven creator partnerships, automatically track referred sales and manage commissions through a single platform.",
    "It's a great way to build long-term creator relationships while rewarding measurable results.",
    `Get started for free (${SIGNUP(3)})`,
    `If you'd like to discuss how to structure your programme, feel free to book a call (${CALL(3)}).`,
    SIGN_OFF,
    FOOTER,
  ].join("\n\n"));

  const five = compose(outbox(), 4);
  assert.equal(five.subject, "Finding and managing creators in one place");
  assert.equal(five.text, [
    "Hi Anna,",
    "Finding the right creators and managing partnerships across emails, DMs and spreadsheets can take hours every week.",
    "Linkable's AI Recruiter finds and contacts relevant creators based on your brand, campaign and target audience. Communication, content approvals, affiliate tracking and payouts then sit in one platform.",
    "You can also invite the creators you already work with and manage those partnerships on Linkable for free.",
    `Get started for free (${SIGNUP(5)})`,
    SIGN_OFF,
    FOOTER,
  ].join("\n\n"));

  const six = compose(outbox(), 5);
  assert.equal(six.subject, "Planning Glow Lab's creator programme");
  assert.equal(six.text, [
    "Hi Anna,",
    "If you're considering expanding your creator partnerships at Glow Lab, we'd be happy to help you identify the right creators, structure your campaign and get your programme off the ground.",
    "You can get started with Linkable for free, and our team can support you throughout the initial setup.",
    `Would you be interested in a quick call (${CALL(6)}) to explore what this could look like for your brand?`,
    SIGN_OFF,
    FOOTER,
  ].join("\n\n"));
});

const EMAIL_4_REST = [
  "Duradry, a personal care brand, generated over $50,000 in affiliate sales in under seven months while reducing its customer acquisition costs by 29%.",
  "By partnering with relevant creators and rewarding them for the sales they generated, the brand established an additional revenue channel while increasing its exposure across social media.",
];

test("email 4 names the brand's own industry when the case study is from it", () => {
  const got = compose(outbox(), 3);
  assert.equal(got.subject, "How a personal care brand built a creator sales channel");
  assert.equal(got.text, [
    "Hi Anna,",
    "We thought you might find it interesting to see how other brands in the skincare space are turning creator partnerships into a scalable acquisition channel.",
    ...EMAIL_4_REST,
    "Linkable gives brands like Glow Lab the tools to build, manage and scale their own creator programmes.",
    "If you'd like to explore how a similar strategy could work for your brand, we'd be happy to help.",
    `Book a call (${CALL(4)}) or get started for free (${SIGNUP(4)}).`,
    SIGN_OFF,
    FOOTER,
  ].join("\n\n"));
});

test("email 4 does not put the example in the brand's space when it is not from it", () => {
  const pets = brand({ name: "Paws & Co", domain: "pawsandco.com", category: "PETS", contact_email: "sam@pawsandco.com", contact_name: "Sam",
    description: "Paws & Co makes natural dog treats.", latest_product_title: "Salmon dog treats" });
  const a = applyAnalysis({ ...ANSWER, creatorType: "dog and pet creators", specificProduct: "natural dog treats", industry: "pet food" }, pets, THREE);
  const row = { ...outboxRow(pets, a.fields, a.creators, { now: MONDAY }), id: "o2", thread: [], unsub_token: "b".repeat(32) };
  const got = compose(row, 3);
  assert.equal(got.text.split("\n\n")[1], "We thought you might find it interesting to see how other ecommerce brands are turning creator partnerships into a scalable acquisition channel.");
  assert.doesNotMatch(got.text, /pet food space|in the .* space/);
  assert.equal(got.text.split("\n\n")[2], EMAIL_4_REST[0]);
  assert.ok(got.text.includes("Linkable gives brands like Paws & Co the tools to build, manage and scale their own creator programmes."));
});

test("email 4 never says or implies the featured brand used Linkable", () => {
  for (const row of [outbox(), outbox({}, brand({ category: "PETS" })), outbox({}, brand({ category: "" }))]) {
    const { text, subject } = compose(row, 3);
    assert.doesNotMatch(`${subject}\n${text}`, /(with|using|on|through|via|thanks to) Linkable/i);
    // Linkable is named once, in the spec's own sentence about the reader's brand.
    assert.equal(text.match(/Linkable/g).filter((_, i, all) => all.length).length, text.includes("The Linkable Team") ? 2 : 1);
    assert.match(text, /Linkable gives brands like Glow Lab the tools/);
    assert.doesNotMatch(text, /Duradry[^.]*Linkable|Linkable[^.]*Duradry/);
  }
});

test("with no name we can stand behind the greeting is “Hi there,”", () => {
  for (const b of [brand({ contact_name: "" }), brand({ contact_name: "Marketing Team" }), brand({ contact_name: "Glow Lab" }), brand({ contact_name: "Rebecca Stone", contact_email: "claire@glowlab.co.uk" })]) {
    const text = compose(outbox({}, b), 0).text;
    assert.ok(text.startsWith("Hi there,\n\nWe came across Glow Lab"), b.contact_name);
  }
  assert.equal(firstNameOf("Anna Reed", "anna@glowlab.co.uk", "Glow Lab"), "Anna");
  assert.equal(firstNameOf("TOM", "hello@shop.com", "Shop"), "Tom");
  assert.equal(firstNameOf("Head of Partnerships", "hello@shop.com", "Shop"), "");
  assert.equal(firstNameOf("Founder", "hello@shop.com", "Shop"), "");
  assert.equal(firstNameOf("J", "hello@shop.com", "Shop"), "");
  assert.equal(firstNameOf("anna@shop.com", "anna@shop.com", "Shop"), "");
});

test("the two kinds of link: the sign-up with their address, and the call, both marked per email", () => {
  const row = outbox();
  assert.equal(signupLink(row, 3), SIGNUP(3));
  assert.equal(callLink(4), CALL(4));
  assert.equal(CALL_URL, "https://calendly.com/federico-linkable/linkable-demo");
  const u = new URL(signupLink(row, 1));
  assert.equal(u.searchParams.get("utm_source"), "outreach");
  assert.equal(u.searchParams.get("utm_medium"), "email");
  assert.equal(u.searchParams.get("utm_campaign"), "brand-acquisition-1");
  assert.equal(u.searchParams.get("email"), "anna@glowlab.co.uk");
  // In the HTML the words are the link; in the text the address follows them.
  const composed = compose(row, 3);
  const html = buildMessage(row, 3, composed).payload.html;
  assert.ok(html.includes(`<a href="${CALL(4).replace(/&/g, "&amp;")}">Book a call</a> or <a href="${SIGNUP(4).replace(/&/g, "&amp;")}">get started for free</a>.`));
  assert.doesNotMatch(html, /\]\(|\[Book/);
  assert.doesNotMatch(composed.text, /\]\(/);
  assert.equal(plainLinks("See [here](https://a.b/c?x=1&y=2), now."), "See here (https://a.b/c?x=1&y=2), now.");
  assert.deepEqual(linkPieces("a [b](https://c.d) e"), [{ text: "a " }, { label: "b", url: "https://c.d" }, { text: " e" }]);
});

test("every email is from the team at brand@, can be unsubscribed from, and is not threaded under the first", () => {
  const row = outbox({ thread: [{ step: 1, at: MONDAY.toISOString(), message_id: "<one@linkable.link>" }], subject: "Creators for Glow Lab's vitamin C serums" });
  for (let i = 0; i < 6; i++) {
    const composed = compose(row, i);
    const { payload } = buildMessage(row, i, composed);
    assert.equal(payload.from, "Linkable Team <brand@linkable.link>");
    assert.deepEqual(payload.to, ["anna@glowlab.co.uk"]);
    assert.match(payload.headers["List-Unsubscribe"], /\/api\/out\/unsubscribe\?t=a{32}>, <mailto:unsubscribe@linkable\.link/);
    assert.equal(payload.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.equal(payload.headers["In-Reply-To"], undefined);
    assert.equal(payload.text, composed.text);
    assert.ok(payload.text.endsWith(`${SIGN_OFF}\n\n${FOOTER}`));
    assert.doesNotMatch(composed.subject, /^re:/i);
    assert.doesNotMatch(payload.text, /[!]|\{\{/);
  }
  assert.equal(MAILBOXES.brand, "brand@linkable.link");
});

test("an email with a gap fails instead of going out blank", () => {
  const row = outbox();
  assert.match(compose({ ...row, variables: { ...row.variables, creators: row.variables.creators.slice(0, 2) } }, 1).problem, /creators2/);
  assert.match(compose({ ...row, variables: { ...row.variables, specificProduct: " " } }, 0).problem, /specificProduct/);
  assert.match(compose({ ...row, variables: { ...row.variables, subject6: "" } }, 5).problem, /subject6/);
  assert.equal(creatorsBlock([{ handle: "a.b", followers: 1200, category: "pets", note: "" }, {}, {}]), "");
});

// ---- no other wording renders differently ----

// asHtml exactly as it was before this sequence was added (origin/main).
function asHtmlBefore(text) {
  const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const URL_ONLY = /^https?:\/\/\S+$/;
  const URL_IN_TEXT = /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]]/g;
  const linkLabel = (url) => {
    try { const u = new URL(url); return (u.hostname.replace(/^www\./, "") + u.pathname).replace(/\/+$/, ""); } catch { return url; }
  };
  const lineHtml = (line) => {
    let out = "";
    let last = 0;
    for (const m of line.matchAll(URL_IN_TEXT)) {
      out += escapeHtml(line.slice(last, m.index));
      out += `<a href="${escapeHtml(m[0])}">${escapeHtml(linkLabel(m[0]))}</a>`;
      last = m.index + m[0].length;
    }
    return out + escapeHtml(line.slice(last));
  };
  const paragraphs = String(text || "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  return paragraphs.map((paragraph) => {
    const lines = paragraph.split("\n").map((l) => l.trim());
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const next = lines[i + 1];
      if (next && URL_ONLY.test(next) && lines[i].search(URL_IN_TEXT) === -1) {
        const [, words, end] = lines[i].match(/^(.*?)([.!?:]*)$/);
        out.push(`<a href="${escapeHtml(next)}">${escapeHtml(words)}</a>${escapeHtml(end)}`);
        i += 1;
      } else {
        out.push(lineHtml(lines[i]));
      }
    }
    return `<p style="margin:0 0 1em">${out.join("<br>")}</p>`;
  }).join("\n");
}

test("every other sequence renders byte for byte as it did before", () => {
  // A value for every blank any wording has, links and brackets included.
  const base = {
    greeting: "Hi Anna,", signature: "Luca", senderName: "Luca from Linkable", footer: "Not for you? Reply 'no thanks' and I won't follow up.",
    companyName: "Molleln", language: "en", subjectLine: "creators & Molleln", listOffer: "Want the list? [it is here](https://example.org/list)",
    proofBlock: "Several creators posted about you.\nhttps://www.instagram.com/p/De6abc/", followUpHook: "One question <really>.",
    socialProof: "See https://www.linkable.link/stories, it is short.", closingOffer: "Reply and I'll send it.",
    exampleBrand: "@glossier", examplePost: "https://www.instagram.com/p/abc/", niche: "beauty", topic: "pitching brands",
    subject2: "Three brands", intro2: "Three for you:", brands2: "• One\n• Two", subject3: "More brands", intro3: "And:", brands3: "• Three",
    categoryBrands: "beauty and skincare", categoryFocus: "beauty and skincare", link: "https://app.linkable.link/auth/creator/sign-up?utm_source=outreach&email=a%40b.co",
    creatorList: "@amy https://www.instagram.com/p/De6abc/\n@bea https://www.instagram.com/p/De6abd/", distinctCreators: "4",
    matchedCreators: "@amy,@bea,@cat", matchedFollowers: "12400,5300,900", matchesWords: "beauty and skincare", matchesPlace: "UK", matchesIntro: "Saw you're looking for creators.",
  };
  let checked = 0;
  for (const [key, sequence] of Object.entries(SEQUENCES)) {
    if (key === BRAND_ACQUISITION_SEQUENCE) continue;
    assert.equal(sequence.labelledLinks, undefined, key);
    for (let i = 0; i < sequence.steps.length; i++) {
      const row = { audience: sequence.audience, sequence: key, to_email: "anna@example.com", unsub_token: "c".repeat(32), step: i, subject: "the first subject", thread: [{ step: 1, message_id: "<one@linkable.link>" }], variables: base };
      const composed = compose(row, i);
      assert.equal(composed.problem, undefined, `${key} step ${i + 1}`);
      assert.equal(composed.marked, undefined, `${key} has no labelled links`);
      const { payload } = buildMessage(row, i, composed);
      assert.equal(payload.text, composed.text);
      assert.equal(payload.html, asHtmlBefore(composed.text), `${key} step ${i + 1}`);
      assert.equal(asHtml(composed.text), asHtmlBefore(composed.text));
      if (i > 0) assert.equal(payload.headers["In-Reply-To"], "<one@linkable.link>", `${key} is still threaded`);
      checked += 1;
    }
  }
  assert.ok(checked >= 28, `${checked} emails compared`);
  // Text that happens to look like a labelled link is left alone everywhere else.
  const odd = "See [the list](https://example.org/list) and https://example.org/x.\nhttps://example.org/y";
  assert.equal(asHtml(odd), asHtmlBefore(odd));
});

// ---- who may start ----

test("a brand that passes every rule may start", () => {
  assert.equal(eligibility(brand(), MONDAY), "");
  assert.equal(COOL_OFF_DAYS, 5);
  assert.equal(CONVERSATION_QUIET_DAYS, 14);
});

test("rule 1: a pitch must have gone out to a contact", () => {
  assert.match(eligibility(brand({ sent_count: 0 }), MONDAY), /No creator's pitch has gone out/);
});

test("rule 2: a registered brand never starts", () => {
  assert.match(eligibility(brand({ linkable_brand_user_id: "u1" }), MONDAY), /already on Linkable/);
  assert.match(eligibility(brand({ email_registered: true }), MONDAY), /already on Linkable/);
  assert.match(eligibility(brand({ accepted_count: 1 }), MONDAY), /already on Linkable/);
});

test("rule 3: the creators' outreach is over, and has been for five days", () => {
  assert.match(eligibility(brand({ running_count: 1 }), MONDAY), /still running/);
  assert.match(eligibility(brand({ last_ended_at: daysAgo(4.9) }), MONDAY), /less than 5 days ago/);
  assert.equal(eligibility(brand({ last_ended_at: daysAgo(5) }), MONDAY), "");
  assert.match(eligibility(brand({ last_ended_at: null }), MONDAY), /can't tell when/);
});

test("rule 4: no live conversation, and nobody who said no", () => {
  assert.match(eligibility(brand({ last_reply_at: daysAgo(13) }), MONDAY), /replied to a creator in the last 14 days/);
  // Replied and then went quiet for 14 days: "conversation goes inactive".
  assert.equal(eligibility(brand({ last_reply_at: daysAgo(14) }), MONDAY), "");
  assert.match(eligibility(brand({ declined_count: 1 }), MONDAY), /declined a creator's pitch/);
  assert.match(eligibility(brand({ declined_until: daysAgo(-3) }), MONDAY), /asked not to be contacted/);
  assert.equal(eligibility(brand({ declined_until: daysAgo(3) }), MONDAY), "");
});

test("rule 5: a contact we can use", () => {
  assert.match(eligibility(brand({ contact_email: "" }), MONDAY), /no contact address/);
  assert.match(eligibility(brand({ contact_bounced: ["Anna@GlowLab.co.uk"] }), MONDAY), /bounced/);
  assert.equal(eligibility(brand({ contact_bounced: ["old@glowlab.co.uk"] }), MONDAY), "");
  assert.match(eligibility(brand({ contact_bad_at: daysAgo(2) }), MONDAY), /not working/);
  assert.match(eligibility(brand({ opted_out: true }), MONDAY), /opted out/);
  assert.match(eligibility(brand({ suppressed: true }), MONDAY), /do-not-write/);
  assert.match(eligibility(brand({ removed_by: "ops" }), MONDAY), /removed/);
  assert.match(eligibility(brand({ live: false }), MONDAY), /removed/);
  // What the sender itself would refuse is not enrolled either.
  assert.match(eligibility(brand({ contact_email: "support@glowlab.co.uk" }), MONDAY), /customer-service inbox/);
});

test("how the earlier pitches did decides nothing", () => {
  assert.equal(eligibility(brand({ open_count: 0, view_count: 0 }), MONDAY), "");
  assert.equal(eligibility(brand({ open_count: 9, view_count: 4 }), MONDAY), "");
  assert.doesNotMatch(CANDIDATES_SQL, /open_count|view_count|acted_at|brand_engaged_at/);
});

test("the main app is read with the columns it has, and the app's own opt-out rule", () => {
  for (const sql of [CANDIDATES_SQL, HOLDS_SQL]) {
    assert.match(sql, /'outreach' = ANY\(o\.lists\) OR 'all' = ANY\(o\.lists\) OR o\.lists IS NULL/);
    assert.match(sql, /x\.direction = 'brand' AND NOT x\.auto_reply/);
    assert.match(sql, /x\.received_at/);
    assert.match(sql, /lemlist_state IN \('pending', 'queued', 'enrolled', 'no_contact'\)/);
    assert.match(sql, /p\.deleted = '-infinity'/);
    assert.doesNotMatch(sql, /\b(insert|update|delete)\b/i);
  }
  assert.match(CANDIDATES_SQL, /p\.contact_email <> '' AND p\.lemlist_state IN \('enrolled', 'ended'\)/);
  assert.match(CANDIDATES_SQL, /pb\.deleted = '-infinity' AND s\.sent_count > 0/);
  assert.match(CANDIDATES_SQL, /u\.deleted = 'infinity'/);
});

test("rule 6: once per brand, ever, by brand and by domain", () => {
  const seen = (rows) => ({
    ledger: new Map(rows.map((r) => [r.pitch_brand_id, r])),
    ledgerDomains: new Map(rows.filter((r) => r.domain).map((r) => [r.domain, r])),
    outboxEmails: new Set(), activeDomains: new Set(),
  });
  assert.equal(dedupe(brand(), seen([])), "");
  for (const status of ["enrolled", "done", "stopped", "skipped"]) {
    assert.match(dedupe(brand(), seen([{ pitch_brand_id: BRAND_ID, domain: "glowlab.co.uk", status }])).reason, /once already/);
  }
  // Still waiting: it is looked at again.
  assert.equal(dedupe(brand(), seen([{ pitch_brand_id: BRAND_ID, domain: "glowlab.co.uk", status: "waiting" }])), "");
  // Another row of the main app on the same domain is the same brand.
  const twin = brand({ id: "22222222-2222-4222-8222-222222222222", domain: "shop.glowlab.co.uk", contact_email: "tom@glowlab.co.uk" });
  const got = dedupe(twin, seen([{ pitch_brand_id: BRAND_ID, domain: "glowlab.co.uk", status: "waiting" }]));
  assert.match(got.reason, /once already/);
  assert.equal(got.record, null);
  assert.equal(registrableDomain("https://www.Shop.GlowLab.co.uk/collections/all"), "glowlab.co.uk");
  assert.equal(registrableDomain("blog.acme.com"), "acme.com");
  assert.equal(registrableDomain("acme.myshopify.com"), "acme.myshopify.com");
  assert.equal(registrableDomain(""), "");
});

test("rule 7: never alongside or after another of our sequences", () => {
  const seen = { ledger: new Map(), ledgerDomains: new Map(), outboxEmails: new Set(["anna@glowlab.co.uk"]), activeDomains: new Set() };
  assert.deepEqual(dedupe(brand(), seen), { reason: "Already written to by another sequence.", record: "skipped" });
  assert.equal(ALREADY_WRITTEN, "Already written to by another sequence.");
  const busy = { ledger: new Map(), ledgerDomains: new Map(), outboxEmails: new Set(), activeDomains: new Set(["glowlab.co.uk"]) };
  assert.equal(dedupe(brand(), busy).record, "waiting");
  assert.match(dedupe(brand(), busy).reason, /Another sequence is writing to this brand now/);
  assert.equal(outboxDomain({ to_email: "tom@gmail.com", variables: {} }), "");
  assert.equal(outboxDomain({ to_email: "tom@glowlab.co.uk", variables: {} }), "glowlab.co.uk");
  assert.equal(outboxDomain({ to_email: "tom@gmail.com", variables: { companyDomain: "https://www.glowlab.co.uk/" } }), "glowlab.co.uk");
});

// ---- the analysis ----

test("the model is given the brand's own facts and the three creators, and nothing about a pitch", () => {
  const text = analysisInput({ ...brand(), contact_name: "Anna Reed", pitches_count: 2 }, THREE);
  assert.ok(text.includes("Name: Glow Lab"));
  assert.ok(text.includes("Latest product: Vitamin C Brightening Serum"));
  assert.ok(text.includes("Category: beauty and skincare"));
  assert.match(text, /1\. posts about beauty and skincare, [\d.]+k followers/);
  assert.doesNotMatch(text, /pitch|Anna|anna@|skin\.creator/i);
  assert.equal(ANALYSIS_MODEL, "claude-opus-5-5");
});

test("a good answer is used as written", () => {
  assert.deepEqual(APPLIED.fallbacks, []);
  assert.deepEqual(APPLIED.fields, {
    creatorType: "skincare and beauty creators", specificProduct: "vitamin C serums", industry: "skincare",
    subject1: ANSWER.subject1, subject3: ANSWER.subject3, subject5: ANSWER.subject5, subject6: ANSWER.subject6,
  });
});

test("every blank is capped and checked, and falls back to fixed wording", () => {
  const bad = {
    creatorType: "x".repeat(61), specificProduct: "Amazing serums!", industry: "Skincare 🙂",
    subject1: "RE: quick question", subject3: "YOU WON'T BELIEVE THIS OFFER", subject5: "s".repeat(61), subject6: "About the pitch you received",
    creatorNotes: ["Worked with three skincare brands last year and drove 12% more sales.", "n".repeat(161), "She loves serums and would film her routine."],
  };
  const got = applyAnalysis(bad, brand(), THREE);
  assert.deepEqual(got.fields, {
    ...CATEGORY_WORDS.BEAUTY_SKINCARE,
    ...fallbackSubjects("Glow Lab"),
  });
  assert.deepEqual(got.fallbacks, ["creatorType", "specificProduct", "industry", "subject1", "subject3", "subject5", "subject6", "creatorNote1", "creatorNote2", "creatorNote3"]);
  for (const c of got.creators) {
    assert.ok(c.note.length <= TEXT_CAPS.note);
    assert.match(c.note, /^Posts beauty and skincare content to [\d.]+k followers; a short video of your beauty and skincare products in use would fit\.$/);
  }
  // Tidied rather than refused: a capital first letter and a full stop.
  const tidy = applyAnalysis({ ...ANSWER, creatorType: "Skincare creators.", industry: "Skincare" }, brand(), THREE);
  assert.equal(tidy.fields.creatorType, "skincare creators");
  assert.equal(tidy.fields.industry, "skincare");
  assert.deepEqual(tidy.fallbacks, []);
  // A product the brand's own facts do not mention is not printed.
  const invented = applyAnalysis({ ...ANSWER, specificProduct: "luxury handbags" }, brand(), THREE);
  assert.equal(invented.fields.specificProduct, "beauty and skincare products");
});

test("thin facts get the category wording, and with no category the brand is not written to", () => {
  const thin = brand({ description: "", latest_product_title: "" });
  assert.equal(factsThin(thin), true);
  assert.equal(knowsEnough(thin), true);
  const got = applyAnalysis(ANSWER, thin, THREE);
  // Whatever the model said about a product, the category's fixed wording is used.
  assert.equal(got.fields.creatorType, "beauty and skincare creators");
  assert.equal(got.fields.specificProduct, "beauty and skincare products");
  assert.equal(got.fields.industry, "beauty and skincare");
  // Both of the spec's sentences read correctly with it.
  const row = { ...outboxRow(thin, got.fields, got.creators, { now: MONDAY }), thread: [], unsub_token: "d".repeat(32) };
  assert.ok(compose(row, 0).text.includes("to generate content and promote your beauty and skincare products."));
  assert.ok(compose(row, 1).text.includes("Given Glow Lab's focus on beauty and skincare products, we've identified"));
  assert.ok(compose(row, 3).text.includes("other brands in the beauty and skincare space"));

  const unknown = brand({ description: "", latest_product_title: "", category: "" });
  assert.equal(knowsEnough(unknown), false);
  assert.deepEqual(applyAnalysis(ANSWER, unknown, THREE), { problem: "We don't know enough about this brand to write to it." });
  assert.equal(NOT_ENOUGH_KNOWN, "We don't know enough about this brand to write to it.");
  // An answer that could not be read at all: the fixed wording, start to finish.
  const none = applyAnalysis(null, brand(), THREE);
  assert.equal(none.fields.specificProduct, "beauty and skincare products");
  assert.equal(none.fields.subject1, "Creators for Glow Lab");
  assert.equal(none.creators.length, 3);
  for (const words of Object.values(CATEGORY_WORDS)) {
    assert.ok(words.creatorType.length <= 60 && words.specificProduct.length <= 60 && words.industry.length <= 40);
    assert.doesNotMatch(Object.values(words).join(" "), /[A-Z!]/);
  }
});

test("a note about a creator is never longer than the cap, whatever the product", () => {
  const c = { handle: "a.b", followers: 1234567, category: "health and wellness" };
  assert.ok(fallbackNote(c, "p".repeat(60)).length <= TEXT_CAPS.note);
  assert.ok(fallbackNote(c, "p".repeat(200)).length <= TEXT_CAPS.note);
  const long = applyAnalysis({ ...ANSWER, creatorNotes: ["a".repeat(160), "b".repeat(161), ""] }, brand(), THREE);
  for (const x of long.creators) assert.ok(x.note.length <= TEXT_CAPS.note + 1, String(x.note.length));
  assert.equal(TEXT_CAPS.note, 160);
  for (const s of Object.values(fallbackSubjects("A very long brand name that goes on and on and on for ever"))) assert.ok(s.length <= TEXT_CAPS.subject);
});

// ---- the three creators ----

test("three creators of the brand's country and category, and not the same three for every brand", () => {
  assert.equal(THREE.length, 3);
  assert.equal(new Set(THREE.map((c) => c.handle)).size, 3);
  for (const c of THREE) assert.equal(c.category, "beauty and skincare");
  const sets = new Set(["a.com", "b.com", "c.com", "d.com", "e.com", "f.com"].map((domain) => pickThree(POOL, brand({ domain })).map((c) => c.handle).join()));
  assert.ok(sets.size > 1, "brands get different creators");
});

test("too few in the brand's country: the category in any country we work in", () => {
  const pool = [creatorIn(1), creatorIn(2), creatorIn(3, "UNITED STATES"), creatorIn(4, "USA"), creatorIn(5, "FRANCE")];
  assert.equal(pickCreators(pool, { country: "GB", vertical: "BEAUTY_SKINCARE", seed: "x" }).length, 2);
  const got = pickThree(pool, brand());
  assert.equal(got.length, 3);
  assert.ok(!got.some((c) => c.handle === "skin.creator5"), "never a creator outside our countries");
  // A brand in a country we have no creators in gets the same widening.
  assert.equal(pickThree(pool, brand({ country: "DE" })).length, 3);
});

test("fewer than three anywhere: the brand waits", () => {
  assert.equal(pickThree([creatorIn(1), creatorIn(2, "UNITED STATES")], brand()), null);
  assert.equal(pickThree(POOL, brand({ category: "PETS" })), null);
  assert.equal(pickThree(POOL, brand({ category: "" })), null);
  assert.equal(NOT_ENOUGH_CREATORS, "Not enough matching creators yet.");
});

// ---- the case study library ----

test("the library holds the spec's one verified example, and picks by industry", () => {
  assert.equal(CASE_STUDIES.length, 1);
  assert.deepEqual(DEFAULT_CASE_STUDY, {
    key: "duradry", brand: "Duradry", descriptor: "a personal care brand", industries: ["BEAUTY_SKINCARE", "HEALTH_WELLNESS"],
    sentence: "Duradry, a personal care brand, generated over $50,000 in affiliate sales in under seven months while reducing its customer acquisition costs by 29%.",
    subject: "How a personal care brand built a creator sales channel",
  });
  assert.equal(pickCaseStudy({ category: "HEALTH_WELLNESS" }).key, "duradry");
  assert.equal(pickCaseStudy({ category: "PETS" }).key, "duradry");
  assert.equal(pickCaseStudy({}).key, "duradry");
  assert.equal(caseStudyFits(DEFAULT_CASE_STUDY, { category: "beauty_skincare" }), true);
  assert.equal(caseStudyFits(DEFAULT_CASE_STUDY, { category: "PETS" }), false);
  for (const c of CASE_STUDIES) assert.doesNotMatch(`${c.sentence} ${c.subject}`, /Linkable/);
  assert.equal(acquisitionCopy(outbox()).subject4, "How a personal care brand built a creator sales channel");
});

// ---- settings and the day's limits ----

test("settings: switches are on or off, numbers stay inside their limits, replies stay with us", () => {
  assert.deepEqual(DEFAULTS, {
    brand_acquisition: false, brand_acquisition_auto_send: false, brand_acquisition_new_per_day: 10,
    brand_acquisition_ai_usd_per_day: 3, brand_acquisition_replies_to: "federico@linkable.link",
  });
  assert.equal(LIMITS.brand_acquisition_new_per_day, 40);
  assert.equal(settingProblem("brand_acquisition", true), "");
  assert.match(settingProblem("brand_acquisition", "yes"), /on or off/);
  assert.match(settingProblem("brand_acquisition_auto_send", 1), /on or off/);
  assert.equal(settingProblem("brand_acquisition_new_per_day", 40), "");
  assert.match(settingProblem("brand_acquisition_new_per_day", 41), /whole number from 1 to 40/);
  assert.match(settingProblem("brand_acquisition_new_per_day", 0), /whole number/);
  assert.match(settingProblem("brand_acquisition_ai_usd_per_day", 2.5), /whole number/);
  assert.equal(settingProblem("brand_acquisition_replies_to", "luca@linkable.link"), "");
  assert.match(settingProblem("brand_acquisition_replies_to", "someone@gmail.com"), /linkable\.link/);
  assert.match(settingProblem("brand_acquisition_replies_to", ""), /linkable\.link/);
  assert.match(settingProblem("nope", 1), /doesn’t exist/);
});

test("a setting is kept and read back; a bad one is refused in a sentence", async () => {
  const w = world();
  assert.deepEqual(await readSettings({ deps: w.deps }), DEFAULTS);
  const got = await saveSetting("brand_acquisition_new_per_day", 25, { name: "Luca" }, { deps: w.deps, now: MONDAY });
  assert.equal(got.brand_acquisition_new_per_day, 25);
  await saveSetting("brand_acquisition_new_per_day", 12, { name: "Luca" }, { deps: w.deps, now: MONDAY });
  assert.equal((await readSettings({ deps: w.deps })).brand_acquisition_new_per_day, 12);
  assert.equal(w.db.tables.prospector_settings.length, 1);
  await assert.rejects(saveSetting("brand_acquisition_new_per_day", 400, null, { deps: w.deps }), (e) => e.status === 400 && /whole number/.test(e.message));
  // A value somebody put in the table by hand that is not valid is ignored.
  w.db.tables.prospector_settings.push({ key: "brand_acquisition_auto_send", value: "true" });
  assert.equal((await readSettings({ deps: w.deps })).brand_acquisition_auto_send, false);
});

test("room for new brands: the day's number, and nothing at the weekend", () => {
  assert.equal(roomToday({ startedToday: 0, perDay: 10, now: MONDAY }), 10);
  assert.equal(roomToday({ startedToday: 7, perDay: 10, now: MONDAY }), 3);
  assert.equal(roomToday({ startedToday: 12, perDay: 10, now: MONDAY }), 0);
  assert.equal(roomToday({ startedToday: 0, perDay: 10, now: new Date("2027-01-09T10:00:00Z") }), 0);
  assert.equal(roomToday({ startedToday: 0, perDay: 10, now: new Date("2027-01-10T10:00:00Z") }), 0);
});

// ---- the run ----

const many = (n) => Array.from({ length: n }, (_, i) => brand({
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, name: `Brand ${i + 1}`, domain: `brand${i + 1}.com`,
  contact_email: `ana@brand${i + 1}.com`, contact_name: "Ana", description: "Makes vitamin C serums.", last_ended_at: daysAgo(30 - i),
}));

test("with the switch off nothing is looked up, analysed or enrolled", async () => {
  const w = world({}, { brands: [brand()] });
  assert.deepEqual(await runFinder({ now: MONDAY, deps: w.deps }), { off: true });
  assert.equal(w.queries.length, 0);
  assert.equal(w.asked.length, 0);
  assert.deepEqual(w.db.writes, []);
});

test("a brand that may start is analysed once and handed to the sender", async () => {
  const w = world({ prospector_settings: SENDING }, { brands: [brand()] });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(got.enrolled, 1);
  assert.equal(w.asked.length, 1);
  assert.equal(w.asked[0].model, "claude-opus-5-5");
  assert.equal(w.asked[0].temperature, null);
  assert.equal(w.asked[0].outputConfig.format.type, "json_schema");
  assert.doesNotMatch(w.asked[0].messages[0].content, /pitch|anna@/i);
  const [box] = w.db.tables.prospector_outbox;
  assert.equal(box.sequence, "brand_acquisition");
  assert.equal(box.audience, "brand");
  assert.equal(box.status, "active");
  assert.equal(box.to_email, "anna@glowlab.co.uk");
  assert.equal(box.variables.pitchBrandId, BRAND_ID);
  assert.equal(box.variables.companyDomain, "glowlab.co.uk");
  assert.equal(box.variables.caseStudy, "duradry");
  assert.equal(box.variables.creators.length, 3);
  assert.equal(compose({ ...box, thread: [] }, 0).problem, undefined);
  const [row] = w.db.tables[LEDGER];
  assert.equal(row.status, "enrolled");
  assert.equal(row.outbox_id, box.id);
  assert.equal(row.pitch_brand_id, BRAND_ID);
  assert.equal(row.domain, "glowlab.co.uk");
  assert.equal(row.pitches_count, 2);
  assert.equal(box.variables.brandAcquisition, row.id);
  // 2,000 tokens in at $4 and 300 out at $20 per million.
  assert.equal(row.ai_cost_usd, 0.014);
  assert.equal(w.db.tables[SPEND][0].ai_usd, 0.014);
  assert.equal(w.db.tables[SPEND][0].day, "2027-01-11");

  // The next run: the same brand is not looked at twice, not analysed, not enrolled.
  const again = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(again.enrolled, 0);
  assert.equal(again.already_once, 1);
  assert.equal(w.asked.length, 1);
  assert.equal(w.db.tables.prospector_outbox.length, 1);
});

test("two rows of the main app on one domain start once", async () => {
  const twin = brand({ id: "22222222-2222-4222-8222-222222222222", domain: "www.glowlab.co.uk", contact_email: "tom@glowlab.co.uk", contact_name: "Tom" });
  const w = world({ prospector_settings: SENDING }, { brands: [brand(), twin] });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(got.enrolled, 1);
  assert.equal(w.db.tables.prospector_outbox.length, 1);
  assert.equal(w.db.tables[LEDGER].length, 1);
  assert.equal(w.asked.length, 1);
});

test("an address another sequence already wrote to is skipped for good, and costs nothing", async () => {
  const w = world({
    prospector_settings: SENDING,
    prospector_outbox: [{ id: "old", audience: "brand", sequence: "brand_names", status: "done", to_email: "Anna@GlowLab.co.uk", variables: {} }],
  }, { brands: [brand()] });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(got.enrolled, 0);
  assert.equal(got.skipped, 1);
  assert.equal(w.asked.length, 0);
  assert.equal(w.db.tables.prospector_outbox.length, 1);
  assert.equal(w.db.tables[LEDGER][0].status, "skipped");
  assert.equal(w.db.tables[LEDGER][0].reason, "Already written to by another sequence.");
});

test("a brand another sequence is writing to now waits; one on our do-not-write list is left out", async () => {
  const w = world({
    prospector_settings: SENDING,
    prospector_outbox: [{ id: "live", audience: "brand", sequence: "brand_matches", status: "active", to_email: "hello@glowlab.co.uk", variables: { companyDomain: "glowlab.co.uk" } }],
    ai_suppressions: [{ email: "ana@brand1.com", reason: "opt_out" }],
  }, { brands: [brand(), many(1)[0]] });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(got.enrolled, 0);
  assert.equal(w.asked.length, 0);
  assert.equal(got.not_eligible["They are on our do-not-write list."], 1);
  const [row] = w.db.tables[LEDGER];
  assert.equal(row.status, "waiting");
  assert.match(row.reason, /Another sequence is writing to this brand now/);
});

test("not enough creators, or nothing known: the brand waits with the reason and is looked at again", async () => {
  const pets = brand({ id: "33333333-3333-4333-8333-333333333333", name: "Paws", domain: "paws.com", contact_email: "sam@paws.com", category: "PETS" });
  const blank = brand({ id: "44444444-4444-4444-8444-444444444444", name: "Mystery", domain: "mystery.com", contact_email: "jo@mystery.com", category: "", description: "", latest_product_title: "" });
  const w = world({ prospector_settings: SENDING }, { brands: [pets, blank] });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(got.enrolled, 0);
  assert.equal(got.waiting, 2);
  assert.equal(w.asked.length, 0, "nothing is analysed for a brand that cannot start");
  const reasons = Object.fromEntries(w.db.tables[LEDGER].map((r) => [r.brand_name, [r.status, r.reason]]));
  assert.deepEqual(reasons.Paws, ["waiting", "Not enough matching creators yet."]);
  assert.deepEqual(reasons.Mystery, ["waiting", "We don't know enough about this brand to write to it."]);
  // Later there are pet creators: the same brand starts.
  const petPool = [1, 2, 3].map((i) => creatorIn(i, "UNITED KINGDOM", "PETS"));
  const later = world({ prospector_settings: SENDING, [LEDGER]: w.db.tables[LEDGER] }, { brands: [pets], pool: petPool,
    answer: { ...ANSWER, creatorType: "dog and pet creators", specificProduct: "vitamin C serums", industry: "pet care" } });
  assert.equal((await runFinder({ now: MONDAY, deps: later.deps })).enrolled, 1);
  assert.equal(later.db.tables[LEDGER].find((r) => r.brand_name === "Paws").status, "enrolled");
});

test("the day's number of new brands is kept", async () => {
  const w = world({ prospector_settings: [...SENDING, setting("brand_acquisition_new_per_day", 2)] }, { brands: many(5) });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(got.enrolled, 2);
  assert.equal(got.held_for_tomorrow, 3);
  assert.equal(got.room_left_today, 0);
  assert.equal(w.asked.length, 2, "nobody is analysed past the day's number");
  assert.equal(w.db.tables.prospector_outbox.length, 2);
  // Longest waiting first.
  assert.deepEqual(w.db.tables.prospector_outbox.map((b) => b.variables.companyName), ["Brand 1", "Brand 2"]);
  // Later the same day: still full. The next working day: two more.
  assert.equal((await runFinder({ now: new Date("2027-01-11T15:25:00Z"), deps: w.deps })).enrolled, 0);
  assert.equal((await runFinder({ now: new Date("2027-01-12T07:25:00Z"), deps: w.deps })).enrolled, 2);
  // And never at the weekend.
  assert.equal((await runFinder({ now: new Date("2027-01-16T09:25:00Z"), deps: w.deps })).enrolled, 0);
});

test("the day's Claude budget is kept", async () => {
  const w = world({
    prospector_settings: [...SENDING, setting("brand_acquisition_ai_usd_per_day", 1)],
    [SPEND]: [{ day: "2027-01-11", ai_usd: 0.99 }],
  }, { brands: many(3) });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  // 0.99 spent: one more analysis fits under $1, and it takes the day over.
  assert.equal(w.asked.length, 1);
  assert.equal(got.enrolled, 1);
  assert.equal(got.ai_budget_used, true);
  assert.equal(got.held_for_tomorrow, 2);
  assert.equal(w.db.tables[SPEND][0].ai_usd, 1.004);
});

test("a run analyses a few brands and leaves the rest for the next one", async () => {
  const w = world({ prospector_settings: [...SENDING, setting("brand_acquisition_new_per_day", 40)] }, { brands: many(9) });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(w.asked.length, 6);
  assert.equal(got.enrolled, 6);
  assert.equal(got.held_for_next_run, 3);
});

test("with sending off a brand is made ready and readable, and nothing is handed to the sender", async () => {
  const w = world({ prospector_settings: ON }, { brands: [brand()] });
  const got = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(got.enrolled, 0);
  assert.equal(got.ready, 1);
  assert.equal(w.db.tables.prospector_outbox.length, 0, "no email exists for it");
  const [row] = w.db.tables[LEDGER];
  assert.equal(row.status, "waiting");
  assert.equal(row.reason, READY_WAITING);
  assert.equal(row.analysis.specificProduct, "vitamin C serums");
  // Its six emails can be read before anything is turned on.
  const preview = await previewBrand(row.id, { deps: w.deps, now: MONDAY });
  assert.equal(preview.emails.length, 6);
  assert.equal(preview.missing, "");
  assert.equal(preview.emails[0].text, compose(outbox(), 0).text);
  assert.deepEqual(preview.emails.map((e) => e.day), [1, 4, 8, 14, 21, 30]);
  // A second run does not analyse it again.
  await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(w.asked.length, 1);
  // Sending is turned on: it starts, with the words already written.
  w.db.tables.prospector_settings.push(setting("brand_acquisition_auto_send", true));
  const on = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(on.enrolled, 1);
  assert.equal(w.asked.length, 1);
  assert.equal(w.db.tables.prospector_outbox.length, 1);
  assert.equal(w.db.tables[LEDGER][0].status, "enrolled");
});

test("a brand that was ready and no longer may start says why", async () => {
  const w = world({ prospector_settings: ON }, { brands: [brand()] });
  await runFinder({ now: MONDAY, deps: w.deps });
  const next = world({ prospector_settings: SENDING, [LEDGER]: w.db.tables[LEDGER] }, { brands: [brand({ running_count: 1 })] });
  const got = await runFinder({ now: MONDAY, deps: next.deps });
  assert.equal(got.enrolled, 0);
  assert.equal(next.db.tables[LEDGER][0].status, "waiting");
  assert.match(next.db.tables[LEDGER][0].reason, /still running/);
  assert.equal(next.db.tables.prospector_outbox.length, 0);
});

test("a dry run lists who would start and why the others would not, asks Claude nothing and writes nothing", async () => {
  const w = world({ prospector_settings: ON }, { brands: [brand(), brand({ id: "55555555-5555-4555-8555-555555555555", name: "Busy", domain: "busy.com", contact_email: "al@busy.com", running_count: 1 })] });
  const got = await runFinder({ now: MONDAY, deps: w.deps, dryRun: true });
  assert.equal(got.dry_run, true);
  assert.deepEqual(got.would_enrol, [{ brand: "Glow Lab", email: "anna@glowlab.co.uk" }]);
  assert.deepEqual(got.not_now, [{ brand: "Busy", email: "al@busy.com", reason: "A creator's outreach to them is still running." }]);
  assert.equal(w.asked.length, 0);
  assert.deepEqual(w.db.writes, []);
});

// ---- the look before every send ----

const facts = (extra = {}) => ({
  id: BRAND_ID, email: "anna@glowlab.co.uk", found: true, live: true, linkable_brand_user_id: null, contact_email: "anna@glowlab.co.uk",
  contact_bounced: [], contact_bad_at: null, running_count: 0, accepted_count: 0, last_reply_at: null, last_declined_at: null,
  user_id: null, user_created: null, opted_out: false, ...extra,
});

test("nothing in the way: the email goes", () => {
  assert.deepEqual(holdDecision(outbox(), facts(), MONDAY), { action: "send" });
});

test("a brand that registered stops, the house “signed up” way", () => {
  for (const f of [facts({ linkable_brand_user_id: "u1" }), facts({ user_id: "u2", user_created: "2027-01-10T10:00:00Z" }), facts({ accepted_count: 1 })]) {
    const got = holdDecision(outbox(), f, MONDAY);
    assert.equal(got.action, "stop");
    assert.equal(got.status, "done");
    assert.equal(got.stop_reason, "signed up");
  }
});

test("a creator's outreach running again: not now, looked at again the next working day", () => {
  const got = holdDecision(outbox(), facts({ running_count: 1 }), MONDAY);
  assert.equal(got.action, "wait");
  assert.equal(got.until.toISOString(), "2027-01-12T09:00:00.000Z");
  // On a Friday the next look is Monday.
  assert.equal(holdDecision(outbox(), facts({ running_count: 2 }), new Date("2027-01-15T09:50:00Z")).until.toISOString().slice(0, 10), "2027-01-18");
});

test("a conversation with a creator: waits until it has been quiet for 14 days", () => {
  const got = holdDecision(outbox(), facts({ last_reply_at: "2027-01-08T12:00:00Z" }), MONDAY);
  assert.equal(got.action, "wait");
  assert.equal(got.until.toISOString(), "2027-01-22T12:00:00.000Z");
  assert.match(got.reason, /conversation with a creator/);
  assert.deepEqual(holdDecision(outbox(), facts({ last_reply_at: daysAgo(14) }), MONDAY), { action: "send" });
});

test("an address that stopped working or opted out in the app: stops with a plain reason", () => {
  const stops = [
    [facts({ contact_bounced: ["anna@glowlab.co.uk"] }), /bounced/],
    [facts({ contact_bad_at: "2027-01-10T00:00:00Z" }), /not working/],
    [facts({ opted_out: true }), /opted out/],
    [facts({ live: false }), /removed/],
    [facts({ found: false }), /removed/],
    [facts({ last_declined_at: "2027-01-11T09:30:00Z" }), /declined/],
  ];
  for (const [f, words] of stops) {
    const got = holdDecision(outbox(), f, MONDAY);
    assert.equal(got.action, "stop");
    // Not "bounced": that would count against brand@'s own health.
    assert.equal(got.status, "skipped");
    assert.match(got.stop_reason, words);
    assert.match(got.reason, /^[A-Z].*\.$/);
  }
  // A decline from before the brand was enrolled is the finder's business, not this one's.
  assert.deepEqual(holdDecision(outbox(), facts({ last_declined_at: "2026-11-01T08:00:00Z" }), MONDAY), { action: "send" });
});

test("the holds are read in one query for everything due, and written to the rows", async () => {
  const ids = ["a", "b", "c", "d", "e"].map((x, i) => `${String(i + 1).repeat(8)}-0000-4000-8000-00000000000${i}`);
  const box = (i, extra = {}) => outbox({ id: `o${i}`, to_email: `p${i}@shop${i}.com`, next_at: daysAgo(0.1), ...extra, variables: { ...outbox().variables, pitchBrandId: ids[i], brandAcquisition: `l${i}` } });
  const w = world({
    prospector_outbox: [box(0), box(1), box(2), box(3), box(4, { next_at: daysAgo(-2) }),
      { id: "other", sequence: "brand_names", audience: "brand", status: "active", to_email: "x@y.com", next_at: daysAgo(1), variables: {} }],
    [LEDGER]: [0, 1, 2, 3, 4].map((i) => ({ id: `l${i}`, pitch_brand_id: ids[i], domain: `shop${i}.com`, status: "enrolled", outbox_id: `o${i}` })),
  }, { holds: [
    facts({ id: ids[0], email: "p0@shop0.com" }),
    facts({ id: ids[1], email: "p1@shop1.com", user_id: "u-1", user_created: "2027-01-10T10:00:00Z" }),
    facts({ id: ids[2], email: "p2@shop2.com", running_count: 1 }),
    facts({ id: ids[3], email: "p3@shop3.com", opted_out: true }),
  ] });
  const got = await checkHolds({ now: MONDAY, deps: w.deps });
  assert.equal(w.queries.length, 1);
  assert.equal(w.queries[0].text, HOLDS_SQL);
  assert.deepEqual(w.queries[0].params, [ids.slice(0, 4), ["p0@shop0.com", "p1@shop1.com", "p2@shop2.com", "p3@shop3.com"]]);
  assert.equal(got.due, 4, "the one not due yet and the other sequence's are not looked at");
  assert.deepEqual([...got.wait].sort(), ["o1", "o2", "o3"]);
  assert.equal(got.registered, 1);
  assert.equal(got.waiting_creator_outreach, 1);
  assert.equal(got.stopped, 1);
  const rows = Object.fromEntries(w.db.tables.prospector_outbox.map((r) => [r.id, r]));
  assert.equal(rows.o0.status, "active");
  assert.equal(rows.o1.status, "done");
  assert.equal(rows.o1.stop_reason, "signed up");
  assert.equal(rows.o1.signed_up_user_id, "u-1");
  assert.equal(rows.o2.status, "active");
  assert.equal(rows.o2.next_at, "2027-01-12T09:00:00.000Z");
  assert.equal(rows.o3.status, "skipped");
  assert.equal(rows.o3.stop_reason, "they opted out in the app");
  assert.equal(rows.other.status, "active");
  const ledger = Object.fromEntries(w.db.tables[LEDGER].map((r) => [r.id, r]));
  assert.deepEqual([ledger.l1.status, ledger.l1.reason], ["done", "They registered on Linkable."]);
  assert.deepEqual([ledger.l3.status, ledger.l3.reason], ["stopped", "They opted out of our emails."]);
  assert.equal(ledger.l2.status, "enrolled");

  // A dry run says the same and writes nothing.
  const dry = world({ prospector_outbox: [box(2)] }, { holds: [facts({ id: ids[2], email: "p2@shop2.com", running_count: 1 })] });
  const said = await checkHolds({ now: MONDAY, deps: dry.deps, dryRun: true });
  assert.deepEqual([...said.wait], ["o2"]);
  assert.deepEqual(dry.db.writes, []);
});

test("when the main app cannot be read, nothing is sent on a guess", async () => {
  const w = world({ prospector_settings: SENDING, prospector_outbox: [outbox({ next_at: daysAgo(1) })] });
  w.deps.query = async () => { throw new Error("connection refused"); };
  let sends = 0;
  await assert.rejects(sendRound({ now: MONDAY, deps: w.deps, send: async () => { sends += 1; return {}; }, claim: async () => true }), /connection refused/);
  assert.equal(sends, 0);
});

// ---- the sending round ----

test("with either switch off, no email of this sequence leaves", async () => {
  const due = [outbox({ next_at: daysAgo(1) })];
  for (const settings of [[], ON, [setting("brand_acquisition_auto_send", true)]]) {
    const w = world({ prospector_settings: settings, prospector_outbox: due }, { holds: [facts()] });
    let sends = 0;
    const got = await sendRound({ now: MONDAY, deps: w.deps, send: async () => { sends += 1; return { sent: 1 }; }, claim: async () => true });
    assert.deepEqual(got, { off: true, due: 0, sent: 0 });
    assert.equal(sends, 0);
    assert.equal(w.queries.length, 0);
    assert.deepEqual(w.db.writes, []);
  }
  // And nothing while all sending is paused.
  const w = world({ prospector_settings: SENDING, prospector_outbox: due });
  assert.equal((await sendRound({ now: MONDAY, deps: w.deps, paused: true, send: async () => { throw new Error("must not send"); } })).paused, true);
});

test("a round sends in this sequence's own lane, after the holds, with the day's number", async () => {
  const w = world({
    prospector_settings: [...SENDING, setting("brand_acquisition_new_per_day", 7)],
    prospector_outbox: [outbox({ next_at: daysAgo(1) })],
  }, { holds: [facts({ running_count: 1 })] });
  const calls = [];
  const got = await sendRound({ now: MONDAY, deps: w.deps, send: async (opts) => { calls.push(opts); return { due: 0, sent: 0 }; }, claim: async (_now, lane) => { calls.push({ claimed: lane.key }); return true; } });
  assert.equal(calls[0].claimed, "direct_send_last_brand_acquisition_round");
  assert.equal(calls[1].lane, "brand_acquisition");
  assert.equal(calls[1].starts, 7);
  assert.deepEqual([...calls[1].wait], ["o1"]);
  assert.equal(got.holds.waiting_creator_outreach, 1);
  assert.equal(got.holds.wait, undefined);
  // A round another timer already took sends nothing.
  const second = await sendRound({ now: MONDAY, deps: w.deps, send: async () => { throw new Error("must not send"); }, claim: async () => false });
  assert.equal(second.already_ran, true);
});

test("its lane: brand@, 60 emails a day at most, apart from every other brand email", () => {
  assert.deepEqual(BRAND_ACQUISITION_LANE, { hours: [9, 11, 13, 15], ceiling: 60, starts: 40, key: "direct_send_last_brand_acquisition_round" });
  assert.equal(LANES.brand_acquisition.sequence, "brand_acquisition");
  assert.equal(LANES.partner.sequence, "creator_partner");
  assert.equal(LANES.acquisition.sequence, "creator_acquisition");
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, step: 0 }));
  const followUps = Array.from({ length: 70 }, (_, i) => ({ id: `f${i}`, step: 2 }));
  const at = new Date("2027-01-11T15:50:00Z"); // the day's last round takes all that is left
  // 10 new brands a day by the setting, 4 already started.
  assert.equal(choosePartnerLane(rows, { sent_today: 0, started_today: 4, allowed_new: 10 }, at, 100, BRAND_ACQUISITION_LANE).chosen.length, 6);
  // Follow-ups first, and never more than 60 in the day.
  const full = choosePartnerLane([...followUps, ...rows], { sent_today: 0, started_today: 0, allowed_new: 10 }, at, 100, BRAND_ACQUISITION_LANE);
  assert.equal(full.chosen.length, 60);
  assert.ok(full.chosen.every((r) => r.step === 2));
});

// ---- replies: founder-led ----

const replied = (extra = {}) => outbox({
  status: "replied", step: 2, subject: ANSWER.subject1,
  thread: [{ step: 1, at: "2027-01-11T09:52:00.000Z", message_id: "<m1@linkable.link>" }, { step: 2, at: "2027-01-14T09:55:00.000Z", message_id: "<m2@linkable.link>" }],
  conversation: [{ from: "them", at: "2027-01-14T13:20:00.000Z", subject: "Re: 3 creators we think could be a great fit for Glow Lab", text: "Hi, this looks interesting. What does it cost?", message_id: "<their@glowlab.co.uk>" }],
  ...extra,
});
const LATER = new Date("2027-01-14T13:21:00Z");

test("a reply to this sequence is never answered automatically, even with reply_auto on", async () => {
  const row = replied();
  // reply_auto on means onReply is handed the reply agent: it is not used.
  assert.deepEqual(replyPlan(row, { hasAnswer: true, hasFounder: true }), { stopped: false, founderLed: true, willAnswer: false, toFounder: true });
  assert.equal(replyPlan(row, { hasAnswer: true, hasFounder: false }).willAnswer, false);
  assert.equal(SEQUENCES.brand_acquisition.founderLed, true);
  // The reply agent itself refuses such a row, however it got there.
  const sent = [];
  const got = await answerPerson(row, {
    ask: async () => { throw new Error("Claude must not be asked to answer"); },
    send: async (p) => { sent.push(p); return { ok: true, id: "x" }; },
  });
  assert.equal(got.action, "hand_over");
  assert.equal(sent.length, 0);
});

test("every other sequence's replies are decided exactly as before", () => {
  for (const [key, sequence] of Object.entries(SEQUENCES)) {
    if (key === "brand_acquisition") continue;
    assert.equal(sequence.founderLed, undefined, key);
    const row = { sequence: key, status: "active" };
    assert.deepEqual(replyPlan(row, { hasAnswer: true, hasFounder: true }), { stopped: false, founderLed: false, willAnswer: true, toFounder: false }, key);
    assert.equal(replyPlan(row, { hasAnswer: false, hasFounder: true }).willAnswer, false);
    assert.equal(replyPlan(row, { hasAnswer: true, optOut: true }).willAnswer, false);
    assert.equal(replyPlan({ ...row, status: "unsubscribed" }, { hasAnswer: true }).willAnswer, false);
  }
});

test("an opt-out reply is not passed on as a lead", () => {
  assert.deepEqual(replyPlan(replied({ status: "active" }), { optOut: true, hasAnswer: true, hasFounder: true }), { stopped: false, founderLed: true, willAnswer: false, toFounder: false });
  assert.equal(replyPlan(replied({ status: "unsubscribed" }), { hasFounder: true }).toFounder, false);
});

test("the founder gets the reply, the history and a suggested answer that was not sent", async () => {
  const row = replied();
  const suggestion = { intent: "question", action: "answer", reply: "Hi Anna,\n\nIt's free to start. Paid plans are on the pricing page.", reason: "A plain question about cost.", cost: 0.02 };
  const w = world({
    prospector_settings: [...SENDING, setting("brand_acquisition_replies_to", "founder@linkable.link")],
    prospector_outbox: [row],
    [LEDGER]: [{ id: "l1", pitch_brand_id: BRAND_ID, domain: "glowlab.co.uk", status: "enrolled", outbox_id: "o1" }],
  }, { ask: async (req) => { w.asked.push(req); return { text: JSON.stringify(suggestion), usage: { input_tokens: 1000, output_tokens: 100 }, stop_reason: "end_turn" }; } });
  const got = await founderReply(row, { deps: w.deps, now: LATER });
  assert.equal(got.noted, true);
  assert.equal(got.intent, "question");
  assert.equal(w.asked.length, 1);
  assert.match(w.asked[0].messages[0].content, /Nothing you write is sent/);

  // One email, to the founder, and nothing to the brand.
  assert.equal(w.sent.length, 1);
  const [note] = w.sent;
  assert.deepEqual(note.to, ["founder@linkable.link"]);
  assert.equal(note.reply_to, "anna@glowlab.co.uk");
  assert.equal(note.from, "Linkable replies <replies@reply.linkable.link>");
  assert.equal(note.subject, "Reply from Glow Lab: Re: 3 creators we think could be a great fit for Glow Lab");
  assert.ok(note.text.startsWith("Anna (anna@glowlab.co.uk) at Glow Lab replied to the Brand Acquisition Sequence."));
  assert.ok(note.text.includes("What kind of reply: Asked a question"));
  assert.ok(note.text.includes("Their reply:\nHi, this looks interesting. What does it cost?"));
  // The history: both emails that were sent, with date and subject, then theirs.
  assert.ok(note.text.includes(`--- We wrote, 11 Jan 2027, subject "Creators for Glow Lab's vitamin C serums":\nHi Anna,\n\nWe came across Glow Lab`));
  assert.ok(note.text.includes(`--- We wrote, 14 Jan 2027, subject "3 creators we think could be a great fit for Glow Lab":`));
  assert.ok(note.text.includes(`--- They wrote, 14 Jan 2027, subject "Re: 3 creators we think could be a great fit for Glow Lab":\nHi, this looks interesting. What does it cost?`));
  assert.doesNotMatch(note.text, /A creator affiliate programme for Glow Lab/, "emails that were never sent are not in the history");
  assert.ok(note.text.indexOf("--- We wrote, 11 Jan") < note.text.indexOf("--- We wrote, 14 Jan"));
  assert.ok(note.text.indexOf("--- We wrote, 14 Jan") < note.text.indexOf("--- They wrote"));
  assert.ok(note.text.includes("Suggested reply (not sent):\nHi Anna,\n\nIt's free to start. Paid plans are on the pricing page."));
  assert.ok(note.text.includes("nothing was sent to them automatically"));
  assert.equal(note.html, undefined);

  // Kept on the row, with what it cost; the ledger says who has it now.
  const [box] = w.db.tables.prospector_outbox;
  assert.equal(box.intent, "question");
  assert.equal(box.suggested_reply, suggestion.reply);
  assert.equal(box.needs_person, true);
  assert.equal(box.answer_pending_since, null);
  assert.ok(box.answer_cost_usd > 0);
  assert.equal(w.db.tables[SPEND][0].ai_usd, box.answer_cost_usd);
  assert.deepEqual([w.db.tables[LEDGER][0].status, w.db.tables[LEDGER][0].reason], ["stopped", "They replied. The founder has their message."]);
  assert.equal(box.conversation.filter((m) => m.from === "us").length, 0, "no answer of ours was added to the exchange");
});

test("suggest only: one call, a draft even for a hand-over, and never the reply agent's own limit", async () => {
  let calls = 0;
  const ask = async () => { calls += 1; return { text: JSON.stringify({ intent: "interested", action: "hand_over", reply: "Hi Anna,\n\nThanks for coming back to us. I'd suggest a short call this week.", reason: "They asked for a call at a set time." }), usage: {}, stop_reason: "end_turn" }; };
  const got = await decide(replied({ auto_answers: 9 }), { ask, now: LATER, suggestOnly: true });
  assert.equal(calls, 1);
  assert.equal(got.action, "hand_over");
  assert.match(got.reply, /^Hi Anna,/);
  assert.equal(got.draftProblem, "");
  // A draft our own checks would refuse is still shown, with what is wrong with it.
  const flagged = await decide(replied(), { now: LATER, suggestOnly: true, ask: async () => ({ text: JSON.stringify({ intent: "question", action: "answer", reply: "Hi Anna,\n\nIt costs $7 a month, guaranteed.", reason: "Price." }), usage: {}, stop_reason: "end_turn" }) });
  assert.match(flagged.draftProblem, /\$7/);
  // A "no" gets no draft.
  const no = await decide(replied(), { now: LATER, suggestOnly: true, ask: async () => ({ text: JSON.stringify({ intent: "not_interested", action: "no_answer", reply: "Understood.", reason: "They said no." }), usage: {}, stop_reason: "end_turn" }) });
  assert.equal(no.reply, "");
});

test("when no suggestion can be written the founder still gets the reply", async () => {
  const row = replied();
  const w = world({ prospector_outbox: [row] }, { ask: async () => { throw new Error("ANTHROPIC_API_KEY not set"); } });
  const got = await founderReply(row, { deps: w.deps, now: LATER });
  assert.equal(got.noted, true);
  assert.deepEqual(w.sent[0].to, ["federico@linkable.link"]);
  assert.ok(w.sent[0].text.includes("Suggested reply (not sent): none was written."));
  assert.ok(w.sent[0].text.includes("Their reply:\nHi, this looks interesting."));
  // Another wording's row is none of this function's business.
  assert.deepEqual(await founderReply({ ...row, sequence: "brand_names" }, { deps: w.deps, now: LATER }), { noted: false });
  assert.equal(w.sent.length, 1);
  assert.equal(founderNote(row, null, { now: LATER }).to[0], "federico@linkable.link");
});

test("an opt-out from this sequence is not written to the main app", async () => {
  let asked = 0;
  const query = async () => { asked += 1; return { rows: [] }; };
  assert.equal(await tellAppOptOut(outbox(), "opt_out_link", { query }), false);
  assert.equal(asked, 0);
  // The creator lanes still are.
  assert.equal(await tellAppOptOut({ sequence: "creator_acquisition", to_email: "a@b.co" }, "opt_out_link", { query }), true);
  assert.equal(asked, 1);
});

// ---- the ledger, the list and the page's buttons ----

test("how a brand's row reads once its emails have ended", () => {
  assert.equal(ledgerEnding({ status: "active" }), null);
  assert.deepEqual(ledgerEnding({ status: "done", stop_reason: null }), ["done", "All six emails were sent."]);
  assert.deepEqual(ledgerEnding({ status: "done", stop_reason: "signed up" }), ["done", "They registered on Linkable."]);
  assert.deepEqual(ledgerEnding({ status: "done", stop_reason: "booked a call" }), ["stopped", "They booked a call."]);
  assert.deepEqual(ledgerEnding({ status: "replied" }), ["stopped", "They replied. The founder has their message."]);
  assert.deepEqual(ledgerEnding({ status: "unsubscribed" }), ["stopped", "They asked us to stop."]);
  assert.deepEqual(ledgerEnding({ status: "bounced" }), ["stopped", "The email bounced."]);
  assert.deepEqual(ledgerEnding({ status: "skipped", stop_reason: "customer-service inbox" }), ["stopped", "Stopped: customer-service inbox."]);
});

test("the ledger follows the emails, and a half-finished enrolment is completed", async () => {
  const w = world({
    prospector_outbox: [outbox({ id: "o1", status: "done" }), outbox({ id: "o2", to_email: "b@b.com", status: "unsubscribed" }), outbox({ id: "o3", to_email: "c@c.com", variables: { brandAcquisition: "l3" } })],
    [LEDGER]: [
      { id: "l1", pitch_brand_id: "p1", domain: "a.com", status: "enrolled", outbox_id: "o1" },
      { id: "l2", pitch_brand_id: "p2", domain: "b.com", status: "enrolled", outbox_id: "o2" },
      { id: "l3", pitch_brand_id: "p3", domain: "c.com", status: "waiting", outbox_id: null, reason: "Being handed to the sender." },
    ],
  });
  assert.deepEqual(await syncLedger({ deps: w.deps, now: MONDAY }), { open: 3, changed: 3 });
  const rows = Object.fromEntries(w.db.tables[LEDGER].map((r) => [r.id, r]));
  assert.equal(rows.l1.status, "done");
  assert.equal(rows.l2.status, "stopped");
  assert.deepEqual([rows.l3.status, rows.l3.outbox_id], ["enrolled", "o3"]);
});

test("a finished row of this sequence is a brand row that ended as done", () => {
  // What the weekly newsletter picks up (refreshAudience in brand-newsletter.js).
  const row = outboxRow(brand(), APPLIED.fields, APPLIED.creators, { now: MONDAY });
  assert.equal(row.audience, "brand");
  assert.equal(row.variables.companyName, "Glow Lab");
  assert.equal(row.variables.firstName, "Anna");
  // The sender ends the sixth email as "done": there is no seventh step.
  assert.equal(SEQUENCES.brand_acquisition.steps[6], undefined);
});

test("the list is paged and filtered by the database, with how far each brand's emails have got", async () => {
  const w = world({
    prospector_outbox: [outbox({ id: "o1", step: 2, next_at: "2027-01-19T09:00:00Z" })],
    [LEDGER]: [
      { id: "l1", pitch_brand_id: "p1", domain: "glowlab.co.uk", brand_name: "Glow Lab", to_email: "anna@glowlab.co.uk", status: "enrolled", outbox_id: "o1", analysis: {}, enrolled_at: MONDAY.toISOString(), updated_at: "2" },
      { id: "l2", pitch_brand_id: "p2", domain: "paws.com", brand_name: "Paws", to_email: "sam@paws.com", status: "waiting", reason: "Not enough matching creators yet.", updated_at: "1" },
      ...Array.from({ length: 60 }, (_, i) => ({ id: `x${i}`, pitch_brand_id: `q${i}`, domain: `x${i}.com`, brand_name: `X ${i}`, status: "skipped", reason: "Skipped by the team." })),
    ],
  });
  const all = await listBrands({ deps: w.deps });
  assert.equal(all.total, 62);
  assert.equal(all.items.length, 50);
  assert.equal(all.page_size, 50);
  assert.equal((await listBrands({ page: 2, deps: w.deps })).items.length, 12);
  const first = all.items.find((r) => r.id === "l1");
  assert.equal(first.emails_sent, 2);
  assert.equal(first.sending, true);
  assert.equal(first.analysis, undefined, "the list does not carry the analysis");
  const waiting = await listBrands({ status: "waiting", deps: w.deps });
  assert.deepEqual(waiting.items.map((r) => [r.brand_name, r.reason, r.emails_sent]), [["Paws", "Not enough matching creators yet.", 0]]);
  assert.equal((await listBrands({ q: "glow", deps: w.deps })).total, 1);
  assert.equal((await listBrands({ status: "nonsense", deps: w.deps })).total, 62);
});

test("the preview of an enrolled brand is its own emails; a brand not analysed says what is missing", async () => {
  const w = world({
    prospector_outbox: [outbox({ id: "o1", step: 1 })],
    [LEDGER]: [
      { id: "l1", pitch_brand_id: BRAND_ID, domain: "glowlab.co.uk", brand_name: "Glow Lab", to_email: "anna@glowlab.co.uk", status: "enrolled", outbox_id: "o1" },
      { id: "l2", pitch_brand_id: "p2", domain: "paws.com", brand_name: "Paws", to_email: "sam@paws.com", status: "waiting", reason: "Not enough matching creators yet." },
    ],
  });
  const got = await previewBrand("l1", { deps: w.deps });
  assert.deepEqual(got.emails.map((e) => e.subject), [0, 1, 2, 3, 4, 5].map((i) => compose(outbox(), i).subject));
  assert.deepEqual(got.emails.map((e) => e.sent), [true, false, false, false, false, false]);
  const none = await previewBrand("l2", { deps: w.deps });
  assert.deepEqual(none.emails, []);
  assert.equal(none.missing, "Not enough matching creators yet.");
  await assert.rejects(previewBrand("nope", { deps: w.deps }), (e) => e.status === 404);
});

test("Skip: a waiting brand never starts; a brand being written to gets no more", async () => {
  const w = world({
    prospector_outbox: [outbox({ id: "o1", step: 1 })],
    [LEDGER]: [
      { id: "l1", pitch_brand_id: BRAND_ID, domain: "glowlab.co.uk", status: "enrolled", outbox_id: "o1" },
      { id: "l2", pitch_brand_id: "p2", domain: "paws.com", status: "waiting", analysis: {} },
      { id: "l3", pitch_brand_id: "p3", domain: "done.com", status: "done" },
    ],
  }, { brands: [brand({ id: "p2", domain: "paws.com", contact_email: "sam@paws.com" })] });
  await skipBrand("l2", { name: "Luca" }, { deps: w.deps, now: MONDAY });
  await skipBrand("l1", { name: "Luca" }, { deps: w.deps, now: MONDAY });
  const rows = Object.fromEntries(w.db.tables[LEDGER].map((r) => [r.id, r]));
  assert.deepEqual([rows.l2.status, rows.l2.reason, rows.l2.decided_by], ["skipped", "Skipped by the team.", "Luca"]);
  assert.equal(rows.l1.status, "skipped");
  assert.deepEqual([w.db.tables.prospector_outbox[0].status, w.db.tables.prospector_outbox[0].stop_reason], ["skipped", "skipped by the team"]);
  assert.deepEqual(w.calledBack, ["o1"], "an email timed and not yet gone is called back");
  await assert.rejects(skipBrand("l3", null, { deps: w.deps }), (e) => e.status === 409);
  // A skipped brand is never enrolled by a later run.
  w.db.tables.prospector_settings.push(...SENDING);
  const run = await runFinder({ now: MONDAY, deps: w.deps });
  assert.equal(run.enrolled, 0);
  assert.equal(run.already_once, 1);
});

test("They booked a call: a person's mark stops the sequence and is counted", async () => {
  const w = world({
    prospector_outbox: [outbox({ id: "o1", step: 3 })],
    [LEDGER]: [
      { id: "l1", pitch_brand_id: BRAND_ID, domain: "glowlab.co.uk", status: "enrolled", outbox_id: "o1" },
      { id: "l2", pitch_brand_id: "p2", domain: "paws.com", status: "waiting" },
    ],
  });
  const got = await bookedCall("l1", { email: "luca@linkable.link" }, { deps: w.deps, now: MONDAY });
  assert.equal(got.status, "stopped");
  const [box] = w.db.tables.prospector_outbox;
  assert.deepEqual([box.status, box.stop_reason], ["done", "booked a call"]);
  assert.deepEqual(w.calledBack, ["o1"]);
  const [row] = w.db.tables[LEDGER];
  assert.deepEqual([row.status, row.reason, row.booked_at, row.decided_by], ["stopped", "They booked a call.", MONDAY.toISOString(), "luca@linkable.link"]);
  // Twice is once; a brand never written to has no sequence to stop.
  await bookedCall("l1", null, { deps: w.deps, now: new Date("2027-02-01T00:00:00Z") });
  assert.equal(w.db.tables[LEDGER][0].booked_at, MONDAY.toISOString());
  await assert.rejects(bookedCall("l2", null, { deps: w.deps }), (e) => e.status === 409 && /not been written to yet/.test(e.message));
  assert.equal(funnelNumbers({ ledger: w.db.tables[LEDGER] }).calls_booked, 1);
});

// ---- the numbers ----

test("with nothing sent every rate is a dash, never NaN", () => {
  const n = funnelNumbers({});
  for (const key of ["delivery_rate", "bounce_rate", "reply_rate", "unsubscribe_rate", "registration_rate"]) assert.equal(n[key], null, key);
  assert.equal(n.paid_conversions, null, "unknown until the app has been read");
  assert.equal(n.steps.length, 6);
  for (const s of n.steps) assert.equal(s.reply_rate, null);
  assert.doesNotMatch(JSON.stringify(n), /NaN/);
  assert.deepEqual(n.steps.map((s) => s.day), [1, 4, 8, 14, 21, 30]);
});

test("the funnel: replies, registrations, launches and paid conversions, and what each email did", () => {
  const sentAt = "2027-01-11T09:52:00Z";
  const boxes = [
    { id: "a", status: "active", step: 2, first_sent_at: sentAt },
    { id: "b", status: "replied", step: 2, first_sent_at: sentAt, reply_at: "2027-01-14T13:00:00Z", replied_step: 2 },
    { id: "c", status: "done", stop_reason: "signed up", step: 3, first_sent_at: sentAt, signed_up_at: "2027-01-20T10:00:00Z", activated_at: "2027-01-22T10:00:00Z" },
    { id: "d", status: "unsubscribed", step: 1, first_sent_at: sentAt },
    // Registered before our first email: not ours to count.
    { id: "e", status: "done", stop_reason: "signed up", step: 1, first_sent_at: sentAt, signed_up_at: "2027-01-10T10:00:00Z" },
    // Handed over, nothing sent yet.
    { id: "f", status: "active", step: 0, first_sent_at: null },
  ];
  const mail = (outbox_id, step, extra = {}) => ({ outbox_id, step, kind: "sequence", delivered_at: "x", ...extra });
  const emails = [
    mail("a", 1), mail("a", 2), mail("b", 1), mail("b", 2), mail("c", 1), mail("c", 2), mail("c", 3, { delivered_at: null, bounced_at: "x" }),
    mail("d", 1), mail("e", 1), mail("b", 0, { kind: "answer" }), mail("a", 3, { cancelled_at: "x" }),
  ];
  const n = funnelNumbers({ boxes, emails, ledger: [{ booked_at: "x" }, {}], paid: new Set(["c"]) });
  assert.equal(n.enrolled, 6);
  assert.equal(n.written_to, 5);
  assert.equal(n.emails_sent, 9);
  assert.equal(n.delivered, 8);
  assert.equal(n.delivery_rate, 88.9);
  assert.equal(n.bounced, 1);
  assert.equal(n.replies, 1);
  assert.equal(n.reply_rate, 20);
  assert.equal(n.unsubscribes, 1);
  assert.equal(n.registrations, 1);
  assert.equal(n.registration_rate, 20);
  assert.equal(n.campaign_launches, 1);
  assert.equal(n.paid_conversions, 1);
  assert.equal(n.calls_booked, 1);
  assert.deepEqual(n.steps.map((s) => s.sent), [5, 3, 1, 0, 0, 0]);
  assert.deepEqual(n.steps[1], { number: 2, day: 4, sent: 3, delivered: 3, bounced: 0, replies: 1, reply_rate: 33.3, unsubscribes: 0, registrations: 0 });
  assert.equal(n.steps[0].unsubscribes, 1);
  assert.equal(n.steps[2].registrations, 1);
  assert.equal(n.steps[3].reply_rate, null);
});

test("the page's top: settings, the list by status, today's spend, and paid conversions from the app", async () => {
  const sentAt = "2027-01-11T09:52:00Z";
  const w = world({
    prospector_settings: SENDING,
    [SPEND]: [{ day: "2027-01-11", ai_usd: 0.42 }],
    prospector_outbox: [
      outbox({ id: "o1", status: "done", stop_reason: "signed up", step: 2, first_sent_at: sentAt, signed_up_at: "2027-01-20T10:00:00Z", signed_up_user_id: "u-1" }),
      { id: "zz", sequence: "brand_names", audience: "brand", status: "done", to_email: "x@y.com", first_sent_at: sentAt, variables: {} },
    ],
    [LEDGER]: [
      { id: "l1", pitch_brand_id: "p1", domain: "a.com", status: "done", enrolled_at: MONDAY.toISOString() },
      { id: "l2", pitch_brand_id: "p2", domain: "b.com", status: "waiting", analysis: {} },
      { id: "l3", pitch_brand_id: "p3", domain: "c.com", status: "waiting" },
    ],
  }, { signups: [{ user_id: "u-1", email: "anna@glowlab.co.uk", paid_since: "2027-01-25T00:00:00Z" }] });
  const got = await overview({ deps: w.deps, now: MONDAY });
  assert.equal(got.settings.brand_acquisition_auto_send, true);
  assert.deepEqual(got.counts, { waiting: 2, enrolled: 0, skipped: 0, done: 1, stopped: 0 });
  assert.equal(got.ready, 1);
  assert.equal(got.ai_usd_today, 0.42);
  assert.equal(got.started_today, 1);
  assert.equal(got.room_today, 9);
  assert.equal(got.numbers.written_to, 1, "only this sequence's rows are counted");
  assert.equal(got.numbers.registrations, 1);
  assert.equal(got.numbers.paid_conversions, 1);
  assert.equal(got.note, "");
  // The app cannot be read: paid conversions are missing, and it says so.
  w.deps.signups = async () => { throw new Error("no connection"); };
  const blind = await overview({ deps: w.deps, now: MONDAY });
  assert.equal(blind.numbers.paid_conversions, null);
  assert.match(blind.note, /could not be read just now/);
});

// ---- the page's small parts ----

test("the page's words: status, progress and which buttons a brand gets", () => {
  assert.equal(statusLabel({ status: "waiting", has_analysis: true }), "Ready");
  assert.equal(statusLabel({ status: "waiting" }), "Waiting");
  assert.equal(statusLabel({ status: "enrolled" }), "Being written to");
  assert.equal(progressLine({ status: "waiting" }), "Not started");
  assert.equal(progressLine({ status: "enrolled", emails_sent: 0 }), "First email in the next round");
  assert.equal(progressLine({ status: "enrolled", emails_sent: 3 }), "3 of 6 sent");
  assert.equal(canSkip({ status: "waiting" }), true);
  assert.equal(canSkip({ status: "enrolled" }), true);
  assert.equal(canSkip({ status: "done" }), false);
  assert.equal(canMarkCall({ status: "enrolled", emails_sent: 2 }), true);
  assert.equal(canMarkCall({ status: "done", emails_sent: 6 }), true);
  assert.equal(canMarkCall({ status: "enrolled", emails_sent: 0 }), false);
  assert.equal(canMarkCall({ status: "stopped", emails_sent: 2, booked_at: "x" }), false);
  assert.equal(canMarkCall({ status: "waiting" }), false);
  assert.equal(emailHeading({ number: 2, day: 4 }), "Email 2 · day 4");
  assert.equal(emailHeading({ number: 1, day: 1, sent: true }), "Email 1 · day 1 · sent");
});

test("the page's numbers: a dash for nothing to divide by, and calls marked as the team's", () => {
  assert.equal(percent(null), "–");
  assert.equal(percent(Number.NaN), "–");
  assert.equal(percent(12.5), "12.5%");
  assert.equal(maybe(null), "–");
  assert.equal(maybe(1234), "1,234");
  const n = funnelNumbers({});
  const cells = HEADLINE.map((c) => headlineCell(n, c));
  assert.deepEqual(cells.map((c) => c.value), ["0", "0", "0", "0", "–", "0"]);
  assert.equal(cells.at(-1).aside, "marked by the team");
  assert.equal(headlineCell({ replies: 3, reply_rate: 12.5 }, HEADLINE[1]).aside, "12.5%");
  assert.equal(stepCell(n.steps[0], STEP_COLUMNS.find((c) => c.key === "reply_rate")), "–");
  assert.equal(stepCell({ sent: 1200 }, STEP_COLUMNS[0]), "1,200");
  assert.doesNotMatch(deliveryLine(n), /NaN|null|undefined/);
  assert.equal(deliveryLine(null), "");
});

test("what a run did, and what a dry run found, read as sentences", () => {
  assert.equal(runSummary({ looked_at: 12, enrolled: 2, waiting: 1, held_for_tomorrow: 3 }),
    "Looked at 12 brands: 2 brands handed to the sender, 1 brand is waiting for something, 3 brands wait for another day.");
  assert.equal(runSummary({ looked_at: 1, ready: 1 }), "Looked at 1 brand: 1 brand is ready and waiting for sending to be turned on.");
  assert.equal(runSummary({ looked_at: 0 }), "Looked at 0 brands. Nobody new can start today.");
  assert.equal(runSummary({ error: "The analysis could not be written (no key)." }), "The analysis could not be written (no key).");
  assert.deepEqual(dryRunLines({ would_enrol: [{ brand: "Glow Lab", email: "anna@glowlab.co.uk" }], not_eligible: { "They are already on Linkable.": 4, "A creator's outreach to them is still running.": 9 }, already_once: 2 }), [
    "1 brand would start now.",
    "Would start: Glow Lab (anna@glowlab.co.uk)",
    "9 not now: A creator's outreach to them is still running.",
    "4 not now: They are already on Linkable.",
    "2 already in the sequence once.",
  ]);
});
