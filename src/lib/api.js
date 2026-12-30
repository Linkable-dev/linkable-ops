const BASE = "/api";

import { supabase } from "./supabase";
import { getDbTarget } from "../contexts/DbTargetContext";

// options.dbTarget sends one call to a database other than the one picked in
// the header (GTM's "Add to Pitch" lets the admin choose dev or prod).
async function request(path, { dbTarget, ...options } = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const headers = {
    "Content-Type": "application/json",
    "x-db-target": dbTarget || getDbTarget(),
    ...options.headers,
  };
  if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;
  const res = await fetch(`${BASE}${path}`, { ...options, headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

// Builds query string supporting filter[col]=val syntax
function buildQs(params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    if (k === "filters" && typeof v === "object") {
      for (const [col, val] of Object.entries(v)) {
        if (val) qs.set(`filter[${col}]`, val);
      }
    } else {
      qs.set(k, v);
    }
  }
  return qs.toString();
}

export const api = {
  // Prospecting (outbound leads from the linkable-prospector pipeline)
  getProspectingLeads: (params = {}) => request(`/prospecting/leads?${buildQs(params)}`),
  getProspectingStats: () => request("/prospecting/stats"),
  getProspectingLead: (handle) => request(`/prospecting/leads/${encodeURIComponent(handle)}`),
  setProspectingDecision: (handle, decision, note) =>
    request(`/prospecting/leads/${encodeURIComponent(handle)}/decision`, {
      method: "POST", body: JSON.stringify({ decision, note }),
    }),
  setProspectingDecisions: (handles, decision, note) =>
    request("/prospecting/leads/decision", {
      method: "POST", body: JSON.stringify({ handles, decision, note }),
    }),

  getProspectingCreators: (params = {}) => request(`/prospecting/creators?${buildQs(params)}`),
  getProspectingCreatorStats: () => request("/prospecting/creators/stats"),
  getProspectingCreatorOutreach: () => request("/prospecting/creators/outreach"),
  getProspectingReplies: (kind) => request(`/prospecting/replies?kind=${kind}`),
  getSentEmails: (handle, kind = "brand") =>
    request(`/prospecting/leads/${encodeURIComponent(handle)}/emails?kind=${kind}`),
  // A brand not yet sent: the email it would get if marked Send now.
  getEmailPreview: (handle) =>
    request(`/prospecting/leads/${encodeURIComponent(handle)}/emails?kind=brand&preview=1`),
  planCreatorSearch: (prompt) =>
    request("/prospecting/creators/search/plan", { method: "POST", body: JSON.stringify({ prompt }) }),
  runCreatorSearch: (query, limit) =>
    request("/prospecting/creators/search/run", { method: "POST", body: JSON.stringify({ query, limit }) }),
  addFoundCreators: (creators, prompt) =>
    request("/prospecting/creators/search/add", { method: "POST", body: JSON.stringify({ creators, prompt }) }),
  draftProspectingReply: (activityId) =>
    request(`/prospecting/replies/${encodeURIComponent(activityId)}/draft`, { method: "POST" }),
  // Instagram DMs to brands: drafted here, sent by a person.
  getInstagramDms: (params = {}) => request(`/prospecting/instagram?${buildQs(params)}`),
  draftInstagramDms: ({ handles, language, limit, followUp } = {}) =>
    request("/prospecting/instagram/draft", {
      method: "POST", body: JSON.stringify({ handles, language, limit, followUp }),
    }),
  classifyInstagramLeads: () => request("/prospecting/instagram/classify", { method: "POST" }),
  findInstagramBrands: () => request("/prospecting/instagram/find", { method: "POST" }),
  // The same run, from the Email tab: its state, and starting it.
  getBrandSearch: () => request("/prospecting/search"),
  findBrands: () => request("/prospecting/search", { method: "POST" }),
  getInstagramResults: () => request("/prospecting/instagram/results"),
  sendInstagramReply: (handle, text) =>
    request(`/prospecting/instagram/${encodeURIComponent(handle)}/reply`, {
      method: "POST", body: JSON.stringify({ text }),
    }),
  // The Outreach page: our own sender and the reply agent, read only.
  getOutreach: () => request("/outreach-monitor"),
  getOutreachPeople: (params = {}) => request(`/outreach-monitor/people?${buildQs(params)}`),
  getOutreachPerson: (id) => request(`/outreach-monitor/people/${id}`),
  getProspectingSettings: () => request("/prospecting/settings"),
  // Automatic first emails to brands: the switch, the daily number, what the
  // worker last did, and the creators-against-campaigns balance behind it.
  getEmailAutomation: () => request("/prospecting/automation"),
  setProspectingSetting: (key, value) =>
    request("/prospecting/settings", { method: "POST", body: JSON.stringify({ key, value }) }),
  // After a brand answers (Pillar 4): its private link, the steps after it
  // signs up, the one call, and "they said no".
  instagramInvite: (handle, action) =>
    request(`/prospecting/instagram/${encodeURIComponent(handle)}/invite`, {
      method: "POST", body: JSON.stringify({ action }),
    }),
  instagramStep: (handle, step, action, { text, language } = {}) =>
    request(`/prospecting/instagram/${encodeURIComponent(handle)}/steps/${encodeURIComponent(step)}`, {
      method: "POST", body: JSON.stringify({ action, text, language }),
    }),
  instagramCall: (handle, mark) =>
    request(`/prospecting/instagram/${encodeURIComponent(handle)}/call`, {
      method: "POST", body: JSON.stringify({ mark }),
    }),
  instagramDeclined: (handle, on) =>
    request(`/prospecting/instagram/${encodeURIComponent(handle)}/declined`, {
      method: "POST", body: JSON.stringify({ on }),
    }),
  updateInstagramDm: (handle, action, text) =>
    request(`/prospecting/instagram/${encodeURIComponent(handle)}`, {
      method: "POST", body: JSON.stringify({ action, text }),
    }),
  setProspectingCreatorDecision: (handle, decision, note) =>
    request(`/prospecting/creators/${encodeURIComponent(handle)}/decision`, {
      method: "POST", body: JSON.stringify({ decision, note }),
    }),

  getProspectingCampaigns: () => request("/prospecting/campaigns"),
  deleteProspectingCampaign: (name) =>
    request(`/prospecting/campaigns/${encodeURIComponent(name)}`, { method: "DELETE" }),
  createProspectingCampaign: (data) =>
    request("/prospecting/campaigns", { method: "POST", body: JSON.stringify(data) }),
  getProspectingCampaignRuns: (name) =>
    request(`/prospecting/campaigns/${encodeURIComponent(name)}/runs`),
  setProspectingCampaignState: (name, desired_state) =>
    request(`/prospecting/campaigns/${encodeURIComponent(name)}/state`, {
      method: "POST", body: JSON.stringify({ desired_state }),
    }),

  // Blog (articles on www.linkable.link)
  getBlogPosts: ({ status, limit = 25, offset = 0, q, sortBy, sortDir, filters } = {}) =>
    request(`/blog/posts?${buildQs({ status, limit, offset, q, sortBy, sortDir, filters })}`),
  searchBlogImages: (q) => request(`/blog/images/search?q=${encodeURIComponent(q)}`),
  getBlogPost: (id) => request(`/blog/posts/${id}`),
  createBlogPost: (data) => request("/blog/posts", { method: "POST", body: JSON.stringify(data) }),
  updateBlogPost: (id, data) => request(`/blog/posts/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteBlogPost: (id) => request(`/blog/posts/${id}`, { method: "DELETE" }),
  validateBlogPost: (data) => request("/blog/posts/validate", { method: "POST", body: JSON.stringify(data) }),
  generateBlogPost: (data) => request("/blog/generate", { method: "POST", body: JSON.stringify(data) }),
  deployBlog: () => request("/blog/deploy", { method: "POST", body: "{}" }),
  getBlogTopics: () => request("/blog/topics"),
  createBlogTopic: (data) => request("/blog/topics", { method: "POST", body: JSON.stringify(data) }),
  proposeBlogTopics: (audience = "brands") => request("/blog/topics/propose", { method: "POST", body: JSON.stringify({ audience }) }),
  updateBlogTopic: (id, data) => request(`/blog/topics/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteBlogTopic: (id) => request(`/blog/topics/${id}`, { method: "DELETE" }),
  getBlogImages: () => request("/blog/images"),

  getTables: () => request("/tables"),
  getSchema: (table) => request(`/tables/${table}/schema`),
  getRows: (table, params = {}) => request(`/tables/${table}/rows?${buildQs(params)}`),
  getRow: (table, id) => request(`/tables/${table}/rows/${id}`),
  createRow: (table, data) =>
    request(`/tables/${table}/rows`, { method: "POST", body: JSON.stringify(data) }),
  updateRow: (table, id, data) =>
    request(`/tables/${table}/rows/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteRow: (table, id) =>
    request(`/tables/${table}/rows/${id}`, { method: "DELETE" }),
  deleteRows: (table, ids) =>
    request(`/tables/${table}/rows`, { method: "DELETE", body: JSON.stringify({ ids }) }),

  // FK helpers
  getFkOptions: (table) => request(`/tables/${table}/fk-options`),
  resolveFks: (table, ids) =>
    request(`/tables/${table}/resolve-fks`, { method: "POST", body: JSON.stringify({ ids }) }),
  getDistinct: (table, column) => request(`/tables/${table}/distinct/${column}`),
  getDateRange: (table, column) => request(`/tables/${table}/date-range/${column}`),

  getOverview: () => request("/analytics/overview"),
  getHome: () => request("/analytics/home"),
  // Creator sign up funnel (Dashboard): counts per step, and who stopped where.
  getSignupFunnel: (days) => request(`/analytics/signup-funnel?${buildQs({ days })}`),
  getSignupFunnelStopped: ({ days, step, limit, offset }) =>
    request(`/analytics/signup-funnel/stopped?${buildQs({ days, step, limit, offset })}`),
  // Insights: alerts, Brand 360, Home time series, Ask the data, global search
  getAlerts: ({ all } = {}) => request(`/insights/alerts${all ? "?all=1" : ""}`),
  dismissAlerts: (keys, mode = "done", days) => request("/insights/alerts/dismiss", { method: "POST", body: JSON.stringify({ keys, mode, days }) }),
  restoreAlerts: (keys) => request("/insights/alerts/restore", { method: "POST", body: JSON.stringify({ keys }) }),
  // Writes the nudge email for one alert. Sends nothing — sendNudge does that
  // once the operator has read it.
  // One or many keys; several must belong to the same brand and become one email.
  draftNudge: (keys) => request("/insights/alerts/draft", { method: "POST", body: JSON.stringify({ keys: [].concat(keys) }) }),
  // Which alert kinds chase brands automatically (all off until switched on).
  getNudgeRules: () => request("/insights/nudge-rules"),
  setNudgeRule: (kind, auto, minAgeHours) =>
    request("/insights/nudge-rules", { method: "POST", body: JSON.stringify({ kind, auto, minAgeHours }) }),
  sendNudge: ({ keys, subject, body, alsoDone }) =>
    request("/insights/alerts/send", { method: "POST", body: JSON.stringify({ keys: [].concat(keys), subject, body, alsoDone }) }),
  getSavedMetrics: () => request("/insights/metrics"),
  saveMetric: (body) => request("/insights/metrics", { method: "POST", body: JSON.stringify(body) }),
  deleteMetric: (id) => request(`/insights/metrics/${id}`, { method: "DELETE" }),
  getBrand360: (userId) => request(`/insights/brand/${userId}`),
  // Brand health: score per brand, plus the churn radar and trial ranking.
  // Strategic partners: creator educators invited to three months of Pitch Pro.
  getStrategicPartners: () => request("/strategic-partners"),
  getStrategicPartnerCandidates: ({ view = "qualified", limit = 10, offset = 0 } = {}) =>
    request(`/strategic-partners/candidates?${new URLSearchParams({ view, limit, offset })}`),
  saveStrategicPartnerSetting: (key, value) =>
    request("/strategic-partners/settings", { method: "POST", body: JSON.stringify({ key, value }) }),
  sendStrategicPartnerCandidates: (ids) =>
    request("/strategic-partners/candidates/send", { method: "POST", body: JSON.stringify({ ids }) }),
  rejectStrategicPartnerCandidate: (id) =>
    request(`/strategic-partners/candidates/${id}/reject`, { method: "POST", body: "{}" }),
  runStrategicPartners: () => request("/strategic-partners/run", { method: "POST", body: "{}" }),
  // Creator outreach (pillar 2): creators found, scored and written to about Pitch.
  getCreatorAcquisition: () => request("/creator-acquisition"),
  getCreatorAcquisitionCandidates: ({ view = "qualified", limit = 10, offset = 0 } = {}) =>
    request(`/creator-acquisition/candidates?${new URLSearchParams({ view, limit, offset })}`),
  saveCreatorAcquisitionSetting: (key, value) =>
    request("/creator-acquisition/settings", { method: "POST", body: JSON.stringify({ key, value }) }),
  sendCreatorAcquisitionCandidates: (ids) =>
    request("/creator-acquisition/candidates/send", { method: "POST", body: JSON.stringify({ ids }) }),
  rejectCreatorAcquisitionCandidate: (id) =>
    request(`/creator-acquisition/candidates/${id}/reject`, { method: "POST", body: "{}" }),
  runCreatorAcquisition: () => request("/creator-acquisition/run", { method: "POST", body: "{}" }),
  // The weekly Brand Newsletter: the edition, its readers, the updates, the numbers.
  getBrandNewsletter: (as = "unregistered") => request(`/brand-newsletter?${new URLSearchParams({ as })}`),
  saveBrandNewsletterSetting: (key, value) =>
    request("/brand-newsletter/settings", { method: "POST", body: JSON.stringify({ key, value }) }),
  draftBrandNewsletter: () => request("/brand-newsletter/editions/prepare", { method: "POST", body: "{}" }),
  saveBrandNewsletterEdition: (id, body) =>
    request(`/brand-newsletter/editions/${id}`, { method: "POST", body: JSON.stringify(body) }),
  approveBrandNewsletterEdition: (id) => request(`/brand-newsletter/editions/${id}/approve`, { method: "POST", body: "{}" }),
  unapproveBrandNewsletterEdition: (id) => request(`/brand-newsletter/editions/${id}/unapprove`, { method: "POST", body: "{}" }),
  skipBrandNewsletterEdition: (id) => request(`/brand-newsletter/editions/${id}/skip`, { method: "POST", body: "{}" }),
  testBrandNewsletterEdition: (id, as) =>
    request(`/brand-newsletter/editions/${id}/test`, { method: "POST", body: JSON.stringify({ as }) }),
  getBrandNewsletterSubscribers: ({ page = 1, status = "", source = "", q = "" } = {}) =>
    request(`/brand-newsletter/subscribers?${new URLSearchParams({ page, status, source, q })}`),
  removeBrandNewsletterSubscriber: (id) => request(`/brand-newsletter/subscribers/${id}/remove`, { method: "POST", body: "{}" }),
  getProductUpdates: () => request("/brand-newsletter/updates"),
  saveProductUpdate: (id, body) =>
    request(id ? `/brand-newsletter/updates/${id}` : "/brand-newsletter/updates", { method: "POST", body: JSON.stringify(body) }),
  deleteProductUpdate: (id) => request(`/brand-newsletter/updates/${id}/delete`, { method: "POST", body: "{}" }),
  // The Brand Acquisition Sequence: six emails to brands creators pitched.
  getBrandAcquisition: () => request("/brand-acquisition"),
  saveBrandAcquisitionSetting: (key, value) =>
    request("/brand-acquisition/settings", { method: "POST", body: JSON.stringify({ key, value }) }),
  getBrandAcquisitionBrands: ({ page = 1, status = "", q = "" } = {}) =>
    request(`/brand-acquisition/brands?${new URLSearchParams({ page, status, q })}`),
  getBrandAcquisitionPreview: (id) => request(`/brand-acquisition/brands/${id}/preview`),
  skipBrandAcquisitionBrand: (id) => request(`/brand-acquisition/brands/${id}/skip`, { method: "POST", body: "{}" }),
  markBrandAcquisitionCall: (id) => request(`/brand-acquisition/brands/${id}/booked`, { method: "POST", body: "{}" }),
  runBrandAcquisition: ({ dry = false } = {}) =>
    request(`/brand-acquisition/run${dry ? "?dry=1" : ""}`, { method: "POST", body: "{}" }),
  // Brand matching numbers: the brief's KPIs over the last 7, 30 or 90 days.
  getBrandMatchingNumbers: (days = 30) => request(`/brand-matching-numbers?${new URLSearchParams({ days })}`),
  getPartnerPlacements: ({ limit = 10, offset = 0 } = {}) =>
    request(`/strategic-partners/placements?${new URLSearchParams({ limit, offset })}`),
  addPartnerPlacementPage: (email, url) =>
    request("/strategic-partners/placements", { method: "POST", body: JSON.stringify({ email, url }) }),
  getPartnerFeedback: ({ category = "", limit = 10, offset = 0 } = {}) =>
    request(`/strategic-partners/feedback?${new URLSearchParams({ category, limit, offset })}`),
  makePartnerInvite: (email, first_name) =>
    request("/strategic-partners/invite", { method: "POST", body: JSON.stringify({ email, first_name }) }),
  // Switches: main-app features off or on, on the database in the header.
  getSwitches: () => request("/switches"),
  getHelpBotSummary: (days = 30) => request(`/help-bot/summary?days=${days}`),
  getHelpBotQuestions: ({ filter = "all", role = "all", days = 30, page = 1, pageSize = 25 } = {}) =>
    request(`/help-bot/questions?${new URLSearchParams({ filter, role, days, page, pageSize })}`),
  setSwitch: (key, enabled) =>
    request(`/switches/${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify({ enabled }) }),
  getBrandHealth: ({ limit = 50 } = {}) => request(`/insights/health?limit=${limit}`),
  getHomeSeries: (range = "90d") => request(`/insights/series?range=${encodeURIComponent(range)}`),
  askData: (question) => request("/insights/ask", { method: "POST", body: JSON.stringify({ question }) }),
  globalSearch: (q) => request(`/insights/search?q=${encodeURIComponent(q)}`),
  getTableAnalytics: (table) => request(`/analytics/${table}`),

  // Operations
  getOpsCampaigns: ({ limit = 25, offset = 0, search = "", sortBy = "", sortDir = "", filters, quick } = {}) =>
    request(`/ops/campaigns?${buildQs({ limit, offset, search, sortBy, sortDir, filters, quick })}`),
  getOpsCampaignCreators: (id, { limit = 25, offset = 0 } = {}) =>
    request(`/ops/campaigns/${id}/creators?${buildQs({ limit, offset })}`),
  // "Hide from Discover" (hidden true) / "Show in Discover" (false): the main
  // app takes the campaign out of every list creators see, or puts it back.
  setCampaignDiscoverHidden: (id, hidden) =>
    request(`/ops/campaigns/${id}/discover`, { method: "POST", body: JSON.stringify({ hidden }) }),
  // "Hide from brand" (hidden true) / "Show to brand" (false) on one
  // application: held, it leaves the brand's Applicants; the creator still
  // sees it as sent.
  setApplicationBrandHidden: (campaignId, linkId, hidden) =>
    request(`/ops/campaigns/${campaignId}/applications/${linkId}/brand-visibility`, { method: "POST", body: JSON.stringify({ hidden }) }),

  // Autopilot: the recruiting machine. Read-only about the AGENT — starting and
  // stopping one goes through the main app's console, which enforces the budget
  // and the send guards this route deliberately cannot reach.
  // Pitch brands: external brands creators can pitch. Adding one writes a
  // request that service-grpc reads within seconds.
  getPitchBrands: ({ limit = 25, offset = 0, filters, sortBy, sortDir } = {}) =>
    request(`/pitch-brands?${buildQs({ limit, offset, filters, sortBy, sortDir })}`),
  getPitchBrandRequests: () => request("/pitch-brands/requests"),
  getPitchBrandCategories: () => request("/pitch-brands/categories"),
  updatePitchBrand: (id, data) => request(`/pitch-brands/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  removePitchBrand: (id) => request(`/pitch-brands/${id}`, { method: "DELETE" }),
  refreshPitchBrand: (id) => request(`/pitch-brands/${id}/refresh`, { method: "POST" }),
  // Discover's brand check (main app QA 147): the review list and its actions.
  getPitchBrandReview: ({ status = "failed", limit = 10, offset = 0 } = {}) =>
    request(`/pitch-brands/review?${new URLSearchParams({ status, limit, offset })}`),
  reviewPitchBrand: (id, action) => request(`/pitch-brands/${id}/review`, { method: "POST", body: JSON.stringify({ action }) }),
  addPitchBrand: (data, dbTarget) =>
    request("/pitch-brands/requests", { method: "POST", body: JSON.stringify(data), dbTarget }),
  // Pitch: every pitch creators sent and what came of it, and the creators
  // who pitch. Read-only on pitches; weekly picks is the one switch.
  getPitchSummary: ({ days } = {}) => request(`/pitch/summary?${buildQs({ days })}`),
  getPitchDailySummary: ({ days, tz } = {}) => request(`/pitch/daily/summary?${buildQs({ days, tz })}`),
  getPitchDaily: ({ days, tz, limit = 25, offset = 0, filters, sortBy, sortDir } = {}) =>
    request(`/pitch/daily?${buildQs({ days, tz, limit, offset, filters, sortBy, sortDir })}`),
  getPitchSending: () => request("/pitch/sending"),
  resumePitchSending: () => request("/pitch/sending/resume", { method: "POST" }),
  getPitches: ({ view, limit = 25, offset = 0, filters, sortBy, sortDir } = {}) =>
    request(`/pitch/pitches?${buildQs({ view, limit, offset, filters, sortBy, sortDir })}`),
  getPitch: (id) => request(`/pitch/pitches/${id}`),
  getPitchCreators: ({ view, limit = 25, offset = 0, filters, sortBy, sortDir } = {}) =>
    request(`/pitch/creators?${buildQs({ view, limit, offset, filters, sortBy, sortDir })}`),
  // Pitch Pro: one line per creator with a plan, and the counts above it.
  getPitchPlans: ({ limit = 25, offset = 0, filters, sortBy, sortDir } = {}) =>
    request(`/pitch/plans?${buildQs({ limit, offset, filters, sortBy, sortDir })}`),
  getPitchPlanSummary: () => request("/pitch/plans/summary"),
  setPitchCreatorWeekly: (userId, weekly) =>
    request(`/pitch/creators/${userId}`, { method: "PATCH", body: JSON.stringify({ weekly }) }),
  addPitchCreator: (email) => request("/pitch/creators", { method: "POST", body: JSON.stringify({ email }) }),
  // The In review queue: a creator's first pitches wait for the team. Approve
  // sends it at once; Reject's reason is what the creator reads.
  getPitchReviews: ({ limit = 25, offset = 0 } = {}) => request(`/pitch/reviews?${buildQs({ limit, offset })}`),
  approvePitchReview: (id, contactEmail) =>
    request(`/pitch/reviews/${id}/approve`, { method: "POST", body: JSON.stringify({ contact_email: contactEmail || "" }) }),
  rejectPitchReview: (id, reason) =>
    request(`/pitch/reviews/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
  // Archive puts it aside quietly: nothing to the creator.
  archivePitchReview: (id) => request(`/pitch/reviews/${id}/archive`, { method: "POST" }),
  // Pitch Partners: applications (approve gives 30 days of Pitch Pro, reject's
  // reason is what she reads) and videos to check are live.
  getPitchPartners: ({ queue, limit = 25, offset = 0 } = {}) => request(`/pitch/partners?${buildQs({ queue, limit, offset })}`),
  // approve_payout: { currency, amount_minor } as the card showed them.
  decidePitchPartner: (userId, decision, reason, payout = {}) =>
    request(`/pitch/partners/${userId}/decide`, { method: "POST", body: JSON.stringify({ decision, reason: reason || "", ...payout }) }),
  verifyPitchPartnerVideo: (userId, decision, reason) =>
    request(`/pitch/partners/${userId}/video`, { method: "POST", body: JSON.stringify({ decision, reason: reason || "" }) }),
  // Stuck payouts: listed oldest first; Reconcile asks Stripe now.
  getStuckPitchPartnerPayouts: ({ limit = 10, offset = 0 } = {}) =>
    request(`/pitch/partners/stuck-payouts?${buildQs({ limit, offset })}`),
  reconcilePitchPartnerPayout: (batch) =>
    request(`/pitch/partners/stuck-payouts/${batch}/reconcile`, { method: "POST", body: "{}" }),
  // Campaigns from calls (main app QA 171): brands' Google Form calls as
  // campaigns. Drafts to check, Manual add, edit, Read again, the photo,
  // Approve / Reject / Close, held applications and each brand's applicants.
  getExternalCalls: ({ status = "", source = "", limit = 10, offset = 0 } = {}) =>
    request(`/external-calls?${buildQs({ status, source, limit, offset })}`),
  getExternalCall: (id) => request(`/external-calls/${id}`),
  addExternalCall: (body) => request("/external-calls", { method: "POST", body: JSON.stringify(body) }),
  // Add calls from the phone: a post link and screenshots (server/lib/callInbox.js).
  addCallFromPhone: (body) => request("/call-inbox", { method: "POST", body: JSON.stringify(body) }),
  readCallScreenshot: (image) => request("/call-inbox/read", { method: "POST", body: JSON.stringify({ images: [image] }) }),
  findCallPost: (handle, caption) => request("/call-inbox/find", { method: "POST", body: JSON.stringify({ handle, caption }) }),
  updateExternalCall: (id, draft) => request(`/external-calls/${id}`, { method: "PUT", body: JSON.stringify({ draft }) }),
  rereadExternalCall: (id, caption) => request(`/external-calls/${id}/read`, { method: "POST", body: JSON.stringify({ caption: caption || "" }) }),
  setExternalCallImage: (id, imageUrl) => request(`/external-calls/${id}/image`, { method: "POST", body: JSON.stringify({ image_url: imageUrl || "" }) }),
  decideExternalCall: (id, decision, reason) =>
    request(`/external-calls/${id}/decide`, { method: "POST", body: JSON.stringify({ decision, reason: reason || "" }) }),
  getExternalSubmissions: ({ status = "", brand = "", callId = "", limit = 10, offset = 0 } = {}) =>
    request(`/external-calls/submissions?${buildQs({ status, brand, call_id: callId, limit, offset })}`),
  actOnExternalSubmission: (id, action) =>
    request(`/external-calls/submissions/${id}`, { method: "POST", body: JSON.stringify({ action }) }),
  getExternalCallBrands: ({ limit = 10, offset = 0 } = {}) => request(`/external-calls/brands?${buildQs({ limit, offset })}`),
  // Pitch signals: brands asking for creators on Instagram (main app QA 172).
  getPitchSignals: ({ status, limit = 25, offset = 0 } = {}) => request(`/pitch/signals?${buildQs({ status, limit, offset })}`),
  getPitchSignalStats: ({ since } = {}) => request(`/pitch/signals/stats?${buildQs({ since })}`),
  draftPitchSignal: (input) => request(`/pitch/signals`, { method: "POST", body: JSON.stringify(input) }),
  updatePitchSignal: (id, signal) => request(`/pitch/signals/${id}`, { method: "PATCH", body: JSON.stringify(signal) }),
  approvePitchSignal: (id) => request(`/pitch/signals/${id}/approve`, { method: "POST", body: "{}" }),
  hidePitchSignal: (id, reason) => request(`/pitch/signals/${id}/hide`, { method: "POST", body: JSON.stringify({ reason }) }),
  rereadPitchSignal: (id, { caption = "", image_url = "" } = {}) =>
    request(`/pitch/signals/${id}/reread`, { method: "POST", body: JSON.stringify({ caption, image_url }) }),
  setPitchSignalPhotos: (id, photo_urls) =>
    request(`/pitch/signals/${id}/photos`, { method: "POST", body: JSON.stringify({ photo_urls }) }),
  getAutopilotCampaigns: ({ limit = 50, offset = 0, filters, sortBy, sortDir } = {}) =>
    request(`/autopilot/campaigns?${buildQs({ limit, offset, filters, sortBy, sortDir })}`),
  getAutopilotEvents: (id, { limit = 50 } = {}) =>
    request(`/autopilot/campaigns/${id}/events?${buildQs({ limit })}`),
  // The results: who the searches found, and what came back from them.
  getAutopilotCreators: (id, { limit = 25, offset = 0, state } = {}) =>
    request(`/autopilot/campaigns/${id}/creators?${buildQs({ limit, offset, state })}`),
  getAutopilotReplies: (id, { limit = 25 } = {}) =>
    request(`/autopilot/campaigns/${id}/replies?${buildQs({ limit })}`),
  // Answering a creator. Send only MARKS the reply: grpc's reply tick sends it
  // within five minutes, through the path that owns the send guards.
  editAutopilotReply: (id, draft) =>
    request(`/autopilot/replies/${id}/draft`, { method: "PUT", body: JSON.stringify({ draft }) }),
  sendAutopilotReply: (id) => request(`/autopilot/replies/${id}/send`, { method: "POST" }),
  dismissAutopilotReply: (id) => request(`/autopilot/replies/${id}/dismiss`, { method: "POST" }),
  // "Don't contact": the address goes on the opt-out list every sender checks
  // (and Lemlist's, on prod), and the reply is dismissed unanswered.
  noContactAutopilotReply: (id) => request(`/autopilot/replies/${id}/no-contact`, { method: "POST" }),
  // The send-side of outreach (sent/opened/clicked), separate from a person
  // writing back.
  getAutopilotEmails: (id, { limit = 25, offset = 0, type } = {}) =>
    request(`/autopilot/campaigns/${id}/emails?${buildQs({ limit, offset, type })}`),
  // The Autopilot conversation that set this campaign up, kept for training —
  // see autopilot_chats. Not the same conversation as outreach: this is the
  // brand talking to Autopilot, before any creator was ever found.
  getAutopilotChats: (id) => request(`/autopilot/campaigns/${id}/chats`),
  // How far the agent may go, and bringing its next check forward. Neither
  // makes it act — the tick still checks the campaign, the allowance and the
  // budget before it spends anything.
  // auto_reply left undefined keeps the agent's current value.
  setAutopilotAgent: (id, { mode, goal_applications, max_runs, auto_reply }) =>
    request(`/autopilot/campaigns/${id}/agent`, {
      method: "PUT",
      body: JSON.stringify({ mode, goal_applications, max_runs, auto_reply }),
    }),
  wakeAutopilotAgent: (id) => request(`/autopilot/campaigns/${id}/wake`, { method: "POST" }),

  // The synthetic creator roster. Both writes spend: casting is a model call,
  // rendering is three GPU jobs that change the face on everything generated
  // afterwards.
  getAiCreators: () => request("/ai-creators"),
  castAiCreator: ({ archetype_id, gender }) =>
    request("/ai-creators/cast", {
      method: "POST",
      body: JSON.stringify({ archetype_id, gender }),
    }),
  renderAiCreatorPlates: (id) => request(`/ai-creators/${id}/plates`, { method: "POST" }),

  // What creators delivered, across every brand. Each file comes back with an
  // hour-long signed URL, so the grid can render it directly.
  getContent: ({ q, type, days, brand, product, limit = 24, offset = 0 } = {}) =>
    request(`/content?${buildQs({ q, type, days, brand, product, limit, offset })}`),
  getContentFilters: () => request("/content/filters"),
  // The other half: what the machine made for a campaign, with how the
  // generating went — failures and cost included.
  getGeneratedContent: ({ q, days, brand, product, limit = 24, offset = 0 } = {}) =>
    request(`/content/generated?${buildQs({ q, days, brand, product, limit, offset })}`),

  // Putting content in, on a brand's behalf. The upload is two steps because
  // the bytes go straight to storage — this server never sees them.
  getContentLinks: ({ product, q } = {}) => request(`/content/links?${buildQs({ product, q })}`),
  getContentUploadUrl: ({ link_id, file_name, content_type }) =>
    request("/content/upload-url", {
      method: "POST",
      body: JSON.stringify({ link_id, file_name, content_type }),
    }),
  recordContentUpload: ({ link_id, file_name, size_bytes }) =>
    request("/content/record", {
      method: "POST",
      body: JSON.stringify({ link_id, file_name, size_bytes }),
    }),
  generateContent: (body) =>
    request("/content/generate", { method: "POST", body: JSON.stringify(body) }),

  // The monthly search limit, which IS ours to change: it is the number the
  // agent reads before it acts, not an action taken on a brand's behalf.
  // `scope` is "default" or a brand's user id.
  getAutopilotAllowances: () => request("/autopilot/allowances"),
  getSearchEconomics: () => request("/autopilot/search-economics"),
  // The outreach knobs that used to be env vars and Go constants.
  getProviderCosts: () => request("/autopilot/provider-costs"),
  setProviderCost: (provider, data) => request(`/autopilot/provider-costs/${encodeURIComponent(provider)}`, {
    method: "PUT", body: JSON.stringify(data),
  }),
  clearProviderCost: (provider) => request(`/autopilot/provider-costs/${encodeURIComponent(provider)}`, { method: "DELETE" }),
  // Anthropic's own billed cost for this month, across every product that
  // calls Claude — not just Autopilot. Reads "available: false" rather than
  // erroring when no Admin API key is configured.
  getAnthropicCost: () => request("/costs/anthropic"),
  // The same total, one line per Anthropic Workspace (the finest split their
  // own API offers — see anthropicCostByScope).
  getAnthropicCostByScope: () => request("/costs/anthropic/by-scope"),
  getOutreachSettings: () => request("/autopilot/settings"),
  setOutreachSetting: (key, data) =>
    request(`/autopilot/settings/${encodeURIComponent(key)}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  clearOutreachSetting: (key) =>
    request(`/autopilot/settings/${encodeURIComponent(key)}`, { method: "DELETE" }),
  setAutopilotAllowance: (scope, { monthly_searches, note = "" }) =>
    request(`/autopilot/allowances/${scope}`, {
      method: "PUT",
      body: JSON.stringify({ monthly_searches, note }),
    }),
  clearAutopilotAllowance: (userId) =>
    request(`/autopilot/allowances/${userId}`, { method: "DELETE" }),

  // GTM outreach agents: a goal, a budget, a clock — and the two buttons that
  // let an admin drive one by hand.
  getOutboundAgents: ({ limit = 100, offset = 0 } = {}) => request(`/outbound-agents?${buildQs({ limit, offset })}`),
  getOutboundAgent: (id) => request(`/outbound-agents/${id}`),
  createOutboundAgent: (data) =>
    request("/outbound-agents", { method: "POST", body: JSON.stringify(data) }),
  updateOutboundAgent: (id, data) =>
    request(`/outbound-agents/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  runOutboundAgent: (id, { dry = false } = {}) =>
    request(`/outbound-agents/${id}/run${dry ? "?dry=1" : ""}`, { method: "POST", body: "{}" }),
  adoptOutboundCampaigns: () =>
    request("/outbound-agents/adopt", { method: "POST", body: "{}" }),
  // The creator base ranked against one campaign (read-only shortlist).
  getCreatorMatches: (id, { limit = 25 } = {}) => request(`/ops/campaigns/${id}/creator-matches?limit=${limit}`),

  // AI conversation manager
  getAiCampaign: (id) => request(`/conversations/campaigns/${id}`),
  updateAiCampaign: (id, data) =>
    request(`/conversations/campaigns/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  startAiConversation: (data) =>
    request("/conversations/start", { method: "POST", body: JSON.stringify(data) }),
  listAiThreads: ({ campaign, status, limit } = {}) =>
    request(`/conversations/threads?${buildQs({ campaign, status, limit })}`),
  getAiThread: (id) => request(`/conversations/threads/${id}`),
  startAiBulk: (data) =>
    request("/conversations/bulk-start", { method: "POST", body: JSON.stringify(data) }),
  stopAiBulkRun: (id) =>
    request(`/conversations/bulk-runs/${id}/stop`, { method: "POST" }),
  listAiBulkRuns: ({ limit } = {}) =>
    request(`/conversations/bulk-runs?${buildQs({ limit })}`),
  listAiSuppressions: ({ limit } = {}) =>
    request(`/conversations/suppressions?${buildQs({ limit })}`),
  listAiEvents: ({ limit } = {}) =>
    request(`/conversations/events?${buildQs({ limit })}`),
  getAiMetrics: () => request("/conversations/metrics"),
  unpauseAiCampaign: (id) =>
    request(`/conversations/campaigns/${id}/unpause`, { method: "POST" }),
  discoverLeads: (data) =>
    request("/conversations/discover", { method: "POST", body: JSON.stringify(data) }),
  listAiLeads: ({ country, unused, limit } = {}) =>
    request(`/conversations/leads?${buildQs({ country, unused, limit })}`),

  // Outbound — daily-200 email sequencer dashboard
  listOutboundSends: ({ group, touch, status, scope, limit, offset, q, campaignId, runDate, sortBy, sortDir } = {}) =>
    request(`/outbound/sends?${buildQs({ group, touch, status, scope, limit, offset, q, campaign_id: campaignId, run_date: runDate, sortBy, sortDir })}`),
  getOutboundSend: (id) => request(`/outbound/sends/${id}`),
  getOutboundStats: ({ scope, campaignId, runDate } = {}) =>
    request(`/outbound/stats?${buildQs({ scope, campaign_id: campaignId, run_date: runDate })}`),
  // Outbound revenue attribution: sends joined to the brands they produced.
  getOutboundAttribution: () => request("/outbound/attribution"),
  refreshOutboundAttribution: () => request("/outbound/attribution/refresh", { method: "POST", body: "{}" }),
  listOutboundRuns: ({ campaignId } = {}) =>
    request(`/outbound/runs?${buildQs({ campaign_id: campaignId })}`),
  stopOutbound: ({ emails, reason }) =>
    request("/outbound/stop", { method: "POST", body: JSON.stringify({ emails, reason }) }),

  // Outbound inbox — unified manual-triage replies + AI threads. Used by /ai/inbox.
  listOutboundInbox: ({ mode, status, audience, campaignId, q, limit } = {}) =>
    request(`/outbound/inbox?${buildQs({ mode, status, audience, campaign_id: campaignId, q, limit })}`),
  getOutboundInboxManual: (sendId) => request(`/outbound/inbox/manual/${sendId}`),
  handleOutboundInboxManual: (sendId) =>
    request(`/outbound/inbox/manual/${sendId}/handle`, { method: "POST" }),
  unhandleOutboundInboxManual: (sendId) =>
    request(`/outbound/inbox/manual/${sendId}/unhandle`, { method: "POST" }),
  optOutOutboundInboxManual: (sendId, body = {}) =>
    request(`/outbound/inbox/manual/${sendId}/opt-out`, { method: "POST", body: JSON.stringify(body) }),

  // Outbound campaigns
  listOutboundCampaigns: ({ status, limit, offset, audience, sortBy, sortDir, filters } = {}) =>
    request(`/outbound/campaigns?${buildQs({ status, limit, offset, audience, sortBy, sortDir, filters })}`),
  getOutboundCampaignStatusCounts: () => request("/outbound/campaigns/status-counts"),
  createOutboundCampaign: (data) =>
    request("/outbound/campaigns", { method: "POST", body: JSON.stringify(data) }),
  getOutboundCampaign: (id) => request(`/outbound/campaigns/${id}`),
  updateOutboundCampaign: (id, data) =>
    request(`/outbound/campaigns/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  pauseOutboundCampaign: (id) =>
    request(`/outbound/campaigns/${id}/pause`, { method: "POST" }),
  resumeOutboundCampaign: (id) =>
    request(`/outbound/campaigns/${id}/resume`, { method: "POST" }),
  archiveOutboundCampaign: (id) =>
    request(`/outbound/campaigns/${id}/archive`, { method: "POST" }),
  getOutboundCampaignMetrics: (id) => request(`/outbound/campaigns/${id}/metrics`),
  discoverForOutboundCampaign: (id, body = {}) =>
    request(`/outbound/campaigns/${id}/discover`, { method: "POST", body: JSON.stringify(body) }),
  listOutboundDiscoveryRuns: (id, { limit } = {}) =>
    request(`/outbound/campaigns/${id}/discovery-runs?${buildQs({ limit })}`),
  stopOutboundDiscoveryRun: (runId) =>
    request(`/outbound/discovery-runs/${runId}/stop`, { method: "POST" }),
  getStoreLeadsCategoryPresets: () =>
    request("/outbound/storeleads/category-presets"),
  getStoreLeadsCategories: ({ q } = {}) =>
    request(`/outbound/storeleads/categories?${buildQs({ q })}`),
  listOutboundLeads: ({ q, qualified, limit, offset, country, minRevenue, maxRevenue, sortBy, sortDir } = {}) =>
    request(`/outbound/leads?${buildQs({ q, qualified, limit, offset, country, minRevenue, maxRevenue, sortBy, sortDir })}`),
  getOutboundLeadCounts: ({ country, minRevenue, maxRevenue } = {}) =>
    request(`/outbound/leads/counts?${buildQs({ country, minRevenue, maxRevenue })}`),

  // Influencer (creator) prospect pool — separate table, but lives under
  // /outbound since it's part of the same campaign system as brand outbound.
  listOutboundCreators: ({ q, qualified, limit, offset, country, minFollowers, maxFollowers, minEngagement, listTag } = {}) =>
    request(`/outbound/creators?${buildQs({ q, qualified, limit, offset, country, minFollowers, maxFollowers, minEngagement, listTag })}`),
  getOutboundCreatorCounts: () => request("/outbound/creators/counts"),
  syncOutboundCreators: (body = {}) =>
    request("/outbound/creators/sync", { method: "POST", body: JSON.stringify(body) }),
  importOutboundCreators: (body) =>
    request("/outbound/creators/import", { method: "POST", body: JSON.stringify(body) }),

  // Outbound templates
  listOutboundTemplates: (campaignId) =>
    request(`/outbound/campaigns/${campaignId}/templates`),
  createOutboundTemplate: (campaignId, data) =>
    request(`/outbound/campaigns/${campaignId}/templates`, { method: "POST", body: JSON.stringify(data) }),
  seedDefaultOutboundTemplates: (campaignId) =>
    request(`/outbound/campaigns/${campaignId}/templates/seed-defaults`, { method: "POST" }),
  generateOutboundDrafts: (campaignId, body = {}) =>
    request(`/outbound/campaigns/${campaignId}/templates/generate-drafts`, { method: "POST", body: JSON.stringify(body) }),
  updateOutboundTemplate: (id, data) =>
    request(`/outbound/templates/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteOutboundTemplate: (id) =>
    request(`/outbound/templates/${id}`, { method: "DELETE" }),

  // Admin Users — list real users from prod DB and mint impersonation sessions
  listAdminBrands: ({ q, limit, offset, sortBy, sortDir, filters } = {}) =>
    request(`/admin-users/brands?${buildQs({ q, limit, offset, sortBy, sortDir, filters })}`),
  listAdminCreators: ({ q, limit, offset, sortBy, sortDir, filters } = {}) =>
    request(`/admin-users/creators?${buildQs({ q, limit, offset, sortBy, sortDir, filters })}`),
  // Country and niche values on file, with counts, for the creator filters.
  creatorFacets: () => request(`/admin-users/creators/facets`),
  // Soft-deleted brands still within the 30-day recovery window.
  listDeletedBrands: ({ q, limit, offset } = {}) =>
    request(`/admin-users/deleted-brands?${buildQs({ q, limit, offset })}`),
  // Undo a soft-delete (reactivates the brand + cancels the scheduled purge).
  restoreBrand: (userId) =>
    request(`/admin-users/${userId}/restore`, { method: "POST" }),
  // Rule a creator out of applying anywhere, or lift it. A reason is required
  // to set it and is shown wherever the standing is.
  setCreatorDisqualified: (userId, disqualified, reason) =>
    request(`/admin-users/${userId}/disqualify-creator`, {
      method: "POST",
      body: JSON.stringify({ disqualified, reason }),
    }),
  // Take a creator off the Impersonation page, or put them back (ops-only).
  setCreatorHidden: (userId, hidden) =>
    request(`/admin-users/${userId}/hide-creator`, {
      method: "POST",
      body: JSON.stringify({ hidden }),
    }),
  // Let in a creator the main app's sign up checks held back.
  approveCreatorGate: (userId) =>
    request(`/admin-users/${userId}/approve-creator-gate`, { method: "POST" }),
  // Collaborations 7 days overdue (Flagged creators tab), a page at a time.
  listCreatorFlags: (query = {}) =>
    request(`/admin-users/flagged-creators?${new URLSearchParams(query)}`),
  // action: dismiss | restrict | restore; reason (restrict): content | post | other.
  actOnCreatorFlag: (flagId, action, reason) =>
    request(`/admin-users/flagged-creators/${flagId}/${action}`, { method: "POST", body: JSON.stringify({ reason }) }),
  // Hold a creator's payouts while something is looked into, and release them
  // (main app payments part 2). A reason is required to hold.
  getPayoutHold: (userId) =>
    request(`/admin-users/${userId}/payout-hold`),
  holdCreatorPayouts: (userId, reason) =>
    request(`/admin-users/${userId}/payout-hold`, { method: "POST", body: JSON.stringify({ reason }) }),
  releaseCreatorPayouts: (userId) =>
    request(`/admin-users/${userId}/payout-release`, { method: "POST" }),
  impersonateUser: (userId) =>
    request(`/admin-users/${userId}/impersonate`, { method: "POST" }),
  grantTrial: (userId, body) =>
    request(`/admin-users/${userId}/grant-trial`, { method: "POST", body: JSON.stringify(body) }),
  setStartupProgramme: (userId, enabled) =>
    request(`/admin-users/${userId}/startup-programme`, { method: "POST", body: JSON.stringify({ enabled }) }),
  // Keeps a brand out of the marketplace without deleting it — demo and test
  // accounts. The main app reads brands.hidden.
  setBrandHidden: (userId, hidden) =>
    request(`/admin-users/${userId}/hidden`, { method: "POST", body: JSON.stringify({ hidden }) }),
  // DEV-ONLY hard wipe of a brand + all its data. Server refuses unless the
  // request targets the dev DB.
  wipeBrand: (userId) =>
    request(`/admin-users/${userId}/wipe`, { method: "POST" }),
};

// Helpers for formatting
export function friendlyName(str) {
  if (!str) return "";
  return str
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function friendlyDate(val) {
  if (!val) return "";
  const d = new Date(val);
  if (isNaN(d)) return String(val);
  const diff = new Date() - d;
  // Future timestamp (scheduled_at for not-yet-due rows). Without this branch
  // any future date renders as "Just now" because diff < 60000 also matches
  // small negative diffs.
  if (diff < 0) {
    const ahead = -diff;
    if (ahead < 60000)    return "in <1m";
    if (ahead < 3600000)  return `in ${Math.floor(ahead / 60000)}m`;
    if (ahead < 86400000) return `in ${Math.floor(ahead / 3600000)}h`;
    if (ahead < 604800000) return `in ${Math.floor(ahead / 86400000)}d`;
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }
  if (diff < 60000)     return "Just now";
  if (diff < 3600000)   return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000)  return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function friendlyNumber(val) {
  if (val === null || val === undefined) return "";
  const n = Number(val);
  if (isNaN(n)) return String(val);
  if (Math.abs(n) >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (Math.abs(n) >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, "") + "K";
  if (Number.isInteger(n)) return n.toLocaleString();
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}
