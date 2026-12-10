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
export const OUTCOMES = ["useful", "stop", "override", "replied", "silence"];
export const OUTCOME_LABEL = { useful: "useful answer", stop: "STOP", override: "you stepped in", replied: "answered, nothing in it", silence: "no answer" };

// The intents of an answer that say nothing (shared/flow.js usefulReply).
const NOT_USEFUL_INTENTS = new Set(["opt_out", "other", "small_talk"]);
// The machine's own texts that went without a draft row behind them.
const OTHER_SEND_TYPES = new Set(["outreach_sent", "outreach_nudge_sent", "agent_pulse_texted"]);

export const pacificDay = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(t));

/**
 * promptVersionOf(systemPrompt) → "p" + a short stable fingerprint of the text, or ""
 *
 * BOT-9: every draft was stamped promptVersion 3 whatever prompt wrote it,
 * so a prompt change could not be read back. The system prompt is built
 * from the code's text and the saved playbook only (no contact in it), so
 * its fingerprint changes exactly when the prompt does.
 */
export function promptVersionOf(systemPrompt = "") {
  const h = templateHash(systemPrompt);
  return h ? `p${h}` : "";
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
 *           house_mentioned, referral_mentioned, hand_reply, and the
 *           machine's sends (outreach_sent, outreach_nudge_sent,
 *           agent_pulse_texted) that have no draft here
 *
 *   sends    { id, contactId, at, kind: "draft"|"hand"|"other", party, intent, auto, promptVersion }
 *   inbound  { contactId, at, useful, stop }
 *   hands    { contactId, at }
 */
export function replySignals({ drafts = [], events = [] } = {}) {
  const sends = [], inbound = [], hands = [];
  const ids = new Set();
  const answers = new Map();
  for (const d of drafts || []) {
    if (!d?.id || !d.contactId) continue;
    ids.add(d.id);
    if (d.status === "sent") {
      const at = ms(d.sentAt);
      if (at != null) sends.push({ id: d.id, contactId: d.contactId, at, kind: "draft", party: partyOf(d), intent: intentOf(d), auto: d.autoSent === true, promptVersion: d.promptVersion ?? null });
    }
    if (isAnswer(d) && (d.hasInbound ?? Boolean(String(d.inbound || "").trim())) && d.intent) {
      const at = ms(d.createdAt);
      if (at == null) continue;
      const stop = d.intent === "opt_out";
      const row = { contactId: d.contactId, at, stop, useful: !stop && !NOT_USEFUL_INTENTS.has(d.intent) };
      answers.set(d.id, row);
      inbound.push(row);
    }
  }
  for (const e of events || []) {
    const at = ms(e?.at);
    if (!e?.contactId || at == null) continue;
    const d = e.data || {};
    if (e.type === "hand_reply") {
      hands.push({ contactId: e.contactId, at });
      sends.push({ id: e.id || `hand:${e.contactId}:${at}`, contactId: e.contactId, at, kind: "hand" });
    } else if (OTHER_SEND_TYPES.has(e.type)) {
      if (!d.draftId || !ids.has(d.draftId)) sends.push({ id: e.id || `${e.type}:${e.contactId}:${at}`, contactId: e.contactId, at, kind: "other" });
    } else if (e.type === "text_summary") {
      const words = String(d.inbound || "").trim();
      const stop = d.intent === "opt_out" || stopReply(words);
      const useful = !stop && Boolean(words) && usefulReply(e);
      const known = e.ref ? answers.get(e.ref) : null;
      // Their words, where the summary kept them, refine the draft's read.
      if (known) { known.stop = known.stop || stop; known.useful = !known.stop && known.useful && (!words || useful); }
      else if (words) inbound.push({ contactId: e.contactId, at, stop, useful });
    } else if (e.type === "call_summary") {
      if (usefulReply(e)) inbound.push({ contactId: e.contactId, at, stop: false, useful: true });
    } else if (e.type === "unsubscribed") {
      inbound.push({ contactId: e.contactId, at, stop: true, useful: false });
    } else if (e.type === "house_mentioned" || e.type === "referral_mentioned") {
      inbound.push({ contactId: e.contactId, at, stop: false, useful: true });
    } else if (e.type === "inbound_received") {
      // They wrote; what it said is on the draft, when there is one.
      if (!d.noise) inbound.push({ contactId: e.contactId, at, stop: false, useful: false });
    }
  }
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
    if (row.kind === "draft") marks.set(row, { stop: false, useful: false, replied: false, override: false });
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
    const outcome = m.stop ? "stop" : m.useful ? "useful" : m.override ? "override" : m.replied ? "replied" : "silence";
    out.push({ send, outcome });
  }
  return out;
}

