// offers-list.js — what GET /api/offers?activity=1&next=1 adds to the rows,
// read lightly, and the minute it is kept for.
//
// Opening the Offers page (Matt's main page) used to read the location's 4,000
// newest reply drafts whole — prompt context and all, ~10KB each — on the one
// broker that also takes GHL's webhooks. The two columns it feeds (last
// activity, next follow-up) touch a dozen fields of each draft. They now read
// those fields only (store.listReplyDraftActivity), over the window the next
// follow-up already reads (NEXT_WINDOW_DAYS), and the whole answer is kept for
// a minute per location, dropped the moment any offer is written
// (store.js offerWriteGeneration). The answer is the same: see
// offers-list.test.mjs.
//
// 2026-12-30: the page still took 10 to 15 seconds to open. The kept answer
// rarely survived (the machines write offers all day), and the read behind it
// still worked out every agent's last activity, ten pages of GHL
// conversations included, for a column the page stopped showing on 12-16.
// Now the page asks for the next step alone; which numbers went out by text
// comes off the drafts that read already has; and the page takes the answer
// the broker has (createOffersListCache latest) while a newer one is read
// behind it, at most one a minute per location.
//
// Later that day: the first open after a deploy still waited 15 seconds for
// the next steps (a new process has nothing kept), and so did one after ten
// minutes with nobody on the page. The broker now reads the page's answer
// itself, at start and every fifteen minutes (warmOfferBooks, broker.js), and
// a kept answer may be shown for longer than two of those reads take to come
// round. So the page finds one here whenever it opens.
//
// 2026-12-31: the rows themselves still took 1.7 to 4 seconds, all of it the
// lean query (about 1.5 ms a row over 1,200 rows). The broker now keeps each
// location's lean book in memory (createLeanBook) and, after an offer is
// written, re-reads that offer's row and no other.

import { LAST_ACTIVITY_TYPES, lastActivityFromEvents, mergeDraftActivity, mergeGhlActivity } from "./shared/last-activity.js";
import { floatSentIndex } from "./shared/paper-follows.js";
import { attachNextFollowUps, attachNextFollowUpsFor, NEXT_WINDOW_DAYS } from "./next-follow-up.js";
import { mechanismStatuses } from "./follow-up-engine.js";
import { conversationConfig } from "./reply-agent.js";
import { scrubMessage } from "./app-errors.js";

const DAY_MS = 86400000;
// The same ceiling the whole-draft read had.
export const OFFER_LIST_DRAFT_LIMIT = 4000;
export const OFFERS_LIST_CACHE_MS = 60000;
// How often the broker reads the Offers page's answer for itself.
export const OFFERS_BOOK_WARM_MS = 15 * 60000;
// How old an answer the Offers page may still be shown while a newer one is
// read behind it. Past this the page waits (it has its rows by then: they
// are a read of their own). Longer than two of the broker's own reads take
// to come round, so one that failed still leaves the page an answer.
export const OFFERS_LIST_STALE_MS = 35 * 60000;

/**
 * readOfferListDrafts({ store, locationId, now }) → trimmed drafts, newest first
 *
 * The drafts both columns read: the next follow-up's window, trimmed. A store
 * without the trimmed read (a test's stub) gets whole drafts over the same window.
 */
export async function readOfferListDrafts({ store, locationId, now = Date.now(), limit = OFFER_LIST_DRAFT_LIMIT }) {
  const since = new Date(now - NEXT_WINDOW_DAYS * DAY_MS).toISOString();
  return typeof store.listReplyDraftActivity === "function"
    ? store.listReplyDraftActivity(locationId, { since, limit })
    : store.listReplyDrafts(locationId, { since, limit });
}

/**
 * attachOfferListColumns({ store, locationId, offers, activity, next, contactId,
 *   ghlLastMessages, now }) → offers
 *
 * Each row gains `lastActivity` (activity), `nextFollowUp` (next) and
 * `floatedAt` (either, whenever the location's drafts were read for it: the
 * page asks for the next step alone and still has to know which numbers went
 * out by text). One location-wide read of each kind, never a read per row. A
 * read that fails leaves a column saying less, never the table down.
 */
