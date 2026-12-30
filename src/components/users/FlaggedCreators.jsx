// Impersonation > Flagged creators (QA tracker 2 row 239): collaborations
// with content or a post link 7 days overdue. The team reviews each one by
// hand and dismisses it, restricts the creator or restores their access.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTheme } from "../../contexts/ThemeContext";
import { useDbTarget } from "../../contexts/DbTargetContext";
import { api, friendlyDate } from "../../lib/api";
import { BrandLink } from "../brand/BrandLink";
import { Btn } from "../ui/Button";
import { useConfirm } from "../ui/ConfirmDialog";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { Pagination } from "../ui/Pagination";
import { Select } from "../ui/Select";
import { SkeletonGridRows } from "../ui/Skeleton";

const DATES = [
  { value: "", label: "All time" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];
const COLUMNS = [
  { key: "creator", label: "Creator", width: "minmax(190px, 1.3fr)", kind: "two-line" },
  { key: "collab", label: "Collaboration", width: "minmax(180px, 1.3fr)", kind: "two-line" },
  { key: "action", label: "Outstanding", width: "minmax(130px, 0.8fr)", kind: "two-line" },
  { key: "days", label: "Overdue", width: "80px", kind: "text" },
  { key: "status", label: "Status", width: "minmax(170px, 1.1fr)", kind: "two-line" },
  { key: "actions", label: "", width: "380px", kind: "actions" },
];
const TEMPLATE = COLUMNS.map((c) => c.width).join(" ");
const MIN_WIDTH = 1220;

const owed = (kind) => (kind === "post" ? "Post link" : "Content");
const REASON = { content: "Content not submitted", post: "Post link not submitted", other: "Other collaboration issue" };
const day = (v) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const daysText = (n) => `${n} ${n === 1 ? "day" : "days"}`;

function creatorName(row) {
  return [row.first_name, row.last_name].filter(Boolean).join(" ") || row.instagram_name
    || (row.instagram_username ? `@${row.instagram_username}` : row.email) || "Unnamed creator";
}

function pictureOf(row) {
  if (row.signed_profile_pic) return row.signed_profile_pic;
  return /^https?:\/\//.test(row.instagram_profile_image || "") ? row.instagram_profile_image : null;
}

export function FlaggedCreators() {
  const { theme } = useTheme();
  const { target } = useDbTarget();
  const { ask, dialog } = useConfirm();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [days, setDays] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [actionError, setActionError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(""); // "<flag id>:<action>"
  const [restricting, setRestricting] = useState(null);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const id = ++latest.current;
    setLoading(true);
    try {
      const out = await api.listCreatorFlags({ q, status, days, limit: pageSize, offset: (page - 1) * pageSize });
      if (id !== latest.current) return;
      setData(out);
      setError("");
      // The last row of a page was just closed: step back.
      if (!out.rows.length && page > 1) setPage((p) => p - 1);
    } catch (err) {
      if (id === latest.current) { setError(err.message); setData(null); }
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [q, status, days, page, pageSize]);

  useEffect(() => {
    const t = setTimeout(load, q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, q, target]);

  const filter = (set) => (v) => { set(v); setPage(1); };

  async function act(row, action, reason) {
    setActionError("");
    setNote("");
    setBusy(`${row.id}:${action}`);
    const name = creatorName(row);
    try {
      const out = await api.actOnCreatorFlag(row.id, action, reason);
      if (action === "dismiss") setNote(`Flag dismissed for ${name}.`);
      if (action === "restrict") setNote(`${name} is restricted and has been emailed.`);
      if (action === "restore") {
        setNote(out.active_restrictions > 0
          ? `Restriction lifted. ${name} stays restricted by ${out.active_restrictions} other collaboration${out.active_restrictions === 1 ? "" : "s"}.`
          : `Access restored for ${name}, who has been emailed.`);
      }
    } catch (err) {
      setActionError(`${name}: ${err.message}`);
    } finally {
      setBusy("");
      setRestricting(null);
      await load();
    }
  }

  async function dismiss(row) {
    const ok = await ask({
      title: `Dismiss ${creatorName(row)}'s flag?`,
      body: "It leaves this list and this deadline is never flagged again. The creator isn't told.",
      confirmLabel: "Dismiss flag",
    });
    if (ok) await act(row, "dismiss");
  }

  async function restore(row) {
    const ok = await ask({
      title: `Restore ${creatorName(row)}'s access?`,
      body: `${row.submitted_at ? `${owed(row.kind)} came in on ${day(row.submitted_at)}. ` : `${owed(row.kind)} is still missing. `}Once no other restriction is active, they can apply and accept invites again and are emailed "You're back on track".`,
      confirmLabel: "Restore access",
    });
    if (ok) await act(row, "restore");
  }

  // The creator's own page of this collaboration, in a new tab.
  async function view(row) {
    setActionError("");
    setBusy(`${row.id}:view`);
    try {
      const { gateway_url: gateway } = await api.impersonateUser(row.user_id);
      const url = new URL(gateway);
      if (row.product_id) url.pathname = `/influencers/dashboard/campaigns/${row.product_id}/collab`;
      window.open(url.toString(), "_blank", "noopener,noreferrer");
    } catch (err) {
      setActionError(`${creatorName(row)}: ${err.message}`);
    } finally {
      setBusy("");
    }
  }

  const rows = data?.rows || [];
  const counts = data?.counts;
  const muted = { fontSize: 11, color: theme.textMuted, fontWeight: 400 };
  const clip = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
  const message = (text, color) => <div style={{ padding: 32, textAlign: "center", color, fontSize: 13 }}>{text}</div>;
  const filtered = q || status || days;

  return (
    <div>
      <p style={{ fontSize: 13, color: theme.textMuted, margin: "0 0 16px", maxWidth: 760, lineHeight: 1.5 }}>
        Collaborations with content or a post link 7 days overdue. A flag blocks nothing. Before restricting, check for
        content that is already live, shipping delays, pending approvals and disputes.
      </p>

      <div style={{ marginBottom: 16, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ flex: "0 1 340px", minWidth: 220 }}>
          <Input value={q} onChange={(e) => filter(setQ)(e.target.value)} placeholder="Search by creator, brand, campaign…" />
        </div>
        {[["", "All", counts?.all], ["pending", "Pending review", counts?.pending], ["restricted", "Restricted", counts?.restricted]].map(([id, label, n]) => (
          <Btn key={id} size="sm" variant={status === id ? "solid" : "outline"} onClick={() => filter(setStatus)(id)}>
            {label}{n == null ? "" : ` (${n})`}
          </Btn>
        ))}
        <Select size="sm" value={days} onChange={(v) => filter(setDays)(String(v))} options={DATES}
          ariaLabel="Filter by date" style={{ width: 150 }} />
        {status === "restricted" && counts && (
          <span style={{ fontSize: 13, color: theme.textMuted }}>
            {counts.restricted_creators} {counts.restricted_creators === 1 ? "creator" : "creators"} restricted
          </span>
        )}
      </div>

      {note && <div role="status" style={{ marginBottom: 12, fontSize: 13, color: theme.textMid }}>{note}</div>}
      {actionError && <div role="alert" style={{ marginBottom: 12, fontSize: 13, color: "#EF4444" }}>{actionError}</div>}

      <div style={{ background: theme.surface, border: `1px solid ${theme.border}`, borderRadius: 12, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <div style={{ minWidth: MIN_WIDTH }}>
            <div style={{
              display: "grid", gridTemplateColumns: TEMPLATE, gap: 12, padding: "10px 16px",
              borderBottom: `1px solid ${theme.border}`, background: theme.surfaceAlt,
              fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5, color: theme.textMuted,
            }}>
              {COLUMNS.map((c) => <span key={c.key}>{c.label}</span>)}
            </div>
            {loading && !data ? (
              <SkeletonGridRows template={TEMPLATE} columns={COLUMNS} rows={6} />
            ) : error ? message(error, "#EF4444")
              : data && !data.available ? message("This database has no flags yet. They arrive with the main app's next promotion.", theme.textMuted)
              : !rows.length ? message(filtered ? "No flags match these filters." : "No creator is flagged or restricted.", theme.textMuted)
              : rows.map((row, i) => {
                // A creator with several collaborations is named once.
                const again = i > 0 && rows[i - 1].user_id === row.user_id && rows[i - 1].status === row.status;
                const restricted = row.status === "restricted";
                const picture = pictureOf(row);
                const color = restricted ? "#DC2626" : "#C2410C";
                return (
                  <div key={row.id} style={{
                    display: "grid", gridTemplateColumns: TEMPLATE, gap: 12, padding: "12px 16px", alignItems: "center",
                    borderTop: i > 0 && !again ? `1px solid ${theme.border}` : "none", opacity: loading ? 0.6 : 1,
                  }}>
                    {again ? <span style={{ ...muted, paddingLeft: 42 }}>Same creator</span> : (
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        {picture
                          ? <img src={picture} alt="" style={{ width: 32, height: 32, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
                          : <span style={{ width: 32, height: 32, borderRadius: "50%", background: theme.surfaceAlt, flexShrink: 0 }} />}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ ...clip, fontSize: 13, fontWeight: 500, color: theme.text }}>{creatorName(row)}</div>
                          {row.instagram_username
                            ? <a href={`https://www.instagram.com/${encodeURIComponent(row.instagram_username.replace(/^@+/, ""))}/`} target="_blank" rel="noopener noreferrer"
                                style={{ ...muted, ...clip, display: "block" }}>@{row.instagram_username.replace(/^@+/, "")}</a>
                            : <div style={{ ...muted, ...clip }}>{row.email}</div>}
                        </div>
                      </div>
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ ...clip, fontSize: 13, color: theme.text }}>
                        {row.brand_user_id ? <BrandLink userId={row.brand_user_id}>{row.brand_name || "Unnamed brand"}</BrandLink> : "Brand removed"}
                      </div>
                      <div style={{ ...muted, ...clip }} title={row.product_title}>{row.product_title || "Campaign removed"}</div>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, color: theme.textMid }}>{owed(row.kind)}</div>
                      <div style={muted}>{row.submitted_at ? `Came in ${day(row.submitted_at)}` : `Due ${day(row.due_at)}`}</div>
                    </div>
                    <div style={{ fontSize: 13, color: row.submitted_at ? theme.textMuted : theme.text, whiteSpace: "nowrap" }}>
                      {row.submitted_at ? "—" : daysText(row.days_overdue)}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color }}>{restricted ? "Restricted" : "Pending review"}</div>
                      <div style={{ ...muted, ...clip }} title={restricted ? `${REASON[row.restrict_reason] || ""}, by ${row.restricted_by}` : undefined}>
                        {restricted
                          ? `${day(row.restricted_at)} · ${REASON[row.restrict_reason] || "Collaboration issue"}`
                          : `Flagged ${friendlyDate(row.flagged_at)}`}
                      </div>
                      {restricted && <div style={{ ...muted, ...clip }}>By {row.restricted_by}</div>}
                    </div>
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                      <Btn size="sm" variant="secondary" loading={busy === `${row.id}:view`} disabled={!!busy} onClick={() => view(row)}>View collaboration</Btn>
                      {restricted ? (
                        <Btn size="sm" variant="solid" loading={busy === `${row.id}:restore`} disabled={!!busy} onClick={() => restore(row)}>Restore access</Btn>
                      ) : (
                        <>
                          <Btn size="sm" variant="outline" loading={busy === `${row.id}:dismiss`} disabled={!!busy} onClick={() => dismiss(row)}>Dismiss flag</Btn>
                          <Btn size="sm" variant="danger" loading={busy === `${row.id}:restrict`} disabled={!!busy} onClick={() => setRestricting(row)}>Restrict creator</Btn>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {data?.total > 0 && (
        <Pagination page={page} pageSize={pageSize} total={data.total} onPageChange={setPage}
          onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} />
      )}
      {restricting && (
        <RestrictModal row={restricting} loading={busy === `${restricting.id}:restrict`}
          onCancel={() => setRestricting(null)} onConfirm={(reason) => act(restricting, "restrict", reason)} />
      )}
      {dialog}
    </div>
  );
}

function RestrictModal({ row, loading, onCancel, onConfirm }) {
  const { theme } = useTheme();
  const [reason, setReason] = useState(row.kind);
  return (
    <Modal open onClose={loading ? undefined : onCancel} title={`Restrict ${creatorName(row)}?`} width={460}>
      <p style={{ fontSize: 13, color: theme.textMid, margin: 0, lineHeight: 1.5 }}>
        They can't apply to campaigns or accept invites until you restore their access. Current collaborations, messages,
        earnings and Pitch keep working. They are emailed the reason you choose.
      </p>
      <div style={{ marginTop: 14 }}>
        <Select value={reason} onChange={(v) => setReason(String(v))} ariaLabel="Reason"
          options={[row.kind, "other"].map((value) => ({ value, label: REASON[value] }))} />
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
        <Btn variant="secondary" onClick={onCancel} disabled={loading}>Cancel</Btn>
        <Btn variant="danger" loading={loading} onClick={() => onConfirm(reason)}>Restrict creator</Btn>
      </div>
    </Modal>
  );
}
