// offers-list.test.jsx — the Offers page as someone opens it: what needs a
// person, each with a reason and one button (2026-12-16). Names invented.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import OffersHistory from "../OffersHistory.jsx";
import { PeopleFound } from "../OfferList.jsx";

const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
const ahead = (d) => ago(-d);
const went = [{ ts: ago(5), channels: ["sms"], results: { sms: { ok: true } } }];
const nudge = { who: "machine", kind: "offer_nudge", label: "Nudge", at: ahead(2) };
const book = [
  { id: "elm", contactId: "a", contactName: "Dana Rowe", address: "12 Elm St, Kent, WA 98030", cashAmount: 300000, status: "sent", sends: went, createdAt: ago(6), nextFollowUp: nudge },
  { id: "oak", contactId: "b", contactName: "Kim Hale", address: "4 Oak Ave, Kent, WA 98030", cashAmount: 590000, status: "countered", counter: { amount: 655000 }, sends: went, createdAt: ago(7), nextFollowUp: nudge },
  { id: "birch", contactId: "c", contactName: "Lee Marsh", address: "1 Birch Ln, Kent, WA 98030", cashAmount: 0, status: "draft", createdAt: ago(1), askingPrice: 370000, arv: 491000, repairs: 128000, autoUnderwrite: { message: "Seller wants a quick close https://example.test/x [listing link]" } },
  { id: "old", contactId: "c", contactName: "Lee Marsh", address: "8 Ash Ct, Kent, WA 98030", cashAmount: 0, status: "draft", createdAt: ago(60) },
  { id: "deal", contactId: "d", contactName: "Pat Quill", address: "7 Cedar Ct, Kent, WA 98030", cashAmount: 200000, status: "accepted", deal: { stage: "under_contract" }, createdAt: ago(20) },
  { id: "done", contactId: "e", contactName: "Sam Lee", address: "3 Fir St, Kent, WA 98030", cashAmount: 200000, status: "passed", createdAt: ago(20) },
];
const needs = [
  { contactId: "c", kind: "price", offerId: "birch", why: "Price it on 1 Birch Ln: the agent has waited 6 days for our number", passAt: ahead(2), landedAt: ago(4) },
  { contactId: "a", kind: "paper", reason: "proof_of_funds", offerId: "elm", why: "They asked for proof of funds on 12 Elm St", at: ago(1) },
  { contactId: "z", kind: "paper", rowKind: "undelivered", name: "Ana Frost", why: "Your answer didn't reach them (the carrier blocked it): call or email", at: ago(2) },
];
const held = [{ draftId: "x", contactId: "z", name: "Ana Frost", address: null, at: ago(2), text: "Do you buy condos?" }];
const render = (props = {}) => renderToStaticMarkup(<OffersHistory initialOffers={book} onDeal={() => {}} {...props} />);
const shown = (html) => [...html.matchAll(/data-(?:offer|person)-row="([^"]+)"/g)].map((m) => m[1]);
const at = (search, fn) => {
  globalThis.window = { location: { search, pathname: "/" }, history: { replaceState() {} } };
  try { return fn(); } finally { delete globalThis.window; }
};

// 2026-12-17, Matt: Needs you is only what truly needs him. A held bot reply
// and a house waiting for its price were most of it, and aren't on it now.
test("the page opens on what needs you, each with a reason and one button; a held bot reply and a house waiting for its price are not there", () => {
  const html = render({ needs, heldReplies: held });
  expect(shown(html).sort()).toEqual(["elm", "z"]);
  expect(html).toMatch(/aria-pressed="true"[^>]*>Needs you <b>2<\/b>/);
  expect(html).toContain("They asked for proof of funds");
  expect(html).toContain('aria-label="Call or reply: Ana Frost"');
  expect(html).not.toContain("Do you buy condos?");
  expect(html).not.toMatch(/waited/i);
  // The house waiting for its price is on Not sent yet, with its button and the day it passes by itself.
  const notsent = at("?filter=notsent", () => render({ needs, heldReplies: held }));
  expect(shown(notsent)).toEqual(["birch"]);
  expect(notsent).toContain('aria-label="Price it: 1 Birch Ln"');
  expect(notsent).toContain("Passes automatically ");
  expect(notsent).not.toMatch(/waited/i);
});

