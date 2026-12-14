// Help bot: Linkable Help, the help bubble brands and creators use in the
// main app. How much it is used, what it costs, where people ask from, and
// every question it could not answer, which is where the fact sheet
// (service-content/app/help_knowledge.md) needs a line.
//
// The main app keeps each question for 180 days with no user id. "People"
// are counted with an anonymous code, so nobody is named here.

import { useEffect, useState } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { useDbTarget } from "../contexts/DbTargetContext";
import { api, friendlyDate } from "../lib/api";
import { TabBar } from "../components/ui/TabBar";
import { Pagination } from "../components/ui/Pagination";
import { SkeletonStat, SkeletonListRows } from "../components/ui/Skeleton";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";

const BRAND = "#0A0A0A";
const BRAND_DARK = "#FAFAFA";
const CREATOR = "#10B981";

const num = (n) => Number(n || 0).toLocaleString("en-US");
const usd = (n) => {
  const v = Number(n || 0);
  return `$${v < 1 && v > 0 ? v.toFixed(3) : v.toFixed(2)}`;
};
const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");
const seconds = (ms) => (ms ? `${(ms / 1000).toFixed(1)}s` : "—");

function Section({ title, hint, children }) {
  const { theme } = useTheme();
  return (
    <div style={{ marginBottom: 30 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 12, flexWrap: "wrap" }}>
        <h2 style={{ fontSize: 13, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: theme.textMid, margin: 0 }}>
          {title}
        </h2>
        {hint && <span style={{ fontSize: 12, color: theme.textMuted }}>{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function Box({ children, span = 3, pad = 18, style }) {
  const { theme } = useTheme();
  return (
    <div className={`lk-c${span}`} style={{
      background: theme.surface, border: `1px solid ${theme.border}`, borderRadius: 12,
      padding: pad, minWidth: 0, boxSizing: "border-box", ...style,
    }}>
      {children}
    </div>
  );
}

function Stat({ label, value, sub, span = 3 }) {
  const { theme } = useTheme();
  return (
    <Box span={span}>
      <div style={{ fontSize: 12, color: theme.textMuted, fontWeight: 500, marginBottom: 8 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: theme.text, lineHeight: 1.1, letterSpacing: -0.5 }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: theme.textMuted, marginTop: 6 }}>{sub}</div>}
    </Box>
  );
}

function Pill({ children, tone }) {
  const tones = {
    green: ["#059669", "#D1FAE5"], red: ["#DC2626", "#FEE2E2"], amber: ["#B45309", "#FEF3C7"], grey: ["#525252", "#F5F5F5"],
  };
  const [color, background] = tones[tone] || tones.grey;
  return (
    <span style={{
      fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.4,
      borderRadius: 4, padding: "1px 5px", color, background, whiteSpace: "nowrap",
    }}>{children}</span>
  );
}

function DailyChart({ daily, theme, mode }) {
  const tick = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const tooltipStyle = { background: theme.surface, border: `1px solid ${theme.border}`, borderRadius: 8, boxShadow: theme.shadowMd, fontSize: 12, color: theme.text };
  return (
    <Box span={12}>
      <div style={{ fontSize: 13, fontWeight: 600, color: theme.text, marginBottom: 10 }}>Questions per day</div>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={daily}>
          <CartesianGrid strokeDasharray="3 3" stroke={theme.border} vertical={false} />
          <XAxis dataKey="day" tick={{ fontSize: 9, fill: theme.textMuted }} tickLine={false} tickFormatter={tick} minTickGap={12} />
          <YAxis allowDecimals={false} tick={{ fontSize: 9, fill: theme.textMuted }} axisLine={false} tickLine={false} width={28} />
          <Tooltip
            contentStyle={tooltipStyle}
            labelFormatter={tick}
            formatter={(v, name) => [num(v), name]}
            cursor={{ fill: theme.surfaceAlt }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="brand" name="Brands" stackId="q" fill={mode === "dark" ? BRAND_DARK : BRAND} />
          <Bar dataKey="creator" name="Creators" stackId="q" fill={CREATOR} radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </Box>
  );
}

function QuestionRow({ q, last }) {
  const { theme } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <div style={{ padding: "12px 16px", borderBottom: last ? "none" : `1px solid ${theme.border}` }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", marginBottom: 4 }}>
        <Pill tone={q.role === "creator" ? "green" : "grey"}>{q.role === "creator" ? "Creator" : "Brand"}</Pill>
        {q.blocked ? <Pill tone="red">Blocked: {q.blocked}</Pill> : q.answered ? <Pill tone="green">Answered</Pill> : <Pill tone="amber">Not answered</Pill>}
        <span style={{ fontSize: 11, color: theme.textMuted }}>
          {friendlyDate(q.created)} · {q.page || "unknown page"}
          {q.turn > 1 ? ` · question ${q.turn} of a conversation` : ""} · {seconds(q.ms)} · {usd(q.costUsd)}
        </span>
      </div>
      <div style={{ fontSize: 13, color: theme.text, fontWeight: 500, lineHeight: 1.45, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {q.question}
      </div>
      {q.reply && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          style={{ marginTop: 6, padding: 0, border: "none", background: "none", fontFamily: "inherit", fontSize: 12, color: theme.textMid, cursor: "pointer", textDecoration: "underline" }}
        >
          {open ? "Hide the answer" : "Show the answer"}
        </button>
      )}
      {open && (
        <div style={{
          marginTop: 8, padding: "10px 12px", borderRadius: 8, background: theme.surfaceAlt,
          fontSize: 12.5, color: theme.textMid, lineHeight: 1.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere",
        }}>{q.reply}</div>
      )}
    </div>
  );
}

export default function HelpBotPage() {
  const { theme, mode } = useTheme();
  const { target } = useDbTarget();
  const where = target === "dev" ? "dev" : "production";

  const [days, setDays] = useState(30);
  const [filter, setFilter] = useState("unanswered");
  const [role, setRole] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Each answer remembers which request it is for; an older one counts as
  // still loading, so nothing needs resetting when the choice changes.
  const summaryKey = `${target}|${days}`;
  const listKey = `${target}|${days}|${filter}|${role}|${page}|${pageSize}`;
  const [summaryState, setSummaryState] = useState(null);
  const [listState, setListState] = useState(null);

  useEffect(() => {
    let alive = true;
    const [, d] = summaryKey.split("|");
    api.getHelpBotSummary(Number(d))
      .then((data) => alive && setSummaryState({ key: summaryKey, data }))
      .catch((e) => alive && setSummaryState({ key: summaryKey, error: e.message }));
    return () => { alive = false; };
  }, [summaryKey]);

  useEffect(() => {
    let alive = true;
    const [, d, f, r, p, size] = listKey.split("|");
    api.getHelpBotQuestions({ filter: f, role: r, days: Number(d), page: Number(p), pageSize: Number(size) })
      .then((data) => alive && setListState({ key: listKey, data }))
      .catch((e) => alive && setListState({ key: listKey, error: e.message }));
    return () => { alive = false; };
  }, [listKey]);

  const summary = summaryState?.key === summaryKey ? summaryState.data || null : null;
  const error = summaryState?.key === summaryKey ? summaryState.error || "" : "";
  const list = listState?.key === listKey ? listState.data || null : null;
  const listError = listState?.key === listKey ? listState.error || "" : "";

  const t = summary?.totals;
  const notReady = summary && !summary.ready;

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, color: theme.text, margin: 0 }}>Help bot</h1>
        <p style={{ fontSize: 13, color: theme.textMuted, margin: "4px 0 0", maxWidth: 780 }}>
          Linkable Help, the help bubble in the app, on <b>{where}</b>. How much brands and creators use it, what it
          costs, and the questions it couldn&apos;t answer: each of those is a fact missing from its fact sheet. Questions
          are kept for 180 days and never name who asked. Turn the bubble off or on in Switches.
        </p>
      </div>

      <TabBar
        tabs={[[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"]]}
        active={days}
        onSelect={(d) => { setDays(d); setPage(1); }}
      />

      {error && <Box span={12} style={{ marginBottom: 12 }}><div style={{ color: theme.danger, fontSize: 13 }}>{error}</div></Box>}

      {notReady ? (
        <Box span={12}>
          <div style={{ fontSize: 13, color: theme.textMuted, textAlign: "center" }}>
            The app on {where} doesn&apos;t have the help bot&apos;s usage numbers yet.
          </div>
        </Box>
      ) : (
        <>
          <Section title="Usage">
            {!t ? (
              <div className="lk-grid">
                {[0, 1, 2, 3].map((i) => <div key={i} className="lk-c3"><SkeletonStat variant="stat" seed={i} /></div>)}
              </div>
            ) : (
              <div className="lk-grid">
                <Stat label="Questions" value={num(t.questions)}
                  sub={`${num(t.brandQuestions)} from brands · ${num(t.creatorQuestions)} from creators`} />
                <Stat label="People" value={num(t.people)}
                  sub={`${num(t.brandPeople)} brands · ${num(t.creatorPeople)} creators`} />
                <Stat label="Conversations" value={num(t.conversations)}
                  sub={t.conversations ? `${(t.questions / t.conversations).toFixed(1)} questions each` : "—"} />
                <Stat label="Answered" value={pct(t.answered, t.questions)}
                  sub={`${num(t.questions - t.answered)} not answered${t.blocked ? ` · ${num(t.blocked)} blocked by the safety check` : ""}`} />
              </div>
            )}
          </Section>

          <Section title="Cost" hint={`Estimated from tokens at Opus list price ($${summary?.price?.in ?? 4} in / $${summary?.price?.out ?? 20} out per million)`}>
            {!t ? (
              <div className="lk-grid">
                {[0, 1, 2, 3].map((i) => <div key={i} className="lk-c3"><SkeletonStat variant="stat" seed={i} /></div>)}
              </div>
            ) : (
              <div className="lk-grid">
                <Stat label="Spend" value={usd(t.costUsd)} sub={`in the last ${days} days`} />
                <Stat label="Per question" value={t.questions ? usd(t.costUsd / t.questions) : "—"} />
                <Stat label="Cached" value={pct(t.cacheReadTokens, t.inputTokens)}
                  sub="of input read from cache (cheaper)" />
                <Stat label="Answer time" value={seconds(t.avgMs)} sub="average" />
              </div>
            )}
          </Section>

          {summary?.daily?.length > 0 && (
            <Section title="Over time">
              <div className="lk-grid"><DailyChart daily={summary.daily} theme={theme} mode={mode} /></div>
            </Section>
          )}

          {summary?.pages?.length > 0 && (
            <Section title="Where people ask from" hint="Pages, with ids taken out">
              <Box span={12} pad={0}>
                {summary.pages.map((p, i) => (
                  <div key={p.page} style={{
                    display: "flex", gap: 12, alignItems: "baseline", padding: "10px 16px",
                    borderBottom: i === summary.pages.length - 1 ? "none" : `1px solid ${theme.border}`,
                  }}>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: theme.text, overflowWrap: "anywhere" }}>{p.page}</span>
                    <span style={{ fontSize: 12, color: theme.textMuted }}>{num(p.questions)} questions</span>
                    <span style={{ fontSize: 12, color: p.unanswered ? "#B45309" : theme.textMuted, width: 110, textAlign: "right" }}>
                      {num(p.unanswered)} not answered
                    </span>
                  </div>
                ))}
              </Box>
            </Section>
          )}
        </>
      )}

      {!notReady && (
        <Section title="Questions" hint="Newest first">
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <TabBar
              tabs={[["unanswered", "Not answered"], ["all", "All"], ["blocked", "Blocked"]]}
              active={filter}
              onSelect={(f) => { setFilter(f); setPage(1); }}
            />
            <TabBar
              tabs={[["all", "Everyone"], ["brand", "Brands"], ["creator", "Creators"]]}
              active={role}
              onSelect={(r) => { setRole(r); setPage(1); }}
            />
          </div>
          {listError && <div style={{ color: theme.danger, fontSize: 13, marginBottom: 8 }}>{listError}</div>}
          <Box span={12} pad={0} style={{ overflow: "hidden" }}>
            {!list && !listError ? (
              <SkeletonListRows rows={4} padding="14px 16px" lines={[["20%", 11], ["70%", 13]]} />
            ) : list?.rows?.length ? (
              list.rows.map((q, i) => <QuestionRow key={q.id} q={q} last={i === list.rows.length - 1} />)
            ) : (
              <div style={{ padding: 16, textAlign: "center", color: theme.textMuted, fontSize: 13 }}>
                {filter === "unanswered" ? "Every question in this period was answered." : "No questions in this period."}
              </div>
            )}
          </Box>
          {list?.total > 0 && (
            <Pagination
              page={page}
              pageSize={pageSize}
              total={list.total}
              onPageChange={setPage}
              onPageSizeChange={(s) => { setPageSize(s); setPage(1); }}
            />
          )}
        </Section>
      )}
    </div>
  );
}
