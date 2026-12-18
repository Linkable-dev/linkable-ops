import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SUBS, EDITIONS, SENDS, UPDATES, DEFAULTS, NEWSLETTER_MODEL, NOTHING_NOTE, TEXT_LIMITS, MAX_ARTICLES,
  periodFor, sendDateFor, lifecycleOf, ctasFor, withUtm, emailProblem, optOutApplies, gatherAudience, refreshAudience,
  brandArticles, applyDraft, draftEdition, trimTo, usedContent, contentSince, prepareEdition, renderEdition, buildMessage,
  sendProblem, editionTrouble, sendApproved, onNewsletterEvent, slotOf, unsubscribeNewsletter, subscribe,
  rate, editionNumbers, editionOutcomes, growthByWeek, numbers, audienceCounts, settingProblem,
  editEdition, approveEdition, unapproveEdition, skipEdition, sendTest, listSubscribers, removeSubscriber,
  updateProblem, saveUpdate, deleteUpdate, publicUpdates, slugOf, updateUrl, WHATS_NEW_URL,
} from "../lib/brand-newsletter.js";
import { SIGNUP_SOURCE_KEYS, signupSourceJoin } from "../lib/signupSource.js";
import { rateLimiter, NEWSLETTER_ORIGINS, brandNewsletterPublicRoutes } from "../routes/brand-newsletter.js";
import {
  editionStatusLine, editionActions, formOf, bodyOf, formChanged, formProblem, percent, count, signed, prepareLine,
  dayWords, NUMBER_COLUMNS, sourceLine,
} from "../../src/components/gtm/brandNewsletter.js";
import { SIGNUP_SOURCE_LABELS } from "../../src/lib/signupSources.js";

// "Brand Newsletter: Campaign Brief" (Federico, 15 Dec 2026): one email every
// Thursday to brands, made from the week's blog articles and product
// updates, approved by a person, with two closing buttons per stage.

const THURSDAY = new Date("2026-12-24T10:00:00Z");
const PERIOD = "2026-W52";

// ---- a list held in memory, in place of the database ----

const UNIQUE = {
  [SUBS]: [["email"], ["unsub_token"]],
  [EDITIONS]: [["period"]],
  [SENDS]: [["edition_id", "subscriber_id"]],
  prospector_settings: [["key"]],
};
const BLANK = {
  [SENDS]: { attempts: 1, sent_at: null, failed_at: null, delivered_at: null, bounced_at: null, complained_at: null, opened_at: null, clicked_at: null, opens: 0, clicks: 0, clicked_slots: [], unsubscribed_at: null, resend_id: null },
  [SUBS]: { status: "subscribed", sends: 0, unopened_streak: 0, last_sent_at: null, lifecycle: null },
};

function fakeDb(seed = {}) {
  const tables = { [SUBS]: [], [EDITIONS]: [], [SENDS]: [], [UPDATES]: [], prospector_settings: [], prospector_outbox: [], ai_suppressions: [] };
  let n = 0;
  const copy = (r) => structuredClone(r);
  const hit = (where) => (row) => Object.entries(where).every(([k, v]) => (v === null ? row[k] == null : Array.isArray(v) ? v.includes(row[k]) : row[k] === v));
  const db = {
    tables,
    writes: [],
    async all(table, { where = {}, order } = {}) {
      const rows = tables[table].filter(hit(where)).map(copy);
      return order ? rows.sort((a, b) => String(a[order] ?? "").localeCompare(String(b[order] ?? ""))) : rows;
    },
    async insert(table, row) {
      const clash = (UNIQUE[table] || []).some((cols) => tables[table].some((r) => cols.every((c) => r[c] === row[c])));
      if (clash) return null;
      const full = { id: row.id || `${table}-${++n}`, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(), ...(BLANK[table] || {}), ...row };
      tables[table].push(full);
      db.writes.push(table);
      return copy(full);
    },
    async insertMany(table, rows) {
      let c = 0;
      for (const r of rows) if (await db.insert(table, r)) c += 1;
      return c;
    },
    async update(table, where, patch) {
      const rows = tables[table].filter(hit(where));
      rows.forEach((r) => Object.assign(r, patch));
      if (rows.length) db.writes.push(table);
      return rows.map(copy);
    },
    async remove(table, where) {
      tables[table] = tables[table].filter((r) => !hit(where)(r));
    },
    async page(table, { where = {}, search, from = 0, size = 50 } = {}) {
      const text = String(search?.text || "").toLowerCase();
      const rows = tables[table].filter(hit(where)).filter((r) => !text || search.columns.some((c) => String(r[c] || "").toLowerCase().includes(text)));
      return { items: rows.slice(from, from + size).map(copy), total: rows.length };
    },
  };
  for (const [table, rows] of Object.entries(seed)) for (const row of rows) tables[table].push({ ...(BLANK[table] || {}), ...row });
  return db;
}

const setting = (key, value) => ({ key, value });
const person = (id, email, extra = {}) => ({ id, email, source: "linkable", unsub_token: id.padEnd(32, "0").replace(/[^a-f0-9]/g, "a").slice(0, 32), created_at: `2026-12-0${(id.charCodeAt(1) % 9) + 1}T00:00:00Z`, ...extra });
const edition = (extra = {}) => ({
  id: "e1", period: PERIOD, send_on: "2026-12-24", status: "approved", subject: "Three ways to brief creators", preview: "And a new integration.",
  intro: "This week: briefs, gifting and finding the right people.", created_at: "2026-12-22T08:10:00Z",
  articles: [
    { slug: "creator-briefs", title: "How to brief creators", summary: "What a good brief has in it.", url: "https://www.linkable.link/blog/creator-briefs", image: "https://images.example.org/a.jpg" },
    { slug: "gifted-vs-paid", title: "Gifted vs paid", summary: "Which model suits your brand.", url: "https://www.linkable.link/blog/gifted-vs-paid", image: null },
  ],
  updates: [{ id: "u1", title: "WooCommerce integration", summary: "Connect your store.", url: "https://www.linkable.link/whats-new" }],
  ...extra,
});

/** Everything sendApproved reaches outside for, replaced. */
function world(seed = {}, extra = {}) {
  const db = fakeDb(seed);
  const sent = [];
  const queries = [];
  const suppressed = [];
  const rebuilds = [];
  const deps = {
    db,
    rebuild: extra.rebuild || (async (reason) => { rebuilds.push(reason); return { triggered: true }; }),
    facts: async () => extra.facts || [],
    optOuts: async () => extra.optOuts || [],
    signups: async () => extra.signups || [],
    send: extra.send || (async (payload) => { sent.push(payload); return { ok: true, id: `re_${sent.length}` }; }),
    query: async (text, params) => { queries.push({ text, params }); return { rows: [] }; },
    suppress: async (s) => { suppressed.push(s); },
    wait: async () => {},
    read: async () => extra.posts || [],
    ask: extra.ask || (async () => { throw new Error("Claude should not be asked here"); }),
  };
  return { db, deps, sent, queries, suppressed, rebuilds };
}

const ON = [setting("brand_newsletter", true)];

// ---- the week ----

test("an edition is for the coming Thursday, named by that Thursday's ISO week", () => {
  assert.equal(periodFor(new Date("2026-12-18T12:00:00Z")), "2026-W52"); // a Friday: next week's
  assert.equal(periodFor(new Date("2026-12-22T08:10:00Z")), "2026-W52"); // the Tuesday it is written
  assert.equal(periodFor(THURSDAY), "2026-W52"); // the Thursday itself
  assert.equal(periodFor(new Date("2026-12-25T00:00:00Z")), "2026-W53");
  assert.equal(periodFor(new Date("2027-01-01T00:00:00Z")), "2027-W01"); // a Friday; 7 Jan is 2027's first Thursday
  assert.equal(periodFor(new Date("2026-01-01T00:00:00Z")), "2026-W01"); // 1 Jan 2026 is a Thursday
});

test("the send date is the Thursday of the period, and back again", () => {
  assert.equal(sendDateFor("2026-W52"), "2026-12-24");
  assert.equal(sendDateFor("2026-W53"), "2026-12-31");
  assert.equal(sendDateFor("2027-W01"), "2027-01-07");
  assert.equal(sendDateFor("nonsense"), null);
  for (const day of ["2026-03-03", "2026-07-16", "2027-02-27", "2028-12-31"]) {
    const date = sendDateFor(periodFor(new Date(`${day}T09:00:00Z`)));
    assert.equal(new Date(`${date}T00:00:00Z`).getUTCDay(), 4);
    assert.ok(date >= day && new Date(`${date}T00:00:00Z`) - new Date(`${day}T00:00:00Z`) < 7 * 86400000);
  }
});

// ---- the five stages ----

const paying = { email: "p@brand.com", account_id: "shopify_99_monthly", sub_status: "ACTIVE", launched: true };
const free = { email: "f@brand.com", account_id: "free_plan", launched: true };
const inactive = { email: "i@brand.com", account_id: "", launched: false };
const former = { email: "x@brand.com", account_id: "", had_cancelled: true, launched: true };

test("the brief's five stages", () => {
  assert.equal(lifecycleOf(null), "unregistered");
  assert.equal(lifecycleOf(inactive), "inactive");
  assert.equal(lifecycleOf(free), "free");
  assert.equal(lifecycleOf(paying), "paying");
  assert.equal(lifecycleOf(former), "former");
});

test("paying wins over everything, a former customer over inactive, a trial is free", () => {
  assert.equal(lifecycleOf({ ...paying, had_cancelled: true, launched: false }), "paying");
  assert.equal(lifecycleOf({ ...former, launched: false }), "former");
  const soon = new Date(Date.now() + 5 * 86400000).toISOString();
  assert.equal(lifecycleOf({ account_id: "", trial_expiration_date: soon, launched: true }), "free");
  // In a trial again after cancelling: not a former customer while it runs.
  assert.equal(lifecycleOf({ account_id: "", trial_expiration_date: soon, had_cancelled: true, launched: false }), "inactive");
  // A card plan still inside Stripe's trial is not paying yet.
  assert.equal(lifecycleOf({ account_id: "stripe_growth_monthly", sub_status: "ACTIVE", sub_stripe_status: "trialing", launched: true }), "free");
  // A test charge bills nobody.
  assert.equal(lifecycleOf({ ...paying, sub_test: true }), "free");
});

// ---- the buttons ----

test("the two buttons per stage, in the brief's words", () => {
  const labels = (stage) => { const c = ctasFor(stage); return [c.primary.label, c.secondary.label]; };
  assert.deepEqual(labels("unregistered"), ["Get started for free", "Book a call"]);
  assert.deepEqual(labels("inactive"), ["Launch a campaign", "Book a call"]);
  assert.deepEqual(labels("free"), ["Discover creators", "Explore plans"]);
  assert.deepEqual(labels("paying"), ["Explore Linkable", "View product updates"]);
  assert.deepEqual(labels("former"), ["Return to Linkable", "Book a call"]);
  assert.deepEqual(labels("anything else"), ["Get started for free", "Book a call"]);
});

test("where the buttons go", () => {
  assert.equal(ctasFor("unregistered").primary.url, "https://app.linkable.link/auth/brand/sign-up");
  assert.equal(ctasFor("unregistered").secondary.url, "https://calendly.com/federico-linkable/linkable-demo");
  assert.equal(ctasFor("inactive").primary.url, "https://app.linkable.link/brands/dashboard/campaigns");
  assert.equal(ctasFor("free").primary.url, "https://app.linkable.link/brands/discover");
  assert.equal(ctasFor("free").secondary.url, "https://www.linkable.link/pricing");
  assert.equal(ctasFor("paying").primary.url, "https://app.linkable.link");
  assert.equal(ctasFor("paying").secondary.url, "https://www.linkable.link/whats-new");
  assert.equal(ctasFor("former").primary.url, "https://app.linkable.link");
  const tagged = new URL(ctasFor("former", { period: PERIOD }).secondary.url);
  assert.equal(tagged.hostname, "calendly.com");
  assert.equal(tagged.searchParams.get("utm_content"), "book-call");
});

