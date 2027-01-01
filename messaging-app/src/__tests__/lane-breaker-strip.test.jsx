import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import LaneBreakerStrip, { StoppedLane, tripLine, clearedLine } from "../LaneBreakerStrip.jsx";
import { LaneBreakerCard } from "../ConversationPlaybooks.jsx";

// 2026-11-23 audit (AH-4): a lane whose texts get carrier-blocked or STOPped
// stops itself; Automation says which and Matt lets it go again there.
test("a stopped lane reads as which lane, why in counts, and how many texts went back to drafts", () => {
  expect(tripLine({ label: "lot owner first texts", why: "4 of the first 8 lot owner first texts today were blocked by the carrier (30007)", held: 212 }))
    .toBe("Lot owner first texts stopped: 4 of the first 8 lot owner first texts today were blocked by the carrier (30007). 212 queued texts went back to drafts.");
  expect(tripLine({ label: "agent nudges", why: "", held: 1 })).toBe("Agent nudges stopped. 1 queued text went back to drafts.");
  expect(tripLine({ label: "agent nudges", held: 0 })).toBe("Agent nudges stopped.");
  // Named by kind, so a trip saved under an older name reads in today's words.
  expect(tripLine({ kind: "outreach_nudge", label: "agent nudges", why: "4 of the last 50 agent nudges got a STOP back", rule: "rolling_stops", counts: { rolling: { stops: 4, stopSent: 50 } } }))
    .toBe("Follow-ups to new agents stopped: 4 of the last 50 got a STOP back.");
});

test("after a click, the strip says how many texts are scheduled again and how many stay drafts", () => {
  expect(clearedLine({ released: 5, rescheduled: 4 })).toBe("4 texts are back on the schedule; 1 text stays a draft until you send it.");
  expect(clearedLine({ released: 1, rescheduled: 0 })).toBe("1 text stays a draft until you send it.");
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
  expect(heldLine(tripped[0])).toBe("12 lot owner first texts held: sounds automated: a greeting with no name.");
  // Once the lane is let go, the nudges it left behind are a line of their own, with how many are old.
  const cleared = heldLines(held, { tripped: [] });
  expect(heldLine(cleared[0])).toBe("40 agent nudges held: agent nudges stopped themselves. 31 are over 4 days old.");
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

// Owner outreach is paused on Matt's word (lotFinder.focus), so nothing on
// Automation offers to start it again.
test("a stopped homeowner lane has no button while their texts are paused", () => {
  const trip = { kind: "lot_owner_open", why: "4 blocked", at: new Date().toISOString() };
  const paused = renderToStaticMarkup(<StoppedLane trip={trip} ownersPaused onClear={() => {}} />);
  expect(paused).not.toContain("<button");
  expect(paused).toContain("Texts to homeowners are paused, so this stays stopped.");
  expect(renderToStaticMarkup(<StoppedLane trip={trip} onClear={() => {}} />)).toContain("Let it send again");
  expect(renderToStaticMarkup(<StoppedLane trip={{ kind: "outreach_nudge" }} ownersPaused onClear={() => {}} />)).toContain("Let it send again");
});

// 2026-12-31: Matt didn't know what a stopped lane was asking of him. With
// the switch on (it ships off), a lane that stopped on STOPs starts again by
// itself after three days, and the strip says which ones will and which won't.
test("a stopped lane that will start again by itself says the day, and one that won't says why it waits for Matt", () => {
  const goes = renderToStaticMarkup(<StoppedLane trip={{ kind: "outreach_nudge", rule: "rolling_stops", why: "4 of the last 50 got a STOP back", at: "2026-11-24T18:00:00.000Z", resumesAt: "2026-11-27T18:00:00.000Z", stays: "" }} onClear={() => {}} />);
  expect(goes).toContain("Starts again by itself on Fri, Nov 27.");
  expect(goes).toContain("Let it send again");
  const waits = renderToStaticMarkup(<StoppedLane trip={{ kind: "outreach_nudge", rule: "rolling_stops", why: "4 of the last 50 got a STOP back", at: "2026-11-24T18:00:00.000Z", resumesAt: null, stays: "it stopped again within two weeks of being let back on, so the text or who gets it needs a look" }} onClear={() => {}} />);
  expect(waits).toContain("Waits for you: it stopped again within two weeks of being let back on, so the text or who gets it needs a look.");
  expect(waits).not.toContain("Starts again by itself");
  // The switch off: neither is said, as before.
  const plain = renderToStaticMarkup(<StoppedLane trip={{ kind: "outreach_nudge", why: "4 of the last 50 got a STOP back", at: "2026-11-24T18:00:00.000Z" }} onClear={() => {}} />);
  expect(plain).not.toContain("Starts again by itself");
  expect(plain).not.toContain("Waits for you");
});

test("the settings card offers starting again by itself, off until Matt ticks it, and hides it while the breaker is off", () => {
  const off = renderToStaticMarkup(<LaneBreakerCard config={{ laneBreaker: { enabled: true } }} patch={() => {}} />);
  expect(off).toContain("Start again by itself after three days");
  expect(off.match(/checked=""/g)).toHaveLength(1);
  const on = renderToStaticMarkup(<LaneBreakerCard config={{ laneBreaker: { enabled: true, selfResume: true } }} patch={() => {}} />);
  expect(on.match(/checked=""/g)).toHaveLength(2);
  const none = renderToStaticMarkup(<LaneBreakerCard config={{ laneBreaker: { enabled: false, selfResume: true } }} patch={() => {}} />);
  expect(none).not.toContain("Start again by itself after three days");
});