export async function attachOfferListColumns({
  store, locationId, offers = [], activity = false, next = false, contactId = null,
  ghlLastMessages = async () => new Map(), now = Date.now(), sendsEnabled = process.env.CARD_SENDS_ENABLED === "true",
}) {
  // One person's next follow-up (the work pane) reads that person only.
  const nextForOne = next && Boolean(contactId) && !activity;
  // Both columns read the reply drafts; one read serves both.
  const drafts = activity || (next && !nextForOne)
    ? await readOfferListDrafts({ store, locationId, now }).catch(() => [])
    : null;
  if (activity) {
    const rows = await store.lastContactActivity(locationId, { types: LAST_ACTIVITY_TYPES }).catch(() => []);
    const seen = mergeDraftActivity(lastActivityFromEvents(rows), drafts);
    // Threads the app never recorded (GHL inbox, workflows, before the
    // contact record) come from GHL's own last-message date.
    const ghl = await Promise.resolve().then(() => ghlLastMessages()).catch(() => new Map());
    mergeGhlActivity(seen, ghl, [...new Set(offers.map((o) => o?.contactId).filter(Boolean))]);
    for (const o of offers) if (o?.contactId) o.lastActivity = seen.get(o.contactId) || null;
  }
  if (drafts) {
    // When our number was floated by text (the Offers "Not sent" tab says
    // "Floated 5d ago"): a sent realm_check draft, not a field on the offer.
    const floats = floatSentIndex(drafts);
    for (const o of offers) if (o?.id) o.floatedAt = floats.get(o.id) || null;
  }
  // When each offer is next followed up, and with what
  // (shared/next-follow-up.js). Opt-in, like activity.
  if (next) {
    const saved = (await store.getOfferSettings(locationId).catch(() => null)) || {};
    await (nextForOne
      ? attachNextFollowUpsFor({ store, locationId, saved, contactId, offers, now })
      : attachNextFollowUps({ store, locationId, saved, offers, drafts, now })).catch((e) => {
      console.error(`offers: next follow-up failed loc=${locationId}:`, e?.message);
    });
    markFloatWaits({ offers, saved, sendsEnabled });
  }
  return offers;
}

/**
 * markFloatWaits({ offers, saved, sendsEnabled }) → offers
 *
 * A priced offer nobody sent is floated by the timer (shared/pipeline.js
 * timerMoves), and that text goes by itself only when sending is on and our
 * number is on the list of agent texts that send themselves — the same read
 * as the Scheduled & sent tab (follow-up-engine.js mechanismStatuses).
 * Otherwise it is written and waits for you, or nothing is written: the row
 * gains `waits` ("drafts" | "off") and `waitsWhy`, so it no longer says "texts
 * our number" (2026-12-16, review W5). Words only: `who` stays as
 * shared/next-follow-up.js decided it, because the check-in pulse and the
 * follow-up plan read it.
 */
export function markFloatWaits({ offers = [], saved = {}, sendsEnabled = false } = {}) {
  if (!offers.some((o) => o?.nextFollowUp?.kind === "float" && o.nextFollowUp.who === "machine")) return offers;
  const float = mechanismStatuses({ config: conversationConfig(saved || {}), saved: saved || {}, env: { sends: Boolean(sendsEnabled) } }).float;
  if (!float || float.state === "on") return offers;
  for (const o of offers) {
    const n = o?.nextFollowUp;
    if (n?.kind === "float" && n.who === "machine") o.nextFollowUp = { ...n, waits: float.state === "off" ? "off" : "drafts", waitsWhy: float.why || "" };
  }
  return offers;
}

/**
 * createOffersListCache({ ttlMs, maxStaleMs, generation, clock }) → { remember, latest, warm, clear }
 *
 * remember(key, compute) → compute()'s answer, kept `ttlMs` while
 * generation() — store.js offerWriteGeneration — hasn't moved. Two loads at
 * once share one compute: a burst of reloads is one read. A compute that
 * throws is not kept.
 *
 * latest(key, compute) → { value, stale, refreshing, at }: the Offers page's
 * read (`at`: when the read behind `value` began, on `clock`).
 * It never waits on a whole read while an answer under `maxStaleMs` old is
 * here:
 *   kept and current                   value
 *   under `ttlMs` old, written since   value, stale: it stands for its minute
 *   older than that                    value, stale, and a newer one is read
 *                                      behind it (refreshing), one at a time
 *   nothing young enough               waits for compute(), as remember does
 * `stale` says an offer may have been written since: the page reads its rows
 * on their own beside this, and those are never kept. So a busy day costs one
 * whole read a minute per location, not one every time the page opens.
 *
 * warm(key, compute) → true when it read, false when there was nothing to
 * do: the broker's own read, so an answer is here before the page asks. It
 * leaves an answer under `ttlMs` old alone, and never starts beside a read
 * already out.
 */
