import { Router } from "express";
import { cloudSqlQuery } from "../lib/cloudsql.js";
import { signedUrl } from "../lib/gcs.js";
import { parseColumnFilters, filterConditions, orderBySql, textFilter, numberFilter, dateFilter } from "../lib/tableQuery.js";

// Pitch brands: the external brands creators can pitch from Discover.
//
// An admin adds one by typing its Instagram handle or store address. This
// route only writes the request (pitch_brand_requests); service-grpc picks it
// up within ten seconds and does the reading — the store, its logo, products,
// contact email, signals and follower counts (RunPitchBrandRequests in
// service-grpc/services/pitch_brand_requests.go). The page polls the request
// until it says added, updated or failed.
//
// Pitch has not reached production yet, so on prod these tables do not exist:
// reads answer available:false and writes 409, never a 500.

const UNDEFINED = new Set(["42P01", "42703"]);
const notPromoted = (e) => UNDEFINED.has(e?.code);
const notHere = (target) => `Pitch isn't on ${target === "dev" ? "dev" : "prod"} yet, so brands can only be added on dev for now.`;
const ND = "deleted = '-infinity'";

// The brand categories service-grpc accepts (nicheLabels there), as labels.
export const CATEGORIES = {
  BEAUTY_SKINCARE: "Beauty & Skincare",
  FASHION_ACCESSORIES: "Fashion & Accessories",
  HEALTH_WELLNESS: "Health & Wellness",
  FITNESS_SPORTS: "Fitness & Sports",
  FOOD_BEVERAGE: "Food & Beverage",
  HOME_LIVING: "Home & Living",
  PETS: "Pets",
  BABY_PARENTING: "Baby & Parenting",
  TECHNOLOGY: "Technology",
  TRAVEL: "Travel",
  OUTDOOR_ADVENTURE: "Outdoor & Adventure",
  LUXURY: "Luxury",
  GAMING: "Gaming",
  ENTERTAINMENT: "Entertainment",
  ART_DESIGN: "Art & Design",
  DIY_CRAFTS: "DIY & Crafts",
  EDUCATION: "Education",
  FINANCE: "Finance",
  SUSTAINABILITY_ECO: "Sustainability & Eco-Friendly",
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HANDLE = /^[a-z0-9._]{2,30}$/;
const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ""));
const LINKABLE_READ_ONLY = "This brand is on Linkable, so its details come from its Linkable account and update every hour.";

const SORTS = {
  name: "b.name",
  domain: "b.domain",
  instagram_followers: "b.instagram_followers",
  tiktok_followers: "b.tiktok_followers",
  youtube_followers: "b.youtube_followers",
  category: "b.category",
  source: "b.source",
  created: "b.created",
  pitches_sent: "pitches_sent",
};
const FILTERS = {
  name: textFilter("b.name", "b.domain", "b.instagram"),
  domain: textFilter("b.domain"),
  instagram: textFilter("b.instagram"),
  contact_email: textFilter("b.contact_email"),
  category: textFilter("b.category"),
  source: textFilter("b.source"),
  instagram_followers: numberFilter("b.instagram_followers"),
  created: dateFilter("b.created"),
};

// How many pitches creators sent this brand; the list only (RETURNING has no
// use for it).
const PITCHES_SENT = `(SELECT count(*)::int FROM pitches p
    WHERE p.pitch_brand_id = b.id AND p.sent_at IS NOT NULL AND p.deleted = '-infinity') AS pitches_sent`;

const BRAND_COLUMNS = `
  b.id, b.name, b.domain, b.instagram, b.logo_url, b.category, b.country, b.source,
  b.contact_email, b.contact_verified, b.is_target, b.created,
  b.instagram_followers, b.tiktok, b.tiktok_followers, b.youtube, b.youtube_followers,
  b.latest_product_title, b.latest_product_at, b.program_kind, b.description,
  (b.linkable_brand_user_id IS NOT NULL) AS on_linkable`;

