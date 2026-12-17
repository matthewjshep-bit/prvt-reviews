// conversation-audit.test.mjs — the nightly sweep's runner. The analysis is
// tested in shared/conversation-audit.test.mjs; this is the cursor, the
// claims, and that a remedy goes through the same door as the daytime.

import test from "node:test";
import assert from "node:assert/strict";
import { runConversationAudit, startConversationAudit, maybeRunConversationAudit, getAuditJob, _resetJobs, isReaction, CURSOR_NAME, STALE_RUN_MS, RETRY_GAP_MS, MAX_DAILY_TRIES } from "./conversation-audit.js";
import { isCloser, isPlainNo, MAX_REDRAFT_TRIES } from "./shared/conversation-audit.js";

const settle = () => new Promise((r) => setTimeout(r, 30));
// 7:20pm Pacific on 2026-09-16.
const NOW = Date.parse("2026-09-17T02:20:00Z");
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const SAVED = { aiApiKey: "k", conversationAi: { version: 2, enabled: true } };

const fakeStore = ({ drafts = [], events = [], offers = [] } = {}) => {
  const rows = [...events]; const cursors = new Map();
  return {
    events: rows, cursors,
    async listReplyDrafts(_l, { status = null, since = null } = {}) {
      return drafts.filter((d) => (!status || (Array.isArray(status) ? status.includes(d.status) : d.status === status)) && (!since || d.createdAt >= since));
    },
    async listContactEventsSince(_l, since, { types = null } = {}) { return rows.filter((e) => e.at >= since && (!types || types.includes(e.type))); },
    async appendContactEvents(_l, contactId, add) {
      let inserted = 0;
      for (const r of add) { if (r.dedupeKey && rows.some((e) => e.contactId === contactId && e.dedupeKey === r.dedupeKey)) continue; rows.push({ ...r, contactId }); inserted++; }
      return { inserted, skipped: add.length - inserted };
    },
    async getContactProfile() { return null; }, async upsertContactProfile() { return {}; },
    async listOffers() { return offers; },
    async getJobCursor(l, k) { return cursors.get(`${l}|${k}`) || null; },
    async setJobCursor(l, k, v) { cursors.set(`${l}|${k}`, v); return v; },
    async getOfferSettings() { return SAVED; },
  };
};
const deps = (over = {}) => {
  const calls = [];
  return {
    calls,
    ghlLastMessages: async () => new Map([["c9", { at: ago(5), dir: "in" }]]),
    latestInbound: async (contactId) => ({ body: "Is the number still good?", type: "SMS", at: ago(5), contactId }),
    startReply: async (args) => { calls.push(["reply", args.contactId, args.message]); return { job: { id: "j1" } }; },
    startFollowUpSweep: () => { calls.push(["sweep"]); return { id: "fu1" }; },
    queueOfferSend: async (a) => { calls.push(["queue", a.offerId]); },
    requoteFromAgentNumbers: async (a) => { calls.push(["requote", a.contactId]); return { ok: true }; },
    startProactive: async (a) => { calls.push(["proactive", a.contactId, a.kind]); return { job: { id: "p1" } }; },
    ...over,
  };
};

test("a thread GHL saw with no draft row is re-answered through startReply, claimed first", async () => {
  const store = fakeStore();
  const d = deps();
  const { result, acted } = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(result.findings[0].kind, "unanswered_inbound");
  assert.deepEqual(d.calls, [["reply", "c9", "Is the number still good?"]]);
  assert.equal(acted[0].status, "started");
  assert.ok(store.events.some((e) => e.type === "audit_action" && e.contactId === "c9"), "the claim is on the record");
});

test("a second audit the same night starts nothing twice", async () => {
  const store = fakeStore();
  const d = deps();
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  const again = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW + 600000, pace: 0 });
  assert.equal(d.calls.length, 1);
  // Still unanswered after a try: it goes to Matt's queue, not back to "started".
  assert.equal(again.acted[0].status, "yours");
  assert.equal(again.result.findings[0].action, null);
});

/* ---------- the audit answers what it finds (2026-09-22) ---------- */

// Last night's "From last night" had 18 rows and the bot had touched none of
// them. Seven read "drafting was tried on an earlier run and nothing came of
// it": five were tapbacks or closers, one was a bot-off tag, one was the
// per-contact cap — and none said so.
test("a closer ('Ok thank you') is not an unanswered text: no claim, no reply, and not on Today", async () => {
  assert.equal(isCloser("Ok thank you"), true, "Patrick Cruz");
  assert.equal(isCloser("Sound good."), true, "Brian Rosso");
  assert.equal(isCloser("Will do, thank you"), true, "Gunnar Eklund");
  assert.equal(isCloser("Thanks!"), true);
  assert.equal(isCloser("Sounds good, thanks Matt"), true);
  assert.equal(isCloser("Thanks, what about the roof?"), false, "a question is a question");
  assert.equal(isCloser("we received an offer late this morning"), false, "Michael Lindekugel");
  assert.equal(isCloser("The Seattle one on Bagley has been on the market 3 days. Are you willing to pay closing costs"), false);
  const store = fakeStore();
  const d = deps({ latestInbound: async () => ({ body: "Ok thank you", type: "SMS", at: ago(5) }) });
  const { result, acted } = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(acted[0].status, "skipped");
  assert.match(acted[0].reason, /closer/);
  assert.equal(d.calls.length, 0);
  assert.ok(!store.events.some((e) => e.type === "audit_action"), "no claim spent on a closer");
  assert.ok(!result.findings.some((f) => f.kind === "unanswered_inbound"), "not a finding");
  assert.equal(result.counts.byKind.unanswered_inbound, 0);
});

