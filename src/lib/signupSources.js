// Labels for where an account came from. The keys and how each is decided
// live in server/lib/signupSource.js; keep the two lists in step.
export const SIGNUP_SOURCE_LABELS = {
  creator_pitch: "Creator pitch",
  team_invite: "Team invite",
  chatgpt: "ChatGPT",
  google: "Google",
  website: "Website",
  newsletter: "Newsletter",
  outreach: "Outreach",
  email: "Email link",
  instagram: "Instagram",
  tiktok: "TikTok",
  app_store: "Shopify App Store",
  referral: "Referral",
  brand_invite: "Brand invite",
  other: "Other",
  direct: "Direct",
  unknown: "Not recorded",
};

// Options for the column filter, in the order an operator scans them. Not
// team_invite: team members are not rows in the Brands list (they show on
// their brand's row), so filtering by it would always come back empty.
export const SIGNUP_SOURCE_OPTIONS = Object.entries(SIGNUP_SOURCE_LABELS)
  .filter(([value]) => value !== "team_invite")
  .map(([value, label]) => ({ value, label }));

export function signupSourceLabel(key) {
  return SIGNUP_SOURCE_LABELS[key] || SIGNUP_SOURCE_LABELS.unknown;
}

// The hover text: what was recorded behind the label.
export function signupSourceTitle(row) {
  if (!row?.source || row.source === "unknown") {
    return "No record of where this account came from. Sources are recorded for sign ups since 20 Oct 2026.";
  }
  return row.source_detail || signupSourceLabel(row.source);
}
