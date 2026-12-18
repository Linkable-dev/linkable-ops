// Where an account came from: one short key per user, read the same way on
// every ops page that shows it (Users brands + creators, Brand 360).
//
// The main app records the visit that led to a sign up in signup_attributions
// (main app PR #441, prod since 20 Oct 2026): UTM tags, the referring page,
// an in-app browser. Accounts we made ourselves (Autopilot outreach, a
// referral, a brand's email invite) have no such row, because the account is
// older than her first visit, so those are read from the tables that made
// them. users.signup_source only says website vs Shopify App Store and decides
// billing; App Store wins because the install itself is the source.
//
// Keys, in the order they are tested:
//   app_store     installed from the Shopify App Store (signup_source, or
//                 arrived from admin.shopify.com / apps.shopify.com with no
//                 pitch behind it)
//   team_invite   a brand's teammate: she joined through a team invite link
//                 (/auth/team/…) or is in brand_members. Tested first, because
//                 she did not sign up a brand of her own
//   creator_pitch a brand that signed up from a creator's pitch: the main app
//                 writes utm_source creator_pitch (utm_content is the pitch),
//                 over any tag, so it is tested before the rest of the visit;
//                 a first visit on a pitch link (/p/<token>) counts the same
//   chatgpt       utm_source chatgpt.com (ChatGPT search adds it) or a
//                 chatgpt.com / openai referrer
//   newsletter    utm_source newsletter: a link in one of our newsletters
//                 (the weekly brand edition from ops, the creators' from the app)
//   outreach      utm_source outreach (our own emails), or an account made for
//                 a creator by Autopilot recruiting (sourcing_candidates)
//   email         go.linkable.link: the click-tracking redirect in our emails
//   instagram     utm ig/instagram, the Instagram in-app browser or referrer
//   tiktok        the same for TikTok
//   google        a Google search referrer (accounts.google.com is the Google
//                 sign-in page, not search, and does not count)
//   website       a CTA on linkable.link (the site tags them utm_source=website)
//                 or linkable.link as the referrer with no tag
//   other         any other tag or referring site (source_detail names it)
//   direct        a recorded visit with no tag and no referrer
//   referral      a creator who referred her (referrals)
//   brand_invite  a brand invited her by email (external_creator_invites)
//   unknown       nothing recorded: most accounts older than 20 Oct 2026
//
// UTM values are whatever the link carried, so they are lower-cased and
// matched loosely ("chatgpt.co" was seen once).

export const SIGNUP_SOURCE_KEYS = [
  "app_store", "team_invite", "creator_pitch", "chatgpt", "newsletter", "outreach", "email", "instagram", "tiktok", "google",
  "website", "other", "direct", "referral", "brand_invite", "unknown",
];

const HOST = (ref) => `LOWER(COALESCE(SUBSTRING(${ref} FROM '^[a-zA-Z]+://([^/:?#]+)'), ''))`;

// The LEFT JOIN LATERAL that gives every row `src.source` and
// `src.source_detail` (the raw tag, referrer host or table behind the key).
// `u` must be the users row. `schema` is mainAppSchema(); a table the target
// lacks is simply not consulted, so the query never fails on it.
export function signupSourceJoin(schema, u = "u") {
  const has = schema || {};
  if (!has.signupAttributions) {
    // Without the visit table only the made-by-us tables can answer.
    return `LEFT JOIN LATERAL (SELECT ${madeByUsCase(has, u, "'unknown'")} AS source,
                                      ${madeByUsDetail(has, u)} AS source_detail) src ON true`;
  }
  const utm = `LOWER(COALESCE(sa.utm_source, ''))`;
  const inApp = `LOWER(COALESCE(sa.in_app, ''))`;
  const host = HOST("sa.referrer");
  const path = `COALESCE(sa.landing_path, '')`;
  const visit = `CASE
      WHEN ${path} LIKE '/auth/team/%' THEN 'team_invite'
      WHEN ${utm} = 'creator_pitch' OR ${path} LIKE '/p/%' THEN 'creator_pitch'
      WHEN ${host} IN ('admin.shopify.com', 'apps.shopify.com') THEN 'app_store'
      WHEN ${utm} LIKE '%chatgpt%' OR ${host} LIKE '%chatgpt.com' OR ${host} LIKE '%openai.com' THEN 'chatgpt'
      WHEN ${utm} = 'newsletter' THEN 'newsletter'
      WHEN ${utm} = 'outreach' THEN 'outreach'
      WHEN ${host} = 'go.linkable.link' THEN 'email'
      WHEN ${utm} IN ('ig', 'instagram') OR ${inApp} = 'instagram' OR ${host} LIKE '%instagram.com' THEN 'instagram'
      WHEN ${utm} = 'tiktok' OR ${inApp} = 'tiktok' OR ${host} LIKE '%tiktok.com' THEN 'tiktok'
      WHEN ${utm} LIKE '%google%' OR (${host} ~ '(^|\\.)google\\.' AND ${host} <> 'accounts.google.com') THEN 'google'
      WHEN ${utm} = 'website' OR ${host} IN ('linkable.link', 'www.linkable.link') THEN 'website'
      WHEN ${utm} <> '' THEN 'other'
      WHEN ${host} <> '' AND ${host} NOT LIKE '%linkable.link' AND ${host} <> 'accounts.google.com' THEN 'other'
      ELSE 'direct'
    END`;
  const visitDetail = `CONCAT_WS(' · ',
      CASE WHEN ${path} LIKE '/auth/team/%' THEN 'Team invite link'
           WHEN ${path} LIKE '/p/%' THEN 'Pitch link' END,
      NULLIF(CONCAT_WS(' / ', NULLIF(sa.utm_source, ''), NULLIF(sa.utm_medium, ''), NULLIF(sa.utm_campaign, '')), ''),
      NULLIF(${host}, ''),
      NULLIF(sa.in_app, ''))`;
  return `LEFT JOIN signup_attributions sa ON sa.user_id = ${u}.id
       LEFT JOIN LATERAL (
         SELECT CASE
                  WHEN ${u}.signup_source = 'app_store' THEN 'app_store'
                  ${teamCase(has, u, "'team_invite'")}
                  WHEN sa.user_id IS NOT NULL THEN ${visit}
                  ELSE ${madeByUsCase(has, u, "'unknown'")}
                END AS source,
                CASE
                  WHEN ${u}.signup_source = 'app_store' THEN 'Shopify App Store'
                  ${teamCase(has, u, "'Added to a brand team'")}
                  WHEN sa.user_id IS NOT NULL THEN NULLIF(${visitDetail}, '')
                  ELSE ${madeByUsDetail(has, u)}
                END AS source_detail
       ) src ON true`;
}