const blank = () => ({ n: 0, auto: 0, useful: 0, stop: 0, override: 0, replied: 0, silence: 0 });
const add = (cell, { send, outcome }) => { cell.n++; if (send.auto) cell.auto++; cell[outcome]++; };
function finish(cell, minN) {
  return { ...cell, rates: { useful: pct(cell.useful, cell.n), stop: pct(cell.stop, cell.n), override: pct(cell.override, cell.n), silence: pct(cell.silence, cell.n) }, small: cell.n < minN };
}

/**
 * outcomeCard(scored, { now, days, minN, capped }) → the card
 *
 *   { generatedAt, from, through, days, windowHours, n, capped, totals,
 *     byParty: { [party]: { [intent]: cell } }, byPrompt: [cell + { party, version, firstAt, lastAt }] }
 *   cell { n, auto, useful, stop, override, replied, silence, rates, small }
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
  return {
    generatedAt: new Date(now).toISOString(), from: new Date(from).toISOString(), through: new Date(through).toISOString(),
    days, windowHours: Math.round(windowMs / HOUR_MS), n: totals.n, capped: Boolean(capped), totals: finish(totals, minN), byParty: parties, byPrompt,
  };
}

const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const shortDay = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const cellArr = (c) => [c.n, c.useful, c.stop, c.override, c.replied];

/**
 * dailyRows({ scored, sends, offers, now, days, windowMs }) → { [day]: row }
 *
 * One Pacific day each, for the cursor's history (L8). A day's outcomes are
 * written once all its texts have had their 72 hours; its counts once the
 * day is over.
 *
 *   row  { out: { all: [n, useful, stop, override, replied], byIntent: { "party:intent": [...] } },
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
 *   week  { from, to, n, useful, stop, override, numbersOut, machineShare, held }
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
    const r = (k) => (n > 0 ? Math.round((sum((h) => h.out?.all?.[k]) / n) * 100) : null);
    out.push({ from, to, n, useful: r(1), stop: r(2), override: r(3), numbersOut: sum((h) => h.numbersOut), machineShare: all > 0 ? Math.round((machine / all) * 100) : null, held });
  }
  if (!out.length) return { weeks: [], line: "" };
  const across = (k, unit = "") => out.map((w) => (w[k] == null ? "—" : `${w[k]}${unit}`)).join(" → ");
  const line = `${out.length === 1 ? "Week" : `${out.length} weeks`} to ${shortDay(out.at(-1).to)}, oldest first: `
    + [`useful answer ${across("useful", "%")}`, `STOP ${across("stop", "%")}`, `you stepped in ${across("override", "%")}`,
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
  return `texts sent ${d(card.from)} to ${d(card.through)}, each given ${card.windowHours || 72} hours: ${n} scored${card.capped ? " (the read was capped, so the oldest days are thin)" : ""}`;
}

/**
 * promptLine(byPrompt, { partyLabel, max }) → "Listing agents, prompt p1x2y3 (Dec 10 on): 120 scored, 18% useful, 2% STOP, 6% you · …"
 *
 * The card's prompt groups, newest first, as one line: how the same intent
 * mix fared before and after a prompt change. A number (3) is a draft from
 * before the fingerprint (2026-12-10) or a fixed text no prompt wrote.
 */
export function promptLine(byPrompt = [], { partyLabel = {}, max = 4 } = {}) {
  const d = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
  return (Array.isArray(byPrompt) ? byPrompt : []).slice(0, max).map((g) => {
    const who = partyLabel[g.party] || g.party;
    const name = /^p[0-9a-z]+$/.test(g.version) ? `prompt ${g.version} (${d(g.firstAt)} on)` : `version ${g.version}, no prompt fingerprint`;
    const r = g.rates || {};
    return `${who}, ${name}: ${g.n} scored, ${r.useful ?? "—"}% useful, ${r.stop ?? "—"}% STOP, ${r.override ?? "—"}% you`;
  }).join(" · ");
}
