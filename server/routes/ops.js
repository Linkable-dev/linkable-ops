import { Router } from "express";
import { cloudSqlQuery } from "../lib/cloudsql.js";
import { parseColumnFilters, filterConditions, textFilter, numberFilter } from "../lib/tableQuery.js";
import { creatorMatches } from "../lib/campaign-matchmaking.js";
import { setCampaignHidden } from "../lib/campaignVisibility.js";
import { signedUrls } from "../lib/gcs.js";

// Link status enum (from main proto):
//   0=unset
//   1=pending_brand        -- BRAND-initiated invitation, awaiting creator response
//                             (chat type=4 from brand side). UI: "Invited".
//   2=pending_influencer   -- CREATOR-initiated application, awaiting brand response.
//                             UI: "Applied".
//   3=accepted, 4=rejected, 5=ended
// The pending_X naming refers to whose original request is still pending — NOT who
// the system is waiting on to act. Verified against chats data 2026-05-12.
const LINK_ACCEPTED = 3;
const LINK_INVITED = 1;
const LINK_APPLIED = 2;
const LINK_REJECTED = 4;
const LINK_ENDED = 5;
// 6 = held: an application the brand never sees (main app
// services/campaign_requirements.go, 4 Dec 2026). Made by the main app when
// the creator is outside the campaign's countries or follower range, or by
// an admin here with "Hide from brand".
const LINK_HELD = 6;

// The bucket object name in an influencers.instagram_profile_image, or "".
const storageKey = (v) => (String(v || "").startsWith("influencer/profile/image/") ? String(v) : "");

// Each creator's picture, signed: their own upload, then the stored Instagram
// picture; a plain URL is passed through (the page falls back to an initial
// when it has expired).
async function withAvatars(rows, sign) {
  const keys = rows.map((r) => r.profile_pic_name || storageKey(r.instagram_profile_image));
  const signed = keys.some(Boolean) ? await sign(keys).catch(() => keys.map(() => null)) : keys.map(() => null);
  return rows.map((r, n) => {
    const { profile_pic_name: _pic, instagram_profile_image: ig, ...rest } = r;
    const url = /^https?:\/\//.test(ig || "") ? ig : "";
    return { ...rest, creator_avatar: signed[n] || url || "" };
  });
}

// Quick-filter chips (server-side so totals, paging and the empty state stay honest).
// creators_accepted includes external creators, who never get a sample shipped, so
// the shipping test compares against platform acceptances only.
const QUICK_FILTERS = {
  "no-applications": "creators_applied = 0",
  "stuck-shipping":  "(creators_accepted - externals_accepted) > 0 AND products_shipped < (creators_accepted - externals_accepted)",
  "no-sales":        "products_shipped > 0 AND sales = 0",
  // Taken out of creators' Discover by ops (lib/campaignVisibility.js).
  "hidden":          "ops_hidden",
};

// `deleted` uses '-infinity' as sentinel for "not deleted" in this DB.
const ND = `(deleted IS NULL OR deleted IN ('infinity'::timestamptz, '-infinity'::timestamptz))`;

// Per-column filters (filter[col]=val), in two groups because they apply at
// two different depths.
//
// CAMPAIGN_FILTERS are plain products/brands columns, so they narrow the `base`
// CTE (and the cheap count query alongside it).
const CAMPAIGN_FILTERS = {
  campaign_name: textFilter("p.title"),
  brand_name:    textFilter("b.store_name"),
};

// ENRICHED_FILTERS are the funnel aggregates. They only exist once `enriched`
// has been computed, so they filter in the outer WHERE — the same place the
// quick-filter chips already do.
const ENRICHED_FILTERS = {
  creators_invited:  numberFilter("creators_invited"),
  creators_applied:  numberFilter("creators_applied"),
  creators_accepted: numberFilter("creators_accepted"),
  samples_accepted:  numberFilter("samples_accepted"),
  products_shipped:  numberFilter("products_shipped"),
  clicks:            numberFilter("clicks"),
  sales:             numberFilter("sales"),
  bottleneck:        textFilter("bottleneck_label"),
};

