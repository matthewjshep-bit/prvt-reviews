// lot-finder.js — the luxury teardown lane's day (Matt, 2026-11-23:
// "automate this entire thing from finding properties to skiptrace to
// sending text").
//
// Once a weekday morning, when settings.lotFinder is on, for each pocket:
//   1. pull the parcels — old single-family houses on big lots inside the
//      circle, owned a while — from King County's free records
//      (county-parcels.js, the default) or the paid property-data API (the
//      comps key), once a week per pocket;
//   2. look up the owners' cell numbers (Tracerfy, the day's cap), keeping
//      only cells that aren't on a do-not-call list from people who aren't
//      litigators;
//   3. put the day's new reachable owners into GHL tagged `lot-owner`
//      (dry unless OUTREACH_IMPORTS_ENABLED, like every import);
//   4. write each one's next text — the first names the price band, one
//      follow-up a day after it went — as a draft for Matt. It schedules
//      itself only when autoSend is on, sends are live AND OWNER_SMS_ENABLED
//      is set (RCW 19.190.060: Matt's call, not the machine's).
//
// A dry run spends nothing: it counts the parcels, says who it would trace
// and text, and writes nothing. The gating is the gatekeeper line's: cursor
// before the run, a stale run retried, the day's tries capped. Results carry
// counts and keys, never a name, a phone or an address.

import { store as defaultStore } from "./store.js";
import { recordError, scrubMessage } from "./app-errors.js";
import { providerSaid } from "./shared/machine-health.js";
import { recordEvent, recordEvents, ensureProfile, contactName } from "./contact-record.js";
import { getContact, findDuplicateContact, createContact, addContactTags, removeContactTags, smsUnsubscribed } from "./ghl.js";
import { resolveBuilderContact } from "./builder-contacts.js";
import { scanPocketCounty } from "./county-builders.js";
import { countyStreet } from "./shared/county-builders.js";
import { submitTrace, queueStates, queueRows, submitDnc, dncResult } from "./tracerfy-batch.js";
import { matchTagPatterns } from "./conversation-party.js";
import { optOutTagsOf, optedOutReason } from "./shared/opt-out.js";
import { optedOutFor } from "./opt-out.js";
import { conversationConfig } from "./reply-agent.js";
import { spreadAcrossDay, machineHours } from "./conversation-scheduler.js";
import { workHour, isWorkday } from "./outreach-sweep.js";
import { ranThisDay, pacificDay } from "./daily-gate.js";
import { voiceFlags } from "./shared/voice.js";
import { carrierFlags } from "./shared/carrier-words.js";
import { soldSearchUrl, searchRows, normalizeRow, mergeFacts, streetKey } from "./comps-zillow.js";
import { fetchZillowFacts, fetchZestimates, MAX_FACT_LOOKUPS } from "./rehab-scan.js";
import { citySlug } from "./shared/dispo-regions.js";
import { pullCountyPocketsIsolated } from "./county-parcels.js";
import { ownerStreetKey } from "./shared/county-parcels.js";
import {
  normalizeLotFinder, pocketReady, propertySearchBody, ownerFromProperty, pickToTrace, traceLookupBody, phonesFromTrace, reachable, ownerPhone, dncRequalify, placeName, batchRow, batchPick, batchKey,
  lotOwnerText, zestimateQuote, nextOwnerStep, lotOwnerTags, LOT_OWNER_TAG, LOT_OWNER_TAG_PATTERNS, LOT_OWNER_EVENTS, LOT_OWNER_PARTY, SEQUENCE_EVENT_TYPES,
  suggestPocket, builderFromNewBuild, builderTags, TEARDOWN_YEAR_MAX, repliesByOwner, hasLotOffer, ownerSaid,
  ownersPaused, ownerHolds,
} from "./shared/lot-finder.js";
import { foldSellers, lastMark, linkedOffer, sellerMark, SELLER_MARKED, SELLER_READS } from "./shared/seller-leads.js";
import { heldDraft } from "./shared/lane-breaker.js";
import { agentNotBuyer } from "./shared/luxury-buyers.js";
import { GATEKEEPER_TAG_PATTERNS } from "./shared/gatekeeper.js";
import { sellerEntry, SELLER_REPLIED, SELLER_STAGES } from "./shared/seller-leads.js";

export const CURSOR_NAME = "lotFinder";
export const SWEEP_HOUR = 10;              // Pacific; after the gatekeepers, with the outreach sweep
const RETRY_WINDOW_HOURS = 6;
const STALE_RUN_MS = 45 * 60000;
const RETRY_GAP_MS = 20 * 60000;
const MAX_DAILY_TRIES = 4;
const PULL_EVERY_MS = 7 * 86400000;
const PAGE = 250;
// A pocket's parcels in one pass (Matt, 2026-11-23: "no cap"): 20 pages is 5,000, more than any pocket.
const MAX_PAGES = 20;
const STEP_KIND = { open: "lot_owner_open", follow: "lot_owner_follow" };
// Builder lookups a run (registry + county are free; a skip trace counts against the day's cap).
const BUILDER_LOOKUPS_PER_RUN = 300;
// The tags a listing agent wrongly carried as a "builder" (2026-11-23), taken back.
const AGENT_UNTAG = ["investor", "builder", "dispo-type-new-construction", "dispo-source-builder-exits"];
const PROPERTY_SEARCH_URL = "https://api.realestateapi.com/v2/PropertySearch";
const NEW_BUILD_YEARS = 3;
const SEARCH_LIMIT = 80;
const TRACE_URL = "https://tracerfy.com/v1/api/trace/lookup/";

export const OWNER_SMS_ENABLED = () => process.env.OWNER_SMS_ENABLED === "true";
const OUTREACH_IMPORTS_ENABLED = () => process.env.OUTREACH_IMPORTS_ENABLED === "true";
export const traceKeyOf = (saved = {}) => String(saved?.tracerfyApiKey || process.env.TRACERFY_API_KEY || "").trim();
export const propertyKeyOf = (saved = {}) => String(saved?.compsApiKey || "").trim();

const iso = (t) => new Date(t).toISOString();
const DAY = 86400000;
// A Zestimate read for a follow-up is good this long; an owner is asked at most once in it.
export const ZESTIMATE_FRESH_DAYS = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jobs = new Map();
export const getLotFinderJob = (locationId) => jobs.get(locationId) || null;
export function _resetJobs() { jobs.clear(); }

// A stable pick among the eight first texts, so a retry writes the same one.
export const variantOf = (key) => [...String(key)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/* ---------- 1. the parcels ---------- */

/**
 * pullPocket({ pocket, apiKey, fetchFn, countOnly }) → { count, rows }
 * The property-data API, paged; `countOnly` asks how many match and buys nothing.
 */
export async function pullPocket({ pocket, apiKey, fetchFn = fetch, countOnly = false }) {
  const headers = { "x-api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" };
  const call = async (body) => {
    const r = await fetchFn(PROPERTY_SEARCH_URL, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`parcel search failed (${r.status})`);
    return r.json();
  };
  if (countOnly) {
    const j = await call({ ...propertySearchBody(pocket, { size: 1 }), count: true });
    return { count: Number(j?.resultCount ?? j?.recordCount) || 0, rows: [] };
  }
  const rows = [];
  let count = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const j = await call(propertySearchBody(pocket, { size: PAGE, resultIndex: page * PAGE }));
    const data = Array.isArray(j?.data) ? j.data : [];
    count = Number(j?.resultCount) || count;
    for (const p of data) { const row = ownerFromProperty(p, pocket); if (row) rows.push(row); }
    if (data.length < PAGE) break;
  }
  return { count: count || rows.length, rows };
}

/* ---------- 1b. the pocket off Zillow: the builders' exits and the teardowns that sold (§1A–1C, §6) ---------- */

/**
 * scanPocketZillow({ lat, lng, radiusMiles, apifyToken, now, deps }) → { newBuilds, teardowns, suggest }
 *
 * Two sold searches plus one detail batch: the new builds that sold nearby
 * (the builders' exits, with their lots, sale history, description and
 * listing agent) and the older houses that sold in the same box (what
 * builders paid for the lot). Every filter is re-applied in code: Zillow
 * ignores keys it doesn't know. The comps cache makes a second look free
 * for a day.
 */
