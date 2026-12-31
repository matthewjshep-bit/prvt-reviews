// offer-type.test.mjs — which type an offer is filed under.
//   node --test shared/offer-type.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { OFFER_TYPES, OFFER_TYPE_LABEL, SELLER_TAGS_DEFAULT, normalizeOfferType, normalizeOfferTypes, offerTypeOf, offerTypeWhy, sellerTagLikes, tagMatches } from "./offer-type.js";

const lot = { contactId: "c-owner", asset: { type: "sfr", lane: "luxury", by: "you" } };
const house = { contactId: "c-agent", asset: { type: "sfr", by: "underwrite" } };

test("an offer is an agent's unless something says otherwise", () => {
  assert.equal(offerTypeOf(house), "agent");
  assert.equal(offerTypeOf({}), "agent");
  assert.equal(offerTypeOf(null), "agent");
  assert.equal(offerTypeOf(house, { sellerIds: new Set(["someone-else"]) }), "agent");
  assert.equal(offerTypeWhy(house), "the default");
});

test("a luxury lot is Luxury, and an offer to a homeowner is Direct to seller", () => {
  assert.equal(offerTypeOf(lot), "luxury");
  assert.equal(offerTypeOf({ contactId: "c-owner" }, { sellerIds: new Set(["c-owner"]) }), "seller");
  assert.equal(offerTypeOf({ contactId: "c-owner" }, { sellerIds: ["c-owner"] }), "seller", "a plain list works too");
  // A luxury lot stays Luxury even though its contact is a homeowner.
  assert.equal(offerTypeOf(lot, { sellerIds: new Set(["c-owner"]) }), "luxury");
  assert.equal(offerTypeOf({ contactId: "" }, { sellerIds: new Set([""]) }), "agent", "no contact is nobody's");
  assert.equal(offerTypeWhy({ contactId: "c-owner" }, { sellerIds: new Set(["c-owner"]) }), "their contact is a homeowner");
});

test("the type set by hand on the offer wins over everything worked out", () => {
  assert.equal(offerTypeOf({ ...lot, offerType: { value: "agent", by: "you" } }, { sellerIds: new Set(["c-owner"]) }), "agent");
  assert.equal(offerTypeOf({ ...house, offerType: { value: "seller", by: "you" } }), "seller");
  assert.equal(offerTypeOf({ ...house, offerType: { value: "luxury" } }), "luxury");
  assert.equal(offerTypeWhy({ ...house, offerType: { value: "seller", by: "you" } }), "set by you");
  // A mark that isn't one of the three is no mark.
  assert.equal(offerTypeOf({ ...lot, offerType: { value: "wholesale" } }), "luxury");
  assert.equal(offerTypeOf({ ...house, offerType: "seller" }), "agent");
});

test("the mark kept on an offer is a known type, who set it and when", () => {
  assert.deepEqual(normalizeOfferType({ value: "seller", by: "you", at: "2026-12-31T10:00:00Z", extra: 1 }), { value: "seller", by: "you", at: "2026-12-31T10:00:00.000Z" });
  assert.deepEqual(normalizeOfferType({ value: "agent", by: "machine" }), { value: "agent", by: "machine" });
  assert.equal(normalizeOfferType({ value: "nope" }), null);
  assert.equal(normalizeOfferType(null), null);
  for (const t of OFFER_TYPES) assert.ok(OFFER_TYPE_LABEL[t], `${t} has a name on the page`);
});

test("a contact's tag marks a homeowner by exact name or by its start", () => {
  assert.ok(tagMatches("lot-owner"));
  assert.ok(tagMatches("Lot-Pocket-Magnolia"));
  assert.ok(tagMatches(" SRC-TRUSTEE-SALE "));
  assert.ok(tagMatches("seller-preforeclosure"));
  assert.ok(!tagMatches("agent"));
  assert.ok(!tagMatches("resellers"), "a pattern's start is the tag's start");
  assert.ok(!tagMatches("lot-owners-list"), "an exact name is exact");
  assert.ok(!tagMatches(""));
  assert.ok(tagMatches("probate", ["probate"]));
});

test("the saved tag list is cleaned, and an empty one falls back to the usual tags", () => {
  assert.deepEqual(normalizeOfferTypes(null).sellerTags, SELLER_TAGS_DEFAULT);
  assert.deepEqual(normalizeOfferTypes({ sellerTags: [] }).sellerTags, SELLER_TAGS_DEFAULT);
  assert.deepEqual(normalizeOfferTypes({ sellerTags: [" Probate ", "probate", "", "src-*"] }).sellerTags, ["probate", "src-*"]);
  assert.deepEqual(normalizeOfferTypes({ sellerTags: "probate" }).sellerTags, SELLER_TAGS_DEFAULT);
});

test("the tags as SQL patterns: only a trailing star is a wildcard", () => {
  assert.deepEqual(sellerTagLikes(["lot-owner", "lot-pocket-*", "50%_off", "a_b*"]), ["lot-owner", "lot-pocket-%", "50\\%\\_off", "a\\_b%"]);
});
