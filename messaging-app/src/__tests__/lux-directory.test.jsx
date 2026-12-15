import { expect, it, vi } from "vitest";
vi.mock("react-leaflet", () => { const C = () => null; return { MapContainer: C, TileLayer: C, CircleMarker: C, Tooltip: C }; });
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { directory, selectBuilders } from "../builder-directory.js";
import { SellerList, dayToSave } from "../LuxuryDirectory.jsx";
import { AddSellerForm, addedLine } from "../AddSeller.jsx";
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
const lead = (over) => ({ contactId: "c1", name: "Robin Sample", street: "4 Fern Way", at: new Date().toISOString(), replies: 1, read: "price", stage: "new", price: null, followUpOn: null, note: "", ...over });

it("lists every seller once, grouped by stage, with the column names said once", () => {
  const html = renderToStaticMarkup(<SellerList today="2026-12-14" leads={[
    lead(), lead({ contactId: "c2", name: "", street: "9 Oak Pl", stage: "offered", price: 1250000, priceAt: "2026-12-03T18:00:00Z", followUpOn: "2026-12-14", note: "wants 30 days" }),
  ]} />);
  for (const s of ["Needs our offer <b>1</b>", "Offer out <b>1</b>", "Robin Sample", "4 Fern Way", "asked about price", "9 Oak Pl", "$1,250,000", "Dec 3", "wants 30 days", "Follow up now"]) expect(html).toContain(s);
  expect(html.match(/>Our offer</g)).toHaveLength(1);
  expect(html).not.toContain("Follow up later <b>");
});

it("ties our offer to the seller: the written one opens from their row, and anyone without one can be written one", () => {
  const html = renderToStaticMarkup(<SellerList leads={[lead(), lead({ contactId: "c2", name: "Lee Sample" }), lead({ contactId: "c3", name: "Jo Sample" })]} offers={[
    { id: "o2", contactId: "c2", status: "sent", cashAmount: 2100000, statusAt: "2026-12-08" },
    { id: "o3", contactId: "c3", status: "draft" },
    { id: "o4", contactId: "c4", contactName: "Sam Sample", address: "9 Fir Ln, Medina, WA", status: "sent", cashAmount: 2400000, statusAt: "2026-12-09T20:00:00Z" },
  ]} />);
  for (const s of ["Write offer", "Open offer · Sent", "Finish draft offer", "Sam Sample", "9 Fir Ln", "$2,400,000", "Dec 9"]) expect(html).toContain(s);
  expect(html).toContain("Offer out <b>1</b>");
});

it("an owner who answered without interest is folded away, with Track to bring them up", () => {
  const owners = [{ contactId: "c3", name: "Lee", street: "1 Elm St", at: new Date().toISOString(), replies: 1, said: { kind: "no" } }];
  const html = renderToStaticMarkup(<SellerList owners={owners} onTrack={() => {}} />);
  expect(html).toContain("Track Lee as a seller");
  expect(html).toContain("said no");
  expect(html).toContain("No sellers yet");
  expect(renderToStaticMarkup(<SellerList owners={owners} />)).not.toContain("Track Lee");
});

it("a half-typed follow-up day isn't saved", () => {
  expect(["0002-12-18", "0202-12-18", ""].map((v) => dayToSave(v))).toEqual([false, false, false]);
  expect(dayToSave("2026-12-18")).toBe(true);
  expect(dayToSave("", { leaving: true })).toBe(true);
});

it("gives every builder a disposition stage and filters to the ones working with us", () => {
  const html = renderToStaticMarkup(
    <BuilderDirectory investors={[investor]} projects={projects} pockets={pockets} profile={() => null}
      tracker={[{ key: "A", stage: "sent", note: "" }]} />,
  );
  expect(html).toContain('aria-label="Stage for Example"');
  expect(html).toMatch(/<option value="sent"[^>]*selected="">Sent a lot<\/option>/);
  expect(html).not.toContain("Not contacted <b>");
  expect(html).not.toContain("Owners who answered");
});
it("shows a stage chip only when a builder is in it, and lists the ones we're working first", () => {
  const two = [investor, { contactId: "B", name: "Second", lux: { fits: true }, pockets: ["east"] }];
  const html = renderToStaticMarkup(
    <BuilderDirectory investors={two} projects={[...projects, { contactId: "B", pocketId: "east", builderKey: "9", doc: { address: "Site 9" } }]}
      pockets={pockets} profile={() => null} tracker={[{ key: "B", stage: "working", note: "" }]} />,
  );
  expect(html).toMatch(/Working with us <b>1<\/b>/);
  expect(html).toMatch(/Not contacted <b>1<\/b>/);
  expect(html).not.toContain("Reach out <b>");
  expect(html.indexOf("Second")).toBeLessThan(html.indexOf("Example"));
});

it("has a way to add a seller by hand, even when the list is empty, and says whose contact a phone matched", () => {
  expect(renderToStaticMarkup(<SellerList onAdded={() => {}} />)).toContain("+ Add seller");
  const form = renderToStaticMarkup(<AddSellerForm />);
  for (const s of ["Name", "Phone", "Property address", "Needs our offer", "Nothing is texted"]) expect(form).toContain(s);
  expect(form).not.toContain("Not a lead");
  expect(addedLine({ name: "Lee Sample", matched: true })).toContain("already in GHL as Lee Sample");
  expect(addedLine({}, "4 Fern Way, Medina, WA")).toBe("4 Fern Way is on the list.");
});
