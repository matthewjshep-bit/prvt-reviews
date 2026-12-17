// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// next-follow-up.js — one answer per offer: when is the next touch, and what
// is it. The Offers tab's "Next follow-up" column (2026-09-29).
//
// Matt asked for every offer to show the follow-up it has coming. The answer
// was scattered over a dozen clocks — the ladders in follow-up.js, the queued
// drafts, promises, check-ins they asked for, the float timer — and no one
// place could say "Thursday, nudge #2" or "nothing, and here's why". This is
// that place. It reads the same start points and ladder math the sweep uses
// (shared/follow-up.js), so the day the column promises is the day the sweep
// acts.
//
// What it cannot see ahead of time, on purpose: the weekly per-contact cap
// (it depends on the agent's other houses that morning) and the model
// deciding a draft needs a person. The column is the plan, not a guarantee.
//
// Pure. `now` is passed in.

import { effectiveStatus, OPEN_STATUSES, pushesToPaper, asksForWriteUp, offerHeat, aiHoldReasons, isAiGenerated } from "./offer-status.js";
import { paperWent } from "./paper-follows.js";
import {
  nextRungAt, offerNudgeStart, offerNudgeAnchor, passedStart, threadTimes, stepLabel, normalizeSteps,
  CHECKIN_STATUSES, HOT_MIN_HOURS, rungsCovered, nudgeTimes, PERSON_PROMISES, isUndatedLead,
} from "./follow-up.js";
import { streetOf } from "./agent-focus.js";
import { threadHealth } from "./thread-health.js";
import { botHold, pauseDay, paceOf, paceScale } from "./bot-hold.js";
import { addressKey } from "./us-address.js";
import { worksOn, machineDays } from "./follow-up-engine.js";

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };
const iso = (t) => new Date(t).toISOString();
const latest = (xs) => xs.filter(Boolean).sort().at(-1) || null;
// When our number (or our read) reached them by text: the sweep's own read
// (follow-up-sweep.js agentCandidates). floatSentAt is a number texted in any
// reply, not only a realm check; a realm check's own stamp is only queued.
const floatedAt = (o) => o?.floatSentAt || o?.proactive?.takeCheckAt || null;

export const SWEEP_UTC_HOUR = 16;
// The promise sweep's clock: a promise we made is owed four hours on.
const PROMISE_DUE_HOURS = 4;
const PROMISE_WINDOW_HOURS = 72;

// Kinds the column can name. `who` says whether it goes by itself.
export const NEXT_KINDS = {
  queued:      "Queued to send",
  verify_nudge: "Verify reminder",
  reply_owed:  "Their text is waiting on you",
  promise:     "We owe them",
  checkin_due: "Check-in they asked for",
  float:       "Float our number",
  offer_nudge: "Nudge",
  hot_push:    "Push to paper",
  passed_checkin: "Check back in",
  rides:       "Rides on the live offer's nudge",
  deal:        "Deal",
  we_passed:   "We passed",
  unavailable: "No longer available",
  superseded:  "Superseded",
  draft:       "Draft",
  stopped:     "Stopped",
  none:        "None scheduled",
};

/**
 * sweepTime(t, sweepHour, weekends) → ms
 *
 * The daily sweep drafts at `sweepHour` UTC; a rung due at `t` goes on the
 * first sweep at or after it. Nudges don't go on a weekend unless the location
 * allows it, so a Saturday rung lands on Monday ("sun_to_fri": on Sunday).
 */
export function sweepTime(t, sweepHour = SWEEP_UTC_HOUR, weekends = "replies_only") {
  const d = new Date(t);
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), sweepHour);
  let out = at >= t ? at : at + DAY_MS;
  if (weekends !== "all") {
    // Pacific weekday of the sweep: 16:00 UTC is morning the same day there.
    const wd = () => new Date(out - 8 * HOUR_MS).getUTCDay();
    const days = machineDays(weekends);
    for (let guard = 0; !worksOn(wd(), days) && guard < 4; guard++) out += DAY_MS;
  }
  return out;
}

const rungText = (label, step, steps) => {
  const l = stepLabel(step, steps);
  return l ? `${label} · ${l}` : label;
};

