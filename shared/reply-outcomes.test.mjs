// reply-outcomes.test.mjs — what happened after each text the bot sent.
//
// What would go wrong without these (audit 2026-12-10, L1 and BOTOUT-7):
//   - an intent that sends itself could only be judged by Matt's verdicts,
//     and he sends none from the app, so no intent could be shown to help
//     or to hurt
//   - one answer would count for two texts (the bot's and your own after it)
//   - a text two hours old would count as "no answer"
//   - a STOP would count as an answer
//   - the history would keep only last night, so a change could not be
//     measured against the weeks before it (L8)
//
//   node --test shared/reply-outcomes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import {
  replySignals, classifySends, outcomeCard, outcomeRows, dailyRows, mergeHistory, outcomeTrend, outcomeWindowNote, promptVersionOf, promptLine, pacificDay,
  OUTCOME_WINDOW_MS, HISTORY_DAYS,
} from "./reply-outcomes.js";

const NOW = Date.parse("2026-12-10T13:00:00Z"); // 5am Pacific
const HOUR = 3600000;
const DAY = 24 * HOUR;
const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();

let seq = 0;
const sent = (contactId, hoursAgo, over = {}) => ({ id: `d${++seq}`, contactId, status: "sent", sentAt: at(hoursAgo), createdAt: at(hoursAgo + 0.05),
  autoSent: true, party: "agent", intent: "question", hasInbound: true, ...over });
// Their text, as the outbox keeps it: an answer draft (no outbound), dated when it was written.
const answer = (contactId, hoursAgo, intent, over = {}) => ({ id: `a${++seq}`, contactId, status: "superseded", createdAt: at(hoursAgo),
  party: "agent", intent, hasInbound: true, ...over });
const hand = (contactId, hoursAgo) => ({ id: `h${++seq}`, type: "hand_reply", contactId, at: at(hoursAgo), data: { via: "ghl" } });

const scoreOf = ({ drafts = [], events = [] }) => {
  const sig = replySignals({ drafts, events });
  return Object.fromEntries(classifySends({ ...sig, now: NOW }).map((x) => [x.send.id, x.outcome]));
};

test("a text the bot sent is judged by what they did next, not by Matt's verdicts", () => {
  const useful = sent("c1", 100), stopped = sent("c2", 100), quiet = sent("c3", 100), small = sent("c4", 100);
  const out = scoreOf({ drafts: [
    useful, answer("c1", 90, "new_property"),
    stopped, answer("c2", 95, "opt_out"),
    quiet,
    small, answer("c4", 99, "small_talk"),
  ] });
  assert.equal(out[useful.id], "useful");
  assert.equal(out[stopped.id], "stop");
  assert.equal(out[quiet.id], "silence");
  assert.equal(out[small.id], "replied", "small talk is an answer with nothing in it");
});

test("you texting them yourself after the bot, before they answered, is you stepping in", () => {
  const bot = sent("c1", 100);
  const out = scoreOf({ drafts: [bot, answer("c1", 80, "new_property")], events: [hand("c1", 90)] });
  assert.equal(out[bot.id], "override", "their answer came after your text, so it is yours");
  const helped = sent("c2", 100);
  const out2 = scoreOf({ drafts: [helped, answer("c2", 95, "question")], events: [hand("c2", 90)] });
  assert.equal(out2[helped.id], "useful", "they had already answered the bot when you texted");
});

test("one answer counts for the last text we sent, never for two", () => {
  const first = sent("c1", 120), second = sent("c1", 110, { intent: "agent_pulse", outbound: { kind: "agent_pulse" } });
  const out = scoreOf({ drafts: [first, second, answer("c1", 100, "deal_available")] });
  assert.equal(out[second.id], "useful");
  assert.equal(out[first.id], "silence");
  // A check-in that went without a draft row still takes the credit from the reply before it.
  const reply = sent("c2", 120);
  const out2 = scoreOf({ drafts: [reply, answer("c2", 100, "deal_available")],
    events: [{ id: "p1", type: "agent_pulse_texted", contactId: "c2", at: at(110), data: {} }] });
  assert.equal(out2[reply.id], "silence");
});

