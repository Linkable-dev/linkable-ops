// Strategic partners: pillar 1 of the creator acquisition plan.
//
// Creator educators, coaches and community owners in the UK and the US are
// found, read and scored (server/lib/strategic-partners.js), then written to
// from influencer@ with four emails over 21 days offering three months of
// Pitch Pro. A yes gets a private invitation link. This page shows the
// people, the goals, and the two switches that let it run by itself.

import { useCallback, useEffect, useState } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { useDbTarget } from "../contexts/DbTargetContext";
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
import { PARTNER_VIEWS, SEGMENT_LABELS, partnerProgress, partnerOutreach, scoreLine, weekLine } from "../components/gtm/strategicPartners.js";

const PAGE = 10;

const HELP = [
  ["Who", "People who teach, coach or lead other creators, in the UK and the US: 500 in all, half in each country, in five kinds (educators 150, coaches 100, community owners 100, creator economy content 100, courses and resources 50)."],
  ["Find and qualify", "Every hour of the working day: one search with the plan’s keywords, then each new profile is read and scored out of 100 (audience 35, authority 25, fit with pitching 20, engagement 10, reach 10). 80 or more qualifies; 90 or more goes first. This spends provider credits, up to the daily number."],
  ["To write to", "Qualified people wait here, best score first, until you press Send or until “Write to them automatically” is on."],
  ["The weeks", "50 new people in week 1, then 75, 100, 125 and 150. A week that falls short is caught up later. What is left for the week is shared over its remaining working days."],
  ["The emails", "Four, on days 1, 5, 12 and 21, from The Linkable Team at influencer@. They offer three months of Pitch Pro with no strings attached and never mention the affiliate side. Emails 2 and 3 each carry three brands with a pitching idea, written the day before from the calls that are live. They stop at a reply, a sign up or an opt out."],
  ["A yes", "The reply carries a private invitation link: theirs alone, valid for 24 hours, and only for the address we wrote to. If the app can’t make the link, the reply waits for you in Outreach and you can make one here."],
  ["After", "The app gives three months of Pitch Pro and follows up; the video and the 50% commission are offered there, about five days in. They show under Pitch → Partners → Invited."],
  ["Not counted yet", "Two of the plan’s targets have nothing to count them with: permanent link placements (75), and brand trials and paying brands that came from these pitches (100 and 30)."],
];

function Progress({ label, value, goal }) {
  const { theme: t } = useTheme();
  const p = partnerProgress(value, goal);
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: t.textMuted }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, marginTop: 2 }}>
        {p.value}<span style={{ fontSize: 13, fontWeight: 400, color: t.textMuted }}>{` of ${p.goal}`}</span>
      </div>
      <div style={{ height: 6, borderRadius: 999, background: t.border, marginTop: 8, overflow: "hidden" }}>
        <div style={{ width: `${p.percent}%`, height: "100%", background: t.success }} />
      </div>
    </div>
  );
}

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

function CandidateCard({ c, view, onSend, onReject, busy }) {
  const { theme: t } = useTheme();
  const out = partnerOutreach(c.outreach);
  return (
    <Card style={{ padding: 20 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{c.full_name || `@${c.handle}`}</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>
            {[`@${c.handle}`, c.country, c.followers ? `${Number(c.followers).toLocaleString("en-GB")} followers` : "", c.email].filter(Boolean).join(" · ")}
          </div>
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: 6, alignItems: "center" }}>
          {out && <Tag color={out.color}>{out.label}</Tag>}
          <Btn size="sm" variant="secondary" href={`https://www.instagram.com/${c.handle}/`} target="_blank">Open Instagram</Btn>
        </div>
      </div>
      {c.biography && <div style={{ fontSize: 13, lineHeight: 1.55, whiteSpace: "pre-wrap", marginTop: 12 }}>{c.biography}</div>}
      {c.scores && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
          {c.score >= 90 && <Tag color="#16A34A">High priority</Tag>}
          {c.segment && <Tag color="#2563EB">{SEGMENT_LABELS[c.segment] || c.segment}</Tag>}
          <span style={{ fontSize: 12, color: t.textMuted }}>{scoreLine(c.scores, c.score)}</span>
        </div>
      )}
      {c.reason && <div style={{ fontSize: 13, marginTop: 6, color: t.textMid }}>{c.reason}</div>}
      {c.skip_reason && <div style={{ fontSize: 13, marginTop: 6, color: t.textMid }}>{c.skip_reason}</div>}
      {c.topic && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.4, textTransform: "uppercase", color: t.textMuted, marginBottom: 6 }}>First email opens with</div>
          <div style={{ fontSize: 13, lineHeight: 1.55 }}>{`We came across your content on ${c.topic} and really liked how you're helping creators secure more brand partnerships.`}</div>
        </div>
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

