// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// reply-outcomes.js — what happened after each text the bot sent, by intent.
//
// Audit 2026-12-10 (L1, BOTOUT-7): graduation and the coach judge an intent
// by Matt's verdicts on its drafts (sent as written, edited, dismissed), and
// since auto-send took over he sends none from the app: 0 of 171 sends from
// Dec 7 to 10 were his, and every intent's verdict count sat at 0. Nothing
// could be shown to help or to hurt. This judges a sent draft by what came
// next instead, from what the store already keeps: within 72 hours of it,
// before any other text of ours,
//
//   useful    they answered with something: a house, a number, a call, the
//             answer to the question (shared/flow.js usefulReply, the text
//             scoreboard's rule)
//   stop      they asked us to stop (their words, an opt_out read, GHL's DND)
//   no        they said no: a rejection, or words that are a plain no ("no
//             thanks", "not interested") whatever the intent read was
//   chased    an agent asked where we are: a status_check, or words like
//             "any update?" (the answer to a stall is often this)
//   override  you texted them yourself (a hand_reply: the app's own box or a
//             text typed in GHL) before they said anything useful
//   replied   they answered, with nothing in it (small talk, an auto-reply)
//   silence   nothing
//
// Each answer is credited to the last text we sent that person before it,
// as the text scoreboard does (shared/outreach-scorecard.js), so one reply
// never counts for two texts, and an answer to your own hand text is yours,
// not the bot's.
//
// REPORT ONLY. Nothing here changes what sends, what graduates or any gate.
//
// Pure. The nightly runner (ghl-broker/reply-outcomes.js) does the reads and
// keeps the card and the daily history on its cursor.

import { usefulReply } from "./flow.js";
import { stopReply, templateHash } from "./outreach-scorecard.js";
import { wasSent, sentAt as offerSentAt } from "./offer-stage.js";
import { PARTIES } from "./conversation-ai.js";
import { isPlainNo } from "./conversation-audit.js";
import { AI_COMPLAINT_RX } from "./voice.js";

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const ms = (v) => { const t = typeof v === "number" ? v : Date.parse(v || ""); return Number.isFinite(t) ? t : null; };
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

// Every sent text gets this long for an answer, and is scored once it has had it.
export const OUTCOME_WINDOW_MS = 72 * HOUR_MS;
// The card covers the texts sent in this many days (the newest three of them
// are still inside their 72 hours and wait for the next read).
export const OUTCOME_DAYS = 28;
// Under this many scored texts an intent's rates are shown greyed: too few to call.
export const OUTCOME_MIN_N = 20;
// How many days of history the cursor keeps.
export const HISTORY_DAYS = 90;
export const OUTCOMES = ["useful", "stop", "no", "chased", "override", "replied", "silence"];
export const OUTCOME_LABEL = { useful: "useful answer", stop: "STOP", no: "said no", chased: "they chased", override: "you stepped in", replied: "answered, nothing in it", silence: "no answer" };

// The intents of an answer that say nothing (shared/flow.js usefulReply).
const NOT_USEFUL_INTENTS = new Set(["opt_out", "other", "small_talk"]);
// An answer read as one of these is a no (review, 2026-12-10: 19 of 92
// useful answers at 24 hours were a no).
const NO_INTENTS = new Set(["rejection"]);
// GHL puts a user on a few of the bot's own sends (12 of 394), stamped a
// second before the draft's sentAt, and the hand-reply sweep wrote each as a
// text you typed. A hand text this close to a sent draft is that draft.
export const BOT_ECHO_MS = 60000;

