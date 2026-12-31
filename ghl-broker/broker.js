// broker.js — the offer-generator backend. Sits between the iframe app and
// GoHighLevel: it holds the GHL token (never the browser), calculates offers,
// drives cardgen to render the offer document, and writes the offer back onto
// the contact record. All product endpoints live in routes/offers.js.

import express from "express";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { makeClient } from "./ghl.js";
import { makeResolveLocation } from "./location-access.js";
import createPostMortemRouter from "./routes/post-mortem.js";
import { maybeStartNightlySweep } from "./enrich-sweep.js";
import createOffersRouter from "./routes/offers.js";
import { warmOfferBooks, OFFERS_BOOK_WARM_MS } from "./offers-list.js";
import createOutreachRouter from "./routes/outreach.js";
import createGatekeepersRouter from "./routes/gatekeepers.js";
import { maybeRunGatekeeperSweep } from "./gatekeeper-sweep.js";
import createLotFinderRouter from "./routes/lot-finder.js";
import createLuxuryRouter from "./routes/luxury.js";
import createVisualUnderwriteRouter from "./routes/visual-underwrite.js";
import { sweepVisualJobs, startMissingVisuals } from "./visual-underwrite.js";
import { completeFor } from "./complete-house.js";
import { maybeSweepHouses } from "./house-net.js";
import { maybeRunLotFinder, ownerHoldsFor } from "./lot-finder.js";
import createDashboardRouter from "./routes/dashboard.js";
import createDispoRouter from "./routes/dispo.js";
import createContactsRouter from "./routes/contacts.js";
import { createDataroomRouter, createDataroomPublicRouter } from "./routes/dataroom.js";
import { createOfferPageRouter, createOfferPagePublicRouter } from "./routes/offer-page.js";
import { store } from "./store.js";
import { dbEnabled, schemaState } from "./db.js";
import { checkObjectStore } from "./r2.js";
import { sendDueDrafts, inFlightSends } from "./conversation-scheduler.js";
import { recordBoot, sampleMemory, reportSchema, rootHandler, guarded, makeShutdown, untilIdle, BOOT_TICK_DELAY_MS, MEMORY_SAMPLE_MS, DRAIN_MS, TICK_STUCK_MS, SEND_LOOP_STUCK_MS, RESTART_NOTE as RESTART_LOG } from "./boot.js";
import { maybeStartFollowUpSweep, FOLLOW_UP_UTC_HOUR } from "./follow-up-sweep.js";
import { maybeRunLastWord } from "./last-word.js";
import { sendReplyDraft, conversationConfig, startProactive } from "./reply-agent.js";
import { maybeStartOutreachSweep } from "./outreach-sweep.js";
import { maybeStartOutreachFollowUp } from "./outreach-followup.js";
import { maybeRunPromiseSweep } from "./promise-sweep.js";
import { maybeRunConversationAudit, maybeRunDaytimeDriver, maybeRunBootPass, BOOT_PASS_DELAY_MS } from "./conversation-audit.js";
import { releaseMisreadHolds } from "./misread-holds.js";
import { maybeRunPriceWatch } from "./price-watch.js";
import { maybeRunPriceScorecard } from "./price-scorecard.js";
import { maybeRunOutreachScorecard } from "./outreach-scorecard.js";
import { maybeRunReplyOutcomes } from "./reply-outcomes.js";
import { maybeRunThreadReads } from "./thread-reads.js";
import { maybeRunTierCheck, syncChangedCards } from "./tier-check.js";
import { sweepPassNotes } from "./pass-note.js";

import { maybeStartDispoSweep, DISPO_SWEEP_UTC_HOUR } from "./dispo-autopilot.js";
import { maybeRunBookSync } from "./investor-sync.js";
import { maybeRunInvestorReads } from "./investor-read.js";
import { maybeRunBuyerPulse } from "./buyer-pulse.js";
import { maybeMirror } from "./ghl-mirror.js";
import { maybeSweepCalls } from "./call-intake.js";
import { maybeRunGhlCalls } from "./ghl-calls.js";
import { maybeRunGhlPings } from "./ghl-pings.js";
import { maybeRunSlack, maybeRunSlackEvents } from "./slack-notify.js";
import { maybeRunKeyHealth } from "./key-health.js";
import { maybeRunNeedsMatt } from "./needs-matt.js";
import { maybeRunDeliveryWatch } from "./delivery-watch.js";
import { maybeRunLaneBreaker, laneHoldsFor } from "./lane-breaker.js";
import createLaneBreakerRouter from "./routes/lane-breaker.js";
import { recordError } from "./app-errors.js";
import { maybeRunCoach } from "./coach.js";
import { queueRead, recordOperations } from "./operations.js";
import { runLocationTick } from "./tick.js";
import { maybeRunAgentPulse, maybeRunMattsFifteen } from "./agent-pulse.js";
import { maybeRunShowingSweep } from "./showing-sweep.js";
import { maybeSweepHandReplies } from "./hand-reply-sweep.js";
import { startAiSpendMeter } from "./ai-spend.js";
import { openerVariant } from "./shared/outreach-opener.js";
import { anotherLookOn, anotherLookSendsOn } from "./shared/offer-calc.js";
import { createContactCardPublicRouter } from "./contact-card.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// When this broker started, and on which commit (boot.js): a start on the
// commit the last one had is a crash or a restart by hand.
const BOOT_AT = Date.now();
const COMMIT = process.env.RENDER_GIT_COMMIT || "";

