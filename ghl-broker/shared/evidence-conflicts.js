// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// evidence-conflicts.js — two things we were told about a house that can't
// both be true.
//
// The 2026-12-12 audit, reading what the engine priced on:
//
//   a 1930 house whose listing said it was rebuilt, 9 of 12 photo areas
//     graded good, priced as a full gut because the agent's texts had the
//     word "teardown" in them.
//   a 1925 house with 11 of 12 areas good, priced at $100/sqft on "mold".
//   an agent who texted one house number and then corrected it.
//   a "yes" sent as a letter far under a house's list price. The agent asked
//     minutes later what it was off of. The number had been for another house.
//
// Each check returns plain lines. The machine treats any of them as a hold
// (auto-underwrite.js dataHeld): the number and its evidence go on Matt's
// draft and nothing is sent. Nothing here changes a price, a threshold or a
// formula, and nothing here ever clears a hold. Pure.

import { parseUsAddress } from "./us-address.js";
import { streetMentions, streetCore, hasHouseNumber } from "./mentioned-houses.js";

const no = (a) => String(parseUsAddress(String(a || "")).houseNo || "").toLowerCase();
const street = (a) => String(a || "").split(",")[0].trim();
const k = (n) => `$${Math.round(Number(n) / 1000)}k`;

/* ---------- which house ---------- */

// "it's 2217 not 2210", "2217, not 2210", "not 2210, it's 2217".
const FIXED_RX = /\b(\d{2,6})\b[^\d\n.!?]{0,20}\bnot\s+(\d{2,6})\b/i;
const NOT_FIRST_RX = /\bnot\s+(\d{2,6})\b[^\d\n.!?]{0,20}\b(\d{2,6})\b/i;
/** correctedNumber(text) → { right, wrong } | null — a house number they corrected. */
export function correctedNumber(text = "") {
  const t = String(text || "");
  const a = t.match(FIXED_RX);
  if (a && a[1] !== a[2]) return { right: a[1], wrong: a[2] };
  const b = t.match(NOT_FIRST_RX);
  return b && b[1] !== b[2] ? { right: b[2], wrong: b[1] } : null;
}

/**
 * addressConflicts({ address, said, zillow }) → [line]
 *
 *   address  the house the run is pricing
 *   said     the agent's words that started the run
 *   zillow   { street, state } of the listing the facts and photos came from
 */
export function addressConflicts({ address = "", said = "", zillow = null } = {}) {
  const out = [];
  const mine = no(address);
  if (!mine) return out;
  const fixed = correctedNumber(said);
  const core = streetCore(address);
  const onStreet = streetMentions(said).filter((h) => hasHouseNumber(h.address) && core && streetCore(h.address) === core);
  const other = onStreet.length && !onStreet.some((h) => no(h.address) === mine) ? onStreet[0] : null;
  if (fixed && fixed.wrong.toLowerCase() === mine) out.push(`address conflict: they corrected the number to ${fixed.right}, and this is ${street(address)}`);
  else if (other) out.push(`address conflict: their text says ${street(other.address)}, and this is ${street(address)}`);
  const theirs = no(zillow?.street);
  if (theirs && theirs !== mine) out.push(`address conflict: the listing facts and photos are for ${street(zillow.street)}, not ${street(address)}`);
  const st = String(parseUsAddress(String(address)).state || "").toUpperCase();
  const zst = String(zillow?.state || "").toUpperCase();
  if (st && zst && st !== zst) out.push(`address conflict: the listing Zillow found is in ${zst}, not ${st}`);
  return out;
}

/** The listing Zillow returned is this house: same number, same street, a point, in a state we work. */
export function zillowPlaces({ address = "", zillow = null, point = null, states = ["WA", "OR"] } = {}) {
  const mine = no(address);
  if (!mine || !zillow?.street || !Number.isFinite(point?.lat) || !Number.isFinite(point?.lng)) return false;
  if (no(zillow.street) !== mine || !streetCore(address) || streetCore(address) !== streetCore(zillow.street)) return false;
  const st = String(zillow.state || "").toUpperCase();
  if (!states.includes(st)) return false;
  const typed = parseUsAddress(String(address));
  if (typed.state && String(typed.state).toUpperCase() !== st) return false;
  // Two directions that disagree are two streets ("213th St SW", "213th St SE").
  const dir = (a) => (street(a).match(/\b(?:NE|NW|SE|SW|N|S|E|W)\b/gi) || []).map((d) => d.toUpperCase()).sort().join(" ");
  return !dir(address) || !dir(zillow.street) || dir(address) === dir(zillow.street);
}

