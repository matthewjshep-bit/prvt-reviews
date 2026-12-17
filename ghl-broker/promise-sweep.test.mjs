// promise-sweep.test.mjs — the promises the bot makes, kept or said so.

import test from "node:test";
import assert from "node:assert/strict";
import { runPromiseSweep, maybeRunPromiseSweep, settlePromise, localHour, notePromiseInHandText } from "./promise-sweep.js";
import { detectPromise, PROMISE_DUE_HOURS } from "./shared/follow-up.js";
import { normalizeConversationAi } from "./shared/conversation-ai.js";
import { buildPipeline } from "./shared/pipeline.js";

const HOUR = 3600000;
// 2026-09-14 20:00 UTC = 1pm Pacific.
const NOW = Date.parse("2026-09-14T20:00:00Z");
const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();
const SAVED = { aiApiKey: "k", conversationAi: normalizeConversationAi({ enabled: true, parties: { agent: { followUp: { enabled: true } } } }) };

const fakeStore = ({ events = [], drafts = [], offers = [] } = {}) => {
  const rows = [...events];
  return {
    events: rows,
    async listContactEventsSince(_loc, since, { types = null } = {}) {
      return rows.filter((e) => e.at >= since && (!types || types.includes(e.type)));
    },
    async appendContactEvents(_loc, contactId, add) {
      let inserted = 0;
      for (const r of add) {
        if (r.dedupeKey && rows.some((e) => e.contactId === contactId && e.dedupeKey === r.dedupeKey)) continue;
        rows.push({ ...r, contactId });
        inserted++;
      }
      return { inserted, skipped: add.length - inserted };
    },
    async getContactProfile() { return null; },
    async upsertContactProfile() { return {}; },
    async listReplyDrafts(_loc, { contactId, status } = {}) {
      return drafts.filter((d) => (!contactId || d.contactId === contactId) && (!status || d.status === status));
    },
    async listOffers(_loc, { contactId } = {}) { return offers.filter((o) => !contactId || o.contactId === contactId); },
    async getReplyDraft(id) { return drafts.find((d) => d.id === id) || null; },
  };
};

const promise = (hoursAgo, over = {}) => ({
  id: `p${hoursAgo}`, contactId: "c1", type: "promise_made", at: at(hoursAgo), address: "83 Olympic Dr NW, Shoreline, WA 98177",
  ref: "d1", dedupeKey: `promise_made:d${hoursAgo}`,
  data: { what: "number", draftId: `d${hoursAgo}`, dueAt: new Date(Date.parse(at(hoursAgo)) + PROMISE_DUE_HOURS * HOUR).toISOString(),
    text: "Good to know the bones are solid. I'll run it past my underwriting team today and get back to you." },
  ...over,
});

const starter = () => {
  const calls = [];
  const replies = [];
  return { calls, replies, startProactive: async (args) => { calls.push(args); return { job: { id: `j${calls.length}` } }; },
    startReply: async (args) => { replies.push(args); return { job: { id: `r${replies.length}` } }; } };
};

/* ---------- detecting a promise ---------- */

test("today's promises read as promises, and today's plain replies don't", () => {
  assert.equal(detectPromise("Let me run this by my underwriting team today and get back to you with a number."), "number");
  assert.equal(detectPromise("Should have a number back to you today."), "number");
  assert.equal(detectPromise("Still on my radar. Let me get the numbers rerun today and I'll come back with a firm figure rather than guess at it."), "number");
  assert.equal(detectPromise("Good to know the bones are solid. I'll run it past my underwriting team today and get back to you."), "number");
  assert.equal(detectPromise("Fair point on the ADU. Let me run it by my partner and get back to you this afternoon."), "answer");
  assert.equal(detectPromise("Good question on the due diligence piece. Let me run it by my partner and come back to you today with exactly how we'd structure it."), "answer");
  assert.equal(detectPromise("Sounds good, catch you Wednesday. Anything that needs real work, send it my way."), null);
  assert.equal(detectPromise("Ran the Bateman numbers. As-is with a quick close we could likely do around 600k."), null);
});

test("saying we'll have it over today is a promise of the written offer", () => {
  assert.equal(detectPromise("Totally understand. I can have it over today so you have it on file."), "paper");
  assert.equal(detectPromise("Sounds good, I'll send it over this afternoon."), "paper");
  assert.equal(detectPromise("Great — I'll send our written offer over shortly."), "paper");
  assert.equal(detectPromise("We'll get our offer in today."), "paper");
  assert.equal(detectPromise("I'll have our offer to you by 3."), "paper");
  assert.equal(detectPromise("Let me send over the formal offer now."), "paper");
  assert.equal(detectPromise("Feel free to send it over when you get a chance."), null, "asks them");
  assert.equal(detectPromise("Let me run it by underwriting and I'll send it over."), "number", "a number first");
});

// 2026-10-14: promises in real threads that read as a mere "answer", so
// nothing held them as a number we owed.
test("the ways we promise a number in real threads all read as a number", () => {
  assert.equal(detectPromise("Thanks, I'll come back to you today with a number."), "number");
  assert.equal(detectPromise("Will have a number for you this afternoon."), "number");
  assert.equal(detectPromise("Got the photos. Let me run it and get back to you."), "number");
  assert.equal(detectPromise("Numbers are with my team right now. I'll come back to you today with where we'd land on it."), "number");
  assert.equal(detectPromise("Appreciate that. Before we set up a time, let me run the numbers on 12 Elm St with my team so nobody's time gets wasted. I'll come back to you today with where we'd be."), "number");
  assert.equal(detectPromise("Thanks Pat, I'll run both of these by my underwriting team today and get back to you."), "number");
  assert.equal(detectPromise("Let me re-run it with the higher rehab number before I throw one out. I'll come back to you today with where we land."), "number");
  assert.equal(detectPromise("Great, I'll send the LOI over this afternoon."), "paper");
  assert.equal(detectPromise("Let's get it in front of them then. I'll send our letter of intent over today."), "paper");
  // A partner question stays an answer (the answer box keeps it).
  assert.equal(detectPromise("Still interested. 608 is where our numbers landed. Let me run it by my partner and get back to you today on whether there's any room."), "answer");
  assert.equal(detectPromise("Let me confirm a closing date and come back to you this afternoon."), "answer");
});