const PORT = process.env.PORT || 4000;
const GHL_TOKEN = process.env.GHL_TOKEN || "";
const ALLOWED_LOCATION = process.env.GHL_LOCATION_ID || ""; // single-tenant guard
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
// Investor-facing links live on their own hostname (deals.shepflips.com) so a deal
// package never shows the offers host. Both hostnames point at this same service —
// the split only decides which name gets printed into a link. Falls back to
// PUBLIC_BASE_URL for dev and for anyone running a single domain.
const DATAROOM_BASE_URL = (process.env.DATAROOM_BASE_URL || PUBLIC_BASE_URL).replace(/\/$/, "");
// Allowed browser origins (comma-separated) — the offers site and the
// standalone Agent Outreach site both talk to this one broker.
const APP_ORIGINS = (process.env.APP_ORIGIN || "")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""))
  .filter(Boolean);
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, "uploads");

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// --- per-location token resolution. GHL_TOKENS is a JSON map of
//     locationId -> Private Integration token, one entry per tenant:
//       GHL_TOKENS={"PvdeT4y...":"pit-...","AbCdEf...":"pit-..."}
//     The legacy GHL_TOKEN/GHL_LOCATION_ID pair still works as a fallback. ---
function parseEnvJson(name) {
  try {
    return JSON.parse(process.env[name] || "{}");
  } catch (e) {
    console.error(`ignoring malformed ${name}: ${e.message}`);
    return {};
  }
}
const GHL_TOKENS = parseEnvJson("GHL_TOKENS");
// Optional per-location access keys: locationId -> shared secret. When a key is
// set for a location, every request must carry it (?location_key= / body) — the
// secret rides in the GHL custom-menu-link URL, so only people inside that GHL
// account have it. Locations without an entry are unaffected.
const GHL_LOCATION_KEYS = parseEnvJson("GHL_LOCATION_KEYS");

function getTokenFor(locationId) {
  if (GHL_TOKENS[locationId]) return GHL_TOKENS[locationId];
  if (GHL_TOKEN && (!ALLOWED_LOCATION || locationId === ALLOWED_LOCATION)) return GHL_TOKEN;
  return "";
}

const app = express();
// 30mb: the AI rehab scan accepts user-uploaded listing photos as data URLs.
app.use(express.json({ limit: "30mb" }));

// CORS — only needed if the page is served from a different origin than this API.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && APP_ORIGINS.includes(origin)) {
    res.header("Access-Control-Allow-Origin", origin);
    res.header("Access-Control-Allow-Headers", "Content-Type");
    res.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    if (req.method === "OPTIONS") return res.sendStatus(204);
  }
  next();
});

// Local-dev fallback for generated documents (production stores them in R2).
app.use("/uploads", express.static(UPLOAD_DIR, { maxAge: "1d" }));

// Root doubles as a deploy check: Render injects RENDER_GIT_COMMIT, so this
// shows exactly which commit is live. Since 2026-11-09 it also says which
// store is in use (db=pg, or db=file when DATABASE_URL is missing and claims
// won't survive a deploy) and whether the schema applied (schema=failed
// means a new column is missing; the error is in #machine under db:migrate).
app.get("/", rootHandler({ commit: COMMIT, backend: dbEnabled ? "pg" : "file", schema: schemaState }));

// Resolve + validate the location for an incoming request (location-access.js).
const resolveLocation = makeResolveLocation({ getTokenFor, keys: GHL_LOCATION_KEYS, makeClient });

const CONVERSATION_SENDS_LIVE = process.env.CARD_SENDS_ENABLED === "true";
const offersRouter = createOffersRouter({ resolveLocation, uploadDir: UPLOAD_DIR, publicBaseUrl: PUBLIC_BASE_URL, dataroomBaseUrl: DATAROOM_BASE_URL });
app.use("/api/offers", offersRouter);
// The post-mortem on a deal that fell through. Mounted beside the offers
// router; its paths are all /:id/deal/postmortem, which GET /:id can't eat.
app.use("/api/offers", createPostMortemRouter({ resolveLocation, feedbackFor: offersRouter.feedbackFor }));
// The first text to an agent the outreach import just created: the
// Conversation AI's cold open, drafted from the hook listing. Draft-only
// unless outreach_open is on the agent allowlist.
const outreachRouter = createOutreachRouter({
  resolveLocation,
  firstTouch: async ({ locationId, client, contactId, hook = {}, onSettled = null, direct = false }) => {
    const saved = (await store.getOfferSettings(locationId)) || {};
    return startProactive({
      client, locationId, saved, store, contactId, kind: "outreach_open",
      subject: { address: hook.address || "", hookPrice: hook.price || 0, hookDom: hook.dom || 0, brokerage: hook.brokerage || "",
        county: hook.county || "", city: hook.city || "", variant: openerVariant(contactId, 1000), house: hook, ...(direct ? { direct: true } : {}) },
      sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: { ...offersRouter.conversationDepsFor({ locationId, client, saved }), ...(onSettled ? { onSettled } : {}) },
    });
  },
});
app.use("/api/outreach", outreachRouter);
outreachRouter.conversationDepsFor = offersRouter.conversationDepsFor;
// The gatekeeper line: estate attorneys and title/escrow, apart from agents.
const gatekeepersRouter = createGatekeepersRouter({ resolveLocation });
app.use("/api/gatekeepers", gatekeepersRouter);
// The luxury teardown lane's front end: parcels → skip trace → owner texts.
app.use("/api/lot-finder", createLotFinderRouter({ resolveLocation }));
// The Luxury page's hand-picked seller and builder stages. Never sends.
app.use("/api/luxury", createLuxuryRouter({ resolveLocation }));
// Visual comps: Grok Bot's connector and the Comps pane's status line.
app.use("/api/visual-underwrite", createVisualUnderwriteRouter({ resolveLocation, deps: { startNext: true } }));
// The lane breaker's strip on the Offers page: which lanes are stopped, and
// Matt's one click to let one go again (lane-breaker.js). Never sends.
app.use("/api/lane-breaker", createLaneBreakerRouter({ resolveLocation }));
const dashboardRouter = createDashboardRouter({ resolveLocation, conversationDepsFor: offersRouter.conversationDepsFor, handTextDepsFor: (args) => offersRouter.handTextDepsFor?.(args) || {},
  operatorStatus: (args) => offersRouter.applyOperatorStatus?.(args) });
