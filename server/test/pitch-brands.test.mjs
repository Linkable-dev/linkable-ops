import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { pitchBrandsRoutes } from "../routes/pitch-brands.js";

async function serve(t, query, sign = async (name) => `https://signed.example/${name}`) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.admin = { email: "pitch-test@example.com" }; req.dbTarget = "dev"; next(); });
  app.use(pitchBrandsRoutes({ query, sign }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return async (path, method = "GET", body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

test("bad input never reaches SQL", async (t) => {
  const request = await serve(t, async () => { assert.fail("invalid input reached SQL"); });
  for (const body of [{}, { input: "   " }, { input: "x".repeat(201) },
    { input: "@olipop", contact_email: "not-an-email" }, { input: "@olipop", category: "SODA" }]) {
    const r = await request("/requests", "POST", body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok(r.body.error && !r.body.error.includes(":"), r.body.error);
  }
});

test("a request is written with the admin's email", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, params) => {
    seen.push({ sql, params });
    return { rows: [{ id: "r1", input: params[1], status: "pending", error: "" }] };
  });
  const r = await request("/requests", "POST", { input: " @drinkolipop ", contact_email: "Hello@Olipop.com", category: "FOOD_BEVERAGE" });
  assert.equal(r.status, 200);
  assert.deepEqual(seen[0].params, ["pitch-test@example.com", "@drinkolipop", "hello@olipop.com", "FOOD_BEVERAGE"]);
  assert.match(seen[0].sql, /INSERT INTO pitch_brand_requests/);
});

test("a database without Pitch says so instead of failing", async (t) => {
  const request = await serve(t, async () => { throw Object.assign(new Error("missing"), { code: "42P01" }); });
  assert.deepEqual((await request("/")).body, { available: false, items: [], total: 0 });
  assert.deepEqual((await request("/requests")).body, { available: false, requests: [] });
  const w = await request("/requests", "POST", { input: "drinkolipop.com" });
  assert.equal(w.status, 409);
  assert.ok(!w.body.error.includes(":"), w.body.error);
});

test("the brand list pages and filters on the server", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, params) => {
    seen.push({ sql, params });
    return /LIMIT/.test(sql) ? { rows: [{ id: "b1", name: "OLIPOP", pitches_sent: 2 }] } : { rows: [{ n: 41 }] };
  });
  const r = await request("/?limit=20&offset=20&sortBy=instagram_followers&sortDir=desc&filter[name]=oli");
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 41);
  assert.equal(r.body.items[0].pitches_sent, 2);
  const list = seen.find((q) => /LIMIT/.test(q.sql));
  assert.match(list.sql, /ORDER BY b\.instagram_followers DESC/);
  assert.match(list.sql, /AS pitches_sent/);
  assert.deepEqual(list.params, ["%oli%", 20, 20]);
  // Most pitched first: the count is a column of the list, sortable by name.
  await request("/?sortBy=pitches_sent&sortDir=desc");
  assert.match(seen.at(-2).sql + seen.at(-1).sql, /ORDER BY pitches_sent DESC/);
});

const ID = "11111111-2222-3333-4444-555555555555";

test("edits are checked before any SQL, and a Linkable brand is read-only", async (t) => {
  const request = await serve(t, async () => { assert.fail("invalid edit reached SQL"); });
  for (const body of [{}, { name: "" }, { instagram: "not a handle!" }, { contact_email: "nope" },
    { category: "SODA" }, { country: "United Kingdom" }, { description: "x".repeat(601) }]) {
    const r = await request(`/${ID}`, "PATCH", body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal((await request("/not-a-uuid", "PATCH", { name: "X" })).status, 404);

  const linkable = await serve(t, async (sql) => {
    if (/SELECT linkable_brand_user_id/.test(sql)) return { rows: [{ on_linkable: true }] };
    assert.fail("a Linkable brand was written");
  });
  const e = await linkable(`/${ID}`, "PATCH", { name: "X" });
  assert.equal(e.status, 409);
  assert.equal((await linkable(`/${ID}`, "DELETE")).status, 409);
});

test("an edit writes only the fields sent; an admin's email is verified", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, params) => {
    seen.push({ sql, params });
    if (/SELECT linkable_brand_user_id/.test(sql)) return { rows: [{ on_linkable: false }] };
    return { rows: [{ id: ID }] };
  });
  const r = await request(`/${ID}`, "PATCH", { instagram: "https://instagram.com/DrinkOlipop/", contact_email: "Partners@Olipop.com", country: "uk" });
  assert.equal(r.status, 200);
  const update = seen.find((q) => /UPDATE pitch_brands/.test(q.sql));
  assert.deepEqual(update.params, [ID, "drinkolipop", "partners@olipop.com", "GB"]);
  assert.match(update.sql, /contact_verified = true/);
  assert.match(update.sql, /socials_checked_at = CASE WHEN instagram IS DISTINCT FROM \$2/);
  assert.doesNotMatch(update.sql, /\bname =/);
});