function InviteByHand({ where }) {
  const { theme: t } = useTheme();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(null);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);

  const make = async () => {
    setBusy(true); setError(null); setMade(null); setCopied(false);
    try { setMade(await api.makePartnerInvite(email.trim(), name.trim())); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(made.url); setCopied(true); } catch { setCopied(false); }
  };

  return (
    <Card style={{ padding: 20, marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>Make an invitation link</div>
        <HelpTip title="Invitation link">
          <HelpList items={[
            ["What", "A private link that gives one person three months of Pitch Pro. It works once and for 24 hours."],
            ["When", "For a yes you answer yourself, or someone you invite outside these emails."],
            ["Where", `It is made on ${where}, the database picked in the header.`],
            ["Again", "A new link for the same address replaces the old one."],
          ]} />
        </HelpTip>
      </div>
      <div style={{ fontSize: 12, color: t.textMid, marginBottom: 12 }}>You send it yourself. Nothing is emailed from here.</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ flex: "2 1 240px" }}><Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Their email address" aria-label="Email address" /></div>
        <div style={{ flex: "1 1 140px" }}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="First name (optional)" aria-label="First name" /></div>
        <Btn onClick={make} loading={busy} disabled={!email.trim()}>Make link</Btn>
      </div>
      {error && <div style={{ marginTop: 12 }}><Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner></div>}
      {made && (
        <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ fontSize: 13, wordBreak: "break-all", flex: "1 1 300px" }}>{made.url}</div>
          <Btn size="sm" variant="secondary" onClick={copy}>{copied ? "Copied" : "Copy link"}</Btn>
          {made.expires_at && <span style={{ fontSize: 12, color: t.textMuted }}>{`Works until ${friendlyDate(made.expires_at)}`}</span>}
        </div>
      )}
    </Card>
  );
}

