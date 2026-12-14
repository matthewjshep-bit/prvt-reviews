import React from "react";
import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SellerBoard, dayToSave } from "../InterestedSellers.jsx";
import { OwnersAnsweredStrip, saidLabel } from "../OwnersAnswered.jsx";

const lead = (over) => ({ contactId: "c1", name: "Robin Sample", street: "4 Fern Way", at: new Date().toISOString(), replies: 1, read: "price", stage: "new", price: null, followUpOn: null, note: "", ...over });

test("the board shows who needs a number, the house, what they said and what Matt gave", () => {
  const html = renderToStaticMarkup(<SellerBoard today="2026-12-14" leads={[
    lead(), lead({ contactId: "c2", name: "", street: "9 Oak Pl", stage: "offered", price: 1250000, followUpOn: "2026-12-14", note: "wants 30 days" }),
  ]} />);
  for (const s of ["Interested sellers · 2", "Needs your number · 1", "Number given · 1", "Robin Sample", "4 Fern Way", "asked about price", "9 Oak Pl", "$1,250,000", "wants 30 days", "Follow up now"]) expect(html).toContain(s);
  expect(html).not.toContain("Follow up later ·");
});

test("no one interested means no board", () => {
  expect(renderToStaticMarkup(<SellerBoard leads={[]} />)).toBe("");
});

test("the strip says what the others said and lets Matt track one", () => {
  expect(saidLabel({ kind: "wrong" })).toBe("wrong person");
  const owners = [{ contactId: "c3", name: "Lee", street: "1 Elm St", at: new Date().toISOString(), replies: 1, said: { kind: "no" } }];
  expect(renderToStaticMarkup(<OwnersAnsweredStrip owners={owners} onTrack={() => {}} />)).toContain("Track Lee as an interested seller");
  expect(renderToStaticMarkup(<OwnersAnsweredStrip owners={owners} />)).not.toContain("Track Lee");
});

test("a half-typed follow-up day isn't saved", () => {
  expect(["0002-12-18", "0202-12-18", ""].map((v) => dayToSave(v))).toEqual([false, false, false]);
  expect(dayToSave("2026-12-18")).toBe(true);
  expect(dayToSave("", { leaving: true })).toBe(true);
});
