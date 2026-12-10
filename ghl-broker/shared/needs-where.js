// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// needs-where.js — where each GHL "Needs Matt" item shows in the app, and
// which buyers' held replies wait on a live deal.
//
// Moved here from messaging-app/src/needs-view.js (2026-12-10 audit,
// UX10-F1): the header's chips were counted inside the Offers and Deals
// pages, so they read nothing until a page had mounted and went stale once it
// was left, and 4 of 24 items had no row anywhere. The broker now answers
// GET /api/dashboard/needs-matt with where each item lands, using these same
// rules the pages use, so the shell counts from one list.
//
// Pure: rows are the lean offer rows (shared/offer-status.js toListOffer).

import { annotateCurrent, houseKey } from "./current-offer.js";
import { isLuxuryLot } from "./asset-type.js";

/** A deal that is still going: promoted, not closed, not fallen through. */
export const liveDeal = (o) => Boolean(o?.deal) && !["closed", "fell_through"].includes(o.deal.stage);

/**
 * attachNeeds(rows, needs) → rows, a matched row carrying `needsMatt`. A
 * closed or fallen-through deal is never marked: nothing on it waits for you,
 * and counted nowhere it would still have shown under Offers' Needs you
 * filter (2026-12-10 review).
 */
export function attachNeeds(rows = [], needs = []) {
  const byContact = new Map();
  for (const n of needs || []) if (n?.contactId && n.kind) byContact.set(n.contactId, n);
  if (!byContact.size) return rows;
  const byId = new Map(rows.map((o) => [o.id, o]));
  // The row a need names, moved on to its house's current row when a newer
  // offer replaced it.
  const named = (n) => {
    const o = n.offerId ? byId.get(n.offerId) : null;
    if (!o) return null;
    return o.supersededBy?.id && byId.has(o.supersededBy.id) ? o.supersededBy.id : o.id;
  };
  const target = new Map([...byContact.values()].map((n) => [n.contactId, named(n)]));
  return rows.map((o) => {
    const n = o.contactId ? byContact.get(o.contactId) : null;
    if (!n || o.supersededBy || o.deal && !liveDeal(o) || o.status === "draft" && n.kind !== "price") return o;
    const t = target.get(o.contactId);
    if (t && t !== o.id) return o;
    return { ...o, needsMatt: n };
  });
}

/**
 * needsCounts(rows) → { offers, deals } — how many agents on the list have a
 * row on each page: a current offer that isn't a deal, a live deal.
 */
export function needsCounts(rows = []) {
  const offers = new Set();
  const deals = new Set();
  for (const o of rows) {
    if (!o?.needsMatt) continue;
    if (liveDeal(o)) deals.add(o.contactId);
    else if (!o.deal) offers.add(o.contactId);
  }
  return { offers: offers.size, deals: deals.size };
}

/**
 * needWhere(need, rows) → { offers, deals } — whether this one agent's item
 * has a row on Offers and a live deal on Deals, read off their own rows the
 * way the agents' pages read them (a luxury lot is the Luxury lane's).
 */
export function needWhere(need, rows = []) {
  const c = needsCounts(markedFor(need, rows));
  return { offers: c.offers > 0, deals: c.deals > 0 };
}

/**
 * needDealIds(need, rows) → the ids of the live deals this item marks on the
 * Deals page, so the header counts deals, as Deals' own filter does.
 */
export function needDealIds(need, rows = []) {
  return markedFor(need, rows).filter((o) => o.needsMatt && liveDeal(o)).map((o) => o.id);
}

function markedFor(need, rows) {
  const mine = (rows || []).filter((o) => o && o.contactId === need?.contactId && !isLuxuryLot(o));
  return attachNeeds(annotateCurrent(mine), [need]);
}

/* ---------- a buyer's reply held for you (2026-12-05) ---------- */

// The 2026-12-05 audit (UX-2): a buyer's price pushback on the only live
// house deal was held for a person and showed nowhere. Needs Matt leaves
// buyers out on purpose (shared/needs-matt.js), and Deals only read it. One
// read of the open drafts (GET /api/offers/automations/conversation) puts it
// on the deal. Display only: the gates and the hold are unchanged.

const sameHouse = (a, b) => Boolean(a && b) && houseKey(a) === houseKey(b);

// A draft the machine started (a blast it couldn't schedule, a retry, a deal
// text) carries an `outbound` object. It waits for you too, but nobody wrote
// to us: it is not a buyer's reply.
const machineStarted = (d) => Boolean(d?.outbound && typeof d.outbound === "object" && !Array.isArray(d.outbound));

/**
 * heldBuyerDrafts(deals, drafts) → Map offerId → [draft]
 *
 * A buyer's reply the bot is holding (`party` investor, `status` draft, not
 * one the machine started), on each live deal that buyer is on. A draft names
 * no offer: when its house is one of their live deals it goes on that one,
 * else on all of them.
 */
export function heldBuyerDrafts(deals = [], drafts = []) {
  const out = new Map();
  const live = (deals || []).filter(liveDeal);
  for (const d of drafts || []) {
    if (d?.party !== "investor" || d.status !== "draft" || !d.contactId || machineStarted(d)) continue;
    const theirs = live.filter((o) => (o.deal.investors || []).some((i) => i?.contactId === d.contactId));
    const here = theirs.filter((o) => sameHouse(o.address, d.propertyAddress));
    for (const o of here.length ? here : theirs) out.set(o.id, [...(out.get(o.id) || []), d]);
  }
  return out;
}

/**
 * heldOnAgentDeals(deals, drafts) → { buyers, dealIds } — the buyers' held
 * replies the header's Deals chip counts. That chip opens the agents' deals,
 * which leave luxury lots to the Luxury lane, so a reply held on a luxury lot
 * isn't counted (2026-12-10 review): the chip read 1 and its filter showed
 * none. `dealIds` are the deals a held reply sits on.
 */
export function heldOnAgentDeals(deals = [], drafts = []) {
  const mine = (deals || []).filter((o) => o && !isLuxuryLot(o));
  return { buyers: heldBuyerCount(mine, drafts), dealIds: [...heldBuyerDrafts(mine, drafts).keys()] };
}

/** heldBuyerCount(deals, drafts) → how many buyers have a held reply on a live deal. */
export function heldBuyerCount(deals = [], drafts = []) {
  const who = new Set();
  for (const list of heldBuyerDrafts(deals, drafts).values()) for (const d of list) who.add(d.contactId);
  return who.size;
}
