import express from "express";
import { cloudSqlQuery, currentDbTarget, getCloudSqlPool } from "../lib/cloudsql.js";
import { signedUrls } from "../lib/gcs.js";
import { mainAppSchema } from "../lib/mainAppSchema.js";
import { CARD_PLAN_SQL, subscriptionLateral, trialLacksCardSql } from "../lib/mainAppSql.js";
import { cardTrialSwitchOn } from "../lib/featureSwitches.js";
import { payoutHoldState, holdCreatorPayouts, releaseCreatorPayouts } from "../lib/payoutHolds.js";
import { signupSourceJoin, signupSourceFilter, SIGNUP_SOURCE_SORT } from "../lib/signupSource.js";
import {
  parseColumnFilters, orderBySql, filterConditions,
  textFilter, minNumberFilter, numberFilter, enumFilter, dateFilter,
} from "../lib/tableQuery.js";

// Mirrors the main app's role enum (see linkable-new/backend/models/enums.py
// — note `routers/users.py` has stale duplicate constants with INFLUENCER=1
// that disagree with prod data; use enums.py values).
const ROLE_ADMIN = 1;
const ROLE_BRAND = 2;
const ROLE_INFLUENCER = 3;

// Status enums used for "active" aggregates (see linkable/proto/*.proto).
const PRODUCT_STATUS_ACTIVE = 2;
const LINK_STATUS_ACCEPTED = 3;

function clientUrl() {
  // Strip trailing slash(es) so the gateway URL never has `//?token=`.
  // Token rows live in whichever DB the request is targeting, so the gateway
  // URL must point at the matching main-app deployment.
  const target = currentDbTarget();
  const raw = target === "dev"
    ? (process.env.MAIN_APP_CLIENT_URL_DEV || "http://localhost:3002")
    : (process.env.MAIN_APP_CLIENT_URL || "http://localhost:3002");
  return raw.replace(/\/+$/, "");
}

// Active-row sentinels MUST match the main app exactly, otherwise
// our impersonation guards have a gap (see linkable-new/backend/deleted_sentinel.py
// and the per-model server_defaults):
//   users.deleted        → 'infinity'  = active   (USER_ACTIVE)
//   brands.deleted       → '-infinity' = active   (ENTITY_ACTIVE)
//   influencers.deleted  → '-infinity' = active   (ENTITY_ACTIVE)
// All three columns are NOT NULL with their respective server_defaults.
const USER_ACTIVE = `'infinity'::timestamptz`;
const ENTITY_ACTIVE = `'-infinity'::timestamptz`;

// app_subscriptions is the main app's Shopify source-of-truth (real status /
// trial-end / cancel instant). It is rolled out per-service, so it may not exist
// yet on a given target DB (e.g. prod before the grpc deploy) — reading it
// blindly would 42P01 the whole brands list. Probe once per target (short TTL so
// a freshly-deployed table is picked up without a server restart) and fall back
// to the account_id heuristic where it is absent.
const appSubsProbe = new Map(); // target -> { ok, at }
const APP_SUBS_PROBE_TTL_MS = 5 * 60_000;
async function appSubscriptionsAvailable() {
  const target = currentDbTarget();
  const cached = appSubsProbe.get(target);
  if (cached && Date.now() - cached.at < APP_SUBS_PROBE_TTL_MS) return cached.ok;
  let ok = false;
  try {
    const { rows } = await cloudSqlQuery(
      `SELECT to_regclass('public.app_subscriptions') IS NOT NULL AS ok`,
    );
    ok = rows[0]?.ok === true;
  } catch {
    ok = false;
  }
  appSubsProbe.set(target, { ok, at: Date.now() });
  return ok;
}

// The bucket object name in an influencers.instagram_profile_image, or "" when
// it holds anything else (a live CDN URL — UsersPage uses that as-is — or the
// literal "undefined" some old rows carry).
function storageKey(value) {
  const v = String(value || "");
  return v.startsWith("influencer/profile/image/") ? v : "";
}

