// Insights: funnel alerts, Brand 360, Home time series, "Ask the data" and the
// command-palette search. Read-only against Cloud SQL (plus Supabase for the
// outbound history), mounted behind requireOpsAdmin + dbTargetMiddleware.
import { Router } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { cloudSqlQuery, getCloudSqlPool } from "../lib/cloudsql.js";
import { supabase } from "../lib/supabase.js";
import { getDefaultTeamId } from "../automation/conversation-state.js";
import { blogDb } from "../lib/blog-supabase.js";
import { commissionEarnedSql, CARD_PLAN_SQL, CARD_PLAN_TITLES, formatMoney, trialLacksCardSql, OWN_BRAND_USER_ID } from "../lib/mainAppSql.js";
import { cardTrialSwitchOn } from "../lib/featureSwitches.js";
import { mainAppSchema } from "../lib/mainAppSchema.js";
import { signupSourceJoin } from "../lib/signupSource.js";
import { draftNudge, isEmailable } from "../lib/nudge-writer.js";
import { loadRules, setRule, LIMITS as NUDGE_LIMITS } from "../lib/auto-nudge.js";
import { sendNudgeEmail, nudgeFrom, nudgeReplyTo } from "../lib/nudge-mailer.js";
import { brandHealth, loadBrandFacts, scoreBrand, snapshotHealth } from "../lib/brand-health.js";
import { inboxHealth } from "../lib/deliverability.js";

// Soft-delete sentinel used across the main app's tables.
const ND = (a) => `(${a}.deleted IS NULL OR ${a}.deleted IN ('infinity'::timestamptz, '-infinity'::timestamptz))`;
// A brand is "live" only if it is also visible in the marketplace. brands.hidden
// is what an operator sets from Manage to take a store out of circulation —
// internal stores, test shops, and brands that have uninstalled the app — and
// the Users page has always excluded them so the list reads as the live
// marketplace. The metrics did not, so a hidden test store on a $199 plan was
// counted as a quarter of MRR.
const BRAND_ACTIVE = `u.role = 2 AND u.deleted = 'infinity'::timestamptz AND b.deleted = '-infinity'::timestamptz AND COALESCE(b.hidden, false) = false`;
const LINK = { INVITED: 1, APPLIED: 2, ACCEPTED: 3, REJECTED: 4, ENDED: 5 };
// products.status 5 is a Shopify-synced product that was never launched as a campaign.
const PRODUCT_STATUS = { 0: "unset", 1: "new", 2: "active", 3: "paused", 4: "ended", 5: "not launched" };

const int = (v) => parseInt(v || 0, 10) || 0;
const num = (v) => parseFloat(v || 0) || 0;

/* ------------------------------------------------------------------ alerts */

