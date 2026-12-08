import { test } from "node:test";
import assert from "node:assert/strict";
import { nameRequest, parseName } from "../lib/founder-names.js";
import { namesFor } from "../lib/founder-address.js";

const msg = (text) => ({ content: [{ type: "text", text }] });
const lead = { handle: "veronicacandleco", brand_name: "VERONICA", domain: "veronicacandleco.com", country: "US" };

test("a name with a source is taken; the last JSON line wins", () => {
  const m = msg('Searched.\n{"first": "Draft"}\nThe About page says so.\n{"first": "Veronica", "last": "Ann Smith", "role": "founder", "source": "https://veronicacandleco.com/pages/about"}');
  // The brand is named after her and the source says founder: kept, with a surname.
  assert.deepEqual(parseName(m, { ...lead, brand_name: "Veronica Candle Co" }), { first: "Veronica", last: "Smith", source: "https://veronicacandleco.com/pages/about" });
});

test("nobody, no source, a word that is not a name, or just the brand: no name", () => {
  assert.equal(parseName(msg('{"first": null}'), lead), null);
  assert.equal(parseName(msg('{"first": "Jane", "last": "Doe", "source": ""}'), lead), null);
  assert.equal(parseName(msg('{"first": "Customer", "source": "https://x.com"}'), lead), null);
  assert.equal(parseName(msg('{"first": "Veronica", "last": "", "source": "https://x.com"}'), lead), null);
  assert.equal(parseName(msg("I could not find anyone."), lead), null);
});

test("the request: low effort, a few searches and fetches, the shop's facts", () => {
  const r = nameRequest({ ...lead, ig_biography: "handmade in Montana since 2019" });
  assert.equal(r.model, "claude-opus-5-5");
  assert.deepEqual(r.tools.map((t) => [t.type, t.max_uses]), [["web_search_20260318", 3], ["web_fetch_20260318", 4]]);
  assert.match(r.messages[0].content, /Website: https:\/\/veronicacandleco\.com/);
  assert.match(r.messages[0].content, /Montana/);
  assert.match(r.messages[0].content, /https:\/\/veronicacandleco\.com\/pages\/about /);
  assert.equal(r.thinking, undefined);
});

test("a name found on the web goes before the register and the About page", () => {
  const people = namesFor({ founder_found_first: "Emily", founder_found_last: "Rhodes", directors: [{ first: "Mark", last: "Rhodes" }, { first: "Emily", last: "Rhodes" }] });
  assert.deepEqual(people, [{ first: "Emily", last: "Rhodes" }, { first: "Mark", last: "Rhodes" }]);
});