// Today on 2026-10-02 carried "Yeah for sure. Thanks." as a text we never
// answered: "yeah" wasn't a closing word, so three nights of redrafts ran
// and then it was Matt's.
test("'Yeah for sure. Thanks.' and a laugh are closers", () => {
  assert.equal(isCloser("Yeah for sure. Thanks."), true);
  assert.equal(isCloser("Yea sounds good"), true);
  assert.equal(isCloser("lol ok"), true);
  assert.equal(isCloser("Haha thanks"), true);
  assert.equal(isCloser("😂😂"), true);
  assert.equal(isCloser("yeah but what about the roof?"), false, "a question is still a question");
  assert.equal(isCloser("yeah we got another offer"), false, "news is not a goodbye");
});

test("a tapback is read before the claim, so the next night does not report 'nothing came of it'", async () => {
  const store = fakeStore();
  const d = deps({ latestInbound: async () => ({ body: "Liked \u201CSorry this one didn't work out\u201D", type: "SMS", at: ago(5) }) });
  const first = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.ok(!first.result.findings.some((f) => f.kind === "unanswered_inbound"));
  const again = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW + 86400000, pace: 0 });
  assert.ok(!again.result.findings.some((f) => f.kind === "unanswered_inbound"));
  assert.ok(!again.acted.some((a) => /nothing came of it/.test(a.reason)));
});

test("a redraft the per-contact cap stopped says so on Today and is tried again the next night", async () => {
  const store = fakeStore();
  let calls = 0;
  const d = deps({ startReply: async () => { calls++; return calls === 1 ? { skipped: "this contact's daily cap reached (12/12)", job: null } : { job: { id: "j2" } }; } });
  const first = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(first.acted[0].status, "yours");
  assert.match(first.acted[0].reason, /not drafted: this contact's daily cap/);
  assert.match(first.result.findings[0].why, /daily cap/);
  assert.ok(store.events.some((e) => e.type === "audit_outcome"), "the outcome is on the record");
  const next = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW + 86400000, pace: 0 });
  assert.equal(calls, 2, "tried again");
  assert.equal(next.acted[0].status, "started");
  assert.equal(next.acted[0].jobId, "j2");
});

test("a redraft the bot stood down from names the reason instead of 'nothing came of it'", async () => {
  const store = fakeStore();
  const d = deps();
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  // The reply agent's own record of why it held, written after the claim.
  store.events.push({ contactId: "c9", type: "reply_held", at: ago(-0.1), data: { reason: "bot is off for this contact (tag: stop bot)" } });
  const next = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW + 86400000, pace: 0 });
  assert.equal(d.calls.length, 1, "not retried: the reason is a person's");
  assert.equal(next.acted[0].status, "yours");
  assert.match(next.acted[0].reason, /stood down: bot is off for this contact \(tag: stop bot\)/);
});

test("after MAX_REDRAFT_TRIES nights the text is Matt's, and the row says how many", async () => {
  const store = fakeStore();
  const d = deps();
  let last = null;
  for (let n = 0; n < MAX_REDRAFT_TRIES + 1; n++) {
    last = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW + n * 86400000, pace: 0 });
  }
  assert.equal(d.calls.length, MAX_REDRAFT_TRIES);
  assert.equal(last.acted[0].status, "yours");
  assert.match(last.acted[0].reason, new RegExp(`tried ${MAX_REDRAFT_TRIES} nights running`));
});

test("a redraft the bot would only stand down from, or that would answer the wrong words, is handed over before the claim", async () => {
  const run = (store, d) => runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  // Under contract with them (Christian Simonson, 2026-09-16).
  let store = fakeStore({ offers: [{ id: "o1", contactId: "c9", address: "1415 2nd St", deal: { stage: "under_contract" } }] });
  let d = deps();
  let r = await run(store, d);
  assert.equal(r.acted[0].status, "yours");
  assert.match(r.acted[0].reason, /under contract/);
  // Their newest message has no words; the newest with words is old (Tim Tilbury).
  store = fakeStore(); d = deps({ latestInbound: async () => ({ body: "I'd have to see it", type: "SMS", at: ago(9) }) });
  r = await run(store, d);
  assert.match(r.acted[0].reason, /no text/);
  assert.equal(r.result.findings[0].action, null, "on Matt's queue");
  // Our own sent reply echoed back as their inbound (Julie Leonard): nothing
  // to answer and nothing for Matt (2026-10-04) — off the findings.
  const ours = "Sorry that one didn't land. Any chance the seller would counter?";
  store = fakeStore({ drafts: [{ id: "d1", contactId: "c9", status: "sent", inbound: "thanks", reply: ours, createdAt: ago(30), sentAt: ago(30) }] });
  d = deps({ latestInbound: async () => ({ body: ours, type: "Email", at: ago(5) }) });
  r = await run(store, d);
  assert.match(r.acted[0].reason, /echoed/);
  assert.equal(r.acted[0].status, "skipped");
  assert.equal(r.result.findings.length, 0, "not on Matt's queue");
  assert.equal(d.calls.length, 0);
  assert.ok(!store.events.some((e) => e.type === "audit_action"), "no claim spent");
});

test("a dry run writes no events and starts nothing; the bot switched off reports and touches nothing", async () => {
  const store = fakeStore();
  const d = deps();
  const dry = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, dryRun: true, pace: 0 });
  assert.equal(dry.result.findings.length, 1);
  assert.equal(dry.acted.length, 0);
  assert.equal(store.events.length, 0);
  const off = await runConversationAudit({ client: {}, locationId: "L", saved: { ...SAVED, conversationAi: { version: 2, enabled: false } }, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(off.result.findings.length, 1, "findings are findings");
  assert.match(off.reason, /switched off/);
  assert.equal(d.calls.length, 0);
});

