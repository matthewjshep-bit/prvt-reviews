import { expect, it, vi } from "vitest";
vi.mock("react-leaflet", () => { const C = () => null; return { MapContainer: C, TileLayer: C, CircleMarker: C, Tooltip: C }; });
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { directory, selectBuilders } from "../builder-directory.js";
import { SellerDirectory, sellerGroups } from "../LuxuryDirectory.jsx";
import BuilderDirectory from "../BuilderDirectory.jsx";

const investor = { contactId: "A", name: "Example", lux: { fits: true }, pockets: ["east", "north"] };
const projects = ["east", "west", "south"].map((pocketId, i) => ({
  contactId: "A",
  pocketId,
  builderKey: String(i),
  doc: { address: "Site " + i },
}));
const pockets = [
  { id: "east", name: "Island" },
  { id: "west", name: "Island" },
  { id: "south", name: "South" },
];

it("combines same-name search circles and scopes each project to its neighborhood", () => {
  const rows = directory([investor], projects, pockets);
  expect(rows[0].labels).toEqual(["Island", "North", "South"]);
  expect(selectBuilders(rows, "east", "", true)[0].sites.map((s) => s.address)).toEqual(["Site 0", "Site 1"]);
  expect(selectBuilders(rows, "east", "Site 2", true)).toHaveLength(0);
  expect(selectBuilders(rows, "north", "", true)).toHaveLength(0);
  expect(selectBuilders(rows, "north", "", false)[0].sites).toHaveLength(0);
});
it("keeps named research distinct and excludes agents, archived and opted-out contacts", () => {
  for (const overrides of [
    { status: "archived" },
    { relationship: "opted_out" },
    { lux: { agent: "agent" } },
  ]) {
    const rows = directory(
      [{ ...investor, ...overrides }],
      [...projects, { doc: { builder: "Example" } }, { doc: { agent: "Test" } }],
      pockets,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].inv).toBeUndefined();
  }
});
const offers = [
  { id: "1", contactId: "1", contactName: "Lee", address: "Hill", status: "draft" },
  {
    id: "2",
    contactId: "1",
    contactName: "Lee",
    address: "Lake",
    status: "countered",
    cashAmount: 1200000,
    isCurrent: true,
  },
  { id: "3", contactName: "Lee", status: "we_passed" },
  { id: "4", contactName: "Lee", status: "we_passed" },
];
it("groups by seller ID and keeps unknown sellers separate", () => {
  const rows = sellerGroups(offers, "", "");
  expect(rows).toHaveLength(3);
  expect(rows[0].map((o) => o.id)).toEqual(["2", "1"]);
  expect(sellerGroups(offers, "hill", "draft").flat()).toEqual([offers[0]]);
  expect(sellerGroups(offers, "Lake", "draft")).toHaveLength(0);
});
it("shows the seller, price, outcome and unpriced draft without opening a modal", () => {
  const html = renderToStaticMarkup(<SellerDirectory offers={offers} tracker={[]} />);
  for (const s of ["Lee", "$1,200,000", "Countered", "Unpriced"]) expect(html).toContain(s);
  // Sellers whose every offer we passed on are closed out: off the default view.
  expect(html).not.toContain("We passed");
});
it("lists the owners who answered on Sellers, each with a stage dropdown, newest replies first", () => {
  const html = renderToStaticMarkup(
    <SellerDirectory
      offers={offers}
      owners={[{ contactId: "o9", name: "Pat Owner", street: "3 Cedar Ct", at: new Date().toISOString(), replies: 2, said: { kind: "call" } }]}
      tracker={[{ key: "1", stage: "interested", note: "wants spring" }]}
    />,
  );
  expect(html.indexOf("Pat Owner")).toBeLessThan(html.indexOf("Lee"));
  expect(html).toContain("called");
  expect(html).toContain('aria-label="Stage for Pat Owner"');
  expect(html).toContain("Talk to them");
  expect(html).toMatch(/<option value="interested"[^>]*selected="">Interested<\/option>/);
  expect(html).toContain('value="wants spring"');
  expect(html).toMatch(/Open <b>2<\/b>/);
});
it("gives every builder a disposition stage and filters to the ones working with us", () => {
  const html = renderToStaticMarkup(
    <BuilderDirectory investors={[investor]} projects={projects} pockets={pockets} profile={() => null}
      tracker={[{ key: "A", stage: "sent", note: "" }]} />,
  );
  expect(html).toContain('aria-label="Stage for Example"');
  expect(html).toMatch(/<option value="sent"[^>]*selected="">Sent a lot<\/option>/);
  expect(html).toMatch(/Working with us <b>1<\/b>/);
  expect(html).not.toContain("Owners who answered");
});
it("leaves interested sellers to the board above, and offers Track on everyone else who answered", () => {
  const html = renderToStaticMarkup(
    <SellerDirectory
      offers={offers}
      owners={[{ contactId: "o9", name: "Pat Owner", street: "3 Cedar Ct", at: new Date().toISOString() }]}
      onBoard={[{ contactId: "1", stage: "new" }]}
      onTrack={() => {}}
      tracker={[]}
    />,
  );
  expect(html).not.toContain("Lee");
  expect(html).toContain("Everyone else");
  expect(html).toContain('aria-label="Track Pat Owner as an interested seller"');
});
