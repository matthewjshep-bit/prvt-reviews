// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// offer-status.js — the lifecycle of a single offer, from saved draft to
// accepted or dead. Shared by the broker (validation + auto-transitions) and
// the frontend (pills, filters, KPI math). Pure functions, no I/O, no deps.
//
// Why this exists: for most of this app's life an offer had no outcome. The
// only value `doc.status` ever held was "draft"; a real offer had no status key
// at all, and every check in the codebase was `=== "draft"` or `!== "draft"`.
// That made an offer sent yesterday indistinguishable from one an agent passed
// on three weeks ago — which is the exact signal a 120-offers-to-1-contract
// funnel runs on. So `status` is widened rather than replaced: every new value
// is still `!== "draft"`, so the dashboard's offer count and the enrichment
// skip both keep working untouched, and no backfill is needed.
//
// Two deliberate omissions:
//
//   "expired" is DERIVED, never stored. An offer whose validity date lapses is
//   still whatever you last recorded — letting a clock overwrite "passed" would
//   destroy the outcome you typed in. isExpired() is a display modifier only,
//   and only for statuses that are still waiting on someone.
//
//   "accepted" is not something you set by hand in the usual sense. It is the
//   promote-to-deal action wearing a status name, so there is exactly one way
//   to record an acceptance instead of two that can disagree.

// Display order is also funnel order: earliest state first, terminal last.
// The dependencies: asset-type.js and us-address.js, both pure and import-free.
import { assetOf } from "./asset-type.js";
import { sameStreetLoose } from "./us-address.js";
import { offerMath, compactMath } from "./offer-breakdown.js";
import { machineMayPrice, writtenTerms } from "./offer-calc.js";

export const OFFER_STATUSES = [
  { key: "draft", label: "Draft", cls: "bg-blue-100 text-blue-800", dot: "bg-blue-500" },
  { key: "new", label: "Not sent", cls: "bg-slate-100 text-slate-600", dot: "bg-slate-400" },
  { key: "sent", label: "Sent", cls: "bg-sky-100 text-sky-800", dot: "bg-sky-500" },
  { key: "countered", label: "Countered", cls: "bg-violet-100 text-violet-800", dot: "bg-violet-500" },
  { key: "no_response", label: "No response", cls: "bg-amber-100 text-amber-800", dot: "bg-amber-500" },
  // Two ways an offer dies by a decision. "passed" is THEIRS — the agent or
  // seller said no — and keeps its original key so every row already marked
  // stays what it was. "we_passed" is OURS — we withdrew, re-underwrote away
  // from it, or let it go on purpose. The funnel and the contact's history
  // treat them differently: a "they passed" is a reply and a tier-3 signal; a
  // "we passed" says nothing about the agent at all.
  { key: "passed", label: "They passed", cls: "bg-rose-100 text-rose-700", dot: "bg-rose-400" },
  { key: "we_passed", label: "We passed", cls: "bg-stone-200 text-stone-700", dot: "bg-stone-500" },
  // Nobody decided: the agent told us the house sold, went pending or came
  // off the market. Matt, 2026-10-02: "we passed is like we intentionally
  // said no". Not a pass on either side, and nothing chases it.
  { key: "unavailable", label: "No longer available", cls: "bg-zinc-100 text-zinc-600", dot: "bg-zinc-400" },
  { key: "accepted", label: "Accepted", cls: "bg-emerald-100 text-emerald-800", dot: "bg-emerald-500" },
];

export const OFFER_STATUS = Object.fromEntries(OFFER_STATUSES.map((s) => [s.key, s]));
export const OFFER_STATUS_KEYS = OFFER_STATUSES.map((s) => s.key);

// What a human can pick. "draft" is a property of how the record was created,
// not an outcome — you leave draft by generating the offer, never by choosing.
export const SETTABLE_STATUSES = OFFER_STATUS_KEYS.filter((k) => k !== "draft");

// Why WE passed (Matt, 2026-10-17, a sketch): a few buckets, picked when he
// marks a house "We passed", kept on the offer as passReason {code, at, by},
// and told to the conversation AI so it can say why we moved on. Ours, not
// the buyers' (PASS_REASONS in conversation-ai.js is why an investor passed
// on one of our deals). `words` is how the bot may put it to an agent.
export const WE_PASS_REASONS = Object.freeze([
  { code: "turnkey", label: "Too turnkey", short: "Turnkey", hint: "not enough value to add",
    words: "it's in too good a shape for us, there isn't enough work in it for us to add value" },
  { code: "neighborhood", label: "Neighborhood", short: "Neighborhood", hint: "too hard to comp",
    words: "the neighborhood made it too hard to comp, so we couldn't get confident on a number" },
  { code: "rural", label: "Rural", short: "Rural", hint: "out in the boonies",
    words: "it's too rural for our buyers" },
  { code: "comps", label: "Not enough comps", short: "Few comps", hint: "",
    words: "there weren't enough recent sales nearby to back a number" },
  { code: "property_type", label: "Property type", short: "Property type", hint: "a log cabin, say",
    words: "it isn't a type of property we buy" },
  // The nightly sweep's close on a house nothing came of (2026-10-22): no
  // number from us, nothing more from them. The pass note still tells them.
  // The sweep's, not a choice on the status menu (`menu: false`).
  // `unpriced`: what it says when no underwrite ever produced a number
  // (passWordsFor) — the 2026-11-09 audit found 45 notes saying "we couldn't
  // get it to a number" on houses nobody priced.
  { code: "quiet", label: "Went quiet", short: "Quiet", hint: "nothing came of it", menu: false,
    words: "we couldn't get it to a number that worked for us", unpriced: "we're going to pass on this one for now" },
]);
export const WE_PASS_REASON = Object.freeze(Object.fromEntries(WE_PASS_REASONS.map((r) => [r.code, r])));
/**
 * passWordsFor(offer, { walkAway }) → how the bot may put our pass on this house, or ""
 *
 * The reason's `words`, except a reason with `unpriced` words (quiet) on a
 * house no underwrite produced a number for: no cash number on the offer, no
 * engine walk-away on it (`pricing.walkAway`), and none on the house's record
 * (`walkAway`, the caller's read of house_pricing). Then it's a plain pass.
 */
export function passWordsFor(offer, { walkAway = 0 } = {}) {
  const r = WE_PASS_REASON[offer?.passReason?.code];
  if (!r) return "";
  if (!r.unpriced) return r.words;
  const priced = Number(offer?.cashAmount) > 0 || Number(offer?.pricing?.walkAway) > 0 || Number(walkAway) > 0;
  return priced ? r.words : r.unpriced;
}
/** normalizeWePassReason(v) → a WE_PASS_REASONS code, or null. */
export const normalizeWePassReason = (v) => (Object.hasOwn(WE_PASS_REASON, String(v || "")) ? String(v) : null);
// The status menu's key for "we passed, and why": "we_passed:rural". Every
// menu caller hands its key to setOfferStatus, which splits it back.
export const wePassedKey = (code) => `we_passed:${code}`;
/** parseStatusKey(key) → { status, reason } — reason null unless the key carries one. */
export function parseStatusKey(key) {
  const [status, code] = String(key || "").split(":");
  return { status, reason: status === "we_passed" ? normalizeWePassReason(code) : null };
}
/** wePassReasonOf(offer) → the WE_PASS_REASONS entry for a "we passed" offer, or null. */
export const wePassReasonOf = (o) => (o?.status === "we_passed" && !o?.deal ? WE_PASS_REASON[o?.passReason?.code] || null : null);

// Still waiting on the agent: these are the offers that are actually working.
export const OPEN_STATUSES = new Set(["new", "sent", "countered"]);
// Nothing more will happen here without a new offer.
export const DEAD_STATUSES = new Set(["no_response", "passed", "we_passed", "unavailable"]);
// Dead on THEIR side, and the passed-offer check-in exists to bring these
// back. An agent who answers it with a number is negotiating that offer
// again — Pink Skulls Realtor, 2414 E Longfellow (2026-09-22): "they passed"
// on 9/10, the check-in asked if the seller had moved, she came back at 144k
// inside the ceiling, and the counter band said "no open offer". Our own
// pass is never revived by the machine (Matt, 2026-09-22).
export const REVIVABLE_STATUSES = new Set(["passed", "no_response"]);
// The offers a counter can land on: open, or revivable. Never a deal.
export const isNegotiable = (o) => Boolean(o) && !o.deal
  && (OPEN_STATUSES.has(effectiveStatus(o)) || REVIVABLE_STATUSES.has(effectiveStatus(o)));
