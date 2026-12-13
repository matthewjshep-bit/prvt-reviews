// rehab-scan.js — AI scope-of-work from MLS listing photos.
// 1. Pull the listing's photos from RealEstateAPI MLS Detail (media.photosList).
// 2. Send them to Claude with the shared rehab catalog; structured outputs
//    guarantee a JSON suggestion keyed to the exact catalog item ids the
//    RehabPane UI renders.

import { unitsFromDetail, streetKey } from "./comps-zillow.js";
import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { ALL_REHAB_ITEMS, BATH_TIERS, BED_TIERS, lineCost, rehabBand } from "./shared/rehab-catalog.js";
import { addressQueryVariants, parseUsAddress, zillowLookupForms } from "./shared/us-address.js";
import { mapPool } from "./map-pool.js";
import { meterAi } from "./ai-spend.js";

const MAX_PHOTOS = 40;
// Output budget for the scope scan, thinking included. See runScan.
export const SCAN_MAX_TOKENS = 48000;
// The model that reads listing photos: the rehab scope and comp grading.
export const VISION_MODEL = "claude-sonnet-5";

// Fetch listing photos (midRes ≈ 900px — plenty for condition assessment).
// The provider's address matcher is picky and inconsistent about formats, so
// walk the variant ladder (see shared/us-address.js) until one resolves.
export async function fetchListingPhotos(address, compsApiKey) {
  const tryOnce = async (addr) => {
    const r = await fetch("https://api.realestateapi.com/v2/MLSDetail", {
      method: "POST",
      headers: { "x-api-key": compsApiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ address: addr }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      const detail = (await r.text()).slice(0, 300);
      if (r.status === 403 && /not available/i.test(detail)) {
        throw Object.assign(
          new Error("Your RealEstateAPI plan doesn't include MLS photos — upload the listing photos instead"),
          { http: 402, detail }
        );
      }
      throw Object.assign(new Error(`MLS lookup failed (${r.status})`), { http: 502, detail });
    }
    const j = await r.json();
    const media = j.data?.media || {};
    const photos = (media.photosList || [])
      .map((p) => p.midRes || p.highRes || p.lowRes)
      .filter(Boolean)
      .slice(0, MAX_PHOTOS);
    return {
      photos,
      photosCount: Number(media.photosCount) || photos.length,
      listing: {
        status: j.data?.standardStatus || j.data?.customStatus || null,
        listPrice: j.data?.listPrice || null,
        remarks: (j.data?.publicRemarks || "").slice(0, 1500) || null,
      },
    };
  };

  let empty = null;
  let lastErr = null;
  for (const variant of addressQueryVariants(address)) {
    try {
      const out = await tryOnce(variant);
      if (out.photos.length) return out;
      if (!empty) empty = out;
    } catch (e) {
      if (e.http === 402) throw e; // plan limitation — retrying won't help
      lastErr = e;
    }
  }
  if (empty) return empty;
  throw lastErr || Object.assign(new Error("MLS lookup failed"), { http: 502 });
}

// Fetch listing photos from Zillow via Apify's zillow-detail-scraper actor —
// the practical photo source for accounts without RealEstateAPI's MLS add-on.
// One synchronous actor run: address in, dataset items (facts + photos) out.
// Caveat, acknowledged when this was chosen: unofficial scraper, Zillow ToS.
const APIFY_ACTOR = "maxcopell~zillow-detail-scraper";
// Comps looked up per run for the facts a search row doesn't carry — year
// built, lot, unit count. The detail actor is billed per address; the most
// similar ones are the ones the ARV will use, so the caller ranks first.
export const MAX_FACT_LOOKUPS = 25;
export const MAX_UNIT_LOOKUPS = MAX_FACT_LOOKUPS;

// A lot, in square feet, off whichever field the detail row carries it in.
// The curated shape says `lotAreaValue` + `lotAreaUnits` ("acres" | "sqft");
// the raw one says `lotSize` (sqft) or `resoFacts.lotSize` ("0.17 Acres").
export function lotSqftFromDetail(item = {}) {
  const v = Number(item.lotAreaValue);
  if (v > 0) {
    const u = String(item.lotAreaUnits || "").toLowerCase();
    return Math.round(u.startsWith("acre") ? v * 43560 : v);
  }
  const raw = item.lotSize ?? item.resoFacts?.lotSize;
  if (typeof raw === "number" && raw > 0) return Math.round(raw);
  const m = String(raw || "").match(/([\d,.]+)\s*(acres?|sq\.?\s*ft|sqft)?/i);
  if (!m) return null;
  const num = Number(m[1].replace(/,/g, ""));
  if (!(num > 0)) return null;
  return Math.round(/acre/i.test(m[2] || "") ? num * 43560 : num);
}

// Pick a jpeg rendition near 1536px from Zillow's mixedSources photo shape.
function bestPhotoUrl(photo) {
  const jpegs = photo?.mixedSources?.jpeg || [];
  if (jpegs.length) {
    // 1024, not 1536: image cost scales with pixels, and condition — dated
    // kitchen, worn floors, bath tier — reads fine at 1024 (2026-09-15).
    const under = jpegs.filter((j) => j.width <= 1024).sort((a, b) => b.width - a.width);
    return (under[0] || jpegs.sort((a, b) => a.width - b.width)[0])?.url || null;
  }
  return photo?.url || null;
}

// Zillow files a house under its USPS postal city, which is often not the town
// the agent (or the geocoder) names — Clyde Hill is Bellevue to Zillow, most of
// Burien is Seattle. A miss is asked again by street + ZIP, then in the
// geocoder's spelling (`matched`), before the run is told there's no listing;
// see zillowLookupForms. A house found the first time costs one lookup, as it
// always did. `foundAs` says which spelling found it, when it wasn't the first.
export async function fetchZillowPhotos(address, apifyToken, { matched = "" } = {}) {
  const forms = zillowLookupForms(address, { matched });
  if (!forms.length) forms.push(String(address || ""));
  const houseNo = parseUsAddress(address).houseNo;
  let miss = null;
  for (const [i, form] of forms.entries()) {
    try {
      const got = await fetchZillowDetail(form, apifyToken, { houseNo: i ? houseNo : "" });
      return i ? { ...got, foundAs: form } : got;
    } catch (e) {
      if (e.http !== 404) throw e;
      miss ??= e;
    }
  }
  throw miss;
}

// One detail-actor lookup. `houseNo`: a retry by another spelling must land on
// the same house number, or it found a neighbour.
/**
 * saleListPrice(item) → the Zillow item's asking price as a sale price, or 0.
 * A for-rent listing's `price` is the month's rent (2026-11-04: a Des Moines rental's $2,900 became
 * our "list price"), and nothing we buy sells for under $20k, so neither is a list price.
 */
export function saleListPrice(item = {}) {
  const status = String(item.listingStatus || item.homeStatus || "");
  if (/rent/i.test(status)) return 0;
  const price = Math.round(Number(item.listingPrice?.amount ?? item.price) || 0);
  return price >= 20000 ? price : 0;
}

async function fetchZillowDetail(address, apifyToken, { houseNo = "" } = {}) {
  const r = await fetch(
    `https://api.apify.com/v2/acts/${APIFY_ACTOR}/run-sync-get-dataset-items?token=${encodeURIComponent(apifyToken)}&timeout=180`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ addresses: [address] }),
      signal: AbortSignal.timeout(200000),
    }
  );
  if (!r.ok) {
    const detail = (await r.text()).slice(0, 300);
    throw Object.assign(new Error(`Zillow lookup failed (Apify ${r.status})`), {
      http: r.status === 401 || r.status === 403 ? 400 : 502,
      detail,
    });
  }
  const items = await r.json();
  const item = Array.isArray(items) ? items[0] : null;
  if (!item) {
    throw Object.assign(new Error("Zillow couldn't match that address"), { http: 404 });
  }
  // The actor answers a miss with a SENTINEL ROW rather than an empty dataset:
  // { addressOrUrlFromInput, isValid: false, invalidReason, scrapedAt }. It has
  // a truthy item, so the guard above waves it through, and every field read
  // below comes back undefined — no photos, no beds, no sqft, no error. The
  // caller then can't tell "Zillow has never heard of this house" from "this
  // listing happens to have no pictures", which are very different problems.
  if (item.isValid === false) {
    throw Object.assign(
      new Error(item.invalidReason || "Zillow has no data for this address"),
      { http: 404 }
    );
  }
  const foundNo = parseUsAddress(item.address?.streetAddress || "").houseNo;
  if (houseNo && foundNo && foundNo !== houseNo) {
    throw Object.assign(new Error(`Zillow matched ${item.address.streetAddress}, not this house`), { http: 404 });
  }
  // The detail actor was rebuilt on 2026-09-02 alongside the search one, with
  // the same rename: the carousel is `listingPhotos` ([{url, caption}]), the
  // status is `listingStatus`, and the price is a money object. The old names
  // stay behind the new ones so a pinned build still works. Reading only the
  // old ones is why runs reported "0 listing photos" for houses that plainly
  // had them, and then blamed the house.
  const rawPhotos = item.listingPhotos?.length
    ? item.listingPhotos
    : item.photos?.length ? item.photos : item.responsivePhotos || [];
  const photos = rawPhotos.map(bestPhotoUrl).filter(Boolean).slice(0, MAX_PHOTOS);
  return {
    photos,
    photosCount: rawPhotos.length,
    listing: {
      status: item.listingStatus || item.homeStatus || null,
      listPrice: saleListPrice(item) || null,
      remarks: (item.description || "").slice(0, 1500) || null,
    },
    facts: {
      beds: Number(item.bedrooms) || null,
      baths: Number(item.bathrooms) || null,
      sqft: Number(item.livingArea ?? item.area) || null,
      yearBuilt: Number(item.yearBuilt) || Number(item.resoFacts?.yearBuilt) || null,
      lotSqft: lotSqftFromDetail(item),
      // Zillow's own classification of the subject — SINGLE_FAMILY, CONDO,
      // TOWNHOUSE, MULTI_FAMILY… Comps are matched against this rather than
      // against an assumption that every subject is a house.
      homeType: item.homeType || null,
      // Duplex, triplex, fourplex — only asked of a multifamily.
      ...(item.homeType === "MULTI_FAMILY" ? { units: unitsFromDetail(item) } : {}),
      // What a buyer reads off the listing card before anything else — the
      // garage, the basement, sewer or septic, how long it's been listed.
      // For the buyer-view checks and the package (houseFactsFromDetail).
      house: houseFactsFromDetail(item),
      // Whose facts these are, as Zillow writes it: checked against the house
      // being priced (shared/evidence-conflicts.js), never adopted by itself.
      zillow: item.address?.streetAddress ? { street: String(item.address.streetAddress), city: item.address.city || "", state: item.address.state || "", zip: String(item.address.zipcode || "") } : null,
      // Zillow's own point for the house: comps are measured from Zillow's
      // coordinates, so the street check measures the subject the same way.
      point: Number.isFinite(Number(item.latitude)) && Number.isFinite(Number(item.longitude)) && Number(item.latitude) !== 0
        ? { lat: Number(item.latitude), lng: Number(item.longitude) } : null,
    },
  };
}

