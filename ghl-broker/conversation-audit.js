// conversation-audit.js — the nightly sweep of the day's threads.
//
// The analysis is shared/conversation-audit.js (pure). This is the runner:
// read the store, ask GHL one cached question, apply each finding's remedy
// through the SAME door the daytime uses — startReply / startProactive →
// gates → the dial → the 30-second scheduler at the next open minute — under
// a claim-first dedupe key, and leave the result where a restart can't lose
// it (the outreach sweep's cursor pattern: `run` while going, `last` when
// over, a stale run retried). Nothing texts at night; whatever it starts
// lands next morning. Matt, 2026-09-16.

import { store as defaultStore } from "./store.js";
import { auditConversations, auditDedupeKey, quietHolds, markCarried, seenMap, owedFinding, carriedFinding, isCloser, isPlainNo, AUDIT_EVENT_TYPES, HELD_SWEEP_KINDS, MAX_REDRAFT_TRIES, REDRAFT_RETRY_AFTER_MS } from "./shared/conversation-audit.js";
import { isAutoReply } from "./shared/brush-offs.js";
import { botEventsByContact } from "./bot-hold.js";
import { mergeEvents } from "./shared/bot-hold.js";
import { effectiveStatus, OPEN_STATUSES, dealIsOver, WAITS_FOR_PERSON_LINE } from "./shared/offer-status.js";
import { buildPipeline } from "./shared/pipeline.js";
import { conversationConfig, startReply as defaultStartReply, RA_TAGS, INBOUND_RECEIVED, listJobs as listReplyJobs } from "./reply-agent.js";
import { answersInbound } from "./shared/follow-up.js";
import { removeContactTags } from "./ghl.js";
import { startFollowUpSweep as defaultStartFollowUpSweep } from "./follow-up-sweep.js";
import { recordEvent } from "./contact-record.js";
import { workHour } from "./outreach-sweep.js";
import { nextSendTime } from "./conversation-scheduler.js";
import { startProactive as defaultStartProactive, startWaitsForYou } from "./reply-agent.js";
import { sweepHeldUnderwrites } from "./held-underwrites.js";
import { liveDealHold } from "./conversation-context.js";
import { threadHealth, STOP_LABEL } from "./shared/thread-health.js";
import { runTodayTimers } from "./today-timers.js";
import { waitingReason } from "./outbox-guard.js";
import { worksOn, machineDays, pacificParts } from "./shared/follow-up-engine.js";
import { isOffDay } from "./shared/follow-up-engine.js";
import { claimDailyRun } from "./daily-gate.js";

// The remedies that end in a text the machine writes itself (not a reply to
// their text): each waits while a reply or a person's draft is in the outbox.
const MACHINE_TEXT_REMEDIES = new Set(["nudge_offer", "nudge_counter", "requote"]);