test("a number you promised by hand is owed on Today, and a price you text keeps it — no machine text in your name", async () => {
  const store = fakeStore();
  const r = await notePromiseInHandText({ store, locationId: "L", contactId: "c1", text: "Thanks Pat, I'll get back to you today with a number on it.", at: at(50) });
  assert.equal(r.made, true);
  const made = store.events.find((e) => e.type === "promise_made");
  assert.equal(made.data.by, "you");
  assert.equal(made.data.text, undefined, "the words stay in GHL");
  // The sweep never texts "still working on it" for you.
  const st = starter();
  const swept = await runPromiseSweep({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: st, now: NOW });
  assert.equal(st.calls.length, 0);
  assert.equal(swept.owed, 0);
  // Today does carry it.
  const board = buildPipeline({ events: store.events, now: NOW, contactNames: { c1: "Pat Agent" } });
  const row = board.actions.find((a) => a.kind === "number_owed");
  assert.ok(row);
  assert.match(row.detail, /you said it yourself/);
  // A price you text later keeps it.
  const k = await notePromiseInHandText({ store, locationId: "L", contactId: "c1", text: "Ran it, we'd be at 410k as-is.", at: at(1) });
  assert.equal(k.kept, true);
  assert.equal(buildPipeline({ events: store.events, now: NOW }).actions.some((a) => a.kind === "number_owed"), false);
  // An email carries the thread under it: not read.
  assert.deepEqual(await notePromiseInHandText({ store, locationId: "L", contactId: "c2", text: "I'll get back to you today with a number.", at: at(1), channel: "email" }), { made: false, kept: false });
});

test("asking them for the address, or to send something over, is not a promise of paper", () => {
  assert.notEqual(detectPromise("Good to hear. What's the address so I can get it in front of underwriting today?"), "paper");
  assert.equal(detectPromise("Right, I still need the actual address to run comps and confirm it. Can you send it over?"), null);
});

const paperPromise = (hoursAgo) => promise(hoursAgo, { data: { what: "paper", draftId: `d${hoursAgo}`,
  dueAt: new Date(Date.parse(at(hoursAgo)) + PROMISE_DUE_HOURS * HOUR).toISOString(), text: "Totally understand. I can have it over today." } });

test("a promise to send it over is kept once the offer went out", async () => {
  const store = fakeStore({ events: [paperPromise(5), { id: "os1", contactId: "c1", type: "offer_sent", at: at(2), data: { by: "conversation" } }] });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(r.kept, 1);
  assert.equal(s.calls.length, 0);
});

test("a promise to send it over isn't kept by a float, and owes a row on Today, not a 'still working on it' text", async () => {
  const store = fakeStore({
    events: [paperPromise(5)],
    drafts: [{ id: "rc1", contactId: "c1", status: "sent", intent: "realm_check", outbound: { kind: "realm_check" }, sentAt: at(2) }],
  });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(r.kept, 0);
  assert.equal(r.owed, 1);
  assert.equal(s.calls.length, 0, "no promise_due text about the paper");
  assert.equal(store.events.find((e) => e.type === "promise_owed").data.what, "paper");
});

/* ---------- the sweep ---------- */

test("a due promise with nothing sent is owed: recorded, and a promise_due text that carries what we said", async () => {
  const store = fakeStore({ events: [promise(5)] });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(r.owed, 1);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].kind, "promise_due");
  assert.equal(s.calls[0].subject.what, "number");
  assert.match(s.calls[0].subject.promisedText, /underwriting team/);
  assert.ok(store.events.some((e) => e.type === "promise_owed"));
});

test("numbers that went out after the promise keep it, and nothing is texted", async () => {
  const store = fakeStore({
    events: [promise(5)],
    drafts: [{ id: "rc1", contactId: "c1", status: "sent", intent: "realm_check", outbound: { kind: "realm_check" }, sentAt: at(2) }],
  });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(r.kept, 1);
  assert.equal(s.calls.length, 0);
  assert.ok(store.events.some((e) => e.type === "promise_kept"));
});

test("a promise not yet due waits", async () => {
  const store = fakeStore({ events: [promise(1)] });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(r.waiting, 1);
  assert.equal(s.calls.length, 0);
});

test("an underwrite still running past the due time gets its grace before we say anything", async () => {
  const store = fakeStore({ events: [promise(5)] });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW,
    deps: { ...s, listUnderwriteJobs: () => [{ id: "uw1", status: "running", contactId: "c1" }] } });
  assert.equal(r.waiting, 1);
  assert.equal(s.calls.length, 0);
});

test("the owed text goes once — a second sweep leaves it to Today", async () => {
  const store = fakeStore({ events: [promise(5)] });
  const s = starter();
  const deps = { ...s, listUnderwriteJobs: () => [] };
  await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps });
  await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW + HOUR, deps });
  assert.equal(s.calls.length, 1);
});

// 2026-10-22 audit: the claim was written, the text was refused because the
// agent texted in the last 48h (the live-thread rule), and every sweep after
// read the spent claim as "already told them". Most promises on houses agents
// surfaced went unkept that way. Now the live thread is asked first, and
// nothing is claimed until the text can go.
test("a promise blocked by a live thread is kept on a later sweep, not dropped", async () => {
  const store = fakeStore({ events: [promise(5)] });
  const s = starter();
  let live = true;
  const deps = { ...s, listUnderwriteJobs: () => [],
    machineMayStart: async () => (live ? { ok: false, rule: "live_thread", reason: "they texted 1h ago and a house is live" } : { ok: true }) };
  const first = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps });
  assert.equal(first.waiting, 1);
  assert.equal(s.calls.length, 0);
  assert.equal(store.events.some((e) => e.type === "promise_owed"), false);
  live = false;
  const later = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW + 2 * HOUR, deps });
  assert.equal(later.owed, 1);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].kind, "promise_due");
});

test("a held underwrite on that house rides into the text, so it asks for their numbers", async () => {
  const store = fakeStore({
    events: [promise(5)],
    offers: [{ id: "o1", contactId: "c1", address: "83 Olympic Dr NW, Shoreline, WA 98177", status: "draft",
      autoUnderwrite: { passed: false, held: ["only 0 priced comps — the price proxy needs 6 to have a top tier"] } }],
  });
  const s = starter();
  await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(s.calls.length, 1);
  assert.match(s.calls[0].subject.heldReason, /only 0 priced comps/);
});

