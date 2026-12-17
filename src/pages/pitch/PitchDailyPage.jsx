import { useState, useEffect, useCallback } from "react";
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { useTheme } from "../../contexts/ThemeContext";
import { api } from "../../lib/api";
import { Card } from "../../components/ui/Card";
import { Btn } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { Skeleton, SkeletonTableRows } from "../../components/ui/Skeleton";
import {
  useColumnWidths, SortLabel, nextSort, ColumnFilter, ResizeHandle, HeaderCell, headerCellStyle,
} from "../../components/table/tableTools";
import { HelpList, HelpTip } from "../../components/gtm/QueueParts";
import { StatTile, Banner } from "../../components/pitch/PitchParts";

// Pitch day by day, laid out as the Pitches tab is: the period's numbers,
// then a chart of its days, then one line a day. The Pitches tab counts a
// period by when each pitch was sent; this tab counts each thing on the day
// it happened, so a reply today to a pitch sent last week is in today's line.

const PAGE = 25;
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const PERIODS = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "all", label: "All time" },
];

const number = (key, label, width) => ({ key, label, width, sort: "desc", sortField: key, filter: { type: "number", field: key } });
const COLUMNS = [
  { key: "day", label: "Day", width: 230, sort: "desc", sortField: "day", filter: { type: "date", field: "day" } },
  number("sent", "Sent", 110),
  number("creators", "Creators", 130),
  number("brands", "Brands", 120),
  number("viewed", "Viewed proposal", 180),
  number("replied", "Replied", 120),
  number("accepted", "Accepted", 130),
  number("trials", "Trials started", 160),
  number("paying", "Paying brands", 160),
];
const DEFAULT_WIDTHS = Object.fromEntries(COLUMNS.map((c) => [c.key, c.width]));
const SKELETON_COLS = COLUMNS.map(() => ({ kind: "text" }));

const HELP = [
  ["What this is", "Pitch one day at a time. Each number is what happened on that day, in the period you pick at the top right."],
  ["Sent", "Pitches creators pressed Send on that day, with how many creators sent them and how many brands they went to."],
  ["Viewed proposal", "Proposals a brand opened for the first time that day, whenever the pitch was sent."],
  ["Replied, Accepted, Trials, Paying", "Brands that replied, accepted, started a trial or paid on that day, whenever the pitch was sent."],
  ["Why it differs from Pitches", "The Pitches tab counts a period by when the pitch was sent. Here a reply today to a pitch from last week counts today."],
  ["Chart", "Every day of the period, oldest on the left: bars are pitches sent, lines are proposals first opened and replies."],
  ["Days", `A day runs midnight to midnight in your own time (${TZ}). A period ends today and counts whole days.`],
];