test("every link carries the newsletter's tags; email links do not", () => {
  const u = new URL(withUtm("https://www.linkable.link/blog/a?x=1", PERIOD, "article-1"));
  assert.equal(u.searchParams.get("x"), "1");
  assert.equal(u.searchParams.get("utm_source"), "newsletter");
  assert.equal(u.searchParams.get("utm_medium"), "email");
  assert.equal(u.searchParams.get("utm_campaign"), "brand-2026-W52");
  assert.equal(u.searchParams.get("utm_content"), "article-1");
  assert.equal(withUtm("mailto:unsubscribe@linkable.link", PERIOD, "x"), "mailto:unsubscribe@linkable.link");
  assert.equal(withUtm("not a link", PERIOD, "x"), "not a link");
  assert.equal(slotOf(u.toString()), "article-1");
  assert.equal(slotOf("nonsense"), null);
});

// ---- choosing and writing ----

const posts = [
  { slug: "creator-briefs", title: "How to brief creators", description: "What a good brief has in it and what to leave out.", excerpt: "", category: "Guides", status: "published", source: "ai", published_at: "2026-12-21", hero_image: { src: "https://images.example.org/a.jpg" } },
  { slug: "gifted-vs-paid", title: "Gifted vs paid", description: "Which model suits your brand.", excerpt: "", category: "Strategy", status: "published", source: "manual", published_at: "2026-12-19", hero_image: null },
  { slug: "find-creators", title: "Finding the right creators", description: "Beyond follower counts.", excerpt: "", category: "Guides", status: "published", source: "ai", published_at: "2026-12-20", hero_image: { src: "http://insecure.example.org/b.jpg" } },
  { slug: "affiliate", title: "Affiliate programmes", description: "Turn relationships into partnerships.", excerpt: "", category: "Guides", status: "published", source: "ai", published_at: "2026-12-18", hero_image: null },
  { slug: "pitching", title: "How to pitch brands", description: "For creators.", excerpt: "", category: "For creators", status: "published", source: "ai", published_at: "2026-12-21", hero_image: null },
  { slug: "old-framer", title: "From the old site", description: "", excerpt: "", category: "Guides", status: "published", source: "framer", published_at: "2026-12-20", hero_image: null },
  { slug: "unfinished", title: "Not out yet", description: "", excerpt: "", category: "Guides", status: "draft", source: "ai", published_at: "2026-12-20", hero_image: null },
];
const updates = [{ id: "u1", title: "WooCommerce integration", summary: "Connect your store and automate affiliate tracking. Manage commissions in Linkable. A third sentence nobody needs.", url: "https://www.linkable.link/whats-new", status: "published", published_on: "2026-12-21" }];

test("brand articles only: published, ours, not for creators, not used before, newest first", () => {
  assert.deepEqual(brandArticles(posts).map((p) => p.slug), ["creator-briefs", "find-creators", "gifted-vs-paid", "affiliate"]);
  assert.deepEqual(brandArticles(posts, new Set(["creator-briefs"])).map((p) => p.slug), ["find-creators", "gifted-vs-paid", "affiliate"]);
});

test("what Claude answers is held to the rules in code", () => {
  const articles = brandArticles(posts);
  const long = "A summary that goes on and on about the article, far past the hundred and forty characters a single line under a headline has room for in an inbox, without ever stopping";
  const got = applyDraft({
    articles, updates,
    answer: {
      subject: "A subject line that is much longer than the sixty characters an inbox shows before it cuts",
      preview: "Short and fine.", intro: "One. Two. Three sentences is one too many.",
      articles: [
        { slug: "made-up-article", summary: "Never published." },
        { slug: "gifted-vs-paid", summary: long },
        { slug: "creator-briefs", summary: "Great news! 🎉 Briefs made simple!" },
        { slug: "creator-briefs", summary: "The same one twice." },
        { slug: "find-creators", summary: "Plans start at £49 a month." },
        { slug: "affiliate", summary: "A fourth is one too many." },
      ],
      updates: [{ id: "u1", summary: "Connect your store." }, { id: "made-up", summary: "Not real." }],
    },
  });
  assert.deepEqual(got.articles.map((a) => a.slug), ["gifted-vs-paid", "creator-briefs", "find-creators"]);
  assert.ok(got.articles.length <= MAX_ARTICLES);
  assert.ok(got.subject.length <= TEXT_LIMITS.subject && !got.subject.endsWith(" "));
  assert.ok("A subject line that is much longer than the sixty characters an inbox shows before it cuts".startsWith(got.subject));
  assert.ok(got.articles[0].summary.length <= TEXT_LIMITS.summary);
  assert.ok(long.startsWith(got.articles[0].summary), "cut at a word, nothing invented");
  assert.equal(got.articles[1].summary, "Great news. Briefs made simple.");
  // A summary that names a price is replaced by the article's own description.
  assert.equal(got.articles[2].summary, "Beyond follower counts.");
  assert.equal(got.intro, "One. Two.");
  assert.equal(got.articles[1].url, "https://www.linkable.link/blog/creator-briefs");
  assert.equal(got.articles[1].image, "https://images.example.org/a.jpg");
  assert.equal(got.articles[2].image, null, "only https pictures");
  assert.deepEqual(got.updates.map((u) => u.id), ["u1"]);
  assert.equal(got.updates[0].summary, "Connect your store.");
});

test("two articles at least when two were published; all of them when fewer; the newest when Claude is silent", () => {
  const articles = brandArticles(posts);
  const one = applyDraft({ articles, updates: [], answer: { articles: [{ slug: "affiliate", summary: "Fine." }] } });
  assert.deepEqual(one.articles.map((a) => a.slug), ["affiliate", "creator-briefs"]);
  const single = applyDraft({ articles: articles.slice(0, 1), updates: [], answer: { articles: [] } });
  assert.deepEqual(single.articles.map((a) => a.slug), ["creator-briefs"]);
  const silent = applyDraft({ articles, updates, answer: null });
  assert.deepEqual(silent.articles.map((a) => a.slug), ["creator-briefs", "find-creators", "gifted-vs-paid"]);
  assert.equal(silent.articles[0].summary, "What a good brief has in it and what to leave out.");
  assert.equal(silent.subject, "Your weekly creator marketing insights");
  // An update's own text, two sentences of it.
  assert.equal(silent.updates[0].summary, "Connect your store and automate affiliate tracking. Manage commissions in Linkable.");
});

test("cut at a word, emojis and exclamation marks gone", () => {
  assert.equal(trimTo("one two three four", 9), "one two");
  assert.equal(trimTo("short", 60), "short");
  assert.equal(trimTo("Wow!!! Really?! 🚀", 60), "Wow. Really?");
});

test("one call to Claude, on the chosen model, with a schema", async () => {
  const calls = [];
  const ask = async (req) => {
    calls.push(req);
    return { text: JSON.stringify({ subject: "Briefs, gifting and a new integration", preview: "Three reads for this week.", intro: "Three reads on working with creators.", articles: [{ slug: "creator-briefs", summary: "What a good brief has in it." }, { slug: "gifted-vs-paid", summary: "Which model suits your brand." }], updates: [{ id: "u1", summary: "Connect your store." }], note: "The two most practical." }), usage: { input_tokens: 1000, output_tokens: 500 } };
  };
  const got = await draftEdition({ period: PERIOD, articles: brandArticles(posts), updates, ask });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, NEWSLETTER_MODEL);
  assert.equal(calls[0].temperature, null);
  assert.equal(calls[0].outputConfig.format.type, "json_schema");
  assert.equal(got.status, "draft");
  assert.equal(got.articles.length, 2);
  assert.equal(got.note, "The two most practical.");
  assert.equal(Math.round(got.cost * 1000) / 1000, 0.014); // 1,000 in at $4 and 500 out at $20 a million
});

test("nothing published: the week is skipped and Claude is not asked", async () => {
  let asked = 0;
  const got = await draftEdition({ period: PERIOD, articles: [], updates: [], ask: async () => { asked += 1; return {}; } });
  assert.equal(asked, 0);
  assert.equal(got.status, "skipped");
  assert.equal(got.note, NOTHING_NOTE);
  assert.deepEqual(got.articles, []);
});

test("Claude out of reach: a draft from the articles' own words, and it says so", async () => {
  const got = await draftEdition({ period: PERIOD, articles: brandArticles(posts), updates: [], ask: async () => { throw new Error("503"); } });
  assert.equal(got.status, "draft");
  assert.equal(got.articles.length, 3);
  assert.match(got.note, /could not be reached/);
});

test("what an earlier edition carried is not used again; a skipped one went to nobody", () => {
  const used = usedContent([
    { period: "2026-W51", status: "sent", articles: [{ slug: "a" }], updates: [{ id: "u0" }] },
    { period: "2026-W50", status: "skipped", articles: [{ slug: "b" }], updates: [] },
    { period: PERIOD, status: "draft", articles: [{ slug: "c" }], updates: [] },
  ], PERIOD);
  assert.deepEqual([...used.slugs], ["a"]);
  assert.deepEqual([...used.ids], ["u0"]);
});

test("the week's articles start where the last edition stopped", () => {
  assert.equal(contentSince("2026-12-24", []), "2026-12-16");
  assert.equal(contentSince("2026-12-24", [{ send_on: "2026-12-17", created_at: "2026-12-15T08:10:00Z" }]), "2026-12-15");
  // An edition from long ago does not reach back for old articles.
  assert.equal(contentSince("2026-12-24", [{ send_on: "2026-11-05", created_at: "2026-11-03T08:10:00Z" }]), "2026-12-16");
});

// ---- writing the edition ----

test("prepare does nothing while the switch is off, unless a person asks", async () => {
  const w = world({}, { posts });
  assert.deepEqual(await prepareEdition({ now: new Date("2026-12-22T08:10:00Z"), deps: w.deps }), { off: true });
  assert.equal(w.db.tables[EDITIONS].length, 0);
  const got = await prepareEdition({ now: new Date("2026-12-22T08:10:00Z"), deps: { ...w.deps, ask: async () => ({ text: "not json", usage: {} }) }, force: true });
  assert.equal(got.edition.status, "draft");
  assert.equal(got.edition.period, PERIOD);
  assert.equal(got.edition.send_on, "2026-12-24");
  assert.equal(w.sent.length, 0, "preparing never sends");
});

test("prepare writes one edition a week: the second run returns the first", async () => {
  let asked = 0;
  const w = world({ prospector_settings: ON }, { posts, ask: async () => { asked += 1; return { text: "{}", usage: {} }; } });
  const first = await prepareEdition({ now: new Date("2026-12-22T08:10:00Z"), deps: w.deps });
  const second = await prepareEdition({ now: new Date("2026-12-23T08:10:00Z"), deps: w.deps });
  assert.equal(asked, 1);
  assert.equal(second.existing, true);
  assert.equal(second.edition.id, first.edition.id);
  assert.equal(w.db.tables[EDITIONS].length, 1);
});

