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
import {
  PARTNER_VIEWS, SEGMENT_LABELS, SENTIMENT_TAGS, partnerProgress, partnerOutreach, scoreLine, weekLine,
  profileLink, audienceWords, costLine, platformLine,
} from "../components/gtm/strategicPartners.js";

const PAGE = 10;

const HELP = [
  ["Who", "People who teach, coach or lead other creators, in the UK and the US: 500 in all, half in each country, in five kinds (educators 150, coaches 100, community owners 100, creator economy content 100, courses and resources 50)."],
  ["Where they are found", "On the web: through the working day Claude searches for creator communities, courses, newsletters, coaches and podcasts; we then read their own site for a published address and have it checked. An address on their own domain is kept even when the checker cannot tell; with no address on the site, a named person is tried at firstname@ their domain and kept only if the checker confirms it. Instagram, TikTok and YouTube are searched with the plan’s keywords only while that switch is on."],
  ["Find and qualify", "Every hour of the working day: one search with the plan’s keywords, then each new profile is read and scored out of 100 (audience 35, authority 25, fit with pitching 20, engagement 10, reach 10). 80 or more qualifies; 90 or more goes first. A community, course or newsletter found on the web has no engagement to score and shows little about its audience, so it is scored on the other four and qualifies from 70. This spends provider credits, up to the daily number."],
  ["To write to", "Qualified people wait here, best score first, until you press Send or until “Write to them automatically” is on."],
  ["The weeks", "50 new people in week 1, then 75, 100, 125 and 150. A week that falls short is caught up later. What is left for the week is shared over its remaining working days."],
  ["Sending pace", "Partner emails leave from influencer@ in rounds of their own (10:10, 12:10, 14:10 and 16:10 UTC), with their own numbers: up to 40 new people and 140 emails a day, so weeks 4 and 5 of the plan fit without using the other creator emails’ allowance. Bounces and spam reports are still counted for the whole mailbox, and all sending pauses itself if they climb."],
  ["The emails", "Four, on days 1, 5, 12 and 21, from The Linkable Team at influencer@. They offer three months of Pitch Pro with no strings attached and never mention the affiliate side. Emails 2 and 3 each carry three brands with a pitching idea, written the day before from the calls that are live. They stop at a reply, a sign up or an opt out."],
  ["A yes", "The reply carries a private invitation link: theirs alone, valid for 24 hours, and only for the address we wrote to. If the app can’t make the link, the reply waits for you in Outreach and you can make one here."],
  ["After", "The app gives three months of Pitch Pro and follows up; the video and the 50% commission are offered there, about five days in. They show under Pitch → Partners → Invited."],
  ["Link placements", "For every partner who started, we look at the pages we know (the links in their bio, their site) every three days and at their social profile once a month (0.2 credits), for their link. A partner counts while the link was there at the last look. Add a page yourself below when you know of one, such as a video description or a newsletter."],
  ["Brands from these pitches", "Brands that opened an account from a pitch sent by a partner or by a creator a partner referred. A trial is counted when the brand has started a plan; paying when the plan is past its trial."],
  ["Feedback", "About ten days in, partners who have pitched are asked how it is going. Each answer is kept below, sorted by what it is about, and passed on to influencer@."],
  ["Cost", "Provider credits at the rate on the Costs page, plus what Claude cost, divided by the people written to and by the partners who started. The address checker is a flat plan and is not included."],
  ["Asking us to stop", "A no to these emails also goes on the app’s own list, so the app never emails that address either. Someone already on the app’s list is never written to."],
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
            {[profileLink(c).name, c.country, audienceWords(c), c.email].filter(Boolean).join(" · ")}
          </div>
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: 6, alignItems: "center" }}>
          {out && <Tag color={out.color}>{out.label}</Tag>}
          <Btn size="sm" variant="secondary" href={profileLink(c).href} target="_blank">{profileLink(c).label}</Btn>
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

function Pager({ offset, total, size, onChange }) {
  const { theme: t } = useTheme();
  if (total <= size) return null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, fontSize: 12, color: t.textMuted }}>
      <span>{`${offset + 1}–${Math.min(offset + size, total)} of ${total}`}</span>
      <div style={{ display: "flex", gap: 6 }}>
        <Btn size="sm" variant="secondary" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - size))}>Previous</Btn>
        <Btn size="sm" variant="secondary" disabled={offset + size >= total} onClick={() => onChange(offset + size)}>Next</Btn>
      </div>
    </div>
  );
}

const SMALL = 5;

