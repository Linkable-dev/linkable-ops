import { test } from "node:test";
import assert from "node:assert/strict";
import { actOnCreatorFlag, flagFilters } from "../lib/creatorFlags.js";
import { decodeStrings, encodeFields, GrpcError, GRPC } from "../lib/mainAppGrpc.js";

const FLAG = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const admin = { email: "team@example.com" };

test("filters: status and dates are whitelisted, the search only travels as a param", () => {
  const all = flagFilters({});
  assert.deepEqual(all.params, []);
  assert.match(all.open, /OR/);
  const one = flagFilters({ status: "restricted", days: "30", q: "50%_o'x" });
  assert.deepEqual(one.params, [30, "%50\\%\\_o'x%"]);
  assert.match(one.open, /lifted_at IS NULL/);
  assert.ok(!one.common.join().includes("o'x"));
  assert.deepEqual(flagFilters({ days: "12; drop" }).params, []);
});

test("an action goes to the main app with who did it", async () => {
  let sent;
  const out = await actOnCreatorFlag(FLAG, "restore", "content", admin, "dev", async (path, body, opts) => {
    sent = { path, fields: decodeStrings(body), target: opts.target };
    return encodeFields({ 1: FLAG, 2: "restored", 3: 2 });
  });
  assert.deepEqual(sent, {
    path: "/proto.UsersService/ActOnCreatorFlag",
    // A reason belongs to restrict only.
    fields: { 1: FLAG, 2: "restore", 4: admin.email },
    target: "dev",
  });
  assert.deepEqual(out, { flag_id: FLAG, status: "restored", active_restrictions: 2 });
});

test("a bad id, action or reason never reaches the main app", async () => {
  const never = async () => assert.fail("called");
  await assert.rejects(actOnCreatorFlag("nope", "dismiss", "", admin, "dev", never), { status: 400 });
  await assert.rejects(actOnCreatorFlag(FLAG, "delete", "", admin, "dev", never), { status: 400 });
  await assert.rejects(actOnCreatorFlag(FLAG, "restrict", "bored", admin, "dev", never), { status: 400 });
});

test("the main app's refusal is shown as it is; an outage is a plain sentence", async () => {
  const refuse = (code, msg) => async () => { throw new GrpcError(code, msg); };
  await assert.rejects(actOnCreatorFlag(FLAG, "dismiss", "", admin, "dev", refuse(GRPC.FAILED_PRECONDITION, "This flag has changed.")),
    { status: 409, message: "This flag has changed." });
  await assert.rejects(actOnCreatorFlag(FLAG, "dismiss", "", admin, "dev", refuse(GRPC.UNAVAILABLE, "ECONNRESET")),
    (e) => e.status === 502 && !e.message.includes("ECONNRESET"));
});
