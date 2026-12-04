import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { BrandLink } from "../components/brand/BrandLink";
import { useTheme } from "../contexts/ThemeContext";
import { api, friendlyNumber } from "../lib/api";
import { Card } from "../components/ui/Card";
import { Btn } from "../components/ui/Button";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { SkeletonTableRows, SkeletonTable, SkeletonPills } from "../components/ui/Skeleton";
import { useColumnWidths, useColumnOrder, ResizeHandle, DragHandle, ColumnFilter, fitWidths } from "../components/table/tableTools";
import CreatorMatchesModal from "../components/campaigns/CreatorMatchesModal";
import { Avatar } from "../components/pitch/PitchParts";

const STATUS_COLORS = {
  Rejected:          { bg: "#FEE2E2", fg: "#991B1B", bgDark: "#3F1313", fgDark: "#FCA5A5" },
  Ended:             { bg: "#F3F4F6", fg: "#4B5563", bgDark: "#1F2937", fgDark: "#9CA3AF" },
  Invited:           { bg: "#F3E8FF", fg: "#6B21A8", bgDark: "#2A1B47", fgDark: "#C4B5FD" },
  Applied:           { bg: "#FEF3C7", fg: "#92400E", bgDark: "#3B2A0E", fgDark: "#FCD34D" },
  Accepted:          { bg: "#DBEAFE", fg: "#1E40AF", bgDark: "#0F2547", fgDark: "#93C5FD" },
  "Sample Accepted": { bg: "#CCFBF1", fg: "#115E59", bgDark: "#0E2E2A", fgDark: "#5EEAD4" },
  Shipped:           { bg: "#E0E7FF", fg: "#3730A3", bgDark: "#1E1B47", fgDark: "#A5B4FC" },
  Posted:            { bg: "#FCE7F3", fg: "#9D174D", bgDark: "#3F0F26", fgDark: "#F9A8D4" },
  Sold:              { bg: "#D1FAE5", fg: "#065F46", bgDark: "#0E2E22", fgDark: "#6EE7B7" },
  "Hidden from brand": { bg: "#F3F4F6", fg: "#4B5563", bgDark: "#1F2937", fgDark: "#9CA3AF" },
};

const CREATOR_PAGE_SIZE = 25;

const PAGE_SIZE = 25;

// The exact bottleneck_label values the campaigns query emits, so the filter
// matches whole labels rather than substrings. "empty" is the healthy case
// (no bottleneck label at all).
const BOTTLENECK_OPTIONS = [
  { value: "is:No outreach",                 label: "No outreach" },
  { value: "is:Awaiting invite responses",   label: "Awaiting invite responses" },
  { value: "is:No acceptances",              label: "No acceptances" },
  { value: "is:Brand: accepted, not shipped", label: "Accepted, not shipped" },
  { value: "is:Brand: not shipping",         label: "Not shipping" },
  { value: "is:Content: no sales",           label: "No sales" },
  { value: "empty",                          label: "No bottleneck" },
];

// Default column widths in px (roughly the old percent layout at ~1200px).
// The expand-chevron column is fixed — not resizable, and (below) not
// draggable either: it's a row-expand affordance tied to its leading
// position, not a data column someone would want to move.
const COLUMNS = [
  { key: "expand",            width: 28, resizable: false },
  { key: "campaign_name",     label: "Campaign", width: 200, fill: true, sortKey: "campaign_name", filter: { type: "text", extra: { placeholder: "Campaign name…" } } },
  { key: "brand_name",        label: "Brand", width: 160, sortKey: "brand_name", filter: { type: "text", extra: { placeholder: "Brand name…" } } },
  { key: "creators_invited",  label: "Invited", width: 100, num: true, sortKey: "creators_invited", filter: { type: "number" } },
  { key: "creators_applied",  label: "Applied", width: 100, num: true, sortKey: "creators_applied", filter: { type: "number" } },
  { key: "creators_accepted", label: "Accepted", width: 90, num: true, sortKey: "creators_accepted", filter: { type: "number" } },
  { key: "samples_accepted",  label: "Sample acc.", width: 100, num: true, sortKey: "samples_accepted", filter: { type: "number", label: "Samples accepted" } },
  { key: "products_shipped",  label: "Shipped", width: 85, num: true, sortKey: "products_shipped", filter: { type: "number" } },
  { key: "clicks",            label: "Clicks", width: 80, num: true, sortKey: "clicks", filter: { type: "number" } },
  { key: "sales",             label: "Sales", width: 80, num: true, sortKey: "sales", filter: { type: "number" } },
  { key: "bottleneck",        label: "Bottleneck", width: 180, fill: true, sortKey: "bottleneck", filter: { type: "select", extra: { options: BOTTLENECK_OPTIONS } } },
  // Buttons, not data: pinned last (CAMPAIGNS_FIXED_KEYS) and not resizable.
  { key: "actions",           label: "Actions", width: 190, resizable: false },
];
// Each column at least as wide as its own header needs, with the slack going
// to the two `fill` columns. The hand-written numbers below are floors now
// rather than the answer: "Accepted" over a column of single digits still has
// to fit the word "Accepted".
const DEFAULT_WIDTHS = fitWidths(COLUMNS);
// The expand-chevron is the only column pinned out of dragging — see comment above.
const CAMPAIGNS_FIXED_KEYS = ["expand", "actions"];

