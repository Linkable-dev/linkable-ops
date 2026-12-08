// The founder's name for brands the register cannot name (8 Dec 2026: ~110
// shop inboxes, mostly US, had no name, so founder-address.js could not guess
// an address for them).
//
// Claude looks the brand up on the web (web search + fetching its own site)
// and reports a name only when a page it read says that person founded, owns
// or runs this exact business. The name then goes through the same guess and
// address check as a director's: nothing is ever sent to an unchecked address.
//
// Sent as a Message Batch: half price, and no 60 s function limit to fit a
// web search into. One batch at a time: a run collects the last one's results
// (prospector_settings.founder_name_batch), then sends the next leads.

import { supabase } from "./supabase.js";
import { isGenericInbox, namesFor, plausible } from "./founder-address.js";

const API = "https://api.anthropic.com/v1/messages/batches";
const LEADS = "prospector_leads";
const SETTINGS = "prospector_settings";
const BATCH_KEY = "founder_name_batch";
export const NAME_MODEL = "claude-opus-5-5";
export const LEADS_PER_BATCH = 25;
const DEFAULT_COUNTRIES = ["GB", "US", "IT", "ES"];

const headers = () => ({
  "Content-Type": "application/json",
  "x-api-key": process.env.ANTHROPIC_API_KEY,
  "anthropic-version": "2023-06-01",
});

const SYSTEM = `You find the name of the person who founded or owns a small online brand, so a business email can be addressed to them.

Start with the brand's own website: fetch its About or Our Story page from the addresses given (a Shopify shop keeps them under /pages/), which often name the founder. Then use web search if you still need to. Report a name only when a page you read states that this person is the founder, co-founder, owner or CEO of this exact business: the same website or the same Instagram account. People in press articles, interviews, LinkedIn or Companies House-style registers count when they clearly refer to this business.

Do not report models, creators, ambassadors, employees, customers, or people from a different business with a similar name. If the evidence is weak or you are unsure, report no name: a wrong name is worse than none.

End your answer with one line of JSON and nothing after it:
{"first": "<first name>", "last": "<last name or empty>", "role": "<founder|co-founder|owner|ceo>", "source": "<URL of the page that says so>"}
or, when you found nobody: {"first": null}`;

export function nameRequest(lead) {
  const site = lead.domain ? `https://${String(lead.domain).replace(/^https?:\/\//, "")}` : "";
  const facts = [
    `Brand: ${lead.brand_name || lead.handle}`,
    site && `Website: ${site}`,
    site && `Pages that may name the founder: ${["/pages/about", "/pages/about-us", "/pages/our-story"].map((p) => site + p).join(" ")}`,
    lead.handle && `Instagram: @${lead.handle}`,
    lead.ig_full_name && `Instagram name: ${lead.ig_full_name}`,
    lead.ig_biography && `Instagram bio: ${String(lead.ig_biography).replace(/\s+/g, " ").slice(0, 300)}`,
    lead.country && `Country: ${lead.country}`,
  ].filter(Boolean).join("\n");
  return {
    model: NAME_MODEL,
    max_tokens: 4000,
    system: SYSTEM,
    output_config: { effort: "low" },
    tools: [
      { type: "web_search_20260318", name: "web_search", max_uses: 3 },
      { type: "web_fetch_20260318", name: "web_fetch", max_uses: 4 },
    ],
    messages: [{ role: "user", content: `Who founded or owns this brand?\n\n${facts}` }],
  };
}

/** The name in a finished message, or null. Only a believable first name with
 *  a web source, and never the brand's own name read as a person. */
