// auto-underwrite.js — an offer, start to finish, from one inbound text.
//
// A listing agent texts "you still buying? 1234 NE 8th St, asking 525k". A GHL
// workflow webhooks that message here, and this runs the same five steps the
// operator would run by hand on the New Offer page:
//
//   extracting → read the address (and asking price) out of the message
//   comps      → pull closed sales, keep the ones within half a mile
//   grading    → have Claude grade each comp's condition from its sold photos
//   arv        → derive the ARV from the RENOVATED ones only
//   rehab      → scan the subject's listing photos into a priced scope of work
//   creating   → maximum-offer underwrite (N% ARV − repairs − fee), offer + documents + GHL writeback
//
// Two things this deliberately does NOT do:
//
//   It never sends. The offer lands in History for a human to look at and
//   press Send, behind the CARD_SENDS_ENABLED rail that already exists.
//
//   It never guesses. A run that can't find three renovated comps within half
//   a mile, or can't get enough photos to scan, stops and saves a DRAFT with
//   the reason instead of publishing an offer built on a number nobody chose.
//   See evaluateGates — that function is the whole safety argument.
//
// Job state is in memory, like the enrichment sweep: a restart loses the job
// list but never corrupts anything, because every write is the same idempotent
// create the manual flow uses. The spend guards read from the store instead,
// precisely so a crash loop can't reset them.

import Anthropic from "@anthropic-ai/sdk";
import { resaleSample } from "./resale-check.js";
import { recoverSubject } from "./subject-recovery.js";
import { newBuild, evidenceGap, saleRange, supportedSales, verifyBorderline, supportedValue } from "./renovated-sales.js";
import { recoverSearch, secondRead } from "./offer-evidence.js";
import { pullComps } from "./comps-pull.js";
import { geocodeAddress, atLeast, precisionRank, PRECISION } from "./geocode.js";
import { pullZillowComps, pullZillowActives, filterByUnits, streetKey, mergeFacts } from "./comps-zillow.js";
import { checkSite, fetchBarriers } from "./site-context.js";
import { visualFromAgent } from "./visual-underwrite.js";
import { checksFor, buyerView, checksLines, summarizeChecks } from "./shared/underwrite-checks.js";
import { withAllowance } from "./shared/rehab-checks.js";
import { calibrate } from "./shared/calibration.js";
import { gradeComps } from "./comps-grade.js";
import { recordError } from "./app-errors.js";
import { providerFailureOf, providerFailed, PROVIDER_FAILURE_AREA } from "./shared/machine-health.js";
import { gradeCompConditions, fetchZillowPhotos, fetchListingPhotos, fetchZillowFacts, MAX_FACT_LOOKUPS, scanRehabFromPhotos, anthropicErrorToHttp } from "./rehab-scan.js";
import { kindHold, ruralHold } from "./shared/asset-type.js";
import { normalizeLotFinder, pocketFor, lotHold, LOT_OWNER_TAG_PATTERNS } from "./shared/lot-finder.js";
import { lotDealFromSubject } from "./shared/lot-underwrite.js";
import { matchTagPatterns } from "./conversation-party.js";
import { deriveArv, timeTrend, SIZE_TOLERANCE_PCT } from "./shared/arv.js";
import { scoreComp, similarity, inPool, compareByMatch, milesBetween, markRenovatedByPrice, PRICE_PROXY_MIN_POOL } from "./shared/comp-match.js";
import { seedRoomCounts, applyScanSuggestion, priceScope } from "./shared/rehab-scope.js";
import { rehabBand, heavyCeiling, gutRehab, gutSignal, GUT_PER_SQFT } from "./shared/rehab-catalog.js";
import { fmtMoney, autoPricingOn, calculateOffers, machineMayPrice, savedUnderwriteMode, underwriteMode } from "./shared/offer-calc.js";
import { offMarketSignals, OFF_MARKET_TAG } from "./shared/off-market.js";
import { agentRuledOut, reopensOnTheirNumbers } from "./shared/held-underwrites.js";
import { threadPassed } from "./shared/flip-read.js";
import { leadSourceOf, theirNumberCheck } from "./shared/lead-source.js";
import { buyerCeiling, amountsIn } from "./shared/post-mortem.js";
import { markSides, sameSideFirst, isAcross, acrossLabel } from "./shared/same-side.js";
import { addressKey, completeAddress, sameStreet, sameStreetLoose, sameHouse, parseUsAddress, oneAgentsHouse, lastMention } from "./shared/us-address.js";
import { effectiveStatus as offerStatusOf, DEAD_STATUSES, priceAgreed, DRAFT_ONLY_HOLD, OPEN_STATUSES, PRICE_IT_HOLD, SKELETON_HOLD, startedByPerson, isLogOnly } from "./shared/offer-status.js";
import { expandListingLinks } from "./listing-links.js";
import { photoMarkers } from "./photo-addresses.js";
import { buildTranscript } from "./enrich.js";
import {
  getContact, createContactNote, addContactTags, removeContactTags,
  updateContact, findOrCreateCustomFieldByKey,
} from "./ghl.js";
import { SUBJECT_PROPERTY_FIELD } from "./enrich.js";
import { learnFacts, recordEvent } from "./contact-record.js";
import { currentFacts } from "./shared/contact-record.js";
import { propertyDossier } from "./shared/contact-record.js";
import { VALUE_HOLD, WORK_HOLD, STRUCTURAL_HOLD } from "./shared/held-underwrites.js";
import { mostRecentlyMentioned } from "./shared/us-address.js";
import { otherStreetIn } from "./shared/mentioned-houses.js";
import { addressConflicts, rehabConflicts, askConflict, zillowPlaces } from "./shared/evidence-conflicts.js";
import { usageOf } from "./shared/ai-cost.js";
import { meterAi } from "./ai-spend.js";
import { pricedByHand, underwriteModel } from "./shared/underwrite-model.js";
import { brickedProperty, isRenovatedComp } from "./price-bricked.js";
import { shadowPrice, engineLive, recordGradeB } from "./price-v2.js";
import { ENGINE_HOLD } from "./shared/offer-status.js";
import { houseKey } from "./shared/current-offer.js";
import { flipMargin } from "./shared/flip-margin.js";
import { normalizePricingV2, gradeBOpen, valueHold } from "./shared/price-engine.js";

/* ---------- the dials ---------- */

export const UW_RADIUS_MILES = 0.5;        // "under half a mile", as asked
// Thin areas only. When a ring holds fewer than UW_MIN_REHABBED_COMPS usable
// comps the search widens to the next one, and the offer says how far it
// reached. Matt chose this on 2026-09-14 over "never widen", after a Seattle
// house held on a single sale inside half a mile. Each extra ring is another
// Apify pull, so an area with enough comps never pays for one.
// Half a mile, then straight to the last ring. Every ring is a fresh Apify
// search of the WHOLE disc, so a middle rung re-buys the sales the next one
// returns anyway — 2026-09-15, cutting it saves a pull on every widened run.
// One mile at most (Matt, 2026-10-02): the last ring was 1.5 mi, and more than
// half of all runs were reaching it. A thin house now gets a gut check or a
// hold instead of comps from a mile and a half away.
export const UW_RADIUS_LADDER = [0.5, 1];

/**
 * shouldScanPhotos({ arv, theirArv, theirRehab, describedWork, fill }) → boolean
 *
 * Reading up to 40 listing photos is the most expensive thing an underwrite
 * does. With no ARV from the comps AND nothing from the agent to rescue it
 * with, the run is held whatever the photos say — so it is paid for and thrown
 * away. Anything that could still produce a number (an ARV, their value, their
 * repairs, or work they described) scans as before, and the offer form's
 * "fill" always scans: a person is waiting for that scope.
 */
export function shouldScanPhotos({ arv = 0, theirArv = 0, theirRehab = 0, describedWork = false, fill = false } = {}) {
  if (fill) return true;
  return Number(arv) > 0 || Number(theirArv) > 0 || Number(theirRehab) > 0 || Boolean(describedWork);
}
export const UW_MIN_REHABBED_COMPS = 3;    // below this the run holds for review
export const UW_GUT_CHECK_MIN_COMPS = 2;   // …unless it's a gut check (see gradeByPriceProxy)
// An unattended offer never goes above this share of the list price. Kelby
// Schweitzer's 5016 7th Ave NE (2026-09-14) priced at $1,061,750 on a $925,000
// listing — the underwrite never had the list price, so nothing stopped it.
// Matt chose "cap below list"; 90% is the default, `maxOfferPctOfList` in
// Settings overrides it.
export const UW_MAX_PCT_OF_LIST = 90;

// A listing price in whatever shape the actor hands back: a number, a money
// object, or a label ("$925,000", "$1.23M", "925K").
export function moneyFromListing(v) {
  if (v && typeof v === "object") v = v.amount ?? v.value ?? null;
  if (typeof v === "number") return v > 0 ? Math.round(v) : 0;
  const m = String(v || "").replace(/[$,\s]/g, "").match(/^(\d+(?:\.\d+)?)([kKmM])?$/);
  if (!m) return 0;
  const n = Number(m[1]) * (m[2] ? (/m/i.test(m[2]) ? 1_000_000 : 1000) : 1);
  return n > 0 ? Math.round(n) : 0;
}

// { capped, amount, cap } — `amount` is what the offer may be.
export function capToList({ cash = 0, listPrice = 0, pct = UW_MAX_PCT_OF_LIST } = {}) {
  const list = Math.round(Number(listPrice) || 0);
  const share = Number(pct) > 0 ? Number(pct) : UW_MAX_PCT_OF_LIST;
  const amount = Math.round(Number(cash) || 0);
  if (!(list > 0) || !(amount > 0)) return { capped: false, amount, cap: 0 };
  const cap = Math.round((list * share) / 100);
  return amount > cap ? { capped: true, amount: cap, cap } : { capped: false, amount, cap };
}

// Our own number above the list price is not a steal: the comps or the scope
// are wrong. 31 N Colony Surf Dr (2026-10-13) came to $375,750 on a $255,000
// listing off a gut check that took in a $1M sale across US 101; the cap
// above turned it into $229,500 and it went out. Over the list it holds for a
// person; between the cap and the list it is still capped. The words stay
// clear of VALUE_HOLD (shared/held-underwrites.js) so the held sweep never
// asks the agent to fix it with their numbers.
export function overListHold({ cash = 0, listPrice = 0 } = {}) {
  const list = Math.round(Number(listPrice) || 0);
  const amount = Math.round(Number(cash) || 0);
  if (!(list > 0) || !(amount > list)) return "";
  return `our number (${fmtMoney(amount)}) came out above the ${fmtMoney(list)} list price — the comps or the scope are off, so a person should look before it goes anywhere`;
}
export const UW_MAX_ARV_COMPS = 4;         // 3–4 comps carry the ARV
export const UW_GRADE_CANDIDATES = 6;      // how many we pay Apify+Claude to grade
// How wide the pool is that the PRICE PROXY ranks. Deliberately looser than the
// comps that end up carrying the ARV, because the two answer different
// questions — see the note above the condition stage in runUnderwrite.
//
// Measured, not guessed: on a live 78-comp pull around a 3/2 1,610 sqft house
// in Lake Forest Park, the tight bands (beds exact, baths ±0.5, sqft ±20%) left
// a pool of FOUR. The proxy needs six to have a top tier, so every run on a
// perfectly ordinary address would have held for review. These bands leave ten.
export const UW_POOL_BEDS_TOLERANCE = 1;
export const UW_POOL_BATHS_TOLERANCE = 1;
export const UW_POOL_SQFT_PCT = 0.30;
// The pool's era band — only knowable once the comps' year built has been
// bought (below); a comp with no year passes, as everywhere. ±15 → ±30 on
// 2026-10-08 (3037 Massey Rd, Everson): the house next door matters more than
// its age, and the ranking already scores age down.
export const UW_POOL_YEAR_TOLERANCE = 30;
// Most similar first (2026-09-16). The pool above is as wide as it was, so
// runs don't hold more often; what changed is who inside it carries the
// number. The price proxy used to rank the WHOLE ring by $/sqft and call the
// top 35% renovated, so the priciest houses nearby — bigger lots, newer,
// better streets — were the ARV evidence, and the similar-but-cheaper
// renovated sale next door lost. The post-mortem of 2026-09-10 found buyers
// pay ≤70% of ARV less repairs and the three dead deals were priced off ARVs
// that were too high. Now the ring is ranked by comp-match.js `similarity`
// (distance leads, then size, beds, baths, era, recency), the proxy judges
// only the UW_SIMILAR_CANDIDATES most similar, and the top UW_PROXY_SHARE of
// THOSE by $/sqft is the renovated evidence.
export const UW_SIMILAR_CANDIDATES = 10;
export const UW_PROXY_SHARE = 0.5;
// Year built is on no Zillow search row. It IS on the detail row — the same
// call the multifamily path already made for unit counts — so the most
// similar UW_ENRICH_CANDIDATES per ring are looked up (one batched detail run,
// billed per address, cached a day per street). 0 switches it off and the run
// prices on the search rows alone, as it did before.
export const UW_ENRICH_CANDIDATES = 20;
export const UW_MIN_SUBJECT_PHOTOS = 8;    // a 3-photo listing is not a scope of work
export const UW_MIN_PHOTOS_DESCRIBED = 4;  // …unless the agent already told us the work
// Pricing on the agent's own numbers when ours are stuck (agentNumbersRescue).
export const UW_AGENT_ARV_MAX_OF_LIST = 1.25;  // their value, never past 125% of list
export const UW_AGENT_REPAIR_CUT = 0.25;       // their repairs cut our scope by at most a quarter
export const UW_LAST_RING_MONTHS = 24;         // the widest ring looks back two years
export const UW_NON_CORE_LIST = 2000000;       // luxury: priced, but not what we're built for
export const UW_REPAIRS_BAND_SLACK = 1.25; // how far past the heavy band is still plausible
export const UW_DEFAULT_DAILY_CAP = 25;
export const MAX_CONCURRENT_PER_LOCATION = 2;

const ARV_CONDITIONS = new Set(["renovated", "updated"]);

// The offer is only as good as the underwrite is honest, so the mode is fixed:
// the maximum-offer model, maoPctOfArv% of ARV − repairs − the assignment fee
// (75% and $30K on the live location). It was "blended", the mean of three
// models, until 2026-09-14: the blend priced every unattended offer $20–52K
// above what a buyer pays, because one of its models is 90% ARV − 2× rehab.
// Matt: "the base offer is 75% of ARV − rehab − $30K, then find their floor
// from there." The counter band's ceiling is the same line at a $10K fee, so
// the bot has $20K of room to say yes in, and no more.
// See UNDERWRITE_MODES in shared/offer-calc.js.
export const UW_MODE = "mao";

export const UW_TAGS = {
  running: process.env.UW_RUNNING_TAG || "uw-running",
  done: process.env.UW_DONE_TAG || "uw-done",
  review: process.env.UW_REVIEW_TAG || "uw-needs-review",
  failed: process.env.UW_FAILED_TAG || "uw-failed",
};
const ALL_UW_TAGS = Object.values(UW_TAGS);

export const AUTO_UNDERWRITE_ENABLED = process.env.AUTO_UNDERWRITE_ENABLED === "true";

// Whether a webhook run publishes an offer or only saves a draft. The broker
// flag is the veto; with it on, a run is LIVE unless the caller opts out.
// It used to be the other way round — the workflow had to send dryRun:"false"
// to go live — and the TIER 1 workflow never did, so every clean underwrite
// landed as a draft with nothing pointing at why. GHL's Custom Data is all
// strings, so the opt-out is read as text: "true", "1", "yes" or "dry".
export function wantsDryRun(raw, enabled = AUTO_UNDERWRITE_ENABLED) {
  if (!enabled) return true;
  if (raw === true) return true;
  const v = String(raw ?? "").trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes" || v === "dry";
}

/* ---------- job registry ---------- */

const jobs = new Map();     // jobId -> job
const lanes = new Map();    // locationId -> { running, waiting: [fn] }

