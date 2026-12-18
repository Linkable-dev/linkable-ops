import { useEffect, useState } from "react";
import { useTheme } from "../../contexts/ThemeContext";
import { api } from "../../lib/api";
import { Card } from "../ui/Card";
import { Btn } from "../ui/Button";
import { Toggle } from "../ui/Toggle";
import { Tag } from "./QueueParts";
import {
  PILLAR_COLUMNS, callLine, canMarkCall, dayLine, inviteLine, inviteMessage, linkWorks, pillarCell, progressLine,
  shortDate,
} from "./dmPillarText";

/**
 * The parts of the Instagram DM page that follow a brand after it answers
 * ("Direct brand acquisition via DMs", the founder's board): the team's
 * switches and targets, the private link, the brands that signed up with the
 * one step that is due, and the board's funnel in Results.
 *
 * Nothing here sends a message to a brand. Every message is copied into
 * Instagram and sent by a person.
 */

const dmLink = (handle) => `https://www.instagram.com/m/${encodeURIComponent(handle)}`;
const nameOf = (lead) => lead.brand_name || lead.ig_full_name || lead.handle;
const LANGUAGE_LABEL = { en: "English", it: "Italiano" };

const SWITCHES = [
  {
    key: "dm_offer_complimentary",
    label: "Offer 30 days of complimentary access in the first DM",
    on: {
      title: "Offer complimentary access in the first DM?",
      body: "First DMs and follow-ups will say, in one sentence, that the brand would get 30 days of complimentary access to Linkable and help setting up its first campaign. Messages already written without it, for brands not yet sent, are written again over the next drafting rounds.",
    },
    off: {
      title: "Stop offering complimentary access in the first DM?",
      body: "First DMs go back to the earlier template, which makes no offer. Messages already written with the offer, for brands not yet sent, are written again over the next drafting rounds.",
    },
  },
  {
    key: "dm_private_invites",
    label: "Private invitation links",
    on: {
      title: "Turn on private invitation links?",
      body: "A brand that was written to can be given a private sign-up link with 30 days of complimentary access and no card. A person sends the link; nothing is sent automatically. Every hour of the working day the page asks the app how far each link got.",
    },
    off: {
      title: "Turn off private invitation links?",
      body: "No new link can be made or cancelled from this page, and links are no longer followed. Links already shared keep working.",
    },
  },
  {
    key: "dm_after_signup",
    label: "After sign-up steps (launch help, day 15 check-in, day 25 follow-up)",
    on: {
      title: "Turn on the after sign-up steps?",
      body: "For each brand that signed up, the page works out the one step that is due and writes its message with Claude, within the day's AI budget. A person sends every message; nothing is sent automatically.",
    },
    off: {
      title: "Turn off the after sign-up steps?",
      body: "No step is offered and no message is written. Brands that signed up stay listed with what they did.",
    },
  },
];

const TARGETS = [
  { key: "dm_daily_target", title: "First DMs a day", placeholder: "1 to 100" },
  { key: "dm_weekly_target", title: "First DMs a week (Monday to Sunday)", placeholder: "1 to 500" },
  { key: "dm_monthly_target", title: "First DMs a month", placeholder: "1 to 2,000" },
];

/** The team's Pillar 4 switches, each with a confirm, and the targets. */
export function TeamSwitches({ settings, targets, saving, onSave, ask, onNotice }) {
  const { theme } = useTheme();
  const flip = async (sw, on) => {
    const ok = await ask({ ...(on ? sw.on : sw.off), confirmLabel: on ? "Turn on" : "Turn off", danger: !on });
    if (ok) onSave(sw.key, on);
  };
  // One question per number; leaving one as it is keeps it.
  const changeTargets = async () => {
    for (const t of TARGETS) {
      const typed = await ask({
        title: t.title, body: "A whole number. Cancel leaves it as it is.", confirmLabel: "Save",
        prompt: { initial: String(settings?.[t.key] ?? ""), placeholder: t.placeholder },
      });
      if (typed == null) continue;
      const value = Number(String(typed).replace(/[,\s]/g, ""));
      if (!Number.isInteger(value)) { onNotice({ tone: "danger", text: "A target is a whole number." }); continue; }
      if (value !== settings?.[t.key]) await onSave(t.key, value);
    }
  };
  return (
    <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
      {targets && (
        <span style={{ fontSize: 12.5, color: targets.done ? theme.warning : theme.textMid, fontVariantNumeric: "tabular-nums" }}>
          {targets.line}
        </span>
      )}
      <Btn size="sm" variant="secondary" onClick={changeTargets} disabled={saving}
           title="How many first DMs a day, a week and a month, for the whole team">
        Change targets
      </Btn>
      {SWITCHES.map((sw) => (
        <span key={sw.key} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: theme.textMid }}>
          <Toggle checked={settings?.[sw.key] === true} disabled={saving} onChange={(on) => flip(sw, on)}
                  label={`${sw.label}: ${settings?.[sw.key] === true ? "on" : "off"}`} />
          {sw.label}
        </span>
      ))}
    </div>
  );
}

