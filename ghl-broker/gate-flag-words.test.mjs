// gate-flag-words.test.mjs — a gate's flag is the model's own correction note,
// and the bot's held, skipped and released reasons are its decisions' record.
//
// A draft a gate held is written once more, and the flags that held it go to
// the model word for word ("YOUR LAST DRAFT OF THIS REPLY WAS HELD: ...",
// conversation-prompt.js; outbound.fix for a machine text). So a flag is part
// of the prompt, and its words stay as the bot learned them. A page renamed
// on screen is renamed there (messaging-app needs-view.js holdWords), never
// in the flag (2026-12-16: "Offers → Hot" became "Offers → Needs you" in the
// flag, and the redraft prompt changed with it).
//
//   node --test gate-flag-words.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { evaluateReplyGates, decideAutoSend, handsOffReason } from "./reply-agent.js";
import { UNDERWRITE_MODES, calculateOffers } from "./shared/offer-calc.js";

// Every gate flag that names a page, byte for byte as the bot has always had it.
const PAGE_FLAGS = [
  "the draft asks them to write it up (NWMLS, represent us) at a number you haven't approved — approve it on the offer first (Offers → Hot)",
];

test("a page renamed on screen changed the words of the write-up gate's note to the model", () => {
  const g = evaluateReplyGates({
    draft: { intent: "realm_yes", confidence: "high", needsHuman: false, humanReason: "",
      reply: "Great, glad that works. If the seller's good at 410k, could you write it up on NWMLS forms for us to sign?" },
    allowedAmounts: [410000], inboundMessage: "still interested?", writeUpOk: false,
  });
  assert.ok(g.flags.includes(PAGE_FLAGS[0]), g.flags.join(" · "));
});

test("no gate flag names a page in words the bot didn't learn", () => {
  const src = fs.readFileSync(new URL("./reply-agent.js", import.meta.url), "utf8");
  const named = [...src.matchAll(/flags\.push\(\s*(["`])((?:(?!\1).)*→(?:(?!\1).)*)\1/g)].map((m) => m[2]);
  assert.deepEqual(named, PAGE_FLAGS);
});

// The words the bot's decisions are recorded in, as on main (2026-12-16: the
// page renames reached them, and the replay of 2,195 real texts read 81 as
// decided differently with nothing decided differently). On screen they read
// in today's page names (messaging-app page-words.js).
const DECISION_WORDS = {
  "reply-agent.js": [
    "an owner's reply waits for you (Autopilot → Lots: the bot drafts, you send)",
    "a homeowner on a luxury lot — the bot is off for owners (Autopilot → Lots); yours to call",
    "Conversation AI is switched off on the Conversation AI page",
  ],
  "agent-pulse.js": ["the agent check-in may send itself (Settings → Agent Outreach)"],
  "buyer-pulse.js": ["the pulse check may send itself (Settings → Dispositions)"],
  "showing-sweep.js": ["walkthrough texts may send themselves (Settings → Dispositions)"],
};

test("renaming pages on screen changed the words the bot's held and skipped replies are recorded in", () => {
  const config = { enabled: true, autoSend: { enabled: true }, parties: { agent: { autoSend: { enabled: true, intents: ["question"] } } } };
  const owner = decideAutoSend({ gate: { ok: true, flags: [] }, party: "agent", intent: "question", config, sendsEnabled: true, lane: "owner", laneBot: "draft" });
  assert.equal(owner.code, "owner_lane");
  assert.equal(owner.reason, DECISION_WORDS["reply-agent.js"][0]);
  assert.equal(handsOffReason({ lotOwner: true, laneBotOff: true }), DECISION_WORDS["reply-agent.js"][1]);
  for (const [file, words] of Object.entries(DECISION_WORDS)) {
    const src = fs.readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    for (const w of words) assert.ok(src.includes(w.replace(/^an owner's reply waits for you /, "")), `${file}: ${w}`);
  }
});

// The counter band's ceiling names the way it priced (shared/auto-accept.js
// basis, modes): the calculator's own names, as main had them. The offer
// form shows its own words for them.
test("renaming the pricing methods on the offer form changed the counter band's record of how it priced", () => {
  assert.deepEqual(UNDERWRITE_MODES.map((m) => [m.key, m.label]), [
    ["backstack", "Back-stack from ARV"], ["lowball", "90% ARV − 2× rehab"], ["mao", "MAO · ARV less rehab"], ["blended", "Blended"],
  ]);
  const calc = calculateOffers({ arv: 600000, repairs: 80000, askingPrice: 500000 });
  const labels = (calc.offers?.cash?.components || []).map((c) => c.label);
  for (const l of labels) assert.ok(["Back-stack from ARV", "90% ARV − 2× rehab", "MAO · ARV less rehab", "Blended"].includes(l) || !UNDERWRITE_MODES.some((m) => m.label === l), l);
});
