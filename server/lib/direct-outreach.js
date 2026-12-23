// Our own sender for the people linkable-prospector hands over: brands from
// brand@linkable.link, creators from influencer@linkable.link.
//
// The worker inserts one row per person into prospector_outbox, with the values
// the wording interpolates. Everything after that happens here, with nobody
// pressing anything: each step goes out when it is due, and the sequence stops
// at a reply, an unsubscribe, a bounce or a spam complaint.
//
// The brand wording below is the wording that was in the Lemlist campaigns,
// moved here as it stood. The creator wording is about Pitch (22 Nov 2026). Change a sentence here and it changes for everyone
// who has not had that step yet.

import crypto from "node:crypto";
import { supabase } from "./supabase.js";
import { mendVariables, refusal } from "./outreach-quality.js";
import { creatorAcquisitionLink, websiteLink } from "./outreach-links.js";
import { NAMES_SEQUENCE, namesEligible, namesVariables } from "./outreach-names.js";
import { MATCHES_SEQUENCE, loadCreatorPool, matchesCopy, matchesEligible, matchesVariables, pickCreators } from "./outreach-matches.js";
import { BRAND_ACQUISITION_SEQUENCE, BRAND_ACQUISITION_STEPS, acquisitionCopy, linkPieces, plainLinks } from "./brand-acquisition-copy.js";

const TABLE = "prospector_outbox";
// One row per email, with what happened to it. Kept for analysis.
const EMAILS = "prospector_outbox_emails";
const RESEND_API_URL = "https://api.resend.com/emails";

export const MAILBOXES = {
  brand: "brand@linkable.link",
  creator: "influencer@linkable.link",
};

// The most one mailbox sends in a day, first emails and follow-ups together.
// How many NEW people start is RAMP, below; this is the ceiling over both.
export const MAILBOX_DAILY_CEILING = 90;
const MAX_ATTEMPTS = 3;

const SIGN_OFF = "{{signature}}\nlinkable.link";
// The home page is written for brands; creators have a page of their own.
const CREATOR_SIGN_OFF = "{{signature}}\nlinkable.link/creators";
const DEMO = "Easier to show than explain, if you've got 15 minutes:\nhttps://calendly.com/federico-linkable/linkable-demo";
const NINETEEN = "One store we work with had 19 creators apply in their first month. All on commission, nothing up front.";
// Creators hear about Pitch, and nothing else: it is what a creator can use
// the day they join, whichever brands are on Linkable that week.
const WHAT_IT_IS =
  "I work on Linkable. It lets you pitch any brand you'd like to work with. You pick the brand, we help you write the proposal, send it to the right person there, and follow up for you.";
const FREE = "Ten pitches a month are free.";
const CREATOR_FOLLOW_UPS = [
  {
    afterDays: 4,
    body: [
      "{{greeting}}",
      "Quick one. The slow part of pitching a brand is finding who to write to and chasing an answer. Linkable does both for you.",
      "You choose the brand and what you want in return: a gift, a fee, commission, or open to discuss.",
      CREATOR_SIGN_OFF,
    ],
  },
  {
    afterDays: 6,
    body: [
      "{{greeting}}",
      "Last one from me. If there's a brand you've wanted to work with, you can pitch them on Linkable in a few minutes, and it's free for ten a month.",
      "Either way, good luck with it.",
      CREATOR_SIGN_OFF,
    ],
  },
];
// Strategic partners ("Pillar 1: Creator Partners", Federico, 16 Dec 2026):
// people who teach or lead other creators, in the UK and the US. Four emails
// on days 1, 5, 12 and 21, in the plan's own words, from the team. They
// offer three months of Pitch Pro and nothing else: no affiliate commission,
// no extension, no link until they say yes (lib/outreach-answers.js).
// Emails 2 and 3 carry three brands each, written on the day
// (lib/strategic-partners.js); each email has its own subject.
export const PARTNER_SEQUENCE = "creator_partner";
const PARTNER_SIGN_OFF = "Best,\n{{signature}}";
const PARTNER_STEPS = [
  {
    afterDays: 0,
    subject: "A gift from Linkable",
    body: [
      "{{greeting}}",
      "We came across your content on {{topic}} and really liked how you're helping creators secure more brand partnerships.",
      "We've built Linkable to help creators discover relevant brands worldwide, reach their decision-makers directly and send personalised pitches.",
      "We'd love to gift you three months of Pitch Pro, with absolutely no strings attached or expectation of content in return.",
      "Would you be interested in trying it out?",
      PARTNER_SIGN_OFF,
    ],
  },
  {
    afterDays: 4,
    subject: "{{subject2}}",
    body: [
      "{{greeting}}",
      "{{intro2}}",
      "{{brands2}}",
      "With Linkable, creators can discover relevant opportunities, reach brand decision-makers directly and generate personalised pitches based on their content and the brand's products.",
      "We'd love to give you complimentary access so you can explore these opportunities yourself.",
      "Would you be interested?",
      PARTNER_SIGN_OFF,
    ],
  },
  {
    afterDays: 7,
    subject: "{{subject3}}",
    body: [
      "{{greeting}}",
      "{{intro3}}",
      "{{brands3}}",
      "One way to stand out when pitching is to lead with a specific content idea and explain how it could benefit the brand, rather than simply introducing yourself.",
      "Linkable helps creators develop these ideas, find the right decision-makers and automate personalised pitches and follow-ups.",
      "Our invitation to try Pitch Pro for three months remains open if you'd like to explore it.",
      PARTNER_SIGN_OFF,
    ],
  },
  {
    afterDays: 9,
    subject: "Your invitation to Pitch Pro",
    body: [
      "{{greeting}}",
      "Just wanted to follow up one final time on our invitation.",
      "Given the work you're doing within the creator community, we'd love for you to experience Linkable.",
      "You'd have full access to Pitch Pro for three months, including personalised brand discovery, decision-maker contacts, AI-powered pitching and automated follow-ups.",
      "There's absolutely no commitment or expectation of anything in return.",
      "Would you like us to set you up?",
      PARTNER_SIGN_OFF,
    ],
  },
];
// Automated creator outreach ("Automated Creator Outreach: Campaign Brief",
// Federico, 15 Dec 2026; pillar 2 of the creator acquisition plan): UGC
// creators and micro-influencers in the UK and the US, three emails over
// eight days (days 1, 4 and 8) in the brief's own words, from the team. No
// gift, no price, no pitch limit. Email 2 names three brands in their
// category and country (lib/creator-acquisition.js). The brief gives no
// subjects: the three below are ours.
export const ACQUISITION_SEQUENCE = "creator_acquisition";
const ACQUISITION_STEPS = [
  {
    afterDays: 0,
    subject: "Paid partnerships with {{categoryBrands}} brands",
    body: [
      "{{greeting}}",
      "We came across your content and thought Linkable could be particularly relevant to you.",
      "We've built a platform that helps creators discover relevant {{categoryBrands}} brands, reach their decision-makers directly and send personalised pitches to secure more paid partnerships.",
      "It's free to get started!",
      "Would you be interested in giving it a try?\n{{link}}",
      PARTNER_SIGN_OFF,
    ],
  },
  {
    afterDays: 3,
    subject: "3 {{categoryBrands}} brands you could pitch",
    body: [
      "{{greeting}}",
      "Given your focus on {{categoryFocus}}, we thought these brands could be particularly relevant to you:",
      "{{brands2}}",
      "With Linkable, you can reach their decision-makers and send personalised pitches directly, without spending hours researching contact details.",
      "You can start pitching brands for free.\n{{link}}",
      PARTNER_SIGN_OFF,
    ],
  },
  {
    afterDays: 4,
    subject: "Less time pitching, more time creating",
    body: [
      "{{greeting}}",
      "Finding relevant brands, researching contacts, writing pitches and following up can take hours every week.",
      "Linkable brings all of this into one platform, helping you spend more time creating content and less time searching for your next paid collaboration.",
      "You can give it a try here:\n{{link}}",
      PARTNER_SIGN_OFF,
    ],
  },
];
const LAST_BRAND_STEP = {
  afterDays: 7,
  body: ["{{greeting}}", "Last one from me, I won't keep going.", "{{closingOffer}}", "Otherwise no hard feelings, good luck with it.", SIGN_OFF],
};

