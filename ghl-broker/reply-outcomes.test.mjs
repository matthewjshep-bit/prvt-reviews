// reply-outcomes.test.mjs — the nightly read of what came of each text the
// bot sent (audit 2026-12-10, L1, L8, BOTOUT-7).
//
// What would go wrong without these:
//   - the read would run while switched off (it ships off)
//   - it would run twice a night, or a run a deploy killed would lose the night
//   - a night's run would overwrite the history instead of adding its day,
//     so no change could be measured against the weeks before it
//   - a failed night would wipe the card the page shows
//
//   node --test reply-outcomes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { maybeRunReplyOutcomes, runReplyOutcomes, storedReplyOutcomes, CURSOR_NAME, _resetInFlight } from "./reply-outcomes.js";
import { pacificDay } from "./shared/reply-outcomes.js";

const NOW = Date.parse("2026-12-10T13:00:00Z"); // 5am Pacific
const HOUR = 3600000;
const DAY = 24 * HOUR;
const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();
const ON = { conversationAi: { outcomes: { enabled: true } } };

function fakeStore({ drafts = [], events = [], offers = [], held = 7 } = {}) {
  const cursors = new Map();
  const reads = { ledger: 0, events: 0 };
  return {
    reads, cursors,
    async listReplyDraftLedger(loc, { since }) { reads.ledger++; return drafts.filter((d) => d.createdAt >= since); },
    async listContactEventsSince(loc, since, { types }) { reads.events++; return events.filter((e) => e.at >= since && types.includes(e.type)); },
    async listOffers() { return offers; },
    async countReplyDrafts(loc, { status }) { return status === "draft" ? held : 0; },
    async getJobCursor(loc, name) { return cursors.get(`${loc}:${name}`) || null; },
    async setJobCursor(loc, name, v) { cursors.set(`${loc}:${name}`, JSON.parse(JSON.stringify(v))); },
  };
}

const sent = (id, contactId, hoursAgo, over = {}) => ({ id, contactId, status: "sent", sentAt: at(hoursAgo), createdAt: at(hoursAgo + 0.1), autoSent: true,
  party: "agent", intent: "question", hasInbound: true, promptVersion: "pabc", ...over });

test("the nightly read of what came of the bot's texts does nothing while it is switched off", async () => {
  _resetInFlight();
  const store = fakeStore({ drafts: [sent("d1", "c1", 100)] });
  assert.equal(await maybeRunReplyOutcomes({ store, locationId: "L", saved: {}, now: NOW }), null);
  assert.equal(store.reads.ledger, 0, "nothing is read");
  assert.equal(store.cursors.size, 0, "no cursor is written");
});

test("switched on, it reads once a night at 5am and keeps the card, today's held count and each whole day", async () => {
  _resetInFlight();
  const drafts = [
    sent("d1", "c1", 5 * 24), { id: "a1", contactId: "c1", status: "superseded", createdAt: at(5 * 24 - 3), party: "agent", intent: "new_property", hasInbound: true },
    sent("d2", "c2", 5 * 24), sent("d3", "c3", 5 * 24),
  ];
  const events = [{ id: "e1", type: "hand_reply", contactId: "c3", at: at(5 * 24 - 1), data: { via: "ghl" } }];
  const store = fakeStore({ drafts, events });
  const early = await maybeRunReplyOutcomes({ store, locationId: "L", saved: ON, now: NOW - 2 * HOUR });
  assert.equal(early, null, "3am is not its hour");
  const r = await maybeRunReplyOutcomes({ store, locationId: "L", saved: ON, now: NOW });
  assert.equal(r.ran, true);
  assert.equal(r.scored, 3);
  const doc = store.cursors.get(`L:${CURSOR_NAME}`).doc;
  assert.equal(doc.run, undefined, "the run is off the cursor once it is done");
  assert.deepEqual(doc.last.card.byParty.agent.question, { ...doc.last.card.byParty.agent.question, n: 3, useful: 1, override: 1, silence: 1 });
  const fiveAgo = doc.history.find((h) => h.day === pacificDay(NOW - 5 * DAY));
  assert.deepEqual(fiveAgo.out.all, [3, 1, 0, 1, 0, 0, 0]);
  assert.equal(fiveAgo.machine, 3);
  assert.equal(fiveAgo.hand, 1);
  assert.equal(doc.history.at(-1).day, pacificDay(NOW));
  assert.equal(doc.history.at(-1).held, 7, "today's row carries the held replies waiting");
  assert.equal(await maybeRunReplyOutcomes({ store, locationId: "L", saved: ON, now: NOW + HOUR }), null, "once a night");
  assert.equal(store.reads.ledger, 1);
});