// 2026-11-09 audit: the follow-through text told the bot "say you'll have them
// shortly" while an underwrite ran, a second promise of a time nothing kept.
import { outboundOpening } from "./conversation-prompt.js";
test("the follow-through text on a held house never says shortly", async () => {
  const store = fakeStore({
    events: [{ ...promise(20), address: "88 Larkspur Ln, Tacoma, WA 98404" }],
    offers: [{ id: "o1", contactId: "c1", address: "88 Larkspur Ln, Tacoma, WA 98404", status: "draft",
      autoUnderwrite: { draftOnly: true, held: ["ready for your comps — the app made the draft, you price it"] } }],
  });
  const s = starter();
  await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW,
    deps: { ...s, listUnderwriteJobs: () => [{ id: "uw1", status: "running", contactId: "c1" }] } });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].subject.running, true, "an underwrite is still running past its grace");
  for (const subject of [s.calls[0].subject, { ...s.calls[0].subject, heldReason: "" }]) {
    // What we said before is quoted back; the instruction around it is what's read here.
    const p = outboundOpening({ kind: "promise_due", ...subject }).replace(/\("[^"]*"\)/, "");
    assert.doesNotMatch(p, /shortly|soon|today/i, p);
    assert.match(p, /do NOT promise a new time/);
  }
});

// "Still working on the numbers" is a stall the reply gates hold on a house
// Matt prices (shared/reply-claims.js), and promise_due is kept for a person:
// told to say it, every follow-through on a running underwrite would wait for Matt.
import { numberTimeFlags } from "./shared/reply-claims.js";
test("the follow-through on a running underwrite doesn't ask for words the number gate holds", () => {
  const p = outboundOpening({ kind: "promise_due", address: "88 Larkspur Ln", what: "number", running: true, heldReason: "" });
  // 2026-12-10 audit (BOT-3): not "still on it" either; nobody is.
  assert.match(p, /say you don't have it yet, with no time for it/);
  assert.doesNotMatch(p, /still on it|working on them|running the numbers/);
  assert.deepEqual(numberTimeFlags("Don't have it yet on 88 Larkspur Ln. What would the seller take?", { numberUnpriced: true }), []);
  assert.deepEqual(numberTimeFlags("I don't have a number on 88 Larkspur Ln yet. What would the seller take?", { numberUnpriced: true }), []);
  assert.equal(numberTimeFlags("Still working on the numbers for 88 Larkspur Ln.", { numberUnpriced: true }).length, 1);
});

test("the sweep doesn't text at night", async () => {
  const night = Date.parse("2026-09-15T10:00:00Z");   // 3am Pacific
  assert.equal(localHour(night), 3);
  const s = starter();
  const r = await maybeRunPromiseSweep({ locationId: "LOC", saved: SAVED, store: fakeStore({ events: [promise(5)] }), now: night, deps: s });
  assert.equal(r, null);
  assert.equal(s.calls.length, 0);
});

test("an owed promise is a 'now' row on Today until it's kept", () => {
  const owed = { contactId: "c1", type: "promise_owed", at: at(1), address: "83 Olympic Dr NW, Shoreline, WA 98177", data: { what: "number", heldReason: "only 0 priced comps" } };
  const p1 = buildPipeline({ events: [owed], contactNames: { c1: "Shawn Filer" }, now: NOW });
  const row = p1.actions.find((a) => a.kind === "promise_owed");
  assert.ok(row, "owed row present");
  assert.equal(row.severity, "now");
  assert.match(row.title, /Shawn Filer: we owe them a number on 83 Olympic Dr NW/);
  const p2 = buildPipeline({ events: [owed, { contactId: "c1", type: "promise_kept", at: at(0) }], now: NOW });
  assert.ok(!p2.actions.some((a) => a.kind === "promise_owed"), "cleared once kept");
});

/* ---------- check-ins they asked for ---------- */

import { checkInRequested, offersToSendDeals } from "./shared/follow-up.js";
import { runCheckInSweep } from "./promise-sweep.js";

test("a check-in with a day named reads as a request, due the morning after", () => {
  const monday = Date.parse("2026-09-14T21:18:00Z");   // a Monday afternoon
  const tyler = checkInRequested("Hey Matt, Nothing interesting but i just got back into town. I'll check back in when I get into the office this Wednesday 👍", monday);
  assert.ok(tyler);
  assert.equal(tyler.dueAt, "2026-09-17T17:00:00.000Z", "Thursday morning, after their Wednesday");
  assert.match(tyler.phrase, /wednesday/i);
  assert.ok(checkInRequested("Not yet, I'll let you know in a few weeks", monday));
  assert.equal(checkInRequested("It will be closing on the 17th", monday), null, "no check-in cue");
  assert.equal(checkInRequested("I'll let you know", monday), null, "no day named");
  assert.equal(checkInRequested("closed last month, no longer available", monday), null, "'month' is not Monday");
});

test("an agent offering to send us deals reads as a source", () => {
  assert.equal(offersToSendDeals("Of course. You got an email I can send properties to? We also have a new \"first look\" feature on the mls"), true);
  assert.equal(offersToSendDeals("That house is actually better than brand new! I'll keep you in mind for any fixers"), true);
  assert.equal(offersToSendDeals("Copy that I'll keep an eye on some more properties"), true);
  assert.equal(offersToSendDeals("Sold and gone."), false);
});

const request = (hoursAgo, data) => ({ contactId: "c9", type: "checkin_requested", at: at(hoursAgo), address: "", dedupeKey: `req:${hoursAgo}`, data });

test("a due check-in they didn't beat us to goes once; a source's next week is written", async () => {
  const store = fakeStore({ events: [request(48, { kind: "source", phrase: "", dueAt: at(1), left: 5 })] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 1);
  assert.equal(s.calls[0].kind, "checkin_due");
  assert.equal(s.calls[0].subject.sourceKind, "source");
  const next = store.events.filter((e) => e.type === "checkin_requested").at(-1);
  assert.equal(next.data.left, 4);
  assert.ok(Date.parse(next.data.dueAt) > NOW);
  const again = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW + HOUR, deps: s });
  assert.equal(again.sent, 0, "the next week isn't due yet, and this one was claimed");
});

