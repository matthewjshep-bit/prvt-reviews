import test from "node:test";
import assert from "node:assert/strict";
import { auditConversations, auditActions, auditDedupeKey, summarize, stillOwed, markCarried, carriedFinding, quietHolds, AUDIT_KINDS, MAX_REDRAFTS } from "./conversation-audit.js";
import { normalizeConversationAi } from "./conversation-ai.js";

// 7:30pm Pacific on the day of the three quiet threads.
const NOW = Date.parse("2026-09-17T02:30:00Z");
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const CFG = normalizeConversationAi({ version: 2 });
const ladderOn = normalizeConversationAi({ version: 2, parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true } } } } } });

const draft = (over = {}) => ({ id: `d${Math.random().toString(36).slice(2, 7)}`, contactId: "c1", contactName: "Colin Foote", party: "agent", status: "sent",
  inbound: "Any update?", reply: "Yes, running it today.", intent: "question", createdAt: ago(3), sentAt: ago(2.9), autoSend: { decided: true, reason: "" }, flags: [], ...over });
const offer = (over = {}) => ({ id: "o1", contactId: "c1", contactName: "Colin Foote", address: "15605 NE 1st St, Bellevue, WA 98008", cashAmount: 782500,
  status: "sent", statusAt: ago(100), createdAt: ago(120), sends: [{ ts: ago(100), results: { sms: { ok: true } } }], followUps: [], ...over });
const audit = (args) => auditConversations({ config: CFG, now: NOW, ...args });

test("every kind is present in order, and a day with nothing owed is counted, not listed", () => {
  const r = audit({ drafts: [draft()], events: [], offers: [] });
  assert.deepEqual(AUDIT_KINDS.map((k) => k.key).slice(0, 3), ["unanswered_inbound", "realm_yes_no_offer", "promise_open_overdue"]);
  assert.equal(r.findings.length, 0);
  assert.equal(r.counts.touched, 1);
  assert.equal(r.counts.answered, 1);
  assert.deepEqual(r.quietWins.map((q) => q.contactId), ["c1"]);
  assert.match(summarize(r), /checked 1 thread · 1 answered · 0 queued/);
});

test("a text that turned from unanswered into a held draft overnight still reads as carried, and a new one as new", () => {
  const prev = { status: "done", startedAt: ago(24), findings: [
    { kind: "unanswered_inbound", contactId: "c1", anchorAt: ago(30), firstSeenAt: ago(48), severity: "now" },
    { kind: "held_aging", contactId: "c2", anchorAt: ago(40), severity: "soon" },
  ] };
  const tonight = [
    { kind: "held_aging", contactId: "c1", anchorAt: ago(30), severity: "soon" },
    { kind: "held_aging", contactId: "c2", anchorAt: ago(40), severity: "soon" },
    { kind: "unanswered_inbound", contactId: "c3", anchorAt: ago(2), severity: "now" },
  ];
  const runAt = new Date(NOW).toISOString();
  const marked = markCarried(tonight, prev, { runAt });
  assert.deepEqual(marked.map((f) => f.firstSeenAt), [ago(48), ago(24), runAt]);
  assert.deepEqual(marked.map((f) => carriedFinding(f, runAt)), [true, true, false]);
  assert.match(summarize({ counts: { touched: 3, answered: 0, queued: 0, clocked: 0, owed: 3, carried: 2 } }), /3 need you \(2 from earlier runs\)$/);
});

test("an inbound GHL saw with no draft row is unanswered, with a redraft", () => {
  // Angela Jaeger's shape: the reply job hung, nothing was written.
  const ghlLast = new Map([["c9", { at: ago(5), dir: "in" }]]);
  const r = audit({ drafts: [], events: [], offers: [], ghlLast });
  assert.equal(r.findings.length, 1);
  const f = r.findings[0];
  assert.equal(f.kind, "unanswered_inbound");
  assert.equal(f.contactId, "c9");
  assert.deepEqual(f.action, { type: "redraft" });
  assert.match(f.why, /nothing was drafted/);
  assert.equal(r.counts.queued, 1);
});

// "Ugly 😂😂 ok." (2026-10-02): the reply agent read it, decided there was
// nothing to say, and wrote no draft. The audit only knew "a text, no
// reply, no draft" and redrafted it three nights before handing it to Matt.
test("a text the bot read and let go is not a text we never answered", () => {
  const ghlLast = new Map([["c9", { at: ago(5), dir: "in" }]]);
  const events = [{ type: "reply_not_needed", contactId: "c9", at: ago(4.9), data: { intent: "small_talk" } }];
  const r = audit({ drafts: [], events, offers: [], ghlLast });
  assert.equal(r.findings.length, 0);
  // A newer text after the let-go is a new text.
  const later = new Map([["c9", { at: ago(1), dir: "in" }]]);
  assert.equal(audit({ drafts: [], events, offers: [], ghlLast: later }).findings[0]?.kind, "unanswered_inbound");
  // A question two minutes after a laugh the bot let go is a new text, not
  // answered by the let-go (review, 2026-10-02).
  const soon = new Map([["c9", { at: new Date(Date.parse(ago(4.9)) + 2 * 60000).toISOString(), dir: "in" }]]);
  assert.equal(audit({ drafts: [], events, offers: [], ghlLast: soon }).findings[0]?.kind, "unanswered_inbound");
});

test("a burst that superseded the only reply is unanswered, not in good order", () => {
  // Colin Foote, 2026-09-15: the scheduled reply was superseded by a held one
  // that was later dismissed by hand — nothing ever went.
  const drafts = [
    draft({ id: "a", status: "superseded", createdAt: ago(6), sentAt: null, inbound: "$950k or a little less" }),
    draft({ id: "b", status: "superseded", createdAt: ago(5), sentAt: null, inbound: "Buyer to pay my 3%" }),
  ];
  const r = audit({ drafts, events: [], offers: [] });
  assert.equal(r.findings[0]?.kind, "unanswered_inbound");
  assert.equal(r.findings[0].action?.type, "redraft");
  assert.match(r.findings[0].why, /replaced the only reply/);
});

