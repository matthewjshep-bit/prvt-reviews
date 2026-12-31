// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// slack-notify.js — what the app tells Slack, and where.
//
// Matt, 2026-10-24: one place he (and later a VA on acquisitions or
// dispositions) can watch the app work in real time — a house an agent
// raised, an underwrite running, a counter, a deal's buyers. The app is the
// source, not GHL: GHL's stages are a projection of the offers, so only the
// app can say why (the held reasons, their number against ours, which house).
//
// What a message carries, Matt's call the same day: the house, our number and
// theirs, the stage, the person's first name, a one-line summary, and links to
// the app and GHL. Never a phone, an email, a full name, or the words of a text.
//
// Pure: the setting (saved.slack, normalised here), which event goes to which
// channel, and the words. The runner is ghl-broker/slack-notify.js.

import { addressKey } from "./us-address.js";
import { pingWhy } from "./ghl-pings.js";
import { DRAFT_ONLY_RX, wePassReasonOf } from "./offer-status.js";
import { offerStage } from "./offer-stage.js";
import { houseKey, resolveHouse } from "./current-offer.js";
import { needsMattPassDue, needsMattPassAt } from "./needs-matt.js";
import { STANDING_EVENT, STANDING_LINE_ABOUT } from "./standing-lines.js";

export const SLACK_STREAMS = Object.freeze(["needsMatt", "acquisitions", "underwrites", "dispositions", "machine", "daily"]);
export const SLACK_STREAM_LABEL = Object.freeze({
  needsMatt: "Needs Matt", acquisitions: "Acquisitions", underwrites: "Underwrites",
  dispositions: "Dispositions", machine: "Machine", daily: "Daily",
});
// The channel each stream is meant for, for the setup screen.
export const SLACK_CHANNEL_HINT = Object.freeze({
  needsMatt: "#needs-matt", acquisitions: "#acquisitions", underwrites: "#underwrites",
  dispositions: "#dispositions", machine: "#machine", daily: "#daily",
});

const blankStreams = (v) => Object.fromEntries(SLACK_STREAMS.map((s) => [s, v]));

// Off until Matt has made the Slack app, pasted its token and a channel, and
// switched the stream on. The token itself is saved.slackBotToken, a secret.
export const SLACK_DEFAULTS = Object.freeze({
  enabled: false,
  channels: Object.freeze(blankStreams("")),
  streams: Object.freeze(blankStreams(false)),
  mattUserId: "",
  appUrl: "https://app.shepflips.com",
  // The app inside GHL (a custom menu link), for the posts about no one
  // person (the morning and evening reads). GHL can't hand a contact through
  // to the page it frames, so a post about a person opens the app itself on
  // that person instead (Matt, 2026-10-25: "launches to that specific item").
  appLink: "",
  morningHour: 7,
  eveningHour: 19,
});