test("a held draft's clock is written with the reply agent's own key, so the two never both set one", async () => {
  const held = { id: "h", contactId: "c1", contactName: "Thomas", party: "agent", status: "draft", inbound: "That are willing to go to 670", reply: "…", intent: "counter", createdAt: ago(4), autoSend: { decided: false, reason: "a counter is a person's call" }, flags: [] };
  const store = fakeStore({ drafts: [held] });
  const d = deps({ ghlLastMessages: async () => new Map() });
  const { acted } = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(acted[0].status, "clocked");
  const clock = store.events.find((e) => e.type === "checkin_requested");
  assert.match(clock.dedupeKey, /^checkin_requested:unanswered:c1:\d{4}-\d{2}-\d{2}$/);
  assert.equal(clock.data.by, "audit");
  // The reply agent already set it for that day: the audit's is a no-op.
  const store2 = fakeStore({ drafts: [held], events: [{ contactId: "c1", type: "checkin_requested", at: ago(3.9), dedupeKey: clock.dedupeKey, data: { kind: "unanswered", dueAt: clock.data.dueAt } }] });
  const r2 = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store: store2, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(r2.acted.length, 0, "the finding already has its clock");
});

test("GHL down: the audit still runs, the no-row case is skipped, and the result says so", async () => {
  const store = fakeStore();
  const d = deps({ ghlLastMessages: async () => { throw new Error("403"); } });
  const { result } = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(result.ghlRead, false);
  assert.equal(result.findings.length, 0);
});

test("the audit runs once in its hour, a failed one comes back that evening, and a stale one is not a running one", async () => {
  _resetJobs();
  const store = fakeStore();
  const d = deps({ ghlLastMessages: async () => new Map() });
  const base = { client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: false, deps: d };
  assert.equal(await maybeRunConversationAudit({ ...base, now: Date.parse("2026-09-16T22:10:00Z") }), false, "3pm is not the hour");
  assert.equal(await maybeRunConversationAudit({ ...base, now: NOW }), true, "7:20pm is");
  await settle();
  assert.equal(getAuditJob("L").status, "done");
  const doc = store.cursors.get(`L|${CURSOR_NAME}`).doc;
  assert.equal(doc.run, null);
  assert.equal(doc.last.status, "done");
  assert.equal(await maybeRunConversationAudit({ ...base, now: NOW + 600000 }), false, "already ran tonight");

  // Failed at 7:20: back after the gap, up to the cap, within the window.
  _resetJobs();
  store.cursors.set(`L|${CURSOR_NAME}`, { at: new Date(NOW).toISOString(), doc: { tries: 1, lastDaily: new Date(NOW).toISOString(), failed: true, error: "boom" } });
  assert.equal(await maybeRunConversationAudit({ ...base, now: NOW + RETRY_GAP_MS - 1000 }), false);
  assert.equal(await maybeRunConversationAudit({ ...base, now: NOW + RETRY_GAP_MS + 1000 }), true);
  await settle();
  _resetJobs();
  store.cursors.set(`L|${CURSOR_NAME}`, { at: new Date(NOW).toISOString(), doc: { tries: MAX_DAILY_TRIES, lastDaily: new Date(NOW).toISOString(), failed: true } });
  assert.equal(await maybeRunConversationAudit({ ...base, now: NOW + RETRY_GAP_MS + 1000 }), false, "tries are spent");

  // Vanished mid-run (a deploy): stale after half an hour, retried.
  _resetJobs();
  store.cursors.set(`L|${CURSOR_NAME}`, { at: new Date(NOW).toISOString(), doc: { tries: 1, lastDaily: new Date(NOW).toISOString(), run: { id: "x", startedAt: new Date(NOW).toISOString() } } });
  assert.equal(await maybeRunConversationAudit({ ...base, now: NOW + 10 * 60000 }), false);
  assert.equal(await maybeRunConversationAudit({ ...base, now: NOW + STALE_RUN_MS + RETRY_GAP_MS }), true);
  await settle();
  assert.equal(store.cursors.get(`L|${CURSOR_NAME}`).doc.last.status, "done");
});

test("the run is on the cursor while it goes and summarised there when it's over", async () => {
  _resetJobs();
  const store = fakeStore();
  const job = startConversationAudit({ client: {}, locationId: "L2", saved: SAVED, store, sendsEnabled: true, deps: deps(), trigger: "manual", dryRun: true, now: NOW, pace: 0 });
  assert.equal(job.status, "running");
  await settle();
  const doc = store.cursors.get(`L2|${CURSOR_NAME}`).doc;
  assert.equal(doc.run, null);
  assert.equal(doc.last.dryRun, true);
  assert.equal(doc.last.counts.touched, 1);
  assert.equal(doc.last.findings.length, 1);
});

test("a finding the audit already reported on an earlier run says so, instead of reading as new", async () => {
  _resetJobs();
  const store = fakeStore();
  startConversationAudit({ client: {}, locationId: "L3", saved: SAVED, store, sendsEnabled: false, deps: deps(), trigger: "daily", dryRun: true, now: NOW, pace: 0 });
  await settle();
  const first = store.cursors.get(`L3|${CURSOR_NAME}`).doc.last;
  assert.equal(first.findings[0].firstSeenAt, new Date(NOW).toISOString(), "first seen tonight");
  assert.equal(first.counts.carried, 0);
  // The next run, the same text is still unanswered: same thing, same anchor.
  _resetJobs();
  startConversationAudit({ client: {}, locationId: "L3", saved: SAVED, store, sendsEnabled: false, deps: deps(), trigger: "manual", dryRun: true, now: NOW + 4 * 3600000, pace: 0 });
  await settle();
  const second = store.cursors.get(`L3|${CURSOR_NAME}`).doc.last;
  assert.equal(second.findings.length, 1);
  assert.equal(second.findings[0].firstSeenAt, new Date(NOW).toISOString(), "carried from the night before");
  assert.equal(second.counts.carried, second.counts.owed, "every finding Matt owes tonight was on last night's list");
});

