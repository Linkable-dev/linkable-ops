import { Router } from "express";
import { summary, parsePeriod } from "../lib/brand-matching-numbers.js";

// Brand matching numbers (lib/brand-matching-numbers.js): the brief's eleven
// KPIs over the period the person picks. Read-only.
export function brandMatchingNumbersRoutes({ read = summary } = {}) {
  const router = Router();

  // GET /api/brand-matching-numbers?days=7|30|90
  router.get("/", async (req, res) => {
    try { res.json(await read({ days: parsePeriod(req.query.days) })); } catch (e) {
      console.error("[brand-matching-numbers]", e);
      res.status(500).json({ error: "The numbers could not be read. Try again in a moment." });
    }
  });

  return router;
}
