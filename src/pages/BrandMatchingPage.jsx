// Brand matching numbers: the performance tracking of Federico's "AI Brand
// Matching: Product Brief" (15 Dec 2026), section 13.
//
// The brief's eleven KPIs over the last 7, 30 or 90 days, counted by the
// server from the main app's database (server/lib/brand-matching-numbers.js),
// by category and by country where that says something, and the brands in
// stock per category and market against the brief's 24. Read-only: there is
// nothing to switch or send here.

import { useCallback, useEffect, useState } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { api, friendlyDate } from "../lib/api";
import { Card } from "../components/ui/Card";
import { Btn } from "../components/ui/Button";
import { Skeleton } from "../components/ui/Skeleton";
import { HelpList, HelpTip } from "../components/gtm/QueueParts";
import { Banner } from "../components/pitch/PitchParts";
import {
  PERIOD_LABELS, kpiNumber, kpiAbout, breakdownColumns, breakdownRows, supplyCellText, switchLine,
} from "../components/gtm/brandMatching.js";

const HELP = [
  ["What this is", "The eleven numbers the brand matching brief asks us to track, read from the main app. Nothing here changes anything."],
  ["The period", "Each number covers the last 7, 30 or 90 days, up to now. The first one and the brands in stock are as of now."],
  ["By category and country", "A creator is counted under the first category on her profile and the country she gave at sign-up: UK, US or other."],
  ["Has matches", "A creator has matches when one of her first five categories has 4 or more brands she can be shown, based in her country or shipping to it. Brands she has already pitched are not taken out."],
  ["Not recorded yet", "The app does not keep this yet, so there is no number. Nothing on this page is estimated."],
  ["Brands in stock", "The brief asks for 24 brands for every category in the UK and the US. The supply job adds brands where there are fewer. A row shows on Discover from 4 brands."],
];