export function parseName(message, lead) {
  const text = (message?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const matches = text.match(/\{[^{}]*"first"[^{}]*\}/g);
  if (!matches) return null;
  let answer;
  try { answer = JSON.parse(matches[matches.length - 1]); } catch { return null; }
  const first = String(answer?.first || "").trim();
  const last = String(answer?.last || "").trim();
  const source = String(answer?.source || "").trim();
  if (!first || !plausible(first) || !/^https?:\/\//.test(source)) return null;
  const brand = String(lead?.brand_name || lead?.handle || "").toLowerCase();
  if (brand && brand.split(/\s+/)[0] === first.toLowerCase() && !last) return null;
  return { first, last: plausible(last.split(/\s+/).pop()) ? last.split(/\s+/).pop() : "", source };
}

async function readSetting() {
  const { data } = await supabase.from(SETTINGS).select("value").eq("key", BATCH_KEY).maybeSingle();
  return data?.value && typeof data.value === "object" ? data.value : null;
}

async function writeSetting(value) {
  if (value == null) {
    await supabase.from(SETTINGS).delete().eq("key", BATCH_KEY);
    return;
  }
  const { error } = await supabase.from(SETTINGS).upsert({ key: BATCH_KEY, value }, { onConflict: "key" });
  if (error) throw new Error(`saving the batch failed: ${error.message}`);
}

async function countries() {
  const { data } = await supabase.from(SETTINGS).select("value").eq("key", "outreach_countries").maybeSingle();
  const v = data?.value;
  return Array.isArray(v) && v.length && v.every((c) => typeof c === "string" && c.length === 2) ? v.map((c) => c.toUpperCase()) : DEFAULT_COUNTRIES;
}

/** Leads at a shop inbox with nobody to name, never searched for. */
export async function nameless(limit = LEADS_PER_BATCH) {
  const { data, error } = await supabase.from(LEADS)
    .select("handle,brand_name,domain,contact_email,founder_name,directors,company_number,country,tier,ig_full_name,ig_biography,founder_status,founder_checked_at")
    .in("tier", ["A", "B"]).in("country", await countries())
    .not("contact_email", "is", null).is("founder_searched_at", null)
    .or("founder_checked_at.is.null,founder_status.eq.no_name")
    .order("first_seen_at", { ascending: false }).limit(400);
  if (error) throw new Error(error.message);
  return (data || []).filter((l) => isGenericInbox(l.contact_email)
    && !(l.company_number && l.directors == null) // the register will name them
    && !namesFor(l).length).slice(0, limit);
}

/** Send the next leads to be looked up. Returns what was sent. */
export async function submitNames({ limit = LEADS_PER_BATCH, post = fetch } = {}) {
  if (!process.env.ANTHROPIC_API_KEY) return { skipped: "ANTHROPIC_API_KEY not set" };
  if (await readSetting()) return { skipped: "a batch is still out" };
  const leads = await nameless(limit);
  if (!leads.length) return { sent: 0 };
  const requests = leads.map((lead, i) => ({ custom_id: `n${i}`, params: nameRequest(lead) }));
  const res = await post(API, { method: "POST", headers: headers(), body: JSON.stringify({ requests }) });
  if (!res.ok) throw new Error(`sending the name batch failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  const batch = await res.json();
  const at = new Date().toISOString();
  await writeSetting({ id: batch.id, at, handles: leads.map((l) => l.handle) });
  await supabase.from(LEADS).update({ founder_searched_at: at }).in("handle", leads.map((l) => l.handle));
  return { sent: leads.length, batch: batch.id };
}

/** Collect the batch out, if it has finished: store each name found, and put
 *  the lead back in front of the address check. */
export async function collectNames({ get = fetch } = {}) {
  const out = { collected: 0, named: 0, unnamed: 0, failed: 0, cost_usd: 0, log: [] };
  const pending = await readSetting();
  if (!pending?.id) return { ...out, none: true };
  const res = await get(`${API}/${pending.id}`, { headers: headers() });
  if (!res.ok) throw new Error(`reading the name batch failed: ${res.status}`);
  const batch = await res.json();
  if (batch.processing_status !== "ended") return { ...out, waiting: batch.processing_status, counts: batch.request_counts };
  const lines = await (await get(batch.results_url, { headers: headers() })).text();
  const byHandle = new Map((pending.handles || []).map((h, i) => [`n${i}`, h]));
  const { data: leads } = await supabase.from(LEADS).select("handle,brand_name").in("handle", pending.handles || []);
  const leadOf = new Map((leads || []).map((l) => [l.handle, l]));
  for (const line of lines.split("\n")) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const handle = byHandle.get(row.custom_id);
    if (!handle) continue;
    out.collected += 1;
    if (row.result?.type !== "succeeded") {
      out.failed += 1;
      // Not searched after all: the next batch tries again.
      await supabase.from(LEADS).update({ founder_searched_at: null }).eq("handle", handle);
      continue;
    }
    const message = row.result.message;
    const u = message.usage || {};
    // Batch prices: half of $4 / $20 per million; searches $10 per thousand.
    out.cost_usd += ((u.input_tokens || 0) * 2 + (u.output_tokens || 0) * 10) / 1e6
      + ((u.server_tool_use?.web_search_requests || 0) * 0.01);
    const name = parseName(message, leadOf.get(handle));
    if (name) {
      out.named += 1;
      out.log.push(`${handle}: ${name.first} ${name.last} (${name.source})`);
      await supabase.from(LEADS).update({
        founder_found_first: name.first, founder_found_last: name.last || null, founder_found_source: name.source,
        // Back in front of the address check, which now has a name to try.
        founder_checked_at: null, founder_status: null,
      }).eq("handle", handle);
    } else {
      out.unnamed += 1;
    }
  }
  out.cost_usd = Math.round(out.cost_usd * 1000) / 1000;
  await writeSetting(null);
  return out;
}
