// The small, testable parts of the Creator outreach page (pillar 2).

export const ACQUISITION_VIEWS = [
  { value: "qualified", label: "To write to", empty: "Nobody is waiting for a Send. Qualified creators show up here.",
    count: (n) => `${n} ${n === 1 ? "creator" : "creators"} waiting for a Send` },
  { value: "enrolled", label: "Written to", empty: "Nobody has been written to yet.",
    count: (n) => `${n} ${n === 1 ? "creator" : "creators"} handed to the sender` },
  { value: "waiting", label: "Being looked at", empty: "Nobody is waiting to be read. Turn on “Find and qualify creators” to search.",
    count: (n) => `${n} found and not read yet` },
  { value: "rejected", label: "Left out", empty: "Nobody left out.",
    count: (n) => `${n} left out` },
];

export const VERTICAL_LABELS = {
  beauty: "Beauty & Skincare", wellness: "Health & Wellness", fashion: "Fashion & Accessories", fitness: "Fitness & Sports",
  food: "Food & Drink", home: "Home & Living", pets: "Pets", baby: "Baby & Parenting",
};
export const TYPE_LABELS = { ugc: "UGC creator", influencer: "Micro-influencer", creator: "Content creator" };

const money = (n) => `$${Number(n || 0).toFixed(2)}`;

// The brief's tracking table, left to right.
export const KPI_COLUMNS = [
  { key: "qualified", label: "Qualified" },
  { key: "written", label: "Written to" },
  { key: "delivery_rate", label: "Delivered", percent: true },
  { key: "click_rate", label: "Clicked", percent: true },
  { key: "registration_rate", label: "Registered", percent: true },
  { key: "first_pitch", label: "First pitch" },
  { key: "pitches_per_creator", label: "Pitches each" },
  { key: "pro", label: "Paying" },
  { key: "mrr", label: "Monthly revenue", money: true },
];

/** One cell of the table: a dash when there is nothing to divide by yet. */
export function kpiCell(row, column) {
  const v = row?.[column.key];
  if (v == null) return "–";
  if (column.percent) return `${v}%`;
  if (column.money) return Number(v) ? Number(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0";
  return Number(v).toLocaleString("en-GB");
}

/** "81 of 100 · content 80 · experience 80 · intent 90 · engagement 60 · consistency 80" */
export function acquisitionScoreLine(scores, total) {
  const s = scores || {};
  return [`${total ?? 0} of 100`, `content ${s.content ?? 0}`, `experience ${s.experience ?? 0}`, `intent ${s.intent ?? 0}`,
    `engagement ${s.engagement ?? 0}`, `consistency ${s.consistency ?? 0}`].join(" · ");
}

export function acquisitionCostLine(cost) {
  if (!cost) return "";
  const spent = `${Number(cost.credits || 0).toFixed(2)} provider credits and ${money(cost.ai_usd)} of Claude`;
  if (cost.total == null) return `Spent so far: ${spent}. Set the credit rate in dollars on the Costs page to see the cost per paying creator.`;
  return `Spent so far: ${money(cost.total)} (${spent})${cost.per_pro != null ? `. That is ${money(cost.per_pro)} per paying creator.` : ". Nobody is paying yet."}`;
}

export function creatorProfile(c) {
  const h = encodeURIComponent(String(c.handle || ""));
  if (c.platform === "tiktok") return { href: `https://www.tiktok.com/@${h}`, label: "Open TikTok", name: `@${c.handle} on TikTok` };
  return { href: `https://www.instagram.com/${h}/`, label: "Open Instagram", name: `@${c.handle} on Instagram` };
}

/** What one run did, as a sentence for the notice. */
export function runSummary(r = {}) {
  if (r.full) return "The number of creators to write to has been reached. Raise it to carry on.";
  const parts = [
    r.find?.found != null && `${r.find.found} found`,
    r.enrich?.looked != null && `${r.enrich.looked} profiles read`,
    r.qualify?.read != null && `${r.qualify.qualified} of ${r.qualify.read} qualified`,
    r.enrol?.enrolled != null && `${r.enrol.enrolled} handed to the sender`,
  ].filter(Boolean);
  const stopped = r.find?.error || r.enrich?.error || r.qualify?.error || r.enrol?.error || r.enrich?.stopped;
  return `${parts.join(", ") || "Nothing new this time"}. ${Number(r.credits_today || 0).toFixed(2)} credits used today.${stopped ? " One step stopped early and will carry on at the next run." : ""}`;
}