// afterDays counts from the step before it, in days, as it did in Lemlist. A
// step with no subject is a follow-up in the same conversation.
export const SEQUENCES = {
  brand_a: {
    audience: "brand",
    steps: [
      {
        afterDays: 0,
        subject: "{{subjectLine}}",
        body: [
          "{{greeting}}",
          "{{proofBlock}}",
          "{{listOffer}}",
          "Tracking it is the part we build, if you ever get round to it. Each creator gets their own link and the commission sorts itself out. Shopify app, about ten minutes.",
          SIGN_OFF,
        ],
      },
      {
        afterDays: 3,
        body: [
          "{{greeting}}",
          "{{followUpHook}}",
          "Most people I ask say no, for what it's worth. It's not an unusual gap.",
          "Offer of the list still stands either way.",
          SIGN_OFF,
        ],
      },
      { afterDays: 4, body: ["{{greeting}}", NINETEEN, "{{socialProof}}", DEMO, SIGN_OFF] },
      LAST_BRAND_STEP,
    ],
  },
  // Since 1 Dec 2026 every English brand gets one of these two, and brands
  // part-way through brand_a/brand_b switch to them at their next step: the
  // old email (a question about affiliate tracking) had 0 replies from 48.
  // Each step stands on its own for that reason. Same days apart as before.
  // The names email (outreach-names.js): creators seen posting about the brand.
  [NAMES_SEQUENCE]: {
    audience: "brand",
    steps: [
      { afterDays: 0, subject: "{{namesSubject}}", body: ["{{greeting}}", "{{namesLine}}", "{{namesWhy}}", "{{namesOffer}}", SIGN_OFF] },
      { afterDays: 3, body: ["{{greeting}}", "{{namesNudge}}", SIGN_OFF] },
      { afterDays: 4, body: ["{{greeting}}", NINETEEN, DEMO, SIGN_OFF] },
      { afterDays: 7, body: ["{{greeting}}", "Last one from me, I won't keep going.", "{{namesLast}}", "Otherwise no hard feelings, good luck with it.", SIGN_OFF] },
    ],
  },
  // Brands nobody was seen posting about get creators already on Linkable
  // who fit them (outreach-matches.js), profiles in the email.
  [MATCHES_SEQUENCE]: {
    audience: "brand",
    steps: [
      { afterDays: 0, subject: "{{matchesSubject}}", body: ["{{greeting}}", "{{matchesOpening}}\n{{matchesProfiles}}", "{{matchesHow}}", "{{matchesOffer}}", SIGN_OFF] },
      { afterDays: 3, body: ["{{greeting}}", "{{matchesNudge}}", SIGN_OFF] },
      { afterDays: 4, body: ["{{greeting}}", NINETEEN, DEMO, SIGN_OFF] },
      { afterDays: 7, body: ["{{greeting}}", "Last one from me, I won't keep going.", "{{matchesLast}}", "Otherwise no hard feelings, good luck with it.", SIGN_OFF] },
    ],
  },
  brand_b: {
    audience: "brand",
    steps: [
      { afterDays: 0, subject: "{{subjectLine}}", body: ["{{greeting}}", "{{proofBlock}}", "{{listOffer}}", SIGN_OFF] },
      {
        afterDays: 3,
        body: ["{{greeting}}", "{{followUpHook}}", "Most people I ask haven't got a number for it, for what it's worth.", SIGN_OFF],
      },
      { afterDays: 4, body: ["{{greeting}}", NINETEEN, "{{socialProof}}", DEMO, SIGN_OFF] },
      LAST_BRAND_STEP,
    ],
  },
  creator: {
    audience: "creator",
    steps: [
      {
        afterDays: 0,
        subject: "your {{exampleBrand}} post",
        body: ["{{greeting}}", "Saw your post about {{exampleBrand}}.\n{{examplePost}}", WHAT_IT_IS, FREE, "Want me to send you the link?", CREATOR_SIGN_OFF],
      },
      ...CREATOR_FOLLOW_UPS,
    ],
  },
  creator_cold: {
    audience: "creator",
    steps: [
      {
        afterDays: 0,
        subject: "pitching {{niche}} brands",
        body: [
          "{{greeting}}",
          "I was looking for {{niche}} creators and you came up.",
          WHAT_IT_IS,
          FREE,
          "Want me to send you the link?",
          CREATOR_SIGN_OFF,
        ],
      },
      ...CREATOR_FOLLOW_UPS,
    ],
  },
  [PARTNER_SEQUENCE]: { audience: "creator", steps: PARTNER_STEPS },
  [ACQUISITION_SEQUENCE]: { audience: "creator", steps: ACQUISITION_STEPS },
  // The Brand Acquisition Sequence (lib/brand-acquisition-copy.js): six
  // emails over 30 days to brands creators pitched through Linkable.
  //   labelledLinks   - its links are words ("[here](https://...)"); no other
  //                     wording is read for them, so none renders differently.
  //   separateThreads - each email is a conversation of its own, not a reply
  //                     under the first.
  //   founderLed      - a reply is never answered by the reply agent: it
  //                     goes to the founder with a suggested answer.
  [BRAND_ACQUISITION_SEQUENCE]: {
    audience: "brand", steps: BRAND_ACQUISITION_STEPS, labelledLinks: true, separateThreads: true, founderLed: true,
  },
};

// Italian and Spanish, for brands and creators in Italy and Spain. The worker
// writes the evidence blocks, the subject and the greeting in the same
// language (outreach/local_copy.py there) and says which with `language`.
// Same steps and the same days apart as the English above.
const SITE = "{{signature}}\nlinkable.link";
const DEMO_URL = "https://calendly.com/federico-linkable/linkable-demo";

function localSequences(t) {
  const last = { afterDays: 7, body: ["{{greeting}}", t.lastOne, "{{closingOffer}}", t.noHardFeelings, SITE] };
  const proof = { afterDays: 4, body: ["{{greeting}}", t.nineteen, "{{socialProof}}", `${t.demo}\n${DEMO_URL}`, SITE] };
  const creatorFollowUps = [
    { afterDays: 4, body: ["{{greeting}}", t.creatorQuick, t.creatorChoose, CREATOR_SIGN_OFF] },
    { afterDays: 6, body: ["{{greeting}}", t.creatorLast, t.creatorLuck, CREATOR_SIGN_OFF] },
  ];
  return {
    brand_a: {
      audience: "brand",
      steps: [
        { afterDays: 0, subject: "{{subjectLine}}", body: ["{{greeting}}", "{{proofBlock}}", "{{listOffer}}", t.tracking, SITE] },
        { afterDays: 3, body: ["{{greeting}}", "{{followUpHook}}", t.mostSayNo, t.listStands, SITE] },
        proof,
        last,
      ],
    },
    brand_b: {
      audience: "brand",
      steps: [
        { afterDays: 0, subject: "{{subjectLine}}", body: ["{{greeting}}", "{{proofBlock}}", "{{listOffer}}", SITE] },
        { afterDays: 3, body: ["{{greeting}}", "{{followUpHook}}", t.noNumber, SITE] },
        proof,
        last,
      ],
    },
    creator: {
      audience: "creator",
      steps: [
        { afterDays: 0, subject: t.creatorSubject, body: ["{{greeting}}", `${t.sawPost}\n{{examplePost}}`, t.whatItIs, t.free, t.sendLink, CREATOR_SIGN_OFF] },
        ...creatorFollowUps,
      ],
    },
    creator_cold: {
      audience: "creator",
      steps: [
        { afterDays: 0, subject: t.coldSubject, body: ["{{greeting}}", t.coldOpen, t.whatItIs, t.free, t.sendLink, CREATOR_SIGN_OFF] },
        ...creatorFollowUps,
      ],
    },
  };
}

