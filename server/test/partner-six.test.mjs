import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFilters, enrichProfile, PLATFORMS } from "../lib/influencers-club.js";
import { GOALS, DEFAULTS, costPer, settingProblem } from "../lib/strategic-partners.js";
import { PARTNER_LANE, PARTNER_SEQUENCE, RUN_HOURS, choosePartnerLane, choose, roundOf, runsLeft, tellAppOptOut } from "../lib/direct-outreach.js";
import { urlProblem, emailsIn, pageKey, peopleIn, publishedEmail, nextWebSearch, WEB_TOPICS, readPage, privateAddress } from "../lib/partner-web.js";
import { hasPartnerLink, linkNames } from "../lib/partner-placements.js";
import { sorted, CATEGORIES, FEEDBACK_SUBJECT } from "../lib/partner-feedback.js";
import { profileLink, audienceWords, costLine, platformLine } from "../../src/components/gtm/strategicPartners.js";

// The six parts of "Pillar 1: Creator Partners" (16 Dec 2026) that came after
// the first build: other platforms and the web, link placements and brand
// outcomes, sorted feedback, cost per partner, opt-outs in the app, and a
// sending pace that fits the plan's fourth and fifth weeks.

// ------------------------------------------------------------ platforms --

test("a search uses each platform's own filter names", () => {
  assert.deepEqual(PLATFORMS, ["instagram", "tiktok", "youtube"]);
  const q = { ai_search: "Creator coach", followers_min: 1000, followers_max: 100000, last_post: "90" };
  const ig = buildFilters({ ...q, platform: "instagram" });
  assert.deepEqual([ig.number_of_followers, ig.last_post, ig.exclude_private_profile], [{ min: 1000, max: 100000 }, "90", true]);
  const tt = buildFilters({ ...q, platform: "tiktok", caption_keywords: ["brand deals"] });
  assert.deepEqual([tt.number_of_followers, tt.last_post, tt.video_description, tt.keywords_in_captions], [{ min: 1000, max: 100000 }, "90", ["brand deals"], undefined]);
  const yt = buildFilters({ ...q, platform: "youtube", bio_keywords: ["ugc"] });
  assert.deepEqual(yt.number_of_subscribers, { min: 1000, max: 100000 });
  assert.equal(yt.last_upload_long_video, "90");
  assert.deepEqual(yt.keywords_in_description, ["ugc"]);
  for (const gone of ["number_of_followers", "last_post", "exclude_private_profile", "keywords_in_bio"]) assert.equal(gone in yt, false, gone);
  // Anything unknown is searched as Instagram, not sent to the provider as is.
  assert.equal(buildFilters({ ...q, platform: "facebook" }).last_post, "90");
});

test("a YouTube profile is read with its own field names", async () => {
  process.env.INFLUENCERS_CLUB_SOURCING_API_KEY = "test";
  const got = await enrichProfile("ugcwithmaya", {
    platform: "youtube",
    fetchImpl: async (_url, init) => {
      assert.equal(JSON.parse(init.body).platform, "youtube");
      return new Response(JSON.stringify({ credits_cost: 0.2, result: { email: "maya@example.com", email_status: "valid",
        youtube: { title: "UGC with Maya", description: "I teach creators to pitch brands", subscriber_count: 8200, most_recent_post_date: "2026-12-10", niche_class: ["Education"] } } }), { status: 200 });
    },
  });
  assert.deepEqual([got.fullName, got.biography, got.followers, got.lastPostAt, got.category], ["UGC with Maya", "I teach creators to pitch brands", 8200, "2026-12-10", "Education"]);
});

// ------------------------------------------------------------------ web --