app.use("/api/dashboard", dashboardRouter);
const dispoRouter = createDispoRouter({ resolveLocation });
// The Line view reads the buyer pulse's plan, which ranks the scored book.
dashboardRouter.buyerBook = (loc) => dispoRouter.scoredBook(loc, { status: "active" });
app.use("/api/dispo", dispoRouter);
dispoRouter.conversationDepsFor = offersRouter.conversationDepsFor;
offersRouter.setDispoDeps({ matchForDeal: dispoRouter.matchForDeal, blastFromApp: dispoRouter.blastFromApp, rankBuyerForDeal: dispoRouter.rankBuyerForDeal, resumeWave: dispoRouter.resumeWave, emailDealToBuyer: dispoRouter.emailDealToBuyer });
// The contact record: the app's own memory of every agent and investor, and
// the drawer's door to it. GHL's custom fields are a digest of this.
app.use("/api/contacts", createContactsRouter({ resolveLocation, onHandText: (args) => offersRouter.onHandText?.(args) }));
app.use("/api/datarooms", createDataroomRouter({ resolveLocation, publicBaseUrl: DATAROOM_BASE_URL }));
// Agent-facing offer packages. These live on the OFFERS hostname, not the
// deals one: an agent gets links branded like the documents they already have,
// and nothing about a listing agent's page should read as investor marketing.
app.use("/api/offer-pages", createOfferPageRouter({ resolveLocation, publicBaseUrl: PUBLIC_BASE_URL }));
// Investor datarooms are opened by people outside the GHL account, so /d is
// deliberately outside the location gate — the per-invite token is the
// credential, and the router enforces PIN, expiry, and revocation itself.
app.use("/d", createDataroomPublicRouter({ publicBaseUrl: DATAROOM_BASE_URL }));
// Same deal for /o: the share token is the credential, so it sits outside the
// location gate. It refuses dataroom tokens, and /d refuses these.
app.use("/o", createOfferPagePublicRouter());
// Matt's contact card, fetched by the carrier when the card's text goes
// (contact-card.js). The token in the path is the credential.
app.use("/card", createContactCardPublicRouter({ store, locations: () => sweepLocations() }));

// A failed migration is recorded under db:migrate as soon as it's known
// (#machine hears it); once the store is up, this start goes on the
// brokerBoot cursor, which says in #machine when it wasn't a deploy.
const storeUp = store.init({ onSchema: (result) => reportSchema({ store, locationIds: sweepLocations(), result }) })
  .catch((e) => console.error("store init failed:", e.message));
storeUp
  .then(() => recordBoot({ store, locationIds: sweepLocations(), commit: COMMIT, now: BOOT_AT }))
  .then((rows) => { if ((rows || []).some((r) => r.restarted)) console.warn(`broker ${RESTART_LOG}`); })
  .catch((e) => console.error("boot record failed:", e.message));
// Every Claude call is added to the day's spend ledger from here on
// (ai-spend.js); before this, scans and enrichment were invisible.
startAiSpendMeter({ store });
// Say at boot whether property videos have somewhere to go. "not configured"
// is a quiet state (uploads are refused with a message); a configured bucket
// that doesn't answer is the thing to read this log for.
checkObjectStore().then((r) => {
  if (r.ok) console.log(`object store ok: ${r.bucket} @ ${r.endpoint}`);
  else if (!r.configured) console.log(`object store ${r.reason} — video uploads disabled`);
  else console.error(`object store configured but not answering — ${r.reason}`);
}).catch((e) => console.error("object store check failed:", e.message));

// Nightly AI enrichment sweep (Settings → "Nightly conversation sweep").
// Fires during the 10:00 UTC hour ≈ 2–3am Pacific; maybeStartNightlySweep
// skips locations without the toggle/AI key and won't run twice in a day.
const SWEEP_UTC_HOUR = Number(process.env.ENRICH_SWEEP_UTC_HOUR || 10);
const sweepLocations = () =>
  [...new Set([...Object.keys(GHL_TOKENS), ...(ALLOWED_LOCATION ? [ALLOWED_LOCATION] : [])])];