test("prepare skips a week with nothing published, and closes what Thursday left open", async () => {
  const w = world({
    prospector_settings: ON,
    [EDITIONS]: [edition({ id: "old1", period: "2026-W51", send_on: "2026-12-17", status: "draft" }), edition({ id: "old2", period: "2026-W50", send_on: "2026-12-10", status: "sending" })],
  });
  const got = await prepareEdition({ now: new Date("2026-12-22T08:10:00Z"), deps: w.deps });
  assert.equal(got.edition.status, "skipped");
  assert.equal(got.edition.note, NOTHING_NOTE);
  const byId = Object.fromEntries(w.db.tables[EDITIONS].map((e) => [e.id, e]));
  assert.equal(byId.old1.status, "skipped");
  assert.match(byId.old1.note, /Nobody approved it/);
  assert.equal(byId.old2.status, "sent");
});

test("a person can have a draft written again, never an approved edition", async () => {
  const ask = async () => ({ text: "{}", usage: {} });
  const w = world({ [EDITIONS]: [edition({ status: "skipped", articles: [], updates: [] })] }, { posts, ask });
  const got = await prepareEdition({ now: new Date("2026-12-22T12:00:00Z"), deps: w.deps, force: true, redraft: true, admin: { name: "Luca" } });
  assert.equal(got.edition.status, "draft");
  assert.equal(got.edition.id, "e1");
  await w.db.update(EDITIONS, { id: "e1" }, { status: "approved" });
  await assert.rejects(prepareEdition({ now: new Date("2026-12-22T12:00:00Z"), deps: w.deps, force: true, redraft: true }), (e) => e.status === 409);
});

// ---- the email ----

const links = { unsubUrl: "https://ops.example/api/newsletter/unsubscribe?t=abc", prefsUrl: "https://app.linkable.link/brands/settings/personal" };

test("the template, in the brief's order", () => {
  const mail = renderEdition(edition(), { lifecycle: "free", ...links });
  assert.equal(mail.subject, "Three ways to brief creators");
  const order = ["linkable.", "THE WEEKLY BRAND EDITION", "Your weekly creator marketing insights", "This week: briefs, gifting", "This week on the blog",
    "How to brief creators", "Read article", "What’s new at Linkable", "WooCommerce integration", "Explore what’s new",
    "Build better creator partnerships", "Discover, collaborate with and manage creators, all in one place.", "Discover creators", "Explore plans",
    "LinkedIn", "Instagram", "Website", "Manage preferences", "Unsubscribe"];
  let at = mail.html.indexOf("<body");
  for (const words of order) {
    const next = mail.html.indexOf(words, at);
    assert.ok(next > at, `"${words}" is missing or out of place`);
    at = next;
  }
  assert.ok(mail.html.includes("https://www.linkedin.com/company/joinlinkable/"));
  assert.ok(mail.html.includes("https://www.instagram.com/linkable.link/"));
  assert.ok(mail.html.includes(`href="${links.unsubUrl.replace(/&/g, "&amp;")}"`));
  assert.ok(mail.html.includes(`href="${links.prefsUrl}"`));
  assert.ok(mail.html.includes("And a new integration."), "the preview line is in the hidden first line");
  assert.ok(mail.html.indexOf("And a new integration.") < mail.html.indexOf("THE WEEKLY BRAND EDITION"));
  assert.ok(mail.html.includes("display:none"));
  assert.ok(mail.html.includes('src="https://images.example.org/a.jpg"'));
  assert.ok(mail.html.includes("max-width:600px"));
  // Article and update links are tagged, each with its own place.
  assert.ok(mail.html.includes("utm_campaign=brand-2026-W52&amp;utm_content=article-1"));
  assert.ok(mail.html.includes("utm_content=article-2"));
  assert.ok(mail.html.includes("utm_content=update-1"));
  assert.ok(mail.html.includes("utm_content=footer-website"));
  assert.ok(!mail.html.includes("unsubscribe?t=abc&amp;utm"), "the unsubscribe link is left alone");
});

test("the plain text version says the same", () => {
  const mail = renderEdition(edition(), { lifecycle: "unregistered", ...links });
  for (const words of ["THE WEEKLY BRAND EDITION", "How to brief creators", "Read article: https://www.linkable.link/blog/creator-briefs?utm_source=newsletter", "What’s new at Linkable", "Get started for free: https://app.linkable.link/auth/brand/sign-up?", "Book a call: https://calendly.com/", `Unsubscribe: ${links.unsubUrl}`, "Manage preferences: "]) {
    assert.ok(mail.text.includes(words), `"${words}" is missing from the text`);
  }
  assert.ok(!mail.text.includes("<"));
});

test("What's new is left out when there are no updates", () => {
  const mail = renderEdition(edition({ updates: [] }), { lifecycle: "paying", ...links });
  assert.ok(!mail.html.includes("What’s new at Linkable"));
  assert.ok(!mail.html.includes("Explore what’s new"));
  assert.ok(!mail.text.includes("What’s new at Linkable"));
  assert.ok(mail.html.includes("This week on the blog"));
  // The paying reader's second button is still theirs.
  assert.ok(mail.html.includes("View product updates"));
});

test("each stage gets its own two buttons", () => {
  for (const [stage, first, second] of [["unregistered", "Get started for free", "Book a call"], ["inactive", "Launch a campaign", "Book a call"], ["free", "Discover creators", "Explore plans"], ["paying", "Explore Linkable", "View product updates"], ["former", "Return to Linkable", "Book a call"]]) {
    const mail = renderEdition(edition(), { lifecycle: stage, ...links });
    assert.ok(mail.html.includes(`>${first}</a>`), `${stage}: ${first}`);
    assert.ok(mail.html.includes(`>${second}</a>`), `${stage}: ${second}`);
  }
});

test("whatever is written into an edition is escaped", () => {
  const mail = renderEdition(edition({
    subject: "<script>alert(1)</script>", intro: "Tom & Jerry <b>bold</b>", preview: "\"quoted\" <i>",
    articles: [{ slug: "x", title: "<img src=x onerror=alert(1)>", summary: "a < b", url: "https://www.linkable.link/blog/x\"><script>", image: "https://images.example.org/a.jpg\" onload=\"x" }],
    updates: [],
  }), { lifecycle: "free", ...links });
  assert.ok(!mail.html.includes("<script>"));
  assert.ok(!mail.html.includes("<img src=x"));
  assert.ok(!mail.html.includes("<b>bold</b>"));
  assert.ok(!mail.html.includes('" onload="x'));
  assert.ok(mail.html.includes("Tom &amp; Jerry &lt;b&gt;bold&lt;/b&gt;"));
  assert.ok(mail.html.includes("&lt;img src=x onerror=alert(1)&gt;"));
});

test("the email as it is handed to the mail service", () => {
  const sub = { id: "s1", email: "ana@brand.com", unsub_token: "ab".repeat(16) };
  const reg = buildMessage(edition(), sub, "paying");
  assert.equal(reg.from, "Linkable <brand@linkable.link>");
  assert.deepEqual(reg.to, ["ana@brand.com"]);
  assert.ok(reg.reply_to);
  assert.match(reg.headers["List-Unsubscribe"], new RegExp(`^<https://[^>]+/api/newsletter/unsubscribe\\?t=${"ab".repeat(16)}>, <mailto:unsubscribe@linkable\\.link\\?subject=Unsubscribe>$`));
  assert.equal(reg.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  // A registered brand manages its emails in the app; anybody else on our page.
  assert.ok(reg.html.includes('href="https://app.linkable.link/brands/settings/personal"'));
  const anon = buildMessage(edition(), sub, "unregistered");
  assert.ok(!anon.html.includes("/brands/settings/personal"));
});

test("with the test recipient set, the email goes to the tester and says who it was for", () => {
  process.env.OUTBOUND_TEST_RECIPIENT = "tester@linkable.link";
  try {
    const got = buildMessage(edition(), { id: "s1", email: "ana@brand.com", unsub_token: "ab".repeat(16) }, "free");
    assert.deepEqual(got.to, ["tester@linkable.link"]);
    assert.match(got.subject, /ana@brand\.com/);
  } finally {
    delete process.env.OUTBOUND_TEST_RECIPIENT;
  }
});

// ---- who is on the list ----

test("addresses a person does not read are left out", () => {
  assert.equal(emailProblem("Ana@Brand.com"), "");
  for (const bad of ["", "ana", "ana@brand", "ana @brand.com", "x@external-calls.linkable.invalid", "a@example.com", "noreply@brand.com", "no-reply@brand.com", "postmaster@brand.com", "a@b.test"]) {
    assert.ok(emailProblem(bad), `${bad} should be refused`);
  }
});

test("the app's opt-out rule for product news, as the app reads it", () => {
  assert.equal(optOutApplies({ lists: ["product_news"], source: "settings" }), true);
  assert.equal(optOutApplies({ lists: ["tips", "all"], source: "settings" }), true);
  assert.equal(optOutApplies({ lists: null, source: "unsubscribe_link" }), true);
  assert.equal(optOutApplies({ lists: null, source: "ops" }), true);
  assert.equal(optOutApplies({ lists: null, source: "reply" }), true);
  // An outreach-only opt-out does not stop the app's own emails.
  assert.equal(optOutApplies({ lists: ["outreach"], source: "lemlist" }), false);
  assert.equal(optOutApplies({ lists: null, source: "lemlist" }), false);
  assert.equal(optOutApplies({ lists: ["newsletter"], source: "settings" }), false);
  assert.equal(optOutApplies(null), false);
});

test("one row per address across the sources, whatever the capitals", () => {
  const got = gatherAudience({
    finished: [{ to_email: "Ana@Brand.com", sequence: "brand_a", variables: { companyName: "Brand" } }, { to_email: "cold@shop.co", sequence: "brand_b", variables: { companyName: "Shop", firstName: "Sam" } }],
    brands: [{ user_id: "u-1", email: "ana@brand.com", store_name: "Brand Ltd", first_name: "Ana", location: "UK", niche: "Beauty" }],
  });
  assert.equal(got.length, 2);
  assert.deepEqual(got[0], { email: "ana@brand.com", source: "linkable", source_detail: null, brand_user_id: "u-1", brand_name: "Brand Ltd", first_name: "Ana", country: "UK", category: "Beauty" });
  assert.deepEqual(got[1], { email: "cold@shop.co", source: "acquisition", source_detail: "brand_b", brand_name: "Shop", first_name: "Sam" });
});

test("the refresh adds the eligible, and never puts back somebody who left", async () => {
  const w = world({
    prospector_outbox: [
      { audience: "brand", status: "done", to_email: "Done@Shop.co", sequence: "brand_a", variables: {} },
      { audience: "brand", status: "done", to_email: "left@shop.co", sequence: "brand_a", variables: {} },
      { audience: "brand", status: "done", to_email: "stop@shop.co", sequence: "brand_a", variables: {} },
      { audience: "brand", status: "done", to_email: "optout@shop.co", sequence: "brand_a", variables: {} },
      { audience: "brand", status: "done", to_email: "noreply@shop.co", sequence: "brand_a", variables: {} },
      { audience: "brand", status: "active", to_email: "midway@shop.co", sequence: "brand_a", variables: {} },
      { audience: "creator", status: "done", to_email: "creator@gmail.com", sequence: "creator", variables: {} },
    ],
    ai_suppressions: [{ email: "stop@shop.co", reason: "opt_out" }],
    [SUBS]: [
      person("s1", "left@shop.co", { status: "unsubscribed", source: "acquisition" }),
      person("s2", "p@brand.com", { status: "bounced", lifecycle: "free" }),
    ],
  }, { facts: [paying, { ...inactive, email: "DONE@shop.co", user_id: "u-9", store_name: "Shop" }], optOuts: [{ email: "optout@shop.co", lists: ["product_news"], source: "settings" }] });
  const got = await refreshAudience({ now: THURSDAY, deps: w.deps });
  const rows = Object.fromEntries(w.db.tables[SUBS].map((r) => [r.email, r]));
  assert.deepEqual(Object.keys(rows).sort(), ["done@shop.co", "left@shop.co", "p@brand.com"]);
  assert.equal(got.added, 1);
  assert.equal(got.left_out, 2); // the suppressed one and the opted-out one; noreply@ is not an address at all
  // In both sources: one row, as the registered brand it is.
  assert.equal(rows["done@shop.co"].source, "linkable");
  assert.equal(rows["done@shop.co"].lifecycle, "inactive");
  assert.equal(rows["done@shop.co"].status, "subscribed");
  assert.match(rows["done@shop.co"].unsub_token, /^[a-f0-9]{32}$/);
  // Whoever left stays out; their stage is still kept up to date.
  assert.equal(rows["left@shop.co"].status, "unsubscribed");
  assert.equal(rows["p@brand.com"].status, "bounced");
  assert.equal(rows["p@brand.com"].lifecycle, "paying");
  // A second run changes nothing.
  const again = await refreshAudience({ now: THURSDAY, deps: w.deps });
  assert.equal(again.added, 0);
  assert.equal(again.updated, 0);
  assert.equal(w.db.tables[SUBS].length, 3);
});

test("a brand that finished the Brand Acquisition Sequence without converting joins the newsletter", async () => {
  // The spec: "No conversion: the brand moves to the weekly Brand Newsletter."
  const w = world({
    prospector_outbox: [
      { audience: "brand", status: "done", to_email: "Anna@GlowLab.co.uk", sequence: "brand_acquisition", variables: { companyName: "Glow Lab", firstName: "Anna" } },
      // Still being written to, replied, or opted out: not yet, or never.
      { audience: "brand", status: "active", to_email: "midway@paws.com", sequence: "brand_acquisition", variables: { companyName: "Paws" } },
      { audience: "brand", status: "replied", to_email: "talking@shop.co", sequence: "brand_acquisition", variables: { companyName: "Shop" } },
      { audience: "brand", status: "unsubscribed", to_email: "gone@shop.co", sequence: "brand_acquisition", variables: { companyName: "Gone" } },
    ],
  });
  const got = await refreshAudience({ now: THURSDAY, deps: w.deps });
  assert.equal(got.added, 1);
  const rows = w.db.tables[SUBS];
  assert.deepEqual(rows.map((r) => r.email), ["anna@glowlab.co.uk"]);
  assert.equal(rows[0].source, "acquisition");
  assert.equal(rows[0].source_detail, "brand_acquisition");
  assert.equal(rows[0].brand_name, "Glow Lab");
  assert.equal(rows[0].first_name, "Anna");
  assert.equal(rows[0].status, "subscribed");
});

test("who is left out at the moment of sending, and why", () => {
  const ctx = { suppressed: new Set(["stop@shop.co"]), optedOut: new Set(["optout@shop.co"]), inSequence: new Set(["midway@shop.co"]) };
  const p = (email, extra = {}) => ({ email, status: "subscribed", ...extra });
  assert.equal(sendProblem(p("ana@brand.com"), ctx, THURSDAY), "");
  assert.match(sendProblem(p("Stop@shop.co"), ctx, THURSDAY), /do-not-write/);
  assert.match(sendProblem(p("optout@shop.co"), ctx, THURSDAY), /turned these emails off/);
  assert.match(sendProblem(p("midway@shop.co"), ctx, THURSDAY), /outreach sequence/);
  assert.match(sendProblem(p("ana@brand.com", { status: "unsubscribed" }), ctx, THURSDAY), /not subscribed/);
  assert.match(sendProblem(p("ana@brand.com", { last_sent_at: "2026-12-21T10:00:00Z" }), ctx, THURSDAY), /this week/);
  assert.equal(sendProblem(p("ana@brand.com", { last_sent_at: "2026-12-17T09:05:00Z" }), ctx, THURSDAY), "");
});

// ---- Thursday ----

const three = () => [person("s1", "a@brand.com"), person("s2", "b@brand.com"), person("s3", "c@brand.com")];

test("nothing is sent while the switch is off", async () => {
  const w = world({ [EDITIONS]: [edition()], [SUBS]: three() });
  assert.deepEqual(await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 }), { off: true });
  assert.equal(w.sent.length, 0);
  assert.equal(DEFAULTS.brand_newsletter, false, "off until somebody turns it on");
});

