import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import OfferPane from "../OfferPane.jsx";
import { offerPaneItem } from "../offers-split.js";
import { rowTargets } from "../work-queue.js";

const offer = (over = {}) => ({
  id: "o1", contactId: "c1", contactName: "Dana Reyes", address: "12 Elm St, Renton, WA 98055", cashAmount: 385000,
  status: "sent", statusAt: "2026-09-12T18:00:00Z", createdAt: "2026-09-12T17:00:00Z", sends: [{ ts: "2026-09-12T18:00:00Z" }],
  nextFollowUp: { at: "2026-10-05T16:00:00Z", kind: "offer_nudge", label: "Nudge · day 7", who: "machine", reason: "" },
  ...over,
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

test("the offer pane has the person, the house and Send, and no arrows, timeline strip or Bot menu", () => {
  const o = offer();
  const bodies = {
    offer: { ...o, arv: 560000, repairs: 60000 }, siblings: [o], thread: { messages: [], more: false }, coach: { proposals: [], taught: [] },
    timeline: { moments: [{ at: "2026-09-12T18:00:00Z", kind: "sent", label: "offer sent", who: "us" }], total: 1, next: o.nextFollowUp, bot: { held: false, pace: "normal", conversationEnabled: true } },
    drafts: [], sendsEnabled: false,
  };
  const html = renderToStaticMarkup(<OfferPane offer={o} bodies={bodies} />);
  for (const s of ["Dana Reyes", "· 12 Elm St", "> Send</button>", "Edit offer", "Change status", 'aria-label="More"']) {
    expect(html).toContain(s);
  }
  // Details is in ⋯ now (Matt, 2026-10-18); the strip and the Bot menu are gone.
  expect(html).not.toMatch(/>\s*Details\s*</);
  expect(html).not.toContain("offer sent");
  expect(html).not.toContain('aria-label="Bot:');
  expect(html).not.toMatch(/aria-label="(?:Next|Previous) offer"|\d+ of \d+/);
  expect(html).toContain("The bot has nothing drafted");   // the reply box, as on Today
});

// 2026-11-23 audit: an edit unmounted the table, and the tab and search
// started over when Matt came back.
test("a reload keeps the tab and the search Matt was on", async () => {
  const { readTableParams, tableParamsSearch } = await import("../offers-split.js");
  const s = tableParamsSearch("?location_id=L1&view=history", { tab: "active", q: "elm" });
  expect(s).toBe("?location_id=L1&view=history&filter=active&q=elm");
  expect(readTableParams(s)).toEqual({ tab: "active", type: null, q: "elm" });
  expect(readTableParams("?filter=bogus")).toEqual({ tab: null, type: null, q: "" });
  // A key from an older page opens the tab its rows are in now.
  expect(readTableParams("?filter=olddraft")).toEqual({ tab: "notsent", type: null, q: "" });
  expect(readTableParams("?filter=needs")).toEqual({ tab: "negotiating", type: null, q: "" });
  expect(tableParamsSearch(s, { tab: null, q: "" })).toBe("?location_id=L1&view=history");
});

// 2026-12-30, Matt: "the ability to filter offers by type". The filter is in the address too.
test("a reload keeps the type filter, and a type nobody has heard of is no filter", async () => {
  const { readTableParams, tableParamsSearch } = await import("../offers-split.js");
  const s = tableParamsSearch("?location_id=L1&view=history", { tab: "negotiating", type: "luxury", q: "" });
  expect(s).toBe("?location_id=L1&view=history&filter=negotiating&type=luxury");
  expect(readTableParams(s)).toEqual({ tab: "negotiating", type: "luxury", q: "" });
  expect(readTableParams("?type=seller").type).toBe("seller");
  expect(readTableParams("?type=condo").type).toBe(null);
  expect(tableParamsSearch(s, { tab: "negotiating", type: null, q: "" })).toBe("?location_id=L1&view=history&filter=negotiating");
});

// Review 2026-11-23: the table kept its tab in ?tab=, which the deal window
// also uses for its own tabs, so one could open the other's.
test("the deal window's tab and the table's tab don't read each other's", async () => {
  const { readTableParams, tableParamsSearch } = await import("../offers-split.js");
  expect(readTableParams("?tab=needs")).toEqual({ tab: null, type: null, q: "" });
  expect(tableParamsSearch("?tab=buyers", { tab: "active", q: "" })).toBe("?tab=buyers&filter=active");
  expect(tableParamsSearch("?tab=buyers&filter=active", { tab: null, q: "" })).toBe("?tab=buyers");
});