// A teammate a brand added (brand_members). Empty where the target lacks the table.
function teamCase(has, u, value) {
  return has.brandMembers
    ? `WHEN ${u}.id IN (SELECT user_id FROM brand_members) THEN ${value}`
    : "";
}

// Not correlated on purpose: `x IN (SELECT …)` runs once as a hashed set,
// where a correlated EXISTS inside a CASE would scan per row (neither
// sourcing_candidates.user_id nor external_creator_invites.email is indexed).
function madeByUsCase(has, u, fallback) {
  const arms = [];
  if (has.sourcingCandidates) arms.push(`WHEN ${u}.id IN (SELECT user_id FROM sourcing_candidates WHERE user_id IS NOT NULL) THEN 'outreach'`);
  if (has.referrals) arms.push(`WHEN ${u}.id IN (SELECT referee_user_id FROM referrals WHERE referee_user_id IS NOT NULL) THEN 'referral'`);
  if (has.externalCreatorInvites) arms.push(`WHEN LOWER(${u}.email) IN (SELECT LOWER(email) FROM external_creator_invites WHERE email IS NOT NULL) THEN 'brand_invite'`);
  arms.push(`WHEN ${u}.signup_source = 'app_store' THEN 'app_store'`);
  const team = teamCase(has, u, "'team_invite'");
  if (team) arms.unshift(team);
  return `CASE ${arms.join(" ")} ELSE ${fallback} END`;
}

function madeByUsDetail(has, u) {
  const arms = [];
  if (has.sourcingCandidates) arms.push(`WHEN ${u}.id IN (SELECT user_id FROM sourcing_candidates WHERE user_id IS NOT NULL) THEN 'Account made by Autopilot recruiting'`);
  if (has.referrals) arms.push(`WHEN ${u}.id IN (SELECT referee_user_id FROM referrals WHERE referee_user_id IS NOT NULL) THEN 'Referred by a creator'`);
  if (has.externalCreatorInvites) arms.push(`WHEN LOWER(${u}.email) IN (SELECT LOWER(email) FROM external_creator_invites WHERE email IS NOT NULL) THEN 'Invited by a brand by email'`);
  arms.push(`WHEN ${u}.signup_source = 'app_store' THEN 'Shopify App Store'`);
  const team = teamCase(has, u, "'Added to a brand team'");
  if (team) arms.unshift(team);
  return `CASE ${arms.join(" ")} ELSE NULL END`;
}

// Column filter: one key, or several comma-separated ("chatgpt,google").
// Unknown keys are dropped, so nothing from the client reaches the SQL.
export const signupSourceFilter = (params, raw) => {
  const keys = String(raw).split(",").map((k) => k.trim()).filter((k) => SIGNUP_SOURCE_KEYS.includes(k));
  if (!keys.length) return null;
  params.push(keys);
  return `src.source = ANY($${params.length}::text[])`;
};

export const SIGNUP_SOURCE_SORT = `src.source`;