/** slackChannelId(v) → a channel id ("C0123ABCD") from an id or a pasted channel link, or "". */
export function slackChannelId(v) {
  const s = String(v || "").trim();
  const m = /(?:^|[/=])([CGD][A-Z0-9]{6,})(?:[/?#&]|$)/i.exec(s);
  return m ? m[1].toUpperCase() : "";
}

/** slackUserId(v) → a member id ("U0123ABCD"), or "". */
export function slackUserId(v) {
  const s = String(v || "").trim().replace(/^<@|>$/g, "");
  return /^[UW][A-Z0-9]{6,}$/i.test(s) ? s.toUpperCase() : "";
}

/** normalizeSlack(v) → { enabled, channels, streams, mattUserId, appUrl, appLink, morningHour, eveningHour } */
export function normalizeSlack(v = {}) {
  const o = v && typeof v === "object" ? v : {};
  const d = SLACK_DEFAULTS;
  const hour = (x, def) => { const k = Math.round(Number(x)); return x == null || x === "" || !Number.isFinite(k) ? def : Math.min(23, Math.max(0, k)); };
  const ch = o.channels && typeof o.channels === "object" ? o.channels : {};
  const st = o.streams && typeof o.streams === "object" ? o.streams : {};
  const url = String(o.appUrl || "").trim().replace(/\/+$/, "");
  return {
    enabled: o.enabled === true,
    channels: Object.fromEntries(SLACK_STREAMS.map((s) => [s, slackChannelId(ch[s])])),
    streams: Object.fromEntries(SLACK_STREAMS.map((s) => [s, st[s] === true])),
    mattUserId: slackUserId(o.mattUserId),
    appUrl: /^https:\/\/[^\s/]+/.test(url) ? url : d.appUrl,
    appLink: /^https:\/\/[^\s<>|]+$/.test(String(o.appLink || "").trim()) ? String(o.appLink).trim() : "",
    morningHour: hour(o.morningHour, d.morningHour),
    eveningHour: hour(o.eveningHour, d.eveningHour),
  };
}

/** slackOn(cfg, token) → whether anything goes to Slack at all. */
export const slackOn = (cfg, token) => Boolean(cfg?.enabled && String(token || "").trim());

/** streamOn(cfg, stream) → that stream is switched on and has a channel. */
export const streamOn = (cfg, stream) => Boolean(cfg?.enabled && cfg?.streams?.[stream] && cfg?.channels?.[stream]);

/* ---------- which event goes where ---------- */

const n = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : null; };
const amountOf = (d = {}) => n(d.amount) ?? n(d.counterAmount) ?? n(d.cashAmount) ?? n(String(d.amountText || "").replace(/[^\d.]/g, ""));
const phraseOf = (ev) => String(ev?.data?.phrase || "").toLowerCase();
// A hot flag reaches the record as a deal-history note (routes/offers.js
// PATCH /:id/hot and raiseOfferHeat): "hot — close to a contract".
const isHotNote = (ev) => ev?.type === "note" && /^(flagged )?hot\b/.test(phraseOf(ev));

// Both draft holds start "ready for your comps" (shared/offer-status.js
// DRAFT_ONLY_HOLD / SKELETON_HOLD); events before data.draftOnly carry only that.
const isDraftOnlyHold = (d = {}) => d.draftOnly === true || (Array.isArray(d.held) && DRAFT_ONLY_RX.test(String(d.held[0] || "")));

// The day a reply came, on Matt's clock: the claim that keeps it to one ping a person a day.
const PACIFIC_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" });
const answeredClaim = (kind, ev = {}) => {
  const t = Date.parse(ev?.at || "");
  return ev?.contactId && Number.isFinite(t) ? `${kind}:${ev.contactId}:${PACIFIC_DAY.format(new Date(t))}` : null;
};

const DEAD = { offer_passed: "they passed", offer_we_passed: "we passed", offer_unavailable: "no longer available", offer_no_response: "no response", tier1_passed: "passed from Tier 1" };
const LOUD_STAGES = new Set(["closed", "fell_through"]);

/**
 * routeEvent(ev) → [{ stream, kind, thread, broadcast, update, replyOnly, opensOnly }]
 *
 * #acquisitions is the Tier 1 list (Matt, 2026-10-25: "acquisition should
 * just show tier 1s that have been flagged, not the whole conversations"):
 * a house reaching Tier 1 is the only post in the channel. What follows —
 * the offer, a counter, hot, agreed, contract, the underwrite, a pass —
 * replies quietly in that house's thread, and only once there is one.
 * A house an agent merely named isn't Tier 1 and isn't posted.
 *
 *   thread     "house" (the house's thread in that stream), "deal", "run"
 *              (one message per underwrite run, edited as it goes), or null
 *              (a post of its own)
 *   broadcast  a thread reply that also shows in the channel
 *   update     edit the run's message in place rather than post again
 *   replyOnly  only as a reply in a thread already there: nothing but
 *              Tier 1 opens a house in #acquisitions
 *   opensOnly  only when there's no thread yet: a house moved back into
 *              Tier 1 isn't posted twice
 *   statusOnly posts nothing; only the thread's status emoji is looked at again
 *   claim      (optional) the key the post is claimed by in place of the event's
 *              own, so several events make one post (an owner's texts in a day)
 *
 * Empty for anything Slack doesn't hear about.
 */
export function routeEvent(ev = {}) {
  const t = ev?.type;
  const d = ev?.data || {};
  const out = [];
  const base = { broadcast: false, update: false, replyOnly: false, opensOnly: false };
  const acq = (kind, o = {}) => out.push({ stream: "acquisitions", kind, thread: "house", ...base, ...o });
  const uw = (kind, o = {}) => out.push({ stream: "underwrites", kind, thread: "run", ...base, ...o });
  const dispo = (kind, o = {}) => out.push({ stream: "dispositions", kind, thread: "deal", ...base, ...o });
  const investor = ev?.party === "investor";

  const reply = { replyOnly: true };
  if (t === "tier1_added") acq("tier1", { opensOnly: true });
  else if (t === "ghl_stage_moved" && d.to === "Tier 1") acq("tier1", { opensOnly: true });
  else if (t === "offer_sent" && !investor) acq("offer_sent", reply);
  else if (t === "offer_revised" && !investor) acq("offer_revised", reply);
  else if (t === "offer_countered") acq("countered", reply);
  else if (t === "realm_yes") acq("realm_yes", reply);
  else if (isHotNote(ev)) acq("hot", reply);
  // Hot taken off posts nothing; the house's status emoji still follows it.
  else if (t === "note" && /^no longer hot\b/.test(phraseOf(ev))) acq("not_hot", { statusOnly: true });
  else if (t === "offer_accepted") acq("agreed", reply);
  else if (DEAD[t] && !investor) acq("dead", reply);
  else if (t === "deal_promoted") { acq("contract", reply); dispo("promoted", { thread: "deal" }); }
  else if (t === "deal_stage") dispo("stage", { broadcast: LOUD_STAGES.has(String(d.stage || "")) });
  else if (t === "investor_committed") dispo("committed", { broadcast: true });
  else if (t === "investor_evaluating") dispo("evaluating");
  else if (t === "investor_passed") dispo("buyer_passed");
  else if (t === "dataroom_viewed") dispo("viewed");
  else if (t === "call_booked" && investor) dispo("walkthrough");
  // They asked for a call or a walkthrough, or named a time (Matt,
  // 2026-11-10): the bot never books or promises one, so it's a ping to him
  // in Needs Matt, a post of its own (shared/call-words.js).
  else if (t === "call_wanted") out.push({ stream: "needsMatt", kind: "call_wanted", thread: null, ...base });
  // A lot owner (or a gatekeeper) the machine wrote to answered (2026-11-23):
  // Matt prices every lot and makes the call, and the Desk row this used to
  // make is gone. One ping a person a Pacific day, however many texts they send.
  else if (t === "lot_owner_replied") out.push({ stream: "needsMatt", kind: "owner_answered", thread: null, ...base, claim: answeredClaim("owner_answered", ev) });
  else if (t === "gatekeeper_replied") out.push({ stream: "needsMatt", kind: "gatekeeper_answered", thread: null, ...base, claim: answeredClaim("gatekeeper_answered", ev) });
  // Matt's standing answer went in place of the bot's draft (shared/standing-lines.js, 2026-12-31):
  // the question is answered once, and what it asks for (the proof of funds, the yes) is still his.
  else if (t === STANDING_EVENT) out.push({ stream: "needsMatt", kind: "standing_answer", thread: null, ...base });
  else if (t === "underwrite_started") uw("started");
  else if (t === "underwrite_done") { uw("done", { update: true }); acq("uw_done", { replyOnly: true }); }
  // A skeleton or draft-only run only made Matt a draft (Matt, 2026-10-25:
  // "we're doing the underwrites by hand"); it isn't a held underwrite.
  else if (t === "underwrite_held" && isDraftOnlyHold(d)) return out;
  else if (t === "underwrite_held") { uw("held", { update: true }); acq("uw_held", { replyOnly: true }); }
  else if (t === "underwrite_failed") { uw("failed", { update: true }); acq("uw_failed", { replyOnly: true }); }
  else if (t === "underwrite_dropped") uw("dropped", { thread: null });
  return out;
}

/** The event types the sweep reads (blast_sent is folded into one line per deal per run). */
export const SLACK_EVENT_TYPES = Object.freeze([
  "tier1_added", "ghl_stage_moved", "offer_sent", "offer_revised", "offer_countered", "realm_yes",
  "note", "offer_accepted", ...Object.keys(DEAD), "deal_promoted", "deal_stage", "investor_committed", "investor_evaluating",
  "investor_passed", "dataroom_viewed", "call_booked", "underwrite_started", "underwrite_done", "underwrite_held",
  "underwrite_failed", "underwrite_dropped", "blast_sent", "call_wanted", "lot_owner_replied", "gatekeeper_replied",
  STANDING_EVENT,
]);

/**
 * threadKeyFor(route, ev, ctx) → the key a thread is remembered by, or null.
 * A house's thread is per stream; a card move with no address rides on the
 * contact's live offer (ctx.address), else on the contact.
 */
export function threadKeyFor(route, ev = {}, ctx = {}) {
  if (!route?.thread) return null;
  if (route.thread === "run") return ev?.data?.jobId ? `run:${ev.data.jobId}` : null;
  if (route.thread === "deal") {
    const id = ev?.dealId || ev?.offerId || ctx.offerId;
    return id ? `deal:${id}` : null;
  }
  // House number + street (shared/current-offer.js houseKey): one house is
  // one thread whichever agent raises it. The runner also finds a thread by
  // a looser spelling ("3 Horizon Hill" / "3 Horizon Hill Ln").
  const house = houseKey(ev?.address || ctx.address || "");
  if (house) return `house:${route.stream}:${house}`;
  return ev?.contactId ? `contact:${route.stream}:${ev.contactId}` : null;
}

/** legacyThreadKey(route, ev, ctx) → the key a house's thread had before 2026-10-25 (the whole address). */
export function legacyThreadKey(route, ev = {}, ctx = {}) {
  const house = route?.thread === "house" ? addressKey(ev?.address || ctx.address || "") : "";
  return house ? `house:${route.stream}:${house}` : null;
}

/**
 * foldBlasts(events) → [{ offerId, address, count, at, contactIds }]
 * blast_sent is one row per buyer; Slack hears one line per deal.
 */
export function foldBlasts(events = []) {
  const by = new Map();
  for (const e of events || []) {
    if (e?.type !== "blast_sent") continue;
    const key = e.offerId || addressKey(e.address || "") || "unknown";
    const g = by.get(key) || { offerId: e.offerId || null, address: e.address || "", count: 0, at: e.at, ids: [] };
    g.count++;
    if (String(e.at) > String(g.at)) g.at = e.at;
    if (e.id) g.ids.push(e.id);
    by.set(key, g);
  }
  return [...by.values()];
}

/* ---------- the words ---------- */

const PHONE = /\+?\(?\d[\d\s().-]{8,}\d/g;
const EMAIL = /[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/gi;
const clip = (s, max) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

// A URL's query string (?key=value&…) is somebody's email or number when an
// error carries the lookup it made (GHL's do). Trailing punctuation stays.
const QUERY_STRING = /\?[\w.%-]+=[^\s"']*?(?=[:;,)]?(?:\s|$|["']))/g;

/**
 * scrubForSlack(s) → the text with any phone or email taken out, on one line.
 * A URL-encoded one (%40 for @, %2B for +) is decoded first and a query
 * string dropped, so it can't slip past (2026-11-09 audit).
 */
export const scrubForSlack = (s) => String(s || "")
  .replace(/%40/gi, "@").replace(/%2B/gi, "+").replace(QUERY_STRING, "")
  .replace(EMAIL, "[email]").replace(PHONE, "[phone]").replace(/\s+/g, " ").trim();

// Slack's mrkdwn: &, < and > are control characters.
const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** fullName(name) → a person's whole name on one line, or "" when it doesn't read as a name. */
export function fullName(name) {
  const t = String(name || "").replace(/\s+/g, " ").trim();
  if (!t || /[\d@]/.test(t)) return "";
  return clip(t, 60);
}

/** firstName(name) → the first word of a person's name, or "" when it doesn't read as a name. */
export function firstName(name) {
  const w = String(name || "").trim().split(/\s+/)[0] || "";
  if (!w || /[\d@]/.test(w) || w.length > 20) return "";
  return w;
}

/** money(v) → "$386,500", or "" without a number. */
export const money = (v) => { const x = n(v); return x == null ? "" : `$${Math.round(x).toLocaleString("en-US")}`; };

/** summaryLine(s) → a one-line summary fit for Slack: scrubbed, about 140 characters. */
export const summaryLine = (s) => clip(scrubForSlack(s), 140);

const street = (a) => String(a || "").split(",")[0].trim();

/**
 * slackLinks(ctx) → "<app|Open in app> · <ghl|Contact in GHL>" for the
 * context line. About a person, "Open in app" opens Offers with that
 * person's record open (OfferApp's ?contact= drawer). About no one, it's
 * `appLink` (the app inside GHL) when set, else `path` on the app itself.
 */
export function slackLinks({ appUrl = SLACK_DEFAULTS.appUrl, appLink = "", locationId = "", contactId = "", path = "", view = "" } = {}) {
  const out = [];
  const loc = locationId ? { location_id: locationId } : {};
  if (contactId) out.push(`<${appUrl}/?${new URLSearchParams({ view: "history", contact: contactId, ...loc })}|Open in app>`);
  else if (appLink && path) out.push(`<${appLink}|Open in app>`);
  else if (path) out.push(`<${appUrl}${path}?${new URLSearchParams({ ...(view ? { view } : {}), ...loc })}|Open in app>`);
  if (contactId && locationId) out.push(`<https://app.gohighlevel.com/v2/location/${encodeURIComponent(locationId)}/contacts/detail/${encodeURIComponent(contactId)}|Contact in GHL>`);
  return out.join(" · ");
}

const ICON = {
  tier1: ":large_green_circle:", offer_sent: ":outbox_tray:", offer_revised: ":pencil2:",
  countered: ":left_right_arrow:", realm_yes: ":ok_hand:", hot: ":fire:", agreed: ":handshake:", dead: ":white_circle:",
  contract: ":memo:", promoted: ":memo:", stage: ":arrow_forward:", committed: ":moneybag:", evaluating: ":eyes:",
  buyer_passed: ":white_circle:", viewed: ":open_file_folder:", walkthrough: ":calendar:", waves: ":mega:",
  started: ":hourglass_flowing_sand:", done: ":white_check_mark:", held: ":warning:", failed: ":x:", dropped: ":double_vertical_bar:",
  uw_done: ":white_check_mark:", uw_held: ":warning:", uw_failed: ":x:",
  call_wanted: ":telephone_receiver:", owner_answered: ":house:", gatekeeper_answered: ":telephone_receiver:",
};

const STAGE_SAY = { under_contract: "under contract", buyer_found: "buyer found", assigned: "assigned", closed: "closed", fell_through: "fell through" };

// The headline for one event: what happened, in a few words.
function headline(kind, ev, ctx) {
  const d = ev?.data || {};
  const who = ctx.firstName ? ` (${esc(ctx.firstName)})` : "";
  const house = `*${esc(street(ev?.address || ctx.address) || "a house")}*`;
  const ours = money(ctx.ours ?? d.cashAmount);
  const amount = money(amountOf(d));
  switch (kind) {
    case "tier1": return `${house} is Tier 1${who}`;
    case "tier1_also": return `${house}: also flagged by ${esc(ctx.fullName || ctx.firstName || "another agent")}`;
    case "offer_sent": return `Offer sent on ${house}${amount ? `: ${amount}` : ours ? `: ${ours}` : ""}`;
    case "offer_revised": return `Offer revised on ${house}${amount ? ` to ${amount}` : ""}`;
    case "countered": return `Counter on ${house}${amount ? `: ${amount}` : ""}${ours ? ` (ours ${ours})` : ""}${who}`;
    case "realm_yes": return `${house}: our number is in the realm${ours ? ` (${ours})` : ""}${who}`;
    case "hot": return `${house} is hot — close to a contract${ours ? ` at ${ours}` : ""}${who}`;
    case "agreed": return `Agreed on ${house}${amount ? ` at ${amount}` : ours ? ` at ${ours}` : ""}${who}`;
    case "dead": return `${house}: ${DEAD[ev?.type] || "closed out"}`;
    case "contract": return `${house} is under contract${n(d.contractPrice) ? ` at ${money(d.contractPrice)}` : ours ? ` at ${ours}` : ""}`;
    case "promoted": return `New deal: ${house}${n(d.contractPrice) ? ` — contract ${money(d.contractPrice)}` : ""}${n(d.assignmentFee) ? `, fee ${money(d.assignmentFee)}` : ""}${d.closingDate ? `, closing ${esc(String(d.closingDate).slice(0, 10))}` : ""}`;
    case "stage": return `${house}: ${esc(STAGE_SAY[d.stage] || String(d.stage || "stage changed").replace(/_/g, " "))}${d.reason ? ` — ${esc(clip(scrubForSlack(d.reason), 100))}` : ""}`;
    case "committed": return `Buyer committed on ${house}${who}`;
    case "evaluating": return `Buyer looking at ${house}${who}`;
    case "buyer_passed": return `Buyer passed on ${house}${who}`;
    case "viewed": return `Buyer opened the package for ${house}${who}`;
    case "walkthrough": return `Walkthrough booked on ${house}${who}`;
    case "started": return `Underwriting ${house}${who}…`;
    case "done": case "uw_done": return `Underwrite done on ${house}: ${money(d.cashAmount) || "no number"}${n(d.arv) ? ` · ARV ${money(d.arv)}` : ""}${n(d.repairs) ? ` · rehab ${money(d.repairs)}` : ""}`;
    case "held": case "uw_held": return `Underwrite held on ${house}${who}`;
    case "failed": case "uw_failed": return `Underwrite failed on ${house}${who}`;
    case "dropped": return `${house} left the underwrite queue without running`;
    default: return house;
  }
}

/**
 * renderEvent(route, ev, ctx) → { text, blocks }
 *
 *   ctx  { firstName, fullName, address, ours, summary, appUrl, appLink, locationId }
 *        — what the runner looked up; none of it is required.
 */
export function renderEvent(route, ev = {}, ctx = {}) {
  const kind = route?.kind || "";
  const d = ev?.data || {};
  if (kind === "tier1") return renderTier1(ev, ctx);
  if (kind === "call_wanted") return renderCallWanted(ev, ctx);
  if (kind === "owner_answered" || kind === "gatekeeper_answered") return renderAnswered(kind, ev, ctx);
  if (kind === "standing_answer") return renderStanding(ev, ctx);
  const head = `${ICON[kind] || ":small_blue_diamond:"} ${headline(kind, ev, ctx)}`;
  const lines = [head];
  if (kind === "held" || kind === "uw_held") {
    const why = (Array.isArray(d.held) ? d.held : []).map((h) => clip(scrubForSlack(h), 120)).filter(Boolean).slice(0, 4);
    if (why.length) lines.push(why.map((w) => `• ${esc(w)}`).join("\n"));
  }
  if ((kind === "failed" || kind === "uw_failed") && d.error) lines.push(`_${esc(clip(scrubForSlack(d.error), 140))}_`);
  if (kind === "dead" && d.note) lines.push(`_${esc(clip(scrubForSlack(d.note), 140))}_`);
  const summary = ctx.summary && SUMMARY_KINDS.has(kind) ? summaryLine(ctx.summary) : "";
  if (summary) lines.push(`> ${esc(summary)}`);
  const text = lines.join("\n");
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, contactId: ev?.contactId });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  return { text: clip(head.replace(/\*/g, ""), 150), blocks };
}
/**
 * renderTier1(ev, ctx) → the post that opens a house in #acquisitions, one
 * thing a line (Matt, 2026-10-25: "itemized out … and then the links
 * underneath"): the house, the agent's full name (Matt, the same day: "the
 * agent's full name not just Ann"), the full address, the description.
 * The description is the summary of what they said, else why the house is
 * Tier 1; scrubbed like every summary.
 */
export function renderTier1(ev = {}, ctx = {}) {
  const full = String(ev?.address || ctx.address || "").replace(/\s+/g, " ").trim();
  const desc = clip(scrubForSlack(ctx.summary || ev?.data?.why || ""), 300);
  const head = `${ICON.tier1} *Tier 1 flagged: ${esc(street(full) || "a house")}*`;
  const lines = [
    head,
    `*Agent:* ${esc(ctx.fullName || ctx.firstName) || "—"}`,
    `*Address:* ${esc(full) || "—"}`,
    `*Description:* ${esc(desc) || "—"}`,
  ];
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, contactId: ev?.contactId });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  const who = ctx.firstName ? ` (${ctx.firstName})` : "";
  return { text: clip(`Tier 1 flagged: ${street(full) || "a house"}${who}`, 150), blocks };
}

