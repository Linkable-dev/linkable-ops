// The weekly Brand Newsletter ("Brand Newsletter: Campaign Brief", 15 Dec 2026).
//
// One email to brands every Thursday, made from what the website published
// that week (server/lib/brand-newsletter.js). This page is where a person
// reads Thursday's edition, changes it and approves it; where the product
// updates behind "What's new" are written; and where the list of readers and
// the brief's numbers are.

import { useCallback, useEffect, useState } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { api, friendlyDate } from "../lib/api";
import { Card } from "../components/ui/Card";
import { Btn } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Select } from "../components/ui/Select";
import { Tag } from "../components/ui/Tag";
import { Toggle } from "../components/ui/Toggle";
import { Skeleton } from "../components/ui/Skeleton";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { HelpList, HelpTip } from "../components/gtm/QueueParts";
import { Banner } from "../components/pitch/PitchParts";
import {
  STAGE_LABELS, SOURCE_LABELS, SUBSCRIBER_STATUS_LABELS, SUBSCRIBER_STATUS_COLORS, EDITION_STATUS_LABELS, NUMBER_COLUMNS,
  editionStatusLine, editionActions, formOf, bodyOf, formChanged, formProblem, countLine, count, signed, prepareLine,
  dayWords, sourceLine,
} from "../components/gtm/brandNewsletter.js";

const HELP = [
  ["What it is", "One email a week to brands, every Thursday, about two minutes to read. It carries two or three of the week’s blog articles for brands and, when there are any, what is new at Linkable. Nothing else is written for it."],
  ["Who gets it", "Brands that finished one of our outreach email sequences, brands registered on Linkable, and people who signed up on the website. One row per address. Anyone who unsubscribed, bounced or marked us as spam never gets it again."],
  ["Who is left out each week", "Anyone still in the middle of an outreach sequence, anyone on our do-not-write list, and any brand that turned product news off in the app. They are looked at again the next week."],
  ["Tuesday", "At 08:10 UTC the list is brought up to date and the edition is written from the articles and updates published since the last one. With nothing published, the week is skipped: old articles are never reused."],
  ["Your part", "Read the draft, change any text, take out what does not fit, send yourself a test, then approve it. Nothing is sent without an approval. Changing an approved edition takes the approval back."],
  ["Thursday", "From 09:00 UTC the approved edition goes out in batches every five minutes. Each reader gets the two closing buttons for where they are with us: not registered, no campaign yet, free plan, paying, or former customer."],
  ["If something goes wrong", "If more than 4 in 100 bounce, or three people mark an edition as spam, the newsletter switches itself off and says why here. It also waits whenever all our sending is paused."],
  ["Stopped opening", "Someone who opens none of a number of editions in a row stops getting it. Opens are counted by a picture the mail program may not load, so the open rate shows a direction, not an exact number."],
  ["The numbers", "Registrations, campaigns launched and paid conversions are brands that clicked a link in an edition, or signed up with its tag, and did so after it went out."],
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

function Stat({ label, value, note }) {
  const { theme: t } = useTheme();
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: t.textMuted }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, marginTop: 2 }}>{value}</div>
      {note && <div style={{ fontSize: 12, color: t.textMuted, marginTop: 2 }}>{note}</div>}
    </div>
  );
}

function Field({ label, value, onChange, max, multiline, disabled }) {
  const { theme: t } = useTheme();
  const over = String(value || "").trim().length > max;
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: t.textMuted, marginBottom: 4 }}>
        <span style={{ fontWeight: 600, color: t.textMid }}>{label}</span>
        <span style={{ color: over ? t.danger : t.textMuted }}>{countLine(value, max)}</span>
      </div>
      <Input value={value} onChange={(e) => onChange(e.target.value)} multiline={multiline} rows={2} disabled={disabled} aria-label={label} />
    </div>
  );
}

function SectionTitle({ children, right }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" }}>
      <div style={{ fontSize: 15, fontWeight: 600 }}>{children}</div>
      {right && <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>{right}</div>}
    </div>
  );
}