test("a held draft with no clock books one with reply-agent's exact key; one with a clock gets no second", () => {
  const held = draft({ id: "h", status: "draft", createdAt: ago(4), sentAt: null, autoSend: { decided: false, reason: "a counter is a person's call" } });
  const r1 = audit({ drafts: [held], events: [], offers: [] });
  assert.equal(r1.findings[0].kind, "unanswered_inbound");
  assert.equal(r1.findings[0].action?.type, "book_checkin");
  assert.equal(r1.findings[0].action.kind, "unanswered");
  assert.ok(Date.parse(r1.findings[0].action.dueAt) > NOW);

  const clocked = [{ contactId: "c1", type: "checkin_requested", at: ago(3.9), data: { kind: "unanswered", dueAt: ago(-40) } }];
  const r2 = audit({ drafts: [held], events: clocked, offers: [] });
  assert.equal(r2.findings[0].action, null, "the clock is already set");
  assert.match(r2.findings[0].why, /check-in set for/);

  // A pending check-in the agent asked for is never overwritten either.
  const theirs = [{ contactId: "c1", type: "checkin_requested", at: ago(30), data: { kind: "date", phrase: "Wednesday", dueAt: ago(-20) } }];
  const r3 = audit({ drafts: [held], events: theirs, offers: [] });
  assert.equal(r3.findings[0].action, null);
});

// 2026-11-09, Bend: an agent texted when she could take a call. The reply
// was held for Matt (a scheduling is a person's call). Two days later the
// check-in sent her text back through the reply path, it held again, and
// that night the audit booked another check-in. Twelve days, four
// re-answers of the same text, every one waiting on Matt.
test("a reply held again after the check-in answered their text a second time books no third go", () => {
  const words = "Free for a call Tuesday morning, or any time after lunch";
  const held = (over = {}) => draft({ id: "h1", status: "draft", intent: "scheduling", inbound: words, createdAt: ago(50), sentAt: null,
    autoSend: { decided: false, reason: "needs a person: the reply does not say the time as written" }, flags: ["a scheduling is a person's call"], ...over });
  const read = (h, w = words) => ({ contactId: "c1", type: "text_summary", at: ago(h), data: { intent: "scheduling", inbound: w } });
  const again = (h, req) => ({ contactId: "c1", type: "checkin_sent", at: ago(h), data: { requestAt: ago(req), kind: "unanswered", answered: "their text, again" } });
  const history = [
    read(130, "Back in town now, can we talk this week?"),
    read(126),
    { contactId: "c1", type: "checkin_requested", at: ago(100), data: { kind: "unanswered", dueAt: ago(50.1), draftId: "h0" } },
    again(50.1, 100),
    read(50),
  ];
  // A draft the check-in wrote says so.
  const stamped = audit({ drafts: [held({ fromCheckIn: true })], events: [], offers: [] });
  assert.equal(stamped.findings[0].action, null, JSON.stringify(stamped.findings[0]));
  assert.match(stamped.findings[0].why, /held again/);
  // One from before the stamp: their same words, read again after the check-in.
  const legacy = audit({ drafts: [held()], events: history, offers: [] });
  assert.equal(legacy.findings[0].action, null, JSON.stringify(legacy.findings[0]));
  // The first hold still gets its one go.
  const first = audit({ drafts: [held({ createdAt: ago(126) })], events: history.slice(0, 2), offers: [] });
  assert.equal(first.findings[0].action?.type, "book_checkin");
  // New words from them since are a new text: they get their go.
  const newer = audit({ drafts: [held({ inbound: "Actually Thursday works better", createdAt: ago(5) })], events: [...history, read(5, "Actually Thursday works better")], offers: [] });
  assert.equal(newer.findings[0].action?.type, "book_checkin");
  // So does the same text after a call with them: the call was the conversation.
  const called = [...history.slice(0, 2), { contactId: "c1", type: "call_summary", at: ago(110), data: {} }, ...history.slice(2)];
  assert.equal(audit({ drafts: [held()], events: called, offers: [] }).findings[0].action?.type, "book_checkin");
});

test("a held draft over a day old is aging; a handled wants_call is yours, never redrafted", () => {
  const old = draft({ id: "o", status: "draft", createdAt: ago(30), sentAt: null, autoSend: { decided: false, reason: "a other is a person's call" } });
  const r = audit({ drafts: [old], events: [], offers: [] });
  assert.equal(r.findings[0].kind, "held_aging");
  const handled = draft({ id: "w", contactId: "c2", contactName: "Tom", status: "handled", intent: "wants_call", reply: "", createdAt: ago(4), sentAt: null });
  const r2 = audit({ drafts: [handled], events: [], offers: [] });
  assert.equal(r2.findings[0].kind, "unanswered_inbound");
  assert.equal(r2.findings[0].action, null);
  assert.match(r2.findings[0].why, /wants call — yours/);
});

test("a person who spoke last owns the thread; unsubscribed and opted-out contacts are never in the list", () => {
  const ghlLast = new Map([["c1", { at: ago(1), dir: "out" }]]);
  const unanswered = draft({ id: "u", status: "draft", createdAt: ago(4), sentAt: null, autoSend: { decided: false, reason: "held" } });
  assert.equal(audit({ drafts: [unanswered], events: [], offers: [], ghlLast }).findings.length, 0, "Matt answered after our last text");
  const byHand = draft({ id: "x", status: "dismissed", createdAt: ago(4), sentAt: null, flags: ["you answered it yourself — the bot stood aside"] });
  assert.equal(audit({ drafts: [byHand], events: [], offers: [] }).findings.length, 0);
  const dnd = [{ contactId: "c1", type: "unsubscribed", at: ago(10), data: {} }];
  assert.equal(audit({ drafts: [unanswered], events: dnd, offers: [] }).findings.length, 0);
  const opt = draft({ id: "p", status: "handled", intent: "opt_out", reply: "", createdAt: ago(2), sentAt: null });
  assert.equal(audit({ drafts: [opt], events: [], offers: [] }).findings.length, 0);
});

