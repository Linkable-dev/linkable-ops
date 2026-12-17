import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  KPIS, MEASURES, NOT_RECORDED, CATEGORIES, COUNTRIES, PERIODS, SUPPLY_TARGET, ROW_MIN,
  parsePeriod, periodStart, pct, each, splitRows, measuredRow, notRecordedRow, unreadRow, supplyGrid, supplyRunRow,
  tableMissing, summary, LISTED_BRAND, SQL_COVERAGE, SQL_FIRST_PITCH, SQL_EMAIL, SQL_PITCHES, SQL_PRO, SQL_BRANDS, SQL_SUPPLY_RUNS,
} from "../lib/brand-matching-numbers.js";
import { brandMatchingNumbersRoutes } from "../routes/brand-matching-numbers.js";
import {
  kpiNumber, kpiAbout, breakdownColumns, breakdownRows, supplyCellText, switchLine,
} from "../../src/components/gtm/brandMatching.js";

// "AI Brand Matching: Product Brief" (Federico, 15 Dec 2026), section 13:
// eleven KPIs. The page counts what the app records and says so where it
// records nothing.

const kpi = (key) => KPIS.find((k) => k.key === key);
const all = (row) => ({ g_category: 1, g_country: 1, ...row });
const byCategory = (category, row) => ({ g_category: 0, g_country: 1, category, ...row });
const byCountry = (country, row) => ({ g_category: 1, g_country: 0, country, ...row });

test("the brief's eleven KPIs, in its order", () => {
  assert.deepEqual(KPIS.map((k) => k.label), [
    "Creators receiving relevant matches", "Category collection engagement", "Discover-to-pitch conversion",
    "Time to first pitch", "Weekly email click-through rate", "Pitches sent per creator", "Brand reply rate",
    "Collaborations started", "Pitch Pro conversions", "External brands registered", "External brands converted to paid",
  ]);
  assert.deepEqual(KPIS.map((k) => k.objective), [
    "Matching coverage", "Discovery relevance", "Recommendation effectiveness", "Creator activation", "Email relevance",
    "Product engagement", "Brand and pitch quality", "Creator success", "Creator monetisation", "Brand acquisition", "Brand monetisation",
  ]);
  // Every KPI is either measured or says what is missing, never both.
  for (const k of KPIS) assert.equal(!!MEASURES[k.key], !NOT_RECORDED[k.key], k.key);
  assert.equal(CATEGORIES.length, 9);
  assert.deepEqual(COUNTRIES.map(([k]) => k), ["UK", "US", "OTHER"]);
});

test("the period is 7, 30 or 90 days, and anything else is 30", () => {
  assert.deepEqual(PERIODS, [7, 30, 90]);
  assert.equal(parsePeriod("7"), 7);
  assert.equal(parsePeriod(90), 90);
  for (const odd of [undefined, "", "abc", "365", "-7", "30; drop table", null, 0]) assert.equal(parsePeriod(odd), 30);
  assert.equal(periodStart(7, new Date("2026-12-17T10:00:00Z")).toISOString(), "2026-12-10T10:00:00.000Z");
});

test("a rate with nothing to divide by is no number, not zero", () => {
  assert.equal(pct(1, 3), 33.3);
  assert.equal(pct(0, 5), 0);
  assert.equal(pct(3, 0), null);
  assert.equal(pct("2", "4"), 50);
  assert.equal(pct(undefined, undefined), null);
  assert.equal(each(7, 2), 3.5);
  assert.equal(each(7, 0), null);
  assert.equal(each(null, null), null);
});

test("each KPI's number comes from its counts", () => {
  assert.deepEqual(MEASURES.coverage({ creators: 40, covered: 30 }), { value: 75, unit: "percent", detail: "30 of 40 creators" });
  assert.equal(MEASURES.discover_to_pitch({ visitors: 8, pitched: 2 }).value, 25);
  assert.deepEqual(MEASURES.time_to_first_pitch({ signed_up: 10, pitched: 4, median_days: 2.26 }),
    { value: 2.3, unit: "days", detail: "4 of 10 new creators have sent a pitch" });
  assert.equal(MEASURES.time_to_first_pitch({ signed_up: 3, pitched: 0, median_days: null }).value, null);
  // A pitch sent before sign-up finished is day 0, never a negative wait.
  assert.equal(MEASURES.time_to_first_pitch({ median_days: -0.4 }).value, 0);
  assert.equal(MEASURES.email_click_rate({ emailed: 0, clicked: 0 }).value, null);
  assert.deepEqual(MEASURES.pitches_per_creator({ pitches: 9, senders: 4 }), { value: 2.3, unit: "each", detail: "9 pitches from 4 creators" });
  assert.equal(MEASURES.reply_rate({ pitches: 200, replied: 11 }).value, 5.5);
  assert.equal(MEASURES.collaborations({}).value, 0);
  assert.deepEqual(MEASURES.pro_conversions({ started: 3, paying: 2 }), { value: 3, unit: "count", detail: "2 paying now" });
  assert.deepEqual(MEASURES.brands_paid({ registered: 4, paid: 1 }), { value: 1, unit: "count", detail: "of 4 that signed up" });
});

