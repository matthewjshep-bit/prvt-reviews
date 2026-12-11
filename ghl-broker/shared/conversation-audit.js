// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// conversation-audit.js — the day's threads, checked one by one at dusk.
//
// Fifteen ticks push pieces of the loop (ladders, promises, check-ins,
// chases, price watch, the offer-send retry). None of them stands back at
// the end of the day and asks, per conversation: did we answer? do we owe
// them something, and is it on a clock? is the deal state consistent, and
// is the next move queued? On 2026-09-16 three threads had gone quiet for
// three different reasons — a burst superseded the only reply (Colin Foote),
// a held draft nobody clocked (Thomas Rinow), a reply job that hung (Angela
// Jaeger) — and every one was invisible until Matt asked.
//
// Pure. Rows in, findings out; `now` is injected. Nothing here texts —
// each finding names the ONE existing mechanism that answers it (or none,
// and then it is Matt's), and the broker's runner claims and starts it. The
// file to read to know what the nightly sweep would and wouldn't do.

import { OPEN_STATUSES, DEAD_STATUSES, effectiveStatus, dealIsOver } from "./offer-status.js";
import { currentOffers, currentOfferFor, walkedAwayFrom } from "./current-offer.js";
import { unansweredCheckIn, nextMorning, leadIsTheNet } from "./follow-up.js";
import { NEVER_AUTO } from "./conversation-ai.js";
import { botHold, holdLine } from "./bot-hold.js";
import { callEventConnected } from "./talked-to.js";
import { isAutoReply } from "./brush-offs.js";
import { deliveryFailed, classifyFailure, failureWords } from "./delivery.js";

// What the audit may not do for someone you stopped the bot on
// (shared/bot-hold.js): send, release, re-quote, queue a letter, or set a
// clock that texts them later. A redraft still runs — the draft waits.
const STOPPED_REFUSES = new Set(["release", "book_checkin", "queue_offer_send", "requote", "nudge_counter", "nudge_offer"]);

export const AUDIT_WINDOW_HOURS = 24;
export const HELD_AGING_HOURS = 24;
export const COUNTER_STALL_HOURS = 48;
export const PROMISE_RETEXT_HOURS = 24;
export const FLOAT_STALL_DAYS = 3;
export const OFFER_QUIET_DAYS = 3;
export const CHASE_LAST_STEP = 5;
export const FOLLOW_UP_STALE_MS = 20 * 3600 * 1000;
export const MAX_REDRAFTS = 20;
export const RELEASE_MAX_AGE_HOURS = 72;   // a held reply older than this is stale, not sendable
export const REALM_SEND_GRACE_HOURS = 24; // a send just before the realm-yes stamp is the send it answered

// The audit's vocabulary, in the order Today shows it.
export const AUDIT_KINDS = [
  { key: "unanswered_inbound",   label: "Texts we never answered",                     severity: "now" },
  { key: "realm_yes_no_offer",   label: "They said the number works — no offer went",   severity: "now" },
  { key: "promise_open_overdue", label: "Still owed a number",                          severity: "now" },
  { key: "counter_stalled",      label: "Counters nobody moved on",                     severity: "soon" },
  { key: "send_gave_up",         label: "Offers that couldn't send themselves",         severity: "soon" },
  { key: "float_unanswered",     label: "Floated, never heard back",                    severity: "soon" },
  { key: "offer_no_followup",    label: "Offers with no follow-up clock",               severity: "soon" },
  { key: "held_aging",           label: "Held over a day",                              severity: "soon" },
  { key: "chase_exhausted",      label: "Ran out of asks",                              severity: "fyi" },
  { key: "quiet_hold",           label: "Held replies with nothing to say, closed",     severity: "fyi" },
  // Held underwrites (shared/held-underwrites.js) — ridden by the same run.
  { key: "held_rerun",           label: "Held underwrites re-run on the agent's numbers", severity: "soon" },
  { key: "held_ask",             label: "Held underwrites — asked the agent for their read", severity: "soon" },
  { key: "held_yours",           label: "Held underwrites that need you",               severity: "soon" },
  { key: "held_call",            label: "Held underwrites — asked, answered without a number", severity: "soon" },
  { key: "held_waiting",         label: "Held underwrites — asked, passes in a week without a number", severity: "fyi" },
  { key: "held_over",            label: "Held drafts the conversation closed",          severity: "fyi" },
  { key: "held_junk",            label: "Held drafts with nothing to review",           severity: "fyi" },
  // A priced number that never went out, closed ten days on (shared/stale-unsent.js).
  { key: "stale_unsent",         label: "Numbers we never sent, closed out",            severity: "fyi" },
];
// A finding's action that ends in a text, a run, or a queued send.
export const QUEUED_ACTIONS = new Set(["redraft", "run_follow_up_sweep", "queue_offer_send", "requote", "release", "nudge_counter", "nudge_offer", "ask_take", "rerun_held"]);
export const AUDIT_ACTION_KINDS = [{ key: "audit_owed", label: "From last night" }];
export const AUDIT_EVENT_TYPES = [
  "text_summary", "call_summary", "promise_owed", "promise_kept", "checkin_requested", "checkin_sent",
  "address_pending", "address_pending_closed", "address_chase_sent", "subject_property_set",
  "follow_up_sent", "offer_sent", "agent_estimate", "unsubscribed", "audit_action", "audit_outcome", "reply_held",
  "drive_stopped", "drive_resumed", "hand_reply",
  // The reply agent read their text and had nothing to say (a laugh, a
  // goodbye): answered, as far as the audit goes. Intent only, no words.
  "reply_not_needed",
];

// How many nights the audit will try to draft an answer to one text before it
// is Matt's. One try used to be it: Melissa Willet's closing-costs question
// (2026-09-21) hit the per-contact cap, the one retry hit the same cap the
// same day, and the next night said "nothing came of it" and stopped.
export const MAX_REDRAFT_TRIES = 3;
// How long a tried-and-unanswered text stays on the audit's list.
export const REDRAFT_FOLLOW_DAYS = 3;
// A claim younger than this is tonight's (the daytime pass, a second run):
// still in hand, not retried.
export const REDRAFT_RETRY_AFTER_MS = 20 * 3600000;