let seq = 0;
const newJobId = () => `uw-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function getJob(id) {
  return jobs.get(id) || null;
}

// `contactId` filters BEFORE the cap — on a busy location the reply agent's
// "is one running for this person?" must not lose theirs to the slice.
export function listJobs(locationId, { limit = 25, contactId = null } = {}) {
  return [...jobs.values()]
    .filter((j) => j.locationId === locationId && (!contactId || j.contactId === contactId))
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    .slice(0, limit);
}

export function cancelJob(id) {
  const job = jobs.get(id);
  if (!job || (job.status !== "running" && job.status !== "queued")) return false;
  job.cancelRequested = true;
  return true;
}

// JSON-safe view for the polling route. `stopping` mirrors the sweep's — a
// cancel lands between stages, so the UI needs to say "finishing up" rather
// than pretend the job already stopped.
export function publicJob(job) {
  if (!job) return null;
  const { cancelRequested, _got, ...rest } = job;
  rest.stopping = Boolean(cancelRequested && (job.status === "running" || job.status === "queued"));
  return rest;
}

// The same run again: same contact, same house, same asking price. The address
// is the RESOLVED one when the first run got that far, so a retry doesn't pay
// to read the conversation twice. Whatever draft the first run left is handed
// over to be replaced, so History ends up with one record per attempt chain.
export function retryArgs(job) {
  return {
    contactId: job.contactId,
    message: job.message || "",
    address: job.address || job.suppliedAddress || "",
    askingPrice: job.askingPrice || job.suppliedAskingPrice || 0,
    dryRun: Boolean(job.dryRun),
    origin: job.origin,
    replaceOfferId: job.offerId || job.replaceOfferId || null,
    anyKind: Boolean(job.anyKind),
    retryOf: job.id,
  };
}

/* ---------- quiet runs (the backtest) ---------- */

// A backtest re-underwrites real houses with the buyer-view checks forced on
// and must leave no trace: no uw-* tag or note on a listing agent's contact,
// no draft, no event, no error row. Reads go through; every write is
// swallowed. The run itself is a fill run (no offer, no draft by design), so
// these only have to catch what a fill run still writes.
export function quietClient(client) {
  return {
    call: (path, opts = {}) => (String(opts?.method || "GET").toUpperCase() === "GET"
      ? client.call(path, opts)
      : Promise.resolve({ quiet: true })),
  };
}
const READ_METHOD = /^(get|list|count|find|search|load|read|has|all)/;
export function quietStore(store) {
  if (!store) return store;
  return new Proxy(store, {
    get(target, prop) {
      const v = target[prop];
      if (typeof v !== "function") return v;
      if (READ_METHOD.test(String(prop))) return v.bind(target);
      return async () => ({ id: null, quiet: true });
    },
  });
}

// What a person removed on the draft this run replaces: the checks keep it
// removed rather than putting it back on a retry.
async function declinedFromDraft(store, id) {
  if (!id || typeof store?.getOffer !== "function") return null;
  const prior = await store.getOffer(id).catch(() => null);
  return prior?.draft?.checks?.declined || prior?.snapshot?.checks?.declined || null;
}

// For tests: the registry is process-wide, so a suite that starts jobs needs a
// way back to a clean slate.
export function _resetJobs() {
  jobs.clear();
  lanes.clear();
}

/* ---------- spend guards ---------- */

const dayStartIso = (now = Date.now()) => {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
};

// How many auto-underwrites this location has started today.
//
// Counted from the STORE, not just the in-memory registry, so a broker that
// restarts (or crash-loops on a bad payload) can't hand a misconfigured GHL
// workflow a fresh budget every few minutes. Jobs still in flight, and jobs
// that failed before writing anything, are unioned in from memory by id.
export async function countToday({ store, locationId, now = Date.now() }) {
  const since = dayStartIso(now);
  const ids = new Set();
  // A skeleton bought nothing, so it isn't a run against the cap.
  const skeletons = new Set();
  for (const j of jobs.values()) {
    if (j.locationId !== locationId || String(j.startedAt) < since) continue;
    if (j.skeleton) skeletons.add(j.id); else ids.add(j.id);
  }
  const rows = await store.listOffers(locationId, { limit: 200, lean: true }).catch(() => []);
  for (const o of rows) {
    const uw = o?.autoUnderwrite;
    if (uw?.skeleton && uw.jobId) skeletons.add(uw.jobId);
    if (uw?.jobId && !uw.skeleton && !skeletons.has(uw.jobId) && String(uw.startedAt || o.createdAt || "") >= since) ids.add(uw.jobId);
  }
  return ids.size;
}

// Has this contact already had this address underwritten recently? A chatty
// agent following up on the same listing three times in an afternoon should
// cost one Apify run, not three.
// `ignoreId` is the draft a retry is about to replace — without it, a retry
// finds its own predecessor's draft and "reuses" the run it was asked to redo.
/**
 * findOfferOut({ store, locationId, contactId, address, ignoreId }) → offer | null
 *
 * A live offer on this address, for this agent, that has been SENT or whose
 * price is AGREED — whatever its age. The one thing an unattended run must
 * never do is put a second number on a house the agent already has ours on.
 */
// The same house as `address`, for this agent's own rows: the full key, or —
// with an agent to scope it — the street line give or take a directional or
// suffix ("12201 Champion Dr" is their "12201 Champion Dr SW, Olympia").
const onTheirHouse = (o, { contactId, key, address }) =>
  addressKey(o?.address || "") === key || Boolean(contactId && o?.contactId === contactId && oneAgentsHouse(o.address, address));

export async function findOfferOut({ store, locationId, contactId, address, ignoreId = null }) {
  const key = addressKey(address);
  if (!key) return null;
  const rows = await store.listOffers(locationId, { contactId, limit: 50, lean: true }).catch(() => []);
  for (const o of rows) {
    if (!o?.id || (ignoreId && o.id === ignoreId) || o.deal) continue;
    if (!onTheirHouse(o, { contactId, key, address })) continue;
    if (DEAD_STATUSES.has(offerStatusOf(o))) continue;
    const sent = (o.sends || []).some((s) => Object.values(s?.results || {}).some((r) => r?.ok));
    // Priced by income or by the acre, by hand (shared/underwrite-model.js):
    // flip math has nothing to add, sent or not.
    if (sent || priceAgreed(o) || pricedByHand(o)) return o;
  }
  return null;
}

// A number the machine already made for this agent's house is good for a week
// (2026-12-12: one house priced twice in two days for one agent, 4 comps and
// 39 photos read again, the same $458,750 both times, two live rows). Only a
// row with a number nobody has sent, and only for a run the conversation
// started: a person's run looks back a day, as before.
export const REUSE_PRICED_MS = 7 * 24 * 3600 * 1000;
export async function findRecent({ store, locationId, contactId, address, ignoreId = null, now = Date.now(), windowMs = 24 * 3600 * 1000, pricedMs = 0 }) {
  const key = addressKey(address);
  if (!key) return null;
  const rows = await store.listOffers(locationId, { contactId, limit: 25, lean: true }).catch(() => []);
  for (const o of rows) {
    // Not just our own runs: an offer built by hand counts too. Lisa Shilling
    // (2026-09-15) was sent a hand-priced 425,750 at 2:40pm; the queued run
    // landed at 3:33 and, seeing no auto-underwrite on that offer, made a
    // second one at 472,500 on the same house.
    if (!o?.id) continue;
    if (ignoreId && o.id === ignoreId) continue;
    if (!onTheirHouse(o, { contactId, key, address })) continue;
    const ts = Date.parse(o.createdAt || o.autoUnderwrite.startedAt || "");
    if (Number.isFinite(ts) && now - ts <= windowMs) return o;
    if (Number.isFinite(ts) && now - ts <= pricedMs && Number(o.cashAmount) > 0 && o.autoUnderwrite?.jobId && !DEAD_STATUSES.has(offerStatusOf(o))) return o;
  }
  return null;
}

/**
 * paperAlreadyOut(offers, { address, offerId }) → the offer that went out, or null
 *
 * Paper beats a first pass. Once a written offer on a house has gone to the
 * agent, a "rough number, not underwritten yet" text undercuts it — Lisa
 * Shilling got 473k floated an hour after the written 425,750 (2026-09-15).
 * `offerId` is the new offer, excluded from the search — unless it is itself
 * a signed deal (1538 NW 61st St, 2026-10-20: the deal's own row was floated).
 */
const LIVE_PAPER = new Set(["sent", "countered", "accepted", "realm_yes", "under_contract"]);
export function paperAlreadyOut(offers = [], { address = "", offerId = null } = {}) {
  const key = addressKey(address);
  if (!key) return null;
  return (offers || []).find((o) => o && addressKey(o.address || "") === key
    && (o.id === offerId
      ? Boolean(o.deal && o.deal.stage !== "fell_through")
      : (LIVE_PAPER.has(offerStatusOf(o)) || (Array.isArray(o.sends) && o.sends.length > 0)))) || null;
}

/* ---------- the waiting line (past the daily cap) ---------- */

// Durable, in job_cursors, so a redeploy doesn't forget who is waiting. One
// entry per contact per house; three days old and it's dropped — by then the
// conversation has moved on and a person should look.
export const QUEUE_CURSOR = "uwQueue";
export const QUEUE_MAX_DAYS = 3;

const queueKey = (i) => `${i.contactId}|${addressKey(i.address || "") || String(i.message || "").slice(0, 80)}`;

export async function enqueueUnderwrite({ store, locationId, contactId, message = "", address = "", now = Date.now() }) {
  const cur = await store.getJobCursor?.(locationId, QUEUE_CURSOR).catch(() => null);
  const items = Array.isArray(cur?.doc?.items) ? cur.doc.items : [];
  const item = { contactId, message: String(message || "").slice(0, 500), address: String(address || "").slice(0, 200), at: new Date(now).toISOString() };
  const at = items.findIndex((i) => queueKey(i) === queueKey(item));
  if (at < 0) items.push(item);
  await store.setJobCursor?.(locationId, QUEUE_CURSOR, { at: new Date(now).toISOString(), doc: { items } });
  return { position: (at < 0 ? items.length : at + 1), items: items.length };
}

/**
 * drainUnderwriteQueue({ store, locationId, saved, start, now }) → { started, left, dropped }
 *
 * Starts queued underwrites while the day's cap has room, oldest first.
 * `start(item)` is startUnderwrite with the route's deps, injected. A start
 * that hits the cap again stays in line; any other refusal or error drops it
 * (a missing key is not something waiting fixes).
 */
/**
 * underwriteDailyCap(saved) → number (Infinity = no cap)
 *
 * 0 means no cap (Matt, 2026-09-15: "increase the daily cap, dont put a cap"),
 * the way 0 means "any" for the outreach price and year filters. Blank or
 * missing keeps the default.
 */
export function underwriteDailyCap(saved = {}) {
  const raw = saved?.autoUnderwriteDailyCap;
  if (raw === 0 || raw === "0") return Infinity;
  const n = Number(raw);
  return n > 0 ? n : UW_DEFAULT_DAILY_CAP;
}

export async function drainUnderwriteQueue({ store, locationId, saved = {}, start, now = Date.now() }) {
  const cur = await store.getJobCursor?.(locationId, QUEUE_CURSOR).catch(() => null);
  const all = Array.isArray(cur?.doc?.items) ? cur.doc.items : [];
  if (!all.length || typeof start !== "function") return { started: 0, left: all.length, dropped: 0, droppedItems: [] };
  const fresh = all.filter((i) => now - Date.parse(i.at) <= QUEUE_MAX_DAYS * 86400000);
  // What left the line without running, and why — the router writes each one
  // down and puts it on Today. Until 2026-09-29 it was a console line.
  const droppedItems = all.filter((i) => !fresh.includes(i))
    .map((i) => ({ contactId: i.contactId, address: i.address || "", at: i.at, reason: `waited more than ${QUEUE_MAX_DAYS} days past the daily cap` }));
  let dropped = droppedItems.length;
  const cap = autoPricingOn(saved) ? underwriteDailyCap(saved) : Infinity;
  let room = cap === Infinity ? Infinity : cap - (await countToday({ store, locationId, now }));
  const left = [];
  let started = 0;
  // One start per agent per pass. Colin Foote, 2026-09-15: 811 NE 66th and
  // 15605 NE 1st sat in line behind the cap; when it lifted, the first
  // started and the second — asked a second later, while that run was still
  // in flight — came back `deduped` (startUnderwrite's per-contact guard),
  // was counted as started, and left the queue without ever running. His
  // Bellevue flip was never priced until someone opened the offer page the
  // next day. A second house from the same agent waits for the next tick,
  // and a deduped answer stays in line rather than counting as a start.
  const startedFor = new Set();
  for (const item of fresh) {
    if (room <= 0 || startedFor.has(item.contactId)) { left.push(item); continue; }
    try {
      const r = await start(item);
      if (r?.skipped && /daily cap/.test(r.skipped)) { left.push(item); room = 0; continue; }
      if (r?.skipped === ALREADY_LISTED) continue;
      if (r?.skipped) { dropped++; droppedItems.push({ contactId: item.contactId, address: item.address || "", at: item.at, reason: String(r.skipped).slice(0, 160) }); continue; }
      if (r?.deduped) { left.push(item); continue; }
      started++; room--; startedFor.add(item.contactId);
    } catch (e) {
      dropped++;
      droppedItems.push({ contactId: item.contactId, address: item.address || "", at: item.at, reason: `failed to start: ${String(e?.message || e).slice(0, 120)}` });
    }
  }
  if (started || dropped || left.length !== all.length) {
    await store.setJobCursor?.(locationId, QUEUE_CURSOR, { at: new Date(now).toISOString(), doc: { items: left } });
  }
  return { started, left: left.length, dropped, droppedItems };
}

/* ---------- stage 1: what did the agent actually say? ---------- */

const EXTRACT_SYSTEM =
  "You read inbound text messages sent to a real-estate wholesaler by listing agents, and pull out the one " +
  "property the agent wants an offer on. Rules: " +
  "Return the full street address including city and state when they are recoverable — from the message itself, " +
  "or from earlier messages in the thread when the newest message is a follow-up (\"what about that one?\"). " +
  "Write it as \"street, city, ST ZIP\" with the commas in place, even when the agent didn't use any: the comma " +
  "before the city is what tells everything downstream where the street name ends. " +
  "Return an empty address rather than a guess: a wrong address underwrites a different house and nobody catches it. " +
  "confidence is 'high' only when the street number, street name and city are all explicit somewhere in the thread, " +
  "and the newest message is unambiguously about that property. Use 'medium' when you had to infer which property " +
  "from context, 'low' when you are stitching together fragments. " +
  "askingPrice is the list price in whole dollars if the agent states one ('asking 525k' -> 525000); 0 otherwise — " +
  "do NOT treat an offer amount, a price cut, or a range as the asking price. " +
  "note is one sentence saying what you keyed on.";

const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["address", "askingPrice", "confidence", "note"],
  properties: {
    address: { type: "string", description: "Full street address, or empty string if not recoverable" },
    askingPrice: { type: "integer", description: "List price in whole dollars, 0 when not stated" },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    note: { type: "string", description: "One sentence on what you keyed on" },
  },
};

export const EXTRACT_MODEL = "claude-sonnet-5";
export async function extractRequest({ message, transcript, aiApiKey }) {
  const client = new Anthropic({ apiKey: aiApiKey, timeout: 120_000 });
  const text =
    `NEWEST INBOUND MESSAGE (this is the one to act on):\n"${String(message || "").slice(0, 2000)}"\n\n` +
    (transcript
      ? `EARLIER THREAD (US = our team, THEM = the agent) — context only:\n${String(transcript).slice(-12000)}\n\n`
      : "") +
    "Which property does the agent want an offer on?";

  let response;
  try {
    // Reading an address and a price out of a text is extraction, not
    // judgment: Sonnet at low effort, a fraction of what Opus at the default
    // (high) cost for the same four fields (2026-09-25).
    response = await client.messages.create({
      model: EXTRACT_MODEL,
      max_tokens: 4000,
      thinking: { type: "adaptive" },
      system: EXTRACT_SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema: EXTRACT_SCHEMA } },
      messages: [{ role: "user", content: [{ type: "text", text }] }],
    });
    meterAi("address_extraction", response, { model: EXTRACT_MODEL });
  } catch (e) {
    throw anthropicErrorToHttp(e);
  }
  if (response.stop_reason === "max_tokens") {
    throw Object.assign(new Error("address extraction was truncated"), { http: 502 });
  }
  if (response.stop_reason === "refusal") {
    throw Object.assign(new Error("address extraction was declined"), { http: 502 });
  }
  const raw = response.content.find((b) => b.type === "text")?.text || "{}";
  const parsed = JSON.parse(raw);
  return {
    address: String(parsed.address || "").trim(),
    askingPrice: Math.max(0, Number(parsed.askingPrice) || 0),
    confidence: parsed.confidence || "low",
    note: String(parsed.note || "").slice(0, 300),
  };
}

/* ---------- stage 2: the comps that are actually nearby ---------- */

// Score every comp against the subject, backfill any missing distance from the
// coordinates, and keep only what is genuinely inside the radius.
//
// A comp whose distance can't be established is DROPPED, not kept. Everywhere
// else in this codebase an unknown datum is forgiving — the match scorecard
// abstains, the sqft filter keeps the comp — because a human is looking at the
// list. Here nobody is, and "within half a mile" has to mean it.
export function nearbyComps({ compsData, subjectFacts, subjectAddress = "", radiusMiles = UW_RADIUS_MILES, barriers = null, eraGivesWay = false }) {
  const origin = compsData?.subject?.lat != null ? compsData.subject : null;
  // The subject's own prior sale is not a comp for the subject.
  //
  // If the house changed hands inside the comp window it comes back in its own
  // sold search, at distance zero, and — because it is by definition a perfect
  // match on every criterion — sorts straight to the top and anchors the ARV on
  // the very transaction we are trying to value independently of. Caught on a
  // live run, where it was the highest $/sqft "renovated" comp in the set.
  const selfKey = addressKey(subjectAddress);
  const isSelf = (c) =>
    (selfKey && addressKey(c.address || "") === selfKey) ||
    (c.distance != null && c.distance < 0.01);   // ~50 ft: same parcel, different string
  // The era band is the pool's only gate applied here: beds, baths and size
  // were the pull's own bands, and year built only exists once the ring has
  // been enriched. Everything else is ranking, not filtering.
  const era = { bedsTol: Infinity, bathsTol: Infinity, sqftPct: Infinity, yearTol: UW_POOL_YEAR_TOLERANCE };
  // Location before age (2026-10-06): when a ring can't carry an ARV inside
  // the era band, the houses on the subject's side of the main roads come in
  // anyway, still scored down for their age, before the search widens. On
  // 2325 48th Ave SW the band dropped every 2005–2014 sale within 0.4 mi and
  // the run went a mile out for its evidence.
  const keep = (c) => inPool(subjectFacts, c, era).ok || (eraGivesWay && !isAcross(c));
  // Which side of the main roads each comp is on (shared/same-side.js) —
  // measured from the house, read by similarity. No map, no `side`.
  const sideFrom = origin || (subjectFacts?.lat != null ? subjectFacts : null);
  return markSides({ subject: sideFrom, comps: compsData?.comps || [], context: barriers })
    .map((c) => {
      const miles = c.distance == null && origin ? milesBetween(origin, c) : c.distance;
      const withDist = miles == null ? c : { ...c, distance: Math.round(miles * 100) / 100 };
      return { ...withDist, match: scoreComp(subjectFacts, withDist), similarity: similarity(subjectFacts, withDist, { radiusMiles }) };
    })
    .filter((c) => c.distance != null && c.distance <= radiusMiles)
    .filter((c) => !isSelf(c) && !newBuild(c))
    .filter(keep)
    .sort(compareByMatch);
}

/**
 * gradeByPriceProxy(nearby) → { grades, rehabbed, proxy }
 *
 * The price stand-in for "renovated", as one step so the radius ladder can ask
 * "would this ring carry an ARV?" with exactly the logic the run then uses.
 *
 * Two questions, two pools — this is the part worth understanding.
 *
 *   "Where is the top of the local $/sqft distribution?" needs BREADTH.
 *   Ranking is scale-free once you divide by floor area, so a 4-bed two doors
 *   down tells you plenty about what a renovated house fetches here.
 *
 *   "Which comps carry the ARV?" needs TIGHTNESS — the closest matches to this
 *   specific house.
 *
 * Running both off one tight set was the bug: tight enough to defend an ARV is
 * too tight to have a distribution, and the proxy just refused. So the wide
 * pool establishes the renovated tier, and the ARV then takes the best-MATCHING
 * comps from inside that tier — compareByMatch already scores beds, baths,
 * size, era and distance, so the tightening is done by the scorecard rather
 * than by another set of hand-tuned bands.
 */
export function gradeByPriceProxy(nearby = [], { subjectSqft = 0 } = {}) {
  // `nearby` arrives most-similar first (nearbyComps). The proxy judges only
  // the closest UW_SIMILAR_CANDIDATES matches, and the top UW_PROXY_SHARE of
  // those by $/sqft is the renovated evidence — similar first, then price,
  // which is the reverse of what let the priciest house in the ring set the
  // ARV (see the dials).
  // The house's own side of the main roads first (shared/same-side.js): a
  // comp across one comes in only while this side is short of the
  // PRICE_PROXY_MIN_POOL the proxy needs. Without this the proxy's $/sqft
  // tier is exactly where across-the-road new builds win (2325 48th Ave SW).
  const { picked, acrossUsed, sameSide } = sameSideFirst(nearby, { min: PRICE_PROXY_MIN_POOL });
  const candidates = picked.slice(0, UW_SIMILAR_CANDIDATES);
  const acrossLeft = nearby.filter(isAcross).length - acrossUsed;
  const tier = Math.max(UW_MAX_ARV_COMPS, Math.round(candidates.length * UW_PROXY_SHARE));
  // The comps' own listings first (2026-11-04, shared/comp-match.js remodelSignal): a sale whose
  // listing said "fully remodeled" is a finished house and one that said "fixer" is not, whatever
  // its $/sqft. With three of the most similar saying remodeled, they carry it and the price
  // guess isn't needed; otherwise the guess judges the rest, never a comp its listing calls dated.
  const saysRenovated = new Set(candidates.filter((c) => c.remodel === "renovated").map((c) => c.id));
  const saysDated = new Set(candidates.filter((c) => c.remodel === "dated").map((c) => c.id));
  const byListing = (c) => (saysRenovated.has(c.id) ? { ...c, condition: "renovated", conditionSource: "listing" } : c);
  const pool = candidates.filter((c) => !saysDated.has(c.id));
  let proxy;
  if (saysRenovated.size >= UW_MIN_REHABBED_COMPS) {
    proxy = { comps: candidates.map(byListing), applied: true, pool: candidates.length, listing: saysRenovated.size,
      reason: `${saysRenovated.size} of the ${candidates.length} most similar comps say remodeled in their own listings` };
  } else {
    const byPrice = markRenovatedByPrice(pool, { take: tier });
    proxy = { ...byPrice, comps: byPrice.comps.map(byListing), listing: saysRenovated.size,
      reason: `${byPrice.reason}${saysRenovated.size ? `, plus ${saysRenovated.size} whose listings say remodeled` : ""}${saysDated.size ? `, ${saysDated.size} left out as dated by their listings` : ""}` };
    if (!byPrice.applied && saysRenovated.size) proxy.applied = false;
  }
  // The gut check. Too few priced sales for a real top tier (under
  // PRICE_PROXY_MIN_POOL) but at least UW_GUT_CHECK_MIN_COMPS: take the best
  // few by $/sqft as the renovated set and say so. Matt chose this on
  // 2026-09-14 — a rough number he can respond with beats a hold on a house
  // with three sales nearby. The gate asks for fewer comps when this fired,
  // and the ARV basis leads with "gut check".
  const priced = pool.filter((c) => Number(c.price) > 0).length;
  if (!proxy.applied && priced >= UW_GUT_CHECK_MIN_COMPS) {
    const take = Math.min(UW_MIN_REHABBED_COMPS, priced);
    const rough = markRenovatedByPrice(pool, { take, minPool: UW_GUT_CHECK_MIN_COMPS });
    proxy = { ...rough, comps: rough.comps.map(byListing), gutCheck: true, reason: `gut check: only ${priced} priced comps, top ${take} by $/sqft taken as renovated` };
  }
  const markedRenovated = proxy.comps.filter((c) => ARV_CONDITIONS.has(c.condition));
  // Size-fit first. The pool admits comps ±30% off the subject so the $/sqft
  // tier has breadth, but the ARV gate refuses more than one comp over ±25%
  // (deriveArv's SIZE_TOLERANCE_PCT). Picking purely by match score let two
  // 0.7× houses carry the ARV on 10412 SE 219th St and the run held, when two
  // close-sized renovated comps were right there. So: comps within tolerance
  // carry it whenever there are enough of them; off-size ones only top the set
  // up to the minimum the gate asks for — which keeps them to one or fewer
  // whenever the tier has the evidence to allow it.
  const sqft = Number(subjectSqft) || 0;
  const fits = (c) => !(sqft > 0) || !(Number(c.sqft) > 0) || Math.abs(Number(c.sqft) - sqft) / sqft <= SIZE_TOLERANCE_PCT / 100;
  const ranked = [...markedRenovated].sort((a, b) => Number(isAcross(a)) - Number(isAcross(b)) || compareByMatch(a, b));
  const inSize = ranked.filter(fits);
  const offSize = ranked.filter((c) => !fits(c));
  const need = proxy.gutCheck ? UW_GUT_CHECK_MIN_COMPS : UW_MIN_REHABBED_COMPS;
  const rehabbed = (inSize.length >= need ? inSize : [...inSize, ...offSize.slice(0, need - inSize.length)])
    .slice(0, UW_MAX_ARV_COMPS);
  // Record the grade for EVERY comp the proxy judged, not just the handful
  // that went on to carry the ARV. The tier is usually wider than
  // UW_MAX_ARV_COMPS, so saving only the survivors threw away the verdict on
  // the rest: they came back to the board as "cond?", indistinguishable from
  // comps nothing had ever looked at. Tick one and it would join the ARV
  // ungraded, quietly changing which pool deriveArv values off.
  //
  // Comps OUTSIDE the tier still get nothing, deliberately — being in the
  // bottom two thirds of a $/sqft spread is not evidence that a house is
  // dated, and claiming it would be inventing a fact.
  const grades = Object.fromEntries(
    markedRenovated.map((c) => [c.id, {
      condition: c.condition, confidence: c.conditionSource === "listing" ? "high" : "medium",
      source: c.conditionSource === "listing" ? "listing" : "price", note: proxy.reason,
    }])
  );
  if (nearby.length > candidates.length) {
    proxy = { ...proxy, reason: `most similar ${candidates.length} of ${nearby.length}: ${proxy.reason}` };
  }
  const sides = nearby.some((c) => c.side) ? { sameSide, acrossUsed, acrossLeft } : null;
  return { grades, rehabbed, proxy, sides };
}

/* ---------- the gates ---------- */

// Worded as the map hold is, so the triage asks the agent to confirm the
// address (shared/held-underwrites.js ADDRESS_HOLD) and no rough number or
// rescue prices past it (ROUGH_NEVER).
export const NO_HOUSE_RECORD = "that address didn't resolve to a property record — the map placed it, " +
  "but there's no size, beds, baths or year built for a house there; check the house number with the agent";

// Anything at all about the house itself, beyond where the map put it.
export function knowsTheHouse(subject) {
  const has = (v) => v != null && v !== "" && !(typeof v === "number" && !(v > 0));
  return Boolean(subject) && ["sqft", "beds", "baths", "yearBuilt", "homeType", "lotSqft"].some((k) => has(subject[k]));
}

/**
 * Everything that has to be true before an unattended run is allowed to
 * publish an offer. Pure — this is the function to read (and to test) if you
 * want to know what the automation will and won't do on its own.
 *
 * Returns { ok, held: [reason] }. `held` is written verbatim into the GHL note,
 * so each reason has to read like something a person would say.
 */
export function evaluateGates({
  extraction, subject, rehabbedComps = [], arv, photosAnalyzed = 0, scan, repairs = 0, proxy = null,
  geocode = null, compsPool = null, compsRadiusMiles = UW_RADIUS_MILES, describedWork = false, gut = null,
}) {
  const held = [];
  // `data`: the holds that say the read itself is wrong (the house, its size, where it is, a scope
  // or a structure the photos flag), as opposed to too few comps. The offer engine's grade answers
  // the comps; it can't answer these, so engine mode never sends past one (2026-11-04).
  const data = [];
  const dataHold = (why) => { held.push(why); data.push(why); };

  if (!extraction?.address) {
    dataHold("no property address in the message");
  } else if (extraction.confidence !== "high") {
    dataHold(`the address was read with ${extraction.confidence} confidence — "${extraction.address}"`);
  }

  if (!subject || subject.lat == null) {
    dataHold("that address didn't resolve to a property record");
  }
  // The map places an address whether or not a house stands there. On
  // 2026-10-16 an agent texted a Shoreline house number the county has no
  // record of; it placed mid-block, Zillow came back with nothing at all
  // about the house, and a rough pass priced it on the comps' size. Nothing
  // known about the house is a wrong address until someone checks it.
  else if (!knowsTheHouse(subject)) {
    dataHold(NO_HOUSE_RECORD);
  }
  // Without the subject's floor area, two things quietly go wrong at once: the
  // comp search runs with no size filter, and deriveArv falls back to a plain
  // median with no size adjustment. Seen live — a run pulled comps spanning
  // 730 to 2,690 sqft and produced a confident ARV from them. Neither failure
  // announces itself, so this gate does.
  else if (!(Number(subject.sqft) > 0)) {
    dataHold("the subject's square footage is unknown — comps can't be size-matched and the ARV can't be size-adjusted");
  }

  // The geocoder answers even when all it could find was a ZIP code or a town,
  // and says which. Everything downstream — the comp radius, the ARV, the
  // offer — is measured from that point, so a centroid is a review, not a
  // publish. Its own gate rather than part of the chain above: an address
  // nobody could pin usually has an unknown floor area too, and a reviewer
  // should be told both.
  if (geocode && precisionRank(geocode.precision) < PRECISION.street) {
    dataHold(
      `"${extraction.address}" could only be placed at the centre of its ` +
      `${geocode.precision === "zip" ? "ZIP code" : "city"} — the comp search is centred on a guess`
    );
  }

  // When the price proxy declined, say THAT rather than "0 renovated comps".
  // The two look identical from the outside and have completely different
  // fixes: one wants a wider net, the other wants someone to look at photos.
  const compsBefore = held.length;
  if (proxy && !proxy.applied) {
    held.push(`${proxy.reason} — not enough nearby sales to tell renovated from tired by price`);
  } else {
    const n = rehabbedComps.length;
    const need = proxy?.gutCheck ? UW_GUT_CHECK_MIN_COMPS : UW_MIN_REHABBED_COMPS;
    if (n < need) {
      held.push(
        `only ${n} renovated/updated comp${n === 1 ? "" : "s"} within ${compsRadiusMiles} mi — ${need} required`
      );
    }
  }

  // Whichever of those two fired, "0 comps" has three completely different
  // causes and the note read identically for all of them: the search was
  // centred on the wrong place, nothing sold near the right one, or plenty did
  // and our own bed/bath/size bands cut every one. The pull already counts what
  // the box held before filtering — say it, so the next question is answerable
  // without paying for another run.
  if (held.length > compsBefore && compsPool && compsPool.pulled != null) {
    held.push(compsPoolReason(compsPool));
  }

  if (!arv) {
    held.push("no ARV could be derived from the comps");
  } else {
    // deriveArv falls back to every comp when it can't find two graded ones.
    // That fallback is right for a human who can see what it did; unattended
    // it is exactly the silent downgrade this whole feature must not make.
    if (!arv.graded) held.push("the ARV fell back to ungraded comps");
    if ((arv.oversized || []).length > 1) {
      held.push(`${arv.oversized.length} of the comps are more than ±25% off the subject's size`);
    }
  }

  // The agent describing the work ("new roof, kitchen and baths, flooring")
  // is half a scope already, so a thinner photo set still carries it.
  const minPhotos = describedWork ? UW_MIN_PHOTOS_DESCRIBED : UW_MIN_SUBJECT_PHOTOS;
  if (!(photosAnalyzed >= minPhotos)) {
    held.push(`only ${photosAnalyzed || 0} listing photo${photosAnalyzed === 1 ? "" : "s"} to scan — ${minPhotos} required for a scope of work`);
  }

  // Scaled for size past 2,500 sqft (heavyCeiling), so a big house isn't held
  // to a small one's ceiling. The slack still applies on top.
  const band = rehabBand(subject?.sqft || 0);
  // A gut (shared/rehab-catalog.js gutSignal) is held to the gut tier instead.
  const heavyTop = Math.max(heavyCeiling(subject?.sqft || 0), gut ? gutRehab(subject?.sqft || 0) : 0);
  if (band && repairs > heavyTop * UW_REPAIRS_BAND_SLACK) {
    const sized = heavyTop !== band.heavy[1] ? ` scaled to ${Number(subject.sqft).toLocaleString("en-US")} sqft` : "";
    dataHold(`the scope totals ${fmtMoney(repairs)}, past the heavy band for ${band.label}${sized} (${fmtMoney(heavyTop)})`);
  }

  const foundation = (scan?.areas || []).find((a) => a.area === "foundation_structure");
  if (foundation?.grade === "poor") {
    dataHold("the photo scan flagged a possible foundation or structural problem");
  }

  return { ok: held.length === 0, held, data };
}

/**
 * agentNumbersRescue({ held, theirArv, theirRehab, ourArv, repairs, listPrice, sqft })
 *   → { value, fix, capped, basis } | null
 *
 * On 2026-09-14 twelve of nineteen underwrites held, most on numbers we
 * couldn't make — zero priced comps in Shoreline, a $3M-reno HOA house, a scope
 * past the band — while the agent had already told us what it's worth and what
 * it needs. Those agents were promised a number and got nothing.
 *
 * When EVERY hold is one the agent's numbers answer, price on theirs, bounded:
 *   comps / ARV / size holds  → their value, capped at 125% of the list price
 *                               (no list price, no rescue — nothing to cap to)
 *   repair band / photo holds → their repairs, but never cutting our own
 *                               scope by more than a quarter, and still inside
 *                               the band
 * Anything else — an unsure address, a ZIP centroid, a structural flag — still
 * holds. The offer this makes is marked `agent_numbers`: it floats as a rough
 * number off their figures, and the paper never sends itself. Pure.
 */
// The buyer-view checks reach the rescue too (2026-10-02): an agent's value
// is still held to what similar houses list for today (`ceiling`), still
// takes the street cut (`cutPct`, negative), and the repairs never land under
// the scope the checks completed (`repairFloor`). All optional; absent means
// the checks didn't run.
export function agentNumbersRescue({
  held = [], theirArv = 0, theirRehab = 0, ourArv = 0, repairs = 0, listPrice = 0, sqft = 0,
  ceiling = 0, cutPct = 0, repairFloor = 0,
} = {}) {
  if (!held.length || !(theirArv > 0 || theirRehab > 0)) return null;
  // The patterns live with the triage (shared/held-underwrites.js) so the
  // nightly sweep asks the agent for exactly what this rescue can use.
  const VALUE = VALUE_HOLD;
  const WORK = WORK_HOLD;
  let needValue = false;
  let needRepairs = false;
  for (const h of held) {
    if (VALUE.test(h)) needValue = true;
    else if (WORK.test(h)) needRepairs = true;
    else return null;
  }
  let value = Math.round(Number(ourArv) || 0);
  let capped = false;
  if (needValue) {
    if (!(theirArv > 0) || !(listPrice > 0)) return null;
    const cap = Math.round(listPrice * UW_AGENT_ARV_MAX_OF_LIST);
    capped = theirArv > cap;
    value = Math.min(Math.round(theirArv), cap);
  }
  let listings = false;
  let streetCut = false;
  if (needValue) {
    if (Number(ceiling) > 0 && value > ceiling) { value = Math.round(ceiling); listings = true; }
    if (Number(cutPct) < 0) { value = Math.round(value * (1 + Number(cutPct) / 100) / 1000) * 1000; streetCut = true; }
  }
  if (!(value > 0)) return null;
  let fix = Math.round(Number(repairs) || 0);
  if (needRepairs) {
    if (!(theirRehab > 0)) return null;
    fix = Math.max(Math.round(theirRehab), Math.round(fix * (1 - UW_AGENT_REPAIR_CUT)), Math.round(Number(repairFloor) || 0));
    if (sqft > 0 && fix > heavyCeiling(sqft) * UW_REPAIRS_BAND_SLACK) return null;
  } else if (theirRehab > 0 && !(fix > 0)) {
    fix = Math.round(theirRehab);
  }
  const k = (n) => `${Math.round(n / 1000)}k`;
  const used = [
    needValue ? `their ${k(value)} value${capped ? " (held near the list price)" : ""}${listings ? " (held to today's listings)" : ""}${streetCut ? " (less the street)" : ""}` : "",
    needRepairs ? `their ${k(theirRehab)} repairs` : "",
  ].filter(Boolean).join(" and ");
  return { value, fix, capped, basis: `priced on the agent's numbers — ${used} — because ${String(held[0]).split(" — ")[0]}` };
}

/**
 * theirNumbersBound({ arv, repairs, theirArv, theirRehab })
 *   → { arv, repairs, arvLowered, repairsRaised }
 *
 * What the agent told us only ever lowers our number. A house an agent
 * brought us in Shoreline (2026-10-16): he said 650–680K fixed up and
 * 80–100K of work; our comps read 842K and a light 70K, and we floated
 * 531.5K — about 150K over what his own figures leave. The rescue above
 * prices on their value only with a list price to cap it to, and a house
 * an agent brings rarely has one. A cap is only needed for a value ABOVE
 * ours, so a value under ours is taken as it stands, and a repair figure
 * over ours is budgeted. Higher values and lower repairs change nothing
 * here. Pure.
 */
export function theirNumbersBound({ arv = 0, repairs = 0, theirArv = 0, theirRehab = 0 } = {}) {
  const ours = Math.round(Number(arv) || 0);
  const fix = Math.round(Number(repairs) || 0);
  const value = Math.round(Number(theirArv) || 0);
  const work = Math.round(Number(theirRehab) || 0);
  const arvLowered = ours > 0 && value > 0 && value < ours;
  const repairsRaised = work > fix;
  return { arv: arvLowered ? value : ours, repairs: repairsRaised ? work : fix, arvLowered, repairsRaised };
}

/* ---------- a rough number instead of a hold (2026-10-08) ---------- */

// The bot tells an agent "I'll get you a number", the run holds on something
// only WE are missing — the square footage, a thin photo set, thin comps, a
// scope past the band — and the agent hears nothing until the nightly sweep
// retires the house. Matt (2026-10-08): price a rough first pass instead,
// float it as a range that says it's rough, ask for their read, and let
// their numbers re-run it.
//
// What only a person can settle still holds: no address, an address read
// with less than high confidence, a ZIP or city centroid, no property record,
// no ARV at all. Kind and rural holds never reach this (they stop the run
// before the comps). On by default: it sends nothing by itself — the float
// is still the realm check's own switches and gates.
export const roughNumbersOn = (saved) => saved?.roughNumbers?.enabled !== false;

// A hold the rough number may go past. Everything else is a real hold.
const ROUGH_NEVER = /no ARV|address was read with|could only be placed at the centre|couldn't locate|didn't resolve to a property record|no property address|^dry run|AUTO_UNDERWRITE_ENABLED|^stopped early/i;
const PHOTO_HOLD = /listing photos? to scan/i;
export function roughable(reason = "") {
  const s = String(reason || "");
  if (ROUGH_NEVER.test(s)) return false;
  return VALUE_HOLD.test(s) || WORK_HOLD.test(s) || STRUCTURAL_HOLD.test(s);
}

// What the work probably is, from what the agent said and the listing's
// words, else from how far under the ARV it's listed. Unknown is medium.
const HEAVY_WORDS = /\bgut\b|full (remodel|rehab|renovation)|down to the studs|tear ?down|fire|smoke damage|foundation|structural|\bmold\b|everything|major|heavy|uninhabitable|condemned|hoard/i;
const LIGHT_WORDS = /cosmetic|paint|carpet|light (work|rehab|updates?)|minor|just (needs|dated)|lipstick|refresh/i;
export function roughTier({ said = "", listPrice = 0, arv = 0 } = {}) {
  const t = String(said || "");
  if (gutSignal({ said: t })) return "gut";
  if (HEAVY_WORDS.test(t)) return "heavy";
  if (LIGHT_WORDS.test(t)) return "light";
  const list = Number(listPrice) || 0;
  const value = Number(arv) || 0;
  if (list > 0 && value > 0) {
    const r = list / value;
    if (r <= 0.6) return "heavy";
    if (r <= 0.8) return "medium";
    return "light";
  }
  return "medium";
}

// The top of the tier's band for the house size (the heavy top scales past
// 2,500 sqft, as the gate's does). Rough means budget high, not low.
export function tierRepairs(sqft, tier = "medium") {
  const band = rehabBand(sqft);
  if (!band) return 0;
  if (tier === "gut") return gutRehab(sqft);
  if (tier === "heavy") return heavyCeiling(sqft);
  return (band[tier] || band.medium)[1];
}

// The subject's size when nobody had it: the middle of the comps' sizes.
export function medianSqft(comps = []) {
  const xs = (comps || []).map((c) => Number(c?.sqft) || 0).filter((v) => v > 0).sort((a, b) => a - b);
  if (!xs.length) return 0;
  const m = xs.length >> 1;
  return Math.round(xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2);
}

/**
 * roughNumber({ held, arv, sqft, repairs, said, listPrice }) → { fix, tier, repairsSource, reasons } | null
 *
 * Every hold one the rough number may go past, an ARV, and a size: the
 * repairs to price on. A thin photo set (or none scanned) budgets the top of
 * the condition tier, never under what the scan did find; otherwise the scope
 * as scanned, uncapped. Pure.
 */
export function roughNumber({ held = [], arv = 0, sqft = 0, repairs = 0, said = "", listPrice = 0 } = {}) {
  if (!held.length || !(Number(arv) > 0) || !(Number(sqft) > 0)) return null;
  if (!held.every(roughable)) return null;
  let fix = Math.round(Number(repairs) || 0);
  let tier = null;
  let repairsSource = "scan";
  if (held.some((h) => PHOTO_HOLD.test(String(h))) || !(fix > 0)) {
    tier = roughTier({ said, listPrice, arv });
    fix = Math.max(fix, tierRepairs(sqft, tier));
    repairsSource = "tier";
  } else if (gutSignal({ said }) && fix < gutRehab(sqft)) {
    // A scope off the photos, on a house they call a teardown: the gut tier.
    tier = "gut";
    fix = gutRehab(sqft);
    repairsSource = "tier";
  }
  if (!(fix > 0)) return null;
  return { fix, tier, repairsSource, reasons: [...held] };
}

/**
 * Why the comps came up short, in the terms of whoever has to fix it. Pure.
 *
 * "0 comps" has three unrelated causes and they used to read identically:
 *
 *   the scrape returned nothing   → an empty box, or a search that didn't work
 *   it returned rows we can't read → Zillow changed shape; a code fix
 *   it returned usable rows we cut → the bands, or the radius
 *
 * `rows` is null for the county-record source, which has no scrape to count,
 * so that path keeps the wording it always had.
 */
