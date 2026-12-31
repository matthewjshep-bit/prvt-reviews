// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// offer-type.js — what kind of offer a row is, for the Offers page's filter.
//
// Matt, 2026-12-30: "the ability to filter offers by type: luxury, direct to
// seller, agent based". Nothing on an offer said which until now; the app
// only knew a luxury lot from everything else (asset-type.js isLuxuryLot).
//
//   agent    made through a listing agent: what an offer is unless told otherwise
//   seller   made to the homeowner (Direct to seller)
//   luxury   a luxury lot, bought from its owner and sold to a builder
//
// Worked out from the offer and its contact (offerTypeOf), and set by hand
// on the offer when that is wrong (`offer.offerType`, which always wins).
// A label for finding offers: it changes no price, text or lane.
// Pure; the broker attaches it to list rows (routes/offers.js readOfferList).

import { isLuxuryLot } from "./asset-type.js";
import { LOT_OWNER_TAG_PATTERNS } from "./lot-finder.js";

export const OFFER_TYPES = ["agent", "seller", "luxury"];
export const OFFER_TYPE_LABEL = { agent: "Agent", seller: "Direct to seller", luxury: "Luxury" };
export const isOfferType = (v) => OFFER_TYPES.includes(v);

// The lot finder's own events on a contact: someone it found, texted or heard from is an owner.
export const SELLER_EVENT_TYPES = ["lot_owner_queued", "lot_owner_sent", "lot_owner_replied", "lot_owner_stage"];
export const SELLER_PARTY = "owner";
// GHL tags that mark a homeowner, as last seen on the contact's stored profile.
// `*` stands for anything. `src-trustee-sale`: the trustee-sale sellers' list.
export const SELLER_TAGS_DEFAULT = [...LOT_OWNER_TAG_PATTERNS, "src-trustee-sale", "seller", "seller-*"];

const cleanTag = (t) => String(t ?? "").trim().toLowerCase().slice(0, 80);

/** normalizeOfferTypes(v) → { sellerTags }: settings.offerTypes, always whole. */
export function normalizeOfferTypes(v) {
  const tags = Array.isArray(v?.sellerTags) ? [...new Set(v.sellerTags.map(cleanTag).filter(Boolean))].slice(0, 40) : null;
  return { sellerTags: tags && tags.length ? tags : [...SELLER_TAGS_DEFAULT] };
}

/** tagMatches(tag, patterns) → whether a contact's tag fits one of the patterns. */
export function tagMatches(tag, patterns = SELLER_TAGS_DEFAULT) {
  const t = cleanTag(tag);
  if (!t) return false;
  return (patterns || []).some((p) => {
    const want = cleanTag(p);
    if (!want) return false;
    return want.endsWith("*") ? t.startsWith(want.slice(0, -1)) : t === want;
  });
}

/** The same patterns for SQL `like`: `*` at the end is `%`, and nothing else is a wildcard. */
export const sellerTagLikes = (patterns = SELLER_TAGS_DEFAULT) => (patterns || []).map(cleanTag).filter(Boolean)
  .map((p) => (p.endsWith("*") ? `${p.slice(0, -1).replace(/[\\%_]/g, "\\$&")}%` : p.replace(/[\\%_]/g, "\\$&")));

/**
 * normalizeOfferType(v) → { value, by, at } | null
 * The mark on an offer. by "you": set by hand, and nothing a machine works
 * out replaces it. Anything that isn't one of the three types is no mark.
 */
export function normalizeOfferType(v) {
  if (!v || typeof v !== "object" || !isOfferType(v.value)) return null;
  return { value: v.value, by: v.by === "machine" ? "machine" : "you", ...(Number.isFinite(Date.parse(v.at || "")) ? { at: new Date(v.at).toISOString() } : {}) };
}

/**
 * offerTypeOf(offer, { sellerIds }) → "agent" | "seller" | "luxury"
 *   sellerIds   a Set (or array) of contact ids known to be homeowners
 *               (store.listSellerContactIds)
 * In order: the mark set by hand; a luxury lot; an offer to a homeowner;
 * otherwise an agent's.
 */
export function offerTypeOf(offer, { sellerIds = null } = {}) {
  const set = normalizeOfferType(offer?.offerType);
  if (set) return set.value;
  if (isLuxuryLot(offer || {})) return "luxury";
  const has = sellerIds instanceof Set ? sellerIds.has(offer?.contactId) : Array.isArray(sellerIds) && sellerIds.includes(offer?.contactId);
  return offer?.contactId && has ? "seller" : "agent";
}

/** offerTypeWhy(offer, opts) → "set by you" | "a luxury lot" | "their contact is a homeowner" | "the default". */
export function offerTypeWhy(offer, opts = {}) {
  if (normalizeOfferType(offer?.offerType)) return "set by you";
  const t = offerTypeOf(offer, opts);
  return t === "luxury" ? "a luxury lot" : t === "seller" ? "their contact is a homeowner" : "the default";
}
