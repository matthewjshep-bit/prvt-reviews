// links.js — links between pages that open on their own (the companion at
// /contact, an old GHL menu link). The console is one shell (app-nav.js), so
// most moves are in-page. A link to another page is a full load: carry the
// location scope, drop view-local params (?stage=, ?contact=).

export function appHref(path, view) {
  try {
    const cur = new URLSearchParams(window.location.search);
    const p = new URLSearchParams();
    for (const k of ["location_id", "key"]) if (cur.get(k)) p.set(k, cur.get(k));
    if (view) p.set("view", view);
    return `${path}?${p}`;
  } catch {
    return view ? `${path}?view=${view}` : path;
  }
}

// Paths that were separate apps until 2026-11-23. GHL menu links and
// bookmarks still say them; each lands on the page that does that job now.
// Other params (location_id, key, contact) ride along, and the shell
// (app-nav.js resolveView) opens a retired tab's successor.
const inShell = (fallback) => (view) => (view === "lots" ? ["/luxury", "lots"] : ["/", view || fallback]);
const MOVED_PAGES = [
  [/^\/autopilot(\/|$)/, inShell("advanced")],
  [/^\/reports(\/|$)/, inShell("flow")],
  [/^\/agents(\/|$)/, () => ["/", "agents"]],
  // The old Dispositions link is the buyer list, whatever tab it named.
  [/^\/dispo(\/|$)/, () => ["/", "book"]],
  // Anything under the old dashboard that has no page now opens Offers.
  [/^\/dashboard(\/|$)/, (view) => ({ flow: ["/", "flow"], dashboard: ["/", "flow"], conversation: ["/", "bot"] })[view] || ["/", "history"]],
  // The Luxury pill is gone (2026-12-31). Its first page, and its old
  // "history" address, open Offers with the Luxury filter on. A link that
  // names another page there (Sellers, Builders, the Lot finder, a new lot
  // offer) or one offer to edit stays where it is.
  [/^\/luxury(\/|$)/, (view, p) => ((view && view !== "history") || p.get("offer_id") ? null : ["/", "history", { type: "luxury" }])],
];

/** movedTo(pathname, search) → the URL that page lives at now, or null. */
export function movedTo(pathname = "", search = "") {
  const p = new URLSearchParams(search);
  for (const [rx, to] of MOVED_PAGES) {
    if (!rx.test(pathname)) continue;
    const dest = to(p.get("view"), p);
    if (!dest) return null;
    p.set("view", dest[1]);
    for (const [k, v] of Object.entries(dest[2] || {})) p.set(k, v);
    return `${dest[0]}?${p}`;
  }
  return null;
}

/**
 * dealHref(offerOrId, { fresh }) → "/deals?…": the standalone Deals page, opened on one
 * deal. `fresh` (a promote just made it) opens it to confirm its fee, dates
 * and kind (2026-11-23). Used where no shell view can take us there.
 */
export function dealHref(offerOrId, { fresh = false } = {}, search = typeof window !== "undefined" ? window.location.search : "") {
  const id = typeof offerOrId === "string" ? offerOrId : offerOrId?.id || "";
  const q = new URLSearchParams(search);
  q.delete("deal_id"); q.delete("confirm");
  if (id) q.set("deal_id", id);
  if (id && fresh) q.set("confirm", "1");
  const qs = q.toString();
  return `/deals${qs ? `?${qs}` : ""}`;
}