// A text that closes the thread rather than asking anything: "Ok thank you",
// "Sound good.", "Will do, thank you", "Thanks!". Five of last night's seven
// "nothing came of it" rows (2026-09-22) were these or tapbacks. Short and
// made only of those words; "Thanks, what about the roof?" is not one.
// 2026-09-30 adds the goodbyes that sat on Today as "texts we never
// answered": "Sounds good! Thank you for reaching out, have a good weekend!",
// "Sounds great man! I will do that", "Please do!", "🙏🏻" (a skin tone).
const CLOSER_WORDS = "thank you for reaching out|thanks for reaching out|for reaching out|i will do that|i'?ll do that|will do that|please do|appreciate (?:it|you|that)|you bet|for sure|absolutely|definitely|of course|" +
  "ok|okay|k|kk|sounds? good|sounds? great|good|great|perfect|awesome|cool|nice|got it|will do|noted|thanks?|thank you|thx|ty|no problem|np|you too|same to you|have a (?:good|great|nice) (?:one|day|night|weekend|evening)|talk soon|later|sure|yes|yep|yup|👍|🙏|❤️|" +
  // "Yeah for sure. Thanks." and a laugh (2026-10-02).
  "yeah|yea|ya|lol|ha(?:ha)+|😂|🤣|😅|" +
  // 2026-10-04: "Gotcha", "I'll keep you in mind!", "Sorry! Will do!" sat on
  // the Desk as texts we never answered.
  "gotcha|gotchu|got you|(?:i'?ll |i will |will )?keep you (?:in mind|posted)|sorry|no worries|all good|sounds like a plan|roger|😊|🙂|😁|😆|🙌|👌";
// Built from a plain string, not a template literal: in a template `\s` is just "s".
const CLOSER_RX = new RegExp("^(?:(?:" + CLOSER_WORDS + ")[\\s!.,]*){1,6}(?:matt|matthew|man|sir|bud|buddy)?[\\s!.,]*$", "i");
// Skin tones and emoji variation selectors ride on a 🙏 or a 👍.
const EMOJI_MODIFIERS = /[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu;
// A few words that end on an ok or a laugh, riffing on ours: "Ugly 😂😂 ok."
// (to "anything ugly cross your desk?"). Nothing asked, nothing named, no
// request in it — "call me ok" and "send it ok" are not goodbyes.
const ACK_END_RX = /(?:^|\s)(?:ok|okay|k|kk|👍|lol|ha(?:ha)+|😂+|🤣+|😅|thanks?|thank you|ty)[\s!.,]*$/i;
const ASKS_RX = /\b(?:call|send|text|email|need|want|can|could|would|let me|when|where|what|how|why|price|offer|counter|number)\b/i;
export function isCloser(body = "") {
  const t = String(body || "").replace(/[\u200B\uFEFF]/g, "").replace(EMOJI_MODIFIERS, "").trim();
  if (!t || t.length > 80 || /\?/.test(t)) return false;
  // "man"/"matt" may sit anywhere in a goodbye ("Sounds great man! I will do that").
  if (CLOSER_RX.test(t.replace(/\b(?:matt|matthew|man|sir|bud|buddy)\b/gi, " ").replace(/\s+/g, " ").trim() || t)) return true;
  return t.length <= 40 && t.split(/\s+/).length <= 4 && !/\d/.test(t) && !ASKS_RX.test(t) && ACK_END_RX.test(t);
}

// A plain "no" to our check-in ("anything cross your desk lately?"): "No /
// Sorry", "Nope", "Not right now", "Nothing yet, thanks", "Not a project".
// It ends the thread and nothing is owed (Matt, 2026-09-30: "if they say
// 'no' nothing else we need to do"). Short, made only of these words, with a
// no in it — no question, no number, nothing after a "but" ("No, but I have
// one in Kent…" is a lead, not a no).
const NO_PARTS = [
  "not that i know of", "nothing to report", "nothing on my end", "nothing at the moment", "nothing at this time", "nothing currently",
  "nothing right now", "nothing new", "nothing yet", "not at the moment", "not at this time", "not right now", "not currently",
  "not this time", "not a project", "no project", "not really", "not yet", "not now", "no thank you", "no thanks", "no sorry",
  "unfortunately", "appreciate (?:it|you)", "thank you", "thanks?", "thx", "ty", "sorry", "nothing", "none", "nope", "nah", "no",
  "right now", "currently", "at the moment", "for now", "yet", "matt", "man", "bud",
].join("|");
const NO_RX = new RegExp("^(?:(?:" + NO_PARTS + ")[\\s!.,/-]*){1,6}$", "i");
export function isPlainNo(body = "") {
  const t = String(body || "").replace(/[\u200B\uFEFF]/g, "").trim();
  if (!t || t.length > 60 || /[?\d]/.test(t) || /\bbut\b/i.test(t)) return false;
  if (!/\b(?:no|nope|nah|not|nothing|none)\b/i.test(t)) return false;
  return NO_RX.test(t);
}

const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };
const iso = (t) => new Date(t).toISOString();
const clip = (s, n = 120) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const street = (a) => String(a || "").split(",")[0].trim();
const k = (n) => (Number(n) > 0 ? `${Math.round(Number(n) / 1000)}k` : "");
const QUIET_INTENTS = new Set(["opt_out", "small_talk", "media"]);
const HUMAN_TOOK_IT = /answered it yourself/i;

// The words of a text, however it was spaced or cased.
const sameWords = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * heldAgain(draft, events) → whether this held reply is our second go at
 * their same text. The "unanswered" check-in already sent the text back
 * through the reply path once (ghl-broker/promise-sweep.js, "their text,
 * again"), and the reply held for a person again. Then it's a person's:
 * no clock books a third go (2026-11-09, Bend: a text about when she could
 * take a call, re-answered four times in twelve days, each one waiting on
 * Matt). `events` are the contact's text_summary, call_summary and
 * checkin_sent. A draft the check-in wrote says so (`fromCheckIn`). One
 * from before that stamp counts when their same words were read before a
 * "their text, again" check-in, with no other text or call of theirs since.
 */
export function heldAgain(draft, events = []) {
  if (!draft) return false;
  if (draft.fromCheckIn) return true;
  const words = sameWords(draft.inbound);
  if (!words) return false;
  const made = (ms(draft.createdAt) ?? 0) + 60000;
  const evs = (events || []).filter((e) => ms(e?.at) != null && ms(e.at) <= made).sort((a, b) => ms(a.at) - ms(b.at));
  // Back from the draft while their last words were these.
  let since = null;
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i];
    if (e.type === "call_summary") break;
    if (e.type !== "text_summary") continue;
    if (sameWords(e.data?.inbound) !== words) break;
    since = ms(e.at);
  }
  if (since == null) return false;
  return evs.some((e) => e.type === "checkin_sent" && e.data?.answered === "their text, again" && ms(e.at) >= since);
}