// `query` and `visibility` are injectable for the tests; the defaults are
// the main app's Cloud SQL and its SetCampaignOpsHidden RPC.
export function opsRoutes({ query = cloudSqlQuery, visibility = { setHidden: setCampaignHidden }, sign = signedUrls } = {}) {
  const router = Router();

  // GET /api/ops/campaigns?limit=&offset=&search=&sortBy=&sortDir=
  // One row per product (= campaign) with aggregated counts.
  // Sorting is server-side — aggregates are computed for all matched products
  // before sort + paginate, so sort works across the full dataset.
  router.get("/campaigns", async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 200);
      const offset = Math.max(parseInt(req.query.offset) || 0, 0);
      const search = (req.query.search || "").trim();

      // Allow-list of sortable fields → SQL expression. Anything else falls
      // back to the default created-DESC order.
      const SORTABLE = {
        campaign_name:     "campaign_name",
        brand_name:        "brand_name",
        creators_invited:  "creators_invited",
        creators_applied:  "creators_applied",
        creators_accepted: "creators_accepted",
        samples_accepted:  "samples_accepted",
        products_shipped:  "products_shipped",
        clicks:            "clicks",
        sales:             "sales",
        revenue:           "revenue",
        bottleneck:        "bottleneck_severity",
        created:           "created",
      };
      // After the SORTABLE lookup, sortColumn is a vetted SQL identifier we
      // can interpolate safely; sortKey is what we echo back to the client.
      const sortKey = SORTABLE[req.query.sortBy] ? req.query.sortBy : "created";
      const sortColumn = SORTABLE[sortKey];
      const sortDir = (req.query.sortDir || "").toLowerCase() === "asc" ? "ASC" : "DESC";

      // products.status enum: 0=unset 1=new 2=active 3=paused 4=ended
      // We only care about active campaigns for the ops view.
      const PRODUCT_ACTIVE = 2;

      const searchPattern = search ? `%${search}%` : null;
      const searchClause = `($1::text IS NULL OR p.title ILIKE $1 OR b.store_name ILIKE $1)`;

      // Per-column filters. Conditions embed positional placeholders, so each
      // query gets its own params array + its own filterConditions() pass.
      const columnFilters = parseColumnFilters(req.query);

      const countParams = [searchPattern];
      const countFilterSql = filterConditions(columnFilters, CAMPAIGN_FILTERS, countParams)
        .map((c) => ` AND ${c}`).join("");

      const { rows: countRows } = await query(
        `SELECT COUNT(*)::int AS total
         FROM products p
         LEFT JOIN brands b ON b.id = p.brand_id
         WHERE ${ND.replace(/deleted/g, "p.deleted")} AND p.status = ${PRODUCT_ACTIVE} AND ${searchClause}${countFilterSql}`,
        countParams
      );
      const baseTotal = countRows[0]?.total || 0;
      const quick = QUICK_FILTERS[req.query.quick] ? req.query.quick : null;

      // "Hidden from Discover" (ops_hidden_campaigns) lives in the main app's
      // database and arrives with its deploy: until the table is there every
      // campaign reads as shown, and the page still loads.
      const { rows: hideRows } = await query(
        `SELECT to_regclass('ops_hidden_campaigns') IS NOT NULL AS ok`, []);
      const canHide = !!hideRows[0]?.ok;
      const hideCols = canHide
        ? "(ohc.product_id IS NOT NULL) AS ops_hidden, ohc.hidden_at AS ops_hidden_at, ohc.hidden_by AS ops_hidden_by"
        : "false AS ops_hidden, NULL::timestamptz AS ops_hidden_at, NULL::text AS ops_hidden_by";
      const hideJoin = canHide ? "LEFT JOIN ops_hidden_campaigns ohc ON ohc.product_id = p.id" : "";

      // Compute aggregates for ALL matched products (active set is small —
      // ~tens, not thousands), then sort + paginate. Sort key may reference
      // an aggregate so we can't paginate before aggregating.
      const mainParams = [searchPattern, LINK_ACCEPTED, limit, offset, LINK_INVITED, LINK_APPLIED];
      const baseFilterSql = filterConditions(columnFilters, CAMPAIGN_FILTERS, mainParams)
        .map((c) => ` AND ${c}`).join("");

      // Quick-filter chip + any aggregate column filters share the outer WHERE.
      // Params must be pushed in the order the placeholders are numbered, so
      // this pass follows the base pass above.
      const enrichedConds = filterConditions(columnFilters, ENRICHED_FILTERS, mainParams);
      const outerConds = [...(quick ? [QUICK_FILTERS[quick]] : []), ...enrichedConds];
      const outerWhere = outerConds.length ? ` WHERE ${outerConds.join(" AND ")}` : "";

      const { rows } = await query(`
        WITH base AS (
          SELECT p.id, p.title AS campaign_name, b.store_name AS brand_name, p.user_id AS brand_user_id,
                 p.status AS product_status, p.created, ${hideCols}
          FROM products p
          LEFT JOIN brands b ON b.id = p.brand_id
          ${hideJoin}
          WHERE ${ND.replace(/deleted/g, "p.deleted")}
            AND p.status = ${PRODUCT_ACTIVE}
            AND ($1::text IS NULL OR p.title ILIKE $1 OR b.store_name ILIKE $1)${baseFilterSql}
        ),
        link_best AS (
          -- One row per creator per product. A creator can hold several links on the
          -- same campaign (re-invites, apply-after-invite); counting rows would
          -- overstate the funnel and disagree with the drill-down. Keep the most
          -- advanced link (accepted > applied > invited > rejected/ended), latest as tiebreak.
          SELECT DISTINCT ON (l.product_id, COALESCE(l.influencer_user_id::text, l.id::text))
                 l.product_id, l.status
          FROM links l
          WHERE l.product_id IN (SELECT id FROM base) AND ${ND.replace(/deleted/g, "l.deleted")}
          ORDER BY l.product_id, COALESCE(l.influencer_user_id::text, l.id::text),
                   CASE l.status WHEN $2 THEN 0 WHEN $6 THEN 1 WHEN $5 THEN 2 ELSE 3 END,
                   l.created DESC NULLS LAST
        ),
        link_agg AS (
          -- "Invited" = brand reached out, creator hasn't responded yet (link.status = pending_brand = 1).
          -- "Applied" = the creator is in (pending_influencer = 2) or already accepted (3). Rejected (4)
          -- and ended (5) links are NOT applications: a campaign whose invites were all declined
          -- must read as zero applied, otherwise the outreach bottlenecks never trigger.
          SELECT lb.product_id,
                 COUNT(*) FILTER (WHERE lb.status = $5)                  AS creators_invited,
                 COUNT(*) FILTER (WHERE lb.status IN ($6, $2))           AS creators_applied,
                 COUNT(*) FILTER (WHERE lb.status = $2)                  AS creators_accepted
          FROM link_best lb
          GROUP BY lb.product_id
        ),
        clicks_agg AS (
          -- Clicks sum over ALL links (not the deduped set): every link a creator
          -- holds tracks real traffic.
          SELECT l.product_id, COALESCE(SUM(l.clicks_counter), 0) AS clicks
          FROM links l
          WHERE l.product_id IN (SELECT id FROM base) AND ${ND.replace(/deleted/g, "l.deleted")}
          GROUP BY l.product_id
        ),
        ext_agg AS (
          -- External creators (not yet Linkable users) invited to the campaign by
          -- email. Same status enum family as links: pending_brand = invited; once
          -- the creator responds the row moves off pending_brand and counts as applied.
          SELECT ecl.product_id,
                 COUNT(*) FILTER (WHERE ecl.status = $5)                    AS externals_invited,
                 COUNT(*) FILTER (WHERE ecl.status IN ($6, $2))             AS externals_applied,
                 COUNT(*) FILTER (WHERE ecl.status = $2)                    AS externals_accepted
          FROM external_creator_links ecl
          WHERE ecl.product_id IN (SELECT id FROM base) AND ${ND.replace(/deleted/g, "ecl.deleted")}
          GROUP BY ecl.product_id
        ),
        sample_agg AS (
          -- Counts are cumulative funnel stages: a sample that has shipped has also
          -- passed the "accepted" stage, so 'shipped' counts toward samples_accepted too.
          -- (shipped ⊆ accepted). Without this, shipping a sample drains samples_accepted
          -- back to 0, breaking the left-to-right funnel.
          SELECT sr.product_id,
                 COUNT(DISTINCT sr.influencer_user_id) FILTER (WHERE sr.status IN ('accepted', 'shipped')) AS samples_accepted,
                 COUNT(DISTINCT sr.influencer_user_id) FILTER (WHERE sr.status = 'shipped')  AS products_shipped
          FROM sample_requests sr
          WHERE sr.product_id IN (SELECT id FROM base) AND ${ND.replace(/deleted/g, "sr.deleted")}
          GROUP BY sr.product_id
        ),
        sales_agg AS (
          SELECT l.product_id, COUNT(*) AS sales, COALESCE(SUM(o.shopify_amount), 0) AS revenue
          FROM orders o
          JOIN links l ON l.id = o.link_id
          WHERE l.product_id IN (SELECT id FROM base)
            AND ${ND.replace(/deleted/g, "o.deleted")}
            -- same live-link predicate as link_best / clicks_agg / the drill-down, so the row total
            -- never exceeds the sum of the expanded creators
            AND ${ND.replace(/deleted/g, "l.deleted")}
          GROUP BY l.product_id
        ),
        enriched AS (
          SELECT
            p.id,
            p.campaign_name,
            p.brand_name,
            p.brand_user_id,
            p.product_status,
            p.created,
            p.ops_hidden,
            p.ops_hidden_at,
            p.ops_hidden_by,
            -- Platform + external combined: one number per funnel stage. The
            -- externals_* columns carry the split for tooltips and the funnel pills.
            (COALESCE(la.creators_invited, 0)  + COALESCE(ea.externals_invited, 0))::int  AS creators_invited,
            (COALESCE(la.creators_applied, 0)  + COALESCE(ea.externals_applied, 0))::int  AS creators_applied,
            (COALESCE(la.creators_accepted, 0) + COALESCE(ea.externals_accepted, 0))::int AS creators_accepted,
            COALESCE(ea.externals_invited, 0)::int AS externals_invited,
            COALESCE(ea.externals_applied, 0)::int AS externals_applied,
            COALESCE(ea.externals_accepted, 0)::int AS externals_accepted,
            COALESCE(sm.samples_accepted, 0)::int  AS samples_accepted,
            COALESCE(sm.products_shipped, 0)::int  AS products_shipped,
            COALESCE(ca.clicks, 0)::int            AS clicks,
            COALESCE(sa.sales, 0)::int             AS sales,
            COALESCE(sa.revenue, 0)                AS revenue,
            -- Bottleneck: evaluated in funnel order (outreach → acceptance → shipping → sales), the
            -- same order the badge is read in. The label is computed here too so the column sorts
            -- by exactly what it shows. Shipping is judged against PLATFORM acceptances only:
            -- external (email-invited) creators never get a sample_request row.
            CASE
              WHEN COALESCE(la.creators_applied, 0) + COALESCE(ea.externals_applied, 0) = 0
                   AND COALESCE(la.creators_invited, 0) + COALESCE(ea.externals_invited, 0) = 0 THEN 2
              WHEN COALESCE(la.creators_applied, 0) + COALESCE(ea.externals_applied, 0) = 0 THEN 1
              WHEN COALESCE(la.creators_accepted, 0) + COALESCE(ea.externals_accepted, 0) = 0 THEN 2
              WHEN COALESCE(sm.samples_accepted, 0) > 0
                   AND COALESCE(sm.products_shipped, 0) < COALESCE(sm.samples_accepted, 0) THEN 3
              WHEN COALESCE(sm.products_shipped, 0) < COALESCE(la.creators_accepted, 0) THEN 3
              WHEN COALESCE(sa.sales, 0) = 0 THEN 1
              ELSE 0
            END AS bottleneck_severity,
            CASE
              WHEN COALESCE(la.creators_applied, 0) + COALESCE(ea.externals_applied, 0) = 0
                   AND COALESCE(la.creators_invited, 0) + COALESCE(ea.externals_invited, 0) = 0 THEN 'No outreach'
              WHEN COALESCE(la.creators_applied, 0) + COALESCE(ea.externals_applied, 0) = 0 THEN 'Awaiting invite responses'
              WHEN COALESCE(la.creators_accepted, 0) + COALESCE(ea.externals_accepted, 0) = 0 THEN 'No acceptances'
              WHEN COALESCE(sm.samples_accepted, 0) > 0
                   AND COALESCE(sm.products_shipped, 0) < COALESCE(sm.samples_accepted, 0) THEN 'Brand: accepted, not shipped'
              WHEN COALESCE(sm.products_shipped, 0) < COALESCE(la.creators_accepted, 0) THEN 'Brand: not shipping'
              WHEN COALESCE(sa.sales, 0) = 0 THEN 'Content: no sales'
              ELSE NULL
            END AS bottleneck_label
          FROM base p
          LEFT JOIN link_agg la    ON la.product_id = p.id
          LEFT JOIN clicks_agg ca  ON ca.product_id = p.id
          LEFT JOIN ext_agg ea     ON ea.product_id = p.id
          LEFT JOIN sample_agg sm  ON sm.product_id = p.id
          LEFT JOIN sales_agg sa   ON sa.product_id = p.id
        )
        SELECT *, COUNT(*) OVER()::int AS full_count FROM enriched${outerWhere}
        ORDER BY ${sortColumn} ${sortDir} NULLS LAST, created DESC NULLS LAST
        LIMIT $3 OFFSET $4
      `, mainParams);

      // Whenever the outer WHERE is in play the total must come from the window
      // function over the filtered set; without it the cheap base count is exact
      // and survives an empty page.
      const total = outerConds.length ? (rows[0]?.full_count ?? 0) : baseTotal;
      res.json({ rows, total, limit, offset, sortBy: sortKey, sortDir, quick, canHide });
    } catch (e) {
      console.error("[ops/campaigns]", e);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/ops/campaigns/:id/discover { hidden: true|false }
  // "Hide from Discover" / "Show in Discover": the main app takes the campaign
  // out of every creator-facing listing, or puts it back. Nothing else about
  // the campaign changes (lib/campaignVisibility.js).
  router.post("/campaigns/:id/discover", async (req, res) => {
    try {
      res.json(await visibility.setHidden(req.params.id, req.body?.hidden, { admin: req.admin }, req.dbTarget));
    } catch (e) {
      if (!e.status) console.error("[ops/campaign-discover]", e);
      res.status(e.status || 500).json({ error: e.status ? e.message : "We couldn’t change that campaign. Try again." });
    }
  });

  // GET /api/ops/campaigns/:id/creator-matches?limit=
  // The creator base ranked against this campaign, with the reason for each
  // ranking. Read-only: it produces a shortlist, it does not invite anybody.
  router.get("/campaigns/:id/creator-matches", async (req, res) => {
    try {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid campaign id" });
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100);
      const data = await creatorMatches(req.params.id, { limit });
      if (!data) return res.status(404).json({ error: "Campaign not found" });
      res.json(data);
    } catch (e) {
      console.error("[ops/creator-matches]", e);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/ops/campaigns/:id/applications/:linkId/brand-visibility { hidden: true|false }
  // "Hide from brand" / "Show to brand" on one application (Luca, 4 Dec
  // 2026). Hidden, the application is held (status 6): it leaves the brand's
  // Applicants, counts and emails, and the creator still sees it as sent.
  // Only an application waiting on the brand can be hidden, and only a held
  // one shown again; anything else has moved on and is left alone.
  router.post("/campaigns/:id/applications/:linkId/brand-visibility", async (req, res) => {
    try {
      const { id, linkId } = req.params;
      const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!UUID.test(id) || !UUID.test(linkId)) return res.status(404).json({ error: "We couldn’t find that application." });
      const hidden = req.body?.hidden;
      if (typeof hidden !== "boolean") return res.status(400).json({ error: "Say whether to hide the application or show it." });
      const [from, to] = hidden ? [LINK_APPLIED, LINK_HELD] : [LINK_HELD, LINK_APPLIED];
      const { rows } = await query(
        `UPDATE links SET status = $3, updated = now()
          WHERE id = $1 AND product_id = $2 AND deleted = '-infinity' AND status = $4
          RETURNING id::text AS link_id, status AS link_status`,
        [linkId, id, to, from],
      );
      if (rows.length === 0) {
        return res.status(409).json({ error: hidden
          ? "That application isn’t waiting on the brand any more, so there’s nothing to hide."
          : "That application isn’t hidden any more." });
      }
      console.info("[ops] application brand visibility changed", { admin: req.admin?.email, linkId, productId: id, hidden, target: req.dbTarget });
      res.json({ link_id: rows[0].link_id, hidden_from_brand: rows[0].link_status === LINK_HELD });
    } catch (e) {
      console.error("[ops/application-visibility]", e);
      res.status(500).json({ error: "We couldn’t change that application. Try again." });
    }
  });

  // The key stats on a creator row (Luca, 4 Dec 2026): followers and
  // engagement (a percent) on Instagram, where she is, her gender and age.
  // Stored as free text, so anything unreadable is null rather than a guess.
  function creatorStats(r) {
    const { followers_raw, engagement_raw, country_raw, gender_raw, date_of_birth, ...rest } = r;
    const followers = parseInt(String(followers_raw ?? "").replace(/[^0-9]/g, ""), 10);
    const engagement = parseFloat(String(engagement_raw ?? "").replace("%", ""));
    // "London, United Kingdom" → "United Kingdom".
    const country = String(country_raw ?? "").split(",").pop().trim();
    const gender = { female: "Woman", male: "Man", other: "Other" }[String(gender_raw ?? "").toLowerCase()] || null;
    let age = null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date_of_birth ?? ""));
    if (m) {
      const now = new Date();
      let a = now.getUTCFullYear() - Number(m[1]);
      if (now.getUTCMonth() + 1 < Number(m[2]) || (now.getUTCMonth() + 1 === Number(m[2]) && now.getUTCDate() < Number(m[3]))) a -= 1;
      if (a >= 13 && a <= 100) age = a;
    }
    return {
      ...rest,
      followers: Number.isFinite(followers) && followers > 0 ? followers : null,
      engagement: Number.isFinite(engagement) && engagement > 0 ? engagement : null,
      country: country || null,
      gender,
      age,
    };
  }

  // GET /api/ops/campaigns/:id/creators?limit=&offset=
  // One page of creators on a campaign, with computed pipeline status, plus
  // the whole campaign's funnel counts and total, so the page and the counts
  // agree however many creators there are (paged server-side, 4 Dec 2026).
  //
  // Platform creators come from links, one row per creator, not per link:
  // creators can hold several links on the same campaign (re-invites,
  // apply-after-invite). The row shows the most advanced link's status and
  // aggregates clicks/sales/sample state across all their links. Creators
  // invited by email and not on Linkable yet come from external_creator_links,
  // which links can't see. Both are ordered together, newest first.
  router.get("/campaigns/:id/creators", async (req, res) => {
    try {
      const { id } = req.params;
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).json({ error: "We couldn’t find that campaign." });
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100);
      const offset = Math.max(parseInt(req.query.offset) || 0, 0);

      const allRows = `
        WITH nd AS (
          SELECT l.*, COALESCE(l.influencer_user_id::text, l.id::text) AS creator_key
          FROM links l
          WHERE l.product_id = $1 AND ${ND.replace(/deleted/g, "l.deleted")}
        ),
        best AS (
          SELECT DISTINCT ON (creator_key) *
          FROM nd
          ORDER BY creator_key,
                   CASE status WHEN ${LINK_ACCEPTED} THEN 0 WHEN ${LINK_APPLIED} THEN 1 WHEN ${LINK_HELD} THEN 1 WHEN ${LINK_INVITED} THEN 2 ELSE 3 END,
                   created DESC NULLS LAST
        ),
        platform AS (
          SELECT
            b.id::text                                                                                         AS link_id,
            'platform'                                                                                         AS source,
            b.created,
            b.influencer_user_id,
            b.status                                                                                           AS link_status,
            (SELECT COALESCE(SUM(l2.clicks_counter), 0) FROM nd l2 WHERE l2.creator_key = b.creator_key)       AS clicks,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', i.first_name, i.last_name)), ''),
                     i.instagram_username, i.username, 'Unknown creator')                                      AS creator_name,
            i.instagram_username,
            i.profile_pic_name,
            i.instagram_profile_image,
            i.instagram_followers_count                                                                        AS followers_raw,
            i.instagram_engagement_rate                                                                        AS engagement_raw,
            COALESCE(NULLIF(i.location_country, ''), i.country)                                                AS country_raw,
            i.gender                                                                                           AS gender_raw,
            i.date_of_birth,
            sr_latest.status                                                                                   AS sample_request_status,
            (SELECT COUNT(*) FROM orders o JOIN nd l2 ON l2.id = o.link_id
              WHERE l2.creator_key = b.creator_key AND ${ND.replace(/deleted/g, "o.deleted")})                 AS sales,
            (SELECT COALESCE(SUM(o.shopify_amount), 0) FROM orders o JOIN nd l2 ON l2.id = o.link_id
              WHERE l2.creator_key = b.creator_key AND ${ND.replace(/deleted/g, "o.deleted")})                 AS revenue
          FROM best b
          LEFT JOIN LATERAL (
            SELECT first_name, last_name, instagram_username, username, profile_pic_name, instagram_profile_image,
                   instagram_followers_count, instagram_engagement_rate, location_country, country, gender, date_of_birth
              FROM influencers WHERE user_id = b.influencer_user_id AND deleted = '-infinity'
             ORDER BY created DESC LIMIT 1
          ) i ON true
          LEFT JOIN LATERAL (
            SELECT sr.status
            FROM sample_requests sr
            JOIN nd l2 ON l2.id = sr.link_id
            WHERE l2.creator_key = b.creator_key AND ${ND.replace(/deleted/g, "sr.deleted")}
            ORDER BY sr.created DESC NULLS LAST
            LIMIT 1
          ) sr_latest ON true
        ),
        external AS (
          SELECT
            ecl.id::text                                                                              AS link_id,
            'external'                                                                                AS source,
            ecl.created,
            NULL::uuid                                                                                AS influencer_user_id,
            ecl.status                                                                                AS link_status,
            0::bigint                                                                                 AS clicks,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', ec.first_name, ec.last_name)), ''),
                     ec.username, ec.instagram_username, 'Unknown creator')                           AS creator_name,
            ec.instagram_username,
            NULL::text                                                                                AS profile_pic_name,
            ec.instagram_profile_image,
            ec.instagram_followers_count                                                              AS followers_raw,
            ec.instagram_engagement_rate                                                              AS engagement_raw,
            ec.location_country                                                                       AS country_raw,
            ec.gender                                                                                 AS gender_raw,
            NULL::text                                                                                AS date_of_birth,
            NULL::text                                                                                AS sample_request_status,
            0::bigint                                                                                 AS sales,
            0::numeric                                                                                AS revenue
          FROM external_creator_links ecl
          LEFT JOIN external_creators ec ON ec.id = ecl.external_creator_id
          WHERE ecl.product_id = $1 AND ${ND.replace(/deleted/g, "ecl.deleted")}
        ),
        all_rows AS (
          SELECT *,
            -- The stage the row is shown in; the funnel counts the same thing.
            CASE
              WHEN sales > 0                         THEN 'Sold'
              WHEN sample_request_status = 'shipped'  THEN 'Shipped'
              WHEN sample_request_status = 'accepted' THEN 'Sample Accepted'
              WHEN link_status = ${LINK_ACCEPTED}     THEN 'Accepted'
              WHEN link_status = ${LINK_INVITED}      THEN 'Invited'
              WHEN link_status = ${LINK_REJECTED}     THEN 'Rejected'
              WHEN link_status = ${LINK_ENDED}        THEN 'Ended'
              WHEN link_status = ${LINK_HELD} AND source = 'platform' THEN 'Hidden from brand'
              ELSE 'Applied'
            END AS status
          FROM (SELECT * FROM platform UNION ALL SELECT * FROM external) u
        )`;

      const [{ rows }, { rows: counts }] = await Promise.all([
        query(`${allRows}
          SELECT * FROM all_rows
          ORDER BY created DESC NULLS LAST, link_id
          LIMIT $2 OFFSET $3`, [id, limit, offset]),
        query(`${allRows}
          SELECT source, status, COUNT(*)::int AS n FROM all_rows GROUP BY 1, 2`, [id]),
      ]);

      const page = rows.map((r) => {
        const srStatus = r.sample_request_status; // 'pending' | 'accepted' | 'shipped' | other | null
        const platform = r.source === "platform";
        return {
          ...creatorStats(r),
          clicks: Number(r.clicks),
          sales: Number(r.sales),
          revenue: Number(r.revenue),
          // "Hide from brand" works on an application waiting on the brand;
          // "Show to brand" undoes it.
          hidden_from_brand: platform && r.link_status === LINK_HELD,
          can_hide_from_brand: platform && (r.link_status === LINK_APPLIED || r.link_status === LINK_HELD),
          sample_requested: srStatus != null,
          sample_shipped: srStatus === "shipped",
        };
      });
      res.json({
        rows: await withAvatars(page, sign),
        total: counts.reduce((s, c) => s + c.n, 0),
        limit,
        offset,
        funnel: creatorFunnel(counts),
      });
    } catch (e) {
      console.error("[ops/creators]", e);
      res.status(500).json({ error: "We couldn’t load this campaign’s creators. Try again." });
    }
  });

  // The funnel over every creator on the campaign, from (source, status)
  // counts. Invited (brand-initiated) and Applied (creator-initiated) are
  // parallel entries, and a creator is in exactly one; both converge at
  // Accepted, which the linear stages continue from. Hidden from the brand is
  // outside the funnel: nobody is waiting on the brand for it. So are rejected
  // and ended, as in the campaign row's own Applied count.
  function creatorFunnel(counts) {
    const f = { invited: 0, invited_external: 0, applied: 0, applied_external: 0, hidden: 0,
      accepted: 0, sample_accepted: 0, shipped: 0, sold: 0 };
    for (const { source, status, n } of counts) {
      if (status === "Hidden from brand") { f.hidden += n; continue; }
      if (status === "Rejected" || status === "Ended") continue;
      const ext = source === "external";
      if (status === "Invited") { f.invited += n; if (ext) f.invited_external += n; } else { f.applied += n; if (ext) f.applied_external += n; }
      if (["Accepted", "Sample Accepted", "Shipped", "Sold"].includes(status)) f.accepted += n;
      if (["Sample Accepted", "Shipped", "Sold"].includes(status)) f.sample_accepted += n;
      if (["Shipped", "Sold"].includes(status)) f.shipped += n;
      if (status === "Sold") f.sold += n;
    }
    return f;
  }

  return router;
}
