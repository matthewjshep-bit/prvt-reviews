// agent-pulse.js — every agent on a clock, once a workday, on its own.
//
// shared/agent-pulse.js decides who and why; this reads, claims and starts.
// Each agent is claimed with an `agent_pulse_sent` event BEFORE anything is
// drafted (plus a `listing_pinged` when the reason is their listing), so a
// crash or a second broker can't text the same person twice, and handed to
// the Conversation AI as an `agent_pulse` message. The bot reads the thread
// and the record itself and holds for anyone who asked to be left alone or
// has a person in the thread. A claim that drafted nothing is voided, so the
// day's seat and the listing come back.
//
// Two switches, both off (outreachAutopilot.pulse): `enabled` puts the day's
// drafts in the outbox; `autoSend` lets a draft the money guard passed go on
// its own. CARD_SENDS_ENABLED still gates every send.
//
// Gating is the daily gate (daily-gate.js): the cursor is written before the
// run, a run a deploy killed comes back once stale, the day's tries are capped.

import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { store as defaultStore, dbEnabled } from "./store.js";
import { decodePlan } from "./agent-pulse-wire.js";
import { createGate } from "./read-memo.js";
import { containerMemory } from "./boot.js";
import { recordEvent } from "./contact-record.js";
import { conversationConfig, startProactive, previewProactive, markUnsubscribed, listJobs } from "./reply-agent.js";
import { getContact, smsUnsubscribed, removeContactFromWorkflow, searchAllContactsByTags, listWorkflows, listPipelines } from "./ghl.js";
import { acquisitionsPipeline } from "./ghl-mirror.js";
import { listAcquisitionOpportunities } from "./tier-check.js";
import { workHour, isWorkday, normalizeOutreachAutopilot, WORK_TZ, screenAddresses, MAX_SCREEN_PER_RUN } from "./outreach-sweep.js";
import { allEventsSince } from "./contact-events.js";
import { botEventsByContact } from "./bot-hold.js";
import { mergeEvents } from "./shared/bot-hold.js";
import { claimDailyRun, closeDailyRun } from "./daily-gate.js";
import { annotateCurrent } from "./shared/current-offer.js";
import { agentTier } from "./shared/tiers.js";
import { effectiveStatus, OPEN_STATUSES, dealIsOver } from "./shared/offer-status.js";
import { addressKey } from "./shared/us-address.js";
import {
  normalizeAgentPulse, pickPulseAgents, blockedByTags, tierDrips, evaluateAgent, recentCloses, pickMattsFifteen, LISTING_REASONS,
  AGENT_PULSE_EVENT_TYPES, AGENT_PULSE_LEDGER_TYPES, INBOUND_EVENT_TYPES,
} from "./shared/agent-pulse.js";
import { leadSourcesFor } from "./shared/lead-source.js";
import { selfNames, isSelfName } from "./shared/self-contact.js";
import { LEAD_MAX_DAYS, LEAD_STALE_DAYS } from "./shared/follow-up.js";
import { openerVariant } from "./shared/outreach-opener.js";
import { PHONE_EVENT_TYPES } from "./shared/delivery.js";

export const CURSOR_NAME = "agentPulse";
export const WINDOW_HOURS = 5;
const DAY_MS = 86400000;
const EVENTS_DAYS = 130;
// Per agent with an open offer, as many as the Offers column reads.
const THREAD_DRAFTS = 20;
const LEDGER_DAYS = 400;
// Each history read's ceiling (contact-events.js allEventsSince pages oldest
// first up to it). A read cut at it fails the run (HISTORY_UNREAD_LINE); the
// plan says how close each read came (`historyRows`).
const HISTORY_CEILING = 100000;
const EPOCH = "1970-01-01T00:00:00.000Z";
const iso = (ms) => new Date(ms).toISOString();
const pacificDay = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(ms));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The tags the tier nurture goes with; who the one-time clean-up reads.
export const TIER_DRIP_TAGS = ["tier-2", "tier-3"];
// Timeline events that only an agent's thread has: the outreach opener.
const AGENT_SIGNAL_TYPES = new Set(["outreach_enrolled", "outreach_sent", "outreach_left"]);

// GHL's workflow list, for finding the nurture drip by name. Ten minutes is
// plenty: workflows are renamed by hand, rarely. A read that fails gives null,
// and then only drips picked by hand are replaced.
const WORKFLOWS_TTL_MS = 10 * 60 * 1000;
const workflowCache = new Map();
export async function pulseWorkflows(client, locationId, deps = {}) {
  if (typeof deps.listWorkflows === "function") return deps.listWorkflows().catch(() => null);
  const hit = workflowCache.get(locationId);
  if (hit && Date.now() - hit.at < WORKFLOWS_TTL_MS) return hit.list;
  if (!client) return null;
  try {
    const list = await listWorkflows(client, locationId);
    workflowCache.set(locationId, { at: Date.now(), list });
    return list;
  } catch { return null; }
}

// GHL's Tier 2 / Tier 3 cards (Matt, 2026-10-09: the nurture drip is off and
// the app does all of it): contactId → { tier, movedAt }, the day the card
// moved there. Ten minutes' cache, like the workflow list. A read that fails
// gives null and the check-in plans without the cards.
const TIER_CARDS_TTL_MS = 10 * 60 * 1000;
const tierCardCache = new Map();
export function tierCardsFrom({ acq = null, opportunities = [] } = {}) {
  const out = new Map();
  if (!acq?.tierStages) return out;
  const tierOf = new Map([[acq.tierStages["tier-2"], "t2"], [acq.tierStages["tier-3"], "t3"]].filter(([id]) => id));
  for (const o of opportunities || []) {
    const tier = tierOf.get(o?.pipelineStageId);
    const contactId = o?.contactId || o?.contact?.id;
    if (!tier || !contactId || (o.status && o.status !== "open")) continue;
    // The stage move, never updatedAt: any edit to the card moves that.
    const movedAt = o.lastStageChangeAt || o.createdAt || null;
    const had = out.get(contactId);
    if (!had || String(movedAt || "") > String(had.movedAt || "")) out.set(contactId, { tier, movedAt });
  }
  return out;
}
export async function pulseTierCards(client, locationId, deps = {}) {
  if (typeof deps.tierCards === "function") return deps.tierCards().catch(() => null);
  const hit = tierCardCache.get(locationId);
  if (hit && Date.now() - hit.at < TIER_CARDS_TTL_MS) return hit.cards;
  if (!client) return null;
  try {
    const acq = acquisitionsPipeline(await listPipelines(client, locationId));
    if (!acq) return null;
    const cards = tierCardsFrom({ acq, opportunities: await listAcquisitionOpportunities(client, locationId, acq.id) });
    tierCardCache.set(locationId, { at: Date.now(), cards });
    return cards;
  } catch { return null; }
}

const jobs = new Map();
export const getAgentPulseJob = (locationId) => jobs.get(locationId) || null;
export function _resetJobs() { jobs.clear(); }

export const agentPulseSettings = (saved = {}) => normalizeAgentPulse(saved?.outreachAutopilot?.pulse);

const byContact = (rows) => {
  const m = new Map();
  for (const r of rows || []) {
    if (!r?.contactId) continue;
    if (!m.has(r.contactId)) m.set(r.contactId, []);
    m.get(r.contactId).push(r);
  }
  return m;
};

/**
 * housesFrom(offers, events, now) → { live: Set<addressKey>, walked: Map<addressKey, at>, closes: [{ town, at }] }
 *
 * A house with any live offer or deal of ours is that offer's business, and a
 * house we walked away from isn't raised with anyone for six months — passed
 * on its offer, or passed / kicked off the Tier 1 list with no offer at all.
 * `closes` are our recent closes by town, for a check-in to mention
 * (shared/agent-pulse.js checkInHook).
 */
