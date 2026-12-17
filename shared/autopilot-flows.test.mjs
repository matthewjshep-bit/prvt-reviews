// autopilot-flows.test.mjs — the Autopilot charts show what actually goes
// out, in order, and whether each text sends itself (2026-10-20).

import test from "node:test";
import assert from "node:assert/strict";

import { agentFlow, investorFlow, FLOW_STATUS_LABEL } from "./autopilot-flows.js";
import { normalizeConversationAi } from "./conversation-ai.js";
import { autopilotSummary } from "./graduation.js";
import { DEFAULT_OPENER_EXAMPLES, DEFAULT_FOLLOW_UP_TEXTS, DEFAULT_CHECK_IN_TEXTS } from "./outreach-opener.js";

const flow = ({ settings = {}, raw = {}, sends = true, blasts = true, samples } = {}) => {
  const config = normalizeConversationAi(raw);
  const { switches } = autopilotSummary({ config, sendsEnabled: sends, outreach: settings.outreachAutopilot || null, importsEnabled: true, dispo: settings.dispoAutopilot || null, blastsEnabled: blasts });
  return { agents: agentFlow({ settings, config, switches }), investors: investorFlow({ settings, config, switches, samples }) };
};
const LIVE = {
  enabled: true,
  parties: {
    agent: { outreach: { enabled: true }, autoSend: { enabled: true, intents: ["outreach_open", "outreach_nudge"], channels: ["sms"] },
      followUp: { enabled: true, ladders: { outreach_nudge: { enabled: true } } } },
    investor: { autoSend: { enabled: true, intents: ["blast_open"], channels: ["sms"] } },
  },
};

test("the agent chart runs found → first text → wait → follow-up 1 → wait → follow-up 2 → they reply → check-in", () => {
  const raw = { ...LIVE, parties: { ...LIVE.parties, agent: { ...LIVE.parties.agent, followUp: { enabled: true, ladders: { outreach_nudge: { enabled: true, steps: [3, 10], repeatEvery: 0 } } } } } };
  const { agents } = flow({ settings: { outreachAutopilot: { enabled: true } }, raw });
  assert.deepEqual(agents.map((s) => s.id), ["found", "first", "wait-0", "follow-0", "wait-1", "follow-1", "reply", "checkin"]);
  assert.deepEqual(agents.map((s) => s.title).slice(2, 6), ["Wait until day 3", "Follow-up 1", "Wait until day 10", "Follow-up 2"]);
  assert.deepEqual(agents[1].texts, DEFAULT_OPENER_EXAMPLES);
  assert.deepEqual([agents[3].texts[0], agents[5].texts[0]], DEFAULT_FOLLOW_UP_TEXTS);
});

test("a follow-up's own text is what the chart shows, and a step without one says it uses a spare", () => {
  const settings = { outreachAutopilot: { opener: { followUps: ["Hi {first}, my one?"] } } };
  const raw = { ...LIVE, parties: { ...LIVE.parties, agent: { ...LIVE.parties.agent, followUp: { enabled: true, ladders: { outreach_nudge: { enabled: true, steps: [3, 10] } } } } } };
  const { agents } = flow({ settings, raw });
  assert.deepEqual(agents.find((s) => s.id === "follow-0").texts, ["Hi {first}, my one?"]);
  assert.equal(agents.find((s) => s.id === "follow-0").detail, "");
  assert.match(agents.find((s) => s.id === "follow-1").detail, /spare/);
});

test("each text says whether it sends itself, waits as a draft, or is off", () => {
  const live = flow({ raw: LIVE }).agents;
  assert.equal(live.find((s) => s.id === "first").status, "on");
  assert.equal(live.find((s) => s.id === "follow-0").status, "on");
  const noSends = flow({ raw: LIVE, sends: false }).agents;
  assert.equal(noSends.find((s) => s.id === "first").status, "drafting", "nothing leaves without CARD_SENDS_ENABLED");
  const off = flow({ raw: {} }).agents;
  assert.equal(off.find((s) => s.id === "first").status, "off");
  assert.equal(off.find((s) => s.id === "follow-0").status, "off");
  assert.equal(off.find((s) => s.id === "checkin").status, "off");
  assert.equal(FLOW_STATUS_LABEL.on, "Sends by itself");
  assert.equal(FLOW_STATUS_LABEL.drafting, "Waits for you");
});

test("a first text GHL sends says so, and shows no wording of ours", () => {
  const { agents } = flow({ settings: { outreachAutopilot: { firstTouch: "workflow" } }, raw: LIVE });
  const first = agents.find((s) => s.id === "first");
  assert.equal(first.status, "ghl");
  assert.equal(first.texts, undefined);
  assert.match(first.detail, /GoHighLevel/);
});

