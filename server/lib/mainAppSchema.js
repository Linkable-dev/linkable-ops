// Which parts of the main app's schema the target database has.
//
// ops reads prod and dev, and the two are rarely on the same main-app release:
// dev gets a table weeks before a promotion takes it to prod. A query that names
// a table or column the target lacks fails the whole request (42P01 / 42703),
// so every query that touches something new asks here first and keeps the old
// SQL where it is absent. The answer is cached per target for a few minutes, so
// a promotion is picked up without a restart.
//
//   appSubscriptions   app_subscriptions (the Shopify subscription mirror)
//   cardBilling        app_subscriptions.provider: card plans billed by Stripe
//                      are rows with provider 'stripe' (main app PR #371)
//   billingInvoices    billing_invoices, the card plan invoices (#371)
//   invoiceRetries     billing_invoices.amount_due / attempt_count /
//                      next_payment_attempt (payments part 2, #377)
//   shopProducts       shop_products + shop_product_variants: the catalogue (#376)
//   isCampaign         products.is_campaign: a products row is a campaign (#376)
//   payoutHolds        payout_holds (#377)
//   creatorFeeCharges  creator_fee_charges, fees charged on approval (#372)
//   connectIssues      connect_account_issues (#377)
//   inviteLinks        invite_links, private campaign invite links (#379)
//   signupAttributions signup_attributions, where a sign up came from (#441)
//   sourcingCandidates sourcing_candidates, Autopilot recruiting
//   referrals          referrals, creator-to-creator referrals
//   externalCreatorInvites external_creator_invites, brands' email invites
//   brandMembers       brand_members, people a brand added to its team
//   pitches            pitches + pitch_brands, creators' pitches to brands
//   reviewFlags        creator_review_flags, creators flagged for a look after
//                      repeated deadline pauses (QA 233)
import { cloudSqlQuery, currentDbTarget } from "./cloudsql.js";

const TTL_MS = 5 * 60_000;
const cache = new Map(); // target -> { at, value }

const col = (table, column) =>
  `EXISTS (SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${column}')`;
const tbl = (table) => `to_regclass('public.${table}') IS NOT NULL`;

const PROBE_SQL = `SELECT
  ${tbl("app_subscriptions")} AS app_subscriptions,
  ${col("app_subscriptions", "provider")} AS card_billing,
  ${tbl("billing_invoices")} AS billing_invoices,
  ${col("billing_invoices", "amount_due")} AS invoice_retries,
  ${tbl("shop_products")} AS shop_products,
  ${col("products", "is_campaign")} AS is_campaign,
  ${tbl("payout_holds")} AS payout_holds,
  ${tbl("creator_fee_charges")} AS creator_fee_charges,
  ${tbl("connect_account_issues")} AS connect_issues,
  ${tbl("invite_links")} AS invite_links,
  ${tbl("signup_attributions")} AS signup_attributions,
  ${tbl("sourcing_candidates")} AS sourcing_candidates,
  ${tbl("referrals")} AS referrals,
  ${tbl("external_creator_invites")} AS external_creator_invites,
  ${tbl("creator_review_flags")} AS review_flags,
  ${tbl("brand_members")} AS brand_members,
  (${col("pitches", "token")} AND ${tbl("pitch_brands")}) AS pitches`;

const NOTHING = Object.freeze({
  appSubscriptions: false, cardBilling: false, billingInvoices: false, invoiceRetries: false,
  shopProducts: false, isCampaign: false, payoutHolds: false, creatorFeeCharges: false,
  connectIssues: false, inviteLinks: false,
  signupAttributions: false, sourcingCandidates: false, referrals: false, externalCreatorInvites: false,
  reviewFlags: false, brandMembers: false, pitches: false,
});

export async function mainAppSchema(target = currentDbTarget()) {
  const hit = cache.get(target);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let value = NOTHING;
  try {
    const { rows } = await cloudSqlQuery(PROBE_SQL, [], target);
    const r = rows[0] || {};
    value = Object.freeze({
      appSubscriptions: r.app_subscriptions === true,
      cardBilling: r.card_billing === true,
      billingInvoices: r.billing_invoices === true,
      invoiceRetries: r.invoice_retries === true,
      shopProducts: r.shop_products === true,
      isCampaign: r.is_campaign === true,
      payoutHolds: r.payout_holds === true,
      creatorFeeCharges: r.creator_fee_charges === true,
      connectIssues: r.connect_issues === true,
      inviteLinks: r.invite_links === true,
      signupAttributions: r.signup_attributions === true,
      sourcingCandidates: r.sourcing_candidates === true,
      referrals: r.referrals === true,
      externalCreatorInvites: r.external_creator_invites === true,
      reviewFlags: r.review_flags === true,
      brandMembers: r.brand_members === true,
      pitches: r.pitches === true,
    });
  } catch (err) {
    // A failed probe answers "nothing new", so callers run the old SQL. Not
    // cached, so the next request asks again.
    console.warn(`[mainAppSchema] probe failed on ${target}: ${err.message}`);
    return NOTHING;
  }
  cache.set(target, { at: Date.now(), value });
  return value;
}