const plain = (text) => String(text || "").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
// A no said in a few words, with nothing after it: "No thanks", "Not
// interested, thanks", "We'll pass". A "but", a question or a number is
// more than a no ("No, but I have one in Kent").
const NO_WORDS_RX = /\b(?:not\s+interested|no\s+thanks?|no\s+thank\s+you|no\s+interest|(?:we'?ll|i'?ll|we\s+will|i\s+will)\s+pass|not\s+for\s+(?:us|me))\b/i;
export function saysNo(text = "") {
  const t = plain(text);
  if (!t) return false;
  if (isPlainNo(t)) return true;
  return t.length <= 80 && !/\bbut\b|\?|\d/i.test(t) && NO_WORDS_RX.test(t);
}
// "Is this a bot?", "Who is this?": a question about us, not an answer.
const WHO_RX = /\bwho\s*(?:is|'s|s)\s+(?:this|that)\b|\bwho\s+(?:are|r)\s+(?:you|u)\b|\bhow\s+did\s+you\s+get\s+(?:my|this)\s+(?:number|#)/i;
export function asksWhoWeAre(text = "") {
  const t = plain(text);
  return Boolean(t) && (AI_COMPLAINT_RX.test(t) || (t.length <= 60 && WHO_RX.test(t)));
}
// "Any update?", "Did you get my text?": them asking where we are.
const CHASE_RX = /\b(?:any\s+(?:updates?|news|word|luck|feedback)|did\s+you\s+(?:get|see|receive)\s+my|still\s+interested|where\s+(?:are|do|did)\s+we\s+(?:at|stand|land)|(?:have|did)\s+you\s+heard?\s+(?:anything|back)|following\s+up|checking\s+in)\b/i;
export function chasesUs(text = "") {
  const t = plain(text);
  return Boolean(t) && t.length <= 80 && CHASE_RX.test(t);
}

/**
 * readAnswer({ intent, words, party, stop }) → { stop, no, chased, useful }
 *
 * One answer of theirs, by its intent read and its words where we have them.
 * At most one is true. A buyer's "is it still there?" is interest, so only an
 * agent (or an owner, or a party we don't know) chases.
 */
function readAnswer({ intent = "", words = "", party = "", stop = false } = {}) {
  const t = plain(words);
  if (stop || intent === "opt_out" || (t && stopReply(t))) return { stop: true, no: false, chased: false, useful: false };
  const no = NO_INTENTS.has(intent) || saysNo(t);
  const chased = !no && party !== "investor" && (intent === "status_check" || chasesUs(t));
  const useful = !no && !chased && !NOT_USEFUL_INTENTS.has(intent) && !asksWhoWeAre(t);
  return { stop: false, no, chased, useful };
}
// Every timeline record of a text or email of ours (the union of the
// follow-up clock's SEND_EVENT_TYPES, the follow-up sweep's OUR_LATER_TEXTS
// and the check-in's OUR_TEXT_TYPES). One that names a draft in the ledger is
// that draft's send, already counted; the rest are the next text of ours an
// answer may belong to (review, 2026-12-10: a follow-up or an offer between a
// bot reply and the answer left the answer on the reply).
export const OTHER_SEND_TYPES = [
  "outreach_sent", "outreach_nudge_sent", "outreach_enrolled", "agent_pulse_texted", "pulse_texted", "pass_texted",
  "follow_up_sent", "checkin_sent", "address_chase_sent", "second_look_sent", "offer_sent", "blast_sent",
];
const OTHER_SENDS = new Set(OTHER_SEND_TYPES);
// The promise sweep writes checkin_sent for a request a text already covered,
// or one held again: no text went.
const sentNothing = (e) => e.type === "checkin_sent" && Boolean(e.data?.covered || e.data?.heldAgain);
// Their text is on the timeline when it came (inbound_received) and on the
// answer draft when it was drafted, later when the reply waited (a debounce,
// a batch, the evening audit). A text this long before an answer draft is the
// one that draft read.
export const ANSWER_COVER_MS = 12 * HOUR_MS;

export const pacificDay = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(t));

/**
 * promptVersionOf(promptText, { channel, lane }) → "p<fingerprint>[/<channel>[/<lane>]]", or ""
 *
 * BOT-9: every draft was stamped promptVersion 3 whatever prompt wrote it,
 * so a prompt change could not be read back. `promptText` is the system
 * prompt and the fixed rule blocks of the user message (the reply agent's
 * instructionsStatic), never a contact's own lines, so its fingerprint
 * changes exactly when the rules do. The prompt is not the same for an
 * email or a lot owner, so the channel and lane ride on the version: two
 * versions in use at once read as two lanes, not as a before and after.
 */
