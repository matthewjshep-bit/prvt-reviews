// offers-refresh.test.jsx — the Offers table re-reads its rows while it's
// open (2026-11-23 audit): what the bot changed shows without a reload, and
// nothing the first load worked out is thrown away.
import { test, expect } from "vitest";
import { BOOK_RETRIES, applyLean, bookUsable, fillColumns, mergeLean, openBook, pendingColumns } from "../offers-refresh.js";
import { pollDue } from "../light-poll.js";

const row = (over = {}) => ({ id: "o1", contactId: "c1", status: "sent", statusAt: "2026-11-20T18:00:00Z", sends: [{ ts: "2026-11-20T18:00:00Z" }], ...over });
const loaded = (over = {}) => row({ lastActivity: { at: "2026-11-21T18:00:00Z", dir: "in" }, floatedAt: null,
  nextFollowUp: { at: "2026-11-25T17:00:00Z", label: "Nudge · day 7" }, ...over });

test("a status the bot set shows without a reload, and that agent's What's next is re-read", () => {
  const { rows, contacts } = mergeLean([loaded()], [row({ status: "countered", statusAt: "2026-11-22T18:00:00Z", counter: { amount: 410000 } })]);
  expect(rows[0].status).toBe("countered");
  expect(rows[0].lastActivity.dir).toBe("in");
  expect(rows[0].nextFollowUp).toEqual({ stale: true });
  expect(contacts).toEqual(["c1"]);
});

test("a row nobody touched keeps everything the first load worked out", () => {
  const first = loaded();
  const { rows, contacts } = mergeLean([first], [row()]);
  expect(rows[0]).toBe(first);
  expect(contacts).toEqual([]);
});

test("a new auto-underwritten offer joins the table, and a deleted one leaves", () => {
  const { rows, contacts } = mergeLean([loaded(), loaded({ id: "gone", contactId: "c2" })], [row(), row({ id: "new", contactId: "c3", status: "draft" })]);
  expect(rows.map((o) => o.id)).toEqual(["o1", "new"]);
  expect(contacts.sort()).toEqual(["c2", "c3"]);
});

test("the re-read never runs while the tab is hidden, twice at once, or sooner than asked", () => {
  const now = 1_000_000;
  expect(pollDue({ hidden: true, lastAt: 0, now })).toBe(false);
  expect(pollDue({ busy: true, lastAt: 0, now })).toBe(false);
  expect(pollDue({ lastAt: now - 30_000, now, minGapMs: 60_000 })).toBe(false);
  expect(pollDue({ lastAt: now - 90_000, now, minGapMs: 60_000 })).toBe(true);
});

// Review 2026-11-23: a re-read that left before Matt marked a row and came
// back after put the old status back on it until the next re-read.
test("a re-read that was out while Matt changed a row doesn't put the old status back", () => {
  const base = [loaded()];
  const fresh = [row()];   // read before his change reached the server
  const afterHisChange = [loaded({ status: "dead", statusAt: "2026-11-23T18:00:00Z" })];
  expect(applyLean(base, afterHisChange, fresh)).toBe(null);
  // Nothing changed on the page while it was out: it applies as usual.
  const { rows } = applyLean(base, base, [row({ status: "countered" })]);
  expect(rows[0].status).toBe("countered");
});

/* ---------- 2026-12-30: Offers took 10 to 15 seconds to open ---------- */

// The page showed nothing until one read came back with the whole book and
// every row's next step. It now reads the rows and the broker's kept answer
// at once and shows whichever lands first.

const NEXT = { who: "machine", kind: "offer_nudge", at: "2026-12-31T17:00:00Z", label: "Nudge · day 7" };
const inBook = (over = {}) => row({ floatedAt: null, nextFollowUp: NEXT, ...over });

// A page with nothing on it, and two reads we land by hand.
function page(start = null) {
  const p = { rows: start, shown: [], reads: { rows: 0, book: 0 }, reread: [], whole: 0, waits: 0 };
  const pending = { rows: [], book: [] };
  const read = (kind) => () => new Promise((resolve, reject) => { p.reads[kind]++; pending[kind].push({ resolve, reject }); });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const next = async (kind) => { for (let i = 0; !pending[kind].length && i < 50; i++) await tick(); return pending[kind].shift(); };
  p.land = async (kind, value) => { (await next(kind)).resolve(value); await tick(); };
  p.fail = async (kind) => { (await next(kind)).reject(new Error(`${kind} read failed`)); await tick(); };
  p.open = (over = {}) => openBook({
    get: () => p.rows,
    put: (rows) => { p.rows = rows; p.shown.push(rows); },
    readRows: read("rows"), readBook: read("book"),
    reread: async (c) => { p.reread.push(c); },
    onRead: () => { p.whole++; },
    wait: async () => { p.waits++; },
    ...over,
  });
  return p;
}
const book = (offers, over = {}) => ({ offers, stale: false, refreshing: false, readAt: Date.now(), ...over });

