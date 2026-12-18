// The case studies email 4 of the Brand Acquisition Sequence may quote
// ("Industry-specific case study", Federico's spec of 15 Dec 2026).
//
// RULES FOR THIS FILE
// - Every entry is a VERIFIED commercial result supplied by the team, with
//   the figures exactly as they were given. Never add an entry, a figure or a
//   brand from memory, from the web or from a model: an email that quotes a
//   number nobody can stand behind is worse than no email.
// - An entry is an industry example, not a Linkable customer story. Nothing
//   here may say or imply that the featured brand got its results with
//   Linkable.
// - `industries` are the brand database's category keys (pitch_brands
//   .category) the example belongs to. A brand in one of them is told "other
//   brands in the <industry> space"; any other brand is told "other ecommerce
//   brands", because the example is not from its space.
//
// It ships with the one example the spec itself gives.

export const CASE_STUDIES = [
  {
    key: "duradry",
    brand: "Duradry",
    descriptor: "a personal care brand",
    industries: ["BEAUTY_SKINCARE", "HEALTH_WELLNESS"],
    sentence: "Duradry, a personal care brand, generated over $50,000 in affiliate sales in under seven months while reducing its customer acquisition costs by 29%.",
    subject: "How a personal care brand built a creator sales channel",
  },
];

export const DEFAULT_CASE_STUDY = CASE_STUDIES[0];

const categoryOf = (brand) => String(brand?.category || "").trim().toUpperCase();

/** The example for one brand: the one from its own industry when there is
 *  one, otherwise the default. Pure. */
export function pickCaseStudy(brand) {
  const category = categoryOf(brand);
  return CASE_STUDIES.find((c) => c.industries.includes(category)) || DEFAULT_CASE_STUDY;
}

export function caseStudyByKey(key) {
  return CASE_STUDIES.find((c) => c.key === key) || null;
}

/** Whether the example is from the brand's own industry. Pure. */
export function caseStudyFits(study, brand) {
  return !!study && study.industries.includes(categoryOf(brand));
}
