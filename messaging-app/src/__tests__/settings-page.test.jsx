// settings-page.test.jsx — the Settings page folds away most of what it holds
// (2026-12-16). What this pins: a save writes only what was changed on the
// page, so nothing folded, hidden or saved elsewhere moves with it.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { effectiveSettings } from "@shared/offer-calc.js";
import SettingsView, { cleanSettingsForm, settingsToSave, SETTINGS_SECTIONS } from "../SettingsView.jsx";
import { applyEdits, same } from "../settings-changes.js";

// What the broker returns: every key filled, with values that are not the
// defaults, and some this page shows nowhere.
const saved = {
  ...effectiveSettings({
    company: { name: "Example Homes LLC", signer: "Pat Example", brandLinks: [{ label: "Home", url: "https://example.com" }] },
    wholesaleFee: 22000, maoPctOfArv: 68, autoUnderwriteDailyCap: 0, autoUnderwriteMode: "engine", compsSource: "realestateapi", compsCondition: "ai",
    brickedOnDrafts: true, brickedSendsConfident: true, brickedSendPct: 66, brickedSendMinConfidence: 91, brickedRepairsBySize: true,
    pricingV2: { shadow: true, liveA: true, walkaway: true, liveB: "live", gradeBOpenPct: 7, sendFloorPct: 50, passSaysNumber: true, brickedPerDay: 4, overSellerPct: 12 },
    psa: { titleCompany: "Example Title", closingDays: 14 },
    underwriteCalibration: { rehabMult: 1.1 }, replyAgentDailyCap: 44, termClosing: "21 days",
  }),
  focusKinds: ["multi_family"], tierOne: { autoKick: true, autoKickMax: 9, autoUnderwrite: true, underwriteUnlimited: true, followMachineSends: false },
  desk: { ghlCalls: { enabled: true, workflowId: "wf1" }, buyerCalls: true, madeUpKey: 1 }, slack: { enabled: true, channels: { deals: "C0EXAMPLE" } },
  ghlMirror: { enabled: true, acquisitions: { pipelineId: "p1", stages: { "tier-1": "s1" } } }, ghlStages: { enabled: true },
  lineTargets: { offersPerDay: 11 }, underwriteChecks: { enabled: true, site: { busyRoadPct: -8 } },
  lotFinder: { enabled: true, focus: "builders", farms: [{ name: "Example Heights" }] }, keyHealth: { enabled: true },
  outreachAutopilot: { enabled: true, dailyCap: 40, turnkeyShare: 20, pulse: { enabled: true, dailyCap: 0, everyDays: 30 } },
  dispoAutopilot: { spreadSec: 120, touchBudget: { quietPerWeek: 1 }, pulse: { dailyCap: 10 } },
  aKeyThisPageHasNeverHeardOf: { on: true },
  __secrets: { aiApiKey: { set: true, last4: "abcd" } },
};
const edit = (patch) => ({ ...effectiveSettings(saved), ...patch });

test("a save with nothing edited sends back every stored value exactly as it was", () => {
  const sent = settingsToSave({ loaded: saved, form: edit({}), stored: saved });
  expect(sent).toEqual(saved);
  for (const k of ["pricingV2", "tierOne", "brickedOnDrafts", "brickedSendsConfident", "brickedSendPct", "brickedSendMinConfidence", "autoUnderwriteMode",
    "autoUnderwriteDailyCap", "lotFinder", "outreachAutopilot", "dispoAutopilot", "underwriteCalibration", "aKeyThisPageHasNeverHeardOf"]) expect(sent[k]).toEqual(saved[k]);
});

test("changing the company name changes the company name and nothing else", () => {
  const sent = settingsToSave({ loaded: saved, form: edit({ company: { ...saved.company, name: "Example Homes Two LLC" } }), stored: saved });
  expect(sent).toEqual({ ...saved, company: { ...saved.company, name: "Example Homes Two LLC" } });
});

test("a Settings tab left open can't undo what was saved since it loaded", () => {
  const stored = { ...saved, pricingV2: { ...saved.pricingV2, liveA: false, liveB: "off" }, tierOne: { ...saved.tierOne, autoKick: false }, autoPricing: { enabled: false }, autoUnderwriteMode: "skeleton" };
  const sent = settingsToSave({ loaded: { ...saved, autoPricing: { enabled: true } }, form: { ...edit({ holdMonths: "6" }), autoPricing: { enabled: true } }, stored });
  expect(sent).toEqual({ ...stored, holdMonths: 6 });
});

