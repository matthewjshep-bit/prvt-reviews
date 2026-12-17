import test from "node:test";
import assert from "node:assert/strict";
import { sweepHeldUnderwrites } from "./held-underwrites.js";
import { runConversationAudit } from "./conversation-audit.js";
import { releasableHeld } from "./shared/conversation-audit.js";

const NOW = Date.parse("2026-09-17T02:00:00Z");
const ago = (d) => new Date(NOW - d * 86400000).toISOString();
const SAVED = { autoPricing: { enabled: true }, aiApiKey: "k", conversationAi: { version: 2, enabled: true, parties: { agent: { followUp: { enabled: true } } } } };
const THIN = "only 1 priced comps — the price proxy needs 6 to have a top tier";
const PHOTOS = "only 5 listing photos to scan — 8 required for a scope of work";
const held = (over = {}) => ({ id: "h1", locationId: "L", contactId: "c1", contactName: "Helen Hendricks", address: "2500 Alder St, Milton, WA 98354", status: "draft",
  cashAmount: null, createdAt: ago(2), updatedAt: ago(2), autoUnderwrite: { jobId: "j1", held: [THIN], finishedAt: ago(2) }, ...over });

const fakeStore = ({ offers = [], events = [], drafts = [] } = {}) => {
  const rows = [...events]; const book = new Map(offers.map((o) => [o.id, o])); const deleted = []; const updated = [];
  return {
    events: rows, deleted, updated, book,
    async listOffers() { return [...book.values()]; },
    async getOffer(id) { return book.get(id) || null; },
    async updateOffer(id, doc) { book.set(id, doc); updated.push(doc); return doc; },
    async deleteOffer(id) { book.delete(id); deleted.push(id); },
    async listContactEvents(_l, contactId) { return rows.filter((e) => e.contactId === contactId); },
    async listContactEventsSince(_l, since, { types = null } = {}) { return rows.filter((e) => e.at >= since && (!types || types.includes(e.type))); },
    async listReplyDrafts(_l, { contactId = null, status = null } = {}) { return drafts.filter((d) => (!contactId || d.contactId === contactId) && (!status || (Array.isArray(status) ? status.includes(d.status) : d.status === status))); },
    async appendContactEvents(_l, contactId, add) {
      let inserted = 0;
      for (const r of add) { if (r.dedupeKey && rows.some((e) => e.contactId === contactId && e.dedupeKey === r.dedupeKey)) continue; rows.push({ ...r, contactId }); inserted++; }
      return { inserted, skipped: add.length - inserted };
    },
    async getContactProfile() { return null; }, async upsertContactProfile() { return {}; },
    async getJobCursor() { return null; }, async setJobCursor(l, k, v) { return v; },
    async getOfferSettings() { return SAVED; },
  };
};
// A GHL client: tags/opps per contact, pipelines, and a log of notes and tag removals.
const fakeClient = ({ tags = {}, opps = {} } = {}) => {
  const log = [];
  return {
    log,
    async call(path, opts = {}) {
      log.push([opts.method || "GET", path, opts.body]);
      if (path.startsWith("/opportunities/pipelines")) return { pipelines: [{ id: "p1", name: "Acquisitions", stages: [{ id: "s1", name: "Tier 1 - Hot", position: 0 }, { id: "s3", name: "Tier 3- Cold/Keep Warm", position: 2 }] }] };
      if (path.startsWith("/opportunities/search")) { const c = new URL(`http://x${path}`).searchParams.get("contact_id"); return { opportunities: opps[c] || [] }; }
      if (path.startsWith("/contacts/") && path.endsWith("/notes")) return { note: {} };
      if (path.startsWith("/contacts/") && path.includes("/tags")) return {};
      if (path.startsWith("/contacts/")) { const id = path.split("/")[2]; return { contact: { id, tags: tags[id] || [] } }; }
      return {};
    },
  };
};
const deps = (over = {}) => {
  const calls = [];
  return { calls,
    startUnderwrite: async (a) => { calls.push(["underwrite", a.contactId, a.address, a.replaceOfferId, a.askingPrice]); return { job: { id: "u1" } }; },
    startProactive: async (a) => { calls.push(["proactive", a.contactId, a.kind, a.subject?.needs]); return { job: { id: "p1" } }; },
    ...over };
};
const run = (store, client, d, over = {}) => sweepHeldUnderwrites({ client, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0, ...over });