// Listings re-read per price-watch run.
export const MAX_LISTING_LOOKUPS = 40;

/**
 * fetchZillowListings(addresses, apifyToken) → Map(streetKey → { listPrice, status, homeType, description, yearBuilt })
 *
 * One detail-actor run over the houses we have offers on, for the two facts
 * that change after we price them: the list price, and whether it's still for
 * sale. Addresses Zillow can't read are simply absent.
 */
export async function fetchZillowListings(addresses = [], apifyToken) {
  const list = [...new Set(addresses.filter(Boolean))].slice(0, MAX_LISTING_LOOKUPS);
  const out = new Map();
  if (!list.length) return out;
  const r = await fetch(
    `https://api.apify.com/v2/acts/${APIFY_ACTOR}/run-sync-get-dataset-items?token=${encodeURIComponent(apifyToken)}&timeout=180`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ addresses: list }),
      signal: AbortSignal.timeout(200000),
    }
  );
  if (!r.ok) throw new Error(`Zillow listing lookup failed (Apify ${r.status})`);
  const items = await r.json();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.isValid === false) continue;
    const a = item.address && typeof item.address === "object" ? item.address : null;
    const key = streetKey(a?.streetAddress || item.streetAddress || item.addressOrUrlFromInput || "");
    if (!key) continue;
    out.set(key, {
      listPrice: saleListPrice(item), status: item.listingStatus || item.homeStatus || null,
      // For the outreach screen: is this listing a house that needs work?
      homeType: item.homeType || null, description: String(item.description || "").slice(0, 1500),
      yearBuilt: Number(item.yearBuilt) || Number(item.resoFacts?.yearBuilt) || null,
      // What it sold for, when it has (2026-11-04: the offer engine's scorecard measures our numbers
      // against the market's). The detail row says it; the facts lookup already read it.
      lastSoldPrice: Number(item.lastSoldPrice ?? item.resoFacts?.lastSoldPrice) || null,
      lastSoldDate: item.dateSold ? new Date(item.dateSold).toISOString().slice(0, 10) : null,
    });
  }
  return out;
}

