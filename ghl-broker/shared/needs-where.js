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
import { inspectionDecision, resolveChecklist, plainItem, dueWords, ymdLabel, pacificYmd } from "./deal-checklist.js";
import { investorStatus, dealOutreachStopped } from "./offer-status.js";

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
 * has a row on Offers and a live deal on Deals, read off their own rows. A
 * luxury lot's offer is the Luxury page's; a luxury deal is on Deals with the
 * rest, since Deals shows every lane (2026-12-16).
 */
export function needWhere(need, rows = []) {
  const offers = needsCounts(markedFor(need, (rows || []).filter((o) => !isLuxuryLot(o)))).offers > 0;
  return { offers, deals: needDealIds(need, rows).length > 0 };
}

/**
 * needDealIds(need, rows) → the ids of the live deals this item marks on the
 * Deals page, so the header counts deals, as Deals' own filter does.
 */
export function needDealIds(need, rows = []) {
  return markedFor(need, rows).filter((o) => o.needsMatt && liveDeal(o)).map((o) => o.id);
}

function markedFor(need, rows) {
  const mine = (rows || []).filter((o) => o && o.contactId === need?.contactId);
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

/** heldBuyerCount(deals, drafts) → how many buyers have a held reply on a live deal. */
export function heldBuyerCount(deals = [], drafts = []) {
  const who = new Set();
  for (const list of heldBuyerDrafts(deals, drafts).values()) for (const d of list) who.add(d.contactId);
  return who.size;
}

/* ---------- the one next step on a deal (2026-12-16) ---------- */

// A deal's row had three alerts (the checklist's oldest item, the inspection
// chip, a red closing date) and no instruction, and two inspections had lapsed
// with nothing on the header. One rule answers "what do I do about this deal"
// for the row, the sort, the page's filter and the header's chip, so the chip
// can't say 2 while the filter shows none.

// A deal text that has gone out is given this long to be answered before the
// step is to find more buyers.
const ANSWER_DAYS = 3;
const DAY_MS = 86400000;
const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const salePrice = (deal) => Number(deal?.outcome?.price) || 0;

/**
 * dealNextStep(offer, { need, held, now }) → { key, text, tone, you, tab, title? } | null
 *
 * The first of these that is true. `need` is the Needs Matt item on the deal,
 * `held` the buyers' replies held on it. `you`: it waits on a person and has a
 * date or somebody waiting behind it, so it counts on the header and sorts
 * first (the first five). `tone` is how it reads: "late" | "you" | "todo" |
 * "wait". `tab` is where in the deal it is done. Null once the deal is over.
 *
 * The inspection step is inspectionDecision's, so pressing "Going ahead"
 * clears it. "Find buyers" is never said while texts are stopped.
 */
export function dealNextStep(offer, { need = null, held = [], now = Date.now() } = {}) {
  if (!liveDeal(offer)) return null;
  const deal = offer.deal;
  const you = (key, text, tab, more = {}) => ({ key, text, tone: "you", you: true, tab, ...more });
  const todo = (key, text, tab) => ({ key, text, tone: "todo", you: false, tab });
  const wait = (key, text) => ({ key, text, tone: "wait", you: false, tab: "buyers" });

  if (held?.length) {
    const who = [...new Set(held.map((d) => d.contactId))];
    const name = held[0].contactName || (deal.investors || []).find((i) => i?.contactId === held[0].contactId)?.name || "a buyer";
    return you("buyer_reply", who.length > 1 ? `Answer ${who.length} buyers` : `Answer ${name}`, "buyers", { tone: "late" });
  }
  if (need) return you("agent", clip(`Answer the agent${need.why ? `: ${need.why}` : ""}`, 90), "closing", { title: need.why || "", contactId: need.contactId });

  const insp = inspectionDecision(deal, { now });
  if (insp) {
    const past = insp.dueDays < 0;
    return you("inspection", past ? `Inspection ended ${insp.label}: extend it or call it off` : `Inspection ends ${insp.label}: decide`, "closing", past ? { tone: "late" } : {});
  }
  const closing = /^\d{4}-\d{2}-\d{2}$/.test(String(deal.closingDate || "")) ? deal.closingDate : "";
  if (closing && closing < pacificYmd(now)) return you("closing_passed", `Closing date passed ${ymdLabel(closing)}: closed, or a new date?`, "closing", { tone: "late" });
  // A short sale's closing waits on the lienholder (shared/pipeline.js closing_date_missing).
  if (!deal.closingDate && deal.datesFrom?.inspection !== "psa_short_sale") return you("closing_missing", "Set the closing date", "closing");

  const investors = (deal.investors || []).filter(Boolean);
  const stage = deal.stage || "under_contract";
  const on = investors.filter((i) => investorStatus(i.status) !== "passed");
  const stopped = Boolean(dealOutreachStopped(deal));
  if (stage === "under_contract" && !on.length && !stopped) {
    const last = Math.max(0, ...(deal.blasts || []).map((b) => Date.parse(b?.resumedAt || b?.at || "") || 0));
    if (last && now - last < ANSWER_DAYS * DAY_MS) return wait("texts_out", "Waiting on buyers: the deal texts are out or queued");
    return todo("find_buyers", last || investors.length ? "Find more buyers" : "Find buyers", "buyers");
  }
  const cl = resolveChecklist(deal, { now });
  if (stage === "buyer_found" && cl.items.some((i) => i.id === "assignment_signed" && !i.done)) return todo("assignment", "Get the assignment signed", "closing");
  if (stage === "assigned" && !salePrice(deal)) return todo("sale_price", "Add what the buyer paid", "closing");
  if (cl.next) return todo("checklist", [plainItem(cl.next.label), dueWords(cl.next)].filter(Boolean).join(" · "), "closing");
  if (stopped) return wait("stopped", "Texts stopped by you");
  const soft = on.find((i) => investorStatus(i.status) === "soft_commit");
  if (soft) return wait("soft_commit", `Waiting on ${soft.name || "a buyer"}: says yes, not signed`);
  return wait("buyers", stage === "under_contract" ? "Waiting on buyers" : "Waiting on closing");
}

/**
 * dealSteps(deals, { needs, drafts, now }) → Map offerId → { ...step, need, held }
 *
 * Every live deal's next step. A need that says which deals it marks
 * (`dealIds`, GET /api/dashboard/needs-matt) is taken at its word, so the page
 * and the header can't place it differently; one that doesn't is matched here.
 */
export function dealSteps(deals = [], { needs = [], drafts = [], now = Date.now() } = {}) {
  const held = heldBuyerDrafts(deals, drafts);
  const needOn = new Map();
  for (const n of needs || []) if (Array.isArray(n?.dealIds)) for (const id of n.dealIds) needOn.set(id, n);
  for (const o of attachNeeds(deals, (needs || []).filter((n) => !Array.isArray(n?.dealIds)))) if (o?.needsMatt && !needOn.has(o.id)) needOn.set(o.id, o.needsMatt);
  const out = new Map();
  for (const o of deals || []) {
    const need = needOn.get(o?.id) || null;
    const step = dealNextStep(o, { need, held: held.get(o?.id) || [], now });
    if (step) out.set(o.id, { ...step, need, held: held.get(o.id) || [] });
  }
  return out;
}

/** dealsWaiting(deals, ctx) → the ids of the live deals waiting on a person: what the header's Deals chip counts. */
export const dealsWaiting = (deals = [], ctx = {}) => [...dealSteps(deals, ctx)].filter(([, s]) => s.you).map(([id]) => id);