export async function scanPocketZillow({ lat, lng, radiusMiles = 1, apifyToken, now = Date.now(), deps = {} }) {
  const year = new Date(now).getFullYear();
  const search = deps.searchRows || searchRows;
  const facts = deps.fetchZillowFacts || fetchZillowFacts;
  const rowsOf = async (url, what) => (await search(url, SEARCH_LIMIT, apifyToken, what)).map(normalizeRow).filter((r) => r.price > 0);
  const [nb, old] = await Promise.all([
    rowsOf(soldSearchUrl({ lat, lng, radiusMiles, monthsBack: 36, builtMin: year - NEW_BUILD_YEARS, priceMin: 1000000 }), "Zillow new-build lookup"),
    rowsOf(soldSearchUrl({ lat, lng, radiusMiles, monthsBack: 24, builtMax: TEARDOWN_YEAR_MAX }), "Zillow teardown lookup"),
  ]);
  // Two detail batches, not one: the lookup takes a capped list, and with the
  // new builds first the older houses fell off the end (Clyde Hill, 2026-11-23:
  // 40 new builds, 0 teardowns).
  // The lookup takes MAX_FACT_LOOKUPS addresses a call (25): a 75-row search
  // goes in three calls, not one with two-thirds dropped (Clyde Hill, second
  // scan: 22 new builds seen of 42).
  const chunked = async (rows) => {
    const out = new Map();
    const addrs = rows.map((r) => r.address);
    for (let i = 0; i < addrs.length; i += MAX_FACT_LOOKUPS) {
      const part = await facts(addrs.slice(i, i + MAX_FACT_LOOKUPS), apifyToken).catch(() => new Map());
      for (const [k, v] of part) out.set(k, v);
    }
    return out;
  };
  const [detailNew, detailOld] = await Promise.all([chunked(nb), chunked(old)]);
  const detail = new Map([...detailNew, ...detailOld]);
  const factsFor = (r) => detail.get(streetKey(r.address)) || null;
  const newBuilds = mergeFacts(nb, detail).filter((r) => (r.yearBuilt || 0) >= year - NEW_BUILD_YEARS && r.price >= 1000000)
    .map((r) => ({ address: r.address, price: r.price, saleDate: r.saleDate, lotSqft: r.lotSqft || 0, sqft: r.sqft || 0, yearBuilt: r.yearBuilt || 0, facts: factsFor(r) }));
  const teardowns = mergeFacts(old, detail).filter((r) => r.yearBuilt > 0 && r.yearBuilt <= TEARDOWN_YEAR_MAX)
    .map((r) => ({ address: r.address, price: r.price, saleDate: r.saleDate, lotSqft: r.lotSqft || 0, sqft: r.sqft || 0, yearBuilt: r.yearBuilt }));
  const suggest = suggestPocket({ newBuilds, teardowns });
  const sample = newBuilds.find((b) => b.facts)?.facts || null;
  const debug = { newRows: nb.length, oldRows: old.length, oldWithYear: mergeFacts(old, detail).filter((r) => r.yearBuilt > 0).length, newBuilds: newBuilds.length, teardowns: teardowns.length,
    shape: sample?.shape || null, agentKeys: sample ? Object.keys(sample.agent || {}) : null, agentFields: sample?.agent?.fields || null, salesSeen: sample ? (sample.sales || []).length : null };
  return { newBuilds, teardowns: teardowns.filter((t) => !suggest.lotSqftMin || t.lotSqft >= suggest.lotSqftMin), suggest, debug };
}

/* ---------- 2. the cell numbers ---------- */

/** traceOwner({ row, apiKey, fetchFn }) → { phones, pick, why, hit, credits } — one instant lookup, the owner's own top number (shared/lot-finder.js ownerPhone). */
export async function traceOwner({ row, apiKey, fetchFn = fetch, dncOk = false }) {
  const r = await fetchFn(TRACE_URL, {
    method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json", "User-Agent": "shep-flips-lot-finder" },
    body: JSON.stringify(traceLookupBody(row)), signal: AbortSignal.timeout(30000),
  });
  if (r.status === 402) throw Object.assign(new Error("skip trace: out of credits"), { credits: true });
  if (!r.ok) throw new Error(`skip trace failed (${r.status})`);
  const j = await r.json();
  const result = Array.isArray(j) ? j[0] || {} : j || {};
  const own = ownerPhone(result, row.doc || {}, { dncOk });
  return { phones: own.phones, pick: own.pick, why: own.why, hit: result.hit === true, credits: Number(result.credits_deducted) || 0 };
}

/* ---------- 2b. the batch trace (tracerfy-batch.js; Matt, 2026-11-29) ---------- */

const TRACE_CHUNK = 2000;
const DNC_CHUNK = 1000;
export const BATCH_WAIT_MS = 12 * 60000;
const BATCH_POLL_MS = 25000;
const LOST_QUEUE_MS = 6 * 3600000;
const ten = (n) => String(n || "").replace(/\D/g, "").slice(-10);

/**
 * traceBatch({ store, locationId, rows, apiKey, fetchFn, deps, now, out }) → void
 *
 * The owners in `rows` go to Tracerfy's batch trace (persons "normal",
 * trusts and LLCs "advanced") and wait as `tracing`; every finished queue —
 * this run's or an earlier one's — is read back by address, the owner's own
 * top number kept as a candidate (`dnc_check`, batchPick); candidates go to
 * the DNC scrub, and a clean cell makes the owner `traced`, ready for import.
 * Whatever isn't back within BATCH_WAIT_MS stays where it is for the next run.
 */
export async function traceBatch({ store, locationId, rows = [], apiKey, fetchFn = fetch, deps = {}, now = Date.now(), out, dncOk = false }) {
  const tb = deps.tracerfy || { submitTrace, queueStates, queueRows, submitDnc, dncResult };
  const wait = deps.batchWaitMs ?? BATCH_WAIT_MS;
  const pollMs = deps.batchPollMs ?? BATCH_POLL_MS;
  const nap = deps.sleep || sleep;
  const deadline = Date.now() + wait;
  out.traced.submitted = out.traced.submitted || 0;

  // Submit the new ones, persons and entities apart.
  const groups = { normal: [], advanced: [] };
  for (const row of rows) { const b = batchRow(row); groups[b.traceType].push({ row, data: b.data }); }
  for (const [traceType, list] of Object.entries(groups)) {
    for (let i = 0; i < list.length; i += TRACE_CHUNK) {
      const part = list.slice(i, i + TRACE_CHUNK);
      try {
        const q = await tb.submitTrace({ rows: part.map((x) => x.data), traceType, apiKey, fetchFn });
        out.traced.submitted += part.length;
        for (const x of part) {
          await store.setLotOwner(locationId, x.row.ownerKey, { status: "tracing",
            doc: { ...x.row.doc, trace: { queueId: q.queueId, type: traceType, at: iso(now), key: batchKey(x.data.address, x.data.city) } } });
        }
      } catch (e) {
        out.rows.push({ error: `batch trace (${traceType}): ${String(e?.message || e).slice(0, 120)}` });
        if (e?.credits) out.traced.stopped = "out of credits";
        break;
      }
    }
  }

  // Read back every finished queue.
  for (;;) {
    const tracing = await store.listLotOwners(locationId, { status: "tracing", limit: 20000 });
    const ids = [...new Set(tracing.map((r) => Number(r.doc?.trace?.queueId)).filter(Boolean))];
    if (!ids.length) break;
    const states = await tb.queueStates({ apiKey, fetchFn }).catch(() => new Map());
    // A queue missing from the list (older than its pages) is read directly once it is 6 hours old.
    const lost = (id) => !states.get(id) && tracing.some((r) => Number(r.doc?.trace?.queueId) === id && now - Date.parse(r.doc.trace.at || 0) > LOST_QUEUE_MS);
    const done = ids.filter((id) => (states.get(id) && !states.get(id).pending) || lost(id));
    for (const id of done) {
      let items;
      try { items = await tb.queueRows({ queueId: id, apiKey, fetchFn }); } catch (e) { out.rows.push({ error: `batch results ${id}: ${String(e?.message || e).slice(0, 120)}` }); continue; }
      const byKey = new Map();
      for (const it of items) { const k = batchKey(it.address, it.city); if (!byKey.has(k)) byKey.set(k, it); }
      out.traced.credits += states.get(id)?.credits || 0;
      for (const row of tracing.filter((r) => Number(r.doc?.trace?.queueId) === id)) {
        const item = byKey.get(row.doc.trace.key) || null;
        const p = batchPick(item, row.doc);
        out.traced.looked++;
        if (item) out.traced.hits++;
        await store.setLotOwner(locationId, row.ownerKey, p.pick
          ? { status: "dnc_check", doc: { ...row.doc, candidate: p.pick, ownerPhones: p.phones, tracedAt: iso(now) } }
          : { status: "no_phone", doc: { ...row.doc, ownerPhones: p.phones, tracedAt: iso(now), whyNoPhone: p.why } });
      }
    }
    if (done.length === ids.length || Date.now() >= deadline) break;
    await nap(pollMs);
  }

  // The candidates to the DNC scrub, once each.
  const waiting = await store.listLotOwners(locationId, { status: "dnc_check", limit: 20000 });
  const unsent = waiting.filter((r) => r.doc?.candidate && !r.doc?.dnc?.queueId);
  for (let i = 0; i < unsent.length; i += DNC_CHUNK) {
    const part = unsent.slice(i, i + DNC_CHUNK);
    try {
      const q = await tb.submitDnc({ phones: [...new Set(part.map((r) => ten(r.doc.candidate)))], apiKey, fetchFn });
      for (const r of part) await store.setLotOwner(locationId, r.ownerKey, { doc: { ...r.doc, dnc: { queueId: q.queueId, at: iso(now) } } });
    } catch (e) {
      out.rows.push({ error: `DNC scrub: ${String(e?.message || e).slice(0, 120)}` });
      break;
    }
  }

  // Read back every finished scrub: a clean cell is the one we text.
  for (;;) {
    const checking = (await store.listLotOwners(locationId, { status: "dnc_check", limit: 20000 })).filter((r) => r.doc?.dnc?.queueId);
    const ids = [...new Set(checking.map((r) => Number(r.doc.dnc.queueId)))];
    if (!ids.length) break;
    let finished = 0;
    for (const id of ids) {
      let res;
      try { res = await tb.dncResult({ queueId: id, apiKey, fetchFn }); } catch (e) { out.rows.push({ error: `DNC results ${id}: ${String(e?.message || e).slice(0, 120)}` }); continue; }
      if (res.pending) continue;
      finished++;
      out.traced.credits += res.credits || 0;
      for (const row of checking.filter((r) => Number(r.doc.dnc.queueId) === id)) {
        const v = res.byPhone.get(ten(row.doc.candidate));
        // On the list but not a litigator: textable once Matt switched textDncCells on.
        const listedOk = Boolean(dncOk && v && v.dnc && !v.litigator);
        if (v?.clean || listedOk) {
          out.traced.reachable++;
          await store.setLotOwner(locationId, row.ownerKey, { status: "traced",
            doc: { ...row.doc, phones: [{ number: row.doc.candidate, type: "mobile", dnc: listedOk, litigator: false, rank: 1 }], whyNoPhone: "" } });
        } else {
          await store.setLotOwner(locationId, row.ownerKey, { status: "no_phone",
            doc: { ...row.doc, phones: [], whyNoPhone: !v ? "the DNC scrub didn't return the number" : v.litigator ? "a litigator" : "the owner's cell is on a do-not-call list" } });
        }
      }
    }
    if (finished === ids.length || Date.now() >= deadline) break;
    await nap(pollMs);
  }
}

