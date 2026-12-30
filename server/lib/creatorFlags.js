// Flagged creators (QA tracker 2 row 239): collaborations whose content or
// post is 7 days overdue, for the team to review by hand.
//
// The main app flags them (creator_collab_flags, one row per deadline) and
// clears a pending one by itself when the content or link comes in, the brand
// extends the deadline or the collaboration ends. Ops reads the table and asks
// the main app to act (ActOnCreatorFlag, signed with ops' own service key):
// restricting and restoring also email the creator (CE49, CE50), so there is
// no SQL fallback here.
import { cloudSqlQuery, currentDbTarget } from "./cloudsql.js";
import { mainAppSchema } from "./mainAppSchema.js";
import { mainAppGrpcConfigured, unaryCall, encodeStrings, decodeMessage, GrpcError, GRPC } from "./mainAppGrpc.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const FLAG_ACTIONS = new Set(["dismiss", "restrict", "restore"]);
const REASONS = new Set(["", "content", "post", "other"]);
const DAYS = new Set([7, 30, 90]);

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const PENDING = "(f.cleared_at IS NULL AND f.restricted_at IS NULL)";
const RESTRICTED = "(f.restricted_at IS NOT NULL AND f.lifted_at IS NULL)";

const FROM = `
    FROM creator_collab_flags f
    LEFT JOIN links l ON l.id = f.link_id
    LEFT JOIN products p ON p.id = l.product_id
    LEFT JOIN users u ON u.id = f.user_id
    LEFT JOIN LATERAL (SELECT * FROM influencers x WHERE x.user_id = f.user_id
                        ORDER BY x.deleted LIMIT 1) i ON true
    LEFT JOIN LATERAL (SELECT y.store_name FROM brands y WHERE y.user_id = l.brand_user_id
                        ORDER BY y.deleted LIMIT 1) b ON true`;

// The page's filters as bind params: status "", pending or restricted; days
// 7, 30 or 90 by flag (or restriction) date, anything else is all time.
export function flagFilters({ status = "", days = "", q = "" } = {}) {
  const params = [];
  const where = [];
  if (DAYS.has(Number(days))) {
    params.push(Number(days));
    where.push(`COALESCE(f.restricted_at, f.flagged_at) >= NOW() - make_interval(days => $${params.length}::int)`);
  }
  const text = String(q).trim();
  if (text) {
    params.push(`%${text.replace(/[\\%_]/g, "\\$&")}%`);
    const n = `$${params.length}`;
    where.push(`(TRIM(COALESCE(i.first_name, '') || ' ' || COALESCE(i.last_name, '')) ILIKE ${n}
      OR i.instagram_username ILIKE ${n} OR u.email ILIKE ${n} OR b.store_name ILIKE ${n} OR p.title ILIKE ${n})`);
  }
  const open = status === "pending" ? PENDING : status === "restricted" ? RESTRICTED : `(${PENDING} OR ${RESTRICTED})`;
  return { params, common: where, open };
}

