import { useState, useEffect } from "react";
import { useTheme } from "../../contexts/ThemeContext";
import { api } from "../../lib/api";
import { Card } from "../../components/ui/Card";
import { Btn } from "../../components/ui/Button";
import { Skeleton, SkeletonTableRows } from "../../components/ui/Skeleton";
import { HelpList, HelpTip } from "../../components/gtm/QueueParts";
import { Banner } from "../../components/pitch/PitchParts";
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";

// Pitch day by day: one line a day, newest first, with what happened that
// day. The Pitches tab counts a period by when each pitch was sent; this tab
// counts each thing on the day it happened, so a reply today to a pitch sent
// last week is in today's line.

const PAGE = 30;
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const COLUMNS = [
  { key: "day", label: "Day", width: 170 },
  { key: "sent", label: "Sent", width: 90 },
  { key: "creators", label: "Creators", width: 100 },
  { key: "brands", label: "Brands", width: 100 },
  { key: "viewed", label: "Viewed proposal", width: 140 },
  { key: "replied", label: "Replied", width: 100 },
  { key: "accepted", label: "Accepted", width: 100 },
  { key: "trials", label: "Trials started", width: 120 },
  { key: "paying", label: "Paying brands", width: 120 },
];
const SKELETON_COLS = COLUMNS.map(() => ({ kind: "text" }));
const MIN_WIDTH = COLUMNS.reduce((a, c) => a + c.width, 0);

const HELP = [
  ["What this is", "One line for each day, newest first, back to the day the first pitch was sent. Each number is what happened on that day."],
  ["Sent", "Pitches creators pressed Send on that day, with how many creators sent them and how many brands they went to."],
  ["Viewed proposal", "Proposals a brand opened for the first time that day, whenever the pitch was sent."],
  ["Replied, Accepted, Trials, Paying", "Brands that replied, accepted, started a trial or paid on that day, whenever the pitch was sent."],
  ["Why it differs from Pitches", "The Pitches tab counts a period by when the pitch was sent. Here a reply today to a pitch from last week counts today."],
  ["Chart", "The days on this page, oldest on the left: bars are pitches sent, lines are proposals first opened and replies. Newer and Older move the chart with the table."],
  ["Days", `A day runs midnight to midnight in your own time (${TZ}).`],
];

// "2026-12-17" as a day in the admin's own calendar, never shifted by UTC.
function dayLabel(iso, todayIso) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const text = date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  if (iso === todayIso) return { main: "Today", sub: text };
  return { main: text, sub: "" };
}
const isoToday = () => {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
};

// The days on the page as a chart, oldest on the left: pitches sent as bars,
// proposals opened and replies as lines over them, all on one scale.
function DailyChart({ rows, loading }) {
  const { theme: t } = useTheme();
  const data = [...rows].reverse();
  const tick = (iso) => {
    const [y, m, d] = String(iso).split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  };
  const viewed = t.mode === "dark" ? "#60A5FA" : "#2563EB";
  return (
    <Card style={{ marginBottom: 14 }}>
      {loading ? <Skeleton width="100%" height={240} /> : (
        <ResponsiveContainer width="100%" height={240}>
          <ComposedChart data={data}>
            <CartesianGrid strokeDasharray="3 3" stroke={t.border} vertical={false} />
            <XAxis dataKey="day" tick={{ fontSize: 10, fill: t.textMuted }} tickLine={false} tickFormatter={tick} minTickGap={16} />
            <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: t.textMuted }} axisLine={false} tickLine={false} width={32} />
            <Tooltip
              cursor={{ fill: t.surfaceAlt }}
              contentStyle={{ background: t.surface, border: `1px solid ${t.border}`, borderRadius: 8, fontSize: 12, color: t.text }}
              labelStyle={{ color: t.text, fontWeight: 600 }} itemStyle={{ color: t.textMid }}
              labelFormatter={(iso) => dayLabel(iso, "").main}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="sent" name="Sent" fill={t.mode === "dark" ? "#4B5563" : "#C9CFDA"} radius={[3, 3, 0, 0]} maxBarSize={28} />
            <Line dataKey="viewed" name="Viewed proposal" stroke={viewed} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
            <Line dataKey="replied" name="Replied" stroke={t.success} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </Card>
  );
}