/* ---------- the day ---------- */

/**
 * runLotFinder({ client, locationId, saved, store, sendsEnabled, deps, now, dryRun }) → summary
 *
 * deps: { fetch, getContact, findDuplicateContact, createContact, addContactTags } — the
 * two APIs and GHL, injectable for tests.
 */
/**
 * answeredOwners({ store, locationId, now, days, limit }) → { owners: [{ contactId, name, street, at, replies, call, said }], more }
 *
 * The Luxury page's "Owners who answered": every homeowner the lot finder
 * texted who answered in the last `days`, with no luxury-lot offer from Matt
 * yet (shared/lot-finder.js hasLotOffer), newest answer first. One event read
 * for the window, then one offer read and one profile read per person shown,
 * and their pass events when an offer of theirs is passed, a few people at a
 * time (ANSWERED_READS_AT_ONCE; one by one took 3.9 s). `said` is the gist
 * off the offers already read (ownerSaid), never their words. `more`: how
 * many answered past the `limit` shown, not read further, so an upper bound
 * (one of them may have a lot offer since).
 *
 * `leads` (2026-12-14): the ones worth a number (shared/seller-leads.js), over
 * LEAD_DAYS, each with Matt's stage, number, day and note. They and anyone he
 * has put a stage on leave `owners`. A lot offer of his reads as "offered"
 * until he says otherwise; an owner who has opted out is dropped.
 */
export async function answeredOwners({ store = defaultStore, locationId, now = Date.now(), days = 60, limit = 50 } = {}) {
  const since = iso(now - days * 86400000);
  const all = (await store.listContactEventsSince(locationId, iso(now - LEAD_DAYS * 86400000), { types: [LOT_OWNER_EVENTS.replied, SELLER_MARKED], limit: 5000 }).catch(() => [])) || [];
  const events = all.filter((e) => e.type === LOT_OWNER_EVENTS.replied && String(e.at) >= since);
  const { leads: found, marked } = foldSellers(all);
  const onBoard = new Set([...marked, ...found.map((l) => l.contactId)]);
  const leads = [];
  for (let k = 0; k < found.length; k += ANSWERED_READS_AT_ONCE) {
    leads.push(...(await Promise.all(found.slice(k, k + ANSWERED_READS_AT_ONCE).map((l) => leadRow({ store, locationId, lead: l })))).filter(Boolean));
  }
  // The newest answer that said something, for the strip's gist.
  const readOf = new Map();
  for (const e of [...events].sort((a, b) => String(a.at).localeCompare(String(b.at)))) if (SELLER_READS[e.data?.read]) readOf.set(e.contactId, e.data.read);
  const out = [];
  const people = repliesByOwner(events).filter((p) => !onBoard.has(p.contactId));
  const readOne = async (r) => {
    const [offers, profile] = await Promise.all([
      store.listOffers(locationId, { contactId: r.contactId, limit: 10, lean: true }).catch(() => []),
      store.getContactProfile?.(locationId, r.contactId).catch(() => null),
    ]);
    // Who wrote a pass (Matt, or the conversation): read only when there is one.
    const passes = (offers || []).some((o) => ["passed", "we_passed"].includes(o?.status))
      ? await store.listContactEvents(locationId, r.contactId, { types: ["offer_passed", "offer_we_passed"], limit: 50 }).catch(() => [])
      : [];
    if (hasLotOffer(offers, { events: passes })) return null;
    return { ...r, name: String(profile?.name || "").trim(), said: ownerSaid(offers, { call: r.call, at: r.at }) || (readOf.has(r.contactId) ? { kind: readOf.get(r.contactId) } : null) };
  };
  // Never more at once than the list still has room for, so nobody past the
  // cap is read and `more` counts exactly the people not read.
  let i = 0;
  while (i < people.length && out.length < limit) {
    const batch = people.slice(i, i + Math.min(ANSWERED_READS_AT_ONCE, limit - out.length));
    for (const row of await Promise.all(batch.map(readOne))) if (row) out.push(row);
    i += batch.length;
  }
  return { owners: out, more: people.length - i, leads };
}

const LEAD_DAYS = 365;

// One lead with their name and what Matt has already offered; null once they opted out.
async function leadRow({ store, locationId, lead }) {
  const [offers, profile, outs] = await Promise.all([
    store.listOffers(locationId, { contactId: lead.contactId, limit: 10, lean: true }).catch(() => []),
    store.getContactProfile?.(locationId, lead.contactId).catch(() => null),
    store.listContactEvents(locationId, lead.contactId, { types: ["unsubscribed"], limit: 1 }).catch(() => []),
  ]);
  if ((outs || []).length) return null;
  const offer = (offers || []).filter((o) => hasLotOffer([o]) && Number(o.cashAmount) > 0)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
  // Their offer, off every offer on the contact (the Luxury page's own list
  // leaves some out), so the row links it instead of offering to write a second.
  const link = linkedOffer(offers || []);
  return { ...lead, name: String(profile?.name || "").trim(),
    offer: link ? { id: link.id, contactId: lead.contactId, address: link.address || "", status: link.status || "", cashAmount: Number(link.cashAmount) || 0,
      statusAt: link.statusAt || "", createdAt: link.createdAt || "" } : null,
    stage: offer && lead.stage === "new" ? "offered" : lead.stage, price: lead.price ?? (offer ? Number(offer.cashAmount) : null),
    // The day our number went to them: the save that carried it, else the written offer's.
    priceAt: lead.priceAt || (lead.price == null && offer ? String(offer.statusAt || offer.createdAt || "") : "") };
}

/**
 * markSeller({ store, locationId, contactId, patch, street, now }) → { ok, mark } | { ok: false, error }
 *
 * Matt's edit on one seller lead, laid over his last one and written as a
 * timeline event, so the history of stages and numbers is kept. Sends nothing.
 */
export async function markSeller({ store = defaultStore, locationId, contactId, patch = {}, street = "", now = Date.now() }) {
  const prev = lastMark(await store.listContactEvents(locationId, contactId, { types: [SELLER_MARKED], limit: 20 }));
  const r = sellerMark(patch, prev);
  if (!r.ok) return r;
  // Every save is its own row: no dedupe key, or a stage set twice would be dropped.
  const saved = await recordEvent({ store, locationId, contactId, party: LOT_OWNER_PARTY, type: SELLER_MARKED, at: iso(now), dedupeKey: null,
    address: String(street || "").trim().slice(0, 120), source: "operator", ref: "luxury-sellers", data: r.mark });
  answeredCache.delete(locationId);
  if (!saved.inserted) throw new Error("that didn't save, try again");
  return r;
}

/**
 * addSeller({ client, store, locationId, saved, body, deps, now }) →
 *   { ok, contactId, name, matched, mark } | { ok: false, error, status }
 *
 * A seller Matt adds by hand. The list is keyed by GHL contact, so this finds
 * theirs (the one he picked, else by phone) or makes one, then writes his
 * mark. `matched`: the phone was already in GHL, under `name`. Their contact
 * is tagged lot-owner so a text from them is read as a homeowner's, unless
 * they are already tagged an agent, a buyer or a gatekeeper. Someone already
 * on the list is refused, never overwritten. Sends nothing.
 */
