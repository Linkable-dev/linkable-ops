// Cron routes — protected by CRON_SECRET, no admin auth.
// Vercel Cron hits these on a schedule (configured in vercel.json).
//
// Auth: caller must send `Authorization: Bearer ${CRON_SECRET}` OR
//       `?secret=${CRON_SECRET}`. Vercel's cron sends a special header
//       `x-vercel-cron` plus that bearer token. Only the bearer is accepted:
//       a header on its own proves nothing, since anyone can send one.

import crypto from "node:crypto";
import { Router } from "express";
import { sendDueScheduled } from "../automation/conversation-runner.js";
import { processFollowUps } from "../automation/conversation-followup.js";
import { runDailyOutbound } from "../automation/run-daily-200.js";
import { runDailyInfluencer } from "../automation/run-daily-influencer.js";
import { processOneRunTick, autoTopUpDiscovery } from "../automation/lead-discovery.js";
import { getDefaultTeamId } from "../automation/conversation-state.js";
import { supabase } from "../lib/supabase.js";
import { tickDueAgents } from "../lib/outbound-agent.js";
import { generatePost, triggerSiteRebuild, edgeEnabled, generateViaEdge } from "../lib/blog-writer.js";
import { refreshConversions } from "../lib/outbound-attribution.js";
import { loadBrandFacts, scoreBrand, snapshotHealth } from "../lib/brand-health.js";
import { enforceInboxHealth } from "../lib/deliverability.js";
import { sendMorningBrief } from "../lib/morning-brief.js";
import { loadRules, selectTargets } from "../lib/auto-nudge.js";
import { buildAlerts, loadDismissals, sendBrandNudge } from "./insights.js";
import { draftAllMissing, draftForToday } from "../lib/instagram-dm-queue.js";
import { runAfter as runInstagramDmAfter } from "../lib/instagram-dm-after.js";
import { refreshInstagramToken } from "../lib/instagram-graph.js";
import { classifyMissing } from "../lib/lead-classifier.js";
import { refreshBalance } from "../lib/gtm-balance.js";
import { readSettings as readTeamSettings } from "../lib/instagram-dm-queue.js";
import { sendDue as sendDirectOutreach, trackOutcomes, claimRound, PARTNER_LANE, ACQUISITION_LANE } from "../lib/direct-outreach.js";
import { runPipeline as runCreatorAcquisition } from "../lib/creator-acquisition.js";
import { runFinder as runBrandAcquisition, sendRound as sendBrandAcquisition } from "../lib/brand-acquisition.js";
import { prepareEdition as prepareNewsletter, sendApproved as sendNewsletter } from "../lib/brand-newsletter.js";
import { findFounders, moveToFounders, founderHolds } from "../lib/founder-address.js";
import { collectNames, submitNames } from "../lib/founder-names.js";
import { answerPending } from "../lib/outreach-answers.js";
import { runPipeline as runStrategicPartners, holds as partnerHolds } from "../lib/strategic-partners.js";
import { researchWeb, addressWebCandidates } from "../lib/partner-web.js";
import { checkPlacements } from "../lib/partner-placements.js";
import { sortPending as sortPartnerFeedback } from "../lib/partner-feedback.js";

// Decides whether a campaign's per-campaign schedule says "fire now". Returns
// null if not due, or { cap } for the per-invocation cap when due.
//   schedule.cadence: "off" | "daily" | "hourly_business"
//   schedule.timezone: IANA tz (e.g. "Europe/London")
//   schedule.start_hour: 0-23 (for daily, the firing hour; for hourly, window start)
//   schedule.end_hour: 0-23 (hourly only — inclusive window end)
//   schedule.weekdays_only: boolean
function scheduleDecision(schedule, dailyCap, now = new Date()) {
  if (!schedule || schedule.cadence === "off") return null;
  const tz = schedule.timezone || "UTC";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hour: "numeric", weekday: "short", hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour").value);
  const weekday = parts.find((p) => p.type === "weekday").value;
  if (schedule.weekdays_only !== false && (weekday === "Sat" || weekday === "Sun")) return null;

  const startHour = Number.isFinite(schedule.start_hour) ? schedule.start_hour : 9;
  const endHour = Number.isFinite(schedule.end_hour) ? schedule.end_hour : 17;

  if (schedule.cadence === "daily") {
    // Fire once per day at the configured hour. The orchestrator's own
    // todaySentCount check stops further sends if the cap was already hit.
    if (hour === startHour) return { cap: dailyCap || null };
    return null;
  }
  if (schedule.cadence === "hourly_business") {
    if (hour >= startHour && hour <= endHour) {
      const windowHours = Math.max(1, endHour - startHour + 1);
      return { cap: Math.max(1, Math.ceil((dailyCap || 0) / windowHours)) };
    }
    return null;
  }
  return null;
}