export function compsPoolReason({ rows = null, pulled = 0, kept = 0, radiusMiles = UW_RADIUS_MILES } = {}) {
  const radius = `${radiusMiles} mi`;
  if (pulled > 0) {
    return `${pulled} sold home${pulled === 1 ? "" : "s"} in the search box, ` +
      `${kept ?? 0} of them inside ${radius} and within the bed/bath/size bands`;
  }
  if (rows == null) return `nothing sold within ${radius} of that point in the last 12 months`;
  if (rows === 0) {
    return `the Zillow sold search returned nothing at all for that box — either nothing sold ` +
      `within ${radius} in the last 12 months, or the search itself didn't run`;
  }
  return `Zillow returned ${rows} sold row${rows === 1 ? "" : "s"} for that box and not one carried a ` +
    `usable price and position — that is a scrape problem, not a quiet neighbourhood`;
}

/**
 * Which address the run works from, given what was typed and what the
 * geocoder made of it. Pure.
 *
 * Adopts the geocoder's canonical form only when it actually resolved to a
 * street or a parcel — a ZIP centroid has no address to canonicalise to — and
 * only when it says something the typed one didn't. `typedAddress` is empty
 * when nothing changed, so nothing downstream reports a rewrite that never
 * happened.
 */
export function addressToWorkFrom(typed, geo) {
  const same = { address: typed, typedAddress: "" };
  if (!atLeast(geo, "street") || !geo.matched) return same;
  if (addressKey(geo.matched) === addressKey(typed)) return same;
  // Never a label that drops or changes the house number the agent typed (audit 2026-11-09): a
  // street-only fix, or the house next door, is somewhere else on the street, not this house.
  const typedNo = String(parseUsAddress(typed).houseNo || "").toLowerCase();
  if (typedNo && String(parseUsAddress(geo.matched).houseNo || "").toLowerCase() !== typedNo) return same;
  return { address: geo.matched, typedAddress: typed };
}

/* ---------- the Subject Property field ---------- */

// One resolver, so a run that creates the field can't file it somewhere the
// import wouldn't have.
const subjectPropertyFieldId = (client, locationId) =>
  findOrCreateCustomFieldByKey(
    client, locationId,
    SUBJECT_PROPERTY_FIELD.key, SUBJECT_PROPERTY_FIELD.name, SUBJECT_PROPERTY_FIELD.dataType,
    { siblingKey: SUBJECT_PROPERTY_FIELD.folderSibling }
  );

/**
 * addressSourceFor({ linked, suppliedAddress, refereed }) → "link" | "thread" | "standing"
 *
 * Pure. Which answer the run works from. A listing link in the message is the
 * newest thing the agent sent and names the house outright, so the thread
 * referee never overrules it — not even when the link agrees with the
 * workflow. On 2026-09-29 an agent texted a Zillow link to 835 SW 355th
 * Ct, the workflow said the same house, and the referee (reading an older
 * mention of 8228 24th St Ct W in the thread) sent the run to Tacoma instead.
 */
export function addressSourceFor({ linked = null, suppliedAddress = "", refereed = null } = {}) {
  if (linked && addressKey(linked.address) !== addressKey(suppliedAddress)) return "link";
  if (linked) return "standing";
  // A house with its number is never traded for a street without one: the
  // thread calling 438 NE 9th St "9th Street" is the same house said loosely,
  // not a newer one (2026-10-28: the run priced "9th Street, Bend, OR" — some
  // house on 9th — and wrote that on the offer).
  if (refereed?.moved && parseUsAddress(suppliedAddress).houseNo && !parseUsAddress(refereed.address).houseNo) return "standing";
  if (refereed?.moved) return "thread";
  return "standing";
}

/**
 * refereeAddress({ standing, recent, transcript }) → { address, moved } | null
 *
 * Pure. `standing` is the address a field or workflow handed us; `recent`
 * is every address the record has seen this agent raise; `transcript` is
 * the newest slice of the thread. The candidate mentioned LAST in the
 * thread is the answer. `moved` is true when that is a different property
 * from the standing one — the case where trusting the field would have
 * underwritten the wrong house. No candidate in the thread → null, and the
 * caller keeps the standing answer.
 */
export function refereeAddress({ standing = "", recent = [], transcript = "" } = {}) {
  const pick = mostRecentlyMentioned(transcript, [standing, ...recent].filter(Boolean));
  if (!pick) return null;
  return { address: pick.address, moved: Boolean(standing) && addressKey(pick.address) !== addressKey(standing) };
}

// The contact's current Subject Property, off a contact record we already have.
// Needs the field's id, which is created on demand like every other app field.
async function readSubjectProperty(client, locationId, contact, { store = null, contactId = "" } = {}) {
  // The record first: the aim the app filed outranks the GHL field, which
  // is a copy of it (and can lag a write, or drift by key).
  if (store?.getContactProfile && contactId) {
    try {
      const aim = currentFacts((await store.getContactProfile(locationId, contactId))?.facts || {}).subject_property;
      if (aim) return String(aim).trim();
    } catch { /* fall through to the field */ }
  }
  if (!contact) return "";
  try {
    const id = await subjectPropertyFieldId(client, locationId);
    return String((contact.customFields || []).find((f) => f.id === id)?.value ?? "").trim();
  } catch {
    return "";   // the field not existing yet is not an error, it's day one
  }
}

// Point Subject Property at what this run actually underwrote.
//
// Closes the loop: an agent who raises a new address in conversation gets the
// field updated by the run itself, so the NEXT trigger — and anyone reading the
// contact in GHL — sees the house we're actually working. Non-fatal; a run is
// not worth failing over a field write.
async function writeSubjectProperty(client, locationId, contactId, address, warnings, { store = null, jobId = null, from = "" } = {}) {
  try {
    const id = await subjectPropertyFieldId(client, locationId);
    await updateContact(client, contactId, { customFields: [{ id, value: address }] });
  } catch (e) {
    warnings.push(`subject property: ${e.message}`);
  }
  // The record: the aim moved, and the run that moved it.
  if (store) {
    const at = new Date().toISOString();
    await learnFacts({ store, locationId, contactId, party: "agent", facts: [{ key: "subject_property", value: address, source: "offer", at, ref: jobId }] });
    await recordEvent({ store, locationId, contactId, party: "agent", type: "subject_property_set", at, address, source: "offer", ref: jobId, data: { from } });
  }
}

/* ---------- GHL writeback ---------- */

const contactName = (c) =>
  [c?.firstName, c?.lastName].filter(Boolean).join(" ") || c?.name || c?.contactName || "";

// Move the contact from whatever uw-* tag it wears to this one. Without the
// removal a contact ends up permanently tagged uw-running and every GHL filter
// built on these tags quietly stops meaning anything.
// What's left of a run on the contact's record (2026-10-24): it started, held,
// priced the house, or threw. Jobs live in memory; these are what the
// timeline and Slack read. Never for a dry run or a form fill — nobody is
// waiting on either. One per run per kind; never throws.
async function recordRun(job, { store, locationId } = {}, type, data = {}) {
  if (!job?.contactId || job.dryRun || job.fill) return;
  await recordEvent({ store, locationId, contactId: job.contactId, party: "agent", type, address: job.address || "", offerId: job.offerId || null,
    source: "offer", ref: job.id, dedupeKey: `${type}:${job.id}`, data: { jobId: job.id, ...data } }).catch(() => {});
}

async function setTag(client, contactId, tag, warnings) {
  try {
    const stale = ALL_UW_TAGS.filter((t) => t !== tag);
    if (stale.length) await removeContactTags(client, contactId, stale).catch(() => {});
    await addContactTags(client, contactId, [tag]);
  } catch (e) {
    warnings.push(`tag ${tag}: ${e.message}`);
  }
}

// A tag beside the underwrite's own (setTag swaps those; this only adds).
async function addTag(client, contactId, tag, warnings) {
  try { await addContactTags(client, contactId, [tag]); }
  catch (e) { warnings.push(`tag ${tag}: ${e.message}`); }
}

async function note(client, contactId, body, warnings) {
  try {
    // GHL wants { body }, not a bare string — a string serializes to a JSON
    // string and the API rejects it as malformed. It fails into `warnings`
    // rather than loudly, which is exactly why this survived until a live run:
    // the tags landed, the notes never did.
    await createContactNote(client, contactId, { body });
  } catch (e) {
    warnings.push(`note: ${e.message}`);
  }
}

/* ---------- the pipeline ---------- */

/**
 * startUnderwrite(...) — validates, enqueues, returns the job immediately.
 * The caller (the webhook route) answers GHL right away; everything below
 * happens on the lane.
 *
 * deps.createOffer is offers.js's createOfferFromRequest, injected so an
 * automated offer travels the identical code path as a hand-built one.
 */
export async function startUnderwrite({
  client, locationId, saved, store, contactId, message, address, askingPrice, dryRun, deps, origin = "workflow", fill = false,
  queueIfCapped = false, replaceOfferId = null, retryOf = null, anyKind = false,
  // FULL: a person pressed Re-run, Retry or Run it now. With
  // autoUnderwriteMode "draft" a run the conversation starts stops at the
  // draft; one a person asks for prices the house in full.
  full = false,
  // The buyer-view checks (shared/underwrite-checks.js): `forceChecks` runs
  // them whatever the saved switch says (the backtest); `declined` is what a
  // person removed on the editor; `quiet` is the backtest's no-trace mode.
  forceChecks = false, declined = null, quiet = false, reviewOnly=false, prior=null,
  // When the house came in, for a start that happens later (the queue, a run a
  // deploy killed): automatic pricing never reaches back past the moment it
  // was turned on.
  namedAt = null,
  // LOG ONLY (2026-12-28): a house the conversation isn't pursuing still gets
  // its row. No tag, no Subject Property, no text (shared/offer-status.js isLogOnly).
  logOnly = false,
}) {
  if (reviewOnly) {
    if (underwriteMode(saved)!=="engine" || !AUTO_UNDERWRITE_ENABLED) return {skipped:"Engine is off"};
    if (prior && !machineMayPrice(saved, prior.createdAt)) return {skipped:"this house came in before automatic pricing was turned on"};
    dryRun=true;
    queueIfCapped=false;
    client=quietClient(client);
    deps={};
  }
  if (quiet) {
    fill = true;
    client = quietClient(client);
    store = quietStore(store);
    deps = { ...(deps || {}), onHeld: undefined, onOfferCreated: undefined, createOffer: undefined };
  }
  // Automatic pricing (shared/offer-calc.js autoPricingOn), asked once for every
  // door into here. Off, whatever started the run and whoever pressed it, the
  // house becomes a row for a person to price: no key needed, nothing bought,
  // no cap spent. Only the offer form's own lookup (fill, quiet) still runs.
  const pressed = Boolean(full || anyKind || origin === "operator");
  const manual = !reviewOnly && !fill
    && !(pressed ? autoPricingOn(saved) : await mayPriceHouse({ store, locationId, saved, contactId, address, replaceOfferId, namedAt }));
  if (manual) {
    const listed = await onPriceList({ store, locationId, contactId, address, replaceOfferId, pressed, logOnly });
    if (listed && !logOnly) await takeUp({ store, id: listed.id });
    if (listed) return { skipped: ALREADY_LISTED, offerId: listed.id, job: null };
  }
  // Only a row to price is ever logged this way: nothing is bought or priced for it.
  else if (logOnly) return { skipped: "automatic pricing is on: nothing is logged on the side", job: null };
  const aiApiKey = String(saved?.aiApiKey || "").trim();
  if (!aiApiKey && !manual) throw Object.assign(new Error("Anthropic API key required (Settings)"), { http: 400 });
  const compsApiKey = String(saved?.compsApiKey || "").trim();
  // Zillow is the default comps source and needs no RealEstateAPI key at all —
  // Apify covers both the sold-comp search and the subject's listing.
  if (saved?.compsSource === "realestateapi" && !compsApiKey && !manual) {
    throw Object.assign(new Error("RealEstateAPI key required (Settings) — or switch the comps source to Zillow"), { http: 400 });
  }
  const apifyToken = String(saved?.apifyToken || "").trim();
  if (!apifyToken && !manual) throw Object.assign(new Error("Apify token required (Settings) for comps and listing photos"), { http: 400 });

  // One run at a time per contact per house. The stored-offer dedupe
  // (findRecent) only sees a run once it has FINISHED, and a run takes
  // minutes — an agent who texts the address twice meanwhile would otherwise
  // pay for two. A job with no address yet may be this house, so it counts.
  // The same house under another spelling is the same house (audit 2026-11-09: "6309 193rd St
  // SW" two ways got two live offers 30 s apart): one agent's own street line, give or take a
  // suffix or a ZIP, matches (oneAgentsHouse).
  if (!fill && contactId) {
    const raw = String(address || "").trim();
    const want = addressKey(raw);
    const same = (a) => addressKey(a) === want || oneAgentsHouse(a, raw);
    const inFlight = [...jobs.values()].find((j) => j.locationId === locationId && j.contactId === contactId && !j.fill
      && (j.status === "queued" || j.status === "running")
      // A row to price costs nothing, so a run that doesn't know its house yet
      // never swallows one that does (2026-12-28).
      && (!want || (!(j.address || j.suppliedAddress) && !manual) || [j.address, j.suppliedAddress].filter(Boolean).some(same)));
    if (inFlight) return { deduped: true, job: inFlight };
  }

  // A skeleton buys nothing (1b below), so the day's cap on runs is not spent
  // on it — unless Bricked is on, which is a paid lookup per house.
  const skeleton = savedUnderwriteMode(saved) === "skeleton" && !full && !fill && !anyKind && !quiet && origin !== "operator" && !brickedOn(saved);
  const cap = skeleton || manual ? Infinity : underwriteDailyCap(saved);
  const usedToday = cap === Infinity ? 0 : await countToday({ store, locationId });
  if (usedToday >= cap) {
    // From the conversation, an address past the cap waits in line instead
    // of being dropped: the agent was told we're running it, and the broker
    // tick starts it the moment the cap resets.
    if (queueIfCapped && contactId) {
      const q = await enqueueUnderwrite({ store, locationId, contactId, message, address });
      return { queued: true, position: q.position, reason: `daily cap reached (${usedToday}/${cap})`, job: null };
    }
    return { skipped: `daily cap reached (${usedToday}/${cap})`, job: null };
  }

  const job = {
    id: newJobId(),
    locationId,
    contactId,
    contactName: "",
    status: "queued",
    phase: "queued",
    message: String(message || "").slice(0, 500),
    // An address handed over by the GHL workflow. When the conversation bot has
    // already confirmed the property with the agent, that capture is better
    // evidence than anything a one-shot extraction can produce from the same
    // thread — and skipping the extraction saves a Claude call and removes a
    // failure mode. Blank falls back to reading the conversation.
    suppliedAddress: String(address || "").trim().slice(0, 200),
    suppliedAskingPrice: Math.max(0, Number(askingPrice) || 0),
    // "workflow" when GHL fired this; "operator" when a person pressed the
    // Auto-underwrite button on the offer form with an address they typed.
    origin: origin === "operator" ? "operator" : "workflow",
    // FILL: the offer form asked. The run does all the same work and hands
    // the workspace back on the job (`snapshot`) for the form to take in
    // place — it creates no offer and no draft, because the record it
    // belongs to is the one open on the operator's screen.
    fill: Boolean(fill),
    // ANY KIND: a person pressed "Underwrite anyway" on a not-single-family
    // hold. The run skips that one hold and nothing else — every other gate
    // and dedupe still applies, and it makes the offer like any other run.
    anyKind: Boolean(anyKind),
    full: Boolean(full),
    // Set when the run stopped at the draft (autoUnderwriteMode "draft").
    draftOnly: false,
    subjectLine: "",
    // Bricked.ai's read of the house on a draft (brickedOnDrafts): the numbers, not the comps.
    bricked: null,
    // Why that read didn't send itself (brickedSendsConfident), when it didn't.
    brickedHeld: "",
    forceChecks: Boolean(forceChecks),
    quiet: Boolean(quiet),
    // Automatic pricing is off for this house: the run ends as a Price it row.
    manual,
    logOnly: Boolean(logOnly),
    ...(reviewOnly?{reviewOnly:true}:{}),
    declined: declined && typeof declined === "object" ? declined : null,
    // What the checks did (the summary kept on the offer) and the numbers
    // before them — a backtest reads both off one run.
    checks: null,
    checksBefore: null,
    snapshot: null,
    address: "",
    askingPrice: null,
    addressSource: null,
    compsSource: null,
    conditionSource: null,
    dryRun: Boolean(dryRun),
    arv: null,
    arvBasis: "",
    repairs: null,
    cashAmount: null,
    compsUsed: [],
    photosAnalyzed: 0,
    offerId: null,
    offerUrl: null,
    held: [],
    warnings: [],
    error: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    // Set once the contact has been tagged uw-running, so every exit path
    // knows whether it owes the contact a terminal tag.
    announced: false,
    cancelRequested: false,
    retryOf: retryOf ? String(retryOf) : null,
    // The draft an earlier attempt left. This run overwrites it (held or
    // failed again) or deletes it (an offer landed) instead of adding another.
    replaceOfferId: replaceOfferId ? String(replaceOfferId) : null,
    // What each stage has loaded so far, so a run that dies at comps still
    // leaves the address, listing facts and anything else it paid for. Kept
    // off the polled view — see publicJob.
    _got: {},
  };
  jobs.set(job.id, job);

  runOnLane(locationId, () =>
    runUnderwrite(job, { prior, client, locationId, saved, store, aiApiKey, compsApiKey, apifyToken, deps })
      .then(async () => {
        // A stop is a deliberate act by someone who is looking at the screen,
        // so it clears the uw-* tags outright rather than leaving a
        // needs-review nag behind. It still leaves a note: the agent's text is
        // sitting unanswered either way, and that is worth a trace.
        if (job.status === "canceled" && job.announced) {
          await removeContactTags(client, contactId, ALL_UW_TAGS).catch(() => {});
          await note(client, contactId,
            `Auto-underwrite stopped for ${job.address || "an unidentified property"} before it finished. Nothing was created.`,
            job.warnings);
        }
      })
      .catch(async (e) => {
        job.status = "error";
        job.error = String(e?.message || e).slice(0, 300);
        job.finishedAt = new Date().toISOString();
        await recordError(store, { locationId, area: "underwrite", err: e, context: { contactId, jobId: job.id, stage: job.stage } });
        await recordRun(job, { store, locationId }, "underwrite_failed", { error: job.error.slice(0, 160), stage: job.stage || "" });
        // A timeout or a provider refusal still leaves work behind — the
        // resolved address, the listing's facts, maybe the comps. Save it as a
        // draft so "Review" opens the form on what loaded rather than nothing.
        let draftSaved = false;
        try {
          draftSaved = await saveLoadedDraft(job, { client, locationId, store });
        } catch (err) {
          job.warnings.push(`couldn't save what loaded: ${String(err?.message || err).slice(0, 120)}`);
        }
        // A run that dies mid-flight must not leave the contact wearing
        // uw-running forever — that tag is what GHL filters are built on, and
        // a stuck one quietly poisons every one of them. Say what broke, too:
        // otherwise an agent's text just vanishes and nobody finds out until
        // they follow up.
        if (job.announced) {
          await setTag(client, contactId, UW_TAGS.failed, job.warnings);
          await note(client, contactId,
            `Auto-underwrite failed for ${job.address || "an unidentified property"} — ${job.error}\n\n` +
            (draftSaved
              ? `What loaded before it stopped is saved as a draft — open it from History, or press Retry there.`
              : `Nothing was created. The agent's message is still in the thread above; underwrite it by hand, ` +
                `or fix the cause and retry it from History.`),
            job.warnings);
        }
      })
      // A provider that refused this run, kept where the machine strip reads
      // it (shared/machine-health.js providerTroubles), done or failed.
      .then(() => recordProviderFailures(job, { store, locationId }))
  );

  return { skipped: null, job };
}

/**
 * recordProviderFailures(job, { store, locationId }) → the rows kept
 *
 * Each paid provider that refused this run (Bricked's 402, Apify's 403: a
 * warning, not a failed run) as one app error under PROVIDER_FAILURE_AREA:
 * the provider, its status and its own words, the job's id, never the house
 * or the agent's text. Not a stopper area, so #machine tells it once as a new
 * error and the strip shows it from the second refusal (2026-12-10 audit R2).
 */
export async function recordProviderFailures(job = {}, { store, locationId } = {}) {
  const seen = new Set();
  const kept = [];
  // A run that threw is already an app error of its own (area "underwrite").
  for (const w of job?.warnings || []) {
    const f = providerFailureOf(w);
    if (!f || seen.has(f.provider)) continue;
    seen.add(f.provider);
    const row = await recordError(store, { locationId, area: PROVIDER_FAILURE_AREA, err: f.message, context: { jobId: job?.id || null } });
    if (row) kept.push(row);
  }
  return kept;
}

// Two at a time per location. Apify runs take ~90s each and cost credits;
// letting a busy morning fan out twenty of them at once is how you find out
// what your Apify plan's ceiling is.
function runOnLane(locationId, fn) {
  const lane = lanes.get(locationId) || { running: 0, waiting: [] };
  lanes.set(locationId, lane);
  const next = () => {
    lane.running--;
    const queued = lane.waiting.shift();
    if (queued) {
      lane.running++;
      queued().then(next, next);
    }
  };
  if (lane.running < MAX_CONCURRENT_PER_LOCATION) {
    lane.running++;
    fn().then(next, next);
  } else {
    lane.waiting.push(fn);
  }
}

/**
 * siblingRun(job) → an earlier, still-running underwrite of the same agent's same house, or null.
 * Read once this run's address has resolved: the same house key, or the agent's own shorter
 * spelling of it (oneAgentsHouse), against the other run's resolved or supplied address.
 */
export function siblingRun(job, all = jobs) {
  if (!job?.contactId || !job.address) return null;
  const key = houseKey(job.address);
  const same = (a) => Boolean(a) && (houseKey(a) === key || oneAgentsHouse(a, job.address));
  const startedAt = (j) => Date.parse(j.startedAt || "") || 0;
  return [...all.values()].find((j) => j !== job && j.id !== job.id && j.locationId === job.locationId && j.contactId === job.contactId && !j.fill
    && (j.status === "queued" || j.status === "running")
    && (startedAt(j) < startedAt(job) || (startedAt(j) === startedAt(job) && String(j.id) < String(job.id)))
    && [j.address, j.suppliedAddress].some(same)) || null;
}

// A person pressed something: the form's fill, Re-run, Retry, "Underwrite
// anyway", or an address typed in. Those see a conflict as a note, not a hold.
// (The engine's own send still holds on one, whoever started the run.)
const personStarted = (job) => Boolean(job.fill || job.full || job.anyKind || job.origin === "operator");
// Their text carries a figure, or the run was handed one: a number we made
// before it is out of date.
const newNumberIn = (job) => Number(job.suppliedAskingPrice) > 0 || amountsIn(job.message || "").length > 0;

const canceled = (job) => {
  if (!job.cancelRequested) return false;
  job.status = "canceled";
  job.finishedAt = new Date().toISOString();
  return true;
};