test("an owed promise is not re-texted: under two days a row, past two days a morning check-in, never over a pending one", () => {
  const owed = (h) => [{ contactId: "c1", type: "promise_owed", at: ago(h), address: "12 Elm St", data: { what: "number", heldReason: "underwrite held" } }];
  const fresh = audit({ drafts: [], events: owed(10), offers: [] });
  assert.equal(fresh.findings[0].kind, "promise_open_overdue");
  assert.equal(fresh.findings[0].action, null);
  assert.equal(fresh.counts.owed, 1);
  const stale = audit({ drafts: [], events: owed(60), offers: [] });
  assert.equal(stale.findings[0].action?.type, "book_checkin");
  assert.equal(stale.findings[0].action.kind, "promise");
  const pending = [...owed(60), { contactId: "c1", type: "checkin_requested", at: ago(20), data: { kind: "date", dueAt: ago(-30) } }];
  assert.equal(audit({ drafts: [], events: pending, offers: [] }).findings[0].action, null);
  const kept = [...owed(60), { contactId: "c1", type: "promise_kept", at: ago(50), data: { by: "offer" } }];
  assert.equal(audit({ drafts: [], events: kept, offers: [] }).findings.length, 0);
});

// 3037 Massey Rd (2026-10-19): we said on 10/06 we'd come back with where
// we'd be, the nightly sweep passed the house on 10/13, and the audit still
// booked a promise check-in twice. The agent got "circling back on 3037
// Massey Rd" six days after we walked away. Matt: never reach out on a house
// we passed.
test("a promise on a house we passed on since is not chased", () => {
  const owed = [{ contactId: "c1", type: "promise_owed", at: ago(300), address: "3037 Massey Rd, Everson, WA 98247", data: { what: "answer" } }];
  const passed = offer({ address: "3037 Massey Rd, Everson, WA 98247", status: "we_passed", statusAt: ago(150) });
  assert.equal(audit({ drafts: [], events: owed, offers: [passed] }).findings.length, 0);
  const gone = offer({ address: "3037 Massey Rd, Everson, WA 98247", status: "unavailable", statusAt: ago(150) });
  assert.equal(audit({ drafts: [], events: owed, offers: [gone] }).findings.length, 0, "a house that's gone is the same");
  const live = offer({ address: "3037 Massey Rd, Everson, WA 98247", status: "sent" });
  assert.equal(audit({ drafts: [], events: owed, offers: [live] }).findings[0].action?.type, "book_checkin", "a live house is still owed its answer");
  const otherHouse = offer({ address: "9 Other Way, Everson, WA 98247", status: "we_passed" });
  assert.equal(audit({ drafts: [], events: owed, offers: [otherHouse] }).findings[0].action?.type, "book_checkin", "a pass on another house doesn't settle this one");
});

test("a counter two days old with no re-quote, no band, no decline is stalled — their number, ours and the gap ride along", () => {
  const o = offer({ status: "countered", counter: { amount: 850000, at: ago(60), source: "conversation" } });
  const r = audit({ drafts: [], events: [], offers: [o] });
  const f = r.findings[0];
  assert.equal(f.kind, "counter_stalled");
  assert.deepEqual(f.evidence, { theirs: 850000, ours: 782500, gap: 67500, take: false });
  assert.deepEqual(f.action, { type: "nudge_counter" }, "no numbers of theirs to re-run on: keep it alive instead");
  assert.match(f.why, /countered at 850k against our 783k/);
  // With their read on file, the re-quote runs on its own.
  const take = [{ contactId: "c1", type: "agent_estimate", at: ago(55), address: o.address, data: { arv: 1200000, rehab: 60000 } }];
  assert.equal(audit({ drafts: [], events: take, offers: [o] }).findings[0].action?.type, "nudge_counter", "re-quoting is off in this playbook, so it's nudged");
  const requoting = normalizeConversationAi({ version: 2, parties: { agent: { requote: { enabled: true } } } });
  assert.equal(auditConversations({ config: requoting, now: NOW, drafts: [], events: take, offers: [o] }).findings[0].action?.type, "requote");
  // Any movement on price since means it's a negotiation, not a stall.
  assert.equal(audit({ drafts: [], events: [], offers: [{ ...o, requotes: [{ at: ago(30) }] }] }).findings.length, 0);
  assert.equal(audit({ drafts: [], events: [], offers: [{ ...o, declinedOnce: { at: ago(30) } }] }).findings.length, 0);
});

test("a realm yes with nothing sent is first on the list, and queues the send only when the rule is auto and the offer is new", () => {
  const o = offer({ status: "new", sends: [], realm: { answer: "yes", ts: ago(20) } });
  const r = audit({ drafts: [], events: [], offers: [o] });
  assert.equal(r.findings[0].kind, "realm_yes_no_offer");
  assert.equal(r.findings[0].action?.type, "queue_offer_send", "loose: a yes is a yes");
  const careful = normalizeConversationAi({ version: 2, nightlyAudit: { loose: false } });
  assert.equal(auditConversations({ config: careful, now: NOW, drafts: [], events: [], offers: [o] }).findings[0].action, null, "careful mode leaves it to the playbook");
  const auto = normalizeConversationAi({ version: 2, parties: { agent: { sendOffer: { onClearUnderwrite: true } } } });
  assert.equal(auditConversations({ config: auto, now: NOW, drafts: [], events: [], offers: [o] }).findings[0].action?.type, "queue_offer_send");
  const went = { ...o, sends: [{ ts: ago(10), results: { sms: { ok: true } } }] };
  assert.equal(audit({ drafts: [], events: [], offers: [went] }).findings.length, 0);
});

test("a float nobody answered rides the ladder when it's on and stale, and is yours when it's off", () => {
  const o = offer({ status: "new", sends: [], proactive: { realmCheckAt: ago(80) } });
  const off = audit({ drafts: [], events: [], offers: [o] });
  assert.equal(off.findings[0].kind, "float_unanswered");
  assert.equal(off.findings[0].action, null);
  assert.match(off.findings[0].why, /ladder is off/);
  const on = auditConversations({ config: ladderOn, now: NOW, drafts: [], events: [], offers: [o], followUpCursorAt: ago(30) });
  assert.deepEqual(on.findings[0].action, { type: "run_follow_up_sweep" });
  const ranToday = auditConversations({ config: ladderOn, now: NOW, drafts: [], events: [], offers: [o], followUpCursorAt: ago(3) });
  assert.deepEqual(ranToday.findings[0].action, { type: "nudge_offer" }, "the sweep ran today and still left it: nudged directly");
});