/**
 * fetchZestimates(addresses, apifyToken) → Map(streetKey → zestimate)
 *
 * Zillow's Zestimate for each house, off the same detail actor, in runs of
 * MAX_LISTING_LOOKUPS, `parallel` at a time, for at most `budgetMs` (the lot
 * finder's follow-ups quote it; Matt, 2026-12-10). A house Zillow can't read,
 * or has no Zestimate for, is absent. A run that fails ends the lookups; what
 * came back before it is kept.
 */
export async function fetchZestimates(addresses = [], apifyToken, { parallel = 4, budgetMs = 20 * 60000 } = {}) {
  const list = [...new Set(addresses.filter(Boolean))];
  const out = new Map();
  if (!list.length || !apifyToken) return out;
  const parts = [];
  for (let i = 0; i < list.length; i += MAX_LISTING_LOOKUPS) parts.push(list.slice(i, i + MAX_LISTING_LOOKUPS));
  const until = Date.now() + budgetMs;
  let failed = null;
  const one = async (part) => {
    const r = await fetch(
      `https://api.apify.com/v2/acts/${APIFY_ACTOR}/run-sync-get-dataset-items?token=${encodeURIComponent(apifyToken)}&timeout=180`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ addresses: part }), signal: AbortSignal.timeout(200000) }
    );
    if (!r.ok) throw new Error(`Zestimate lookup failed (Apify ${r.status})`);
    const items = await r.json();
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || item.isValid === false) continue;
      const a = item.address && typeof item.address === "object" ? item.address : null;
      const key = streetKey(a?.streetAddress || item.streetAddress || item.addressOrUrlFromInput || "");
      const z = Number(item.zestimate);
      if (key && z > 0) out.set(key, Math.round(z));
    }
  };
  // A few runs at once, and none started past the budget: the lot finder's
  // run is called stale at 45 minutes and would be retried.
  let next = 0;
  const worker = async () => {
    while (next < parts.length && !failed && Date.now() < until) {
      const part = parts[next++];
      await one(part).catch((e) => { failed = e; });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, worker));
  if (failed && !out.size) throw failed;
  return out;
}

/**
 * zillowAgentFrom(item) → { name, phone, email, fields }
 *
 * The listing agent a Zillow detail row names. RentCast leaves the phone off
 * some listings; Zillow's own page usually carries it under
 * `attributionInfo`. The field names were not checked against a live row
 * when this was written (2026-10-02) — `fields` lists what the row actually
 * had, and the outreach preview route shows it before anyone turns this on.
 */
export function zillowAgentFrom(item) {
  const at = item?.attributionInfo && typeof item.attributionInfo === "object" ? item.attributionInfo : {};
  const str = (v) => (v && typeof v === "object" ? String(v.number ?? v.phone ?? v.value ?? "") : String(v ?? "")).trim();
  const pick = (...vals) => vals.map(str).find(Boolean) || "";
  // The live row (checked 2026-11-23): `attributionInfo.listingAgents[]` and
  // `listingOffices[]`, plus a top-level `agent` and `broker`. The flat
  // `agentName` / `agentPhoneNumber` keys this first read were never there.
  const la = Array.isArray(at.listingAgents) ? at.listingAgents[0] || {} : {};
  const top = item?.agent && typeof item.agent === "object" ? item.agent : {};
  const office = (Array.isArray(at.listingOffices) ? at.listingOffices[0] : null) || (item?.broker && typeof item.broker === "object" ? item.broker : {});
  return {
    name: pick(at.agentName, at.listingAgentName, la.name, la.agentName, la.displayName, la.fullName, top.name, top.agentName, top.displayName, item?.listingAgent?.name),
    phone: pick(at.agentPhoneNumber, at.agentPhone, at.listingAgentPhone, la.phone, la.phoneNumber, la.agentPhone, Array.isArray(la.phones) ? la.phones[0] : "", top.phone, top.phoneNumber, Array.isArray(top.phones) ? top.phones[0] : "", item?.listingAgent?.phone),
    email: pick(at.agentEmail, at.listingAgentEmail, la.email, top.email, item?.listingAgent?.email),
    brokerage: pick(at.brokerageName, office?.name, office?.officeName, office?.brokerageName),
    fields: [...Object.keys(at), ...Object.keys(la).map((k) => `listingAgents.${k}`), ...Object.keys(top).map((k) => `agent.${k}`)].sort(),
  };
}

/**
 * fetchZillowAgentContacts(addresses, apifyToken) → Map(streetKey → zillowAgentFrom(item))
 *
 * One detail-actor run over listing addresses, for the agent's contact on
 * Zillow's page. About a fifth of a cent a listing.
 */
export async function fetchZillowAgentContacts(addresses = [], apifyToken) {
  const list = [...new Set(addresses.filter(Boolean))].slice(0, MAX_LISTING_LOOKUPS);
  const out = new Map();
  if (!list.length || !apifyToken) return out;
  const r = await fetch(
    `https://api.apify.com/v2/acts/${APIFY_ACTOR}/run-sync-get-dataset-items?token=${encodeURIComponent(apifyToken)}&timeout=180`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ addresses: list }), signal: AbortSignal.timeout(200000) }
  );
  if (!r.ok) throw new Error(`Zillow agent lookup failed (Apify ${r.status})`);
  const items = await r.json();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.isValid === false) continue;
    const a = item.address && typeof item.address === "object" ? item.address : null;
    const key = streetKey(a?.streetAddress || item.streetAddress || item.addressOrUrlFromInput || "");
    if (key) out.set(key, zillowAgentFrom(item));
  }
  return out;
}

/**
 * fetchZillowFacts(addresses, apifyToken) → Map(streetKey → facts | null)
 *
 *   facts: { yearBuilt, lotSqft, sqft, beds, baths, homeType, units,
 *            lastSoldPrice, lastSoldDate }
 *
 * One detail-actor run over a batch of comp addresses, for the facts a search
 * row doesn't carry — year built above all (absent from every Zillow search
 * row, so era never counted until this; Matt, 2026-09-16). Cached a day per
 * street, like the search rows: a retry, the queue re-running a held house or
 * the Comps pane on the same block pays nothing, and an address Zillow can't
 * read is remembered as null so it isn't bought twice either.
 */
export const FACTS_CACHE_TTL_MS = 24 * 3600 * 1000;
const FACTS_CACHE_MAX = 2000;
const factsCache = new Map();
export function _resetFactsCache() { factsCache.clear(); }