// One switch, not eleven inline <Td>s — so the row body can map over
// whatever order the header is currently in instead of a hardcoded sequence
// that has to stay in lockstep with it by hand. Each case is exactly what
// used to sit directly in the JSX for that column.
function renderCampaignCell(key, c, { theme, mode, isOpen, bottleneck, setMatchesFor, canHide, discoverBusy, onDiscover }) {
  switch (key) {
    case "expand":
      return (
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" style={{ transition: "transform 0.15s", transform: isOpen ? "rotate(90deg)" : "rotate(0deg)" }}>
          <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      );
    case "campaign_name":
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span>{c.campaign_name || <em style={{ color: theme.textMuted }}>Untitled</em>}</span>
          {c.ops_hidden && <HiddenFromDiscoverPill by={c.ops_hidden_by} at={c.ops_hidden_at} />}
        </div>
      );
    case "brand_name":
      return <BrandLink userId={c.brand_user_id}>{c.brand_name || "—"}</BrandLink>;
    case "creators_invited":
      return <SplitCount theme={theme} total={c.creators_invited} ext={c.externals_invited} />;
    case "creators_applied":
      return <SplitCount theme={theme} total={c.creators_applied} ext={c.externals_applied} />;
    case "creators_accepted":
      return friendlyNumber(c.creators_accepted);
    case "samples_accepted":
      return friendlyNumber(c.samples_accepted);
    case "products_shipped":
      return friendlyNumber(c.products_shipped);
    case "clicks":
      return friendlyNumber(c.clicks);
    case "sales":
      return friendlyNumber(c.sales);
    case "bottleneck":
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {bottleneck ? <BottleneckBadge theme={theme} mode={mode} label={bottleneck.label} tone={bottleneck.tone} /> : <span style={{ color: theme.textMuted }}>—</span>}
          <button
            onClick={(e) => { e.stopPropagation(); setMatchesFor(c); }}
            title="Rank the creator base against this campaign"
            style={{
              height: 22, padding: "0 8px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit",
              fontSize: 11, fontWeight: 600, whiteSpace: "nowrap",
              border: `1px solid ${theme.border}`, background: theme.surface, color: theme.textMid,
            }}
          >Find creators</button>
        </div>
      );
    case "actions":
      // Header left, the buttons grouped right.
      return (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
          <Btn
            size="sm"
            variant={c.ops_hidden ? "solid" : "secondary"}
            loading={discoverBusy}
            disabled={!canHide}
            onClick={(e) => { e.stopPropagation(); onDiscover(c); }}
            title={!canHide
              ? "The main app on this database can’t hide campaigns yet. It arrives with its next deploy."
              : c.ops_hidden
                ? "Put this campaign back in creators’ Discover"
                : "Take this campaign out of creators’ Discover. Nothing else about it changes."}
          >
            {c.ops_hidden ? "Show in Discover" : "Hide from Discover"}
          </Btn>
        </div>
      );
    default:
      return null;
  }
}

// "Hidden from Discover" next to the campaign's name: the amber of the HIDDEN
// pill on Users, so a hidden thing reads the same everywhere in ops.
function HiddenFromDiscoverPill({ by, at }) {
  const when = at ? new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
  const who = by ? String(by).replace(/^linkable-ops:/, "") : "";
  return (
    <span
      title={`Hidden from creators’ Discover${who ? ` by ${who}` : ""}${when ? ` on ${when}` : ""}. The brand still sees and runs it.`}
      style={{
        display: "inline-flex", alignItems: "center", flexShrink: 0,
        padding: "1px 6px", borderRadius: 999,
        fontSize: 9, fontWeight: 700, lineHeight: 1.5, letterSpacing: 0.3,
        color: "#B45309", background: "rgba(180, 83, 9, 0.12)",
        border: "1px solid rgba(180, 83, 9, 0.28)",
      }}
    >
      HIDDEN FROM DISCOVER
    </span>
  );
}

// Per-column cell style overrides that used to be written inline at each
// <Td> call site; everything not listed here keeps Td's default styling.
function campaignCellStyle(key, c, theme) {
  switch (key) {
    case "expand": return { width: 28, color: theme.textMuted };
    case "campaign_name": return { fontWeight: 500, color: theme.text };
    case "sales": return { fontWeight: c.sales > 0 ? 600 : 400, color: c.sales > 0 ? theme.text : theme.textMuted };
    default: return undefined;
  }
}

