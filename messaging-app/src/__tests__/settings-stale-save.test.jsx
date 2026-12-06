// settings-stale-save.test.jsx — a Settings save made from an old copy can't
// undo what Lots or Gatekeepers saved since (2026-12-05 audit, UX-1). The
// form sends the copy it was built from as `loaded`, cleaned the same way as
// what it saves, so the broker sees only what Matt actually changed
// (ghl-broker/settings-stale-save.test.mjs has the broker's side).
import { test, expect, vi, afterEach } from "vitest";
import { effectiveSettings } from "@shared/offer-calc.js";
import { cleanSettingsForm } from "../SettingsView.jsx";
import { saveSettings } from "../api.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

const loadedCopy = {
  company: { name: "Example Homes LLC" },
  lotFinder: { enabled: true, focus: "both", autoSend: true },
  outreachAutopilot: { enabled: true, dailyCap: 40, opener: { followUps: ["Hi {first}, step one?"] }, pulse: { enabled: true, everyDays: 30 }, gatekeepers: { dailyNew: 5 } },
  dispoAutopilot: { spreadSec: 120, touchBudget: { quietPerWeek: 1 }, pulse: { dailyCap: 10 } },
  __secrets: { rentcastApiKey: { set: true, last4: "1234" } },
};

test("a Settings save tells the broker the copy it was built from, without the secrets list", async () => {
  const bodies = [];
  globalThis.fetch = vi.fn(async (_url, init) => { bodies.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ ok: true, settings: {}, secrets: {} }) }; });
  await saveSettings({ ...loadedCopy, company: { name: "Example Homes Two LLC" } }, { loaded: loadedCopy });
  expect(bodies[0].loaded.lotFinder).toEqual(loadedCopy.lotFinder);
  expect(bodies[0].loaded.__secrets).toBeUndefined();
  expect(bodies[0].settings.__secrets).toBeUndefined();
  expect(bodies[0].settings.company.name).toBe("Example Homes Two LLC");
});

test("a save with no copy sends none, so the broker writes what it was sent", async () => {
  const bodies = [];
  globalThis.fetch = vi.fn(async (_url, init) => { bodies.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ ok: true, settings: {}, secrets: {} }) }; });
  await saveSettings({ company: { name: "Example Homes LLC" } });
  expect("loaded" in bodies[0]).toBe(false);
});

test("an untouched Settings form says nothing changed in Lots, Gatekeepers or the Autopilot sections", () => {
  const form = effectiveSettings(loadedCopy);
  const sent = cleanSettingsForm(form);
  const loaded = cleanSettingsForm(effectiveSettings(loadedCopy));
  for (const k of ["outreachAutopilot", "dispoAutopilot", "lotFinder", "keyHealth"]) expect(JSON.stringify(sent[k])).toBe(JSON.stringify(loaded[k]));
});

test("a changed daily cap is the only thing the agent sweep's section says changed", () => {
  const form = effectiveSettings(loadedCopy);
  const sent = cleanSettingsForm({ ...form, outreachAutopilot: { ...form.outreachAutopilot, dailyCap: "10" } });
  const loaded = cleanSettingsForm(effectiveSettings(loadedCopy));
  expect(sent.outreachAutopilot.dailyCap).toBe(10);
  expect({ ...sent.outreachAutopilot, dailyCap: 40 }).toEqual(loaded.outreachAutopilot);
  expect(sent.lotFinder).toEqual(loaded.lotFinder);
});
