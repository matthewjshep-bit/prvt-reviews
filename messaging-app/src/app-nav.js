// app-nav.js — one shell for the whole console, and one list of its pages.
//
// Two pills (Offers · Deals), a More menu of plain items, and the tabs inside
// Automation and Reports. Every name a page goes by comes from here: the
// menu, the page's title and the browser tab, so they can't drift apart again
// (2026-12-16: seven of the eight More pages changed name on the way in).
//
// The Luxury pill is gone (Matt, 2026-12-30: "going to phase out the luxury
// tab and just use the filters in offers"). Luxury offers are on Offers, under
// its Luxury type filter. The pages that were inside Luxury are under More,
// unchanged: Sellers, Builders and the Lot finder.
//
// A "lane" is which book a page shows, and it is the path:
//   agents  /        every offer; and every page under More but the three below
//   luxury  /luxury  Sellers, Builders, the Lot finder, and a new lot offer
//   all     /deals   every deal, both kinds
//
// View keys never change, only what they are called: GHL menu links, Slack
// posts and bookmarks use them. A key that retired opens the page that took
// its place (RENAMED), and an old path is sent here by links.js movedTo:
// /luxury with no page named was the Luxury pill's first page, and opens
// Offers with the Luxury filter on.
// Pure, so the routing is tested without a browser.

export const PILLS = [
  { key: "offers", label: "Offers", lane: "agents", view: "history", about: "Every offer, by how far along it is. Filter by type; click one to open it." },
  { key: "deals", label: "Deals", lane: "all", view: "deals", about: "Houses under contract: find the buyer, then get to closing." },
];

// The pages that were the Luxury pill's. "buyers" is Builders (the buyer list
// is "book"), so old links still land; "sellers" was "history" on /luxury.
export const SELLERS = { view: "sellers", label: "Sellers", lane: "luxury", about: "Lot owners who answered, each with our offer and where it stands." };
export const BUILDERS = { view: "buyers", label: "Builders", lane: "luxury", about: "Who builds or buys lots, by neighborhood." };
export const LOT_FINDER = { view: "lots", label: "Lot finder", lane: "luxury", about: "Where the app looks for lots, and who it writes to." };

export const AUTOMATION_TABS = [
  { view: "advanced", label: "On & off" },
  { view: "followup", label: "Scheduled & sent" },
  { view: "agents", label: "Agent texts" },
  { view: "investors", label: "Buyer texts" },
  { view: "bot", label: "Bot replies" },
];
export const REPORT_TABS = [
  { view: "flow", label: "Activity" },
  { view: "line", label: "Results" },
];
// Never used so far (none added, texts off), so it has no tab: Automation →
// Agent texts links to it, and its old links still open it.
export const GATEKEEPERS = { view: "gatekeepers", label: "Attorneys, title & escrow" };

// The More menu. "buyers" is Builders, so the buyer list is "book".
export const MORE = [
  { view: "book", label: "Buyers", about: "Everyone who might buy our deals, and what they look for." },
  SELLERS, BUILDERS, LOT_FINDER,
  { view: "advanced", label: "Automation", about: "What the app does by itself. Work for you is on Offers and Deals.", tabs: AUTOMATION_TABS, also: [GATEKEEPERS] },
  { view: "flow", label: "Reports", about: "What came in, what went out, and what we made.", tabs: REPORT_TABS },
  { view: "settings", label: "Settings", about: "Your company, pricing, contracts, alerts and connections." },
];
export const COMPANION_LABEL = "Side window for GoHighLevel";

// Views that moved or were retired, under any name they have had.
const RENAMED = {
  overview: "agents",
  outreach: "agents",
  controls: "advanced",
  conversation: "bot",
  activity: "flow",
  lessons: "line",
  import: "book",
  dispo: "book",
};

const viewsOf = (m) => [m.view, ...(m.tabs || []), ...(m.also || [])].map((t) => t.view || t);
// Which lane a page lives in. The offer form ("new") opens in the lane it was
// asked for in: on /luxury it starts a lot offer.
const LANE_OF = {
  deals: "all",
  ...Object.fromEntries(MORE.flatMap((m) => viewsOf(m).map((v) => [v, m.lane || "agents"]))),
};
const FIRST = { agents: "history", all: "deals" };
const FORM_LANES = ["agents", "luxury", "all"];

export const laneOfPath = (pathname = "") =>
  /^\/luxury(\/|$)/.test(pathname) ? "luxury" : /^\/deals(\/|$)/.test(pathname) ? "all" : "agents";

export const pathForLane = (lane) => (lane === "luxury" ? "/luxury" : lane === "all" ? "/deals" : "/");

/**
 * resolveView(lane, view) → { lane, view } — a page that exists. A page that
 * lives in one lane opens there whatever lane asked; anything unknown opens
 * Offers, or Deals on /deals. /luxury has no first page of its own any more:
 * what was there is Offers with the Luxury filter (links.js movedTo sets it).
 */
export function resolveView(lane = "agents", view = "") {
  const v = RENAMED[view] || view || "";
  if (LANE_OF[v]) return { lane: LANE_OF[v], view: v };
  if (v === "new") return { lane: FORM_LANES.includes(lane) ? lane : "agents", view: v };
  const l = FIRST[lane] ? lane : "agents";
  return { lane: l, view: FIRST[l] };
}