test("an offer out with no follow-up clock is a row; the sweep is asked once per night, not per offer", () => {
  const two = [offer({ id: "o1" }), offer({ id: "o2", contactId: "c2", contactName: "Kim", address: "9 Pine St" })];
  const r = auditConversations({ config: ladderOn, now: NOW, drafts: [], events: [], offers: two, followUpCursorAt: null });
  assert.equal(r.findings.length, 2);
  assert.equal(r.findings.filter((f) => f.action?.type === "run_follow_up_sweep").length, 1);
  assert.equal(r.findings[0].severity, "fyi");
  const off = audit({ drafts: [], events: [], offers: two });
  assert.ok(off.findings.every((f) => f.kind === "offer_no_followup" && f.severity === "soon" && !f.action));
});

test("an offer that gave up sending itself is on the list with the reason; the last chase rung closes the chase", () => {
  const o = offer({ status: "new", sends: [], autoSendGaveUp: { reason: "more than one open offer and the message named no address", at: ago(5) } });
  assert.match(audit({ drafts: [], events: [], offers: [o] }).findings[0].why, /never sent itself — more than one open offer/);
  const chase = [
    { contactId: "c3", type: "address_pending", at: ago(40 * 24), data: { hint: "one in Spanaway soon" } },
    { contactId: "c3", type: "address_chase_sent", at: ago(3 * 24), data: { step: 5, of: 6 } },
  ];
  const r = audit({ drafts: [], events: chase, offers: [] });
  assert.equal(r.findings[0].kind, "chase_exhausted");
  assert.equal(r.findings[0].action?.type, "close_chase");
});

test("dedupe keys are stable on the same state and move with the thread; the redraft cap holds", () => {
  const a = audit({ drafts: [], events: [], offers: [], ghlLast: new Map([["c9", { at: ago(5), dir: "in" }]]) }).findings[0];
  const b = audit({ drafts: [], events: [], offers: [], ghlLast: new Map([["c9", { at: ago(5), dir: "in" }]]) }).findings[0];
  assert.equal(auditDedupeKey(a), auditDedupeKey(b));
  const c = audit({ drafts: [], events: [], offers: [], ghlLast: new Map([["c9", { at: ago(1), dir: "in" }]]) }).findings[0];
  assert.notEqual(auditDedupeKey(a), auditDedupeKey(c));
  const many = new Map(Array.from({ length: MAX_REDRAFTS + 5 }, (_, i) => [`x${i}`, { at: ago(2), dir: "in" }]));
  const r = audit({ drafts: [], events: [], offers: [], ghlLast: many });
  assert.equal(r.counts.queued, MAX_REDRAFTS);
  assert.equal(r.findings.filter((f) => !f.action).length, 5, "the rest are yours");
});

test("Today's queue gets only the rows that are Matt's", () => {
  const drafts = [draft({ id: "h", status: "draft", createdAt: ago(30), sentAt: null, autoSend: { decided: false, reason: "held" } })];
  const r = audit({ drafts, events: [], offers: [offer({ status: "countered", counter: { amount: 900000, at: ago(72) } })] });
  const actions = auditActions({ ...r, finishedAt: r.generatedAt });
  assert.equal(actions.length, 1, "the counter is nudged on its own; the held draft (no guard verdict on it) is yours");
  assert.ok(actions.every((a) => a.kind === "audit_owed"));
  assert.match(actions[0].title, /Held over a day/);
  assert.equal(actions[0].ops[0].key, "open_outbox");
});


test("one row per property, and a ladder that never fired is not 'the ladder has it'", () => {
  const seven = Array.from({ length: 7 }, (_, i) => offer({ id: `v${i}`, address: "21904 Vashon Hwy SW, Vashon, WA", createdAt: ago(1200 - i), statusAt: ago(1200 - i), sends: [{ ts: ago(1200 - i), results: { sms: { ok: true } } }] }));
  const r = auditConversations({ config: ladderOn, now: NOW, drafts: [], events: [], offers: seven, followUpCursorAt: ago(3) });
  assert.equal(r.findings.length, 1, "seven rows on one house is one finding");
  assert.equal(r.findings[0].offerId, "v6", "the newest speaks for the house");
  assert.equal(r.findings[0].severity, "soon");
  assert.match(r.findings[0].why, /50d quiet and the ladder never fired/);
  // Three days quiet with the ladder on: still the ladder's, for information.
  const fresh = auditConversations({ config: ladderOn, now: NOW, drafts: [], events: [], offers: [offer({ statusAt: ago(76), sends: [{ ts: ago(76), results: { sms: { ok: true } } }] })], followUpCursorAt: ago(3) });
  assert.equal(fresh.findings[0].severity, "fyi");
});

/* ---------- loose: fire where it can (Matt, 2026-09-16) ---------- */

test("a held holding-reply the guard passed is sent, not clocked; the gates, needsHuman and 'you have the thread' still hold it", () => {
  const held = (over) => draft({ id: "h", status: "draft", createdAt: ago(4), sentAt: null, autoSendable: true, needsHuman: false,
    autoSend: { decided: false, reason: "a counter is a person's call" }, ...over });
  assert.deepEqual(audit({ drafts: [held()], events: [], offers: [] }).findings[0].action, { type: "release", draftId: "h" });
  assert.equal(audit({ drafts: [held({ autoSendable: false, autoSend: { decided: false, reason: "needs a person: the draft names 500k" } })], events: [], offers: [] }).findings[0].action?.type, "book_checkin", "the money guard is never released");
  assert.equal(audit({ drafts: [held({ needsHuman: true })], events: [], offers: [] }).findings[0].action?.type, "book_checkin");
  assert.equal(audit({ drafts: [held({ autoSend: { decided: false, reason: "you replied to them 12 minutes ago — you have the thread" } })], events: [], offers: [] }).findings[0].action?.type, "book_checkin");
  assert.equal(audit({ drafts: [held({ createdAt: ago(80) })], events: [], offers: [] }).findings[0].action?.type, "book_checkin", "three days old is stale");
  const careful = normalizeConversationAi({ version: 2, nightlyAudit: { loose: false } });
  assert.equal(auditConversations({ config: careful, now: NOW, drafts: [held()], events: [], offers: [] }).findings[0].action?.type, "book_checkin", "careful mode clocks it");
});

