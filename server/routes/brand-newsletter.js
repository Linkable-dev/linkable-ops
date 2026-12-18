import { Router } from "express";
import cors from "cors";
import {
  overview, saveSetting, editEdition, approveEdition, unapproveEdition, skipEdition, prepareEdition, sendTest,
  listSubscribers, removeSubscriber, listUpdates, saveUpdate, deleteUpdate, subscribe, unsubscribeNewsletter, publicUpdates,
} from "../lib/brand-newsletter.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const answer = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) {
    if (!e.status) console.error("[brand-newsletter]", e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "That didn’t work. Try again in a moment." });
  }
};

// The weekly Brand Newsletter (lib/brand-newsletter.js): this Thursday's
// edition, the people it goes to, the product updates behind "What's new",
// the numbers, and the switch.
export function brandNewsletterRoutes(lib = {}) {
  const on = {
    overview, saveSetting, editEdition, approveEdition, unapproveEdition, skipEdition, prepareEdition, sendTest,
    listSubscribers, removeSubscriber, listUpdates, saveUpdate, deleteUpdate, ...lib,
  };
  const router = Router();
  const edition = (req) => {
    if (!UUID.test(req.params.id)) throw fail(404, "That edition doesn’t exist.");
    return req.params.id;
  };

  // GET /api/brand-newsletter?as=unregistered|inactive|free|paying|former
  router.get("/", answer((req) => on.overview({ as: String(req.query.as || "unregistered") })));

  // POST /api/brand-newsletter/settings { key, value }
  router.post("/settings", answer((req) => on.saveSetting(req.body?.key, req.body?.value, req.admin)));

  // POST /api/brand-newsletter/editions/prepare - write Thursday's edition
  // now. Works with the switch off, so the team can read a draft before
  // turning anything on. It never sends.
  router.post("/editions/prepare", answer((req) => on.prepareEdition({ force: true, redraft: true, admin: req.admin })));

  // POST /api/brand-newsletter/editions/:id { subject, preview, intro, articles: [{slug, summary}], updates: [{id, summary}] }
  router.post("/editions/:id", answer((req) => on.editEdition(edition(req), req.body || {}, req.admin)));
  router.post("/editions/:id/approve", answer((req) => on.approveEdition(edition(req), req.admin)));
  router.post("/editions/:id/unapprove", answer((req) => on.unapproveEdition(edition(req), req.admin)));
  router.post("/editions/:id/skip", answer((req) => on.skipEdition(edition(req), req.admin)));
  // To the signed-in person's own address only.
  router.post("/editions/:id/test", answer((req) => on.sendTest(edition(req), { as: String(req.body?.as || "unregistered"), admin: req.admin })));

  // GET /api/brand-newsletter/subscribers?page=&status=&source=&q=
  router.get("/subscribers", answer((req) => on.listSubscribers({
    page: req.query.page, status: String(req.query.status || ""), source: String(req.query.source || ""), q: String(req.query.q || ""),
  })));
  router.post("/subscribers/:id/remove", answer((req) => {
    if (!UUID.test(req.params.id)) throw fail(404, "That person isn’t on the list.");
    return on.removeSubscriber(req.params.id, req.admin);
  }));

  // Product updates: what "What's new at Linkable" is made from.
  router.get("/updates", answer(() => on.listUpdates()));
  router.post("/updates", answer((req) => on.saveUpdate(null, req.body || {}, req.admin)));
  router.post("/updates/:id", answer((req) => {
    if (!UUID.test(req.params.id)) throw fail(404, "That update doesn’t exist.");
    return on.saveUpdate(req.params.id, req.body || {}, req.admin);
  }));
  router.post("/updates/:id/delete", answer((req) => {
    if (!UUID.test(req.params.id)) throw fail(404, "That update doesn’t exist.");
    return on.deleteUpdate(req.params.id);
  }));

  return router;
}

// The website's two addresses: the only pages allowed to post the sign-up form.
export const NEWSLETTER_ORIGINS = ["https://www.linkable.link", "https://linkable.link"];
export const newsletterCors = cors({ origin: NEWSLETTER_ORIGINS, methods: ["POST", "OPTIONS"] });
// The list of published product updates is public by definition, so any page
// may read it. This rule is for that one address and for reading only.
export const updatesFeedCors = cors({ origin: "*", methods: ["GET"] });