export function createOffersListCache({ ttlMs = OFFERS_LIST_CACHE_MS, maxStaleMs = OFFERS_LIST_STALE_MS, generation = () => 0, clock = () => Date.now() } = {}) {
  const kept = new Map(); // key → { gen, at, value }
  const running = new Map(); // key → { gen, promise }
  const current = (hit, gen) => Boolean(hit) && hit.gen === gen && clock() - hit.at < ttlMs;
  function start(key, compute, gen) {
    const at = clock();
    const flight = { gen, promise: null };
    flight.promise = Promise.resolve().then(compute).then((value) => {
      // Two reads overlap when a write lands between them: the later one stands.
      const had = kept.get(key);
      if (!had || had.at <= at) kept.set(key, { gen, at, value });
      return value;
    }).finally(() => { if (running.get(key) === flight) running.delete(key); });
    running.set(key, flight);
    return flight.promise;
  }
  const join = (key, compute, gen) => {
    const flight = running.get(key);
    return flight && flight.gen === gen ? flight.promise : start(key, compute, gen);
  };
  return {
    async remember(key, compute) {
      const gen = generation();
      const hit = kept.get(key);
      return current(hit, gen) ? hit.value : join(key, compute, gen);
    },
    async latest(key, compute) {
      const gen = generation();
      const hit = kept.get(key);
      if (current(hit, gen)) return { value: hit.value, stale: false, refreshing: false, at: hit.at };
      const age = hit ? clock() - hit.at : Infinity;
      if (age >= maxStaleMs) {
        const at = clock();
        return { value: await join(key, compute, gen), stale: false, refreshing: false, at };
      }
      let refreshing = running.has(key);
      if (age >= ttlMs && !refreshing) {
        refreshing = true;
        start(key, compute, gen).catch((e) => console.warn("offers list: the read behind the page failed:", e?.message));
      }
      return { value: hit.value, stale: true, refreshing, at: hit.at };
    },
    async warm(key, compute) {
      const hit = kept.get(key);
      if (running.has(key) || (hit && clock() - hit.at < ttlMs)) return false;
      await start(key, compute, generation());
      return true;
    },
    clear() { kept.clear(); running.clear(); },
  };
}

/**
 * warmOfferBooks({ locationIds, warm, log }) → [{ locationId, read, ms }]
 *
 * The broker's own read of each location's Offers answer (broker.js: at
 * start, then every OFFERS_BOOK_WARM_MS). `warm({ locationId })` is the
 * offers router's warmOfferBook. One location at a time, and one that fails
 * is logged (scrubbed: an error's text can carry a contact) and doesn't stop
 * the next. The page then waits as it did before, nothing worse.
 */
export async function warmOfferBooks({ locationIds = [], warm, log = console.warn } = {}) {
  const out = [];
  for (const locationId of locationIds) {
    const began = Date.now();
    let read = false;
    try {
      read = Boolean(await warm({ locationId }));
    } catch (e) {
      log(`offers list: the broker's own read failed loc=${locationId}: ${scrubMessage(e).slice(0, 200)}`);
    }
    out.push({ locationId, read, ms: Date.now() - began });
  }
  return out;
}

// The newest offers a location's kept book holds: the most the page asks for.
export const LEAN_BOOK_LIMIT = 2000;
// A kept book this old is read whole again whatever the write log says. The
// broker's own read (warmOfferBooks) reloads it every fifteen minutes, so
// this is only reached when that read has failed.
export const LEAN_BOOK_MAX_AGE_MS = 20 * 60000;
// More written rows than this and one whole read is cheaper than the patch.
export const LEAN_BOOK_PATCH_MAX = 200;

const newestFirst = (a, b) => String(b?.createdAt || "").localeCompare(String(a?.createdAt || ""));