export const CURSOR_NAME = "conversationAudit";
// The daytime pass keeps its own cursor: `last` on the night's cursor is what
// Today's "From last night" reads, and a noon run must never overwrite it.
export const DAY_CURSOR_NAME = "daytimeDriver";
export const MIN_GAP_MS = 20 * 3600 * 1000;
export const RETRY_WINDOW_HOURS = 3;          // the evening: hour..hour+3 Pacific
export const RETRY_GAP_MS = 20 * 60 * 1000;
export const MAX_DAILY_TRIES = 4;
export const STALE_RUN_MS = 30 * 60 * 1000;
export const EVENTS_DAYS = 45;
export const PACE_MS = 150;
const iso = (ms) => new Date(ms).toISOString();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// iMessage/Android reactions as GHL relays them: an emoji or a verb, then
// the quoted text. Nothing to answer.
const clipText = (t, n = 160) => { const x = String(t || "").replace(/\s+/g, " ").trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
export const isReaction = (body) => /^\s*(?:[\u{1F44D}\u{1F44E}\u{2764}\u{1F602}\u{203C}\u{2753}\u{1F60D}\u{1F64F}]\uFE0F?|Liked|Loved|Laughed at|Emphasized|Disliked|Questioned)\s*(?:to\s*)?[“"']/u.test(String(body || "").replace(/[\u200B\uFEFF]/g, ""));

const jobs = new Map();
// What the machine starts by itself, as opposed to answering something.
const DRIVING_REMEDIES = new Set(["requote", "nudge_counter", "nudge_offer"]);
const jobKey = (locationId, mode) => (mode === "day" ? `${locationId}|day` : locationId);
export const getAuditJob = (locationId, mode = "night") => jobs.get(jobKey(locationId, mode)) || null;
export function _resetJobs() { jobs.clear(); }
export function publicAuditJob(job) { return job ? { ...job } : null; }

/**
 * runConversationAudit({ client, locationId, saved, store, sendsEnabled, deps, now, dryRun, job })
 *   → { result, acted: [{ contactId, kind, action, status, reason, jobId }] }
 *
 * `deps` are the offers router's conversationDeps (ghlLastMessages,
 * latestInbound, queueOfferSend, requoteFromAgentNumbers, …) plus, for
 * tests, `startReply` and `startFollowUpSweep`. A dry run analyses and
 * writes nothing. With the bot switched off the audit still reports —
 * findings are findings — but starts nothing.
 */
export async function runConversationAudit({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now(), dryRun = false, job = null, pace = PACE_MS, mode = "night" }) {
  const config = conversationConfig(saved);
  // The daytime pass (driver.daytime): the same findings, claims and remedies,
  // with a narrower hand. It never releases a person's call or a reply held
  // for less than releaseMinAgeMin, leaves the follow-up sweep and (unless
  // asked) the held underwrites to the night, and asks the thread's brake
  // before it nudges anybody.
  const day = mode === "day";
  const daytime = config.driver?.daytime || {};
  const phase = (p) => { if (job) job.phase = p; };

  phase("reading");
  const since48 = iso(now - 48 * 3600000);
  const [recent, open, windowed, offers, fuCursor, stops] = await Promise.all([
    store.listReplyDrafts(locationId, { since: since48, limit: 2000 }).catch(() => []),
    store.listReplyDrafts(locationId, { status: ["draft", "scheduled", "handled"], limit: 1000 }).catch(() => []),
    store.listContactEventsSince(locationId, iso(now - EVENTS_DAYS * 86400000), { types: AUDIT_EVENT_TYPES, limit: 5000 }).catch(() => []),
    store.listOffers(locationId, { limit: 2000, lean: true }).catch(() => []),
    store.getJobCursor?.(locationId, "followUp").catch(() => null),
    // Stops with no time window (shared/bot-hold.js): this read keeps 45
    // days, and a stop pressed in June still holds. Not caught — an audit
    // that can't tell who is stopped acts on no one.
    botEventsByContact({ store, locationId }),
  ]);
  const events = mergeEvents(windowed, [...stops.values()].flat());
  const byId = new Map();
  for (const d of [...recent, ...open]) if (d?.id) byId.set(d.id, d);
  const drafts = [...byId.values()];
  let pipelineActions = [];
  try { pipelineActions = buildPipeline({ offers, drafts: open, events, jobs: [], config, contactNames: {}, now }).actions || []; } catch { /* counted only */ }

  // The one GHL read: who spoke last, per conversation. Cached ten minutes
  // in the offers router; a failure just means "no row at all" can't be seen
  // tonight, and the result says so.
  let ghlLast = null;
  if (typeof deps.ghlLastMessages === "function") ghlLast = await deps.ghlLastMessages().catch(() => null);

  phase("auditing");
  const result = auditConversations({ drafts, events, offers, ghlLast, pipelineActions, followUpCursorAt: fuCursor?.at || null, config, now,
    mode, releaseMinAgeMin: day ? Number(daytime.releaseMinAgeMin) || 120 : 0 });
  // Held replies with nothing to answer, a day old: closed (shared/conversation-audit.js quietHolds).
  const quiet = quietHolds(open, { now });
  result.findings.push(...quiet);
  if (quiet.length) result.counts.byKind.quiet_hold = quiet.length;

  const acted = [];
  const may = !dryRun && config.enabled;
  // Loose: what the audit starts may send a holding reply the guard passed
  // even when its intent is a person's call (releaseForAudit in reply-agent.js).
  // By day it never is: a person's call waits for a person, bar an agent's
  // reply the bot couldn't place when driver.daytime.releaseOther is on.
  const loose = config.nightlyAudit?.loose !== false;
  const runDeps = { ...deps, releaseHeld: loose,
    ...(day ? { releaseByDay: true, releaseOther: daytime.releaseOther === true } : {}) };

  // The held underwrites, same pass: dropped, closed out, re-run on the
  // agent's numbers, or asked about (held-underwrites.js). Its findings ride
  // on the same result so the card and the queue read one list.
  phase("held underwrites");
  if (!day || daytime.heldSweep === true) try {
    const h = await sweepHeldUnderwrites({ client, locationId, saved, store, sendsEnabled, deps: runDeps, now, dryRun: !may, pace });
    result.findings.push(...h.findings);
    result.counts.held = h.counts;
    result.counts.queued += h.findings.filter((f) => f.action && ["ask_take", "rerun_held"].includes(f.action.type)).length;
    result.counts.owed += h.counts.yours;
    for (const k of ["held_rerun", "held_ask", "held_yours", "held_over", "held_junk", "stale_unsent"]) result.counts.byKind[k] = h.findings.filter((f) => f.kind === k).length;
    acted.push(...h.acted);
  } catch (e) {
    result.counts.held = { error: String(e?.message || e).slice(0, 160) };
  }
  if (!may) return { result, acted, reason: dryRun ? "dry run" : "Conversation AI is switched off — reported, nothing started" };

  phase("acting");
  const startReply = typeof deps.startReply === "function" ? deps.startReply : defaultStartReply;
  const startSweep = typeof deps.startFollowUpSweep === "function" ? deps.startFollowUpSweep : defaultStartFollowUpSweep;
  const startProactive = typeof deps.startProactive === "function" ? deps.startProactive : defaultStartProactive;
  const offerFor = async (f) => (f.offerId && typeof store.getOffer === "function" ? store.getOffer(f.offerId).catch(() => null) : null);
  const claim = async (f, type, extra = {}) => recordEvent({
    store, locationId, contactId: f.contactId, party: f.party || "agent", type, at: iso(now),
    address: f.address || "", offerId: f.offerId || null, source: "sweep", ...extra,
  }).catch(() => ({ inserted: false }));

  // A redraft the reply agent would only stand down from, or that would answer
  // the wrong words, is Matt's — found out before the claim is spent, and put
  // on his queue rather than "started" night after night (2026-09-16: Christian
  // Simonson, under contract; Tim Tilbury, a photo with no text after an
  // answered text; Julie Leonard, our own email echoed back as inbound).
  const norm = (t) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 80);
  const redraftIsYours = async (f, latest) => {
    const hold = await liveDealHold({ store, locationId, contactId: f.contactId, mode: config.routing?.holdOnLiveDeal }).catch(() => null);
    if (hold) return hold.role === "buyer" ? `a buyer on your live deal at ${hold.address} — the bot stays out` : `${hold.address} is under contract with them — the bot stays out`;
    if (!latest?.body) return "";
    if ((Date.parse(latest.at) || 0) < (Date.parse(f.anchorAt) || 0) - 10 * 60000) return "their newest message has no text (a photo or attachment?) — the last one with words was answered";
    const said = norm(latest.body);
    if (said.length > 20 && drafts.some((d) => d.contactId === f.contactId && d.status === "sent" && norm(d.reply) === said)) return "their newest message reads as our own text echoed back — look at it in GHL";
    return "";
  };
  // The reply agent's stand-down while a person was texting them
  // (humanHasThread): "you replied to them 25 minutes ago — you have the thread".
  const YOU_HAD_THE_THREAD = /you have the thread|you replied to them/i;
  const handToMatt = (f, row, why) => {
    row.status = "yours"; row.reason = why; f.action = null; f.why = why;
    result.counts.owed += 1; result.counts.queued = Math.max(0, result.counts.queued - 1);
  };
  // Not a text to answer at all (a tapback, "Ok thank you"): off the findings
  // entirely, so it is neither started nor put on Matt's queue. No claim is
  // spent, so nothing about it is remembered — there is nothing to remember.
  const dropped = new Set();
  const drop = (f, row, why) => {
    row.status = "skipped"; row.reason = why; dropped.add(f);
    result.counts.queued = Math.max(0, result.counts.queued - 1);
    if (result.counts.byKind?.[f.kind] > 0) result.counts.byKind[f.kind] -= 1;
  };
  // What an earlier night's redraft of this same text came to. The claim is
  // per text (auditDedupeKey carries the inbound's time); tries ride on the
  // key as a suffix, so each night is its own claim up to MAX_REDRAFT_TRIES.
  const eventsFor = (c) => events.filter((e) => e?.contactId === c);
  const redraftHistory = (f) => {
    const key = auditDedupeKey(f);
    const claims = eventsFor(f.contactId).filter((e) => e.type === "audit_action" && String(e.dedupeKey || "").startsWith(key))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const lastClaim = claims.at(-1);
    const after = (e) => lastClaim && String(e.at) >= String(lastClaim.at);
    const held = eventsFor(f.contactId).filter((e) => e.type === "reply_held" && after(e)).at(-1) || null;
    const outcome = eventsFor(f.contactId).filter((e) => e.type === "audit_outcome" && e.data?.key === key && after(e)).at(-1) || null;
    return { key, tries: claims.length, held, outcome, lastClaimAt: lastClaim ? (Date.parse(lastClaim.at) || 0) : 0 };
  };

  for (const f of result.findings) {
    if (!f.action) continue;
    // The held sweep already carried out its own findings above.
    if (HELD_SWEEP_KINDS.has(f.kind)) continue;
    const row = { contactId: f.contactId, contactName: f.contactName, address: f.address, kind: f.kind, action: f.action.type, status: "started", reason: "", jobId: null };
    acted.push(row);
    try {
      const a = f.action;
      if (a.type === "book_checkin") {
        // Same key format as the reply agent's own clock (4c‴), so the two
        // can never both set one for the same day.
        const c = await claim(f, "checkin_requested", {
          dedupeKey: `checkin_requested:${a.kind}:${f.contactId}:${String(a.dueAt).slice(0, 10)}`,
          data: { kind: a.kind, phrase: "", dueAt: a.dueAt, draftId: a.draftId || f.draftId || null, by: "audit" },
        });
        row.status = c.inserted ? "clocked" : "already";
        continue;
      }
      if (a.type === "release") {
        // The held reply itself, scheduled at the next open minute. The
        // scheduler's own checks (a person answered since, sends off) still
        // apply at send time.
        const d = await store.getReplyDraft(a.draftId).catch(() => null);
        if (!d || d.status !== "draft") { row.status = "skipped"; row.reason = d ? `the draft is ${d.status}` : "draft gone"; continue; }
        const ts = iso(now);
        const sendAt = nextSendTime({ now, delayMs: 60000, quietHours: config.autoSend.quietHours });
        await store.updateReplyDraft(d.id, { ...d, status: "scheduled", sendAt, scheduledAt: ts, updatedAt: ts,
          autoSend: { decided: true, reason: `released by the ${day ? "daytime pass" : "nightly audit"} — a holding reply, nothing committed` },
          flags: [...(d.flags || []), `released by the ${day ? "daytime pass" : "nightly audit"}`] });
        row.status = "queued"; row.reason = `sends ${sendAt.slice(11, 16)}Z`;
        continue;
      }
      if (a.type === "close") {
        const d = await store.getReplyDraft(a.draftId).catch(() => null);
        if (!d || d.status !== "draft") { row.status = "skipped"; row.reason = d ? `the draft is ${d.status}` : "draft gone"; continue; }
        const ts = iso(now);
        await store.updateReplyDraft(d.id, { ...d, status: "dismissed", sendAt: null, dismissedAt: ts, updatedAt: ts,
          flags: [...(d.flags || []), `closed by the ${day ? "daytime pass" : "nightly audit"}: ${f.why}`] });
        if (client && d.contactId) await removeContactTags(client, d.contactId, [RA_TAGS.draft]).catch(() => {});
        row.status = "closed";
        continue;
      }
      if (a.type === "close_chase") {
        const c = await claim(f, "address_pending_closed", {
          dedupeKey: `address_pending_closed:${f.contactId}:${a.pendingAt}:exhausted`, data: { reason: "exhausted", by: "audit" },
        });
        row.status = c.inserted ? "closed" : "already";
        continue;
      }
      if (day && a.type === "run_follow_up_sweep") { row.status = "skipped"; row.reason = "the follow-up sweep keeps its own hour"; continue; }
      // By day, anything the machine STARTS asks the brake first: a thread
      // that is annoyed, dead, stopped or a person's is not nudged.
      if (day && DRIVING_REMEDIES.has(a.type)) {
        const health = threadHealth({ offer: offers.find((o) => o.id === f.offerId) || null, drafts: drafts.filter((d) => d.contactId === f.contactId), events: events.filter((e) => e.contactId === f.contactId), now });
        if (!health.drive) { row.status = "stopped"; row.reason = `${health.reason}: ${STOP_LABEL[health.reason] || health.detail}`; continue; }
      }
      let latest = null;
      let redraftKey = null;
      if (a.type === "redraft") {
        latest = typeof deps.latestInbound === "function" ? await deps.latestInbound(f.contactId).catch(() => null) : null;
        const why = await redraftIsYours(f, latest);
        // Our own words echoed back are nothing to answer, and nothing for you.
        if (why && /echoed back/.test(why)) { drop(f, row, "their newest message is our own text echoed back — nothing to answer"); continue; }
        if (why) { handToMatt(f, row, why); continue; }
        // Read the text BEFORE anything is claimed. A tapback ("👍 to 'Sounds
        // good…'") or a closer ("Ok thank you") is them ending the thread, not
        // asking anything: not a finding. Until 2026-09-22 the claim went
        // first, so the next night reported "drafting was tried … nothing
        // came of it" for a thumbs-up.
        if (!latest?.body) { row.status = "skipped"; row.reason = "no inbound text to answer"; continue; }
        // What they said is on the row, so Today shows it.
        f.evidence = { ...(f.evidence || {}), inbound: clipText(latest.body) };
        // Every text since our last one, not just the newest: a lead and then
        // "Not really" is a lead (Shannon Honingford, 2026-09-29).
        const texts = typeof deps.unansweredInbound === "function"
          ? ((await deps.unansweredInbound(f.contactId).catch(() => null)) || [latest.body]) : [latest.body];
        // A plain no to our check-in ends it — unless our offer is out, when
        // the no may be their pass and the reply agent records it.
        const liveOffer = offers.some((o) => o?.contactId === f.contactId && ((o.deal && !dealIsOver(o.deal)) || (!o.deal && OPEN_STATUSES.has(effectiveStatus(o)))));
        // An auto-reply (Redfin's "different number for texting", the eXp
        // desk) is a machine, not them: nothing to answer (2026-10-14).
        const ends = (t) => isReaction(t) || isAutoReply(t) || isCloser(t) || (!liveOffer && isPlainNo(t));
        if (texts.length && texts.every(ends)) {
          const why = texts.every((t) => isAutoReply(t)) ? "an auto-reply, not a person"
            : texts.every((t) => isReaction(t)) ? "a reaction, not a text"
            : texts.every((t) => isReaction(t) || isCloser(t)) ? "a closer, not a question" : "a no to our check-in — nothing to answer";
          drop(f, row, why);
          continue;
        }
        // An earlier night already tried this text. If the bot stood down for
        // a reason (a bot-off tag, a live deal, "you have the thread"), that
        // reason is the row — not "nothing came of it". Otherwise try again,
        // up to MAX_REDRAFT_TRIES: the per-contact cap that stopped it resets
        // by the next night.
        const h = redraftHistory(f);
        if (h.tries > 0) {
          // Why it stood down comes first: "bot is off (tag: stop bot)" is the
          // row, not "a reply was started" (Michael Lindekugel, 2026-09-29).
          // Except "you have the thread": that held while you were texting
          // them. You didn't answer this one, and by tonight the thread is the
          // bot's again (2026-10-04, a buyer's "which counties" sat on the Desk).
          const yoursForAWhile = h.held && YOU_HAD_THE_THREAD.test(String(h.held.data?.reason || ""));
          if (h.held && !yoursForAWhile) { handToMatt(f, row, `the bot stood down: ${String(h.held.data?.reason || "held").slice(0, 160)}`); continue; }
          if (now - h.lastClaimAt < REDRAFT_RETRY_AFTER_MS && !h.outcome) { handToMatt(f, row, "a reply was started on an earlier run tonight"); continue; }
          if (h.tries >= MAX_REDRAFT_TRIES) {
            // Three nights and the bot found nothing to say to a text that
            // asks nothing and names nothing: there is nothing to answer.
            // A question or a number is still yours (Matt, 2026-10-04).
            if (texts.every((t) => !/[?\d]/.test(String(t || "")))) {
              // On the record, so tomorrow's audit reads it as answered (letGoAfter).
              await claim(f, "reply_not_needed", { source: "sweep", dedupeKey: `reply_not_needed:${h.key}`, data: { intent: "audit", tries: h.tries } });
              drop(f, row, `nothing to answer — the bot read it ${h.tries} nights and had nothing to say`);
              continue;
            }
            handToMatt(f, row, `drafting was tried ${h.tries} nights running and produced no reply${h.outcome?.data?.reason ? ` (last: ${String(h.outcome.data.reason).slice(0, 120)})` : ""}`);
            continue;
          }
        }
        redraftKey = h.tries > 0 ? `${h.key}:try${h.tries + 1}` : h.key;
      }
      // A text the machine starts waits while their text (or your own draft)
      // is in the outbox — unclaimed, so tomorrow's pass can still act.
      if (MACHINE_TEXT_REMEDIES.has(a.type)) {
        const waiting = await waitingReason({ store, locationId, contactId: f.contactId });
        if (waiting) { row.status = "skipped"; row.reason = waiting; continue; }
      }
      // A nudge at our number, nobody has checked it and they were never given
      // it (manual pricing): startProactive would refuse it after the claim.
      // Unclaimed, so a later pass can nudge once someone has.
      if (a.type === "nudge_offer") {
        const offer = await offerFor(f);
        if (offer && await startWaitsForYou({ client, store, locationId, saved, contactId: f.contactId, kind: "offer_nudge", offer })) { row.status = "skipped"; row.reason = WAITS_FOR_PERSON_LINE; continue; }
      }
      // Everything that ends in a text is claimed first, so a second audit
      // the same night — or the morning sweep — starts nothing twice.
      const c = await claim(f, "audit_action", { dedupeKey: redraftKey || auditDedupeKey(f), data: { kind: f.kind, action: a.type, why: f.why } });
      if (!c.inserted) {
        // Claimed earlier tonight (a second run, or the daytime pass): it is
        // in hand, and a retry is tomorrow's decision.
        if (a.type === "redraft") handToMatt(f, row, "a reply was started on an earlier run tonight");
        else row.status = "claimed";
        continue;
      }
      if (a.type === "redraft") {
        const r = await startReply({
          client, locationId, saved, store, contactId: f.contactId, message: String(latest.body).slice(0, 4000),
          channel: /email/i.test(latest.type || "") ? "email" : "sms", attachments: latest.attachments, sendsEnabled, deps: runDeps,
        });
        if (r?.skipped && r.echo) { drop(f, row, r.skipped); }
        else if (r?.skipped) {
          // Nothing was drafted, and the text is still theirs to see answered:
          // the row says exactly why, and the outcome is on the record so
          // tomorrow's try can read it.
          row.status = "skipped"; row.reason = r.skipped;
          await claim(f, "audit_outcome", { dedupeKey: `audit_outcome:${redraftKey}`, data: { key: auditDedupeKey(f), outcome: "skipped", reason: String(r.skipped).slice(0, 200) } });
          handToMatt(f, row, `not drafted: ${String(r.skipped).slice(0, 160)}`);
        } else row.jobId = r?.job?.id || null;
      } else if (a.type === "queue_offer_send") {
        if (typeof deps.queueOfferSend !== "function") { row.status = "skipped"; row.reason = "offer sends are not wired"; continue; }
        await deps.queueOfferSend({ offerId: f.offerId, reason: "the agent said the number works and nothing went (nightly audit)" });
        row.status = "queued";
      } else if (a.type === "requote") {
        if (typeof deps.requoteFromAgentNumbers !== "function") { row.status = "skipped"; row.reason = "re-quoting is not wired"; continue; }
        const r = await deps.requoteFromAgentNumbers({ contactId: f.contactId, addressHint: f.address });
        if (r?.waitsForYou) handToMatt(f, row, r.reason);
        else if (r?.ok === false) {
          // Nothing to re-run on after all (their take predates our last
          // price — Mike Renard, 2026-09-16): keep it alive the other way.
          row.reason = r.reason || "re-quote declined";
          const offer = await offerFor(f);
          if (offer && loose) {
            const n = await startProactive({ client, locationId, saved, store, contactId: f.contactId, kind: "counter_nudge", offer, subject: { address: f.address }, sendsEnabled, deps: runDeps });
            if (n?.skipped) { row.status = "skipped"; row.reason += `; nudge: ${n.skipped}`; } else { row.action = "nudge_counter"; row.jobId = n?.job?.id || null; }
          } else row.status = "skipped";
        }
      } else if (a.type === "nudge_counter" || a.type === "nudge_offer") {
        const offer = await offerFor(f);
        if (!offer) { row.status = "skipped"; row.reason = "offer gone"; continue; }
        const kind = a.type === "nudge_counter" ? "counter_nudge" : "offer_nudge";
        const r = await startProactive({ client, locationId, saved, store, contactId: f.contactId, kind, offer, subject: { address: f.address }, sendsEnabled, deps: runDeps });
        if (r?.skipped) { row.status = "skipped"; row.reason = r.skipped; } else row.jobId = r?.job?.id || null;
      } else if (a.type === "run_follow_up_sweep") {
        try {
          const j = startSweep({ client, locationId, saved, store, sendsEnabled, deps: runDeps, trigger: "audit", now });
          row.jobId = j?.id || null;
        } catch (e) { row.status = "skipped"; row.reason = String(e?.message || e).slice(0, 120); }
      } else {
        row.status = "skipped"; row.reason = `no remedy wired for ${a.type}`;
      }
    } catch (e) {
      row.status = "error"; row.reason = String(e?.message || e).slice(0, 160);
    }
    if (pace > 0) await wait(pace);
  }
  if (dropped.size) result.findings = result.findings.filter((f) => !dropped.has(f));

  // The timers ride the daytime pass (today-timers.js): a priced offer nobody
  // floated, a thread gone quiet, a failed underwrite worth one more try.
  // A no-op unless driver.timers is on.
  if (day) {
    phase("timers");
    const run = typeof deps.runTodayTimers === "function" ? deps.runTodayTimers : runTodayTimers;
    try {
      const t = await run({ client, locationId, saved, store, deps, now });
      for (const r of t.results || []) acted.push({ contactId: r.contactId, contactName: "", address: "", kind: `timer_${r.kind}`, action: r.move, status: r.status, reason: r.reason || "", jobId: null });
    } catch (e) {
      acted.push({ contactId: null, contactName: "", address: "", kind: "timers", action: "run", status: "error", reason: String(e?.message || e).slice(0, 160), jobId: null });
    }
  }
  return { result, acted, reason: "" };
}

/**
 * startConversationAudit({ client, locationId, saved, store, sendsEnabled, deps, trigger, dryRun, now }) → job
 *
 * The outreach sweep's pattern verbatim: one job per location, the run on
 * the cursor while it goes, the summary there when it's over.
 */
export function startConversationAudit({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, trigger = "manual", dryRun = false, now = Date.now(), pace = PACE_MS, mode = "night" }) {
  const cursorName = mode === "day" ? DAY_CURSOR_NAME : CURSOR_NAME;
  const existing = jobs.get(jobKey(locationId, mode));
  if (existing?.status === "running") throw Object.assign(new Error("a conversation audit is already running for this location"), { http: 409 });
  const job = { id: `${mode === "day" ? "dd" : "ca"}-${Date.now().toString(36)}`, locationId, mode, trigger, dryRun, status: "running", phase: "reading", startedAt: iso(now), finishedAt: null, counts: null, findings: [], acted: [], error: null };
  jobs.set(jobKey(locationId, mode), job);
  const stamp = async (patch) => {
    const cur = await store.getJobCursor?.(locationId, cursorName).catch(() => null);
    await store.setJobCursor?.(locationId, cursorName, { at: cur?.at || iso(now), doc: { ...(cur?.doc || {}), ...patch } }).catch(() => {});
  };
  const summary = () => ({
    id: job.id, trigger, dryRun, status: job.status, startedAt: job.startedAt, finishedAt: job.finishedAt,
    counts: job.counts, ghlRead: job.ghlRead ?? null, findings: job.findings.slice(0, 150), acted: job.acted.slice(0, 150),
    quietWins: (job.quietWins || []).slice(0, 100), error: job.error, reason: job.reason || "",
    leaks: job.leaks ?? null,
  });
  stamp({ run: { id: job.id, trigger, startedAt: job.startedAt } })
    .then(() => runConversationAudit({ client, locationId, saved, store, sendsEnabled, deps, now, dryRun, job, pace, mode }))
    .then(async ({ result, acted, reason }) => {
      // What an earlier run already reported (report only). `seen` is only
      // written here, when a run finishes, so a failed one can't reset it.
      const prior = (await store.getJobCursor?.(locationId, cursorName).catch(() => null))?.doc || {};
      result.findings = markCarried(result.findings, prior.last || null, { runAt: job.startedAt, seen: prior.seen || null });
      result.counts = { ...result.counts, carried: result.findings.filter((f) => owedFinding(f) && carriedFinding(f, job.startedAt)).length };
      const seen = seenMap(result.findings, prior.seen || null, { keepOld: result.ghlRead === false });
      job.counts = result.counts; job.findings = result.findings; job.acted = acted; job.quietWins = result.quietWins; job.ghlRead = result.ghlRead; job.reason = reason;
      // The night's leak count (the Line view's own arithmetic), for "Leaks
      // last night" on Today. Best-effort: the audit is done either way.
      if (mode !== "day") {
        job.phase = "leaks";
        try {
          const { lineFor, leakSummary } = await import("./line.js");
          job.leaks = leakSummary(await lineFor({ store, locationId, saved, buyerBook: deps.buyerBook || null }));
        } catch { job.leaks = null; }
      }
      job.status = "done"; job.phase = ""; job.finishedAt = new Date().toISOString();
      await stamp({ run: null, last: summary(), seen });
    })
    .catch(async (e) => {
      job.status = "error"; job.phase = ""; job.error = String(e?.message || e).slice(0, 300); job.finishedAt = new Date().toISOString();
      await stamp({ run: null, last: summary(), ...(trigger === "daily" || trigger === "daytime" ? { failed: true, error: job.error } : {}) });
    });
  return job;
}

/**
 * nightClock(store) → the store as a nightly job's gate should read it.
 *
 * The night's run is its own clock (`lastDaily`), not the cursor's `at`: a
 * run by hand at noon (three of them on 2026-09-16) stamps `at` too, and
 * must not read as "already ran tonight" and skip the evening one.
 * daily-gate.js claimDailyRun takes `at` as the day's run when there is no
 * `lastDaily`; this hides it from the gate and nothing else.
 */
export function nightClock(store) {
  return {
    getJobCursor: async (locationId, name) => {
      const c = await store.getJobCursor?.(locationId, name);
      return c && !c.doc?.lastDaily ? { ...c, at: null } : c;
    },
    setJobCursor: (locationId, name, v) => store.setJobCursor?.(locationId, name, v),
  };
}

/**
 * maybeRunConversationAudit({ client, locationId, saved, store, sendsEnabled, deps, now }) → boolean
 *
 * The tick's decision: once a day in its Pacific window (config
 * nightlyAudit.hour, 19 by default — after the promise window closes — and
 * the RETRY_WINDOW_HOURS after it), a failed or vanished run retried through
 * the evening, never twice a day. Since 2026-11-09 the night may start
 * anywhere in the window (daily-gate.js claimDailyRun): a deploy across 7pm
 * used to skip the night.
 */
export async function maybeRunConversationAudit({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now() }) {
  const config = conversationConfig(saved);
  if (!config.nightlyAudit?.enabled) return false;
  const gate = await claimDailyRun({
    store: nightClock(store), locationId, cursorName: CURSOR_NAME, now,
    hourNow: workHour(now), startHour: config.nightlyAudit.hour, windowHours: RETRY_WINDOW_HOURS,
    running: jobs.get(locationId)?.status === "running",
    maxTries: MAX_DAILY_TRIES, retryGapMs: RETRY_GAP_MS, staleRunMs: STALE_RUN_MS, minGapMs: MIN_GAP_MS,
  });
  if (!gate.go) return false;
  startConversationAudit({ client, locationId, saved, store, sendsEnabled, deps, trigger: "daily", now });
  return true;
}

/**
 * maybeRunDaytimeDriver({ client, locationId, saved, store, sendsEnabled, deps, now }) → boolean
 *
 * The audit's acting pass by day (driver.daytime, off by default; the dial
 * turns it on at Normal): every `everyHours` between `startHour` and
 * `endHour` Pacific, on its own cursor. The same gating as the night's: the
 * cursor is written before the run, a run that died is retried once it is
 * stale, and the day's tries are capped. Weekends are skipped unless the
 * auto-send setting says machine-started texts may go then, because
 * everything this starts is machine-started. A day off Matt lists
 * (autoSend.offDays) is skipped the same way.
 */
export async function maybeRunDaytimeDriver({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now() }) {
  const config = conversationConfig(saved);
  const dt = config.driver?.daytime;
  if (!config.enabled || !dt?.enabled) return false;
  const h = workHour(now);
  if (h < dt.startHour || h >= dt.endHour) return false;
  if (!worksOn(pacificParts(now).wd, machineDays(config.autoSend?.weekends))) return false;
  if (isOffDay(now, config.autoSend?.offDays)) return false;
  if (jobs.get(jobKey(locationId, "day"))?.status === "running" || jobs.get(jobKey(locationId, "night"))?.status === "running") return false;

  const cursor = await store.getJobCursor?.(locationId, DAY_CURSOR_NAME).catch(() => null);
  const doc = cursor?.doc || {};
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(now));
  const triesToday = doc.day === today ? Number(doc.tries) || 0 : 0;
  const maxTries = Math.ceil((dt.endHour - dt.startHour) / dt.everyHours) + 2;
  if (triesToday >= maxTries) return false;
  const lastRun = doc.lastRun ? Date.parse(doc.lastRun) : null;
  const stale = doc.run?.startedAt && now - Date.parse(doc.run.startedAt) >= STALE_RUN_MS;
  const due = lastRun == null || now - lastRun >= dt.everyHours * 3600000;
  // A run still on the cursor and not yet stale may simply be going (another
  // broker, or this one a minute ago): leave it.
  if (doc.run && !stale) return false;
  if (!due && !(stale || doc.failed)) return false;
  if (!due && now - lastRun < RETRY_GAP_MS) return false;

  await store.setJobCursor?.(locationId, DAY_CURSOR_NAME, { at: iso(now), doc: { day: today, tries: triesToday + 1, lastRun: iso(now), last: doc.last || null, ...(stale ? { staleRun: doc.run } : {}) } }).catch(() => {});
  startConversationAudit({ client, locationId, saved, store, sendsEnabled, deps, trigger: "daytime", now, mode: "day" });
  return true;
}