/** Links about to end unused: a thing to do, never a message. */
export function LinksEnding({ links, onOpen }) {
  const { theme } = useTheme();
  if (!links?.length) return null;
  return (
    <Card style={{ padding: "10px 14px", marginBottom: 0, borderColor: theme.warning }}>
      <div style={{ fontSize: 12.5, fontWeight: 600, color: theme.text, marginBottom: 6 }}>
        Private links about to end unused
      </div>
      {links.map((l) => (
        <div key={l.handle} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 12.5, color: theme.textMid, padding: "3px 0" }}>
          <span style={{ flex: 1 }}>
            <strong style={{ color: theme.text }}>{l.brand_name}</strong> (@{l.handle}): {l.text}{" "}
            {l.opened ? "They opened it and did not sign up." : "They have not opened it."}
          </span>
          <Btn size="sm" variant="secondary" href={dmLink(l.handle)} target="_blank">Open DM</Btn>
          {onOpen && <Btn size="sm" variant="secondary" onClick={() => onOpen(l.handle)}>Show in Sent</Btn>}
        </div>
      ))}
    </Card>
  );
}

/** A written-to brand's private link: make it, share it, follow it, cancel it. */
export function InvitePanel({ lead, enabled, onSettled, onNotice, ask }) {
  const { theme } = useTheme();
  const [busy, setBusy] = useState(null);
  const [language, setLanguage] = useState(lead.dm_language || lead.default_language || "en");
  const works = linkWorks(lead);
  const [message, setMessage] = useState(works ? inviteMessage(lead, language) : "");
  // A new link, or the other language, starts from the fixed wording again.
  useEffect(() => { setMessage(works ? inviteMessage(lead, language) : ""); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lead.dm_invite_url, language, works]);

  const run = async (label, fn) => {
    setBusy(label);
    try { await fn(); } catch (err) {
      onNotice({ tone: "danger", text: `@${lead.handle}: ${err?.message || "That didn’t work. Try again in a moment."}` });
    } finally { setBusy(null); }
  };
  const act = (action) => run(action, async () => onSettled(await api.instagramInvite(lead.handle, action), true));

  const make = async (again) => {
    if (again) {
      const ok = await ask({
        title: "Make a new link?", confirmLabel: "Make a new link", danger: true,
        body: "The link this brand has now stops working. If you already sent it, send them the new one.",
      });
      if (!ok) return;
    }
    act("make");
  };
  const cancel = async () => {
    const ok = await ask({
      title: "Cancel this link?", confirmLabel: "Cancel link", cancelLabel: "Keep it", danger: true,
      body: "It stops working at once. A brand that opens it sees the normal sign-up instead.",
    });
    if (ok) act("cancel");
  };
  const copyAndOpen = () => run("copy", async () => {
    await navigator.clipboard.writeText(message.trim());
    window.open(dmLink(lead.handle), "_blank", "noopener");
  });
  const declined = (on) => run("declined", async () => onSettled(await api.instagramDeclined(lead.handle, on), true));

  const line = inviteLine(lead);
  const other = language === "it" ? "en" : "it";
  if (!enabled && !line) return null;
  if (lead.dm_declined_at) {
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, fontSize: 12.5, color: theme.textMuted }}>
        <span style={{ flex: 1 }}>They said no on {shortDate(lead.dm_declined_at)}. No link and no further message.</span>
        <Btn size="sm" variant="secondary" onClick={() => declined(false)} loading={busy === "declined"} disabled={Boolean(busy)}>
          Undo, they did not say no
        </Btn>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 8, padding: "8px 10px", borderLeft: `3px solid ${theme.border}` }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ flex: 1, minWidth: 220, fontSize: 12.5, color: theme.textMid }}>
          {line || "No private link yet."}
          {lead.dm_invite_target === "dev" && line ? " · made on the dev app" : ""}
        </span>
        {enabled && !line && !lead.converted_at && (
          <Btn size="sm" onClick={() => make(false)} loading={busy === "make"} disabled={Boolean(busy)}>Make private link</Btn>
        )}
        {enabled && line && !lead.dm_invite_claimed_at && (
          <>
            {works && !lead.dm_invite_sent_at && (
              <Btn size="sm" variant="outline" onClick={() => act("sent")} loading={busy === "sent"} disabled={Boolean(busy)}>
                Link sent
              </Btn>
            )}
            <Btn size="sm" variant="secondary" onClick={() => make(true)} loading={busy === "make"} disabled={Boolean(busy)}>
              Make a new link
            </Btn>
            {works && (
              <Btn size="sm" variant="secondary" onClick={cancel} loading={busy === "cancel"} disabled={Boolean(busy)}>
                Cancel link
              </Btn>
            )}
          </>
        )}
        {enabled && !lead.converted_at && (
          <Btn size="sm" variant="secondary" onClick={() => declined(true)} loading={busy === "declined"} disabled={Boolean(busy)}
               title="They are not interested: no link and no further message">
            They said no
          </Btn>
        )}
      </div>
      {works && (
        <>
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={5}
                    aria-label={`Message with the private link for ${nameOf(lead)}`}
                    style={{ width: "100%", marginTop: 8, padding: "8px 10px", borderRadius: 10, fontFamily: "inherit",
                             fontSize: 13, lineHeight: 1.5, border: `1.5px solid ${theme.border}`, background: theme.bg,
                             color: theme.text, resize: "vertical", boxSizing: "border-box" }} />
          <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}>
            <Btn size="sm" onClick={copyAndOpen} loading={busy === "copy"} disabled={!message.trim() || Boolean(busy)}>
              Copy message and open DM
            </Btn>
            <Btn size="sm" variant="secondary" onClick={() => setLanguage(other)} disabled={Boolean(busy)}>
              In {LANGUAGE_LABEL[other]}
            </Btn>
            <span style={{ fontSize: 11.5, color: theme.textMuted }}>
              Fixed wording, yours to change. You send it in Instagram, then press Link sent.
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/** One brand that signed up: what it did, and the one step that is due. */
export function SignedUpRow({ row, last, onSettled, onNotice }) {
  const { theme } = useTheme();
  const next = row.next;
  const saved = next?.text || "";
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { setText(saved); setCopied(false); }, [saved, next?.step]);

  const run = async (label, fn) => {
    setBusy(label);
    try { await fn(); } catch (err) {
      onNotice({ tone: "danger", text: `@${row.handle}: ${err?.message || "That didn’t work. Try again in a moment."}` });
    } finally { setBusy(null); }
  };
  const dirty = text.trim() !== saved.trim();
  const step = (action, extra) => api.instagramStep(row.handle, next.step, action, extra);
  const write = (language) => run(language ? `write-${language}` : "write", async () => onSettled(await step("write", { language }), true));
  const save = () => run("save", async () => { if (dirty) onSettled(await step("edit", { text }), true); });
  const copyAndOpen = () => run("copy", async () => {
    if (dirty) onSettled(await step("edit", { text }), true);
    await navigator.clipboard.writeText(text.trim());
    setCopied(true);
    window.open(dmLink(row.handle), "_blank", "noopener");
  });
  const sent = () => run("sent", async () => {
    if (dirty) await step("edit", { text });
    onSettled(await step("sent"), true);
  });
  const skip = () => run("skip", async () => onSettled(await step("skip"), true));
  const call = (mark) => run(`call-${mark}`, async () => {
    const lead = await api.instagramCall(row.handle, mark);
    onSettled({
      ...row, ...lead,
      call: { offered_at: lead.dm_call_offered_at, booked_at: lead.dm_call_booked_at,
              declined_at: lead.dm_call_declined_at, marked_by: lead.dm_call_marked_by },
    }, true);
  });

  const language = next?.language || row.dm_language || row.default_language || "en";
  const other = language === "it" ? "en" : "it";
  const aboutCall = callLine(row.call);

  return (
    <div style={{ padding: "12px 16px", borderBottom: last ? "none" : `1px solid ${theme.border}` }}>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: theme.text }}>{nameOf(row)}</div>
          <div style={{ fontSize: 12, color: theme.textMuted }}>
            @{row.handle} · signed up {shortDate(row.converted_at)}
            {row.converted_match === "invite" ? " with their private link" : row.converted_match ? ` (matched by ${row.converted_match})` : ""}
            {" · "}{dayLine(row)}
          </div>
          <div style={{ fontSize: 12.5, color: theme.textMid, marginTop: 4 }}>
            {progressLine(row.progress)}
            {row.progress && !row.progress_live ? ` · as read ${shortDate(row.progress.read_at)}` : ""}
          </div>
          {aboutCall && <div style={{ fontSize: 12, color: theme.textMuted, marginTop: 4 }}>{aboutCall}</div>}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
          {row.plan_label && <Tag tone={row.progress?.plan === "paying" ? "success" : undefined}>{row.plan_label}</Tag>}
          {canMarkCall(row.call) && (
            <>
              <Btn size="sm" variant="outline" onClick={() => call("booked")} loading={busy === "call-booked"} disabled={Boolean(busy)}>
                Call booked
              </Btn>
              {!row.call.declined_at && (
                <Btn size="sm" variant="secondary" onClick={() => call("none")} loading={busy === "call-none"} disabled={Boolean(busy)}>
                  No call
                </Btn>
              )}
            </>
          )}
          <Btn size="sm" variant="secondary" href={dmLink(row.handle)} target="_blank">Open DM</Btn>
        </div>
      </div>

      {row.outcome && (
        <div style={{ marginTop: 8, fontSize: 12.5, fontWeight: 600, color: row.progress?.plan === "paying" ? theme.success : theme.textMid }}>
          {row.outcome}
        </div>
      )}
      {!row.outcome && !next && row.nothing_due && (
        <div style={{ marginTop: 8, fontSize: 12.5, color: theme.textMuted }}>{row.nothing_due}</div>
      )}

      {next && (
        <div style={{ marginTop: 10, padding: "8px 10px", borderLeft: `3px solid ${theme.accent}` }}>
          <div style={{ fontSize: 12.5, color: theme.text }}>
            <strong>Next: {next.label}</strong>
            <span style={{ color: theme.textMuted }}> · due since {shortDate(next.due_at)}</span>
          </div>
          <textarea value={text} onChange={(e) => { setText(e.target.value); setCopied(false); }} onBlur={save}
                    rows={Math.min(14, Math.max(5, text.split("\n").length + 1))}
                    placeholder={busy?.startsWith("write") ? "Writing the message…" : "No message yet. Press Write it, or write your own."}
                    aria-label={`${next.label} message to ${nameOf(row)}`}
                    style={{ width: "100%", marginTop: 8, padding: "8px 10px", borderRadius: 10, fontFamily: "inherit",
                             fontSize: 13, lineHeight: 1.5, border: `1.5px solid ${theme.border}`, background: theme.bg,
                             color: theme.text, resize: "vertical", boxSizing: "border-box" }} />
          <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}>
            <Btn size="sm" onClick={copyAndOpen} loading={busy === "copy"} disabled={!text.trim() || Boolean(busy)}>
              {copied ? "Copied, open again" : "Copy and open DM"}
            </Btn>
            <Btn size="sm" variant="outline" onClick={sent} loading={busy === "sent"} disabled={!text.trim() || Boolean(busy)}>
              Mark sent, next
            </Btn>
            <div style={{ flex: 1 }} />
            <Btn size="sm" variant="secondary" onClick={() => write()} loading={busy === "write"} disabled={Boolean(busy)}>
              {saved ? "Write it again" : "Write it"}
            </Btn>
            <Btn size="sm" variant="secondary" onClick={() => write(other)} loading={busy === `write-${other}`} disabled={Boolean(busy)}>
              In {LANGUAGE_LABEL[other]}
            </Btn>
            <Btn size="sm" variant="secondary" onClick={skip} loading={busy === "skip"} disabled={Boolean(busy)}>
              Skip this step
            </Btn>
          </div>
        </div>
      )}

      {row.steps_done?.length > 0 && (
        <div style={{ marginTop: 8, fontSize: 11.5, color: theme.textMuted }}>
          {row.steps_done.map((s) => `${s.label}: ${s.sent_at ? `sent ${shortDate(s.sent_at)}` : `skipped ${shortDate(s.skipped_at)}`}`).join(" · ")}
        </div>
      )}
    </div>
  );
}

