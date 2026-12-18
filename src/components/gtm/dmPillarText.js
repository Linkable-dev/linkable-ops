// The small, testable parts of the Instagram DM page's Pillar 4 flow: the
// private link's fixed message, the line that says how far a link got, the
// progress line of a signed-up brand, and the results columns.

const DAY = 86_400_000;

/** "3 Jan", in UTC so the page and the server name the same day. */
export const shortDate = (iso) => (iso ? new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", timeZone: "UTC",
}).format(new Date(iso)) : "");

/** "2 February 2027" / "2 febbraio 2027". */
export const longDate = (iso, language = "en") => (iso ? new Intl.DateTimeFormat(language === "it" ? "it-IT" : "en-GB", {
  day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
}).format(new Date(iso)) : "");

/** A whole number as the page shows it. */
export const count = (n) => Number(n || 0).toLocaleString("en-GB");

/** A rate as the page shows it: a dash when there is nothing to divide by. */
export const percent = (v) => (v == null || Number.isNaN(Number(v)) ? "–" : `${v}%`);

const times = (n) => (n === 1 ? "once" : n === 2 ? "twice" : `${count(n)} times`);

/** The brand's name as a message says it: an all-lower-case name gets capitals. */
export function brandName(lead) {
  const name = String(lead?.brand_name || lead?.ig_full_name || lead?.handle || "").trim();
  return name === name.toLowerCase() ? name.replace(/\b\w/g, (c) => c.toUpperCase()) : name;
}

/**
 * The message that carries the private link. Fixed wording, no AI: the
 * founder sends it himself, so it is in the first person. The person can
 * change it before copying.
 */
export function inviteMessage(lead, language = "en") {
  const url = lead?.dm_invite_url || "";
  const name = brandName(lead);
  const until = longDate(lead?.dm_invite_expires_at, language);
  if (language === "it") {
    return `Ecco il vostro link privato: ${url}\n`
      + `Dà a ${name} 30 giorni di accesso in omaggio, senza carta. Funziona una sola volta ed è valido fino al ${until}. `
      + "Scrivetemi quando siete dentro e vi aiuto a impostare la prima campagna.";
  }
  return `Here's your private link: ${url}\n`
    + `It gives ${name} 30 days of complimentary access, no card needed. It works once and is valid until ${until}. `
    + "Tell me when you're in and I'll help you set up your first campaign.";
}

/** Whether the brand's link can still be shared. */
export const linkWorks = (lead) => Boolean(lead?.dm_invite_url) && !lead.dm_invite_claimed_at
  && ["live", "opened"].includes(lead.dm_invite_status || "live");

/**
 * How far a brand's link got, in plain words:
 * "Link made 3 Jan · opened twice · not used yet · valid until 2 Feb" or
 * "Signed up 5 Jan". "" when the brand has no link.
 */
export function inviteLine(lead) {
  if (!lead?.dm_invite_created_at && !lead?.dm_invite_url) return "";
  if (lead.dm_invite_claimed_at) return `Signed up ${shortDate(lead.dm_invite_claimed_at)}`;
  const made = `Link made ${shortDate(lead.dm_invite_created_at)}`;
  if (lead.dm_invite_status === "revoked") return `${made} · cancelled, it no longer works`;
  const opens = Number(lead.dm_invite_open_count) || 0;
  const opened = opens ? `opened ${times(opens)}` : "not opened yet";
  if (lead.dm_invite_status === "expired") return `${made} · ${opened} · ended ${shortDate(lead.dm_invite_expires_at)} without being used`;
  return [
    made, ...(lead.dm_invite_sent_at ? [] : ["not sent yet"]), opened, "not used yet",
    `valid until ${shortDate(lead.dm_invite_expires_at)}`,
  ].join(" · ");
}

/** Whether a new first DM may be copied now: not once the day, week or month is done. */
export const firstDmsOpen = (targets) => !targets?.done;

/** Written before the offer setting changed: not to be sent as it is. */
export const draftIsStale = (lead, offer) => Boolean(lead?.dm_text) && ["none", "drafted"].includes(lead.dm_state || "none")
  && (lead.dm_offer === true) !== (offer === true);

/** "Day 12 · access ends 4 Feb", with what is not known left out. */
export function dayLine(row) {
  const parts = [`Day ${count(row?.day)} since sign-up`];
  if (row?.access_until) parts.push(`${row.access_until_known ? "access ends" : "first 30 days end"} ${shortDate(row.access_until)}`);
  return parts.join(" · ");
}

const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;

/** What the brand has done in the app, in words. */
export function progressLine(progress) {
  if (!progress) return "Their account has not been read yet.";
  return [
    progress.store_connected ? "Shopify store connected" : "No Shopify store connected",
    `${plural(progress.campaigns_created, "campaign", "campaigns")} created, ${count(progress.campaigns_live)} live`,
    `${plural(progress.creators_applied, "creator", "creators")} applied`,
    `${count(progress.creators_accepted)} accepted`,
    plural(progress.sample_orders, "sample order", "sample orders"),
    plural(progress.sales, "sale", "sales"),
  ].join(" · ");
}

/** What a person marked about the one call. */
export function callLine(call) {
  if (!call?.offered_at) return "";
  if (call.booked_at) return `Call booked ${shortDate(call.booked_at)} (marked by the team)`;
  if (call.declined_at) return `No call (marked by the team ${shortDate(call.declined_at)})`;
  return `Call offered ${shortDate(call.offered_at)}. Nothing reads the calendar: mark what happened.`;
}

/** The call can be marked once it was offered, and booked only once. */
export const canMarkCall = (call) => Boolean(call?.offered_at) && !call.booked_at;

/** The board's funnel, as the Results table's columns. */
export const PILLAR_COLUMNS = [
  { key: "sent", label: "First DMs" },
  { key: "replies", label: "Replies", rate: "replyRate" },
  { key: "linksMade", label: "Links made" },
  { key: "linksOpened", label: "Links opened", rate: "linkOpenRate" },
  { key: "signedUpByLink", label: "Signed up by link" },
  { key: "signedUpOtherWay", label: "Signed up another way" },
  { key: "firstCampaignLive", label: "First campaign live", rate: "campaignRate" },
  { key: "callsOffered", label: "Calls offered" },
  { key: "callsBooked", label: "Calls booked", rate: "callBookedRate" },
  { key: "paying", label: "Paying", rate: "payingRate" },
];

/** One cell: the number, and its rate in brackets where the column has one. */
export function pillarCell(row, column) {
  const n = count(row?.[column.key]);
  return column.rate ? `${n} (${percent(row?.[column.rate])})` : n;
}

/** How long until a date, in whole days (0 when it is today or past). */
export const daysLeft = (iso, now = Date.now()) => Math.max(0, Math.ceil((new Date(iso).getTime() - new Date(now).getTime()) / DAY));
