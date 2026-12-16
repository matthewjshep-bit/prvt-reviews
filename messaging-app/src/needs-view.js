// needs-view.js — GHL's "Needs Matt" list in the app's words: the header's two
// counts, and what each item asks for.
//
// The list is GET /api/dashboard/needs-matt, one cursor read per load:
// [{ contactId, kind: "yes"|"paper"|"price", reason, offerId, address, why, passAt, where, dealIds, name }],
// with the agents' replies held for a person beside it (`heldReplies`). It is
// per agent; which offer each one lands on is offer-place.js needsYou (Offers)
// and shared/needs-where.js (Deals, and the broker's `where`).
//
// Pure, so the words and the counts are tested without the page.

export { attachNeeds, needsCounts, heldBuyerDrafts } from "@shared/needs-where.js";

/**
 * shellNeedCounts(needs, { reported, heldBuyers, heldBuyerDeals, heldReplies, dealsWaiting }) → { offers, deals, byDeal }
 *
 * The header's two chips:
 *   offers   the number on Offers → Needs you, as that page reported it
 *            (`reported.offers`). Until it has opened this session, what the
 *            two lists alone say: everyone on Needs Matt plus everyone whose
 *            reply is held, each person once. Never a read of the whole book.
 *   deals    live deals waiting on you, each once: one an item marks
 *            (`dealIds`), one a buyer's reply is held on (`heldBuyerDeals`),
 *            one whose next step is yours (`dealsWaiting`)
 *   byDeal   `deals` counts deals; false from a broker that doesn't send the
 *            deal ids, where it's items on a deal plus held buyers
 */
export function shellNeedCounts(needs = [], { reported = null, heldBuyers = 0, heldBuyerDeals = null, heldReplies = [], dealsWaiting = [] } = {}) {
  const list = (needs || []).filter((n) => n?.contactId && n.kind);
  // An item whose only place is a live deal is the Deals page's.
  const here = list.filter((n) => !n.where || n.where.offers || !n.where.deals);
  const people = new Set([...here, ...(heldReplies || [])].map((x) => x?.contactId).filter(Boolean));
  const offers = reported?.offers ?? people.size;
  const byDeal = Array.isArray(heldBuyerDeals) && list.every((n) => !n.where?.deals || Array.isArray(n.dealIds));
  const ids = new Set([...list.flatMap((n) => n.dealIds || []), ...(heldBuyerDeals || []), ...(dealsWaiting || [])]);
  const deals = byDeal ? ids.size : Math.max(ids.size, list.filter((n) => n.where?.deals).length + (Number(heldBuyers) > 0 ? Number(heldBuyers) : 0));
  return { offers, deals, byDeal };
}

/** The Offers chip's hover line. */
export const offersChipTitle = ({ offers = 0 } = {}) => `${offers} on Offers need${offers === 1 ? "s" : ""} a person: show them`;

/** The Deals chip's hover line. */
export const dealsChipTitle = ({ deals = 0 } = {}) => `${deals} live deal${deals === 1 ? "" : "s"} waiting on you: show just ${deals === 1 ? "it" : "them"}`;

// What to do about one item, by the reason the broker gives it
// (shared/needs-matt.js needsMattReason), else by its kind.
const BY_REASON = {
  approve: "Approve price",
  writing_up: "Send terms", quotes_terms: "Send terms", paper_ask: "Send terms",
  terms_call: "Call or reply", counter_call: "Call or reply",
};
const BY_ROW = { approve_number: "Approve price", undelivered: "Call or reply" };
/** needLabel(need) → the button: "Price it", "Approve price", "Send terms", "Call or reply", "Reply". */
export function needLabel(n) {
  if (n?.kind === "price") return "Price it";
  // An item stored before the broker kept the reason still says it in words.
  return BY_REASON[n?.reason] || BY_ROW[n?.rowKind] || (/: send the terms$/.test(n?.why || "") ? "Send terms" : "Reply");
}

const sentence = (s) => { const t = String(s || "").trim(); return t && t[0].toUpperCase() + t.slice(1); };
/**
 * needWhy(need) → the broker's one line, without what the row already shows:
 * the house, and "price it" beside a button that says Price it.
 */
export function needWhy(n) {
  const why = String(n?.why || "").trim();
  if (!why) return "On GoHighLevel's Needs Matt list";
  const bare = why.replace(/^Price it(?: on [^:]*)?: /, "").replace(/: price it or pass$/, "")
    .replace(/^the engine has (\S+) \(grade \S+\) on the draft; (.*)$/, "$2. Suggested price $$$1");
  return sentence(bare).replace(/approve the number in Offers → [^,]+, then the machine asks for the write-up$/, "approve the number, then we ask them to write it up");
}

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
  const pass = n.passAt ? ` · passes automatically ${passWhen(n.passAt, now)} unless you price it` : "";
  return `${n.why || "On GoHighLevel's Needs Matt list"}${pass}`;
}

/* ---------- a buyer's reply held for you (2026-12-05) ---------- */

// The read (api.js getReplyDrafts): the buyers' open drafts on their own. The
// outbox's location-wide list stops at the newest 50 a status, and agents'
// drafts fill that in about a day and a half (2026-12-05 review), so a held
// buyer reply fell out of it while still held. heldBuyerDrafts puts each on
// its deal (shared/needs-where.js).
export const HELD_BUYER_READ = Object.freeze({ party: "investor", answers: true });