export const LOCAL_SEQUENCES = {
  it: localSequences({
    tracking: "Il tracciamento è la parte che facciamo noi, se mai vi servisse. Ogni creator ha il suo link e le commissioni si calcolano da sole. È un'app Shopify e si installa in una decina di minuti.",
    mostSayNo: "Per quel che vale, quasi tutti quelli a cui lo chiedo mi rispondono di no. È una cosa normalissima.",
    listStands: "In ogni caso, la lista ve la mando volentieri.",
    noNumber: "Per quel che vale, quasi nessuno di quelli a cui lo chiedo ha un numero preciso.",
    nineteen: "Uno dei negozi con cui lavoriamo ha ricevuto 19 candidature di creator nel primo mese. Tutte a commissione, niente pagato in anticipo.",
    demo: "È più facile da mostrare che da spiegare, se avete 15 minuti:",
    lastOne: "Questa è l'ultima, non insisto oltre.",
    noHardFeelings: "Altrimenti nessun problema, in bocca al lupo.",
    creatorSubject: "il tuo post su {{exampleBrand}}",
    sawPost: "Ho visto il tuo post su {{exampleBrand}}.",
    coldSubject: "creator {{niche}} e collaborazioni con i brand",
    coldOpen: "Cercavo creator {{niche}} e ho trovato il tuo profilo.",
    whatItIs: "Lavoro per Linkable. Ti permette di proporti a qualsiasi brand con cui vorresti collaborare. Scegli il brand, noi ti aiutiamo a scrivere la proposta, la mandiamo alla persona giusta e seguiamo noi le risposte.",
    free: "Dieci proposte al mese sono gratis.",
    sendLink: "Ti mando il link?",
    creatorQuick: "Una cosa al volo. La parte lenta, quando ti proponi a un brand, è capire a chi scrivere e poi rincorrere una risposta. Linkable fa entrambe le cose per te.",
    creatorChoose: "Scegli tu il brand e cosa vuoi in cambio: un prodotto in regalo, un compenso, una commissione, oppure lasciare tutto da concordare.",
    creatorLast: "Questa è l'ultima. Se c'è un brand con cui vorresti lavorare, su Linkable puoi proporti in pochi minuti, e fino a dieci proposte al mese è gratis.",
    creatorLuck: "In ogni caso, in bocca al lupo.",
  }),
  es: localSequences({
    tracking: "El seguimiento es la parte que hacemos nosotros, por si algún día os hace falta. Cada creador tiene su propio enlace y las comisiones se calculan solas. Es una app de Shopify y se instala en unos diez minutos.",
    mostSayNo: "Por si sirve de algo, casi todos a los que pregunto me dicen que no. No es nada raro.",
    listStands: "La lista sigue siendo vuestra de todos modos.",
    noNumber: "Por si sirve de algo, casi nadie a quien pregunto tiene esa cifra.",
    nineteen: "Una de las tiendas con las que trabajamos recibió 19 solicitudes de creadores en su primer mes. Todas a comisión, nada por adelantado.",
    demo: "Es más fácil enseñarlo que explicarlo, si tenéis 15 minutos:",
    lastOne: "Este es el último, no insisto más.",
    noHardFeelings: "Si no, sin problema, mucha suerte.",
    creatorSubject: "tu publicación sobre {{exampleBrand}}",
    sawPost: "He visto tu publicación sobre {{exampleBrand}}.",
    coldSubject: "creadores de {{niche}} y colaboraciones con marcas",
    coldOpen: "Estaba buscando creadores de {{niche}} y encontré tu perfil.",
    whatItIs: "Trabajo en Linkable. Te permite proponer una colaboración a cualquier marca con la que te gustaría trabajar. Tú eliges la marca, nosotros te ayudamos a escribir la propuesta, se la enviamos a la persona adecuada y hacemos el seguimiento por ti.",
    free: "Tienes diez propuestas gratis al mes.",
    sendLink: "¿Te envío el enlace?",
    creatorQuick: "Te cuento algo rápido. Lo que lleva tiempo al proponer una colaboración a una marca es saber a quién escribir y luego conseguir que te contesten. Linkable hace las dos cosas por ti.",
    creatorChoose: "Tú eliges la marca y qué quieres a cambio: un producto de regalo, un pago, una comisión o lo que acordéis.",
    creatorLast: "Este es el último. Si hay una marca con la que te gustaría trabajar, en Linkable puedes proponerle una colaboración en unos minutos, y es gratis hasta diez propuestas al mes.",
    creatorLuck: "En cualquier caso, mucha suerte.",
  }),
};

/** The wording for one person: their language's when it has one, else English. */
export function sequenceFor(row) {
  const lang = String(row.variables?.language || "en").toLowerCase();
  return LOCAL_SEQUENCES[lang]?.[row.sequence] || SEQUENCES[row.sequence];
}

// ------------------------------------------------------------------ wording --

/** Fill {{names}} from `variables`. Returns the names that had no value: a
 *  blank in a sentence somebody reads is not an email worth sending. */
export function fill(template, variables) {
  const missing = [];
  const text = template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, name) => {
    const value = variables?.[name];
    const shown = value === null || value === undefined ? "" : String(value).trim();
    if (!shown) missing.push(name);
    return shown;
  });
  return { text, missing };
}

/** The subject and text of one step for one person, or why it cannot be written. */
export function compose(row, stepIndex) {
  const sequence = sequenceFor(row);
  if (!sequence) return { problem: `no wording called "${row.sequence}"` };
  let step = sequence.steps[stepIndex];
  if (!step) return { problem: `"${row.sequence}" has no step ${stepIndex + 1}` };
  // A brand that switched wording part-way (switchedFrom) has not seen the
  // creators yet: its first email in the new wording is the one that shows
  // them, whatever step it lands on.
  const v0 = row.variables || {};
  if (v0.previousSequence && v0.previousSequence !== row.sequence && stepIndex === Number(v0.switchedAtStep) && stepIndex > 1) {
    step = sequence.steps[1];
  }

  // Greeting checked and known broken sentences mended (outreach-quality.js),
  // and the names email's own lines (outreach-names.js).
  const mended = mendVariables(row);
  const variables = row.sequence === NAMES_SEQUENCE
    ? namesVariables({ ...row, variables: mended })
    : row.sequence === MATCHES_SEQUENCE
      ? matchesCopy({ ...row, variables: mended }, websiteLink("brand", "brand_matches"))
      : row.sequence === BRAND_ACQUISITION_SEQUENCE
        ? acquisitionCopy({ ...row, variables: mended })
        // Worked out here, not read from the row: people enrolled before 23 Dec
        // 2026 have the old sign-up link kept on theirs.
        : row.sequence === ACQUISITION_SEQUENCE
          ? { ...mended, link: creatorAcquisitionLink(mended) }
          : mended;
  const body = fill(step.body.join("\n\n"), variables);
  let subject;
  let missing = body.missing;
  if (step.subject) {
    const filled = fill(step.subject, variables);
    subject = filled.text.replace(/\s+/g, " ").trim();
    missing = missing.concat(filled.missing);
  } else {
    // A follow-up sits under the first email.
    const first = (row.subject || "").trim();
    if (!first) return { problem: "the first email's subject was not kept" };
    subject = /^re:/i.test(first) ? first : `Re: ${first}`;
  }
  if (missing.length) return { problem: `nothing to put in ${[...new Set(missing)].join(", ")}` };

  // Who is writing and how to stop it, under the sign-off. Supplied by the
  // worker, which knows the company details; optional.
  const footer = String(variables.footer || "").trim();
  const text = footer ? `${body.text}\n\n${footer}` : body.text;
  // Links written as words: `text` is what a person reads where links do not
  // show (the word, then the address), `marked` is what the HTML is made from.
  if (sequence.labelledLinks) return { subject, text: plainLinks(text), marked: text };
  return { subject, text };
}

// Emails go out on working days. A step that would land on a weekend waits
// for Monday.
export function onWorkingDay(date) {
  const d = new Date(date);
  const day = d.getUTCDay();
  if (day === 6) d.setUTCDate(d.getUTCDate() + 2);
  if (day === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

/** When the step after `sentIndex` is due, or null when that was the last. */
export function nextDue(sequenceKey, sentIndex, sentAt) {
  const next = SEQUENCES[sequenceKey]?.steps[sentIndex + 1];
  if (!next) return null;
  const due = new Date(sentAt);
  due.setUTCDate(due.getUTCDate() + next.afterDays);
  return onWorkingDay(due);
}

// ------------------------------------------------------------------ sending --

export function publicBase() {
  return (process.env.OPS_PUBLIC_URL || "https://linkable-ops.vercel.app").replace(/\/+$/, "");
}

function replyTo() {
  return process.env.LINKABLE_REPLY_ADDRESS || "replies@reply.linkable.link";
}

const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const URL_ONLY = /^https?:\/\/\S+$/;
const URL_IN_TEXT = /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]]/g;

