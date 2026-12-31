// 2026-12-16: one list of pages names each one once, and every address any
// page ever had still lands.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AUTOMATION_TABS, MORE, PILLS, REPORT_TABS, TABLE_PARAMS, activePill, documentTitle, historyUrl, isCompanionPath, laneFilter, moreItem, pageOf, resolveView, routeOf, startOf, urlFor } from "../app-nav.js";
import { movedTo } from "../links.js";
import { dealUrl } from "../CompanionDeals.jsx";
import { NeedsChip } from "../ui.jsx";
import { Workspace } from "../Desk.jsx";

const labels = (list) => list.map((x) => x.label);

// 2026-12-30, Matt: the Luxury tab is phased out; its pages are under More.
test("the header has two pages, and More has the three lot pages with the four plain ones", () => {
  expect(labels(PILLS)).toEqual(["Offers", "Deals"]);
  expect(labels(MORE)).toEqual(["Buyers", "Sellers", "Builders", "Lot finder", "Automation", "Reports", "Settings"]);
  expect(labels(AUTOMATION_TABS)).toEqual(["On & off", "Scheduled & sent", "Agent texts", "Buyer texts", "Bot replies"]);
  expect(labels(REPORT_TABS)).toEqual(["Activity", "Results"]);
});

// Where each ?view= key lands, under any name it has had. GHL's menu, Slack
// posts, notes on contacts and bookmarks use these.
const A = (view) => ({ lane: "agents", view });
const LANDS = {
  history: A("history"), new: A("new"), settings: A("settings"),
  deals: { lane: "all", view: "deals" },
  sellers: { lane: "luxury", view: "sellers" }, buyers: { lane: "luxury", view: "buyers" }, lots: { lane: "luxury", view: "lots" },
  book: A("book"), dispo: A("book"), import: A("book"),
  advanced: A("advanced"), controls: A("advanced"), followup: A("followup"),
  agents: A("agents"), overview: A("agents"), outreach: A("agents"), gatekeepers: A("gatekeepers"),
  investors: A("investors"), bot: A("bot"), conversation: A("bot"),
  flow: A("flow"), activity: A("flow"), line: A("line"), lessons: A("line"),
};
test.each(Object.entries(LANDS))("?view=%s still lands on its page", (view, want) => {
  expect(routeOf("/", `?location_id=L1&view=${view}`)).toEqual(want);
  // A page that lives in one lane opens there from any path.
  if (!["history", "new"].includes(view)) for (const path of ["/luxury", "/deals"]) expect(routeOf(path, `?view=${view}`)).toEqual(want);
  // And its address, once the shell has tidied it, opens the same page.
  const url = new URL(historyUrl(want, { pathname: "/", search: `?location_id=L1&key=k&view=${view}` }), "http://x");
  expect(url.searchParams.get("location_id")).toBe("L1");
  expect(url.searchParams.get("key")).toBe("k");
  expect(routeOf(url.pathname, url.search)).toEqual(want);
});

// Every path the app has answered on, and where it ends up.
test.each([
  ["/", "", A("history")],
  ["/deals", "", { lane: "all", view: "deals" }],
  ["/luxury", "", A("history")],
  ["/luxury", "?view=history", A("history")],
  ["/luxury", "?view=sellers", { lane: "luxury", view: "sellers" }],
  ["/luxury", "?view=buyers", { lane: "luxury", view: "buyers" }],
  ["/luxury", "?view=lots", { lane: "luxury", view: "lots" }],
  ["/autopilot", "", A("advanced")],
  ["/autopilot", "?view=investors", A("investors")],
  ["/autopilot", "?view=lots", { lane: "luxury", view: "lots" }],
  ["/reports", "", A("flow")],
  ["/reports", "?view=line", A("line")],
  ["/reports", "?view=lessons", A("line")],
  ["/agents", "", A("agents")],
  ["/agents/", "?view=settings", A("agents")],
  ["/dispo", "", A("book")],
  ["/dispo", "?view=import", A("book")],
  ["/dispo", "?view=settings", A("book")],
  ["/dashboard", "", A("history")],
  ["/dashboard", "?view=tier1", A("history")],
  ["/dashboard", "?view=pipeline", A("history")],
  ["/dashboard", "?view=flow", A("flow")],
  ["/dashboard", "?view=conversation", A("bot")],
])("the old link %s%s still lands on a page, location kept", (path, search, want) => {
  const q = new URLSearchParams(search); q.set("location_id", "L1"); q.set("key", "k1");
  const moved = new URL(movedTo(path, `?${q}`) || `${path}?${q}`, "http://x");
  expect(routeOf(moved.pathname, moved.search)).toEqual(want);
  expect(moved.searchParams.get("location_id")).toBe("L1");
  expect(moved.searchParams.get("key")).toBe("k1");
});