// One key per finding, stable across two runs on the same state and new
// when the thread moves: the anchor is the timestamp of the thing the
// finding is about (their text, their counter, our float).
export const auditDedupeKey = (f) => `audit:${f.kind}:${f.contactId || f.offerId}:${String(f.anchorAt || "").slice(0, 19)}`;

/**
 * auditConversations({ drafts, events, offers, ghlLast, pipelineActions, followUpCursorAt, config, now, hours })
 *   → { generatedAt, window, touched, findings, counts, quietWins, ghlRead }
 *
 *   drafts            reply drafts: the last 48h plus every open row (draft|scheduled|handled)
 *   events            contact events, oldest first, AUDIT_EVENT_TYPES, ~45 days
 *   offers            lean offer rows
 *   ghlLast           Map<contactId, { at, dir }> from GHL's conversation list, or null when it wasn't read
 *   pipelineActions   buildPipeline().actions (deal state is counted, not re-derived)
 *   followUpCursorAt  when the follow-up sweep last ran (ISO) — a stale one is started, not imitated
 *   config            the normalized Conversation AI config
 *
 * A finding: { id, kind, severity, contactId, contactName, party, address, offerId, draftId,
 *              anchorAt, dueAt, action: { type, ... } | null, why, evidence }
 */
export function auditConversations({
  drafts = [], events = [], offers = [], ghlLast = null, pipelineActions = [], followUpCursorAt = null,
  config = {}, now = Date.now(), hours = AUDIT_WINDOW_HOURS, mode = "night", releaseMinAgeMin = 0,
} = {}) {
  const from = now - hours * 3600000;
  const inWin = (v) => { const t = ms(v); return t != null && t >= from && t <= now; };
  const hoursAgo = (v) => { const t = ms(v); return t == null ? 0 : Math.round((now - t) / 3600000); };
  const pb = config?.parties?.agent || {};
  const ladderOn = Boolean(pb.followUp?.enabled && pb.followUp?.ladders?.offer_nudge?.enabled);
  const followUpStale = !followUpCursorAt || now - (ms(followUpCursorAt) ?? 0) > FOLLOW_UP_STALE_MS;
  const sendOfferAuto = Boolean(pb.sendOffer?.onClearUnderwrite)
    || (pb.intentRules?.realm_yes?.actions || []).some((a) => a?.type === "send_offer" && (a.mode === "auto" || pb.intentRules.realm_yes.mode === "auto"));
  const requoteOn = pb.requote?.enabled === true;
  const loose = config?.nightlyAudit?.loose !== false;

  /* --- indexes --- */
  const draftsBy = new Map();
  const names = new Map();
  for (const d of drafts) {
    if (!d?.contactId) continue;
    if (!draftsBy.has(d.contactId)) draftsBy.set(d.contactId, []);
    draftsBy.get(d.contactId).push(d);
    if (d.contactName) names.set(d.contactId, d.contactName);
  }
  for (const list of draftsBy.values()) list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const eventsBy = new Map();
  for (const e of events) {
    if (!e?.contactId) continue;
    if (!eventsBy.has(e.contactId)) eventsBy.set(e.contactId, []);
    eventsBy.get(e.contactId).push(e);
  }
  for (const o of offers) if (o?.contactId && o.contactName && !names.has(o.contactId)) names.set(o.contactId, o.contactName);
  const who = (id) => names.get(id) || "";
  const ev = (c, type) => (eventsBy.get(c) || []).filter((e) => e.type === type);
  const last = (list) => (list.length ? list[list.length - 1] : null);
  const excluded = (c) => ev(c, "unsubscribed").length > 0 || (draftsBy.get(c) || []).some((d) => d.intent === "opt_out");
  // You stopped the bot on them, or paused it, and it still holds.
  const holdOf = (c) => botHold({ events: eventsBy.get(c) || [], now });

  // When they last spoke, and when we last did — from our own rows first,
  // GHL's list where we have it.
  const lastInbound = (c) => {
    const ds = (draftsBy.get(c) || []).filter((d) => String(d.inbound || "").trim()).map((d) => ms(d.createdAt));
    const es = [...ev(c, "text_summary"), ...ev(c, "call_summary")].map((e) => ms(e.at));
    const g = ghlLast?.get(c); if (g?.dir === "in") es.push(ms(g.at));
    const all = [...ds, ...es].filter((t) => t != null);
    return all.length ? Math.max(...all) : null;
  };
  const lastSent = (c, { arrived = false } = {}) => {
    const ds = (draftsBy.get(c) || []).filter((d) => d.status === "sent" && !(arrived && deliveryFailed(d))).map((d) => ms(d.sentAt || d.updatedAt));
    const es = [...ev(c, "offer_sent"), ...ev(c, "follow_up_sent")].map((e) => ms(e.at));
    const all = [...ds, ...es].filter((t) => t != null);
    return all.length ? Math.max(...all) : null;
  };
  // What we sent that reached them: a send the delivery check read back as
  // failed (shared/delivery.js deliveryFailed, 2026-11-09) answered nothing.
  // It is still ours in GHL's list, so humanOwns keeps reading lastSent.
  const lastArrived = (c) => lastSent(c, { arrived: true });
  const scheduledAfter = (c, t) => (draftsBy.get(c) || []).some((d) => d.status === "scheduled" && (ms(d.createdAt) ?? 0) >= t);
  // The reply agent read the text and decided there was nothing to say.
  const letGoAfter = (c, t) => ev(c, "reply_not_needed").some((e) => (ms(e.at) ?? 0) >= t);
  // You answered it yourself: from the app's composer, or typed in GHL (the
  // hand-reply sweep writes the same event).
  const handRepliedAfter = (c, t) => ev(c, "hand_reply").some((e) => (ms(e.at) ?? 0) >= t);
  // A call that connected at or after their text.
  const talkedAfter = (c, t) => ev(c, "call_summary").some((e) => callEventConnected(e) && (ms(e.at) ?? 0) >= t - 5 * 60000);
  // A person answered after our last text: the thread is theirs, not ours to audit.
  const humanOwns = (c) => {
    const g = ghlLast?.get(c);
    if (g?.dir === "out" && (ms(g.at) ?? 0) > (lastSent(c) ?? 0) + 5 * 60000) return true;
    return (draftsBy.get(c) || []).some((d) => d.status === "dismissed" && (d.flags || []).some((f) => HUMAN_TOOK_IT.test(f)));
  };
  // A check-in already waiting to fire — the audit never overwrites one
  // (runCheckInSweep reads only the newest request per contact). A lead's
  // check-in rides its own track, and only one that's days away is a net.
  const checkInPending = (c) => {
    const req = last(ev(c, "checkin_requested").filter((e) => leadIsTheNet(e, now)));
    if (!req) return false;
    if (ev(c, "checkin_sent").some((s) => s.data?.requestAt === req.at)) return false;
    return (ms(req.data?.dueAt) ?? 0) > now;
  };

  const findings = [];
  const seen = new Set();
  const add = (f) => {
    // The row stays (it is still true); the action doesn't — nothing the
    // audit does reaches someone you stopped the bot on.
    if (f.contactId && f.action && STOPPED_REFUSES.has(f.action.type)) {
      const hold = holdOf(f.contactId);
      if (hold.held) f = { ...f, action: null, why: `${f.why || ""}${f.why ? " — " : ""}${holdLine(hold)}, so nothing goes` };
    }
    const kind = AUDIT_KINDS.find((x) => x.key === f.kind);
    const row = { severity: kind?.severity || "fyi", action: null, evidence: {}, ...f, id: auditDedupeKey(f) };
    if (seen.has(row.id)) return; seen.add(row.id);
    findings.push(row);
  };

  /* --- who spoke today --- */
  const touched = new Set();
  for (const [c, list] of draftsBy) if (list.some((d) => String(d.inbound || "").trim() && inWin(d.createdAt))) touched.add(c);
  if (ghlLast) for (const [c, g] of ghlLast) if (g?.dir === "in" && inWin(g.at)) touched.add(c);

  /* --- 1. texts we never answered --- */
  // Today's threads, plus anyone with a draft still open: a text held longer
  // than the window is exactly the one nobody is looking at any more.
  const candidates = new Set(touched);
  for (const [c, list] of draftsBy) if (list.some((d) => d.status === "draft" || d.status === "handled")) candidates.add(c);
  // …and anyone the audit tried to answer in the last few nights: a text the
  // redraft could not answer (the per-contact cap) is still unanswered the
  // next night even though nobody spoke today, and the retry has to find it.
  for (const [c, list] of eventsBy) {
    if (list.some((e) => e.type === "audit_action" && e.data?.action === "redraft" && now - (ms(e.at) ?? 0) <= REDRAFT_FOLLOW_DAYS * 86400000)) candidates.add(c);
  }
  let redrafts = 0;
  for (const c of candidates) {
    if (excluded(c) || humanOwns(c)) continue;
    const inAt = lastInbound(c);
    if (inAt == null) continue;
    const list = draftsBy.get(c) || [];
    const after = list.filter((d) => (ms(d.createdAt) ?? 0) >= inAt - 5 * 60000);
    // A let-go answers only the text it read: one written after it is new.
    // So does a reply you typed yourself, and a call that connected after it
    // (the call was the conversation) unless the call left a draft open.
    const answered = (lastArrived(c) ?? 0) >= inAt || scheduledAfter(c, inAt - 5 * 60000) || letGoAfter(c, inAt)
      || handRepliedAfter(c, inAt) || (talkedAfter(c, inAt) && !list.some((d) => d.status === "draft" && (ms(d.createdAt) ?? 0) >= inAt - 5 * 60000));
    if (answered) continue;
    const newest = after[0] || null;
    // (a) no row at all, or only rows a burst replaced: the reply job never
    // produced anything — draft it again, the way the redraft button does.
    if (!newest || after.every((d) => d.status === "superseded")) {
      const g = ghlLast?.get(c);
      const text = newest?.inbound || "";
      add({ kind: "unanswered_inbound", contactId: c, contactName: who(c), party: newest?.party || "agent", address: newest?.propertyAddress || "",
        anchorAt: iso(inAt), dueAt: iso(now),
        action: redrafts < MAX_REDRAFTS ? { type: "redraft" } : null,
        why: newest ? "a later text replaced the only reply before it went" : "they texted and nothing was drafted",
        evidence: { inbound: clip(text), ghlAt: g?.at || null } });
      if (redrafts < MAX_REDRAFTS) redrafts++;
      continue;
    }
    // (c) a person's job by design: the agent wants a call or a walkthrough.
    if (newest.status === "handled") {
      add({ kind: "unanswered_inbound", contactId: c, contactName: who(c), party: newest.party, address: newest.propertyAddress || "",
        anchorAt: iso(inAt), dueAt: iso(now), draftId: newest.id,
        why: `${(newest.intent || "their text").replace(/_/g, " ")} — yours to answer`, evidence: { inbound: clip(newest.inbound), intent: newest.intent } });
      continue;
    }
    // (b) held for a person. Old: aging. New: make sure the clock is set.
    // Held because you stopped the bot on them: the draft is on Today as
    // it is, and neither a release nor a clock is the audit's to set.
    if (newest.status === "draft" && !QUIET_INTENTS.has(newest.intent) && holdOf(c).held) continue;
    if (newest.status === "draft" && !QUIET_INTENTS.has(newest.intent)) {
      const clock = last(ev(c, "checkin_requested").filter((e) => (ms(e.at) ?? 0) >= (ms(newest.createdAt) ?? 0) && leadIsTheNet(e, now)));
      const age = hoursAgo(newest.createdAt);
      const reason = newest.autoSend?.reason || (newest.flags || [])[0] || "held";
      // Loose: a holding reply the money guard passed, that the model didn't
      // flag for a person, held only because of its intent — send it. The
      // gates, needsHuman, "you have the thread" and age stay in the way.
      // By day (the daytime pass) two more things stand in the way. At 7pm a
      // person has had the day to look; at 11am a reply held ten minutes ago
      // is a decision they may be about to make. And a person's call (a
      // counter, an acceptance) is never released by day at all.
      const releasable = releasableHeld(newest, { loose, mode, releaseMinAgeMin, releaseOther: config.driver?.daytime?.releaseOther === true, now });
      // Our second go at their same text held too: it's yours, no third go.
      const again = !releasable && !clock && heldAgain(newest, [...ev(c, "text_summary"), ...ev(c, "call_summary"), ...ev(c, "checkin_sent")]);
      add({ kind: age >= HELD_AGING_HOURS ? "held_aging" : "unanswered_inbound", contactId: c, contactName: who(c), party: newest.party,
        address: newest.propertyAddress || "", anchorAt: newest.createdAt, draftId: newest.id,
        dueAt: releasable ? iso(now) : clock?.data?.dueAt || unansweredCheckIn(now).dueAt,
        action: releasable ? { type: "release", draftId: newest.id }
          : clock || again || checkInPending(c) ? null : { type: "book_checkin", kind: "unanswered", dueAt: unansweredCheckIn(now).dueAt, draftId: newest.id },
        why: releasable ? `${reason} — a holding reply the guard passed; sending it`
          : clock ? `${reason} · check-in set for ${String(clock.data?.dueAt || "").slice(0, 10)}`
          : again ? `${reason} · held again when we answered it a second time — yours, no more goes` : reason,
        evidence: { inbound: clip(newest.inbound), reply: clip(newest.reply, 100), age } });
      continue;
    }
    // (d) our answer went and never arrived: the delivery check read it back
    // failed (2026-11-09: two answers to "who is this?" blocked by the
    // carrier, both read as answered). The machine never resends an answer,
    // so there is no action: a call or an email is Matt's (Needs Matt has it).
    // The sent draft is named in the evidence, not as `draftId`: a row naming
    // a draft that is no longer open steps aside in stillOwed (and its button
    // would open the outbox), so the morning row went the moment it landed.
    if (newest.status === "sent" && deliveryFailed(newest)) {
      const cls = classifyFailure(newest.delivery?.code, newest.channel === "email" ? "email" : "sms");
      add({ kind: "unanswered_inbound", contactId: c, contactName: who(c), party: newest.party, address: newest.propertyAddress || "",
        anchorAt: iso(inAt), dueAt: iso(now),
        why: `our answer never arrived (${failureWords(cls)}): call or email`,
        evidence: { inbound: clip(newest.inbound), code: newest.delivery?.code || null, sentDraftId: newest.id } });
    }
  }

  /* --- 2. still owed a number --- */
  for (const [c, list] of eventsBy) {
    if (excluded(c) || humanOwns(c)) continue;
    const owed = last(list.filter((e) => e.type === "promise_owed"));
    if (!owed) continue;
    const at = ms(owed.at) ?? 0;
    if (list.some((e) => e.type === "promise_kept" && (ms(e.at) ?? 0) > at)) continue;
    if ((lastInbound(c) ?? 0) > at || (lastSent(c) ?? 0) > at) continue;
    // We passed on the house since, or it's gone: nothing is owed on it
    // (3037 Massey Rd, 2026-10-19).
    if (walkedAwayFrom(offers, { contactId: c, address: owed.address })) continue;
    const age = hoursAgo(owed.at);
    // The promise sweep already texted once; a second text is a nag. Past
    // two days with no word either way, the morning check-in picks it up.
    const book = age >= PROMISE_RETEXT_HOURS && !checkInPending(c);
    add({ kind: "promise_open_overdue", contactId: c, contactName: who(c), party: "agent", address: owed.address || "",
      anchorAt: owed.at, dueAt: book ? nextMorning(now) : iso(at + PROMISE_RETEXT_HOURS * 3600000),
      action: book ? { type: "book_checkin", kind: "promise", dueAt: nextMorning(now) } : null,
      why: `we said we'd come back with ${owed.data?.what === "number" ? "a number" : "an answer"} ${age}h ago and haven't`,
      evidence: { what: owed.data?.what, heldReason: owed.data?.heldReason || "", age } });
  }

  /* --- 3. the offer book --- */
  let sweepAsked = false;
  const askSweep = () => { if (sweepAsked || !ladderOn || !followUpStale) return null; sweepAsked = true; return { type: "run_follow_up_sweep" }; };
  // One row per property: its current offer speaks for the rest (shared/
  // current-offer.js — the row whose number moved last, or the one a person
  // pinned). A Vashon house was seven rows on the first dry run (2026-09-16);
  // newest-created used to decide, and a re-priced row keeps its old
  // createdAt, so a stale sibling spoke for the house.
  for (const o of currentOffers(offers)) {
    if (!o?.contactId || !o.address || o.deal || excluded(o.contactId) || humanOwns(o.contactId)) continue;
    const status = effectiveStatus(o);
    if (DEAD_STATUSES.has(status) || status === "draft" || status === "accepted") continue;
    const c = o.contactId;
    const base = { contactId: c, contactName: o.contactName || who(c), party: "agent", address: o.address, offerId: o.id };
    const inAt = lastInbound(c) ?? 0;
    const sentAt = lastSent(c) ?? 0;

    // They said yes to the number and nothing went.
    if (o.realm?.answer === "yes") {
      const at = ms(o.realm.ts) ?? 0;
      // The send that answered a realm-yes is often stamped a few minutes
      // BEFORE the yes (James G Smith, 2026-09-16: sent 19:13, yes 19:17).
      const since = at - REALM_SEND_GRACE_HOURS * 3600000;
      const went = (o.sends || []).some((s) => (ms(s.ts) ?? 0) >= since && Object.values(s.results || {}).some((r) => r?.ok))
        || ev(c, "offer_sent").some((e) => (ms(e.at) ?? 0) >= since);
      if (!went) {
        add({ ...base, kind: "realm_yes_no_offer", anchorAt: o.realm.ts, dueAt: nextMorning(now),
          action: (sendOfferAuto || loose) && ["new", "sent"].includes(status) ? { type: "queue_offer_send" } : null,
          why: `they said ${k(o.cashAmount)} is in the realm ${hoursAgo(o.realm.ts)}h ago; the written offer never went`,
          evidence: { ours: o.cashAmount || 0 } });
        continue;
      }
    }

    // A counter nobody moved on.
    if (status === "countered") {
      const counterAt = o.counter?.at || (o.statusHistory || []).filter((h) => h.status === "countered").map((h) => h.ts).pop();
      const at = ms(counterAt) ?? 0;
      const moved = Boolean(o.counterBand?.acceptedAt || o.counterBand?.movedAt || (o.requotes || []).length || o.declinedOnce?.at) || sentAt > at;
      if (at && !moved && now - at >= COUNTER_STALL_HOURS * 3600000) {
        const take = ev(c, "agent_estimate").some((e) => (ms(e.at) ?? 0) >= at - 7 * 86400000);
        const theirs = o.counter?.amount || 0;
        add({ ...base, kind: "counter_stalled", anchorAt: counterAt, dueAt: nextMorning(now),
          action: take && requoteOn ? { type: "requote" } : loose ? { type: "nudge_counter" } : null,
          why: `countered${theirs ? ` at ${k(theirs)}` : ""} against our ${k(o.cashAmount)} ${Math.round((now - at) / 86400000)}d ago; nobody came back`,
          evidence: { theirs, ours: o.cashAmount || 0, gap: theirs && o.cashAmount ? theirs - o.cashAmount : null, take } });
        continue;
      }
    }

    // Never sent itself.
    if (o.autoSendGaveUp?.at && OPEN_STATUSES.has(status)) {
      add({ ...base, kind: "send_gave_up", anchorAt: o.autoSendGaveUp.at, dueAt: nextMorning(now),
        why: `the offer never sent itself — ${o.autoSendGaveUp.reason || "gave up"}`, evidence: { reason: o.autoSendGaveUp.reason || "" } });
      continue;
    }

    // Floated, no answer.
    const floatAt = ms(o.proactive?.realmCheckAt) ?? ms(o.proactive?.takeCheckAt);
    if (status === "new" && floatAt && !o.realm && inAt < floatAt && now - floatAt >= FLOAT_STALL_DAYS * 86400000) {
      add({ ...base, kind: "float_unanswered", anchorAt: iso(floatAt), dueAt: nextMorning(now),
        action: askSweep() || (loose && ladderOn ? { type: "nudge_offer" } : null),
        why: `floated ${o.proactive?.realmCheckAt ? k(o.cashAmount) : "our read"} ${Math.round((now - floatAt) / 86400000)}d ago; no word${ladderOn ? "" : " — the offer ladder is off"}`,
        evidence: { ladderOn } });
      continue;
    }

    // An offer out with no follow-up clock. A countered offer is a
    // negotiation, not a wait — its silence is counter_stalled's, above.
    if (status !== "countered" && OPEN_STATUSES.has(status) && !(o.followUps || []).length) {
      const touch = Math.max(ms((o.sends || []).map((s) => s.ts).pop()) ?? ms(o.statusAt) ?? ms(o.createdAt) ?? 0, sentAt);
      if (touch && inAt < touch && now - touch >= OFFER_QUIET_DAYS * 86400000) {
        const days = Math.round((now - touch) / 86400000);
        // The ladder "has it" only while its first rung is still ahead. Past
        // that with nothing sent, the ladder skipped this one (its candidate
        // rules, not ours), and saying otherwise hides the offer for good.
        const ladderMissed = ladderOn && days > OFFER_QUIET_DAYS + 2;
        add({ ...base, kind: "offer_no_followup", anchorAt: iso(touch), dueAt: nextMorning(now),
          severity: ladderOn && !ladderMissed ? "fyi" : "soon", action: ladderMissed ? (loose ? { type: "nudge_offer" } : null) : askSweep(),
          why: !ladderOn ? `${days}d quiet and the offer follow-up ladder is off`
            : ladderMissed ? `${days}d quiet and the ladder never fired on it`
            : `${days}d quiet; the ladder ${followUpStale ? "is being started" : "has it"}`,
          evidence: { ladderOn, followUpStale, ladderMissed, days } });
      }
    }
  }

  /* --- 4. chases that ran out --- */
  for (const [c, list] of eventsBy) {
    if (excluded(c)) continue;
    const pend = last(list.filter((e) => e.type === "address_pending"));
    if (pend) {
      const at = ms(pend.at) ?? 0;
      const closed = list.some((e) => (e.type === "address_pending_closed" || e.type === "subject_property_set") && (ms(e.at) ?? 0) >= at);
      const lastStep = last(list.filter((e) => e.type === "address_chase_sent" && (ms(e.at) ?? 0) >= at));
      if (!closed && lastStep && Number(lastStep.data?.step) >= CHASE_LAST_STEP && now - (ms(lastStep.at) ?? 0) >= 2 * 86400000) {
        add({ kind: "chase_exhausted", contactId: c, contactName: who(c), party: "agent", address: "", anchorAt: pend.at, dueAt: iso(now),
          action: { type: "close_chase", pendingAt: pend.at },
          why: `asked six times for the address of the ${clip(pend.data?.hint, 60) || "property they mentioned"}; nothing came`, evidence: { hint: pend.data?.hint || "" } });
      }
    }
    const src = last(list.filter((e) => e.type === "checkin_requested" && e.data?.kind === "source"));
    if (src && Number(src.data?.left) === 0 && list.some((e) => e.type === "checkin_sent" && e.data?.requestAt === src.at)) {
      add({ kind: "chase_exhausted", contactId: c, contactName: who(c), party: "agent", address: "", anchorAt: src.at, dueAt: iso(now),
        why: "six weekly check-ins with a deal source and nothing came of them", evidence: { source: true } });
    }
  }

  /* --- the rest --- */
  const flagged = new Set(findings.map((f) => f.contactId));
  const quietWins = [...touched].filter((c) => !flagged.has(c) && !excluded(c)).map((c) => ({ contactId: c, contactName: who(c) }));
  const dealLag = pipelineActions.filter((a) => ["stage_lag", "closing_soon", "deal_no_buyers", "blast_no_opens", "deal_interest_stalled", "deal_no_dataroom"].includes(a?.kind)).length;
  const byKind = Object.fromEntries(AUDIT_KINDS.map((x) => [x.key, findings.filter((f) => f.kind === x.key).length]));
  const order = Object.fromEntries(AUDIT_KINDS.map((x, i) => [x.key, i]));
  findings.sort((a, b) => (order[a.kind] ?? 99) - (order[b.kind] ?? 99) || String(a.anchorAt).localeCompare(String(b.anchorAt)));
  return {
    generatedAt: iso(now),
    window: { from: iso(from), to: iso(now), hours },
    touched: touched.size,
    findings,
    quietWins,
    ghlRead: Boolean(ghlLast),
    counts: {
      touched: touched.size,
      answered: quietWins.length,
      queued: findings.filter((f) => f.action && QUEUED_ACTIONS.has(f.action.type)).length,
      clocked: findings.filter((f) => f.action && ["book_checkin", "close_chase"].includes(f.action.type)).length,
      owed: findings.filter(owedFinding).length,
      dealLag, byKind,
    },
  };
}

