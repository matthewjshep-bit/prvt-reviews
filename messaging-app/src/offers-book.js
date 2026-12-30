// offers-book.js — the Offers book the page last had, kept while the app is
// open (2026-12-30).
//
// Offers read its whole book again every time it opened, a tab switch
// included, and showed nothing until that came back: 10 to 15 seconds on the
// live broker. The page now hands its rows here as they change, and opens on
// them the next time: at once, with a re-read behind unless it was read
// within the last minute.
//
// An offer saved while the page is closed (the full editor, another window)
// isn't in these rows, so they are dropped and the next open reads fresh.
// When this app last saved an offer is remembered too, across a reload: the
// broker's kept answer may be older than that save, and the page must not
// open on a row Matt just changed as it was before (offers-refresh.js
// bookUsable).

import { onOfferChanged } from "./offer-sync.js";

/** Back on the page this soon after a read, nothing is read again (light-poll.js keeps its own time). */
export const BOOK_QUIET_MS = 60 * 1000;

const CHANGED_KEY = "sf:offer-changed-at";

let kept = null;        // { loc, rows }
let read = null;        // { loc, at }: when a read of the broker last landed in the page's rows
let changedAt = null;   // when this app last saved an offer (null: not read from the session yet)
let open = 0;           // Offers pages showing: theirs to keep the rows current
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  onOfferChanged((msg) => { if (msg?.id) offerSaved(); });
}

/** An offer was saved, sent or deleted by this app, in this window or another. */
export function offerSaved(now = Date.now()) {
  changedAt = now;
  try { window.sessionStorage.setItem(CHANGED_KEY, String(now)); } catch { /* no storage: this page load only */ }
  // No page is showing to fold it in: these rows are behind.
  if (!open) { kept = null; read = null; }
}

/** When this app last saved an offer (ms), or 0. */
export function lastOfferSave() {
  if (changedAt == null) {
    changedAt = 0;
    try { changedAt = Number(window.sessionStorage.getItem(CHANGED_KEY)) || 0; } catch { /* no storage */ }
  }
  return changedAt;
}

/** The page is showing (true) or gone (false): while it shows, it keeps the rows itself. */
export function bookOpen(showing) {
  listen();
  open = Math.max(0, open + (showing ? 1 : -1));
}

/** keptBook(loc) → the rows the page last had for this location, or null. */
export const keptBook = (loc) => (kept && loc && kept.loc === loc ? kept.rows : null);

/** The page's rows, each time they change. */
export function keepBook(loc, rows) {
  if (!loc || !Array.isArray(rows)) return;
  kept = { loc, rows };
}

/**
 * A read of the broker just landed in the page's rows. The page hands its
 * rows over after it has drawn them, so on a quick broker this comes first:
 * it is kept by location, never cleared by the rows arriving.
 */
export function bookRead(loc, now = Date.now()) { if (loc) read = { loc, at: now }; }

/** Whether the kept rows were read from the broker within the last minute. */
export const bookIsQuiet = (loc, now = Date.now()) => Boolean(keptBook(loc)) && read?.loc === loc && now - read.at < BOOK_QUIET_MS;

/** Tests. */
export function forgetBook() { kept = null; read = null; changedAt = null; open = 0; }