export function housesFrom(offers = [], events = [], now = Date.now()) {
  const live = new Set();
  const walked = new Map();
  for (const o of offers || []) {
    if (!o?.address) continue;
    const k = addressKey(o.address);
    if (!k) continue;
    const st = effectiveStatus(o);
    if ((o.deal && !dealIsOver(o.deal)) || (OPEN_STATUSES.has(st) && !o.deal)) live.add(k);
    if (st === "we_passed") {
      const at = o.statusAt || o.createdAt || "";
      if (!walked.has(k) || String(at) > String(walked.get(k))) walked.set(k, at);
    }
  }
  for (const e of events || []) {
    if (!e?.address || (e.type !== "tier1_passed" && e.type !== "tier1_kicked")) continue;
    const k = addressKey(e.address);
    if (k && (!walked.has(k) || String(e.at || "") > String(walked.get(k)))) walked.set(k, e.at || "");
  }
  return { live, walked, closes: recentCloses(offers, now) };
}

/**
 * planAgentPulse({ locationId, saved, store, now }) → { picks, counts, settings, claimedToday, seats }
 *
 * Pure read: who would get one today. One read per source, whatever the size
 * of the book.
 */
/**
 * loadPulseAgents({ locationId, saved, store, now }) → { agents, settings, config, oa, houses, ledgerRead, evRead, historyUnread, historyTruncated, historyRows }
 *
 * Every agent the app knows (contact profiles, listing agents, anyone we
 * made an offer to, Tier 2/3 cards, and any agent who has written back),
 * each with their offers, drafts, timeline, check-in ledger, last word and
 * fresh listings. The check-in plans from it; the tiers (agentRoster) read
 * it too.
 */
// How far back the listings read goes: `freshDays`, or a focus county's
// `maxAgeDays` when that is on.
export function listingWindowDays(settings = {}) {
  const f = settings.focusListings || {};
  return f.enabled && (f.counties || []).length ? Math.max(settings.freshDays, f.maxAgeDays) : settings.freshDays;
}