test("a check-in they got to first — they texted since asking — sends nothing", async () => {
  const store = fakeStore({ events: [
    request(72, { kind: "date", phrase: "this Wednesday", dueAt: at(2) }),
    { contactId: "c9", type: "text_summary", at: at(10), data: {} },
  ] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.answered, 1);
  assert.equal(s.calls.length, 0);
});

test("he sent the held text himself, so the 'never got a reply' check-in sends nothing two minutes later", async () => {
  const store = fakeStore({
    events: [request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-held" })],
    drafts: [{ id: "d-held", contactId: "c9", status: "sent", sentAt: at(0.05) }],
  });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 0, "one of us came back — nobody gets two texts");
  assert.equal(r.answered, 1);
  const again = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW + HOUR, deps: s });
  assert.equal(again.considered, 0, "and it is settled, not retried every tick");
});

test("any text of ours that went after they were left waiting covers the check-in", async () => {
  const store = fakeStore({
    events: [request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-held" })],
    drafts: [{ id: "d-held", contactId: "c9", status: "superseded" }, { id: "d-new", contactId: "c9", status: "sent", sentAt: at(20) }],
  });
  const s = starter();
  await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 0);
});

test("a text of ours from before they were left waiting covers nothing", async () => {
  const store = fakeStore({
    events: [request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-held" })],
    drafts: [{ id: "d-old", contactId: "c9", status: "sent", sentAt: at(90) }],
  });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 1);
});

/* ---------- a lead they told us the timing of ---------- */

const DAY_MS = 24 * HOUR;
const leadReq = (daysAgo, dueInDays, more = {}) => ({
  contactId: "c9", type: "checkin_requested", at: new Date(NOW - daysAgo * DAY_MS).toISOString(), address: "",
  dedupeKey: `checkin_requested:lead:c9:${daysAgo}`,
  data: { kind: "lead", phrase: "in the spring", dueAt: new Date(NOW + dueInDays * DAY_MS).toISOString(),
    lead: { what: "relisting it", said: "Taken off market, relisting in the spring.", via: "text" }, ...more },
});

test("springtime means a check-in in March, not every two weeks: a lead booked five months ago goes on its day, naming it", async () => {
  const store = fakeStore({ events: [leadReq(150, -0.1)] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 1, JSON.stringify(r.results));
  assert.equal(s.calls[0].kind, "checkin_due");
  assert.equal(s.calls[0].subject.sourceKind, "lead");
  assert.equal(s.calls[0].subject.lead.what, "relisting it");
  const again = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW + HOUR, deps: s });
  assert.equal(again.sent, 0, "claimed: asked once");
});

test("a lead isn't asked about before its day", async () => {
  const store = fakeStore({ events: [leadReq(10, 60)] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 0);
  assert.equal(s.calls.length, 0);
});

test("a newer 'nobody answered them' clock doesn't wipe out the lead", async () => {
  const store = fakeStore({ events: [
    leadReq(40, -0.1),
    { contactId: "c9", type: "text_summary", at: at(24 * 30), data: {} },
    // Booked after the lead, and not due yet.
    request(24 * 30 - 0.01, { kind: "unanswered", phrase: "", dueAt: at(-24) }),
  ] });
  const s = starter();
  await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.filter((c) => c.subject.sourceKind === "lead").length, 1, "the lead still goes");
});

test("an open offer still being asked about keeps them; the lead check-in waits and goes after", async () => {
  const offer = { id: "o1", contactId: "c9", address: "12 Elm St, Kent, WA 98031", status: "sent", cashAmount: 300000,
    createdAt: at(48), statusAt: at(48), sends: [{ ts: at(48) }] };
  const saved = { ...SAVED, conversationAi: normalizeConversationAi({ enabled: true, parties: { agent: { followUp: { enabled: true,
    ladders: { offer_nudge: { enabled: true, steps: [3, 7, 14], repeatEvery: 7 } } } } } }) };
  const store = fakeStore({ events: [leadReq(20, -0.1)], offers: [offer] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 0, JSON.stringify(r.results));
  assert.equal(r.results[0].status, "waiting");
  // They passed on it: the offer lets go, and the lead goes.
  offer.status = "passed"; offer.statusAt = at(1); offer.statusHistory = [{ status: "passed", ts: at(1) }];
  const r2 = await runCheckInSweep({ locationId: "LOC", saved, store, now: NOW, deps: s });
  assert.equal(r2.sent, 1, JSON.stringify(r2.results));
});

test("they brought the lead up themselves in the run-up to its day: no check-in on top", async () => {
  const store = fakeStore({ events: [leadReq(30, -0.1), { contactId: "c9", type: "text_summary", at: at(24 * 5), data: {} }] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 0, JSON.stringify(r.results));
});

/* ---------- the address they haven't sent yet ---------- */

import { runAddressChase, ADDRESS_CHASE_DAYS } from "./promise-sweep.js";
import { addressPending } from "./shared/follow-up.js";

const DAY = 24 * HOUR;
const pending = (hoursAgo, data = {}) => ({ contactId: "ag", type: "address_pending", at: at(hoursAgo), address: "", dedupeKey: `pend:${hoursAgo}`,
  data: { hint: "I will likely have one in Spanaway soon, it's been a rental for years", firstDueAt: null, phrase: "", ...data } });

test("a property coming with no address reads as pending; one with an address, or another intent, doesn't", () => {
  const p = addressPending({ intent: "new_property", propertyAddress: "", message: "I will likely have one in Spanaway soon, it's been a rental for years", now: NOW });
  assert.match(p.hint, /Spanaway/);
  assert.equal(p.firstDueAt, null);
  assert.equal(addressPending({ intent: "new_property", propertyAddress: "1 Main St, Spanaway, WA 98387", message: "got one", now: NOW }), null);
  assert.equal(addressPending({ intent: "question", propertyAddress: "", message: "what do you buy?", now: NOW }), null);
  assert.ok(addressPending({ intent: "deal_available", propertyAddress: "", message: "should have it listed in a few weeks", now: NOW }).firstDueAt);
});

test("the address chase asks on day 2, once per rung, and not before", async () => {
  const early = fakeStore({ events: [pending(24)] });
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store: early, now: NOW, deps: starter() })).sent, 0);
  const store = fakeStore({ events: [pending(50)] });
  const s = starter();
  const r = await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 1);
  assert.equal(s.calls[0].kind, "address_chase");
  assert.match(s.calls[0].subject.hint, /Spanaway/);
  assert.equal(s.calls[0].subject.rung, 1);
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW + HOUR, deps: s })).sent, 0, "rung 1 is claimed");
  const later = await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW + 3 * DAY + HOUR, deps: s });
  assert.equal(later.sent, 1);
  assert.equal(s.calls[1].subject.rung, 2);
});

