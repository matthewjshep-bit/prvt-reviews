// luxury-buyers.test.jsx — Luxury opens on Buyers (Matt, 2026-12-01): the
// book narrowed to who builds or buys lots, each with why, their buy box as
// a lot buyer reads it and what they've built; the builders the finder found
// who aren't in the book yet sit under it. Names and streets are made up.
import { test, expect, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BuildersFoundTable, LuxuryBuyBoxCell, builderStatus } from "../LuxuryBuyers.jsx";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

test("a builder's row says why they're on the lot list and the box as a lot buyer reads it", () => {
  const inv = {
    tags: ["investor", "builder", "dispo-source-builder-exits", "lot-pocket-medina"], markets: { types: ["new-construction"] },
    buybox: { lotMin: 9000, priceMin: 1500000, priceMax: 2500000, propertyTypes: ["land"], exclusions: "no busy roads" },
  };
  const html = renderToStaticMarkup(<LuxuryBuyBoxCell inv={inv} />);
  expect(html).toContain("sold a new build in a pocket");
  expect(html).toContain("builds");
  expect(html).toContain("lots 9,000+ sqft · $1.5M–$2.5M · Land · no busy roads");
  expect(html).not.toContain("won&#x27;t take a lot");
});

test("an agent on the whole-book view is marked as not a buyer, with why", () => {
  const html = renderToStaticMarkup(<LuxuryBuyBoxCell inv={{ tags: ["lot-listing-agent", "investor-active"], buybox: { propertyTypes: ["land"] } }} />);
  expect(html).toContain("an agent, not a buyer");
  expect(html).toContain("the listing agent on a new build");
  expect(renderToStaticMarkup(<LuxuryBuyBoxCell inv={{ tags: ["investor", "builder"] }} />)).not.toContain("an agent, not a buyer");
});

test("a buyer nobody has asked yet shows what to ask, and a mobile-only buyer is marked", () => {
  expect(renderToStaticMarkup(<LuxuryBuyBoxCell inv={{ tags: ["investor", "builder"] }} />)).toContain("no buy box yet: what lot, where, what band");
  const html = renderToStaticMarkup(<LuxuryBuyBoxCell inv={{ tags: ["investor", "builder"], buybox: { exclusions: "mobile homes only" } }} />);
  expect(html).toContain("won&#x27;t take a lot");
});

const builders = [
  { builderKey: "1 elm st", pocketId: "medina", status: "imported", contactId: "b1", doc: { address: "1 Elm St, Medina, WA", exitPrice: 3400000, exitDate: "2026-05-02" } },
  { builderKey: "3 fir st", pocketId: "medina", status: "no_phone", doc: { address: "3 Fir St, Medina, WA", exitPrice: 4100000, exitDate: "2026-07-01", lotSqft: 11000, priorLotPrice: 1600000, priorLotDate: "2024-03-01", builderContact: { entity: "Fir Homes LLC", principal: "Sam Example", source: "lni", phone: "" } } },
  { builderKey: "4 ash st", pocketId: "clyde-hill", status: "new", doc: { address: "4 Ash St, Clyde Hill, WA", exitPrice: 3800000, exitDate: "2026-03-01", reach: "agent_retired" } },
];

test("the builders not in the book yet are listed under the table, newest sale first, with where each stands", () => {
  const html = renderToStaticMarkup(<BuildersFoundTable builders={builders} />);
  expect(html).toContain("Builders found in the pockets, not in the book yet (2)");
  expect(html.indexOf("3 Fir St")).toBeLessThan(html.indexOf("4 Ash St"));
  expect(html).not.toContain("1 Elm St");   // imported: in the book, shown there
  expect(html).toContain("Fir Homes LLC");
  expect(html).toContain("Sam Example");
  expect(html).toContain("contractor registry");
  expect(html).toContain("Found the company, no number yet");
  expect(html).toContain("Listing agent retired; builder&#x27;s own number still to find");
  expect(html).toContain("$4.1M");
  expect(html).toContain("$1.6M (2024-03)");
  expect(builderStatus({ status: "imported" })).toBe("In the buyer book");
  expect(builderStatus({ status: "new", doc: {} })).toBe("Looking up the builder");
});

test("with every builder in the book there is nothing to list", () => {
  expect(renderToStaticMarkup(<BuildersFoundTable builders={[builders[0]]} />)).toBe("");
  expect(renderToStaticMarkup(<BuildersFoundTable builders={[]} />)).toBe("");
});

test("the Buyers tab reads the lot finder's builders through the light list, nothing heavier", async () => {
  const urls = [];
  globalThis.fetch = vi.fn(async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ builders: [] }) }; });
  const { getLotBuilders } = await import("../api.js");
  await getLotBuilders({ limit: 2000 });
  expect(urls).toHaveLength(1);
  expect(urls[0]).toMatch(/\/api\/lot-finder\/builders\?.*limit=2000/);
});