test("nothing is sent on a day that is not the edition's Thursday", async () => {
  const w = world({ prospector_settings: ON, [EDITIONS]: [edition()], [SUBS]: three() });
  const got = await sendApproved({ now: new Date("2026-12-23T10:00:00Z"), deps: w.deps, gapMs: 0 });
  assert.equal(got.not_today, true);
  // The Friday after belongs to next week's edition, which does not exist.
  const friday = await sendApproved({ now: new Date("2026-12-25T10:00:00Z"), deps: w.deps, gapMs: 0 });
  assert.ok(friday.nothing);
  assert.equal(w.sent.length, 0);
});

test("nothing is sent until a person approved the edition", async () => {
  for (const status of ["draft", "skipped", "sent"]) {
    const w = world({ prospector_settings: ON, [EDITIONS]: [edition({ status })], [SUBS]: three() });
    assert.deepEqual(await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 }), { waiting: status });
    assert.equal(w.sent.length, 0);
  }
});

test("nothing is sent while all our sending is paused for the mailboxes' health", async () => {
  const w = world({ prospector_settings: [...ON, setting("direct_send_paused", true)], [EDITIONS]: [edition()], [SUBS]: three() });
  assert.deepEqual(await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 }), { paused: true });
  assert.equal(w.sent.length, 0);
});

test("the approved edition goes to everybody once, in batches, then is marked sent", async () => {
  const w = world({ prospector_settings: ON, [EDITIONS]: [edition()], [SUBS]: three() }, { facts: [{ ...paying, email: "a@brand.com" }] });
  const first = await sendApproved({ now: THURSDAY, deps: w.deps, limit: 2, gapMs: 0 });
  assert.equal(first.sent, 2);
  assert.equal(first.waiting, 1);
  assert.equal(w.db.tables[EDITIONS][0].status, "sending");
  assert.ok(w.db.tables[EDITIONS][0].sending_started_at);
  const second = await sendApproved({ now: new Date("2026-12-24T10:05:00Z"), deps: w.deps, limit: 2, gapMs: 0 });
  assert.equal(second.sent, 1);
  assert.equal(second.finished, true);
  assert.equal(w.db.tables[EDITIONS][0].status, "sent");
  assert.deepEqual(w.sent.map((m) => m.to[0]).sort(), ["a@brand.com", "b@brand.com", "c@brand.com"]);
  // The stage is read at this moment: the paying brand gets the paying buttons.
  assert.ok(w.sent.find((m) => m.to[0] === "a@brand.com").html.includes(">Explore Linkable</a>"));
  assert.ok(w.sent.find((m) => m.to[0] === "b@brand.com").html.includes(">Get started for free</a>"));
  const rows = w.db.tables[SENDS];
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.sent_at && r.resend_id));
  assert.equal(w.db.tables[SUBS].find((s) => s.email === "a@brand.com").lifecycle, "paying");
  assert.ok(w.db.tables[SUBS].every((s) => s.sends === 1 && s.last_sent_at));
  // A third run finds it done and sends nothing.
  assert.deepEqual(await sendApproved({ now: new Date("2026-12-24T10:10:00Z"), deps: w.deps, gapMs: 0 }), { waiting: "sent" });
  assert.equal(w.sent.length, 3);
});

test("two runs at the same time never write to the same person twice", async () => {
  const people = Array.from({ length: 12 }, (_, i) => person(`s${i}`, `p${i}@brand.com`));
  const sent = [];
  const send = async (payload) => { await new Promise((r) => setImmediate(r)); sent.push(payload.to[0]); return { ok: true, id: `re_${sent.length}` }; };
  const w = world({ prospector_settings: ON, [EDITIONS]: [edition()], [SUBS]: people }, { send });
  const [a, b] = await Promise.all([
    sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 }),
    sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 }),
  ]);
  assert.equal(sent.length, 12);
  assert.equal(new Set(sent).size, 12);
  assert.equal(a.sent + b.sent, 12);
  assert.equal(a.taken + b.taken, 12);
  assert.equal(w.db.tables[SENDS].length, 12);
});

test("an email the mail service refused is tried again, three times at most", async () => {
  let fail = true;
  const sent = [];
  const send = async (payload) => {
    if (payload.to[0] === "b@brand.com" && fail) return { ok: false, error: "the mail service answered 500" };
    sent.push(payload.to[0]);
    return { ok: true, id: `re_${sent.length}` };
  };
  const w = world({ prospector_settings: ON, [EDITIONS]: [edition()], [SUBS]: three() }, { send });
  const first = await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  assert.equal(first.sent, 2);
  assert.equal(first.failed, 1);
  assert.equal(first.finished, undefined);
  const row = () => w.db.tables[SENDS].find((r) => r.to_email === "b@brand.com");
  assert.ok(row().failed_at && !row().sent_at);
  assert.equal(row().attempts, 1);
  assert.equal(w.db.tables[SUBS].find((s) => s.email === "b@brand.com").last_sent_at, null);
  assert.equal(w.db.tables[EDITIONS][0].status, "sending");

  // Still refused: twice more, then left alone and the edition is done.
  await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  assert.equal(row().attempts, 3);
  const after = await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  assert.equal(after.sent, 0);
  assert.equal(after.failed, 0);
  assert.equal(after.finished, true);
  assert.deepEqual(sent.sort(), ["a@brand.com", "c@brand.com"]);
});

test("a refused email goes out on the next run when the mail service is back", async () => {
  let down = true;
  const sent = [];
  const send = async (payload) => { if (down) return { ok: false, error: "down" }; sent.push(payload.to[0]); return { ok: true, id: `re_${sent.length}` }; };
  const w = world({ prospector_settings: ON, [EDITIONS]: [edition()], [SUBS]: [person("s1", "a@brand.com")] }, { send });
  await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  down = false;
  const got = await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  assert.equal(got.sent, 1);
  assert.equal(got.finished, true);
  assert.deepEqual(sent, ["a@brand.com"]);
  assert.equal(w.db.tables[SENDS].length, 1);
  assert.equal(w.db.tables[SENDS][0].attempts, 2);
  assert.equal(w.db.tables[SENDS][0].failed_at, null);
});

test("checked again at the moment of sending: suppressed, opted out, mid-sequence, already written to", async () => {
  const w = world({
    prospector_settings: ON, [EDITIONS]: [edition()],
    [SUBS]: [
      person("s1", "ok@brand.com"), person("s2", "stop@shop.co"), person("s3", "optout@shop.co"), person("s4", "midway@shop.co"),
      person("s5", "gone@shop.co", { status: "unsubscribed" }), person("s6", "recent@shop.co", { last_sent_at: "2026-12-22T09:00:00Z" }),
      person("s7", "alloff@shop.co"),
    ],
    ai_suppressions: [{ email: "stop@shop.co", reason: "bounce" }],
    prospector_outbox: [{ audience: "brand", status: "active", to_email: "Midway@Shop.co", sequence: "brand_a" }],
  }, { optOuts: [{ email: "optout@shop.co", lists: ["product_news"], source: "settings" }, { email: "alloff@shop.co", lists: null, source: "unsubscribe_link" }, { email: "ok@brand.com", lists: ["outreach"], source: "lemlist" }] });
  const got = await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  assert.deepEqual(w.sent.map((m) => m.to[0]), ["ok@brand.com"]);
  assert.equal(got.sent, 1);
  // Five left out this week; the one who unsubscribed is not even looked at.
  assert.equal(Object.values(got.left_out).reduce((a, b) => a + b, 0), 5);
  // Nobody left out is marked: next week they are looked at again.
  assert.equal(w.db.tables[SENDS].length, 1);
  assert.equal(w.db.tables[SUBS].find((s) => s.email === "midway@shop.co").status, "subscribed");
});

