// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// needs-matt.js — the few things only Matt can do, as a GHL stage.
//
// Matt, 2026-10-22, after the follow-up audit: "Can we just have another
// stage in GHL opp pipeline as a catch all for everything else. But I want
// it minimize what those things are and have the app handle most things …
// Instead of ping to me they land there." Today is gone (2026-10-20) and the
// ping workflow was never built, so an acceptance sat 15 hours, three
// counters up to 46, and an agreed number a week, with nothing telling him.
//
// The agent's Acquisitions card moves to a stage named "Needs Matt" while one
// of these is open, and back to where the offers put it once it's done:
//
//   yes        they said yes (an acceptance held for him, a yes after we
//              passed) or agreed a number he hasn't approved; since
//              2026-11-09 also a held reply that quotes our terms back or
//              says they're writing it up, and that same yes on a house our
//              row says is closed, until a person acts on it
//   paper      paper to sign, a pre-contract warning, a hand-off only he
//              can do, an answer only he has; since 2026-11-09 also proof
//              of funds asked, the terms asked on a house where our number
//              is out, and a call we owe after they sent terms; since
//              2026-11-23 a reply held for turning down land, a lot, a
//              teardown or a multi-unit, or for a canned close-out on a
//              house they handed us (shared/lane-holds.js)
//              since 2026-12-10, while conversationAi.heldToNeedsMatt is on,
//              a reply to an agent's text held for a person (the model's
//              needsHuman, or a gate that says it's a person's call) after
//              HELD_REPLY_WAIT_HOURS working hours, and a reply that sent
//              with needsHuman set (flaggedSentRows); see heldReplyReason
//              since 2026-12-12, while heldToNeedsMatt.stranded is on too,
//              an ask of theirs held for a reason nobody is told about
//              (shared/stranded-asks.js), and a call about their counter
//              that nobody returned (counterCallRows)
//   price      a house an agent surfaced that has waited PRICE_WAIT_HOURS
//              for his number, or their number on a house we never priced.
//              PASS_AFTER_HOURS working hours after it landed (weekdays,
//              not his days off), still unpriced, the runner passes it and
//              the pass note tells the agent. A house the offer engine priced
//              at grade A or B is never passed by that clock (Matt,
//              2026-11-10): it waits for him with the engine's number on the
//              card. A grade-C number passes like an unpriced house
//
// Everything else stays the machine's: counters (the bot holds our number,
// Matt 2026-10-22), booked calls (booking), calls (the GHL dialer,
// desk.ghlCalls), passes (the pass note), promises (the promise sweep), held
// check-ins (the gates), closing tasks (the card sits in Contract), buyers
// (Deals). Keep this list short: a stage that fills up is one nobody reads.
//
// Pure. The runner is ghl-broker/needs-matt.js; the stage move is
// shared/ghl-stages.js planCard's `needsMatt`.

import { ownerOf, closeSignalFor, termsCallOwed, offerIsOut, houseRowsOf } from "./hand-off.js";
import { isCounterDraft, CALL_INTENTS } from "./desk.js";
import { houseKey, lastSentAt } from "./current-offer.js";
import { sendWorked } from "./offer-stage.js";
import { effectiveStatus } from "./offer-status.js";
import { callEventConnected } from "./talked-to.js";
import { saysTurnkey, saysCosmeticOnly, workBudgetIn } from "./flip-read.js";
import { hasHouseNumber } from "./mentioned-houses.js";
import { isOffMarket } from "./off-market.js";
import { workingHoursBetween, addWorkingHours, WORK_TZ } from "./paper-follows.js";
import { LANE_HOLD_RX, CLOSE_OUT_RX } from "./lane-holds.js";
import { asksOurNumber } from "./conversation-ai.js";
import { askConflict } from "./evidence-conflicts.js";
import { strandedAskOf, STRANDED_REASONS } from "./stranded-asks.js";

export const NEEDS_MATT_STAGE_RX = /^needs\s+matt\b/i;
export const NEEDS_MATT_STAGE_NAME = "Needs Matt";
export const PRICE_WAIT_HOURS = 24;
// Matt, 2026-10-22: "Land, then bot passes." Three days on the stage: working days since
// 2026-11-10 (18 of the 43 houses it passed in 16 days had waited over a weekend).
export const PASS_AFTER_HOURS = 72;
export const NEEDS_MATT_CURSOR = "needsMatt";
export const NEEDS_MATT_EVENT = "needs_matt_noted";

// Most pressing first: one per agent, the top one names the card's note.
export const NEEDS_MATT_KINDS = Object.freeze(["yes", "paper", "price"]);
const RANK = Object.fromEntries(NEEDS_MATT_KINDS.map((k, i) => [k, i]));
// A held reply (or a flagged sent one) only lands for an agent with nothing
// else on the card: it never pushes a price card off the pass clock.
const HELD_REASONS = new Set(["held_reply", "sent_flagged", ...STRANDED_REASONS]);
const rankOf = (kind, reason) => (HELD_REASONS.has(reason) ? NEEDS_MATT_KINDS.length : RANK[kind]);