export default function PitchDailyPage() {
  const { theme: t } = useTheme();
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [available, setAvailable] = useState(true);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    api.getPitchDaily({ limit: PAGE, offset, tz: TZ })
      .then((r) => { if (!live) return; setAvailable(r.available); setRows(r.items); setTotal(r.total); setError(null); })
      .catch((e) => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [offset]);
  const go = (next) => { if (next === offset) return; setLoading(true); setOffset(next); };

  if (!available && !loading) {
    return (
      <Card>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>Pitch isn't on this database yet</div>
        <div style={{ fontSize: 13, color: t.textMid }}>Its tables aren't here, so there are no days to show.</div>
      </Card>
    );
  }

  const th = { textAlign: "left", fontSize: 11, fontWeight: 600, color: t.textMuted, textTransform: "uppercase", letterSpacing: 0.6, padding: "10px 14px", borderBottom: `1px solid ${t.border}`, whiteSpace: "nowrap" };
  const td = { padding: "12px 14px", borderBottom: `1px solid ${t.border}`, fontSize: 13, color: t.text, verticalAlign: "middle", overflow: "hidden" };
  const today = isoToday();
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE, total);

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>Pitch day by day</div>
        <HelpTip title="Daily"><HelpList items={HELP} /></HelpTip>
      </div>
      <div style={{ fontSize: 13, color: t.textMid, marginBottom: 14, maxWidth: 760, lineHeight: 1.5 }}>
        What happened each day: pitches sent, proposals opened for the first time, and brands that replied, accepted, started a trial or paid.
      </div>

      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}

      {(loading || rows.length > 0) && <DailyChart rows={rows} loading={loading} />}

      <Card style={{ padding: 0, marginBottom: 0, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", minWidth: MIN_WIDTH, borderCollapse: "collapse", tableLayout: "fixed" }}>
            <colgroup>{COLUMNS.map((c) => <col key={c.key} style={{ width: c.width }} />)}</colgroup>
            <thead><tr>{COLUMNS.map((c) => <th key={c.key} style={th}>{c.label}</th>)}</tr></thead>
            <tbody>
              {loading && <SkeletonTableRows rows={rows.length || 10} cols={SKELETON_COLS} rowHeight={20} cellPadding="12px 14px" />}
              {!loading && rows.length === 0 && (
                <tr><td style={{ ...td, color: t.textMuted }} colSpan={COLUMNS.length}>No pitch has been sent yet.</td></tr>
              )}
              {!loading && rows.map((r) => {
                const label = dayLabel(r.day, today);
                return (
                  <tr key={r.day}>
                    {COLUMNS.map((c) => (
                      <td key={c.key} style={td}>
                        {c.key === "day" ? (
                          <span style={{ whiteSpace: "nowrap" }}>
                            <span style={{ fontWeight: 600 }}>{label.main}</span>
                            {label.sub && <span style={{ color: t.textMuted }}> · {label.sub}</span>}
                          </span>
                        ) : r[c.key] > 0
                          ? <span style={{ fontWeight: c.key === "sent" ? 600 : 400 }}>{r[c.key]}</span>
                          : <span style={{ color: t.textMuted }}>0</span>}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, fontSize: 12, color: t.textMuted }}>
        <span>{loading ? <Skeleton width={90} height={12} /> : total === 0 ? "No days" : `Days ${pageStart}–${pageEnd} of ${total}`}</span>
        <div style={{ display: "flex", gap: 6 }}>
          <Btn size="sm" variant="secondary" disabled={offset === 0} onClick={() => go(Math.max(0, offset - PAGE))}>Newer</Btn>
          <Btn size="sm" variant="secondary" disabled={offset + PAGE >= total} onClick={() => go(offset + PAGE)}>Older</Btn>
        </div>
      </div>
    </div>
  );
}