export function promptVersionOf(promptText = "", { channel = "", lane = "" } = {}) {
  const h = templateHash(promptText);
  if (!h) return "";
  const clean = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  const ln = clean(lane);
  // draftReply's channel is "sms" unless it says otherwise.
  const ch = clean(channel) || (ln ? "sms" : "");
  return [`p${h}`, ch, ln].filter(Boolean).join("/");
}

// "pabc/sms/owner" → { hash: "pabc", channel: "sms", lane: "owner" }; null for 3 or "none".
const VERSION_RX = /^(p[0-9a-z]+)(?:\/([a-z0-9_]+))?(?:\/([a-z0-9_]+))?$/;
function parseVersion(v) {
  const m = VERSION_RX.exec(String(v || ""));
  return m ? { hash: m[1], channel: m[2] || "", lane: m[3] || "" } : null;
}

const isAnswer = (d) => !(d?.outbound && typeof d.outbound === "object" && !Array.isArray(d.outbound));
const partyOf = (d) => String(d?.party || "unknown");
const intentOf = (d) => String(d?.intent || d?.outbound?.kind || "other");

/**
 * replySignals({ drafts, events }) → { sends, inbound, hands }
 *
 *   drafts  the outbox ledger (store.listReplyDraftLedger), every status:
 *           the sent ones are the texts scored; an answer draft is also
 *           their text, read by its intent
 *   events  text_summary, call_summary, unsubscribed, inbound_received,
 *           house_mentioned, referral_mentioned, hand_reply, and our other
 *           sends (OTHER_SEND_TYPES) that have no draft here
 *
 *   sends    { id, contactId, at, kind: "draft"|"hand"|"other", party, intent, auto, promptVersion }
 *   inbound  { contactId, at, useful, stop, no, chased }
 *   hands    { contactId, at }
 *
 * A hand_reply within BOT_ECHO_MS of a sent draft to the same contact is
 * that draft's own send, which GHL put a user on: not yours.
 */
