// The small, testable parts of the Brand matching numbers page.

export const PERIOD_LABELS = { 7: "Last 7 days", 30: "Last 30 days", 90: "Last 90 days" };

// Short headings for the table by category and by country.
export const SHORT_LABELS = {
  coverage: "Has matches", discover_to_pitch: "Discover to pitch", time_to_first_pitch: "Days to first pitch",
  email_click_rate: "Email clicks", pitches_per_creator: "Pitches each", reply_rate: "Brands replied",
  collaborations: "Collaborations", pro_conversions: "Pitch Pro",
};

/** A KPI's number as the page shows it: a dash when there is nothing to
 *  divide by yet, "Not recorded yet" when the app does not keep it. */
export function kpiNumber(row) {
  if (!row || row.recorded === false) return "Not recorded yet";
  const v = row.value;
  if (v == null) return "–";
  if (row.unit === "percent") return `${v}%`;
  if (row.unit === "days") return `${v} ${Number(v) === 1 ? "day" : "days"}`;
  return Number(v).toLocaleString("en-GB");
}

/** The line under a KPI's name: what it means, and what it leaves out. */
export function kpiAbout(row) {
  if (!row) return "";
  if (row.error) return row.error;
  if (row.recorded === false) return row.missing || "";
  return [row.meaning, row.caveat].filter(Boolean).join(" ");
}

/** The KPIs that are split, as the columns of the breakdown table. */
export function breakdownColumns(kpis, by) {
  return (kpis || []).filter((k) => k.recorded && !k.error && (k[by] || []).length > 0)
    .map((k) => ({ key: k.key, label: SHORT_LABELS[k.key] || k.label }));
}

/** The breakdown table's lines: one per category (or country), a cell per KPI. */
export function breakdownRows(kpis, by) {
  const columns = breakdownColumns(kpis, by);
  const first = (kpis || []).find((k) => k.key === columns[0]?.key);
  return (first?.[by] || []).map((group) => ({
    key: group.key, label: group.label,
    cells: columns.map((c) => {
      const kpi = kpis.find((k) => k.key === c.key);
      const cell = (kpi[by] || []).find((g) => g.key === group.key);
      return { key: c.key, text: kpiNumber(cell ? { ...cell, recorded: true } : null), detail: cell?.detail || "" };
    }),
  }));
}

/** "5 of 24", and what is still on its way. */
export function supplyCellText(cell, target = 24) {
  if (!cell) return "–";
  const waiting = cell.waiting > 0 ? `, ${cell.waiting} being checked` : "";
  return `${cell.available} of ${target}${waiting}`;
}

/** Whether brand matching and its supply job are on in the app, in a sentence. */
export function switchLine(switches) {
  if (!switches) return "";
  if (!switches.brand_matching) return "Brand matching is switched off in the app. Creators see Discover as it was before.";
  if (!switches.brand_supply) return "Brand matching is on. The supply job is switched off, so no new brands are being added.";
  return "";
}