function Placements({ numbers }) {
  const { theme: t } = useTheme();
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [email, setEmail] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await api.getPartnerPlacements({ limit: SMALL, offset });
      setRows(r.items || []); setTotal(r.total || 0);
    } catch (e) { setError(e.message); }
  }, [offset]);
  useEffect(() => { load(); }, [load]);

  const add = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      await api.addPartnerPlacementPage(email.trim(), url.trim());
      setNotice("Added. It is looked at within the hour, then every three days.");
      setUrl("");
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Card style={{ padding: 20, marginBottom: 16 }}>
      <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>Where partners put their link</div>
      <div style={{ fontSize: 12, color: t.textMid, marginBottom: 12 }}>
        {numbers
          ? `${numbers.partners} ${numbers.partners === 1 ? "partner has" : "partners have"} their link on ${numbers.pages} ${numbers.pages === 1 ? "page" : "pages"} at the last look. Pages are being watched for ${numbers.watched} ${numbers.watched === 1 ? "partner" : "partners"}.`
          : "The pages could not be read just now."}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ flex: "1 1 200px" }}><Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="The partner’s email address" aria-label="Partner email address" /></div>
        <div style={{ flex: "2 1 280px" }}><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https:// the page their link is on" aria-label="Page address" /></div>
        <Btn onClick={add} loading={busy} disabled={!email.trim() || !url.trim()}>Watch this page</Btn>
      </div>
      {notice && <div style={{ marginTop: 12 }}><Banner onDismiss={() => setNotice(null)}>{notice}</Banner></div>}
      {error && <div style={{ marginTop: 12 }}><Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner></div>}
      {rows.map((r) => (
        <div key={r.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", padding: "10px 0", borderTop: `1px solid ${t.border}`, marginTop: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, wordBreak: "break-all" }}>{r.url}</div>
            <div style={{ fontSize: 12, color: t.textMuted }}>{`${r.email || ""} · first seen ${friendlyDate(r.first_seen_at)} · last seen ${friendlyDate(r.last_seen_at)}`}</div>
          </div>
          <Tag color={r.there ? "#16A34A" : "#6B7280"}>{r.there ? "Link is there" : "Link has gone"}</Tag>
          <Btn size="sm" variant="secondary" href={r.url} target="_blank">Open page</Btn>
        </div>
      ))}
      <Pager offset={offset} total={total} size={SMALL} onChange={setOffset} />
    </Card>
  );
}