/* ---------- what the work is ---------- */

// The listing says somebody already did the work. Not "ready to be remodeled".
const DONE_RX = /\b(?:fully|completely|totally|beautifully|recently|newly|extensively|tastefully)\s+(?:remodel(?:l)?ed|renovated|updated|rebuilt|restored)\b|\b(?:remodel(?:l)?ed|renovated|rebuilt|gutted\s+and\s+rebuilt)\s+(?:in\s+)?(?:19|20)\d{2}\b|\b(?:19|20)\d{2}\s+(?:remodel|renovation|rebuild)\b|\btaken\s+down\s+to\s+the\s+studs\s+and\s+rebuilt\b|\bmove[\s-]in[\s-]ready\b/i;
const NOT_DONE_RX = /\b(?:to\s+be|needs?\s+to\s+be|could\s+be|waiting\s+to\s+be|can\s+be|not|never|partially|half)\s+(?:\w+\s+)?$/i;
/** saysDone(remarks) → the words when a listing says the work is done, else "". */
export function saysDone(remarks = "") {
  const t = String(remarks || "");
  const re = new RegExp(DONE_RX.source, "gi");
  for (let m = re.exec(t); m; m = re.exec(t)) if (!NOT_DONE_RX.test(t.slice(Math.max(0, m.index - 30), m.index))) return m[0];
  return "";
}

// A scan that could see the house: this many photos, this many areas graded.
export const PHOTOS_COUNT = 8;
export const AREAS_COUNT = 8;
export const GOOD_SHARE = 0.75;
// Under this a budget is paint, floors and fixtures, which a tidy house can need.
export const REAL_WORK_PSF = 55;

/** photosLookDone(areas, photos) → { good, seen } | null — the photos show a finished house: most areas good, none poor. */
export function photosLookDone(areas = [], photos = 0) {
  const seen = (Array.isArray(areas) ? areas : []).filter((a) => ["good", "fair", "dated", "poor"].includes(a?.grade));
  if (Number(photos) < PHOTOS_COUNT || seen.length < AREAS_COUNT || seen.some((a) => a.grade === "poor")) return null;
  const good = seen.filter((a) => a.grade === "good").length;
  return good / seen.length >= GOOD_SHARE ? { good, seen: seen.length } : null;
}

/**
 * rehabConflicts({ rehab, sqft, why, areas, photos, remarks }) → [line]
 *
 * A rehab budget for real work on a house the photos or its own listing show
 * finished. `why` is what the budget rests on (the engine's rehabWhy).
 */
export function rehabConflicts({ rehab = 0, sqft = 0, why = "", areas = [], photos = 0, remarks = "" } = {}) {
  const psf = Number(sqft) > 0 ? Number(rehab) / Number(sqft) : 0;
  if (!(psf >= REAL_WORK_PSF)) return [];
  const on = String(why || "").replace(/\s+/g, " ").trim();
  const basis = on ? ` (${on})` : "";
  const done = photosLookDone(areas, photos);
  if (done) return [`rehab conflict: ${k(rehab)} of work${basis}, but the photos grade ${done.good} of ${done.seen} areas good and none poor`];
  const says = saysDone(remarks);
  return says ? [`rehab conflict: ${k(rehab)} of work${basis}, but the listing says "${says.toLowerCase()}"`] : [];
}

/* ---------- whose number is it ---------- */

// Their number this far under the list price is usually about another house.
export const ASK_SHARE = 0.7;
/** askConflict({ theirs, list }) → line | "" */
export function askConflict({ theirs = 0, list = 0 } = {}) {
  const t = Number(theirs) || 0, l = Number(list) || 0;
  if (!(t > 0) || !(l >= 20000) || t >= l * ASK_SHARE) return "";
  return `price conflict: their ${k(t)} is ${Math.round((t / l) * 100)}% of the ${k(l)} list price, so check it's about this house`;
}