/* ---------- the boot pass (2026-11-09) ---------- */

// A reply job lives in memory: a deploy or a crash drops the ones waiting on
// their debounce or on the model, and until now nothing picked those texts
// up before the daytime pass or the 7pm audit. Every text is written down as
// it arrives (`inbound_received`, reply-agent.js recordInbound), so about
// five minutes after the broker starts, the last hour's texts that have no
// reply, hold or "nothing to answer" after them go back through startReply:
// the caps, the stand-down, the gates and the dial all apply, as if the
// webhook had just fired. Off until nightlyAudit.bootPass is switched on.
export const BOOT_PASS_CURSOR = "bootPass";
export const BOOT_PASS_DELAY_MS = 5 * 60 * 1000;
export const BOOT_PASS_WINDOW_MS = 60 * 60 * 1000;
export const BOOT_PASS_STALE_MS = 10 * 60 * 1000;
// Deploys ran up to 14 a day in October; this bounds a crash loop.
export const BOOT_PASS_MAX_DAILY_TRIES = 30;
export const BOOT_PASS_MAX_TRIES_PER_BOOT = 3;
// GHL's newest text more than this before the one recorded is some other
// text (the recorded one was a photo with no words): left alone.
const BOOT_PASS_READBACK_SLACK_MS = 5 * 60 * 1000;
// What says the pipeline already decided about a text.
const SETTLED_TYPES = ["reply_held", "reply_not_needed", "unsubscribed"];
const bootRuns = new Set();