export function replySignals({ drafts = [], events = [] } = {}) {
  const sends = [], inbound = [], hands = [];
  const ids = new Set();
  const answers = new Map();
  const sentTimes = new Map();
  for (const d of drafts || []) {
    if (!d?.id || !d.contactId) continue;
    ids.add(d.id);
    if (d.status === "sent") {
      const at = ms(d.sentAt);
      if (at != null) {
        sends.push({ id: d.id, contactId: d.contactId, at, kind: "draft", party: partyOf(d), intent: intentOf(d), auto: d.autoSent === true, promptVersion: d.promptVersion ?? null });
        (sentTimes.get(d.contactId) || sentTimes.set(d.contactId, []).get(d.contactId)).push(at);
      }
    }
    if (isAnswer(d) && (d.hasInbound ?? Boolean(String(d.inbound || "").trim())) && d.intent) {
      const at = ms(d.createdAt);
      if (at == null) continue;
      // The lean ledger carries no words; a text_summary naming this draft adds them below.
      const row = { contactId: d.contactId, at, intent: d.intent, party: partyOf(d), ...readAnswer({ intent: d.intent, words: d.inbound, party: partyOf(d) }) };
      answers.set(d.id, row);
      inbound.push(row);
    }
  }
  const botEcho = (contactId, at) => (sentTimes.get(contactId) || []).some((t) => Math.abs(t - at) <= BOT_ECHO_MS);
  const received = [];
  for (const e of events || []) {
    const at = ms(e?.at);
    if (!e?.contactId || at == null) continue;
    const d = e.data || {};
    if (e.type === "hand_reply") {
      if (botEcho(e.contactId, at)) continue;
      hands.push({ contactId: e.contactId, at });
      sends.push({ id: e.id || `hand:${e.contactId}:${at}`, contactId: e.contactId, at, kind: "hand" });
    } else if (OTHER_SENDS.has(e.type)) {
      // A send that names a draft in the ledger (data.draftId, or the offer
      // that went with a reply, ref) is that draft's: counted once, as the draft.
      const mine = (d.draftId && ids.has(d.draftId)) || (e.ref && ids.has(e.ref));
      if (!mine && !sentNothing(e)) sends.push({ id: e.id || `${e.type}:${e.contactId}:${at}`, contactId: e.contactId, at, kind: "other" });
    } else if (e.type === "text_summary") {
      const words = String(d.inbound || "").trim();
      if (!words) continue;
      const known = e.ref ? answers.get(e.ref) : null;
      if (known) {
        // Their words, where the summary kept them, refine the draft's read.
        const r = readAnswer({ intent: known.intent, words, party: known.party, stop: d.intent === "opt_out" });
        const stop = known.stop || r.stop;
        const no = !stop && (known.no || r.no);
        const chased = !stop && !no && (known.chased || r.chased);
        Object.assign(known, { stop, no, chased, useful: !stop && !no && !chased && known.useful && r.useful && usefulReply(e) });
      } else {
        const r = readAnswer({ intent: String(d.intent || ""), words, party: String(e.party || d.party || "") });
        inbound.push({ contactId: e.contactId, at, ...r, useful: r.useful && usefulReply(e) });
      }
    } else if (e.type === "call_summary") {
      if (usefulReply(e)) inbound.push({ contactId: e.contactId, at, stop: false, no: false, chased: false, useful: true });
    } else if (e.type === "unsubscribed") {
      inbound.push({ contactId: e.contactId, at, stop: true, no: false, chased: false, useful: false });
    } else if (e.type === "house_mentioned" || e.type === "referral_mentioned") {
      inbound.push({ contactId: e.contactId, at, stop: false, no: false, chased: false, useful: true });
    } else if (e.type === "inbound_received") {
      // They wrote; what it said is on the draft, when there is one.
      if (!d.noise) received.push({ contactId: e.contactId, at, stop: false, useful: false });
    }
  }
  // An answer draft is dated when it was drafted; their text, when it came.
  // The texts it read (in the ANSWER_COVER_MS before it, not read by an
  // earlier draft) are that one answer, dated by the latest of them, so a
  // text of ours sent between the two takes no credit and the answer counts
  // once (review, 2026-12-10). A text no draft read is an answer of its own.
  const byContact = new Map();
  for (const r of received) (byContact.get(r.contactId) || byContact.set(r.contactId, []).get(r.contactId)).push(r);
  for (const list of byContact.values()) list.sort((a, b) => a.at - b.at);
  for (const a of [...answers.values()].sort((x, y) => x.at - y.at)) {
    const covered = (byContact.get(a.contactId) || []).filter((r) => !r.read && r.at <= a.at && a.at - r.at <= ANSWER_COVER_MS);
    for (const r of covered) r.read = true;
    if (covered.length) a.at = covered.at(-1).at;
  }
  for (const r of received) if (!r.read) inbound.push({ contactId: r.contactId, at: r.at, stop: false, useful: false });
  return { sends, inbound, hands };
}

/**
 * classifySends({ sends, inbound, hands, now, windowMs }) → [{ send, outcome }]
 *
 * Every draft send that has had its full window, with what came of it.
 * The last-touch credit of buildOutreachScorecard: an answer counts for the
 * last text we sent before it (ours by draft, by hand or by a sweep) when
 * that text is a draft and the answer came inside the window.
 */