// Matt, 2026-10-01: a stop means nothing goes to them by itself. The audit
// used to release any held reply the guard passed, and only knew "you have
// the thread" and "needs a person" as reasons not to.
test("the nightly audit never releases a reply held because you stopped the bot, and sets no check-in clock", () => {
  const stop = { type: "drive_stopped", contactId: "c1", at: ago(30), data: { reason: "" } };
  const held = draft({ id: "h", status: "draft", createdAt: ago(4), sentAt: null, autoSendable: true, needsHuman: false,
    autoSend: { decided: false, reason: "you stopped the bot on them — it waits for you" } });
  const r = audit({ drafts: [held], events: [stop], offers: [] });
  assert.equal(r.findings.some((f) => f.action?.type === "release" || f.action?.type === "book_checkin"), false, JSON.stringify(r.findings));
  // A pause that has ended is not a stop: the old rules apply again.
  const ended = { ...stop, data: { until: ago(1) } };
  assert.deepEqual(audit({ drafts: [held], events: [ended], offers: [] }).findings[0].action, { type: "release", draftId: "h" });
});

test("the audit nudges no one you stopped the bot on — the row stays, the action doesn't", () => {
  const stop = { type: "drive_stopped", contactId: "c1", at: ago(300), data: { reason: "" } };
  const skipped = offer({ createdAt: ago(1200), statusAt: ago(1200), sends: [{ ts: ago(1200), results: { sms: { ok: true } } }] });
  const live = auditConversations({ config: ladderOn, now: NOW, drafts: [], events: [], offers: [skipped], followUpCursorAt: ago(3) });
  const nudged = live.findings.find((f) => f.action?.type === "nudge_offer");
  assert.ok(nudged, "not stopped: nudged");
  const r = auditConversations({ config: ladderOn, now: NOW, drafts: [], events: [stop], offers: [skipped], followUpCursorAt: ago(3) });
  const f = r.findings.find((x) => x.kind === nudged.kind);
  assert.ok(f, "the row stays");
  assert.equal(f.action, null);
  assert.match(f.why, /you stopped the bot on them/);
});

test("a stalled counter with nothing to re-run on is nudged; a realm-yes answered four minutes before its stamp is not a finding", () => {
  const o = offer({ status: "countered", counter: { amount: 850000, at: ago(140), source: "conversation" } });
  assert.deepEqual(audit({ drafts: [], events: [], offers: [o] }).findings[0].action, { type: "nudge_counter" });
  // James G Smith: the send at 19:13 answered the yes stamped 19:17.
  const james = offer({ status: "sent", realm: { answer: "yes", ts: ago(20) }, sends: [{ ts: ago(20.07), results: { sms: { ok: true }, email: { ok: true } } }] });
  assert.equal(audit({ drafts: [], events: [], offers: [james] }).findings.length, 0);
  // A ladder that skipped an offer: nudged directly when the ladder is on.
  const skipped = offer({ createdAt: ago(1200), statusAt: ago(1200), sends: [{ ts: ago(1200), results: { sms: { ok: true } } }] });
  assert.deepEqual(auditConversations({ config: ladderOn, now: NOW, drafts: [], events: [], offers: [skipped], followUpCursorAt: ago(3) }).findings[0].action, { type: "nudge_offer" });
});

test("a held reply the gates called locked-but-clean is releasable; rows from before gateClean fall back to autoSendable", () => {
  const gary = draft({ id: "g", status: "draft", createdAt: ago(20), sentAt: null, intent: "counter", autoSendable: false, gateClean: true, needsHuman: false,
    autoSend: { decided: false, reason: "a counter is a person's call" }, flags: ["a counter is a person's call"] });
  assert.deepEqual(audit({ drafts: [gary], events: [], offers: [] }).findings[0].action, { type: "release", draftId: "g" });
  const old = draft({ id: "o", status: "draft", createdAt: ago(20), sentAt: null, autoSendable: false, needsHuman: false, autoSend: { decided: false, reason: "a other is a person's call" } });
  assert.equal(audit({ drafts: [old], events: [], offers: [] }).findings[0].action?.type, "book_checkin", "no verdict on the row: not released");
});

// Sam, 2026-09-29: an agent who sent a deal came back unanswered and Today
// read "An agent: Texts we never answered" over a pane headed "contact" — the
// sweep only names contacts off drafts and offers. The contact record's name
// fills it; the old title rides along so a row dismissed before stays gone.
test("an unanswered text shows who it's from when the sweep didn't know the name", async () => {
  const { auditActions } = await import("./conversation-audit.js");
  const last = { finishedAt: "2026-09-29T02:00:00Z", findings: [
    { id: "audit:unanswered_inbound:c9:x", kind: "unanswered_inbound", severity: "now", contactId: "c9", contactName: "", address: "", why: "they texted and nothing was drafted" },
    { id: "audit:unanswered_inbound:c8:x", kind: "unanswered_inbound", severity: "now", contactId: "c8", contactName: "Polly P", address: "", why: "they texted and nothing was drafted" },
  ] };
  const [a, b] = auditActions(last, { names: { c9: "Sam Lee" } });
  assert.equal(a.contactName, "Sam Lee");
  assert.match(a.title, /^Sam Lee: /);
  assert.match(a.dismissedAs, /^An agent: /);
  assert.equal(b.title.startsWith("Polly P"), true);
  assert.equal("dismissedAs" in b, false);
});

