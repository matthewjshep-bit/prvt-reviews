import test from "node:test";
import assert from "node:assert/strict";
import { intentVerdict, graduationReport, autopilotSummary, verdictsIn, GRADUATION } from "./graduation.js";
import { normalizeConversationAi, draftStats, autoEligible } from "./conversation-ai.js";

const cell = (asWritten, edited = 0, dismissed = 0, extra = {}) =>
  ({ humanSentUnedited: asWritten, sentEdited: edited, dismissed, ...extra });

test("a verdict is a person's judgement, never the bot's own send", () => {
  assert.equal(verdictsIn(cell(5, 2, 1, { autoSent: 40, pending: 3 })), 8);
});

test("locked intents never graduate, whatever the numbers", () => {
  const v = intentVerdict({ party: "agent", intent: "counter", cell: cell(100) });
  assert.equal(v.state, "locked");
});

test("not enough verdicts is its own state, with the shortfall", () => {
  const v = intentVerdict({ party: "agent", intent: "question", cell: cell(12) });
  assert.equal(v.state, "not_enough");
  assert.equal(v.needed, GRADUATION.minVerdicts - 12);
  assert.equal(v.pct, 100);
});

test("ready needs the share as written over the bar", () => {
  assert.equal(intentVerdict({ party: "agent", intent: "question", cell: cell(19, 1) }).state, "ready");
  assert.equal(intentVerdict({ party: "agent", intent: "question", cell: cell(17, 3) }).state, "not_yet");
  assert.equal(intentVerdict({ party: "agent", intent: "question", cell: cell(18, 0, 2) }).state, "ready");
});

test("an intent already on the allowlist reads as on, not ready", () => {
  const playbook = { autoSend: { enabled: true, intents: ["question"] } };
  assert.equal(intentVerdict({ party: "agent", intent: "question", cell: cell(30), playbook }).state, "on");
  // ticked but the party switch is off: it is not sending, so it is not "on"
  const off = { autoSend: { enabled: false, intents: ["question"] } };
  assert.equal(intentVerdict({ party: "agent", intent: "question", cell: cell(30), playbook: off }).state, "ready");
});

test("the report lists every intent, ready first, and counts them", () => {
  const rows = [];
  for (let i = 0; i < 25; i++) rows.push({ party: "agent", intent: "question", status: "sent", autoSendable: true, edited: false });
  for (let i = 0; i < 25; i++) rows.push({ party: "investor", intent: "interested", status: "sent", autoSendable: true, edited: i % 2 === 0 });
  const stats = draftStats(rows);
  const config = normalizeConversationAi({});
  const r = graduationReport({ stats, config });
  assert.equal(r.ready, 1);
  assert.equal(r.byParty.agent[0].intent, "question");
  assert.equal(r.byParty.agent[0].state, "ready");
  assert.equal(r.byParty.investor[0].intent, "interested");
  assert.equal(r.byParty.investor[0].state, "not_yet");
  // every eligible intent is present even with no drafts, and locked ones last
  const agentIntents = r.byParty.agent.map((x) => x.intent);
  for (const i of autoEligible("agent")) assert.ok(agentIntents.includes(i), i);
  assert.equal(r.byParty.agent.at(-1).state, "locked");
});

const rows = (opts = {}) => {
  const { config = {}, ...rest } = opts;
  const s = autopilotSummary({ config: normalizeConversationAi(config), sendsEnabled: true, ...rest });
  return { ...s, by: Object.fromEntries(s.switches.map((x) => [x.key, x])) };
};

test("the switchboard reads a default config as everything off or waiting for you", () => {
  const { by, counts } = rows({ underwriteLive: true });
  assert.equal(by.sends.state, "on");
  assert.equal(by.conversation.state, "on");
  assert.equal(by["autosend:agent"].state, "drafting");
  assert.equal(by["ladder:offer_nudge"].state, "off");
  assert.equal(by.counter_band.state, "off");
  assert.equal(by.owner_texts.state, "off");
  assert.equal(counts.on, 0, "nothing on the list sends by itself until it is switched on");
});

test("a ladder that is on with its intent unticked waits for you; ticked, it sends", () => {
  const base = { parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true, steps: [3, 7] } } } } } };
  assert.equal(rows({ config: base }).by["ladder:offer_nudge"].state, "drafting");
  const on = rows({ config: { ...base, parties: { agent: { ...base.parties.agent, autoSend: { enabled: true, intents: ["offer_nudge"] } } } } }).by;
  assert.equal(on["ladder:offer_nudge"].state, "on");
  assert.equal(on.offer_followups.state, "on");
  assert.match(on.offer_followups.note, /day 3 and 7/);
});