// Discover's brand check (main app QA 146-148, services/pitch_brand_quality.go):
// a brand to pitch goes on creator Discover only once it has a clear offer,
// its own website, a picture of what it sells and a clean description. The
// ones that failed wait here for a person: Approve anyway lists it, Reject
// keeps it off, Check again sends it back to the check (after an edit or new
// photos). The review list is the brands with that status, paged here.
export const REVIEW_STATUSES = {
  failed: "Needs review",
  pending: "Waiting for the check",
  rejected: "Rejected",
  approved: "Approved anyway",
};
const REVIEW_ACTIONS = {
  approve: `quality_status = 'approved', quality_reviewed_by = $2, quality_reviewed_at = current_timestamp`,
  reject: `quality_status = 'rejected', quality_reviewed_by = $2, quality_reviewed_at = current_timestamp`,
  // The model's offer is asked again: ops may have fixed what it read.
  recheck: `quality_status = 'pending', quality_offer = '', quality_offer_what = '', quality_tries = 0,
            quality_retry_at = NULL, quality_claimed_at = NULL, quality_reviewed_by = $2, quality_reviewed_at = current_timestamp`,
};
const REVIEW_COLUMNS = `
  b.id, b.name, b.domain, b.source, b.description, b.logo_url, b.category, b.country, b.created,
  coalesce(nullif(b.hero_image, ''), b.images[1], '') AS cover,
  b.quality_status, b.quality_reasons, b.quality_detail, b.quality_offer, b.quality_offer_what,
  b.quality_checked_at, b.quality_reviewed_by, b.quality_reviewed_at`;
const notChecked = "This database doesn't have the brand check yet, so there is nothing to review.";

