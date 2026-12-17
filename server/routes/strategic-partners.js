import { Router } from "express";
import {
  summary, listCandidates, saveSetting, enrolCandidates, rejectCandidate, runPipeline, readSettings, VIEWS,
} from "../lib/strategic-partners.js";
import { createPartnerInvite } from "../lib/pitchPartners.js";
import { placementNumbers, listPlacements, addPlacementPage } from "../lib/partner-placements.js";
import { listFeedback } from "../lib/partner-feedback.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Strategic partners (lib/strategic-partners.js): the people found, the ones
// waiting for a Send, the goals, and the two switches.
export function strategicPartnersRoutes({
  read = summary, list = listCandidates, save = saveSetting, enrol = enrolCandidates, reject = rejectCandidate,
  run = runPipeline, settings = readSettings, invite = createPartnerInvite,
  placed = placementNumbers, placements = listPlacements, addPage = addPlacementPage, feedback = listFeedback,
} = {}) {
  const router = Router();
  const answer = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) {
      if (!e.status) console.error("[strategic-partners]", e);
      res.status(e.status || 500).json({ error: e.status ? e.message : "That didn’t work. Try again in a moment." });
    }
  };

  // GET /api/strategic-partners
  router.get("/", answer(async () => {
    const out = await read();
    // Partners whose link was on one of their pages at the last look.
    out.placements = await placed().catch(() => null);
    return out;
  }));

  const page = (req) => ({
    limit: Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100),
    offset: Math.max(parseInt(req.query.offset) || 0, 0),
  });

  // GET /api/strategic-partners/placements?limit=&offset= - pages where a link is.
  router.get("/placements", answer((req) => placements(page(req))));

  // POST /api/strategic-partners/placements { email, url } - a page to watch.
  router.post("/placements", answer((req) => addPage({ email: req.body?.email, url: req.body?.url, admin: req.admin })));

  // GET /api/strategic-partners/feedback?category=&limit=&offset=
  router.get("/feedback", answer((req) => feedback({ category: String(req.query.category || ""), ...page(req) })));

  // GET /api/strategic-partners/candidates?view=qualified|enrolled|waiting|rejected&limit=&offset=
  router.get("/candidates", answer((req) => list({
    view: req.query.view in VIEWS ? req.query.view : "qualified",
    limit: Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100),
    offset: Math.max(parseInt(req.query.offset) || 0, 0),
  })));

  // POST /api/strategic-partners/settings { key, value }
  router.post("/settings", answer((req) => save(req.body?.key, req.body?.value, req.admin)));

  // POST /api/strategic-partners/candidates/send { ids } - a person's Send.
  router.post("/candidates/send", answer(async (req) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((id) => UUID.test(String(id))).slice(0, 40) : [];
    if (!ids.length) throw fail(400, "Choose who to write to.");
    const s = await settings();
    return enrol({ ids, dailyMost: s.partner_daily_new, admin: req.admin });
  }));

  // POST /api/strategic-partners/candidates/:id/reject
  router.post("/candidates/:id/reject", answer((req) => {
    if (!UUID.test(req.params.id)) throw fail(404, "That person doesn’t exist.");
    return reject(req.params.id, req.admin);
  }));

  // POST /api/strategic-partners/run - the hourly run, now.
  router.post("/run", answer(async () => {
    const out = await run();
    if (out.off) throw fail(409, "Turn on “Find and qualify partners” first.");
    return out;
  }));

  // POST /api/strategic-partners/invite { email, first_name } - an invitation
  // link made by hand, for a yes a person answered. On the database picked
  // in the header, so it can be tried on dev.
  router.post("/invite", answer((req) => invite({
    email: req.body?.email, firstName: req.body?.first_name, ref: "ops:by-hand",
    actor: req.admin?.email || "",
  }, req.dbTarget)));

  return router;
}
