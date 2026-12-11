// reply-outcomes.js — what happened after each text the bot sent: the
// nightly read (audit 2026-12-10, L1, L8, BOTOUT-7, ARC-10).
//
// Graduation counts Matt's verdicts, and he sends no drafts from the app, so
// no intent could be shown to work or to fail. Once a night at 5am Pacific,
// after the text scoreboard, this reads the outbox ledger and the timeline
// for the last OUTCOME_DAYS and judges every sent draft by what came of it
// in 72 hours (shared/reply-outcomes.js has the arithmetic). The card is kept
// on the job cursor ("replyOutcomes", doc.last.card) for the Conversation AI
// history, and each day's numbers go on doc.history (90 days) beside the
// baselines: numbers out, the machine's share of our texts, and the held
// replies waiting. Pages read the kept card; nothing is worked out when a
// page opens (heavy reads on request knocked the broker over on 11-09).
//
// The ledger is read lean (store.listReplyDraftLedger), not the 1,000 whole
// drafts the history route reads: at about 310 drafts a day those cover three
// days, and a text needs 72 hours before it can be judged.
//
// REPORT ONLY, and off until conversationAi.outcomes.enabled. It sends
// nothing, spends nothing (no model, no paid API), and changes no gate,
// allowlist or graduation. Gated like every daily job (daily-gate.js, the
// nightly audit's pattern): the cursor is written before the run, a run that
// died is retried once it is stale, and the day's tries are capped. No
// names, phones or message text are read into the card or logged.

import {
  replySignals, classifySends, outcomeCard, dailyRows, mergeHistory, outcomeTrend, outcomeWindowNote, OUTCOME_DAYS, HISTORY_DAYS, OTHER_SEND_TYPES,
} from "./shared/reply-outcomes.js";
import { normalizeConversationAi } from "./shared/conversation-ai.js";
import { allEventsSince } from "./contact-events.js";
import { claimDailyRun } from "./daily-gate.js";
import { workHour } from "./outreach-sweep.js";
import { store as defaultStore } from "./store.js";

export const CURSOR_NAME = "replyOutcomes";
// 5am Pacific: after the text scoreboard (4am), before anyone is texting.
export const OUTCOMES_HOUR = 5;
export const RETRY_WINDOW_HOURS = 3;
export const MAX_DAILY_TRIES = 3;
// A draft is sent after it is written, and the ledger is read by when it was
// written: two days more, so a text written before the window and sent in it
// is there.
export const READ_PAD_DAYS = 2;
// What one night may read, at most.
export const LEDGER_LIMIT = 50000;
export const EVENT_CEILING = 100000;
export const OUTCOME_EVENT_TYPES = [
  "text_summary", "call_summary", "unsubscribed", "inbound_received", "house_mentioned", "referral_mentioned", "hand_reply",
  // Every text of ours an answer may belong to (a follow-up, an offer, a check-in, a blast).
  ...OTHER_SEND_TYPES,
];

const DAY_MS = 86400000;
const iso = (t) => new Date(t).toISOString();
const inFlight = new Set();

/**
 * runReplyOutcomes({ store, locationId, now }) → { card, rows, held, truncated }
 *
 * One read of each: the outbox ledger, the timeline's answers, hand texts
 * and machine sends, the offer book (for numbers out), and the held count.
 */
