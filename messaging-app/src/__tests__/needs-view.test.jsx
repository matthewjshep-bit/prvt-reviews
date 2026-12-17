// needs-view.test.jsx — GHL's Needs Matt list on the Offers and Deals rows
// (2026-11-23 audit, nav-3 narrowed): the reason goes on the row it is about,
// and the pills count who has a row on each page.
import { test, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { attachNeeds, needsCounts, needTitle, passWhen, heldBuyerDrafts, HELD_BUYER_READ, shellNeedCounts, offersChipTitle, dealsChipTitle, needLabel, needWhy, holdWords, passesLine } from "../needs-view.js";
import { NeedsPill, HeldBuyerPill } from "../ui.jsx";

const NOW = Date.parse("2026-11-23T18:00:00Z"); // a Monday, 10am Pacific
const rows = [
  { id: "a1", contactId: "agent-a", status: "sent", address: "12 Elm St" },
  { id: "a2", contactId: "agent-a", status: "sent", address: "4 Oak Ave" },
  { id: "b-old", contactId: "agent-b", status: "sent", address: "9 Pine Rd", supersededBy: { id: "b-new" } },
  { id: "b-new", contactId: "agent-b", status: "sent", address: "9 Pine Rd" },
  { id: "c-draft", contactId: "agent-c", status: "draft", address: "1 Birch Ln" },
  { id: "d-deal", contactId: "agent-d", status: "accepted", address: "7 Cedar Ct", deal: { stage: "under_contract" } },
  { id: "e", contactId: "agent-e", status: "sent", address: "3 Fir St" },
];
const needs = [
  { contactId: "agent-a", kind: "yes", offerId: "a2", why: "They agreed on 4 Oak Ave at 300K" },
  { contactId: "agent-b", kind: "paper", offerId: "b-old", why: "They asked for proof of funds on 9 Pine Rd" },
  { contactId: "agent-c", kind: "price", offerId: "c-draft", why: "Price it on 1 Birch Ln", passAt: "2026-11-24T17:00:00Z" },
  { contactId: "agent-d", kind: "paper", offerId: null, why: "Paperwork to sign" },
];
const on = (list) => list.filter((o) => o.needsMatt).map((o) => o.id);

test("the reason goes on the row the list names, and on its house's current row when a newer offer replaced it", () => {
  const out = attachNeeds(rows, needs);
  expect(on(out)).toEqual(["a2", "b-new", "c-draft", "d-deal"]);
  expect(out.find((o) => o.id === "b-new").needsMatt.why).toContain("proof of funds");
});

test("an agent who isn't on the list carries nothing, and an empty list changes nothing", () => {
  expect(attachNeeds(rows, needs).find((o) => o.id === "e").needsMatt).toBeUndefined();
  expect(attachNeeds(rows, [])).toBe(rows);
});

test("the pills count agents with a row on each page: offers that aren't deals, and live deals", () => {
  expect(needsCounts(attachNeeds(rows, needs))).toEqual({ offers: 3, deals: 1 });
  const closed = rows.map((o) => (o.id === "d-deal" ? { ...o, deal: { stage: "closed" } } : o));
  expect(needsCounts(attachNeeds(closed, needs)).deals).toBe(0);
});

test("a house waiting on his price says when it passes by itself", () => {
  expect(passWhen("2026-11-24T17:00:00Z", NOW)).toBe("Tue 9am");
  expect(passWhen("2026-11-23T23:30:00Z", NOW)).toBe("today 3:30pm");
  expect(needTitle(needs[2], NOW)).toBe("Price it on 1 Birch Ln · passes automatically Tue 9am unless you price it");
  const html = renderToStaticMarkup(<NeedsPill need={needs[2]} now={NOW} />);
  expect(html).toContain("Needs you: price it · passes Tue 9am");
  expect(renderToStaticMarkup(<NeedsPill need={needs[0]} now={NOW} />)).toContain("Needs you: reply");
  expect(renderToStaticMarkup(<NeedsPill need={null} />)).toBe("");
});

// 2026-12-05 audit (UX-2): a buyer's price pushback on the only live house
// deal was held for a person, and it showed nowhere: Needs Matt leaves
// buyers out on purpose, and Deals only read Needs Matt. Names invented.
test("a buyer's held reply is marked on the live deal they're on, and on no other", () => {
  const deals = [
    { id: "d1", address: "12 Alder Ln, Kent, WA 98030", deal: { stage: "under_contract", investors: [{ contactId: "b1" }, { contactId: "b2" }] } },
    { id: "d2", address: "9 Pine Rd, Kent, WA 98030", deal: { stage: "buyer_found", investors: [{ contactId: "b1" }] } },
    { id: "d3", address: "4 Oak Ave, Kent, WA 98030", deal: { stage: "fell_through", investors: [{ contactId: "b3" }] } },
  ];
  const drafts = [
    { id: "x1", party: "investor", status: "draft", contactId: "b1", propertyAddress: "12 Alder Ln, Kent, WA" },
    { id: "x2", party: "investor", status: "draft", contactId: "b2" },
    { id: "x3", party: "investor", status: "scheduled", contactId: "b2" },
    { id: "x4", party: "agent", status: "draft", contactId: "b1" },
    { id: "x5", party: "investor", status: "draft", contactId: "b3" },
  ];
  const held = heldBuyerDrafts(deals, drafts);
  expect((held.get("d1") || []).map((d) => d.id)).toEqual(["x1", "x2"]);
  expect(held.get("d2")).toBeUndefined();
  expect(held.get("d3")).toBeUndefined();
  // A draft that names no house goes on every live deal its buyer is on.
  const both = heldBuyerDrafts(deals, [{ id: "x6", party: "investor", status: "draft", contactId: "b1" }]);
  expect([...both.keys()].sort()).toEqual(["d1", "d2"]);
  expect(heldBuyerDrafts(deals, []).size).toBe(0);
  const pill = renderToStaticMarkup(<HeldBuyerPill drafts={held.get("d1")} />);
  expect(pill).toContain("Buyer replied: held");
  expect(pill).toContain("bg-rose-100");
  expect(renderToStaticMarkup(<HeldBuyerPill drafts={[]} />)).toBe("");
});

// 2026-12-05 review of UX-2: a blast the machine couldn't schedule (blasts
// off, an emailed deal, a pre-sell, a hold) is a status-"draft" buyer draft
// too. It is the machine's opener, not a buyer's reply, and it must not mark
// the deal or put a Send box under the buyer. Names invented.
test("a blast that waits for you is not a buyer's held reply", () => {
  const deals = [{ id: "d1", address: "12 Alder Ln, Kent, WA 98030", deal: { stage: "under_contract", investors: [{ contactId: "b1" }, { contactId: "b2" }] } }];
  const blast = { id: "x7", party: "investor", status: "draft", contactId: "b1", inbound: "", intent: "blast_open",
    outbound: { kind: "blast_open", offerId: "d1", address: "12 Alder Ln, Kent, WA 98030" }, propertyAddress: "12 Alder Ln, Kent, WA 98030" };
  const retry = { id: "x8", party: "investor", status: "draft", contactId: "b2", inbound: "", intent: "blast_open",
    outbound: { kind: "blast_open", offerId: "d1", retryOf: "x0" } };
  expect(heldBuyerDrafts(deals, [blast, retry]).size).toBe(0);
  const reply = { id: "x9", party: "investor", status: "draft", contactId: "b1", inbound: "Would you take 380?", intent: "price_pushback" };
  expect((heldBuyerDrafts(deals, [blast, retry, reply]).get("d1") || []).map((d) => d.id)).toEqual(["x9"]);
});

// 2026-12-10 audit (UX10-F1): the header's chips were counted inside the
// Offers and Deals pages, so opened on Deals, Luxury or a More page the
// Offers chip read nothing; a buyer's held reply never reached the Deals
// chip; and 4 of 24 items had no row anywhere in the app. The broker now
// says where each item lands. Names invented.
const placed = [
  { contactId: "a-row", kind: "yes", why: "They agreed on 12 Elm St", where: { offers: true, deals: false }, name: "Dana Rowe" },
  { contactId: "a-row2", kind: "price", why: "Price it on 9 Pine Rd", where: { offers: true, deals: false }, name: "Kim Hale" },
  { contactId: "a-deal", kind: "paper", why: "Paperwork to sign", where: { offers: false, deals: true }, name: "Lee Marsh" },
  { contactId: "a-none", kind: "paper", rowKind: "undelivered", why: "Your answer didn't reach them", where: { offers: false, deals: false }, name: "Pat Quill" },
  { contactId: "a-none2", kind: "price", why: "A draft waits on your number", where: { offers: false, deals: false }, name: "" },
];

const held = [{ contactId: "r-1", name: "Ana Frost" }, { contactId: "a-row", name: "Dana Rowe" }];

test("the header counts everyone who needs a person from the lists themselves, each once, until Offers has opened", () => {
  const c = shellNeedCounts(placed, { reported: { offers: null, deals: null }, heldBuyers: 2, heldReplies: held });
  expect(c.offers).toBe(2);          // the yes and the answer that didn't reach them; no price item, no held reply
  expect(c.deals).toBe(3);           // 1 on a live deal + 2 buyers' held replies
  expect(offersChipTitle(c)).toBe("2 on Offers need a person: show them");
  expect(shellNeedCounts([], { heldBuyers: 1 }).deals).toBe(1);
  expect(shellNeedCounts()).toEqual({ offers: 0, deals: 0, byDeal: false });
});

// 2026-12-16 review: on Deals, "Going ahead" took the row off the page's
// Needs you filter (1) while the chip still said 2 until the next poll.
test("while Deals is open, its chip is the page's own Needs you number", () => {
  const listed = shellNeedCounts([], { heldBuyerDeals: ["deal-1"], dealsWaiting: ["deal-1", "deal-2"] });
  expect(listed.deals).toBe(2);
  expect(shellNeedCounts([], { reported: { offers: null, deals: 1 }, heldBuyerDeals: ["deal-1"], dealsWaiting: ["deal-1", "deal-2"] }).deals).toBe(1);
  expect(shellNeedCounts([], { reported: { offers: null, deals: 0 }, dealsWaiting: ["deal-2"] }).deals).toBe(0);
});

test("once Offers has opened, its chip is the Needs you tab's own number", () => {
  expect(shellNeedCounts(placed, { reported: { offers: 7, deals: null }, heldReplies: held }).offers).toBe(7);
  expect(shellNeedCounts(placed, { reported: { offers: 0, deals: null }, heldReplies: held }).offers).toBe(0);
});

// 2026-12-10 review of PR #40: the Deals chip added agents to buyers while
// its filter counts deals, so a deal with a Needs Matt item and a held buyer
// reply read 2 on the chip and 1 in the filter. Names invented.
test("a deal with a Needs Matt item and a buyer's held reply counts once on the Deals chip, as its filter counts it", () => {
  const withDeals = placed.map((n) => ({ ...n, dealIds: n.contactId === "a-deal" ? ["deal-1"] : [] }));
  const c = shellNeedCounts(withDeals, { heldBuyers: 2, heldBuyerDeals: ["deal-1", "deal-2"] });
  expect(c.deals).toBe(2);           // deal-1 (both) + deal-2 (a held reply)
  expect(c.byDeal).toBe(true);
  expect(dealsChipTitle(c)).toBe("2 live deals waiting on you: show just them");
  // One buyer held on no house in particular sits on each of their deals: each deal counts.
  expect(shellNeedCounts([], { heldBuyers: 1, heldBuyerDeals: ["deal-3", "deal-4"] }).deals).toBe(2);
  // A deal whose next step is yours joins them, once.
  expect(shellNeedCounts(withDeals, { heldBuyers: 1, heldBuyerDeals: ["deal-2"], dealsWaiting: ["deal-2", "deal-9"] }).deals).toBe(3);
});

test("the button says what they're waiting for, by the broker's reason or an older item's words", () => {
  expect(needLabel({ kind: "price" })).toBe("Price it");
  expect(needLabel({ kind: "yes", reason: "approve" })).toBe("Approve price");
  expect(needLabel({ kind: "yes", reason: "writing_up" })).toBe("Send terms");
  expect(needLabel({ kind: "yes", why: "They're writing it up on 12 Elm St: send the terms" })).toBe("Send terms");
  expect(needLabel({ kind: "paper", rowKind: "undelivered" })).toBe("Call or reply");
  expect(needLabel({ kind: "paper" })).toBe("Reply");
});

test("the reason drops what the button and the row already say", () => {
  expect(needWhy({ why: "Price it on 12 Elm St: the agent has waited 6 days for our number" })).toBe("The agent has waited 6 days for our number");
  expect(needWhy({ why: "They named 600K on 12 Elm St: price it or pass" })).toBe("They named 600K on 12 Elm St");
  expect(needWhy({ why: "" })).toBe("On GoHighLevel's Needs Matt list");
});

test("why the bot held its reply reads in plain words, whichever gate held it", () => {
  for (const [reason, words] of [
    ["asked if this is a bot", "they asked if they're talking to a bot"],
    ["reads like a machine wrote it", "it doesn't sound like a person wrote it"],
    ["counter is for you", "it's about the price, and that's for you to decide"],
    ["", "it wants a person to read it first"],
    ["something the code never said", "it wants a person to read it first"],
  ]) expect(holdWords(reason), reason).toBe(words);
  expect(needWhy({ why: "Their text on 12 Elm St is held for you: asked if this is a bot" })).toBe("The bot wrote a reply but didn't send it: they asked if they're talking to a bot.");
  expect(passesLine("2026-11-24T17:00:00Z", NOW)).toBe("Passes automatically Tue 9am");
  expect(passesLine(null, NOW)).toBe("");
});

// 2026-12-05 review of UX-2: the outbox's list stops at the newest 50 drafts
// a status, and agents' drafts fill it in about a day and a half, so a
// buyer's held reply dropped out while it was still held. Deals reads the
// buyers' answers on their own.
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });
test("Deals reads buyers' held replies on their own, not from the outbox's capped list", async () => {
  const urls = [];
  globalThis.fetch = vi.fn(async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ ok: true, drafts: [] }) }; });
  const { getReplyDrafts } = await import("../api.js");
  await getReplyDrafts(HELD_BUYER_READ);
  expect(urls).toHaveLength(1);
  expect(urls[0]).toMatch(/\/api\/offers\/automations\/conversation\?/);
  expect(urls[0]).toMatch(/[?&]party=investor(&|$)/);
  expect(urls[0]).toMatch(/[?&]answers=1(&|$)/);
  const src = fs.readFileSync(path.join(__dirname, "..", "DealsView.jsx"), "utf8");
  expect(src).toContain("getReplyDrafts(HELD_BUYER_READ)");
});

// 2026-12-17, Matt: Needs you holds only a yes, an offer that didn't go out, and proof of funds or paper.
test("the Offers chip counts only what is still on Needs you, never a held bot reply or a price the agent waits on", () => {
  const needs = [
    { contactId: "y", kind: "yes", reason: "writing_up" },
    { contactId: "f", kind: "paper", reason: "proof_of_funds" },
    { contactId: "p", kind: "price", reason: "number_owed" },
    { contactId: "h", kind: "paper", reason: "held_reply" },
    { contactId: "l", kind: "paper", reason: "lane" },
  ];
  const held = [{ contactId: "q", reason: "needs a person: reads like a machine" }];
  expect(shellNeedCounts(needs, { heldReplies: held }).offers).toBe(2);
});