test("an address with no page opens Offers, or Deals on /deals; a new offer on /luxury is still a lot offer", () => {
  expect(routeOf("/", "?view=nonsense")).toEqual(A("history"));
  expect(routeOf("/luxury", "?view=nonsense")).toEqual(A("history"));
  expect(routeOf("/luxury", "")).toEqual(A("history"));
  expect(resolveView("all", "history")).toEqual({ lane: "all", view: "deals" });
  expect(routeOf("/luxury", "?view=new")).toEqual({ lane: "luxury", view: "new" });
});

// The luxury sales plan's bookmark (?view=investors&scope=luxury) opened the
// buyer list inside Buyer texts; the list is its own page now.
test("a link to a slice of the buyer list opens the buyer list", () => {
  expect(routeOf("/", "?view=investors&scope=luxury")).toEqual(A("book"));
  expect(routeOf("/", "?view=investors&who=tier1")).toEqual(A("book"));
  expect(routeOf("/", "?view=investors")).toEqual(A("investors"));
});

test("a page is called the same on the menu, its heading and the browser tab", () => {
  for (const m of MORE) {
    const at = resolveView("agents", m.view);
    expect(at.lane).toBe(m.lane || "agents");
    expect(pageOf(at).title).toBe(m.label);
    expect(documentTitle(at)).toBe(`${m.label} · Shep Flips`);
    for (const t of m.tabs || []) { expect(moreItem(t.view)).toBe(m); expect(pageOf(A(t.view)).title).toBe(m.label); }
    expect(renderToStaticMarkup(<Workspace {...at} go={() => {}} />)).toContain(`<h1>${m.label.replace("&", "&amp;")}</h1>`);
  }
  expect(documentTitle(A("history"))).toBe("Offers · Shep Flips");
  expect(documentTitle({ lane: "all", view: "deals" })).toBe("Deals · Shep Flips");
  expect(documentTitle({ lane: "luxury", view: "lots" })).toBe("Lot finder · Shep Flips");
  expect(documentTitle({ lane: "luxury", view: "sellers" })).toBe("Sellers · Shep Flips");
  expect(documentTitle(A("new"))).toBe("New offer · Shep Flips");
  expect(documentTitle(A("new"), { editing: true })).toBe("Edit offer · Shep Flips");
  expect(documentTitle(A("gatekeepers"))).toBe("Attorneys, title & escrow · Shep Flips");
});

test("the tab you are on is marked, and the lot pages have a plain heading with no tabs of their own", () => {
  const html = renderToStaticMarkup(<Workspace lane="agents" view="followup" go={() => {}} />);
  expect(html).toMatch(/aria-current="page"[^>]*>Scheduled &amp; sent/);
  expect(html.match(/aria-current/g)).toHaveLength(1);
  const sellers = renderToStaticMarkup(<Workspace lane="luxury" view="sellers" go={() => {}} />);
  expect(sellers).toContain("<h1>Sellers</h1>");
  expect(sellers).not.toContain("<nav");
});

// 2026-12-30, Matt: Offers is tabs, a type filter, search and the list. Nothing else above the rows.
test("the Offers heading is its name and one line, with no button beside it", () => {
  const html = renderToStaticMarkup(<Workspace lane="agents" view="history" go={() => {}} />);
  expect(html).toContain("<h1>Offers</h1>");
  expect(html).not.toContain("<button");
});

test("the URL keeps the location and says which page shows", () => {
  expect(urlFor({ lane: "luxury", view: "lots" }, "?location_id=L1&view=history")).toBe("/luxury?location_id=L1&view=lots");
  expect(urlFor({ lane: "agents", view: "flow" }, "?location_id=L1")).toBe("/?location_id=L1&view=flow");
  expect(urlFor({ lane: "all", view: "deals" }, "?location_id=L1")).toBe("/deals?location_id=L1&view=deals");
});

test("the right pill lights, and a More page lights none", () => {
  expect(activePill(A("history"))).toBe("offers");
  expect(activePill(A("new"))).toBe("offers");
  expect(activePill({ lane: "all", view: "deals" })).toBe("deals");
  expect(activePill({ lane: "luxury", view: "lots" })).toBe(null);
  expect(activePill({ lane: "luxury", view: "new" })).toBe("offers");
  expect(moreItem("sellers").label).toBe("Sellers");
  expect(moreItem("lots").label).toBe("Lot finder");
  expect(activePill(A("flow"))).toBe(null);
  expect(moreItem("gatekeepers").label).toBe("Automation");
  expect(moreItem("history")).toBe(null);
});

// The app link saved on a GHL contact is ?contact_id= alone. It opened Offers
// and nothing else: the person it named was never shown.
test("the link on a GHL contact opens that person's record", () => {
  expect(startOf("/", "?location_id=L1&contact_id=c1")).toMatchObject({ route: A("history"), drawerId: "c1", formContactId: "", offerId: "" });
  expect(startOf("/", "?location_id=L1&contact=c1")).toMatchObject({ drawerId: "c1", formContactId: "" });
});

