// The wording of the Brand Acquisition Sequence ("Brand Acquisition:
// 6-touchpoint sequence", Federico, 15 Dec 2026): six emails over 30 days
// (days 1, 4, 8, 14, 21 and 30) to brands that creators pitched through
// Linkable and that neither registered nor are in a live conversation.
//
// The sentences below are the spec's, word for word. What changes per brand
// is what the spec puts in square brackets: the first name, the brand, the
// creator type, the product, the industry, three creators, the case study
// and the links. Who gets it and when is lib/brand-acquisition.js; sending is
// lib/direct-outreach.js. Pure: nothing here reads or writes anything.

import { cleanGreeting } from "./outreach-quality.js";
import { brandSignupLink } from "./outreach-names.js";
import { VERTICAL_WORDS, followersShort } from "./outreach-matches.js";
import { caseStudyByKey, caseStudyFits, pickCaseStudy } from "./case-studies.js";

export const BRAND_ACQUISITION_SEQUENCE = "brand_acquisition";

const SIGN_OFF = "Best,\n{{signature}}";

// A link with words: "[here](https://...)". Only this sequence writes them
// (see `labelledLinks` on the sequence in direct-outreach.js).
const link = (label, variable) => `[${label}]({{${variable}}})`;

export const BRAND_ACQUISITION_STEPS = [
  {
    afterDays: 0,
    subject: "{{subject1}}",
    body: [
      "{{greeting}}",
      "We came across {{companyName}} and thought there could be a great opportunity to work with {{creatorType}} to generate content and promote your {{specificProduct}}.",
      "We've built Linkable to help brands discover relevant creators, establish partnerships and drive sales through content and affiliate programmes.",
      "Are you currently looking to work with more creators?",
      `You can explore Linkable for free ${link("here", "signup1")}, or we'd be happy to walk you through the platform.`,
      SIGN_OFF,
    ],
  },
  {
    afterDays: 3,
    subject: "3 creators we think could be a great fit for {{companyName}}",
    body: [
      "{{greeting}}",
      "Given {{companyName}}'s focus on {{specificProduct}}, we've identified a few creators who we think could be a great fit for your brand:",
      "{{creators2}}",
      "With Linkable, you can discover more creators like these, access detailed audience demographics, engagement data and previous brand collaborations, and choose who to work with based on your objectives.",
      link("Get started for free", "signup2"),
      `Alternatively, we'd be happy to discuss your creator strategy over a ${link("quick call", "call2")}.`,
      SIGN_OFF,
    ],
  },
  {
    afterDays: 4,
    subject: "{{subject3}}",
    body: [
      "{{greeting}}",
      "Have you considered building a creator affiliate programme for {{companyName}}?",
      "Linkable helps you establish performance-driven creator partnerships, automatically track referred sales and manage commissions through a single platform.",
      "It's a great way to build long-term creator relationships while rewarding measurable results.",
      link("Get started for free", "signup3"),
      `If you'd like to discuss how to structure your programme, feel free to ${link("book a call", "call3")}.`,
      SIGN_OFF,
    ],
  },
  {
    afterDays: 6,
    subject: "{{subject4}}",
    body: [
      "{{greeting}}",
      "{{caseOpening}}",
      "{{caseSentence}}",
      "By partnering with relevant creators and rewarding them for the sales they generated, the brand established an additional revenue channel while increasing its exposure across social media.",
      "Linkable gives brands like {{companyName}} the tools to build, manage and scale their own creator programmes.",
      "If you'd like to explore how a similar strategy could work for your brand, we'd be happy to help.",
      `${link("Book a call", "call4")} or ${link("get started for free", "signup4")}.`,
      SIGN_OFF,
    ],
  },
  {
    afterDays: 7,
    subject: "{{subject5}}",
    body: [
      "{{greeting}}",
      "Finding the right creators and managing partnerships across emails, DMs and spreadsheets can take hours every week.",
      "Linkable's AI Recruiter finds and contacts relevant creators based on your brand, campaign and target audience. Communication, content approvals, affiliate tracking and payouts then sit in one platform.",
      "You can also invite the creators you already work with and manage those partnerships on Linkable for free.",
      link("Get started for free", "signup5"),
      SIGN_OFF,
    ],
  },
  {
    afterDays: 9,
    subject: "{{subject6}}",
    body: [
      "{{greeting}}",
      "If you're considering expanding your creator partnerships at {{companyName}}, we'd be happy to help you identify the right creators, structure your campaign and get your programme off the ground.",
      "You can get started with Linkable for free, and our team can support you throughout the initial setup.",
      // No link is marked in the brief here; the email's action is "Book a call".
      `Would you be interested in a ${link("quick call", "call6")} to explore what this could look like for your brand?`,
      SIGN_OFF,
    ],
  },
];