test("a failed run between two good runs doesn't reset 'on the list since'", async () => {
  _resetJobs();
  const store = fakeStore();
  const step = 6 * 3600000;   // runs a few hours apart (a retry, a manual run)
  const run = async (now, d = deps()) => {
    _resetJobs();
    startConversationAudit({ client: {}, locationId: "L4", saved: SAVED, store, sendsEnabled: false, deps: d, trigger: "daily", dryRun: true, now, pace: 0 });
    await settle();
    return store.cursors.get(`L4|${CURSOR_NAME}`).doc.last;
  };
  const first = await run(NOW);
  assert.equal(first.findings[0].firstSeenAt, new Date(NOW).toISOString());
  // The next night the run dies part way: its summary has no findings.
  const broken = new Proxy({}, { get: (_t, k) => { if (k === "then") return undefined; throw new Error("boom"); } });
  const failed = await run(NOW + step, deps({ ghlLastMessages: async () => broken }));
  assert.equal(failed.status, "error");
  assert.equal(failed.findings.length, 0);
  // The night after, GHL is down: the text with no draft row can't be seen.
  const partial = await run(NOW + 2 * step, deps({ ghlLastMessages: async () => { throw new Error("403"); } }));
  assert.equal(partial.ghlRead, false);
  assert.equal(partial.findings.length, 0);
  // Back to normal: still the same text, on the list since the first night.
  const back = await run(NOW + 3 * step);
  assert.equal(back.findings.length, 1);
  assert.equal(back.findings[0].firstSeenAt, new Date(NOW).toISOString());
});


test("a tapback is not re-answered", async () => {
  assert.equal(isReaction("\u200B\u{1F44D}\u200B to \u201C Sounds good, thanks. \u201D"), true, "Alicia Reid, 2026-09-15");
  assert.equal(isReaction("Liked \u201CHope it signs for them.\u201D"), true);
  assert.equal(isReaction("Sounds good!"), false);
  assert.equal(isReaction("Not a fixer. Thanks for checking"), false);
  const store = fakeStore();
  const d = deps({ latestInbound: async () => ({ body: "\u{1F44D} to \u201CHope it signs.\u201D", type: "SMS", at: ago(5) }) });
  const { acted } = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(acted[0].status, "skipped");
  assert.match(acted[0].reason, /reaction/);
  assert.equal(d.calls.length, 0);
});

test("loose: a held holding-reply is scheduled at the next open minute, and a stalled counter starts a counter_nudge", async () => {
  const held = { id: "h", contactId: "c1", contactName: "Gary", party: "agent", status: "draft", inbound: "Seller wants 850", reply: "Let me run that by my partner and come back to you.", intent: "counter", createdAt: ago(3), autoSendable: true, needsHuman: false, autoSend: { decided: false, reason: "a counter is a person's call" }, flags: [] };
  const stalled = { id: "o1", contactId: "c2", contactName: "Gabe", address: "3831 Bagley Ave N, Seattle, WA", cashAmount: 732000, status: "countered", statusAt: ago(200), createdAt: ago(400), sends: [{ ts: ago(400), results: { sms: { ok: true } } }], followUps: [], counter: { amount: 850000, at: ago(144) } };
  const store = fakeStore({ drafts: [held], offers: [stalled] });
  store.getReplyDraft = async (id) => (id === "h" ? held : null);
  store.updateReplyDraft = async (id, doc) => { Object.assign(held, doc); return true; };
  store.getOffer = async (id) => (id === "o1" ? stalled : null);
  const d = deps({ ghlLastMessages: async () => new Map() });
  const { acted } = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  const rel = acted.find((a) => a.action === "release");
  assert.equal(rel.status, "queued");
  assert.equal(held.status, "scheduled");
  assert.ok(Date.parse(held.sendAt) > NOW, "at the next open minute, never now");
  assert.match(held.autoSend.reason, /released by the nightly audit/);
  const nudge = acted.find((a) => a.action === "nudge_counter");
  assert.ok(nudge, JSON.stringify(acted));
  assert.deepEqual(d.calls.find((c) => c[0] === "proactive"), ["proactive", "c2", "counter_nudge"]);
});

// While you price by hand (2026-12-16): the nudge was claimed for the night,
// then startProactive refused it because nobody had checked the app's
// number. Asked first now, and nothing claimed.
test("a nudge on a floated number nobody checked was claimed and then refused, instead of waiting for your approval", async () => {
  const floated = (over = {}) => ({ id: "o1", contactId: "c2", contactName: "Gabe", address: "3831 Bagley Ave N, Seattle, WA", cashAmount: 732000, status: "new", statusAt: ago(200), createdAt: ago(400),
    sends: [], followUps: [], proactive: { realmCheckAt: ago(150) }, autoUnderwrite: { jobId: "uw1", startedAt: ago(401) }, ...over });
  const LADDER = { ...SAVED, conversationAi: { version: 2, enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true } } } } } } };
  const run = async (offer, saved = LADDER) => {
    const store = fakeStore({ offers: [offer] });
    store.getOffer = async (id) => (id === "o1" ? offer : null);
    store.cursors.set("L|followUp", { at: ago(2) });
    const d = deps({ ghlLastMessages: async () => new Map() });
    const { acted } = await runConversationAudit({ client: {}, locationId: "L", saved, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
    return { row: acted.find((a) => a.action === "nudge_offer"), calls: d.calls.filter((c) => c[0] === "proactive"), claims: store.events.filter((e) => e.type === "audit_action") };
  };
  const waits = await run(floated());
  assert.ok(waits.row, "the finding is still on the list");
  assert.deepEqual(waits.calls, []);
  assert.equal(waits.claims.length, 0, "nothing claimed, so the next night can still nudge it");
  assert.match(waits.row.reason, /waiting for you to approve the number/);
  for (const [why, offer, saved] of [["approved", floated({ approved: { amount: 732000, at: ago(10) } }), LADDER],
    ["pricing on", floated(), { ...LADDER, autoPricing: { enabled: true, since: "2026-01-01T00:00:00.000Z" } }]]) {
    const r = await run(offer, saved);
    assert.deepEqual(r.calls, [["proactive", "c2", "offer_nudge"]], why);
    assert.equal(r.claims.length, 1, why);
  }
});

