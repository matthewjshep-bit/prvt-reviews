// who-priced.test.jsx — the offer says who put the number on it (2026-12-16,
// review W2). With automatic pricing off, the app only finds the house: the
// agent, the address and what they said, "ready for your comps". A person
// prices it. The pane and the offer window called that house "priced
// automatically, held for you" with "Mode dry run", which reads as the app's
// price. Only a run that priced the house says it was priced automatically.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OfferPanelBody } from "../OfferPanel.jsx";
import { AiProvenance, pricedBy } from "../OfferDetailModal.jsx";
import { PRICE_IT_HOLD } from "@shared/offer-status.js";

const found = { jobId: "j1", address: "12 Elm St, Kent, WA", addressSource: "conversation", confidence: "high", mode: "comps", dryRun: true,
  draftOnly: true, skeleton: true, held: [PRICE_IT_HOLD], compsUsedCount: 0, photosAnalyzed: 0 };
const handPriced = (over = {}) => ({ id: "o1", contactId: "c1", address: "12 Elm St, Kent, WA", status: "new", cashAmount: 280000, arv: 450000, repairs: 60000,
  createdAt: "2026-12-15T18:00:00Z", autoUnderwrite: { ...found, publishedAt: "2026-12-15T19:00:00Z" },
  approved: { amount: 280000, at: "2026-12-15T19:00:00Z", by: "publish" }, ...over });
const appPriced = (over = {}) => ({ id: "o2", contactId: "c1", address: "14 Oak St, Kent, WA", status: "new", cashAmount: 300000, arv: 480000, repairs: 50000,
  createdAt: "2026-12-15T18:00:00Z", autoUnderwrite: { jobId: "j2", address: "14 Oak St, Kent, WA", mode: "comps", compsUsedCount: 4, photosAnalyzed: 12, held: [] }, ...over });

test("a house a person priced is not called priced automatically in the pane", () => {
  const html = renderToStaticMarkup(<OfferPanelBody offer={handPriced()} item={{ offerId: "o1" }} />);
  expect(html.toLowerCase()).not.toContain("priced automatically");
  expect(html).toContain("priced by hand");
});

test("a house a person priced is not called priced automatically in the offer window, and no dry run shows", () => {
  const html = renderToStaticMarkup(<AiProvenance offer={handPriced()} />);
  expect(html.toLowerCase()).not.toContain("priced automatically");
  expect(html.toLowerCase()).not.toContain("dry run");
  expect(html).toContain("priced by hand");
  // Nothing was looked up for it: no comps or photo rows that read as a run.
  expect(html).not.toContain("Comps used");
  expect(html).not.toContain("Photos scanned");
  // The hold it came in on is done with once a person priced it.
  expect(html).not.toContain(PRICE_IT_HOLD);
});

test("a house the app found and nobody priced yet says so", () => {
  const o = handPriced({ status: "draft", cashAmount: null, approved: null, autoUnderwrite: found });
  expect(pricedBy(o)).toBe("nobody");
  const html = renderToStaticMarkup(<AiProvenance offer={o} />);
  expect(html.toLowerCase()).not.toContain("priced automatically");
  expect(html).toContain("not priced yet");
});

test("a house the app priced still says it was priced automatically", () => {
  expect(pricedBy(appPriced())).toBe("app");
  expect(pricedBy(handPriced())).toBe("person");
  const pane = renderToStaticMarkup(<OfferPanelBody offer={appPriced()} item={{ offerId: "o2" }} />);
  expect(pane).toContain("How it was priced automatically");
  const card = renderToStaticMarkup(<AiProvenance offer={appPriced({ autoUnderwrite: { ...appPriced().autoUnderwrite, dryRun: true } })} />);
  expect(card).toContain("Priced automatically");
  expect(card).toContain("Comps used");
  // A test run in plain words, not "Mode dry run".
  expect(card.toLowerCase()).not.toContain("dry run");
  expect(card).toContain("Test run");
});
