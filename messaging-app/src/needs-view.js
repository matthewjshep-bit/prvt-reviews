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

import { pageWords } from "./page-words.js";

export { attachNeeds, needsCounts, heldBuyerDrafts } from "@shared/needs-where.js";

// What on GHL's Needs Matt list is still on Offers → Needs you (Matt,
// 2026-12-17: "the bot is inaccurately flagging a bunch of stuff that doesn't
// actually need me … keep it super simple"). Three things only:
//   they said yes            every "yes" item: approve the number, writing it
//                            up, quoting our terms back
//   our answer didn't go out the carrier blocked it (undelivered): a call or
//                            an email is his
//   proof of funds or paper  proof of funds, the paper asked for, terms they
//                            sent that we owe a call on, paper to sign, a
//                            pre-contract warning, a hand-off only he can do
// The rest (held bot replies, a price the agent waits on, a land or close-out
// hold, a call about a counter, a promise) stays on the broker's list, and
// its offer sits in its own tab. The broker's list, its GHL stage and its
// auto-pass clock are unchanged.
const KEPT_PAPER = new Set(["proof_of_funds", "paper_ask", "terms_call", "undelivered", "paper_to_sign", "pre_contract", "handoff"]);
/** keepsNeed(n) → whether a Needs Matt item is on Offers → Needs you. */
export const keepsNeed = (n) => n?.kind === "yes" || (n?.kind === "paper" && (KEPT_PAPER.has(n.reason) || KEPT_PAPER.has(n.rowKind)));

/**
 * shellNeedCounts(needs, { reported, heldBuyers, heldBuyerDeals, dealsWaiting }) → { offers, deals, byDeal }
 *
 * The header's two chips:
 *   offers   the number on Offers → Needs you (`reported.offers`: the shell
 *            counts it from the book Offers last read and the live lists,
 *            offer-place.js offersNeedCount). Until it has opened this
 *            session, what the list alone says: everyone with an item still
 *            on Needs you (keepsNeed), each person once. A held reply is
 *            not one (2026-12-17). Never a read of the whole book.
 *   deals    while Deals is open, its own Needs you number (`reported.deals`),
 *            so a deal you just dealt with leaves the chip with its row.
 *            Otherwise live deals waiting on you, each once: one an item
 *            marks (`dealIds`), one a buyer's reply is held on
 *            (`heldBuyerDeals`), one whose next step is yours (`dealsWaiting`)
 *   byDeal   `deals` counts deals; false from a broker that doesn't send the
 *            deal ids, where it's items on a deal plus held buyers
 */