test("a dry run lists who would get it and changes nothing", async () => {
  const w = world({ [EDITIONS]: [edition({ status: "draft" })], [SUBS]: three() }, { facts: [{ ...former, email: "b@brand.com" }] });
  const got = await sendApproved({ now: new Date("2026-12-22T10:00:00Z"), deps: w.deps, dryRun: true });
  assert.equal(got.dryRun, true);
  assert.equal(got.would_send, 3);
  assert.deepEqual(got.gates, { switch_on: false, sending_paused: false, edition: "draft", send_day: false });
  assert.deepEqual(got.people.find((p) => p.email === "b@brand.com"), { email: "b@brand.com", stage: "former" });
  assert.equal(w.sent.length, 0);
  assert.equal(w.db.writes.length, 0);
});

test("an edition that bounces or is reported stops itself and switches the newsletter off", async () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: `r${i}`, edition_id: "e1", subscriber_id: `x${i}`, to_email: `x${i}@shop.co`, sent_at: "2026-12-24T09:00:00Z", delivered_at: i < 55 ? "2026-12-24T09:01:00Z" : null, bounced_at: i >= 55 ? "2026-12-24T09:01:00Z" : null }));
  assert.match(editionTrouble(rows), /5 of the first 60 emails of this edition bounced/);
  assert.equal(editionTrouble(rows.slice(0, 56)), null); // 1 of 56: under 4 in 100
  assert.equal(editionTrouble(rows.slice(50)), null); // 5 of 10: too few to judge
  assert.match(editionTrouble([{ complained_at: "x" }, { complained_at: "x" }, { complained_at: "x" }]), /3 people marked this edition as spam/);
  assert.equal(editionTrouble([{ complained_at: "x" }, { complained_at: "x" }]), null);

  const w = world({ prospector_settings: ON, [EDITIONS]: [edition({ status: "sending" })], [SUBS]: three(), [SENDS]: rows });
  const got = await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  assert.match(got.stopped, /bounced/);
  assert.equal(w.sent.length, 0);
  assert.equal(w.db.tables.prospector_settings.find((s) => s.key === "brand_newsletter").value, false);
  assert.match(w.db.tables[EDITIONS][0].note, /Stopped itself/);
  // Off now: the next run does nothing.
  assert.deepEqual(await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 }), { off: true });
});

test("no new recipient after the run's time is up", async () => {
  const w = world({ prospector_settings: ON, [EDITIONS]: [edition()], [SUBS]: three() });
  const got = await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0, budgetMs: -1 });
  assert.equal(got.out_of_time, true);
  assert.equal(got.sent, 0);
  assert.equal(w.db.tables[EDITIONS][0].status, "sending");
});

test("sustained disengagement: unopened editions in a row, then no more emails", async () => {
  const w = world({
    prospector_settings: [...ON, setting("brand_newsletter_disengaged_after", 2)],
    [EDITIONS]: [edition({ id: "prev", period: "2026-W51", send_on: "2026-12-17", status: "sent" }), edition()],
    [SUBS]: [person("s1", "reader@brand.com"), person("s2", "quiet@brand.com", { unopened_streak: 1 }), person("s3", "new@brand.com")],
    [SENDS]: [
      { id: "p1", edition_id: "prev", subscriber_id: "s1", to_email: "reader@brand.com", sent_at: "2026-12-17T09:00:00Z", opened_at: "2026-12-17T11:00:00Z" },
      { id: "p2", edition_id: "prev", subscriber_id: "s2", to_email: "quiet@brand.com", sent_at: "2026-12-17T09:00:00Z" },
      { id: "p3", edition_id: "prev", subscriber_id: "s3", to_email: "new@brand.com", sent_at: "2026-12-17T09:00:00Z" },
    ],
  });
  const got = await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  assert.equal(got.finished, true);
  assert.deepEqual(got.disengaged, { judged: 2, stopped: 1 });
  const by = Object.fromEntries(w.db.tables[SUBS].map((s) => [s.email, s]));
  assert.equal(by["reader@brand.com"].unopened_streak, 0);
  assert.equal(by["new@brand.com"].unopened_streak, 1);
  assert.equal(by["new@brand.com"].status, "subscribed");
  assert.equal(by["quiet@brand.com"].status, "disengaged");
  assert.match(by["quiet@brand.com"].status_reason, /Opened none of the last 2 editions/);
});

// ---- what the mail service tells us ----

const sentTo = (extra = {}) => ({ id: "r1", edition_id: "e1", subscriber_id: "s1", to_email: "a@brand.com", resend_id: "re_1", sent_at: "2026-12-24T09:00:00Z", ...extra });

test("an email that is not the newsletter's is left to the other senders", async () => {
  const w = world({ [SENDS]: [sentTo()] });
  assert.equal(await onNewsletterEvent({ resendId: "re_other", type: "email.bounced", deps: w.deps }), null);
  assert.equal(await onNewsletterEvent({ resendId: null, type: "email.bounced", deps: w.deps }), null);
  assert.equal(w.db.writes.length, 0);
  assert.equal(w.suppressed.length, 0);
});

test("a bounce: no more newsletters, and the address goes on the do-not-write list", async () => {
  const w = world({ [SUBS]: [person("s1", "a@brand.com")], [SENDS]: [sentTo()] });
  const got = await onNewsletterEvent({ resendId: "re_1", type: "email.bounced", data: { bounce: { message: "mailbox does not exist" } }, deps: w.deps });
  assert.deepEqual(got, { id: "r1", subscriber_id: "s1" });
  assert.equal(w.db.tables[SUBS][0].status, "bounced");
  assert.ok(w.db.tables[SENDS][0].bounced_at);
  assert.equal(w.db.tables[SENDS][0].bounce_reason, "mailbox does not exist");
  assert.deepEqual(w.suppressed, [{ email: "a@brand.com", reason: "bounce", detail: "mailbox does not exist" }]);
});

test("a spam report: the same, as a complaint", async () => {
  const w = world({ [SUBS]: [person("s1", "a@brand.com")], [SENDS]: [sentTo()] });
  await onNewsletterEvent({ resendId: "re_1", type: "email.complained", deps: w.deps });
  assert.equal(w.db.tables[SUBS][0].status, "complained");
  assert.ok(w.db.tables[SENDS][0].complained_at);
  assert.equal(w.suppressed[0].reason, "complaint");
});

test("an open ends the run of unopened editions; a click records which link", async () => {
  const w = world({ [SUBS]: [person("s1", "a@brand.com", { unopened_streak: 5 })], [SENDS]: [sentTo()] });
  await onNewsletterEvent({ resendId: "re_1", type: "email.delivered", at: new Date("2026-12-24T09:01:00Z"), deps: w.deps });
  await onNewsletterEvent({ resendId: "re_1", type: "email.opened", at: new Date("2026-12-24T11:00:00Z"), deps: w.deps });
  await onNewsletterEvent({ resendId: "re_1", type: "email.opened", at: new Date("2026-12-25T11:00:00Z"), deps: w.deps });
  assert.equal(w.db.tables[SUBS][0].unopened_streak, 0);
  assert.equal(w.db.tables[SENDS][0].opens, 2);
  assert.equal(w.db.tables[SENDS][0].opened_at, "2026-12-24T11:00:00.000Z", "the first open is kept");
  assert.equal(w.db.tables[SENDS][0].delivered_at, "2026-12-24T09:01:00.000Z");
  const link = withUtm("https://calendly.com/federico-linkable/linkable-demo", PERIOD, "book-call");
  await onNewsletterEvent({ resendId: "re_1", type: "email.clicked", data: { click: { link } }, deps: w.deps });
  await onNewsletterEvent({ resendId: "re_1", type: "email.clicked", data: { click: { link } }, deps: w.deps });
  await onNewsletterEvent({ resendId: "re_1", type: "email.clicked", data: { click: { link: withUtm("https://www.linkable.link/blog/a", PERIOD, "article-1") } }, deps: w.deps });
  assert.deepEqual(w.db.tables[SENDS][0].clicked_slots, ["book-call", "article-1"]);
  assert.equal(w.db.tables[SENDS][0].clicks, 3);
  assert.ok(w.db.tables[SUBS][0].last_clicked_at);
  assert.equal(await onNewsletterEvent({ resendId: "re_1", type: "email.sent", deps: w.deps }), null);
});

// ---- leaving and joining ----

const TOKEN = "c".repeat(32);

test("unsubscribing stops the newsletter and the app's product news, and nothing else", async () => {
  const w = world({ [SUBS]: [person("s1", "a@brand.com", { unsub_token: TOKEN })], [SENDS]: [sentTo()] });
  const got = await unsubscribeNewsletter(TOKEN, { now: THURSDAY, deps: w.deps });
  assert.deepEqual(got, { found: true });
  const row = w.db.tables[SUBS][0];
  assert.equal(row.status, "unsubscribed");
  assert.equal(row.unsubscribed_at, THURSDAY.toISOString());
  assert.equal(w.db.tables[SENDS][0].unsubscribed_at, THURSDAY.toISOString(), "counted on the edition they last got");
  // The app is told, in its own words: product_news added to the address's lists.
  assert.equal(w.queries.length, 1);
  assert.match(w.queries[0].text, /INSERT INTO email_opt_outs/);
  assert.match(w.queries[0].text, /'unsubscribe_link'/);
  assert.match(w.queries[0].text, /ARRAY\['product_news'\]/);
  assert.match(w.queries[0].text, /array_append\(array_remove\(email_opt_outs\.lists, 'product_news'\), 'product_news'\)/);
  assert.equal(w.queries[0].params[0], "a@brand.com");
  // Not on the do-not-write list: a conversation they started carries on.
  assert.equal(w.db.tables.ai_suppressions.length, 0);
  assert.equal(w.suppressed.length, 0);
  assert.ok(!w.db.writes.includes("ai_suppressions"));
});

test("unsubscribing twice changes nothing, and an unknown link answers the same", async () => {
  const w = world({ [SUBS]: [person("s1", "a@brand.com", { unsub_token: TOKEN })] });
  await unsubscribeNewsletter(TOKEN, { now: THURSDAY, deps: w.deps });
  const again = await unsubscribeNewsletter(TOKEN, { now: new Date("2026-12-30T10:00:00Z"), deps: w.deps });
  assert.deepEqual(again, { found: true });
  assert.equal(w.db.tables[SUBS][0].unsubscribed_at, THURSDAY.toISOString());
  assert.deepEqual(await unsubscribeNewsletter("d".repeat(32), { deps: w.deps }), { found: false });
  assert.deepEqual(await unsubscribeNewsletter("'; drop table", { deps: w.deps }), { found: false });
  assert.deepEqual(await unsubscribeNewsletter(undefined, { deps: w.deps }), { found: false });
  // A failing app database never fails the person's unsubscribe.
  const broken = world({ [SUBS]: [person("s1", "a@brand.com", { unsub_token: TOKEN })] });
  broken.deps.query = async () => { throw new Error("connection refused"); };
  assert.deepEqual(await unsubscribeNewsletter(TOKEN, { deps: broken.deps }), { found: true });
  assert.equal(broken.db.tables[SUBS][0].status, "unsubscribed");
});

test("the website's form: a bad address is refused in a sentence", async () => {
  const w = world();
  for (const email of ["", "not-an-address", "a@b", "noreply@brand.com", "x@example.com"]) {
    await assert.rejects(subscribe({ email, deps: w.deps }), (e) => e.status === 400 && /address/.test(e.message) && !/[{}_]/.test(e.message));
  }
  assert.equal(w.db.tables[SUBS].length, 0);
});