test("removing a brand marks who removed it and closes its unsent drafts", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, params) => {
    seen.push({ sql, params });
    if (/SELECT linkable_brand_user_id/.test(sql)) return { rows: [{ on_linkable: false }] };
    if (/UPDATE pitches/.test(sql)) return { rows: [], rowCount: 2 };
    return { rows: [], rowCount: 1 };
  });
  const r = await request(`/${ID}`, "DELETE");
  assert.equal(r.status, 200);
  assert.equal(r.body.drafts_closed, 2);
  const soft = seen.find((q) => /UPDATE pitch_brands SET deleted/.test(q.sql));
  assert.deepEqual(soft.params, [ID, "pitch-test@example.com"]);
  assert.ok(seen.some((q) => /status = 'expired'/.test(q.sql) && /status = 'ready'/.test(q.sql)));
});

test("a category an admin sets is a person's pick (QA 119)", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, params) => {
    seen.push({ sql, params });
    if (/SELECT linkable_brand_user_id/.test(sql)) return { rows: [{ on_linkable: false }] };
    return { rows: [{ id: ID }] };
  });
  assert.equal((await request(`/${ID}`, "PATCH", { category: "FOOD_BEVERAGE" })).status, 200);
  const update = seen.find((q) => /UPDATE pitch_brands/.test(q.sql));
  assert.deepEqual(update.params, [ID, "FOOD_BEVERAGE"]);
  assert.match(update.sql, /category_source = 'team'/);
  // Clearing it is a pick too: no category, and the store does not set one.
  seen.length = 0;
  assert.equal((await request(`/${ID}`, "PATCH", { category: "" })).status, 200);
  assert.match(seen.find((q) => /UPDATE pitch_brands/.test(q.sql)).sql, /category_source = 'team'/);
  // Other edits leave it alone.
  seen.length = 0;
  assert.equal((await request(`/${ID}`, "PATCH", { name: "OLIPOP" })).status, 200);
  assert.doesNotMatch(seen.find((q) => /UPDATE pitch_brands/.test(q.sql)).sql, /category_source/);
});

test("a database without category_source still takes the edit", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, params) => {
    seen.push({ sql, params });
    if (/SELECT linkable_brand_user_id/.test(sql)) return { rows: [{ on_linkable: false }] };
    if (/category_source/.test(sql)) throw Object.assign(new Error('column "category_source" of relation "pitch_brands" does not exist'), { code: "42703" });
    return { rows: [{ id: ID }] };
  });
  const r = await request(`/${ID}`, "PATCH", { category: "PETS" });
  assert.equal(r.status, 200);
  const updates = seen.filter((q) => /UPDATE pitch_brands/.test(q.sql));
  assert.equal(updates.length, 2);
  assert.doesNotMatch(updates[1].sql, /category_source/);
  assert.match(updates[1].sql, /category = \$2/);
});

// Discover's brand check (main app QA 147): the review list and its actions.
test("the review list pages one status, with counts and signed covers", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, params) => {
    seen.push({ sql, params });
    if (/GROUP BY/.test(sql)) return { rows: [{ status: "failed", n: 7 }, { status: "pending", n: 2 }] };
    return { rows: [
      { id: "b1", name: "Riverwood Farms", cover: "pitch/brands/b1/0.jpg", quality_reasons: ["offer", "image"] },
      { id: "b2", name: "Candles", cover: "https://cdn.shopify.com/x.jpg", quality_reasons: ["description"] },
    ] };
  });
  const r = await request("/review?status=failed&limit=10&offset=10");
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 7);
  assert.deepEqual(r.body.totals, { failed: 7, pending: 2, rejected: 0, approved: 0 });
  assert.equal(r.body.items[0].cover, "https://signed.example/pitch/brands/b1/0.jpg");
  assert.equal(r.body.items[1].cover, "https://cdn.shopify.com/x.jpg");
  assert.deepEqual(seen[0].params, ["failed", 10, 10]);
  // An unknown status is the review list itself.
  await request("/review?status=deleted");
  assert.equal(seen.at(-2).params[0], "failed");
});

test("approve, reject and check again write who did it; anything else is refused", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, params) => {
    seen.push({ sql, params });
    return { rows: [{ id: params[0], name: "Riverwood Farms", cover: "", quality_status: "approved" }] };
  });
  const id = "37301385-2e14-4a75-94cf-5056dd3a77c0";
  for (const [action, set] of [["approve", "'approved'"], ["reject", "'rejected'"], ["recheck", "'pending'"]]) {
    const r = await request(`/${id}/review`, "POST", { action });
    assert.equal(r.status, 200, action);
    assert.ok(seen.at(-1).sql.includes(`quality_status = ${set}`), action);
    assert.deepEqual(seen.at(-1).params, [id, "pitch-test@example.com"]);
  }
  const bad = await request(`/${id}/review`, "POST", { action: "delete" });
  assert.equal(bad.status, 400);
  assert.ok(!bad.body.error.includes(":"), bad.body.error);
});

test("a database without the check says so instead of failing", async (t) => {
  const request = await serve(t, async () => { throw Object.assign(new Error("missing"), { code: "42703" }); });
  assert.equal((await request("/review")).body.available, false);
  const w = await request("/37301385-2e14-4a75-94cf-5056dd3a77c0/review", "POST", { action: "approve" });
  assert.equal(w.status, 409);
  assert.ok(!w.body.error.includes(":"), w.body.error);
});
