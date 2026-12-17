// Automated creator outreach: pillar 2 of the creator acquisition plan.
//
// UGC creators, micro-influencers and content creators in the UK and the US
// are found in eight verticals, read and scored
// (server/lib/creator-acquisition.js), then written to from influencer@ with
// three emails over eight days about Pitch. No gift and no discount. This
// page shows the creators, the brief's numbers, and the switches that let it
// run by itself.

import { useCallback, useEffect, useState } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { api, friendlyDate } from "../lib/api";
import { Card } from "../components/ui/Card";
import { Btn } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Tag } from "../components/ui/Tag";
import { Toggle } from "../components/ui/Toggle";
import { Skeleton } from "../components/ui/Skeleton";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { HelpList, HelpTip } from "../components/gtm/QueueParts";
import { Banner } from "../components/pitch/PitchParts";
import {
  ACQUISITION_VIEWS, VERTICAL_LABELS, TYPE_LABELS, KPI_COLUMNS, kpiCell, acquisitionScoreLine, acquisitionCostLine,
  creatorProfile, runSummary,
} from "../components/gtm/creatorAcquisition.js";

const PAGE = 10;

const HELP = [
  ["Who", "UGC creators, micro-influencers and content creators in the UK and the US, with 1,000 to 100,000 followers, a post in the last 30 days and a confirmed email address. 5,000 in all, half in each country, in eight verticals (beauty 1,000; wellness and fashion 750 each; fitness, food, home, pets and baby 500 each). It starts with 500 in the same proportions."],
  ["Where they are found", "On Instagram and TikTok, through the creator search we already use, with the brief’s keywords in their bio (UGC creator, UGC portfolio, content creator, brand collaborations, paid partnerships and so on) and the vertical’s words in their posts. The vertical and country furthest behind its share is searched first."],
  ["Who is left out", "People already on Linkable, anyone we have written to before, anyone in the creator partner campaign, and anyone who asked us to stop."],
  ["The score", "Each profile is read and scored out of 100: content quality 30, brand collaboration experience 25, commercial intent 25, audience engagement 10, posting consistency 10. 70 or more qualifies, 85 or more is high priority. The 1% engagement minimum applies to influencers, not to UGC creators. The score is taken from the written profile: nobody watches their videos."],
  ["To write to", "Qualified creators wait here, best score first, until you press Send or until “Write to them automatically” is on."],
  ["The emails", "Three, on days 1, 4 and 8, from The Linkable Team at influencer@, in the brief’s words. The second names three brands of their category and country from our brand database, without saying they are looking for creators. No price, no plan limits, no gift. Every email can be unsubscribed from."],
  ["When they register", "The emails stop. The app takes over: brand matches, Discover and the weekly brands email."],
  ["Sending pace", "These emails leave from influencer@ in rounds of their own (09:40, 11:40, 13:40 and 15:40 UTC), up to 30 new creators and 100 emails a day."],
  ["The table", "The brief’s numbers by vertical, country, creator type and score. Delivery, click and registration rates are of the creators written to. Paying means a Pitch Pro subscription that is active now."],
  ["Cost", "Provider credits at the rate on the Costs page, plus what Claude cost, in all and per paying creator."],
];

function SettingRow({ title, about, children, last }) {
  const { theme: t } = useTheme();
  return (
    <div style={{ display: "flex", gap: 14, alignItems: "center", padding: "14px 0", borderBottom: last ? "none" : `1px solid ${t.border}` }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{title}</div>
        <div style={{ fontSize: 12, color: t.textMid, marginTop: 3, lineHeight: 1.5 }}>{about}</div>
      </div>
      {children}
    </div>
  );
}

function NumberSetting({ value, max, onSave, disabled, label }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const n = Number(text);
  const valid = Number.isInteger(n) && n >= 1 && n <= max;
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
      <div style={{ width: 80 }}>
        <Input value={text} onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ""))} aria-label={label} inputMode="numeric" />
      </div>
      <Btn size="sm" variant="secondary" disabled={disabled || !valid || n === value} onClick={() => onSave(n)}>Save</Btn>
    </div>
  );
}

function Stat({ label, value, of }) {
  const { theme: t } = useTheme();
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: t.textMuted }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, marginTop: 2 }}>
        {Number(value || 0).toLocaleString("en-GB")}
        {of != null && <span style={{ fontSize: 13, fontWeight: 400, color: t.textMuted }}>{` of ${Number(of).toLocaleString("en-GB")}`}</span>}
      </div>
    </div>
  );
}