// Each alert: { key, kind, severity: danger|warn|info, title, detail, since,
// brand: { user_id, store_name, email }, campaign?: { id, title }, href? }.
// Thresholds are days; the defaults are what an operator would chase.
export async function buildAlerts({ shipDays = 5, applyDays = 7, trialDays = 3, purgeDays = 7, staleSaleDays = 30 } = {}) {
  const alerts = [];
  const brandSel = `u.id AS user_id, b.store_name, u.email`;
  const brandJoin = `JOIN users u ON u.id = p.user_id JOIN brands b ON b.user_id = u.id`;

  const [accepted, pending, applications, trials, grace, purge, staleSales, noSample] = await Promise.all([
    // Brand accepted a sample request but never shipped it.
    cloudSqlQuery(`
      SELECT ${brandSel}, p.id AS product_id, p.title, COUNT(*) AS n, MIN(sr.updated) AS since
      FROM sample_requests sr JOIN products p ON p.id = sr.product_id ${brandJoin}
      WHERE ${BRAND_ACTIVE} AND ${ND("sr")} AND ${ND("p")} AND sr.status = 'accepted'
        AND sr.updated < NOW() - ($1 || ' days')::interval
      GROUP BY u.id, b.store_name, u.email, p.id, p.title ORDER BY since`, [shipDays]),
    // Creator asked for a sample and the brand has not answered.
    cloudSqlQuery(`
      SELECT ${brandSel}, p.id AS product_id, p.title, COUNT(*) AS n, MIN(sr.created) AS since
      FROM sample_requests sr JOIN products p ON p.id = sr.product_id ${brandJoin}
      WHERE ${BRAND_ACTIVE} AND ${ND("sr")} AND ${ND("p")} AND sr.status = 'pending'
        AND sr.created < NOW() - ($1 || ' days')::interval
      GROUP BY u.id, b.store_name, u.email, p.id, p.title ORDER BY since`, [shipDays]),
    // Creator applications the brand has left waiting.
    cloudSqlQuery(`
      SELECT ${brandSel}, p.id AS product_id, p.title, COUNT(*) AS n, MIN(l.created) AS since
      FROM links l JOIN products p ON p.id = l.product_id ${brandJoin}
      WHERE ${BRAND_ACTIVE} AND ${ND("l")} AND ${ND("p")} AND p.status = 2 AND l.status = ${LINK.APPLIED}
        AND l.created < NOW() - ($1 || ' days')::interval
      GROUP BY u.id, b.store_name, u.email, p.id, p.title ORDER BY since`, [applyDays]),
    // Trials about to end. Flag harder when the brand never launched a campaign.
    cloudSqlQuery(`
      SELECT ${brandSel}, b.trial_expiration_date, b.trial_plan_name, u.account_id,
             (SELECT COUNT(*) FROM products p WHERE p.user_id = u.id AND p.status = 2 AND ${ND("p")}) AS active_campaigns
      FROM users u JOIN brands b ON b.user_id = u.id
      WHERE ${BRAND_ACTIVE} AND b.trial_expiration_date > NOW()
        AND b.trial_expiration_date < NOW() + ($1 || ' days')::interval
      ORDER BY b.trial_expiration_date`, [trialDays]),
    // Cancelled while still inside the trial-access window.
    cloudSqlQuery(`
      SELECT ${brandSel}, b.trial_expiration_date
      FROM users u JOIN brands b ON b.user_id = u.id
      WHERE ${BRAND_ACTIVE} AND (COALESCE(u.account_id, '') = '' OR u.account_id IN ('shopify_free_plan', 'free_plan'))
        AND COALESCE(b.trial_plan_name, '') = '' AND b.trial_expiration_date > NOW()
        AND b.trial_expiration_date < NOW() + ($1 || ' days')::interval
      ORDER BY b.trial_expiration_date`, [purgeDays]),
    // Soft-deleted brands whose hard delete is imminent.
    cloudSqlQuery(`
      SELECT u.id AS user_id, b.store_name, u.email, u.deletion_scheduled_for, u.deletion_reason
      FROM users u LEFT JOIN brands b ON b.user_id = u.id
      WHERE u.role = 2 AND u.deleted <> 'infinity'::timestamptz AND u.deleted <> '-infinity'::timestamptz
        AND u.deletion_scheduled_for IS NOT NULL AND u.deletion_scheduled_for < NOW() + ($1 || ' days')::interval
      ORDER BY u.deletion_scheduled_for`, [purgeDays]),
    // Samples shipped a month ago, still no sale on the campaign.
    cloudSqlQuery(`
      SELECT ${brandSel}, p.id AS product_id, p.title, COUNT(*) AS n, MIN(sr.updated) AS since
      FROM sample_requests sr JOIN products p ON p.id = sr.product_id ${brandJoin}
      WHERE ${BRAND_ACTIVE} AND ${ND("sr")} AND ${ND("p")} AND p.status = 2 AND sr.status = 'shipped'
        AND sr.updated < NOW() - ($1 || ' days')::interval
        AND NOT EXISTS (SELECT 1 FROM orders o JOIN links l ON l.id = o.link_id WHERE l.product_id = p.id AND ${ND("o")})
      GROUP BY u.id, b.store_name, u.email, p.id, p.title ORDER BY since`, [staleSaleDays]),
    // Accepted creators on a shipping campaign with no sample request at all.
    cloudSqlQuery(`
      SELECT ${brandSel}, p.id AS product_id, p.title, COUNT(DISTINCT l.influencer_user_id) AS n, MIN(COALESCE(l.accepted_at, l.updated)) AS since
      FROM links l JOIN products p ON p.id = l.product_id ${brandJoin}
      WHERE ${BRAND_ACTIVE} AND ${ND("l")} AND ${ND("p")} AND p.status = 2 AND p.shipping = true AND l.status = ${LINK.ACCEPTED}
        AND COALESCE(l.accepted_at, l.updated) < NOW() - ($1 || ' days')::interval
        AND NOT EXISTS (SELECT 1 FROM sample_requests sr WHERE sr.link_id = l.id AND ${ND("sr")})
      GROUP BY u.id, b.store_name, u.email, p.id, p.title ORDER BY since`, [applyDays]),
  ]);

  const brand = (r) => ({ user_id: r.user_id, store_name: r.store_name, email: r.email });
  const campaign = (r) => ({ id: r.product_id, title: r.title });
  const plural = (n, w) => `${n} ${w}${Number(n) === 1 ? "" : "s"}`;

  const fp = (r) => `${r.n ?? ""}|${r.since ? new Date(r.since).toISOString().slice(0, 10) : ""}`;
  const name = (r) => r.store_name || r.email || "The brand";

  for (const r of accepted.rows) alerts.push({
    key: `ship:${r.product_id}`, fingerprint: fp(r), kind: "shipping", severity: "danger",
    title: `Ship ${plural(r.n, "accepted sample")}`,
    detail: `${name(r)} accepted ${plural(r.n, "sample request")} on "${r.title}" but never marked ${int(r.n) === 1 ? "it" : "them"} shipped. The creator is waiting for the product.`,
    action: "Nudge the brand to ship (or to mark it shipped if it already went out).",
    since: r.since, brand: brand(r), campaign: campaign(r), href: "/ops/campaigns",
  });
  for (const r of pending.rows) alerts.push({
    key: `sample-pending:${r.product_id}`, fingerprint: fp(r), kind: "shipping", severity: "warn",
    title: `Answer ${plural(r.n, "sample request")}`,
    detail: `${plural(r.n, "creator")} asked ${name(r)} for a sample on "${r.title}" and got no answer for over ${shipDays} days.`,
    action: "Ask the brand to accept or decline the requests; unanswered creators drop out.",
    since: r.since, brand: brand(r), campaign: campaign(r), href: "/ops/campaigns",
  });
  for (const r of noSample.rows) alerts.push({
    key: `no-sample:${r.product_id}`, fingerprint: fp(r), kind: "shipping", severity: "info",
    title: `Check ${plural(r.n, "accepted creator")} got product`,
    detail: `"${r.title}" ships samples, but ${plural(r.n, "creator")} accepted ${applyDays}+ days ago and no sample request exists.`,
    action: "Confirm the creators received product another way, or remind them to request the sample.",
    since: r.since, brand: brand(r), campaign: campaign(r), href: "/ops/campaigns",
  });
  for (const r of applications.rows) alerts.push({
    key: `apply:${r.product_id}`, fingerprint: fp(r), kind: "applications", severity: int(r.n) >= 5 ? "danger" : "warn",
    title: `Review ${plural(r.n, "creator application")}`,
    detail: `${plural(r.n, "creator")} applied to "${r.title}" and ${name(r)} has not accepted or rejected them for over ${applyDays} days.`,
    action: "Ask the brand to go through the applications; a quick yes/no keeps creators engaged.",
    since: r.since, brand: brand(r), campaign: campaign(r), href: "/ops/campaigns",
  });
  for (const r of trials.rows) {
    const launched = int(r.active_campaigns) > 0;
    const granted = !!r.trial_plan_name;
    alerts.push({
      key: `trial:${r.user_id}`, fingerprint: `${new Date(r.trial_expiration_date).toISOString().slice(0, 10)}|${launched ? "launched" : "idle"}`,
      kind: "trials", severity: launched ? "info" : "warn",
      title: `${granted ? "Granted trial" : "Trial"} ends ${daysUntil(r.trial_expiration_date)}`,
      detail: launched
        ? `${name(r)} has ${plural(r.active_campaigns, "active campaign")}; billing starts when the trial ends.`
        : `${name(r)} has not launched a campaign yet, so they will probably churn when the trial ends.`,
      action: launched ? "Make sure they know the first charge is coming and that it is worth it." : "Get them to launch a campaign before the trial ends.",
      since: r.trial_expiration_date, brand: brand(r), href: "/trials",
    });
  }
  for (const r of grace.rows) alerts.push({
    key: `grace:${r.user_id}`, fingerprint: new Date(r.trial_expiration_date).toISOString().slice(0, 10), kind: "trials", severity: "warn",
    title: `Win back before access ends ${daysUntil(r.trial_expiration_date)}`,
    detail: `${name(r)} cancelled the subscription during the trial and still has access until then.`,
    action: "Reach out now: ask what went wrong and offer help or an extended trial.",
    since: r.trial_expiration_date, brand: brand(r), href: "/users",
  });
  for (const r of purge.rows) alerts.push({
    key: `purge:${r.user_id}`, fingerprint: new Date(r.deletion_scheduled_for).toISOString().slice(0, 10), kind: "deletion", severity: "info",
    title: `Brand purge ${daysUntil(r.deletion_scheduled_for)}`,
    detail: `${name(r)} deleted the account${r.deletion_reason ? ` ("${r.deletion_reason}")` : ""}; the data is hard-deleted on schedule.`,
    action: "Nothing unless this is a mistake: restore it from Impersonation → Deleted.",
    since: r.deletion_scheduled_for, brand: brand(r), href: "/users",
  });
  for (const r of staleSales.rows) alerts.push({
    key: `no-sales:${r.product_id}`, fingerprint: fp(r), kind: "sales", severity: "info",
    title: "No sales after shipping",
    detail: `${plural(r.n, "sample")} shipped on "${r.title}" over ${staleSaleDays} days ago and no order has been attributed yet.`,
    action: "Check the creators posted and that their links work; ask the brand how the content is doing.",
    since: r.since, brand: brand(r), campaign: campaign(r), href: "/ops/campaigns",
  });

  // The daily article cron can fail quietly, so treat a stale blog as an alert.
  // Checked once per call and only on the prod target (the blog has one database).
  try {
    const { data, error } = await blogDb
      .from("blog_posts")
      .select("title, published_at, updated_at")
      .eq("status", "published")
      .order("published_at", { ascending: false, nullsFirst: false })
      .limit(1);
    if (error) throw new Error(error.message);
    const latest = data?.[0];
    const lastAt = latest?.published_at ? new Date(latest.published_at) : null;
    const hours = lastAt ? (Date.now() - lastAt.getTime()) / 3_600_000 : Infinity;
    if (hours > 48) {
      alerts.push({
        key: "blog:stale",
        fingerprint: lastAt ? lastAt.toISOString().slice(0, 10) : "never",
        kind: "blog",
        severity: hours > 96 ? "warn" : "info",
        title: "Daily article has not published",
        detail: lastAt
          ? `The last article went live ${Math.floor(hours / 24)} days ago ("${latest.title}"). The 07:00 UTC job publishes one a day.`
          : "No article has ever been published from the ops app.",
        action: "Check the Blog page for a failed draft, then run the daily job or write one by hand.",
        since: lastAt ? lastAt.toISOString() : null,
        href: "/blog",
      });
    }
  } catch (e) {
    console.warn("[insights/alerts] blog freshness check skipped:", e.message);
  }

  // A sending inbox that has been taken out of the pool, automatically or by
  // hand. Logged in the cron either way, but a log nobody reads is not a
  // safeguard — outbound capacity silently dropping is worth a line here.
  try {
    for (const box of await inboxHealth()) {
      if (!box.breaches.length && box.is_active) continue;
      if (box.is_active) {
        alerts.push({
          key: `inbox-risk:${box.email}`,
          fingerprint: `${box.sent}|${box.bounced}|${box.complained}`,
          kind: "deliverability", severity: "danger",
          title: `Sending inbox at risk: ${box.email}`,
          detail: `${box.breaches.join(" and ")} over ${box.sent} sends in the last ${box.window_days} days. The daily job takes an inbox offline once it crosses either line.`,
          action: "Check the list quality behind this campaign before the domain's reputation follows.",
          since: null, href: "/ai/campaigns",
        });
      } else if (/auto-paused/.test(box.notes || "")) {
        alerts.push({
          key: `inbox-paused:${box.email}`,
          fingerprint: String(box.notes || "").slice(-80),
          kind: "deliverability", severity: "warn",
          title: `Sending inbox paused: ${box.email}`,
          detail: `Taken out of the pool automatically — ${box.breaches.join(" and ") || "it crossed a deliverability threshold"}. Outbound is running on fewer inboxes until somebody puts it back.`,
          action: "Fix the list quality, then set is_active back to true by hand; nothing turns an inbox back on for you.",
          since: null, href: "/ai/campaigns",
        });
      }
    }
  } catch (e) {
    console.warn("[insights/alerts] inbox health check skipped:", e.message);
  }

  // Payment failures, only where the subscription mirror exists. A Shopify
  // plan's failed charge is FROZEN by Shopify and locks the app; a card plan
  // (main app #371, billed by Stripe in GBP) reads FROZEN too while Stripe has
  // it past_due/unpaid, but the brand keeps its plan while Stripe retries and
  // the fix is a new card in Linkable, not anything in Shopify.
  const schema = await mainAppSchema();
  if (schema.appSubscriptions) {
    const cardCols = schema.cardBilling
      ? `s.provider, s.stripe_status, s.plan_key, s.billing_period`
      : `'shopify'::text AS provider, ''::text AS stripe_status, ''::text AS plan_key, ''::text AS billing_period`;
    // The open invoice Stripe is retrying: what it is owed and when it tries next.
    const invoiceJoin = schema.cardBilling && schema.invoiceRetries
      ? `LEFT JOIN LATERAL (
           SELECT bi.amount_due, bi.currency, bi.attempt_count, bi.next_payment_attempt
             FROM billing_invoices bi
            WHERE bi.user_id = u.id AND bi.status = 'open' AND s.provider = 'stripe'
            ORDER BY bi.invoice_created DESC LIMIT 1
         ) inv ON true`
      : "";
    const invoiceCols = invoiceJoin
      ? `inv.amount_due, inv.currency AS invoice_currency, inv.attempt_count, inv.next_payment_attempt`
      : `NULL::bigint AS amount_due, NULL::text AS invoice_currency, NULL::int AS attempt_count, NULL::timestamptz AS next_payment_attempt`;
    // Only the subscription of the plan the brand holds now: an old frozen
    // Shopify row says nothing about a brand that has since moved to a card.
    const currentPlan = schema.cardBilling
      ? `AND s.provider = CASE WHEN ${CARD_PLAN_SQL} THEN 'stripe' ELSE 'shopify' END`
      : "";
    const { rows } = await cloudSqlQuery(`
      SELECT DISTINCT ON (u.id) ${brandSel}, s.status, s.updated, s.price_amount, s.price_currency, s.interval,
             ${cardCols}, ${invoiceCols}
      FROM app_subscriptions s JOIN users u ON u.id = s.user_id JOIN brands b ON b.user_id = u.id
      ${invoiceJoin}
      WHERE ${BRAND_ACTIVE} AND s.status = 'FROZEN' AND COALESCE(s.test, false) = false ${currentPlan}
      ORDER BY u.id, s.updated DESC`);
    for (const r of rows) {
      if (r.provider === "stripe") {
        const plan = CARD_PLAN_TITLES[r.plan_key] || "card";
        const per = r.billing_period === "yearly" || /year/i.test(r.interval || "") ? "year" : "month";
        const price = formatMoney(num(r.price_amount), r.price_currency || "GBP");
        const owed = r.amount_due != null && Number(r.amount_due) > 0
          ? formatMoney(Number(r.amount_due) / 100, r.invoice_currency || r.price_currency || "GBP")
          : price;
        const tries = int(r.attempt_count);
        const next = r.next_payment_attempt ? ` Stripe tries again ${daysUntil(r.next_payment_attempt)}.` : "";
        alerts.push({
          key: `frozen:${r.user_id}`, fingerprint: new Date(r.updated).toISOString().slice(0, 10), kind: "billing", severity: "danger",
          title: "Card payment past due",
          detail: `${name(r)}'s card was declined for the ${plan} plan (${price} a ${per}), so ${owed} is past due` +
            `${tries > 1 ? ` after ${tries} tries` : ""}.${next} Their plan stays on while Stripe retries.`,
          action: "Ask the brand to update their card in Linkable (Settings, Plan); a new card is charged straight away.",
          since: r.updated, brand: brand(r), href: "/users",
        });
      } else {
        alerts.push({
          key: `frozen:${r.user_id}`, fingerprint: new Date(r.updated).toISOString().slice(0, 10), kind: "billing", severity: "danger",
          title: "Fix a failed payment",
          detail: `Shopify froze ${name(r)}'s ${formatMoney(num(r.price_amount), r.price_currency || "USD")} subscription because the charge failed; the app stays locked until it succeeds.`,
          action: "Ask the brand to update the payment method in Shopify.",
          since: r.updated, brand: brand(r), href: "/users",
        });
      }
    }
  }

  const rank = { danger: 0, warn: 1, info: 2 };
  alerts.sort((a, b) => rank[a.severity] - rank[b.severity] || new Date(a.since || 0) - new Date(b.since || 0));
  return alerts;
}

