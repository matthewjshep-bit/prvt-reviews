// agent-day-two-follow-up.test.mjs — a cold agent hears from us on day 2,
// then a check-in every 14 days, and gets one introduction email on day 2
// (2026-10-20).
//
// Matt: "Currently, it's 14 days later … Let's edit that to 2 days later …
// 'Hey Brenda, following up on my earlier message. Not sure if that listing
// was distressed, needed work …' … and then check in every 14 days after
// that." And: "include an initial email to that agent introducing ourselves,
// telling them a little bit about what we do (including our website), and
// asking if they have any distressed properties. Maybe we do that on day 2."
// Until now a rung past the last step (a repeat) read as step 1 and sent
// follow-up 1 again word for word.
//
// Real file store (events + dedupe + drafts), fake GHL.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "day-two-follow-up-test-"));
process.env.DATA_DIR = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const { store } = await import("./store.js");
const { standardText, fillTemplate } = await import("./shared/standard-texts.js");
const { normalizeOpener, DEFAULT_FOLLOW_UP_TEXTS, PREVIOUS_DEFAULT_FOLLOW_UP_TEXTS, DEFAULT_CHECK_IN_TEXTS, DAY_TWO_TEXTS } = await import("./shared/outreach-opener.js");
const { normalizeConversationAi } = await import("./shared/conversation-ai.js");
const { DEFAULT_LADDERS, dueStep } = await import("./shared/follow-up.js");
const { outboundDescriptor } = await import("./reply-agent.js");
const { carrierFlags } = await import("./shared/carrier-words.js");
await store.init();

const DAY = 86400000;
const NOW = Date.parse("2026-10-22T16:30:00Z");
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const LADDER = { steps: [2], repeatEvery: 14 };
const nudge = (step, saved = {}) => outboundDescriptor({ kind: "outreach_nudge", offer: null, saved,
  subject: { address: "14820 SE 172nd St, Renton, WA 98058", step, steps: LADDER.steps, repeatEvery: LADDER.repeatEvery } });
const textOn = (step, contactId = "c-brenda", saved = {}) => standardText({ kind: "outreach_nudge", outbound: nudge(step, saved), name: "Brenda", contactId })?.text;

/* ---------- the texts ---------- */

test("a cold agent's follow-up goes on day 2, then every 14 days", () => {
  assert.deepEqual(DEFAULT_LADDERS.outreach_nudge.steps, [2]);
  assert.equal(DEFAULT_LADDERS.outreach_nudge.repeatEvery, 14);
  const n = normalizeConversationAi({}).parties.agent.followUp.ladders.outreach_nudge;
  assert.deepEqual([n.steps, n.repeatEvery], [[2], 14]);
});

test("the old six-step default saved verbatim reads as day 2 and every 14, repeat and all", () => {
  const n = normalizeConversationAi({ parties: { agent: { followUp: { ladders: { outreach_nudge: { enabled: true, steps: [2, 5, 9, 14, 21, 30], repeatEvery: 0 } } } } } })
    .parties.agent.followUp.ladders.outreach_nudge;
  assert.deepEqual([n.steps, n.repeatEvery, n.enabled], [[2], 14, true]);
  const mine = normalizeConversationAi({ parties: { agent: { followUp: { ladders: { outreach_nudge: { steps: [14], repeatEvery: 0 } } } } } })
    .parties.agent.followUp.ladders.outreach_nudge;
  assert.deepEqual([mine.steps, mine.repeatEvery], [[14], 0], "a ladder Matt set himself is kept as he set it");
});

// Since 2026-10-26 it names the house (fewer-stops.test.mjs): "Not sure if
// that listing needs work" drew a STOP for every 4 replies. Since 2026-11-09
// it is one of eight, picked by the contact, none with "TLC" or "on or off
// market" in it.
test("the day-2 follow-up names their house", () => {
  const filled = DAY_TWO_TEXTS.map((t) => fillTemplate(t, { first: "Brenda", address: "14820 SE 172nd St", town: "Renton" }));
  assert.ok(filled.includes(textOn(2)), textOn(2));
  assert.match(textOn(2), /14820 SE 172nd St/);
  for (const t of DAY_TWO_TEXTS) assert.deepEqual(carrierFlags(t), [], t);
  assert.equal(DEFAULT_FOLLOW_UP_TEXTS[0], DAY_TWO_TEXTS[0], "follow-up 1 left as it ships is the pool");
});

test("the old pair of default follow-ups, saved by the chart, reads as today's", () => {
  assert.deepEqual(normalizeOpener({ followUps: PREVIOUS_DEFAULT_FOLLOW_UP_TEXTS }).followUps, DEFAULT_FOLLOW_UP_TEXTS);
  assert.deepEqual(normalizeOpener({ followUps: ["Hi {first}, mine?"] }).followUps, ["Hi {first}, mine?"]);
});

test("a check-in 14 days after the follow-up is a check-in, not follow-up 1 again", () => {
  for (const contactId of ["c-brenda", "c-1", "c-2", "c-3"]) {
    const first = textOn(2, contactId);
    const checkIn = textOn(16, contactId);
    assert.notEqual(checkIn, first, contactId);
    // Since 2026-11-09 a check-in names their town, off the first-text house's address.
    assert.ok(DEFAULT_CHECK_IN_TEXTS.map((t) => t.replace("{first}", "Brenda").replace("{town}", "Renton")).includes(checkIn), checkIn);
  }
});

test("two check-ins in a row are never the same text", () => {
  for (const contactId of ["c-brenda", "c-1", "c-2"]) {
    const texts = [16, 30, 44, 58].map((d) => textOn(d, contactId));
    for (let i = 1; i < texts.length; i++) assert.notEqual(texts[i], texts[i - 1], `${contactId} day ${[16, 30, 44, 58][i]}`);
  }
  for (const t of DEFAULT_CHECK_IN_TEXTS) assert.deepEqual(carrierFlags(t), [], t);
});

test("Matt's own check-ins are the ones that go", () => {
  const saved = { outreachAutopilot: { opener: { checkIns: ["Hi {first}, mine one?", "Hi {first}, mine two?"] } } };
  assert.equal(textOn(16, "c-brenda", saved).startsWith("Hi Brenda, mine"), true);
  assert.notEqual(textOn(16, "c-brenda", saved), textOn(30, "c-brenda", saved));
});

test("an agent texted 16 days ago who had the day-2 follow-up is due the day-16 check-in", () => {
  const d = dueStep({ ...LADDER, startedAt: ago(16), sentSteps: [2], now: NOW, minHoursBetween: 72 });
  assert.deepEqual([d.due, d.step], [true, 16]);
  const early = dueStep({ ...LADDER, startedAt: ago(1), sentSteps: [], now: NOW });
  assert.equal(early.due, false);
  assert.deepEqual(dueStep({ ...LADDER, startedAt: ago(2), sentSteps: [], now: NOW }).step, 2);
});