export function classifySends({ sends = [], inbound = [], hands = [], now = Date.now(), windowMs = OUTCOME_WINDOW_MS } = {}) {
  const byContact = new Map();
  const marks = new Map();
  for (const s of sends || []) {
    if (!s?.contactId || ms(s.at) == null) continue;
    const row = { ...s, at: ms(s.at) };
    (byContact.get(s.contactId) || byContact.set(s.contactId, []).get(s.contactId)).push(row);
    if (row.kind === "draft") marks.set(row, { stop: false, useful: false, no: false, chased: false, replied: false, override: false });
  }
  for (const list of byContact.values()) list.sort((a, b) => a.at - b.at);
  const lastBefore = (contactId, t) => {
    let hit = null;
    for (const s of byContact.get(contactId) || []) { if (s.at < t) hit = s; else break; }
    return hit;
  };
  const credit = (x) => {
    const t = ms(x?.at);
    if (t == null) return null;
    const s = lastBefore(x.contactId, t);
    return s && s.kind === "draft" && t - s.at <= windowMs ? marks.get(s) : null;
  };
  for (const x of inbound || []) {
    const m = credit(x);
    if (!m) continue;
    if (x.stop) m.stop = true;
    else if (x.useful) m.useful = true;
    else if (x.no) m.no = true;
    else if (x.chased) m.chased = true;
    else m.replied = true;
  }
  // A hand text is itself the next text we sent, so an answer after it is
  // credited to it, and the bot's text before it is marked overridden.
  for (const h of hands || []) {
    const m = credit(h);
    if (m) m.override = true;
  }
  const out = [];
  for (const [send, m] of marks) {
    if (send.at > now - windowMs) continue;
    // Something useful in the window outweighs a no or a chase before it,
    // and what they said outweighs you stepping in.
    const outcome = m.stop ? "stop" : m.useful ? "useful" : m.no ? "no" : m.chased ? "chased" : m.override ? "override" : m.replied ? "replied" : "silence";
    out.push({ send, outcome });
  }
  return out;
}

const blank = () => ({ n: 0, auto: 0, useful: 0, stop: 0, no: 0, chased: 0, override: 0, replied: 0, silence: 0 });
const add = (cell, { send, outcome }) => { cell.n++; if (send.auto) cell.auto++; cell[outcome]++; };
function finish(cell, minN) {
  return { ...cell, rates: { useful: pct(cell.useful, cell.n), stop: pct(cell.stop, cell.n), no: pct(cell.no, cell.n), chased: pct(cell.chased, cell.n), override: pct(cell.override, cell.n), silence: pct(cell.silence, cell.n) }, small: cell.n < minN };
}

/**
 * outcomeCard(scored, { now, days, minN, capped }) → the card
 *
 *   capped  the reads that hit their ceiling: ["drafts"] (newest first, so
 *           the oldest days are thin), ["timeline"] (oldest first, so the
 *           newest days' answers are missing); true is the drafts
 *
 *   { generatedAt, from, through, days, windowHours, n, capped, cappedBy, minN, totals,
 *     byParty: { [party]: { [intent]: cell } }, byPrompt: [cell + { party, version, firstAt, lastAt }] }
 *   cell { n, auto, useful, stop, no, chased, override, replied, silence, rates, small }
 *
 * `from`..`through` is when the scored texts went: the last `days`, less the
 * newest 72 hours, which are still waiting for their answers.
 */
export function outcomeCard(scored = [], { now = Date.now(), days = OUTCOME_DAYS, minN = OUTCOME_MIN_N, windowMs = OUTCOME_WINDOW_MS, capped = false } = {}) {
  const from = now - days * DAY_MS;
  const through = now - windowMs;
  const totals = blank();
  const byParty = {};
  const prompts = new Map();
  for (const x of scored || []) {
    if (x.send.at < from || x.send.at > through) continue;
    add(totals, x);
    const p = (byParty[x.send.party] = byParty[x.send.party] || {});
    add((p[x.send.intent] = p[x.send.intent] || blank()), x);
    const v = x.send.promptVersion == null || x.send.promptVersion === "" ? "none" : String(x.send.promptVersion);
    const key = `${x.send.party}:${v}`;
    const g = prompts.get(key) || { ...blank(), party: x.send.party, version: v, firstAt: x.send.at, lastAt: x.send.at };
    add(g, x);
    g.firstAt = Math.min(g.firstAt, x.send.at); g.lastAt = Math.max(g.lastAt, x.send.at);
    prompts.set(key, g);
  }
  const parties = {};
  for (const [party, intents] of Object.entries(byParty)) {
    parties[party] = Object.fromEntries(Object.entries(intents).map(([k, c]) => [k, finish(c, minN)]));
  }
  const byPrompt = [...prompts.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, 12)
    .map((g) => ({ ...finish(g, minN), firstAt: new Date(g.firstAt).toISOString(), lastAt: new Date(g.lastAt).toISOString() }));
  const cappedBy = Array.isArray(capped) ? capped.filter(Boolean).map(String) : capped ? ["drafts"] : [];
  return {
    generatedAt: new Date(now).toISOString(), from: new Date(from).toISOString(), through: new Date(through).toISOString(),
    days, windowHours: Math.round(windowMs / HOUR_MS), n: totals.n, capped: cappedBy.length > 0, cappedBy, minN, totals: finish(totals, minN), byParty: parties, byPrompt,
  };
}