test("the next night adds its day to the history instead of replacing it", async () => {
  _resetInFlight();
  const store = fakeStore({ drafts: [sent("d1", "c1", 5 * 24)] });
  const old = { day: pacificDay(NOW - 60 * DAY), out: { all: [10, 2, 0, 1, 0], byIntent: {} }, machine: 10, person: 0, hand: 1, numbersOut: 2 };
  await store.setJobCursor("L", CURSOR_NAME, { at: at(24), doc: { lastDaily: at(24), tries: 1, history: [old], last: null } });
  await maybeRunReplyOutcomes({ store, locationId: "L", saved: ON, now: NOW });
  const { history } = store.cursors.get(`L:${CURSOR_NAME}`).doc;
  assert.deepEqual(history[0], old, "a day the read no longer covers keeps what it was given");
  assert.ok(history.length >= 2);
});

test("a failed night keeps the last card and the history, and asks for a retry", async () => {
  _resetInFlight();
  const store = fakeStore();
  const last = { at: at(24), status: "done", card: { n: 5 } };
  await store.setJobCursor("L", CURSOR_NAME, { at: at(24), doc: { lastDaily: at(24), tries: 1, history: [{ day: "2026-12-01", held: 3 }], last } });
  const r = await maybeRunReplyOutcomes({ store, locationId: "L", saved: ON, now: NOW, deps: { build: async () => { throw new Error("read timed out"); } } });
  assert.equal(r.ran, false);
  const doc = store.cursors.get(`L:${CURSOR_NAME}`).doc;
  assert.equal(doc.failed, true);
  assert.equal(doc.last.card.n, 5);
  assert.equal(doc.history.length, 1);
  const kept = await storedReplyOutcomes({ store, locationId: "L" });
  assert.equal(kept.status, "error");
  assert.equal(kept.card.n, 5);
});

test("the read takes the lean ledger, not the 1,000 whole drafts the history page reads", async () => {
  const drafts = Array.from({ length: 1500 }, (_, i) => sent(`d${i}`, `c${i}`, 80 + (i % 400)));
  const store = fakeStore({ drafts });
  const { card } = await runReplyOutcomes({ store, locationId: "L", now: NOW });
  assert.equal(card.n, 1500);
  assert.equal(card.capped, false);
});

// The nightly read asked the timeline for three of our send types, so a
// follow-up, an offer or a check-in between a bot reply and the answer was
// never read, and the answer went to the reply (review, 2026-12-10).
test("the nightly read sees the follow-up text, so an answer to it is not the bot reply's", async () => {
  const drafts = [sent("d1", "c1", 100), { id: "a1", contactId: "c1", status: "superseded", createdAt: at(90), party: "agent", intent: "new_property", hasInbound: true }];
  const events = [{ id: "f1", type: "follow_up_sent", contactId: "c1", at: at(95), data: { kind: "offer", step: 1 } }];
  const { card } = await runReplyOutcomes({ store: fakeStore({ drafts, events }), locationId: "L", now: NOW });
  assert.equal(card.byParty.agent.question.useful, 0);
  assert.equal(card.byParty.agent.question.silence, 1);
});
