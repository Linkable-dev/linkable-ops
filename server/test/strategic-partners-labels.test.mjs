import { test } from "node:test";
import assert from "node:assert/strict";
import { PARTNER_VIEWS, SEGMENT_LABELS, partnerProgress, partnerOutreach, scoreLine, weekLine, invitedLine } from "../../src/components/gtm/strategicPartners.js";
import { VIEWS, SEGMENTS } from "../lib/strategic-partners.js";

test("the page's tabs are the server's views", () => {
  assert.deepEqual(PARTNER_VIEWS.map((v) => v.value).sort(), Object.keys(VIEWS).sort());
  assert.equal(PARTNER_VIEWS[0].count(1), "1 person waiting for a Send");
});

test("a goal bar never passes 100 and reads a missing number as 0", () => {
  assert.deepEqual(partnerProgress(50, 200), { value: "50", goal: "200", percent: 25 });
  assert.equal(partnerProgress(9000, 7500).percent, 100);
  assert.deepEqual(partnerProgress(undefined, 7500), { value: "0", goal: "7,500", percent: 0 });
});

test("where a person is in the emails", () => {
  assert.equal(partnerOutreach(null), null);
  assert.equal(partnerOutreach({ status: "active", step: 0 }).label, "First email waiting");
  assert.equal(partnerOutreach({ status: "active", step: 2 }).label, "Email 2 of 4 sent");
  assert.equal(partnerOutreach({ status: "replied", intent: "interested" }).label, "Said yes");
  assert.equal(partnerOutreach({ status: "replied", intent: "interested", needs_person: true }).label, "Needs you");
  assert.equal(partnerOutreach({ status: "unsubscribed", step: 1 }).label, "Asked us to stop");
  assert.equal(partnerOutreach({ status: "done", step: 4 }).label, "All 4 sent, no answer");
});

test("scores, the week and an invited partner's line", () => {
  assert.equal(scoreLine({ audience: 90, authority: 80, alignment: 85, engagement: 60, distribution: 70 }, 82),
    "82 of 100 · Audience 90 · Authority 80 · Fit 85 · Engagement 60 · Reach 70");
  assert.match(weekLine({ started: false }, 0), /Not started/);
  assert.equal(weekLine({ started: true, number: 2, planned: 125, room_today: 17 }, 40),
    "Week 2: 125 planned by the end of it, 40 handed to the sender so far, room for 17 more today.");
  assert.deepEqual(Object.keys(SEGMENT_LABELS).sort(), Object.keys(SEGMENTS).sort());
  assert.equal(invitedLine({ activated_at: "A", pitches_sent: 0 }), "Started A · No pitch sent yet");
  assert.equal(invitedLine({ activated_at: "A", pitches_sent: 3, last_pitch_at: "B", link_expires_at: "C" }), "Started A · 3 pitches sent · last B · link works until C");
});
