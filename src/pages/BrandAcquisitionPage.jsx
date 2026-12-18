// The Brand Acquisition Sequence ("Brand Acquisition: 6-touchpoint sequence",
// 15 Dec 2026).
//
// Brands that creators pitched through Linkable, and that neither registered
// nor are in a conversation, get six emails from the team over 30 days
// (server/lib/brand-acquisition.js). This page has the switches, the
// numbers, and the brands: each one's six emails can be read here before
// anything is sent.

import { useCallback, useEffect, useState } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { api, friendlyDate } from "../lib/api";
import { Card } from "../components/ui/Card";
import { Btn } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Select } from "../components/ui/Select";
import { Tag } from "../components/ui/Tag";
import { Toggle } from "../components/ui/Toggle";
import { Modal } from "../components/ui/Modal";
import { Skeleton } from "../components/ui/Skeleton";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { Banner } from "../components/pitch/PitchParts";
import {
  STATUS_LABELS, STATUS_COLORS, HEADLINE, STEP_COLUMNS, headlineCell, stepCell, deliveryLine, statusLabel, progressLine,
  canSkip, canMarkCall, runSummary, dryRunLines, emailHeading, count,
} from "../components/gtm/brandAcquisition.js";

const HOW = [
  "A brand that creators pitched, that did not register and is not talking to a creator, starts five days after the creators’ own emails to it have ended. Once per brand, ever.",
  "It gets six emails from The Linkable Team over 30 days (days 1, 4, 8, 14, 21 and 30), written for its own products. The emails stop when it registers, replies, books a call or asks us to stop.",
  "A reply is never answered automatically: it goes to the founder with a suggested answer. Brands that finish without converting join the weekly newsletter.",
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

function TextSetting({ value, onSave, disabled, label }) {
  const [text, setText] = useState(value || "");
  const clean = text.trim().toLowerCase();
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
      <div style={{ width: 240 }}>
        <Input value={text} onChange={(e) => setText(e.target.value)} aria-label={label} />
      </div>
      <Btn size="sm" variant="secondary" disabled={disabled || !clean || clean === value} onClick={() => onSave(clean)}>Save</Btn>
    </div>
  );
}

function Stat({ label, value, aside }) {
  const { theme: t } = useTheme();
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: t.textMuted }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, marginTop: 2 }}>{value}</div>
      {aside && <div style={{ fontSize: 12, color: t.textMuted, marginTop: 2 }}>{aside}</div>}
    </div>
  );
}

