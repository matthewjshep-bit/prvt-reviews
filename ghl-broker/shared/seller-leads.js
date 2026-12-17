// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// seller-leads.js — the homeowners who said something other than no (Matt,
// 2026-12-14: "we need a better way to keep track of these people who replied
// affirmatively in our luxury tab").
//
// Owners who answered listed everyone who wrote back, a "not for sale" beside
// a "text me an offer", with nowhere to say what happened next. This reads
// each answer into a gist as it arrives (never storing the words), keeps the
// ones worth a number on a board, and holds what Matt decided about each:
// the stage, the number he gave, when to go back, and his own note.
//
// Pure: the reading, the stages, and the fold over their timeline. The events
// are contact_events rows, so there is no table of its own.

import { isAutoReply } from "./brush-offs.js";
import { saysWrongPerson, wrongPersonMaybe } from "./opt-out.js";

export const SELLER_REPLIED = "lot_owner_replied";   // shared/lot-finder.js LOT_OWNER_EVENTS.replied
export const SELLER_MARKED = "lot_owner_stage";

// One set of stages for the whole Sellers page (Matt, 2026-12-15: "efficient,
// effective, and minimal"). "new" and "offered" keep their keys from the first
// board, so every mark already saved still reads.
export const SELLER_STAGES = [
  { key: "talk", label: "Talk to them" },
  { key: "new", label: "Needs our offer" },
  { key: "offered", label: "Offer out" },
  { key: "contract", label: "Under contract" },
  { key: "later", label: "Follow up later" },
  { key: "closed", label: "Not a lead" },
];
const STAGE_KEYS = new Set(SELLER_STAGES.map((s) => s.key));

// What an answer amounts to. The first three make a lead.
export const SELLER_READS = {
  price: "asked about price",
  interested: "open to talking",
  later: "not yet",
  no: "said no",
  wrong: "wrong person",
  auto: "auto-reply",
};
const LEAD_READS = new Set(["price", "interested", "later"]);
const ENDS_IT = new Set(["no", "wrong"]);

const clean = (s) => String(s || "").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

