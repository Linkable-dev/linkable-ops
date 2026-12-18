// Did a brand we DMed become a customer? The question the whole DM queue is
// for, and until now nothing could answer it.
//
// Matched against the product database (prod) by the three things a signup
// records and a lead knows: the *.myshopify.com address (users.shopify_shop),
// the storefront domain (users.shopify_storefront, brands.store_website), and
// the email. Only signups after the DM count - a brand that was already a
// customer should never have been in the queue, and is not a conversion.

import { cloudSqlQuery, runWithDbTarget } from "./cloudsql.js";
import { supabase } from "./supabase.js";
import { mainAppSchema } from "./mainAppSchema.js";
import { notTeamSeatSql } from "./mainAppSql.js";

const TABLE = "prospector_leads";

export const bareDomain = (value) => String(value || "").trim().toLowerCase()
  .replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] || null;

// Which lead a signup belongs to, by the strongest signal first.
export function matchSignup(lead, signups) {
  const shop = bareDomain(lead.myshopify_domain);
  const domain = bareDomain(lead.domain);
  const email = String(lead.contact_email || "").trim().toLowerCase() || null;
  for (const s of signups) {
    if (shop && bareDomain(s.shopify_shop) === shop) return { signup: s, how: "shopify store" };
  }
  for (const s of signups) {
    if (domain && [s.shopify_storefront, s.store_website, s.shopify_shop].map(bareDomain).includes(domain)) {
      return { signup: s, how: "domain" };
    }
  }
  for (const s of signups) {
    if (email && String(s.email || "").toLowerCase() === email) return { signup: s, how: "email" };
  }
  return null;
}

// A brand that signed up from its private link (converted_match "invite",
// written by lib/instagram-dm-after.js when the app says the link was used)
// is the strongest match there is: the app named the account. Nothing here
// replaces it with a domain or an email match.
export const INVITE_MATCH = "invite";

/**
 * What to write for each lead, from the sign-ups read. Pure.
 *   - a lead with no conversion gets one from the first sign-up after its DM
 *     that matches, unless that account is already another lead's (`taken`):
 *     one sign-up is one conversion, never two;
 *   - a lead matched before the account was recorded gets only the account
 *     (converted_user_id), its date and its match left as they are;
 *   - a lead converted by its private link is left alone.
 * → [{ handle, how, patch, fresh }]
 */
export function planConversions(leads, signups, taken = []) {
  const used = new Set((taken || []).map(String).filter(Boolean));
  for (const lead of leads || []) {
    if (lead.converted_user_id) used.add(String(lead.converted_user_id));
    if (lead.dm_invite_user_id) used.add(String(lead.dm_invite_user_id));
  }
  const out = [];
  for (const lead of leads || []) {
    if (!lead.dm_sent_at || lead.converted_match === INVITE_MATCH || lead.converted_user_id) continue;
    const after = (signups || []).filter((s) => new Date(s.created) >= new Date(lead.dm_sent_at)
      && !(s.user_id && used.has(String(s.user_id))));
    const hit = matchSignup(lead, after);
    if (!hit) continue;
    if (hit.signup.user_id) used.add(String(hit.signup.user_id));
    if (lead.converted_at) {
      if (hit.signup.user_id) out.push({ handle: lead.handle, how: hit.how, fresh: false, patch: { converted_user_id: String(hit.signup.user_id) } });
      continue;
    }
    out.push({
      handle: lead.handle, how: hit.how, fresh: true,
      patch: {
        converted_at: new Date(hit.signup.created).toISOString(),
        converted_match: hit.how,
        converted_user_id: hit.signup.user_id ? String(hit.signup.user_id) : null,
      },
    });
  }
  return out;
}

// → { checked, converted: [{ handle, how }] }
export async function refreshConversions() {
  // A thousand rows a read is all the API gives, and the board's target is a
  // thousand DMs a month: read every page.
  const leads = [];
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await supabase
      .from(TABLE)
      .select("handle,domain,myshopify_domain,contact_email,dm_sent_at,converted_at,converted_match,converted_user_id,dm_invite_user_id")
      .not("dm_sent_at", "is", null)
      .order("handle", { ascending: true })
      .range(from, from + 999);
    if (error) throw error;
    leads.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const open = (leads || []).filter((l) => !l.converted_user_id && l.converted_match !== INVITE_MATCH);
  if (!open.length) return { checked: 0, converted: [] };

  const earliest = open.reduce((m, l) => (l.dm_sent_at < m ? l.dm_sent_at : m), open[0].dm_sent_at);
  // A teammate a brand invited is not a new brand, so not a conversion.
  const schema = await mainAppSchema("prod");
  const { rows: signups } = await runWithDbTarget("prod", () => cloudSqlQuery(`
    SELECT u.id::text AS user_id, u.email, u.shopify_shop, u.shopify_storefront, b.store_website, u.created
    FROM users u LEFT JOIN brands b ON b.user_id = u.id
    WHERE u.role = 2 AND u.created >= $1 AND ${notTeamSeatSql(schema)}`, [earliest]));

  const converted = [];
  for (const change of planConversions(leads, signups)) {
    const { error: saveError } = await supabase.from(TABLE).update(change.patch).eq("handle", change.handle);
    if (saveError) throw saveError;
    if (change.fresh) converted.push({ handle: change.handle, how: change.how });
  }
  return { checked: open.filter((l) => !l.converted_at).length, converted };
}