// A deal somebody is still working. The same three stages are named locally
// in routes/offers.js, contact-record.js and conversation-context.js; this
// is the one the pipeline board classifies by.
export const LIVE_DEAL_STAGES = new Set(["under_contract", "buyer_found", "assigned"]);

/* ---------- provenance: which offers a robot made ---------- */

// An offer or draft built by the auto-underwrite pipeline carries an
// `autoUnderwrite` stamp (see ghl-broker/auto-underwrite.js).
//
// Provenance is ORTHOGONAL to status, deliberately. It is tempting to make
// "AI generated" another status value, but an auto-made offer travels the same
// road as any other — not sent → sent → countered → passed — and folding the
// two axes together would mean an AI offer that got sent had to stop being an
// AI offer. So this is a second, independent question you can ask a row.
export const isAiGenerated = (offer) => Boolean(offer?.autoUnderwrite);

// Why a run stopped short of publishing, in the gate's own words. Empty for a
// run that cleared everything.
export const aiHoldReasons = (offer) => offer?.autoUnderwrite?.held || [];

// Draft only (Matt, 2026-10-16). Read against 363 runs and their threads:
// Matt reworked the machine's comps and number on 43% of its offers, the
// numbers that went out untouched were wrong about half the time, and none of
// the contracts came from a machine price he wouldn't have reached himself.
// So with `autoUnderwriteMode: "draft"` a house an agent names becomes a draft
// — the agent, the address and the listing's facts, no comps and no photo
// scan — held on this one reason, and Matt prices it by hand.
export const DRAFT_ONLY_HOLD = "ready for your comps — the app made the draft, you price it";
export const DRAFT_ONLY_RX = /^ready for your comps\b/i;
// Skeleton (2026-10-19): the agent and the address only, nothing looked up.
// Read as draft-only everywhere (the same "Price it" row); you can mark it
// "We passed" from the row and the bot tells them (pass-note.js).
export const SKELETON_HOLD = "ready for your comps — the app made a skeleton from the address, nothing looked up";
// Engine mode (2026-11-04): our comps and photo scope are on the draft; the offer engine priced it
// in the shadow (or it didn't clear grade A live). Same "Price it" row (DRAFT_ONLY_RX).
// Automatic pricing off (2026-12-16): the agent, the address and what they
// said. Nothing was bought and nothing was priced.
export const PRICE_IT_HOLD = "ready for your comps — you price it";
export const ENGINE_HOLD = "ready for your comps — our comps and photo scope are on it, the offer engine priced it in the background";
export const isSkeleton = (offer) => Boolean(offer?.autoUnderwrite?.skeleton);
// A house the agent named that the conversation isn't pursuing: the bot passed on
// it, is still asking its one question, or never took it up (2026-12-28, Matt:
// every house an agent names gets its row). It is on the list for a person, and
// nothing that talks to the agent sees it, so it never starts, stops or changes
// a text. Over once the house is taken up (auto-underwrite.js) or priced; one the
// nightly sweep closed by itself is still one nobody was told about.
export const isLogOnly = (offer) => offer?.autoUnderwrite?.logOnly === true && (offer.status === "draft" || offer.retired?.by === "held-sweep");
export const isDraftOnly = (offer) => Boolean(offer?.autoUnderwrite?.draftOnly)
  || DRAFT_ONLY_RX.test(String(aiHoldReasons(offer)[0] || ""));

// Waiting on a pair of human eyes. Two shapes, one queue:
//
//   a HELD draft   — the run couldn't clear its quality gates and stopped
//                    rather than publish a number nobody chose
//   an UNSENT offer — the run cleared them and built the offer, but sending is
//                    deliberately manual, so nothing has left the building
//
// The queue drains by itself, which is why there is no "reviewed" flag to
// remember to set: fixing a draft turns it into an offer, and sending an offer
// moves it to `sent`. Either way it falls out of here.
export function needsAiReview(offer) {
  if (!isAiGenerated(offer) || offer?.deal) return false;
  const status = effectiveStatus(offer);
  return status === "draft" || status === "new";
}

// Which tag a contact carries, most-advanced-wins. Used to collapse an agent's
// many offers into the single tag GHL can hold per contact — see the ordering
// note in syncAgentOfferTag. Higher rank beats lower.
// "we_passed" ranks below "passed": an agent who said no told us something
// about themselves; an offer we walked away from did not. A house that sold
// says least of all, and carries no tag.
export const STATUS_RANK = {
  accepted: 6, countered: 5, sent: 4, new: 3, no_response: 2, passed: 1, we_passed: 0, unavailable: -1,
};

// The status of an offer that predates this field, without touching the row.
// Order matters: a promoted offer is accepted no matter what else is on it, and
// a send is only evidence of "sent" when nothing better is known.
export function effectiveStatus(offer) {
  if (!offer) return "new";
  if (offer.status) return offer.status;
  if (offer.deal) return "accepted";
  return (offer.sends || []).length ? "sent" : "new";
}

// yyyy-mm-dd parsed as a LOCAL date (the convention used by the contract PDFs
// and the deal countdowns) so an expiry never drifts a day across timezones.
function parseYmd(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || "").trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

// When this offer stops being good. Mirrors the broker's offerExpiryDate():
// the per-offer "Offer expires" picker wins, else creation + validityDays.
// validLabel is the last resort — it is the human string printed on the
// document ("September 1, 2026"), kept for rows saved before calc settings
// were snapshotted. Returns null when nothing can be determined.
export function offerExpiresAt(offer) {
  // A list row (see toListOffer) carries the answer instead of the calc
  // settings it was derived from — same date, a fraction of the bytes.
  if (offer?.expiresAt) {
    const pre = new Date(offer.expiresAt);
    if (!Number.isNaN(pre.getTime())) return pre;
  }
  const s = offer?.calc?.settings || {};
  const picked = parseYmd(s.offerExpires);
  if (picked) return picked;
  const days = Number(s.validityDays);
  const created = offer?.createdAt ? new Date(offer.createdAt) : null;
  if (created && !Number.isNaN(created.getTime()) && days > 0) {
    return new Date(created.getTime() + days * 86400000);
  }
  const labeled = offer?.validLabel ? new Date(offer.validLabel) : null;
  return labeled && !Number.isNaN(labeled.getTime()) ? labeled : null;
}

// Expired = the clock ran out on an offer nobody has answered. A passed or
// accepted offer is never "expired" — its story already ended.
export function isExpired(offer, now = new Date()) {
  if (!OPEN_STATUSES.has(effectiveStatus(offer))) return false;
  const at = offerExpiresAt(offer);
  return Boolean(at) && at.getTime() < now.getTime();
}

// Where a send lands you. A send never walks an offer backwards: texting the
// documents again to an agent who already countered doesn't un-counter them.
export function statusAfterSend(offer) {
  const current = effectiveStatus(offer);
  return current === "draft" || current === "new" ? "sent" : current;
}

// Where un-promoting a deal lands you — back to the pre-acceptance truth.
export function statusAfterUnpromote(offer) {
  if (effectiveStatus(offer) !== "accepted") return effectiveStatus(offer);
  return (offer?.sends || []).length ? "sent" : "new";
}

// Human phrase for the agent_deal_history line written onto the contact.
export const STATUS_HISTORY_PHRASE = {
  sent: "offer sent",
  countered: "agent countered",
  no_response: "no response",
  passed: "passed on our offer",
  we_passed: "we passed on the property",
  unavailable: "no longer available — sold or off the market",
  accepted: "accepted our offer",
};

/* ---------- the list projection ---------- */

// What the offers table actually renders. A stored offer averages ~9KB, and
// four keys — snapshot, calc, draft, scope — are ~90% of that; none of them
// reach the screen until you open a row. GET /api/offers?lean=1 returns only
// the fields below, which is what lets the page hold every offer for the
// location instead of the newest hundred. Anything that needs the whole
// document (the popout, the editor, the PSA/contract/net-sheet generators)
// re-fetches it by id.
/* ---------- where a buyer stands on a deal ---------- */