// The parties as the drafts columns count them (shared/conversation-ai.js
// draftStats): a lot owner, or any party it doesn't know, is an agent.
const statsParty = (p) => (PARTIES.includes(p) || p === "unknown" ? p : "agent");

/**
 * outcomeRows(card, graduation) → { cell(party, intent), rest: [{ party, intent, cell }] }
 *
 * What the History page shows. `cell` is a graduation row's outcomes, with
 * the parties folded as its drafts column folds them, so one row describes
 * one set of texts. `rest` is every party and intent the card scored that no
 * graduation row lists (a lot owner's texts, the check-ins, the audit's own
 * texts, an unknown party), each under its own party, most texts first.
 */
export function outcomeRows(card, graduation) {
  const minN = Number(card?.minN) || OUTCOME_MIN_N;
  const listed = new Set();
  for (const [party, rows] of Object.entries(graduation?.byParty || {})) for (const r of rows || []) listed.add(`${party}:${r.intent}`);
  const folded = new Map();
  const rest = [];
  for (const [party, intents] of Object.entries(card?.byParty || {})) {
    for (const [intent, c] of Object.entries(intents || {})) {
      const key = `${statsParty(party)}:${intent}`;
      if (!listed.has(key)) { rest.push({ party, intent, cell: c }); continue; }
      const sum = folded.get(key) || blank();
      for (const k of Object.keys(sum)) sum[k] += Number(c[k]) || 0;
      folded.set(key, sum);
    }
  }
  rest.sort((a, b) => (b.cell.n - a.cell.n) || `${a.party}:${a.intent}`.localeCompare(`${b.party}:${b.intent}`));
  return { cell: (party, intent) => (folded.has(`${party}:${intent}`) ? finish(folded.get(`${party}:${intent}`), minN) : null), rest };
}

const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const shortDay = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
// The newer counts go on the end, so a row kept before them reads the same.
const cellArr = (c) => [c.n, c.useful, c.stop, c.override, c.replied, c.no, c.chased];

/**
 * dailyRows({ scored, sends, offers, now, days, windowMs }) → { [day]: row }
 *
 * One Pacific day each, for the cursor's history (L8). A day's outcomes are
 * written once all its texts have had their 72 hours; its counts once the
 * day is over.
 *
 *   row  { out: { all: [n, useful, stop, override, replied, no, chased], byIntent: { "party:intent": [...] } },
 *          machine, person, hand, numbersOut }
 *   machine/person  drafts sent by the machine / by a person that day
 *   hand            texts you typed yourself (hand_reply)
 *   numbersOut      offers whose number first went out that day
 */