// Same day, Matt: "the agent has waited X days" was annoying. A row says who and when, not how long.
test("a row on Needs you never says how long anyone has been waiting", () => {
  const html = render({ needs, heldReplies: held });
  expect(html).not.toMatch(/waiting \d+ days?/);
  expect(html).toMatch(/Dana Rowe · [A-Z][a-z]{2} \d{1,2}</);   // the offer's date, as on every other tab
});

test("a house waiting on a price shows what the agent gave us to price it from", () => {
  const html = at("?filter=notsent", () => render({ needs }));
  expect(html).toContain("Asking $370K · ARV $491K · Repairs $128K · They said: “Seller wants a quick close”");
});

test("a countered row says what they want beside our number", () => {
  const html = at("?filter=negotiating", () => render());
  expect(shown(html)).toEqual(["oak"]);
  expect(html).toContain("$590,000");
  expect(html).toContain("They want $655,000");
  expect(html).toContain("Automatic · follow-up text");
  expect(html).not.toContain("sf-act");   // nothing for a person to press
});

// 2026-12-16 walk (W4): a house agreed at $322,000 still read "They want $345,000" under it.
test("an agreed house shows the agreed price, not their old counter", () => {
  const agreed = { ...book[1], cashAmount: 322000, counter: { amount: 345000 }, agreed: { amount: 322000, at: ago(0), via: "acceptance" } };
  const html = at("?filter=all", () => render({ initialOffers: [agreed] }));
  expect(html).toContain("$322,000");
  expect(html).toContain("Agreed $322,000");
  expect(html).not.toContain("They want $345,000");
});

test("with nothing waiting it opens on Negotiating, or on Active when nothing is hot or countered, not on an empty list", () => {
  const html = render();
  expect(html).toMatch(/aria-pressed="true"[^>]*>Negotiating <b>1<\/b>/);
  expect(shown(html)).toEqual(["oak"]);
  const quiet = render({ initialOffers: book.filter((o) => o.id !== "oak") });
  expect(quiet).toMatch(/aria-pressed="true"[^>]*>Active <b>1<\/b>/);
  expect(shown(quiet)).toEqual(["elm"]);
});

test("a countered offer that needs you is on Needs you and on Negotiating, so every deal we're negotiating is in one place", () => {
  const yes = [{ contactId: "b", kind: "yes", reason: "writing_up", offerId: "oak", why: "They're writing it up on 4 Oak Ave", at: ago(0.1) }];
  const needsTab = render({ needs: yes });
  expect(needsTab).toMatch(/aria-pressed="true"[^>]*>Needs you <b>1<\/b>/);
  expect(shown(needsTab)).toEqual(["oak"]);
  const neg = at("?filter=negotiating", () => render({ needs: yes }));
  expect(shown(neg)).toEqual(["oak"]);
  expect(neg).toContain("sf-act");   // its button is on this tab too
  expect(neg).toMatch(/aria-pressed="true"[^>]*>Negotiating <b>1<\/b>/);
});

test("old drafts fold under Not sent yet with their count, and an old link to them opens the fold", () => {
  const html = at("?filter=draft", () => render());
  expect(shown(html)).toEqual(["birch"]);
  expect(html).toContain("Show 1 older");
  expect(shown(at("?filter=olddraft", () => render()))).toEqual(["birch", "old"]);
});

test("search covers every offer, whichever tab you were on, and no tab looks picked", () => {
  const html = at("?filter=needs&q=kent", () => render());
  expect(shown(html).sort()).toEqual(["birch", "deal", "done", "elm", "oak", "old"]);
  expect(html).not.toContain('aria-pressed="true"');
  expect(html).toContain("6 results for “kent”");
  // A deal isn't in a tab; search finds it and its button goes to it.
  expect(html).toContain('aria-label="Open deal: 7 Cedar Ct"');
});

test("a search with no offer says so and offers to start one", () => {
  const html = at("?q=nowhere", () => render({ onNew: () => {} }));
  expect(html).toContain("No offer matches “nowhere”");
  expect(html).toMatch(/<button[^>]*>New offer<\/button>/);
});

test("people are in the same search, offer or not", () => {
  const html = renderToStaticMarkup(<PeopleFound q="fro" onOpen={() => {}} initial={[{ id: "z", name: "Ana Frost" }]} />);
  expect(html).toContain("<h2>People</h2>");
  expect(html).toContain("Ana Frost");
  expect(renderToStaticMarkup(<PeopleFound q="zz" onOpen={() => {}} initial={[]} />)).toContain("No person in GoHighLevel matches “zz”");
});

