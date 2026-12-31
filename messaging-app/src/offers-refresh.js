// offers-refresh.js — the Offers table re-reads its rows while it's open
// (2026-11-23 audit, table-never-refreshes). The book loaded once: a status
// the bot set (countered, hot, passed), a new auto-underwritten offer or a
// deleted one didn't show until a reload, and a reload re-runs the heavy
// activity and follow-up read.
//
// The re-read is the light one (GET /api/offers?lean=1: the stored rows,
// nothing worked out per request), every few minutes while the tab shows
// (light-poll.js). It keeps each agent's Last activity and float time from
// the first load, and re-reads What's next only for the few agents whose rows
// changed, one at a time. Pure, so what it keeps is pinned.

import { effectiveStatus } from "@shared/offer-status.js";

// At most this many agents' What's next re-read per pass (one small read each).
export const MAX_CONTACT_REREADS = 5;

// What the first load worked out per request, not stored on the row.
const DERIVED = new Set(["lastActivity", "floatedAt", "nextFollowUp", "needsMatt"]);
// A lean row carries no updatedAt, so a row changed when anything stored on
// it did (status, counter, hot, sends, a newer row on its house…).
const stored = (o) => JSON.stringify(Object.keys(o).filter((k) => !DERIVED.has(k)).sort().map((k) => [k, o[k]]));
const changed = (a, b) => stored(a) !== stored(b);

/**
 * mergeLean(prev, fresh) → { rows, contacts }
 *   rows      the fresh book, each row keeping what only the first load had
 *             (lastActivity, floatedAt, nextFollowUp); What's next marked
 *             stale on a row whose status moved, as a status change from the
 *             page does
 *   contacts  agents whose rows changed, new or gone: theirs to re-read
 */
export function mergeLean(prev = [], fresh = []) {
  const before = new Map((prev || []).map((o) => [o.id, o]));
  const contacts = new Set();
  const rows = (fresh || []).map((o) => {
    const was = before.get(o.id);
    if (!was) { if (o.contactId) contacts.add(o.contactId); return o; }
    before.delete(o.id);
    const moved = changed(was, o);
    if (moved && o.contactId) contacts.add(o.contactId);
    const keep = { lastActivity: was.lastActivity, floatedAt: was.floatedAt,
      nextFollowUp: was.nextFollowUp && effectiveStatus(was) !== effectiveStatus(o) ? { stale: true } : was.nextFollowUp };
    for (const k of Object.keys(keep)) if (keep[k] === undefined) delete keep[k];
    return moved ? { ...o, ...keep } : was;
  });
  for (const gone of before.values()) if (gone.contactId) contacts.add(gone.contactId);
  return { rows, contacts: [...contacts] };
}

/**
 * applyLean(base, current, fresh) → mergeLean's result, or null to drop it.
 *   base     the table's rows when the re-read left
 *   current  the table's rows now
 * Null when the table changed while the read was out (a status, a send, a
 * delete from this page): that read is older than what Matt just did, so it
 * is dropped instead of putting the old row back, and the next one brings
 * whatever the bot changed.
 */
export function applyLean(base, current, fresh) {
  if (!current || current !== base) return null;
  return mergeLean(current, fresh);
}

/* ---------- opening the page (2026-12-30) ---------- */

// Offers showed nothing until one read came back with the whole book and
// every row's next step: 10 to 15 seconds on the live broker. It now makes
// two reads at once and shows whichever lands first:
//   the rows   as they are now, never kept (the read the re-read above makes)
//   the book   the rows with each one's next step, as the broker last worked
//              it out (api.js getOfferBook): at once when it has one (it
//              reads one for itself at start and every fifteen minutes),
//              `stale` when an offer may have been written
//              since, `refreshing` when a newer one is being read behind it
// The rows are the truth about what is stored; the book is where the next
// steps come from. openBook is the order they are put together in, with no
// React in it so the orders can be pinned.

// A newer book was being read behind the one we got: ask for it this long after, this many times.
export const BOOK_RETRY_MS = 20000;
export const BOOK_RETRIES = 3;
// A book counts as read after a save only when it was read this long after it.
const SAVE_MARGIN_MS = 5000;

/** Rows with no next step yet say so ("Updating…") instead of saying nothing is planned. */
export const pendingColumns = (rows = []) => (rows || []).map((o) => (o.nextFollowUp ? o : { ...o, nextFollowUp: { stale: true } }));

/**
 * bookUsable(book, savedAt) → whether a book can stand for rows this app has
 * changed. A current one always can. A stale one only when it was read after
 * this app last saved an offer (savedAt, ms): otherwise it would show a row
 * Matt just changed as it was before.
 */
export function bookUsable(book, savedAt = 0) {
  if (!book?.stale) return true;
  return !(savedAt > 0) || savedAt < (Number(book.readAt) || 0) - SAVE_MARGIN_MS;
}

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const known = (o) => Boolean(o.nextFollowUp) && !o.nextFollowUp.stale;