test("counted rows are read by what they are grouped by", () => {
  const got = splitRows([
    all({ pitches: 10 }), byCategory("PETS", { pitches: 4 }), byCategory("OTHER", { pitches: 6 }), byCountry("UK", { pitches: 10 }),
  ]);
  assert.equal(got.all.pitches, 10);
  assert.equal(got.category.get("PETS").pitches, 4);
  assert.equal(got.country.get("UK").pitches, 10);
  assert.equal(got.category.has("UK"), false);
  assert.deepEqual(splitRows(undefined), { all: null, category: new Map(), country: new Map() });
});

test("a measured KPI: everyone, the eight categories and other, UK, US and other", () => {
  const row = measuredRow(kpi("reply_rate"), [
    all({ pitches: 20, replied: 3 }), byCategory("BEAUTY_SKINCARE", { pitches: 12, replied: 3 }), byCountry("US", { pitches: 5, replied: 0 }),
  ]);
  assert.equal(row.recorded, true);
  assert.equal(row.value, 15);
  assert.equal(row.detail, "3 of 20 pitches");
  assert.equal(row.by_category.length, 9);
  assert.equal(row.by_category[0].label, "Beauty & Skincare");
  assert.equal(row.by_category[0].value, 25);
  // A category nobody is in: no rate, not 0%.
  assert.equal(row.by_category.find((c) => c.key === "PETS").value, null);
  assert.deepEqual(row.by_country.map((c) => c.value), [null, 0, null]);
  // No rows at all: still a row, with no number.
  assert.equal(measuredRow(kpi("reply_rate"), []).value, null);
  assert.equal(measuredRow(kpi("collaborations"), []).value, 0);
  // The brand KPIs are one number: no split.
  const brands = measuredRow(kpi("brands_registered"), [all({ registered: 2, paid: 1 })]);
  assert.equal(brands.value, 2);
  assert.deepEqual(brands.by_category, []);
  assert.equal(measuredRow(kpi("coverage"), []).when, "now");
});

test("what the app does not record is said, with no number", () => {
  const row = notRecordedRow(kpi("collection_engagement"));
  assert.equal(row.recorded, false);
  assert.equal(row.value, null);
  assert.equal(row.meaning, "Not recorded yet");
  assert.match(row.missing, /does not record which Discover row/);
  assert.deepEqual(row.by_category, []);
  assert.equal(kpiNumber(row), "Not recorded yet");
  assert.equal(kpiAbout(row), row.missing);
  assert.equal(notRecordedRow({ key: "x", label: "X", objective: "Y" }).missing, "The app does not record this yet.");
  const unread = unreadRow(kpi("reply_rate"));
  assert.equal(unread.value, null);
  assert.equal(kpiAbout(unread), "These numbers could not be read just now.");
  assert.equal(kpiNumber(unread), "–");
});

test("brands in stock: every category in the UK and the US, against 24", () => {
  const grid = supplyGrid([
    { category: "BEAUTY_SKINCARE", country: "GB", available: 30, waiting: 0, creators: 120 },
    { category: "PETS", country: "US", available: 3, waiting: 2, creators: 4 },
    { category: "TRAVEL", country: "GB", available: 9 },
  ]);
  assert.equal(grid.length, 8);
  assert.deepEqual(grid[0].cells[0], { market: "UK", available: 30, waiting: 0, creators: 120, short: 0, shows: true });
  const pets = grid.find((g) => g.key === "PETS").cells;
  assert.deepEqual(pets[1], { market: "US", available: 3, waiting: 2, creators: 4, short: SUPPLY_TARGET - 3, shows: false });
  assert.equal(pets[0].available, 0);
  assert.equal(ROW_MIN, 4);
  assert.equal(supplyCellText(pets[1]), "3 of 24, 2 being checked");
  assert.equal(supplyCellText(grid[0].cells[0]), "30 of 24");
  assert.deepEqual(supplyRunRow({ started_at: "2026-12-17T09:00:00Z", category: "PETS", country: "GB", available: 3, wanted: 21, found: 25, kept: 2, note: null }),
    { at: "2026-12-17T09:00:00Z", category: "Pets", market: "UK", source: "", available: 3, wanted: 21, found: 25, kept: 2, note: "" });
});