// Three states, in the order a buyer moves through them. There used to be a
// fourth, "sent", meaning we'd shown them the deal and heard nothing — but
// putting someone on a deal IS the act of shopping it to them, and the
// no-answer case was already covered by the blast tag and the dataroom
// invite trail. It bought a status and paid for it in ambiguity: nothing
// could tell "not answered yet" from "we never asked".
//
// "soft_commit" is the one in the middle: "I think I have a buyer for this
// one." Nothing is signed and it is not a promise, so it changes nothing
// about what the deal IS — it is still live, still priced, still every
// buyer's to look at, and the bot keeps working everyone who already has it.
// What it changes is what we START: while it is on, the deal is not put in
// front of anybody new (dealOutreachPaused). Clear it and outreach resumes on
// its own, because nothing about the pause is stored — it is read off the
// buyers each time.
export const INVESTOR_STATUSES = ["evaluating", "soft_commit", "committed", "passed"];
export const INVESTOR_STATUS_LABEL = {
  evaluating: "Deciding", soft_commit: "Says yes, not signed", committed: "Buying it", passed: "Passed",
};
// The one status that stands the Conversation AI down. "committed" is a
// single person — the buyer who signs the assignment — and everything after
// that point is paperwork a bot has no business in.
//
// "evaluating" deliberately does NOT: that is every buyer actively weighing
// the deal, often a dozen at once, and working them toward a walkthrough is
// exactly the job. "passed" doesn't either — they're free for the next deal.
// Nor does "soft_commit": a maybe is exactly the buyer to keep talking to.
export const WORKING_INVESTOR_STATUSES = new Set(["committed"]);

// A deal with a buyer: the stage says so, or somebody on it is committed.
// From here on it is not pitched to anyone else — not its address, not its
// numbers — by the bot or a nudge. Only the committed buyer still hears about it.
// A deal that's finished — closed, fell through, or assigned. Nobody gets a
// follow-up about it; there is nothing left to pitch.
export const OVER_DEAL_STAGES = new Set(["assigned", "closed", "fell_through"]);
export const dealIsOver = (deal) => Boolean(deal) && OVER_DEAL_STAGES.has(deal.stage);

/**
 * fellThroughOn(deals, address) → the deal row | null
 *
 * The house's deal fell through and nothing has replaced it. The machine
 * checks in with nobody about it — not the listing agent, not their TC, not a
 * buyer (5232 S Yakima, 2026-10-03). A re-contract on the same house is a new
 * live deal, and then the house is talked about again. Matched loosely: the
 * thread's "5232 S Yakima" is the deal's "5232 South Yakima Avenue".
 */
export function fellThroughOn(deals = [], address = "") {
  if (!String(address || "").trim()) return null;
  const mine = (deals || []).filter((o) => o?.deal && sameStreetLoose(o.address, address));
  if (!mine.length || !mine.every((o) => o.deal.stage === "fell_through")) return null;
  return mine.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
}

/**
 * underContractOn(deals, address) → the live deal on that house, or null
 *
 * We signed it: under contract, a buyer found, assigned or closed — anything
 * but fell through. No first-pass number, nudge or re-quote goes to the
 * listing side about a house we already signed (1538 NW 61st St, 2026-10-20:
 * "840s to 890, just a first pass" a minute after the promote). Matched
 * loosely, as fellThroughOn is.
 */
export function underContractOn(deals = [], address = "") {
  if (!String(address || "").trim()) return null;
  return (deals || []).find((o) => o?.deal && o.deal.stage !== "fell_through" && sameStreetLoose(o.address, address)) || null;
}

export const dealSpokenFor = (deal) =>
  Boolean(deal) && (deal.stage === "buyer_found" || (deal.investors || []).some((i) => i?.status === "committed"));

/**
 * reopenAfterBackOut(deal, { was, contactId, ts }) → true when it reopened the deal
 *
 * The last committed buyer on a Buyer found deal passed, went back to weighing
 * it, or came off the deal (`was` is their status before the change). Until
 * 2026-11-09 nothing moved the deal back: it stayed Buyer found, every other
 * buyer heard it was spoken for, and the morning catch-up never ran, all
 * through the inspection window. Now the deal is under contract again, with a
 * stageHistory entry saying why, so selling picks up where it stopped. Mutates
 * `deal`; the caller saves it and records `investor_backed_out`.
 */
export const BUYER_BACKED_OUT = "buyer_backed_out";
export function reopenAfterBackOut(deal, { was = "", contactId = "", ts = new Date().toISOString() } = {}) {
  if (!deal || deal.stage !== "buyer_found" || investorStatus(was) !== "committed") return false;
  if ((deal.investors || []).some((i) => investorStatus(i?.status) === "committed")) return false;
  deal.stage = "under_contract";
  (deal.stageHistory = deal.stageHistory || []).push({ stage: "under_contract", ts, reason: BUYER_BACKED_OUT, ...(contactId ? { contactId } : {}) });
  return true;
}

/**
 * priceAgreed(offer) → { amount, at, via } | null
 *
 * The number both sides have said yes to: the agent said ours is in the realm
 * (realm_yes), the counter band accepted theirs, a person marked it accepted,
 * or it became a deal. Written explicitly as `offer.agreed` by those writes;
 * derived here for rows from before that field existed.
 *
 * Heather Vandyken, 36721 6th Ave SW (2026-09-16): the seller accepted our
 * 825 in August; a re-underwrite quietly dropped our number, so her "they
 * agreed to accept 825" read as a counter; a second run floated 795 "after
 * the latest look"; she got the seller to 795, then 800, which the band
 * accepted; then a call transcript re-quoted us to 731.5 and SENT it with a
 * PSA at 800 promised. She's gone. Once a number is agreed, the price is
 * locked — no re-underwrite, no re-quote, no revision by the machine.
 */
export function priceAgreed(offer) {
  if (!offer) return null;
  // A person can take an agreed price back (`offer.agreedCleared`, the
  // DELETE /:id/agreed route) — Woodcrest, 2026-10-02: the counter band
  // "agreed" 402.5k above the 386k we'd signed. Every marker from before that
  // is history, not a lock; a new yes after it locks the price again. A
  // contract is never taken back this way.
  const clearedAt = Date.parse(offer.agreedCleared?.at || "") || 0;
  const live = (at) => !clearedAt || (Date.parse(at || "") || 0) > clearedAt;
  if (offer.agreed?.amount > 0 && live(offer.agreed.at)) return offer.agreed;
  if (offer.deal || effectiveStatus(offer) === "accepted") {
    const h = (offer.statusHistory || []).find((x) => x.status === "accepted");
    return { amount: Number(offer.deal?.contractPrice) || Number(offer.cashAmount) || 0, at: h?.ts || offer.deal?.createdAt || offer.statusAt || null, via: "accepted" };
  }
  // A walk-away step-up is our number going up, not their yes (2026-11-09). Since then it is
  // stamped counterBand.movedAt; one from before was stamped accepted at its own
  // pricing.lastMoveAt with nothing agreed, and is read as the move it was. A lean row has no
  // `pricing` (the hot push and the Hot lane read those): there the walk-away's own revision at
  // the band's amount, with nothing agreed, says the same. Their number the walk-away took
  // always wrote `agreed`.
  const bandAt = offer.counterBand?.acceptedAt;
  const bandAmount = Math.round(Number(offer.counterBand?.amount) || 0);
  const wasMove = bandAt && (bandAt === offer.pricing?.lastMoveAt
    || (!offer.agreed && bandAmount > 0 && (offer.revisions || []).some((r) => r?.by === "walkaway" && Math.round(Number(r.to) || 0) === bandAmount)));
  if (bandAt && !wasMove && live(bandAt)) return { amount: Number(offer.counterBand.amount) || Number(offer.cashAmount) || 0, at: bandAt, via: "counter_band" };
  if (offer.realm?.answer === "yes" && live(offer.realm.ts)) return { amount: Number(offer.cashAmount) || 0, at: offer.realm.ts || null, via: "realm_yes" };
  return null;
}

// The machine may not touch the price on an agreed offer that is still live.
// A dead one (passed, no response, we passed) is a fresh negotiation.
export const priceLocked = (offer) =>
  Boolean(priceAgreed(offer)) && !DEAD_STATUSES.has(effectiveStatus(offer));

/* ---------- a yes from their side (2026-10-15) ---------- */