export default function CampaignsOpsPage() {
  const { theme, mode } = useTheme();
  const [campaigns, setCampaigns] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [expandedId, setExpandedId] = useState(null);
  const [creatorsById, setCreatorsById] = useState({});
  const [creatorsLoading, setCreatorsLoading] = useState(false);
  const [filter, setFilter] = useState("all");
  const [params] = useSearchParams();
  const [search, setSearch] = useState(() => params.get("search") || "");
  const [debouncedSearch, setDebouncedSearch] = useState(() => params.get("search") || "");
  const [sortBy, setSortBy] = useState("created");
  const [sortDir, setSortDir] = useState("desc");
  const [filters, setFilters] = useState({}); // per-column server-side filters
  const [matchesFor, setMatchesFor] = useState(null); // campaign whose creator shortlist is open
  const [canHide, setCanHide] = useState(true); // the main app's database has ops_hidden_campaigns
  const [discoverBusy, setDiscoverBusy] = useState(null); // campaign id whose Discover switch is in flight
  const [actionError, setActionError] = useState("");
  const { ask, dialog: confirmDialog } = useConfirm();

  const { widths, startResize, resetWidth } = useColumnWidths("ops-campaigns", DEFAULT_WIDTHS);
  const { orderedColumns, dragHandleProps, dropTargetProps, dragOverKey } = useColumnOrder("ops-campaigns", COLUMNS, CAMPAIGNS_FIXED_KEYS);
  // Fixed columns keep their width; the two `fill` columns share whatever is
  // left, so the table fits the card and only scrolls when it really must.
  const totalWidth = COLUMNS.reduce((sum, c) => sum + (c.fill ? 140 : (widths[c.key] || c.width)), 0);

  // One filter control for a header cell. The popover writes the operator
  // grammar the server parses (see server/lib/tableQuery.js).
  const colFilter = (key, type, label, extra = {}) => (
    <ColumnFilter
      theme={theme}
      type={type}
      label={label}
      value={filters[key] || ""}
      onCommit={(v) => handleFilter(key, v)}
      {...extra}
    />
  );

  const handleFilter = (key, value) => {
    setPage(0);
    setFilters((f) => {
      const next = { ...f };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  };

  const handleSort = (key) => {
    if (sortBy === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(key);
      // Numeric / severity columns are most useful descending; text ascending.
      setSortDir(["campaign_name", "brand_name"].includes(key) ? "asc" : "desc");
    }
    setPage(0);
  };

  // Debounce search input → server query
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  // Reset to first page when search changes
  useEffect(() => { setPage(0); }, [debouncedSearch]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setExpandedId(null);
    api.getOpsCampaigns({ limit: PAGE_SIZE, offset: page * PAGE_SIZE, search: debouncedSearch, sortBy, sortDir, filters, quick: filter === "all" ? undefined : filter })
      .then((res) => {
        setCampaigns(res.rows || []);
        setTotal(res.total || 0);
        setCanHide(res.canHide !== false);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [page, debouncedSearch, sortBy, sortDir, filters, filter]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // One page of a campaign's creators at a time; the server sends the total
  // and the whole campaign's funnel with it.
  const loadCreators = async (id, offset = 0) => {
    setCreatorsLoading(true);
    try {
      const data = await api.getOpsCampaignCreators(id, { limit: CREATOR_PAGE_SIZE, offset });
      setCreatorsById((prev) => ({ ...prev, [id]: data }));
    } catch (e) {
      setCreatorsById((prev) => ({ ...prev, [id]: { error: e.message } }));
    } finally { setCreatorsLoading(false); }
  };

  const toggleExpand = async (id) => {
    if (expandedId === id) { setExpandedId(null); return; }
    setExpandedId(id);
    if (!creatorsById[id]) await loadCreators(id, 0);
  };

  // Hide from Discover asks first (creators stop seeing it at once); Show in
  // Discover is the undo, so it doesn't.
  const handleDiscover = async (c) => {
    const hide = !c.ops_hidden;
    if (hide) {
      const ok = await ask({
        title: "Hide from Discover?",
        body: `${c.campaign_name || "This campaign"}${c.brand_name ? ` by ${c.brand_name}` : ""} leaves Discover and every list creators see, and creators can’t apply to it on their own any more. Nothing else changes: the brand still sees and runs it, and creators already on it keep working. You can show it again at any time.`,
        confirmLabel: "Hide from Discover",
        danger: true,
      });
      if (!ok) return;
    }
    setActionError("");
    setDiscoverBusy(c.id);
    try {
      const res = await api.setCampaignDiscoverHidden(c.id, hide);
      const next = { ops_hidden: res.hidden, ops_hidden_by: res.hidden_by || null, ops_hidden_at: res.hidden_at || null };
      if (filter === "hidden" && !res.hidden) {
        // Shown again: it no longer belongs under "Hidden from Discover".
        setCampaigns((rows) => rows.filter((r) => r.id !== c.id));
        setTotal((t) => Math.max(0, t - 1));
      } else {
        setCampaigns((rows) => rows.map((r) => (r.id === c.id ? { ...r, ...next } : r)));
      }
    } catch (e) {
      setActionError(`${c.campaign_name || "That campaign"}: ${e.message}`);
    } finally {
      setDiscoverBusy(null);
    }
  };

  // "Hide from brand" asks first (the application leaves the brand's
  // Applicants at once); "Show to brand" is the undo, so it doesn't.
  const [brandBusy, setBrandBusy] = useState(null);
  const handleBrandVisibility = async (campaign, cr) => {
    const hide = !cr.hidden_from_brand;
    const who = cr.instagram_username ? `@${cr.instagram_username}` : cr.creator_name || "This creator";
    if (hide) {
      const ok = await ask({
        title: "Hide this application from the brand?",
        body: `${who}’s application to ${campaign.campaign_name || "this campaign"} leaves the brand’s Applicants, counts and emails. The creator still sees it as sent and isn’t told. You can show it again at any time.`,
        confirmLabel: "Hide from brand",
        danger: true,
      });
      if (!ok) return;
    }
    setActionError("");
    setBrandBusy(cr.link_id);
    try {
      const res = await api.setApplicationBrandHidden(campaign.id, cr.link_id, hide);
      // The row and the funnel both come from the server: reload this page.
      await loadCreators(campaign.id, creatorsById[campaign.id]?.offset || 0);
      // The campaign's Applied count is what the brand sees.
      setCampaigns((rows) => rows.map((r) => (r.id === campaign.id
        ? { ...r, creators_applied: Math.max(0, Number(r.creators_applied || 0) + (res.hidden_from_brand ? -1 : 1)) }
        : r)));
    } catch (e) {
      setActionError(`${who}: ${e.message}`);
    } finally {
      setBrandBusy(null);
    }
  };

  // Quick-filter chips are applied server-side (see QUICK_FILTERS in ops.js), so the
  // total, the pager and the empty state all describe the filtered set.
  const filtered = campaigns;

  if (error) return (
    <Card><div style={{ color: theme.text }}>Failed to load campaigns: {error}</div></Card>
  );

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, color: theme.text, margin: 0 }}>Campaign Operations</h1>
        <p style={{ fontSize: 13, color: theme.textMuted, margin: "4px 0 0" }}>
          Live campaigns only (paused and ended ones are not listed). Find what's blocking sales, and click a row for per-creator status.
        </p>
      </div>


      {/* Filters */}
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search campaign or brand..."
          style={{
            flex: "1 1 240px", maxWidth: 320, height: 34, padding: "0 12px",
            borderRadius: 8, border: `1px solid ${theme.border}`,
            background: theme.surface, color: theme.text, fontSize: 13, outline: "none",
          }}
        />
        {[
          ["all", "All"],
          ["no-applications", "No applications"],
          ["stuck-shipping", "Stuck shipping"],
          ["no-sales", "No sales yet"],
          ["hidden", "Hidden from Discover"],
        ].map(([k, label]) => (
          <button
            key={k}
            onClick={() => { setFilter(k); setPage(0); }}
            style={{
              height: 34, padding: "0 12px", borderRadius: 8, fontSize: 12, fontWeight: 500,
              border: `1px solid ${filter === k ? theme.text : theme.border}`,
              background: filter === k ? theme.text : theme.surface,
              color: filter === k ? theme.surface : theme.textMid,
              cursor: "pointer", transition: "all 0.12s",
            }}
          >{label}</button>
        ))}
      </div>

      {actionError && (
        <div role="alert" style={{
          marginBottom: 12, padding: "10px 14px", borderRadius: 8, fontSize: 13,
          border: "1px solid rgba(220, 38, 38, 0.3)", background: "rgba(220, 38, 38, 0.08)", color: theme.text,
        }}>{actionError}</div>
      )}
      {confirmDialog}

      {matchesFor && (
        <CreatorMatchesModal campaign={matchesFor} onClose={() => setMatchesFor(null)} />
      )}

      {/* Campaigns table */}
      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", minWidth: totalWidth, borderCollapse: "collapse", fontSize: 13, tableLayout: "fixed" }}>
            <colgroup>
              {orderedColumns.map((c) => (
                <col key={c.key} style={c.fill ? { minWidth: 140 } : { width: widths[c.key] || c.width }} />
              ))}
            </colgroup>
            <thead>
              <tr style={{ background: theme.bg }}>
                {orderedColumns.map((col) => (
                  <Th
                    key={col.key}
                    theme={theme}
                    num={col.num}
                    sortKey={col.sortKey}
                    sortBy={sortBy}
                    sortDir={sortDir}
                    onSort={handleSort}
                    resize={col.resizable === false ? undefined : { colKey: col.key, startResize, resetWidth }}
                    filter={col.filter ? colFilter(col.key, col.filter.type, col.filter.label || col.label, col.filter.extra) : undefined}
                    dragHandle={!CAMPAIGNS_FIXED_KEYS.includes(col.key) ? <DragHandle colKey={col.key} dragHandleProps={dragHandleProps} theme={theme} /> : undefined}
                    dropTarget={dropTargetProps(col.key)}
                    highlight={dragOverKey === col.key}
                  >{col.label}</Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && <SkeletonTableRows rows={8} cols={["expand", "text", "text", "num", "num", "num", "num", "num", "num", "num", "pill", "pill"]} theme={theme} />}
              {!loading && filtered.length === 0 && (
                <tr><td colSpan={orderedColumns.length} style={{ padding: 24, textAlign: "center", color: theme.textMuted }}>
                  {filter === "hidden"
                    ? "No live campaign is hidden from Discover."
                    : "No live campaigns match. Paused and ended campaigns are never listed here."}
                </td></tr>
              )}
              {filtered.map((c) => {
                const isOpen = expandedId === c.id;
                const bottleneck = c.bottleneck_label ? { label: c.bottleneck_label, tone: SEVERITY_TONE[c.bottleneck_severity] || "info" } : computeBottleneck(c);
                return (
                  <CampaignRows key={c.id}>
                    <tr
                      onClick={() => toggleExpand(c.id)}
                      style={{
                        borderTop: `1px solid ${theme.border}`,
                        cursor: "pointer",
                        background: isOpen ? theme.accentLight : "transparent",
                        transition: "background 0.12s",
                      }}
                      onMouseEnter={(e) => { if (!isOpen) e.currentTarget.style.background = theme.accentLight; }}
                      onMouseLeave={(e) => { if (!isOpen) e.currentTarget.style.background = "transparent"; }}
                    >
                      {orderedColumns.map((col) => (
                        <Td key={col.key} theme={theme} num={col.num} style={campaignCellStyle(col.key, c, theme)}>
                          {renderCampaignCell(col.key, c, {
                            theme, mode, isOpen, bottleneck, setMatchesFor,
                            canHide, discoverBusy: discoverBusy === c.id, onDiscover: handleDiscover,
                          })}
                        </Td>
                      ))}
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={orderedColumns.length} style={{ padding: 0, background: mode === "dark" ? "#0d0d0d" : "#FAFAFA", borderTop: `1px solid ${theme.border}` }}>
                          <CreatorTable
                            theme={theme}
                            mode={mode}
                            data={creatorsById[c.id]}
                            loading={creatorsLoading && !creatorsById[c.id]}
                            paging={creatorsLoading}
                            busyLinkId={brandBusy}
                            onBrandVisibility={(cr) => handleBrandVisibility(c, cr)}
                            onPage={(offset) => loadCreators(c.id, offset)}
                          />
                        </td>
                      </tr>
                    )}
                  </CampaignRows>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Pagination */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12, fontSize: 12, color: theme.textMuted }}>
        <div>
          {total === 0 ? "0 campaigns" : (
            <>Showing <b style={{ color: theme.text }}>{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)}</b> of <b style={{ color: theme.text }}>{total.toLocaleString()}</b></>
          )}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <PageBtn theme={theme} onClick={() => setPage(0)} disabled={page === 0}>«</PageBtn>
          <PageBtn theme={theme} onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>‹ Prev</PageBtn>
          <span style={{ padding: "0 8px" }}>Page {page + 1} of {totalPages}</span>
          <PageBtn theme={theme} onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}>Next ›</PageBtn>
          <PageBtn theme={theme} onClick={() => setPage(totalPages - 1)} disabled={page >= totalPages - 1}>»</PageBtn>
        </div>
      </div>
    </div>
  );
}

function PageBtn({ theme, onClick, disabled, children }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        height: 30, padding: "0 10px", borderRadius: 6,
        border: `1px solid ${theme.border}`,
        background: theme.surface, color: disabled ? theme.textMuted : theme.text,
        fontSize: 12, fontWeight: 500, cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.5 : 1, transition: "all 0.12s",
      }}
    >{children}</button>
  );
}

