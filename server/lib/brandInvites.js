// Private brand invitations (main app services/brand_invites.go): a sign-up
// link for one brand that gives 30 days of complimentary access with no card.
// The main app makes and owns the links; ops asks it, signed with ops' own
// service key (lib/mainAppGrpc.js), exactly as it does for a partner's
// invitation (createPartnerInvite in lib/pitchPartners.js).
//
//   CreateBrandInvite  a new link. The app keeps only a hash of it, so the
//                      link in the answer is the only copy: ops stores it.
//                      Asking again for the same brand ends the earlier,
//                      unused link.
//   GetBrandInvite     how far the brand's newest link got: none | live |
//                      opened | claimed | expired | revoked.
//   RevokeBrandInvite  ends the brand's unused links at once.
//
// The app may not have these yet (they arrive with a deploy), may have them
// switched off, or may be unreachable. Each of those is a plain sentence and
// an error marked `soft`, so the page says it and everything else carries on.
import { mainAppGrpcConfigured, unaryCall, encodeFields, decodeMessage, GrpcError, GRPC } from "./mainAppGrpc.js";

// CreateBrandInviteRequest (proto/brand_invites.proto) field numbers.
export const CREATE_REQUEST = { label: 1, instagram_handle: 2, email: 3, trial_days: 4, ref: 5, actor: 6 };
// BrandInviteLookup field numbers.
export const LOOKUP = { ref: 1, instagram_handle: 2, actor: 3 };
// BrandInvite field numbers.
export const BRAND_INVITE = {
  1: ["status", "string"], 2: ["url", "string"], 3: ["expires_at", "string"], 4: ["label", "string"],
  5: ["trial_days", "int"], 6: ["instagram_handle", "string"], 7: ["ref", "string"], 8: ["created_at", "string"],
  9: ["opened_at", "string"], 10: ["open_count", "int"], 11: ["claimed_at", "string"], 12: ["claimed_by", "string"],
  13: ["revoked_at", "string"], 14: ["cannot_claim", "string"], 15: ["access_until", "string"],
};

export const INVITE_STATUSES = ["none", "live", "opened", "claimed", "expired", "revoked"];
export const DEFAULT_TRIAL_DAYS = 30;

// gRPC status codes the shared client does not name.
const ABORTED = 10;
const INTERNAL = 13;

export const NOT_LIVE_YET = "Private links aren't available yet. The app update that makes them has not gone live.";
export const SWITCHED_OFF = "Private links are switched off in the app. Turn on “Private brand invitation links” on the Switches page first.";
export const UNREACHABLE = "The app could not be reached just now, so nothing was changed. Try again in a moment.";
export const NO_KEY = "Private links need the ops service key (MAIN_APP_SERVICE_KEY) on this server.";
export const REFUSED = "The app refused ops' request for private links. Its service key for ops needs checking.";

function fail(status, message, soft = false) {
  const e = new Error(message);
  e.status = status;
  e.soft = soft;
  return e;
}

/** The request bytes for CreateBrandInvite. Pure. */
export function encodeCreate({ label = "", instagramHandle = "", email = "", trialDays = 0, ref = "", actor = "" } = {}) {
  const days = Number(trialDays) || 0;
  return encodeFields({
    [CREATE_REQUEST.label]: String(label || "").trim().slice(0, 120),
    [CREATE_REQUEST.instagram_handle]: String(instagramHandle || "").trim().replace(/^@/, "").toLowerCase(),
    [CREATE_REQUEST.email]: String(email || "").trim().toLowerCase(),
    // 0 means the app's own 30 days, and proto3 leaves a zero off the wire.
    [CREATE_REQUEST.trial_days]: days === DEFAULT_TRIAL_DAYS ? 0 : days,
    [CREATE_REQUEST.ref]: String(ref || "").slice(0, 200),
    [CREATE_REQUEST.actor]: String(actor || ""),
  });
}