test("the website's form: the hidden field catches robots", async () => {
  const w = world();
  const got = await subscribe({ email: "bot@brand.com", company: "Acme Ltd", deps: w.deps });
  assert.equal(got.ok, true);
  assert.equal(w.db.tables[SUBS].length, 0);
});

test("the website's form adds the address once, as organic, with the page it came from", async () => {
  const w = world();
  const got = await subscribe({ email: "  Ana@Brand.com ", page: "/blog/creator-briefs", deps: w.deps, now: THURSDAY });
  assert.equal(got.ok, true);
  assert.match(got.message, /on the list/);
  await subscribe({ email: "ana@brand.com", page: "/pricing", deps: w.deps });
  assert.equal(w.db.tables[SUBS].length, 1);
  const row = w.db.tables[SUBS][0];
  assert.equal(row.email, "ana@brand.com");
  assert.equal(row.source, "organic");
  assert.equal(row.source_detail, "/blog/creator-briefs");
  assert.match(row.unsub_token, /^[a-f0-9]{32}$/);
});

test("somebody who unsubscribed may sign up again; a bounce or a removal by the team stays out", async () => {
  const w = world({ [SUBS]: [
    person("s1", "back@brand.com", { status: "unsubscribed", status_reason: "Used the unsubscribe link.", unsubscribed_at: "2026-12-01T00:00:00Z" }),
    person("s2", "dead@brand.com", { status: "bounced" }),
    person("s3", "spam@brand.com", { status: "complained" }),
    person("s4", "removed@brand.com", { status: "unsubscribed", status_reason: "removed by the team" }),
  ] });
  const answers = [];
  for (const email of ["back@brand.com", "dead@brand.com", "spam@brand.com", "removed@brand.com"]) answers.push((await subscribe({ email, deps: w.deps })).message);
  assert.equal(new Set(answers).size, 1, "the same answer whoever asks");
  const by = Object.fromEntries(w.db.tables[SUBS].map((s) => [s.email, s.status]));
  assert.deepEqual(by, { "back@brand.com": "subscribed", "dead@brand.com": "bounced", "spam@brand.com": "complained", "removed@brand.com": "unsubscribed" });
  // Only what the newsletter's own link wrote in the app is taken back.
  assert.equal(w.queries.length, 1);
  assert.match(w.queries[0].text, /DELETE FROM email_opt_outs/);
  assert.match(w.queries[0].text, /lists = ARRAY\['product_news'\]/);
  assert.deepEqual(w.queries[0].params, ["back@brand.com", "brand newsletter (linkable-ops)"]);
});

test("the form is slowed down per address on the internet, and only our website may post it", () => {
  const allow = rateLimiter({ max: 3, windowMs: 1000 });
  assert.deepEqual([1, 2, 3, 4, 5].map(() => allow("1.2.3.4", 0)), [true, true, true, false, false]);
  assert.equal(allow("5.6.7.8", 0), true);
  assert.equal(allow("1.2.3.4", 2000), true, "a new window");
  assert.deepEqual(NEWSLETTER_ORIGINS, ["https://www.linkable.link", "https://linkable.link"]);
});

// ---- numbers ----

test("a rate with nothing to divide by is empty, never NaN", () => {
  assert.equal(rate(0, 0), null);
  assert.equal(rate(5, 0), null);
  assert.equal(rate(1, 3), 33.3);
  assert.equal(rate(50, 50), 100);
  const none = editionNumbers([]);
  assert.equal(none.sent, 0);
  for (const key of ["delivery_rate", "open_rate", "click_rate", "unsubscribe_rate"]) assert.equal(none[key], null);
  assert.ok(Object.values(none).every((v) => !Number.isNaN(v)));
});

const numberRows = [
  { edition_id: "e1", to_email: "a@brand.com", sent_at: "x", delivered_at: "x", opened_at: "x", clicked_at: "x", clicked_slots: ["article-1", "book-call"] },
  { edition_id: "e1", to_email: "b@brand.com", sent_at: "x", delivered_at: "x", opened_at: "x", clicked_at: "x", clicked_slots: ["article-2", "article-1"] },
  { edition_id: "e1", to_email: "c@brand.com", sent_at: "x", delivered_at: "x", unsubscribed_at: "x" },
  { edition_id: "e1", to_email: "d@brand.com", sent_at: "x", delivered_at: "x" },
  { edition_id: "e1", to_email: "e@brand.com", sent_at: "x", bounced_at: "x" },
  { edition_id: "e1", to_email: "f@brand.com", sent_at: null, failed_at: "x" },
];

test("one edition's numbers", () => {
  assert.deepEqual(editionNumbers(numberRows), {
    sent: 5, delivered: 4, bounces: 1, complaints: 0, opened: 2, clicked: 2, unsubscribed: 1, blog_clicks: 2, call_clicks: 1,
    delivery_rate: 80, open_rate: 50, click_rate: 50, unsubscribe_rate: 25,
  });
});

test("what readers went on to do: by the edition's tag or by a click, and only after it went out", () => {
  const e = edition({ sending_started_at: "2026-12-24T09:00:00Z" });
  const users = [
    { email: "new@shop.co", created: "2026-12-24T12:00:00Z", utm_source: "newsletter", utm_campaign: "brand-2026-W52", first_campaign_at: "2026-12-26T00:00:00Z", paid_since: null },
    { email: "a@brand.com", created: "2026-10-01T00:00:00Z", utm_source: null, utm_campaign: null, first_campaign_at: "2026-12-25T00:00:00Z", paid_since: "2026-12-27T00:00:00Z" },
    { email: "other@shop.co", created: "2026-12-24T12:00:00Z", utm_source: "newsletter", utm_campaign: "brand-2026-W51", first_campaign_at: null, paid_since: null },
    { email: "creator@x.co", created: "2026-12-24T12:00:00Z", utm_source: "newsletter", utm_campaign: "creator-2026-W52", first_campaign_at: null, paid_since: null },
    { email: "early@brand.com", created: "2026-11-01T00:00:00Z", utm_source: null, utm_campaign: null, first_campaign_at: "2026-11-02T00:00:00Z", paid_since: "2026-11-03T00:00:00Z" },
  ];
  const facts = new Map([["a@brand.com", { ...paying, email: "a@brand.com" }], ["early@brand.com", { ...paying, email: "early@brand.com" }]]);
  assert.deepEqual(editionOutcomes(e, new Set(["a@brand.com", "early@brand.com"]), users, facts), { registrations: 1, campaigns_activated: 2, paid_conversions: 1 });
  assert.deepEqual(editionOutcomes(edition(), new Set(["a@brand.com"]), users, facts), { registrations: 0, campaigns_activated: 0, paid_conversions: 0 });
});

test("net growth per week: people added less people lost", () => {
  const got = growthByWeek([
    { status: "subscribed", created_at: "2026-12-22T10:00:00Z" },
    { status: "subscribed", created_at: "2026-12-21T00:00:00Z" },
    { status: "unsubscribed", created_at: "2026-11-01T00:00:00Z", status_at: "2026-12-23T10:00:00Z" },
    { status: "bounced", created_at: "2026-12-15T00:00:00Z", status_at: "2026-12-17T10:00:00Z" },
  ], THURSDAY, 2);
  assert.deepEqual(got, [
    { week: "2026-W52", from: "2026-12-21", added: 2, lost: 1, net: 1 },
    { week: "2026-W51", from: "2026-12-14", added: 1, lost: 1, net: 0 },
  ]);
});

test("the numbers for the page, with the two nobody records said plainly", async () => {
  const w = world({
    [EDITIONS]: [edition({ status: "sent", sending_started_at: "2026-12-24T09:00:00Z" }), edition({ id: "e0", period: "2026-W51", send_on: "2026-12-17", status: "skipped", articles: [], updates: [] })],
    [SUBS]: [person("s1", "a@brand.com"), person("s2", "b@brand.com", { status: "unsubscribed" }), person("s3", "c@brand.com", { source: "organic" })],
    [SENDS]: numberRows.map((r, i) => ({ id: `n${i}`, subscriber_id: `x${i}`, ...r })),
  }, { signups: [{ email: "a@brand.com", created: "2026-10-01T00:00:00Z", first_campaign_at: "2026-12-25T00:00:00Z", paid_since: null }], facts: [{ ...free, email: "a@brand.com" }] });
  const got = await numbers({ now: new Date("2026-12-26T10:00:00Z"), deps: w.deps });
  assert.equal(got.total_subscribers, 2);
  assert.equal(got.blog_traffic, null);
  assert.equal(got.calls_booked, null);
  assert.match(got.note, /not recorded/);
  assert.deepEqual(got.editions.map((e) => e.period), ["2026-W52", "2026-W51"]);
  assert.equal(got.editions[0].sent, 5);
  assert.equal(got.editions[0].campaigns_activated, 1);
  assert.equal(got.editions[1].sent, 0);
  assert.equal(got.editions[1].delivery_rate, null);
  assert.equal(got.totals.sent, 5);
  assert.equal(got.totals.delivery_rate, 80);
  assert.ok(!JSON.stringify(got).includes("NaN"));
  // The app's database out of reach: the rest still shows, and it says so.
  const broken = await numbers({ now: new Date("2026-12-26T10:00:00Z"), deps: { ...w.deps, signups: async () => { throw new Error("timeout"); } } });
  assert.equal(broken.editions[0].registrations, null);
  assert.equal(broken.editions[0].sent, 5);
  assert.match(broken.outcomes_note, /could not be read/);
});

test("the audience, counted", () => {
  const got = audienceCounts([
    { status: "subscribed", source: "linkable", lifecycle: "paying" }, { status: "subscribed", source: "organic", lifecycle: null },
    { status: "unsubscribed", source: "linkable", lifecycle: "free" },
  ]);
  assert.deepEqual(got, { total: 3, by_status: { subscribed: 2, unsubscribed: 1 }, by_source: { linkable: 1, organic: 1 }, by_lifecycle: { paying: 1, unregistered: 1 } });
});

// ---- the team's part ----

test("settings: the switch is on or off, the numbers are whole and within reach", () => {
  assert.equal(settingProblem("brand_newsletter", true), "");
  assert.ok(settingProblem("brand_newsletter", "yes"));
  assert.equal(settingProblem("brand_newsletter_batch", 80), "");
  assert.ok(settingProblem("brand_newsletter_batch", 0));
  assert.ok(settingProblem("brand_newsletter_batch", 5000));
  assert.ok(settingProblem("brand_newsletter_disengaged_after", 1.5));
  assert.ok(settingProblem("something_else", true));
});

test("a person edits a draft: texts, summaries, and what is taken out", async () => {
  const w = world({ [EDITIONS]: [edition({ status: "draft" })] });
  const got = await editEdition("e1", {
    subject: "  A better subject  ", intro: "A better introduction.",
    articles: [{ slug: "gifted-vs-paid", summary: "My own line." }, { slug: "not-in-the-edition", summary: "x" }], updates: [],
  }, { name: "Luca" }, { deps: w.deps });
  assert.equal(got.edition.subject, "A better subject");
  assert.deepEqual(got.edition.articles.map((a) => [a.slug, a.summary]), [["gifted-vs-paid", "My own line."]]);
  assert.deepEqual(got.edition.updates, []);
  assert.equal(got.edition.edited_by, "Luca");
  await assert.rejects(editEdition("e1", { subject: "x".repeat(61) }, null, { deps: w.deps }), (e) => e.status === 400 && /60 characters/.test(e.message));
  await assert.rejects(editEdition("e1", { subject: " " }, null, { deps: w.deps }), (e) => e.status === 400);
  await assert.rejects(editEdition("e1", { articles: [], updates: [] }, null, { deps: w.deps }), (e) => e.status === 400 && /skip it/.test(e.message));
  await assert.rejects(editEdition("missing", {}, null, { deps: w.deps }), (e) => e.status === 404);
});