test("the page's cells: a dash, a percentage, days", () => {
  assert.equal(kpiNumber({ recorded: true, value: 33.3, unit: "percent" }), "33.3%");
  assert.equal(kpiNumber({ recorded: true, value: 1, unit: "days" }), "1 day");
  assert.equal(kpiNumber({ recorded: true, value: 2.5, unit: "days" }), "2.5 days");
  assert.equal(kpiNumber({ recorded: true, value: 1234, unit: "count" }), "1,234");
  assert.equal(kpiNumber({ recorded: true, value: null, unit: "percent" }), "–");
  const kpis = [
    measuredRow(kpi("reply_rate"), [all({ pitches: 4, replied: 1 }), byCountry("UK", { pitches: 4, replied: 1 })]),
    notRecordedRow(kpi("collection_engagement")),
    measuredRow(kpi("brands_registered"), [all({ registered: 1 })]),
  ];
  assert.deepEqual(breakdownColumns(kpis, "by_country"), [{ key: "reply_rate", label: "Brands replied" }]);
  const rows = breakdownRows(kpis, "by_country");
  assert.deepEqual(rows.map((r) => [r.label, r.cells[0].text]), [["UK", "25%"], ["US", "–"], ["Other", "–"]]);
  assert.deepEqual(breakdownRows([], "by_category"), []);
  assert.match(kpiAbout(measuredRow(kpi("discover_to_pitch"), [])), /not recorded, so a pitch started from the search counts too/);
  assert.equal(switchLine({ brand_matching: true, brand_supply: true }), "");
  assert.match(switchLine({ brand_matching: false, brand_supply: true }), /switched off in the app/);
  assert.match(switchLine({ brand_matching: true, brand_supply: false }), /supply job is switched off/);
  assert.equal(switchLine(null), "");
});

test("the queries follow the app's rules for rows that count", () => {
  // A live brand has a blank 'removed by': it is never tested for null.
  for (const sql of [LISTED_BRAND, SQL_COVERAGE, SQL_PITCHES]) assert.doesNotMatch(sql, /removed_by is null/);
  // Live users are 'infinity', every other live row '-infinity'.
  assert.match(SQL_COVERAGE, /u\.deleted = 'infinity' and u\.role = 3 and u\.status = 7/);
  assert.match(SQL_COVERAGE, /i\.deleted = '-infinity'/);
  assert.match(LISTED_BRAND, /b\.deleted = '-infinity'/);
  assert.match(SQL_FIRST_PITCH, /d\.deleted = 'infinity' and d\.status = 7/);
  assert.match(SQL_PITCHES, /p\.deleted = '-infinity'/);
  assert.match(SQL_EMAIL, /s\.kind = 'ce31'/);
  assert.match(SQL_PRO, /stripe_subscription_id is not null and not c\.refund_due/);
  assert.match(SQL_BRANDS, /p\.sent_at < u\.created/);
  // Read-only.
  for (const sql of [SQL_COVERAGE, SQL_FIRST_PITCH, SQL_EMAIL, SQL_PITCHES, SQL_PRO, SQL_BRANDS, SQL_SUPPLY_RUNS]) {
    assert.doesNotMatch(sql, /\b(insert|update|delete|alter|create|drop)\b/i);
  }
});

test("a table the app has not made yet is not an error", () => {
  assert.equal(tableMissing({ code: "42P01" }), true);
  assert.equal(tableMissing(new Error('relation "brand_supply_runs" does not exist')), true);
  assert.equal(tableMissing(new Error("connection refused")), false);
  assert.equal(tableMissing(undefined), false);
});

// A database that answers every query by its text, so no test reaches a real one.
function fakeQuery(answers, seen = []) {
  return async (text, params, target) => {
    seen.push({ text, params, target });
    for (const [match, answer] of answers) {
      if (text.includes(match)) {
        if (answer instanceof Error) throw answer;
        return { rows: answer };
      }
    }
    return { rows: [] };
  };
}
const missing = Object.assign(new Error('relation "brand_supply_runs" does not exist'), { code: "42P01" });

