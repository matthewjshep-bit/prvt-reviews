import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import LuxuryLotToggle, { luxuryToggle } from "../LuxuryLotToggle.jsx";
import { OfferPanelBody } from "../OfferPanel.jsx";

// 2972 72nd Ave SE (2026-12-08): a teardown with a $2.4M counter sat in the
// agent book. The companion had no way to put it in the luxury lane; only the
// full editor's step 2 and the Deals modal did.
const offer = (over = {}) => ({ id: "o1", contactId: "c1", address: "1 Test St, Mercer Island, WA", status: "countered", counter: { amount: 2400000 }, ...over });

test("an offer can be put in the luxury lane from the companion's offer tab", () => {
  const html = renderToStaticMarkup(<OfferPanelBody offer={offer()} item={{ offerId: "o1" }} onRequote={() => ({})} />);
  expect(html).toContain("Luxury lot");
  expect(html).toMatch(/aria-pressed="false"/);
});

test("a luxury lot says so, and the same button takes it back out", () => {
  const html = renderToStaticMarkup(<LuxuryLotToggle offer={offer({ asset: { type: "sfr", lane: "luxury", by: "you" } })} />);
  expect(html).toMatch(/aria-pressed="true"/);
  expect(luxuryToggle(offer({ asset: { type: "sfr", lane: "luxury", by: "you" } }))).toEqual({ on: true, next: { type: "sfr", land: "", lane: "" } });
});

test("a house with no kind yet, or Zillow's single family, goes in as a single-family luxury lot", () => {
  expect(luxuryToggle(offer())).toEqual({ on: false, next: { type: "sfr", land: "", lane: "luxury" } });
  expect(luxuryToggle(offer({ asset: { type: "sfr", by: "underwrite" } }))).toEqual({ on: false, next: { type: "sfr", land: "", lane: "luxury" } });
});

test("land, mobile homes, multi-family and commercial never show it: the lane is only for a house", () => {
  for (const type of ["land", "manufactured", "multi_family", "commercial"]) {
    expect(luxuryToggle(offer({ asset: { type, by: "you" } }))).toBe(null);
    expect(renderToStaticMarkup(<LuxuryLotToggle offer={offer({ asset: { type, by: "you" } })} />)).toBe("");
  }
});
