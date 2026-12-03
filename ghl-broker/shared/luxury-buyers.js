// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// luxury-buyers.js — who we can sell a teardown lot to (Matt, 2026-12-01:
// "prioritize the buyers first… go into luxury and see basically all of our
// buyers and their buy box for dispositions").
//
// The luxury lane is reverse wholesaling: the buyer list and each buyer's buy
// box come first, then the owners who match. So the Luxury page opens on
// Buyers: the book (Dispositions) narrowed to the people a lot goes to, each
// with what they build, where, and the box they gave us.
//
// A luxury buyer is anyone the book holds evidence builds or buys land:
//   - a builder the lot finder found off a new build that sold in a pocket
//     (tagged dispo-source-builder-exits, lot-pocket-<id>);
//   - a builder found off permits, or tagged builder / new construction
//     (markets.types new-construction, as the ranker already reads them);
//   - a buy box that says land;
//   - their own words (investor_reads): a strategy of new construction or
//     land / subdivide, or "who they are" is a builder.
// Someone who said mobile homes only is out, as on any lot (buyerTypeFit).
// Evidence is additive; nobody is dropped for having a flipper's tag too.
// An agent is out whatever the evidence (Matt, 2026-12-01: "exclude the
// agents. We want only people who actually buy properties: developers,
// builders"): a listing agent the lot finder kept as a reference
// (lot-listing-agent), an agent tag, a read that says agent-investor, or a
// brokerage's email or company name (agentNotBuyer).
//
// Pure: rows off GET /api/dispo/investors (tags, markets, buybox, read.fields)
// and GET /api/lot-finder/builders. No I/O.

import { buyerTypeFit, LUXURY_LANE } from "./asset-type.js";
import { PROPERTY_TYPE_LABELS } from "./buybox.js";
import { priceBand as readPriceBand } from "./investor-read.js";
import { WA_CITY_COORDS } from "./wa-city-coords.js";

export const BUILDER_EXITS_TAG = "dispo-source-builder-exits";
const POCKET_TAG = /^lot-pocket-(.+)$/;

// Why someone is on the luxury list, in the order they show. Each is one
// piece of evidence; a buyer can carry several.
export const LUXURY_WHY = Object.freeze({
  sold_build: "sold a new build in a pocket",
  builds: "builds",
  land_box: "buy box says land",
  said_builds: "said new construction",
  said_land: "said land",
  said_builder: "told us they're a builder",
});

const low = (t) => String(t || "").toLowerCase();