/**
 * createLeanBook({ load, loadIds, generation, writesSince, clock, limit, maxAgeMs })
 *   → { rows(locationId), reload(locationId), clear() }
 *
 * A location's lean offer rows, newest first, kept in memory and kept true:
 *   load(locationId, limit)   → the whole book (store.listOffers lean)
 *   loadIds(locationId, ids)  → those rows as they are now (store.listOffersByIds lean)
 *   generation()              store.js offerWriteGeneration
 *   writesSince(gen)          store.js offerWritesSince → { ids, complete }
 * rows() reads the whole book the first time. After that an offer written
 * costs a read of that offer alone: a row that comes back replaces the kept
 * one (or goes in, newest first), one that doesn't was deleted. When the
 * write log can't say what changed, or the book is old, it is read whole.
 * reload() reads it whole now. One read at a time per location, in the order
 * asked, so two callers never patch the same book at once.
 *
 * The arrays and rows handed out are shared: a caller that changes one
 * copies it first. One broker runs, so between reloads this memory and the
 * write log are the truth; every offer write goes through the store.
 */
export function createLeanBook({ load, loadIds, generation = () => 0, writesSince = () => ({ ids: [], complete: false }),
  clock = () => Date.now(), limit = LEAN_BOOK_LIMIT, maxAgeMs = LEAN_BOOK_MAX_AGE_MS } = {}) {
  const kept = new Map();  // locationId → { gen, at, rows }
  const queue = new Map(); // locationId → the last read asked for
  async function whole(locationId) {
    const state = { gen: generation(), at: clock(), rows: null };
    state.rows = (await load(locationId, limit)) || [];
    kept.set(locationId, state);
    return state.rows;
  }
  async function current(locationId) {
    const had = kept.get(locationId);
    if (!had || clock() - had.at >= maxAgeMs) return whole(locationId);
    // Read before the rows are: a write that lands while they are being read
    // is read again next time.
    const gen = generation();
    if (gen === had.gen) return had.rows;
    const { ids, complete } = writesSince(had.gen);
    if (!complete || ids.length > LEAN_BOOK_PATCH_MAX) return whole(locationId);
    if (!ids.length) { had.gen = gen; return had.rows; }
    const fresh = new Map(((await loadIds(locationId, ids)) || []).map((o) => [String(o.id), o]));
    const written = new Set(ids.map(String));
    // None of them is, or was, this location's: the same rows stand.
    if (!fresh.size && !had.rows.some((o) => written.has(String(o.id)))) { had.gen = gen; return had.rows; }
    let rows = had.rows.filter((o) => !written.has(String(o.id)) || fresh.has(String(o.id)))
      .map((o) => { const now = fresh.get(String(o.id)); if (now) fresh.delete(String(o.id)); return now || o; });
    if (fresh.size) rows = [...fresh.values(), ...rows].sort(newestFirst).slice(0, limit);
    kept.set(locationId, { gen, at: had.at, rows });
    return rows;
  }
  const next = (locationId, read) => {
    const p = (queue.get(locationId) || Promise.resolve()).catch(() => {}).then(() => read(locationId));
    queue.set(locationId, p);
    p.catch(() => {}).finally(() => { if (queue.get(locationId) === p) queue.delete(locationId); });
    return p;
  };
  return {
    rows: (locationId) => next(locationId, current),
    reload: (locationId) => next(locationId, whole),
    clear() { kept.clear(); queue.clear(); },
  };
}

/**
 * createSharedRead({ generation }) → share(key, compute)
 *
 * Two reads of the same thing at once are one read, while no offer has been
 * written between them. Nothing is kept once it lands. The Offers page asks
 * for its rows and for its rows with the next step at the same moment; both
 * need the location's whole book, and that is the heaviest query it runs.
 * Callers that change a row copy it first: the rows are shared.
 */
export function createSharedRead({ generation = () => 0 } = {}) {
  const running = new Map(); // key → { gen, promise }
  return (key, compute) => {
    const gen = generation();
    const had = running.get(key);
    if (had && had.gen === gen) return had.promise;
    const flight = { gen, promise: null };
    flight.promise = Promise.resolve().then(compute).finally(() => { if (running.get(key) === flight) running.delete(key); });
    running.set(key, flight);
    return flight.promise;
  };
}