async function runUnderwrite(job, ctx) {
  const { client, locationId, saved, store, aiApiKey, compsApiKey, apifyToken, deps } = ctx;
  const compsSource = saved?.compsSource === "realestateapi" ? "realestateapi" : "zillow";
  const compsCondition = saved?.compsCondition === "ai" ? "ai" : "price";
  const warnings = job.warnings;
  const got = job._got || (job._got = {});
  job.status = "running";

  let contact = null;
  try {
    contact = await getContact(client, job.contactId);
    job.contactName = contactName(contact);
  } catch { /* the name is decoration; the id is what matters */ }

  /* --- 1. the address --- */
  job.phase = "extracting";
  if (canceled(job)) return;

  // Two ways in, and the cheap one is also the better one.
  //
  // When the GHL workflow supplies an address, the conversation bot has already
  // confirmed the property with the agent across several turns — a much
  // stronger signal than one model call re-reading the same thread, and it
  // costs nothing. When it doesn't (an Inbound Message trigger, or a bot field
  // that hadn't been written yet when the workflow fired), fall back to reading
  // the conversation. The fallback is why an empty `address` is not an error.
  // Where the address comes from, cheapest and most trustworthy first:
  //
  //   1. the workflow body — the bot confirmed it with the agent this minute
  //   2. the Subject Property field — the standing answer to "which house is
  //      this agent talking to us about", seeded from the hook at import and
  //      kept current by the AI sweep and by runs like this one
  //   3. the conversation itself — a model call, and the only one that can be
  //      wrong, which is why it alone is gated on high confidence
  const fieldAddress = job.suppliedAddress ? "" : await readSubjectProperty(client, locationId, contact, { store, contactId: job.contactId });

  // …but the conversation is the referee. A workflow field or a Subject
  // Property can be stale — set on Monday's house while Tuesday's thread is
  // about a different one — and until now a set field was trusted with high
  // confidence and the thread never read. So: when we have a standing
  // answer, read the newest slice of the thread anyway and let whichever
  // candidate was mentioned LAST win. Candidates are the standing answer and
  // every address the record has seen this agent raise. Nothing mentioned in
  // the thread at all → the standing answer holds, as before.
  // A listing link in the message names the house outright — it is the
  // newest thing the agent sent, so it outranks a standing field. The last
  // link wins when there are several. See listing-links.js.
  // A person pointing at one house — typed into the form, or "Underwrite
  // anyway" on its row — has named it. Nothing below overrules them: on
  // 2026-10-02 the referee would have taken Karamveer Tiwana's 13348 32nd Ave
  // S row to 21902 29th Ave South, which the thread had moved on to, and
  // written that house over the row's held draft.
  // A house read off a flyer they sent ("[photo → …]", photo-addresses.js)
  // is named outright too, and never in the thread's words, so the referee
  // below would always find some older house mentioned later than it.
  const fromPhoto = Boolean(job.suppliedAddress) && photoMarkers(job.message).some((x) => addressKey(x) === addressKey(job.suppliedAddress));
  // Pricing by hand, each house they name is its own row (2026-12-28): one whose
  // address is in the text that started this run, or that is being logged, is
  // that house. The referee moved every house of a list onto the last one named,
  // which had its row already, and the others were lost.
  const namedHere = job.manual && Boolean(job.suppliedAddress) && (job.logOnly || lastMention(job.message, job.suppliedAddress) >= 0);
  const pinned = job.reviewOnly || job.origin === "operator" || job.anyKind || fromPhoto || namedHere;
  let linked = null;
  if (!pinned && job.message) {
    const x = await expandListingLinks(job.message).catch(() => ({ links: [] }));
    // Several links make several drafts, one house each (skeleton mode):
    // the one this run was handed is its link, not the last in the text.
    const mine = (x.links || []).find((l) => addressKey(l.address) === addressKey(job.suppliedAddress || ""));
    linked = mine || (x.links?.length ? x.links[x.links.length - 1] : null);
  }

  let standing = job.suppliedAddress || fieldAddress || "";
  let refereed = null;
  // An address a person just typed into the form is the answer, full stop.
  // The referee exists for fields that can go stale; nothing is staler than
  // a thread overruling the operator who is looking at the house right now.
  if (standing && !pinned) {
    let recentText = "";
    try {
      const t = await buildTranscript(client, locationId, job.contactId, {
        maxConversations: 1, maxPagesPerConvo: 1, maxMessages: 40, maxChars: 8000, maxCallTranscripts: 0,
      });
      recentText = t.text || "";
    } catch { /* no thread to read — the standing answer holds */ }
    let recent = [];
    try {
      recent = (await store.listContactEvents?.(locationId, job.contactId, { limit: 60 }) || [])
        .filter((e) => e?.address && ["subject_property_set", "property_details", "agent_estimate", "offer_sent", "offer_revised"].includes(e.type))
        .map((e) => e.address);
    } catch { recent = []; }
    refereed = refereeAddress({ standing, recent, transcript: recentText });
  }

  let extraction;
  // The thread, when a step below read it (the gut tier listens to it).
  let threadText = null;
  const from = addressSourceFor({ linked, suppliedAddress: job.suppliedAddress || "", refereed });
  if (from === "link") {
    extraction = {
      address: linked.address,
      askingPrice: job.suppliedAskingPrice,
      confidence: "high",
      note: `Address read from the ${linked.source} link in the message.`,
      source: "listing_link",
    };
    if (standing && addressKey(standing) !== addressKey(linked.address)) {
      warnings.push(`the message's ${linked.source} link is for ${linked.address}, not ${standing} — went with the link`);
    }
  } else if (from === "thread") {
    extraction = {
      address: refereed.address,
      askingPrice: 0,
      confidence: "high",
      note: `The thread moved on: the ${job.suppliedAddress ? "workflow" : "Subject Property"} said ${standing}, but the newest messages are about ${refereed.address}.`,
      source: "thread",
    };
    warnings.push(`subject property was stale: ${standing} → ${refereed.address}`);
  } else if (job.suppliedAddress) {
    extraction = job.origin === "operator"
      ? {
        address: job.suppliedAddress,
        askingPrice: job.suppliedAskingPrice,
        confidence: "high",
        note: "Address typed into the offer form by the operator.",
        source: "operator",
      }
      : job.anyKind
      ? {
        address: job.suppliedAddress,
        askingPrice: job.suppliedAskingPrice,
        confidence: "high",
        note: "The house on the held row \"Underwrite anyway\" was pressed on.",
        source: "anyway",
      }
      : {
        address: job.suppliedAddress,
        askingPrice: job.suppliedAskingPrice,
        confidence: "high",
        note: "Address supplied by the GHL workflow — already confirmed with the agent in conversation.",
        source: "workflow",
      };
  } else if (fieldAddress) {
    extraction = {
      address: fieldAddress,
      askingPrice: job.suppliedAskingPrice,
      confidence: "high",
      note: "Address from the contact's Subject Property field.",
      source: "subject_property",
    };
  } else if (job.manual) {
    // Reading the thread for an address is a model call: nothing is bought.
    extraction = { address: "", askingPrice: job.suppliedAskingPrice, confidence: "low", note: "No address in the message or on the contact.", source: "conversation" };
  } else {
    let transcript = "";
    try {
      const t = await buildTranscript(client, locationId, job.contactId, {
        maxConversations: 2, maxPagesPerConvo: 1, maxMessages: 40, maxChars: 12000, maxCallTranscripts: 0,
      });
      transcript = t.text || "";
    } catch { /* missing conversations.readonly — the message alone usually carries the address */ }
    threadText = transcript;
    // Their words about how it's being sold ("pocket listing", "not listed
    // yet"), for the off-market mark on the offer this run lands.
    job.offMarketCue = offMarketSignals({ message: job.message, transcript });

    extraction = { ...(await extractRequest({ message: job.message, transcript, aiApiKey })), source: "conversation" };
    // An asking price named in the workflow still wins: it comes off a field
    // the bot wrote, not off a sentence the model had to parse.
    if (job.suppliedAskingPrice) extraction.askingPrice = job.suppliedAskingPrice;
  }
  job.address = extraction.address;
  job.askingPrice = extraction.askingPrice || null;
  job.extractionNote = extraction.note;
  job.addressSource = extraction.source;
  got.extraction = extraction;

  // A house the agent already told us is not a project gets no number from
  // the machine (shared/held-underwrites.js agentRuledOut). An agent's
  // Walker Park Rd (2026-10-08): she said "not a project", then mentioned a
  // different house with no address; the TIER 1 workflow underwrote the
  // Subject Property field — Walker Park — and it was floated and papered.
  // Held, the nightly triage retires it as turnkey. A person still can.
  if (job.contactId && extraction.address && !job.logOnly && !["operator", "anyway"].includes(extraction.source)) {
    const evs = (await store.listContactEvents?.(locationId, job.contactId, { limit: 200 }).catch(() => [])) || [];
    const out = agentRuledOut(evs, extraction.address);
    if (out) return finishHeld(job, ctx, { extraction, held: [`turnkey per the agent — ${out.why}`], partial: {} });
  }

  if (!extraction.address) {
    return finishHeld(job, ctx, { extraction, held: ["no property address in the message"], partial: {} });
  }

  // Their text is about another street (2026-10-16). "Address - 129 39 SE
  // 188th ST Renton" priced 311 R St NE, and "talking to my friend about
  // 12939 SE. - 188th St." priced 715 141st St S: the run took the house the
  // thread had been on. When the words that started it name a street and
  // none of them is this one, nothing is looked up: the draft is for the
  // street they named, held as an address to confirm with them.
  if (!job.logOnly && ["workflow", "thread", "subject_property"].includes(extraction.source)) {
    const other = otherStreetIn(job.message, extraction.address);
    if (other) {
      warnings.push(`their text names ${other}, not ${extraction.address} — not priced`);
      return finishHeld(job, ctx, {
        extraction: { ...extraction, address: other },
        held: [`couldn't locate "${other}" on the map — their text is about it, not ${extraction.address}`],
        partial: {},
      });
    }
  }

  // Resolve the address BEFORE anything is looked up with it, and work from
  // the address that resolved.
  //
  // An agent texts "2614 S 54th" — no "St", which is how people write. That
  // string then went to Zillow for the listing, to the comp search for a
  // centre, onto the contact record and into the letter. Here it is resolved
  // once, and when it comes back as a real parcel the canonical form is what
  // the rest of the run uses: Zillow matches more listings with it, the
  // documents print it, and the duplicate check compares like with like. The
  // typed form is kept beside it, because the operator asked about that one.
  //
  // Below street precision nothing is adopted — a ZIP centroid has no address
  // to canonicalise to, and the gate at the end holds the run for review.
  // A street-only line ("34418 54th Ave S") is finished from what we already
  // know about this agent — the listing we texted them about, their Subject
  // Property, their city, their outreach batch's county — before it goes to
  // the geocoder, which would otherwise place it anywhere in the country or
  // nowhere at all (three "couldn't locate" holds on 2026-09-16, all
  // shorthand from agents who write like people). The bare line is tried last.
  let resolved = null;
  {
    const variants = await addressVariantsFor({ store, locationId, contactId: job.contactId, contact, raw: extraction.address, fieldAddress });
    for (const v of variants) {
      resolved = await geocodeAddress(v);
      if (resolved) {
        if (v !== extraction.address) {
          warnings.push(`address completed: "${extraction.address}" → "${v}"`);
          extraction.address = v;
          extraction.note = `${extraction.note || ""} Completed to "${v}" from what the contact record already knew.`.trim();
        }
        break;
      }
    }
  }
  const chosen = addressToWorkFrom(extraction.address, resolved);
  extraction.address = chosen.address;
  if (chosen.typedAddress) {
    extraction.typedAddress = chosen.typedAddress;
    job.typedAddress = chosen.typedAddress;
  }
  job.address = extraction.address;

  // One house, one underwrite (audit 2026-11-09). Two spellings the start guard couldn't pair
  // ("…, Mill Creek" and "…, Everett") can resolve to the same house; the run that started
  // second stops here, before anything is bought or announced.
  if (!job.fill) {
    const sibling = siblingRun(job);
    if (sibling) {
      job.status = "done";
      job.phase = "";
      job.siblingOf = sibling.id;
      job.finishedAt = new Date().toISOString();
      warnings.push(`another underwrite of ${extraction.address} for this agent started first — this one stopped`);
      return;
    }
  }

  // Announce only once we know what we're working on — a note that says
  // "started" with no address is noise on the contact record. A house for a
  // person to price has nothing to announce: its one note is the row's.
  if (!job.manual) await setTag(client, job.contactId, UW_TAGS.running, warnings);
  if (!job.manual) await note(client, job.contactId,
    `Auto-underwrite started for ${extraction.address}` +
    (extraction.typedAddress ? ` (resolved from "${extraction.typedAddress}")` : "") +
    (extraction.source === "conversation" ? " (read from the conversation)" : "") + "." +
    (extraction.askingPrice ? ` Asking ${fmtMoney(extraction.askingPrice)}.` : ""),
    warnings);
  // From here on the contact wears a uw-* tag, so any exit — including a crash
  // — owes it a terminal one. See the catch in startUnderwrite.
  job.announced = !job.manual;

  // Only when this run knows better than the field does. Re-writing the same
  // value would churn the contact's audit trail for nothing.
  if (!job.reviewOnly && !job.logOnly && extraction.source !== "subject_property" && addressKey(extraction.address) !== addressKey(fieldAddress)) {
    await writeSubjectProperty(client, locationId, job.contactId, extraction.address, warnings, { store, jobId: job.id, from: fieldAddress || "" });
  }

  // Someone is pricing this house in the app, or it is already on their list:
  // the machine leaves that row as it is (draftToWriteOver is the last guard,
  // this one is before anything is bought).
  if (!job.fill && !job.reviewOnly) {
    const theirs = job.manual
      ? await onPriceList({ store, locationId, contactId: job.contactId, address: extraction.address, replaceOfferId: job.replaceOfferId, pressed: personStarted(job), logOnly: job.logOnly })
      : await startedRowOn(job, ctx, extraction.address);
    if (theirs) {
      if (job.manual && !job.logOnly) await takeUp({ store, id: theirs.id });
      job.status = "done";
      job.phase = "";
      job.offerId = theirs.id;
      job.duplicateOf = theirs.id;
      job.finishedAt = new Date().toISOString();
      if (job.announced) await setTag(client, job.contactId, UW_TAGS.review, warnings);
      warnings.push(job.manual ? ALREADY_LISTED : "someone is already pricing this house in the app — left as it is");
      return;
    }
  }

  // A house we have already put a number in front of this agent on is not
  // re-priced by the machine, however old that number is. Heather Vandyken
  // (2026-09-16): the seller had accepted our August 825; a fresh run on
  // 2026-09-15 floated 795 "after the latest look", and the deal was lost
  // from there. Only a person, replacing the offer on purpose, re-runs it.
  const out = job.fill ? null : await findOfferOut({ store, locationId, contactId: job.contactId, address: extraction.address, ignoreId: job.replaceOfferId });
  if (out) {
    job.status = "done";
    job.phase = "";
    job.offerId = out.id;
    job.offerUrl = out.pdfUrl || null;
    job.cashAmount = out.cashAmount ?? null;
    job.duplicateOf = out.id;
    job.finishedAt = new Date().toISOString();
    await setTag(client, job.contactId, UW_TAGS.done, warnings);
    await note(client, job.contactId,
      pricedByHand(out)
        ? `${extraction.address} is priced by ${underwriteModel(out) === "land" ? "land value" : "income"} (${fmtMoney(out.cashAmount || 0)}) — not re-priced. Change it on the offer yourself.`
        : `Our ${fmtMoney(out.cashAmount || 0)} on ${extraction.address} is already in front of this agent${priceAgreed(out) ? ` and agreed` : ""} — not re-priced. Replace the offer yourself if the number should change.`,
      warnings);
    return;
  }
  // A fill run is a person asking for numbers on the form in front of them;
  // pointing them at yesterday's offer is not an answer to that.
  const dupe = job.fill ? null : await findRecent({
    store, locationId, contactId: job.contactId, address: extraction.address, ignoreId: job.replaceOfferId,
    pricedMs: personStarted(job) || newNumberIn(job) ? 0 : REUSE_PRICED_MS,
  });
  if (dupe) {
    job.status = "done";
    job.phase = "";
    job.offerId = dupe.id;
    job.offerUrl = dupe.pdfUrl || null;
    job.cashAmount = dupe.cashAmount ?? null;
    job.duplicateOf = dupe.id;
    job.finishedAt = new Date().toISOString();
    await setTag(client, job.contactId, UW_TAGS.done, warnings);
    await note(client, job.contactId,
      `Already underwrote ${extraction.address} for this agent in the last ${Date.now() - (Date.parse(dupe.createdAt) || 0) > 24 * 3600 * 1000 ? "week" : "24 hours"} — reusing that offer instead of running again.`,
      warnings);
    return;
  }
  // The thread passed on it, or is still asking its one question: nothing to
  // price, and no comps bought for it.
  if (await stopForThread(job, ctx, extraction.address)) return;

  // Visual comps (visual-underwrite.js, 2026-12-28): Grok Bot looks at the map
  // beside this run, whichever way it is priced. Off unless
  // VISUAL_UNDERWRITE_ENABLED; it never holds up or changes the run.
  if (!job.fill && !job.quiet && !job.reviewOnly && job.origin !== "operator" && resolved?.precision === "address") {
    (deps?.visualFromAgent || visualFromAgent)({ store, locationId, address: extraction.address, lat: resolved.lat, lng: resolved.lng, contactId: job.contactId });
  }

  /* --- 1a. automatic pricing is off: a row for a person to price (2026-12-16) --- */
  if (job.manual) {
    job.draftOnly = true;
    job.skeleton = true;
    job.theySaid = await whatTheySaid({ store, locationId, contactId: job.contactId, address: extraction.address });
    // The lane by what is free to know: the contact's tags, else where the house
    // sits. A pocket also needs the lot and the year, which nobody looked up.
    const lane = luxuryLaneFor({ saved, contact, lat: resolved?.lat, lng: resolved?.lng });
    if (lane) job.lane = "luxury";
    return finishHeld(job, ctx, { extraction, held: [PRICE_IT_HOLD], partial: {} });
  }

  /* --- 1b. skeleton: the agent and the address, nothing bought (2026-10-19) --- */
  // Matt: "just agent/address is fine, NO AUTOUNDERWRITE". A house the
  // conversation (or any sweep) names becomes a draft he eyeballs and marks;
  // no Zillow facts, no comps, no photo scan, no kind or rural hold. A run a
  // person starts goes on in full, as in draft mode.
  if (savedUnderwriteMode(saved) === "skeleton" && !job.fill && !job.full && !job.anyKind && !job.quiet && job.origin !== "operator") {
    job.draftOnly = true;
    job.skeleton = true;
    job.subjectLine = "";
    // With Bricked on, the house is looked up on Zillow first, for a few
    // tenths of a cent: Bricked prices repairs only from a description, and
    // the agent's text rarely is one — 46 of 50 reads came back with no
    // repairs (2026-11-04) because the listing's remarks never reached it.
    // The same lookup answers the send path below: single-family, not rural,
    // and the list price the cap is measured against. Bricked off, the
    // skeleton still buys nothing.
    let listing = null, facts = null, zillowWhy = "";
    if (brickedOn(saved) && parseUsAddress(extraction.address).houseNo) {
      try { ({ listing, facts } = await fetchZillowPhotos(extraction.address, apifyToken, { matched: resolved?.matched })); }
      catch (e) { zillowWhy = `the house couldn't be checked on Zillow (${String(e?.message || e).slice(0, 80)})`; }
      const listed = moneyFromListing(listing?.listPrice);
      if (listed) job.listPrice = listed;
    }
    const b = await brickedRead(job, extraction.address, saved, { remarks: listing?.remarks || "" });
    const subject = b ? brickedSubject(b, resolved) : null;
    const partial = b ? { subject, subjectSqft: Number(subject.sqft) || 0, ...brickedPartial(b) } : {};
    const priced = b ? machineRehab(job, b, saved, { sqft: subject?.sqft || facts?.sqft, yearBuilt: subject?.yearBuilt || facts?.yearBuilt, remarks: listing?.remarks || "" }) : null;
    // The offer engine v2 in the shadow (pricingV2.shadow): its own answer on this house, written to
    // the house's record and nowhere else (ghl-broker/price-v2.js).
    const engine = await shadowPrice({ store, locationId, saved, job, address: extraction.address, b, listing, facts, subject,
      listPrice: job.listPrice || (extraction.source === "conversation" ? Number(extraction.askingPrice) || 0 : 0), thread: threadText || "" });
    // Live on grade A (pricingV2.liveA, 2026-11-04): the engine's number replaces Bricked's send.
    if (engineLive(saved)) {
      const why = await sendEngine(job, ctx, { extraction, partial, engine, b, zillowWhy });
      if (!why) return;
      job.brickedHeld = why;
    } else if (b && brickedSends(saved)) {
      let why = brickedSendGate({ b: priced.b, minConfidence: brickedSendMinConfidence(saved), repairsSource: priced.repairsSource });
      if (!why) why = zillowWhy || (!facts?.homeType ? "Zillow didn't say what kind of house it is" : kindHold(facts.homeType, saved?.focusKinds) || ruralHold(facts.lotSqft));
      if (!why) {
        const list = job.listPrice || (extraction.source === "conversation" ? Number(extraction.askingPrice) || 0 : 0);
        why = await sendBricked(job, ctx, { extraction: { ...extraction, askingPrice: list || extraction.askingPrice || 0 }, partial, b: priced.b, listPrice: list, repairsSource: priced.repairsSource });
        if (!why) return;
      }
      job.brickedHeld = why;
    }
    if (b) job.subjectLine = [subjectLineOf(subject, job.listPrice || b.subject.listPrice), brickedLine(b)].filter(Boolean).join(" · ");
    // Grade B in the shadow or held live (2026-11-10): its number goes on the record and the timeline.
    await noteGradeB(job, ctx, { engine, partial, dataHeld: zillowWhy, sendWhy: engineLive(saved) ? job.brickedHeld || "" : "" });
    return finishHeld(job, ctx, { extraction, held: [SKELETON_HOLD], partial });
  }

  /* --- 2. the subject --- */
  job.phase = "subject";
  if (canceled(job)) return;

  // The subject's Zillow listing is fetched ONCE, here, and used twice: its
  // facts (beds/baths/sqft/year) shape the comp search, and its photos are the
  // scope of work. It used to be pulled down in the rehab stage, after the
  // comps had already been searched with whatever the comps provider thought
  // the subject was — which is backwards when Zillow is the comps source too.
  let photos = [];
  let photosCount = 0;
  let listing = null;
  let facts = null;
  try {
    let foundAs;
    ({ photos, photosCount, listing, facts, foundAs } = await fetchZillowPhotos(extraction.address, apifyToken, { matched: resolved?.matched }));
    if (foundAs) warnings.push(`Zillow listing found as "${foundAs}"`);
    // The list price rides along on the listing; the offer is capped against it.
    const listed = moneyFromListing(listing?.listPrice);
    if (listed) job.listPrice = listed;
  } catch (e) {
    warnings.push(`Zillow listing: ${e.message}`);
    if (compsApiKey) {
      // MLS Detail is the other way in, for accounts carrying that add-on.
      try {
        ({ photos, photosCount, listing } = await fetchListingPhotos(extraction.address, compsApiKey));
      } catch (e2) {
        warnings.push(`MLS photos: ${e2.message}`);
      }
    }
  }
  job.photosAnalyzed = 0;
  got.listing = listing;
  got.photosCount = photosCount;

  // Two things we were told that can't both be true (shared/evidence-conflicts.js,
  // 2026-12-12): held for Matt on a run the conversation started.
  const conflicts = addressConflicts({ address: extraction.address, said: job.message, zillow: facts?.zillow });
  // The map didn't know the house and Zillow did: same number, same street,
  // with a point. Half the "couldn't locate" stops since October had already
  // paid for that listing and threw it away. Priced from Zillow's point, and always held to confirm the town.
  if (!resolved && compsSource === "zillow" && zillowPlaces({ address: extraction.address, zillow: facts?.zillow, point: facts?.point })) {
    const z = facts.zillow;
    const full = [z.street, z.city, `${z.state} ${z.zip}`.trim()].filter(Boolean).join(", ");
    resolved = { ...facts.point, precision: "address", source: "zillow", matched: full };
    conflicts.push(`address to confirm: the map didn't know "${extraction.address}"; Zillow has it as ${full}`);
    extraction.typedAddress = extraction.typedAddress || extraction.address;
    job.typedAddress = extraction.typedAddress;
    extraction.address = full;
    job.address = full;
  }
  if (compsSource==="zillow" && savedUnderwriteMode(saved)==="engine" && !conflicts.length && !job.anyKind) {
    try {
      const recovery=await recoverSubject({address:extraction.address,facts,resolved,key:saved.rentcastApiKey});
      if (recovery) {
        conflicts.push(recovery.hold);
        job.factCheck=recovery.hold;
        if (recovery.facts) {
          facts=recovery.facts;
          resolved={...recovery.point,precision:"address",matched:extraction.address,source:"rentcast"};
        }
      }
    } catch { warnings.push("Backup property facts unavailable"); }
  }
  for (const c of conflicts) warnings.push(c);
  if (!photos.length) {
    warnings.push(`no listing photos for ${extraction.address} — the scope of work can't be scanned`);
  }

  // Not our kind of house (shared/asset-type.js kindHold). Matt, 2026-10-01:
  // single-family houses only for now. A mobile home, a townhouse, a condo, a
  // multi-family or land is held here — before the comps and the photo scan
  // are paid for — as a person's call on Today. "Underwrite anyway" there
  // starts an anyKind run, and a run from the editor is a fill run; both skip
  // this.
  //
  // Rural (shared/asset-type.js ruralHold). Matt, 2026-10-08: two acres or
  // more is harder to comp and our buyers don't want it. Held at the same
  // point, and the held sweep passes it and tells the agent (held-underwrites.js).
  // The luxury teardown lane (shared/lot-finder.js, 2026-11-23): a house inside
  // one of Matt's pockets, or any house a homeowner the lot finder texted brings
  // up, is a lot for a builder. Held here, before comps and the photo scan, with
  // the lane stamped on the draft so it shows on the Luxury page; flip math
  // never runs on it and the held sweep never passes it. Every run, even a
  // fill run: there is no flip number to fill.
  const lanePocket = luxuryLaneFor({ saved, contact, lat: resolved?.lat, lng: resolved?.lng, lotSqft: facts?.lotSqft, yearBuilt: facts?.yearBuilt });
  if (lanePocket) {
    job.lane = "luxury";
    const subjectOnly = {
      lat: resolved?.lat ?? null, lng: resolved?.lng ?? null,
      beds: facts?.beds ?? null, baths: facts?.baths ?? null, sqft: facts?.sqft ?? null, yearBuilt: facts?.yearBuilt ?? null,
      lotSqft: facts?.lotSqft ?? null, homeType: facts?.homeType ?? null, units: facts?.units ?? null,
      stories: null, subdivision: null, material: null,
    };
    got.subject = subjectOnly;
    return finishHeld(job, ctx, { extraction, held: [lotHold(lanePocket.pocket, { lotSqft: facts?.lotSqft, yearBuilt: facts?.yearBuilt, why: lanePocket.why })], partial: {
      compsData: null, subject: subjectOnly, subjectSqft: Number(facts?.sqft) || 0, grades: {}, rehabbed: null, arv: null, rehabState: null, scope: [], repairs: null,
    } });
  }

  const kindHeld = job.fill || job.anyKind ? "" : kindHold(facts?.homeType, saved?.focusKinds) || ruralHold(facts?.lotSqft);
  if (kindHeld) {
    const subjectOnly = {
      lat: resolved?.lat ?? null, lng: resolved?.lng ?? null,
      beds: facts?.beds ?? null, baths: facts?.baths ?? null, sqft: facts?.sqft ?? null, yearBuilt: facts?.yearBuilt ?? null,
      lotSqft: facts?.lotSqft ?? null, homeType: facts?.homeType ?? null, units: facts?.units ?? null,
      stories: null, subdivision: null, material: null,
    };
    got.subject = subjectOnly;
    return finishHeld(job, ctx, { extraction, held: [kindHeld], partial: {
      compsData: null, subject: subjectOnly, subjectSqft: Number(facts?.sqft) || 0, grades: {}, rehabbed: null, arv: null, rehabState: null, scope: [], repairs: null,
    } });
  }

  /* --- 2b. draft only: stop here, Matt prices it (2026-10-16) --- */
  // Read against 363 runs: Matt redid the comps or the number on 43% of the
  // machine's offers, half the numbers that went out untouched were wrong,
  // and every agent's "yes" to one was to a number we then walked back. So
  // in draft mode the conversation's run ends at the listing: the agent, the
  // address and the house's facts on a draft, held for him — no comps
  // bought, no photo scan, no number, nothing floated. A run a person starts
  // (Re-run, Retry, Underwrite anyway, the editor) goes on in full.
  if (savedUnderwriteMode(saved) === "draft" && !job.fill && !job.full && !job.anyKind && !job.quiet && job.origin !== "operator") {
    const subjectOnly = {
      lat: resolved?.lat ?? null, lng: resolved?.lng ?? null,
      beds: facts?.beds ?? null, baths: facts?.baths ?? null, sqft: facts?.sqft ?? null, yearBuilt: facts?.yearBuilt ?? null,
      lotSqft: facts?.lotSqft ?? null, homeType: facts?.homeType ?? null, units: facts?.units ?? null,
      stories: null, subdivision: null, material: null,
    };
    got.subject = subjectOnly;
    job.draftOnly = true;
    const b = await brickedRead(job, extraction.address, saved, { remarks: listing?.remarks || "" });
    const asking = extraction.askingPrice || job.listPrice || 0;
    const partial = {
      compsData: null, subject: subjectOnly, subjectSqft: Number(facts?.sqft) || 0, grades: {}, rehabbed: null, arv: null, rehabState: null, scope: [], repairs: null,
      listing, photosCount, ...(b ? brickedPartial(b) : {}),
    };
    const priced = b ? machineRehab(job, b, saved, { sqft: facts?.sqft, yearBuilt: facts?.yearBuilt, remarks: listing?.remarks || "" }) : null;
    const engine = await shadowPrice({ store, locationId, saved, job, address: extraction.address, b, listing, facts,
      listPrice: job.listPrice || (extraction.source === "conversation" ? Number(extraction.askingPrice) || 0 : 0), thread: threadText || "" });
    // Live on grade A: the engine's number. Otherwise kind and rural were held above; a confident Bricked read sends itself.
    if (engineLive(saved)) {
      const why = await sendEngine(job, ctx, { extraction: { ...extraction, askingPrice: job.listPrice || asking }, partial, engine, b, zillowWhy: conflicts.join("; ") });
      if (!why) return;
      job.brickedHeld = why;
    } else if (b && brickedSends(saved) && !conflicts.length) {
      const list = job.listPrice || (extraction.source === "conversation" ? Number(extraction.askingPrice) || 0 : 0);
      const why = await sendBricked(job, ctx, { extraction: { ...extraction, askingPrice: list || asking }, partial, b: priced.b, listPrice: list, repairsSource: priced.repairsSource });
      if (!why) return;
      job.brickedHeld = why;
    }
    job.subjectLine = [subjectLineOf(subjectOnly, job.listPrice), b ? brickedLine(b) : ""].filter(Boolean).join(" · ");
    await noteGradeB(job, ctx, { engine, partial, sendWhy: engineLive(saved) ? job.brickedHeld || "" : "" });
    return finishHeld(job, ctx, { extraction: { ...extraction, askingPrice: asking }, held: [DRAFT_ONLY_HOLD], partial });
  }

  // A run that will price the house — past the skeleton and draft-only stops,
  // which only make Matt a draft (2026-10-25: those aren't underwrites).
  await recordRun(job, ctx, "underwrite_started", { origin: job.origin || "" });

  /* --- 3. comps --- */
  job.phase = "comps";
  job.compsSource = compsSource;
  if (canceled(job)) return;

  const saleMedia=new Map();
  let compsData;
  let subject;
  let geocode = null;
  let compsRadiusMiles = UW_RADIUS_MILES;
  // Same side of the main roads (shared/same-side.js): the map, and whether
  // the ring's own era band had to give way to keep the comps close.
  let barriersPromise = Promise.resolve(null);
  let barriers = null;
  let eraGivesWay = false;
  const startBarriers = (point, radiusMiles) => (deps?.fetchBarriers || fetchBarriers)({ subject: point, radiusMiles })
    .then((r) => {
      if (!r?.context) warnings.push(`street map: ${String(r?.error || "unavailable").slice(0, 160)} — side of the main roads not checked`);
      return r?.context || null;
    })
    .catch((e) => { warnings.push(`street map: ${String(e?.message || e).slice(0, 160)} — side of the main roads not checked`); return null; });
  if (compsSource === "zillow") {
    // Zillow search has no notion of a subject property, so we own that record:
    // coordinates from a free geocode, facts from the listing above.
    const geo = resolved;
    if (!geo) {
      throw Object.assign(new Error(`couldn't locate ${extraction.address} on the map`), { http: 404 });
    }
    // A centroid can sit a mile from the house, so the run continues — the
    // comps are still pulled, graded and priced, which is the expensive part
    // and the part a reviewer wants to see — but the gate below refuses to
    // publish an offer measured from a guess. See evaluateGates.
    geocode = geo;
    if (precisionRank(geo.precision) < PRECISION.street) {
      warnings.push(
        `${extraction.address} only resolved to its ${geo.precision === "zip" ? "ZIP code" : "city"} — ` +
        `comps are centred on ${geo.matched || "an approximate point"}`
      );
    }
    subject = {
      lat: geo.lat, lng: geo.lng,
      beds: facts?.beds ?? null, baths: facts?.baths ?? null,
      sqft: facts?.sqft ?? null, yearBuilt: facts?.yearBuilt ?? null,
      lotSqft: facts?.lotSqft ?? null,
      homeType: facts?.homeType ?? null,
      units: facts?.units ?? null,
      stories: null, subdivision: null, material: null,
    };
    got.subject = subject;
    // The main roads around the house (same-side check), fetched under the
    // comps pull — free, cached a day, and a map that won't load is a line on
    // the note: the comps then carry no side and rank as before.
    barriersPromise = startBarriers(geo, UW_RADIUS_LADDER[UW_RADIUS_LADDER.length - 1]);
    // The facts a search row doesn't carry — year built, lot, and for a
    // multifamily the unit count — bought for the most similar comps in the
    // ring with one batched detail lookup (fetchZillowFacts), cached across
    // rings so a widened search only pays for new rows. A triplex is still
    // comped against triplexes: its units come off the same rows.
    const factsCache = new Map();
    const enrichLimit = Number.isFinite(deps?.enrichCandidates) ? deps.enrichCandidates : UW_ENRICH_CANDIDATES;
    const enrichRing = async (data, radiusMiles) => {
      const comps = data.comps || [];
      const multi = subject.homeType === "MULTI_FAMILY" && subject.units > 0;
      const limit = multi ? MAX_FACT_LOOKUPS : enrichLimit;
      if (limit > 0 && comps.length) {
        const existing = multi ? comps : comps.filter(c => !newBuild(c));
        const sided = barriers ? markSides({ subject, comps: existing, context: barriers }) : existing;
        const ranked = multi ? comps : [...sided]
          .map((c) => ({ c, s: similarity(subject, { ...c, distance: c.distance ?? milesBetween(data.subject || {}, c) }, { radiusMiles }).score ?? -1 }))
          .sort((a, b) => b.s - a.s).map((x) => x.c);
        const need = ranked.slice(0, limit).filter((c) => !factsCache.has(streetKey(c.address)));
        if (need.length) {
          try {
            const found = await fetchZillowFacts(need.map((c) => c.address), apifyToken);
            for (const c of need) factsCache.set(streetKey(c.address), found.get(streetKey(c.address)) ?? null);
          } catch (e) {
            if (!warnings.some((w) => w.startsWith("comp facts"))) warnings.push(`comp facts (year built, lot): ${e.message}`);
          }
        }
      }
      for (const c of comps) {
        const f=factsCache.get(streetKey(c.address));
        if (f?.salePhotos && (f.lastSoldDate||f.sales?.[0]?.date)===c.saleDate && Number(f.lastSoldPrice||f.sales?.[0]?.price)===Number(c.price))
          saleMedia.set(c.id,{photos:f.salePhotos,description:f.description});
      }
      const enriched = mergeFacts(comps, factsCache);
      if (!multi) {
        job.resaleSamples=enriched.map(c=>resaleSample(c,factsCache.get(streetKey(c.address))?.sales)).filter(Boolean);
        return { ...data, comps: enriched };
      }
      const f = filterByUnits(enriched, subject.units);
      return { ...data, comps: f.comps, units: { subject: subject.units, matched: f.matched, dropped: f.dropped, unknown: f.unknown, keptUnknown: f.keptUnknown } };
    };
    const pullAt = async (radiusMiles) => enrichRing(await pullZillowComps({
      apifyToken,
      lat: geo.lat, lng: geo.lng,
      beds: subject.beds || 0, baths: subject.baths || 0, sqft: subject.sqft || 0,
      radiusMiles,
      // The widest ring is where thin markets (luxury, rural, manufactured)
      // end up; two years of sales there beats a hold.
      monthsBack: radiusMiles >= UW_RADIUS_LADDER[UW_RADIUS_LADDER.length - 1] ? UW_LAST_RING_MONTHS : 12,
      // Pool bands, not ARV bands. Everything that survives is still ranked by
      // the match scorecard, so the closest matches float to the top on their
      // own — this only decides what gets to be ranked at all.
      bedTolerance: UW_POOL_BEDS_TOLERANCE,
      bathTolerance: UW_POOL_BATHS_TOLERANCE,
      sqftPct: UW_POOL_SQFT_PCT,
      // Comp like for like: a condo is valued against condos. Null when the
      // listing didn't say, which falls back to excluding the types that are
      // wrong for a house.
      homeType: subject.homeType,
      subject,
    }), radiusMiles);
    // Half a mile first; wider only when that ring can't carry an ARV. "Usable"
    // is what the condition step will actually have to work with: comps the
    // price proxy calls renovated, or — for AI grading, which is priced per
    // comp and so runs once, on the final ring — comps inside the ring at all.
    const lastRing = UW_RADIUS_LADDER[UW_RADIUS_LADDER.length - 1];
    let priorRadius;
    for (const radius of UW_RADIUS_LADDER) {
      if (canceled(job)) return;
      compsRadiusMiles = radius;
      // The pull starts first and the map is awaited under it. The no-op catch
      // only stops a failed pull from counting as unhandled while the map is
      // still loading; `await pulled` below still throws it to the run.
      const pulled = pullAt(radius);
      pulled.catch(() => {});
      barriers = await barriersPromise;
      try {
        compsData = await pulled;
      } catch (error) {
        if (canceled(job)) return;
        if (savedUnderwriteMode(saved)!=="engine" || job.fill || job.full || job.anyKind || job.origin==="operator") throw error;
        if (compsData?.comps?.length && priorRadius && error?.providerStatus) {
          compsRadiusMiles=priorRadius;
          job.backupReason="Verify earlier sales before offering (wider search unavailable)";
          warnings.push(job.backupReason);
          break;
        }
        compsData = await recoverSearch({error,key:saved.compsApiKey,subject,address:extraction.address,pull:pullComps});
        job.compsSource="realestateapi";
        job.backupReason="Verify backup sales before offering (Zillow unavailable)";
        warnings.push(job.backupReason);
        compsRadiusMiles=1;
        break;
      }
      priorRadius=radius;
      // A full proxy stops the ladder; a gut check doesn't — it's what the
      // last ring settles for, not a reason to skip looking wider. Inside a
      // ring the era band gives way first (same-side houses outside it come
      // in, scored down for age): location before age, 2026-10-06.
      const usableAt = (giveWay) => {
        const ring = nearbyComps({
          compsData, subjectFacts: { ...subject, distance: undefined, saleDate: undefined },
          subjectAddress: extraction.address, radiusMiles: radius, barriers, eraGivesWay: giveWay,
        });
        const graded = compsCondition === "price" ? gradeByPriceProxy(ring, { subjectSqft: subject.sqft }) : null;
        return { ring, graded, usable: graded ? (graded.proxy.gutCheck ? 0 : graded.rehabbed.length) : ring.length };
      };
      let at = usableAt(false);
      eraGivesWay = false;
      if (at.usable < UW_MIN_REHABBED_COMPS && subject.yearBuilt) {
        const relaxed = usableAt(true);
        // A ring the era band emptied takes the same-side houses even when
        // they only make a gut check — a rough number off the sales next door
        // beats a hold (3037 Massey Rd, Everson, 2026-10-08: four 3/2s nearby,
        // all thrown out for being newer, and the agent heard "comps are thin").
        const gutOnly = (x) => Boolean(x.graded?.proxy?.gutCheck);
        const rescues = relaxed.usable >= UW_MIN_REHABBED_COMPS ||
          (at.usable === 0 && !gutOnly(at) && gutOnly(relaxed));
        if (relaxed.ring.length > at.ring.length && rescues) {
          warnings.push(`only ${at.ring.length} comp${at.ring.length === 1 ? "" : "s"} within ${radius} mi built inside ±${UW_POOL_YEAR_TOLERANCE} years — kept the search close and let in same-side houses outside that band`);
          at = relaxed;
          eraGivesWay = true;
        }
      }
      if (at.usable >= UW_MIN_REHABBED_COMPS || radius === lastRing) break;
      const found = at.graded ? at.graded.proxy.pool : at.ring.length;
      warnings.push(`only ${found} close match${found === 1 ? "" : "es"} within ${radius} mi — widened the search`);
    }
    if (compsData?.units) {
      const u = compsData.units;
      warnings.push(`comped as a ${u.subject}-unit: ${u.matched} confirmed match${u.matched === 1 ? "" : "es"}` +
        (u.dropped ? `, ${u.dropped} with a different unit count dropped` : "") +
        (u.keptUnknown && u.unknown ? `, ${u.unknown} unconfirmed kept (too few confirmed)` : ""));
    }
  } else {
    // widen:false is the point. The ladder in comps-pull.js is right for a
    // human who is told it fired; unattended, silently reaching five miles out
    // for comps would produce an ARV nobody agreed to.
    compsData = await pullComps({
      apiKey: compsApiKey,
      address: extraction.address,
      months: 12,
      widen: false,
    });
    // County records beat a scraped listing for the subject's own facts.
    subject = { ...(compsData.subject || {}) };
    if (subject.lat != null) barriers = await startBarriers(subject, UW_RADIUS_LADDER[UW_RADIUS_LADDER.length - 1]);
    for (const k of ["beds", "baths", "sqft", "yearBuilt", "homeType"]) {
      if (subject[k] == null && facts?.[k] != null) subject[k] = facts[k];
    }
  }
  // The side goes on the pulled comps themselves too, so the board the editor
  // opens on says "across Trosper Rd SW" where the run saw it — and says the
  // map didn't load when it didn't.
  if (compsData) {
    const sideFrom = compsData.subject?.lat != null ? compsData.subject : subject;
    compsData = { ...compsData,
      comps: markSides({ subject: sideFrom, comps: compsData.comps || [], context: barriers }),
      sides: barriers ? { status: "ok" } : { status: "unavailable" } };
  }
  const subjectFacts = { ...subject, distance: undefined, saleDate: undefined };
  const nearby = nearbyComps({ compsData, subjectFacts, subjectAddress: extraction.address, radiusMiles: compsRadiusMiles, barriers, eraGivesWay });
  if (compsCondition==="price" && saleMedia.size && !job.backupReason && !conflicts.length &&
      !job.fill && !job.reviewOnly && savedUnderwriteMode(saved)==="engine" && engineLive(saved)) {
    try {
      const verified=await verifyBorderline({subject,address:extraction.address,pool:nearby,media:saleMedia,
        grade:comps=>gradeCompConditions({subjectAddress:extraction.address,comps,aiApiKey,requirePhotos:true})});
      for (const c of [...nearby,...compsData.comps]) if (verified.includes(c.id)) {
        c.verifiedRemodel=true;
        c.photoVerified=true;
      }
    } catch { warnings.push("Comparable photo check unavailable. Kept original evidence."); }
  }
  job.compsRadiusMiles = compsRadiusMiles;
  Object.assign(got, { subject, compsData, nearby });

  // No size on the listing: a rough number takes the comps' middle size
  // (roughNumber, below) rather than holding. The search already ran with no
  // size band; this only gives the ARV and the repair budget a size to work
  // to, and the offer says where it came from.
  const roughOn = !job.fill && roughNumbersOn(saved);
  let sqftSource = Number(subject?.sqft) > 0 ? "listing" : null;
  let sqftFilled = 0;
  // Not for a house nothing is known about: that is the address to check
  // (NO_HOUSE_RECORD), and a size borrowed from the comps would hide it.
  if (roughOn && subject && subject.lat != null && !(Number(subject.sqft) > 0) && knowsTheHouse(subject)) {
    sqftFilled = medianSqft(nearby.length ? nearby : compsData?.comps || []);
    if (sqftFilled > 0) {
      subject.sqft = sqftFilled;
      sqftSource = "comps";
      warnings.push(`square footage unknown — used the comps' middle size, ${sqftFilled.toLocaleString("en-US")} sqft, for a rough number`);
    }
  }

  // The buyer-view checks' two lookups start here and run under the grading
  // and the photo scan: the street (OpenStreetMap, free, ~2 s) and today's
  // listings (one more Zillow pull, ~$0.15). Either one failing is a line on
  // the note, never a hold — the run prices without it.
  const checks = checksFor(saved, { force: job.forceChecks });
  const point = facts?.point || (subject?.lat != null ? { lat: subject.lat, lng: subject.lng } : null);
  const sitePromise = checks?.site.enabled && point
    ? (deps?.checkSite || checkSite)({
        subject: { ...point, address: extraction.address, precision: facts?.point ? "address" : (geocode?.precision || "address") },
        // Most similar first: the ARV comps come from the top handful, and the
        // street check measures only the first dozen (one small box).
        comps: [...nearby].sort((a, b) => (b.similarity?.score ?? -1) - (a.similarity?.score ?? -1))
          .map((c) => ({ id: c.id, lat: c.lat, lng: c.lng, address: c.address })),
        t: checks.site,
      }).catch((e) => ({ status: "unavailable", subject: { flags: {}, nearest: null }, comps: {}, error: String(e?.message || e) }))
    : Promise.resolve(null);
  const activesPromise = checks?.actives.enabled && job.compsSource === "zillow" && point
    ? (deps?.pullActives || pullZillowActives)({
        apifyToken, lat: point.lat, lng: point.lng, radiusMiles: checks.actives.radiusMiles,
        beds: Number(subject.beds) || 0, baths: Number(subject.baths) || 0, sqft: Number(subject.sqft) || 0,
        homeType: subject.homeType || null, includePending: checks.actives.includePending,
      }).then((r) => r?.listings || []).catch((e) => { warnings.push(`listings: ${String(e?.message || e).slice(0, 160)}`); return null; })
    : Promise.resolve(undefined);

  /* --- 4. condition --- */
  job.phase = "grading";
  job.conditionSource = compsCondition;
  if (canceled(job)) return;

  let grades = {};
  let rehabbed = [];
  let proxy = null;
  if (compsCondition === "price") {
    // Two questions, two pools — this is the part worth understanding.
    //
    //   "Where is the top of the local $/sqft distribution?" needs BREADTH.
    //   Ranking is scale-free once you divide by floor area, so a 4-bed two
    //   doors down tells you plenty about what a renovated house fetches here.
    //
    //   "Which comps carry the ARV?" needs TIGHTNESS — the closest matches to
    //   this specific house.
    //
    // Running both off one tight set was the bug: tight enough to defend an
    // ARV is too tight to have a distribution, and the proxy just refused. So
    // the wide pool establishes the renovated tier, and the ARV then takes the
    // best-MATCHING comps from inside that tier — compareByMatch already
    // scores beds, baths, size, era and distance, so the tightening is done by
    // the scorecard rather than by another set of hand-tuned bands.
    let sides;
    ({ grades, rehabbed, proxy, sides } = gradeByPriceProxy(nearby, { subjectSqft: subject.sqft }));
    if (sides?.acrossUsed) {
      warnings.push(`only ${sides.sameSide} comp${sides.sameSide === 1 ? "" : "s"} on this side of the main roads — ${sides.acrossUsed} from across ${sides.acrossUsed === 1 ? "one" : "them"} judged too`);
    }
  } else {
    const candidates = nearby.slice(0, UW_GRADE_CANDIDATES);
    if (candidates.length) {
      try {
        const out = await gradeComps({
          subjectAddress: extraction.address,
          comps: candidates.map((c) => ({
            id: c.id, address: c.address, price: c.price, sqft: c.sqft,
            beds: c.beds, baths: c.baths, saleDate: c.saleDate,
          })),
          aiApiKey,
          apifyToken,
        });
        grades = Object.fromEntries(
          Object.entries(out.grades || {}).map(([id, g]) => [id, { ...g, source: "ai" }])
        );
        for (const f of out.failed || []) warnings.push(`comp ${f.id}: ${f.reason}`);
      } catch (e) {
        throw anthropicErrorToHttp(e);
      }
    }
    rehabbed = candidates
      .filter((c) => ARV_CONDITIONS.has(grades[c.id]?.condition))
      .slice(0, UW_MAX_ARV_COMPS);
  }

  if (compsCondition === "price" && !proxy?.gutCheck) {
    const strong = supportedSales(subject, nearby, extraction.address);
    if (strong.length >= UW_MIN_REHABBED_COMPS) {
      rehabbed = strong.slice(0, UW_MAX_ARV_COMPS).map(c=>({...c,conditionSource:"listing",condition:"renovated"}));
      proxy.reason = `${rehabbed.length} comparable renovated sales supported by listings`;
      for (const c of rehabbed) grades[c.id] = {condition:"renovated", confidence:"high", source:"listing", note:proxy.reason};
    }
  }
  const verifiedSales = supportedSales(subject, rehabbed, extraction.address);
  job.saleEvidence={selected:rehabbed.length,verified:verifiedSales.length,
    range: saleRange(subject, verifiedSales), gap: evidenceGap(subject, rehabbed, verifiedSales),
    photos:rehabbed.filter(c=>c.photoVerified).length};
  job.compsUsed = rehabbed.map((c) => ({
    address: c.address, price: c.price, sqft: c.sqft, distance: c.distance,
    saleDate: c.saleDate, condition: grades[c.id]?.condition || null,
    similarity: c.similarity?.score ?? null, yearBuilt: c.yearBuilt ?? null,
  }));
  Object.assign(got, { grades, rehabbed });
  // The read-out that tunes the dials: how similar the evidence was, and how
  // much of the ring got its facts. Informational — never a hold.
  if (rehabbed.length) {
    const sims = rehabbed.map((c) => c.similarity?.score).filter((v) => v != null);
    const withYear = nearby.filter((c) => c.yearBuilt).length;
    const across = nearby.filter(isAcross).length;
    warnings.push(`comps: ${nearby.length} in the ring, ${withYear} with a year built` +
      (barriers ? `, ${across} across a main road` : "") +
      (sims.length ? `, ARV set match ${Math.round(sims.reduce((t, v) => t + v, 0) / sims.length)}` : ""));
  }

  /* --- 5. ARV --- */
  job.phase = "arv";
  if (canceled(job)) return;

  const subjectSqft = Number(subject.sqft) || 0;
  // The time trend comes off the WHOLE ring — the four ARV comps are too few
  // to say which way the market moved — and each sale is brought to today
  // before the median. The comps carry their similarity, so the median leans
  // on the closest matches.
  const arvComps = rehabbed.map((c) => ({ ...c, condition: grades[c.id]?.condition }));
  const ringTrend = timeTrend(nearby);
  let arv = rehabbed.length
    ? deriveArv({
        comps: arvComps,
        subjectSqft,
        subjectYearBuilt: Number(subject.yearBuilt) || 0,
        adjustments: [],
        trend: ringTrend,
      })
    : null;
  // A widened search is said out loud wherever the ARV's basis is shown —
  // the note, the offer, the editor — so nobody reads a one-mile ARV as a
  // half-mile one. A function, because the buyer-view checks derive the ARV
  // again and the prefixes must survive that.
  const acrossInArv = rehabbed.filter(isAcross);
  const withPrefixes = (a) => {
    if (a && compsRadiusMiles > UW_RADIUS_MILES) a.basis = `${a.basis} — comps widened to ${compsRadiusMiles} mi`;
    if (a && acrossInArv.length) a.basis = `${a.basis} — ${acrossInArv.length} ${acrossLabel(acrossInArv[0])}${acrossInArv.length > 1 ? " or another main road" : ""}`;
    if (a && proxy?.gutCheck) a.basis = `gut check on ${rehabbed.length} comps — ${a.basis}`;
    return a;
  };
  withPrefixes(arv);
  job.arv = arv?.arv ?? null;
  job.arvBasis = arv?.basis || "";
  got.arv = arv;

  /* --- what the agent told us (read before the scope, so it can be skipped) --- */
  // Their value and repairs (for the rescue below), and whether they described
  // the work (for the photo gate).
  const contactEvents = job.contactId && typeof store?.listContactEvents === "function"
    ? await store.listContactEvents(locationId, job.contactId, { limit: 200 }).catch(() => [])
    : [];
  const dossier = propertyDossier(contactEvents || [], extraction.address);
  const theirArv = Math.round(Number(dossier?.have?.arv?.value) || 0);
  const theirRehab = Math.round(Number(dossier?.have?.rehab?.value) || 0);
  // Same street-level match as the dossier: the thread's spelling of the
  // address rarely carries the ZIP the listing record does.
  const describedWork = (contactEvents || []).some((e) => e?.type === "property_details" && e.address
    && (addressKey(e.address) === addressKey(extraction.address) || sameHouse(e.address, extraction.address)));

  /* --- 6. rehab --- */
  job.phase = "rehab";
  if (canceled(job)) return;

  const beds = Number(subject.beds) || 0;
  const baths = Number(subject.baths) || 0;
  const sqft = subjectSqft;
  const yearBuilt = Number(subject.yearBuilt) || 0;

  let scan = null;
  let rehabState = seedRoomCounts(undefined, { beds, baths });
  let repairs = 0;
  let scope = [];
  got.rehabState = rehabState;
  if (photos.length && shouldScanPhotos({ arv: arv?.arv || 0, theirArv, theirRehab, describedWork, fill: job.fill })) {
    try {
      scan = await (deps?.scanPhotos || scanRehabFromPhotos)({
        locationId, address: extraction.address, photos, listing,
        subject: { beds: beds || null, baths: baths || null, sqft: sqft || null, yearBuilt: yearBuilt || null },
        aiApiKey,
      });
      job.photosAnalyzed = scan.photosAnalyzed ?? photos.length;
      if (scan.reused) job.warnings.push("Reused a matching photo scan from the past day");
      if (job.photosAnalyzed < photos.length) job.warnings.push(`Scanned ${job.photosAnalyzed} distinct photos of ${photos.length} listed`);
      rehabState = applyScanSuggestion(rehabState, scan, { photosAnalyzed: job.photosAnalyzed });
      const priced = priceScope(rehabState, sqft);
      scope = priced.lines;
      repairs = priced.total;
      Object.assign(got, { rehabState, scope, repairs });
    } catch (e) {
      throw anthropicErrorToHttp(e);
    }
  }

  /* --- what the agent said the work is (shared/rehab-catalog.js gutSignal) --- */
  // "Perhaps a tear down", "it's all lath and plaster": the scope is held to
  // the gut tier, not trimmed to the heavy band (3831 Bagley Ave N went out
  // at $102K on a house its agent called a possible teardown, 2026-10-13).
  if (threadText == null && job.contactId) {
    try {
      threadText = (await buildTranscript(client, locationId, job.contactId, {
        maxConversations: 2, maxPagesPerConvo: 1, maxMessages: 60, maxChars: 16000, maxCallTranscripts: 0,
      })).text || "";
    } catch { threadText = ""; }
  }
  const agentSaid = [job.message || "", String(threadText || "").split("\n").filter((l) => /\bTHEM\b/.test(l)).join("\n")].filter(Boolean).join("\n");
  const gut = gutSignal({ said: agentSaid, remarks: listing?.remarks || "", areas: scan ? rehabState?.aiResult?.areas || [] : [] });

  /* --- the buyer's view (shared/underwrite-checks.js) --- */
  // The same house a buyer will price: its street, its size on the record,
  // what the comps have that it doesn't, what similar houses list for today,
  // and the scope a buyer would budget. Off unless switched on (or forced by
  // a backtest). Nothing here holds a run: a lookup that failed is a line on
  // the note, and the scope never goes past the heavy band.
  let checksSummary = null;
  let checksContext = null;
  if (checks) {
    const [site, actives] = await Promise.all([sitePromise, activesPromise]);
    if (site?.status === "unavailable") warnings.push(`street not checked${site.error ? ` (${String(site.error).slice(0, 80)})` : ""}`);
    const declined = job.declined || await declinedFromDraft(store, job.replaceOfferId);
    const view = buyerView({
      checks, address: extraction.address,
      subject: { sqft: subject.sqft, beds: subject.beds, baths: subject.baths, yearBuilt: subject.yearBuilt, lotSqft: subject.lotSqft },
      house: facts?.house || null, remarks: listing?.remarks || "",
      comps: arvComps, sqft: subjectSqft, trend: ringTrend,
      site, actives, areas: scan ? rehabState.aiResult?.areas || [] : [], contents: scan ? rehabState.aiResult?.contents || "none" : "none",
      rehabState: scan ? rehabState : null, declined, said: agentSaid,
    });
    if (view) {
      job.checksBefore = { arv: arv?.arv ?? null, repairs };
      if (view.arv) {
        arv = withPrefixes(view.arv);
        job.arv = arv.arv;
        job.arvBasis = arv.basis || "";
        got.arv = arv;
      }
      if (view.rehab?.rows?.length) {
        rehabState = withAllowance(rehabState, view.rehab.rows);
        const priced = priceScope(rehabState, sqft);
        scope = priced.lines;
        repairs = priced.total;
        Object.assign(got, { rehabState, scope, repairs });
      }
      checksSummary = view.summary;
      job.checks = view.summary;
      got.checks = view.summary;
    }
    // What the editor needs to rebuild the same lines when a person opens
    // this run: the street report, today's listings, the listing's words and
    // what was removed before.
    checksContext = {
      site: site || null, actives: Array.isArray(actives) ? actives : undefined,
      listing: listing ? { remarks: listing.remarks || "", status: listing.status || null } : null,
      declined: view?.summary?.declined || null,
    };
  }

  /* --- Matt's calibration (shared/calibration.js, 2026-10-15) --- */
  // Applied from Lessons, off his own revisions: the ARV comes off by the
  // share he takes off it, and the scanned rehab is never under his $/sqft for
  // the house's era — an allowance line up to the heavy band's top, never past
  // it, so it can't hold a run. Absent: nothing changes.
  if (saved?.underwriteCalibration) {
    const cal = calibrate({ calibration: saved.underwriteCalibration, arv: arv?.arv || 0, repairs, sqft, yearBuilt, heavyTop: heavyCeiling(sqft) });
    if (cal.arvCutPct && arv) {
      arv = { ...arv, arv: cal.arv, basis: `${arv.basis || ""} — ${cal.arvNote}`.replace(/^ — /, "") };
      job.arv = arv.arv;
      job.arvBasis = arv.basis;
      got.arv = arv;
    }
    if (cal.repairsAdd > 0 && scan) {
      const contingency = 1 + (Number(rehabState?.contingency) || 0) / 100;
      const row = { id: "calibration_floor", key: "calibration_floor", label: cal.repairsNote, cost: Math.ceil(cal.repairsAdd / contingency / 100) * 100 };
      rehabState = withAllowance(rehabState, [...(rehabState.allowance || []), row]);
      const priced = priceScope(rehabState, sqft);
      scope = priced.lines;
      repairs = priced.total;
      Object.assign(got, { rehabState, scope, repairs });
      warnings.push(cal.repairsNote);
    }
    job.calibration = { arvCutPct: cal.arvCutPct, floorPsf: cal.floorPsf, repairsAdded: cal.repairsAdd > 0 && scan ? cal.repairsAdd : 0 };
  }

  /* --- the gut tier, whether or not the buyer-view checks ran --- */
  if (gut && scan && sqft > 0) {
    const floorAt = gutRehab(sqft);
    if (repairs < floorAt) {
      const contingency = 1 + (Number(rehabState?.contingency) || 0) / 100;
      const row = { id: "gut_floor", key: "gut_floor", label: `Full gut at $${GUT_PER_SQFT}/sqft`, cost: Math.ceil((floorAt - repairs) / contingency / 100) * 100 };
      rehabState = withAllowance(rehabState, [...(rehabState.allowance || []).filter((r) => r.key !== "gut_floor"), row]);
      const priced = priceScope(rehabState, sqft);
      scope = priced.lines;
      repairs = priced.total;
      Object.assign(got, { rehabState, scope, repairs });
    }
    warnings.push(`rehab at the gut tier (${fmtMoney(gutRehab(sqft))}, $${GUT_PER_SQFT}/sqft): ${gut.why}`);
    job.gut = { why: gut.why, source: gut.source, floor: floorAt };
  }

  /* --- the offer engine v2, in the shadow: the run's own comps and scope --- */
  // Engine mode prices at its own ending below (engineFinish), once.
  const engineEnding = savedUnderwriteMode(saved) === "engine" && !job.fill && !job.full && !job.anyKind && job.origin !== "operator";
  if (!engineEnding) await shadowPrice({ store, locationId, saved, job, address: extraction.address, listing, facts: subject,
    comps: arv?.arv ? { arv: arv.arv, n: rehabbed.length } : null, scope: scan ? { total: repairs, photos: job.photosAnalyzed } : null,
    listPrice: job.listPrice || (extraction.source === "conversation" ? Number(extraction.askingPrice) || 0 : 0) });

  /* --- the gates --- */
  const gate = evaluateGates({
    extraction, subject, rehabbedComps: rehabbed, arv, describedWork, gut,
    photosAnalyzed: job.photosAnalyzed, scan, repairs, proxy, geocode, compsRadiusMiles,
    compsPool: { rows: compsData?.rows ?? null, pulled: compsData?.pulled ?? null, kept: nearby.length, radiusMiles: compsRadiusMiles },
  });

  const partial = {
    compsData, subject, subjectSqft: sqft, nearby, grades, rehabbed,
    arv, rehabState, scope, repairs, listing, photosCount, checks: checksSummary, checksContext,
  };

  if (job.fill) {
    job.snapshot = buildSnapshot({
      extraction, partial,
      contact: { id: job.contactId, name: job.contactName || "", phone: "", email: "" },
    });
    job.held = gate.ok ? [] : gate.held;
    job.status = "done";
    job.phase = "";
    job.repairs = repairs;
    job.finishedAt = new Date().toISOString();
    await setTag(client, job.contactId, UW_TAGS.done, warnings);
    await note(client, job.contactId,
      `Auto-underwrite from the offer form for ${extraction.address}: ARV ${fmtMoney(arv?.arv || 0)}` +
      (job.arvBasis ? ` (${job.arvBasis})` : "") + `, repairs ${fmtMoney(repairs)} from ${job.photosAnalyzed} listing photos.` +
      (gate.ok ? "" : ` Flagged: ${gate.held.join("; ")}.`),
      warnings);
    return;
  }

  /* --- engine mode (autoUnderwriteMode "engine", 2026-11-04) --- */
  // Our own comps and photo scope, on every house the conversation names, feed the offer engine;
  // Bricked is asked only when our read can't carry the ARV, at most pricingV2.brickedPerDay a day.
  // The old machine never makes its own offer here: grade A goes live through the engine (liveA),
  // anything else is a draft with our comps and scope on it for Matt.
  if (engineEnding) {
    // How far the comps reached (audit 2026-11-09): an ARV carried only by price-guessed comps
    // that went past the first ring, across a main road or past the era band is not sure.
    // `listing`: the ARV comps confirmed renovated by their own listings (or graded by the AI).
    const reach = {
      listing: compsCondition === "ai" ? rehabbed.length : rehabbed.filter((c) => c.conditionSource === "listing").length,
      radius: compsRadiusMiles, acrossInArv: acrossInArv.length, eraGivesWay: Boolean(eraGivesWay), gutCheck: Boolean(proxy?.gutCheck),
    };
    // A size borrowed from the comps is a guess about this house, as an unknown one is.
    const sizeHeld = sqftSource === "comps" ? [`the house's own size isn't on record: ${sqftFilled.toLocaleString("en-US")} sqft was borrowed from the comps`] : [];
    return engineFinish(job, ctx, { extraction, partial, listing, subject, arv, rehabbed, scan, repairs, photos,
      dataHeld: [...gate.data, ...sizeHeld, ...conflicts], areas: scan ? rehabState.aiResult?.areas || [] : [], reach, thread: threadText || "", dossier });
  }

  // Our numbers are stuck, but the agent gave us theirs: price on them,
  // bounded, and say so everywhere the number shows (agentNumbersRescue).
  let arvForOffer = arv?.arv || 0;
  // The cap for their value is any list price we know — the listing's, the
  // one the sweep or the workflow handed over, or the one in the message.
  // With only `job.listPrice` a rescue on a house with no live listing (Helen
  // Hendricks' park home, 2026-09-15) had nothing to bound against and never ran.
  const rescueCap = job.listPrice || job.suppliedAskingPrice || (Number(extraction.askingPrice) || 0);
  const rescued = gate.ok ? null : agentNumbersRescue({
    held: gate.held, theirArv, theirRehab, ourArv: arvForOffer, repairs, listPrice: rescueCap, sqft,
    ceiling: checksSummary?.cap?.status === "ok" ? checksSummary.cap.amount : 0,
    cutPct: (checksSummary?.arv?.adjustments || []).filter((a) => a.pct < 0).reduce((t, a) => t + a.pct, 0),
    repairFloor: checksSummary?.rehab?.after || 0,
  });
  if (rescued) {
    arvForOffer = rescued.value;
    repairs = rescued.fix;
    job.arvBasis = rescued.basis;
    // A held reason on the job is what makes the conversation float this as a
    // rough number off their figures rather than lead with it confidently.
    job.agentNumbers = true;
    warnings.push(rescued.basis);
  }
  // Still held, and nothing of theirs to price on: a rough first pass on
  // what we have, when every hold is one it may go past (roughNumber). A size
  // taken from the comps makes the number rough even when nothing else held.
  const sqftHeld = "the subject's square footage is unknown — comps can't be size-matched and the ARV can't be size-adjusted";
  const said = [dossier?.have?.condition?.value, dossier?.have?.workNeeded?.value, listing?.remarks, gut ? agentSaid : ""].filter(Boolean).join(" ");
  let rough = null;
  if (roughOn && !rescued) {
    if (!gate.ok) rough = roughNumber({ held: gate.held, arv: arvForOffer, sqft, repairs, said, listPrice: rescueCap });
    else if (sqftFilled) rough = { fix: repairs, tier: null, repairsSource: "scan", reasons: [] };
    if (rough && sqftFilled) rough.reasons = [`${sqftHeld.split(" — ")[0]} — priced on the comps' middle size, ${sqftFilled.toLocaleString("en-US")} sqft`, ...rough.reasons];
    if (rough && !(rough.fix > 0)) rough = null;
  }
  if (rough) {
    repairs = rough.fix;
    job.arvBasis = `rough first pass — ${String(rough.reasons[0] || "").split(" — ")[0]}${job.arvBasis ? ` — ${job.arvBasis}` : ""}`;
    job.rough = true;
    warnings.push(`rough number: ${rough.reasons.map((r) => String(r).split(" — ")[0]).join("; ")}` +
      (rough.repairsSource === "tier" ? ` — repairs budgeted at the top of the ${rough.tier} band, ${fmtMoney(rough.fix)}` : ""));
  }
  // Their value under ours prices the house; their repairs over ours are
  // budgeted (theirNumbersBound). After the rescue and the rough pass, so
  // whichever number they made, the agent's own figures bound it.
  const bound = theirNumbersBound({ arv: arvForOffer, repairs, theirArv, theirRehab });
  let agentValue = null;
  if (bound.arvLowered) {
    const k = (v) => `${Math.round(v / 1000)}k`;
    agentValue = { theirs: bound.arv, ours: arvForOffer };
    warnings.push(`priced on their ${k(bound.arv)} value — our comps read ${k(arvForOffer)}`);
    job.arvBasis = `their ${k(bound.arv)} value (our comps read ${k(arvForOffer)})${job.arvBasis ? ` — ${job.arvBasis}` : ""}`;
    arvForOffer = bound.arv;
  }
  if (bound.repairsRaised) {
    warnings.push(`repairs at their ${fmtMoney(bound.repairs)} — we had ${fmtMoney(repairs)}`);
    repairs = bound.repairs;
  }
  // Held after all: a size the comps lent is not a size we know — say so.
  // Nor is a house two things disagree about, on a run nobody pressed.
  const clashes = personStarted(job) ? [] : conflicts;
  const heldReasons = [...clashes, ...(sqftFilled && !gate.ok ? [sqftHeld, ...gate.held] : gate.held)];
  // Manufactured homes and luxury listings are priced, but aren't the core.
  const nonCore = String(subject?.homeType || "").toUpperCase() === "MANUFACTURED" || (job.listPrice || 0) >= UW_NON_CORE_LIST;
  const cleared = !clashes.length && ((gate.ok && !sqftFilled) || Boolean(rescued) || Boolean(rough));

  if (!cleared || job.dryRun || !AUTO_UNDERWRITE_ENABLED) {
    const held = cleared
      ? [AUTO_UNDERWRITE_ENABLED ? "dry run — nothing was published" : "AUTO_UNDERWRITE_ENABLED is not set on the broker"]
      : heldReasons;
    return finishHeld(job, ctx, { extraction, held, partial, cleared });
  }

  /* --- 6. create --- */
  job.phase = "creating";
  if (canceled(job)) return;
  if (typeof deps?.createOffer !== "function") {
    throw new Error("auto-underwrite was wired without a createOffer dependency");
  }

  // Never above a share of the list price. The list price is the Zillow
  // listing's, else an asking price the agent's text named (a number the
  // workflow or a counter supplied is the seller's floor, not a list price).
  const listForCap = job.listPrice || (extraction.source === "conversation" ? Number(extraction.askingPrice) || 0 : 0);
  const pctOfList = Number(saved?.maxOfferPctOfList) > 0 ? Number(saved.maxOfferPctOfList) : UW_MAX_PCT_OF_LIST;
  let listCap = { capped: false, amount: 0, cap: 0 };
  let overList = "";
  if (listForCap > 0) {
    try {
      const expected = calculateOffers(
        { address: extraction.address, arv: arvForOffer, repairs, askingPrice: listForCap, priceOverride: 0 },
        { ...(saved || {}), underwriteMode: UW_MODE },
      ).offers.cash.amount;
      overList = overListHold({ cash: expected, listPrice: listForCap });
      listCap = capToList({ cash: expected, listPrice: listForCap, pct: pctOfList });
      if (listCap.capped) {
        warnings.push(`our number (${fmtMoney(expected)}) was over ${pctOfList}% of the ${fmtMoney(listForCap)} list price — capped at ${fmtMoney(listCap.cap)}`);
        job.listCapped = { listPrice: listForCap, pct: pctOfList, cap: listCap.cap, uncapped: Math.round(expected) };
      }
    } catch (e) {
      warnings.push(`list-price cap not checked: ${String(e?.message || e).slice(0, 120)}`);
    }
  }
  if (overList) return finishHeld(job, ctx, { extraction, held: [overList], partial });
  // Again at the last step: the bot's pass can land while the comps and the
  // photo scan run (31 N Colony Surf Dr, 2026-10-13).
  if (await stopForThread(job, ctx, extraction.address)) return;
  // One house, one underwrite (audit 2026-11-09): another run of this agent's house may have made
  // its row while this one ran.
  if (!job.fill && await siblingFinished(job, ctx, extraction.address)) return;

  const result = await deps.createOffer({
    locationId,
    client,
    body: {
      contactId: job.contactId,
      inputs: {
        address: extraction.address,
        arv: arvForOffer,
        repairs,
        askingPrice: listForCap || extraction.askingPrice || 0,
        ...(listCap.capped ? { priceOverride: listCap.cap } : {}),
      },
      settings: { ...(saved || {}), underwriteMode: UW_MODE },
      scope,
      snapshot: buildSnapshot({
        extraction,
        partial,
        contact: { id: job.contactId, name: job.contactName || "", phone: "", email: "" },
      }),
    },
  });

  const offer = result.offer;
  offer.autoUnderwrite = {
    ...auditTrail(job, extraction, rescued || rough ? { ok: false } : gate),
    ...(rescued ? { basis: "agent_numbers", rescuedFrom: gate.held.slice(0, 4) } : {}),
    // A rough first pass: priced, floated as a range that says so, never paper
    // on its own (shared/paper-follows.js), re-run on their numbers.
    ...(rough ? { basis: "rough", rough: rough.reasons.slice(0, 6), numberConfidence: "low",
      ...(sqftSource ? { sqftSource } : {}), repairsSource: rough.repairsSource, ...(rough.tier ? { repairsTier: rough.tier } : {}) } : {}),
    ...(nonCore ? { nonCore: true } : {}),
    ...(agentValue ? { agentValue } : {}),
  };
  // Off-market (shared/off-market.js): the agent said so, or Zillow shows it
  // coming soon or not listed. Our best deals — marked the moment they land.
  // A mark you set by hand is never overwritten.
  // How the house came to us (shared/lead-source.js): the listing we opened
  // with, or one the agent brought — what the Desk's call row keys on.
  const lead = await leadFor(job, ctx, offer.address || extraction.address, contactEvents);
  if (lead) offer.autoUnderwrite.leadSource = lead.source;
  // A house the agent brought: does the seller's own number leave our fee
  // under what a flipper pays? A flag for the Desk's call, never a send.
  if (lead?.source === "agent_brought") {
    const ceiling = buyerCeiling({ offer: { ...offer, arv: offer.calc?.inputs?.arv, repairs: offer.calc?.inputs?.repairs }, settings: saved || {}, fee: 0 });
    const check = ceiling.computable ? theirNumberCheck({ seller: extraction.askingPrice || job.askingPrice, ceiling: ceiling.noFee }) : null;
    if (check) offer.autoUnderwrite.theirNumber = check;
  }
  const offSignal = job.offMarketCue || offMarketSignals({ listing: got.listing, agentBrought: lead?.source === "agent_brought" });
  if (offSignal && offer.offMarket?.by !== "you") {
    offer.offMarket = { ...offSignal, by: "machine", at: new Date().toISOString() };
    if (job.contactId) await addTag(client, job.contactId, OFF_MARKET_TAG, warnings);
  }
  await store.updateOffer(offer.id, offer).catch(() => {});
  if (rescued) job.held = [rescued.basis];
  // A held reason on the job is what makes the conversation float it as rough.
  if (rough) job.held = [job.arvBasis];

  job.status = "done";
  job.phase = "";
  job.offerId = offer.id;
  job.offerUrl = offer.pdfUrl || null;
  job.cashAmount = offer.cashAmount ?? null;
  job.repairs = repairs;
  job.finishedAt = new Date().toISOString();
  warnings.push(...(result.warnings || []));
  // The retry landed a real offer; the draft the failed attempt left is now
  // a stale copy of the same house sitting beside it in History.
  if (job.replaceOfferId && job.replaceOfferId !== offer.id) {
    try {
      const prior = await store.getOffer?.(job.replaceOfferId);
      if (prior?.status === "draft" && prior.locationId === locationId && !keepsTheirWork(job, prior)) await store.deleteOffer(prior.id || job.replaceOfferId);
    } catch (e) {
      warnings.push(`old draft not removed: ${String(e?.message || e).slice(0, 120)}`);
    }
  }

  await setTag(client, job.contactId, UW_TAGS.done, warnings);
  await note(client, job.contactId, doneNote(job, rescued || agentValue ? { ...(arv || {}), arv: arvForOffer } : arv, repairs), warnings);
  await recordRun(job, ctx, "underwrite_done", { cashAmount: job.cashAmount, arv: arvForOffer ?? job.arv ?? null, repairs: job.repairs ?? null, ...(job.held?.length ? { rough: job.held.map(String).slice(0, 3) } : {}) });

  // Numbers are back: the Conversation AI may float them to the agent as a
  // soft number before the formal offer goes. Wired by the route; a failure
  // here is a warning on the run, never a failed underwrite.
  if (typeof deps?.onOfferCreated === "function") {
    try { await deps.onOfferCreated({ offer, job }); }
    catch (e) { warnings.push(`realm check: ${String(e?.message || e).slice(0, 120)}`); }
  }
}