function CampaignRows({ children }) {
  return <>{children}</>;
}

// Combined total; when external (email-invited) creators are part of it, a
// dotted underline + tooltip exposes the platform/external split without
// cluttering the cell. The full split is visible in the expanded funnel.
function SplitCount({ theme, total, ext }) {
  const t = Number(total || 0);
  const e = Number(ext || 0);
  if (e === 0) return friendlyNumber(t);
  return (
    <span
      title={`${t - e} platform · ${e} external (email)`}
      style={{
        cursor: "help",
        textDecorationLine: "underline", textDecorationStyle: "dotted",
        textDecorationColor: theme.textMuted, textUnderlineOffset: 3,
      }}
    >{friendlyNumber(t)}</span>
  );
}

// Server rows carry bottleneck_label/bottleneck_severity (same rules, evaluated in
// SQL so sorting matches the badge); this is the fallback for older payloads.
const SEVERITY_TONE = { 3: "danger", 2: "warn", 1: "info" };
function computeBottleneck(c) {
  const invited = Number(c.creators_invited || 0);
  const applied = Number(c.creators_applied || 0);
  const accepted = Number(c.creators_accepted || 0);
  // External (email-invited) creators never get a sample shipped, so shipping is judged on platform acceptances.
  const platformAccepted = accepted - Number(c.externals_accepted || 0);
  const samplesAccepted = Number(c.samples_accepted || 0);
  const shipped = Number(c.products_shipped || 0);
  const sales = Number(c.sales || 0);
  if (applied === 0 && invited === 0) return { label: "No outreach", tone: "warn" };
  if (applied === 0) return { label: "Awaiting invite responses", tone: "info" };
  if (accepted === 0) return { label: "No acceptances", tone: "warn" };
  if (samplesAccepted > 0 && shipped < samplesAccepted) return { label: "Brand: accepted, not shipped", tone: "danger" };
  if (shipped < platformAccepted) return { label: "Brand: not shipping", tone: "danger" };
  if (sales === 0) return { label: "Content: no sales", tone: "info" };
  return null;
}