/**
 * auditActions(last, { now }) → pipeline-shaped actions for Today's queue
 *
 * Only the rows that are Matt's: a finding the machine can't answer — no
 * remedy, or only a clock (a check-in is a net under a held draft, not a
 * reply to it). Not the merely informational. One group, "From last night";
 * the row's title says which kind it is.
 */
const STILL_YOURS = new Set(["book_checkin"]);
export const HELD_SWEEP_KINDS = new Set(["held_rerun", "held_ask", "held_yours", "held_call", "held_waiting", "held_over", "held_junk"]);
export function auditActions(last, { now = Date.now(), names = {} } = {}) {
  if (!last?.findings) return [];
  const labelOf = Object.fromEntries(AUDIT_KINDS.map((x) => [x.key, x.label]));
  return last.findings
    // A held underwrite that is yours is already on the queue as
    // underwrite_held (with Open and Drop); the card lists it, the queue doesn't twice.
    .filter((f) => f.severity !== "fyi" && (!f.action || STILL_YOURS.has(f.action.type)) && !HELD_SWEEP_KINDS.has(f.kind))
    .map((f) => {
      // The sweep names a contact only from drafts and offers; `names` is the
      // contact record's, for the ones it couldn't (Sam, 2026-09-29: an agent
      // who sent a deal read "An agent" / "contact" on Today).
      const who = f.contactName || names[f.contactId] || "";
      const tail = `${f.address ? ` · ${street(f.address)}` : ""}: ${labelOf[f.kind] || f.kind}`;
      return {
      id: f.id, kind: "audit_owed", findingKind: f.kind, anchorAt: f.anchorAt || null, severity: f.severity, contactId: f.contactId, contactName: who,
      address: f.address || "", offerId: f.offerId || null, draftId: f.draftId || null,
      // What they asked for, when the finding knows (a call, a walkthrough):
      // the Desk puts those under Call (shared/desk.js).
      ...(f.evidence?.intent ? { intent: f.evidence.intent } : {}),
      title: `${who || "An agent"}${tail}`,
      ...(who && !f.contactName ? { dismissedAs: `An agent${tail}` } : {}),
      // Their words first: "7022 in Kenmore is the only thing close." says
      // more than any reason could.
      detail: f.evidence?.inbound ? `“${f.evidence.inbound}” — ${f.why}` : f.why, dueAt: f.dueAt, since: last.finishedAt || last.generatedAt || null,
      ops: f.draftId ? [{ key: "open_outbox", label: "Open the draft", intent: "primary" }]
        : f.offerId ? [{ key: "open_offer", label: "Open the offer", intent: "primary" }]
        : [{ key: "open_contact", label: "Open the thread", intent: "primary" }],
      };
    });
}