// Every job the tick runs for a location, in order. Each fails on its own
// (tick.js): one that throws is recorded under `tick:<area>` and the rest
// still run — they used to share one try/catch, and an early throw skipped
// everything after it.
const TICK_JOBS = [
  { area: "enrich", run: async ({ client, locationId, saved }) => {
    // Awaited: it is async, and an un-awaited rejection escaped the tick.
    if (await maybeStartNightlySweep({ client, locationId, saved, store, utcHour: SWEEP_UTC_HOUR })) console.log(`nightly enrich sweep started for ${locationId}`);
  } },
  // The paid keys (key-health.js, 2026-11-23): one free read each from 7am
  // Pacific, hourly while one is rejected. First, so the underwrite retry
  // and #machine read today's answer. Off until keyHealth.enabled.
  { area: "key-health", run: async ({ locationId, saved }) => {
    const r = await maybeRunKeyHealth({ locationId, saved, store });
    if (r?.keys) {
      const rejected = Object.entries(r.keys).filter(([, k]) => k.ok === false).map(([name]) => name);
      if (rejected.length) console.log(`key check for ${locationId}: rejected ${rejected.join(", ")}`);
    }
  } },
  // The follow-up clock rides the same tick rather than a third timer: it is
  // a once-a-day decision with the same gates. What it decides lands in the
  // outbox, and the 30s scheduler below is what actually sends it.
  { area: "follow-up", run: async ({ client, locationId, saved }) => {
    const nudged = await maybeStartFollowUpSweep({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE, utcHour: FOLLOW_UP_UTC_HOUR,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
    if (nudged) console.log(`follow-up sweep started for ${locationId}`);
  } },
  // The cold ladder's last text, once, to the agents Matt queued (last-word.js,
  // 2026-11-24): a few a tick, `perDay` a workday, in the machine's hours,
  // each started like a follow-up rung. Nothing queued, nothing happens.
  { area: "last-word", run: async ({ client, locationId, saved }) => {
    const r = await maybeRunLastWord({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
    if (r?.ran) console.log(`last word for ${locationId}: ${r.started} started, ${r.skipped} skipped`);
  } },
  // The top of the funnel, same tick: pull, pick, import, say hello.
  { area: "outreach", run: async ({ client, locationId, saved }) => {
    if (await maybeStartOutreachSweep({ client, locationId, saved, store, deps: outreachRouter.sweepDeps })) {
      console.log(`outreach sweep started for ${locationId}`);
    }
  } },
  // The gatekeeper line (estate attorneys, title, escrow): the notice email,
  // the day's imports, and each one's next note — off unless switched on.
  { area: "gatekeepers", run: async ({ client, locationId, saved }) => {
    if (await maybeRunGatekeeperSweep({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: { importGatekeepers: gatekeepersRouter.importGatekeepers } })) console.log(`gatekeeper sweep started for ${locationId}`);
  } },
  // The lot finder (luxury teardown lane): the week's parcels, the day's skip
  // traces, imports and owner texts — off unless settings.lotFinder.enabled.
  { area: "lot-finder", run: async ({ client, locationId, saved }) => {
    if (await maybeRunLotFinder({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE })) console.log(`lot finder started for ${locationId}`);
  } },
  // The agents GHL texted and never heard back from, into the second workflow.
  { area: "outreach-follow-up", run: async ({ client, locationId, saved }) => {
    if (await maybeStartOutreachFollowUp({ client, locationId, saved, store })) console.log(`outreach follow-up started for ${locationId}`);
  } },
  // Clean offers that couldn't send themselves (after hours, sends paused) go
  // the moment they can.
  { area: "offer-sends", run: async ({ client, locationId }) => {
    const resent = await offersRouter.retryPendingOfferSends?.({ client, locationId });
    if (resent?.sent) console.log(`${resent.sent} held offer${resent.sent === 1 ? "" : "s"} sent for ${locationId}`);
  } },
  // A machine text held for a price the reader misread ("your listing at
  // 1301 225th Pl SE" as $1,301,000) goes back on its clock once the reader
  // no longer sees it — only what the auto-send list would send anyway.
  { area: "misread-holds", run: async ({ locationId, saved }) => {
    const r = await releaseMisreadHolds({ store, locationId, saved, sendsEnabled: CONVERSATION_SENDS_LIVE });
    if (r.released) console.log(`${r.released} text${r.released === 1 ? "" : "s"} held for a misread number back on the clock for ${locationId}`);
  } },
  // A floated number nobody answered for a working day: the written offer
  // follows it, for their records (shared/paper-follows.js). Off until
  // sendOffer.afterFloat is switched on.
  { area: "paper-after-float", run: async ({ client, locationId }) => {
    const r = await offersRouter.sendPaperAfterSilence?.({ client, locationId });
    if (r?.sent) console.log(`${r.sent} written offer${r.sent === 1 ? "" : "s"} sent after a quiet float for ${locationId}`);
  } },
  // "I'll get back to you with a number" — kept, or said so, every tick.
  { area: "promises", run: async ({ client, locationId, saved }) => {
    const promised = await maybeRunPromiseSweep({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
    if (promised?.owed) console.log(`promise sweep for ${locationId}: ${promised.owed} owed, ${promised.kept} kept`);
  } },
  // Once a night, after the promise window closes: every thread touched
  // today — answered where the dial allows, on a clock where it isn't, on
  // Today either way.
  { area: "audit", run: async ({ client, locationId, saved }) => {
    if (await maybeRunConversationAudit({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: { ...offersRouter.conversationDepsFor({ locationId, client, saved }), buyerBook: (loc) => dispoRouter.scoredBook(loc, { status: "active" }) } })) console.log(`conversation audit started for ${locationId}`);
  } },
  // The same fixes by day, every couple of hours, so a stalled thread doesn't
  // wait for 7pm. Off until driver.daytime is switched on; by day it never
  // releases a person's call or a freshly held reply.
  { area: "daytime", run: async ({ client, locationId, saved }) => {
    if (await maybeRunDaytimeDriver({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) })) console.log(`daytime pass started for ${locationId}`);
  } },
  // A restart's lost replies (conversation-audit.js maybeRunBootPass): its
  // own timer runs it five minutes after the start; the tick only retries a
  // run that failed or died. Off until nightlyAudit.bootPass is switched on.
  { area: "boot-pass", run: async ({ client, locationId, saved }) => {
    await maybeRunBootPass({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE, bootAt: BOOT_AT,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
  } },
  // An hour behind it: what today's edits and dismissals say the bot should
  // learn. Proposes; a person applies. Off until switched on.
  { area: "coach", run: async ({ locationId, saved }) => {
    if (await maybeRunCoach({ locationId, saved, store })) console.log(`coach started for ${locationId}`);
  } },
  // Once a day: list prices that moved on houses we priced.
  { area: "price-watch", run: async ({ client, locationId, saved }) => {
    const watched = await maybeRunPriceWatch({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
    if (watched) console.log(`price watch for ${locationId}: ${JSON.stringify({ watched: watched.watched, checked: watched.checked, dropped: watched.dropped, offMarket: watched.offMarket, backOnMarket: watched.backOnMarket, texted: watched.texted, error: watched.error || null })}`);
  } },
  // Once a night (6am Pacific), while pricingV2.reads is on: every agent and
  // investor conversation that moved, read whole for pricing evidence.
  { area: "thread-reads", run: async ({ client, locationId, saved }) => {
    const job = await maybeRunThreadReads({ client, locationId, saved, store });
    if (job) console.log(`thread reads started for ${locationId}: ${job.id}`);
  } },
  // Once a day in the evening, while the offer engine prices in the shadow
  // (pricingV2.shadow): outcomes filled in, the scorecard posted to Slack.
  { area: "price-scorecard", run: async ({ locationId, saved }) => {
    const r = await maybeRunPriceScorecard({ store, locationId, saved });
    if (r) console.log(`price scorecard for ${locationId}: ${JSON.stringify({ records: r.records, updated: r.updated, posted: r.posted, readyA: r.readyA })}`);
  } },
  // Once a night (4am Pacific): which first text, follow-up and check-in gets
  // answers, STOPs and houses, kept for Reports to read. Reads only.
  { area: "outreach-scorecard", run: async ({ locationId, saved }) => {
    const r = await maybeRunOutreachScorecard({ store, locationId, saved });
    if (r) console.log(`text scoreboard for ${locationId}: ${JSON.stringify(r)}`);
  } },
  // Once a night (5am Pacific), with conversationAi.outcomes on: what came
  // of each text the bot sent (a useful answer, a STOP, you stepping in),
  // per intent, kept with a 90-day history for Conversation AI. Reads only.
  { area: "reply-outcomes", run: async ({ locationId, saved }) => {
    const r = await maybeRunReplyOutcomes({ store, locationId, saved });
    if (r) console.log(`reply outcomes for ${locationId}: ${JSON.stringify(r)}`);
  } },
  // Once a day: every agent's tier tag agrees with their Acquisitions card.
  { area: "tier-check", run: async ({ client, locationId, saved }) => {
    const tiered = await maybeRunTierCheck({ client, locationId, store, saved, operatorStatus: (a) => offersRouter.applyOperatorStatus?.(a) });
    if (tiered) console.log(`tier check for ${locationId}: ${tiered.applied}/${tiered.planned} fixed of ${tiered.considered} cards${tiered.errors.length ? `, errors: ${tiered.errors[0]}` : ""}`);
  } },
  // Every 15 minutes: agents whose offers moved get their GHL card moved to
  // match (tier-check.js syncChangedCards). Only with ghlStages "on".
  { area: "card-sync", run: async ({ client, locationId, saved }) => {
    const synced = await syncChangedCards({ client, locationId, store, saved });
    if (synced?.moved || synced?.errors?.length) console.log(`cards follow offers for ${locationId}: ${synced.moved} moved of ${synced.contacts} changed${synced.errors.length ? `, errors: ${synced.errors[0]}` : ""}`);
  } },
  // The pass note on houses you marked "We passed" (pass-note.js): one that
  // couldn't start when you marked is started, one you answered yourself is
  // yours. Only with the agent playbook's passNote on.
  { area: "pass-notes", run: async ({ client, locationId, saved }) => {
    const r = await sweepPassNotes({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE, startProactive,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
    if (r.started || r.settled) console.log(`pass notes loc=${locationId}: ${JSON.stringify(r)}`);
  } },
  // Tier 1 → Draft: a Tier 1 card with a house and nothing priced underwrites
  // itself, hourly in the day (tier-one.js). Off until tierOne.autoUnderwrite.
  { area: "tier-one-underwrite", run: async ({ client, locationId, saved }) => {
    const r = await offersRouter.reviewMissing({client,locationId,saved});
    if (r?.started) console.log(`tier 1 underwrites for ${locationId}: ${r.started} started of ${r.planned}`);
  } },
  // Addresses that came in past the daily underwrite cap, once it resets.
  { area: "underwrite-queue", run: async ({ client, locationId }) => {
    const drained = await offersRouter.drainUnderwriteQueue?.({ client, locationId });
    if (drained?.started || drained?.dropped) console.log(`underwrite queue for ${locationId}: started ${drained.started}, dropped ${drained.dropped}, waiting ${drained.left}`);
  } },
  // Runs a redeploy killed with nothing left behind, started again.
  { area: "underwrite-restart", run: async ({ client, locationId }) => {
    const revived = await offersRouter.restartVanishedUnderwrites?.({ client, locationId });
    if (revived?.restarted) console.log(`underwrites restarted for ${locationId}: ${revived.restarted}`);
  } },
  // A house an agent named that never got its row (house-net.js). Sends nothing.
  { area: "house-net", run: async ({ client, locationId, saved }) => {
    await maybeSweepHouses({ client, locationId, saved, store, log: console.log, deps: { logHouse: (h) => offersRouter.logHouse({ client, locationId, saved, ...h }) } });
  } },
  // Visual comps that never came back, checks a deploy killed, and drafts nobody
  // has looked at yet. Sends nothing.
  { area: "visual-underwrite", run: async ({ client, locationId }) => {
    const r = await sweepVisualJobs({ store, locationId });
    if (r.timedOut || r.checked) console.log(`visual comps for ${locationId}: ${r.timedOut} timed out, ${r.checked} checked again`);
    const s = await startMissingVisuals({ store, locationId, deps: { completeHouse: (offer) => completeFor({ client, store, locationId, offer }) } });
    if (s.started || s.fed) console.log(`visual comps for ${locationId}: ${s.started} started, ${s.fed} draft(s) given a look we had, ${s.waiting} waiting`);
  } },
  // Offers on the numbers Grok sent back. Off unless settings.grokOffers is on.
  { area: "grok-offers", run: async ({ client, locationId, saved }) => {
    if (saved?.grokOffers?.enabled !== true) return;
    const r = await offersRouter.sendGrokOffers({ client, locationId });
    if (r.sent) console.log(`${r.sent} offer${r.sent === 1 ? "" : "s"} on Grok's numbers sent for ${locationId}`);
  } },
  // Reads the threads of houses we told an agent we're passing on, once Grok has a number: with
  // "Older houses too" or the another-look box on. Their offers leave by themselves only with
  // settings.grokOffers.anotherLook on, which ships off and no longer needs the other box.
  { area: "another-look", run: async ({ client, locationId, saved }) => {
    if (!anotherLookOn(saved)) return;
    await offersRouter.readAnotherLooks({ client, locationId });
    if (!anotherLookSendsOn(saved)) return;
    const r = await offersRouter.sendAnotherLooks({ client, locationId });
    if (r.sent) console.log(`${r.sent} another-look offer${r.sent === 1 ? "" : "s"} sent for ${locationId}`);
  } },
  // The second wave: deals blasted once, nobody committed, the delay past.
  { area: "dispo-waves", run: async ({ client, locationId, saved }) => {
    if (await maybeStartDispoSweep({ client, locationId, saved, store, utcHour: DISPO_SWEEP_UTC_HOUR,
      deps: { matchForDeal: dispoRouter.matchForDeal, blastFromApp: dispoRouter.blastFromApp } })) console.log(`dispo second wave started for ${locationId}`);
  } },
  // The buyer book re-read from GHL once a night, ahead of the pulse that
  // picks from it. Read-only; off until dispoAutopilot.bookSync.enabled.
  { area: "book-sync", run: async ({ client, locationId, saved }) => {
    if (await maybeRunBookSync({ client, locationId, saved, store, deps: { syncBook: dispoRouter.syncBook } })) console.log(`investor book sync started for ${locationId}`);
  } },
  // What each investor said about how they buy, re-read where their thread
  // moved since the last read: the hour after the book sync, which is what
  // tells us whose did. A model call a thread; off until dispoAutopilot.reads.
  { area: "investor-reads", run: async ({ client, locationId, saved }) => {
    if (await maybeRunInvestorReads({ client, locationId, saved, store })) console.log(`investor reads started for ${locationId}`);
  } },
  // The check-in between deals: a few buyers a workday, never blasted. Off
  // until dispoAutopilot.pulse.enabled; drafts until pulse.autoSend.
  { area: "buyer-pulse", run: async ({ client, locationId, saved }) => {
    if (await maybeRunBuyerPulse({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: { ...offersRouter.conversationDepsFor({ locationId, client, saved }), book: (loc) => dispoRouter.scoredBook(loc, { status: "active" }) } })) {
      console.log(`buyer pulse started for ${locationId}`);
    }
  } },
  // Every agent on a clock (agent-pulse.js): the check-in every ~3 weeks for
  // agents who have written back, and their fresh listings. Off until
  // outreachAutopilot.pulse.enabled; drafts until pulse.autoSend.
  { area: "agent-pulse", run: async ({ client, locationId, saved }) => {
    if (await maybeRunAgentPulse({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      // The listing check for a focus county's listings (pulse.focusListings).
      deps: { ...offersRouter.conversationDepsFor({ locationId, client, saved }), screenListings: outreachRouter.sweepDeps.screenListings } })) console.log(`agent check-in started for ${locationId}`);
  } },
  // Matt's 15 (agent-pulse.js): Monday morning, his best agents' check-ins
  // drafted for him to make his own and send, on Today. Off until
  // outreachAutopilot.pulse.mattsFifteen.enabled; nothing sends itself.
  { area: "matts-fifteen", run: async ({ client, locationId, saved }) => {
    if (await maybeRunMattsFifteen({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) })) console.log(`Matt's 15 started for ${locationId}`);
  } },
  // The walkthrough texts (showing-sweep.js): the reminder the afternoon
  // before and the follow-up after. Every tick; each text is its own claim.
  // Off until dispoAutopilot.showings.remindDayBefore / followUpAfter.
  { area: "showings", run: async ({ client, locationId, saved }) => {
    const r = await maybeRunShowingSweep({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
    if (r?.started) console.log(`walkthrough texts started for ${locationId}: ${r.started}`);
  } },
  // The board, onto GHL's Opportunities. Every tick, bounded.
  { area: "mirror", run: async ({ client, locationId, saved }) => { await maybeMirror({ client, locationId, saved, store, log: console.log }); } },
  // Texts Matt typed in GHL since the last look: answered, as far as the
  // drafts, the audit and the Desk go (hand-reply-sweep.js). Sends nothing.
  { area: "hand-replies", run: async ({ client, locationId, saved }) => {
    await maybeSweepHandReplies({ client, locationId, saved, store, log: console.log, deps: offersRouter.handTextDepsFor?.({ locationId, client, saved }) || {} });
  } },
  // Calls that ended since the last look, read like inbound texts. No GHL
  // trigger needed.
  { area: "calls", run: async ({ client, locationId, saved }) => {
    await maybeSweepCalls({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE, log: console.log,
      deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
  } },
  // Today's calls into GHL's Manual Actions (ghl-calls.js): the day's list at
  // 8:30 Pacific on workdays, then the urgent ones every tick until 5pm.
  // After the calls are read, so a call that just happened has cleared its
  // row. Off until desk.ghlCalls is on with a workflow; never texts anyone.
  { area: "ghl-calls", run: async ({ client, locationId, saved }) => {
    const r = await maybeRunGhlCalls({ client, locationId, saved, store, deps: { pipelineFor: dashboardRouter.pipelineForTick } });
    if (r?.mode === "morning") console.log(`GHL calls: the day's list started for ${locationId}`);
  } },
  // The few things only Matt can do (paper to sign, an agreed number, a
  // closing task) ping him through his GHL workflow, once each (ghl-pings.js,
  // 2026-10-20). Off until desk.ghlPings is on with a workflow; never texts anyone.
  { area: "ghl-pings", run: async ({ client, locationId, saved }) => {
    await maybeRunGhlPings({ client, locationId, saved, store, deps: { pipelineFor: dashboardRouter.pipelineForTick } });
  } },
  // Whether the app's texts arrived (delivery-watch.js, 2026-11-09): every two
  // hours, the last day's sends read back from GHL. A blocked answer goes to
  // Needs Matt and Slack, a dead number stops getting machine texts. Off
  // until conversationAi.deliveryWatch is on; reads GHL, never sends.
  { area: "delivery-watch", run: async ({ client, locationId, saved }) => {
    const r = await maybeRunDeliveryWatch({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE });
    if (r?.started) console.log(`delivery check started for ${locationId} (try ${r.tries} today)`);
  } },
  // A send lane whose texts come back carrier-blocked or STOPped pauses
  // itself (lane-breaker.js, 2026-11-23): every tick, today's first sends of
  // each machine kind and its last fifty; a tripped kind's queued texts go
  // back to drafts and Matt gets one Slack line. On unless
  // conversationAi.laneBreaker.enabled is false; it never sends.
  { area: "lane-breaker", run: async ({ client, locationId, saved }) => {
    const r = await maybeRunLaneBreaker({ client, locationId, saved, store });
    if (r?.started && r.tries === 1) console.log(`lane breaker started for ${locationId} (first run today)`);
  } },
  // What only Matt can do moves the agent's card to GHL's "Needs Matt" stage
  // and back when it's done (needs-matt.js, 2026-10-22: "instead of ping to
  // me they land there"). Only with ghlStages on and a stage by that name.
  { area: "needs-matt", run: async ({ client, locationId, saved }) => {
    await maybeRunNeedsMatt({ client, locationId, saved, store, deps: { pipelineFor: dashboardRouter.pipelineForTick } });
  } },
  // Slack (slack-notify.js, 2026-10-24): what just landed in Needs Matt
  // (after needs-matt above, so it's this tick's list) and the machine's
  // errors every tick; the morning numbers and the evening loose ends once a
  // day. The events go on their own minute loop below. Off until saved.slack
  // is on with a bot token; never texts anyone.
  { area: "slack", run: async ({ client, locationId, saved }) => {
    await maybeRunSlack({ client, locationId, saved, store, deps: { pipelineFor: dashboardRouter.pipelineForTick } });
  } },
];

// The tick never runs over itself (boot.js guarded): its jobs await GHL one
// after another, and on a slow GHL day one tick used to still be going when
// the next began. A deploy also used to restart its clock, so a burst of
// pushes left half an hour with no tick; one now runs 90 seconds after start.
const runTick = guarded(async () => {
  for (const locationId of sweepLocations()) {
    try {
      const token = getTokenFor(locationId);
      if (!token) continue;
      const saved = await store.getOfferSettings(locationId);
      const { failed } = await runLocationTick({ locationId, saved, client: makeClient(token) }, TICK_JOBS, { store, recordError });
      const config = conversationConfig(saved || {});
      await recordOperations({ store, locationId, failed, hour: FOLLOW_UP_UTC_HOUR,
        expected: Boolean(config.enabled && saved?.aiApiKey && config.parties.agent?.followUp?.enabled),
        live: Boolean(CONVERSATION_SENDS_LIVE && config.enabled) });
    } catch (e) {
      // Only the settings read can land here now; every job fails on its own.
      console.error(`tick failed for ${locationId}: ${e.message}`);
      await recordError(store, { locationId, area: "sweep", err: e });
    }
  }
}, { name: "15-minute tick", log: console.warn, staleMs: TICK_STUCK_MS });
const tickNow = () => runTick().catch((e) => console.error(`tick failed: ${e.message}`));
const tickTimer = setInterval(tickNow, 15 * 60 * 1000).unref();
const bootTickTimer = setTimeout(tickNow, BOOT_TICK_DELAY_MS).unref();

// The Offers page's answer, read by the broker itself (offers-list.js
// warmOfferBooks, 2026-12-30): as soon as the store is up, because a new
// process has nothing kept and the first open after a deploy waited 15
// seconds on this read; then every fifteen minutes, so one is here whenever
// the page opens. It reads the store only: no GHL, nothing written or sent.
const warmBooks = () => warmOfferBooks({ locationIds: sweepLocations(), warm: offersRouter.warmOfferBook });
storeUp.then(warmBooks).then((rows) => {
  for (const r of rows) if (r.read) console.log(`offers list read at start for ${r.locationId} in ${r.ms}ms`);
}).catch((e) => console.error(`offers list read at start failed: ${e.message}`));
const bookTimer = setInterval(() => { warmBooks().catch(() => {}); }, OFFERS_BOOK_WARM_MS).unref();

// The broker's memory on its boot cursor every five minutes (boot.js), so a
// restart nobody deployed can say what it was before it went down.
const memoryTimer = setInterval(() => {
  sampleMemory({ store, locationIds: sweepLocations(), bootAt: BOOT_AT }).catch(() => {});
}, MEMORY_SAMPLE_MS).unref();

// A restart's lost replies, five minutes after the start (the boot pass;
// off until nightlyAudit.bootPass). The tick retries one that failed.
const bootPassTimer = setTimeout(async () => {
  for (const locationId of sweepLocations()) {
    try {
      const token = getTokenFor(locationId);
      if (!token) continue;
      const client = makeClient(token);
      const saved = (await store.getOfferSettings(locationId)) || {};
      await maybeRunBootPass({ client, locationId, saved, store, sendsEnabled: CONVERSATION_SENDS_LIVE, bootAt: BOOT_AT,
        deps: offersRouter.conversationDepsFor({ locationId, client, saved }) });
    } catch (e) {
      console.error(`boot pass failed for ${locationId}: ${e.message}`);
      await recordError(store, { locationId, area: "boot-pass", err: e });
    }
  }
}, BOOT_PASS_DELAY_MS + 15000).unref();

// Slack's events (slack-notify.js): a Tier 1 house, a counter, an underwrite
// running, a buyer committing — within a minute, not a tick. One settings
// read per location, nothing more while Slack is off.
const slackTimer = setInterval(async () => {
  for (const locationId of sweepLocations()) {
    try {
      const saved = await store.getOfferSettings(locationId);
      const token = getTokenFor(locationId);
      await maybeRunSlackEvents({ locationId, client: token ? makeClient(token) : null, saved: saved || {}, store });
    } catch (e) {
      console.error(`slack events failed for ${locationId}: ${e.message}`);
    }
  }
}, 60 * 1000).unref();

// Conversation AI auto-sends. An approved reply is scheduled a few human
// minutes out (reply-agent.js → conversation-scheduler.js); this sends the
// ones that have come due. Every 30s, cheap when there is nothing scheduled
// (one indexed read per location), and a no-op unless the broker's send gate
// is on — without CARD_SENDS_ENABLED nothing is ever scheduled in the first
// place, and anything left over from before the flag flipped is handed back
// to the outbox with a flag rather than left counting down.
let lastPrune = 0;
// One pass at a time (a paced pass of twenty texts runs past 30 seconds),
// and while a deploy drains this broker it claims nothing new.
const sendLoop = guarded(async () => {
  try {
    const locations = sweepLocations()
      .map((locationId) => ({ locationId, token: getTokenFor(locationId) }))
      .filter((l) => l.token)
      .map(({ locationId, token }) => ({ locationId, client: makeClient(token) }));
    const r = await sendDueDrafts({
      store, locations, onRead: queueRead, live: CONVERSATION_SENDS_LIVE, send: sendReplyDraft, log: console.log,
      enabledFor: async (locationId) => conversationConfig((await store.getOfferSettings(locationId)) || {}).enabled,
      // What the machine started waits for its own hours (machineUntil, 5pm).
      windowFor: async (locationId) => conversationConfig((await store.getOfferSettings(locationId)) || {}).autoSend,
      // A kind the lane breaker stopped waits as a draft (lane-breaker.js), and
      // so does a lot owner's text while that lane is builders-only (lot-finder.js).
      heldKindsFor: async (locationId) => {
        const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
        return new Map([...(await laneHoldsFor({ store, locationId, saved })), ...ownerHoldsFor({ saved })]);
      },
      stopping: () => shutdown.stopping(),
    });
    if (r.failed || r.recovered || r.returned) console.warn(`conversation scheduler: ${JSON.stringify(r)}`);
    // Once a day: settled drafts past the tab's retention go.
    if (Date.now() - lastPrune > 24 * 3600 * 1000) {
      lastPrune = Date.now();
      for (const { locationId } of locations) {
        try {
          const days = conversationConfig((await store.getOfferSettings(locationId)) || {}).retentionDays;
          if (days > 0 && store.pruneReplyDrafts) {
            const n = await store.pruneReplyDrafts(locationId, new Date(Date.now() - days * 86400000).toISOString());
            if (n) console.log(`conversation retention: pruned ${n} draft(s) for ${locationId}`);
          }
        } catch (e) { console.error(`conversation retention failed for ${locationId}: ${e.message}`); }
      }
    }
  } catch (e) {
    console.error(`conversation scheduler tick failed: ${e.message}`);
  }
}, { name: "send loop", log: console.warn, staleMs: SEND_LOOP_STUCK_MS, quietSkips: true });
const sendTimer = setInterval(() => { sendLoop().catch(() => {}); }, 30 * 1000).unref();

const server = app.listen(PORT, () => console.log(`offer broker on :${PORT}`));

// A deploy (Render sends SIGTERM, then kills the process 30 seconds later):
// every timer stops, nothing new is claimed, and the texts already going out
// finish (up to 25 seconds) instead of being cut off mid-send and handed back
// to Matt as "auto-send was interrupted". What's still scheduled stays
// scheduled for the broker that replaces this one.
const shutdown = makeShutdown({
  timers: () => [tickTimer, bootTickTimer, bookTimer, memoryTimer, bootPassTimer, slackTimer, sendTimer],
  idle: [() => sendLoop.idle(), () => untilIdle(inFlightSends)],
  server, timeoutMs: DRAIN_MS, log: console.log,
});
process.on("SIGTERM", () => { shutdown("SIGTERM"); });