/**
 * renderCallWanted(ev, ctx) → the Needs Matt ping when someone asks for a call
 * or a walkthrough, or names a time (Matt, 2026-11-10: the bot never books or
 * promises one; he decides whether and when). Their first name, the house,
 * the time they named (shared/call-words.js namedTime: the time words only),
 * and @Matt. Never a phone, an email or what they wrote.
 */
export function renderCallWanted(ev = {}, ctx = {}) {
  const d = ev?.data || {};
  const at = ctx.mattUserId ? `<@${ctx.mattUserId}> ` : "";
  const who = ctx.firstName || (ev?.party === "investor" ? "A buyer" : "An agent");
  const where = street(ev?.address || ctx.address);
  const when = clip(scrubForSlack(d.when || ""), 40);
  const walk = d.wants === "walkthrough";
  const buy = d.wants === "buy";
  const house = where ? `*${esc(where)}*` : "the house";
  const what = buy ? `wants to buy ${house}` : walk ? `wants to see ${house}` : `wants a call${where ? ` about *${esc(where)}*` : ""}`;
  const said = when ? ` They named ${esc(when)}.` : "";
  const how = d.voicemail ? " (a voicemail)" : "";
  const tail = buy ? " Nothing was agreed; the price and the paper are yours."
    : walk ? " Nothing was booked; the time is yours to set." : " The bot didn't book or promise one: call when you choose, or text.";
  // A buyer's yes or walk ask (the 2026-11-23 buyer audit, dispo-4): call now.
  const now = d.callNow ? "Call now: " : "";
  const text = `${ICON.call_wanted} ${at}${now}${esc(who)}${how} ${what}.${said}${tail}`;
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, contactId: ev?.contactId });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  const plain = `${d.callNow ? "Call now: " : ""}${who} ${buy ? `wants to buy ${where || "the house"}` : walk ? `wants to see ${where || "the house"}` : `wants a call${where ? ` about ${where}` : ""}`}${when ? ` (${when})` : ""}`;
  return { text: clip(plain, 150), blocks };
}

