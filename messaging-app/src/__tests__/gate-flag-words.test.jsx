// gate-flag-words.test.jsx — the broker's gate flags keep the words the bot
// learned (ghl-broker/gate-flag-words.test.mjs), page names included, because
// a redraft hands them to the model. On screen they read in today's words.
import { test, expect } from "vitest";
import { heldLine } from "../needs-view.js";

test("a reply held by the write-up gate reads in plain words, with no page that's gone", () => {
  const flag = "the draft asks them to write it up (NWMLS, represent us) at a number you haven't approved — approve it on the offer first (Offers → Hot)";
  for (const reason of [flag, `needs a person: ${flag}`]) {
    const line = heldLine({ reason });
    expect(line).toBe("The bot wrote a reply but didn't send it: it asks them to write up a price you haven't approved yet.");
    expect(line).not.toMatch(/Hot/);
  }
});
