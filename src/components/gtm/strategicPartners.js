// Strategic partners page: the wording that does not depend on React, so it
// can be tested (server/test/strategic-partners-labels.test.mjs).

export const PARTNER_VIEWS = [
  { value: "qualified", label: "To write to", empty: "Nobody is waiting for a Send. Qualified people show up here.",
    count: (n) => `${n} ${n === 1 ? "person" : "people"} waiting for a Send` },
  { value: "enrolled", label: "Written to", empty: "Nobody has been written to yet.",
    count: (n) => `${n} ${n === 1 ? "person" : "people"} handed to the sender` },
  { value: "waiting", label: "Being looked at", empty: "Nobody is waiting to be read. Turn on “Find and qualify partners” to search.",
    count: (n) => `${n} found and not read yet` },
  { value: "rejected", label: "Left out", empty: "Nobody left out.",
    count: (n) => `${n} left out` },
];

/** A goal bar: how far, never over 100. */
export function partnerProgress(value, goal) {
  const v = Math.max(0, Number(value) || 0);
  const g = Math.max(1, Number(goal) || 1);
  return { value: v.toLocaleString("en-GB"), goal: g.toLocaleString("en-GB"), percent: Math.min(100, Math.round((v / g) * 100)) };
}

/** Where one person is in the emails, as a tag. */
export function partnerOutreach(o) {
  if (!o) return null;
  if (o.needs_person) return { label: "Needs you", color: "#B45309" };
  if (o.intent === "interested") return { label: "Said yes", color: "#16A34A" };
  if (o.status === "replied") return { label: "Replied", color: "#2563EB" };
  if (o.status === "unsubscribed") return { label: "Asked us to stop", color: "#6B7280" };
  if (o.status === "bounced") return { label: "Address bounced", color: "#DC2626" };
  if (o.status === "failed") return { label: "Could not be sent", color: "#DC2626" };
  if (o.status === "done") return { label: "All 4 sent, no answer", color: "#6B7280" };
  if (!o.step) return { label: "First email waiting", color: "#6B7280" };
  return { label: `Email ${o.step} of 4 sent`, color: "#2563EB" };
}

export function scoreLine(scores, score) {
  const s = scores || {};
  const n = (k) => Number(s[k]) || 0;
  return `${Number(score) || 0} of 100 · Audience ${n("audience")} · Authority ${n("authority")} · Fit ${n("alignment")} · Engagement ${n("engagement")} · Reach ${n("distribution")}`;
}

export const SEGMENT_LABELS = {
  educator: "Creator educator", coach: "Creator coach", community: "Community owner",
  creator_economy: "Creator economy content", course: "Courses and resources",
};

/** "Week 2: 125 planned by Friday, 60 written to, 13 more today." */
export function weekLine(week, enrolled) {
  if (!week?.started) return "Not started. Week 1 begins on the Monday of the week the first person is written to: 50 people.";
  return `Week ${week.number}: ${week.planned} planned by the end of it, ${enrolled} handed to the sender so far, room for ${week.room_today} more today.`;
}

/** An invited partner in Pitch → Partners → Invited: one line. */
export function invitedLine(r, friendlyDate = (d) => d) {
  const pitches = Number(r.pitches_sent) || 0;
  return [
    r.activated_at && `Started ${friendlyDate(r.activated_at)}`,
    pitches ? `${pitches} ${pitches === 1 ? "pitch" : "pitches"} sent` : "No pitch sent yet",
    r.last_pitch_at && `last ${friendlyDate(r.last_pitch_at)}`,
    r.link_expires_at && `link works until ${friendlyDate(r.link_expires_at)}`,
  ].filter(Boolean).join(" · ");
}

/** Where to look at a person, by where they were found. */
export function profileLink(c) {
  const h = encodeURIComponent(String(c.handle || ""));
  if (c.platform === "tiktok") return { href: `https://www.tiktok.com/@${h}`, label: "Open TikTok", name: `@${c.handle}` };
  if (c.platform === "youtube") return { href: `https://www.youtube.com/@${h}`, label: "Open YouTube", name: `@${c.handle}` };
  if (c.platform === "web") return { href: c.source_url || `https://${c.handle}`, label: "Open page", name: c.handle };
  return { href: `https://www.instagram.com/${h}/`, label: "Open Instagram", name: `@${c.handle}` };
}

/** "Audience" for a web find, followers or subscribers for the rest. */
export function audienceWords(c) {
  if (!c.followers) return "";
  const n = Number(c.followers).toLocaleString("en-GB");
  return c.platform === "youtube" ? `${n} subscribers` : c.platform === "web" ? `${n} members or subscribers` : `${n} followers`;
}

const money = (n) => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** What the programme has cost so far, and per person. */
export function costLine(cost) {
  if (!cost) return "";
  const spent = `${Number(cost.credits || 0).toFixed(2)} provider credits and ${money(cost.ai_usd || 0)} of Claude`;
  if (cost.total == null) return `Spent so far: ${spent}. Set the credit rate in dollars on the Costs page to see the cost per partner.`;
  const per = [
    cost.per_written != null && `${money(cost.per_written)} per person written to`,
    cost.per_activation != null && `${money(cost.per_activation)} per partner who started`,
  ].filter(Boolean).join(", ");
  return `Spent so far: ${money(cost.total)} (${spent})${per ? `. That is ${per}.` : ". Nobody has been written to yet."}`;
}

/** "Instagram 120 found, 40 written to · TikTok ..." */
export function platformLine(list) {
  return (list || []).filter((x) => x.found > 0)
    .map((x) => `${x.platform === "web" ? "The web" : x.label} ${x.found} found, ${x.written} written to`).join(" · ");
}

export const SENTIMENT_TAGS = {
  positive: { label: "Happy", color: "#16A34A" },
  mixed: { label: "Mixed", color: "#B45309" },
  negative: { label: "Unhappy", color: "#DC2626" },
};