/**
 * renderAnswered(kind, ev, ctx) → the Needs Matt ping when a lot owner or a
 * gatekeeper the machine wrote to answers: their first name, the street, and
 * @Matt. Never a phone, an email or what they wrote.
 */
export function renderAnswered(kind, ev = {}, ctx = {}) {
  const at = ctx.mattUserId ? `<@${ctx.mattUserId}> ` : "";
  const owner = kind === "owner_answered";
  const where = street(ev?.address || (owner ? ctx.address : ""));
  const name = ctx.firstName || "";
  const who = owner
    ? (name ? `${esc(name)}${where ? `, the owner of *${esc(where)}*,` : " (a lot owner)"}` : where ? `The owner of *${esc(where)}*` : "A lot owner")
    : `${name ? `${esc(name)} (a gatekeeper the machine wrote to)` : "A gatekeeper the machine wrote to"}`;
  const text = `${ICON[kind]} ${at}${who} answered — call.`;
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, contactId: ev?.contactId });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  const plain = `${name || (owner ? "A lot owner" : "A gatekeeper")}${where ? ` (${where})` : ""} answered — call`;
  return { text: clip(plain, 150), blocks };
}

/**
 * renderStanding(ev, ctx) → the Needs Matt ping when his standing answer went: their first name,
 * what they asked about, the street, and @Matt. Never a phone, an email or what anyone wrote.
 */
