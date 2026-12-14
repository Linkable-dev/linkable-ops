import { Router } from "express";
import { helpBotQuestions, helpBotSummary } from "../lib/helpBot.js";

// Help bot: usage, cost and unanswered questions of the main app's help
// bubble (lib/helpBot.js), on the database picked in the header.
export function helpBotRoutes({ summary = helpBotSummary, questions = helpBotQuestions } = {}) {
  const router = Router();
  const run = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) {
      console.error("[help-bot]", e);
      res.status(e.status || 500).json({ error: "We couldn't read the help bot's numbers just now." });
    }
  };

  // GET /api/help-bot/summary?days=30
  router.get("/summary", run((req) => summary(req.dbTarget, { days: req.query.days })));

  // GET /api/help-bot/questions?filter=unanswered&role=brand&days=30&page=1&pageSize=25
  router.get("/questions", run((req) => questions(req.dbTarget, {
    filter: req.query.filter, role: req.query.role, days: req.query.days,
    page: req.query.page, pageSize: req.query.pageSize,
  })));

  return router;
}
