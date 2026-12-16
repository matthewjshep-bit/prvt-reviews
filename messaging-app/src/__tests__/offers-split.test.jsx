import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import OfferRail from "../OfferRail.jsx";
import OfferPane from "../OfferPane.jsx";
import { offerPaneItem, railStep, splitKey } from "../offers-split.js";
import { rowTargets } from "../work-queue.js";

const offer = (over = {}) => ({
  id: "o1", contactId: "c1", contactName: "Dana Reyes", address: "12 Elm St, Renton, WA 98055", cashAmount: 385000,
  status: "sent", statusAt: "2026-09-12T18:00:00Z", createdAt: "2026-09-12T17:00:00Z", sends: [{ ts: "2026-09-12T18:00:00Z" }],
  nextFollowUp: { at: "2026-10-05T16:00:00Z", kind: "offer_nudge", label: "Nudge · day 7", who: "machine", reason: "" },
  ...over,
});

test("opening an offer shrinks the list to a rail with street, agent, our number, status and next step", () => {
  const rows = [offer(), offer({ id: "o2", contactId: "c2", contactName: "Sam Lee", address: "9 Oak Ave, Kent, WA", cashAmount: 410000, status: "countered" })];
  const html = renderToStaticMarkup(<OfferRail rows={rows} selectedId="o2" ctx={{ now: Date.parse("2026-10-03T18:00:00Z") }} />);
  for (const s of ["12 Elm St", "Dana Reyes", "$385,000", "Sent", "Automatic · follow-up text Mon", "9 Oak Ave", "Sam Lee", "$410,000", "Countered"]) expect(html).toContain(s);
  expect(html).toContain(">12 Elm St</span>");              // the street shows; the whole address is the tooltip
  expect(html.match(/aria-current="true"/g)?.length).toBe(1);
  expect(html.indexOf("12 Elm St")).toBeLessThan(html.indexOf("9 Oak Ave"), "the list's order");
});

test("the rail walks the rows the table showed, in its order, and starts at the top when the open one left it", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(railStep(rows, "b", 1)).toBe("c");
  expect(railStep(rows, "b", -1)).toBe("a");
  expect(railStep(rows, "c", 1)).toBe(null);
  expect(railStep(rows, "a", -1)).toBe(null);
  expect(railStep(rows, "gone", 1)).toBe("a");
  expect(railStep([], "a", 1)).toBe(null);
});

test("keys don't move the rail while a window or menu is open, and Esc there doesn't close the split", () => {
  const ev = (key, target = { tagName: "BODY" }) => ({ key, target });
  const none = { querySelector: () => null };
  const modal = { querySelector: () => ({}) };
  expect(splitKey(ev("j"), { doc: none })).toBe("next");
  expect(splitKey(ev("k"), { doc: none })).toBe("prev");
  expect(splitKey(ev("Escape"), { doc: none })).toBe("close");
  expect(splitKey(ev("r"), { doc: none })).toBe("reply");
  expect(splitKey(ev("d"), { doc: none })).toBe(null, "no dismiss on Offers");
  expect(splitKey(ev("j"), { doc: modal })).toBe(null);
  expect(splitKey(ev("Escape"), { doc: modal })).toBe(null);
  expect(splitKey(ev("j"), { doc: none, blocked: true })).toBe(null, "the Send window is open");
  expect(splitKey(ev("Escape", { tagName: "TEXTAREA" }), { doc: none })).toBe(null, "typing a reply");
  expect(splitKey(ev("j", { tagName: "TEXTAREA" }), { doc: none })).toBe(null);
});

test("an offer opened from the list gets the same reply box a Today row would: their newest open draft", () => {
  const drafts = [
    { id: "d1", contactId: "c1", status: "sent", createdAt: "2026-09-20T00:00:00Z" },
    { id: "d2", contactId: "c1", status: "draft", createdAt: "2026-09-21T00:00:00Z", party: "agent" },
    { id: "d3", contactId: "c9", status: "draft", createdAt: "2026-09-22T00:00:00Z" },
  ];
  const t = rowTargets(offerPaneItem(offer()), drafts);
  expect(t.contactId).toBe("c1");
  expect(t.offerId).toBe("o1");
  expect(t.draft?.id).toBe("d2");
  expect(t.party).toBe("agent");
});