/** The day of the sequence each email goes on: 1, 4, 8, 14, 21, 30. */
export function sequenceDays(steps = BRAND_ACQUISITION_STEPS) {
  let day = 1;
  return steps.map((s) => (day += s.afterDays));
}

// ------------------------------------------------------------------- links --

export const CALL_URL = "https://calendly.com/federico-linkable/linkable-demo";

const campaign = (n) => `brand-acquisition-${n}`;

/** The demo call, marked as email `n` of this sequence. Pure. */
export function callLink(n) {
  return `${CALL_URL}?${new URLSearchParams({ utm_source: "outreach", utm_medium: "email", utm_campaign: campaign(n) })}`;
}

/** The brand sign-up with their address filled in, marked as email `n`. Pure. */
export const signupLink = (row, n) => brandSignupLink(row, campaign(n));

const LABELLED_LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;

/** A text with "[words](address)" links, as [{ text }] and { label, url }
 *  pieces in order. Pure. */
export function linkPieces(text) {
  const out = [];
  let last = 0;
  const s = String(text ?? "");
  for (const m of s.matchAll(LABELLED_LINK)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push({ label: m[1], url: m[2] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** The same text for a mail program that shows no links: the words, then
 *  the address in brackets. Pure. */
export function plainLinks(text) {
  return String(text ?? "").replace(LABELLED_LINK, "$1 ($2)");
}

// ------------------------------------------------------------------- names --

// Words that show the "contact name" is a job, a department or the company.
const NOT_A_PERSON = new Set([
  "team", "marketing", "founder", "cofounder", "co-founder", "ceo", "cmo", "coo", "owner", "manager", "director", "head",
  "customer", "customers", "support", "sales", "pr", "press", "partnerships", "partnership", "partner", "influencer",
  "influencers", "brand", "brands", "social", "media", "ecommerce", "e-commerce", "office", "department", "service",
  "services", "care", "info", "hello", "admin", "contact", "enquiries", "inquiries", "the", "ltd", "limited", "inc",
  "llc", "gmbh", "company", "co", "studio", "shop", "store", "official", "hq", "group", "collabs", "collab",
]);

/**
 * The first name to greet a brand's contact by, or "" when there is none we
 * would stand behind. A role, a department or the company in that field is
 * not a name ("Marketing Team", "Founder", the brand's own name); what is
 * left goes through the house check every brand greeting gets (cleanGreeting
 * in outreach-quality.js: no digits, no initials, and the address must not
 * plainly be somebody else's). Pure.
 */
export function firstNameOf(contactName, email = "", brandName = "") {
  const full = String(contactName || "").replace(/\s+/g, " ").trim();
  if (!full || /[@\d/|]/.test(full)) return "";
  if (brandName && full.toLowerCase() === String(brandName).trim().toLowerCase()) return "";
  const words = full.split(" ");
  if (words.some((w) => NOT_A_PERSON.has(w.toLowerCase().replace(/[.,]/g, "")))) return "";
  const greeting = cleanGreeting({ audience: "brand", to_email: email, variables: { greeting: `Hi ${words[0]},`, language: "en" } });
  const m = /^Hi (.+),$/.exec(greeting);
  return m ? m[1] : "";
}

// ---------------------------------------------------------------- category --

// How a category reads when the brand's own facts are too thin to name a
// real product. `creatorType` fills "work with ___", `specificProduct` fills
// "promote your ___" and "focus on ___", `industry` fills "other brands in
// the ___ space". Fixed wording, so nothing is invented about the brand.
export const CATEGORY_WORDS = {
  FASHION_ACCESSORIES: { creatorType: "fashion and accessories creators", specificProduct: "fashion and accessories", industry: "fashion and accessories" },
  BEAUTY_SKINCARE: { creatorType: "beauty and skincare creators", specificProduct: "beauty and skincare products", industry: "beauty and skincare" },
  BABY_PARENTING: { creatorType: "baby and parenting creators", specificProduct: "baby and parenting products", industry: "baby and parenting" },
  HEALTH_WELLNESS: { creatorType: "health and wellness creators", specificProduct: "health and wellness products", industry: "health and wellness" },
  HOME_LIVING: { creatorType: "home and interiors creators", specificProduct: "home and living products", industry: "home and living" },
  FOOD_BEVERAGE: { creatorType: "food and drink creators", specificProduct: "food and drink products", industry: "food and drink" },
  FITNESS_SPORTS: { creatorType: "fitness creators", specificProduct: "fitness products", industry: "fitness" },
  PETS: { creatorType: "pet creators", specificProduct: "pet products", industry: "pet care" },
  TECHNOLOGY: { creatorType: "tech creators", specificProduct: "tech products", industry: "tech" },
  LUXURY: { creatorType: "luxury lifestyle creators", specificProduct: "luxury products", industry: "luxury" },
  TRAVEL: { creatorType: "travel creators", specificProduct: "travel products", industry: "travel" },
};

/** What a creator posts about, in plain words, for a brand of `category`. */
export const nicheWords = (category) => VERTICAL_WORDS[String(category || "").toUpperCase()] || "";

// ---------------------------------------------------------------- creators --

/** "12k followers", rounded the way the other brand emails round. Pure. */
export const followerWords = (n) => `${followersShort(n)} followers`;

/**
 * Email 2's three creators, as the spec lays them out:
 *   [Creator] — [Follower count · Content category]
 *   [Why they're relevant and a potential collaboration idea.]
 * The creator is their Instagram handle, linked to their profile. "" when
 * there are not three complete ones, so the email fails instead of going out
 * with a gap. Pure.
 */
export function creatorsBlock(creators) {
  const list = Array.isArray(creators) ? creators : [];
  const whole = list.filter((c) => /^[\w.]{2,30}$/.test(String(c?.handle || "")) && Number(c.followers) > 0 && c.category && String(c.note || "").trim());
  if (list.length !== 3 || whole.length !== 3) return "";
  return whole.map((c) =>
    `[@${c.handle}](https://www.instagram.com/${c.handle}/) — ${followerWords(c.followers)} · ${c.category}\n${String(c.note).trim()}`).join("\n\n");
}

// ---------------------------------------------------------------- the copy --

/**
 * Everything the six emails read, worked out from what was kept on the row
 * when the brand was enrolled (lib/brand-acquisition.js `outboxRow`). Done
 * at the moment of sending, so a sentence changed here changes for everyone
 * who has not had that email yet. Pure.
 */
export function acquisitionCopy(row) {
  const v = row.variables || {};
  const brand = { category: v.category };
  const study = caseStudyByKey(v.caseStudy) || pickCaseStudy(brand);
  const industry = String(v.industry || "").trim();
  const out = {
    ...v,
    // The spec greets by first name. With no name we can stand behind, "Hi
    // there," is the one departure from its wording.
    greeting: String(v.firstName || "").trim() ? `Hi ${String(v.firstName).trim()},` : "Hi there,",
    creators2: creatorsBlock(v.creators),
    // The spec's opening names the brand's own industry. That is only true
    // when the example is from it; otherwise the example is offered as one
    // from ecommerce in general.
    caseOpening: caseStudyFits(study, brand) && industry
      ? `We thought you might find it interesting to see how other brands in the ${industry} space are turning creator partnerships into a scalable acquisition channel.`
      : "We thought you might find it interesting to see how other ecommerce brands are turning creator partnerships into a scalable acquisition channel.",
    caseSentence: study.sentence,
    subject4: study.subject,
  };
  for (let n = 1; n <= BRAND_ACQUISITION_STEPS.length; n++) {
    out[`signup${n}`] = signupLink(row, n);
    out[`call${n}`] = callLink(n);
  }
  return out;
}