export async function loadPulseAgents({ locationId, saved = {}, store = defaultStore, now = Date.now(), tierCards = null }) {
  const settings = agentPulseSettings(saved);
  const config = conversationConfig(saved);
  const oa = normalizeOutreachAutopilot(saved.outreachAutopilot);
  // The stop events come with no time window (ghl-broker/bot-hold.js): the
  // pulse's own read keeps 130 days, and a stop pressed in May still holds.
  // Not caught — a plan that can't tell who is stopped texts no one.
  // The timeline and ledger reads that fail come back empty and `unread`:
  // the run won't plan from them (planAgentPulse `historyUnread`).
  const unread = () => ({ events: [], unread: true });
  const [allProfiles, offers, evRead, ledgerRead, openDrafts, recentDrafts, threadDrafts, inbound, listings, stops, leadRead, phone] = await Promise.all([
    // Every profile in one read: agents, buyers, and the ones an event wrote
    // with no party, which an offer contact may have (2026-10-16).
    store.listContactProfiles(locationId, { limit: 20000 }).catch(() => []),
    store.listOffers(locationId, { limit: 5000, lean: true }).catch(() => []),
    allEventsSince(store, locationId, iso(now - EVENTS_DAYS * DAY_MS), { types: AGENT_PULSE_EVENT_TYPES }, { ceiling: HISTORY_CEILING }).catch(unread),
    allEventsSince(store, locationId, iso(now - LEDGER_DAYS * DAY_MS), { types: AGENT_PULSE_LEDGER_TYPES }, { ceiling: HISTORY_CEILING }).catch(unread),
    store.listReplyDrafts(locationId, { status: ["draft", "scheduled"], limit: 5000 }).catch(() => []),
    store.listReplyDrafts(locationId, { since: iso(now - 4 * DAY_MS), limit: 2000 }).catch(() => []),
    // The thread behind an open offer, read the way the Offers column reads
    // it (ghl-broker/next-follow-up.js): a no ten days back is still the no.
    store.listReplyDrafts(locationId, { since: iso(now - EVENTS_DAYS * DAY_MS), limit: 4000 }).catch(() => []),
    store.lastContactActivity(locationId, { types: INBOUND_EVENT_TYPES, inboundOnly: true, limit: 50000 }).catch(() => []),
    // As far back as a focus county's listings may go (pulse.focusListings);
    // shared/agent-pulse.js freshListingFor keeps the rest to `freshDays`.
    typeof store.listFreshAgentListings === "function"
      ? store.listFreshAgentListings(locationId, { since: iso(now - listingWindowDays(settings) * DAY_MS), seenSince: iso(now - settings.listingSeenDays * DAY_MS) }).catch(() => [])
      : [],
    botEventsByContact({ store, locationId }),
    // A lead they told us the timing of is booked up to thirteen months out
    // (shared/follow-up.js detectLeadTiming): further back than the window
    // above, so the check-in on its day still has them.
    allEventsSince(store, locationId, iso(now - (LEAD_MAX_DAYS + LEAD_STALE_DAYS) * DAY_MS), { types: ["checkin_requested", "checkin_sent"] }, { ceiling: HISTORY_CEILING }).catch(unread),
    // Their phone's strikes and all-clears (shared/delivery.js), with no time
    // window and the newest kept, as the send-time check reads them
    // (reply-agent.js deadNumberFor). A read that fails is "not dead", as
    // there: the claim's own check still stands behind it.
    typeof store.listContactEventsSince === "function"
      ? store.listContactEventsSince(locationId, EPOCH, { types: [...PHONE_EVENT_TYPES], limit: 20000 }).catch(() => [])
      : [],
  ]);
  // Every agent's opening listing, to tell the houses they brought us from
  // the ones we texted them about (shared/lead-source.js).
  const hooks = typeof store.listOutreachHooks === "function" ? await store.listOutreachHooks(locationId).catch(() => []) : [];
  const leads = leadSourcesFor({ offers: offers || [], hooks, events: [...(evRead.events || []), ...(ledgerRead.events || [])] });

  const annotated = annotateCurrent((offers || []).map((o) => (o && leads.has(o.id) ? { ...o, leadSource: leads.get(o.id) } : o))).filter(Boolean);
  const houses = housesFrom(annotated, evRead.events, now);
  const offersBy = byContact(annotated);
  const eventsBy = byContact(evRead.events);
  for (const [id, list] of stops) eventsBy.set(id, mergeEvents(eventsBy.get(id) || [], list));
  const olderLeads = (leadRead.events || []).filter((e) => e.data?.kind === "lead" && String(e.at) < iso(now - EVENTS_DAYS * DAY_MS));
  for (const [id, list] of byContact(olderLeads)) eventsBy.set(id, mergeEvents(eventsBy.get(id) || [], list));
  const ledgerBy = byContact(ledgerRead.events);
  // Four days of drafts for everyone; an agent with an open offer gets their
  // newest THREAD_DRAFTS too. Until 2026-10-14 the pulse saw only four days
  // and missed a no from last week: a nudge looked to be coming and "an open
  // offer" held the agent from the check-in for good.
  const openOfferContacts = new Set(annotated.filter((o) => o.isCurrent !== false && !o.deal && o.status !== "draft" && OPEN_STATUSES.has(effectiveStatus(o))).map((o) => o.contactId));
  const threadBy = byContact((threadDrafts || []).filter((d) => openOfferContacts.has(d?.contactId)));
  const seenDraft = new Set();
  const draftsBy = byContact([...(openDrafts || []), ...(recentDrafts || []), ...[...threadBy.values()].flatMap((list) => list.slice(0, THREAD_DRAFTS))]
    .filter((d) => d?.id && !seenDraft.has(d.id) && seenDraft.add(d.id)));
  const inboundRow = new Map((inbound || []).filter((r) => r?.contactId).map((r) => [r.contactId, r]));
  const listingsBy = byContact(listings);
  const hooksBy = byContact(hooks);
  const phoneBy = byContact(phone);
  const profiles = (allProfiles || []).filter((p) => p?.party === "agent");
  const investors = (allProfiles || []).filter((p) => p?.party === "investor");
  // An agent's own profile, or one with no party yet (an offer contact whose
  // first event carried none): their tags and what they told us about how
  // often to check in count either way. Never a buyer's.
  const profileBy = new Map((allProfiles || []).filter((p) => p?.contactId && (p.party === "agent" || !p.party)).map((p) => [p.contactId, p]));
  for (const p of profiles) profileBy.set(p.contactId, p);
  // A buyer the pull happened to match (some buyers list houses too) is the
  // buyer pulse's, not this one's.
  const investorIds = new Set((investors || []).map((p) => p.contactId));
  // Our own contact (shared/self-contact.js): Matt texting the line to try
  // it is never checked in on, offers on the board or not.
  const mine = selfNames({ company: saved?.company, persona: config.persona });
  const nameOf = (id) => profileBy.get(id)?.name || (offersBy.get(id) || []).find((o) => o?.contactName)?.contactName || "";
  const isSelf = (id) => mine.length > 0 && isSelfName(nameOf(id), mine);
  // Contact profiles, listing agents, and anyone we made an offer to, sent
  // or drafted (Matt, 2026-10-09: every agent with an offer is followed up).
  // An offer contact with no profile has no tags here; the runner checks
  // each one in GHL before it claims them.
  // And everyone on a Tier 2 or Tier 3 card in GHL (pulseTierCards).
  const cards = tierCards instanceof Map ? tierCards : new Map();
  const ids = new Set([...(profiles || []).map((p) => p.contactId), ...(listings || []).map((l) => l.contactId), ...offersBy.keys(), ...cards.keys()]);
  // And every agent who has written back (2026-10-14: 104 who replied sat
  // outside all of the above, and nothing would ever text them again). Only
  // someone we know is an agent: the reply was filed as an agent's, or we
  // imported them from the outreach pull, or their timeline has our opener.
  // Never a buyer, and never an unknown caller.
  const hooked = new Set((hooks || []).map((h) => h?.contactId).filter(Boolean));
  const repliers = new Set();
  for (const [id, r] of inboundRow) {
    if (ids.has(id) || investorIds.has(id) || (r.party && r.party !== "agent")) continue;
    if (r.party === "agent" || hooked.has(id) || (eventsBy.get(id) || []).some((e) => AGENT_SIGNAL_TYPES.has(e?.type))) repliers.add(id);
  }
  for (const id of repliers) ids.add(id);
  // The day each of them joined (agent_pulse_joined, written by the first
  // real run that saw them), so their first check-in is spread from it.
  const joinedBy = new Map();
  for (const e of ledgerRead.events || []) {
    if (e?.type === "agent_pulse_joined" && e.contactId && (!joinedBy.has(e.contactId) || String(e.at) < String(joinedBy.get(e.contactId)))) joinedBy.set(e.contactId, e.at);
  }

  // Everyone we made an offer to, and where they went: in the pool, a buyer's
  // (the buyer pulse has them), or us.
  const offerContacts = { total: 0, inPool: 0, buyers: 0, self: 0 };
  for (const id of offersBy.keys()) {
    if (!id) continue;
    offerContacts.total++;
    if (investorIds.has(id)) offerContacts.buyers++;
    else if (isSelf(id)) offerContacts.self++;
    else offerContacts.inPool++;
  }
  const agents = [];
  for (const id of ids) {
    if (!id || investorIds.has(id) || isSelf(id)) continue;
    const p = profileBy.get(id) || {};
    const mine = offersBy.get(id) || [];
    agents.push({
      contactId: id, name: p.name || "", tags: p.tags || [], facts: p.facts || {},
      offers: mine, current: mine.filter((o) => o.isCurrent !== false),
      drafts: draftsBy.get(id) || [], events: eventsBy.get(id) || [], ledger: ledgerBy.get(id) || [],
      lastInboundAt: inboundRow.get(id)?.at || null, listings: listingsBy.get(id) || [],
      // The listings an import first texted them about (never pinged as news).
      hooks: hooksBy.get(id) || [],
      ghlTier: cards.get(id) || null,
      // When they joined the check-in, for spreading the first one: the
      // replier backfill's run, or the day the runner first saw their reply.
      // Joined by a reply and not yet written down: the planner counts today.
      joinedAt: inboundRow.get(id)?.data?.joinedAt || joinedBy.get(id) || null,
      joinedByReply: repliers.has(id),
      // A dead number is stopped in the plan (shared/agent-pulse.js evaluateAgent).
      phoneEvents: phoneBy.get(id) || [],
    });
  }
  // What the plan must not be made from: a history read that failed, or one
  // cut at its ceiling (oldest first, so the newest texts are what's lost).
  // And how many rows each came back with, against the ceiling: the 400 days
  // of ledger grow with every check-in, and a read that reaches the ceiling
  // stops the run (the 2026-12-05 review), so the headroom shows first.
  const historyReads = [evRead, ledgerRead, leadRead];
  const historyRows = { events: (evRead.events || []).length, ledger: (ledgerRead.events || []).length, leads: (leadRead.events || []).length, ceiling: HISTORY_CEILING };
  return { agents, settings, config, oa, houses, ledgerRead, evRead, offerContacts,
    historyUnread: historyReads.some((r) => r.unread), historyTruncated: historyReads.some((r) => r.truncated), historyRows };
}

export async function planAgentPulse({ locationId, saved = {}, store = defaultStore, now = Date.now(), workflows = null, tierCards = null }) {
  const { agents, settings, config, oa, houses, ledgerRead, offerContacts, historyUnread, historyTruncated, historyRows } = await loadPulseAgents({ locationId, saved, store, now, tierCards });

  // The day's cap is the DAY's: a retry, or a second press of Run now, only
  // gets the seats still empty. A voided claim gave its seat back.
  const voided = new Set((ledgerRead.events || []).filter((e) => e.type === "agent_pulse_voided").map((e) => e.data?.claimKey).filter(Boolean));
  const today = (ledgerRead.events || []).filter((e) => e.type === "agent_pulse_sent" && pacificDay(Date.parse(e.at)) === pacificDay(now));
  // Matt's 15 are his, not the day's seats (they still count as tried).
  const claimedToday = today.filter((e) => !voided.has(e.dedupeKey) && e.data?.reason !== MATTS_FIFTEEN_REASON).length;
  const seats = settings.dailyCap > 0 ? Math.max(0, settings.dailyCap - claimedToday) : Infinity;   // 0 = no cap
  // Tried today already — a claim that drafted nothing is voided and gives
  // its seat back, but the agent waits for tomorrow (the day's claim key is
  // theirs), so the seat goes to someone else.
  const triedToday = new Set(today.map((e) => e.contactId));
  // The drips this check-in replaces (the tier nurture) never hold an agent
  // back from it: the check-in is the one clock.
  const drips = tierDrips({ pulse: settings, conversationAi: saved.conversationAi, workflows });
  const planSettings = { ...settings, replacesWorkflowIds: drips.map((d) => d.id) };
  const plan = pickPulseAgents({ agents: agents.filter((a) => !triedToday.has(a.contactId)), settings: planSettings, config, houses, outreachFollowUpDays: oa.followUpDays, outreachFollowUpOn: oa.followUpEnabled, seats, now });
  // Repliers in the pool by their reply alone with no join day on record:
  // the run writes one for each (agent_pulse_joined), so their spread holds.
  const unjoined = agents.filter((a) => a.joinedByReply && !a.joinedAt).map((a) => a.contactId);
  return { ...plan, counts: { ...plan.counts, offerContacts }, settings, drips, claimedToday, seats, unjoined, tierCardsRead: tierCards instanceof Map,
    historyUnread: Boolean(historyUnread), truncated: Boolean(historyTruncated), historyRows };
}