// Our own copies of brand pictures (pitch/brands/..., pitch/signals/...) are
// private: signed for the page. Any other address is shown as it is.
async function withCover(row, target, sign) {
  const cover = row.cover || "";
  if (!cover || /^https?:\/\//.test(cover)) return row;
  return { ...row, cover: (await sign(cover, 3600, target)) || "" };
}

export function pitchBrandsRoutes({ query = cloudSqlQuery, sign = signedUrl } = {}) {
  const router = Router();

  router.get("/categories", (_req, res) => {
    res.json({ categories: Object.entries(CATEGORIES).map(([value, label]) => ({ value, label })) });
  });

  // GET /api/pitch-brands?limit=&offset=&sortBy=&sortDir=&filter[col]=
  router.get("/", async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100);
      const offset = Math.max(parseInt(req.query.offset) || 0, 0);
      const params = [];
      const conds = [`b.${ND}`, "b.name <> ''", ...filterConditions(parseColumnFilters(req.query), FILTERS, params)];
      const where = `WHERE ${conds.join(" AND ")}`;
      const order = orderBySql(req.query, SORTS, "b.created DESC, b.id");
      const countParams = [...params];
      params.push(limit, offset);
      const [{ rows }, count] = await Promise.all([
        query(`SELECT ${BRAND_COLUMNS}, ${PITCHES_SENT} FROM pitch_brands b ${where} ORDER BY ${order}, b.id LIMIT $${params.length - 1} OFFSET $${params.length}`, params),
        query(`SELECT count(*)::int AS n FROM pitch_brands b ${where}`, countParams),
      ]);
      res.json({ available: true, items: rows, total: count.rows[0]?.n ?? 0 });
    } catch (e) {
      if (notPromoted(e)) return res.json({ available: false, items: [], total: 0 });
      res.status(500).json({ error: e.message });
    }
  });

  // GET /api/pitch-brands/review?status=failed&limit=&offset=
  // One status's brands, latest check first, and how many each status has.
  router.get("/review", async (req, res) => {
    const status = REVIEW_STATUSES[req.query.status] ? req.query.status : "failed";
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 50);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    const where = `b.${ND} AND b.linkable_brand_user_id IS NULL AND b.name <> ''`;
    try {
      const [list, counts] = await Promise.all([
        query(
          `SELECT ${REVIEW_COLUMNS} FROM pitch_brands b WHERE ${where} AND b.quality_status = $1
            ORDER BY coalesce(b.quality_checked_at, b.created) DESC, b.id LIMIT $2 OFFSET $3`,
          [status, limit, offset],
        ),
        query(`SELECT b.quality_status AS status, count(*)::int AS n FROM pitch_brands b
                WHERE ${where} AND b.quality_status = ANY($1::text[]) GROUP BY 1`, [Object.keys(REVIEW_STATUSES)]),
      ]);
      const totals = Object.fromEntries(Object.keys(REVIEW_STATUSES).map((k) => [k, 0]));
      for (const r of counts.rows) totals[r.status] = r.n;
      const items = await Promise.all(list.rows.map((r) => withCover(r, req.dbTarget, sign)));
      res.json({ available: true, status, items, total: totals[status], totals });
    } catch (e) {
      if (notPromoted(e)) return res.json({ available: false, status, items: [], total: 0, totals: {} });
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/pitch-brands/:id/review { action: approve | reject | recheck }
  router.post("/:id/review", async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(404).json({ error: "That brand doesn't exist." });
    const action = String(req.body?.action ?? "");
    if (!REVIEW_ACTIONS[action]) return res.status(400).json({ error: "Pick Approve, Reject or Check again." });
    try {
      const { rows } = await query(
        `UPDATE pitch_brands b SET ${REVIEW_ACTIONS[action]}, updated = current_timestamp
          WHERE b.id = $1 AND b.${ND} AND b.linkable_brand_user_id IS NULL RETURNING ${REVIEW_COLUMNS}`,
        [req.params.id, req.admin?.email || "ops"],
      );
      if (!rows.length) return res.status(404).json({ error: "That brand doesn't exist any more." });
      console.log(`[pitch-brand] review admin=${req.admin?.email} db=${req.dbTarget} id=${req.params.id} action=${action}`);
      res.json({ brand: await withCover(rows[0], req.dbTarget, sign) });
    } catch (e) {
      if (notPromoted(e)) return res.status(409).json({ error: notChecked });
      res.status(500).json({ error: e.message });
    }
  });

  // The latest requests, newest first, with the brand each one produced.
  router.get("/requests", async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 50);
      const { rows } = await query(
        `SELECT r.id, r.created, r.requested_by, r.input, r.status, r.error, r.credits::float8 AS credits, r.finished_at,
                b.id AS brand_id, b.name, b.domain, b.instagram, b.logo_url, b.contact_email,
                b.instagram_followers, b.tiktok_followers, b.youtube_followers
           FROM pitch_brand_requests r
           LEFT JOIN pitch_brands b ON b.id = r.pitch_brand_id
          ORDER BY r.created DESC
          LIMIT $1`,
        [limit],
      );
      res.json({ available: true, requests: rows });
    } catch (e) {
      if (notPromoted(e)) return res.json({ available: false, requests: [] });
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/pitch-brands/requests { input, contact_email?, category? }
  router.post("/requests", async (req, res) => {
    const input = String(req.body?.input ?? "").trim();
    const email = String(req.body?.contact_email ?? "").trim().toLowerCase();
    const category = String(req.body?.category ?? "").trim();
    if (!input) return res.status(400).json({ error: "Enter an Instagram handle or a store address." });
    if (input.length > 200) return res.status(400).json({ error: "That's too long for a handle or a store address." });
    if (email && !EMAIL.test(email)) return res.status(400).json({ error: "That contact email doesn't look right." });
    if (category && !CATEGORIES[category]) return res.status(400).json({ error: "Pick a category from the list." });
    try {
      const { rows } = await query(
        `INSERT INTO pitch_brand_requests (requested_by, input, contact_email, category)
         VALUES ($1, $2, $3, $4)
         RETURNING id, created, requested_by, input, status, error`,
        [req.admin?.email || "", input, email, category],
      );
      console.log(`[pitch-brand] admin=${req.admin?.email} db=${req.dbTarget} input=${JSON.stringify(input)}`);
      res.json({ request: rows[0] });
    } catch (e) {
      if (notPromoted(e)) return res.status(409).json({ error: notHere(req.dbTarget) });
      res.status(500).json({ error: e.message });
    }
  });

  // PATCH /api/pitch-brands/:id { name?, instagram?, contact_email?, category?, country?, description? }
  // Only what an admin can know better than the store. A new Instagram handle
  // clears the follower counts so service-grpc reads them again.
  router.patch("/:id", async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(404).json({ error: "That brand doesn't exist." });
    const body = req.body || {};
    const sets = [];
    const params = [req.params.id];
    const set = (col, value) => { params.push(value); sets.push(`${col} = $${params.length}`); };
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name || name.length > 120) return res.status(400).json({ error: "Give the brand a name of up to 120 characters." });
      set("name", name);
    }
    if (body.instagram !== undefined) {
      const ig = String(body.instagram).trim().toLowerCase().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//, "").replace(/\/.*$/, "");
      if (ig && !HANDLE.test(ig)) return res.status(400).json({ error: "That Instagram handle doesn't look right." });
      set("instagram", ig);
      sets.push("socials_checked_at = CASE WHEN instagram IS DISTINCT FROM $" + params.length + " THEN NULL ELSE socials_checked_at END");
      sets.push("instagram_followers = CASE WHEN instagram IS DISTINCT FROM $" + params.length + " THEN NULL ELSE instagram_followers END");
    }
    if (body.contact_email !== undefined) {
      const email = String(body.contact_email).trim().toLowerCase();
      if (email && !EMAIL.test(email)) return res.status(400).json({ error: "That contact email doesn't look right." });
      set("contact_email", email);
      // An address an admin typed is one they vouch for.
      sets.push(`contact_verified = ${email ? "true" : "false"}`);
    }
    if (body.category !== undefined) {
      const category = String(body.category).trim();
      if (category && !CATEGORIES[category]) return res.status(400).json({ error: "Pick a category from the list." });
      set("category", category);
      // A person's pick: service-grpc never replaces it with the category it
      // reads from the store's products (QA 119, services/pitch_category.go).
      sets.push("category_source = 'team'");
    }
    if (body.country !== undefined) {
      const country = String(body.country).trim().toUpperCase().replace(/^UK$/, "GB");
      if (country && !/^[A-Z]{2}$/.test(country)) return res.status(400).json({ error: "Use a two-letter country code, like GB or US." });
      set("country", country);
    }
    if (body.description !== undefined) {
      const about = String(body.description).trim();
      if (about.length > 600) return res.status(400).json({ error: "Keep the description under 600 characters." });
      set("description", about);
    }
    if (!sets.length) return res.status(400).json({ error: "Nothing to change." });
    try {
      const cur = await query(`SELECT linkable_brand_user_id IS NOT NULL AS on_linkable FROM pitch_brands WHERE id = $1 AND ${ND}`, [req.params.id]);
      if (!cur.rows.length) return res.status(404).json({ error: "That brand doesn't exist any more." });
      if (cur.rows[0].on_linkable) return res.status(409).json({ error: LINKABLE_READ_ONLY });
      // instagram's CASEs compare against the old value, so they run before
      // instagram itself changes: Postgres evaluates every SET on the old row.
      const update = (list) => query(
        `UPDATE pitch_brands b SET ${list.join(", ")}, updated = current_timestamp
          WHERE id = $1 AND ${ND} RETURNING ${BRAND_COLUMNS}`,
        params,
      );
      let rows;
      try {
        ({ rows } = await update(sets));
      } catch (e) {
        // A database from before QA 119 has no category_source yet: the edit
        // still goes through (nothing there replaces categories).
        if (e?.code !== "42703" || !String(e.message).includes("category_source")) throw e;
        ({ rows } = await update(sets.filter((s) => !s.startsWith("category_source"))));
      }
      console.log(`[pitch-brand] edit admin=${req.admin?.email} db=${req.dbTarget} id=${req.params.id} fields=${Object.keys(body).join(",")}`);
      res.json({ brand: rows[0] });
    } catch (e) {
      if (notPromoted(e)) return res.status(409).json({ error: notHere(req.dbTarget) });
      res.status(500).json({ error: e.message });
    }
  });

  // DELETE /api/pitch-brands/:id: off Pitch for good. Unsent drafts to it
  // close; sent pitches keep their history. Detection and creators cannot
  // bring it back (removed_by); adding it again here can.
  router.delete("/:id", async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(404).json({ error: "That brand doesn't exist." });
    try {
      const cur = await query(`SELECT linkable_brand_user_id IS NOT NULL AS on_linkable FROM pitch_brands WHERE id = $1 AND ${ND}`, [req.params.id]);
      if (!cur.rows.length) return res.status(404).json({ error: "That brand doesn't exist any more." });
      if (cur.rows[0].on_linkable) return res.status(409).json({ error: `${LINKABLE_READ_ONLY} It leaves Pitch when it has no live campaigns.` });
      await query(
        `UPDATE pitch_brands SET deleted = current_timestamp, removed_by = $2, updated = current_timestamp
          WHERE id = $1 AND ${ND}`,
        [req.params.id, req.admin?.email || "ops"],
      );
      const closed = await query(
        `UPDATE pitches SET status = 'expired', updated = current_timestamp
          WHERE pitch_brand_id = $1 AND status = 'ready' AND ${ND}`,
        [req.params.id],
      );
      await query(`DELETE FROM pitch_handle_lookups WHERE pitch_brand_id = $1`, [req.params.id]);
      console.log(`[pitch-brand] remove admin=${req.admin?.email} db=${req.dbTarget} id=${req.params.id} drafts_closed=${closed.rowCount ?? 0}`);
      res.json({ removed: true, drafts_closed: closed.rowCount ?? 0 });
    } catch (e) {
      if (notPromoted(e)) return res.status(409).json({ error: notHere(req.dbTarget) });
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/pitch-brands/:id/refresh: read the store again (logo, products,
  // signals, follower counts) through the same request service-grpc runs.
  router.post("/:id/refresh", async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(404).json({ error: "That brand doesn't exist." });
    try {
      const cur = await query(`SELECT domain FROM pitch_brands WHERE id = $1 AND ${ND}`, [req.params.id]);
      if (!cur.rows.length || !cur.rows[0].domain) return res.status(404).json({ error: "That brand doesn't exist any more." });
      const { rows } = await query(
        `INSERT INTO pitch_brand_requests (requested_by, input) VALUES ($1, $2)
         RETURNING id, created, requested_by, input, status, error`,
        [req.admin?.email || "", cur.rows[0].domain],
      );
      res.json({ request: rows[0] });
    } catch (e) {
      if (notPromoted(e)) return res.status(409).json({ error: notHere(req.dbTarget) });
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}
