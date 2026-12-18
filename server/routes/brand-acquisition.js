import { Router } from "express";
import {
  overview, saveSetting, listBrands, previewBrand, skipBrand, bookedCall, runFinder,
} from "../lib/brand-acquisition.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const answer = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) {
    if (!e.status) console.error("[brand-acquisition]", e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "That didn’t work. Try again in a moment." });
  }
};

// The Brand Acquisition Sequence (lib/brand-acquisition.js): the brands
// creators pitched, the six emails each one gets, the numbers, and the
// switches.
export function brandAcquisitionRoutes(lib = {}) {
  const on = { overview, saveSetting, listBrands, previewBrand, skipBrand, bookedCall, runFinder, ...lib };
  const router = Router();
  const brand = (req) => {
    if (!UUID.test(req.params.id)) throw fail(404, "That brand isn’t on the list.");
    return req.params.id;
  };

  // GET /api/brand-acquisition
  router.get("/", answer(() => on.overview()));

  // POST /api/brand-acquisition/settings { key, value }
  router.post("/settings", answer((req) => on.saveSetting(req.body?.key, req.body?.value, req.admin)));

  // GET /api/brand-acquisition/brands?page=&status=&q=
  router.get("/brands", answer((req) => on.listBrands({
    page: req.query.page, status: String(req.query.status || ""), q: String(req.query.q || ""),
  })));

  // GET /api/brand-acquisition/brands/:id/preview - the six emails as they would be sent.
  router.get("/brands/:id/preview", answer((req) => on.previewBrand(brand(req))));

  // POST /api/brand-acquisition/brands/:id/skip - never write to this brand.
  router.post("/brands/:id/skip", answer((req) => on.skipBrand(brand(req), req.admin)));

  // POST /api/brand-acquisition/brands/:id/booked - they booked a call.
  router.post("/brands/:id/booked", answer((req) => on.bookedCall(brand(req), req.admin)));

  // POST /api/brand-acquisition/run[?dry=1] - the finder, now. With dry=1 it
  // lists who would start and why the others would not, and changes nothing.
  router.post("/run", answer(async (req) => {
    const dryRun = req.query.dry === "1" || req.query.dry === "true";
    const out = await on.runFinder({ dryRun });
    if (out.off) throw fail(409, "Turn on “Find and prepare brands” first.");
    return out;
  }));

  return router;
}