function UpdateForm({ value, onChange, onSave, onCancel, busy }) {
  return (
    <div style={{ marginTop: 10 }}>
      <Field label="Title" value={value.title} onChange={(v) => onChange({ ...value, title: v })} max={80} />
      <Field label="What changed, in one or two sentences" value={value.summary} onChange={(v) => onChange({ ...value, summary: v })} max={400} multiline />
      <Field label="Link (a page on linkable.link)" value={value.url} onChange={(v) => onChange({ ...value, url: v })} max={300} />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <Btn variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Btn>
        <Btn onClick={onSave} loading={busy} disabled={!value.title.trim()}>Save</Btn>
      </div>
    </div>
  );
}

const NEW_UPDATE = { id: null, title: "", summary: "", url: "https://www.linkable.link/whats-new" };

export default function BrandNewsletterPage() {
  const { theme: t } = useTheme();
  const { ask, dialog } = useConfirm();
  const [data, setData] = useState(null);
  const [as, setAs] = useState("unregistered");
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState("");
  const [saving, setSaving] = useState("");
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const [updates, setUpdates] = useState(null);
  const [editing, setEditing] = useState(null);

  const [people, setPeople] = useState({ items: [], total: 0, page: 1, page_size: 50 });
  const [peopleLoading, setPeopleLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("subscribed");
  const [source, setSource] = useState("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");

  const load = useCallback(async (stage, { keepForm = false } = {}) => {
    try {
      const got = await api.getBrandNewsletter(stage);
      setData(got);
      if (!keepForm) setForm(formOf(got.edition));
    } catch (e) { setError(e.message); }
  }, []);
  const loadUpdates = useCallback(async () => {
    try { setUpdates((await api.getProductUpdates()).items || []); } catch (e) { setError(e.message); }
  }, []);
  const loadPeople = useCallback(async () => {
    setPeopleLoading(true);
    try { setPeople(await api.getBrandNewsletterSubscribers({ page, status, source, q })); } catch (e) { setError(e.message); }
    finally { setPeopleLoading(false); }
  }, [page, status, source, q]);

  useEffect(() => { load("unregistered"); loadUpdates(); }, [load, loadUpdates]);
  useEffect(() => { loadPeople(); }, [loadPeople]);

  const s = data?.settings;
  const edition = data?.edition || null;
  const limits = data?.text_limits || {};
  const can = editionActions(edition, { today: data?.today });
  const changed = !!edition && !!form && formChanged(form, edition);
  const problem = form && edition ? formProblem(form, limits) : "";

  const saveSetting = async (key, value) => {
    setSaving(key); setError(null);
    try {
      const settings = await api.saveBrandNewsletterSetting(key, value);
      setData((d) => (d ? { ...d, settings } : d));
    } catch (e) { setError(e.message); }
    finally { setSaving(""); }
  };

  const flip = async (on) => {
    const ok = await ask(on
      ? {
        title: "Turn the brand newsletter on?",
        body: `Every Tuesday morning an edition is written for Thursday and waits here for an approval. An approved edition goes out on Thursday from 09:00 UTC to the ${count(data.audience.by_status.subscribed || 0)} people on the list. Nothing is sent without an approval.`,
        confirmLabel: "Turn on",
      }
      : {
        title: "Turn the brand newsletter off?",
        body: "No edition is written and nothing is sent, even an approved edition, and one that is going out stops where it is. The list and the numbers stay.",
        confirmLabel: "Turn off", danger: true,
      });
    if (ok) saveSetting("brand_newsletter", on);
  };

  // One of the edition's buttons: do it, say what happened, read the page again.
  const act = async (key, fn, done) => {
    setBusy(key); setError(null);
    try {
      const res = await fn();
      if (done) setNotice(typeof done === "function" ? done(res) : done);
      await load(as);
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const save = () => act("save", () => api.saveBrandNewsletterEdition(edition.id, bodyOf(form)),
    (res) => (res.approval_taken_back ? "Saved. The approval was taken back, because the edition changed: approve it again when it is ready." : "Saved."));

  const approve = async () => {
    const ok = await ask({
      title: `Approve the edition for ${dayWords(edition.send_on)}?`,
      body: s.brand_newsletter
        ? `It goes out on ${dayWords(edition.send_on)} from 09:00 UTC to the ${count(data.audience.by_status.subscribed || 0)} people on the list, less anyone left out that week.`
        : "The newsletter is switched off, so it will not go out until you also turn the switch on.",
      confirmLabel: "Approve",
    });
    if (ok) act("approve", () => api.approveBrandNewsletterEdition(edition.id), "Approved.");
  };

  const skip = async () => {
    const ok = await ask({ title: "Skip this week?", body: "No newsletter goes out this Thursday. The articles stay available for a draft written later this week.", confirmLabel: "Skip this week", danger: true });
    if (ok) act("skip", () => api.skipBrandNewsletterEdition(edition.id), "Skipped. No newsletter goes out this week.");
  };

  const draftNow = async () => {
    if (edition && edition.status === "draft") {
      const ok = await ask({ title: "Write the draft again?", body: "The current draft and any changes you made to it are replaced by a new one, written from this week’s articles and updates.", confirmLabel: "Write it again", danger: true });
      if (!ok) return;
    }
    act("draft", () => api.draftBrandNewsletter(), prepareLine);
  };

  const test = () => act("test", () => api.testBrandNewsletterEdition(edition.id, as),
    (res) => `A test is on its way to ${res.sent_to}, as a reader who is “${(STAGE_LABELS[res.as] || res.as).toLowerCase()}” gets it. It shows the saved edition.`);

  const pickStage = (key) => { setAs(key); load(key, { keepForm: true }); };

  const saveUpdate = async (body, done) => {
    setBusy("update"); setError(null);
    try {
      await api.saveProductUpdate(body.id, body);
      setEditing(null);
      if (done) setNotice(done);
      await loadUpdates();
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const removeUpdate = async (u) => {
    const ok = await ask({ title: `Delete “${u.title}”?`, body: "It is taken off the list of product updates. An edition that already carries it keeps it.", confirmLabel: "Delete", danger: true });
    if (!ok) return;
    setBusy("update"); setError(null);
    try { await api.deleteProductUpdate(u.id); await loadUpdates(); } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const removePerson = async (p) => {
    const ok = await ask({ title: `Take ${p.email} off the list?`, body: "They get no more newsletters, and they are not added back by the weekly update or by the website’s form.", confirmLabel: "Remove", danger: true });
    if (!ok) return;
    setBusy(`p:${p.id}`); setError(null);
    try {
      await api.removeBrandNewsletterSubscriber(p.id);
      await loadPeople();
      load(as, { keepForm: true });
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const cell = { padding: "8px 10px", fontSize: 12, textAlign: "left", whiteSpace: "nowrap", borderTop: `1px solid ${t.border}` };
  const head = { ...cell, borderTop: "none", color: t.textMuted, fontWeight: 600 };
  const pages = Math.max(1, Math.ceil((people.total || 0) / (people.page_size || 50)));
  const n = data?.numbers;

  return (
    <div>
      <div style={{ marginBottom: 16, display: "flex", alignItems: "flex-start", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: t.text, margin: 0 }}>Brand newsletter</h1>
          <p style={{ fontSize: 13, color: t.textMuted, margin: "4px 0 0", maxWidth: 760 }}>
            One email to brands every Thursday: the week’s articles and what is new at Linkable. Written on Tuesday, approved by you, sent on Thursday.
          </p>
        </div>
        <HelpTip title="Brand newsletter"><HelpList items={HELP} /></HelpTip>
      </div>

      {notice && <Banner onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}

      {!data ? (
        <Card style={{ padding: 20, marginBottom: 16 }}><Skeleton width="100%" height={90} /></Card>
      ) : (
        <>
          {s.direct_send_paused && (
            <Banner tone="warning">All our sending is paused for the mailboxes’ health, so the newsletter waits too. See Outreach for why.</Banner>
          )}

          {/* 1. The switch */}
          <Card style={{ padding: "6px 20px", marginBottom: 16 }}>
            <SettingRow title="Brand newsletter"
                        about="On: an edition is written every Tuesday morning and, once a person approves it, sent on Thursday. Off: nothing is written and nothing is sent.">
              <Toggle checked={s.brand_newsletter} disabled={saving === "brand_newsletter"} onChange={flip}
                      label={`Brand newsletter: ${s.brand_newsletter ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Emails every five minutes"
                        about={`How many go out in one run on Thursday. Up to ${data.limits.brand_newsletter_batch}.`}>
              <NumberSetting value={s.brand_newsletter_batch} max={data.limits.brand_newsletter_batch} disabled={!!saving}
                             onSave={(v) => saveSetting("brand_newsletter_batch", v)} label="Emails every five minutes" />
            </SettingRow>
            <SettingRow last title="Stop after this many unopened editions"
                        about={`Someone who opens none of this many editions in a row stops getting the newsletter. Up to ${data.limits.brand_newsletter_disengaged_after}.`}>
              <NumberSetting value={s.brand_newsletter_disengaged_after} max={data.limits.brand_newsletter_disengaged_after} disabled={!!saving}
                             onSave={(v) => saveSetting("brand_newsletter_disengaged_after", v)} label="Stop after this many unopened editions" />
            </SettingRow>
          </Card>

          {/* 2. This Thursday's edition */}
          <Card style={{ padding: 20, marginBottom: 16 }}>
            <SectionTitle right={edition && <Tag color={edition.status === "approved" || edition.status === "sent" ? "#16A34A" : edition.status === "skipped" ? "#6B7280" : "#2563EB"}>{EDITION_STATUS_LABELS[edition.status] || edition.status}</Tag>}>
              {`This Thursday’s edition · ${dayWords(data.send_on)}`}
            </SectionTitle>
            <div style={{ fontSize: 13, color: t.textMid, lineHeight: 1.6 }}>
              {editionStatusLine(edition, { sendOn: data.send_on, today: data.today, switchOn: s.brand_newsletter })}
            </div>
            {edition?.note && edition.status !== "skipped" && (
              <div style={{ fontSize: 12, color: t.textMuted, marginTop: 6, lineHeight: 1.6 }}>{edition.note}</div>
            )}

            {edition && form && can.test && (
              <>
                <Field label="Subject line" value={form.subject} onChange={(v) => setForm({ ...form, subject: v })} max={limits.subject} disabled={!can.save} />
                <Field label="Preview line (shown next to the subject in an inbox)" value={form.preview} onChange={(v) => setForm({ ...form, preview: v })} max={limits.preview} disabled={!can.save} />
                <Field label="Introduction" value={form.intro} onChange={(v) => setForm({ ...form, intro: v })} max={limits.intro} multiline disabled={!can.save} />

                {form.articles.length > 0 && <div style={{ fontSize: 13, fontWeight: 600, marginTop: 20 }}>This week on the blog</div>}
                {form.articles.map((a, i) => (
                  <div key={a.slug} style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${t.border}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600 }}>{a.title}</div>
                      <Btn size="sm" variant="secondary" href={a.url} target="_blank">Open article</Btn>
                      {can.save && <Btn size="sm" variant="secondary" onClick={() => setForm({ ...form, articles: form.articles.filter((x) => x.slug !== a.slug) })}>Remove</Btn>}
                    </div>
                    <Field label="Summary" value={a.summary} max={limits.summary} disabled={!can.save}
                           onChange={(v) => setForm({ ...form, articles: form.articles.map((x, j) => (j === i ? { ...x, summary: v } : x)) })} />
                  </div>
                ))}

                {form.updates.length > 0 && <div style={{ fontSize: 13, fontWeight: 600, marginTop: 20 }}>What’s new at Linkable</div>}
                {form.updates.map((u, i) => (
                  <div key={u.id} style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${t.border}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600 }}>{u.title}</div>
                      {can.save && <Btn size="sm" variant="secondary" onClick={() => setForm({ ...form, updates: form.updates.filter((x) => x.id !== u.id) })}>Remove</Btn>}
                    </div>
                    <Field label="Summary" value={u.summary} max={limits.update} multiline disabled={!can.save}
                           onChange={(v) => setForm({ ...form, updates: form.updates.map((x, j) => (j === i ? { ...x, summary: v } : x)) })} />
                  </div>
                ))}
                {changed && problem && <div style={{ fontSize: 12, color: t.danger, marginTop: 12 }}>{problem}</div>}
              </>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18, flexWrap: "wrap" }}>
              {can.draft && <Btn variant="secondary" onClick={draftNow} loading={busy === "draft"} disabled={!!busy && busy !== "draft"}>Draft now</Btn>}
              {can.skip && <Btn variant="secondary" onClick={skip} loading={busy === "skip"} disabled={!!busy && busy !== "skip"}>Skip this week</Btn>}
              {can.test && <Btn variant="secondary" onClick={test} loading={busy === "test"} disabled={changed || (!!busy && busy !== "test")} title={changed ? "Save your changes first: a test shows the saved edition." : undefined}>Send me a test</Btn>}
              {can.save && <Btn variant="secondary" onClick={save} loading={busy === "save"} disabled={!changed || !!problem || (!!busy && busy !== "save")}>Save</Btn>}
              {can.unapprove && <Btn variant="secondary" onClick={() => act("unapprove", () => api.unapproveBrandNewsletterEdition(edition.id), "The approval was taken back. Nothing goes out until it is approved again.")} loading={busy === "unapprove"} disabled={!!busy && busy !== "unapprove"}>Take back approval</Btn>}
              {can.approve && <Btn onClick={approve} loading={busy === "approve"} disabled={changed || (!!busy && busy !== "approve")} title={changed ? "Save your changes first." : undefined}>Approve</Btn>}
            </div>

            {data.preview && (
              <div style={{ marginTop: 22, paddingTop: 16, borderTop: `1px solid ${t.border}` }}>
                <SectionTitle>The email, as each kind of reader gets it</SectionTitle>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
                  {data.stages.map((st) => (
                    <Btn key={st.key} size="sm" variant={st.key === as ? "solid" : "secondary"} onClick={() => pickStage(st.key)}>{st.label}</Btn>
                  ))}
                </div>
                <div style={{ fontSize: 12, color: t.textMuted, marginBottom: 8 }}>
                  {changed ? "This shows the saved edition. Save to see your changes here." : "Only the two buttons at the end change from one reader to the next."}
                </div>
                <iframe title="Newsletter preview" srcDoc={data.preview.html} sandbox=""
                        style={{ width: "100%", height: 720, border: `1px solid ${t.border}`, borderRadius: 12, background: "#F3F2EE" }} />
              </div>
            )}
          </Card>
        </>
      )}

      {/* 3. What's new */}
      <Card style={{ padding: 20, marginBottom: 16 }}>
        <SectionTitle right={!editing && <Btn size="sm" variant="secondary" onClick={() => setEditing({ ...NEW_UPDATE })}>Add an update</Btn>}>
          What’s new: product updates
        </SectionTitle>
        <div style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.6 }}>
          A published update goes into the next edition’s “What’s new at Linkable”, once. With none published that week, the section is left out.
        </div>
        {editing && !editing.id && <UpdateForm value={editing} onChange={setEditing} busy={busy === "update"} onCancel={() => setEditing(null)} onSave={() => saveUpdate(editing, "Saved as a draft. Publish it to put it in the next edition.")} />}
        {updates == null && <div style={{ marginTop: 12 }}><Skeleton width="100%" height={40} /></div>}
        {updates && updates.length === 0 && !editing && <div style={{ fontSize: 13, color: t.textMuted, marginTop: 12 }}>No product updates yet.</div>}
        {(updates || []).map((u) => (
          <div key={u.id} style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${t.border}` }}>
            {editing?.id === u.id ? (
              <UpdateForm value={editing} onChange={setEditing} busy={busy === "update"} onCancel={() => setEditing(null)} onSave={() => saveUpdate(editing)} />
            ) : (
              <div style={{ display: "flex", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {u.title} <Tag color={u.status === "published" ? "#16A34A" : "#6B7280"}>{u.status === "published" ? `Published ${u.published_on || ""}` : "Draft"}</Tag>
                  </div>
                  <div style={{ fontSize: 13, color: t.textMid, marginTop: 4, lineHeight: 1.5 }}>{u.summary}</div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <Btn size="sm" variant="secondary" disabled={!!busy} onClick={() => setEditing({ id: u.id, title: u.title, summary: u.summary || "", url: u.url })}>Edit</Btn>
                  {u.status === "published"
                    ? <Btn size="sm" variant="secondary" disabled={!!busy} onClick={() => saveUpdate({ id: u.id, status: "draft" })}>Unpublish</Btn>
                    : <Btn size="sm" disabled={!!busy} onClick={() => saveUpdate({ id: u.id, status: "published" }, "Published. It goes into the next edition that is written.")}>Publish</Btn>}
                  <Btn size="sm" variant="secondary" disabled={!!busy} onClick={() => removeUpdate(u)}>Delete</Btn>
                </div>
              </div>
            )}
          </div>
        ))}
      </Card>

      {/* 4. The audience */}
      <Card style={{ padding: 20, marginBottom: 16 }}>
        <SectionTitle>Audience</SectionTitle>
        {data && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 20, marginTop: 8 }}>
              <Stat label="Subscribed" value={count(data.audience.by_status.subscribed || 0)} />
              {data.stages.map((st) => <Stat key={st.key} label={st.label} value={count(data.audience.by_lifecycle[st.key] || 0)} />)}
            </div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 14, lineHeight: 1.6 }}>
              {`${sourceLine(data.audience.by_source)}. Off the list: ${["unsubscribed", "bounced", "complained", "disengaged"].map((k) => `${count(data.audience.by_status[k] || 0)} ${SUBSCRIBER_STATUS_LABELS[k].toLowerCase()}`).join(" · ")}.`}
            </div>
          </>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 18 }}>
          <div style={{ width: 180 }}>
            <Select size="sm" value={status} ariaLabel="Status" searchable={false}
                    onChange={(v) => { setStatus(v); setPage(1); }}
                    options={[{ value: "", label: "Every status" }, ...Object.entries(SUBSCRIBER_STATUS_LABELS).map(([value, label]) => ({ value, label }))]} />
          </div>
          <div style={{ width: 240 }}>
            <Select size="sm" value={source} ariaLabel="Where they came from" searchable={false}
                    onChange={(v) => { setSource(v); setPage(1); }}
                    options={[{ value: "", label: "From anywhere" }, ...Object.entries(SOURCE_LABELS).map(([value, label]) => ({ value, label }))]} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); setQ(search.trim()); setPage(1); }} style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <div style={{ width: 220 }}>
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Email or brand" aria-label="Search the list" style={{ padding: "7px 11px", fontSize: 13 }} />
            </div>
            <Btn size="sm" variant="secondary" type="submit">Search</Btn>
          </form>
        </div>

        <div style={{ overflowX: "auto", marginTop: 12 }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                {["Email", "Brand", "Reader", "From", "Status", "Emails", "Last opened", "Added"].map((h) => <th key={h} style={head}>{h}</th>)}
                <th style={head}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {people.items.map((p) => (
                <tr key={p.id}>
                  <td style={{ ...cell, fontWeight: 600 }}>{p.email}</td>
                  <td style={cell}>{p.brand_name || "–"}</td>
                  <td style={cell}>{STAGE_LABELS[p.lifecycle || "unregistered"]}</td>
                  <td style={cell} title={p.source_detail || undefined}>{SOURCE_LABELS[p.source] || p.source}</td>
                  <td style={cell} title={p.status_reason || undefined}><Tag color={SUBSCRIBER_STATUS_COLORS[p.status] || "#6B7280"}>{SUBSCRIBER_STATUS_LABELS[p.status] || p.status}</Tag></td>
                  <td style={cell}>{count(p.sends || 0)}</td>
                  <td style={cell}>{p.last_opened_at ? friendlyDate(p.last_opened_at) : "–"}</td>
                  <td style={cell}>{friendlyDate(p.created_at)}</td>
                  <td style={cell}>
                    {p.status === "subscribed" && <Btn size="sm" variant="secondary" onClick={() => removePerson(p)} loading={busy === `p:${p.id}`} disabled={!!busy && busy !== `p:${p.id}`}>Remove</Btn>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {peopleLoading && people.items.length === 0 && <div style={{ marginTop: 12 }}><Skeleton width="100%" height={60} /></div>}
        {!peopleLoading && people.items.length === 0 && <div style={{ fontSize: 13, color: t.textMuted, marginTop: 12 }}>Nobody here. The list fills when the first edition is drafted, and as people sign up on the website.</div>}
        {people.total > 0 && (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, fontSize: 12, color: t.textMuted }}>
            <span>{`${(page - 1) * people.page_size + 1}–${Math.min(page * people.page_size, people.total)} of ${count(people.total)}`}</span>
            <div style={{ display: "flex", gap: 6 }}>
              <Btn size="sm" variant="secondary" disabled={page <= 1 || peopleLoading} onClick={() => setPage(page - 1)}>Previous</Btn>
              <Btn size="sm" variant="secondary" disabled={page >= pages || peopleLoading} onClick={() => setPage(page + 1)}>Next</Btn>
            </div>
          </div>
        )}
      </Card>

      {/* 5. The numbers */}
      {n && (
        <Card style={{ padding: 20 }}>
          <SectionTitle>Numbers</SectionTitle>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 20, marginTop: 8 }}>
            <Stat label="Total subscribers" value={count(n.total_subscribers)} />
            <Stat label="Net growth this week" value={signed(n.growth[0]?.net || 0)} note={`${n.growth[0]?.added || 0} added, ${n.growth[0]?.lost || 0} lost`} />
            <Stat label="Net growth last week" value={signed(n.growth[1]?.net || 0)} note={`${n.growth[1]?.added || 0} added, ${n.growth[1]?.lost || 0} lost`} />
            <Stat label="Paying brands from the newsletter" value={count(n.totals.paid_conversions)} note="The brief’s main measure" />
          </div>

          <div style={{ overflowX: "auto", marginTop: 16 }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={head}>Edition</th>
                  {NUMBER_COLUMNS.map((c) => <th key={c.key} style={{ ...head, textAlign: "right" }}>{c.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {n.editions.map((e) => (
                  <tr key={e.id}>
                    <td style={{ ...cell, fontWeight: 600 }} title={e.subject || e.note || undefined}>{`${dayWords(e.send_on)} · ${EDITION_STATUS_LABELS[e.status] || e.status}`}</td>
                    {NUMBER_COLUMNS.map((c) => <td key={c.key} style={{ ...cell, textAlign: "right" }}>{e.status === "sent" || e.status === "sending" ? c.show(e[c.key]) : "–"}</td>)}
                  </tr>
                ))}
                {n.editions.length > 0 && (
                  <tr>
                    <td style={{ ...cell, fontWeight: 600 }}>All of them</td>
                    {NUMBER_COLUMNS.map((c) => <td key={c.key} style={{ ...cell, textAlign: "right", fontWeight: 600 }}>{c.show(n.totals[c.key])}</td>)}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {n.editions.length === 0 && <div style={{ fontSize: 13, color: t.textMuted, marginTop: 12 }}>No edition yet.</div>}
          <div style={{ fontSize: 12, color: t.textMuted, marginTop: 12, lineHeight: 1.6 }}>
            {`Blog traffic and calls booked: ${n.note} The open rate shows a direction only.`}
          </div>
          {n.outcomes_note && <div style={{ fontSize: 12, color: t.warning, marginTop: 8 }}>{n.outcomes_note}</div>}
        </Card>
      )}
      {dialog}
    </div>
  );
}