test("a run by hand at noon does not count as the night's run", async () => {
  _resetJobs();
  const store = fakeStore();
  const d = deps({ ghlLastMessages: async () => new Map() });
  const noon = Date.parse("2026-09-16T19:40:00Z");
  startConversationAudit({ client: {}, locationId: "L3", saved: SAVED, store, sendsEnabled: false, deps: d, trigger: "manual", dryRun: true, now: noon, pace: 0 });
  await settle();
  assert.ok(store.cursors.get(`L3|${CURSOR_NAME}`).at, "the cursor was stamped by hand");
  _resetJobs();
  assert.equal(await maybeRunConversationAudit({ client: {}, locationId: "L3", saved: SAVED, store, sendsEnabled: false, deps: d, now: NOW }), true, "7pm still runs");
  await settle();
  assert.equal(await maybeRunConversationAudit({ client: {}, locationId: "L3", saved: SAVED, store, sendsEnabled: false, deps: d, now: NOW + 600000 }), false, "and only once");
});

/* ---------- the daytime pass (2026-09-17) ---------- */

const { maybeRunDaytimeDriver, DAY_CURSOR_NAME } = await import("./conversation-audit.js");
const ELEVEN = Date.parse("2026-09-17T18:05:00Z");            // 11:05am Pacific, a Thursday
const agoFrom = (t, h) => new Date(t - h * 3600000).toISOString();
const DAY_SAVED = { aiApiKey: "k", conversationAi: { version: 2, enabled: true, driver: { daytime: { enabled: true } } } };
const heldCounter = (t, minutesOld) => ({ id: "h", contactId: "c1", contactName: "Gary", party: "agent", status: "draft", inbound: "Seller wants 850", reply: "Let me run that by my partner and come back to you.", intent: "counter", createdAt: new Date(t - minutesOld * 60000).toISOString(), autoSendable: true, needsHuman: false, autoSend: { decided: false, reason: "a counter is a person's call" }, flags: [] });
const heldQuestion = (t, minutesOld) => ({ ...heldCounter(t, minutesOld), id: "q", intent: "question", inbound: "when can you close?", reply: "We can close in two weeks.", autoSend: { decided: false, reason: "question is not on the agent auto-send list" } });
const draftStore = (row) => {
  const store = fakeStore({ drafts: [row] });
  store.getReplyDraft = async (id) => (id === row.id ? row : null);
  store.updateReplyDraft = async (id, doc) => { Object.assign(row, doc); return true; };
  return store;
};
const runDay = (store, d, now = ELEVEN) => runConversationAudit({ client: {}, locationId: "L", saved: DAY_SAVED, store, sendsEnabled: true, deps: d, now, pace: 0, mode: "day" });

test("a reply held ten minutes ago is not released at 11am: you may be about to decide it", async () => {
  const row = heldQuestion(ELEVEN, 10);
  const { acted } = await runDay(draftStore(row), deps({ ghlLastMessages: async () => new Map() }));
  assert.equal(acted.some((a) => a.action === "release"), false);
  assert.equal(row.status, "draft");
});

test("by day a held reply two hours old that is not a person's call is released, and says who released it", async () => {
  const row = heldQuestion(ELEVEN, 150);
  const { acted } = await runDay(draftStore(row), deps({ ghlLastMessages: async () => new Map() }));
  assert.equal(acted.find((a) => a.action === "release")?.status, "queued");
  assert.equal(row.status, "scheduled");
  assert.match(row.autoSend.reason, /released by the daytime pass/);
});

test("by day a counter is never released however old; the same counter is still released at night", async () => {
  const day = heldCounter(ELEVEN, 300);
  await runDay(draftStore(day), deps({ ghlLastMessages: async () => new Map() }));
  assert.equal(day.status, "draft", "a person's call stays a person's by day");
  const night = heldCounter(NOW, 300);
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store: draftStore(night), sendsEnabled: true, deps: deps({ ghlLastMessages: async () => new Map() }), now: NOW, pace: 0 });
  assert.equal(night.status, "scheduled", "the night's rule is unchanged");
});

