// The small, testable parts of the Brand acquisition page.

export const STATUS_LABELS = {
  waiting: "Waiting", enrolled: "Being written to", skipped: "Skipped", done: "Finished", stopped: "Stopped",
};
export const STATUS_COLORS = {
  waiting: "#6B7280", enrolled: "#2563EB", skipped: "#6B7280", done: "#16A34A", stopped: "#D97706",
};

export const EMAILS_IN_SEQUENCE = 6;

/** A whole number as the page shows it. */
export const count = (n) => Number(n || 0).toLocaleString("en-GB");

/** A rate as the page shows it: a dash when there is nothing to divide by. */
export const percent = (v) => (v == null || Number.isNaN(Number(v)) ? "–" : `${v}%`);

/** A number that may be missing (the app could not be read): a dash then. */
export const maybe = (v) => (v == null ? "–" : count(v));

/** The label on a brand's status tag: a waiting brand that has been analysed is ready. */
export function statusLabel(row) {
  if (row?.status === "waiting" && row.has_analysis) return "Ready";
  return STATUS_LABELS[row?.status] || row?.status || "";
}

/** How far a brand's emails have got, in words. */
export function progressLine(row) {
  const sent = Number(row?.emails_sent) || 0;
  if (!sent) return row?.status === "enrolled" ? "First email in the next round" : "Not started";
  return `${sent} of ${EMAILS_IN_SEQUENCE} sent`;
}

/** Skip is for brands that have not finished: waiting, or being written to. */
export const canSkip = (row) => ["waiting", "enrolled"].includes(row?.status);

/** A call can be marked once a brand has been written to, and only once. */
export const canMarkCall = (row) => Number(row?.emails_sent) > 0 && !row?.booked_at && ["enrolled", "done", "stopped"].includes(row?.status);

// The headline numbers, left to right: the spec's four measures last.
export const HEADLINE = [
  { key: "written_to", label: "Brands written to" },
  { key: "replies", label: "Replies", rate: "reply_rate" },
  { key: "registrations", label: "Registered", rate: "registration_rate" },
  { key: "campaign_launches", label: "Launched a campaign" },
  { key: "paid_conversions", label: "Started paying" },
  { key: "calls_booked", label: "Calls booked", note: "marked by the team" },
];

/** One headline number: its figure, and the small words beside it. */
export function headlineCell(numbers, column) {
  const v = numbers?.[column.key];
  const rate = column.rate ? numbers?.[column.rate] : null;
  return {
    label: column.label,
    value: maybe(v),
    aside: [rate != null ? percent(rate) : "", column.note || ""].filter(Boolean).join(" · "),
  };
}

// The table by email, left to right.
export const STEP_COLUMNS = [
  { key: "sent", label: "Sent" },
  { key: "delivered", label: "Delivered" },
  { key: "bounced", label: "Bounced" },
  { key: "replies", label: "Replies" },
  { key: "reply_rate", label: "Reply rate", percent: true },
  { key: "unsubscribes", label: "Asked to stop" },
  { key: "registrations", label: "Registered" },
];

export const stepCell = (step, column) => (column.percent ? percent(step?.[column.key]) : count(step?.[column.key]));

/** The line under the numbers: what leads to them. */
export function deliveryLine(n) {
  if (!n) return "";
  return `${count(n.enrolled)} handed to the sender · ${count(n.emails_sent)} emails sent · ${count(n.delivered)} delivered (${percent(n.delivery_rate)}) · ${count(n.bounced)} bounced (${percent(n.bounce_rate)}) · ${count(n.unsubscribes)} asked us to stop (${percent(n.unsubscribe_rate)})`;
}

const plural = (n, one, many) => `${count(n)} ${Number(n) === 1 ? one : many}`;

/** What "Run now" did, in a sentence. */
export function runSummary(out) {
  if (!out) return "";
  if (out.error) return out.error;
  const parts = [];
  if (out.enrolled) parts.push(`${plural(out.enrolled, "brand", "brands")} handed to the sender`);
  if (out.ready) parts.push(`${plural(out.ready, "brand is", "brands are")} ready and waiting for sending to be turned on`);
  if (out.waiting) parts.push(`${plural(out.waiting, "brand is", "brands are")} waiting for something`);
  if (out.skipped) parts.push(`${plural(out.skipped, "brand was", "brands were")} already written to by another sequence`);
  if (out.held_for_tomorrow) parts.push(`${plural(out.held_for_tomorrow, "brand waits", "brands wait")} for another day`);
  if (out.held_for_next_run) parts.push(`${plural(out.held_for_next_run, "brand waits", "brands wait")} for the next run`);
  const looked = `Looked at ${plural(out.looked_at, "brand", "brands")}`;
  return parts.length ? `${looked}: ${parts.join(", ")}.` : `${looked}. Nobody new can start today.`;
}

/** What a dry run found, as lines a person can read. */
export function dryRunLines(out) {
  if (!out) return [];
  const lines = [`${plural((out.would_enrol || []).length, "brand", "brands")} would start now.`];
  for (const b of out.would_enrol || []) lines.push(`Would start: ${b.brand || b.email}${b.email ? ` (${b.email})` : ""}`);
  const reasons = Object.entries(out.not_eligible || {}).sort((a, b) => b[1] - a[1]);
  for (const [reason, n] of reasons) lines.push(`${count(n)} not now: ${reason}`);
  if (out.already_once) lines.push(`${count(out.already_once)} already in the sequence once.`);
  return lines;
}

/** The heading of one email in the preview. */
export const emailHeading = (email) => `Email ${email.number} · day ${email.day}${email.sent ? " · sent" : ""}`;