// Dismissals live in the ops database next to ops_admins, so every admin sees
// the same list. "Done" hides an alert until its fingerprint changes (a new
// application, a later date); "Snooze" hides it until a date.
const dismissTableReady = {};
async function ensureDismissTable(target) {
  if (!dismissTableReady[target]) {
    dismissTableReady[target] = cloudSqlQuery(`
      CREATE TABLE IF NOT EXISTS ops_alert_dismissals (
        key text PRIMARY KEY,
        fingerprint text,
        until timestamptz,
        by_email text,
        note text,
        created timestamptz NOT NULL DEFAULT NOW()
      )`).catch((e) => { delete dismissTableReady[target]; throw e; });
  }
  return dismissTableReady[target];
}

export async function loadDismissals(target = "prod") {
  await ensureDismissTable(target);
  const { rows } = await cloudSqlQuery(`SELECT key, fingerprint, until, by_email, created FROM ops_alert_dismissals`);
  return new Map(rows.map((r) => [r.key, r]));
}

// Nudges sent to a brand about an alert. Stored beside the dismissals so the
// whole team can see that somebody already wrote to this brand today — the
// failure mode this feature could otherwise introduce is three admins chasing
// the same store within an hour.
const nudgeTableReady = {};
async function ensureNudgeTable(target) {
  if (!nudgeTableReady[target]) {
    nudgeTableReady[target] = cloudSqlQuery(`
      CREATE TABLE IF NOT EXISTS ops_brand_nudges (
        id bigserial PRIMARY KEY,
        alert_key text NOT NULL,
        alert_kind text,
        fingerprint text,
        user_id uuid,
        to_email text NOT NULL,
        subject text NOT NULL,
        body text NOT NULL,
        by_email text,
        resend_id text,
        created timestamptz NOT NULL DEFAULT NOW()
      )`)
      .then(() => cloudSqlQuery(
        `CREATE INDEX IF NOT EXISTS ops_brand_nudges_key_idx ON ops_brand_nudges (alert_key, created DESC)`))
      .catch((e) => { delete nudgeTableReady[target]; throw e; });
  }
  return nudgeTableReady[target];
}

// Latest nudge per alert key.
export async function loadNudges(target = "prod") {
  await ensureNudgeTable(target);
  const { rows } = await cloudSqlQuery(`
    SELECT DISTINCT ON (alert_key) alert_key, to_email, by_email, subject, created
    FROM ops_brand_nudges ORDER BY alert_key, created DESC`);
  return new Map(rows.map((r) => [r.alert_key, r]));
}

// Re-derive one alert server-side from its key. The browser is never trusted
// to say what an alert contains: those strings become the prompt and the
// recipient, so a forged "detail" would be a way to send arbitrary mail from
// a linkable.link address.
async function _findAlert(key) {
  const alerts = await buildAlerts();
  return alerts.find((a) => a.key === key) || null;
}

// Several alerts at once, for the one-email-per-brand case. Returns null if any
// key is unknown, and throws if the keys span more than one brand — a single
// email addressed to two different customers is not a thing.
async function findAlerts(keys) {
  const all = await buildAlerts();
  const found = keys.map((k) => all.find((a) => a.key === k)).filter(Boolean);
  if (found.length !== keys.length) return null;
  const brands = new Set(found.map((a) => a.brand?.user_id || a.brand?.email || ""));
  if (brands.size > 1) throw new Error("Those alerts belong to different brands");
  // Drop anything a customer should never be written to about — a pending
  // account purge, say — rather than trusting whoever assembled the key list.
  const emailable = found.filter(isEmailable);
  if (!emailable.length) throw new Error("None of those alerts are things we write to a brand about");
  return emailable;
}