test("by day the follow-up sweep is not started and the held underwrites are left for the night", async () => {
  const sent = { id: "o1", contactId: "c2", contactName: "Gabe", address: "3831 Bagley Ave N, Seattle, WA", cashAmount: 732000, status: "sent", statusAt: agoFrom(ELEVEN, 200), createdAt: agoFrom(ELEVEN, 400), sends: [{ ts: agoFrom(ELEVEN, 200), results: { sms: { ok: true } } }], followUps: [] };
  const heldUw = { id: "h1", contactId: "c3", address: "1 Oak St, Kent, WA", status: "draft", createdAt: agoFrom(ELEVEN, 30), autoUnderwrite: { jobId: "j", held: ["only 1 priced comps — the price proxy needs 6"], finishedAt: agoFrom(ELEVEN, 30) } };
  const saved = { aiApiKey: "k", conversationAi: { version: 2, enabled: true, driver: { daytime: { enabled: true } }, parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true } } } } } } };
  const d = deps({ ghlLastMessages: async () => new Map() });
  const { acted, result } = await runConversationAudit({ client: {}, locationId: "L", saved, store: fakeStore({ offers: [sent, heldUw] }), sendsEnabled: true, deps: d, now: ELEVEN, pace: 0, mode: "day" });
  assert.equal(d.calls.some((c) => c[0] === "sweep"), false);
  assert.equal(acted.some((a) => a.action === "run_follow_up_sweep" && a.status === "started"), false);
  assert.equal(result.counts.held, undefined, "no held sweep, so no GHL reads per held house every two hours");
});

test("by day a stalled counter is not nudged when the thread's brake is on", async () => {
  const stalled = { id: "o1", contactId: "c2", contactName: "Gabe", address: "3831 Bagley Ave N, Seattle, WA", cashAmount: 732000, status: "countered", statusAt: agoFrom(ELEVEN, 200), createdAt: agoFrom(ELEVEN, 400), sends: [{ ts: agoFrom(ELEVEN, 400), results: { sms: { ok: true } } }], followUps: [], counter: { amount: 850000, at: agoFrom(ELEVEN, 144) } };
  const cross = { id: "x", contactId: "c2", party: "agent", status: "superseded", intent: "counter", inbound: "I already told you, 850 is the number", reply: "", createdAt: agoFrom(ELEVEN, 40) };
  const store = fakeStore({ offers: [stalled], drafts: [cross] });
  store.getOffer = async () => stalled;
  const d = deps({ ghlLastMessages: async () => new Map() });
  const { acted } = await runConversationAudit({ client: {}, locationId: "L", saved: DAY_SAVED, store, sendsEnabled: true, deps: d, now: ELEVEN, pace: 0, mode: "day" });
  assert.equal(d.calls.some((c) => c[0] === "proactive"), false);
  assert.match(acted.find((a) => a.kind === "counter_stalled")?.reason || "", /irritated|annoyed/);
});

test("the daytime pass: off by default, every two hours inside its window, never at night, and it never overwrites last night's result", async () => {
  _resetJobs();
  const store = fakeStore();
  const d = deps({ ghlLastMessages: async () => new Map() });
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LD", saved: SAVED, store, deps: d, now: ELEVEN }), false, "with the switch off nothing runs by day");
  store.cursors.set(`LD|${CURSOR_NAME}`, { at: ago(16), doc: { last: { id: "last-night" }, lastDaily: ago(16) } });
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LD", saved: DAY_SAVED, store, deps: d, now: ELEVEN }), true);
  await settle();
  assert.equal(store.cursors.get(`LD|${CURSOR_NAME}`).doc.last.id, "last-night", "Today's 'From last night' still reads the night");
  const day = store.cursors.get(`LD|${DAY_CURSOR_NAME}`);
  assert.ok(day.doc.last, "the day's result is on its own cursor");
  assert.equal(day.doc.last.trigger, "daytime");
  _resetJobs();
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LD", saved: DAY_SAVED, store, deps: d, now: ELEVEN + 60 * 60000 }), false, "a second pass inside two hours is refused");
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LD", saved: DAY_SAVED, store, deps: d, now: ELEVEN + 125 * 60000 }), true, "two hours on, it runs again");
  await settle(); _resetJobs();
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LD", saved: DAY_SAVED, store, deps: d, now: Date.parse("2026-09-18T02:30:00Z") }), false, "7:30pm Pacific is the night audit's");
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LD", saved: DAY_SAVED, store, deps: d, now: Date.parse("2026-09-19T18:05:00Z") }), false, "Saturday: what it starts is machine-started, and weekends are replies only");
});

// 2026-11: a day off Matt lists is a day the machine doesn't work, like a
// Saturday, so the pass that starts machine texts by day doesn't run on it.
test("the daytime pass doesn't run on a day off", async () => {
  _resetJobs();
  const store = fakeStore();
  const d = deps({ ghlLastMessages: async () => new Map() });
  const off = { ...DAY_SAVED, conversationAi: { ...DAY_SAVED.conversationAi, autoSend: { offDays: ["2026-09-17"] } } };
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LO", saved: off, store, deps: d, now: ELEVEN }), false);
  assert.equal(store.cursors.get(`LO|${DAY_CURSOR_NAME}`), undefined, "no run was claimed");
  const another = { ...DAY_SAVED, conversationAi: { ...DAY_SAVED.conversationAi, autoSend: { offDays: ["2026-09-18"] } } };
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LO", saved: another, store, deps: d, now: ELEVEN }), true, "another day's off doesn't count");
  await settle(); _resetJobs();
});

test("a daytime run that died is retried once it is stale, not before", async () => {
  _resetJobs();
  const store = fakeStore();
  const d = deps({ ghlLastMessages: async () => new Map() });
  store.cursors.set(`LS|${DAY_CURSOR_NAME}`, { at: agoFrom(ELEVEN, 0.2), doc: { lastRun: agoFrom(ELEVEN, 0.2), tries: 1, day: "2026-09-17", run: { id: "dead", startedAt: agoFrom(ELEVEN, 0.2) } } });
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LS", saved: DAY_SAVED, store, deps: d, now: ELEVEN }), false, "twelve minutes in, it may still be going");
  assert.equal(await maybeRunDaytimeDriver({ client: {}, locationId: "LS", saved: DAY_SAVED, store, deps: d, now: ELEVEN + STALE_RUN_MS }), true);
  await settle();
});