/**
 * quietHolds(drafts, { now }) → findings
 *
 * A held reply with nothing in it worth a person's minute: a thanks, a
 * thumbs up, a photo, a stop — or a text from a number we don't know. A day
 * on, it is closed, not left in the outbox (2026-10-20, no Today: nobody
 * would ever press Dismiss on it). Fyi, never a row; the runner dismisses.
 */
export const QUIET_CLOSE_HOURS = 24;
const UNKNOWN_CONTACT_RX = /unknown contact never auto-sends/;
export function quietHolds(drafts = [], { now = Date.now() } = {}) {
  const out = [];
  for (const d of drafts || []) {
    if (!d?.id || d.status !== "draft" || d.outbound?.kind) continue;
    const t = ms(d.createdAt);
    if (t == null || now - t < QUIET_CLOSE_HOURS * 3600000) continue;
    const reason = d.autoSend?.reason || (d.flags || [])[0] || "";
    // An office's auto-reply ("one of our agents will get back with you",
    // a front desk's menu) is nobody to answer either (2026-10-22).
    const quiet = QUIET_INTENTS.has(d.intent) || isAutoReply(d.inbound);
    if (!quiet && !UNKNOWN_CONTACT_RX.test(reason)) continue;
    out.push({ id: `quiet_hold:${d.id}`, kind: "quiet_hold", severity: "fyi", contactId: d.contactId || null, contactName: d.contactName || "",
      party: d.party || "agent", address: d.propertyAddress || "", draftId: d.id, anchorAt: d.createdAt, dueAt: iso(now),
      action: { type: "close", draftId: d.id },
      why: quiet ? `${QUIET_INTENTS.has(d.intent) ? String(d.intent).replace(/_/g, " ") : "an auto-reply"} — nothing to answer` : "a number we don't know — nothing to answer", evidence: {} });
  }
  return out;
}