// The run's word when the plan's history wasn't read whole (the 2026-12-05
// audit, A4). Until then a ledger or timeline read that failed came back
// empty and a cut-short one lost the newest texts: everyone checked in on
// lately looked due again. Now the run fails instead of planning, and the
// daily gate tries again (daily-gate.js: 20 minutes apart, at most four a
// day, inside the window). Nobody is claimed and nothing is drafted.
export const HISTORY_UNREAD_LINE = "the check-in history couldn't be read in full, so nobody was planned; the daily run tries again";

/* ---------- the plan in its own process ---------- */

export const WORKER_PATH = fileURLToPath(new URL("./agent-pulse-worker.mjs", import.meta.url));
const WORKER_HEAP_MB = 320;
const WORKER_MIN_HEAP_MB = 128;
// What a child holds beyond its heap (code, buffers, the pg pool: about 60
// MB) plus what the broker grows by while the plan runs. 12-01, 12:38 PT: at
// 64 MB on a 512 MB instance the child was sized to 310 MB, the container
// went over and the broker was killed with it; the child must hit its own
// heap limit first and die alone.
const WORKER_HEADROOM_MB = 160;
const WORKER_TIMEOUT_MS = 15 * 60000;
// One plan worker at a time, broker-wide. 2026-12-01, first deploy: the boot
// tick's daily run, a Run now and a page open each started a worker within
// five minutes, and three 320 MB children beside the broker took the
// instance down the way one in-process plan had.
const planGate = createGate(1);

/**
 * fitWorkerHeap({ want, rssMb, limitMb, min, headroom }) → { heapMb } | { heapMb: 0, why }
 *
 * The worker's heap from the room the container has left: the limit less
 * what the broker holds less headroom, no more than `want`. Under `min` the
 * plan doesn't start — a child the container kills takes the broker with it,
 * and a plan that can't fit should say so on the cursor instead. No limit to
 * read (a laptop): `want`.
 */
export function fitWorkerHeap({ want = WORKER_HEAP_MB, rssMb = 0, limitMb = null, min = WORKER_MIN_HEAP_MB, headroom = WORKER_HEADROOM_MB } = {}) {
  if (!(Number(limitMb) > 0)) return { heapMb: want };
  const room = Math.floor(Number(limitMb) - Number(rssMb || 0) - headroom);
  if (room < min) return { heapMb: 0, why: `not enough memory for the check-in plan: the broker holds ${Math.round(rssMb)} MB of ${Math.round(limitMb)} MB` };
  return { heapMb: Math.min(want, room) };
}

/**
 * planAgentPulseIsolated({ locationId, saved, now, workflows, tierCards, workerPath, heapMb, timeoutMs }) → planAgentPulse() output
 *
 * planAgentPulse in a child process with its own capped heap, at the lowest
 * CPU priority, reading the same database. 2026-12-01: the plan reads the
 * whole book's events (up to 100,000, twice) and folds them in one pass;
 * since the 11-18 outreach batches that pass held the broker's one thread
 * for minutes, every path answered 502 while it ran, Render restarted the
 * service, and the daily run died with it — no check-in had finished since
 * 11-17. In a process of its own the broker keeps answering, and a plan
 * that runs out of room or stalls fails on its own: the child dies, this
 * rejects, the run records the error, and the daily gate tries again later.
 * The worker reads the store the broker reads (DATABASE_URL); the GHL reads
 * (workflows, tier cards) are done here and handed over.
 */
export function planAgentPulseIsolated({ locationId, saved = {}, now = Date.now(), workflows = null, tierCards = null,
  workerPath = WORKER_PATH, heapMb = null, timeoutMs = WORKER_TIMEOUT_MS, memory = containerMemory } = {}) {
  return planGate(() => new Promise((resolve, reject) => {
    let heap = heapMb;
    if (heap == null) {
      const fit = fitWorkerHeap(memory());
      if (!fit.heapMb) return reject(new Error(fit.why));
      heap = fit.heapMb;
    }
    const child = spawn(process.execPath, [`--max-old-space-size=${heap}`, workerPath], { stdio: ["pipe", "pipe", "pipe"] });
    try { os.setPriority(child.pid, 19); } catch { /* not allowed here: it still runs apart */ }
    const out = [], err = [];
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const timer = setTimeout(() => { child.kill("SIGKILL"); done(reject, new Error("the check-in plan took too long and was stopped")); }, timeoutMs);
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => { err.push(c); if (err.length > 50) err.shift(); });
    child.on("error", (e) => done(reject, e));
    child.on("close", (code, signal) => {
      if (code !== 0) {
        const tail = Buffer.concat(err).toString().trim().split("\n").filter(Boolean).pop() || "";
        return done(reject, new Error(`the check-in plan stopped (${signal || `exit ${code}`})${tail ? `: ${tail.slice(0, 160)}` : ""}`));
      }
      let wire;
      try { wire = JSON.parse(Buffer.concat(out).toString()); } catch { return done(reject, new Error("the check-in plan came back unreadable")); }
      try { done(resolve, decodePlan(wire)); } catch (e) { done(reject, e); }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ locationId, saved, now, workflows, tierCards: tierCards instanceof Map ? [...tierCards] : null }));
  }));
}

/**
 * planAgentPulseFor({ locationId, saved, store, now, workflows, tierCards }) → planAgentPulse() output
 *
 * The plan the run and the pages use: in its own process on the production
 * store (Postgres), in this one on the JSON file (tests, a laptop), or with
 * AGENT_PULSE_IN_PROCESS=1. A caller's own store (tests) always plans here —
 * the worker can only reach the store the broker was started with.
 */
export function planAgentPulseFor({ locationId, saved = {}, store = defaultStore, now = Date.now(), workflows = null, tierCards = null } = {}) {
  const apart = store === defaultStore && dbEnabled && process.env.AGENT_PULSE_IN_PROCESS !== "1";
  if (!apart) return planAgentPulse({ locationId, saved, store, now, workflows, tierCards });
  return planAgentPulseIsolated({ locationId, saved, now, workflows, tierCards });
}

// What keeps a Tier 2 agent warm, in a few words (shared/agent-pulse.js
// evaluateAgent's verdict).
function careLine(v, pulseOn) {
  if (v.status === "owned") return { kind: "clock", text: v.reason };
  if (v.status === "stopped") return { kind: "stopped", text: v.reason };
  if (v.status === "cold_dropped") return { kind: "dropped", text: v.reason };
  if (!pulseOn) return { kind: "off", text: "the agent check-in is off — nothing keeps them warm" };
  if (v.status === "due") return { kind: "due", text: v.pulseReason === "fresh_listing" ? "check-in due: they have a fresh listing" : "check-in due on the next run" };
  return { kind: "waiting", text: v.reason ? `check-in later — ${v.reason}` : "check-in later" };
}

/**
 * agentRoster({ locationId, saved, store, now }) → { counts, rows, pulseOn }
 *
 * Every agent's tier (shared/tiers.js agentTier), derived each time from the
 * app's record, and for Tier 2 what is keeping them warm. Rows are Tier 1 and
 * Tier 2 (cold and opted-out agents are counted only). Names come from the
 * contact record; nothing here is logged.
 */
