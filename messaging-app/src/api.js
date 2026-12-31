// api.js — broker calls for the offer generator. Every request is
// location-scoped; the iframe never talks to GHL directly. The page runs
// inside a GHL Custom Menu Link iframe that supplies ?location_id=.

import { parseStatusKey } from "@shared/offer-status.js";
import { announceOffer } from "./offer-sync.js";

const API_BASE = import.meta.env.VITE_API_BASE || "https://offers.shepflips.com";

// The public link a saved contact card is served from (ghl-broker/contact-card.js).
export const contactCardUrl = (token) => (token ? `${API_BASE}/card/${token}` : "");

export function getLocationId() {
  try {
    return new URLSearchParams(window.location.search).get("location_id") || "";
  } catch {
    return "";
  }
}

// Optional per-location access key: the GHL menu-link URL may carry ?key=,
// which the broker verifies when one is configured for the location.
export function getLocationKey() {
  try {
    return new URLSearchParams(window.location.search).get("key") || "";
  } catch {
    return "";
  }
}

// Location-scope query fragment: "location_id=...&location_key=...".
const locq = () => {
  const p = new URLSearchParams({ location_id: getLocationId() });
  const key = getLocationKey();
  if (key) p.set("location_key", key);
  return p.toString();
};

async function j(res) {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let ask = null;
    try {
      const b = await res.json();
      // A save that would raise a sent offer (409): what it asks, so the
      // editor can say it and wait for a confirm (offer-autosave.js).
      if (b?.needsConfirm) ask = { needsConfirm: b.needsConfirm, from: b.from, to: b.to };
      const detail = Array.isArray(b.detail)
        ? b.detail.join("; ")
        : b.detail && typeof b.detail === "object"
        ? JSON.stringify(b.detail).slice(0, 200)
        : b.detail;
      msg = [b.error, detail].filter(Boolean).join(" — ") || msg;
    } catch { /* ignore */ }
    const err = new Error(msg);
    err.status = res.status;
    if (ask) Object.assign(err, ask);
    throw err;
  }
  return res.json();
}

