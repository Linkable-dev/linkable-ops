// The Instagram DM page's routes for what happens after a brand answers
// (lib/instagram-dm-after.js): its private link, the steps after it signs up,
// the call, and "they said no". Registered on the prospecting router, before
// its catch-all POST /instagram/:handle.
import {
  makeInvite, markInviteSent, cancelInvite, writeStep, editStep, stepSent, skipStep, markCall, markDeclined,
  STEP_NAMES,
} from "../lib/instagram-dm-after.js";

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const answer = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) {
    if (!e.status) console.error("[instagram-dm-after]", e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "That didn’t work. Try again in a moment." });
  }
};

// The prospecting router is not behind the database-target middleware (its
// data is ops' own), so the header the page always sends is read here.
const targetOf = (req) => (String(req.dbTarget || req.headers?.["x-db-target"] || "prod").toLowerCase() === "dev" ? "dev" : "prod");
const handleOf = (req) => String(req.params.handle || "").toLowerCase();

export function registerInstagramAfterRoutes(router, lib = {}) {
  const on = { makeInvite, markInviteSent, cancelInvite, writeStep, editStep, stepSent, skipStep, markCall, markDeclined, ...lib };

  // POST /instagram/:handle/invite { action: make | sent | cancel }
  // The link is made on the database picked in the header, so it can be tried
  // on dev before the app's update is live in production.
  router.post("/instagram/:handle/invite", answer((req) => {
    const action = String(req.body?.action || "");
    if (action === "make") return on.makeInvite(handleOf(req), req.admin, { target: targetOf(req) });
    if (action === "sent") return on.markInviteSent(handleOf(req), req.admin);
    if (action === "cancel") return on.cancelInvite(handleOf(req), req.admin);
    throw fail(400, "Choose what to do with the link: make it, mark it sent or cancel it.");
  }));

  // POST /instagram/:handle/steps/:step { action: write | edit | sent | skip, text?, language? }
  router.post("/instagram/:handle/steps/:step", answer((req) => {
    const step = String(req.params.step || "");
    if (!STEP_NAMES.includes(step)) throw fail(404, "That step doesn’t exist.");
    const action = String(req.body?.action || "");
    if (action === "write") return on.writeStep(handleOf(req), step, req.admin, { language: req.body?.language });
    if (action === "edit") return on.editStep(handleOf(req), step, req.body?.text, req.admin);
    if (action === "sent") return on.stepSent(handleOf(req), step, req.admin);
    if (action === "skip") return on.skipStep(handleOf(req), step, req.admin);
    throw fail(400, "Choose what to do with the message: write it, save it, mark it sent or skip it.");
  }));

  // POST /instagram/:handle/call { mark: booked | none }
  router.post("/instagram/:handle/call", answer((req) => on.markCall(handleOf(req), String(req.body?.mark || ""), req.admin)));

  // POST /instagram/:handle/declined { on: true | false } - "They said no" and its undo.
  router.post("/instagram/:handle/declined", answer((req) => on.markDeclined(handleOf(req), req.body?.on !== false, req.admin)));
}