function Table({ head, children }) {
  const { theme: t } = useTheme();
  const cell = { padding: "8px 10px", fontSize: 12, textAlign: "right", whiteSpace: "nowrap", color: t.textMuted, fontWeight: 600 };
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>{head.map((h, i) => <th key={h} style={{ ...cell, textAlign: i === 0 ? "left" : "right" }}>{h}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function useCell() {
  const { theme: t } = useTheme();
  return { padding: "8px 10px", fontSize: 12, textAlign: "right", whiteSpace: "nowrap", borderTop: `1px solid ${t.border}` };
}

function KpiList({ kpis }) {
  const { theme: t } = useTheme();
  return (
    <div>
      {kpis.map((k, i) => (
        <div key={k.key} style={{ display: "flex", gap: 16, alignItems: "flex-start", padding: "14px 0", borderTop: i ? `1px solid ${t.border}` : "none" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              {k.label}
              <span style={{ fontWeight: 400, color: t.textMuted }}>{` · ${k.objective}${k.when === "now" ? " · now" : ""}`}</span>
            </div>
            <div style={{ fontSize: 12, color: k.error ? t.warning : t.textMid, marginTop: 3, lineHeight: 1.5 }}>{kpiAbout(k)}</div>
          </div>
          <div style={{ textAlign: "right", flexShrink: 0 }}>
            <div style={{ fontSize: k.recorded ? 20 : 13, fontWeight: 600, color: k.recorded ? t.text : t.textMuted }}>{kpiNumber(k)}</div>
            {k.detail && <div style={{ fontSize: 12, color: t.textMuted, marginTop: 2 }}>{k.detail}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Breakdown({ kpis, by, title }) {
  const cell = useCell();
  const columns = breakdownColumns(kpis, by);
  const rows = breakdownRows(kpis, by);
  if (!columns.length) return null;
  return (
    <Table head={[title, ...columns.map((c) => c.label)]}>
      {rows.map((r) => (
        <tr key={r.key}>
          <td style={{ ...cell, textAlign: "left", fontWeight: 600 }}>{r.label}</td>
          {r.cells.map((c) => <td key={c.key} style={cell} title={c.detail}>{c.text}</td>)}
        </tr>
      ))}
    </Table>
  );
}

function Supply({ supply }) {
  const { theme: t } = useTheme();
  const cell = useCell();
  const markets = supply.grid[0]?.cells.map((c) => c.market) || [];
  return (
    <>
      <div style={{ fontSize: 15, fontWeight: 600 }}>Brands in stock</div>
      <div style={{ fontSize: 12, color: t.textMid, margin: "3px 0 12px", lineHeight: 1.5 }}>
        {`Brands a creator can be shown for each category and country, against the brief’s ${supply.target}. A row shows on Discover from ${supply.row_min}.`}
      </div>
      {supply.error ? <div style={{ fontSize: 12, color: t.warning }}>{supply.error}</div> : (
        <Table head={["Category", ...markets.flatMap((m) => [`Brands, ${m}`, `Creators, ${m}`])]}>
          {supply.grid.map((g) => (
            <tr key={g.key}>
              <td style={{ ...cell, textAlign: "left", fontWeight: 600 }}>{g.label}</td>
              {g.cells.flatMap((c) => [
                <td key={`${c.market}-b`} style={{ ...cell, color: c.short > 0 ? t.warning : t.text }}>{supplyCellText(c, supply.target)}</td>,
                <td key={`${c.market}-c`} style={cell}>{c.creators.toLocaleString("en-GB")}</td>,
              ])}
            </tr>
          ))}
        </Table>
      )}

      <div style={{ fontSize: 13, fontWeight: 600, marginTop: 20 }}>The supply job’s last runs</div>
      {supply.runs_note ? <div style={{ fontSize: 12, color: t.textMid, marginTop: 6 }}>{supply.runs_note}</div> : (
        <div style={{ marginTop: 6 }}>
          <Table head={["When", "Category", "Country", "Had", "Stores found", "Brands kept", "Note"]}>
            {supply.runs.map((r, i) => (
              <tr key={`${r.at}-${i}`}>
                <td style={{ ...cell, textAlign: "left" }}>{friendlyDate(r.at)}</td>
                <td style={cell}>{r.category}</td>
                <td style={cell}>{r.market}</td>
                <td style={cell}>{r.available}</td>
                <td style={cell}>{r.found}</td>
                <td style={cell}>{r.kept}</td>
                <td style={{ ...cell, whiteSpace: "normal", textAlign: "left", color: t.textMid }}>{r.note}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </>
  );
}

export default function BrandMatchingPage() {
  const { theme: t } = useTheme();
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [by, setBy] = useState("by_category");

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setData(await api.getBrandMatchingNumbers(days)); } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [days]);
  useEffect(() => { load(); }, [load]);

  const notice = switchLine(data?.switches);
  const groups = [["by_category", "Category"], ["by_country", "Country"]];

  return (
    <div>
      <div style={{ marginBottom: 16, display: "flex", alignItems: "flex-start", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: t.text, margin: 0 }}>Brand matching numbers</h1>
          <p style={{ fontSize: 13, color: t.textMuted, margin: "4px 0 0", maxWidth: 760 }}>
            The eleven numbers the brand matching brief tracks, read from the main app.
          </p>
        </div>
        <HelpTip title="Brand matching numbers"><HelpList items={HELP} /></HelpTip>
      </div>

      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {notice && <Banner>{notice}</Banner>}

      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 14, flexWrap: "wrap" }}>
        {(data?.period.options || [7, 30, 90]).map((d) => (
          <Btn key={d} size="sm" variant={d === days ? "solid" : "secondary"} onClick={() => setDays(d)}>{PERIOD_LABELS[d] || `Last ${d} days`}</Btn>
        ))}
        <Btn size="sm" variant="secondary" style={{ marginLeft: "auto" }} onClick={load} disabled={loading}>Refresh</Btn>
      </div>

      {!data ? (
        !error && <Card style={{ padding: 20 }}><Skeleton width="100%" height={160} /></Card>
      ) : (
        <div style={{ opacity: loading ? 0.6 : 1 }}>
          <Card style={{ padding: "6px 20px", marginBottom: 16 }}>
            <KpiList kpis={data.kpis} />
          </Card>

          <Card style={{ padding: 20, marginBottom: 16 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
              {groups.map(([key, label]) => (
                <Btn key={key} size="sm" variant={by === key ? "solid" : "secondary"} onClick={() => setBy(key)}>{`By ${label.toLowerCase()}`}</Btn>
              ))}
            </div>
            <Breakdown kpis={data.kpis} by={by} title={groups.find(([key]) => key === by)[1]} />
            <div style={{ fontSize: 12, color: t.textMuted, marginTop: 12, lineHeight: 1.6 }}>
              A creator is counted under the first category on her profile and her country. A dash means there is nothing to count yet.
            </div>
          </Card>

          <Card style={{ padding: 20 }}>
            <Supply supply={data.supply} />
          </Card>
        </div>
      )}
    </div>
  );
}