// 2026-09-29: a "Texts we never answered" row for a listing agent on Today
// read "No offer yet on 14429 Portland Ave. SE Lakewood" beside the thread,
// though the offer we emailed her was right there in the book. The sweep only
// names an offer on offer-book findings; a row about a text named the house
// and nothing else.
test("a last-night row about a text shows the offer on that house beside the thread", async () => {
  const { withCurrentOffers } = await import("./conversation-audit.js");
  const offers = [
    { id: "sent", contactId: "c1", address: "14429 Portland Ave. SE Lakewood, Wa. 98498", status: "countered", cashAmount: 214231, createdAt: "2026-08-25T21:40:05Z", sentAt: "2026-08-25T22:43:00Z" },
    { id: "other-house", contactId: "c1", address: "14429 Portland Avenue Southwest, Lakewood, Washington 98498", status: "new", cashAmount: 302250, createdAt: "2026-08-25T15:45:17Z" },
    { id: "someone-else", contactId: "c2", address: "14429 Portland Ave. SE Lakewood, Wa. 98498", status: "new", createdAt: "2026-08-25T21:00:00Z" },
  ];
  const rows = [
    { id: "r1", kind: "audit_owed", contactId: "c1", address: "14429 Portland Ave. SE Lakewood", offerId: null, draftId: "d1" },
    { id: "r2", kind: "audit_owed", contactId: "c1", address: "", offerId: null },
    { id: "r3", kind: "audit_owed", contactId: "c1", address: "14429 Portland Ave. SE Lakewood", offerId: "pinned" },
  ];
  const out = withCurrentOffers(rows, offers);
  assert.equal(out[0].offerId, "sent");
  assert.equal(out[0].draftId, "d1");
  // Two houses and no house named: no guess.
  assert.equal(out[1].offerId, null);
  // A row that already names its offer keeps it.
  assert.equal(out[2].offerId, "pinned");
});

// 2026-09-30: last night's rows are last night's. Mark Hulen's "texts we never
// answered" was answered at 9:04 the next morning and still sat on Today, and
// a draft for an agent who'd unsubscribed asked for Matt's call.
test("last night's rows step aside once a reply went or is queued, and nobody unsubscribed asks for a call", () => {
  const rows = [
    { id: "answered", kind: "audit_owed", findingKind: "unanswered_inbound", contactId: "c1", anchorAt: "2026-09-29T17:48:00Z" },
    { id: "queued", kind: "audit_owed", findingKind: "held_aging", contactId: "c2", anchorAt: "2026-09-29T17:48:00Z" },
    { id: "owed a number", kind: "audit_owed", findingKind: "promise_open_overdue", contactId: "c3", anchorAt: "2026-09-20T00:00:00Z" },
    { id: "still open", kind: "audit_owed", findingKind: "unanswered_inbound", contactId: "c4", anchorAt: "2026-09-29T17:48:00Z" },
    { id: "dnd draft", kind: "draft_waiting", contactId: "c5" },
    { id: "dnd deal", kind: "deal_no_buyers", contactId: "c5", offerId: "o5" },
  ];
  const kept = stillOwed(rows, {
    drafts: [
      { contactId: "c1", status: "sent", sentAt: "2026-09-30T16:04:00Z" },
      { contactId: "c2", status: "scheduled", createdAt: "2026-09-30T02:30:00Z" },
      { contactId: "c4", status: "sent", sentAt: "2026-09-28T16:04:00Z" },
    ],
    unsubscribed: new Set(["c5"]),
    now: Date.parse("2026-09-30T18:00:00Z"),
  });
  assert.deepEqual(kept.map((r) => r.id), ["owed a number", "still open", "dnd deal"]);
  const [row] = auditActions({ findings: [{ id: "f1", kind: "unanswered_inbound", severity: "now", contactId: "c1", anchorAt: "2026-09-29T17:48:00Z", why: "x" }] });
  assert.equal(row.findingKind, "unanswered_inbound");
  assert.equal(row.anchorAt, "2026-09-29T17:48:00Z");
});

// 2026-10-20: ten "texts we never answered" rows from Sep 14 to Oct 2 still
// asked for Matt three weeks on. A text nobody answered in three days has
// been answered some other way or isn't going to be; it goes no further.
test("a text we never answered stops asking for a person after three days", () => {
  const now = Date.parse("2026-10-20T16:00:00Z");
  const rows = [
    { id: "old", kind: "audit_owed", findingKind: "unanswered_inbound", contactId: "c1", anchorAt: "2026-10-02T17:00:00Z" },
    { id: "fresh", kind: "audit_owed", findingKind: "unanswered_inbound", contactId: "c2", anchorAt: "2026-10-19T17:00:00Z" },
    { id: "held", kind: "audit_owed", findingKind: "held_aging", contactId: "c3", anchorAt: "2026-10-10T17:00:00Z" },
    { id: "owed a number", kind: "audit_owed", findingKind: "promise_open_overdue", contactId: "c4", anchorAt: "2026-10-02T17:00:00Z" },
  ];
  assert.deepEqual(stillOwed(rows, { now }).map((r) => r.id), ["fresh", "owed a number"]);
});

test("a row about their text shows the text", () => {
  const [row] = auditActions({ findings: [{ id: "f1", kind: "unanswered_inbound", severity: "now", contactId: "c1", anchorAt: "2026-09-29T20:26:00Z",
    why: "the bot stood down: bot is off for this contact (tag: stop bot)", evidence: { inbound: "7022 in Kenmore is the only thing close." } }] });
  assert.equal(row.detail, "“7022 in Kenmore is the only thing close.” — the bot stood down: bot is off for this contact (tag: stop bot)");
});

// 2026-10-04: a call you had with them after their text, and a text you typed
// yourself, both sat under "texts we never answered".
test("a call that connected after their text answers it, unless the call left a draft open", () => {
  const ghlLast = new Map([["c9", { at: ago(6), dir: "in" }]]);
  const call = { type: "call_summary", contactId: "c9", at: ago(5), data: { direction: "inbound", durationSec: 240, transcribed: true } };
  assert.equal(audit({ drafts: [], events: [call], offers: [], ghlLast }).findings.length, 0);
  // A call that rang out is not a conversation.
  const rangOut = { ...call, data: { direction: "outbound", durationSec: 8, transcribed: false } };
  assert.equal(audit({ drafts: [], events: [rangOut], offers: [], ghlLast }).findings[0]?.kind, "unanswered_inbound");
  // The call left a held follow-up: that draft is still the thing to answer.
  const held = draft({ contactId: "c9", status: "draft", inbound: "(call) THEM: let me ask the seller", createdAt: ago(4.9), sentAt: null });
  assert.equal(audit({ drafts: [held], events: [call], offers: [], ghlLast }).findings[0]?.contactId, "c9");
});

