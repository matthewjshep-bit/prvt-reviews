import { test, expect } from "vitest";
import { pageWords, modeWords } from "../page-words.js";
import { heldLine, needWhy } from "../needs-view.js";
import { UNDERWRITE_MODES } from "@shared/offer-calc.js";

test("a held reply that names a page by its old name points at the page as it's called now", () => {
  expect(pageWords("an owner's reply waits for you (Autopilot → Lots: the bot drafts, you send)")).toBe("an owner's reply waits for you (Luxury → Lot finder: the bot drafts, you send)");
  expect(pageWords("the pulse check may send itself (Settings → Dispositions)")).toBe("the pulse check may send itself (Automation → Buyer texts)");
  expect(pageWords("approve it on the offer first (Offers → Hot)")).toBe("approve it on the offer first (Offers → Needs you)");
  expect(pageWords(undefined)).toBe("");
  for (const line of [heldLine({ reason: "x (Autopilot → Lots: y)" }), needWhy({ why: "Their text is held for you: approve it on the offer first (Offers → Hot)" })]) {
    expect(line).not.toMatch(/Autopilot|Offers → Hot|Settings → Dispositions/);
  }
});

test("the offer form names the pricing methods in its own words while the calculator keeps its labels", () => {
  expect(UNDERWRITE_MODES.map((m) => m.label)).toEqual(["Back-stack from ARV", "90% ARV − 2× rehab", "MAO · ARV less rehab", "Blended"]);
  expect(UNDERWRITE_MODES.map(modeWords).map((m) => m.label)).toEqual(["Full cost breakdown", "Low opener", "Percent of ARV (standard)", "Average of all three"]);
  expect(modeWords({ label: "engine" }).label).toBe("engine");
});