const post = (path, body, method = "POST") =>
  fetch(`${API_BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      location_id: getLocationId(),
      ...(getLocationKey() ? { location_key: getLocationKey() } : {}),
      ...body,
    }),
  }).then(j);

/* ---------- settings ---------- */
// The API keys come back blank; `__secrets` says which are set (and their
// last four) so the form can show "set" and send a blank to mean "keep".
export const getSettings = () =>
  fetch(`${API_BASE}/api/offers/settings?${locq()}`).then(j).then((r) => ({ ...r.settings, __secrets: r.secrets || {} }));
// `loaded` is the copy the form was built from (2026-12-05): with it, the
// broker writes only what the form changed in the sections Lots, Gatekeepers
// and the Autopilot charts save on their own, so an old copy can't undo them.
export const saveSettings = ({ __secrets, ...settings }, { loaded } = {}) => {
  const { __secrets: _s, ...base } = loaded || {};
  return post(`/api/offers/settings`, { settings, ...(loaded ? { loaded: base } : {}) }, "PUT").then((r) => ({ ...r, settings: { ...r.settings, __secrets: r.secrets || {} } }));
};
// One part of outreachAutopilot or dispoAutopilot, merged in on the broker
// (the Autopilot charts): never a stale copy of the rest of Settings.
// `ownersOn` is the lot finder page's confirmed "Turn on" for owner texts; the
// broker refuses to unpause them without it.
export const patchSettings = (part, { ownersOn = false } = {}) =>
  post(`/api/offers/settings`, { settings: part, ...(ownersOn ? { ownersOn } : {}) }, "PATCH").then((r) => ({ ...r, settings: { ...r.settings, __secrets: r.secrets || {} } }));
// Store a standing PSA exhibit (earnest money check copy / proof of funds
// letter) and get back the URL to save into settings.psa. `kind` is
// "emdCheck" or "proofOfFunds".
export const uploadPsaExhibit = (kind, dataUri) =>
  post(`/api/offers/settings/exhibit`, { kind, dataUri });

/* ---------- contacts ---------- */
export const searchContacts = (query) =>
  fetch(`${API_BASE}/api/offers/contacts?${locq()}&query=${encodeURIComponent(query)}`)
    .then(j)
    .then((r) => r.contacts);
export const getContactDetail = (id) =>
  fetch(`${API_BASE}/api/offers/contacts/${encodeURIComponent(id)}?${locq()}`)
    .then(j)
    .then((r) => r.contact);
export const getContactNotes = (id) =>
  fetch(`${API_BASE}/api/offers/contacts/${encodeURIComponent(id)}/notes?${locq()}`)
    .then(j)
    .then((r) => r.notes);
export const addContactNote = (id, body) =>
  post(`/api/offers/contacts/${encodeURIComponent(id)}/notes`, { body });
export const enrichContact = (id, { type } = {}) =>
  post(`/api/offers/contacts/${encodeURIComponent(id)}/enrich`, { ...(type ? { type } : {}) });
export const applyEnrichment = (id, payload) =>
  post(`/api/offers/contacts/${encodeURIComponent(id)}/enrich/apply`, payload);
export const startEnrichSweep = ({ since, windowLabel, types, maxContacts, repliesOnly }) =>
  post(`/api/offers/enrich/sweep`, { since, windowLabel, types, maxContacts, repliesOnly }).then((r) => r.job);
export const getEnrichSweep = () =>
  fetch(`${API_BASE}/api/offers/enrich/sweep?${locq()}`).then(j).then((r) => r.job);
export const cancelEnrichSweep = () => post(`/api/offers/enrich/sweep/cancel`, {});

/* ---------- the contact record (the app's own memory of a person) ---------- */
// Not getContactRecord — that name belongs to the Fields Manager below and
// reads GHL; these read the app's record.
export const getContactProfile = (id, { pull = false, party = "" } = {}) =>
  fetch(`${API_BASE}/api/contacts/${encodeURIComponent(id)}/record?${locq()}${pull ? "&pull=1" : ""}${party ? `&party=${party}` : ""}`).then(j);
// Whose GHL conversation this is: the companion window follows a GHL
// conversation page too, and that address names no person.
export const getContactByConversation = (conversationId) =>
  fetch(`${API_BASE}/api/contacts/by-conversation/${encodeURIComponent(conversationId)}?${locq()}`).then(j).then((r) => r.contactId);
export const getContactThread = (id, limit = 30) =>
  fetch(`${API_BASE}/api/contacts/${encodeURIComponent(id)}/thread?${locq()}&limit=${limit}`).then(j);
// The work pane's header: this house's moments, what the machine does next,
// and the Bot menu's state (ghl-broker/contact-timeline.js). One person's reads.
export const getContactTimeline = (id, { offerId = null, party = "" } = {}) =>
  fetch(`${API_BASE}/api/contacts/${encodeURIComponent(id)}/timeline?${locq()}${offerId ? `&offerId=${encodeURIComponent(offerId)}` : ""}${party ? `&party=${encodeURIComponent(party)}` : ""}`).then(j);
export const saveContactFacts = (id, { party, add = [], remove = [] }) =>
  post(`/api/contacts/${encodeURIComponent(id)}/facts`, { party, add, remove });
export const addContactEvent = (id, body) =>
  post(`/api/contacts/${encodeURIComponent(id)}/events`, body);
// Their email on the GHL contact (Today's "Use it", the drawer). 409 when
// another GHL contact already has it.
export const setContactEmail = (id, email, party = null) =>
  post(`/api/contacts/${encodeURIComponent(id)}/email`, { email, party });
// How a buyer gets deals: "email" or "text". Answers with their record.
export const setContactDealsBy = (id, value) =>
  post(`/api/contacts/${encodeURIComponent(id)}/deals-by`, { value });
// A call that didn't connect (the Desk's chips): no_answer | voicemail |
// call_back with callBackAt. No words — the outcome and the date only.
export const logCallAttempt = (id, { outcome, callBackAt = null, party = null, offerId = null, address = "" } = {}) =>
  addContactEvent(id, { type: "call_attempt", outcome, ...(callBackAt ? { callBackAt } : {}), party, offerId, address });
// Read the email with them from Gmail onto their record → { found, recorded, already, bulk } | { skipped }
export const checkContactGmail = (id) =>
  post(`/api/contacts/${encodeURIComponent(id)}/gmail`, {});
// A text typed on Today's work pane when the bot has no draft open. Dry run
// unless CARD_SENDS_ENABLED; the bot then leaves the thread to you for three days.
export const sendHandReply = (id, { text, offerId = null }) =>
  post(`/api/contacts/${encodeURIComponent(id)}/reply`, { text, offerId });
export const runContactBackfill = (opts = {}) =>
  post(`/api/contacts/backfill`, opts).then((r) => r.job);
export const cancelContactBackfill = () => post(`/api/contacts/backfill/cancel`, {});
export const getContactBackfill = () =>
  fetch(`${API_BASE}/api/contacts/backfill/status?${locq()}`).then(j);

/* ---------- CRM fields manager ---------- */
export const listCustomFields = () =>
  fetch(`${API_BASE}/api/offers/custom-fields?${locq()}`).then(j).then((r) => r.fields);
export const getFieldRegistry = () =>
  fetch(`${API_BASE}/api/offers/field-registry?${locq()}`).then(j).then((r) => r.registry);
export const createCustomField = ({ key, name, dataType }) =>
  post(`/api/offers/custom-fields`, { key, name, dataType });
export const pruneCustomFields = (ids) =>
  post(`/api/offers/custom-fields/prune`, { ids });
export const getContactRecord = (id) =>
  fetch(`${API_BASE}/api/offers/contacts/${encodeURIComponent(id)}/record?${locq()}`).then(j).then((r) => r.record);
export const saveContactRecord = (id, payload) =>
  post(`/api/offers/contacts/${encodeURIComponent(id)}/record`, payload, "PUT");
export const suggestAddresses = (query) =>
  fetch(`${API_BASE}/api/offers/address-suggest?${locq()}&query=${encodeURIComponent(query)}`)
    .then(j)
    .then((r) => r.suggestions);
export const geocode = (query) =>
  fetch(`${API_BASE}/api/offers/geocode?${locq()}&query=${encodeURIComponent(query)}`)
    .then(j)
    .then((r) => r.result);
export const getComps = (address, { sqft, months, beds, baths, homeType } = {}) => {
  const p = new URLSearchParams(locq());
  p.set("address", address);
  if (sqft) p.set("sqft", sqft);
  if (months) p.set("months", months);
  if (beds) p.set("beds", beds);
  if (baths) p.set("baths", baths);
  if (homeType) p.set("homeType", homeType);
  return fetch(`${API_BASE}/api/offers/comps?${p}`).then(j);
};

// Deep link to a contact record inside GHL (opens in a new tab).
export const ghlContactUrl = (contactId) =>
  `https://app.gohighlevel.com/v2/location/${getLocationId()}/contacts/detail/${contactId}`;

// Zillow deep link from a street address (redirects to the property page).
// Shared impl normalizes to USPS abbreviations — spelled-out slugs dump to a
// metro-area search instead of the property.
export { zillowUrl } from "@shared/us-address.js";

/* ---------- offers ---------- */
// `underwrite` ({ model, deal }) prices an income or land offer
// (shared/underwrite-model.js); absent, it's priced by comps as always.
export const previewDocument = (inputs, settings, contactName, underwrite) =>
  post(`/api/offers/preview`, { inputs, settings, contactName, ...(underwrite ? { underwrite } : {}) });
// `asset` is the kind you picked in the editor (shared/asset-type.js).
// Every write that moves an offer tells the other windows (offer-sync.js).
const announced = (p) => p.then((r) => { if (r?.offer) announceOffer(r.offer); return r; });
export const createOffer = ({ contactId, newContact, inputs, settings, scope, draftId, snapshot, asset, underwrite }) =>
  announced(post(`/api/offers`, { contactId, newContact, inputs, settings, scope, draftId, snapshot, ...(asset ? { asset } : {}), ...(underwrite ? { underwrite } : {}) }));
// The editor's save as you type, before the house has paper. Answers
// { offer, reused }: reused is the row the house already had — open that one.
// `keep`: the editor's autosave — save what's on the form on its own row even
// when the house has another; the answer names that row as `houseRow`.
export const saveDraft = (id, draft, { keep = false } = {}) =>
  announced(post(`/api/offers/draft`, { id, draft, ...(keep ? { keep: true } : {}) }));
// A draft becomes its own offer on the same row: paper, the contact's fields,
// note and tag. Send on a draft calls this first; "Let the bot send it" passes
// handToBot. `form` is the create body (contactId/newContact, inputs, …).
export const publishOffer = (id, form, { handToBot = false } = {}) =>
  announced(post(`/api/offers/${encodeURIComponent(id)}/publish`, { form, ...(handToBot ? { handToBot: true } : {}) }));
// Save an offer that already exists — same id, re-rendered documents, refreshed
// contact fields. Answers the create shape plus { revised, staleDocs,
// revisedAfterSend }. This is the difference between revising your offer on a
// property and ending up owning four offers on it.
// `live`: a save as you type — one revision and one history line per sitting;
// `final` with it: you're leaving, write where you stopped.
// `confirmRaise`: you confirmed a save that raises a sent offer; without it
// the server answers 409 { needsConfirm: "raise", from, to } (2026-11-09).
export const updateOffer = (id, { inputs, settings, scope, snapshot, asset, underwrite, live, final, confirmRaise }) =>
  announced(post(`/api/offers/${encodeURIComponent(id)}`, { inputs, settings, scope, snapshot, ...(asset ? { asset } : {}), ...(underwrite ? { underwrite } : {}), ...(live ? { live: true } : {}), ...(final ? { final: true } : {}), ...(confirmRaise ? { confirmRaise: true } : {}) }, "PUT"));
// The editor's autosave for an offer that already exists: workspace only. It
// never renders a document, never touches the CRM, and can't move the offer's
// money — which is what makes it safe on a debounce and on unmount.
export const saveOfferWorkspace = (id, snapshot) =>
  post(`/api/offers/${encodeURIComponent(id)}/workspace`, { snapshot }, "PATCH")
    .then((r) => { announceOffer(r?.offer || { id }); return r; });
// Property photos hang off the offer, so they outlive any one dataroom. Upload
// is one photo per call: a whole batch in a single JSON body would be several
// MB of base64 for the broker to parse in one blocking go.
export const listOfferPhotos = (offerId) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(offerId)}/photos?${locq()}`).then(j).then((r) => r.photos);
export const uploadOfferPhoto = (offerId, { full, thumb, width, height }) =>
  post(`/api/offers/${encodeURIComponent(offerId)}/photos`, { full, thumb, width, height }).then((r) => r.photo);
// Pull a remote image through the broker (the browser can't fetch it directly
// — CORS blocks every host worth dragging from). Returns a data URI that goes
// through the same downscale + upload path as a picked file.
export const fetchOfferPhotoFromUrl = (offerId, url) =>
  post(`/api/offers/${encodeURIComponent(offerId)}/photos/from-url`, { url }).then((r) => r.dataUrl);
// Expand a Google Drive folder link into the image URLs inside it. Answers
// { files: [{name, url}], skipped, truncated } — the caller then runs each url
// through fetchOfferPhotoFromUrl like any other link.
export const expandDriveFolder = (offerId, url) =>
  post(`/api/offers/${encodeURIComponent(offerId)}/photos/drive-folder`, { url });
export const reorderOfferPhotos = (offerId, ids) =>
  post(`/api/offers/${encodeURIComponent(offerId)}/photos/reorder`, { ids }).then((r) => r.photos);
// The console's own <img src>. The investor-facing photo URL needs a link
// token, which the operator doesn't have — this one rides the location gate.
export const offerPhotoUrl = (offerId, photoId, variant = "thumb") =>
  `${API_BASE}/api/offers/${encodeURIComponent(offerId)}/photos/${encodeURIComponent(photoId)}/${variant}?${locq()}`;
export const deleteOfferPhoto = (offerId, photoId) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(offerId)}/photos/${encodeURIComponent(photoId)}?${locq()}`,
    { method: "DELETE" }).then(j).then((r) => r.photos);

// Property videos. A walkthrough is far too big for one JSON body, so it goes
// up in parts: begin (the broker opens the upload and names the part size),
// PUT each raw part, then complete with the poster and dimensions the browser
// read locally (video.js). A failed upload is deleted like a finished one.
const videoPath = (offerId, rest = "") => `/api/offers/${encodeURIComponent(offerId)}/videos${rest}`;
export const listOfferVideos = (offerId) =>
  fetch(`${API_BASE}${videoPath(offerId)}?${locq()}`).then(j).then((r) => r.videos);