export function shellNeedCounts(needs = [], { reported = null, heldBuyers = 0, heldBuyerDeals = null, dealsWaiting = [] } = {}) {
  const list = (needs || []).filter((n) => n?.contactId && n.kind);
  // An item whose only place is a live deal is the Deals page's.
  const here = list.filter((n) => (!n.where || n.where.offers || !n.where.deals) && keepsNeed(n));
  const people = new Set(here.map((x) => x?.contactId).filter(Boolean));
  const offers = reported?.offers ?? people.size;
  const byDeal = Array.isArray(heldBuyerDeals) && list.every((n) => !n.where?.deals || Array.isArray(n.dealIds));
  const ids = new Set([...list.flatMap((n) => n.dealIds || []), ...(heldBuyerDeals || []), ...(dealsWaiting || [])]);
  const deals = reported?.deals ?? (byDeal ? ids.size : Math.max(ids.size, list.filter((n) => n.where?.deals).length + (Number(heldBuyers) > 0 ? Number(heldBuyers) : 0)));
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

// Why the bot's reply to them didn't go by itself, for someone who has never
// seen the gates: the broker's reason (conversation draft humanReason, or the
// send decision's) on the left, what it means on the right. First match wins.
// Display only: the stored reason is what the code reads and it never changes.
const HOLD_WORDS = [
  [/opted out|opt-out/i, "they may have asked us to stop texting"],
  [/asked if this is a bot/i, "they asked if they're talking to a bot"],
  [/repeats us/i, "it says something we already sent them"],
  [/they already told us/i, "it asks something they already answered"],
  [/reads like a machine/i, "it doesn't sound like a person wrote it"],
  [/you haven't approved/i, "it asks them to write up a price you haven't approved yet"],
  [/no open offer/i, "there's no open offer to answer with"],
  [/the offer didn't go out/i, "the offer didn't go out"],
  [/asked if we wholesale|terms are yours/i, "they asked how we'd work together, and that's for you to answer"],
  [/offered a showing/i, "they offered to show us the house"],
  [/turns down land/i, "it turns down land, a lot or a teardown, and that's for you to decide"],
  [/brushes off a house/i, "it brushes off a house they told us about"],
  [/after we passed on it|after our pass/i, "they came back on a house we passed on"],
  [/left a voicemail|call them back|promised them a call|set up a call|wants call is|scheduling is/i, "it's about a call, and that's for you to make"],
  [/proof of funds|never go on their own/i, "it's about paperwork or proof of money, and that's for you to answer"],
  [/acceptance is/i, "they said yes, and the next move is yours"],
  [/counter is|counter band|the band did not|pushback is|vs our unsent|% over our|above our|we last texted on|seller's number on|hold or re-quote/i, "it's about the price, and that's for you to decide"],
  [/came down from/i, "it gives an old price of ours"],
  [/the draft (?:names|says) \$?\d/i, "it gives a number that isn't in our offers"],
  [/never say it was sent|never claim|no partner, team|deal's access record|the deal doesn't say/i, "it says something we can't back up"],
  [/couldn't place|confidence|came back empty|gates did not pass|unknown contact/i, "the bot wasn't sure what to say"],
  [/too long for a text|spam filters|carriers block/i, "phone companies may block it the way it's written"],
  [/switched off|sends are off|auto-send|waits for you$/i, "this kind of reply waits for you to send it"],
];
/**
 * holdWords(reason) → "it doesn't sound like a person wrote it": why the bot's
 * reply is waiting, to follow "The bot wrote a reply but didn't send it:".
 * One the list doesn't know says only that it wants a person.
 */
export function holdWords(reason = "") {
  return HOLD_WORDS.find(([rx]) => rx.test(pageWords(reason)))?.[1] || "it wants a person to read it first";
}
/** The whole line, on the row and in the open offer. */
export const heldLine = (h) => `The bot wrote a reply but didn't send it: ${holdWords(h?.reason)}.`;

const sentence = (s) => { const t = String(s || "").trim(); return t && t[0].toUpperCase() + t.slice(1); };
/**
 * needWhy(need) → the broker's one line, without what the row already shows:
 * the house, and "price it" or "send the terms" beside a button that says so.
 */
export function needWhy(n) {
  const why = pageWords(n?.why).trim();
  if (!why) return "On GoHighLevel's Needs Matt list";
  const held = /^Their text(?: on [^:]*)? is held for you: (.*)$/.exec(why);
  if (held) return heldLine({ reason: held[1] });
  if (/^The bot answered their text.* flagged it for you: /.test(why)) return "The bot answered them, and thinks a person should take it from here.";
  const bare = why.replace(/^Price it(?: on [^:]*)?: /, "").replace(/: price it or pass$/, "").replace(/: send the terms$/, "")
    .replace(/^the engine has (\S+) \(grade \S+\) on the draft; (.*)$/, "$2. Suggested price $$$1");
  return sentence(bare)
    .replace(/and the bot's canned pass is held: ask for the details, price it or pass$/, "and the bot's reply turned it down, so it wasn't sent: ask for the details, price it or pass")
    .replace(/and the bot's answer is held for its wording: fix and send it$/, "and the bot's answer needs rewording: fix it and send it")
    .replace(/: the bot's no is held, it's yours to look at$/, ": the bot's reply said no, so it wasn't sent. It's yours to look at")
    .replace(/: the bot's reply is held for you$/, ": the bot's reply is waiting for you to send it")
    .replace(/that never went out: float ours or pass$/, "that never went out: send ours or pass")
    .replace(/approve the number in Offers → [^,]+, then the machine asks for the write-up$/, "approve the number, then we ask them to write it up");
}

/** passesLine(passAt) → "Passes automatically Thu 12am", one wording on the row and in the open offer. */
export function passesLine(at, now = Date.now()) {
  const when = passWhen(at, now);
  return when ? `Passes automatically ${when === "now" ? "soon" : when}` : "";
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