// Every full address we already tie to this agent: the listing hook at
// import, the outreach text, subject-property writes, their own property
// details, every listing of theirs we pulled from RentCast, and the houses
// in our offer book with them. Any of these on the same street line as a
// shorthand address IS that address. The listings and the offers were missing
// until 2026-10-14: a check-in about "5413 Welfare Ave NE" (a RentCast listing
// we held with its city and ZIP) held as "couldn't locate", and the agent was
// asked to confirm the full address.
export async function knownAddressesFor({ store, locationId, contactId }) {
  if (!contactId) return [];
  const full = (a) => { const t = String(a || "").trim(); return t && /,/.test(t) ? t : ""; };
  const [events, listings, offers, hooks] = await Promise.all([
    typeof store?.listContactEvents === "function" ? store.listContactEvents(locationId, contactId, { limit: 300 }).catch(() => []) : [],
    typeof store?.listContactListingAddresses === "function" ? store.listContactListingAddresses(locationId, contactId).catch(() => []) : [],
    typeof store?.listOffers === "function" ? store.listOffers(locationId, { contactId, limit: 50, lean: true }).catch(() => []) : [],
    typeof store?.listOutreachHooks === "function" ? store.listOutreachHooks(locationId, { contactId }).catch(() => []) : [],
  ]);
  return [...new Set([
    ...(events || []).map((e) => full(e?.address)),
    ...(listings || []).map(full),
    ...(offers || []).map((o) => full(o?.address)),
    ...(hooks || []).map((h) => full(h?.address)),
  ].filter(Boolean))];
}

