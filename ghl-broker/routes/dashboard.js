import { readOperations } from "../operations.js";
// routes/dashboard.js — read-only aggregates for the standalone Dashboard page.
// Mounted at /api/dashboard.
//
//   GET /api/dashboard/summary        local metrics: offers/sends/outreach per day
//   GET /api/dashboard/ghl/tags       live GHL contact counts per tag
//   GET /api/dashboard/ghl/messages   GHL calls/texts/emails per day (bounded scan)
//   GET /api/dashboard/ghl/contacts   GHL contacts created per day (dateAdded)
//
// The three endpoints are deliberately separate: /summary is pure local DB and
// fast; the two /ghl endpoints hit GoHighLevel and each degrades independently
// to { ok: true, scopeMissing: true } when the location's Private Integration
// token lacks the needed scope (contacts.readonly / conversations.readonly),
// so the frontend shows a warning banner instead of an error. A slow scan
// answers { ok: true, pending: true } and keeps running server-side — the
// client polls until the cached result lands.
//
// All bucketing happens here in JS from lean store rows — the store's Postgres
// and JSON-file backends stay trivially in parity that way. Buckets are the
// VIEWER's local calendar days: the client passes tz_offset (minutes, from
// Date.getTimezoneOffset()) and every timestamp is shifted before slicing the
// day. Daily arrays are dense (one zero-filled entry per day in the window) so
// chart components never handle gaps.

import { settlePromise, heldTriageForPromises } from "../promise-sweep.js";
import { recordEvent } from "../contact-record.js";
import { recordRowFeedback } from "../row-feedback.js";
import { latestRowFeedback, publicRowFeedback, ROW_FEEDBACK_EVENT, ROW_FEEDBACK_DAYS } from "../shared/row-feedback.js";
import { addDismissal, removeDismissal, applyDismissals, TODAY_DISMISS_CURSOR } from "../shared/today-dismiss.js";
import { answerPartnerQuestion, forgetAnswer } from "../partner-answer.js";
import express from "express";
import { machineTrouble, normalizeKeyHealth, providerTroubles, emptyRunTroubles, PULSE_EVENT_TYPES, KEY_HEALTH_CURSOR, MACHINE_TROUBLE_CURSOR } from "../shared/machine-health.js";
import { stoppedEarlyTrouble, retryHoldFrom } from "../shared/underwrite-retry.js";
import { store } from "../store.js";
import {
  countContactsByTag, searchConversations, listConversationMessages, searchContactsCreatedSince,
} from "../ghl.js";
import { offerFunnel, counterSpread, passReasons, followUpPerformance, passThemes, followUpsFromOutbox, COUNTING_CHANGED } from "../shared/funnel.js";
import { stopReply } from "../shared/outreach-scorecard.js";
import { storedOutreachScorecard } from "../outreach-scorecard.js";
import { buildPipeline, coldNoReplyCount } from "../shared/pipeline.js";
import { createMemo, heavyGate, settingsSig } from "../read-memo.js";
import { owedPromises } from "../shared/promise-owed.js";
import { selfNames, selfContactIds, withoutSelf } from "../shared/self-contact.js";
import { autopilotSummary, graduationReport, readSpan, GRADUATION } from "../shared/graduation.js";
import { buildFlow, FLOW_STAGES } from "../shared/flow.js";
import { buildDigest } from "../shared/digest.js";
import { lessons, dealScorecard } from "../shared/post-mortem.js";
import { calibrationReport } from "../shared/calibration.js";
import { lostBy } from "../shared/lost-by.js";
import { autoPricingOn, effectiveSettings } from "../shared/offer-calc.js";
import { listPipelines, getContact, searchOpportunities } from "../ghl.js";
import { mapPool } from "../map-pool.js";
import { reconcileLocation, CURSOR_NAME as MIRROR_CURSOR, acquisitionsPipeline, pipelinesFor } from "../ghl-mirror.js";
import { runStagePlan, listAcquisitionOpportunities, setCardStage } from "../tier-check.js";
import { runMigration } from "../acq-migrate.js";
import { boardCounts, stageKeys, stageKeyOf, CARD_STAGE_LABEL, CARD_STAGES } from "../shared/ghl-stages.js";
import { stageCounts } from "../shared/offer-stage.js";
import { annotateCurrent } from "../shared/current-offer.js";
import { listJobs as listUnderwriteJobs, publicJob as publicUnderwriteJob, AUTO_UNDERWRITE_ENABLED } from "../auto-underwrite.js";
import { draftStats, normalizeConversationAi } from "../shared/conversation-ai.js";
import { detectAutonomy, AUTONOMY_LABEL } from "../shared/autonomy.js";
import { conversationConfig, standDownForHold } from "../reply-agent.js";
import { holdFor, botEventsFor } from "../bot-hold.js";
import { holdLine, pauseUntil, mergeEvents, BOT_EVENT_TYPES, PACES, paceOf, botHold } from "../shared/bot-hold.js";
import { allEventsSince } from "../contact-events.js";
import { lineFor, dealRoomIds } from "../line.js";
import { rentcastBudget } from "../outreach-sweep.js";
import { followUpEngineFor } from "../follow-up-engine.js";
import { startConversationAudit, getAuditJob, publicAuditJob, CURSOR_NAME as AUDIT_CURSOR, DAY_CURSOR_NAME } from "../conversation-audit.js";
import { auditActions, withCurrentOffers, stillOwed, releasableHeld, summarize as summarizeAudit } from "../shared/conversation-audit.js";
import { handOffs } from "../shared/hand-off.js";
import { ghlPingsOn } from "../shared/ghl-pings.js";
import { runGhlPings, CURSOR_NAME as GHL_PINGS_CURSOR } from "../ghl-pings.js";
import { normalizeSlack, slackOn, SLACK_STREAMS } from "../shared/slack-notify.js";
import { runSlackEventsNow, reconcileSlackNow, runSlackPings, postMorning, postEvening, testSlack, CURSOR_NAME as SLACK_CURSOR, PINGS_CURSOR as SLACK_PINGS_CURSOR, MORNING_CURSOR as SLACK_MORNING_CURSOR, EVENING_CURSOR as SLACK_EVENING_CURSOR } from "../slack-notify.js";
import { runNeedsMatt } from "../needs-matt.js";
import { NEEDS_MATT_CURSOR, needsMattPassAt } from "../shared/needs-matt.js";
import { needWhere, needDealIds, heldBuyerCount, heldBuyerDrafts, dealsWaiting } from "../shared/needs-where.js";
import { foldDesk, heldVerdicts, nameRows, deskKpis, TODAY_SECTIONS, urgentReasons, pacificStart, machineDrives, withoutQueuedCalls, GHL_CALLS_EMPTY } from "../shared/desk.js";
import { ghlCallsOn, liveGhlQueues, GHL_CALL_EVENT_TYPES, ghlCallWindow } from "../shared/ghl-calls.js";
import { runGhlCalls, startGhlCalls, getGhlCallsJob, summarizeRun, patchCursor as patchGhlCallsCursor, pacificDay, CURSOR_NAME as GHL_CALLS_CURSOR } from "../ghl-calls.js";
import { knownCitiesFrom, heldOnTheMachine } from "../shared/held-underwrites.js";
import { callList, briefFor, normalizeDesk } from "../shared/call-list.js";
import { attachNextFollowUpsFor } from "../next-follow-up.js";
import { LAST_ACTIVITY_TYPES, INBOUND_EVENT_TYPES as LAST_IN_TYPES } from "../shared/last-activity.js";
import { normalizeLineTargets, lineJobs, errorsByArea } from "../shared/line.js";
import { jobSwitches } from "../job-switches.js";
import { laneHoldsFor } from "../lane-breaker.js";
import { normalizeGhlStages } from "../shared/ghl-stages.js";
import { agentRoster } from "../agent-pulse.js";
import { loadTierOne, passTierOne, kickTierOne, addTierOne } from "../tier-one.js";
import { maybeSweepHandReplies } from "../hand-reply-sweep.js";
import { startCoach, coachReport, coachForContact, applyCoachProposal, rejectCoachProposal, revertCoachProposal, fileCoachProposal, previewCoachProposal } from "../coach.js";

// Same expression routes/offers.js reads: the broker's one send gate. The
// pipeline only REPORTS it, so the console can say whether a draft's Send
// would actually send.
const CARD_SENDS_ENABLED = process.env.CARD_SENDS_ENABLED === "true";
// How far back the board looks for blasts, opens and replies. A blast older
// than this is not a live disposition, it is history.
const PIPELINE_EVENT_DAYS = 90;
const PIPELINE_EVENT_LIMIT = 5000;
// The open drafts, read as two lists (FUP-02, 2026-11-09): the held ones (a
// reply waiting on Matt, his yes among them) on their own, and the scheduled
// ones (machine texts, a deal blast's hundreds) beside them. One newest-500
// list let a blast push the oldest held yes out of the read, and Needs Matt
// and the GHL calls took that as done. A read that hits its cap says so
// (`capped`), and those runners treat a row missing from it as unknown.
const HELD_DRAFTS_CAP = 5000;
const SCHEDULED_DRAFTS_CAP = 500;
const PIPELINE_EVENT_TYPES = [
  "blast_sent", "dataroom_sent", "dataroom_viewed",
  "investor_evaluating", "investor_committed", "investor_passed",
  "follow_up_sent", "text_summary", "call_summary", "call_attempt",
  "outreach_sent",
  "promise_made", "promise_owed", "promise_kept",
  // A booked time keeps a promised walk-through time (shared/promise-owed.js).
  "call_booked",
  "underwrite_dropped", "texts_elsewhere",
  "drive_stopped", "drive_resumed", "hand_reply", "investor_minded", "referral_mentioned",
  // An agent's partner terms: the Desk's partner row (shared/call-list.js).
  "partner_terms",
  // An email they texted, to check, until one is saved (shared/call-list.js).
  "email_offered", "email_saved",
  // The gatekeeper line's notes that went and their answers: its call rows.
  "gatekeeper_sent", "gatekeeper_replied",
  // The lot finder's texts that went and the owners' answers: its call row.
  "lot_owner_sent", "lot_owner_replied",
];

const DAY_MS = 86400000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

// Epoch ms from a GHL timestamp that may be a number, numeric string, or ISO.
const msOf = (v) => {
  if (v === null || v === undefined || v === "") return NaN;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : NaN;
};

// The viewer-local day key ("2026-08-05") for a timestamp.
const dayKey = (ts, tzOffset) => new Date(ts - tzOffset * 60000).toISOString().slice(0, 10);

// The reporting window: UTC start/end instants + the dense list of local day
// keys. Ends on the viewer's "today" unless endKey ("YYYY-MM-DD", a local
// day) asks for a window ending on a past day — the date-picker view.
function windowFor(days, tzOffset, endKey) {
  const todayLocal = Math.floor((Date.now() - tzOffset * 60000) / DAY_MS);
  let endLocal = todayLocal;
  if (endKey) {
    const d = Math.floor(Date.parse(`${endKey}T00:00:00Z`) / DAY_MS);
    if (Number.isFinite(d)) endLocal = clamp(d, todayLocal - 365, todayLocal);
  }
  const startLocalDay = endLocal - days + 1;
  const startMs = startLocalDay * DAY_MS + tzOffset * 60000;
  const endMs = (endLocal + 1) * DAY_MS + tzOffset * 60000; // exclusive
  const dates = [];
  for (let d = startLocalDay; d <= endLocal; d++) {
    dates.push(new Date(d * DAY_MS).toISOString().slice(0, 10));
  }
  return { startMs, endMs, startIso: new Date(startMs).toISOString(), dates };
}

const readWindow = (req) => ({
  days: clamp(parseInt(req.query.days, 10) || 30, 1, 180),
  tzOffset: clamp(parseInt(req.query.tz_offset, 10) || 0, -840, 840),
  end: /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.end || "")) ? String(req.query.end) : null,
});

// 10-minute cache for the GHL scans (a busy window is minutes of paced API
// calls), plus in-flight dedupe so a double-mounted React effect doesn't scan
// twice. A scan that outlives SOFT_WAIT_MS keeps running in the background and
// the route answers { pending: true } — the client polls until the cache is
// warm. Without that, Render's edge kills the long-hanging response and the
// scan's work is thrown away. Failures are cached briefly so a broken
// location doesn't rescan on every poll.
const SCAN_TTL_MS = 10 * 60 * 1000;
const SCAN_ERR_TTL_MS = 60 * 1000;
const SOFT_WAIT_MS = 25 * 1000;
const PENDING = Symbol("pending");
const scanCache = new Map(); // key -> { at, payload?, error? }
const scanInflight = new Map(); // key -> Promise<payload>
async function cachedScan(key, run) {
  const hit = scanCache.get(key);
  if (hit && Date.now() - hit.at < (hit.error ? SCAN_ERR_TTL_MS : SCAN_TTL_MS)) {
    if (hit.error) throw hit.error;
    return hit.payload;
  }
  if (!scanInflight.has(key)) {
    const job = run()
      .then(
        (payload) => { scanCache.set(key, { at: Date.now(), payload }); return payload; },
        (error) => { scanCache.set(key, { at: Date.now(), error }); throw error; }
      )
      .finally(() => scanInflight.delete(key));
    job.catch(() => {}); // the route may have answered pending and moved on
    scanInflight.set(key, job);
  }
  return Promise.race([scanInflight.get(key), sleep(SOFT_WAIT_MS).then(() => PENDING)]);
}

// GHL rate limit is a per-location burst (100 req / 10s). Two guards: scans
// for the same location run one at a time (the dashboard fires the messages
// and contacts scans together on page load), and every page call retries
// 429s with exponential backoff.
const scanQueue = new Map(); // locationId -> promise tail
function serialized(locationId, run) {
  const tail = scanQueue.get(locationId) || Promise.resolve();
  const next = tail.catch(() => {}).then(run);
  scanQueue.set(locationId, next);
  return next;
}
async function ghlPage(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (err.status === 429 && attempt < 3) {
        await sleep(3000 * 2 ** attempt);
        continue;
      }
      // GHL throws the odd transient 401/403 during long scans; retrying
      // separates those from a genuinely missing scope (which fails every
      // time and would otherwise paint the whole scan as scope-missing).
      if ((err.status === 401 || err.status === 403) && attempt < 2) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}
const PACE_MS = 150; // ≈ 66 req / 10s, comfortably under the burst cap