export async function agentRoster({ locationId, saved = {}, store = defaultStore, now = Date.now() }) {
  const [{ agents, settings, config, oa, houses }, owners] = await Promise.all([
    loadPulseAgents({ locationId, saved, store, now }),
    // A lot owner's texts are filed as an agent's (the owner playbook,
    // reply-agent.js), so the lot finder's own list says who is an owner: the
    // Luxury page has them, not the agent tiers (audit 2026-12-10 LX-7).
    typeof store.listLotOwners === "function" ? store.listLotOwners(locationId, { limit: 50000 }).catch(() => []) : [],
  ]);
  const lotOwnerIds = new Set((owners || []).map((o) => o?.contactId).filter(Boolean));
  const counts = { t1: 0, t2: 0, cold: 0, opted_out: 0 };
  const rows = [];
  for (const a of agents) {
    if (lotOwnerIds.has(a.contactId)) continue;
    const t = agentTier({ offers: a.offers, events: a.events, lastInboundAt: a.lastInboundAt, now });
    counts[t.tier] = (counts[t.tier] || 0) + 1;
    if (t.tier !== "t1" && t.tier !== "t2") continue;
    const name = a.name || a.offers.find((o) => o?.contactName)?.contactName || a.drafts.find((d) => d?.contactName)?.contactName || "";
    const row = { contactId: a.contactId, name, tier: t.tier, why: t.why, address: t.address || "", lastInboundAt: a.lastInboundAt };
    if (t.tier === "t2") {
      const v = evaluateAgent(a, { settings, config, houses, outreachFollowUpDays: oa.followUpDays, outreachFollowUpOn: oa.followUpEnabled, now });
      row.segment = v.segment || null;
      row.care = careLine(v, settings.enabled);
    }
    rows.push(row);
  }
  rows.sort((x, y) => (x.tier === y.tier ? String(y.lastInboundAt || "").localeCompare(String(x.lastInboundAt || "")) : x.tier === "t1" ? -1 : 1));
  return { counts, rows, pulseOn: Boolean(settings.enabled) };
}

const removerFor = (client, deps = {}) => (typeof deps.removeFromWorkflow === "function"
  ? deps.removeFromWorkflow : (contactId, workflowId) => removeContactFromWorkflow(client, contactId, workflowId));

/**
 * leaveDrip({ store, locationId, contactId, drip, remove, why, now }) → "removed" | "not_in" | "failed"
 *
 * Takes one person out of one GHL drip and puts it on their timeline. GHL
 * answers a 4xx for someone who wasn't in it; that's not a failure.
 */
async function leaveDrip({ store, locationId, contactId, drip, remove, why = "", now = Date.now() }) {
  try { await remove(contactId, drip.id); }
  catch (e) { return e?.status >= 400 && e?.status < 500 ? "not_in" : "failed"; }
  await recordEvent({
    store, locationId, contactId, party: "agent", type: "workflow_left", at: iso(Date.now()), source: "sweep", ref: drip.id,
    dedupeKey: `workflow_left:${contactId}:${drip.id}:${pacificDay(now)}`,
    data: { workflowId: drip.id, workflowName: drip.name || "", why },
  }).catch(() => {});
  return "removed";
}

// A claim older than this with no draft after it, and no job of its own
// still in memory, was dropped by a restart: its draft was queued in memory
// when a deploy came. A batch waits at most 15 minutes (draft-batch.js).
export const DROPPED_CLAIM_AFTER_MS = 2 * 3600000;
const DROPPED_CLAIM_DAYS = 7;

/**
 * voidDroppedClaims({ store, locationId, now, live }) → { voided }
 *
 * Every check-in claim a restart dropped, voided, so the agent comes back
 * at this run. An unvoided claim reads as "checked in on today", so until
 * 2026-10-16 an agent whose draft a deploy dropped waited the whole three or
 * four weeks for their next one, having heard nothing (a deploy that morning
 * dropped about 80). A claim is dropped when it is over two hours old, no
 * check-in draft was written for that agent after it, nothing of ours went
 * since, and no job for them is still queued or running here (`live`, the
 * contact ids with one; read from the reply agent's jobs when not given).
 * Its listing ping comes back too. Runs before each run plans.
 */
export async function voidDroppedClaims({ store = defaultStore, locationId, now = Date.now(), live = null }) {
  if (typeof store?.listReplyDrafts !== "function") return { voided: 0 };
  const busy = live instanceof Set ? live
    : new Set(listJobs(locationId, { limit: Infinity }).filter((j) => ["queued", "running"].includes(j.status)).map((j) => j.contactId));
  const { events } = await allEventsSince(store, locationId, iso(now - DROPPED_CLAIM_DAYS * DAY_MS),
    { types: ["agent_pulse_sent", "agent_pulse_voided", "agent_pulse_texted", "listing_ping_voided"] }).catch(() => ({ events: [] }));
  const voided = new Set(events.filter((e) => e.type === "agent_pulse_voided").map((e) => e.data?.claimKey).filter(Boolean));
  const textedAt = new Map();
  for (const e of events) if (e.type === "agent_pulse_texted" && String(e.at) > String(textedAt.get(e.contactId) || "")) textedAt.set(e.contactId, String(e.at));
  let n = 0;
  for (const e of events) {
    if (e.type !== "agent_pulse_sent" || !e.contactId || !e.dedupeKey || voided.has(e.dedupeKey)) continue;
    if (now - (Date.parse(e.at) || now) < DROPPED_CLAIM_AFTER_MS || busy.has(e.contactId)) continue;
    if (String(textedAt.get(e.contactId) || "") >= String(e.at)) continue;
    const drafts = await store.listReplyDrafts(locationId, { contactId: e.contactId, since: e.at, limit: 10 }).catch(() => null);
    if (!Array.isArray(drafts) || drafts.some((d) => d?.outbound?.kind === "agent_pulse")) continue;
    voided.add(e.dedupeKey);
    await recordEvent({
      store, locationId, contactId: e.contactId, party: "agent", type: "agent_pulse_voided", at: iso(now), source: "sweep",
      dedupeKey: `agent_pulse_voided:${e.dedupeKey}`, data: { claimKey: e.dedupeKey, why: "a restart dropped it before it was drafted" },
    }).catch(() => {});
    const listingKey = e.data?.listingKey;
    if (listingKey) {
      await recordEvent({
        store, locationId, contactId: e.contactId, party: "agent", type: "listing_ping_voided", at: iso(now), source: "sweep",
        dedupeKey: `listing_ping_voided:listing_pinged:${e.contactId}:${listingKey}`, data: { listingKey },
      }).catch(() => {});
    }
    n++;
  }
  return { voided: n };
}

/**
 * screenFocusPicks({ picks, job, locationId, store, deps, now, dryRun }) → Map(contactId → true | false)
 *
 * A focus county's listing that has been up a while (pulse.focusListings) is
 * texted about only once Zillow reads it as still for sale and needing work
 * — the check every first text gets (outreach-sweep.js screenAddresses), and
 * what it said is remembered for both. A pick it didn't reach, or a broker
 * that can't read Zillow, texts nobody about it.
 */