test("a late start sends only the latest due rung, and the ladder ends", async () => {
  const store = fakeStore({ events: [pending(10 * 24)] });
  const s = starter();
  await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].subject.rung, 3, "the day-9 rung, not days 2 and 5 as well");
  const end = fakeStore({ events: [pending(40 * 24)] });
  const s2 = starter();
  await runAddressChase({ locationId: "LOC", saved: SAVED, store: end, now: NOW, deps: s2 });
  assert.equal(s2.calls[0].subject.rung, ADDRESS_CHASE_DAYS.length);
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store: end, now: NOW + 10 * DAY, deps: s2 })).sent, 0, "nothing past the last rung");
});

test("the chase stops when the address arrives or they opt out, and waits while they're talking", async () => {
  const s = starter();
  const got = fakeStore({ events: [pending(50), { contactId: "ag", type: "subject_property_set", at: at(20), address: "1 Main St, Spanaway, WA 98387", data: {} }] });
  const r = await runAddressChase({ locationId: "LOC", saved: SAVED, store: got, now: NOW, deps: s });
  assert.equal(r.found, 1);
  const out = fakeStore({ events: [pending(50), { contactId: "ag", type: "address_pending_closed", at: at(30), data: { intent: "opt_out" } }] });
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store: out, now: NOW, deps: s })).sent, 0);
  const talking = fakeStore({ events: [pending(50), { contactId: "ag", type: "text_summary", at: at(5), data: {} }] });
  const t = await runAddressChase({ locationId: "LOC", saved: SAVED, store: talking, now: NOW, deps: s });
  assert.equal(t.sent, 0);
  assert.equal(t.waiting, 1);
  assert.equal(s.calls.length, 0);
});

// Kyle R., 2026-10-05: he mentioned a flip coming, Matt called him and texted
// our number. The chase still asked for the address on 10/07 and 10/10, and
// he asked what the miscommunication was.
test("once you've called or texted them yourself, the machine stops asking for the address", async () => {
  for (const yours of [
    { contactId: "ag", type: "hand_reply", at: at(45), source: "operator", data: { via: "ghl", channel: "sms" } },
    { contactId: "ag", type: "call_summary", at: at(45), source: "call", data: { direction: "outbound", transcribed: true, summary: "talked about the house" } },
    { contactId: "ag", type: "call_attempt", at: at(45), source: "call", data: { direction: "outbound", outcome: "voicemail" } },
    { contactId: "ag", type: "call_attempt", at: at(45), source: "operator", data: {} },
  ]) {
    const s = starter();
    const store = fakeStore({ events: [pending(50), yours] });
    const r = await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
    assert.equal(r.sent, 0, `${yours.type} ends the chase`);
    assert.equal(s.calls.length, 0);
    assert.ok(store.events.some((e) => e.type === "address_pending_closed" && e.data?.reason === "you_took_it"), `${yours.type} is written down as closed, so the Desk and tiers see it too`);
  }
  // Their missed call isn't you working it.
  const missed = fakeStore({ events: [pending(50),
    { contactId: "ag", type: "call_attempt", at: at(45), source: "call", data: { direction: "inbound", outcome: "no_answer" } },
    { contactId: "ag", type: "call_summary", at: at(45), source: "call", data: { direction: "inbound", summary: "(they called, missed)", transcribed: false } }] });
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store: missed, now: NOW, deps: starter() })).sent, 1, "a missed call from them doesn't end it");
  // Yours from before they mentioned it doesn't count.
  const s = starter();
  const before = fakeStore({ events: [{ contactId: "ag", type: "hand_reply", at: at(60), source: "operator", data: {} }, pending(50)] });
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store: before, now: NOW, deps: s })).sent, 1);
});

test("a time they named ('in a few weeks') is the first check-in", async () => {
  const store = fakeStore({ events: [pending(50, { firstDueAt: new Date(NOW + 5 * DAY).toISOString(), phrase: "a few weeks" })] });
  const s = starter();
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s })).sent, 0);
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW + 5 * DAY + HOUR, deps: s })).sent, 1);
  assert.equal(s.calls[0].subject.phrase, "a few weeks");
});

test("settlePromise: an outcome on that house closes what we owed; another house's promise stays open", async () => {
  const { settlePromise } = await import("./promise-sweep.js");
  const now = Date.now();
  const rows = [
    { contactId: "c1", type: "promise_made", at: new Date(now - 5 * 3600000).toISOString(), address: "13025 Ambaum Blvd SW, Burien, WA 98146" },
    { contactId: "c1", type: "promise_owed", at: new Date(now - 2 * 3600000).toISOString(), address: "13025 Ambaum Blvd SW, Burien, WA 98146" },
  ];
  const store = {
    async listContactEventsSince() { return rows; },
    async appendContactEvents(_l, contactId, add) { for (const r of add) rows.push({ ...r, contactId }); return { inserted: add.length, skipped: 0 }; },
    async getContactProfile() { return null; }, async upsertContactProfile() { return {}; },
  };
  const other = await settlePromise({ store, locationId: "L", contactId: "c1", address: "4207 S Bateman St, Seattle, WA 98118", by: "offer_we_passed", now });
  assert.equal(other.settled, false);
  const hit = await settlePromise({ store, locationId: "L", contactId: "c1", address: "13025 Ambaum Blvd SW", by: "offer_we_passed", now });
  assert.equal(hit.settled, true);
  assert.ok(rows.some((e) => e.type === "promise_kept" && e.data?.by === "offer_we_passed"));
  const again = await settlePromise({ store, locationId: "L", contactId: "c1", by: "dismissed", now: now + 1000 });
  assert.equal(again.settled, false, "nothing left open");
});