export const beginOfferVideo = (offerId, { name, contentType, sizeBytes }) =>
  post(videoPath(offerId), { name, contentType, sizeBytes });
export const uploadOfferVideoPart = (offerId, videoId, n, blob) =>
  fetch(`${API_BASE}${videoPath(offerId, `/${encodeURIComponent(videoId)}/parts/${n}`)}?${locq()}`, {
    method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: blob,
  }).then(j).then((r) => r.etag);
export const completeOfferVideo = (offerId, videoId, body) =>
  post(videoPath(offerId, `/${encodeURIComponent(videoId)}/complete`), body).then((r) => r.video);
export const deleteOfferVideo = (offerId, videoId) =>
  fetch(`${API_BASE}${videoPath(offerId, `/${encodeURIComponent(videoId)}`)}?${locq()}`, { method: "DELETE" })
    .then(j).then((r) => r.videos);
export const offerVideoPosterUrl = (offerId, videoId, variant = "thumb") =>
  `${API_BASE}${videoPath(offerId, `/${encodeURIComponent(videoId)}/poster/${variant}`)}?${locq()}`;
export const offerVideoStreamUrl = (offerId, videoId) =>
  `${API_BASE}${videoPath(offerId, `/${encodeURIComponent(videoId)}/stream`)}?${locq()}`;

export const gradeComps = (address, comps) =>
  post(`/api/offers/comps/grade`, { address, comps });

// The buyer-view checks' two lookups for the Comps pane (off until the checks
// are switched on in Settings; a broken lookup answers with a status, never
// an error — the pane prices without it).
export const postSiteCheck = ({ address, subject, comps }) =>
  post(`/api/offers/comps/site`, { address, subject, comps });
export const getActives = ({ address, lat, lng, beds, baths, sqft, homeType } = {}) => {
  const p = new URLSearchParams(locq());
  if (address) p.set("address", address);
  if (lat != null) p.set("lat", lat);
  if (lng != null) p.set("lng", lng);
  if (beds) p.set("beds", beds);
  if (baths) p.set("baths", baths);
  if (sqft) p.set("sqft", sqft);
  if (homeType) p.set("homeType", homeType);
  return fetch(`${API_BASE}/api/offers/comps/actives?${p}`).then(j);
};

/* ---------- auto-underwrite (inbound text -> offer) ---------- */
// Runs are started by a GHL workflow webhook, not from here — this only
// watches them. A run takes 2-5 minutes, so History polls while any is live.
export const getUnderwrites = () =>
  fetch(`${API_BASE}/api/offers/automations/underwrite?${locq()}`).then(j);
// Bricked.ai's read of the typed address, in one
// request. `work` is what needs doing — the only thing it prices repairs from.
export const brickedRead = ({ address, work }) =>
  post(`/api/offers/bricked`, { address, work });
export const cancelUnderwrite = (jobId) =>
  post(`/api/offers/automations/underwrite/${encodeURIComponent(jobId)}/cancel`, {});
// A held draft's house again, by contact and house, replacing the draft it left.
export const rerunHeldUnderwrite = ({ contactId, address, askingPrice = 0, offerId }, { anyKind = false } = {}) =>
  post(`/api/offers/automations/underwrite/retry`, { contactId, address, askingPrice, replaceOfferId: offerId, ...(anyKind ? { anyKind: true } : {}) });

/* ---------- Conversation AI (inbound text -> drafted or auto-sent reply) ---------- */
// Drafts are started by a GHL workflow webhook, not from here. The outbox
// lists every draft waiting on a person or counting down to an auto-send;
// Send goes out through GHL as a normal text from our number (dry-run unless
// the broker has CARD_SENDS_ENABLED). The config is its own blob with its own
// route — Settings never writes it.
export const getConversationAi = () =>
  fetch(`${API_BASE}/api/offers/automations/conversation/config?${locq()}`).then(j);
// The kill switch: saved the instant it's clicked, and it reports how many
// counting-down replies it held.
export const setConversationEnabled = (enabled) =>
  post(`/api/offers/automations/conversation/enabled`, { enabled });
export const saveConversationAi = (config) =>
  post(`/api/offers/automations/conversation/config`, { config }, "PUT").then((r) => r.config);
// The autonomy dial: Off / Cautious / Normal / Fully autonomous. One PUT
// sets every self-driving switch to the mode's position and reports how
// many counting-down replies it held (when turning down).
export const getAutonomy = () =>
  fetch(`${API_BASE}/api/offers/automations/autonomy?${locq()}`).then(j);
export const setAutonomy = (mode) =>
  post(`/api/offers/automations/autonomy`, { mode }, "PUT");
export const listPipelines = () => fetch(`${API_BASE}/api/dashboard/ghl/pipelines?${locq()}`).then(j);
export const runGhlMirror = () => post(`/api/dashboard/ghl/mirror/run`, {});
// Slack (ghl-broker/slack-notify.js): a hello in every channel that's set.
export const testSlack = () => post(`/api/dashboard/slack/test`, {});
export const listWorkflows = () =>
  fetch(`${API_BASE}/api/offers/automations/conversation/workflows?${locq()}`).then(j);
// { contactId }: one person's open drafts (the Offers work pane).
// { party, answers }: one side's open drafts, and only those answering
// something they wrote (Deals' held buyer replies, needs-view.js HELD_BUYER_READ).
export const getReplyDrafts = ({ contactId = null, party = null, answers = false } = {}) =>
  fetch(`${API_BASE}/api/offers/automations/conversation?${locq()}${contactId ? `&contact_id=${encodeURIComponent(contactId)}` : ""}${party ? `&party=${encodeURIComponent(party)}` : ""}${answers ? "&answers=1" : ""}`).then(j);
// The held drafts added up, no rows: { counts, held: { replies, machine,
// groups: [{ kind, label, reason, n, stale, lane }] } } (2026-12-10 audit UX10-F2).
export const getHeldDrafts = () =>
  fetch(`${API_BASE}/api/offers/automations/conversation?${locq()}&counts=1`).then(j);
export const getConversationHistory = (days = 30) =>
  fetch(`${API_BASE}/api/offers/automations/conversation/history?${locq()}&days=${encodeURIComponent(days)}`).then(j);
// `reason` is { code, note } from DRAFT_FEEDBACK — optional, why it was changed or binned.
export const sendReplyDraft = (id, text, reason = null) =>
  post(`/api/offers/automations/conversation/${encodeURIComponent(id)}/send`, { text, dryRun: false, ...(reason ? { reason } : {}) });
export const dismissReplyDraft = (id, reason = null) =>
  post(`/api/offers/automations/conversation/${encodeURIComponent(id)}/dismiss`, reason ? { reason } : {});
export const holdReplyDraft = (id) =>
  post(`/api/offers/automations/conversation/${encodeURIComponent(id)}/hold`, {});
// The clock: what would go out today (preview writes nothing), and a manual run.
export const getFollowUps = (preview = false) =>
  fetch(`${API_BASE}/api/offers/automations/conversation/follow-ups?${locq()}${preview ? "&preview=1" : ""}`).then(j);
// "Nudge them" on one deal: the follow-up sweep for this deal's buyers only.
export const nudgeDealBuyers = (offerId, dryRun = false) =>
  post(`/api/offers/${encodeURIComponent(offerId)}/deal/nudge-buyers`, { dryRun });
export const runFollowUps = (dryRun = true) =>
  post(`/api/offers/automations/conversation/follow-ups/run`, { dryRun });
export const applyDraftAction = (id, actionId) =>
  post(`/api/offers/automations/conversation/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}/apply`, {});

/* ---------- Zillow comp capture (bookmarklet inbox) ---------- */
// Comps grabbed off Zillow land in a server-side inbox — the app runs in a GHL
// iframe on a different origin from zillow.com, so the server is the only
// channel between the two tabs.
// Tell the broker which property is on screen, so comps grabbed on Zillow are
// stamped with it and come back to this offer rather than to a shared pile.
export const setCaptureTarget = (address, lat, lng) =>
  post(`/api/offers/comps/capture-target`, { address, lat, lng });
// Take every capture belonging to this property (and clear them server-side).
export const claimCompCaptures = (address) =>
  post(`/api/offers/comps/claim`, { address }).then((r) => r.captures || []);
// Visual comps (Grok Bot): the latest run on a house, and starting one by hand.
export const getVisualComps = (address) =>
  fetch(`${API_BASE}/api/visual-underwrite?${locq()}&address=${encodeURIComponent(address)}`).then(j);