test("a reply you typed yourself answers their text, and last night's row steps aside", () => {
  const ghlLast = new Map([["c9", { at: ago(6), dir: "in" }]]);
  const mine = { type: "hand_reply", contactId: "c9", at: ago(5), data: { via: "ghl" } };
  assert.equal(audit({ drafts: [], events: [mine], offers: [], ghlLast }).findings.length, 0);
  const rows = [
    { id: "typed", kind: "audit_owed", findingKind: "unanswered_inbound", contactId: "c1", anchorAt: "2026-10-04T00:02:00Z" },
    { id: "called", kind: "audit_owed", findingKind: "unanswered_inbound", contactId: "c2", anchorAt: "2026-10-01T22:00:00Z" },
    { id: "open", kind: "audit_owed", findingKind: "unanswered_inbound", contactId: "c3", anchorAt: "2026-10-01T22:00:00Z" },
  ];
  const kept = stillOwed(rows, { events: [
    { type: "hand_reply", contactId: "c1", at: "2026-10-04T18:58:00Z", data: { via: "ghl" } },
    { type: "call_summary", contactId: "c2", at: "2026-10-01T22:40:00Z", data: { durationSec: 300, transcribed: true } },
    { type: "call_attempt", contactId: "c3", at: "2026-10-01T22:40:00Z", data: { outcome: "voicemail" } },
  ], now: Date.parse("2026-10-04T20:00:00Z") });
  assert.deepEqual(kept.map((r) => r.id), ["open"]);
});

test("a held reply the 7pm check would send is told apart from one that waits for a person", async () => {
  const { releasableHeld } = await import("./conversation-audit.js");
  const at7 = Date.parse("2026-10-05T02:00:00Z");
  const held = { status: "draft", intent: "other", party: "agent", gateClean: true, needsHuman: false, createdAt: "2026-10-04T20:34:00Z", autoSend: { reason: "a reply the bot couldn't place is a person's call" } };
  assert.equal(releasableHeld(held, { now: at7 }), true);
  assert.equal(releasableHeld({ ...held, needsHuman: true }, { now: at7 }), false);
  assert.equal(releasableHeld({ ...held, autoSend: { reason: "needs a person: no number read" } }, { now: at7 }), false);
  assert.equal(releasableHeld({ ...held, createdAt: "2026-10-01T00:00:00Z" }, { now: at7 }), false, "over 72 hours: stale");
  assert.equal(releasableHeld(held, { now: at7, loose: false }), false);
});

// 2026-10-04: last night's "held over a day" rows came back on the Desk for
// drafts Matt had just dismissed.
test("a row about a held draft steps aside once that draft is closed", () => {
  const rows = [
    { id: "gone", kind: "audit_owed", findingKind: "held_aging", contactId: "c1", draftId: "d1", anchorAt: "2026-10-03T00:00:00Z" },
    { id: "open", kind: "audit_owed", findingKind: "held_aging", contactId: "c2", draftId: "d2", anchorAt: "2026-10-03T00:00:00Z" },
  ];
  const kept = stillOwed(rows, { drafts: [{ id: "d1", contactId: "c1", status: "dismissed" }, { id: "d2", contactId: "c2", status: "draft" }], now: Date.parse("2026-10-04T00:00:00Z") });
  assert.deepEqual(kept.map((r) => r.id), ["open"]);
});

// Matt, 2026-10-08: a clean "other" sat on the Desk all day as "a reply the
// bot couldn't place is a person's call", though the 7pm audit would send it.
// By day it goes too, once he switches driver.daytime.releaseOther on.
const heldOther = (over = {}) => draft({ status: "draft", intent: "other", gateClean: true, autoSendable: false, needsHuman: false, sentAt: null,
  reply: "Thanks — let me take a look and come back to you.", createdAt: ago(3),
  autoSend: { decided: false, reason: "a reply the bot couldn't place is a person's call" }, flags: ["a reply the bot couldn't place is a person's call"], ...over });
const dayCfg = (releaseOther) => normalizeConversationAi({ version: 2, driver: { daytime: { enabled: true, releaseOther } } });
const releasedBy = (r) => r.findings.filter((f) => f.action?.type === "release").map((f) => f.draftId);
const dayAudit = (d, releaseOther = true) => auditConversations({ drafts: [d], events: [], offers: [], config: dayCfg(releaseOther), now: NOW, mode: "day", releaseMinAgeMin: 120 });

test("a reply the bot couldn't place goes out in the daytime release when every gate is clean", () => {
  const d = heldOther();
  assert.deepEqual(releasedBy(dayAudit(d)), [d.id]);
  // Off (the default), it waits for the 7pm audit as before.
  assert.deepEqual(releasedBy(dayAudit(d, false)), []);
  assert.equal(normalizeConversationAi({ version: 2 }).driver.daytime.releaseOther, false, "ships off");
  assert.equal(dayCfg(true).driver.daytime.releaseOther, true, "kept on save");
  // Every other way it could be held still holds it, and no other person's call goes.
  for (const over of [{ gateClean: false }, { needsHuman: true }, { reply: "  " }, { createdAt: ago(1) },
    { intent: "counter" }, { intent: "acceptance" }, { intent: "wants_call" }, { intent: "scheduling" }, { intent: "proof_of_funds" }]) {
    assert.deepEqual(releasedBy(dayAudit(heldOther(over))), [], JSON.stringify(over));
  }
});

test("an investor reply the bot couldn't place still waits for Matt", () => {
  assert.deepEqual(releasedBy(dayAudit(heldOther({ party: "investor" }))), []);
});

test("a number we still owe someone who unsubscribed is not a row: nothing may text them", () => {
  const row = { id: "number_owed:c9:x", kind: "number_owed", contactId: "c9" };
  assert.deepEqual(stillOwed([row], { unsubscribed: new Set(["c9"]) }), []);
  assert.deepEqual(stillOwed([row], { unsubscribed: new Set() }), [row]);
});

