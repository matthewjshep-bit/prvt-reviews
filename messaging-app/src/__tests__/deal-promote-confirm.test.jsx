import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DealModal from "../DealModal.jsx";
import { promoteTexts, promoteWarnings } from "../deal-words.js";
import { dealHref } from "../links.js";

// 2026-11-23 audit (D5): promote opens the new deal to confirm its fee, dates
// and kind, and shows what promote warned about. Names are invented.
const offer = (over = {}) => ({
  id: "o-new", address: "12 Alder Ln, Kent, WA 98030", contactId: "a1", contactName: "Test Agent",
  asset: { type: "sfr" },
  warnings: ["comps are thin", "buyer ceiling: contract + fee is $430,000, $20,000 over the 70% line ($410,000)"],
  deal: {
    stage: "under_contract", createdAt: "2026-11-23T18:00:00.000Z", contractPrice: 400000, assignmentFee: 30000,
    assignmentFeeSource: "setting", inspectionDate: "2026-12-03", closingDate: "2026-12-20",
    datesFrom: { inspection: "terms", closing: "terms" }, investors: [], feedback: [], stageHistory: [],
  },
  ...over,
});
const render = (o, confirmNew) => renderToStaticMarkup(
  <DealModal offer={o} settings={{}} confirmNew={confirmNew} onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);

test("a deal promote just made opens to confirm its fee, dates and kind, with the promote warnings", () => {
  const html = render(offer(), { id: "o-new", warnings: ["buyer ceiling: contract + fee is $430,000 over the line", "before signing, not checked: the roof"] });
  expect(html).toContain("Check the new deal");
  expect(html).toContain("Most a flipper would pay: contract + fee is $430,000 over the line");
  expect(html).toContain("Our fee is the usual one from Settings.");
  // Amber: the fee and both dates are guesses. The contract price is not.
  expect(html.match(/border-amber-400/g)).toHaveLength(3);
  expect(html).toContain("Inspection end from our standard terms.");
  expect(html).toContain("1 thing wasn&#x27;t checked before signing");
  expect(html).toContain("The roof");
  // It opens on Closing, where the fee and dates are typed.
  expect(html).toMatch(/aria-selected="true"[^>]*>Closing/);
});

test("without the promote's own list, the card shows the deal's promote warnings and not the offer's calc ones", () => {
  const html = render(offer(), { id: "o-new", warnings: [] });
  expect(html).toContain("Most a flipper would pay: contract + fee is $430,000");
  expect(html).not.toContain("comps are thin");
});

test("the unchecked things are a list to open, and a new deal nobody described asks its kind and how buyers get in", () => {
  expect(promoteWarnings(["before signing, not checked: the roof (nobody looked — ask the agent); a land lease"]))
    .toEqual([{ text: "2 things weren't checked before signing", items: ["The roof (nobody looked: ask the agent)", "A land lease"] }]);
  const html = render(offer({ asset: null }), { id: "o-new", warnings: [] });
  expect(html.match(/aria-label="Property type"/g)).toHaveLength(1);
  expect(html).toContain("Does anyone live there?");
  expect(html.indexOf("Does anyone live there?")).toBeLessThan(html.indexOf(">People<"));
});

test("opening a deal from the list doesn't ask to confirm it", () => {
  const html = render(offer(), null);
  expect(html).not.toContain("Check the new deal");
  // A deal still being shopped opens on its buyers.
  expect(html).toMatch(/aria-selected="true"[^>]*>Buyers/);
});

test("outside the Offers app a promote still lands on the deal itself", () => {
  expect(dealHref({ id: "o-new" }, { fresh: true }, "?location_id=L1&deal_id=old")).toBe("/deals?location_id=L1&deal_id=o-new&confirm=1");
  expect(dealHref("o-2", {}, "?location_id=L1")).toBe("/deals?location_id=L1&deal_id=o-2");
  expect(dealHref(null, {}, "")).toBe("/deals");
});

// 2026-12-16 audit (DEAL-5): promote texts buyers about ten minutes later,
// and the screen never said so. The line reads what was really queued.
const blast = (id, over = {}) => ({ id, status: "scheduled", sendAt: "2026-12-16T22:10:00.000Z", outbound: { kind: "blast_open", offerId: "o-new" }, ...over });
const NOW = Date.parse("2026-12-16T22:00:00.000Z");

test("a deal that will text buyers says how many and from when, off what was queued", () => {
  const r = promoteTexts({ offerId: "o-new", on: true, now: NOW, drafts: [blast("1"), blast("2", { sendAt: "2026-12-16T22:14:00.000Z" }),
    blast("3", { outbound: { kind: "blast_open", offerId: "another" } }), blast("4", { status: "draft", sendAt: null })] });
  expect(r.text).toMatch(/^2 texts go out to buyers from \S+m; 1 waits as a draft for your Send\.$/);
  expect(r.going).toBe(true);
});

test("a deal whose buyer texts are only drafts doesn't say they go out", () => {
  const r = promoteTexts({ offerId: "o-new", on: true, now: NOW, drafts: [blast("1", { status: "draft", sendAt: null })] });
  expect(r).toEqual({ text: "1 waits as a draft for your Send.", going: false });
});

test("with the setting off, held, or nobody who fits, no text is promised", () => {
  expect(promoteTexts({ offerId: "o-new", on: false }).text).toContain("No texts go out on their own");
  expect(promoteTexts({ offerId: "o-new", on: true, stopped: true, drafts: [blast("1")] })).toEqual({ text: "Texts are held. None go to buyers until you press Resume texts.", going: false });
  expect(promoteTexts({ offerId: "o-new", on: true, drafts: [], done: true })).toMatchObject({ going: false });
  expect(promoteTexts({ offerId: "o-new", on: true, drafts: [], done: true, luxury: true }).text).toContain("you call the buyers on a luxury lot");
  // Still looking: it could be going, so the hold button stays.
  expect(promoteTexts({ offerId: "o-new", on: true, drafts: [] }).going).toBe(true);
});

test("a new deal with buyer texts on offers to hold them; with the setting off there is nothing to hold", () => {
  const on = renderToStaticMarkup(<DealModal offer={offer()} settings={{ dispoAutopilot: { autoBlastOnPromote: true } }} confirmNew={{ id: "o-new", warnings: [] }} onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);
  expect(on).toContain("Check these before buyers are texted");
  expect(on).toContain("Hold the texts");
  expect(render(offer(), { id: "o-new", warnings: [] })).not.toContain("Hold the texts");
});