// Held replies (the 2026-12-10 audit, BOTOUT-2, MO-1, BOT-5): 89 held replies
// had a text of theirs waiting, a median of 8 days, and 8 reached Needs Matt.
// Behind conversationAi.heldToNeedsMatt, off until Matt switches it on.
//   HELD_REPLY_WAIT_HOURS  working hours (weekdays, not his days off) a held
//                          reply waits on the Desk before it lands
//   HELD_REPLY_MAX_DAYS    older than this it never lands, and one that
//                          landed drops off (the draft stays on the Desk):
//                          the 30- and 45-day backlog would bury the stage
//   FLAGGED_SENT_DAYS      a sent reply the bot flagged for a person stays
//                          this long at most (less if the read's last 1000
//                          drafts reach back less far)
export const HELD_REPLY_WAIT_HOURS = 4;
export const HELD_REPLY_MAX_DAYS = 14;
export const FLAGGED_SENT_DAYS = 7;

// Pipeline row kinds that are his on sight (hand-off.js says "ping" for
// them; buyers' and closing rows stay on Deals). `undelivered`: our answer
// to their text never arrived (shared/delivery.js undeliveredAnswers, read by
// ghl-broker/needs-matt.js while the delivery check is on, 2026-11-09). The
// machine never resends an answer, so a call or an email is his.
const PAPER_KINDS = new Set(["paper_to_sign", "pre_contract", "handoff", "undelivered"]);
// A house waiting on his number: the draft he prices, a number we owe.
const PRICE_KINDS = new Set(["price_it", "number_owed"]);

const HOUR_MS = 3600000;
// The counter band found no offer to answer: nothing of ours went out on it.
const noNumberOfOurs = (d) => d?.exception?.kind === "counter_band"
  && (d.exception.checks || []).some((c) => c?.name === "offer_live" && c.ok === false);
const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };
// A redraft of the same text (the audit, the daytime pass) carries the first
// draft's time as `waitingSince` (reply-agent.js): the wait is theirs, not
// the draft's. Mary S., 2026-11-09: each redraft restarted the clock, so the
// card left Needs Matt and came back a day later, three times on one text.
const waitedFrom = (d) => d?.waitingSince || d?.createdAt || null;
const listOf = (o) => Math.round(Number(o?.askingPrice ?? o?.calc?.inputs?.askingPrice) || 0) || null;
const street = (a) => String(a || "").split(",")[0].trim();
const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const k$ = (n) => { const v = Math.round(Number(n) || 0); return v ? `${Math.round(v / 1000)}K` : ""; };

/**
 * needsMattKind(row, { draftsById, offersById, now }) → "yes" | "paper" | "price" | null
 *
 * `row` is one action from the pipeline read (shared/pipeline.js) or a call
 * list row; `draftsById` the open drafts the read came with; `offersById`
 * the offers it read (a held reply that quotes our terms, or asks for the
 * paper on a house where our number is out, needs them).
 */
export function needsMattKind(row, ctx = {}) {
  return needsMattReason(row, ctx)?.kind || null;
}

/**
 * needsMattReason(row, ctx) → { kind, reason } | null — needsMattKind, with
 * what made it his (the why line reads it). The 2026-11-09 audit's three:
 *
 *   yes    quotes_terms, writing_up   a held agent reply (hand-off.js
 *          closeSignal), or their yes on a house our row says is closed
 *          (the pipeline's their_yes row, which outlives the draft)
 *   paper  proof_of_funds, paper_ask  a held agent reply, at once
 *          terms_call                 a call we owe after they sent terms,
 *                                     on a house where our number is out
 *
 * 2026-12-10 audit (BOTOUT-2, BOT-5), only with `heldReplies` ({ offDays }:
 * conversationAi.heldToNeedsMatt on):
 *   paper  held_reply    a reply to their text held for a person (heldReplyReason)
 *          sent_flagged  a reply that sent with needsHuman (flaggedSentRows)
 * `events`: the read's timeline, for a text or a call of his since.
 *
 * And (MO-4): a held draft's row is done once our number went out on its
 * house after their text (a send or a float), except an ask for proof of
 * funds or the paper, which a send doesn't answer. A pass never settles one.
 */
export function needsMattReason(row, { draftsById = new Map(), offersById = new Map(), now = Date.now(), heldReplies = null, events = [] } = {}) {
  const kind = String(row?.kind || "");
  if (kind === "approve_number") return { kind: "yes", reason: "approve" };
  if (kind === "their_yes") return { kind: "yes", reason: row.signal || "writing_up" };
  if (kind === "counter_call") return heldReplies?.stranded ? { kind: "paper", reason: "counter_call" } : null;
  if (kind === "sent_flagged") return heldReplies ? { kind: "paper", reason: "sent_flagged", detail: row.detail || "" } : null;
  if (kind === "draft_waiting") {
    const d = draftsById.get(row.draftId) || null;
    if (!d || d.party === "investor") return null;
    const found = heldDraftReason(row, d, { offersById, now, heldReplies, events });
    if (found && !SEND_DOESNT_SETTLE.has(found.reason) && ourNumberWentSince(row, d, offersById)) return null;
    return found;
  }
  // The bot answered their terms with "calling you shortly" (2026-11-09: a
  // seller at our number, three of those, no call): the terms are his.
  if (kind === "call_owed") return termsCallOwed(row, { offersById }) ? { kind: "paper", reason: "terms_call" } : null;
  const plain = needsMattPlainKind(kind, row, now);
  return plain ? { kind: plain, reason: "" } : null;
}

