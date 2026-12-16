import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import LaneBreakerStrip, { tripLine, clearedLine } from "../LaneBreakerStrip.jsx";
import { LaneBreakerCard } from "../ConversationPlaybooks.jsx";

// 2026-11-23 audit (AH-4): a lane whose texts get carrier-blocked or STOPped
// stops itself; the Offers page says which and Matt lets it go again.
test("a stopped lane reads as which lane, why in counts, and how many texts went back to drafts", () => {
  expect(tripLine({ label: "lot owner first texts", why: "4 of the first 8 lot owner first texts today were blocked by the carrier (30007)", held: 212 }))
    .toBe("lot owner first texts stopped: 4 of the first 8 lot owner first texts today were blocked by the carrier (30007). 212 queued texts went back to drafts.");
  expect(tripLine({ label: "agent nudges", why: "", held: 1 })).toBe("agent nudges stopped. 1 queued text went back to drafts.");
  expect(tripLine({ label: "agent nudges", held: 0 })).toBe("agent nudges stopped.");
});

test("after a click, the strip says how many texts went back on the clock and how many wait for Send", () => {
  expect(clearedLine({ released: 5, rescheduled: 4 })).toBe("4 texts are back on the clock; 1 text waits for your Send in the offer pane or the Companion window.");
  expect(clearedLine({ released: 1, rescheduled: 0 })).toBe("1 text waits for your Send in the offer pane or the Companion window.");
  expect(clearedLine({ released: 0, rescheduled: 0 })).toBe("Cleared.");
});

test("the strip shows nothing until the broker says a lane is stopped", () => {
  expect(renderToStaticMarkup(<LaneBreakerStrip />)).toBe("");
});

test("the settings card says the breaker is on and only ever stops sends", () => {
  const html = renderToStaticMarkup(<LaneBreakerCard config={{ laneBreaker: { enabled: true } }} patch={() => {}} />);
  expect(html).toContain("Stop texts that get blocked");
  expect(html).toContain("never sends");
  expect(html).toMatch(/checked=""/);
});

// 2026-12-10 audit UX10-F2 and ARC-04: 48 lot owner first texts sat held for
// one reason with nothing on the page saying so, and a nine-day-old trip held
// 458 nudges, most too old to go back on the clock when it's cleared.
const held = { replies: 3, machine: 61, groups: [
  { kind: "outreach_nudge", label: "agent nudges", reason: "the lane breaker stopped agent nudges", n: 40, stale: 31, lane: true },
  { kind: "lot_owner_open", label: "lot owner first texts", reason: "reads like a machine: a greeting with no name", n: 12, stale: 0, lane: false },
  { kind: "pass_note", label: "pass note", reason: "you replied to them 24 minutes ago", n: 9, stale: 0, lane: false },
] };

test("ten machine texts held for one reason are one line; a stopped lane's own hold stays on its lane's line", async () => {
  const { heldLines, heldLine } = await import("@shared/lane-breaker.js");
  const { HeldLines } = await import("../LaneBreakerStrip.jsx");
  const tripped = heldLines(held, { tripped: ["outreach_nudge"] });
  expect(tripped.map((g) => g.kind)).toEqual(["lot_owner_open"]);
  expect(heldLine(tripped[0])).toBe("12 lot owner first texts held: reads like a machine: a greeting with no name.");
  // Once the lane is let go, the nudges it left behind are a line of their own, with how many are old.
  const cleared = heldLines(held, { tripped: [] });
  expect(heldLine(cleared[0])).toBe("40 agent nudges held: the lane breaker stopped agent nudges. 31 are over 4 days old.");
  const html = renderToStaticMarkup(<HeldLines groups={tripped} />);
  expect(html).toContain("Held");
  expect(html).not.toContain("button");
});

test("a stopped lane's line says how many of its held texts are too old to go back on the clock", async () => {
  const { laneStaleNote } = await import("../LaneBreakerStrip.jsx");
  expect(laneStaleNote(held, "outreach_nudge")).toBe("31 of the held texts are over 4 days old and stay a draft when you let it go.");
  expect(laneStaleNote(held, "lot_owner_open")).toBe("");
  expect(laneStaleNote(null, "outreach_nudge")).toBe("");
});
