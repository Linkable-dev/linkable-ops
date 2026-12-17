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