// What a send of ours on the house doesn't answer: the proof of funds, the
// terms of the paper.
const SEND_DOESNT_SETTLE = new Set(["proof_of_funds", "paper_ask"]);

/**
 * ourNumberWentSince(row, draft, offersById) → true when our number went out
 * on the house the held draft is about (a send or a float) after their text.
 * By house only: the row's own offer, or the agent's rows at the draft's
 * address. Never a send on another of their houses (MO-4: three live price
 * cards had a different house sent or passed). A send counts when it worked
 * (offer-stage.js sendWorked): sendOfferDocs records a failed one too, and
 * that reached nobody.
 */
function ourNumberWentSince(row, d, offersById) {
  const from = ms(waitedFrom(d));
  if (from == null || !(offersById instanceof Map)) return false;
  const offers = [];
  const pinned = row?.offerId ? offersById.get(row.offerId) : null;
  if (pinned) offers.push(pinned);
  const key = houseKey(d.propertyAddress || row?.address || "");
  if (key) {
    for (const o of houseRowsOf({ contactId: d.contactId || row?.contactId, address: d.propertyAddress || row?.address || "" }, { offersById })) {
      if (houseKey(o?.address || "") === key) offers.push(o);
    }
  }
  const wentAt = (o) => Math.max(lastSentAt({ sends: (o?.sends || []).filter(sendWorked), statusHistory: o?.statusHistory }) || 0, ms(o?.floatSentAt) || 0);
  return offers.some((o) => wentAt(o) > from);
}

// The draft_waiting half of needsMattReason: a held (or open) draft's own
// reason, before the MO-4 check that our number went out since.
function heldDraftReason(row, d, { offersById, now, heldReplies, events }) {
  const close = closeSignalFor(row, d, { offersById });
  if (row.yesAfterPass || d.yesAfterPass?.offerId || d.intent === "acceptance") return { kind: "yes", reason: close?.kind === "yes" ? close.reason : "accepted" };
  if (close) return close;
  // A pass the gates held for him (shared/lane-holds.js, the 2026-11-23
  // audit): land, a lot, a teardown or a multi-unit the bot would have
  // turned down, or a canned close-out on a house they handed us.
  const held = (d.flags || []).some((f) => LANE_HOLD_RX.test(f)) ? "lane" : (d.flags || []).some((f) => CLOSE_OUT_RX.test(f)) ? "close_out" : "";
  if (held && d.status === "draft") return { kind: "paper", reason: held };
  // A counter is the bot's: it holds our number (reply-agent.js). Only
  // their number on a house with no offer of ours to hold is his to price,
  // or one far over ours that never went out (`unsentCounter`, the
  // 2026-11-09 audit): float ours or pass.
  if (isCounterDraft(d) && (noNumberOfOurs(d) || d.unsentCounter?.offerId)) {
    const at = ms(waitedFrom(d));
    return at != null && now - at >= PRICE_WAIT_HOURS * HOUR_MS ? { kind: "price", reason: "their_number" } : null;
  }
  // They asked what we'd pay and the answer sat held (the 2026-11-23
  // audit, R1): a day on, the number is his to give, or the pass.
  if (d.status === "draft" && asksOurNumber(d.inbound || "") && !offerIsOut(offersById.get(row.offerId))) {
    const at = ms(waitedFrom(d));
    return at != null && now - at >= PRICE_WAIT_HOURS * HOUR_MS ? { kind: "price", reason: "asked_our_number" } : null;
  }
  if (!heldReplies) return null;
  const ctx = { now, offDays: heldReplies.offDays, events, drafts: heldReplies.drafts || [] };
  return heldReplyReason(d, ctx) || (heldReplies.stranded ? strandedReason(d, { ...ctx, walkedAway: Boolean(heldReplies.walkedAway?.has?.(row.offerId)) }) : null);
}

// Held replies nobody else picks up (2026-12-10 audit, BOTOUT-2, MO-1).
// A gate that says the reply is a person's: "a reply the bot couldn't place
// is a person's call", "your answer", "partner terms are yours to answer".
// Not a wording hold ("reads like a machine", an empty draft, low
// confidence): that is the bot's to redraft, and 41 of 76 held agent
// replies were only that.
const PERSON_FLAG_RX = /person's call|\byour (?:answer|call)\b|\byours to\b/i;
// Nothing to answer (hand-off.js QUIET): their opt-out, small talk, a photo.
const QUIET_INTENTS = new Set(["opt_out", "small_talk", "media"]);
// A text, an email or a booked call of his since: he has the thread. A call
// counts when somebody talked (a missed call reached nobody).
const HIS_TOUCH = new Set(["hand_reply", "call_booked", "email_sent"]);
const touchedSince = (events, contactId, from) => (events || []).some((e) => e?.contactId === contactId && (ms(e.at) ?? 0) > from
  && (HIS_TOUCH.has(e.type) || (e.type === "call_summary" && callEventConnected(e))));
