import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { pitchRoutes } from "../routes/pitch.js";
import { pitchSendingStatus } from "../lib/pitchSending.js";
import { encodeFields, decodeMessage } from "../lib/mainAppGrpc.js";

async function serve(t, opts) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.admin = { email: "ops-test@example.com" }; req.dbTarget = "prod"; next(); });
  app.use(pitchRoutes(opts));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return async (path, method = "GET") => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method });
    return { status: r.status, body: await r.json() };
  };
}

test("not paused: the banner has nothing to say", async () => {
  const s = await pitchSendingStatus(async () => ({ rows: [{ value: "", updated: new Date() }] }));
  assert.deepEqual(s, { available: true, paused: false });
});

test("a database without Pitch is not an error", async () => {
  const s = await pitchSendingStatus(async () => { const e = new Error('relation "pitch_settings" does not exist'); e.code = "42P01"; throw e; });
  assert.deepEqual(s, { available: false, paused: false });
});

test("paused: the reason, what waits, and the bounces around the pause", async () => {
  const since = new Date("2026-11-17T14:30:31Z");
  const seen = [];
  const s = await pitchSendingStatus(async (sql, params) => {
    seen.push({ sql, params });
    if (/pitch_settings/.test(sql)) return { rows: [{ value: "2 of 22 pitch emails bounced today (17 Nov 14:30 UTC)", updated: since }] };
    if (/status = 'scheduled'/.test(sql)) return { rows: [{ n: 172 }] };
    return { rows: [
      { occurred_at: since, event_type: "bounced", address: "info@muvamuva.us", brand: "MUVA" },
      { occurred_at: since, event_type: "complained", address: "a@b.co", brand: "" },
    ] };
  });
  assert.equal(s.paused, true);
  assert.equal(s.waiting, 172);
  assert.match(s.reason, /2 of 22/);
  assert.deepEqual(s.bounces.map((b) => [b.address, b.kind, b.brand]), [["info@muvamuva.us", "bounced", "MUVA"], ["a@b.co", "spam complaint", ""]]);
  assert.deepEqual(seen.find((q) => /pitch_relay_events/.test(q.sql)).params, [since]);
});

test("the routes relay status and resume, with who pressed it and the db picked", async (t) => {
  const calls = [];
  const request = await serve(t, {
    query: async () => ({ rows: [] }),
    sending: {
      status: async () => ({ available: true, paused: true, reason: "x", waiting: 3, bounces: [] }),
      resume: async (opts, target) => { calls.push([opts.admin.email, target]); return { resumed: true, notes: ["ok"] }; },
    },
  });
  assert.equal((await request("/sending")).body.waiting, 3);
  const r = await request("/sending/resume", "POST");
  assert.deepEqual(r.body, { resumed: true, notes: ["ok"] });
  assert.deepEqual(calls, [["ops-test@example.com", "prod"]]);
});

test("a refused resume comes back as its sentence and status", async (t) => {
  const request = await serve(t, {
    query: async () => ({ rows: [] }),
    sending: { status: async () => ({}), resume: async () => { const e = new Error("The main app on prod can't resume sending from here yet."); e.status = 409; throw e; } },
  });
  const r = await request("/sending/resume", "POST");
  assert.equal(r.status, 409);
  assert.match(r.body.error, /can't resume sending/);
});

test("ResumePitchSendingResponse decodes its flag and notes", () => {
  const bytes = Buffer.concat([Buffer.from([0x08, 0x01]), encodeFields({ 2: ["53 running sequences", "sending resumed"] })]);
  assert.deepEqual(decodeMessage(bytes, { 1: ["resumed", "bool"], 2: ["notes", ["string"]] }), { resumed: true, notes: ["53 running sequences", "sending resumed"] });
});