test("rows counted inside another row are marked, so the list and its counts show each job once", () => {
  const { switches, counts } = rows();
  const listed = switches.filter((x) => !x.part);
  assert.equal(counts.on + counts.drafting + counts.off + counts.stopped, listed.length);
  for (const key of ["sends", "conversation", "take_check", "realm_check", "blast", "auto_blast", "ladder:offer_nudge", "ladder:passed_checkin", "ladder:hot_push"]) {
    assert.equal(switches.find((x) => x.key === key)?.part, true, key);
  }
  assert.ok(!switches.some((x) => x.key === "booking"), "the bot never books calls, so there is no row for it");
  assert.equal(new Set(switches.map((x) => x.key)).size, switches.length);
});

// Audit 2026-12-16 AUTO-3: no list said the app was texting homeowners.
test("lot owner texts read off while they are paused, whatever else is switched on", () => {
  const on = { enabled: true, dryRun: false, focus: "both", autoSend: true };
  const state = (lotFinder, extra = {}) => rows({ lotFinder, ownerSms: true, ...extra }).by.owner_texts;
  assert.equal(state({ ...on, focus: "builders" }).state, "off");
  assert.match(state({ ...on, focus: "builders" }).note, /Paused/);
  assert.equal(state(null).state, "off");
  assert.equal(state({ ...on, enabled: false }).state, "off");
  assert.equal(state({ ...on, dryRun: true }).state, "off", "a test run texts nobody");
  assert.equal(state(on).state, "on");
  assert.equal(state(on, { ownerSms: false }).state, "drafting", "the server's own owner-text switch counts too");
  assert.equal(state({ ...on, autoSend: false }).state, "drafting");
});

test("the check-ins and the emailed deals have rows of their own", () => {
  const config = { parties: { investor: { autoSend: { enabled: true, intents: ["blast_open"] } } } };
  const { by } = rows({ config, blastsEnabled: true,
    outreach: { pulse: { enabled: true, autoSend: true } },
    dispo: { autoBlastOnPromote: true, pulse: { enabled: true, autoSend: true }, email: { autoSend: true } } });
  for (const key of ["agent_checkin", "buyer_checkin", "deal_emails", "deal_texts"]) assert.equal(by[key].state, "on", key);
  const noBlasts = rows({ config, dispo: { autoBlastOnPromote: true, pulse: { enabled: true, autoSend: true }, email: { autoSend: true } } }).by;
  for (const key of ["buyer_checkin", "deal_emails", "deal_texts"]) assert.equal(noBlasts[key].state, "drafting", key);
});

test("automatic pricing reads off until it is switched on, and \"too low\" only suggests a price while it is off", () => {
  const config = { parties: { agent: { requote: { enabled: true }, sendOffer: { onClearUnderwrite: true } } } };
  const off = rows({ config, underwriteLive: true }).by;
  assert.equal(off.underwrite.state, "off");
  assert.match(off.underwrite.note, /You price every house/);
  assert.equal(off.requote.state, "drafting");
  assert.equal(off.send_offer.state, "off", "no clean automatic price, so nothing to send after one");
  const on = rows({ config, underwriteLive: true, autoPricing: true }).by;
  assert.equal(on.underwrite.state, "on");
  assert.match(on.underwrite.note, /goes to the agent/);
  assert.equal(on.requote.state, "on");
  assert.equal(on.send_offer.state, "on");
  assert.match(rows({ underwriteLive: true, autoPricing: true }).by.underwrite.note, /waits for you/);
});

test("the rows that may send a price you typed say so", () => {
  const { switches } = rows();
  assert.deepEqual(switches.filter((x) => x.typed).map((x) => x.key), ["number_first", "send_offer", "driver:promises", "driver:timers"]);
});

test("a kind of text that stopped itself reads stopped, with the reason, until a person clears it", () => {
  const config = { parties: { agent: { autoSend: { enabled: true, intents: ["outreach_nudge"] }, followUp: { enabled: true, ladders: { outreach_nudge: { enabled: true } } } } } };
  const trip = { why: "4 of the last 50 got a STOP", at: "2026-12-08T17:00:00Z" };
  const { by, counts } = rows({ config, trips: new Map([["outreach_nudge", trip]]) });
  assert.equal(by["ladder:outreach_nudge"].state, "stopped");
  assert.equal(by["ladder:outreach_nudge"].note, trip.why);
  assert.equal(by["ladder:outreach_nudge"].stoppedAt, trip.at);
  assert.equal(counts.stopped, 1);
  assert.equal(rows({ trips: new Map([["outreach_nudge", trip]]) }).by["ladder:outreach_nudge"].state, "off", "a switch that is off stays off");
});