/**
 * runBootPass({ client, locationId, saved, store, sendsEnabled, deps, now, pace })
 *   → { considered, redriven: [{ contactId, jobId, skipped }], left: [{ contactId, why }] }
 *
 * `deps` are the offers router's conversationDeps (latestInbound reads the
 * text back from GHL; the record never holds the words) plus, for tests,
 * `startReply`.
 */
export async function runBootPass({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now(), pace = PACE_MS }) {
  const out = { considered: 0, redriven: [], left: [] };
  const since = iso(now - BOOT_PASS_WINDOW_MS);
  const [events, drafts] = await Promise.all([
    store.listContactEventsSince(locationId, since, { types: [INBOUND_RECEIVED, ...SETTLED_TYPES], limit: 2000 }),
    store.listReplyDrafts(locationId, { since, limit: 2000 }),
  ]);
  const newest = new Map();
  for (const e of events) {
    if (e?.type !== INBOUND_RECEIVED || !e.contactId || e.data?.noise) continue;
    const prev = newest.get(e.contactId);
    if (!prev || String(e.at) > String(prev.at)) newest.set(e.contactId, e);
  }
  // A reply job this broker already has for them (a webhook since the boot).
  const inHand = new Set(listReplyJobs(locationId, { limit: Infinity }).filter((j) => j.status !== "superseded").map((j) => j.contactId));
  const startReply = typeof deps.startReply === "function" ? deps.startReply : defaultStartReply;
  for (const [contactId, e] of newest) {
    out.considered++;
    const at = String(e.at);
    const leave = (why) => out.left.push({ contactId, why });
    if (drafts.some((d) => d?.contactId === contactId && String(d.createdAt || "") >= at && answersInbound(d))) { leave("answered"); continue; }
    if (events.some((x) => x?.contactId === contactId && SETTLED_TYPES.includes(x.type) && String(x.at) >= at)) { leave("settled"); continue; }
    if (inHand.has(contactId)) { leave("a reply is already being drafted here"); continue; }
    const latest = typeof deps.latestInbound === "function" ? await deps.latestInbound(contactId).catch(() => null) : null;
    if (!latest?.body) { leave("no text to read back from GHL"); continue; }
    if ((Date.parse(latest.at) || 0) < (Date.parse(at) || 0) - BOOT_PASS_READBACK_SLACK_MS) { leave("GHL's newest text is older than the one that came in"); continue; }
    try {
      const r = await startReply({
        client, locationId, saved, store, contactId, message: String(latest.body).slice(0, 4000),
        channel: e.data?.channel === "email" || /email/i.test(latest.type || "") ? "email" : "sms",
        attachments: latest.attachments || 0, sendsEnabled, deps,
      });
      out.redriven.push({ contactId, jobId: r?.job?.id || null, skipped: r?.skipped || null });
    } catch (err) {
      out.redriven.push({ contactId, jobId: null, skipped: `error: ${String(err?.message || err).slice(0, 120)}` });
    }
    if (pace > 0) await wait(pace);
  }
  return out;
}

