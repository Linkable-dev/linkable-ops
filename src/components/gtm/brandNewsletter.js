// The small, testable parts of the Brand newsletter page.

export const STAGE_LABELS = {
  unregistered: "Not registered", inactive: "Registered, no campaign yet", free: "Free plan",
  paying: "Paying", former: "Former customer",
};
export const SOURCE_LABELS = { acquisition: "Finished our outreach emails", organic: "Signed up on the website", linkable: "Registered brand" };
export const SUBSCRIBER_STATUS_LABELS = {
  subscribed: "Subscribed", unsubscribed: "Unsubscribed", bounced: "Bounced", complained: "Marked as spam", disengaged: "Stopped opening",
};
export const SUBSCRIBER_STATUS_COLORS = {
  subscribed: "#16A34A", unsubscribed: "#6B7280", bounced: "#DC2626", complained: "#DC2626", disengaged: "#D97706",
};
export const EDITION_STATUS_LABELS = { draft: "Draft", approved: "Approved", sending: "Going out", sent: "Sent", skipped: "Skipped" };

/** "Thursday 24 December" from "2026-12-24". */
export function dayWords(date) {
  const d = new Date(`${date}T12:00:00Z`);
  if (!date || Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

/** Where this week's edition stands, in a sentence. */
export function editionStatusLine(edition, { sendOn, today, switchOn } = {}) {
  const day = dayWords(edition?.send_on || sendOn);
  if (!edition) {
    return switchOn
      ? `No edition yet for ${day}. It is written on Tuesday morning, or now with “Draft now”.`
      : `No edition yet for ${day}. The newsletter is switched off; “Draft now” writes a draft you can read first.`;
  }
  const late = today && edition.send_on < today;
  if (edition.status === "skipped") return edition.note || "Skipped. No newsletter goes out this week.";
  if (edition.status === "sent") return `Sent on ${day}.`;
  if (edition.status === "sending") return `Going out now, a batch every five minutes until everybody has it.`;
  if (edition.status === "approved") {
    if (late) return `Approved, but ${day} has passed, so it will not go out.`;
    if (!switchOn) return `Approved${edition.approved_by ? ` by ${edition.approved_by}` : ""}. It will not go out while the newsletter is switched off.`;
    return `Approved${edition.approved_by ? ` by ${edition.approved_by}` : ""}. It goes out on ${day} from 09:00 UTC.`;
  }
  if (late) return `This draft was not approved by ${day}, so it did not go out.`;
  return `A draft, waiting for you. Nothing goes out on ${day} until somebody approves it.`;
}

/** Which buttons make sense for an edition. */
export function editionActions(edition, { today } = {}) {
  const status = edition?.status || "none";
  const hasContent = !!edition && ((edition.articles || []).length > 0 || (edition.updates || []).length > 0);
  const inTime = !!edition && (!today || edition.send_on >= today);
  const open = status === "draft" || status === "approved";
  return {
    save: open && hasContent,
    test: hasContent && status !== "skipped",
    approve: status === "draft" && hasContent && inTime,
    unapprove: status === "approved",
    skip: open,
    draft: status === "none" || status === "draft" || status === "skipped",
  };
}

/** The edition as the form holds it. */
export function formOf(edition) {
  return {
    subject: edition?.subject || "", preview: edition?.preview || "", intro: edition?.intro || "",
    articles: (edition?.articles || []).map((a) => ({ slug: a.slug, title: a.title, url: a.url, summary: a.summary || "" })),
    updates: (edition?.updates || []).map((u) => ({ id: u.id, title: u.title, url: u.url, summary: u.summary || "" })),
  };
}

/** What Save sends: the texts, and the articles and updates that are left. */
export function bodyOf(form) {
  return {
    subject: form.subject, preview: form.preview, intro: form.intro,
    articles: form.articles.map((a) => ({ slug: a.slug, summary: a.summary })),
    updates: form.updates.map((u) => ({ id: u.id, summary: u.summary })),
  };
}

/** Whether the form differs from what is saved. */
export function formChanged(form, edition) {
  return JSON.stringify(bodyOf(form)) !== JSON.stringify(bodyOf(formOf(edition)));
}

/** The first thing wrong with the form, in a sentence; "" when it can be saved. */
export function formProblem(form, limits = {}) {
  if (!form.subject.trim()) return "Write the subject line.";
  if (form.subject.trim().length > limits.subject) return `The subject line is ${form.subject.trim().length} characters. Keep it to ${limits.subject}.`;
  if (form.preview.trim().length > limits.preview) return `The preview line is ${form.preview.trim().length} characters. Keep it to ${limits.preview}.`;
  if (!form.intro.trim()) return "Write the introduction.";
  if (form.intro.trim().length > limits.intro) return `The introduction is ${form.intro.trim().length} characters. Keep it to ${limits.intro}.`;
  const long = form.articles.find((a) => a.summary.trim().length > limits.summary);
  if (long) return `The summary of “${long.title}” is ${long.summary.trim().length} characters. Keep it to ${limits.summary}.`;
  const longUpdate = form.updates.find((u) => u.summary.trim().length > limits.update);
  if (longUpdate) return `The summary of “${longUpdate.title}” is ${longUpdate.summary.trim().length} characters. Keep it to ${limits.update}.`;
  if (!form.articles.length && !form.updates.length) return "An edition needs at least one article or update. To send nothing this week, skip it.";
  return "";
}

/** "42 of 60" under a field. */
export const countLine = (text, max) => `${String(text || "").trim().length} of ${max} characters`;

/** A percentage, or a dash when there is nothing to divide by yet. */
export const percent = (v) => (v == null ? "–" : `${v}%`);
/** A count, or a dash when it could not be read. */
export const count = (v) => (v == null ? "–" : Number(v).toLocaleString("en-GB"));

// The numbers table: the brief's KPIs, one column each.
export const NUMBER_COLUMNS = [
  { key: "sent", label: "Sent", show: count },
  { key: "delivery_rate", label: "Delivered", show: percent },
  { key: "open_rate", label: "Opened (directional)", show: percent },
  { key: "click_rate", label: "Clicked", show: percent },
  { key: "unsubscribe_rate", label: "Unsubscribed", show: percent },
  { key: "bounces", label: "Bounces", show: count },
  { key: "complaints", label: "Spam reports", show: count },
  { key: "blog_clicks", label: "Clicked an article", show: count },
  { key: "call_clicks", label: "Clicked Book a call", show: count },
  { key: "registrations", label: "Registered", show: count },
  { key: "campaigns_activated", label: "Launched a campaign", show: count },
  { key: "paid_conversions", label: "Started paying", show: count },
];

/** "+12" / "-3" / "0". */
export const signed = (n) => (n > 0 ? `+${n}` : String(n || 0));

/** What "Draft now" did, in a sentence. */
export function prepareLine(res) {
  const e = res?.edition;
  if (!e) return "Nothing was written.";
  if (e.status === "skipped") return e.note || "Nothing was published this week, so there is nothing to send.";
  const parts = [`${(e.articles || []).length} ${(e.articles || []).length === 1 ? "article" : "articles"}`];
  if ((e.updates || []).length) parts.push(`${e.updates.length} product ${e.updates.length === 1 ? "update" : "updates"}`);
  const added = res.audience?.added ? ` ${res.audience.added} new ${res.audience.added === 1 ? "person was" : "people were"} added to the list.` : "";
  return `The draft is ready: ${parts.join(" and ")}. Read it, then approve it.${res.audience?.error ? ` ${res.audience.error}` : added}`;
}

/** The audience line under the count: "120 registered brands · 80 finished our outreach emails · 14 signed up on the website". */
export function sourceLine(bySource = {}) {
  const words = { linkable: "registered brands", acquisition: "finished our outreach emails", organic: "signed up on the website" };
  return Object.keys(words).map((k) => `${count(bySource[k] || 0)} ${words[k]}`).join(" · ");
}