export async function addSeller({ client, store = defaultStore, locationId, saved = {}, body = {}, deps = {}, now = Date.now() }) {
  const r = sellerEntry(body);
  if (!r.ok) return { ...r, status: 400 };
  const { entry } = r;
  const matched = !entry.contactId && entry.phone
    ? (await (deps.findDuplicateContact || ((args) => findDuplicateContact(client, locationId, args)))({ phone: entry.phone }))?.id || "" : "";
  let contactId = entry.contactId || matched;
  let name = entry.name;
  if (contactId) {
    const contact = await (deps.getContact || ((id) => getContact(client, id)))(contactId);
    name = contactName(contact) || name;
    const events = await store.listContactEvents(locationId, contactId, { types: [SELLER_REPLIED, SELLER_MARKED, "unsubscribed"], limit: 200 });
    const who = name || "That contact";
    if (events.some((e) => e.type === "unsubscribed")) return { ok: false, status: 409, error: `${who} opted out, so they can't go on this list` };
    const on = foldSellers(events.map((e) => ({ ...e, contactId }))).leads[0];
    if (on) return { ok: false, status: 409, error: `${who} is already on the list, under ${SELLER_STAGES.find((s) => s.key === on.stage)?.label}. Nothing was changed` };
    const routing = conversationConfig(saved).routing || {};
    const placed = matchTagPatterns(contact?.tags || [], [...(routing.agentTags || []), ...(routing.investorTags || []), ...GATEKEEPER_TAG_PATTERNS, ...LOT_OWNER_TAG_PATTERNS]);
    if (!placed.length) await (deps.addContactTags || ((id, tags) => addContactTags(client, id, tags)))(contactId, [LOT_OWNER_TAG]);
  } else {
    // Tagged as it is made, so a failed second call can't leave one untagged.
    contactId = await (deps.createContact || ((b) => createContact(client, locationId, b)))({
      firstName: entry.firstName || "Owner", ...(entry.lastName ? { lastName: entry.lastName } : {}), ...(entry.phone ? { phone: entry.phone } : {}),
      ...(entry.address ? { address1: entry.address.split(",")[0].trim() } : {}), tags: [LOT_OWNER_TAG], source: "luxury-sellers" });
    if (!contactId) throw new Error("GHL didn't return the new contact, try again");
  }
  await ensureProfile({ store, locationId, contactId, party: LOT_OWNER_PARTY, name: name || null, phone: entry.phone || null });
  const saving = await markSeller({ store, locationId, contactId, patch: entry.patch, street: entry.address, now });
  return saving.ok ? { ok: true, contactId, name, matched: Boolean(matched), mark: saving.mark } : { ...saving, status: 400 };
}

const ANSWERED_READS_AT_ONCE = 6;
const ANSWERED_TTL_MS = 3 * 60000;
const answeredCache = new Map();   // locationId → { at, promise }

/**
 * cachedAnsweredOwners({ store, locationId, now, fresh }) → answeredOwners'
 * result, kept a few minutes per location (review 2026-12-10). The shell
 * reads it on every app load for the Luxury pill's count; this keeps that
 * from redoing the read each time (heavy reads were the 12-01 outage).
 * Loads at once share one read. `fresh` (Matt coming into Luxury, where the
 * strip is) reads anew and refreshes the copy. A failed read isn't kept.
 */
export function cachedAnsweredOwners({ store = defaultStore, locationId, now = Date.now(), fresh = false } = {}) {
  const hit = answeredCache.get(locationId);
  if (hit && !fresh && now - hit.at < ANSWERED_TTL_MS) return hit.promise;
  const entry = { at: now, promise: answeredOwners({ store, locationId, now }) };
  answeredCache.set(locationId, entry);
  entry.promise.catch(() => { if (answeredCache.get(locationId) === entry) answeredCache.delete(locationId); });
  return entry.promise;
}
/** For tests. */
export const _resetAnsweredCache = () => answeredCache.clear();

/** ownersWhoAnswered(opts) → the rows of answeredOwners alone. */
export async function ownersWhoAnswered(opts = {}) {
  return (await answeredOwners(opts)).owners;
}