// The funnel review's worst thread: the seller took our 261k, in so many
// words, on an offer we had marked we_passed four hours before, and 11
// minutes later the bot answered "We've actually moved on from this one for
// now". Every yes they give is read
// here, so nothing the machine sends can walk away from it.
//
// Words first, because the model can misfile a yes (as a question, as small
// talk). Narrow on purpose: "not willing to accept", "won't take" and
// "accepted another offer" are not a yes.
export const SAYS_YES_RX = new RegExp([
  /(?<!\bnot\s)(?<!n't\s)(?<!\bnever\s)\b(?:willing|happy|ready|agreed|agrees?|going|able|okay|ok)\s+to\s+(?:accept|take)\s+(?:your|the|our|that|it\b|\$?\d)/.source,
  /\b(?:sellers?|they|she|he|owners?|clients?)\s+(?:has\s+|have\s+|just\s+|already\s+|officially\s+)*accepted\b(?!\s+(?:an?other|a\s+different|the\s+other|other|a\s+backup|an\s+offer|offers?))/.source,
  /(?<!n't\s)(?<!\bnot\s)\b(?:will|'ll|would|'d)\s+(?:accept|take)\s+(?:your|the|our|that)\s+(?:offer|number|price|\$?\d)/.source,
  /(?<!n't\s)(?<!\bnot\s)\baccept(?:s|ed)?\s+(?:your|our)\s+(?:offer|number|price|\$?\d)/.source,
  /\b(?:you(?:'ve|\s+have)\s+got|we\s+have|we'?ve\s+got)\s+a\s+deal\b/.source,
].join("|"), "i");
// "I'll take your offer to the seller" is presenting it, not taking it.
const PRESENTS_RX = /\b(?:take|bring|present|run|show)\s+(?:it|this|that|(?:your|our|the)\s+(?:offer|number|price))\s+(?:to|by|past)\s+(?:the\s+|my\s+|our\s+|his\s+|her\s+|their\s+)?(?:sellers?|clients?|owners?|them|him|her)\b/gi;
// The street-number-free figures in a text: "261k", "$261,000", "261,500".
const YES_MONEY_RX = /\$\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\b|\b\d+(?:\.\d+)?\s?[kK]\b|\b\d{1,3}(?:,\d{3})+\b/g;
function yesAmounts(text = "") {
  const out = [];
  for (const m of String(text || "").matchAll(YES_MONEY_RX)) {
    const t = m[0].replace(/[$,\s]/g, "");
    const suffix = t.slice(-1).toLowerCase();
    const base = Number(suffix === "k" || suffix === "m" ? t.slice(0, -1) : t);
    if (!Number.isFinite(base)) continue;
    const n = Math.round(suffix === "k" ? base * 1e3 : suffix === "m" ? base * 1e6 : base);
    if (n >= 10000) out.push(n);
  }
  return out;
}
/**
 * saysYes(text, ours) → true when their words take our number.
 *
 * A figure in the same text that isn't ours (within half a percent) makes it
 * their number, a counter, not a yes: "they'd accept 280" on our 261k.
 */
export function saysYes(text = "", ours = 0) {
  const t = String(text || "").replace(PRESENTS_RX, " ");
  if (!SAYS_YES_RX.test(t)) return false;
  const named = yesAmounts(t);
  if (!named.length) return true;
  const n = Math.round(Number(ours) || 0);
  if (!(n > 0)) return false;
  const slack = Math.max(1000, Math.round(n * 0.005));
  return named.every((x) => Math.abs(x - n) <= slack);
}

// A yes older than this is history: the house has moved on since, one way or
// the other, and a check-in on it is not walking away from anything.
export const YES_WINDOW_DAYS = 30;
const YES_EVENT_TYPES = new Set(["realm_yes", "offer_accepted"]);
const YES_INTENTS = new Set(["acceptance", "realm_yes"]);

/**
 * saidYes({ offers, drafts, events, address, since, now }) → { at, via, address, offerId, amount } | null
 *
 * Their newest yes to our number in the last YES_WINDOW_DAYS: an agreed price
 * on the offer (priceAgreed), the acceptance mark, a realm_yes or
 * offer_accepted on the timeline, an inbound the reply agent read as an
 * acceptance or a realm yes, or their own words (saysYes). With `address`,
 * only that house or a yes that named no house; `since` keeps only a yes
 * after it (a yes after we passed). The contact's seller-accepted tag isn't
 * read: it carries no date, and the acceptance draft that set it is here.
 */
export function saidYes({ offers = [], drafts = [], events = [], address = "", since = null, now = Date.now() } = {}) {
  const t = (v) => { const x = Date.parse(v || ""); return Number.isFinite(x) ? x : null; };
  const floor = Math.max(now - YES_WINDOW_DAYS * 86400000, t(since) ?? -Infinity);
  const here = (a) => !String(address || "").trim() || !String(a || "").trim() || sameStreetLoose(a, address);
  const ourFor = (a) => {
    const o = (offers || []).find((x) => x && Number(x.cashAmount) > 0 && (!a || sameStreetLoose(x.address, a)));
    return o ? Number(o.cashAmount) : 0;
  };
  const hits = [];
  const hit = (at, via, a, offerId = null, amount = 0) => {
    const ts = t(at);
    if (ts == null || ts < floor || ts > now + 60000 || !here(a)) return;
    hits.push({ at: new Date(ts).toISOString(), via, address: String(a || ""), offerId, amount: Math.round(Number(amount) || 0) });
  };
  for (const o of offers || []) {
    if (!o) continue;
    const agreed = priceAgreed(o);
    if (agreed) hit(agreed.at, agreed.via || "agreed", o.address, o.id || null, agreed.amount);
    if (o.acceptanceSignal?.at) hit(o.acceptanceSignal.at, "acceptance", o.address, o.id || null, o.cashAmount);
  }
  for (const e of events || []) {
    if (e && YES_EVENT_TYPES.has(e.type)) hit(e.at, e.type, e.address, e.offerId || null, e.data?.amount);
  }
  for (const d of drafts || []) {
    const said = String(d?.inbound || "").trim();
    if (!said) continue;
    const a = d.propertyAddress || "";
    if (YES_INTENTS.has(d.intent) && !d.inRange) hit(d.createdAt, d.intent, a, null, ourFor(a));
    else if (saysYes(said, ourFor(a))) hit(d.createdAt, "their_words", a, null, ourFor(a));
  }
  return hits.sort((x, y) => y.at.localeCompare(x.at))[0] || null;
}

/* ---------- heat: which offers are close to a contract ---------- */

// "Hot" is a second axis, like provenance above, and for the same reason: a
// hot offer is still sent or countered, and the counter band, the follow-up
// ladder and the audit all read that status. Folding heat into status would
// mean an offer that got hot stopped being countered.
//
//   offer.hot = { at, by: "operator", note }        you flagged it
//   offer.hot = { at, by: "conversation", signal }  the agent said it might work / they'll
//                                                   present it / write it up (reply-agent 4c‴)
//   offer.hot = { off: true, at }                   you cooled it; beats the signals below
//
// With neither, heat is derived: the price is agreed (they said our number
// works, the counter band took theirs) and the offer is still alive. A deal
// is past hot — it's on the dispo side of the board — and a dead offer is cold.
const HOT_VIA = {
  realm_yes: "they said our number works",
  counter_band: "we took their counter",
  accepted: "accepted",
};
export function offerHeat(offer) {
  if (!offer || offer.deal) return null;
  const status = effectiveStatus(offer);
  if (DEAD_STATUSES.has(status) || status === "accepted") return null;
  if (offer.hot?.off) return null;
  if (offer.hot?.at) {
    return offer.hot.by === "conversation"
      ? { at: offer.hot.at, by: "auto", reason: offer.hot.note || "the agent is warming to it", signal: offer.hot.signal || "" }
      : { at: offer.hot.at, by: "you", reason: offer.hot.note || "you flagged it" };
  }
  if (status === "draft") return null;
  const agreed = priceAgreed(offer);
  if (agreed) return { at: agreed.at || null, by: "auto", reason: HOT_VIA[agreed.via] || String(agreed.via || "price agreed").replace(/_/g, " "), amount: agreed.amount || 0 };
  return null;
}
export const isHot = (offer) => Boolean(offerHeat(offer));

/**
 * agreedAboveOurNumber(offer) → { amount, at, via, book } | null
 *
 * The agreement on record is above the number the book is at now: a realm
 * yes to ~290k, then we came down to 226k by hand (3418 Wetmore Ave,
 * 2026-10-03). They said yes to the higher number, not to ours, so nothing
 * is agreed at ours — it is a new ask, and asking them to write it up "at
 * the 226k" tells them they agreed to something they didn't.
 */
export function agreedAboveOurNumber(offer) {
  const agreed = priceAgreed(offer);
  const book = Math.round(Number(offer?.cashAmount) || 0);
  if (!agreed || !(agreed.amount > 0) || !book || offer?.deal) return null;
  return Math.round(Number(agreed.amount)) > book ? { ...agreed, book } : null;
}

/**
 * pushesToPaper(offer) → boolean
 *
 * Whether the push-to-paper ladder may ask them to write it up. Hot is wider
 * than that: "presenting" (they're taking our number to the seller) and
 * "warm" put an offer in the Hot lane, but nobody has said yes, and asking an
 * agent to write up an offer the seller hasn't seen is getting ahead of them
 * (four offers, 2026-09-29). A yes is an agreed price, their saying they're
 * writing it up, or your own flag. Until then the offer ladder keeps it.
 */
// Our own "no" to their number, in a person's words: "We cant get there
// unfortunately", "we're too far apart", "we'll pass on this one". Matt,
// 2026-10-04, on a counter he'd already answered that way: "we should mark
// as we passed and move on". Never a hold ("best we can do is 450"), a
// showing ("can't get there till 5", "by Friday"), a hand-off ("we'll pass it
// on to my partner", "pass that along", "pass by the house") or terms ("not
// going to work for us to close in 10 days").
const DECLINE_RXS = [
  /\b(?:can'?t|cannot|can not|won'?t be able to)\s+(?:quite\s+)?get\s+there\b/i,
  /\btoo far apart\b/i,
  /\bwe(?:'ll| will|'re| are| have to|'re going to| are going to|'re gonna)?\s+(?:have to\s+|going to\s+|gonna\s+)?pass(?:ing)?\b/i,
  /\bnot\s+(?:going to|gonna)\s+work\s+for\s+us\b/i,
];
// What may follow the words for them to be a no: the end of the thought, or
// the house. Anything else ("…it on to", "…to close in 10 days") isn't.
const DECLINE_TAIL = /^\s*(?:$|[.!,;:)\-—–]|unf\w*|for now|this time|on (?:this|that|it|\d|the (?!(?:info|information|message|word|details|note|numbers?|news|contact)\b))|at (?:that|this|those) (?:price|number)|right now|with (?:that|this|the) number)/i;
const WHEN_RX = /\b(?:today|tonight|tomorrow|till|until|before|in time|by (?:\d|mon|tue|wed|thu|fri|sat|sun|noon|the)|this (?:morning|afternoon|evening|week|weekend)|next (?:week|weekend|mon|tue|wed|thu|fri|sat|sun)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;

// Our own "not for us" on a house, in a person's words (2026-10-22: Matt's
// "a little too rural for flips" and "too nice for us" left the drafts open,
// and the houses came back to him to price). The reason is the one he gave.
const WALK_RXS = [
  { rx: /\btoo\s+(?:rural|remote|far\s+out)\b/i, reason: "rural" },
  // "Turkey" is the phone's spelling of turnkey (Lindsey O., 2026-10-22).
  { rx: /\btoo\s+(?:nice|updated|turn[\s-]?key|turkey|finished|good(?:\s+of\s+a)?\s+(?:shape|condition))\b|\bnot\s+enough\s+(?:work|meat|upside|margin)\b/i, reason: "turnkey" },
];

/**
 * weWalkAway(text) → { phrase, reason } | null
 *
 * A person's text that passes on a house: "too rural", "too nice for us",
 * "not enough work in it" (with the WE_PASS_REASON it names), or a plain
 * "we'll pass" (weDecline's words, no reason). Never a question.
 */
export function weWalkAway(text = "") {
  const t = String(text || "");
  for (const { rx, reason } of WALK_RXS) {
    const m = rx.exec(t);
    if (!m) continue;
    const to = t.slice(m.index).search(/[.!?\n]/);
    if (to >= 0 && t[m.index + to] === "?") continue;
    return { phrase: m[0].replace(/\s+/g, " ").toLowerCase(), reason };
  }
  const plain = weDecline(t);
  return plain && /\bpass/i.test(plain) ? { phrase: plain, reason: null } : null;
}

/** weDecline(text) → the phrase that says we won't meet their number, or null. */
export function weDecline(text = "") {
  const t = String(text || "");
  for (const rx of DECLINE_RXS) {
    const m = rx.exec(t);
    if (!m) continue;
    if (!DECLINE_TAIL.test(t.slice(m.index + m[0].length))) continue;
    // The rest of the sentence it sits in: a time means a showing, not a price.
    const from = Math.max(0, t.lastIndexOf(".", m.index) + 1);
    const to = t.indexOf(".", m.index + m[0].length);
    if (WHEN_RX.test(t.slice(from, to < 0 ? t.length : to))) continue;
    return m[0].replace(/\s+/g, " ").trim().toLowerCase();
  }
  return null;
}

/**
 * numberApproved(offer) → boolean
 *
 * Matt stands behind this number (2026-10-15). The funnel review: "since
 * we're aligned at 752,500, can you write it up on NWMLS forms?", and the
 * next day "can't get there"; a $583,500 letter, then "closer to $489K" the
 * next afternoon. A number goes to a write-up only once a person owns it:
 *
 *   - an offer built by hand, that no machine has moved since;
 *   - `offer.approved = { amount, at, by }` at today's number: Send, publish,
 *     a hand revision, a pin, or Approve on Today;
 *   - a held run published, or a row pinned, after the machine last moved
 *     the number.
 *
 * The machine moving the number (a re-quote on their figures, the counter
 * band) is not approval, and a higher number voids an old approval; a lower
 * one keeps it (2026-10-22).
 */
export const MACHINE_REVISERS = new Set(["requote", "counter_band"]);
const tsOf = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : 0; };
export function numberApproved(offer) {
  if (!offer) return false;
  const amount = Math.round(Number(offer.cashAmount) || 0);
  if (!amount) return false;
  // At or under the number he approved (Matt, 2026-10-22: "Bot runs it"): the
  // band taking their lower counter, or a re-quote coming down, is still his.
  // Only a person sets `approved` (Send, publish, a revision, a pin, Approve).
  if (Number(offer.approved?.amount) > 0 && Math.round(Number(offer.approved.amount)) >= amount) return true;
  // Never over the seller's own number (Matt, 2026-11-09): an engine offer carries the number they
  // said they'd take (`pricing.sellerNumber`, stamped by sendEngine), and no machine approval
  // reaches past it, so no write-up ask goes out on it. Matt approving that number himself (above)
  // still counts: the rule is on the machine, and his Approve has to clear the row it answers.
  const theirs = Math.round(Number(offer.pricing?.sellerNumber) || 0);
  if (theirs > 0 && amount > theirs) return false;
  // A grade-A number the offer engine sent itself, at or under its walk-away (Matt, 2026-11-04: "yes,
  // on grade A" — the walk-away is his approval, and a yes there gets the write-up ask). Only an
  // offer the engine made live carries `pricing.live`; he still signs every contract.
  if (offer.pricing?.live && offer.pricing.grade === "A" && Number(offer.pricing.walkAway) > 0 && amount <= Math.round(Number(offer.pricing.walkAway))) return true;
  const machineAt = Math.max(0,
    ...(offer.requotes || []).map((r) => tsOf(r?.ts)),
    ...(offer.revisions || []).filter((r) => MACHINE_REVISERS.has(r?.by)).map((r) => tsOf(r?.ts)),
    tsOf(offer.counterBand?.acceptedAt), tsOf(offer.counterBand?.movedAt));
  if (!offer.autoUnderwrite) return machineAt === 0;
  const personAt = Math.max(tsOf(offer.autoUnderwrite.publishedAt), tsOf(offer.pin?.at));
  return personAt > 0 && personAt >= machineAt;
}

/**
 * revisionMovedNumber(r) → boolean
 *
 * A revision that moved the price, or the ARV or repairs it comes from. A save
 * that only fixed a letter term or removed the itemized list leaves all three
 * where they were: the person was working the paper, not the price
 * (2026-12-16, review #7).
 */
export function revisionMovedNumber(r) {
  if (!r) return false;
  if (Math.round(Number(r.from) || 0) !== Math.round(Number(r.to) || 0)) return true;
  return ["arv", "repairs"].some((k) => Array.isArray(r[k]) && Math.round(Number(r[k][0]) || 0) !== Math.round(Number(r[k][1]) || 0));
}

// A person set this number: approved at or over it, or a publish, a pin or a
// hand revision that moved it after the machine last did. Unlike
// numberApproved, the engine's own grade-A send is not a person.
function personBehindNumber(offer, amount) {
  if (Math.round(Number(offer.approved?.amount) || 0) >= amount) return true;
  const byMachine = (r) => MACHINE_REVISERS.has(r?.by) || r?.by === "walkaway";
  const machineAt = Math.max(0,
    ...(offer.requotes || []).filter((r) => r?.by !== "you").map((r) => tsOf(r?.ts)),
    ...(offer.revisions || []).filter(byMachine).map((r) => tsOf(r?.ts)));
  const personAt = Math.max(0,
    tsOf(offer.autoUnderwrite?.publishedAt),
    offer.pin?.off ? 0 : tsOf(offer.pin?.at),
    // A re-quote you pressed: the app did the sum, you chose the number.
    ...(offer.requotes || []).filter((r) => r?.by === "you").map((r) => tsOf(r?.ts)),
    ...(offer.revisions || []).filter((r) => !byMachine(r) && revisionMovedNumber(r)).map((r) => tsOf(r?.ts)));
  return personAt > 0 && personAt >= machineAt;
}

// The number reached them, or they answered it: a send that worked, a float
// that left, a status of sent, a counter we took or held at, a yes. A queued
// float (proactive.realmCheckAt) has not gone; a queued letter has only when
// it answers the agent's own yes ("audit").
const numberReachedThem = (o) =>
  (o.sends || []).some((s) => !s?.results || Object.values(s.results).some((r) => r?.ok))
  || Boolean(o.floatSentAt || o.counterHold || o.counterBand?.acceptedAt || o.counterBand?.movedAt)
  || Boolean(Number(o.agreed?.amount) > 0 || o.realm?.answer)
  || o.status === "sent" || (o.statusHistory || []).some((h) => h?.status === "sent")
  || o.autoSendPending?.by === "audit";

/**
 * waitsForPerson(offer, saved) → boolean
 *
 * The machine priced this house, no person stands behind the number, and the
 * agent has not been given it — so nothing sends it, floats it or quotes it
 * until a person does ("Check the price"). False for a house the machine may
 * price now (machineMayPrice: automatic pricing on, and the house came in
 * after it was turned on), and for a draft, which has no number to check.
 *
 * Reads lean rows. It says nothing about whether the offer is still open, and
 * a number given on a call or typed by hand is only in the thread: a caller
 * that has the thread asks numberGiven (shared/current-offer.js) too.
 */
export const waitsForPerson = (offer, saved) => offer?.status !== "draft" && appNumberUnchecked(offer, saved);

/**
 * appNumberUnchecked(offer, saved) → boolean
 *
 * waitsForPerson, and the same of a draft the app started: the number on it
 * is one a person hasn't finished. What the bot's own book asks (2026-12-16).
 * An offer form someone filled in by hand is theirs, not the app's.
 */
export function appNumberUnchecked(offer, saved) {
  if (!offer || offer.deal) return false;
  const amount = Math.round(Number(offer.cashAmount) || 0);
  if (!(amount > 0)) return false;
  const machines = Boolean(offer.autoUnderwrite) || (offer.requotes || []).length > 0
    || (offer.revisions || []).some((r) => MACHINE_REVISERS.has(r?.by) || r?.by === "walkaway");
  if (!machines || personBehindNumber(offer, amount) || numberReachedThem(offer)) return false;
  return !machineMayPrice(saved, offer.createdAt || offer.autoUnderwrite?.startedAt);
}

export const WAITS_FOR_PERSON_LINE = "waiting for you to approve the number";

/**
 * startedByPerson(offer) → boolean
 *
 * Someone has begun pricing this draft in the offer form: it holds a price, or
 * the form was saved with an ARV, repairs or comps on it. Needs the full row,
 * not a lean one. The machine never writes a price on a draft, and only the
 * form writes `letterTerms`, which is how its own ARV and comps are told apart.
 */
export function startedByPerson(offer) {
  if (!offer || offer.status !== "draft") return false;
  const d = offer.draft || {};
  const n = (v) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;
  if (n(offer.cashAmount) > 0 || n(d.cashPreview) > 0) return true;
  if (!Object.hasOwn(d, "letterTerms")) return false;
  const c = d.comps || {};
  return n(d.inputs?.arv) > 0 || n(d.inputs?.repairs) > 0 || n(d.inputs?.priceOverride) > 0 || Boolean(d.underwrite?.deal)
    || [c.selected, c.manual, c.captured, c.dismissed, d.scope].some((x) => Array.isArray(x) && x.length > 0);
}

/**
 * asksForWriteUp(offer) → boolean
 *
 * May the machine ask them to write it up on NWMLS forms (the hot push)? A
 * price both sides said yes to (pushesToPaper) at a number Matt approved.
 * pushesToPaper alone still means "a price is agreed" to everything else
 * that reads it (the focus house, the call list, the offer ladder).
 */
export const asksForWriteUp = (offer) => pushesToPaper(offer) && numberApproved(offer);

export function pushesToPaper(offer) {
  const heat = offerHeat(offer);
  if (!heat) return false;
  // Their yes was to a higher number than ours now: nothing is agreed at ours.
  if (agreedAboveOurNumber(offer)) return false;
  if (heat.by === "you" || priceAgreed(offer)) return true;
  return heat.signal === "writing_up";
}

/**
 * dealOutreachPaused(deal) → { status, name, contactId } | null
 *
 * Somebody is probably taking this one, so stop shopping it. Blasts, the
 * second wave, nudges to other buyers and the automatic dataroom invite all
 * ask this first; nothing that is already in flight is withdrawn and nobody
 * is told the deal is gone, because a soft commit is a maybe.
 *
 * Deliberately NOT dealSpokenFor. That one means the deal is taken — other
 * buyers hear "spoken for" and see no numbers, and the bot stands down. This
 * only stops new outreach, and it is derived, so putting the buyer back to
 * evaluating (or their passing) starts it again with no second switch to
 * remember.
 *
 * The one stored switch is yours: Stop outreach on the deal pane
 * (`deal.outreachStopped`). It wins over everything here and holds for every
 * buyer, the committed one included (no contactId), until you resume it.
 *
 * Both hold back the first text only (Matt, 2026-10-28: "outreach paused
 * should just be for initial outreach"). A buyer already talking about the
 * deal is still answered and followed up — access, a walkthrough time, the
 * package they asked for. What ends that is spokenForSomeoneElse.
 */
export const OUTREACH_PAUSING_STATUSES = new Set(["soft_commit", "committed"]);
export function dealOutreachPaused(deal) {
  if (!deal) return null;
  const stopped = dealOutreachStopped(deal);
  if (stopped) return { status: "stopped", name: "", contactId: "", at: stopped.at };
  const hit = (deal.investors || []).find((i) => OUTREACH_PAUSING_STATUSES.has(investorStatus(i?.status)));
  if (hit) return { status: investorStatus(hit.status), name: hit.name || "", contactId: hit.contactId || "" };
  if (deal.stage === "buyer_found") return { status: "committed", name: "", contactId: "" };
  return null;
}

/**
 * dealOutreachStopped(deal) → { at, by } | null
 *
 * You stopped outreach on this deal (Matt, 2026-10-01, 5232 S Yakima: "stop
 * outreach on this one completely"). No wave, blast or nudge puts the house in
 * front of a buyer. Since 2026-10-28 a buyer who writes about it is still
 * answered, and one who spoke up is still followed up and reminded of their
 * walkthrough (dealOutreachPaused).
 */
export function dealOutreachStopped(deal) {
  const s = deal?.outreachStopped;
  return s && s.at ? { at: s.at, by: s.by || "you" } : null;
}

/**
 * spokenForSomeoneElse(deal, contactId) → boolean
 *
 * The one thing that stops the machine answering or following up a buyer
 * already on a deal: it went to another buyer (dealSpokenFor). A stop or a
 * soft commit does not (dealOutreachPaused).
 */
export const spokenForSomeoneElse = (deal, contactId) =>
  dealSpokenFor(deal) && !(deal.investors || []).some((i) => i?.status === "committed" && i.contactId === contactId);

// The line an operator reads when something refused to go out because of it.
export const outreachPausedReason = (p, address = "") =>
  !p ? "" : p.status === "stopped"
    ? `you stopped outreach on ${address || "this deal"}`
    : p.status === "committed"
    ? `${address || "this deal"} has a committed buyer${p.name ? ` (${p.name})` : ""}`
    : `${address || "this deal"} is soft-committed${p.name ? ` to ${p.name}` : ""} — outreach is paused until that clears`;

/**
 * investorStatus(s) → one of INVESTOR_STATUSES
 *
 * Reads the legacy "sent" as "evaluating". Deals written before the status
 * was retired still carry it, and there is no migration: a buyer we'd sent
 * a deal to was being worked, which is what evaluating means.
 */
/**
 * buyersInPlay(deal.investors) → Set of contactIds actually working this deal.
 *
 * Committed or soft-committed always. Evaluating only while nobody has
 * committed — once a buyer has, the rest are backups, not buyers in play.
 * A pitch ("sent") and a pass never count.
 */
export function buyersInPlay(investors = []) {
  const list = investors || [];
  const taken = list.some((i) => i?.status === "committed" || i?.status === "soft_commit");
  const ids = new Set();
  for (const i of list) {
    if (!i?.contactId) continue;
    if (i.status === "committed" || i.status === "soft_commit" || (!taken && i.status === "evaluating")) ids.add(i.contactId);
  }
  return ids;
}

export function investorStatus(s) {
  const v = String(s || "").trim().toLowerCase();
  if (v === "sent") return "evaluating";
  return INVESTOR_STATUSES.includes(v) ? v : "evaluating";
}

export const OFFER_LIST_FIELDS = [
  "grokOffer", // priced on Grok Bot's numbers and sent by itself (ghl-broker/grok-offers.js)
  // The type set by hand ({value, by, at}, shared/offer-type.js): Agent, Direct to seller or Luxury.
  "offerType",
  "id", "locationId", "contactId", "contactName", "address", "cashAmount",
  "status", "statusAt", "statusNote", "deal", "sends", "ghl", "warnings",
  // Why we passed ({code, at, by}, WE_PASS_REASONS): the bot says it, the pill shows it.
  "passReason",
  // The bot's note about that pass (shared/pass-note.js): due, drafted, sent.
  "passNote",
  "anotherLook",
  // Small on purpose (scalars only — see auditTrail in auto-underwrite.js).
  // It rides on the lean row so the auto-underwrite daily cap and the 24h
  // dedupe can be answered without reading every offer document in full.
  "autoUnderwrite",
  // The outcome ledger ({status, ts, note} rows) — a counter with its number
  // is the one thing the Conversation AI needs from it, and it's small.
  "statusHistory", "realm",
  // Heat (offerHeat): the hand-set flag and the agreed price it is derived from,
  // and the take-back that cancels every agreed marker before it (priceAgreed).
  "hot", "agreed", "agreedCleared", "pin", "paperHeld", "autoSendPending", "autoSendGaveUp",
  // The agent sent the paper to sign ({at, kind}, pre-contract.js houseWordsUpdate).
  "paperAt",
  // Matt's approval of the number ({amount, at, by}, numberApproved).
  "approved",
  // When our number went out by text (a sent realm check): the offer is Sent
  // from then (shared/offer-stage.js) and its agent's card is at Offer Out.
  "floatSentAt",
  // The nightly sweep's close-out ({at, by, reason}): a house it passed on
  // unpriced reopens on the agent's numbers (shared/held-underwrites.js
  // reopensOnTheirNumbers), and the bot has to be able to tell.
  "retired",
  // Off-market (shared/off-market.js): {value, by, why, at} — our best deals.
  "offMarket",
  // The terms the letter named, stamped when it was made (termsOnLetter):
  // newer letters read the write-up terms, so the book says what the letter says.
  "terms",
  // Price once (shared/number-stance.js, 2026-10-15): a listed house too far
  // under the seller's number to text ({at, theirs, source, ratio, ours}, a
  // Today row), and a person marking that someone has seen it ({at, by}).
  "noFit", "seen",
  // The kind of house (shared/asset-type.js): {type, land, by, at}, so the
  // Offers and Deals rows can say "Manufactured · in a park".
  "asset",
  // How it was priced (shared/underwrite-model.js): "income" | "land", absent
  // for comps — so the re-pricing machines can leave a hand-priced one alone.
  "underwriteModel",
  // What the buyer-view checks did (shared/underwrite-checks.js
  // summarizeChecks): an ARV cut, a listings cap, an allowance total, flag
  // keys and a few short lines — so a row can say "street −5%, capped".
  "checks",
  // What the GHL Opportunities mirror last wrote ({ acquisitions, dispositions }),
  // so the reconcile can tell "unchanged" from a lean row.
  "mirror",
  // The newest counter with its number ({amount, at, source}), hoisted off
  // statusHistory so the auto-accept band can read it from a lean row.
  "counter",
  // Hold, then pass (counter-hold.js): {at, ours, theirs, nudges, replies} —
  // the Desk shows the next check-in and the day it passes off a lean row.
  "counterHold",
  // Where the conversation stands, for the pipeline board. Each is a handful
  // of scalars or a short array, well inside "a row must stay a row":
  //   proactive   {takeCheckAt, realmCheckAt} — which float has gone out
  //   followUps   ≤6 {kind, step, at, jobId} — which nudge rungs fired. The
  //               follow-up sweep reads sentSteps off THIS row, so without it
  //               here every exhausted rung was re-claimed daily on Postgres
  //               (the dedupe key made that harmless, but never "step 2 of 3").
  //   counterBand {acceptedAt|movedAt, amount, draftId} — the band's one exception used
  //               (movedAt: a walk-away step-up, never their yes)
  //   requotes    a few {ts, from, to, ...} — re-runs on the agent's numbers
  //   revisions   ≤20 {ts, from, to} — hand re-prices; with sends/requotes
  //               they say which row on a house is current (current-offer.js)
  //   pin         {at, by, note} — a person chose this row as current
  "proactive", "followUps", "counterBand", "requotes", "revisions",
  // What the machine read beside what Matt priced when he published its
  // draft (shared/calibration.js publishedFromOf): Lessons reads lean rows.
  "publishedFrom",
  // Before we sign (shared/pre-contract.js): your ticks {ticks: {key: {at}}}
  // and who it was pre-sold to {at, contactIds}, so Today can say what's open.
  "preContract", "presell",
  "createdAt", "updatedAt", "dateLabel", "validLabel",
  "pdfUrl", "imageUrl", "scopePdfUrl", "compsPdfUrl",
  "psaPdfUrl", "contractPdfUrl", "assignmentPdfUrl", "netSheetPdfUrl",
];

// The slice of `calc` a lean row keeps. `calc.settings` is a full
// effectiveSettings copy — the whole conversationAi blob and, on an offer
// written before 2026-12-05, every API key (new ones are stored without them,
// shared/settings-secrets.js) — so this is an ALLOWLIST, never a denylist: the cost model the agent-facing
// math reruns (shared/offer-breakdown.js offerMath) and the letter's terms.
// Never wholesaleFee: the column is built so the fee can't be read off it.
export const LEAN_CALC_SETTINGS = [
  "underwriteMode", "sellingCostPct", "flipProfitPct", "holdMonths", "holdingModel", "holdMonthlyCost",
  "loanToCostPct", "loanRatePct", "loanPointsPct", "taxRatePct", "insuranceRatePct", "utilitiesMonthly",
  "buyClosingPct", "showPricingMath",
  "offerExpires", "validityDays", "earnestMoney", "termFinancing", "termCondition", "termPossession",
];
// Of calc.offers.cash: the number and whether it can be explained. Never
// `breakdown` (it has a fee row) or `wholesaleFee`.
export const LEAN_CASH_FIELDS = ["amount", "mode", "underwater", "overridden"];

const pickKeys = (obj, keys) => {
  const out = {};
  if (obj && typeof obj === "object" && !Array.isArray(obj)) for (const k of keys) if (k in obj) out[k] = obj[k];
  return out;
};

// Only the terms the letter actually names — a row must stay a row.
function settingsTerms(st) {
  const terms = {};
  if (Number(st?.psa?.closingDays) > 0) terms.closingDays = Number(st.psa.closingDays);
  if (Number(st?.earnestMoney) > 0) terms.earnestMoney = Number(st.earnestMoney);
  for (const [k, v] of [["financing", st?.termFinancing], ["condition", st?.termCondition], ["possession", st?.termPossession]]) {
    if (String(v || "").trim()) terms[k] = String(v).trim();
  }
  return terms;
}

/**
 * termsOnLetter(settings) → the terms a new letter names, for the offer book
 *
 * One set of terms (2026-10-15): with the write-up terms saved, the letter's
 * earnest money is theirs ($1,000, not the letter's old $2,500) and it names
 * the inspection window. Stamped on the offer when it's made, so a letter
 * that went out before keeps the terms it said.
 */
export function termsOnLetter(settings = {}) {
  const terms = settingsTerms(settings);
  const w = writtenTerms(settings);
  if (w.fromWriteUp) {
    terms.earnestMoney = w.earnestMoney;
    if (w.inspectionDays > 0) Object.assign(terms, { inspectionDays: w.inspectionDays, ...(w.inspectionDaysMin > 0 && w.inspectionDaysMin < w.inspectionDays ? { inspectionDaysMin: w.inspectionDaysMin } : {}) });
  }
  return terms;
}

// What a deal on a row leaves behind: the buyer feedback package (every
// buyer's thread, hundreds of KB on a worked deal) and the post-mortem. On
// 2026-12-30 they were a quarter of the Offers page's whole list. Nothing
// reads either off a row: Deals, Lessons and the Line read the whole deal
// (store.listDeals), and the deal's own page opens the whole document.
export const LEAN_DEAL_DROPS = ["feedbackPackage", "postMortem"];
const leanDeal = (deal) => {
  if (!deal || typeof deal !== "object" || Array.isArray(deal) || !LEAN_DEAL_DROPS.some((k) => k in deal)) return deal;
  const out = { ...deal };
  for (const k of LEAN_DEAL_DROPS) delete out[k];
  return out;
};

/**
 * leanOfferDoc(doc) → what Postgres hands back for a lean read
 *
 * The JS twin of the projection in store.js (leanDocSql). The file backend
 * runs every lean read through it, so a test on the JSON store sees exactly
 * the trimmed doc production sees — a field the SQL drops is dropped here too,
 * instead of quietly surviving in tests and missing on prod.
 */
export function leanOfferDoc(doc) {
  if (!doc || typeof doc !== "object") return doc;
  const out = {};
  for (const k of OFFER_LIST_FIELDS) if (k in doc) out[k] = doc[k];
  if ("deal" in out) out.deal = leanDeal(out.deal);
  out.subjectHomeType = doc.snapshot?.subjectInfo?.homeType ?? doc.snapshot?.comps?.result?.info?.homeType ?? doc.draft?.subjectInfo?.homeType ?? null;
  // The lot, so a rural house (two acres or more) reads as one on a lean row.
  const lot = Number(doc.snapshot?.subjectInfo?.lotSqft ?? doc.draft?.subjectInfo?.lotSqft);
  out.subjectLotSqft = Number.isFinite(lot) && lot > 0 ? lot : null;
  // The figures behind the number. toListOffer reads them and drops them —
  // they reach the row as arv/repairs/askingPrice/terms/math, never as calc.
  const calc = doc.calc;
  out.calc = {
    inputs: calc?.inputs ?? null,
    settings: { ...pickKeys(calc?.settings, LEAN_CALC_SETTINGS), psa: { closingDays: calc?.settings?.psa?.closingDays ?? null } },
    offers: { cash: pickKeys(calc?.offers?.cash, LEAN_CASH_FIELDS) },
  };
  // A held draft has no calc; its figures sit on the draft. Its own key,
  // never `draft` — isDraftOffer reads that.
  out.draftInputs = doc.draft?.inputs ?? null;
  // The sale after we offered and the engine's walk-away (shared/lost-by.js),
  // only when there is one: the SQL strips the nulls.
  if (doc.priceWatch?.sold != null) out.soldAfter = doc.priceWatch.sold;
  if (doc.pricing?.walkAway != null) out.engineWalkAway = doc.pricing.walkAway;
  return out;
}

// Trim an offer to a table row. Two derived keys ride along:
//
//   expiresAt  the ⏱ marker needs calc.settings.{offerExpires,validityDays},
//              which is exactly the weight being dropped — so carry the
//              computed date (25 bytes) instead of its inputs (~1.4KB).
//   listOnly   the flag that says "this is a row, not a document". Callers
//              hydrate on it; nothing should read a fat field without it.
//
// Idempotent: re-trimming a row you already trimmed changes nothing.
export function toListOffer(offer) {
  if (!offer) return offer;
  const row = {};
  for (const k of OFFER_LIST_FIELDS) if (offer[k] !== undefined) row[k] = offer[k];
  // A deal keeps everything but its two heavy readings (LEAN_DEAL_DROPS).
  if (row.deal) row.deal = leanDeal(row.deal);
  const at = offerExpiresAt(offer);
  if (at) row.expiresAt = at.toISOString();
  // The kind of house (shared/asset-type.js): stored, else what Zillow said
  // — off the snapshot here, or the one field the lean SQL carries for it.
  if (!row.asset) {
    const derived = assetOf(offer) || (offer.subjectHomeType ? assetOf({ snapshot: { subjectInfo: { homeType: offer.subjectHomeType } } }) : null);
    if (derived) row.asset = derived;
  }
  // askingPrice  the list price lives at calc.inputs.askingPrice, inside the
  //              calc blob this trim drops. The reply agent quotes it to an
  //              agent who just named it, and its money guard flags any number
  //              it can't see — so without this every "your $525k asking"
  //              read as an invented figure.
  //              On Postgres the trim keeps a slice of calc for this
  //              (leanOfferDoc); a held draft keeps them on draft.inputs.
  const fromDraft = offer?.draftInputs || offer?.draft?.inputs || null;
  const asking = Number(offer?.askingPrice ?? offer?.calc?.inputs?.askingPrice ?? offer?.inputs?.askingPrice ?? fromDraft?.askingPrice) || 0;
  if (asking > 0) row.askingPrice = asking;
  // arv / repairs / terms  what the Conversation AI needs to explain an offer
  //              (behind its own switch) and to confirm the terms on the
  //              letter — a few numbers instead of the whole calc blob.
  const arv = Number(offer?.arv ?? offer?.calc?.inputs?.arv ?? fromDraft?.arv) || 0;
  if (arv > 0) row.arv = arv;
  const repairs = Number(offer?.repairs ?? offer?.calc?.inputs?.repairs ?? fromDraft?.repairs) || 0;
  if (repairs > 0) row.repairs = repairs;
  // math         how we got the number (shared/offer-breakdown.js): the costs
  //              and the % of ARV, for the bot and the send texts. Kept when
  //              re-trimming a row that already has it.
  const math = offer?.math || compactMath(offerMath(offer));
  if (math) row.math = math;
  const st = offer?.calc?.settings || null;
  if (offer?.terms) row.terms = offer.terms;
  else if (st) {
    const terms = settingsTerms(st);
    if (Object.keys(terms).length) row.terms = terms;
  }
  // How the house reached us (shared/lead-source.js), as its underwrite read
  // it: "agent_brought", "hook", "direct". The Line annotates the full read
  // over it; a plain row can say it without reading the timeline.
  if (!row.leadSource && offer?.leadSource?.source) row.leadSource = offer.leadSource;
  else if (!row.leadSource && offer?.autoUnderwrite?.leadSource) row.leadSource = { source: String(offer.autoUnderwrite.leadSource) };
  // soldAfter / engineWalkAway  what the house sold for after we offered (the
  //              price watch) and the engine's walk-away on it, for Lessons'
  //              "Houses we lost" (shared/lost-by.js). Their own keys, never
  //              priceWatch or pricing: the machines read those off a row.
  const sold = offer?.soldAfter || offer?.priceWatch?.sold || null;
  if (Number(sold?.price) > 0) row.soldAfter = { price: Math.round(Number(sold.price)), at: sold.at || null };
  const walk = Number(offer?.engineWalkAway ?? offer?.pricing?.walkAway) || 0;
  if (walk > 0) row.engineWalkAway = Math.round(walk);
  row.listOnly = true;
  return row;
}