// Draft-and-send for one brand, used by the automatic chaser. The operator's
// button in the UI takes the human-written subject and body instead; both end
// up in the same log and close the same alerts, so an automatic nudge is
// indistinguishable from a hand-sent one afterwards except by `by_email`.
export async function sendBrandNudge({ alerts, sender, adminEmail = null, target = "prod" }) {
  const list = [].concat(alerts).filter(isEmailable);
  if (!list.length) throw new Error("nothing emailable to send");
  const first = list[0];
  const to = first.brand?.email;
  if (!to) throw new Error("that brand has no address");

  const brand = first.brand?.user_id
    ? await brand360(first.brand.user_id).catch(() => null)
    : null;
  const draft = await draftNudge({ alerts: list, brand, sender });

  const sent = await sendNudgeEmail({ to, subject: draft.subject, body: draft.body });
  if (!sent.success) throw new Error(sent.error);

  await ensureNudgeTable(target);
  await cloudSqlQuery(`
    INSERT INTO ops_brand_nudges (alert_key, alert_kind, fingerprint, user_id, to_email, subject, body, by_email, resend_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [list.map((a) => a.key).join(","), first.kind || null, first.fingerprint || null,
     first.brand.user_id || null, to, draft.subject, draft.body, adminEmail, sent.resendId || null]);

  await ensureDismissTable(target);
  for (const a of list) {
    await cloudSqlQuery(`
      INSERT INTO ops_alert_dismissals (key, fingerprint, until, by_email, created)
      VALUES ($1, $2, NULL, $3, NOW())
      ON CONFLICT (key) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, until = NULL, by_email = EXCLUDED.by_email, created = NOW()`,
      [a.key, String(a.fingerprint || ""), adminEmail]).catch(() => {});
  }
  return { to, covered: list.length, subject: draft.subject, resendId: sent.resendId || null };
}

// Returns the alert with a `dismissed` reason when a dismissal still applies.
function applyDismissal(alert, d) {
  if (!d) return alert;
  if (d.until) return new Date(d.until) > new Date() ? { ...alert, dismissed: { mode: "snoozed", until: d.until, by: d.by_email } } : alert;
  return d.fingerprint === alert.fingerprint ? { ...alert, dismissed: { mode: "done", at: d.created, by: d.by_email } } : alert;
}

function daysUntil(iso) {
  if (!iso) return "soon";
  const d = Math.floor((new Date(iso).getTime() - Date.now()) / 86_400_000);
  if (d <= 0) return "today";
  if (d === 1) return "tomorrow";
  return `in ${d} days`;
}

/* --------------------------------------------------------------- brand 360 */

async function brand360(userId) {
  const schema = await mainAppSchema();
  const hasSubs = schema.appSubscriptions;
  // Card plans (#371) sit in app_subscriptions with provider 'stripe'; the plan
  // the brand holds now (account_id) is listed first.
  const subCardCols = schema.cardBilling
    ? `, provider, stripe_status, plan_key, billing_period, cancel_at_period_end`
    : "";
  const subOrder = schema.cardBilling
    ? `(provider = CASE WHEN (SELECT account_id FROM users WHERE id = $1::uuid) LIKE 'stripe\\_%' THEN 'stripe' ELSE 'shopify' END) DESC,
       (status = 'ACTIVE' AND cancelled_at IS NULL) DESC, COALESCE(shopify_created_at, created) DESC NULLS LAST`
    : `(status = 'ACTIVE' AND cancelled_at IS NULL) DESC, shopify_created_at DESC NULLS LAST`;
  // Campaigns are products rows with is_campaign (#376); the catalogue is
  // shop_products. Before that, every products row was both.
  const campaignOnly = schema.isCampaign ? "AND p.is_campaign = true" : "";
  // A trial with no card behind it is no trial while card_trial is on (row 227).
  const cardTrialOn = await cardTrialSwitchOn();
  const { rows: profileRows } = await cloudSqlQuery(`
    SELECT u.id AS user_id, u.email, u.created AS user_created, u.account_id, u.shopify_shop, u.deleted AS user_deleted,
           (u.deleted = 'infinity'::timestamptz) AS active,
           u.deletion_scheduled_for, u.deletion_reason,
           b.id AS brand_id, b.store_name, b.store_website, b.first_name, b.last_name, b.location, b.niche, b.description,
           b.logo_pic_name, b.trial_plan_name, b.trial_days, b.trial_interval, b.trial_activation_date, b.trial_expiration_date,
           b.startup_programme, COALESCE(b.hidden, false) AS hidden, b.stripe_customer_id, b.default_payment_method_id,
           b.shopify_shop_default_currency,
           ${trialLacksCardSql(schema)} AS trial_lacks_card, ${cardTrialOn ? "true" : "false"} AS card_trial_on,
           (SELECT MAX(t.created) FROM tokens t WHERE t.user_id = u.id::text AND COALESCE(t.state, '') NOT LIKE 'admin_impersonation%') AS last_sign_in,
           src.source, src.source_detail
    FROM users u JOIN brands b ON b.user_id = u.id
    ${signupSourceJoin(schema)}
    WHERE u.id = $1::uuid`, [userId]);
  const profile = profileRows[0];
  if (!profile) return null;

  const [subscription, campaigns, creators, orders, totals, impersonations, grants, catalogue] = await Promise.all([
    hasSubs
      ? cloudSqlQuery(`
          SELECT status, name, test, price_amount, price_currency, interval, price_after_discount, trial_ends_at,
                 current_period_end, cancelled_at, shopify_created_at, synced_at${subCardCols}
          FROM app_subscriptions WHERE user_id = $1::uuid
          ORDER BY ${subOrder} LIMIT 5`, [userId])
      : { rows: [] },
    cloudSqlQuery(`
      SELECT p.id, p.title, p.status, p.created, p.activated_at, p.shipping, p.sale_commission,
             COUNT(DISTINCT l.influencer_user_id) FILTER (WHERE l.status = ${LINK.INVITED})  AS invited,
             COUNT(DISTINCT l.influencer_user_id) FILTER (WHERE l.status IN (${LINK.APPLIED}, ${LINK.ACCEPTED})) AS applied,
             COUNT(DISTINCT l.influencer_user_id) FILTER (WHERE l.status = ${LINK.ACCEPTED}) AS accepted,
             (SELECT COUNT(DISTINCT sr.influencer_user_id) FROM sample_requests sr WHERE sr.product_id = p.id AND sr.status = 'shipped' AND ${ND("sr")}) AS shipped,
             COALESCE(SUM(l.clicks_counter), 0) AS clicks,
             (SELECT COUNT(*) FROM orders o JOIN links l2 ON l2.id = o.link_id WHERE l2.product_id = p.id AND ${ND("o")} AND ${ND("l2")}) AS sales,
             (SELECT COALESCE(SUM(o.shopify_amount), 0) FROM orders o JOIN links l2 ON l2.id = o.link_id WHERE l2.product_id = p.id AND ${ND("o")} AND ${ND("l2")}) AS revenue
      FROM products p LEFT JOIN links l ON l.product_id = p.id AND ${ND("l")}
      WHERE p.user_id = $1::uuid AND ${ND("p")} ${campaignOnly}
      GROUP BY p.id ORDER BY (p.status = 5), (p.status = 2) DESC, p.created DESC LIMIT 100`, [userId]),
    cloudSqlQuery(`
      SELECT DISTINCT ON (l.product_id, l.influencer_user_id)
             l.id AS link_id, l.product_id, p.title AS campaign, l.status, l.created, l.accepted_at, l.clicks_counter AS clicks,
             i.user_id AS creator_user_id, i.instagram_username, i.instagram_followers_count,
             COALESCE(NULLIF(TRIM(CONCAT_WS(' ', i.first_name, i.last_name)), ''), i.instagram_username, i.username, 'Unknown creator') AS creator_name,
             (SELECT COUNT(*) FROM orders o WHERE o.link_id = l.id AND ${ND("o")}) AS sales,
             (SELECT sr.status FROM sample_requests sr WHERE sr.link_id = l.id AND ${ND("sr")} ORDER BY sr.created DESC LIMIT 1) AS sample_status
      FROM links l JOIN products p ON p.id = l.product_id LEFT JOIN influencers i ON i.user_id = l.influencer_user_id
      WHERE l.brand_user_id = $1::uuid AND ${ND("l")}
      ORDER BY l.product_id, l.influencer_user_id,
               CASE l.status WHEN ${LINK.ACCEPTED} THEN 0 WHEN ${LINK.APPLIED} THEN 1 WHEN ${LINK.INVITED} THEN 2 ELSE 3 END, l.created DESC`, [userId]),
    cloudSqlQuery(`
      SELECT o.id, o.created, o.shopify_amount, o.shopify_currency, o.commission, o.fulfillment_status, p.title AS campaign,
             COALESCE(NULLIF(TRIM(CONCAT_WS(' ', i.first_name, i.last_name)), ''), i.instagram_username) AS creator_name
      FROM orders o JOIN links l ON l.id = o.link_id LEFT JOIN products p ON p.id = l.product_id LEFT JOIN influencers i ON i.user_id = l.influencer_user_id
      WHERE l.brand_user_id = $1::uuid AND ${ND("o")}
      ORDER BY o.created DESC LIMIT 20`, [userId]),
    cloudSqlQuery(`
      SELECT COALESCE(NULLIF(o.shopify_currency, ''), 'USD') AS currency, COUNT(*) AS orders, COALESCE(SUM(o.shopify_amount), 0) AS gmv,
             COALESCE(${commissionEarnedSql("o")}, 0) AS commission
      FROM orders o JOIN links l ON l.id = o.link_id
      WHERE l.brand_user_id = $1::uuid AND ${ND("o")} AND ${ND("l")}
      GROUP BY 1 ORDER BY gmv DESC`, [userId]),
    cloudSqlQuery(`SELECT created, admin_email FROM admin_impersonations WHERE target_user_id = $1::uuid ORDER BY created DESC LIMIT 10`, [userId]).catch(() => ({ rows: [] })),
    cloudSqlQuery(`SELECT granted_at, admin_email, plan, days, interval, note FROM admin_trial_grants WHERE target_user_id = $1::uuid ORDER BY granted_at DESC LIMIT 10`, [userId]).catch(() => ({ rows: [] })),
    schema.shopProducts
      ? cloudSqlQuery(`SELECT COUNT(*) AS n FROM shop_products WHERE user_id = $1::uuid AND deleted = '-infinity'::timestamptz`, [userId])
      : Promise.resolve(null),
  ]);

  // Outbound history lives in Supabase: sends to this email, AI threads, and the
  // StoreLeads record for the shop domain.
  let outbound = { sends: [], conversations: [], lead: null };
  try {
    const teamId = await getDefaultTeamId();
    const email = (profile.email || "").toLowerCase();
    const domain = (profile.store_website || "").replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].toLowerCase();
    const [sends, convs, lead] = await Promise.all([
      email ? supabase.from("email_sends").select("id, campaign_id, touch_number, brand_group, subject, status, sent_at, opened_at, replied_at, bounced_at, email_campaigns!campaign_id ( name )").eq("team_id", teamId).ilike("to_email", email).order("sent_at", { ascending: false, nullsFirst: false }).limit(20) : { data: [] },
      email ? supabase.from("ai_conversations").select("id, status, thread_subject, last_inbound_at, last_outbound_at, qualification_score, ai_campaigns!campaign_id ( name )").eq("team_id", teamId).ilike("prospect_email", email).order("updated_at", { ascending: false }).limit(10) : { data: [] },
      domain ? supabase.from("storeleads_brands").select("domain, country_code, categories, emailed, emailed_at, imported_at").eq("team_id", teamId).eq("domain", domain).limit(1).maybeSingle() : { data: null },
    ]);
    outbound = {
      sends: (sends.data || []).map((s) => ({ ...s, campaign_name: s.email_campaigns?.name || null, email_campaigns: undefined })),
      conversations: (convs.data || []).map((c) => ({ ...c, campaign_name: c.ai_campaigns?.name || null, ai_campaigns: undefined })),
      lead: lead?.data || null,
    };
  } catch (e) {
    outbound.error = e.message;
  }

  const sub = subscription.rows[0] || null;
  return {
    // Row in the same shape the Users page passes to GrantTrialModal / ManageBrandModal.
    row: {
      user_id: profile.user_id, email: profile.email, store_name: profile.store_name, store_website: profile.store_website,
      trial_plan_name: profile.trial_plan_name, trial_days: profile.trial_days, trial_interval: profile.trial_interval,
      trial_activation_date: profile.trial_activation_date, trial_expiration_date: profile.trial_expiration_date,
      startup_programme: profile.startup_programme, hidden: profile.hidden, account_id: profile.account_id,
    },
    profile: { ...profile, active: profile.active === true },
    subscription: sub,
    subscriptionHistory: subscription.rows,
    // Synced-but-never-launched products (status 5) are counted, not listed.
    notLaunched: campaigns.rows.filter((c) => c.status === 5).length,
    // The brand's catalogue (shop_products), where the target has one; null
    // before the campaigns model, when products was the catalogue too.
    catalogueProducts: catalogue ? int(catalogue.rows[0]?.n) : null,
    campaigns: campaigns.rows.filter((c) => c.status !== 5).map((c) => ({
      ...c, status_label: PRODUCT_STATUS[c.status] || `status ${c.status}`,
      invited: int(c.invited), applied: int(c.applied), accepted: int(c.accepted), shipped: int(c.shipped),
      clicks: int(c.clicks), sales: int(c.sales), revenue: num(c.revenue),
    })),
    creators: creators.rows.map((c) => ({
      ...c, clicks: int(c.clicks), sales: int(c.sales),
      status_label: c.sales > 0 ? "Sold" : c.sample_status === "shipped" ? "Shipped" : c.sample_status === "accepted" ? "Sample accepted"
        : c.status === LINK.ACCEPTED ? "Accepted" : c.status === LINK.APPLIED ? "Applied" : c.status === LINK.INVITED ? "Invited"
        : c.status === LINK.REJECTED ? "Rejected" : c.status === LINK.ENDED ? "Ended" : "Unknown",
    })),
    orders: {
      items: orders.rows.map((o) => ({ ...o, shopify_amount: num(o.shopify_amount) })),
      byCurrency: totals.rows.map((t) => ({ currency: t.currency, orders: int(t.orders), gmv: num(t.gmv), commission: num(t.commission) })),
    },
    outbound,
    history: { impersonations: impersonations.rows, grants: grants.rows },
  };
}

/* ------------------------------------------------------------------ series */

const RANGES = {
  "30d": { unit: "day", step: "1 day", count: 30, label: "previous 30 days" },
  "90d": { unit: "week", step: "1 week", count: 13, label: "previous 13 weeks" },
  "12m": { unit: "month", step: "1 month", count: 12, label: "previous 12 months" },
  "all": { unit: "month", step: "1 month", count: null, label: null },
};

// node-postgres parses a DATE column into a JS Date at local midnight, so
// String(d) gives "Tue Aug 11". That is not a date the client can read, and as a
// lookup key it collides across years. Format from the local parts, which
// round-trips what pg parsed (toISOString would shift the day west of UTC).
function isoDay(d) {
  if (!d) return "";
  if (typeof d === "string") return d.slice(0, 10);
  const dt = d instanceof Date ? d : new Date(d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

async function homeSeries(rangeKey) {
  const range = RANGES[rangeKey] || RANGES["90d"];
  const { unit, step } = range;
  // Two ranges back so the previous period can be compared; "all" starts at the first brand.
  let start;
  if (range.count) {
    const { rows } = await cloudSqlQuery(`SELECT (date_trunc($1, NOW()) - ($2::int * $3::interval))::date AS start`, [unit, range.count * 2 - 1, step]);
    start = rows[0].start;
  } else {
    const { rows } = await cloudSqlQuery(`SELECT date_trunc('month', LEAST(NOW(), COALESCE(MIN(created), NOW())))::date AS start FROM users WHERE role = 2 AND created > '2020-01-01'`);
    start = rows[0].start;
  }
  const bucket = (col) => `date_trunc('${unit}', ${col})::date`;
  const series = async (label, sql, params = []) => {
    try { const { rows } = await cloudSqlQuery(sql, params); return rows; } catch (e) { console.warn(`[insights/series] ${label}: ${e.message}`); return []; }
  };
  const schema = await mainAppSchema();
  const hasSubs = schema.appSubscriptions;
  // The MRR tile beside this line is Shopify's USD; card plans (GBP, no
  // shopify_created_at) have their own tile, so the line keeps to Shopify rows.
  const shopifyOnly = schema.cardBilling ? "AND COALESCE(s.provider, 'shopify') = 'shopify'" : "";
  const shopifyOnlyBare = schema.cardBilling ? "AND COALESCE(provider, 'shopify') = 'shopify'" : "";
  const campaignOnly = schema.isCampaign ? "AND is_campaign = true" : "";
  const [buckets, brands, creators, campaigns, accepted, orders, clicks, trials, mrr, cardMrrUsd] = await Promise.all([
    cloudSqlQuery(`SELECT g::date AS date FROM generate_series($1::date, date_trunc($2, NOW())::date, $3::interval) g`, [start, unit, step]).then((r) => r.rows.map((x) => x.date)),
    series("brands", `SELECT ${bucket("u.created")} AS date, COUNT(*) AS n FROM users u JOIN brands b ON b.user_id = u.id WHERE u.role = 2 AND u.created >= $1::date GROUP BY 1`, [start]),
    // Signed-up creators only (users.status = 1 is a husk), as the Creators tile.
    series("creators", `SELECT ${bucket("i.created")} AS date, COUNT(*) AS n FROM influencers i JOIN users u ON u.id = i.user_id WHERE i.created >= $1::date AND u.status <> 1 GROUP BY 1`, [start]),
    series("campaigns", `SELECT ${bucket("COALESCE(activated_at, created)")} AS date, COUNT(*) AS n FROM products WHERE ${ND("products")} ${campaignOnly} AND activated_at IS NOT NULL AND COALESCE(activated_at, created) >= $1::date GROUP BY 1`, [start]),
    series("accepted", `SELECT ${bucket("COALESCE(accepted_at, created)")} AS date, COUNT(*) AS n FROM links WHERE ${ND("links")} AND status = ${LINK.ACCEPTED} AND COALESCE(accepted_at, created) >= $1::date GROUP BY 1`, [start]),
    series("orders", `SELECT ${bucket("created")} AS date, COUNT(*) AS n, COALESCE(SUM(shopify_amount), 0) AS gmv, COALESCE(${commissionEarnedSql()}, 0) AS commission FROM orders WHERE ${ND("orders")} AND created >= $1::date GROUP BY 1`, [start]),
    series("clicks", `SELECT ${bucket("created")} AS date, COUNT(*) AS n FROM link_clicks WHERE created >= $1::date GROUP BY 1`, [start]),
    series("trials", `SELECT ${bucket("trial_activation_date")} AS date, COUNT(*) AS n FROM brands WHERE ${ND("brands")} AND trial_activation_date > '-infinity'::timestamptz AND trial_activation_date >= $1::date GROUP BY 1`, [start]),
    hasSubs
      ? series("mrr", `
          SELECT g::date AS date,
                 COALESCE(SUM(CASE WHEN s.interval ILIKE '%year%' OR s.interval ILIKE 'annual%' THEN COALESCE(NULLIF(s.price_after_discount, 0), s.price_amount) / 12.0
                                   ELSE COALESCE(NULLIF(s.price_after_discount, 0), s.price_amount) END), 0) AS mrr,
                 COUNT(s.id) AS subs
          FROM generate_series($1::date, date_trunc($2, NOW())::date, $3::interval) g
          LEFT JOIN app_subscriptions s
            ON s.shopify_created_at < g + $3::interval
           AND (s.cancelled_at IS NULL OR s.cancelled_at >= g + $3::interval)
           AND (s.trial_ends_at IS NULL OR s.trial_ends_at < g + $3::interval)
           AND COALESCE(s.test, false) = false AND s.price_amount > 0 ${shopifyOnly}
           -- A frozen charge (payment failed) collects nothing from the day it
           -- froze, which is when its row was last written.
           AND (s.status <> 'FROZEN' OR s.synced_at >= g + $3::interval)
           -- Same live-marketplace rule as the MRR tile; without it the tile
           -- and the sparkline beside it disagree again.
           AND NOT EXISTS (
             SELECT 1 FROM brands hb WHERE hb.user_id = s.user_id AND COALESCE(hb.hidden, false) = true)
           -- One currency only. price_amount is in price_currency, so summing
           -- the column across rows was adding GBP subscriptions to USD ones
           -- and the sparkline drifted away from the MRR tile beside it.
           AND COALESCE(NULLIF(s.price_currency, ''), 'USD') = (
             SELECT COALESCE(NULLIF(price_currency, ''), 'USD') FROM app_subscriptions
             WHERE COALESCE(test, false) = false AND price_amount > 0 ${shopifyOnlyBare}
             GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1)
          GROUP BY 1 ORDER BY 1`, [start, unit, step])
      : Promise.resolve(null),
    // Card plans billed in dollars, for Costs & margin. Kept off the "mrr"
    // line, which sits beside a Shopify-only tile on Home. A plan counts from
    // the end of its trial, never ahead of it, while Stripe collects.
    hasSubs && schema.cardBilling
      ? series("card mrr", `
          SELECT g::date AS date,
                 COALESCE(SUM(s.price_amount / CASE WHEN s.interval ILIKE '%year%' THEN 12.0 ELSE 1 END), 0) AS mrr
          FROM generate_series($1::date, date_trunc($2, NOW())::date, $3::interval) g
          JOIN app_subscriptions s
            ON s.provider = 'stripe' AND s.stripe_status <> 'trialing'
           AND s.created < g + $3::interval
           AND COALESCE(s.trial_ends_at, s.created) < LEAST(g + $3::interval, NOW())
           AND (s.cancelled_at IS NULL OR s.cancelled_at >= g + $3::interval)
           AND (s.status <> 'FROZEN' OR s.synced_at >= g + $3::interval)
           AND COALESCE(s.test, false) = false AND UPPER(s.price_currency) = 'USD'
           AND s.user_id <> '${OWN_BRAND_USER_ID}'::uuid
           AND NOT EXISTS (
             SELECT 1 FROM brands hb WHERE hb.user_id = s.user_id AND COALESCE(hb.hidden, false) = true)
          GROUP BY 1 ORDER BY 1`, [start, unit, step])
      : Promise.resolve(null),
  ]);

  const byDate = (rows, key = "n") => Object.fromEntries(rows.map((r) => [isoDay(r.date), num(r[key])]));
  const maps = {
    brands: byDate(brands), creators: byDate(creators), campaigns: byDate(campaigns), accepted: byDate(accepted),
    orders: byDate(orders), gmv: byDate(orders, "gmv"), commission: byDate(orders, "commission"),
    clicks: byDate(clicks), trials: byDate(trials), mrr: mrr ? byDate(mrr, "mrr") : null,
    cardMrrUsd: cardMrrUsd ? byDate(cardMrrUsd, "mrr") : null,
  };
  const points = buckets.map((d) => {
    const k = isoDay(d);
    const p = { date: k };
    for (const [name, m] of Object.entries(maps)) if (m) p[name] = m[k] || 0;
    return p;
  });
  // Split into previous / current halves for the deltas (fixed ranges only).
  let current = points, previous = null;
  if (range.count) {
    current = points.slice(-range.count);
    previous = points.slice(0, points.length - range.count);
  }
  const sum = (arr, k) => arr.reduce((a, p) => a + (p[k] || 0), 0);
  const totals = (arr) => arr && arr.length ? Object.fromEntries(Object.keys(maps).filter((k) => maps[k]).map((k) => [k, k === "mrr" || k === "cardMrrUsd" ? (arr[arr.length - 1]?.[k] ?? 0) : sum(arr, k)])) : null;
  return {
    range: rangeKey in RANGES ? rangeKey : "90d", unit, previousLabel: range.label,
    buckets: current,
    totals: { current: totals(current), previous: totals(previous) },
    mrrApprox: !!mrr,
  };
}

/* --------------------------------------------------------------- ask data */

const ASK_TABLES = [
  "users", "brands", "influencers", "products", "links", "orders", "sample_requests", "chats", "invitations",
  "campaign_matches", "external_creators", "external_creator_links", "payouts", "app_subscriptions",
  "admin_trial_grants", "admin_impersonations", "link_clicks", "instagram_analytics", "referrals", "referral_programs",
  "brand_referrals", "brand_referral_payouts", "product_variants", "order_fulfillments", "shopify_partner_transactions",
  // Newer main-app tables; askSchema() only lists the ones the target has.
  "shop_products", "shop_product_variants", "billing_invoices", "creator_fee_charges", "payout_holds",
];
const HIDDEN_COL = /(token|password|hash|secret|otp|verifier|stripe_|shopify_token|facebook_token|raw_json|raw_api_response|\bsub\b|storefront)/i;
const FORBIDDEN_SQL = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|call|do|execute|vacuum|analyze|refresh|listen|notify|set|reset|begin|commit|rollback|lock|cluster|comment|security|pg_sleep|pg_read|pg_ls|lo_|dblink|current_setting)\b/i;
const ASK_MODEL = "claude-sonnet-5";
const ASK_PRICES = { "claude-sonnet-5": { in: 2, out: 10 }, "claude-opus-5": { in: 5, out: 25 }, "claude-haiku-4-5": { in: 1, out: 5 } };

let schemaCache = { at: 0, text: "" };
async function askSchema() {
  if (Date.now() - schemaCache.at < 10 * 60_000 && schemaCache.text) return schemaCache.text;
  const { rows } = await cloudSqlQuery(`
    SELECT table_name, string_agg(column_name || ' ' || data_type, ', ' ORDER BY ordinal_position) AS cols
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ANY($1)
    GROUP BY table_name ORDER BY table_name`, [ASK_TABLES]);
  const text = rows.map((r) => `${r.table_name}(${r.cols.split(", ").filter((c) => !HIDDEN_COL.test(c.split(" ")[0])).join(", ")})`).join("\n");
  schemaCache = { at: Date.now(), text };
  return text;
}

const DOMAIN_NOTES = `
Domain notes (important):
- Soft deletes: every main table has a "deleted" timestamptz. A LIVE row has deleted IS NULL OR deleted IN ('infinity','-infinity'). Always filter live rows unless the question is about deleted data.
- users.role: 1 admin, 2 brand, 3 creator (influencer). brands.user_id and influencers.user_id reference users.id. products.user_id is the brand's user id; links.brand_user_id / links.influencer_user_id likewise.
- A "campaign" is a row in products. products.status: 1 new, 2 active, 3 paused, 4 ended. products.activated_at is when it went live.
- Where products has an is_campaign column, only rows with is_campaign = true are campaigns (a product can run several campaigns, products.shop_product_id), and the brand's product catalogue is shop_products (with shop_product_variants). Without that column every products row is both the product and its campaign.
- links = a creator on a campaign. links.status: 1 invited (brand-initiated, pending creator), 2 applied (creator-initiated, pending brand), 3 accepted, 4 rejected, 5 ended. links.clicks_counter = clicks.
- orders reference links (orders.link_id); orders.shopify_amount is in orders.shopify_currency (do not sum across currencies without grouping). orders.commission is text holding the commission RATE IN PERCENT for that order (e.g. '30' = 30%), copied from products.sale_commission — NEVER sum it as money; commission earned is SUM(shopify_amount * commission::numeric / 100).
- sample_requests.status: 'pending' | 'accepted' | 'shipped' | others. payouts.status 'paid' means money went out; amount_value is text.
- Paid plans: users.account_id like 'shopify_<price>_<monthly|yearly>' (e.g. shopify_199_monthly); 'shopify_free_plan' is free; empty = never subscribed. Trials: brands.trial_expiration_date > NOW() means in trial; brands.trial_plan_name set = Linkable-granted trial.
- app_subscriptions (when present) mirrors Shopify: status ACTIVE/CANCELLED/FROZEN/EXPIRED, price_amount, price_after_discount, interval, trial_ends_at, cancelled_at, test.
- Card plans (when app_subscriptions has a provider column): brands without Shopify pay by card through Stripe. users.account_id reads 'stripe_<starter|growth|scale>_<monthly|yearly>' while the plan runs; the app_subscriptions row has provider = 'stripe', price_amount in price_currency (the brand's currency: GBP, USD or EUR), billing_period monthly/yearly, and status FROZEN when the card was declined (past due). Shopify plans are USD: never add card amounts to Shopify amounts, or card amounts in different currencies to each other, without grouping by currency. billing_invoices (when present) lists card plan invoices; total and amount_paid are in minor units (pence).
- Timestamps are timestamptz; use NOW() and date_trunc for periods. Prefer readable column aliases.`;

const AskSchema = z.object({
  sql: z.string().describe("One PostgreSQL SELECT (or WITH ... SELECT) statement, no semicolon, at most 200 rows"),
  explanation: z.string().describe("One or two plain sentences on how the answer was computed and any caveat"),
  chart: z.enum(["none", "bar", "line"]).describe("Best simple visualisation for the result, or none"),
});

function checkSql(sql) {
  const s = String(sql || "").trim().replace(/;+\s*$/, "");
  if (!s) throw new Error("The model returned no SQL");
  if (s.includes(";")) throw new Error("Only a single statement is allowed");
  if (!/^(select|with)\b/i.test(s)) throw new Error("Only SELECT queries are allowed");
  if (FORBIDDEN_SQL.test(s.replace(/'[^']*'/g, "''"))) throw new Error("The generated SQL contains a forbidden keyword");
  if (/--|\/\*/.test(s)) throw new Error("Comments are not allowed in the generated SQL");
  return s;
}

async function runReadOnly(sql, limit = 200) {
  const pool = await getCloudSqlPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 10000");
    const res = await client.query(`SELECT * FROM (${sql}) AS lk_ask LIMIT ${limit + 1}`);
    await client.query("ROLLBACK");
    const rows = res.rows.slice(0, limit).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));
    return { columns: res.fields.map((f) => f.name), rows, truncated: res.rows.length > limit };
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch { /* already aborted */ }
    throw e;
  } finally {
    client.release();
  }
}

async function askData(question) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not configured");
  const client = new Anthropic({ apiKey });
  const schema = await askSchema();
  const system = `You translate an operator's question about the Linkable marketplace (brands run creator campaigns on Shopify) into ONE read-only PostgreSQL query.
Rules: a single SELECT or WITH…SELECT; never modify data; always LIMIT 200 or less; include only the columns needed; group money by currency; filter soft-deleted rows; return dates as dates.
If the question cannot be answered from the schema, write a SELECT that returns a single row with a column "note" explaining why.
Schema (public):
${schema}
${DOMAIN_NOTES}`;
  const first = await client.messages.parse({
    model: ASK_MODEL, max_tokens: 1500,
    output_config: { effort: "medium", format: zodOutputFormat(AskSchema) },
    system,
    messages: [{ role: "user", content: question }],
  });
  const price = ASK_PRICES[ASK_MODEL] || ASK_PRICES["claude-sonnet-5"];
  const cost = (u) => ((u?.input_tokens || 0) * price.in + (u?.output_tokens || 0) * price.out) / 1e6;
  let costUsd = cost(first.usage);
  let { sql, explanation, chart } = first.parsed_output || {};
  sql = checkSql(sql);

  let result;
  try {
    result = await runReadOnly(sql);
  } catch (e) {
    // One repair round with the database error, then give up honestly.
    const fix = await client.messages.parse({
      model: ASK_MODEL, max_tokens: 1500,
      output_config: { effort: "medium", format: zodOutputFormat(AskSchema) },
      system,
      messages: [
        { role: "user", content: question },
        { role: "assistant", content: JSON.stringify({ sql, explanation, chart }) },
        { role: "user", content: `PostgreSQL rejected that query with: ${e.message}\nReturn a corrected query.` },
      ],
    });
    costUsd += cost(fix.usage);
    sql = checkSql(fix.parsed_output?.sql);
    explanation = fix.parsed_output?.explanation || explanation;
    chart = fix.parsed_output?.chart || chart;
    result = await runReadOnly(sql);
  }

  // A one-line answer in words, from the actual rows (small payload, cheap).
  let summary = null;
  try {
    const sample = JSON.stringify(result.rows.slice(0, 30));
    const s = await client.messages.create({
      model: ASK_MODEL, max_tokens: 200,
      output_config: { effort: "low" },
      system: "Answer the operator's question in one or two plain sentences using only the query result. Give the key figures; do not mention SQL. No markdown, no dashes, no exclamation marks.",
      messages: [{ role: "user", content: `Question: ${question}\nResult rows (JSON, up to 30): ${sample}${result.truncated ? "\n(There are more rows than shown.)" : ""}` }],
    });
    costUsd += cost(s.usage);
    summary = s.content?.find((b) => b.type === "text")?.text?.trim() || null;
  } catch (e) {
    console.warn("[insights/ask] summary failed:", e.message);
  }

  return { sql, explanation, chart: chart || "none", summary, ...result, model: ASK_MODEL, cost_usd: Math.round(costUsd * 10000) / 10000 };
}

/* ----------------------------------------------------------- saved metrics */

// A question from "Ask the data" pinned to Home. The SQL is re-validated on save
// and again before every run, so a stored row can never become a write.
let metricsTableReady = null;
async function ensureMetricsTable() {
  if (!metricsTableReady) {
    metricsTableReady = cloudSqlQuery(`
      CREATE TABLE IF NOT EXISTS ops_saved_metrics (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        question text NOT NULL,
        sql text NOT NULL,
        format text,
        by_email text,
        created timestamptz NOT NULL DEFAULT NOW()
      )`).catch((e) => { metricsTableReady = null; throw e; });
  }
  return metricsTableReady;
}

// Reduce a result set to something a card can show:
//   one row, one column        -> a single figure
//   many rows, label + number  -> a sparkline with the latest figure
//   anything else              -> the row count
const metricLabel = (v) => {
  const str = String(v ?? "");
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : str;
};

function shapeMetric(result) {
  const { columns, rows } = result;
  if (!rows.length) return { kind: "empty", value: null };
  const numeric = (v) => typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v));
  if (rows.length === 1 && columns.length === 1) {
    const v = rows[0][columns[0]];
    return { kind: "scalar", value: numeric(v) ? Number(v) : v, label: columns[0] };
  }
  if (rows.length === 1) {
    const col = columns.find((c) => numeric(rows[0][c]));
    if (col) return { kind: "scalar", value: Number(rows[0][col]), label: col };
  }
  const valueCol = columns.find((c) => rows.every((r) => r[c] == null || numeric(r[c])));
  const labelCol = columns.find((c) => c !== valueCol);
  if (valueCol && rows.length > 1) {
    const series = rows.map((r) => Number(r[valueCol]) || 0);
    return {
      kind: "series", value: series[series.length - 1], label: valueCol,
      series, points: rows.length,
      // Dates come back as ISO strings; show the day, not the timestamp.
      lastLabel: labelCol ? metricLabel(rows[rows.length - 1][labelCol]) : null,
    };
  }
  return { kind: "rows", value: rows.length, label: `${rows.length} rows` };
}

async function runMetric(m) {
  try {
    const sql = checkSql(m.sql);
    const result = await runReadOnly(sql, 200);
    return { ...m, ...shapeMetric(result), columns: result.columns, rowCount: result.rows.length };
  } catch (e) {
    return { ...m, kind: "error", error: e.message };
  }
}

/* ------------------------------------------------------------------ search */

async function globalSearch(q) {
  const like = `%${q.replace(/[%_]/g, " ").trim()}%`;
  const [brands, creators, campaigns] = await Promise.all([
    cloudSqlQuery(`
      SELECT u.id AS user_id, b.store_name, u.email, b.store_website, u.account_id
      FROM users u JOIN brands b ON b.user_id = u.id
      WHERE ${BRAND_ACTIVE} AND (b.store_name ILIKE $1 OR u.email ILIKE $1 OR b.store_website ILIKE $1 OR b.first_name ILIKE $1 OR b.last_name ILIKE $1)
      ORDER BY (b.store_name ILIKE $1) DESC, b.store_name LIMIT 6`, [like]),
    cloudSqlQuery(`
      SELECT u.id AS user_id, u.email, i.instagram_username, i.instagram_followers_count,
             COALESCE(NULLIF(TRIM(CONCAT_WS(' ', i.first_name, i.last_name)), ''), i.instagram_username, i.username) AS name
      FROM users u JOIN influencers i ON i.user_id = u.id
      WHERE u.role = 3 AND u.deleted = 'infinity'::timestamptz AND ${ND("i")}
        AND (i.instagram_username ILIKE $1 OR u.email ILIKE $1 OR i.first_name ILIKE $1 OR i.last_name ILIKE $1 OR i.instagram_name ILIKE $1)
      ORDER BY (i.instagram_username ILIKE $1) DESC, i.instagram_username LIMIT 6`, [like]),
    cloudSqlQuery(`
      SELECT p.id, p.title, p.status, b.store_name AS brand_name, u.id AS brand_user_id
      FROM products p JOIN users u ON u.id = p.user_id JOIN brands b ON b.user_id = u.id
      WHERE ${ND("p")} AND p.title ILIKE $1 AND p.status IN (2, 3, 4)
      ORDER BY (p.status = 2) DESC, p.created DESC LIMIT 6`, [like]),
  ]);
  let outbound = [];
  try {
    const teamId = await getDefaultTeamId();
    const { data } = await supabase.from("email_campaigns").select("id, name, status, audience_type").eq("team_id", teamId).ilike("name", like).limit(5);
    outbound = data || [];
  } catch { /* outbound search is best effort */ }
  return {
    brands: brands.rows,
    creators: creators.rows,
    campaigns: campaigns.rows.map((c) => ({ ...c, status_label: PRODUCT_STATUS[c.status] || String(c.status) })),
    outbound,
  };
}

/* ------------------------------------------------------------------ router */

export function insightsRoutes() {
  const router = Router();

  // GET /alerts            → open alerts (dismissed ones filtered out)
  // GET /alerts?all=1      → every alert, dismissed ones carry `dismissed`
  router.get("/alerts", async (req, res) => {
    try {
      const [alerts, dismissals, nudges] = await Promise.all([
        buildAlerts({
          shipDays: int(req.query.shipDays) || undefined,
          applyDays: int(req.query.applyDays) || undefined,
          trialDays: int(req.query.trialDays) || undefined,
        }),
        loadDismissals(req.dbTarget).catch((e) => { console.warn("[insights/alerts] dismissals unavailable:", e.message); return new Map(); }),
        loadNudges(req.dbTarget).catch((e) => { console.warn("[insights/alerts] nudges unavailable:", e.message); return new Map(); }),
      ]);
      const withState = alerts.map((a) => {
        const withDismissal = applyDismissal(a, dismissals.get(a.key));
        const n = nudges.get(a.key);
        return n ? { ...withDismissal, nudge: { at: n.created, by: n.by_email, to: n.to_email } } : withDismissal;
      });
      const open = withState.filter((a) => !a.dismissed);
      res.json({
        alerts: req.query.all === "1" ? withState : open,
        openCount: open.length,
        dismissedCount: withState.length - open.length,
        generatedAt: new Date().toISOString(),
      });
    } catch (e) { console.error("[insights/alerts]", e); res.status(500).json({ error: e.message }); }
  });

  // POST /alerts/dismiss { keys: [{ key, fingerprint }], mode: "done" | "snooze", days?: 7 }
  router.post("/alerts/dismiss", async (req, res) => {
    try {
      const items = Array.isArray(req.body?.keys) ? req.body.keys.slice(0, 200) : [];
      const mode = req.body?.mode === "snooze" ? "snooze" : "done";
      const days = Math.min(Math.max(int(req.body?.days) || 7, 1), 90);
      if (!items.length) return res.status(400).json({ error: "keys required" });
      await ensureDismissTable(req.dbTarget);
      const by = req.admin?.email || null;
      for (const it of items) {
        const key = String(it?.key || it || "").slice(0, 200);
        if (!key) continue;
        await cloudSqlQuery(`
          INSERT INTO ops_alert_dismissals (key, fingerprint, until, by_email, created)
          VALUES ($1, $2, $3, $4, NOW())
          ON CONFLICT (key) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, until = EXCLUDED.until, by_email = EXCLUDED.by_email, created = NOW()`,
          [key, mode === "done" ? String(it?.fingerprint || "") : null, mode === "snooze" ? new Date(Date.now() + days * 86_400_000).toISOString() : null, by]);
      }
      res.json({ ok: true, count: items.length, mode });
    } catch (e) { console.error("[insights/alerts/dismiss]", e); res.status(500).json({ error: e.message }); }
  });

  // POST /alerts/restore { keys: [key] }
  router.post("/alerts/restore", async (req, res) => {
    try {
      const keys = (Array.isArray(req.body?.keys) ? req.body.keys : []).map((k) => String(k?.key || k)).filter(Boolean).slice(0, 200);
      if (!keys.length) return res.status(400).json({ error: "keys required" });
      await ensureDismissTable(req.dbTarget);
      await cloudSqlQuery(`DELETE FROM ops_alert_dismissals WHERE key = ANY($1)`, [keys]);
      res.json({ ok: true, count: keys.length });
    } catch (e) { console.error("[insights/alerts/restore]", e); res.status(500).json({ error: e.message }); }
  });

  // POST /alerts/draft { key } → { subject, body, to, from, alert }
  // Writes the email but sends nothing. The operator reads it, edits it if
  // they want, and sends from the modal.
  router.post("/alerts/draft", async (req, res) => {
    try {
      // Either one key, or several belonging to the same brand.
      const keys = (Array.isArray(req.body?.keys) ? req.body.keys : [req.body?.key])
        .map((k) => String(k || "").slice(0, 200)).filter(Boolean).slice(0, 20);
      if (!keys.length) return res.status(400).json({ error: "key required" });

      const found = await findAlerts(keys);
      if (!found) return res.status(404).json({ error: "Those alerts no longer exist — refresh the page." });
      const alert = found[0];
      if (!alert.brand?.email) return res.status(400).json({ error: "This alert has no brand to write to." });

      // Brand 360 is best-effort context: a draft without it is still usable.
      const brand = alert.brand.user_id
        ? await brand360(alert.brand.user_id).catch((e) => { console.warn("[alerts/draft] brand360:", e.message); return null; })
        : null;

      const sender = { name: req.admin?.name || req.admin?.email || "The Linkable team" };
      const draft = await draftNudge({ alerts: found, brand, sender });

      // Some brand accounts are our own (internal test stores signed up with a
      // linkable.link address). Sending a customer nudge to our own shared
      // inbox is harmless but confusing, so say so rather than hide it.
      const selfAddressed = /@(?:try)?linkable\.link$/i.test(alert.brand.email);

      res.json({
        ...draft,
        to: alert.brand.email,
        toName: alert.brand.store_name || null,
        warning: selfAddressed
          ? "That address is one of ours — this brand looks like an internal test account."
          : null,
        from: nudgeFrom(),
        replyTo: nudgeReplyTo(),
        alert: { key: alert.key, title: alert.title, detail: alert.detail, action: alert.action, severity: alert.severity },
        covers: found.map((a) => ({ key: a.key, title: a.title, severity: a.severity })),
      });
    } catch (e) { console.error("[insights/alerts/draft]", e); res.status(500).json({ error: e.message }); }
  });

  // POST /alerts/send { key, subject, body, alsoDone? }
  // The operator's edited text is trusted (a human wrote it); the RECIPIENT is
  // not — it is re-derived from the alert so the UI can never redirect a send.
  router.post("/alerts/send", async (req, res) => {
    try {
      const keys = (Array.isArray(req.body?.keys) ? req.body.keys : [req.body?.key])
        .map((k) => String(k || "").slice(0, 200)).filter(Boolean).slice(0, 20);
      const subject = String(req.body?.subject || "").trim().slice(0, 200);
      const body = String(req.body?.body || "").trim();
      if (!keys.length || !subject || !body) return res.status(400).json({ error: "key, subject and body are required" });

      const found = await findAlerts(keys);
      if (!found) return res.status(404).json({ error: "Those alerts no longer exist — refresh the page." });
      const alert = found[0];
      const to = alert.brand?.email;
      if (!to) return res.status(400).json({ error: "This alert has no brand to write to." });

      const sent = await sendNudgeEmail({ to, subject, body });
      if (!sent.success) return res.status(502).json({ error: `Could not send: ${sent.error}` });

      await ensureNudgeTable(req.dbTarget);
      await cloudSqlQuery(`
        INSERT INTO ops_brand_nudges (alert_key, alert_kind, fingerprint, user_id, to_email, subject, body, by_email, resend_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [keys.join(","), alert.kind || null, alert.fingerprint || null, alert.brand.user_id || null,
         to, subject, body, req.admin?.email || null, sent.resendId || null]);

      // Sending IS the chase, so close the alert unless asked not to. It comes
      // back on its own if the brand still has not acted and the count changes.
      if (req.body?.alsoDone !== false) {
        await ensureDismissTable(req.dbTarget);
        // Every alert the email covered, not just the first.
        for (const a of found) {
          await cloudSqlQuery(`
            INSERT INTO ops_alert_dismissals (key, fingerprint, until, by_email, created)
            VALUES ($1, $2, NULL, $3, NOW())
            ON CONFLICT (key) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, until = NULL, by_email = EXCLUDED.by_email, created = NOW()`,
            [a.key, String(a.fingerprint || ""), req.admin?.email || null]).catch((e) => {
              console.warn("[alerts/send] could not auto-dismiss:", e.message);
            });
        }
      }

      res.json({ ok: true, to, covered: found.length, resendId: sent.resendId || null });
    } catch (e) { console.error("[insights/alerts/send]", e); res.status(500).json({ error: e.message }); }
  });

  // GET /health — score every brand, plus the churn radar and trial ranking.
  router.get("/health", async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 200);
      res.json(await brandHealth({ limit }));
    } catch (e) { console.error("[insights/health]", e); res.status(500).json({ error: e.message }); }
  });

  // POST /health/snapshot — record today's scores so tomorrow has a trend to
  // compare against. Runs from the daily cron; the level is far less useful
  // than the direction.
  router.post("/health/snapshot", async (_req, res) => {
    try {
      const facts = await loadBrandFacts();
      const scored = facts.map((b) => ({
        user_id: b.user_id,
        score: scoreBrand(b).score,
        paying: /^(shopify_[0-9]+|stripe_)/.test(b.account_id || "") && !b.sub_test,
      }));
      res.json(await snapshotHealth(scored));
    } catch (e) { console.error("[insights/health/snapshot]", e); res.status(500).json({ error: e.message }); }
  });

  // GET /nudge-rules — which alert kinds chase on their own. All off by default.
  router.get("/nudge-rules", async (_req, res) => {
    try { res.json({ limits: NUDGE_LIMITS, rules: await loadRules() }); }
    catch (e) { console.error("[insights/nudge-rules]", e); res.status(500).json({ error: e.message }); }
  });

  // POST /nudge-rules { kind, auto, minAgeHours }
  router.post("/nudge-rules", async (req, res) => {
    try {
      const rules = await setRule({
        kind: String(req.body?.kind || ""),
        auto: req.body?.auto === true,
        minAgeHours: req.body?.minAgeHours,
        by: req.admin?.email || null,
      });
      res.json({ limits: NUDGE_LIMITS, rules });
    } catch (e) { console.error("[insights/nudge-rules]", e); res.status(400).json({ error: e.message }); }
  });

  router.get("/brand/:userId", async (req, res) => {
    try {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.userId)) return res.status(400).json({ error: "Invalid user id" });
      const data = await brand360(req.params.userId);
      if (!data) return res.status(404).json({ error: "Brand not found" });
      res.json(data);
    } catch (e) { console.error("[insights/brand]", e); res.status(500).json({ error: e.message }); }
  });

  router.get("/series", async (req, res) => {
    try { res.json(await homeSeries(String(req.query.range || "90d"))); }
    catch (e) { console.error("[insights/series]", e); res.status(500).json({ error: e.message }); }
  });

  router.post("/ask", async (req, res) => {
    try {
      const question = String(req.body?.question || "").trim().slice(0, 600);
      if (question.length < 4) return res.status(400).json({ error: "Ask a question first" });
      res.json(await askData(question));
    } catch (e) { console.error("[insights/ask]", e); res.status(500).json({ error: e.message }); }
  });

  // GET /metrics — saved questions with their current value (each runs read-only)
  router.get("/metrics", async (_req, res) => {
    try {
      await ensureMetricsTable();
      const { rows } = await cloudSqlQuery(`SELECT id, name, question, sql, by_email, created FROM ops_saved_metrics ORDER BY created`);
      res.json({ metrics: await Promise.all(rows.map(runMetric)) });
    } catch (e) { console.error("[insights/metrics]", e); res.status(500).json({ error: e.message }); }
  });

  router.post("/metrics", async (req, res) => {
    try {
      const name = String(req.body?.name || "").trim().slice(0, 80);
      const question = String(req.body?.question || "").trim().slice(0, 600);
      if (!name) return res.status(400).json({ error: "Give the metric a name" });
      const sql = checkSql(req.body?.sql);
      await runReadOnly(sql, 1); // must actually run before we store it
      await ensureMetricsTable();
      const { rows } = await cloudSqlQuery(
        `INSERT INTO ops_saved_metrics (name, question, sql, by_email) VALUES ($1, $2, $3, $4) RETURNING id, name, question, sql, by_email, created`,
        [name, question, sql, req.admin?.email || null]);
      res.json(await runMetric(rows[0]));
    } catch (e) { console.error("[insights/metrics:create]", e); res.status(400).json({ error: e.message }); }
  });

  router.delete("/metrics/:id", async (req, res) => {
    try {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid id" });
      await ensureMetricsTable();
      await cloudSqlQuery(`DELETE FROM ops_saved_metrics WHERE id = $1::uuid`, [req.params.id]);
      res.json({ ok: true });
    } catch (e) { console.error("[insights/metrics:delete]", e); res.status(500).json({ error: e.message }); }
  });

  router.get("/search", async (req, res) => {
    try {
      const q = String(req.query.q || "").trim();
      if (q.length < 2) return res.json({ brands: [], creators: [], campaigns: [], outbound: [] });
      res.json(await globalSearch(q));
    } catch (e) { console.error("[insights/search]", e); res.status(500).json({ error: e.message }); }
  });

  return router;
}
