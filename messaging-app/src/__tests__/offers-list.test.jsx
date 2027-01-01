// offers-list.test.jsx — the Offers page as someone opens it: a plain list by
// status and by type (2026-12-31). Names invented.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import OffersHistory from "../OffersHistory.jsx";
import { ListHead, OfferRow, PeopleFound } from "../OfferList.jsx";
import { SORTS } from "../OffersHistory.jsx";
import { offerDates } from "../offer-place.js";
import { SheetHeader } from "../OfferEditorSheet.jsx";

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
// The same book with a type on each row, as the broker sends it (shared/offer-type.js).
const TYPE = { elm: "agent", oak: "agent", birch: "seller", old: "seller", deal: "agent", done: "luxury" };
const typedBook = [
  ...book.map((o) => ({ ...o, type: TYPE[o.id] })),
  { id: "lot", contactId: "f", contactName: "Rae Odom", address: "50 Lake Rd, Kenmore, WA 98028", cashAmount: 700000, status: "sent", sends: went, createdAt: ago(3), nextFollowUp: nudge, type: "luxury", asset: { type: "sfr", lane: "luxury" } },
];
const tabs = (html) => Object.fromEntries([...html.matchAll(/<button type="button" aria-pressed="(true|false)" title="[^"]*">([A-Za-z ]+?)(?: <b>(\d+)<\/b>)?<\/button>/g)].map((m) => [m[2], m[3] == null ? null : Number(m[3])]));
const picked = (html) => /<div class="sf-tabs"[^>]*>.*?<\/div>/s.exec(html)[0].match(/aria-pressed="true"[^>]*>([A-Za-z ]+)/)?.[1].trim() || null;
const chips = (html) => Object.fromEntries([...(/aria-label="Offer type">(.*?)<\/div>/s.exec(html)?.[1] || "").matchAll(/aria-pressed="(true|false)"[^>]*>([^<]+)<span[^>]*>(\d+)<\/span>/g)].map((m) => [m[2], [Number(m[3]), m[1] === "true"]]));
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

// 2026-12-30, Matt: "we've overcomplicated the UI and need to be more
// minimalistic". The page is tabs, a type filter, search and the rows.
test("the page is four status tabs and All, a type filter, search and the rows, and nothing else", () => {
  const html = render({ needs, heldReplies: held });
  expect(tabs(html)).toEqual({ Negotiating: 1, Sent: 1, "Not sent": 2, Done: 1, All: null });
  expect(Object.keys(chips(html))).toEqual(["All", "Agent", "Direct to seller", "Luxury"]);
  expect(html).toContain('placeholder="Search address or person"');
  for (const gone of ["Needs you", "We took another look", "Scheduled", "sf-hint", "Show 1 older", "sf-older", "sf-act", "Edit offer", "Back to list"]) expect(html, gone).not.toContain(gone);
  // No line for a person with no offer, and no held reply's words.
  expect(html).not.toContain("Ana Frost");
  expect(html).not.toContain("Do you buy condos?");
  expect(html).not.toMatch(/waited/i);
});

test("it opens on Negotiating, or on the first tab with anything in it, not on an empty list", () => {
  const html = render();
  expect(picked(html)).toBe("Negotiating");
  expect(shown(html)).toEqual(["oak"]);
  const quiet = render({ initialOffers: book.filter((o) => o.id !== "oak") });
  expect(picked(quiet)).toBe("Sent");
  expect(shown(quiet)).toEqual(["elm"]);
  const drafts = render({ initialOffers: book.filter((o) => o.status === "draft") });
  expect(picked(drafts)).toBe("Not sent");
});

test("what an agent is waiting for is said on their row, in its own tab, in words and not as a button", () => {
  const sent = at("?filter=active", () => render({ needs, heldReplies: held }));
  expect(shown(sent)).toEqual(["elm"]);
  expect(sent).toContain("They asked for proof of funds");
  expect(sent).toContain('<span class="sf-yours">');
  expect(sent).not.toContain("sf-act");
  // The house waiting for its price is on Not sent, with the day it passes by itself. Old drafts are just listed.
  const notsent = at("?filter=notsent", () => render({ needs, heldReplies: held }));
  expect(shown(notsent)).toEqual(["birch", "old"]);
  expect(notsent).toContain('<span class="sf-yours">Price it</span>');
  expect(notsent).toContain("Passes automatically ");
  expect(notsent).not.toMatch(/waited/i);
});

test("a yes is on Negotiating, first, and its row says Said yes", () => {
  const yes = [{ contactId: "a", kind: "yes", reason: "writing_up", offerId: "elm", why: "They're writing it up on 12 Elm St", at: ago(0.1) }];
  const html = render({ needs: yes });
  expect(picked(html)).toBe("Negotiating");
  expect(shown(html)).toEqual(["elm", "oak"]);
  expect(html).toContain("Said yes");
  expect(html).toContain("They&#x27;re writing it up");
  // An old link to Needs you lands here.
  expect(picked(at("?filter=needs", () => render({ needs: yes })))).toBe("Negotiating");
});

/* ---------- the type filter ---------- */

test("the type filter narrows the list to Agent, Direct to seller or Luxury, and each chip counts what the tab holds", () => {
  const all = at("?filter=all", () => render({ initialOffers: typedBook }));
  expect(chips(all)).toEqual({ All: [7, true], Agent: [3, false], "Direct to seller": [2, false], Luxury: [2, false] });
  const lux = at("?filter=all&type=luxury", () => render({ initialOffers: typedBook }));
  expect(shown(lux).sort()).toEqual(["done", "lot"]);
  expect(chips(lux).Luxury).toEqual([2, true]);
  // The tabs count within the type; the chips count within the tab.
  expect(tabs(lux)).toEqual({ Negotiating: 0, Sent: 1, "Not sent": 0, Done: 1, All: null });
  const sentTab = at("?filter=active", () => render({ initialOffers: typedBook }));
  expect(shown(sentTab).sort()).toEqual(["elm", "lot"]);
  expect(chips(sentTab)).toEqual({ All: [2, true], Agent: [1, false], "Direct to seller": [0, false], Luxury: [1, false] });
});

test("an old Luxury link, now Offers with type=luxury, opens on a tab that has a luxury offer", () => {
  const html = at("?type=luxury", () => render({ initialOffers: typedBook }));
  expect(picked(html)).toBe("Sent");
  expect(shown(html)).toEqual(["lot"]);
  // A type nobody has heard of is no filter.
  expect(chips(at("?type=bogus", () => render({ initialOffers: typedBook }))).All[1]).toBe(true);
});

test("each row says its type; a row from before the broker sent one is worked out from the offer", () => {
  const html = at("?filter=all", () => render({ initialOffers: typedBook }));
  expect(html).toMatch(/data-offer-row="lot".*?<span class="sf-type" data-type="luxury">Luxury<\/span>/s);
  expect(html).toMatch(/data-offer-row="birch".*?<span class="sf-type" data-type="seller">Direct to seller<\/span>/s);
  // No `type` on the row: a luxury lot is still Luxury, anything else Agent.
  const untyped = at("?filter=all&type=luxury", () => render({ initialOffers: typedBook.map(({ type, ...o }) => o) }));
  expect(shown(untyped)).toEqual(["lot"]);
});

test("a type with nothing on the tab says so and offers every type", () => {
  const html = at("?filter=negotiating&type=luxury", () => render({ initialOffers: typedBook }));
  expect(shown(html)).toEqual([]);
  expect(html).toContain("No Luxury offer here.");
  expect(html).toContain("Show every type");
});

/* ---------- a row ---------- */

// 2026-12-30, Matt: "i click into the offer and easily see/be able to edit the offer".
test("a row is one thing to click: no button on it but the star, and the click opens the offer", () => {
  let opened = 0;
  const el = OfferRow({ offer: book[0], type: "agent", ctx: { now: Date.now(), settings: null }, onOpen: () => { opened += 1; } });
  expect(el.type).toBe("li");
  el.props.onClick();
  expect(opened).toBe(1);
  const html = at("?filter=all", () => render());
  const buttons = [...html.matchAll(/<li class="sf-row">(.*?)<\/li>/gs)].map((m) => (m[1].match(/<button/g) || []).length);
  expect(buttons.length).toBe(6);
  expect(Math.max(...buttons)).toBe(2);   // the ★ and the row's own name
  expect(html).not.toMatch(/Edit offer|sf-act|sf-edit/);
});

test("the open offer has a Conversation button, so the thread is one click from the offer", () => {
  let asked = 0;
  const props = { opened: { id: "elm", address: "12 Elm St" }, row: { id: "elm" }, onClose() {} };
  const html = renderToStaticMarkup(<SheetHeader {...props} onConversation={() => { asked += 1; }} />);
  expect(html).toContain("Conversation</button>");
  // Its press is the handler it was given.
  const button = SheetHeader({ ...props, onConversation: () => { asked += 1; } }).props.children.find((c) => c?.props?.title === "Read the conversation and reply");
  button.props.onClick();
  expect(asked).toBe(1);
  // A host that shows the thread beside the offer already passes none, and gets no button.
  expect(renderToStaticMarkup(<SheetHeader {...props} />)).not.toContain("Conversation");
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
});

// 2026-12-16 walk (W4): a house agreed at $322,000 still read "They want $345,000" under it.
test("an agreed house shows the agreed price, not their old counter", () => {
  const agreed = { ...book[1], cashAmount: 322000, counter: { amount: 345000 }, agreed: { amount: 322000, at: ago(0), via: "acceptance" } };
  const html = at("?filter=all", () => render({ initialOffers: [agreed] }));
  expect(html).toContain("$322,000");
  expect(html).toContain("Agreed $322,000");
  expect(html).not.toContain("They want $345,000");
});

test("search covers every offer, whichever tab you were on, and no tab looks picked", () => {
  const html = at("?filter=done&q=kent", () => render());
  expect(shown(html).sort()).toEqual(["birch", "deal", "done", "elm", "oak", "old"]);
  expect(picked(html)).toBe(null);
  expect(html).toContain("6 results for “kent”");
  // A deal isn't in a tab; search and All find it, and its row says where it goes.
  expect(html).toContain('<span class="sf-yours">Open deal</span>');
  // The type filter narrows a search too.
  expect(shown(at("?q=kent&type=seller", () => render({ initialOffers: typedBook }))).sort()).toEqual(["birch", "old"]);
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

test("Sellers keeps its sellers first, with no tabs or type filter of its own", () => {
  const html = render({ sellerView: true });
  expect(html).toContain("All luxury offers");
  expect(html).not.toContain('aria-label="Status"');
  expect(html).not.toContain('aria-label="Offer type"');
});

// The split view is gone: a link that names an offer opens its editor over the list.
test("a link that names an offer shows the list, not a split with a rail", () => {
  const html = at("?offer=oak&filter=all", () => render());
  expect(html).not.toContain("Back to list");
  expect(html).not.toMatch(/aria-label="(?:Next|Previous) offer"/);
  expect(shown(html)).toContain("oak");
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
  // A star on a draft: top of Not sent, above a newer one.
  const drafts = [
    { id: "new1", contactId: "p", address: "2 Pine Pl, Kent, WA 98030", cashAmount: 0, status: "draft", createdAt: ago(1) },
    { id: "old1", contactId: "q", address: "5 Yew Way, Kent, WA 98030", cashAmount: 0, status: "draft", createdAt: ago(5), hot: { at: ago(1), by: "operator" } },
  ];
  expect(shown(at("?filter=notsent", () => render({ initialOffers: drafts })))).toEqual(["old1", "new1"]);
});

// 2026-12-17, Matt: a star marks what deserves his focus.
test("starring a priced offer that hasn't gone out puts it at the top of Not sent", () => {
  const priced = [
    { id: "p0", contactId: "o", address: "6 Elm Ct, Kent, WA 98030", cashAmount: 260000, status: "new", createdAt: ago(0.5), pdfUrl: "x.pdf" },
    { id: "p1", contactId: "p", address: "2 Pine Pl, Kent, WA 98030", cashAmount: 250000, status: "new", createdAt: ago(1), pdfUrl: "x.pdf", hot: { at: ago(0), by: "operator" } },
  ];
  const html = at("?filter=notsent", () => render({ initialOffers: priced }));
  expect(shown(html)).toEqual(["p1", "p0"]);
  expect(html).toContain('<span class="sf-yours">Send</span>');
});

// Matt, 2026-12-31: "a column for date so that we know when our offer was created and went out",
// and "press the column header and have it sort". The headings already sorted, but nothing said so.
const shortDay = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
const dateCell = (html, id) => new RegExp(`data-offer-row="${id}".*?<span class="sf-date">(.*?)</span>`, "s").exec(html)?.[1] || "";

test("each row has a Date: the day the offer went out with the day it was made under it, or the day it was made and that it hasn't gone", () => {
  const html = at("?filter=all", () => render());
  expect(html).toMatch(/<div class="sf-row sf-head">.*?Property.*?Date.*?Our offer.*?Status.*?Next step/s);
  // Sent five days ago, made six days ago.
  expect(dateCell(html, "elm")).toBe(`<strong>${shortDay(ago(5))}</strong><small>Sent · made ${shortDay(ago(6))}</small>`);
  // A draft: the day it was made.
  expect(dateCell(html, "birch")).toBe(`<strong>${shortDay(ago(1))}</strong><small>Made, not sent</small>`);
  // The day is in its own column now, not after the person's name.
  expect(html).not.toContain("Dana Rowe · ");
  // Made and sent the same day says Sent once.
  const same = { ...book[0], id: "same", createdAt: ago(5) };
  expect(dateCell(at("?filter=all", () => render({ initialOffers: [same] })), "same")).toBe(`<strong>${shortDay(ago(5))}</strong><small>Sent</small>`);
});

test("when an offer went out is its first send that worked, a float that left, or the day it was marked sent", () => {
  const made = ago(9);
  expect(offerDates({ createdAt: made })).toEqual({ made, sent: null });
  expect(offerDates({ createdAt: made, sends: [{ ts: ago(4), results: { sms: { ok: false } } }] }).sent).toBe(null);   // it never reached them
  expect(offerDates({ createdAt: made, sends: [{ ts: ago(2), results: { sms: { ok: true } } }, { ts: ago(6), results: { email: { ok: true }, sms: { ok: false } } }] }).sent).toBe(ago(6));
  expect(offerDates({ createdAt: made, floatSentAt: ago(3) }).sent).toBe(ago(3));
  expect(offerDates({ createdAt: made, statusHistory: [{ status: "new", ts: ago(8) }, { status: "sent", ts: ago(7) }] }).sent).toBe(ago(7));
});

test("the column names show they sort: an arrow on each, the one in use pointing the way, and Date starts on the newest", () => {
  const plain = renderToStaticMarkup(<ListHead sort={null} onSort={() => {}} />);
  expect(plain.match(/<button/g)).toHaveLength(5);
  expect(plain.match(/class="sf-sort"/g)).toHaveLength(5);
  expect(plain).not.toContain("sf-sort-on");
  const byDate = renderToStaticMarkup(<ListHead sort={{ key: "date", dir: "desc" }} onSort={() => {}} />);
  expect(byDate).toMatch(/aria-pressed="true" title="Sorted by date, newest first">Date<span class="sf-sort sf-sort-on"[^>]*>↓<\/span>/);
  expect(byDate.match(/sf-sort-on/g)).toHaveLength(1);
  expect(SORTS.date.natural).toBe("desc");
  // The date a row sorts by is the one in bold: sent when it went, made when it hasn't.
  expect(SORTS.date.of({ offer: book[0] })).toBe(Date.parse(went[0].ts));
  expect(SORTS.date.of({ offer: book[2] })).toBe(Date.parse(book[2].createdAt));
});
