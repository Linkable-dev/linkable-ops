import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { opsRoutes } from "../routes/ops.js";

// "Hide from brand" / "Show to brand" on one application in Campaign
// Operations: an application waiting on the brand (status 2) becomes held
// (status 6), which the main app never shows the brand, and back.

const CAMPAIGN = "11111111-2222-3333-4444-555555555555";
const LINK = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

async function serve(t, { query, sign = async (keys) => keys.map(() => null) }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.admin = { email: "luca@example.com" }; req.dbTarget = "dev"; next(); });
  app.use(opsRoutes({ query, sign }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return async (path, method = "GET", body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

test("hiding moves a waiting application to held, showing moves it back", async (t) => {
  const seen = [];
  const request = await serve(t, {
    query: async (sql, params) => {
      seen.push(params);
      return { rows: [{ link_id: LINK, link_status: params[2] }] };
    },
  });
  const hide = await request(`/campaigns/${CAMPAIGN}/applications/${LINK}/brand-visibility`, "POST", { hidden: true });
  assert.equal(hide.status, 200);
  assert.equal(hide.body.hidden_from_brand, true);
  const show = await request(`/campaigns/${CAMPAIGN}/applications/${LINK}/brand-visibility`, "POST", { hidden: false });
  assert.equal(show.body.hidden_from_brand, false);
  // [link, campaign, to, from]: 2 -> 6, then 6 -> 2.
  assert.deepEqual(seen, [[LINK, CAMPAIGN, 6, 2], [LINK, CAMPAIGN, 2, 6]]);
});

test("an application that has moved on is left alone, with a sentence", async (t) => {
  const request = await serve(t, { query: async () => ({ rows: [] }) });
  const res = await request(`/campaigns/${CAMPAIGN}/applications/${LINK}/brand-visibility`, "POST", { hidden: true });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /isn’t waiting on the brand/);
});

test("a bad id or a missing answer never reaches the database", async (t) => {
  let called = false;
  const request = await serve(t, { query: async () => { called = true; return { rows: [] }; } });
  assert.equal((await request(`/campaigns/nope/applications/${LINK}/brand-visibility`, "POST", { hidden: true })).status, 404);
  assert.equal((await request(`/campaigns/${CAMPAIGN}/applications/${LINK}/brand-visibility`, "POST", {})).status, 400);
  assert.equal(called, false);
});

test("the creators list marks held applications and carries each picture", async (t) => {
  const request = await serve(t, {
    query: async (sql) => {
      if (sql.includes("GROUP BY 1, 2")) {
        return { rows: [{ source: "platform", status: "Hidden from brand", n: 1 }, { source: "platform", status: "Applied", n: 1 },
          { source: "platform", status: "Rejected", n: 3 }, { source: "external", status: "Ended", n: 2 }] };
      }
      return {
        rows: [
          { link_id: "1", source: "platform", status: "Hidden from brand", link_status: 6, creator_name: "Sarah", sales: 0, profile_pic_name: "influencer/profile/pic.jpg", instagram_profile_image: "" },
          { link_id: "2", source: "platform", status: "Applied", link_status: 2, creator_name: "Ade", sales: 0, profile_pic_name: "", instagram_profile_image: "https://cdn.example/ade.jpg" },
        ],
      };
    },
    sign: async (keys) => keys.map((k) => (k ? `https://signed/${k}` : null)),
  });
  const res = await request(`/campaigns/${CAMPAIGN}/creators`);
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 7);
  assert.equal(res.body.funnel.hidden, 1);
  assert.equal(res.body.funnel.applied, 1, "hidden, rejected and ended are not waiting on the brand");
  const [held, applied] = res.body.rows;
  assert.equal(held.status, "Hidden from brand");
  assert.equal(held.hidden_from_brand, true);
  assert.equal(held.can_hide_from_brand, true);
  assert.equal(held.creator_avatar, "https://signed/influencer/profile/pic.jpg");
  assert.equal(applied.status, "Applied");
  assert.equal(applied.hidden_from_brand, false);
  assert.equal(applied.creator_avatar, "https://cdn.example/ade.jpg");
  assert.equal("profile_pic_name" in applied, false);
});