export function renderStanding(ev = {}, ctx = {}) {
  const at = ctx.mattUserId ? `<@${ctx.mattUserId}> ` : "";
  const about = STANDING_LINE_ABOUT[ev?.data?.key] || "something that's yours";
  const where = street(ev?.address || ctx.address || "");
  const who = ctx.firstName ? esc(ctx.firstName) : "An agent";
  const text = `:speech_balloon: ${at}${who} asked about ${about}${where ? ` on *${esc(where)}*` : ""}. Your standing answer went; the rest is yours.`;
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, contactId: ev?.contactId });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  return { text: clip(`${ctx.firstName || "An agent"} asked about ${about}${where ? ` on ${where}` : ""}: your standing answer went`, 150), blocks };
}

// Where the one-line summary of what they said earns its place.
const SUMMARY_KINDS = new Set(["tier1", "countered", "realm_yes", "hot", "agreed", "committed", "evaluating", "buyer_passed", "promoted"]);

/** renderBlasts(group, ctx) → one line for a wave of buyer texts on one deal. */
export function renderBlasts(g = {}, ctx = {}) {
  const head = `${ICON.waves} Deal sent to ${g.count} buyer${g.count === 1 ? "" : "s"}: *${esc(street(g.address) || "a deal")}*`;
  return { text: clip(head.replace(/\*/g, ""), 150), blocks: [{ type: "section", text: { type: "mrkdwn", text: head } }] };
}

/** renderPing(reason, ctx) → a needs-Matt post: what it is, where to do it, @Matt. */
export function renderPing(r = {}, ctx = {}) {
  const at = ctx.mattUserId ? `<@${ctx.mattUserId}> ` : "";
  const why = esc(clip(scrubForSlack(pingWhy(r)), 280));
  const house = r.address ? ` — *${esc(street(r.address))}*` : "";
  const text = `:rotating_light: ${at}${why}${house}`;
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, contactId: r.contactId });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  return { text: clip(`Needs you: ${pingWhy(r)}`, 150), blocks };
}

const NEED_ICON = { yes: ":handshake:", paper: ":memo:", price: ":moneybag:" };

/**
 * renderNeed(need, ctx) → a needs-Matt post for one thing on GHL's Needs Matt
 * list (ghl-broker/needs-matt.js's cursor): its why, already in the app's
 * words ("They agreed on 1010 Bellevue Way at 410k: approve the number…").
 */
export function renderNeed(v = {}, ctx = {}) {
  const at = ctx.mattUserId ? `<@${ctx.mattUserId}> ` : "";
  const why = clip(scrubForSlack(v.why || "Something only you can do"), 280);
  const text = `${NEED_ICON[v.kind] || ":rotating_light:"} ${at}${esc(why)}`;
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, contactId: v.contactId });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  return { text: clip(`Needs you: ${why}`, 150), blocks };
}

/* ---------- status: one emoji per house and per deal ---------- */

// Matt, 2026-10-25: "Slack to be a living record of what's been done" — glance
// at #acquisitions and see what happened to each house. The app keeps one
// status emoji (a reaction) and a Status line on the post that opened the
// thread, and moves them when the offer moves. Reactions people add are
// theirs and are never touched.

const cap1 = (s) => String(s || "").replace(/^./, (c) => c.toUpperCase());

/**
 * acquisitionStatus(offer) → { key, emoji, label } | null — a Tier 1 house's
 * status; null while it's still waiting on us (a draft).
 */