/**
 * maybeRunBootPass({ client, locationId, saved, store, sendsEnabled, deps, now, bootAt }) → boolean
 *
 * Once per broker start, about five minutes in, claimed on its cursor first
 * (the audit's gating: the cursor is written before the run, a run that died
 * is retried once stale, the day's tries are capped). A newer broker's boot
 * on the cursor means this one is the old broker of a deploy: its pass, not
 * ours.
 */
export async function maybeRunBootPass({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now(), bootAt = null, pace = PACE_MS }) {
  const config = conversationConfig(saved);
  if (!config.enabled || config.nightlyAudit?.bootPass !== true) return false;
  if (!Number.isFinite(bootAt) || now - bootAt < BOOT_PASS_DELAY_MS) return false;
  if (bootRuns.has(locationId)) return false;
  const boot = iso(bootAt);
  const cursor = await store.getJobCursor?.(locationId, BOOT_PASS_CURSOR).catch(() => null);
  const doc = cursor?.doc || {};
  if (doc.bootAt && String(doc.bootAt) > boot) return false;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(now));
  const triesToday = doc.day === today ? Number(doc.tries) || 0 : 0;
  if (triesToday >= BOOT_PASS_MAX_DAILY_TRIES) return false;
  const sameBoot = doc.bootAt === boot;
  if (sameBoot) {
    const stale = doc.run?.startedAt && now - Date.parse(doc.run.startedAt) > BOOT_PASS_STALE_MS;
    if (doc.run && !stale) return false;
    if (!(doc.failed || stale)) return false;
    if ((Number(doc.bootTries) || 0) >= BOOT_PASS_MAX_TRIES_PER_BOOT) return false;
  }
  const base = { bootAt: boot, day: today, tries: triesToday + 1, bootTries: sameBoot ? (Number(doc.bootTries) || 0) + 1 : 1, last: doc.last || null };
  await store.setJobCursor?.(locationId, BOOT_PASS_CURSOR, { at: iso(now), doc: { ...base, run: { startedAt: iso(now) } } });
  bootRuns.add(locationId);
  try {
    const r = await runBootPass({ client, locationId, saved, store, sendsEnabled, deps, now, pace });
    const last = { at: iso(now), finishedAt: new Date().toISOString(), status: "done", considered: r.considered,
      redriven: r.redriven.length, started: r.redriven.filter((x) => x.jobId).length, left: r.left.length };
    await store.setJobCursor?.(locationId, BOOT_PASS_CURSOR, { at: iso(now), doc: { ...base, run: null, failed: false, last } }).catch(() => {});
    if (r.redriven.length) console.log(`boot pass for ${locationId}: ${last.started} of ${r.redriven.length} text(s) a restart left unanswered started again`);
  } catch (e) {
    const error = String(e?.message || e).slice(0, 200);
    await store.setJobCursor?.(locationId, BOOT_PASS_CURSOR, { at: iso(now), doc: { ...base, run: null, failed: true, error,
      last: { at: iso(now), finishedAt: new Date().toISOString(), status: "error", error } } }).catch(() => {});
  } finally {
    bootRuns.delete(locationId);
  }
  return true;
}