export function dailyRows({ scored = [], sends = [], offers = [], now = Date.now(), days = OUTCOME_DAYS, windowMs = OUTCOME_WINDOW_MS } = {}) {
  // Whole days only: the read starts part-way through its first day, and a
  // part of a day would overwrite the whole one an earlier night kept.
  const first = addDays(pacificDay(now - days * DAY_MS), 1);
  const today = pacificDay(now);
  // A day is whole for outcomes when a text sent at its last minute has had
  // its window: the day of (now - window) is still open, and so is the one before
  // it if any of its texts are younger than the window.
  const ripe = pacificDay(now - windowMs - DAY_MS);
  const rows = {};
  const row = (day) => (rows[day] = rows[day] || {});
  const outOf = (day) => { const r = row(day); return (r.out = r.out || { all: blank(), byIntent: {} }); };
  for (const x of scored || []) {
    const day = pacificDay(x.send.at);
    if (day < first || day > ripe) continue;
    const o = outOf(day);
    add(o.all, x);
    const k = `${x.send.party}:${x.send.intent}`;
    add((o.byIntent[k] = o.byIntent[k] || blank()), x);
  }
  for (const s of sends || []) {
    const t = ms(s?.at);
    if (t == null) continue;
    const day = pacificDay(t);
    if (day < first || day >= today) continue;
    const r = row(day);
    const k = s.kind === "hand" ? "hand" : s.kind === "draft" ? (s.auto ? "machine" : "person") : null;
    if (k) r[k] = (r[k] || 0) + 1;
  }
  for (const o of offers || []) {
    if (!wasSent(o)) continue;
    const t = offerSentAt(o);
    if (t == null) continue;
    const day = pacificDay(t);
    if (day < first || day >= today) continue;
    const r = row(day);
    r.numbersOut = (r.numbersOut || 0) + 1;
  }
  for (const r of Object.values(rows)) {
    if (r.out) r.out = { all: cellArr(r.out.all), byIntent: Object.fromEntries(Object.entries(r.out.byIntent).map(([k, c]) => [k, cellArr(c)])) };
    for (const k of ["machine", "person", "hand", "numbersOut"]) r[k] = r[k] || 0;
  }
  return rows;
}

/**
 * mergeHistory(history, rows, { now, held, keep }) → [{ day, ... }], oldest first
 *
 * The day rows worked out tonight replace those days' rows (the read covers
 * the last OUTCOME_DAYS, so an older day keeps what it was given); today's
 * row carries the held replies waiting as the read found them. Days past
 * `keep` fall off.
 */
export function mergeHistory(history = [], rows = {}, { now = Date.now(), held = null, keep = HISTORY_DAYS } = {}) {
  const byDay = new Map((Array.isArray(history) ? history : []).filter((h) => h?.day).map((h) => [h.day, { ...h }]));
  for (const [day, r] of Object.entries(rows || {})) byDay.set(day, { ...(byDay.get(day) || {}), day, ...r });
  const today = pacificDay(now);
  if (Number.isFinite(held)) byDay.set(today, { ...(byDay.get(today) || { day: today }), held });
  const cutoff = pacificDay(now - (keep - 1) * DAY_MS);
  return [...byDay.values()].filter((h) => h.day >= cutoff).sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * outcomeTrend(history, { weeks }) → { weeks: [week], line }
 *
 *   week  { from, to, n, useful, no, chased, stop, override, numbersOut, machineShare, held }
 *         (rates in whole per cent, null where the week had none)
 *
 * Seven-day weeks ending on the newest day with outcomes, oldest first, and
 * one line of text that reads them across: "useful answer 12% → 19% · …".
 */
export function outcomeTrend(history = [], { weeks = 4 } = {}) {
  const list = (Array.isArray(history) ? history : []).filter((h) => h?.day);
  if (!list.length) return { weeks: [], line: "" };
  const withOut = list.filter((h) => h.out?.all?.[0] > 0);
  const end = (withOut.at(-1) || list.at(-1)).day;
  const out = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const to = addDays(end, -7 * w);
    const from = addDays(to, -6);
    const days = list.filter((h) => h.day >= from && h.day <= to);
    if (!days.length) continue;
    const sum = (f) => days.reduce((a, h) => a + (Number(f(h)) || 0), 0);
    const n = sum((h) => h.out?.all?.[0]);
    const machine = sum((h) => h.machine), all = machine + sum((h) => h.person) + sum((h) => h.hand);
    const held = days.filter((h) => Number.isFinite(h.held)).at(-1)?.held ?? null;
    // A week whose rows were all kept before a count existed has no rate for it.
    const kept = (k) => days.some((h) => h.out?.all?.[0] > 0 && h.out.all.length > k);
    const r = (k) => (n > 0 && kept(k) ? Math.round((sum((h) => h.out?.all?.[k]) / n) * 100) : null);
    out.push({ from, to, n, useful: r(1), no: r(5), chased: r(6), stop: r(2), override: r(3), numbersOut: sum((h) => h.numbersOut), machineShare: all > 0 ? Math.round((machine / all) * 100) : null, held });
  }
  if (!out.length) return { weeks: [], line: "" };
  const across = (k, unit = "") => out.map((w) => (w[k] == null ? "—" : `${w[k]}${unit}`)).join(" → ");
  const line = `${out.length === 1 ? "Week" : `${out.length} weeks`} to ${shortDay(out.at(-1).to)}, oldest first: `
    + [`useful answer ${across("useful", "%")}`, `said no ${across("no", "%")}`, `they chased ${across("chased", "%")}`, `STOP ${across("stop", "%")}`, `you stepped in ${across("override", "%")}`,
      `texts scored ${across("n")}`, `numbers out ${across("numbersOut")}`, `machine share ${across("machineShare", "%")}`, `held waiting ${across("held")}`].join(" · ");
  return { weeks: out, line };
}

