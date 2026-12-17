import { Router } from "express";
import {
  summary, listCandidates, saveSetting, enrolCandidates, rejectCandidate, runPipeline, readSettings, VIEWS,
} from "../lib/creator-acquisition.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Automated creator outreach (lib/creator-acquisition.js): the creators
// found, the ones waiting for a Send, the brief's numbers, and the switches.
export function creatorAcquisitionRoutes({
  read = summary, list = listCandidates, save = saveSetting, enrol = enrolCandidates, reject = rejectCandidate,
  run = runPipeline, settings = readSettings,
} = {}) {
  const router = Router();
  const answer = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) {
      if (!e.status) console.error("[creator-acquisition]", e);
      res.status(e.status || 500).json({ error: e.status ? e.message : "That didn’t work. Try again in a moment." });
    }
  };

  // GET /api/creator-acquisition
  router.get("/", answer(() => read()));

  // GET /api/creator-acquisition/candidates?view=qualified|enrolled|waiting|rejected&limit=&offset=
  router.get("/candidates", answer((req) => list({
    view: req.query.view in VIEWS ? req.query.view : "qualified",
    limit: Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100),
    offset: Math.max(parseInt(req.query.offset) || 0, 0),
  })));

  // POST /api/creator-acquisition/settings { key, value }
  router.post("/settings", answer((req) => save(req.body?.key, req.body?.value, req.admin)));

  // POST /api/creator-acquisition/candidates/send { ids } - a person's Send.
  router.post("/candidates/send", answer(async (req) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((id) => UUID.test(String(id))).slice(0, 40) : [];
    if (!ids.length) throw fail(400, "Choose who to write to.");
    return enrol({ ids, settings: await settings(), admin: req.admin });
  }));

  // POST /api/creator-acquisition/candidates/:id/reject
  router.post("/candidates/:id/reject", answer((req) => {
    if (!UUID.test(req.params.id)) throw fail(404, "That person doesn’t exist.");
    return reject(req.params.id, req.admin);
  }));

  // POST /api/creator-acquisition/run - the half-hourly run, now.
  router.post("/run", answer(async () => {
    const out = await run();
    if (out.off) throw fail(409, "Turn on “Find and qualify creators” first.");
    return out;
  }));

  return router;
}