test("the timers ride the daytime pass, and never the night's", async () => {
  const ran = [];
  const d = deps({ ghlLastMessages: async () => new Map(), runTodayTimers: async () => { ran.push("timers"); return { results: [{ kind: "offer_ready", move: "float", status: "started", contactId: "c1" }] }; } });
  const { acted } = await runConversationAudit({ client: {}, locationId: "L", saved: DAY_SAVED, store: fakeStore(), sendsEnabled: true, deps: d, now: ELEVEN, pace: 0, mode: "day" });
  assert.deepEqual(ran, ["timers"]);
  assert.ok(acted.some((a) => a.kind === "timer_offer_ready" && a.status === "started"));
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store: fakeStore(), sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.deepEqual(ran, ["timers"], "7pm changes nothing");
});

/* ---------- Today is only what needs Matt (2026-09-30) ---------- */

// Matt: "a lot of the ones you flagged from last night don't need anything
// from me — they're just responses to me asking if anything has crossed the
// desk. If they say 'no' nothing else we need to do." Mark Hulen's "No /
// Sorry" to our check-in sat on Today as "Texts we never answered".
test("a plain no to our check-in needs no answer and no row, unless there's an offer on the table", async () => {
  for (const no of ["No\nSorry", "Nope", "No sorry", "Not right now", "Nothing right now, thanks", "Not a project", "Not at the moment!", "nothing yet", "No not currently", "Nothing on my end", "Unfortunately no"]) {
    assert.equal(isPlainNo(no), true, no);
  }
  for (const not of ["No, but I have one in Kent coming next month", "No?", "Not this one, what else do you have?", "No 1234 Main St is pending", "Nothing yet but I'll send the Tacoma one Friday"]) {
    assert.equal(isPlainNo(not), false, not);
  }
  const store = fakeStore();
  const d = deps({ latestInbound: async () => ({ body: "No\nSorry", type: "SMS", at: ago(5) }) });
  const { result, acted } = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(acted[0].status, "skipped");
  assert.match(acted[0].reason, /a no to our check-in/);
  assert.equal(d.calls.length, 0, "no reply drafted");
  assert.ok(!result.findings.some((f) => f.kind === "unanswered_inbound"), "not a finding");

  const withOffer = fakeStore({ offers: [{ id: "o1", contactId: "c9", address: "1 Main St, Kent, WA", status: "sent", statusAt: ago(48), createdAt: ago(72), sends: [{ ts: ago(48) }] }] });
  const d2 = deps({ latestInbound: async () => ({ body: "No", type: "SMS", at: ago(5) }) });
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store: withOffer, sendsEnabled: true, deps: d2, now: NOW, pace: 0 });
  assert.deepEqual(d2.calls, [["reply", "c9", "No"]], "a no with our offer out may be their pass: the reply agent records it");
});

// The same day's rows, read in GHL: three were goodbyes ("Sounds good! Thank
// you for reaching out, have a good weekend!", "🙏🏻", "Sounds great man! I
// will do that"), and two were leads behind a stop-bot tag whose rows said
// only "a reply was started on an earlier run tonight".
test("goodbyes are closers, however they're spelled", () => {
  for (const bye of ["Sounds good! Thank you for reaching out, have a good weekend!", "🙏🏻", "Sounds great man! I will do that", "Please do!", "Will do, appreciate it"]) {
    assert.equal(isCloser(bye), true, bye);
  }
  assert.equal(isCloser("I will keep an eye out! Remind me again on what price ranges you are looking at?"), false);
  assert.equal(isCloser("7022 in Kenmore is the only thing close."), false);
});

// 2026-10-14: the eXp desk's menu and Redfin's "different number for texting"
// sat as texts we never answered.
test("a brokerage auto-reply isn't a text we never answered", async () => {
  const d = deps({ latestInbound: async () => ({ body: "Hello, and thank you for contacting the eXpert Care Desk at eXp Realty. Press 1 for eXp Realty US or Canada.", type: "SMS", at: ago(5) }) });
  const { acted } = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store: fakeStore(), sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(acted[0].status, "skipped");
  assert.match(acted[0].reason, /an auto-reply, not a person/);
  assert.equal(d.calls.length, 0, "no reply drafted");
});

test("a lead followed by 'not really' is still answered: every unanswered text is read, not just the last", async () => {
  const store = fakeStore();
  const d = deps({
    latestInbound: async () => ({ body: "Otherwise. Not really", type: "SMS", at: ago(5) }),
    unansweredInbound: async () => ["We just have the one in south park but 2 neighbors want to sell", "Otherwise. Not really"],
  });
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  assert.equal(d.calls.length, 1, "redrafted");
  const leadThenNo = deps({ latestInbound: async () => ({ body: "No", type: "SMS", at: ago(5) }), unansweredInbound: async () => ["Just the one on 5th Ave that the owner wants gone", "No"] });
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store: fakeStore(), sendsEnabled: true, deps: leadThenNo, now: NOW, pace: 0 });
  assert.equal(leadThenNo.calls.length, 1, "the lead before the no is answered");
  const bye = deps({ latestInbound: async () => ({ body: "Nope", type: "SMS", at: ago(5) }), unansweredInbound: async () => ["Sounds good!", "Nope"] });
  const r = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store: fakeStore(), sendsEnabled: true, deps: bye, now: NOW, pace: 0 });
  assert.equal(bye.calls.length, 0);
  assert.equal(r.acted[0].status, "skipped");
});