/** salesFromDetail(item) → [{ date, price }] — the page's "Sold" events, newest first. */
export function salesFromDetail(item = {}) {
  // The live row (2026-11-23) calls it `listingPriceHistory`; older shapes said `priceHistory`.
  const history = Array.isArray(item?.listingPriceHistory) ? item.listingPriceHistory : Array.isArray(item?.priceHistory) ? item.priceHistory : [];
  const out = [];
  for (const h of history) {
    const ev = String(h?.event ?? h?.eventType ?? h?.type ?? h?.eventName ?? "");
    if (!/\bsold\b/i.test(ev)) continue;
    const price = Number(h?.price ?? h?.priceValue ?? h?.amount ?? h?.price?.value) || 0;
    const raw = h?.date ?? h?.dateString ?? h?.eventDate ?? null;
    const date = raw ? String(raw).slice(0, 10) : (Number.isFinite(Number(h?.time)) ? new Date(Number(h.time)).toISOString().slice(0, 10) : "");
    if (price > 0) out.push({ date, price });
  }
  // No history on the row: the page's last sale is still a sale.
  if (!out.length && Number(item?.lastSoldPrice) > 0 && item?.dateSold) out.push({ date: new Date(item.dateSold).toISOString().slice(0, 10), price: Number(item.lastSoldPrice) });
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

function factsFromDetail(item) {
  const house = houseFactsFromDetail(item);
  return {
    yearBuilt: Number(item.yearBuilt) || Number(item.resoFacts?.yearBuilt) || null,
    lotSqft: lotSqftFromDetail(item),
    sqft: Number(item.livingArea ?? item.area) || null,
    beds: Number(item.bedrooms) || null,
    baths: Number(item.bathrooms) || null,
    homeType: item.homeType || null,
    units: unitsFromDetail(item) || null,
    lastSoldPrice: Number(item.lastSoldPrice ?? item.resoFacts?.lastSoldPrice) || null,
    lastSoldDate: item.dateSold ? new Date(item.dateSold).toISOString().slice(0, 10) : null,
    ...(item.isNewConstruction || item.resoFacts?.isNewConstruction || item.newConstruction ? {isNewConstruction:true} : {}),
    // The listing's own words, for the comp's finish (shared/comp-match.js remodelSignal).
    description: String(item.description || "").slice(0, 800) || null,
    // Every sale on the page, newest first (the lot finder reads a new
    // build's exit and the lot buy before it: shared/lot-finder.js
    // builderFromNewBuild), and the listing agent on the page.
    sales: salesFromDetail(item),
    agent: zillowAgentFrom(item),
    brokerage: (zillowAgentFrom(item).brokerage || "").slice(0, 80) || null,
    // The row's own shape for the two fields above, until a live row has been
    // checked (the lot finder's first run, 2026-11-23: no agent phone, no
    // prior sale, on every new build). Keys only, never a value.
    shape: { attribution: Object.keys(item?.attributionInfo || {}).sort(), listingAgent0: Object.keys(item?.attributionInfo?.listingAgents?.[0] || {}).sort(), agentTop: Object.keys(item?.agent || {}).sort(),
      history: (Array.isArray(item?.listingPriceHistory) ? item.listingPriceHistory : Array.isArray(item?.priceHistory) ? item.priceHistory : []).slice(0, 4).map((h) => ({ keys: Object.keys(h || {}).sort(), event: String(h?.event ?? h?.eventType ?? h?.type ?? "") })),
      top: Object.keys(item || {}).filter((k) => /agent|broker|history|sold|sale|listing/i.test(k)).sort() },
    // The comp's garage, so a no-garage subject is measured against comps
    // that have one (shared/arv-checks.js compParity) — known only when the
    // detail row says.
    garage: house.hasGarage ?? (house.garageSpaces != null ? house.garageSpaces > 0 : null),
    // The rest of the house facts — the editor's subject lookup reads them
    // through this same cached batch (the Comps pane's buyer-view checks).
    house,
  };
}

/**
 * houseFactsFromDetail(item) → the house facts the buyer-view checks read
 * (shared/house-facts.js normalizeHouse shape):
 *   { aboveGradeSqft, belowGradeSqft, basement, garageSpaces, hasGarage,
 *     sewer, water, hoa, daysOnMarket, priceCuts, listedAt, status }
 *
 * Tolerant on purpose. The field names follow Zillow's resoFacts, which the
 * detail actor passes through, but they were NOT verified against a live row
 * when this was written (2026-10-02, no Apify token on the dev box) — and the
 * actor has renamed fields twice in a week before. So every fact is read from
 * every place it's been seen, unknown stays null, and the first quiet
 * backtest run lists which of these actually came back (RUNBOOK, "Buyer view
 * checks").
 */
export function houseFactsFromDetail(item = {}) {
  const r = item?.resoFacts || {};
  const sqftOf = (v) => {
    if (typeof v === "number") return v > 0 ? Math.round(v) : null;
    const m = String(v ?? "").match(/[\d,]+(\.\d+)?/);
    const n = m ? Number(m[0].replace(/,/g, "")) : NaN;
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  };
  const text = (...vs) => vs.flat().filter((v) => v != null && v !== "").map(String).join(" ").toLowerCase();
  const spaces = Number(r.garageParkingCapacity ?? r.garageSpaces ?? item.garageSpaces ?? NaN);
  const parking = text(r.parkingFeatures, item.parkingFeatures);
  let hasGarage = typeof r.hasGarage === "boolean" ? r.hasGarage
    : typeof r.garageYN === "boolean" ? r.garageYN
    : typeof r.attachedGarageYN === "boolean" && r.attachedGarageYN ? true : null;
  if (hasGarage == null && parking) hasGarage = /garage/.test(parking) ? true : /carport|off street|on street|driveway|none/.test(parking) ? false : null;
  if (hasGarage == null && Number.isFinite(spaces)) hasGarage = spaces > 0;
  const sewerText = text(r.sewer, item.sewer);
  const assoc = Number(r.associationFee ?? r.hoaFee ?? item.monthlyHoaFee ?? NaN);
  // A price cut is a "Price change" event at a lower price since the last
  // listing; the history runs newest first on the detail page.
  const history = Array.isArray(item.priceHistory) ? item.priceHistory : [];
  let priceCuts = null;
  let listedAt = null;
  if (history.length) {
    priceCuts = 0;
    for (const h of history) {
      const ev = String(h?.event || "").toLowerCase();
      if (/listed for sale|listed/.test(ev)) { listedAt = Number(h.price) || listedAt; break; }
      if (/price change/.test(ev) && (Number(h.priceChangeRate) < 0 || Number(h.priceChange) < 0)) priceCuts++;
    }
  }
  return {
    aboveGradeSqft: sqftOf(r.aboveGradeFinishedArea ?? item.aboveGradeFinishedArea),
    belowGradeSqft: sqftOf(r.belowGradeFinishedArea ?? item.belowGradeFinishedArea),
    basement: r.basement ? String(r.basement) : (r.basementYN === true ? "yes" : null),
    garageSpaces: Number.isFinite(spaces) ? spaces : null,
    hasGarage,
    sewer: /septic/.test(sewerText) ? "septic" : /sewer|public/.test(sewerText) ? "public" : null,
    water: text(r.waterSource) || null,
    hoa: typeof r.hasAssociation === "boolean" ? r.hasAssociation : Number.isFinite(assoc) ? assoc > 0 : null,
    daysOnMarket: Number.isFinite(Number(item.daysOnZillow ?? r.cumulativeDaysOnMarket ?? NaN)) ? Number(item.daysOnZillow ?? r.cumulativeDaysOnMarket) : null,
    priceCuts,
    listedAt,
    status: item.listingStatus || item.homeStatus || null,
  };
}

export async function fetchZillowFacts(addresses = [], apifyToken, { now = Date.now() } = {}) {
  const out = new Map();
  const want = [];
  for (const a of new Set(addresses.filter(Boolean))) {
    const key = streetKey(a);
    if (!key) continue;
    const hit = factsCache.get(String(a).trim().toLowerCase());
    if (hit && now - hit.at <= FACTS_CACHE_TTL_MS) { out.set(key, hit.facts); continue; }
    want.push(a);
  }
  const list = want.slice(0, MAX_FACT_LOOKUPS);
  if (!list.length) return out;
  const r = await fetch(
    `https://api.apify.com/v2/acts/${APIFY_ACTOR}/run-sync-get-dataset-items?token=${encodeURIComponent(apifyToken)}&timeout=180`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ addresses: list }),
      signal: AbortSignal.timeout(200000),
    }
  );
  if (!r.ok) throw new Error(`Zillow facts lookup failed (Apify ${r.status})`);
  const items = await r.json();
  const found = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.isValid === false) continue;
    const a = item.address && typeof item.address === "object" ? item.address : null;
    const key = streetKey(a?.streetAddress || item.streetAddress || item.addressOrUrlFromInput || "");
    if (key) {
      const facts=factsFromDetail(item);
      // Private to enrichment. Never put listing photo arrays on a saved offer.
      const photos=(item.listingPhotos?.length ? item.listingPhotos : item.photos || item.responsivePhotos || [])
        .slice(0,6).map(bestPhotoUrl).filter(u=>/^https:\/\/([a-z0-9-]+\.)*zillowstatic\.com\//i.test(u));
      if (photos.length) Object.defineProperty(facts,"salePhotos",{value:photos});
      found.set(key,facts);
    }
  }
  if (factsCache.size >= FACTS_CACHE_MAX) factsCache.clear();
  for (const a of list) {
    const key = streetKey(a);
    const facts = found.get(key) ?? null;
    factsCache.set(String(a).trim().toLowerCase(), { at: now, facts });
    out.set(key, facts);
  }
  return out;
}

