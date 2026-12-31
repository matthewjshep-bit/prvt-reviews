import { previewSignal } from "../conditional-price.js";
// routes/offers.js — the offer generator API. Everything the app does lives
// here: calculate offers, render the offer document (JPEG preview + PDF via
// cardgen), and associate the offer with a GHL contact (custom fields + note +
// tag). Mounted at /api/offers.
//
//   GET    /api/offers/settings              location calculation defaults
//   PUT    /api/offers/settings
//   POST   /api/offers/settings/exhibit      store a standing PSA exhibit (EMD check / proof of funds)
//   POST   /api/offers/calculate             pure calc — no side effects
//   POST   /api/offers/preview               render document, return data URL
//   GET    /api/offers/contacts?query=       GHL contact typeahead
//   POST   /api/offers                       create: calc + document + attach
//   GET    /api/offers?contact_id=&limit=&lean=  list saved offers (lean=1 → table rows)
//   GET    /api/offers/:id
//   PUT    /api/offers/:id                    save an existing offer in place (same id, re-rendered docs)
//   PATCH  /api/offers/:id/workspace          autosave the editor's comps/rehab workspace only
//   DELETE /api/offers/:id
//   PATCH  /api/offers/:id/status            record an offer outcome (sent/countered/no_response/passed/we_passed/accepted)
//   PATCH  /api/offers/status                bulk outcome for a selection of offers
//   POST   /api/offers/:id/send              send offer docs via text/email
//   POST   /api/offers/:id/psa               render the Washington purchase & sale agreement package
//   GET    /api/offers/:id/psa.pdf
//   POST   /api/offers/:id/contract          render the generic purchase & sale contract PDF
//   GET    /api/offers/:id/contract.pdf
//   POST   /api/offers/:id/assignment        render the assignment of contract PDF (dispositions)
//   GET    /api/offers/:id/assignment.pdf
//   POST   /api/offers/:id/netsheet          render the seller net comparison one-pager
//   GET    /api/offers/:id/netsheet.pdf
//   POST   /api/offers/contacts/:id/enrich    AI conversation summary → proposed fields/tags (preview)
//   POST   /api/offers/contacts/:id/enrich/apply    write approved fields/tags/note to the contact
//   POST   /api/offers/enrich/sweep           batch enrich: all contacts active in a window (auto-apply)
//   GET    /api/offers/enrich/sweep           current/last sweep job (the UI polls this)
//   POST   /api/offers/enrich/sweep/cancel    stop after the in-flight contact
//   GET    /api/offers/contacts/:id/record    full record: standard + custom fields + app deals
//   PUT    /api/offers/contacts/:id/record    save standard/custom field edits
//   GET    /api/offers/field-registry          all app-owned field definitions by source
//   POST   /api/offers/custom-fields           create one custom field (idempotent)
//   GET    /api/offers/deals                  offers promoted to active deals
//   POST   /api/offers/:id/deal               promote an offer to a deal (under contract)
//   PATCH  /api/offers/:id/deal               update stage / terms / walkthrough / parties / access
//   POST   /api/offers/:id/deal/checklist     tick, re-date, reassign, remove or add one closing-checklist item
//   GET/POST /api/offers/:id/deal/showing/ask-agent   the walkthrough-window text to the listing agent; send it
//   POST   /api/offers/:id/deal/showing/rsvp  a buyer's walkthrough answer, set by hand
//   DELETE /api/offers/:id/deal               un-promote (mistake correction)
//   POST   /api/offers/:id/deal/investors     link a disposition investor (GHL contact)
//   POST   /api/offers/:id/deal/suggest-investors   AI-suggest investors from conversation history
//   POST   /api/offers/automations/deal-interest    GHL workflow webhook: Conversation AI flags interest → link investor to the deal they messaged about
//   GET/PUT /api/offers/automations/conversation/config   the Conversation AI config (persona, playbooks, routing, auto-send, rules)
//   POST   /api/offers/automations/conversation     GHL workflow webhook: inbound text → AI-drafted reply (agent or investor); /automations/reply is an alias
//   GET    /api/offers/automations/conversation     open + scheduled drafts, live drafting jobs
//   GET    /api/offers/automations/conversation/history?days=   every draft in the window + per-intent stats
//   GET    /api/offers/automations/conversation/workflows       the location's GHL workflows for the action picker
//   POST   /api/offers/automations/conversation/test            run the pipeline in preview (nothing saved or sent)
//   POST   /api/offers/automations/conversation/:id/send|dismiss|hold   act on a draft; send is dry-run unless CARD_SENDS_ENABLED
//   POST   /api/offers/automations/conversation/:id/actions/:actionId/apply   run a suggested action
//   PATCH  /api/offers/:id/deal/investors/:contactId    evaluation status
//   DELETE /api/offers/:id/deal/investors/:contactId    unlink
//   POST   /api/offers/deals/sync-investor-tags   backfill the on-deal GHL tag for all deal investors

// Rotate bounded checks so ten blocked contacts cannot monopolize every tick.
export function pendingBatch(waiting, limit, now) {
  if (!waiting.length || limit <= 0) return [];
  const offset = Math.floor(now / 900000) % Math.ceil(waiting.length / limit);
  return waiting.slice(offset * limit, (offset+1) * limit);
}

import { driveOpenPromises } from "../promise-driver.js";
import { heldSummary, LANE_BACK_ON_CLOCK_MS } from "../shared/lane-breaker.js";
import { agreeInvestorPrice } from "../investor-price.js";
import { settlePromise, notePromiseInHandText } from "../promise-sweep.js";
// An outcome that means we no longer owe them a number on that house.
const PROMISE_SETTLING_STATUSES = new Set(["sent", "countered", "no_response", "passed", "we_passed", "unavailable"]);
import express from "express";
import crypto from "node:crypto";
import { store, offerWriteGeneration, offerWritesSince } from "../store.js";
import { autoPricingOn, calculateOffers, effectiveSettings, fmtMoney, netComparison, stampAutoPricing, stampGrokOffers, grokOffersOn, anotherLookSendsOn, underwriteMode } from "../shared/offer-calc.js";
import { SECRET_SETTINGS_FIELDS, withoutSecrets, pricingSettings, scrubOfferSecrets } from "../shared/settings-secrets.js";
import { offerMath, mathSentence } from "../shared/offer-breakdown.js";
import {
  SETTABLE_STATUSES, STATUS_HISTORY_PHRASE, STATUS_RANK, OPEN_STATUSES, isNegotiable, isExpired, isHot, offerHeat,
  effectiveStatus, statusAfterSend, statusAfterUnpromote,
  INVESTOR_STATUSES, investorStatus, dealOutreachPaused, outreachPausedReason, spokenForSomeoneElse, priceAgreed, priceLocked, REVIVABLE_STATUSES, weDecline, weWalkAway, dealIsOver,
  numberApproved, termsOnLetter, WE_PASS_REASONS, WE_PASS_REASON, normalizeWePassReason,
  WAITS_FOR_PERSON_LINE,
} from "../shared/offer-status.js";
import { currentOffers, houseRowFor, paperCheck, annotateCurrent, groupHouses, resolveHouse, houseKey, pricedAt, holdNumber, rowOnHouse } from "../shared/current-offer.js";
import { paperAfterSilenceDue, paperAfterAnswerDue, paperWent, floatSentIndex, PAPER_FLOAT_MAX_DAYS, sendsItselfOnClear, isRoughNumber } from "../shared/paper-follows.js";
import { noFitLine, stanceWaitingFor } from "../shared/number-stance.js";
import { planRequote } from "../shared/requote.js";
import { OFFER_TYPES, OFFER_TYPE_LABEL, normalizeOfferTypes, offerTypeOf, offerTypeWhy } from "../shared/offer-type.js";
import { attachOfferListColumns, createLeanBook, createOffersListCache, createSharedRead, LEAN_BOOK_LIMIT } from "../offers-list.js";
import { buildFeedbackPackage, renderFeedbackHtml } from "../shared/deal-feedback.js";
import { startFeedbackScan, getScanJob, publicScanJob } from "../feedback-scan.js";
import {
  startFollowUpSweep, getFollowUpJob, publicFollowUpJob, cancelFollowUpSweep, CURSOR_NAME as FOLLOW_UP_CURSOR, secondLookCandidates,
  agentCandidates, investorCandidates,
} from "../follow-up-sweep.js";
import { runCounterHolds } from "../counter-hold.js";
import { readSpend } from "../ai-spend.js";
import { scrubMessage } from "../app-errors.js";
import { dueStep } from "../shared/follow-up.js";
import { holdFor, botEventsByContact } from "../bot-hold.js";
import { holdLine, botHold, paceOf } from "../shared/bot-hold.js";
import { optedOutFor, OPT_OUT_UNREAD_LINE } from "../opt-out.js";
import { optOutTagsOf, optedOutLine } from "../shared/opt-out.js";
import { autoAcceptCeiling } from "../shared/auto-accept.js";
import { buyerCeiling, normalizeFellThroughCode, FELL_THROUGH_LABEL } from "../shared/post-mortem.js";
import { buildOfferDocument, buildScopeDocument, buildScopeNotesDocument, buildCompsDocument, buildNetSheetDocument, moneyInWords } from "../offer-doc.js";
import { renderContractPdf } from "../contract-pdf.js";
import { renderPsaPdf } from "../psa-pdf.js";
import { PSA_MODES } from "../shared/wa-psa-template.js";
import {
  DEFAULT_CONTRACT_CLAUSES, DEFAULT_ASSIGNMENT_CLAUSES, ASSIGNMENT_TOKENS, ASSIGNMENT_PREAMBLE,
} from "../shared/contract-template.js";
import { fetchListingPhotos, fetchZillowPhotos, fetchZillowFacts, scanRehabFromPhotos, gradeCompConditions, anthropicErrorToHttp } from "../rehab-scan.js";
import { addressKey, addressQueryVariants, zillowUrl, zillowLookupForms, sameStreet, offerForms, parseUsAddress } from "../shared/us-address.js";
import { brickedProperty } from "../price-bricked.js";
import { pullComps } from "../comps-pull.js";
import { geocodeAddress } from "../geocode.js";
import { pullZillowComps, pullZillowActives, mergeFacts, streetKey } from "../comps-zillow.js";
import { checkSite, fetchBarriers, SIDES_MAX_RADIUS_MILES } from "../site-context.js";
import { claimVisualComps } from "../visual-underwrite.js";
import { leaveAnotherLook, listAnotherLook, readAnotherLooks, sendAnotherLook, sendAnotherLooks } from "../another-look.js";
import { sendGrokOffers } from "../grok-offers.js";
import { houseTurnedDown } from "../house-turned-down.js";
import { checksFor, summarizeChecks, checksLines } from "../shared/underwrite-checks.js";
import { similarity, milesBetween } from "../shared/comp-match.js";
import { markSides } from "../shared/same-side.js";
import { gradeComps, needsScrape } from "../comps-grade.js";
import {
  startUnderwrite, wantsDryRun, getJob as getUnderwriteJob, listJobs as listUnderwriteJobs, drainUnderwriteQueue, restartVanishedUnderwrites,
  cancelJob as cancelUnderwriteJob, publicJob as publicUnderwriteJob, retryArgs as retryUnderwriteArgs,
  AUTO_UNDERWRITE_ENABLED, fullAddressFor, consoleRunIsFull, brickedPartial,
  UW_POOL_BEDS_TOLERANCE, UW_POOL_BATHS_TOLERANCE, UW_POOL_SQFT_PCT, UW_ENRICH_CANDIDATES, paperAlreadyOut,
} from "../auto-underwrite.js";
import {
  startReply, startProactive, previewProactive, chooseProactiveKind, leadsWithNumber, floatStanceFor, listJobs as listReplyJobs, publicJob as publicReplyJob,
  sendReplyDraft, dismissReplyDraft, holdReplyDraft, applyDraftAction, previewConversation, conversationConfig, saveConversationConfig,
  stopMachineTextsForOffer, stopDealOutreach, RA_TAGS,
  recordInbound, numberWaits,
} from "../reply-agent.js";
import { attachmentUrls } from "../photo-addresses.js";
import { normalizeConversationAi, draftStats, normalizePassReason, PASS_REASON_LABEL, writeUpTermsText } from "../shared/conversation-ai.js";
import { publishedFromOf } from "../shared/calibration.js";
import { offerSendText, forRecordText } from "../shared/offer-send-text.js";
import { buildScorecard, maybeRunPriceScorecard, storedScorecard } from "../price-scorecard.js";
import { importThreadReads, startThreadReads, getThreadReadJob, CURSOR_NAME as THREAD_READS_CURSOR } from "../thread-reads.js";
import { questionTopics } from "../shared/thread-read.js";
import { normalizePricingV2 } from "../shared/price-engine.js";
import { graduationReport, readSpan } from "../shared/graduation.js";
import { storedReplyOutcomes } from "../reply-outcomes.js";
import { voiceScore } from "../shared/voice-score.js";
import { AUTONOMY_MODES, AUTONOMY_LABEL, AUTONOMY_GLOSS, AUTONOMY_DOES, applyAutonomy, detectAutonomy, autonomyTurnsDown, dialHeldReleasable } from "../shared/autonomy.js";
import { nextSendTime, spreadAcrossDay, machineHours } from "../conversation-scheduler.js";
import { machineWorkday } from "../shared/follow-up-engine.js";
import { normalizeDispoAutopilot } from "../dispo-autopilot.js";
import { promoteHeadsUp, postDispoLine, whenText } from "../slack-notify.js";
import { parseMoney } from "../shared/money.js";
import { normalizeShowing, applyShowingEdit, agentAskText, recordRsvp, RSVP_STATUSES } from "../shared/showing.js";
import { mergeParties } from "../shared/deal-parties.js";
import { mergeAccess, accessFor } from "../shared/deal-access.js";
import { normalizeChecklist, applyChecklistEdit, addChecklistItem, tickByDoc, tickById, GATES } from "../shared/deal-checklist.js";
// A deal keeps its deadlines and records who bought it (2026-11-09).
import { promoteDates, checklistForTerms, pacificYmd } from "../shared/deal-checklist.js";
import { appNumberUnchecked, isLogOnly, reopenAfterBackOut, revisionMovedNumber, BUYER_BACKED_OUT } from "../shared/offer-status.js";
import { normalizeDealOutcome, normalizeBuyerRead } from "../shared/post-mortem.js";
import { writtenTerms } from "../shared/offer-calc.js";
import { psaTermsPrefill, PSA_EARNEST_DUE, normalizePsaEarnestDue } from "../shared/wa-psa-template.js";
import { PASS_REASONS } from "../shared/conversation-ai.js";
import { preContractChecks, preContractRecord, openChecks, tickPreContract, normalizePreContract, houseWordsUpdate, PRE_CONTRACT_KEYS } from "../shared/pre-contract.js";
import { normalizeMirror, TIER_TAGS } from "../shared/ghl-mirror.js";
import { mirrorAgent, followTierStage, tierTagsToDrop, followOfferOut } from "../ghl-mirror.js";
import { maybeUnderwriteTierOne } from "../tier-one.js";
import { normalizeTierOne } from "../shared/tier-one.js";
import { normalizeGhlStages, cardHeldBy, HELD_DAYS, raisedHouses, HOUSE_EVENT_TYPES, OUR_TEXT_EVENT_TYPES } from "../shared/ghl-stages.js";
import { ourReplyPasses } from "../shared/flip-read.js";
import { floatHold } from "../shared/float-hold.js";
import { syncAgentCard } from "../tier-check.js";
import { startCallIntake, listCallJobs } from "../call-intake.js";
import { dealToQuery } from "../dispo.js";
import { normalizeBuybox, buyboxIsEmpty, matchBuybox } from "../shared/buybox.js";
import { normalizeAsset, assetFromSnapshot, assetOf, assetLabel, goesToBuilders } from "../shared/asset-type.js";
import { DEAL_SENT_TYPES, sentTo } from "../shared/buyer-score.js";
import { buildUnderwriteCalc, underwriteModel } from "../shared/underwrite-model.js";
import { luxuryLaneFor } from "../auto-underwrite.js";
import { recordEvent, recordEvents, learnFacts, ensureProfile } from "../contact-record.js";
import { FACT_KEYS, eventFromLedgerLine, parseHistoryLine, ledgerEventType, propertyDossier } from "../shared/contact-record.js";
import { issueDataroomInvite } from "../dataroom.js";
import { buildBookmarklet, buildZgrabScript } from "../zgrab.js";
import { fetchRemoteImage, sniffImageType, sniffPdf } from "../fetch-image.js";
import { parseDriveFolderId, listDriveFolderImages, driveImageUrl, driveDirectUrl } from "../drive-folder.js";
export { zillowUrl };
import { jpegToPdf, jpegsToPdf } from "../pdf.js";
import { mapPool } from "../map-pool.js";
import { uploadAsset, r2Enabled } from "../r2.js";
import {
  MAX_PARTS, MAX_VIDEOS_PER_OFFER, MAX_VIDEO_BYTES, PART_BYTES, VIDEO_STORAGE_HINT, VIDEO_TYPES,
  abortVideoUpload, beginVideoUpload, deleteVideoObject, finishVideoUpload, putVideoPart, sniffVideoType,
  streamVideo, videoKey, videoStorageReady,
} from "../video.js";
import {
  getContact, searchContacts, findOrCreateContactByPhone, updateContact,
  findOrCreateCustomFieldByKey, createContactNote, addContactTags, removeContactTags, sendSms, sendEmail,
  customFieldIdKeyMap, contactCustomRecord, listCustomFieldsRaw, deleteCustomField, getContactNotes,
  searchContactsByTag, listWorkflows, listLocationTags, searchAllContactsByTags, listCalendars, createAppointment,
  getLatestInboundMessage, getUnansweredInbound, smsUnsubscribed,
} from "../ghl.js";
import {
  enrichFieldDefs, enrichTagVocab, ENRICH_TAG_GROUPS, inferContactType,
  buildTranscript, runEnrichment, suggestDealInvestors, mergeHistory, historyLine,
} from "../enrich.js";
import { OFFER_FIELDS, APP_FIELD_REGISTRY, registryByKey } from "../field-registry.js";
import { fitSnapshot } from "../offer-snapshot.js";
import { syncDealNumbers } from "../dataroom.js";
import { buildDataroomForOffer, isDealRoom } from "./dataroom.js";
import { normalizeAgentPulse } from "../shared/agent-pulse.js";
import { closeLetterRequest } from "../offer-evidence.js";
import { directLetter } from "../direct-letter.js";
import { ensureOfferPage, refreshOfferPages } from "../offer-page.js";
import { startSweep, getSweepJob, cancelSweepJob, publicSweepJob } from "../enrich-sweep.js";
import { OFF_MARKET_TAG } from "../shared/off-market.js";
import { sentDeal, pickDealForReply } from "../shared/deal-reply-match.js";
import { agentRuledOut, reopensOnTheirNumbers } from "../shared/held-underwrites.js";
import { startPassNote } from "../pass-note.js";
import { wantsPassNote } from "../shared/pass-note.js";
import { ownersPaused } from "../shared/lot-finder.js";

const CARD_SERVICE_URL = (process.env.CARD_SERVICE_URL || "").replace(/\/$/, "");
const CARD_SENDS_ENABLED = process.env.CARD_SENDS_ENABLED === "true";
const OFFER_TAG = process.env.OFFER_TAG || "offer-created";
const DEAL_TAG = process.env.DEAL_TAG || "under-contract";
const INVESTOR_DEAL_TAG = process.env.INVESTOR_DEAL_TAG || "on-deal";

// Offer-outcome tags on the AGENT contact. Only the outcomes that need to
// drive a GHL workflow get one: "sent" and "accepted" are already covered by
// OFFER_TAG and DEAL_TAG. These four are mutually exclusive — see
// syncAgentOfferTag for why a contact can only ever carry one.
const OFFER_STATUS_TAGS = {
  countered: process.env.OFFER_COUNTERED_TAG || "offer-countered",
  no_response: process.env.OFFER_NO_RESPONSE_TAG || "offer-no-response",
  passed: process.env.OFFER_PASSED_TAG || "offer-passed",
  we_passed: process.env.OFFER_WE_PASSED_TAG || "offer-we-passed",
};
const ALL_STATUS_TAGS = Object.values(OFFER_STATUS_TAGS);

// Active-deal tracking (offers under signed contract). Transitions are
// deliberately permissive (any stage to any stage) so mistakes are correctable;
// stageHistory records the true sequence for KPI math.
// GHL's Inbound Message trigger sends `message` as an OBJECT
// ({ body, type, attachments, … }) on some triggers and a plain string on
// others, and a custom-body webhook can send either. String(obj) is
// "[object Object]" — a non-empty string, so it sailed past the "message
// required" guard and the model spent a call being asked to reply to it.
// Every draft on the tab said "that came through blank on my end".
export function pickInboundText(b) {
  const fromAny = (v) => {
    if (typeof v === "string") return v;
    if (v && typeof v === "object") {
      for (const k of ["body", "text", "message", "content", "snippet"]) {
        if (typeof v[k] === "string" && v[k].trim()) return v[k];
      }
    }
    return "";
  };
  for (const candidate of [b.message, b.body, b.text, b.customData?.message, b.customData?.body]) {
    const v = fromAny(candidate);
    if (v.trim() && !isStringifiedObject(v)) return v;
  }
  return "";
}

// The belt to pickInboundText's braces. Another caller, or a payload shape
// GHL has yet to invent, stringifying an object again must never reach the
// model: it costs a call and produces "that came through blank on my end"
// addressed to a real person. Read as no message at all, which the route
// already refuses with a 400.
export function isStringifiedObject(v) {
  return /^\s*\[object [A-Za-z]+\]\s*$/.test(String(v == null ? "" : v));
}

const DEAL_STAGES = ["under_contract", "buyer_found", "assigned", "closed", "fell_through"];
const LIVE_DEAL_STAGES = new Set(["under_contract", "buyer_found", "assigned"]);
// First entry wins: APP_ORIGIN may list several allowed CORS origins (broker.js
// splits it), but a deep link written onto a contact has to name exactly one.
const APP_ORIGIN = (process.env.APP_ORIGIN || "").split(",")[0].trim().replace(/\/$/, "");

// Per-location access keys (enforced in broker.js resolveLocation) — deep
// links must carry the key or they'd 403 for key-protected locations.
// Guards the auto-underwrite webhook alone. Deliberately separate from
// GHL_LOCATION_KEYS, which resolveLocation applies to every request for a
// location and therefore cannot be switched on without re-issuing every GHL
// menu-link URL in the account.
// Trimmed: Render's env editor is a textarea, so a value can pick up a trailing
// newline that is invisible in the UI and fatal to an exact compare.
const AUTO_UNDERWRITE_SECRET = (process.env.AUTO_UNDERWRITE_SECRET || "").trim();

// Read the secret from wherever the caller could put it. GHL's Webhook action
// makes a custom header or a query string far easier to set than a hand-built
// JSON body, and a workflow saved with the default payload sends neither
// `secret` nor anything else we asked for — which reads as "bad or missing
// secret" and sends you looking at your env vars, where nothing is wrong.
const secretFrom = (req) =>
  req.get("x-underwrite-secret") ||
  req.query.secret ||
  req.body?.secret ||
  req.body?.customData?.secret ||
  "";

const secretOk = (got) => {
  if (!AUTO_UNDERWRITE_SECRET) return false;
  const a = Buffer.from(String(got == null ? "" : got).trim());
  const b = Buffer.from(AUTO_UNDERWRITE_SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

let LOCATION_KEYS = {};
try { LOCATION_KEYS = JSON.parse(process.env.GHL_LOCATION_KEYS || "{}"); } catch { /* broker.js logs it */ }

// Deep link into the offer app scoped to one contact (clickable from the GHL
// contact panel). Empty when APP_ORIGIN isn't configured.
const offerAppLink = (locationId, contactId) => {
  if (!APP_ORIGIN) return "";
  const p = new URLSearchParams({ location_id: locationId, contact_id: contactId });
  if (LOCATION_KEYS[locationId]) p.set("key", LOCATION_KEYS[locationId]);
  return `${APP_ORIGIN}/?${p}`;
};

// Best property address among a contact's custom fields (mirrors the app's
// prefill logic: "…address…short…" first, then property-address, then any).
function bestContactAddress(custom) {
  const score = (k) => {
    const n = k.toLowerCase().replace(/[^a-z]/g, "");
    if (n.includes("address") && n.includes("short")) return 3;
    if (n.includes("property") && n.includes("address")) return 2;
    if (n.includes("address")) return 1;
    return 0;
  };
  let best = "", bestScore = 0;
  for (const [k, v] of Object.entries(custom || {})) {
    const val = String(v || "").trim();
    if (!val) continue;
    const s = score(k);
    if (s > bestScore) { bestScore = s; best = val; }
  }
  return best;
}

const dateLabel = (d = new Date()) =>
  d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

// yyyy-mm-dd (what a date input submits) parses as a LOCAL date so the printed
// label never drifts a day across timezones; anything else passes through as
// the operator typed it. Shared by every document that prints a date.
const dateText = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || "").trim());
  return m ? dateLabel(new Date(+m[1], +m[2] - 1, +m[3])) : String(v || "").trim();
};

// The offer's expiry date: the per-offer "Offer expires" picker when set
// (settings.offerExpires, yyyy-mm-dd, parsed as a local date so the label
// never drifts a day across timezones), else `from` + validityDays.
function offerExpiryDate(settings, from = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(settings.offerExpires || "").trim());
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  return new Date(from.getTime() + settings.validityDays * 86400000);
}

// GHL contact names often arrive lowercased (or SHOUTED) from ingestion.
// Single-case words get Title Case (incl. after - and '); mixed-case words
// (McDonald, DeAngelo) are assumed intentional and left as typed.
function titleCaseName(name) {
  return String(name || "")
    .split(/\s+/)
    .map((w) => {
      if (w !== w.toLowerCase() && w !== w.toUpperCase()) return w;
      return w.toLowerCase().replace(/(^|[-'’])\p{L}/gu, (c) => c.toUpperCase());
    })
    .join(" ")
    .trim();
}

function contactName(c) {
  return titleCaseName([c?.firstName, c?.lastName].filter(Boolean).join(" ") || c?.contactName || "");
}

// Render the offer document through cardgen. Returns { jpeg, width, height }.
// Gives up after CARDGEN_TIMEOUT_MS (2026-11-09): offer creation waits on
// it, and a cardgen that hung held the request open with it. 45 seconds, not
// 15: cardgen is its own Render service, and one that has to wake up or is
// busy with a long render still answers inside that.
export const CARDGEN_TIMEOUT_MS = 45000;
async function renderDocument(calc, meta, locationId) {
  if (!CARD_SERVICE_URL) {
    throw Object.assign(new Error("CARD_SERVICE_URL not configured"), { http: 500 });
  }
  const template = buildOfferDocument({ calc, meta, locationId });
  const r = await fetch(`${CARD_SERVICE_URL}/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ template, context: {}, store: false, format: "jpeg" }),
    signal: AbortSignal.timeout(CARDGEN_TIMEOUT_MS),
  });
  if (!r.ok) {
    throw Object.assign(new Error("document render failed"), {
      http: 502, detail: (await r.text()).slice(0, 300),
    });
  }
  const jpeg = Buffer.from(await r.arrayBuffer());
  return { jpeg, width: template.canvas.width, height: template.canvas.height };
}

// Build the note body attached to the contact.
function offerNoteBody(offer) {
  const { inputs, offers } = offer.calc;
  const lines = [
    `CASH OFFER — ${inputs.address || "subject property"} (${offer.dateLabel})`,
    `Offer: ${fmtMoney(offers.cash.amount)} (as-is, valid through ${offer.validLabel})`,
    `Inputs: ARV ${fmtMoney(inputs.arv)} · repairs ${fmtMoney(inputs.repairs)}` +
      (inputs.askingPrice > 0 ? ` · asking ${fmtMoney(inputs.askingPrice)}` : ""),
  ];
  if (offer.scope?.length) {
    lines.push(`Rehab scope: ${offer.scope.map((s) => `${s.label} ${fmtMoney(s.cost)}`).join("; ")}`);
  }
  // ARV adjustments applied in the comps workspace (busy road, power lines…).
  const cs = offer.snapshot?.comps;
  const adjs = (Array.isArray(cs?.adjustments) ? cs.adjustments : [])
    .map((a) => ({ label: String(a?.label || "").slice(0, 60), pct: Number(a?.pct) || 0 }))
    .filter((a) => a.pct !== 0);
  // Held to today's listings first when the buyer-view checks capped it.
  const capTo = Math.round(Number(offer.snapshot?.checks?.arv?.capped?.to)) || 0;
  if (adjs.length) {
    const base = Math.round(Number(cs?.arvBase)) || 0;
    const totalPct = adjs.reduce((t, a) => t + a.pct, 0);
    const from = capTo || base;
    const adjusted = from ? Math.round((from * (1 + totalPct / 100)) / 1000) * 1000 : 0;
    lines.push(
      `ARV adjustments: ${adjs.map((a) => `${a.label} ${a.pct > 0 ? "+" : "-"}${Math.abs(a.pct)}%`).join(", ")}` +
      (base ? ` (base ${fmtMoney(base)}${capTo ? ` → listings ${fmtMoney(capTo)}` : ""} → ${fmtMoney(adjusted)})` : "")
    );
  }
  // The rest of what the buyer-view checks did: the listings cap, the
  // allowance lines, the flags (exposure, septic, easement, a thin pool).
  for (const l of checksLines(offer.snapshot?.checks)) if (!l.startsWith("ARV:")) lines.push(l);
  const pnotes = String(offer.snapshot?.propertyNotes || "").trim();
  if (pnotes) lines.push(`Property notes: ${pnotes.slice(0, 600)}`);
  if (offer.pdfUrl) lines.push(`Offer letter (PDF): ${offer.pdfUrl}`);
  if (offer.scopePdfUrl) lines.push(`Rehab scope of work (PDF): ${offer.scopePdfUrl}`);
  if (offer.compsPdfUrl) lines.push(`Comparable sales analysis (PDF): ${offer.compsPdfUrl}`);
  if (offer.imageUrl) lines.push(`Offer letter (image): ${offer.imageUrl}`);
  const appLink = offerAppLink(offer.locationId, offer.contactId);
  if (appLink) lines.push(`Edit this offer in the app: ${appLink}&offer_id=${encodeURIComponent(offer.id)}`);
  const zUrl = zillowUrl(inputs.address);
  if (zUrl) lines.push(`Zillow: ${zUrl}`);
  return lines.join("\n");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default function createOffersRouter({ resolveLocation, uploadDir, publicBaseUrl, dataroomBaseUrl = publicBaseUrl }) {
  const router = express.Router();
  // API keys never leave the broker inside an offer (audit DM-7, 2026-12-05).
  // An offer's calc.settings is a copy of the settings it was priced with,
  // and older ones hold every key. Whatever a route here answers, the keys
  // come off each calc.settings in it first (shared/settings-secrets.js);
  // the stored document is never touched.
  router.use((_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body) => json(scrubOfferSecrets(body));
    next();
  });
  // GET /?next=1, the Offers page's load: a minute per location, until any
  // offer is written; with &stale=ok, the answer that is here while a newer
  // one is read behind it (ghl-broker/offers-list.js).
  const offersListCache = createOffersListCache({ generation: offerWriteGeneration });
  // The location's whole book, read once for two requests that land together.
  const sharedBookRead = createSharedRead({ generation: offerWriteGeneration });
  // Each location's lean rows, kept in memory: an offer written costs a read
  // of that offer, not of the book (offers-list.js createLeanBook).
  const leanBook = createLeanBook({
    load: (locationId, limit) => store.listOffers(locationId, { limit, lean: true }),
    loadIds: (locationId, ids) => store.listOffersByIds(locationId, ids, { lean: true }),
    generation: offerWriteGeneration, writesSince: offerWritesSince,
  });
  const fail = (res, err) => {
    const code = err.http || err.status || 500;
    // The log line is scrubbed: an error's text (GHL's carries the lookup it
    // made) can hold a contact's email or number (2026-11-09 audit).
    if (code >= 500) console.error("offers error:", code, scrubMessage(err), err.detail ? scrubMessage(typeof err.detail === "string" ? err.detail : JSON.stringify(err.detail)) : "");
    res.status(code).json({ error: err.message, detail: err.detail });
  };
  // Where generated documents live:
  //   • R2 when configured (permanent public URLs, offloaded bandwidth), else
  //   • Postgres via store.saveOfferDoc, served by the doc routes below —
  //     zero storage configuration and the URLs survive redeploys.
  async function storeDocuments(offerId, locationId, jpeg, pdf, address) {
    if (r2Enabled) {
      const keyBase = `offers/${locationId}/${offerId}`;
      const localOpts = { localDir: uploadDir, localBaseUrl: `${publicBaseUrl}/uploads` };
      const named = (suffix, ext) => ({
        ...localOpts,
        contentDisposition: `inline; filename="${docFilename(address, suffix, ext)}"`,
      });
      return {
        imageUrl: await uploadAsset(`${keyBase}.jpg`, jpeg, "image/jpeg", named("OFFER", "jpg")),
        pdfUrl: await uploadAsset(`${keyBase}.pdf`, pdf, "application/pdf", named("OFFER", "pdf")),
      };
    }
    await store.saveOfferDoc(offerId, "image", jpeg, "image/jpeg");
    await store.saveOfferDoc(offerId, "pdf", pdf, "application/pdf");
    return {
      imageUrl: `${publicBaseUrl}/api/offers/${offerId}/doc.jpg`,
      pdfUrl: `${publicBaseUrl}/api/offers/${offerId}/doc.pdf`,
    };
  }

  // Filename the browser's Save dialog offers for a document, e.g.
  // "7316 166th Avenue East Sumner OFFER.pdf". Content-Disposition quoted
  // strings must stay ASCII and can't contain filesystem-reserved characters.
  const docFilename = (address, suffix, ext) => {
    const addr = String(address || "")
      .replace(/[^\x20-\x7e]/g, "")
      .replace(/[\\/:*?"<>|,]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    return `${addr ? `${addr} ` : ""}${suffix}.${ext}`;
  };

  // Public document routes (the URLs written onto the contact / texted out).
  // No location gate: the unguessable offer UUID is the capability, exactly
  // like a public R2 URL.
  const serveDoc = (kind, suffix, ext) => async (req, res) => {
    try {
      const doc = await store.getOfferDoc(req.params.id, kind);
      if (!doc) return res.status(404).type("text/plain").send("not found");
      const offer = await store.getOffer(req.params.id).catch(() => null);
      res.set("Content-Type", doc.contentType);
      res.set("Content-Disposition", `inline; filename="${docFilename(offer?.address, suffix, ext)}"`);
      res.set("Cache-Control", "public, max-age=31536000, immutable");
      res.send(doc.bytes);
    } catch (err) { fail(res, err); }
  };
  router.get("/:id/doc.pdf", serveDoc("pdf", "OFFER", "pdf"));
  router.get("/:id/doc.jpg", serveDoc("image", "OFFER", "jpg"));
  router.get("/:id/scope.pdf", serveDoc("scopepdf", "REHAB SOW", "pdf"));
  router.get("/:id/comps.pdf", serveDoc("compspdf", "COMPS", "pdf"));
  router.get("/:id/contract.pdf", serveDoc("contractpdf", "CONTRACT", "pdf"));
  router.get("/:id/psa.pdf", serveDoc("psapdf", "PURCHASE AGREEMENT", "pdf"));
  router.get("/:id/assignment.pdf", serveDoc("assignmentpdf", "ASSIGNMENT", "pdf"));
  router.get("/:id/netsheet.pdf", serveDoc("netsheetpdf", "NET COMPARISON", "pdf"));

  /* ---- property photos ----------------------------------------------------
   * Uploaded by the operator, shown in the investor dataroom. Photos belong to
   * the offer (not to a dataroom), so a rebuilt or re-sent package keeps them.
   * The investor-facing read path lives in routes/dataroom.js behind a link
   * token; everything here is location-gated like the rest of this router.
   * ------------------------------------------------------------------------ */

  // A photo arrives as two data URIs the browser already downscaled: `full`
  // (~1600px) for the lightbox and `thumb` (~400px) for grids. Doing it client
  // side avoids an image library on a server that has none.
  const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

  function decodeDataUri(value, label) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(String(value || ""));
    if (!m) throw Object.assign(new Error(`${label} must be a base64 image data URI`), { http: 400 });
    const bytes = Buffer.from(m[2], "base64");
    if (!bytes.length) throw Object.assign(new Error(`${label} is empty`), { http: 400 });
    if (bytes.length > MAX_PHOTO_BYTES) {
      throw Object.assign(new Error(`${label} is too large (max 2MB after downscaling)`), { http: 413 });
    }
    // Trust the bytes, not the declared type: check the actual magic number.
    const sniffed =
      bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? "image/jpeg"
      : bytes.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "image/png"
      : bytes.slice(0, 4).toString("ascii") === "RIFF" && bytes.slice(8, 12).toString("ascii") === "WEBP" ? "image/webp"
      : null;
    if (!sniffed) throw Object.assign(new Error(`${label} isn't a JPEG, PNG or WebP`), { http: 400 });
    return { bytes, contentType: sniffed };
  }

  // Prove the offer is the caller's before touching its photos.
  async function loadOwnOffer(req, res) {
    const { locationId } = resolveLocation(req);
    const offer = await store.getOffer(req.params.id);
    if (!offer || offer.locationId !== locationId) {
      res.status(404).json({ error: "offer not found" });
      return null;
    }
    return { locationId, offer };
  }

  router.get("/:id/photos", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      res.json({ photos: await store.listOfferPhotos(ctx.offer.id) });
    } catch (err) { fail(res, err); }
  });

  // One photo per request. A 20-photo batch would be ~7MB of base64 to
  // JSON.parse on a single-threaded process; the client uploads a few at a time
  // instead, so one failure doesn't lose the batch.
  router.post("/:id/photos", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const full = decodeDataUri(req.body?.full, "full");
      const thumb = decodeDataUri(req.body?.thumb, "thumb");
      const photo = await store.saveOfferPhoto(ctx.offer.id, ctx.locationId, {
        variants: { full, thumb },
        width: parseInt(req.body?.width, 10) || null,
        height: parseInt(req.body?.height, 10) || null,
      });
      res.json({ ok: true, photo });
    } catch (err) { fail(res, err); }
  });

  // Rewrites the whole order; "make this the hero" is just moving it to index 0.
  // Fetch a remote image so the browser can downscale it through the normal
  // path. Deliberately does NOT store anything: it returns the bytes as a data
  // URI and the client then posts them to /photos like any other upload, so
  // there is exactly one storage path and one place that decides sizes.
  // See fetch-image.js for the SSRF guards — this endpoint hands a
  // user-supplied URL to the server's network stack.
  router.post("/:id/photos/from-url", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      // A /file/d/<id>/view link is a web page, not an image — rewrite it to
      // the bytes before the sniffer (correctly) turns the page away.
      const { bytes, contentType } = await fetchRemoteImage(driveDirectUrl(req.body?.url));
      res.json({
        ok: true,
        contentType,
        dataUrl: `data:${contentType};base64,${bytes.toString("base64")}`,
      });
    } catch (err) { fail(res, err); }
  });

  // Expand a Google Drive FOLDER link into the direct image URLs inside it, so
  // the operator can hand over a whole deal folder instead of pasting thirty
  // links. Like /photos/from-url this stores NOTHING: it answers with URLs and
  // the client then pulls each one back through that same endpoint, so there
  // stays exactly one fetch path, one set of SSRF guards and one place that
  // decides sizes.
  //
  // The API key never leaves the server. Listing needs it; downloading does
  // not — if the listing succeeded the folder is link-shared, and its files
  // are fetchable anonymously. See ../drive-folder.js.
  router.post("/:id/photos/drive-folder", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const folderId = parseDriveFolderId(req.body?.url);
      if (!folderId) return res.status(400).json({ error: "that isn't a Google Drive folder link" });

      const saved = await store.getOfferSettings(ctx.locationId);
      const apiKey = String(saved?.googleApiKey || "").trim();
      if (!apiKey) {
        return res.status(400).json({ error: "Google API key not configured — add it in Settings to import Drive folders" });
      }

      const { files, skipped, truncated } = await listDriveFolderImages(folderId, apiKey);
      res.json({
        ok: true,
        skipped,
        truncated,
        files: files.map((f) => ({ name: f.name, url: driveImageUrl(f.id) })),
      });
    } catch (err) { fail(res, err); }
  });

  router.post("/:id/photos/reorder", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const ids = (Array.isArray(req.body?.ids) ? req.body.ids : [])
        .filter((v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v))
        .slice(0, 200);
      await store.reorderOfferPhotos(ctx.offer.id, ids);
      res.json({ ok: true, photos: await store.listOfferPhotos(ctx.offer.id) });
    } catch (err) { fail(res, err); }
  });

  // The operator's own view of a photo. The investor route in routes/dataroom.js
  // is gated by a link token, which the console doesn't have — this one is
  // gated by the location like the rest of this router. Same membership rule:
  // the photo must belong to this offer, never looked up by id alone.
  router.get("/:id/photos/:photoId/:variant", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const variant = req.params.variant === "thumb" ? "thumb" : "full";
      const photos = await store.listOfferPhotos(ctx.offer.id);
      if (!photos.some((p) => p.id === req.params.photoId)) {
        return res.status(404).type("text/plain").send("not found");
      }
      const stored = await store.readPhotoBytes(req.params.photoId, variant);
      if (!stored?.bytes) return res.status(404).type("text/plain").send("not found");
      res.set("Content-Type", stored.contentType || "image/jpeg");
      res.set("Cache-Control", "private, max-age=86400");
      res.set("ETag", `"${req.params.photoId}-${variant}"`);
      res.send(stored.bytes);
    } catch (err) { fail(res, err); }
  });

  router.delete("/:id/photos/:photoId", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const ok = await store.deleteOfferPhoto(ctx.offer.id, req.params.photoId);
      if (!ok) return res.status(404).json({ error: "photo not found" });
      res.json({ ok: true, photos: await store.listOfferPhotos(ctx.offer.id) });
    } catch (err) { fail(res, err); }
  });

  /* ---- property videos ----------------------------------------------------
   * A phone walkthrough is a few hundred MB, so it never travels as one JSON
   * body. The browser asks to begin, PUTs uniform 8MB parts (a request each, so
   * a dropped connection retries one part rather than the file), then completes
   * with the poster frame and dimensions it read locally. Each part is stored
   * as an object of its own (video.js) — never glued into one file, so a bucket
   * with a small per-file limit still holds a long walkthrough — and the broker
   * keeps only the row. The investor read path is in routes/dataroom.js behind
   * a link token, like photos.
   * ------------------------------------------------------------------------ */

  router.get("/:id/videos", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      res.json({ videos: await store.listOfferVideos(ctx.offer.id) });
    } catch (err) { fail(res, err); }
  });

  router.post("/:id/videos", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      if (!videoStorageReady) return res.status(503).json({ error: VIDEO_STORAGE_HINT });
      const contentType = String(req.body?.contentType || "");
      if (!VIDEO_TYPES[contentType]) return res.status(400).json({ error: "a video has to be an MP4, MOV (QuickTime) or WebM file" });
      const sizeBytes = parseInt(req.body?.sizeBytes, 10);
      if (!(sizeBytes > 0)) return res.status(400).json({ error: "the video's size is missing" });
      if (sizeBytes > MAX_VIDEO_BYTES) {
        return res.status(413).json({ error: `that video is too large (max ${Math.round(MAX_VIDEO_BYTES / 1048576)}MB)` });
      }
      const existing = await store.listOfferVideos(ctx.offer.id);
      if (existing.length >= MAX_VIDEOS_PER_OFFER) {
        return res.status(400).json({ error: `a deal can carry at most ${MAX_VIDEOS_PER_OFFER} videos — delete one first` });
      }
      // The id is minted here because the storage key is built from it.
      const id = crypto.randomUUID();
      const storageKey = videoKey(ctx.locationId, ctx.offer.id, id, contentType);
      const { uploadId } = await beginVideoUpload(storageKey, contentType);
      const video = await store.createOfferVideo(ctx.offer.id, ctx.locationId, {
        id, name: String(req.body?.name || "").replace(/[\u0000-\u001f]/g, "").slice(0, 120),
        contentType, sizeBytes, storageKey, uploadId,
      });
      res.json({ ok: true, video, partBytes: PART_BYTES });
    } catch (err) { fail(res, err); }
  });

  // Parts are raw bytes, not JSON: express.json leaves them alone (wrong
  // content type) and this route-level parser takes them, capped just above
  // the agreed part size so an off-by-one client fails loudly rather than
  // being silently truncated.
  const partBody = express.raw({ type: () => true, limit: PART_BYTES + 4096 });
  router.put("/:id/videos/:videoId/parts/:n", partBody, async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const video = await store.getOfferVideo(ctx.offer.id, req.params.videoId);
      if (!video || video.status !== "uploading") return res.status(404).json({ error: "upload not found" });
      const n = parseInt(req.params.n, 10);
      if (!(n >= 1 && n <= MAX_PARTS)) return res.status(400).json({ error: "bad part number" });
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!body.length) return res.status(400).json({ error: "that part is empty" });
      if (body.length > PART_BYTES) return res.status(413).json({ error: "that part is larger than the agreed size" });
      // Trust the bytes, not the declared type — same rule as photos, checked
      // on the part that carries the file header.
      if (n === 1 && !sniffVideoType(body)) return res.status(400).json({ error: "that file doesn't look like a video" });
      const { etag } = await putVideoPart(video.storageKey, video.uploadId, n, body);
      res.json({ ok: true, etag });
    } catch (err) { fail(res, err); }
  });

  router.post("/:id/videos/:videoId/complete", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const video = await store.getOfferVideo(ctx.offer.id, req.params.videoId);
      if (!video || video.status !== "uploading") return res.status(404).json({ error: "upload not found" });
      const parts = (Array.isArray(req.body?.parts) ? req.body.parts : [])
        .map((p) => ({ partNumber: parseInt(p?.n, 10), etag: String(p?.etag || "") }))
        .filter((p) => p.partNumber >= 1 && p.etag)
        .sort((a, b) => a.partNumber - b.partNumber);
      if (!parts.length || parts.some((p, i) => p.partNumber !== i + 1)) {
        return res.status(400).json({ error: "the upload is missing parts — try that video again" });
      }
      // The poster is what the gallery tile shows and what the viewer paints
      // before playback; without one the tile would be a black box.
      const posters = {
        full: decodeDataUri(req.body?.poster?.full, "poster"),
        thumb: decodeDataUri(req.body?.poster?.thumb, "poster thumbnail"),
      };
      const { size } = await finishVideoUpload(video.storageKey, video.uploadId, parts);
      if (size > MAX_VIDEO_BYTES) {
        await deleteVideoObject(video.storageKey).catch(() => {});
        await store.deleteOfferVideo(ctx.offer.id, video.id);
        return res.status(413).json({ error: `that video is too large (max ${Math.round(MAX_VIDEO_BYTES / 1048576)}MB)` });
      }
      const done = await store.finishOfferVideo(ctx.offer.id, video.id, {
        sizeBytes: size,
        width: parseInt(req.body?.width, 10) || null,
        height: parseInt(req.body?.height, 10) || null,
        durationS: Number.isFinite(Number(req.body?.durationS)) ? Number(req.body.durationS) : null,
        posters,
      });
      res.json({ ok: true, video: done });
    } catch (err) { fail(res, err); }
  });

  // The operator's own poster and playback, gated by location like the photo
  // view above. The investor routes live in routes/dataroom.js behind a token.
  router.get("/:id/videos/:videoId/poster/:variant", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const variant = req.params.variant === "thumb" ? "thumb" : "full";
      const video = await store.getOfferVideo(ctx.offer.id, req.params.videoId);
      if (!video || video.status !== "ready") return res.status(404).type("text/plain").send("not found");
      const stored = await store.readVideoPoster(video.id, variant);
      if (!stored?.bytes) return res.status(404).type("text/plain").send("not found");
      res.set("Content-Type", stored.contentType || "image/jpeg");
      res.set("Cache-Control", "private, max-age=86400");
      res.set("ETag", `"${video.id}-poster-${variant}"`);
      res.send(stored.bytes);
    } catch (err) { fail(res, err); }
  });

  router.get("/:id/videos/:videoId/stream", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const video = await store.getOfferVideo(ctx.offer.id, req.params.videoId);
      if (!video || video.status !== "ready") return res.status(404).type("text/plain").send("not found");
      res.set("Cache-Control", "private, max-age=86400");
      res.set("X-Content-Type-Options", "nosniff");
      const served = await streamVideo(req, res, { key: video.storageKey, contentType: video.contentType, etag: `"${video.id}"`, size: video.sizeBytes });
      if (!served) res.status(404).type("text/plain").send("not found");
    } catch (err) { if (!res.headersSent) fail(res, err); else res.destroy(); }
  });

  // Row first, bytes second: the investor page stops listing the video the
  // instant the row is gone, and a failed bucket delete is only a stray object.
  router.delete("/:id/videos/:videoId", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const video = await store.deleteOfferVideo(ctx.offer.id, req.params.videoId);
      if (!video) return res.status(404).json({ error: "video not found" });
      try {
        if (video.status === "uploading" && video.uploadId) await abortVideoUpload(video.storageKey, video.uploadId);
        else await deleteVideoObject(video.storageKey);
      } catch (e) { console.warn("video bytes not removed:", video.storageKey, e.message); }
      res.json({ ok: true, videos: await store.listOfferVideos(ctx.offer.id) });
    } catch (err) { fail(res, err); }
  });

  // Render a companion PDF (Rehab SOW, Comps Analysis) through cardgen and
  // store it next to the offer documents. Accepts one template per page.
  // Best-effort at every call site: a failure never blocks the offer itself.
  async function storeCompanionPdf({ offerId, locationId, templates, kind, slug, docKind, address, suffix }) {
    const pages = [];
    for (const template of templates) {
      const r = await fetch(`${CARD_SERVICE_URL}/render`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ template, context: {}, store: false, format: "jpeg" }),
        signal: AbortSignal.timeout(CARDGEN_TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`${kind} render ${r.status}`);
      pages.push({ jpeg: Buffer.from(await r.arrayBuffer()), width: template.canvas.width, height: template.canvas.height });
    }
    const pdf = jpegsToPdf(pages);
    if (r2Enabled) {
      const localOpts = {
        localDir: uploadDir,
        localBaseUrl: `${publicBaseUrl}/uploads`,
        contentDisposition: `inline; filename="${docFilename(address, suffix, "pdf")}"`,
      };
      return uploadAsset(`offers/${locationId}/${offerId}-${slug}.pdf`, pdf, "application/pdf", localOpts);
    }
    await store.saveOfferDoc(offerId, docKind, pdf, "application/pdf");
    return `${publicBaseUrl}/api/offers/${offerId}/${slug}.pdf`;
  }

  async function storeScopeDocument({ offerId, locationId, scope, total, address, meta, company, assessment }) {
    const templates = [buildScopeDocument({ scope, total, address, meta, company, locationId })];
    // Page 2 — condition summary + per-item rationale (when a photo review ran).
    const notesTemplate = assessment
      ? buildScopeNotesDocument({ ...assessment, address, meta, company, locationId })
      : null;
    if (notesTemplate) templates.push(notesTemplate);
    return storeCompanionPdf({ offerId, locationId, templates, kind: "scope", slug: "scope", docKind: "scopepdf", address, suffix: "REHAB SOW" });
  }

  async function storeCompsDocument({ offerId, locationId, meta, company, ...doc }) {
    const template = buildCompsDocument({ ...doc, meta, company, locationId });
    if (!template) return null; // no priced comps selected — nothing to render
    return storeCompanionPdf({ offerId, locationId, templates: [template], kind: "comps", slug: "comps", docKind: "compspdf", address: doc.address, suffix: "COMPS" });
  }

  async function storeNetSheetDocument({ offerId, locationId, net, address, meta, company }) {
    const template = buildNetSheetDocument({ net, address, meta, company, locationId });
    if (!template) return null; // no positive offer amount — nothing to compare
    return storeCompanionPdf({ offerId, locationId, templates: [template], kind: "netsheet", slug: "netsheet", docKind: "netsheetpdf", address, suffix: "NET COMPARISON" });
  }

  /* ---------- settings ---------- */
  // The API keys never leave the broker in the clear. GET hands back a blank
  // for each with `secrets` saying whether one is set and its last four
  // characters; PUT keeps the stored value wherever the form sent a blank.
  // `?reveal=1` returns them only for a location that has a location key
  // configured (and therefore presented one to get this far). The list is
  // shared/settings-secrets.js, the same one every offer answer strips.
  const SECRET_FIELDS = SECRET_SETTINGS_FIELDS;
  const locationHasKey = (locationId) => {
    try { return Boolean(JSON.parse(process.env.GHL_LOCATION_KEYS || "{}")[locationId]); } catch { return false; }
  };
  const maskSecrets = (settings) => {
    const secrets = {};
    const out = { ...settings };
    for (const k of SECRET_FIELDS) {
      const v = String(settings?.[k] || "");
      secrets[k] = { set: Boolean(v), last4: v ? v.slice(-4) : "" };
      out[k] = "";
    }
    return { settings: out, secrets };
  };
  router.settingsSecretFields = SECRET_FIELDS;

  router.get("/settings", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = await store.getOfferSettings(locationId);
      const full = effectiveSettings(saved || {});
      if (String(req.query.reveal || "") === "1" && locationHasKey(locationId)) return res.json({ settings: full, revealed: true });
      res.json(maskSecrets(full));
    } catch (err) { fail(res, err); }
  });

  router.put("/settings", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const { location_id, loaded, ...body } = req.body || {};
      // The Conversation AI blob is written ONLY by PUT /automations/conversation/config. A
      // Settings form loaded before the tab saved would otherwise carry the
      // old copy back over it — so whatever this request says, the stored
      // value stays.
      const { conversationAi: _fromForm, ...incoming } = body.settings || body;
      const current = await store.getOfferSettings(locationId);
      // A blank secret means "leave it": the form never saw the real one.
      for (const k of SECRET_FIELDS) {
        if (!String(incoming[k] || "").trim() && current?.[k]) incoming[k] = current[k];
      }
      // The sections other pages save through PATCH (Lots, Gatekeepers, the
      // Autopilot charts; PATCHABLE below) take only what this form changed
      // from `loaded`, the copy it was built from (2026-12-05): a Settings
      // page opened before Lots saved can't put the old lotFinder back. A
      // request without `loaded` (a tab on an older build) writes them as sent.
      if (isPlain(loaded)) {
        for (const k of new Set([...PATCHABLE, ...PRICING_KEYS, "wholesaleFee", "maoPctOfArv"])) {
          const v = keepUnedited(loaded[k], k in incoming ? incoming[k] : loaded[k], current?.[k]);
          if (v === undefined) delete incoming[k]; else incoming[k] = v;
        }
      }
      // A save that doesn't name one of these leaves it as it is.
      for (const k of PRICING_KEYS) if (!(k in incoming) && current?.[k] !== undefined) incoming[k] = current[k];
      incoming.autoPricing = stampAutoPricing(incoming.autoPricing, current?.autoPricing);
      incoming.grokOffers = stampGrokOffers(incoming.grokOffers, current?.grokOffers);
      // No page turns owner texts on through here (the lot finder's own switch is
      // the PATCH below), so a pause outlives any whole-blob save.
      if (incoming.lotFinder?.focus === "both" && current && ownersPaused(current.lotFinder)) incoming.lotFinder = { ...incoming.lotFinder, focus: "builders" };
      const settings = effectiveSettings({ ...incoming, conversationAi: current?.conversationAi || null });
      await store.saveOfferSettings(locationId, settings);
      res.json({ ok: true, ...maskSecrets(settings) });
    } catch (err) { fail(res, err); }
  });

  // One part of a section, saved on its own (Autopilot → Agents and
  // Investors, 2026-10-20): { outreachAutopilot: { opener: { followUps } } }
  // changes those texts and nothing else. PUT writes the whole blob, so a
  // chart saving one field would otherwise carry its copy of everything
  // else over a Setup form saved in between — or the form over the chart.
  // Arrays replace; objects merge. Only these sections, never conversationAi.
  // keyHealth (2026-11-23): { enabled } for the daily key check (key-health.js).
  // autoPricing (2026-12): { enabled }, the Automatic pricing switch.
  // offerTypes (2026-12-31): { sellerTags }, the GHL tags that mark a homeowner (shared/offer-type.js).
  const PATCHABLE = ["outreachAutopilot", "dispoAutopilot", "lotFinder", "keyHealth", "tierOne", "autoPricing", "grokOffers", "offerTypes"];
  // How the machine prices, which no page may put back by saving an old copy.
  const PRICING_KEYS = ["autoPricing", "grokOffers", "autoUnderwriteMode", "pricingV2", "brickedOnDrafts", "brickedSendsConfident", "brickedSendPct", "brickedSendMinConfidence", "brickedRepairsBySize"];
  const isPlain = (v) => v && typeof v === "object" && !Array.isArray(v);
  const mergeInto = (base, patch) => {
    const out = isPlain(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(patch)) out[k] = isPlain(v) ? mergeInto(out[k], v) : v;
    return out;
  };
  // For PUT: what the form loaded, what it sends, what is stored now. A value
  // the form left as it loaded keeps the stored one; a value it changed (or
  // took out) is written. Objects go key by key; a list is one value.
  const keepUnedited = (loadedV, sent, stored) => {
    if (JSON.stringify(sent) === JSON.stringify(loadedV)) return stored;
    if (!isPlain(sent) || !isPlain(loadedV)) return sent;
    const out = isPlain(stored) ? { ...stored } : {};
    for (const k of new Set([...Object.keys(loadedV), ...Object.keys(sent)])) {
      const v = keepUnedited(loadedV[k], sent[k], out[k]);
      if (v === undefined) delete out[k]; else out[k] = v;
    }
    return out;
  };

  router.patch("/settings", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const body = req.body?.settings || req.body || {};
      const unknown = Object.keys(body).filter((k) => k !== "location_id" && k !== "location_key" && !PATCHABLE.includes(k));
      if (unknown.length) return res.status(400).json({ error: `only ${PATCHABLE.join(" and ")} can be patched (got ${unknown.join(", ")})` });
      const current = (await store.getOfferSettings(locationId)) || {};
      // Owner texts come back on only by the lot finder page's own confirmed Turn
      // on (`ownersOn`). A tab opened before the pause still sends its whole old
      // copy, `focus: "both"` included, to save one neighborhood.
      if (body.lotFinder?.focus === "both" && ownersPaused(current.lotFinder) && req.body?.ownersOn !== true) {
        return res.status(409).json({ error: "Not saved: owner texts are paused, and this page is from before that. Reload it and save again." });
      }
      const next = { ...current };
      for (const k of PATCHABLE) if (isPlain(body[k])) next[k] = mergeInto(current[k], body[k]);
      if (isPlain(body.autoPricing)) next.autoPricing = stampAutoPricing(next.autoPricing, current.autoPricing);
      if (isPlain(body.grokOffers)) next.grokOffers = stampGrokOffers(next.grokOffers, current.grokOffers);
      // The tag list replaces the saved one (a list is one value), cleaned.
      if (isPlain(body.offerTypes)) { next.offerTypes = normalizeOfferTypes(body.offerTypes); sellerIdsKept.delete(locationId); }
      const settings = effectiveSettings(next);
      await store.saveOfferSettings(locationId, settings);
      res.json({ ok: true, ...maskSecrets(settings) });
    } catch (err) { fail(res, err); }
  });

  /* ---------- PSA exhibits (standing files, not per-offer) ---------- */
  // Body: { kind: "emdCheck" | "proofOfFunds", dataUri }. Stores one file and
  // returns its URL for the operator to save into settings.psa. These are
  // standing documents — the same earnest money check and proof-of-funds letter
  // ride along on every agreement — so they live in Settings rather than being
  // re-uploaded per offer. Settings also accepts a pasted URL directly; this
  // route exists because the operator usually has a file, not a link.
  const EXHIBIT_KINDS = ["emdCheck", "proofOfFunds"];
  const MAX_EXHIBIT_BYTES = 8 * 1024 * 1024;

  router.post("/settings/exhibit", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const kind = String(req.body?.kind || "");
      if (!EXHIBIT_KINDS.includes(kind)) return res.status(400).json({ error: "unknown exhibit kind" });

      const m = /^data:(application\/pdf|image\/(?:jpeg|png));base64,(.+)$/.exec(String(req.body?.dataUri || ""));
      if (!m) return res.status(400).json({ error: "exhibit must be a PDF, JPEG or PNG data URI" });
      const bytes = Buffer.from(m[2], "base64");
      if (!bytes.length) return res.status(400).json({ error: "that file is empty" });
      if (bytes.length > MAX_EXHIBIT_BYTES) return res.status(413).json({ error: "that file is too large (max 8MB)" });

      // Trust the bytes, not the declared type — same rule the photo path uses.
      const sniffed = sniffPdf(bytes) || sniffImageType(bytes);
      if (sniffed !== "application/pdf" && sniffed !== "image/jpeg" && sniffed !== "image/png") {
        return res.status(400).json({ error: "that file isn't a PDF, JPEG or PNG" });
      }
      const ext = sniffed === "application/pdf" ? "pdf" : sniffed === "image/png" ? "png" : "jpg";

      // Content-addressed: replacing the file gets a new URL, so a cached copy
      // of the old one can never be the thing an agreement links to.
      const digest = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12);
      const url = await uploadAsset(
        `psa-exhibits/${locationId}/${kind}-${digest}.${ext}`, bytes, sniffed,
        { localDir: uploadDir, localBaseUrl: `${publicBaseUrl}/uploads` }
      );
      res.json({ ok: true, url, contentType: sniffed });
    } catch (err) { fail(res, err); }
  });

  /* ---------- pure calculation (live preview as the user types) ---------- */
  router.post("/calculate", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = await store.getOfferSettings(locationId);
      const calc = calculateOffers(req.body?.inputs || {}, { ...(saved || {}), ...(req.body?.settings || {}) });
      // The answer IS a calc, so its settings sit at the top: no key in them.
      res.json({ ...calc, settings: withoutSecrets(calc.settings) });
    } catch (err) { fail(res, err); }
  });

  /* ---------- document preview (no contact, no persistence) ---------- */
  router.post("/preview", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = await store.getOfferSettings(locationId);
      const settings = { ...(saved || {}), ...(req.body?.settings || {}) };
      const model = underwriteModel({ model: req.body?.underwrite?.model });
      const calc = model === "comps"
        ? calculateOffers(req.body?.inputs || {}, settings)
        : buildUnderwriteCalc({ model, deal: req.body?.underwrite?.deal, inputs: req.body?.inputs || {}, settings });
      const validUntil = offerExpiryDate(calc.settings);
      const { jpeg } = await renderDocument(calc, {
        contactName: titleCaseName(req.body?.contactName || ""),
        dateLabel: dateLabel(),
        validLabel: dateLabel(validUntil),
      }, locationId);
      res.json({ image: `data:image/jpeg;base64,${jpeg.toString("base64")}`, calc });
    } catch (err) { fail(res, err); }
  });

  /* ---------- contact typeahead ---------- */
  router.get("/contacts", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const q = String(req.query.query || "").trim();
      if (!q) return res.json({ contacts: [] });
      const results = await searchContacts(client, locationId, q);
      res.json({
        contacts: (results || []).slice(0, 20).map((c) => ({
          id: c.id,
          name: contactName(c),
          phone: c.phone || "",
          email: c.email || "",
        })),
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- contact detail (custom fields, for address prefill) ---------- */
  router.get("/contacts/:id", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contact = await getContact(client, req.params.id);
      const map = await customFieldIdKeyMap(client, locationId);
      // Recent notes ride along (best-effort — a notes failure never blocks
      // the contact prefill).
      let notes = [];
      try {
        notes = (await getContactNotes(client, req.params.id))
          .sort((a, b) => new Date(b.dateAdded || 0) - new Date(a.dateAdded || 0))
          .slice(0, 5)
          .map((n) => ({ body: String(n.body || "").slice(0, 500), dateAdded: n.dateAdded || null }));
      } catch { /* notes are optional */ }
      const custom = contactCustomRecord(contact, map);
      // The house a new offer opens on, written out in full: the shorthand
      // field finished from what the record knows (auto-underwrite.js
      // fullAddressFor). Best-effort — the form still has `custom` to fall to.
      // The geocoder gets four seconds; the form is waiting on this.
      let address = "";
      try {
        const raw = bestContactAddress(custom);
        address = await Promise.race([
          fullAddressFor({ client, store, locationId, contact: { ...contact, id: contact.id || req.params.id }, raw }),
          new Promise((r) => setTimeout(() => r(raw), 4000).unref?.()),
        ]);
      } catch { /* the prefill falls back to the custom field */ }
      res.json({
        contact: {
          id: contact.id || req.params.id,
          name: contactName(contact),
          phone: contact.phone || "",
          email: contact.email || "",
          custom,
          address,
          notes,
        },
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- contact notes (full list + add, for the notes panel) ---------- */
  // Unlike the best-effort embed on /contacts/:id, errors here are returned
  // to the client — a missing notes scope on the GHL token should be visible,
  // not silently an empty list.
  router.get("/contacts/:id/notes", async (req, res) => {
    try {
      const { client } = resolveLocation(req);
      const notes = (await getContactNotes(client, req.params.id))
        .sort((a, b) => new Date(b.dateAdded || 0) - new Date(a.dateAdded || 0))
        .slice(0, 50)
        .map((n) => ({ id: n.id || null, body: String(n.body || ""), dateAdded: n.dateAdded || null }));
      res.json({ notes });
    } catch (err) { fail(res, err); }
  });

  router.post("/contacts/:id/notes", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const body = String(req.body?.body || "").trim();
      if (!body) return res.status(400).json({ error: "note body required" });
      const note = await createContactNote(client, req.params.id, { body: body.slice(0, 5000) });
      // A note typed by a person is a timeline event in its own right.
      await recordEvent({ store, locationId, contactId: req.params.id, type: "note", source: "operator", ref: note?.id || null, data: { text: body.slice(0, 2000) } });
      res.json({ ok: true, note });
    } catch (err) { fail(res, err); }
  });

  /* ---------- AI contact enrichment (conversation history → fields + tags) ---------- */
  // Preview: pull the contact's conversation transcript, run Claude, return
  // proposed field values + tag changes. NO writes — the /apply route below
  // does those after the user reviews the diff.
  router.post("/contacts/:id/enrich", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = await store.getOfferSettings(locationId);
      const aiApiKey = String(saved?.aiApiKey || "").trim();
      if (!aiApiKey) return res.status(400).json({ error: "Anthropic API key required — add it in Settings → Connections" });

      const contact = await getContact(client, req.params.id);
      if (!contact) return res.status(404).json({ error: "contact not found" });
      const idKeyMap = await customFieldIdKeyMap(client, locationId);
      const currentFields = contactCustomRecord(contact, idKeyMap);
      const currentTags = (contact.tags || []).map((t) => String(t).toLowerCase());

      const typeInferred = inferContactType(currentTags);
      const type = ["agent", "investor"].includes(req.body?.type) ? req.body.type : typeInferred;
      if (!type) return res.json({ ok: false, needsType: true });

      let transcript;
      try {
        transcript = await buildTranscript(client, locationId, req.params.id);
      } catch (e) {
        if (e?.status === 401 || e?.status === 403) return res.json({ ok: false, scopeMissing: true });
        throw e;
      }
      if (!transcript.stats.messages) return res.json({ ok: false, empty: true, typeInferred });

      // App-side ground truth for the deal-history ledger: deals this contact
      // is on, plus (agents) every offer we've sent them. Best-effort.
      const authLines = [];
      try {
        for (const o of await store.listDeals(locationId, { limit: 500 })) {
          const d = o.deal || {};
          if (type === "agent" && o.contactId === req.params.id) {
            authLines.push(historyLine(
              d.updatedAt || d.createdAt, o.address,
              String(d.stage || "").replace(/_/g, " "),
              d.stage === "fell_through" ? d.fellThroughReason || "" : ""
            ));
          }
          if (type === "investor") {
            const inv = (d.investors || []).find((i) => i.contactId === req.params.id);
            if (inv) authLines.push(historyLine(inv.updatedAt || inv.addedAt, o.address, investorStatus(inv.status)));
          }
        }
        if (type === "agent") {
          for (const o of await store.listOffers(locationId, { contactId: req.params.id, limit: 50 })) {
            if (o.status === "draft") continue;
            authLines.push(historyLine(o.createdAt, o.address, `we offered ${fmtMoney(o.cashAmount)}`));
          }
        }
      } catch (e) { console.error("enrich: deal history lookup failed:", e?.message); }

      let raw;
      try {
        raw = await runEnrichment({
          contact, currentFields, currentTags, transcript, type,
          extraInstructions: String(saved?.enrichExtraInstructions || "").trim(),
          dealContext: authLines.length ? authLines.join("\n") : null,
          aiApiKey,
        });
      } catch (e) { throw anthropicErrorToHttp(e); }

      // Flatten to UI-ready diff rows. "unknown"/empty proposals become null
      // (nothing to apply); last_convo_date is server-computed, not AI.
      const rows = [];
      for (const def of enrichFieldDefs(type)) {
        if (def.key === "enrich_last_run") continue; // stamped on apply
        let proposed = null;
        let reason = "";
        if (def.serverSet) {
          if (def.key === "last_convo_date" && transcript.lastMessageAt) {
            proposed = transcript.lastMessageAt.slice(0, 10);
            reason = "date of the newest message";
          }
        } else if (def.append) {
          // History ledger: propose the full server-merged value (existing +
          // app records + AI's new events) so the diff shows the real result.
          const entry = raw.fields?.[def.key];
          const delta = String(entry?.value ?? "").trim();
          const merged = mergeHistory(currentFields[def.key], [...authLines, delta === "unknown" ? "" : delta]);
          if (merged && merged !== String(currentFields[def.key] ?? "").trim()) proposed = merged;
          reason = String(entry?.reason || "") || (authLines.length ? "from app deal records" : "");
        } else {
          const entry = raw.fields?.[def.key];
          const v = entry?.value;
          if (v !== null && v !== undefined) {
            const sv = String(v).trim();
            if (sv && sv !== "unknown") proposed = def.dataType === "NUMERICAL" ? Number(v) : sv;
          }
          reason = String(entry?.reason || "");
        }
        const current = String(currentFields[def.key] ?? "").trim() || null;
        rows.push({
          key: def.key, name: def.name, dataType: def.dataType,
          values: def.values || null, multi: Boolean(def.multi), append: Boolean(def.append),
          current, proposed, reason,
        });
      }

      // Tag changes: whitelist, drop no-ops, and expand mutual exclusivity —
      // adding one tag of a group removes its currently-present siblings.
      const vocab = new Set(enrichTagVocab(type));
      const has = (t) => currentTags.includes(t);
      const add = [...new Set((raw.tags?.add || []).filter((t) => vocab.has(t) && !has(t)))];
      const remove = new Set((raw.tags?.remove || []).filter((t) => vocab.has(t) && has(t)));
      for (const group of ENRICH_TAG_GROUPS[type] || []) {
        for (const t of add) {
          if (!group.includes(t)) continue;
          for (const sib of group) if (sib !== t && has(sib)) remove.add(sib);
        }
      }

      res.json({
        ok: true, type, typeInferred,
        proposal: {
          fields: rows,
          tags: { add, remove: [...remove] },
          summary: String(raw.summary || ""),
          confidence: raw.confidence || "low",
        },
        transcriptStats: transcript.stats,
      });
    } catch (err) { fail(res, err); }
  });

  // Apply the (user-edited) proposal: custom fields + tags + optional summary
  // note. Validates everything against the schema consts — the UI can only
  // send what the vocabulary allows.
  router.post("/contacts/:id/enrich/apply", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const type = ["agent", "investor"].includes(req.body?.type) ? req.body.type : null;
      if (!type) return res.status(400).json({ error: "type must be agent or investor" });

      const defs = new Map(enrichFieldDefs(type).map((f) => [f.key, f]));
      const fields = req.body?.fields && typeof req.body.fields === "object" ? req.body.fields : {};
      const vocab = new Set(enrichTagVocab(type));
      const tagsAdd = [...new Set((req.body?.tags?.add || []).filter((t) => vocab.has(t)))];
      const tagsRemove = [...new Set((req.body?.tags?.remove || []).filter((t) => vocab.has(t)))];
      const note = String(req.body?.note || "").trim().slice(0, 4000);

      const writes = {};
      for (const [k, v] of Object.entries(fields)) {
        const def = defs.get(k);
        if (!def) return res.status(400).json({ error: `unknown field: ${k}` });
        const sv = String(v ?? "").trim();
        if (!sv || sv === "unknown") continue;
        if (def.dataType === "NUMERICAL") {
          const n = Number(String(sv).replace(/[$,\s]/g, ""));
          if (!Number.isFinite(n)) return res.status(400).json({ error: `invalid number for ${k}` });
          writes[k] = n;
        } else if (def.values && !def.multi) {
          if (!def.values.includes(sv)) return res.status(400).json({ error: `invalid value for ${k}: ${sv}` });
          writes[k] = sv;
        } else if (def.values && def.multi) {
          const parts = sv.split(",").map((p) => p.trim()).filter(Boolean);
          if (parts.some((p) => !def.values.includes(p))) {
            return res.status(400).json({ error: `invalid value for ${k}: ${sv}` });
          }
          writes[k] = parts.join(", ");
        } else if (def.append) {
          // History ledger: the UI sends the user-approved merged value.
          // Normalize/dedupe and cap by dropping the OLDEST lines (a plain
          // tail-slice would delete the newest events).
          writes[k] = mergeHistory(sv, []);
        } else {
          writes[k] = sv.slice(0, 2000);
        }
      }
      if (!Object.keys(writes).length && !tagsAdd.length && !tagsRemove.length && !note) {
        return res.status(400).json({ error: "nothing to apply" });
      }
      // Full timestamp (not date-only) so the sweep's already-enriched skip
      // can compare against the contact's newest message precisely.
      writes.enrich_last_run = new Date().toISOString();

      // Each GHL write is independent; failures become warnings, not errors.
      const warnings = [];
      const ghl = { fields: false, tagsAdded: false, tagsRemoved: false, note: false };
      try {
        const fieldWrites = [];
        for (const [k, v] of Object.entries(writes)) {
          const def = defs.get(k);
          const id = await findOrCreateCustomFieldByKey(client, locationId, k, def.name, def.dataType);
          if (id) fieldWrites.push({ id, value: v });
        }
        if (fieldWrites.length) {
          await updateContact(client, req.params.id, { customFields: fieldWrites });
          ghl.fields = true;
        }
      } catch (e) { warnings.push(`fields: ${e.message}`); }
      if (tagsAdd.length) {
        try { await addContactTags(client, req.params.id, tagsAdd); ghl.tagsAdded = true; }
        catch (e) { warnings.push(`tags add: ${e.message}`); }
      }
      if (tagsRemove.length) {
        try { await removeContactTags(client, req.params.id, tagsRemove); ghl.tagsRemoved = true; }
        catch (e) { warnings.push(`tags remove: ${e.message}`); }
      }
      if (note) {
        try {
          await createContactNote(client, req.params.id, { body: `AI ENRICHMENT — ${dateLabel()}\n${note}` });
          ghl.note = true;
        } catch (e) { warnings.push(`note: ${e.message}`); }
      }

      // The record: what a person approved the model's reading of. Facts
      // carry the sweep as their source; a ledger line becomes a typed event;
      // the run itself is on the timeline so the drawer shows when it ran.
      try {
        const contactId = req.params.id;
        const at = writes.enrich_last_run;
        const facts = [];
        for (const [k, v] of Object.entries(writes)) {
          if (!FACT_KEYS[k] || v === "" || v == null) continue;
          const vals = FACT_KEYS[k].kind === "list" ? String(v).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : [String(v)];
          for (const value of vals) facts.push({ key: k, value, source: "sweep", at, ref: `enrich:${contactId}:${at}` });
        }
        await learnFacts({ store, locationId, contactId, party: type, facts });
        const ledgerKey = type === "investor" ? "investor_deal_history" : "agent_deal_history";
        const lines = String(writes[ledgerKey] || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        await recordEvents({ store, locationId, contactId, party: type, events: [
          ...lines.map((l) => eventFromLedgerLine(l, { party: type, source: "sweep", ref: `enrich:${contactId}:${at}` })).filter(Boolean),
          ...tagsAdd.map((tag) => ({ type: "tag_added", at, source: "sweep", ref: `enrich:${contactId}:${at}`, data: { tag } })),
          ...tagsRemove.map((tag) => ({ type: "tag_removed", at, source: "sweep", ref: `enrich:${contactId}:${at}`, data: { tag } })),
          { type: "enrich_run", at, source: "sweep", ref: `enrich:${contactId}:${at}`,
            data: { summary: String(note || "").slice(0, 500), applied: Object.keys(writes).filter((k) => k !== "enrich_last_run"), manual: true } },
        ] });
      } catch (e) { warnings.push(`record: ${e.message}`); }

      // Best-effort refetch so the UI can show the post-apply state.
      let updated = null;
      try {
        const idKeyMap = await customFieldIdKeyMap(client, locationId);
        const c = await getContact(client, req.params.id);
        updated = { custom: contactCustomRecord(c, idKeyMap), tags: c.tags || [] };
      } catch { /* preview state is close enough */ }

      res.json({ ok: true, ghl, updated, warnings });
    } catch (err) { fail(res, err); }
  });

  /* ---------- batch enrichment sweep ---------- */
  // Start a sweep over every contact with conversation activity since
  // `since` (ISO, computed client-side so "today" means the user's midnight).
  // Body: { since, windowLabel?, types?: ["agent","investor"], maxContacts?,
  // repliesOnly? } — repliesOnly (default true) skips the AI call for
  // contacts whose window activity is outbound-only.
  // Runs in the background; poll GET /enrich/sweep for progress.
  router.post("/enrich/sweep", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = await store.getOfferSettings(locationId);
      if (!String(saved?.aiApiKey || "").trim()) {
        return res.status(400).json({ error: "Anthropic API key required — add it in Settings → Connections" });
      }
      const sinceMs = new Date(String(req.body?.since || "")).getTime();
      const now = Date.now();
      if (!Number.isFinite(sinceMs) || sinceMs >= now || sinceMs < now - 90 * 86400000) {
        return res.status(400).json({ error: "since must be an ISO time within the last 90 days" });
      }
      const types = ["agent", "investor"].filter((t) =>
        Array.isArray(req.body?.types) ? req.body.types.includes(t) : true);
      if (!types.length) return res.status(400).json({ error: "types must include agent and/or investor" });
      // No cap by default (0 = unlimited): the already-enriched skip +
      // replied-only filter are the real cost control, and collection is
      // naturally bounded by the conversation scan (MAX_PAGES in enrich-sweep).
      const maxContacts = Math.max(0, Number(req.body?.maxContacts) || 0);

      const job = startSweep({
        client, locationId, saved, store,
        sinceIso: new Date(sinceMs).toISOString(),
        windowLabel: String(req.body?.windowLabel || "").slice(0, 60),
        types, maxContacts,
        repliesOnly: req.body?.repliesOnly !== false,
        trigger: "manual",
      });
      res.json({ ok: true, job: publicSweepJob(job) });
    } catch (err) { fail(res, err); }
  });

  router.get("/enrich/sweep", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ job: publicSweepJob(getSweepJob(locationId)) });
    } catch (err) { fail(res, err); }
  });

  router.post("/enrich/sweep/cancel", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, canceled: cancelSweepJob(locationId) });
    } catch (err) { fail(res, err); }
  });

  /* ---------- full contact record (Fields Manager preview) ---------- */
  // Standard fields + every custom-field definition joined with the contact's
  // values (tagged by which app feature owns the field), plus the contact's
  // app deals (agent side and/or linked investor).
  router.get("/contacts/:id/record", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const [contact, defs, deals] = await Promise.all([
        getContact(client, req.params.id),
        listCustomFieldsRaw(client, locationId),
        store.listDeals(locationId).catch(() => []),
      ]);
      if (!contact) return res.status(404).json({ error: "contact not found" });

      const rawValues = contact.customFields || contact.customField || [];
      const valueById = new Map(rawValues.map((f) => [f.id, f.value ?? f.fieldValue ?? ""]));

      const fields = [];
      for (const def of defs) {
        if (def.model && def.model !== "contact") continue;
        const key = String(def.fieldKey || "").replace(/^contact\./, "") || def.id;
        // Same match rule as findOrCreateCustomFieldByKey: key OR name.
        const reg = registryByKey.get(key)
          || APP_FIELD_REGISTRY.find((f) => f.name.toLowerCase() === String(def.name || "").toLowerCase());
        fields.push({
          id: def.id,
          key,
          fieldKey: def.fieldKey || null,
          name: def.name || key,
          dataType: def.dataType || "TEXT",
          picklistOptions: Array.isArray(def.picklistOptions) ? def.picklistOptions : null,
          value: String(valueById.get(def.id) ?? ""),
          source: reg?.source || "other",
          values: reg?.values || null,
          multi: Boolean(reg?.multi),
          serverSet: Boolean(reg?.serverSet),
          append: Boolean(reg?.append),
          keyMismatch: Boolean(reg && reg.key !== key),
        });
      }

      const contactDeals = [];
      for (const o of deals) {
        const d = o.deal || {};
        const base = {
          id: o.id, address: o.address || null, stage: d.stage,
          contractPrice: d.contractPrice ?? null, assignmentFee: d.assignmentFee ?? null,
          closingDate: d.closingDate || null,
        };
        if (o.contactId === req.params.id) contactDeals.push({ ...base, role: "agent" });
        const inv = (d.investors || []).find((i) => i.contactId === req.params.id);
        if (inv) contactDeals.push({ ...base, role: "investor", investorStatus: inv.status });
      }

      res.json({
        record: {
          contact: {
            id: contact.id || req.params.id,
            firstName: contact.firstName || "",
            lastName: contact.lastName || "",
            name: contactName(contact),
            phone: contact.phone || "",
            email: contact.email || "",
            tags: contact.tags || [],
            dateAdded: contact.dateAdded || null,
            source: contact.source || null,
            address1: contact.address1 || "",
            city: contact.city || "",
            state: contact.state || "",
            postalCode: contact.postalCode || "",
          },
          fields,
          deals: contactDeals,
        },
      });
    } catch (err) { fail(res, err); }
  });

  // Save edits from the Fields Manager preview. Body:
  // { standard?: { firstName, lastName, phone, email }, fields?: [{ id, key?, value }] }.
  // Writes by field id only; values validated against the app registry when
  // the key is one the app owns.
  router.put("/contacts/:id/record", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);

      const fieldWrites = [];
      const recordFacts = [];   // what the operator typed, for the record
      const recordEventsList = [];
      for (const f of Array.isArray(req.body?.fields) ? req.body.fields : []) {
        const id = String(f?.id || "").trim();
        if (!id) return res.status(400).json({ error: "field id required" });
        const key = String(f?.key || "").trim();
        const reg = key ? registryByKey.get(key) : null;
        let value = String(f?.value ?? "").trim();
        if (reg?.dataType === "NUMERICAL" && value) {
          const n = Number(value.replace(/[$,\s]/g, ""));
          if (!Number.isFinite(n)) return res.status(400).json({ error: `invalid number for ${key}` });
          value = n;
        } else if (reg?.values && !reg.multi && value) {
          if (!reg.values.includes(value)) return res.status(400).json({ error: `invalid value for ${key}: ${value}` });
        } else if (reg?.values && reg.multi && value) {
          const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
          if (parts.some((p) => !reg.values.includes(p))) {
            return res.status(400).json({ error: `invalid value for ${key}: ${value}` });
          }
          value = parts.join(", ");
        } else if (typeof value === "string") {
          value = value.slice(0, 2000);
        }
        fieldWrites.push({ id, value });
        if (FACT_KEYS[key] && value !== "" && value != null) {
          const vals = FACT_KEYS[key].kind === "list" ? String(value).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : [String(value)];
          for (const v of vals) recordFacts.push({ key, value: v, source: "operator", ref: "fields-manager" });
        }
        if ((key === "agent_deal_history" || key === "investor_deal_history") && typeof value === "string") {
          const party = key === "investor_deal_history" ? "investor" : "agent";
          for (const l of value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
            const ev = eventFromLedgerLine(l, { party, source: "operator", ref: "fields-manager" });
            if (ev) recordEventsList.push(ev);
          }
        }
      }

      const standard = {};
      const std = req.body?.standard || {};
      for (const k of ["firstName", "lastName", "phone", "email"]) {
        if (std[k] !== undefined) standard[k] = String(std[k] ?? "").trim().slice(0, 200);
      }

      if (!fieldWrites.length && !Object.keys(standard).length) {
        return res.status(400).json({ error: "nothing to save" });
      }
      await updateContact(client, req.params.id, {
        ...standard,
        ...(fieldWrites.length ? { customFields: fieldWrites } : {}),
      });
      // Mirror into the record. A value removed from a list field here is not
      // detected (this route sees only the new value) — the drawer is the
      // place to forget a fact, and it leaves a tombstone.
      if (Object.keys(standard).length) {
        await ensureProfile({ store, locationId, contactId: req.params.id,
          name: [standard.firstName, standard.lastName].filter(Boolean).join(" ") || null, phone: standard.phone || null, email: standard.email || null });
      }
      if (recordFacts.length) await learnFacts({ store, locationId, contactId: req.params.id, facts: recordFacts });
      if (recordEventsList.length) await recordEvents({ store, locationId, contactId: req.params.id, events: recordEventsList });
      res.json({ ok: true });
    } catch (err) { fail(res, err); }
  });

  /* ---------- address autocomplete (OSM/Photon, confirmed by Census) ---------- */
  router.get("/address-suggest", async (req, res) => {
    try {
      resolveLocation(req);
      const q = String(req.query.query || "").trim();
      if (q.length < 4) return res.json({ suggestions: [] });
      const suggestions = [];
      try {
        const r = await fetch(
          `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lang=en`,
          { signal: AbortSignal.timeout(4000) }
        );
        const j = r.ok ? await r.json() : null;
        for (const f of j?.features || []) {
          const p = f.properties || {};
          if ((p.countrycode || "").toLowerCase() !== "us") continue;
          if (!p.housenumber || !p.street) continue; // real street addresses only
          const street = `${p.housenumber} ${p.street}`;
          const label = [
            street,
            p.city || p.district || p.county,
            [p.state, p.postcode].filter(Boolean).join(" "),
          ].filter(Boolean).join(", ");
          if (!suggestions.includes(label)) suggestions.push(label);
          if (suggestions.length >= 6) break;
        }
      } catch { /* Photon down — the confirmation below still stands a chance */ }
      // OSM has no node for a great many ordinary US houses, so a perfectly
      // real address can autocomplete to nothing and look like a typo. When
      // what's typed already looks like a whole street address, ask the
      // geocoder to confirm it and offer the address it actually resolved.
      if (!suggestions.length && /^\s*\d+\s+\S+/.test(q)) {
        const geo = await geocodeAddress(q, { minPrecision: "address" });
        if (geo?.matched) suggestions.push(geo.matched);
      }
      res.json({ suggestions });
    } catch {
      res.json({ suggestions: [] }); // autocomplete is best-effort — never block typing
    }
  });

  /* ---------- geocode (map centering for the comps pane) ---------- */
  router.get("/geocode", async (req, res) => {
    try {
      resolveLocation(req);
      const q = String(req.query.query || "").trim();
      if (q.length < 4) return res.json({ result: null });
      res.json({ result: await geocodeAddress(q) });
    } catch {
      res.json({ result: null });
    }
  });

  /* ---------- comps (RealEstateAPI.com v3, key configured in Settings) ---------- */
  // The pull itself lives in ../comps-pull.js so the auto-underwrite pipeline
  // can call it directly instead of round-tripping HTTP to this same server.
  router.get("/comps", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const address = String(req.query.address || "").trim();
      if (!address) return res.status(400).json({ error: "address required" });

      const saved = await store.getOfferSettings(locationId);
      const source = saved?.compsSource === "realestateapi" ? "realestateapi" : "zillow";
      const apifyToken = String(saved?.apifyToken || "").trim();
      const apiKey = String(saved?.compsApiKey || saved?.rentcastApiKey || "").trim();

      const months = Math.min(24, Math.max(1, parseInt(req.query.months, 10) || 12));
      const sqft = parseInt(req.query.sqft, 10) || 0;
      const beds = Math.max(0, parseInt(req.query.beds, 10) || 0);
      const baths = Math.max(0, parseFloat(req.query.baths) || 0);
      // The kind of house in Zillow's words (MANUFACTURED…), from the editor's
      // type: a mobile home comps against mobile homes. Without it the pull
      // keeps to houses, which drops every manufactured sale (2026-10-01).
      const homeType = /^(SINGLE_FAMILY|MULTI_FAMILY|MANUFACTURED)$/.test(String(req.query.homeType || "")) ? String(req.query.homeType) : null;

      let data;
      let geo = null;
      // Same side of the main roads (shared/same-side.js): the map comes under
      // the comps pull, a person is waiting so it gets 20 seconds, and a map
      // that won't load leaves the comps without a side — never a 500.
      const reqRadius = Math.min(5, Math.max(0.1, parseFloat(req.query.radius) || 0.5));
      const sidesFor = (point) => (reqRadius > SIDES_MAX_RADIUS_MILES
        ? Promise.resolve({ context: null, error: `search wider than ${SIDES_MAX_RADIUS_MILES} mi` })
        : fetchBarriers({ subject: point, radiusMiles: reqRadius, budgetMs: 20000, timeoutMs: 12000 })
          .catch((e) => ({ context: null, error: String(e?.message || e) })));
      let sidesPromise = Promise.resolve({ context: null, error: "no map" });
      if (source === "zillow") {
        if (!apifyToken) return res.json({ enabled: false, comps: [], estimate: null, subject: null });
        // Zillow's sold map has no subject record, so the centre comes from a
        // free geocode and the facts come from whatever the pane already knows.
        // Typing beds/baths/sqft therefore does more work here than it did
        // against the county-record provider, which filled them in for you.
        geo = await geocodeAddress(address);
        if (!geo) return res.status(404).json({ error: "couldn't locate that address on the map" });
        sidesPromise = sidesFor(geo);
        data = await pullZillowComps({
          apifyToken, lat: geo.lat, lng: geo.lng,
          beds, baths, sqft,
          radiusMiles: Math.min(5, Math.max(0.1, parseFloat(req.query.radius) || 0.5)),
          monthsBack: months,
          // The pane RANKS rather than filters — every comp arrives with a
          // match chip and you tick the ones you want — so it gets the same
          // wide bands the automation ranks over. On the tight bands a real
          // Seattle address returned two comps, which is not a board.
          bedTolerance: UW_POOL_BEDS_TOLERANCE,
          bathTolerance: UW_POOL_BATHS_TOLERANCE,
          sqftPct: UW_POOL_SQFT_PCT,
          homeType,
        });
        // The facts a search row doesn't carry — the subject's own year built,
        // lot, beds/baths/size (so the pane fills them in again, as the
        // county-record provider used to), and the same for the most similar
        // comps, in one batched detail lookup. A person is waiting, so the
        // cost is fine; a failure is a line on the board, never a 500.
        if (UW_ENRICH_CANDIDATES > 0) {
          const radiusMiles = reqRadius;
          const rough = { beds: beds || null, baths: baths || null, sqft: sqft || null };
          const map = (await sidesPromise).context;
          const ranked = [...(map ? markSides({ subject: geo, comps: data.comps || [], context: map }) : (data.comps || []))]
            .map((c) => ({ c, s: similarity(rough, { ...c, distance: c.distance ?? milesBetween(geo, c) }, { radiusMiles }).score ?? -1 }))
            .sort((a, b) => b.s - a.s).slice(0, UW_ENRICH_CANDIDATES).map((x) => x.c);
          try {
            // Every spelling Zillow might file the subject under (Clyde Hill is
            // Bellevue to it); they share a street line, so one answer serves.
            const facts = await fetchZillowFacts([...zillowLookupForms(address, { matched: geo.matched }), ...ranked.map((c) => c.address)], apifyToken);
            const mine = facts.get(streetKey(address));
            data = {
              ...data,
              comps: mergeFacts(data.comps || [], facts),
              subject: mine ? { ...(data.subject || {}), yearBuilt: mine.yearBuilt, lotSqft: mine.lotSqft, homeType: data.subject?.homeType ?? mine.homeType ?? null,
                beds: data.subject?.beds ?? mine.beds, baths: data.subject?.baths ?? mine.baths, sqft: data.subject?.sqft ?? mine.sqft,
                lastSalePrice: mine.lastSoldPrice, lastSaleDate: mine.lastSoldDate,
                // For the pane's buyer-view checks: garage parity, the size on
                // the record, the listing's exposure, sewer or septic.
                garage: mine.garage ?? null, house: mine.house || null } : data.subject,
              enriched: ranked.length,
            };
          } catch (e) {
            data = { ...data, factsWarning: `year built and lot couldn't be looked up: ${e.message}` };
          }
        }
      } else {
        if (!apiKey) return res.json({ enabled: false, comps: [], estimate: null, subject: null });
        data = await pullComps({ apiKey, address, months, sqft, beds, baths });
        if (data?.subject?.lat != null) sidesPromise = sidesFor(data.subject);
      }
      const center = geo || (data?.subject?.lat != null ? data.subject : null);
      const sides = await sidesPromise;
      if (sides.context && center) data = { ...data, comps: markSides({ subject: center, comps: data.comps || [], context: sides.context }) };
      // AI condition grading needs both the Anthropic key and the Apify
      // token (Zillow photos) — tell the UI whether to offer the button.
      res.json({
        ...data,
        source,
        // Zillow comps are searched in a circle around a geocode. When that
        // geocode is only a ZIP or city centroid the board is still worth
        // looking at, but the operator has to be told it isn't centred on the
        // house — the pane says so above the comps.
        geo: geo ? { precision: geo.precision, matched: geo.matched || null } : null,
        sides: sides.context ? { status: "ok" } : { status: "unavailable", error: String(sides.error || "").slice(0, 160) },
        gradeEnabled: Boolean(String(saved?.aiApiKey || "").trim() && apifyToken),
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- the buyer-view checks, for the editor ---------- */
  // The same two lookups the auto-underwriter makes (shared/underwrite-checks.js),
  // so the Comps pane can apply the same street cut and listings cap to a
  // hand-built offer. Both answer only when the checks are switched on (or
  // `force=1`, a person asking on purpose) — the listings pull costs ~$0.15 —
  // and both FAIL OPEN: a lookup that broke is a status, never a 5xx, because
  // the pane must price without it.
  //
  //   POST /comps/site    { address, subject?: {lat,lng}, comps: [{id,lat,lng,address}] }
  //                       → { ok, site }  (siteReport shape; status ok | unavailable | skipped | off)
  //   GET  /comps/actives ?address&lat&lng&beds&baths&sqft&homeType
  //                       → { ok, status, listings }  (status ok | unavailable | off)
  router.post("/comps/site", async (req, res) => {
    let locationId;
    try { ({ locationId } = resolveLocation(req)); } catch (err) { return fail(res, err); }
    const empty = (status, error) => ({ status, subject: { flags: {}, nearest: null }, comps: {}, ...(error ? { error } : {}) });
    try {
      const b = req.body || {};
      const saved = await store.getOfferSettings(locationId);
      const checks = checksFor(saved, { force: String(b.force || req.query.force || "") === "1" || b.force === true });
      if (!checks?.site.enabled) return res.json({ ok: true, site: empty("off") });
      const address = String(b.address || "").trim().slice(0, 200);
      let subject = b.subject && Number.isFinite(Number(b.subject.lat)) && Number.isFinite(Number(b.subject.lng))
        ? { lat: Number(b.subject.lat), lng: Number(b.subject.lng), precision: "address" } : null;
      if (!subject && address) {
        const geo = await geocodeAddress(address);
        if (geo) subject = { lat: geo.lat, lng: geo.lng, precision: geo.precision };
      }
      if (!subject) return res.json({ ok: true, site: empty("skipped", "couldn't place the house") });
      const comps = (Array.isArray(b.comps) ? b.comps : []).slice(0, 250)
        .map((c) => ({ id: String(c?.id || ""), lat: Number(c?.lat), lng: Number(c?.lng), address: String(c?.address || "").slice(0, 200) }))
        .filter((c) => c.id && Number.isFinite(c.lat) && Number.isFinite(c.lng));
      res.json({ ok: true, site: await checkSite({ subject: { ...subject, address }, comps, t: checks.site }) });
    } catch (err) {
      res.json({ ok: true, site: empty("unavailable", String(err?.message || err).slice(0, 160)) });
    }
  });

  router.get("/comps/actives", async (req, res) => {
    let locationId;
    try { ({ locationId } = resolveLocation(req)); } catch (err) { return fail(res, err); }
    try {
      const saved = await store.getOfferSettings(locationId);
      const checks = checksFor(saved, { force: String(req.query.force || "") === "1" });
      const apifyToken = String(saved?.apifyToken || "").trim();
      if (!checks?.actives.enabled || !apifyToken) return res.json({ ok: true, status: "off", listings: null });
      let lat = Number(req.query.lat), lng = Number(req.query.lng);
      if (!(Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0)) {
        const geo = await geocodeAddress(String(req.query.address || "").trim());
        if (!geo) return res.json({ ok: true, status: "unavailable", listings: null, error: "couldn't place the house" });
        ({ lat, lng } = geo);
      }
      const homeType = /^(SINGLE_FAMILY|MULTI_FAMILY|MANUFACTURED)$/.test(String(req.query.homeType || "")) ? String(req.query.homeType) : null;
      const r = await pullZillowActives({
        apifyToken, lat, lng, radiusMiles: checks.actives.radiusMiles, includePending: checks.actives.includePending,
        beds: Math.max(0, parseInt(req.query.beds, 10) || 0), baths: Math.max(0, parseFloat(req.query.baths) || 0),
        sqft: parseInt(req.query.sqft, 10) || 0, homeType,
      });
      res.json({ ok: true, status: "ok", listings: r.listings, searchUrl: r.searchUrl });
    } catch (err) {
      res.json({ ok: true, status: "unavailable", listings: null, error: String(err?.message || err).slice(0, 160) });
    }
  });

  /* ---------- AI comp condition grading (renovated / updated / dated …) ---------- */
  // POST { address, comps: [{id, address, price, sqft, beds, baths, saleDate}] }
  // For each comp: pull the Zillow sold-listing photos + description (Apify),
  // then one batched Claude call grades them all. ARV should be derived from
  // renovated/updated comps — that's what "after repair" means. The client
  // sends comps in small chunks (~4) so each request stays fast.
  router.post("/comps/grade", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const subjectAddress = String(req.body?.address || "").trim();
      const comps = (Array.isArray(req.body?.comps) ? req.body.comps : [])
        .filter((c) => c && c.id && String(c.address || "").trim())
        .slice(0, 12);
      if (!comps.length) return res.status(400).json({ error: "comps required" });

      const saved = await store.getOfferSettings(locationId);
      const aiApiKey = String(saved?.aiApiKey || "").trim();
      const apifyToken = String(saved?.apifyToken || "").trim();
      if (!aiApiKey) return res.status(400).json({ error: "Anthropic API key required (Settings) for comp grading" });
      // Apify is only needed for comps we have to go scrape. Comps captured
      // from Zillow already carry their photos, so grading those must not be
      // gated behind a token the user may never have configured.
      if (needsScrape(comps) && !apifyToken) {
        return res.status(400).json({ error: "Apify token required (Settings) to pull sold-listing photos — or capture these comps from Zillow with the bookmarklet, which brings its own photos" });
      }

      let out;
      try {
        out = await gradeComps({ subjectAddress, comps, aiApiKey, apifyToken });
      } catch (e) {
        throw anthropicErrorToHttp(e);
      }
      res.json({ ok: true, ...out });
    } catch (err) { fail(res, err); }
  });

  /* ---------- Zillow comp capture (bookmarklet) ---------- */
  // The workflow this exists for: the operator finds his best comps by eye on
  // Zillow, one click each drops them into a per-location inbox, and the Comps
  // & ARV pane pulls them into an offer later. A server-side inbox is the only
  // possible channel — the app runs in a GHL iframe on a different origin from
  // zillow.com, so no browser storage is shared between the two tabs.

  // Mint (or rotate) the capture token. Server-generated, never client-chosen.
  // Rotating invalidates any bookmarklet built from the previous token, which
  // is the revocation story for a credential that lives in a bookmark.
  const brokerBase = () => publicBaseUrl.replace(/\/+$/, "");

  router.post("/comps/capture-token", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const captureToken = crypto.randomBytes(24).toString("base64url");
      await store.saveOfferSettings(locationId, { ...saved, captureToken });
      // Return the token as well as the href: the Settings form folds it into
      // its local state so that a later Save (built from a form loaded before
      // the token existed) can't write the token straight back out again.
      res.json({
        ok: true,
        captureToken,
        bookmarklet: buildBookmarklet({ token: captureToken, brokerBase: brokerBase() }),
      });
    } catch (err) { fail(res, err); }
  });

  // Which property the operator is currently working on. The Comps & ARV pane
  // posts this whenever it has an address, and every capture that arrives
  // afterwards is stamped with it — that's what lets a comp grabbed on Zillow
  // land in the right offer without the operator sorting anything by hand.
  //
  // Kept on the location's settings blob rather than in a table: it's a single
  // ephemeral "where am I pointed" value, not a record worth a row.
  router.post("/comps/capture-target", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const address = String(req.body?.address || "").trim();
      if (!address) return res.status(400).json({ error: "address required" });
      const saved = (await store.getOfferSettings(locationId)) || {};
      await store.saveOfferSettings(locationId, {
        ...saved,
        captureTarget: {
          address,
          key: addressKey(address),
          lat: Number(req.body?.lat) || null,
          lng: Number(req.body?.lng) || null,
          at: new Date().toISOString(),
        },
      });
      res.json({ ok: true });
    } catch (err) { fail(res, err); }
  });

  // Hand over every capture belonging to this property and clear them in the
  // same call. Read-and-delete together on purpose: the pane merges them into
  // the offer it holds in memory, so a capture returned but not deleted would
  // be added twice on the next refresh.
  router.post("/comps/claim", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const address = String(req.body?.address || "").trim();
      if (!address) return res.status(400).json({ error: "address required" });
      const key = addressKey(address);
      const all = await store.listCompCaptures(locationId);
      // Untargeted captures (grabbed before any offer was open) are claimed by
      // whatever property asks first — they were grabbed for *something*, and
      // stranding them where nobody looks is worse than landing them somewhere
      // visible, where the distance chip and the trash button sort it out.
      const mine = all.filter((c) => !c.subjectKey || c.subjectKey === key);
      if (mine.length) await store.deleteCompCaptures(locationId, mine.map((c) => c.id));
      // Comps Grok Bot found on this house that passed our rules (visual-underwrite.js).
      const visual = await claimVisualComps({ store, locationId, address });
      res.json({ captures: [...mine, ...visual] });
    } catch (err) { fail(res, err); }
  });

  // The bookmarklet href for the current location. Built server-side so the
  // loader URL has exactly one definition.
  router.get("/comps/bookmarklet", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = await store.getOfferSettings(locationId);
      const token = String(saved?.captureToken || "").trim();
      res.json({
        hasToken: Boolean(token),
        bookmarklet: token ? buildBookmarklet({ token, brokerBase: brokerBase() }) : "",
      });
    } catch (err) { fail(res, err); }
  });

  // The capture script itself. Unauthenticated on purpose: it is inert code —
  // the token only matters on the POST below — and serving it fresh on every
  // click is what lets a Zillow page-shape change be fixed by a deploy.
  router.get("/comps/zgrab.js", (req, res) => {
    const token = String(req.query.t || "").trim();
    res.type("application/javascript");
    res.set("Cache-Control", "no-store");
    res.send(buildZgrabScript({
      token,
      brokerBase: brokerBase(),
      appOrigin: (APP_ORIGIN || publicBaseUrl).replace(/\/+$/, ""),
    }));
  });

  // CORS for the capture POST only. The global middleware in broker.js sets
  // headers exclusively for APP_ORIGINS and only short-circuits OPTIONS for
  // those, so requests from zillow.com fall through to here untouched.
  const CAPTURE_ORIGINS = ["https://www.zillow.com", "https://zillow.com"];
  const captureCors = (req, res) => {
    const origin = req.headers.origin;
    if (origin && CAPTURE_ORIGINS.includes(origin)) {
      res.header("Access-Control-Allow-Origin", origin);
      res.header("Access-Control-Allow-Headers", "Content-Type");
      res.header("Access-Control-Allow-Methods", "POST,OPTIONS");
      res.header("Vary", "Origin");
    }
  };
  router.options("/comps/capture", (req, res) => { captureCors(req, res); res.sendStatus(204); });

  // Normalize whatever the page gave us into the comp shape the app already
  // speaks, so captured comps flow through the map, the match scorecard, the
  // ARV math and the comps PDF with no special-casing downstream.
  const normalizeCapture = (raw) => {
    const n = (v) => {
      const x = Number(v);
      return Number.isFinite(x) && x !== 0 ? x : null;
    };
    const s = (v, max = 200) => {
      const t = String(v == null ? "" : v).trim();
      return t ? t.slice(0, max) : null;
    };
    const address = s(raw?.address, 200);
    const price = Math.round(Number(raw?.price) || 0);
    if (!address || price <= 0) return null;
    return {
      zpid: s(raw?.zpid, 32),
      address,
      price,
      beds: n(raw?.beds),
      baths: n(raw?.baths),
      sqft: Math.round(n(raw?.sqft) || 0) || 0,
      yearBuilt: n(raw?.yearBuilt),
      lat: n(raw?.lat),
      lng: n(raw?.lng),
      saleDate: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.saleDate || "")) ? String(raw.saleDate) : "",
      status: s(raw?.status, 40),
      stories: n(raw?.stories),
      material: s(raw?.material, 120),
      subdivision: s(raw?.subdivision, 120),
      url: /^https:\/\/(www\.)?zillow\.com\//.test(String(raw?.url || "")) ? String(raw.url).slice(0, 500) : null,
      // Photos ride along so AI condition grading costs one Claude call and no
      // Apify credits. Capped hard — this lands in a jsonb column.
      photos: (Array.isArray(raw?.photos) ? raw.photos : [])
        .filter((p) => typeof p === "string" && /^https:\/\//.test(p))
        .slice(0, 8)
        .map((p) => p.slice(0, 500)),
      description: s(raw?.description, 1200),
    };
  };

  router.post("/comps/capture", async (req, res) => {
    captureCors(req, res);
    try {
      // The token is the whole credential here — there is no location_id on a
      // request coming from a Zillow tab. It is scoped to this one endpoint,
      // appends to an inbox and nothing else, and is independently revocable.
      const token = String(req.body?.token || "").trim();
      if (!token) return res.status(400).json({ error: "capture token required" });
      const locationId = await store.findLocationByCaptureToken(token);
      if (!locationId) {
        return res.status(403).json({ error: "capture token not recognized — regenerate the bookmarklet in Settings" });
      }
      // Stamp each capture with the property the operator is working on, so it
      // surfaces in that offer rather than in a pile they have to sort.
      const settings = await store.getOfferSettings(locationId);
      const target = settings?.captureTarget || null;
      const comps = (Array.isArray(req.body?.comps) ? req.body.comps : [])
        .slice(0, 60)
        .map(normalizeCapture)
        .filter(Boolean)
        .map((c) => ({
          ...c,
          subjectKey: target?.key || null,
          subjectAddress: target?.address || null,
        }));
      if (!comps.length) return res.status(400).json({ error: "no usable comps on that page" });
      const saved = await store.addCompCaptures(locationId, comps);
      res.json({ ok: true, added: saved.length, target: target?.address || null });
    } catch (err) { fail(res, err); }
  });



  /* ---------- contact-link webhook (GHL workflow: stamp app + Zillow links) ---------- */
  // Wire a GHL workflow (e.g. trigger: Contact Created, or tag applied) to
  // POST here with { location_id, contact_id } — accepts GHL's native payload
  // shapes too. Writes offer_app_link (deep link into this app scoped to the
  // contact) and, when the contact has a property-address custom field,
  // zillow_link. No offer required.
  router.post("/contact-link", async (req, res) => {
    try {
      const b = req.body || {};
      const locId = b.location_id || b.locationId || b.location?.id;
      if (locId) req.body.location_id = locId;
      const { locationId, client } = resolveLocation(req);
      const contactId = b.contact_id || b.contactId || b.contact?.id;
      if (!contactId) return res.status(400).json({ error: "contact_id required (send {{contact.id}})" });

      const contact = await getContact(client, contactId);
      const map = await customFieldIdKeyMap(client, locationId);
      const custom = contactCustomRecord(contact, map);
      const address = bestContactAddress(custom);

      const values = {
        offer_app_link: offerAppLink(locationId, contactId),
        ...(address ? { zillow_link: zillowUrl(address) } : {}),
      };
      const fieldWrites = [];
      for (const f of OFFER_FIELDS) {
        if (!values[f.key]) continue;
        const id = await findOrCreateCustomFieldByKey(client, locationId, f.key, f.name, f.dataType);
        if (id) fieldWrites.push({ id, value: values[f.key] });
      }
      if (fieldWrites.length) await updateContact(client, contactId, { customFields: fieldWrites });
      res.json({ ok: true, wrote: Object.keys(values), address: address || null });
    } catch (err) { fail(res, err); }
  });

  /* ---------- field admin (inventory + explicit prune) ---------- */
  // GET returns the raw custom-field definitions (incl. folder metadata) so
  // cleanup can be planned. DELETE requires an explicit id list — deleting a
  // field permanently erases its values on every contact.
  router.get("/custom-fields", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      res.json({ fields: await listCustomFieldsRaw(client, locationId) });
    } catch (err) { fail(res, err); }
  });

  router.post("/custom-fields/prune", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(Boolean) : [];
      if (!ids.length) return res.status(400).json({ error: "ids required" });
      const results = [];
      for (const id of ids) {
        try {
          await deleteCustomField(client, locationId, id);
          results.push({ id, ok: true });
        } catch (e) {
          results.push({ id, ok: false, error: e.message.slice(0, 200) });
        }
      }
      res.json({ ok: true, results });
    } catch (err) { fail(res, err); }
  });

  // Every field the APP owns (offer writes, outreach imports, AI enrichment),
  // tagged by source — the Fields Manager joins this against /custom-fields.
  router.get("/field-registry", async (req, res) => {
    try {
      resolveLocation(req);
      res.json({ registry: APP_FIELD_REGISTRY });
    } catch (err) { fail(res, err); }
  });

  // Create one contact custom field (idempotent — reuses an existing
  // definition matching by key or name). Body: { key?, name, dataType }.
  router.post("/custom-fields", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const name = String(req.body?.name || "").trim().slice(0, 120);
      const key = String(req.body?.key || "").trim() || name;
      const dataType = String(req.body?.dataType || "TEXT").toUpperCase();
      if (!name) return res.status(400).json({ error: "name required" });
      if (!["TEXT", "NUMERICAL", "DATE"].includes(dataType)) {
        return res.status(400).json({ error: "dataType must be TEXT, NUMERICAL, or DATE" });
      }
      // A field the app owns knows which folder it belongs in; one typed in by
      // hand doesn't, and lands unfiled exactly as before.
      const siblingKey = registryByKey.get(key)?.folderSibling;
      const id = await findOrCreateCustomFieldByKey(client, locationId, key, name, dataType, { siblingKey });
      if (!id) return res.status(502).json({ error: "GHL did not return a field id" });
      res.json({ ok: true, id, filedWith: siblingKey || null });
    } catch (err) { fail(res, err); }
  });

  /* ---------- AI rehab scan (MLS photos → suggested scope of work) ---------- */
  // POST { address, beds?, baths?, sqft? } — pulls the listing's MLS photos
  // (RealEstateAPI key) and has Claude produce a scope suggestion keyed to
  // the shared rehab catalog (Anthropic key). Both keys live in Settings.
  router.post("/scan-rehab", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const address = String(req.body?.address || "").trim();
      if (!address) return res.status(400).json({ error: "address required" });

      const saved = await store.getOfferSettings(locationId);
      const compsApiKey = String(saved?.compsApiKey || "").trim();
      const aiApiKey = String(saved?.aiApiKey || "").trim();
      if (!aiApiKey) return res.status(400).json({ error: "Anthropic API key required (Settings) for AI photo scan" });

      // Photo source order: user-uploaded data URLs → Zillow (Apify) →
      // RealEstateAPI MLS Detail (requires their MLS add-on plan).
      const apifyToken = String(saved?.apifyToken || "").trim();
      let photos;
      let photosCount;
      let listing = null;
      let facts = null;
      const uploaded = Array.isArray(req.body?.images)
        ? req.body.images.filter((i) => typeof i === "string" && i.startsWith("data:image/")).slice(0, 40)        : [];
      if (uploaded.length) {
        photos = uploaded;
        photosCount = uploaded.length;
      } else if (apifyToken) {
        ({ photos, photosCount, listing, facts } = await fetchZillowPhotos(address, apifyToken));
        if (!photos.length) {
          return res.status(404).json({ error: "Zillow has no photos for this address — upload the listing photos instead" });
        }
      } else if (compsApiKey) {
        ({ photos, photosCount, listing } = await fetchListingPhotos(address, compsApiKey));
        if (!photos.length) {
          return res.status(404).json({ error: "no MLS photos found for this address — upload the listing photos instead" });
        }
      } else {
        return res.status(400).json({ error: "add an Apify token in Settings (or upload photos)" });
      }

      let suggestion;
      try {
        suggestion = await scanRehabFromPhotos({
          locationId, address, photos,
          listing,
          subject: {
            beds: Number(req.body?.beds) || facts?.beds || null,
            baths: Number(req.body?.baths) || facts?.baths || null,
            sqft: Number(req.body?.sqft) || facts?.sqft || null,
            yearBuilt: Number(req.body?.yearBuilt) || facts?.yearBuilt || null,
          },
          aiApiKey,
        });
      } catch (e) {
        throw anthropicErrorToHttp(e);
      }

      res.json({
        ok: true,
        suggestion,
        photosAnalyzed: suggestion.photosAnalyzed,
        photosCount,
        listing,
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- drafts (save the form, come back later) ---------- */
  // POST { id?, draft } — creates or updates a draft offer row. The draft
  // holds the full form state; no document is generated and nothing touches
  // GHL until the draft is turned into a real offer.
  //
  // houseRow → the row already on this house for this agent
  // (shared/current-offer.js rowOnHouse). An agent's row is never another
  // agent's, and a draft with no contact only meets other contactless drafts.
  async function houseRow({ locationId, contactId, address, exceptId = null }) {
    if (!/^\s*\d/.test(String(address || ""))) return null;   // no house number, no house
    const rows = contactId
      ? await store.listOffers(locationId, { contactId, limit: 200 })
      : (await store.listOffers(locationId, { limit: 500 })).filter((o) => !o.contactId && o.status === "draft");
    return rowOnHouse(rows, { address, exceptId });
  }

  router.post("/draft", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const { id, draft } = req.body || {};
      if (!draft || typeof draft !== "object") return res.status(400).json({ error: "draft required" });
      const record = {
        locationId,
        status: "draft",
        contactId: draft.contact?.id || null,
        contactName: draft.contact?.name || draft.newContact?.name || "",
        address: draft.inputs?.address || "",
        cashAmount: Number(draft.cashPreview) || null,
        draft,
        // Income or land (shared/underwrite-model.js) on the lean row; absent is comps.
        underwriteModel: underwriteModel({ draft }) === "comps" ? undefined : underwriteModel({ draft }),
        updatedAt: new Date().toISOString(),
      };
      const prev = id ? await store.getOffer(id) : null;
      const mine = prev && prev.locationId === locationId ? prev : null;
      // A draft given an outcome by hand (sent, passed, we passed) is still
      // this form's row: keep the outcome, don't fork a second draft.
      const wasDraft = Boolean(mine) && (mine.status === "draft" || (mine.draft && !mine.deal && (mine.statusHistory || []).length > 0 && !mine.documents && !mine.pdfUrl));
      // One row per house (2026-10-23). The editor saves as you type, so a
      // blank "New offer" on a house that already has a row — a draft, an
      // offer that went out, a held auto-underwrite — opens that row instead
      // of minting a second one. Nothing is written over it: its comps may be
      // the only copy. A draft this form just made for a half-typed address
      // goes away once the address lands on the real one.
      // This form's row already has paper (Send made it the offer, here or in
      // another window): it's no longer a draft to save over. Hand it back.
      if (mine && !wasDraft) return res.json({ ok: true, offer: mine, stale: true });
      // A save with no address never blanks the house a row already has: a
      // form that opened empty (a row the bot moved past draft, 2026-12-16)
      // would write its blank over the address, comps and facts. The row is
      // handed back as it is; what's typed saves once the address is there.
      if (mine && String(mine.address || "").trim() && !String(record.address || "").trim()) return res.json({ ok: true, offer: mine, kept: "address" });
      const there = await houseRow({ locationId, contactId: record.contactId, address: record.address, exceptId: wasDraft ? id : null });
      // This form's draft was already on this house, and the house has a
      // second row (two held auto-underwrites, a draft beside a sent offer):
      // the draft is the one you're typing in, so it saves. Handing back the
      // other row reopened the editor on that row's copy and cleared what you
      // typed — then the next save bounced back (2026-10-28, a Tacoma house).
      // The other row rides along so the editor can offer to open it.
      //
      // `keep`: the editor's autosave, which only runs once the form holds
      // numbers. Answering it with another row cleared those numbers too — on
      // a New offer for a house that already had one, the first save did it.
      // So what's on the form always saves on its own row, and the other row
      // is named rather than opened.
      const keep = Boolean(req.body?.keep);
      const stayHere = Boolean(there) && (keep || (wasDraft && Boolean(rowOnHouse([mine], { address: record.address }))));
      if (there && !stayHere) {
        if (wasDraft && mine.status === "draft" && !mine.autoUnderwrite) await store.deleteOffer(id).catch(() => {});
        return res.json({ ok: true, offer: there, reused: true });
      }
      if (wasDraft) {
        const full = { ...mine, ...record, status: mine.status, id, createdAt: mine.createdAt };
        await store.updateOffer(id, full);
        return res.json({ ok: true, offer: full, ...(stayHere ? { houseRow: there } : {}) });
      }
      const offer = await store.createOffer(record);
      res.json({ ok: true, offer, ...(stayHere ? { houseRow: there } : {}) });
    } catch (err) { fail(res, err); }
  });

  // Is this offer on the newest house we've offered this agent? Drafts don't
  // count — they were never offered. Used to decide whether a revision may
  // rewrite the contact's last_offer_* fields, which belong to the agent's
  // newest house: revising an old offer on another house must not drag them
  // backwards. Rows on the SAME house never block — a revision makes its row
  // the house's current offer (shared/current-offer.js), so its number is the
  // one the fields should carry. Fails open: if the lookup breaks, the write
  // goes ahead, which is the behaviour every offer had before revisions existed.
  async function isNewestOfferForContact(locationId, contactId, offer) {
    if (!contactId) return true;
    try {
      const rows = (await store.listOffers(locationId, { contactId, limit: 200, lean: true })).filter((o) => o.status !== "draft");
      const at = (o) => Date.parse(o?.createdAt || "") || 0;
      const house = houseKey(offer.address || "");
      const houseAt = Math.max(at(offer), ...rows.filter((o) => houseKey(o.address || "") === house).map(at));
      return !rows.some((o) => o.id !== offer.id && houseKey(o.address || "") !== house && at(o) > houseAt);
    } catch { return true; }
  }

  /* ---------- create: calculate + document + attach to contact ---------- */
  // The whole create path — calculate, render every document, persist, write
  // the contact back — as a plain function. The route below is a thin wrapper,
  // and the auto-underwrite pipeline calls this directly, so an offer produced
  // unattended is the same artifact as one built by hand: same PDFs, same
  // custom fields, same note, same tag.
  //
  // It stays inside this closure deliberately — renderDocument, storeDocuments,
  // storeScopeDocument, offerNoteBody and appendDealHistory all live here.
  //
  // Pass `existing` and it revises that offer instead of minting one: same id,
  // so every document overwrites in place and the link an agent already holds
  // resolves to the new letter. One pipeline, two outcomes — forking it would
  // guarantee the two drift, and a revised offer has to be the same artifact as
  // a fresh one (same PDFs, same fields) or History stops telling the truth.
  // What a revision moved besides the price, for calibration: [from, to] of the
  // ARV and the rehab, and the house's size and year built off its snapshot.
  // An income or land offer on either side has no ARV to calibrate on: its
  // calc carries 0 by design, and "ARV 410k → 0" is not a lesson.
  const revisionInputs = (was, now) => {
    if (underwriteModel(was) !== "comps" || underwriteModel(now) !== "comps") return {};
    const a = was?.calc?.inputs || {}, b = now?.calc?.inputs || {};
    const info = now?.snapshot?.subjectInfo || was?.snapshot?.subjectInfo || {};
    const pair = (k) => (Number(a[k]) > 0 || Number(b[k]) > 0 ? { [k]: [Math.round(Number(a[k]) || 0), Math.round(Number(b[k]) || 0)] } : {});
    const sqft = Math.round(Number(info.sqft) || 0), yearBuilt = Math.round(Number(info.yearBuilt) || 0);
    return { ...pair("arv"), ...pair("repairs"), ...(sqft > 0 ? { sqft } : {}), ...(yearBuilt > 0 ? { yearBuilt } : {}) };
  };
  // The editor saves as you type (2026-10-23), so one sitting at an offer is
  // many saves. A live save by you within LIVE_SITTING_MS of your last live
  // one is the same revision: it keeps where you started and moves where you
  // stopped, so Lessons sees one ARV 520k → 570k, not five steps of it.
  const LIVE_SITTING_MS = 15 * 60 * 1000;
  // A send since the last live save ends the sitting: the number that went out stays on the
  // ledger, which is where "what the agent was last sent" is read (shared/offer-raise.js).
  const reviseLedger = (existing, fresh, { ts, by, live }) => {
    const list = existing.revisions || [];
    const last = list.at(-1);
    const entry = { ts, from: Math.round(Number(existing.cashAmount) || 0), to: fresh.cashAmount, by, ...revisionInputs(existing, fresh), ...(live ? { live: true } : {}) };
    const sentSince = (existing.sends || []).some((s) => String(s?.ts || s?.at || "") > String(last?.ts || ""));
    if (live && last?.live && last.by === by && !sentSince && Date.parse(ts) - (Date.parse(last.ts) || 0) < LIVE_SITTING_MS) {
      const kept = Object.fromEntries(["arv", "repairs"].filter((k) => last[k] && entry[k]).map((k) => [k, [last[k][0], entry[k][1]]]));
      return [...list.slice(0, -1), { ...entry, ...kept, from: last.from, startedAt: last.startedAt || last.ts }].slice(-20);
    }
    return [...list, entry].slice(-20);
  };
  // `revisedBy`: who moved the number on a revision — "you" (the editor, the
  // held-paper banner), or the machine ("requote", "counter_band"). Only a
  // person's revision approves the number (shared/offer-status.js numberApproved).
  // `promote`: `existing` is a draft becoming its own offer (POST
  // /:id/publish). It is a create in every way the CRM sees — note, tag,
  // "we offered" — that keeps the draft's id, so the house never holds two
  // rows. Otherwise `existing` is a revision of an offer.
  async function createOfferFromRequest({ locationId, client, body = {}, existing = null, revisedBy = "you", promote = false, grokOffer = null }) {
    const revising = Boolean(existing) && !promote;
    const { contactId: bodyContactId, newContact, inputs, settings: settingsOverride } = body || {};
    // Rehab scope of work (internal — saved + noted, never on the letter).
    const scope = Array.isArray(body.scope)
      ? body.scope
          .filter((s) => s && s.label && Number(s.cost) > 0)
          .slice(0, 60)
          .map((s) => ({ label: String(s.label).slice(0, 120), cost: Math.round(Number(s.cost)) }))
      : [];
    // Full form snapshot (comps workspace + rehab state) so editing the
    // offer later restores everything. Over the cap it is trimmed a piece at
    // a time rather than discarded whole — see ghl-broker/offer-snapshot.js
    // for the shedding order and why comps outrank everything in it.
    const fitted = fitSnapshot(body.snapshot);
    const snapshotWarnings = [...fitted.warnings];
    let snapshot = fitted.snapshot;
    // A revision that arrives without a usable snapshot must not wipe the one
    // already on the offer: captured comps are read-and-delete, so that field
    // is the only copy that exists anywhere.
    if (revising && !snapshot && existing.snapshot) {
      snapshot = existing.snapshot;
      snapshotWarnings.push("the workspace didn't fit — kept the comps and rehab state already on the offer");
    }

    // The kind of house (shared/asset-type.js): what you picked in the editor;
    // else a pick already on the offer, which a re-save never undoes; else
    // what Zillow said on this underwrite. Stored, not only derived, because
    // the lean list rows never carry the snapshot it is read from.
    const picked = body.asset ? normalizeAsset({ ...body.asset, by: "you", at: new Date().toISOString() }) : null;
    let asset = picked
      || (existing?.asset?.by === "you" ? normalizeAsset(existing.asset) : null)
      || assetFromSnapshot({ snapshot })
      || normalizeAsset(existing?.asset);

    // 1. Resolve the contact (existing id, or find/create by phone). A revision
    //    keeps the contact it was written for — the route refuses a swap, so
    //    the old agent's fields and tag can't end up pointing at someone
    //    else's offer.
    let contactId = revising ? existing.contactId || "" : bodyContactId || (promote ? existing.contactId || "" : "");
    if (!contactId && newContact?.phone) {
      contactId = await findOrCreateContactByPhone(client, locationId, newContact.phone, newContact.name || "");
    }
    if (!contactId) {
      throw Object.assign(new Error("contactId or newContact.phone required"), { http: 400 });
    }
    const contact = await getContact(client, contactId);

    // 2. Calculate.
    const saved = await store.getOfferSettings(locationId);
    // The luxury lane (shared/lot-finder.js, 2026-11-23): an offer on a homeowner
    // the lot finder texted, or on a house inside one of the pockets, carries
    // the lane whoever made it, so the Luxury page lists every one. The lane
    // only ever goes onto a house (normalizeAsset keeps it for sfr alone).
    if (!asset?.lane && (!asset || asset.type === "sfr")) {
      const info = snapshot?.subjectInfo || {};
      const sub = snapshot?.comps?.result?.subject || snapshot?.subject || {};
      const lane = luxuryLaneFor({ saved, contact, lat: sub.lat, lng: sub.lng, lotSqft: info.lotSqft, yearBuilt: info.yearBuilt });
      if (lane) asset = normalizeAsset({ ...(asset || { type: "sfr", by: "underwrite" }), lane: "luxury", at: new Date().toISOString() });
    }
    // An income or land offer (shared/underwrite-model.js) is priced by its
    // own engine from the deal the editor sent; a house by comps, as always.
    // A revision that names no model — "Re-quote at N", a counter applied
    // from the row — keeps the one the offer was priced by: re-running an
    // income offer through calculateOffers would price it off the asking price.
    const kept = !body.underwrite && revising && underwriteModel(existing) !== "comps"
      ? { model: underwriteModel(existing), deal: existing.calc?.underwrite?.deal }
      : null;
    const uw = body.underwrite || kept;
    const model = underwriteModel({ model: uw?.model });
    // The form's settings (or, on a re-price, the offer's own calc.settings)
    // over today's saved ones, except the API keys: those only ever come
    // from the saved settings (shared/settings-secrets.js, audit DM-7).
    const priceWith = pricingSettings(saved, settingsOverride);
    const calc = model === "comps"
      ? calculateOffers(inputs || {}, priceWith)
      : buildUnderwriteCalc({ model, deal: uw?.deal, inputs: inputs || {}, settings: priceWith });

    // A person's save on a sent offer saves at whatever number they typed,
    // raise or not. The confirm-the-raise block (2026-11-09) held Matt's sends,
    // and he had it taken off 2026-12-17: his number is the number.

    // 3. Render the document, wrap as PDF, store both.
    const created = new Date();
    const validUntil = offerExpiryDate(calc.settings, created);
    const meta = {
      contactName: contactName(contact),
      dateLabel: dateLabel(created),
      validLabel: dateLabel(validUntil),
    };
    const { jpeg, width, height } = await renderDocument(calc, meta, locationId);
    const pdf = jpegToPdf(jpeg, width, height);
    // The id IS the document key (offers/<location>/<id>.pdf), so reusing it is
    // what makes a save overwrite in place rather than mint a parallel file.
    const offerId = existing ? existing.id : crypto.randomUUID();
    // ...but those routes serve `immutable, max-age=31536000`, so a viewer who
    // already opened the old one would keep it for a year. Version every URL a
    // revision regenerates, exactly as the PSA and net sheet already do. One
    // stamp for all of them, so they move together.
    const stamp = Date.now();
    const bust = (url) => (revising && url ? `${url}${url.includes("?") ? "&" : "?"}v=${stamp}` : url);
    const stored = await storeDocuments(offerId, locationId, jpeg, pdf, calc.inputs.address);
    const imageUrl = bust(stored.imageUrl);
    const pdfUrl = bust(stored.pdfUrl);

    // Companion document: Rehab Scope of Work (when a scope was applied).
    let scopePdfUrl = null;
    let scopeWarning = null;
    if (scope.length) {
      try {
        // Photo-review summary + per-item rationale from the form snapshot
        // (rendered as "condition notes" — no tooling references on paper).
        const ai = snapshot?.rehab?.aiResult;
        const assessment = ai && (ai.summary || (ai.notes || []).length || (ai.areas || []).length)
          ? {
              summary: ai.summary || "",
              notes: Array.isArray(ai.notes) ? ai.notes : [],
              areas: Array.isArray(ai.areas) ? ai.areas : [],
            }
          : null;
        scopePdfUrl = bust(await storeScopeDocument({
          offerId, locationId, scope,
          total: calc.inputs.repairs,
          address: calc.inputs.address,
          meta, company: calc.settings.company || {},
          assessment,
        }));
      } catch (e) { scopeWarning = `rehab SOW: ${e.message}`; }
    }

    // Companion document: Comparable Sales Analysis (when comps back the ARV).
    let compsPdfUrl = null;
    let compsWarning = null;
    try {
      const cs = snapshot?.comps;
      const sel = new Set(Array.isArray(cs?.selected) ? cs.selected : []);
      const gr = cs?.grades || {};
      const withCondition = (c) => ({ ...c, condition: gr[c.id]?.condition || null });
      const picked = [
        ...(cs?.result?.comps || []).filter((c) => sel.has(c.id)).map(withCondition),
        // Comps captured from Zillow are ticked the same way pulled ones are
        // and must reach the PDF, or the analysis silently omits the comps
        // the user hand-picked — the ones most likely to carry the ARV.
        ...(Array.isArray(cs?.captured) ? cs.captured : []).filter((c) => sel.has(c.id)).map(withCondition),
        ...(Array.isArray(cs?.manual) ? cs.manual : []).map(withCondition),
      ];
      if (picked.length) {
        compsPdfUrl = bust(await storeCompsDocument({
          offerId, locationId,
          comps: picked,
          arvBasis: String(cs?.arvBasis || ""),
          arvBase: Math.round(Number(cs?.arvBase)) || 0,
          arvAdjustments: (Array.isArray(cs?.adjustments) ? cs.adjustments : [])
            .map((a) => ({ label: String(a?.label || "").slice(0, 60), pct: Number(a?.pct) || 0 }))
            .filter((a) => a.pct !== 0)
            .slice(0, 6),
          subject: cs?.result?.info || null,
          estimate: cs?.result?.estimate || null,
          months: Number(cs?.months) || 0,
          subjectSqft: Number(String(snapshot?.subjectSqft ?? "").replace(/[^\d.]/g, "")) || 0,
          arv: calc.inputs.arv,
          address: calc.inputs.address,
          meta, company: calc.settings.company || {},
        }));
      }
    } catch (e) { compsWarning = `comps PDF: ${e.message}`; }

    // Companion document: Seller Net Comparison (the "no buyer's commission"
    // one-pager, sent separately from the offer letter).
    let netSheetPdfUrl = null;
    let netSheetWarning = null;
    let netSheetFields = null;
    try {
      const net = netComparison(calc.offers.cash.amount, calc.settings);
      if (net) {
        netSheetFields = { sellerAgentPct: net.sellerPct, buyerAgentPct: net.buyerPct };
        netSheetPdfUrl = bust(await storeNetSheetDocument({
          offerId, locationId, net,
          address: calc.inputs.address,
          meta, company: calc.settings.company || {},
        }));
      }
    } catch (e) { netSheetWarning = `net comparison: ${e.message}`; }

    // 4. Persist the offer. Everything this run recomputed, and nothing else —
    //    on a revision the spread below carries the rest of the record across.
    const fresh = {
      contactId,
      contactName: meta.contactName,
      address: calc.inputs.address,
      cashAmount: calc.offers.cash.amount,
      imageUrl,
      pdfUrl,
      scopePdfUrl,
      compsPdfUrl,
      netSheetPdfUrl,
      netSheet: netSheetPdfUrl ? { fields: netSheetFields, generatedAt: created.toISOString() } : null,
      dateLabel: meta.dateLabel,
      validLabel: meta.validLabel,
      scope,
      snapshot,
      // The settings it was priced with are kept, the API keys never
      // (audit DM-7): a document is read by the browser, and a stale key on
      // it is no use to anyone.
      calc: { ...calc, settings: withoutSecrets(calc.settings) },
      // How it was priced: "income", "land" or "lot", absent for comps. On the lean
      // row so the machines that re-price houses can see to leave it alone.
      underwriteModel: model === "comps" ? undefined : model,
      // What the buyer-view checks did to this offer, compact for lean rows
      // (shared/underwrite-checks.js). Read off the raw snapshot so trimming
      // can't erase it; null when the checks didn't run.
      checks: summarizeChecks(body.snapshot) || summarizeChecks(snapshot),
      ...(asset ? { asset } : {}),
      // What this letter names (one set of terms, 2026-10-15), for the offer book.
      terms: termsOnLetter(calc.settings),
    };
    let offer;
    if (revising) {
      // `...existing` first, `...fresh` over it: the lifecycle — status and its
      // history, the send ledger, the deal, the PSA / contract / assignment and
      // their PDFs, the auto-underwrite provenance — is inherited rather than
      // listed, so a field added to an offer next year survives a save without
      // anyone remembering to come back here.
      offer = {
        ...existing,
        ...fresh,
        id: existing.id,
        locationId,
        createdAt: existing.createdAt,
        updatedAt: created.toISOString(),
        // The letter is re-dated, so the printed "valid through" moved. Without
        // this, offerExpiresAt() would keep deriving the old date off createdAt
        // and mark the offer expired while the document says otherwise.
        expiresAt: validUntil.toISOString(),
        // The ARV and the rehab from → to, the size and the year built: what
        // Lessons calibrates the underwriter on when a person moved them
        // (shared/calibration.js, 2026-10-15).
        revisions: reviseLedger(existing, fresh, { ts: created.toISOString(), by: revisedBy, live: Boolean(body.live) }),
      };
      // Only a person's revision approves the number. While a number the app
      // made waits for a person ("Check the price", appNumberUnchecked), a save
      // that left the price, the ARV and the repairs where they were (a letter
      // term, the itemized list removed) is not that person: it doesn't
      // approve. With automatic pricing on, no row waits, so this is as before.
      const keptAppNumber = appNumberUnchecked(existing, saved) && !revisionMovedNumber(offer.revisions.at(-1));
      if (revisedBy === "you" && !keptAppNumber) offer.approved = { amount: Math.round(Number(fresh.cashAmount) || 0), at: created.toISOString(), by: "revise" };
      await store.updateOffer(offer.id, offer);
    } else if (promote) {
      // The draft's own row, now with paper. Its form copy goes: from here
      // the snapshot is what reopening restores. A draft you already gave an
      // outcome by hand keeps it; otherwise it starts at "not sent".
      const { draft: _form, ...rest } = existing;
      const status = existing.status && existing.status !== "draft" ? existing.status : "new";
      offer = {
        ...rest,
        ...fresh,
        id: existing.id,
        locationId,
        createdAt: existing.createdAt,
        updatedAt: created.toISOString(),
        status,
        statusAt: created.toISOString(),
        statusHistory: [...(existing.statusHistory || []), { status, ts: created.toISOString() }],
        // Priced on Grok's numbers by itself: nobody published it, so it carries no approval.
        ...(grokOffer ? { grokOffer: { ...grokOffer, at: created.toISOString() }, autoUnderwrite: { ...existing.autoUnderwrite, held: [], draftOnly: false, skeleton: false, logOnly: false, basis: "grok" } } : {}),
      };
      await store.updateOffer(offer.id, offer);
    } else {
      offer = await store.createOffer({
        id: offerId,
        locationId,
        ...fresh,
        // A generated offer starts its lifecycle at "not sent". Sending it,
        // or recording an outcome by hand, moves it from here.
        status: "new",
        statusHistory: [{ status: "new", ts: created.toISOString() }],
      });
    }

    // 5. Associate with the GHL contact record. Each write is independent;
    //    failures are reported + logged, not fatal (the offer itself is saved).
    const ghl = { fields: false, note: false, tag: false };
    const warnings = [...snapshotWarnings];
    if (scopeWarning) warnings.push(scopeWarning);
    if (compsWarning) warnings.push(compsWarning);
    if (netSheetWarning) warnings.push(netSheetWarning);
    const noteFailure = (step, e) => {
      const detail = e?.data ? `${e.message} :: ${JSON.stringify(e.data).slice(0, 200)}` : e?.message;
      console.error(`offers: GHL attach failed [${step}] contact=${contactId}:`, detail);
      warnings.push(`${step}: ${e.message}`);
    };
    // The contact's fields are named last_offer_* — they describe the agent's
    // most recent offer, not this one. Revising an older offer must not drag
    // them backwards over a newer offer on another property.
    const holdsTheFields = !revising || (await isNewestOfferForContact(locationId, contactId, offer));
    if (!holdsTheFields) {
      warnings.push("contact fields left alone — a newer offer for this agent holds them");
    }
    if (holdsTheFields) {
      try {
        const fieldValues = {
          last_offer_amount: calc.offers.cash.amount,
          last_offer_date: created.toISOString().slice(0, 10),
          last_offer_doc_url: pdfUrl,
          last_offer_image_url: imageUrl,
          zillow_link: zillowUrl(calc.inputs.address),
          offer_app_link: offerAppLink(locationId, contactId),
        };
        const fieldWrites = [];
        for (const f of OFFER_FIELDS) {
          if (!fieldValues[f.key]) continue; // e.g. no address → no Zillow link
          const id = await findOrCreateCustomFieldByKey(client, locationId, f.key, f.name, f.dataType);
          if (id) fieldWrites.push({ id, value: fieldValues[f.key] });
        }
        if (fieldWrites.length) {
          await updateContact(client, contactId, { customFields: fieldWrites });
          ghl.fields = true;
        }
      } catch (e) { noteFailure("custom fields", e); }
    }
    // The note and the tag happen once, at creation. GHL notes are append-only
    // — there is no edit — so re-noting every save would bury the contact under
    // one note per keystroke-session, and the tag is already on them.
    if (revising) {
      ghl.note = existing.ghl?.note ?? false;
      ghl.tag = existing.ghl?.tag ?? false;
    } else {
      try {
        await createContactNote(client, contactId, { body: offerNoteBody(offer) });
        ghl.note = true;
      } catch (e) { noteFailure("note", e); }
      try {
        await addContactTags(client, contactId, [OFFER_TAG]);
        ghl.tag = true;
      } catch (e) { noteFailure("tag", e); }
    }
    // The ledger is what AI enrichment reads to know what we've offered, so a
    // new number belongs in it — but only a new one. Re-saving after moving a
    // comp shouldn't write a line at all.
    //
    // Typing on an offer saves every pause (body.live). The ledger is the
    // agent's history in GHL and the contact timeline, so a sitting writes its
    // first move and then stays quiet; leaving the editor (body.final) writes
    // where you stopped if that isn't the last number written.
    const lastLedgered = Math.round(Number(existing?.historyAmount ?? existing?.cashAmount) || 0);
    const amountMoved = !revising || calc.offers.cash.amount !== (body.live ? lastLedgered : Math.round(Number(existing.cashAmount) || 0));
    const midSitting = revising && body.live && !body.final
      && Date.now() - (Date.parse(existing.liveHistoryAt || "") || 0) < LIVE_SITTING_MS;
    if (calc.offers.cash.amount > 0 && amountMoved && !midSitting) {
      offer.historyAmount = calc.offers.cash.amount;
      if (body.live) offer.liveHistoryAt = created.toISOString();
      await appendDealHistory(client, locationId, contactId, "agent_deal_history",
        historyLine(created.toISOString(), calc.inputs.address,
          revising
            ? `we revised our offer to ${fmtMoney(calc.offers.cash.amount)}`
            : `we offered ${fmtMoney(calc.offers.cash.amount)}`),
        { type: revising ? "offer_revised" : "offer_sent", offerId: offer.id, at: created.toISOString(),
          data: { amount: calc.offers.cash.amount, amountText: fmtMoney(calc.offers.cash.amount) } });
    }

    // A revision re-renders the documents the agent's own page publishes, so
    // that page has to be rebuilt or it prints last week's price above this
    // morning's PDF. Investor rooms are a different contract — frozen until the
    // operator refreshes — but their money still follows, exactly as it does
    // when a deal's terms change.
    const stale = [];
    if (revising) {
      await refreshOfferPages({ store, locationId, offer, settings: calc.settings });
      await syncDealNumbers({ store, offer, settings: calc.settings });
      // Signable paperwork is never regenerated behind the operator's back: a
      // PSA may already be signed. Say which ones no longer match instead.
      for (const [key, label] of [["psa", "purchase & sale agreement"], ["contract", "purchase contract"], ["assignment", "assignment contract"]]) {
        const priced = Number(String(offer[key]?.fields?.price ?? "").replace(/[^\d.]/g, ""));
        if (offer[key] && Number.isFinite(priced) && priced && priced !== offer.cashAmount) stale.push(label);
      }
      if (stale.length) {
        warnings.push(`${stale.join(" and ")} still quote${stale.length > 1 ? "" : "s"} the old price — regenerate from the offer's documents`);
      }
      const rooms = await store.listDatarooms(locationId, { offerId: offer.id }).catch(() => []);
      const frozen = rooms.filter((r) => r?.kind !== "offer" && r?.snapshot?.numbers).length;
      if (frozen) {
        warnings.push(`${frozen} investor dataroom${frozen > 1 ? "s" : ""} still show${frozen > 1 ? "" : "s"} the previous comps and scope — refresh from the Dataroom tab`);
      }
    }

    // Persist the attach outcome on the offer so History can show it.
    offer.ghl = ghl;
    offer.warnings = warnings;
    await store.updateOffer(offer.id, offer).catch(() => {});

    // Creating from a draft consumes the draft.
    const draftId = body.draftId;
    if (draftId) {
      const d = await store.getOffer(draftId).catch(() => null);
      if (d && d.locationId === locationId && d.status === "draft") {
        await store.deleteOffer(draftId).catch(() => {});
        // A held auto-underwrite a person just reviewed and published: the
        // conversation picks up exactly where a clean run would have — send
        // on a clean underwrite, or float our read / our number. The stamp
        // travels so the 24h address dedupe still recognises the house.
        if (d.autoUnderwrite && !revising && offer.contactId) await publishHeld({ locationId, client, offer, held: d, handToBot: true });
      }
    }
    // A draft promoted in place: its run's provenance is already on the row.
    if (promote && existing.autoUnderwrite && offer.contactId && !grokOffer) {
      await publishHeld({ locationId, client, offer, held: existing, handToBot: Boolean(body.handToBot) });
    }

    return {
      ok: true, offer, ghl, warnings,
      ...(revising ? { revised: true, staleDocs: stale } : {}),
      // A live save that left the ledger a number behind: the editor sends
      // final on leave to write where you stopped.
      ...(revising && body.live ? { historyBehind: calc.offers.cash.amount > 0 && amountMoved && midSitting } : {}),
    };
  }

  // A held auto-underwrite a person reviewed and published. The stamp travels
  // so the 24h address dedupe still recognises the house, and publishing is
  // Matt standing behind its number. Handed to the bot, the conversation picks
  // up exactly where a clean run would have — send on a clean underwrite, or
  // float our read / our number. Sent by Matt himself (Send on the draft,
  // 2026-10-23), the bot stays out of it: it would float the number he's
  // about to send.
  async function publishHeld({ locationId, client, offer, held, handToBot }) {
    const at = new Date().toISOString();
    offer.autoUnderwrite = { ...held.autoUnderwrite, publishedAt: at };
    offer.approved = { amount: Math.round(Number(offer.cashAmount) || 0), at, by: "publish" };
    // What the machine read beside what he priced, for Lessons (2026-11-04).
    // Not a revision: those read as negotiation history.
    const from = publishedFromOf({ held, offer, at });
    if (from) offer.publishedFrom = from;
    if (handToBot) offer.handedToBotAt = at;
    await store.updateOffer(offer.id, offer).catch(() => {});
    if (!handToBot) return;
    const fresh = (await store.getOfferSettings(locationId)) || {};
    Promise.resolve(underwriteDeps({ client, locationId, saved: fresh }).onOfferCreated({ offer }))
      .catch((e) => console.error(`published draft ${offer.id} → conversation: ${e.message}`));
  }

  router.post("/", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      res.json(await createOfferFromRequest({ locationId, client, body: req.body || {} }));
    } catch (err) { fail(res, err); }
  });

  // Save an offer in place. Same id, same document URLs, revised numbers — the
  // letter behind the link an agent already has becomes the new one. This is
  // the difference between revising your offer on a property and owning four
  // offers on it.
  //
  // Registered after PUT /settings, so that path still wins; nothing else in
  // this router claims a one-segment PUT.
  router.put("/:id", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const existing = await store.getOffer(req.params.id);
      if (!existing || existing.locationId !== locationId) {
        return res.status(404).json({ error: "offer not found" });
      }
      // A draft has no document and nothing in the CRM to keep level; it stays
      // on its own route, which already saves in place.
      if (existing.status === "draft") {
        return res.status(400).json({ error: "this is still a draft — keep saving it as a draft, or create the offer" });
      }
      const body = req.body || {};
      // Writing this offer for someone else would leave the first agent tagged,
      // noted, and holding fields that point at an offer no longer theirs.
      const wanted = String(body.contactId || "").trim();
      if (wanted && existing.contactId && wanted !== existing.contactId) {
        return res.status(400).json({
          error: `this offer belongs to ${existing.contactName || "another contact"} — use "Save as new offer" to write one for someone else`,
        });
      }
      if (!body.inputs || typeof body.inputs !== "object") {
        return res.status(400).json({ error: "inputs required" });
      }
      // A deal's letter is the contract (2026-11-09): typing on it keeps the
      // figures you typed beside it, and the price stays the contract price.
      // On a deal the contract is the number, so there is no raise to ask about.
      const contract = existing.deal ? Math.round(Number(existing.deal.contractPrice) || Number(existing.cashAmount) || 0) : 0;
      const saveBody = contract > 0 ? { ...body, inputs: { ...body.inputs, priceOverride: contract } } : body;
      let out;
      try {
        out = await createOfferFromRequest({ locationId, client, body: saveBody, existing });
      } catch (e) {
        if (e.needsConfirm) return res.status(409).json({ error: e.message, needsConfirm: e.needsConfirm, from: e.from, to: e.to });
        throw e;
      }
      // The client asks before overwriting a document that already went out;
      // it needs to know there was one.
      out.revisedAfterSend = (existing.sends || []).length > 0;
      res.json(out);
    } catch (err) { fail(res, err); }
  });

  // A draft becomes its own offer: paper, the contact's fields, note and tag,
  // status "not sent" — on the same row, so the house still has one. The
  // editor calls this when you press Send on a draft (then sends), or "Let
  // the bot take it" on a held auto-underwrite ({ handToBot: true }).
  // POST /:id/publish { form, handToBot? } — `form` is the create body.
  router.post("/:id/publish", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const existing = await store.getOffer(req.params.id);
      if (!existing || existing.locationId !== locationId) return res.status(404).json({ error: "offer not found" });
      if (existing.pdfUrl || existing.documents) {
        return res.status(409).json({ error: "this is already an offer", offer: existing });
      }
      const form = req.body?.form || {};
      if (!form.inputs || typeof form.inputs !== "object") return res.status(400).json({ error: "form.inputs required" });
      const wanted = String(form.contactId || "").trim();
      if (wanted && existing.contactId && wanted !== existing.contactId) {
        return res.status(400).json({ error: `this draft is for ${existing.contactName || "another contact"}` });
      }
      res.json(await createOfferFromRequest({
        locationId, client, existing, promote: true,
        body: { ...form, handToBot: Boolean(req.body?.handToBot) },
      }));
    } catch (err) { fail(res, err); }
  });

  /* ---------- list / read / delete ---------- */
  // All active deals for the location (offers with a `deal` object), newest
  // first. MUST stay registered before GET /:id or "deals" is captured as :id.
  router.get("/deals", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const limit = Math.min(500, parseInt(req.query.limit, 10) || 200);
      const deals = await store.listDeals(locationId, { limit });
      // How many buyers each deal actually went to, by the app or by hand
      // (2026-11-23): one grouped read, never deal.blasts[].count, which is
      // what a blast queued (a stopped one included). A failed read leaves
      // the count off rather than saying zero.
      const sends = await store.dealSendCounts?.(locationId, deals.map((o) => o.id)).catch(() => null);
      // The Deals tab needs none of the fat calc/snapshot blobs. The kind of
      // house is read off the snapshot first, for a deal older than the field.
      res.json({ deals: deals.map((o) => {
        const { snapshot, calc, ...rest } = o;
        const asset = assetOf(o);
        const out = asset ? { ...rest, asset } : rest;
        return sends ? { ...out, deal: { ...out.deal, sends: sends[o.id] || { sent: 0, lastAt: null } } } : out;
      }) });
    } catch (err) { fail(res, err); }
  });

  // One-time: offers floated before `floatSentAt` existed (2026-10-13) get it
  // from their sent realm-check drafts, so they read as Sent. A dry run
  // unless `apply: true`; ids and counts only.
  router.post("/backfill/float-sent", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const apply = req.body?.apply === true;
      const drafts = await store.listReplyDrafts(locationId, { limit: 4000 });
      const floats = floatSentIndex(drafts);
      const lean = await store.listOffers(locationId, { limit: 5000, lean: true });
      const todo = lean.filter((o) => o?.id && floats.has(o.id) && !o.floatSentAt);
      let written = 0;
      if (apply) {
        for (const row of todo) {
          const o = await store.getOffer(row.id).catch(() => null);
          if (!o || o.floatSentAt) continue;
          o.floatSentAt = floats.get(o.id);
          await store.updateOffer(o.id, o);
          written++;
        }
      }
      res.json({ ok: true, apply, floated: floats.size, missing: todo.length, written, offerIds: todo.map((o) => o.id).slice(0, 50) });
    } catch (err) { fail(res, err); }
  });

  // Which contacts are homeowners, per location (store.listSellerContactIds):
  // what makes an offer "Direct to seller" (shared/offer-type.js). Kept
  // fifteen minutes and read again on the broker's own read. A read that
  // fails leaves every offer an agent's or a luxury lot, never the table down.
  const SELLER_IDS_MS = 15 * 60000;
  const sellerIdsKept = new Map(); // locationId → { at, ids: Set }
  async function sellerIdsFor(locationId, { fresh = false } = {}) {
    const had = sellerIdsKept.get(locationId);
    if (had && !fresh && Date.now() - had.at < SELLER_IDS_MS) return had.ids;
    try {
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      const ids = new Set(await store.listSellerContactIds(locationId, { tagPatterns: normalizeOfferTypes(saved.offerTypes).sellerTags }));
      sellerIdsKept.set(locationId, { at: Date.now(), ids });
      return ids;
    } catch (e) {
      console.warn(`offers: who is a homeowner could not be read loc=${locationId}: ${scrubMessage(e).slice(0, 160)}`);
      return had?.ids || new Set();
    }
  }

  // The list read behind GET / below: the rows, and the columns asked for.
  const readOfferList = async ({ locationId, client = null, contactId = null, limit, lean, wantActivity = false, wantNext = false }) => {
    // The page asks for its rows and for its rows with the next step at
    // once: one read of the book serves both. The rows are shared, so
    // whoever adds a column to one copies it first.
    // The lean book is kept in memory and patched as offers are written; the
    // whole documents (not lean) are still read each time.
    const rows = contactId
      ? await store.listOffers(locationId, { contactId, limit, lean })
      : lean && limit <= LEAN_BOOK_LIMIT
        ? (await leanBook.rows(locationId)).slice(0, limit)
        : await sharedBookRead(`${locationId}|${limit}|${lean ? 1 : 0}`, () => store.listOffers(locationId, { limit, lean }));
    // Each row's type (Agent, Direct to seller, Luxury), worked out here: it
    // depends on who the contact is, which no offer stores. A copy of each
    // row, so the kept ones stay as read.
    const sellerIds = await sellerIdsFor(locationId);
    let offers = annotateCurrent(rows).map((o) => (o && typeof o === "object" ? { ...o, type: offerTypeOf(o, { sellerIds }) } : o));
    // How warm each agent is, and when each is next followed up: opt-in,
    // because only the history table wants them. One location-wide read
    // of each kind, folded by contact — never a lookup per row. Attached
    // HERE rather than in the lean projection because they are derived
    // per request, not fields on the stored document (toListOffer would
    // strip them anyway). Reads that fail leave a column saying less,
    // never the table down (ghl-broker/offers-list.js).
    if (wantActivity || wantNext) {
      offers = offers.map((o) => (o && typeof o === "object" ? { ...o } : o));
      await attachOfferListColumns({
        store, locationId, offers, activity: wantActivity, next: wantNext, contactId,
        ghlLastMessages: () => ghlLastMessages(client, locationId),
      });
    }
    // The activity flag is what lets that column tell "we didn't ask" (—)
    // apart from "we asked and they've never spoken" (never).
    return { offers, ...(wantActivity ? { activity: true } : {}), ...(wantNext ? { next: true } : {}) };
  };
  const offerListKey = ({ locationId, limit, lean, wantActivity }) => `${locationId}|${limit}|${lean ? 1 : 0}|${wantActivity ? 1 : 0}`;
  // What the Offers page asks for when it opens (messaging-app/src/api.js
  // getOfferBook): the whole lean book with each row's next step. The broker
  // reads it for itself at start and every fifteen minutes (broker.js,
  // offers-list.js warmOfferBooks), so the page's first open after a deploy
  // is handed an answer instead of waiting 15 seconds on this read. GHL is
  // not read for it.
  const PAGE_BOOK = { limit: 2000, lean: true, wantActivity: false, wantNext: true };
  // The kept rows are read whole here each time: whatever the write log
  // missed can't outlive the broker's next read.
  router.warmOfferBook = async ({ locationId }) => {
    await leanBook.reload(locationId);
    await sellerIdsFor(locationId, { fresh: true });
    return offersListCache.warm(offerListKey({ locationId, ...PAGE_BOOK }), () => readOfferList({ locationId, ...PAGE_BOOK }));
  };

  router.get("/", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = String(req.query.contact_id || "") || null;
      // A lean row is ~1KB against ~9KB for the whole document, so the history
      // page can ask for the location's entire book in one call. Full docs keep
      // the cap they always had — that ceiling is why the page silently showed
      // only its newest 100 offers, and nothing should hit it by accident again.
      const lean = req.query.lean === "1" || req.query.lean === "true";
      const limit = Math.min(lean ? 2000 : 200, parseInt(req.query.limit, 10) || 50);
      // Each row says whether it is its house's current offer, and what
      // replaced it when it isn't (shared/current-offer.js). Annotated over
      // the page as read — a house split across a page boundary is rare, and
      // the rows it sees are still told the truth about each other.
      const wantActivity = req.query.activity === "1" || req.query.activity === "true";
      const wantNext = req.query.next === "1" || req.query.next === "true";
      const read = () => readOfferList({ locationId, client, contactId, limit, lean, wantActivity, wantNext });
      // The Offers page's own load (the whole book with each row's next
      // step) is kept a minute per location, and dropped the moment any offer
      // is written: a reload doesn't repeat the location-wide reads on the
      // broker that also takes GHL's webhooks.
      const whole = wantNext && !contactId;
      if (!whole) return res.json(await read());
      const key = offerListKey({ locationId, limit, lean, wantActivity });
      // &stale=ok (the page): the answer that is here, now, flagged when an
      // offer may have been written since (`stale`, with `ageMs`: how long
      // ago it was read. The page reads its rows beside this, and those are
      // never kept) and when a newer one is being read behind it
      // (`refreshing`: ask again shortly). Anyone else waits for a current
      // one, as before.
      if (req.query.stale !== "ok") return res.json(await offersListCache.remember(key, read));
      const { value, stale, refreshing, at } = await offersListCache.latest(key, read);
      res.json(stale ? { ...value, stale: true, ageMs: Math.max(0, Date.now() - at), ...(refreshing ? { refreshing: true } : {}) } : value);
    } catch (err) { fail(res, err); }
  });

  router.get("/:id", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "offer not found" });
      res.json({ offer });
    } catch (err) { fail(res, err); }
  });

  router.delete("/:id", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "offer not found" });
      // A draft deletes on its own say-so. Anything else — an offer with a
      // letter, sends, a deal — only when the caller says it means the offer
      // (?kind=offer, the offer's own "Delete this offer…"). A "Delete this
      // draft…" still on screen after Send made the draft an offer is refused
      // here instead of taking the offer with it (2026-12-16).
      const isDraft = offer.status === "draft" && !offer.pdfUrl && !(offer.sends || []).length && !offer.deal;
      if (!isDraft && req.query.kind !== "offer") {
        return res.status(409).json({ error: "This isn't a draft any more: it's an offer. Delete it from the offer's own menu if you mean to." });
      }
      // Video bytes live in R2, which the store can't reach: clear them here
      // before the rows go, or every deleted deal leaves its walkthrough behind.
      for (const v of await store.listOfferVideos(offer.id)) {
        try {
          if (v.status === "uploading" && v.uploadId) await abortVideoUpload(v.storageKey, v.uploadId);
          else await deleteVideoObject(v.storageKey);
        } catch (e) { console.warn("video bytes not removed:", v.storageKey, e.message); }
      }
      await store.deleteOffer(req.params.id);
      res.json({ ok: true });
    } catch (err) { fail(res, err); }
  });

  /* ---------- purchase & sale contract (text PDF via pdf-lib) ---------- */
  // Body: { fields: { effectiveDate, buyerName, sellerName, address, price,
  //         earnestMoney, inspectionDays, closingDate, titleCompany,
  //         specialProvisions, state, county } }. Renders the location's clause
  //         template (Settings; falls back to the built-in wholesale-friendly
  //         default) merged with these fill-ins, stores the PDF next to the
  //         offer documents, and records the fields on the offer so the form
  //         rehydrates on regeneration. Empty fields print as signable blanks.
  router.post("/:id/contract", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "offer not found" });

      const raw = req.body?.fields || {};
      const str = (k, max = 200) => String(raw[k] ?? "").trim().slice(0, max);
      const money = (k) => {
        const n = Number(String(raw[k] ?? "").replace(/[$,\s]/g, ""));
        return Number.isFinite(n) && n > 0 ? n : 0;
      };
      const fields = {
        effectiveDate: str("effectiveDate"),
        buyerName: str("buyerName"),
        sellerName: str("sellerName"),
        address: str("address"),
        price: money("price"),
        earnestMoney: money("earnestMoney"),
        inspectionDays: Math.max(0, parseInt(raw.inspectionDays, 10) || 0),
        closingDate: str("closingDate"),
        titleCompany: str("titleCompany"),
        specialProvisions: str("specialProvisions", 4000),
        state: str("state"),
        county: str("county"),
      };

      const settings = effectiveSettings(await store.getOfferSettings(locationId));
      const clauses = Array.isArray(settings.contractTemplate) && settings.contractTemplate.length
        ? settings.contractTemplate
        : DEFAULT_CONTRACT_CLAUSES;

      const values = {
        effective_date: dateText(fields.effectiveDate),
        buyer_name: fields.buyerName,
        seller_name: fields.sellerName,
        address: fields.address,
        price: fields.price ? fmtMoney(fields.price) : "",
        price_words: fields.price ? moneyInWords(fields.price) : "",
        earnest_money: fields.earnestMoney ? fmtMoney(fields.earnestMoney) : "",
        inspection_days: fields.inspectionDays ? String(fields.inspectionDays) : "",
        closing_date: dateText(fields.closingDate),
        title_company: fields.titleCompany,
        special_provisions: fields.specialProvisions,
        state: fields.state,
        county: fields.county,
      };

      const pdf = await renderContractPdf({
        clauses,
        values,
        meta: { buyerName: fields.buyerName, sellerName: fields.sellerName },
      });

      let url;
      if (r2Enabled) {
        url = await uploadAsset(`offers/${locationId}/${offer.id}-contract.pdf`, pdf, "application/pdf", {
          localDir: uploadDir,
          localBaseUrl: `${publicBaseUrl}/uploads`,
          contentDisposition: `inline; filename="${docFilename(offer.address, "CONTRACT", "pdf")}"`,
        });
      } else {
        await store.saveOfferDoc(offer.id, "contractpdf", pdf, "application/pdf");
        url = `${publicBaseUrl}/api/offers/${offer.id}/contract.pdf`;
      }
      // The doc routes serve immutable/long-cache; version the URL so a
      // regenerated contract isn't hidden behind the old cached copy.
      url += `${url.includes("?") ? "&" : "?"}v=${Date.now()}`;

      offer.contract = { fields, generatedAt: new Date().toISOString() };
      offer.contractPdfUrl = url;
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, offer });
    } catch (err) { fail(res, err); }
  });

  /* ---------- purchase & sale agreement (the "official offer") ---------- */
  // Body: { fields: { mode, effectiveDate, buyerEntity, buyerEntityState,
  //         sellerName, address, apn, legalDescription, county, price,
  //         earnestMoney, feasibilityDays, closingDays, closingDate,
  //         backstopDate, titleCompany, titleOfficer, titlePhone, lenderName,
  //         approvalDeadline, counterDays, offerExpires, offerExpiresTime,
  //         additionalTerms } }
  //
  // This is the document that answers "that's just an LOI, not a real offer".
  // It renders the Washington PSA package from shared/wa-psa-template.js —
  // Offer Summary cover, 22 numbered sections, Addendum A, plus Addendum B and
  // approval-keyed timelines on a short sale — with the standing exhibits from
  // Settings merged on the end. Blanks print as fill-in lines, so a
  // half-filled agreement is still printable and signable.
  //
  // Deliberately separate from POST /:id/contract: that one is the generic
  // multi-state clause template the operator edits in Settings. This one is
  // authored, locked text whose section numbers are cross-referenced inside the
  // document itself.
  router.post("/:id/psa", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "offer not found" });

      const raw = req.body?.fields || {};
      const str = (k, max = 200) => String(raw[k] ?? "").trim().slice(0, max);
      const money = (k) => {
        const n = Number(String(raw[k] ?? "").replace(/[$,\s]/g, ""));
        return Number.isFinite(n) && n > 0 ? n : 0;
      };
      const days = (k, fallback) => {
        const n = parseInt(raw[k], 10);
        return Number.isFinite(n) && n > 0 ? Math.min(n, 365) : fallback;
      };

      const settings = effectiveSettings(await store.getOfferSettings(locationId));
      const psaDefaults = settings.psa;
      const company = settings.company || {};

      const mode = PSA_MODES.includes(raw.mode) ? raw.mode : "standard";
      // What the letter told them (2026-11-09): the earnest money and the
      // inspection days the offer was made with, then our write-up terms
      // ($1,000 after the inspection), before the PSA settings' own defaults.
      const prefill = psaTermsPrefill({ offer, terms: writtenTerms(settings) });
      const fields = {
        mode,
        effectiveDate: str("effectiveDate"),
        buyerEntity: str("buyerEntity") || psaDefaults.buyerEntity,
        buyerEntityState: str("buyerEntityState") || psaDefaults.buyerEntityState,
        sellerName: str("sellerName"),
        address: str("address") || offer.address || "",
        apn: str("apn", 40),
        legalDescription: str("legalDescription", 2000),
        county: str("county", 60),
        price: money("price") || Math.round(Number(offer.cashAmount) || 0),
        earnestMoney: money("earnestMoney") || prefill.earnestMoney || Number(settings.earnestMoney) || 0,
        earnestDue: normalizePsaEarnestDue(raw.earnestDue) || prefill.earnestDue,
        feasibilityDays: days("feasibilityDays", prefill.feasibilityDays || psaDefaults.feasibilityDays),
        closingDays: days("closingDays", psaDefaults.closingDays),
        closingDate: str("closingDate"),
        backstopDate: str("backstopDate"),
        titleCompany: str("titleCompany") || psaDefaults.titleCompany,
        titleOfficer: str("titleOfficer") || psaDefaults.titleOfficer,
        titlePhone: str("titlePhone", 40) || psaDefaults.titlePhone,
        lenderName: str("lenderName") || psaDefaults.lenderName,
        approvalDeadline: str("approvalDeadline"),
        counterDays: days("counterDays", psaDefaults.counterDays),
        offerExpires: str("offerExpires"),
        offerExpiresTime: str("offerExpiresTime", 20),
        additionalTerms: str("additionalTerms", 4000),
      };

      // "August 24, 2026 at 5:00 PM" — one string, because § 22 and the summary
      // row both print the whole expiry and neither wants to reassemble it.
      const expiresLabel = [dateText(fields.offerExpires), fields.offerExpiresTime]
        .filter(Boolean).join(" at ");

      const values = {
        effective_date: dateText(fields.effectiveDate),
        buyer_entity: fields.buyerEntity,
        buyer_state: fields.buyerEntityState,
        seller_name: fields.sellerName,
        address: fields.address,
        apn: fields.apn,
        legal_description: fields.legalDescription,
        county: fields.county,
        price: fields.price ? fmtMoney(fields.price) : "",
        price_words: fields.price ? moneyInWords(fields.price) : "",
        earnest_money: fields.earnestMoney ? fmtMoney(fields.earnestMoney) : "",
        earnest_due: PSA_EARNEST_DUE[fields.earnestDue],
        feasibility_days: String(fields.feasibilityDays),
        closing_days: String(fields.closingDays),
        closing_date: dateText(fields.closingDate),
        backstop_date: dateText(fields.backstopDate),
        title_company: fields.titleCompany,
        title_officer: fields.titleOfficer,
        title_phone: fields.titlePhone,
        lender_name: fields.lenderName,
        approval_deadline: dateText(fields.approvalDeadline),
        counter_days: String(fields.counterDays),
        offer_expires: expiresLabel,
        signer_name: company.signer || "",
        signer_email: company.email || "",
        signer_phone: company.phone || "",
      };

      const exhibits = await loadPsaExhibits(psaDefaults, mode);

      // Pre-applied buyer signature, when the operator has opted in. Dated to
      // the agreement's own effective date rather than "now", so the signature
      // and the document can't disagree about when it was signed.
      const signName = psaDefaults.signatureName || company.signer || "";
      const signature = psaDefaults.autoSign && signName
        ? {
            name: signName,
            date: values.effective_date || dateLabel(),
            capacity: psaDefaults.signatureCapacity || "",
          }
        : null;

      const pdf = await renderPsaPdf({
        mode, values, company, exhibits, signature,
        address: fields.address,
        additionalTerms: fields.additionalTerms,
      });

      let url;
      if (r2Enabled) {
        url = await uploadAsset(`offers/${locationId}/${offer.id}-psa.pdf`, pdf, "application/pdf", {
          localDir: uploadDir,
          localBaseUrl: `${publicBaseUrl}/uploads`,
          contentDisposition: `inline; filename="${docFilename(offer.address, "PURCHASE AGREEMENT", "pdf")}"`,
        });
      } else {
        await store.saveOfferDoc(offer.id, "psapdf", pdf, "application/pdf");
        url = `${publicBaseUrl}/api/offers/${offer.id}/psa.pdf`;
      }
      // The doc routes serve immutable/long-cache; version the URL so a
      // regenerated agreement isn't hidden behind the old cached copy.
      url += `${url.includes("?") ? "&" : "?"}v=${Date.now()}`;

      offer.psa = { fields, generatedAt: new Date().toISOString() };
      offer.psaPdfUrl = url;
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, offer });
    } catch (err) { fail(res, err); }
  });

  // The standing exhibits, fetched fresh at render time so replacing the file
  // in Settings updates every agreement generated afterwards. A fetch failure
  // drops that exhibit rather than failing the offer — and because the renderer
  // numbers exhibits from what it is actually handed, the summary and § 21 stay
  // consistent with what's in the envelope.
  //
  // The proof-of-funds letter only rides along when there's a lender named to
  // attribute it to, which is also the only case the summary row cites it.
  async function loadPsaExhibits(psaDefaults, mode) {
    const wanted = [
      { kind: "emdCheck", url: psaDefaults.emdCheckUrl, title: "Copy of earnest money check payable to the Closing Agent" },
      { kind: "proofOfFunds", url: psaDefaults.proofOfFundsUrl, title: "Proof of funds letter" },
    ].filter((e) => String(e.url || "").trim());

    const loaded = await Promise.all(wanted.map(async (e) => {
      try {
        // `original`, not the JPEG rendering: a thumbnail of a PDF exhibit
        // would be a picture of its first page.
        const { bytes, contentType } = await fetchRemoteImage(driveDirectUrl(e.url, { original: true }), { allowPdf: true, maxBytes: 8 * 1024 * 1024 });
        return { kind: e.kind, title: e.title, bytes, contentType };
      } catch {
        return null;
      }
    }));
    return loaded.filter(Boolean);
  }

  /* ---------- assignment of contract (dispositions — the end buyer) ---------- */
  // Body: { fields: { effectiveDate, assignorName, assignorCompany,
  //         assigneeName, assigneeCompany, address, totalPrice, deposit,
  //         depositDueDate, closingDate } }. Same machinery as the purchase
  //         contract but with the assignment clause template and an
  //         Assignee/Assignor document shell. This document goes to the END
  //         BUYER — it is deliberately NOT part of the /send doc set, which
  //         only ever texts/emails the seller-side contact.
  /**
   * generateAssignment({ locationId, offer, fields }) → offer
   * The assignment PDF, from the route or from a buyer committing.
   */
  async function generateAssignment({ locationId, offer, fields: fieldsIn = {} }) {
      const raw = fieldsIn || {};
      const str = (k, max = 200) => String(raw[k] ?? "").trim().slice(0, max);
      const money = (k) => {
        const n = Number(String(raw[k] ?? "").replace(/[$,\s]/g, ""));
        return Number.isFinite(n) && n > 0 ? n : 0;
      };
      const fields = {
        effectiveDate: str("effectiveDate"),
        assignorName: str("assignorName"),
        assignorCompany: str("assignorCompany"),
        assigneeName: str("assigneeName"),
        assigneeCompany: str("assigneeCompany"),
        address: str("address"),
        totalPrice: money("totalPrice"),
        deposit: money("deposit"),
        depositDueDate: str("depositDueDate"),
        closingDate: str("closingDate"),
      };

      const settings = effectiveSettings(await store.getOfferSettings(locationId));
      const clauses = Array.isArray(settings.assignmentTemplate) && settings.assignmentTemplate.length
        ? settings.assignmentTemplate
        : DEFAULT_ASSIGNMENT_CLAUSES;

      const values = {
        effective_date: dateText(fields.effectiveDate),
        assignor_name: fields.assignorName,
        assignor_company: fields.assignorCompany,
        assignee_name: fields.assigneeName,
        assignee_company: fields.assigneeCompany,
        address: fields.address,
        total_price: fields.totalPrice ? fmtMoney(fields.totalPrice) : "",
        total_price_words: fields.totalPrice ? moneyInWords(fields.totalPrice) : "",
        deposit: fields.deposit ? fmtMoney(fields.deposit) : "",
        deposit_due_date: dateText(fields.depositDueDate),
        closing_date: dateText(fields.closingDate),
      };

      const blank = (n) => "_".repeat(n);
      const pdf = await renderContractPdf({
        clauses,
        values,
        layout: {
          title: "ASSIGNMENT OF CONTRACT AGREEMENT",
          preamble: ASSIGNMENT_PREAMBLE,
          tokens: ASSIGNMENT_TOKENS,
          specificRows: [
            ["Date of Agreement", values.effective_date || blank(18)],
            ["Assignor / Seller", values.assignor_name || blank(30)],
            ["Assignee / Buyer", values.assignee_name || blank(30)],
            ["Property Address", values.address || blank(40)],
            ["Total Purchase Price", values.total_price ? `${values.total_price} (includes Assignor's assignment fee)` : blank(14)],
            ["Deposit", values.deposit || blank(12)],
            ["Deposit Due", values.deposit_due_date ? `On or before ${values.deposit_due_date}` : `On or before ${blank(18)}`],
            ["Closing Date", values.closing_date ? `On or before ${values.closing_date}` : `On or before ${blank(18)}`],
          ],
          // Assignee signs first, matching the standard assignment form order.
          signatures: [
            { role: "ASSIGNEE / BUYER", name: fields.assigneeName, company: fields.assigneeCompany },
            { role: "ASSIGNOR / SELLER", name: fields.assignorName, company: fields.assignorCompany },
          ],
          initialsLabels: ["Assignor's Initials", "Assignee's Initials"],
        },
      });

      let url;
      if (r2Enabled) {
        url = await uploadAsset(`offers/${locationId}/${offer.id}-assignment.pdf`, pdf, "application/pdf", {
          localDir: uploadDir,
          localBaseUrl: `${publicBaseUrl}/uploads`,
          contentDisposition: `inline; filename="${docFilename(offer.address, "ASSIGNMENT", "pdf")}"`,
        });
      } else {
        await store.saveOfferDoc(offer.id, "assignmentpdf", pdf, "application/pdf");
        url = `${publicBaseUrl}/api/offers/${offer.id}/assignment.pdf`;
      }
      url += `${url.includes("?") ? "&" : "?"}v=${Date.now()}`;

      offer.assignment = { fields, generatedAt: new Date().toISOString() };
      offer.assignmentPdfUrl = url;
      await store.updateOffer(offer.id, offer);
      return offer;
  }

  // "Draft the assignment when a buyer commits" (dispoAutopilot.paperworkOnCommit):
  // an assignment PDF drafted from the deal and the buyer, to review — never
  // sent. Called by every commit path: the conversation's (setInvestorStatus)
  // and the Deals modal's (PATCH /:id/deal/investors/:contactId). Mutates
  // `offer` (the PDF link and deal.paperwork); the caller saves it. Never throws.
  async function draftAssignmentOnCommit({ locationId, offer, inv, ts }) {
    try {
      const fresh = (await store.getOfferSettings(locationId)) || {};
      if (!normalizeDispoAutopilot(fresh.dispoAutopilot).paperworkOnCommit) return false;
      // An assignment someone made by hand (no paperwork record), or one
      // already drafted for this buyer, is kept as it is.
      if (offer.assignment?.generatedAt && (!offer.deal?.paperwork || offer.deal.paperwork.for === inv.contactId)) return false;
      const settings = effectiveSettings(fresh);
      await generateAssignment({ locationId, offer, fields: {
        effectiveDate: ts.slice(0, 10), assignorName: settings.company?.signer || "", assignorCompany: settings.company?.name || "",
        assigneeName: inv.name || "", assigneeCompany: "", address: offer.address || "",
        // A price the investor band agreed with this buyer is the price on their paper.
        totalPrice: Number(inv.agreedPrice?.amount) || ((Number(offer.deal.contractPrice) || 0) + (Number(offer.deal.assignmentFee) || 0)),
        deposit: Number(settings.earnestMoney) || 0, depositDueDate: "", closingDate: offer.deal.closingDate || "",
      } });
      offer.deal.paperwork = { assignmentDraftedAt: ts, for: inv.contactId };
      return true;
    } catch (e) { console.error(`assignment on commit failed for ${offer.id}: ${e?.message}`); return false; }
  }

  router.post("/:id/assignment", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "offer not found" });
      await generateAssignment({ locationId, offer, fields: req.body?.fields || {} });
      res.json({ ok: true, offer });
    } catch (err) { fail(res, err); }
  });

  /* ---------- seller net comparison one-pager ---------- */
  // (Re)render the Seller Net Comparison for an offer. Body (optional):
  // { fields: { sellerAgentPct, buyerAgentPct } } — defaults come from the
  // location settings; the fields used are saved on the offer for prefill.
  router.post("/:id/netsheet", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) {
        return res.status(404).json({ error: "offer not found" });
      }
      const settings = effectiveSettings(await store.getOfferSettings(locationId));
      const pct = (v, fallback) => {
        const n = Number(String(v ?? "").replace(/[%\s]/g, ""));
        return Number.isFinite(n) && n >= 0 && n < 100 ? n : fallback;
      };
      const fields = {
        sellerAgentPct: pct(req.body?.fields?.sellerAgentPct, settings.sellerAgentPct),
        buyerAgentPct: pct(req.body?.fields?.buyerAgentPct, settings.buyerAgentPct),
      };
      const net = netComparison(offer.cashAmount, fields);
      if (!net) {
        return res.status(400).json({ error: "offer has no positive amount to compare (or commissions ≥ 100%)" });
      }
      const meta = { dateLabel: dateLabel() };
      let url = await storeNetSheetDocument({
        offerId: offer.id, locationId, net,
        address: offer.address,
        meta, company: settings.company || {},
      });
      url += `?v=${Date.now()}`; // doc routes serve immutable — cache-bust regenerations
      offer.netSheet = { fields, generatedAt: new Date().toISOString() };
      offer.netSheetPdfUrl = url;
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, offer });
    } catch (err) { fail(res, err); }
  });

  /* ---------- active deals (offers under signed contract) ---------- */
  // A deal is an offer whose doc carries a `deal` object: stage + terms on the
  // acquisitions side (the agent contact already on the offer) plus the
  // disposition investors (existing GHL contacts) evaluating the property.

  const dealStr = (v, max = 200) => String(v ?? "").trim().slice(0, max);
  // "15k", "$740K", "4.18M" read as dollars (shared/money.js); they used to
  // read as nothing and wipe the fee (2026-11-09).
  const dealMoney = (v) => {
    const n = parseMoney(v);
    return n != null && n > 0 ? n : null;
  };
  // A contract price this far from our own number, or under this, is asked
  // about before it's saved: buyers are priced off it the minute it lands.
  const CONTRACT_FAR_PCT = 30;
  const CONTRACT_MIN = 10000;
  /**
   * dealMoneyEdit(deal, offer, body) → { set: { contractPrice?, assignmentFee? } } | { http, error }
   *
   * The two money fields of a PATCH, read before anything is touched. A
   * value that doesn't read as dollars is a 400, never a null. An empty box
   * doesn't clear a stored figure unless `clear: true` says so. A contract
   * price under 10k, or more than 30% off our number, is a 409 until
   * `confirm: true`. A figure sent back unchanged asks nothing.
   */
  function dealMoneyEdit(deal, offer, b = {}) {
    const set = {};
    const LABEL = { contractPrice: "contract price", assignmentFee: "assignment fee" };
    for (const key of ["contractPrice", "assignmentFee"]) {
      if (b[key] === undefined) continue;
      const raw = b[key];
      // A 0 reads fine and means none, the same as an emptied box.
      const empty = raw === null || String(raw).trim() === "" || parseMoney(raw) === 0;
      const n = empty ? null : dealMoney(raw);
      if (!empty && n == null) return { http: 400, error: `couldn't read "${String(raw).slice(0, 40)}" as a ${LABEL[key]}: type it like 450000 or 450k` };
      if (n == null) {
        if (deal[key] != null && b.clear !== true) return { http: 400, error: `that would clear the ${LABEL[key]} buyers are priced on: type a number, or clear it on purpose` };
        set[key] = null;
        continue;
      }
      if (key === "contractPrice" && n !== Number(deal.contractPrice) && b.confirm !== true) {
        const ours = Number(offer.cashAmount) || 0;
        const off = ours > 0 ? Math.abs(n - ours) / ours * 100 : 0;
        if (n < CONTRACT_MIN || off > CONTRACT_FAR_PCT) {
          return { http: 409, error: `a contract price of ${fmtMoney(n)} is ${n < CONTRACT_MIN ? "under $10,000" : `${Math.round(off)}% off our ${fmtMoney(ours)}`}: save it anyway?`, confirm: true };
        }
      }
      set[key] = n;
    }
    return { set };
  }

  // Shared loader: offer must exist, belong to the location, and (unless
  // promoting) already be a deal. Writes the error response itself.
  async function loadDealOffer(req, res, { requireDeal = true } = {}) {
    const { locationId, client } = resolveLocation(req);
    const offer = await store.getOffer(req.params.id);
    if (!offer || offer.locationId !== locationId) {
      res.status(404).json({ error: "offer not found" });
      return null;
    }
    if (requireDeal && !offer.deal) {
      res.status(404).json({ error: "offer is not a deal" });
      return null;
    }
    return { locationId, client, offer };
  }

  // Best-effort: append one dated line to a contact's deal-history ledger
  // (agent_deal_history / investor_deal_history) so the CRM stays current
  // even when the contact never messages (the sweep would skip them). Reads
  // the current value, merges, and writes back; never throws — the ledger is
  // a convenience mirror, not critical state.
  // `ev` names what the line means — { type, offerId, dealId, source, data } —
  // so the record gets a typed event rather than a parse of its own words.
  // The GHL write below is exactly what it was; the record is a bystander.
  async function appendDealHistory(client, locationId, contactId, fieldKey, line, ev = {}) {
    if (!contactId || !line) return;
    const party = fieldKey === "agent_deal_history" ? "agent" : "investor";
    try {
      const parsed = parseHistoryLine(line);
      if (parsed) {
        const inferred = ledgerEventType(parsed.event, party);
        await recordEvent({
          store, locationId, contactId, party,
          type: ev.type || inferred.type,
          at: parsed.date ? line.slice(0, 10) === parsed.date && /T/.test(String(ev.at || "")) ? ev.at : `${parsed.date}T12:00:00.000Z` : new Date().toISOString(),
          address: parsed.address === "unknown property" ? "" : parsed.address,
          offerId: ev.offerId || null, dealId: ev.dealId || null,
          source: ev.source || "offer", ref: ev.ref || ev.offerId || null,
          data: { ...inferred.data, ...(ev.data || {}), phrase: parsed.event, ...(parsed.note ? { note: parsed.note } : {}) },
        });
      }
    } catch (e) { console.error(`offers: deal history record failed contact=${contactId}:`, e?.message); }
    try {
      const type = party;
      const def = enrichFieldDefs(type).find((f) => f.key === fieldKey);
      const id = await findOrCreateCustomFieldByKey(client, locationId, fieldKey, def.name, def.dataType);
      if (!id) return;
      const contact = await getContact(client, contactId);
      const idKeyMap = await customFieldIdKeyMap(client, locationId);
      const current = contactCustomRecord(contact, idKeyMap)[fieldKey] || "";
      const merged = mergeHistory(current, [line]);
      if (merged && merged !== String(current).trim()) {
        await updateContact(client, contactId, { customFields: [{ id, value: merged }] });
      }
    } catch (e) {
      console.error(`offers: deal history append failed contact=${contactId}:`, e?.message);
    }
  }

  // Best-effort: keep the INVESTOR_DEAL_TAG GHL tag in sync for one contact.
  // The tag means "linked as a disposition investor on at least one live deal"
  // (under_contract / buyer_found / assigned), so GHL contact filters can
  // include or exclude investors who are currently working a property. The
  // membership check spans ALL the location's deals — a contact on two deals
  // keeps the tag until the last one closes or unlinks. Never throws.
  async function syncInvestorDealTag(client, locationId, contactId) {
    if (!contactId) return;
    try {
      const onLiveDeal = (await store.listDeals(locationId)).some((o) =>
        LIVE_DEAL_STAGES.has(o.deal?.stage) &&
        (o.deal?.investors || []).some((i) => i.contactId === contactId));
      if (onLiveDeal) await addContactTags(client, contactId, [INVESTOR_DEAL_TAG]);
      else await removeContactTags(client, contactId, [INVESTOR_DEAL_TAG]);
    } catch (e) {
      console.error(`offers: investor deal tag sync failed contact=${contactId}:`, e?.message);
    }
  }

  /* ---------- offer lifecycle status ---------- */
  // An offer's outcome: not sent → sent → countered / no response / passed
  // (they did) / we_passed (we did) / accepted. See shared/offer-status.js for why "expired" is derived rather
  // than stored, and why "accepted" is the promote action under another name.

  // Write a status onto the offer doc and append to its ledger. Mirrors the
  // deal's stage/stageHistory pair — the current value is what the UI reads,
  // the history is what the KPI math trusts.
  //
  // `extra.amount` is the number the other side named — their counter. It goes
  // on the ledger row AND is hoisted to offer.counter, because "what did they
  // come back with" is a question the auto-accept band and the funnel report
  // both ask, and walking a ledger for it (or worse, regexing the note) is not
  // an answer. The note text is unchanged: it is what the operator reads on
  // the row, and forking it would fork history for no gain.
  //
  // `extra.passReason` is why we passed (WE_PASS_REASONS), for "we_passed"
  // only. It belongs to this pass: any other status, or a pass with no
  // reason, clears an older one so the bot never gives a stale why.
  function recordStatus(offer, status, note = "", ts = new Date().toISOString(), extra = {}) {
    const amount = Math.max(0, Math.round(Number(extra.amount) || 0));
    const reason = status === "we_passed" ? normalizeWePassReason(extra.passReason) : null;
    offer.status = status;
    offer.statusAt = ts;
    offer.statusNote = note;
    if (reason) offer.passReason = { code: reason, at: ts, by: extra.source || "operator" };
    else delete offer.passReason;
    offer.statusHistory = [...(offer.statusHistory || []), { status, ts, ...(note ? { note } : {}), ...(amount ? { amount } : {}), ...(reason ? { reason } : {}) }];
    if (status === "countered" && amount) {
      offer.counter = { amount, at: ts, source: extra.source || "operator" };
    }
    return offer;
  }

  // Best-effort: reconcile the agent's offer-outcome tag in GHL.
  //
  // The awkward part: tags live on the CONTACT, but statuses live on OFFERS,
  // and one agent can have a dozen offers. So this deliberately ignores the
  // offer you just touched and recomputes across ALL of that contact's offers,
  // applying the tag for their most advanced status (STATUS_RANK). An agent
  // with one passed offer and one live one is not a "passed" agent — tagging
  // them from the last row you happened to click would quietly drop them out
  // of your follow-up workflows. Same recompute-and-reconcile shape as
  // syncInvestorDealTag. Never throws.
  async function syncAgentOfferTag(client, locationId, contactId) {
    if (!contactId) return;
    try {
      // Current offers only: a superseded row's status (a July "countered")
      // is not where this agent stands.
      const offers = currentOffers(await store.listOffers(locationId, { contactId, limit: 200 }));
      let best = null;
      for (const o of offers) {
        if (o.status === "draft") continue; // not an offer yet
        const s = effectiveStatus(o);
        if (best === null || (STATUS_RANK[s] ?? -1) > (STATUS_RANK[best] ?? -1)) best = s;
      }
      const want = best ? OFFER_STATUS_TAGS[best] : null;
      const stale = ALL_STATUS_TAGS.filter((t) => t !== want);
      if (want) await addContactTags(client, contactId, [want]);
      await removeContactTags(client, contactId, stale);
    } catch (e) {
      console.error(`offers: agent offer tag sync failed contact=${contactId}:`, e?.message);
    }
    // Every status write that reconciles the tag moves the card too.
    followCard({ client, locationId, contactId });
  }

  // The agent's GHL card follows their offers (Matt's diagram, 2026-10-13;
  // tier-check.js syncAgentCard, only with ghlStages "on"). Not awaited: GHL
  // never holds up a click. The 15-minute tick (syncChangedCards) catches the
  // writes that don't come through here.
  function followCard({ client, locationId, contactId }) {
    if (!contactId || !client) return;
    syncAgentCard({ client, locationId, contactId, store })
      .then((r) => { if (r?.error) console.error(`offers: card follow failed loc=${locationId} contact=${contactId}: ${r.error}`); })
      .catch(() => {});
  }

  // Promote an offer to an active deal. Shared by POST /:id/deal and by
  // setting the status to "accepted", so there is exactly one code path that
  // can record an acceptance. Throws with .http for the caller to surface.
  // The dispo router's own match + blast, handed in by the broker once both
  // routers exist (router.setDispoDeps). Absent in tests: promotion just
  // promotes.
  let dispoDeps = null;
  router.setDispoDeps = (d) => { dispoDeps = d; };

  const PROMOTE_BLAST_GRACE_MS = 10 * 60 * 1000;
  // Blast on promote. Fire-and-forget after the deal is minted: everyone who
  // buys where it is (bought in its city, or told us its city, zip or region),
  // best fit first, whatever their tier and with no cap, as staggered drafts
  // (Matt, 2026-10-21: no waves). Any failure is a warning on the deal, never
  // a failed promote.
  async function autoBlastOnPromote({ locationId, client, offer }) {
    try {
      const saved = (await store.getOfferSettings(locationId)) || {};
      const da = normalizeDispoAutopilot(saved.dispoAutopilot);
      // The walkthrough window, asked for the moment the deal exists — the
      // blast below invites buyers to it once the agent answers. Its own
      // switch, off unless Matt turns it on.
      if (da.showings.askAgentOnPromote && !offer.deal?.showing?.agentAsk?.at) {
        await queueShowingAsk({ locationId, offer, saved, send: true })
          .catch((e) => console.error(`showing ask on promote failed for ${offer.id}: ${e?.message}`));
      }
      // The buyer package, built before any wave so the blast's link has
      // somewhere to go. Its own switch, off unless Matt turns it on.
      if (da.dataroomOnPromote) {
        const rooms = await store.listDatarooms(locationId, { offerId: offer.id, limit: 10 }).catch(() => null);
        if (rooms && !rooms.some(isDealRoom)) {
          await buildDataroomForOffer({ locationId, offer })
            .catch((e) => console.error(`dataroom on promote failed for ${offer.id}: ${e?.message}`));
        }
      }
      if (!da.autoBlastOnPromote || !dispoDeps) return;
      const m = await dispoDeps.matchForDeal(locationId, offer, { exclude: "blasted" });
      // Each pick carries how to reach them (a text, or an email with no phone).
      const picked = m.results || [];
      const where = m.target?.asset?.type === "manufactured" ? "who buy mobile homes" : goesToBuilders(m.target?.asset) ? "who build" : "who buy in the area";
      if (!picked.length) { console.log(`auto-blast: no buyers fit ${offer.address} (nobody ${where} is left)`); return; }
      // The deal is minted before its fee is typed in (7034 S K St went out
      // at the default 30k fee four seconds after promote). The first text
      // waits a few minutes; each is priced off the deal as it sends.
      const r = await dispoDeps.blastFromApp({ locationId, client, offer, investors: picked, saved, wave: 1, startAfterMs: PROMOTE_BLAST_GRACE_MS });
      console.log(`auto-blast on promote: ${offer.address} → ${picked.length} buyers ${where} (${r.scheduled ? "scheduled" : `drafts: ${r.reason}`})`);
      await createContactNote(client, offer.contactId, { body: `Sent ${offer.address} to the ${picked.length} buyer${picked.length === 1 ? "" : "s"} ${where}${r.scheduled ? "" : " (queued as drafts)"}.` }).catch(() => {});
      // One line to #dispositions while Stop still holds all of it
      // (2026-11-09): how many, when, to whom, at what price, and what looks
      // wrong. No delay is added: the texts go when Matt's 10/21 rule says.
      // Keyed on the first text this queue made: a Resume that queues the
      // first wave of a deal stopped before it went says so again.
      await postDispoLine({ store, locationId, saved, key: `promote:${offer.id}:${(r.rows || []).find((x) => x.draftId)?.draftId || offer.deal?.createdAt || ""}`,
        text: promoteHeadsUp({ ...headsUpDeal(offer, where), rows: r.rows, scheduled: r.scheduled, reason: r.reason || "", price: r.price }) });
    } catch (e) { console.error(`auto-blast on promote failed for ${offer.id}: ${e?.message}`); }
  }

  // What the heads-up says about the deal itself: its contract, its fee and
  // whose fee it is, and whether anyone has said what kind of house it is
  // (4334's builders were picked off a deal with no kind set).
  const headsUpDeal = (offer, where) => ({
    address: offer.address, where: where === "who buy in the area" ? whoBuyIn(offer.address) : where,
    contractPrice: offer.deal?.contractPrice, assignmentFee: offer.deal?.assignmentFee, feeSource: offer.deal?.assignmentFeeSource || "",
    kindSet: Boolean(assetOf(offer)),
  });
  const whoBuyIn = (address) => {
    const city = String(address || "").split(",").map((p) => p.trim())[1] || "";
    return city ? `who buy in ${city}` : "who buy in the area";
  };

  /**
   * repickOnKindChange({ locationId, client, offer, before }) → { dismissed, queued, drafted }
   *
   * The kind of house changed on a deal whose first texts are still queued
   * (2026-11-09: a deal set to land after promote still went to the flippers
   * it was first picked for). The buyers it was queued to are picked again
   * for the new kind: a first text to one who no longer fits is pulled back,
   * one who still fits is stamped with the new kind, and, while none of the
   * deal's texts has gone yet, new fits are queued on the schedule the
   * promote set. Only ever narrows what was queued before adding the new
   * fits; the send-time check in sendReplyDraft holds any it missed.
   */
  async function repickOnKindChange({ locationId, client, offer, before }) {
    const out = { dismissed: 0, queued: 0, drafted: 0 };
    if (!offer?.deal || !dispoDeps?.matchForDeal) return out;
    const was = assetOf(before)?.type || "", now = assetOf(offer)?.type || "";
    if (was === now) return out;
    const open = await store.listReplyDrafts(locationId, { status: ["draft", "scheduled"], limit: 5000 }).catch(() => null);
    const mine = (open || []).filter((d) => d?.party === "investor" && d.outbound?.kind === "blast_open" && d.outbound.offerId === offer.id
      && !d.outbound.asked && !d.outbound.presell && !String(d.inbound || "").trim());
    if (!mine.length) return out;
    const fitting = (await dispoDeps.matchForDeal(locationId, offer, { exclude: "none" })).results || [];
    const fits = new Set(fitting.map((x) => x.contactId));
    const kind = (assetLabel(assetOf(offer)) || "not set").toLowerCase();
    const stamp = assetOf(offer)?.type || "";
    const ts = new Date().toISOString();
    const times = mine.map((d) => Date.parse(d.sendAt || "")).filter(Number.isFinite);
    for (const d of mine) {
      if (fits.has(d.contactId)) {
        await store.updateReplyDraft(d.id, { ...d, outbound: { ...d.outbound, assetType: stamp }, updatedAt: ts });
        continue;
      }
      await store.updateReplyDraft(d.id, { ...d, status: "dismissed", sendAt: null, sendingAt: null, dismissedAt: ts, updatedAt: ts,
        flags: [...(d.flags || []), `the kind of house changed to ${kind} and they don't buy it — not sent`] });
      await removeContactTags(client, d.contactId, [RA_TAGS.draft]).catch(() => {});
      out.dismissed++;
    }
    // Said on #dispositions whenever it moved anything, not only when it
    // added buyers: 40 texts pulled back with no builder to take their place
    // is the line Matt most needs.
    const street = String(offer.address || "").split(",")[0].trim();
    const say = async (firstNew = null) => {
      if (!out.dismissed && !out.queued && !out.drafted) return;
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      const added = out.queued + out.drafted;
      await postDispoLine({ store, locationId, saved, key: `repick:${offer.id}:${ts}`,
        text: `:arrows_counterclockwise: *${street}* is ${kind} now: ${out.dismissed} queued text${out.dismissed === 1 ? "" : "s"} pulled back from buyers who don't buy it, ${added} new buyer${added === 1 ? "" : "s"} queued${firstNew ? ` from ${whenText(firstNew)}` : ""}.` });
    };
    // New fits only before the first text has left: after that, the deal is
    // out there and the button or the morning catch-up picks who's next.
    const since = offer.deal.createdAt || new Date(Date.now() - 30 * 86400000).toISOString();
    const events = await store.listContactEventsSince(locationId, since, { types: DEAL_SENT_TYPES, limit: 20000 }).catch(() => null);
    if (!events || events.some((e) => e?.type === "blast_sent" && e.offerId === offer.id)) { await say(); return out; }
    const fresh = ((await dispoDeps.matchForDeal(locationId, offer, { exclude: "blasted" })).results || []);
    // A buyer an earlier re-pick pulled back who fits again (a kind set by
    // mistake and set back) goes back on: the deal's send list still names
    // them, so the pick above would leave them out for good.
    const drafts = await store.listReplyDrafts(locationId, { status: ["dismissed", "sent", "sending", "scheduled", "draft"], since: offer.deal.createdAt || null, limit: 5000 }).catch(() => []);
    const back = repickedOut(drafts, offer);
    const had = sentTo(offer, events);
    const picked = new Set(fresh.map((x) => x.contactId));
    const again = fitting.filter((x) => back.has(x.contactId) && !had.has(x.contactId) && !picked.has(x.contactId));
    const investors = [...fresh, ...again];
    if (!investors.length) { await say(); return out; }
    const first = times.length ? Math.min(...times) : Date.now() + PROMOTE_BLAST_GRACE_MS;
    const r = await dispoDeps.blastFromApp({ locationId, client, offer, investors, wave: 1, startAfterMs: Math.max(0, first - Date.now()) });
    out.queued = r.queued || 0;
    out.drafted = r.drafted || 0;
    await say((r.rows || []).map((x) => Date.parse(x.sendAt || "")).filter(Number.isFinite).sort((a, b) => a - b)[0]);
    return out;
  }

  // The buyers whose first text of this deal a re-pick pulled back and
  // nothing has replaced: their newest one for it is that dismissal, and
  // none went.
  const REPICK_PULLED = /^the kind of house changed to .+ and they don't buy it — not sent$/;
  function repickedOut(drafts = [], offer = {}) {
    const newest = new Map(), went = new Set();
    for (const d of drafts || []) {
      if (d?.party !== "investor" || d.outbound?.kind !== "blast_open" || d.outbound.offerId !== offer.id || !d.contactId) continue;
      if (d.status === "sent" || d.status === "sending") went.add(d.contactId);
      const prev = newest.get(d.contactId);
      if (!prev || String(d.createdAt || "") >= String(prev.createdAt || "")) newest.set(d.contactId, d);
    }
    const out = new Set();
    for (const [contactId, d] of newest) {
      if (went.has(contactId) || d.status !== "dismissed") continue;
      if ((d.flags || []).some((f) => REPICK_PULLED.test(String(f)))) out.add(contactId);
    }
    return out;
  }

  async function promoteToDeal({ locationId, client, offer, body = {}, now = Date.now() }) {
    if (offer.status === "draft") {
      throw Object.assign(new Error("drafts can't be promoted — create the offer first"), { http: 400 });
    }
    if (offer.deal) throw Object.assign(new Error("already a deal"), { http: 409, offer });

    const settings = effectiveSettings(await store.getOfferSettings(locationId));
    const ts = new Date(now).toISOString();
    const contractPrice = dealMoney(body.contractPrice)
      ?? dealMoney(offer.contract?.fields?.price)
      ?? dealMoney(offer.cashAmount);
    const assignmentFee = dealMoney(body.assignmentFee) ?? dealMoney(settings.wholesaleFee);
    // Whose fee it is: one you typed, or the setting's default filled in
    // (4334 130th Pl SE went to buyers at the default 30k on 11/09). The
    // promote heads-up says so; a fee typed on the deal later is yours.
    const assignmentFeeSource = dealMoney(body.assignmentFee) != null ? "you" : "setting";
    // The dates off the paper (shared/deal-checklist.js promoteDates): what
    // you typed, then the PSA we wrote, the generic contract, the letter's
    // terms and our standard write-up terms, counted in Pacific days. Before
    // 2026-11-09 this read the generic contract only and counted from the
    // server's UTC day, so a promote after about 5pm Pacific ended the
    // inspection a day late.
    const dates = promoteDates({ offer, terms: writtenTerms(settings), body, now });
    offer.deal = {
      stage: "under_contract",
      createdAt: ts,
      updatedAt: ts,
      stageHistory: [{ stage: "under_contract", ts }],
      contractPrice,
      assignmentFee,
      assignmentFeeSource,
      closingDate: dates.closingDate,
      inspectionDate: dates.inspectionDate,
      ...(dates.earnestMoney ? { earnestMoney: dates.earnestMoney } : {}),
      earnestDue: dates.earnestDue,
      datesFrom: dates.from,
      notes: "",
      fellThroughReason: "",
      fellThroughCode: "",
      investors: [],
      ghl: { tag: false, note: false },
      // What has to happen before closing (shared/deal-checklist.js), written
      // down now so a later change to the template never rewrites this deal.
      // Earnest money due after the inspection is chased from the inspection.
      // Under contract means both sides signed, so "Purchase & sale signed"
      // starts ticked: left open it read overdue the next day on every deal
      // (2026-12-10 audit, UX10-F6). Untick it on the deal if it isn't.
      checklist: tickById(checklistForTerms(null, { earnestDue: dates.earnestDue }), "psa_signed", now),
    };
    // Under contract IS the accepted state — keep the two from disagreeing.
    recordStatus(offer, "accepted", "", ts);

    // Mark the agent contact in GHL — best-effort, never fails the promote.
    const warnings = [];
    // The buyer ceiling at the moment we contracted: what a flipper's 70%
    // rule says the house is worth to them, against what we are about to ask.
    // Recorded so the post-mortem can't be argued with later, and surfaced as
    // a warning — never a block; the operator may know something the rule
    // doesn't.
    try {
      const ceiling = buyerCeiling({ offer, settings, fee: assignmentFee });
      offer.deal.ceilingAtPromote = ceiling;
      const asking = (contractPrice || 0) + (assignmentFee || 0);
      if (ceiling.computable && asking > ceiling.noFee) {
        warnings.push(`buyer ceiling: contract + fee is ${fmtMoney(asking)}, ${fmtMoney(asking - ceiling.noFee)} over the ${ceiling.pct}% line (${fmtMoney(ceiling.noFee)}) — buyers have passed on every deal that sat here`);
      }
    } catch { /* the readout is a courtesy */ }
    // What nobody looked at before the signature (shared/pre-contract.js),
    // kept on the deal and said as a warning — never a block.
    try {
      const videos = (await store.listOfferVideos?.(offer.id).catch(() => [])) || [];
      const thread = await agentThreadFor(locationId, offer, client);
      const checks = preContractChecks({ offer, settings, videos, price: contractPrice, fee: assignmentFee, thread });
      offer.deal.preContractAtPromote = preContractRecord(checks);
      const open = openChecks(checks);
      if (open.length) warnings.push(`before signing, not checked: ${open.map((c) => `${c.label.toLowerCase()} (${c.detail})`).join("; ")}`);
    } catch { /* the readout is a courtesy */ }
    // The buyers it was pre-sold to (POST /api/dispo/presell): the ones you
    // sent it to are on the deal as evaluating; a pre-sell text nobody sent
    // stands down so the first send can give them the deal itself.
    if (offer.presell?.contactIds?.length) {
      try {
        for (const contactId of [...new Set(offer.presell.contactIds)].slice(0, 20)) {
          const mine = (await store.listReplyDrafts(locationId, { contactId, limit: 20 }).catch(() => []))
            .filter((d) => d?.outbound?.presell && d.outbound.offerId === offer.id);
          const sent = mine.find((d) => d.status === "sent");
          if (sent && !offer.deal.investors.some((i) => i.contactId === contactId)) {
            offer.deal.investors.push({ contactId, name: sent.contactName || contactId, status: "evaluating", addedAt: ts, updatedAt: ts, source: "presell" });
          }
          for (const d of mine.filter((x) => x.status === "draft" || x.status === "scheduled")) {
            await store.updateReplyDraft(d.id, { ...d, status: "superseded", sendAt: null, updatedAt: ts,
              flags: [...(d.flags || []), "it went under contract — the deal text replaces the pre-sell"] }).catch(() => {});
          }
        }
      } catch (e) { warnings.push(`pre-sell buyers: ${e.message}`); }
    }
    const noteFailure = (step, e) => {
      console.error(`offers: deal attach failed [${step}] contact=${offer.contactId}:`, e?.message);
      warnings.push(`${step}: ${e.message}`);
    };
    if (offer.contactId) {
      try {
        await addContactTags(client, offer.contactId, [DEAL_TAG]);
        offer.deal.ghl.tag = true;
      } catch (e) { noteFailure("deal tag", e); }
      try {
        await createContactNote(client, offer.contactId, {
          body: `UNDER CONTRACT — ${offer.address || "property"} (${dateLabel()})` +
            (contractPrice ? `\nContract price: ${fmtMoney(contractPrice)}` : "") +
            `\nTracked in the offer app (Deals tab).`,
        });
        offer.deal.ghl.note = true;
      } catch (e) { noteFailure("deal note", e); }
    }
    if (warnings.length) offer.warnings = [...(offer.warnings || []), ...warnings];
    await appendDealHistory(client, locationId, offer.contactId, "agent_deal_history",
      historyLine(ts, offer.address, "under contract"), { type: "deal_promoted", offerId: offer.id, dealId: offer.id, source: "deal", at: ts });

    await store.updateOffer(offer.id, offer);
    autoBlastOnPromote({ locationId, client, offer }).catch(() => {});
    // Any investor room already built from this offer now quotes the deal's
    // assignment contract rather than the bare cash offer.
    await syncDealNumbers({ store, offer, settings });
    // The agent is no longer "countered"/"passed" once they're under contract.
    await syncAgentOfferTag(client, locationId, offer.contactId);
    return { offer, warnings };
  }
  // For the tests: promote at a given moment (the dates count in Pacific days).
  router.promoteToDeal = promoteToDeal;

  // Record an offer outcome. Body: { status, note? }. Picking "accepted" runs
  // the promote path so an acceptance can only ever be recorded one way.
  // The editor's scratch space for an offer that already exists. Autosave lands
  // here so that touching comps or rehab on an open offer can't mint a stray
  // draft row beside it — the bug that left three rows on one property.
  //
  // It writes the workspace and nothing else: no calculation, no documents, no
  // CRM. That is what makes it safe on a debounce, on tab-hide and on unmount,
  // and it means an offer's money can only ever move on a deliberate save.
  router.patch("/:id/workspace", async (req, res) => {
    try {
      const ctx = await loadOwnOffer(req, res);
      if (!ctx) return;
      const { offer } = ctx;
      if (offer.status === "draft") {
        return res.status(400).json({ error: "drafts autosave through POST /api/offers/draft" });
      }
      const fitted = fitSnapshot(req.body?.snapshot);
      if (!fitted.snapshot) return res.status(400).json({ error: "snapshot required" });
      offer.snapshot = fitted.snapshot;
      offer.workspaceAt = new Date().toISOString();
      offer.updatedAt = offer.workspaceAt;
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, savedAt: offer.workspaceAt, warnings: fitted.warnings });
    } catch (err) { fail(res, err); }
  });

  router.patch("/:id/status", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const status = dealStr(req.body?.status, 40);
      if (!SETTABLE_STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${SETTABLE_STATUSES.join(", ")}` });
      }
      // A draft can be closed out or marked sent by hand (a held underwrite
      // you answered yourself, a house you're walking from); it can't be
      // accepted — a deal needs the offer's documents.
      if (offer.status === "draft" && status === "accepted") {
        return res.status(400).json({ error: "create the offer first — a draft can't be tracked as a deal" });
      }
      const note = dealStr(req.body?.note, 200);
      // Why we passed: one of WE_PASS_REASONS, only with "we_passed".
      const passReason = status === "we_passed" ? normalizeWePassReason(req.body?.reason) : null;
      if (req.body?.reason && status === "we_passed" && !passReason) {
        return res.status(400).json({ error: `reason must be one of: ${WE_PASS_REASONS.map((r) => r.code).join(", ")}` });
      }
      // Already ours to pass on: a new reason is a correction, not a second
      // pass — no ledger row, no texts stopped again, no history line.
      if (passReason && offer.status === "we_passed" && !offer.deal) {
        offer.passReason = { code: passReason, at: new Date().toISOString(), by: "operator" };
        // A pass note not sent yet is written again with the new reason.
        const rewrite = ["due", "drafted"].includes(offer.passNote?.status);
        if (rewrite) offer.passNote = { ...offer.passNote, status: "due", markedAt: offer.passReason.at };
        await store.updateOffer(offer.id, offer);
        if (rewrite) await kickPassNote(req, locationId, client, offer.contactId);
        return res.json({ ok: true, offer, stoppedDrafts: 0 });
      }

      if (status === "accepted") {
        // Already a deal: nothing to promote, and the status is already right.
        if (offer.deal) return res.json({ ok: true, offer, warnings: [] });
        const r = await promoteToDeal({ locationId, client, offer, body: req.body || {} });
        return res.json({ ok: true, promoted: true, ...r });
      }

      // When it happened, if not now: a status fixed after the fact keeps its
      // real day, because the follow-up ladders count from it (a July pass
      // re-marked today would otherwise start its check-ins from today). A
      // day before the offer existed, or one in the future, is a typo.
      let ts = new Date().toISOString();
      if (req.body?.at != null) {
        const t = Date.parse(String(req.body.at));
        const born = Date.parse(offer.createdAt || "") || 0;
        if (!Number.isFinite(t) || t > Date.now() + 60000 || t < born - 86400000) {
          return res.status(400).json({ error: "at must be a date between the offer's creation and now" });
        }
        ts = new Date(t).toISOString();
      }
      // Their number, when the status is their counter: the band reads it.
      // Typed the way a person types it ("345k", shared/money.js); one that
      // doesn't read is refused rather than dropped (2026-11-09: a counter
      // marked by hand had no number, so no call row and no hold clock).
      const typedAmount = req.body?.amount;
      const parsedAmount = typedAmount == null || String(typedAmount).trim() === "" ? 0 : parseMoney(typedAmount);
      if (status === "countered" && parsedAmount == null) {
        return res.status(400).json({ error: `couldn't read "${String(typedAmount).slice(0, 40)}" as their number: type it like 430000 or 430k` });
      }
      const amount = status === "countered" ? Math.max(0, Math.round(parsedAmount || 0)) : 0;
      // A house nothing went out on, marked "We passed: <reason>": the bot
      // tells them (shared/pass-note.js). Read before the status changes.
      const notePass = wantsPassNote({ before: { ...offer }, status, reason: passReason });
      const stopped = await applyOperatorStatus({ locationId, client, offer, status, note, ts, amount, passReason });
      if (notePass) {
        offer.passNote = { status: "due", markedAt: new Date().toISOString() };
        await store.updateOffer(offer.id, offer);
      }
      const card = PASSING_STATUSES.has(status) ? await cardHeldAfterPass(locationId, offer.contactId) : null;
      const passNote = notePass ? await kickPassNote(req, locationId, client, offer.contactId) : null;
      res.json({ ok: true, offer, stoppedDrafts: stopped.length, ...(card ? { card } : {}), ...(passNote ? { passNote } : {}) });
    } catch (err) { fail(res, err); }
  });

  // The pass note for this agent's marked houses (pass-note.js): started now,
  // sent ten minutes from the last mark unless a person texts first. What it
  // did comes back to the menu: "the bot tells them at 3:42", or why not.
  async function kickPassNote(req, locationId, client, contactId) {
    try {
      const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
      const r = await startPassNote({ client, locationId, saved, store, contactId, sendsEnabled: CARD_SENDS_ENABLED,
        startProactive, deps: conversationDeps({ client, locationId, saved }) });
      if (r.skipped) console.log(`pass note not started loc=${locationId} contact=${contactId}: ${r.skipped}`);
      return r.started ? { started: true, houses: r.houses } : { skipped: r.skipped };
    } catch (e) {
      console.error(`pass note failed loc=${locationId} contact=${contactId}: ${String(e?.message || e).slice(0, 160)}`);
      return { skipped: "couldn't start the note" };
    }
  }

  // A pass that leaves the agent's GHL card where it is: which house holds
  // it (shared/ghl-stages.js cardHeldBy), so the pass doesn't look broken.
  // Read from the book, not GHL: the card itself moves in the background.
  const PASSING_STATUSES = new Set(["passed", "we_passed", "unavailable", "no_response"]);
  async function cardHeldAfterPass(locationId, contactId) {
    if (!contactId) return null;
    const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
    const cfg = normalizeGhlStages(saved.ghlStages);
    if (cfg.mode !== "on") return null;
    const [offers, events] = await Promise.all([
      store.listOffers(locationId, { contactId, limit: 100, lean: true }).catch(() => []),
      // A house they raised in the conversation holds Tier 1 with no row behind it.
      store.listContactEvents?.(locationId, contactId, { types: [...HOUSE_EVENT_TYPES, ...OUR_TEXT_EVENT_TYPES], limit: 300 }).catch(() => []) || [],
    ]);
    const raised = raisedHouses({ events, offers, staleDays: cfg.staleTier1Days });
    return cardHeldBy({ offers, raised, staleDays: cfg.staleTier1Days });
  }

  // A status a person set: the route above, and a person's own words
  // (passOnOurNo). Returns the machine texts it stopped.
  async function applyOperatorStatus({ locationId, client, offer, status, note = "", ts = new Date().toISOString(), amount = 0, passReason = null }) {
    recordStatus(offer, status, note, ts, { ...(amount ? { amount } : {}), ...(passReason ? { passReason } : {}), source: "operator" });
    await store.updateOffer(offer.id, offer);

    // Best-effort CRM mirror: the ledger line keeps AI enrichment from
    // pitching an agent who already said no; the tag lets workflows branch.
    // The GHL line says why we passed, when he said.
    const why = WE_PASS_REASON[offer.passReason?.code]?.label || "";
    await appendDealHistory(client, locationId, offer.contactId, "agent_deal_history",
      historyLine(ts, offer.address, STATUS_HISTORY_PHRASE[status] || status.replace(/_/g, " "), [why && `why: ${why.toLowerCase()}`, note].filter(Boolean).join("; ")),
      { type: `offer_${status}`, offerId: offer.id, source: "operator", at: ts });
    await syncAgentOfferTag(client, locationId, offer.contactId);
    // What we owed them on this house is settled by the outcome.
    if (PROMISE_SETTLING_STATUSES.has(status)) {
      await settlePromise({ store, locationId, contactId: offer.contactId, address: offer.address, offerId: offer.id, by: `offer_${status}` }).catch(() => {});
    }
    // Our own pass ends the chasing, and so does a house that's gone:
    // whatever the machine had queued about it is dismissed. Their pass
    // keeps its check-in ladder.
    return status === "we_passed" || status === "unavailable"
      ? await stopMachineTextsForOffer({ client, store, locationId, offer }).catch(() => [])
      : [];
  }

  // The live offer a person's "no" is about: a counter above our number on
  // this contact's current offers, the most recently countered first.
  // The counter must still be on the table: their number above ours (or a
  // countered row with no number — "come closer to where they are"), no
  // agreement, not flagged hot, and no older than this before the text.
  const OUR_NO_COUNTER_DAYS = 21;
  function counteredAboveUs(offers, beforeMs = Infinity, { maxAgeDays = OUR_NO_COUNTER_DAYS } = {}) {
    const at = (o) => Date.parse(o?.counter?.at || o?.statusAt || "") || 0;
    const onTable = (o) => {
      const theirs = Number(o?.counter?.amount) || 0;
      return theirs > 0 ? theirs > Number(o?.cashAmount) : effectiveStatus(o) === "countered";
    };
    const recent = (o) => !Number.isFinite(beforeMs) || beforeMs - at(o) <= maxAgeDays * 86400000;
    return currentOffers(offers || [])
      .filter((o) => o && !o.deal && OPEN_STATUSES.has(effectiveStatus(o)) && onTable(o) && !priceAgreed(o) && !isHot(o)
        && at(o) <= beforeMs && recent(o))
      .sort((a, b) => at(b) - at(a));
  }
  // The house a text names, by its number: "on 3831 Bagley" names 3831.
  const housesNamed = (text) => [...String(text || "").matchAll(/\b(\d{3,6})\s+(?:[NSEW]{1,2}\.?\s+)?[A-Za-z]/g)].map((m) => m[1]);

  /**
   * passOnOurNo({ locationId, client, contactId, text, at, via }) → { offerId, address, phrase } | null
   *
   * Matt, 2026-10-04: "we should mark as we passed and move on". A text a
   * PERSON sent (typed in GHL, the app's composer, or a draft they edited
   * and sent) that says we won't meet their number moves the house they
   * countered on to we_passed, through the same path the status menu takes.
   * The bot's own texts never come here; an inbound reply still never sets
   * we_passed. The note carries the matched words only.
   */
  async function passOnOurNo({ locationId, client, contactId, text, at = new Date().toISOString(), via = "", channel = "sms" }) {
    // A text only: an email carries the thread quoted under it.
    if (channel !== "sms") return null;
    const phrase = weDecline(text);
    const walk = weWalkAway(text);
    // "It's probably not our lane": the bot's pass words, typed by a person.
    const ours = ourReplyPasses(text);
    if ((!phrase && !walk && !ours) || !contactId) return null;
    const offers = await store.listOffers(locationId, { contactId, limit: 50 }).catch(() => []);
    const said = walk?.phrase || phrase || "not for us";
    // No row to pass: the house they raised is closed instead.
    const orRaised = async (r) => r || closeRaised({ locationId, contactId, offers, text, at, phrase: said, via });
    if (!phrase) return orRaised(walk ? await passUnsent({ locationId, client, offers, text, walk, at, via }) : null);
    const live = counteredAboveUs(offers, (Date.parse(at) || Date.now()) + 60000);
    // The house it's about: the one it names, or the only counter on the table.
    const named = housesNamed(text);
    const offer = named.length
      ? live.find((o) => named.includes(String(o.address || "").trim().split(/\s+/)[0])) || null
      : live.length === 1 ? live[0] : null;
    if (!offer) return orRaised(walk ? await passUnsent({ locationId, client, offers, text, walk, at, via }) : null);
    const full = await store.getOffer(offer.id).catch(() => null);
    if (!full) return null;
    await applyOperatorStatus({ locationId, client, offer: full, status: "we_passed", ts: at,
      note: `you texted "${phrase}"${via ? ` (${via})` : ""}` });
    return { offerId: full.id, address: full.address, phrase };
  }
  router.passOnOurNo = passOnOurNo;

  // A house nothing went out on (a draft, or a priced row never sent or
  // floated), made in the last month: what a person's "not for us" passes.
  const WALK_DAYS = 30;
  const STREET_SUFFIX = /^(?:st|street|ave|avenue|rd|road|dr|drive|ct|court|ln|lane|pl|place|way|blvd|loop|lp|hwy|cir|circle|ter|terrace|pkwy|[nsew]{1,2})$/i;
  function unsentHouses(offers, atMs) {
    return (offers || []).filter((o) => {
      if (!o?.address || o.deal || o.supersededBy) return false;
      const s = effectiveStatus(o);
      if (!(s === "draft" || (s === "new" && !(o.sends || []).length && !o.floatSentAt))) return false;
      const made = Date.parse(o.createdAt || "") || 0;
      return made <= atMs + 60000 && atMs - made <= WALK_DAYS * 86400000;
    });
  }
  // Which of them the text means: the ones it names (number or street name),
  // the only one, or all of them when it says "these", "both" or "them".
  function walkTargets(unsent, text) {
    const named = housesNamed(text);
    if (named.length) return unsent.filter((o) => named.includes(String(o.address || "").trim().split(/\s+/)[0]));
    const words = (o) => String(o.address || "").split(",")[0].split(/\s+/).filter((w) => /^[a-z]{3,}$/i.test(w) && !STREET_SUFFIX.test(w));
    const byStreet = unsent.filter((o) => words(o).some((w) => new RegExp(`\\b${w}\\b`, "i").test(text)));
    if (byStreet.length) return byStreet;
    if (unsent.length === 1) return unsent;
    return /\b(?:these|those|both|them|all of them)\b/i.test(text) ? unsent : [];
  }
  /**
   * passUnsent({ ..., walk }) → { offerId, address, phrase, passed } | null
   *
   * 2026-10-22: Matt's "a little too rural for flips" and "too nice for us"
   * left the drafts open, and the houses came back to him to price. His no
   * passes them with his reason. No pass note: he told them himself.
   */
  async function passUnsent({ locationId, client, offers, text, walk, at, via }) {
    const said = walk || { phrase: weDecline(text), reason: null };
    const targets = walkTargets(unsentHouses(offers, Date.parse(at) || Date.now()), text);
    const passed = [];
    for (const o of targets) {
      const full = await store.getOffer(o.id).catch(() => null);
      // The full row, checked again: a lean read leaves out what was sent.
      if (!full || !unsentHouses([full], Date.parse(at) || Date.now()).length) continue;
      await applyOperatorStatus({ locationId, client, offer: full, status: "we_passed", ts: at, passReason: said.reason,
        note: `you texted "${said.phrase}"${via ? ` (${via})` : ""}` });
      passed.push({ offerId: full.id, address: full.address });
    }
    return passed.length ? { ...passed[0], phrase: said.phrase, passed } : null;
  }
  /**
   * closeRaised({ ..., phrase }) → { address, phrase, closed } | null
   *
   * Lindsey O., 2026-10-22: she gave the address of a house she'd called
   * mostly turnkey, Matt texted "this one's too turkey for us", and with no
   * row of ours to pass, the house she raised (shared/ghl-stages.js
   * raisedHouses) held her card in Tier 1. His no closes it, the way the
   * bot's pass does. Which house: the one the text names, the only one open,
   * or all of them for "these"/"both" (walkTargets). Never one raised after
   * the text.
   */
  async function closeRaised({ locationId, contactId, offers, text, at, phrase, via }) {
    const atMs = Date.parse(at) || Date.now();
    const events = (await store.listContactEvents?.(locationId, contactId, { types: [...HOUSE_EVENT_TYPES, ...OUR_TEXT_EVENT_TYPES], limit: 300 }).catch(() => [])) || [];
    const open = raisedHouses({ events, offers, now: atMs }).filter((h) => h.open && Date.parse(h.at) <= atMs + 60000);
    const targets = walkTargets(open, text);
    if (!targets.length) return null;
    for (const h of targets) {
      // A millisecond after the raise at the least: the bot can file it after the text went.
      await recordEvent({ store, locationId, contactId, party: "agent", type: "house_closed", at: new Date(Math.max(atMs, Date.parse(h.at) + 1)).toISOString(),
        address: h.address, source: "operator", dedupeKey: `house_closed:${contactId}:${addressKey(h.address)}:you:${atMs}`,
        data: { why: "you passed on it", phrase, ...(via ? { via } : {}) } });
    }
    return { address: targets[0].address, phrase, closed: targets.map((h) => h.address) };
  }
  // Everything a text you typed yourself can move: a promise of a number
  // opened or kept (promise-sweep.js notePromiseInHandText), then our no.
  async function onHandText({ locationId, contactId, text, at, channel = "sms", ...rest }) {
    await notePromiseInHandText({ store, locationId, contactId, text, at, channel }).catch(() => null);
    return passOnOurNo({ locationId, contactId, text, at, channel, ...rest });
  }
  router.onHandText = onHandText;
  // The Tier 1 list's Pass / Kick out (routes/dashboard.js → tier-one.js)
  // records the outcome the same way the status menu does.
  router.applyOperatorStatus = applyOperatorStatus;

  // The one-time look back: houses still countered above our number where a
  // person's text since the counter already said no, and houses nothing went
  // out on that a person's text already passed on ("too rural for us",
  // 2026-10-22). Body: { dryRun = true }.
  // Reads each thread once; the bot's own auto-sent texts and workflows are
  // never taken as a person's no.
  router.post("/passes/our-no", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const dryRun = req.body?.dryRun !== false;
      const { searchConversations, listConversationMessages } = await import("../ghl.js");
      const all = await store.listOffers(locationId, { limit: 2000, lean: true });
      const byContact = new Map();
      for (const o of all) if (o?.contactId) { if (!byContact.has(o.contactId)) byContact.set(o.contactId, []); byContact.get(o.contactId).push(o); }
      const found = [];
      for (const [contactId, list] of byContact) {
        const onTable = counteredAboveUs(list);
        const unsent = unsentHouses(list, Date.now());
        // One counter on the table (or it's not clear which house), or a house nothing went out on.
        if (onTable.length !== 1 && !unsent.length) continue;
        const offer = onTable.length === 1 ? onTable[0] : null;
        const since = offer ? Date.parse(offer.counter?.at || offer.statusAt || "") || 0
          : Math.min(...unsent.map((o) => Date.parse(o.createdAt || "") || 0));
        const bot = (await store.listReplyDrafts(locationId, { contactId, status: "sent", limit: 50 }).catch(() => []))
          .filter((d) => d.autoSent).map((d) => String(d.sentText || d.reply || "").trim().toLowerCase().slice(0, 60)).filter(Boolean);
        const { conversations } = await searchConversations(client, locationId, { contactId, limit: 2 }).catch(() => ({ conversations: [] }));
        let hit = null;
        for (const c of conversations.slice(0, 1)) {
          const { messages } = await listConversationMessages(client, c.id, { limit: 50 }).catch(() => ({ messages: [] }));
          for (const m of [...messages].reverse()) {
            const at = Date.parse(m.dateAdded || "") || 0;
            if (at < since || String(m.direction || "").toLowerCase() !== "outbound" || String(m.source || "").toLowerCase() === "workflow") continue;
            const body = String(m.body || "");
            if (bot.some((b) => body.trim().toLowerCase().startsWith(b))) continue;
            if (!/SMS/i.test(String(m.messageType || m.type || ""))) continue;   // texts only
            const via = m.userId ? "typed in GHL" : "sent from the app";
            if (!offer) {
              const walk = weWalkAway(body);
              const targets = walk ? walkTargets(unsentHouses(list, at), body) : [];
              if (targets.length) { hit = { at: new Date(at).toISOString(), phrase: walk.phrase, via, walk, body, targets }; break; }
              continue;
            }
            const named = housesNamed(body);
            if (named.length && !named.includes(String(offer.address || "").trim().split(/\s+/)[0])) continue;
            if (at - since > OUR_NO_COUNTER_DAYS * 86400000) continue;
            const phrase = weDecline(body);
            if (phrase) { hit = { at: new Date(at).toISOString(), phrase, via }; break; }
          }
        }
        if (!hit) continue;
        if (hit.walk) {
          for (const t of hit.targets) found.push({ contactId, offerId: t.id, address: t.address, at: hit.at, phrase: hit.phrase, via: hit.via });
          if (!dryRun) await passUnsent({ locationId, client, offers: list, text: hit.body, walk: hit.walk, at: hit.at, via: hit.via });
          continue;
        }
        found.push({ contactId, offerId: offer.id, address: offer.address, ...hit });
        if (!dryRun) {
          const full = await store.getOffer(offer.id).catch(() => null);
          if (full) await applyOperatorStatus({ locationId, client, offer: full, status: "we_passed", ts: hit.at, note: `you texted "${hit.phrase}" (${hit.via})` });
        }
      }
      res.json({ ok: true, dryRun, found });
    } catch (err) { fail(res, err); }
  });
  // The hand-reply sweep's hook (hand-reply-sweep.js onHandText).
  router.handTextDepsFor = ({ locationId, client }) => ({
    onHandText: (t) => onHandText({ locationId, client, contactId: t.contactId, text: t.body, at: t.at, via: "typed in GHL", channel: t.channel }),
  });

  // Heat: flag an offer as close to a contract, or cool one the signals made
  // hot. A second axis beside status (shared/offer-status.js offerHeat), so
  // nothing the status drives changes. Body: { hot: boolean, note? }.
  router.patch("/:id/hot", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const ts = new Date().toISOString();
      const want = req.body?.hot !== false;
      const was = isHot(offer);
      offer.hot = want ? { at: ts, by: "operator", note: dealStr(req.body?.note, 200) } : { off: true, at: ts };
      offer.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      if (want !== was) followCard({ client, locationId, contactId: offer.contactId });
      if (want !== was && offer.contactId) {
        await appendDealHistory(client, locationId, offer.contactId, "agent_deal_history",
          historyLine(ts, offer.address, want ? "flagged hot — close to a contract" : "no longer hot", dealStr(req.body?.note, 120)),
          { offerId: offer.id, source: "operator", at: ts }).catch(() => {});
      }
      res.json({ ok: true, offer, heat: offerHeat(offer) });
    } catch (err) { fail(res, err); }
  });

  // Off-market (shared/off-market.js): mark a house as one the agent brought
  // us off the market, or say it wasn't. Your mark always wins over the
  // machine's, and the machine never overwrites it. Body: { offMarket: boolean, note? }.
  // An offer's type (shared/offer-type.js). GET says what it is and why;
  // PATCH { type: "agent" | "seller" | "luxury" } sets it by hand, and
  // { type: "auto" } takes the hand mark off so it is worked out again. A
  // label for the Offers filter: no price, lane, text or GHL tag changes.
  const typeAnswer = async (offer) => {
    const sellerIds = await sellerIdsFor(offer.locationId);
    const { offerType: _set, ...unset } = offer;
    return { type: offerTypeOf(offer, { sellerIds }), why: offerTypeWhy(offer, { sellerIds }), set: offer.offerType || null,
      auto: offerTypeOf(unset, { sellerIds }), types: OFFER_TYPES.map((value) => ({ value, label: OFFER_TYPE_LABEL[value] })) };
  };
  router.get("/:id/type", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      res.json({ ok: true, ...(await typeAnswer(ctx.offer)) });
    } catch (err) { fail(res, err); }
  });
  router.patch("/:id/type", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { offer } = ctx;
      const want = String(req.body?.type || "");
      if (want !== "auto" && !OFFER_TYPES.includes(want)) return res.status(400).json({ error: `type must be one of ${OFFER_TYPES.join(", ")} or auto` });
      const ts = new Date().toISOString();
      if (want === "auto") delete offer.offerType;
      else offer.offerType = { value: want, by: "you", at: ts };
      offer.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, offer, ...(await typeAnswer(offer)) });
    } catch (err) { fail(res, err); }
  });

  router.patch("/:id/off-market", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { offer, client } = ctx;
      const ts = new Date().toISOString();
      const value = req.body?.offMarket !== false;
      // by "machine": a read of the thread done for you (the 2026-10-09
      // backfill), which a mark of yours always overrides; never over yours.
      const by = req.body?.by === "machine" ? "machine" : "you";
      if (by === "machine" && offer.offMarket?.by === "you") return res.json({ ok: true, offer, offMarket: offer.offMarket, kept: "your own mark" });
      offer.offMarket = { value, by, why: dealStr(req.body?.note, 160) || (value ? "you marked it off-market" : "you marked it listed"), at: ts };
      offer.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      // The agent's GHL tag follows: on when a house of theirs is off-market,
      // off when you mark their last one listed. Best effort.
      let tag = null;
      if (offer.contactId) {
        try {
          if (value) { await addContactTags(client, offer.contactId, [OFF_MARKET_TAG]); tag = "added"; }
          else {
            const theirs = await store.listOffers(offer.locationId, { contactId: offer.contactId, limit: 200, lean: true }).catch(() => []);
            if (!theirs.some((o) => o.id !== offer.id && o.offMarket?.value === true)) { await removeContactTags(client, offer.contactId, [OFF_MARKET_TAG]); tag = "removed"; }
          }
        } catch (e) { tag = `failed: ${String(e?.message || e).slice(0, 80)}`; }
      }
      res.json({ ok: true, offer, offMarket: offer.offMarket, tag });
    } catch (err) { fail(res, err); }
  });

  // The kind of house (shared/asset-type.js): single family, multi-family, or
  // a manufactured home and whether it sits in a park or on its own lot. Set
  // from the offer editor or the Deals modal — the deal lives on the offer, so
  // it is the deal's kind too — and yours from then on: a later underwrite
  // never overwrites it. Body: { type, land? }; { type: "" } hands it back to
  // what Zillow said.
  router.patch("/:id/asset", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { offer } = ctx;
      const ts = new Date().toISOString();
      const type = String(req.body?.type || "").trim();
      const before = { ...offer };
      if (type) {
        const picked = normalizeAsset({ type, land: req.body?.land, lane: req.body?.lane, by: "you", at: ts });
        if (!picked) return res.status(400).json({ error: "type must be sfr, multi_family, manufactured, commercial or land" });
        offer.asset = picked;
      } else {
        const fromZillow = assetFromSnapshot(offer);
        if (fromZillow) offer.asset = fromZillow; else delete offer.asset;
      }
      offer.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      // A deal whose texts are still queued is picked again for its new kind.
      const repick = await repickOnKindChange({ locationId: ctx.locationId, client: ctx.client, offer, before })
        .catch((e) => { console.error(`offers: re-pick on kind change failed for ${offer.id}: ${String(e?.message || e).slice(0, 160)}`); return { dismissed: 0, queued: 0, drafted: 0, error: "the deal's queued texts couldn't be picked again: check them in the outbox" }; });
      res.json({ ok: true, offer, asset: assetOf(offer), repick });
    } catch (err) { fail(res, err); }
  });

  // Make this row the current offer on its house (shared/current-offer.js),
  // or hand the choice back to the rule. Body: { pin: true|false, note? }.
  // Pinning clears any pin on the agent's other rows on that house; a sibling
  // SENT after the pin takes over again on its own, because what went out
  // last is what the agent is looking at.
  router.patch("/:id/current", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      if (offer.status === "draft") return res.status(409).json({ error: "a draft can't be the current offer — publish it first" });
      const ts = new Date().toISOString();
      const want = req.body?.pin !== false;
      const house = houseKey(offer.address || "");
      const siblings = offer.contactId
        ? (await store.listOffers(locationId, { contactId: offer.contactId, limit: 200 })).filter((o) => o.id !== offer.id && houseKey(o.address || "") === house)
        : [];
      if (want) {
        for (const sib of siblings) {
          if (!sib.pin?.at) continue;
          const full = sib.listOnly ? await store.getOffer(sib.id) : sib;
          if (!full) continue;
          delete full.pin;
          full.updatedAt = ts;
          await store.updateOffer(full.id, full);
        }
        offer.pin = { at: ts, by: "operator", note: dealStr(req.body?.note, 200) };
        // Choosing this row is choosing its number.
        if (Number(offer.cashAmount) > 0) offer.approved = { amount: Math.round(Number(offer.cashAmount)), at: ts, by: "pin" };
      } else {
        delete offer.pin;
      }
      offer.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      const { current } = resolveHouse([offer, ...siblings.map((x) => ({ ...x, pin: want ? undefined : x.pin }))]);
      if (offer.contactId) {
        await appendDealHistory(client, locationId, offer.contactId, "agent_deal_history",
          historyLine(ts, offer.address, want ? `made the current offer (${fmtMoney(offer.cashAmount || 0)})` : "current offer back to the latest sent", dealStr(req.body?.note, 120)),
          { offerId: offer.id, source: "operator", at: ts }).catch(() => {});
      }
      res.json({ ok: true, offer, currentId: current?.id || null });
    } catch (err) { fail(res, err); }
  });

  // Someone has seen the house (shared/number-stance.js): a walkthrough, a
  // showing, a call through the photos. A big house stops floating as a range
  // once we also have the agent's read. Body: { seen: true|false, note? }.
  router.post("/:id/seen", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { offer } = ctx;
      const ts = new Date().toISOString();
      if (req.body?.seen === false) delete offer.seen;
      else offer.seen = { at: ts, by: "you", note: dealStr(req.body?.note, 200) };
      offer.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, seen: offer.seen || null });
    } catch (err) { fail(res, err); }
  });

  // Matt approves the number (Today's "Approve 450K", shared/pipeline.js
  // approve_number): from here the machine may ask them to write it up at it
  // (the hot push), and a high-stakes house stops floating as a range.
  // Body: { amount? } — when given, it must still be the offer's number.
  router.post("/:id/approve", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const amount = Math.round(Number(offer.cashAmount) || 0);
      if (!amount) return res.status(409).json({ error: "the offer has no number to approve" });
      const asked = Math.round(Number(req.body?.amount) || 0);
      if (asked && asked !== amount) return res.status(409).json({ error: `the number moved to ${fmtMoney(amount)} — look again before approving` });
      const ts = new Date().toISOString();
      offer.approved = { amount, at: ts, by: "today" };
      offer.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      if (offer.contactId) {
        await appendDealHistory(client, locationId, offer.contactId, "agent_deal_history",
          historyLine(ts, offer.address, `number approved (${fmtMoney(amount)})`, ""), { offerId: offer.id, source: "operator", at: ts }).catch(() => {});
      }
      res.json({ ok: true, approved: offer.approved });
    } catch (err) { fail(res, err); }
  });

  // Re-quote this offer at a number — the held-paper banner's "Re-quote at
  // 400K" (paperHeldNow). The same in-place revision a hand edit makes, so
  // the letter, links, revision ledger and expiry all follow, and the row is
  // current from here (a revision is a price move). Nothing is sent: that is
  // the person's next press. Body: { amount }.
  router.post("/:id/requote", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const price = Math.round(Number(req.body?.amount) || 0);
      if (!(price > 0)) return res.status(400).json({ error: "amount required" });
      if (offer.status === "draft") return res.status(409).json({ error: "publish the draft first" });
      if (offer.deal) return res.status(409).json({ error: "it's a deal — change the contract price on the deal" });
      const agreed = priceLocked(offer) ? priceAgreed(offer) : null;
      if (agreed && agreed.amount !== price) {
        return res.status(409).json({ error: `the price is agreed at ${fmtMoney(agreed.amount)} — clear that first` });
      }
      const out = await createOfferFromRequest({
        locationId, client, existing: offer,
        body: { contactId: offer.contactId, scope: offer.scope,
                inputs: { ...(offer.calc?.inputs || {}), priceOverride: price },
                settings: offer.calc?.settings },
      });
      const revised = out?.offer || (await store.getOffer(offer.id));
      res.json({ ok: true, offer: revised });
    } catch (err) { fail(res, err); }
  });

  // "Hold our number" on a counter row (the Desk, 2026-10-02): the words to
  // re-state where we are, at the lowest number we've put to them on this
  // house (shared/current-offer.js holdNumber). Reads the thread; writes and
  // sends nothing — the words go in the reply box and a person presses Send.
  router.get("/:id/hold", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      if (offer.deal) return res.status(409).json({ error: "it's a deal — the contract price is the number" });
      let transcript = "";
      try { transcript = (await buildTranscript(client, locationId, offer.contactId, { maxCallTranscripts: 0 })).text || ""; }
      catch { /* no thread read: the book's number is still ours */ }
      const hold = holdNumber({ offer, transcript });
      if (!hold) return res.status(409).json({ error: "no number to hold at" });
      res.json({ ok: true, ...hold });
    } catch (err) { fail(res, err); }
  });

  // A person takes an agreed price back, so the offer can be re-quoted
  // (Woodcrest, 2026-10-02: the counter band "agreed" 402.5k above the 386k
  // we'd signed, and the lock then refused the move back to 390k). It writes
  // `agreedCleared` and nothing else: priceAgreed ignores every marker from
  // before it, and the markers themselves stay as history. Sends nothing. A
  // deal's price is the contract's, and changes there.
  router.delete("/:id/agreed", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { offer } = ctx;
      if (offer.deal || effectiveStatus(offer) === "accepted") {
        return res.status(409).json({ error: "it's a deal — change the contract price on the deal" });
      }
      const was = priceAgreed(offer);
      if (!was) return res.json({ ok: true, offer, cleared: null });
      const ts = new Date().toISOString();
      offer.agreedCleared = { at: ts, by: "you", amount: was.amount, via: was.via };
      offer.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, offer, cleared: was });
    } catch (err) { fail(res, err); }
  });

  // Bulk outcome for the history table's selection bar. Body: { ids, status,
  // note? }. Per-id results so one bad id doesn't sink the batch. "accepted"
  // is excluded — promoting many offers at once is never what you meant.
  router.patch("/status", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const status = dealStr(req.body?.status, 40);
      if (!SETTABLE_STATUSES.includes(status) || status === "accepted") {
        const allowed = SETTABLE_STATUSES.filter((s) => s !== "accepted");
        return res.status(400).json({ error: `status must be one of: ${allowed.join(", ")}` });
      }
      const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).slice(0, 100).map((v) => dealStr(v, 64));
      if (!ids.length) return res.status(400).json({ error: "no offers selected" });
      const note = dealStr(req.body?.note, 200);

      const ts = new Date().toISOString();
      const results = [];
      const offers = [];
      const touchedContacts = new Set();
      for (const id of ids) {
        try {
          const offer = await store.getOffer(id);
          if (!offer || offer.locationId !== locationId) throw new Error("offer not found");
          if (offer.deal) throw new Error("already a deal — change its stage instead");
          recordStatus(offer, status, note, ts);
          await store.updateOffer(id, offer);
          if (PROMISE_SETTLING_STATUSES.has(status)) {
            await settlePromise({ store, locationId, contactId: offer.contactId, address: offer.address, offerId: offer.id, by: `offer_${status}` }).catch(() => {});
          }
          if (status === "we_passed" || status === "unavailable") await stopMachineTextsForOffer({ client, store, locationId, offer }).catch(() => []);
          offers.push(offer);
          if (offer.contactId) touchedContacts.add(offer.contactId);
          await appendDealHistory(client, locationId, offer.contactId, "agent_deal_history",
            historyLine(ts, offer.address, STATUS_HISTORY_PHRASE[status] || status.replace(/_/g, " "), note),
            { type: `offer_${status}`, offerId: offer.id, source: "operator", at: ts });
          results.push({ id, ok: true });
        } catch (e) {
          results.push({ id, ok: false, error: e.message });
        }
      }
      // One tag reconcile per contact, not per offer — the tag is computed
      // from all of their offers anyway, so repeating it would be pure waste.
      for (const contactId of touchedContacts) {
        await syncAgentOfferTag(client, locationId, contactId);
      }

      res.json({ ok: true, results, offers });
    } catch (err) { fail(res, err); }
  });

  // Promote an offer to an active deal. Body (all optional): { contractPrice,
  // assignmentFee, closingDate, inspectionDate } — defaults come from the
  // generated contract, the cash offer, and settings.wholesaleFee.
  router.post("/:id/deal", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const r = await promoteToDeal({ locationId, client, offer, body: req.body || {} });
      res.json({ ok: true, ...r });
    } catch (err) {
      // 409 keeps its historical shape: the client navigates to the existing deal.
      if (err.http === 409) return res.status(409).json({ error: err.message, offer: err.offer });
      fail(res, err);
    }
  });

  // Update deal terms / stage. Body: any of { stage, contractPrice,
  // assignmentFee, closingDate, inspectionDate, notes, fellThroughReason }.
  // The feedback package: what the market said about a deal, for its listing
  // agent. Reads every buyer's thread (calls transcribed, as enrich.js does
  // for the sweep), the deal's pass reasons and the dataroom's open trail,
  // and hands them to one pure builder. `.html` is the agent-facing page —
  // buyers shortened to first name and initial, our fee never printed.
  // Which GHL tags this deal was blasted under. Recorded by the blast route
  // when it knows the offer; for a tag applied by hand, any location tag under
  // the dispo prefix whose suffix names the house (street key or city) counts.
  async function blastTagsFor({ locationId, client, offer, extra = [] }) {
    const saved = (await store.getOfferSettings(locationId)) || {};
    const prefix = String(saved.dispoBlastTagPrefix || "dispo").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "dispo";
    const tags = new Set([...(offer.deal?.blastTags || []), ...extra].map((t) => String(t || "").toLowerCase()).filter(Boolean));
    try {
      const street = String(offer.address || "").split(",")[0].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const city = String(offer.address || "").split(",")[1]?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || "";
      for (const t of await listLocationTags(client, locationId)) {
        if (!t.startsWith(`${prefix}-`)) continue;
        const rest = t.slice(prefix.length + 1);
        if (rest && rest !== "blast" && ((city && rest === city) || (street && (street.includes(rest) || rest.includes(street))))) tags.add(t);
      }
    } catch { /* no tag scope — the recorded tags still count */ }
    return [...tags];
  }

  async function feedbackPackage({ locationId, client, offer, pitch = null, tags = [], deep = false }) {
    const deal = offer.deal || {};
    const blastTags = await blastTagsFor({ locationId, client, offer, extra: tags });
    const sinceMs = Date.parse(deal.createdAt || offer.statusAt || 0) || 0;
    // Everyone carrying a blast tag, from GHL. Threads are read only for
    // those whose contact record moved since the blast — a tagged contact
    // GHL hasn't touched since has nothing to say yet.
    const recipients = [];
    if (blastTags.length) {
      try {
        const { contacts } = await searchAllContactsByTags(client, locationId, blastTags, { pageLimit: 100 });
        for (const c of contacts) {
          const name = c.contactName || [c.firstName, c.lastName].filter(Boolean).join(" ") || "";
          const active = deep || (Date.parse(c.dateUpdated || c.lastActivity || 0) || 0) >= sinceMs - 86400000;
          recipients.push({ contactId: c.id, name, active, dateAdded: c.dateAdded || null });
        }
      } catch (e) { console.error(`feedback: tag members for ${offer.id}:`, e?.message); }
    }
    // The scan's record: every conversation where the house was pitched.
    try {
      const evs = await store.listContactEventsByOffer(locationId, offer.id, { limit: 5000 });
      const have = new Set(recipients.map((r) => r.contactId));
      for (const e of evs) {
        if (e.type !== "blast_sent" || !e.contactId) continue;
        const known = recipients.find((r) => r.contactId === e.contactId);
        const replied = Boolean(e.data?.replied);
        if (known) { known.active = known.active || replied; known.sentAt = known.sentAt || e.at; continue; }
        if (have.has(e.contactId)) continue;
        have.add(e.contactId);
        recipients.push({ contactId: e.contactId, name: e.data?.name || "", active: replied, sentAt: e.at });
      }
    } catch { /* no events yet — the tags and the deal record still count */ }
    const linked = new Set((deal.investors || []).map((i) => i.contactId));
    const readThread = async (contactId) => {
      // Every buyer the deal went to: no extra reads for their email stubs (enrich.js emailWords).
      try { const t = await buildTranscript(client, locationId, contactId, { maxCallTranscripts: 6, maxEmailReads: 0 }); await sleep(120); return { thread: t.text || "", stats: t.stats || null }; }
      catch (e) { await sleep(120); return { thread: "", stats: { error: String(e?.message || e).slice(0, 120) } }; }
    };
    const flipOf = (thread) => { const m = /recent flip you did at ([^\n]+?)(?: and| wondering|\n)/i.exec(thread); return m ? `flipped ${m[1].trim()}` : null; };
    const buyers = [];
    for (const inv of deal.investors || []) {
      const { thread, stats } = await readThread(inv.contactId);
      buyers.push({ contactId: inv.contactId, name: inv.name, status: inv.status, reason: inv.reason || null, addedAt: inv.addedAt, thread, stats, sourceFlip: flipOf(thread) });
    }
    const reached = [];
    for (const r of recipients) {
      if (linked.has(r.contactId)) continue;
      if (!r.active) { reached.push({ contactId: r.contactId, name: r.name, sentAt: r.sentAt || null }); continue; }
      const { thread, stats } = await readThread(r.contactId);
      reached.push({ contactId: r.contactId, name: r.name, sentAt: r.sentAt || null, thread, stats, sourceFlip: flipOf(thread) });
    }
    let room = null;
    try {
      const rooms = await store.listDatarooms(locationId, { offerId: offer.id, limit: 5 });
      const r = rooms.find((x) => x.status !== "archived") || rooms[0];
      if (r) {
        const events = await store.listDataroomEvents(r.id, { limit: 5000 });
        const views = events.filter((e) => e.kind === "view");
        const byDay = {};
        for (const e of views) { const d = String(e.createdAt).slice(0, 10); byDay[d] = (byDay[d] || 0) + 1; }
        room = { shareViews: r.shareViews ?? views.length, uniqueVisitors: new Set(views.map((e) => e.detail?.ip).filter(Boolean)).size || null,
                 downloads: events.filter((e) => e.kind === "download").length,
                 viewsByDay: Object.entries(byDay).sort().map(([date, count]) => ({ date, count })),
                 lastViewedAt: r.shareLastViewedAt || null, firstViewedAt: views.map((e) => e.createdAt).sort()[0] || null };
      }
    } catch { room = null; }
    const pkg = buildFeedbackPackage({ offer, buyers, recipients: reached, room, options: { pitch } });
    pkg.blastTags = blastTags;
    return pkg;
  }

  // Reading a hundred threads takes a minute; the package is cached on the
  // deal and served from there until someone asks for a fresh one.
  async function feedbackCached({ locationId, client, offer, pitch, tags, deep, refresh }) {
    const cached = offer.deal?.feedbackPackage;
    const stale = !cached || (Date.now() - Date.parse(cached.generatedAt || 0)) > 6 * 3600000;
    if (!refresh && !stale && !pitch && !tags.length && !deep) return cached;
    const pkg = await feedbackPackage({ locationId, client, offer, pitch, tags, deep });
    try {
      const full = await store.getOffer(offer.id);
      if (full?.deal) { full.deal.feedbackPackage = pkg; await store.updateOffer(full.id, full); }
    } catch { /* the page still renders */ }
    return pkg;
  }

  // The post-mortem router reads the same package through this, so the two
  // pages never disagree about what the buyers said.
  router.feedbackFor = (args) => feedbackCached({ pitch: null, tags: [], deep: false, refresh: false, ...args });

  // Find everyone the house was pitched to by reading the conversations —
  // for a blast fired from a GHL workflow, which the app never saw. Records
  // a blast_sent event per recipient; run once per deal.
  router.post("/:id/deal/feedback/scan", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "no such offer" });
      if (!offer.deal) return res.status(409).json({ error: "not a deal yet" });
      const job = startFeedbackScan({ client, locationId, store, offer });
      // The cached package is stale the moment a scan starts.
      try { const full = await store.getOffer(offer.id); if (full?.deal?.feedbackPackage) { delete full.deal.feedbackPackage; await store.updateOffer(full.id, full); } } catch { /* fine */ }
      res.status(202).json({ ok: true, job: publicScanJob(job) });
    } catch (err) { fail(res, err); }
  });
  router.get("/:id/deal/feedback/scan", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, job: publicScanJob(getScanJob(req.params.id)) });
    } catch (err) { fail(res, err); }
  });

  router.get("/:id/deal/feedback", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "no such offer" });
      if (!offer.deal) return res.status(409).json({ error: "not a deal yet" });
      const pitch = ["price", "rehab", "arv"].some((k) => req.query[k]) ? { price: req.query.price, rehab: req.query.rehab, arv: req.query.arv } : null;
      const tags = String(req.query.tag || "").split(",").map((t) => t.trim()).filter(Boolean);
      res.json({ ok: true, package: await feedbackCached({ locationId, client, offer, pitch, tags, deep: req.query.deep === "1", refresh: req.query.refresh === "1" }) });
    } catch (err) { fail(res, err); }
  });

  router.get("/:id/deal/feedback.html", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).send("no such offer");
      if (!offer.deal) return res.status(409).send("not a deal yet");
      const saved = (await store.getOfferSettings(locationId)) || {};
      const pitch = ["price", "rehab", "arv"].some((k) => req.query[k]) ? { price: req.query.price, rehab: req.query.rehab, arv: req.query.arv } : null;
      const tags = String(req.query.tag || "").split(",").map((t) => t.trim()).filter(Boolean);
      const pkg = await feedbackCached({ locationId, client, offer, pitch, tags, deep: req.query.deep === "1", refresh: req.query.refresh === "1" });
      const html = renderFeedbackHtml(pkg, {
        wrap: true, from: saved.company?.signer || "", brand: saved.company?.name || "",
        // Hidden by default: the agent holds the contract price, and the
        // buyer-facing number beside it is our fee by subtraction.
        fullNames: req.query.names === "full", showPrice: req.query.showPrice === "1",
      });
      res.type("html").send(html);
    } catch (err) { fail(res, err); }
  });

  router.patch("/:id/deal", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const deal = offer.deal;
      const b = req.body || {};
      let stageChanged = false;
      // Validate everything before touching the deal: the store can hand back
      // the same object on the next request, so a rejected body must not have
      // half-applied itself.
      const fellThroughCode = b.fellThroughCode !== undefined ? normalizeFellThroughCode(b.fellThroughCode) : undefined;
      if (b.fellThroughCode && !fellThroughCode) {
        return res.status(400).json({ error: `fellThroughCode must be one of: ${Object.keys(FELL_THROUGH_LABEL).join(", ")}` });
      }
      const money = dealMoneyEdit(deal, offer, b);
      if (money.http) return res.status(money.http).json({ error: money.error, ...(money.confirm ? { confirm: true } : {}) });
      // Who bought it and for how much (shared/post-mortem.js
      // normalizeDealOutcome), asked for when the deal is assigned or closed.
      // `null` takes it off. Its contract price is the one this edit sets
      // (dealMoneyEdit reads "450k" as 450,000), else the deal's.
      let outcome;
      if (b.outcome !== undefined && b.outcome !== null) {
        const r = normalizeDealOutcome(b.outcome, {
          contractPrice: "contractPrice" in money.set ? money.set.contractPrice : deal.contractPrice,
          today: pacificYmd(Date.now()),
        });
        if (r.error) return res.status(400).json({ error: r.error });
        outcome = { ...r.outcome, by: "you", at: new Date().toISOString() };
      }
      if (b.stage !== undefined && !DEAL_STAGES.includes(b.stage)) {
        return res.status(400).json({ error: `stage must be one of: ${DEAL_STAGES.join(", ")}` });
      }
      if (b.stage !== undefined) {
        if (b.stage !== deal.stage) {
          deal.stage = b.stage;
          deal.stageHistory.push({ stage: b.stage, ts: new Date().toISOString() });
          stageChanged = true;
        }
      }
      if ("contractPrice" in money.set) deal.contractPrice = money.set.contractPrice;
      if ("assignmentFee" in money.set) {
        if (money.set.assignmentFee !== deal.assignmentFee) deal.assignmentFeeSource = "you";
        deal.assignmentFee = money.set.assignmentFee;
      }
      // A date you change by hand is yours (shared/deal-checklist.js
      // promoteDates `from`): the Terms tab stops calling it a default.
      for (const [k, src] of [["closingDate", "closing"], ["inspectionDate", "inspection"]]) {
        if (b[k] === undefined) continue;
        const v = dealStr(b[k], 40);
        if (v !== (deal[k] || "") && deal.datesFrom) deal.datesFrom = { ...deal.datesFrom, [src]: "you" };
        deal[k] = v;
      }
      if (b.notes !== undefined) deal.notes = dealStr(b.notes, 4000);
      if (b.fellThroughReason !== undefined) deal.fellThroughReason = dealStr(b.fellThroughReason, 200);
      if (fellThroughCode !== undefined) deal.fellThroughCode = fellThroughCode;
      // The walkthrough: windows and who opens the door are the operator's
      // (shared/showing.js). The ask and the RSVPs keep what the machine wrote.
      if (b.showing && typeof b.showing === "object") deal.showing = applyShowingEdit(deal.showing, b.showing);
      // Who else is on the deal (shared/deal-parties.js): only the roles sent
      // change; a role sent as null goes back to its default.
      if (b.parties && typeof b.parties === "object") deal.parties = mergeParties(deal.parties, b.parties);
      // Occupancy and how buyers get in (shared/deal-access.js) — what the
      // investor bot may say about the house. Starts from the walkthrough's
      // old access pick so an older deal keeps what it had.
      if (b.access && typeof b.access === "object") deal.access = mergeAccess(accessFor(deal), b.access);
      if (outcome) deal.outcome = outcome;
      else if (b.outcome === null) delete deal.outcome;
      // What a buyer said it's worth, needs and would pay, by hand (KPI-04).
      if (b.buyerRead !== undefined) {
        const read = normalizeBuyerRead(b.buyerRead);
        if (read) deal.buyerRead = { ...read, at: new Date().toISOString() };
        else delete deal.buyerRead;
      }
      deal.updatedAt = new Date().toISOString();
      await store.updateOffer(offer.id, offer);
      // Re-price the investor package off the new terms. The rest of its
      // snapshot stays frozen until the operator refreshes it deliberately.
      if (b.contractPrice !== undefined || b.assignmentFee !== undefined) {
        await syncDealNumbers({ store, offer });
      }
      const sold = deal.stage === "closed" || deal.stage === "assigned";
      if (stageChanged) {
        await appendDealHistory(client, locationId, offer.contactId, "agent_deal_history",
          historyLine(deal.updatedAt, offer.address, deal.stage.replace(/_/g, " "),
            deal.stage === "fell_through" ? deal.fellThroughReason : ""),
          { type: deal.stage === "under_contract" ? "deal_promoted" : "deal_stage", offerId: offer.id, dealId: offer.id, source: "deal", at: deal.updatedAt,
            // The reason rides on the event too, so the location-wide event
            // stream can answer "why do our deals die" without opening each deal.
            // A sale carries what the buyer paid, when somebody said.
            data: { stage: deal.stage, ...(deal.stage === "fell_through" ? { reason: deal.fellThroughReason || "", code: deal.fellThroughCode || "" } : {}),
              ...(sold && deal.outcome ? { price: deal.outcome.price ?? null, fee: deal.outcome.fee ?? null } : {}) } });
        // A move into/out of closed|fell_through flips whether this deal keeps
        // its investors tagged as on a live deal.
        for (const inv of deal.investors) {
          await syncInvestorDealTag(client, locationId, inv.contactId);
        }
      }
      // Assigned or closed with nothing recorded: the Deals page asks who
      // bought it and for how much. Nothing is filled in for you.
      res.json({ ok: true, offer, ...(stageChanged && sold && !deal.outcome ? { askOutcome: true } : {}) });
    } catch (err) { fail(res, err); }
  });

  // Put a buyer's pass reason right (2026-11-09: one deal's codes were wrong
  // and nothing could edit them). Body: { contactId, code, to } moves that
  // entry to another code, keeping their words; { contactId, code, remove: true }
  // takes it off. The buyer's own reason on the deal follows.
  router.patch("/:id/deal/feedback", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { offer } = ctx;
      const b = req.body || {};
      const contactId = dealStr(b.contactId, 64);
      const code = dealStr(b.code, 40);
      const remove = b.remove === true;
      const to = remove ? "" : dealStr(b.to, 40).toLowerCase();
      if (!remove && !PASS_REASONS.includes(to)) return res.status(400).json({ error: `to must be one of: ${PASS_REASONS.join(", ")}` });
      const rows = offer.deal.feedback || [];
      const hit = rows.find((f) => f.contactId === contactId && f.code === code);
      if (!hit) return res.status(404).json({ error: "no such reason on this deal" });
      const ts = new Date().toISOString();
      const inv = (offer.deal.investors || []).find((i) => i.contactId === contactId);
      if (remove) {
        offer.deal.feedback = rows.filter((f) => f !== hit);
        if (inv?.reason?.code === code) inv.reason = null;
      } else if (to !== code) {
        const already = rows.find((f) => f !== hit && f.contactId === contactId && f.code === to);
        if (already) {
          already.note = already.note || hit.note;
          offer.deal.feedback = rows.filter((f) => f !== hit);
        } else Object.assign(hit, { code: to, correctedFrom: code, correctedAt: ts, by: "you" });
        if (inv?.reason?.code === code) inv.reason = { ...inv.reason, code: to };
      }
      offer.deal.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, offer });
    } catch (err) { fail(res, err); }
  });

  // Stop outreach on a deal, or start it again. Body: { stopped: boolean }.
  // Matt, 2026-10-01, 5232 S Yakima: "stop outreach on this one completely".
  // The switch is the one thing every buyer-side sender already asks
  // (shared/offer-status.js dealOutreachPaused); stopping also pulls back what
  // was already queued, now rather than at its send time. Resuming puts back
  // what the stop pulled (Matt, 2026-10-04, 9311 12th Pl SE: "when we hit
  // stop then resume it resumes and sends"); see resumeDealOutreach.
  router.post("/:id/deal/outreach", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const stop = req.body?.stopped;
      if (typeof stop !== "boolean") return res.status(400).json({ error: "stopped must be true or false" });
      const ts = new Date().toISOString();
      const wasStopped = Boolean(offer.deal.outreachStopped);
      if (stop) offer.deal.outreachStopped = { at: offer.deal.outreachStopped?.at || ts, by: "you" };
      else delete offer.deal.outreachStopped;
      offer.deal.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      const pulled = stop ? await stopDealOutreach({ client, store, locationId, offer }) : { dismissed: [] };
      const resumed = !stop && wasStopped ? await resumeDealOutreach({ locationId, client, offer }) : null;
      res.json({ ok: true, offer: resumed ? (await store.getOffer(offer.id)) || offer : offer,
        pulled: { dismissed: pulled.dismissed.length }, ...(resumed ? { resumed } : {}) });
    } catch (err) { fail(res, err); }
  });

  // Resume after Stop. The deal texts the stop pulled back go again, to the
  // buyers who still fit it, after the same head start as a new deal's first
  // send (dispo router resumeWave). A deal stopped before its first send was
  // picked gets that send now. Replies to buyers were never pulled (2026-10-28), and nudges
  // come back on their own once the deal text has gone (follow-up-sweep.js
  // starts the ladder off the send).
  async function resumeDealOutreach({ locationId, client, offer }) {
    if (!dispoDeps?.resumeWave) return null;
    try {
      if (!(offer.deal.blasts || []).length && !(offer.deal.blastTags || []).length) {
        await autoBlastOnPromote({ locationId, client, offer });
        const wave = (await store.getOffer(offer.id))?.deal?.blasts?.at(-1);
        return { firstWave: true, queued: wave?.queued || 0, drafted: wave?.drafted || 0, dropped: 0 };
      }
      const r = await dispoDeps.resumeWave({ locationId, offer, startAfterMs: PROMOTE_BLAST_GRACE_MS });
      // Why it went back as drafts (sends off), or why nothing went (a buyer committed meanwhile).
      const why = r.paused || ((r.queued || r.drafted) && r.scheduled === false) ? r.reason || "" : "";
      return { firstWave: false, queued: r.queued || 0, drafted: r.drafted || 0, dropped: r.dropped || 0, ...(why ? { reason: why } : {}) };
    } catch (e) {
      console.error(`offers: resume outreach failed for ${offer.id}: ${e?.message}`);
      return { firstWave: false, queued: 0, drafted: 0, dropped: 0, error: "the deal texts couldn't be put back — press Stop, then Resume again" };
    }
  }

  // Un-promote (mistake correction) — removes deal tracking, keeps the offer.
  // The best-effort GHL tag isn't reversed. The deal texts it queued are
  // pulled back (2026-11-09: one click on "Accepted, track as deal" queues
  // the house to every buyer in the area, and taking it back left them
  // queued); the answer says how many.
  router.delete("/:id/deal", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const investors = offer.deal.investors || [];
      delete offer.deal;
      // The acceptance is being taken back too — fall to whatever was true
      // before it (sent if the docs went out, otherwise not sent).
      recordStatus(offer, statusAfterUnpromote(offer));
      await store.updateOffer(offer.id, offer);
      const pulled = await stopDealOutreach({ client, store, locationId, offer, takenBack: true }).catch(() => ({ dismissed: [] }));
      // There is no assignment contract any more — an investor room falls back
      // to the offer's own cash number and the default fee.
      await syncDealNumbers({ store, offer, settings: effectiveSettings(await store.getOfferSettings(locationId)) });
      await syncAgentOfferTag(client, locationId, offer.contactId);
      for (const inv of investors) {
        await syncInvestorDealTag(client, locationId, inv.contactId);
      }
      res.json({ ok: true, offer, pulled: { dismissed: pulled.dismissed.length } });
    } catch (err) { fail(res, err); }
  });

  /* ---------- before we sign (shared/pre-contract.js) ---------- */

  // What nobody has looked at yet on an offer about to be signed, read off
  // the full record and its videos. GET for the pane; POST ticks one by hand
  // ({ key, done = true, note }) or takes a tick back (done: false).
  async function preContractFor(locationId, offer, client = null) {
    const [settings, videos, thread] = await Promise.all([
      store.getOfferSettings(locationId).catch(() => null),
      store.listOfferVideos ? store.listOfferVideos(offer.id).catch(() => []) : [],
      agentThreadFor(locationId, offer, client),
    ]);
    return preContractChecks({ offer, settings: effectiveSettings(settings || {}), videos, thread });
  }
  // The listing agent's thread for the checks that read it (agent_words,
  // their_number, competing). Null when it can't be read: those say "not read".
  async function agentThreadFor(locationId, offer, client) {
    if (!client || !offer?.contactId) return null;
    try { return (await buildTranscript(client, locationId, offer.contactId, { maxConversations: 2, maxPagesPerConvo: 1, maxMessages: 80, maxChars: 20000, maxCallTranscripts: 0 })).text || ""; }
    catch { return null; }
  }
  router.get("/:id/precontract", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      res.json({ ok: true, checks: await preContractFor(ctx.locationId, ctx.offer, ctx.client), preContract: normalizePreContract(ctx.offer.preContract), presell: ctx.offer.presell || null });
    } catch (err) { fail(res, err); }
  });
  router.post("/:id/precontract", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res, { requireDeal: false });
      if (!ctx) return;
      const { locationId, offer } = ctx;
      const key = String(req.body?.key || "");
      if (!PRE_CONTRACT_KEYS.includes(key)) return res.status(400).json({ error: `key must be one of: ${PRE_CONTRACT_KEYS.join(", ")}` });
      offer.preContract = tickPreContract(offer.preContract, { key, done: req.body?.done !== false, note: req.body?.note || "" });
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, checks: await preContractFor(locationId, offer, ctx.client), preContract: offer.preContract });
    } catch (err) { fail(res, err); }
  });

  /* ---------- the closing checklist (shared/deal-checklist.js) ---------- */

  // One item per call — tick, re-date, reassign, rename, note, remove — or
  // `add: { gate, label, owner, due }`. Read fresh and saved at once, so a
  // tick never overwrites a parties or terms edit made in another tab.
  router.post("/:id/deal/checklist", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { offer } = ctx;
      const b = req.body || {};
      if (b.add) {
        if (!GATES.includes(b.add.gate)) return res.status(400).json({ error: `gate must be one of: ${GATES.join(", ")}` });
        if (!String(b.add.label || "").trim()) return res.status(400).json({ error: "label required" });
        offer.deal.checklist = addChecklistItem(offer.deal.checklist, b.add);
      } else {
        const current = normalizeChecklist(offer.deal.checklist);
        if (!current.items.some((i) => i.id === b.id)) return res.status(404).json({ error: "no such checklist item" });
        offer.deal.checklist = applyChecklistEdit(current, b);
      }
      offer.deal.updatedAt = new Date().toISOString();
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, offer });
    } catch (err) { fail(res, err); }
  });

  /* ---------- the buyer walkthrough (shared/showing.js) ---------- */

  // The text to the listing agent asking for a walkthrough window, as it
  // would go out. GET so the Deals modal can show it before anyone presses.
  router.get("/:id/deal/showing/ask-agent", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { offer } = ctx;
      res.json({ ok: true, text: agentAskText({ agentName: offer.contactName, address: offer.address }), showing: normalizeShowing(offer.deal.showing) });
    } catch (err) { fail(res, err); }
  });

  // Ask the listing agent for a window. Body: { text? }. A person pressed
  // it, so it sends at the next open minute; with sends off on the broker it
  // waits in the outbox as a draft.
  router.post("/:id/deal/showing/ask-agent", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, offer } = ctx;
      const saved = (await store.getOfferSettings(locationId)) || {};
      const out = await queueShowingAsk({ locationId, offer, saved, text: req.body?.text, send: true });
      res.json({ ok: true, ...out });
    } catch (err) { fail(res, err); }
  });

  // A buyer's walkthrough answer, set by hand (walked it, no-show, coming).
  // Body: { contactId, name?, status }.
  router.post("/:id/deal/showing/rsvp", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { offer } = ctx;
      const b = req.body || {};
      if (!b.contactId) return res.status(400).json({ error: "contactId required" });
      if (!RSVP_STATUSES.includes(b.status)) return res.status(400).json({ error: `status must be one of: ${RSVP_STATUSES.join(", ")}` });
      const name = b.name || (offer.deal.investors || []).find((i) => i.contactId === b.contactId)?.name || "";
      offer.deal.showing = recordRsvp(offer.deal.showing, { contactId: String(b.contactId), name, status: b.status, source: "manual" });
      // Somebody walked it: that line of the closing checklist is done.
      if (b.status === "attended") offer.deal.checklist = tickById(offer.deal.checklist, "walkthrough");
      offer.deal.updatedAt = new Date().toISOString();
      await store.updateOffer(offer.id, offer);
      res.json({ ok: true, showing: offer.deal.showing });
    } catch (err) { fail(res, err); }
  });

  /**
   * queueShowingAsk({ locationId, offer, saved, text, send, now }) → { draftId, status, sendAt, text, reason }
   *
   * One text to the listing agent (offer.contactId) asking for a walkthrough
   * window, written straight to the outbox the way a blast is — the agent on
   * a deal under contract is under the live-deal hold, so the model never
   * drafts to them, and this is a fixed ask anyway. Supersedes an earlier
   * open ask. Marks the deal's ask as sent.
   */
  async function queueShowingAsk({ locationId, offer, saved = {}, text = "", send = true, now = Date.now() }) {
    const body = String(text || "").trim().slice(0, 600) || agentAskText({ agentName: offer.contactName, address: offer.address });
    const cfg = conversationConfig(saved);
    const live = send && CARD_SENDS_ENABLED && cfg.enabled;
    const reason = !send ? "drafted for you" : !CARD_SENDS_ENABLED ? "sends are off on the broker (CARD_SENDS_ENABLED)" : !cfg.enabled ? "Conversation AI is switched off" : "";
    const ts = new Date(now).toISOString();
    const sendAt = live ? nextSendTime({ now, delayMs: 0, quietHours: machineHours(cfg.autoSend) }) : null;
    const open = await store.listReplyDrafts(locationId, { contactId: offer.contactId, status: ["draft", "scheduled"], limit: 10 }).catch(() => []);
    const stale = open.filter((d) => d.outbound?.kind === "showing_ask" && d.outbound?.offerId === offer.id);
    for (const old of stale) {
      await store.updateReplyDraft(old.id, { ...old, status: "superseded", sendAt: null, updatedAt: ts }).catch(() => {});
    }
    const record = await store.createReplyDraft({
      locationId, contactId: offer.contactId, contactName: offer.contactName || "", status: live ? "scheduled" : "draft", channel: "sms", jobId: null,
      inbound: "", outbound: { kind: "showing_ask", offerId: offer.id, address: offer.address },
      reply: body, intent: "showing_ask", confidence: "high", needsHuman: false, humanReason: "",
      summary: `Asks ${offer.contactName || "the listing agent"} for a buyer walkthrough window at ${offer.address}.`,
      propertyAddress: offer.address || "", counterAmount: null, autoSendable: true, flags: [], party: "agent", partySource: "deal",
      matchedTags: { agent: [], investor: [] }, contextSummary: { deal: offer.id }, offersInContext: 1,
      autoSend: { decided: live, reason }, humanActive: null, actions: [],
      supersededIds: stale.map((o) => o.id), warnings: [], noteOnAutoSend: cfg.notes?.onAutoSend !== false, promptVersion: 3,
      ...(live ? { sendAt, scheduledAt: ts } : {}), updatedAt: ts,
    });
    const fresh = (await store.getOffer(offer.id)) || offer;
    if (fresh.deal) {
      fresh.deal.showing = applyShowingEdit(fresh.deal.showing, { agentAsk: { status: "asked", at: ts, draftId: record.id } });
      fresh.deal.updatedAt = ts;
      await store.updateOffer(fresh.id, fresh);
      offer.deal = fresh.deal;
    }
    return { draftId: record.id, status: live ? "scheduled" : "draft", sendAt, text: body, reason };
  }

  // Link a disposition investor (an existing GHL contact) to the deal.
  // Idempotent on contactId. Body: { contactId, name? }.
  router.post("/:id/deal/investors", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const contactId = dealStr(req.body?.contactId, 64);
      if (!contactId) return res.status(400).json({ error: "contactId required" });
      if (offer.deal.investors.some((i) => i.contactId === contactId)) {
        return res.json({ ok: true, offer, duplicate: true });
      }
      let name = dealStr(req.body?.name, 120);
      if (!name) {
        try { name = contactName(await getContact(client, contactId)) || contactId; }
        catch { name = contactId; }
      }
      const ts = new Date().toISOString();
      // Putting a buyer on a deal IS shopping it to them, so they start as
      // evaluating. That also stands the bot down for them — the deal is
      // yours to work from here.
      offer.deal.investors.push({ contactId, name, status: "evaluating", addedAt: ts, updatedAt: ts });
      offer.deal.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      await appendDealHistory(client, locationId, contactId, "investor_deal_history",
        historyLine(ts, offer.address, "evaluating"), { type: "investor_evaluating", offerId: offer.id, dealId: offer.id, source: "operator", at: ts });
      await syncInvestorDealTag(client, locationId, contactId);
      res.json({ ok: true, offer });
    } catch (err) { fail(res, err); }
  });

  /* ---------- automations: Conversation AI → deal interest ---------- */
  // POST /automations/deal-interest — the target of a GHL workflow's Webhook
  // action, which a Conversation AI bot triggers when a contact expresses
  // interest in a property. Figures out WHICH open deal they were talking
  // about — their recent messages are searched for each deal's street line,
  // in both spelled-out and USPS-abbreviated forms — and links them as an
  // "evaluating" investor: the same write the Deals UI makes, deal-history
  // stamp and tag sync included. Idempotent: a buyer already on the deal is
  // left where they are, unless they had passed and have come back around.
  // Auth is the standard location gate (location_id + location_key in the
  // webhook URL's query string).
  /* ---------- automation: underwrite an inbound text into an offer ---------- */
  // Target of a GHL Workflow: Inbound Message trigger → your filter → Webhook.
  // The workflow decides WHICH texts are worth spending on; this endpoint
  // trusts that decision and runs the whole underwrite in the background.
  //
  //   POST { location_id, location_key, contactId, message, dryRun }
  //   → 202 { ok, jobId }
  //
  // Answers immediately on purpose: a full run takes 2–5 minutes (the Apify
  // Zillow scrapes dominate) and GHL's webhook action will time out long
  // before that. Progress is polled from the GET below and mirrored onto the
  // contact as notes and uw-* tags.
  router.post("/automations/underwrite", async (req, res) => {
    try {
      const b = req.body || {};
      // GHL webhook payloads vary by trigger — accept every shape it sends.
      b.location_id = b.location_id || b.locationId || b.location?.id || b.customData?.location_id;
      const { locationId, client } = resolveLocation(req);

      // Every other endpoint here is read-mostly or operator-driven. This one
      // spends Apify credits and Anthropic tokens on nothing but a location id,
      // which is guessable, so it insists on a real credential.
      //
      // Two ways to satisfy it, because the obvious one is a trap:
      // GHL_LOCATION_KEYS is enforced by resolveLocation on EVERY request to
      // that location, so switching it on to protect this one webhook 403s
      // every custom menu link in the account until each URL gets ?key=
      // appended. AUTO_UNDERWRITE_SECRET guards only this route and costs no
      // migration — it belongs in the workflow's webhook body, nowhere else.
      if (!LOCATION_KEYS[locationId] && !secretOk(secretFrom(req))) {
        // Say WHICH of the two it is. "bad or missing secret" sent the operator
        // to check their env vars, where the secret was set correctly all along
        // — the workflow simply wasn't sending one.
        // Names only, never values. A 403 that just says "nothing arrived"
        // leaves you guessing which of the caller's three transports the other
        // system actually forwards; this says what it really sent, which is
        // the one fact neither end can see on its own.
        return res.status(403).json({
          error: !AUTO_UNDERWRITE_SECRET
            ? "auto-underwrite needs a credential — set AUTO_UNDERWRITE_SECRET on the broker"
            : secretFrom(req)
            ? "the secret sent doesn't match AUTO_UNDERWRITE_SECRET on the broker"
            : "no secret was sent — add it to the webhook as an x-underwrite-secret header, a ?secret= query param, or \"secret\" in a custom JSON body",
          received: {
            queryKeys: Object.keys(req.query || {}),
            bodyKeys: Object.keys(req.body || {}).slice(0, 30),
            customDataKeys: Object.keys(req.body?.customData || {}).slice(0, 30),
            hasSecretHeader: Boolean(req.get("x-underwrite-secret")),
            contentType: req.get("content-type") || null,
          },
        });
      }

      const contactId = String(
        b.contactId || b.contact_id || b.contact?.id || b.customData?.contact_id || ""
      ).slice(0, 64);
      if (!contactId) return res.status(400).json({ error: "contact_id required" });
      const message = pickInboundText(b).slice(0, 4000);
      // An address the workflow already has — from a conversation bot that
      // confirmed the property with the agent, or a contact custom field. When
      // it's present the run trusts it and skips the extraction call entirely.
      const address = String(b.address || b.property_address || b.customData?.address || "").trim();
      const askingPrice = Number(String(b.askingPrice ?? b.asking_price ?? b.customData?.askingPrice ?? "")
        .replace(/[^\d.]/g, "")) || 0;
      // Neither is required. This guard used to demand one of them, which was
      // right before Subject Property existed and wrong after: a workflow that
      // sends only the contact — GHL's default webhook payload, which is what
      // you get when you paste a URL and set no custom body — is now a
      // perfectly good trigger, because the run reads the address off the
      // contact itself.
      //
      // If that field is empty too, the run holds with "no property address"
      // and says so on the contact. A 400 here would instead surface in GHL's
      // execution log as a failed webhook, which describes the workflow rather
      // than the thing that's actually missing.

      const saved = await store.getOfferSettings(locationId);
      // The broker flag decides; the workflow can only opt OUT (a "dryRun"
      // custom-data row set to true). A dry run still does all the work — it
      // just saves a draft instead of an offer. See wantsDryRun for why the
      // default flipped.
      const dryRun = wantsDryRun(b.dryRun ?? b.dry_run ?? b.customData?.dryRun);

      const { skipped, job } = await startUnderwrite({
        client, locationId, saved, store, contactId, message, address, askingPrice, dryRun,
        deps: underwriteDeps({ client, locationId, saved }),
      });
      // A cap hit answers 200, not 4xx: a GHL workflow that gets an error
      // retries, and retrying is exactly what the cap exists to stop.
      if (skipped) return res.json({ ok: true, started: false, skipped });
      res.status(202).json({ ok: true, started: true, jobId: job.id, dryRun: job.dryRun });
    } catch (err) { fail(res, err); }
  });

  // The operator's door into the same underwriter: the Auto-underwrite
  // button on the offer form. The address is typed, so extraction is
  // skipped; the contact is the one picked in the form. Gated like every
  // other console spend (comps pulls, enrich sweeps): by the location, not
  // the webhook secret — this is a person clicking, not a workflow firing.
  //
  // It FILLS the open form rather than making an offer: the job comes back
  // carrying the workspace (comps, grades, ARV, scope, repairs) and the form
  // takes it in place, so the offer on screen stays the one offer.
  //
  //   POST { contactId, address, askingPrice } → 202 { ok, jobId }
  router.reviewMissing = async ({client,locationId,saved,operator=false})=>{
    if(!AUTO_UNDERWRITE_ENABLED || !conversationConfig(saved).enabled || underwriteMode(saved)!=="engine") return null;
    return maybeUnderwriteTierOne({client,locationId,saved,store,operator,deps:{
      reviewOnly:true,startUnderwrite:item=>startUnderwrite({...item,client,locationId,saved,store,reviewOnly:true,dryRun:true})
    }});
  };
  router.post("/automations/underwrite/review-missing",async(req,res)=>{
    try {
      const {locationId,client}=resolveLocation(req);
      const saved=await store.getOfferSettings(locationId);
      const result=await router.reviewMissing({client,locationId,saved,operator:true});
      res.json({ok:true,result});
    }catch(err){fail(res,err);}
  });

  router.post("/automations/underwrite/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const b = req.body || {};
      const contactId = String(b.contactId || "").trim().slice(0, 64);
      const address = String(b.address || "").trim().slice(0, 200);
      if (!contactId) return res.status(400).json({ error: "pick an existing contact first — the run is filed on their record" });
      if (!address) return res.status(400).json({ error: "type the property address first" });
      const askingPrice = Number(String(b.askingPrice ?? "").replace(/[^\d.]/g, "")) || 0;
      const saved = await store.getOfferSettings(locationId);
      const { skipped, job } = await startUnderwrite({
        client, locationId, saved, store, contactId, message: "", address, askingPrice,
        dryRun: false, origin: "operator", fill: true,
        // The buyer-view lines a person took off on the form stay off.
        declined: b.declined && typeof b.declined === "object" ? b.declined : null,
        deps: underwriteDeps({ client, locationId, saved }),
      });
      if (skipped) return res.status(409).json({ error: skipped });
      res.status(202).json({ ok: true, started: true, jobId: job.id });
    } catch (err) { fail(res, err); }
  });

  // The offer form's other button (Matt, 2026-10-29): Bricked.ai instead of
  // our own run. One lookup on the typed address, answered in the request
  // (well under the 2–5 minutes a run takes): its ARV, repairs and report go
  // back to the form, which fills them in. Nothing is made, noted or sent.
  // Needs only the key — pressing it is the ask, so brickedOnDrafts doesn't
  // gate it — and no contact, since Bricked reads nothing of theirs.
  // `work`: what needs doing, which is all Bricked prices repairs from.
  //
  //   POST { address, work? } → { ok, bricked, arv, repairs, sqft }
  router.post("/bricked", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const b = req.body || {};
      const address = String(b.address || "").trim().slice(0, 200);
      const work = String(b.work || "").trim().slice(0, 1200);
      if (!address) return res.status(400).json({ error: "type the property address first" });
      if (!parseUsAddress(address).houseNo) return res.status(400).json({ error: "the address needs its house number — Bricked would price some other house on the street" });
      const saved = await store.getOfferSettings(locationId);
      const apiKey = String(saved?.brickedApiKey || "").trim();
      if (!apiKey) return res.status(400).json({ error: "no Bricked API key — add it in Settings → Connections" });
      let read;
      try {
        read = await brickedProperty(address, { apiKey, ...(work ? { repairs: work } : {}) });
      } catch (e) {
        return res.status(502).json({ error: `Bricked.ai: ${String(e?.message || e).slice(0, 160)}` });
      }
      if (!(read.arv > 0) && !(read.asIs > 0)) return res.status(404).json({ error: "Bricked.ai had no value for this address" });
      const { bricked } = brickedPartial(read);
      res.json({ ok: true, bricked, arv: read.arv > 0 ? read.arv : null, repairs: read.repairs, sqft: read.subject?.sqft || null });
    } catch (err) { fail(res, err); }
  });

  // The quiet backtest (2026-10-02): re-underwrite real houses with the
  // buyer-view checks forced on and leave no trace — no tag or note on the
  // contact, no draft, no offer, no event. Each is a fill run, so the job
  // carries the snapshot, the checks and the numbers before them; poll each
  // with GET /automations/underwrite?jobId=. Costs what an underwrite costs
  // (Apify + the photo scan), so it's a person's button, capped at 40.
  //
  //   POST { items: [{ address, contactId?, askingPrice? }] } → 202 { ok, jobs: [{ address, jobId, skipped }] }
  router.post("/automations/underwrite/backtest", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const items = (Array.isArray(req.body?.items) ? req.body.items : []).slice(0, 40)
        .map((it) => ({
          address: String(it?.address || "").trim().slice(0, 200),
          contactId: String(it?.contactId || "backtest").trim().slice(0, 64),
          askingPrice: Number(String(it?.askingPrice ?? "").replace(/[^\d.]/g, "")) || 0,
        }))
        .filter((it) => it.address);
      if (!items.length) return res.status(400).json({ error: "send items: [{ address }]" });
      const saved = await store.getOfferSettings(locationId);
      const jobs = [];
      for (const it of items) {
        const { skipped, job } = await startUnderwrite({
          client, locationId, saved, store, contactId: it.contactId, message: "", address: it.address, askingPrice: it.askingPrice,
          dryRun: true, origin: "operator", fill: true, quiet: true, forceChecks: true,
          deps: underwriteDeps({ client, locationId, saved }),
        });
        jobs.push({ address: it.address, jobId: job?.id || null, skipped: skipped || null });
      }
      res.status(202).json({ ok: true, jobs });
    } catch (err) { fail(res, err); }
  });

  router.get("/automations/underwrite", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const one = req.query.jobId ? getUnderwriteJob(String(req.query.jobId)) : null;
      if (req.query.jobId) {
        if (!one || one.locationId !== locationId) return res.status(404).json({ error: "no such job" });
        return res.json({ ok: true, job: publicUnderwriteJob(one) });
      }
      res.json({
        ok: true,
        enabled: AUTO_UNDERWRITE_ENABLED,
        jobs: listUnderwriteJobs(locationId).map(publicUnderwriteJob),
      });
    } catch (err) { fail(res, err); }
  });

  router.post("/automations/underwrite/:id/cancel", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const job = getUnderwriteJob(req.params.id);
      if (!job || job.locationId !== locationId) return res.status(404).json({ error: "no such job" });
      res.json({ ok: true, canceled: cancelUnderwriteJob(job.id) });
    } catch (err) { fail(res, err); }
  });

  // Run a held or failed underwrite again — the strip's Retry button.
  //
  //   POST { jobId }                                   → 202 { ok, jobId }
  //   POST { contactId, address, askingPrice, replaceOfferId }  (no job in memory)
  //   … plus anyKind: true — Today's "Underwrite anyway" on a not-single-family
  //   hold, which runs it past that one hold
  //
  // Jobs live in memory, so after a redeploy the strip's rows are gone but the
  // contact and address aren't; the second shape restarts from those. Gated by
  // the location like the form's /run — a person pressing a button, not a
  // workflow firing — and it still counts against the daily cap.
  router.post("/automations/underwrite/retry", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const b = req.body || {};
      let args;
      if (b.jobId) {
        const prior = getUnderwriteJob(String(b.jobId));
        if (!prior || prior.locationId !== locationId) {
          return res.status(404).json({ error: "that run is no longer in memory (the broker restarted) — start it again from the contact" });
        }
        if (prior.status === "queued" || prior.status === "running") return res.status(409).json({ error: "that run is still going" });
        // A person pressed it: the full machine, even with draft only on.
        args = { ...retryUnderwriteArgs(prior), full: true };
      } else {
        args = {
          contactId: String(b.contactId || "").trim().slice(0, 64),
          message: (pickInboundText(b) || "").slice(0, 4000),
          address: String(b.address || "").trim().slice(0, 200),
          askingPrice: Number(String(b.askingPrice ?? "").replace(/[^\d.]/g, "")) || 0,
          dryRun: wantsDryRun(b.dryRun),
          origin: "workflow",
          replaceOfferId: b.replaceOfferId ? String(b.replaceOfferId) : null,
          anyKind: b.anyKind === true,
          full: true,
        };
        if (!args.contactId) return res.status(400).json({ error: "contactId or jobId required" });
      }
      const saved = await store.getOfferSettings(locationId);
      // { bricked: true }: priced by Bricked the way the conversation's run is
      // (consoleRunIsFull), not the full Zillow machine.
      if (!b.jobId) args.full = consoleRunIsFull({ bricked: b.bricked, saved });
      const { skipped, job } = await startUnderwrite({
        client, locationId, saved, store, ...args,
        deps: underwriteDeps({ client, locationId, saved }),
      });
      if (skipped) return res.status(409).json({ error: skipped });
      if (b.jobId && job) {
        const prior = getUnderwriteJob(String(b.jobId));
        if (prior && prior !== job) prior.retriedAs = job.id;
      }
      res.status(202).json({ ok: true, started: true, jobId: job.id });
    } catch (err) { fail(res, err); }
  });

  /* ---------- Conversation AI ---------- */
  // The bot that answers inbound texts from listing agents and investors,
  // tuned on the console's Conversation AI tab. See ghl-broker/reply-agent.js
  // for what it will and won't do on its own.

  // The broker's own moves an intent rule can trigger, bound to the request.
  // Each is best-effort from the caller's side: conversation-actions.js
  // records an outcome per action and never throws.
  // When an auto-underwrite lands an offer, the Conversation AI floats the
  // number to the agent (a draft in the outbox unless realm_check is
  // allowlisted). Same hook for both doors into the underwriter.
  const underwriteDeps = ({ client, locationId, saved }) => ({
    createOffer: createOfferFromRequest,
    // Numbers landed. Their read before our price: if the agent hasn't told
    // us what they think it's worth and costs, float our ARV/rehab read to
    // draw it out; if they have, float the cash number. The choice and its
    // outcome are remembered on the offer so the follow-up can find it.
    onOfferCreated: async ({ offer: created, job = null }) => {
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      let events = [];
      try { events = await store.listContactEvents(locationId, created.contactId, { limit: 200 }); } catch { events = []; }
      // The run's own verdict rides on the offer from here, so the realm
      // check's readiness sees the same confidence this decision did.
      const offer = job && !created.autoUnderwrite
        ? { ...created, autoUnderwrite: { passed: !job.held?.length, compsUsedCount: job.compsUsed?.length || 0 } }
        : created;
      // Automatic pricing went off while this run was going: nothing leaves,
      // unless it is the number they already have.
      if (await numberWaits({ client, store, locationId, saved: fresh, contactId: offer.contactId, offer })) { console.log(`nothing sent for ${offer.id}: ${WAITS_FOR_PERSON_LINE}`); return; }

      const cfg = conversationConfig(fresh);
      const so = cfg.parties.agent.sendOffer;
      // A high-stakes house without their read or eyes on it floats a range
      // and sends no paper by itself (shared/number-stance.js).
      const stance = await floatStanceFor({ store, offer, config: cfg, dossier: propertyDossier(events, offer.address) });
      // A confident underwrite leads with the NUMBER in conversation — "based
      // on our analysis we can likely do around 450ish" — and the paper waits
      // for their answer (a yes sends it). Not confident: the old order.
      const direct = Boolean(job && directLetter(offer, so, fresh));
      const directBy = offer.pricing?.grade === "B" ? "grade_b" : "grade_a";
      const leadWithNumber = !direct && leadsWithNumber({ offer, job, config: cfg, stance });

      // The offer itself, unattended — only for a CLEAN underwrite (status
      // "new", not a gate-held draft), only to an agent who has already
      // talked to us, only inside the auto-send hours, and only when the
      // number isn't being floated first. Anything else falls through to the
      // float below.
      // An offer priced on the agent's own numbers (our comps were thin), or a
      // rough first pass priced past a hold, is a number to float, never paper
      // that sends itself.
      const agentNumbers = !sendsItselfOnClear(offer, { stance });
      // You stopped the bot on them (shared/bot-hold.js): the letter doesn't
      // send itself and isn't queued for the retry. The float below waits
      // too, so the offer stays "priced, not floated" until you Resume.
      const stoppedHere = so.onClearUnderwrite && cfg.enabled && CARD_SENDS_ENABLED
        ? await holdFor({ store, locationId, contactId: offer.contactId, offerId: offer.id }) : null;
      if (stoppedHere?.held) console.log(`clean-underwrite send waiting for ${offer.id}: ${holdLine(stoppedHere)}`);
      else if (so.onClearUnderwrite && (direct || (!so.directGradeAFrom && offer.pricing?.grade !== "B" && !leadWithNumber)) && !agentNumbers && cfg.enabled && CARD_SENDS_ENABLED && effectiveStatus(offer) === "new" && !offer.deal) {
        const why = await (async () => {
          const drafts = await store.listReplyDrafts(locationId, { contactId: offer.contactId, limit: 40 }).catch(() => []);
          if (!drafts.some((d) => d.inbound)) return "they have never replied to us";
          // The float gate (shared/float-hold.js, 2026-11-23): a house they
          // called done, or our condition question still unanswered.
          const held = floatHold({ drafts, address: offer.address, now: Date.now() });
          if (held) return held.why;
          const dueAt = nextSendTime({ now: Date.now(), delayMs: 0, quietHours: machineHours(cfg.autoSend) });
          if (Date.parse(dueAt) - Date.now() > 60000) return `outside the auto-send hours (next window ${dueAt})`;
          if (!machineWorksOn(cfg, Date.now())) return "a weekend or a day off";
          return null;
        })();
        if (!why) {
          const r = await conversationDeps({ client, locationId, saved: fresh }).sendOfferDocs({ contactId: offer.contactId, offerId: offer.id, addressHint: offer.address, unattended: true, ...(direct ? { by: directBy } : {}) });
          if (r.ok && !r.dryRun && !r.unchanged) {
            console.log(`offer ${offer.id} sent itself after a clean underwrite (${r.channels.join("+")})`);
            await createContactNote(client, offer.contactId, { body: `Sent our offer on ${offer.address} (${fmtMoney(offer.cashAmount)}) automatically after a clean underwrite — ${r.channels.join(" + ")}.` }).catch(() => {});
            return;
          }
          console.log(`clean-underwrite send skipped for ${offer.id}: ${r.reason || (r.dryRun ? "sends off" : "already sent")}`);
          if (r.dryRun) await markSendPending(offer.id, "sends were off", direct ? { by: directBy } : {});
          if (r.unread || r.threadUnread || r.waitingAgent) {
            await markSendPending(offer.id, r.reason, direct ? { by: directBy } : {});
            return;
          }
          if (r.stopped || r.unchanged) return;
          if (direct) {
            if (!r.ok) await markPaperHeld(await store.getOffer(offer.id), { reason: r.reason || "direct letter held" });
            return;
          }
        } else {
          console.log(`clean-underwrite send skipped for ${offer.id}: ${why}`);
          await markSendPending(offer.id, why, direct ? { by: directBy } : {});
          if (direct) return;
        }
      }

      await floatNumber({ client, locationId, fresh, offer, events, leadWithNumber });
    },
    // The run held. If we promised this agent a number, don't wait for the
    // nightly sweep to ask what clears it (driver.promises, off by default).
    onHeld: async ({ offer }) => {
      if (!offer?.contactId) return;
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      if (!conversationConfig(fresh).driver?.promises?.enabled) return;
      await driveOpenPromises({
        client, locationId, saved: fresh, store, sendsEnabled: CARD_SENDS_ENABLED,
        deps: conversationDeps({ client, locationId, saved: fresh }), only: offer.contactId,
      });
    },
  });

  // Our number, floated in conversation: their read first unless they have
  // given it (or the underwrite was confident). One path for a finished
  // underwrite (onOfferCreated) and for a promised number the driver sends
  // (promise-driver.js), so both honour the same guards.
  async function floatNumber({ client, locationId, fresh, offer, events = null, leadWithNumber = false }) {
    // Paper beats a first pass: with a written offer already out on this
    // house, a "rough number, not underwritten yet" text undercuts it. Lisa
    // Shilling, 2026-09-15: the queued run landed an hour after the written
    // 425,750 and floated 473k.
    const book = await store.listOffers(locationId, { contactId: offer.contactId, limit: 50, lean: true }).catch(() => []);
    const out = paperAlreadyOut(book, { address: offer.address, offerId: offer.id });
    if (out) {
      console.log(`float skipped for ${offer.id}: our offer on ${offer.address} already went out (${out.id})`);
      await markFloatSkipped(offer.id, "realm_check", "our offer there has already gone out");
      await createContactNote(client, offer.contactId, {
        body: `Underwrote ${offer.address} at ${fmtMoney(offer.cashAmount)}, but our offer there has already gone out${out.cashAmount ? ` at ${fmtMoney(out.cashAmount)}` : ""} — nothing was texted. Yours to decide whether to revise it.`,
      }).catch(() => {});
      return { skipped: "our offer there has already gone out", kind: null, job: null };
    }
    const timeline = events || await store.listContactEvents(locationId, offer.contactId, { limit: 200 }).catch(() => []);
    const kind = chooseProactiveKind({ events: timeline, address: offer.address, leadWithNumber, rough: isRoughNumber(offer) });
    const r = await startProactive({
      client, locationId, saved: fresh, store, contactId: offer.contactId, kind,
      offer, sendsEnabled: CARD_SENDS_ENABLED, deps: conversationDeps({ client, locationId, saved: fresh }),
    });
    // A float that stood down because a reply is waiting on a person is not a
    // dead end: it stays "priced, not floated", so the timers (or the driver)
    // float it once that row is dealt with. Any other skip is filed with why.
    // So is a stop (shared/bot-hold.js): it floats after Resume.
    if (r.skipped && (r.blocked || r.held || r.waitsForYou)) console.log(`${kind} waiting for ${offer.id}: ${r.waitsForYou ? WAITS_FOR_PERSON_LINE : r.skipped}`);
    else if (r.skipped) { console.log(`${kind} skipped for ${offer.id}: ${r.skipped}`); await markFloatSkipped(offer.id, kind, r.skipped); }
    // A listed house asks the seller's number first: that went as a take check.
    else await markProactive(offer.id, r.job?.outbound || kind);
    if (r.noFit) await noFitPass({ client, locationId, fresh, offer, fit: r.noFit });
    if (r.raise) {
      await createContactNote(client, offer.contactId, {
        body: `Underwrote ${offer.address} at ${fmtMoney(offer.cashAmount)}, above the ${fmtMoney(r.raise.amount)} we last texted there — nothing was texted. Yours to decide whether to go up (Float on the offer sends it).`,
      }).catch(() => {});
    }
    return { skipped: r.skipped || null, blocked: r.blocked || null, held: r.held || null, kind, job: r.job || null };
  }

  // A listed house where ours is far under the seller's number (or the list
  // price) before we ever said one (shared/number-stance.js listedFit,
  // 2026-10-15). No number goes: a polite no-fit asks for other fixers, and
  // `offer.noFit` puts a row on Today so Matt can price it by hand. Never
  // we_passed: the house stays open.
  async function noFitPass({ client, locationId, fresh, offer, fit }) {
    if (!offer?.id || !fit) return null;
    try {
      const full = await store.getOffer(offer.id);
      if (full && !full.noFit) {
        full.noFit = { at: new Date().toISOString(), theirs: Math.round(fit.theirs) || 0, source: fit.source || "", ratio: fit.ratio != null ? Math.round(fit.ratio * 1000) / 1000 : null, ours: Math.round(Number(full.cashAmount) || 0) };
        await store.updateOffer(full.id, full);
      }
    } catch (e) { console.error(`offers: no-fit stamp failed for ${offer.id}: ${e.message}`); }
    await markFloatSkipped(offer.id, "realm_check", `${noFitLine(fit)} — a polite no-fit instead of a number`);
    const r = await startProactive({
      client, locationId, saved: fresh, store, contactId: offer.contactId, kind: "kind_pass", offer,
      subject: { address: offer.address, why: "too_far" }, sendsEnabled: CARD_SENDS_ENABLED, deps: conversationDeps({ client, locationId, saved: fresh }),
    }).catch((e) => ({ skipped: String(e?.message || e).slice(0, 120) }));
    if (r?.skipped) console.log(`no-fit note skipped for ${offer.id}: ${r.skipped}`);
    return r;
  }

  // Every conversation's last message, newest first, straight from GHL — one
  // paged read for the whole location (100 a page, up to 1,000), cached ten
  // minutes so the offers table doesn't re-read it on every load. Without the
  // conversations scope it answers empty and the column falls back to the
  // app's own record.
  const ghlActivityCache = new Map();   // locationId -> { ts, byContact }
  const GHL_ACTIVITY_TTL_MS = 10 * 60000;
  async function ghlLastMessages(client, locationId, { pages = 10 } = {}) {
    const hit = ghlActivityCache.get(locationId);
    if (hit && Date.now() - hit.ts < GHL_ACTIVITY_TTL_MS) return hit.byContact;
    const { searchConversations } = await import("../ghl.js");
    const byContact = new Map();
    let after = null;
    for (let i = 0; i < pages; i++) {
      const { conversations } = await searchConversations(client, locationId, { limit: 100, ...(after ? { startAfterDate: after } : {}) });
      for (const c of conversations) {
        const raw = Number(c?.lastMessageDate);
        const at = Number.isFinite(raw) && raw > 0 ? new Date(raw) : new Date(c?.lastMessageDate || "");
        if (!c?.contactId || Number.isNaN(at.getTime())) continue;
        const prev = byContact.get(c.contactId);
        if (prev && prev.at >= at.toISOString()) continue;
        byContact.set(c.contactId, { at: at.toISOString(), dir: String(c.lastMessageDirection || "").toLowerCase() === "inbound" ? "in" : "out" });
      }
      if (conversations.length < 100) break;
      const last = conversations[conversations.length - 1];
      after = Number(last?.lastMessageDate) || Date.parse(last?.lastMessageDate || "") || null;
      if (!after) break;
    }
    ghlActivityCache.set(locationId, { ts: Date.now(), byContact });
    return byContact;
  }

  // Whether the machine sends on its own today: not a weekend the page
  // keeps, not a day off (autoSend.offDays). A written offer it sends by
  // itself waits for the next working day like its texts (2026-11).
  function machineWorksOn(cfg, t) {
    return machineWorkday(t, { weekends: cfg.autoSend.weekends || "all", offDays: cfg.autoSend.offDays || [], tz: machineHours(cfg.autoSend).timeZone || "UTC" });
  }

  // A clean offer that couldn't send itself yet (after hours, sends paused,
  // no reply on record, a weekend or a day off) — remembered so the tick can
  // try again.
  async function markSendPending(offerId, reason, { by = "underwrite" } = {}) {
    try {
      const full = await store.getOffer(offerId);
      if (!full) return;
      full.autoSendPending = { reason: dealStr(reason, 160), at: new Date().toISOString(), by };
      await store.updateOffer(full.id, full);
    } catch (e) { console.error(`send-pending mark ${offerId}: ${e.message}`); }
  }

  // The retry, on the broker's 15-minute tick. Same conditions as the first
  // try (the switch, the bot, the broker's send gate, a reply on record, the
  // auto-send hours) and still only a "new" offer; a week-old pending send,
  // a moved-on offer, or an ambiguous pick is dropped instead.
  const SEND_RETRY_DAYS = 7;
  router.retryPendingOfferSends = async ({ client, locationId, now = Date.now(), limit = 10 }) => {
    const fresh = (await store.getOfferSettings(locationId)) || {};
    const cfg = conversationConfig(fresh);
    if (!cfg.enabled || !CARD_SENDS_ENABLED) return { sent: 0, checked: 0 };
    const dueAt = nextSendTime({ now, delayMs: 0, quietHours: machineHours(cfg.autoSend) });
    if (Date.parse(dueAt) - now > 60000) return { sent: 0, checked: 0 };
    // Not on a weekend the page keeps, or a day off: it waits for the next working day.
    if (!machineWorksOn(cfg, now)) return { sent: 0, checked: 0 };
    // Only the offers waiting to send, not the newest 300 whole documents
    // (store.listPendingOfferSends, 2026-11-09).
    const waiting = (await store.listPendingOfferSends(locationId, { limit: 300 })).filter((o) =>
      Number.isFinite(Date.parse(o?.autoSendPending?.at)) && !o.deal);
    const pending = pendingBatch(waiting, limit, now);
    let sent = 0;
    for (const offer of pending) {
      const heldFor = offer.autoSendPending.reason;
      const directBy = offer.autoSendPending.by;
      const direct = ["grade_a","grade_b"].includes(directBy);
      const clear = async (patch = {}) => {
        const full = await store.getOffer(offer.id);
        if (!full) return;
        delete full.autoSendPending;
        await store.updateOffer(full.id, { ...full, ...patch });
      };
      // Queued before anyone checked the number (automatic pricing has gone
      // off since). An agent's own yes ("audit") is exempt and still goes, and
      // so does a number they have. A thread that can't be read is tried again.
      const unchecked = await numberWaits({ client, store, locationId, saved: fresh, contactId: offer.contactId, offer });
      if (unchecked === "unread") continue;
      if (unchecked) { await clear({ autoSendGaveUp: { reason: WAITS_FOR_PERSON_LINE, at: new Date(now).toISOString() } }); continue; }
      // A clean-underwrite send needs its switch; one the nightly audit
      // queued (the agent said the number works and nothing went) rides on
      // the realm-yes rule instead, and goes at the morning's first open minute.
      if (!cfg.parties.agent.sendOffer.onClearUnderwrite && offer.autoSendPending.by !== "audit") continue;
      const okStatus = offer.autoSendPending.by === "audit" ? ["new", "sent"].includes(effectiveStatus(offer)) : effectiveStatus(offer) === "new";
      if (!okStatus || now - Date.parse(offer.autoSendPending.at) > SEND_RETRY_DAYS * 86400000) { await clear(); continue; }
      const drafts = await store.listReplyDrafts(locationId, { contactId: offer.contactId, limit: 40 }).catch(() => []);
      if (!drafts.some((d) => d.inbound)) continue;
      // The float gate (shared/float-hold.js): it stays pending, and its week runs.
      if (floatHold({ drafts, address: offer.address, now })) continue;
      // Stopped (shared/bot-hold.js): it stays pending, and its week runs.
      if ((await holdFor({ store, locationId, contactId: offer.contactId, offerId: offer.id, now })).held) continue;
      const r = await conversationDeps({ client, locationId, saved: fresh }).sendOfferDocs({ contactId: offer.contactId, offerId: offer.id, addressHint: offer.address, unattended: true, ...(direct ? { by: directBy } : {}) });
      if (r.ok && r.dryRun) continue;
      // Its opt-out check couldn't be read (GHL or the store had a bad moment):
      // it stays pending, and its week runs.
      if (!r.ok && (r.unread || r.threadUnread || r.waitingAgent)) continue;
      if (r.ok) {
        await clear();
        if (!r.unchanged) {
          sent++;
          console.log(`offer ${offer.id} sent itself on retry (${(r.channels || []).join("+")})`);
          await createContactNote(client, offer.contactId, { body: `Sent our offer on ${offer.address} (${fmtMoney(offer.cashAmount)}) automatically — it was held earlier (${heldFor}).` }).catch(() => {});
        }
      } else {
        await clear({ autoSendGaveUp: { reason: dealStr(r.reason, 160), at: new Date(now).toISOString() } });
      }
    }
    return { sent, checked: pending.length };
  };

  // Offers on Grok's numbers (grok-offers.js): every tick for new houses, and a
  // person's own list for older ones. POST { ids, dryRun } — a dry run unless dryRun: false.
  // Why the machine may send nothing right now, or "": the bot off, the broker's send switch, the hours, a day off.
  const machineMaySend = (cfg, t) => {
    if (!cfg.enabled || !CARD_SENDS_ENABLED) return "sends are off";
    if (Date.parse(nextSendTime({ now: t, delayMs: 0, quietHours: machineHours(cfg.autoSend) })) - t > 60000) return "outside the sending hours";
    return machineWorksOn(cfg, t) ? "" : "a weekend or a day off";
  };
  const grokForm = (o, n) => ({ contactId: o.contactId, inputs: { address: o.address, arv: n.arv, repairs: n.rehab, askingPrice: n.asking, ...(n.capped ? { priceOverride: n.amount } : {}) },
    snapshot: { ...o.draft, inputs: { ...o.draft.inputs, address: o.address, arv: n.arv, repairs: n.rehab }, grokApplied: true } });
  router.sendGrokOffers = async ({ client, locationId, now = Date.now(), ids = null, dryRun = false }) => {
    const saved = (await store.getOfferSettings(locationId)) || {};
    const cfg = conversationConfig(saved);
    return sendGrokOffers({ store, locationId, saved, ids, dryRun, now, deps: {
      canSend: (t) => machineMaySend(cfg, t),
      turnedDown: (o) => houseTurnedDown({ client, locationId, contactId: o.contactId, address: o.address,
        rehab: (o.draft?.grok || o.grokOffer)?.rehab, notes: (o.draft?.grok || o.snapshot?.grok)?.notes, aiApiKey: saved.aiApiKey }),
      publish: async (o, n) => (await createOfferFromRequest({ locationId, client, existing: o, promote: true,
        grokOffer: { amount: n.amount, arv: n.arv, rehab: n.rehab, jobId: o.draft.grok.jobId },
        body: grokForm(o, n) })).offer,
      send: (o) => conversationDeps({ client, locationId, saved }).sendOfferDocs({ contactId: o.contactId, offerId: o.id, addressHint: o.address, unattended: true, by: "grok", channels: ["email", "sms"], docs: ["image", "pdf"] }),
    } });
  };
  // "We took another look" (another-look.js): houses whose agent we told we're passing. The tick
  // reads threads; an offer leaves on a person's Send, or by itself with grokOffers.anotherLook on.
  router.readAnotherLooks = async ({ client, locationId }) => {
    const saved = (await store.getOfferSettings(locationId)) || {};
    return readAnotherLooks({ store, locationId, saved, deps: {
      optedOut: async (o) => Boolean(await optedOutFor({ store, locationId, contactId: o.contactId, readContact: (id) => getContact(client, id), optOutTags: optOutTagsOf(conversationConfig(saved)), strict: true })),
      turnedDown: (o) => houseTurnedDown({ client, locationId, contactId: o.contactId, address: o.address, rehab: o.draft.grok.rehab, notes: o.draft.grok.notes, toldPass: true, aiApiKey: saved.aiApiKey }),
    } });
  };
  router.sendAnotherLooks = async ({ client, locationId, now = Date.now() }) => {
    const saved = (await store.getOfferSettings(locationId)) || {};
    const cfg = conversationConfig(saved);
    return sendAnotherLooks({ store, locationId, saved, now, deps: {
      canSend: (t) => machineMaySend(cfg, t),
      // Before the house is reopened: someone you stopped the bot on, or who opted out, keeps the close.
      // A stop of yours can be lifted, so it only waits; an opt-out is kept on the row.
      blocked: async (o) => {
        const hold = await holdFor({ store, locationId, contactId: o.contactId });
        if (hold.held) return { why: holdLine(hold), wait: true };
        return (await optedOutFor({ store, locationId, contactId: o.contactId, readContact: (id) => getContact(client, id), optOutTags: optOutTagsOf(cfg), strict: true })) ? { why: "they asked us to stop" } : null;
      },
      publish: async (o, n) => (await createOfferFromRequest({ locationId, client, existing: o, promote: true,
        grokOffer: { amount: n.amount, arv: n.arv, rehab: n.rehab, jobId: o.draft.grok.jobId, anotherLook: true },
        body: grokForm(o, n) })).offer,
      send: (o, message) => conversationDeps({ client, locationId, saved }).sendOfferDocs({ contactId: o.contactId, offerId: o.id, addressHint: o.address, unattended: true, by: "grok", channels: ["email", "sms"], docs: ["image", "pdf"], message }),
    } });
  };
  router.get("/automations/another-look", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      res.json({ ...(await listAnotherLook({ store, locationId, saved })), auto: anotherLookSendsOn(saved) });
    } catch (err) { fail(res, err); }
  });
  router.post("/automations/another-look/:id/send", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      if (!CARD_SENDS_ENABLED) return res.status(409).json({ error: "Sends are off on the broker." });
      const saved = (await store.getOfferSettings(locationId)) || {};
      res.json(await sendAnotherLook({ store, locationId, saved, id: req.params.id, amount: req.body?.amount, message: req.body?.message, deps: {
        publish: async (o, n) => (await createOfferFromRequest({ locationId, client, existing: o, promote: true, body: grokForm(o, n) })).offer,
        send: async (offer, message) => {
          const r = await sendOfferDocs({ locationId, client, offer, message, channels: ["sms", "email"], docKeys: ["image"], live: true });
          await afterHandSend({ locationId, client, offer, channels: ["sms", "email"], docKeys: ["image"] });
          return r;
        },
      } }));
    } catch (err) { fail(res, err); }
  });
  router.post("/automations/another-look/:id/leave", async (req, res) => {
    try { res.json(await leaveAnotherLook({ store, locationId: resolveLocation(req).locationId, id: req.params.id })); } catch (err) { fail(res, err); }
  });
  router.post("/automations/grok-offers", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).slice(0, 100) : null;
      const dryRun = req.body?.dryRun !== false;
      if (!dryRun && !ids?.length) return res.status(400).json({ error: "ids required" });
      res.json({ ok: true, dryRun, ...(await router.sendGrokOffers({ client, locationId, ids, dryRun })) });
    } catch (err) { fail(res, err); }
  });

  // The written offer after a float nobody answered (shared/paper-follows.js).
  // Matt, 2026-10-02: "send them our offer in the official email text form so
  // that they have it in front of them" — 114 numbers floated in 30 days, 35
  // put in writing. After `afterFloat.silenceHours` working hours of silence
  // the letter goes by text and email "for your records": once per offer,
  // inside the auto-send hours, at most `dailyCap` a day, never to a stopped
  // thread, and only on the house's current offer. The claim is written before
  // the send so a crash or a second tick can't send it twice.
  // `afterFloat.onNeutral` (2026-10-08): the same send, on the same claim and
  // cap, after an ANSWER that wasn't a pass, a counter, an opt-out or a sold
  // house (paperAfterAnswerDue) — and, after an answer, never to a contact
  // GHL has on do-not-disturb or a bot-off tag.
  const PAPER_CURSOR = "paperAfterFloat";
  router.sendPaperAfterSilence = async ({ client, locationId, now = Date.now(), limit = 5 }) => {
    const fresh = (await store.getOfferSettings(locationId)) || {};
    const cfg = conversationConfig(fresh);
    const af = cfg.parties.agent.sendOffer.afterFloat;
    if (!cfg.enabled || !af?.enabled || !CARD_SENDS_ENABLED) return { sent: 0, checked: 0 };
    const dueAt = nextSendTime({ now, delayMs: 0, quietHours: machineHours(cfg.autoSend) });
    if (Date.parse(dueAt) - now > 60000) return { sent: 0, checked: 0 };
    // Not on a weekend the page keeps, or a day off (autoSend.offDays): it waits for the next working day.
    if (!machineWorksOn(cfg, now)) return { sent: 0, checked: 0 };
    const day = new Date(now).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
    const cur = await store.getJobCursor?.(locationId, PAPER_CURSOR).catch(() => null);
    let today = cur?.doc?.day === day ? Number(cur.doc.count) || 0 : 0;
    if (today >= af.dailyCap) return { sent: 0, checked: 0, capped: true };
    const oldest = now - (PAPER_FLOAT_MAX_DAYS + 1) * 86400000;
    // Which row is current on each house comes off the lean book; the whole
    // document only for the floats still waiting on paper
    // (store.listPendingOfferSends, 2026-11-09). It used to read the newest
    // 300 whole documents every tick.
    const [book, waiting] = await Promise.all([
      store.listOffers(locationId, { limit: 300, lean: true }),
      store.listPendingOfferSends(locationId, { limit: 300, floatedSince: new Date(oldest).toISOString() }),
    ]);
    const current = new Set(currentOffers(book).map((o) => o.id));
    const candidates = waiting.filter((o) => current.has(o.id) && !o.deal && !o.paperAfterFloat && !paperWent(o)
      && Date.parse(o.proactive?.realmCheckAt || "") > oldest && ["new", "sent"].includes(effectiveStatus(o)));
    let sent = 0;
    let checked = 0;
    for (const offer of candidates) {
      if (sent >= limit || today >= af.dailyCap) break;
      checked++;
      const [drafts, events] = await Promise.all([
        store.listReplyDrafts(locationId, { contactId: offer.contactId, limit: 30 }).catch(() => []),
        store.listContactEvents(locationId, offer.contactId, { limit: 200 }).catch(() => []),
      ]);
      // Silence first; then (onNeutral, 2026-10-08) an answer that wasn't a
      // pass — "can't answer for the seller", or a yes on a rough number.
      // A high-stakes house in range mode gets no paper by machine (shared/number-stance.js).
      const stance = cfg.parties.agent.realmCheck?.highStakes?.enabled
        ? await floatStanceFor({ store, offer, config: cfg, dossier: propertyDossier(events, offer.address) }) : null;
      const quiet = paperAfterSilenceDue({ offer, drafts, events, silenceHours: af.silenceHours, withFloat: af.withFloat, stance, now });
      const answered = !quiet.due && af.onNeutral ? paperAfterAnswerDue({ offer, drafts, events, stance, now }) : null;
      const due = quiet.due ? quiet : answered;
      if (!due?.due) continue;
      // They unsubscribed, or a person stopped the bot on them (shared/bot-hold.js): nothing goes.
      if (events.some((e) => e?.type === "unsubscribed")) continue;
      if ((await holdFor({ store, locationId, contactId: offer.contactId, offerId: offer.id, now })).held) continue;
      // After an answer, GHL's word too: do-not-disturb, or a bot-off tag.
      if (answered?.due) {
        let contact = null;
        try { contact = await getContact(client, offer.contactId); } catch { contact = null; }
        if (!contact || smsUnsubscribed(contact)) continue;
        const botOff = (cfg.routing?.botOffTags || []).map((t) => String(t).toLowerCase());
        if ((contact.tags || []).some((t) => botOff.includes(String(t).toLowerCase()))) continue;
      }
      const claim = { at: new Date(now).toISOString(), floatAt: due.floatAt, status: "sending", ...(answered?.due ? { after: answered.kind } : {}) };
      const before = await store.getOffer(offer.id);
      if (!before || before.paperAfterFloat) continue;
      await store.updateOffer(before.id, { ...before, paperAfterFloat: claim });
      const r = await conversationDeps({ client, locationId, saved: fresh }).sendOfferDocs({
        contactId: offer.contactId, addressHint: offer.address, offerId: offer.id, unattended: true,
        channels: ["sms", "email"], forRecord: true, by: answered?.due ? "after_answer" : "after_float",
      }).catch((e) => ({ ok: false, reason: String(e?.message || e) }));
      const status = r.ok ? (r.dryRun ? "dry" : r.unchanged ? "already" : "sent") : r.held ? "held" : "refused";
      // Read again: the send wrote its ledger onto the offer.
      const after = await store.getOffer(offer.id);
      // A thread GHL wouldn't read is a hiccup, not an answer: try again next tick.
      // So is an opt-out check that couldn't be read (`unread`, 2026-12-05).
      const retry = !r.ok && (r.unread || /couldn't read the thread/.test(String(r.reason || "")));
      if (after) {
        const { paperAfterFloat: _claim, ...rest } = after;
        await store.updateOffer(after.id, retry ? rest : { ...rest, paperAfterFloat: { ...claim, status, ...(r.reason ? { reason: dealStr(r.reason, 160) } : {}), channels: r.channels || [] } });
      }
      if (status !== "sent") { console.log(`paper after float on ${offer.id}: ${status}${r.reason ? ` (${r.reason})` : ""}`); continue; }
      sent++;
      today++;
      await store.setJobCursor?.(locationId, PAPER_CURSOR, { at: new Date(now).toISOString(), doc: { day, count: today } }).catch(() => {});
      await createContactNote(client, offer.contactId, {
        body: `Sent our written offer on ${offer.address} (${fmtMoney(offer.cashAmount)}) by ${(r.channels || []).join(" and ")} for their records — ${answered?.due
          ? (answered.kind === "yes" ? "they said the number works." : "they answered the number without a pass.")
          : af.withFloat ? "right after the number went out by text." : "a working day after the number went out with no answer."}`,
      }).catch(() => {});
    }
    return { sent, checked };
  };

  // Underwrites that arrived past the daily cap, started on the tick once
  // there's room. Same call the conversation makes, without re-queuing.
  router.drainUnderwriteQueue = async ({ client, locationId, now = Date.now() }) => {
    const saved = (await store.getOfferSettings(locationId)) || {};
    const r = await drainUnderwriteQueue({
      store, locationId, saved, now,
      start: (item) => startUnderwrite({
        client, locationId, saved, store, contactId: item.contactId, message: item.message, address: item.address, namedAt: item.at,
        askingPrice: 0, dryRun: !AUTO_UNDERWRITE_ENABLED, deps: underwriteDeps({ client, locationId, saved }),
      }),
    });
    // An address that left the line without running is written down, and
    // Today shows it (shared/pipeline.js underwrite_dropped) until an offer on
    // that house exists or someone runs it.
    for (const d of r.droppedItems || []) {
      if (!d.contactId) continue;
      await recordEvent({
        store, locationId, contactId: d.contactId, party: "agent", type: "underwrite_dropped", at: new Date(now).toISOString(),
        address: d.address || "", source: "sweep", dedupeKey: `underwrite_dropped:${d.contactId}:${addressKey(d.address || "")}:${d.at}`,
        data: { reason: String(d.reason || "").slice(0, 160), queuedAt: d.at },
      }).catch(() => {});
    }
    return r;
  };

  // Runs a redeploy killed mid-flight, started again from the draft that
  // asked for them. Same start as the queue drain.
  router.restartVanishedUnderwrites = async ({ client, locationId, now = Date.now() }) => {
    const saved = (await store.getOfferSettings(locationId)) || {};
    return restartVanishedUnderwrites({
      store, locationId, now,
      start: (item) => startUnderwrite({
        client, locationId, saved, store, contactId: item.contactId, message: item.message, address: item.address, namedAt: item.at,
        askingPrice: 0, dryRun: !AUTO_UNDERWRITE_ENABLED, deps: underwriteDeps({ client, locationId, saved }), queueIfCapped: true, logOnly: Boolean(item.logOnly),
      }),
    });
  };

  // A house an agent named that has no row (house-net.js): its row, and nothing else.
  router.logHouse = async ({ client, locationId, saved, contactId, address, message = "", at = null }) => startUnderwrite({
    client, locationId, saved, store, contactId, address, message, namedAt: at, logOnly: true,
    askingPrice: 0, dryRun: !AUTO_UNDERWRITE_ENABLED, deps: underwriteDeps({ client, locationId, saved }),
  });
  // One by hand. POST { contactId, address, message? }. Texts nobody.
  router.post("/automations/houses/log", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = String(req.body?.contactId || "").trim().slice(0, 64);
      const address = String(req.body?.address || "").trim().slice(0, 200);
      if (!contactId || !parseUsAddress(address).houseNo) return res.status(400).json({ error: "send contactId and an address with its house number" });
      const saved = (await store.getOfferSettings(locationId)) || {};
      const r = await router.logHouse({ client, locationId, saved, contactId, address, message: String(req.body?.message || "").slice(0, 500) });
      res.status(202).json({ ok: true, skipped: r?.skipped || null, jobId: r?.job?.id || null, offerId: r?.offerId || null });
    } catch (err) { fail(res, err); }
  });

  // A float that didn't go, and why: Today's "priced, not floated" row says
  // it, so a person isn't left guessing whether pressing Float will work.
  async function markFloatSkipped(offerId, kind, reason) {
    try {
      const full = await store.getOffer(offerId);
      if (!full) return;
      full.proactive = { ...(full.proactive || {}), skipped: { kind, reason: String(reason || "").slice(0, 200), at: new Date().toISOString() } };
      await store.updateOffer(full.id, full);
    } catch (e) { console.error(`offers: could not note the skipped ${kind} on ${offerId}:`, e?.message); }
  }

  // Which floats have gone on an offer: { takeCheckAt, realmCheckAt }.
  async function markProactive(offerId, kind) {
    try {
      const full = await store.getOffer(offerId);
      if (!full) return;
      const { skipped: _skipped, ...went } = full.proactive || {};
      full.proactive = { ...went, [kind === "take_check" ? "takeCheckAt" : "realmCheckAt"]: new Date().toISOString() };
      await store.updateOffer(full.id, full);
    } catch (e) { console.error(`offers: could not mark ${kind} on ${offerId}:`, e?.message); }
  }

  // One contact's offers, one row per house: the current one
  // (shared/current-offer.js). Every conversational action reads through
  // this, so none of them can act on a row its house has moved past — the
  // counter, the heat, the realm yes and the paper all land on the same row.
  const currentOffersFor = async (locationId, contactId) =>
    currentOffers(await store.listOffers(locationId, { contactId, limit: 50 }));

  // Paper the machine held because the thread's number disagrees. Stamped on
  // the offer so the offer pane can say why and offer the re-quote
  // (paperHeldNow in shared/current-offer.js); a re-price or a send after it
  // makes it moot, so nothing has to clear it.
  const markPaperHeld = async (offer, check, draftId = null) => {
    try {
      offer.paperHeld = { at: new Date().toISOString(), reason: String(check.reason || "").slice(0, 240), amount: Math.round(Number(check.comeDown?.amount) || 0), draftId };
      await store.updateOffer(offer.id, offer);
    } catch (e) { console.log(`paper hold stamp failed for ${offer.id}: ${e.message}`); }
  };

  // Drips picked by hand in Settings only. The nurture the check-in replaces
  // by default is started by GHL on a stage move, never by the bot, and the
  // TIER 2/3 workflows the bot does enroll into move the card — they run.
  const replacedDripIds = (saved) => {
    const pulse = normalizeAgentPulse(saved?.outreachAutopilot?.pulse);
    return pulse.enabled ? pulse.replacesWorkflowIds : [];
  };
  // GHL's Acquisitions card to Offer Out once our written offer is out. Not
  // while the GHL mirror owns the board (it moves cards itself). Best effort:
  // a board that can't be read never fails the send. Ids only in the log.
  async function moveCardToOfferOut({ client, locationId, offer, saved }) {
    if (!offer?.contactId || normalizeMirror(saved?.ghlMirror).enabled) return null;
    // GHL follows the offers: the one rule decides (Offer Out, or Contract, or stays).
    if (normalizeGhlStages(saved?.ghlStages).mode === "on") { followCard({ client, locationId, contactId: offer.contactId }); return null; }
    const move = await followOfferOut({ client, locationId, contactId: offer.contactId });
    if (move?.opportunityId) {
      await recordEvent({ store, locationId, contactId: offer.contactId, party: "agent", type: "ghl_stage_moved", address: offer.address, offerId: offer.id,
        source: "tier_one", data: { from: move.from, to: move.to, why: "our written offer went out" } }).catch(() => {});
    } else if (move?.error) console.error(`offers: offer-out move failed loc=${locationId} offer=${offer.id}: ${move.error}`);
    return move;
  }

  // A mark or a re-issue the machine makes on its own: none of them on a number
  // the app made that nobody approved and the agent never had (manual pricing,
  // 2026-12-16). Each would make that number read as theirs, and the letter
  // would follow. A person's press, and any number they have, go as before.
  const machineMayMark = async ({ client, locationId, saved, contactId, offer }) => {
    const fresh = (await store.getOfferSettings(locationId)) || saved || {};
    if (!await numberWaits({ client, store, locationId, saved: fresh, contactId, offer })) return null;
    return { ok: false, waitsForYou: true, address: offer.address, reason: `${String(offer.address || "").split(",")[0].trim()}: our number never went out to them, ${WAITS_FOR_PERSON_LINE}` };
  };
  const conversationDeps = ({ client, locationId, saved }) => ({
    // GHL drips picked by hand as replaced by the agent check-in, while it's
    // on: a rule's add_to_workflow keeps agents out of these.
    replacedWorkflowIds: replacedDripIds(saved),
    // For the nightly audit (conversation-audit.js): the one GHL read it
    // makes, the text it re-answers, and the offer send it queues for the
    // morning. Exposed here so it gets them the way every sweep gets its deps.
    ghlLastMessages: () => ghlLastMessages(client, locationId),
    latestInbound: (contactId) => getLatestInboundMessage(client, locationId, contactId),
    unansweredInbound: (contactId) => getUnansweredInbound(client, locationId, contactId),
    queueOfferSend: ({ offerId, reason }) => markSendPending(offerId, reason, { by: "audit" }),
    // The investor band's one write (investor-price.js): the price this buyer
    // was given on this deal, and a note so it is never a surprise.
    agreeInvestorPrice: async ({ contactId, offerId, amount, draftId = null }) => {
      const r = await agreeInvestorPrice({ store, locationId, contactId, offerId, amount, draftId });
      if (r.ok) {
        await createContactNote(client, contactId, {
          body: `The investor band agreed ${fmtMoney(r.amount)} with this buyer on ${r.address} (they were quoted ${fmtMoney(r.asking)}). The dataroom still shows ${fmtMoney(r.asking)}. They are NOT marked committed: that is yours.`,
        }).catch(() => {});
      }
      return r;
    },
    // A priced offer's number, floated the way a finished underwrite floats it
    // (promise-driver.js: a number we promised that is ready).
    floatOffer: async ({ offerId }) => {
      const offer = await store.getOffer(offerId);
      if (!offer || offer.locationId !== locationId) return { skipped: "no such offer", kind: null, job: null };
      if (offer.deal || !OPEN_STATUSES.has(effectiveStatus(offer)) || !offer.contactId) return { skipped: `nothing to float on a ${effectiveStatus(offer)} offer`, kind: null, job: null };
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      return floatNumber({ client, locationId, fresh, offer, leadWithNumber: leadsWithNumber({ offer, job: null, config: conversationConfig(fresh) }) });
    },
    // The agent's read just came in. If an offer on that address had our
    // read floated and the price is still unsaid, the realm check goes now.
    afterAgentTake: async ({ contactId, address, draftId = null }) => {
      const mine = (await currentOffersFor(locationId, contactId)).filter((o) => !o.deal && o.cashAmount > 0);
      const offer = pickDealByAddress(mine, address);
      if (!offer?.proactive?.takeCheckAt || offer.proactive?.realmCheckAt) return { started: false };
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      const full = await store.getOffer(offer.id);
      // The realm check IS the answer to the reply that carried their read, so
      // it may take that reply's place (and no other waiting row's).
      const r = await startProactive({
        client, locationId, saved: fresh, store, contactId, kind: "realm_check", continues: draftId,
        offer: full || offer, sendsEnabled: CARD_SENDS_ENABLED, deps: conversationDeps({ client, locationId, saved: fresh }),
      });
      if (r.noFit) await noFitPass({ client, locationId, fresh, offer: full || offer, fit: r.noFit });
      if (r.skipped) { console.log(`realm check after take skipped for ${offer.id}: ${r.skipped}`); return { started: false, skipped: r.skipped }; }
      await markProactive(offer.id, "realm_check");
      return { started: true, offerId: offer.id };
    },
    startUnderwrite: ({ contactId, message, address, askingPrice = 0, replaceOfferId = null, logOnly = false }) =>
      startUnderwrite({
        client, locationId, saved, store, contactId, message, address, askingPrice, replaceOfferId, logOnly,
        dryRun: !AUTO_UNDERWRITE_ENABLED, deps: underwriteDeps({ client, locationId, saved }),
        queueIfCapped: true,
      }),
    // The agent says our number is way off. Re-run OUR arithmetic on the ARV
    // and rehab THEY gave us, revise the offer in place, and float the new
    // number. This concedes nothing — it is the move that has to be exhausted
    // before anything auto-concedes on price — and it is bounded twice: the
    // clamps in shared/requote.js stop an inflated ARV driving our number,
    // and the outcome may not exceed the same auto-accept ceiling the counter
    // band uses, so the bot can never talk itself past where it would have
    // said yes outright.
    //
    // Deliberately NOT startUnderwrite: that pipeline is comps, scrapes and
    // two vision calls, gated by a spend cap because each run costs money.
    // This is arithmetic on numbers we already have.
    requoteFromAgentNumbers: async ({ contactId, addressHint, draftId = null, byPerson = false }) => {
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      const band = conversationConfig(fresh).parties.agent.requote;
      const mine = (await currentOffersFor(locationId, contactId))
        .filter((o) => !o.deal && o.cashAmount > 0 && OPEN_STATUSES.has(effectiveStatus(o)));
      if (!mine.length) return { ok: false, reason: "no open offer to re-quote" };
      const picked = pickDealByAddress(mine, addressHint);
      // An ambiguous match is a person's call: re-pricing the wrong house is
      // worse than not re-pricing at all.
      if (!picked && mine.length > 1) return { ok: false, reason: "more than one open offer and the message named no address" };
      const offer = picked || mine[0];
      const full = await store.getOffer(offer.id);
      if (!full) return { ok: false, reason: "offer vanished" };
      // An agreed price is nobody's to re-run — see priceAgreed's note.
      const agreed = priceLocked(full) ? priceAgreed(full) : null;
      if (agreed) return { ok: false, reason: `the price is agreed at ${fmtMoney(agreed.amount)} (${String(agreed.via).replace(/_/g, " ")}) — a person changes it, never a re-quote`, address: full.address };

      // Their read, from typed events only. Never free text, and never the
      // price they asked for — a number they want is not an input to our math.
      let take = {};
      try {
        const events = await store.listContactEvents(locationId, contactId, { limit: 200 });
        const d = propertyDossier(events, full.address);
        take = { arv: Number(d?.have?.arv?.value) || 0, rehab: Number(d?.have?.rehab?.value) || 0,
                 at: d?.have?.arv?.at || d?.have?.rehab?.at || null };
      } catch { take = {}; }

      const ceiling = autoAcceptCeiling({ offer: full, settings: fresh }).ceiling;
      const plan = planRequote({ offer: full, take, band, settings: fresh, ceiling });
      if (!plan.ok) return { ok: false, reason: plan.reason, address: full.address };
      // A new number by itself is automatic pricing. Off, it is offered on the
      // row with what it comes to, and runs when a person presses it.
      if (!byPerson && !autoPricingOn(fresh)) {
        return { ok: false, waitsForYou: true, address: full.address, from: plan.from, to: plan.to,
          reason: `on their numbers it comes to ${fmtMoney(plan.to)} (ours is ${fmtMoney(plan.from)}): re-quote it if you agree` };
      }

      const out = await createOfferFromRequest({
        locationId, client, existing: full, revisedBy: "requote",
        body: { contactId, scope: full.scope,
                // A capped re-quote is priced AT the cap. Recomputing from the
                // clamped ARV/repairs alone re-issued Thomas Rinow's offer at
                // $497,625 — $375 over the $497,250 the re-quote was held to.
                inputs: { ...(full.calc?.inputs || {}), arv: plan.arv, repairs: plan.repairs, ...(plan.capped ? { priceOverride: plan.to } : {}) },
                settings: full.calc?.settings },
      });
      const revised = out?.offer || (await store.getOffer(full.id));
      revised.requotes = [...(revised.requotes || []),
        { ts: new Date().toISOString(), from: plan.from, to: plan.to, arv: plan.arv, repairs: plan.repairs,
          clamped: plan.clamped, basis: plan.basis, draftId, ...(byPerson ? { by: "you" } : {}) }];
      // Clear the realm mark so the new number is allowed to go out: the last
      // one is no longer the number we are standing behind.
      revised.proactive = { ...(revised.proactive || {}), realmCheckAt: null };
      await store.updateOffer(revised.id, revised);
      // No event is written here on purpose. offerEvents derives offer_revised
      // from revisions[] with a phrase that carries the money — so a live
      // write would have to match it exactly or the backfill duplicates. The
      // revision IS the record, exactly as it is for a hand-made one.

      let floated = false;
      // The re-quote answers the reply that asked for it: it may replace that
      // draft, never another row waiting in the outbox.
      const r = await startProactive({
        client, locationId, saved: fresh, store, contactId, kind: "realm_check", continues: draftId,
        offer: revised, subject: { requote: true, address: revised.address }, checked: byPerson,
        sendsEnabled: CARD_SENDS_ENABLED, deps: conversationDeps({ client, locationId, saved: fresh }),
      });
      if (r.skipped) console.log(`requote float skipped for ${revised.id}: ${r.skipped}`);
      else { floated = true; await markProactive(revised.id, "realm_check"); }
      return { ok: true, address: revised.address, from: plan.from, to: plan.to,
               clamped: plan.clamped, basis: plan.basis, floated };
    },
    // A person confirmed the acceptance and clicked. This is the ONE path that
    // mints a deal, exactly as it was before the band existed — the band only
    // ever put the suggestion on the row.
    promoteToDeal: async ({ contactId, addressHint, closingDate = "" }) => {
      const open = (await currentOffersFor(locationId, contactId))
        .filter((o) => !o.deal && OPEN_STATUSES.has(effectiveStatus(o)));
      if (!open.length) return { ok: false, reason: "no open offer to promote" };
      const offer = pickDealByAddress(open, addressHint) || (open.length === 1 ? open[0] : null);
      if (!offer) return { ok: false, reason: "more than one open offer and no address named" };
      const full = await store.getOffer(offer.id);
      if (!full) return { ok: false, reason: "offer vanished" };
      // The deal closes when they said it would. Its price stays what
      // promoteToDeal reads — the PSA's, else the offer's — never an "agreed"
      // on record, which can sit above the book (a yes before a re-price down;
      // review, 2026-10-02). The fee is the settings' default.
      await promoteToDeal({ locationId, client, offer: full, body: closingDate ? { closingDate } : {} });
      return { ok: true, address: full.address };
    },
    // The counter band said yes in words and a person clicked. Re-issue the
    // paper at their number through the SAME path a hand-made revision takes,
    // so the letter, the links, the revision ledger and the expiry all behave
    // identically. The band itself never reaches this — it is ask-only.
    // `by`: "counter_band" when the band ran it by itself, "you" when a person
    // applied it from the row — only a person's press approves the number.
    reviseOfferToCounter: async ({ contactId, addressHint, amount, draftId = null, by = "counter_band", move = false }) => {
      const price = Math.round(Number(amount) || 0);
      if (!price) return { ok: false, reason: "no number to re-issue at" };
      // Open, or dead on their side and revived by this counter — the same
      // set the band judged (isNegotiable). Never one we walked from.
      const open = (await currentOffersFor(locationId, contactId)).filter(isNegotiable);
      if (!open.length) return { ok: false, reason: "no open offer to re-issue" };
      const offer = pickDealByAddress(open, addressHint) || (open.length === 1 ? open[0] : null);
      if (!offer) return { ok: false, reason: "more than one open offer and no address named" };
      const full = await store.getOffer(offer.id);
      if (!full) return { ok: false, reason: "offer vanished" };
      if (by !== "you") { const held = await machineMayMark({ client, locationId, saved, contactId, offer: full }); if (held) return held; }
      const revived = !OPEN_STATUSES.has(effectiveStatus(full));
      const out = await createOfferFromRequest({
        locationId, client, existing: full, revisedBy: by === "you" ? "you" : by === "walkaway" ? "walkaway" : "counter_band",
        body: { contactId, scope: full.scope,
                // priceOverride is the manual final price: the letter prints
                // their number while the breakdown still shows the model that
                // anchored it, which is exactly what happened here.
                inputs: { ...(full.calc?.inputs || {}), priceOverride: price },
                settings: full.calc?.settings },
      });
      const revised = out?.offer || (await store.getOffer(full.id));
      const acceptedAt = new Date().toISOString();
      if (move) {
        // A walk-away MOVE is our number going up toward theirs (shared/walkaway.js): nothing is
        // agreed yet, and the move counts against its two. It is stamped `movedAt`, never
        // `acceptedAt`, which priceAgreed reads as their yes (2026-11-09: each step-up went Hot,
        // locked the price and stopped our own typed pass from closing it). A step-up from before
        // that fix was stamped accepted at its own lastMoveAt with nothing agreed: that stamp was a
        // move too, and goes now. `at` is what the band's once-per-offer check reads.
        const { acceptedAt: was, ...band } = revised.counterBand || {};
        const wasMove = was && !revised.agreed && was === revised.pricing?.lastMoveAt;
        revised.counterBand = { ...band, ...(was && !wasMove ? { acceptedAt: was } : {}), at: band.at || acceptedAt, movedAt: acceptedAt, amount: price, draftId };
        revised.pricing = { ...(revised.pricing || {}), moves: (Number(revised.pricing?.moves) || 0) + 1, lastMoveAt: acceptedAt, lastMove: price };
      } else {
        // `at` is what the band's once-per-offer check reads.
        revised.counterBand = { ...(revised.counterBand || {}), at: revised.counterBand?.at || acceptedAt, acceptedAt, amount: price, draftId };
        // Both sides said yes to this number: the price is locked from here
        // (priceLocked in shared/offer-status.js) — no re-quote, no re-run.
        revised.agreed = { amount: price, at: acceptedAt, via: by === "walkaway" ? "walkaway" : "counter_band" };
      }
      // A revived offer is open again from here, so the paper can go
      // (sendOfferDocs reads open offers only) and the ladders see it live.
      if (revived) recordStatus(revised, "countered", "revived by their counter", acceptedAt, { amount: price, source: "conversation" });
      await store.updateOffer(revised.id, revised);
      return { ok: true, address: revised.address, amount: price, revived };
    },
    // The first no on a live offer. Stamped so the reply agent lets the second
    // one close it; nothing else about the offer changes.
    noteFirstDecline: async ({ offerId, draftId = null, note = "" }) => {
      const full = offerId ? await store.getOffer(offerId) : null;
      if (!full || full.locationId !== locationId) return { ok: false, reason: "no offer to note" };
      if (full.declinedOnce?.at) return { ok: true, unchanged: true, address: full.address };
      full.declinedOnce = { at: new Date().toISOString(), draftId, note: dealStr(note, 200) };
      await store.updateOffer(full.id, full);
      return { ok: true, address: full.address };
    },
    // The agent is warming to our number ("might work", "let me present it",
    // "I'll write it up"): the offer goes hot. Only an offer whose number is
    // actually out — sent, countered, or floated — can be warmed to; a flag
    // you set or cleared by hand is yours and is never overwritten.
    raiseOfferHeat: async ({ contactId, addressHint, signal, note = "", draftId = null }) => {
      const offer = pickOfferForStatus(await currentOffersFor(locationId, contactId), addressHint, "hot");
      if (!offer?.id) return { ok: false, reason: offer?.reason || "no open offer to flag" };
      const full = await store.getOffer(offer.id);
      if (!full || !(Number(full.cashAmount) > 0)) return { ok: false, reason: "no number on that offer yet" };
      const numberOut = ["sent", "countered"].includes(effectiveStatus(full)) || Boolean(full.proactive?.realmCheckAt);
      if (!numberOut) return { ok: false, reason: "our number hasn't gone out on that one" };
      if (full.hot?.off || full.hot?.by === "operator") return { ok: true, raised: false, address: full.address };
      const was = isHot(full);
      const ts = new Date().toISOString();
      // The strongest thing they've said stands: "writing it up" isn't walked back by a later "might work".
      const rank = { warm: 1, presenting: 2, writing_up: 3 };
      if ((rank[full.hot?.signal] || 0) >= (rank[signal] || 0) && full.hot?.at) return { ok: true, raised: false, address: full.address };
      full.hot = { at: full.hot?.at || ts, by: "conversation", signal, note: dealStr(note, 200), signalAt: ts, draftId };
      full.updatedAt = ts;
      await store.updateOffer(full.id, full);
      if (!was) {
        await appendDealHistory(client, locationId, contactId, "agent_deal_history",
          historyLine(ts, full.address, "hot — close to a contract", dealStr(note, 120)),
          { offerId: full.id, source: "conversation", at: ts }).catch(() => {});
      }
      return { ok: true, raised: true, address: full.address, signal };
    },
    // The opposite of raiseOfferHeat: they said no, pushed back, asked us to
    // come up, or the seller got cold feet. Heat the conversation set goes;
    // a flag a person set (or cooled) is theirs and stays. An agreed price
    // keeps the offer hot through offerHeat whatever this does.
    coolOfferHeat: async ({ contactId, addressHint, why = "" }) => {
      const offer = pickOfferForStatus(await currentOffersFor(locationId, contactId), addressHint, "hot");
      if (!offer?.id) return { ok: false, reason: offer?.reason || "no open offer" };
      const full = await store.getOffer(offer.id);
      if (!full?.hot || full.hot.off || full.hot.by !== "conversation") return { ok: true, cooled: false, address: full?.address || "" };
      const ts = new Date().toISOString();
      delete full.hot;
      full.updatedAt = ts;
      await store.updateOffer(full.id, full);
      await appendDealHistory(client, locationId, contactId, "agent_deal_history",
        historyLine(ts, full.address, "no longer hot", dealStr(why, 120)),
        { offerId: full.id, source: "conversation", at: ts }).catch(() => {});
      return { ok: true, cooled: true, address: full.address };
    },
    // What the listing agent said about how the house is being sold, and the
    // paper (shared/pre-contract.js houseWordsUpdate). Lands on the house's
    // current row, or its held draft when the app hasn't priced it yet.
    noteHouseWords: async ({ contactId, addressHint = "", onMarket = "", paper = "", draftId = null }) => {
      const book = await store.listOffers(locationId, { contactId, limit: 50 }).catch(() => []);
      const row = houseRowFor(book, { contactId, address: addressHint });
      if (!row?.id) return { ok: false, reason: "no house to note it on" };
      const full = await store.getOffer(row.id).catch(() => null);
      if (!full || full.locationId !== locationId) return { ok: false, reason: "offer vanished" };
      const patch = houseWordsUpdate(full, { onMarket, paper, draftId });
      if (!patch) return { ok: true, address: full.address };
      Object.assign(full, patch, { updatedAt: new Date().toISOString() });
      await store.updateOffer(full.id, full);
      return { ok: true, address: full.address, offMarketCleared: Boolean(patch.offMarket), paper: patch.paperAt?.kind || "" };
    },
    // Hold, then pass (counter-hold.js). The hold went: its clock starts on
    // the offer. A lower number from them is a new hold; the same ask again
    // is one more time they didn't move.
    markCounterHold: async ({ offerId, ours, theirs = 0, again = false, draftId = null }) => {
      const full = await store.getOffer(offerId).catch(() => null);
      if (!full) return { ok: false, reason: "offer vanished" };
      const ts = new Date().toISOString();
      const prev = full.counterHold || null;
      full.counterHold = again && prev?.at
        ? { ...prev, ours: Math.round(Number(ours) || prev.ours || 0), replies: [...(prev.replies || []), ts].slice(-10) }
        : { at: ts, ours: Math.round(Number(ours) || 0), theirs: Math.round(Number(theirs) || 0), nudges: [], replies: [], draftId };
      full.updatedAt = ts;
      await store.updateOffer(full.id, full);
      if (!again) {
        await appendDealHistory(client, locationId, full.contactId, "agent_deal_history",
          historyLine(ts, full.address, `held at ${fmtMoney(full.counterHold.ours)}`, theirs ? `their ${fmtMoney(theirs)}` : "they asked us to come up"),
          { offerId: full.id, source: "conversation", at: ts }).catch(() => {});
      }
      return { ok: true, address: full.address };
    },
    // Their words tick a deal's checklist item (only "PSA signed" today): the
    // live deal of theirs on the house they named, or their only live deal.
    tickDealTask: async ({ contactId, addressHint = "", taskId, why = "" }) => {
      const rows = (await store.listOffers(locationId, { contactId, limit: 50 }).catch(() => [])).filter((o) => o?.deal && !dealIsOver(o.deal));
      const pick = pickDealByAddress(rows, addressHint) || (rows.length === 1 ? rows[0] : null);
      if (!pick) return { ok: false, reason: "no live deal to tick" };
      const full = await store.getOffer(pick.id).catch(() => null);
      if (!full?.deal) return { ok: false, reason: "deal vanished" };
      const before = normalizeChecklist(full.deal.checklist);
      const after = tickById(full.deal.checklist, taskId);
      if (JSON.stringify(before) === JSON.stringify(after)) return { ok: true, ticked: false, address: full.address };
      full.deal.checklist = after;
      full.updatedAt = new Date().toISOString();
      await store.updateOffer(full.id, full);
      await appendDealHistory(client, locationId, contactId, "agent_deal_history",
        historyLine(full.updatedAt, full.address, `checklist: ${taskId.replace(/_/g, " ")}`, dealStr(why, 120)),
        { offerId: full.id, source: "conversation", at: full.updatedAt }).catch(() => {});
      return { ok: true, ticked: true, address: full.address };
    },
    // A check-in after the hold went out: one more rung on its clock.
    markCounterHoldNudge: async ({ offerId }) => {
      const full = await store.getOffer(offerId).catch(() => null);
      if (!full?.counterHold?.at) return { ok: false, reason: "no hold on that offer" };
      const ts = new Date().toISOString();
      full.counterHold = { ...full.counterHold, nudges: [...(full.counterHold.nudges || []), ts].slice(-10) };
      full.updatedAt = ts;
      await store.updateOffer(full.id, full);
      return { ok: true };
    },
    // They didn't move after the hold and the check-ins: we pass, through the
    // same path the status menu's "We passed" takes (Matt's rule, 2026-10-04).
    passHeldCounter: async ({ offerId, note = "" }) => {
      const full = await store.getOffer(offerId).catch(() => null);
      if (!full) return { ok: false, reason: "offer vanished" };
      if (full.deal || !OPEN_STATUSES.has(effectiveStatus(full))) return { ok: false, reason: `it is ${effectiveStatus(full)}` };
      const stopped = await applyOperatorStatus({ locationId, client, offer: full, status: "we_passed", note: dealStr(note, 200) });
      return { ok: true, address: full.address, stopped: stopped.length };
    },
    // "In the realm": remembered on the offer, so the book says so next time
    // and History can show which offers are cleared to send.
    // `byPerson`: a person applied it from the row. The machine's own mark checks the number first.
    setOfferRealm: async ({ contactId, addressHint, answer, note = "", byPerson = false }) => {
      const offer = pickOfferForStatus(await currentOffersFor(locationId, contactId), addressHint, "realm");
      if (!offer?.id) return { ok: false, reason: offer?.reason || "no open offer to note" };
      const full = await store.getOffer(offer.id);
      if (!full) return { ok: false, reason: "offer vanished" };
      if (!byPerson && answer === "yes") { const held = await machineMayMark({ client, locationId, saved, contactId, offer: full }); if (held) return held; }
      const ts = new Date().toISOString();
      full.realm = { answer: answer === "yes" ? "yes" : "no", ts, note: dealStr(note, 200) };
      // "That number works": the price is agreed and locked from here.
      if (answer === "yes" && Number(full.cashAmount) > 0) full.agreed = { amount: Number(full.cashAmount), at: ts, via: "realm_yes" };
      full.statusNote = full.statusNote || (answer === "yes" ? "agent says the number is in the realm" : "");
      await store.updateOffer(full.id, full);
      await appendDealHistory(client, locationId, contactId, "agent_deal_history",
        historyLine(ts, full.address, answer === "yes" ? "number in the realm" : "number not in the realm", dealStr(note, 120)),
        { type: answer === "yes" ? "realm_yes" : "realm_no", offerId: full.id, source: "conversation", at: ts });
      return { ok: true, address: full.address, answer: full.realm.answer };
    },
    // "The seller accepted": our number, agreed. The same lock a realm yes
    // writes, so no re-quote or re-underwrite moves it and the push to paper
    // (hot_push) picks the offer up. `acceptanceSignal` is what the acceptance
    // band's once-per-offer check reads — until 2026-09-29 nothing wrote it.
    // Only the reply agent injects this, after acceptanceAtOurNumber passed.
    markOfferAgreed: async ({ contactId, offerId, draftId = null, note = "", byPerson = false }) => {
      const full = offerId ? await store.getOffer(offerId) : null;
      if (!full || full.locationId !== locationId || full.contactId !== contactId) return { ok: false, reason: "no such offer" };
      if (full.deal) return { ok: false, reason: "it is already a deal" };
      if (!byPerson) { const held = await machineMayMark({ client, locationId, saved, contactId, offer: full }); if (held) return held; }
      const status = effectiveStatus(full);
      if (status === "we_passed" || status === "draft") return { ok: false, reason: `the offer is ${status.replace(/_/g, " ")}` };
      const amount = Math.round(Number(full.cashAmount) || 0);
      if (!(amount > 0)) return { ok: false, reason: "the offer has no number" };
      const ts = new Date().toISOString();
      if (priceLocked(full)) {
        if (!full.acceptanceSignal?.at) { full.acceptanceSignal = { at: ts, draftId }; await store.updateOffer(full.id, full); }
        const was = priceAgreed(full);
        return { ok: true, unchanged: true, address: full.address, amount: Math.round(Number(was?.amount) || amount) };
      }
      full.agreed = { amount, at: ts, via: "acceptance", draftId };
      full.acceptanceSignal = { at: ts, draftId };
      // A yes to our number on an offer they had passed on, or gone quiet on,
      // brings it back the way their counter would.
      const revived = REVIVABLE_STATUSES.has(status);
      if (revived) recordStatus(full, (full.sends || []).length ? "sent" : "new", "revived — they accepted our number", ts);
      await store.updateOffer(full.id, full);
      await appendDealHistory(client, locationId, contactId, "agent_deal_history",
        historyLine(ts, full.address, STATUS_HISTORY_PHRASE.accepted, dealStr(`at ${fmtMoney(amount)}, not in writing yet${note ? ` — ${note}` : ""}`, 160)),
        { type: "offer_accepted", offerId: full.id, source: "conversation", at: ts, data: { amount, via: "acceptance" } });
      return { ok: true, address: full.address, amount, revived };
    },
    linkDealInterest: ({ contactId, addressHint, status, reason, revive, addOnly, withinDays, note, said }) =>
      linkInvestorInterest({ locationId, client, contactId, addressHint, status, reason, revive, addOnly, withinDays, note, said }),
    // A buyer asked for a deal by email (reply-agent.js): that deal, as an
    // email draft to them (routes/dispo.js emailDealToBuyer). Live deals only.
    emailDealTo: async ({ contactId, offerId }) => {
      if (!dispoDeps?.emailDealToBuyer) return { ok: false, reason: "dispositions isn't wired" };
      const offer = offerId ? await store.getOffer(offerId).catch(() => null) : null;
      if (!offer || offer.locationId !== locationId || !LIVE_DEAL_STAGES.has(offer.deal?.stage)) return { ok: false, reason: "not a live deal" };
      return dispoDeps.emailDealToBuyer({ locationId, offer, contactId });
    },
    // The agent's offer outcome, from what they just said: a counter or a
    // pass. Same write the History table's status menu makes — ledger line,
    // tag reconcile and all — on their newest open offer, or the one whose
    // address the message named.
    // A tier tag moved on an agent: reflect it on GHL's pipeline now. The
    // 15-minute reconcile would catch it anyway; this is the "up to date"
    // part. Only the tier tags matter here.
    onTagsChanged: async ({ contactId, tags = [], party = null, change = "added" }) => {
      if (!tags.some((t) => TIER_TAGS.includes(String(t).toLowerCase()))) return;
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      // GHL follows the offers: a tag never moves the card (tier-check.js
      // sets the tags from the card each morning).
      if (normalizeGhlStages(fresh.ghlStages).mode === "on") return;
      const config = normalizeMirror(fresh.ghlMirror);
      if (!config.enabled || config.acquisitions.mode !== "tiers") {
        // Mirror off: the agent's Acquisitions card still follows a tier tag
        // the bot just added, so a re-tag moves a card the GHL workflow won't.
        if (change !== "added" || (party && party !== "agent")) return;
        const moved = await followTierStage({ client, locationId, contactId, tags });
        if (moved.error) console.error(`tier stage (tag change) ${contactId}: ${moved.error}`);
        // One tier at a time: the other tier tags come off, on the record too,
        // so the app's own tier read matches GHL's.
        const drop = tierTagsToDrop({ tags, move: moved });
        if (drop.length) {
          try {
            await removeContactTags(client, contactId, drop);
            await Promise.all(drop.map((tag) => recordEvent({ store, locationId, contactId, party: party || "agent", type: "tag_removed", source: "conversation", data: { tag } })));
          } catch (e) { console.error(`tier tags (tag change) ${contactId}: ${e.message}`); }
        }
        return;
      }
      const since = new Date(Date.now() - 180 * 86400000).toISOString();
      const [profile, events, offers] = await Promise.all([
        store.getContactProfile?.(locationId, contactId).catch(() => null) || null,
        store.listContactEvents(locationId, contactId, { since, types: ["tag_added", "tag_removed"], limit: 500 }).catch(() => []),
        store.listOffers(locationId, { contactId, limit: 50, lean: true }).catch(() => []),
      ]);
      const r = await mirrorAgent({ client, locationId, contactId, config, store, profile, events, offers });
      if (r.error) console.error(`ghl mirror (tag change) ${contactId}: ${r.error}`);
    },
    // The dataroom invite's guard (reply-agent.js injects the action only on
    // an ok). Structural: the deal the message names is live and has a room,
    // the buyer is evaluating it (or is being linked right now), and their
    // stated buy box fits it. Returns { ok, reason, address, score }.
    dataroomInviteGuard: async ({ contactId, addressHint = "", linking = false }) => {
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      const da = normalizeDispoAutopilot(fresh.dispoAutopilot);
      if (!da.autoInvite) return { ok: false, reason: "" };
      const live = (await store.listDeals(locationId)).filter((o) => LIVE_DEAL_STAGES.has(o.deal?.stage));
      const offer = pickDealByAddress(live, addressHint);
      if (!offer) return { ok: false, reason: "" };
      const link = (offer.deal.investors || []).find((i) => i.contactId === contactId);
      // Someone else took it. A stop or a soft commit doesn't hold the
      // package (2026-10-28): this buyer wrote in interested, so it answers them.
      if (spokenForSomeoneElse(offer.deal, contactId)) {
        return { ok: false, reason: outreachPausedReason(dealOutreachPaused(offer.deal), offer.address), address: offer.address };
      }
      if (link?.status === "passed") return { ok: false, reason: `they passed on ${offer.address}`, address: offer.address };
      if (!(["evaluating", "soft_commit", "committed"].includes(link?.status) || linking)) return { ok: false, reason: `not yet evaluating ${offer.address}`, address: offer.address };
      const rooms = await store.listDatarooms(locationId, { offerId: offer.id, limit: 5 });
      if (!rooms.some((r) => r.status === "active" && r.kind !== "portfolio" && r.kind !== "offer")) return { ok: false, reason: `no dataroom built for ${offer.address}`, address: offer.address };
      const row = await store.getInvestor(locationId, contactId).catch(() => null);
      const buybox = normalizeBuybox(row?.doc?.custom || {});
      const m = buyboxIsEmpty(buybox) ? null : matchBuybox(buybox, dealToQuery(offer).query);
      if (m?.pass && m.score >= 70) return { ok: true, address: offer.address, score: m.score };
      // No stated buy box that fits — but where and what they actually buy can
      // vouch for them: a ranked, non-cold buyer for this deal gets the link too.
      const ranked = dispoDeps?.rankBuyerForDeal ? await dispoDeps.rankBuyerForDeal(locationId, offer, contactId).catch(() => null) : null;
      if (ranked && ranked.rank >= 60 && ranked.tier !== "cold") return { ok: true, address: offer.address, score: ranked.rank };
      const why = m ? `buy box is a ${m.score}% fit` : "no buy box on file";
      return { ok: false, reason: ranked ? `${why}; match score ${ranked.rank} (${ranked.tier})` : why, address: offer.address };
    },
    // The calendar. Books the appointment, records it, leaves a note. The
    // guard already checked the time was ours to offer and still free; this
    // is the write.
    bookAppointment: async ({ contactId, startTime, label = "", draftId = null, party = null }) => {
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      const bk = conversationConfig(fresh).booking;
      // Retired (Matt, 2026-11-10, shared/call-words.js): the settings keep
      // booking off whatever is saved, so nothing reaches the calendar.
      if (!bk?.enabled) return { ok: false, reason: "booking calls is retired: the bot never books a call" };
      if (!bk.calendarId) return { ok: false, reason: "no calendar is picked on the Conversation AI page" };
      const startMs = Date.parse(startTime);
      if (!Number.isFinite(startMs)) return { ok: false, reason: `not a time: ${startTime}` };
      const endMs = startMs + bk.durationMin * 60000;
      let name = "";
      try { name = contactName(await getContact(client, contactId)) || ""; } catch { name = ""; }
      const title = String(bk.title || "Call with {{name}}").replace(/\{\{name\}\}/g, name || "contact").slice(0, 120);
      let appt;
      try {
        appt = await createAppointment(client, { calendarId: bk.calendarId, locationId, contactId, startTime: new Date(startMs), endTime: new Date(endMs), title });
      } catch (e) {
        return { ok: false, reason: `calendar: ${String(e?.message || e).slice(0, 160)}` };
      }
      const at = new Date().toISOString();
      const when = label || new Date(startMs).toISOString();
      await recordEvent({
        store, locationId, contactId, party, type: "call_booked", at, source: "conversation", ref: draftId || appt.id || null,
        dedupeKey: `booking:${contactId}:${new Date(startMs).toISOString()}`,
        data: { startTime: new Date(startMs).toISOString(), durationMin: bk.durationMin, calendarId: bk.calendarId, appointmentId: appt.id, label: when },
      }).catch(() => {});
      await createContactNote(client, contactId, { body: `Booked ${when} on ${bk.calendarName || "the calendar"} (${bk.durationMin} min)${draftId ? " from a Conversation AI reply" : ""}.` }).catch(() => {});
      return { ok: true, label: when, appointmentId: appt.id, calendarName: bk.calendarName || "" };
    },
    // The paper, from an intent rule (send_offer) or the clean-underwrite
    // path. Picks the agent's open offer — the one the message named, else
    // the only one — and refuses an ambiguous match: the wrong house's
    // documents are worse than none. An offer that already went out is
    // reported, not re-sent.
    // `afterCounter`: the counter band just re-issued this offer at their
    // number — only a send AFTER that counts as already sent, and an offer
    // that was not re-issued is refused rather than sent at the old price.
    //
    // `transcript`: the thread, when the caller has it. The number on the
    // paper has to be the number in the thread — a lower one we texted since
    // the offer last moved holds the paper for a person (paperCheck). Read
    // here when not handed in; a thread that can't be read holds too.
    // The reply agent held a draft's paper on this offer (stale_number).
    markPaperHeld: async ({ offerId, check, draftId = null }) => {
      const offer = offerId ? await store.getOffer(offerId) : null;
      if (!offer || offer.locationId !== locationId) return { ok: false };
      await markPaperHeld(offer, check, draftId);
      return { ok: true };
    },
    // `offerId` pins the send to that offer (a timer knows which one it means;
    // it must still be the house's current open offer). `forRecord`: the
    // written offer goes "for your records" — after a float nobody answered,
    // or with the reply to a no — in its own words. `by` is who sent it, for
    // the timeline and Flow.
    // `machine`: an intent rule's action ran by itself (nobody pressed it) —
    // read only by the high-stakes range hold below.
    sendOfferDocs: async ({ contactId, addressHint = "", offerId = null, channels = null, docs = null, draftId = null, afterCounter = false, emailTo = "", emailCc = [], transcript = null, unattended = false, forRecord = false, by = "", machine = false, message = "" }) => {
      // Nobody pressed anything (a clean underwrite, the retry): a person
      // who stopped the bot gets no letter by itself (shared/bot-hold.js).
      // A person pressing "Do it" on the draft is deciding, and it goes.
      if (unattended) {
        const hold = await holdFor({ store, locationId, contactId });
        if (hold.held) return { ok: false, held: true, stopped: true, reason: holdLine(hold) };
      }
      const fresh = (await store.getOfferSettings(locationId)) || saved || {};
      // They opted out, by text or email (Matt, 2026-11-09): no letter goes
      // by itself on either channel. A person pressing Send still sends it.
      // A check that can't be read (GHL or the store had a bad moment) holds
      // it too, as `unread` (the 2026-12-05 audit, A5): until then a failed
      // read counted as "not opted out" and the letter went unchecked. The
      // runners that retry a hiccup try it again on a later tick.
      if (unattended) {
        let unread = false;
        const off = await optedOutFor({ store, locationId, contactId, readContact: (id) => getContact(client, id), optOutTags: optOutTagsOf(conversationConfig(fresh)), strict: true })
          .catch(() => { unread = true; return null; });
        if (unread) return { ok: false, held: true, unread: true, reason: OPT_OUT_UNREAD_LINE };
        if (off) return { ok: false, held: true, stopped: true, reason: optedOutLine(off) };
      }
      const so = conversationConfig(fresh).parties.agent.sendOffer;
      const open = (await currentOffersFor(locationId, contactId))
        .filter((o) => o.status !== "draft" && !o.deal && o.cashAmount > 0 && OPEN_STATUSES.has(effectiveStatus(o)));
      if (!open.length) return { ok: false, reason: "no open offer to send" };
      const pinned = offerId ? open.find((o) => o.id === offerId) : null;
      if (offerId && !pinned) return { ok: false, reason: "that offer isn't the current open offer on the house" };
      const picked = pinned || pickDealByAddress(open, addressHint);
      if (!picked && open.length > 1) return { ok: false, reason: "more than one open offer and the message named no address" };
      const lean = picked || open[0];
      const offer = await store.getOffer(lean.id);
      if (!offer) return { ok: false, reason: "offer vanished" };
      const direct = ["grade_a","grade_b"].includes(by);
      if (direct) {
        if (by !== (offer.pricing?.grade === "B" ? "grade_b" : "grade_a") || offer.contactId !== contactId || offer.locationId !== locationId || !unattended || !offerId || !conversationConfig(fresh).enabled || !directLetter(offer, so, fresh))
          return { ok: false, held: true, reason: "direct letter no longer qualifies" };
        const book = await store.listOffers(locationId, { contactId, limit: 500 });
        if (paperAlreadyOut(book, { address: offer.address, offerId }))
          return { ok: false, held: true, reason: "prior offer already exists for this house" };
        const history = await store.listReplyDrafts(locationId, { contactId, limit: 40 });
        if (history.find(d => d.inbound)?.party !== "agent" || history.some(d => ["draft","scheduled","sending"].includes(d.status) && d.inbound))
          return { ok: false, held: true, waitingAgent: true, reason: "waiting for a resolved agent conversation" };
        channels = ["email", "sms"];
        docs = ["image", "pdf"];
      }
      let thread = transcript;
      if (thread == null) {
        try { thread = (await buildTranscript(client, locationId, contactId, { maxCallTranscripts: 0 })).text || ""; }
        catch (e) { return { ok: false, held: true, threadUnread: true, address: offer.address, reason: `couldn't read the thread to check the number (${String(e.message || e).slice(0, 80)}) — held` }; }
      }
      // Nobody pressed it and nobody has checked the number: no paper, unless
      // the agent has already had that number from us.
      // Grok's number goes on Matt's standing word (settings.grokOffers), and only the one it was priced at.
      // One made for an agent we'd told we're passing goes only while its own switch is on (grokOffers.anotherLook).
      const grok = by === "grok";
      if (grok && !(grokOffersOn(fresh) && conversationConfig(fresh).enabled && unattended && offerId === offer.id && offer.grokOffer?.amount === offer.cashAmount && !offer.grokOffer.stopped
        && (!offer.grokOffer.anotherLook || anotherLookSendsOn(fresh))))
        return { ok: false, held: true, reason: "no longer Grok's number to send" };
      const unchecked = (unattended || machine) && !grok ? await numberWaits({ client, store, locationId, saved: fresh, contactId, offer, transcript: thread }) : "";
      if (unchecked) return { ok: false, held: true, waitsForYou: true, ...(unchecked === "unread" ? { threadUnread: true } : {}), address: offer.address, reason: WAITS_FOR_PERSON_LINE };
      const check = paperCheck({ offer, transcript: thread });
      if (!check.ok) {
        await markPaperHeld(offer, check, draftId);
        return { ok: false, held: true, address: offer.address, reason: check.reason };
      }
      // A high-stakes house still in range mode (shared/number-stance.js):
      // the machine puts nothing on paper until we have their read and eyes
      // on it, or Matt approved the number. A person pressing Send has decided.
      if (unattended || forRecord || machine) {
        const cfg = conversationConfig(fresh);
        if (cfg.parties.agent.realmCheck?.highStakes?.enabled) {
          const evs = await store.listContactEvents(locationId, contactId, { limit: 200 }).catch(() => []);
          const stance = await floatStanceFor({ store, offer, config: cfg, dossier: propertyDossier(evs, offer.address) });
          if (stance.mode === "range") {
            const why = { reason: `high-stakes (${stance.why}): a range only until we have ${stanceWaitingFor(stance)}, or you approve the number — no paper by machine` };
            await markPaperHeld(offer, why, draftId);
            return { ok: false, held: true, address: offer.address, reason: why.reason };
          }
        }
      }
      // Nobody pressed anything, and the agent said this house is not a
      // project: no paper on it by itself (Walker Park Rd, 2026-10-09).
      if (unattended) {
        const ruledOut = agentRuledOut(await store.listContactEvents(locationId, contactId, { limit: 200 }).catch(() => []), offer.address);
        if (ruledOut) {
          const why = { reason: `${ruledOut.why} — no paper goes out on it by itself` };
          await markPaperHeld(offer, why, draftId);
          return { ok: false, held: true, address: offer.address, reason: why.reason };
        }
      }
      // Re-issued at their number (acceptedAt) or moved toward it by the walk-away (movedAt):
      // only a send after the newer of the two counts as already sent.
      const since = afterCounter ? [offer.counterBand?.acceptedAt, offer.counterBand?.movedAt].filter(Boolean).sort().at(-1) || null : null;
      if (afterCounter && !since) return { ok: false, reason: "the offer was not re-issued at their number" };
      // Already out — per CHANNEL. A text that went is not an email that went
      // (Lee Dedinsky, 2026-09-17: she asked for it by email, the earlier text
      // read as "already sent", nothing was emailed and the bot said it had been).
      // An email to a different address than last time is a new send too.
      const wanted = (Array.isArray(channels) && channels.length ? channels : so.channels).filter((c) => c === "sms" || c === "email");
      const prior = (offer.sends || []).filter((x) => !since || String(x.ts) > String(since));
      const went = (c) => prior.find((x) => x.results?.[c]?.ok
        && (c !== "email" || !emailTo || String(x.results.email.to || "").toLowerCase() === String(emailTo).toLowerCase()));
      const ch = wanted.filter((c) => !went(c));
      if (!ch.length) { const a = went(wanted[0]) || prior.at(-1); return { ok: true, unchanged: true, address: offer.address, sentAt: a?.ts || null, channels: wanted }; }
      const dk = Array.isArray(docs) && docs.length ? docs : so.docs;
      let r;
      try {
        r = await sendOfferDocs({ locationId, client, offer, message: grok ? message : "", channels: ch, docKeys: dk, direct, live: CARD_SENDS_ENABLED, once: grok ? `grok_letter:${contactId}:${houseKey(offer.address)}` : "", emailTo, emailCc, template: forRecord ? "for_record" : "" });
      } catch (e) {
        if (e.http === 502) return { ok: false, reason: `send failed — ${e.detail}` };
        return { ok: false, reason: e.message };
      }
      if (r.dryRun) return { ok: true, dryRun: true, address: offer.address, channels: ch };
      const delivered = ch.filter((channel) => r.results?.[channel]?.ok);
      // An email they asked for that didn't go is a failure, whatever the text did.
      if (ch.includes("email") && r.results?.email && !r.results.email.ok && (emailTo || ch.length === 1)) {
        return { ok: false, reason: `the email didn't go — ${String(r.results.email.error || "unknown").slice(0, 200)}`, address: offer.address };
      }
      await recordEvent({
        store, locationId, contactId, party: "agent", type: "offer_sent", at: new Date().toISOString(),
        address: offer.address, offerId: offer.id, source: "conversation", ref: draftId,
        data: { channels: delivered, docs: r.sends.at(-1).docs.filter(k => delivered.includes("email") || k === "image"), by: by || (draftId ? "conversation" : "underwrite"), amount: offer.cashAmount || null, ...(forRecord ? { forRecord: true } : {}), ...(emailTo ? { emailTo } : {}) },
      }).catch(() => {});
      // The machine's sends move the card only behind tierOne.followMachineSends (ships
      // off), or when GHL follows the offers (ghlStages "on").
      if (normalizeTierOne(saved?.tierOne).followMachineSends || normalizeGhlStages(saved?.ghlStages).mode === "on") await moveCardToOfferOut({ client, locationId, offer, saved });
      return { ok: true, address: offer.address, channels: delivered, results: r.results, emailTo: r.results?.email?.to || "" };
    },
    setOfferStatus: async ({ contactId, addressHint, status, note = "", amount = 0 }) => {
      // "we_passed" is deliberately absent: walking away from a property is
      // an operator's decision, never something a reply can trigger.
      // "unavailable" is not a decision — the agent told us the house sold
      // or came off the market (reply-agent.js houseGone).
      if (!["countered", "passed", "no_response", "unavailable"].includes(status)) return { ok: false, reason: `not a status this can set: ${status}` };
      const rows = await store.listOffers(locationId, { contactId, limit: 50 });
      const offer = pickOfferForStatus(currentOffers(rows), addressHint, status, { drafts: rows });
      if (!offer?.id) return { ok: false, reason: offer?.reason || "no open offer to mark" };
      const counter = Math.max(0, Math.round(Number(amount) || 0));
      // Already countered: a new number is still news (2026-11-09: an agent
      // who came down from 480 to 430 kept 480 on file, so the Desk showed
      // the old gap and the hold clock never stood down for a call). The
      // same number, or none, changes nothing.
      const newNumber = status === "countered" && counter > 0 && counter !== Math.round(Number(offer.counter?.amount) || 0);
      if (effectiveStatus(offer) === status && !newNumber) return { ok: true, unchanged: true, address: offer.address, status };
      const ts = new Date().toISOString();
      recordStatus(offer, status, dealStr(note, 200), ts, { amount: counter, source: "conversation" });
      // A counter or a no says the price isn't settled: heat the conversation
      // raised comes off (a flag a person set is theirs to clear). A later
      // warm word raises it again.
      if (offer.hot?.by === "conversation") delete offer.hot;
      await store.updateOffer(offer.id, offer);
      await appendDealHistory(client, locationId, contactId, "agent_deal_history",
        historyLine(ts, offer.address, STATUS_HISTORY_PHRASE[status] || status.replace(/_/g, " "), dealStr(note, 200)),
        // The number rides in `data` only. offer_countered's dedupe key is
        // built from its PHRASE, which is a constant — so a backfill lands on
        // the row this write already made. Putting the amount in the phrase
        // would fork every key and duplicate the whole counter history.
        { type: `offer_${status}`, offerId: offer.id, source: "conversation", at: ts, ...(counter ? { data: { amount: counter } } : {}) });
      await syncAgentOfferTag(client, locationId, contactId);
      const stopped = status === "unavailable" ? await stopMachineTextsForOffer({ client, store, locationId, offer }).catch(() => []) : [];
      return { ok: true, address: offer.address, status, amount: counter, stopped: stopped.length };
    },
    // Our reply passed on the house (reply-agent.js, ourReplyPasses): a
    // number we priced on it and never sent — a held draft, or a `new` row
    // never floated or sent — closes as we_passed, so it can't hold the
    // agent's card in Tier 1 (Korey P.'s turnkey Puyallup, 2026-10-06).
    // An offer that went out is never touched: walking away from one stays
    // the operator's call (setOfferStatus).
    retireUnsentOffers: async ({ contactId, addressHint, note = "" }) => {
      if (!contactId || !String(addressHint || "").trim()) return { ok: false, reason: "no house named" };
      const rows = await store.listOffers(locationId, { contactId, limit: 50 }).catch(() => []);
      const wentOut = (o) => Boolean(o.floatSentAt) || (o.sends || []).some((x) => Object.values(x?.results || {}).some((r) => r?.ok));
      const unsent = rows.filter((o) => o?.id && !o.deal && o.address && sameStreet(o.address, addressHint) && !isLogOnly(o)
        && ["draft", "new"].includes(effectiveStatus(o)) && !wentOut(o));
      if (!unsent.length) return { ok: false, reason: "no unsent offer on that house" };
      const ts = new Date().toISOString();
      const why = dealStr(note || "our reply passed on the house", 200);
      for (const o of unsent) {
        recordStatus(o, "we_passed", why, ts, { source: "conversation" });
        o.retired = { at: ts, by: "conversation", reason: "our reply passed on the house" };
        await store.updateOffer(o.id, o);
        await recordEvent({ store, locationId, contactId, party: "agent", type: "offer_we_passed", at: ts, address: o.address, offerId: o.id,
          source: "conversation", dedupeKey: `reply_passed:${o.id}`, data: { phrase: "we passed (our reply turned it down)", by: "conversation" } }).catch(() => {});
      }
      return { ok: true, retired: unsent.length, address: unsent[0].address };
    },
    // A buyer's answer about the walkthrough, filed on the deal
    // (shared/showing.js recordRsvp). Read fresh: the reply may land while
    // the operator is editing the window.
    recordShowingRsvp: async ({ offerId, contactId, name = "", status }) => {
      const offer = await store.getOffer(offerId);
      if (!offer?.deal || offer.locationId !== locationId) return { ok: false, reason: "deal not found" };
      offer.deal.showing = recordRsvp(offer.deal.showing, { contactId, name, status, source: "conversation" });
      offer.deal.updatedAt = new Date().toISOString();
      await store.updateOffer(offer.id, offer);
      return { ok: true };
    },
    // The investor's standing on a deal: passed, or the committed buyer
    // (which advances an under-contract deal to buyer_found, as the Deals
    // page does). Links them first if they weren't.
    setInvestorStatus: async ({ contactId, addressHint, status, reason = null, said: words = "" }) => {
      if (!INVESTOR_STATUSES.includes(status)) return { ok: false, reason: `not an investor status: ${status}` };
      // "soft_commit" pauses outreach on a live deal, which is an operator's
      // judgement about whether a buyer is real — not something a warm text
      // should decide. The bot may mark evaluating, committed (it already
      // needs a person to confirm) or passed; holding the deal back is ours.
      if (status === "soft_commit") return { ok: false, reason: "a soft commit is yours to set on the deal, not the bot's" };
      const found = await findLiveDealFor({ locationId, contactId, addressHint, said: [words, reason?.note].filter(Boolean).join(" ") });
      if (!found.ok) return found;
      const offer = found.offer;
      offer.deal.investors = offer.deal.investors || [];
      const ts = new Date().toISOString();
      let inv = offer.deal.investors.find((i) => i.contactId === contactId);
      const was = inv?.status || "";
      if (!inv) {
        let name = "";
        try { name = contactName(await getContact(client, contactId)) || contactId; } catch { name = contactId; }
        inv = { contactId, name, status, addedAt: ts, updatedAt: ts };
        offer.deal.investors.push(inv);
      } else {
        inv.status = status;
        inv.updatedAt = ts;
      }
      const said = status === "passed" ? normalizePassReason(reason) : null;
      if (said) {
        inv.reason = { ...said, at: ts };
        recordFeedback(offer, { contactId, name: inv.name, code: said.code, note: said.note, status, ts });
      }
      // The last committed buyer passed or is only looking again: selling resumes.
      const reopened = reopenAfterBackOut(offer.deal, { was, contactId, ts });
      if (status === "committed" && offer.deal.stage === "under_contract") {
        offer.deal.stage = "buyer_found";
        (offer.deal.stageHistory = offer.deal.stageHistory || []).push({ stage: "buyer_found", ts });
        // The paperwork: an assignment PDF drafted from the deal and the
        // buyer, when the page asks for it. A draft to review, never sent.
        await draftAssignmentOnCommit({ locationId, offer, inv: { ...inv, contactId }, ts });
        await createContactNote(client, contactId, {
          body: `COMMITTED BUYER — ${offer.address || "property"} (${dateLabel()})` +
            (inv.agreedPrice?.amount
              ? `\nAgreed price: ${fmtMoney(inv.agreedPrice.amount)} (assignment fee ${fmtMoney(inv.agreedPrice.amount - (Number(offer.deal.contractPrice) || 0))})`
              : offer.deal.assignmentFee ? `\nAssignment fee: ${fmtMoney(offer.deal.assignmentFee)}` : ""),
        }).catch(() => {});
      }
      offer.deal.updatedAt = ts;
      // The deal write is the thing that matters and is ours. The two GHL
      // calls after it are bookkeeping on the contact — a missing scope or a
      // flaky call there must not report the whole action as failed when the
      // buyer's standing was in fact recorded.
      await store.updateOffer(offer.id, offer);
      const warn = [];
      await appendDealHistory(client, locationId, contactId, "investor_deal_history",
        historyLine(ts, offer.address, status, said ? feedbackPhrase(said) : ""),
        { type: `investor_${status}`, offerId: offer.id, dealId: offer.id, source: "conversation", at: ts,
          data: said ? { code: said.code, reasonNote: said.note } : {} })
        .catch((e) => warn.push(`ledger: ${String(e?.message || e).slice(0, 80)}`));
      await syncInvestorDealTag(client, locationId, contactId)
        .catch((e) => warn.push(`tag: ${String(e?.message || e).slice(0, 80)}`));
      if (reopened) await recordBackOut({ locationId, offer, contactId, ts, source: "conversation" });
      return {
        ok: true, address: offer.address, status,
        reasonLabel: said ? PASS_REASON_LABEL[said.code] : "",
        warning: warn.join("; "),
        ...(reopened ? { reopened: true } : {}),
      };
    },
    // Feedback without a status change: a price gripe, a "wrong side of the
    // freeway for me". They stay where they are on the deal; we keep what
    // they said.
    recordDealFeedback: async ({ contactId, addressHint, reason, said: words = "" }) => {
      const said = normalizePassReason(reason);
      if (!said) return { ok: false, reason: "nothing to file" };
      const found = await findLiveDealFor({ locationId, contactId, addressHint, said: [words, said.note].filter(Boolean).join(" ") });
      if (!found.ok) return found;
      const offer = found.offer;
      const ts = new Date().toISOString();
      let name = "";
      const known = (offer.deal.investors || []).find((i) => i.contactId === contactId);
      if (known) name = known.name;
      else { try { name = contactName(await getContact(client, contactId)) || contactId; } catch { name = contactId; } }
      recordFeedback(offer, { contactId, name, code: said.code, note: said.note, status: known?.status || "", ts });
      offer.deal.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      await appendDealHistory(client, locationId, contactId, "investor_deal_history",
        historyLine(ts, offer.address, "feedback", feedbackPhrase(said)),
        { type: "feedback", offerId: offer.id, dealId: offer.id, source: "conversation", at: ts, data: { code: said.code, reasonNote: said.note } });
      return { ok: true, address: offer.address, reasonLabel: PASS_REASON_LABEL[said.code] };
    },
    issueDataroomInvite: async ({ contactId, addressHint }) => {
      const live = (await store.listDeals(locationId)).filter((o) => LIVE_DEAL_STAGES.has(o.deal?.stage));
      const offer = pickDealByAddress(live, addressHint);
      if (!offer) throw new Error(live.length ? "which deal? — no property named in the message" : "no live deals");
      const rooms = await store.listDatarooms(locationId, { offerId: offer.id, limit: 5 });
      const room = rooms.find((r) => r.status === "active" && r.kind !== "portfolio" && r.kind !== "offer");
      if (!room) throw new Error(`no dataroom for ${offer.address} — build one first`);
      const out = await issueDataroomInvite({
        store, client, room, contactId, send: true, dryRun: false,
        baseUrl: dataroomBaseUrl, sendsEnabled: CARD_SENDS_ENABLED, getContact, sendSms,
      });
      return {
        sent: Boolean(out.send?.sent), address: offer.address,
        reason: out.send?.error || (out.send?.dryRun ? "sends are off on the broker — link issued, not texted" : ""),
      };
    },
  });

  // How many attachments a webhook body describes, whatever shape it took.
  function countAttachments(v) {
    if (v == null || v === "" || v === false) return 0;
    if (Array.isArray(v)) return v.filter(Boolean).length;
    if (typeof v === "number") return Math.max(0, Math.round(v));
    if (typeof v === "string") {
      const t = v.trim();
      if (!t || t === "[]" || t === "0" || t === "false") return 0;
      return t.split(/[\s,]+/).filter(Boolean).length;
    }
    return 1;
  }

  // The deal a message is about, by the street line. addressKey normalises
  // both sides; a bare street ("54th") falls back to a contains check.
  // Which of an agent's offers a status from the conversation lands on.
  // It used to be "the address match, else the first non-draft offer" — and
  // the first one could be a house they passed on months ago, so a no about
  // today's offer filed the wrong record. Now: an open offer (new, sent,
  // countered) that matches the address, else the agent's ONLY open offer;
  // several open and no address named is refused rather than guessed. A
  // counter may also reopen a closed offer, but only by address — an agent
  // coming back with a number on a house they passed on is real, a guess isn't.
  //
  // `drafts`: their no, or "it sold", on a house we priced and never sent (a
  // held draft) closes that draft. Brent S., 2026-10-16: the underwrite on
  // 4203 E Congress stopped early, Matt texted a number by hand, the agent
  // said "not at this time", and the pass found no open offer, so the draft
  // held his GHL card in Tier 1. A counter never lands on one: we never sent
  // a number to counter.
  const DRAFT_CLOSING_STATUSES = new Set(["passed", "unavailable"]);
  function pickOfferForStatus(offers = [], hint = "", status = "", { drafts = [] } = {}) {
    const live = offers.filter((o) => o && o.status !== "draft" && !o.deal);
    const open = live.filter((o) => OPEN_STATUSES.has(effectiveStatus(o)));
    const byAddress = pickDealByAddress(open, hint) || (open.length === 1 && !String(hint || "").trim() ? open[0] : null);
    if (byAddress) return byAddress;
    const held = DRAFT_CLOSING_STATUSES.has(status) ? drafts.filter((o) => o && o.status === "draft" && !o.deal && o.address) : [];
    if (String(hint || "").trim()) {
      const draft = pickDealByAddress(held, hint);
      if (draft) return draft;
      const closed = pickDealByAddress(live, hint);
      // A counter reopens a house they passed on, never one we walked away
      // from (Matt, 2026-11-09: Mary S.'s price drop and Ed K.'s lower
      // number each turned our pass back into a
      // counter, and the card bounced Tier 2 → Offer Out → Needs Matt). The
      // one exception is the held sweep's quiet pass with no number of ours
      // out, which stays open to their numbers (reopensOnTheirNumbers).
      const ourPass = closed && effectiveStatus(closed) === "we_passed" && !reopensOnTheirNumbers(closed);
      if (closed && status === "countered" && ourPass) return { reason: `we passed on ${closed.address}; their number doesn't reopen it` };
      if (closed && (status === "countered" || effectiveStatus(closed) === status)) return closed;
      // "It sold", in answer to a check-in on a house they passed on: it
      // lands on that row. A house we walked away from stays ours.
      if (closed && status === "unavailable" && REVIVABLE_STATUSES.has(effectiveStatus(closed))) return closed;
      // The house they named is ours and closed: what they said is about IT,
      // never about their other house (34418 54th Ave S, 2026-09-23: "your
      // price is firm" on the passed 54th made 28605 51st Pl S hot).
      if (closed) return { reason: `the offer on ${closed.address} is ${effectiveStatus(closed).replace(/_/g, " ")}` };
      if (!open.length) return { reason: "no open offer on that address" };
      return open.length === 1 ? open[0] : { reason: "the message named a house with no open offer, and the agent has several" };
    }
    // No house named: the only one being priced lately, never a guess among several.
    const recent = held.filter((o) => Date.now() - (Date.parse(o.createdAt || "") || 0) <= HELD_DAYS * 86400000);
    if (!open.length && recent.length === 1) return recent[0];
    if (!open.length) return { reason: recent.length ? "several houses being priced and the message named none" : "no open offer to mark" };
    return { reason: "more than one open offer and the message named no address" };
  }

  function pickDealByAddress(deals, hint) {
    const h = String(hint || "").trim();
    if (!h) return deals.length === 1 ? deals[0] : null;
    const key = addressKey(h);
    const exact = key && deals.find((o) => addressKey(o.address || "") === key);
    if (exact) return exact;
    const street = h.split(",")[0].trim().toLowerCase();
    return (street.length >= 4 && deals.find((o) => String(o.address || "").toLowerCase().includes(street))) || null;
  }

  /* ---- config ---- */
  router.get("/automations/conversation/config", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      res.json({ ok: true, config: conversationConfig(saved), seeded: !saved.conversationAi, sendsEnabled: CARD_SENDS_ENABLED });
    } catch (err) { fail(res, err); }
  });

  // The ONLY writer of settings.conversationAi. Whole-blob replace, normalised.
  // (Under /automations/ on purpose: a one-segment path here is eaten by the
  // GET /:id offer route above.)
  router.put("/automations/conversation/config", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const body = req.body?.config && typeof req.body.config === "object" ? req.body.config : {};
      const config = await saveConversationConfig(store, locationId, body);
      res.json({ ok: true, config });
    } catch (err) { fail(res, err); }
  });

  // The kill switch. One click, saved at once — not a form field you have to
  // remember to Save, because the moment you want this is the moment you
  // don't want to think. Turning it off also HOLDS every reply already
  // counting down to an auto-send: "it's acting up" means the one queued
  // three minutes ago is exactly the one that must not go out.
  // Let the bot back in for one contact. The hands-off tags are the same
  // ones the old GHL bot used, so contacts it silenced years ago still carry
  // them; the held row shows the tag and this is its one-click undo.
  router.post("/automations/conversation/resume", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = dealStr(req.body?.contactId, 64);
      if (!contactId) return res.status(400).json({ error: "contactId required" });
      const config = conversationConfig((await store.getOfferSettings(locationId)) || {});
      const tags = (config.routing?.botOffTags || []).filter((t) => !t.includes("*"));
      if (!tags.length) return res.json({ ok: true, removed: [] });
      await removeContactTags(client, contactId, tags);
      await recordEvents({ store, locationId, contactId, events: tags.map((tag) => ({
        type: "tag_removed", at: new Date().toISOString(), source: "operator", ref: "resume-bot", data: { tag },
      })) });
      res.json({ ok: true, removed: tags });
    } catch (err) { fail(res, err); }
  });

  router.post("/automations/conversation/enabled", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const b = req.body || {};
      const enabled = b.enabled === true || String(b.enabled).toLowerCase() === "true";
      const saved = (await store.getOfferSettings(locationId)) || {};
      const config = normalizeConversationAi({ ...conversationConfig(saved), enabled });
      await store.saveOfferSettings(locationId, { ...saved, conversationAi: config });
      const held = enabled ? 0 : await holdScheduledDrafts(locationId, "the Conversation AI was switched off");
      res.json({ ok: true, config, held });
    } catch (err) { fail(res, err); }
  });

  // Every reply counting down to an auto-send goes back to a plain draft.
  // Used by the kill switch and by the autonomy dial when it turns down.
  async function holdScheduledDrafts(locationId, reason) {
    let held = 0;
    // Every one of them, a page at a time: a round queues more than one page.
    // A held row leaves "scheduled", so the next page starts past the misses.
    const size = 200;
    let missed = 0;
    for (;;) {
      const scheduled = await store.listReplyDrafts(locationId, { status: "scheduled", offset: missed, limit: size }).catch(() => []);
      for (const d of scheduled) {
        const ts = new Date().toISOString();
        const ok = await store.updateReplyDraft(d.id, {
          ...d, status: "draft", sendAt: null, heldAt: ts,
          flags: [...(d.flags || []), `held: ${reason}`],
          autoSend: { ...(d.autoSend || {}), decided: false, reason },
          updatedAt: ts,
        }).catch(() => false);
        if (ok !== false) held++; else missed++;
      }
      if (scheduled.length < size) return held;
    }
  }

  // The autonomy dial: Off / Cautious / Normal / Fully autonomous. One
  // position for every self-driving switch at once (shared/autonomy.js),
  // so the operator never has to set forty checkboxes to mean one thing.
  // GET says which mode the settings match right now ("custom" when they
  // were set by hand) and which broker env flags would still hold a mode
  // back. PUT applies one — it writes the Conversation AI blob, the
  // outreach sweep and the dispo waves in one save, and turning the dial
  // DOWN holds every reply already counting down, like the kill switch.
  const brokerFlags = () => ({
    sendsEnabled: CARD_SENDS_ENABLED,
    underwriteLive: AUTO_UNDERWRITE_ENABLED,
    importsEnabled: process.env.OUTREACH_IMPORTS_ENABLED === "true",
    blastsEnabled: process.env.DISPO_BLASTS_ENABLED === "true",
  });
  const autonomyView = (saved) => ({
    mode: detectAutonomy(saved),
    modes: AUTONOMY_MODES.map((key) => ({ key, label: AUTONOMY_LABEL[key], gloss: AUTONOMY_GLOSS[key], does: AUTONOMY_DOES[key] })),
    broker: brokerFlags(),
  });
  router.get("/automations/autonomy", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      res.json({ ok: true, ...autonomyView(saved) });
    } catch (err) { fail(res, err); }
  });
  router.put("/automations/autonomy", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const mode = String(req.body?.mode || "").toLowerCase();
      if (!AUTONOMY_MODES.includes(mode)) return res.status(400).json({ error: `mode must be one of ${AUTONOMY_MODES.join(", ")}` });
      const saved = (await store.getOfferSettings(locationId)) || {};
      const before = detectAutonomy(saved);
      const next = applyAutonomy(saved, mode);
      await store.saveOfferSettings(locationId, next);
      // Down is any move that takes something away: a switch off, an intent
      // off an allowlist, stricter send rules. Custom pressing its own mode
      // again after new switches shipped only adds, and holds nothing.
      const down = autonomyTurnsDown(saved, mode);
      const held = down ? await holdScheduledDrafts(locationId, `the autopilot was set to ${AUTONOMY_LABEL[mode]}`) : 0;
      console.log(`autonomy: ${locationId} ${before} → ${mode}${held ? ` (held ${held})` : ""}`);
      res.json({ ok: true, before, held, ...autonomyView(next), config: conversationConfig(next) });
    } catch (err) { fail(res, err); }
  });

  // The undo for a hold the dial made (2026-09-18: pressing Full from Custom
  // pulled back ten nudges that only needed their clock). Each draft the dial
  // held goes back to "scheduled" when dialHeldReleasable says so: what the
  // machine starts is spread across the day, an answer goes in a minute. A
  // dry run unless told otherwise. No names in the answer or the log.
  const STARTED_KINDS = new Set(["offer_nudge", "passed_checkin", "blast_nudge", "dataroom_nudge", "deal_followup", "outreach_nudge", "outreach_open"]);
  router.post("/automations/autonomy/release-held", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const dryRun = req.body?.dryRun !== false;
      const saved = (await store.getOfferSettings(locationId)) || {};
      const a = conversationConfig(saved).autoSend || {};
      const drafts = await store.listReplyDrafts(locationId, { status: "draft", limit: 200 }).catch(() => []);
      const rows = [];
      for (const d of drafts) {
        const now = Date.now();
        const verdict = dialHeldReleasable(d, saved, now);
        if (!verdict.ok) { if (verdict.reason !== "not held by the dial") rows.push({ draftId: d.id, intent: d.intent, released: false, reason: verdict.reason }); continue; }
        const sendAt = STARTED_KINDS.has(d.outbound?.kind)
          ? spreadAcrossDay({ now, quietHours: machineHours(a), hours: a.nudgeSpreadHours ?? 8, weekends: a.weekends || "all", offDays: a.offDays || [] })
          : nextSendTime({ now, delayMs: 60000, quietHours: a.quietHours });
        if (!dryRun) {
          const ts = new Date(now).toISOString();
          await store.updateReplyDraft(d.id, { ...d, status: "scheduled", sendAt, scheduledAt: ts, heldAt: null, updatedAt: ts,
            flags: [...(d.flags || []).filter((f) => !/^held: the autopilot was set to /.test(String(f))), "back on its clock: the dial's hold was undone"],
            autoSend: { ...(d.autoSend || {}), decided: true, reason: "back on its clock — the dial's hold was undone" } });
        }
        rows.push({ draftId: d.id, intent: d.intent, released: true, sendAt });
      }
      console.log(`autonomy: ${locationId} release-held ${dryRun ? "(dry run) " : ""}${rows.filter((r) => r.released).length} of ${rows.length}`);
      res.json({ ok: true, dryRun, released: rows.filter((r) => r.released).length, rows });
    } catch (err) { fail(res, err); }
  });

  // The location's GHL workflows, for the action picker. A missing scope is
  // an answer, not an error — the page shows what to add.
  // The calendars the booking guard may offer times from. Degrades like the
  // workflow list when the token lacks calendars.readonly.
  router.get("/automations/conversation/calendars", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      try {
        res.json({ ok: true, calendars: await listCalendars(client, locationId) });
      } catch (e) {
        if (e?.status === 401 || e?.status === 403) {
          return res.json({ ok: false, scopeMissing: true, calendars: [], error: "the token lacks the calendars.readonly scope — add it (and calendars/events.write) to the Private Integration" });
        }
        res.json({ ok: false, calendars: [], error: e?.message || "could not list calendars" });
      }
    } catch (err) { fail(res, err); }
  });

  router.get("/automations/conversation/workflows", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      try {
        res.json({ ok: true, workflows: await listWorkflows(client, locationId) });
      } catch (e) {
        if (e?.status === 401 || e?.status === 403) {
          return res.json({
            ok: false, scopeMissing: true, workflows: [],
            error: "the token lacks the workflows.readonly scope — add it to the Private Integration in GHL and this list will fill",
          });
        }
        res.json({ ok: false, workflows: [], error: e?.message || "could not list workflows" });
      }
    } catch (err) { fail(res, err); }
  });

  /* ---- the webhook ---- */
  // Target of ONE GHL Workflow: Customer Replied → Webhook. No tag filter is
  // needed in GHL — the broker tells an agent from an investor by the tag
  // rules on the page, and holds (or answers generically) when it can't.
  //
  //   POST { location_id, secret, contactId, message, channel?, party? }
  //   → 202 { ok, jobId }
  //
  // Answers at once; the draft is written in the background and lands in the
  // outbox (GET below) and on the contact as a note + `reply-draft` tag. Same
  // credential rule as the underwriter, for the same reason: this spends
  // Anthropic tokens on nothing but a location id.
  async function conversationWebhook(req, res) {
    try {
      const b = req.body || {};
      b.location_id = b.location_id || b.locationId || b.location?.id || b.customData?.location_id;
      const { locationId, client } = resolveLocation(req);
      if (!LOCATION_KEYS[locationId] && !secretOk(secretFrom(req))) {
        return res.status(403).json({
          error: !AUTO_UNDERWRITE_SECRET
            ? "the Conversation AI needs a credential — set AUTO_UNDERWRITE_SECRET on the broker"
            : secretFrom(req)
            ? "the secret sent doesn't match AUTO_UNDERWRITE_SECRET on the broker"
            : "no secret was sent — add it to the webhook as an x-underwrite-secret header, a ?secret= query param, or \"secret\" in a custom JSON body",
        });
      }
      const contactId = String(
        b.contactId || b.contact_id || b.contact?.id || b.customData?.contact_id || ""
      ).slice(0, 64);
      if (!contactId) return res.status(400).json({ error: "contact_id required" });
      const message = pickInboundText(b).slice(0, 4000);
      // A photo with no words arrives as an empty body plus attachments —
      // GHL exposes them as a list, a URL string, or a count depending on
      // the trigger. Any of those is enough to know there was one.
      const rawAttachments = b.attachments ?? b.attachment ?? b.customData?.attachments ?? b.message?.attachments;
      const attachments = countAttachments(rawAttachments);
      if (!message.trim() && !attachments) {
        // Say exactly what arrived. This line lands in the GHL workflow's
        // execution log, which is the only place the real payload shape is
        // visible from — guessing at it cost us a day.
        const shape = Object.keys(b).slice(0, 12).join(", ") || "(empty body)";
        const mt = b.message === undefined ? "absent" : Array.isArray(b.message) ? "array" : typeof b.message;
        const stringified = [b.message, b.body, b.text, b.customData?.message].some(isStringifiedObject);
        return res.status(400).json({
          error: stringified
            ? "the message field arrived already stringified as \"[object Object]\" — the workflow is sending {{message}}; send {{message.body}} instead"
            : `message required — pass {{message.body}}. Body had: ${shape}; message was ${mt}`,
          receivedKeys: Object.keys(b).slice(0, 20),
          messageType: mt,
        });
      }
      // GHL names the channel in several places depending on the trigger.
      const rawChannel = String(
        b.channel || b.messageType || b.type || b.customData?.channel ||
        (b.message && typeof b.message === "object" ? b.message.messageType || b.message.type : "") || ""
      ).toLowerCase();
      const channel = rawChannel.includes("email") ? "email" : "sms";
      const party = String(b.party || b.customData?.party || "").toLowerCase();
      const urls = attachmentUrls(rawAttachments);

      // On the record before any reply job exists (reply-agent.js
      // recordInbound): a deploy or a crash in the next minute can't lose
      // that it came, and GHL sending it again can't draft it twice.
      const messageId = String(b.messageId || b.message_id || b.customData?.message_id || b.customData?.messageId ||
        (b.message && typeof b.message === "object" ? b.message.id || b.message.messageId || "" : "") || "").slice(0, 80);
      const received = await recordInbound({ store, locationId, contactId, party, channel, messageId, message, attachmentUrls: urls, attachments });

      const saved = await store.getOfferSettings(locationId);
      const { skipped, job } = await startReply({
        client, locationId, saved, store, contactId, message, channel, party, attachments, attachmentUrls: urls,
        sendsEnabled: CARD_SENDS_ENABLED, deps: conversationDeps({ client, locationId, saved }), received,
      });
      // A cap hit (or the bot being switched off) answers 200, not 4xx — a
      // GHL workflow that gets an error retries, and retrying is exactly
      // what the cap exists to stop.
      if (skipped) {
        // A cap skip used to leave nothing anywhere: no draft, no note, no row.
        // On 2026-09-14 the 60-a-day cap filled at 11:56 AM and a dozen agents'
        // replies — two counters among them — went unanswered with no trace
        // until someone asked why a thread had gone quiet. Say it on the
        // contact, where the person answering by hand will look.
        if (/daily cap/.test(skipped)) {
          console.log(`conversation webhook skipped ${contactId}: ${skipped}`);
          createContactNote(client, contactId, {
            body: `Conversation AI did not answer this text — ${skipped}. The message is in the thread above; answer it by hand, or raise the cap on Automation → Bot replies → Advanced and redraft it.`,
          }).catch(() => {});
        }
        return res.json({ ok: true, started: false, skipped });
      }
      res.status(202).json({ ok: true, started: true, jobId: job.id, party: job.party || null });
    } catch (err) { fail(res, err); }
  }
  router.post("/automations/reply", conversationWebhook);
  router.post("/automations/conversation", conversationWebhook);

  // Re-run a reply the webhook never delivered — a cap skip, a broker restart
  // mid-job, a GHL workflow that didn't fire. The text is read back from GHL
  // (the contact's newest inbound message), never typed in, and goes through
  // exactly the pipeline the webhook would have run: caps, stand-down, gates,
  // auto-send. Location-gated like every other operator route, because this
  // is a person pressing a button, not a workflow firing.
  //
  //   POST { contactId } → 202 { ok, jobId, message, at }
  router.post("/automations/conversation/redraft", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = dealStr(req.body?.contactId, 64);
      if (!contactId) return res.status(400).json({ error: "contactId required" });
      let latest;
      try {
        latest = await getLatestInboundMessage(client, locationId, contactId);
      } catch (e) {
        if (e?.status === 401 || e?.status === 403) {
          return res.status(400).json({ error: "the GHL token lacks conversations.readonly, so the text can't be read back" });
        }
        throw e;
      }
      if (!latest) return res.status(404).json({ error: "this contact has no inbound text to answer" });
      const saved = await store.getOfferSettings(locationId);
      const { skipped, job } = await startReply({
        client, locationId, saved, store, contactId,
        message: latest.body.slice(0, 4000),
        channel: /email/i.test(latest.type) ? "email" : "sms",
        attachments: latest.attachments,
        sendsEnabled: CARD_SENDS_ENABLED, deps: conversationDeps({ client, locationId, saved }),
      });
      if (skipped) return res.status(409).json({ error: skipped, message: latest.body.slice(0, 200), at: latest.at });
      res.status(202).json({ ok: true, jobId: job.id, message: latest.body.slice(0, 200), at: latest.at });
    } catch (err) { fail(res, err); }
  });

  // A phone call, as an inbound. Target of a GHL workflow "Call Status →
  // completed → Webhook", same credential as the text webhook:
  //   POST { location_id, contact_id, message_id?, direction?, secret }
  // Answers 202 at once; the broker waits for GHL's transcript (up to ~10
  // minutes), then runs the same pipeline a text goes through.
  router.post("/automations/call", async (req, res) => {
    try {
      const b = req.body || {};
      b.location_id = b.location_id || b.locationId || b.location?.id || b.customData?.location_id;
      const { locationId, client } = resolveLocation(req);
      if (!LOCATION_KEYS[locationId] && !secretOk(secretFrom(req))) {
        return res.status(403).json({ error: AUTO_UNDERWRITE_SECRET ? "the secret sent doesn't match AUTO_UNDERWRITE_SECRET on the broker" : "set AUTO_UNDERWRITE_SECRET on the broker" });
      }
      const contactId = String(b.contactId || b.contact_id || b.contact?.id || b.customData?.contact_id || "").slice(0, 64);
      if (!contactId) return res.status(400).json({ error: "contact_id required" });
      const messageId = String(b.message_id || b.messageId || b.customData?.message_id || (b.message && typeof b.message === "object" ? b.message.id : "") || "").slice(0, 80);
      const direction = String(b.direction || b.customData?.direction || b.call?.direction || "").toLowerCase();
      const saved = await store.getOfferSettings(locationId);
      const { skipped, job } = await startCallIntake({
        client, locationId, saved, store, contactId, messageId, direction, sendsEnabled: CARD_SENDS_ENABLED,
        deps: conversationDeps({ client, locationId, saved }),
      });
      if (skipped) return res.json({ ok: true, started: false, skipped });
      res.status(202).json({ ok: true, started: true, jobId: job.id });
    } catch (err) { fail(res, err); }
  });
  router.get("/automations/call", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, jobs: listCallJobs(locationId).slice(-50) });
    } catch (err) { fail(res, err); }
  });

  /* ---- the follow-up clock ---- */
  // The preview is the point of this pair. An operator is being asked to let
  // the bot text people unprompted, and "show me exactly who would get one
  // today, without sending anything" is the only honest way to ask.

  router.get("/automations/conversation/follow-ups", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const job = publicFollowUpJob(getFollowUpJob(locationId));
      // The day's run as the durable cursor has it (daily-gate.js): what the
      // last one did, whether it failed, how many tries today. Survives a
      // redeploy, unlike `job`.
      const cursor = await store.getJobCursor?.(locationId, FOLLOW_UP_CURSOR).catch(() => null);
      const daily = cursor ? { at: cursor.at, tries: cursor.doc?.tries || null, running: Boolean(cursor.doc?.run), failed: Boolean(cursor.doc?.failed), error: cursor.doc?.error || null, last: cursor.doc?.last || null } : null;
      if (req.query.preview !== "1" && req.query.preview !== "true") return res.json({ ok: true, job, daily, sendsEnabled: CARD_SENDS_ENABLED });
      const config = conversationConfig(saved);
      const now = Date.now();
      const [agents, investors, stops] = await Promise.all([
        agentCandidates({ store, locationId, config, now }),
        investorCandidates({ store, locationId, config, now }),
        botEventsByContact({ store, locationId }).catch(() => new Map()),
      ]);
      const due = [];
      for (const c of [...agents, ...investors]) {
        const fu = config.parties[c.party].followUp;
        // Stopped, paused or paced (shared/bot-hold.js), as the sweep reads it.
        const theirs = stops.get(c.contactId) || [];
        const hold = botHold({ events: theirs, offerId: c.offerId || null, now });
        const d = hold.held ? { due: false, reason: holdLine(hold) } : dueStep({
          steps: c.ladder.steps, startedAt: c.startedAt, sentSteps: c.sentSteps,
          lastInboundAt: c.lastInboundAt || null, lastTouchAt: c.lastTouchAt || null, now,
          stopOnAnyInbound: fu.stopOnAnyInbound, minHoursBetween: fu.minHoursBetween,
          repeatEvery: c.ladder.repeatEvery, pace: paceOf({ events: theirs }).factor,
        });
        due.push({ contactId: c.contactId, party: c.party, kind: c.kind, address: c.address,
                   startedAt: c.startedAt, due: d.due, step: d.step ?? null, reason: d.reason || "" });
      }
      // Hold, then pass: who'd get a check-in after our held number, and
      // which houses would be passed — shown even with the switch off.
      const holds = await runCounterHolds({ locationId, saved, store, config, now, dryRun: true, ignoreSwitch: true }).catch(() => []);
      // The second look at a strong past offer (shared/second-look.js): who
      // the next sweep would ask, and why — shown even with the switch off.
      const looks = await secondLookCandidates({ store, locationId, config, now, ignoreSwitch: true }).catch(() => []);
      res.json({ ok: true, job, daily, sendsEnabled: CARD_SENDS_ENABLED, considered: due.length, candidates: due, counterHolds: { enabled: Boolean(config.parties.agent.counterHold?.enabled), rows: holds },
        secondLooks: { enabled: Boolean(config.parties.agent.followUp?.secondLook?.enabled), rows: looks.map((c) => ({ contactId: c.contactId, offerId: c.offerId, address: c.address, step: c.step, theirs: c.theirs, source: c.source, gapPct: c.gapPct, why: c.why })) } });
    } catch (err) { fail(res, err); }
  });

  router.post("/automations/conversation/follow-ups/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      // Same double gate as every other send in here: a live run has to be
      // asked for explicitly AND the broker's send flag has to be on.
      const dryRun = req.body?.dryRun !== false;
      const job = startFollowUpSweep({
        client, locationId, saved, store, sendsEnabled: CARD_SENDS_ENABLED, dryRun,
        trigger: "manual", deps: conversationDeps({ client, locationId, saved }),
      });
      res.status(202).json({ ok: true, job: publicFollowUpJob(job) });
    } catch (err) { fail(res, err); }
  });

  // "Nudge them" on a deal nobody opened (Today's blast_no_opens): the
  // follow-up sweep for this deal's buyers only — its blasts by offer id or a
  // GHL workflow's by street. Same double gate as the whole sweep: a live run
  // is asked for, and the broker's send flag is on.
  router.post("/:id/deal/nudge-buyers", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const saved = (await store.getOfferSettings(locationId)) || {};
      const dryRun = req.body?.dryRun !== false;
      const job = startFollowUpSweep({
        client, locationId, saved, store, sendsEnabled: CARD_SENDS_ENABLED, dryRun,
        trigger: "deal", scope: { offerId: offer.id, address: offer.address || "" }, deps: conversationDeps({ client, locationId, saved }),
      });
      res.status(202).json({ ok: true, job: publicFollowUpJob(job) });
    } catch (err) { fail(res, err); }
  });

  // Float a number by hand. The robot does this on its own when an underwrite
  // lands and again when the agent's read arrives — but it logs a skip and
  // moves on when the bot was off, the key was missing, or the take check
  // hadn't been answered, and until now there was no way to retry from the
  // console. Same gates as the automatic path: a realm check still waits for
  // the agent's read unless the take check is switched off, and `skipped`
  // says so in the operator's words.
  router.post("/:id/float", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const kind = req.body?.kind === "take_check" ? "take_check" : "realm_check";
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "no such offer" });
      if (offer.deal) return res.status(409).json({ error: "that offer is already a deal" });
      if (!OPEN_STATUSES.has(effectiveStatus(offer))) return res.status(409).json({ error: `nothing to float on a ${effectiveStatus(offer)} offer` });
      if (!offer.contactId) return res.status(409).json({ error: "the offer has no contact to text" });
      const fresh = (await store.getOfferSettings(locationId)) || {};
      // { preview: true }: draft it and show it, nothing saved or sent (one
      // model call). `realmCheck` tries the float's switches without saving
      // them — how a new way of floating gets read on real offers first.
      if (req.body?.preview === true) {
        const rcOver = req.body?.realmCheck && typeof req.body.realmCheck === "object" ? req.body.realmCheck : null;
        const cai = fresh.conversationAi || {};
        const agent = cai.parties?.agent || {};
        const saved = rcOver
          ? { ...fresh, conversationAi: { ...cai, parties: { ...(cai.parties || {}), agent: { ...agent, realmCheck: { ...(agent.realmCheck || {}), ...rcOver } } } } }
          : fresh;
        const p = await previewProactive({ client, locationId, saved, store, contactId: offer.contactId, kind, offer });
        return res.json({ ok: true, kind, preview: true, skipped: p.skipped || null, contactName: p.contactName || offer.contactName || "",
          reply: p.reply || "", chars: String(p.reply || "").length, held: Boolean(p.held), flags: p.flags || [] });
      }
      const r = await startProactive({
        client, locationId, saved: fresh, store, contactId: offer.contactId, kind, offer,
        sendsEnabled: CARD_SENDS_ENABLED, deps: conversationDeps({ client, locationId, saved: fresh }),
        personAsked: true,
      });
      if (!r.skipped) await markProactive(offer.id, kind);
      res.status(r.skipped ? 200 : 202).json({ ok: true, kind, skipped: r.skipped || null, job: r.job ? publicReplyJob(r.job) : null });
    } catch (err) { fail(res, err); }
  });

  router.post("/automations/conversation/follow-ups/cancel", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, canceled: cancelFollowUpSweep(locationId) });
    } catch (err) { fail(res, err); }
  });

  // Hand-written drafts, filed straight into the outbox. Body: { drafts: [{
  // offerId, reply, contactName? }] }. Each lands as status "draft" (never
  // scheduled, so nothing leaves until someone presses Send) with
  // outbound.kind "check_in", and supersedes that contact's open draft the
  // same way a new reply would. The offer supplies contact and address.
  router.post("/automations/conversation/drafts", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const input = Array.isArray(req.body?.drafts) ? req.body.drafts.slice(0, 100) : [];
      if (!input.length) return res.status(400).json({ error: "drafts[] is required" });
      const rows = [];
      for (const x of input) {
        const reply = String(x?.reply || "").trim();
        const offer = x?.offerId ? await store.getOffer(String(x.offerId)) : null;
        if (!offer || offer.locationId !== locationId) { rows.push({ offerId: x?.offerId || null, error: "no such offer" }); continue; }
        if (!offer.contactId) { rows.push({ offerId: offer.id, error: "the offer has no contact" }); continue; }
        if (!reply) { rows.push({ offerId: offer.id, error: "empty reply" }); continue; }
        const contactId = offer.contactId;
        const contactName = String(x.contactName || offer.contactName || "");
        const open = [];
        for (const status of ["draft", "scheduled"]) open.push(...await store.listReplyDrafts(locationId, { contactId, status, limit: 5 }).catch(() => []));
        const ts = new Date().toISOString();
        for (const old of open) await store.updateReplyDraft(old.id, { ...old, status: "superseded", sendAt: null, updatedAt: ts }).catch(() => {});
        const record = await store.createReplyDraft({
          locationId, contactId, contactName, status: "draft", channel: "sms", jobId: null,
          inbound: "", outbound: { kind: "check_in", offerId: offer.id, address: offer.address || "", amount: offer.cashAmount || null },
          reply, intent: "check_in", confidence: "high", needsHuman: false, humanReason: "",
          summary: String(x.summary || `Checks back on ${offer.address || "the offer"} after they passed.`).slice(0, 500),
          propertyAddress: offer.address || "", counterAmount: null, autoSendable: false, flags: [], party: "agent", partySource: "operator",
          matchedTags: { agent: [], investor: [] }, contextSummary: {}, offersInContext: 0,
          autoSend: { decided: false, reason: "hand-written check-in" }, humanActive: null, actions: [],
          supersededIds: open.map((o) => o.id), warnings: [], noteOnAutoSend: false, promptVersion: 3, updatedAt: ts,
        });
        rows.push({ offerId: offer.id, contactId, draftId: record.id, superseded: open.length });
      }
      res.json({ ok: true, created: rows.filter((r) => r.draftId).length, rows });
    } catch (err) { fail(res, err); }
  });

  /* ---- the outbox ---- */
  // Every draft waiting on a person or counting down to an auto-send, plus
  // anything being drafted right now, plus whether Send would actually send.
  router.post("/automations/conversation/archive-owner-drafts",async(req,res)=>{
    try {
      const {locationId}=resolveLocation(req);
      const ids=req.body?.ids;
      if(!Array.isArray(ids)||!ids.length||ids.length>1000||
        ids.some(id=>typeof id!=="string"||!(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))))
        return res.status(400).json({error:"Explicit owner draft IDs required"});
      const saved=await store.getOfferSettings(locationId);
      if(saved?.lotFinder?.focus!=="builders") return res.status(409).json({error:"Pause owner outreach first"});
      res.json({ok:true,archived:await store.archiveOwnerDrafts(locationId,ids)});
    }catch(err){fail(res,err)}
  });

  async function conversationOutbox(req, res) {
    try {
      const { locationId } = resolveLocation(req);
      // The held drafts added up (2026-12-10 audit UX10-F2): a person's
      // replies, and the machine's own texts by kind and why they wait, with
      // how many were held past the lane's four days (ARC-04). Location-wide
      // only; null when the store can't say. Counts and short reasons.
      const messageLane=req.query.preview==="1" && ["agents","luxury"].includes(req.query.lane) ? req.query.lane : "all";
      const heldRead = () => Promise.resolve(store.heldDraftGroups?.(locationId, { messageLane, staleBefore: new Date(Date.now() - LANE_BACK_ON_CLOCK_MS).toISOString() }))
        .then((rows) => (Array.isArray(rows) ? heldSummary(rows) : null)).catch(() => null);
      const count = (status, contactId = null) => Promise.resolve(store.countReplyDrafts?.(locationId, { messageLane, status, ...(contactId ? { contactId } : {}) })).catch(() => null);
      const countsOf = (held, scheduled) => (Number.isFinite(held) && Number.isFinite(scheduled) ? { draft: held, scheduled } : null);
      // Compact, read-only inbox. Order at the store before limiting, so a
      // long-standing appointment is not displaced by newer creations.
      if (req.query.preview === "1") {
        const detail = ["scheduled", "draft", "replies"].includes(req.query.show) ? req.query.show : "";
        const draftsWanted = detail==="draft" || detail==="replies";
        const size = detail==="replies" ? 200 : 20;
        const offset = Number(req.query.offset ?? 0);
        if (!Number.isSafeInteger(offset) || offset<0) return res.status(400).json({error:"Invalid offset"});
        const [saved, held, scheduled, queue, waiting, groups] = await Promise.all([
          store.getOfferSettings(locationId), count("draft"), count("scheduled"),
          store.listReplyDrafts(locationId, {messageLane,status:"scheduled",dueBy:"9999-12-31T23:59:59.999Z",offset:detail==="scheduled"?offset:0,limit:detail==="scheduled"?size+1:1}),
          draftsWanted ? store.listReplyDrafts(locationId,{messageLane,status:"draft",answersOnly:detail==="replies",offset,limit:size+1}) : [],
          heldRead(),
        ]);
        const page = detail==="scheduled" ? queue : waiting;
        const rows = page.slice(0,size);
        const first = detail==="scheduled" && offset ? (await store.listReplyDrafts(locationId,{messageLane,status:"scheduled",dueBy:"9999-12-31T23:59:59.999Z",limit:1}))[0] : queue[0];
        res.set("Cache-Control","no-store");
        return res.json({ok:true, now:new Date().toISOString(), enabled:conversationConfig(saved || {}).enabled,
          sendsEnabled:CARD_SENDS_ENABLED, counts:countsOf(held,scheduled), next:first?.sendAt || null,offset,size,more:page.length>size,
          lane:messageLane,show:detail, held:draftsWanted?groups:null,
          // For every page: how many replies wait for a person, and whether owner texts are paused.
          replies:groups?.replies ?? null, ownersPaused:saved?.lotFinder?.focus==="builders", rows:rows.map(d=>({
            id:d.id, contactId:d.contactId, contactName:d.contactName, party:d.party, channel:d.channel,
            at:detail==="scheduled"?d.sendAt:d.createdAt, kind:d.outbound?.kind || "reply",
            property:d.propertyAddress, text:String(d.reply||"").slice(0,500),
            reason:draftsWanted ? String(d.humanReason||d.autoSend?.reason||"").slice(0,180) : "",
            ...(draftsWanted ? previewSignal(d,detail==="replies") : {})
          }))});
      }
      // ?counts=1: the counts alone, for the strip on Offers and Deals: no rows.
      if (/^(1|true|yes)$/i.test(String(req.query.counts || ""))) {
        const [held, scheduled, groups] = await Promise.all([count("draft"), count("scheduled"), heldRead()]);
        return res.json({ ok: true, now: new Date().toISOString(), counts: countsOf(held, scheduled), held: groups });
      }
      const saved = (await store.getOfferSettings(locationId)) || {};
      // ?contact_id=: one person's open drafts (the Offers work pane). The
      // location's list stops at 50 a status, so theirs could be missing.
      const contactId = String(req.query.contact_id || "").slice(0, 64) || null;
      // ?party=investor&answers=1: the buyers' open drafts that answer
      // something they wrote, none the machine started (Deals' "Buyer
      // replied: held", 2026-12-05). Agents' drafts fill the 50 in about a
      // day and a half; read on their own, 200 a status, a held buyer stays.
      const party = ["agent", "investor"].includes(String(req.query.party || "")) ? String(req.query.party) : null;
      const answersOnly = /^(1|true|yes)$/i.test(String(req.query.answers || ""));
      const narrow = { ...(contactId ? { contactId } : {}), ...(party ? { party } : {}), ...(answersOnly ? { answersOnly } : {}) };
      const limit = party ? 200 : 50;
      const drafts = [
        ...(await store.listReplyDrafts(locationId, { status: "draft", limit, ...narrow })),
        ...(await store.listReplyDrafts(locationId, { status: "scheduled", limit, ...narrow })),
      ].filter((d) => (!contactId || d?.contactId === contactId) && (!party || d?.party === party)
          && (!answersOnly || !(d?.outbound && typeof d.outbound === "object" && !Array.isArray(d.outbound))))
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      // How many there really are: the list stops at 50 a status, and
      // Autopilot's held-replies line counted the list (audit 2026-12-05).
      // A count, never more rows; null when the count can't be read.
      const [held, scheduled, groups] = await Promise.all([count("draft", contactId), count("scheduled", contactId), contactId || party ? null : heldRead()]);
      res.json({
        ok: true,
        now: new Date().toISOString(),
        enabled: conversationConfig(saved).enabled,
        sendsEnabled: CARD_SENDS_ENABLED,
        drafts,
        counts: countsOf(held, scheduled),
        held: groups,
        jobs: listReplyJobs(locationId).map(publicReplyJob),
      });
    } catch (err) { fail(res, err); }
  }
  router.get("/automations/reply", conversationOutbox);
  router.get("/automations/conversation", conversationOutbox);

  // What happened: every draft in the window, lean, plus the per-intent
  // counts that say whether an intent is ready to send on its own.
  const LEAN_DRAFT_KEYS = [
    "id", "contactId", "contactName", "status", "channel", "party", "partySource", "intent", "confidence",
    "inbound", "reply", "sentText", "summary", "propertyAddress", "autoSendable", "flags", "autoSend", "actions",
    "autoSent", "edited", "heldAt", "sendAt", "sentAt", "createdAt", "updatedAt", "usage", "shadow", "outbound",
  ];
  // What every Claude call cost, by day and feature (ai-spend.js): drafts,
  // photo scans, comp grading, enrichment, dispo, the coach. Body-free GET;
  // ?days=1..60, default 7.
  // The offer engine v2 (2026-11-04): how far its shadow prices are from Matt's and from what
  // happened, per grade and lead source, and whether a grade is ready for his switch. Read-only:
  // the evening run's card as it was saved (2026-11-09: working it out on open read every offer on
  // every priced house, one at a time); ?fresh=1, or no card yet, works it out now and saves nothing.
  router.get("/automations/pricing/scorecard", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const days = Math.min(365, Math.max(7, parseInt(req.query.days, 10) || 120));
      const kept = req.query.fresh === "1" || req.query.days ? null : await storedScorecard({ store, locationId });
      if (kept) return res.json({ ok: true, records: kept.records, switches: normalizePricingV2(saved.pricingV2), card: kept.card, stored: true, at: kept.at });
      const { card, records } = await buildScorecard({ store, locationId, saved, days, persist: false });
      res.json({ ok: true, records, switches: normalizePricingV2(saved.pricingV2), card, stored: false });
    } catch (err) { fail(res, err); }
  });
  // Every conversation, read for pricing evidence (shared/thread-read.js). The import takes the
  // 2026-11-04 backfill and is dry unless dryRun:false; a run reads what moved (dry by default).
  router.post("/automations/thread-reads/import", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const b = req.body || {};
      const rows = Array.isArray(b.rows) ? b.rows : Array.isArray(b.reads) ? b.reads : [];
      res.json({ ok: true, dryRun: b.dryRun !== false, ...(await importThreadReads({ store, locationId, rows, by: String(b.by || "import"), through: b.through || null, dryRun: b.dryRun !== false })) });
    } catch (err) { fail(res, err); }
  });
  router.post("/automations/thread-reads/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const b = req.body || {};
      const saved = (await store.getOfferSettings(locationId)) || {};
      const job = startThreadReads({ client, locationId, store, saved, since: b.since || null, limit: Math.min(1000, Math.max(1, Number(b.limit) || 150)), dryRun: b.dryRun !== false });
      res.json({ ok: true, job });
    } catch (err) { fail(res, err); }
  });
  router.get("/automations/thread-reads/status", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = (await store.getOfferSettings(locationId)) || {};
      const reads = (await store.listThreadReads(locationId).catch(() => [])) || [];
      const cursor = await store.getJobCursor?.(locationId, THREAD_READS_CURSOR).catch(() => null);
      res.json({ ok: true, on: normalizePricingV2(saved.pricingV2).reads, job: getThreadReadJob(locationId), last: cursor?.doc?.last || null,
        reads: reads.length, byParty: reads.reduce((m, r) => (m[r.doc?.party || "?"] = (m[r.doc?.party || "?"] || 0) + 1, m), {}),
        unanswered: questionTopics(reads.map((r) => r.doc)).slice(0, 40) });
    } catch (err) { fail(res, err); }
  });

  // One house's record: the engine's reads, its answer and history, and the outcome.
  router.get("/automations/pricing/house", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const key = String(req.query.key || "").trim();
      if (!key) return res.status(400).json({ error: "key is required (a house key, as the scorecard lists it)" });
      res.json({ ok: true, record: (await store.getHousePricing(locationId, key)) || null });
    } catch (err) { fail(res, err); }
  });

  router.get("/automations/ai-spend", async (req, res) => {
    try {
      resolveLocation(req);
      const days = Math.min(60, Math.max(1, parseInt(req.query.days, 10) || 7));
      res.json({ ok: true, ...(await readSpend(store, { days })) });
    } catch (err) { fail(res, err); }
  });

  router.get("/automations/conversation/history", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
      const now = Date.now();
      const since = new Date(now - days * 86400000).toISOString();
      const limit = 1000;
      const [rows, saved, kept] = await Promise.all([
        store.listReplyDrafts(locationId, { since, limit }),
        store.getOfferSettings(locationId).catch(() => null),
        storedReplyOutcomes({ store, locationId }).catch(() => null),
      ]);
      // The read is the newest `limit` of the window: say what it covers, so
      // a capped "30 days" reads as the few days it is (2026-12-05).
      const span = readSpan(rows, { since, limit, now });
      const lean = rows.map((d) => { const o = {}; for (const k of LEAN_DRAFT_KEYS) if (d[k] !== undefined) o[k] = d[k]; return o; });
      const stats = draftStats(rows);
      // The verdict per intent — ready to tick, or how far off — against the
      // live allowlist, so "on" and "ready" can't both show for one intent.
      const config = conversationConfig(saved || {});
      const graduation = graduationReport({ stats, config });
      // What came of each text the bot sent, per intent (audit 2026-12-10):
      // the nightly read's kept card (ghl-broker/reply-outcomes.js), over its
      // own window, which `outcomes.note` names. One cursor read, never the
      // drafts again.
      const outcomes = { on: Boolean(config.outcomes?.enabled), ...(kept || {}) };
      res.json({ ok: true, days, span, drafts: lean, stats, graduation, outcomes, voice: voiceScore(rows) });
    } catch (err) { fail(res, err); }
  });

  /* ---- acting on a draft ---- */
  for (const prefix of ["/automations/reply", "/automations/conversation"]) {
    // Body: { text?, dryRun }. `text` is what goes out — the operator's edit
    // wins over the model's draft. Dry-run unless dryRun:false AND the broker
    // has CARD_SENDS_ENABLED, the same double gate an offer send has.
    router.post(`${prefix}/:id/send`, async (req, res) => {
      try {
        const { locationId, client } = resolveLocation(req);
        const b = req.body || {};
        const live = b.dryRun === false && CARD_SENDS_ENABLED;
        const out = await sendReplyDraft({ client, store, locationId, draftId: String(req.params.id), text: b.text, live, reason: b.reason });
        // A person pressed Send: if what went says we won't meet their
        // number, the house they countered on is ours to pass.
        let passed = null;
        if (out?.ok && out.dryRun === false && out.draft?.contactId) {
          passed = await passOnOurNo({ locationId, client, contactId: out.draft.contactId, text: out.draft.sentText || b.text || out.draft.reply, via: "sent from the app", channel: out.draft.channel || "sms" }).catch(() => null);
        }
        res.json({ ...out, sendsEnabled: CARD_SENDS_ENABLED, ...(passed ? { wePassed: passed } : {}) });
      } catch (err) { fail(res, err); }
    });
    router.post(`${prefix}/:id/dismiss`, async (req, res) => {
      try {
        const { locationId, client } = resolveLocation(req);
        res.json(await dismissReplyDraft({ client, store, locationId, draftId: String(req.params.id), reason: (req.body || {}).reason }));
      } catch (err) { fail(res, err); }
    });
    router.post(`${prefix}/:id/hold`, async (req, res) => {
      try {
        const { locationId } = resolveLocation(req);
        res.json(await holdReplyDraft({ store, locationId, draftId: String(req.params.id) }));
      } catch (err) { fail(res, err); }
    });
    router.post(`${prefix}/:id/actions/:actionId/apply`, async (req, res) => {
      try {
        const { locationId, client } = resolveLocation(req);
        const saved = (await store.getOfferSettings(locationId)) || {};
        res.json(await applyDraftAction({
          client, store, locationId, draftId: String(req.params.id), actionId: String(req.params.actionId),
          deps: conversationDeps({ client, locationId, saved }),
        }));
      } catch (err) { fail(res, err); }
    });
  }

  /* ---- try it ---- */
  // Body: { contactId?, party?, thread?: [{ dir, text }], message, channel? }.
  // The whole pipeline in preview: nothing saved, nothing written to GHL, no
  // action run, nothing scheduled. Not counted against the daily cap.
  router.post("/automations/conversation/test", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const b = req.body || {};
      const saved = (await store.getOfferSettings(locationId)) || {};
      const thread = Array.isArray(b.thread) ? b.thread.slice(0, 40) : null;
      const out = await previewConversation({
        client, locationId, saved, store,
        contactId: String(b.contactId || "").slice(0, 64),
        message: pickInboundText(b).slice(0, 4000),
        attachments: countAttachments(b.attachments),
        channel: String(b.channel || "").toLowerCase().includes("email") ? "email" : "sms",
        explicitParty: "", fakeParty: ["agent", "investor"].includes(b.party) ? b.party : "",
        fakeThread: thread, sendsEnabled: CARD_SENDS_ENABLED,
      });
      res.json({ ok: true, ...out });
    } catch (err) { fail(res, err); }
  });

  /* ---- what buyers told us about a deal ---- */

  // Which live deal is this person talking about: the one they named, else
  // the only one they're on. Shared by every investor-side write so a pass
  // and a piece of feedback can never land on different properties.
  // locationId is a REQUEST value, not a router one — it has to be passed in.
  // Reading it as a free variable here threw ReferenceError on every call and
  // reported it as "mark investor passed failed".
  async function findLiveDealFor({ locationId, contactId, addressHint = "", said = "" }) {
    const live = (await store.listDeals(locationId)).filter((o) => LIVE_DEAL_STAGES.has(o.deal?.stage));
    // Sent two or more of them: what they said picks the deal, not the
    // newest mention (shared/deal-reply-match.js, 3831 Bagley / 1538 NW 61st).
    const theirs = live.filter((o) => sentDeal(o, contactId));
    if (theirs.length >= 2) {
      const pick = pickDealForReply(theirs, { hint: addressHint, said });
      return pick.offer ? { ok: true, offer: pick.offer } : { ok: false, reason: "they're on two or more deals and the reply doesn't say which — yours to file" };
    }
    let offer = pickDealByAddress(live, addressHint);
    if (!offer) {
      const mine = live.filter((o) => (o.deal.investors || []).some((i) => i.contactId === contactId));
      offer = mine.length === 1 ? mine[0] : null;
    }
    if (!offer) return { ok: false, reason: live.length ? "which deal? — no property named" : "no live deals" };
    return { ok: true, offer };
  }

  // Append to the deal's feedback ledger. One entry per buyer per reason:
  // a buyer who says "too expensive" three times across a thread is one
  // data point, not three, or the rollup lies about how many buyers balked.
  function recordFeedback(offer, entry) {
    offer.deal.feedback = offer.deal.feedback || [];
    const dupe = offer.deal.feedback.find((f) => f.contactId === entry.contactId && f.code === entry.code);
    if (dupe) {
      dupe.note = entry.note || dupe.note;
      dupe.status = entry.status || dupe.status;
      dupe.ts = entry.ts;
      return dupe;
    }
    offer.deal.feedback.push(entry);
    // Twenty buyers is a big blast; anything past that is noise on the row.
    if (offer.deal.feedback.length > 40) offer.deal.feedback = offer.deal.feedback.slice(-40);
    return entry;
  }

  // How the reason reads on the buyer's own Property History ledger.
  const feedbackPhrase = (said) =>
    dealStr(said.note ? `${PASS_REASON_LABEL[said.code]}: ${said.note}` : PASS_REASON_LABEL[said.code], 200);

  /* ---- an investor who showed interest ---- */
  // Link an investor to the live deal they are talking about, as
  // "evaluating". Shared by the deal-interest webhook and the Conversation
  // AI's link_deal_evaluating action; the hint (a property the model read
  // out of the message) is tried before the transcript.
  // A reply about a deal, filed on it (2026-10-01). Kenneth Patton asked
  // about 1510 Maple Lane's land lease, size and photos and was on no deal:
  // only "walk it" and "buy it" linked a buyer, and none of it ran while Matt
  // was in the thread himself. Now any reply about a deal puts them on it.
  //   status    "evaluating" (they're looking) or "passed" (they said no)
  //   reason    the pass reason ({ code, note }), when there is one
  //   revive    a buyer who had passed and is back is evaluating again (the
  //             "walk it / buy it" behaviour); off, an existing link is left
  //   addOnly   never change a buyer already on the deal — for a reply nobody
  //             read but a rule, while Matt has the thread
  //   withinDays  the deal must have come up in the thread this recently
  //             when the reply doesn't name it; 0 = any time (and a lone open
  //             deal needs no mention at all)
  // A committed or soft-committed buyer is never moved from here.
  async function linkInvestorInterest({ locationId, client, contactId, addressHint = "", status = "evaluating", reason = null,
    revive = true, addOnly = false, withinDays = 0, note = "", said: words = "" }) {
    const OPEN_STAGES = new Set(["under_contract", "buyer_found"]);
    const open = (await store.listDeals(locationId)).filter((o) => OPEN_STAGES.has(o.deal?.stage));
    if (!open.length) return { ok: true, linked: false, reason: "no open deals" };

    // Sent two or more: their words pick the deal; unclear files nothing
    // (shared/deal-reply-match.js).
    const theirs = open.filter((o) => sentDeal(o, contactId));
    let match = null;
    if (theirs.length >= 2) {
      const pick = pickDealForReply(theirs, { hint: addressHint, said: [words, reason?.note].filter(Boolean).join(" ") });
      if (!pick.offer) return { ok: true, linked: false, reason: "on two or more deals and the reply doesn't say which" };
      match = pick.offer;
    } else match = pickDealByAddress(open, addressHint);
    if (!match) {
      let text = "";
      try {
        const t = await buildTranscript(client, locationId, contactId, {
          maxConversations: 2, maxPagesPerConvo: 1, maxMessages: 80,
          maxChars: 15000, maxCallTranscripts: 0,
        });
        text = (withinDays > 0 ? transcriptSince(t.text, Date.now() - withinDays * 86400000) : t.text).toLowerCase();
      } catch { /* missing scope or no messages — the single-deal fallback below still applies */ }

      // Most recently mentioned deal wins; a lone open deal needs no mention.
      let matchPos = -1;
      for (const o of open) {
        for (const v of addressQueryVariants(o.address || "")) {
          const street = v.split(",")[0].trim().toLowerCase();
          if (street.length < 6) continue;
          const pos = text.lastIndexOf(street);
          if (pos > matchPos) { match = o; matchPos = pos; }
        }
      }
      if (!match && open.length === 1 && !(withinDays > 0)) match = open[0];
    }
    if (!match) return { ok: true, linked: false, reason: "no deal address in recent messages" };

    const offer = match;
    offer.deal.investors = offer.deal.investors || [];
    const ts = new Date().toISOString();
    const want = status === "passed" ? "passed" : "evaluating";
    const existing = offer.deal.investors.find((i) => i.contactId === contactId);
    let inv = existing;
    if (existing) {
      // Already on the deal. A buyer who passed and came back is evaluating
      // again; a "no" from someone looking at it is a pass; anyone else —
      // and anyone committed — is left exactly where a person put them.
      const was = investorStatus(existing.status);
      const unchanged = { ok: true, linked: true, unchanged: true, offerId: offer.id, address: offer.address, status: was };
      if (addOnly || was === want || was === "committed" || was === "soft_commit") return unchanged;
      if (want === "evaluating" && (!revive || was !== "passed")) return unchanged;
      existing.status = want;
      existing.updatedAt = ts;
    } else {
      let name = "";
      try { name = contactName(await getContact(client, contactId)) || contactId; }
      catch { name = contactId; }
      inv = { contactId, name, status: want, addedAt: ts, updatedAt: ts };
      offer.deal.investors.push(inv);
    }
    const said = want === "passed" ? normalizePassReason(reason) : null;
    if (said) {
      inv.reason = { ...said, at: ts };
      recordFeedback(offer, { contactId, name: inv.name, code: said.code, note: said.note, status: want, ts });
    }
    offer.deal.updatedAt = ts;
    await store.updateOffer(offer.id, offer);
    await appendDealHistory(client, locationId, contactId, "investor_deal_history",
      historyLine(ts, offer.address, want, note || (want === "passed" ? (said ? feedbackPhrase(said) : "passed") : "Conversation AI flagged interest")),
      { type: `investor_${want}`, offerId: offer.id, dealId: offer.id, source: "conversation", at: ts });
    await syncInvestorDealTag(client, locationId, contactId);
    return { ok: true, linked: true, offerId: offer.id, address: offer.address, status: want };
  }

  // The lines of a transcript ("[YYYY-MM-DD HH:MM] US sms: …") from a moment
  // on; a call's transcript lines ride with the line that opened them.
  function transcriptSince(text = "", sinceMs = 0) {
    const out = [];
    let keep = false;
    for (const line of String(text || "").split("\n")) {
      const m = /^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\]/.exec(line);
      if (m) keep = Date.parse(`${m[1]}T${m[2]}:00Z`) >= sinceMs;
      if (keep) out.push(line);
    }
    return out.join("\n");
  }

  // For the tests: the filing every reply about a deal goes through.
  router.linkInvestorInterest = linkInvestorInterest;

  router.post("/automations/deal-interest", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const b = req.body || {};
      // GHL webhook payloads vary by trigger — accept every shape it sends.
      const contactId = dealStr(
        b.contactId || b.contact_id || b.contact?.id || b.customData?.contact_id, 64);
      if (!contactId) return res.status(400).json({ error: "contact_id required" });
      res.json(await linkInvestorInterest({ locationId, client, contactId, addressHint: dealStr(b.address || b.customData?.address, 200) }));
    } catch (err) { fail(res, err); }
  });

  // Per-investor evaluation status. "committed" marks the buyer: notes the
  // investor's GHL contact and advances an under_contract deal to buyer_found.
  // Other investors are left as they are.
  router.patch("/:id/deal/investors/:contactId", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const status = dealStr(req.body?.status, 40);
      if (!INVESTOR_STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${INVESTOR_STATUSES.join(", ")}` });
      }
      const inv = offer.deal.investors.find((i) => i.contactId === req.params.contactId);
      if (!inv) return res.status(404).json({ error: "investor not linked to this deal" });
      const ts = new Date().toISOString();
      const was = inv.status;
      inv.status = status;
      inv.updatedAt = ts;
      const warnings = [];
      // The last committed buyer passed or is only looking again: selling resumes.
      const reopened = reopenAfterBackOut(offer.deal, { was, contactId: inv.contactId, ts });
      if (status === "committed") {
        if (offer.deal.stage === "under_contract") {
          offer.deal.stage = "buyer_found";
          offer.deal.stageHistory.push({ stage: "buyer_found", ts });
          // The same paperwork a commit by text drafts (2026-10-02: this path skipped it).
          await draftAssignmentOnCommit({ locationId, offer, inv, ts });
        }
        try {
          await createContactNote(client, inv.contactId, {
            body: `COMMITTED BUYER — ${offer.address || "property"} (${dateLabel()})` +
              (offer.deal.assignmentFee ? `\nAssignment fee: ${fmtMoney(offer.deal.assignmentFee)}` : ""),
          });
        } catch (e) {
          console.error(`offers: investor note failed contact=${inv.contactId}:`, e?.message);
          warnings.push(`investor note: ${e.message}`);
        }
      }
      offer.deal.updatedAt = ts;
      await store.updateOffer(offer.id, offer);
      await appendDealHistory(client, locationId, inv.contactId, "investor_deal_history",
        historyLine(ts, offer.address, status), { type: `investor_${status}`, offerId: offer.id, dealId: offer.id, source: "operator", at: ts });
      if (reopened) await recordBackOut({ locationId, offer, contactId: inv.contactId, ts, source: "operator" });
      res.json({ ok: true, offer, warnings, reopened });
    } catch (err) { fail(res, err); }
  });

  // A committed buyer backed out and the deal is under contract again
  // (shared/offer-status.js reopenAfterBackOut). The buyer's record says so;
  // never throws.
  async function recordBackOut({ locationId, offer, contactId, ts, source }) {
    await recordEvent({ store, locationId, contactId, party: "investor", type: "investor_backed_out", at: ts, address: offer.address || "",
      offerId: offer.id, dealId: offer.id, source, data: { stage: "under_contract", reason: BUYER_BACKED_OUT } }).catch(() => {});
  }

  // AI-suggest disposition investors for this deal from conversation history.
  // Candidates = investors linked on OTHER deals + contacts carrying an
  // investor tag (minus anyone already on this deal). Each gets a small
  // recent-conversation snippet; one Claude call decides who shows evidence
  // of interest in THIS property. Preview only — the UI links via the normal
  // investor endpoints.
  router.post("/:id/deal/suggest-investors", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const saved = await store.getOfferSettings(locationId);
      const aiApiKey = String(saved?.aiApiKey || "").trim();
      if (!aiApiKey) return res.status(400).json({ error: "Anthropic API key required — add it in Settings → Connections" });

      const linkedHere = new Set(offer.deal.investors.map((i) => i.contactId));
      const byId = new Map();
      for (const o of await store.listDeals(locationId)) {
        for (const i of o.deal?.investors || []) {
          if (!linkedHere.has(i.contactId) && !byId.has(i.contactId)) {
            byId.set(i.contactId, { contactId: i.contactId, name: i.name });
          }
        }
      }
      for (const tag of ["investor-active", "investor-stale", "investor"]) {
        try {
          for (const c of await searchContactsByTag(client, locationId, tag)) {
            if (!linkedHere.has(c.id) && !byId.has(c.id)) {
              byId.set(c.id, { contactId: c.id, name: contactName(c) || c.id });
            }
          }
        } catch { /* best-effort — tag may not exist */ }
      }
      const candidates = [...byId.values()].slice(0, 20);
      if (!candidates.length) {
        return res.json({ ok: false, empty: true, reason: "No investor candidates found — link investors on a deal or tag contacts (investor / investor-active)." });
      }

      // Cheap per-candidate snippets: recent conversations only, no call
      // transcription fetches (that's 20 candidates, not one contact).
      let scopeMissing = false;
      await mapPool(candidates, 3, async (c) => {
        try {
          const t = await buildTranscript(client, locationId, c.contactId, {
            maxConversations: 3, maxPagesPerConvo: 1, maxMessages: 80, maxChars: 6000, maxCallTranscripts: 0, maxEmailReads: 0,
          });
          c.snippet = t.text;
        } catch (e) {
          if (e?.status === 401 || e?.status === 403) scopeMissing = true;
          c.snippet = "";
        }
      });
      if (scopeMissing) return res.json({ ok: false, scopeMissing: true });
      const withText = candidates.filter((c) => c.snippet);
      if (!withText.length) {
        return res.json({ ok: false, empty: true, reason: "No recent conversations found with any investor candidate." });
      }

      let raw;
      try {
        raw = await suggestDealInvestors({
          deal: { address: offer.address, ...offer.deal },
          candidates: withText,
          aiApiKey,
          extraInstructions: String(saved?.enrichExtraInstructions || "").trim(),
        });
      } catch (e) { throw anthropicErrorToHttp(e); }

      const nameOf = new Map(withText.map((c) => [c.contactId, c.name]));
      const suggestions = (raw.suggestions || [])
        .filter((s) => s.include && nameOf.has(s.contactId))
        .map((s) => ({ contactId: s.contactId, name: nameOf.get(s.contactId), status: s.status, reason: String(s.reason || "") }));
      res.json({ ok: true, suggestions, scanned: withText.length });
    } catch (err) { fail(res, err); }
  });

  // Unlink an investor from the deal.
  router.delete("/:id/deal/investors/:contactId", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const { locationId, client, offer } = ctx;
      const before = offer.deal.investors.length;
      const gone = offer.deal.investors.find((i) => i.contactId === req.params.contactId);
      offer.deal.investors = offer.deal.investors.filter((i) => i.contactId !== req.params.contactId);
      if (offer.deal.investors.length === before) {
        return res.status(404).json({ error: "investor not linked to this deal" });
      }
      offer.deal.updatedAt = new Date().toISOString();
      // The committed buyer came off the deal: selling resumes.
      const reopened = reopenAfterBackOut(offer.deal, { was: gone?.status, contactId: req.params.contactId, ts: offer.deal.updatedAt });
      await store.updateOffer(offer.id, offer);
      if (reopened) await recordBackOut({ locationId, offer, contactId: req.params.contactId, ts: offer.deal.updatedAt, source: "operator" });
      await syncInvestorDealTag(client, locationId, req.params.contactId);
      res.json({ ok: true, offer });
    } catch (err) { fail(res, err); }
  });

  /* ---- deal attachments -------------------------------------------------
   * Files the operator uploads against a deal: the signed purchase & sale,
   * addenda, title work, inspection reports. Stored as bytes next to the deal
   * (store.saveDealDoc) rather than on R2, so a link never outlives the
   * location gate — every read below is location-scoped like the rest of this
   * router. Uploads arrive as a base64 data URI, same shape as the photos.
   * ---------------------------------------------------------------------- */

  const MAX_DEAL_DOC_BYTES = 15 * 1024 * 1024;
  const DEAL_DOC_KINDS = [
    "Purchase & sale", "Assignment", "Addendum", "Inspection",
    "Title", "Photos / other", "Other",
  ];

  // Trust the bytes, not the declared type. Anything we can't identify from its
  // magic number is rejected — an attachment list is a place people click, so
  // "some file that claims to be a PDF" is not good enough.
  const DOC_MAGIC = [
    { type: "application/pdf", test: (b) => b.slice(0, 5).toString("ascii") === "%PDF-" },
    { type: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { type: "image/png", test: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
    { type: "image/webp", test: (b) => b.slice(0, 4).toString("ascii") === "RIFF" && b.slice(8, 12).toString("ascii") === "WEBP" },
    { type: "image/heic", test: (b) => b.slice(4, 8).toString("ascii") === "ftyp" && /heic|heix|mif1/.test(b.slice(8, 12).toString("ascii")) },
    // Modern Office files are zips; legacy .doc/.xls are OLE compound files.
    { type: "application/vnd.openxmlformats-officedocument", test: (b) => b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07) },
    { type: "application/msword", test: (b) => b.slice(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) },
  ];

  // A zip could be .docx, .xlsx or a plain .zip — the extension decides which,
  // since the container bytes are identical.
  const OOXML_BY_EXT = {
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    zip: "application/zip",
  };

  function decodeDealDocUpload(dataUri, filename) {
    const m = /^data:([\w.+-]+\/[\w.+-]+)?(;charset=[\w-]+)?;base64,(.+)$/s.exec(String(dataUri || ""));
    if (!m) throw Object.assign(new Error("file must be a base64 data URI"), { http: 400 });
    const bytes = Buffer.from(m[3], "base64");
    if (!bytes.length) throw Object.assign(new Error("file is empty"), { http: 400 });
    if (bytes.length > MAX_DEAL_DOC_BYTES) {
      throw Object.assign(new Error("file is too large (max 15MB)"), { http: 413 });
    }
    const hit = DOC_MAGIC.find((d) => d.test(bytes));
    if (!hit) {
      throw Object.assign(
        new Error("unsupported file type — PDF, image, or Office document"),
        { http: 400 }
      );
    }
    const ext = String(filename || "").split(".").pop().toLowerCase();
    const contentType =
      hit.type === "application/vnd.openxmlformats-officedocument"
        ? OOXML_BY_EXT[ext] || "application/zip"
        : hit.type;
    return { bytes, contentType };
  }

  // Never let an uploaded name reach a header or a filesystem path.
  const safeDocName = (name) =>
    dealStr(String(name || "").replace(/[\\/\r\n"]/g, " ").replace(/\s+/g, " "), 120) || "document";

  router.get("/:id/deal/documents", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      res.json({ documents: await store.listDealDocs(ctx.offer.id) });
    } catch (err) { fail(res, err); }
  });

  // One file per request: a multi-file batch would be tens of MB of base64 for
  // a single-threaded process to JSON.parse in one blocking go. The client
  // uploads a picked batch one at a time, so one failure doesn't lose the rest.
  router.post("/:id/deal/documents", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const name = safeDocName(req.body?.name);
      const kind = DEAL_DOC_KINDS.includes(req.body?.kind) ? req.body.kind : "Other";
      const { bytes, contentType } = decodeDealDocUpload(req.body?.data, name);
      const document = await store.saveDealDoc(ctx.offer.id, ctx.locationId, { kind, name, contentType, bytes });
      // The signed P&S or the assignment is on file: its checklist line is done.
      const ticked = tickByDoc(ctx.offer.deal.checklist, kind);
      if (JSON.stringify(ticked) !== JSON.stringify(normalizeChecklist(ctx.offer.deal.checklist))) {
        const fresh = await store.getOffer(ctx.offer.id);
        if (fresh?.deal) {
          fresh.deal.checklist = tickByDoc(fresh.deal.checklist, kind);
          fresh.deal.updatedAt = new Date().toISOString();
          await store.updateOffer(fresh.id, fresh);
        }
      }
      // The deal comes back too (2026-11-23): the checklist line this upload
      // ticked shows on screen without a reload, and the stage move's
      // "still open" confirm reads the current list.
      const offer = await store.getOffer(ctx.offer.id).catch(() => null);
      res.json({ ok: true, document, documents: await store.listDealDocs(ctx.offer.id), ...(offer?.deal ? { offer } : {}) });
    } catch (err) { fail(res, err); }
  });

  // Membership is checked through the offer's own list, never by document id
  // alone — the same rule the photo read path follows.
  router.get("/:id/deal/documents/:docId", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const meta = (await store.listDealDocs(ctx.offer.id)).find((d) => d.id === req.params.docId);
      if (!meta) return res.status(404).type("text/plain").send("not found");
      const stored = await store.readDealDocBytes(req.params.docId);
      if (!stored?.bytes) return res.status(404).type("text/plain").send("not found");
      const disposition = req.query.download === "1" ? "attachment" : "inline";
      res.set("Content-Type", meta.contentType || "application/octet-stream");
      res.set("Content-Disposition", `${disposition}; filename="${meta.name}"`);
      res.set("Cache-Control", "private, max-age=3600");
      res.send(stored.bytes);
    } catch (err) { fail(res, err); }
  });

  router.delete("/:id/deal/documents/:docId", async (req, res) => {
    try {
      const ctx = await loadDealOffer(req, res);
      if (!ctx) return;
      const ok = await store.deleteDealDoc(ctx.offer.id, req.params.docId);
      if (!ok) return res.status(404).json({ error: "document not found" });
      res.json({ ok: true, documents: await store.listDealDocs(ctx.offer.id) });
    } catch (err) { fail(res, err); }
  });

  // One-time backfill: recompute the INVESTOR_DEAL_TAG for every contact that
  // appears as an investor on any of the location's deals (live or dead).
  // Investors linked before tag sync existed have no tag; running this once
  // brings GHL in line. Idempotent — safe to re-run.
  router.post("/deals/sync-investor-tags", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactIds = new Set();
      for (const o of await store.listDeals(locationId)) {
        for (const i of o.deal?.investors || []) contactIds.add(i.contactId);
      }
      for (const contactId of contactIds) {
        await syncInvestorDealTag(client, locationId, contactId);
      }
      res.json({ ok: true, synced: contactIds.size });
    } catch (err) { fail(res, err); }
  });

  /* ---------- send the offer documents to the contact (text / email) ---------- */
  // Body: { channels?: ["sms","email"], docs?: ["pdf","scope","comps","image"],
  //         message?, emailSubject?, dryRun? }. Defaults ({channels:["sms"],
  //         docs:["image"]}) reproduce the legacy text-with-image behavior.
  // dryRun defaults to true and returns per-channel previews; a live send also
  // requires CARD_SENDS_ENABLED=true on the server (same safety gate the old
  // send engine used). Live sends are recorded on the offer as offer.sends.
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  /**
   * sendOfferDocs({ locationId, client, offer, message, emailSubject, channels, docKeys, live })
   *
   * The Send button, as a function: the same documents, the same message,
   * the same per-channel delivery and the same lifecycle advance whether a
   * person pressed it, an intent rule applied it, or a clean underwrite
   * sent itself. `live` false returns the preview and writes nothing.
   * Throws { http: 400 } with nothing to send, { http: 502 } when every
   * channel failed.
   */
  const validEmail = (v) => { const m = String(v || "").trim().match(/^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i); return m ? m[0] : ""; };
  async function sendOfferDocs({ locationId, client, offer, message = "", emailSubject = "", channels = ["sms"], docKeys = ["image"], direct = false, live = false, emailTo = "", emailCc = [], template = "", once = "" }) {
      // Requested documents, filtered to what this offer actually has.
      const DOC_DEFS = [
        ["pdf", "Offer letter (PDF)", offer.pdfUrl],
        ["psa", "Purchase & sale agreement", offer.psaPdfUrl],
        ["scope", "Rehab scope of work", offer.scopePdfUrl],
        ["comps", "Comparable sales analysis", offer.compsPdfUrl],
        ["netsheet", "Seller net comparison", offer.netSheetPdfUrl],
        ["image", "Offer letter (image)", offer.imageUrl],
      ];
      const picked = DOC_DEFS.filter(([key, , url]) => docKeys.includes(key) && url);
      if (!picked.length) throw Object.assign(new Error("no documents selected (or the offer has none)"), { http: 400 });
      const imagePicked = picked.some(([key]) => key === "image");

      // Destination phone/email live on the GHL contact, not the offer. A
      // lookup failure never fails the request — it surfaces per channel.
      let contact = null;
      let contactErr = "";
      try {
        contact = await getContact(client, offer.contactId);
      } catch (e) { contactErr = e.message; }
      if (direct && (contact?.id !== offer.contactId || await optedOutFor({ store, locationId, contactId: offer.contactId, contact, strict: true,
        optOutTags: optOutTagsOf(conversationConfig(await store.getOfferSettings(locationId) || {})) })))
        throw new Error("agent identity or contact permissions could not be confirmed");
      const phone = contact?.phone || "";
      // An address the agent gave us in the thread beats the one on file.
      const email = validEmail(emailTo) || contact?.email || "";
      const cc = (Array.isArray(emailCc) ? emailCc : []).map(validEmail).filter((x) => x && x.toLowerCase() !== email.toLowerCase()).slice(0, 5);
      const channelErr = (dest, label) =>
        contactErr ? `contact lookup failed: ${contactErr}` : !dest ? `contact has no ${label}` : "";

      const firstName = (offer.contactName || "").split(" ")[0] || "there";
      // How we got the number (shared/offer-breakdown.js), on our own words
      // only: one sentence in the text, every line in the email. An
      // operator's message is theirs; their send links the agent page.
      // Settings → How we got our number switches it off.
      const settings = message ? null : effectiveSettings(await store.getOfferSettings(locationId).catch(() => null));
      const math = settings && settings.showPricingMath !== false ? offerMath(offer) : null;
      const pricing = math ? mathSentence(math) : "";
      // Kept in step with defaultSendMessage() in the app's SendModal — this
      // is the fallback for callers that send no message of their own.
      // "for_record": the written offer after a float nobody answered, or with
      // the reply to a no — so the agent has our number on file in writing.
      // No "cash, as-is" in the text (2026-10-02): that is the wording the
      // carriers block (shared/carrier-words.js). The letter itself, attached,
      // carries the terms.
      // The write-up ask goes only at a number Matt approved (numberApproved,
      // 2026-10-15); the machine's own words leave it off otherwise.
      // The same words the app's Send box starts from (shared/offer-send-text.js,
      // 2026-11-09): no dash, no dollar sign, the street not the full address.
      const askWriteUp = numberApproved(offer);
      const words = { first: offer.contactName || "", address: offer.address || "", amount: offer.cashAmount, math: pricing, askWriteUp };
      const text = message || (template === "for_record" ? forRecordText(words) : offerSendText(words));

      // The agent page — our arithmetic, the comps, the scope and what the
      // seller nets, at one link. An operator's message already carries it
      // (SendModal appends it, and unticking that box is a decision this must
      // not undo), so the link is filled in only for a send that wrote its own
      // words: the clean-underwrite send, its retry tick, and the
      // conversation's send_offer. The page is built here if it doesn't exist
      // yet — an unattended send has no one to press "Build it" first.
      let pageLink = "";
      if (!message) {
        const room = await ensureOfferPage({ store, locationId, offer, settings, create: live });
        if (direct && live && (!room?.shareToken || room.snapshot?.offer?.amount !== offer.cashAmount
          || room.snapshot?.property?.address !== offer.address))
          throw new Error("offer page missing or does not match the letter");
        pageLink = room?.shareToken ? `${publicBaseUrl}/o/${room.shareToken}` : "";
      }

      // Direct letters include the page in both channels. For other sends the link
      // rides in the email when one is going — a link in a text is what the
      // carriers block most (2026-10-02) — and in the text only when it's the
      // one way the agent would get it. PDFs are email-only.
      const emailGoing = channels.includes("email") && Boolean(email);
      const smsText = pageLink && (direct || !emailGoing) ? `${text}\n\n${pageLink}` : pageLink ? `${text} The comps and numbers are in your email.` : text;
      const smsAttachments = imagePicked ? [offer.imageUrl] : [];

      // Email: every picked document attached as a file, short HTML body.
      const company = offer.calc?.settings?.company || {};
      const subject = (emailSubject || `Cash offer — ${offer.address || "your property"}`).slice(0, 150);
      const emailAttachments = picked.map(([, , url]) => url);
      const signoffLines = [company.signer || company.name, company.email, company.phone].filter(Boolean);
      // A bare https:// in an HTML email is a dead string the agent has to
      // copy by hand — the operator's message often ends in the offer-page
      // link, so turn URLs into links. Runs after esc(), and stops at "<" so
      // it can't reach into the <br> tags inserted alongside it.
      const linkify = (escaped) =>
        escaped.replace(/https?:\/\/[^\s<]+[^\s<.,:;"')\]]/g, (u) => `<a href="${u}">${u}</a>`);
      const html = [
        `<p>${linkify(esc(message || `Hi ${firstName},`).replace(/\n/g, "<br>"))}</p>`,
        ...(message ? [] : [
          `<p>Please find our letter of intent on <strong>${esc(offer.address || "your property")}</strong> attached — ` +
          `<strong>${esc(fmtMoney(offer.cashAmount))}</strong>, as-is, close on your timeline. ` +
          `${askWriteUp ? `If the seller's open to it, could you represent us and write it up on ${offerForms(offer.address)} forms for us to sign? ` : ""}Happy to answer any questions.</p>`,
          // One set of terms (2026-10-15): what the bot tells an agent who
          // writes it up — earnest, inspection, funding, close, the buyer's
          // name — in the email too. Never in the text: "hard money" and
          // "earnest" are fine, but the text stays short and carrier-safe.
          `<p><strong>Our terms:</strong> ${esc(writeUpTermsText(conversationConfig(settings || {}).writeUp))}.</p>`,
        ]),
        // The whole column, tied out to the offer. "How we got to the number"
        // is where the transcript readers stop (shared/current-offer.js), so
        // a cost here is never read as a number we quoted.
        ...(math && !math.premium ? [
          `<p><strong>How we got to the number</strong></p>` +
          `<table cellpadding="4" style="border-collapse:collapse">` +
          math.rows.map((r) => `<tr><td>${esc(r.label)}</td><td align="right">${r.key === "arv" ? "" : r.sign === "+" ? "+" : "−"}${esc(fmtMoney(r.amount))}</td></tr>`).join("") +
          `<tr><td><strong>Our offer</strong></td><td align="right"><strong>${esc(fmtMoney(math.total))}</strong></td></tr></table>`,
        ] : []),
        ...(pageLink ? [
          `<p>${math && !math.premium ? "The" : "How we got to the number — the"} comps${offer.scope?.length ? ", the rehab scope" : ""} and what your seller nets: ` +
          `<a href="${esc(pageLink)}">${esc(pageLink)}</a></p>`,
        ] : []),
        `<p>Attached:</p><ul>${picked.map(([, label]) => `<li>${esc(label)}</li>`).join("")}</ul>`,
        signoffLines.length ? `<p>${signoffLines.map(esc).join("<br>")}</p>` : "",
      ].filter(Boolean).join("\n");

      if (!live) {
        return {
          ok: true,
          dryRun: true,
          sendsEnabled: CARD_SENDS_ENABLED,
          wouldSendTo: offer.contactId,
          // Legacy fields (the New Offer tab's simple send flow reads these).
          message: smsText,
          attachment: offer.imageUrl,
          contact: { phone, email },
          ...(contactErr ? { contactError: contactErr } : {}),
          previews: {
            ...(channels.includes("sms") ? {
              sms: {
                to: phone, message: smsText, attachments: smsAttachments,
                ...(channelErr(phone, "phone number") ? { error: channelErr(phone, "phone number") } : {}),
              },
            } : {}),
            ...(channels.includes("email") ? {
              email: {
                to: email, subject, html, attachments: emailAttachments,
                docs: picked.map(([key, label]) => ({ key, label })),
                ...(channelErr(email, "email address") ? { error: channelErr(email, "email address") } : {}),
              },
            } : {}),
          },
        };
      }

      if (direct) {
        // Atomic per location, agent and house, even across overlapping scheduler runs.
        // An ambiguous provider result must be reconciled before another attempt.
        const key = houseKey(offer.address);
        const latest = await store.getOffer(offer.id);
        const liveSettings = await store.getOfferSettings(locationId) || {};
        const cfg = conversationConfig(liveSettings);
        if (!key || !cfg.enabled || !directLetter(latest, cfg.parties.agent.sendOffer, liveSettings)
          || latest.contactId !== offer.contactId || latest.address !== offer.address || latest.cashAmount !== offer.cashAmount
          || latest.pdfUrl !== offer.pdfUrl || latest.imageUrl !== offer.imageUrl)
          throw new Error("offer changed before sending");
        const claim = await recordEvent({ store, locationId, contactId: offer.contactId, party: "agent",
          type: "direct_letter_claimed", offerId: offer.id, address: offer.address,
          source: "underwrite", dedupeKey: "direct_letter:" + key });
        if (!claim.inserted) throw new Error("could not reserve this house for a first letter");
      }
      // Written down before anything leaves: a crash or a second pass can't send it twice.
      if (once) {
        const claim = await recordEvent({ store, locationId, contactId: offer.contactId, party: "agent", type: "direct_letter_claimed", offerId: offer.id, address: offer.address, source: "underwrite", dedupeKey: once });
        if (!claim.inserted) throw new Error("a letter on this house was already started for this agent");
      }
      // Live send — each channel independently; one failing never blocks the other.
      const results = {};
      if (channels.includes("email")) {
        const err = channelErr(email, "email address");
        if (err) results.email = { ok: false, error: err };
        else {
          try {
            await sendEmail(client, { contactId: offer.contactId, subject, html, attachments: emailAttachments,
              ...(email !== (contact?.email || "") ? { emailTo: email } : {}), emailCc: cc });
            results.email = { ok: true, to: email, ...(cc.length ? { cc } : {}) };
          } catch (e) {
            // GHL refuses an address it has marked invalid (it bounced before,
            // or failed their verification) — the address can look fine. Say
            // that, not the raw 400 (Patrick Cruz, 2026-09-17).
            const raw = `${e.message || ""} ${e.detail || ""}`;
            results.email = { ok: false, error: /MSG_INVALID_EMAIL|e-?mail is invalid/i.test(raw)
              ? `GoHighLevel has ${email} marked as an invalid address (it bounced before, or failed their verification), so it won't send to it. Fix or replace the email on the contact in GHL, then send again with Email only.`
              : e.message };
          }
        }
      }

      if (channels.includes("sms")) {
        const err = channelErr(phone, "phone number");
        if (err) results.sms = { ok: false, error: err };
        else {
          try {
            // An address on file does not mean GHL accepted the email.
            const liveText = pageLink && emailGoing && !results.email?.ok ? `${text}\n\n${pageLink}` : smsText;
            await sendSms(client, { contactId: offer.contactId, message: liveText, attachments: smsAttachments });
            results.sms = { ok: true };
          } catch (e) { results.sms = { ok: false, error: e.message }; }
        }
      }

      // Record the send on the offer so History can show what went out.
      // (Failed attempts are recorded too — they're part of the story.)
      const sentAt = new Date().toISOString();
      offer.sends = [...(offer.sends || []), {
        ts: sentAt,
        channels,
        docs: picked.map(([key]) => key),
        letter: {direct, image: Boolean(imagePicked && results.sms?.ok),
          link: !pageLink ? null : direct && results.sms?.ok && results.email?.ok ? "both" : results.email?.ok ? "email" : results.sms?.ok ? "sms" : null},
        results,
      }];

      // A successful send advances the lifecycle — but only forwards. Texting
      // the documents again to an agent who already countered (or passed)
      // must not erase what they told us.
      const outcomes = Object.values(results);
      if (outcomes.some((r) => r.ok)) {
        const next = statusAfterSend(offer);
        if (next !== effectiveStatus(offer) || !offer.status) {
          recordStatus(offer, next, "", sentAt);
        }
      }
      try {
        await store.updateOffer(offer.id, offer);
        await closeLetterRequest(store,offer);
      } catch (e) { console.warn("Offer send reconciliation failed", offer.id, e?.name); }

      if (!outcomes.some((r) => r.ok)) {
        // Nothing went out — error response, like the old route on a failed text.
        const detail = Object.entries(results).map(([ch, r]) => `${ch}: ${r.error}`).join("; ");
        throw Object.assign(new Error("send failed"), { http: 502, detail, results, sends: offer.sends });
      }
      return {
        ok: outcomes.every((r) => r.ok), sent: true, results,
        sends: offer.sends, status: offer.status, statusHistory: offer.statusHistory, channels,
      };
  }

  async function afterHandSend({ locationId, client, offer, channels, docKeys }) {
    await recordEvent({
      store, locationId, contactId: offer.contactId, party: "agent", type: "offer_sent", at: new Date().toISOString(),
      address: offer.address, offerId: offer.id, source: "offer", ref: null,
      data: { channels, docs: docKeys, by: "operator", amount: offer.cashAmount || null },
    }).catch(() => {});
    // Your written offer is out: GHL's card follows to Offer Out
    // (shared/tier-one.js cardMove — only from the tier stages).
    await moveCardToOfferOut({ client, locationId, offer, saved: await store.getOfferSettings(locationId).catch(() => null) });
  }

  router.post("/:id/send", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const offer = await store.getOffer(req.params.id);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "offer not found" });

      const b = req.body || {};
      const { message = "", emailSubject = "", dryRun = true } = b;
      const channels = (Array.isArray(b.channels) ? b.channels : ["sms"]).filter((c) => c === "sms" || c === "email");
      const docKeys = Array.isArray(b.docs) ? b.docs : ["image"];
      if (!channels.length) return res.status(400).json({ error: "no channel selected" });
      const live = dryRun === false && CARD_SENDS_ENABLED;
      try {
        // Optional: an address other than the contact's own, and people to copy.
        const emailTo = dealStr(b.emailTo, 200);
        const emailCc = (Array.isArray(b.emailCc) ? b.emailCc : []).map((x) => dealStr(x, 200)).filter(Boolean).slice(0, 5);
        // Matt pressing Send is Matt standing behind the number (numberApproved).
        if (live && Number(offer.cashAmount) > 0 && Math.round(Number(offer.approved?.amount) || 0) !== Math.round(Number(offer.cashAmount))) {
          offer.approved = { amount: Math.round(Number(offer.cashAmount)), at: new Date().toISOString(), by: "send" };
          await store.updateOffer(offer.id, offer).catch(() => {});
        }
        const r = await sendOfferDocs({ locationId, client, offer, message, emailSubject, channels, docKeys, live, emailTo, emailCc });
        // A hand-sent offer is on the contact's timeline too, so the
        // conversation knows the paper went out and doesn't promise it again.
        if (r?.sent && offer.contactId) await afterHandSend({ locationId, client, offer, channels, docKeys });
        res.json(r);
      } catch (e) {
        if (e.http === 502) return res.status(502).json({ error: "send failed", detail: e.detail, results: e.results, sends: e.sends });
        throw e;
      }
    } catch (err) { fail(res, err); }
  });

  // The follow-up sweep runs on the broker's own tick, outside any request,
  // but it has to be able to write an offer's outcome when a ladder runs out —
  // and that write is `conversationDeps.setOfferStatus`, which lives in this
  // closure so it can reach the store, the ledger and the tag reconcile
  // together. Exposed rather than duplicated: two ways to record an outcome is
  // exactly the thing recordStatus exists to prevent.
  router.underwriteDepsFor = underwriteDeps;
  router.conversationDepsFor = ({ locationId, client, saved }) => conversationDeps({ client, locationId, saved });

  return router;
}