export const startVisualComps = (address, lat, lng) =>
  post(`/api/visual-underwrite`, { address, lat, lng });
export const getAnotherLook = () => fetch(`${API_BASE}/api/offers/automations/another-look?${locq()}`).then(j);
export const sendAnotherLook = (id, body) => post(`/api/offers/automations/another-look/${encodeURIComponent(id)}/send`, body);
export const leaveAnotherLook = (id) => post(`/api/offers/automations/another-look/${encodeURIComponent(id)}/leave`, {});
export const getCompBookmarklet = () =>
  fetch(`${API_BASE}/api/offers/comps/bookmarklet?${locq()}`).then(j);
export const regenerateCompToken = () =>
  post(`/api/offers/comps/capture-token`, {});
// `lean` returns table rows (see OFFER_LIST_FIELDS) instead of whole offer
// documents — ~1KB each rather than ~9KB, and the only way to load a location's
// full history in one call. Rows are flagged `listOnly`; use getOffer(id) for
// anything that reads a fat field (calc, snapshot, scope, draft).
// `activity` asks the broker to stamp each row with the agent's last
// communication ({ at, dir, type, machine }). Opt-in: it costs two extra
// indexed reads, and only the history table shows the column.
// `next` stamps each row with its next follow-up ({ at, kind, label, who,
// reason } — shared/next-follow-up.js). Opt-in for the same reason.
export const listOffers = ({ contactId = "", limit = 50, lean = false, activity = false, next = false } = {}) => {
  const p = new URLSearchParams(locq());
  p.set("limit", limit);
  if (lean) p.set("lean", "1");
  if (activity) p.set("activity", "1");
  if (next) p.set("next", "1");
  if (contactId) p.set("contact_id", contactId);
  return fetch(`${API_BASE}/api/offers?${p}`).then(j).then((r) => r.offers);
};
// The Offers page's book: every row with its next step, as the broker has it
// now (ghl-broker/offers-list.js latest). `stale`: an offer may have been
// written since it was read (readAt, on this clock); `refreshing`: a newer one
// is being read behind it, so ask again shortly. The rows as they are now are
// listOffers({ limit: 2000, lean: true }), read beside it (offers-refresh.js openBook).
export const getOfferBook = () => {
  const p = new URLSearchParams(locq());
  p.set("limit", 2000);
  p.set("lean", "1");
  p.set("next", "1");
  p.set("stale", "ok");
  return fetch(`${API_BASE}/api/offers?${p}`).then(j)
    .then((r) => ({ offers: r.offers || [], stale: Boolean(r.stale), refreshing: Boolean(r.refreshing), readAt: Date.now() - (Number(r.ageMs) || 0) }));
};
// One agent's GHL Acquisitions card: { stage: "Tier 2" | "Tier 1" | "Offer Out" | "Contract" | other name | null }.
export const getGhlCard = (contactId) =>
  fetch(`${API_BASE}/api/dashboard/ghl/card?${locq()}&contact_id=${encodeURIComponent(contactId)}`).then(j);
// Matt sets their Acquisitions stage (the companion window): to is "tier2" |
// "tier1" | "offerOut" | "contract". Recorded as his move, so the offers leave
// it until something new happens on an offer. 409 says why it can't move.
export const setGhlCardStage = (contactId, to) => post("/api/dashboard/ghl/card", { contact_id: contactId, to });
// The one-time move off GHL's old stages: a report, or { apply: true } to move
// up to 300 cards a press.
export const migratePipeline = (apply = false) => post("/api/dashboard/ghl/pipeline/migrate", { apply });
// "Hold our number" on a counter: { amount, text, from } — the words at the
// lowest number we've put to them on the house. Reads only; sends nothing.
export const getHoldText = (id) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/hold?${locq()}`).then(j);
export const getOffer = (id) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}?${locq()}`).then(j).then((r) => r.offer);
// A draft deletes as it is. Anything past draft (a letter, sends, a deal)
// only with { offer: true }, which the offer's own "Delete this offer…" says:
// the broker refuses a draft's delete that reaches an offer (2026-12-16).
export const deleteOffer = (id, { offer = false } = {}) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}?${locq()}${offer ? "&kind=offer" : ""}`, { method: "DELETE" }).then(j);
// Record an offer outcome. "accepted" promotes to a deal server-side and comes
// back with `promoted: true` — the caller navigates to the Deals tab.
// "Hot" rides the same menu as status but is its own axis (offerHeat), so the
// two menu keys below go to their own endpoint. Same { offer } back, so every
// caller patches its copy exactly as it does for a status.
export const HOT_ON = "__hot_on";
export const HOT_OFF = "__hot_off";
// The kind of house (shared/asset-type.js) on an offer or its deal: { type,
// land?, lane? }, type "" to go back to what Zillow said. Returns { offer, asset }.
export const setOfferAsset = (id, { type = "", land = "", lane = "" } = {}) =>
  post(`/api/offers/${encodeURIComponent(id)}/asset`, { type, land, ...(lane ? { lane } : {}) }, "PATCH");

// An offer's type for the Offers filter (shared/offer-type.js): Agent, Direct
// to seller or Luxury. GET → { type, why, set, auto, types }; set one by hand
// with "agent" | "seller" | "luxury", or "auto" to have it worked out again.
// Returns the same, with { offer }.
export const getOfferType = (id) => fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/type?${locq()}`).then(j);
export const setOfferType = (id, type) => post(`/api/offers/${encodeURIComponent(id)}/type`, { type }, "PATCH");

// "Current" is the third axis: which row on a house is the number we're
// working from (shared/current-offer.js). Same menu, same { offer } back.
export const MAKE_CURRENT = "__make_current";
export const UNPIN_CURRENT = "__unpin_current";
// Off-market (shared/off-market.js): how the house came to us — a fourth axis,
// same menu, same { offer } back.
export const OFF_MARKET_ON = "__off_market_on";
export const OFF_MARKET_OFF = "__off_market_off";
// "Countered" with their number (2026-11-09): the status menu's key carries
// it ("countered:430000") the way "we_passed:rural" carries its reason, and
// it goes to the broker as `amount`.
export const counteredKey = (amount) => `countered:${Math.round(Number(amount) || 0)}`;
const counterAmountOf = (key) => { const [s, n] = String(key || "").split(":"); return s === "countered" ? Math.max(0, Math.round(Number(n) || 0)) : 0; };
export const setOfferStatus = (id, status, note = "") => announced(
  status === OFF_MARKET_ON || status === OFF_MARKET_OFF
    ? post(`/api/offers/${encodeURIComponent(id)}/off-market`, { offMarket: status === OFF_MARKET_ON, note }, "PATCH")
  : status === HOT_ON || status === HOT_OFF
    ? post(`/api/offers/${encodeURIComponent(id)}/hot`, { hot: status === HOT_ON, note }, "PATCH")
    : status === MAKE_CURRENT || status === UNPIN_CURRENT
      ? post(`/api/offers/${encodeURIComponent(id)}/current`, { pin: status === MAKE_CURRENT, note }, "PATCH")
      // "we_passed:rural": we passed, and why (WE_PASS_REASONS).
      : (({ status: key, reason }, amount) => post(`/api/offers/${encodeURIComponent(id)}/status`, { status: key, note, ...(reason ? { reason } : {}), ...(amount ? { amount } : {}) }, "PATCH"))(parseStatusKey(status), counterAmountOf(status)));
// Re-price an offer in place at `amount` — the held-paper banner's one tap.
// Sends nothing. Returns { offer }.
export const requoteOffer = (id, amount) =>
  announced(post(`/api/offers/${encodeURIComponent(id)}/requote`, { amount }));