test("when the bot stood down (a stop-bot tag), the row says so and shows their text, even the same night", async () => {
  const store = fakeStore();
  const d = deps({ latestInbound: async () => ({ body: "7022 in Kenmore is the only thing close.", type: "SMS", at: ago(5) }) });
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  store.events.push({ contactId: "c9", type: "reply_held", at: ago(-0.1), data: { reason: "bot is off for this contact (tag: stop bot)" } });
  const again = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW + 600000, pace: 0 });
  assert.equal(again.acted[0].status, "yours");
  assert.match(again.acted[0].reason, /stood down: bot is off for this contact/);
  const f = again.result.findings.find((x) => x.contactId === "c9");
  assert.equal(f.evidence.inbound, "7022 in Kenmore is the only thing close.");
});

// 2026-10-04: three goodbyes sat on the Desk as "texts we never answered".
test("'Gotcha', 'I'll keep you in mind!' and a laugh that ends in ok are goodbyes; a request is not", () => {
  for (const bye of ["Gotcha", "I'll keep you in mind!", "Ugly 😂😂 ok.", "Sorry! Will do!", "No worries, all good"]) assert.equal(isCloser(bye), true, bye);
  for (const ask of ["call me ok", "send it over ok", "What about Tuesday ok", "2 more units ok", "Snohomish king and pierce"]) assert.equal(isCloser(ask), false, ask);
});

test("after three nights with nothing to say, a text that asks nothing is settled, not yours", async () => {
  const store = fakeStore();
  const d = deps({ latestInbound: async () => ({ body: "Snohomish king and pierce", type: "SMS", at: ago(5) }) });
  let last = null;
  for (let n = 0; n < MAX_REDRAFT_TRIES + 1; n++) {
    last = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW + n * 86400000, pace: 0 });
  }
  assert.equal(d.calls.length, MAX_REDRAFT_TRIES);
  assert.equal(last.acted[0].status, "skipped");
  assert.match(last.acted[0].reason, /nothing to answer/);
  assert.equal(last.result.findings.some((f) => f.contactId === "c9"), false, "not on the Desk");
  assert.ok(store.events.some((e) => e.type === "reply_not_needed" && e.contactId === "c9"), "settled on the record");
});

test("'you have the thread' holds only while you're texting them: the next night the bot answers", async () => {
  const store = fakeStore();
  const d = deps({ latestInbound: async () => ({ body: "Snohomish king and pierce", type: "SMS", at: ago(5) }) });
  await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW, pace: 0 });
  store.events.push({ contactId: "c9", type: "reply_held", at: ago(-0.1), data: { reason: "you replied to them 25 minutes ago — you have the thread" } });
  const next = await runConversationAudit({ client: {}, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: d, now: NOW + 86400000, pace: 0 });
  assert.equal(d.calls.length, 2, "tried again");
  assert.notEqual(next.acted[0].status, "yours");
});

// 2026-10-20 (no Today): a thanks held for days is closed by the audit, the
// way Matt would have pressed Dismiss; a question held for him is left alone.
test("the audit closes a day-old held thanks and leaves a held question", async () => {
  const drafts = [
    { id: "q1", contactId: "c1", party: "agent", status: "draft", intent: "small_talk", inbound: "Thanks!", reply: "", createdAt: ago(30), flags: [] },
    { id: "q2", contactId: "c2", party: "agent", status: "draft", intent: "question", inbound: "What's your number?", reply: "Matt's on it.", createdAt: ago(30),
      autoSend: { decided: false, reason: "needs a person: no number read" }, flags: [] },
  ];
  const store = fakeStore({ drafts });
  const updated = new Map();
  store.getReplyDraft = async (id) => updated.get(id) || drafts.find((d) => d.id === id) || null;
  store.updateReplyDraft = async (id, d) => { updated.set(id, d); return d; };
  const { acted } = await runConversationAudit({ client: null, locationId: "L", saved: SAVED, store, sendsEnabled: true, deps: deps({ ghlLastMessages: async () => new Map() }), now: NOW, pace: 0 });
  assert.equal(updated.get("q1")?.status, "dismissed");
  assert.match(updated.get("q1").flags.join(" "), /closed by the nightly audit: small talk — nothing to answer/);
  assert.equal(updated.has("q2") && updated.get("q2").status === "dismissed", false, "the question stays");
  assert.ok(acted.some((r) => r.kind === "quiet_hold" && r.status === "closed"));
});

// 2026-11-09 audit: the audit started only on a tick inside the 7pm hour, so
// a run of deploys across 7pm skipped the night (the held sweep, the redrafts,
// the leak count) with nothing said.
test("a deploy across seven pm does not skip the audit", async () => {
  _resetJobs();
  const store = fakeStore();
  const d = deps({ ghlLastMessages: async () => new Map() });
  const base = { client: {}, locationId: "L-DEPLOY", saved: SAVED, store, sendsEnabled: false, deps: d };
  store.cursors.set(`L-DEPLOY|${CURSOR_NAME}`, { at: new Date(NOW - 86400000).toISOString(), doc: { tries: 1, lastDaily: new Date(NOW - 86400000).toISOString(), last: { status: "done" } } });
  const eightTen = Date.parse("2026-09-17T03:10:00Z");   // 8:10pm Pacific, the first tick after a deploy
  assert.equal(await maybeRunConversationAudit({ ...base, now: eightTen }), true);
  await settle();
  assert.equal(getAuditJob("L-DEPLOY").status, "done");
  assert.equal(await maybeRunConversationAudit({ ...base, now: eightTen + 30 * 60000 }), false, "and only once");
  assert.equal(await maybeRunConversationAudit({ ...base, now: Date.parse("2026-09-17T05:10:00Z") }), false, "10pm is past the window");
});