/** routeOf(pathname, search) → { lane, view } for the page as loaded. */
export function routeOf(pathname = "/", search = "") {
  const p = new URLSearchParams(search);
  const view = p.get("view") || "";
  // The buyer list sat inside Buyer texts until 2026-12-16, and its links say so.
  if (view === "investors" && (p.get("scope") || p.get("who"))) return resolveView("agents", "book");
  return resolveView(laneOfPath(pathname), view);
}

/**
 * startOf(pathname, search) → { route, offerId, formContactId, drawerId }
 * What a link opens on first load:
 *   offerId        ?offer_id= (the note on a GHL contact): that offer in the
 *                  editor, unless the link names another page
 *   formContactId  ?contact_id= with the form or an offer: fills in the person
 *   drawerId       ?contact= (Slack), or ?contact_id= on its own (the app link
 *                  saved on a GHL contact): that person's record
 */
export function startOf(pathname = "/", search = "") {
  const p = new URLSearchParams(search);
  const route = routeOf(pathname, search);
  const named = p.get("view") || "";
  const toEditor = named === "new" || (!named && route.lane !== "all");
  const offerId = toEditor ? p.get("offer_id") || "" : "";
  const contactId = p.get("contact_id") || "";
  const toForm = named === "new" || Boolean(offerId);
  return { route, offerId, formContactId: toForm ? contactId : "", drawerId: p.get("contact") || (!named && !offerId ? contactId : "") };
}

/** urlFor({ lane, view }, search) → the URL for that page, other params kept. */
export function urlFor({ lane, view }, search = "") {
  const p = new URLSearchParams(search);
  p.set("view", view);
  return `${pathForLane(lane)}?${p}`;
}

// The companion window beside GHL (CompanionView.jsx) is its own page at
// /contact. The extension finds its tab by that path, so the shell never
// rewrites it.
export const isCompanionPath = (pathname = "") => /^\/contact(\/|$)/.test(pathname);

// The Offers table's slice in the URL (offers-split.js): ?filter= the tab,
// ?q= the search, ?type= the offer type. They belong to one lane's table.
export const TABLE_PARAMS = ["filter", "q", "type"];
// What one page reads for itself. Carried to the next page they come back to
// bite: a reload on Deals reopened the offer a GHL note had opened, and the
// next deal opened on the last one's post-mortem.
const PAGE_PARAMS = ["offer", "offer_id", "contact_id", "deal_id", "confirm", "tab", "postmortem", "period", "stage", "scope", "who", "sort"];
const FORM_PARAMS = ["offer_id", "contact_id"];

/**
 * historyUrl(route, { pathname, search }, from, set) → the URL to put in
 * history for this page, or null to leave history alone (the companion
 * window). `from` is the page being left (none on first load, when the page
 * hasn't read its parameters yet): its own parameters stay behind, on its own
 * entry, so Back still lands on them. `set` adds or clears some ("" clears).
 * The location and the key are never touched: without them there is no app.
 */
export function historyUrl(route, { pathname = "/", search = "" } = {}, from = null, set = {}) {
  if (isCompanionPath(pathname)) return null;
  const p = new URLSearchParams(search);
  const moved = from && (from.lane !== route.lane || from.view !== route.view);
  if (moved) for (const k of PAGE_PARAMS) if (!(route.view === "new" && FORM_PARAMS.includes(k))) p.delete(k);
  if (from && from.lane !== route.lane) for (const k of TABLE_PARAMS) p.delete(k);
  for (const [k, v] of Object.entries(set)) if (v) p.set(k, v); else p.delete(k);
  return urlFor(route, `?${p}`);
}

/** Which pill lights for a page; null for a More page. */
export function activePill({ view }) {
  if (view === "deals") return "deals";
  if (view === "history" || view === "new") return "offers";
  return null;
}

/** The More menu's item a page sits under, or null. */
export const moreItem = (view) => MORE.find((m) => viewsOf(m).includes(view)) || null;

/**
 * pageOf(route, { editing }) → { title, about, tabs, under }: what a page is
 * called, the same on its menu item, its heading and the browser tab. `under`
 * is the tab a page without one is reached from.
 */
export function pageOf({ lane, view }, { editing = false } = {}) {
  if (view === "new") return { title: editing ? "Edit offer" : "New offer", about: "", tabs: [] };
  if (view === GATEKEEPERS.view) return { title: GATEKEEPERS.label, about: "", tabs: AUTOMATION_TABS, under: "agents" };
  const pill = PILLS.find((x) => x.key === activePill({ lane, view }));
  const m = pill || moreItem(view) || PILLS[0];
  return { title: m.label, about: m.about || "", tabs: m.tabs || [] };
}

export const documentTitle = (route, opts) => `${pageOf(route, opts).title} · Shep Flips`;

// What the pages' `only` filter is in each lane (shared/asset-type.js):
// Sellers shows luxury lots only; Offers and Deals show every kind.
export const laneFilter = (lane, isLuxuryLot) => (lane === "luxury" ? isLuxuryLot : null);