export async function runLotFinder({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now(), dryRun = null, rescan = false }) {
  const f = normalizeLotFinder(saved?.lotFinder);
  dryRun = dryRun ?? f.dryRun;
  // Builders first (Matt, 2026-12-01): the builders who buy here are read and
  // imported as before; no owner is pulled, traced, imported or texted.
  const buildersOnly = ownersPaused(f);
  const OWNERS_PAUSED = "owners paused: builders first";
  const fetchFn = deps.fetch || fetch;
  const out = { dryRun, focus: f.focus, pockets: [], traced: { looked: 0, hits: 0, reachable: 0, would: 0, credits: 0, stopped: "" },
    imported: { created: 0, updated: 0, would: 0, skipped: 0, dry: dryRun || !OUTREACH_IMPORTS_ENABLED() }, texts: { drafted: 0, scheduled: 0, would: 0, skipped: 0 }, rows: [] };
  const propertyKey = propertyKeyOf(saved);
  const traceKey = traceKeyOf(saved);
  const day = pacificDay(now);
  const cur = (await store.getJobCursor?.(locationId, `${CURSOR_NAME}Pulls`).catch(() => null))?.doc || {};
  const pulls = { ...(cur.pulls || {}) };
  const tracesToday = cur.traces?.day === day ? Number(cur.traces.n) || 0 : 0;

  // 1. The parcels, once a week per pocket. A dry run only counts.
  const countyDue = [];
  for (const p of f.pockets) {
    const line = { id: p.id, ready: pocketReady(p), parcels: null, pulled: false, skipped: "", source: f.parcelSource };
    out.pockets.push(line);
    if (!p.enabled) { line.skipped = "off"; continue; }
    if (!p.lat || !p.lng) { line.skipped = "no center yet"; continue; }
    if (buildersOnly) { line.skipped = OWNERS_PAUSED; continue; }
    const due = !pulls[p.id] || now - Date.parse(pulls[p.id]) > PULL_EVERY_MS;
    if (f.parcelSource === "county") {
      if (!dryRun && !due) { line.skipped = `pulled ${Math.floor((now - Date.parse(pulls[p.id])) / 86400000)} days ago`; continue; }
      countyDue.push(p);
      continue;
    }
    if (!propertyKey) { line.skipped = "no property-data key (Settings → Connections)"; continue; }
    try {
      if (dryRun) { line.parcels = (await pullPocket({ pocket: p, apiKey: propertyKey, fetchFn, countOnly: true })).count; continue; }
      if (!due) { line.skipped = `pulled ${Math.floor((now - Date.parse(pulls[p.id])) / 86400000)} days ago`; continue; }
      const { count, rows } = await pullPocket({ pocket: p, apiKey: propertyKey, fetchFn });
      const up = await store.upsertLotOwners(locationId, rows);
      line.parcels = count; line.pulled = true; line.created = up.created; line.updated = up.updated;
      pulls[p.id] = iso(now);
    } catch (e) { line.error = String(e?.message || e).slice(0, 160); }
  }

  // 1a. The county's parcels (shared/county-parcels.js), every due pocket in
  // one read of the files. An owner already in the lot finder — found by the
  // property-data API, or by an overlapping pocket — is left alone, so nobody
  // is traced or texted twice. A dry run reads (it's free) and writes nothing.
  // A few pockets a run, the longest waiting first (never read, then oldest):
  // one run reading every pocket is what took the broker down on 2026-11-30,
  // and it would have put thousands of first texts on one number in a day.
  const lineOf = (id) => out.pockets.find((x) => x.id === id);
  countyDue.sort((a, b) => (Date.parse(pulls[a.id] || 0) || 0) - (Date.parse(pulls[b.id] || 0) || 0));
  for (const p of countyDue.splice(f.countyPocketsPerRun)) lineOf(p.id).skipped = `waiting its turn (${f.countyPocketsPerRun} pocket${f.countyPocketsPerRun === 1 ? "" : "s"} a run)`;
  if (countyDue.length) {
    try {
      const res = await (deps.pullCountyPockets || pullCountyPocketsIsolated)({ pockets: countyDue, now });
      const have = new Set((await store.listLotOwners(locationId, { limit: 100000 })).map((r) => ownerStreetKey(r.doc?.house?.street)).filter(Boolean));
      for (const l of res.lines) {
        const line = lineOf(l.id);
        line.parcels = l.owners;
        line.why = l.why;
        if (!l.inKing) { line.skipped = "outside King County: no free parcel source there yet"; continue; }
        const fresh = [];
        for (const row of res.rows.filter((r) => r.pocketId === l.id)) {
          const k = ownerStreetKey(row.doc?.house?.street);
          if (!k || have.has(k)) continue;
          have.add(k);
          fresh.push(row);
        }
        line.alreadyHave = l.owners - fresh.length;
        if (dryRun) { line.would = fresh.length; continue; }
        const up = await store.upsertLotOwners(locationId, fresh);
        line.pulled = true; line.created = up.created; line.updated = up.updated;
        pulls[l.id] = iso(now);
      }
    } catch (e) {
      const msg = `county parcels: ${String(e?.message || e).slice(0, 140)}`;
      for (const p of countyDue) lineOf(p.id).error = msg;
    }
  }

  const byPocket = new Map(f.pockets.map((p) => [p.id, p]));

  // 1b. The builders who buy here, off the new builds that sold (weekly, with
  // the parcels). Dry: nothing bought.
  const apifyToken = String(saved?.apifyToken || "").trim();
  const scans = { ...(cur.scans || {}) };
  // The sold teardowns each scan reads, kept for the lot analyzer's suggested
  // comps (routes/lot-finder.js GET /teardowns). `scans` stays the scan time.
  const teardowns = { ...(cur.teardowns || {}) };
  let scanFailed = false;
  for (const p of f.pockets) {
    const line = out.pockets.find((x) => x.id === p.id);
    if (!p.enabled || !p.lat || !p.lng || dryRun) continue;
    if (!apifyToken) { line.builders = "no Apify token"; continue; }
    if (!rescan && scans[p.id] && now - Date.parse(scans[p.id]) <= PULL_EVERY_MS) continue;
    try {
      const scan = await (deps.scanPocketZillow || scanPocketZillow)({ lat: p.lat, lng: p.lng, radiusMiles: p.radiusMiles, apifyToken, now, deps });
      const rows = scan.newBuilds.map((b) => builderFromNewBuild({ row: b, facts: b.facts, pocket: p, now })).filter(Boolean);
      const up = await store.upsertLotBuilders(locationId, rows);
      line.builders = rows.length; line.buildersCreated = up.created;
      scans[p.id] = iso(now);
      teardowns[p.id] = { at: iso(now), rows: (scan.teardowns || []).slice(0, 60)
        .map((t) => ({ address: t.address, price: t.price, saleDate: t.saleDate, lotSqft: t.lotSqft || 0, sqft: t.sqft || 0, yearBuilt: t.yearBuilt || 0 })) };
    } catch (e) {
      // Apify's own reason beside our status (2026-12-10 audit CG-4): a usage
      // limit and a rejected key both read "Apify 403" otherwise. Kept as an
      // app error once a run, where the strip and #machine read them.
      const said = providerSaid(e?.detail);
      const why = `${String(e?.message || e).slice(0, 120)}${said ? ` — Apify said: ${said}` : ""}`;
      line.builders = `scan failed: ${scrubMessage(why)}`;
      if (!scanFailed) { scanFailed = true; await recordError(store, { locationId, area: "lot-finder", err: why, context: { stage: "builder-scan" } }); }
    }
  }

  // 1b2. The builders who bought here, off the county's deeds (shared/
  // county-builders.js; 2026-12-03): the lot buy, a year or two before the
  // Zillow scan can see the finished house. Weekly per pocket, free, behind
  // `countyBuilders` (off by default). Discovery only: a row is a builder to
  // look up, and only the steps below (and their own switches) ever import.
  // A house a Zillow row already has stays the Zillow row's.
  out.countyBuilders = { on: f.countyBuilders, found: 0, created: 0, skipped: 0, would: 0 };
  const countyScans = (cur.countyScans = { ...(cur.countyScans || {}) });
  if (f.countyBuilders) {
    const have = new Set((await store.listLotBuilders(locationId, { limit: 20000 })).filter((r) => !String(r.builderKey).startsWith("kc:")).map((r) => countyStreet(r.doc?.address)).filter(Boolean));
    for (const p of f.pockets) {
      const line = out.pockets.find((x) => x.id === p.id);
      if (!p.enabled || !p.lat || !p.lng) continue;
      if (!dryRun && !rescan && countyScans[p.id] && now - Date.parse(countyScans[p.id]) <= PULL_EVERY_MS) continue;
      try {
        const scan = await (deps.scanPocketCounty || scanPocketCounty)({ pocket: p, now, fetchFn });
        const rows = scan.rows.filter((r) => !have.has(countyStreet(r.doc.address)));
        out.countyBuilders.found += rows.length;
        out.countyBuilders.skipped += scan.rows.length - rows.length;
        line.countyBuilders = rows.length;
        if (dryRun) { out.countyBuilders.would += rows.length; continue; }
        const up = await store.upsertLotBuilders(locationId, rows);
        out.countyBuilders.created += up.created || 0;
        countyScans[p.id] = iso(now);
      } catch (e) { line.countyBuilders = `county scan failed: ${String(e?.message || e).slice(0, 120)}`; }
    }
  }

  // 1c. The builder's own contact (builder-contacts.js; Matt, 2026-11-23: "we
  // want the builder who bought it, not the agent who helped them"): by name
  // in the contractor registry, by the entity on the county's sale record, or
  // the person behind a one-off LLC through the skip trace. Never the agent.
  out.builderLookups = { looked: 0, found: 0, traced: 0, credits: 0 };
  let traceRoom = f.traceDailyCap > 0 ? Math.max(0, f.traceDailyCap - tracesToday) : Infinity;
  if (!dryRun) {
    const resolve = deps.resolveBuilderContact || resolveBuilderContact;
    // New rows first; then, once each, a row looked up before the permit step
    // existed that still has no number (2026-12-03): the permit's contractor
    // may have it. A second look never spends: no skip trace.
    const listed = (await store.listLotBuilders(locationId, { limit: 20000 })).filter((r) => byPocket.get(r.pocketId)?.enabled && r.doc?.reach !== "agent");
    const fresh = listed.filter((r) => !r.doc?.builderContact);
    const again = listed.filter((r) => r.doc?.builderContact && !r.doc.builderContact.phone && !r.doc.permitCheckedAt && r.status !== "imported");
    const pending = [...fresh, ...again].slice(0, BUILDER_LOOKUPS_PER_RUN);
    out.builderLookups.again = 0;
    for (const row of pending) {
      try {
        const second = Boolean(row.doc?.builderContact);
        if (second) out.builderLookups.again++;
        const c = await resolve({ address: row.doc.address, builderName: row.doc.builder || "", traceKey, allowTrace: !second && Boolean(traceKey) && traceRoom > 0, fetchFn });
        out.builderLookups.looked++;
        if (c?.credits) { out.builderLookups.credits += c.credits; out.builderLookups.traced++; traceRoom--; }
        const contact = c || { entity: "", phone: "", principal: "", source: "none" };
        if (contact.phone) out.builderLookups.found++;
        // The county's record of the builder's own sale is the exit worth naming.
        const exitFix = c?.exit?.price > 0 && c.exit.price !== row.doc.exitPrice ? { builderExit: c.exit } : {};
        // A second look that finds nothing keeps what the first one had.
        const keep = second && !contact.phone ? row.doc.builderContact : contact;
        await store.setLotBuilder(locationId, row.builderKey, { status: keep.phone ? "new" : row.status === "imported" ? row.status : "no_phone", doc: { ...row.doc, builderContact: keep, ...exitFix, reach: keep.phone ? "builder" : "none", permitCheckedAt: iso(now) } });
        await sleep(200);
      } catch (e) { out.rows.push({ builderKey: row.builderKey, error: `builder lookup: ${String(e?.message || e).slice(0, 120)}` }); }
    }
  }

  // 2. The cell numbers, up to the day's cap. Never on a dry run (it's money).
  const all = await store.listLotOwners(locationId, { limit: 20000 });
  const fresh = all.filter((r) => byPocket.get(r.pocketId)?.enabled);
  // 0 = no cap (Matt, 2026-11-23: "no cap pls"; the outreach cap works the same way).
  // What the builder lookups traced above came out of the same day's cap.
  const room = f.traceDailyCap > 0 ? Math.max(0, traceRoom) : Infinity;
  // Every trace today, builders' and owners', is on the cursor's count
  // (2026-12-05: with no owner trace the builders' were left off it, so a
  // second run the same day started the cap again).
  const tracedBefore = tracesToday + out.builderLookups.traced;
  const toTrace = buildersOnly ? [] : pickToTrace(fresh, { cap: room });
  if (buildersOnly) out.traced.stopped = OWNERS_PAUSED;
  else if (dryRun) out.traced.would = toTrace.length;
  else if (!traceKey) out.traced.stopped = toTrace.length ? "no skip-trace key (TRACERFY_API_KEY)" : "";
  else if (f.traceVia === "batch") {
    // Tracerfy's batch trace and DNC scrub (traceBatch above): ~4 credits an owner, the owner's own record.
    await traceBatch({ store, locationId, rows: toTrace, apiKey: traceKey, fetchFn, deps, now, out, dncOk: f.textDncCells });
    await store.setJobCursor?.(locationId, `${CURSOR_NAME}Pulls`, { at: iso(now), doc: { ...cur, pulls, scans, teardowns, traces: { day, n: tracedBefore + (out.traced.submitted || 0) } } }).catch(() => {});
  } else {
    let n = tracedBefore;
    for (const row of toTrace) {
      try {
        const t = await traceOwner({ row, apiKey: traceKey, fetchFn, dncOk: f.textDncCells });
        out.traced.looked++; n++;
        out.traced.credits += t.credits;
        if (t.hit) out.traced.hits++;
        if (t.pick) out.traced.reachable++;
        // Only the owner's own top number is kept as textable (ownerPhone): the
        // import texts `reachable(phones)[0]`, so `phones` holds that one cell, or none.
        const picked = t.pick ? t.phones.filter((p) => p.number === t.pick) : [];
        await store.setLotOwner(locationId, row.ownerKey, { status: t.pick ? "traced" : "no_phone",
          doc: { ...row.doc, phones: picked, ownerPhones: t.phones, tracedAt: iso(now), traceCredits: t.credits, whyNoPhone: t.pick ? "" : t.why || "no match" } });
        await sleep(250);
      } catch (e) {
        out.rows.push({ ownerKey: row.ownerKey, error: `trace: ${String(e?.message || e).slice(0, 120)}` });
        if (e?.credits) { out.traced.stopped = "out of credits"; break; }
      }
    }
    await store.setJobCursor?.(locationId, `${CURSOR_NAME}Pulls`, { at: iso(now), doc: { ...cur, pulls, scans, teardowns, traces: { day, n } } }).catch(() => {});
  }
  if (!dryRun && out.traced.looked === 0 && !out.traced.submitted) await store.setJobCursor?.(locationId, `${CURSOR_NAME}Pulls`, { at: iso(now), doc: { ...cur, pulls, scans, teardowns, traces: { day, n: tracedBefore } } }).catch(() => {});

  // 2b. Owners dropped earlier only because their own cell is on the
  // do-not-call list come back once textDncCells is on (Matt, 2026-12-09). No
  // new trace, no credits: the number is the one already found. A dry run counts.
  if (!buildersOnly && f.textDncCells) {
    const dropped = all.filter((r) => r.status === "no_phone" && byPocket.get(r.pocketId)?.enabled);
    for (const row of dropped) {
      const phones = dncRequalify(row);
      if (!phones) continue;
      if (dryRun) { out.traced.wouldRequalify = (out.traced.wouldRequalify || 0) + 1; continue; }
      await store.setLotOwner(locationId, row.ownerKey, { status: "traced", doc: { ...row.doc, phones, whyNoPhone: "", requalifiedAt: iso(now) } });
      out.traced.requalified = (out.traced.requalified || 0) + 1;
    }
  }

  // 3. Into GHL, the day's reachable owners. Dry unless both gates are open.
  const config = conversationConfig(saved);
  const routing = config.routing || {};
  const theirsAlready = (c) => matchTagPatterns(c?.tags || [], [...(routing.agentTags || []), ...(routing.investorTags || [])])[0] || "";
  // An agent, for the builder import: the routing's agent tags, as the owners
  // above, and the Luxury → Buyers marks (a lot-listing-agent tag, a
  // brokerage email; shared/luxury-buyers.js agentNotBuyer). A buyer already
  // in the book is the builder, so the investor tags don't count here.
  const agentAlready = (c) => {
    const tag = matchTagPatterns(c?.tags || [], routing.agentTags || [])[0];
    return tag ? `tagged "${tag}"` : agentNotBuyer({ tags: c?.tags || [], email: c?.email || "" });
  };
  const findDup = deps.findDuplicateContact || ((args) => findDuplicateContact(client, locationId, args));
  const create = deps.createContact || ((body) => createContact(client, locationId, body));
  const tag = deps.addContactTags || ((id, tags) => addContactTags(client, id, tags));
  const read = deps.getContact || ((id) => getContact(client, id));
  const traced = buildersOnly ? [] : (await store.listLotOwners(locationId, { status: "traced", limit: 5000 })).filter((r) => byPocket.get(r.pocketId)?.enabled && pocketReady(byPocket.get(r.pocketId)));
  const importedToday = all.filter((r) => r.status === "imported" && r.importedAt && pacificDay(Date.parse(r.importedAt)) === day).length;
  for (const row of traced.slice(0, f.dailyNew > 0 ? Math.max(0, f.dailyNew - importedToday) : traced.length)) {
    const pocket = byPocket.get(row.pocketId);
    const phone = reachable(row.doc?.phones || [], { dncOk: f.textDncCells })[0]?.number;
    if (!phone) { await store.setLotOwner(locationId, row.ownerKey, { status: "no_phone" }); continue; }
    if (out.imported.dry) { out.imported.would++; out.rows.push({ ownerKey: row.ownerKey, would: "import" }); continue; }
    try {
      await sleep(150);
      const match = await findDup({ phone });
      const existing = match ? await read(match.id).catch(() => null) : null;
      const taken = theirsAlready(existing);
      if (taken) { out.imported.skipped++; await store.setLotOwner(locationId, row.ownerKey, { status: "skipped", doc: { ...row.doc, why: `already in GHL as an agent or buyer (${taken})` } }); continue; }
      const d = row.doc || {};
      let contactId = match?.id;
      let action = "updated";
      if (!contactId) {
        action = "created";
        contactId = await create({ firstName: d.first || "Owner", lastName: d.last || "", phone, address1: d.house?.street || "", city: d.house?.city || "", state: d.house?.state || "", postalCode: d.house?.zip || "", source: "lot-finder" });
      }
      if (!contactId) throw new Error("no contact id returned");
      const tags = lotOwnerTags(pocket);
      await tag(contactId, tags);
      const at = iso(now);
      await ensureProfile({ store, locationId, contactId, party: LOT_OWNER_PARTY, name: [d.first, d.last].filter(Boolean).join(" ") || null, phone });
      await recordEvents({ store, locationId, contactId, party: LOT_OWNER_PARTY, events: [
        { type: "import", at, address: d.house?.street || "", source: "lot-finder", ref: `lot:${row.ownerKey}`, data: { action, ownerKey: row.ownerKey, pocketId: row.pocketId } },
        ...tags.map((t) => ({ type: "tag_added", at, source: "lot-finder", ref: `lot:${row.ownerKey}`, data: { tag: t } })),
      ] });
      await store.setLotOwner(locationId, row.ownerKey, { status: "imported", contactId, importedAt: at });
      out.imported[action]++;
      out.rows.push({ ownerKey: row.ownerKey, imported: action });
    } catch (e) { out.imported.skipped++; out.rows.push({ ownerKey: row.ownerKey, error: `import: ${String(e?.message || e).slice(0, 120)}` }); }
  }

  // 3a. The listing agents imported as "builders" on the first pass (2026-11-23)
  // are taken back out of the pool: their builder tags come off, a
  // lot-listing-agent tag goes on so the thread is still placed, and the row
  // waits for the builder's own contact. Runs once per row.
  out.agentsRetired = 0;
  if (!dryRun) {
    for (const row of (await store.listLotBuilders(locationId, { status: "imported", limit: 2000 })).filter((r) => r.doc?.reach === "agent" && r.contactId)) {
      const untag = deps.removeContactTags || ((id, tags) => removeContactTags(client, id, tags));
      try {
        await untag(row.contactId, [...AGENT_UNTAG, `lot-pocket-${row.pocketId}`]);
        await tag(row.contactId, ["lot-listing-agent"]);
      } catch (e) { out.rows.push({ builderKey: row.builderKey, error: `agent untag: ${String(e?.message || e).slice(0, 120)}` }); }
      await store.setLotBuilder(locationId, row.builderKey, { status: "new", doc: { ...row.doc, reach: "agent_retired", agentContactId: row.contactId } });
      out.agentsRetired++;
    }
  }

  // 3b. The builders into the buyer book: a buyer who builds, found here, by
  // THEIR OWN number (doc.builderContact), never the listing agent's (Matt,
  // 2026-11-23: "make sure this doesn't happen again for the luxury lane").
  // Tagged for the pocket's city, so a lot deal there picks them
  // (shared/buyer-score.js). Same gate as the owners.
  out.builders = { created: 0, updated: 0, would: 0, skipped: 0, noPhone: 0 };
  for (const row of (await store.listLotBuilders(locationId, { status: "new", limit: 2000 })).filter((r) => byPocket.get(r.pocketId)?.enabled)) {
    const pocket = byPocket.get(row.pocketId);
    const d = row.doc || {};
    const bc = d.builderContact || {};
    const phone = bc.phone || "";
    if (!phone) { out.builders.noPhone++; if (d.builderContact) await store.setLotBuilder(locationId, row.builderKey, { status: "no_phone" }); continue; }
    if (out.imported.dry) { out.builders.would++; continue; }
    try {
      await sleep(150);
      const match = await findDup({ phone });
      // A number GHL already has as an agent is never tagged a builder
      // (2026-12-05): the row is skipped with the reason, as an owner's is.
      const existing = match ? await read(match.id).catch(() => null) : null;
      const agent = existing ? agentAlready(existing) : "";
      if (agent) { out.builders.skipped++; await store.setLotBuilder(locationId, row.builderKey, { status: "skipped", doc: { ...d, why: `already in GHL as an agent (${agent})` } }); continue; }
      const city = String(d.address || "").split(",")[1]?.trim() || "";
      const tags = [...builderTags(pocket), `dispo-source-${bc.source || "county"}`, ...(d.via === "county" ? ["dispo-source-county-deeds"] : []), ...(city ? [`dispo-city-${citySlug(city)}`] : [])];
      let contactId = match?.id;
      let action = "updated";
      if (!contactId) {
        action = "created";
        const [first = "", ...rest] = String(bc.principal || "").split(" ");
        contactId = await create({ firstName: first || (bc.entity || d.builder || "Builder"), lastName: rest.join(" "), phone, companyName: bc.entity || d.builder || "", source: "lot-finder" });
      }
      if (!contactId) throw new Error("no contact id returned");
      await tag(contactId, tags);
      const at = iso(now);
      await ensureProfile({ store, locationId, contactId, party: "investor", name: bc.principal || bc.entity || null, phone });
      await recordEvents({ store, locationId, contactId, party: "investor", events: [
        { type: "import", at, address: d.address || "", source: "lot-finder", ref: `builder:${row.builderKey}`, data: { action, builderKey: row.builderKey, pocketId: row.pocketId, exitPrice: d.builderExit?.price || d.exitPrice, priorLotPrice: d.priorLotPrice, lotSqft: d.lotSqft, builder: bc.entity || d.builder || "", via: bc.source } },
        ...tags.map((t) => ({ type: "tag_added", at, source: "lot-finder", ref: `builder:${row.builderKey}`, data: { tag: t } })),
      ] });
      await store.setLotBuilder(locationId, row.builderKey, { status: "imported", contactId, importedAt: at });
      out.builders[action]++;
    } catch (e) { out.builders.skipped++; out.rows.push({ builderKey: row.builderKey, error: `builder import: ${String(e?.message || e).slice(0, 120)}` }); }
  }

  // 4a. Builders first: no owner text is written, and one already scheduled
  // goes back to a draft wearing the reason (OWNERS_PAUSED_FLAG). The send
  // loop holds the kind between runs too (broker.js heldKindsFor →
  // ownerHoldsFor), so nothing waits for 10am. A dry run only counts.
  out.texts.paused = 0;
  if (buildersOnly) {
    const holds = ownerHolds(f, now);
    const scheduled = await store.listReplyDrafts(locationId, { status: "scheduled", limit: 5000 }).catch(() => []);
    for (const d of scheduled.filter((x) => holds.has(x.outbound?.kind))) {
      out.texts.paused++;
      if (dryRun) continue;
      await store.updateReplyDraft(d.id, heldDraft(d, d.outbound.kind, holds.get(d.outbound.kind), now)).catch((e) => { out.rows.push({ draftId: d.id, error: `pause: ${String(e?.message || e).slice(0, 120)}` }); });
    }
  }

  // 4. The texts, for everyone in GHL.
  const optOutTags = optOutTagsOf(config);
  const schedule = !dryRun && f.autoSend && sendsEnabled && OWNER_SMS_ENABLED() && config.enabled;
  out.texts.refreshed = 0;
  const imported = buildersOnly ? [] : await store.listLotOwners(locationId, { status: "imported", limit: 5000 });

  // 4z. Zillow's Zestimate for the owners whose follow-up is due, when the
  // follow-up may quote it (quoteZestimate). Only an owner with a county land
  // value is asked: without one the guard can't pass, so the lookup would be
  // money for nothing. Kept on the owner for ZESTIMATE_FRESH_DAYS.
  out.zestimates = { asked: 0, found: 0, quoted: 0 };
  if (f.quoteZestimate && !dryRun && imported.length) {
    const token = String(saved?.apifyToken || "").trim();
    const due = [];
    for (const row of imported) {
      const d = row.doc || {};
      if (!row.contactId || !(Number(d.landValue) > 0) || !d.house?.street) continue;
      if (d.zestimateAt && now - Date.parse(d.zestimateAt) < ZESTIMATE_FRESH_DAYS * DAY) continue;
      const events = await store.listContactEvents(locationId, row.contactId, { types: SEQUENCE_EVENT_TYPES, limit: 100 }).catch(() => null);
      if (events && nextOwnerStep({ events, followUpDays: f.followUpDays, now }).step === "follow") due.push(row);
    }
    const addr = (d) => [d.house.street, d.house.city, [d.house.state || "WA", d.house.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    if (due.length && !token) out.zestimates.error = "no Apify token";
    else if (due.length) {
      out.zestimates.asked = due.length;
      const found = await (deps.fetchZestimates || fetchZestimates)(due.map((r) => addr(r.doc)), token)
        .catch((e) => { out.zestimates.error = String(e?.message || e).slice(0, 160); return new Map(); });
      for (const row of due) {
        const z = found.get(streetKey(row.doc.house.street)) || null;
        if (z) out.zestimates.found++;
        // Asked and not found is kept too, so tomorrow doesn't pay for it again.
        row.doc = { ...row.doc, zestimate: z, zestimateAt: iso(now) };
        await store.setLotOwner(locationId, row.ownerKey, { doc: row.doc }).catch(() => {});
      }
    }
  }
  for (const row of imported) {
    const pocket = byPocket.get(row.pocketId);
    if (!row.contactId || !pocket || !pocketReady(pocket)) continue;
    const events = await store.listContactEvents(locationId, row.contactId, { types: SEQUENCE_EVENT_TYPES, limit: 100 }).catch(() => null);
    if (!events) { out.texts.skipped++; continue; }
    const contact = await read(row.contactId).catch(() => null);
    if (!contact) { out.texts.skipped++; continue; }
    const off = await optedOutFor({ store, locationId, contactId: row.contactId, contact, events, optOutTags }).catch(() => null);
    if (off || smsUnsubscribed(contact)) { out.rows.push({ ownerKey: row.ownerKey, waiting: off ? optedOutReason(off) : "SMS is off for them in GHL" }); continue; }
    const next = nextOwnerStep({ events, followUpDays: f.followUpDays, now });
    const d = row.doc || {};
    // A first text still sitting unsent carries the CURRENT words: the wording
    // changed after the first ten were drafted (Matt, 2026-11-23), and a draft
    // nobody has sent yet is still ours to rewrite.
    if (!next.step && /hasn't gone yet/.test(next.why || "") && !dryRun) {
      const fresh = lotOwnerText({ step: "open", variant: variantOf(row.ownerKey), first: d.first, street: d.house?.street, pocket: placeName(pocket, d.house), bandLo: pocket.bandLo, bandHi: pocket.bandHi });
      // Scheduled is still unsent too: its words are refreshed and its send time kept.
      const openOf = (status) => store.listReplyDrafts(locationId, { contactId: row.contactId, status, limit: 10 }).catch(() => []);
      const open = [...(await openOf("draft")), ...(await openOf("scheduled"))].find((x) => x.outbound?.kind === "lot_owner_open" && !x.outbound?.retryOf);
      let open2 = open;
      if (fresh && open && open.reply !== fresh) {
        open2 = { ...open, reply: fresh, updatedAt: iso(now) };
        await store.updateReplyDraft(open.id, open2);
        out.texts.refreshed++;
      }
      // The words are judged as they stand now: a hold for reading like a
      // machine goes once they read clean (2026-12-10: 113 no-name first texts
      // kept their bare-greeting hold after the fix rewrote them). Any other
      // flag stays.
      const wordFlag = (x) => /^reads like a machine\b/.test(String(x));
      if (open2 && open2.status === "draft" && (open2.flags || []).some(wordFlag)) {
        const nowHard = [...voiceFlags({ text: open2.reply, channel: "sms", kind: "lot_owner_open" }).filter((x) => x.level === "hard"), ...carrierFlags(open2.reply)];
        if (!nowHard.length) {
          open2 = { ...open2, flags: open2.flags.filter((x) => !wordFlag(x)), autoSendable: true, updatedAt: iso(now),
            ...(wordFlag(open2.humanReason) ? { needsHuman: false, humanReason: "" } : {}) };
          await store.updateReplyDraft(open2.id, open2);
          out.texts.unheld = (out.texts.unheld || 0) + 1;
        }
      }
      // Once every switch is on, a first text drafted while they were off
      // schedules itself too (Matt turned OWNER_SMS_ENABLED on after the
      // first ten were drafted, 2026-11-23).
      const hardNow = open2 ? voiceFlags({ text: open2.reply, channel: "sms", kind: "lot_owner_open" }).filter((x) => x.level === "hard") : ["none"];
      if (open2 && open2.status === "draft" && schedule && !hardNow.length && !(open2.flags || []).length) {
        const sendAt = spreadAcrossDay({ now, quietHours: machineHours(config.autoSend || {}), hours: 6, weekends: "none", offDays: [...(config.autoSend?.offDays || []), ...(f.offDays || [])] });
        await store.updateReplyDraft(open2.id, { ...open2, reply: fresh || open2.reply, status: "scheduled", sendAt, scheduledAt: iso(now), autoSendable: true, autoSend: { decided: true, reason: "" }, updatedAt: iso(now) });
        out.texts.scheduled++;
        out.rows.push({ ownerKey: row.ownerKey, step: "open", draftId: open.id, status: "scheduled", sendAt });
      }
    }
    if (!next.step) { out.rows.push({ ownerKey: row.ownerKey, waiting: next.stop || next.why }); continue; }
    const quote = next.step === "follow" && f.quoteZestimate ? zestimateQuote({ zestimate: d.zestimate, landValue: d.landValue }) : null;
    const text = lotOwnerText({ step: next.step, variant: variantOf(row.ownerKey), first: d.first, street: d.house?.street, pocket: placeName(pocket, d.house), bandLo: pocket.bandLo, bandHi: pocket.bandHi, quote });
    if (quote && text && !dryRun) out.zestimates.quoted++;
    if (!text) { out.texts.skipped++; out.rows.push({ ownerKey: row.ownerKey, skipped: "nothing to say: no street or no band" }); continue; }
    if (dryRun) { out.texts.would++; out.rows.push({ ownerKey: row.ownerKey, would: next.step }); continue; }

    const ts = iso(now);
    const claimed = await recordEvent({ store, locationId, contactId: row.contactId, party: LOT_OWNER_PARTY, type: LOT_OWNER_EVENTS.queued, at: ts,
      address: d.house?.street || "", source: "lot-finder", ref: `lot:${row.ownerKey}`, dedupeKey: `lot_owner:${row.contactId}:${next.step}`, data: { step: next.step, why: next.why, pocketId: row.pocketId } });
    if (!claimed?.inserted) { out.texts.skipped++; continue; }
    // The voice rules, and the carrier's (shared/carrier-words.js): a text with
    // a we-buy-houses word never goes on its own — 2026-11-23, "local investor"
    // was blocked 15 times out of 16.
    const hard = [...voiceFlags({ text, channel: "sms", kind: STEP_KIND[next.step] }).filter((x) => x.level === "hard").map((x) => x.key), ...carrierFlags(text).map((w) => `carrier word: ${w}`)];
    const goes = schedule && !hard.length;
    const sendAt = goes ? spreadAcrossDay({ now, quietHours: machineHours(config.autoSend || {}), hours: 6, weekends: "none", offDays: [...(config.autoSend?.offDays || []), ...(f.offDays || [])] }) : null;
    const record = await store.createReplyDraft({
      locationId, contactId: row.contactId, contactName: [d.first, d.last].filter(Boolean).join(" "), status: goes ? "scheduled" : "draft", channel: "sms", jobId: null,
      inbound: "", outbound: { kind: STEP_KIND[next.step], step: next.step, ownerKey: row.ownerKey, pocketId: row.pocketId, address: d.house?.street || "" },
      reply: text, intent: STEP_KIND[next.step], confidence: "high", needsHuman: hard.length > 0, humanReason: hard.length ? `reads like a machine: ${hard.join(", ")}` : "",
      summary: `Lot owner · ${next.step === "open" ? "first text" : "follow-up"} · ${pocket.name}`,
      propertyAddress: d.house?.street || "", counterAmount: null, autoSendable: !hard.length, flags: hard.map((k) => `reads like a machine: ${k}`),
      party: LOT_OWNER_PARTY, partySource: "lot-finder", matchedTags: { agent: [], investor: [] }, contextSummary: {}, offersInContext: 0,
      autoSend: { decided: goes, reason: goes ? "" : hard.length ? "it waits for you: it reads like a machine" : !f.autoSend ? "owner texts wait for you (Luxury → Lot finder)" : !OWNER_SMS_ENABLED() ? "owner texts are off on the broker (OWNER_SMS_ENABLED)" : !sendsEnabled ? "sends are off on the broker (CARD_SENDS_ENABLED)" : "Conversation AI is switched off" },
      humanActive: null, actions: [], supersededIds: [], warnings: [], noteOnAutoSend: false, promptVersion: 1,
      ...(goes ? { sendAt, scheduledAt: ts } : {}), updatedAt: ts,
    });
    if (goes) out.texts.scheduled++; else out.texts.drafted++;
    out.rows.push({ ownerKey: row.ownerKey, step: next.step, draftId: record?.id || null, status: goes ? "scheduled" : "draft" });
  }
  return out;
}

/**
 * ownerHoldsFor({ saved, now }) → Map(kind → hold) for the send loop
 * (conversation-scheduler.js heldKindsFor): while the lane is builders-only,
 * an owner text still scheduled goes back to a draft at send time instead of
 * out. Empty when owners are on. Settings only; it never reads the store.
 */
export function ownerHoldsFor({ saved = {}, now = Date.now() } = {}) {
  return ownerHolds(normalizeLotFinder(saved?.lotFinder), now);
}

/** startLotFinder(...) → job: runs in the background, the cursor says how it went. */
export function startLotFinder({ client, locationId, saved, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now(), dryRun = null, trigger = "daily", rescan = false }) {
  const job = { id: `lot-${now.toString(36)}`, trigger, status: "running", startedAt: iso(now), finishedAt: null, result: null, error: null };
  jobs.set(locationId, job);
  const stamp = async (patch) => {
    const cur = await store.getJobCursor?.(locationId, CURSOR_NAME).catch(() => null);
    await store.setJobCursor?.(locationId, CURSOR_NAME, { at: cur?.at || iso(now), doc: { ...(cur?.doc || {}), ...patch } }).catch(() => {});
  };
  const summary = () => ({ id: job.id, trigger, status: job.status, startedAt: job.startedAt, finishedAt: job.finishedAt, error: job.error,
    ...(job.result ? { dryRun: job.result.dryRun, pockets: job.result.pockets, traced: job.result.traced, imported: job.result.imported, builders: job.result.builders, builderLookups: job.result.builderLookups, countyBuilders: job.result.countyBuilders, agentsRetired: job.result.agentsRetired, texts: job.result.texts } : {}) });
  job.done = stamp({ run: { id: job.id, trigger, startedAt: job.startedAt } })
    .then(() => runLotFinder({ client, locationId, saved, store, sendsEnabled, deps, now, dryRun, rescan }))
    .then(async (result) => {
      job.result = result; job.status = "done"; job.finishedAt = iso(Date.now());
      console.log(`lot finder (${result.focus}): ${result.traced.looked} traced (${result.traced.reachable} reachable), imported ${JSON.stringify(result.imported)}, builders ${JSON.stringify(result.builders || {})}, texts ${JSON.stringify(result.texts)}`);
      await stamp({ run: null, last: summary() });
    })
    .catch(async (e) => {
      job.status = "error"; job.error = scrubMessage(e).slice(0, 300) || "the run failed"; job.finishedAt = iso(Date.now());
      // Kept, so #machine and Reports → Line say so (2026-11-23 audit, AH-5):
      // the cursor alone was read by nobody.
      await recordError(store, { locationId, area: "lot-finder", err: e, context: { jobId: job.id, trigger, stage: "run" } });
      await stamp({ run: null, last: summary(), ...(trigger === "daily" ? { failed: true, error: job.error } : {}) });
    });
  return job;
}

/**
 * maybeRunLotFinder({ client, locationId, saved, store, sendsEnabled, deps, now }) → boolean
 * Weekdays at SWEEP_HOUR Pacific, once; a failed run retried through the
 * morning, MAX_DAILY_TRIES at most. Off unless settings.lotFinder.enabled.
 */
export async function maybeRunLotFinder({ client, locationId, saved = {}, store = defaultStore, sendsEnabled = false, deps = {}, now = Date.now() }) {
  const f = normalizeLotFinder(saved?.lotFinder);
  if (!f.enabled || !f.pockets.some((p) => p.enabled)) return false;
  if (!isWorkday(now)) return false;
  const h = workHour(now);
  if (h < SWEEP_HOUR || h >= SWEEP_HOUR + RETRY_WINDOW_HOURS) return false;
  if (jobs.get(locationId)?.status === "running") return false;
  const doc = (await store.getJobCursor?.(locationId, CURSOR_NAME).catch(() => null))?.doc || {};
  const dailyAt = doc.lastDaily ? Date.parse(doc.lastDaily) : null;
  const ranToday = ranThisDay({ dailyAt, now, hourNow: h, startHour: SWEEP_HOUR });
  const stale = doc.run?.startedAt && now - Date.parse(doc.run.startedAt) > STALE_RUN_MS;
  let tries = 1;
  if (ranToday) {
    const triedSoFar = Number(doc.tries) || 1;
    if (!(doc.failed || stale) || triedSoFar >= MAX_DAILY_TRIES || now - dailyAt < RETRY_GAP_MS) return false;
    tries = triedSoFar + 1;
  } else if (h !== SWEEP_HOUR) {
    return false;
  }
  await store.setJobCursor?.(locationId, CURSOR_NAME, { at: iso(now), doc: { tries, lastDaily: iso(now), last: doc.last || null, ...(stale ? { staleRun: doc.run } : {}) } }).catch(() => {});
  startLotFinder({ client, locationId, saved, store, sendsEnabled, deps, now, trigger: "daily" });
  return true;
}
