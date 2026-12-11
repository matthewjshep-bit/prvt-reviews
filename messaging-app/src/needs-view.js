// needs-view.js — the GHL "Needs Matt" list on the rows Matt already works
// (2026-11-23 audit, nav-3 and offers-your-move-tab, narrowed by the review):
// not a new queue and not a default tab (Matt retired Today on 10-20 because
// it kept refilling), just the reason on the row it is about, and a count on
// the Offers and Deals pills that filters to those rows.
//
// The list is GET /api/dashboard/needs-matt, one cursor read per load:
// [{ contactId, kind: "yes"|"paper"|"price", offerId, why, passAt, where, name }].
// It is per agent; when it names an offer, the reason goes on that row (or
// the current row on its house), else on each of the agent's current rows.
//
// Since 2026-12-10 (audit UX10-F1) the broker also says where each item
// lands (`where`: a row on Offers, a live deal), and how many buyers' replies
// are held on a live deal, so the shell counts the header from this one list
// whichever page is open. The matching itself is shared/needs-where.js.
//
// Pure, so the matching and the counts are tested without the page.

export { attachNeeds, needsCounts, heldBuyerDrafts } from "@shared/needs-where.js";

/**
 * shellNeedCounts(needs, { reported, heldBuyers, heldBuyerDeals }) → { offers, deals, rows, nowhere, byDeal }
 *
 * The header's two chips, from the list alone:
 *   offers    items with a row on Offers, plus the ones with no row anywhere
 *             (they're listed under Offers' Needs you filter)
 *   deals     live deals waiting on you: one an item marks (`dealIds`) or one
 *             a buyer's reply is held on (`heldBuyerDeals`), each deal once,
 *             as the Deals filter counts them (2026-12-10 review)
 *   rows      of `offers`, how many have a row
 *   nowhere   the items with no offer and no live deal
 *   byDeal    `deals` counts deals; false from a broker that doesn't send the
 *             deal ids, where it's items on a deal plus held buyers
 * A broker that doesn't say `where` yet: the counts the pages reported.
 */
export function shellNeedCounts(needs = [], { reported = null, heldBuyers = 0, heldBuyerDeals = null } = {}) {
  const list = (needs || []).filter((n) => n?.contactId && n.kind);
  const held = Number(heldBuyers) > 0 ? Number(heldBuyers) : 0;
  if (list.some((n) => !n.where)) {
    return { offers: reported?.offers || 0, deals: (reported?.deals || 0) + held, rows: reported?.offers || 0, nowhere: [], byDeal: false };
  }
  const nowhere = list.filter((n) => !n.where.offers && !n.where.deals);
  const rows = list.filter((n) => n.where.offers).length;
  const byDeal = Array.isArray(heldBuyerDeals) && list.every((n) => !n.where.deals || Array.isArray(n.dealIds));
  const deals = byDeal
    ? new Set([...list.flatMap((n) => n.dealIds || []), ...heldBuyerDeals]).size
    : list.filter((n) => n.where.deals).length + held;
  return { offers: rows + nowhere.length, deals, rows, nowhere, byDeal };
}

/** The Offers chip's hover line: what its number is made of. */
export function offersChipTitle({ offers = 0, rows = 0, nowhere = [] } = {}) {
  if (!nowhere.length) return `${offers} on GHL's Needs Matt stage with a row on Offers: show just them`;
  return `${offers} on GHL's Needs Matt stage: ${rows} with a row on Offers, ${nowhere.length} with no offer or deal in the app. Show them`;
}

/** The Deals chip's hover line. */
export function dealsChipTitle({ deals = 0, byDeal = false } = {}, heldBuyers = 0) {
  const held = Number(heldBuyers) > 0 ? Number(heldBuyers) : 0;
  if (byDeal) return `${deals} live deal${deals === 1 ? "" : "s"} waiting on you (on GHL's Needs Matt stage, or a buyer's reply held): show just them`;
  const onStage = deals - held;
  if (!held) return `${deals} on GHL's Needs Matt stage with a live deal: show just them`;
  return `${onStage} on GHL's Needs Matt stage with a live deal, ${held} buyer${held === 1 ? "'s reply" : "s' replies"} held on one: show just them`;
}

const KIND_LABEL = { yes: "Approve", paper: "Paper", price: "Price it" };
export const needLabel = (n) => KIND_LABEL[n?.kind] || "Needs you";

/** "Tue 9am" — when the runner passes an unpriced house (Pacific, his clock). */
export function passWhen(at, now = Date.now()) {
  const t = Date.parse(at || "");
  if (!Number.isFinite(t)) return "";
  if (t <= now) return "now";
  const d = new Date(t);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: d.getUTCMinutes() ? "2-digit" : undefined, timeZone: "America/Los_Angeles" }).replace(" ", "").toLowerCase();
  const day = (x) => new Date(x).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" });
  if (day(t) === day(now)) return `today ${time}`;
  if (t - now < 6 * 86400000) return `${d.toLocaleDateString("en-US", { weekday: "short", timeZone: "America/Los_Angeles" })} ${time}`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
}

/** The pill's hover line: the why, and when the bot passes it if it will. */
export function needTitle(n, now = Date.now()) {
  if (!n) return "";
  const pass = n.passAt ? ` · the bot passes it ${passWhen(n.passAt, now)} unless you price it` : "";
  return `${n.why || "On the GHL Needs Matt stage"}${pass}`;
}

/* ---------- a buyer's reply held for you (2026-12-05) ---------- */

// The read (api.js getReplyDrafts): the buyers' open drafts on their own. The
// outbox's location-wide list stops at the newest 50 a status, and agents'
// drafts fill that in about a day and a half (2026-12-05 review), so a held
// buyer reply fell out of it while still held. heldBuyerDrafts puts each on
// its deal (shared/needs-where.js).
export const HELD_BUYER_READ = Object.freeze({ party: "investor", answers: true });