/**
 * fillColumns(rows, book, { all }) → { rows, contacts }
 *   rows      the table's rows, each given the next step (and float time) the
 *             book worked out for it. What is stored on a row is never taken
 *             from the book: the rows are read on their own.
 *   all       false: only rows with no next step yet are filled (a book that
 *             may be older than something Matt just did keeps its hands off
 *             the rows that already say what's next)
 *   contacts  agents with a row the book can't speak for (written since it
 *             was read, or in another status there) and no next step: theirs
 *             to re-read
 */
export function fillColumns(rows = [], book = [], { all = true } = {}) {
  const from = new Map((book || []).map((o) => [o.id, o]));
  const contacts = new Set();
  let moved = false;
  const out = (rows || []).map((o) => {
    const b = from.get(o.id);
    if (!b || effectiveStatus(b) !== effectiveStatus(o)) {
      if (!known(o) && o.contactId) contacts.add(o.contactId);
      return o;
    }
    if (!all && known(o)) return o;
    const next = { floatedAt: b.floatedAt ?? o.floatedAt, nextFollowUp: b.nextFollowUp };
    if (sameValue(o.floatedAt, next.floatedAt) && sameValue(o.nextFollowUp, next.nextFollowUp)) return o;
    moved = true;
    const row = { ...o, ...next };
    for (const k of Object.keys(next)) if (row[k] === undefined) delete row[k];
    return row;
  });
  return { rows: moved ? out : rows, contacts: [...contacts] };
}

/**
 * openBook({ get, put, readRows, readBook, reread, savedAt, onRead, wait, alive }) → Promise
 *   get()        the table's rows now (null: nothing is showing)
 *   put(rows)    show these; get() returns them from then on
 *   readRows()   → the rows as they are now
 *   readBook()   → { offers, stale, refreshing, readAt }
 *   reread(id)   one agent's rows and next step again
 *   savedAt()    when this app last saved an offer (ms)
 *   onRead()     the table is whole: its rows as they are now, and next steps
 *                no newer answer is being read for
 *   alive()      false once the page has gone: nothing more is shown
 * Rejects only when nothing could be shown at all.
 */
export async function openBook({ get, put, readRows, readBook, reread = async () => {}, savedAt = () => 0, onRead = () => {},
  wait = (ms) => new Promise((r) => setTimeout(r, ms)), alive = () => true }) {
  let mine = get();     // the rows as this load last left them
  let dirty = false;    // someone else changed them since (Matt, from the page)
  const show = (rows) => {
    if (get() !== mine) dirty = true;
    if (rows === get()) return;
    mine = rows;
    put(rows);
  };
  const contacts = new Set();
  const fill = (book) => {
    const f = fillColumns(get(), book.offers, { all: bookUsable(book, savedAt()) });
    show(f.rows);
    for (const c of f.contacts) contacts.add(c);
  };
  const rereadAll = async () => {
    const list = [...contacts].slice(0, MAX_CONTACT_REREADS);
    contacts.clear();
    for (const c of list) { if (!alive()) return; await reread(c); }
  };

  let error = null;
  let held = null;      // a book not shown as rows: an offer was saved since it was read
  let current = false;  // the rows on their own have landed in the table
  const whole = (book) => { if (book && !book.refreshing && (current || !book.stale)) onRead(); };
  const bookRead = Promise.resolve().then(readBook).catch((e) => { error = error || e; return null; });
  const rowsRead = Promise.resolve().then(readRows).catch((e) => { error = error || e; return null; });

  const onBook = bookRead.then((book) => {
    if (!alive() || !book) return book;
    if (get()) fill(book);
    else if (bookUsable(book, savedAt())) show(book.offers);
    else held = book;
    return book;
  });
  const onRows = rowsRead.then(async (fresh) => {
    for (let tries = 0; alive() && fresh; tries++) {
      if (!get()) {
        show(pendingColumns(fresh));
        if (held) { fill(held); held = null; }
        current = true;
        return undefined;
      }
      if (!dirty && get() === mine) {
        const merged = mergeLean(get(), fresh);
        show(merged.rows);
        for (const c of merged.contacts) contacts.add(c);
        current = true;
        return undefined;
      }
      // Matt changed a row while that read was out: it is older than what he
      // did, so it is dropped (applyLean) and the rows are read once more.
      if (tries) return undefined;
      dirty = false;
      mine = get();
      fresh = await Promise.resolve().then(readRows).catch(() => null);
    }
    return undefined;
  });

  let book = await onBook;
  await onRows;
  if (!alive()) return;
  // The rows never came and the book was being held for them: better than nothing.
  if (!get() && held) show(held.offers);
  if (!get()) { if (error) throw error; return; }
  whole(book);
  await rereadAll();
  // The book failed, or a newer one was being read behind it: its next steps once it is here.
  for (let i = 0; (!book || book.refreshing) && i < BOOK_RETRIES; i++) {
    await wait(BOOK_RETRY_MS);
    if (!alive()) return;
    book = await Promise.resolve().then(readBook).catch(() => null);
    if (!alive()) return;
    if (book && get()) { fill(book); whole(book); await rereadAll(); }
  }
}