test("while automatic texts are paused, every row the bot writes reads off", () => {
  const config = { enabled: false, parties: { agent: { autoSend: { enabled: true, intents: ["question", "outreach_open"] }, outreach: { enabled: true } } } };
  const { by } = rows({ config, outreach: { enabled: true, pulse: { enabled: true, autoSend: true } }, importsEnabled: true });
  for (const key of ["autosend:agent", "outreach_open", "agent_checkin"]) {
    assert.equal(by[key].state, "off", key);
    assert.match(by[key].note, /turn automatic texts back on/);
  }
  assert.equal(by.outreach_pull.state, "on", "finding agents is not the bot's job, so it keeps running");
});

test("with sending off on the server, no text can read as sending by itself", () => {
  const config = normalizeConversationAi({ parties: { agent: { autoSend: { enabled: true, intents: ["question"] }, counterBand: { enabled: true } } } });
  const s = autopilotSummary({ config, sendsEnabled: false, underwriteLive: true, autoPricing: true,
    outreach: { pulse: { enabled: true, autoSend: true } }, dispo: { autoBlastOnPromote: true, autoInvite: true, paperworkOnCommit: true } });
  const on = s.switches.filter((x) => x.state === "on" && !x.runs && x.key !== "auto_blast").map((x) => x.key);
  assert.deepEqual(on, []);
});

// 2026-12-05 audit: the history and graduation read the newest 1,000 drafts
// of the window, at about 310 a day, so the "30-day" and "365-day" views
// covered 12-02 to 12-06 and nothing said so.
test("a read of drafts that hit its cap says it covers only its newest days", async () => {
  const { readSpan, readSpanNote } = await import("./graduation.js");
  const now = Date.parse("2026-12-06T00:00:00Z");
  const since = new Date(now - 30 * 86400000).toISOString();
  // Newest first, as the store returns them: 1,000 drafts over the last 3.5 days.
  const step = (3.5 * 86400000 - 3600000) / 999;
  const rows = Array.from({ length: 1000 }, (_, i) => ({ id: `d${i}`, createdAt: new Date(now - 3600000 - i * step).toISOString() }));
  const capped = readSpan(rows, { since, limit: 1000, now });
  assert.equal(capped.capped, true);
  assert.equal(capped.days, 3.5);
  assert.equal(capped.from, rows[999].createdAt);
  assert.equal(capped.n, 1000);
  assert.equal(readSpanNote(capped), "last 3.5 days only: capped at 1,000 drafts");

  // Under the cap the whole window was read.
  const whole = readSpan(rows.slice(0, 40), { since, limit: 1000, now });
  assert.equal(whole.capped, false);
  assert.equal(whole.days, 30);
  assert.equal(whole.from, since);
  assert.equal(readSpanNote(whole), "");
  // Nothing read: still the window, never capped.
  assert.deepEqual(readSpan([], { since, limit: 1000, now }), { n: 0, limit: 1000, capped: false, from: since, days: 30 });
});

// 2026-12-16 round 3 walk W5: the timer floats a priced offer nobody sent by texting our number, and that
// text goes by itself only when "Texts our number before the written offer" does. The timer's row said
// "Sends by itself" while that row said "Waits for you", and the Offers row reads the same rule.
test("the row for a price that sat unsent waits for you when our number text does", () => {
  const timers = { driver: { timers: { enabled: true, floatAfterHours: 4, goneQuietDays: 14 }, daytime: { enabled: true } } };
  const agent = (intents) => ({ ...timers, parties: { agent: { realmCheck: { enabled: true }, takeCheck: { enabled: true }, autoSend: { enabled: true, intents } } } });
  const on = rows({ config: agent(["realm_check", "take_check"]) }).by;
  assert.equal(on.number_first.state, "on");
  assert.equal(on["driver:timers"].state, "on");
  const waits = rows({ config: agent(["offer_nudge"]) }).by;
  assert.equal(waits.number_first.state, "drafting");
  assert.equal(waits["driver:timers"].state, "drafting", "the same answer as the number text it sends");
  const sendsOff = rows({ config: agent(["realm_check", "take_check"]), sendsEnabled: false }).by;
  assert.equal(sendsOff.number_first.state, "drafting");
  assert.equal(sendsOff["driver:timers"].state, "drafting");
});