// The ways to finish a shorthand line from what the contact record already
// knows, best first (completeAddress): a full address we hold on the same
// street, then the contact's city, then their outreach county, then the line.
export async function addressVariantsFor({ store, locationId, contactId, contact, raw, fieldAddress = "" }) {
  return completeAddress(raw, {
    candidates: [fieldAddress, ...(await knownAddressesFor({ store, locationId, contactId }))],
    city: contact?.city || "", state: contact?.state || "", county: countyFromTags(contact?.tags),
  });
}

/**
 * fullAddressFor({ client, store, locationId, contact, raw }) → "street, City, ST zip" | raw
 *
 * A new offer from a contact used to open on the shorthand street the GHL
 * field holds ("4410 N Mullen"), and the city, state and ZIP were typed by
 * hand every time (Matt, 2026-10-23). The same completion auto-underwrite
 * runs, confirmed by the geocoder at street-address precision, whose match
 * carries the ZIP. Nothing geocodes: the best completion that names a city.
 * No line: the contact's Subject Property.
 */
export async function fullAddressFor({ client, store, locationId, contact, raw = "", geocode = geocodeAddress }) {
  const contactId = contact?.id || "";
  const fieldAddress = await readSubjectProperty(client, locationId, contact, { store, contactId });
  const line = String(raw || "").trim() || fieldAddress;
  if (!line) return "";
  // The shorthand field rarely carries the suffix ("4410 N Mullen"), and
  // completeAddress pairs exact streets only, so a held full address that
  // differs by just its "St" goes first here.
  const known = (await knownAddressesFor({ store, locationId, contactId })).filter((a) => sameStreetLoose(a, line) && parseUsAddress(a).city);
  const variants = [...new Set([...known, ...(await addressVariantsFor({ store, locationId, contactId, contact, raw: line, fieldAddress }))])];
  for (const v of variants) {
    const hit = await geocode(v, { minPrecision: "address" }).catch(() => null);
    if (hit?.matched && sameStreetLoose(hit.matched, line)) return hit.matched;
  }
  return variants.find((v) => v !== line && /,/.test(v) && !/ county,/i.test(v)) || line;
}

// "agent-outreach-autopilot-king-wa" / "agent-outreach-pierce-county-wa-aug-18" → "King" / "Pierce".
export function countyFromTags(tags = []) {
  for (const t of tags || []) {
    const m = String(t).toLowerCase().match(/^agent-outreach-(?:autopilot-)?([a-z]+)(?:-county)?-wa\b/);
    if (m) return m[1][0].toUpperCase() + m[1].slice(1);
  }
  return "";
}

/**
 * restartVanishedUnderwrites({ store, locationId, start, now }) → { checked, restarted, rows }
 *
 * A run lives in memory. A redeploy in the middle of one — Boots Swan's
 * 3925 SW 317th, 2026-09-16 12:56 PT, three deploys between 12:55 and
 * 12:58 — kills it with no terminal note, no draft, no tag change: the
 * agent's text just vanishes. The reply draft still says "underwrite
 * started", so this tick-time check reads those (last 12h, older than 20
 * minutes), and where nothing exists for that agent on that street — no
 * offer, no held draft, no job in memory — starts it again, once
 * (claimed as uw_restart:{draftId} on the timeline).
 */
export const VANISHED_MIN_AGE_MS = 20 * 60 * 1000;
export const VANISHED_MAX_AGE_MS = 12 * 3600 * 1000;
export async function restartVanishedUnderwrites({ store, locationId, start, now = Date.now() }) {
  const out = { checked: 0, restarted: 0, rows: [] };
  if (typeof start !== "function" || typeof store?.listReplyDrafts !== "function") return out;
  const since = new Date(now - VANISHED_MAX_AGE_MS).toISOString();
  const drafts = await store.listReplyDrafts(locationId, { since, limit: 500 }).catch(() => []);
  // Each run by its own address: a second house in the text carries its own on
  // the action (2026-12-28: only the first one was ever looked for).
  const started = drafts.filter((d) => d?.contactId && now - (Date.parse(d.createdAt || "") || now) >= VANISHED_MIN_AGE_MS)
    .flatMap((d) => (d.actions || []).filter((a) => a?.type === "start_underwrite" && a.status === "done" && (a.address || d.propertyAddress))
      .map((a) => ({ ...d, propertyAddress: a.address || d.propertyAddress, logOnly: a.logOnly === true, claim: a.address && a.address !== d.propertyAddress ? `${d.id}:${addressKey(a.address)}` : d.id })));
  if (!started.length) return out;
  const offers = await store.listOffers(locationId, { limit: 2000, lean: true }).catch(() => []);
  const seen = new Set();
  for (const d of started) {
    const key = `${d.contactId}|${addressKey(String(d.propertyAddress).split(",")[0])}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.checked++;
    const inMemory = [...jobs.values()].some((j) => j.locationId === locationId && j.contactId === d.contactId
      && (j.status === "queued" || j.status === "running" || (j.address && sameStreet(j.address, d.propertyAddress))));
    if (inMemory) continue;
    const anyRow = offers.some((o) => o?.contactId === d.contactId && o.address && sameStreet(o.address, d.propertyAddress));
    if (anyRow) continue;
    const claim = await recordEvent({
      store, locationId, contactId: d.contactId, party: "agent", type: "uw_restart", at: new Date(now).toISOString(),
      address: d.propertyAddress, source: "sweep", dedupeKey: `uw_restart:${d.claim}`, data: { draftId: d.id, why: "the run started and left nothing behind" },
    }).catch(() => ({ inserted: false }));
    if (!claim.inserted) continue;
    const row = { contactId: d.contactId, contactName: d.contactName || "", address: d.propertyAddress, draftId: d.id, status: "restarted", reason: "" };
    out.rows.push(row);
    try {
      const r = await start({ contactId: d.contactId, message: String(d.inbound || "").slice(0, 500), address: d.propertyAddress, at: d.createdAt, ...(d.logOnly ? { logOnly: true } : {}) });
      if (r?.skipped) { row.status = "skipped"; row.reason = r.skipped; } else out.restarted++;
    } catch (e) { row.status = "error"; row.reason = String(e?.message || e).slice(0, 160); }
  }
  return out;
}

/* ---------- holding for review ---------- */

// A held run is not a failed one. Everything expensive has already been paid
// for — the comps, the grades, the photo scan — so it is saved as a DRAFT in
// exactly the shape the New Offer page restores from. Opening it lands the
// operator mid-form with the work done; the review is "tick two more comps",
// not "start over".
/**
 * stopForThread(job, ctx, address) → true when the run stopped
 *
 * The bot's newest read of the house says not to price it (shared/flip-read.js
 * threadPassed): the run ends done with no offer, so nothing floats and no
 * paper follows. Read fresh each time — the pass can land while the run is
 * going. A person pressing Underwrite, Underwrite anyway or the offer form
 * prices it whatever the bot said.
 */
async function stopForThread(job, ctx, address) {
  if (job.fill || job.anyKind || job.origin === "operator") return false;
  const { client, locationId, store } = ctx;
  const drafts = await store.listReplyDrafts?.(locationId, { contactId: job.contactId, status: ["draft", "scheduled", "sent"], limit: 30 }).catch(() => []);
  const passed = threadPassed({ address, drafts: drafts || [] });
  if (!passed) return false;
  // Pricing by hand, nothing is bought or sent for it: the house keeps its row
  // instead of vanishing (2026-12-28: six houses in three weeks were named, read
  // as "added to your list", and never on it).
  if (job.manual) { job.logOnly = true; return false; }
  job.status = "done";
  job.phase = "";
  job.passedInThread = passed.stage;
  job.finishedAt = new Date().toISOString();
  await setTag(client, job.contactId, UW_TAGS.done, job.warnings);
  await note(client, job.contactId,
    passed.stage === "ask"
      ? `Not underwriting ${address}: the bot asked what it needs and hasn't heard a flip yet.`
      : `Not underwriting ${address}: the bot passed on it in the thread.`,
    job.warnings);
  return true;
}

async function finishHeld(job, ctx, { extraction, held, partial, cleared = false }) {
  const { client } = ctx;
  const warnings = job.warnings;
  job.arv=partial.engine?.arv || partial.arv?.arv || null;
  const saved = await saveDraft(job, ctx, { extraction, held, partial, cleared });

  job.status = "held";
  job.phase = "";
  job.held = held;
  job.offerId = saved.id;
  job.arv = partial.arv?.arv ?? null;
  job.repairs = partial.repairs ?? null;
  job.finishedAt = new Date().toISOString();

  if (job.contactId) {
    if (!job.logOnly) await setTag(client, job.contactId, UW_TAGS.review, warnings);
    await note(client, job.contactId, heldNote(job, held), warnings);
  }
  await recordRun(job, ctx, "underwrite_held", { held: (held || []).map(String).slice(0, 6), arv: job.arv, repairs: job.repairs, ...(job.draftOnly ? { draftOnly: true } : {}),
    // Grade B (2026-11-10): the number it would have sent, or held at, on the timeline.
    ...(job.gradeB ? { gradeB: { mode: job.gradeB.mode, open: job.gradeB.open, wouldSend: job.gradeB.wouldSend }, note: job.gradeBLine } : {}) });

  // Held, and an agent may be waiting on the number this run was for. The
  // route decides what to do about that (promise-driver.js: ask for their
  // numbers now rather than at the nightly sweep). A failure here is a
  // warning on the run, never a failed underwrite.
  if (!job.logOnly && typeof ctx.deps?.onHeld === "function") {
    try { await ctx.deps.onHeld({ offer: saved, job }); }
    catch (e) { warnings.push(`held hook: ${String(e?.message || e).slice(0, 120)}`); }
  }
}

// A run that THREW — a timeout, a provider refusal — keeps whatever the stages
// before it loaded. Same draft shape as a hold, so the form restores it the
// same way; the job itself stays "error" so the strip still reads as a failure.
// Returns whether a draft was written: with no address there is nothing to
// open, and a fill run's record is the form on the operator's screen.
export async function saveLoadedDraft(job, ctx) {
  const got = job._got || {};
  if (job.fill || (job.reviewOnly && job.replaceOfferId) || !got.extraction?.address) return false;
  const subject = got.subject || null;
  const partial = {
    compsData: got.compsData || null,
    subject,
    subjectSqft: Number(subject?.sqft) || 0,
    nearby: got.nearby || [],
    grades: got.grades || {},
    rehabbed: got.rehabbed || [],
    arv: got.arv || null,
    rehabState: got.rehabState || null,
    scope: got.scope || [],
    repairs: got.repairs ?? 0,
    listing: got.listing || null,
    photosCount: got.photosCount || 0,
  };
  const saved = await saveDraft(job, ctx, {
    extraction: got.extraction, held: [`stopped early — ${job.error || "the run failed"}`], partial,
  });
  job.offerId = saved.id;
  job.arv = partial.arv?.arv ?? null;
  job.repairs = partial.repairs || null;
  return true;
}

// Writes the review draft. A retry OVERWRITES the draft its predecessor left
// (keeping that record's id and createdAt) rather than stacking a second copy
// of the same house in History — but only while it is still a draft: once a
// person has turned it into an offer, it is theirs, and this writes a new one.
/**
 * leadFor(job, ctx, address, events) → leadSourceOf() | null
 *
 * The agent's opening listing and their timeline against this address. A
 * read that fails is "not known", never a guess.
 */
async function leadFor(job, ctx, address, events = null) {
  const { locationId, store } = ctx;
  if (!job.contactId || !address) return null;
  try {
    const [hooks, evs] = await Promise.all([
      typeof store?.listOutreachHooks === "function" ? store.listOutreachHooks(locationId, { contactId: job.contactId }).catch(() => []) : [],
      events || (typeof store?.listContactEvents === "function" ? store.listContactEvents(locationId, job.contactId, { limit: 200 }).catch(() => []) : []),
    ]);
    return leadSourceOf({ offer: { contactId: job.contactId, address, createdAt: new Date().toISOString() }, hooks, events: evs || [] });
  } catch { return null; }
}

/**
 * luxuryLaneFor({ saved, contact, lat, lng, lotSqft, yearBuilt }) → { pocket, why } | null
 *
 * The house belongs to the luxury lane when its contact is a homeowner the lot
 * finder texted (tag lot-owner / lot-pocket-*), or when it sits inside one of
 * the enabled pockets, big and old enough (shared/lot-finder.js pocketFor).
 */
export function luxuryLaneFor({ saved = {}, contact = null, lat = null, lng = null, lotSqft = 0, yearBuilt = 0 } = {}) {
  const f = normalizeLotFinder(saved?.lotFinder);
  const tags = Array.isArray(contact?.tags) ? contact.tags : [];
  if (matchTagPatterns(tags, LOT_OWNER_TAG_PATTERNS).length) {
    const tag = tags.map(String).find((t) => /^lot-pocket-/i.test(t));
    const pocket = tag ? f.pockets.find((p) => `lot-pocket-${p.id}` === tag.toLowerCase()) || null : null;
    return { pocket, why: pocket ? `a homeowner the lot finder texted, inside the ${pocket.name} pocket` : "a homeowner the lot finder texted" };
  }
  const pocket = pocketFor({ lat, lng, lotSqft, yearBuilt }, f.pockets);
  return pocket ? { pocket, why: "" } : null;
}

async function saveDraft(job, ctx, { extraction, held, partial, cleared = false }) {
  const { locationId, store } = ctx;
  // A held house the agent brought still goes to the Desk as a call
  // (call_brought): it is marked here the way a priced one is — off-market
  // too, by the same signals, and the agent gets the GHL tag.
  const lead = await leadFor(job, ctx, extraction.address || "");
  const offSignal = job.offMarketCue || offMarketSignals({ listing: partial?.listing ?? job._got?.listing ?? null, agentBrought: lead?.source === "agent_brought" });
  if (offSignal && job.contactId && ctx.client) await addTag(ctx.client, job.contactId, OFF_MARKET_TAG, job.warnings || []);
  const draft = {
    ...buildSnapshot({
      extraction, partial, lane: job.lane || "",
      contact: { id: job.contactId, name: job.contactName || "", phone: "", email: "" },
    }),
    cashPreview: null,
  };
  const record = {
    locationId,
    status: "draft",
    contactId: job.contactId,
    contactName: job.contactName,
    address: extraction.address || "",
    cashAmount: null,
    draft,
    checks: summarizeChecks(draft),
    autoUnderwrite: { ...auditTrail(job, extraction, { ok: cleared, held }), held, ...(lead ? { leadSource: lead.source } : {}) },
    ...(offSignal ? { offMarket: { ...offSignal, by: "machine", at: new Date().toISOString() } } : {}),
    // The luxury lane on the draft (shared/asset-type.js): the Luxury page lists it, the lot analyzer opens it.
    ...(job.lane === "luxury" ? { asset: { type: "sfr", land: "", lane: "luxury", by: "underwrite", at: new Date().toISOString() } } : {}),
    updatedAt: new Date().toISOString(),
  };
  if (job.reviewOnly) {
    if (!sameHouse(job.suppliedAddress,record.address)) throw Error("Review address changed");
    const book=await store.listOffers(locationId,{limit:5000,lean:true});
    if (book.some(o=>o.id!==job.replaceOfferId && o.address && (sameHouse(o.address,record.address) ||
      (o.contactId===job.contactId && oneAgentsHouse(o.address,record.address))))) throw Error("House changed during review");
    if (job.replaceOfferId) {
      const original=ctx.prior;
      if (!original || original.id!==job.replaceOfferId) throw Error("Original draft missing");
      if (startedByPerson(original)) throw Error("Draft edited during review");
      const doc={...original,...record,id:original.id,createdAt:original.createdAt};
      doc.autoUnderwrite.retriedAt=record.updatedAt;
      if (!await store.replaceReviewDraft(original,doc)) throw Error("Draft edited during review");
      return doc;
    }
    return store.createOffer(record);
  }
  const prior = await draftToWriteOver(job, ctx, record.address);
  // Someone's pricing is on it, begun while this run was going: theirs stays,
  // word for word. (A quiet-passed house coming back is the same, reopened.)
  if (prior && keepsTheirWork(job, prior)) return prior;
  if (prior && job.manual) {
    const doc = backOnTheList(prior, record.autoUnderwrite);
    await store.updateOffer(doc.id, doc);
    return doc;
  }
  if (prior) {
    const doc = { ...prior, ...record, id: prior.id, createdAt: prior.createdAt,
      ...(prior.offMarket?.by === "you" ? { offMarket: prior.offMarket } : {}),
      // The timer's one retry of a run that died (today-timers.js, 2026-11-23)
      // stays on the row its retry wrote over: once per row, ever.
      ...(prior.autoUnderwrite?.retriedAt ? { autoUnderwrite: { ...record.autoUnderwrite, retriedAt: prior.autoUnderwrite.retriedAt } } : {}) };
    await store.updateOffer(doc.id, doc);
    return doc;
  }
  return store.createOffer(record);
}

// The draft this run's draft replaces: the one a retry names, else the
// newest draft an earlier run left on this agent's house. Two runs on
// Kimberly's house a minute apart (2026-10-26) — one read "12201 Champion
// Dr", the other the full "…Dr SW, Olympia" — left two drafts of one house.
// Only the machine's drafts: a hand draft is a person's work.
async function draftToWriteOver(job, { locationId, store }, address) {
  const ok = (o) => o && o.locationId === locationId && (o.status === "draft" || (job.manual && reopensOnTheirNumbers(o)));
  if (job.replaceOfferId) {
    const prior = await store.getOffer?.(job.replaceOfferId).catch(() => null);
    if (ok(prior)) return { ...prior, id: prior.id || job.replaceOfferId };
  }
  if (!job.contactId || !address || typeof store.listOffers !== "function") return null;
  const rows = await store.listOffers(locationId, { contactId: job.contactId, limit: 50, lean: true }).catch(() => []);
  const touched = (o) => Date.parse(o.updatedAt || o.createdAt || "") || 0;
  const same = (rows || [])
    .filter((o) => o?.id && o.contactId === job.contactId && o.status === "draft" && o.autoUnderwrite
      && onTheirHouse(o, { contactId: job.contactId, key: addressKey(address), address }))
    .sort((a, b) => touched(b) - touched(a))[0];
  if (!same) return null;
  const full = await store.getOffer?.(same.id).catch(() => null);
  return ok(full) && full.autoUnderwrite ? full : null;
}

/* ---------- a person's row (2026-12-16) ---------- */

export const ALREADY_LISTED = "already on your list to price";