test("changing an approved edition takes the approval back; one going out cannot be changed", async () => {
  const w = world({ [EDITIONS]: [edition({ status: "approved", approved_by: "Federico" })] });
  const got = await editEdition("e1", { subject: "Changed" }, { name: "Luca" }, { deps: w.deps });
  assert.equal(got.edition.status, "draft");
  assert.equal(got.edition.approved_by, null);
  assert.equal(got.approval_taken_back, true);
  for (const status of ["sending", "sent", "skipped"]) {
    const x = world({ [EDITIONS]: [edition({ status })] });
    await assert.rejects(editEdition("e1", { subject: "Changed" }, null, { deps: x.deps }), (e) => e.status === 409);
  }
});

test("approve, take back, skip", async () => {
  const w = world({ [EDITIONS]: [edition({ status: "draft" })] });
  const now = new Date("2026-12-23T10:00:00Z");
  const ok = await approveEdition("e1", { name: "Federico" }, { deps: w.deps, now });
  assert.equal(ok.edition.status, "approved");
  assert.equal(ok.edition.approved_by, "Federico");
  assert.equal((await unapproveEdition("e1", null, { deps: w.deps, now })).edition.status, "draft");
  const skipped = await skipEdition("e1", { name: "Luca" }, { deps: w.deps, now });
  assert.equal(skipped.edition.status, "skipped");
  assert.match(skipped.edition.note, /Skipped by Luca/);
  await assert.rejects(approveEdition("e1", null, { deps: w.deps, now }), (e) => e.status === 409);

  // Too late, or nothing in it.
  const late = world({ [EDITIONS]: [edition({ status: "draft" })] });
  await assert.rejects(approveEdition("e1", null, { deps: late.deps, now: new Date("2026-12-25T10:00:00Z") }), (e) => e.status === 409 && /passed/.test(e.message));
  const empty = world({ [EDITIONS]: [edition({ status: "draft", articles: [], updates: [] })] });
  await assert.rejects(approveEdition("e1", null, { deps: empty.deps, now }), (e) => e.status === 400);
  // Once it is going out, only the switch stops it.
  const going = world({ [EDITIONS]: [edition({ status: "sending" })] });
  await assert.rejects(unapproveEdition("e1", null, { deps: going.deps }), (e) => e.status === 409 && /switch/.test(e.message));
  await assert.rejects(skipEdition("e1", null, { deps: going.deps }), (e) => e.status === 409);
});

test("a test goes to the signed-in person only, marked as a test, and leaves no record", async () => {
  const w = world({ [EDITIONS]: [edition({ status: "draft" })], [SUBS]: three() });
  const got = await sendTest("e1", { as: "former", admin: { email: "Luca@Linkable.link" }, deps: w.deps });
  assert.deepEqual(got, { sent_to: "luca@linkable.link", as: "former" });
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.sent[0].to, ["luca@linkable.link"]);
  assert.equal(w.sent[0].subject, "[Test] Three ways to brief creators");
  assert.ok(w.sent[0].html.includes(">Return to Linkable</a>"));
  assert.equal(w.db.writes.length, 0);
  await assert.rejects(sendTest("e1", { admin: {}, deps: w.deps }), (e) => e.status === 400);
  const down = world({ [EDITIONS]: [edition()] }, { send: async () => ({ ok: false, error: "403 domain" }) });
  await assert.rejects(sendTest("e1", { admin: { email: "luca@linkable.link" }, deps: down.deps }), (e) => e.status === 502 && !/403/.test(e.message));
});

test("the list is read a page at a time, filtered by the database, without anybody's link", async () => {
  const people = Array.from({ length: 120 }, (_, i) => person(`s${i}`, `p${i}@brand.com`, { status: i % 4 === 0 ? "unsubscribed" : "subscribed", source: i % 2 ? "organic" : "linkable", brand_name: `Brand ${i}` }));
  const w = world({ [SUBS]: people });
  const first = await listSubscribers({ deps: w.deps });
  assert.equal(first.total, 120);
  assert.equal(first.items.length, 50);
  assert.ok(first.items.every((r) => !("unsub_token" in r)));
  const third = await listSubscribers({ page: 3, deps: w.deps });
  assert.equal(third.items.length, 20);
  assert.equal((await listSubscribers({ status: "unsubscribed", deps: w.deps })).total, 30);
  assert.equal((await listSubscribers({ source: "organic", status: "subscribed", deps: w.deps })).total, 60);
  assert.equal((await listSubscribers({ q: "p119@", deps: w.deps })).total, 1);
  assert.equal((await listSubscribers({ status: "'; drop", page: "x", deps: w.deps })).total, 120);
});

test("removed by the team: off the list for good", async () => {
  const w = world({ prospector_settings: ON, [EDITIONS]: [edition()], [SUBS]: three() });
  const got = await removeSubscriber("s2", { name: "Luca" }, { deps: w.deps, now: THURSDAY });
  assert.equal(got.status, "unsubscribed");
  assert.equal(w.db.tables[SUBS][1].status_reason, "removed by the team");
  await sendApproved({ now: THURSDAY, deps: w.deps, gapMs: 0 });
  assert.deepEqual(w.sent.map((m) => m.to[0]).sort(), ["a@brand.com", "c@brand.com"]);
  await assert.rejects(removeSubscriber("nobody", null, { deps: w.deps }), (e) => e.status === 404);
});

test("product updates: only our own pages, and text before publishing", async () => {
  assert.equal(updateProblem({ title: "WooCommerce", summary: "Connect your store.", url: "https://www.linkable.link/whats-new", status: "published" }), "");
  assert.ok(updateProblem({ title: "", summary: "x", url: "https://www.linkable.link/whats-new" }));
  assert.ok(updateProblem({ title: "x", summary: "", url: "https://www.linkable.link/whats-new", status: "published" }));
  assert.ok(updateProblem({ title: "x", summary: "x", url: "https://evil.example/whats-new" }));
  assert.ok(updateProblem({ title: "x", summary: "x", url: "https://www.linkable.link.evil.example/" }));
  assert.ok(updateProblem({ title: "x", summary: "x", url: "javascript:alert(1)" }));
  const w = world();
  const made = await saveUpdate(null, { title: "WooCommerce integration", summary: "Connect your store." }, { name: "Luca" }, { deps: w.deps, now: THURSDAY });
  assert.equal(made.update.status, "draft");
  assert.equal(made.update.url, `https://www.linkable.link/whats-new#${slugOf(made.update)}`);
  assert.equal(made.update.published_on, null);
  const out = await saveUpdate(made.update.id, { status: "published" }, null, { deps: w.deps, now: THURSDAY });
  assert.equal(out.update.status, "published");
  assert.equal(out.update.published_on, "2026-12-24");
  await assert.rejects(saveUpdate("missing", { title: "x" }, null, { deps: w.deps }), (e) => e.status === 404);
});

// ---- the website's What's new page ----

const UUID_A = "3f2a9c1e-5b7d-4e8f-9a10-2b3c4d5e6f70";
const pageUpdate = (id, extra = {}) => ({
  id, title: `Update ${id}`, summary: "What changed.", url: WHATS_NEW_URL, status: "published", published_on: "2026-12-21",
  created_by: "Luca", created_at: "2026-12-20T09:00:00Z", updated_at: "2026-12-21T09:00:00Z", ...extra,
});

test("an update's place on the page comes from its id, never from its title", () => {
  assert.equal(slugOf({ id: UUID_A, title: "WooCommerce integration" }), "u-3f2a9c1e");
  assert.equal(slugOf({ id: UUID_A, title: "Renamed since" }), "u-3f2a9c1e");
  assert.match(slugOf({ id: "product_updates-12" }), /^u-[a-z0-9]{1,8}$/);
});

test("the link: the page's own address points at the entry, another page of ours is kept", () => {
  const u = { id: UUID_A };
  assert.equal(updateUrl(u, WHATS_NEW_URL), "https://www.linkable.link/whats-new#u-3f2a9c1e");
  assert.equal(updateUrl(u, ""), "https://www.linkable.link/whats-new#u-3f2a9c1e");
  assert.equal(updateUrl(u, "  "), "https://www.linkable.link/whats-new#u-3f2a9c1e");
  assert.equal(updateUrl(u, "https://www.linkable.link/blog/woocommerce"), "https://www.linkable.link/blog/woocommerce");
  assert.equal(updateUrl(u, "https://www.linkable.link/whats-new#u-3f2a9c1e"), "https://www.linkable.link/whats-new#u-3f2a9c1e");
});

test("a saved update links to its own entry unless it was given another page", async () => {
  const w = world();
  const plain = await saveUpdate(null, { title: "Squarespace", summary: "Connect a Squarespace site.", url: "" }, null, { deps: w.deps, now: THURSDAY });
  assert.equal(plain.update.url, `${WHATS_NEW_URL}#${slugOf(plain.update)}`);
  assert.equal(w.db.tables[UPDATES][0].url, plain.update.url, "stored, not only answered");
  const own = await saveUpdate(null, { title: "Pitch", summary: "Creators pitch brands.", url: "https://www.linkable.link/pitch" }, null, { deps: w.deps, now: THURSDAY });
  assert.equal(own.update.url, "https://www.linkable.link/pitch");
  // Changing the title leaves the link where it was; clearing an explicit link brings the entry's own back.
  const renamed = await saveUpdate(plain.update.id, { title: "Squarespace integration" }, null, { deps: w.deps, now: THURSDAY });
  assert.equal(renamed.update.url, plain.update.url);
  const cleared = await saveUpdate(own.update.id, { url: WHATS_NEW_URL }, null, { deps: w.deps, now: THURSDAY });
  assert.equal(cleared.update.url, `${WHATS_NEW_URL}#${slugOf(own.update)}`);
  // One saved before entries had their own place gets it at the next save.
  const old = world({ [UPDATES]: [pageUpdate(UUID_A, { status: "draft", published_on: null })] });
  const touched = await saveUpdate(UUID_A, { summary: "Reworded." }, null, { deps: old.deps, now: THURSDAY });
  assert.equal(touched.update.url, "https://www.linkable.link/whats-new#u-3f2a9c1e");
});

test("the public list: published and due only, newest first, and nothing private", async () => {
  const w = world({ [UPDATES]: [
    pageUpdate("a1", { published_on: "2026-11-20" }),
    pageUpdate("a2", { published_on: "2026-12-21", created_at: "2026-12-20T09:00:00Z" }),
    pageUpdate("a3", { published_on: "2026-12-21", created_at: "2026-12-21T08:00:00Z" }),
    pageUpdate("a4", { status: "draft", published_on: null }),
    pageUpdate("a5", { status: "draft", published_on: "2026-12-01" }),
    pageUpdate("a6", { published_on: "2026-12-25" }),
    pageUpdate("a7", { published_on: "2026-12-24", url: "https://www.linkable.link/pitch" }),
    pageUpdate("a8", { published_on: null }),
  ] });
  const { updates } = await publicUpdates({ deps: w.deps, now: THURSDAY });
  assert.deepEqual(updates.map((u) => u.id), ["a7", "a3", "a2", "a1"], "drafts, a future day and no day are left out");
  assert.deepEqual(Object.keys(updates[0]).sort(), ["anchor", "id", "published_on", "summary", "title", "url"]);
  assert.deepEqual(updates[0], { id: "a7", title: "Update a7", summary: "What changed.", url: "https://www.linkable.link/pitch", published_on: "2026-12-24", anchor: "u-a7" });
  // The day after, the one dated for it appears.
  const later = await publicUpdates({ deps: w.deps, now: new Date("2026-12-25T00:05:00Z") });
  assert.equal(later.updates[0].id, "a6");
});