// Their words never go on the card: anything quoted in the reason is cut.
const unquoted = (s) => String(s || "").replace(/"[^"]*"|“[^”]*”/g, "…").replace(/\s+/g, " ").trim();
const personsReason = (d) => unquoted(d.needsHuman && String(d.humanReason || "").trim() ? d.humanReason
  : (d.flags || []).find((f) => PERSON_FLAG_RX.test(String(f))) || (d.needsHuman ? "the model asked for a person" : ""));
// A reply to an agent's own text: not after a call, not a counter (the
// counter hold has it), not a call they asked for (GHL's Manual Actions).
const answersTheirText = (d) => d?.party === "agent" && Boolean(String(d.inbound || "").trim()) && d.inboundKind !== "call"
  && !QUIET_INTENTS.has(d.intent) && !CALL_INTENTS.has(d.intent) && !isCounterDraft(d);

// A text of theirs that came after the held one (PR #39 review): a draft of
// theirs made after it, whatever became of that draft. They wrote past the
// held text, and the newer draft is what's waiting (or what we answered). A
// redraft of the same text (the nightly audit) is not a new text.
const sameText = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase();
const wrotePast = (drafts, d) => {
  const after = ms(d.createdAt) ?? ms(waitedFrom(d));
  if (after == null) return false;
  return (drafts || []).some((x) => x?.contactId === d.contactId && x.id !== d.id && String(x.inbound || "").trim()
    && sameText(x.inbound) !== sameText(d.inbound) && (ms(x.createdAt) ?? 0) > after);
};

/**
 * heldReplyReason(draft, { now, offDays, events, drafts }) → { kind: "paper", reason: "held_reply", detail } | null
 *
 * A reply to an agent's text held for a person (the model's needsHuman, or a
 * gate's "a person's call"), still held HELD_REPLY_WAIT_HOURS working hours
 * after their text, at most HELD_REPLY_MAX_DAYS old, with no text or call of
 * his since and no newer text of theirs in `drafts` (the read's held and
 * recent drafts). `detail` is the hold's reason, never their words.
 *
 * A sent reply of ours counts only through that newer text: a reply to their
 * earlier text can go after the held one by design (reply-agent.js keeps a
 * scheduled reply when the new draft holds), and it doesn't answer it.
 */
export function heldReplyReason(d, { now = Date.now(), offDays = null, events = [], drafts = [] } = {}) {
  if (d?.status !== "draft" || !answersTheirText(d)) return null;
  const detail = personsReason(d);
  if (!detail) return null;
  const from = ms(waitedFrom(d));
  if (from == null || now - from > HELD_REPLY_MAX_DAYS * 24 * HOUR_MS) return null;
  if (workingHoursBetween(from, now, WORK_TZ, { offDays }) < HELD_REPLY_WAIT_HOURS) return null;
  if (touchedSince(events, d.contactId, from)) return null;
  if (wrotePast(drafts, d)) return null;
  return { kind: "paper", reason: "held_reply", detail: clip(detail, 160) };
}

/**
 * flaggedSentRows(drafts, { events, now, days }) → [{ id, kind: "sent_flagged", contactId, draftId, address, at, detail }]
 *
 * BOT-5 (a): a reply to an agent's text the bot sent itself with needsHuman
 * set (the model said a person should take it from here). One row per agent, their
 * newest such reply in the last `days`, until a text or a call of his since,
 * or a newer text of theirs (that gets its own draft). The runner builds
 * these only while conversationAi.heldToNeedsMatt is on.
 */
export function flaggedSentRows(drafts = [], { events = [], now = Date.now(), days = FLAGGED_SENT_DAYS } = {}) {
  const from = now - days * 24 * HOUR_MS;
  const newest = new Map();
  for (const d of drafts || []) {
    // One he sent himself (autoSent false) is his answer, not the bot's.
    if (d?.status !== "sent" || !d.autoSent || !d.contactId || !d.needsHuman || !answersTheirText(d)) continue;
    const at = ms(d.sentAt || d.createdAt);
    if (at == null || at < from || at > now) continue;
    if (!newest.has(d.contactId) || at > newest.get(d.contactId).at) newest.set(d.contactId, { d, at });
  }
  const rows = [];
  for (const [contactId, { d, at }] of newest) {
    const theirsSince = (drafts || []).some((x) => x?.contactId === contactId && x.id !== d.id && String(x.inbound || "").trim() && (ms(x.createdAt) ?? 0) > at);
    if (theirsSince || touchedSince(events, contactId, at)) continue;
    rows.push({ id: `sent_flagged:${d.id}`, kind: "sent_flagged", contactId, draftId: d.id, address: d.propertyAddress || "",
      at: new Date(at).toISOString(), detail: clip(personsReason(d), 160) });
  }
  return rows;
}