test("junk is deleted, a closed conversation is retired with a status and a note, and the review tag comes off", async () => {
  const store = fakeStore({ offers: [
    held({ id: "junk", contactId: "", address: "", autoUnderwrite: { held: ["no property address in the message"] } }),
    held({ id: "h1" }),
  ], drafts: [{ id: "d1", contactId: "c1", status: "sent", inbound: "That property is already pending now.", intent: "rejection", propertyAddress: "2500 Alder St, Milton, WA", createdAt: ago(1) }] });
  const client = fakeClient();
  const d = deps();
  const r = await run(store, client, d);
  assert.deepEqual(store.deleted, ["junk"]);
  const row = store.book.get("h1");
  assert.equal(row.status, "unavailable", "a house that went pending is no longer available — nobody passed");
  assert.match(row.statusNote, /closed out by the nightly sweep — it's no longer available \(they said "That property is already pending/);
  assert.equal(row.retired.by, "held-sweep");
  assert.ok(store.events.some((e) => e.type === "offer_unavailable" && e.dedupeKey === "held_retired:h1"));
  assert.ok(client.log.some(([m, p]) => m === "POST" && p === "/contacts/c1/notes"), "a GHL note says why");
  assert.ok(client.log.some(([m, p]) => m === "DELETE" && p.includes("/contacts/c1/tags")), "uw-needs-review comes off");
  assert.deepEqual(r.counts, { held: 2, dropped: 1, retired: 1, reran: 0, asked: 0, waiting: 0, yours: 0 });
  assert.deepEqual(r.findings.map((f) => f.kind), ["held_junk", "held_over"]);
  assert.equal(d.calls.length, 0);
});

test("a cold GHL stage or a bot-off tag retires it as ours; the run is claimed and never repeats", async () => {
  const store = fakeStore({ offers: [held({ id: "h1" }), held({ id: "h2", contactId: "c2", address: "9 Cold Rd, Kent, WA" })] });
  const client = fakeClient({ tags: { c1: ["tier-2", "stop bot"] }, opps: { c2: [{ id: "o", pipelineStageId: "s3", status: "open" }] } });
  const r = await run(store, client, deps());
  assert.equal(store.book.get("h1").status, "we_passed");
  assert.match(store.book.get("h1").statusNote, /stop bot/);
  assert.match(store.book.get("h2").statusNote, /GHL stage: Tier 3/);
  assert.equal(r.counts.retired, 2);
});

test("their numbers after the hold re-run it through startUnderwrite with replaceOfferId, once; the ask goes out as take_ask, once", async () => {
  const store = fakeStore({
    offers: [held({ id: "h1", askingPrice: 150000 }), held({ id: "h2", contactId: "c2", contactName: "Nicole", address: "13025 Ambaum Blvd SW, Burien, WA", autoUnderwrite: { held: [THIN, PHOTOS], finishedAt: ago(1) }, createdAt: ago(1) })],
    events: [{ contactId: "c1", type: "agent_estimate", address: "2500 Alder St, Unit 15, Milton, WA 98354", at: ago(1), data: { arv: 165000, rehab: 0 } }],
    drafts: [{ id: "d2", contactId: "c2", status: "sent", inbound: "It has a lot of potential", intent: "small_talk", propertyAddress: "13025 Ambaum Blvd SW, Burien, WA", createdAt: ago(0.5) }],
  });
  const client = fakeClient();
  const d = deps();
  const r = await run(store, client, d);
  assert.deepEqual(d.calls, [["underwrite", "c1", "2500 Alder St, Milton, WA 98354", "h1", 150000], ["proactive", "c2", "take_ask", ["value", "work"]]]);
  assert.equal(r.counts.reran, 1); assert.equal(r.counts.asked, 1);
  assert.ok(store.events.filter((e) => e.type === "audit_action").length === 2, "both claimed");
  // Tomorrow: the estimate is the same, the ask was made — nothing starts twice.
  const again = await run(store, client, d, { now: NOW + 86400000 });
  assert.equal(d.calls.length, 2);
  assert.ok(again.acted.every((a) => a.status === "claimed"), JSON.stringify(again.acted));
  assert.equal(again.counts.waiting, 1, "the ask on the timeline is what makes the next night wait on them");
});

// 2026-10-22 audit: the ask was claimed, then refused because the agent had
// texted in the last 48h, and the spent claim kept it from ever going.
test("an ask held back by a live thread isn't claimed, and goes on a later night", async () => {
  const mk = () => fakeStore({
    offers: [held({ id: "h2", contactId: "c2", address: "13025 Ambaum Blvd SW, Burien, WA", autoUnderwrite: { held: [THIN, PHOTOS], finishedAt: ago(1) }, createdAt: ago(1) })],
    drafts: [{ id: "d2", contactId: "c2", status: "sent", inbound: "It has a lot of potential", intent: "small_talk", propertyAddress: "13025 Ambaum Blvd SW, Burien, WA", createdAt: ago(0.5) }],
  });
  const store = mk();
  let live = true;
  const d = deps({ machineMayStart: async () => (live ? { ok: false, rule: "live_thread", reason: "they texted 12h ago and a house is live" } : { ok: true }) });
  await run(store, fakeClient(), d);
  assert.equal(d.calls.length, 0);
  assert.equal(store.events.filter((e) => e.type === "audit_action").length, 0);
  live = false;
  await run(store, fakeClient(), d, { now: NOW + 86400000 });
  assert.deepEqual(d.calls.map((c) => c[2]), ["take_ask"]);
});

test("a dry run reads and reports but deletes, writes and starts nothing; a structural hold is yours", async () => {
  const store = fakeStore({ offers: [held({ id: "h1", autoUnderwrite: { held: ["the photo scan flagged a possible foundation or structural problem"], finishedAt: ago(1) } }), held({ id: "j", contactId: "", address: "" })] });
  const d = deps();
  const r = await run(store, fakeClient(), d, { dryRun: true });
  assert.equal(store.deleted.length, 0); assert.equal(store.events.length, 0); assert.equal(d.calls.length, 0);
  assert.deepEqual(r.findings.map((f) => f.kind).sort(), ["held_junk", "held_yours"]);
  assert.equal(r.counts.yours, 1);
  assert.equal(r.reason, "dry run");
});

test("the nightly audit carries the held pass: its findings, counts and rows ride on the same result", async () => {
  const store = fakeStore({ offers: [held({ id: "j", contactId: "", address: "" })] });
  const d = deps({ ghlLastMessages: async () => new Map(), latestInbound: async () => null, startReply: async () => ({ job: { id: "x" } }), startFollowUpSweep: () => ({ id: "f" }) });
  const { result, acted } = await runConversationAudit({ client: fakeClient(), locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(result.counts.held.dropped, 1);
  assert.equal(result.counts.byKind.held_junk, 1);
  assert.equal(acted[0].action, "drop_draft");
  assert.deepEqual(store.deleted, ["j"]);
});

// 2026-10-04: a duplex and a house in Oakesdale (Whitman County) sat on the
// Desk as decisions. A day on, the duplex is passed; the far town at once;
// and each agent hears it from us, once.
test("a house that isn't single-family, or outside the towns we buy in, is passed and they hear why", async () => {
  const duplex = held({ id: "dx", address: "21902 29th Ave South, Des Moines, WA 98198", createdAt: ago(2), updatedAt: ago(2),
    autoUnderwrite: { jobId: "j2", held: ["not our kind of house — a multi-family (single-family only right now)"], finishedAt: ago(2) } });
  const far = held({ id: "far", contactId: "c2", address: "102 W Pearl St, Oakesdale, WA", createdAt: ago(1), updatedAt: ago(1),
    autoUnderwrite: { jobId: "j3", held: ["\"102 W Pearl St, Oakesdale, WA\" could only be placed at the centre of its city — the comp search is centred on a guess"], finishedAt: ago(1) } });
  const store = fakeStore({ offers: [duplex, far] });
  const d = deps();
  const r = await run(store, fakeClient(), d);
  assert.equal(store.book.get("dx").status, "we_passed");
  assert.equal(store.book.get("far").status, "we_passed");
  assert.deepEqual(d.calls.filter((c) => c[0] === "proactive").map((c) => [c[1], c[2]]).sort(), [["c1", "kind_pass"], ["c2", "kind_pass"]]);
  assert.ok(r.acted.every((a) => /told them/.test(a.reason)), r.acted.map((a) => a.reason).join(" | "));
});

// 2026-10-21 (Matt: "start going into the Bend market"): any address outside
// Washington read as outside the area, so the first held Bend house would
// have been passed that night and the agent told "outside the area we buy in".
test("a held Bend house isn't passed as outside the area, and a town elsewhere in Oregon still is", async () => {
  const bend = held({ id: "bend", contactId: "c2", address: "61 NW Wall St, Bend, OR 97703", createdAt: ago(1), updatedAt: ago(1),
    autoUnderwrite: { jobId: "j4", held: ["\"61 NW Wall St, Bend, OR 97703\" could only be placed at the centre of its city — the comp search is centred on a guess"], finishedAt: ago(1) } });
  const medford = held({ id: "med", contactId: "c3", address: "10 Main St, Medford, OR 97501", createdAt: ago(1), updatedAt: ago(1),
    autoUnderwrite: { jobId: "j5", held: ["\"10 Main St, Medford, OR 97501\" could only be placed at the centre of its city — the comp search is centred on a guess"], finishedAt: ago(1) } });
  const store = fakeStore({ offers: [bend, medford] });
  const d = deps();
  await run(store, fakeClient(), d);
  assert.notEqual(store.book.get("bend").status, "we_passed");
  assert.ok(!d.calls.some((c) => c[0] === "proactive" && c[1] === "c2"), "the Bend agent isn't told it's outside our area");
  assert.equal(store.book.get("med").status, "we_passed");
});

test("an ask already made isn't claimed again every night: an answer without a number is a call, silence a dated wait", async () => {
  // 3228 S 164th St (2026-10-05): "claimed" night after night, nothing sent,
  // and the Desk said the machine was on it.
  const store = fakeStore({
    offers: [held({ id: "h1", autoUnderwrite: { held: [PHOTOS], finishedAt: ago(6) }, createdAt: ago(6), updatedAt: ago(6) }),
      held({ id: "h2", contactId: "c2", address: "13025 Ambaum Blvd SW, Burien, WA", autoUnderwrite: { held: [PHOTOS], finishedAt: ago(6) }, createdAt: ago(6), updatedAt: ago(6) })],
    events: [
      { contactId: "c1", type: "audit_action", offerId: "h1", address: "2500 Alder St, Milton, WA 98354", at: ago(4), data: { kind: "held_ask", action: "ask_take" } },
      { contactId: "c2", type: "audit_action", offerId: "h2", address: "13025 Ambaum Blvd SW, Burien, WA", at: ago(3), data: { kind: "held_ask", action: "ask_take" } },
    ],
    drafts: [
      { id: "a1", contactId: "c1", status: "sent", inbound: "", outbound: { kind: "take_ask" }, propertyAddress: "2500 Alder St, Milton, WA 98354", createdAt: ago(4), sentAt: ago(4) },
      { id: "i1", contactId: "c1", status: "sent", inbound: "Flooring throughout, kitchen and 3 baths", intent: "small_talk", propertyAddress: "2500 Alder St, Milton, WA 98354", createdAt: ago(3) },
      { id: "a2", contactId: "c2", status: "sent", inbound: "", outbound: { kind: "take_ask" }, propertyAddress: "13025 Ambaum Blvd SW, Burien, WA", createdAt: ago(3), sentAt: ago(3) },
    ],
  });
  const d = deps();
  const r = await run(store, fakeClient(), d);
  assert.deepEqual(d.calls, [], "nothing is asked again");
  assert.deepEqual(r.acted, []);
  const byOffer = Object.fromEntries(r.findings.map((f) => [f.offerId, f]));
  assert.equal(byOffer.h1.kind, "held_call"); assert.match(byOffer.h1.why, /without a number/);
  assert.equal(byOffer.h2.kind, "held_waiting"); assert.equal(byOffer.h2.passAt, new Date(Date.parse(ago(3)) + 7 * 86400000).toISOString());
});

// 2026-10-14: houses we'd told an agent we'd price were closed out by this
// sweep, quietly, and the agent who was waiting on us never heard a thing.
test("a house we retire after promising a number gets a pass text drafted for the agent", async () => {
  const stale = held({ createdAt: ago(16), updatedAt: ago(16), autoUnderwrite: { jobId: "j1", held: [THIN], finishedAt: ago(16) } });
  const promised = { type: "promise_made", contactId: "c1", address: "2500 Alder St, Milton, WA 98354", at: ago(15), data: { what: "number", text: "I'll run it by underwriting today and get back to you with a number." } };
  const proactive = [];
  const d = deps({ releaseHeld: true, startProactive: async (a) => { proactive.push(a); return { job: { id: "p1" } }; } });
  const store = fakeStore({ offers: [stale], events: [promised] });
  const r = await run(store, fakeClient(), d);
  assert.equal(store.book.get("h1").status, "we_passed");
  assert.equal(proactive.length, 1);
  assert.equal(proactive[0].kind, "kind_pass");
  assert.equal(proactive[0].subject.why, "promised");
  assert.equal(proactive[0].subject.owed, "number");
  assert.equal(proactive[0].deps.releaseHeld, false, "switch off: the draft waits for you");
  assert.ok(proactive[0].deps.holdForAPerson, "…and says so, so the 7pm audit never releases it");
  assert.equal(releasableHeld({ status: "draft", intent: "kind_pass", party: "agent", gateClean: true, createdAt: ago(0), autoSend: { decided: false, reason: `needs a person: ${proactive[0].deps.holdForAPerson}` } }, { now: NOW }), false);
  assert.match(r.acted[0].reason, /drafted for you/);

  // Switched on, it goes the way the other pass notes go.
  const on = { ...SAVED, conversationAi: { ...SAVED.conversationAi, heldTriage: { passOnRetire: true } } };
  const proactive2 = [];
  const d2 = deps({ releaseHeld: true, startProactive: async (a) => { proactive2.push(a); return { job: { id: "p2" } }; } });
  await run(fakeStore({ offers: [{ ...stale }], events: [promised] }), fakeClient(), d2, { saved: on });
  assert.equal(proactive2[0].deps.releaseHeld, true);
  assert.equal(proactive2[0].deps.holdForAPerson, undefined);
});

// 2026-10-22 audit: 44 of 101 houses the sweep closed left the agent with
// no word at all. A quiet close now carries the pass note (pass-note.js sends
// it in machine hours, once); the sweep itself still starts no text.
test("a house the sweep retires gets one pass note", async () => {
  const stale = held({ createdAt: ago(16), updatedAt: ago(16), autoUnderwrite: { jobId: "j1", held: [THIN], finishedAt: ago(16) } });
  const d = deps();
  const store = fakeStore({ offers: [stale] });
  const r = await run(store, fakeClient(), d);
  const after = store.book.get("h1");
  assert.equal(after.status, "we_passed");
  assert.equal(after.passNote?.status, "due");
  assert.deepEqual({ code: after.passReason?.code, by: after.passReason?.by }, { code: "quiet", by: "held-sweep" });
  assert.equal(d.calls.filter((c) => c[0] === "proactive").length, 0);
  assert.equal(r.counts.passNotes, 1);
  // The next night it's closed: nothing stamped twice.
  await run(store, fakeClient(), d, { now: NOW + 86400000 });
  assert.equal(store.book.get("h1").passNote.markedAt, after.passNote.markedAt);
});

test("a house the sweep closes because they stopped the bot gets no note", async () => {
  const stale = held({ createdAt: ago(16), updatedAt: ago(16), autoUnderwrite: { jobId: "j1", held: [THIN], finishedAt: ago(16) } });
  const store = fakeStore({ offers: [stale] });
  await run(store, fakeClient({ tags: { c1: ["stop bot"] } }), deps());
  assert.equal(store.book.get("h1").status, "we_passed");
  assert.equal(store.book.get("h1").passNote, undefined);
});

// 2026-12-02: one agent got two take-it asks about two different houses two
// minutes apart, and twelve sibling asks were drafted and superseded. One
// ask at a time, about their newest house; the others wait on that answer.
test("an agent with two houses gets one take-it ask, not two", async () => {
  const older = held({ id: "hA", contactId: "c7", contactName: "Pat Example", address: "101 Example Ave, Kent, WA 98030",
    autoUnderwrite: { held: [THIN, PHOTOS], finishedAt: ago(2) }, createdAt: ago(2) });
  const newer = held({ id: "hB", contactId: "c7", contactName: "Pat Example", address: "202 Sample Rd, Kent, WA 98030",
    autoUnderwrite: { held: [THIN, PHOTOS], finishedAt: ago(1) }, createdAt: ago(1) });
  const drafts = [{ id: "in1", contactId: "c7", status: "sent", inbound: "Could use some updating", intent: "small_talk", createdAt: ago(0.5) }];
  const store = fakeStore({ offers: [older, newer], drafts });
  const asked = [];
  // The ask that went is on their thread, the way a sent take_ask draft is.
  const d = deps({ startProactive: async (a) => {
    const at = new Date(a.now ?? clock).toISOString();
    asked.push(a.subject.address);
    drafts.push({ id: `ask${asked.length}`, contactId: a.contactId, status: "sent", inbound: "", createdAt: at, sentAt: at,
      propertyAddress: a.subject.address, outbound: { kind: "take_ask", offerId: a.offer?.id || null, address: a.subject.address } });
    return { job: { id: `p${asked.length}` } };
  } });
  let clock = NOW;
  const r = await run(store, fakeClient(), d);
  assert.deepEqual(asked, ["202 Sample Rd, Kent, WA 98030"], "one ask, about the newest house");
  assert.equal(r.counts.asked, 1);
  assert.match(r.acted.find((a) => a.offerId === "hA").reason, /one ask at a time/);
  assert.equal(store.events.filter((e) => e.type === "audit_action" && e.offerId === "hA").length, 0, "the other house's ask isn't spent");
  // The next night, no answer yet: the other house still waits.
  clock = NOW + 86400000;
  await run(store, fakeClient(), d, { now: clock });
  assert.equal(asked.length, 1, "still waiting on their answer");
  // They answered: the other house's ask can go.
  drafts.push({ id: "in2", contactId: "c7", status: "sent", inbound: "Not sure on that one, will check", intent: "small_talk", createdAt: new Date(NOW + 1.5 * 86400000).toISOString() });
  clock = NOW + 2 * 86400000;
  await run(store, fakeClient(), d, { now: clock });
  assert.deepEqual(asked, ["202 Sample Rd, Kent, WA 98030", "101 Example Ave, Kent, WA 98030"]);
  // The first ask's draft is written later, off the lane: its claim alone
  // holds the second one in the same run.
  const d2 = deps();
  await run(fakeStore({ offers: [older, newer], drafts: [drafts[0]] }), fakeClient(), d2);
  assert.deepEqual(d2.calls.map((c) => c.slice(0, 3)), [["proactive", "c7", "take_ask"]]);
});
