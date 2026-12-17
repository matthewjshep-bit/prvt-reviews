// owners-answered.test.jsx — the Luxury page lists the homeowners who answered
// a lot text and have no offer from Matt yet (2026-11-24); a name opens their
// record. Names and streets are made up.
import { test, expect, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { saidLabel, sellersChipTitle } from "../OwnersAnswered.jsx";
import { NeedsChip } from "../ui.jsx";
import { SellerList } from "../LuxuryDirectory.jsx";
import { ContactDrawerContext } from "../ContactLink.jsx";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

test("owners who answered and are not leads sit folded under the sellers, with a count, each opening their record", () => {
  const owners = [
    { contactId: "c-a", name: "Pat Example", street: "9 Lakeview Ln", at: new Date(Date.now() - 2 * 3600000).toISOString(), replies: 2 },
    { contactId: "c-b", name: "", street: "4 Ridge Rd", at: new Date().toISOString(), replies: 1 },
  ];
  const html = renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><SellerList owners={owners} /></ContactDrawerContext.Provider>);
  expect(html).toMatch(/Answered, not a lead <b>2<\/b> · 2 worth a read/);
  expect(html).toContain("Pat Example");
  expect(html).toContain("9 Lakeview Ln");
  expect(html).toContain("2h ago");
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
    <ContactDrawerContext.Provider value={{ open: () => {} }}><SellerList owners={owners} /></ContactDrawerContext.Provider>);
  for (const s of ["said no", "named $2.4M", "named a number", "called"]) expect(html).toContain(s);
});

// Review 2026-12-10: an owner who named a number and wrote again showed
// nothing; the number stays, marked as named before their newest answer.
test("an owner who named a number and texted again still shows the number", () => {
  expect(saidLabel({ kind: "number", amount: 2400000, earlier: true })).toBe("named $2.4M earlier");
  expect(saidLabel({ kind: "number", amount: 0, earlier: true })).toBe("named a number earlier");
  expect(saidLabel({ kind: "number", amount: 2400000, earlier: true, call: true })).toBe("called; named $2.4M earlier");
});

// The route stops at 50 and the rest fell off with no word.
test("past the 50 it shows, the strip says how many more answered", () => {
  const owners = [{ contactId: "c-a", name: "Pat Example", street: "9 Lakeview Ln", at: new Date().toISOString(), replies: 1 }];
  const html = renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><SellerList owners={owners} more={12} /></ContactDrawerContext.Provider>);
  expect(html).toContain("up to 12 more answered earlier");
  expect(renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><SellerList owners={owners} /></ContactDrawerContext.Provider>)).not.toContain("more answered");
});

// "more" counts every answer past the cap, some of whom may have a lot offer
// since, so a sum read as exact when it was only a ceiling.
test("past the cap the count says 50+, not a sum it can't vouch for", () => {
  const owners = [{ contactId: "c-a", name: "Pat Example", street: "9 Lakeview Ln", at: new Date().toISOString(), replies: 1 }];
  const html = renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><SellerList owners={owners} more={12} /></ContactDrawerContext.Provider>);
  expect(html).toMatch(/Answered, not a lead <b>1\+<\/b>/);
  expect(html).not.toContain("<b>13");
});

// 2026-12-16: the pill read 48 owners who answered, most of them a no, beside
// Offers and Deals chips that count work. It counts the sellers who need
// something today, and the fold says how many answers nobody could place.
test("the Luxury pill carries the sellers who need something today, and nothing when no one does", () => {
  const html = renderToStaticMarkup(<NeedsChip count={8} page="Luxury" title={sellersChipTitle(8)} onClick={() => {}} />);
  expect(html).toContain("8");
  expect(html).toContain("8 sellers to talk to, make an offer to or follow up with today");
  expect(renderToStaticMarkup(<NeedsChip count={0} page="Luxury" onClick={() => {}} />)).toBe("");
});

test("the answers nobody could place come first in the fold", () => {
  const at = new Date().toISOString();
  const owners = [
    { contactId: "c-no", name: "Nora Example", street: "9 Lakeview Ln", at, replies: 1, said: { kind: "no" } },
    { contactId: "c-q", name: "Quinn Sample", street: "4 Ridge Rd", at, replies: 1, said: null },
  ];
  const html = renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><SellerList owners={owners} /></ContactDrawerContext.Provider>);
  expect(html).toContain("· 1 worth a read");
  expect(html.indexOf("Quinn Sample")).toBeLessThan(html.indexOf("Nora Example"));
  const none = renderToStaticMarkup(
    <ContactDrawerContext.Provider value={{ open: () => {} }}><SellerList owners={owners.slice(0, 1)} /></ContactDrawerContext.Provider>);
  expect(none).not.toContain("worth a read");
});

test("no one waiting shows no folded list", () => {
  expect(renderToStaticMarkup(<SellerList owners={[]} />)).not.toContain("Answered, not a lead");
});

test("the strip asks for the cheap answered list, nothing heavier", async () => {
  const urls = [];
  globalThis.fetch = vi.fn(async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ owners: [] }) }; });
  const { getAnsweredLotOwners } = await import("../api.js");
  await getAnsweredLotOwners();
  expect(urls).toHaveLength(1);
  expect(urls[0]).toMatch(/\/api\/lot-finder\/answered\?/);
  expect(urls[0]).not.toMatch(/fresh=1/);
});

// Review 2026-12-10: the shell reads this on every app load for the pill's
// count, so it takes the broker's few-minute copy; only coming into Luxury,
// where the strip is, asks for a fresh read.
test("the pill's count takes the broker's recent copy; opening Luxury asks for a fresh one", async () => {
  const urls = [];
  globalThis.fetch = vi.fn(async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ owners: [] }) }; });
  const { getAnsweredLotOwners } = await import("../api.js");
  await getAnsweredLotOwners();
  await getAnsweredLotOwners({ fresh: true });
  expect(urls[0]).not.toMatch(/fresh=1/);
  expect(urls[1]).toMatch(/\/api\/lot-finder\/answered\?.*fresh=1/);
});
