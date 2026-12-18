import { useState, useCallback, useEffect, useRef } from "react";
import {useLocation} from "react-router-dom";
import { useTheme } from "../../contexts/ThemeContext";
import { useDbTarget } from "../../contexts/DbTargetContext";
import { Link } from "react-router-dom";
import { api, friendlyName } from "../../lib/api";
import { ALERTS_CHANGED } from "../../lib/alerts";

// The title is the sidebar item that is lit for this page, in the sidebar's
// own words, so the two never disagree. A page the sidebar does not list
// falls back to its section name rather than a generic "Admin".
function getPageInfo(pathname) {
  if (pathname === "/") return { title: "Home", subtitle: "Live business metrics" };
  if (pathname === "/alerts") return { title: "Alerts", subtitle: "Brands that need a nudge" };
  if (pathname === "/ask") return { title: "Ask the data", subtitle: "Questions answered with a read-only query" };
  if (pathname === "/dashboard") return { title: "Dashboard", subtitle: "Database overview and analytics" };
  if (pathname.startsWith("/health")) return { title: "Brand health", subtitle: "One score per brand, and who is sliding" };
  if (pathname.startsWith("/ops/campaigns")) return { title: "Campaigns", subtitle: "Campaign operations" };
  if (pathname.startsWith("/ops/autopilot")) return { title: "Autopilot", subtitle: "The creator recruiting machine — read-only" };
  if (pathname.startsWith("/ops/pitch/creators")) return { title: "Pitch", subtitle: "Creators who pitch brands" };
  if (pathname.startsWith("/ops/pitch/daily")) return { title: "Pitch", subtitle: "What happened to pitches, day by day" };
  if (pathname.startsWith("/ops/pitch/pro")) return { title: "Pitch", subtitle: "Who pays for Pitch Pro" };
  if (pathname.startsWith("/ops/pitch/brands")) return { title: "Pitch", subtitle: "External brands creators can pitch from Discover" };
  if (pathname.startsWith("/ops/pitch")) return { title: "Pitch", subtitle: "Every pitch creators sent, and what came of it" };
  if (pathname.startsWith("/ops/costs")) return { title: "Costs & margin", subtitle: "Revenue, provider spend, and what's left" };
  if (pathname.startsWith("/ops/ai-creators")) return { title: "AI creators", subtitle: "Invented people every brand generates with" };
  if (pathname.startsWith("/ops/content")) return { title: "Campaign content", subtitle: "What creators delivered, and what the machine generated" };
  if (pathname.startsWith("/users")) return { title: "Impersonation", subtitle: "Open the main app as a brand or creator" };
  if (pathname.startsWith("/ops/help-bot")) return { title: "Help bot", subtitle: "Linkable Help: usage, cost and questions it couldn't answer" };
  if (pathname.startsWith("/ops/switches")) return { title: "Switches", subtitle: "Turn a feature of the app off or on" };
  if (pathname.startsWith("/trials")) return { title: "Trials", subtitle: "Trial grants and subscription health" };
  if (pathname.startsWith("/team")) return { title: "Team", subtitle: "Admins of this panel" };
  // GTM. The old outbound pages sit under Brands in the sidebar, so they are
  // titled Brands here too.
  if (pathname.startsWith("/gtm/brands/instagram")) return { title: "Brands", subtitle: "Instagram DMs" };
  if (pathname.startsWith("/gtm/brands/sources")) return { title: "Brands", subtitle: "Where the leads come from" };
  if (pathname.startsWith("/gtm/brands") || pathname.startsWith("/ai/prospecting")) {
    return { title: "Brands", subtitle: "Email" };
  }
  if (pathname.startsWith("/gtm/brand-newsletter")) return { title: "Brand newsletter", subtitle: "One email to brands every Thursday, from what the website published" };
  if (pathname.startsWith("/gtm/brand-acquisition")) return { title: "Brand acquisition", subtitle: "Six emails over 30 days to brands creators pitched" };
  if (pathname.startsWith("/gtm/brand-matching")) return { title: "Brand matching numbers", subtitle: "How brand matching is doing, against the brief" };
  if (pathname.startsWith("/gtm/creator-outreach")) return { title: "Creator outreach", subtitle: "Creators written to about Pitch, three emails over eight days" };
  if (pathname.startsWith("/gtm/partners")) return { title: "Strategic partners", subtitle: "People who teach creators, invited to Pitch Pro" };
  if (pathname.startsWith("/gtm/outreach")) return { title: "Outreach", subtitle: "Emails that send themselves, and what comes back" };
  if (pathname.startsWith("/gtm/creators/outreach")) return { title: "Creators", subtitle: "Outreach" };
  if (pathname.startsWith("/gtm/creators/replies")) return { title: "Creators", subtitle: "Replies" };
  if (pathname.startsWith("/gtm/creators")) return { title: "Creators", subtitle: "Creators to invite" };
  if (pathname.startsWith("/ai/campaigns/")) return { title: "Brands", subtitle: "Outbound campaign" };
  if (pathname.startsWith("/ai/agents")) return { title: "Brands", subtitle: "Outbound agents" };
  if (pathname.startsWith("/ai/inbox")) return { title: "Brands", subtitle: "Outbound inbox" };
  if (pathname === "/blog") return { title: "Blog", subtitle: "Articles published on linkable.link" };
  if (pathname === "/blog/new") return { title: "Blog", subtitle: "New article" };
  if (pathname.startsWith("/blog/")) return { title: "Blog", subtitle: "Edit article" };
  const match = pathname.match(/^\/tables\/([^/]+)/);
  if (match) {
    const table = friendlyName(match[1]);
    if (pathname.endsWith("/analytics")) return { title: `${table}`, subtitle: "Analytics" };
    if (pathname.endsWith("/new")) return { title: `${table}`, subtitle: "New record" };
    const idMatch = pathname.match(/^\/tables\/[^/]+\/(.+)$/);
    if (idMatch && idMatch[1] !== "analytics" && idMatch[1] !== "new") return { title: `${table}`, subtitle: `Record #${idMatch[1]}` };
    return { title: table, subtitle: "Browse and manage records" };
  }
  const section = pathname.split("/").filter(Boolean)[0];
  return { title: section ? friendlyName(section) : "Home", subtitle: "" };
}