/**
 * fetchZillowUnits(addresses, apifyToken) → Map(streetKey → units)
 *
 * The multifamily unit count, off the same lookup — so a triplex's comps are
 * bought once for their units AND their year built.
 */
export async function fetchZillowUnits(addresses = [], apifyToken) {
  const facts = await fetchZillowFacts(addresses, apifyToken);
  const out = new Map();
  for (const [key, f] of facts) if (f?.units) out.set(key, f.units);
  return out;
}

/* ---------- getting the pictures into the request ---------- */

// Anthropic fetches a `url` image source itself — and honours robots.txt when
// it does. Zillow's photo CDN disallows it, so from the day the subject's
// photos started coming from Zillow every scan died with "This URL is
// disallowed by the website's robots.txt file" before a photo was looked at,
// and comp grading through the same path was silently "unknown" for every
// comp. The bytes are fetched here and sent inline as base64 instead — the
// same shape an uploaded photo already arrived in.
//
// Two budgets, both the API's: 5 MB per image and 32 MB per request. Base64
// adds a third on top, which is why the request budget sits well under.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

// Zillow keeps several renditions of every photo under one hash. The carousel
// hands out the 1536px one at ~650 KB — forty of those overflow the request —
// while `-p_f` is the same picture at 1024px and a third of the bytes, plenty
// to tell a new kitchen from a tired one. A hash without that rendition 404s
// and the loader falls back to the original.
export function lighterZillowRendition(url) {
  const m = String(url).match(/^(https:\/\/photos\.zillowstatic\.com\/fp\/[0-9a-f]+)-uncropped_scaled_within_\d+_\d+\.jpg$/i);
  return m ? `${m[1]}-p_f.jpg` : null;
}