function Feedback() {
  const { theme: t } = useTheme();
  const [data, setData] = useState(null);
  const [category, setCategory] = useState("");
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    api.getPartnerFeedback({ category, limit: SMALL, offset })
      .then((r) => { if (live) setData(r); })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [category, offset]);

  const label = (key) => data?.categories.find((c) => c.key === key)?.label || "Not sorted yet";
  return (
    <Card style={{ padding: 20, marginBottom: 16 }}>
      <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>What partners tell us</div>
      <div style={{ fontSize: 12, color: t.textMid, marginBottom: 12 }}>
        {data ? `${data.answers} ${data.answers === 1 ? "answer" : "answers"} to “How is pitching going?”, sorted by what each is about.` : "Loading the answers."}
      </div>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {data && data.answers > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 4 }}>
          <Btn size="sm" variant={category === "" ? "solid" : "secondary"} onClick={() => { setCategory(""); setOffset(0); }}>{`All ${data.answers}`}</Btn>
          {data.categories.filter((c) => c.total > 0).map((c) => (
            <Btn key={c.key} size="sm" variant={category === c.key ? "solid" : "secondary"}
                 onClick={() => { setCategory(c.key); setOffset(0); }}>{`${c.label} ${c.total}`}</Btn>
          ))}
        </div>
      )}
      {data && data.answers === 0 && <div style={{ fontSize: 13, color: t.textMuted }}>No answers yet. Partners are asked about ten days after they start pitching.</div>}
      {(data?.items || []).map((r) => (
        <div key={r.id} style={{ padding: "12px 0", borderTop: `1px solid ${t.border}`, marginTop: 12 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <Tag color="#2563EB">{label(r.category)}</Tag>
            {SENTIMENT_TAGS[r.sentiment] && <Tag color={SENTIMENT_TAGS[r.sentiment].color}>{SENTIMENT_TAGS[r.sentiment].label}</Tag>}
            <span style={{ fontSize: 12, color: t.textMuted }}>{`${r.email} · ${friendlyDate(r.received_at)}`}</span>
          </div>
          {r.summary && <div style={{ fontSize: 13, fontWeight: 600, marginTop: 8 }}>{r.summary}</div>}
          <div style={{ fontSize: 13, lineHeight: 1.55, whiteSpace: "pre-wrap", marginTop: 6, color: t.textMid }}>{r.text}</div>
        </div>
      ))}
      {data && <Pager offset={offset} total={data.total} size={SMALL} onChange={setOffset} />}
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
      partner_web_research: {
        title: on ? "Search the web for partners too?" : "Stop searching the web?",
        body: on
          ? "Through the working day Claude searches the web, each time for one kind of person in one country, while fewer than 40 people wait to be read: up to 28 looks a day at about 30 cents each. We read their site ourselves for an address. Nobody is written to by this switch."
          : "No more web searches. The people already found stay here.",
      },
      partner_social_search: {
        title: on ? "Search Instagram, TikTok and YouTube too?" : "Stop searching Instagram, TikTok and YouTube?",
        body: on
          ? `Every hour the provider is searched with the plan’s keywords and each new profile is read. It spends provider credits, up to ${data.settings.partner_daily_credits} a day. On its first day this search found nobody who teaches creators.`
          : "No more provider searches and no more credits spent. People found on the web are still read and scored.",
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
              <Progress label="Partners with their link placed" value={data.placements?.partners} goal={data.goals.placements} />
              <Progress label="Brand trials from these pitches" value={p?.brandTrials} goal={data.goals.brandTrials} />
              <Progress label="Paying brands from these pitches" value={p?.payingBrands} goal={data.goals.payingBrands} />
            </div>
            <div style={{ fontSize: 13, marginTop: 16 }}>{weekLine(data.week, f.enrolled)}</div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 8, lineHeight: 1.6 }}>
              {`${f.found} found · ${f.with_email} with an address · ${f.qualified} waiting for a Send · ${f.enrolled} handed to the sender · ${f.replied} replied · ${f.interested} said yes · ${f.signed_up} signed up · ${f.opted_out} asked us to stop`}
              {p ? ` · ${p.invited} invitation links made · ${p.partnerPitches} pitches by partners and ${p.referredPitches} by the creators they referred` : ""}
            </div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 6, lineHeight: 1.6 }}>
              {[...data.segments.map((x) => `${x.label} ${x.enrolled} of ${x.share}`), ...data.countries.map((x) => `${x.key} ${x.enrolled} of ${x.share}`)].join(" · ")}
            </div>
            {platformLine(data.by_platform) && (
              <div style={{ fontSize: 12, color: t.textMuted, marginTop: 6, lineHeight: 1.6 }}>{platformLine(data.by_platform)}</div>
            )}
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 6, lineHeight: 1.6 }}>{costLine(data.cost)}</div>
            {data.partnersError && <div style={{ fontSize: 12, color: t.warning, marginTop: 8 }}>{data.partnersError}</div>}
          </Card>

          <Card style={{ padding: "6px 20px", marginBottom: 16 }}>
            <SettingRow title="Find and qualify partners"
                        about="Reads and scores the people found, every hour of the working day. Off: nothing is scored and nobody new is written to.">
              <Btn size="sm" variant="secondary" onClick={runNow} loading={busy === "run"} disabled={!s.partner_pipeline || (!!busy && busy !== "run")}>Run now</Btn>
              <Toggle checked={s.partner_pipeline} disabled={saving === "partner_pipeline"} onChange={(on) => flip("partner_pipeline", on)}
                      label={`Find and qualify partners: ${s.partner_pipeline ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Search the web too"
                        about="Where partners are found. Through the working day Claude searches the web for creator communities, courses, newsletters, coaches and podcasts: up to 28 looks a day, about 30 cents each. Needs “Find and qualify partners” on for them to be scored.">
              <Toggle checked={!!s.partner_web_research} disabled={saving === "partner_web_research"} onChange={(on) => flip("partner_web_research", on)}
                      label={`Search the web too: ${s.partner_web_research ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Search Instagram, TikTok and YouTube"
                        about={`The provider’s search with the plan’s keywords. Spends provider credits: ${Number(data.credits_today || 0).toFixed(2)} of ${s.partner_daily_credits} used today. Off since 17 December: it found nobody who teaches creators.`}>
              <Toggle checked={!!s.partner_social_search} disabled={saving === "partner_social_search"} onChange={(on) => flip("partner_social_search", on)}
                      label={`Search Instagram, TikTok and YouTube: ${s.partner_social_search ? "on" : "off"}`} />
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
            <SettingRow last title="Most new people in a day" about={`A ceiling on top of the week’s number. Partner emails have their own rounds and numbers at influencer@, apart from the other creator emails. Up to ${data.limits.partner_daily_new}.`}>
              <NumberSetting value={s.partner_daily_new} max={data.limits.partner_daily_new} disabled={!!saving}
                             onSave={(n) => save("partner_daily_new", n)} label="Most new people in a day" />
            </SettingRow>
          </Card>
        </>
      )}

      <InviteByHand where={where} />
      <Placements numbers={data?.placements} />
      <Feedback />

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
