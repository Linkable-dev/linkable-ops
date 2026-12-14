import { test } from "node:test";
import assert from "node:assert/strict";
import { helpBotQuestions, helpBotSummary } from "../lib/helpBot.js";

// Help bot: the main app's help bubble, read from help_chat_questions on the
// database that was picked. Filters and paging happen in SQL, and a database
// whose app has no help bot yet says so instead of failing.

const totals = {
  questions: 12, conversations: 5, people: 4, brand_people: 3, creator_people: 1,
  brand_questions: 9, creator_questions: 3, answered: 10, blocked: 1, avg_ms: 4200,
  cost_usd: 0.42, input_tokens: "90000", cache_read_tokens: "80000", output_tokens: "3000",
};

function fakeQuery(handlers) {
  const seen = [];
  const query = async (sql, params, target) => {
    seen.push({ sql, params, target });
    for (const [match, rows] of handlers) if (match.test(sql)) return { rows };
    return { rows: [] };
  };
  return { query, seen };
}

test("the summary reads the picked database and the asked range", async () => {
  const { query, seen } = fakeQuery([
    [/count\(DISTINCT asker\)[\s\S]*FROM help_chat_questions\s+WHERE created/, [totals]],
    [/generate_series/, [{ day: "2026-12-14", brand: 2, creator: 1, unanswered: 1, people: 2, cost_usd: 0.1 }]],
    [/GROUP BY page/, [{ page: "/brands/dashboard/campaigns", questions: 5, unanswered: 1 }]],
  ]);
  const out = await helpBotSummary("dev", { days: "7", query });
  assert.equal(out.ready, true);
  assert.equal(out.days, 7);
  assert.equal(out.totals.people, 4);
  assert.equal(out.totals.inputTokens, 90000);
  assert.deepEqual(out.daily[0], { day: "2026-12-14", brand: 2, creator: 1, unanswered: 1, people: 2, costUsd: 0.1 });
  assert.equal(out.pages[0].page, "/brands/dashboard/campaigns");
  assert.ok(seen.every((s) => s.target === "dev" && s.params[0] === 7));
});

test("a range that is not offered falls back to 30 days", async () => {
  const { query, seen } = fakeQuery([]);
  const out = await helpBotSummary("prod", { days: "1; drop table users", query });
  assert.equal(out.days, 30);
  assert.ok(seen.every((s) => s.params[0] === 30));
});

test("a database whose app has no help bot, or older columns, says not ready", async () => {
  for (const code of ["42P01", "42703"]) {
    const query = async () => { throw Object.assign(new Error("missing"), { code }); };
    assert.equal((await helpBotSummary("prod", { query })).ready, false);
    assert.deepEqual((await helpBotQuestions("prod", { query })).rows, []);
  }
});

test("questions are filtered and paged in SQL, never with what the browser typed", async () => {
  const { query, seen } = fakeQuery([
    [/SELECT count\(\*\)::int AS total/, [{ total: 60 }]],
    [/ORDER BY created DESC/, [{ id: 7, created: "2026-12-14", role: "brand", page: "/brands", question: "How?", reply: "Like this.", answered: false, blocked: "", turn: 2, ms: 3000, cost_usd: 0.03 }]],
  ]);
  const out = await helpBotQuestions("prod", { filter: "unanswered", role: "brand", days: 90, page: "3", pageSize: "50", query });
  assert.equal(out.total, 60);
  assert.equal(out.rows[0].id, "7");
  const list = seen.find((s) => /ORDER BY created DESC/.test(s.sql));
  assert.match(list.sql, /NOT answered/);
  assert.match(list.sql, /role = 'brand'/);
  assert.deepEqual(list.params, [90, 50, 100]);

  const { query: q2, seen: s2 } = fakeQuery([]);
  await helpBotQuestions("prod", { filter: "x' OR 1=1", role: "admin'--", pageSize: 9999, page: -4, query: q2 });
  const l2 = s2.find((s) => /ORDER BY created DESC/.test(s.sql));
  assert.doesNotMatch(l2.sql, /NOT answered|role =|OR 1=1|admin/);
  assert.deepEqual(l2.params, [30, 25, 0]);
});