async function fetchImage(url) {
  const r = await fetch(url, { headers: { Accept: "image/*" }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const type = String(r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!IMAGE_TYPES.has(type)) throw new Error(`not an image (${type || "no content-type"})`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error(`${buf.length} bytes, over the per-image cap`);
  return { bytes: buf.length, block: { type: "image", source: { type: "base64", media_type: type, data: buf.toString("base64") } } };
}

/**
 * loadImageBlocks(photos, { budget }) → image content blocks, in photo order.
 *
 * `photos` are public URLs or data: URLs. A photo that can't be fetched is
 * dropped rather than failing the scan — one dead link out of forty is no
 * reason to skip the house. The list is then cut to the byte budget from the
 * end, so a listing's leading shots (exterior, kitchen) are the ones kept.
 */
export async function loadImageBlocks(photos, { budget = MAX_REQUEST_IMAGE_BYTES, concurrency = 6 } = {}) {
  const loaded = await mapPool(photos, concurrency, async (p) => {
    if (typeof p !== "string" || !p) return null;
    if (p.startsWith("data:")) {
      const semi = p.indexOf(";");
      const comma = p.indexOf(",");
      const data = p.slice(comma + 1);
      return {
        bytes: Math.floor(data.length * 0.75),
        block: { type: "image", source: { type: "base64", media_type: p.slice(5, semi), data } },
      };
    }
    for (const url of [lighterZillowRendition(p), p].filter(Boolean)) {
      try { return await fetchImage(url); } catch { /* the next rendition, then give up on this one */ }
    }
    return null;
  });
  const out = [];
  let used = 0;
  for (const img of loaded) {
    if (!img) continue;
    if (used + img.bytes > budget) break;
    used += img.bytes;
    out.push(img.block);
  }
  return out;
}

// Property areas every scan must grade — a complete assessment, not just a
// list of problems. Rendered as chips in the app and a grid on the SOW PDF.
export const SCAN_AREAS = [
  "roof", "exterior", "kitchen", "bathrooms", "flooring", "paint_walls",
  "windows", "hvac", "plumbing", "electrical", "yard", "foundation_structure",
];
export const AREA_GRADES = ["good", "fair", "dated", "poor", "not_visible"];

// Schema is built per scan: when the bathroom/bedroom counts are known, the
// model is FORCED to grade exactly that many rooms (it used to skip rooms not
// shown in photos), and every area must be graded exactly once.
// NOTE: the structured-output API rejects minItems > 1 on arrays, so exact
// counts are enforced with objects whose keys are all required (bathroom_1…N,
// one key per area). scanRehabFromPhotos normalizes them back to the arrays
// the app expects.
// Grammar-size guard: the API compiles the schema into a grammar and 400s when
// it's too large ("The compiled grammar is too large"). Every keyed room adds
// a grammar branch, so (a) repeated sub-schemas are $refs, not inline copies,
// (b) keyed enforcement only applies up to the caps below (beyond them the
// array form + prompt instructions carry the count), and (c) scanRehabFromPhotos
// retries once with the all-array schema if the API still rejects it.
const MAX_KEYED_BATHS = 8;
const MAX_KEYED_BEDS = 10;

const roomEntrySchema = (tiers) => ({
  type: "object",
  additionalProperties: false,
  required: ["tier", "note"],
  properties: {
    tier: { type: "string", enum: tiers.map((t) => t.id) },
    note: { type: "string" },
  },
});

const roomsSchema = (ref, count, noun) =>
  count > 0
    ? {
        type: "object",
        additionalProperties: false,
        description: `One entry per ${noun}, in photo order`,
        required: Array.from({ length: count }, (_, i) => `${noun}_${i + 1}`),
        properties: Object.fromEntries(
          Array.from({ length: count }, (_, i) => [`${noun}_${i + 1}`, { $ref: ref }])
        ),
      }
    : {
        type: "array",
        description: `One entry per ${noun} visible in the photos, in order`,
        items: { $ref: ref },
      };

function makeScanSchema({ bathCount = 0, bedCount = 0 } = {}) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["summary", "items", "bathrooms", "bedrooms", "areas", "contents", "custom"],
    $defs: {
      bathEntry: roomEntrySchema(BATH_TIERS),
      bedEntry: roomEntrySchema(BED_TIERS),
      areaEntry: {
        type: "object",
        additionalProperties: false,
        required: ["grade", "note"],
        properties: {
          grade: { type: "string", enum: AREA_GRADES },
          note: { type: "string", description: "Short evidence note, one sentence" },
        },
      },
    },
    properties: {
      summary: {
        type: "string",
        description: "2-3 sentence overall condition assessment of the property",
      },
      items: {
        type: "array",
        description: "Catalog line items that the photos show are needed",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "note"],
          properties: {
            id: { type: "string", enum: ALL_REHAB_ITEMS.map((i) => i.id) },
            note: { type: "string", description: "What in the photos justifies this item" },
          },
        },
      },
      bathrooms: roomsSchema("#/$defs/bathEntry", bathCount <= MAX_KEYED_BATHS ? bathCount : 0, "bathroom"),
      bedrooms: roomsSchema("#/$defs/bedEntry", bedCount <= MAX_KEYED_BEDS ? bedCount : 0, "bedroom"),
      areas: {
        type: "object",
        additionalProperties: false,
        description: "Condition grade for every area of the property",
        required: [...SCAN_AREAS],
        properties: Object.fromEntries(SCAN_AREAS.map((a) => [a, { $ref: "#/$defs/areaEntry" }])),
      },
      // Belongings left behind are a cleanout a buyer prices (3511 NE 153rd:
      // "a hoarder house"); the underwrite checks add a line for it.
      contents: {
        type: "string",
        enum: ["none", "some", "heavy"],
        description: "Furniture, belongings or junk left in the house that a buyer would have to clear: none, some (a room or two), heavy (full of contents / hoarding)",
      },
      custom: {
        type: "array",
        description: "Visible issues not covered by the catalog",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["label", "cost", "note"],
          properties: {
            label: { type: "string" },
            cost: { type: "integer", description: "Rough repair cost estimate in dollars" },
            note: { type: "string" },
          },
        },
      },
    },
  };
}

// The API 400s when a schema compiles to an oversized grammar; detect that
// specific rejection so callers can retry with a smaller schema.
const isGrammarTooLarge = (e) =>
  e instanceof Anthropic.APIError && e.status === 400 && /grammar is too large/i.test(String(e.message));

const SYSTEM_PROMPT =
  "You are an experienced residential rehab estimator for a house-flipping / wholesaling operation. " +
  "You review MLS listing photos and produce a conservative, evidence-based scope of work for a mid-grade " +
  "rental/flip finish level (not luxury). Rules: only include work the photos actually show is needed — do not " +
  "assume hidden problems; if a room looks recently updated, it needs no work. Prefer the cheapest catalog item " +
  "that addresses what you see (e.g. cabinet reface over new cabinets when boxes look sound). MLS photos flatter " +
  "the property, so when a finish looks dated-but-borderline, lean toward including a refresh-level item. Systems " +
  "(roof, HVAC, water heater, electrical) only when visibly aged or damaged in the photos. " +
  "Grade every listed area of the property, including areas that need no work, and estimate the age of the " +
  "finishes in each. Explicitly flag any water staining, mold, or structural concerns you can see. Use the stated " +
  "square footage to size flooring and paint quantities. Cross-check listing-remark claims (e.g. 'updated 2023') " +
  "against what the photos actually show — the photos win. Be explicit in notes about what you could not see. " +
  "Half bathrooms count as bathrooms — grade them with the appropriate (usually cheaper) tier. " +
  // Size discipline: the model reliably scoped small houses as though they were
  // 1,500 sqft, which is how a 770 sqft cottage came back at $91k.
  "SIZE DISCIPLINE: scope the house in front of you, not a generic one. A small house has fewer rooms, fewer " +
  "doors, fewer windows, less siding and a smaller roof, and its total should land well below the same scope on " +
  "a large house. The operator's whole-project budget bands for this size are given below — treat them as the " +
  "expected range. You may exceed the heavy band when the photos genuinely justify a gut, but say so explicitly " +
  "in the summary and name what drives it. Do NOT pad a scope to reach a band, and do NOT trim real damage to " +
  "stay inside one; the bands are a sanity check, not a target.";