/**
 * strandedReason(draft, { now, offDays, events, drafts, walkedAway }) → { kind: "paper", reason } | null
 *
 * An ask of theirs held for a reason nobody is told about (shared/stranded-asks.js),
 * on the held reply's own clock: HELD_REPLY_WAIT_HOURS working hours, or at
 * once when they asked for the paper; HELD_REPLY_MAX_DAYS at most; not once he
 * texted, emailed or talked to them, or they wrote past it. Always "paper":
 * the pass clock reads price cards only, so this never passes a house.
 */
export function strandedReason(d, { now = Date.now(), offDays = null, events = [], drafts = [], walkedAway = false } = {}) {
  const ask = strandedAskOf(d, { walkedAway });
  if (!ask) return null;
  const from = ms(waitedFrom(d));
  if (from == null || now - from > HELD_REPLY_MAX_DAYS * 24 * HOUR_MS) return null;
  if (ask.waits && workingHoursBetween(from, now, WORK_TZ, { offDays }) < HELD_REPLY_WAIT_HOURS) return null;
  if (touchedSince(events, d.contactId, from) || wrotePast(drafts, d)) return null;
  return { kind: "paper", reason: ask.reason };
}

/**
 * counterCallRows({ offers, events, now, offDays }) → [{ id, kind: "counter_call", contactId, offerId, address, at }]
 *
 * They countered our offer, rang, and nobody picked up or rang back: the
 * offer still says countered, their newest missed call came after the
 * counter, and no text, email or talk of his has happened since. One per
 * agent, on their newest missed call, after the same wait and for the same
 * HELD_REPLY_MAX_DAYS as a held reply. A buyer's call is the Desk's
 * (call_buyer_live_deal). The card names the house, nothing they said.
 */
export function counterCallRows({ offers = [], events = [], now = Date.now(), offDays = null } = {}) {
  const calls = new Map();
  for (const e of events || []) {
    if (e?.type !== "call_attempt" || e.data?.direction !== "inbound" || !e.contactId || e.party === "investor") continue;
    const at = ms(e.at);
    if (at == null || at > now || now - at > HELD_REPLY_MAX_DAYS * 24 * HOUR_MS) continue;
    if (at > (calls.get(e.contactId) ?? 0)) calls.set(e.contactId, at);
  }
  const rows = new Map();
  if (!calls.size) return [];
  for (const o of offers || []) {
    const called = calls.get(o?.contactId);
    if (called == null || o.deal || effectiveStatus(o) !== "countered") continue;
    const countered = ms(o.statusAt) ?? ms((o.statusHistory || []).filter((h) => h?.status === "countered").at(-1)?.ts);
    if (countered == null || called < countered || rows.has(o.contactId)) continue;
    if (workingHoursBetween(called, now, WORK_TZ, { offDays }) < HELD_REPLY_WAIT_HOURS || touchedSince(events, o.contactId, called)) continue;
    const at = new Date(called).toISOString();
    rows.set(o.contactId, { id: `counter_call:${o.id}:${at}`, kind: "counter_call", contactId: o.contactId, offerId: o.id, address: o.address || "", at });
  }
  return [...rows.values()];
}

function needsMattPlainKind(kind, row, now) {
  if (PAPER_KINDS.has(kind)) return "paper";
  if (kind === "promise_owed") {
    const owner = ownerOf(row);
    if (owner === "ping") return "paper";
    if (owner !== "price") return null;
    const at = ms(row.owedAt);
    if (at == null) return null;
    // The time the promise named ("today": 5pm), when that's sooner (2026-11-23).
    const named = ms(row.dueAt);
    return now - at >= PRICE_WAIT_HOURS * HOUR_MS || (named != null && now >= named) ? "price" : null;
  }
  // A number we promised (promise-owed.js owedPromises): due at the time it
  // named, or a day after the first promise, and his from then (the
  // 2026-11-23 audit). A second "still working on it" text never pushes it back.
  if (kind === "number_owed" && ms(row.dueAt) != null) return now >= ms(row.dueAt) ? "price" : null;
  if (PRICE_KINDS.has(kind)) {
    const at = ms(row.readyAt || row.promisedAt);
    return at != null && now - at >= PRICE_WAIT_HOURS * HOUR_MS ? "price" : null;
  }
  return null;
}