// Take back an agreed price so the offer can be re-quoted. Keeps the record of
// what was agreed; sends nothing. Returns { offer, cleared }.
export const clearAgreedPrice = (id) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/agreed?${locq()}`, { method: "DELETE" }).then(j);
// The Washington purchase & sale agreement — the seller-facing "official
// offer". `fields.mode` is "standard" or "short_sale".
export const generatePsa = (id, fields) =>
  post(`/api/offers/${encodeURIComponent(id)}/psa`, { fields });
export const generateContract = (id, fields) =>
  post(`/api/offers/${encodeURIComponent(id)}/contract`, { fields });
export const generateAssignment = (id, fields) =>
  post(`/api/offers/${encodeURIComponent(id)}/assignment`, { fields });
export const generateNetSheet = (id, fields) =>
  post(`/api/offers/${encodeURIComponent(id)}/netsheet`, { fields });

/* ---------- active deals ---------- */
export const listDeals = () =>
  fetch(`${API_BASE}/api/offers/deals?${locq()}`).then(j).then((r) => r.deals);
export const promoteDeal = (id, fields = {}) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal`, fields);
export const updateDeal = (id, patch) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal`, patch, "PATCH");
// Stop outreach on a deal, or start it again. Stopping also pulls back the
// buyer texts already queued about it; the reply says how many.
export const setDealOutreachStopped = (id, stopped) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/outreach`, { stopped: Boolean(stopped) });
export const removeDeal = (id) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/deal?${locq()}`, { method: "DELETE" }).then(j);
export const addDealInvestor = (id, { contactId, name }) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/investors`, { contactId, name });
export const updateDealInvestor = (id, contactId, status) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/investors/${encodeURIComponent(contactId)}`, { status }, "PATCH");
export const removeDealInvestor = (id, contactId) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/deal/investors/${encodeURIComponent(contactId)}?${locq()}`, { method: "DELETE" }).then(j);
// Put a buyer's pass reason right: { contactId, code, to } or { contactId, code, remove: true }.
export const updateDealFeedback = (id, body) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/feedback`, body, "PATCH");
// The buyer walkthrough (shared/showing.js). Windows and access ride on
// updateDeal({ showing }); these are the ask to the listing agent and a
// buyer's answer set by hand.
export const getAgentAskText = (id) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/deal/showing/ask-agent?${locq()}`).then(j);
export const askAgentForWindow = (id, text) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/showing/ask-agent`, text ? { text } : {});
// The closing checklist (shared/deal-checklist.js): one item per call —
// { id, done?, due?, owner?, label?, note?, remove? } or { add: { gate, label, owner, due } }.
export const updateDealChecklist = (id, edit) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/checklist`, edit);
// Before we sign (shared/pre-contract.js): what nobody has checked, the
// agent's texts read in (agent_words, their_number, competing).
export const getPreContract = (id) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/precontract?${locq()}`).then(j);
// Before we sign (shared/pre-contract.js): tick one item by hand, or take it back.
export const tickPreContract = (id, key, { done = true, note = "" } = {}) =>
  post(`/api/offers/${encodeURIComponent(id)}/precontract`, { key, done, ...(note ? { note } : {}) });
export const setShowingRsvp = (id, { contactId, name, status }) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/showing/rsvp`, { contactId, name, status });
export const suggestInvestors = (id) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/suggest-investors`, {});

// Deal attachments — the signed purchase & sale and everything that follows it.
// One file per call: a whole batch in a single JSON body would be tens of MB of
// base64 for the broker to parse in one blocking go.
export const listDealDocs = (id) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/deal/documents?${locq()}`)
    .then(j).then((r) => r.documents);
// → { documents, offer }: the deal comes back too, so a checklist line the
// upload ticked (the signed P&S, the assignment) shows without a reload.
export const uploadDealDoc = (id, { name, kind, data }) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/documents`, { name, kind, data })
    .then((r) => ({ documents: r.documents, offer: r.offer || null }));
// The console's own link. Location-gated like every other read in this app.
export const dealDocUrl = (id, docId, { download = false } = {}) =>
  `${API_BASE}/api/offers/${encodeURIComponent(id)}/deal/documents/${encodeURIComponent(docId)}?${locq()}${download ? "&download=1" : ""}`;
export const deleteDealDoc = (id, docId) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/deal/documents/${encodeURIComponent(docId)}?${locq()}`,
    { method: "DELETE" }).then(j).then((r) => r.documents);

/* ---------- agent offer pages ---------- */
// A shareable web page built from one offer, for the listing agent: the offer,
// how we got to the number, the comps behind it, the scope, and the seller's
// net. One forwardable link per offer — rotate it to kill a link that travelled
// further than intended.
export const createOfferPage = (offerId, body = {}) =>
  post(`/api/offer-pages`, { offerId, ...body }).then((r) => r.offerPage);
export const listOfferPages = (offerId = "") => {
  const p = new URLSearchParams(locq());
  if (offerId) p.set("offer_id", offerId);
  return fetch(`${API_BASE}/api/offer-pages?${p}`).then(j).then((r) => r.offerPages);
};
export const getOfferPage = (id) =>
  fetch(`${API_BASE}/api/offer-pages/${encodeURIComponent(id)}?${locq()}`).then(j);
export const updateOfferPage = (id, patch) =>
  post(`/api/offer-pages/${encodeURIComponent(id)}`, patch, "PUT").then((r) => r.offerPage);
export const rotateOfferPageLink = (id) =>
  post(`/api/offer-pages/${encodeURIComponent(id)}/share/rotate`, {}).then((r) => r.shareLink);
export const revokeOfferPage = (id, revoked = true) =>
  post(`/api/offer-pages/${encodeURIComponent(id)}/revoke`, { revoked }).then((r) => r.offerPage);
export const deleteOfferPage = (id) =>
  fetch(`${API_BASE}/api/offer-pages/${encodeURIComponent(id)}?${locq()}`, { method: "DELETE" }).then(j);

/* ---------- investor datarooms ---------- */
// A dataroom is a frozen, investor-facing package built from one offer.
//
// getDataroom returns `shareLink` — one link per deal, meant to be blasted to a
// buyer list and re-copied any time. Personal per-investor links are optional
// extra: those come back ONLY from createDataroomInvite/reissueDataroomInvite
// and are never retrievable afterwards, so the UI must send or copy them
// right away.
// One link for every listed deal at once — the page buyers land on, with each
// deal linking through to its own package. Resolved live, so adding a deal
// updates it without resending anything.
export const getDataroomPortfolio = () =>
  fetch(`${API_BASE}/api/datarooms/portfolio?${locq()}`).then(j);
export const listDatarooms = (offerId = "") => {
  const p = new URLSearchParams(locq());
  if (offerId) p.set("offer_id", offerId);
  return fetch(`${API_BASE}/api/datarooms?${p}`).then(j).then((r) => r.datarooms);
};
export const getDataroom = (id) =>
  fetch(`${API_BASE}/api/datarooms/${encodeURIComponent(id)}?${locq()}`).then(j);
export const createDataroom = ({ offerId, sections, headline, notes, expiryDays }) =>
  post(`/api/datarooms`, { offerId, sections, headline, notes, expiryDays }).then((r) => r.dataroom);
export const updateDataroom = (id, patch) =>
  post(`/api/datarooms/${encodeURIComponent(id)}`, patch, "PUT").then((r) => r.dataroom);
export const rotateDataroomShareLink = (id) =>
  post(`/api/datarooms/${encodeURIComponent(id)}/share/rotate`, {}).then((r) => r.shareLink);
export const revokeDataroom = (id, revoked = true) =>
  post(`/api/datarooms/${encodeURIComponent(id)}/revoke`, { revoked }).then((r) => r.dataroom);
export const deleteDataroom = (id) =>
  fetch(`${API_BASE}/api/datarooms/${encodeURIComponent(id)}?${locq()}`, { method: "DELETE" }).then(j);
export const createDataroomInvite = (id, { contactId, name, phone, expiryDays, send, dryRun, message }) =>
  post(`/api/datarooms/${encodeURIComponent(id)}/invites`, {
    contactId, name, phone, expiryDays, send, dryRun, message,
  });
// `token` is the link handed back at creation — the server keeps only its hash,
// so the caller must pass it back to send it again.
export const sendDataroomInvite = (id, inviteId, { token, message, dryRun }) =>
  post(`/api/datarooms/${encodeURIComponent(id)}/invites/${encodeURIComponent(inviteId)}/send`, {
    token, message, dryRun,
  });
export const revokeDataroomInvite = (id, inviteId, revoked = true) =>
  post(`/api/datarooms/${encodeURIComponent(id)}/invites/${encodeURIComponent(inviteId)}/revoke`, { revoked });
export const reissueDataroomInvite = (id, inviteId, opts = {}) =>
  post(`/api/datarooms/${encodeURIComponent(id)}/invites/${encodeURIComponent(inviteId)}/reissue`, opts);