test("the agent check-in sends itself only with its own auto-send and the broker's sends on", () => {
  const pulse = (p, sends = true) => flow({ settings: { outreachAutopilot: { pulse: p } }, raw: LIVE, sends }).agents.find((s) => s.id === "checkin").status;
  assert.equal(pulse({ enabled: true }), "drafting");
  assert.equal(pulse({ enabled: true, autoSend: true }), "on");
  assert.equal(pulse({ enabled: true, autoSend: true }, false), "drafting");
});

test("a kind of text that stopped itself says so on its own step", () => {
  const config = normalizeConversationAi(LIVE);
  const { switches } = autopilotSummary({ config, sendsEnabled: true, trips: new Map([["outreach_nudge", { why: "4 of the last 50 got a STOP" }]]) });
  const steps = agentFlow({ config, switches });
  assert.equal(steps.find((s) => s.id === "follow-0").status, "stopped");
  assert.equal(steps.find((s) => s.id === "first").status, "on");
  assert.equal(FLOW_STATUS_LABEL.stopped, "Stopped itself");
});

// Matt, 2026-10-21: no waves — everyone who buys there, at once, then a
// morning catch-up for anyone new.
test("the deal chart: promoted → the deal to everyone who buys there → reply → the one follow-up → the catch-up → walkthrough", () => {
  const { investors } = flow({ settings: { dispoAutopilot: { autoBlastOnPromote: true } }, raw: LIVE, samples: ["Hey Alex, got 1 Elm St under contract."] });
  assert.deepEqual(investors.deal.map((s) => s.id), ["promoted", "wait-promote", "deal-sent", "reply", "wait-follow", "follow", "catch-up", "walkthrough"]);
  const sent = investors.deal.find((s) => s.id === "deal-sent");
  assert.equal(sent.status, "on");
  assert.deepEqual(sent.texts, ["Hey Alex, got 1 Elm St under contract."]);
  assert.match(sent.detail, /^The built-in wording, to every buyer who bought in the city or told us they buy in its city, ZIP or region, any tier/);
  assert.doesNotMatch(sent.detail, /VIP|match \d|up to \d/);
  const own = flow({ settings: { dispoAutopilot: { dealTexts: ["Hi {first}, {place}. {numbers}."] } }, raw: LIVE }).investors.deal;
  assert.match(own.find((s) => s.id === "deal-sent").detail, /^Your wording/);
  assert.equal(investors.deal.find((s) => s.id === "catch-up").texts, undefined, "the catch-up says it's the same text, not all three again");
  assert.equal(investors.deal[0].status, "auto", "a trigger runs itself; it doesn't send");
  assert.deepEqual(investors.between.map((s) => s.id), ["pulse"]);
  assert.match(investors.note, /At most 1 text a week/);
  assert.match(investors.note, /A deal text goes the day it's signed/);
});

test("with blast-on-promote off, the catch-up reads off and nothing waits ten minutes", () => {
  const { investors } = flow({ raw: LIVE });
  assert.ok(!investors.deal.some((s) => s.id === "wait-promote"));
  assert.equal(investors.deal.find((s) => s.id === "catch-up").status, "off");
  assert.match(investors.deal[0].detail, /you pick the buyers/);
});

test("an old maxWaves draws nothing extra; deals blasted by GHL say so", () => {
  const old = flow({ settings: { dispoAutopilot: { autoBlastOnPromote: true, maxWaves: 3 } }, raw: LIVE }).investors.deal;
  assert.ok(!old.some((s) => /^wave-/.test(s.id)));
  const ghl = flow({ settings: { dispoAutopilot: { sendWith: "ghl" } }, raw: LIVE }).investors.deal;
  assert.equal(ghl.find((s) => s.id === "deal-sent").status, "ghl");
});

test("the agent chart: first text → day 2 follow-up → check in every 14 days, with no email step (emails retired 2026-11-30)", () => {
  const settings = { outreachAutopilot: { enabled: true, introEmail: { enabled: true }, checkInEmail: { enabled: true } } };
  const { agents } = flow({ settings, raw: LIVE });
  assert.deepEqual(agents.map((s) => s.id), ["found", "first", "wait-0", "follow-0", "repeat", "reply", "checkin"], "a saved email switch draws nothing");
  assert.equal(agents.find((s) => s.id === "wait-0").title, "Wait until day 2");
  // Both were called "check in every N days" and read as one step drawn twice.
  assert.equal(agents.find((s) => s.id === "repeat").title, "If they never reply: check in every 14 days");
  assert.match(agents.find((s) => s.id === "checkin").title, /^If they have replied before: check in every \d+ days$/);
  assert.match(agents.find((s) => s.id === "repeat").detail, /day 58/);
  assert.deepEqual(agents.find((s) => s.id === "repeat").texts, DEFAULT_CHECK_IN_TEXTS);
  assert.ok(!agents.some((s) => s.type === "email"), "no email anywhere on the agent chart");
});