// These endpoints send email, write articles and spend money, so they fail
// closed. The x-vercel-cron header used to be accepted on its own, but any
// caller can set a header, which left every cron route open to the internet.
// Vercel adds `Authorization: Bearer $CRON_SECRET` to its own cron requests
// whenever that variable exists, so the secret alone is enough to let the real
// scheduler through.
function checkCronAuth(req) {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    console.error("CRON_SECRET is not set; refusing every cron request");
    return false;
  }
  const bearer = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  // ?secret= stays for hitting a job by hand; a URL is a poor place for a
  // secret, so prefer the header.
  return safeEqual(bearer, expected) || safeEqual(req.query.secret, expected);
}

// Constant time, so a wrong guess takes as long as a right one.
function safeEqual(given, expected) {
  if (typeof given !== "string" || given.length === 0) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function cronRoutes() {
  const router = Router();

  // Health probe Vercel can hit to verify the cron is reachable.
  router.get("/ping", (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    res.json({ ok: true, ts: new Date().toISOString() });
  });

  // Daily blog article for www.linkable.link: writes one AI article from the
  // topic backlog, publishes it and asks the landing-page repo to re-render.
  //   ?draft=1  — save as draft instead of publishing
  // The one push in an otherwise pull-only console. ?dry=1 renders it without
  // sending, which is how you check the wording.
  router.get("/morning-brief", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      res.json(await sendMorningBrief({ dryRun }));
    } catch (err) {
      console.error("/cron/morning-brief error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Chases the brands whose alert kinds have been switched on. Everything is
  // off until somebody enables it, so on a fresh install this sends nothing.
  // ?dry=1 shows exactly who would be written to.
  router.get("/auto-nudge", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      const rules = await loadRules();
      if (!rules.some((r) => r.auto)) {
        return res.json({ enabled: [], targets: 0, sent: 0, note: "no alert kind is set to chase automatically" });
      }
      const [alerts, dismissals] = await Promise.all([buildAlerts(), loadDismissals("prod")]);
      const targets = selectTargets({ alerts, dismissals, rules });

      const sent = [];
      for (const t of targets) {
        if (dryRun) { sent.push({ to: t.brand.email, covers: t.alerts.length, dryRun: true }); continue; }
        try {
          const r = await sendBrandNudge({ alerts: t.alerts, sender: { name: "Luca" }, adminEmail: "auto-nudge" });
          sent.push({ to: r.to, covers: t.alerts.length });
        } catch (e) {
          sent.push({ to: t.brand.email, error: e.message });
        }
      }
      res.json({ enabled: rules.filter((r) => r.auto).map((r) => r.kind), targets: targets.length, sent, dryRun });
    } catch (err) {
      console.error("/cron/auto-nudge error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Writes the Instagram DMs today's target still needs (the board: 50 a
  // day), after the prospector's 9am run has added the day's brands, and no
  // more than that: a long queue used to be written whole. Sonnet, about
  // $0.004 a message, so a day of 50 first DMs is about $0.20, and as much
  // again at most for their follow-ups.
  router.get("/instagram-drafts", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      // Classify first, so no message is written for an agency; then first
      // messages, then follow-ups for DMs unanswered for five days. Budgets
      // add up to under the sixty seconds a serverless function gets.
      // The replies token is renewed here too, once a week (instagram-graph.js).
      const token = await refreshInstagramToken().catch((e) => ({ error: e.message }));
      const classified = await classifyMissing({ limit: 40 }).catch((e) => ({ error: e.message }));
      const drafted = await draftForToday({ budgetMs: 28_000 });
      const followUps = await draftAllMissing({ budgetMs: 12_000, followUp: true });
      res.json({ token, classified, drafted, followUps });
    } catch (err) {
      console.error("/cron/instagram-drafts error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // After a brand answers a DM (lib/instagram-dm-after.js): how far its
  // private link got, who signed up and what they did since, which step is
  // due, and a few of the missing messages written for a person to send.
  // Nothing is ever sent to a brand from here. Does nothing while both
  // `dm_private_invites` and `dm_after_signup` are off. ?dry=1 lists what it
  // would do, asks Claude nothing and writes nothing.
  router.get("/instagram-dm-after", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      res.json(await runInstagramDmAfter({ dryRun }));
    } catch (err) {
      console.error("/cron/instagram-dm-after error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Creators against live campaigns, once a day, kept where the prospector's
  // worker reads it: it decides whether automatic brand emails run (lib/gtm-balance.js).
  router.get("/gtm-balance", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      res.json(await refreshBalance());
    } catch (err) {
      console.error("/cron/gtm-balance error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Founder addresses (lib/founder-address.js): guess and check the founder's
  // own address for brands written to at a shop inbox, then move them. Its
  // own run, 20 minutes before each send round: the checks are slow and the
  // send round has the whole function time to itself.
  router.get("/founder-addresses", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const settings = await readTeamSettings();
      if (settings.founder_lookup === false) return res.json({ off: true });
      // Names found on the web since the last run (a batch, founder-names.js),
      // before the address check so it can use them.
      const named = settings.founder_name_search === false ? { off: true }
        : await collectNames().catch((e) => ({ error: e.message }));
      const found = await findFounders({ checks: Math.min(parseInt(req.query.checks) || 12, 20) });
      const moved = await moveToFounders({ dryRun: req.query.dry === "1" });
      // The next brands nobody could name, sent to be looked up.
      const searching = settings.founder_name_search === false || req.query.dry === "1" ? { off: true }
        : await submitNames().catch((e) => ({ error: e.message }));
      res.json({ named, found, moved, searching });
    } catch (err) {
      console.error("/cron/founder-addresses error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Strategic partners (lib/strategic-partners.js): find, read and judge the
  // next few people, and hand over the qualified ones when that is on. Does
  // nothing while the team's switch `partner_pipeline` is off.
  router.get("/strategic-partners", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      res.json(await runStrategicPartners());
    } catch (err) {
      console.error("/cron/strategic-partners error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Automated creator outreach, pillar 2 (lib/creator-acquisition.js): find,
  // read and judge the next creators, and hand over the qualified ones when
  // that is on. Does nothing while `acquisition_pipeline` is off.
  router.get("/creator-acquisition", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      res.json(await runCreatorAcquisition());
    } catch (err) {
      console.error("/cron/creator-acquisition error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Its own rounds of the sender (ACQUISITION_LANE in lib/direct-outreach.js).
  // ?dry=1 lists and sends nothing.
  router.get("/creator-acquisition-outreach", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const settings = await readTeamSettings();
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      const paused = settings.direct_send_paused === true;
      const mine = dryRun || paused || req.query.force === "1" || await claimRound(new Date(), ACQUISITION_LANE);
      const result = mine
        ? await sendDirectOutreach({ dryRun, paused, lane: "acquisition", limit: 40 })
        : { due: 0, sent: 0, already_ran: true };
      res.json(result);
    } catch (err) {
      console.error("/cron/creator-acquisition-outreach error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // The Brand Acquisition Sequence (lib/brand-acquisition.js): find the
  // brands creators pitched that may start, analyse a few and enrol them.
  // Does nothing while `brand_acquisition` is off. ?dry=1 lists who would
  // start and why the others would not, asks Claude nothing and writes nothing.
  router.get("/brand-acquisition", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      res.json(await runBrandAcquisition({ dryRun }));
    } catch (err) {
      console.error("/cron/brand-acquisition error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Its own rounds of the sender (BRAND_ACQUISITION_LANE in
  // lib/direct-outreach.js), after a look at every brand that is due: one
  // that registered stops, one a creator is writing to again waits. Nothing
  // leaves while either of its switches is off. ?dry=1 lists and sends nothing.
  router.get("/brand-acquisition-outreach", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const settings = await readTeamSettings();
      res.json(await sendBrandAcquisition({
        dryRun: req.query.dry === "1" || req.query.dry === "true",
        paused: settings.direct_send_paused === true,
        force: req.query.force === "1",
      }));
    } catch (err) {
      console.error("/cron/brand-acquisition-outreach error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // The weekly Brand Newsletter (lib/brand-newsletter.js). Tuesday morning:
  // the list is brought up to date and Thursday's edition is written for a
  // person to approve. Wednesday and Thursday the same call only brings the
  // list up to date. Does nothing while `brand_newsletter` is off. It never
  // sends. ?dry=1 says what it would do and writes nothing.
  router.get("/brand-newsletter-prepare", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      res.json(await prepareNewsletter({ dryRun }));
    } catch (err) {
      console.error("/cron/brand-newsletter-prepare error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Thursdays, every five minutes: the approved edition, a batch at a time.
  // Nothing leaves unless the switch is on and a person approved the edition.
  // ?dry=1 lists who would get it and sends nothing.
  router.get("/brand-newsletter-send", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      res.json(await sendNewsletter({ dryRun }));
    } catch (err) {
      console.error("/cron/brand-newsletter-send error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // The rest of the partner work. Once a day, behind its own switch, a web
  // search for communities, courses and newsletters: it can take most of the
  // minute, so the run that does it does nothing else. Every other run: the
  // pages partners put their link on (free), feedback that was kept but not
  // sorted, and addresses for the people the web search found.
  router.get("/partner-extras", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    const started = Date.now();
    const out = {};
    const part = (fn) => fn().catch((e) => ({ error: String(e.message).slice(0, 200) }));
    // Each part stops starting new work at its time, so the slowest last
    // item (three page reads and an address check) still ends inside a minute.
    out.placements = await part(() => checkPlacements({ until: started + 10_000 }));
    out.feedback = await part(() => sortPartnerFeedback({ until: started + 16_000 }));
    out.addresses = await part(() => addressWebCandidates({ until: started + 20_000 }));
    res.json(out);
  });

  // Web research in a slot of its own: one look takes most of a minute.
  router.get("/partner-research", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      res.json(await researchWeb());
    } catch (e) {
      res.status(500).json({ error: String(e.message).slice(0, 200) });
    }
  });

  // The addresses of the people web research found, in a slot of their own:
  // on the hours research runs, /partner-extras has no time left for them.
  // Each person is at most three page reads and one address check, so new
  // ones stop being started with time to finish inside the minute.
  router.get("/partner-addresses", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      res.json(await addressWebCandidates({ limit: 10, until: Date.now() + 22_000 }));
    } catch (e) {
      res.status(500).json({ error: String(e.message).slice(0, 200) });
    }
  });

  // The strategic partners' own rounds of the sender, between the others
  // (PARTNER_LANE in lib/direct-outreach.js). ?dry=1 lists and sends nothing.
  router.get("/partner-outreach", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const settings = await readTeamSettings();
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      const paused = settings.direct_send_paused === true;
      const mine = dryRun || paused || req.query.force === "1" || await claimRound(new Date(), PARTNER_LANE);
      // An email whose three brands are not written yet waits for a later round.
      const wait = mine && !paused ? await partnerHolds().catch(() => new Set()) : new Set();
      const result = mine
        ? await sendDirectOutreach({ dryRun, paused, wait, lane: "partner", limit: 40 })
        : { due: 0, sent: 0, already_ran: true };
      res.json(result);
    } catch (err) {
      console.error("/cron/partner-outreach error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Our own sender (lib/direct-outreach.js): the next step for everyone in
  // prospector_outbox who is due one. Several times a working day, so a day's
  // emails are spread out rather than sent in one burst. ?dry=1 lists what
  // would go and sends nothing.
  router.get("/direct-outreach", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const settings = await readTeamSettings();
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      const paused = settings.direct_send_paused === true;
      // Each round is started by the database's timer on the minute and, as
      // a backup, by Vercel's, which can be an hour late. Whichever comes
      // second sends nothing. ?force=1 runs it regardless.
      const mine = dryRun || paused || req.query.force === "1" || await claimRound();
      // Founders found since the last round get the brand email in place of
      // the shop inbox, and first emails still waiting for a look are held.
      let founders = null;
      let hold = new Set();
      if (mine && !paused && settings.founder_lookup !== false) {
        founders = await moveToFounders({ dryRun }).catch((e) => ({ error: e.message }));
        hold = await founderHolds().catch(() => new Set());
      }
      const result = mine
        ? await sendDirectOutreach({ dryRun, paused, hold, limit: Math.min(parseInt(req.query.limit) || 40, 40) })
        : { due: 0, sent: 0, already_ran: true };
      if (founders) result.founders = founders;
      // Who joined Linkable since we wrote to them. A read of the product
      // database; it never holds up or fails the send.
      result.outcomes = await trackOutcomes().catch((e) => ({ error: e.message }));
      // Replies that were recorded but never dealt with.
      if (settings.reply_auto === true && req.query.dry !== "1") {
        result.answers = await answerPending({ limit: 3 }).catch((e) => ({ error: e.message }));
      }
      res.json(result);
    } catch (err) {
      console.error("/cron/direct-outreach error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.get("/blog-daily", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const publish = !(req.query.draft === "1" || req.query.draft === "true");
      // Generation lives on Supabase when it is configured; this request only
      // starts it, which comfortably fits the Vercel function limit.
      if (edgeEnabled()) return res.json(await generateViaEdge({ publish, createdBy: "cron" }));
      const post = await generatePost({ publish, createdBy: "cron" });
      const rebuild = publish ? await triggerSiteRebuild(`daily article ${post.slug}`).catch((e) => ({ triggered: false, note: e.message })) : null;
      res.json({ ok: true, slug: post.slug, title: post.title, status: post.status, cost_usd: post.generation?.cost_usd, valid: post.generation?.valid, rebuild });
    } catch (err) {
      console.error("/cron/blog-daily error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Vercel Cron hits GET by default.
  router.get("/run-due", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const limit = Math.min(parseInt(req.query.limit) || 50, 200);
      const result = await sendDueScheduled({ limit });
      res.json(result);
    } catch (err) {
      console.error("/cron/run-due error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.get("/follow-ups", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const limit = Math.min(parseInt(req.query.limit) || 50, 200);
      const result = await processFollowUps({ limit });
      res.json(result);
    } catch (err) {
      console.error("/cron/follow-ups error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Daily-200 outbound orchestrator. Cron hits this hourly during business
  // hours; each invocation drains a small batch (default cap=30) so the
  // function fits under Vercel's serverless timeout. The orchestrator's own
  // daily-cap check stops further sends once the campaign's daily_cap is hit.
  //
  // Query params:
  //   ?cap=30             — per-invocation cap (default 30)
  //   ?campaign=<uuid>    — explicit campaign id (else picks most-recent active daily-200)
  //   ?dry=1              — log only, no sends
  // The GTM agents' own clock. Each one decides whether it acts today from its
  // goal and its budget, so this fires often and usually does nothing — which
  // is the point: the old daily job sent its two hundred whether or not the
  // campaign had already done what it was for.
  router.get("/outbound-agents", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const lines = [];
      const results = await tickDueAgents({
        dryRun: req.query.dry === "1",
        log: (s) => lines.push(String(s)),
      });
      res.json({ ticked: results.length, results, log: lines.slice(-100) });
    } catch (err) {
      console.error("/cron/outbound-agents error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  router.get("/run-daily-outbound", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      const lines = [];
      const log = (s) => lines.push(s);

      // Pick the orchestrator for a campaign by its audience_type. Brand
      // and influencer campaigns share the cron + scheduling layer but
      // dispatch to different runners (different prospect pools, scoring,
      // template defaults).
      const runnerFor = (campaign) =>
        campaign.audience_type === "influencer" ? runDailyInfluencer : runDailyOutbound;

      // Explicit-campaign mode: caller knows what to run. Used by the CLI and
      // for one-off triggers from the UI.
      if (req.query.campaign) {
        const cap = Math.min(parseInt(req.query.cap) || 30, 200);
        const { data: c } = await supabase
          .from("email_campaigns")
          .select("id,audience_type")
          .eq("id", req.query.campaign)
          .maybeSingle();
        const runner = runnerFor(c || {});
        const result = await runner({ cap, campaignId: req.query.campaign, dryRun, log });
        return res.json({ ...result, log: lines });
      }

      // Deliverability brake FIRST, so a burning inbox is out of the pool
      // before this tick picks senders — checking afterwards would still let
      // it send today's batch.
      let deliverability = null;
      try {
        deliverability = await enforceInboxHealth({ dryRun });
        for (const p2 of deliverability.paused) log(`[deliverability] paused ${p2.email}: ${p2.reason}`);
      } catch (e) {
        log(`[deliverability] check skipped: ${e.message}`);
      }

      // Auto mode (default for the cron tick): walk every active campaign,
      // ask its schedule whether it should fire right now, and run the ones
      // that say yes. Returns a per-campaign breakdown.
      const { data: campaigns, error } = await supabase
        .from("email_campaigns")
        .select("id,name,daily_cap,config,status,audience_type")
        .eq("status", "active");
      if (error) throw new Error(error.message);

      const now = new Date();
      const results = [];
      for (const c of campaigns || []) {
        const decision = scheduleDecision(c.config?.schedule, c.daily_cap || 200, now);
        if (!decision) continue;
        log(`[scheduler] firing ${c.name} (${c.id}, audience=${c.audience_type || "brand"}) cap=${decision.cap}`);
        try {
          const runner = runnerFor(c);
          const r = await runner({ cap: decision.cap, campaignId: c.id, dryRun, log });
          results.push({ campaign_id: c.id, name: c.name, ...r });
        } catch (e) {
          results.push({ campaign_id: c.id, name: c.name, error: e.message });
        }
      }
      if (results.length === 0) log("[scheduler] no campaigns due to fire this tick");

      // Refresh the send → signup → revenue join on the same tick. It is a
      // read of both databases and a small rewrite, and it never blocks the
      // send: a failure here is logged, not raised.
      let attribution = null;
      if (!dryRun) {
        try {
          attribution = await refreshConversions("prod");
          log(`[attribution] ${attribution.matched} matched, ${attribution.attributed} attributed to outbound`);
        } catch (e) {
          log(`[attribution] skipped: ${e.message}`);
        }
      }

      // ...and the agents, on the back of the same run. They have their own
      // clock and mostly decide to do nothing, so this costs a query — and it
      // means the agents need no cron entry of their own, which is what broke
      // the deployment when they had one.
      let agents = [];
      try {
        agents = await tickDueAgents({ dryRun, log });
      } catch (agentErr) {
        log(`[agents] ${agentErr.message}`);
      }
      lines.push(`[agents] ticked ${agents.length}`);

      res.json({ tick: now.toISOString(), fired: results.length, results, deliverability, attribution, log: lines });
    } catch (err) {
      console.error("/cron/run-daily-outbound error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Auto top-up: walks every active campaign, queues a discovery run when its
  // uncontacted in-band pool drops below `threshold` (default 50, batch 200).
  // Idempotent — skips campaigns with a pending/running run from the last hour.
  // Designed for a daily cron tick.
  //
  // Query params: ?threshold=50&batch=200&dry=1
  router.get("/auto-discover", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const teamId = await getDefaultTeamId();
      const threshold = Math.max(parseInt(req.query.threshold) || 50, 0);
      const batch = Math.min(Math.max(parseInt(req.query.batch) || 200, 10), 500);
      const dryRun = req.query.dry === "1" || req.query.dry === "true";
      const discovery = await autoTopUpDiscovery({ teamId, threshold, batch, dryRun });

      // Record today's brand health scores while we are here. Tomorrow's radar
      // needs yesterday's numbers to show a direction, and a falling score is
      // the signal — the level alone says much less. Never blocks discovery.
      let health = null;
      if (!dryRun) {
        try {
          const facts = await loadBrandFacts();
          health = await snapshotHealth(facts.map((b) => ({
            user_id: b.user_id,
            score: scoreBrand(b).score,
            paying: /^shopify_[0-9]+/.test(b.account_id || "") && !b.sub_test,
          })));
        } catch (e) {
          console.warn("[cron/auto-discover] health snapshot skipped:", e.message);
          health = { error: e.message };
        }
      }

      res.json({ discovery, health });
    } catch (err) {
      console.error("/cron/auto-discover error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Lead-discovery worker tick. Each invocation processes one pending or
  // already-running discovery run for ~50 seconds, then yields. Vercel Cron
  // hits this every minute; the run resumes from its persisted cursor.
  router.get("/process-discovery", async (req, res) => {
    if (!checkCronAuth(req)) return res.status(401).json({ error: "unauthorized" });
    try {
      const deadlineMs = Math.min(parseInt(req.query.deadlineMs) || 50_000, 55_000);
      const result = await processOneRunTick({ deadlineMs });
      res.json(result);
    } catch (err) {
      console.error("/cron/process-discovery error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}