test("the public list is 100 at most", async () => {
  const w = world({ [UPDATES]: Array.from({ length: 130 }, (_, i) => pageUpdate(`n${String(i).padStart(3, "0")}`, { created_at: `2026-12-20T09:00:${String(i % 60).padStart(2, "0")}Z` })) });
  assert.equal((await publicUpdates({ deps: w.deps, now: THURSDAY })).updates.length, 100);
});

/** One request to the public router, with no server and no network. */
function ask(router, { method = "GET", url, headers = {} }) {
  return new Promise((resolve, reject) => {
    const sent = {};
    const res = {
      statusCode: 200,
      setHeader(k, v) { sent[k.toLowerCase()] = v; }, getHeader: (k) => sent[k.toLowerCase()], removeHeader(k) { delete sent[k.toLowerCase()]; },
      set(k, v) { res.setHeader(k, v); return res; },
      status(code) { res.statusCode = code; return res; },
      json(body) { resolve({ status: res.statusCode, headers: sent, body }); return res; },
      end() { resolve({ status: res.statusCode, headers: sent, body: null }); },
    };
    router.handle({ method, url, originalUrl: url, headers, query: {} }, res, (err) => (err ? reject(err) : resolve({ status: 404, headers: sent, body: null })));
  });
}

test("the public address answers the list, readable from any page, kept five minutes", async () => {
  const w = world({ [UPDATES]: [pageUpdate("a1"), pageUpdate("a2", { status: "draft", published_on: null })] });
  const router = brandNewsletterPublicRoutes({ feed: () => publicUpdates({ deps: w.deps, now: THURSDAY }) });
  const got = await ask(router, { url: "/updates", headers: { origin: "https://example.org" } });
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.updates.map((u) => u.id), ["a1"]);
  assert.equal(got.headers["cache-control"], "public, max-age=300");
  assert.equal(got.headers["access-control-allow-origin"], "*");
  assert.ok(!JSON.stringify(got.body).includes("Luca"), "nobody's name");
  assert.ok(!/created_at|updated_at|created_by|status/.test(JSON.stringify(got.body)));
});

test("the public address: a failure is one plain sentence", async () => {
  const router = brandNewsletterPublicRoutes({ feed: async () => { throw new Error("relation product_updates does not exist"); } });
  const got = await ask(router, { url: "/updates" });
  assert.equal(got.status, 500);
  assert.equal(got.body.error, "The product updates can’t be read just now. Try again in a moment.");
  assert.ok(!/relation|product_updates/.test(JSON.stringify(got.body)));
});

test("the website is asked to rebuild when what it shows changes, and only then", async () => {
  const w = world();
  const at = { deps: w.deps, now: THURSDAY };
  const made = await saveUpdate(null, { title: "WooCommerce integration", summary: "Connect your store." }, null, at);
  await saveUpdate(made.update.id, { summary: "Connect your WooCommerce store." }, null, at);
  assert.equal(w.rebuilds.length, 0, "a draft, new or edited, is not on the website");
  await saveUpdate(made.update.id, { status: "published" }, null, at);
  assert.equal(w.rebuilds.length, 1, "published");
  await saveUpdate(made.update.id, { title: "WooCommerce is here" }, null, at);
  assert.equal(w.rebuilds.length, 2, "edited while published");
  await saveUpdate(made.update.id, { status: "draft" }, null, at);
  assert.equal(w.rebuilds.length, 3, "unpublished");
  await saveUpdate(made.update.id, { title: "WooCommerce" }, null, at);
  assert.equal(w.rebuilds.length, 3, "a draft again");
  await deleteUpdate(made.update.id, { deps: w.deps });
  assert.equal(w.rebuilds.length, 3, "a deleted draft");
  const live = await saveUpdate(null, { title: "Squarespace", summary: "Connect a Squarespace site.", status: "published" }, null, at);
  assert.equal(w.rebuilds.length, 4, "published as it was made");
  await deleteUpdate(live.update.id, { deps: w.deps });
  assert.equal(w.rebuilds.length, 5, "deleted while published");
  assert.equal(w.db.tables[UPDATES].length, 0);
  await deleteUpdate("nothing-there", { deps: w.deps });
  assert.equal(w.rebuilds.length, 5);
  await assert.rejects(saveUpdate(live.update.id, { status: "published" }, null, at), (e) => e.status === 404);
  await assert.rejects(saveUpdate(null, { title: "", status: "published" }, null, at), (e) => e.status === 400);
  assert.equal(w.rebuilds.length, 5, "nothing saved, nothing asked");
});

test("a rebuild that fails never fails the save", async () => {
  const w = world({}, { rebuild: async () => { throw new Error("GitHub dispatch failed: 502"); } });
  const out = await saveUpdate(null, { title: "Squarespace", summary: "Connect a Squarespace site.", status: "published" }, null, { deps: w.deps, now: THURSDAY });
  assert.equal(out.update.status, "published");
  assert.deepEqual(await deleteUpdate(out.update.id, { deps: w.deps }), { deleted: out.update.id });
});

test("only published updates of the week reach an edition", async () => {
  const w = world({ prospector_settings: ON, [UPDATES]: [
    { id: "u1", title: "WooCommerce integration", summary: "Connect your store.", url: "https://www.linkable.link/whats-new", status: "published", published_on: "2026-12-21" },
    { id: "u2", title: "Not announced yet", summary: "Soon.", url: "https://www.linkable.link/whats-new", status: "draft", published_on: null },
    { id: "u3", title: "Last month's news", summary: "Old.", url: "https://www.linkable.link/whats-new", status: "published", published_on: "2026-11-20" },
  ] }, { ask: async () => ({ text: "{}", usage: {} }) });
  const got = await prepareEdition({ now: new Date("2026-12-22T08:10:00Z"), deps: w.deps });
  assert.equal(got.edition.status, "draft");
  assert.deepEqual(got.edition.articles, []);
  assert.deepEqual(got.edition.updates.map((u) => u.id), ["u1"]);
});

// ---- where a sign-up came from ----

test("a sign-up from a newsletter link reads as Newsletter, not Other", () => {
  assert.ok(SIGNUP_SOURCE_KEYS.includes("newsletter"));
  assert.equal(SIGNUP_SOURCE_LABELS.newsletter, "Newsletter");
  for (const key of SIGNUP_SOURCE_KEYS) assert.ok(SIGNUP_SOURCE_LABELS[key], `${key} has a label`);
  const sql = signupSourceJoin({ signupAttributions: true });
  assert.ok(sql.includes("= 'newsletter' THEN 'newsletter'"));
  assert.ok(sql.indexOf("THEN 'newsletter'") < sql.indexOf("<> '' THEN 'other'"), "tested before the catch-all");
});

// ---- the page's own words ----

test("where the edition stands, in a sentence", () => {
  const base = { sendOn: "2026-12-24", today: "2026-12-22", switchOn: true };
  assert.match(editionStatusLine(null, base), /No edition yet for Thursday 24 December/);
  assert.match(editionStatusLine(null, { ...base, switchOn: false }), /switched off/);
  assert.match(editionStatusLine(edition({ status: "draft" }), base), /until somebody approves it/);
  assert.match(editionStatusLine(edition({ status: "approved", approved_by: "Federico" }), base), /Approved by Federico\. It goes out on Thursday 24 December from 09:00 UTC/);
  assert.match(editionStatusLine(edition({ status: "approved" }), { ...base, switchOn: false }), /will not go out while the newsletter is switched off/);
  assert.match(editionStatusLine(edition({ status: "draft" }), { ...base, today: "2026-12-25" }), /did not go out/);
  assert.match(editionStatusLine(edition({ status: "sending" }), base), /Going out now/);
  assert.match(editionStatusLine(edition({ status: "sent" }), base), /Sent on Thursday 24 December/);
  assert.equal(editionStatusLine(edition({ status: "skipped", note: NOTHING_NOTE }), base), NOTHING_NOTE);
  assert.equal(dayWords("2026-12-24"), "Thursday 24 December");
});

test("which buttons an edition offers", () => {
  const today = "2026-12-22";
  assert.deepEqual(editionActions(null, { today }), { save: false, test: false, approve: false, unapprove: false, skip: false, draft: true });
  assert.deepEqual(editionActions(edition({ status: "draft" }), { today }), { save: true, test: true, approve: true, unapprove: false, skip: true, draft: true });
  assert.deepEqual(editionActions(edition({ status: "approved" }), { today }), { save: true, test: true, approve: false, unapprove: true, skip: true, draft: false });
  assert.deepEqual(editionActions(edition({ status: "sending" }), { today }), { save: false, test: true, approve: false, unapprove: false, skip: false, draft: false });
  assert.equal(editionActions(edition({ status: "draft" }), { today: "2026-12-25" }).approve, false);
  assert.equal(editionActions(edition({ status: "skipped", articles: [], updates: [] }), { today }).draft, true);
});

test("the form: what is saved, what changed, and what is wrong with it", () => {
  const e = edition({ status: "draft" });
  const form = formOf(e);
  assert.equal(formChanged(form, e), false);
  assert.equal(formProblem(form, TEXT_LIMITS), "");
  const fewer = { ...form, articles: form.articles.slice(1), subject: "New" };
  assert.equal(formChanged(fewer, e), true);
  assert.deepEqual(bodyOf(fewer), { subject: "New", preview: e.preview, intro: e.intro, articles: [{ slug: "gifted-vs-paid", summary: "Which model suits your brand." }], updates: [{ id: "u1", summary: "Connect your store." }] });
  assert.match(formProblem({ ...form, subject: "x".repeat(70) }, TEXT_LIMITS), /70 characters\. Keep it to 60/);
  assert.match(formProblem({ ...form, subject: " " }, TEXT_LIMITS), /subject/);
  assert.match(formProblem({ ...form, articles: [], updates: [] }, TEXT_LIMITS), /skip it/);
  assert.match(formProblem({ ...form, articles: [{ ...form.articles[0], summary: "y".repeat(141) }] }, TEXT_LIMITS), /How to brief creators/);
});

test("numbers on the page: a dash for what cannot be worked out", () => {
  assert.equal(percent(null), "–");
  assert.equal(percent(33.3), "33.3%");
  assert.equal(percent(0), "0%");
  assert.equal(count(null), "–");
  assert.equal(count(1200), "1,200");
  assert.equal(signed(4), "+4");
  assert.equal(signed(-2), "-2");
  assert.equal(signed(0), "0");
  const keys = NUMBER_COLUMNS.map((c) => c.key);
  for (const key of ["sent", "delivery_rate", "open_rate", "click_rate", "unsubscribe_rate", "registrations", "campaigns_activated", "paid_conversions"]) assert.ok(keys.includes(key));
  assert.match(NUMBER_COLUMNS.find((c) => c.key === "open_rate").label, /directional/);
  assert.equal(sourceLine({ linkable: 40, organic: 2 }), "40 registered brands · 0 finished our outreach emails · 2 signed up on the website");
});

test("what Draft now did, in a sentence", () => {
  assert.match(prepareLine({ edition: edition({ status: "draft" }), audience: { added: 3 } }), /2 articles and 1 product update\. Read it, then approve it\. 3 new people were added/);
  assert.equal(prepareLine({ edition: edition({ status: "skipped", note: NOTHING_NOTE }) }), NOTHING_NOTE);
  assert.match(prepareLine({ edition: edition({ updates: [] }), audience: { error: "The list of brands could not be brought up to date this time." } }), /could not be brought up to date/);
});