export default function BrandAcquisitionPage() {
  const { theme: t } = useTheme();
  const { ask, dialog } = useConfirm();
  const [data, setData] = useState(null);
  const [brands, setBrands] = useState({ items: [], total: 0, page: 1, page_size: 50 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [saving, setSaving] = useState("");
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [preview, setPreview] = useState(null);
  const [dry, setDry] = useState(null);

  const loadSummary = useCallback(async () => {
    try { setData(await api.getBrandAcquisition()); } catch (e) { setError(e.message); }
  }, []);
  const loadBrands = useCallback(async () => {
    setLoading(true);
    try { setBrands(await api.getBrandAcquisitionBrands({ page, status, q })); } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [page, status, q]);
  useEffect(() => { loadSummary(); }, [loadSummary]);
  useEffect(() => { loadBrands(); }, [loadBrands]);

  const save = async (key, value) => {
    setSaving(key); setError(null);
    try {
      const settings = await api.saveBrandAcquisitionSetting(key, value);
      setData((d) => (d ? { ...d, settings } : d));
      loadSummary();
    } catch (e) { setError(e.message); }
    finally { setSaving(""); }
  };

  const flip = async (key, on) => {
    const s = data.settings;
    const text = {
      brand_acquisition: {
        title: on ? "Start finding and preparing brands?" : "Stop the Brand Acquisition Sequence?",
        body: on
          ? `Every hour of the working day it looks for brands that may start and writes the personal parts of their emails with Claude, up to $${s.brand_acquisition_ai_usd_per_day} a day. Nobody is written to by this switch.`
          : "No more brands are looked up or prepared, and no email of this sequence leaves until it is on again. Brands already on the list stay here.",
      },
      brand_acquisition_auto_send: {
        title: on ? "Start writing to brands?" : "Stop writing to brands?",
        body: on
          ? `Brands that are ready get the first of six emails from The Linkable Team (brand@): up to ${s.brand_acquisition_new_per_day} new brands a day. Read a few previews below first.`
          : "No email of this sequence leaves until this is on again, including for brands part-way through. Brands that are ready wait here.",
      },
    }[key];
    const ok = await ask({ ...text, confirmLabel: on ? "Turn on" : "Turn off", danger: !on });
    if (ok) save(key, on);
  };

  const runNow = async () => {
    setBusy("run"); setError(null);
    try {
      setNotice(runSummary(await api.runBrandAcquisition()));
      loadSummary(); loadBrands();
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const dryRun = async () => {
    setBusy("dry"); setError(null);
    try { setDry(await api.runBrandAcquisition({ dry: true })); } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const openPreview = async (b) => {
    setBusy(`v:${b.id}`); setError(null);
    try { setPreview({ brand: b, ...(await api.getBrandAcquisitionPreview(b.id)) }); } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };

  const skip = async (b) => {
    const name = b.brand_name || b.to_email;
    const ok = await ask({
      title: `Skip ${name}?`,
      body: b.status === "enrolled"
        ? `${name} gets no more emails of this sequence, and can never start it again.`
        : `${name} never gets this sequence.`,
      confirmLabel: "Skip", danger: true,
    });
    if (!ok) return;
    setBusy(`s:${b.id}`); setError(null);
    try {
      await api.skipBrandAcquisitionBrand(b.id);
      setNotice(`${name} was skipped.`);
      loadBrands(); loadSummary();
    } catch (e) { setError(e.message); loadBrands(); }
    finally { setBusy(""); }
  };

  const booked = async (b) => {
    const name = b.brand_name || b.to_email;
    const ok = await ask({
      title: `${name} booked a call?`,
      body: "Their emails stop now and the call is counted in the numbers. We can’t see bookings ourselves, so this is how they are recorded.",
      confirmLabel: "They booked a call",
    });
    if (!ok) return;
    setBusy(`c:${b.id}`); setError(null);
    try {
      await api.markBrandAcquisitionCall(b.id);
      setNotice(`${name} is marked as having booked a call. Their emails have stopped.`);
      loadBrands(); loadSummary();
    } catch (e) { setError(e.message); loadBrands(); }
    finally { setBusy(""); }
  };

  const s = data?.settings;
  const n = data?.numbers;
  const pages = Math.max(1, Math.ceil((brands.total || 0) / (brands.page_size || 50)));
  const cell = { padding: "8px 10px", fontSize: 12, textAlign: "left", borderTop: `1px solid ${t.border}`, verticalAlign: "top" };
  const head = { ...cell, borderTop: "none", color: t.textMuted, fontWeight: 600, whiteSpace: "nowrap" };
  const right = { textAlign: "right", whiteSpace: "nowrap" };

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, color: t.text, margin: 0 }}>Brand acquisition</h1>
        <p style={{ fontSize: 13, color: t.textMuted, margin: "4px 0 0", maxWidth: 760 }}>
          Six emails over 30 days to brands that creators pitched through Linkable and that did not register or reply.
        </p>
      </div>

      {notice && <Banner onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}

      <Card style={{ padding: 20, marginBottom: 16 }}>
        <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>How it works</div>
        {HOW.map((line) => <div key={line} style={{ fontSize: 13, color: t.textMid, lineHeight: 1.6, marginTop: 4 }}>{line}</div>)}
      </Card>

      {!data ? (
        <Card style={{ padding: 20, marginBottom: 16 }}><Skeleton width="100%" height={70} /></Card>
      ) : (
        <>
          <Card style={{ padding: "6px 20px", marginBottom: 16 }}>
            <SettingRow title="Find and prepare brands"
                        about={`Looks for brands that may start and writes the personal parts of their emails, every hour of the working day. Claude has cost $${Number(data.ai_usd_today || 0).toFixed(2)} of $${s.brand_acquisition_ai_usd_per_day} today. Off: nothing is looked up, prepared or sent.`}>
              <Btn size="sm" variant="secondary" onClick={dryRun} loading={busy === "dry"} disabled={!s.brand_acquisition || (!!busy && busy !== "dry")}>See who would start</Btn>
              <Btn size="sm" variant="secondary" onClick={runNow} loading={busy === "run"} disabled={!s.brand_acquisition || (!!busy && busy !== "run")}>Run now</Btn>
              <Toggle checked={s.brand_acquisition} disabled={saving === "brand_acquisition"} onChange={(on) => flip("brand_acquisition", on)}
                      label={`Find and prepare brands: ${s.brand_acquisition ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Write to them"
                        about={`Brands that are ready get their emails from brand@, in rounds at 09:50, 11:50, 13:50 and 15:50 UTC, at most ${data.lane.ceiling} emails a day. Off: ${count(data.ready)} ${data.ready === 1 ? "brand is" : "brands are"} ready and waiting, and no email of this sequence leaves.`}>
              <Toggle checked={s.brand_acquisition_auto_send} disabled={saving === "brand_acquisition_auto_send"} onChange={(on) => flip("brand_acquisition_auto_send", on)}
                      label={`Write to them: ${s.brand_acquisition_auto_send ? "on" : "off"}`} />
            </SettingRow>
            <SettingRow title="Most new brands in a day"
                        about={`How many brands may start the sequence in a day. ${count(data.started_today)} started today, room for ${count(data.room_today)} more. Up to ${data.limits.brand_acquisition_new_per_day}.`}>
              <NumberSetting value={s.brand_acquisition_new_per_day} max={data.limits.brand_acquisition_new_per_day} disabled={!!saving}
                             onSave={(v) => save("brand_acquisition_new_per_day", v)} label="Most new brands in a day" />
            </SettingRow>
            <SettingRow title="Claude spend a day, in dollars"
                        about={`The most the brand analysis and the suggested replies may cost in a day. Up to ${data.limits.brand_acquisition_ai_usd_per_day}.`}>
              <NumberSetting value={s.brand_acquisition_ai_usd_per_day} max={data.limits.brand_acquisition_ai_usd_per_day} disabled={!!saving}
                             onSave={(v) => save("brand_acquisition_ai_usd_per_day", v)} label="Claude spend a day, in dollars" />
            </SettingRow>
            <SettingRow last title="Replies go to"
                        about="Every reply from a brand is sent here with the conversation and a suggested answer. Answering that email writes to the brand. Nothing is answered automatically.">
              <TextSetting key={s.brand_acquisition_replies_to} value={s.brand_acquisition_replies_to} disabled={!!saving}
                           onSave={(v) => save("brand_acquisition_replies_to", v)} label="Replies go to" />
            </SettingRow>
          </Card>

          <Card style={{ padding: 20, marginBottom: 16 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>Numbers</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 20 }}>
              {HEADLINE.map((c) => {
                const h = headlineCell(n, c);
                return <Stat key={c.key} label={h.label} value={h.value} aside={h.aside} />;
              })}
            </div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 14, lineHeight: 1.6 }}>{deliveryLine(n)}</div>
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 6, lineHeight: 1.6 }}>
              {`On the list: ${Object.entries(STATUS_LABELS).map(([k, label]) => `${count(data.counts[k] || 0)} ${label.toLowerCase()}`).join(" · ")}. Registered, launched and started paying count brands that did so after our first email.`}
            </div>
            {data.note && <div style={{ fontSize: 12, color: t.warning, marginTop: 8 }}>{data.note}</div>}
            <div style={{ overflowX: "auto", marginTop: 16 }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={head}>Email</th>
                    {STEP_COLUMNS.map((c) => <th key={c.key} style={{ ...head, ...right }}>{c.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {n.steps.map((step) => (
                    <tr key={step.number}>
                      <td style={{ ...cell, fontWeight: 600, whiteSpace: "nowrap" }}>{`Email ${step.number} · day ${step.day}`}</td>
                      {STEP_COLUMNS.map((c) => <td key={c.key} style={{ ...cell, ...right }}>{stepCell(step, c)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      <Card style={{ padding: 20 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Brands</div>
          <div style={{ marginLeft: "auto" }}>
            <Btn size="sm" variant="secondary" onClick={() => { loadSummary(); loadBrands(); }} disabled={loading}>Refresh</Btn>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 12 }}>
          <div style={{ width: 200 }}>
            <Select size="sm" value={status} ariaLabel="Status" searchable={false}
                    onChange={(v) => { setStatus(v); setPage(1); }}
                    options={[{ value: "", label: "Every status" }, ...Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))]} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); setQ(search.trim()); setPage(1); }} style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <div style={{ width: 240 }}>
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Brand, email or website" aria-label="Search the brands" style={{ padding: "7px 11px", fontSize: 13 }} />
            </div>
            <Btn size="sm" variant="secondary" type="submit">Search</Btn>
          </form>
        </div>

        <div style={{ overflowX: "auto", marginTop: 12 }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                {["Brand", "Contact", "Status", "Emails", "Started"].map((h) => <th key={h} style={head}>{h}</th>)}
                <th style={head}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {brands.items.map((b) => (
                <tr key={b.id}>
                  <td style={cell}>
                    <div style={{ fontWeight: 600 }}>{b.brand_name || b.domain || "–"}</div>
                    <div style={{ color: t.textMuted }}>{b.domain || ""}</div>
                  </td>
                  <td style={cell}>
                    <div>{b.to_email || "–"}</div>
                    <div style={{ color: t.textMuted }}>{b.contact_name || ""}</div>
                  </td>
                  <td style={{ ...cell, maxWidth: 320 }}>
                    <Tag color={STATUS_COLORS[b.status] || "#6B7280"}>{statusLabel(b)}</Tag>
                    {b.reason && <div style={{ color: t.textMid, marginTop: 4, lineHeight: 1.5 }}>{b.reason}</div>}
                  </td>
                  <td style={{ ...cell, whiteSpace: "nowrap" }}>
                    <div>{progressLine(b)}</div>
                    {b.sending && b.next_at && <div style={{ color: t.textMuted }}>{`Next ${friendlyDate(b.next_at)}`}</div>}
                  </td>
                  <td style={{ ...cell, whiteSpace: "nowrap" }}>{b.enrolled_at ? friendlyDate(b.enrolled_at) : "–"}</td>
                  <td style={cell}>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <Btn size="sm" variant="secondary" onClick={() => openPreview(b)} loading={busy === `v:${b.id}`} disabled={!!busy && busy !== `v:${b.id}`}>Preview</Btn>
                      {canMarkCall(b) && <Btn size="sm" variant="secondary" onClick={() => booked(b)} loading={busy === `c:${b.id}`} disabled={!!busy && busy !== `c:${b.id}`}>They booked a call</Btn>}
                      {canSkip(b) && <Btn size="sm" variant="secondary" onClick={() => skip(b)} loading={busy === `s:${b.id}`} disabled={!!busy && busy !== `s:${b.id}`}>Skip</Btn>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {loading && brands.items.length === 0 && <div style={{ marginTop: 12 }}><Skeleton width="100%" height={60} /></div>}
        {!loading && brands.items.length === 0 && (
          <div style={{ fontSize: 13, color: t.textMuted, marginTop: 12 }}>
            No brands here yet. They appear once “Find and prepare brands” is on and a run has looked at them.
          </div>
        )}
        {brands.total > 0 && (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, fontSize: 12, color: t.textMuted }}>
            <span>{`${(page - 1) * brands.page_size + 1}–${Math.min(page * brands.page_size, brands.total)} of ${count(brands.total)}`}</span>
            <div style={{ display: "flex", gap: 6 }}>
              <Btn size="sm" variant="secondary" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Previous</Btn>
              <Btn size="sm" variant="secondary" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>Next</Btn>
            </div>
          </div>
        )}
      </Card>

      <Modal open={!!preview} onClose={() => setPreview(null)} width={760}
             title={preview ? `The six emails for ${preview.brand_name || preview.brand?.brand_name || preview.to_email}` : ""}>
        {preview && (
          <div>
            <div style={{ fontSize: 12, color: t.textMuted, marginBottom: 12 }}>{`To ${preview.to_email || "nobody yet"}, from The Linkable Team (brand@linkable.link). Exactly as they would be sent.`}</div>
            {preview.missing && <div style={{ fontSize: 13, color: t.textMid, lineHeight: 1.6 }}>{`These emails can’t be shown yet. ${preview.missing}`}</div>}
            {preview.emails.map((email) => (
              <div key={email.number} style={{ borderTop: `1px solid ${t.border}`, padding: "14px 0" }}>
                <div style={{ fontSize: 12, color: t.textMuted, fontWeight: 600 }}>{emailHeading(email)}</div>
                {email.problem ? (
                  <div style={{ fontSize: 13, color: t.warning, marginTop: 6 }}>{email.problem}</div>
                ) : (
                  <>
                    <div style={{ fontSize: 14, fontWeight: 600, marginTop: 6 }}>{email.subject}</div>
                    <div style={{ fontSize: 13, color: t.text, marginTop: 8, lineHeight: 1.6, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{email.text}</div>
                  </>
                )}
              </div>
            ))}
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
              <Btn variant="secondary" onClick={() => setPreview(null)}>Close</Btn>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!dry} onClose={() => setDry(null)} width={640} title="Who would start now">
        {dry && (
          <div>
            <div style={{ fontSize: 12, color: t.textMuted, marginBottom: 10 }}>Nothing was written, analysed or sent to find this out.</div>
            {dryRunLines(dry).map((line, i) => <div key={i} style={{ fontSize: 13, color: i === 0 ? t.text : t.textMid, fontWeight: i === 0 ? 600 : 400, lineHeight: 1.7 }}>{line}</div>)}
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
              <Btn variant="secondary" onClick={() => setDry(null)}>Close</Btn>
            </div>
          </div>
        )}
      </Modal>
      {dialog}
    </div>
  );
}
