// offers-list.test.mjs — opening the Offers page reads drafts lightly and
// keeps its answer a minute, without the answer changing.
//
// GET /api/offers?activity=1&next=1 used to read the location's 4,000 newest
// reply drafts whole (~10KB each, mostly prompt context) on every load of
// Matt's main page. The columns it feeds read a dozen fields. These tests pin
// that the trimmed read gives the same Next follow-up, Last activity and
// Floated stamps as the whole one, on a fixture that leans on every field the
// trim keeps (updatedAt on a sent draft, the words of an inbound text, a draft
// a person answered by hand). Every name, id and text here is invented.
//
//   node --test offers-list.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "offers-list-test-"));
delete process.env.DATABASE_URL;
const { store, draftActivityRow, draftActivityQuery, DRAFT_ACTIVITY_FIELDS, DRAFT_ACTIVITY_OUTBOUND, offerWriteGeneration, offerWritesSince, OFFER_WRITE_LOG_MAX } = await import("./store.js");
const { attachOfferListColumns, createOffersListCache, createSharedRead, readOfferListDrafts, warmOfferBooks, createLeanBook, OFFERS_BOOK_WARM_MS, OFFERS_LIST_STALE_MS, LEAN_BOOK_MAX_AGE_MS, LEAN_BOOK_PATCH_MAX } = await import("./offers-list.js");
const { attachNextFollowUps } = await import("./next-follow-up.js");
const { LAST_ACTIVITY_TYPES, lastActivityFromEvents, mergeDraftActivity, mergeGhlActivity } = await import("./shared/last-activity.js");
const { floatSentIndex } = await import("./shared/paper-follows.js");
const { annotateCurrent } = await import("./shared/current-offer.js");