test("only public https pages by name are ever fetched", async () => {
  for (const bad of ["http://site.com", "https://localhost/x", "https://10.0.0.1/", "https://site.com:8080/", "https://user:pw@site.com/", "ftp://site.com", "https://intranet", "nonsense", "https://db.internal/"]) {
    assert.notEqual(urlProblem(bad), "", bad);
  }
  assert.equal(urlProblem("https://www.ugcclub.co.uk/join"), "");
  let called = 0;
  const outside = async () => [{ address: "93.184.216.34" }];
  assert.equal(await readPage("http://site.com", { resolve: outside, fetchImpl: async () => { called += 1; return new Response("x"); } }), "");
  assert.equal(called, 0);
  // A public-looking name that leads to a private network is not read.
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "172.20.0.1", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1", "not-an-ip"]) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700::1111"]) assert.equal(privateAddress(ip), false, ip);
  assert.equal(await readPage("https://site.com/", { resolve: async () => [{ address: "169.254.169.254" }], fetchImpl: async () => { called += 1; return new Response("x"); } }), "");
  assert.equal(called, 0);
  // A redirect is followed by us, one checked step at a time.
  const hops = [];
  const moved = async (u) => {
    hops.push(u);
    if (u === "https://site.com/") return new Response("", { status: 302, headers: { location: "/home" } });
    if (u === "https://site.com/home") return new Response("", { status: 301, headers: { location: "https://localhost/admin" } });
    return new Response("secret", { headers: { "content-type": "text/html" } });
  };
  assert.equal(await readPage("https://site.com/", { resolve: outside, fetchImpl: moved }), "");
  assert.deepEqual(hops, ["https://site.com/", "https://site.com/home"]);
  const fine = async (u) => (u.endsWith("/a") ? new Response("", { status: 302, headers: { location: "https://www.site.com/b" } })
    : new Response("<p>hello</p>", { headers: { "content-type": "text/html; charset=utf-8" } }));
  assert.equal(await readPage("https://site.com/a", { resolve: outside, fetchImpl: fine }), "<p>hello</p>");
});

test("an address comes from their own page, the most personal first", async () => {
  const html = `<a href="mailto:hello@ugcclub.co.uk">Email</a> maya&#64;ugcclub.co.uk noreply@ugcclub.co.uk logo@2x.png x@sentry.io other@gmail.com`;
  assert.deepEqual(emailsIn(html, "ugcclub.co.uk"), ["maya@ugcclub.co.uk", "other@gmail.com", "hello@ugcclub.co.uk"]);
  assert.deepEqual(emailsIn("nothing here"), []);
  const pages = { "https://ugcclub.co.uk/": "<p>Welcome</p>", "https://ugcclub.co.uk/contact": "write to maya@ugcclub.co.uk" };
  const seen = [];
  const read = async (u) => { seen.push(u); return pages[u] || ""; };
  assert.equal(await publishedEmail("https://ugcclub.co.uk/", { read }), "maya@ugcclub.co.uk");
  assert.deepEqual(seen, ["https://ugcclub.co.uk/", "https://ugcclub.co.uk/contact"]);
  assert.equal(await publishedEmail("https://quiet.example.org/", { read: async () => "" }), "");
});

test("the people in a research answer are plain records with public pages", () => {
  const answer = `Here is what I found.\n\`\`\`json\n${JSON.stringify([
    { name: "UGC Club", first_name: "Maya", url: "https://www.skool.com/ugc-club/", website: "https://ugcclub.co.uk", audience: 1200, description: "A paid community that teaches UGC creators in the UK how to pitch brands and price their work." },
    { name: "No page", url: "javascript:alert(1)", description: "x".repeat(40) },
    { name: "Thin", url: "https://thin.com", description: "too short" },
    "not a record",
  ])}\n\`\`\``;
  const people = peopleIn(answer);
  assert.equal(people.length, 1);
  assert.deepEqual([people[0].name, people[0].first_name, people[0].website, people[0].audience], ["UGC Club", "Maya", "https://ugcclub.co.uk", 1200]);
  assert.equal(pageKey(people[0].url), "skool.com/ugc-club");
  assert.deepEqual(peopleIn("I found nobody."), []);
  assert.deepEqual(peopleIn("```json\n{\"not\":\"a list\"}\n```"), []);
});

test("web research takes each kind and country in turn, and is off by default", () => {
  assert.equal(DEFAULTS.partner_web_research, false);
  assert.equal(settingProblem("partner_web_research", true), "");
  assert.equal(nextWebSearch({}).key, "0:UK");
  assert.equal(nextWebSearch({ "0:UK": 1 }).key, "0:US");
  const all = {};
  WEB_TOPICS.forEach((_, i) => { all[`${i}:UK`] = 1; all[`${i}:US`] = 1; });
  assert.equal(nextWebSearch({ ...all, "2:US": 0 }).key, "2:US");
});

// ----------------------------------------------------------- placements --

