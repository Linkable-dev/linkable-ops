import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { autopilotRoutes } from "../routes/autopilot.js";

async function serve(t, query, { dbTarget } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.admin = { email: "settings-test@example.com" };
    if (dbTarget) req.dbTarget = dbTarget;
    next();
  });
  app.use(autopilotRoutes({ query }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return async (path, method = "GET", body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

test("invalid settings, allowances and rates never reach SQL", async (t) => {
  const request = await serve(t, async () => { assert.fail("invalid input reached SQL"); });
  for (const [key, value] of [
    ["unknown", "1"], ["agent_max_runs", "11"], ["agent_goal_applications", "501"],
    ["agent_short_wait_minutes", "1e2"], ["agent_short_wait_minutes", "1.5"],
    ["agent_short_wait_minutes", "0"], ["agents_per_tick", "100001"],
    ["review_hold_below", "101"], ["review_hold_below", "0"], ["content_review_min_score", "-1"], ["wave_size", "0"], ["first_party_brand_users", "linkable"],
    ["recruiting_sender_user_id", "influencer"], ["recruiting_sender_user_id", "a@b.co; c@d.co"],
    ["outreach_writer", "unknown"], ["house_sequence", "{}"],
    ["house_sequence", JSON.stringify({ steps: [{ subject: 42, message: "Body", delay: 0 }] })],
    ["house_sequence", JSON.stringify({ steps: [{ subject: "Hi", message: "Body", delay: -1 }] })],
  ]) {
    assert.equal((await request(`/settings/${key}`, "PUT", { value })).status, 400, `${key}=${value}`);
  }
  assert.equal((await request("/settings/unknown", "DELETE")).status, 400);
  for (const monthly_searches of [null, "", false, 1.5, -1, 1001]) {
    assert.equal((await request("/allowances/default", "PUT", { monthly_searches })).status, 400);
  }
  for (const unit_cost of [null, "", false, -1, "1e2", "0.0000001", "1000000", "NaN"]) {
    assert.equal((await request("/provider-costs/lemlist", "PUT", { unit_cost, currency: "USD" })).status, 400);
  }
  assert.equal((await request("/provider-costs/lemlist", "PUT", { unit_cost: "0.01", currency: "ZZZ" })).status, 400);
  assert.equal((await request("/provider-costs/unknown", "DELETE")).status, 400);
});

// Launching an agent from here is the only way to start one on a campaign that
// went live before agents existed: enrolSourcingAgent runs at the NEW -> ACTIVE
// transition, and the brand-facing console is built with
// PUBLIC_SOURCING_ENABLED=false in production. So the INSERT is the feature,
// and the three things it must not do are the test.
test("an active campaign with no agent is enrolled, and only then", async (t) => {
  const seen = [];
  // The INSERT reports a fresh row only the first time, the way ON CONFLICT DO
  // NOTHING does; the UPDATE always finds one afterwards.
  let enrolled = false;
  const request = await serve(t, async (sql, values) => {
    seen.push({ sql: sql.trim().split(/\s+/)[0].toUpperCase(), sql_full: sql, values });
    if (/INSERT INTO sourcing_agents/.test(sql)) {
      if (enrolled) return { rows: [] };
      enrolled = true;
      return { rows: [{ id: "agent-1" }] };
    }
    if (/UPDATE sourcing_agents/.test(sql)) {
      return { rows: enrolled ? [{ id: "agent-1", mode: values[1], status: "idle" }] : [] };
    }
    return { rows: [] };
  });
  const campaign = "11111111-1111-1111-1111-111111111111";

  // "off" on a campaign nobody has launched writes no row: there is nothing to
  // switch off, and a row saying so is noise the agent would then have to skip.
  const switchedOff = await request(`/campaigns/${campaign}/agent`, "PUT",
    { mode: "off", goal_applications: 25, max_runs: 2 });
  assert.equal(switchedOff.status, 404);
  assert.match(switchedOff.body.error, /only an active campaign/);
  assert.equal(seen.filter((s) => /INSERT INTO sourcing_agents/.test(s.sql_full)).length, 0);

  const launched = await request(`/campaigns/${campaign}/agent`, "PUT",
    { mode: "autonomous", goal_applications: 30, max_runs: 3 });
  assert.equal(launched.status, 200);
  assert.equal(launched.body.launched, true);

  // Only an ACTIVE campaign, and only a live one: the guard is in the INSERT's
  // own WHERE rather than in a separate read that could go stale between them.
  const insert = seen.find((s) => /INSERT INTO sourcing_agents/.test(s.sql_full));
  assert.match(insert.sql_full, /p\.status = 2/);
  assert.match(insert.sql_full, /p\.deleted = '-infinity'/);
  assert.match(insert.sql_full, /ON CONFLICT DO NOTHING/);
  assert.deepEqual(insert.values, [campaign, "autonomous", 30, 3, null]);

  // The line in the agent's own log says it was switched on, not merely
  // changed, and it goes through this router's query rather than round it.
  const log = seen.find((s) => /INSERT INTO sourcing_agent_events/.test(s.sql_full));
  assert.match(log.values[3], /switched Autopilot on — autonomous, goal 30, budget 3 searches/);

  // A second press changes the settings and says so: it is not a second launch.
  const again = await request(`/campaigns/${campaign}/agent`, "PUT",
    { mode: "assisted", goal_applications: 40, max_runs: 2 });
  assert.equal(again.body.launched, false);
  assert.match(seen.at(-1).values[3], /^An admin set it to assisted/);
});

// Auto-reply decides whether a machine answers a stranger in the brand's name,
// so: it starts on for a launch (as a brand's own launch does), a save that
// leaves it out cannot change it, and the log names it whenever it moves.
test("auto-reply starts on, is kept unless sent, and is logged when it changes", async (t) => {
  const seen = [];
  let current = null; // the agent's auto_reply; null = no row yet
  const request = await serve(t, async (sql, values) => {
    seen.push({ sql, values });
    if (/INSERT INTO sourcing_agents/.test(sql)) {
      if (current !== null) return { rows: [] };
      current = values[4] ?? true;
      return { rows: [{ id: "agent-1" }] };
    }
    if (/UPDATE sourcing_agents/.test(sql)) {
      const was = current;
      current = values[4] ?? current;
      return { rows: [{ id: "agent-1", mode: values[1], status: "idle", auto_reply: current, was_auto_reply: was }] };
    }
    return { rows: [] };
  });
  const campaign = "22222222-2222-2222-2222-222222222222";
  const put = (body) => request(`/campaigns/${campaign}/agent`, "PUT",
    { mode: "autonomous", goal_applications: 25, max_runs: 2, ...body });

  assert.equal((await put({ auto_reply: "yes" })).status, 400);
  assert.equal(seen.length, 0, "an invalid auto_reply reached SQL");

  const launched = await put({});
  assert.equal(launched.body.agent.auto_reply, true);
  assert.match(seen.find((s) => /INSERT INTO sourcing_agents/.test(s.sql)).sql, /COALESCE\(\$5::boolean, true\)/);
  assert.match(seen.at(-1).values[3], /switched Autopilot on — .*, auto-reply on$/);

  // Stopping without naming it leaves it alone.
  const stopped = await put({ mode: "off" });
  assert.equal(stopped.body.agent.auto_reply, true);
  assert.match(seen.find((s) => /UPDATE sourcing_agents/.test(s.sql)).sql, /COALESCE\(\$5::boolean, a\.auto_reply\)/);
  assert.doesNotMatch(seen.at(-1).values[3], /auto-reply/);

  const off = await put({ auto_reply: false });
  assert.equal(off.body.agent.auto_reply, false);
  assert.match(seen.at(-1).values[3], /, auto-reply off$/);
});

test("missing migrations are reported as unavailable", async (t) => {
  const request = await serve(t, async () => { throw Object.assign(new Error("missing"), { code: "42P01" }); });
  for (const path of ["/settings", "/provider-costs"]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.body.available, false);
  }
  assert.equal((await request("/settings/agent_max_runs", "PUT", { value: "2" })).status, 409);
  assert.equal((await request("/provider-costs/lemlist", "PUT", { unit_cost: "1", currency: "USD" })).status, 409);
});

test("0 is accepted for the post review, where it means off", async (t) => {
  const request = await serve(t, async (_sql, values) => ({ rows: [{ key: values[0], value: values[1] }] }));
  const saved = await request("/settings/content_review_min_score", "PUT", { value: "0" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.setting.value, "0");
});

test("admin catalogue matches every Go runtime setting", async (t) => {
  // This contract check runs when the main repository is checked out alongside ops.
  let source;
  try { source = await readFile(new URL("../../../linkable/service-grpc/services/sourcing_settings.go", import.meta.url), "utf8"); }
  catch (e) { if (e.code === "ENOENT") return t.skip("Check out linkable alongside linkable-ops for the cross-repository contract check"); throw e; }
  // SettingKeys is what the service offers; a retired key keeps its constant
  // (agent_contact_cap) but is no longer in the list.
  const names = new Map([...source.matchAll(/(Setting\w+)\s+=\s+"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const offered = source.slice(source.indexOf("var SettingKeys"), source.indexOf("settingsMu "));
  const goKeys = [...offered.matchAll(/^\t\{(Setting\w+),/gm)].map((m) => names.get(m[1])).sort();
  assert.ok(goKeys.length > 10 && goKeys.every(Boolean), "could not read SettingKeys from the Go source");
  const app = express();
  app.use(autopilotRoutes({ query: async () => ({ rows: [] }) }));
  const route = app._router.stack.find((layer) => layer.name === "router").handle.stack.find((layer) => layer.route?.path === "/settings");
  let body;
  await route.route.stack[0].handle({}, { json: (value) => { body = value; } });
  assert.deepEqual(body.settings.map((s) => s.key).sort(), goKeys);
});

test("HTTP saves, resets and estimates use actual Postgres values", {
  skip: !process.env.OPS_SETTINGS_TEST_DATABASE_URL,
}, async (t) => {
  const db = new pg.Client({ connectionString: process.env.OPS_SETTINGS_TEST_DATABASE_URL });
  await db.connect();
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  await db.query("BEGIN");
  await db.query("CREATE SCHEMA settings_test; SET LOCAL search_path TO settings_test");
  // Execute the actual Go migrations, twice, to verify idempotence.
  for (const file of ["sourcing_settings_migration.go", "provider_costs_migration.go"]) {
    const source = await readFile(new URL(`../../../linkable/service-grpc/migrations/${file}`, import.meta.url), "utf8");
    const sql = source.match(/utils\.Db\.Exec\(`([\s\S]*?)`\)/)[1];
    await db.query(sql); await db.query(sql);
  }
  await db.query(`CREATE TABLE sourcing_runs (created timestamptz, credits_spent numeric);
    CREATE TABLE sourcing_candidates (pushed_at timestamptz, lemlist_campaign_id text);
    INSERT INTO sourcing_runs VALUES (current_timestamp, 12.5), (current_timestamp, 0.5), (date_trunc('month', current_timestamp) - interval '1 day', 999);
    INSERT INTO sourcing_candidates VALUES (current_timestamp, 'cam_test'), (current_timestamp, ''), (NULL, 'cam_test')`);
  const request = await serve(t, (sql, values) => db.query(sql, values));
  const samples = {
    lemlist_template_campaign_id: "cam_test", outreach_writer: "ai", sandbox_max_leads: "3",
    agent_goal_applications: "40", agent_max_runs: "4", agent_patience_hours: "24", agents_per_tick: "2",
    recruiting_sender_user_id: "one@example.com, two@example.com", content_review_min_score: "0",
    review_hold_below: "35", wave_size: "25", wave_wait_hours: "48",
    first_party_brand_users: "11111111-1111-1111-1111-111111111111, 22222222-2222-2222-2222-222222222222",
    test_recipients: "test@example.com", agent_short_wait_minutes: "7", agent_max_backoff_hours: "3",
    house_sequence: JSON.stringify({ steps: [{ delay: 0, subject: "Hi", message: "Body" }] }),
    sending_schedule: JSON.stringify({ timezone: "Europe/London", start: "09:00", end: "18:00", weekdays: [1, 2, 3, 4, 5] }),
  };
  assert.equal((await request("/settings")).body.settings.length, Object.keys(samples).length);
  for (const [key, value] of Object.entries(samples)) {
    const saved = await request(`/settings/${key}`, "PUT", { value });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.setting.updated_by, "settings-test@example.com");
    const listed = (await request("/settings")).body.settings.find((s) => s.key === key);
    assert.equal(listed.value, value); assert.equal(listed.set, true);
    assert.equal((await request(`/settings/${key}`, "DELETE")).status, 200);
    assert.equal((await request("/settings")).body.settings.find((s) => s.key === key).set, false);
  }
  await request("/settings/agent_max_runs", "PUT", { value: "" });
  assert.equal((await request("/settings")).body.settings.find((s) => s.key === "agent_max_runs").set, false);
  let costs = (await request("/provider-costs")).body.providers;
  assert.equal(costs[0].estimated_cost, null); assert.equal(costs[0].quantity, "13.0");
  assert.equal((await request("/provider-costs/influencers_club", "PUT", { unit_cost: "0.025", currency: "gbp", note: "contract" })).status, 200);
  assert.equal((await request("/provider-costs/lemlist", "PUT", { unit_cost: "0", currency: "USD" })).status, 200);
  costs = (await request("/provider-costs")).body.providers;
  assert.equal(Number(costs[0].estimated_cost), 0.325); assert.equal(costs[0].currency, "GBP");
  assert.equal(costs[0].note, "contract"); assert.equal(costs[0].updated_by, "settings-test@example.com");
  assert.equal(costs[1].quantity, "1"); assert.equal(costs[1].configured, true);
  assert.equal(Number(costs[1].estimated_cost), 0); assert.equal(costs[1].currency, "USD");
  await request("/provider-costs/influencers_club", "PUT", { unit_cost: "0.05", currency: "GBP" });
  assert.equal(Number((await request("/provider-costs")).body.providers[0].estimated_cost), 0.65);
  await request("/provider-costs/influencers_club", "DELETE");
  assert.equal((await request("/provider-costs")).body.providers[0].estimated_cost, null);
});

// Sending a reply from here records a decision and nothing else: grpc's reply
// tick does the sending, through the one path that claims the row first and
// never sends from dev. So what the route may write — and what it must refuse
// — is the test.
test("a reply is marked to send, never sent, and only while unsent", async (t) => {
  const seen = [];
  let state = "pending";
  const request = await serve(t, async (sql, values) => {
    seen.push({ sql, values });
    if (/UPDATE sourcing_replies/.test(sql)) {
      if (!["pending", "failed"].includes(state)) return { rows: [] };
      if (/send_requested_at = current_timestamp/.test(sql)) return { rows: [{ id: values[0], status: "pending", send_requested_by: values[1] }] };
      if (/status = 'dismissed'/.test(sql)) { state = "dismissed"; return { rows: [{ id: values[0], status: "dismissed" }] }; }
      return { rows: [{ id: values[0], draft: values[1], status: state }] };
    }
    return { rows: [] };
  });
  const reply = "22222222-2222-2222-2222-222222222222";

  assert.equal((await request("/replies/not-a-uuid/send", "POST")).status, 400);
  assert.equal((await request(`/replies/${reply}/draft`, "PUT", { draft: "   " })).status, 400);
  assert.equal(seen.length, 0, "invalid input reached SQL");

  const edited = await request(`/replies/${reply}/draft`, "PUT", { draft: " Hi Ada — thanks! " });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.reply.draft, "Hi Ada — thanks!");

  const sent = await request(`/replies/${reply}/send`, "POST");
  assert.equal(sent.status, 200);
  assert.equal(sent.body.reply.send_requested_by, "settings-test@example.com");
  const mark = seen.at(-1).sql;
  assert.match(mark, /status IN \('pending', 'failed'\)/);
  assert.match(mark, /draft <> ''/);
  // A mark, not a send: nothing here may touch the sent state.
  assert.doesNotMatch(mark, /'sent'|sent_at/);

  assert.equal((await request(`/replies/${reply}/dismiss`, "POST")).status, 200);
  assert.equal((await request(`/replies/${reply}/send`, "POST")).status, 409);
  assert.equal((await request(`/replies/${reply}/draft`, "PUT", { draft: "late" })).status, 409);
});

// "Don't contact" puts every address the creator is known by on the opt-out
// list, dismisses the reply, and never answers it. The provider's list is only
// touched on prod, and this test runs as dev.
test("don't contact opts every address out and leaves the reply unanswered", async (t) => {
  const seen = [];
  const request = await serve(t, async (sql, values) => {
    seen.push({ sql, values });
    if (/FROM sourcing_replies r/.test(sql)) return { rows: [{ lead: "ada@example.com", sourced: "ada.work@example.com" }] };
    if (/UPDATE sourcing_replies/.test(sql)) return { rows: [{ id: values[0], status: "dismissed", error: values[1] }] };
    return { rows: [] };
  }, { dbTarget: "dev" });
  const reply = "33333333-3333-3333-3333-333333333333";
  assert.equal((await request("/replies/nope/no-contact", "POST")).status, 400);

  const res = await request(`/replies/${reply}/no-contact`, "POST");
  assert.equal(res.status, 200);
  assert.equal(res.body.opted_out, 2);
  assert.equal(res.body.provider, "skipped", "dev must never reach the provider");
  const inserted = seen.filter((s) => /INSERT INTO email_opt_outs/.test(s.sql)).map((s) => s.values[0]);
  assert.deepEqual(inserted.sort(), ["ada.work@example.com", "ada@example.com"]);
  const dismiss = seen.find((s) => /UPDATE sourcing_replies/.test(s.sql));
  assert.match(dismiss.sql, /status = 'dismissed'/);
  assert.doesNotMatch(dismiss.sql, /send_requested_at/);
});