// How a homeowner's reply on a luxury lot is held (reply-agent.js
// decideAutoSend, owner_lane): it waits for Matt, and the audit never sends
// it as a holding reply (the 2026-12-05 audit found clean owner drafts
// going out that way).
export const OWNER_LANE_WAITS = "an owner's reply waits for you";

/**
 * releasableHeld(draft, { loose, mode, releaseMinAgeMin, releaseOther, now }) → boolean
 *
 * Whether the audit releases this held reply as "a holding reply the guard
 * passed" — the night's rule, and by day the stricter one (old enough, never
 * a person's-call intent). Pure, so the Desk can show such a draft with the
 * machine ("goes out at the 7pm check") instead of on Matt's list.
 */
export function releasableHeld(d, { loose = true, mode = "night", releaseMinAgeMin = 120, releaseOther = false, now = Date.now() } = {}) {
  if (!d || d.status !== "draft" || QUIET_INTENTS.has(d.intent)) return false;
  const reason = d.autoSend?.reason || (d.flags || [])[0] || "held";
  if (String(reason).startsWith(OWNER_LANE_WAITS)) return false;
  const t = ms(d.createdAt);
  const age = t == null ? 0 : Math.round((now - t) / 3600000);
  const ageMin = Math.floor((now - (ms(d.createdAt) ?? now)) / 60000);
  // By day a person's call waits for a person — except an agent's reply the
  // bot couldn't place (Matt, 2026-10-08, driver.daytime.releaseOther): with
  // every gate clean it is a holding reply like any other. Never an
  // investor's, never a counter, an acceptance or a call.
  const otherOk = releaseOther === true && (d.party || "agent") === "agent" && d.intent === "other" && String(d.reply || "").trim() !== "";
  const personsCall = (NEVER_AUTO[d.party || "agent"] || []).includes(d.intent) && !otherOk;
  const dayOk = mode !== "day" || (ageMin >= releaseMinAgeMin && !personsCall);
  return Boolean(loose) && dayOk && (d.gateClean === true || d.autoSendable === true) && !d.needsHuman && age <= RELEASE_MAX_AGE_HOURS
    && !/you replied to them/.test(reason) && !/^needs a person:/.test(reason);
}