test("a partner's link is recognised on a page, by handle or by code", () => {
  const names = linkNames({ handle: "UGC.Maya", code: "MAYA42" });
  assert.deepEqual(names, ["ugc.maya", "maya42"]);
  assert.equal(hasPartnerLink(`<a href="https://linkable.link/r/ugc.maya">Pitch</a>`, names), true);
  assert.equal(hasPartnerLink(`{"url":"https:\\/\\/www.linkable.link\\/r\\/MAYA42"}`, names), true);
  assert.equal(hasPartnerLink("see linkable.link/r/ugc.maya.", names), true);
  assert.equal(hasPartnerLink("https://linkable.link/r/someone.else", names), false);
  assert.equal(hasPartnerLink("https://linkable.link/", names), false);
  assert.equal(hasPartnerLink("https://linkable.link/r/ugc.maya", linkNames({})), false);
});

// ------------------------------------------------------------- feedback --

test("an answer is sorted into one known subject and mood", () => {
  assert.ok(FEEDBACK_SUBJECT.test("Re: How is pitching going?"));
  assert.equal(FEEDBACK_SUBJECT.test("Re: A gift from Linkable"), false);
  assert.deepEqual(sorted({ category: "contacts", sentiment: "negative", summary: "  Two of five contacts   bounced. " }),
    { category: "contacts", sentiment: "negative", summary: "Two of five contacts bounced." });
  assert.deepEqual(sorted({ category: "made_up", sentiment: "furious", summary: "" }), { category: "other", sentiment: "mixed", summary: "" });
  assert.deepEqual(sorted(null), { category: "other", sentiment: "mixed", summary: "" });
  assert.ok(Object.keys(CATEGORIES).length >= 8);
});

// ------------------------------------------------------------------ cost --

test("cost per partner needs a dollar rate, and is never guessed", () => {
  const spent = { credits: 40, aiUsd: 6.5 };
  assert.deepEqual(costPer({ ...spent, rate: 0.5, currency: "USD" }, { written: 100, activations: 10 }),
    { credits: 40, ai_usd: 6.5, rate: 0.5, total: 26.5, per_written: 0.27, per_activation: 2.65 });
  const none = costPer(spent, { written: 100, activations: 10 });
  assert.deepEqual([none.total, none.per_written, none.per_activation], [null, null, null]);
  assert.equal(costPer({ ...spent, rate: 0.4, currency: "EUR" }, { written: 1 }).total, null);
  assert.equal(costPer({ ...spent, rate: 0.5, currency: "USD" }, { written: 0, activations: 0 }).per_written, null);
  assert.match(costLine(none), /Set the credit rate/);
  assert.match(costLine(costPer({ ...spent, rate: 0.5, currency: "USD" }, { written: 100, activations: 10 })), /\$26\.50 .*\$0\.27 per person written to, \$2\.65 per partner who started/);
});

test("the goals now include placements and brands from these pitches", () => {
  assert.deepEqual([GOALS.placements, GOALS.brandTrials, GOALS.payingBrands], [75, 100, 30]);
});

// --------------------------------------------------------------- opt-out --

test("a partner's no reaches the app's own list; nobody else's does", async () => {
  const calls = [];
  const query = async (text, params, target) => { calls.push({ text, params, target }); return { rows: [] }; };
  assert.equal(await tellAppOptOut({ sequence: PARTNER_SEQUENCE, to_email: " Maya@Example.com " }, "opt_out_link", { query }), true);
  assert.match(calls[0].text, /insert into email_opt_outs/);
  assert.deepEqual([calls[0].params[0], calls[0].params[1], calls[0].target], ["Maya@Example.com", "unsubscribe_link", "prod"]);
  assert.equal(await tellAppOptOut({ sequence: "creator_a", to_email: "x@example.com" }, "opt_out_link", { query }), false);
  assert.equal(await tellAppOptOut({ sequence: PARTNER_SEQUENCE, to_email: "x@example.com" }, "bounce", { query }), false);
  assert.equal(calls.length, 1);
  // A spam report is kept as a "reply": the app narrows any other source to
  // its outreach list alone, and this has to stay a no to everything.
  assert.equal(await tellAppOptOut({ sequence: PARTNER_SEQUENCE, to_email: "y@example.com" }, "complaint", { query }), true);
  assert.equal(calls[1].params[1], "reply");
  assert.match(calls[1].params[2], /marked as spam/);
  assert.match(calls[1].text, /source = excluded\.source/);
  calls.length = 1;
  // The app being unreachable never fails the opt-out itself.
  assert.equal(await tellAppOptOut({ sequence: PARTNER_SEQUENCE, to_email: "x@example.com" }, "complaint", { query: async () => { throw new Error("down"); } }), false);
});