test("the page: every KPI of the brief, the stock and the supply job, in one go", async () => {
  const seen = [];
  const out = await summary({
    days: "90", now: new Date("2026-12-17T10:00:00Z"),
    query: fakeQuery([
      ["from brand_supply_runs", missing],
      ["'cell' as kind", [
        { kind: "cell", category: "PETS", country: "GB", available: 6, waiting: 1, creators: 9 },
        { kind: "coverage", g_category: 1, g_country: 1, creators: 50, covered: 20 },
        { kind: "coverage", g_category: 1, g_country: 0, country: "UK", creators: 30, covered: 15 },
      ]],
      ["from creator_plans", new Error("canceling statement due to statement timeout")],
      ["as collaborations", [all({ pitches: 12, senders: 4, replied: 3, collaborations: 2 })]],
      ["as registered", [{ registered: 2, paid: 1 }]],
      ["from feature_switches where key = any", [{ key: "brand_matching", enabled: true }, { key: "brand_supply", enabled: false }]],
    ], seen),
  });
  assert.deepEqual(out.period, { days: 90, since: "2026-09-18T10:00:00.000Z", options: [7, 30, 90] });
  assert.equal(out.kpis.length, 11);
  const got = Object.fromEntries(out.kpis.map((k) => [k.key, k]));
  assert.equal(got.coverage.value, 40);
  assert.equal(got.coverage.by_country[0].value, 50);
  assert.equal(got.collection_engagement.recorded, false);
  assert.equal(got.pitches_per_creator.value, 3);
  assert.equal(got.reply_rate.value, 25);
  assert.equal(got.collaborations.value, 2);
  assert.equal(got.brands_registered.value, 2);
  assert.equal(got.brands_paid.value, 1);
  // Nothing sent yet: no rate, and no error.
  assert.equal(got.email_click_rate.value, null);
  assert.equal(got.email_click_rate.error, undefined);
  // One part that cannot be read says so; the others stand.
  assert.equal(got.pro_conversions.error, "These numbers could not be read just now.");
  assert.equal(out.supply.grid.find((g) => g.key === "PETS").cells[0].available, 6);
  assert.equal(out.supply.runs_note, "The supply job has not run yet.");
  assert.deepEqual(out.supply.runs, []);
  assert.deepEqual(out.switches, { brand_matching: true, brand_supply: false });
  // Every query goes to the main app's database, and the period's start is a parameter.
  assert.equal(seen.length, 9);
  assert.ok(seen.every((q) => q.target === "prod"));
  assert.equal(seen.filter((q) => q.params[0] === "2026-09-18T10:00:00.000Z").length, 6);
});

test("the supply job's runs, when the table is there", async () => {
  const out = await summary({ query: fakeQuery([
    ["from brand_supply_runs", [{ started_at: "2026-12-17T09:30:00Z", category: "HOME_LIVING", country: "US", available: 10, wanted: 14, found: 0, kept: 0, note: "No list has stores left for this category and country." }]],
  ]) });
  assert.equal(out.supply.runs_note, "");
  assert.equal(out.supply.runs[0].category, "Home & Living");
  assert.equal(out.supply.runs[0].market, "US");
  const empty = await summary({ query: fakeQuery([]) });
  assert.equal(empty.supply.runs_note, "The supply job has not run yet.");
  const down = await summary({ query: fakeQuery([["from brand_supply_runs", new Error("timeout")], ["'cell' as kind", new Error("timeout")]]) });
  assert.equal(down.supply.runs_note, "The supply job’s runs could not be read just now.");
  assert.equal(down.supply.error, "These numbers could not be read just now.");
  assert.equal(down.kpis[0].error, "These numbers could not be read just now.");
});

async function get(router, path) {
  const app = express();
  app.use("/", router);
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
    return { status: res.status, body: await res.json() };
  } finally { server.close(); }
}

test("the route: the period asked for, and a plain sentence when it fails", async () => {
  const asked = [];
  const ok = brandMatchingNumbersRoutes({ read: async (o) => { asked.push(o.days); return { ok: true }; } });
  assert.deepEqual((await get(ok, "/?days=7")).body, { ok: true });
  await get(ok, "/?days=1000");
  await get(ok, "/");
  assert.deepEqual(asked, [7, 30, 30]);
  const quiet = console.error;
  console.error = () => {};
  try {
    const bad = await get(brandMatchingNumbersRoutes({ read: async () => { throw new Error("pg: ECONNRESET"); } }), "/");
    assert.equal(bad.status, 500);
    assert.equal(bad.body.error, "The numbers could not be read. Try again in a moment.");
  } finally { console.error = quiet; }
});