const STOP_RX = /\b(?:stop|unsubscribe|remove me|take me off|(?:do not|don't|dont|never|quit)(?: you)?(?: ever)? (?:text|contact|call|message|bother)(?:ing)?|leave me alone|gtfo|f+u+c*k+ (?:off|you))\b/i;
const AUTO_RX = /\b(?:i'?m driving|sent from my car|do not disturb)\b/i;
const WRONG_RX = /\bwrong (?:(?:number|person|house|address)\b|#)|\bthis (?:is not|isn't) (?!for sale|a good|the (?:right )?time|something|interesting)[a-z]+[.! ]*$|\b(?:no one|nobody|there's no|there is no) .{0,20}\b(?:here|by that name)\b|\bi(?:'m| am) not (?!interested|selling|looking|sure|ready|in |at |going|able|the one|opposed|against|available)[a-z]+[.! ]*$|\bnot my (?:property|house|home)\b|\bdo(?:n't| not) know (?:any(?:one|body)|who)\b|\bno longer (?:there|live|at)\b|\bi(?:'m| am)? (?:just )?(?:rent|a renter|a tenant)\b|\b(?:don't|do not|never|no longer) own(?:ed)?\b|\b(?:already )?sold (?:it|that house|the house)\b/i;
// Open at a price, said beside a no ("not looking to sell, but if the price is
// right…"): the likeliest lead there is, so it is read before any no.
const AT_A_PRICE_RX = /\b(?:if|when|unless|depends|only if)\b.{0,30}\b(?:price|offer|number|money)\b|\b(?:price|offer|number)\b.{0,12}\b(?:is|was|were) (?:right|good|attractive)\b|\b(?:would|might|may|could|we'd|i'd)(?: only)? (?:consider|entertain|listen|sell)\b.{0,40}(?:\d|\boffer\b|\bprice\b|\bright\b)|\boffer (?:i|we|that i|that we) (?:simply )?(?:couldn't|can't|could not) (?:refuse|pass)|\b(?:always|happy to) listen\b|\babove[- ]market\b|\bif (?:there (?:was|were)|you (?:have|had|made)) an? .{0,15}offer\b/i;
const PRICE_RX = /\b(?:text|send|make|give|shoot|email) (?:me|us) (?:an?|your|the)?\s*(?:best |written |real |cash )*(?:offer|number|price)\b|\bwhat(?:'s| is| would be|s) (?:your|the) (?:best )?(?:offer|number|price)\b|\bwhat (?:price|number|amount)\b|\bknow what your (?:number|offer|price)\b|\bstart with a \d\b|\bhow much\b|\bbe worth\b|\b(?:big|large|wide|huge) range\b|\brange is\b|\bmore (?:precise|specific|exact|accurate)\b|\b(?:worth|need|want|take|least|for|over|above|around|under|at)\s+(?:more than |at least |about |around |over )*\$?\d+(?:\.\d+)?\s*(?:m|mil|mill|million|k)\b|\$\s?\d|\bright (?:price|offer|number)\b|\b(?:at|for) that price\b|\btoo low\b|\bdepends on (?:the|your) (?:number|price|offer)\b|\bworth (?:way |a lot |much )?more\b/i;
const LATER_RX = /\bnot (?:right now|now|yet|at (?:this|the) (?:time|moment)|today)\b|\b(?:maybe|try|ask|check|reach out|text|call)\b.{0,25}\b(?:later|next|in a (?:few|couple))\b|\bmaybe in \d+ years?\b|\b(?:check|circle|reach|touch) (?:back|base)\b|\bwill be selling in\b|\bkeep (?:you|me) in mind\b|\b(?:next (?:year|spring|summer|fall|winter)|down the road|few (?:months|years)|some ?day)\b/i;
const NO_RX = /\bnot (?:at all|really|even) interested\b|\bno plans?\b|\b(?:only|my forever|our forever) (?:place|home|house)\b|\bnot? (?:for sale|interested|selling|looking to sell|going to sell)\b|\bno interest\b|\b(?:won't|will not|wouldn't|would not|never|don't want to|do not want to|not going to|no plans? to) (?:be )?(?:sell|selling|consider)\b|\bwaste (?:of )?(?:my )?time\b/i;
const OPENS_NO_RX = /^(?:no|nope|nah)\b(?! (?:problem|worries|rush|timeline))/i;
const FLAT_NO_RX = /^(?:no|nope|nah|no thanks?|no,? thank you|no sir|pass|hard pass)(?:[\s,.!]*(?:thanks?|thank you|sorry))*[\s.!]*$/i;
const YES_RX = /^(?:(?:oh|hi|hey|hello|well|ok|okay)[,! ]+)?(?:yes|yeah|yep|yup|sure|maybe|possibly|perhaps|depends|i might|we might|potentially)\b|\b(?:i'?m|i am|we'?re|we are|might be|could be|very|still) (?:interested|open)\b|\binterested\b|\b(?:call|text|email|phone) me\b|\b(?:me|us) a (?:call|ring|buzz)\b|\b(?:get|hop|jump) on (?:the phone|a call)\b|\b(?:discuss|talk about|thinking (?:about|of)|consider(?:ing)?) (?:possibly )?selling\b|\bi(?:'d|'ll| would| will)(?: \w+)? sell\b|\bcan(?:'t| no longer|not) afford\b|\blet me know\b|\bvisit\b|\b(?:let'?s|we can|happy to|love to|like to|can we) (?:talk|chat|meet|discuss|hear)\b|\b(?:would|might|may|could) consider\b|\btell me more\b|\bopen to\b|\bworth a (?:chat|talk)\b/i;

/**
 * readSellerReply(text) → a SELLER_READS key, or "unclear".
 *
 * Asking about money outranks a no in the same text: "not interested at that
 * price" is a counter. A stop outranks everything.
 */
export function readSellerReply(text = "") {
  const t = clean(text);
  if (!t) return "unclear";
  if (STOP_RX.test(t)) return "no";
  if (AUTO_RX.test(t) || isAutoReply(t)) return "auto";
  if (AT_A_PRICE_RX.test(t)) return "price";
  if (WRONG_RX.test(t) || saysWrongPerson(t) || wrongPersonMaybe(t)) return "wrong";
  if (FLAT_NO_RX.test(t)) return "no";
  if (PRICE_RX.test(t)) return "price";
  if (LATER_RX.test(t)) return "later";
  if (NO_RX.test(t) || OPENS_NO_RX.test(t)) return "no";
  if (YES_RX.test(t)) return "interested";
  return "unclear";
}

const DAY_RX = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s) => DAY_RX.test(s) && Number.isFinite(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;

/**
 * sellerMark(patch, prev) → { ok: true, mark } | { ok: false, error }
 *
 * What Matt saved, laid over what stood: only the keys sent change, so a
 * note typed after a price keeps the price. Null or "" clears one.
 */
export function sellerMark(patch = {}, prev = null) {
  const out = { stage: prev?.stage || "new", price: prev?.price ?? null, followUpOn: prev?.followUpOn ?? null, note: prev?.note || "" };
  if (patch.stage !== undefined) {
    if (!STAGE_KEYS.has(patch.stage)) return { ok: false, error: `stage must be one of ${[...STAGE_KEYS].join(", ")}` };
    out.stage = patch.stage;
  }
  if (patch.price !== undefined) {
    if (patch.price === null || patch.price === "") out.price = null;
    else {
      const n = Number(String(patch.price).replace(/[$,\s]/g, ""));
      if (!Number.isFinite(n) || n <= 0 || n > 1e9) return { ok: false, error: "that price isn't a number" };
      out.price = Math.round(n);
    }
  }
  if (patch.followUpOn !== undefined) {
    if (!patch.followUpOn) out.followUpOn = null;
    else if (!validDay(String(patch.followUpOn))) return { ok: false, error: "the follow-up day must be a date" };
    else out.followUpOn = String(patch.followUpOn);
  }
  if (patch.note !== undefined) out.note = String(patch.note || "").trim().slice(0, 500);
  return { ok: true, mark: out };
}

/**
 * sellerEntry(body) → { ok: true, entry: { contactId, name, firstName, lastName, phone, address, patch } } | { ok: false, error }
 *
 * A seller Matt adds by hand (2026-12-15: "need a way to manually add
 * sellers… to keep track of"): someone already in GHL (contactId), or a new
 * person by name, phone or just the house. A phone is optional, but one that
 * isn't a whole US number is refused: it is how a duplicate contact is caught.
 */
export function sellerEntry(body = {}) {
  const word = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const contactId = word(body.contactId, 64);
  const name = word(body.name, 120);
  const address = word(body.address, 120);
  const typed = word(body.phone, 40);
  const d = typed.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (!contactId && typed && d.length !== 10) return { ok: false, error: "that phone number isn't 10 digits" };
  if (!contactId && !name && !address && !typed) return { ok: false, error: "add a name, a phone or an address" };
  const stage = body.stage || "new";
  if (stage === "closed") return { ok: false, error: "pick a stage they're in now" };
  const m = sellerMark({ stage, note: body.note || "" });
  if (!m.ok) return m;
  const [firstName = "", ...rest] = name.split(" ");
  return { ok: true, entry: { contactId, name, firstName, lastName: rest.join(" "), phone: typed && d.length === 10 ? `+1${d}` : "", address,
    patch: { stage: m.mark.stage, ...(m.mark.note ? { note: m.mark.note } : {}) } } };
}

/**
 * foldSellers(events) → { leads, marked }
 *
 *   leads   [{ contactId, at, street, replies, read, stage, price, priceAt, followUpOn, note, markedAt }]
 *   marked  Set of every contactId Matt has put a stage on, closed ones too
 *
 * A person is a lead once an answer of theirs reads as price, interested or
 * later and no later answer ends it, or once Matt puts them on the board.
 * His stage stands until they answer again: a closed owner who writes back
 * with interest comes back, and one who says no after a number leaves.
 * `read` is their newest telling answer, so a "thank you" after "send me an
 * offer" still reads as the offer.
 */
export function foldSellers(events = []) {
  const by = new Map();
  for (const e of events || []) {
    if (!e?.contactId || (e.type !== SELLER_REPLIED && e.type !== SELLER_MARKED)) continue;
    if (!by.has(e.contactId)) by.set(e.contactId, []);
    by.get(e.contactId).push(e);
  }
  const leads = [];
  const marked = new Set();
  for (const [contactId, list] of by) {
    list.sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
    const r = { contactId, at: "", street: "", replies: 0, read: "", stage: "", price: null, priceAt: "", followUpOn: null, note: "", markedAt: "" };
    for (const e of list) {
      const street = String(e.address || "").split(",")[0].trim();
      if (street) r.street = street;
      if (e.type === SELLER_MARKED) {
        const m = sellerMark(e.data || {});
        if (!m.ok) continue;
        // When our number went to them: the save that first carried this number.
        if (m.mark.price !== r.price) r.priceAt = m.mark.price ? String(e.at || "") : "";
        Object.assign(r, m.mark, { markedAt: String(e.at || "") });
        marked.add(contactId);
        continue;
      }
      r.replies++;
      r.at = String(e.at || "");
      const read = String(e.data?.read || "");
      if (LEAD_READS.has(read)) {
        r.read = read;
        if (!r.stage || r.stage === "closed") r.stage = read === "later" ? "later" : "new";
      } else if (ENDS_IT.has(read)) {
        r.read = read;
        if (r.stage) r.stage = "closed";
      }
    }
    if (r.stage && r.stage !== "closed") leads.push(r);
  }
  return { leads: leads.sort((a, b) => (b.at || b.markedAt).localeCompare(a.at || a.markedAt)), marked };
}

/** The latest saved mark in one person's events, or null. */
export function lastMark(events = []) {
  const m = (events || []).filter((e) => e?.type === SELLER_MARKED).sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")))[0];
  const r = m ? sellerMark(m.data || {}) : null;
  return r?.ok ? r.mark : null;
}

/** followUpDue(lead, today) → true when the day Matt set is today or past (today: YYYY-MM-DD). */
export const followUpDue = (lead, today) => Boolean(lead?.followUpOn && today && lead.followUpOn <= today);

/**
 * sellersWaiting(leads, today) → how many sellers need something from us: the
 * ones to talk to, the ones with no number yet, and anyone whose follow-up day
 * has come, each once. The Luxury pill's count.
 */
export const sellersWaiting = (leads = [], today = "") =>
  (leads || []).filter((l) => l.stage === "talk" || l.stage === "new" || (l.stage !== "closed" && followUpDue(l, today))).length;

/** sellersByStage(leads, today) → [{ key, label, rows }] for the open stages, the due ones first in each. */
export function sellersByStage(leads = [], today = "") {
  const due = (l) => (followUpDue(l, today) ? 0 : 1);
  return SELLER_STAGES.filter((s) => s.key !== "closed").map((s) => ({
    ...s,
    rows: (leads || []).filter((l) => l.stage === s.key)
      .sort((a, b) => due(a) - due(b) || String(b.at || b.markedAt || "").localeCompare(String(a.at || a.markedAt || ""))),
  }));
}

// ---- our offer, tied to the seller (2026-12-15) ----
// Matt: "have a way to associate offers, like our offer, to a seller so that
// we can easily track an offer gone to a seller." The seller row carries our
// number and the day it went (priceAt, off the saves); when a written lot
// offer exists for the same contact it is linked on the row, and a seller who
// only has a written offer (never answered a text) is listed as Offer out.

const DEAD_OFFER = new Set(["passed", "we_passed", "unavailable"]);
const offerAt = (o) => String(o?.statusAt || o?.updatedAt || o?.createdAt || "");
const offerState = (o) => o?.status || (o?.deal ? "accepted" : (o?.sends || []).length ? "sent" : "new");

/**
 * linkedOffer(offers) → the one offer to show for a seller, or null: the
 * newest live one that went out, else their newest live one (a draft to
 * finish), else the newest one that died. A dead one still links (2026-12-15):
 * the conversation files a seller's "no" as a pass on the offer for their
 * house, and the editor keeps one offer a house, so "Write offer" on such a
 * seller landed on that passed offer anyway. Retired ones are never the link.
 */
export function linkedOffer(offers = []) {
  const mine = (offers || []).filter((o) => o && !o.retired && !o.supersededBy);
  const live = mine.filter((o) => !DEAD_OFFER.has(offerState(o)));
  const newest = (list) => [...list].sort((a, b) => offerAt(b).localeCompare(offerAt(a)))[0] || null;
  return newest(live.filter((o) => offerState(o) !== "draft" && offerState(o) !== "new")) || newest(live) || newest(mine);
}

/**
 * sellerBook({ leads, offers }) → the Sellers page's rows: every lead with its
 * linked offer (`offer`), then a row for each contact who only has a written,
 * priced offer out. Those read as Offer out (Under contract once accepted)
 * until Matt saves anything on them, which puts them on the board for good.
 */
export function sellerBook({ leads = [], offers = [] } = {}) {
  const by = new Map();
  for (const o of offers || []) {
    if (!o?.contactId) continue;
    if (!by.has(o.contactId)) by.set(o.contactId, []);
    by.get(o.contactId).push(o);
  }
  const rows = (leads || []).map((l) => {
    // The page's own rows first (whole offers); else the one the broker linked.
    const offer = linkedOffer(by.get(l.contactId)) || l.offer || null;
    by.delete(l.contactId);
    return { ...l, offer };
  });
  for (const [contactId, list] of by) {
    const offer = linkedOffer(list);
    if (!offer || !(Number(offer.cashAmount) > 0) || ["draft", "new"].includes(offerState(offer)) || DEAD_OFFER.has(offerState(offer))) continue;
    rows.push({ contactId, name: offer.contactName || "", street: String(offer.address || "").split(",")[0].trim(), at: "", replies: 0, read: "",
      stage: offerState(offer) === "accepted" ? "contract" : "offered", price: Number(offer.cashAmount), priceAt: offerAt(offer),
      followUpOn: null, note: "", markedAt: "", offerOnly: true, offer });
  }
  return rows;
}