async function screenFocusPicks({ picks = [], job, locationId, store, deps = {}, now = Date.now(), dryRun = false }) {
  const focus = picks.filter((p) => p.focus);
  if (!focus.length) return new Map();
  if (typeof deps.screenListings !== "function") {
    job.focus = { picks: focus.length, checked: 0, remembered: 0, kept: 0, error: "this broker can't read Zillow" };
    return new Map();
  }
  const { verdict, stats, warnings } = await screenAddresses({
    items: focus.map((p) => ({ id: p.contactId, address: p.subject?.address || "", yearBuilt: p.subject?.listing?.yearBuilt || null })),
    locationId, store, deps, now, perRun: MAX_SCREEN_PER_RUN, remember: !dryRun,
  });
  job.focus = { picks: focus.length, ...stats, ...(warnings.length ? { error: warnings[0] } : {}) };
  return verdict;
}

/**
 * startAgentPulse({ client, locationId, saved, store, sendsEnabled, deps, trigger, dryRun, limit, now, onDone }) → job
 *
 * A dry run picks and reports; it claims nobody and drafts nothing. `limit`
 * (a run by hand) can only lower the day's seats.
 */
export function startAgentPulse({
  client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {},
  trigger = "manual", dryRun = false, limit = null, now = Date.now(), onDone = null,
}) {
  if (jobs.get(locationId)?.status === "running") throw Object.assign(new Error("an agent check-in run is already going"), { http: 409 });
  const job = {
    id: `ap-${Date.now().toString(36)}`, locationId, trigger, dryRun: Boolean(dryRun), status: "running",
    startedAt: iso(now), finishedAt: null, picked: 0, started: 0, skipped: 0, counts: null, autoSend: false, results: [], error: null,
  };
  jobs.set(locationId, job);
  const start = typeof deps.startProactive === "function" ? deps.startProactive : startProactive;
  const read = typeof deps.getContact === "function" ? deps.getContact : (id) => getContact(client, id);
  const remove = removerFor(client, deps);
  const finish = (patch) => { Object.assign(job, patch, { finishedAt: new Date().toISOString() }); try { onDone?.(job); } catch { /* the caller's */ } };

  (async () => {
    // A restart's dropped claims give their agents back first.
    if (!dryRun) job.recovered = (await voidDroppedClaims({ store, locationId, now }).catch(() => ({ voided: 0 }))).voided;
    const plan = await planAgentPulseFor({ locationId, saved, store, now, workflows: await pulseWorkflows(client, locationId, deps), tierCards: await pulseTierCards(client, locationId, deps) });
    job.historyRows = plan.historyRows || null;
    if (plan.historyUnread || plan.truncated) throw new Error(`${HISTORY_UNREAD_LINE} (${plan.historyUnread ? "a read failed" : "a read was cut short"})`);
    const picks = limit != null ? plan.picks.slice(0, Math.max(0, Math.round(Number(limit)) || 0)) : plan.picks;
    job.counts = plan.counts;
    job.picked = picks.length;
    const config = conversationConfig(saved);
    job.autoSend = Boolean(plan.settings.autoSend && sendsEnabled && config.enabled);
    const botOff = config.routing?.botOffTags || [];
    // Every replier who joined by their reply, picked or not: the day they
    // joined, once, so their first check-in stays on its spread day.
    if (!dryRun) {
      for (const contactId of plan.unjoined || []) {
        await recordEvent({ store, locationId, contactId, party: "agent", type: "agent_pulse_joined", at: iso(now), source: "sweep",
          dedupeKey: `agent_pulse_joined:${contactId}`, data: { by: "reply" } }).catch(() => {});
      }
      job.joined = (plan.unjoined || []).length;
    }
    // The day's picks, then the spares: an agent skipped before being claimed
    // (unsubscribed, tagged off, no phone) hands the seat to the next in line.
    const seats = picks.length;
    let claimed = 0;
    const queue = [...picks, ...(dryRun ? [] : plan.spares || [])];
    const focusOk = await screenFocusPicks({ picks: queue, job, locationId, store, deps, now, dryRun });
    for (const p of queue) {
      if (claimed >= seats) break;
      const row = { contactId: p.contactId, segment: p.segment, pulse: p.reason, address: p.subject?.address || "", ...(p.focus ? { focus: true } : {}) };
      job.results.push(row);
      const skip = (why) => { row.status = "skipped"; row.detail = why; job.skipped++; };
      if (p.focus && focusOk.get(p.contactId) !== true) {
        skip(focusOk.has(p.contactId) ? "Zillow doesn't read the listing as needing work" : "the listing check didn't get to it");
        continue;
      }
      if (dryRun) { row.status = "would draft"; continue; }

      // Their GHL record first: unsubscribed, tagged off, or no phone is never claimed.
      let contact = null;
      try { contact = await read(p.contactId); } catch (e) { skip(`couldn't read the contact (${String(e?.message || e).slice(0, 80)})`); continue; }
      if (smsUnsubscribed(contact)) {
        await markUnsubscribed({ client, store, locationId, contactId: p.contactId, party: "agent", now }).catch(() => {});
        skip("they unsubscribed");
        continue;
      }
      const tag = blockedByTags(contact?.tags || [], botOff);
      if (tag) { skip(`tagged "${tag}"`); continue; }
      if (!String(contact?.phone || "").trim()) { skip("no phone"); continue; }

      // Claim first. The unique key is the whole concurrency story.
      const claimKey = `agent_pulse_sent:${p.contactId}:${pacificDay(now)}`;
      const claim = await recordEvent({
        store, locationId, contactId: p.contactId, party: "agent", type: "agent_pulse_sent", at: iso(now), source: "sweep",
        address: p.subject?.address || "", dedupeKey: claimKey, data: { segment: p.segment, reason: p.reason, listingKey: p.listingKey || null, trigger },
      });
      if (!claim.inserted) { skip("already claimed today"); continue; }
      claimed++;
      const pingKey = LISTING_REASONS.has(p.reason) && p.listingKey ? `listing_pinged:${p.contactId}:${p.listingKey}` : null;
      if (pingKey) {
        await recordEvent({
          store, locationId, contactId: p.contactId, party: "agent", type: "listing_pinged", at: iso(now), source: "sweep",
          address: p.subject?.address || "", dedupeKey: pingKey, data: { listingKey: p.listingKey },
        }).catch(() => {});
      }
      // Nothing drafted: the seat and the listing come back.
      let voidedOnce = false;
      const voidClaim = async (why) => {
        if (voidedOnce) return;
        voidedOnce = true;
        await recordEvent({
          store, locationId, contactId: p.contactId, party: "agent", type: "agent_pulse_voided", at: iso(Date.now()), source: "sweep",
          dedupeKey: `agent_pulse_voided:${claimKey}`, data: { claimKey, why: String(why || "").slice(0, 160) },
        }).catch(() => {});
        if (pingKey) {
          await recordEvent({
            store, locationId, contactId: p.contactId, party: "agent", type: "listing_ping_voided", at: iso(Date.now()), source: "sweep",
            dedupeKey: `listing_ping_voided:${pingKey}`, data: { listingKey: p.listingKey },
          }).catch(() => {});
        }
      };
      // Out of the drips this check-in replaces first, so nobody hears from
      // both (a 4xx is "wasn't in it").
      for (const drip of plan.drips || []) {
        await leaveDrip({ store, locationId, contactId: p.contactId, drip, remove, why: "the agent check-in took over", now });
      }
      const r = await start({
        client, locationId, saved, store, contactId: p.contactId, kind: "agent_pulse", offer: null,
        // Which fixed text follows the agent's own count of check-ins that
        // went (shared/check-in.js pickVariant), never their place in the
        // day's run: an agent third in line twice running heard the same
        // text twice (2026-11-09). The model's shape follows the same count.
        subject: { ...p.subject, listingKey: p.listingKey || null, touch: Number(p.touch) || 0, variant: openerVariant(p.contactId, 997) + (Number(p.touch) || 0) },
        sendsEnabled: Boolean(sendsEnabled),
        deps: {
          ...deps,
          // The thank-you after a close is yours to send unless you said otherwise.
          releaseHeld: plan.settings.autoSend && (p.reason !== "deal_thanks" || plan.settings.thanksAutoSend),
          releaseReason: "the agent check-in may send itself (Settings → Agent Outreach)",
          onSettled: (j) => { if (!j?.draftId) voidClaim(j?.heldReason || j?.error || "nothing was drafted"); },
        },
      }).catch((e) => ({ skipped: String(e?.message || e).slice(0, 160) }));
      if (r?.skipped) { await voidClaim(r.skipped); skip(r.skipped); }
      else { job.started++; row.status = "drafting"; row.jobId = r?.job?.id || null; }
    }
    finish({ status: "done" });
  })().catch((e) => finish({ status: "error", error: String(e?.message || e).slice(0, 300) }));
  return job;
}

