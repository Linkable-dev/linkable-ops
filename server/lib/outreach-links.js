// Where the links in our cold emails go: the website, never straight to the
// app's sign up. A creator we wrote to opened the sign up, saw a Google log in
// before anything about Linkable, and it looked suspicious (Federico, 23 Dec
// 2026). Creators get the creators page, brands the home page.
//
// The utm_* tags ride along: the website copies them onto its own sign-up
// buttons (linkable-landing-page, src/design/links.js), so signup_attributions
// still shows the campaign. The person's address is left out on purpose: the
// website does not pass it on, and it has no place in a public page's address.

export const PAGES = {
  creator: "https://www.linkable.link/creators",
  brand: "https://www.linkable.link/",
};

/** The page for this audience, marked as `campaign`. Pure. */
export function websiteLink(audience, campaign, content = "") {
  const params = new URLSearchParams({ utm_source: "outreach", utm_medium: "email", utm_campaign: campaign });
  if (content) params.set("utm_content", content);
  return `${audience === "creator" ? PAGES.creator : PAGES.brand}?${params}`;
}

/** The link in the creator acquisition emails, marked with the creator's
 *  vertical and country. Takes a candidate or an outbox row's variables. Pure. */
export function creatorAcquisitionLink({ vertical, country } = {}) {
  return websiteLink("creator", "creator_acquisition", `${vertical || ""}_${String(country || "").toLowerCase()}`);
}