test("the link on a GHL note opens that offer in the editor, and a blank form's link fills in the person", () => {
  expect(startOf("/", "?offer_id=o1&contact_id=c1")).toMatchObject({ offerId: "o1", formContactId: "c1", drawerId: "" });
  expect(startOf("/", "?view=new&contact_id=c1")).toMatchObject({ route: A("new"), offerId: "", formContactId: "c1", drawerId: "" });
  expect(startOf("/", "?view=new&offer_id=o1")).toMatchObject({ offerId: "o1" });
});

// A reload on Deals reopened the offer a GHL note had opened an hour before.
test("an offer id left in the address never reopens the editor over another page", () => {
  expect(startOf("/deals", "?view=deals&offer_id=o1").offerId).toBe("");
  expect(startOf("/", "?view=history&offer_id=o1").offerId).toBe("");
});

// The side window's "Deal" link names the offer, the page and the deal at once.
test("the Deal link in the side window opens that deal on Deals, never the offer form", () => {
  const u = new URL(dealUrl("d1"), "http://app.test");
  const start = startOf(u.pathname, u.search);
  expect(start).toMatchObject({ route: { lane: "all", view: "deals" }, offerId: "", drawerId: "" });
  const at = new URL(historyUrl(start.route, { pathname: u.pathname, search: u.search }), "http://app.test");
  expect(at.pathname).toBe("/deals");
  expect(at.searchParams.get("deal_id")).toBe("d1");
});

test("Offers and Deals show every kind of offer, a luxury lot too; Sellers shows only lots", () => {
  const isLux = (o) => o.lux;
  expect(laneFilter("agents", isLux)).toBe(null);
  expect(laneFilter("all", isLux)).toBe(null);
  expect(laneFilter("luxury", isLux)({ lux: true })).toBe(true);
  expect(laneFilter("luxury", isLux)({ lux: false })).toBe(false);
});

test("the Needs you chip shows a count and nothing when nobody is waiting", () => {
  expect(renderToStaticMarkup(<NeedsChip count={0} page="Offers" />)).toBe("");
  const html = renderToStaticMarkup(<NeedsChip count={3} page="Offers" />);
  expect(html).toContain("Needs you · ");
  expect(html).toContain("3");
});

// Review 2026-11-23: the shell rewrote the companion window's /contact URL
// to /?view=history on its first render, so the extension stopped finding
// the companion tab and a reload opened the whole console.
test("the companion window keeps its own address", () => {
  const loc = { pathname: "/contact", search: "?location_id=L1&key=K1" };
  expect(isCompanionPath("/contact")).toBe(true);
  expect(isCompanionPath("/contact/")).toBe(true);
  expect(isCompanionPath("/contacts")).toBe(false);
  expect(historyUrl(routeOf(loc.pathname, loc.search), loc)).toBe(null);
  expect(historyUrl({ lane: "agents", view: "history" }, loc, { lane: "luxury", view: "history" })).toBe(null);
  expect(historyUrl({ lane: "agents", view: "flow" }, { pathname: "/", search: "?location_id=L1" })).toBe("/?location_id=L1&view=flow");
});


// Review 2026-11-23: switching lanes wiped the Offers tab and search off the
// page being left, so Back from Luxury came back to a blank table.
test("going to another lane leaves the table's slice behind, and Back still has it", () => {
  const offers = { pathname: "/", search: "?location_id=L1&view=history&filter=sent&q=elm" };
  expect(historyUrl({ lane: "luxury", view: "sellers" }, { ...offers, search: `${offers.search}&type=seller` }, A("history"))).toBe("/luxury?location_id=L1&view=sellers");
  expect(TABLE_PARAMS).toEqual(["filter", "q", "type"]);
  // Within a lane (Offers → a More page and back) the slice rides along.
  expect(historyUrl(A("flow"), offers, A("history"))).toBe("/?location_id=L1&view=flow&filter=sent&q=elm");
  // The entry being left is never rewritten: only the new URL drops them.
  expect(offers.search).toContain("filter=sent");
});

test("what one page reads for itself stays behind when you leave it", () => {
  const deals = { pathname: "/deals", search: "?location_id=L1&key=k&view=deals&deal_id=d1&confirm=1&tab=money&postmortem=1&contact=c1" };
  expect(historyUrl(A("history"), deals, { lane: "all", view: "deals" })).toBe("/?location_id=L1&key=k&view=history&contact=c1");
  // On the first load nothing is being left: the page still has to read them.
  expect(historyUrl({ lane: "all", view: "deals" }, deals)).toContain("deal_id=d1");
  const offers = { pathname: "/", search: "?location_id=L1&view=history&offer=o1" };
  expect(historyUrl(A("new"), offers, A("history"), { offer_id: "o1", contact_id: "" })).toBe("/?location_id=L1&view=new&offer_id=o1");
  expect(historyUrl(A("history"), { pathname: "/", search: "?location_id=L1&view=new&offer_id=o1" }, A("new"), { offer: "o1" })).toBe("/?location_id=L1&view=history&offer=o1");
});