test("the rows show as soon as they land, saying their next step is on its way, and it is filled in when the book lands", async () => {
  const p = page();
  const done = p.open();
  await p.land("rows", [row(), row({ id: "o2", contactId: "c2", status: "draft" })]);
  expect(p.rows.map((o) => o.id)).toEqual(["o1", "o2"]);
  expect(p.rows.every((o) => o.nextFollowUp.stale)).toBe(true);
  expect(p.whole).toBe(0);
  await p.land("book", book([inBook(), inBook({ id: "o2", contactId: "c2", status: "draft", nextFollowUp: { who: "you", kind: "draft" } })]));
  await done;
  expect(p.rows[0].nextFollowUp).toEqual(NEXT);
  expect(p.rows[1].nextFollowUp.kind).toBe("draft");
  expect(p.reads).toEqual({ rows: 1, book: 1 });
  expect(p.whole).toBe(1);
  expect(p.reread).toEqual([]);
});

test("a kept answer shows at once, and the rows read beside it bring what the bot changed since", async () => {
  const p = page();
  const done = p.open();
  await p.land("book", book([inBook(), inBook({ id: "gone", contactId: "c2" })], { stale: true }));
  expect(p.rows.map((o) => o.id)).toEqual(["o1", "gone"]);
  expect(p.whole).toBe(0);
  await p.land("rows", [row({ status: "countered", counter: { amount: 410000 } }), row({ id: "new", contactId: "c3", status: "draft" })]);
  await done;
  expect(p.rows.map((o) => [o.id, o.status])).toEqual([["o1", "countered"], ["new", "draft"]]);
  expect(p.rows[0].nextFollowUp).toEqual({ stale: true });
  expect(p.reread.sort()).toEqual(["c1", "c2", "c3"]);
  expect(p.whole).toBe(1);
});

// The broker's answer is kept up to ten minutes. One read before Matt's last
// save would open the page on his row as it was before he changed it.
test("a kept answer older than something Matt just saved is never shown as his rows: the page waits for the rows themselves", async () => {
  const saved = Date.now() - 20000;
  const p = page();
  const done = p.open({ savedAt: () => saved });
  await p.land("book", book([inBook()], { stale: true, readAt: saved - 60000 }));
  expect(p.rows).toBe(null);
  await p.land("rows", [row({ status: "countered" }), row({ id: "o2", contactId: "c2" })]);
  await done;
  expect(p.rows[0].status).toBe("countered");
  // The book still gives the next step where it knows the row as it is now.
  expect(p.rows[0].nextFollowUp).toEqual({ stale: true });
  expect(p.reread.sort()).toEqual(["c1", "c2"]);
  // One read after his save can stand for his rows.
  expect(bookUsable({ stale: true, readAt: saved + 6000 }, saved)).toBe(true);
  expect(bookUsable({ stale: true, readAt: saved + 1000 }, saved)).toBe(false);
  expect(bookUsable({ stale: false, readAt: 0 }, saved)).toBe(true);
});

test("back on the page, the book it had shows at once and both reads land in it", async () => {
  const had = [inBook(), inBook({ id: "o2", contactId: "c2", nextFollowUp: { ...NEXT, at: "2026-12-20T17:00:00Z" } })];
  const p = page(had);
  const done = p.open();
  expect(p.rows).toBe(had);
  await p.land("book", book([inBook(), inBook({ id: "o2", contactId: "c2" })]));
  expect(p.rows[1].nextFollowUp).toEqual(NEXT);
  await p.land("rows", [row(), row({ id: "o2", contactId: "c2" })]);
  await done;
  expect(p.rows[1].nextFollowUp).toEqual(NEXT);
  expect(p.rows[0]).toBe(had[0]);   // untouched rows stay the same rows
  expect(p.whole).toBe(1);
});