/** How a link reads when it has to be shown: instagram.com/p/abc, no more. */
function linkLabel(url) {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, "") + u.pathname).replace(/\/+$/, "");
  } catch {
    return url;
  }
}

function lineHtml(line) {
  let out = "";
  let last = 0;
  for (const m of line.matchAll(URL_IN_TEXT)) {
    out += escapeHtml(line.slice(last, m.index));
    out += `<a href="${escapeHtml(m[0])}">${escapeHtml(linkLabel(m[0]))}</a>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(line.slice(last));
}

/** A line whose links are words: "[here](https://...)" becomes the word
 *  "here" as the link. The rest of the line is read as any other. */
function labelledLineHtml(line) {
  return linkPieces(line).map((piece) => (piece.url
    ? `<a href="${escapeHtml(piece.url)}">${escapeHtml(piece.label)}</a>`
    : lineHtml(piece.text))).join("");
}

/**
 * The plain text as the simplest HTML there is: paragraphs, line breaks and
 * links, nothing styled. A line that is only a link, under a sentence, makes
 * that sentence the link ("Saw your post about @brand." opens the post). Any
 * other link shows as its short address. Pure.
 */
export function asHtml(text, { labelled = false } = {}) {
  const line = labelled ? labelledLineHtml : lineHtml;
  const paragraphs = String(text || "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  return paragraphs.map((paragraph) => {
    const lines = paragraph.split("\n").map((l) => l.trim());
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const next = lines[i + 1];
      if (next && URL_ONLY.test(next) && lines[i].search(URL_IN_TEXT) === -1) {
        const [, words, end] = lines[i].match(/^(.*?)([.!?:]*)$/);
        out.push(`<a href="${escapeHtml(next)}">${escapeHtml(words)}</a>${escapeHtml(end)}`);
        i += 1;
      } else {
        out.push(line(lines[i]));
      }
    }
    return `<p style="margin:0 0 1em">${out.join("<br>")}</p>`;
  }).join("\n");
}

/** What is handed to the mail provider for one step. Pure, so it can be read in a test. */
export function buildMessage(row, stepIndex, composed) {
  const from = MAILBOXES[row.audience];
  const name = String(row.variables?.senderName || "").trim();
  const messageId = `<${crypto.randomUUID()}@linkable.link>`;
  const earlier = (row.thread || []).map((t) => t.message_id).filter(Boolean);
  const unsubscribe = `${publicBase()}/api/out/unsubscribe?t=${row.unsub_token}`;
  const headers = {
    "Message-ID": messageId,
    "List-Unsubscribe": `<${unsubscribe}>, <mailto:unsubscribe@linkable.link?subject=Unsubscribe>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
  // A wording whose emails each start their own conversation is not threaded.
  if (stepIndex > 0 && earlier.length && !SEQUENCES[row.sequence]?.separateThreads) {
    headers["In-Reply-To"] = earlier[earlier.length - 1];
    headers.References = earlier.join(" ");
  }
  return {
    messageId,
    payload: {
      from: name ? `${name} <${from}>` : from,
      // Always the person themselves. OUTBOUND_TEST_RECIPIENT, which turns the
      // older senders into test email, is deliberately not read here: on
      // 23 Nov 2026 it sent the first day's emails to the tester instead of
      // to anyone. This sender is switched on, off and paused from the team
      // settings, and by nothing else.
      to: [row.to_email],
      reply_to: replyTo(),
      subject: composed.subject,
      text: composed.text,
      // The same words, with links as words: a bare address is rewritten by
      // some mail programs into several lines of tracking link.
      html: composed.marked ? asHtml(composed.marked, { labelled: true }) : asHtml(composed.text),
      headers,
    },
  };
}

/** One email to the mail service. Also what the brand newsletter sends with. */
export async function deliver(payload) {
  if (!process.env.RESEND_API_KEY) return { ok: false, error: "the mail service key is not set" };
  try {
    const res = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.message || `the mail service answered ${res.status}` };
    return { ok: true, id: data.id };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

const startOfDay = (now) => {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

// ------------------------------------------------- not getting blocked --
//
// Three habits keep a mailbox out of the spam folder, and all three are here
// rather than left to whoever switches the sending on.
//
// 1. Start slowly. New people a day, per mailbox, by week since its first
//    email: mail providers judge a sender on its history, and an address with
//    none that writes to a hundred strangers looks like what it would be.
export const RAMP = [5, 10, 15, 20];

/** How many new people one mailbox may start today. `aheadWeeks` moves the
 *  ramp forward by whole weeks (team setting direct_send_ramp_ahead_weeks):
 *  1 on 26 Nov 2026 took week one from 5 to 10, and every later week moves up
 *  with it. */
export function newPeopleAllowed(firstEverSentAt, now = new Date(), aheadWeeks = 0) {
  const ahead = Math.max(0, Math.floor(Number(aheadWeeks) || 0));
  const weeks = firstEverSentAt
    ? Math.floor((startOfDay(now) - startOfDay(firstEverSentAt)) / (7 * 86400000))
    : 0;
  return RAMP[Math.max(0, Math.min(weeks + ahead, RAMP.length - 1))];
}

/** The team setting that moves the ramp forward; 0 when unset or unreadable.
 *  A number moves both mailboxes; { brand, creator } moves each on its own
 *  (1 Dec 2026: creators answer, brands bounce, so creators went faster). */
export function aheadFor(value, audience) {
  if (value && typeof value === "object") return Number(value[audience]) || 0;
  return Number(value) || 0;
}

async function rampAheadWeeks() {
  const { data, error } = await supabase.from("prospector_settings").select("value")
    .eq("key", "direct_send_ramp_ahead_weeks").maybeSingle();
  if (error || !data) return 0;
  return data.value;
}

// 2. Never in a burst. The job runs at these hours (UTC, vercel.json); each
//    run takes its share of what is left for the day and times every email
//    to leave on its own somewhere in the next WINDOW_MINUTES.
export const RUN_HOURS = [9, 11, 13, 15];
export const WINDOW_MINUTES = 105;

// Strategic partners (the plan's 500 in eight weeks, 150 new in its fifth
// week) go from the creator mailbox in rounds of their own, between the
// others, with their own numbers: the creator ramp above tops out at 20 new
// people a day for everyone, and the plan alone needs 30. How many partners
// start in a day is decided where they are enrolled (strategic-partners.js,
// 10 a day in week one up to 30); these are only the most this lane lets
// through. The trouble check below counts their emails with the mailbox's.
export const PARTNER_LANE = { hours: [10, 12, 14, 16], ceiling: 140, starts: 40, key: "direct_send_last_partner_round" };
// Automated creator outreach (pillar 2) has rounds of its own too, at twenty
// to the hour: three emails a person, 25 new people a day at most by its own
// setting (creator-acquisition.js), so about 75 emails a day at full pace.
export const ACQUISITION_LANE = { hours: [9, 11, 13, 15], ceiling: 100, starts: 30, key: "direct_send_last_acquisition_round" };
// The Brand Acquisition Sequence has rounds of its own in the brand mailbox,
// at ten to the hour: six emails a brand, so it can neither use up the other
// brand emails' day nor be held back by them. `starts` is only the most this
// lane lets through; how many brands start in a day is the team's setting
// (brand_acquisition_new_per_day, passed to sendDue as `starts`).
export const BRAND_ACQUISITION_LANE = { hours: [9, 11, 13, 15], ceiling: 60, starts: 40, key: "direct_send_last_brand_acquisition_round" };
// A lane is one wording that goes in its own rounds of its mailbox.
export const LANES = {
  partner: { sequence: PARTNER_SEQUENCE, ...PARTNER_LANE },
  acquisition: { sequence: ACQUISITION_SEQUENCE, ...ACQUISITION_LANE },
  brand_acquisition: { sequence: BRAND_ACQUISITION_SEQUENCE, ...BRAND_ACQUISITION_LANE },
};
const LANE_SEQUENCES = Object.values(LANES).map((l) => l.sequence);
// The lanes whose people are asked to open a creator account: an opt-out of
// theirs is written to the app's own list too (tellAppOptOut).
const APP_TOLD_SEQUENCES = [PARTNER_SEQUENCE, ACQUISITION_SEQUENCE];

export function runsLeft(now = new Date(), hours = RUN_HOURS) {
  const hour = new Date(now).getUTCHours();
  return Math.max(1, hours.filter((h) => h >= hour).length);
}

/**
 * Which of the day's rounds a moment belongs to: "2026-11-23T09" from 09:10
 * until the next round starts. Two timers start each round (the database's,
 * on the minute, and Vercel's, which may be an hour late); the second to
 * arrive finds the round taken and sends nothing. Null before the first
 * round of the day.
 */
export function roundOf(now = new Date(), hours = RUN_HOURS) {
  const d = new Date(now);
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  const started = hours.filter((h) => minutes >= h * 60 + 10);
  if (!started.length) return null;
  return `${d.toISOString().slice(0, 10)}T${String(started[started.length - 1]).padStart(2, "0")}`;
}

/** Take this round, or learn that it has been taken. True when it is ours. */
export async function claimRound(now = new Date(), { hours = RUN_HOURS, key = "direct_send_last_round" } = {}) {
  const round = roundOf(now, hours);
  if (!round) return false;
  const { data } = await supabase.from("prospector_settings").select("value").eq("key", key).maybeSingle();
  if (data?.value?.round === round) return false;
  const at = new Date(now).toISOString();
  const { error } = await supabase.from("prospector_settings")
    .upsert([{ key, value: { round, at }, updated_at: at }], { onConflict: "key" });
  if (error) throw new Error(error.message);
  return true;
}

export const share = (left, runs) => (left <= 0 ? 0 : Math.ceil(left / Math.max(1, runs)));

/** `n` moments spread over the window after `start`: evenly, each nudged by
 *  chance so no two days look alike. The first is at least two minutes out. */
export function spread(n, start = new Date(), random = Math.random) {
  const slot = (WINDOW_MINUTES * 60000) / Math.max(1, n);
  const from = new Date(start).getTime() + 2 * 60000;
  return Array.from({ length: n }, (_, i) => new Date(from + i * slot + random() * slot * 0.8));
}

// 3. Stop at the first sign of trouble. Over the last seven days, per mailbox:
//    more than 4 in 100 bounced, or two people pressed "spam". Either is how
//    a mail service decides to close an account, and this one also carries
//    the app's own log-in codes, so the sending pauses itself well before.
export const HEALTH = { days: 7, minPeople: 25, maxBounceRate: 0.04, maxComplaints: 2 };

/** Why sending must pause, in a sentence; null when it need not. */
export function trouble({ mailbox, people = 0, bounced = 0, complaints = 0 }) {
  if (complaints >= HEALTH.maxComplaints) {
    return `${complaints} people marked emails from ${mailbox} as spam in the last ${HEALTH.days} days.`;
  }
  if (people >= HEALTH.minPeople && bounced / people > HEALTH.maxBounceRate) {
    return `${bounced} of the last ${people} emails from ${mailbox} bounced, more than 4 in 100.`;
  }
  return null;
}

async function suppressed(email) {
  const { data } = await supabase.from("ai_suppressions").select("reason").ilike("email", email).limit(1);
  return data?.[0]?.reason || null;
}

const STOP_FOR = { opt_out: "unsubscribed", bounce: "bounced", complaint: "unsubscribed" };

async function update(id, fields) {
  const { error } = await supabase.from(TABLE).update({ ...fields, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Where each mailbox stands: today's numbers, the week's, and its first email ever. */
export async function standing(now = new Date()) {
  const since = new Date(startOfDay(now).getTime() - HEALTH.days * 86400000).toISOString();
  const today = startOfDay(now).toISOString();
  const { data, error } = await supabase
    .from(TABLE)
    .select("audience,sequence,status,stop_reason,first_sent_at,last_sent_at,updated_at")
    .or(`last_sent_at.gte.${since},updated_at.gte.${since}`)
    .limit(20000);
  if (error) throw new Error(error.message);
  const out = {};
  for (const audience of Object.keys(MAILBOXES)) {
    const { data: first } = await supabase.from(TABLE).select("first_sent_at").eq("audience", audience)
      .not("first_sent_at", "is", null).order("first_sent_at", { ascending: true }).limit(1);
    out[audience] = {
      mailbox: MAILBOXES[audience], first_ever: first?.[0]?.first_sent_at || null,
      sent_today: 0, started_today: 0, people: 0, bounced: 0, complaints: 0,
    };
  }
  // The partners' lane: its own count of today, in the creator mailbox.
  const partner = { mailbox: MAILBOXES.creator, sent_today: 0, started_today: 0, allowed_new: PARTNER_LANE.starts };
  const acquisition = { mailbox: MAILBOXES.creator, sent_today: 0, started_today: 0, allowed_new: ACQUISITION_LANE.starts };
  const brandAcquisition = { mailbox: MAILBOXES.brand, sent_today: 0, started_today: 0, allowed_new: BRAND_ACQUISITION_LANE.starts };
  for (const row of data || []) {
    const a = out[row.audience];
    if (!a) continue;
    const today_s = row.sequence === PARTNER_SEQUENCE ? partner
      : row.sequence === ACQUISITION_SEQUENCE ? acquisition
        : row.sequence === BRAND_ACQUISITION_SEQUENCE ? brandAcquisition : a;
    if (row.last_sent_at >= today) today_s.sent_today += 1;
    if (row.first_sent_at >= today) today_s.started_today += 1;
    if (row.last_sent_at >= since) a.people += 1;
    if (row.status === "bounced" && row.updated_at >= since) a.bounced += 1;
    if (row.stop_reason === "complaint" && row.updated_at >= since) a.complaints += 1;
  }
  const ahead = await rampAheadWeeks();
  for (const [audience, a] of Object.entries(out)) {
    a.allowed_new = newPeopleAllowed(a.first_ever, now, aheadFor(ahead, audience));
    a.trouble = trouble(a);
  }
  // Not enumerable: everything that walks the mailboxes sees the two it knew.
  Object.defineProperty(out, "partner", { value: partner, enumerable: false });
  Object.defineProperty(out, "acquisition", { value: acquisition, enumerable: false });
  Object.defineProperty(out, "brand_acquisition", { value: brandAcquisition, enumerable: false });
  return out;
}

async function pauseItself(reason) {
  const at = new Date().toISOString();
  await supabase.from("prospector_settings").upsert(
    [{ key: "direct_send_paused", value: true, updated_at: at },
     { key: "direct_send_health", value: { paused_at: at, reason }, updated_at: at }],
    { onConflict: "key" },
  );
}

/**
 * Who goes in this run, from everyone who is due. Per mailbox: follow-ups
 * first, so a day that runs out of room has finished conversations rather
 * than opened new ones; then new people, up to this run's share of today's
 * allowance. Pure, so the arithmetic can be read in a test.
 */
export function choose(rows, state, now = new Date(), limit = 40) {
  const runs = runsLeft(now);
  const chosen = [];
  let held = 0;
  for (const audience of Object.keys(MAILBOXES)) {
    const s = state[audience] || {};
    const mine = rows.filter((r) => r.audience === audience);
    const room = share(MAILBOX_DAILY_CEILING - (s.sent_today || 0), runs);
    const fresh = share((s.allowed_new ?? RAMP[0]) - (s.started_today || 0), runs);
    const followUps = mine.filter((r) => r.step > 0).slice(0, room);
    const starts = mine.filter((r) => r.step === 0).slice(0, Math.max(0, Math.min(fresh, room - followUps.length)));
    chosen.push(...followUps, ...starts);
    held += mine.length - followUps.length - starts.length;
  }
  return { chosen: chosen.slice(0, limit), held: held + Math.max(0, chosen.length - limit) };
}

/** The partners' round: follow-ups first, then new people, a round's share
 *  of the lane's day. Pure. */
export function choosePartnerLane(rows, lane = {}, now = new Date(), limit = 40, conf = PARTNER_LANE) {
  const runs = runsLeft(now, conf.hours);
  const room = share(conf.ceiling - (lane.sent_today || 0), runs);
  const fresh = share((lane.allowed_new ?? conf.starts) - (lane.started_today || 0), runs);
  const followUps = rows.filter((r) => r.step > 0).slice(0, room);
  const starts = rows.filter((r) => r.step === 0).slice(0, Math.max(0, Math.min(fresh, room - followUps.length)));
  const chosen = [...followUps, ...starts];
  return { chosen: chosen.slice(0, limit), held: rows.length - Math.min(chosen.length, limit) };
}

/**
 * Send what is due, a run's share of it, each email timed to leave by itself
 * over the next hour and three quarters.
 *
 * `send` is injectable for tests; `paused` comes from the team setting
 * (direct_send_paused), which this also switches on when a mailbox is in
 * trouble.
 */
/** Brands about to get a first email with nobody to name: creators on
 *  Linkable that fit them, kept on the row so every later step and the reply
 *  agent see the same three. */
/** A brand's variables, noting which wording its earlier emails used when it
 *  moves to another part-way (the reply agent rebuilds the exchange from it). */
export function switchedFrom(row) {
  const v = { ...(row.variables || {}) };
  if ((row.step || 0) > 0 && ["brand_a", "brand_b"].includes(row.sequence) && !v.previousSequence) {
    v.previousSequence = row.sequence;
    v.switchedAtStep = row.step;
  }
  return v;
}

/** The wording step `i` of this row was (or will be) written in. */
export function sequenceAtStep(row, i) {
  const v = row.variables || {};
  return v.previousSequence && i < Number(v.switchedAtStep) ? v.previousSequence : row.sequence;
}

export async function assignMatches(rows, { now = new Date(), dryRun = false, pool = null } = {}) {
  // Old-email brands at any step, and matches rows kept before 1 Dec 2026
  // (their sentences were stored; now the facts are, see matchesCopy).
  const stale = (r) => r.sequence === MATCHES_SEQUENCE && !r.variables?.matchesWords;
  const wanted = rows.filter((r) => r.audience === "brand" && (["brand_a", "brand_b"].includes(r.sequence) || stale(r)));
  if (!wanted.length) return 0;
  let assigned = 0;
  try {
    const { data: leads } = await supabase.from("prospector_leads")
      .select("handle,country,vertical_effective,intent_signal,intent_post_url,intent_posted_at")
      .in("handle", wanted.map((r) => r.handle).filter(Boolean));
    const byHandle = new Map((leads || []).map((l) => [l.handle, l]));
    let creators = pool;
    for (const row of wanted) {
      const lead = byHandle.get(row.handle);
      if (!matchesEligible(stale(row) ? { ...row, sequence: "brand_a" } : row, lead)) continue;
      creators = creators || await loadCreatorPool();
      const picked = pickCreators(creators, { country: lead.country, vertical: lead.vertical_effective, seed: row.handle || row.to_email });
      if (picked.length < 2) continue;
      row.variables = matchesVariables({ ...row, variables: switchedFrom(row) }, lead, picked, now);
      row.sequence = MATCHES_SEQUENCE;
      assigned += 1;
      if (!dryRun) await update(row.id, { sequence: MATCHES_SEQUENCE, variables: row.variables });
    }
  } catch (err) {
    console.error("matching creators to brands failed:", err.message);
  }
  return assigned;
}

export async function sendDue({ limit = 40, now = new Date(), dryRun = false, paused = false, send = deliver, gapMs = 600, random = Math.random, anyDay = false, pool = null, hold = new Set(), wait = new Set(), lane = "main", starts = null } = {}) {
  const own = LANES[lane] || null;
  const out = { due: 0, sent: 0, stopped: 0, failed: 0, held: 0, dry_run: dryRun, log: [] };
  if (paused) return { ...out, paused: true };
  const day = new Date(now).getUTCDay();
  if (!anyDay && (day === 0 || day === 6)) return { ...out, weekend: true };

  const state = await standing(now);
  const reason = Object.values(state).map((s) => s.trouble).find(Boolean);
  if (reason) {
    if (!dryRun) await pauseItself(reason);
    return { ...out, paused: true, reason };
  }

  // Partners go in their own rounds (PARTNER_LANE); every other round leaves them.
  let dueRows = supabase
    .from(TABLE)
    .select("*")
    .eq("status", "active");
  dueRows = own ? dueRows.eq("sequence", own.sequence) : dueRows.not("sequence", "in", `(${LANE_SEQUENCES.join(",")})`);
  const { data: rows, error } = await dueRows
    .lte("next_at", new Date(now).toISOString())
    .order("step", { ascending: false })
    .order("next_at", { ascending: true })
    .limit(400);
  if (error) throw new Error(error.message);

  // People who must not get another email (outreach-quality.js): taken out
  // before the run's share is worked out, so they do not use up its places.
  out.skipped = 0;
  const sendable = [];
  out.held_for_founder = 0;
  for (const row of rows) {
    // A first email waiting for the founder's own address (founder-address.js).
    if ((row.step || 0) === 0 && hold.has(String(row.to_email).toLowerCase())) { out.held_for_founder += 1; continue; }
    // A partner's email whose three brands are not written yet
    // (strategic-partners.js): it goes in a later round, not without them.
    if (wait.has(row.id)) { out.held += 1; continue; }
    const why = refusal(row, now);
    if (!why) { sendable.push(row); continue; }
    out.skipped += 1;
    out.log.push(`${row.to_email}: not sent, ${why}`);
    if (!dryRun) await update(row.id, { status: "skipped", stop_reason: why });
  }
  out.due = sendable.length;

  // A brand with named creators and a recent post gets the names email
  // (outreach-names.js), at whatever step it is.
  for (const row of sendable) {
    if (!namesEligible(row, now)) continue;
    row.variables = switchedFrom(row);
    row.sequence = NAMES_SEQUENCE;
    if (!dryRun) await update(row.id, { sequence: NAMES_SEQUENCE, variables: row.variables });
  }
  // A brand with nobody to name gets creators on Linkable who fit it
  // (outreach-matches.js). A failure here leaves them on the old email.
  await assignMatches(sendable, { now, dryRun, pool });
  // An English brand still on the old email: nobody to name and no creators
  // to offer, so nothing worth sending (the old email is retired, 1 Dec 2026).
  // Italian and Spanish brands keep their own wording.
  for (let i = sendable.length - 1; i >= 0; i--) {
    const row = sendable[i];
    if (row.audience !== "brand" || !["brand_a", "brand_b"].includes(row.sequence)) continue;
    if (String(row.variables?.language || "en").toLowerCase() !== "en") continue;
    const why = (row.step || 0) === 0 ? "nothing to show and no creators to offer" : "old brand email retired, no creators to show";
    sendable.splice(i, 1);
    out.skipped += 1;
    out.due -= 1;
    out.log.push(`${row.to_email}: not sent, ${why}`);
    if (!dryRun) await update(row.id, { status: "skipped", stop_reason: why });
  }

  // `starts`: the most new people this lane may start today, when a team
  // setting says so; never more than the lane's own number.
  const laneState = own && starts != null ? { ...state[lane], allowed_new: Math.max(0, Math.min(Number(starts) || 0, own.starts)) } : state[lane];
  const picked = own ? choosePartnerLane(sendable, laneState, now, limit, own) : choose(sendable, state, now, limit);
  out.held += picked.held;

  // Times per mailbox, so each one's emails are evenly apart whatever the
  // other is doing.
  const when = new Map();
  for (const audience of Object.keys(MAILBOXES)) {
    const mine = picked.chosen.filter((r) => r.audience === audience);
    spread(mine.length, now, random).forEach((at, i) => when.set(mine[i].id, at));
  }

  for (const row of picked.chosen) {
    const why = await suppressed(row.to_email);
    if (why) {
      if (!dryRun) await update(row.id, { status: STOP_FOR[why] || "unsubscribed", stop_reason: why });
      out.stopped += 1;
      continue;
    }
    const composed = compose(row, row.step);
    if (composed.problem) {
      if (!dryRun) await update(row.id, { status: "failed", stop_reason: composed.problem });
      out.failed += 1;
      out.log.push(`${row.to_email}: ${composed.problem}`);
      continue;
    }
    const { messageId, payload } = buildMessage(row, row.step, composed);
    const at = when.get(row.id);
    if (dryRun) {
      out.log.push(`${row.to_email}: step ${row.step + 1} "${composed.subject}" from ${payload.from} at ${at.toISOString().slice(11, 16)}`);
      out.sent += 1;
      continue;
    }
    const result = await send({ ...payload, scheduled_at: at.toISOString() });
    if (!result.ok) {
      const attempts = (row.attempts || 0) + 1;
      await update(row.id, attempts >= MAX_ATTEMPTS
        ? { attempts, status: "failed", stop_reason: result.error }
        : { attempts });
      out.failed += 1;
      out.log.push(`${row.to_email}: ${result.error}`);
      continue;
    }
    const due = nextDue(row.sequence, row.step, at);
    await update(row.id, {
      step: row.step + 1,
      attempts: 0,
      subject: row.step === 0 ? composed.subject : row.subject,
      thread: [...(row.thread || []), { step: row.step + 1, at: at.toISOString(), resend_id: result.id, message_id: messageId }],
      last_sent_at: at.toISOString(),
      ...(row.step === 0 ? { first_sent_at: at.toISOString() } : {}),
      ...(due ? { next_at: due.toISOString() } : { status: "done" }),
    });
    // The record of this one email. A failure here must not undo a send.
    await supabase.from(EMAILS).insert({
      outbox_id: row.id, audience: row.audience, sequence: row.sequence, step: row.step + 1,
      to_email: row.to_email, from_email: MAILBOXES[row.audience], subject: composed.subject,
      resend_id: result.id, scheduled_for: at.toISOString(),
    }).then(({ error: e }) => e && console.error("recording an email failed:", e.message));
    out.sent += 1;
    if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
  }
  return out;
}

/** An email that is timed but has not left yet is called back: nobody who
 *  has just answered or unsubscribed should get the next one anyway. */
export async function callBack(row) {
  const pending = (row.thread || []).filter((t) => t.resend_id && t.at > new Date().toISOString());
  for (const t of pending) {
    await fetch(`${RESEND_API_URL}/${t.resend_id}/cancel`, {
      method: "POST", headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    }).catch((e) => console.error("calling back a timed email failed:", e.message));
    await supabase.from(EMAILS).update({ cancelled_at: new Date().toISOString() }).eq("resend_id", t.resend_id);
  }
  return pending.length;
}

// ------------------------------------------------------------ what comes back --

/**
 * What happens to a reply, decided from the row alone: whether the reply
 * agent answers it (`willAnswer`) or the founder gets it (`toFounder`). A
 * founder-led wording (the Brand Acquisition Sequence) is never answered by
 * the reply agent, whatever `reply_auto` says. Pure.
 */
export function replyPlan(row, { optOut = false, hasAnswer = false, hasFounder = false } = {}) {
  const stopped = ["unsubscribed", "bounced"].includes(row?.status);
  const founderLed = !!SEQUENCES[row?.sequence]?.founderLed;
  return {
    stopped, founderLed,
    willAnswer: !founderLed && hasAnswer && !optOut && !stopped,
    toFounder: founderLed && hasFounder && !optOut && !stopped,
  };
}

/**
 * Somebody wrote back. Their sequence stops, their words are kept, and the
 * message is passed on to the mailbox it was sent from so a person can answer
 * it there. Returns null when the sender is not one of ours.
 */
export async function onReply({ fromEmail, subject, text, messageId = null, optOut = false, send = deliver, answer = null, founder = null }) {
  if (!fromEmail) return null;
  const { data } = await supabase.from(TABLE).select("*").ilike("to_email", fromEmail).limit(1);
  const row = data?.[0];
  if (!row) return null;
  // The mail service delivers a webhook again when it is slow to be answered.
  // The same message twice is one message.
  if (messageId && (row.conversation || []).some((m) => m.from === "them" && m.message_id === messageId)) {
    return { id: row.id, status: row.status, duplicate: true };
  }
  await callBack(row);
  const now = new Date().toISOString();
  const { stopped, willAnswer, toFounder } = replyPlan(row, { optOut, hasAnswer: !!answer, hasFounder: !!founder });
  const conversation = [...(row.conversation || []), { from: "them", at: now, subject: subject || "", text: String(text || "").slice(0, 8000), message_id: messageId }];
  await update(row.id, {
    conversation,
    ...(stopped ? {} : {
      status: optOut ? "unsubscribed" : "replied",
      stop_reason: optOut ? "opt_out" : "replied",
      reply_at: row.reply_at || now,
      reply_text: String(text || "").slice(0, 8000),
      // The last email that had left when they first answered.
      replied_step: row.replied_step || (row.thread || []).filter((t) => t.at <= now).length || row.step || null,
    }),
    // Recorded before anything slow happens, so a run that is cut short
    // leaves the message waiting rather than lost.
    answer_pending_since: willAnswer ? now : null,
    needs_person: !willAnswer && !optOut,
  });
  if (optOut && !stopped) await tellAppOptOut(row, "opt_out_reply");
  if (willAnswer) {
    // Answered, left alone or passed to a person, by lib/outreach-answers.js,
    // which also tells the mailbox what it did.
    const done = await answer({ ...row, conversation, status: "replied" });
    return { id: row.id, status: "replied", answered: done.action, intent: done.intent, forwarded: !!done.noted };
  }
  // Founder-led: the reply, the exchange and a suggested answer go to the
  // founder (lib/brand-acquisition.js). Nothing is sent to the person. If
  // that fails, the reply goes to the mailbox below like any other.
  if (toFounder) {
    const done = await founder({ ...row, conversation, status: "replied" })
      .catch((err) => { console.error("passing a reply to the founder failed:", err.message); return null; });
    if (done?.noted) return { id: row.id, status: "replied", founder_led: true, intent: done.intent, forwarded: true };
  }
  const mailbox = MAILBOXES[row.audience];
  const forwarded = await send({
    from: `Linkable replies <${replyTo()}>`,
    to: [mailbox],
    reply_to: fromEmail,
    subject: `${optOut ? "Unsubscribed" : "Reply"}: ${subject || row.subject || "(no subject)"}`,
    text: `From ${fromEmail}\n\n${text || "(no text)"}\n\n--\nAnswer this email to write back to them. Their follow-ups have stopped.`,
  });
  return { id: row.id, status: optOut ? "unsubscribed" : "replied", forwarded: !!forwarded.ok };
}

/** Pass a message on to a mailbox so a person can read and answer it there. */
export async function passOn({ audience = "creator", fromEmail, subject, text, label = "Reply", send = deliver }) {
  return send({
    from: `Linkable replies <${replyTo()}>`,
    to: [MAILBOXES[audience]],
    reply_to: fromEmail,
    subject: `${label}: ${subject || "(no subject)"}`,
    text: `From ${fromEmail}\n\n${text || "(no text)"}\n\n--\nAnswer this email to write back to them.`,
  });
}

// Where an opt-out came from, in the main app's words (email_opt_outs.source).
// Only "unsubscribe_link", "reply" and "ops" mean every list for good: on each
// start the app narrows any other source to its outreach list alone
// (email_opt_out_migration.go). A spam report is the firmest no there is, so
// it is recorded as a reply; the note says what it was.
const APP_OPT_OUT_SOURCE = { opt_out_link: "unsubscribe_link", opt_out_reply: "reply", complaint: "reply" };

/**
 * A strategic partner who asks us to stop is invited to join the app, so the
 * app must know too: their address goes on its own opt-out list
 * (email_opt_outs, every list), and no email from the app reaches them if
 * they ever sign up. The same for a creator in the automated outreach
 * (pillar 2), who is asked to open an account too. Never fails the caller.
 */
export async function tellAppOptOut(row, why, { query } = {}) {
  if (!APP_TOLD_SEQUENCES.includes(row?.sequence) || !row.to_email || !APP_OPT_OUT_SOURCE[why]) return false;
  const what = row.sequence === PARTNER_SEQUENCE ? "creator partner invitation" : "creator outreach";
  try {
    const run = query || (await import("./cloudsql.js")).cloudSqlQuery;
    await run(
      `insert into email_opt_outs (email, source, note) values (lower($1), $2, $3)
       on conflict (email) do update set lists = null, source = excluded.source`,
      [String(row.to_email).trim(), APP_OPT_OUT_SOURCE[why],
        `${what} (linkable-ops${why === "complaint" ? ", marked as spam" : ""})`], "prod");
    return true;
  } catch (err) {
    console.error("telling the app about an opt-out failed:", err.message);
    return false;
  }
}

/** A bounce or a spam complaint for one of ours: no more to that address. */
export async function onStop({ email, reason }) {
  if (!email) return null;
  const { data } = await supabase.from(TABLE).select("id,thread,sequence,to_email").ilike("to_email", email).limit(1);
  const row = data?.[0];
  if (!row) return null;
  await callBack(row);
  await update(row.id, { status: STOP_FOR[reason] || "unsubscribed", stop_reason: reason });
  if (reason === "complaint" || reason === "opt_out") await tellAppOptOut(row, reason === "complaint" ? "complaint" : "opt_out_reply");
  return { id: row.id };
}

/**
 * What the mail service says happened to one email (delivered, bounced,
 * marked as spam), written onto that email's record. Returns null when the
 * email is not one of ours. Opens and clicks are not tracked: the emails are
 * plain text on purpose, and the tracking that would count them is the kind
 * spam filters look for.
 */
export async function onEmailEvent({ resendId, type, data = {}, at = new Date() }) {
  if (!resendId) return null;
  const stamp = new Date(at).toISOString();
  // Opens and clicks come more than once: the first time is kept, the rest counted.
  const seen = { "email.opened": ["opened_at", "opens"], "email.clicked": ["clicked_at", "clicks"] }[type];
  if (seen) {
    const [first, count] = seen;
    const { data: found, error: readError } = await supabase.from(EMAILS).select(`id,outbox_id,${first},${count}`).eq("resend_id", resendId).limit(1);
    if (readError) throw new Error(readError.message);
    const email = found?.[0];
    if (!email) return null;
    const { error } = await supabase.from(EMAILS).update({ [first]: email[first] || stamp, [count]: (email[count] || 0) + 1 }).eq("id", email.id);
    if (error) throw new Error(error.message);
    // On the person too, so the list can be filtered by it. First time only.
    await supabase.from(TABLE).update({ [first]: stamp }).eq("id", email.outbox_id).is(first, null);
    return { id: email.id, outbox_id: email.outbox_id };
  }
  const patch = {
    "email.delivered": { delivered_at: stamp },
    "email.bounced": { bounced_at: stamp, bounce_reason: String(data?.bounce?.message || data?.reason || "bounced").slice(0, 500) },
    "email.complained": { complained_at: stamp },
  }[type];
  if (!patch) return null;
  const { data: rows, error } = await supabase.from(EMAILS).update(patch).eq("resend_id", resendId).select("id,outbox_id");
  if (error) throw new Error(error.message);
  return rows?.[0] || null;
}

// Addresses anybody can have. A sign-up from the same one of these is the same
// person; a sign-up from the same *domain* is not the same business.
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "yahoo.com", "yahoo.co.uk", "icloud.com", "live.com", "me.com", "aol.com", "proton.me", "protonmail.com"]);
const domainOf = (value) => String(value || "").toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0].split("@").pop().trim();

/** Which sign-up, if any, is this person. Pure. */
export function matchSignup(row, users) {
  const email = String(row.to_email || "").toLowerCase();
  const handle = String(row.handle || "").toLowerCase().replace(/^@/, "");
  const site = domainOf(row.variables?.companyDomain);
  const mailDomain = domainOf(email);
  const after = new Date(row.first_sent_at).getTime();
  return users.find((u) => {
    if (new Date(u.created).getTime() < after) return false;
    if (u.email && u.email === email) return true;
    if (row.audience === "creator") return !!handle && u.handle === handle;
    const store = domainOf(u.store_website);
    if (!store) return false;
    return store === site || (!FREE_MAIL.has(mailDomain) && store === mailDomain);
  }) || null;
}

/**
 * Did the people we wrote to join Linkable, and did they then use it? Read
 * from the product database (production, always) and written onto each
 * person: signed_up_at, and activated_at for a creator's first pitch sent or
 * a brand's first campaign live. Run daily.
 */
export async function trackOutcomes({ query } = {}) {
  const run = query || (await import("./cloudsql.js")).cloudSqlQuery;
  const { data: rows, error } = await supabase
    .from(TABLE)
    .select("id,audience,sequence,status,to_email,handle,variables,first_sent_at,signed_up_at,signed_up_user_id,activated_at")
    .not("first_sent_at", "is", null)
    .is("activated_at", null)
    .limit(5000);
  if (error) throw new Error(error.message);
  const out = { checked: rows.length, signed_up: 0, activated: 0 };
  if (!rows.length) return out;
  const earliest = rows.map((r) => r.first_sent_at).sort()[0];
  const { rows: users } = await run(
    `SELECT u.id::text AS id, u.created, LOWER(u.email) AS email,
            LOWER(COALESCE(NULLIF(i.instagram_username, ''), i.username)) AS handle,
            b.store_website,
            (SELECT MIN(p.sent_at) FROM pitches p WHERE p.creator_user_id = u.id AND p.sent_at IS NOT NULL) AS first_pitch_at,
            (SELECT MIN(pr.activated_at) FROM products pr WHERE pr.user_id = u.id) AS first_campaign_at
       FROM users u
       LEFT JOIN influencers i ON i.user_id = u.id
       LEFT JOIN brands b ON b.user_id = u.id
      WHERE u.created >= $1`,
    [earliest], "prod");
  const now = new Date().toISOString();
  for (const row of rows) {
    const user = row.signed_up_user_id ? users.find((u) => u.id === row.signed_up_user_id) : matchSignup(row, users);
    if (!user) continue;
    const used = row.audience === "creator" ? user.first_pitch_at : user.first_campaign_at;
    const patch = { outcomes_checked_at: now };
    if (!row.signed_up_at) {
      patch.signed_up_at = new Date(user.created).toISOString();
      patch.signed_up_user_id = user.id;
      out.signed_up += 1;
      // A strategic partner who has registered gets no more invitations, and
      // a creator who has registered no more of the acquisition emails.
      if (LANE_SEQUENCES.includes(row.sequence) && row.status === "active") {
        patch.status = "done";
        patch.stop_reason = "signed up";
      }
    }
    if (used) {
      patch.activated_at = new Date(used).toISOString();
      out.activated += 1;
    }
    await update(row.id, patch);
  }
  return out;
}

/** The funnel by week and wording, for the ops card and for analysis. */
export async function results() {
  const { data, error } = await supabase.from("prospector_outbox_results").select("*").order("week", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return data || [];
}

/** The link in the unsubscribe header. Always answers the same, found or not. */
export async function unsubscribe(token) {
  if (!/^[a-f0-9]{32}$/.test(String(token || ""))) return { found: false };
  const { data } = await supabase.from(TABLE).select("id,to_email,thread,sequence").eq("unsub_token", token).limit(1);
  const row = data?.[0];
  if (!row) return { found: false };
  await callBack(row);
  await update(row.id, { status: "unsubscribed", stop_reason: "opt_out" });
  await tellAppOptOut(row, "opt_out_link");
  const { data: team } = await supabase.from("teams").select("id").limit(1);
  if (team?.[0]?.id) {
    await supabase.from("ai_suppressions").upsert(
      { team_id: team[0].id, email: row.to_email.toLowerCase(), reason: "opt_out", detail: "unsubscribe link" },
      { onConflict: "team_id,email" },
    );
  }
  return { found: true };
}

/** Numbers for the ops card: per mailbox, how many are where, how many new
 *  people it may start today, and why it paused itself if it did. */
export async function summary(now = new Date()) {
  const { data, error } = await supabase.from(TABLE).select("audience,status").limit(20000);
  if (error) return { ready: false };
  const state = await standing(now);
  const { data: health } = await supabase.from("prospector_settings").select("value").eq("key", "direct_send_health").limit(1);
  const out = { ready: true, health: health?.[0]?.value || null };
  for (const audience of Object.keys(MAILBOXES)) {
    const s = state[audience];
    out[audience] = {
      mailbox: s.mailbox, total: 0, active: 0, replied: 0, stopped: 0,
      sent_today: s.sent_today, started_today: s.started_today, allowed_new: s.allowed_new, trouble: s.trouble,
    };
  }
  for (const row of data || []) {
    const a = out[row.audience];
    if (!a) continue;
    a.total += 1;
    if (row.status === "active") a.active += 1;
    if (row.status === "replied") a.replied += 1;
    if (["unsubscribed", "bounced", "failed"].includes(row.status)) a.stopped += 1;
  }
  return out;
}
