// lot-finder-save.test.jsx — the Lot finder page saves only what changed on
// it (2026-12-16). It used to send the whole object it had loaded, so a tab
// opened before the 12-10 pause and saved to fix one neighborhood wrote
// `focus: "both"` and `autoSend: true` back, and homeowners were texted again.
import { test, expect } from "vitest";
import { normalizeLotFinder } from "@shared/lot-finder.js";
import { lotFinderChanges } from "../LotsTab.jsx";

// What an old tab holds: owners on, texts sending themselves.
const old = normalizeLotFinder({ enabled: true, focus: "both", autoSend: true, dryRun: false, dailyNew: 10,
  pockets: [{ id: "hillcrest", name: "Hillcrest", lat: 47.1, lng: -122.1 }, { id: "lakeside", name: "Lakeside", lat: 47.2, lng: -122.2 }] });

test("a pocket saved from an old Lots tab does not turn owner texts back on", () => {
  const edited = { ...old, pockets: old.pockets.map((p) => (p.id === "lakeside" ? { ...p, bandLo: 2000000 } : p)) };
  const patch = lotFinderChanges(old, edited);
  expect(Object.keys(patch)).toEqual(["pockets"]);
  // A list is replaced whole on the broker, so every neighborhood goes.
  expect(patch.pockets.map((p) => p.id)).toEqual(["hillcrest", "lakeside"]);
  expect(patch.pockets[1].bandLo).toBe(2000000);
});

test("Save never carries whether owners are texted, even if the page's copy of it changed", () => {
  expect(lotFinderChanges({ ...old, focus: "builders" }, { ...old, focus: "both", dailyNew: 5 })).toEqual({ dailyNew: 5 });
});

test("a Lot finder page nobody touched has nothing to save", () => {
  expect(lotFinderChanges(old, structuredClone(old))).toEqual({});
});