// "2026-12-17" as a day in the admin's own calendar, never shifted by UTC.
const asDate = (iso) => { const [y, m, d] = String(iso).split("-").map(Number); return new Date(y, m - 1, d); };
const longDay = (iso) => asDate(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const shortDay = (iso) => asDate(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const isoToday = () => {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
};

function pct(n, of) {
  return of ? `${Math.round((n * 100) / of)}% of sent` : "";
}

// Every day of the period, oldest on the left: pitches sent as bars,
// proposals opened and replies as lines over them, all on one scale.
function DailyChart({ series, loading }) {
  const { theme: t } = useTheme();
  const viewed = t.mode === "dark" ? "#60A5FA" : "#2563EB";
  return (
    <Card style={{ marginBottom: 20 }}>
      {loading ? <Skeleton width="100%" height={240} /> : (
        <ResponsiveContainer width="100%" height={240}>
          <ComposedChart data={series}>
            <CartesianGrid strokeDasharray="3 3" stroke={t.border} vertical={false} />
            <XAxis dataKey="day" tick={{ fontSize: 10, fill: t.textMuted }} tickLine={false} tickFormatter={shortDay} minTickGap={16} />
            <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: t.textMuted }} axisLine={false} tickLine={false} width={32} />
            <Tooltip
              cursor={{ fill: t.surfaceAlt }}
              contentStyle={{ background: t.surface, border: `1px solid ${t.border}`, borderRadius: 8, fontSize: 12, color: t.text }}
              labelStyle={{ color: t.text, fontWeight: 600 }} itemStyle={{ color: t.textMid }}
              labelFormatter={longDay}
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
  const [period, setPeriod] = useState("30");
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [available, setAvailable] = useState(true);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sort, setSort] = useState({ sortBy: "", sortDir: "desc" });
  const [colFilters, setColFilters] = useState({});
  const { widths, startResize, resetWidth } = useColumnWidths("pitch-daily", DEFAULT_WIDTHS);
  const days = period === "all" ? undefined : period;

  useEffect(() => {
    let live = true;
    api.getPitchDailySummary({ days, tz: TZ })
      .then((r) => { if (live) setSummary(r); })
      .catch((e) => { if (live) setError(e.message); })
      .finally(() => { if (live) setSummaryLoading(false); });
    return () => { live = false; };
  }, [days]);
  const changePeriod = (p) => { if (p === period) return; setSummaryLoading(true); setPeriod(p); setOffset(0); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.getPitchDaily({ days, tz: TZ, limit: PAGE, offset, sortBy: sort.sortBy, sortDir: sort.sortDir, filters: colFilters });
      setAvailable(r.available);
      setRows(r.items);
      setTotal(r.total);
      setError(null);
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [days, offset, sort.sortBy, sort.sortDir, colFilters]);
  useEffect(() => { load(); }, [load]);

  const handleSort = (field, defaultDir) => { setSort((cur) => nextSort(cur, field, defaultDir)); setOffset(0); };
  const setColFilter = (field, value) => { setColFilters((cur) => (cur[field] === value ? cur : { ...cur, [field]: value })); setOffset(0); };
  const filtered = Object.values(colFilters).some((v) => String(v || "").trim());

  const th = { position: "relative", textAlign: "left", fontSize: 11, fontWeight: 600, color: t.textMuted, textTransform: "uppercase", letterSpacing: 0.6, padding: "10px 14px", borderBottom: `1px solid ${t.border}`, whiteSpace: "nowrap" };
  const td = { padding: "12px 14px", borderBottom: `1px solid ${t.border}`, fontSize: 13, color: t.text, verticalAlign: "middle", overflow: "hidden" };

  if ((!available || summary?.available === false) && !loading) {
    return (
      <Card>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>Pitch isn't on this database yet</div>
        <div style={{ fontSize: 13, color: t.textMid }}>Its tables aren't here, so there are no days to show.</div>
      </Card>
    );
  }

  const f = summary?.totals || {};
  const dayCount = summary?.day_count || 0;
  const series = summary?.series || [];
  const today = isoToday();
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE, total);

  const renderCell = (key, r) => {
    if (key === "day") {
      return (
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.day === today ? "Today" : longDay(r.day)}</div>
          {r.day === today && <div style={{ fontSize: 12, color: t.textMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{longDay(r.day)}</div>}
        </div>
      );
    }
    return r[key] > 0 ? <span>{r[key]}</span> : <span style={{ color: t.textMuted }}>—</span>;
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>Pitch day by day</div>
        <HelpTip title="Daily"><HelpList items={HELP} /></HelpTip>
        <div style={{ marginLeft: "auto", width: 170 }}>
          <Select value={period} onChange={changePeriod} options={PERIODS} size="sm" ariaLabel="Period" />
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 10 }}>
        <StatTile loading={summaryLoading} label="Sent" value={f.sent}
                  sub={`by ${f.creators} ${f.creators === 1 ? "creator" : "creators"} to ${f.brands} ${f.brands === 1 ? "brand" : "brands"}`} />
        <StatTile loading={summaryLoading} label="Viewed proposal" value={f.viewed} sub={pct(f.viewed, f.sent)} />
        <StatTile loading={summaryLoading} label="Replied" value={f.replied} sub={pct(f.replied, f.sent)} />
        <StatTile loading={summaryLoading} label="Accepted" value={f.accepted} sub={pct(f.accepted, f.sent)} />
        <StatTile loading={summaryLoading} label="Trials started" value={f.trials} />
        <StatTile loading={summaryLoading} label="Paying brands" value={f.paying} />
        <StatTile loading={summaryLoading} strong label="Sent a day" value={dayCount ? Math.round((f.sent * 10) / dayCount) / 10 : 0}
                  sub={`over ${dayCount} ${dayCount === 1 ? "day" : "days"}`} />
      </div>
      <div style={{ fontSize: 12, color: t.textMuted, marginBottom: 20 }}>
        {summaryLoading ? <Skeleton width={460} height={12} /> : <>Counted on the day each thing happened, in your own time ({summary?.tz || TZ}).</>}
      </div>

      {(summaryLoading || series.length > 0) && <DailyChart series={series} loading={summaryLoading} />}

      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}

      <Card style={{ padding: 0, marginBottom: 0, overflow: "hidden" }}>
        {/* The real header stays while rows load, so sorting and filters never vanish. */}
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", minWidth: Object.values(widths).reduce((a, b) => a + b, 0), borderCollapse: "collapse", tableLayout: "fixed" }}>
            <colgroup>{COLUMNS.map((c) => <col key={c.key} style={{ width: widths[c.key] }} />)}</colgroup>
            <thead><tr>
              {COLUMNS.map((col) => (
                <th key={col.key} style={{ ...th, ...headerCellStyle }}>
                  <HeaderCell
                    trailing={col.filter && (
                      <ColumnFilter theme={t} label={col.label} type={col.filter.type} placeholder={col.filter.placeholder} options={col.filter.options}
                        value={colFilters[col.filter.field] || ""} onCommit={(v) => setColFilter(col.filter.field, v)} />
                    )}
                  >
                    <SortLabel theme={t} label={col.label} colKey={col.sortField} sortBy={sort.sortBy} sortDir={sort.sortDir} defaultDir={col.sort} onSort={handleSort} />
                  </HeaderCell>
                  <ResizeHandle colKey={col.key} startResize={startResize} resetWidth={resetWidth} theme={t} />
                </th>
              ))}
            </tr></thead>
            <tbody>
              {loading && <SkeletonTableRows rows={rows.length || 8} cols={SKELETON_COLS} rowHeight={34} cellPadding="12px 14px" />}
              {!loading && rows.length === 0 && (
                <tr><td style={{ ...td, color: t.textMuted }} colSpan={COLUMNS.length}>
                  {filtered ? "No day matches." : "No pitch has been sent yet."}
                </td></tr>
              )}
              {!loading && rows.map((r) => (
                <tr key={r.day}
                    onMouseEnter={(e) => { e.currentTarget.style.background = t.surfaceAlt; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}>
                  {COLUMNS.map((col) => <td key={col.key} style={td}>{renderCell(col.key, r)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, fontSize: 12, color: t.textMuted }}>
        <span>{loading ? <Skeleton width={70} height={12} /> : total === 0 ? "No days" : `${pageStart}–${pageEnd} of ${total}`}</span>
        <div style={{ display: "flex", gap: 6 }}>
          <Btn size="sm" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Btn>
          <Btn size="sm" variant="secondary" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</Btn>
        </div>
      </div>
    </div>
  );
}
