import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { useDbTarget } from "../contexts/DbTargetContext";
import { api, friendlyDate, friendlyNumber } from "../lib/api";
import { TabBar } from "../components/ui/TabBar";
import { Input } from "../components/ui/Input";
import { Btn } from "../components/ui/Button";
import { Skeleton, SkeletonGridRows } from "../components/ui/Skeleton";
import { Select } from "../components/ui/Select";
import { Pagination } from "../components/ui/Pagination";
import { useNow } from "../lib/useNow";
import { useSearchParams } from "react-router-dom";
import { BrandLink } from "../components/brand/BrandLink";
import GrantTrialModal from "../components/trials/GrantTrialModal";
import { planLabel } from "../components/trials/planConfig";
import ManageBrandModal from "../components/users/ManageBrandModal";
import { isCardPlan, cardPlanName, cardStatusLabel } from "../lib/cardPlans";
import { SIGNUP_SOURCE_OPTIONS, signupSourceLabel, signupSourceTitle } from "../lib/signupSources";
import { useConfirm } from "../components/ui/ConfirmDialog";
import {
  useColumnWidths, gridTemplate, ResizeHandle, SortLabel, nextSort, ColumnFilter,
  useColumnOrder, DragHandle, describeFilter,
} from "../components/table/tableTools";

const TABS = [["brands", "Brands"], ["creators", "Creators"], ["deleted", "Deleted"]];

// Most recently active first: the operator almost always wants the people who
// are actually using the product right now, not whoever signed up last.
const DEFAULT_SORT = { sortBy: "last_sign_in", sortDir: "desc" };

// Sorting and filtering are SERVER-side: `key` must exist in the endpoint's
// whitelists (BRAND_SORTS/BRAND_FILTERS etc. in server/routes/admin-users.js).
// `width` is the default px width; the user can drag-resize (persisted in
// localStorage per table). `fill: true` lets a column absorb leftover space.
// How each column looks while loading, so the placeholder rows share the real grid.
const SKELETON_KIND = {
  avatar: "avatar", store_name: "two-line", creator_name: "two-line", email: "text", owner_name: "text",
  instagram_username: "text", instagram_followers_count: "num", user_created: "text", last_sign_in: "text",
  user_deleted: "text", purge: "pill", subscription: "pill", source: "text", actions: "actions",
};

// Two pill buttons side by side. Sized for the widest the pair can ever get,
// measured rather than guessed: "Ruled out" next to "View ↗" with BOTH wearing
// a spinner — reachable, since ruling out and impersonating are separate
// in-flight flags and neither button disables the other — and in the fallback
// font, which is what renders during Satoshi's font-display: swap window. That
// worst case is 198px. Too narrow and the labels wrapped mid-phrase ("Rule /
// out"), so the column is fixed rather than resizable and the buttons
// themselves never wrap or shrink (see Btn).
const ACTIONS_WIDTH = 200;

const BRAND_COLUMNS = [
  { key: "avatar",          label: "",             width: 44,  resizable: false },
  { key: "store_name",      label: "Store",        width: 160, fill: true, sortable: true, defaultDir: "asc",
    filter: { type: "text", placeholder: "Store / website…" } },
  { key: "email",           label: "Email",        width: 170, fill: true, sortable: true, defaultDir: "asc",
    filter: { type: "text", placeholder: "Email…" } },
  { key: "owner_name",      label: "Owner",        width: 120, sortable: true, defaultDir: "asc",
    filter: { type: "text", placeholder: "Name…" } },
  { key: "user_created",    label: "Joined",       width: 100, sortable: true, defaultDir: "desc",
    filter: { type: "date" } },
  // Where the account came from (server/lib/signupSource.js).
  { key: "source",          label: "Source",       width: 120, sortable: true, defaultDir: "asc",
    filter: { type: "select", options: SIGNUP_SOURCE_OPTIONS } },
  { key: "last_sign_in",    label: "Last sign in", width: 132, sortable: true, defaultDir: "desc",
    filter: { type: "date" } },
  { key: "subscription",    label: "Subscription", width: 185, sortable: true, defaultDir: "desc",
    filter: { type: "select", options: [
      { value: "paying",   label: "Paying" },
      { value: "trial",    label: "In trial" },
      { value: "granted",  label: "Linkable trial" },
      { value: "offered",  label: "Trial offered" },
      { value: "no_plan",  label: "No plan" },
    ] } },
  { key: "actions",         label: "",             width: ACTIONS_WIDTH, resizable: false },
];

// Soft-deleted brands awaiting the nightly purge. No sort/filter (the endpoint
// orders by soonest purge); "Purge in" is the urgency signal an operator scans.
const DELETED_COLUMNS = [
  { key: "avatar",       label: "",         width: 44,  resizable: false },
  { key: "store_name",   label: "Store",    width: 180, fill: true },
  { key: "email",        label: "Email",    width: 190, fill: true },
  { key: "owner_name",   label: "Owner",    width: 120 },
  { key: "user_deleted", label: "Deleted",  width: 100 },
  { key: "purge",        label: "Purge in", width: 140 },
  { key: "actions",      label: "",         width: 120, resizable: false },
];

const CREATOR_COLUMNS = [
  { key: "avatar",                    label: "",             width: 44,  resizable: false },
  { key: "creator_name",              label: "Creator",      width: 180, fill: true, sortable: true, defaultDir: "asc",
    filter: { type: "text", placeholder: "Name…" } },
  { key: "email",                     label: "Email",        width: 200, fill: true, sortable: true, defaultDir: "asc",
    filter: { type: "text", placeholder: "Email…" } },
  { key: "instagram_username",        label: "Socials",      width: 200, sortable: true, defaultDir: "asc",
    filter: { type: "text", placeholder: "@handle…" } },
  { key: "instagram_followers_count", label: "Followers",    width: 100, sortable: true, defaultDir: "desc",
    filter: { type: "number" } },
  { key: "user_created",              label: "Joined",       width: 100, sortable: true, defaultDir: "desc",
    filter: { type: "date" } },
  { key: "source",                    label: "Source",       width: 120, sortable: true, defaultDir: "asc",
    filter: { type: "select", options: SIGNUP_SOURCE_OPTIONS } },
  { key: "last_sign_in",              label: "Last sign in", width: 132, sortable: true, defaultDir: "desc",
    filter: { type: "date" } },
  // Room for Approve + Hide + Rule out + Hold payouts + View.
  { key: "actions",                   label: "",             width: ACTIONS_WIDTH + 230, resizable: false },
];

// The Creators tab can also be read as a grid of photo cards, like Discover in
// the main app — faces are how an operator recognises a creator. The choice is
// remembered per browser. Cards have no header row, so sorting moves into a
// picker; column filters set in the table still apply and can be cleared.
const CREATOR_VIEW_KEY = "lk-impersonation-creator-view";
const CARD_SORTS = [
  ["last_sign_in:desc", "Last sign in, newest"],
  ["user_created:desc", "Joined, newest"],
  ["user_created:asc", "Joined, oldest"],
  ["instagram_followers_count:desc", "Followers, most"],
  ["instagram_followers_count:asc", "Followers, fewest"],
  ["creator_name:asc", "Name, A–Z"],
  ["instagram_username:asc", "IG handle, A–Z"],
  ["email:asc", "Email, A–Z"],
];
// The creator filter row: plain dropdowns with ready-made choices, written to
// the same filter[...] params as the table's column funnels (see
// server/lib/tableQuery.js for the value forms). Country and niche options
// come from /creators/facets. Option labels read as a whole phrase, so a
// chosen one says what it filters on its own.
const CREATOR_FILTER_BAR = [
  { key: "country", label: "Country", any: "Any country", width: 170 },
  { key: "niche", label: "Niche", any: "Any niche", width: 190 },
  { key: "instagram_followers_count", label: "Followers", any: "Any followers", type: "number", options: [
    ["<1000", "Under 1K followers"], ["1000..9999", "1K to 10K followers"], ["10000..49999", "10K to 50K followers"],
    ["50000..99999", "50K to 100K followers"], ["100000..499999", "100K to 500K followers"], [">=500000", "500K+ followers"],
  ] },
  { key: "engagement_rate", label: "Engagement", any: "Any engagement", type: "number", options: [
    [">=1", "ER 1% or more"], [">=2", "ER 2% or more"], [">=3", "ER 3% or more"], [">=5", "ER 5% or more"],
  ] },
  { key: "user_created", label: "Joined", any: "Joined any time", type: "date", options: [
    ["last:1", "Joined in the last day"], ["last:7", "Joined in the last 7 days"], ["last:30", "Joined in the last 30 days"],
    ["last:90", "Joined in the last 90 days"], ["before:90", "Joined over 90 days ago"],
  ] },
  { key: "last_sign_in", label: "Signed in", any: "Signed in any time", type: "date", options: [
    ["last:7", "Signed in this week"], ["last:30", "Signed in this month"], ["before:30", "Not signed in for 30 days"], ["empty", "Never signed in"],
  ] },
  { key: "source", label: "Source", any: "Any source", width: 170,
    options: SIGNUP_SOURCE_OPTIONS.map((o) => [o.value, `From ${o.label === "Not recorded" ? "an unrecorded source" : o.label}`]) },
  { key: "photo", label: "Photo", any: "Photo or not", width: 140, options: [["yes", "Has a photo"], ["no", "No photo"]] },
  { key: "status", label: "Status", any: "Any status", width: 190, options: [
    ["active", "Active"], ["ruled_out", "Ruled out"],
    ["signed_up", "Signed up"], ["invited", "Invited, never signed up"],
  ] },
  { key: "gate", label: "Checks", any: "Any checks", width: 170, options: [["held", "On the list (checks failed)"], ["approved", "Approved by us"]] },
];

const creatorCount = (n) => `${friendlyNumber(n)} creator${Number(n) === 1 ? "" : "s"}`;