/** At most `max` sign-ups from one address on the internet in `windowMs`.
 *  Kept in memory, so it is per running copy of the server: enough to slow a
 *  script down, not a wall. */
export function rateLimiter({ max = 5, windowMs = 10 * 60_000 } = {}) {
  const seen = new Map();
  return (key, now = Date.now()) => {
    if (seen.size > 5000) for (const [k, v] of seen) if (now - v.from > windowMs) seen.delete(k);
    const hit = seen.get(key);
    if (!hit || now - hit.from > windowMs) { seen.set(key, { from: now, n: 1 }); return true; }
    hit.n += 1;
    return hit.n <= max;
  };
}

// What anybody can reach, mounted at /api/newsletter: the website's sign-up
// form, the unsubscribe link in every edition and the published product
// updates the website's What's new page is made from.
export function brandNewsletterPublicRoutes({ join = subscribe, leave = unsubscribeNewsletter, allow = rateLimiter(), feed = publicUpdates } = {}) {
  const router = Router();

  // GET /api/newsletter/updates -> { updates: [{ id, title, summary, url, published_on, anchor }] }
  // Published updates only, newest first. The website reads it when it rebuilds.
  router.get("/updates", updatesFeedCors, async (_req, res) => {
    try {
      const { updates } = await feed();
      res.set("Cache-Control", "public, max-age=300").json({ updates });
    } catch (e) {
      console.error("[brand-newsletter] updates feed failed:", e);
      res.status(500).json({ error: "The product updates can’t be read just now. Try again in a moment." });
    }
  });

  // POST /api/newsletter/subscribe { email, page, company }
  // `company` is a field no person sees; a robot that fills it gets a thank
  // you and nothing else.
  router.post("/subscribe", async (req, res) => {
    const ip = String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim() || "unknown";
    if (!allow(ip)) return res.status(429).json({ error: "That’s a lot of sign-ups from one place. Try again in a few minutes." });
    try {
      const out = await join({ email: req.body?.email, page: req.body?.page, company: req.body?.company });
      res.json({ ok: true, message: out.message });
    } catch (e) {
      if (!e.status) console.error("[brand-newsletter] subscribe failed:", e);
      res.status(e.status || 500).json({ error: e.status ? e.message : "We couldn’t sign you up just now. Try again in a moment." });
    }
  });

  // The unsubscribe link. A mail program's one-click button (POST) stops the
  // newsletter at once. A person opening the link (GET) gets a page with one
  // button: mail security scanners open every link in an email, and a link
  // that acted on GET would unsubscribe readers who never asked.
  const page = (body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Linkable newsletter</title></head>
<body style="margin:0;background:#f6f6f4;font-family:-apple-system,system-ui,'Segoe UI',sans-serif;color:#0a0a0a;">
<div style="max-width:420px;margin:12vh auto;padding:32px;background:#fff;border-radius:16px;text-align:center;">
<p style="font-size:22px;font-weight:700;margin:0 0 16px;">linkable.</p>${body}</div></body></html>`;
  const done = '<p style="font-size:16px;line-height:1.5;margin:0;">You’re unsubscribed from the Linkable newsletter.</p>';

  router.get("/unsubscribe", (req, res) => {
    const token = /^[a-f0-9]{32}$/.test(String(req.query.t || "")) ? req.query.t : "";
    res.type("html").send(page(`<p style="font-size:16px;line-height:1.5;margin:0 0 20px;">Stop receiving the weekly Linkable newsletter?</p>
<form method="post" action="/api/newsletter/unsubscribe?t=${token}"><button type="submit"
style="font:inherit;font-weight:600;padding:12px 22px;border:0;border-radius:999px;background:#0a0a0a;color:#fff;cursor:pointer;">Unsubscribe</button></form>`));
  });

  router.post("/unsubscribe", async (req, res) => {
    try {
      await leave(req.query.t);
    } catch (err) {
      console.error("newsletter unsubscribe failed:", err.message);
    }
    // The same answer for a known link and an unknown one.
    if (String(req.headers.accept || "").includes("text/html")) return res.type("html").send(page(done));
    res.type("text/plain").send("You’re unsubscribed from the Linkable newsletter.");
  });

  return router;
}