// Run the scan. settings must carry aiApiKey; subject: {beds, baths, sqft, yearBuilt}.
const scopes = new Map();
const digest = (value) => createHash("sha256").update(value).digest("hex");
export async function scanRehabFromPhotos({ photos, listing, subject, locationId, address, aiApiKey, client = new Anthropic({ apiKey: aiApiKey }) }) {

  // Quote the catalog at THIS house's prices, not the 1,500 sqft baseline —
  // otherwise the model reasons about totals the app will never compute.
  const sqft = Number(subject?.sqft) || 0;
  const catalogText = ALL_REHAB_ITEMS
    .map((i) => {
      const cost = Math.round(lineCost(i, {}, sqft));
      const price = i.mode === "sqft" ? `$${i.unit}/sqft${sqft ? ` = $${cost.toLocaleString()}` : ""}`
        : i.mode === "qty" ? `$${i.unit} each`
        : `$${cost.toLocaleString()}`;
      return `- ${i.id}: ${i.label} (${price})`;
    })
    .join("\n");
  const yearBuilt = Number(subject?.yearBuilt) || 0;
  const age = yearBuilt ? new Date().getFullYear() - yearBuilt : 0;
  const facts = [
    subject?.beds ? `${subject.beds} bedrooms` : null,
    subject?.baths ? `${subject.baths} bathrooms` : null,
    subject?.sqft ? `${subject.sqft} sqft` : null,
    yearBuilt ? `built ${yearBuilt} (${age} years old)` : null,
    listing?.listPrice ? `listed at $${Number(listing.listPrice).toLocaleString()}` : null,
  ].filter(Boolean).join(", ");
  const bathCount = Math.ceil(Number(subject?.baths)) || 0;
  const bedCount = Math.round(Number(subject?.beds)) || 0;

  // Photos may be public URLs (a listing CDN) or data URLs (user-uploaded);
  // either way they go over as bytes — see loadImageBlocks. A scan with no
  // pictures at all would be a scope of work invented from the remarks, so
  // that is an error rather than a cheaper call.
  const blocks = await loadImageBlocks([...new Set(photos)].slice(0, MAX_PHOTOS));
  const unique = new Map(blocks.filter(b => b.source.data).map(b => [digest(b.source.data), b]));
  const images = [...unique.values()];
  if (!images.length) {
    throw Object.assign(
      new Error(`none of the ${photos.length} listing photos could be downloaded — the scope of work can't be scanned`),
      { http: 502 }
    );
  }

  const roomInstructions = [
    yearBuilt
      ? `Given the ${yearBuilt} build year, expect original-era systems (roof, HVAC, electrical, plumbing) unless the photos or remarks show updates.`
      : "",
    bathCount > 0
      ? `The property has ${bathCount} bathroom${bathCount > 1 ? "s" : ""} — assess EVERY one separately, in the order they appear in the photos. ` +
        `If a bathroom is not shown, grade it to match the overall interior condition trend (refresh if the rest of the interior is dated, ` +
        `none if the house is clearly renovated throughout) and say "not shown in photos" in its note.`
      : "",
    bedCount > 0
      ? `The property has ${bedCount} bedroom${bedCount > 1 ? "s" : ""} — assess every one the same way.`
      : "",
    `Also grade each of these areas (one entry per area, in this order): ${SCAN_AREAS.join(", ")}. ` +
    `Use "not_visible" when the photos don't show it.`,
    `Say in "contents" how much is left in the house that a buyer would have to clear — furniture, belongings, junk: none, some, or heavy.`,
    (() => {
      const band = rehabBand(sqft);
      if (!band) return "";
      const r = (x) => `$${(x[0] / 1000).toFixed(0)}k–$${(x[1] / 1000).toFixed(0)}k`;
      return `BUDGET BANDS for ${band.label} (whole project, all-in): light ${r(band.light)}, ` +
        `medium ${r(band.medium)}, heavy ${r(band.heavy)}+. Pick the level the photos support and scope to it. ` +
        `If your scope lands above the heavy band, justify it in the summary.`;
    })(),
  ].filter(Boolean).join("\n");

  const content = [
    ...images,
    {
      type: "text",
      text:
        `These are the MLS listing photos for a property${facts ? ` (${facts})` : ""}.` +
        (listing?.remarks ? `\n\nListing remarks: "${listing.remarks}"` : "") +
        `\n\nAvailable catalog items (use these ids):\n${catalogText}\n\n` +
        `Bathroom tiers: ${BATH_TIERS.map((t) => `${t.id} ($${t.unit})`).join(", ")}. ` +
        `Bedroom tiers: ${BED_TIERS.map((t) => `${t.id} ($${t.unit})`).join(", ")}.\n\n` +
        `${roomInstructions}\n\n` +
        `Produce the rehab scope of work.`,
    },
  ];

  // Cache successful reads only. The key includes the exact photo bytes,
  // facts, remarks and catalog sent to the model. Never retain image data.
  const key = locationId && address ? digest(JSON.stringify([locationId, address, VISION_MODEL,
    content.at(-1).text, [...unique.keys()]])) : null;
  const cached = key && scopes.get(key);
  if (cached && Date.now() < cached.until) return { ...structuredClone(await cached.result), reused: true };
  const run = async () => {
    // Sonnet 5, not Opus: the scope is the biggest cost in an underwrite (up to 40
    // photos a run), and Matt chose the cheaper model on 2026-09-15.
    //
    // 16k tokens was not enough for a 40-photo house: the thinking spent the
    // budget before the scope was written, and three runs on 2026-09-29 ended
    // "AI scan output truncated" while every house with 33 photos or fewer
    // passed. The SDK refuses a budget this size without streaming, hence
    // stream().finalMessage() — the scan still reads as one response.
    const runScan = (schema) =>
      client.messages.stream({
        model: VISION_MODEL,
        max_tokens: SCAN_MAX_TOKENS,
        thinking: { type: "adaptive" },
        system: SYSTEM_PROMPT,
        output_config: { format: { type: "json_schema", schema } },
        messages: [{ role: "user", content }],
      }).finalMessage();

    let response;
    try {
      response = await runScan(makeScanSchema({ bathCount, bedCount }));
    } catch (e) {
      if (!isGrammarTooLarge(e)) throw e;
      // Count-keyed schema blew the API's grammar-size limit — the array form is
      // a fraction of the size, and the prompt still states the room counts.
      response = await runScan(makeScanSchema());
    }
    // The biggest single call in an underwrite (up to 40 photos) — metered
    // since 2026-09-30, when it turned out to be missing from every report.
    meterAi("photo_scan", response, { model: VISION_MODEL });

    if (response.stop_reason === "max_tokens") {
      throw Object.assign(new Error("AI scan output truncated — try again"), { http: 502 });
    }
    if (response.stop_reason === "refusal") {
      throw Object.assign(new Error("AI scan was declined"), { http: 502 });
    }
    const text = response.content.find((b) => b.type === "text")?.text;
    if (!text) throw new Error("No scope returned by photo scan");
    const parsed = JSON.parse(text);
    // Count-enforced rooms/areas come back as keyed objects (see makeScanSchema)
    // — normalize to the arrays the app and PDF expect.
    const roomList = (v) =>
      Array.isArray(v)
        ? v
        : v && typeof v === "object"
        ? Object.keys(v)
            .sort((a, b) => (parseInt(a.split("_").pop(), 10) || 0) - (parseInt(b.split("_").pop(), 10) || 0))
            .map((k) => v[k])
        : [];
    parsed.bathrooms = roomList(parsed.bathrooms);
    parsed.bedrooms = roomList(parsed.bedrooms);
    parsed.areas = Array.isArray(parsed.areas)
      ? parsed.areas
      : SCAN_AREAS.filter((a) => parsed.areas?.[a]).map((a) => ({ area: a, ...parsed.areas[a] }));
    if (!Array.isArray(parsed.items)) throw new Error("Invalid rehab scope");
    return { ...parsed, photosAnalyzed: images.length };
  };
  const result = run();
  if (!key) return result;
  if (scopes.size >= 128) scopes.delete(scopes.keys().next().value);
  scopes.set(key, { result, until: Date.now() + 86400000 });
  try { return structuredClone(await result); }
  catch (e) {
    if (scopes.get(key)?.result === result) scopes.delete(key);
    throw e;
  }
}