/* ---------- dashboard ---------- */
// tz_offset lets the broker bucket daily metrics to the viewer's local day;
// end ("YYYY-MM-DD") makes the window finish on a past day (the date picker).
const tzq = () => `&tz_offset=${new Date().getTimezoneOffset()}`;
const endq = (end) => (end ? `&end=${encodeURIComponent(end)}` : "");
// A link into the offers console. Relative on the single all-modes deploy;
// on a dedicated-hostname dashboard build "/" would be the dashboard itself,
// so VITE_OFFERS_ORIGIN points it at the right app.
const OFFERS_ORIGIN = import.meta.env.VITE_OFFERS_ORIGIN || "";
export function offerEditorUrl(offerId, { view = "" } = {}) {
  const p = new URLSearchParams({ location_id: getLocationId() });
  if (offerId) p.set("offer_id", offerId);
  if (view) p.set("view", view);
  const key = getLocationKey();
  if (key) p.set("key", key);
  return `${OFFERS_ORIGIN}/?${p}`;
}
// The buyer-feedback package for a deal, as the page the listing agent sees.
export const dealFeedbackUrl = (id, { names = "short" } = {}) => {
  const p = new URLSearchParams(locq());
  if (names === "full") p.set("names", "full");
  return `${API_BASE}/api/offers/${encodeURIComponent(id)}/deal/feedback.html?${p}`;
};
/* ---------- post-mortems ---------- */
// The post-mortem on a deal that fell through: build (202 + poll), read, or
// store a reading written by hand.
export const buildPostMortem = (id, { refresh = false } = {}) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/deal/postmortem?${locq()}${refresh ? "&refresh=1" : ""}`, { method: "POST" }).then(j);
export const getPostMortem = (id) =>
  fetch(`${API_BASE}/api/offers/${encodeURIComponent(id)}/deal/postmortem?${locq()}`).then(j);
export const savePostMortemAnalysis = (id, analysis) =>
  post(`/api/offers/${encodeURIComponent(id)}/deal/postmortem`, { analysis }, "PUT");
export const getDashboardLessons = () =>
  fetch(`${API_BASE}/api/dashboard/lessons?${locq()}`).then(j);
// The offer engine v2 in the shadow: how close to Matt and to the market, per grade (read-only).
// The evening run's card; fresh works it out now (one offer read per priced house).
export const getPricingScorecard = ({ fresh = false } = {}) =>
  fetch(`${API_BASE}/api/offers/automations/pricing/scorecard?${locq()}${fresh ? "&fresh=1" : ""}`).then(j);
// Which first text, follow-up and check-in wins (shared/outreach-scorecard.js): the night's kept card.
export const getOutreachScorecard = () =>
  fetch(`${API_BASE}/api/dashboard/outreach-scorecard?${locq()}`).then(j);
// The red line on Offers and Deals (2026-11-23): a rejected paid key, Apify
// near its month's limit, a revenue job stopped. Two small cursors and the
// settings row on the broker; words only.
export const getMachineTrouble = () =>
  fetch(`${API_BASE}/api/dashboard/machine?${locq()}`).then(j);
// Automation → Background jobs: { jobs, errors }, without the rest of /line.
export const getBackgroundJobs = () =>
  fetch(`${API_BASE}/api/dashboard/jobs?${locq()}`).then(j);
// The switchboard alone: { autopilot, conversationEnabled, sendsEnabled,
// scheduled, replies, dailyMax }. The Automation pages read only this, never
// the whole pipeline.
export const getDashboardAutopilot = () =>
  fetch(`${API_BASE}/api/dashboard/autopilot?${locq()}`).then(j);
export const getDashboardAudit = () => fetch(`${API_BASE}/api/dashboard/audit?${locq()}`).then(j);
// Who is on GHL's "Needs Matt" stage, from the runner's last read: one cursor
// read, each listed agent's own rows and, while a buyer's reply is held, the
// deals; kept a minute on the broker; no GHL call. The Offers and Deals pages
// put the reason on the row (needs-view.js).
// → { needs, heldBuyers, heldBuyerDeals }: each item says where it lands
// (`where`), the live deals it marks (`dealIds`) and a `name`; heldBuyers is
// how many buyers have a reply held on an agent's live deal, heldBuyerDeals
// those deals' ids (null from a broker that doesn't send them). heldReplies are
// agents' texts whose drafted answer waits for a person, dealsWaiting the live
// deals whose next step is a person's.
// `fresh`: skip the broker's minute-long memo (after you changed a deal).
export const getNeedsMatt = ({ fresh = false } = {}) =>
  fetch(`${API_BASE}/api/dashboard/needs-matt?${locq()}${fresh ? "&fresh=1" : ""}`).then(j).then((r) => {
    const list = (v) => (Array.isArray(v) ? v : []);
    return { needs: list(r.needs), heldBuyers: Number(r.heldBuyers) || 0, heldBuyerDeals: Array.isArray(r.heldBuyerDeals) ? r.heldBuyerDeals : null,
      heldReplies: list(r.heldReplies), dealsWaiting: list(r.dealsWaiting) };
  });
// Close an "Owed a number" row by hand. `reason` is { code, note } from
// PROMISE_DISMISS_REASONS; the nightly coach reads it.
export const dismissPromise = (contactId, address = "", reason = null) => post(`/api/dashboard/promises/dismiss`, { contactId, address, reason });
// "What should the bot have done?" on any Today row (shared/row-feedback.js). The nightly coach reads it.
export const sendRowFeedback = (body) => post(`/api/dashboard/feedback`, body);
// A question the bot couldn't answer, answered from Today: drafted to them in
// our voice (waits in the outbox for Send) and kept as a standing answer.
export const answerPartnerQuestion = ({ contactId, draftId = null, address = "", question = "", answer, saveAsFact = true }) =>
  post(`/api/dashboard/answers`, { contactId, draftId, address, question, answer, saveAsFact });
export const forgetStandingAnswer = (id) =>
  fetch(`${API_BASE}/api/dashboard/answers/${encodeURIComponent(id)}?${locq()}`, { method: "DELETE" }).then(j);
// Stop / Pause / Resume the bot on a person (shared/bot-hold.js): nothing goes
// to them by itself while it holds; their texts still get drafts, which wait.
// preset "1w" | "2w" | "1m" makes it a pause. party only when known.
export const stopDrive = ({ contactId, offerId = null, address = "", reason = "", party = null, preset = null, until = null }) =>
  post(`/api/dashboard/drive/stop`, { contactId, offerId, address, reason, ...(party ? { party } : {}), ...(preset ? { preset } : {}), ...(until ? { until } : {}) });
export const resumeDrive = ({ contactId, offerId = null, address = "", party = null }) =>
  post(`/api/dashboard/drive/resume`, { contactId, offerId, address, ...(party ? { party } : {}) });
// Check in less / normal / more with a person.
export const setDrivePace = ({ contactId, pace, party = null }) => post(`/api/dashboard/drive/pace`, { contactId, pace, ...(party ? { party } : {}) });
export const runDashboardAudit = ({ dryRun = true } = {}) => post(`/api/dashboard/audit/run`, { dryRun });
// The nightly coach: what it proposed from the day's edits and dismissals.
export const getCoach = () => fetch(`${API_BASE}/api/dashboard/coach?${locq()}`).then(j);
// One person's lessons, for Today's work pane: proposals from their drafts and what was taught on their rows.
export const getCoachForContact = (contactId) => fetch(`${API_BASE}/api/dashboard/coach/contact/${encodeURIComponent(contactId)}?${locq()}`).then(j);
export const runCoach = ({ dryRun = true } = {}) => post(`/api/dashboard/coach/run`, { dryRun });
// verb: apply | reject | revert | file
// Before/after drafts for an open proposal — saves and sends nothing; a few model calls.
export const previewCoachProposal = (id) => post(`/api/dashboard/coach/${encodeURIComponent(id)}/preview`, {});
export const actOnCoachProposal = (id, verb) => post(`/api/dashboard/coach/${encodeURIComponent(id)}/${verb}`, {});
export const floatOffer = (id, kind) =>
  post(`/api/offers/${encodeURIComponent(id)}/float`, { kind });
// Matt stands behind the number (Today's "Approve 410K"); `amount` guards a
// number that moved since the row was drawn.
export const approveNumber = (id, amount = 0) =>
  post(`/api/offers/${encodeURIComponent(id)}/approve`, amount ? { amount } : {});
// Someone has seen the house: eyes on it for a high-stakes number.
export const markOfferSeen = (id, seen = true, note = "") =>
  post(`/api/offers/${encodeURIComponent(id)}/seen`, { seen, note });
export const getDashboardFlow = (days = 7, end = "") =>
  fetch(`${API_BASE}/api/dashboard/flow?${locq()}&days=${days}${tzq()}${endq(end)}`).then(j);
// The records behind one Flow tile. Fetched on click, never polled.
export const getDashboardFlowStage = (stage, days = 7, end = "") =>
  fetch(`${API_BASE}/api/dashboard/flow/stage?${locq()}&stage=${encodeURIComponent(stage)}&days=${days}${tzq()}${endq(end)}`).then(j);
// The line, measured (shared/line.js). Cached a minute on the broker; fresh skips it.
export const getDashboardLine = ({ fresh = false } = {}) =>
  fetch(`${API_BASE}/api/dashboard/line?${locq()}${fresh ? "&fresh=1" : ""}`).then(j);
// Every follow-up the app sends, went and coming (shared/follow-up-engine.js).
// period: today | week | month | ytd. Cached a minute on the broker.
export const getDashboardFollowUp = ({ period = "week", fresh = false } = {}) =>
  fetch(`${API_BASE}/api/dashboard/followup?${locq()}&period=${encodeURIComponent(period)}${fresh ? "&fresh=1" : ""}`).then(j);
// The rows behind a bar or a mechanism. Fetched on click.
export const getDashboardFollowUpItems = ({ period = "week", bucket = "", group = "", mechanism = "", state = "" } = {}) => {
  const p = new URLSearchParams({ period });
  if (bucket) p.set("bucket", bucket);
  if (group) p.set("group", group);
  if (mechanism) p.set("mechanism", mechanism);
  if (state) p.set("state", state);
  return fetch(`${API_BASE}/api/dashboard/followup/items?${locq()}&${p}`).then(j);
};
export const getDashboardFunnel = (days = 30, end = "") =>
  fetch(`${API_BASE}/api/dashboard/funnel?${locq()}&days=${days}${tzq()}${endq(end)}`).then(j);
export const sendOffer = (id, { message = "", dryRun = true, channels, docs, emailSubject } = {}) =>
  post(`/api/offers/${encodeURIComponent(id)}/send`, {
    message,
    dryRun,
    ...(channels ? { channels } : {}),
    ...(docs ? { docs } : {}),
    ...(emailSubject ? { emailSubject } : {}),
  }).then((r) => { if (!dryRun) announceOffer(r?.offer || { id }); return r; });

/* ---------- agent outreach ---------- */
// Agents/listings are scoped to a batch (a saved pull cohort). batchId is
// optional everywhere — the server falls back to the most recent batch.
const batchQ = (batchId) => (batchId ? `&batch_id=${encodeURIComponent(batchId)}` : "");

export const getOutreachBatches = () =>
  fetch(`${API_BASE}/api/outreach/batches?${locq()}`).then(j).then((r) => r.batches);
export const createOutreachBatch = (name) =>
  post(`/api/outreach/batches`, name ? { name } : {}).then((r) => r.batch);
export const renameOutreachBatch = (batchId, name) =>
  post(`/api/outreach/batches/${encodeURIComponent(batchId)}/rename`, { name }).then((r) => r.batch);
export const deleteOutreachBatch = (batchId) =>
  fetch(`${API_BASE}/api/outreach/batches/${encodeURIComponent(batchId)}?${locq()}`, { method: "DELETE" }).then(j);

export const getOutreachAgents = (batchId) =>
  fetch(`${API_BASE}/api/outreach/agents?${locq()}${batchQ(batchId)}`).then(j);
export const getAgentListings = (agentKey, batchId) =>
  fetch(`${API_BASE}/api/outreach/agents/${encodeURIComponent(agentKey)}/listings?${locq()}${batchQ(batchId)}`)
    .then(j)
    .then((r) => r.listings);
export const pullOutreach = (params = {}) => post(`/api/outreach/pull`, params);
export const importOutreachAgents = ({ agentKeys, applyTag = true, dryRun = true, batchId, sessionTag, openWith = null }) =>
  post(`/api/outreach/import`, {
    agentKeys, applyTag, dryRun,
    ...(batchId ? { batchId } : {}),
    ...(sessionTag ? { sessionTag } : {}),
    ...(openWith ? { openWith } : {}),
  });
// The daily outreach sweep: its settings, its last run, and a way to run it now.
export const getOutreachAutopilot = () => fetch(`${API_BASE}/api/outreach/autopilot?${locq()}`).then(j);
export const runOutreachAutopilot = (dryRun = true) => post(`/api/outreach/autopilot/run`, { dryRun });
// Enrolled agents who never answered → the follow-up workflow.
export const runOutreachFollowUp = (dryRun = true) => post(`/api/outreach/autopilot/followup/run`, { dryRun });
export const setOutreachStatus = (agentKey, status, batchId) =>
  post(`/api/outreach/agents/${encodeURIComponent(agentKey)}/status`, { status, ...(batchId ? { batchId } : {}) });
export const clearOutreach = (batchId) => post(`/api/outreach/clear`, batchId ? { batchId } : {});

/* ---------- dispositions ---------- */
// The investor book is a local mirror of the GHL contacts carrying the
// configured investor tags — `syncInvestors` re-pulls it. Search takes either
// free text (parsed by the AI) or an already-parsed query (chip edits and the
// plain filters, which need no AI key).

export const getInvestors = (status) =>
  fetch(`${API_BASE}/api/dispo/investors?${locq()}${status ? `&status=${encodeURIComponent(status)}` : ""}`).then(j);
export const getInvestor = (contactId) =>
  fetch(`${API_BASE}/api/dispo/investors/${encodeURIComponent(contactId)}?${locq()}`).then(j);
// In their words (ghl-broker/investor-read.js): the CSV of every investor who
// told us how they buy, and re-reading threads (a model call each).
export const investorReadsCsvUrl = () => `${API_BASE}/api/dispo/reads/export.csv?${locq()}`;
export const runInvestorReads = (body) => post("/api/dispo/reads/run", body);
export const getInvestorReadsStatus = () => fetch(`${API_BASE}/api/dispo/reads/status?${locq()}`).then(j);

export const syncInvestors = () => post(`/api/dispo/sync`, {});
// The check-in between deals: status, and a run by hand (a dry run by default).
// A deal's waves so far, the next one, and its text as a buyer would get it now.
export const getWavesPreview = (offerId) =>
  fetch(`${API_BASE}/api/dispo/waves/preview?${locq()}&offerId=${encodeURIComponent(offerId)}`).then(j);
export const getBuyerPulse = () => fetch(`${API_BASE}/api/dispo/pulse?${locq()}`).then(j);
export const runBuyerPulse = ({ dryRun = true, limit = null } = {}) => post(`/api/dispo/pulse/run`, { dryRun, ...(limit != null ? { limit } : {}) });
// A few pulse checks as the drafter would write them now, from real threads. Nothing saved or sent.
export const sampleBuyerPulse = (limit = 3) => post(`/api/dispo/pulse/preview`, { limit });
// The agent check-in (every agent on a ~3-week clock): today's plan, and a run.
export const getAgentPulse = () => fetch(`${API_BASE}/api/outreach/pulse?${locq()}`).then(j);
export const runAgentPulse = ({ dryRun = true, limit = null } = {}) => post(`/api/outreach/pulse/run`, { dryRun, ...(limit != null ? { limit } : {}) });
// A few check-ins as the drafter would write them now, from real threads. Nothing saved or sent.
export const sampleAgentPulse = (limit = 3) => post(`/api/outreach/pulse/preview`, { limit });
// The same, with the composer's check-in beside each (Settings → Check-ins). Nothing saved or sent.
export const sampleComposedCheckIns = (limit = 3) => post(`/api/outreach/pulse/preview`, { limit, compose: true });
// What the check-ins did: per composer arm and per one thing, sent, replied, opted out. Counts only.
export const getCheckInReport = (days = 30) => fetch(`${API_BASE}/api/outreach/check-ins/report?${locq()}&days=${encodeURIComponent(days)}`).then(j);
// The app's first text to new agents, drafted for the next few the sweep could pick. Nothing saved or sent.
export const sampleFirstTexts = (limit = 3) => post(`/api/outreach/opener/preview`, { limit });
// Everyone tagged tier-2/tier-3, out of the GHL drips the check-in replaces. dryRun only counts.
export const leaveTierDrips = ({ dryRun = true } = {}) => post(`/api/outreach/pulse/leave-drips`, { dryRun });
export const getLeaveTierDrips = () => fetch(`${API_BASE}/api/outreach/pulse/leave-drips?${locq()}`).then(j);
export const saveBuybox = (contactId, buybox) =>
  post(`/api/dispo/investors/${encodeURIComponent(contactId)}/buybox`, { buybox }, "PUT");
// An agent who buys, into the buyer book (tag dispo-agent-buyer, the areas
// they named as their buy box). Their own thread stays an agent's.
export const addToBuyers = (contactId, { areas = "" } = {}) =>
  post(`/api/dispo/investors/${encodeURIComponent(contactId)}/add-to-buyers`, { areas });
// How each buyer said they pay ({ contactId: { value, at, source } }), for
// the deal's buyer rows. At most 60 ids are read.
export const getBuyerFunding = (contactIds = []) =>
  fetch(`${API_BASE}/api/dispo/buyers/funding?${locq()}&ids=${encodeURIComponent(contactIds.slice(0, 60).join(","))}`).then(j);
export const setInvestorStatus = (contactId, status) =>
  post(`/api/dispo/investors/${encodeURIComponent(contactId)}/status`, { status });

// Pass `query` for free text, or `parsed` to re-filter without another AI call.
// `filters` are book-level (who to consider at all), distinct from the buy-box
// criteria in `parsed` (whether their buy box fits).
export const searchInvestors = ({ query, parsed, strict = false, filters = {} }) =>
  post(`/api/dispo/search`, { ...(parsed ? { parsed } : { query }), strict, ...filters });
// Every active buyer scored against one deal (location, price, recency, tier, strategy).
export const rankBuyersForDeal = (offerId, limit = 300) => post(`/api/dispo/rank`, { offerId, limit });
// Map + chart data for the (filtered) book.
export const getDispoInsights = ({ region = "", city = "", type = "", tier = "" } = {}) =>
  fetch(`${API_BASE}/api/dispo/insights?${locq()}&region=${encodeURIComponent(region)}&city=${encodeURIComponent(city)}&type=${encodeURIComponent(type)}&tier=${encodeURIComponent(tier)}`).then(j);
// Buyer import: preview a borrower-list CSV (no GHL calls), then run it as a job.
export const previewBuyerImport = (csv, fileName) => post(`/api/dispo/import/preview`, { csv, fileName });
export const startBuyerImport = ({ previewId, keys = [], batch = "", dryRun = true }) =>
  post(`/api/dispo/import`, { previewId, keys, batch, dryRun });
export const getBuyerImportStatus = () => fetch(`${API_BASE}/api/dispo/import/status?${locq()}`).then(j);
export const cancelBuyerImport = () => post(`/api/dispo/import/cancel`, {});
export const matchInvestorsToDeal =(offerId, { strict = false, filters = {} } = {}) =>
  post(`/api/dispo/match`, { offerId, strict, ...filters });
// A house about to be signed, drafted to the top buyers first (shared/pre-contract.js).
// Drafts only: each waits in the outbox for your Send.
export const preSell = (offerId, count = 3) =>
  post(`/api/dispo/presell`, { offerId, count });
export const blastInvestors = ({ contactIds, label, applyTag = true, dryRun = true, offerId = "", sendWith = null }) =>
  post(`/api/dispo/blast`, { contactIds, applyTag, dryRun, ...(label ? { label } : {}), ...(offerId ? { offerId } : {}), ...(sendWith ? { sendWith } : {}) });

export { API_BASE };

/* ---------- gatekeepers (estate attorneys, title, escrow) ---------- */
export const getGatekeepers = (kind = "") =>
  fetch(`${API_BASE}/api/gatekeepers?${locq()}${kind ? `&kind=${encodeURIComponent(kind)}` : ""}`).then(j);
export const pasteProbateNotices = (text) => post(`/api/gatekeepers/notices`, { text });
export const readNoticeMail = () => post(`/api/gatekeepers/notices/mail`, {});
export const seedGatekeepersFromClosings = () => post(`/api/gatekeepers/seed-closings`, {});
export const saveGatekeeper = (row) => post(`/api/gatekeepers`, row);
export const setGatekeeperStatus = (gkKey, status) => post(`/api/gatekeepers/${encodeURIComponent(gkKey)}/status`, { status });
export const importGatekeepers = (gkKeys, { dryRun = true } = {}) => post(`/api/gatekeepers/import`, { gkKeys, dryRun });
export const getGatekeeperSweep = () => fetch(`${API_BASE}/api/gatekeepers/sweep?${locq()}`).then(j);
export const runGatekeeperSweep = ({ dryRun = true } = {}) => post(`/api/gatekeepers/sweep/run`, { dryRun, wait: true });

/* ---------- the lot finder (luxury teardown lane: parcels → skip trace → owner texts) ---------- */
export const getLotFinder = () => fetch(`${API_BASE}/api/lot-finder?${locq()}`).then(j);
// The lane breaker (ghl-broker/lane-breaker.js): which machine lanes are
// stopped because their texts were carrier-blocked or STOPped, and Matt's
// one click to let one go again. Clearing schedules and sends nothing.
export const getLaneBreaker = () => fetch(`${API_BASE}/api/lane-breaker?${locq()}`).then(j);
export const clearLaneBreaker = (kind, { backOnClock = false } = {}) => post(`/api/lane-breaker/clear`, { kind, backOnClock: backOnClock === true });
// The pocket around a house and the sold teardowns its scan read: comps for Matt to add in the lot analyzer.
export const getLotTeardowns = (lat, lng) => fetch(`${API_BASE}/api/lot-finder/teardowns?${locq()}&lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`).then(j);
// The run's state and last result only (light), polled while a run goes.
export const getLotFinderJob = () => fetch(`${API_BASE}/api/lot-finder/job?${locq()}`).then(j);
export const getLotOwners = ({ pocketId = "", status = "", limit = 500 } = {}) =>
  fetch(`${API_BASE}/api/lot-finder/owners?${locq()}${pocketId ? `&pocketId=${encodeURIComponent(pocketId)}` : ""}${status ? `&status=${encodeURIComponent(status)}` : ""}&limit=${limit}`).then(j);
// Homeowners who answered a lot text and have no lot offer from Matt yet (the Luxury page's strip).
// The broker keeps a few-minute copy; `fresh` (coming into Luxury) reads anew.
export const getAnsweredLotOwners = ({ fresh = false } = {}) => fetch(`${API_BASE}/api/lot-finder/answered?${locq()}${fresh ? "&fresh=1" : ""}`).then(j);
// Matt's mark on an interested owner: { stage, price, followUpOn, note, street }. Only the keys sent change.
// A seller Matt adds by hand: { contactId } for someone in GHL, or { name, phone, address }; plus stage and note.
export const addSeller = (body) => post(`/api/lot-finder/sellers`, body);
export const markSeller = (contactId, patch) => post(`/api/lot-finder/sellers/${encodeURIComponent(contactId)}`, patch);
export const setLotOwnerStatus = (ownerKey, status) => post(`/api/lot-finder/owners/${encodeURIComponent(ownerKey)}/status`, { status });
export const suggestLotPocket = (address, radiusMiles) => post(`/api/lot-finder/suggest`, { address, radiusMiles });
// Starts the run and returns at once: a real run takes minutes and Render's
// proxy cuts a waiting request off. LotsTab polls getLotFinderJob for the result.
export const runLotFinder = ({ dryRun = true } = {}) => post(`/api/lot-finder/run`, { dryRun, wait: false });
export const getLotBuilders = ({ pocketId = "", limit = 500 } = {}) =>
  fetch(`${API_BASE}/api/lot-finder/builders?${locq()}${pocketId ? `&pocketId=${encodeURIComponent(pocketId)}` : ""}&limit=${limit}`).then(j);
// The Luxury page's hand-picked stages (shared/luxury-tracker.js): a seller's
// "Talk to them" / "Interested"…, a builder's "Sent a lot" / "Working a deal"….
export const getLuxuryTracker = (side = "") => fetch(`${API_BASE}/api/luxury/tracker?${locq()}${side ? `&side=${encodeURIComponent(side)}` : ""}`).then(j);
export const setLuxuryStage = ({ side, key, stage, note = "", label = {} }) => post(`/api/luxury/tracker`, { side, key, stage, note, label });

export const getMessagePreview = (show="",signal,offset=0,lane="all") =>
  fetch(`${API_BASE}/api/offers/automations/conversation?${locq()}&preview=1&show=${encodeURIComponent(show)}&offset=${offset}&lane=${encodeURIComponent(lane)}`,{signal,cache:"no-store"}).then(j);