export default function Header() {
  const location = useLocation();
  const { theme, mode, toggleTheme } = useTheme();
  const { target, setTarget } = useDbTarget();
  const { title, subtitle } = getPageInfo(location.pathname);
  const [isFullscreen, setIsFullscreen] = useState(!!document.fullscreenElement);
  const [dbMenuOpen, setDbMenuOpen] = useState(false);
  const dbMenuRef = useRef(null);
  // Alert badge: refreshed every 5 minutes and whenever the alerts page is visited.
  const [alertCount, setAlertCount] = useState(null);
  const onAlertsPage = location.pathname === "/alerts";
  useEffect(() => {
    let alive = true;
    const refresh = () => api.getAlerts().then((d) => {
      if (!alive) return;
      const live = d.alerts || [];
      setAlertCount({ total: live.length, danger: live.filter((a) => a.severity === "danger").length });
    }).catch(() => {});
    refresh();
    const t = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 5 * 60_000);
    window.addEventListener(ALERTS_CHANGED, refresh);
    return () => { alive = false; clearInterval(t); window.removeEventListener(ALERTS_CHANGED, refresh); };
  }, [target, onAlertsPage]);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "");

  useEffect(() => {
    if (!dbMenuOpen) return;
    function onClickOutside(e) {
      if (dbMenuRef.current && !dbMenuRef.current.contains(e.target)) setDbMenuOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [dbMenuOpen]);

  // Switching target during a session would leave stale data on screen; force
  // a reload so every in-flight cache/query starts from a clean state.
  const switchTarget = (next) => {
    setDbMenuOpen(false);
    if (next === target) return;
    setTarget(next);
    window.location.reload();
  };

  const isDev = target === "dev";
  const pillBg = isDev
    ? (mode === "dark" ? "#3D2A05" : "#FFFBEB")
    : (mode === "dark" ? "#052e16" : "#F0FDF4");
  const pillColor = isDev ? "#D97706" : "#3CBA8C";
  const pillLabel = isDev ? "Cloud SQL · Dev" : "Cloud SQL · Prod";

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
    }
  }, []);

  const iconBtn = (onClick, btnTitle, children) => (
    <button onClick={onClick} title={btnTitle} style={{
      display: "flex", alignItems: "center", justifyContent: "center",
      width: 32, height: 32, borderRadius: 999, border: `1px solid ${theme.border}`,
      background: "transparent", cursor: "pointer", color: theme.textMid,
      transition: "all 0.15s",
    }}>{children}</button>
  );

  return (
    <header style={{
      position: "sticky", top: 0, height: 56,
      background: theme.surface, borderBottom: `1px solid ${theme.border}`,
      display: "flex", alignItems: "center", justifyContent: "space-between",
      padding: "0 24px", zIndex: 90, transition: "background 0.2s, border-color 0.2s",
    }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: theme.text, letterSpacing: -0.3, textTransform: "capitalize" }}>{title}</h1>
        {subtitle && <p style={{ margin: 0, fontSize: 12, color: theme.textMuted, marginTop: 1 }}>{subtitle}</p>}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button
          onClick={() => window.dispatchEvent(new Event("lk-open-palette"))}
          title="Search anything"
          style={{
            display: "flex", alignItems: "center", gap: 8, height: 32, padding: "0 10px 0 12px", borderRadius: 999,
            border: `1px solid ${theme.border}`, background: "transparent", color: theme.textMuted, cursor: "pointer",
            fontSize: 12, fontFamily: "inherit",
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span>Search</span>
          <kbd style={{ fontSize: 10, border: `1px solid ${theme.border}`, borderRadius: 5, padding: "1px 5px", color: theme.textMuted, fontFamily: "inherit" }}>{isMac ? "⌘" : "Ctrl"} K</kbd>
        </button>
        <div ref={dbMenuRef} style={{ position: "relative" }}>
          <button
            onClick={() => setDbMenuOpen((v) => !v)}
            title={isDev
              ? "Targeting DEV database — click to switch"
              : "Targeting PROD database — click to switch"}
            style={{
              display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 500,
              padding: "4px 10px", borderRadius: 20, border: "none", cursor: "pointer",
              background: pillBg, color: pillColor,
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: pillColor }} />
            {pillLabel}
            <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ marginLeft: 2 }}>
              <path d="M2 4l3 3 3-3" />
            </svg>
          </button>
          {dbMenuOpen && (
            <div style={{
              position: "absolute", top: "calc(100% + 6px)", right: 0, minWidth: 200,
              background: theme.surface, border: `1px solid ${theme.border}`,
              borderRadius: 10, boxShadow: theme.shadowMd, zIndex: 100, overflow: "hidden",
            }}>
              <DbOption
                theme={theme} dot="#22C55E" label="Prod"
                hint="app.linkable.link"
                active={!isDev}
                onClick={() => switchTarget("prod")}
              />
              <DbOption
                theme={theme} dot="#F59E0B" label="Dev"
                hint="34.105.150.146"
                active={isDev}
                onClick={() => switchTarget("dev")}
              />
              <div style={{
                padding: "8px 12px", fontSize: 11, color: theme.textMuted,
                borderTop: `1px solid ${theme.border}`, background: theme.surfaceAlt,
                lineHeight: 1.4,
              }}>
                Auth & ops-internal tables always hit prod.
              </div>
            </div>
          )}
        </div>

        {iconBtn(toggleFullscreen, isFullscreen ? "Exit fullscreen" : "Fullscreen",
          isFullscreen ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 1v3H1M12 1v3h3M4 15v-3H1M12 15v-3h3"/>
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M1 1h4v3M15 1h-4v3M1 15h4v-3M15 15h-4v-3"/>
            </svg>
          )
        )}

        {iconBtn(toggleTheme, mode === "dark" ? "Light mode" : "Dark mode",
          mode === "dark" ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <circle cx="8" cy="8" r="3"/>
              <path d="M8 1.5v1M8 13.5v1M1.5 8h1M13.5 8h1M3.4 3.4l.7.7M11.9 11.9l.7.7M3.4 12.6l.7-.7M11.9 4.1l.7-.7"/>
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M13.5 9A5.5 5.5 0 017 2.5 5.5 5.5 0 108 14.5c2.2 0 4.1-1.3 5-3.1.16-.31.36-.74.5-1.4z"/>
            </svg>
          )
        )}
        <Link to="/alerts" title={alertCount ? `${alertCount.total} alert${alertCount.total === 1 ? "" : "s"}${alertCount.danger ? ` · ${alertCount.danger} urgent` : ""}` : "Alerts"} style={{
          position: "relative", display: "flex", alignItems: "center", justifyContent: "center",
          width: 32, height: 32, borderRadius: 999, border: `1px solid ${theme.border}`, color: theme.textMid, textDecoration: "none",
        }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></svg>
          {alertCount?.total > 0 && (
            <span style={{
              position: "absolute", top: -5, right: -6, minWidth: 18, height: 18, padding: "0 5px", borderRadius: 999,
              background: alertCount.danger ? "#DC2626" : "#D97706", color: "#fff", fontSize: 10, fontWeight: 700,
              display: "flex", alignItems: "center", justifyContent: "center", border: `2px solid ${theme.surface}`,
            }}>{alertCount.total > 99 ? "99+" : alertCount.total}</span>
          )}
        </Link>
      </div>
    </header>
  );
}

function DbOption({ theme, dot, label, hint, active, onClick }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: "flex", alignItems: "center", gap: 10, width: "100%",
        padding: "10px 12px", border: "none", background: "transparent",
        cursor: "pointer", textAlign: "left", color: theme.text,
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = theme.surfaceAlt; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
    >
      <span style={{ width: 8, height: 8, borderRadius: "50%", background: dot, flexShrink: 0 }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 500 }}>{label}</div>
        <div style={{ fontSize: 11, color: theme.textMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{hint}</div>
      </span>
      {active && (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.text }}>
          <path d="M3 8l3 3 7-7" />
        </svg>
      )}
    </button>
  );
}