export default function createDashboardRouter({ resolveLocation, conversationDepsFor = null, handTextDepsFor = null, operatorStatus = null, tierOneGhl = null }) {
  const router = express.Router();
  const fail = (res, err) => {
    const code = err.http || err.status || 500;
    if (code >= 500) console.error("dashboard error:", code, err.message, err.detail || "");
    res.status(code).json({ error: err.message, detail: err.detail });
  };
  const scopeMissing = (err) => err.status === 401 || err.status === 403;

  /* ---------- local metrics: offers, sends, outreach funnel ---------- */
  // The outcome report: what happened to the offers we sent, how far apart we
  // and the agents actually are, why buyers said no, and whether the nudges
  // worked.
  //
  // READ ONLY, on purpose. Nothing here writes, and nothing here feeds back
  // into the offer math or the follow-up ladder. It is the operator's evidence
  // for a decision, not an input to one the machine makes quietly.
  //
  // Local DB only — no GHL calls — so it stays in the fast tier beside
  // /summary and needs none of the caching the /ghl endpoints carry.
  router.get("/funnel", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const { days, tzOffset, end } = readWindow(req);
      const { startMs, endMs, startIso } = windowFor(days, tzOffset, end);
      // Same reasoning as /summary: a status lands on an offer created long
      // before the window, so the rows are fetched from well behind it.
      const horizonIso = new Date(startMs - 365 * DAY_MS).toISOString();
      // One row a house, the current one, as Offers and the rest of Results
      // count (2026-12-16: a house offered on twice was two offers sent here
      // and one everywhere else). The lean book decides, since a pin decides
      // too and the outcome rows don't carry it.
      const [outcomes, book] = await Promise.all([
        store.listOfferOutcomesSince(locationId, horizonIso),
        store.listOffers(locationId, { limit: 5000, lean: true }).catch(() => []),
      ]);
      const replaced = new Set(annotateCurrent(book || []).filter((o) => o.supersededBy).map((o) => o.id));
      const rows = outcomes.filter((o) => !replaced.has(o.id));

      // The event window IS the window — a nudge sent before it is not this
      // report's business. The nudges are the outbox rows that went, not the
      // sweep's follow_up_sent claim (written before a draft exists, so a held
      // or dropped nudge read as sent; 2026-11-09).
      const [read, outbox] = await Promise.all([
        allEventsSince(store, locationId, startIso, { types: ["text_summary", "call_summary", "unsubscribed"] }, { ceiling: 20000 })
          .catch(() => ({ events: [], truncated: false })),
        (typeof store.listReplyDraftLedger === "function"
          ? store.listReplyDraftLedger(locationId, { status: "sent", since: startIso, limit: 20000 })
          : store.listReplyDrafts(locationId, { status: "sent", since: startIso, limit: 20000 })).catch(() => []),
      ]);
      const nudges = followUpsFromOutbox(outbox);
      // Their texts and calls; a STOP is counted as stopped, not replied.
      const inbound = (read.events || [])
        .filter((e) => e.type !== "text_summary" || String(e.data?.inbound || "").trim())
        .map((e) => ({ contactId: e.contactId, at: e.at,
          stop: e.type === "unsubscribed" || e.data?.intent === "opt_out" || (e.type === "text_summary" && stopReply(e.data?.inbound)) }));

      // Rows with anything in the window; each stage then counts only on its own time.
      const inWindow = rows.filter((o) => msOf(o.createdAt) >= startMs || msOf(o.floatSentAt) >= startMs ||
        (o.statusHistory || []).some((h) => msOf(h.ts) >= startMs) || (o.sends || []).some((x) => msOf(x?.ts) >= startMs));

      res.json({
        ok: true,
        window: { days, startIso, end },
        // The counting rules changed on 2026-11-09 (shared/funnel.js): the page says so.
        countingChanged: COUNTING_CHANGED,
        eventsTruncated: Boolean(read.truncated),
        funnel: offerFunnel(inWindow, { since: startMs, until: endMs }),
        counters: counterSpread(inWindow),
        passReasons: {
          deal: passReasons(inWindow, { by: "deal" }),
          area: passReasons(inWindow, { by: "area" }),
          priceBand: passReasons(inWindow, { by: "priceBand" }),
          buyer: passReasons(inWindow, { by: "buyer" }),
        },
        followUps: followUpPerformance(nudges, inbound),
      });
    } catch (err) { fail(res, err); }
  });

  // What the deals that died have to teach the next offer, beside the deals
  // that sold. The scorecards are arithmetic on every deal; the post-mortems
  // (written per deal by POST /api/offers/:id/deal/postmortem) carry the
  // threads' reading. READ ONLY like /funnel: a recommendation here is a
  // settings delta the operator applies with a click, never one the machine
  // applies on its own.
  router.get("/lessons", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const settings = effectiveSettings((await store.getOfferSettings(locationId)) || {});
      const deals = await store.listDeals(locationId, { limit: 500 });
      const postMortems = []; const controls = []; const pending = [];
      for (const o of deals) {
        const deal = o.deal || {};
        if (deal.stage === "fell_through") {
          if (deal.postMortem) postMortems.push(deal.postMortem);
          else pending.push({ offerId: o.id, address: o.address, scorecard: dealScorecard({ offer: o, settings, feedback: deal.feedbackPackage || null }) });
        } else if (["closed", "assigned", "buyer_found"].includes(deal.stage)) {
          controls.push(dealScorecard({ offer: o, settings, feedback: deal.feedbackPackage || null }));
        }
      }
      // A fell-through deal with no post-mortem yet still counts by its numbers.
      const all = [...postMortems, ...pending.map((p) => ({ offerId: p.offerId, address: p.address, street: String(p.address || "").split(",")[0], scorecard: p.scorecard, negotiation: null }))];
      // With automatic pricing off there is no engine to speak of: the advice
      // is about the numbers a person prices with.
      const autoPricing = autoPricingOn(settings);
      const out = lessons({ postMortems: all, controls, settings: autoPricing ? settings : { ...settings, autoUnderwriteMode: "full" } });
      // The digest goes to the bot once it's saved, so its words don't follow this switch.
      if (!autoPricing) out.digest = lessons({ postMortems: all, controls, settings }).digest;
      // Matt's own revisions of the machine's numbers (shared/calibration.js):
      // two more settings recommendations, or a note that there's not enough yet.
      const book = await store.listOffers(locationId, { limit: 2000, lean: true }).catch(() => []);
      const calib = calibrationReport({ offers: book, settings });
      // The calibration moves the ARV and rehab before any pricing, the engine's included.
      out.recommendations = [...out.recommendations, ...calib.recommendations.map((r) => ({ affects: "all", affectsNote: "Every new offer: it moves the ARV and rehab before the engine or the calculator prices it.", ...r }))];
      out.current = { ...out.current, underwriteCalibration: settings.underwriteCalibration || null };
      // The engine's grade and walk-away on each house it priced (house_pricing), most in the shadow,
      // beside what the houses we lost went for (audit 2026-12-10, L4).
      // A year of records, not the whole table on every page view.
      const priced = (await store.listHousePricing?.(locationId, { since: new Date(Date.now() - 365 * 86400000).toISOString(), limit: 5000 }).catch(() => [])) || [];
      const engineByHouse = new Map(priced.filter((r) => r?.houseKey && Number(r.doc?.v2?.walkAway) > 0)
        .map((r) => [r.houseKey, { grade: r.doc.v2.grade || null, walkAway: Math.round(Number(r.doc.v2.walkAway)) }]));
      const secrets = ["aiApiKey", "compsApiKey", "apifyToken", "brickedApiKey", "captureToken", "rentcastApiKey", "googleApiKey", "zillowRapidApiKey", "githubToken", "slackBotToken"];
      res.json({ ok: true, ...out, autoPricing,
        // Why buyers passed in the last 30 days, every deal, by the reason
        // their own words name (shared/funnel.js passThemes).
        passThemes: passThemes(deals, { days: 30 }),
        // Houses we lost and what they went for (shared/lost-by.js): the sale
        // or their number against ours, off the same lean rows. A report only.
        lostBy: lostBy(book, { engineByHouse }),
        calibration: { note: calib.note, sample: calib.sample },
        deals: all.map((pm) => ({ offerId: pm.offerId, address: pm.address, street: pm.street, hasPostMortem: Boolean(pm.analysis) || postMortems.includes(pm), generatedAt: pm.generatedAt || null, scorecard: pm.scorecard })),
        controls: controls.map((sc) => ({ offerId: sc.offerId, address: sc.address, street: sc.street, outcome: sc.outcome, scorecard: sc })),
        digestSaved: settings.postMortem?.digest || "",
        digestSavedAt: settings.postMortem?.digestSavedAt || null,
        secretsPresent: Object.fromEntries(secrets.map((k) => [k, Boolean(settings[k])])),
      });
    } catch (err) { fail(res, err); }
  });

  // The board: one card per property and where it stands, plus the queue of
  // things the self-driving system stopped short of doing. All local reads —
  // the offer book (lean), the open drafts, ninety days of events, the
  // in-memory underwrite jobs — and one pure function over them. The console
  // polls this every fifteen seconds, so it has to stay cheap.
  // The graduation window's read: the newest this many drafts of it.
  const GRADUATION_READ_LIMIT = 1000;
  // The switchboard, the same way for every route that shows it.
  // `read`: the rows as the store returned them, when `recentDrafts` was
  // filtered after (Today drops your own contact's), so the cap still shows.
  function autopilotFor({ saved, config, recentDrafts = [], read = recentDrafts, now = Date.now(), trips = null }) {
    const autopilot = autopilotSummary({
      config, sendsEnabled: CARD_SENDS_ENABLED, underwriteLive: AUTO_UNDERWRITE_ENABLED,
      underwriteWired: Boolean(process.env.AUTO_UNDERWRITE_SECRET || process.env.GHL_LOCATION_KEYS),
      outreach: saved?.outreachAutopilot || null, importsEnabled: process.env.OUTREACH_IMPORTS_ENABLED === "true",
      dispo: saved?.dispoAutopilot || null, blastsEnabled: process.env.DISPO_BLASTS_ENABLED === "true",
      mirror: saved?.ghlMirror || null,
      autoPricing: autoPricingOn(saved),
      lotFinder: saved?.lotFinder || null, ownerSms: process.env.OWNER_SMS_ENABLED === "true", trips,
    });
    autopilot.readyToGraduate = graduationReport({ stats: draftStats(recentDrafts), config }).ready;
    autopilot.windowDays = GRADUATION.windowDays;
    // What those drafts really cover: a full read is its newest days only (2026-12-05).
    autopilot.graduationSpan = readSpan(read, { since: new Date(now - GRADUATION.windowDays * DAY_MS).toISOString(), limit: GRADUATION_READ_LIMIT, now });
    // The dial's position, so the card can show one word before forty rows.
    autopilot.mode = detectAutonomy(saved || {});
    autopilot.modeLabel = AUTONOMY_LABEL[autopilot.mode] || autopilot.mode;
    return autopilot;
  }

  // The river: how work moved stage to stage in the window, the machine's
  // share of each hop, the switchboard, the queue counts, and the feed.
  // Same uncached local tier as /funnel and /pipeline.
  const FLOW_EVENT_TYPES = [
    "import", "outreach_sent", "outreach_enrolled", "agent_pulse_texted", "text_summary", "call_summary", "offer_sent", "offer_revised", "offer_countered", "offer_passed", "offer_we_passed", "offer_unavailable",
    "offer_no_response", "realm_yes", "realm_no", "deal_promoted", "deal_stage", "blast_sent", "dataroom_sent", "dataroom_viewed",
    "investor_evaluating", "investor_committed", "investor_passed", "feedback", "follow_up_sent", "call_booked", "agent_estimate",
    // What makes a reply "useful" on the Replied tile (shared/flow.js).
    "house_mentioned", "referral_mentioned", "property_details",
    // Texts you typed yourself (counted as yours), and every inbound text as
    // it arrived once that is recorded (2026-11-09).
    "hand_reply", "inbound_received",
  ];
  // The line, measured (shared/line.js): each station against its target,
  // the waits between stations, what fell off with nothing scheduled, the
  // jobs and the errors, and what buyers paid all-in beside the offer
  // setting. Reads only. Kept a minute a location; two people opening it at
  // once share one compute, and ?fresh=1 joins one already running
  // (read-memo.js, 2026-11-09: the 11-09 crash came right after a /line).
  // A settings save starts a new one.
  const lineMemo = createMemo({ ttlMs: 60000, gate: heavyGate });
  router.get("/line", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      // The counting rules changed on 2026-11-09 (shared/funnel.js): the page says so.
      const body = await lineMemo.get(locationId, async () => ({ ok: true, ...(await lineFor({
        store, locationId, saved, client,
        flow: { eventTypes: FLOW_EVENT_TYPES, jobs: listUnderwriteJobs(locationId, { limit: 100 }).map(publicUnderwriteJob) },
        buyerBook: router.buyerBook || null,
      })), countingChanged: COUNTING_CHANGED }), { sig: settingsSig(saved), fresh: req.query?.fresh === "1" });
      res.json(body);
    } catch (err) { fail(res, err); }
  });

  // Reports → Follow-up (shared/follow-up-engine.js): every follow-up the
  // app sends, by the mechanism that sends it — what went in the period,
  // what's queued, and what each sweep's own planner says comes next. Reads
  // only. Kept a minute a location and period, one compute at a time like
  // /line, and its check-in plans are the ones Line shows (pulse-plans.js);
  // ?fresh=1 joins a compute already running. The rows behind a bar or a
  // mechanism are /followup/items, sliced from the same kept page.
  const followUpMemo = createMemo({ ttlMs: 60000, gate: heavyGate });
  const FOLLOW_UP_ITEMS_MAX = 300;
  async function followUpPage(req) {
    const { locationId, client } = resolveLocation(req);
    const period = String(req.query?.period || "week");
    const saved = (await store.getOfferSettings(locationId)) || {};
    return followUpMemo.get(`${locationId}|${period}`, () => followUpEngineFor({
      store, locationId, saved, period, client,
      deps: { buyerBook: router.buyerBook || null },
      env: { sends: CARD_SENDS_ENABLED, blasts: process.env.DISPO_BLASTS_ENABLED === "true", imports: process.env.OUTREACH_IMPORTS_ENABLED === "true" },
    }), { sig: settingsSig(saved), fresh: req.query?.fresh === "1" });
  }
  router.get("/followup", async (req, res) => {
    try {
      const { items, ...page } = await followUpPage(req);
      res.json({ ok: true, ...page, itemsTotal: items.length, countingChanged: COUNTING_CHANGED });
    } catch (err) { if (err.http === 400) return res.status(400).json({ error: err.message }); fail(res, err); }
  });
  // The text scoreboard (shared/outreach-scorecard.js): which first text,
  // follow-up and check-in gets answers, STOPs and houses. The nightly run's
  // card as it was kept; nothing is worked out on open.
  router.get("/outreach-scorecard", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, ...((await storedOutreachScorecard({ store, locationId })) || { card: null, at: null, status: null }) });
    } catch (err) { fail(res, err); }
  });
  router.get("/followup/items", async (req, res) => {
    try {
      const page = await followUpPage(req);
      const q = req.query || {};
      const rows = page.items.filter((x) => (!q.bucket || x.bucket === q.bucket) && (!q.group || x.group === q.group)
        && (!q.mechanism || x.mech === q.mechanism) && (!q.state || x.state === q.state));
      res.json({ ok: true, period: page.period, total: rows.length, items: rows.slice(0, FOLLOW_UP_ITEMS_MAX), truncated: rows.length > FOLLOW_UP_ITEMS_MAX });
    } catch (err) { if (err.http === 400) return res.status(400).json({ error: err.message }); fail(res, err); }
  });

  // Flow polls every thirty seconds, and Reports opens on it. Since
  // 2026-11-09 it is kept 25 seconds a location and window, one compute at a
  // time, reads its feed's few missing names by id instead of the whole
  // investor book (3.5MB), and counts the cold agents without building the
  // whole board. The board's action counts it used to carry (`queue`) went
  // with it: nothing on the page read them.
  const flowMemo = createMemo({ ttlMs: 25000, gate: heavyGate });
  router.get("/flow", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const { days, tzOffset, end } = readWindow(req);
      const saved = await store.getOfferSettings(locationId).catch(() => null);
      const body = await flowMemo.get(`${locationId}|${days}|${tzOffset}|${end || ""}`, async () => {
        const { startMs, endMs, startIso } = windowFor(days, tzOffset, end);
        const now = Date.now();
        const gradSince = new Date(now - GRADUATION.windowDays * DAY_MS).toISOString();
        const [offers, eventsRead, drafts, recentDrafts] = await Promise.all([
          store.listOffers(locationId, { limit: 2000, lean: true }),
          allEventsSince(store, locationId, startIso, { types: FLOW_EVENT_TYPES }).catch(() => ({ events: [], truncated: false })),
          store.listReplyDrafts(locationId, { since: startIso, limit: 1000 }).catch(() => []),
          store.listReplyDrafts(locationId, { since: gradSince, limit: GRADUATION_READ_LIMIT }).catch(() => []),
        ]);
        const events = eventsRead.events;
        const config = conversationConfig(saved || {});
        const jobs = listUnderwriteJobs(locationId, { limit: 100 }).map(publicUnderwriteJob);
        const flow = buildFlow({ offers, events, drafts, jobs, now, windowStartMs: startMs, windowEndMs: endMs });
        // Names the feed is missing (buyers, mostly): the investor book's,
        // then the contact record's, for just those ids.
        const missing = flow.feed.filter((f) => f?.contactId && !f.contactName).map((f) => f.contactId);
        const names = missing.length && typeof store.contactNamesByIds === "function"
          ? await store.contactNamesByIds(locationId, missing).catch(() => ({})) : {};
        for (const f of flow.feed) if (!f.contactName && names[f.contactId]) f.contactName = names[f.contactId];
        return {
          ok: true, now: new Date(now).toISOString(), window: { days, startIso, end },
          ...flow,
          // The window was bigger than the read's ceiling: the counts are low.
          eventsTruncated: Boolean(eventsRead.truncated),
          countingChanged: COUNTING_CHANGED,
          autopilot: autopilotFor({ saved, config, recentDrafts }),
          // Agents whose outreach ladder ran out with nothing back. A number for
          // Reports; there is nothing on Today for a person to do about them.
          coldNoReply: coldNoReplyCount({ offers, events: events.filter((e) => PIPELINE_EVENT_TYPES.includes(e.type)), config, now }),
          conversationEnabled: config.enabled,
        };
      }, { sig: settingsSig(saved) });
      res.json(body);
    } catch (err) { fail(res, err); }
  });

  // The switchboard alone (2026-11-09): the Automation tabs only ever read
  // the switch pills off GET /pipeline, which built the whole of Today for
  // them. Settings, one draft read, the broker's flags, and what the status
  // bar counts: texts on the clock, replies waiting for a person, the day's limit.
  router.get("/autopilot", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const gradSince = new Date(Date.now() - GRADUATION.windowDays * DAY_MS).toISOString();
      // Replies held for a person, counted where each kind is worked
      // (2026-12-16 review): an agent's on Offers (heldRepliesFor), a
      // buyer's on its deal (party investor, either lane), a lot owner's on
      // Luxury. A machine-started draft is no reply.
      const answers = { status: "draft", answersOnly: true };
      const count = (opts) => store.countReplyDrafts(locationId, { ...answers, ...opts }).catch(() => null);
      const [saved, recentDrafts, scheduled, replies, buyerReplies, ownerReplies] = await Promise.all([
        store.getOfferSettings(locationId).catch(() => null),
        store.listReplyDrafts(locationId, { since: gradSince, limit: GRADUATION_READ_LIMIT }).catch(() => []),
        store.countReplyDrafts(locationId, { status: "scheduled" }).catch(() => null),
        count({ messageLane: "agents", exceptParty: "investor" }),
        count({ party: "investor" }),
        count({ messageLane: "luxury", exceptParty: "investor" }),
      ]);
      const config = conversationConfig(saved || {});
      const trips = await laneHoldsFor({ store, locationId, saved: saved || {} });
      res.json({
        ok: true, autopilot: autopilotFor({ saved, config, recentDrafts, trips }), conversationEnabled: config.enabled,
        sendsEnabled: CARD_SENDS_ENABLED, scheduled, replies,
        repliesElsewhere: buyerReplies == null || ownerReplies == null ? null : { deals: buyerReplies, luxury: ownerReplies },
        dailyMax: config.autoSend?.machineDailyMax || 0,
      });
    } catch (err) { fail(res, err); }
  });

  // Automation → Background jobs: when each scheduled job last ran, which are
  // late or failed, and a week of errors. The same two lists /line and Slack
  // build, without the rest of /line.
  router.get("/jobs", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const now = Date.now();
      const [saved, cursors, errors] = await Promise.all([
        store.getOfferSettings(locationId),
        store.listJobCursors(locationId),
        store.listAppErrorsSince(locationId, new Date(now - 7 * DAY_MS).toISOString(), { limit: 500 }),
      ]);
      res.json({ ok: true, jobs: lineJobs(cursors || [], { now, switches: jobSwitches(saved || {}) }), errors: errorsByArea(errors || []) });
    } catch (err) { fail(res, err); }
  });

  // One stage, explained: the records behind a tile's number.
  //
  // A separate route rather than items on /flow, because /flow is polled every
  // thirty seconds — collecting all twelve stages' rows on every poll would
  // multiply the payload to say nothing new, since most of those rows are
  // already in the feed. This is one request per click, and it skips
  // buildPipeline (the expensive pass over the book) because a drill-down has
  // no use for queue counts.
  router.get("/flow/stage", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const key = String(req.query.stage || "");
      const stage = FLOW_STAGES.find((s) => s.key === key);
      if (!stage) return res.status(400).json({ error: `unknown stage "${key}"` });
      const { days, tzOffset, end } = readWindow(req);
      const { startMs, endMs, startIso } = windowFor(days, tzOffset, end);
      const now = Date.now();
      const limit = Math.min(500, parseInt(req.query.limit, 10) || 300);
      const [offers, eventsRead, drafts, investors] = await Promise.all([
        store.listOffers(locationId, { limit: 2000, lean: true }),
        allEventsSince(store, locationId, startIso, { types: FLOW_EVENT_TYPES }).catch(() => ({ events: [], truncated: false })),
        store.listReplyDrafts(locationId, { since: startIso, limit: 1000 }).catch(() => []),
        // Buyer names are only ever needed on the disposition row.
        stage.side === "dispo" ? store.listInvestors(locationId).catch(() => []) : Promise.resolve([]),
      ]);
      const events = eventsRead.events;
      const jobs = listUnderwriteJobs(locationId, { limit: 100 }).map(publicUnderwriteJob);
      const flow = buildFlow({
        offers, events, drafts, jobs, now, windowStartMs: startMs, windowEndMs: endMs,
        itemsFor: key, itemsLimit: limit,
      });
      const names = {};
      for (const i of investors) if (i?.contactId && i.name) names[i.contactId] = i.name;
      for (const it of flow.items) if (!it.contactName && names[it.contactId]) it.contactName = names[it.contactId];
      res.json({
        ok: true, now: new Date(now).toISOString(), window: { days, startIso, end },
        stage: { key: stage.key, label: stage.label, hint: stage.hint, side: stage.side },
        total: flow.itemsTotal, truncated: flow.itemsTruncated, items: flow.items,
      });
    } catch (err) { fail(res, err); }
  });

  // Rows that came back without a name (the audit's findings, a promise to an
  // agent with no offer or draft in reach): the investor book and the contact
  // record by id, then GHL — at most 25 lookups a load, three at a time,
  // cached for the process so a refresh doesn't ask again. GHL having no name
  // is kept a day too (2026-11-09): the tick's jobs read Today several times
  // an hour and asked GHL again about the same nameless contacts each time.
  const nameCache = new Map();   // "<loc>|<id>" -> name
  const nameMisses = new Map();  // "<loc>|<id>" -> when GHL had none
  const NAME_MISS_MS = DAY_MS;
  const contactName = (c) => String(c?.contactName || c?.name || [c?.firstName, c?.lastName].filter(Boolean).join(" ") || "").trim();
  async function namesFor({ store, client, locationId, rows, now = Date.now() }) {
    const missing = [...new Set((rows || []).filter((f) => f?.contactId && !f.contactName).map((f) => f.contactId))];
    const out = {};
    const need = [];
    for (const id of missing) {
      const hit = nameCache.get(`${locationId}|${id}`);
      if (hit) out[id] = hit; else need.push(id);
    }
    if (!need.length) return out;
    const known = typeof store.contactNamesByIds === "function" ? await store.contactNamesByIds(locationId, need).catch(() => ({})) : {};
    const ask = [];
    for (const id of need) {
      const k = `${locationId}|${id}`;
      if (known[id]) { out[id] = known[id]; nameCache.set(k, out[id]); }
      // GHL had no name for them in the last day: the record may have one
      // since (read above), but GHL isn't asked again yet.
      else if (now - (nameMisses.get(k) ?? -Infinity) >= NAME_MISS_MS) ask.push(id);
    }
    await mapPool(ask.slice(0, 25), 3, async (id) => {
      const k = `${locationId}|${id}`;
      let c = null;
      // A name is cosmetic: one try and ten seconds, never the client's
      // retries, so a GHL outage can't hold the tick's Today read for minutes.
      try { c = await getContact(client, id, { retry: false, timeoutMs: 10000 }); }
      catch (e) {
        // GHL's "no such contact" is an answer: no name, for a day. Anything
        // else (a timeout, a 5xx) is asked again next time.
        if ([400, 404, 422].includes(Number(e?.status))) nameMisses.set(k, now);
        return;
      }
      const name = contactName(c) || "";
      if (name) { out[id] = name; nameCache.set(k, name); nameMisses.delete(k); }
      else nameMisses.set(k, now);
    });
    if (nameMisses.size > 20000) nameMisses.delete(nameMisses.keys().next().value);
    return out;
  }

  // When each contact last spoke to us, and when anyone last touched the
  // thread either way — for the call list (who's engaged, which partner has
  // gone quiet). Two reads of the whole timeline, so a minute's cache: the
  // Desk polls every fifteen seconds.
  const touchCache = new Map();
  async function lastTouches(locationId) {
    const hit = touchCache.get(locationId);
    if (hit && Date.now() - hit.at < 60000) return hit.v;
    const [ins, any] = await Promise.all([
      store.lastContactActivity ? store.lastContactActivity(locationId, { types: LAST_IN_TYPES, inboundOnly: true }).catch(() => []) : [],
      store.lastContactActivity ? store.lastContactActivity(locationId, { types: LAST_ACTIVITY_TYPES }).catch(() => []) : [],
    ]);
    const v = { lastIn: new Map(ins.map((r) => [r.contactId, r.at])), lastAny: new Map(any.map((r) => [r.contactId, r.at])) };
    touchCache.set(locationId, { at: Date.now(), v });
    return v;
  }

  // { contactId: name } for these ids: the book's, then the record's
  // (store.contactNamesByIds, at most 5,000 ids a read). A failed read names
  // nobody, as the whole-book read it replaced did.
  async function namesByIds(locationId, ids) {
    if (typeof store.contactNamesByIds !== "function") return {};
    const want = [...new Set(ids.filter(Boolean).map(String))];
    const out = {};
    for (let i = 0; i < want.length; i += 5000) {
      Object.assign(out, await store.contactNamesByIds(locationId, want.slice(i, i + 5000)).catch(() => ({})));
    }
    return out;
  }

  // Today, read: the board, the call list and the Desk, exactly as GET
  // /pipeline sends them. A function so the GHL calls runner (ghl-calls.js)
  // works from the same rows Today shows; the route only answers with `body`.
  async function pipelineFor({ locationId, client, now = Date.now() }) {
    const since = new Date(now - PIPELINE_EVENT_DAYS * DAY_MS).toISOString();
    const gradSince = new Date(now - GRADUATION.windowDays * DAY_MS).toISOString();
    const [allOffers, heldDrafts, scheduledDrafts, windowed, saved, allRecentDrafts, feedbackEvents, botEvents] = await Promise.all([
      store.listOffers(locationId, { limit: 2000, lean: true }),
      store.listReplyDrafts(locationId, { status: "draft", limit: HELD_DRAFTS_CAP }),
      store.listReplyDrafts(locationId, { status: "scheduled", limit: SCHEDULED_DRAFTS_CAP }),
      store.listContactEventsSince(locationId, since, { types: PIPELINE_EVENT_TYPES, limit: PIPELINE_EVENT_LIMIT }).catch(() => []),
      store.getOfferSettings(locationId).catch(() => null),
      // The graduation window, for the "N intents are ready" line on the
      // autopilot card. One indexed read; the verdicts themselves live on
      // the Conversation AI tab.
      store.listReplyDrafts(locationId, { since: gradSince, limit: GRADUATION_READ_LIMIT }).catch(() => []),
      // What you said each row's bot should have done, so the row reads "noted".
      store.listContactEventsSince(locationId, new Date(now - ROW_FEEDBACK_DAYS * DAY_MS).toISOString(), { types: [ROW_FEEDBACK_EVENT], limit: 2000 }).catch(() => []),
      // Stops, pauses and unsubscribes with no time window — one query
      // (this route polls every 15s): a stop pressed in June still holds.
      store.listContactEventsSince(locationId, "1970-01-01T00:00:00.000Z", { types: BOT_EVENT_TYPES, limit: 20000 }).catch(() => []),
    ]);
    // Newest first, as the one read was.
    const allDrafts = [...heldDrafts, ...scheduledDrafts].sort((a, b) => String(b?.createdAt || "").localeCompare(String(a?.createdAt || "")));
    const capped = { held: heldDrafts.length >= HELD_DRAFTS_CAP, scheduled: scheduledDrafts.length >= SCHEDULED_DRAFTS_CAP };
    const config = conversationConfig(saved || {});
    const jobs = listUnderwriteJobs(locationId, { limit: 100 }).map(publicUnderwriteJob);
    // Last night's audit: the rows that are Matt's join the queue under
    // "From last night"; the rest of the result rides along for the card.
    const auditCursor = await store.getJobCursor?.(locationId, AUDIT_CURSOR).catch(() => null);
    // Names by id (2026-12-05), for every contact a row here can name, and
    // to find your own contact below: the buyer book's, then the contact
    // record's. This read the whole book (about 4MB of docs) on every tick.
    const contactNames = await namesByIds(locationId, [
      ...allOffers.flatMap((o) => [o?.contactId, ...(o?.deal?.investors || []).map((i) => i?.contactId)]),
      ...[...allDrafts, ...allRecentDrafts, ...windowed, ...botEvents, ...jobs, ...(auditCursor?.doc?.last?.findings || [])].map((r) => r?.contactId),
    ]);
    // Your own contact (a test text to the line) is not work
    // (shared/self-contact.js): its offers and drafts never reach the board.
    const mine = selfNames({ company: saved?.company, persona: config.persona });
    const selfIds = selfContactIds([...allOffers, ...allDrafts, ...allRecentDrafts, ...Object.entries(contactNames).map(([contactId, contactName]) => ({ contactId, contactName }))], mine);
    const [offers, drafts, recentDrafts] = [allOffers, allDrafts, allRecentDrafts].map((rows) => withoutSelf(rows, selfIds));
    // eventsLimit below is built from this same array, so "the read filled
    // up" still means the windowed read hit its limit.
    const events = withoutSelf(mergeEvents(windowed, botEvents), selfIds);
    const autopilot = autopilotFor({ saved, config, recentDrafts, read: allRecentDrafts, now });
    // What the machine would do about each owed promise: the answers we
    // have since given, and the triage of any held underwrite in the way.
    const recentSent = recentDrafts.filter((d) => d?.status === "sent");
    // A number we still owe (shared/promise-owed.js) reaches back further
    // than these two weeks of sends: each person it would name has their
    // own sent texts read, so a number that went out three weeks ago is
    // never read as owed. A handful of people, one small read each.
    const owedIds = owedPromises({ events, sentDrafts: recentSent, offers, now }).map((p) => p.contactId).slice(0, 40);
    const olderSent = (await Promise.all(owedIds.map((c) => store.listReplyDrafts(locationId, { contactId: c, status: "sent", limit: 40 }).catch(() => [])))).flat();
    const seenSent = new Set(recentSent.map((d) => d.id));
    const sentDrafts = [...recentSent, ...olderSent.filter((d) => d?.id && !seenSent.has(d.id) && seenSent.add(d.id))];
    const heldTriageByOffer = await heldTriageForPromises({ store, locationId, offers, events, config, now }).catch(() => ({}));
    // Which live deals have a buyer package, for the "no buyer package" row.
    const dealRooms = await dealRoomIds({ store, locationId, offers });
    // The limit is the windowed read's: the stop events merged in on top
    // must not read as "the read filled up".
    const out = buildPipeline({ offers, drafts, events, jobs, config, contactNames, sentDrafts, heldTriageByOffer, now, eventsLimit: PIPELINE_EVENT_LIMIT + (events.length - windowed.length), dealRooms, recentDrafts });
    // The daytime pass's last run, for the line above the machine's group.
    const dayCursor = config.driver?.daytime?.enabled ? await store.getJobCursor?.(locationId, DAY_CURSOR_NAME).catch(() => null) : null;
    const dayLast = dayCursor?.doc?.last || null;
    const audit = auditCursor?.doc?.last || null;
    // Names the sweep and the pipeline didn't have, off the contact record,
    // then GHL for the few still missing (bounded; a failure just leaves
    // "An agent").
    const names = await namesFor({ store, client, locationId, rows: [...(audit?.findings || []), ...out.actions] }).catch(() => ({}));
    out.actions = nameRows(out.actions, names);
    // The call list (shared/call-list.js): who to call today and why. Its
    // rows are the Desk's alone — the board and an older console read
    // `actions` and never see them.
    const deskSettings = normalizeDesk(saved?.desk);
    const touches = await lastTouches(locationId).catch(() => ({ lastIn: new Map(), lastAny: new Map() }));
    const unsubscribedIds = new Set(botEvents.filter((e) => e?.type === "unsubscribed").map((e) => e.contactId).filter(Boolean));
    // What sellers told us they need (property_details sellerAsk), for the
    // "their number is close to ours" call.
    const asks = await store.listContactEventsSince(locationId, new Date(now - 120 * DAY_MS).toISOString(), { types: ["property_details"], limit: 5000 })
      .then((rows) => rows.filter((e) => Number(e?.data?.sellerAsk) > 0)).catch(() => []);
    const callRows = nameRows(callList({ offers, cards: out.cards, actions: out.actions, drafts: [...drafts, ...recentDrafts], events,
      lastIn: touches.lastIn, lastAny: touches.lastAny, unsubscribed: unsubscribedIds, settings: deskSettings, now, machine: machineDrives(config), asks,
      gatekeepers: saved?.outreachAutopilot?.gatekeepers }), names);
    // A hot offer the machine keeps nudging says when, or that it has
    // stood down (2026-10-05: 12502 SE 73rd Pl read "the next nudge on the
    // offer" while Matt had the thread). The Offers column's own rule, one
    // person at a time; there are only a few of these.
    for (const r of callRows) {
      if (r.kind !== "hot_machine" || !r.offerId || !r.contactId || r.next?.at) continue;
      const theirs = offers.filter((o) => o?.contactId === r.contactId).map((o) => ({ ...o }));
      await attachNextFollowUpsFor({ store, locationId, saved, contactId: r.contactId, offers: theirs, now }).catch(() => null);
      const nf = theirs.find((o) => o.id === r.offerId)?.nextFollowUp;
      if (nf?.at && nf.who === "machine") r.next = { what: String(nf.label || r.next?.what || "").toLowerCase(), at: nf.at };
      else if (nf && !nf.at && nf.reason) r.next = { what: nf.reason, at: null };
    }
    // A held reply the 7pm check will send as it stands (releasableHeld,
    // the audit's own rule) is the machine's, not a decision: it shows
    // with the time it goes. You can still open it and send it sooner.
    const audit7 = config.nightlyAudit?.enabled !== false ? (() => {
      const hour = Number(config.nightlyAudit?.hour ?? 19);
      let at = pacificStart(now) + hour * 3600000;
      if (at <= now) at += DAY_MS;
      return at;
    })() : null;
    // A held underwrite whose verdict is plain from the row — nothing to
    // place, outside our area, not our kind of house, an address to
    // confirm — is the machine's tonight (shared/held-underwrites.js).
    const knownCities = knownCitiesFrom(offers);
    const offerById = new Map(offers.map((o) => [o.id, o]));
    for (const a of out.actions) {
      if (a.kind !== "underwrite_held" || a.group === "machine") continue;
      const v = heldOnTheMachine(offerById.get(a.offerId), { knownCities, now });
      if (!v) continue;
      if (out.counts.actions.byGroup[a.group] > 0) out.counts.actions.byGroup[a.group]--;
      out.counts.actions.byGroup.machine = (out.counts.actions.byGroup.machine || 0) + 1;
      a.group = "machine";
      a.next = { what: v.what, at: v.at || (audit7 ? new Date(audit7).toISOString() : null) };
    }
    // Last night's verdict after an ask, which the row alone can't show:
    // a week's wait says when it passes; an answer without a number is
    // a call (shared/desk.js sectionFor) and says why.
    const afterAsk = new Map((audit?.findings || [])
      .filter((f) => f?.offerId && (f.kind === "held_waiting" || f.kind === "held_call")).map((f) => [f.offerId, f]));
    for (const a of out.actions) {
      const f = a.kind === "underwrite_held" ? afterAsk.get(a.offerId) : null;
      if (!f) continue;
      if (f.kind === "held_call") { a.detail = f.why; continue; }
      if (a.group !== "machine") {
        if (out.counts.actions.byGroup[a.group] > 0) out.counts.actions.byGroup[a.group]--;
        out.counts.actions.byGroup.machine = (out.counts.actions.byGroup.machine || 0) + 1;
        a.group = "machine";
      }
      a.next = { what: "passes unless they send a number — and tells them", at: f.passAt || null };
    }
    if (audit7) {
      const byId = new Map(drafts.map((d) => [d.id, d]));
      for (const a of out.actions) {
        if (a.kind !== "draft_waiting" || a.group === "machine") continue;
        const d = byId.get(a.draftId);
        // As the audit sees it: never a text after a call (our own call is
        // the thread's last word, so it reads as yours) and never someone
        // we can't place.
        if (!d || d.inboundKind === "call" || !["agent", "investor"].includes(d.party)) continue;
        // And only a reply to something they said: the check releases a
        // holding answer to their text, never a text the machine started.
        // Fourteen 9311 12th Pl SE emails (2026-10-05) read "goes out at
        // the 7pm check" while Settings held every one for a person.
        if (!String(d.inbound || "").trim()) continue;
        if (!releasableHeld(d, { loose: config.nightlyAudit?.loose !== false, mode: "night", now: audit7 })) continue;
        if (botHold({ events: botEvents.filter((e) => e.contactId === d.contactId), now }).held) continue;
        if (out.counts.actions.byGroup[a.group] > 0) out.counts.actions.byGroup[a.group]--;
        out.counts.actions.byGroup.machine = (out.counts.actions.byGroup.machine || 0) + 1;
        a.group = "machine";
        a.next = { what: "goes out at the 7pm check", at: new Date(audit7).toISOString() };
      }
    }
    // Those names can show you as well (a test text with no offer or draft).
    const auditRows = auditActions(audit, { now, names });
    const auditSelfIds = new Set([...selfIds, ...selfContactIds(auditRows, mine)]);
    // The offer is looked up after the de-dupe, so a row about an
    // unanswered text isn't hidden behind a pipeline row on the same offer.
    const lastNight = withCurrentOffers(withoutSelf(auditRows, auditSelfIds).filter((a) =>
      !out.actions.some((p) => (a.draftId && p.draftId === a.draftId) || (a.offerId && p.offerId === a.offerId && p.kind !== "draft_scheduled"))), offers)
      .map((a) => ({ ...a, group: "yours" }));
    // Last night is over by morning (shared/conversation-audit.js stillOwed):
    // a text answered or queued since isn't owed, and nothing that would
    // text someone who unsubscribed is a call to make.
    const unsubscribed = new Set(botEvents.filter((e) => e?.type === "unsubscribed").map((e) => e.contactId).filter(Boolean));
    const fromLastNight = stillOwed(lastNight, { drafts: [...drafts, ...recentDrafts], unsubscribed, events, now });
    out.counts.actions.byGroup.yours += fromLastNight.length;
    const reachable = stillOwed(out.actions, { unsubscribed });
    for (const a of out.actions) {
      if (reachable.includes(a)) continue;
      if (out.counts.actions.byGroup[a.group] > 0) out.counts.actions.byGroup[a.group]--;
      if (out.counts.actions[a.severity] > 0) out.counts.actions[a.severity]--;
    }
    out.actions = reachable;
    // Feedback by row id, newest per row. Draft rows are keyed
    // `draft:<draftId>` (the console renders them from `drafts`, and two
    // drafts on one offer share the pipeline's own id).
    const rowFeedback = {};
    for (const [rowId, e] of latestRowFeedback(feedbackEvents, { now })) rowFeedback[rowId] = publicRowFeedback(e);
    const withFeedback = (a) => (rowFeedback[a.id] ? { ...a, feedback: rowFeedback[a.id] } : a);
    // Rows you dismissed stay off until they say something new
    // (shared/today-dismiss.js); the counts drop with them.
    const dismissedDoc = (await store.getJobCursor?.(locationId, TODAY_DISMISS_CURSOR).catch(() => null))?.doc || null;
    const { actions: shownActions, hidden: dismissedRows } = applyDismissals([...out.actions, ...fromLastNight], dismissedDoc, now);
    for (const a of dismissedRows) {
      if (out.counts.actions.byGroup[a.group] > 0) out.counts.actions.byGroup[a.group]--;
      if (out.actions.includes(a) && out.counts.actions[a.severity] > 0) out.counts.actions[a.severity]--;
    }
    // The Desk (shared/desk.js): the same rows, one per person, in Call ·
    // Decide · Machine, and today against the line's targets. `actions`
    // stays as it was for the board and for a console that predates it.
    const { actions: shownCalls } = applyDismissals(callRows, dismissedDoc, now);
    // Today is only what needs Matt (2026-10-13): no Machine section; a
    // counter above our number stays, as a decision. Since 2026-10-15 the
    // call list's best `desk.dailyCalls` are back, as "Today's calls".
    const heldByOffer = heldVerdicts(audit);
    const reasons = urgentReasons([...shownActions, ...shownCalls].map(withFeedback), { drafts, heldByOffer, dailyCalls: deskSettings.dailyCalls });
    // With calls going to GHL's Manual Actions (desk.ghlCalls, 2026-10-15), a
    // call that's in GHL leaves Today (shared/desk.js withoutQueuedCalls);
    // `deskAll` is Today before that, what the GHL calls runner picks from.
    // The ledger is its own small read, only while it's on.
    const ghlOn = ghlCallsOn(deskSettings.ghlCalls);
    const ghlQueued = ghlOn ? liveGhlQueues(await store.listContactEventsSince(locationId, new Date(now - 7 * DAY_MS).toISOString(), { types: GHL_CALL_EVENT_TYPES, limit: 2000 }).catch(() => [])) : new Map();
    const deskAll = foldDesk(reasons, { drafts, heldByOffer, callCap: deskSettings.callCap });
    const desk = ghlOn ? foldDesk(withoutQueuedCalls(reasons, { queued: ghlQueued, enabled: true, drafts, now }), { drafts, heldByOffer, callCap: deskSettings.callCap }) : deskAll;
    for (const r of new Set([...desk.rows, ...deskAll.rows])) if (r.kind === "call_counter" && !r.call) r.call = briefFor(r, { cards: out.cards, offers });
    const dayStart = pacificStart(now);
    const sections = ghlOn ? TODAY_SECTIONS.map((sec) => (sec.key === "call" ? { ...sec, empty: GHL_CALLS_EMPTY } : sec)) : TODAY_SECTIONS;
    const kpis = deskKpis({ offers, cards: out.cards, events, targets: normalizeLineTargets(saved?.lineTargets), now });
    const body = {
      dismissedCount: dismissedRows.length,
      rowFeedback,
      audit: audit ? { lastRunAt: auditCursor.at, run: auditCursor.doc?.run || null, counts: audit.counts, summary: summarizeAudit(audit), finishedAt: audit.finishedAt, trigger: audit.trigger, dryRun: audit.dryRun, error: audit.error, ghlRead: audit.ghlRead, leaks: audit.leaks || null } : null,
      daytime: dayLast ? { finishedAt: dayLast.finishedAt, started: (dayLast.acted || []).filter((a) => ["started", "queued", "clocked"].includes(a.status)).length,
        stopped: (dayLast.acted || []).filter((a) => a.status === "stopped").length, error: dayLast.error || null } : null,
      ok: true,
      now: new Date(now).toISOString(),
      sendsEnabled: CARD_SENDS_ENABLED,
      conversationEnabled: config.enabled,
      ladders: { agent: config.parties.agent.followUp, investor: config.parties.investor.followUp },
      autopilot,
      // The open drafts verbatim — the console renders them with the same
      // row the outbox uses, so send/edit/dismiss/apply come for free.
      drafts,
      ...out,
      actions: shownActions.map(withFeedback),
      // Who has what used to wait on Today (shared/hand-off.js, 2026-10-20).
      handOffs: handOffs(reasons, { drafts, offers }),
      desk: { sections, rows: desk.rows, counts: desk.counts, kpis,
        ...(ghlOn ? { ghlCalls: { on: true, inGhlToday: [...ghlQueued.values()].filter((q) => Date.parse(q.at) >= dayStart).length } } : {}) },
    };
    // `recentDrafts`: the Needs Matt runner reads a reply that sent flagged
    // for a person off them (conversationAi.heldToNeedsMatt, 2026-12-10).
    return { body, desk, deskAll, callRows, shownCalls, shownActions, drafts, recentDrafts, offers, cards: out.cards, events, saved, deskSettings, capped };
  }
  router.pipelineFor = pipelineFor;
  // The tick's jobs (ghl-calls, ghl-pings, needs-matt, slack) each read Today
  // through this one (broker.js): the first read of a tick is shared by the
  // rest for 75 seconds, one compute at a time, so a tick is one Today read
  // instead of three or four. GET /pipeline stays fresh on every poll.
  const tickPipeline = createMemo({ ttlMs: 75000 });
  router.pipelineForTick = ({ locationId, client, now = Date.now() }) =>
    tickPipeline.get(locationId, () => pipelineFor({ locationId, client, now }), { now });

  router.get("/pipeline", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const { body } = await pipelineFor({ locationId, client });
      res.json(body);
    } catch (err) { fail(res, err); }
  });

  // Today's calls in GHL's Manual Actions (ghl-calls.js), read-only: the
  // setting, who went in today, who came back out or failed, and the job's
  // last runs. Ids, kinds and the words that went in the two fields.
  router.get("/ghl-calls", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const now = Date.now();
      const saved = (await store.getOfferSettings(locationId)) || {};
      const settings = normalizeDesk(saved.desk).ghlCalls;
      const day = pacificDay(now);
      const dayStart = pacificStart(now);
      const ledger = await store.listContactEventsSince(locationId, new Date(now - 7 * DAY_MS).toISOString(), { types: GHL_CALL_EVENT_TYPES, limit: 2000 }).catch(() => []);
      const live = liveGhlQueues(ledger);
      const todays = ledger.filter((e) => Date.parse(e.at) >= dayStart).sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const ended = new Map(todays.filter((e) => e.type !== "ghl_call_queued").map((e) => [e.data?.claimKey, e]));
      const row = (e) => ({ contactId: e.contactId, kind: e.data?.kind || "", at: e.at, address: e.address || e.data?.address || "" });
      const cursor = await store.getJobCursor?.(locationId, GHL_CALLS_CURSOR).catch(() => null);
      const { fields, ...doc } = cursor?.doc || {};
      const job = getGhlCallsJob(locationId);
      res.json({
        ok: true, now: new Date(now).toISOString(), day,
        settings, on: ghlCallsOn(settings), window: ghlCallWindow(settings),
        today: {
          queued: todays.filter((e) => e.type === "ghl_call_queued").map((e) => ({ ...row(e), mode: e.data?.mode || "", trigger: e.data?.trigger || "",
            why: e.data?.why || "", say: e.data?.opener || "", inGhl: live.get(e.contactId)?.claimKey === e.dedupeKey, ended: ended.get(e.dedupeKey)?.type || null })),
          withdrawn: todays.filter((e) => e.type === "ghl_call_withdrawn").map((e) => ({ ...row(e), why: e.data?.why || "" })),
          failed: todays.filter((e) => e.type === "ghl_call_failed").map((e) => ({ ...row(e), error: e.data?.error || "" })),
        },
        inGhl: live.size,
        cursor: cursor ? { at: cursor.at, ...doc, fieldsSet: Boolean(fields?.why && fields?.say) } : null,
        running: job?.status === "running" ? summarizeRun(job) : null,
      });
    } catch (err) { fail(res, err); }
  });

  // Run it by hand: { mode: "morning" | "urgent", dryRun }. A dry run (the
  // default) reads Today and GHL's contacts and lists who would go in and who
  // would be taken back; it writes nothing. A real run needs the switch on
  // and a workflow, goes in the background, and GET /ghl-calls shows it.
  router.post("/ghl-calls/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const mode = req.body?.mode === "urgent" ? "urgent" : "morning";
      const dryRun = req.body?.dryRun !== false;
      const saved = (await store.getOfferSettings(locationId)) || {};
      if (dryRun) {
        const r = await runGhlCalls({ store, locationId, client, saved, deps: { pipelineFor }, mode, dryRun: true, trigger: "manual" });
        return res.json({ ok: true, ...r });
      }
      if (!ghlCallsOn(normalizeDesk(saved.desk).ghlCalls)) {
        return res.status(400).json({ error: "Calls to GHL are off: switch on \"Calls go to GHL Manual Actions\" and paste the workflow link in Settings first." });
      }
      const job = startGhlCalls({ store, locationId, client, saved, deps: { pipelineFor }, mode, trigger: "manual",
        onDone: (j) => patchGhlCallsCursor(store, locationId, { hand: { at: j.finishedAt, last: summarizeRun(j) } }) });
      res.status(202).json({ ok: true, started: true, job: summarizeRun(job) });
    } catch (err) { fail(res, err); }
  });

  // The pings (ghl-pings.js, 2026-10-20), by hand: { dryRun } (the default)
  // lists who would be pinged and why and writes nothing. GET shows the
  // setting and the last runs.
  router.get("/ghl-pings", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const settings = normalizeDesk(saved.desk).ghlPings;
      const cursor = await store.getJobCursor?.(locationId, GHL_PINGS_CURSOR).catch(() => null);
      const { fieldId, ...doc } = cursor?.doc || {};
      res.json({ ok: true, settings, on: ghlPingsOn(settings), cursor: cursor ? { at: cursor.at, ...doc, fieldSet: Boolean(fieldId) } : null });
    } catch (err) { fail(res, err); }
  });
  router.post("/ghl-pings/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const dryRun = req.body?.dryRun !== false;
      const saved = (await store.getOfferSettings(locationId)) || {};
      if (!dryRun && !ghlPingsOn(normalizeDesk(saved.desk).ghlPings)) {
        return res.status(400).json({ error: "Pings are off: switch on \"Ping me in GHL\" and paste the workflow link in Settings first." });
      }
      res.json({ ok: true, ...(await runGhlPings({ store, locationId, client, saved, deps: { pipelineFor }, dryRun, trigger: "manual" })) });
    } catch (err) { fail(res, err); }
  });

  // Slack (slack-notify.js, 2026-10-24). GET: the setting, whether the token
  // is set, and what the last runs did (kinds and counts, no words). POST
  // /slack/test says hello in every channel that's set, on or off. POST
  // /slack/run { what }: "events" or "pings" ({ dryRun } by default, which
  // lists and posts nothing), or "morning" / "evening", which post now.
  // `since` (ISO, at most 48 hours back) backfills events from then: up to
  // 40 posts a call, paced for Slack's rate limit; `more` says call again.
  // `refresh: true` also re-renders the Tier 1 posts already there, in place.
  router.get("/slack", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const settings = normalizeSlack(saved.slack);
      const tokenSet = Boolean(String(saved.slackBotToken || "").trim());
      const last = {};
      for (const [k, name] of [["events", SLACK_CURSOR], ["pings", SLACK_PINGS_CURSOR], ["morning", SLACK_MORNING_CURSOR], ["evening", SLACK_EVENING_CURSOR]]) {
        const c = await store.getJobCursor?.(locationId, name).catch(() => null);
        last[k] = c ? { at: c.at, since: c.doc?.since || null, last: c.doc?.last || null, threads: c.doc?.threads ? Object.keys(c.doc.threads).length : undefined, reconcile: c.doc?.reconcile || undefined } : null;
      }
      res.json({ ok: true, settings, tokenSet, on: slackOn(settings, saved.slackBotToken),
        streams: SLACK_STREAMS.map((s) => ({ stream: s, on: settings.streams[s], channelSet: Boolean(settings.channels[s]) })), last });
    } catch (err) { fail(res, err); }
  });
  router.post("/slack/test", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const r = await testSlack({ saved });
      if (r.error) return res.status(400).json({ error: r.error });
      res.json({ ok: true, ...r });
    } catch (err) { fail(res, err); }
  });
  router.post("/slack/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const what = String(req.body?.what || "events");
      const dryRun = req.body?.dryRun !== false;
      const settings = normalizeSlack(saved.slack);
      if (!slackOn(settings, saved.slackBotToken)) return res.status(400).json({ error: "Slack is off: paste the bot token and switch it on in Settings first." });
      if (what === "events") {
        const since = req.body?.since ? String(req.body.since) : null;
        if (since && !Number.isFinite(Date.parse(since))) return res.status(400).json({ error: "since: an ISO time" });
        const backfill = since ? { since, max: dryRun ? 500 : 40, paceMs: 1100, refresh: req.body?.refresh === true } : {};
        return res.json({ ok: true, ...(await runSlackEventsNow({ store, locationId, client, saved, dryRun, ...backfill })) });
      }
      if (what === "pings") return res.json({ ok: true, ...(await runSlackPings({ store, locationId, saved, deps: { pipelineFor, client }, dryRun })) });
      // Every house and deal post against the app: a dry run lists what Slack
      // shows beside what the app says; dryRun:false fixes what differs, and
      // force:true puts every reaction and Status line back.
      if (what === "reconcile") return res.json({ ok: true, ...(await reconcileSlackNow({ store, locationId, saved, dryRun, force: req.body?.force === true, paceMs: dryRun ? 0 : 1100 })) });
      if (what === "morning" || what === "evening") {
        if (!settings.channels.daily) return res.status(400).json({ error: "set the #daily channel first" });
        return res.json({ ok: true, ...(await (what === "morning" ? postMorning : postEvening)({ store, locationId, saved, client, deps: { pipelineFor } })) });
      }
      res.status(400).json({ error: "what: events, reconcile, pings, morning or evening" });
    } catch (err) { fail(res, err); }
  });

  // Machine trouble (2026-11-23 audit, AH-1 and AH-6): the one red line on
  // Offers and Deals. A paid key its provider rejects, Apify's month near
  // its limit, and the business-stopping failures #machine last told Matt.
  // Two small cursors and the settings row, so it stays light (the 11-09 crash
  // came from heavy reads): words and counts, never a contact.
  //
  // Then what's degraded but not stopped (2026-12-10 audit R3): a paid
  // provider refusing underwrites, stopped-early underwrites no retry is
  // coming for, a pulse that started many and drafted none. Three bounded
  // reads (a day of app errors and pulse events, the newest offers, lean),
  // kept five minutes per location so the pages' ten-minute polls don't
  // repeat them; ?fresh=1 reads again. Amber, after the red lines.
  const WARN_KEEP_MS = 5 * 60000;
  const warnMemo = new Map();
  async function machineWarnings({ locationId, saved, keyHealth, fresh = false, now = Date.now() }) {
    const kept = warnMemo.get(locationId);
    if (!fresh && kept && kept.bricked === saved?.brickedOnDrafts && now - kept.at < WARN_KEEP_MS) return kept.warnings;
    const since = new Date(now - 26 * 3600000).toISOString();
    const [errors, events, offers] = await Promise.all([
      Promise.resolve(store.listAppErrorsSince?.(locationId, since, { limit: 100 })).catch(() => []),
      Promise.resolve(store.listContactEventsSince?.(locationId, since, { types: PULSE_EVENT_TYPES, limit: 2000 })).catch(() => []),
      // Stopped-early drafts retry for 21 days (underwrite-retry.js); the newest 400 rows cover that and more.
      Promise.resolve(store.listOffers(locationId, { limit: 400, lean: true })).catch(() => []),
    ]);
    const hold = retryHoldFrom(saved || {});
    const warnings = [
      ...providerTroubles((errors || []).filter(e =>
        saved?.brickedOnDrafts !== false || !String(e?.message || "").startsWith("Bricked ")
      ), { now }),
      stoppedEarlyTrouble(offers || [], { keyHealth: keyHealth?.doc || {}, ...hold, now }),
      ...emptyRunTroubles(events || [], { now }),
    ].filter(Boolean);
    warnMemo.set(locationId, { at: now, warnings, bricked: saved?.brickedOnDrafts });
    return warnings;
  }
  router.get("/machine", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const [keyHealth, stoppers, saved] = await Promise.all([
        store.getJobCursor?.(locationId, KEY_HEALTH_CURSOR).catch(() => null),
        store.getJobCursor?.(locationId, MACHINE_TROUBLE_CURSOR).catch(() => null),
        store.getOfferSettings(locationId).catch(() => null),
      ]);
      // The key lines only while the check is on: switched off, what it last read is no longer known.
      const keyCheckOn = normalizeKeyHealth(saved?.keyHealth).enabled;
      const now = Date.now();
      const warnings = await machineWarnings({ locationId, saved, keyHealth, fresh: req.query.fresh === "1", now }).catch(() => []);
      const operations = await readOperations(store, locationId, now).catch(() => null);
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, operations, trouble: machineTrouble({ keyHealth, stoppers, keyCheckOn, warnings, now }) });
    } catch (err) { fail(res, err); }
  });

  // Where each Needs Matt item lands, for the header's chips (UX10-F1). At
  // most NEEDS_WHERE_MAX agents are read; past that an item has no `where`
  // and the shell keeps the counts the pages reported. contactId → { where,
  // dealIds, name }.
  const NEEDS_WHERE_MAX = 100;
  async function needsWhereFor(locationId, needs) {
    const out = {};
    const nameless = [];
    for (const n of needs.slice(0, NEEDS_WHERE_MAX)) {
      const rows = await store.listOffers(locationId, { contactId: n.contactId, limit: 200, lean: true }).catch(() => null);
      if (!rows) continue;
      const name = rows.find((o) => o?.contactName)?.contactName || "";
      if (!name) nameless.push(n.contactId);
      out[n.contactId] = { where: needWhere(n, rows), dealIds: needDealIds(n, rows), name };
    }
    const names = nameless.length && typeof store.contactNamesByIds === "function"
      ? await store.contactNamesByIds(locationId, nameless).catch(() => ({})) : {};
    for (const id of nameless) out[id].name = names[id] || "";
    return out;
  }
  // The live deals that wait on a person, by the Deals page's own rule
  // (shared/needs-where.js dealsWaiting), and the buyers' replies held on
  // them. One read of the deals, never the offer book.
  async function dealsWaitingFor(locationId, needs, places) {
    const [held, deals] = await Promise.all([
      store.listReplyDrafts(locationId, { status: "draft", party: "investor", answersOnly: true, limit: 200 }).catch(() => []),
      store.listDeals(locationId, { limit: 200 }).catch(() => []),
    ]);
    const placed = needs.map((n) => ({ ...n, ...places[n.contactId] }));
    return { buyers: heldBuyerCount(deals, held), dealIds: [...heldBuyerDrafts(deals, held).keys()], waiting: dealsWaiting(deals, { needs: placed, drafts: held }) };
  }
  // Replies to agents that wait for a person, newest first: what they texted
  // and why ours didn't go by itself. The drafts only, never the offer book.
  // Agents only: a buyer's is on its deal (dealsWaitingFor) and in the buyer
  // book, a lot owner's is Luxury's.
  const HELD_REPLIES_MAX = 200;
  async function heldRepliesFor(locationId) {
    const rows = await store.listReplyDrafts(locationId, { status: "draft", messageLane: "agents", answersOnly: true, limit: HELD_REPLIES_MAX }).catch(() => []);
    return rows.filter((d) => d.party !== "investor").map((d) => ({ draftId: d.id, contactId: d.contactId || null, party: d.party || "agent", name: d.contactName || "", address: d.propertyAddress || "", at: d.createdAt || null,
      text: String(d.inbound || "").replace(/\s+/g, " ").trim().slice(0, 200), reason: String(d.humanReason || d.autoSend?.reason || "").slice(0, 180) }));
  }
  // GET /needs-matt is the shell's light poll (every three minutes a tab),
  // and a buyer's reply can be held for days: without this every poll read
  // the deal book and each listed agent's rows (2026-12-10 review). Kept a
  // minute a location; a changed list starts over, and ?fresh=1 skips it.
  const needsPlaceMemo = createMemo({ ttlMs: 60000 });

  // The "Needs Matt" stage (needs-matt.js, 2026-10-22). GET: who's on the
  // list and the last runs (ids and kinds). POST /run { dryRun } (the
  // default): reads the list and says who would go in or come out, moving
  // nothing; dryRun:false runs it now.
  router.get("/needs-matt", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const cursor = await store.getJobCursor?.(locationId, NEEDS_MATT_CURSOR).catch(() => null);
      const entries = Object.entries(cursor?.doc?.needs || {});
      // The Offers and Deals pages read this once on load (2026-11-23): the
      // why line and the pass time ride along, as /ghl/card gives them for one
      // agent. The settings read only when a price card needs his days off.
      const offDays = entries.some(([, v]) => v?.kind === "price")
        ? normalizeConversationAi((await store.getOfferSettings(locationId).catch(() => null))?.conversationAi).autoSend?.offDays || []
        : [];
      const needs = entries.map(([contactId, v]) => ({ contactId, kind: v.kind, rowKind: v.rowKind, offerId: v.offerId || null, why: v.why || "", at: v.at,
        landedAt: v.landedAt || null, passAt: Number.isFinite(Date.parse(v.landedAt || "")) ? needsMattPassAt(v, { offDays }) : null, placed: v.placed,
        // The house their text is about, and why it needs a person.
        address: v.address || null, reason: v.reason || null,
        // When this list was read: what you did after that isn't in it yet
        // (messaging-app offer-place.js doneSince).
        readAt: cursor?.doc?.readAt || null }));
      // Where each one lands (2026-12-10 audit, UX10-F1), so the header counts
      // them whichever page is open: `where` { offers, deals } by the pages'
      // own rules (shared/needs-where.js), and a `name` for the drawer link.
      // Each agent's own rows, one indexed read apiece; never the whole book.
      // `dealIds` are the live deals an item marks and `heldBuyerDeals` the
      // deals a buyer's reply is held on, so the Deals chip counts deals as
      // its filter does; `heldBuyers` counts the buyers. `dealsWaiting` is the
      // deals whose next step is a person's, those two and a date that came or
      // went (2026-12-16). Kept a minute.
      const sig = settingsSig(needs.map((n) => [n.contactId, n.kind, n.offerId]));
      const { places, held, replies } = await needsPlaceMemo.get(locationId, async () => {
        const [p, r] = await Promise.all([needsWhereFor(locationId, needs), heldRepliesFor(locationId)]);
        return { places: p, held: await dealsWaitingFor(locationId, needs, p), replies: r };
      }, { sig, fresh: req.query?.fresh === "1" });
      const placed = needs.map((n) => (places[n.contactId] ? { ...n, ...places[n.contactId] } : n));
      res.json({ ok: true, at: cursor?.at || null, readAt: cursor?.doc?.readAt || null, last: cursor?.doc?.last || null, needs: placed,
        heldBuyers: held.buyers, heldBuyerDeals: held.dealIds, dealsWaiting: held.waiting, heldReplies: replies });
    } catch (err) { fail(res, err); }
  });
  router.post("/needs-matt/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const dryRun = req.body?.dryRun !== false;
      const saved = (await store.getOfferSettings(locationId)) || {};
      res.json({ ok: true, ...(await runNeedsMatt({ store, locationId, client, saved, deps: { pipelineFor }, dryRun })) });
    } catch (err) { fail(res, err); }
  });

  // Every agent's tier from the app's own record (shared/tiers.js): Tier 1 —
  // a property in hand; Tier 2 — written back, nothing in hand, and what keeps
  // them warm. Today → In play reads it. A heavy read (the agent check-in's
  // own load), so five minutes' cache; ?fresh=1 skips it.
  const tierCache = new Map();
  async function rosterFor(locationId, { fresh = false, saved = null } = {}) {
    const hit = tierCache.get(locationId);
    if (hit && Date.now() - hit.at < 5 * 60000 && !fresh) return hit.body;
    const s = saved || (await store.getOfferSettings(locationId)) || {};
    const roster = await agentRoster({ locationId, saved: s, store });
    const body = { ok: true, generatedAt: new Date().toISOString(), ...roster };
    tierCache.set(locationId, { at: Date.now(), body });
    return body;
  }
  router.get("/agents/tiers", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json(await rosterFor(locationId, { fresh: req.query?.fresh === "1" }));
    } catch (err) { fail(res, err); }
  });

  // The Tier 1 list (ghl-broker/tier-one.js): GHL's Tier 1 stage, each card
  // with its house, our numbers and the machine's flags, plus agents the app
  // reads as Tier 1 that GHL doesn't have there. Reads GHL's whole
  // Acquisitions board, so five minutes' cache; ?fresh=1 skips it.
  const tierOneCache = new Map();
  const tierOneDeps = () => ({ operatorStatus, ...(tierOneGhl ? { ghl: tierOneGhl } : {}) });
  const bustTierCaches = (locationId) => { tierOneCache.delete(locationId); tierCache.delete(locationId); };
  router.get("/tier1", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const fresh = req.query?.fresh === "1";
      const hit = tierOneCache.get(locationId);
      if (hit && Date.now() - hit.at < 5 * 60000 && !fresh) return res.json(hit.body);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const roster = await rosterFor(locationId, { fresh, saved }).catch(() => null);
      const out = await loadTierOne({ client, locationId, saved, store, roster, deps: tierOneDeps() });
      const body = { generatedAt: new Date().toISOString(), ...out, tier2: roster ? { rows: (roster.rows || []).filter((r) => r.tier === "t2"), pulseOn: roster.pulseOn } : null };
      if (out.ok) tierOneCache.set(locationId, { at: Date.now(), body });
      res.json(body);
    } catch (err) { fail(res, err); }
  });
  const tierOneAction = (run) => async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = String(req.params.contactId || "").trim();
      if (!contactId) return res.status(400).json({ error: "contactId required" });
      const saved = (await store.getOfferSettings(locationId)) || {};
      const b = req.body || {};
      const r = await run({ client, locationId, saved, store, contactId, deps: tierOneDeps(),
        offerId: b.offerId ? String(b.offerId) : null, address: String(b.address || "").slice(0, 200),
        reason: String(b.reason || "").slice(0, 40), name: String(b.name || "").slice(0, 120),
        flags: Array.isArray(b.flags) ? b.flags.slice(0, 10).map(String) : [] });
      bustTierCaches(locationId);
      res.json(r);
    } catch (err) {
      if (err?.http) return res.status(err.http).json({ error: err.message });
      fail(res, err);
    }
  };
  router.post("/tier1/:contactId/pass", tierOneAction(passTierOne));
  router.post("/tier1/:contactId/kick", tierOneAction(kickTierOne));
  router.post("/tier1/:contactId/add", tierOneAction(addTierOne));

  // Where GHL's Acquisitions cards would move if they followed the app
  // (shared/ghl-stages.js) — last morning's plan off the tier check's
  // cursor. Optional: the app's own tiers (Today → In play) are the record,
  // and ghlStages.mode stays "off" unless someone wants GHL's board to match.
  // The pipeline at a glance (Matt's diagram, 2026-10-13): GHL's four stages
  // over the offers' three, and what would move if GHL followed the offers —
  // planned moves, cards to make, cards a person moved since, old-stage cards
  // left for the migration. Read-only; five minutes cached, ?fresh=1 skips it.
  // Ids and stage names only.
  const pipelineCache = new Map();
  // One agent's Acquisitions card, for the name line in Today's pane and the
  // Offers split (Matt, 2026-10-13: "have the opportunity stage that the
  // agent is in"). One GHL read; the pipelines are cached an hour. No card →
  // stage null. Ids and stage names only.
  router.get("/ghl/card", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = String(req.query.contact_id || "").trim().slice(0, 64);
      if (!contactId) return res.status(400).json({ error: "contact_id required" });
      const acq = acquisitionsPipeline(await pipelinesFor(client, locationId));
      if (!acq) return res.json({ ok: true, stage: null });
      const cards = await searchOpportunities(client, locationId, { contactId, pipelineId: acq.id });
      const card = cards.find((c) => c.status === "open") || cards[0] || null;
      if (!card) return res.json({ ok: true, stage: null });
      const key = stageKeyOf(stageKeys(acq), card.stageId);
      const name = (acq.stages || []).find((x) => x.id === card.stageId)?.name || "";
      // What needs him on them, from the Needs Matt runner's last read
      // (Matt, 2026-10-29: "I don't really have context as to why that was
      // flagged"): the one line it writes on the card, when it landed, and
      // for an unpriced house when the runner passes it (needsMattPassDue).
      const need = (await store.getJobCursor?.(locationId, NEEDS_MATT_CURSOR).catch(() => null))?.doc?.needs?.[contactId] || null;
      const landed = Date.parse(need?.landedAt || "");
      // Three working days after it landed, not his days off; never for a house the engine priced (2026-11-10).
      const offDays = need?.kind === "price" ? normalizeConversationAi((await store.getOfferSettings(locationId).catch(() => null))?.conversationAi).autoSend?.offDays || [] : [];
      const passAt = Number.isFinite(landed) ? needsMattPassAt(need, { offDays }) : null;
      const needsMatt = need?.kind ? { kind: need.kind, why: need.why || "", at: need.at || null, landedAt: need.landedAt || null, passAt } : null;
      res.json({ ok: true, stage: CARD_STAGE_LABEL[key] || name || null, key: key || null, name, status: card.status || "open", opportunityId: card.id, cards: cards.length, open: cards.filter((c) => (c.status || "open") === "open").length, needsMatt });
    } catch (err) { fail(res, err); }
  });

  // Matt sets the agent's Acquisitions stage from the companion window
  // (2026-10-17). { contact_id, to: "tier2"|"tier1"|"offerOut"|"contract" }.
  // A person's move: tier-check.js setCardStage records it as his, so the
  // offers don't move the card back. 409 with the reason when it can't move.
  router.post("/ghl/card", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = String(req.body?.contact_id || "").trim().slice(0, 64);
      const to = String(req.body?.to || "").trim();
      if (!contactId) return res.status(400).json({ error: "contact_id required" });
      if (!CARD_STAGES.includes(to)) return res.status(400).json({ error: `to must be one of ${CARD_STAGES.join(", ")}` });
      const r = await setCardStage({ client, locationId, contactId, to, store });
      if (r.refused) return res.status(409).json({ error: r.refused });
      pipelineCache.delete(locationId);
      res.json({ ok: true, ...r });
    } catch (err) { fail(res, err); }
  });

  router.get("/ghl/pipeline", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const fresh = req.query.fresh === "1";
      // ?repliers=1: the same dry run with ghlStages.tier2Repliers on — what
      // switching it on would make before anyone does. Never cached.
      const preview = req.query.repliers === "1";
      const hit = pipelineCache.get(locationId);
      if (!fresh && !preview && hit && Date.now() - hit.at < 5 * 60 * 1000) return res.json(hit.body);
      const stored = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      const saved = preview ? { ...stored, ghlStages: { ...(stored.ghlStages || {}), tier2Repliers: true } } : stored;
      const pipelines = await listPipelines(client, locationId);
      const acq = acquisitionsPipeline(pipelines);
      if (!acq) return res.json({ ok: false, error: "no Acquisitions pipeline with Tier 1 and Tier 2 stages in GHL" });
      const opportunities = await listAcquisitionOpportunities(client, locationId, acq.id);
      const [plan, offers] = await Promise.all([
        runStagePlan({ client, locationId, store, saved, read: { pipelines, opportunities }, dryRun: true }),
        store.listOffers(locationId, { limit: 2000, lean: true }).catch(() => []),
      ]);
      const current = annotateCurrent(offers || []).filter((o) => !o.supersededBy);
      const body = { ok: true, at: new Date().toISOString(), mode: plan.mode,
        ghl: boardCounts({ acq, opportunities }), offers: stageCounts(current),
        plan: { counts: plan.counts || {}, moves: plan.moves || [], creates: plan.creates || [], youMoved: plan.youMoved || [], errors: plan.errors || [] },
        ...(preview ? { preview: "tier2Repliers" } : {}) };
      if (!preview) pipelineCache.set(locationId, { at: Date.now(), body });
      res.json(body);
    } catch (err) { fail(res, err); }
  });

  // The 7am stage plan, now (2026-10-22: a rule change moves cards only at
  // the next 7am sweep, and the 15-minute sync only reads agents with news).
  // A dry run unless the body says { apply: true }; maxMovesPerRun applies.
  router.post("/ghl/pipeline/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      if (normalizeGhlStages(saved.ghlStages).mode !== "on") return res.status(409).json({ error: "ghlStages is off" });
      const plan = await runStagePlan({ client, locationId, store, saved, dryRun: req.body?.apply !== true });
      pipelineCache.delete(locationId);
      res.json({ ok: true, dryRun: req.body?.apply !== true, counts: plan.counts || {}, applied: plan.applied || 0, created: plan.created || 0,
        moves: (plan.moves || []).map((m) => ({ contactId: m.contactId, from: m.from, to: m.to, why: m.why, applied: m.applied })),
        creates: (plan.creates || []).map((c) => ({ contactId: c.contactId, to: c.to, why: c.why, applied: c.applied })), errors: plan.errors || [] });
    } catch (err) { fail(res, err); }
  });

  // The one-time move off the old stages (acq-migrate.js). A report unless
  // the body says { apply: true }; then at most 300 cards a press.
  router.post("/ghl/pipeline/migrate", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const r = await runMigration({ client, locationId, store, apply: req.body?.apply === true });
      pipelineCache.delete(locationId);
      res.json({ ok: !r.errors.length || r.applied > 0, ...r });
    } catch (err) { fail(res, err); }
  });

  router.get("/ghl/stage-report", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const [cursor, saved] = await Promise.all([
        store.getJobCursor?.(locationId, "tierCheck").catch(() => null),
        store.getOfferSettings(locationId).catch(() => null),
      ]);
      res.json({ ok: true, settings: normalizeGhlStages(saved?.ghlStages), lastRunAt: cursor?.at || null, report: cursor?.doc?.last?.stageMoves || null });
    } catch (err) { fail(res, err); }
  });

  // The nightly audit's durable result, and the button that runs it by hand.
  router.get("/audit", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const cursor = await store.getJobCursor?.(locationId, AUDIT_CURSOR).catch(() => null);
      const saved = await store.getOfferSettings(locationId).catch(() => null);
      const cfg = conversationConfig(saved || {});
      res.json({ ok: true, enabled: cfg.nightlyAudit?.enabled !== false, hour: cfg.nightlyAudit?.hour ?? 19, tz: "America/Los_Angeles",
        lastRunAt: cursor?.at || null, run: cursor?.doc?.run || null, last: cursor?.doc?.last || null,
        tries: Number(cursor?.doc?.tries) || 0, failed: Boolean(cursor?.doc?.failed), error: cursor?.doc?.error || null,
        job: publicAuditJob(getAuditJob(locationId)) });
    } catch (err) { fail(res, err); }
  });
  // "Owed a number" rows you've dealt with some other way (a call, a no
  // that never reached the offer): close the promise so the row leaves Today
  // and the promise sweep stops counting it. Body: { contactId, address?,
  // reason?: { code, note } } — the reason is what the nightly coach reads.
  // "What should the bot have done?" on any row of Today (shared/row-feedback.js).
  // Body: { rowId, rowKind, category, note?, contactId?, draftId?, offerId?,
  // jobId?, auditKind?, address?, title?, detail? }. Writes one contact
  // event; the nightly coach reads it. It never changes the row.
  router.post("/feedback", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json(await recordRowFeedback({ store, locationId, body: req.body || {} }));
    } catch (err) { fail(res, err); }
  });

  // Dismiss on any Today row: off the queue until it says something new.
  // Body: { rowId, kind, severity, title, detail } — what the row read when
  // you dismissed it, so a change brings it back. POST /rows/restore { rowId }
  // is the Undo. Nothing about the row is changed, sent or logged.
  router.post("/rows/dismiss", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const b = req.body || {};
      const rowId = String(b.rowId || "").slice(0, 200);
      if (!rowId) return res.status(400).json({ error: "rowId is required" });
      const cur = await store.getJobCursor(locationId, TODAY_DISMISS_CURSOR).catch(() => null);
      const doc = addDismissal(cur?.doc, { id: rowId, kind: b.kind, severity: b.severity, title: b.title, detail: b.detail });
      await store.setJobCursor(locationId, TODAY_DISMISS_CURSOR, { doc });
      res.json({ ok: true, rowId });
    } catch (err) { fail(res, err); }
  });
  router.post("/rows/restore", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const rowId = String(req.body?.rowId || "").slice(0, 200);
      if (!rowId) return res.status(400).json({ error: "rowId is required" });
      const cur = await store.getJobCursor(locationId, TODAY_DISMISS_CURSOR).catch(() => null);
      await store.setJobCursor(locationId, TODAY_DISMISS_CURSOR, { doc: removeDismissal(cur?.doc, rowId) });
      res.json({ ok: true, rowId });
    } catch (err) { fail(res, err); }
  });

  router.post("/promises/dismiss", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const contactId = String(req.body?.contactId || "").slice(0, 64);
      if (!contactId) return res.status(400).json({ error: "contactId is required" });
      const r = await settlePromise({ store, locationId, contactId, address: String(req.body?.address || "").slice(0, 200), by: "dismissed", reason: req.body?.reason || null });
      res.json({ ok: true, ...r });
    } catch (err) { fail(res, err); }
  });
  // Stop / Pause / Resume on a person (shared/bot-hold.js; every sender
  // reads it). Body: { contactId, party?, offerId?, address?, reason?,
  // preset?: "1w" | "2w" | "1m", until? }. A stop with no offerId is the
  // whole person: what was waiting to go to them stops now
  // (standDownForHold), and nothing goes by itself until Resume or the
  // pause's date. Their texts still get drafts, which wait for you.
  // party is written only when given, so a stop on a buyer leaves a buyer.
  const PARTIES = new Set(["agent", "investor"]);
  const publicHold = (h) => ({ held: Boolean(h?.held), kind: h?.kind || null, since: h?.since || null, until: h?.until || null, reason: h?.reason || "" });
  for (const [path, type] of [["/drive/stop", "drive_stopped"], ["/drive/resume", "drive_resumed"]]) {
    router.post(path, async (req, res) => {
      try {
        const { locationId, client } = resolveLocation(req);
        const b = req.body || {};
        const contactId = String(b.contactId || "").slice(0, 64);
        if (!contactId) return res.status(400).json({ error: "contactId is required" });
        const now = Date.now();
        const at = new Date(now).toISOString();
        const offerId = b.offerId ? String(b.offerId).slice(0, 64) : null;
        let until = null;
        if (type === "drive_stopped") {
          const p = pauseUntil({ preset: b.preset || null, until: b.until || null, now });
          if (p.error) return res.status(400).json({ error: p.error });
          until = p.until;
        }
        const r = await recordEvent({
          store, locationId, contactId, party: PARTIES.has(b.party) ? b.party : null, type, at, address: String(b.address || "").slice(0, 200),
          offerId, source: "operator", dedupeKey: `${type}:${contactId}:${at}`,
          data: { reason: String(b.reason || "").slice(0, 200), ...(until ? { until, ...(b.preset ? { preset: String(b.preset).slice(0, 8) } : {}) } : {}) },
        });
        const hold = await holdFor({ store, locationId, contactId, offerId, now });
        let stood = { pulled: [], held: [] };
        if (type === "drive_stopped" && !offerId) {
          stood = await standDownForHold({ client, store, locationId, contactId, why: holdLine(hold) || "you stopped the bot on them", now });
        }
        res.json({ ok: true, recorded: Boolean(r?.inserted), hold: publicHold(hold), pulled: stood.pulled, held: stood.held });
      } catch (err) { fail(res, err); }
    });
  }
  // Check in less / normal / more with a person (shared/bot-hold.js): how
  // far apart our own unprompted texts to them are. Body: { contactId,
  // pace: "less" | "normal" | "more", party? }. "normal" resets it.
  router.post("/drive/pace", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const b = req.body || {};
      const contactId = String(b.contactId || "").slice(0, 64);
      if (!contactId) return res.status(400).json({ error: "contactId is required" });
      if (!PACES.includes(b.pace)) return res.status(400).json({ error: "pace is less, normal or more" });
      const at = new Date().toISOString();
      await recordEvent({
        store, locationId, contactId, party: PARTIES.has(b.party) ? b.party : null, type: "cadence_set", at,
        source: "operator", dedupeKey: `cadence_set:${contactId}:${at}`, data: { pace: b.pace },
      });
      res.json({ ok: true, pace: paceOf({ events: await botEventsFor({ store, locationId, contactId }) }) });
    } catch (err) { fail(res, err); }
  });

  // A question the bot couldn't answer, answered from Today's answer box:
  // drafted to them in our voice (it waits in the outbox for Send), kept as a
  // standing answer unless told not to, and the owed-an-answer row clears.
  // Body: { contactId, draftId?, address?, question, answer, saveAsFact? }.
  router.post("/answers", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const b = req.body || {};
      const saved = await store.getOfferSettings(locationId).catch(() => null);
      const deps = typeof conversationDepsFor === "function" ? conversationDepsFor({ locationId, client, saved: saved || {} }) : {};
      const r = await answerPartnerQuestion({
        client, locationId, store, contactId: b.contactId, draftId: b.draftId, address: b.address,
        question: b.question, answer: b.answer, saveAsFact: b.saveAsFact !== false, sendsEnabled: CARD_SENDS_ENABLED, deps,
      });
      res.status(r.started ? 202 : 200).json({ ok: true, ...r });
    } catch (err) { fail(res, err); }
  });
  // Undo on the answer box: forget that one standing answer.
  router.delete("/answers/:id", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, ...(await forgetAnswer({ store, locationId, id: String(req.params.id || "").slice(0, 40) })) });
    } catch (err) { fail(res, err); }
  });
  router.post("/audit/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = await store.getOfferSettings(locationId).catch(() => null);
      const dryRun = req.body?.dryRun !== false;
      const deps = typeof conversationDepsFor === "function" ? conversationDepsFor({ locationId, client, saved: saved || {} }) : {};
      const job = startConversationAudit({ client, locationId, saved: saved || {}, store, sendsEnabled: CARD_SENDS_ENABLED, deps, trigger: "manual", dryRun });
      res.status(202).json({ ok: true, job: publicAuditJob(job) });
    } catch (err) { fail(res, err); }
  });

  // Texts you typed in GHL, looked back over by hand (the one-time cleanup).
  // Body: { days = 14, dryRun = true }. A dry run lists, per contact, the
  // drafts it would set aside; a live run writes the hand_reply events and
  // sets them aside. The cursor the tick uses is left where it was.
  router.post("/hand-replies/sweep", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      const days = clamp(Number(req.body?.days) || 14, 1, 30);
      const dryRun = req.body?.dryRun !== false;
      const deps = !dryRun && typeof handTextDepsFor === "function" ? handTextDepsFor({ locationId, client, saved }) : {};
      const r = await maybeSweepHandReplies({ client, locationId, saved, store, deps, dryRun, sinceMs: Date.now() - days * DAY_MS, maxPages: 40 });
      res.json({ ok: true, days, ...(r || { skipped: "a sweep is already running" }) });
    } catch (err) { fail(res, err); }
  });

  // The nightly coach: what it proposed, what was applied (scored), and the
  // four things a person can do with a proposal. Nothing here acts without a press.
  router.get("/coach", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      res.json({ ok: true, tz: "America/Los_Angeles", ...(await coachReport({ store, locationId, saved })) });
    } catch (err) { fail(res, err); }
  });
  // One person's lessons, for Today's work pane (reads only).
  router.get("/coach/contact/:contactId", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      const canFile = Boolean(String(saved.githubRepo || "").trim() && String(saved.githubToken || "").trim());
      res.json({ ok: true, canFile, ...(await coachForContact({ store, locationId, contactId: String(req.params.contactId) })) });
    } catch (err) { fail(res, err); }
  });
  router.post("/coach/run", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      if (!String(saved.aiApiKey || "").trim()) return res.status(400).json({ error: "add an AI key in settings first" });
      const job = startCoach({ locationId, saved, store, trigger: "manual", dryRun: req.body?.dryRun !== false });
      res.status(202).json({ ok: true, job: { id: job.id, status: job.status, dryRun: job.dryRun, startedAt: job.startedAt } });
    } catch (err) { fail(res, err); }
  });
  router.post("/coach/:id/preview", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      res.json({ ok: true, ...(await previewCoachProposal({ client, store, locationId, id: String(req.params.id) })) });
    } catch (err) { fail(res, err); }
  });
  for (const [verb, fn] of [["apply", applyCoachProposal], ["reject", rejectCoachProposal], ["revert", revertCoachProposal], ["file", fileCoachProposal]]) {
    router.post(`/coach/:id/${verb}`, async (req, res) => {
      try {
        const { locationId } = resolveLocation(req);
        res.json({ ok: true, proposal: await fn({ store, locationId, id: String(req.params.id) }) });
      } catch (err) { fail(res, err); }
    });
  }

  // Tonight's digest: the day's loose ends in one read — a seller who said
  // yes, counters close to our number, promises still owed, texts nobody
  // answered, holds, floats. Local reads only; the console polls it slowly.
  router.get("/digest", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const now = Date.now();
      const hours = Math.min(72, Math.max(6, Number(req.query.hours) || 24));
      const since = new Date(now - hours * 3600000).toISOString();
      const [drafts, events, offers] = await Promise.all([
        store.listReplyDrafts(locationId, { since, limit: 1000 }).catch(() => []),
        store.listContactEventsSince(locationId, since, { types: ["promise_owed", "promise_kept"], limit: 2000 }).catch(() => []),
        store.listOffers(locationId, { limit: 1000, lean: true }).catch(() => []),
      ]);
      res.json({ ok: true, ...buildDigest({ drafts, events, offers, now, hours }) });
    } catch (err) { fail(res, err); }
  });

  router.get("/summary", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const { days, tzOffset, end } = readWindow(req);
      const { startMs, startIso, dates } = windowFor(days, tzOffset, end);
      const skeleton = (fields) =>
        new Map(dates.map((date) => [date, { date, ...fields }]));

      // Offers are fetched from well before the window: a send can land on an
      // offer created months earlier, and sends are stored on the offer row.
      const horizonIso = new Date(startMs - 365 * DAY_MS).toISOString();
      const offerRows = await store.listOffersSince(locationId, horizonIso);

      const offersDaily = skeleton({ count: 0, cash: 0 });
      let offersTotal = 0, cashTotal = 0;
      const sendsDaily = skeleton({ sms: 0, email: 0 });
      let totalSms = 0, totalEmail = 0;
      for (const row of offerRows) {
        const createdMs = msOf(row.createdAt);
        if (row.status !== "draft" && createdMs >= startMs) {
          const b = offersDaily.get(dayKey(createdMs, tzOffset));
          if (b) {
            b.count += 1;
            b.cash += Number(row.cashAmount) || 0;
            offersTotal += 1;
            cashTotal += Number(row.cashAmount) || 0;
          }
        }
        for (const send of row.sends || []) {
          const ts = msOf(send.ts);
          if (!(ts >= startMs)) continue;
          const b = sendsDaily.get(dayKey(ts, tzOffset));
          if (!b) continue;
          // Only successful channel sends count as "sent" (failures stay in
          // the offer's send history but not in the chart).
          if (send.results?.sms?.ok) { b.sms += 1; totalSms += 1; }
          if (send.results?.email?.ok) { b.email += 1; totalEmail += 1; }
        }
      }

      // Outreach funnel: pulls + request usage per day, new agents per
      // first_seen day, imports per imported_at day.
      const outreachDaily = skeleton({ pulls: 0, requestsUsed: 0, newAgents: 0, imported: 0 });
      const pulls = await store.listOutreachPulls(locationId, { limit: 200 });
      for (const p of pulls) {
        const ts = msOf(p.createdAt);
        if (!(ts >= startMs)) continue;
        const b = outreachDaily.get(dayKey(ts, tzOffset));
        if (!b) continue;
        b.pulls += 1;
        b.requestsUsed += Number(p.doc?.requestsUsed) || 0;
      }
      const activity = await store.listOutreachActivity(locationId, startIso);
      for (const a of activity) {
        const seen = msOf(a.firstSeen);
        if (seen >= startMs) {
          const b = outreachDaily.get(dayKey(seen, tzOffset));
          if (b) b.newAgents += 1;
        }
        const imported = msOf(a.importedAt);
        if (imported >= startMs) {
          const b = outreachDaily.get(dayKey(imported, tzOffset));
          if (b) b.imported += 1;
        }
      }

      // RentCast requests this billing month: the sweep's own meter
      // (outreach-sweep.js rentcastBudget), from the billing day in Settings
      // against the plan in Settings. It used to count from the 1st against
      // a hard-coded 50 (2026-11-09 audit).
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      const budget = await rentcastBudget({ store, locationId, saved }).catch(() => null);

      res.json({
        ok: true,
        days,
        offers: { total: offersTotal, cashTotal, daily: [...offersDaily.values()] },
        sends: { totalSms, totalEmail, daily: [...sendsDaily.values()] },
        outreach: {
          daily: [...outreachDaily.values()],
          usage: { requestsThisMonth: budget?.used ?? null, limit: budget?.budget ?? null, since: budget?.since ?? null, lastPullAt: pulls[0]?.createdAt || null },
        },
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- live GHL contact counts per tag ---------- */
  // The GHL pipelines the mirror may write to, with their stages. Degrades
  // like the workflow list when the token lacks opportunities.readonly.
  router.get("/ghl/pipelines", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      try {
        const cursor = await store.getJobCursor?.(locationId, MIRROR_CURSOR).catch(() => null);
        res.json({ ok: true, pipelines: await listPipelines(client, locationId), lastRun: cursor || null });
      } catch (e) {
        if (scopeMissing(e)) return res.json({ ok: false, scopeMissing: true, pipelines: [], error: "the token lacks the opportunities.readonly scope — add it (and opportunities.write) to the Private Integration" });
        res.json({ ok: false, pipelines: [], error: e?.message || "could not list pipelines" });
      }
    } catch (err) { fail(res, err); }
  });

  // Reconcile now, by hand. Same bounded pass the tick runs.
  router.post("/ghl/mirror/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const r = await reconcileLocation({ client, locationId, saved, store, limit: Number(req.body?.limit) > 0 ? Math.min(500, Number(req.body.limit)) : 200 });
      await store.setJobCursor?.(locationId, MIRROR_CURSOR, { at: new Date().toISOString(), doc: { wrote: r.wrote, considered: r.considered, errors: r.errors.slice(0, 5), manual: true } }).catch(() => {});
      res.json({ ok: true, ...r });
    } catch (err) { fail(res, err); }
  });

  router.get("/ghl/tags", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const tags = String(req.query.tags || "")
        .split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12);
      if (!tags.length) return res.json({ ok: true, counts: [] });
      const counts = [];
      for (const tag of tags) {
        counts.push({ tag, count: await countContactsByTag(client, locationId, tag) });
        await sleep(80);
      }
      res.json({ ok: true, counts });
    } catch (err) {
      if (scopeMissing(err)) return res.json({ ok: true, scopeMissing: true });
      fail(res, err);
    }
  });

  /* ---------- GHL message/call volume (bounded conversation scan) ---------- */
  // Page /conversations/search (newest activity first, cursor = the previous
  // page's oldest lastMessageDate) until activity predates the window or the
  // conversation cap, then tally each active conversation's messages per
  // local day. Calls count both directions; SMS/email count outbound only
  // ("sent per day"). Conversations are deduped by id and collection stops
  // when a page yields nothing new, so a repeated or stuck cursor can never
  // count the same conversation twice.
  //
  // Past days never change, so tallies are cached PER CONVERSATION (keyed by
  // its lastMessageDate): a conversation's messages are only re-fetched when
  // it has new activity since the last scan. First load pays full price;
  // after that a scan costs the conversation listing plus a handful of
  // fetches, so range switches and the date picker resolve in seconds.
  // Message fetches run in small concurrent chunks paced under GHL's
  // 100-req/10s burst. Sized for real volume (~6k contacts / 30 days here):
  // beyond the cap the tiles show "N+" (partial).
  const MAX_CONVERSATIONS = 2000;
  // Three at a time (2026-11-09): eight crowded out the bot's own sends just
  // after a deploy, when the in-memory tally is empty. The GHL client's
  // per-location limit (ghl.js) holds the line under that too.
  const MSG_CHUNK = 3;            // concurrent per-conversation message fetches
  const MSG_CHUNK_PACE_MS = 1000; // ≈ 3 req/s ≈ 30 req / 10s worst case
  const TALLY_HORIZON_DAYS = 90;  // how far back a conversation is tallied
  const TALLY_CACHE_MAX = 30000;  // conversations kept per location+tz
  // `${locationId}:${tzOffset}` -> Map(convoId -> { last, h, days, truncated })
  // days: { "2026-08-06": { calls, sms, email } } for everything since h.
  const convoTallies = new Map();
  async function scanMessages(client, locationId, days, tzOffset, endKey) {
    const { startMs, dates } = windowFor(days, tzOffset, endKey);
    // Tally back to the standard horizon, or the window start if it's older
    // (a date-picker view into deep history).
    const horizonStart = Math.min(Date.now() - TALLY_HORIZON_DAYS * DAY_MS, startMs);
    const tallyKey = `${locationId}:${tzOffset}`;
    if (!convoTallies.has(tallyKey)) convoTallies.set(tallyKey, new Map());
    const tallies = convoTallies.get(tallyKey);

    const seen = new Set();
    const active = [];
    let total = 0;
    let cursor = null;
    let sawWindowEnd = false;
    while (active.length < MAX_CONVERSATIONS) {
      const page = await ghlPage(() => searchConversations(client, locationId, { limit: 100, startAfterDate: cursor }));
      if (!total) total = page.total;
      if (!page.conversations.length) { sawWindowEnd = true; break; }
      const before = active.length;
      for (const c of page.conversations) {
        if (!c.id || seen.has(c.id)) continue;
        seen.add(c.id);
        const ts = msOf(c.lastMessageDate);
        // A missing lastMessageDate says nothing about the window — skip the
        // conversation rather than mistaking it for the end of the window.
        if (!Number.isFinite(ts)) continue;
        if (ts >= startMs) active.push(c);
        else sawWindowEnd = true;
      }
      if (sawWindowEnd || page.conversations.length < 100) { sawWindowEnd = true; break; }
      // A page of pure repeats means the cursor is stuck — stop instead of
      // spinning; approx.capped keeps the truncation honest.
      if (active.length === before) break;
      cursor = msOf(page.conversations[page.conversations.length - 1].lastMessageDate);
      if (!Number.isFinite(cursor)) break;
      // Overlap the boundary by 1ms: bulk sends give many conversations the
      // same lastMessageDate, and if the API pages with a strict "older
      // than", ties sitting exactly on the cursor would be skipped forever.
      // Re-fetched boundary rows are dropped by the id dedupe instead.
      cursor += 1;
      await sleep(PACE_MS);
    }

    // Cache-valid: same last activity, and tallied at least as far back as
    // this window needs.
    let cacheHits = 0;
    async function tallyConversation(convo) {
      const last = msOf(convo.lastMessageDate);
      const hit = tallies.get(convo.id);
      if (hit && hit.last === last && hit.h <= startMs) { cacheHits++; return; }
      const entry = { last, h: horizonStart, days: {}, truncated: false };
      let lastMessageId = null;
      let pages = 0;
      while (pages < 3) {
        pages += 1;
        const page = await ghlPage(() => listConversationMessages(client, convo.id, { lastMessageId, limit: 100 }));
        // Pages run newest-first, but a single page may interleave the odd
        // out-of-order record — so tally the whole page and only stop paging
        // once it reached back past the horizon.
        let reachedHorizon = false;
        for (const m of page.messages) {
          const ts = msOf(m.dateAdded);
          if (!Number.isFinite(ts)) continue;
          if (ts < horizonStart) { reachedHorizon = true; continue; }
          const type = String(m.messageType || m.type || "").toUpperCase();
          const outbound = String(m.direction || "").toLowerCase() === "outbound";
          const kind = type.includes("CALL") ? "calls"
            : type.includes("SMS") && outbound ? "sms"
            : type.includes("EMAIL") && outbound ? "email"
            : null;
          if (!kind) continue;
          const key = dayKey(ts, tzOffset);
          const d = entry.days[key] || (entry.days[key] = { calls: 0, sms: 0, email: 0 });
          d[kind] += 1;
        }
        if (reachedHorizon || !page.nextPage || !page.lastMessageId) break;
        if (pages === 3) { entry.truncated = true; break; }
        lastMessageId = page.lastMessageId;
        await sleep(PACE_MS);
      }
      tallies.delete(convo.id); // re-insert so Map order stays oldest-first
      tallies.set(convo.id, entry);
      if (tallies.size > TALLY_CACHE_MAX) tallies.delete(tallies.keys().next().value);
    }
    for (let i = 0; i < active.length; i += MSG_CHUNK) {
      const chunk = active.slice(i, i + MSG_CHUNK);
      const hitsBefore = cacheHits;
      await Promise.all(chunk.map(tallyConversation));
      // Pace only when the chunk actually hit the API — cached chunks are free.
      if (cacheHits - hitsBefore < chunk.length && i + MSG_CHUNK < active.length)
        await sleep(MSG_CHUNK_PACE_MS);
    }

    // The window's daily series is a sum over the active conversations' tallies.
    const daily = new Map(dates.map((date) => [date, { date, calls: 0, sms: 0, email: 0 }]));
    let truncatedConvo = false;
    for (const c of active) {
      const e = tallies.get(c.id);
      if (!e) continue;
      if (e.truncated) truncatedConvo = true;
      for (const [key, v] of Object.entries(e.days)) {
        const b = daily.get(key);
        if (!b) continue;
        b.calls += v.calls; b.sms += v.sms; b.email += v.email;
      }
    }

    return {
      ok: true,
      daily: [...daily.values()],
      approx: {
        conversationsScanned: active.length,
        conversationsTotal: total,
        // capped: the conversation cap, a stuck cursor, or a per-conversation
        // page cap cut the scan short — activity inside the window may be
        // undercounted.
        capped: !sawWindowEnd || truncatedConvo,
      },
      cachedAt: new Date().toISOString(),
    };
  }

  /* ---------- GHL contacts created per day (dateAdded) ---------- */
  // Cursor-pages the filtered contact search (dateAdded >= window start,
  // newest first) and buckets by creation day. `total` is exact from the API
  // even when the page cap is hit.
  const MAX_CONTACT_PAGES = 100; // × 100 = 10,000 contacts per scan
  async function scanContacts(client, locationId, days, tzOffset, endKey) {
    const { startMs, endMs, dates } = windowFor(days, tzOffset, endKey);
    const sinceIso = new Date(startMs).toISOString();
    const untilIso = new Date(endMs).toISOString();
    const daily = new Map(dates.map((date) => [date, { date, count: 0 }]));
    let total = 0;
    let scanned = 0;
    let cursor = null;
    let sawEnd = false;
    for (let p = 0; p < MAX_CONTACT_PAGES; p++) {
      const page = await ghlPage(() => searchContactsCreatedSince(client, locationId, {
        sinceIso, untilIso, pageLimit: 100, searchAfter: cursor,
      }));
      total = page.total || total;
      for (const c of page.contacts) {
        const ts = msOf(c.dateAdded);
        if (!Number.isFinite(ts)) continue;
        const b = daily.get(dayKey(ts, tzOffset));
        if (b) b.count += 1;
        scanned += 1;
      }
      if (page.contacts.length < 100 || !page.searchAfter) { sawEnd = true; break; }
      cursor = page.searchAfter;
      await sleep(PACE_MS);
    }
    return {
      ok: true,
      daily: [...daily.values()],
      total,
      approx: { contactsScanned: scanned, capped: !sawEnd },
      cachedAt: new Date().toISOString(),
    };
  }

  router.get("/ghl/contacts", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const { days, tzOffset, end } = readWindow(req);
      const result = await cachedScan(`contacts:${locationId}:${days}:${tzOffset}:${end || "now"}`,
        () => serialized(locationId, () => scanContacts(client, locationId, days, tzOffset, end)));
      res.json(result === PENDING ? { ok: true, pending: true } : result);
    } catch (err) {
      if (scopeMissing(err)) return res.json({ ok: true, scopeMissing: true });
      fail(res, err);
    }
  });

  router.get("/ghl/messages", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const { days, tzOffset, end } = readWindow(req);
      const result = await cachedScan(`messages:${locationId}:${days}:${tzOffset}:${end || "now"}`,
        () => serialized(locationId, () => scanMessages(client, locationId, days, tzOffset, end)));
      res.json(result === PENDING ? { ok: true, pending: true } : result);
    } catch (err) {
      if (scopeMissing(err)) return res.json({ ok: true, scopeMissing: true });
      fail(res, err);
    }
  });

  return router;
}