export function acquisitionStatus(o) {
  if (!o) return null;
  const s = offerStage(o);
  if (s.sub === "accepted") return { key: "good", emoji: "white_check_mark", label: o.deal ? (o.deal.stage === "closed" ? "Closed" : "Under contract") : "Agreed" };
  if (s.sub === "passed") {
    const why = wePassReasonOf(o);
    return { key: "passed", emoji: "x", label: `${cap1(s.why)}${why ? ` — ${why.label.toLowerCase()}` : ""}` };
  }
  if (s.sub === "hot") return { key: "hot", emoji: "fire", label: "Hot — close to a contract" };
  if (s.sub === "countered") return { key: "countered", emoji: "left_right_arrow", label: "They countered" };
  if (s.stage === "sent") return { key: "sent", emoji: "outbox_tray", label: `Offer sent${money(o.cashAmount) ? ` — ${money(o.cashAmount)}` : ""}` };
  return null;
}

/**
 * dispositionStatus(offer) → { key, emoji, label } | null — a deal's status
 * with its buyers. A buyer counts as looking once they showed interest (a
 * pre-sale pitch alone doesn't).
 */
export function dispositionStatus(o) {
  const d = o?.deal;
  if (!d) return null;
  if (d.stage === "closed") return { key: "closed", emoji: "trophy", label: "Closed" };
  if (d.stage === "fell_through") return { key: "fell", emoji: "x", label: "Fell through" };
  if (d.stage === "assigned") return { key: "assigned", emoji: "memo", label: "Assigned" };
  const inv = (d.investors || []).filter(Boolean);
  if (d.stage === "buyer_found" || inv.some((i) => i.status === "committed")) return { key: "committed", emoji: "handshake", label: "Buyer committed" };
  const looking = inv.filter((i) => i.status === "evaluating" && i.source !== "presell").length;
  if (looking) return { key: "looking", emoji: "eyes", label: `${looking} buyer${looking === 1 ? "" : "s"} looking` };
  if ((d.blasts || []).length) return { key: "marketing", emoji: "mega", label: "Sent to buyers" };
  return null;
}

const STATUS_RANK = { good: 6, hot: 5, countered: 4, sent: 3, passed: 2 };

/**
 * houseStatus(offers) → { key, emoji, label, offer } | null — a house's
 * status across every agent who has an offer on it: each agent's current
 * offer (shared/current-offer.js resolveHouse), the furthest along wins. One
 * agent passing doesn't close a house another agent is hot on.
 */
export function houseStatus(offers = []) {
  const byContact = new Map();
  for (const o of offers || []) {
    if (!o) continue;
    const k = o.contactId || "";
    if (!byContact.has(k)) byContact.set(k, []);
    byContact.get(k).push(o);
  }
  let best = null;
  for (const rows of byContact.values()) {
    const current = resolveHouse(rows).current;
    const st = acquisitionStatus(current);
    if (st && (!best || STATUS_RANK[st.key] > STATUS_RANK[best.key])) best = { ...st, offer: current };
  }
  return best;
}

const STATUS_RX = /^\*Status:\*/;

/**
 * withStatus(blocks, status, at) → the opening post's blocks with its Status
 * line (second line of the first section) set, replaced, or taken out.
 */
export function withStatus(blocks = [], status = null, at = null) {
  const day = at ? new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" }) : "";
  const line = status ? `*Status:* :${status.emoji}: ${esc(status.label)}${day ? ` (${day})` : ""}` : null;
  let done = false;
  return (blocks || []).map((b) => {
    if (done || b?.type !== "section" || typeof b.text?.text !== "string") return b;
    done = true;
    const lines = b.text.text.split("\n").filter((l) => !STATUS_RX.test(l));
    if (line) lines.splice(1, 0, line);
    return { ...b, text: { ...b.text, text: lines.join("\n") } };
  });
}

/** slackClaimKey(kind, id) → the cursor's key for one thing told once. */
export const slackClaimKey = (kind, id) => `${kind}:${id}`;

/* ---------- the machine and the day ---------- */

// @Matt on a failure that stops the business (shared/machine-health.js,
// 2026-11-23 audit AH-6): `ctx.mention` and his Slack id.
const mentionOf = (ctx = {}) => (ctx.mention && ctx.mattUserId ? `<@${ctx.mattUserId}> ` : "");

/**
 * renderError(e, ctx) → a new kind of app error, or one back after quiet days
 * (reopenedAt), once each; or, with ctx.stillFailing, a business-stopping one
 * still happening today.
 */
export function renderError(e = {}, ctx = {}) {
  const what = ctx.stillFailing ? "Still failing in" : e.reopenedAt ? "Error back in" : "New error in";
  const head = `:red_circle: ${mentionOf(ctx)}${what} *${esc(e.area || "the app")}*${Number(e.count) > 1 ? ` (×${e.count})` : ""}`;
  const text = `${head}\n_${esc(clip(scrubForSlack(e.message), 200))}_`;
  return { text: clip(head.replace(/\*/g, ""), 150), blocks: [{ type: "section", text: { type: "mrkdwn", text } }] };
}

/** renderJobFailed(job, ctx) → a scheduled job whose last run failed (shared/line.js lineJobs row). */
export function renderJobFailed(j = {}, ctx = {}) {
  const head = `:warning: ${mentionOf(ctx)}*${esc(j.label || j.name)}* failed its last run${Number(j.tries) > 1 ? ` (try ${j.tries})` : ""}`;
  const text = j.error ? `${head}\n_${esc(clip(scrubForSlack(j.error), 200))}_` : head;
  return { text: clip(head.replace(/\*/g, ""), 150), blocks: [{ type: "section", text: { type: "mrkdwn", text } }] };
}

const EVERY_LABEL = { tick: "every 15 minutes", day: "once a day", workday: "every workday" };

/** renderJobLate(job, ctx) → a switched-on job that has stopped running (shared/line.js lineJobs row, late). */
export function renderJobLate(j = {}, ctx = {}) {
  const ago = j.hoursAgo != null ? ` in ${j.hoursAgo}h` : "";
  const every = j.everyMs ? `every ${Math.round(j.everyMs / 3600000)} hours` : EVERY_LABEL[j.every];
  const head = `:hourglass_flowing_sand: ${mentionOf(ctx)}*${esc(j.label || j.name)}* hasn't run${ago}${every ? ` (it runs ${every})` : ""}`;
  return { text: clip(head.replace(/\*/g, ""), 150), blocks: [{ type: "section", text: { type: "mrkdwn", text: head } }] };
}