/* ---------- promises that were never owed ---------- */

test("we asked them a question, so no 'we owe you' text goes out", async () => {
  const asked = promise(5, { data: { what: "answer", draftId: "d5", dueAt: at(1), text: "Fair enough, I'll get back to you. Is the seller showing any flexibility on price at this point?" } });
  const store = fakeStore({ events: [asked] });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(s.calls.length, 0, "nothing texted");
  assert.equal(r.owed, 0);
  assert.equal(store.events.some((e) => e.type === "promise_owed"), false, "and nothing lands on Today");
  const kept = store.events.find((e) => e.type === "promise_kept");
  assert.equal(kept?.data?.by, "not_owed");
});

test("a row already on Today for a promise that was never owed clears by itself", async () => {
  const asked = promise(9, { data: { what: "answer", draftId: "d9", dueAt: at(5), text: "Got it. What did the seller say about the roof?" } });
  const owed = { id: "w1", contactId: "c1", type: "promise_owed", at: at(4), address: asked.address, dedupeKey: "promise_owed:c1:x", data: { what: "answer", text: asked.data.text } };
  const store = fakeStore({ events: [asked, owed] });
  const s = starter();
  await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(s.calls.length, 0);
  assert.equal(store.events.find((e) => e.type === "promise_kept")?.data?.by, "not_owed");
});

test("a dismissal keeps its reason", async () => {
  const store = fakeStore({ events: [promise(9), { id: "w1", contactId: "c1", type: "promise_owed", at: at(4), address: promise(9).address, dedupeKey: "promise_owed:c1:y", data: { what: "number" } }] });
  const r = await settlePromise({ store, locationId: "LOC", contactId: "c1", by: "dismissed", reason: { code: "handled_by_call", note: "talked Tuesday" }, now: NOW });
  assert.equal(r.settled, true);
  const kept = store.events.find((e) => e.type === "promise_kept");
  assert.deepEqual(kept.data.reason, { code: "handled_by_call", note: "talked Tuesday" });
  assert.match(kept.data.ourText, /underwriting team/, "with what we said, so the coach can see what was misread");
});

/* ---------- the driver goes first ---------- */

test("the driver already moved on a promise, so no 'still working on it' text goes out, but Today still knows", async () => {
  const p = promise(5);
  const claim = { id: "a1", contactId: "c1", type: "audit_action", at: at(0.2), address: p.address, dedupeKey: `audit:promise_send_number:c1:${p.at}`, data: { kind: "promise_send_number" } };
  const store = fakeStore({ events: [p, claim] });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(s.calls.length, 0, "one voice at a time");
  assert.equal(r.owed, 1);
  assert.ok(store.events.some((e) => e.type === "promise_owed"), "the row still reaches Today, where it reads as waiting");
});

test("with the driver switched on, the tick drives before it sweeps", async () => {
  const on = { ...SAVED, conversationAi: normalizeConversationAi({ ...SAVED.conversationAi, driver: { promises: { enabled: true } } }) };
  const offers = [{ id: "o1", locationId: "LOC", contactId: "c1", address: promise(5).address, status: "new", cashAmount: 400000, sends: [], createdAt: at(1) }];
  const store = fakeStore({ events: [promise(5)], offers });
  store.listContactEvents = async (_l, contactId) => store.events.filter((e) => e.contactId === contactId);
  const s = starter();
  const floats = [];
  const r = await maybeRunPromiseSweep({ locationId: "LOC", saved: on, store, now: NOW, sendsEnabled: true,
    deps: { ...s, listUnderwriteJobs: () => [], floatOffer: async (a) => { floats.push(a); return { skipped: null, job: { id: "jf" } }; } } });
  assert.deepEqual(floats, [{ offerId: "o1" }]);
  assert.equal(s.calls.length, 0, "the number went; 'still working on it' did not");
  assert.equal(r.driven, 1);
});

/* ---------- one voice: a waiting reply holds the machine (2026-09-29) ---------- */

test("the 'never got a reply' check-in may take the place of the held reply you dismissed", async () => {
  const store = fakeStore({
    events: [request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-held" })],
    drafts: [{ id: "d-held", contactId: "c9", status: "dismissed", dismissedBy: "you", inbound: "any update on the house?", reply: "..." }],
  });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 1, JSON.stringify(r.results));
  assert.equal(s.calls[0].continues, "d-held", "it carries on from that draft, so it may replace it");
  assert.equal(s.replies.length, 0, "you chose not to send that answer: it isn't re-written");
});

// 1010 Bellevue (2026-10-04): "If you would like to make an offer closer to
// where they are at, that may get them to move on it." The reply was held,
// and two mornings later the check-in asked "any chance you can get a real
// number from the sellers?" — over a message we never answered.
test("a check-in never goes out over a reply we still owe them", async () => {
  const theirs = "They are willing to come off of the list price, but it doesn't make sense for them to go to your original offer. If you would like to make an offer closer to where they are at, that may get them to move on it.";
  const store = fakeStore({
    events: [request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-held" })],
    drafts: [{ id: "d-held", contactId: "c9", party: "agent", status: "draft", intent: "counter", inbound: theirs, reply: "What number would get them to move?" }],
  });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 0, "no 'where do things stand' check-in");
  assert.equal(s.replies.length, 1, "their text goes back through the reply path");
  assert.equal(s.replies[0].message, theirs);
  assert.equal(s.replies[0].fromCheckIn, true, "a second hold books no new clock");
  assert.equal(r.results[0].status, "re-answered");
  const again = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW + HOUR, deps: s });
  assert.equal(again.considered, 0, "claimed once");
  // Answered by hand in GHL since: covered, nothing goes.
  const typed = fakeStore({
    events: [request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-held" }), { contactId: "c9", type: "hand_reply", at: at(20), data: { via: "ghl" } }],
    drafts: [{ id: "d-held", contactId: "c9", status: "draft", inbound: theirs }],
  });
  const t = starter();
  const tr = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store: typed, now: NOW, deps: t });
  assert.equal(t.calls.length + t.replies.length, 0);
  assert.equal(tr.results[0].status, "covered");
});