// The draft holds someone's pricing, and this run isn't them pressing Retry on
// that very row: it is never written over or deleted. A machine re-run used to
// blank a half-priced draft, its ARV, comps and number, because the editor's
// saves keep the run's own stamp on the row.
const keepsTheirWork = (job, prior) => startedByPerson(prior) && (job.manual || !(personStarted(job) && job.replaceOfferId === prior.id));

// This agent's rows on the house, newest first (lean).
async function rowsOnHouse({ store, locationId, contactId, address }) {
  const key = addressKey(address);
  if (!key || !contactId || typeof store?.listOffers !== "function") return [];
  const rows = await store.listOffers(locationId, { contactId, limit: 50, lean: true }).catch(() => []);
  const at = (o) => Date.parse(o.updatedAt || o.createdAt || "") || 0;
  return (rows || []).filter((o) => o?.id && onTheirHouse(o, { contactId, key, address })).sort((a, b) => at(b) - at(a));
}

// Automatic pricing is on and the house came in after it was turned on. A row
// already on the house dates it, so nothing older is priced by a restart, the
// queue or a sweep.
async function mayPriceHouse({ store, locationId, saved, contactId, address, replaceOfferId, namedAt }) {
  if (!machineMayPrice(saved, namedAt || Date.now())) return false;
  if (!saved.autoPricing.since) return true;
  const named = replaceOfferId ? await store.getOffer?.(replaceOfferId).catch(() => null) : null;
  const open = (await rowsOnHouse({ store, locationId, contactId, address })).filter((o) => o.status === "draft");
  return [named, ...open].filter(Boolean).every((o) => machineMayPrice(saved, o.createdAt));
}

/**
 * onPriceList(...) → the open row this house already has, or null
 *
 * With automatic pricing off a house gets one row and keeps it. Two runs go
 * past it, both to put that row back on the list with what it holds: a person's
 * Retry on it, and the agent's own numbers on a house the nightly sweep passed
 * quietly (reopensOnTheirNumbers).
 */
async function onPriceList({ store, locationId, contactId, address, replaceOfferId = null, pressed = false, logOnly = false }) {
  const all = await rowsOnHouse({ store, locationId, contactId, address });
  // Logging it again: a row that was closed lately is still its row.
  const recent = logOnly && all.find((o) => Date.now() - (Date.parse(o.updatedAt || o.statusAt || o.createdAt || "") || 0) < LOGGED_LATELY_MS);
  if (recent) return recent;
  const open = all.filter((o) => o.deal || o.status === "draft" || OPEN_STATUSES.has(offerStatusOf(o)));
  return open.find((o) => !(pressed && o.id === replaceOfferId && o.status === "draft")) || null;
}

const LOGGED_LATELY_MS = 60 * 24 * 3600 * 1000;

// The conversation took the house up after all: the row is an ordinary one again.
async function takeUp({ store, id }) {
  const o = await store.getOffer?.(id).catch(() => null);
  if (!isLogOnly(o)) return;
  const { logOnly: _was, ...au } = o.autoUnderwrite;
  await store.updateOffer(o.id, { ...o, autoUnderwrite: au, updatedAt: new Date().toISOString() });
}

async function startedRowOn(job, { store, locationId }, address) {
  const drafts = (await rowsOnHouse({ store, locationId, contactId: job.contactId, address })).filter((o) => o.status === "draft" && o.autoUnderwrite);
  for (const o of drafts) {
    const full = await store.getOffer?.(o.id).catch(() => null);
    if (full && keepsTheirWork(job, { ...full, id: full.id || o.id })) return { ...full, id: full.id || o.id };
  }
  return null;
}

// What the agent gave on this house, as scalars for the lean row.
async function whatTheySaid({ store, locationId, contactId, address }) {
  const events = contactId && typeof store?.listContactEvents === "function"
    ? await store.listContactEvents(locationId, contactId, { limit: 200 }).catch(() => []) : [];
  const have = propertyDossier(events || [], address)?.have || {};
  const n = (k) => Math.round(Number(have[k]?.value) || 0);
  return Object.fromEntries([["theirArv", n("arv")], ["theirRepairs", n("rehab")], ["theirAsk", n("sellerAsk")]].filter(([, v]) => v > 0));
}

/**
 * noteTheirNumbers({ store, locationId, offerId }) → the row, or null when nothing changed
 *
 * The agent gave us more on a house that waits for a person to price: their
 * figures go on the row beside the form, and nothing in the form is touched.
 */
export async function noteTheirNumbers({ store, locationId, offerId }) {
  const o = offerId ? await store.getOffer?.(offerId).catch(() => null) : null;
  if (!o || o.locationId !== locationId || o.status !== "draft" || !o.autoUnderwrite) return null;
  const said = await whatTheySaid({ store, locationId, contactId: o.contactId, address: o.address });
  if (!Object.keys(said).some((k) => said[k] !== o.autoUnderwrite[k])) return null;
  const doc = { ...o, autoUnderwrite: { ...o.autoUnderwrite, ...said } };
  await store.updateOffer(o.id, doc);
  return doc;
}

// A row put back on the list keeps everything it held: the form, the comps,
// whatever an earlier run found. Only why it waits is new.
function backOnTheList(prior, trail) {
  const at = new Date().toISOString();
  const { retired: _closed, ...rest } = prior;
  const said = Object.fromEntries(["theirArv", "theirRepairs", "theirAsk", "message"].filter((k) => trail[k]).map((k) => [k, trail[k]]));
  return {
    ...rest, status: "draft", updatedAt: at,
    ...(prior.status === "draft" ? {} : { statusAt: at, statusNote: "", statusHistory: [...(prior.statusHistory || []), { status: "draft", ts: at, note: "the agent gave us their numbers", source: "conversation" }] }),
    autoUnderwrite: { ...prior.autoUnderwrite, ...said, jobId: trail.jobId, draftOnly: true, held: [PRICE_IT_HOLD] },
  };
}

/* ---------- shapes ---------- */

// The New Offer workspace, exactly as CompsPane and RehabPane report it
// upward. Getting this shape wrong doesn't error — it silently opens to an
// empty comps board and drops the comps out of the comps PDF, which is the
// one failure you'd only notice with an agent on the phone.
// A luxury lot opens priced by the lot (2026-11-24): the editor's model and
// pick, and a lot deal with this lot's own facts in it. No comps and no number:
// those are Matt's (luxury-lane rules).
function lotSnapshot({ extraction, subject, subjectSqft }) {
  const deal = lotDealFromSubject(subject, { name: String(extraction?.address || "").split(",")[0].trim(), askingPrice: extraction?.askingPrice, sqft: subjectSqft });
  return { model: "lot", assetPick: { type: "sfr", land: "", lane: "luxury" }, underwrite: { model: "lot", deal } };
}

function buildSnapshot({ extraction, partial, contact = null, lane = "" }) {
  const { compsData, subject, subjectSqft, grades, rehabbed, arv, rehabState, scope, repairs, checks = null, checksContext = null, bricked = null } = partial;
  const cx = checksContext || {};
  const center = subject?.lat != null ? { lat: subject.lat, lng: subject.lng } : null;
  return {
    ...(lane === "luxury" ? lotSnapshot({ extraction, subject, subjectSqft }) : {}),
    // What the buyer-view checks did to this house (shared/underwrite-checks.js),
    // and what a person removed — read back on a retry so a removal sticks.
    checks,
    // Bricked.ai's read (brickedPartial), when it ran on the draft.
    ...(bricked ? { bricked } : {}),
    // The offer engine's answer on an engine-mode Price-it draft (engineOnDraft).
    ...(partial.engine ? { engine: partial.engine } : {}),
    mode: "existing",
    // The agent this was underwritten for. Without it the editor opens on an
    // empty Seller contact and cannot create the offer — the one step a review
    // exists to finish.
    contact,
    inputs: {
      address: extraction.address,
      arv: arv?.arv ?? 0,
      repairs: repairs ?? 0,
      askingPrice: extraction.askingPrice || 0,
    },
    subjectSqft: subjectSqft || "",
    subjectInfo: subject || null,
    scope: scope || [],
    underwriteMode: UW_MODE,
    rehab: rehabState ? {
      ...rehabState,
      ...(cx.listing ? { listing: cx.listing } : {}),
      ...(cx.declined ? { allowanceDeclined: cx.declined.rehab || [] } : {}),
    } : null,
    comps: {
      // CompsPane keeps the resolved map centre on `subject` and the provider's
      // property record on `info` — not the other way round.
      result: compsData ? { ...compsData, subject: center, info: subject || null, loadedFor: extraction.address } : null,
      selected: (rehabbed || []).map((c) => c.id),
      manual: [],
      captured: [],
      // Nothing is dismissed: the comps that didn't carry the ARV were ranked
      // below the ones that did, not rejected. They stay on the board so a
      // review can tick one without pulling again.
      dismissed: [],
      months: 12,
      beds: subject?.beds ?? "",
      baths: subject?.baths ?? "",
      grades: grades || {},
      // The auto adjustments the checks applied (street, garage, lot), as the
      // Comps pane's chips — source "auto", so the pane shows them as the
      // machine's and a person can take one off.
      adjustments: arv?.adjustments || [],
      arvBase: arv?.base ?? null,
      arvBasis: arv?.basis || "",
      // The buyer-view checks' lookups and removals, so the Comps pane
      // rebuilds the same lines without paying for them again.
      ...(cx.site ? { site: cx.site } : {}),
      ...(cx.actives !== undefined ? { activesList: cx.actives } : {}),
      ...(cx.declined ? { checksDeclined: { arv: cx.declined.arv || [], cap: Boolean(cx.declined.cap) } } : {}),
    },
  };
}

// Stamped onto whatever the run produced. This is what countToday and
// findRecent read, and what tells you six weeks later that a number came from
// a robot at 6am rather than from someone looking at the house.
//
// Scalars only, deliberately: it is carried on the LEAN offer row (see
// OFFER_LIST_FIELDS in shared/offer-status.js) so the spend guards can be
// answered without reading every offer document in full. The comps that
// carried the ARV are already in the snapshot — they don't need a third copy.
function auditTrail(job, extraction, gate) {
  return {
    jobId: job.id,
    startedAt: job.startedAt,
    finishedAt: new Date().toISOString(),
    dryRun: job.dryRun,
    message: String(job.message || "").slice(0, 200),
    address: extraction.address,
    confidence: extraction.confidence,
    addressSource: extraction.source || "conversation",
    extractionNote: extraction.note,
    mode: UW_MODE,
    ...(job.arv>0 ? {estimatedArv:job.arv} : {}),
    ...(job.saleEvidence ? {saleEvidence:job.saleEvidence} : {}),
    ...(job.factCheck ? {factCheck:job.factCheck} : {}),
    ...(job.reviewOnly ? {reviewOnly:true} : {}),
    ...(job.secondRead ? {secondRead:job.secondRead} : {}),
    compsSource: job.compsSource,
    compsRadiusMiles: job.compsRadiusMiles ?? UW_RADIUS_MILES,
    conditionSource: job.conditionSource,
    compsUsedCount: job.compsUsed.length,
    photosAnalyzed: job.photosAnalyzed,
    arvBasis: job.arvBasis,
    passed: Boolean(gate?.ok),
    // Draft only: the house in one line for the Today row, which reads the
    // lean offer row and never the draft itself.
    ...(job.draftOnly ? { draftOnly: true, subjectLine: job.subjectLine || "" } : {}),
    ...(job.skeleton ? { skeleton: true } : {}),
    ...(job.logOnly ? { logOnly: true } : {}),
    ...(job.theySaid || {}),
    ...(job.bricked ? { brickedArv: job.bricked.arv ?? null, brickedAsIs: job.bricked.asIs ?? null, brickedRepairs: job.bricked.repairs ?? null, brickedLink: job.bricked.link || null } : {}),
    // Why a Bricked read didn't send itself (brickedSends on, gate not cleared).
    ...(job.brickedHeld ? { brickedHeld: String(job.brickedHeld).slice(0, 200) } : {}),
    // A paid provider that refused this run ("Bricked 402"), short: the
    // warnings themselves stay on the job (they name the house). 2026-12-10
    // audit R2: Bricked's 402 lived only on the in-memory job for two weeks.
    ...(providerFailed(job.warnings) ? { providerFailed: providerFailed(job.warnings) } : {}),
    // What the machine would price the rehab at (Bricked, the size band, the
    // gut tier or the calibrated floor), sent or not: Lessons sets Matt's own
    // number beside it when he publishes the draft.
    ...(job.machineRepairs > 0 ? { machineRepairs: job.machineRepairs, machineRepairsSource: job.machineRepairsSource || null } : {}),
  };
}

/**
 * subjectLineOf(subject, listPrice) → "3 bd · 1.75 ba · 1,480 sqft · built 1962 · listed $525,000"
 * Whatever the listing told us, in that order; blank parts are left out.
 */
export function subjectLineOf(s = {}, listPrice = 0) {
  const n = (v) => (Number(v) > 0 ? Number(v) : null);
  return [
    n(s?.beds) != null ? `${n(s.beds)} bd` : "",
    n(s?.baths) != null ? `${n(s.baths)} ba` : "",
    n(s?.sqft) != null ? `${Math.round(n(s.sqft)).toLocaleString("en-US")} sqft` : "",
    n(s?.yearBuilt) != null ? `built ${n(s.yearBuilt)}` : "",
    n(s?.lotSqft) != null && n(s.lotSqft) >= 21780 ? `${Math.round((n(s.lotSqft) / 43560) * 10) / 10} acres` : "",
    n(listPrice) != null ? `listed ${fmtMoney(n(listPrice))}` : "",
  ].filter(Boolean).join(" · ");
}

/* ---------- Bricked.ai on the draft (2026-10-28) ---------- */

// Matt: "just use a third-party API … not reinvent the wheel." A house the
// conversation names gets one Bricked call: its ARV and repairs go into the
// draft's inputs, so the editor opens priced by the usual rule (% of ARV −
// repairs − fee), with the as-is value, the comps it judged renovated and the
// report link beside them. It stays a held draft: nothing is floated or sent
// until he saves a number. Off unless `brickedOnDrafts` and a key are saved.
// A failed call is a warning, and the draft is made as before.
export const brickedOn = (saved) => Boolean(saved?.brickedOnDrafts) && Boolean(String(saved?.brickedApiKey || "").trim());

// What Bricked prices the repairs from: the agent's text and the listing's
// remarks. With neither it has nothing to go on and gives no repairs.
export function brickedWorkText({ message = "", remarks = "" } = {}) {
  const parts = [
    String(message || "").trim() ? `What the listing agent said: ${String(message).trim()}` : "",
    String(remarks || "").trim() ? `Listing remarks: ${String(remarks).trim()}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join("\n").slice(0, 1200) : "";
}

async function brickedRead(job, address, saved, { remarks = "" } = {}) {
  if (!brickedOn(saved) || !address) return null;
  // A street with no house number is some house on that street: Bricked
  // would price one, and it may not be theirs.
  if (!parseUsAddress(address).houseNo) { job.warnings.push(`Bricked.ai not asked: "${address}" has no house number`); return null; }
  try {
    const work = brickedWorkText({ message: job.message, remarks });
    const b = await brickedProperty(address, { apiKey: String(saved.brickedApiKey).trim(), ...(work ? { repairs: work } : {}) });
    if (!(b.repairs > 0) && (b.arv > 0 || b.asIs > 0)) job.warnings.push("Bricked.ai gave no repair estimate — nothing described the work");
    if (!(b.arv > 0) && !(b.asIs > 0)) { job.warnings.push("Bricked.ai had no value for this address"); return null; }
    job.bricked = { arv: b.arv, asIs: b.asIs, repairs: b.repairs, link: b.links.share || b.links.dashboard || null };
    if (b.arv > 0) job.arvBasis = brickedBasis(b);
    return b;
  } catch (e) {
    job.warnings.push(`Bricked.ai: ${String(e?.message || e).slice(0, 160)}`);
    return null;
  }
}

/* --- …and a confident one goes out by itself (2026-10-28) --- */
// Matt: "can we also automatically send them an offer too when they surface
// an address" → only the confident ones, and at 70% for a machine-sent offer
// (the post-mortem: buyers pay at most ~70% of ARV − repairs; Bricked's
// repair prices run light). A Bricked read that clears brickedSendGate is
// published like a full run — the list cap, the thread's pass, the dedupes
// and every send guard in onOfferCreated still apply. One that doesn't stays
// the draft it was, with the reason on it. Off unless `brickedSendsConfident`.
export const BRICKED_SEND_PCT = 70;
export const BRICKED_SEND_MIN_CONFIDENCE = 80;
export const brickedSends = (saved) => brickedOn(saved) && Boolean(saved?.brickedSendsConfident);

// A run started from the console is the full machine (Re-run, Retry). Asked
// for `bricked` — re-pricing the houses we owe a number on (2026-10-28) — it
// is the conversation's run instead: Bricked prices it, a confident read
// sends itself, anything else is the draft again. Only while Bricked is on.
export const consoleRunIsFull = ({ bricked = false, saved = {} } = {}) => !(bricked === true && brickedOn(saved));
const pctSetting = (v, dflt, lo, hi) => { const n = Number(v); return v != null && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : dflt; };
export const brickedSendPct = (saved) => pctSetting(saved?.brickedSendPct, BRICKED_SEND_PCT, 50, 90);
export const brickedSendMinConfidence = (saved) => pctSetting(saved?.brickedSendMinConfidence, BRICKED_SEND_MIN_CONFIDENCE, 50, 100);

/**
 * brickedSendGate({ b, minConfidence, listPrice, cash, cap }) → "" | why it stays a draft
 * Without listPrice it checks only Bricked's read (before a Zillow lookup is paid for).
 */
export function brickedSendGate({ b = {}, minConfidence = BRICKED_SEND_MIN_CONFIDENCE, listPrice, cash, cap, repairsSource = null } = {}) {
  if (!(b.arv > 0)) return "Bricked had no ARV";
  const conf = b.arvConfidence != null ? Math.round(b.arvConfidence * 100) : null;
  if (conf == null || conf < minConfidence) return `Bricked is ${conf ?? "?"}% sure of its ARV — it sends itself at ${minConfidence}% or more`;
  // $0 is not an estimate (19223 Vista Dr, 2026-10-30: a text that only
  // named the address came back as one $0 "Listing agent statement" line).
  if (!(b.repairs > 0)) return "Bricked gave no repair estimate";
  // Worth nearly its ARV as it stands: nothing for a flipper to add, so no
  // number of ours should go (61180 Tapadera, 2026-10-28: as-is 530k, ARV 559k).
  if (b.asIs > 0 && b.asIs >= b.arv * BRICKED_TURNKEY_SHARE) {
    return `turnkey: Bricked's as-is ${fmtMoney(b.asIs)} is ${Math.round((b.asIs / b.arv) * 100)}% of its ${fmtMoney(b.arv)} ARV — nothing left for a flipper to add`;
  }
  // A gut job or a teardown by their own words is priced at the gut tier, and
  // still a person's to look at: every dead teardown was signed off a number
  // nobody walked (3511 NE 153rd, 3831 Bagley).
  if (repairsSource === "gut") return "a gut job or teardown by their words — the rehab is at the gut tier; yours to look at";
  if (listPrice === undefined) return "";
  if (!(listPrice > 0)) return "no list or asking price to check the number against";
  if (!(cash > 0)) return `the number came out at ${fmtMoney(cash || 0)}`;
  if (cap > 0 && cash > cap) return `${fmtMoney(cash)} is over ${fmtMoney(cap)}, the share of the ${fmtMoney(listPrice)} list it may go to`;
  return "";
}

// No repair estimate from Bricked (nothing in the thread described the
// work): with brickedRepairsBySize on (Matt, 2026-10-28 — the agents' texts
// rarely describe it, so almost nothing could send), the top of the medium
// rehab band for the house's size stands in, and the offer says so.
// → { b, repairsSource: "bricked" | "size" | null }
// A $0 from Bricked is no estimate (19223 Vista Dr). The size band never
// prices a house under Matt's ballpark: "use 60k as a ballpark benchmark
// number if you don't have anything" (2026-11-04).
export const BRICKED_MIN_REPAIRS = 60000;
export const BRICKED_TURNKEY_SHARE = 0.9;
export function withSizeRepairs(b, saved, sqft = 0) {
  if (!b) return { b, repairsSource: null };
  if (b.repairs > 0) return { b, repairsSource: "bricked" };
  const none = { b: { ...b, repairs: null }, repairsSource: null };
  if (!saved?.brickedRepairsBySize) return none;
  const est = tierRepairs(Number(sqft) || Number(b.subject?.sqft) || 0, "medium");
  return est > 0 ? { b: { ...b, repairs: Math.max(est, BRICKED_MIN_REPAIRS) }, repairsSource: "size" } : none;
}

/**
 * floorBrickedRepairs({ b, repairsSource }, { saved, sqft, yearBuilt, said, remarks })
 *   → { b, repairsSource, notes }
 *
 * The full run's two rehab floors, on a Bricked number too (the 2026-11-04
 * review: the Bricked path skipped both, and the machine's rehab ran ~40%
 * under Matt's at every age of house):
 *   - a gut job or teardown in the agent's words or the remarks prices at the
 *     gut tier ($150/sqft, shared/rehab-catalog.js gutSignal), even with no
 *     other estimate;
 *   - Matt's calibrated $/sqft floor for the house's age, once he has applied
 *     one in Lessons (shared/calibration.js), up to the heavy band's top.
 * Neither ever lowers a figure. The calibrated ARV haircut is learned off the
 * comps path and is not applied to Bricked's ARV.
 */
export function floorBrickedRepairs(sized = {}, { saved = {}, sqft = 0, yearBuilt = 0, said = "", remarks = "" } = {}) {
  const b = sized.b;
  if (!b) return { ...sized, notes: [] };
  let repairs = Number(b.repairs) > 0 ? Number(b.repairs) : 0;
  let source = repairs > 0 ? sized.repairsSource : null;
  const notes = [];
  const size = Number(sqft) || Number(b.subject?.sqft) || 0;
  const gut = gutSignal({ said, remarks });
  if (gut && size > 0 && repairs < gutRehab(size)) {
    repairs = gutRehab(size);
    source = "gut";
    notes.push(`rehab at the gut tier (${fmtMoney(repairs)}, $${GUT_PER_SQFT}/sqft): ${gut.why}`);
  }
  if (saved?.underwriteCalibration && repairs > 0) {
    const cal = calibrate({ calibration: saved.underwriteCalibration, arv: 0, repairs, sqft: size, yearBuilt: Number(yearBuilt) || Number(b.subject?.yearBuilt) || 0,
      heavyTop: Math.max(heavyCeiling(size), gut ? gutRehab(size) : 0) });
    if (cal.repairsAdd > 0) {
      repairs = cal.repairsTarget;
      if (source !== "gut") source = "calibrated";
      notes.push(cal.repairsNote);
    }
  }
  return { b: { ...b, repairs: repairs > 0 ? repairs : null }, repairsSource: repairs > 0 ? source : null, notes };
}

// The rehab the machine would price this house at, whether or not it sends:
// kept on the draft so Lessons can measure it against Matt's own number.
function machineRehab(job, b, saved, { sqft = 0, yearBuilt = 0, remarks = "" } = {}) {
  const r = floorBrickedRepairs(withSizeRepairs(b, saved, sqft), { saved, sqft, yearBuilt, said: job.message || "", remarks });
  if (r.b.repairs > 0) { job.machineRepairs = r.b.repairs; job.machineRepairsSource = r.repairsSource; }
  job.warnings.push(...r.notes);
  return r;
}

/** Today's date in Pacific time, the day Bricked's daily allowance resets on. */
const pacificDay = (now = Date.now()) => new Date(now).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
export const BRICKED_BUDGET_CURSOR = "brickedBudget";

/**
 * takeBrickedCredit({ store, locationId, saved, now }) → true when one Bricked call may be spent
 * now (and counts it). pricingV2.brickedPerDay a Pacific day; 0 is never.
 */
export async function takeBrickedCredit({ store, locationId, saved = {}, now = Date.now() }) {
  if (!brickedOn(saved)) return false;
  const cap = normalizePricingV2(saved?.pricingV2).brickedPerDay;
  if (!(cap > 0)) return false;
  const day = pacificDay(now);
  try {
    return await store.reserveDailyCredit(locationId, BRICKED_BUDGET_CURSOR, {
      day, cap, at: new Date(now).toISOString(),
    }) === true;
  } catch {
    // No budget record, no paid request. The existing evidence still goes on the draft.
    return false;
  }
}

/** engineUnsure(engine) → true when our own read can't carry the ARV (too few comps, or none). */
export const engineUnsure = (engine) => !engine?.v2?.arv || (engine.v2.misses || []).includes("arv");

// Engine mode's ending: price on our reads, ask Bricked only when unsure (and allowed today),
// then send grade A live or leave Matt the draft with our comps and scope on it.
async function engineFinish(job, ctx, { extraction, partial, listing, subject, arv, rehabbed, scan, repairs, photos, dataHeld = [], areas = [], reach = null, thread = "", dossier = null }) {
  const { store, locationId, saved } = ctx;
  const listPrice = job.listPrice || (extraction.source === "conversation" ? Number(extraction.askingPrice) || 0 : 0);
  const comps = arv?.arv ? { arv: arv.arv, n: (rehabbed || []).length, ...(reach || {}) } : null;
  const scope = scan ? { total: repairs, photos: job.photosAnalyzed } : null;
  // `thread`: the run's transcript, so the engine's killers hear the agent's own words about this
  // house since it was first named (price-v2.js houseLines), not only the text that started it.
  // `dossier`: what they told us about the house, whose sellerAsk is one of their numbers.
  const base = { store, locationId, saved, job, address: extraction.address, listing, facts: subject, comps, scope, listPrice, thread, dossier, force: true };
  let engine = await shadowPrice(base);
  let b = null;
  // A paid valuation cannot fix an excluded asset or missing property identity.
  const excluded = engine?.v2?.killers?.length || engine?.v2?.turnkey || engine?.v2?.misses?.includes("kind");
  if (engine && !excluded && engineUnsure(engine) && await takeBrickedCredit({ store, locationId, saved })) {
    b = await brickedRead(job, extraction.address, saved, { remarks: listing?.remarks || "" });
    if (b) {
      engine = await shadowPrice({ ...base, b });
      partial.bricked = brickedPartial(b).bricked;
      job.warnings.push("Bricked.ai asked: our own comps couldn't carry the ARV on their own");
    }
  }
  const v2 = engine?.v2 || null;
  job.secondRead = secondRead({v:v2,nearby:(partial.nearby||[]).filter(c=>!isAcross(c)),used:rehabbed,
    sqft:subject?.sqft,comparison:v2?.scopeComparison});
  if (job.reviewOnly) dataHeld=[...dataHeld,"Recovered for review only. No automatic offer."];
  if (job.factCheck && !dataHeld.includes(job.factCheck)) dataHeld=[...dataHeld,job.factCheck];
  if (job.backupReason) dataHeld=[...dataHeld,job.backupReason];
  if (job.secondRead?.gap <= -10) dataHeld=[...dataHeld,"additional renovated sales suggest at least 10% lower resale"];
  if (job.secondRead?.band?.belowFloor) dataHeld=[...dataHeld,"repair estimate below the photo-based rehab band"];
  const clash = v2 ? [
    ...rehabConflicts({ rehab: v2.rehab, sqft: partial.subjectSqft, why: v2.rehabWhy, areas, photos: job.photosAnalyzed, remarks: listing?.remarks || "" }),
    askConflict({ theirs: engine.reads?.sellerNumber, list: engine.reads?.list }),
  ].filter(Boolean) : [];
  for (const c of clash) job.warnings.push(c);
  // On the draft too, so the number Matt opens says what doesn't add up.
  partial.conflicts = [...dataHeld, ...clash].filter((l) => / conflict: |^address to confirm: /.test(l));
  // A house the send gate holds anyway keeps that reason; these only stop one
  // that would have gone.
  const sv = normalizePricingV2(saved?.pricingV2);
  if (sv.maoPct===75 && sv.targetFee===15000 && v2?.grade==="A" && engineLive(saved)) {
    const supported=supportedValue(buildSnapshot({extraction,partial,contact:{}}),extraction.address);
    if (!supported || v2.arv>supported*1.03)
      dataHeld.push("Check ARV: need 3–4 similar renovated sales within a year supporting this price");
  }
  if (!engineSendGate({ engine, liveB: sv.liveB, requireVerifiedValue: sv.requireVerifiedValue, floorPct: sv.sendFloorPct, open: v2?.grade === "B" ? gradeBOpen(v2, sv) : 0 })) dataHeld = [...dataHeld, ...clash];
  const dataWhy = dataHeld.length ? `the underwrite's own checks held it: ${dataHeld.join("; ")}` : "";
  if (engineLive(saved)) {
    const why = await sendEngine(job, ctx, { extraction, partial, engine, b, zillowWhy: dataWhy });
    if (!why) return;
    job.brickedHeld = why;
  } else if (engine?.v2) {
    job.brickedHeld = `the offer engine graded it ${engine.v2.grade} in the background (${engine.v2.triage})`;
  }
  // A "Price it" draft for Matt, like draft and skeleton mode, with our own evidence on it.
  job.draftOnly = true;
  const v = engine?.v2 || null;
  job.subjectLine = [subjectLineOf(subject, job.listPrice), arv?.arv ? `our comps ARV ${fmtMoney(arv.arv)}` : "",
    scan ? `rehab ${fmtMoney(repairs)} from ${job.photosAnalyzed} photos` : "",
    v?.walkAway > 0 ? `engine open ${fmtMoney(v.open)} / walk-away ${fmtMoney(v.walkAway)}` : ""].filter(Boolean).join(" · ");
  if (v) engineOnDraft(partial, v);
  // Grade B in the shadow, or held live (2026-11-10): the Price-it draft shows its lower number.
  await noteGradeB(job, ctx, { engine, partial, dataHeld: dataWhy, sendWhy: engineLive(saved) ? job.brickedHeld || "" : "" });
  // The list price goes on the draft, as the draft-only path has always done (audit 2026-12-10, U6).
  return finishHeld(job, ctx, { extraction: { ...extraction, askingPrice: extraction.askingPrice || job.listPrice || 0 }, held: [ENGINE_HOLD], partial });
}