// FASHION_ACCESSORIES -> "Fashion & accessories".
function nicheLabel(key) {
  const s = String(key || "").toLowerCase().split("_").filter(Boolean).join(" & ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Card pages are multiples of 24 and the grid only ever uses a column count
// that divides 24, so a full page always fills its last row (50 cards in 7
// columns left one card alone on a row).
const CARD_PAGE_SIZES = [24, 48, 96];
const CARD_COLUMN_COUNTS = [12, 8, 6, 4, 3, 2, 1];
const CARD_MIN_WIDTH = 220;
const CARD_GAP = 16;

function avatarFor(row, kind) {
  // Backend pre-signs GCS URLs into signed_logo_pic / signed_profile_pic so
  // the <img> tag can load them directly. For a creator that is their upload,
  // else their stored Instagram picture; a live CDN URL is the last resort.
  if (kind === "brand") return row.signed_logo_pic || null;
  if (row.signed_profile_pic) return row.signed_profile_pic;
  if (row.instagram_profile_image && /^https?:\/\//.test(row.instagram_profile_image)) {
    return row.instagram_profile_image;
  }
  return null;
}

function initialsFor(row, kind) {
  const name = kind === "brand"
    ? (row.store_name || row.email || "?")
    : (`${row.first_name || ""} ${row.last_name || ""}`.trim() || row.instagram_username || row.email || "?");
  return name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
}

export default function UsersPage() {
  const { theme, mode } = useTheme();
  const { target } = useDbTarget();
  const isDev = target === "dev";
  // ?tab=creators&q=handle deep links (command palette, alerts).
  const [params] = useSearchParams();
  const [tab, setTab] = useState(() => (["brands", "creators", "deleted"].includes(params.get("tab")) ? params.get("tab") : "brands"));
  const [q, setQ] = useState(() => params.get("q") || "");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [impersonating, setImpersonating] = useState(null); // user_id being acted on
  const [restoring, setRestoring] = useState(null); // user_id being restored
  const [disqualifying, setDisqualifying] = useState(null); // user_id being ruled out
  const [holding, setHolding] = useState(null); // user_id whose payouts are being held/released
  const [hiding, setHiding] = useState(null); // user_id being taken off / put back on this page
  const [approving, setApproving] = useState(null); // user_id being let in past the sign up checks
  const [reviewing, setReviewing] = useState(null); // user_id whose review flag is being closed
  const [actionError, setActionError] = useState("");
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [filters, setFilters] = useState({});
  // Brands tab: hidden (brands.hidden) rows are excluded by default so the list
  // reads as the live marketplace; "Show Hidden" folds them back in. Creators
  // tab: the same for creators an operator hid from this page.
  const [showHidden, setShowHidden] = useState(false);
  const [manageRow, setManageRow] = useState(null); // null = closed
  const [trialModalRow, setTrialModalRow] = useState(null); // null = closed
  const { ask, dialog: confirmDialog } = useConfirm();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [creatorView, setCreatorView] = useState(() => {
    try { return localStorage.getItem(CREATOR_VIEW_KEY) === "cards" ? "cards" : "table"; } catch { return "table"; }
  });
  const showCards = tab === "creators" && creatorView === "cards";
  const [cardPageSize, setCardPageSize] = useState(48);
  const [facets, setFacets] = useState({ countries: [], niches: [] });
  const limit = showCards ? cardPageSize : pageSize;

  function pickCreatorView(v) {
    setCreatorView(v);
    try { localStorage.setItem(CREATOR_VIEW_KEY, v); } catch { /* ignore */ }
  }

  const columns = tab === "brands" ? BRAND_COLUMNS
    : tab === "creators" ? CREATOR_COLUMNS
    : DELETED_COLUMNS;
  // "deleted" is a list of brands, but labelled distinctly in empty/footer copy.
  const tabLabel = tab === "deleted" ? "deleted brands" : tab;
  const showFilterRow = columns.some((c) => c.filter);
  // Avatar/actions columns are icon-only or buttons, not draggable data — kept
  // out of resize's stored-width override AND pinned at their original index
  // for reorder, the same list doing both jobs.
  const fixedColumnKeys = useMemo(() => columns.filter((c) => c.resizable === false).map((c) => c.key), [columns]);
  const { widths, sized, startResize, resetWidth } = useColumnWidths(
    `admin-${tab}`,
    useMemo(() => Object.fromEntries(columns.map((c) => [c.key, c.width])), [columns]),
    fixedColumnKeys,
  );
  const { orderedColumns, dragHandleProps, dropTargetProps, dragOverKey } = useColumnOrder(`admin-${tab}`, columns, fixedColumnKeys);
  const template = gridTemplate(orderedColumns, widths, sized);
  // Grid rows are plain divs, so horizontal overflow needs an explicit
  // min-width on a shared scroll body: sum of column widths + gaps + padding.
  const totalWidth = columns.reduce((s, c) => s + (widths[c.key] || c.width), 0)
    + 8 * (columns.length - 1) + 32;
  const hasFilters = Object.keys(filters).length > 0;

  const handleSort = (key, defaultDir) => setSort((s) => nextSort(s, key, defaultDir));

  const handleFilter = (key, value) => {
    setFilters((f) => {
      const next = { ...f };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  };

  const offset = (page - 1) * limit;
  // Only the newest request may fill the table. Switching from Brands to
  // Creators while the (slower) brands query is still out used to let it land
  // last and overwrite the creators: brand accounts listed as creators, and
  // "View" signing in as the brand.
  const latestFetch = useRef(0);
  const fetchRows = useCallback(async () => {
    const fetchId = ++latestFetch.current;
    const isLatest = () => fetchId === latestFetch.current;
    setLoading(true);
    setError("");
    try {
      let data;
      if (tab === "deleted") {
        data = await api.listDeletedBrands({ q, limit, offset });
      } else {
        const fn = tab === "brands" ? api.listAdminBrands : api.listAdminCreators;
        const effective = !showHidden
          ? { ...filters, visibility: "visible" }
          : filters;
        data = await fn({ q, limit, offset, sortBy: sort.sortBy, sortDir: sort.sortDir, filters: effective });
      }
      if (isLatest()) setRows(data);
    } catch (err) {
      if (!isLatest()) return;
      setError(err.message);
      setRows([]);
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [tab, q, sort, filters, showHidden, limit, offset]);

  // Debounce free-text search; sort/filter changes arrive pre-debounced
  // (ColumnFilter commits after a pause) so they refetch immediately.
  useEffect(() => {
    const t = setTimeout(fetchRows, q ? 300 : 0);
    return () => clearTimeout(t);
  }, [fetchRows, q]);

  // Anything that changes which rows match — tab, search, sort, filters —
  // means page 2 of the old result set is not a meaningful place to be.
  useEffect(() => { setPage(1); }, [tab, q, sort, filters, showHidden, showCards]);

  // Country/niche choices for the creator filters, per database.
  useEffect(() => {
    if (tab !== "creators") return undefined;
    let live = true;
    api.creatorFacets()
      .then((f) => { if (live) setFacets({ countries: f.countries || [], niches: f.niches || [] }); })
      .catch(() => { if (live) setFacets({ countries: [], niches: [] }); });
    return () => { live = false; };
  }, [tab, target]);

  // Options per filter-row entry. A value set some other way (a column
  // funnel in the table, a custom range) is listed too, so the dropdown can
  // show and clear it.
  function filterBarOptions(f) {
    let opts;
    if (f.key === "country") {
      opts = facets.countries.map((c) => (c.value == null
        ? { value: "none", label: "No country", hint: creatorCount(c.count) }
        : { value: c.value, label: c.value, hint: creatorCount(c.count) }));
    } else if (f.key === "niche") {
      opts = [
        ...facets.niches.map((n) => ({ value: n.value, label: nicheLabel(n.value), hint: creatorCount(n.count) })),
        { value: "none", label: "No niche" },
      ];
    } else {
      opts = f.options.map(([value, label]) => ({ value, label }));
    }
    const current = filters[f.key];
    if (current && !opts.some((o) => String(o.value) === String(current))) {
      opts.unshift({ value: current, label: `${f.label}: ${describeFilter(f.type || "text", current) || current}` });
    }
    return [{ value: "", label: f.any }, ...opts];
  }

  function handleStartupChanged(userId, enabled) {
    setRows((rs) => rs.map((r) => (r.user_id === userId ? { ...r, startup_programme: enabled } : r)));
    setManageRow((r) => (r && r.user_id === userId ? { ...r, startup_programme: enabled } : r));
  }

  function handleHiddenChanged(userId, hidden) {
    setRows((rs) => rs.map((r) => (r.user_id === userId ? { ...r, hidden } : r)));
    setManageRow((r) => (r && r.user_id === userId ? { ...r, hidden } : r));
  }

  async function handleImpersonate(row) {
    setActionError("");
    setImpersonating(row.user_id);
    try {
      const result = await api.impersonateUser(row.user_id);
      // Open in a new tab. The main app's GatewayPage exchanges the
      // ?token=<uuid> for a session cookie, then redirects to the role's
      // dashboard.
      window.open(result.gateway_url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setActionError(`${row.email}: ${err.message}`);
    } finally {
      setImpersonating(null);
    }
  }

  // Ruling a creator out is a judgement about a person, so it asks for the
  // reason in the same breath and shows it back on the row afterwards. Lifting
  // it asks nothing: undoing a punishment should never be the harder path.
  async function handleDisqualify(row) {
    const label = row.instagram_username ? `@${row.instagram_username.replace(/^@+/, "")}`
      : (`${row.first_name || ""} ${row.last_name || ""}`.trim() || row.email);
    let reason = "";
    if (!row.disqualified_at) {
      const answer = await ask({
        title: `Rule out ${label}?`,
        body: "They will not be able to apply to any campaign. A brand can still invite them directly.",
        confirmLabel: "Rule out", danger: true,
        prompt: { placeholder: "Why?", required: true },
      });
      if (!answer || !answer.trim()) return;
      reason = answer.trim();
    }
    setActionError("");
    setDisqualifying(row.user_id);
    try {
      const out = await api.setCreatorDisqualified(row.user_id, !row.disqualified_at, reason);
      setRows((rs) => rs.map((r) => (r.user_id === row.user_id
        ? { ...r, disqualified_at: out.disqualified_at, disqualified_reason: out.disqualified_reason }
        : r)));
    } catch (err) {
      setActionError(`${row.email}: ${err.message}`);
    } finally {
      setDisqualifying(null);
    }
  }

  // Holding a creator's payouts stops the main app transferring anything more
  // to her until someone releases them. Like ruling out, it asks for the reason
  // (kept with the hold); releasing asks only for a yes.
  async function handlePayoutHold(row) {
    const label = row.instagram_username ? `@${row.instagram_username.replace(/^@+/, "")}`
      : (`${row.first_name || ""} ${row.last_name || ""}`.trim() || row.email);
    let reason = "";
    if (!row.payouts_held) {
      const answer = await ask({
        title: `Hold ${label}'s payouts?`,
        body: "Nothing more is paid out to them until you release it: commission payouts are not charged and fees the brand already paid wait with Linkable.",
        confirmLabel: "Hold payouts", danger: true,
        prompt: { placeholder: "Why? (kept with the hold)", required: true },
      });
      if (!answer || !answer.trim()) return;
      reason = answer.trim();
    } else {
      const ok = await ask({
        title: `Release ${label}'s payouts?`,
        body: `Held${row.payout_held_by ? ` by ${row.payout_held_by}` : ""}${row.payout_hold_reason ? `: ${row.payout_hold_reason}` : ""}. Releasing pays what was waiting with the next runs.`,
        confirmLabel: "Release payouts",
      });
      if (!ok) return;
    }
    setActionError("");
    setHolding(row.user_id);
    try {
      const out = row.payouts_held
        ? await api.releaseCreatorPayouts(row.user_id)
        : await api.holdCreatorPayouts(row.user_id, reason);
      setRows((rs) => rs.map((r) => (r.user_id === row.user_id
        ? {
          ...r,
          payouts_held: !out.released_at,
          payout_hold_reason: out.released_at ? "" : out.reason,
          payout_held_by: out.released_at ? null : out.held_by,
          payout_held_at: out.released_at ? null : out.held_at,
        }
        : r)));
    } catch (err) {
      setActionError(`${row.email}: ${err.message}`);
    } finally {
      setHolding(null);
    }
  }

  // Hiding takes a creator off this page and out of the brands' Discover
  // (test accounts, brands signed up as creators). Unhide undoes both, so it
  // asks nothing; Show Hidden is the way back.
  async function handleHide(row) {
    const hidden = !row.ops_hidden;
    setActionError("");
    setHiding(row.user_id);
    try {
      await api.setCreatorHidden(row.user_id, hidden);
      setRows((rs) => (hidden && !showHidden
        ? rs.filter((r) => r.user_id !== row.user_id)
        : rs.map((r) => (r.user_id === row.user_id ? { ...r, ops_hidden: hidden } : r))));
    } catch (err) {
      setActionError(`${row.email}: ${err.message}`);
    } finally {
      setHiding(null);
    }
  }

  // The sign up checks held this creator back (under 1,000 followers, say)
  // but her content is good: let her in. Brands see her straight away and the
  // main app sends her the "You're in" email within 15 minutes. No undo, so
  // it asks first and names what failed.
  async function handleApproveGate(row) {
    const label = row.instagram_username ? `@${row.instagram_username.replace(/^@+/, "")}`
      : (`${row.first_name || ""} ${row.last_name || ""}`.trim() || row.email);
    const failed = (row.gate_failed || []).join("; ");
    const ok = await ask({
      title: `Approve ${label}?`,
      body: `${failed ? `Failed: ${failed}. ` : ""}They get into the app, brands can see them and they can apply and pitch. They get the "You're in" email within 15 minutes, and the checks never run for them again.`,
      confirmLabel: "Approve",
    });
    if (!ok) return;
    setActionError("");
    setApproving(row.user_id);
    try {
      const out = await api.approveCreatorGate(row.user_id);
      setRows((rs) => rs.map((r) => (r.user_id === row.user_id
        ? { ...r, gate_held: false, gate_verdict: "passed", gate_approved_at: out.gate_approved_at, gate_approved_by: out.gate_approved_by }
        : r)));
    } catch (err) {
      setActionError(`${row.email}: ${err.message}`);
    } finally {
      setApproving(null);
    }
  }

  // The main app flags a creator after a second unresolved deadline pause in
  // six months (QA 233). Nothing is blocked by the flag; Reviewed just says
  // the team has looked, so the pill goes away.
  async function handleReviewed(row) {
    const label = row.instagram_username ? `@${row.instagram_username.replace(/^@+/, "")}`
      : (`${row.first_name || ""} ${row.last_name || ""}`.trim() || row.email);
    const ok = await ask({
      title: `Mark ${label} as reviewed?`,
      body: `${row.review_flag_detail ? `${row.review_flag_detail}. ` : ""}This only clears the flag. It doesn't change their pauses or what they can do in the app.`,
      confirmLabel: "Mark reviewed",
    });
    if (!ok) return;
    setActionError("");
    setReviewing(row.user_id);
    try {
      await api.markCreatorReviewed(row.user_id);
      setRows((rs) => rs.map((r) => (r.user_id === row.user_id
        ? { ...r, review_flagged_at: null, review_flag_detail: "" }
        : r)));
    } catch (err) {
      setActionError(`${row.email}: ${err.message}`);
    } finally {
      setReviewing(null);
    }
  }

  async function handleRestore(row) {
    const label = row.store_name || row.email || "this brand";
    const ok = await ask({
      title: `Restore "${label}"?`,
      body: "This reactivates the brand and cancels the scheduled deletion. Ended links are not automatically re-activated.",
      confirmLabel: "Restore",
    });
    if (!ok) return;
    setActionError("");
    setRestoring(row.user_id);
    try {
      await api.restoreBrand(row.user_id);
      // Drop it from the deleted list — it's active again.
      setRows((rs) => rs.filter((r) => r.user_id !== row.user_id));
    } catch (err) {
      setActionError(`${row.email}: ${err.message}`);
    } finally {
      setRestoring(null);
    }
  }

  // What fills the list instead of rows — the same in the table and the cards.
  const statusMessage = error ? (
    <div style={{ padding: 24, textAlign: "center", color: "#EF4444", fontSize: 13 }}>
      {error}
    </div>
  ) : rows.length === 0 ? (
    <div style={{ padding: 32, textAlign: "center", color: theme.textMuted, fontSize: 13 }}>
      {tab === "deleted"
        ? <>No brands pending deletion{q ? ` matching "${q}"` : ""}.</>
        : <>No {tabLabel} found{q ? ` matching "${q}"` : ""}{hasFilters ? " with the current column filters" : ""}.</>}
    </div>
  ) : null;

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 6px", color: theme.text }}>
          Impersonation
          {isDev && (
            <span style={{
              marginLeft: 10, fontSize: 11, fontWeight: 600,
              padding: "2px 8px", borderRadius: 10,
              background: mode === "dark" ? "#3D2A05" : "#FFFBEB", color: "#F59E0B",
              verticalAlign: "middle",
            }}>DEV</span>
          )}
        </h1>
        <p style={{ fontSize: 13, color: theme.textMuted, margin: 0 }}>
          Open the {isDev ? "dev" : "production"} main app as any brand or creator. Sessions are
          minted in the {isDev ? "dev DB" : "prod DB"} and flagged as <code style={{ background: theme.surfaceAlt, padding: "1px 5px", borderRadius: 3, fontSize: 12 }}>admin_impersonation</code> in
          the tokens table; every login is logged to <code style={{ background: theme.surfaceAlt, padding: "1px 5px", borderRadius: 3, fontSize: 12 }}>admin_impersonations</code> (always
          prod — audit trail).
        </p>
      </div>

      <TabBar tabs={TABS} active={tab} onSelect={(id) => {
        setTab(id);
        setQ("");
        setSort(DEFAULT_SORT);
        setFilters({});
        setShowHidden(false);
      }} />

      <div style={{ marginBottom: 16, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ flex: "0 1 420px", minWidth: 240 }}>
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tab === "creators"
              ? "Search by IG handle, email, name…"
              : "Search by store name, website, email, name…"
            }
          />
        </div>
        {/* Marketplace visibility (brands.hidden), or creators hidden from
            this page. A plain toggle beside the search rather than a
            filter-row control because it isn't a column: the HIDDEN pill sits
            inside the row. Off (default) sends visibility=visible; on drops
            the filter so hidden rows show too. */}
        {tab !== "deleted" && (
          <Btn
            size="sm"
            variant={showHidden ? "solid" : "outline"}
            onClick={() => setShowHidden((v) => !v)}
            title={tab === "creators"
              ? (showHidden
                ? "Hidden creators are included — click to leave them out again"
                : "Creators hidden from this page are left out — click to include them")
              : (showHidden
                ? "Hidden brands are included — click to hide them again"
                : "Hidden brands (Manage → Marketplace visibility) are excluded — click to include them")}
          >
            Show Hidden
          </Btn>
        )}
        {tab === "creators" && (
          <div style={{ display: "flex", gap: 2, padding: 2, borderRadius: 999, background: theme.surfaceAlt }}>
            {[["table", "Table"], ["cards", "Cards"]].map(([v, l]) => (
              <button key={v} onClick={() => pickCreatorView(v)} style={{
                height: 26, padding: "0 12px", borderRadius: 999, fontSize: 12, fontWeight: 500, cursor: "pointer", fontFamily: "inherit", border: "none",
                background: creatorView === v ? theme.surface : "transparent", color: creatorView === v ? theme.text : theme.textMuted, boxShadow: creatorView === v ? theme.shadow : "none",
              }}>{l}</button>
            ))}
          </div>
        )}
        {showCards && (
          <Select
            size="sm"
            value={`${sort.sortBy}:${sort.sortDir}`}
            onChange={(v) => { const [sortBy, sortDir] = String(v).split(":"); setSort({ sortBy, sortDir }); }}
            options={CARD_SORTS}
            placeholder="Sort by…"
            ariaLabel="Sort creators"
            style={{ width: 200 }}
          />
        )}
      </div>

      {/* Creator filters, in both views. Name, email and handle are the
          search box's job, so they are not repeated here. */}
      {tab === "creators" && (
        <div style={{ marginTop: -6, marginBottom: 16, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {CREATOR_FILTER_BAR.map((f) => {
            const on = !!filters[f.key];
            return (
              <Select
                key={f.key}
                size="sm"
                value={filters[f.key] || ""}
                onChange={(v) => handleFilter(f.key, v)}
                options={filterBarOptions(f)}
                ariaLabel={`Filter by ${f.label.toLowerCase()}`}
                searchPlaceholder={`Find a ${f.label.toLowerCase()}…`}
                style={{
                  width: f.width || 200, borderRadius: 999,
                  border: `1px solid ${on ? theme.text : theme.border}`,
                  background: on ? theme.accentLight : theme.surface,
                  color: on ? theme.text : theme.textMid, fontWeight: on ? 600 : 400,
                }}
              />
            );
          })}
          {hasFilters && (
            <Btn size="sm" variant="outline" onClick={() => setFilters({})}>
              Clear filters ({Object.keys(filters).length})
            </Btn>
          )}
        </div>
      )}

      {actionError && (
        <div style={{
          marginBottom: 12, padding: "10px 14px", borderRadius: 8,
          background: mode === "dark" ? "#3B1111" : "#FEF2F2",
          color: "#EF4444", fontSize: 13, border: `1px solid ${mode === "dark" ? "#5B1717" : "#FECACA"}`,
        }}>
          {actionError}
        </div>
      )}

      {showCards ? (
        loading ? (
          <CardGrid>
            {Array.from({ length: 12 }, (_, i) => <CreatorCardSkeleton key={i} />)}
          </CardGrid>
        ) : statusMessage ? (
          <div style={{ background: theme.surface, border: `1px solid ${theme.border}`, borderRadius: 12 }}>
            {statusMessage}
          </div>
        ) : (
          <CardGrid>
            {rows.map((row) => (
              <CreatorCard
                key={row.user_id}
                row={row}
                theme={theme}
                busy={impersonating === row.user_id}
                disqualifyBusy={disqualifying === row.user_id}
                hideBusy={hiding === row.user_id}
                approveBusy={approving === row.user_id}
                reviewBusy={reviewing === row.user_id}
                onImpersonate={() => handleImpersonate(row)}
                onDisqualify={() => handleDisqualify(row)}
                onHide={() => handleHide(row)}
                onApproveGate={() => handleApproveGate(row)}
                onReviewed={() => handleReviewed(row)}
              />
            ))}
          </CardGrid>
        )
      ) : (
      <div style={{
        background: theme.surface,
        border: `1px solid ${theme.border}`,
        borderRadius: 12,
        overflow: "hidden",
      }}>
       <div style={{ overflowX: "auto" }}>
       <div style={{ minWidth: totalWidth }}>
        {/* Header row: sort labels + drag-resize handles */}
        <div style={{
          display: "grid",
          gridTemplateColumns: template,
          gap: 8,
          padding: "10px 16px",
          borderBottom: `1px solid ${theme.border}`,
          background: theme.surfaceAlt,
          fontSize: 11, fontWeight: 600, textTransform: "uppercase",
          letterSpacing: 0.5, color: theme.textMuted,
        }}>
          {orderedColumns.map((col) => (
            <div
              key={col.key}
              {...dropTargetProps(col.key)}
              style={{
                position: "relative", minWidth: 0, whiteSpace: "nowrap",
                // Clipped, and laid out so the LABEL is what gives way: the
                // grip, the sort arrow and the filter funnel keep their size.
                // Without this a column dragged narrower than its own heading
                // printed that heading straight over the next column's.
                display: "flex", alignItems: "center", overflow: "hidden",
                background: dragOverKey === col.key ? theme.accentLight : undefined,
              }}
            >
              {!fixedColumnKeys.includes(col.key) && (
                <DragHandle colKey={col.key} dragHandleProps={dragHandleProps} theme={theme} />
              )}
              {col.sortable ? (
                <SortLabel
                  theme={theme}
                  label={col.label}
                  colKey={col.key}
                  sortBy={sort.sortBy}
                  sortDir={sort.sortDir}
                  defaultDir={col.defaultDir}
                  onSort={handleSort}
                />
              ) : (
                <span>{col.label}</span>
              )}
              {/* Filters live in the header cell. Hidden on the deleted tab,
                  whose endpoint has no per-column filters. */}
              {showFilterRow && col.filter && (
                <ColumnFilter
                  theme={theme}
                  label={col.label}
                  type={col.filter.type}
                  options={col.filter.options}
                  placeholder={col.filter.placeholder}
                  value={filters[col.key] || ""}
                  onCommit={(v) => handleFilter(col.key, v)}
                />
              )}
              {col.resizable !== false && (
                <ResizeHandle colKey={col.key} startResize={startResize} resetWidth={resetWidth} theme={theme} />
              )}
            </div>
          ))}
        </div>

        {loading ? (
          <SkeletonGridRows
            template={template}
            columns={orderedColumns.map((col) => ({ key: col.key, kind: SKELETON_KIND[col.key] || "text" }))}
            rows={8}
          />
        ) : statusMessage ? (
          statusMessage
        ) : tab === "deleted" ? (
          rows.map((row) => (
            <DeletedBrandRow
              key={row.user_id}
              row={row}
              theme={theme}
              template={template}
              orderedColumns={orderedColumns}
              busy={restoring === row.user_id}
              onRestore={() => handleRestore(row)}
            />
          ))
        ) : (
          rows.map((row) => (
            <UserRow
              key={row.user_id}
              row={row}
              tab={tab}
              theme={theme}
              template={template}
              orderedColumns={orderedColumns}
              busy={impersonating === row.user_id}
              disqualifyBusy={disqualifying === row.user_id}
              holdBusy={holding === row.user_id}
              hideBusy={hiding === row.user_id}
              approveBusy={approving === row.user_id}
              reviewBusy={reviewing === row.user_id}
              onImpersonate={() => handleImpersonate(row)}
              onManage={() => setManageRow(row)}
              onDisqualify={() => handleDisqualify(row)}
              onPayoutHold={() => handlePayoutHold(row)}
              onHide={() => handleHide(row)}
              onApproveGate={() => handleApproveGate(row)}
              onReviewed={() => handleReviewed(row)}
            />
          ))
        )}
       </div>
       </div>
      </div>
      )}

      <ManageBrandModal
        row={manageRow}
        isDev={isDev}
        onClose={() => setManageRow(null)}
        onStartupChanged={handleStartupChanged}
        onHiddenChanged={handleHiddenChanged}
        onWiped={fetchRows}
        onGrantTrial={(row) => { setManageRow(null); setTrialModalRow(row); }}
      />

      <GrantTrialModal
        row={trialModalRow}
        isDev={isDev}
        onClose={() => setTrialModalRow(null)}
        onGranted={() => { setTrialModalRow(null); fetchRows(); }}
      />

      {!loading && rows.length > 0 && (
        rows[0]?.total_count != null ? (
          <Pagination
            page={page}
            pageSize={limit}
            total={Number(rows[0].total_count)}
            onPageChange={setPage}
            onPageSizeChange={(n) => { (showCards ? setCardPageSize : setPageSize)(n); setPage(1); }}
            sizes={showCards ? CARD_PAGE_SIZES : undefined}
          />
        ) : (
          <div style={{ marginTop: 12, fontSize: 12, color: theme.textMuted, textAlign: "right" }}>
            Showing {rows.length} {tabLabel}
          </div>
        )
      )}
      {confirmDialog}
    </div>
  );
}

// One switch, not a fixed sequence of inline cells per tab — so the body can
// map over whatever order the header is currently in. Each case is exactly
// what used to sit directly in the JSX for that column (brands and creators
// share the "avatar" / "email" / "last_sign_in" / "actions" cases; the rest
// are tab-specific and only ever appear in that tab's own column list).
function renderUserCell(key, row, ctx) {
  const {
    tab, theme, avatar, initials, showImg, onImgError,
    busy, disqualifyBusy, holdBusy, hideBusy, approveBusy, reviewBusy, onImpersonate, onManage, onDisqualify, onPayoutHold, onHide, onApproveGate, onReviewed,
  } = ctx;
  switch (key) {
    case "avatar":
      return (
        <div style={{
          width: 32, height: 32, borderRadius: "50%",
          background: theme.surfaceAlt, color: theme.text,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: 11, fontWeight: 700, overflow: "hidden",
        }}>
          {showImg
            ? <img src={avatar} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} onError={onImgError} />
            : initials
          }
        </div>
      );
    case "store_name":
      return (
        <div style={{ minWidth: 0, fontSize: 13, fontWeight: 500, color: theme.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%" }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              <BrandLink userId={row.user_id}>{row.store_name || <UnnamedBrand row={row} />}</BrandLink>
            </span>
            {/* brands.hidden — kept out of Discover / the campaign feed by ops.
                Mirrors the HIDDEN pill in ManageBrandModal so the state is
                visible in the list, not only after opening Manage. */}
            {row.hidden && <HiddenPill />}
          </span>
          {row.store_website && <StoreWebsite url={row.store_website} />}
          {/* People the brand added to its team: not brands, so not rows. */}
          {row.team?.length > 0 && (
            <div
              title={row.team.map((m) => `${m.email} (${m.role})`).join("\n")}
              style={{ fontSize: 11, color: theme.textMuted, fontWeight: 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              Team: {row.team.map((m) => m.email).join(", ")}
            </div>
          )}
        </div>
      );
    case "owner_name":
      return (
        <div style={{ minWidth: 0, fontSize: 13, color: theme.textMid, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {[row.first_name, row.last_name].filter(Boolean).join(" ") || <span style={{ color: theme.textMuted }}>—</span>}
        </div>
      );
    case "user_created":
      return (
        <div style={{ fontSize: 12, color: theme.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {friendlyDate(row.user_created)}
        </div>
      );
    case "subscription":
      return <SubscriptionCell row={row} theme={theme} />;
    case "source":
      return <SourceCell row={row} theme={theme} />;
    case "creator_name":
      return (
        <div style={{ minWidth: 0, fontSize: 13, fontWeight: 500, color: theme.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%" }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {[row.first_name, row.last_name].filter(Boolean).join(" ")
                || row.instagram_name
                || <span style={{ color: theme.textMuted, fontStyle: "italic" }}>(unnamed)</span>}
            </span>
            {row.never_signed_up && <InvitedPill />}
            {row.ops_hidden && <HiddenPill title="Hidden from this page and from Discover. Unhide puts them back in both." />}
            {row.gate_held && <GatePill row={row} />}
            {row.review_flagged_at && <ReviewFlagPill row={row} />}
          </span>
          {(row.location_country || row.location_city) && (
            <div style={{ fontSize: 11, color: theme.textMuted, fontWeight: 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {[row.location_city, row.location_country].filter(Boolean).join(", ")}
            </div>
          )}
        </div>
      );
    case "instagram_username": {
      // Her Instagram and TikTok open in a new tab, to look at her content
      // without leaving the list. The handle shown is her Instagram, or her
      // TikTok when she has only that.
      const ig = String(row.instagram_username || "").trim().replace(/^@+/, "");
      const tt = String(row.tiktok_username || "").trim().replace(/^@+/, "");
      const shown = ig || tt;
      return (
        <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 6 }}>
          {ig && (
            <Btn size="sm" variant="secondary" href={`https://www.instagram.com/${encodeURIComponent(ig)}/`} target="_blank"
              title={`Open @${ig} on Instagram`} aria-label="Instagram" style={socialCellBtn}>
              <SocialIcon platform="instagram" />
            </Btn>
          )}
          {tt && (
            <Btn size="sm" variant="secondary" href={`https://www.tiktok.com/@${encodeURIComponent(tt)}`} target="_blank"
              title={`Open @${tt} on TikTok`} aria-label="TikTok" style={socialCellBtn}>
              <SocialIcon platform="tiktok" />
            </Btn>
          )}
          <span style={{ minWidth: 0, fontSize: 13, color: shown ? theme.textMid : theme.textMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {shown ? `@${shown}` : "—"}
          </span>
        </div>
      );
    }
    case "instagram_followers_count":
      return (
        <div style={{ fontSize: 12, color: theme.textMid, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {row.instagram_followers_count && row.instagram_followers_count !== "undefined"
            ? friendlyNumber(row.instagram_followers_count)
            : <span style={{ color: theme.textMuted }}>—</span>}
        </div>
      );
    case "email":
      return (
        <div style={{ minWidth: 0, fontSize: 13, color: theme.textMid, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {row.email}
        </div>
      );
    case "last_sign_in":
      return (
        <div style={{ fontSize: 12, color: theme.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {row.last_sign_in ? friendlyDate(row.last_sign_in) : <span style={{ fontStyle: "italic" }}>never</span>}
        </div>
      );
    case "actions":
      return (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, minWidth: 0 }}>
          {tab === "creators" && row.review_flagged_at && (
            <Btn
              size="sm"
              variant="outline"
              onClick={onReviewed}
              loading={reviewBusy}
              title={reviewFlagTitle(row)}
            >
              Reviewed
            </Btn>
          )}
          {tab === "creators" && row.gate_held && (
            <Btn
              size="sm"
              variant="solid"
              color="#15803D"
              onClick={onApproveGate}
              loading={approveBusy}
              title={gateTitle(row)}
            >
              Approve
            </Btn>
          )}
          {tab === "creators" && (
            <Btn
              size="sm"
              variant="secondary"
              onClick={onHide}
              loading={hideBusy}
              title={row.ops_hidden ? "Show again here and in Discover" : "Hide from this page and from Discover"}
            >
              {row.ops_hidden ? "Unhide" : "Hide"}
            </Btn>
          )}
          {tab === "creators" && (
            <Btn
              size="sm"
              variant={row.disqualified_at ? "solid" : "outline"}
              color={row.disqualified_at ? "#DC2626" : undefined}
              onClick={onDisqualify}
              loading={disqualifyBusy}
              title={row.disqualified_at
                ? `Ruled out: ${row.disqualified_reason || "no reason recorded"} — click to lift`
                : "Stop this creator applying to campaigns"}
            >
              {row.disqualified_at ? "Ruled out" : "Rule out"}
            </Btn>
          )}
          {tab === "creators" && row.payout_holds_available && (
            <Btn
              size="sm"
              variant={row.payouts_held ? "solid" : "outline"}
              color={row.payouts_held ? "#D97706" : undefined}
              onClick={onPayoutHold}
              loading={holdBusy}
              title={row.payouts_held
                ? `Payouts held${row.payout_held_by ? ` by ${row.payout_held_by}` : ""}${row.payout_held_at ? ` on ${new Date(row.payout_held_at).toLocaleDateString()}` : ""}: ${row.payout_hold_reason || "no reason recorded"} — click to release`
                : "Stop paying this creator until you release it"}
            >
              {row.payouts_held ? "Payouts held" : "Hold payouts"}
            </Btn>
          )}
          {tab === "brands" && (
            <Btn
              size="sm"
              variant={row.startup_programme ? "solid" : "outline"}
              onClick={onManage}
              title={row.startup_programme
                ? "Enrolled in the Startup Programme — manage programme & trials"
                : "Manage Startup Programme enrollment & trials"}
            >
              Manage
            </Btn>
          )}
          <Btn size="sm" variant="outline" onClick={onImpersonate} loading={busy}>
            View ↗
          </Btn>
        </div>
      );
    default:
      return null;
  }
}

function UserRow({ row, tab, theme, template, orderedColumns, busy, disqualifyBusy, holdBusy, hideBusy, approveBusy, reviewBusy, onImpersonate, onManage, onDisqualify, onPayoutHold, onHide, onApproveGate, onReviewed }) {
  const kind = tab === "brands" ? "brand" : "creator";
  const avatar = avatarFor(row, kind);
  const initials = initialsFor(row, kind);
  const [imgFailed, setImgFailed] = useState(false);
  const showImg = avatar && !imgFailed;

  const ctx = {
    tab, theme, avatar, initials, showImg,
    onImgError: () => setImgFailed(true),
    busy, disqualifyBusy, holdBusy, hideBusy, approveBusy, reviewBusy, onImpersonate, onManage, onDisqualify, onPayoutHold, onHide, onApproveGate, onReviewed,
  };

  return (
    <div style={{
      display: "grid",
      gridTemplateColumns: template,
      alignItems: "center",
      padding: "10px 16px",
      borderBottom: `1px solid ${theme.border}`,
      gap: 8,
    }}>
      {orderedColumns.map((col) => (
        <Fragment key={col.key}>{renderUserCell(col.key, row, ctx)}</Fragment>
      ))}
    </div>
  );
}

// As many columns as fit at CARD_MIN_WIDTH, stepped down to one that divides
// the card page sizes (see CARD_COLUMN_COUNTS).
function CardGrid({ children }) {
  const ref = useRef(null);
  const [cols, setCols] = useState(4);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const fit = () => {
      const fits = Math.floor((el.clientWidth + CARD_GAP) / (CARD_MIN_WIDTH + CARD_GAP));
      setCols(CARD_COLUMN_COUNTS.find((n) => n <= fits) || 1);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: CARD_GAP }}>
      {children}
    </div>
  );
}

// Three actions share a card as narrow as CARD_MIN_WIDTH, so Hide is an icon
// and the other two run a little tighter than the table's.
const cardBtn = { padding: "6px 12px" };
const cardBadge = { padding: "2px 8px", borderRadius: 999, fontSize: 11, fontWeight: 600, color: "#fff" };

// One creator as a Discover-style card: the square photo first, then name and
// engagement rate, audience, location, Hide, and the same actions as the table
// row. Followers can arrive as the string "undefined" on old rows (see the
// table cell), and engagement rate is already a percentage.
function CreatorCard({ row, theme, busy, disqualifyBusy, hideBusy, approveBusy, reviewBusy, onImpersonate, onDisqualify, onHide, onApproveGate, onReviewed }) {
  const avatar = avatarFor(row, "creator");
  const [imgFailed, setImgFailed] = useState(false);
  const showImg = avatar && !imgFailed;
  const name = [row.first_name, row.last_name].filter(Boolean).join(" ") || row.instagram_name || "";
  const handle = row.instagram_username ? `@${row.instagram_username.replace(/^@+/, "")}` : "";
  // Her profiles, one tap away (Federico, 19 Nov).
  const igHandle = String(row.instagram_username || "").trim().replace(/^@+/, "");
  const ttHandle = String(row.tiktok_username || "").trim().replace(/^@+/, "");
  const hasFollowers = row.instagram_followers_count && row.instagram_followers_count !== "undefined";
  const er = parseFloat(row.instagram_engagement_rate);
  const location = [row.location_city, row.location_country].filter(Boolean).join(", ");
  const line = { fontSize: 12, color: theme.textMid, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

  return (
    <div style={{
      background: theme.surface, border: `1px solid ${theme.border}`, borderRadius: 14,
      padding: 10, display: "flex", flexDirection: "column", gap: 10, minWidth: 0,
    }}>
      <div style={{
        position: "relative", aspectRatio: "1 / 1", borderRadius: 10, overflow: "hidden",
        background: theme.surfaceAlt, color: theme.textMuted,
        display: "flex", alignItems: "center", justifyContent: "center", fontSize: 40, fontWeight: 700,
      }}>
        {showImg
          ? <img src={avatar} alt="" draggable="false" style={{ width: "100%", height: "100%", objectFit: "cover" }} onError={() => setImgFailed(true)} />
          : initialsFor(row, "creator")}
        {(row.never_signed_up || row.disqualified_at || row.ops_hidden || row.gate_held || row.gate_approved_at || row.review_flagged_at) && (
          <div style={{ position: "absolute", left: 8, top: 8, display: "flex", flexWrap: "wrap", gap: 4 }}>
            {row.never_signed_up && (
              <span title={INVITED_TITLE} style={{ ...cardBadge, background: "#475569" }}>
                Invited, never signed up
              </span>
            )}
            {row.gate_held && (
              <span title={gateTitle(row)} style={{ ...cardBadge, background: "#6D28D9" }}>
                On the list
              </span>
            )}
            {!row.gate_held && row.gate_approved_at && (
              <span title={gateTitle(row)} style={{ ...cardBadge, background: "#15803D" }}>
                Approved
              </span>
            )}
            {row.review_flagged_at && (
              <span title={reviewFlagTitle(row)} style={{ ...cardBadge, background: "#C2410C" }}>
                Flagged for review
              </span>
            )}
            {row.disqualified_at && (
              <span title={row.disqualified_reason || "no reason recorded"} style={{ ...cardBadge, background: "#DC2626" }}>
                Ruled out
              </span>
            )}
            {row.ops_hidden && (
              <span title="Hidden from this page and from Discover" style={{ ...cardBadge, background: "#B45309" }}>
                Hidden
              </span>
            )}
          </div>
        )}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0, padding: "0 2px" }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: theme.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}
            title={name || handle}>
            {name || handle || <span style={{ color: theme.textMuted, fontStyle: "italic", fontWeight: 500 }}>(unnamed)</span>}
          </span>
          {er > 0 && (
            <span style={{ fontSize: 12, fontWeight: 600, color: theme.text, flexShrink: 0 }}>{er.toFixed(2)}% ER</span>
          )}
        </div>
        <div style={line}>
          {[handle && name ? handle : "", hasFollowers ? `${friendlyNumber(row.instagram_followers_count)} audience` : "no audience data"]
            .filter(Boolean).join(" · ")}
        </div>
        {location && <div style={line}>{location}</div>}
        <div style={{ ...line, color: theme.textMuted }} title={row.email}>
          Joined {friendlyDate(row.user_created)}{row.source && row.source !== "unknown" ? ` from ${sourceText(row)}` : ""} · {row.last_sign_in ? `seen ${friendlyDate(row.last_sign_in)}` : "never signed in"}
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: "auto" }}>
        <Btn
          size="sm"
          variant="secondary"
          onClick={onHide}
          loading={hideBusy}
          title={row.ops_hidden ? "Unhide: show again here and in Discover" : "Hide from this page and from Discover"}
          aria-label={row.ops_hidden ? "Unhide" : "Hide"}
          style={{ width: 30, height: 30, padding: 0, justifyContent: "center" }}
        >
          {!hideBusy && <EyeIcon off={!row.ops_hidden} />}
        </Btn>
        {igHandle && (
          <Btn
            size="sm"
            variant="secondary"
            href={`https://www.instagram.com/${encodeURIComponent(igHandle)}/`}
            target="_blank"
            title={`Open @${igHandle} on Instagram`}
            aria-label="Instagram"
            style={socialBtn}
          >
            <SocialIcon platform="instagram" />
          </Btn>
        )}
        {ttHandle && (
          <Btn
            size="sm"
            variant="secondary"
            href={`https://www.tiktok.com/@${encodeURIComponent(ttHandle)}`}
            target="_blank"
            title={`Open @${ttHandle} on TikTok`}
            aria-label="TikTok"
            style={socialBtn}
          >
            <SocialIcon platform="tiktok" />
          </Btn>
        )}
        <span style={{ flex: 1 }} />
        {row.review_flagged_at && (
          <Btn
            size="sm"
            variant="outline"
            onClick={onReviewed}
            loading={reviewBusy}
            title={reviewFlagTitle(row)}
            style={cardBtn}
          >
            Reviewed
          </Btn>
        )}
        {row.gate_held && (
          <Btn
            size="sm"
            variant="solid"
            color="#15803D"
            onClick={onApproveGate}
            loading={approveBusy}
            title={gateTitle(row)}
            style={cardBtn}
          >
            Approve
          </Btn>
        )}
        <Btn
          size="sm"
          variant={row.disqualified_at ? "solid" : "outline"}
          color={row.disqualified_at ? "#DC2626" : undefined}
          onClick={onDisqualify}
          loading={disqualifyBusy}
          title={row.disqualified_at
            ? `Ruled out: ${row.disqualified_reason || "no reason recorded"} — click to lift`
            : "Stop this creator applying to campaigns"}
          style={cardBtn}
        >
          {row.disqualified_at ? "Ruled out" : "Rule out"}
        </Btn>
        <Btn size="sm" variant="outline" onClick={onImpersonate} loading={busy} style={cardBtn}>
          View ↗
        </Btn>
      </div>
    </div>
  );
}

// The sign up checks, as a hover line: what failed, or who let her in.
function gateTitle(row) {
  if (row.gate_held) {
    const failed = (row.gate_failed || []).join("\n");
    return `Held back by the sign up checks${failed ? `:\n${failed}` : " (check not finished)"}\nApprove lets them in anyway.`;
  }
  if (row.gate_approved_at) {
    return `Approved past the sign up checks${row.gate_approved_by ? ` by ${row.gate_approved_by}` : ""} on ${friendlyDate(row.gate_approved_at)}`;
  }
  return "";
}

const socialBtn = { width: 30, height: 30, padding: 0, justifyContent: "center" };
const socialCellBtn = { width: 26, height: 26, padding: 0, justifyContent: "center" };

// Black line icons, like the app's SocialIcon: Instagram and TikTok.
function SocialIcon({ platform }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {platform === "tiktok"
        ? <path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5M14 3c.4 2.6 2.2 4.4 5 4.6" />
        : <>
            <rect x="3" y="3" width="18" height="18" rx="5" />
            <circle cx="12" cy="12" r="4" />
            <circle cx="17.5" cy="6.5" r="0.6" fill="currentColor" />
          </>}
    </svg>
  );
}

// Eye with a slash for Hide, open for Unhide.
function EyeIcon({ off }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {off && <path d="M3 3l18 18" />}
    </svg>
  );
}

function CreatorCardSkeleton() {
  const { theme } = useTheme();
  return (
    <div style={{
      background: theme.surface, border: `1px solid ${theme.border}`, borderRadius: 14,
      padding: 10, display: "flex", flexDirection: "column", gap: 10,
    }}>
      <Skeleton height="auto" radius={10} style={{ display: "block", aspectRatio: "1 / 1" }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "0 2px" }}>
        <Skeleton width="65%" height={14} />
        <Skeleton width="50%" height={11} />
        <Skeleton width="70%" height={11} />
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <Skeleton width={30} height={30} radius={999} />
        <span style={{ flex: 1 }} />
        <Skeleton width={74} height={28} radius={999} />
        <Skeleton width={66} height={28} radius={999} />
      </div>
    </div>
  );
}

// One switch per deleted-brand column, mirroring renderUserCell above, so the
// body can map over whatever order the header is currently in.
function renderDeletedCell(key, row, ctx) {
  const { theme, avatar, initials, showImg, onImgError, busy, onRestore } = ctx;
  switch (key) {
    case "avatar":
      return (
        <div style={{
          width: 32, height: 32, borderRadius: "50%",
          background: theme.surfaceAlt, color: theme.text,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: 11, fontWeight: 700, overflow: "hidden",
        }}>
          {showImg
            ? <img src={avatar} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} onError={onImgError} />
            : initials}
        </div>
      );
    case "store_name":
      return (
        <div style={{ minWidth: 0, fontSize: 13, fontWeight: 500, color: theme.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          <BrandLink userId={row.user_id}>{row.store_name || <span style={{ color: theme.textMuted, fontStyle: "italic" }}>(unnamed)</span>}</BrandLink>
          {row.store_website && <StoreWebsite url={row.store_website} />}
        </div>
      );
    case "email":
      return (
        <div style={{ minWidth: 0, fontSize: 13, color: theme.textMid, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {row.email}
        </div>
      );
    case "owner_name":
      return (
        <div style={{ minWidth: 0, fontSize: 13, color: theme.textMid, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {[row.first_name, row.last_name].filter(Boolean).join(" ") || <span style={{ color: theme.textMuted }}>—</span>}
        </div>
      );
    case "user_deleted":
      return (
        <div style={{ fontSize: 12, color: theme.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
          title={row.user_deleted ? new Date(row.user_deleted).toLocaleString() : ""}>
          {row.user_deleted ? friendlyDate(row.user_deleted) : "—"}
        </div>
      );
    case "purge":
      return <PurgeCell row={row} theme={theme} />;
    case "actions":
      return (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, minWidth: 0 }}>
          <Btn size="sm" color="#10B981" onClick={onRestore} loading={busy}>
            Restore
          </Btn>
        </div>
      );
    default:
      return null;
  }
}

// One soft-deleted brand row. No impersonate/manage — a deleted account can't
// be opened; the only action is to bring it back before the nightly purge.
function DeletedBrandRow({ row, theme, template, orderedColumns, busy, onRestore }) {
  const avatar = avatarFor(row, "brand");
  const initials = initialsFor(row, "brand");
  const [imgFailed, setImgFailed] = useState(false);
  const showImg = avatar && !imgFailed;

  const ctx = { theme, avatar, initials, showImg, onImgError: () => setImgFailed(true), busy, onRestore };

  return (
    <div style={{
      display: "grid",
      gridTemplateColumns: template,
      alignItems: "center",
      padding: "10px 16px",
      borderBottom: `1px solid ${theme.border}`,
      gap: 8,
    }}>
      {orderedColumns.map((col) => (
        <Fragment key={col.key}>{renderDeletedCell(col.key, row, ctx)}</Fragment>
      ))}
    </div>
  );
}

// "Purge in" urgency: red when overdue or ≤3 days, amber ≤7, muted otherwise.
// The deletion reason (if any) sits underneath as context.
function PurgeCell({ row, theme }) {
  const scheduled = row.deletion_scheduled_for;
  const days = row.days_until_purge;

  let label;
  let color = theme.textMid;
  if (scheduled == null) {
    label = "no schedule";
    color = theme.textMuted;
  } else if (row.purge_overdue) {
    label = "overdue";
    color = "#EF4444";
  } else {
    // days_until_purge is whole days remaining (floored): 0 means later today.
    label = days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"}`;
    color = days <= 3 ? "#EF4444" : days <= 7 ? "#F59E0B" : theme.textMid;
  }

  return (
    <div
      style={{ minWidth: 0, fontSize: 12, color, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      title={scheduled
        ? `Scheduled hard-delete: ${new Date(scheduled).toLocaleString()}`
        : "No purge scheduled — will stay soft-deleted until a schedule is set"}
    >
      {label}
      {row.deletion_reason && (
        <div style={{ fontSize: 10, color: theme.textMuted, fontWeight: 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {row.deletion_reason}
        </div>
      )}
    </div>
  );
}

// Maps users.account_id (set by the main app's subscription flow) to the
// customer-facing plan label. Internally the app calls the $499 family "Scale"
// and the $199 family "Growth"; brands see them as "Growth" and "Starter".
function paidPlanFromAccountId(accountId) {
  if (!accountId) return null;
  // A card plan (stripe_<plan>_<period>, billed by Stripe in GBP) keeps the
  // name the app gives it.
  if (isCardPlan(accountId)) return `${cardPlanName(accountId)} · card`;
  // Customer-facing labels (2026-07 rebrand): the $499 tier shows to brands as
  // "Growth" and the $199 tier as "Starter". Internally the app still calls these
  // Scale/Growth (plan_detection, entitlement, account_id), but ops mirrors what
  // the brand actually sees so the two views read the same.
  if (accountId.includes("shopify_499") || accountId.includes("shopify_4970") || accountId.includes("shopify_299")) return "Growth";
  if (accountId.includes("shopify_199") || accountId.includes("shopify_99")) return "Starter";
  return null; // shopify_free_plan or anything else
}

// Shopify statuses that mean "no longer a live paying subscription".
const SUB_TERMINAL = new Set(["CANCELLED", "CANCELED", "EXPIRED", "DECLINED"]);

// #RRGGBB (or #RGB) -> rgba() so a state colour can tint its own pill background.
function hexToRgba(hex, a) {
  const h = String(hex || "").replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return `rgba(115,115,115,${a})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// Held back by the main app's sign up checks (on "You're on the list").
// A creator account the main app made from a brand's invite or our outreach,
// never taken up (never_signed_up). Slate: not a problem to fix, just not a
// real sign up. Opening it lands on the sign up's last step ("Almost done"),
// which is not where she stopped: she never started.
const INVITED_TITLE = "Made for her by a brand's invite or our outreach. She has never signed up, so opening the account shows the sign up's last step: she didn't stop there.";

function InvitedPill() {
  const color = "#475569";
  return (
    <span
      title={INVITED_TITLE}
      style={{
        display: "inline-flex", alignItems: "center", flexShrink: 0,
        padding: "1px 6px", borderRadius: 999,
        fontSize: 9, fontWeight: 700, lineHeight: 1.5, letterSpacing: 0.3,
        color, background: hexToRgba(color, 0.12),
        border: `1px solid ${hexToRgba(color, 0.28)}`,
      }}
    >
      INVITED, NEVER SIGNED UP
    </span>
  );
}

// Why the main app flagged her, as a hover line.
function reviewFlagTitle(row) {
  return `Flagged for review on ${friendlyDate(row.review_flagged_at)}${row.review_flag_detail ? `: ${row.review_flag_detail}` : ""}.\nNothing is blocked by the flag. Reviewed clears it.`;
}

function ReviewFlagPill({ row }) {
  const color = "#C2410C";
  return (
    <span
      title={reviewFlagTitle(row)}
      style={{
        display: "inline-flex", alignItems: "center", flexShrink: 0,
        padding: "1px 6px", borderRadius: 999,
        fontSize: 9, fontWeight: 700, lineHeight: 1.5, letterSpacing: 0.3,
        color, background: hexToRgba(color, 0.12),
        border: `1px solid ${hexToRgba(color, 0.28)}`,
      }}
    >
      FLAGGED
    </span>
  );
}

function GatePill({ row }) {
  const color = "#6D28D9";
  return (
    <span
      title={gateTitle(row)}
      style={{
        display: "inline-flex", alignItems: "center", flexShrink: 0,
        padding: "1px 6px", borderRadius: 999,
        fontSize: 9, fontWeight: 700, lineHeight: 1.5, letterSpacing: 0.3,
        color, background: hexToRgba(color, 0.12),
        border: `1px solid ${hexToRgba(color, 0.28)}`,
      }}
    >
      ON THE LIST
    </span>
  );
}

// Marketplace-visibility marker for a brand with brands.hidden = true. Amber,
// same as the modal's pill: it is a deliberate ops state, not an error, and not
// a delete (the account still works; only the shop window is affected).
// "Other" names what was recorded (bing.com, a newsletter tag) rather than
// a word that says nothing.
function sourceText(row) {
  if (row.source === "other" && row.source_detail) return row.source_detail.split(" · ")[0];
  return signupSourceLabel(row.source);
}

function SourceCell({ row, theme }) {
  const unknown = !row.source || row.source === "unknown";
  return (
    <div
      title={signupSourceTitle(row)}
      style={{
        minWidth: 0, fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
        color: unknown ? theme.textMuted : theme.textMid, fontStyle: unknown ? "italic" : "normal",
      }}
    >
      {unknown ? "not recorded" : sourceText(row)}
    </div>
  );
}

// A brand row with no store name yet. pitched_as = the name creators pitched
// her under before she set up her store.
function UnnamedBrand({ row }) {
  const { theme } = useTheme();
  const muted = { color: theme.textMuted, fontStyle: "italic" };
  if (row.pitched_as) {
    return <span title="Store not set up yet: the name creators pitched this brand under">{row.pitched_as} <span style={muted}>· store not set up</span></span>;
  }
  return <span style={muted}>(unnamed)</span>;
}

// The brand's website under its name, opening in a new tab. Stored values
// sometimes lack the scheme ("yourmainstate.com"), so https:// is added.
function StoreWebsite({ url }) {
  const { theme } = useTheme();
  const raw = String(url).trim();
  const href = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return (
    <div style={{ fontSize: 11, fontWeight: 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        style={{ color: theme.textMuted, textDecoration: "underline", textUnderlineOffset: 2 }}
      >
        {raw}
      </a>
    </div>
  );
}

function HiddenPill({ title = "Hidden from the marketplace (Discover, campaign feed, public campaign list). Not deleted — change under Manage → Marketplace visibility." }) {
  const color = "#B45309";
  return (
    <span
      title={title}
      style={{
        display: "inline-flex", alignItems: "center", flexShrink: 0,
        padding: "1px 6px", borderRadius: 999,
        fontSize: 9, fontWeight: 700, lineHeight: 1.5, letterSpacing: 0.3,
        color, background: hexToRgba(color, 0.12),
        border: `1px solid ${hexToRgba(color, 0.28)}`,
      }}
    >
      HIDDEN
    </span>
  );
}

// A compact colour-coded status pill (dot + label) so a brand's subscription
// state reads at a glance in the dense table: green = paying/active, amber =
// trial / cancelled-in-grace, red = frozen, blue = trial offered, grey =
// cancelled / no plan. The colour is passed in by SubscriptionCell per state.
function StatePill({ text, color }) {
  return (
    <span
      style={{
        display: "inline-flex", alignItems: "center", gap: 4,
        marginTop: 3, padding: "1px 7px 1px 6px", borderRadius: 999,
        fontSize: 10, fontWeight: 600, lineHeight: 1.5,
        color, background: hexToRgba(color, 0.12),
        border: `1px solid ${hexToRgba(color, 0.28)}`,
        maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      <span style={{ width: 5, height: 5, borderRadius: "50%", background: color, flexShrink: 0 }} />
      {text}
    </span>
  );
}

// One "Subscription" column covering every state a brand can be in, read from
// app_subscriptions (the main app's Shopify source of truth) with a fallback to
// account_id + brands.trial_* where that table isn't populated yet:
//
//   {Plan} · Trial · Nd left            (amber)  — subscribed, inside the trial
//   {Plan} · Trial · Nd left · granted  (amber)  — that trial is a Linkable grant
//   {Plan} · Paying                     (green)  — subscribed, trial over, billed
//   {Plan} · Cancelled DATE             (grey)   — cancelled/expired/declined
//   {Plan} · Frozen                     (red)    — payment failed
//   {Plan} · Trial offered · Nd         (blue)   — Linkable grant not yet started
//   {Plan} · Trial expired              (grey)   — Linkable grant lapsed, no plan
//   Free                                (muted)  — chose shopify_free_plan
//   Free · trial without a card         (muted)  — a trial on the brand row with
//                                                  no card, plan or grant behind
//                                                  it: the app reads it as Free
//                                                  while card_trial is on (row 227)
//   No plan · not subscribed            (muted)  — never subscribed
//
// The "(test)" tag marks a test-mode subscription (staff/dev store) that never
// bills. The "· granted" suffix (and the offered/expired states) is what the
// old separate "Linkable trial" column carried — a Linkable-granted trial is
// delivered as a real Shopify subscription, so it belongs in the same cell.
function SubscriptionCell({ row, theme }) {
  const now = useNow();
  const accountId = row.account_id || "";
  // A row can report status='ACTIVE' while cancelled_at is set — an out-of-order
  // Shopify webhook that landed after the cancellation. That subscription is
  // dead, so treat a stamped cancelled_at as authoritative and render it as
  // cancelled rather than an ongoing trial/paying state.
  const rawStatus = (row.sub_status || "").toUpperCase();
  const status =
    rawStatus === "ACTIVE" && row.sub_cancelled_at ? "CANCELLED" : rawStatus;
  const isTest = row.sub_test === true || row.sub_test === "t";
  const testTag = isTest ? " (test)" : "";

  // Clean tier label: the account_id customer label ("Starter"), else a Linkable
  // grant's plan, else the Shopify sub name stripped of the "Linkable " prefix /
  // " (Interval)" suffix — so it reads "Starter", not "Linkable Starter (Monthly)".
  const planName =
    paidPlanFromAccountId(accountId) ||
    (row.trial_plan_name ? planLabel(row.trial_plan_name) : "") ||
    (row.sub_name
      ? String(row.sub_name)
          .replace(/^Linkable\s+/i, "")
          .replace(/\s*\((monthly|annual|yearly)\)\s*$/i, "")
          .trim()
      : "") ||
    "Plan";

  // A Linkable-granted trial (trial_plan_name set) overlays the Shopify state.
  const grant = deriveTrialState(row, now);
  const grantedActive = grant && grant.status === "active";

  // A subscription cancelled while still inside its trial keeps access until the
  // trial end (the brand's trial window stays open, so the trial exemption
  // ungates them until then) — surface that grace instead of a bare "Cancelled".
  const trialExpMs = row.trial_expiration_date && row.trial_expiration_date !== "-infinity"
    ? new Date(row.trial_expiration_date).getTime() : null;
  const inTrialGrace =
    row.trial_activation_date && row.trial_activation_date !== "-infinity" && trialExpMs && trialExpMs > now;

  const trialLine = (daysLeft) =>
    `Trial · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left${grantedActive ? " · granted" : ""}`;

  let label;
  let sub = null;
  let color = theme.textMid;
  let title = "";

  if (status && row.sub_provider === "stripe") {
    // A card plan: Stripe's own status says more than the mapped one.
    const stripeStatus = row.sub_stripe_status || "";
    const ends = row.sub_cancel_at_period_end && row.sub_current_period_end
      ? ` · ends ${new Date(row.sub_current_period_end).toLocaleDateString()}` : "";
    label = `${planName}${testTag}`;
    if (status === "FROZEN") {
      sub = cardStatusLabel(stripeStatus) || "Card past due";
      color = "#EF4444";
      title = "Card payment declined — Stripe is retrying. The plan stays on meanwhile; the brand needs to update its card in Linkable (Settings, Plan).";
    } else if (stripeStatus === "trialing") {
      const trialEnds = row.sub_trial_ends_at ? new Date(row.sub_trial_ends_at).getTime() : null;
      const daysLeft = trialEnds ? Math.max(0, Math.ceil((trialEnds - now) / 86_400_000)) : null;
      sub = daysLeft != null ? `Card trial · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left${ends}` : `Card trial${ends}`;
      color = "#F59E0B";
      title = trialEnds ? `Card plan in its trial — Stripe charges the card on ${new Date(trialEnds).toLocaleDateString()}` : "Card plan in its trial";
    } else if (status === "ACTIVE" && isTest) {
      sub = "Test";
      color = "#6B7280";
      title = "Stripe test-mode subscription — never charged, not real revenue";
    } else if (status === "ACTIVE") {
      sub = `Paying${ends}`;
      color = "#10B981";
      title = `Paying by card (Stripe)${row.sub_current_period_end ? ` — current period ends ${new Date(row.sub_current_period_end).toLocaleDateString()}` : ""}`;
    } else if (SUB_TERMINAL.has(status)) {
      const when = row.sub_cancelled_at ? new Date(row.sub_cancelled_at).toLocaleDateString() : null;
      sub = when ? `Cancelled ${when}` : "Cancelled";
      color = "#E11D48";
      title = `Card plan ${stripeStatus || status.toLowerCase()}${when ? ` on ${when}` : ""}`;
    } else {
      sub = cardStatusLabel(stripeStatus) || status.charAt(0) + status.slice(1).toLowerCase();
      color = theme.textMid;
      title = `Stripe subscription status: ${stripeStatus || status}`;
    }
  } else if (status) {
    // Authoritative: a real Shopify subscription row exists.
    if (status === "ACTIVE") {
      const trialEnds = row.sub_trial_ends_at ? new Date(row.sub_trial_ends_at).getTime() : null;
      if (trialEnds && trialEnds > now) {
        const daysLeft = Math.max(0, Math.ceil((trialEnds - now) / 86_400_000));
        label = `${planName}${testTag}`;
        sub = trialLine(daysLeft);
        color = "#F59E0B";
        title = grantedActive
          ? "In a Linkable-granted trial — Shopify starts billing when it ends"
          : `In the Shopify 14-day trial — first charge ${new Date(trialEnds).toLocaleDateString()}`;
      } else if (Number(row.sub_price_amount) === 0) {
        // An ACTIVE subscription priced at $0 (e.g. shopify_free_plan) is not
        // "Paying" — it's a free plan. Grey, not green, so it doesn't inflate
        // the paying count or read as revenue.
        label = `${planName}${testTag}`;
        sub = "Free";
        color = "#6B7280";
        title = "Active subscription on a free ($0) plan — not billed";
      } else if (isTest) {
        // Test-mode subscription (staff/dev store) never bills — it must not
        // read as green revenue. Grey "Test".
        label = planName;
        sub = "Test";
        color = "#6B7280";
        title = "Test-mode subscription — never charged, not real revenue";
      } else {
        label = `${planName}${testTag}`;
        sub = "Paying";
        color = "#10B981";
        title = row.sub_current_period_end
          ? `Paying — current period ends ${new Date(row.sub_current_period_end).toLocaleDateString()}`
          : "Active paid subscription (trial over)";
      }
    } else if (status === "FROZEN") {
      label = `${planName}${testTag}`;
      sub = "Frozen";
      color = "#EF4444";
      title = "Subscription frozen on Shopify — recurring payment failed";
    } else if (SUB_TERMINAL.has(status)) {
      const when = row.sub_cancelled_at ? new Date(row.sub_cancelled_at).toLocaleDateString() : null;
      label = `${planName}${testTag}`;
      if (inTrialGrace) {
        // Rose, like a hard cancellation — a cancelled brand should never share
        // the amber of a live trial. The "access until" text carries the grace
        // nuance; the colour says "this is churning", not "healthy trial".
        sub = `Cancelled · access until ${new Date(trialExpMs).toLocaleDateString()}`;
        color = "#E11D48";
        title = `Cancelled${when ? ` on ${when}` : ""} — keeps trial access until ${new Date(trialExpMs).toLocaleDateString()}, then gated`;
      } else {
        // Hard-cancelled with no remaining access: rose, so it reads as a
        // distinct negative state rather than the same grey as "no plan yet".
        sub = when ? `Cancelled ${when}` : "Cancelled";
        color = "#E11D48";
        title = `Subscription ${status.toLowerCase()}${when ? ` on ${when}` : ""}`;
      }
    } else {
      // PENDING / ACCEPTED / anything else Shopify reports.
      label = `${planName}${testTag}`;
      sub = status.charAt(0) + status.slice(1).toLowerCase();
      color = theme.textMid;
      title = `Shopify subscription status: ${status}`;
    }
  } else if (paidPlanFromAccountId(accountId)) {
    // Fallback: a paid account_id but no app_subscriptions row yet.
    const exp = row.trial_expiration_date && row.trial_expiration_date !== "-infinity"
      ? new Date(row.trial_expiration_date).getTime() : null;
    const activated = row.trial_activation_date && row.trial_activation_date !== "-infinity";
    if (activated && exp && exp > now) {
      const daysLeft = Math.max(0, Math.ceil((exp - now) / 86_400_000));
      label = planName;
      sub = trialLine(daysLeft);
      color = "#F59E0B";
      title = `Paid plan (${accountId}); in trial — first charge ${new Date(exp).toLocaleDateString()}`;
    } else {
      // account_id on file but NO app_subscriptions row. The sync mirrors every
      // live Shopify subscription, so a missing row means there is no confirmed
      // active subscription (cancelled, or not yet synced). Do NOT show green
      // "Paying" off a stale account_id — surface it as unconfirmed (grey).
      label = planName;
      sub = "No active sub";
      color = "#9CA3AF";
      title = `account_id "${accountId}" on file, but no active ${isCardPlan(accountId) ? "card (Stripe)" : "Shopify"} subscription is synced — likely cancelled (or awaiting next sync)`;
    }
  } else if (grant) {
    // No live Shopify plan, but a Linkable grant is on file.
    if (grant.status === "granted") {
      label = planName;
      sub = `Trial offered · ${row.trial_days || 0}d`;
      color = "#3B82F6";
      title = "Linkable trial granted but not yet started by the brand";
    } else if (grant.status === "active") {
      label = planName;
      sub = `Trial · ${grant.timeLabel} · granted`;
      color = "#F59E0B";
      title = "Linkable-granted trial active (no Shopify subscription on file)";
    } else {
      label = planName;
      sub = "Trial expired";
      color = theme.textMuted;
      title = grant.title;
    }
  } else if (row.trial_lacks_card) {
    // The card-less sign-up trial of before 10 Dec: no card, plan or grant
    // behind it. While the trial needs a card (switch card_trial) the app reads
    // the brand as Free and counts nothing down, so this cell says the same.
    const ends = trialExpMs ? new Date(trialExpMs).toLocaleDateString() : null;
    if (row.card_trial_on !== false) {
      label = "Free";
      sub = "Trial without a card";
      color = theme.textMuted;
      title = `Free in the app: the trial from sign up${ends ? ` (on the brand until ${ends})` : ""} has no card, plan or grant behind it, so it gives nothing while "Free trial needs a card" is on. Choosing a plan with a card starts the trial with the days left.`;
    } else {
      const daysLeft = trialExpMs ? Math.max(0, Math.ceil((trialExpMs - now) / 86_400_000)) : 0;
      label = "Free trial";
      sub = `Trial · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left · no card`;
      color = "#F59E0B";
      title = `Trial without a card${ends ? ` until ${ends}` : ""}: nothing is charged when it ends, the brand goes back to Free.`;
    }
  } else if (accountId === "shopify_free_plan" || accountId === "free_plan") {
    label = "Free";
    color = theme.textMid;
    title = "On the Shopify free plan";
  } else if (!accountId) {
    label = "No plan";
    sub = "not subscribed";
    color = theme.textMuted;
    const created = row.user_created ? new Date(row.user_created).getTime() : null;
    const daysSinceSignup = created ? Math.floor((now - created) / 86_400_000) : null;
    title = daysSinceSignup != null
      ? `No Shopify plan chosen — signed up ${daysSinceSignup}d ago. A cancellation also clears account_id.`
      : "No Shopify plan chosen";
  } else {
    label = "—";
    color = theme.textMuted;
    title = `Unrecognized account_id: ${accountId}`;
  }

  return (
    <div style={{ minWidth: 0, overflow: "hidden" }} title={title}>
      {sub ? (
        <>
          <div
            style={{
              fontSize: 12, fontWeight: 600, color: theme.text,
              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            }}
          >
            {label}
          </div>
          <StatePill text={sub} color={color} />
        </>
      ) : (
        // States with no detail line (Free, No plan, unrecognized) become the
        // pill itself so they still carry a colour chip rather than bare text.
        <StatePill text={label} color={color} />
      )}
    </div>
  );
}

// Shared derivation for the TRIAL PLAN / TIME LEFT columns, which track a
// LINKABLE-GRANTED trial specifically (trial_plan_name is set only by the admin
// grant flow). Since 2026-07 the main app also writes brands.trial_* for the
// standard 14-day Shopify trial, but WITHOUT a trial_plan_name — that one shows
// in the PLAN column, so we require trial_plan_name here to keep the two apart.
// Returns null when there is no granted Linkable trial to show.
function deriveTrialState(row, now) {
  if (!row.trial_plan_name) return null;

  const activated = row.trial_activation_date && row.trial_activation_date !== "-infinity"
    ? new Date(row.trial_activation_date) : null;
  const expires = row.trial_expiration_date && row.trial_expiration_date !== "-infinity"
    ? new Date(row.trial_expiration_date) : null;

  if (activated && expires && expires.getTime() > now) {
    const daysLeft = Math.max(0, Math.ceil((expires.getTime() - now) / 86_400_000));
    return {
      status: "active",
      planName: planLabel(row.trial_plan_name),
      timeLabel: `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`,
      color: "#F59E0B",
      title: `Trial active — payment starts ${expires.toLocaleDateString()}`,
    };
  }
  if (row.trial_plan_name && !activated) {
    return {
      status: "granted",
      planName: planLabel(row.trial_plan_name),
      timeLabel: `${row.trial_days || 0}d offer`,
      color: "#3B82F6",
      title: "Trial granted but not yet activated by the brand",
    };
  }
  if (activated && expires && expires.getTime() <= now) {
    return {
      status: "expired",
      planName: planLabel(row.trial_plan_name),
      timeLabel: `expired ${expires.toLocaleDateString()}`,
      color: "#EF4444",
      title: `Trial expired ${expires.toLocaleDateString()}`,
    };
  }
  return null;
}