/**
 * maybeRunAgentPulse({ client, locationId, saved, store, sendsEnabled, deps, now }) → boolean
 *
 * Off the 15-minute tick: in the pulse's Pacific window on a workday, once a
 * day, back the same day if a deploy killed it.
 */
export async function maybeRunAgentPulse({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now() }) {
  const s = agentPulseSettings(saved);
  if (!s.enabled || !conversationConfig(saved).enabled) return false;
  // A day off Matt listed claims no check-in seats (autoSend.offDays).
  if (!isWorkday(now, WORK_TZ, s.days, conversationConfig(saved).autoSend.offDays)) return false;
  const gate = await claimDailyRun({ store, locationId, cursorName: CURSOR_NAME, now, hourNow: workHour(now), startHour: s.hour,
    windowHours: WINDOW_HOURS, running: jobs.get(locationId)?.status === "running" });
  if (!gate.go) return false;
  startAgentPulse({
    client, locationId, saved, store, sendsEnabled, deps, trigger: "daily", now,
    onDone: (job) => closeDailyRun({ store, locationId, cursorName: CURSOR_NAME, failed: job.status === "error", error: job.error,
      last: { id: job.id, status: job.status, picked: job.picked, started: job.started, skipped: job.skipped, finishedAt: job.finishedAt,
        due: job.counts?.due || null, dueNoSeat: job.counts?.dueNoSeat ?? null, historyRows: job.historyRows || null } }),
  });
  return true;
}

/* ---------- Matt's 15: his best agents, once a week, drafted for him ---------- */

