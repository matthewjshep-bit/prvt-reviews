// offers-split.js — what the Offers list keeps in the address (its tab, its
// type filter, its search, and the offer a link names), and the stand-in row
// the offer pane reads. Pure, so they are pinned by tests.
//
// The page had a split view until 2026-12-31 (the list shrunk to a rail, the
// offer and its conversation beside it). A row opens the offer editor now, so
// the rail's keys and steps are gone; the name of this file stayed.

import { TABLE_PARAMS } from "./app-nav.js";
import { tabFromKey } from "./offer-place.js";
import { OFFER_TYPES } from "@shared/offer-type.js";

const [FILTER_PARAM, SEARCH_PARAM, TYPE_PARAM] = TABLE_PARAMS;

/**
 * offerPaneItem(offer) → a Today-row stand-in the pane's parts read
 * (PaneParts.jsx): who, which offer, which house. No ops, no group.
 */
export function offerPaneItem(o) {
  return {
    id: `offer:${o?.id}`, kind: "offer", severity: "fyi", group: "yours",
    contactId: o?.contactId || null, contactName: o?.contactName || "",
    offerId: o?.id || null, address: o?.address || "", title: "", detail: "", ops: [],
  };
}

/**
 * The offer a link names, in `?offer=<id>` (not `?offer_id=`, the full-page
 * editor's): the list opens it in the editor over the list, and closing the
 * editor takes it out of the address.
 */
export const readOfferParam = () => {
  try { return new URLSearchParams(window.location.search).get("offer") || null; } catch { return null; }
};
export const writeOfferParam = (id) => {
  try {
    const p = new URLSearchParams(window.location.search);
    if (id) p.set("offer", id); else p.delete("offer");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${p}`);
  } catch { /* the GHL iframe can refuse history calls */ }
};

/**
 * The list's slice, kept in the URL (2026-11-23 audit, edit-leaves-the-
 * table): `?filter=` the tab, `?type=` the offer type, `?q=` the search. A
 * reload, or Back from a page under More, lands on the same slice. A key from
 * an older page opens the tab its rows are in now (offer-place.js tabFromKey);
 * an unknown tab or type reads as none. Not `?tab=`: the deal window keeps its
 * own tab there (DealsView.jsx).
 *
 * readTableParams(search) → { tab, type, q }
 * tableParamsSearch(search, { tab, type, q }) → the search string with them set
 */
export function readTableParams(search = "") {
  const p = new URLSearchParams(search);
  const type = p.get(TYPE_PARAM) || "";
  return { tab: tabFromKey(p.get(FILTER_PARAM) || ""), type: OFFER_TYPES.includes(type) ? type : null, q: (p.get(SEARCH_PARAM) || "").slice(0, 200) };
}
export function tableParamsSearch(search = "", { tab = null, type = null, q = "" } = {}) {
  const p = new URLSearchParams(search);
  if (tab) p.set(FILTER_PARAM, tab); else p.delete(FILTER_PARAM);
  if (type) p.set(TYPE_PARAM, type); else p.delete(TYPE_PARAM);
  if (q && q.trim()) p.set(SEARCH_PARAM, q); else p.delete(SEARCH_PARAM);
  return `?${p}`;
}
export const writeTableParams = (state) => {
  try {
    const next = tableParamsSearch(window.location.search, state);
    if (next !== `?${new URLSearchParams(window.location.search)}`) window.history.replaceState(window.history.state, "", `${window.location.pathname}${next}`);
  } catch { /* the GHL iframe can refuse history calls */ }
};