test("an answer after the 72 hours, and a text still inside them, are not counted", () => {
  const late = sent("c1", 200), young = sent("c2", 10);
  const out = scoreOf({ drafts: [late, answer("c1", 200 - 73, "question"), young] });
  assert.equal(out[late.id], "silence", "an answer three days and an hour later is not this text's");
  assert.equal(out[young.id], undefined, "a text ten hours old has not had its 72 hours");
});

test("their own words, where the summary kept them, can turn a reply into a STOP", () => {
  const bot = sent("c1", 100);
  const a = answer("c1", 95, "question");
  const out = scoreOf({ drafts: [bot, a], events: [{ id: "t1", type: "text_summary", contactId: "c1", at: at(95), ref: a.id, data: { inbound: "Take me off your list", intent: "question" } }] });
  assert.equal(out[bot.id], "stop");
  const bot2 = sent("c2", 100);
  const out2 = scoreOf({ drafts: [bot2], events: [{ id: "u1", type: "unsubscribed", contactId: "c2", at: at(98), data: {} }] });
  assert.equal(out2[bot2.id], "stop", "GHL's DND is a STOP");
});

test("the card counts per party and intent, and says which days it covers", () => {
  const drafts = [];
  for (let i = 0; i < 25; i++) {
    drafts.push(sent(`q${i}`, 100 + i), ...(i < 5 ? [answer(`q${i}`, 90 + i, "new_property")] : []), ...(i < 1 ? [answer(`q${i}`, 95 + i, "opt_out")] : []));
    drafts.push(sent(`b${i}`, 100 + i, { party: "investor", intent: "buyer_pulse", outbound: { kind: "buyer_pulse" }, autoSent: false }));
  }
  drafts.push(sent("old", 40 * 24)); // before the 28 days
  const sig = replySignals({ drafts });
  const card = outcomeCard(classifySends({ ...sig, now: NOW }), { now: NOW });
  const q = card.byParty.agent.question;
  assert.deepEqual([q.n, q.useful, q.stop, q.silence, q.auto], [25, 4, 1, 20, 25], "a STOP after a useful answer is a STOP");
  assert.equal(q.rates.useful, 16);
  assert.equal(q.small, false);
  assert.equal(card.byParty.investor.buyer_pulse.n, 25);
  assert.equal(card.byParty.investor.buyer_pulse.auto, 0);
  assert.equal(card.n, 50, "the text from 40 days ago is outside the card");
  assert.equal(card.through, at(72));
  assert.match(outcomeWindowNote(card), /^texts sent Nov 12 to Dec 7, each given 72 hours: 50 scored$/);
});

test("a prompt change is read back: drafts are grouped by the prompt that wrote them", () => {
  const a = promptVersionOf("You write text-message replies as Matt.");
  const b = promptVersionOf("You write text-message replies as Matt. Keep it short.");
  assert.match(a, /^p[0-9a-z]+$/);
  assert.notEqual(a, b);
  assert.equal(promptVersionOf("You  write text-message replies as Matt. "), a, "spacing is not a new prompt");
  const drafts = [sent("c1", 100, { promptVersion: 3 }), sent("c2", 90, { promptVersion: a }), answer("c2", 85, "question"), sent("c3", 80, { promptVersion: a })];
  const card = outcomeCard(classifySends({ ...replySignals({ drafts }), now: NOW }), { now: NOW });
  const byV = Object.fromEntries(card.byPrompt.map((g) => [g.version, g]));
  assert.deepEqual([byV[a].n, byV[a].useful], [2, 1]);
  assert.equal(byV["3"].n, 1, "drafts from before the stamp are their own group");
  const line = promptLine(card.byPrompt, { partyLabel: { agent: "Listing agent" } });
  assert.match(line, new RegExp(`^Listing agent, prompt ${a} \\(Dec 6 on\\): 2 scored, 50% useful, 0% STOP, 0% you · Listing agent, version 3, no prompt fingerprint: 1 scored, 0% useful, 0% STOP, 0% you$`));
});