// What the 2026-11-09 kinds ask of him (needsMattReason's reasons).
const YES_WHY = {
  writing_up: (at) => `They're writing it up${at}: send the terms`,
  quotes_terms: (at) => `They quoted our terms back${at}: confirm and send the email`,
};
const PAPER_WHY = {
  proof_of_funds: (at) => `They asked for proof of funds${at}`,
  paper_ask: (at) => `They asked about the paper${at}: send the terms`,
  terms_call: (at) => `They sent terms${at} and we said we'd call: call them or send the terms`,
  lane: (at) => `They offered land, a lot, a teardown or a multi-unit${at}: the bot's no is held, it's yours to look at`,
  offer_stuck: (at) => `They asked for our offer in writing${at} and none went: there is no open offer to send. Make one or tell them no`,
  your_thread: (at) => `They answered your own text${at} and the bot left it to you: answer them`,
  held_question: (at) => `They asked us a question${at} and the bot's answer is held for its wording: fix and send it`,
  held_house: (at) => `They told us about a house that needs work${at} and the bot's answer is held for its wording: fix and send it`,
  counter_call: (at) => `They countered${at}, called, and nobody has called back`,
  close_out: (at) => `They handed us a house${at} and the bot's canned pass is held: ask for the details, price it or pass`,
};

/** needsMattWhy(item) → the card's one line: what it is and what to do. */
export function needsMattWhy(x = {}) {
  const on = street(x.address);
  const at = on ? ` on ${on}` : "";
  if (x.kind === "yes") {
    // Their number far under the list (2026-12-12: a $435K yes on a $700K
    // listing was for another house, and the letter went): say so first.
    const clash = x.rowKind === "approve_number" ? askConflict({ theirs: x.amount, list: x.list }) : "";
    if (x.rowKind === "approve_number") return clip(`They agreed${at}${x.amount ? ` at ${k$(x.amount)}` : ""}: ${clash ? `${clash.replace(/^price conflict: /, "")}, then ` : ""}approve the number in Offers → Needs you, then the machine asks for the write-up`, 300);
    if (YES_WHY[x.reason]) return clip(YES_WHY[x.reason](at), 300);
    return clip(`They said yes${at}: the bot's reply is held for you`, 300);
  }
  if (x.kind === "paper" && PAPER_WHY[x.reason]) return clip(PAPER_WHY[x.reason](at), 300);
  // The hold's reason, never their words (2026-12-10 audit, BOTOUT-2, BOT-5).
  if (x.kind === "paper" && x.reason === "held_reply") return clip(`Their text${at} is held for you: ${x.detail || "a person's call"}`, 300);
  if (x.kind === "paper" && x.reason === "sent_flagged") return clip(`The bot answered their text${at} and flagged it for you: ${x.detail || "a person's call"}`, 300);
  if (x.kind === "paper") return clip(`${x.title || "Something only you can do"}${x.title && on && !String(x.title).includes(on) ? ` (${on})` : ""}`, 300);
  if (x.kind === "price" && x.theirs && x.ours) return clip(`They named ${k$(x.theirs)}${at}, over our ${k$(x.ours)} that never went out: float ours or pass`, 300);
  if (x.kind === "price" && x.theirs) return clip(`They named ${k$(x.theirs)}${at}: price it or pass`, 300);
  if (x.kind === "price" && x.reason === "asked_our_number") return clip(`They asked what we'd pay${at}: price it or pass`, 300);
  if (x.kind === "price") {
    const hours = Math.max(1, Math.round(((x.now ?? Date.now()) - (ms(x.since) ?? Date.now())) / HOUR_MS));
    const waited = hours >= 48 ? `${Math.round(hours / 24)} days` : `${hours} hours`;
    // The engine priced it (2026-11-10): its number is on the draft, one look to send or change.
    const n = engineNumber(x.engine);
    if (n) return clip(`Price it${at}: the engine has ${k$(n)} (grade ${x.engine.grade || "?"}) on the draft; the agent has waited ${waited}`, 300);
    return clip(`Price it${at}: the agent has waited ${waited} for our number`, 300);
  }
  return "";
}

/**
 * engineNumber(engine) → the offer engine's number on a house, or 0.
 * `engine` is { grade, open, walkAway } from the draft's engine read or the house's record. The
 * open when there is one, else the walk-away.
 */
export function engineNumber(engine = null) {
  const open = Math.round(Number(engine?.open) || 0);
  const walk = Math.round(Number(engine?.walkAway) || 0);
  return open > 0 ? open : walk > 0 ? walk : 0;
}

/**
 * engineKeeps(engine) → true when the engine's number keeps a house off the pass clock: grade A or
 * B with a number (Matt, 2026-11-10). Grade C is a house the machine shouldn't buy as it stands (a
 * killer fact like a manufactured home or a short sale, a turnkey, or two things it isn't sure of):
 * it passes on the clock like an unpriced one, never waits on Needs Matt for good.
 */
export function engineKeeps(engine = null) {
  return (engine?.grade === "A" || engine?.grade === "B") && engineNumber(engine) > 0;
}

/**
 * engineOn({ offer, record }) → { grade, open, walkAway } | null — the engine's number on a house:
 * the Price-it draft's engine read (draft.engine), else the house's record (house_pricing v2).
 */
export function engineOn({ offer = null, record = null } = {}) {
  for (const e of [offer?.draft?.engine, record?.v2]) {
    if (e && engineNumber(e)) return { grade: e.grade || null, open: Math.round(Number(e.open) || 0), walkAway: Math.round(Number(e.walkAway) || 0) };
  }
  return null;
}