test("a row Matt changed while the reads were out keeps his change, and the rows are read once more", async () => {
  const p = page();
  const done = p.open();
  await p.land("book", book([inBook()], { stale: true }));
  // He passes on it before the rows land: those were read before his change.
  p.rows = [{ ...p.rows[0], status: "we_passed" }];
  await p.land("rows", [row()]);
  expect(p.rows[0].status).toBe("we_passed");
  expect(p.reads.rows).toBe(2);
  await p.land("rows", [row({ status: "we_passed" })]);
  await done;
  expect(p.rows[0].status).toBe("we_passed");
});

test("a book older than Matt's last save keeps its hands off rows that already say what's next", () => {
  const mine = { who: "you", kind: "reply_owed", label: "Reply" };
  const rows = [inBook({ nextFollowUp: mine }), row({ id: "o2", contactId: "c2", nextFollowUp: { stale: true } }), row({ id: "o3", contactId: "c3" })];
  const older = [inBook(), inBook({ id: "o2", contactId: "c2" }), inBook({ id: "o3", contactId: "c3", status: "countered" })];
  const careful = fillColumns(rows, older, { all: false });
  expect(careful.rows[0].nextFollowUp).toEqual(mine);
  expect(careful.rows[1].nextFollowUp).toEqual(NEXT);
  // A row in another status there gets nothing from it, and is re-read.
  expect(careful.rows[2].nextFollowUp).toBe(undefined);
  expect(careful.contacts).toEqual(["c3"]);
  // A current book speaks for every row it knows as it is.
  expect(fillColumns(rows, older).rows[0].nextFollowUp).toEqual(NEXT);
  // Nothing to change: the same rows back, so nothing re-draws.
  const settled = fillColumns(rows, older).rows;
  expect(fillColumns(settled, older).rows).toBe(settled);
  // What is stored on a row never comes from the book.
  expect(fillColumns([row({ cashAmount: 300000 })], [inBook({ cashAmount: 1 })]).rows[0].cashAmount).toBe(300000);
});

test("a newer answer being read behind the one we got is asked for again, a few times at most", async () => {
  const p = page();
  const done = p.open();
  await p.land("rows", [row()]);
  await p.land("book", book([inBook({ nextFollowUp: { ...NEXT, label: "old" } })], { stale: true, refreshing: true }));
  expect(p.rows[0].nextFollowUp.label).toBe("old");
  expect(p.whole).toBe(0);
  await p.land("book", book([inBook()], { stale: true }));
  await done;
  expect(p.rows[0].nextFollowUp).toEqual(NEXT);
  expect(p.reads.book).toBe(2);
  expect(p.whole).toBe(1);

  // A broker that never finishes isn't asked forever.
  const q = page();
  const stuck = q.open();
  await q.land("rows", [row()]);
  for (let i = 0; i <= BOOK_RETRIES; i++) await q.land("book", book([inBook()], { stale: true, refreshing: true }));
  await stuck;
  expect(q.reads.book).toBe(1 + BOOK_RETRIES);
  expect(q.whole).toBe(0);
});

test("one read failing still opens the page; both failing says so", async () => {
  const p = page();
  const done = p.open();
  await p.fail("rows");
  await p.land("book", book([inBook()]));
  await done;
  expect(p.rows[0].nextFollowUp).toEqual(NEXT);

  // The book was being held for the rows, and they never came.
  const saved = Date.now();
  const h = page();
  const held = h.open({ savedAt: () => saved });
  await h.land("book", book([inBook()], { stale: true, readAt: saved - 60000 }));
  expect(h.rows).toBe(null);
  await h.fail("rows");
  await held;
  expect(h.rows.map((o) => o.id)).toEqual(["o1"]);

  const q = page();
  const failed = q.open().then(() => null, (e) => e);
  await q.fail("book");
  await q.fail("rows");
  expect((await failed)?.message).toMatch(/read failed/);
  expect(q.rows).toBe(null);
});

test("a page that has gone is never written to", async () => {
  let live = true;
  const p = page();
  const done = p.open({ alive: () => live });
  live = false;
  await p.land("rows", [row()]);
  await p.land("book", book([inBook()]));
  await done;
  expect(p.shown).toEqual([]);
});

test("rows waiting on their next step say so, and ones that have it are left alone", () => {
  const has = inBook();
  const out = pendingColumns([row(), has]);
  expect(out[0].nextFollowUp).toEqual({ stale: true });
  expect(out[1]).toBe(has);
});