// The marks of an agent. Tags: the lot finder's listing-agent reference, the
// Dispositions role tag, the agent outreach batches, and a bare agent /
// realtor. Words: a brokerage name in their company or email domain. A
// builder whose email is at their own construction company is untouched.
const AGENT_TAG = /^(lot-listing-agent|dispo-role-realtor|agent|realtor|listing-agent|agent-list(-.*)?|agent-outreach(-.*)?)$/;
const BROKERAGE = /(^|[^a-z])(windermere|compass|john ?l\.? ?scott|johnlscott|keller ?williams|kw\.com|redfin|re\/?max|sotheby'?s?|coldwell ?banker|cbrealty|exp ?realty|century ?21|berkshire ?hathaway|bhhs|realogy|realty|real ?estate|brokerage|realtors?)([^a-z]|$)/;
export const AGENT_NOT_BUYER = "an agent, not a buyer";

/**
 * agentNotBuyer(investor) → "" | why
 *
 * Why this record reads as an agent rather than a buyer, in a few words, or
 * "" when nothing says so.
 */
export function agentNotBuyer(i = {}) {
  const tag = (i.tags || []).map(low).find((t) => AGENT_TAG.test(t));
  if (tag) return tag === "lot-listing-agent" ? "the listing agent on a new build" : `tagged "${tag}"`;
  const f = i.read?.fields || {};
  if (low(f.role) === "agent_investor") return "told us they're an agent";
  const domain = low(i.email).split("@")[1] || "";
  if (domain && BROKERAGE.test(domain.replace(/\./g, " "))) return "a brokerage email";
  if (BROKERAGE.test(low(f.company))) return "a brokerage";
  return "";
}

/** pocketsOf(investor) → the pocket ids off their lot-pocket-* tags. */
export function pocketsOf(i = {}) {
  const out = [];
  for (const t of i.tags || []) {
    const m = low(t).match(POCKET_TAG);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/**
 * luxuryBuyerFit(investor) → { fits, why: [key…], refuses, agent }
 *
 * `fits` is whether a luxury lot is theirs to see: at least one piece of
 * evidence, no stated refusal, and not an agent. `why` lists the evidence,
 * keys of LUXURY_WHY; `agent` is agentNotBuyer's reason, or "".
 */
export function luxuryBuyerFit(i = {}) {
  const tags = (i.tags || []).map(low);
  const types = i.markets?.types || [];
  const b = i.buybox || {};
  const f = i.read?.fields || {};
  const why = [];
  if (tags.includes(BUILDER_EXITS_TAG)) why.push("sold_build");
  if (tags.includes("builder") || tags.includes("dispo-source-permits") || types.includes("new-construction")) why.push("builds");
  if ((b.propertyTypes || []).map(low).includes("land") || (f.property_types || []).map(low).includes("land")) why.push("land_box");
  const strategies = (f.strategies || []).map(low);
  if (strategies.includes("new_construction")) why.push("said_builds");
  if (strategies.includes("land_development")) why.push("said_land");
  if (low(f.role) === "builder") why.push("said_builder");
  const refuses = buyerTypeFit(i, { type: "sfr", lane: LUXURY_LANE }).refuses;
  const agent = agentNotBuyer(i);
  return { fits: why.length > 0 && !refuses && !agent, why, refuses, agent };
}

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const sqft = (n) => `${Math.round(n).toLocaleString("en-US")}+ sqft`;
const money = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n % 1e6 ? 1 : 0).replace(/\.0$/, "")}M` : `$${Math.round(n / 1000)}k`);
// The record's band, short: "$1.5M–$2.5M", "up to $2M", "$1M+".
const band = (b = {}) => {
  const lo = num(b.priceMin), hi = num(b.priceMax);
  if (lo && hi) return `${money(lo)}–${money(hi)}`;
  if (hi) return `up to ${money(hi)}`;
  if (lo) return `${money(lo)}+`;
  return "";
};

/**
 * luxuryBuyBox(investor) → [string…]: the buy box as a lot buyer reads it.
 *
 * The record's facts first (the box deals go out on), their own words where
 * the record is silent: the lot they need, the price band, the kinds, what
 * rules a lot out. Empty when nobody has asked them yet.
 */
export function luxuryBuyBox(i = {}) {
  const b = i.buybox || {};
  const f = i.read?.fields || {};
  const out = [];
  const lot = num(b.lotMin) ?? num(f.lot_min);
  if (lot) out.push(`lots ${sqft(lot)}`);
  const price = band(b) || readPriceBand(f) || "";
  if (price) out.push(price);
  const kinds = (b.propertyTypes?.length ? b.propertyTypes : f.property_types || []).map((t) => PROPERTY_TYPE_LABELS[t] || t).filter(Boolean);
  if (kinds.length) out.push(kinds.join(", "));
  const no = String(b.exclusions || "").trim() || (f.dealbreakers || []).join(", ");
  if (no) out.push(no);
  return out;
}

/**
 * builderExits(rows) → Map(contactId → { sold, bought, lastExit, lots, lotBuys, addresses })
 *
 * What each builder in the book has built and sold, off the lot finder's
 * `lot_builders` rows (one per new build that sold; the imported ones carry
 * the builder's contactId). `lastExit` is the newest sale: { price, date,
 * address }. `lots` and `lotBuys` are [lo, hi] over the builds that had the
 * number.
 */
export function builderExits(rows = []) {
  const out = new Map();
  for (const r of rows) {
    const id = r?.contactId;
    if (!id) continue;
    const d = r.doc || {};
    const price = num(d.builderExit?.price) ?? num(d.exitPrice);
    const date = String(d.builderExit?.date || d.exitDate || "");
    const cur = out.get(id) || { sold: 0, bought: 0, lastExit: null, lots: null, lotBuys: null, addresses: [] };
    if (d.address) cur.addresses.push(String(d.address).split(",")[0]);
    // A county lot buy (shared/county-builders.js) is a lot they hold, not a sale.
    if (d.kind === "lot_buy") cur.bought++;
    else {
      cur.sold++;
      if (!cur.lastExit || date > String(cur.lastExit.date || "")) cur.lastExit = { price, date, address: String(d.address || "").split(",")[0] };
    }
    const lot = num(d.lotSqft);
    if (lot) cur.lots = cur.lots ? [Math.min(cur.lots[0], lot), Math.max(cur.lots[1], lot)] : [lot, lot];
    const paid = num(d.priorLotPrice);
    if (paid) cur.lotBuys = cur.lotBuys ? [Math.min(cur.lotBuys[0], paid), Math.max(cur.lotBuys[1], paid)] : [paid, paid];
    out.set(id, cur);
  }
  return out;
}

const k = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const range = (pair, fmt) => (pair ? (pair[0] === pair[1] ? fmt(pair[0]) : `${fmt(pair[0])}–${fmt(pair[1])}`) : "");

/** builtLine(exits) → "3 sold · last $3.4M (2026-05) · lots 9k–12k sqft · paid $1.2M–$1.5M for the lot" */
export function builtLine(x) {
  if (!x?.sold && !x?.bought) return "";
  const parts = [];
  if (x.sold) parts.push(`${x.sold} sold`);
  if (x.bought) parts.push(`${x.bought} lot${x.bought === 1 ? "" : "s"} bought, not sold yet`);
  if (x.lastExit?.price) parts.push(`last ${money(x.lastExit.price)}${x.lastExit.date ? ` (${x.lastExit.date.slice(0, 7)})` : ""}`);
  if (x.lots) parts.push(`lots ${range(x.lots, k)} sqft`);
  if (x.lotBuys) parts.push(`paid ${range(x.lotBuys, money)} for the lot`);
  return parts.join(" · ");
}

/**
 * buildersNotInBook(rows) → the lot finder's builders who aren't buyers yet,
 * newest sale first: found with no number yet, skipped, or still being
 * looked up. An imported builder is in the book and shows there instead.
 */
export function buildersNotInBook(rows = []) {
  return rows
    .filter((r) => r && r.status !== "imported")
    .sort((a, b) => String(b.doc?.exitDate || b.doc?.priorLotDate || "").localeCompare(String(a.doc?.exitDate || a.doc?.priorLotDate || "")));
}

/**
 * buyerPlaces(investors, pockets) → [{ key, kind, id, label, lat, lng, buyers: [contactId…] }]
 *
 * Where each buyer's focus is, as places on a map (Matt, 2026-12-03: "a map
 * view… plot all of the different dispositions for luxury… click and see
 * where their focus is"): the lot-finder pockets they're tagged for
 * (lot-pocket-<id>, at the pocket's center), then the cities their markets
 * name (markets.cities, at the city's centroid). A buyer shows at every
 * place they focus on; a place nobody focuses on isn't drawn, nor a city
 * with no coordinates. Most buyers first.
 */
export function buyerPlaces(investors = [], pockets = []) {
  const byPocket = new Map((pockets || []).filter((p) => p?.id && Number(p.lat) && Number(p.lng)).map((p) => [low(p.id), p]));
  const places = new Map();
  const add = (key, base, id) => {
    const cur = places.get(key) || places.set(key, { ...base, key, buyers: [] }).get(key);
    if (!cur.buyers.includes(id)) cur.buyers.push(id);
  };
  for (const i of investors) {
    const id = i?.contactId;
    if (!id) continue;
    for (const pid of pocketsOf(i)) {
      const p = byPocket.get(pid);
      if (p) add(`pocket:${pid}`, { kind: "pocket", id: pid, label: p.name || pid, lat: Number(p.lat), lng: Number(p.lng) }, id);
    }
    for (const c of i.markets?.cities || []) {
      const at = WA_CITY_COORDS[low(c)];
      if (at) add(`city:${low(c)}`, { kind: "city", id: low(c), label: String(c).split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" "), lat: at[0], lng: at[1] }, id);
    }
  }
  return [...places.values()].sort((a, b) => b.buyers.length - a.buyers.length || a.label.localeCompare(b.label));
}

/**
 * callOnlyBuyer(investor) → true for a luxury-lane buyer: everyone on the
 * Luxury → Buyers list (luxuryBuyerFit) and anyone the lot finder tagged to a
 * pocket. Matt, 2026-12-03: "All of our Luxury Lane dispositions, we need to
 * call individually. We can't have mass texts or check-ins going out." No
 * check-in (shared/buyer-pulse.js) and no deal text (shared/buyer-score.js
 * pickDealBuyers, ghl-broker/dispo-autopilot.js queueBlastDrafts) starts with
 * them; the bot still answers one who writes in, and Matt can text one by
 * hand. Reads a book row or a store row (`doc`).
 */
export function callOnlyBuyer(i = {}) {
  const row = i && i.doc && !i.tags ? { ...i.doc, ...i } : i || {};
  return pocketsOf(row).length > 0 || luxuryBuyerFit(row).fits;
}

/**
 * laneBuilder(investor) → true for a builder the luxury lane brought into the
 * book: the lot finder's imports (lot-pocket-<id>, dispo-source-builder-exits,
 * dispo-source-county-deeds). They were found off public records, never asked
 * for a text (RCW 19.190.060), and are called one at a time: no deal text of
 * any kind starts with them. A builder who came in the ordinary way still
 * gets the land and teardown deals they buy (shared/asset-type.js
 * goesToBuilders); only the check-in skips every luxury buyer.
 */
export const LANE_BUILDER_WHY = "a luxury-lane builder: you call them, no mass text";
const LANE_TAGS = new Set([BUILDER_EXITS_TAG, "dispo-source-county-deeds"]);
export function laneBuilder(i = {}) {
  const row = i && i.doc && !i.tags ? { ...i.doc, ...i } : i || {};
  return pocketsOf(row).length > 0 || (row.tags || []).some((t) => LANE_TAGS.has(low(t)));
}