test("each day keeps its outcomes once its texts have had 72 hours, and its counts once it is over", () => {
  const drafts = [sent("c1", 5 * 24), answer("c1", 5 * 24 - 2, "question"), sent("c2", 5 * 24, { autoSent: false }), sent("c3", 30), sent("c4", 2)];
  const events = [hand("c9", 5 * 24)];
  const offers = [{ id: "o1", status: "sent", statusAt: at(5 * 24), createdAt: at(6 * 24), statusHistory: [{ status: "sent", ts: at(5 * 24) }] }];
  const sig = replySignals({ drafts, events });
  const rows = dailyRows({ scored: classifySends({ ...sig, now: NOW }), sends: sig.sends, offers, now: NOW });
  const fiveAgo = pacificDay(NOW - 5 * DAY);
  assert.deepEqual(rows[fiveAgo].out.all, [2, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(rows[fiveAgo].out.byIntent["agent:question"], [2, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual([rows[fiveAgo].machine, rows[fiveAgo].person, rows[fiveAgo].hand, rows[fiveAgo].numbersOut], [1, 1, 1, 1]);
  const yesterday = pacificDay(NOW - 30 * HOUR);
  assert.equal(rows[yesterday].out, undefined, "yesterday's texts are still inside their 72 hours");
  assert.equal(rows[yesterday].machine, 1, "but yesterday's sends are counted");
  assert.equal(rows[pacificDay(NOW)], undefined, "today is not over");
});

test("the history keeps 90 days, replaces the days read again, and puts tonight's held count on today", () => {
  const old = Array.from({ length: 100 }, (_, i) => ({ day: pacificDay(NOW - (100 - i) * DAY), machine: 1 }));
  const yesterday = pacificDay(NOW - DAY);
  const merged = mergeHistory(old, { [yesterday]: { machine: 7, person: 0, hand: 0, numbersOut: 2 } }, { now: NOW, held: 12 });
  assert.equal(merged.length, HISTORY_DAYS);
  assert.equal(merged.at(-1).day, pacificDay(NOW));
  assert.equal(merged.at(-1).held, 12);
  assert.equal(merged.find((h) => h.day === yesterday).machine, 7);
  assert.ok(merged.every((h, i) => i === 0 || merged[i - 1].day < h.day), "oldest first");
});

test("four weeks of history read as one line of text, oldest first", () => {
  const history = [];
  for (let d = 34; d >= 4; d--) {
    const week = Math.floor((d - 4) / 7); // 0 = newest week
    const useful = [20, 15, 12, 10, 10][week];
    // The newest week's rows carry the said-no and chased counts; the older ones were kept before them.
    const all = week === 0 ? [100, useful, 2, 5, 3, 4, 6] : [100, useful, 2, 5, 3];
    history.push({ day: pacificDay(NOW - d * DAY), out: { all, byIntent: {} }, machine: 90, person: 5, hand: 5, numbersOut: 3, held: 40 - week });
  }
  const t = outcomeTrend(history);
  assert.equal(t.weeks.length, 4);
  assert.deepEqual(t.weeks.map((w) => w.useful), [10, 12, 15, 20]);
  assert.equal(t.weeks.at(-1).numbersOut, 21);
  assert.equal(t.weeks.at(-1).machineShare, 90);
  assert.match(t.line, /^4 weeks to Dec 6, oldest first: useful answer 10% → 12% → 15% → 20% · said no — → — → — → 4% · they chased — → — → — → 6% · STOP 2% → 2% → 2% → 2% · you stepped in 5% → 5% → 5% → 5% · texts scored 700 → 700 → 700 → 700 · numbers out 21 → 21 → 21 → 21 · machine share 90% → 90% → 90% → 90% · held waiting 37 → 38 → 39 → 40$/);
  assert.deepEqual(outcomeTrend([]), { weeks: [], line: "" });
});

test("the 72-hour window is the one the text scoreboard uses for a STOP", () => {
  assert.equal(OUTCOME_WINDOW_MS, 72 * HOUR);
});

/* ---------- review fixes on the first cut (2026-12-10) ---------- */

// The machine's other texts (a follow-up, an offer, a check-in a person asked
// for, a deal blast) were not "our next text", so an answer to one of them
// was credited to the bot's reply before it and the reply's useful rate went up.
test("an answer to the follow-up text is not counted for the bot reply before it", () => {
  for (const type of ["follow_up_sent", "offer_sent", "checkin_sent", "address_chase_sent", "second_look_sent", "blast_sent", "pulse_texted", "pass_texted", "outreach_enrolled"]) {
    const reply = sent(`c-${type}`, 100);
    const out = scoreOf({ drafts: [reply, answer(`c-${type}`, 95, "new_property")],
      events: [{ id: `e-${type}`, type, contactId: `c-${type}`, at: at(96), data: {} }] });
    assert.equal(out[reply.id], "silence", `${type} came between: the answer is that text's, not the reply's`);
  }
  // A send that is the draft itself (its event names the draft) is not a second text.
  const pass = sent("c-pass", 100, { intent: "kind_pass", outbound: { kind: "kind_pass" } });
  const out = scoreOf({ drafts: [pass, answer("c-pass", 95, "new_property")],
    events: [{ id: "pt", type: "pass_texted", contactId: "c-pass", at: at(99.95), data: { draftId: pass.id } },
      { id: "os", type: "offer_sent", contactId: "c-pass", at: at(99.9), ref: pass.id, data: {} }] });
  assert.equal(out[pass.id], "useful");
  // A check-in the sweep marked as already covered sent nothing.
  const covered = sent("c-cov", 100);
  const out2 = scoreOf({ drafts: [covered, answer("c-cov", 95, "new_property")],
    events: [{ id: "cv", type: "checkin_sent", contactId: "c-cov", at: at(96), data: { covered: true } }] });
  assert.equal(out2[covered.id], "useful");
});

// Their text is on the timeline when it came (inbound_received) and on the
// answer draft when it was drafted. When a text of ours went out between the
// two, the one answer counted for both texts.
test("one answer drafted late counts once, for the text it answered", () => {
  const first = sent("c1", 100), between = sent("c1", 98, { intent: "agent_pulse", outbound: { kind: "agent_pulse" } });
  const out = scoreOf({ drafts: [first, between, answer("c1", 97, "new_property")],
    events: [{ id: "in1", type: "inbound_received", contactId: "c1", at: at(99), data: { channel: "sms" } }] });
  assert.equal(out[first.id], "useful", "they wrote before the check-in went");
  assert.equal(out[between.id], "silence", "and the check-in got nothing of its own");
  // A text a day before a draft is its own answer.
  const early = sent("c2", 100), later = sent("c2", 80, { intent: "agent_pulse", outbound: { kind: "agent_pulse" } });
  const out2 = scoreOf({ drafts: [early, later, answer("c2", 70, "question")],
    events: [{ id: "in2", type: "inbound_received", contactId: "c2", at: at(95), data: {} }] });
  assert.equal(out2[early.id], "replied");
  assert.equal(out2[later.id], "useful");
});

// The timeline is read oldest first, so its ceiling cuts the newest days; the
// ledger is read newest first, so its ceiling cuts the oldest.
test("the window note says which days a capped read left thin", () => {
  const card = outcomeCard([], { now: NOW, capped: ["timeline"] });
  assert.match(outcomeWindowNote(card), /\(the timeline read was capped, so the newest days' answers are missing\)$/);
  assert.match(outcomeWindowNote(outcomeCard([], { now: NOW, capped: ["drafts"] })), /\(the draft read was capped, so the oldest days are thin\)$/);
  assert.match(outcomeWindowNote(outcomeCard([], { now: NOW, capped: true })), /\(the draft read was capped, so the oldest days are thin\)$/);
  assert.doesNotMatch(outcomeWindowNote(outcomeCard([], { now: NOW })), /capped/);
});

// A version per prompt, and the prompt differs by lane and channel, so one
// party showed two versions side by side that read like before and after.
test("the prompt line says which lane and channel each version is for", () => {
  const sms = promptVersionOf("rules", { channel: "sms" });
  const owner = promptVersionOf("rules", { channel: "sms", lane: "owner" });
  assert.match(sms, /^p[0-9a-z]+\/sms$/);
  assert.match(owner, /^p[0-9a-z]+\/sms\/owner$/);
  const drafts = [sent("c1", 120, { promptVersion: sms }), sent("c2", 90, { promptVersion: owner }), sent("c3", 95, { promptVersion: promptVersionOf("rules v2", { channel: "sms" }) })];
  const card = outcomeCard(classifySends({ ...replySignals({ drafts }), now: NOW }), { now: NOW });
  const line = promptLine(card.byPrompt, { partyLabel: { agent: "Listing agent" } });
  assert.match(line, /^Listing agent, lot owners by text, prompt p[0-9a-z]+ \(Dec 6 on\): 1 scored/);
  // The two text versions for agents sit together, newest first.
  assert.match(line, / · Listing agent, by text, prompt p[0-9a-z]+ \(Dec 6 on\): 1 scored, .* · Listing agent, by text, prompt p[0-9a-z]+ \(Dec 5 on\): 1 scored/);
});

// The graduation table lists only the intents it can promote, for agents
// and investors, so lot owners, check-ins and the audit's own texts were
// worked out and never shown.
test("every party and intent the card scored has a row: the graduation's own, or the rest", () => {
  const drafts = [
    sent("c1", 100), sent("c2", 100, { intent: "agent_pulse", outbound: { kind: "agent_pulse" } }),
    sent("c3", 100, { party: "owner", intent: "lot_owner_open", outbound: { kind: "lot_owner_open" } }),
    sent("c4", 100, { party: "owner", intent: "question" }),
    sent("c5", 100, { party: "unknown", intent: "other" }),
  ];
  const card = outcomeCard(classifySends({ ...replySignals({ drafts }), now: NOW }), { now: NOW });
  const graduation = { byParty: { agent: [{ intent: "question" }], investor: [{ intent: "question" }] } };
  const { cell, rest } = outcomeRows(card, graduation);
  assert.equal(cell("agent", "question").n, 2, "an owner's question folds into agents, as the drafts column counts it");
  assert.equal(cell("investor", "question"), null);
  assert.deepEqual(rest.map((r) => `${r.party}:${r.intent}:${r.cell.n}`).sort(), ["agent:agent_pulse:1", "owner:lot_owner_open:1", "unknown:other:1"]);
});

/* ---------- review fixes on real data (2026-12-10) ---------- */

// 12 of 394 bot sends came back from GHL with a user on them, so the
// hand-reply sweep wrote each as a text you typed, a second before the bot's
// own send. It counted as yours, and it marked the bot's text before it as
// you stepping in when you had done nothing.
test("the bot's own send that GHL put a user on is not you stepping in", () => {
  const earlier = sent("c1", 100), bot = sent("c1", 90, { intent: "agent_pulse", outbound: { kind: "agent_pulse" } });
  const echo = { id: "echo", type: "hand_reply", contactId: "c1", at: new Date(Date.parse(bot.sentAt) - 1000).toISOString(), data: { via: "ghl" } };
  const sig = replySignals({ drafts: [earlier, bot], events: [echo] });
  assert.equal(sig.hands.length, 0, "the bot's text is not yours");
  assert.equal(sig.sends.filter((s) => s.kind === "hand").length, 0);
  const out = Object.fromEntries(classifySends({ ...sig, now: NOW }).map((x) => [x.send.id, x.outcome]));
  assert.equal(out[earlier.id], "silence", "the bot's next text is not you stepping in on the one before");
  // A text you really typed, minutes after, still counts.
  const out2 = scoreOf({ drafts: [sent("c2", 100)], events: [hand("c2", 99.9)] });
  assert.equal(Object.values(out2)[0], "override");
});

// "useful" was every answer that was not small talk, an opt-out or "other",
// so a "no thanks" read as investor_open, a rejection, and "is this a bot?"
// read as a question all counted as useful answers.
test("a no thanks is a no, not a useful answer", () => {
  const plain = sent("c1", 100), a1 = answer("c1", 95, "investor_open");
  const passed = sent("c2", 100);
  const offAnswer = sent("c3", 100), a3 = answer("c3", 95, "question");
  const keeps = sent("c4", 100), a4 = answer("c4", 95, "investor_open");
  const out = scoreOf({
    drafts: [plain, a1, passed, answer("c2", 95, "rejection"), offAnswer, a3, keeps, a4],
    events: [
      { id: "t1", type: "text_summary", contactId: "c1", at: at(95), ref: a1.id, data: { inbound: "No thanks", intent: "investor_open" } },
      { id: "t3", type: "text_summary", contactId: "c3", at: at(95), ref: a3.id, data: { inbound: "Is this a bot?", intent: "question" } },
      { id: "t4", type: "text_summary", contactId: "c4", at: at(95), ref: a4.id, data: { inbound: "Nothing right now but happy to stay in touch", intent: "investor_open" } },
    ],
  });
  assert.equal(out[plain.id], "no", "their words were a no");
  assert.equal(out[passed.id], "no", "a rejection is a no");
  assert.equal(out[offAnswer.id], "replied", "asking if this is a bot is not a useful answer");
  assert.equal(out[keeps.id], "useful", "a no with an opening after it is still an answer with something in it");
  // A summary with no draft behind it reads the same.
  const bare = sent("c5", 100), who = sent("c6", 100);
  const out2 = scoreOf({ drafts: [bare, who], events: [
    { id: "t5", type: "text_summary", contactId: "c5", at: at(95), data: { inbound: "Not interested, thanks", intent: "investor_open" } },
    { id: "t6", type: "text_summary", contactId: "c6", at: at(95), data: { inbound: "Who is this?", intent: "question" } },
  ] });
  assert.equal(out2[bare.id], "no");
  assert.equal(out2[who.id], "replied");
});

// A stall ("taking a look, I'll get back to you") followed by the agent
// asking where we are counted as a useful answer, so the card could not
// show the stall problem.
test("an agent chasing us after our text is them chasing, not a useful answer", () => {
  const stall = sent("c1", 100);
  const worded = sent("c2", 100), a2 = answer("c2", 95, "question");
  const buyer = sent("c3", 100, { party: "investor", intent: "blast_open", outbound: { kind: "blast_open" } });
  const out = scoreOf({
    drafts: [stall, answer("c1", 90, "status_check"), worded, a2, buyer, answer("c3", 95, "status_check", { party: "investor" })],
    events: [{ id: "t2", type: "text_summary", contactId: "c2", at: at(95), ref: a2.id, data: { inbound: "Any update on this?", intent: "question" } }],
  });
  assert.equal(out[stall.id], "chased");
  assert.equal(out[worded.id], "chased", "their words asked where we are");
  assert.equal(out[buyer.id], "useful", "a buyer asking if a deal is still there is interest, not a chase");
  // Something useful later in the window still wins.
  const then = sent("c4", 100);
  const out2 = scoreOf({ drafts: [then, answer("c4", 95, "status_check"), answer("c4", 90, "counter")] });
  assert.equal(out2[then.id], "useful");
  // The card and the day rows carry both.
  const sig = replySignals({ drafts: [stall, answer("c1", 90, "status_check")] });
  const card = outcomeCard(classifySends({ ...sig, now: NOW }), { now: NOW });
  assert.equal(card.totals.chased, 1);
  assert.equal(card.totals.rates.chased, 100);
  assert.equal(card.totals.no, 0);
});