// ------------------------------------------------------------------ pace --

test("partner emails have their own rounds and numbers, enough for the plan's fifth week", () => {
  // 150 new people in week five is 30 a day; four emails each.
  assert.ok(PARTNER_LANE.starts >= 30 && PARTNER_LANE.ceiling >= 120);
  assert.equal(PARTNER_LANE.hours.some((h) => RUN_HOURS.includes(h)), false);
  const at = new Date("2026-12-21T10:15:00Z"); // a Monday, first partner round
  assert.equal(roundOf(at, PARTNER_LANE.hours), "2026-12-21T10");
  assert.equal(roundOf(new Date("2026-12-21T09:30:00Z"), PARTNER_LANE.hours), null);
  assert.equal(runsLeft(at, PARTNER_LANE.hours), 4);
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, step: 0, audience: "creator", sequence: PARTNER_SEQUENCE })),
    ...Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, step: 2, audience: "creator", sequence: PARTNER_SEQUENCE })),
  ];
  const first = choosePartnerLane(rows, { sent_today: 0, started_today: 0, allowed_new: PARTNER_LANE.starts }, at);
  // Follow-ups first, then a round's share of the day's new people.
  assert.equal(first.chosen.filter((r) => r.step > 0).length, 12);
  assert.equal(first.chosen.filter((r) => r.step === 0).length, 10);
  assert.equal(first.held, 20);
  // The day's ceiling holds.
  assert.equal(choosePartnerLane(rows, { sent_today: PARTNER_LANE.ceiling, started_today: 0 }, at).chosen.length, 0);
  // The last round of the day takes what is left of the new people.
  const last = choosePartnerLane(rows.filter((r) => r.step === 0), { sent_today: 60, started_today: 20, allowed_new: 40 }, new Date("2026-12-21T16:15:00Z"));
  assert.equal(last.chosen.length, 20);
});

test("the other creator emails keep their own allowance", () => {
  const at = new Date("2026-12-21T09:15:00Z");
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, step: 0, audience: "creator", sequence: "creator_a" }));
  const state = { creator: { sent_today: 0, started_today: 0, allowed_new: 20 }, brand: { sent_today: 0, started_today: 0, allowed_new: 20 } };
  assert.equal(choose(rows, state, at).chosen.length, 5); // 20 over four rounds
});

// ---------------------------------------------------------------- labels --

test("a person is opened where they were found", () => {
  assert.deepEqual(profileLink({ platform: "tiktok", handle: "ugc.maya" }), { href: "https://www.tiktok.com/@ugc.maya", label: "Open TikTok", name: "@ugc.maya" });
  assert.equal(profileLink({ platform: "youtube", handle: "ugcwithmaya" }).label, "Open YouTube");
  assert.deepEqual(profileLink({ platform: "web", handle: "skool.com/ugc-club", source_url: "https://www.skool.com/ugc-club/" }),
    { href: "https://www.skool.com/ugc-club/", label: "Open page", name: "skool.com/ugc-club" });
  assert.equal(profileLink({ handle: "ugc.maya" }).label, "Open Instagram");
  assert.equal(audienceWords({ platform: "youtube", followers: 8200 }), "8,200 subscribers");
  assert.equal(audienceWords({ platform: "web" }), "");
  assert.equal(platformLine([{ platform: "instagram", label: "Instagram", found: 12, written: 3 }, { platform: "web", label: "the web", found: 2, written: 0 }, { platform: "tiktok", label: "TikTok", found: 0, written: 0 }]),
    "Instagram 12 found, 3 written to · The web 2 found, 0 written to");
});

test("web research keeps the country the pages show, and none when they show none", async () => {
  const { peopleIn } = await import("../lib/partner-web.js");
  const one = (country) => ({ name: "Ada Teaches", url: "https://ada.example.com/course", country, description: "Teaches content creators how to pitch brands and price their work." });
  const text = "```json\n" + JSON.stringify([one("US"), { ...one("France"), url: "https://b.example.com/x" }, { ...one(undefined), url: "https://c.example.com/x" }]) + "\n```";
  assert.deepEqual(peopleIn(text).map((p) => p.country), ["US", "", ""]);
});