/**
 * needsMattByContact(rows, { drafts, now, screened, walkedAway }) → Map contactId → { kind, why, at, key, rowKind, offerId, address }
 *
 * From the pipeline read's folded rows (each row and its `also`), the most
 * pressing open thing per agent. `at` is when it started (the stage move
 * reads it as "newest wins" against a person's drag); `key` is stable per
 * thing, so the card's note is written once.
 *
 * `walkedAway`: offer ids we passed on. Their number on one of those is not
 * a house to price — our pass is the answer (Matt, 2026-11-09: Mary S. and
 * Ed K. landed here after we'd passed, then bounced back to Offer Out). Only
 * a number: their yes on such a house still lands (needsMattReason).
 *
 * `offersById`: the offers the read came with (a Map, or pass `offers`), so a
 * held reply can be read against our number on its house.
 *
 * `engineByOffer`: offer id → the engine's number on that house (engineOn).
 * A price card carries it as `engine`: its why line names it, and at grade A
 * or B the pass clock never passes it (needsMattPassDue, engineKeeps).
 *
 * `heldReplies` ({ offDays, drafts }) while conversationAi.heldToNeedsMatt is
 * on, and `events` (the read's timeline): needsMattReason. `heldReplies.drafts`
 * is the read's recent drafts: a newer text of theirs there, or in `drafts`,
 * settles a held reply. A held reply ranks under everything else, so it only
 * lands for an agent with nothing else open.
 */
export function needsMattByContact(rows = [], { drafts = [], offers = null, offersById = null, now = Date.now(), screened = null, walkedAway = null, engineByOffer = null, heldReplies = null, events = [] } = {}) {
  const draftsById = new Map((drafts || []).filter((d) => d?.id).map((d) => [d.id, d]));
  const byId = offersById instanceof Map ? offersById : new Map((offers || []).filter((o) => o?.id).map((o) => [o.id, o]));
  const held = heldReplies ? { ...heldReplies, walkedAway, drafts: [...(heldReplies.drafts || []), ...(drafts || [])] } : null;
  const out = new Map();
  const ranks = new Map();
  for (const row of rows || []) {
    for (const r of [row, ...(row?.also || [])]) {
      const contactId = r?.contactId || row?.contactId;
      if (!contactId) continue;
      const d = r.draftId ? draftsById.get(r.draftId) : null;
      let found = needsMattReason(r, { draftsById, offersById: byId, now, heldReplies: held, events });
      // A house the bot settles itself (botTakesHouse) never lands.
      if (found?.kind === "price" && r.offerId && screened?.get?.(r.offerId)) continue;
      // Their number on a house we walked away from: nothing to price. Unless
      // it answers a text he typed himself (2026-12-12): that is his thread.
      if (found?.kind === "price" && r.kind === "draft_waiting" && r.offerId && walkedAway?.has?.(r.offerId)) {
        found = held?.stranded ? strandedReason(d, { now, offDays: held.offDays, events, drafts: held.drafts, walkedAway: true }) : null;
      }
      const kind = found?.kind || null;
      if (!kind) continue;
      const since = r.owedAt || r.readyAt || r.promisedAt || waitedFrom(d) || r.at || null;
      const theirs = kind === "price" && d && isCounterDraft(d) ? Math.round(Number(d.counterAmount) || 0) || null : null;
      const engine = kind === "price" && r.offerId ? engineByOffer?.get?.(r.offerId) || null : null;
      const item = { kind, reason: found.reason || "", detail: found.detail || "", rowKind: r.kind, offerId: r.offerId || null, address: r.address || d?.propertyAddress || "",
        amount: r.amount || null, list: listOf(byId.get(r.offerId)), title: r.title || "", since, now, theirs, engine,
        ours: kind === "price" && d?.unsentCounter?.ours ? Math.round(Number(d.unsentCounter.ours) || 0) || null : null };
      const prev = out.get(contactId);
      if (prev && ranks.get(contactId) <= rankOf(kind, item.reason)) continue;
      ranks.set(contactId, rankOf(kind, item.reason));
      out.set(contactId, { kind, ...(item.reason ? { reason: item.reason } : {}), rowKind: r.kind, offerId: item.offerId, address: item.address, at: since,
        why: needsMattWhy(item), key: `${NEEDS_MATT_EVENT}:${r.id || `${r.kind}:${contactId}`}`, ...(engine ? { engine } : {}) });
    }
  }
  return out;
}

/**
 * botTakesHouse(offer) → null | { pass: "turnkey", why } | { chase: true, why }
 *
 * A house waiting on his price that the bot settles without him (Matt,
 * 2026-10-22: "only for the things that the bot was not able to handle"):
 *
 *   pass   the agent called it cosmetic or turnkey (shared/flip-read.js, the
 *          brought-house screen's own reading): we pass, the pass note says why
 *   chase  no house number ("125th Ave SE", a rental the lookup matched):
 *          nothing to price yet; the address chase asks for it
 *
 * Off-market is always his: an off-market cosmetic fixer became a contract
 * (7034 S K St). Anything else — real trouble, big-ticket items, nothing
 * said — is his to price.
 */
