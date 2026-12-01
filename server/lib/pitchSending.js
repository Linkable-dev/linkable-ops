// Pitch sending's pause (main app QA 114). Sending stops by itself when more
// than 2% of a day's pitch emails bounce (at least 2), and stays stopped
// until a person resumes it. On 17 Nov 2026 it stopped on two bounced info@
// addresses and nobody noticed for two weeks: 172 pitches waited while
// creators saw them as Sent. So ops shows the pause on every page.
//
// Reading the pause is plain SQL (pitch_settings 'sending_paused'). Resuming
// is the main app's: it also re-counts the running sequences' remaining
// emails from today and restarts paused Lemlist campaigns, so ops asks it
// (ResumePitchSending, signed with ops' service key), exactly as
// `pitch_admin resume-sending` does.
import { cloudSqlQuery } from "./cloudsql.js";
import { mainAppGrpcConfigured, unaryCall, encodeFields, decodeMessage, GrpcError, GRPC } from "./mainAppGrpc.js";

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// A table the database doesn't have yet (Pitch not promoted there).
const missingTable = (e) => e?.code === "42P01" || /does not exist/.test(e?.message || "");

// The pause, how many pitches wait behind it, and the bounces that caused it
// (from the day before it began, newest first, 10 at most).
export async function pitchSendingStatus(query = cloudSqlQuery) {
  let paused;
  try {
    paused = await query(`SELECT value, updated FROM pitch_settings WHERE key = 'sending_paused'`);
  } catch (e) {
    if (missingTable(e)) return { available: false, paused: false };
    throw e;
  }
  const row = paused.rows[0];
  const reason = String(row?.value || "").trim();
  if (!reason) return { available: true, paused: false };
  const since = row.updated;
  const [waiting, bounces] = await Promise.all([
    query(`SELECT count(*)::int AS n FROM pitches WHERE status = 'scheduled' AND deleted = '-infinity'`),
    query(
      `SELECT e.occurred_at, e.event_type,
              coalesce(nullif(e.address, ''), p.sent_to, '') AS address,
              coalesce(b.name, '') AS brand
         FROM pitch_relay_events e
         LEFT JOIN pitches p ON p.id = e.pitch_id
         LEFT JOIN pitch_brands b ON b.id = p.pitch_brand_id
        WHERE e.event_type IN ('bounced', 'complained')
          AND e.occurred_at > $1::timestamptz - interval '1 day'
          AND e.occurred_at <= $1::timestamptz + interval '1 minute'
        ORDER BY e.occurred_at DESC
        LIMIT 10`,
      [since],
    ).catch((e) => { if (missingTable(e)) return { rows: [] }; throw e; }),
  ]);
  return {
    available: true,
    paused: true,
    reason,
    since,
    waiting: waiting.rows[0]?.n || 0,
    bounces: bounces.rows.map((r) => ({
      at: r.occurred_at, kind: r.event_type === "complained" ? "spam complaint" : "bounced", address: r.address, brand: r.brand,
    })),
  };
}

const RESUME_RESPONSE = { 1: ["resumed", "bool"], 2: ["notes", ["string"]] };

// Resume: the main app turns sending back on. Errors are sentences.
export async function resumePitchSending({ admin } = {}, target) {
  if (!mainAppGrpcConfigured()) {
    throw fail(503, "Resuming needs the ops service key (MAIN_APP_SERVICE_KEY) on this server. Until then: go run ./scripts/pitch_admin resume-sending");
  }
  let bytes;
  try {
    // ResumePitchSendingRequest: actor 1.
    bytes = await unaryCall("/proto.UsersService/ResumePitchSending", encodeFields({ 1: admin?.email || "" }), { target });
  } catch (err) {
    if (!(err instanceof GrpcError)) throw err;
    if (err.grpcCode === GRPC.UNIMPLEMENTED) {
      throw fail(409, `The main app on ${target} can't resume sending from here yet. It arrives with its next deploy. Until then: go run ./scripts/pitch_admin resume-sending`);
    }
    if (err.grpcCode === GRPC.UNAUTHENTICATED || err.grpcCode === GRPC.PERMISSION_DENIED) {
      throw fail(502, "The main app refused ops' service token. MAIN_APP_SERVICE_KEY must be the ops key the gRPC service knows (SERVICE_PUBLIC_KEYS ops=…).");
    }
    throw fail(502, err.message || "The main app couldn't resume sending. Try again.");
  }
  const res = decodeMessage(bytes, RESUME_RESPONSE);
  console.log(`[pitch-sending] resume target=${target} admin=${admin?.email} resumed=${res.resumed} notes=${res.notes.join(" | ")}`);
  return res;
}

export const pitchSendingClient = { status: pitchSendingStatus, resume: resumePitchSending };