/**
 * nextFollowUp({ offer, drafts, events, config, now, sweepHour, focus })
 *   → { at, kind, label, who, reason, overdue }
 *
 *   offer   a list row, annotated by current-offer.js (isCurrent/supersededBy)
 *   drafts  this contact's reply drafts, any status
 *   events  this contact's timeline (promises, check-ins, off-market, stops)
 *   config  the normalised conversationAi settings
 *   focus   the agent's live offer (shared/agent-focus.js focusOf), if any
 *
 * `at` null means nothing is coming; `reason` says why, in the operator's
 * words. `who` is "machine" (goes by itself), "you" (waits for a person), or
 * null. First match wins, in the order below.
 */
import { nudgeReceipt } from "./nudge-receipt.js";
export function nextFollowUp({ offer, drafts = [], events = [], config = {}, now = Date.now(), sweepHour = SWEEP_UTC_HOUR, focus = null } = {}) {
  const out = (kind, { at = null, label = NEXT_KINDS[kind], who = null, reason = "", until = null } = {}) => ({
    at: at == null ? null : iso(at), kind, label, who, reason,
    overdue: at != null && at < now - HOUR_MS,
    ...(until ? { until } : {}),
  });
  if (!offer) return out("none");
  const status = effectiveStatus(offer);

  /* ---- no follow-up, by design ---- */
  if (offer.deal) return out("deal", { label: `Deal · ${String(offer.deal.stage || "under_contract").replace(/_/g, " ")}`, reason: "a deal runs on its closing checklist, not follow-ups" });
  if (offer.status === "draft") {
    const held = aiHoldReasons(offer);
    return out("draft", { label: held.length ? "Held underwrite — waiting on you" : "Draft — not an offer yet", who: "you", reason: held.join("; ") });
  }
  if (offer.supersededBy) return out("superseded", { label: "See the current offer", reason: "a newer row on this house is the one we ask about" });
  if (status === "we_passed") return out("we_passed", { label: "We passed — no follow-up", reason: "our own pass is never chased" });
  if (status === "unavailable") return out("unavailable", { label: "No longer available — no follow-up", reason: "the agent said it sold or came off the market" });
  if (status === "accepted") return out("deal", { label: "Accepted — promote to a deal", who: "you" });

  const pb = config?.parties?.agent || {};
  const fu = pb.followUp || {};
  const ladders = fu.ladders || {};
  const auto = pb.autoSend || {};
  const weekends = auto.weekends || "replies_only";
  const whoFor = (intent) => (config?.enabled && auto.enabled && (auto.intents || []).includes(intent) ? "machine" : "you");
  const mine = (e) => !e?.offerId || e.offerId === offer.id;
  const times = threadTimes(drafts);

  /* ---- the thread is stopped ---- */
  const unsub = (events || []).find((e) => e?.type === "unsubscribed") || drafts.find((d) => d?.intent === "opt_out" && String(d.inbound || "").trim());
  if (unsub) return out("stopped", { label: "Stopped — they opted out", reason: "they opted out" });
  const hold = botHold({ events, offerId: offer.id, now });
  if (hold.held) {
    return hold.kind === "paused"
      ? out("stopped", { label: `Paused until ${pauseDay(hold.until)}`, until: hold.until, reason: hold.reason || "paused by you" })
      : out("stopped", { label: "Stopped by you", reason: hold.reason || "stopped by you" });
  }

  /* ---- something is already queued ---- */
  const queued = times.scheduled.find((d) => !d.outbound?.offerId || d.outbound.offerId === offer.id);
  if (queued) {
    const kind = queued.outbound?.kind || queued.intent || "reply";
    return out("queued", { at: ms(queued.sendAt), label: `Queued · ${String(kind).replace(/_/g, " ")}`, who: "machine", reason: "already drafted and scheduled" });
  }

  /* ---- their text is waiting on a person ---- */
  if (times.heldSince) {
    // Retain the human hold. A letter can answer a request for paper while
    // still leaving a counter or a question in the same thread unresolved.
    const laterLetter = offer.sends?.some(s=>ms(s.ts)>ms(times.heldSince) &&
      (s.results?.sms?.ok || s.results?.email?.ok) && s.docs?.some(k=>k==="image" || k==="pdf"));
    if (laterLetter) return out("reply_owed", {at:ms(times.heldSince),who:"you",
      label:"Letter sent since draft · check thread",reason:"Check for an open question before replying again."});
    return out("reply_owed", { at: ms(times.heldSince), label: "Reply held — waiting on you", who: "you", reason: "the bot drafted a reply and held it for you" });
  }

  if (status === "new" && !paperWent(offer) && ["grade_a","grade_b"].includes(offer.autoSendPending?.by)) {
    const pending = offer.autoSendPending;
    const waiting = ms(pending.at);
    const active = config.enabled && pb.sendOffer?.onClearUnderwrite && pb.sendOffer.directGradeAFrom
      && (pending.by !== "grade_b" || pb.sendOffer.directGradeBFrom)
      && waiting != null && waiting >= now - 7 * DAY_MS;
    return out(active ? "queued" : "none", { who: active ? "machine" : "you",
      label: active ? "Letter waiting for checks" : "Review pending letter", reason: pending.reason || "" });
  }

  const candidates = [];

  /* ---- a promise we made ---- */
  const pr = (events || []).filter((e) => ["promise_made", "promise_owed", "promise_kept"].includes(e?.type) && (ms(e.at) ?? 0) >= now - PROMISE_WINDOW_HOURS * HOUR_MS)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const keptAt = pr.filter((e) => e.type === "promise_kept").at(-1)?.at || "";
  // A call, a time to walk it, the earnest money are a person's (PERSON_PROMISES).
  const made = pr.filter((e) => e.type === "promise_made" && e.data?.by !== "you" && e.data?.by !== "their_ask" && !PERSON_PROMISES.has(e.data?.what) && String(e.at) > keptAt && (e.data?.asksThem !== true || e.data?.what === "paper"));
  if (made.length) {
    const due = ms(made[0].data?.dueAt) ?? (ms(made[0].at) + PROMISE_DUE_HOURS * HOUR_MS);
    const what = made.some((p) => p.data?.what === "number") ? "a number" : made.some((p) => p.data?.what === "paper") ? "the written offer" : "an answer";
    candidates.push(out("promise", { at: due, label: `We owe them ${what}`, who: config?.driver?.promises?.enabled ? "machine" : whoFor("promise_due"), reason: "the bot said we'd come back to them" }));
  }

  /* ---- a check-in they asked for ---- */
  const byTime = [...(events || [])].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  // A lead with no day (shared/follow-up.js isUndatedLead) is the agent check-in's to ask about, not a clock.
  const req = byTime.filter((e) => e?.type === "checkin_requested" && !isUndatedLead(e)).at(-1);
  if (req && fu.enabled && !byTime.some((e) => e.type === "checkin_sent" && e.data?.requestAt === req.at)
      && !byTime.some((e) => (e.type === "text_summary" || e.type === "call_summary") && String(e.at) > String(req.at))) {
    const phrase = String(req.data?.phrase || "").trim();
    candidates.push(out("checkin_due", { at: ms(req.data?.dueAt) ?? ms(req.at), label: phrase ? `Check-in they asked for (${phrase})` : NEXT_KINDS.checkin_due, who: whoFor("checkin_due") }));
  }

  /* ---- the ladders ---- */
  // Check in less / more (shared/bot-hold.js): the rungs move, the gaps only grow.
  const pace = paceOf({ events }).factor;
  const gapScale = paceScale(pace).floor;
  const machineGap = (t) => {
    const touched = ms(times.lastMachineTouchAt);
    const floor = touched == null ? t : Math.max(t, touched + (Number(fu.minHoursBetween) || 0) * gapScale * HOUR_MS);
    return floor;
  };
  let ladderNote = "";
  if (fu.enabled && OPEN_STATUSES.has(status)) {
    const hotOn = ladders.hot_push?.enabled && ladders.hot_push.steps?.length;
    // Agreed, at a number Matt hasn't approved (2026-10-15): neither ladder
    // texts; Today asks him first.
    if (hotOn && pushesToPaper(offer) && !asksForWriteUp(offer)) ladderNote = "the price is agreed — waiting on your approval of the number (Needs Matt)";
    else if (hotOn && asksForWriteUp(offer)) {
      const heat = offerHeat(offer);
      const hotAt = heat?.at || offer.counterBand?.acceptedAt || offer.counterBand?.movedAt || offer.realm?.ts || offer.statusAt || offer.createdAt;
      const anchor = latest([hotAt, times.lastInboundAt]);
      const sent = (offer.followUps || []).filter((f) => f?.kind === "hot_push" && String(f.at || "") > anchor).map((f) => f.step);
      const r = nextRungAt({ steps: ladders.hot_push.steps, repeatEvery: ladders.hot_push.repeatEvery, startedAt: anchor, sentSteps: sent, now, pace });
      if (r) {
        const touched = ms(times.lastMachineTouchAt);
        const t = Math.max(r.due ? now : ms(r.at), touched == null ? 0 : touched + HOT_MIN_HOURS * gapScale * HOUR_MS);
        candidates.push(out("hot_push", { at: sweepTime(t, sweepHour, weekends), label: rungText("Push to paper", r.step, ladders.hot_push.steps), who: whoFor("hot_push") }));
      } else ladderNote = "the push to paper ran out — the next move is a call";
    } else if (ladders.offer_nudge?.enabled && ladders.offer_nudge.steps?.length
        // Nothing went out on it yet (no letter, nothing floated): not a
        // nudge — the float below is its next move (follow-up-sweep.js
        // agentCandidates skips it the same way). Our number texted in a
        // plain reply went out: it carries only floatSentAt (2026-10-16).
        && !(status === "new" && !paperWent(offer) && !floatedAt(offer))) {
      const L = ladders.offer_nudge;
      // A send that failed on every channel is in the ledger but isn't paper.
      const onPaper = paperWent(offer);
      const nudgeFrom = onPaper ? offerNudgeStart(offer) : (floatedAt(offer) || offerNudgeStart(offer));
      const a = offerNudgeAnchor({ startedAt: nudgeFrom, lastInboundAt: times.lastInboundAt, lastHandledAt: times.lastHandledAt });
      if (a.waitingOnUs) ladderNote = "they replied and nothing has answered it";
      else {
        const receipt = nudgeReceipt({ offerId: offer.id, contactId: offer.contactId, locationId: offer.locationId,
          attempts: offer.followUps || [], anchor: a.startedAt, drafts, now });
        const sent = [...(offer.followUps || []).filter((f) => f?.kind === "offer_nudge" && (!a.reanchored || String(f.at || "") > a.startedAt)).map((f) => f.step),
          // A nudge the audit or a person already sent is that day's rung (follow-up-sweep.js reads it the same way).
          ...rungsCovered({ steps: L.steps, repeatEvery: L.repeatEvery, startedAt: a.startedAt, texts: nudgeTimes(drafts, offer.id), pace })];
        const r = nextRungAt({ steps: L.steps, repeatEvery: L.repeatEvery, startedAt: a.startedAt, sentSteps: sent, now, pace });
        let brake = null;
        if (a.reanchored) {
          const h = threadHealth({ offer, drafts, events, now });
          if (!h.drive && h.reason !== "two_unanswered") brake = h;
        }
        if (receipt?.blocked) candidates.push(out("verify_nudge", { label: receipt.label, reason: receipt.reason, who: "you" }));
        else if (brake) ladderNote = `the machine stands down: ${brake.detail}`;
        else if (r) {
          const t = machineGap(r.due ? now : ms(r.at));
          candidates.push(out("offer_nudge", { at: sweepTime(t, sweepHour, weekends), label: rungText("Nudge", r.step, L.steps), who: whoFor("offer_nudge"), reason: receipt?.label || "" }));
        } else ladderNote = "the nudges ran out";
      }
    }
    // A priced offer nobody has floated: the timer floats it.
    const floated = floatedAt(offer) || (offer.sends || []).length;
    const timers = config?.driver?.timers;
    if (status === "new" && !floated && !isAiGenerated(offer)) {
      // Made by hand: a day on, the timer floats it (pipeline.js timerMoves,
      // 2026-10-20); with the timers off it is yours.
      candidates.push(timers?.enabled
        ? out("float", { at: (ms(offer.createdAt) ?? now) + DAY_MS, label: "Float your number", who: "machine" })
        : out("float", { at: (ms(offer.createdAt) ?? now) + DAY_MS, label: "Our number never went out — send it, or mark it sent", who: "you" }));
    } else if (status === "new" && !floated && timers?.enabled) {
      const t = (ms(offer.createdAt) ?? now) + (Number(timers.floatAfterHours) || 4) * HOUR_MS;
      // The timer tries once (today-timers.js claims per offer) and not at all
      // when the float was skipped for a reason. A day past due, it isn't
      // coming by itself.
      candidates.push(t < now - DAY_MS
        ? out("float", { at: t, label: "Our number never went out — float or send it", who: "you", reason: "the float timer didn't send it" })
        : out("float", { at: t, label: "Float our number", who: "machine" }));
    }
  } else if (fu.enabled && CHECKIN_STATUSES.has(status) && ladders.passed_checkin?.enabled && ladders.passed_checkin.steps?.length) {
    const L = ladders.passed_checkin;
    const passed = passedStart(offer);
    const key = offer.address ? addressKey(offer.address) : "";
    // Off the market stops it, until the price watch sees it come back
    // (follow-up-sweep.js passedCandidates reads the same two events).
    const mine = (events || []).filter((e) => (e?.type === "listing_off_market" || e?.type === "listing_back_on_market")
      && (e.offerId === offer.id || (key && e.address && addressKey(e.address) === key)) && String(e.at) > String(passed));
    const lastOff = mine.filter((e) => e.type === "listing_off_market").map((e) => e.at).sort().at(-1) || null;
    const lastBack = mine.filter((e) => e.type === "listing_back_on_market").map((e) => e.at).sort().at(-1) || null;
    if (lastOff && !(lastBack && String(lastBack) > String(lastOff))) return out("stopped", { label: "Stopped — listing went off market", reason: "pending or sold; the price watch saw it go" });
    // One house at a time (shared/agent-focus.js): while another house of
    // theirs is live, this one is a line on that nudge, at most once a month.
    if (focus && focus.id !== offer.id) {
      return out("rides", { label: `Rides on the ${streetOf(focus.address)} nudge`, who: whoFor("offer_nudge"),
        reason: "one house at a time: a house they passed on gets one line on the live offer's nudge, at most once a month" });
    }
    const relisted = fu.relist && lastBack ? lastBack : null;
    // No series on a passed house (Matt, 2026-10-08): the agent check-in asks
    // for their next one. Only a relisted house is texted about again.
    if (!relisted) return out("stopped", { label: "Agent check-in asks for their next one", reason: "a passed house gets no check-ins of its own; we don't know what happened to it" });
    const start = relisted;
    const r = nextRungAt({ steps: L.steps, repeatEvery: L.repeatEvery, startedAt: start, sentSteps: (offer.followUps || []).filter((f) => f?.kind === "passed_checkin" && (!relisted || String(f.at || "") > String(relisted))).map((f) => f.step), now, pace });
    if (r) {
      // A live conversation pauses the check-in; it resumes three days after they last wrote.
      const talking = ms(times.lastInboundAt);
      const t = machineGap(Math.max(r.due ? now : ms(r.at), talking == null ? 0 : talking + 72 * HOUR_MS));
      const label = rungText(status === "no_response" ? "Check back in (never heard back)" : "Check back in", r.step, L.steps);
      candidates.push(out("passed_checkin", { at: sweepTime(t, sweepHour, weekends), label, who: whoFor("passed_checkin") }));
    } else ladderNote = `check-ins finished (day ${normalizeSteps(L.steps).at(-1)})`;
  } else if (!fu.enabled) ladderNote = "follow-ups are switched off";

  if (candidates.length) {
    return candidates.sort((a, b) => String(a.at).localeCompare(String(b.at)))[0];
  }
  return out("none", { reason: ladderNote || `nothing follows up a ${status.replace(/_/g, " ")} offer` });
}