// Last night's findings about a text they sent: a reply that went (or is
// queued) after it answers it, whoever wrote it.
const ANSWERED_BY_A_REPLY = new Set(["unanswered_inbound", "held_aging"]);
// Rows that ask for a text to someone. Nothing reaches a person who
// unsubscribed, so none of these is a call to make.
const TEXTING_KINDS = new Set(["audit_owed", "draft_waiting", "draft_scheduled", "promise_owed", "number_owed", "offer_ready"]);

/**
 * stillOwed(rows, { drafts, unsubscribed }) → rows
 *
 * Today reads last night's audit, and last night is over by morning (Matt,
 * 2026-09-30: Mark Hulen's "texts we never answered" was answered at 9:04 and
 * still sat under Your call). A row about their text steps aside once a reply
 * was sent or queued after it, you answered it yourself, or a call connected
 * after it; a row that would text someone who unsubscribed steps aside for
 * good. Pure; `drafts` are the location's recent drafts, any status,
 * `unsubscribed` the contact ids with an unsubscribed event, and `events` the
 * timeline (hand_reply, call_summary). A row about a text of theirs more
 * than AUDIT_ROW_DAYS old steps aside too (2026-10-20: rows from Sep 14 still
 * asked for Matt).
 */
export const AUDIT_ROW_DAYS = 3;
export function stillOwed(rows = [], { drafts = [], unsubscribed = new Set(), events = [], now = Date.now() } = {}) {
  const repliedAfter = (contactId, at) => {
    const t = ms(at);
    if (t == null || !contactId) return false;
    return (drafts || []).some((d) => d?.contactId === contactId && (
      // A send that never arrived (shared/delivery.js) answered nothing.
      (d.status === "sent" && !deliveryFailed(d) && (ms(d.sentAt || d.updatedAt) ?? 0) > t) ||
      (d.status === "scheduled" && (ms(d.createdAt) ?? 0) > t)))
      // A reply you typed (in the app or in GHL), or a call that connected.
      || (events || []).some((e) => e?.contactId === contactId && (ms(e.at) ?? 0) > t
        && (e.type === "hand_reply" || callEventConnected(e)));
  };
  const byId = new Map((drafts || []).filter((d) => d?.id).map((d) => [d.id, d]));
  return (rows || []).filter((r) => {
    if (!r) return false;
    if (r.contactId && unsubscribed?.has?.(r.contactId) && TEXTING_KINDS.has(r.kind)) return false;
    // A row about a held draft that's been closed since (dismissed, sent,
    // superseded) has nothing left to hold.
    if (r.kind === "audit_owed" && r.draftId && byId.has(r.draftId) && !["draft", "scheduled", "handled"].includes(byId.get(r.draftId).status)) return false;
    if (r.kind === "audit_owed" && ANSWERED_BY_A_REPLY.has(r.findingKind) && repliedAfter(r.contactId, r.anchorAt)) return false;
    if (r.kind === "audit_owed" && ANSWERED_BY_A_REPLY.has(r.findingKind) && ms(r.anchorAt) != null && now - ms(r.anchorAt) > AUDIT_ROW_DAYS * 86400000) return false;
    return true;
  });
}