export function adminUsersRoutes() {
  const router = express.Router();

  router.get("/brands", async (req, res) => {
    try {
      const { rows } = await listBrands(req.query);
      const signed = await signedUrls(rows.map((r) => r.logo_pic_name || ""));
      rows.forEach((r, i) => { r.signed_logo_pic = signed[i]; });
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get("/creators", async (req, res) => {
    try {
      const { rows } = await listCreators(req.query);
      // Same order the main app uses: the creator's own upload, then the
      // Instagram picture. Most creators only have the second, and it is stored
      // as a bucket object name (influencer/profile/image/external_ic_…), not a
      // URL, so it has to be signed too — left unsigned, the row shows initials.
      const signed = await signedUrls(rows.map((r) => r.profile_pic_name || storageKey(r.instagram_profile_image)));
      rows.forEach((r, i) => { r.signed_profile_pic = signed[i]; });
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get("/creators/facets", async (_req, res) => {
    try {
      res.json(await creatorFacets());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Soft-deleted brands still inside the 30-day recovery window (the main app's
  // DeleteUserAccount sets users.deleted=NOW() + deletion_scheduled_for; a
  // nightly job hard-deletes them once the schedule elapses). These rows are
  // hidden from /brands (which lists only active users) — this is where an
  // operator finds a brand to restore before it's purged for good.
  router.get("/deleted-brands", async (req, res) => {
    try {
      const { rows } = await listDeletedBrands(req.query);
      const signed = await signedUrls(rows.map((r) => r.logo_pic_name || ""));
      rows.forEach((r, i) => { r.signed_logo_pic = signed[i]; });
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/:userId/impersonate", async (req, res) => {
    try {
      const out = await impersonateUser(req.params.userId, req.admin);
      res.json(out);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Grant a fresh trial to a brand (re-activates the "Start Free Trial" path
  // in the main app). Writes to brands in whichever DB the request targets;
  // the audit row in admin_trial_grants always lives in prod.
  router.post("/:userId/grant-trial", async (req, res) => {
    try {
      const out = await grantTrial(req.params.userId, req.body || {}, req.admin, req.dbTarget || "prod");
      res.json(out);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Enroll/remove a brand in the hidden Startup Programme. The main app reads
  // brands.startup_programme and gives enrolled brands the introductory price
  // on their first monthly Growth subscription ($99/mo for 3 months, then
  // $199) via a Shopify App Billing discount. Body: { enabled: boolean }.
  // Only affects brands who haven't subscribed yet — the discount applies at
  // subscription creation, so flipping it after purchase changes nothing.
  router.post("/:userId/startup-programme", async (req, res) => {
    try {
      const out = await setStartupProgramme(req.params.userId, req.body || {});
      res.json(out);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Hide/show a brand in the marketplace. The main app reads brands.hidden and
  // filters it out of Discover brands, the campaign feed and the brand's public
  // campaign list. It is not a delete: the account keeps working for whoever
  // owns it and nothing is purged. Used for demo and test accounts.
  // Body: { hidden: boolean }.
  router.post("/:userId/hidden", async (req, res) => {
    try {
      const out = await setBrandHidden(req.params.userId, req.body || {});
      res.json(out);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // DEV-ONLY: hard-wipe a brand and all its data so the account can re-onboard
  // from scratch. Refuses on prod — this is a test-data reset, not a
  // production tool. Guarded again server-side so a forged x-db-target=prod
  // can't reach it.
  router.post("/:userId/wipe", async (req, res) => {
    try {
      const out = await wipeBrand(req.params.userId, req.admin, req.dbTarget || "prod");
      res.json(out);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Undo a soft-delete before the nightly purge runs. Unlike wipe this IS a
  // production tool — recovering a real brand a user (or Shopify uninstall)
  // deleted is the whole point. Mirrors the main app's RestoreUserAccount.
  router.post("/:userId/restore", async (req, res) => {
    try {
      const out = await restoreBrand(req.params.userId, req.admin, req.dbTarget || "prod");
      res.json(out);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Rule a creator out, or lift it. The counts a brand sees (accepted,
  // delivered, missed) are evidence; this is the judgement, and it is a
  // person's to make — a threshold would already have fired on somebody whose
  // sample was lost in the post.
  router.post("/:userId/disqualify-creator", async (req, res) => {
    try {
      const out = await setCreatorDisqualified(
        req.params.userId,
        req.body?.disqualified !== false,
        req.body?.reason || "",
        req.admin,
        req.dbTarget || "prod",
      );
      res.json(out);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Take a creator off this page, or put them back. The main app leaves hidden
  // creators out of Discover too (linkable #542).
  router.post("/:userId/hide-creator", async (req, res) => {
    try {
      res.json(await setCreatorOpsHidden(req.params.userId, req.body?.hidden !== false, req.admin, req.dbTarget || "prod"));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Let in a creator the sign up checks held back (under 1,000 followers but
  // good content, say). The main app treats it as passed for good and sends
  // her the "You're in" email on its next 15-minute tick (linkable #gate-approve).
  router.post("/:userId/approve-creator-gate", async (req, res) => {
    try {
      res.json(await approveCreatorGate(req.params.userId, req.admin, req.dbTarget || "prod"));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Close a creator's open review flag once the team has looked (QA 233).
  router.post("/:userId/review-flag/reviewed", async (req, res) => {
    try {
      res.json(await markCreatorReviewed(req.params.userId, req.admin, req.dbTarget || "prod"));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Hold / release a creator's payouts (main app payments part 2). Through the
  // main app's RPCs when ops has its service key, else the same rows the RPCs
  // write (lib/payoutHolds.js). A production tool, like restore; refused with
  // a sentence where the target has no payout_holds table yet.
  router.get("/:userId/payout-hold", async (req, res) => {
    try {
      res.json(await payoutHoldState(req.params.userId, req.dbTarget || "prod"));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  router.post("/:userId/payout-hold", async (req, res) => {
    try {
      res.json(await holdCreatorPayouts(req.params.userId, req.body?.reason, req.admin, req.dbTarget || "prod"));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  router.post("/:userId/payout-release", async (req, res) => {
    try {
      res.json(await releaseCreatorPayouts(req.params.userId, req.admin, req.dbTarget || "prod"));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  return router;
}

// Sets or clears influencers.disqualified_at. A reason is required to set it:
// a row saying somebody was ruled out and not why is one nobody can review,
// defend, or undo with confidence.
async function setCreatorDisqualified(userId, disqualified, reason, admin, dbTarget) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }
  if (disqualified && !String(reason).trim()) {
    const e = new Error("A reason is required"); e.status = 400; throw e;
  }

  // The column is created by the main app at boot, so a database it has not
  // been promoted to does not have it yet. Say that, rather than handing the
  // operator a raw SQL error about a missing column.
  const { rows: cols } = await cloudSqlQuery(
    `SELECT 1 FROM information_schema.columns
      WHERE table_name = 'influencers' AND column_name = 'disqualified_at'`,
    [], dbTarget,
  );
  if (!cols.length) {
    const e = new Error(
      "This database has no creator-standing column yet — it arrives with the next promotion.",
    );
    e.status = 409;
    throw e;
  }

  const { rows } = await cloudSqlQuery(
    disqualified
      ? `UPDATE influencers
            SET disqualified_at = COALESCE(disqualified_at, NOW()),
                disqualified_reason = $2,
                updated = NOW()
          WHERE user_id = $1::uuid AND deleted = '-infinity'
      RETURNING user_id::text, disqualified_at, disqualified_reason`
      : `UPDATE influencers
            SET disqualified_at = NULL, disqualified_reason = '', updated = NOW()
          WHERE user_id = $1::uuid AND deleted = '-infinity'
      RETURNING user_id::text, disqualified_at, disqualified_reason`,
    disqualified ? [userId, String(reason).trim()] : [userId],
    dbTarget,
  );
  if (!rows.length) {
    const e = new Error("No active creator with that id"); e.status = 404; throw e;
  }
  console.info("[ops] creator standing changed", {
    admin: admin?.email, userId, disqualified, dbTarget,
  });
  return rows[0];
}

async function setCreatorOpsHidden(userId, hidden, admin, dbTarget) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }
  await cloudSqlQuery(
    hidden
      ? `INSERT INTO ops_hidden_users (user_id, hidden_by) VALUES ($1::uuid, $2)
         ON CONFLICT (user_id) DO NOTHING`
      : `DELETE FROM ops_hidden_users WHERE user_id = $1::uuid`,
    hidden ? [userId, admin?.email || ""] : [userId],
    dbTarget,
  );
  console.info("[ops] creator hidden from Impersonation", {
    admin: admin?.email, userId, hidden, dbTarget,
  });
  return { user_id: userId, hidden };
}

// The sign up gate (main app services/creator_gate.go): a creator held on
// "You're on the list", or hidden after a failed check, let in by the team.
// Written here like Hide; the main app never rechecks an approved creator and
// sends CE3 "You're in" itself (SendTeamApprovedInEmails).
async function approveCreatorGate(userId, admin, dbTarget) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }
  const { rows: cols } = await cloudSqlQuery(
    `SELECT 1 FROM information_schema.columns
      WHERE table_name = 'creator_gate' AND column_name = 'approved_at'`,
    [], dbTarget,
  );
  if (!cols.length) {
    const e = new Error("This database can't take approvals yet. It arrives with the next promotion of the main app.");
    e.status = 409;
    throw e;
  }
  const { rows } = await cloudSqlQuery(
    `UPDATE creator_gate
        SET verdict = 'passed', approved_at = NOW(), approved_by = $2,
            passed_at = COALESCE(passed_at, NOW()),
            error = '', next_retry_at = NULL, updated = NOW()
      WHERE user_id = $1::uuid
        AND (verdict = 'failed' OR (gated AND verdict <> 'passed'))
  RETURNING user_id::text, approved_at, approved_by`,
    [userId, admin?.email || "linkable-ops"],
    dbTarget,
  );
  if (!rows.length) {
    const e = new Error("This creator isn't held back by the sign up checks, so there is nothing to approve.");
    e.status = 409;
    throw e;
  }
  console.info("[ops] creator let in past the sign up checks", { admin: admin?.email, userId, dbTarget });
  return { user_id: rows[0].user_id, gate_held: false, gate_approved_at: rows[0].approved_at, gate_approved_by: rows[0].approved_by };
}

async function markCreatorReviewed(userId, admin, dbTarget) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }
  const schema = await mainAppSchema(dbTarget);
  if (!schema.reviewFlags) {
    const e = new Error("This database has no review flags yet. They arrive with the next promotion of the main app.");
    e.status = 409;
    throw e;
  }
  const { rows } = await cloudSqlQuery(
    `UPDATE creator_review_flags
        SET reviewed_at = NOW(), reviewed_by = $2
      WHERE user_id = $1::uuid AND reviewed_at IS NULL
  RETURNING id`,
    [userId, admin?.email || "linkable-ops"],
    dbTarget,
  );
  if (!rows.length) {
    const e = new Error("This creator has no open review flag, so there is nothing to mark reviewed.");
    e.status = 409;
    throw e;
  }
  console.info("[ops] creator review flag closed", { admin: admin?.email, userId, dbTarget, flags: rows.length });
  return { user_id: userId, review_flagged_at: null, review_flag_detail: "" };
}

// DEV-ONLY hard delete of a brand + everything hanging off it, in one
// transaction (children before parents, so a partial delete can never commit).
// Order is FK-safe; each step's row count is returned for the operator.
async function wipeBrand(userId, admin, dbTarget) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }
  if (dbTarget !== "dev") {
    const e = new Error("Brand wipe is only allowed on the dev database"); e.status = 403; throw e;
  }

  const pool = await getCloudSqlPool("dev");
  const client = await pool.connect();
  try {
    const { rows: found } = await client.query(
      `SELECT b.id AS brand_id, b.store_name, u.email
         FROM users u LEFT JOIN brands b ON b.user_id = u.id
        WHERE u.id = $1`,
      [userId],
    );
    if (!found.length) {
      const e = new Error("User not found on the dev database"); e.status = 404; throw e;
    }
    const { brand_id: brandId, store_name: storeName, email } = found[0];

    // Product-children first, then brand-side rows referencing the user, then
    // products, brand and user. `products WHERE user_id` subquery resolves for
    // every product step because products themselves are deleted only at #18.
    const steps = [
      // Sourcing first, and before `links`: none of these cascade (every
      // product_id and user_id here is NO ACTION, and
      // sourcing_candidates.application_link_id points at links), so a brand
      // that has ever had sourcing run on a campaign failed the whole wipe
      // with a foreign key violation at the products step.
      ["sourcing_outreach_events", "DELETE FROM sourcing_outreach_events WHERE product_id IN (SELECT id FROM products WHERE user_id = $1) OR sourcing_candidate_id IN (SELECT id FROM sourcing_candidates WHERE product_id IN (SELECT id FROM products WHERE user_id = $1))"],
      ["sourcing_replies", "DELETE FROM sourcing_replies WHERE product_id IN (SELECT id FROM products WHERE user_id = $1) OR sourcing_candidate_id IN (SELECT id FROM sourcing_candidates WHERE product_id IN (SELECT id FROM products WHERE user_id = $1))"],
      ["sourcing_agent_events", "DELETE FROM sourcing_agent_events WHERE product_id IN (SELECT id FROM products WHERE user_id = $1) OR sourcing_agent_id IN (SELECT id FROM sourcing_agents WHERE product_id IN (SELECT id FROM products WHERE user_id = $1))"],
      ["sourcing_contact_log", "DELETE FROM sourcing_contact_log WHERE product_id IN (SELECT id FROM products WHERE user_id = $1) OR sourcing_run_id IN (SELECT id FROM sourcing_runs WHERE product_id IN (SELECT id FROM products WHERE user_id = $1))"],
      ["sourcing_candidates", "DELETE FROM sourcing_candidates WHERE user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      // Another brand's candidate can still point at one of this brand's links
      // (application_link_id, NO ACTION). The main app's purge unlinks it the
      // same way (permanentlyDeleteUserData).
      ["sourcing_candidates (unlinked)", "UPDATE sourcing_candidates SET application_link_id = NULL WHERE application_link_id IN (SELECT id FROM links WHERE brand_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1))", "sourcing_candidates"],
      ["sourcing_agents", "DELETE FROM sourcing_agents WHERE created_by_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["sourcing_runs", "DELETE FROM sourcing_runs WHERE created_by_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["sourcing_plans", "DELETE FROM sourcing_plans WHERE updated_by_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["sourcing_email_notifications", "DELETE FROM sourcing_email_notifications WHERE brand_user_id = $1"],
      ["campaign_matches", "DELETE FROM campaign_matches WHERE product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["product_variants", "DELETE FROM product_variants WHERE product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["product_files", "DELETE FROM product_files WHERE product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["sample_requests", "DELETE FROM sample_requests WHERE product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["invitations", "DELETE FROM invitations WHERE brand_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["short_links", "DELETE FROM short_links WHERE created_by_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      // Fees charged on approval (main app #372). link_id cascades from links,
      // but brand_user_id has no foreign key, so a fee whose link is gone
      // already would stay behind.
      ["creator_fee_charges", "DELETE FROM creator_fee_charges WHERE brand_user_id = $1 OR link_id IN (SELECT id FROM links WHERE brand_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1))"],
      // Private campaign invite links (#379). Both keys cascade; deleted here so
      // the count shows.
      ["invite_links", "DELETE FROM invite_links WHERE brand_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      // Autopilot rows key on the campaign or the brand without a foreign key,
      // so nothing cascades to them.
      ["autopilot_picks", "DELETE FROM autopilot_picks WHERE product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["autopilot_chats", "DELETE FROM autopilot_chats WHERE brand_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["autopilot_draft_edits", "DELETE FROM autopilot_draft_edits WHERE user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["autopilot_first_drafts", "DELETE FROM autopilot_first_drafts WHERE user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["links", "DELETE FROM links WHERE brand_user_id = $1 OR product_id IN (SELECT id FROM products WHERE user_id = $1)"],
      ["chats", "DELETE FROM chats WHERE brand_user_id = $1"],
      ["external_creator_invites", "DELETE FROM external_creator_invites WHERE brand_user_id = $1"],
      ["external_creator_links", "DELETE FROM external_creator_links WHERE brand_user_id = $1"],
      ["external_creator_chats", "DELETE FROM external_creator_chats WHERE brand_user_id = $1"],
      ["payouts", "DELETE FROM payouts WHERE brand_id = $1"],
      ["payout_settings", "DELETE FROM payout_settings WHERE brand_id = $1"],
      ["brand_fee_rates", "DELETE FROM brand_fee_rates WHERE brand_id = $1"],
      ["brand_email_notifications", "DELETE FROM brand_email_notifications WHERE brand_user_id = $1"],
      ["brand_referrals", "DELETE FROM brand_referrals WHERE referrer_user_id = $1 OR referee_user_id = $1"],
      ["referrals", "DELETE FROM referrals WHERE referrer_user_id = $1 OR referee_user_id = $1"],
      ["products", "DELETE FROM products WHERE user_id = $1"],
      // The catalogue (main app #376). On dev today shop_products cascades from
      // users and brands, shop_product_variants from shop_products, and a
      // campaign's shop_product_id is SET NULL, so these two only make the
      // counts show — and keep the wipe working on a database created before
      // those cascades. After products, before brands/users.
      ["shop_product_variants", "DELETE FROM shop_product_variants WHERE shop_product_id IN (SELECT id FROM shop_products WHERE user_id = $1)"],
      ["shop_products", "DELETE FROM shop_products WHERE user_id = $1"],
      // Card billing (#371): both cascade from users; explicit for the counts.
      ["billing_invoices", "DELETE FROM billing_invoices WHERE user_id = $1"],
      ["app_subscriptions", "DELETE FROM app_subscriptions WHERE user_id = $1"],
      // Saved creators and named lists: brand_user_id has no foreign key.
      // brand_creator_list_members cascades from its list.
      ["brand_creator_lists", "DELETE FROM brand_creator_lists WHERE brand_user_id = $1"],
      ["brand_saved_creators", "DELETE FROM brand_saved_creators WHERE brand_user_id = $1"],
      ["brands", "DELETE FROM brands WHERE user_id = $1"],
      ["users", "DELETE FROM users WHERE id = $1"],
    ];

    // A step whose table this database doesn't have (a main-app feature it has
    // not been given yet) is skipped rather than failing the whole wipe.
    // Everything that references users/brands/products/links and is not named
    // here cascades (checked against the dev schema, 13 Oct 2026): payout_holds,
    // connect_account_issues, collaborations, creator_reviews, chat_* and the
    // rest of the ON DELETE CASCADE children.
    const tables = [...new Set(steps.map(([label, , table]) => table || label))];
    const { rows: present } = await client.query(
      `SELECT t FROM unnest($1::text[]) AS t WHERE to_regclass('public.' || t) IS NOT NULL`, [tables],
    );
    const exists = new Set(present.map((r) => r.t));

    await client.query("BEGIN");
    const deleted = {};
    for (const [label, sql, table] of steps) {
      if (!exists.has(table || label)) continue;
      const r = await client.query(sql, [userId]);
      deleted[label] = r.rowCount;
    }
    await client.query("COMMIT");

    console.log(
      `[brand-wipe] admin=${admin?.email || "?"} dev user=${userId} brand=${brandId || "-"} ` +
      `store=${JSON.stringify(storeName)} deleted=${JSON.stringify(deleted)}`,
    );
    return { user_id: userId, brand_id: brandId, store_name: storeName, email, target_db: "dev", deleted };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Reverse a soft-delete. Runs in one transaction, mirroring the main app's
// RestoreUserAccount (service-grpc/services/users_service.go): clear the user's
// deletion sentinel + schedule, then re-activate the brand (and any influencer)
// profile rows. Ended links/collaborations are NOT reactivated — same as the
// main app; the brand re-onboards its links from the restored dashboard.
// Allowed on prod: recovering a real brand before purge is the point.
async function restoreBrand(userId, admin, dbTarget) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }

  const pool = await getCloudSqlPool(dbTarget);
  const client = await pool.connect();
  try {
    // Capture pre-restore state for the audit log + operator feedback. The
    // active check runs in SQL (don't trust JS parsing of 'infinity').
    const { rows: found } = await client.query(
      `SELECT u.email,
              u.deletion_scheduled_for,
              u.deletion_reason,
              (u.deleted = ${USER_ACTIVE})                      AS already_active,
              (u.deletion_scheduled_for IS NOT NULL
                 AND u.deletion_scheduled_for <= NOW())         AS purge_overdue,
              b.id         AS brand_id,
              b.store_name
         FROM users u
         LEFT JOIN brands b ON b.user_id = u.id
        WHERE u.id = $1 AND u.role = ${ROLE_BRAND}`,
      [userId],
    );
    if (!found.length) {
      const e = new Error("Brand user not found"); e.status = 404; throw e;
    }
    const pre = found[0];
    if (pre.already_active) {
      const e = new Error("Brand is already active — nothing to restore"); e.status = 409; throw e;
    }

    await client.query("BEGIN");
    const uRes = await client.query(
      `UPDATE users
          SET deleted                = ${USER_ACTIVE},
              deletion_scheduled_for = NULL,
              deletion_reason        = ''
        WHERE id = $1 AND deleted <> ${USER_ACTIVE}`,
      [userId],
    );
    // 0 rows means the purge job or a concurrent restore beat us to it.
    if (uRes.rowCount === 0) {
      await client.query("ROLLBACK");
      const e = new Error("Brand is no longer soft-deleted (already restored or purged)"); e.status = 409; throw e;
    }
    const bRes = await client.query(
      `UPDATE brands
          SET deleted = ${ENTITY_ACTIVE}, updated = NOW()
        WHERE user_id = $1 AND deleted <> ${ENTITY_ACTIVE}`,
      [userId],
    );
    // Defensive: a brand user shouldn't have an influencer row, but if the
    // account was ever both, keep the two profiles in sync like the main app.
    await client.query(
      `UPDATE influencers
          SET deleted = ${ENTITY_ACTIVE}
        WHERE user_id = $1 AND deleted <> ${ENTITY_ACTIVE}`,
      [userId],
    );
    await client.query("COMMIT");

    console.log(
      `[brand-restore] admin=${admin?.email || "?"} db=${dbTarget} user=${userId} ` +
      `brand=${pre.brand_id || "-"} store=${JSON.stringify(pre.store_name)} ` +
      `was_scheduled_for=${pre.deletion_scheduled_for ? new Date(pre.deletion_scheduled_for).toISOString() : "-"} ` +
      `purge_overdue=${pre.purge_overdue} reason=${JSON.stringify(pre.deletion_reason || "")}`,
    );
    return {
      user_id: userId,
      brand_id: pre.brand_id,
      store_name: pre.store_name,
      email: pre.email,
      target_db: dbTarget,
      brands_restored: bRes.rowCount,
      was_scheduled_for: pre.deletion_scheduled_for,
      purge_overdue: pre.purge_overdue,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function setStartupProgramme(userId, body) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }
  const enabled = Boolean(body.enabled);
  const { rows } = await cloudSqlQuery(
    `UPDATE brands
        SET startup_programme = $2,
            updated           = NOW()
      WHERE user_id = $1
        AND deleted = ${ENTITY_ACTIVE}
      RETURNING startup_programme`,
    [userId, enabled],
  );
  if (rows.length === 0) {
    const e = new Error("No active brand found for that user"); e.status = 404; throw e;
  }
  return { startup_programme: rows[0].startup_programme };
}

async function setBrandHidden(userId, body) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }
  const hidden = Boolean(body.hidden);
  const { rows } = await cloudSqlQuery(
    `UPDATE brands
        SET hidden  = $2,
            updated = NOW()
      WHERE user_id = $1
        AND deleted = ${ENTITY_ACTIVE}
      RETURNING hidden`,
    [userId, hidden],
  );
  if (rows.length === 0) {
    const e = new Error("No active brand found for that user"); e.status = 404; throw e;
  }
  return { hidden: rows[0].hidden };
}

// Plan rank by price tier (from users.account_id). Higher = "more paying".
// Card plans (stripe_<plan>_<period>, GBP) rank with the Shopify plan of the
// same price: Scale £499 with $499, Growth £199 with $199, Starter £99 with $99.
const BRAND_PRICE_RANK_SQL = `CASE
  WHEN u.account_id LIKE '%shopify_499%' OR u.account_id LIKE '%shopify_4970%' OR u.account_id LIKE '%shopify_299%' THEN 100
  WHEN u.account_id LIKE 'stripe\\_scale\\_%' THEN 100
  WHEN u.account_id LIKE '%shopify_199%' THEN 90
  WHEN u.account_id LIKE 'stripe\\_growth\\_%' THEN 90
  WHEN u.account_id LIKE '%shopify_99%'  THEN 80
  WHEN u.account_id LIKE 'stripe\\_starter\\_%' THEN 80
  WHEN u.account_id = 'shopify_free_plan' THEN 50
  WHEN COALESCE(u.account_id, '') = '' AND u.created >= NOW() - INTERVAL '14 days' THEN 40
  WHEN COALESCE(u.account_id, '') = '' THEN 10
  ELSE 0
END`;

// Active Linkable grant (activated, still running) and offered-but-not-started
// grant — used by the merged Subscription filter's "granted"/"offered" options.
// A grant always has trial_plan_name: a trial without one is the brand's own
// (a card or Shopify trial, or the card-less sign-up trial of before 10 Dec,
// QA tracker 2 row 227), never a grant.
const BRAND_TRIAL_ACTIVE_SQL   = `(COALESCE(b.trial_plan_name, '') <> '' AND b.trial_activation_date > '-infinity'::timestamptz AND b.trial_expiration_date > NOW())`;
const BRAND_TRIAL_GRANTED_SQL  = `(COALESCE(b.trial_plan_name, '') <> '' AND COALESCE(b.trial_activation_date, '-infinity'::timestamptz) = '-infinity'::timestamptz)`;

// Sorting the Subscription column has to honour the state the pill shows: a
// cancelled or payment-frozen $499 brand must not sort above a paying $199 one.
const brandPlanRankSql = (hasAppSubs) => hasAppSubs ? `CASE
  WHEN asub.status IN ('CANCELLED', 'CANCELED', 'EXPIRED', 'DECLINED') OR asub.cancelled_at IS NOT NULL THEN 20
  WHEN asub.status = 'FROZEN' THEN 30
  WHEN asub.status = 'ACTIVE' AND COALESCE(asub.price_amount, 0) = 0 THEN 50
  ELSE ${BRAND_PRICE_RANK_SQL}
END` : BRAND_PRICE_RANK_SQL;

// The trial the brand is actually in: the Shopify subscription's trial end when
// mirrored, else brands.trial_expiration_date (Linkable grants). The pill reads
// the same pair, so the "In trial" filter and the pill now agree.
const brandTrialEndSql = (hasAppSubs) => hasAppSubs
  ? `COALESCE(asub.trial_ends_at, NULLIF(b.trial_expiration_date, '-infinity'::timestamptz))`
  : `NULLIF(b.trial_expiration_date, '-infinity'::timestamptz)`;

const brandSorts = (hasAppSubs) => ({
  store_name:      `LOWER(COALESCE(b.store_name, ''))`,
  email:           `LOWER(u.email)`,
  owner_name:      `LOWER(TRIM(COALESCE(b.first_name, '') || ' ' || COALESCE(b.last_name, '')))`,
  user_created:    `u.created`,
  last_sign_in:    `sig.last_sign_in`,
  source:          SIGNUP_SOURCE_SORT,
  // Merged Subscription column: rank by "how paying" (paid tier > trial > none).
  subscription:    brandPlanRankSql(hasAppSubs),
});

// A card plan (main app #371) is paying once Stripe has billed it and in trial
// while Stripe says trialing; its trial is Stripe's, not brands.trial_*.
const cardPayingSql = `(${CARD_PLAN_SQL} AND asub.provider = 'stripe' AND asub.stripe_status <> 'trialing')`;
const cardTrialSql = `(${CARD_PLAN_SQL} AND asub.provider = 'stripe' AND asub.stripe_status = 'trialing')`;

const brandFilters = (hasAppSubs, card = false) => ({
  store_name:      textFilter("b.store_name", "b.store_website"),
  email:           textFilter("u.email"),
  owner_name:      textFilter(`(COALESCE(b.first_name, '') || ' ' || COALESCE(b.last_name, ''))`),
  user_created:    dateFilter("u.created"),
  last_sign_in:    dateFilter("sig.last_sign_in"),
  // Where the brand came from (lib/signupSource.js).
  source:          signupSourceFilter,
  // Merged Subscription column. "trial" is any brand on a paid plan still inside
  // its free trial (standard or granted-via-Shopify); "granted" narrows to an
  // active Linkable grant; "offered" is a grant not yet started. These overlap
  // by design (they are different lenses on the same rows).
  subscription: enumFilter({
    paying:  `((u.account_id ~ '^shopify_[0-9]+' AND COALESCE(${brandTrialEndSql(hasAppSubs)} > NOW(), false) = false)${card ? ` OR ${cardPayingSql}` : ""})`,
    trial:   `((u.account_id ~ '^shopify_[0-9]+' AND COALESCE(${brandTrialEndSql(hasAppSubs)} > NOW(), false) = true)${card ? ` OR ${cardTrialSql}` : ""})`,
    granted: BRAND_TRIAL_ACTIVE_SQL,
    offered: BRAND_TRIAL_GRANTED_SQL,
    no_plan: `(COALESCE(u.account_id, '') = '' OR u.account_id IN ('shopify_free_plan', 'free_plan'))`,
  }),
  // Marketplace visibility (brands.hidden, set from Manage). Not a column
  // filter: the page sends it from a select beside the search box.
  visibility: enumFilter({
    visible: `COALESCE(b.hidden, false) = false`,
    hidden:  `COALESCE(b.hidden, false) = true`,
  }),
});

// Team members (brand_members, main app brand teams) are not brands: a person
// a brand invited signs in as a brand user but has no brand of her own, so the
// list leaves her out and shows her on her brand's row instead (`team`, the
// members' emails and roles). Searching a member's email finds her brand.
// Someone with her own brand who also sits on another team keeps her own row.
const NOT_A_TEAM_SEAT = `NOT (b.id IS NULL AND u.id IN (SELECT user_id FROM brand_members))`;

function teamSelect(schema) {
  return `${schema.brandMembers ? "tmm.members" : "NULL::json"} AS team,`;
}

function teamJoin(schema) {
  if (!schema.brandMembers) return "";
  return `LEFT JOIN LATERAL (
         SELECT json_agg(json_build_object('user_id', mu.id, 'email', mu.email, 'role', m.role)
                         ORDER BY m.created) AS members
           FROM brand_members m
           JOIN users mu ON mu.id = m.user_id AND mu.deleted = ${USER_ACTIVE}
          WHERE m.brand_id = b.id
       ) tmm ON true`;
}

// A brand that came in on a creator's pitch and has not set up her store has
// no store name, but we know the name the creators pitched her under: from the
// pitch link she first landed on, else a pitch sent to her address. Worked out
// only for rows whose store name is empty; needs pitches + pitch_brands on the
// target (mainAppSchema), else it reads NULL.
function unnamedSelect(schema) {
  return `${schema.pitches ? "pb.name" : "NULL"} AS pitched_as,`;
}

function unnamedJoins(schema) {
  if (!schema.pitches) return "";
  const fromLink = schema.signupAttributions
    ? `p.token = SUBSTRING(COALESCE(sa.landing_path, '') FROM '^/p/([^/?#]+)') OR`
    : "";
  return `LEFT JOIN LATERAL (
         SELECT NULLIF(pbr.name, '') AS name
           FROM pitches p
           JOIN pitch_brands pbr ON pbr.id = p.pitch_brand_id
          WHERE COALESCE(b.store_name, '') = ''
            AND (${fromLink}
                 LOWER(p.sent_to) = LOWER(u.email)
                 OR LOWER(p.contact_email) = LOWER(u.email))
          ORDER BY p.sent_at DESC NULLS LAST
          LIMIT 1
       ) pb ON true`;
}

async function listBrands(query) {
  const { q = "", limit = "50", offset = "0" } = query;
  const params = [Number(limit) || 50, Number(offset) || 0];
  let where = `u.role = ${ROLE_BRAND} AND u.deleted = ${USER_ACTIVE}`;

  // Pull the brand's authoritative Shopify subscription from app_subscriptions
  // when the table exists on this target. Prefer an ACTIVE row, else the most
  // recently synced (so a lone CANCELLED/EXPIRED row still surfaces as such).
  const hasAppSubs = await appSubscriptionsAvailable();
  // Card plans (provider 'stripe') where the target has card billing.
  const schema = { ...(await mainAppSchema()), appSubscriptions: hasAppSubs };
  const card = hasAppSubs && schema.cardBilling;
  if (schema.brandMembers) where += ` AND ${NOT_A_TEAM_SEAT}`;
  if (q) {
    params.push(`%${q}%`);
    const memberMatch = schema.brandMembers
      ? ` OR b.id IN (SELECT m.brand_id FROM brand_members m JOIN users mu ON mu.id = m.user_id WHERE mu.email ILIKE $3)`
      : "";
    where += ` AND (u.email ILIKE $3 OR b.store_name ILIKE $3 OR b.store_website ILIKE $3 OR b.first_name ILIKE $3 OR b.last_name ILIKE $3${memberMatch})`;
  }
  // What the app does now with a trial that has no card behind it (row 227).
  const cardTrialOn = await cardTrialSwitchOn();
  for (const cond of filterConditions(parseColumnFilters(query), brandFilters(hasAppSubs, card), params)) {
    where += ` AND ${cond}`;
  }
  const orderBy = orderBySql(query, brandSorts(hasAppSubs), "u.created DESC");
  const subSelect = hasAppSubs
    ? `asub.status              AS sub_status,
            asub.name                AS sub_name,
            asub.test                AS sub_test,
            asub.price_amount        AS sub_price_amount,
            asub.price_currency      AS sub_price_currency,
            asub.trial_ends_at       AS sub_trial_ends_at,
            asub.current_period_end  AS sub_current_period_end,
            asub.cancelled_at        AS sub_cancelled_at,
            asub.provider            AS sub_provider,
            asub.stripe_status       AS sub_stripe_status,
            asub.cancel_at_period_end AS sub_cancel_at_period_end,`
    : `NULL AS sub_status, NULL AS sub_name, NULL AS sub_test,
            NULL AS sub_provider, NULL AS sub_stripe_status, NULL AS sub_cancel_at_period_end,
            NULL::numeric AS sub_price_amount, NULL AS sub_price_currency,
            NULL::timestamptz AS sub_trial_ends_at, NULL::timestamptz AS sub_current_period_end,
            NULL::timestamptz AS sub_cancelled_at,`;
  // Prefer a genuinely-live subscription: ACTIVE *and* never cancelled. A row
  // can carry status='ACTIVE' while cancelled_at is set (an out-of-order
  // Shopify webhook that arrived after the cancellation) — treating that as
  // live would show a cancelled brand as still trialing, so it must not win.
  // Otherwise fall back to the most recently created subscription, which
  // reflects the current state. With card billing, the row of the provider
  // account_id names (stripe_… = card) wins first. See subscriptionLateral.
  const subJoin = subscriptionLateral(schema,
    "status, name, test, price_amount, price_currency, trial_ends_at, current_period_end, cancelled_at");

  return cloudSqlQuery(
    `SELECT COUNT(*) OVER()::int AS total_count,
            u.id          AS user_id,
            u.email,
            u.created     AS user_created,
            u.role,
            u.account_id,
            ${subSelect}
            b.id          AS brand_id,
            b.store_name,
            b.store_website,
            b.first_name,
            b.last_name,
            b.logo_pic_name,
            b.location,
            b.niche,
            b.trial_plan_name,
            b.trial_days,
            b.trial_interval,
            b.trial_activation_date,
            b.trial_expiration_date,
            ${trialLacksCardSql(schema)} AS trial_lacks_card,
            ${cardTrialOn ? "true" : "false"} AS card_trial_on,
            b.startup_programme,
            COALESCE(b.hidden, false) AS hidden,
            sig.last_sign_in,
            src.source,
            src.source_detail,
            ${unnamedSelect(schema)}
            ${teamSelect(schema)}
            COALESCE(camp.n, 0)::int    AS active_campaigns,
            COALESCE(prom.n, 0)::int    AS active_promoters,
            COALESCE(lk.clicks, 0)::int AS total_clicks,
            COALESCE(rev.amount, 0)     AS total_revenue,
            COALESCE(rev.currency, '')  AS revenue_currency
       FROM users u
       LEFT JOIN brands b ON b.user_id = u.id
                          AND b.deleted = ${ENTITY_ACTIVE}
       LEFT JOIN LATERAL (
         -- Last real sign-in: max(tokens.created) excluding admin_impersonation
         -- tokens minted from /users (state = 'admin_impersonation:<email>').
         -- Real OAuth tokens are inserted with user_id='000…0' and identify the
         -- user via sub/email instead, so join on those.
         SELECT MAX(t.created) AS last_sign_in
           FROM tokens t
          WHERE ((COALESCE(u.sub, '') <> '' AND t.sub = u.sub)
                 OR t.email = u.email)
            AND (t.state IS NULL OR t.state NOT LIKE 'admin_impersonation:%')
       ) sig ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS n FROM products p
          WHERE p.user_id = u.id
            AND p.status = ${PRODUCT_STATUS_ACTIVE}
            AND p.deleted = ${ENTITY_ACTIVE}
       ) camp ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(DISTINCT l.influencer_user_id) AS n FROM links l
          WHERE l.brand_user_id = u.id
            AND l.status = ${LINK_STATUS_ACCEPTED}
            AND l.deleted = ${ENTITY_ACTIVE}
       ) prom ON true
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(l.clicks_counter), 0) AS clicks FROM links l
          WHERE l.brand_user_id = u.id
            AND l.deleted = ${ENTITY_ACTIVE}
       ) lk ON true
       LEFT JOIN LATERAL (
         SELECT SUM(o.shopify_amount) AS amount,
                MAX(o.shopify_currency) AS currency
           FROM orders o
           JOIN links l ON l.id = o.link_id
          WHERE l.brand_user_id = u.id
            AND o.deleted = ${ENTITY_ACTIVE}
       ) rev ON true
       ${subJoin}
       ${signupSourceJoin(schema)}
       ${unnamedJoins(schema)}
       ${teamJoin(schema)}
       WHERE ${where}
       ORDER BY ${orderBy}
       LIMIT $1 OFFSET $2`,
    params,
  );
}

// Soft-deleted brands (users.deleted <> 'infinity'). Deliberately lighter than
// listBrands — no revenue/click/campaign rollups, since a purge-bound row's
// stats aren't actionable. Ordered by urgency (soonest scheduled purge first).
// Brand join is unfiltered because a soft-deleted brand's `b.deleted` is a real
// timestamp, not the ENTITY_ACTIVE sentinel.
async function listDeletedBrands(query) {
  const { q = "", limit = "100", offset = "0" } = query;
  const params = [Number(limit) || 100, Number(offset) || 0];
  let where = `u.role = ${ROLE_BRAND} AND u.deleted <> ${USER_ACTIVE} AND u.deleted <> '-infinity'::timestamptz`;
  if (q) {
    params.push(`%${q}%`);
    where += ` AND (u.email ILIKE $3 OR b.store_name ILIKE $3 OR b.store_website ILIKE $3 OR b.first_name ILIKE $3 OR b.last_name ILIKE $3)`;
  }
  return cloudSqlQuery(
    `SELECT COUNT(*) OVER()::int AS total_count,
            u.id          AS user_id,
            u.email,
            u.created     AS user_created,
            u.role,
            u.account_id,
            u.deleted     AS user_deleted,
            u.deletion_scheduled_for,
            u.deletion_reason,
            CASE WHEN u.deletion_scheduled_for IS NULL THEN NULL
                 ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (u.deletion_scheduled_for - NOW())) / 86400))::int
            END           AS days_until_purge,
            (u.deletion_scheduled_for IS NOT NULL AND u.deletion_scheduled_for <= NOW()) AS purge_overdue,
            b.id          AS brand_id,
            b.store_name,
            b.store_website,
            b.first_name,
            b.last_name,
            b.logo_pic_name,
            b.location,
            b.niche
       FROM users u
       LEFT JOIN brands b ON b.user_id = u.id
      WHERE ${where}
      ORDER BY u.deletion_scheduled_for ASC NULLS LAST, u.deleted DESC
      LIMIT $1 OFFSET $2`,
    params,
  );
}

// Followers is a text column that can hold garbage (literally "undefined"),
// so strip to digits and NULL out anything non-numeric before casting.
const CREATOR_FOLLOWERS_SQL =
  `NULLIF(REGEXP_REPLACE(COALESCE(i.instagram_followers_count, ''), '[^0-9]', '', 'g'), '')::bigint`;
const CREATOR_NAME_SQL =
  `COALESCE(NULLIF(TRIM(COALESCE(i.first_name, '') || ' ' || COALESCE(i.last_name, '')), ''), i.instagram_name, '')`;

// location_country is free text — "United Kingdom", but also "London, United
// Kingdom" or "New York City, New York, United States" — so the country is
// the part after the last comma.
const CREATOR_COUNTRY_SQL =
  `NULLIF(TRIM(REGEXP_REPLACE(COALESCE(i.location_country, ''), '^.*,', '')), '')`;
// Engagement rate is text too ("6.771"); anything that is not a plain number
// counts as unknown rather than failing the cast.
const CREATOR_ER_SQL =
  `CASE WHEN i.instagram_engagement_rate ~ '^\\s*[0-9]+(\\.[0-9]+)?\\s*$' THEN TRIM(i.instagram_engagement_rate)::numeric END`;
// The same sources the avatar is drawn from (see /creators below).
const CREATOR_HAS_PHOTO_SQL =
  `COALESCE(COALESCE(i.profile_pic_name, '') <> '' OR i.instagram_profile_image LIKE 'influencer/profile/image/%' OR i.instagram_profile_image ~ '^https?://', false)`;
// influencers.niche holds one or more keys, " | "-separated, mostly upper case.
const CREATOR_NICHES_SQL =
  `string_to_array(UPPER(REPLACE(COALESCE(i.niche, ''), ' ', '')), '|')`;
// Read through to_jsonb: the column is not on every database (see listCreators).
const CREATOR_RULED_OUT_SQL = `(to_jsonb(i) ->> 'disqualified_at') IS NOT NULL`;
// Never signed up: an account the main app made for her, from a brand's invite
// or our outreach, that she never took up: users.status 1 (the main app's
// SignedUpUserSQL rule) and no sign in of her own (sig, the lateral in
// listCreators). A real sign up that stopped at its first step is status 1 too,
// but she signed in. The made-for-her account has a name and a handle, so
// opening it lands on the sign up's last step and reads like a sign up
// abandoned there.
const CREATOR_NEVER_SIGNED_UP_SQL = `(COALESCE(u.status, 0) = 1 AND sig.last_sign_in IS NULL)`;
// Taken off this page by an operator (sql/ops_hidden_users.sql).
const CREATOR_OPS_HIDDEN_SQL = `EXISTS (SELECT 1 FROM ops_hidden_users oh WHERE oh.user_id = u.id)`;
// Held back by the main app's sign up checks (postgres.CreatorGateHiddenSQL):
// on "You're on the list", or hidden from brands after a failed check.
const CREATOR_GATE_HELD_SQL = `EXISTS (SELECT 1 FROM creator_gate cg WHERE cg.user_id = u.id
  AND (cg.verdict = 'failed' OR (cg.gated AND cg.verdict <> 'passed')))`;
// Let in by the team. Through to_jsonb: approved_at arrives with a promotion.
const CREATOR_GATE_APPROVED_SQL = `EXISTS (SELECT 1 FROM creator_gate cg WHERE cg.user_id = u.id
  AND (to_jsonb(cg) ->> 'approved_at') IS NOT NULL)`;

const CREATOR_SORTS = {
  creator_name:              `LOWER(${CREATOR_NAME_SQL})`,
  email:                     `LOWER(u.email)`,
  instagram_username:        `LOWER(REGEXP_REPLACE(COALESCE(i.instagram_username, ''), '^@+', ''))`,
  instagram_followers_count: CREATOR_FOLLOWERS_SQL,
  last_sign_in:              `sig.last_sign_in`,
  user_created:              `u.created`,
  source:                    SIGNUP_SOURCE_SORT,
};

const CREATOR_FILTERS = {
  creator_name:              textFilter(CREATOR_NAME_SQL, "i.instagram_name"),
  email:                     textFilter("u.email"),
  instagram_username:        textFilter("i.instagram_username"),
  instagram_followers_count: minNumberFilter(CREATOR_FOLLOWERS_SQL),
  last_sign_in:              dateFilter("sig.last_sign_in"),
  user_created:              dateFilter("u.created"),
  // Where she came from (lib/signupSource.js).
  source:                    signupSourceFilter,
  // "none" = no country / no niche on file; anything else is one value from
  // /creators/facets.
  country: (params, raw) => {
    if (raw === "none") return `${CREATOR_COUNTRY_SQL} IS NULL`;
    params.push(raw);
    return `LOWER(${CREATOR_COUNTRY_SQL}) = LOWER($${params.length})`;
  },
  niche: (params, raw) => {
    if (raw === "none") return `COALESCE(TRIM(i.niche), '') = ''`;
    params.push(String(raw).toUpperCase());
    return `$${params.length} = ANY(${CREATOR_NICHES_SQL})`;
  },
  engagement_rate: numberFilter(CREATOR_ER_SQL),
  photo:  enumFilter({ yes: CREATOR_HAS_PHOTO_SQL, no: `NOT ${CREATOR_HAS_PHOTO_SQL}` }),
  status: enumFilter({
    ruled_out: CREATOR_RULED_OUT_SQL,
    active: `NOT ${CREATOR_RULED_OUT_SQL}`,
    invited: CREATOR_NEVER_SIGNED_UP_SQL,
    signed_up: `NOT ${CREATOR_NEVER_SIGNED_UP_SQL}`,
  }),
  gate:   enumFilter({ held: CREATOR_GATE_HELD_SQL, approved: CREATOR_GATE_APPROVED_SQL }),
  // Sent by the page unless Show Hidden is on, like brands.visibility.
  visibility: enumFilter({ visible: `NOT ${CREATOR_OPS_HIDDEN_SQL}`, hidden: CREATOR_OPS_HIDDEN_SQL }),
};

// The choices the creator Country and Niche filters offer: every value on
// file, with how many active creators carry it, most common first.
async function creatorFacets() {
  const from = `FROM users u
       LEFT JOIN influencers i ON i.user_id = u.id AND i.deleted = ${ENTITY_ACTIVE}`;
  const active = `u.role = ${ROLE_INFLUENCER} AND u.deleted = ${USER_ACTIVE}`;
  const [countries, niches] = await Promise.all([
    cloudSqlQuery(
      `SELECT ${CREATOR_COUNTRY_SQL} AS value, COUNT(*)::int AS count ${from}
        WHERE ${active}
        GROUP BY 1 ORDER BY 2 DESC, 1`,
    ),
    cloudSqlQuery(
      `SELECT n AS value, COUNT(DISTINCT u.id)::int AS count ${from}
        CROSS JOIN LATERAL unnest(${CREATOR_NICHES_SQL}) AS n
        WHERE ${active} AND n <> ''
        GROUP BY 1 ORDER BY 2 DESC, 1`,
    ),
  ]);
  return { countries: countries.rows, niches: niches.rows };
}

async function listCreators(query) {
  const { q = "", limit = "50", offset = "0" } = query;
  const params = [Number(limit) || 50, Number(offset) || 0];
  let where = `u.role = ${ROLE_INFLUENCER} AND u.deleted = ${USER_ACTIVE}`;
  if (q) {
    params.push(`%${q}%`);
    where += ` AND (u.email ILIKE $3 OR i.instagram_username ILIKE $3 OR i.first_name ILIKE $3 OR i.last_name ILIKE $3 OR i.instagram_name ILIKE $3)`;
  }
  for (const cond of filterConditions(parseColumnFilters(query), CREATOR_FILTERS, params)) {
    where += ` AND ${cond}`;
  }
  const orderBy = orderBySql(query, CREATOR_SORTS, "u.created DESC");
  // Her open payout hold (main app payments part 2), where the target has
  // payout_holds; the Users page shows Hold/Release only when it does.
  const schema = await mainAppSchema();
  const { payoutHolds } = schema;
  const holdCols = payoutHolds
    ? `true AS payout_holds_available,
            (ph.id IS NOT NULL) AS payouts_held,
            COALESCE(ph.reason, '') AS payout_hold_reason,
            ph.held_by AS payout_held_by,
            ph.held_at AS payout_held_at,`
    : `false AS payout_holds_available, false AS payouts_held, '' AS payout_hold_reason,
            NULL AS payout_held_by, NULL::timestamptz AS payout_held_at,`;
  // An open "look at this creator" flag from the main app (repeated deadline
  // pauses, QA 233), where the target has creator_review_flags.
  const flagCols = schema.reviewFlags
    ? `rf.flagged_at AS review_flagged_at,
            COALESCE(rf.detail, '') AS review_flag_detail,`
    : `NULL::timestamptz AS review_flagged_at, '' AS review_flag_detail,`;
  const flagJoin = schema.reviewFlags
    ? `LEFT JOIN LATERAL (
         SELECT f.flagged_at, f.detail FROM creator_review_flags f
          WHERE f.user_id = u.id AND f.reviewed_at IS NULL
          ORDER BY f.flagged_at DESC
          LIMIT 1
       ) rf ON true`
    : "";
  const holdJoin = payoutHolds
    ? `LEFT JOIN LATERAL (
         SELECT h.id, h.reason, h.held_by, h.held_at FROM payout_holds h
          WHERE h.creator_user_id = u.id AND h.released_at IS NULL
          LIMIT 1
       ) ph ON true`
    : "";
  return cloudSqlQuery(
    `SELECT COUNT(*) OVER()::int AS total_count,
            u.id          AS user_id,
            u.email,
            u.created     AS user_created,
            u.role,
            i.id          AS influencer_id,
            i.first_name,
            i.last_name,
            i.instagram_username,
            i.instagram_name,
            i.instagram_followers_count,
            i.instagram_engagement_rate,
            i.profile_pic_name,
            i.instagram_profile_image,
            i.location_country,
            i.location_city,
            i.niche,
            -- Her connected TikTok, for the card's TikTok button.
            COALESCE(ts.username, '') AS tiktok_username,
            -- Read through to_jsonb so this query still runs against a database
            -- that has not had the column yet. Production has not: the main app
            -- creates it at boot and has not been promoted. A listing that 500s
            -- on prod to show a dev-only field is a bad trade.
            to_jsonb(i) ->> 'disqualified_at'     AS disqualified_at,
            COALESCE(to_jsonb(i) ->> 'disqualified_reason', '') AS disqualified_reason,
            ${CREATOR_OPS_HIDDEN_SQL} AS ops_hidden,
            ${CREATOR_NEVER_SIGNED_UP_SQL} AS never_signed_up,
            -- The sign up checks: held back or not, which checks failed, and
            -- whether the team let her in anyway.
            COALESCE(cg.verdict = 'failed' OR (cg.gated AND cg.verdict <> 'passed'), false) AS gate_held,
            COALESCE(cg.verdict, '') AS gate_verdict,
            COALESCE((SELECT jsonb_agg((c ->> 'title') || ': ' || (c ->> 'line'))
                        FROM jsonb_array_elements(cg.checks) c
                       WHERE c ->> 'state' = 'fail' AND c ->> 'key' <> 'category'), '[]'::jsonb) AS gate_failed,
            to_jsonb(cg) ->> 'approved_at' AS gate_approved_at,
            COALESCE(to_jsonb(cg) ->> 'approved_by', '') AS gate_approved_by,
            ${holdCols}
            ${flagCols}
            sig.last_sign_in,
            src.source,
            src.source_detail,
            COALESCE(part.n, 0)::int    AS active_partnerships,
            COALESCE(rev.amount, 0)     AS total_revenue,
            COALESCE(rev.currency, '')  AS revenue_currency
       FROM users u
       LEFT JOIN influencers i ON i.user_id = u.id
                               AND i.deleted = ${ENTITY_ACTIVE}
       LEFT JOIN creator_social_accounts ts ON ts.creator_user_id::text = u.id::text
                                           AND ts.platform = 'tiktok'
       LEFT JOIN LATERAL (
         -- Last real sign-in (excludes admin_impersonation tokens). OAuth tokens
         -- use user_id='000…0' and identify by sub/email — see brands query above.
         SELECT MAX(t.created) AS last_sign_in
           FROM tokens t
          WHERE ((COALESCE(u.sub, '') <> '' AND t.sub = u.sub)
                 OR t.email = u.email)
            AND (t.state IS NULL OR t.state NOT LIKE 'admin_impersonation:%')
       ) sig ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(DISTINCT l.brand_user_id) AS n FROM links l
          WHERE l.influencer_user_id = u.id
            AND l.status = ${LINK_STATUS_ACCEPTED}
            AND l.deleted = ${ENTITY_ACTIVE}
       ) part ON true
       LEFT JOIN LATERAL (
         SELECT SUM(o.shopify_amount) AS amount,
                MAX(o.shopify_currency) AS currency
           FROM orders o
           JOIN links l ON l.id = o.link_id
          WHERE l.influencer_user_id = u.id
            AND o.deleted = ${ENTITY_ACTIVE}
       ) rev ON true
       ${holdJoin}
       ${flagJoin}
       LEFT JOIN creator_gate cg ON cg.user_id = u.id
       ${signupSourceJoin(schema)}
       WHERE ${where}
       ORDER BY ${orderBy}
       LIMIT $1 OFFSET $2`,
    params,
  );
}

async function impersonateUser(userId, admin) {
  // Validate UUID — pg will throw an opaque error on bad input, give a cleaner one.
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id");
    e.status = 400;
    throw e;
  }

  const { rows: userRows } = await cloudSqlQuery(
    `SELECT id, email, sub, role, deleted FROM users WHERE id = $1`,
    [userId],
  );
  if (userRows.length === 0) {
    const e = new Error("User not found");
    e.status = 404;
    throw e;
  }
  const user = userRows[0];

  // Re-check active state via SQL (don't trust JS date parsing of 'infinity').
  // Main app's USER_ACTIVE is exactly 'infinity'::timestamptz; anything else is
  // either a real deletion timestamp or '-infinity' (which is wrong for users).
  const { rows: liveRows } = await cloudSqlQuery(
    `SELECT 1 FROM users WHERE id = $1 AND deleted = ${USER_ACTIVE} LIMIT 1`,
    [userId],
  );
  if (liveRows.length === 0) {
    const e = new Error("Target user is soft-deleted or in unexpected state — refusing to impersonate");
    e.status = 409;
    throw e;
  }

  // The main app's POST /users/auth requires an email on the token row.
  if (!user.email) {
    const e = new Error("Target user has no email — cannot mint session");
    e.status = 400;
    throw e;
  }

  const targetKind = user.role === ROLE_BRAND ? "brand"
    : user.role === ROLE_INFLUENCER ? "creator"
    : `role_${user.role}`;

  // Refuse impersonation if the role-specific profile (brand/influencer) row
  // is missing. Otherwise the main app's POST /users/auth path will *create*
  // an empty profile for us — which would mutate prod data.
  if (user.role === ROLE_BRAND) {
    const { rows } = await cloudSqlQuery(
      `SELECT 1 FROM brands WHERE user_id = $1 AND deleted = ${ENTITY_ACTIVE} LIMIT 1`,
      [user.id],
    );
    if (rows.length === 0) {
      const e = new Error("Brand has no active profile row — main app would auto-create one (and send welcome email). Refusing.");
      e.status = 409;
      throw e;
    }
  } else if (user.role === ROLE_INFLUENCER) {
    const { rows } = await cloudSqlQuery(
      `SELECT 1 FROM influencers WHERE user_id = $1 AND deleted = ${ENTITY_ACTIVE} LIMIT 1`,
      [user.id],
    );
    if (rows.length === 0) {
      const e = new Error("Creator has no active influencer profile row — main app would auto-create one. Refusing.");
      e.status = 409;
      throw e;
    }
  }

  // Mint a token row in the prod tokens table. Flag via `state` so this
  // session is distinguishable from real OAuth logins in the main app's DB.
  const stateMarker = `admin_impersonation:${admin.email}`;
  const { rows: tokenRows } = await cloudSqlQuery(
    `INSERT INTO tokens (user_id, email, sub, role, state)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [user.id, user.email, user.sub || "", user.role, stateMarker],
  );
  const tokenId = tokenRows[0].id;

  // Audit trail lives in prod regardless of target — admin_impersonations.admin_id
  // FKs into ops_admins (prod-only) and the table is the canonical ops audit log.
  // token_id has no FK so storing a dev token UUID here is safe.
  await cloudSqlQuery(
    `INSERT INTO admin_impersonations
       (admin_id, admin_email, target_user_id, target_email, target_role, target_kind, token_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [admin.id, admin.email, user.id, user.email, user.role, targetKind, tokenId],
    "prod",
  );

  return {
    token_id: tokenId,
    target_email: user.email,
    target_role: user.role,
    target_kind: targetKind,
    gateway_url: `${clientUrl()}/?token=${tokenId}`,
  };
}

// Valid Shopify plan names from the main app's billing config. Keeping the
// set tight prevents typos that would silently break the activation gate.
// Current picker slugs are "growth"/"scale"; "starter"/"grow" are legacy slugs
// the main app still resolves (resolvePlanKey) and are accepted for backward
// compatibility (re-grants that carry an old brand's stored plan through).
const VALID_TRIAL_PLANS = new Set(["growth", "scale", "starter", "grow"]);
const VALID_TRIAL_INTERVALS = new Set(["monthly", "annual"]);

async function grantTrial(userId, body, admin, dbTarget) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    const e = new Error("Invalid user_id"); e.status = 400; throw e;
  }
  const plan = String(body.plan || "").toLowerCase();
  const interval = String(body.interval || "").toLowerCase();
  const days = Number(body.days);
  const note = body.note ? String(body.note).slice(0, 500) : null;

  if (!VALID_TRIAL_PLANS.has(plan)) {
    const e = new Error(`plan must be one of: ${[...VALID_TRIAL_PLANS].join(", ")}`); e.status = 400; throw e;
  }
  if (!VALID_TRIAL_INTERVALS.has(interval)) {
    const e = new Error(`interval must be monthly or annual`); e.status = 400; throw e;
  }
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    const e = new Error("days must be an integer between 1 and 90"); e.status = 400; throw e;
  }

  // Verify the brand row exists, is active, and capture previous trial state
  // for the audit row. Pinned to the request's DB target.
  const { rows: brandRows } = await cloudSqlQuery(
    `SELECT b.id          AS brand_id,
            u.email,
            b.trial_plan_name,
            b.trial_days,
            b.trial_interval,
            b.trial_activation_date,
            b.trial_expiration_date
       FROM brands b
       JOIN users  u ON u.id = b.user_id
      WHERE b.user_id = $1
        AND b.deleted = ${ENTITY_ACTIVE}
      LIMIT 1`,
    [userId],
  );
  if (brandRows.length === 0) {
    const e = new Error("No active brand found for that user"); e.status = 404; throw e;
  }
  const prev = brandRows[0];

  // Re-arm the trial: write new plan/days/interval and clear the activation
  // window so the main app's `/brands/settings/subscription` page surfaces the
  // "Start Free Trial" button again. Shopify still owns the actual billing
  // state — see admin_trial_grants.sql header for the Shopify caveat.
  const { rows: updated } = await cloudSqlQuery(
    `UPDATE brands
        SET trial_plan_name       = $2,
            trial_days            = $3,
            trial_interval        = $4,
            trial_activation_date = NULL,
            trial_expiration_date = NULL,
            updated               = NOW()
      WHERE user_id = $1
        AND deleted = ${ENTITY_ACTIVE}
      RETURNING trial_plan_name, trial_days, trial_interval,
                trial_activation_date, trial_expiration_date`,
    [userId, plan, days, interval],
  );

  // Audit row goes to the same DB the brand UPDATE landed in (admin_trial_grants
  // exists in both prod and dev). Diverges from admin_impersonations (always
  // prod) by design — see server/sql/admin_trial_grants.sql header.
  await cloudSqlQuery(
    `INSERT INTO admin_trial_grants
       (admin_id, admin_email, target_user_id, target_email, target_brand_id,
        plan, days, "interval",
        previous_plan, previous_days, previous_interval,
        previous_activation, previous_expiration,
        target_db, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      admin.id, admin.email, userId, prev.email, prev.brand_id,
      plan, days, interval,
      prev.trial_plan_name, prev.trial_days, prev.trial_interval,
      prev.trial_activation_date, prev.trial_expiration_date,
      dbTarget, note,
    ],
    dbTarget,
  );

  return {
    user_id: userId,
    target_db: dbTarget,
    trial: updated[0],
    previous: {
      trial_plan_name: prev.trial_plan_name,
      trial_days: prev.trial_days,
      trial_interval: prev.trial_interval,
      trial_activation_date: prev.trial_activation_date,
      trial_expiration_date: prev.trial_expiration_date,
    },
  };
}