/* ---------- comp condition grading (for ARV accuracy) ---------- */

export const COMP_CONDITIONS = ["renovated", "updated", "dated", "distressed", "unknown"];

const GRADE_SYSTEM_PROMPT =
  "You are a comp analyst for a house flipper, grading the renovation condition of SOLD comparable properties " +
  "AT THE TIME OF SALE from their listing photos and description. Grades: " +
  "renovated = full recent remodel with magazine/HGTV-ready finishes throughout; " +
  "updated = meaningful partial updates (kitchen or baths redone, newer flooring/paint) but not a full remodel; " +
  "dated = mostly original finishes 15+ years old; " +
  "distressed = visible damage, gut-level condition, or heavy deferred maintenance; " +
  "unknown = photos and description are insufficient to judge. " +
  "Weight kitchen and bathroom condition most heavily. Trust the photos over description claims. " +
  "Give exactly one grade per comp, with a note citing the decisive evidence.";

// Grade a batch of comps in one Claude call. Each comp: {id, address, price,
// sqft, beds, baths, saleDate, photos: [url...], description}. Returns
// { grades: [{id, condition, confidence, note}] } — one entry per comp,
// enforced by the schema.
export async function gradeCompConditions({ subjectAddress, comps, aiApiKey, requirePhotos=false }) {
  const client = new Anthropic({ apiKey: aiApiKey });

  // One required key per comp id — the structured-output API rejects
  // minItems > 1 on arrays, and this enforces exactly-one-grade-per-comp
  // even harder than a fixed-length array would.
  const gradeEntrySchema = {
    type: "object",
    additionalProperties: false,
    required: ["condition", "confidence", "note"],
    properties: {
      condition: { type: "string", enum: COMP_CONDITIONS },
      confidence: { type: "string", enum: ["low", "medium", "high"] },
      note: { type: "string", description: "Decisive evidence, one sentence" },
    },
  };
  const keyedSchema = {
    type: "object",
    additionalProperties: false,
    required: ["grades"],
    $defs: { gradeEntry: gradeEntrySchema },
    properties: {
      grades: {
        type: "object",
        additionalProperties: false,
        description: "One grade per comp, keyed by comp id",
        required: comps.map((c) => c.id),
        properties: Object.fromEntries(comps.map((c) => [c.id, { $ref: "#/$defs/gradeEntry" }])),
      },
    },
  };
  // Fallback if the keyed schema blows the API's grammar-size limit (long comp
  // ids inflate it): an open array, with the id echoed per entry.
  const arraySchema = {
    type: "object",
    additionalProperties: false,
    required: ["grades"],
    properties: {
      grades: {
        type: "array",
        description: "One grade per comp, in the order the comps were given",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "condition", "confidence", "note"],
          properties: { id: { type: "string", description: "The comp id" }, ...gradeEntrySchema.properties },
        },
      },
    },
  };

  // Every comp gets an equal slice of the request's image budget, so a
  // photo-heavy comp early in the list can't crowd out the ones after it.
  const imagesRead=new Map();
  const perComp = Math.floor(MAX_REQUEST_IMAGE_BYTES / Math.max(1, comps.length));
  const content = [];
  for (const c of comps) {
    const images = await loadImageBlocks((c.photos || []).slice(0, 6), { budget: perComp });
    imagesRead.set(String(c.id),images.length);
    const header = [
      `COMP ${c.id} — ${c.address}.`,
      c.saleDate || c.price ? `Sold${c.saleDate ? ` ${c.saleDate}` : ""}${c.price ? ` for $${Number(c.price).toLocaleString()}` : ""}.` : "",
      c.beds != null || c.sqft ? `${c.beds ?? "?"}/${c.baths ?? "?"} · ${c.sqft ? `${Number(c.sqft).toLocaleString()} sqft` : "sqft unknown"}.` : "",
      c.description ? `Listing description: "${String(c.description).slice(0, 800)}"` : "No listing description available.",
      images.length ? "" : "Its listing photos could not be loaded — grade it unknown unless the description is decisive.",
    ].filter(Boolean).join(" ");
    content.push({ type: "text", text: header });
    content.push(...images);
  }
  content.push({
    type: "text",
    text:
      `These ${comps.length} comps are being used to estimate the after-repair value of ${subjectAddress || "a subject property"}. ` +
      `Grade the renovation condition of each comp at its time of sale.`,
  });

  const runGrade = (schema) =>
    client.messages.create({
      model: VISION_MODEL,
      max_tokens: 8000,
      thinking: { type: "adaptive" },
      system: GRADE_SYSTEM_PROMPT,
      output_config: { format: { type: "json_schema", schema } },
      messages: [{ role: "user", content }],
    });

  let response;
  try {
    response = await runGrade(keyedSchema);
  } catch (e) {
    if (!isGrammarTooLarge(e)) throw e;
    response = await runGrade(arraySchema);
  }
  meterAi("comp_grade", response, { model: VISION_MODEL });

  if (response.stop_reason === "max_tokens") {
    throw Object.assign(new Error("comp grading output truncated — try again"), { http: 502 });
  }
  if (response.stop_reason === "refusal") {
    throw Object.assign(new Error("comp grading was declined"), { http: 502 });
  }
  const text = response.content.find((b) => b.type === "text")?.text || "{}";
  const parsed = JSON.parse(text);
  // Keyed object (or the fallback's array, which already carries id) → the
  // [{id, ...grade}] list the route expects.
  const grades=Array.isArray(parsed.grades) ? parsed.grades :
    Object.entries(parsed.grades || {}).map(([id, g]) => ({ id, ...g }));
  return {grades:requirePhotos ? grades.map(g=>({...g,imagesRead:imagesRead.get(String(g.id))||0})) : grades};
}

// Map Anthropic SDK errors to clean HTTP responses.
export function anthropicErrorToHttp(e) {
  if (e instanceof Anthropic.AuthenticationError) {
    return Object.assign(new Error("Anthropic API key is invalid — check Settings"), { http: 400 });
  }
  if (e instanceof Anthropic.RateLimitError) {
    return Object.assign(new Error("Anthropic rate limit hit — try again shortly"), { http: 429 });
  }
  if (e instanceof Anthropic.APIError) {
    return Object.assign(new Error(`AI scan failed: ${e.message}`), { http: 502 });
  }
  return e;
}