/** The board's funnel: in total and by the week the first DM went. */
export function PillarResults({ pillar }) {
  const { theme } = useTheme();
  if (!pillar) return null;
  const cell = { padding: "6px 10px", textAlign: "right", whiteSpace: "nowrap" };
  const line = (label, row, strong) => (
    <tr key={label} style={{ borderTop: `1px solid ${theme.border}`, color: theme.text, fontWeight: strong ? 600 : 400 }}>
      <td style={{ ...cell, textAlign: "left" }}>{label}</td>
      {PILLAR_COLUMNS.map((c) => <td key={c.key} style={cell}>{pillarCell(row, c)}</td>)}
    </tr>
  );
  return (
    <Card style={{ padding: 0, marginBottom: 0 }}>
      <div style={{ padding: "10px 14px", fontSize: 13, fontWeight: 600, color: theme.text, borderBottom: `1px solid ${theme.border}` }}>
        From first DM to paying brand
        <span style={{ fontWeight: 400, color: theme.textMuted }}>
          {" "}· by the week the first DM went · calls booked are marked by the team · a dash means nothing to divide by
        </span>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
          <thead>
            <tr style={{ color: theme.textMuted }}>
              <th style={{ ...cell, textAlign: "left", fontWeight: 500 }} />
              {PILLAR_COLUMNS.map((c) => <th key={c.key} style={{ ...cell, fontWeight: 500 }}>{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {line("All weeks", pillar.total, true)}
            {pillar.byWeek.map((w) => line(w.label, w))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
