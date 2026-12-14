import { cloudSqlQuery } from "./cloudsql.js";

// Linkable Help, the help bubble in the main app (service-content
// help_chat.py): how much it is used, what it costs, and what it could not
// answer. Read from help_chat_questions, one row per question, which the
// main app keeps for 180 days with no user id: `asker` is an anonymous code
// (a keyed hash the app makes), so people can be counted but not named.

// Opus 5.5 list price, US dollars per million tokens. Mirrors PRICE in
// outreach-answers.js. Cache writes cost 1.25x input, cache reads 0.1x.
export const PRICE = { in: 4, out: 20 };

const costSql = (t = "") => `(
  (${t}input_tokens + ${t}cache_write_tokens * 1.25 + ${t}cache_read_tokens * 0.1) / 1e6 * ${PRICE.in}
  + ${t}output_tokens / 1e6 * ${PRICE.out}
)`;
const COST_SQL = costSql();

export const RANGES = [7, 30, 90];
const FILTERS = ["all", "unanswered", "blocked"];
const ROLES = ["all", "brand", "creator"];

// Postgres "undefined_table": this database's app has no help bot yet.
const noTable = (e) => e?.code === "42P01";
// "undefined_column": the app is older than the usage columns.
const noColumn = (e) => e?.code === "42703";

const n = (v) => Number(v || 0);

export async function helpBotSummary(dbTarget, { days = 30, query = cloudSqlQuery } = {}) {
  const range = RANGES.includes(Number(days)) ? Number(days) : 30;
  try {
    const [totals, daily, pages] = await Promise.all([
      query(
        `SELECT count(*)::int AS questions,
                count(*) FILTER (WHERE turn = 1)::int AS conversations,
                count(DISTINCT asker) FILTER (WHERE asker <> '')::int AS people,
                count(DISTINCT asker) FILTER (WHERE asker <> '' AND role = 'brand')::int AS brand_people,
                count(DISTINCT asker) FILTER (WHERE asker <> '' AND role = 'creator')::int AS creator_people,
                count(*) FILTER (WHERE role = 'brand')::int AS brand_questions,
                count(*) FILTER (WHERE role = 'creator')::int AS creator_questions,
                count(*) FILTER (WHERE answered)::int AS answered,
                count(*) FILTER (WHERE blocked <> '')::int AS blocked,
                coalesce(round(avg(ms) FILTER (WHERE ms > 0)), 0)::int AS avg_ms,
                coalesce(sum(${COST_SQL}), 0)::float AS cost_usd,
                coalesce(sum(input_tokens + cache_write_tokens + cache_read_tokens), 0)::bigint AS input_tokens,
                coalesce(sum(cache_read_tokens), 0)::bigint AS cache_read_tokens,
                coalesce(sum(output_tokens), 0)::bigint AS output_tokens
           FROM help_chat_questions
          WHERE created > now() - make_interval(days => $1)`,
        [range], dbTarget,
      ),
      query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day,
                count(q.id) FILTER (WHERE q.role = 'brand')::int AS brand,
                count(q.id) FILTER (WHERE q.role = 'creator')::int AS creator,
                count(q.id) FILTER (WHERE q.id IS NOT NULL AND NOT q.answered)::int AS unanswered,
                count(DISTINCT q.asker) FILTER (WHERE q.asker <> '')::int AS people,
                coalesce(sum(${costSql("q.")}), 0)::float AS cost_usd
           FROM generate_series(date_trunc('day', now()) - make_interval(days => $1 - 1), date_trunc('day', now()), interval '1 day') AS d
           LEFT JOIN help_chat_questions q ON date_trunc('day', q.created) = d
          GROUP BY d ORDER BY d`,
        [range], dbTarget,
      ),
      query(
        `SELECT page, count(*)::int AS questions,
                count(*) FILTER (WHERE NOT answered)::int AS unanswered
           FROM help_chat_questions
          WHERE created > now() - make_interval(days => $1)
          GROUP BY page ORDER BY questions DESC, page LIMIT 10`,
        [range], dbTarget,
      ),
    ]);
    const t = totals.rows[0] || {};
    return {
      ready: true,
      days: range,
      price: PRICE,
      totals: {
        questions: n(t.questions),
        conversations: n(t.conversations),
        people: n(t.people),
        brandPeople: n(t.brand_people),
        creatorPeople: n(t.creator_people),
        brandQuestions: n(t.brand_questions),
        creatorQuestions: n(t.creator_questions),
        answered: n(t.answered),
        blocked: n(t.blocked),
        avgMs: n(t.avg_ms),
        costUsd: n(t.cost_usd),
        inputTokens: n(t.input_tokens),
        cacheReadTokens: n(t.cache_read_tokens),
        outputTokens: n(t.output_tokens),
      },
      daily: daily.rows.map((r) => ({
        day: r.day, brand: n(r.brand), creator: n(r.creator), unanswered: n(r.unanswered),
        people: n(r.people), costUsd: n(r.cost_usd),
      })),
      pages: pages.rows.map((r) => ({ page: r.page || "(unknown)", questions: n(r.questions), unanswered: n(r.unanswered) })),
    };
  } catch (e) {
    if (noTable(e) || noColumn(e)) return { ready: false, days: range };
    throw e;
  }
}

// One page of questions, newest first. Filtered and paged in the database.
export async function helpBotQuestions(dbTarget, {
  filter = "all", role = "all", days = 30, page = 1, pageSize = 25, query = cloudSqlQuery,
} = {}) {
  const f = FILTERS.includes(filter) ? filter : "all";
  const r = ROLES.includes(role) ? role : "all";
  const range = RANGES.includes(Number(days)) ? Number(days) : 30;
  const size = [25, 50, 100].includes(Number(pageSize)) ? Number(pageSize) : 25;
  const p = Math.max(1, Math.floor(Number(page) || 1));

  const where = ["created > now() - make_interval(days => $1)"];
  if (f === "unanswered") where.push("NOT answered");
  if (f === "blocked") where.push("blocked <> ''");
  if (r !== "all") where.push(`role = '${r}'`);
  const sql = where.join(" AND ");
  try {
    const [rows, count] = await Promise.all([
      query(
        `SELECT id, created, role, page, question, reply, answered, blocked, turn, ms,
                ${COST_SQL}::float AS cost_usd
           FROM help_chat_questions WHERE ${sql}
          ORDER BY created DESC, id DESC LIMIT $2 OFFSET $3`,
        [range, size, (p - 1) * size], dbTarget,
      ),
      query(`SELECT count(*)::int AS total FROM help_chat_questions WHERE ${sql}`, [range], dbTarget),
    ]);
    return {
      ready: true,
      total: n(count.rows[0]?.total),
      page: p,
      pageSize: size,
      rows: rows.rows.map((x) => ({
        id: String(x.id), created: x.created, role: x.role, page: x.page, question: x.question,
        reply: x.reply, answered: x.answered === true, blocked: x.blocked || "", turn: n(x.turn),
        ms: n(x.ms), costUsd: n(x.cost_usd),
      })),
    };
  } catch (e) {
    if (noTable(e) || noColumn(e)) return { ready: false, total: 0, page: p, pageSize: size, rows: [] };
    throw e;
  }
}