test("Luxury keeps its sellers first, with no tabs of its own", () => {
  const html = render({ sellerView: true });
  expect(html).toContain("All luxury offers");
  expect(html).not.toContain("Needs you");
});

// 2026-12-16: the pane had its own arrows under the page's "offer 3 of 21".
test("an open offer has one way to step through the list: the row with Back to list", () => {
  const html = at("?offer=oak&filter=all", () => render());
  expect(html).toContain("Back to list");
  for (const s of ['aria-label="Previous offer"', 'aria-label="Next offer"']) expect(html.split(s)).toHaveLength(2);
});

// 2026-12-17, Matt: a ★ on every offer to mark what deserves his focus. A star is Hot.
test("every open offer has a star: off on a plain one, on when it's Hot, and none on a deal or a finished offer", () => {
  const hotElm = book.map((o) => (o.id === "elm" ? { ...o, hot: { at: ago(1), by: "operator" } } : o));
  const all = at("?filter=all", () => render({ initialOffers: hotElm }));
  expect(all).toContain('aria-label="Star 4 Oak Ave"');
  expect(all).toMatch(/aria-pressed="true"[^>]*aria-label="Unstar 12 Elm St"|aria-label="Unstar 12 Elm St"[^>]*aria-pressed="true"/);
  expect(all).not.toContain("Star 7 Cedar Ct");   // the deal
  expect(all).not.toContain("Star 3 Fir St");     // they passed
});

test("a starred offer sits at the top of its tab", () => {
  const twoOut = [
    { ...book[0], id: "soon", nextFollowUp: { ...book[0].nextFollowUp, at: ahead(1) } },
    { ...book[0], id: "later", contactId: "x", address: "9 Spruce Rd, Kent, WA 98030", nextFollowUp: { ...book[0].nextFollowUp, at: ahead(4) }, hot: { at: ago(1), by: "operator" } },
  ];
  // Starred and Hot: on Negotiating, at the top.
  expect(shown(at("?filter=negotiating", () => render({ initialOffers: twoOut })))).toEqual(["later"]);
  // A star on a draft: top of Not sent yet, above a newer one.
  const drafts = [
    { id: "new1", contactId: "p", address: "2 Pine Pl, Kent, WA 98030", cashAmount: 0, status: "draft", createdAt: ago(1) },
    { id: "old1", contactId: "q", address: "5 Yew Way, Kent, WA 98030", cashAmount: 0, status: "draft", createdAt: ago(5), hot: { at: ago(1), by: "operator" } },
  ];
  expect(shown(at("?filter=notsent", () => render({ initialOffers: drafts })))).toEqual(["old1", "new1"]);
});

// 2026-12-17, Matt: a star marks what deserves his focus; it doesn't put a house on Needs you.
test("starring a priced offer that hasn't gone out puts it at the top of Not sent yet, not on Needs you", () => {
  const priced = [
    { id: "p0", contactId: "o", address: "6 Elm Ct, Kent, WA 98030", cashAmount: 260000, status: "new", createdAt: ago(0.5), pdfUrl: "x.pdf" },
    { id: "p1", contactId: "p", address: "2 Pine Pl, Kent, WA 98030", cashAmount: 250000, status: "new", createdAt: ago(1), pdfUrl: "x.pdf", hot: { at: ago(0), by: "operator" } },
  ];
  const html = at("?filter=notsent", () => render({ initialOffers: priced }));
  expect(html).toContain("Needs you <b>0</b>");
  expect(shown(html)).toEqual(["p1", "p0"]);
  expect(html).toContain('aria-label="Send: 2 Pine Pl"');
});

// 2026-12-17, Matt: "need to be able to easily edit the offer from within the
// offers page". The old table had Edit on every row; the simpler list lost it.
test("every offer row has Edit offer, except a deal and a row whose one button already opens the editor", () => {
  const all = at("?filter=all", () => render());
  for (const street of ["12 Elm St", "4 Oak Ave", "3 Fir St"]) expect(all, street).toContain(`aria-label="Edit offer: ${street}"`);
  expect(all).not.toContain('aria-label="Edit offer: 7 Cedar Ct"');   // the deal: Open deal
  expect(all).not.toContain('aria-label="Edit offer: 1 Birch Ln"');   // Price it opens the editor
});