export default function StrategicPartnersPage() {
  const { theme: t } = useTheme();
  const { target } = useDbTarget();
  const { ask, dialog } = useConfirm();
  const where = target === "dev" ? "dev" : "production";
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

  const loadSummary = useCallback(async () => {
    try { setData(await api.getStrategicPartners()); } catch (e) { setError(e.message); }
  }, []);
  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.getStrategicPartnerCandidates({ view, limit: PAGE, offset });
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
      const settings = await api.saveStrategicPartnerSetting(key, value);
      setData((d) => (d ? { ...d, settings } : d));
    } catch (e) { setError(e.message); }
    finally { setSaving(""); }
  };

  const flip = async (key, on) => {
    const text = {
      partner_pipeline: {
        title: on ? "Start finding and qualifying partners?" : "Stop finding partners?",
        body: on
          ? `Every hour of the working day it searches, reads and scores new people. It spends provider credits, up to ${data.settings.partner_daily_credits} a day. Nobody is written to by this switch.`
          : "No more searches and no more credits spent. The people already found stay here.",
      },
      partner_auto_send: {
        title: on ? "Write to qualified people automatically?" : "Stop writing automatically?",
        body: on
          ? `Qualified people get the first email from influencer@ without waiting for your Send: the week’s number (50, 75, 100, 125, 150), never more than ${data.settings.partner_daily_new} in a day or ${data.goals.reached} in all.`
          : "Qualified people wait for your Send again. Emails already started carry on.",
      },
    }[key];
    const ok = await ask({ ...text, confirmLabel: on ? "Turn on" : "Turn off", danger: !on });
    if (ok) save(key, on);
  };

  const send = async (c) => {
    const ok = await ask({
      title: `Write to ${c.full_name || `@${c.handle}`}?`,
      body: `The first of four emails goes to ${c.email} from The Linkable Team (influencer@) in the next sending round. It offers three months of Pitch Pro.`,
      confirmLabel: "Send",
    });
    if (!ok) return;
    setBusy(c.id); setError(null);
    try {
      const res = await api.sendStrategicPartnerCandidates([c.id]);
      setNotice(res.enrolled ? `${c.full_name || `@${c.handle}`} gets the first email in the next sending round.`
        : res.full ? "This week’s number for today is reached. Send again on the next working day."
        : `${c.full_name || `@${c.handle}`} was left out. See Left out for why.`);
      if (rows.length === 1 && offset > 0) setOffset(Math.max(0, offset - PAGE)); else loadList();
      loadSummary();
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const reject = async (c) => {
    setBusy(`r:${c.id}`); setError(null);
    try {
      await api.rejectStrategicPartnerCandidate(c.id);
      if (rows.length === 1 && offset > 0) setOffset(Math.max(0, offset - PAGE)); else loadList();
      loadSummary();
    } catch (e) { setError(e.message); loadList(); }
    finally { setBusy(""); }
  };

  const runNow = async () => {
    setBusy("run"); setError(null);
    try {
      const r = await api.runStrategicPartners();
      const parts = [
        r.find?.found != null && `${r.find.found} found`,
        r.enrich?.looked != null && `${r.enrich.looked} profiles read`,
        r.brands?.written ? `brands written for ${r.brands.written} emails` : "",
        r.qualify?.read != null && `${r.qualify.qualified} of ${r.qualify.read} qualified`,
        r.enrol?.enrolled != null && `${r.enrol.enrolled} handed to the sender`,
      ].filter(Boolean);
      const stopped = r.find?.error || r.enrich?.error || r.qualify?.error || r.enrol?.error || r.enrich?.stopped;
      setNotice(`${parts.join(", ") || "Nothing new this time"}. ${Number(r.credits_today || 0).toFixed(2)} credits used today.${stopped ? " One step stopped early and will carry on at the next run." : ""}`);
      loadSummary(); loadList();
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const current = PARTNER_VIEWS.find((v) => v.value === view) || PARTNER_VIEWS[0];
  const f = data?.funnel;
  const s = data?.settings;
  const p = data?.partners;

  return (
    <div>
      <div style={{ marginBottom: 16, display: "flex", alignItems: "flex-start", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: t.text, margin: 0 }}>Strategic partners</h1>
          <p style={{ fontSize: 13, color: t.textMuted, margin: "4px 0 0", maxWidth: 760 }}>
            People who teach or lead other creators, offered three months of Pitch Pro with no strings attached.
            The plan: write to 500 over five weeks and measure for eight.
          </p>
        </div>
        <HelpTip title="Strategic partners"><HelpList items={HELP} /></HelpTip>
      </div>

      {notice && <Banner onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}

      {!data ? (
        <Card style={{ padding: 20, marginBottom: 16 }}><Skeleton width="100%" height={70} /></Card>
      ) : (
        <>
          <Card style={{ padding: 20, marginBottom: 16 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 20 }}>
              <Progress label="People written to" value={f.reached} goal={data.goals.reached} />
              <Progress label="Pitch Pro started" value={p?.activations} goal={data.goals.activations} />
              <Progress label="Partners who pitched this month" value={p?.activePartners} goal={data.goals.activePartners} />
              <Progress label="Partners with a video live" value={p?.publishing} goal={data.goals.publishing} />
              <Progress label="Creators they referred" value={p?.referred} goal={data.goals.referred} />
              <Progress label="Referred creators who pay" value={p?.payingReferred} goal={data.goals.payingReferred} />
              <Progress label="Pitches in the last 30 days" value={p?.monthlyPitches} goal={data.goals.monthlyPitches} />
            </div>
            <div style={{ fontSize: 13, marginTop: 16 }}>{weekLine(data.week, f.enrolled)}</div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 8, lineHeight: 1.6 }}>
              {`${f.found} found · ${f.with_email} with an address · ${f.qualified} waiting for a Send · ${f.enrolled} handed to the sender · ${f.replied} replied · ${f.interested} said yes · ${f.signed_up} signed up · ${f.opted_out} asked us to stop`}
              {p ? ` · ${p.invited} invitation links made · ${p.partnerPitches} pitches by partners and ${p.referredPitches} by the creators they referred` : ""}
            </div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 6, lineHeight: 1.6 }}>
              {[...data.segments.map((x) => `${x.label} ${x.enrolled} of ${x.share}`), ...data.countries.map((x) => `${x.key} ${x.enrolled} of ${x.share}`)].join(" · ")}
            </div>
            {data.partnersError && <div style={{ fontSize: 12, color: t.warning, marginTop: 8 }}>{data.partnersError}</div>}
          </Card>

          <Card style={{ padding: "6px 20px", marginBottom: 16 }}>
            <SettingRow title="Find and qualify partners"
                        about={`Searches, reads and scores new people every hour of the working day. Spends provider credits: ${Number(data.credits_today || 0).toFixed(2)} of ${s.partner_daily_credits} used today.`}>
              <Btn size="sm" variant="secondary" onClick={runNow} loading={busy === "run"} disabled={!s.partner_pipeline || (!!busy && busy !== "run")}>Run now</Btn>
              <Toggle checked={s.partner_pipeline} disabled={saving === "partner_pipeline"} onChange={(on) => flip("partner_pipeline", on)}
                      label={`Find and qualify partners: ${s.partner_pipeline ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Write to them automatically"
                        about="Qualified people get the first email without waiting for your Send. Off: each one waits for you below.">
              <Toggle checked={s.partner_auto_send} disabled={saving === "partner_auto_send"} onChange={(on) => flip("partner_auto_send", on)}
                      label={`Write to them automatically: ${s.partner_auto_send ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Credits a day" about={`The most the search and the profile reads may spend in a day. A search of 50 people costs half a credit, a profile 0.2. Up to ${data.limits.partner_daily_credits}.`}>
              <NumberSetting value={s.partner_daily_credits} max={data.limits.partner_daily_credits} disabled={!!saving}
                             onSave={(n) => save("partner_daily_credits", n)} label="Credits a day" />
            </SettingRow>
            <SettingRow last title="Most new people in a day" about={`A ceiling on top of the week’s number. The creator mailbox’s own daily limit still applies, and it is shared with the other creator emails. Up to ${data.limits.partner_daily_new}.`}>
              <NumberSetting value={s.partner_daily_new} max={data.limits.partner_daily_new} disabled={!!saving}
                             onSave={(n) => save("partner_daily_new", n)} label="Most new people in a day" />
            </SettingRow>
          </Card>
        </>
      )}

      <InviteByHand where={where} />

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {PARTNER_VIEWS.map((v) => (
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
          <CandidateCard key={c.id} c={c} view={view} onSend={send} onReject={reject}
                         busy={busy === c.id ? c.id : busy} />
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