// Their text gave the number the draft lost ("796 SE Briarwood Ct" against
// "Briarwood Ct"): a number, then the street's own name within a few words.
const numberInWords = (address = "", words = "") => {
  const name = String(address || "").split(",")[0].split(/\s+/).find((w) => /^[a-z]{3,}$/i.test(w) && !/^(?:ave|avenue|st|street|rd|road|dr|drive|ct|court|ln|lane|pl|place|way|blvd|loop|lp|hwy|nw|ne|sw|se)$/i.test(w));
  if (!name) return false;
  return new RegExp(`\\b\\d{1,6}\\s+(?:\\S+\\s+){0,2}${name}\\b`, "i").test(String(words || ""));
};
export function botTakesHouse(offer) {
  if (!offer) return null;
  const words = String(offer.autoUnderwrite?.message || "");
  if (!hasHouseNumber(offer.address) && !numberInWords(offer.address, words)) {
    return { chase: true, why: "no house number: the bot asks the agent for the address" };
  }
  if (isOffMarket(offer)) return null;
  const agentRehab = workBudgetIn(words);
  if (saysTurnkey(words) || saysCosmeticOnly(words, { agentRehab })) return { pass: "turnkey", why: "the agent called it cosmetic or done" };
  return null;
}

// The pass clock's start: when the card landed, or, for a house whose
// underwrite died on a provider's error and was run again, when that retry
// started (2026-11-23 audit, AH-2: the clock had run out while the key was
// dead, so a retry that failed again would have been passed at once).
const clockStart = (need) => {
  const landed = ms(need?.landedAt);
  const retried = ms(need?.retriedAt);
  return landed == null ? null : Math.max(landed, retried ?? landed);
};

/**
 * needsMattPassDue(need, now, { offDays }) → boolean
 *
 * A house still waiting on his price PASS_AFTER_HOURS working hours after it
 * landed in the stage (`landedAt`, the runner's first sight of it): the
 * runner marks it we passed, and the pass note tells the agent. Not from the
 * row's age: on the stage's first day, houses a week old would have been
 * passed unseen. Only a row the runner can mark; a yes or paper is never
 * passed by the machine.
 *
 * Matt, 2026-11-10: the clock counts weekdays only, and not his days off
 * (conversationAi autoSend.offDays); and a house the offer engine priced at
 * grade A or B (`need.engine`, engineKeeps) is never passed by it. A grade-C
 * number doesn't keep it: those pass like an unpriced house.
 *
 * 2026-11-23 (AH-2): a house whose underwrite died on a provider's error
 * (`need.waitsRetry`, shared/underwrite-retry.js waitsOnRetry) is never
 * passed before its one retry; after it, the clock counts from the retry
 * (`need.retriedAt`).
 *
 * 2026-12-16: never one someone has started pricing (`need.started`,
 * shared/offer-status.js startedByPerson).
 */
export function needsMattPassDue(need, now = Date.now(), { offDays = null } = {}) {
  if (need?.kind !== "price" || !need.offerId || engineKeeps(need.engine) || need.waitsRetry || need.started) return false;
  const landed = clockStart(need);
  return landed != null && workingHoursBetween(landed, now, WORK_TZ, { offDays }) >= PASS_AFTER_HOURS;
}

/**
 * needsMattPassAt(need, { offDays }) → ISO | null — when the clock passes this card: PASS_AFTER_HOURS
 * working hours after it landed. Null for a card it never passes (not a price card, no row to
 * mark, or the engine priced it at grade A or B).
 */
export function needsMattPassAt(need, { offDays = null } = {}) {
  if (need?.kind !== "price" || !need.offerId || engineKeeps(need.engine) || need.waitsRetry || need.started) return null;
  const landed = clockStart(need);
  return landed == null ? null : new Date(addWorkingHours(landed, PASS_AFTER_HOURS, WORK_TZ, { offDays })).toISOString();
}

/**
 * needsMattOutrun(need, offers, readAt) → boolean
 *
 * The house the need is about changed status after the runner last read the
 * list (`readAt`), so the list's word on it is stale: a card sync goes by the
 * offers until the next read. Matt, 2026-10-29: a pass on the click should
 * move the card, not 15 minutes later.
 */
export function needsMattOutrun(need, offers = [], readAt = null) {
  if (!need?.offerId) return false;
  const read = ms(readAt);
  const at = ms((offers || []).find((o) => o?.id === need.offerId)?.statusAt);
  return read != null && at != null && at > read;
}

/** needsMattFromCursor(doc) → Map contactId → item, from the runner's last read. */
export function needsMattFromCursor(doc = null) {
  const m = new Map();
  for (const [id, v] of Object.entries(doc?.needs || {})) if (id && v?.kind) m.set(id, v);
  return m;
}