test.after(async () => { await new Promise((r) => setTimeout(r, 120)); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const LOC = "loc-offers-list";
const NOW = Date.parse("2026-11-20T18:00:00.000Z");
const HOUR = 3600000;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const ahead = (ms) => new Date(NOW + ms).toISOString();
// What makes a whole draft heavy: the prompt context and the model's notes.
const FAT = { context: { thread: "x".repeat(6000), house: "y".repeat(2000) }, prompt: "z".repeat(1500), notes: "n".repeat(500) };

async function seedOffer(doc) {
  const made = await store.createOffer({ locationId: LOC, ...doc });
  const full = { ...made, createdAt: doc.createdAt || made.createdAt };
  await store.updateOffer(made.id, full);
  return full;
}
async function seedDraft(doc) {
  const made = await store.createReplyDraft({ locationId: LOC, ...FAT, ...doc });
  const full = { ...made, createdAt: doc.createdAt, updatedAt: doc.updatedAt || doc.createdAt };
  await store.updateReplyDraft(made.id, full);
  return full;
}

// The route as it was before 2026-11-23: whole drafts, no window.
async function wholeDraftColumns({ offers, ghl = new Map() }) {
  const drafts = await store.listReplyDrafts(LOC, { limit: 4000 }).catch(() => []);
  const rows = await store.lastContactActivity(LOC, { types: LAST_ACTIVITY_TYPES }).catch(() => []);
  const seen = mergeDraftActivity(lastActivityFromEvents(rows), drafts);
  mergeGhlActivity(seen, ghl, [...new Set(offers.map((o) => o?.contactId).filter(Boolean))]);
  for (const o of offers) if (o?.contactId) o.lastActivity = seen.get(o.contactId) || null;
  const floats = floatSentIndex(drafts);
  for (const o of offers) if (o?.id) o.floatedAt = floats.get(o.id) || null;
  const saved = (await store.getOfferSettings(LOC)) || {};
  await attachNextFollowUps({ store, locationId: LOC, saved, offers, drafts, now: NOW });
  return offers;
}

const readBook = async () => annotateCurrent(await store.listOffers(LOC, { limit: 2000, lean: true }));
const columns = (offers) => Object.fromEntries(offers.map((o) => [o.id, { next: o.nextFollowUp, last: o.lastActivity, floatedAt: o.floatedAt }]));

let seeded = null;
async function seed() {
  if (seeded) return seeded;
  const ids = {};
  // The ladders on, as in production: the nudge re-anchors and asks threadHealth.
  await store.saveOfferSettings(LOC, { conversationAi: {
    enabled: true,
    parties: { agent: {
      followUp: { enabled: true, ladders: {
        offer_nudge: { enabled: true, steps: [3, 7, 14], repeatEvery: 7 },
        passed_checkin: { enabled: true, steps: [10, 20, 30] },
        hot_push: { enabled: true, steps: [1, 3, 6, 10] },
      } },
      autoSend: { enabled: true, intents: ["offer_nudge", "passed_checkin", "hot_push", "checkin_due"] },
    } },
  } });
  // An offer out three weeks; a nudge went (stamped sent by updatedAt only),
  // they wrote back, we answered. And one draft from long before the window.
  ids.answered = (await seedOffer({ contactId: "c-answered", address: "101 Test Ave, Testville, WA 98000", status: "sent",
    sends: [{ ts: ago(21 * DAY), channel: "sms" }], pdfUrl: "https://example.test/a.pdf", createdAt: ago(22 * DAY) })).id;
  await seedDraft({ contactId: "c-answered", status: "sent", createdAt: ago(200 * DAY), sentAt: ago(200 * DAY), inbound: "an old text" });
  await seedDraft({ contactId: "c-answered", status: "sent", createdAt: ago(12 * DAY), updatedAt: ago(11 * DAY),
    outbound: { kind: "offer_nudge", offerId: ids.answered, text: "invented nudge", step: 7 } });
  await seedDraft({ contactId: "c-answered", status: "sent", createdAt: ago(5 * DAY), sentAt: ago(5 * DAY - HOUR), inbound: "still thinking it over", intent: "question", autoSent: true });

  // Our number floated by text (a sent realm check), nothing on the offer.
  ids.floated = (await seedOffer({ contactId: "c-floated", address: "202 Test Ave, Testville, WA 98000", status: "new",
    calc: { cash: 300000 }, createdAt: ago(6 * DAY) })).id;
  await seedDraft({ contactId: "c-floated", status: "sent", createdAt: ago(3 * DAY), updatedAt: ago(3 * DAY),
    outbound: { kind: "realm_check", offerId: ids.floated, text: "invented float" } });

  // Their text is waiting on a person.
  ids.held = (await seedOffer({ contactId: "c-held", address: "303 Test Ave, Testville, WA 98000", status: "sent",
    sends: [{ ts: ago(9 * DAY) }], pdfUrl: "https://example.test/b.pdf", createdAt: ago(10 * DAY) })).id;
  await seedDraft({ contactId: "c-held", status: "draft", createdAt: ago(1 * DAY), inbound: "what about the roof", intent: "question" });

  // Something already queued.
  ids.queued = (await seedOffer({ contactId: "c-queued", address: "404 Test Ave, Testville, WA 98000", status: "sent",
    sends: [{ ts: ago(8 * DAY) }], pdfUrl: "https://example.test/c.pdf", createdAt: ago(8 * DAY) })).id;
  await seedDraft({ contactId: "c-queued", status: "scheduled", createdAt: ago(2 * HOUR), sendAt: ahead(20 * HOUR),
    outbound: { kind: "offer_nudge", offerId: ids.queued, text: "invented queued nudge" } });

  // They opted out in a text.
  ids.optedOut = (await seedOffer({ contactId: "c-opted", address: "505 Test Ave, Testville, WA 98000", status: "sent",
    sends: [{ ts: ago(15 * DAY) }], pdfUrl: "https://example.test/d.pdf", createdAt: ago(15 * DAY) })).id;
  await seedDraft({ contactId: "c-opted", status: "dismissed", createdAt: ago(4 * DAY), inbound: "please remove me", intent: "opt_out" });

  // Annoyed, after we answered: the nudge re-anchors and threadHealth reads
  // the words of their newest texts.
  ids.annoyed = (await seedOffer({ contactId: "c-annoyed", address: "606 Test Ave, Testville, WA 98000", status: "sent",
    sends: [{ ts: ago(30 * DAY) }], pdfUrl: "https://example.test/e.pdf", createdAt: ago(30 * DAY) })).id;
  await seedDraft({ contactId: "c-annoyed", status: "sent", createdAt: ago(9 * DAY), sentAt: ago(9 * DAY),
    inbound: "how many times do I have to say it", intent: "question" });

  // A person answered by hand two days ago, on a draft made ten days ago:
  // only updatedAt says it is recent.
  ids.byHand = (await seedOffer({ contactId: "c-hand", address: "707 Test Ave, Testville, WA 98000", status: "sent",
    sends: [{ ts: ago(25 * DAY) }], pdfUrl: "https://example.test/f.pdf", createdAt: ago(25 * DAY) })).id;
  await seedDraft({ contactId: "c-hand", status: "sent", createdAt: ago(10 * DAY), updatedAt: ago(2 * DAY), sentAt: ago(2 * DAY),
    inbound: "send me the comps", intent: "question", answeredBy: "you" });

  // Last heard only on the timeline, and from GHL.
  ids.timeline = (await seedOffer({ contactId: "c-timeline", address: "808 Test Ave, Testville, WA 98000", status: "sent",
    sends: [{ ts: ago(4 * DAY) }], pdfUrl: "https://example.test/g.pdf", createdAt: ago(4 * DAY) })).id;
  await store.appendContactEvents(LOC, "c-timeline", [{ type: "text_summary", at: ago(3 * DAY), data: { inbound: "sounds good" } }]);

  seeded = ids;
  return ids;
}

test("opening offers shows the same next follow-up while reading a fraction of the drafts", async () => {
  await seed();
  const ghl = new Map([["c-timeline", { at: ago(1 * DAY), dir: "out" }]]);

  const before = await wholeDraftColumns({ offers: await readBook(), ghl });

  // What each read hands back, in bytes.
  const bytes = { whole: 0, trimmed: 0 };
  const whole = store.listReplyDrafts;
  const trimmed = store.listReplyDraftActivity;
  store.listReplyDrafts = async (...a) => { const r = await whole.apply(store, a); bytes.whole += JSON.stringify(r).length; return r; };
  store.listReplyDraftActivity = async (...a) => { const r = await trimmed.apply(store, a); bytes.trimmed += JSON.stringify(r).length; return r; };
  let after;
  try {
    after = await attachOfferListColumns({ store, locationId: LOC, offers: await readBook(), activity: true, next: true,
      ghlLastMessages: async () => ghl, now: NOW });
  } finally {
    store.listReplyDrafts = whole;
    store.listReplyDraftActivity = trimmed;
  }

  assert.deepEqual(columns(after), columns(before));
  assert.equal(bytes.whole, 0, "no whole draft is read");
  const wholeBytes = JSON.stringify(await store.listReplyDrafts(LOC, { limit: 4000 })).length;
  assert.ok(bytes.trimmed > 0 && bytes.trimmed * 10 < wholeBytes, `trimmed ${bytes.trimmed}B against ${wholeBytes}B whole`);

  // The fixture reaches the branches the trim could break.
  const kinds = Object.fromEntries(after.map((o) => [o.contactId, o.nextFollowUp?.kind]));
  assert.equal(kinds["c-held"], "reply_owed");
  assert.equal(kinds["c-queued"], "queued");
  assert.equal(kinds["c-opted"], "stopped");
  const reason = (c) => after.find((o) => o.contactId === c).nextFollowUp?.reason;
  assert.match(reason("c-annoyed"), /annoyed/, "the words of their text are read");
  assert.match(reason("c-hand"), /you have the thread/, "a person's answer two days ago is seen");
  assert.equal(kinds["c-answered"], "offer_nudge");
  assert.equal(after.find((o) => o.contactId === "c-answered").lastActivity?.machine, true, "the bot's own reply reads as the machine");
  assert.ok(after.find((o) => o.contactId === "c-floated").floatedAt, "the float by text is found");
  assert.equal(after.find((o) => o.contactId === "c-timeline").lastActivity?.source, "ghl");
});

test("the next follow-up read on its own (Line) gives the same answer trimmed as whole", async () => {
  await seed();
  const saved = (await store.getOfferSettings(LOC)) || {};
  const viaTrim = await attachNextFollowUps({ store, locationId: LOC, saved, offers: await readBook(), now: NOW });
  const since = new Date(NOW - 130 * DAY).toISOString();
  const wholeDrafts = await store.listReplyDrafts(LOC, { since, limit: 4000 });
  const viaWhole = await attachNextFollowUps({ store, locationId: LOC, saved, offers: await readBook(), drafts: wholeDrafts, now: NOW });
  assert.deepEqual(viaTrim.map((o) => o.nextFollowUp), viaWhole.map((o) => o.nextFollowUp));
});

test("the trimmed draft keeps every field the columns read, off the doc, and nothing heavy", () => {
  const row = draftActivityRow({
    id: "d1", locationId: LOC, contactId: "c1", status: "sent", createdAt: ago(DAY), updatedAt: ago(HOUR), sentAt: ago(HOUR),
    sendAt: null, autoSent: false, intent: "question", answeredBy: "you", inbound: "a question",
    outbound: { kind: "offer_nudge", offerId: "o1", text: "invented", step: 3 }, ...FAT,
  });
  assert.deepEqual(row, {
    id: "d1", locationId: LOC, contactId: "c1", status: "sent", createdAt: ago(DAY), updatedAt: ago(HOUR), sentAt: ago(HOUR),
    autoSent: false, intent: "question", answeredBy: "you", inbound: "a question",
    outbound: { kind: "offer_nudge", offerId: "o1", step: 3 },
  });
  assert.deepEqual(draftActivityRow({ id: "d2" }), { id: "d2" });
});

test("the Postgres read asks for the same fields as the file read, with every value bound", () => {
  for (const opts of [{ locationId: LOC }, { locationId: LOC, since: ago(DAY), limit: 4000 }]) {
    const { text, params } = draftActivityQuery(opts);
    const seen = [...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    assert.deepEqual([...new Set(seen)].sort((a, b) => a - b), params.map((_, i) => i + 1));
    assert.doesNotMatch(text, /limit \d/);
    for (const k of DRAFT_ACTIVITY_FIELDS) assert.match(text, new RegExp(`'${k}', doc->'${k}'`), k);
    for (const k of DRAFT_ACTIVITY_OUTBOUND) assert.match(text, new RegExp(`'${k}', doc #> '\\{outbound,${k}\\}'`), k);
    assert.doesNotMatch(text, /select doc\b/, "never the whole doc");
  }
});

test("the offers read uses the next follow-up's window", async () => {
  let asked = null;
  await readOfferListDrafts({ store: { listReplyDraftActivity: async (loc, opts) => { asked = opts; return []; } }, locationId: LOC, now: NOW });
  assert.equal(asked.since, new Date(NOW - 130 * DAY).toISOString());
  assert.equal(asked.limit, 4000);
});

test("a reload within the minute is answered from memory, and two at once read once", async () => {
  let t = 0;
  let reads = 0;
  const cache = createOffersListCache({ ttlMs: 60000, generation: () => 0, clock: () => t });
  const compute = async () => { reads++; await new Promise((r) => setTimeout(r, 5)); return { n: reads }; };
  const [a, b] = await Promise.all([cache.remember("loc", compute), cache.remember("loc", compute)]);
  assert.equal(reads, 1);
  assert.equal(a, b);
  t = 59000;
  assert.equal((await cache.remember("loc", compute)).n, 1);
  t = 60001;
  assert.equal((await cache.remember("loc", compute)).n, 2);
  assert.equal((await cache.remember("other-loc", compute)).n, 3, "each location keeps its own");
});

test("an offer written drops the kept answer at once", async () => {
  await seed();
  const cache = createOffersListCache({ ttlMs: 60000, generation: offerWriteGeneration });
  let reads = 0;
  const compute = async () => ++reads;
  assert.equal(await cache.remember(LOC, compute), 1);
  assert.equal(await cache.remember(LOC, compute), 1);
  const o = await store.getOffer(seeded.held);
  await store.updateOffer(o.id, { ...o, status: "no_response" });
  assert.equal(await cache.remember(LOC, compute), 2, "updateOffer");
  await store.createOffer({ locationId: LOC, contactId: "c-new", address: "909 Test Ave, Testville, WA 98000" }).then((n) => store.deleteOffer(n.id));
  assert.equal(await cache.remember(LOC, compute), 3, "createOffer and deleteOffer");
  await store.updateOffer(o.id, o);
});

test("a write that lands while the answer is being read leaves it stale", async () => {
  let gen = 0;
  const cache = createOffersListCache({ ttlMs: 60000, generation: () => gen });
  let reads = 0;
  const first = await cache.remember("loc", async () => { reads++; gen++; return "read before the write settled"; });
  assert.equal(first, "read before the write settled");
  assert.equal(await cache.remember("loc", async () => { reads++; return "fresh"; }), "fresh");
  assert.equal(reads, 2);
});

test("a read that fails is not kept", async () => {
  const cache = createOffersListCache({ ttlMs: 60000 });
  await assert.rejects(cache.remember("loc", async () => { throw new Error("db down"); }));
  assert.equal(await cache.remember("loc", async () => "ok"), "ok");
});

test("the Offers page's load is kept a minute, and an offer written shows on the next load", async () => {
  const { default: express } = await import("express");
  const { default: createOffersRouter } = await import("./routes/offers.js");
  const ROUTE_LOC = "loc-offers-list-route";
  const app = express();
  app.use(express.json());
  app.use("/api/offers", createOffersRouter({
    resolveLocation: () => ({ locationId: ROUTE_LOC, client: { call: async () => ({}) } }),
    uploadDir: process.env.DATA_DIR,
    publicBaseUrl: "http://127.0.0.1:1",
  }));
  const server = app.listen(0);
  try {
    const B = `http://127.0.0.1:${server.address().port}`;
    const get = async (q) => (await fetch(`${B}/api/offers?${q}`)).json();
    const made = await store.createOffer({ locationId: ROUTE_LOC, contactId: "c-route", address: "1 Route St, Testville, WA 98000",
      status: "sent", sends: [{ ts: new Date().toISOString() }] });
    const PAGE = "lean=1&limit=2000&activity=1&next=1";
    const first = await get(PAGE);
    assert.equal(first.activity, true);
    assert.equal(first.next, true);
    assert.equal(first.offers.length, 1);

    // A draft queued is not an offer write: the minute stands.
    await store.createReplyDraft({ locationId: ROUTE_LOC, contactId: "c-route", status: "scheduled",
      sendAt: new Date(Date.now() + DAY).toISOString(), outbound: { kind: "offer_nudge", offerId: made.id } });
    assert.deepEqual(await get(PAGE), first, "answered from memory");
    // The work pane's one-person read is never kept.
    assert.equal((await get("lean=1&limit=50&next=1&contact_id=c-route")).offers[0].nextFollowUp.kind, "queued");
    assert.equal((await get("lean=1&limit=2000&next=1")).offers[0].nextFollowUp.kind, "queued");

    // An offer written: the next load reads fresh.
    await store.updateOffer(made.id, { ...(await store.getOffer(made.id)), contactName: "Renamed" });
    const fresh = await get(PAGE);
    assert.equal(fresh.offers[0].nextFollowUp.kind, "queued");
    assert.notDeepEqual(fresh, first);
  } finally {
    server.close();
  }
});

// 2026-12-16 round 3 walk W5: Send in the offer form makes the letter first; closed without sending, the
// row is priced and nothing went out, so the float timer texts our number by itself (pipeline.js
// timerMoves; the same on origin/main). The row said "texts our number today" while sending was off on the
// server and Automation said "Waits for you". The row now carries what that text really does, as the
// Scheduled & sent tab reads it (follow-up-engine.js mechanismStatuses): goes by itself, or waits for you.
test("a priced offer nobody sent says its number text waits for you when it can't go by itself", async () => {
  const L = "loc-float-words";
  const seedFloat = async (settings) => {
    await store.saveOfferSettings(L, settings);
    const made = await store.createOffer({ locationId: L, contactId: "c-float", address: "909 Test Ave, Testville, WA 98000", status: "new",
      cashAmount: 300000, pdfUrl: "https://example.test/h.pdf",
      autoUnderwrite: { jobId: "j-float", draftOnly: true, held: ["ready for your comps — you price it"], finishedAt: ago(6 * HOUR), publishedAt: ago(1 * HOUR) },
      approved: { amount: 300000, at: ago(1 * HOUR), by: "publish" } });
    await store.updateOffer(made.id, { ...made, createdAt: ago(6 * HOUR) });
    return made.id;
  };
  const ai = (intents) => ({ conversationAi: { enabled: true,
    driver: { timers: { enabled: true, floatAfterHours: 4, goneQuietDays: 14 }, daytime: { enabled: true } },
    parties: { agent: { followUp: { enabled: true }, realmCheck: { enabled: true }, takeCheck: { enabled: true }, autoSend: { enabled: true, intents } } } } });
  const next = async (sendsEnabled) => (await attachOfferListColumns({ store, locationId: L, offers: await store.listOffers(L, { limit: 50, lean: true }),
    next: true, sendsEnabled, now: NOW })).find((o) => o.contactId === "c-float").nextFollowUp;

  await seedFloat(ai(["realm_check", "take_check"]));
  // Sending off on the server: the timer writes the text and it waits for you.
  const off = await next(false);
  assert.equal(off.kind, "float");
  assert.equal(off.who, "machine", "who stays as the shared rule decided it: the check-in pulse and the plan read it");
  assert.equal(off.waits, "drafts");
  // Sending on and our number on the list that sends itself: it goes by itself, as before.
  const on = await next(true);
  assert.equal(on.kind, "float");
  assert.equal(on.waits, undefined);
  // Sending on, but our number isn't on the list: it waits for you.
  await store.saveOfferSettings(L, ai(["offer_nudge"]));
  assert.equal((await next(true)).waits, "drafts");
});

/* ---------- 2026-12-30: Offers took 10 to 15 seconds to open ---------- */

// Timed on the live broker: 0.3s when the kept answer was current, 9.9s and
// 15.5s when it wasn't, and it rarely was (any offer written dropped it, and
// the machines write offers all day). 2 to 6 seconds of each read worked out
// every agent's last activity, ten pages of GHL conversations included, for a
// column the page stopped showing on 12-16.
test("opening Offers no longer works out every agent's last activity, and still knows which numbers went out by text", async () => {
  const ids = await seed();
  const asked = { activity: 0, ghl: 0 };
  const lastContactActivity = store.lastContactActivity;
  store.lastContactActivity = async (...a) => { asked.activity++; return lastContactActivity.apply(store, a); };
  let rows;
  try {
    rows = await attachOfferListColumns({ store, locationId: LOC, offers: await readBook(), next: true,
      ghlLastMessages: async () => { asked.ghl++; return new Map(); }, now: NOW });
  } finally {
    store.lastContactActivity = lastContactActivity;
  }
  assert.deepEqual(asked, { activity: 0, ghl: 0 }, "neither the timeline nor GHL is read");
  assert.ok(rows.every((o) => !("lastActivity" in o)));
  // The next step is the one the page had with both columns asked for.
  const both = await attachOfferListColumns({ store, locationId: LOC, offers: await readBook(), activity: true, next: true, now: NOW });
  assert.deepEqual(rows.map((o) => o.nextFollowUp), both.map((o) => o.nextFollowUp));
  // A float by text is a sent draft, not a field on the offer: the row's tab hangs on it.
  assert.ok(rows.find((o) => o.id === ids.floated).floatedAt, "the float by text is still found");
  assert.deepEqual(rows.map((o) => o.floatedAt), both.map((o) => o.floatedAt));
});

test("the page is handed the answer the broker has while a newer one is read behind it, once a minute at most", async () => {
  let t = 0;
  let gen = 0;
  let reads = 0;
  let release = null;
  const cache = createOffersListCache({ ttlMs: 60000, maxStaleMs: 600000, generation: () => gen, clock: () => t });
  const compute = async () => { const n = ++reads; if (release) await release; return { n }; };

  // Nothing kept: the first load waits for its read.
  assert.deepEqual(await cache.latest("loc", compute), { value: { n: 1 }, stale: false, refreshing: false, at: 0 });
  assert.deepEqual(await cache.latest("loc", compute), { value: { n: 1 }, stale: false, refreshing: false, at: 0 });

  // An offer written 30 seconds on: the same answer, said to be behind, and no new read.
  gen++; t = 30000;
  assert.deepEqual(await cache.latest("loc", compute), { value: { n: 1 }, stale: true, refreshing: false, at: 0 });
  assert.equal(reads, 1, "a kept answer stands for its minute");

  // Past the minute: the same answer at once, and one read behind it however many ask.
  t = 61000;
  let done;
  release = new Promise((r) => { done = r; });
  const [a, b] = await Promise.all([cache.latest("loc", compute), cache.latest("loc", compute)]);
  assert.deepEqual(a, { value: { n: 1 }, stale: true, refreshing: true, at: 0 });
  assert.deepEqual(b, a);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(reads, 2, "one read behind the page, not one per load");
  // Another offer written while that read is out: still one read at a time.
  gen++;
  assert.deepEqual(await cache.latest("loc", compute), { value: { n: 1 }, stale: true, refreshing: true, at: 0 });
  assert.equal(reads, 2);
  done(); release = null;
  await new Promise((r) => setTimeout(r, 5));

  // The newer answer is here. It was read before the last write, so it says so, and stands for its minute.
  t = 80000;
  assert.deepEqual(await cache.latest("loc", compute), { value: { n: 2 }, stale: true, refreshing: false, at: 61000 }, "and says when it was read");
  assert.equal(reads, 2);

  // Ten minutes with nobody on the page: too old to show, so the load waits for a fresh one.
  t = 61000 + 600000;
  assert.deepEqual(await cache.latest("loc", compute), { value: { n: 3 }, stale: false, refreshing: false, at: 661000 });

  // Anyone who didn't ask for the kept answer still gets a current one.
  gen++;
  assert.deepEqual(await cache.remember("loc", compute), { n: 4 });
});

test("a read behind the page that fails leaves the answer it had", async () => {
  let t = 0;
  const cache = createOffersListCache({ ttlMs: 60000, maxStaleMs: 600000, clock: () => t });
  assert.equal((await cache.latest("loc", async () => "first")).value, "first");
  t = 61000;
  const warn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(" "));
  try {
    assert.deepEqual(await cache.latest("loc", async () => { throw new Error("db down"); }), { value: "first", stale: true, refreshing: true, at: 0 });
    await new Promise((r) => setTimeout(r, 5));
  } finally { console.warn = warn; }
  assert.equal(warned.length, 1);
  assert.deepEqual(await cache.latest("loc", async () => "second"), { value: "first", stale: true, refreshing: true, at: 0 }, "the next load tries again");
  await new Promise((r) => setTimeout(r, 5));
  t = 62000;
  assert.equal((await cache.latest("loc", async () => "third")).value, "second");
});

test("an older read that lands late never replaces a newer one", async () => {
  let gen = 0;
  const cache = createOffersListCache({ ttlMs: 60000, generation: () => gen });
  let finishOld;
  const old = cache.remember("loc", () => new Promise((r) => { finishOld = () => r("old"); }));
  await new Promise((r) => setTimeout(r, 2));
  gen++;
  assert.equal(await cache.remember("loc", async () => "new"), "new");
  finishOld();
  assert.equal(await old, "old");
  assert.equal(await cache.remember("loc", async () => "newer still"), "new");
});

test("the page's two reads of the book at once are one read, and a write between two reads is two", async () => {
  let gen = 0;
  let reads = 0;
  const share = createSharedRead({ generation: () => gen });
  const compute = async () => { reads++; await new Promise((r) => setTimeout(r, 5)); return [{ id: "o1" }]; };
  const [a, b] = await Promise.all([share("loc", compute), share("loc", compute)]);
  assert.equal(reads, 1);
  assert.equal(a, b);
  // Nothing is kept once it lands.
  await share("loc", compute);
  assert.equal(reads, 2);
  // An offer written while a read is out: the next asker reads again.
  const first = share("loc", compute);
  gen++;
  const second = share("loc", compute);
  await Promise.all([first, second]);
  assert.equal(reads, 4);
  await assert.rejects(share("loc", async () => { throw new Error("db down"); }));
  assert.deepEqual(await share("loc", async () => "ok"), "ok");
});

test("Offers opens on the answer the broker has; its rows, read beside it, show an offer written since", async () => {
  const { default: express } = await import("express");
  const { default: createOffersRouter } = await import("./routes/offers.js");
  const ROUTE_LOC = "loc-offers-list-stale";
  const app = express();
  app.use(express.json());
  app.use("/api/offers", createOffersRouter({
    resolveLocation: () => ({ locationId: ROUTE_LOC, client: { call: async () => { throw new Error("GHL is not read for this page"); } } }),
    uploadDir: process.env.DATA_DIR,
    publicBaseUrl: "http://127.0.0.1:1",
  }));
  const server = app.listen(0);
  try {
    const B = `http://127.0.0.1:${server.address().port}`;
    const get = async (q) => (await fetch(`${B}/api/offers?${q}`)).json();
    const made = await store.createOffer({ locationId: ROUTE_LOC, contactId: "c-stale", address: "1 Stale St, Testville, WA 98000",
      status: "sent", sends: [{ ts: new Date().toISOString() }] });
    await store.createReplyDraft({ locationId: ROUTE_LOC, contactId: "c-stale", status: "scheduled",
      sendAt: new Date(Date.now() + DAY).toISOString(), outbound: { kind: "offer_nudge", offerId: made.id } });
    const PAGE = "lean=1&limit=2000&next=1&stale=ok";
    const ROWS = "lean=1&limit=2000";

    // The page's two reads, at once.
    const [rows, first] = await Promise.all([get(ROWS), get(PAGE)]);
    assert.equal(first.next, true);
    assert.ok(!("activity" in first) && !("stale" in first));
    assert.equal(first.offers[0].nextFollowUp.kind, "queued");
    assert.ok(!("lastActivity" in first.offers[0]));
    // The rows alone carry no column, though the two shared one read of the book.
    assert.equal(rows.offers.length, 1);
    assert.ok(!("nextFollowUp" in rows.offers[0]) && !("floatedAt" in rows.offers[0]));

    // An offer written: the page is handed what the broker has, said to be behind...
    await store.updateOffer(made.id, { ...(await store.getOffer(made.id)), status: "countered" });
    const behind = await get(PAGE);
    assert.equal(behind.stale, true);
    assert.ok(behind.ageMs >= 0 && behind.ageMs < 60000, "and says how long ago it was read");
    assert.ok(!("refreshing" in behind), "under a minute old: it stands, nothing is read behind it");
    assert.deepEqual(behind.offers, first.offers);
    // ...and its rows, never kept, are as they are now.
    assert.equal((await get(ROWS)).offers[0].status, "countered");
    // Anyone who doesn't ask for the kept answer waits for a current one.
    const current = await get("lean=1&limit=2000&next=1");
    assert.equal(current.offers[0].status, "countered");
    assert.ok(!("stale" in current));
  } finally {
    server.close();
  }
});

// 2026-12-30, later: the first open after a deploy still waited 15 seconds
// for the next steps, and so did one after ten minutes with nobody on the page.

test("the first open after a restart doesn't wait on the whole read: the broker has read it already", async () => {
  let t = 0;
  let gen = 0;
  let reads = 0;
  const cache = createOffersListCache({ generation: () => gen, clock: () => t });
  const compute = async () => ({ n: ++reads });

  // At start nothing is kept, so the broker reads.
  assert.equal(await cache.warm("loc", compute), true);
  // The page, five seconds on: that answer, and no read of its own.
  t = 5000;
  assert.deepEqual(await cache.latest("loc", compute), { value: { n: 1 }, stale: false, refreshing: false, at: 0 });
  assert.equal(reads, 1);

  // Under a minute old it stands, even with an offer written since.
  gen++; t = 30000;
  assert.equal(await cache.warm("loc", compute), false);
  assert.equal(reads, 1);

  // Fifteen minutes with nobody on the page: the broker reads again.
  t = OFFERS_BOOK_WARM_MS;
  assert.equal(await cache.warm("loc", compute), true);
  assert.equal(reads, 2);
  // Opened just before the next of those reads: answered at once, a newer one read behind it.
  t = 2 * OFFERS_BOOK_WARM_MS - 1000;
  assert.deepEqual(await cache.latest("loc", compute), { value: { n: 2 }, stale: true, refreshing: true, at: OFFERS_BOOK_WARM_MS });
});

test("one of the broker's own reads missed still leaves the page an answer", () => {
  assert.ok(OFFERS_LIST_STALE_MS > 2 * OFFERS_BOOK_WARM_MS, "the kept answer outlives two of the broker's reads");
});

test("the broker's own read never runs beside another, and the page opened during it shares it", async () => {
  let reads = 0;
  let done;
  const held = new Promise((r) => { done = r; });
  const cache = createOffersListCache({ clock: () => 0 });
  const compute = async () => { const n = ++reads; await held; return { n }; };
  const first = cache.warm("loc", compute);
  const second = cache.warm("loc", compute);
  const page = cache.latest("loc", compute);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(reads, 1);
  done();
  assert.equal(await second, false, "the second is told there was nothing to start");
  assert.equal(await first, true);
  assert.deepEqual((await page).value, { n: 1 });
});

test("one location's read failing doesn't stop the next location's, and the log line carries no contact", async () => {
  const lines = [];
  const read = [];
  const out = await warmOfferBooks({
    locationIds: ["loc-a", "loc-b"],
    warm: async ({ locationId }) => {
      if (locationId === "loc-a") throw new Error("could not reach agent@example.com at +12065550100");
      read.push(locationId);
      return true;
    },
    log: (line) => lines.push(line),
  });
  assert.deepEqual(read, ["loc-b"]);
  assert.deepEqual(out.map((r) => [r.locationId, r.read]), [["loc-a", false], ["loc-b", true]]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /loc-a/);
  assert.ok(!/example\.com|5550100/.test(lines[0]), "an error's text is scrubbed before it is logged");
});

test("the answer the broker read for itself is the one the Offers page asks for", async () => {
  const { default: express } = await import("express");
  const { default: createOffersRouter } = await import("./routes/offers.js");
  const ROUTE_LOC = "loc-offers-list-warm";
  const app = express();
  app.use(express.json());
  const router = createOffersRouter({
    resolveLocation: () => ({ locationId: ROUTE_LOC, client: { call: async () => { throw new Error("GHL is not read for this page"); } } }),
    uploadDir: process.env.DATA_DIR,
    publicBaseUrl: "http://127.0.0.1:1",
  });
  app.use("/api/offers", router);
  const server = app.listen(0);
  try {
    const B = `http://127.0.0.1:${server.address().port}`;
    const get = async (q) => (await fetch(`${B}/api/offers?${q}`)).json();
    const made = await store.createOffer({ locationId: ROUTE_LOC, contactId: "c-warm", address: "1 Warm St, Testville, WA 98000",
      status: "sent", sends: [{ ts: new Date().toISOString() }] });
    await store.createReplyDraft({ locationId: ROUTE_LOC, contactId: "c-warm", status: "scheduled",
      sendAt: new Date(Date.now() + DAY).toISOString(), outbound: { kind: "offer_nudge", offerId: made.id } });

    // The broker's read at start, before anyone has opened the page.
    assert.equal(await router.warmOfferBook({ locationId: ROUTE_LOC }), true);
    // An offer is written, then the page opens (messaging-app/src/api.js
    // getOfferBook): it is handed the broker's read, which is how we know the
    // page did not wait on one of its own.
    await store.updateOffer(made.id, { ...(await store.getOffer(made.id)), status: "countered" });
    const page = await get("limit=2000&lean=1&next=1&stale=ok");
    assert.equal(page.stale, true);
    assert.equal(page.offers[0].status, "sent");
    assert.equal(page.offers[0].nextFollowUp.kind, "queued");
    assert.ok(!("lastActivity" in page.offers[0]));
    // Its rows, read beside it, are as they are now.
    assert.equal((await get("limit=2000&lean=1")).offers[0].status, "countered");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// 2026-12-31: the rows themselves took 1.7 to 4 seconds on the live broker,
// all of it the lean query over the whole book, on every open.

/** A stand-in store: rows by id, and counts of what was asked of it. */
function fakeBook(rows) {
  const by = new Map(rows.map((o) => [o.id, { ...o }]));
  const asked = { whole: 0, ids: [] };
  let gen = 0;
  const log = [];
  return {
    asked, by,
    write(id, row) { if (row) by.set(id, row); else by.delete(id); gen++; log.push({ gen, id }); },
    deps: {
      load: async (loc, limit) => { asked.whole++; return [...by.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit); },
      loadIds: async (loc, ids) => { asked.ids.push([...ids].sort()); return ids.map((id) => by.get(id)).filter(Boolean); },
      generation: () => gen,
      writesSince: (g) => ({ ids: [...new Set(log.filter((w) => w.gen > g).map((w) => w.id))], complete: true }),
    },
  };
}
const row = (id, day, extra = {}) => ({ id, createdAt: `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`, status: "sent", ...extra });

test("an offer written shows on the next read without the whole book being read again", async () => {
  const f = fakeBook([row("a", 3), row("b", 2), row("c", 1)]);
  const book = createLeanBook(f.deps);
  assert.deepEqual((await book.rows("loc")).map((o) => o.id), ["a", "b", "c"]);
  assert.deepEqual((await book.rows("loc")).map((o) => o.id), ["a", "b", "c"]);
  assert.equal(f.asked.whole, 1, "the second open reads nothing");
  assert.deepEqual(f.asked.ids, []);

  f.write("b", row("b", 2, { status: "countered" }));
  const after = await book.rows("loc");
  assert.deepEqual(after.map((o) => [o.id, o.status]), [["a", "sent"], ["b", "countered"], ["c", "sent"]]);
  assert.equal(f.asked.whole, 1, "the book is not read again");
  assert.deepEqual(f.asked.ids, [["b"]], "only the offer written is");
  await book.rows("loc");
  assert.deepEqual(f.asked.ids, [["b"]], "and it is read once");
});

test("a new offer goes in newest first, and a deleted one leaves the kept book", async () => {
  const f = fakeBook([row("a", 3), row("b", 2)]);
  const book = createLeanBook({ ...f.deps, limit: 3 });
  const first = await book.rows("loc");
  f.write("n", row("n", 9));
  f.write("a", null);
  f.write("m", row("m", 1));
  assert.deepEqual((await book.rows("loc")).map((o) => o.id), ["n", "b", "m"]);
  assert.deepEqual(first.map((o) => o.id), ["a", "b"], "the rows already handed out are not changed under their reader");
  // Never more than the newest `limit`: what the whole read would have given.
  f.write("z", row("z", 8));
  assert.deepEqual((await book.rows("loc")).map((o) => o.id), ["n", "z", "b"]);
  assert.equal(f.asked.whole, 1);
});

test("an offer written for another location, or one the log names that is not there, changes nothing", async () => {
  const f = fakeBook([row("a", 3)]);
  const book = createLeanBook(f.deps);
  const first = await book.rows("loc");
  // The log names every offer written, whichever location's it is.
  f.write("elsewhere", null);
  assert.equal(await book.rows("loc"), first, "the same rows, not a copy");
  assert.deepEqual(f.asked.ids, [["elsewhere"]]);
  assert.equal(f.asked.whole, 1);
});

test("when the write log can't say what changed, or the book is old, the whole book is read", async () => {
  let t = 0;
  const f = fakeBook([row("a", 3)]);
  let complete = true;
  const since = f.deps.writesSince;
  const book = createLeanBook({ ...f.deps, clock: () => t, writesSince: (g) => ({ ...since(g), complete }) });
  await book.rows("loc");
  // The log no longer reaches back to our read.
  complete = false;
  f.write("b", row("b", 5));
  assert.deepEqual((await book.rows("loc")).map((o) => o.id), ["b", "a"]);
  assert.equal(f.asked.whole, 2);
  assert.deepEqual(f.asked.ids, []);
  complete = true;
  // More rows written than a patch is worth.
  for (let i = 0; i <= LEAN_BOOK_PATCH_MAX; i++) f.write(`w${i}`, row(`w${i}`, 6));
  await book.rows("loc");
  assert.equal(f.asked.whole, 3);
  // Nothing written, but the book is past its age.
  t = LEAN_BOOK_MAX_AGE_MS;
  await book.rows("loc");
  assert.equal(f.asked.whole, 4);
  // And the broker's own read is always whole.
  await book.reload("loc");
  assert.equal(f.asked.whole, 5);
});

test("an offer written while the changed rows are being read is read on the next open", async () => {
  const f = fakeBook([row("a", 3), row("b", 2)]);
  const loadIds = f.deps.loadIds;
  let during = null;
  const book = createLeanBook({ ...f.deps, loadIds: async (loc, ids) => { const got = await loadIds(loc, ids); during?.(); during = null; return got; } });
  await book.rows("loc");
  f.write("a", row("a", 3, { status: "countered" }));
  during = () => f.write("b", row("b", 2, { status: "passed" }));
  // Two opens at once: one after the other, never two patches of one book.
  const [one, two] = await Promise.all([book.rows("loc"), book.rows("loc")]);
  assert.equal(one.find((o) => o.id === "a").status, "countered");
  assert.equal(two.find((o) => o.id === "b").status, "passed");
  assert.equal(f.asked.whole, 1);
});

test("a read that fails is not kept, and the next one reads again", async () => {
  const f = fakeBook([row("a", 3)]);
  let fail = true;
  const load = f.deps.load;
  const book = createLeanBook({ ...f.deps, load: async (...a) => { if (fail) throw new Error("db down"); return load(...a); } });
  await assert.rejects(book.rows("loc"), /db down/);
  fail = false;
  assert.deepEqual((await book.rows("loc")).map((o) => o.id), ["a"]);
});

test("the store says which offers were written since a read, a swapped review draft included", async () => {
  const LOG_LOC = "loc-offers-write-log";
  const start = offerWriteGeneration();
  const a = await store.createOffer({ locationId: LOG_LOC, contactId: "c-log", address: "1 Log St, Testville, WA 98000", status: "draft" });
  const b = await store.createOffer({ locationId: LOG_LOC, contactId: "c-log", address: "2 Log St, Testville, WA 98000", status: "sent" });
  const mid = offerWriteGeneration();
  assert.deepEqual(offerWritesSince(start), { ids: [b.id, a.id], complete: true });
  await store.updateOffer(b.id, { ...b, status: "countered" });
  await store.updateOffer(b.id, { ...b, status: "hot" });
  const draft = await store.getOffer(a.id);
  assert.equal(await store.replaceReviewDraft(draft, { ...draft, cashAmount: 123000 }), true);
  assert.deepEqual(offerWritesSince(mid).ids.sort(), [a.id, b.id].sort(), "each offer once, however often it was written");
  const last = offerWriteGeneration();
  await store.deleteOffer(a.id);
  assert.deepEqual(offerWritesSince(last), { ids: [a.id], complete: true });
  assert.deepEqual(offerWritesSince(offerWriteGeneration()), { ids: [], complete: true });

  // The rows it then asks for are the rows the whole read gives.
  const whole = await store.listOffers(LOG_LOC, { limit: 2000, lean: true });
  assert.deepEqual(await store.listOffersByIds(LOG_LOC, [b.id, a.id, "not-an-offer"], { lean: true }), whole.filter((o) => o.id === b.id));
  assert.deepEqual(await store.listOffersByIds("another-location", [b.id], { lean: true }), []);

  // Past what the log holds, it says so.
  for (let i = 0; i <= OFFER_WRITE_LOG_MAX; i++) await store.updateOffer(b.id, { ...b, n: i });
  assert.equal(offerWritesSince(last).complete, false);
  assert.equal(offerWritesSince(offerWriteGeneration() - 5).complete, true);
});

test("the Offers rows are answered from the kept book, and still show every offer written, added or deleted", async () => {
  const { default: express } = await import("express");
  const { default: createOffersRouter } = await import("./routes/offers.js");
  const ROUTE_LOC = "loc-offers-list-kept-rows";
  const app = express();
  app.use(express.json());
  app.use("/api/offers", createOffersRouter({
    resolveLocation: () => ({ locationId: ROUTE_LOC, client: { call: async () => { throw new Error("GHL is not read for this page"); } } }),
    uploadDir: process.env.DATA_DIR,
    publicBaseUrl: "http://127.0.0.1:1",
  }));
  const server = app.listen(0);
  const whole = store.listOffers;
  let wholeReads = 0;
  store.listOffers = async function counted(loc, opts = {}) { if (loc === ROUTE_LOC && !opts.contactId) wholeReads++; return whole.call(this, loc, opts); };
  try {
    const B = `http://127.0.0.1:${server.address().port}`;
    const rows = async (q = "lean=1&limit=2000") => (await (await fetch(`${B}/api/offers?${q}`)).json()).offers;
    const one = await store.createOffer({ locationId: ROUTE_LOC, contactId: "c-kept", address: "1 Kept St, Testville, WA 98000", status: "sent", sends: [{ ts: new Date().toISOString() }] });
    assert.deepEqual((await rows()).map((o) => o.id), [one.id]);
    assert.equal(wholeReads, 1);

    await store.updateOffer(one.id, { ...(await store.getOffer(one.id)), status: "countered" });
    await new Promise((r) => setTimeout(r, 5));
    const two = await store.createOffer({ locationId: ROUTE_LOC, contactId: "c-kept-2", address: "2 Kept St, Testville, WA 98000", status: "draft" });
    assert.deepEqual((await rows()).map((o) => [o.id, o.status]), [[two.id, "draft"], [one.id, "countered"]]);
    // A second offer on the same house: the older row is marked replaced, as a whole read marks it.
    await new Promise((r) => setTimeout(r, 5));
    const newer = await store.createOffer({ locationId: ROUTE_LOC, contactId: "c-kept", address: "1 Kept St, Testville, WA 98000", status: "sent", cashAmount: 250000, sends: [{ ts: new Date().toISOString() }] });
    const marked = await rows();
    assert.equal(marked.find((o) => o.id === one.id).supersededBy?.id, newer.id);
    // (Each row's type is worked out per read, not stored: shared/offer-type.js.)
    assert.deepEqual(marked.map(({ type: _t, ...o }) => o), annotateCurrent(await whole.call(store, ROUTE_LOC, { limit: 2000, lean: true })), "the same answer as reading the whole book");
    assert.ok(marked.every((o) => o.type === "agent"));
    // A smaller ask is the newest of the same book.
    assert.deepEqual((await rows("lean=1&limit=2")).map((o) => o.id), [newer.id, two.id]);

    await store.deleteOffer(two.id);
    assert.deepEqual((await rows()).map((o) => o.id), [newer.id, one.id]);
    assert.equal(wholeReads, 1, "the whole book was read once, on the first open");
  } finally {
    store.listOffers = whole;
    await new Promise((r) => server.close(r));
  }
});