export async function runReplyOutcomes({ store = defaultStore, locationId, now = Date.now() }) {
  const since = iso(now - (OUTCOME_DAYS + READ_PAD_DAYS) * DAY_MS);
  const [drafts, eventsRead, offers, held] = await Promise.all([
    store.listReplyDraftLedger(locationId, { since, limit: LEDGER_LIMIT }),
    allEventsSince(store, locationId, since, { types: OUTCOME_EVENT_TYPES }, { ceiling: EVENT_CEILING }),
    store.listOffers(locationId, { limit: 5000, lean: true }).catch(() => []),
    Promise.resolve(store.countReplyDrafts?.(locationId, { status: "draft" })).catch(() => null),
  ]);
  // The ledger is read newest first and the timeline oldest first: each
  // ceiling thins a different end, and the card says which.
  const capped = [(drafts || []).length >= LEDGER_LIMIT ? "drafts" : "", eventsRead.truncated ? "timeline" : ""].filter(Boolean);
  const signals = replySignals({ drafts, events: eventsRead.events || [] });
  const scored = classifySends({ ...signals, now });
  const card = outcomeCard(scored, { now, capped });
  const rows = dailyRows({ scored, sends: signals.sends, offers, now });
  return { card, rows, held: Number.isFinite(held) ? held : null, truncated: capped.length > 0 };
}

/**
 * maybeRunReplyOutcomes({ store, locationId, saved, now, deps }) → the run's summary, or null
 *
 * The tick's decision: off unless conversationAi.outcomes.enabled; once a
 * day from OUTCOMES_HOUR (Pacific), a failed or vanished run retried through
 * the window, never twice a day.
 */
export async function maybeRunReplyOutcomes({ store = defaultStore, locationId, saved = {}, now = Date.now(), deps = {} }) {
  const config = normalizeConversationAi(saved?.conversationAi);
  if (!config.outcomes?.enabled) return null;
  const gate = await claimDailyRun({
    store, locationId, cursorName: CURSOR_NAME, now, hourNow: workHour(now), startHour: OUTCOMES_HOUR, windowHours: RETRY_WINDOW_HOURS,
    running: inFlight.has(locationId), maxTries: MAX_DAILY_TRIES,
  });
  if (!gate.go) return null;
  inFlight.add(locationId);
  const build = deps.build || runReplyOutcomes;
  try {
    const { card, rows, held, truncated } = await build({ store, locationId, now });
    const cursor = await store.getJobCursor?.(locationId, CURSOR_NAME).catch(() => null);
    const { run: _run, ...doc } = cursor?.doc || {};
    const history = mergeHistory(doc.history, rows, { now, held });
    const last = { at: iso(now), finishedAt: iso(Date.now()), status: "done", card };
    await store.setJobCursor?.(locationId, CURSOR_NAME, { at: cursor?.at || iso(now), doc: { ...doc, history, last, failed: false, error: null } });
    return { ran: true, scored: card.n, days: history.length, truncated: Boolean(truncated) };
  } catch (e) {
    const error = String(e?.message || e).slice(0, 300);
    // The last good card and the history stay for the page; the failure asks for a retry.
    const cursor = await store.getJobCursor?.(locationId, CURSOR_NAME).catch(() => null);
    const { run: _run, ...doc } = cursor?.doc || {};
    await store.setJobCursor?.(locationId, CURSOR_NAME, { at: cursor?.at || iso(now), doc: { ...doc, last: { ...(doc.last || {}), status: "error", error, at: iso(now) }, failed: true, error } }).catch(() => {});
    return { ran: false, error };
  } finally {
    inFlight.delete(locationId);
  }
}

/**
 * storedReplyOutcomes({ store, locationId }) → { card, at, status, error, note, trend, historyDays } | null
 *
 * What the Conversation AI history shows: the kept card, what it covers in
 * words, and the four-week trend from the history as one line.
 */
export async function storedReplyOutcomes({ store = defaultStore, locationId }) {
  const c = await store.getJobCursor?.(locationId, CURSOR_NAME).catch(() => null);
  const doc = c?.doc;
  if (!doc?.last && !doc?.history?.length) return null;
  const last = doc.last || {};
  const card = last.card || null;
  return {
    card, at: last.finishedAt || last.at || c.at || null, status: last.status || null, error: last.error || null,
    note: outcomeWindowNote(card), trend: outcomeTrend(doc.history || []), historyDays: (doc.history || []).length, keepDays: HISTORY_DAYS,
  };
}

/** _resetInFlight() — tests. */
export function _resetInFlight() { inFlight.clear(); }