test("the offer pane has the person, the house, Send and the way back to the table, and no timeline strip or Bot menu", () => {
  const o = offer();
  const bodies = {
    offer: { ...o, arv: 560000, repairs: 60000 }, siblings: [o], thread: { messages: [], more: false }, coach: { proposals: [], taught: [] },
    timeline: { moments: [{ at: "2026-09-12T18:00:00Z", kind: "sent", label: "offer sent", who: "us" }], total: 1, next: o.nextFollowUp, bot: { held: false, pace: "normal", conversationEnabled: true } },
    drafts: [], sendsEnabled: false,
  };
  const html = renderToStaticMarkup(<OfferPane offer={o} index={2} total={14} onPrev={() => {}} onNext={() => {}} onClose={() => {}} bodies={bodies} />);
  for (const s of ["Dana Reyes", "· 12 Elm St", "3 of 14", "> Send</button>", 'aria-label="Back to the table"', "Edit offer", "Change status", 'aria-label="More"']) {
    expect(html).toContain(s);
  }
  // Details is in ⋯ now (Matt, 2026-10-18); the strip and the Bot menu are gone.
  expect(html).not.toMatch(/>\s*Details\s*</);
  expect(html).not.toContain("offer sent");
  expect(html).not.toContain('aria-label="Bot:');
  expect(html).toContain("The bot has nothing drafted");   // the reply box, as on Today
});

// 2026-11-23 audit: an edit unmounted the table, and the tab and search
// started over when Matt came back.
test("a reload keeps the tab and the search Matt was on", async () => {
  const { readTableParams, tableParamsSearch } = await import("../offers-split.js");
  const s = tableParamsSearch("?location_id=L1&view=history", { tab: "active", q: "elm" });
  expect(s).toBe("?location_id=L1&view=history&filter=active&q=elm");
  expect(readTableParams(s)).toEqual({ tab: "active", older: false, q: "elm" });
  expect(readTableParams("?filter=bogus")).toEqual({ tab: null, older: false, q: "" });
  // A key from before the four tabs opens the tab its rows are in now.
  expect(readTableParams("?filter=olddraft")).toEqual({ tab: "notsent", older: true, q: "" });
  expect(tableParamsSearch(s, { tab: null, q: "" })).toBe("?location_id=L1&view=history");
});

// Audit 2026-12-10 (UX7, UX10-F3): a draft Matt had to price opened the
// editor alone, so reading what the agent said took a trip to GHL.
test("a draft somebody is waiting on opens in the split beside the thread; other drafts open the editor", async () => {
  const { opensInSplit } = await import("../offers-split.js");
  expect(opensInSplit(offer({ status: "draft", needsMatt: { kind: "price" } }))).toBe(true);
  expect(opensInSplit(offer({ status: "draft", heldReply: { text: "Any news?" } }))).toBe(true);
  expect(opensInSplit(offer({ status: "draft" }))).toBe(false);
  expect(opensInSplit(offer({ status: "new" }))).toBe(true);
  expect(opensInSplit(offer())).toBe(true);
});

// Review 2026-11-23: the table kept its tab in ?tab=, which the deal window
// also uses for its own tabs, so one could open the other's.
test("the deal window's tab and the table's tab don't read each other's", async () => {
  const { readTableParams, tableParamsSearch } = await import("../offers-split.js");
  expect(readTableParams("?tab=needs")).toEqual({ tab: null, older: false, q: "" });
  expect(tableParamsSearch("?tab=buyers", { tab: "active", q: "" })).toBe("?tab=buyers&filter=active");
  expect(tableParamsSearch("?tab=buyers&filter=active", { tab: null, q: "" })).toBe("?tab=buyers");
});
