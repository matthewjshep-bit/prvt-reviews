// owners-answered.test.jsx — the Luxury page lists the homeowners who answered
// a lot text and have no offer from Matt yet (2026-11-24); a name opens their
// record. Names and streets are made up.
import { test, expect, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OwnersAnsweredStrip, OwnersChip, saidLabel } from "../OwnersAnswered.jsx";
import { ContactDrawerContext } from "../ContactLink.jsx";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

test("owners who answered show as a strip with a count, each opening their record", () => {
  const owners = [
    { contactId: "c-a", name: "Pat Example", street: "9 Lakeview Ln", at: new Date(Date.now() - 2 * 3600000).toISOString(), replies: 2 },
    { contactId: "c-b", name: "", street: "4 Ridge Rd", at: new Date().toISOString(), replies: 1 },
  ];
  const html = renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><OwnersAnsweredStrip owners={owners} /></ContactDrawerContext.Provider>);
  expect(html).toContain("Owners who answered · 2");
  expect(html).toContain("Pat Example");
  expect(html).toContain("9 Lakeview Ln");
  expect(html).toContain("2h ago · 2 texts");
  expect(html).toContain("4 Ridge Rd");
  expect(html).toContain('title="Open their record"');
});

// Audit 2026-12-10 (UX10-F4): every chip read name, street, age, so a "no"
// looked the same as "what's your number?".
test("an owner's chip says what they said when the record already knows it", () => {
  const at = new Date().toISOString();
  const owners = [
    { contactId: "c-no", name: "Pat Example", street: "9 Lakeview Ln", at, replies: 1, said: { kind: "no" } },
    { contactId: "c-num", name: "Sam Sample", street: "4 Ridge Rd", at, replies: 1, said: { kind: "number", amount: 2400000 } },
    { contactId: "c-num0", name: "Lee Holder", street: "2 Summit Dr", at, replies: 1, said: { kind: "number", amount: 0 } },
    { contactId: "c-call", name: "Jo Test", street: "8 Cedar Ct", at, replies: 1, said: { kind: "call" } },
    { contactId: "c-quiet", name: "Al Blank", street: "1 Birch Ln", at, replies: 1, said: null },
  ];
  expect(owners.map((o) => saidLabel(o.said))).toEqual(["said no", "named $2.4M", "named a number", "called", ""]);
  const html = renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><OwnersAnsweredStrip owners={owners} /></ContactDrawerContext.Provider>);
  for (const s of ["said no", "named $2.4M", "named a number", "called"]) expect(html).toContain(s);
});

// The route stops at 50 and the rest fell off with no word.
test("past the 50 it shows, the strip says how many more answered", () => {
  const owners = [{ contactId: "c-a", name: "Pat Example", street: "9 Lakeview Ln", at: new Date().toISOString(), replies: 1 }];
  const html = renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><OwnersAnsweredStrip owners={owners} more={12} /></ContactDrawerContext.Provider>);
  expect(html).toContain("Owners who answered · 13");
  expect(html).toContain("up to 12 more answered earlier");
  expect(renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><OwnersAnsweredStrip owners={owners} /></ContactDrawerContext.Provider>)).not.toContain("more answered");
});

test("the Luxury pill carries how many owners answered, and nothing when no one did", () => {
  const html = renderToStaticMarkup(<OwnersChip count={48} onClick={() => {}} />);
  expect(html).toContain("48");
  expect(html).toContain('aria-label="Owners who answered: 48"');
  expect(renderToStaticMarkup(<OwnersChip count={0} onClick={() => {}} />)).toBe("");
});

test("no one waiting shows nothing", () => {
  expect(renderToStaticMarkup(<OwnersAnsweredStrip owners={[]} />)).toBe("");
});

test("the strip asks for the cheap answered list, nothing heavier", async () => {
  const urls = [];
  globalThis.fetch = vi.fn(async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ owners: [] }) }; });
  const { getAnsweredLotOwners } = await import("../api.js");
  await getAnsweredLotOwners();
  expect(urls).toHaveLength(1);
  expect(urls[0]).toMatch(/\/api\/lot-finder\/answered\?/);
});
