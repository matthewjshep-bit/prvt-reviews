// offers-book.test.jsx — the Offers book kept while the app is open
// (2026-12-30): Offers read its whole book again every time it opened, a tab
// switch included, and showed nothing for 10 to 15 seconds until it came back.
import { test, expect, beforeEach } from "vitest";
import { BOOK_QUIET_MS, bookIsQuiet, bookOpen, bookRead, forgetBook, keepBook, keptBook, lastOfferSave, offerSaved } from "../offers-book.js";

const rows = [{ id: "o1", contactId: "c1", status: "sent" }];
beforeEach(() => forgetBook());

test("back on Offers, the book it had is there at once, and nothing is read again within a minute of the last read", () => {
  expect(keptBook("loc")).toBe(null);
  bookOpen(true);
  keepBook("loc", rows);
  expect(bookIsQuiet("loc", 1000)).toBe(false);   // kept, but not yet read whole
  bookRead("loc", 1000);
  bookOpen(false);
  expect(keptBook("loc")).toBe(rows);
  expect(bookIsQuiet("loc", 1000 + BOOK_QUIET_MS - 1)).toBe(true);
  expect(bookIsQuiet("loc", 1000 + BOOK_QUIET_MS)).toBe(false);
  // Another location never sees it.
  expect(keptBook("other")).toBe(null);
  expect(bookIsQuiet("other", 1000)).toBe(false);
});

test("an offer saved while Offers is closed drops the kept book, so the page never opens on the row as it was", () => {
  bookOpen(true);
  keepBook("loc", rows);
  bookRead("loc", 1000);
  // Saved from the page itself: the page folds it into its own rows.
  offerSaved(2000);
  expect(keptBook("loc")).toBe(rows);
  expect(lastOfferSave()).toBe(2000);
  bookOpen(false);
  // Saved from the editor, or another window, with the page closed.
  offerSaved(3000);
  expect(keptBook("loc")).toBe(null);
  expect(bookIsQuiet("loc", 3001)).toBe(false);
  expect(lastOfferSave()).toBe(3000);
});

test("a book kept for one location is not counted as read for the next", () => {
  bookOpen(true);
  keepBook("loc", rows);
  bookRead("loc", 1000);
  keepBook("other", rows);
  expect(bookIsQuiet("other", 1001)).toBe(false);
});

// Seen in a browser against a quick broker: both reads landed before the page
// had drawn once, the stamp was wiped when the rows arrived, and coming back
// seconds later read the whole book again.
test("the read is counted even when it lands before the page first hands its rows over", () => {
  bookOpen(true);
  bookRead("loc", 1000);
  keepBook("loc", rows);
  expect(bookIsQuiet("loc", 2000)).toBe(true);
});