export const MATTS_FIFTEEN_CURSOR = "mattsFifteen";
export const MATTS_FIFTEEN_REASON = "matt15";
const MATTS_FIFTEEN_HOLD = "Matt's 15: a check-in for you to make your own and send";
const pacificWeekday = (ms) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
  .indexOf(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short" }).format(new Date(ms)));

const fifteenJobs = new Map();
export const getMattsFifteenJob = (locationId) => fifteenJobs.get(locationId) || null;

/**
 * planMattsFifteen({ locationId, saved, store, now }) → { picks, settings }
 *
 * The week's fifteen (shared/agent-pulse.js pickMattsFifteen), read the way
 * the check-in reads its book.
 */
export async function planMattsFifteen({ locationId, saved = {}, store = defaultStore, now = Date.now(), tierCards = null }) {
  const { agents, settings, config, oa, houses } = await loadPulseAgents({ locationId, saved, store, now, tierCards });
  return { picks: pickMattsFifteen({ agents, settings, config, houses, outreachFollowUpDays: oa.followUpDays, outreachFollowUpOn: oa.followUpEnabled, now }), settings };
}

/**
 * startMattsFifteen({ client, locationId, saved, store, sendsEnabled, deps, trigger, dryRun, now, onDone }) → job
 *
 * Each pick is checked in GHL (unsubscribed, tagged off, no phone), claimed
 * with the day's agent_pulse_sent (reason "matt15", the same key the daily
 * check-in uses, so nobody gets two), and drafted as an agent_pulse with
 * `subject.forMatt` and held for a person: it waits on Today, in the work
 * pane, for Matt to edit and send. Nothing sends itself. A claim that drafted
 * nothing is voided.
 */
export function startMattsFifteen({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, trigger = "manual", dryRun = false, now = Date.now(), onDone = null }) {
  if (fifteenJobs.get(locationId)?.status === "running") throw Object.assign(new Error("Matt's 15 is already being drafted"), { http: 409 });
  const job = { id: `m15-${Date.now().toString(36)}`, locationId, trigger, dryRun: Boolean(dryRun), status: "running",
    startedAt: iso(now), finishedAt: null, picked: 0, started: 0, skipped: 0, results: [], error: null };
  fifteenJobs.set(locationId, job);
  const start = typeof deps.startProactive === "function" ? deps.startProactive : startProactive;
  const read = typeof deps.getContact === "function" ? deps.getContact : (id) => getContact(client, id);
  const finish = (patch) => { Object.assign(job, patch, { finishedAt: new Date().toISOString() }); try { onDone?.(job); } catch { /* the caller's */ } };
  (async () => {
    if (!dryRun) job.recovered = (await voidDroppedClaims({ store, locationId, now }).catch(() => ({ voided: 0 }))).voided;
    const { picks } = await planMattsFifteen({ locationId, saved, store, now, tierCards: await pulseTierCards(client, locationId, deps) });
    job.picked = picks.length;
    const botOff = conversationConfig(saved).routing?.botOffTags || [];
    for (const [i, p] of picks.entries()) {
      const row = { contactId: p.contactId, segment: p.segment, pulse: p.reason, hook: p.subject?.hook?.kind || null };
      job.results.push(row);
      const skip = (why) => { row.status = "skipped"; row.detail = why; job.skipped++; };
      if (dryRun) { row.status = "would draft"; continue; }
      let contact = null;
      try { contact = await read(p.contactId); } catch (e) { skip(`couldn't read the contact (${String(e?.message || e).slice(0, 80)})`); continue; }
      if (smsUnsubscribed(contact)) { skip("they unsubscribed"); continue; }
      const tag = blockedByTags(contact?.tags || [], botOff);
      if (tag) { skip(`tagged "${tag}"`); continue; }
      if (!String(contact?.phone || "").trim()) { skip("no phone"); continue; }
      const claimKey = `agent_pulse_sent:${p.contactId}:${pacificDay(now)}`;
      const claim = await recordEvent({ store, locationId, contactId: p.contactId, party: "agent", type: "agent_pulse_sent", at: iso(now), source: "sweep",
        address: p.subject?.address || "", dedupeKey: claimKey, data: { segment: p.segment, reason: MATTS_FIFTEEN_REASON, pulse: p.reason, listingKey: p.listingKey || null, trigger } });
      if (!claim.inserted) { skip("already checked in on today"); continue; }
      const pingKey = LISTING_REASONS.has(p.reason) && p.listingKey ? `listing_pinged:${p.contactId}:${p.listingKey}` : null;
      if (pingKey) {
        await recordEvent({ store, locationId, contactId: p.contactId, party: "agent", type: "listing_pinged", at: iso(now), source: "sweep",
          address: p.subject?.address || "", dedupeKey: pingKey, data: { listingKey: p.listingKey } }).catch(() => {});
      }
      let voided = false;
      const voidClaim = async (why) => {
        if (voided) return;
        voided = true;
        await recordEvent({ store, locationId, contactId: p.contactId, party: "agent", type: "agent_pulse_voided", at: iso(Date.now()), source: "sweep",
          dedupeKey: `agent_pulse_voided:${claimKey}`, data: { claimKey, why: String(why || "").slice(0, 160) } }).catch(() => {});
        if (pingKey) {
          await recordEvent({ store, locationId, contactId: p.contactId, party: "agent", type: "listing_ping_voided", at: iso(Date.now()), source: "sweep",
            dedupeKey: `listing_ping_voided:${pingKey}`, data: { listingKey: p.listingKey } }).catch(() => {});
        }
      };
      const r = await start({
        client, locationId, saved, store, contactId: p.contactId, kind: "agent_pulse", offer: null,
        subject: { ...p.subject, listingKey: p.listingKey || null, variant: i },
        sendsEnabled: Boolean(sendsEnabled),
        deps: { ...deps, holdForAPerson: MATTS_FIFTEEN_HOLD, onSettled: (j) => { if (!j?.draftId) voidClaim(j?.heldReason || j?.error || "nothing was drafted"); } },
      }).catch((e) => ({ skipped: String(e?.message || e).slice(0, 160) }));
      if (r?.skipped) { await voidClaim(r.skipped); skip(r.skipped); }
      else { job.started++; row.status = "drafting"; row.jobId = r?.job?.id || null; }
    }
    finish({ status: "done" });
  })().catch((e) => finish({ status: "error", error: String(e?.message || e).slice(0, 300) }));
  return job;
}

/**
 * maybeRunMattsFifteen({ client, locationId, saved, store, sendsEnabled, deps, now }) → boolean
 *
 * Off the 15-minute tick: on the set Pacific weekday (Monday), from the set
 * hour, once that day — the daily gate writes the cursor before the run,
 * retries a run a deploy killed, and caps the day's tries. Off until
 * outreachAutopilot.pulse.mattsFifteen.enabled.
 */
export async function maybeRunMattsFifteen({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now() }) {
  const m = agentPulseSettings(saved).mattsFifteen;
  if (!m.enabled || !conversationConfig(saved).enabled) return false;
  if (pacificWeekday(now) !== m.weekday) return false;
  const gate = await claimDailyRun({ store, locationId, cursorName: MATTS_FIFTEEN_CURSOR, now, hourNow: workHour(now), startHour: m.hour,
    windowHours: WINDOW_HOURS, running: fifteenJobs.get(locationId)?.status === "running" });
  if (!gate.go) return false;
  startMattsFifteen({
    client, locationId, saved, store, sendsEnabled, deps, trigger: "weekly", now,
    onDone: (job) => closeDailyRun({ store, locationId, cursorName: MATTS_FIFTEEN_CURSOR, failed: job.status === "error", error: job.error,
      last: { id: job.id, status: job.status, picked: job.picked, started: job.started, skipped: job.skipped, finishedAt: job.finishedAt } }),
  });
  return true;
}

/**
 * previewAgentPulse({ client, locationId, saved, store, limit, deps, now }) → { previews, counts, drips }
 *
 * The next few check-ins as the drafter would write them today — their
 * thread, their record, Matt's notes on the voice — and nothing else: no
 * claim, no draft row, nothing sent (reply-agent.js previewProactive). One
 * model call each, so a handful at most.
 */
export async function previewAgentPulse({ client, locationId, saved = {}, store = defaultStore, limit = 3, reason = "", compose = false, deps = {}, now = Date.now() }) {
  const plan = await planAgentPulseFor({ locationId, saved, store, now, workflows: await pulseWorkflows(client, locationId, deps), tierCards: await pulseTierCards(client, locationId, deps) });
  const preview = typeof deps.previewProactive === "function" ? deps.previewProactive : previewProactive;
  const n = Math.max(1, Math.min(5, Math.round(Number(limit)) || 3));
  const previews = [];
  // A pick that wouldn't be drafted (unsubscribed, a person has the thread)
  // is shown with why, and the next in line is written in its place.
  let drafted = 0;
  // `reason` ("general", "fresh_listing", …): samples of that kind only.
  const line = [...plan.picks, ...(plan.spares || [])].filter((p) => !reason || p.reason === reason).slice(0, n + 4);
  for (const [i, p] of line.entries()) {
    if (drafted >= n) break;
    // `compose`: the composer's check-in beside today's (shared/check-in.js), for Settings → Check-ins.
    const r = await preview({ client, locationId, saved, store, contactId: p.contactId, kind: "agent_pulse", offer: null, subject: { ...p.subject, variant: i }, ...(compose ? { compose: true } : {}) })
      .catch((e) => ({ skipped: String(e?.message || e).slice(0, 160) }));
    if (!r?.skipped) drafted++;
    previews.push({
      contactId: p.contactId, name: r?.contactName || p.name || "", segment: p.segment, reason: p.reason, street: String(p.subject?.address || "").split(",")[0].trim(),
      reply: r?.reply || "", held: Boolean(r?.held), flags: r?.flags || [], skipped: r?.skipped || "",
      ...(r?.composed ? { composed: r.composed } : {}),
    });
  }
  return { previews, counts: plan.counts, drips: plan.drips };
}

/* ---------- the one-time clean-up: everyone out of the tier nurture ---------- */

const leaveJobs = new Map();
export const getLeaveDripsJob = (locationId) => leaveJobs.get(locationId) || null;

/**
 * startLeaveDrips({ client, locationId, saved, store, dryRun, deps }) → job
 *
 * Everyone tagged tier-2 or tier-3 in GHL, out of the drips the check-in
 * replaces (the tier nurture) — for the ones already running when it's switched on
 * (GHL has no API that lists who's in a workflow, so the tags are the list).
 * A dry run only counts. Live, only with the check-in on, so nobody is left
 * with no check-in at all. Paced; a person who wasn't in a drip is counted,
 * not failed.
 */
export function startLeaveDrips({ client, locationId, saved = {}, store = defaultStore, dryRun = false, deps = {} }) {
  const s = agentPulseSettings(saved);
  if (!dryRun && !s.enabled) throw Object.assign(new Error("turn the agent check-in on first, so nobody is left without a check-in"), { http: 409 });
  if (leaveJobs.get(locationId)?.status === "running") throw Object.assign(new Error("already taking people out of the drips"), { http: 409 });
  const job = {
    id: `ld-${Date.now().toString(36)}`, locationId, dryRun: Boolean(dryRun), status: "running", startedAt: new Date().toISOString(), finishedAt: null,
    drips: [], tagged: 0, done: 0, removed: 0, notIn: 0, failed: 0, truncated: false, error: null,
  };
  leaveJobs.set(locationId, job);
  const remove = removerFor(client, deps);
  const pace = deps.paceMs ?? 150;
  const tagged = typeof deps.taggedContacts === "function" ? deps.taggedContacts
    : async () => { const r = await searchAllContactsByTags(client, locationId, TIER_DRIP_TAGS); job.truncated = Boolean(r?.truncated); return r?.contacts || []; };
  (async () => {
    const drips = tierDrips({ pulse: s, conversationAi: saved.conversationAi, workflows: await pulseWorkflows(client, locationId, deps) });
    if (!drips.length) throw new Error("no nurture drip found in GHL — pick the drips the check-in replaces in Settings");
    job.drips = drips;
    const contacts = ((await tagged()) || []).filter((c) => c?.id);
    job.tagged = contacts.length;
    if (!dryRun) {
      for (const c of contacts) {
        for (const drip of drips) {
          const r = await leaveDrip({ store, locationId, contactId: c.id, drip, remove, why: "the agent check-in replaced the drip" });
          if (r === "removed") job.removed++; else if (r === "not_in") job.notIn++; else job.failed++;
          if (pace) await sleep(pace);
        }
        job.done++;
      }
    }
    Object.assign(job, { status: "done", finishedAt: new Date().toISOString() });
  })().catch((e) => Object.assign(job, { status: "error", error: String(e?.message || e).slice(0, 300), finishedAt: new Date().toISOString() }));
  return job;
}