test("one switch in a section leaves the section's other values at what is stored now", () => {
  const stored = { ...saved, tierOne: { ...saved.tierOne, autoKickMax: 3 } };
  const sent = settingsToSave({ loaded: saved, form: edit({ tierOne: { ...saved.tierOne, autoKick: false } }), stored });
  expect(sent.tierOne).toEqual({ ...stored.tierOne, autoKick: false });
  expect(sent.pricingV2).toEqual(stored.pricingV2);
});

test("clearing the houses-a-day box meant no limit; it means the usual 25", () => {
  expect(cleanSettingsForm(edit({ autoUnderwriteDailyCap: "" })).autoUnderwriteDailyCap).toBe(25);
  expect(cleanSettingsForm(edit({ autoUnderwriteDailyCap: "0" })).autoUnderwriteDailyCap).toBe(0);
  expect(cleanSettingsForm(edit({ brickedSendPct: "" })).brickedSendPct).toBe(70);
  expect(cleanSettingsForm(edit({ wholesaleFee: "$30,500" })).wholesaleFee).toBe(30500);
});

test("applyEdits writes lists whole, drops a removed key and leaves key order out of it", () => {
  const loaded = { a: [1, 2], b: { x: 1, y: 2 }, c: 1 };
  expect(applyEdits(loaded, { a: [2], b: { y: 2, x: 1 } }, { a: [9], b: { x: 5, y: 6 }, c: 4, d: 7 })).toEqual({ a: [2], b: { x: 5, y: 6 }, d: 7 });
  expect(same({ a: undefined }, {})).toBe(true);
  expect(same([1, 2], [2, 1])).toBe(false);
});

const page = (settings = saved, search = "") => {
  globalThis.window = { location: { search, pathname: "/" } };
  try { return renderToStaticMarkup(<SettingsView settings={settings} />); } finally { delete globalThis.window; }
};

test("Settings opens with every group closed, one Save, and nothing to save", () => {
  const html = page();
  for (const [title, id] of [["Company", "company"], ["Pricing", "pricing"], ["Contracts", "contracts"], ["Alerts", "alerts"], ["Connections", "connections"], ["Advanced", "advanced"]]) {
    expect(html).toMatch(new RegExp(`<details id="settings-${id}" class[^>]*><summary[^>]*>${title}<`));
  }
  expect(html).not.toMatch(/<details[^>]* open=""/);
  expect(html.match(/>\s*Save<\/button>/g)).toHaveLength(1);
  expect(html).toMatch(/No changes/);
});

test("automatic pricing reads Off until it is saved on, however its old switches are set", () => {
  expect(page()).toMatch(/Automatic pricing: Off/);
  expect(page()).toMatch(/You price every house\./);
  expect(page({ ...saved, autoPricing: { enabled: true } })).toMatch(/Automatic pricing: On/);
});

test("a link to a section opens it, and automatic pricing opens the group around it", () => {
  const open = (section) => [...page(saved, `?view=settings&section=${section}`).matchAll(/<details id="settings-([a-z-]+)"[^>]* open=""/g)].map((m) => m[1]);
  expect(open("connections")).toEqual(["connections"]);
  expect(open("auto-pricing")).toEqual(["advanced", "auto-pricing"]);
  expect(open("no-such-section")).toEqual([]);
  expect(Object.keys(SETTINGS_SECTIONS)).toContain("pricing");
});

test("texting setup is on Automation, not on Settings, and the keys are all under Connections", () => {
  const html = page();
  expect(html).not.toMatch(/Run outreach every day|Most deals in one text/);
  const keys = html.slice(html.indexOf('id="settings-connections"'), html.indexOf('id="settings-advanced"'));
  for (const k of ["Anthropic", "Apify", "RentCast", "RealEstateAPI", "Bricked", "Google Drive", "GitHub"]) expect(keys).toMatch(new RegExp(`>${k}<`));
});

// 2026-12-31: the another-look box only showed once "Older houses too" was ticked, and only worked with it.
test("the another-look box is there whenever Grok offers are on, ticked or not by itself", () => {
  const box = (grokOffers) => page({ ...saved, grokOffers }).match(/<input type="checkbox"[^>]*\/><span><b>Houses we said we were passing on, too\.<\/b>/)?.[0] || "";
  expect(box({ enabled: false })).toBe("");
  expect(box({ enabled: true })).toContain("checkbox");
  expect(box({ enabled: true })).not.toContain("checked");
  expect(box({ enabled: true, anotherLook: true })).toContain('checked=""');
  expect(page({ ...saved, grokOffers: { enabled: true } })).toContain("Works without &quot;Older houses too&quot;.");
});
