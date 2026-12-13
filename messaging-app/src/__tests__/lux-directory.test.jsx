import React from "react";
import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { directory, selectBuilders } from "../builder-directory.js";
import { SellerDirectory, sellerGroups } from "../LuxuryDirectory.jsx";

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
  const html = renderToStaticMarkup(<SellerDirectory offers={offers} />);
  for (const s of ["Lee", "$1,200,000", "Countered", "Unpriced", "We passed"]) expect(html).toContain(s);
});
