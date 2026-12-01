import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTheme } from "../../contexts/ThemeContext";
import { useDbTarget } from "../../contexts/DbTargetContext";
import { api } from "../../lib/api";
import { Btn } from "../ui/Button";
import { useConfirm } from "../ui/ConfirmDialog";
import { useVisibleInterval } from "../../lib/useVisibleInterval";

// Pitch sending stops by itself when too many pitch emails bounce in a day,
// and stays stopped until somebody resumes it. On 17 Nov 2026 it stopped and
// nobody noticed for two weeks (creators saw their pitches as Sent). So the
// pause sits on top of every page until it is resumed.
const fmt = (d) => new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function PitchPauseBanner() {
  const { theme } = useTheme();
  const { target } = useDbTarget();
  const { ask, dialog } = useConfirm();
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);

  const load = useCallback(() => {
    api.getPitchSending().then(setState).catch(() => {});
  }, []);
  useEffect(() => { setState(null); setDone(null); setError(""); load(); }, [load, target]);
  useVisibleInterval(load, 5 * 60_000);

  const resume = async () => {
    const ok = await ask({
      title: "Resume pitch sending?",
      body: `${state.waiting} waiting pitches start going to brands again, at the daily cap, weekdays 9 to 18 London. Check the bounced addresses first: each bounced brand is already kept from new pitches.`,
      confirmLabel: "Resume sending",
    });
    if (!ok) return;
    setBusy(true); setError("");
    try {
      const res = await api.resumePitchSending();
      setDone(res.resumed ? "Pitch sending is on again." : "Pitch sending was already on.");
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (done && !state?.paused) {
    return (
      <div role="status" style={{ padding: "10px 32px", background: theme.surfaceAlt, borderBottom: `1px solid ${theme.border}`, fontSize: 13, display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{ fontWeight: 600 }}>{done}</span>
        <Btn size="sm" variant="secondary" onClick={() => setDone(null)}>Close</Btn>
      </div>
    );
  }
  if (!state?.paused) return null;

  return (
    <div role="alert" style={{
      padding: "12px 32px", background: theme.surface, borderBottom: `2px solid ${theme.danger}`,
      display: "flex", alignItems: "flex-start", gap: 16, fontSize: 13, color: theme.text,
    }}>
      <span aria-hidden style={{ width: 10, height: 10, borderRadius: 999, background: theme.danger, marginTop: 4, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 700, color: theme.danger }}>
          Pitch sending is paused{target === "dev" ? " on dev" : ""}
        </div>
        <div style={{ marginTop: 2 }}>
          {state.reason}. Since {fmt(state.since)}, no pitch email goes to brands: {state.waiting} {state.waiting === 1 ? "pitch is" : "pitches are"} waiting, and creators see them as Sent.
        </div>
        {state.bounces?.length > 0 && (
          <div style={{ marginTop: 4, color: theme.textMuted }}>
            {state.bounces.map((b) => `${b.address}${b.brand ? ` (${b.brand})` : ""}${b.kind === "bounced" ? "" : `, ${b.kind}`}`).join(" · ")}
          </div>
        )}
        {error && <div style={{ marginTop: 6, color: theme.danger }}>{error}</div>}
      </div>
      <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
        <Link to="/ops/pitch" style={{ textDecoration: "none" }}><Btn size="sm" variant="secondary">Open Pitch</Btn></Link>
        <Btn size="sm" variant="danger" loading={busy} onClick={resume}>Resume sending</Btn>
      </div>
      {dialog}
    </div>
  );
}