/**
 * engineOnDraft(partial, v2) → the draft's partial, carrying the engine's answer for Matt.
 *
 * Audit 2026-11-09 (UWM-05): the Price-it draft opened on the bare photo scope, which runs about
 * 0.88x Matt's own rehab, and showed nothing of the engine's, so Matt priced from a lighter
 * number than the engine had. Now `draft.engine` carries { grade, arv, rehab, rehabWhy, open,
 * walkAway, triage, reasons } (the offer editor reads it), and when the engine's rehab is above
 * the scope an "age_floor" allowance row carries the difference, so the draft opens on it.
 */
export function engineOnDraft(partial, v = {}) {
  partial.engine = { ...(v.scopeComparison ? { scopeComparison: v.scopeComparison } : {}),
    ...(v.valueConflict ? { theirArv: v.theirArv } : {}),
    ...(v.misses?.length ? { misses: v.misses } : {}), grade: v.grade || "C", arv: v.arv || 0, rehab: v.rehab || 0, rehabWhy: v.rehabWhy || "", open: v.open || 0,
    walkAway: v.walkAway || 0, triage: v.triage || "", reasons: [...(partial.conflicts || []), ...(v.reasons || [])].slice(0, 12) };
  const scoped = Number(partial.repairs) || 0;
  if (!(Number(v.rehab) > scoped)) return partial;
  const base = partial.rehabState || seedRoomCounts(undefined, { beds: Number(partial.subject?.beds) || 0, baths: Number(partial.subject?.baths) || 0 });
  const contingency = 1 + (Number(base?.contingency) || 0) / 100;
  const row = { id: "age_floor", key: "age_floor", label: `Offer engine's rehab floor: ${v.rehabWhy || "the age floor"}`,
    cost: Math.ceil((Number(v.rehab) - scoped) / contingency / 100) * 100 };
  const state = withAllowance(base, [...(base.allowance || []).filter((r) => r.key !== "age_floor"), row]);
  const priced = priceScope(state, Number(partial.subjectSqft) || 0);
  partial.rehabState = state;
  partial.scope = priced.lines;
  partial.repairs = priced.total;
  return partial;
}

/**
 * engineSendGate({ engine, liveB }) → "" | why the engine's number stays a draft
 * Live on grade A (Matt, 2026-11-04), and on grade B when `liveB` is "live" (2026-11-10: it then
 * opens lower, gradeBOpen). A house it can't measure against a seller's number or a list price, a
 * no-fit, a turnkey, or a killer fact stays Matt's, with the reason on it. Grade B passes exactly
 * the checks grade A does; only the grade check lets it through.
 */
export const ENGINE_SENDS_TRIAGE = new Set(["hot", "workable", "long_shot"]);
// `floorPct` (pricingV2.sendFloorPct, Matt 2026-12-07: "send out the actual offer on what we can
// do"): a no-fit still goes when the number it opens at (`open`: grade B's lower one; the engine's
// open by default) is at least this % of the seller's number or the list price. 70 = as before.
export function engineSendGate({ engine = null, liveB = "off", requireVerifiedValue = false, floorPct = 70, open = 0 } = {}) {
  const v = engine?.v2;
  if (!v) return "the offer engine had nothing to price (no ARV from any read)";
  // What the engine can't know (audit 2026-11-09), said plainly ahead of the grade it also costs:
  // an uncapped walk-away over the list price, or far over the seller's own number.
  if (v.overList) return "the offer engine's number is over the list price: yours to price";
  if (v.triage === "over_theirs") return "our walk-away is far over their number, likely an ARV error: yours to price";
  const hold = valueHold(v, requireVerifiedValue);
  if (hold) return hold;
  const bGoes = v.grade === "B" && liveB === "live";
  if (v.grade !== "A" && !bGoes) return `the offer engine graded it ${v.grade || "C"}${(v.misses || []).length ? ` (not sure of: ${v.misses.join(", ")})` : ""}${(v.killers || []).length ? ` — ${v.killers.join(", ")}` : ""} — yours to price`;
  if (!(v.walkAway > 0) || !(v.open > 0)) return "the offer engine's number came out at nothing";
  if (v.triage === "turnkey") return "turnkey by the offer engine's read — nothing for a flipper to add";
  if (v.triage === "unknown") return "no list price or seller's number to measure the offer engine's number against";
  if (!ENGINE_SENDS_TRIAGE.has(v.triage)) {
    const low = lowOfferShare({ v, floorPct, open });
    if (low.goes) return "";
    if (low.floor < 0.7 && low.share != null) {
      return `no fit: the offer engine's ${fmtMoney(low.open)} open is ${Math.round(low.share * 100)}% of ${v.against || "their number"}, under the ${Math.round(low.floor * 100)}% floor`;
    }
    return `no fit: the offer engine's ${fmtMoney(v.walkAway)} walk-away is ${Math.round((v.spread || 0) * 100)}% of ${v.against || "their number"}`;
  }
  return "";
}

/**
 * lowOfferShare({ v, floorPct, open }) → { goes, share, floor, open }
 * A no-fit's open against the number the engine measured it on (their number, else the list price:
 * the walk-away over its spread). `goes` when the floor is under 70 and the open reaches it.
 */
export function lowOfferShare({ v = null, floorPct = 70, open = 0 } = {}) {
  const floor = Math.min(70, Math.max(30, Number(floorPct) || 70)) / 100;
  const sent = Number(open) > 0 ? Number(open) : Number(v?.open) || 0;
  const spread = Number(v?.spread) || 0;
  const theirs = spread > 0 && Number(v?.walkAway) > 0 ? Number(v.walkAway) / spread : 0;
  if (v?.triage !== "no_fit" || !(sent > 0) || !(theirs > 0)) return { goes: false, share: null, floor, open: sent };
  const share = sent / theirs;
  return { goes: floor < 0.7 && share >= floor, share, floor, open: sent };
}

/**
 * gradeBPlan({ engine, saved, dataHeld, sendWhy }) → null | { mode, open, engineOpen, walkAway, pct, wouldSend, sent, held }
 *
 * What grade B does with a house the engine graded B (Matt, 2026-11-10), for its record, the draft
 * and the timeline. Null with pricingV2.liveB "off", or for any grade but B: those houses are
 * exactly as before.
 *   shadow  `wouldSend`: what the send gates would have said had grade B been live (the run's own
 *           data holds, `dataHeld`, then engineSendGate). Nothing is sent.
 *   live    `held`: why it stayed a draft (sendEngine's own reason, `sendWhy`), shown with the
 *           lowered number. Grade B goes live only beside grade A (liveA).
 */
export function gradeBPlan({ engine = null, saved = {}, dataHeld = "", sendWhy = "" } = {}) {
  const v = engine?.v2;
  const s = normalizePricingV2(saved?.pricingV2);
  if (s.liveB === "off" || v?.grade !== "B") return null;
  const open = gradeBOpen(v, s);
  const why = s.liveB === "shadow"
    ? dataHeld || engineSendGate({ engine, liveB: "live", requireVerifiedValue: s.requireVerifiedValue, floorPct: s.sendFloorPct, open })
    : sendWhy || dataHeld || (!s.liveA ? "grade-A numbers aren't live, so grade B waits too"
      : (v.valueConflict || s.requireVerifiedValue) ? engineSendGate({ engine, liveB: "live", requireVerifiedValue: s.requireVerifiedValue, floorPct: s.sendFloorPct, open }) : "");
  const stop = why || (open > 0 ? "" : "the lower open came out at nothing");
  return { mode: s.liveB, open, engineOpen: Math.round(Number(v.open) || 0), walkAway: Math.round(Number(v.walkAway) || 0), pct: s.gradeBOpenPct,
    wouldSend: !stop, sent: false, held: stop };
}

/** gradeBLine(plan) → "Engine (B): would send $280,250 (10% under its $311,500 open)…", or "" for none. */
export function gradeBLine(plan = null) {
  if (!plan || !(plan.open > 0)) return "";
  const under = `${plan.pct}% under its ${fmtMoney(plan.engineOpen)} open`;
  if (plan.sent) return `Grade B: opened at ${fmtMoney(plan.open)}, ${plan.pct}% under the engine's ${fmtMoney(plan.engineOpen)} (walk-away ${fmtMoney(plan.walkAway)}).`;
  if (plan.mode === "shadow") {
    return plan.wouldSend
      ? `Engine (B): would send ${fmtMoney(plan.open)} (${under}). In the shadow, so nothing was sent.`
      : `Engine (B): would open at ${fmtMoney(plan.open)} (${under}), but it would have been held: ${plan.held}. In the shadow, so nothing was sent.`;
  }
  return `Engine (B): opens at ${fmtMoney(plan.open)} (${under}), held for you: ${plan.held}.`;
}

/**
 * noteGradeB(job, ctx, { engine, partial, dataHeld, sendWhy }) → the plan, or null
 * A grade-B house that stayed a draft: the plan goes on the house's record, on the draft's engine
 * read (engine mode's Price-it draft) and the run's subject line, and finishHeld puts its line in
 * the held note and on the timeline.
 */
async function noteGradeB(job, ctx, { engine = null, partial = null, dataHeld = "", sendWhy = "" } = {}) {
  const plan = gradeBPlan({ engine, saved: ctx.saved, dataHeld, sendWhy });
  if (!plan) return null;
  job.gradeB = plan;
  job.gradeBLine = gradeBLine(plan);
  if (partial?.engine) partial.engine.gradeB = plan;
  if (job.gradeBLine && job.subjectLine) {
    job.subjectLine = `${job.subjectLine} · grade B ${plan.mode === "shadow" ? (plan.wouldSend ? "would send" : "would open at") : "opens at"} ${fmtMoney(plan.open)}`;
  }
  await recordGradeB({ store: ctx.store, locationId: ctx.locationId, address: engine?.address || job.address || "", gradeB: plan });
  return plan;
}

/**
 * siblingFinished(job, ctx, address) → true when another run of this agent's house made its row
 * while this one was running (the job is then finished as a duplicate of it, nothing made).
 *
 * The checks at the top of the run (findOfferOut, findRecent) only see what had finished when it
 * started; two runs a few seconds apart both passed them and both sent (audit 2026-11-09). Asked
 * again right before an offer is made: the old machine's, Bricked's and the engine's.
 */
async function siblingFinished(job, ctx, address) {
  const { client, locationId, store } = ctx;
  const q = { store, locationId, contactId: job.contactId, address, ignoreId: job.replaceOfferId };
  const other = (await findOfferOut(q).catch(() => null)) || (await findRecent(q).catch(() => null));
  if (!other || other.id === job.offerId) return false;
  job.status = "done";
  job.phase = "";
  job.offerId = other.id;
  job.offerUrl = other.pdfUrl || null;
  job.cashAmount = other.cashAmount ?? null;
  job.duplicateOf = other.id;
  job.finishedAt = new Date().toISOString();
  await setTag(client, job.contactId, UW_TAGS.done, job.warnings);
  await note(client, job.contactId, `Another underwrite of ${address} for this agent finished first. This one made nothing.`, job.warnings);
  return true;
}

// Publishes the offer engine's grade-A number (pricingV2.liveA). The offer opens at the engine's
// `open`, carries its walk-away and grade on `offer.pricing` (the counter band, numberApproved and
// the walk-away negotiation read it), and goes to the agent the way a clean underwrite does.
// With pricingV2.liveB "live" (Matt, 2026-11-10) a grade-B house goes the same way under every
// same guard, opening gradeBOpenPct lower (gradeBOpen); `pricing.engineOpen` keeps the engine's
// own open. It never walks up on a counter by itself (walkawayOffer is grade A only) and its yes
// waits for Matt's approval (numberApproved reads the walk-away on grade A only).
// → "" when the offer was made (or the thread's pass finished the run), else why it stays a draft.
async function sendEngine(job, ctx, { extraction, partial, engine, b = null, zillowWhy = "" }) {
  const { client, locationId, saved, store, deps } = ctx;
  if (job.reviewOnly) return job.factCheck || job.backupReason || zillowWhy || "Recovered for review only";
  if (job.backupReason || zillowWhy) return job.backupReason || zillowWhy;
  const s = normalizePricingV2(saved?.pricingV2);
  const gradeB = engine?.v2?.grade === "B";
  const open = engine?.v2 ? (gradeB ? gradeBOpen(engine.v2, s) : engine.v2.open) : 0;
  const why = engineSendGate({ engine, liveB: s.liveB, requireVerifiedValue: s.requireVerifiedValue, floorPct: s.sendFloorPct, open });
  if (why) return why;
  if (!(open > 0)) return "the offer engine's number came out at nothing";
  if (s.maoPct === 75 && s.targetFee === 15000) {
    const margin = flipMargin({ arv: engine.v2.arv, rehab: engine.v2.rehab, offer: open, fee: s.targetFee }, saved);
    if (!(margin?.downside > 0)) return "Check flip costs: projected profit is missing or nonpositive at 5% lower resale and 15% higher repairs";
  }
  if (job.dryRun) return "dry run — nothing was published";
  if (!AUTO_UNDERWRITE_ENABLED) return "AUTO_UNDERWRITE_ENABLED is not set on the broker";
  if (typeof deps?.createOffer !== "function") return "no offer maker wired here";
  if (await stopForThread(job, ctx, extraction.address)) return "";
  // One house, one underwrite (audit 2026-11-09: two live engine offers 30 s apart on one house).
  // A run takes minutes; another run of this agent's house may have made its row meanwhile.
  if (await siblingFinished(job, ctx, extraction.address)) return "";
  const v = engine.v2;
  const listPrice = Number(engine.reads?.list) || 0;
  job.phase = "creating";
  job.draftOnly = false;
  job.skeleton = false;
  job.subjectLine = "";
  const result = await deps.createOffer({
    locationId, client,
    body: {
      contactId: job.contactId,
      inputs: { address: extraction.address, arv: v.arv, repairs: v.rehab, askingPrice: listPrice, priceOverride: open },
      settings: { ...(saved || {}), underwriteMode: UW_MODE, maoPctOfArv: s.maoPct, wholesaleFee: s.targetFee },
      scope: [],
      snapshot: buildSnapshot({ extraction, partial, contact: { id: job.contactId, name: job.contactName || "", phone: "", email: "" } }),
    },
  });
  const offer = result.offer;
  // sellerNumber: what they said they'd take, which capped the engine; numberApproved never
  // approves an amount above it (Matt, 2026-11-09).
  // A grade-B send says so: `engineOpen` is the engine's own open, `open` the lower one it went at.
  const plan = gradeB ? { ...gradeBPlan({ engine, saved }), open, wouldSend: true, sent: true, held: "", offerId: offer.id } : null;
  offer.pricing = { live: true, grade: v.grade, listPrice, misses: v.misses || [], open, walkAway: v.walkAway, investorPrice: v.investorPrice, arv: v.arv, rehab: v.rehab,
    rehabWhy: v.rehabWhy, triage: v.triage, spread: v.spread, version: v.version, at: v.at, moves: 0,
    sellerNumber: Math.round(Number(engine.reads?.sellerNumber) || 0),
    // Under 70% of theirs, sent because it reached the send floor (Matt, 2026-12-07).
    ...(v.triage === "no_fit" ? { low: true, floorPct: s.sendFloorPct } : {}),
    ...(plan ? { engineOpen: plan.engineOpen, lowerOpenPct: plan.pct } : {}) };
  offer.autoUnderwrite = { ...auditTrail(job, extraction, { ok: true }), basis: "engine", grade: v.grade,
    ...(plan ? { gradeB: { open, engineOpen: plan.engineOpen, pct: plan.pct } } : {}) };
  const lead = await leadFor(job, ctx, offer.address || extraction.address);
  if (lead) offer.autoUnderwrite.leadSource = lead.source;
  await store.updateOffer(offer.id, offer).catch(() => {});

  job.status = "done";
  job.phase = "";
  job.offerId = offer.id;
  job.offerUrl = offer.pdfUrl || null;
  job.cashAmount = offer.cashAmount ?? null;
  job.arv = v.arv;
  job.repairs = v.rehab;
  job.finishedAt = new Date().toISOString();
  job.warnings.push(...(result.warnings || []));
  if (job.replaceOfferId && job.replaceOfferId !== offer.id) {
    try {
      const prior = await store.getOffer?.(job.replaceOfferId);
      if (prior?.status === "draft" && prior.locationId === locationId && !keepsTheirWork(job, prior)) await store.deleteOffer(prior.id || job.replaceOfferId);
    } catch (e) {
      job.warnings.push(`old draft not removed: ${String(e?.message || e).slice(0, 120)}`);
    }
  }
  await setTag(client, job.contactId, UW_TAGS.done, job.warnings);
  await note(client, job.contactId, [
    `Offer made by the offer engine on ${extraction.address}: ${fmtMoney(job.cashAmount || 0)} (grade ${v.grade}, walk-away ${fmtMoney(v.walkAway)}).`,
    ...(plan ? [gradeBLine(plan), `Grade B never comes up on a counter by itself, and a yes on it waits for your approval.`] : []),
    ``,
    `${s.maoPct}% of the ${fmtMoney(v.arv)} ARV, less ${fmtMoney(v.rehab)} rehab (${v.rehabWhy}), less the fee.`,
    ...(v.reasons || []).map((r) => `• ${r}`),
    b?.links?.share ? `Bricked report: ${b.links.share}` : null,
    ``,
    `It goes to the agent the way any clean underwrite does (Automation → Bot replies → Playbooks).`,
  ].filter((l) => l !== null).join("\n"), job.warnings);
  await recordRun(job, ctx, "underwrite_done", { cashAmount: job.cashAmount, arv: v.arv, repairs: v.rehab, basis: "engine", grade: v.grade,
    ...(plan ? { engineOpen: plan.engineOpen, note: gradeBLine(plan) } : {}) });
  if (plan) {
    job.gradeB = plan;
    await recordGradeB({ store, locationId, address: engine.address || extraction.address, gradeB: plan });
  }
  if (typeof deps?.onOfferCreated === "function") {
    try { await deps.onOfferCreated({ offer, job }); }
    catch (e) { job.warnings.push(`realm check: ${String(e?.message || e).slice(0, 120)}`); }
  }
  return "";
}

// Publishes Bricked's number as the offer. → "" when the offer was made (or
// the thread's pass finished the run), else why it stays a draft.
async function sendBricked(job, ctx, { extraction, partial, b, listPrice, repairsSource = "bricked" }) {
  const { client, locationId, saved, store, deps } = ctx;
  if (job.dryRun) return "dry run — nothing was published";
  if (!AUTO_UNDERWRITE_ENABLED) return "AUTO_UNDERWRITE_ENABLED is not set on the broker";
  if (typeof deps?.createOffer !== "function") return "no offer maker wired here";
  const pct = brickedSendPct(saved);
  const settings = { ...(saved || {}), underwriteMode: UW_MODE, maoPctOfArv: pct };
  const cash = listPrice > 0
    ? calculateOffers({ address: extraction.address, arv: b.arv, repairs: b.repairs, askingPrice: listPrice, priceOverride: 0 }, settings).offers.cash.amount
    : 0;
  const pctOfList = Number(saved?.maxOfferPctOfList) > 0 ? Number(saved.maxOfferPctOfList) : UW_MAX_PCT_OF_LIST;
  const { cap } = capToList({ cash, listPrice, pct: pctOfList });
  const why = brickedSendGate({ b, minConfidence: brickedSendMinConfidence(saved), listPrice: listPrice || 0, cash, cap, repairsSource });
  if (why) return why;
  if (await stopForThread(job, ctx, extraction.address)) return "";
  // One house, one underwrite (audit 2026-11-09), as in sendEngine.
  if (await siblingFinished(job, ctx, extraction.address)) return "";

  job.phase = "creating";
  job.draftOnly = false;
  job.skeleton = false;
  job.subjectLine = "";
  const result = await deps.createOffer({
    locationId, client,
    body: {
      contactId: job.contactId,
      inputs: { address: extraction.address, arv: b.arv, repairs: b.repairs, askingPrice: listPrice },
      settings,
      scope: [],
      snapshot: buildSnapshot({ extraction, partial, contact: { id: job.contactId, name: job.contactName || "", phone: "", email: "" } }),
    },
  });
  const offer = result.offer;
  offer.autoUnderwrite = { ...auditTrail(job, extraction, { ok: true }), basis: "bricked", sentPct: pct, repairsSource };
  const lead = await leadFor(job, ctx, offer.address || extraction.address);
  if (lead) offer.autoUnderwrite.leadSource = lead.source;
  await store.updateOffer(offer.id, offer).catch(() => {});

  job.status = "done";
  job.phase = "";
  job.offerId = offer.id;
  job.offerUrl = offer.pdfUrl || null;
  job.cashAmount = offer.cashAmount ?? null;
  job.arv = b.arv;
  job.repairs = b.repairs;
  job.finishedAt = new Date().toISOString();
  job.warnings.push(...(result.warnings || []));
  // As the full run does: the draft this replaced would sit on Today as
  // "Price it" beside the offer that just went (61180 Tapadera, 2026-10-28).
  if (job.replaceOfferId && job.replaceOfferId !== offer.id) {
    try {
      const prior = await store.getOffer?.(job.replaceOfferId);
      if (prior?.status === "draft" && prior.locationId === locationId && !keepsTheirWork(job, prior)) await store.deleteOffer(prior.id || job.replaceOfferId);
    } catch (e) {
      job.warnings.push(`old draft not removed: ${String(e?.message || e).slice(0, 120)}`);
    }
  }
  await setTag(client, job.contactId, UW_TAGS.done, job.warnings);
  await note(client, job.contactId, [
    `Offer made from Bricked.ai on ${extraction.address}: ${fmtMoney(job.cashAmount || 0)}.`,
    ``,
    `${pct}% of Bricked's ${fmtMoney(b.arv)} ARV (${job.arvBasis}), minus ${fmtMoney(b.repairs)} repairs${repairsSource === "size" ? " (the medium rehab for its size, never under 60k — Bricked had no repair estimate)" : repairsSource === "calibrated" ? " (your calibrated rehab floor for a house its age)" : ""}, minus the fee.`,
    b.asIs > 0 ? `Bricked's as-is value: ${fmtMoney(b.asIs)}.` : null,
    b.links?.share ? `Bricked report: ${b.links.share}` : null,
    ``,
    `It goes to the agent the way any clean underwrite does (Automation → Bot replies → Playbooks).`,
  ].filter((l) => l !== null).join("\n"), job.warnings);
  await recordRun(job, ctx, "underwrite_done", { cashAmount: job.cashAmount, arv: b.arv, repairs: b.repairs, basis: "bricked" });
  if (typeof deps?.onOfferCreated === "function") {
    try { await deps.onOfferCreated({ offer, job }); }
    catch (e) { job.warnings.push(`realm check: ${String(e?.message || e).slice(0, 120)}`); }
  }
  return "";
}

const brickedArvComps = (b) => {
  const arv = (b.comps || []).filter((c) => c.use === "arv");
  return arv.some((c) => c.selected) ? arv.filter((c) => c.selected) : arv;
};

/** brickedBasis(b) → "Bricked.ai — 4 of 5 ARV comps renovated, 82% confidence" */
export function brickedBasis(b = {}) {
  const comps = brickedArvComps(b);
  return [
    "Bricked.ai",
    [comps.length ? `${comps.filter((c) => isRenovatedComp(c)).length} of ${comps.length} ARV comps renovated` : "",
      b.arvConfidence != null ? `${Math.round(b.arvConfidence * 100)}% confidence` : ""].filter(Boolean).join(", "),
  ].filter(Boolean).join(" — ");
}

/** brickedLine(b) → "Bricked ARV $640,000 · as-is $455,000 · repairs $85,000" */
export function brickedLine(b = {}) {
  return [
    b.arv > 0 ? `Bricked ARV ${fmtMoney(b.arv)}` : "",
    b.asIs > 0 ? `as-is ${fmtMoney(b.asIs)}` : "",
    b.repairs != null ? `repairs ${fmtMoney(b.repairs)}` : "",
  ].filter(Boolean).join(" · ");
}

// The house as Bricked has it, in the subject shape the draft carries.
export function brickedSubject(b = {}, resolved = null) {
  const s = b.subject || {};
  return {
    lat: s.lat ?? resolved?.lat ?? null, lng: s.lng ?? resolved?.lng ?? null,
    beds: s.beds ?? null, baths: s.baths ?? null, sqft: s.sqft ?? null, yearBuilt: s.yearBuilt ?? null,
    lotSqft: null, homeType: null, units: null, stories: null, subdivision: null, material: null,
  };
}

/**
 * brickedPartial(b) → the draft's ARV and repairs from Bricked, and the read
 * itself (trimmed) for the editor and the offer page to show.
 */
export function brickedPartial(b = {}) {
  const clip = (s, n) => (s ? String(s).slice(0, n) : null);
  return {
    ...(b.arv > 0 ? { arv: { arv: b.arv, basis: brickedBasis(b) } } : {}),
    ...(b.repairs != null ? { repairs: b.repairs } : {}),
    bricked: {
      at: new Date().toISOString(),
      arv: b.arv, arvConfidence: b.arvConfidence, arvReasoning: clip(b.arvReasoning, 800),
      asIs: b.asIs, asIsConfidence: b.asIsConfidence,
      repairs: b.repairs, repairLines: (b.repairLines || []).slice(0, 20),
      // The house's own grade (C1 best … C6 worst) and renovation score, for
      // the rehab: lost until 2026-11-04.
      subject: { condition: b.subject?.condition ?? null, renovationScore: b.subject?.renovationScore ?? null, sqft: b.subject?.sqft ?? null, yearBuilt: b.subject?.yearBuilt ?? null },
      comps: (b.comps || []).filter((c) => c.selected || c.use === "arv").slice(0, 12).map((c) => ({
        address: c.address, use: c.use, price: c.lastSale?.price ?? null, soldAt: c.lastSale?.at ?? null,
        sqft: c.sqft, beds: c.beds, baths: c.baths, yearBuilt: c.yearBuilt,
        renovated: isRenovatedComp(c), renovationScore: c.renovationScore, condition: c.condition, adjustedValue: c.adjustedValue,
      })),
      link: b.links?.share || null, dashboard: b.links?.dashboard || null,
    },
  };
}

/* ---------- the notes a human reads ---------- */

function doneNote(job, arv, repairs) {
  const comps = job.compsUsed
    .map((c) => `  • ${c.address} — ${fmtMoney(c.price)}${c.sqft ? `, ${c.sqft.toLocaleString()} sqft` : ""}, ${c.distance} mi, ${c.condition}`)
    .join("\n");
  return [
    `Auto-underwrite complete for ${job.address}.`,
    ``,
    `Cash offer: ${fmtMoney(job.cashAmount || 0)} (maximum-offer rule: % of ARV − repairs − fee)`,
    `ARV ${fmtMoney(arv?.arv || 0)} — ${job.arvBasis}`,
    `Repairs ${fmtMoney(repairs)} from ${job.photosAnalyzed} listing photos`,
    ...checksBlock(job),
    ``,
    `Comps used:`,
    comps || "  (none)",
    ``,
    job.offerUrl ? `Offer document: ${job.offerUrl}` : "",
    ``,
    `Nothing has been sent — review it in History and send when you're happy.`,
  ].filter((l) => l !== null).join("\n");
}

function heldNote(job, held) {
  // The warnings are the half of the story the gates can't tell. A gate says
  // "0 listing photos"; the warning beside it says "Zillow lookup failed
  // (Apify 402)", which is the difference between a house with no pictures and
  // an account out of credits. They were collected and then shown to nobody.
  const warnings = (job.warnings || []).slice(0, 6);
  if (job.draftOnly) {
    return [
      `Draft ready for your comps — ${job.address || "no address found"}.`,
      ...(job.subjectLine ? [``, job.subjectLine] : []),
      ``,
      job.manual
        ? `Nothing was looked up, priced or sent. Open it in the app to price it.`
        : job.bricked
        ? `Bricked.ai's ARV and repairs are on the draft. Nothing was priced or sent — open it in the app to set the number.`
        : `No comps were pulled and nothing was priced or sent. Open the draft in the app to price it.`,
      ...(job.bricked?.link ? [`Bricked report: ${job.bricked.link}`] : []),
      ...(job.brickedHeld ? [`Didn't send itself: ${job.brickedHeld}.`] : []),
      ...(job.gradeBLine ? [job.gradeBLine] : []),
    ].join("\n");
  }
  return [
    `Auto-underwrite held for review — ${job.address || "no address found"}.`,
    ``,
    `Why:`,
    ...held.map((h) => `  • ${h}`),
    ...(warnings.length ? [``, `What went wrong along the way:`, ...warnings.map((w) => `  • ${w}`)] : []),
    ``,
    job.arv ? `ARV so far: ${fmtMoney(job.arv)} (${job.arvBasis})` : "",
    job.repairs ? `Scope so far: ${fmtMoney(job.repairs)} from ${job.photosAnalyzed} photos` : "",
    ...checksBlock(job),
    ``,
    `The work done so far is saved as a draft — open it in the app and it picks up where this stopped.`,
  ].filter(Boolean).join("\n");
}

// What the buyer-view checks did, as note lines. Empty when they didn't run.
function checksBlock(job) {
  const lines = checksLines(job.checks);
  if (!lines.length) return [];
  const before = job.checksBefore;
  const moved = before && (before.arv !== job.arv || before.repairs !== job.repairs)
    ? [`  (before the checks: ARV ${fmtMoney(before.arv || 0)}, repairs ${fmtMoney(before.repairs || 0)})`] : [];
  return ["", "Buyer-view checks:", ...lines.map((l) => `  • ${l}`), ...moved];
}
