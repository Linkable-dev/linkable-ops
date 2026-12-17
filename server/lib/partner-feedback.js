// What strategic partners tell us about Pitch, sorted for the people who
// build it ("Pillar 1: Creator Partners", 16 Dec 2026: partner feedback goes
// to the product team by what it is about).
//
// The main app asks each partner once, "How is pitching going?", and the
// answer comes to the address our inbound mail reads. Here it is kept, sorted
// by Claude into one subject and one mood with a one-line summary, and passed
// on to the creator team's mailbox so a person can still write back.

import { supabase } from "./supabase.js";
import { cloudSqlQuery } from "./cloudsql.js";
import { claudeMessage } from "./anthropic.js";
import { askJson, addAiSpend } from "./strategic-partners.js";

export const FEEDBACK = "strategic_partner_feedback";
// The subject of the main app's email (strategicFeedbackEmail in
// service-grpc/services/strategic_partners.go). An answer keeps it.
export const FEEDBACK_SUBJECT = /how is pitching going\??/i;

export const CATEGORIES = {
  finding_brands: "Finding brands to pitch",
  contacts: "Brand contacts and who the pitch reaches",
  writing: "Writing the pitch",
  auto_pitch: "Auto Pitch",
  results: "Replies and results from brands",
  limits_price: "Pitch limits and price",
  bugs: "Something broken or confusing",
  wants: "Something they wish it did",
  praise: "Nothing to fix: it works for them",
  other: "Something else",
};
export const SENTIMENTS = ["positive", "mixed", "negative"];

const RULES = `A content creator who was invited to try Pitch (Linkable's tool for finding brands and sending them pitches) has answered our email "How is pitching going?". Sort their answer for the product team.

category: the ONE subject most of the answer is about:
${Object.entries(CATEGORIES).map(([k, v]) => `- ${k}: ${v}`).join("\n")}

sentiment: positive, mixed or negative, about Pitch.

summary: one plain sentence, in the third person, saying what they told us, with the specific thing they named. Only what they wrote: no advice, no guess at a cause. At most 30 words.`;

const SCHEMA = {
  type: "object",
  properties: {
    category: { type: "string", enum: Object.keys(CATEGORIES) },
    sentiment: { type: "string", enum: SENTIMENTS },
    summary: { type: "string" },
  },
  required: ["category", "sentiment", "summary"],
  additionalProperties: false,
};

/** The model's sorting, held to what is allowed. Pure. */
export function sorted(answer) {
  const a = answer || {};
  return {
    category: a.category in CATEGORIES ? a.category : "other",
    sentiment: SENTIMENTS.includes(a.sentiment) ? a.sentiment : "mixed",
    summary: String(a.summary || "").replace(/\s+/g, " ").trim().slice(0, 300),
  };
}

async function partnerByEmail(email, query) {
  const { rows } = await query(
    `select p.user_id::text as user_id from pitch_partners p
       join users u on u.id = p.user_id and u.deleted = 'infinity'
      where lower(u.email) = $1 and p.programme = 'strategic' and p.activated_at is not null limit 1`, [email], "prod");
  return rows[0] || null;
}

/**
 * An inbound email that may be a partner's answer to the feedback email.
 * Returns null when it is not (another subject, or not a partner), so the
 * caller carries on as before.
 */
export async function onPartnerFeedback({ fromEmail, subject, text, messageId = null, ask = claudeMessage, query = cloudSqlQuery, forward = null } = {}) {
  const email = String(fromEmail || "").trim().toLowerCase();
  const words = String(text || "").trim();
  if (!email || !FEEDBACK_SUBJECT.test(String(subject || ""))) return null;
  const partner = await partnerByEmail(email, query);
  if (!partner) return null;
  if (messageId) {
    const { data: seen } = await supabase.from(FEEDBACK).select("id").eq("message_id", messageId).limit(1);
    if (seen?.[0]) return { id: seen[0].id, duplicate: true };
  }
  // Kept first, so an answer is never lost to a slow or failing sort. An
  // answer too short to sort ("ok") is filed as it is.
  const tooShort = words.length < 3;
  const { data, error } = await supabase.from(FEEDBACK)
    .insert({
      user_id: partner.user_id, email, message_id: messageId, text: words.slice(0, 8000) || "(no text)",
      ...(tooShort ? { category: "other", sentiment: "mixed", summary: "" } : {}),
    })
    .select("id").single();
  // The same message delivered twice at once: the other delivery has it.
  if (error && /duplicate|unique/i.test(error.message)) return { duplicate: true };
  if (error) throw new Error(error.message);
  let result = { category: null };
  if (!tooShort) result = await sortOne({ id: data.id, text: words }, ask).catch((e) => ({ error: e.message }));
  if (forward) await forward({ email, subject, text: words, category: result.category ? CATEGORIES[result.category] : "" }).catch(() => null);
  return { id: data.id, category: result.category || null };
}

async function sortOne(row, ask) {
  const got = await askJson(ask, RULES, `Their answer:\n${String(row.text).slice(0, 6000)}`, SCHEMA);
  await addAiSpend(got.cost);
  const s = sorted(got.answer);
  const { error } = await supabase.from(FEEDBACK).update({ ...s, ai_cost_usd: got.cost }).eq("id", row.id);
  if (error) throw new Error(error.message);
  return s;
}

/** Answers that were kept but not sorted (the sort failed at the time). */
export async function sortPending({ ask = claudeMessage, limit = 5, until = Infinity } = {}) {
  const { data, error } = await supabase.from(FEEDBACK).select("id,text").is("category", null)
    .order("received_at", { ascending: true }).limit(limit);
  if (error) throw new Error(error.message);
  let done = 0;
  for (const row of data || []) {
    if (Date.now() > until) break;
    try { await sortOne(row, ask); done += 1; } catch { break; }
  }
  return { sorted: done };
}

/** For the page: how many answers per subject, and one page of them. */
export async function listFeedback({ category = "", limit = 25, offset = 0 } = {}) {
  const { data: all, error: e1 } = await supabase.from(FEEDBACK).select("category,sentiment").limit(5000);
  if (e1) throw new Error(e1.message);
  const counts = {};
  for (const r of all || []) {
    const key = r.category || "unsorted";
    counts[key] = counts[key] || { total: 0, positive: 0, mixed: 0, negative: 0 };
    counts[key].total += 1;
    if (r.sentiment) counts[key][r.sentiment] += 1;
  }
  let q = supabase.from(FEEDBACK).select("id,email,received_at,text,category,sentiment,summary", { count: "exact" });
  if (category === "unsorted") q = q.is("category", null);
  else if (category in CATEGORIES) q = q.eq("category", category);
  const { data, error, count } = await q.order("received_at", { ascending: false }).order("id", { ascending: true }).range(offset, offset + limit - 1);
  if (error) throw new Error(error.message);
  return {
    categories: Object.entries(CATEGORIES).map(([key, label]) => ({ key, label, ...(counts[key] || { total: 0, positive: 0, mixed: 0, negative: 0 }) }))
      .concat(counts.unsorted ? [{ key: "unsorted", label: "Not sorted yet", ...counts.unsorted }] : []),
    items: data || [], total: count || 0, answers: (all || []).length,
  };
}