/**
 * withCurrentOffers(rows, offers) → rows, each naming the offer on its house
 *
 * Pure. The sweep names an offer only on offer-book findings, so a row about
 * a text ("Texts we never answered") carried the house and no offer, and
 * Today's pane read "No offer yet" beside a thread with a sent offer in it
 * (2026-09-29). A row that already names one keeps it; the rest get the
 * current offer on the contact's named house, or on their only house.
 */
export function withCurrentOffers(rows = [], offers = []) {
  return rows.map((r) => {
    if (r.offerId || !r.contactId) return r;
    const o = currentOfferFor(offers, { contactId: r.contactId, address: r.address || "" });
    return o ? { ...r, offerId: o.id } : r;
  });
}

/**
 * markCarried(findings, prev, { runAt, seen }) → findings, each with firstSeenAt
 *
 * The audit finds a thing again every night until somebody deals with it,
 * and each night it read as new (2026-12-10 audit, L4: 66 of 124 findings
 * were a week old or more). A finding about the same thing as one an
 * earlier run reported (the contact or offer, and the anchor: their text,
 * their counter, our float) keeps that one's firstSeenAt; the rest are first
 * seen at `runAt`. The kind is left out of the key, so a text that turns
 * from unanswered into a held draft overnight still reads as carried.
 *
 * `seen` is the cursor's { key: firstSeenAt } (seenMap below), which a
 * failed run leaves alone. `prev`, the last run's summary, is read only when
 * it finished (status "done"): a failed one has no findings on it. Report
 * only: nothing acts on it.
 */
export const auditSeenKey = (f) => `${f?.contactId || f?.offerId || ""}:${String(f?.anchorAt || "").slice(0, 19)}`;
export function markCarried(findings = [], prev = null, { runAt = iso(Date.now()), seen = null } = {}) {
  const prevAt = prev?.startedAt || prev?.finishedAt || null;
  const known = new Map();
  const note = (key, at) => {
    if (!at || !(ms(at) < ms(runAt))) return;
    if (!known.has(key) || ms(at) < ms(known.get(key))) known.set(key, at);
  };
  if (prev?.status === "done") for (const f of prev.findings || []) note(auditSeenKey(f), f?.firstSeenAt || prevAt);
  for (const [key, at] of Object.entries(seen || {})) note(key, at);
  return (findings || []).map((f) => ({ ...f, firstSeenAt: known.get(auditSeenKey(f)) || runAt }));
}
/**
 * seenMap(findings, old, { keepOld }) → { key: firstSeenAt }, for the cursor.
 * Every finding of a run that finished, uncut (the summary keeps 150). A run
 * that couldn't see everything (GHL unread) keeps the old entries too, so a
 * text it missed isn't new the next night. At most SEEN_MAX, newest kept.
 */
export const SEEN_MAX = 1000;
export function seenMap(findings = [], old = null, { keepOld = false } = {}) {
  const out = keepOld ? { ...(old || {}) } : {};
  for (const f of findings || []) if (f?.firstSeenAt) out[auditSeenKey(f)] = f.firstSeenAt;
  const keys = Object.keys(out);
  if (keys.length <= SEEN_MAX) return out;
  return Object.fromEntries(keys.sort((a, b) => String(out[b]).localeCompare(String(out[a]))).slice(0, SEEN_MAX).map((k) => [k, out[k]]));
}
// The findings that are Matt's (counts.owed's rule), and which of them an
// earlier run already reported.
export const owedFinding = (f) => Boolean(f) && f.severity !== "fyi" && (!f.action || f.action.type === "book_checkin");
export const carriedFinding = (f, runAt) => ms(f?.firstSeenAt) != null && ms(runAt) != null && ms(f.firstSeenAt) < ms(runAt);

// One line for the card header.
export function summarize(result) {
  if (!result?.counts) return "";
  const c = result.counts;
  const carried = Number(c.carried) > 0 ? ` (${c.carried} from earlier runs)` : "";
  return `checked ${c.touched} thread${c.touched === 1 ? "" : "s"} · ${c.answered} answered · ${c.queued} queued for the morning · ${c.clocked} put on a clock · ${c.owed} need you${carried}`;
}