// 2026-11-09, Bend: an agent texted when she could take a call, and the
// reply held for Matt. The check-in sent her text back through the reply
// path; it held again, the audit booked another check-in, and the same text
// was re-answered four times in twelve days.
test("their text goes back through the reply path once; held again, the check-in leaves it with you", async () => {
  const words = "Free for a call Tuesday morning, or any time after lunch";
  const heldDraft = (id, over = {}) => ({ id, contactId: "c9", party: "agent", status: "draft", intent: "scheduling", inbound: words, reply: "Does Mon at 9am work?", ...over });
  // The held reply the check-in wrote says so.
  const store = fakeStore({
    events: [request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-again" })],
    drafts: [heldDraft("d-again", { fromCheckIn: true, createdAt: at(49) })],
  });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length + s.replies.length, 0, "no third go, and no 'where do things stand?' over it");
  assert.equal(r.results[0].status, "yours", JSON.stringify(r.results));
  assert.ok(store.events.some((e) => e.type === "checkin_sent" && e.data?.heldAgain === true), "claimed, so no tick asks again");
  const next = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW + HOUR, deps: s });
  assert.equal(next.considered, 0);
  // From before the stamp: their same words were read before an earlier
  // "their text, again", and nothing else from them since.
  const legacy = fakeStore({
    events: [
      { contactId: "c9", type: "text_summary", at: at(150), data: { intent: "scheduling", inbound: words } },
      { contactId: "c9", type: "checkin_sent", at: at(100), data: { requestAt: at(140), kind: "unanswered", answered: "their text, again" } },
      { contactId: "c9", type: "text_summary", at: at(99.9), data: { intent: "scheduling", inbound: words } },
      request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-old" }),
    ],
    drafts: [heldDraft("d-old", { createdAt: at(99.9) })],
  });
  legacy.listContactEvents = async (_l, id, { types } = {}) => legacy.events.filter((e) => e.contactId === id && (!types || types.includes(e.type)));
  const t = starter();
  const lr = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store: legacy, now: NOW, deps: t });
  assert.equal(t.calls.length + t.replies.length, 0);
  assert.equal(lr.results[0].status, "yours");
});

test("a check-in waits, unclaimed, while a different text of theirs is waiting on you", async () => {
  const store = fakeStore({
    events: [request(48, { kind: "unanswered", phrase: "", dueAt: at(1), draftId: "d-held" })],
    drafts: [
      { id: "d-held", contactId: "c9", status: "superseded", inbound: "any update on the house?" },
      { id: "d-new", contactId: "c9", status: "draft", inbound: "also, is the 30 day close firm?", reply: "..." },
    ],
  });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 0);
  assert.match(r.results[0].reason, /their text is waiting on you/);
  assert.equal(store.events.filter((e) => e.type === "checkin_sent").length, 0, "nothing claimed — the next tick looks again");
});

test("a promise we owe waits while their newer text is waiting on you", async () => {
  const store = fakeStore({
    events: [promise(6)],
    drafts: [{ id: "d-in", contactId: "c1", status: "draft", inbound: "did you get a chance to run it?", reply: "..." }],
  });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(s.calls.length, 0);
  assert.equal(r.owed, 0, "not filed as owed while a person has the thread");
  assert.match(r.results[0].reason, /their text is waiting on you/);
});

/* ---------- they said no to the chase, or how often to check in (2026-10-14) ---------- */

const theySaid = (hoursAgo, inbound) => ({ contactId: "ag", type: "text_summary", at: at(hoursAgo), dedupeKey: `ts:${hoursAgo}`, data: { inbound, summary: "", intent: "" } });
// The fake store with a contact's own read and a profile, as the real one has.
const fullStore = ({ events = [], facts = null } = {}) => {
  const store = fakeStore({ events });
  store.listContactEvents = async (_loc, contactId, { since = null, types = null } = {}) =>
    store.events.filter((e) => e.contactId === contactId && (!since || e.at >= since) && (!types || types.includes(e.type)));
  store.getContactProfile = async () => (facts ? { facts } : null);
  return store;
};

test("the address chase stops after 'please don't keep asking', and says why on the record", async () => {
  const store = fakeStore({ events: [pending(10 * 24), theySaid(5 * 24, "Please don't keep asking me. I will definitely let you know when we are ready.")] });
  const s = starter();
  const r = await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 0, "no more asks");
  assert.equal(r.results[0].status, "closed");
  const closed = store.events.find((e) => e.type === "address_pending_closed");
  assert.equal(closed.data.reason, "they_refused");
  assert.match(closed.data.why, /stop asking/);
  assert.equal((await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW + 5 * DAY, deps: s })).sent, 0, "and stays stopped");
});

test("'no, you can see them when they're on the market' and a bare 'not yet' end the chase too", async () => {
  for (const said of ["No, you can see them when they're on the market.", "Not yet", "No"]) {
    const store = fakeStore({ events: [pending(10 * 24), theySaid(5 * 24, said)] });
    const s = starter();
    await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
    assert.equal(s.calls.length, 0, said);
  }
  // A not-yet with a lead in it keeps the chase going.
  const store = fakeStore({ events: [pending(10 * 24), theySaid(5 * 24, "Not yet. I do have a duplex in Federal Way coming up that needs a ton of work.")] });
  const s = starter();
  await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 1);
});