/**
 * renderKeyTrouble(t, ctx) → a paid key its provider rejects, or Apify's
 * month near its limit (shared/machine-health.js keyTroubles), @Matt: told
 * the first day and every day it lasts.
 */
export function renderKeyTrouble(t = {}, ctx = {}) {
  const icon = t.kind === "usage" ? ":chart_with_upwards_trend:" : ":key:";
  const text = `${icon} ${ctx.mattUserId ? `<@${ctx.mattUserId}> ` : ""}${esc(clip(String(t.text || ""), 300))}`;
  return { text: clip(String(t.text || ""), 150), blocks: [{ type: "section", text: { type: "mrkdwn", text } }] };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const cents = (n) => `$${(Number(n) || 0).toFixed(2)}`;

/** spendLine(s) → the morning's AI spend line, from ai-spend.js yesterdaySpend. */
function spendLine(s = {}) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(s.day || "")) ? new Date(`${s.day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "yesterday";
  const top = (s.top || []).filter((f) => f?.feature).map((f) => `${esc(f.feature)} ${cents(f.usd)}`).join(", ");
  return `AI spend ${day}: *${cents(s.usd)}* over ${plural(Number(s.calls) || 0, "call", "calls")}${top ? ` (${top})` : ""}`
    + (Number(s.unpriced) > 0 ? `; ${plural(Number(s.unpriced), "call", "calls")} on a model with no price` : "");
}

/**
 * leakLine(leaks, now) → "Leaks last night: N (…)" from the nightly audit's
 * leakSummary (ghl-broker/line.js) and when it finished; null when the last
 * audit is more than a day and a bit old.
 */
function leakLine(l = {}, now = Date.now()) {
  const done = Date.parse(l.finishedAt || "");
  if (!Number.isFinite(done) || now - done > 30 * 3600000 || l.total == null) return null;
  const parts = [
    l.offersNothing ? plural(l.offersNothing, "offer with nothing coming", "offers with nothing coming") : "",
    l.offersMissed ? plural(l.offersMissed, "missed clock", "missed clocks") : "",
    l.agentsOff ? plural(l.agentsOff, "agent due while their check-in is off", "agents due while their check-in is off") : "",
    l.buyersOff ? plural(l.buyersOff, "buyer due while their check-in is off", "buyers due while their check-in is off") : "",
    l.deals ? plural(l.deals, "deal not moving", "deals not moving") : "",
  ].filter(Boolean);
  return `:droplet: Leaks ${now - done < 6 * 3600000 ? "tonight" : "last night"}: *${Number(l.total) || 0}*${parts.length ? ` (${parts.join(", ")})` : ""}`;
}

/**
 * morningCounts(events, { since, until }) → yesterday in numbers, from the
 * contact_events window. Counts only — the people are in the threads.
 */
export function morningCounts(events = [], { since = null, until = null } = {}) {
  const c = { tier1: 0, housesNamed: 0, offersSent: 0, counters: 0, agreed: 0, hot: 0, underwritesDone: 0, underwritesHeld: 0, underwritesFailed: 0, deals: 0, buyerTexts: 0, buyersCommitted: 0, replies: 0 };
  const inWin = (at) => (!since || String(at) >= since) && (!until || String(at) < until);
  const tier1 = new Set();
  for (const e of events || []) {
    if (!e || !inWin(e.at)) continue;
    const t = e.type;
    if (t === "tier1_added" || (t === "ghl_stage_moved" && e.data?.to === "Tier 1")) tier1.add(e.contactId);
    else if (t === "house_mentioned" && e.party !== "investor") c.housesNamed++;
    else if (t === "offer_sent" && e.party !== "investor") c.offersSent++;
    else if (t === "offer_countered") c.counters++;
    else if (t === "offer_accepted") c.agreed++;
    else if (isHotNote(e)) c.hot++;
    else if (t === "underwrite_done") c.underwritesDone++;
    else if (t === "underwrite_held") c.underwritesHeld++;
    else if (t === "underwrite_failed") c.underwritesFailed++;
    else if (t === "deal_promoted") c.deals++;
    else if (t === "blast_sent") c.buyerTexts++;
    else if (t === "investor_committed") c.buyersCommitted++;
    else if (t === "text_summary" && e.data?.inbound) c.replies++;
    // Someone an agent pointed us to for a house (2026-11-09): whose referral,
    // who they named and where, first names only and never a phone.
    else if (t === "referral_mentioned") {
      const d = e.data || {};
      (c.referrals ||= []).push({ agentFirst: firstName(d.agentFirst), named: firstName(d.name) || (d.relation ? `their ${clip(d.relation, 20)}` : "someone"),
        brokerage: clip(scrubForSlack(d.brokerage), 40) });
    }
  }
  c.tier1 = tier1.size;
  return c;
}
export const MORNING_EVENT_TYPES = Object.freeze([
  "tier1_added", "ghl_stage_moved", "house_mentioned", "offer_sent", "offer_countered", "offer_accepted", "note",
  "underwrite_done", "underwrite_held", "underwrite_failed", "deal_promoted", "blast_sent", "investor_committed", "text_summary",
  "referral_mentioned",
]);

/**
 * passesToday(needs, { now, withinHours, offDays }) → [{ contactId, offerId, landedAt, passAt }], soonest first
 *
 * The Needs Matt price cards (the runner's cursor, ghl-broker/needs-matt.js)
 * that pass PASS_AFTER_HOURS working hours after they landed within the next
 * `withinHours`, or are already due and go on the next tick. Only a card the
 * runner can mark (one with an offer); a yes or paper is never passed by the
 * machine, and since 2026-11-10 neither is a house the engine priced.
 */
export function passesToday(needs = {}, { now = Date.now(), withinHours = 24, offDays = null } = {}) {
  const out = [];
  for (const [contactId, v] of Object.entries(needs || {})) {
    // The runner's own test (needsMattPassDue), asked of the end of the window.
    if (!needsMattPassDue(v, now + withinHours * 3600000, { offDays })) continue;
    out.push({ contactId, offerId: v.offerId, landedAt: v.landedAt, passAt: needsMattPassAt(v, { offDays }) });
  }
  return out.sort((a, b) => a.passAt.localeCompare(b.passAt));
}

/** renderMorning(counts, ctx) → yesterday in numbers, for #daily. */
export function renderMorning(c = {}, ctx = {}) {
  const row = (label, v) => `${label}: *${Number(v) || 0}*`;
  const lines = [
    `:sunrise: *Yesterday${ctx.dayLabel ? `, ${esc(ctx.dayLabel)}` : ""}*`,
    [row("Replies", c.replies), row("Houses named", c.housesNamed), row("New Tier 1", c.tier1)].join(" · "),
    [row("Underwrites", c.underwritesDone), row("held", c.underwritesHeld), row("failed", c.underwritesFailed)].join(" · "),
    [row("Offers sent", c.offersSent), row("Counters", c.counters), row("Hot", c.hot), row("Agreed", c.agreed)].join(" · "),
    [row("New deals", c.deals), row("Buyer texts", c.buyerTexts), row("Buyers committed", c.buyersCommitted)].join(" · "),
  ];
  // Houses the clock passes today unless Matt prices them (2026-11-09 audit): three working days
  // on Needs Matt with no number of his. A house the engine priced at grade A or B never passes
  // (2026-11-10); a grade-C one does, shown with the engine's number and grade. Streets only.
  if (c.passesToday?.count) {
    const shown = (c.passesToday.houses || []).slice(0, 5)
      .map((h) => `${esc(street(h.street || h.address) || "a house")}${money(h.engine) ? ` (engine ${money(h.engine)}, grade ${esc(h.grade || "C")})` : ""}`);
    lines.push(`:hourglass_flowing_sand: Passes today unless you price it (three working days, no grade-A or -B engine number): *${c.passesToday.count}*${shown.length ? ` — ${shown.join(", ")}${c.passesToday.count > shown.length ? ", …" : ""}` : ""}`);
  }
  // The calls we owe this morning (the pipeline's call_owed rows: a call we
  // said we'd make, a booked call nobody made), 2026-11-09.
  if (Number(c.callsOwed) > 0) lines.push(`:telephone_receiver: ${row("Calls we owe", c.callsOwed)}`);
  // What the AI cost the day before (ghl-broker/ai-spend.js yesterdaySpend).
  if (c.aiSpend) lines.push(spendLine(c.aiSpend));
  // Referrals to reach (2026-11-09): someone an agent named for a house. The
  // bot never contacts them; Matt does, mentioning the agent. First names
  // and the brokerage, never a phone or an email.
  if (c.referrals?.length) {
    const shown = c.referrals.slice(0, 3).map((r) => `${esc(clip(scrubForSlack(r.named), 30) || "someone")}` +
      `${r.brokerage ? ` at ${esc(clip(scrubForSlack(r.brokerage), 40))}` : ""} (from ${esc(clip(scrubForSlack(r.agentFirst), 20) || "an agent")})`);
    lines.push(`:handshake: Referrals to reach: *${c.referrals.length}* — ${shown.join(", ")}${c.referrals.length > shown.length ? ", …" : ""}`);
  }
  // Offers, the page the day is worked from (Reports → Activity was retired
  // 2026-11-23; its old link landed on Flow).
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, path: "/", view: "history" });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  return { text: `Yesterday: ${c.offersSent || 0} offers sent, ${c.tier1 || 0} new Tier 1, ${c.deals || 0} new deals`, blocks };
}

/**
 * renderEvening(digest, { jobs, errors, leaks, passedUnpriced }, ctx) → tonight's loose ends for #daily.
 *   digest          shared/digest.js buildDigest
 *   jobs            shared/line.js lineJobs rows (failed and late ones are listed)
 *   errors          shared/line.js errorsByArea rows
 *   leaks           the nightly audit's leakSummary, with its finishedAt
 *   passedUnpriced  offers the 72-hour clock passed with no price today ({ address })
 *   ctx.now         for how old the audit's count is
 */
export function renderEvening(digest = {}, { jobs = [], errors = [], leaks = null, passedUnpriced = [] } = {}, ctx = {}) {
  const lines = [":crescent_moon: *Tonight's loose ends*"];
  for (const s of digest.sections || []) {
    const items = s.items || [];
    if (!items.length) continue;
    const houses = items.slice(0, 5).map((i) => esc(street(i.address || i.propertyAddress || "") || "a house")).join(", ");
    lines.push(`• ${esc(s.label)}: *${items.length}*${houses ? ` — ${houses}${items.length > 5 ? ", …" : ""}` : ""}`);
  }
  if (lines.length === 1) lines.push("Nothing open.");
  const failed = (jobs || []).filter((j) => j?.failed);
  const errs = (errors || []).slice(0, 3);
  if (failed.length || errs.length) {
    lines.push(`:gear: Machine: ${[
      failed.length ? `${failed.length} job${failed.length === 1 ? "" : "s"} failed (${failed.map((j) => esc(j.label)).join(", ")})` : "",
      errs.length ? `errors in ${errs.map((e) => `${esc(e.area)} ×${e.count}`).join(", ")}` : "",
    ].filter(Boolean).join("; ")}`);
  }
  // 2026-11-09: a switched-on job that stopped running, beside the failed ones.
  const late = (jobs || []).filter((j) => j?.late && !j.failed);
  if (late.length) lines.push(`:hourglass_flowing_sand: Late: ${late.map((j) => `${esc(j.label || j.name)}${j.hoursAgo != null ? ` (last ran ${j.hoursAgo}h ago)` : ""}`).join(", ")}`);
  // The nightly audit's leak count (the Line's own arithmetic).
  const leak = leaks ? leakLine(leaks, ctx.now ?? Date.now()) : null;
  if (leak) lines.push(leak);
  // Houses the 72-hour Needs Matt clock passed with no price today.
  const passed = passedUnpriced || [];
  if (passed.length) lines.push(`• Passed unpriced today: *${passed.length}* — ${passed.slice(0, 5).map((o) => esc(street(o.address) || "a house")).join(", ")}${passed.length > 5 ? ", …" : ""}`);
  // Offers, the page the day is worked from (Reports → Activity was retired
  // 2026-11-23; its old link landed on Flow).
  const link = slackLinks({ appUrl: ctx.appUrl, appLink: ctx.appLink, locationId: ctx.locationId, path: "/", view: "history" });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } }];
  if (link) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: link }] });
  const open = (digest.sections || []).reduce((a, s) => a + (s.items?.length || 0), 0);
  return { text: `Tonight: ${open} loose end${open === 1 ? "" : "s"}`, blocks };
}