function BottleneckBadge({ theme, mode, label, tone }) {
  const palette = {
    danger: { bg: "#FEE2E2", fg: "#991B1B", bgDark: "#3F1313", fgDark: "#FCA5A5" },
    warn:   { bg: "#FEF3C7", fg: "#92400E", bgDark: "#3B2A0E", fgDark: "#FCD34D" },
    info:   { bg: "#DBEAFE", fg: "#1E40AF", bgDark: "#0F2547", fgDark: "#93C5FD" },
  }[tone] || { bg: theme.accentLight, fg: theme.text };
  return (
    <span style={{
      display: "inline-block", padding: "3px 8px", borderRadius: 12,
      fontSize: 11, fontWeight: 600, whiteSpace: "nowrap",
      background: mode === "dark" ? palette.bgDark : palette.bg,
      color: mode === "dark" ? palette.fgDark : palette.fg,
    }}>{label}</span>
  );
}

function CreatorTable({ theme, mode, data, loading, paging, busyLinkId, onBrandVisibility, onPage }) {
  if (loading) return (
    // Stage funnel pills, then the same six-column creator table.
    <div style={{ padding: "12px 16px 16px" }}>
      <SkeletonPills count={5} height={24} widths={[96, 88, 104, 110, 92]} />
      <SkeletonTable
        rows={4}
        fontSize={12}
        headerBackground="transparent"
        cellPadding="8px 10px"
        style={{ marginTop: 10 }}
        columns={[
          { key: "creator", label: "Creator", kind: "text" },
          { key: "followers", label: "Followers", kind: "num" },
          { key: "engagement", label: "Engagement", kind: "num" },
          { key: "country", label: "Country", kind: "text" },
          { key: "who", label: "Gender · age", kind: "text" },
          { key: "source", label: "Source", kind: "pill" },
          { key: "status", label: "Status", kind: "pill" },
          { key: "sample", label: "Sample status", kind: "text" },
          { key: "clicks", label: "Clicks", kind: "num" },
          { key: "sales", label: "Sales", kind: "num" },
          { key: "actions", label: "Actions", kind: "text" },
        ]}
      />
    </div>
  );
  if (!data) return null;
  if (data.error) return <div style={{ padding: 16, color: theme.text }}>{data.error}</div>;
  const creators = data.rows || [];
  const total = Number(data.total) || 0;
  if (total === 0) return <div style={{ padding: 24, textAlign: "center", color: theme.textMuted }}>No creators yet for this campaign.</div>;
  const offset = Number(data.offset) || 0;
  const pageSize = Number(data.limit) || CREATOR_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.floor(offset / pageSize);

  return (
    <div style={{ padding: "12px 16px 16px" }}>
      {/* Stage funnel summary: the whole campaign, not just this page. */}
      <StageFunnel theme={theme} mode={mode} funnel={data.funnel} />

      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, marginTop: 10 }}>
        <thead>
          <tr style={{ color: theme.textMuted, textAlign: "left" }}>
            <Th theme={theme} sub>Creator</Th>
            <Th theme={theme} sub num>Followers</Th>
            <Th theme={theme} sub num>Engagement</Th>
            <Th theme={theme} sub>Country</Th>
            <Th theme={theme} sub>Gender · age</Th>
            <Th theme={theme} sub>Source</Th>
            <Th theme={theme} sub>Status</Th>
            <Th theme={theme} sub>Sample status</Th>
            <Th theme={theme} sub num>Clicks</Th>
            <Th theme={theme} sub num>Sales</Th>
            <Th theme={theme} sub>Actions</Th>
          </tr>
        </thead>
        <tbody>
          {creators.map((cr) => (
            <tr key={cr.link_id} style={{ borderTop: `1px solid ${theme.border}` }}>
              <Td theme={theme} style={{ color: theme.text, fontWeight: 500, verticalAlign: "middle" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <Avatar src={cr.creator_avatar} name={cr.creator_name} size={28} />
                  <span style={{ minWidth: 0 }}>
                    {cr.creator_name}
                    {cr.instagram_username && (
                      <span style={{ marginLeft: 6, color: theme.textMuted, fontWeight: 400 }}>@{cr.instagram_username}</span>
                    )}
                  </span>
                </div>
              </Td>
              {/* Key stats (Luca, 4 Dec 2026): Instagram followers and engagement, where she is, who she is. */}
              <Td theme={theme} num style={{ whiteSpace: "nowrap" }}>{cr.followers ? compactCount(cr.followers) : <Dash theme={theme} />}</Td>
              <Td theme={theme} num style={{ whiteSpace: "nowrap" }}>{cr.engagement ? `${cr.engagement.toFixed(1)}%` : <Dash theme={theme} />}</Td>
              <Td theme={theme} style={{ whiteSpace: "nowrap" }}>{cr.country || <Dash theme={theme} />}</Td>
              <Td theme={theme} style={{ whiteSpace: "nowrap" }}>
                {cr.gender || cr.age ? [cr.gender, cr.age].filter(Boolean).join(" · ") : <Dash theme={theme} />}
              </Td>
              <Td theme={theme}><SourceBadge theme={theme} source={cr.source} /></Td>
              <Td theme={theme}><StatusPill theme={theme} mode={mode} status={cr.status} /></Td>
              <Td theme={theme}>{cr.source === "external" ? <span style={{ color: theme.textMuted }}>—</span> : <SampleStatus theme={theme} v={cr.sample_request_status} />}</Td>
              <Td theme={theme} num>{cr.source === "external" ? <span style={{ color: theme.textMuted }}>—</span> : friendlyNumber(cr.clicks)}</Td>
              <Td theme={theme} num style={{ fontWeight: cr.sales > 0 ? 600 : 400, color: cr.sales > 0 ? theme.text : theme.textMuted }}>{cr.source === "external" ? "—" : friendlyNumber(cr.sales)}</Td>
              {/* Header left, the button grouped right, the column hugging it. */}
              <Td theme={theme} style={{ width: 1, whiteSpace: "nowrap", verticalAlign: "middle" }}>
                {cr.can_hide_from_brand && (
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                    <Btn
                      size="sm"
                      variant={cr.hidden_from_brand ? "solid" : "secondary"}
                      loading={busyLinkId === cr.link_id}
                      onClick={(e) => { e.stopPropagation(); onBrandVisibility(cr); }}
                      title={cr.hidden_from_brand
                        ? "Put this application back in the brand’s Applicants"
                        : "Take this application out of the brand’s Applicants. The creator isn’t told."}
                    >
                      {cr.hidden_from_brand ? "Show to brand" : "Hide from brand"}
                    </Btn>
                  </div>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </table>
      {pages > 1 && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 10, fontSize: 12, color: theme.textMuted }}>
          <span>
            Showing <b style={{ color: theme.text }}>{offset + 1}–{Math.min(offset + pageSize, total)}</b> of <b style={{ color: theme.text }}>{total.toLocaleString()}</b> creators
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <PageBtn theme={theme} onClick={() => onPage((current - 1) * pageSize)} disabled={paging || current === 0}>‹ Prev</PageBtn>
            <span style={{ padding: "0 8px" }}>Page {current + 1} of {pages}</span>
            <PageBtn theme={theme} onClick={() => onPage((current + 1) * pageSize)} disabled={paging || current >= pages - 1}>Next ›</PageBtn>
          </div>
        </div>
      )}
    </div>
  );
}

function Dash({ theme }) {
  return <span style={{ color: theme.textMuted }}>—</span>;
}

// 49705 → "49.7k", 1250000 → "1.3M".
function compactCount(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(n);
}

function StageFunnel({ theme, mode, funnel }) {
  // Counted on the server over every creator on the campaign (all pages).
  const f = funnel || {};
  const counts = {
    Invited: f.invited || 0, Applied: f.applied || 0, Accepted: f.accepted || 0,
    "Sample Accepted": f.sample_accepted || 0, Shipped: f.shipped || 0, Sold: f.sold || 0,
  };
  // External (email-invited, not-yet-Linkable) creators' share, for their own pills.
  const ext = { Invited: f.invited_external || 0, Applied: f.applied_external || 0 };
  const hidden = f.hidden || 0;
  const linearStages = ["Accepted", "Sample Accepted", "Shipped", "Sold"];
  const pillStyle = (s) => ({
    display: "inline-flex", alignItems: "center", gap: 6,
    padding: "4px 10px", borderRadius: 14,
    background: mode === "dark" ? STATUS_COLORS[s].bgDark : STATUS_COLORS[s].bg,
    color: mode === "dark" ? STATUS_COLORS[s].fgDark : STATUS_COLORS[s].fg,
    fontSize: 11, fontWeight: 600,
    whiteSpace: "nowrap",
  });
  // External entries get the same colors as their platform counterpart but a
  // dashed outline instead of a fill, so the two sources read apart at a glance.
  const extPillStyle = (s) => ({
    ...pillStyle(s),
    background: "transparent",
    border: `1.5px dashed ${mode === "dark" ? STATUS_COLORS[s].fgDark : STATUS_COLORS[s].fg}`,
    padding: "2.5px 8.5px",
  });

  // Two waiting states, not two sources: "Awaiting creator" is a brand invite the
  // creator has not answered; once they respond the link moves to "Awaiting brand",
  // which is also where creator-initiated applications land. Both merge into Accepted.
  const entries = [
    { key: "inv",     label: "Awaiting creator", title: "Brand invited them; the creator has not responded yet", count: counts.Invited - ext.Invited, style: pillStyle("Invited") },
    ...(ext.Invited > 0 ? [{ key: "ext-inv", label: "Awaiting creator (external)", title: "Invited by email; not a Linkable user yet", count: ext.Invited, style: extPillStyle("Invited") }] : []),
    { key: "app",     label: "Awaiting brand", title: "Creator applied, or answered an invite; waiting on the brand to accept or reject", count: counts.Applied - ext.Applied, style: pillStyle("Applied") },
    ...(ext.Applied > 0 ? [{ key: "ext-app", label: "Awaiting brand (external)", title: "External creator responded; waiting on the brand", count: ext.Applied, style: extPillStyle("Applied") }] : []),
    ...(hidden > 0 ? [{ key: "hidden", label: "Hidden from brand", title: "Applications the brand never sees: outside the campaign's requirements, or hidden by an admin", count: hidden, style: pillStyle("Hidden from brand") }] : []),
  ];

  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
        {entries.map((e) => (
          <span key={e.key} style={e.style} title={e.title}>{e.label} <span style={{ opacity: 0.8 }}>· {e.count}</span></span>
        ))}
      </div>
      <EntryMergeConnector color={theme.textMuted} count={entries.length} />

      {linearStages.map((s, i) => (
        <div key={s} style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={pillStyle(s)}>{s} <span style={{ opacity: 0.8 }}>· {counts[s]}</span></span>
          {i < linearStages.length - 1 && <span style={{ color: theme.textMuted }}>→</span>}
        </div>
      ))}
    </div>
  );
}

function EntryMergeConnector({ color, count = 2 }) {
  // One curve per entry pill (left, vertically stacked) converging into a short
  // horizontal segment with a chevron, pointing into the Accepted pill on the right.
  const spacing = 27; // pill height (~23px) + column gap (4px)
  const height = count * spacing;
  const cy = height / 2;
  const ys = Array.from({ length: count }, (_, i) => spacing / 2 + i * spacing);
  return (
    <svg width="36" height={height} viewBox={`0 0 36 ${height}`} fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
      {ys.map((y) => (
        <path key={y} d={`M 0 ${y} Q 18 ${y}, 24 ${cy}`} stroke={color} strokeWidth="1.5" fill="none" strokeLinecap="round" />
      ))}
      <path d={`M 24 ${cy} L 30 ${cy}`} stroke={color} strokeWidth="1.5" fill="none" strokeLinecap="round" />
      <path d={`M 28 ${cy - 3} L 32 ${cy} L 28 ${cy + 3}`} stroke={color} strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function StatusPill({ theme, mode, status }) {
  const c = STATUS_COLORS[status] || { bg: theme.accentLight, fg: theme.text, bgDark: theme.accentLight, fgDark: theme.text };
  return (
    <span style={{
      display: "inline-block", padding: "3px 8px", borderRadius: 12,
      fontSize: 11, fontWeight: 600,
      background: mode === "dark" ? c.bgDark : c.bg,
      color: mode === "dark" ? c.fgDark : c.fg,
    }}>{status}</span>
  );
}

function SourceBadge({ theme, source }) {
  const isExt = source === "external";
  return (
    <span style={{
      display: "inline-block", padding: "2px 8px", borderRadius: 10,
      fontSize: 10, fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.4,
      border: `1px solid ${theme.border}`,
      color: isExt ? theme.textMuted : theme.textMid,
      background: isExt ? "transparent" : theme.accentLight,
    }}>{isExt ? "External" : "Platform"}</span>
  );
}

function YN({ theme, v }) {
  return v
    ? <span style={{ color: theme.text, fontWeight: 500 }}>Yes</span>
    : <span style={{ color: theme.textMuted }}>—</span>;
}

function SampleStatus({ theme, v }) {
  if (!v) return <span style={{ color: theme.textMuted }}>—</span>;
  const label = v.charAt(0).toUpperCase() + v.slice(1);
  return <span style={{ color: theme.text, fontWeight: 500 }}>{label}</span>;
}

function Th({ children, theme, num, sub, sortKey, sortBy, sortDir, onSort, resize, filter, dragHandle, dropTarget, highlight }) {
  const isSortable = !!sortKey && !!onSort;
  const isActive = isSortable && sortBy === sortKey;
  const arrow = !isActive ? "" : (sortDir === "asc" ? " ↑" : " ↓");
  const baseStyle = {
    position: "relative", // anchor for the ResizeHandle
    textAlign: num ? "right" : "left",
    padding: sub ? "8px 10px" : "12px 12px",
    fontSize: sub ? 10 : 11, fontWeight: 600,
    textTransform: "uppercase", letterSpacing: 0.5,
    color: isActive ? theme.text : theme.textMuted,
    cursor: isSortable ? "pointer" : "default",
    userSelect: "none",
    whiteSpace: "nowrap",
    // Clipped: the columns have fixed widths, so a heading longer than its own
    // column printed itself over the next one's.
    overflow: "hidden",
    background: highlight ? theme.accentLight : undefined,
  };
  return (
    <th
      style={baseStyle}
      onClick={isSortable ? () => onSort(sortKey) : undefined}
      onMouseEnter={isSortable ? (e) => { e.currentTarget.style.color = theme.text; } : undefined}
      onMouseLeave={isSortable ? (e) => { e.currentTarget.style.color = isActive ? theme.text : theme.textMuted; } : undefined}
      {...dropTarget}
    >
      {/* The grip, the sort arrow and the funnel keep their size; the label is
          what gives way when the column is dragged narrow. */}
      <span style={{
        display: "flex", alignItems: "center", minWidth: 0,
        justifyContent: num ? "flex-end" : "flex-start",
      }}>
        {dragHandle}
        <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {children}{arrow}
        </span>
        {filter}
      </span>
      {resize && (
        /* Swallow clicks from the handle so drag/reset never triggers the header sort. */
        <span onClick={(e) => e.stopPropagation()}>
          <ResizeHandle colKey={resize.colKey} startResize={resize.startResize} resetWidth={resize.resetWidth} theme={theme} />
        </span>
      )}
    </th>
  );
}

function Td({ children, theme, num, style = {} }) {
  return (
    <td style={{
      padding: "12px 12px",
      textAlign: num ? "right" : "left",
      color: theme.textMid,
      wordBreak: "break-word",
      verticalAlign: "top",
      ...style,
    }}>{children}</td>
  );
}

function Kpi({ theme, label, value, highlight }) {
  return (
    <div style={{
      background: theme.surface, border: `1px solid ${theme.border}`, borderRadius: 10,
      padding: "12px 14px",
    }}>
      <div style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5, color: theme.textMuted }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, color: highlight ? theme.text : theme.text, marginTop: 4 }}>{friendlyNumber(value)}</div>
    </div>
  );
}

