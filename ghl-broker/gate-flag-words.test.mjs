// gate-flag-words.test.mjs — a gate's flag is the model's own correction note.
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
import { evaluateReplyGates } from "./reply-agent.js";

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