/**
 * outcomeWindowNote(card) → "texts sent Nov 12 to Dec 7, each given 72 hours: 3,210 scored"
 *
 * What the card covers, said plainly beside the graduation table.
 */
export function outcomeWindowNote(card) {
  if (!card?.from || !card?.through) return "";
  const d = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
  const n = Number(card.n || 0).toLocaleString("en-US");
  // The ledger is read newest first and the timeline oldest first, so a
  // ceiling thins opposite ends.
  const by = Array.isArray(card.cappedBy) ? card.cappedBy : card.capped ? ["drafts"] : [];
  const thin = [
    by.includes("drafts") ? "the draft read was capped, so the oldest days are thin" : "",
    by.includes("timeline") ? "the timeline read was capped, so the newest days' answers are missing" : "",
  ].filter(Boolean).join("; ");
  return `texts sent ${d(card.from)} to ${d(card.through)}, each given ${card.windowHours || 72} hours: ${n} scored${thin ? ` (${thin})` : ""}`;
}

/**
 * promptLine(byPrompt, { partyLabel, max }) → "Listing agent, by text, prompt p1x2y3 (Dec 10 on): 120 scored, 18% useful, 2% STOP, 6% you · …"
 *
 * The card's prompt groups as one line: how the same intent mix fared
 * before and after a prompt change. Each party, lane and channel has its own
 * prompt, so its versions sit together, newest first, and the lane and
 * channel are named. A number (3) is a draft from before the fingerprint
 * (2026-12-10) or a fixed text no prompt wrote.
 */
const LANE_WORDS = { owner: "lot owners", builder: "builders" };
const CHANNEL_WORDS = { sms: "by text", email: "by email" };
export function promptLine(byPrompt = [], { partyLabel = {}, max = 6 } = {}) {
  const d = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
  const groups = (Array.isArray(byPrompt) ? byPrompt : []).map((g) => {
    const v = parseVersion(g.version);
    return { g, v, slot: `${g.party}|${v ? `${v.channel}|${v.lane}` : "-"}` };
  });
  // A slot's place is its newest version's; within it, newest first.
  const newest = new Map();
  for (const x of groups) newest.set(x.slot, Math.max(newest.get(x.slot) || 0, Date.parse(x.g.lastAt) || 0));
  groups.sort((a, b) => (newest.get(b.slot) - newest.get(a.slot)) || a.slot.localeCompare(b.slot) || ((Date.parse(b.g.lastAt) || 0) - (Date.parse(a.g.lastAt) || 0)));
  return groups.slice(0, max).map(({ g, v }) => {
    const who = [partyLabel[g.party] || g.party, v && [LANE_WORDS[v.lane] || (v.lane ? `${v.lane} lane` : ""), CHANNEL_WORDS[v.channel] || (v.channel ? `by ${v.channel}` : "")].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const name = v ? `prompt ${v.hash} (${d(g.firstAt)} on)` : `version ${g.version}, no prompt fingerprint`;
    const r = g.rates || {};
    return `${who}, ${name}: ${g.n} scored, ${r.useful ?? "—"}% useful, ${r.stop ?? "—"}% STOP, ${r.override ?? "—"}% you`;
  }).join(" · ");
}