// One page of flags, a creator's restrictions next to each other, plus how
// many there are under each status with the same search and dates.
export async function listCreatorFlags(query = {}, target = currentDbTarget(), run = cloudSqlQuery, probe = mainAppSchema) {
  const schema = await probe(target);
  if (!schema.collabFlags) return { available: false, rows: [], total: 0, counts: { all: 0, pending: 0, restricted: 0, restricted_creators: 0 } };
  const { params, common, open } = flagFilters(query);
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
  const offset = Math.max(Number(query.offset) || 0, 0);
  const extra = common.map((c) => ` AND ${c}`).join("");
  const [page, counts] = await Promise.all([
    run(
      `SELECT f.id::text, f.link_id::text, f.user_id::text, f.kind, f.due_at, f.flagged_at, f.submitted_at,
              f.restricted_at, f.restricted_by, f.restrict_reason,
              CASE WHEN f.restricted_at IS NULL THEN 'pending' ELSE 'restricted' END AS status,
              GREATEST(FLOOR(EXTRACT(EPOCH FROM NOW() - f.due_at) / 86400), 0)::int AS days_overdue,
              p.id::text AS product_id, COALESCE(p.title, '') AS product_title,
              l.brand_user_id::text AS brand_user_id, COALESCE(b.store_name, '') AS brand_name,
              u.email, i.first_name, i.last_name, i.instagram_name, i.instagram_username,
              i.profile_pic_name, i.instagram_profile_image,
              MAX(COALESCE(f.restricted_at, f.flagged_at)) OVER (PARTITION BY f.user_id, f.restricted_at IS NULL) AS creator_at,
              COUNT(*) OVER()::int AS total_count
       ${FROM}
       WHERE ${open}${extra}
       ORDER BY (f.restricted_at IS NOT NULL), creator_at DESC, f.user_id, COALESCE(f.restricted_at, f.flagged_at) DESC, f.id
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset], target,
    ),
    run(
      `SELECT COUNT(*) FILTER (WHERE ${PENDING})::int AS pending,
              COUNT(*) FILTER (WHERE ${RESTRICTED})::int AS restricted,
              COUNT(DISTINCT f.user_id) FILTER (WHERE ${RESTRICTED})::int AS restricted_creators
       ${FROM}
       WHERE (${PENDING} OR ${RESTRICTED})${extra}`,
      params, target,
    ),
  ]);
  const c = counts.rows[0] || { pending: 0, restricted: 0, restricted_creators: 0 };
  const total = query.status === "pending" ? c.pending : query.status === "restricted" ? c.restricted : c.pending + c.restricted;
  return {
    available: true,
    rows: page.rows,
    total,
    counts: { all: c.pending + c.restricted, pending: c.pending, restricted: c.restricted, restricted_creators: c.restricted_creators },
  };
}

const HTTP_FOR_GRPC = {
  [GRPC.INVALID_ARGUMENT]: 400, [GRPC.NOT_FOUND]: 404, [GRPC.FAILED_PRECONDITION]: 409, [GRPC.PERMISSION_DENIED]: 403,
};

// Dismiss flag, Restrict creator or Restore access on one flag.
export async function actOnCreatorFlag(flagId, action, reason, admin, target = currentDbTarget(), call = unaryCall) {
  if (!UUID.test(String(flagId))) throw fail(400, "Choose a flag from the list.");
  if (!FLAG_ACTIONS.has(action)) throw fail(400, "Choose what to do with this flag.");
  const why = action === "restrict" ? String(reason || "") : "";
  if (!REASONS.has(why)) throw fail(400, "Choose why this creator is restricted.");
  if (call === unaryCall && !mainAppGrpcConfigured()) {
    throw fail(503, "Ops can't reach the main app from here: its service key isn't set.");
  }
  const actor = admin?.email || "linkable-ops";
  // CreatorFlagActionRequest: flag_id 1, action 2, reason 3, actor 4.
  const body = encodeStrings({ 1: flagId, 2: action, 3: why, 4: actor });
  try {
    const bytes = await call("/proto.UsersService/ActOnCreatorFlag", body, { target });
    const out = decodeMessage(bytes, {
      1: ["flag_id", "string"], 2: ["status", "string"], 3: ["active_restrictions", "int"],
    });
    console.info(`[creator-flag] ${action} target=${target} admin=${actor} flag=${flagId} still_active=${out.active_restrictions}`);
    return out;
  } catch (err) {
    if (!(err instanceof GrpcError)) throw err;
    if (HTTP_FOR_GRPC[err.grpcCode]) throw fail(HTTP_FOR_GRPC[err.grpcCode], err.message);
    if (err.grpcCode === GRPC.UNIMPLEMENTED) {
      throw fail(409, "This version of the main app can't do that yet. It arrives with its next promotion.");
    }
    console.error("[creator-flag]", action, err.message);
    throw fail(502, "The main app couldn't do that just now. Try again in a minute.");
  }
}