test("an agent with only a vacant lot coming gets no address chase", async () => {
  const store = fakeStore({ events: [pending(50, { hint: "Nothing in my hand right now. I still have a vacant lot if you have someone interested." })] });
  const s = starter();
  await runAddressChase({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 0);
  assert.equal(store.events.find((e) => e.type === "address_pending_closed")?.data.reason, "not_a_house");
});

test("'check back in a couple months' is checked in on at day sixty, not lost at day forty-five", async () => {
  const req = request(60 * 24, { kind: "date", phrase: "a couple months", dueAt: at(2) });
  const store = fullStore({ events: [req] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 1, JSON.stringify(r.results));
  assert.equal(s.calls[0].kind, "checkin_due");
  assert.equal(s.calls[0].subject.phrase, "a couple months");
  // They wrote back at day 30: nothing to send.
  const answered = fullStore({ events: [req, { contactId: "c9", type: "text_summary", at: at(30 * 24), data: {} }] });
  const s2 = starter();
  await runCheckInSweep({ locationId: "LOC", saved: SAVED, store: answered, now: NOW, deps: s2 });
  assert.equal(s2.calls.length, 0);
});

test("a lead they told us about later doesn't hide the 'check back in a couple months' they asked for first", async () => {
  const req = request(60 * 24, { kind: "date", phrase: "a couple months", dueAt: at(2) });
  const lead = leadReq(50, 100);
  const store = fullStore({ events: [req, lead] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 1, JSON.stringify(r.results));
  assert.equal(s.calls[0].subject.phrase, "a couple months");
  assert.notEqual(s.calls[0].subject.sourceKind, "lead", "the lead waits for its own day");
});

test("a deal source who told us how often to check in leaves the weekly chain", async () => {
  const store = fullStore({ events: [request(48, { kind: "source", phrase: "", dueAt: at(1), left: 5 })], facts: { checkinEvery: [{ value: "90", at: at(24) }] } });
  const s = starter();
  await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(s.calls.length, 1, "this week's goes");
  assert.equal(store.events.filter((e) => e.type === "checkin_requested").length, 1, "no next week");
});

/* ---------- a call, a time to walk it, the earnest money (2026-10-15) ---------- */

test("a call, a walk-through time and the earnest money read as promises only a person keeps", () => {
  assert.equal(detectPromise("Sounds good, I'll give you a call tomorrow morning."), "call");
  assert.equal(detectPromise("Let me call you back in a bit."), "call");
  assert.equal(detectPromise("I'll get you a time to walk it this week."), "tour");
  assert.equal(detectPromise("We'll get the earnest money over to title Monday."), "emd");
  assert.equal(detectPromise("Will review the numbers and give you a call if it makes sense."), null, "a conditional call promises nothing");
  assert.equal(detectPromise("Earnest money is 1k after inspection."), null, "a term, not a promise");
  assert.equal(detectPromise("Can I give you a call?"), null, "asking isn't promising");
  assert.equal(detectPromise("If you've got other fixers on your radar, I'd love a quick 5-minute call this week, what time works?"), null, "the call ask is a question");
  assert.equal(detectPromise("Let's go over the terms on a quick call."), "call", "the prompts' own words for terms");
  assert.equal(detectPromise("Got it, 480. Let me give you a quick call on that."), "call");
});

test("a promised call never gets a 'still working on it' text: Today carries it", async () => {
  const call = promise(30, { data: { what: "call", draftId: "d30", dueAt: at(26), text: "I'll give you a call tomorrow." } });
  const store = fakeStore({ events: [call] });
  const s = starter();
  const r = await runPromiseSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: { ...s, listUnderwriteJobs: () => [] } });
  assert.equal(s.calls.length, 0);
  assert.equal(r.owed, 0);
  assert.ok(!store.events.some((e) => e.type === "promise_owed"));
});

test("dismissing a promised call closes it even after the machine kept a number", async () => {
  const call = promise(30, { data: { what: "call", draftId: "d30", dueAt: at(26), text: "I'll give you a call tomorrow." } });
  const kept = { id: "k1", contactId: "c1", type: "promise_kept", at: at(10), data: { by: "our_number" } };
  const store = fakeStore({ events: [call, kept] });
  store.listContactEventsSince = async (_l, since, { types = null } = {}) => store.events.filter((e) => e.at >= since && (!types || types.includes(e.type)));
  const r = await settlePromise({ store, locationId: "LOC", contactId: "c1", by: "dismissed", reason: "handled_by_call", now: NOW });
  assert.equal(r.settled, true);
});

/* ---------- a request three weeks old, on a busy line (2026-11-09) ---------- */

// The store as it really reads: past `limit` it keeps the NEWEST rows and
// says it cut (store.js listContactEventsSince), pages oldest first
// (listContactEventsPage), and reads one contact's own timeline.
const busyStore = ({ events = [] } = {}) => {
  const store = fakeStore({ events });
  const inWindow = (since, types) => store.events.filter((e) => e.at >= since && (!types || types.includes(e.type)));
  store.listContactEventsSince = async (_loc, since, { types = null, limit = 5000 } = {}) => {
    const rows = inWindow(since, types).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const kept = rows.slice(0, limit);
    if (rows.length > limit) kept.truncated = true;
    return kept;
  };
  store.listContactEventsPage = async (_loc, since, { types = null, after = null, limit = 2000 } = {}) => {
    const rows = inWindow(since, types).sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.dedupeKey).localeCompare(String(b.dedupeKey)))
      .filter((e) => !after || String(e.at) > String(after.at) || (String(e.at) === String(after.at) && String(e.dedupeKey) > String(after.id)));
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return { rows: page, next: page.length >= limit && last ? { at: last.at, id: last.dedupeKey } : null };
  };
  store.listContactEvents = async (_loc, contactId, { since = null, types = null, limit = 500 } = {}) =>
    store.events.filter((e) => e.contactId === contactId && (!since || e.at >= since) && (!types || types.includes(e.type)))
      .sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
  return store;
};

test("a check back in a month request still goes when 6,000 newer events exist", async () => {
  // Asked 30 days ago to hear from us in a month; due yesterday.
  const req = request(30 * 24, { kind: "date", phrase: "in a month", dueAt: at(20) });
  // Every reply on every other thread since: invented, and all newer than the request.
  const busy = [];
  for (let i = 0; i < 6000; i++) {
    busy.push({ contactId: `other-${i % 300}`, type: "text_summary", at: at(29 * 24 - (i * 29 * 24) / 6000), dedupeKey: `busy:${i}`, data: { inbound: "nothing yet" } });
  }
  const store = busyStore({ events: [req, ...busy] });
  const s = starter();
  const r = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store, now: NOW, deps: s });
  assert.equal(r.sent, 1, JSON.stringify(r.results.slice(0, 3)));
  assert.equal(s.calls[0].kind, "checkin_due");
  assert.equal(s.calls[0].subject.phrase, "in a month");
  // They wrote back since asking: still read, and nothing goes.
  const answered = busyStore({ events: [req, ...busy, { contactId: "c9", type: "text_summary", at: at(5 * 24), dedupeKey: "theirs", data: {} }] });
  const s2 = starter();
  const r2 = await runCheckInSweep({ locationId: "LOC", saved: SAVED, store: answered, now: NOW, deps: s2 });
  assert.equal(s2.calls.length, 0);
  assert.equal(r2.answered, 1);
});