/** The request bytes for GetBrandInvite and RevokeBrandInvite. Pure. */
export function encodeLookup({ ref = "", instagramHandle = "", actor = "" } = {}) {
  return encodeFields({
    [LOOKUP.ref]: String(ref || "").slice(0, 200),
    [LOOKUP.instagram_handle]: String(instagramHandle || "").trim().replace(/^@/, "").toLowerCase(),
    [LOOKUP.actor]: String(actor || ""),
  });
}

/** A BrandInvite message as an object. Pure. */
export const decodeInvite = (bytes) => decodeMessage(bytes, BRAND_INVITE);

/** What a failed call is, as an error a person can read. Pure. */
export function inviteError(err) {
  if (!(err instanceof GrpcError)) return err;
  switch (err.grpcCode) {
    case GRPC.UNIMPLEMENTED: return fail(409, NOT_LIVE_YET, true);
    case GRPC.FAILED_PRECONDITION:
      // The only precondition these three calls have is the app's switch.
      return fail(409, /switched off/i.test(err.message || "") ? SWITCHED_OFF : (err.message || SWITCHED_OFF), true);
    case GRPC.UNAVAILABLE: return fail(503, UNREACHABLE, true);
    case GRPC.UNAUTHENTICATED:
    case GRPC.PERMISSION_DENIED: return fail(502, REFUSED, true);
    // The app's own sentences: a handle or an email that does not look right.
    case GRPC.INVALID_ARGUMENT: return fail(400, err.message || "The app did not accept those details.");
    case ABORTED: return fail(409, err.message || "Another link was being made for this brand at the same moment. Try again.");
    case GRPC.NOT_FOUND: return fail(404, err.message || "The app has no link for this brand.");
    case INTERNAL: return fail(502, err.message || "The app could not do that. Try again in a moment.", true);
    default: return fail(502, "The app could not do that. Try again in a moment.", true);
  }
}

async function call(method, body, target, { unary = unaryCall, configured = mainAppGrpcConfigured } = {}) {
  if (!configured()) throw fail(503, NO_KEY, true);
  try {
    return await unary(`/proto.UsersService/${method}`, body, { target });
  } catch (err) {
    throw inviteError(err);
  }
}

/**
 * A new private link for a brand. → the BrandInvite, with `url` (kept by the
 * caller: it cannot be read again). `deps` replaces the transport in tests.
 */
export async function createBrandInvite({ label, instagramHandle, email, trialDays = 0, ref, actor } = {}, target, deps = {}) {
  const days = Number(trialDays) || 0;
  if (!Number.isInteger(days) || days < 0 || days > 90) throw fail(400, "Complimentary access can last from 1 to 90 days.");
  const res = decodeInvite(await call("CreateBrandInvite", encodeCreate({ label, instagramHandle, email, trialDays: days, ref, actor }), target, deps));
  if (!res.url) throw fail(502, "The app made no link. Try again in a moment.", true);
  console.log(`[brand-invites] made target=${target} actor=${actor} ref=${ref} expires=${res.expires_at}`);
  return res;
}

/** How far the brand's newest link got. */
export async function getBrandInvite({ ref, instagramHandle, actor = "" } = {}, target, deps = {}) {
  if (!String(ref || "").trim() && !String(instagramHandle || "").trim()) throw fail(400, "Say which brand's link.");
  return decodeInvite(await call("GetBrandInvite", encodeLookup({ ref, instagramHandle, actor }), target, deps));
}

/** Ends the brand's unused links. */
export async function revokeBrandInvite({ ref, instagramHandle, actor = "" } = {}, target, deps = {}) {
  if (!String(ref || "").trim() && !String(instagramHandle || "").trim()) throw fail(400, "Say which brand's link.");
  const res = decodeInvite(await call("RevokeBrandInvite", encodeLookup({ ref, instagramHandle, actor }), target, deps));
  console.log(`[brand-invites] cancelled target=${target} actor=${actor} ref=${ref} status=${res.status}`);
  return res;
}

export const brandInvitesClient = { create: createBrandInvite, get: getBrandInvite, revoke: revokeBrandInvite };