function KpiTable({ title, rows }) {
  const { theme: t } = useTheme();
  const cell = { padding: "8px 10px", fontSize: 12, textAlign: "right", whiteSpace: "nowrap", borderTop: `1px solid ${t.border}` };
  return (
    <div style={{ overflowX: "auto", marginTop: 16 }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={{ ...cell, textAlign: "left", borderTop: "none", color: t.textMuted, fontWeight: 600 }}>{title}</th>
            {KPI_COLUMNS.map((c) => <th key={c.key} style={{ ...cell, borderTop: "none", color: t.textMuted, fontWeight: 600 }}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td style={{ ...cell, textAlign: "left", fontWeight: 600 }}>{r.label}</td>
              {KPI_COLUMNS.map((c) => <td key={c.key} style={cell}>{kpiCell(r, c)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CandidateCard({ c, view, onSend, onReject, busy }) {
  const { theme: t } = useTheme();
  const profile = creatorProfile(c);
  return (
    <Card style={{ padding: 20 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{c.full_name || `@${c.handle}`}</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>
            {[profile.name, c.country, c.followers ? `${Number(c.followers).toLocaleString("en-GB")} followers` : "", c.email].filter(Boolean).join(" · ")}
          </div>
        </div>
        <div style={{ marginLeft: "auto" }}>
          <Btn size="sm" variant="secondary" href={profile.href} target="_blank">{profile.label}</Btn>
        </div>
      </div>
      {c.scores && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
          {c.score >= 85 && <Tag color="#16A34A">High priority</Tag>}
          {c.vertical && <Tag color="#2563EB">{VERTICAL_LABELS[c.vertical] || c.vertical}</Tag>}
          {c.creator_type && <Tag color="#6B7280">{TYPE_LABELS[c.creator_type] || c.creator_type}</Tag>}
          <span style={{ fontSize: 12, color: t.textMuted }}>{acquisitionScoreLine(c.scores, c.score)}</span>
        </div>
      )}
      {c.reason && <div style={{ fontSize: 13, marginTop: 6, color: t.textMid }}>{c.reason}</div>}
      {c.evidence && <div style={{ fontSize: 13, marginTop: 6, color: t.textMid }}>{`Seen on their profile: ${c.evidence}`}</div>}
      {c.skip_reason && <div style={{ fontSize: 13, marginTop: 6, color: t.textMid }}>{c.skip_reason}</div>}
      {Array.isArray(c.brands) && c.brands.length > 0 && (
        <div style={{ fontSize: 13, marginTop: 6, color: t.textMid }}>{`Brands in their second email: ${c.brands.join(", ")}`}</div>
      )}
      {view === "enrolled" && c.enrolled_at && (
        <div style={{ fontSize: 12, color: t.textMuted, marginTop: 10 }}>
          {`Handed to the sender ${friendlyDate(c.enrolled_at)}${c.decided_by ? ` by ${c.decided_by}` : " automatically"}`}
        </div>
      )}
      {view === "qualified" && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <Btn variant="secondary" onClick={() => onReject(c)} disabled={!!busy}>Not for us</Btn>
          <Btn onClick={() => onSend(c)} loading={busy === c.id} disabled={!!busy && busy !== c.id}>Send</Btn>
        </div>
      )}
    </Card>
  );
}

export default function CreatorAcquisitionPage() {
  const { theme: t } = useTheme();
  const { ask, dialog } = useConfirm();
  const [data, setData] = useState(null);
  const [view, setView] = useState("qualified");
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [saving, setSaving] = useState("");
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [table, setTable] = useState("by_vertical");

  const loadSummary = useCallback(async () => {
    try { setData(await api.getCreatorAcquisition()); } catch (e) { setError(e.message); }
  }, []);
  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.getCreatorAcquisitionCandidates({ view, limit: PAGE, offset });
      setRows(r.items || []);
      setTotal(r.total || 0);
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [view, offset]);
  useEffect(() => { loadSummary(); }, [loadSummary]);
  useEffect(() => { loadList(); }, [loadList]);

  const save = async (key, value) => {
    setSaving(key); setError(null);
    try {
      const settings = await api.saveCreatorAcquisitionSetting(key, value);
      setData((d) => (d ? { ...d, settings } : d));
      loadSummary();
    } catch (e) { setError(e.message); }
    finally { setSaving(""); }
  };

  const flip = async (key, on) => {
    const s = data.settings;
    const text = {
      acquisition_pipeline: {
        title: on ? "Start finding and qualifying creators?" : "Stop finding creators?",
        body: on
          ? `Every half hour of the working day it searches, reads and scores new creators. It spends provider credits, up to ${s.acquisition_daily_credits} a day. Nobody is written to by this switch.`
          : "No more searches and no more credits spent. The creators already found stay here.",
      },
      acquisition_auto_send: {
        title: on ? "Write to qualified creators automatically?" : "Stop writing automatically?",
        body: on
          ? `Qualified creators get the first of three emails from influencer@ without waiting for your Send: up to ${s.acquisition_daily_new} new creators a day, until ${Number(s.acquisition_target).toLocaleString("en-GB")} have been written to.`
          : "Qualified creators wait for your Send again. Emails already started carry on.",
      },
    }[key];
    const ok = await ask({ ...text, confirmLabel: on ? "Turn on" : "Turn off", danger: !on });
    if (ok) save(key, on);
  };

  const send = async (c) => {
    const who = c.full_name || `@${c.handle}`;
    const ok = await ask({
      title: `Write to ${who}?`,
      body: `The first of three emails goes to ${c.email} from The Linkable Team (influencer@) in the next sending round.`,
      confirmLabel: "Send",
    });
    if (!ok) return;
    setBusy(c.id); setError(null);
    try {
      const res = await api.sendCreatorAcquisitionCandidates([c.id]);
      setNotice(res.enrolled ? `${who} gets the first email in the next sending round.`
        : res.full ? "Today’s number is reached. Send again on the next working day."
        : res.waiting ? `${who} is waiting: there are not three brands in their category yet.`
        : `${who} was left out. See Left out for why.`);
      if (rows.length === 1 && offset > 0) setOffset(Math.max(0, offset - PAGE)); else loadList();
      loadSummary();
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const reject = async (c) => {
    setBusy(`r:${c.id}`); setError(null);
    try {
      await api.rejectCreatorAcquisitionCandidate(c.id);
      if (rows.length === 1 && offset > 0) setOffset(Math.max(0, offset - PAGE)); else loadList();
      loadSummary();
    } catch (e) { setError(e.message); loadList(); }
    finally { setBusy(""); }
  };

  const runNow = async () => {
    setBusy("run"); setError(null);
    try {
      setNotice(runSummary(await api.runCreatorAcquisition()));
      loadSummary(); loadList();
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const current = ACQUISITION_VIEWS.find((v) => v.value === view) || ACQUISITION_VIEWS[0];
  const f = data?.funnel;
  const s = data?.settings;
  const tables = [["by_vertical", "Vertical"], ["by_country", "Country"], ["by_type", "Creator type"], ["by_score", "Score"]];

  return (
    <div>
      <div style={{ marginBottom: 16, display: "flex", alignItems: "flex-start", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: t.text, margin: 0 }}>Creator outreach</h1>
          <p style={{ fontSize: 13, color: t.textMuted, margin: "4px 0 0", maxWidth: 760 }}>
            UGC creators and micro-influencers in the UK and the US, written to about Pitch with three emails over eight days.
            The brief: 5,000 qualified creators, starting with 500.
          </p>
        </div>
        <HelpTip title="Creator outreach"><HelpList items={HELP} /></HelpTip>
      </div>

      {notice && <Banner onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}

      {!data ? (
        <Card style={{ padding: 20, marginBottom: 16 }}><Skeleton width="100%" height={70} /></Card>
      ) : (
        <>
          <Card style={{ padding: 20, marginBottom: 16 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 20 }}>
              <Stat label="Creators written to" value={f.written} of={s.acquisition_target} />
              <Stat label="Registered" value={f.registered} />
              <Stat label="Sent a first pitch" value={f.first_pitch} />
              <Stat label="Paying for Pitch Pro" value={f.pro} />
              <Stat label="Monthly revenue from them" value={data.all.mrr} />
            </div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 14, lineHeight: 1.6 }}>
              {`${f.found} found · ${f.with_email} with an address · ${f.qualified} qualified · ${f.enrolled} handed to the sender · ${f.replied} replied · ${f.opted_out} asked us to stop · ${f.rejected} left out · room for ${data.room_today} more today`}
            </div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 6, lineHeight: 1.6 }}>{acquisitionCostLine(data.cost)}</div>
            {data.productError && <div style={{ fontSize: 12, color: t.warning, marginTop: 8 }}>{data.productError}</div>}

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 16 }}>
              {tables.map(([key, label]) => (
                <Btn key={key} size="sm" variant={table === key ? "solid" : "secondary"} onClick={() => setTable(key)}>{`By ${label.toLowerCase()}`}</Btn>
              ))}
            </div>
            <KpiTable title={tables.find(([key]) => key === table)[1]} rows={[...data[table], data.all]} />
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 12, lineHeight: 1.6 }}>
              {`Written to, of each share: ${data.shares.map((v) => `${v.label} ${v.countries.map((c) => `${c.key} ${c.enrolled}/${c.share}`).join(", ")}`).join(" · ")}`}
            </div>
          </Card>

          <Card style={{ padding: "6px 20px", marginBottom: 16 }}>
            <SettingRow title="Find and qualify creators"
                        about={`Searches, reads and scores creators every half hour of the working day. Spends provider credits: ${Number(data.credits_today || 0).toFixed(2)} of ${s.acquisition_daily_credits} used today. Nobody is written to by this switch.`}>
              <Btn size="sm" variant="secondary" onClick={runNow} loading={busy === "run"} disabled={!s.acquisition_pipeline || (!!busy && busy !== "run")}>Run now</Btn>
              <Toggle checked={s.acquisition_pipeline} disabled={saving === "acquisition_pipeline"} onChange={(on) => flip("acquisition_pipeline", on)}
                      label={`Find and qualify creators: ${s.acquisition_pipeline ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Write to them automatically"
                        about="Qualified creators get the first email without waiting for your Send. Off: each one waits for you below.">
              <Toggle checked={s.acquisition_auto_send} disabled={saving === "acquisition_auto_send"} onChange={(on) => flip("acquisition_auto_send", on)}
                      label={`Write to them automatically: ${s.acquisition_auto_send ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Creators to write to in all"
                        about={`The brief starts with 500, in the same proportions as the full ${Number(data.total).toLocaleString("en-GB")}. Raise it when the first 500 have been read.`}>
              <NumberSetting value={s.acquisition_target} max={data.limits.acquisition_target} disabled={!!saving}
                             onSave={(n) => save("acquisition_target", n)} label="Creators to write to in all" />
            </SettingRow>
            <SettingRow title="Credits a day"
                        about={`The most the search and the profile reads may spend in a day. A search of 50 creators costs half a credit, a profile 0.2. Up to ${data.limits.acquisition_daily_credits}.`}>
              <NumberSetting value={s.acquisition_daily_credits} max={data.limits.acquisition_daily_credits} disabled={!!saving}
                             onSave={(n) => save("acquisition_daily_credits", n)} label="Credits a day" />
            </SettingRow>
            <SettingRow last title="Most new creators in a day"
                        about={`How many get their first email in a day. Up to ${data.limits.acquisition_daily_new}.`}>
              <NumberSetting value={s.acquisition_daily_new} max={data.limits.acquisition_daily_new} disabled={!!saving}
                             onSave={(n) => save("acquisition_daily_new", n)} label="Most new creators in a day" />
            </SettingRow>
          </Card>
        </>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {ACQUISITION_VIEWS.map((v) => (
            <Btn key={v.value} size="sm" variant={v.value === view ? "solid" : "secondary"}
                 onClick={() => { setView(v.value); setOffset(0); }}>{v.label}</Btn>
          ))}
        </div>
        <Btn size="sm" variant="secondary" style={{ marginLeft: "auto" }} onClick={() => { loadSummary(); loadList(); }} disabled={loading}>Refresh</Btn>
      </div>

      {!loading && <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 10 }}>{current.count(total)}</div>}
      {loading && rows.length === 0 && <Card style={{ padding: 20 }}><Skeleton width="100%" height={90} /></Card>}
      {!loading && rows.length === 0 && <Card style={{ padding: 20, color: t.textMuted, fontSize: 13 }}>{current.empty}</Card>}
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {rows.map((c) => (
          <CandidateCard key={c.id} c={c} view={view} onSend={send} onReject={reject} busy={busy === c.id ? c.id : busy} />
        ))}
      </div>

      {total > PAGE && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, fontSize: 12, color: t.textMuted }}>
          <span>{`${offset + 1}–${Math.min(offset + PAGE, total)} of ${total}`}</span>
          <div style={{ display: "flex", gap: 6 }}>
            <Btn size="sm" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Btn>
            <Btn size="sm" variant="secondary" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</Btn>
          </div>
        </div>
      )}
      {dialog}
    </div>
  );
}