// 2026-10-20: a thanks held since Oct 6 and two texts from numbers we don't
// know sat on Today for days. With no Today, nobody would ever close them.
test("a held thanks, photo or text from a stranger closes itself after a day; a real question never does", () => {
  const held = (over) => draft({ status: "draft", sentAt: null, createdAt: ago(30), ...over });
  const found = quietHolds([
    held({ id: "thanks", intent: "small_talk", inbound: "Thanks!" }),
    held({ id: "photo", intent: "media" }),
    held({ id: "stranger", intent: "other", autoSend: { decided: false, reason: "an unknown contact never auto-sends" } }),
    held({ id: "question", intent: "question", autoSend: { decided: false, reason: "needs a person: no number read" } }),
    held({ id: "fresh", intent: "small_talk", createdAt: ago(2) }),
    held({ id: "ours", intent: "small_talk", outbound: { kind: "agent_pulse" } }),
    draft({ id: "sent", intent: "small_talk", createdAt: ago(30) }),
  ], { now: NOW });
  assert.deepEqual(found.map((f) => f.draftId), ["thanks", "photo", "stranger"]);
  assert.ok(found.every((f) => f.action.type === "close" && f.severity === "fyi"));
  assert.deepEqual(auditActions({ findings: found }), [], "never a row for a person");
});

// 2026-10-22: two office auto-replies ("one of our agents will get back with
// you", a front desk's greeting) were held as "couldn't place" for Matt.
test("a held office auto-reply closes itself after a day like a thanks", () => {
  const held = (over) => draft({ status: "draft", sentAt: null, createdAt: ago(30), ...over });
  const found = quietHolds([
    held({ id: "desk", intent: "other", inbound: "Hi! You've reached the front desk of Lakeside Realty Group. It looks like you are trying to reach an agent." }),
    held({ id: "agents", intent: "other", inbound: "Thanks for reaching out! One of our agents will get back with you soon. Reply “STOP” to opt-out." }),
    held({ id: "real", intent: "other", inbound: "I sure will; he's not countering anything but the allowance." }),
  ], { now: NOW });
  assert.deepEqual(found.map((f) => f.draftId), ["desk", "agents"]);
  assert.match(found[0].why, /an auto-reply/);
});

// 2026-11-09 audit: two of our answers to someone asking who we were were
// blocked by the carrier, and the nightly audit read both threads as answered
// because the draft said "sent". The delivery check (ghl-broker/delivery-
// watch.js) now writes what GHL said on the draft. Names and words are made up.
test("a blocked answer counts as unanswered in the nightly audit", () => {
  const ghlLast = new Map([["c7", { at: ago(2.9), dir: "out" }]]);
  const blocked = draft({ id: "d-blocked", contactId: "c7", contactName: "Robin Vale", inbound: "Sorry, do I know you?", reply: "Matt here, I fix up houses locally.",
    createdAt: ago(3), sentAt: ago(2.9), channel: "sms", propertyAddress: "12 Alder Ln, Kent, WA 98030",
    delivery: { status: "undelivered", code: "30007", checkedAt: ago(0.5) } });
  const r = audit({ drafts: [blocked], events: [], offers: [], ghlLast });
  assert.equal(r.findings.length, 1);
  const f = r.findings[0];
  assert.equal(f.kind, "unanswered_inbound");
  assert.equal(f.evidence.sentDraftId, "d-blocked");
  assert.equal(f.action, null, "the machine never resends an answer by itself");
  assert.equal(f.why, "our answer never arrived (the carrier blocked it): call or email");
  assert.equal(r.counts.answered, 0);
  // One that arrived, or one the check hasn't read yet, answered it, as before.
  assert.equal(audit({ drafts: [{ ...blocked, delivery: { status: "delivered", code: null } }], events: [], offers: [], ghlLast }).findings.length, 0);
  assert.equal(audit({ drafts: [{ ...blocked, delivery: undefined }], events: [], offers: [], ghlLast }).findings.length, 0);
  // The morning's row stays until something reaches them.
  const row = { kind: "audit_owed", findingKind: "unanswered_inbound", contactId: "c7", anchorAt: ago(3) };
  assert.equal(stillOwed([row], { drafts: [blocked], now: NOW }).length, 1);
  assert.equal(stillOwed([row], { drafts: [blocked], events: [{ contactId: "c7", type: "hand_reply", at: ago(1) }], now: NOW }).length, 0);
});

// The row the dashboard actually reads goes through auditActions, and a row
// naming a draft that is no longer open steps aside in stillOwed. The blocked
// answer is a sent draft, so naming it dropped the row the morning it landed.
test("the morning row for a blocked answer isn't dropped because the blocked answer was sent", () => {
  const ghlLast = new Map([["c8", { at: ago(2.9), dir: "out" }]]);
  const blocked = draft({ id: "d-blocked-2", contactId: "c8", contactName: "Robin Vale", inbound: "Sorry, who is this?", reply: "Matt here, I fix up houses locally.",
    createdAt: ago(3), sentAt: ago(2.9), channel: "sms", propertyAddress: "12 Alder Ln, Kent, WA 98030",
    delivery: { status: "undelivered", code: "30007", checkedAt: ago(0.5) } });
  const r = audit({ drafts: [blocked], events: [], offers: [], ghlLast });
  const rows = auditActions(r, { now: NOW });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].findingKind, "unanswered_inbound");
  assert.notEqual(rows[0].ops[0].key, "open_outbox", "nothing in the outbox to open: the answer already went");
  const morning = NOW + 12 * 3600000;
  assert.equal(stillOwed(rows, { drafts: [blocked], now: morning }).length, 1, "still owed the next morning");
  // A hand text, or a later answer that arrived, takes it off.
  assert.equal(stillOwed(rows, { drafts: [blocked], events: [{ contactId: "c8", type: "hand_reply", at: ago(1) }], now: morning }).length, 0);
  const arrived = draft({ id: "d-arrived", contactId: "c8", createdAt: ago(1), sentAt: ago(1), delivery: { status: "delivered", code: null } });
  assert.equal(stillOwed(rows, { drafts: [blocked, arrived], now: morning }).length, 0);
});