test("a published own-domain address is kept when the checker cannot tell", async () => {
  const { addressAccepted } = await import("../lib/partner-web.js");
  assert.equal(addressAccepted("valid", "ada@gmail.com", "https://ada.example.com/"), true);
  assert.equal(addressAccepted("accept_all", "ada@example.com", "https://www.example.com/"), true);
  assert.equal(addressAccepted("accept_all", "ada@example.com", "https://learn.example.com/course"), true);
  assert.equal(addressAccepted("accept_all", "ada@gmail.com", "https://example.com/"), false);
  assert.equal(addressAccepted("accept_all", "ada@notexample.com", "https://example.com/"), false);
  assert.equal(addressAccepted("invalid", "ada@example.com", "https://example.com/"), false);
});

test("an address is looked for on the pages a site links to as contact or about", async () => {
  const { contactLinks, shieldedEmail, publishedEmail: find } = await import("../lib/partner-web.js");
  const home = `<a href="/shop">Shop</a> <a href="/emailme/">Get in touch</a> <a href="https://adateaches.co.uk/about-ada">About</a>
    <a href="https://other.example.org/contact">Contact</a> <a href="/media-kit.pdf">Press</a> <a href="/x"><span>Work with me</span></a>`;
  assert.deepEqual(contactLinks(home, "https://www.adateaches.co.uk/"), [
    "https://www.adateaches.co.uk/emailme/", "https://www.adateaches.co.uk/x", "https://adateaches.co.uk/about-ada",
  ]);
  const seen = [];
  const pages = { "https://adateaches.co.uk/": home, "https://adateaches.co.uk/emailme/": "ada&#x40;adateaches.co.uk" };
  const read = async (u) => { seen.push(u); return pages[u] || ""; };
  assert.equal(await find("https://adateaches.co.uk/", { read, also: "https://adateaches.co.uk/course" }), "ada@adateaches.co.uk");
  assert.deepEqual(seen, ["https://adateaches.co.uk/", "https://adateaches.co.uk/course", "https://adateaches.co.uk/emailme/"]);
  // Never more than seven pages for one person.
  let n = 0;
  await find("https://adateaches.co.uk/", { read: async () => { n += 1; return `<a href="/contact-${n}">Contact</a>`; } });
  assert.ok(n <= 7, String(n));
  // Cloudflare's hidden addresses are read.
  const hex = "12" + [..."a@b.co"].map((c) => (c.charCodeAt(0) ^ 0x12).toString(16).padStart(2, "0")).join("");
  assert.equal(shieldedEmail(hex), "a@b.co");
  assert.equal(shieldedEmail("zz"), "");
  assert.deepEqual(emailsIn(`<a class="__cf_email__" data-cfemail="${hex}">[email&#160;protected]</a>`), ["a@b.co"]);
});

test("a platform page is not a person's own site, and a named person is tried at firstname@", async () => {
  const { ownSite, guessedEmail, addressWebCandidates: _a } = await import("../lib/partner-web.js");
  assert.equal(ownSite("https://adateaches.co.uk/course"), true);
  for (const u of ["https://podcasts.apple.com/us/podcast/x/id1", "https://ada.beehiiv.com/", "https://www.skool.com/ugc", "https://ada.netlify.app/", "not a url"]) assert.equal(ownSite(u), false, u);
  const one = (website) => ({ name: "Ada Teaches", url: "https://adateaches.co.uk/course", website, description: "Teaches content creators how to pitch brands and price their work." });
  const text = "```json\n" + JSON.stringify([one("https://adateaches.co.uk/"), { ...one("https://podcasts.apple.com/us/podcast/x/id1"), url: "https://podcasts.apple.com/us/podcast/x/id1" }]) + "\n```";
  assert.equal(peopleIn(text).length, 1);
  assert.equal(guessedEmail("Ada", "https://shop.adateaches.co.uk/"), "ada@adateaches.co.uk");
  assert.equal(guessedEmail("Ada", "https://www.adateaches.com/x"), "ada@adateaches.com");
  assert.equal(guessedEmail("", "https://adateaches.com/"), "");
  assert.equal(guessedEmail("Ada Lovelace", "https://adateaches.com/"), "");
  assert.equal(guessedEmail("Ada", "https://ada.substack.com/"), "");
  assert.equal(typeof _a, "function");
  assert.ok(WEB_TOPICS.length >= 10 && new Set(WEB_TOPICS.map((t) => t.kind)).size === WEB_TOPICS.length);
});
