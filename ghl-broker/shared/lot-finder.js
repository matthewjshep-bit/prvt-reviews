// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// lot-finder.js — the luxury teardown lane's front end: find the old houses
// on big lots in a builders' pocket, find their owners' cell numbers, and
// say hello (Matt, 2026-11-23: "automate this entire thing from finding
// properties to skiptrace to sending text").
//
// A pocket is a circle around an address: lots at least this big, houses
// built before this year, owned at least this long. The parcels come from
// the property-data API (owner of record, mailing address, year built, lot,
// last sale); the cell numbers from the skip trace; the contact goes into
// GHL tagged `lot-owner` and gets one short text that names their street and
// neighborhood, never a number (Matt, 2026-11-23: no price band in the first
// text; he prices every luxury lot), then one follow-up a day later. A reply
// ends the texts: Matt gets a #needs-matt ping to call (shared/slack-notify.js
// owner_answered), and the bot drafts an answer that never names a number
// (OWNER_PLAYBOOK; the reply gate holds a number or a promise of one), sends
// it only when lotFinder.bot is "send", and writes nothing when it's "off".
//
// Washington: RCW 19.190.060 limits unsolicited commercial texts to WA cell
// phones. The text step ships behind its own switch (OWNER_SMS_ENABLED) and
// `autoSend`; until both are on, every text waits in the outbox for Matt.
//
// Builders first (Matt, 2026-12-01): the lane's bet is reverse wholesaling —
// learn what the builders who buy in a pocket want, then go find the owners
// who match. `focus: "builders"` (the default now) reads the new builds and
// finds the builders behind them, and pulls, traces, imports and texts no
// owner; an owner text already scheduled goes back to a draft. `"both"` is
// the whole lane as it ran before.
//
// Pure: the settings, the owner row off a property record, who to trace, the
// phones worth keeping, the words, and what's due next.

import { isLuxuryLot } from "./asset-type.js";
import { effectiveStatus } from "./offer-status.js";

// A homeowner who mentions a lawyer, a lawsuit, a complaint, a scam or being left alone. Two owners
// threatened to sue on 2026-12-10 and owner texts were paused that day. Matt answers these; the
// machine never does, whatever lotFinder.bot says. Only adds a hold.
const OWNER_LEGAL_RX = new RegExp(String.raw`\b(?:lawyers?|attorneys?|legal action|lawsuits?|sue|sued|suing|take you to court|tcpa|harass(?:ing|ment|ed)?|` +
  String.raw`report(?:ing|ed)? (?:you|u|this|your)|(?:do not|don'?t|dont|stop|quit) (?:ever )?(?:contact|text|call|messag|bother)(?:e|ing)?|leave (?:me|us) alone|` +
  String.raw`(?:take|remove) (?:me|us|my number|this number) (?:off|from)|how did you get (?:my|this) (?:number|info(?:rmation)?|name)|do not call (?:list|registry)|` +
  String.raw`police|attorney general|fcc|ftc|scam(?:s|mer|mers|ming)?|solicit(?:ing|ation|ations|or|ors)?)\b`, "i");
export const OWNER_LEGAL_HOLD = "an owner's text mentions a lawyer, a complaint or being left alone: yours to answer, never the machine's";
/** ownerLegalWords(text) → the words that hold it ("my attorney", "stop texting"), or "". */
export function ownerLegalWords(text = "") {
  const m = OWNER_LEGAL_RX.exec(String(text || "").replace(/\s+/g, " "));
  return m ? m[0].toLowerCase() : "";
}

export const LOT_OWNER_TAG = "lot-owner";
export const LOT_OWNER_TAG_PATTERNS = ["lot-owner", "lot-pocket-*"];
export const LOT_OWNER_PARTY = "owner";
export const LOT_OWNER_OUT_KINDS = ["lot_owner_open", "lot_owner_follow"];
export const LOT_OWNER_EVENTS = { queued: "lot_owner_queued", sent: "lot_owner_sent", replied: "lot_owner_replied" };
// Anything that means they're talking to us, Matt is, or they don't want to
// hear from us: the machine stops.
export const STOP_TYPES = [LOT_OWNER_EVENTS.replied, "call_summary", "call_booked", "hand_reply", "unsubscribed", "drive_stopped"];
// A send the carrier bounced (shared/delivery.js send_failed) doesn't count as
// the first text going: the follow-up clock waits for the retry.
export const SEND_FAILED_TYPE = "send_failed";
// Matt put them on Luxury → Sellers (shared/seller-leads.js SELLER_MARKED).
export const TRACKED_TYPE = "lot_owner_stage";
export const SEQUENCE_EVENT_TYPES = [TRACKED_TYPE, "import", LOT_OWNER_EVENTS.queued, LOT_OWNER_EVENTS.sent, SEND_FAILED_TYPE, ...STOP_TYPES];
// "tracing": in a Tracerfy batch queue; "dnc_check": the owner's cell is in a DNC scrub (ghl-broker/tracerfy-batch.js).
export const OWNER_STATUSES = ["new", "tracing", "dnc_check", "traced", "no_phone", "imported", "skipped", "do_not_contact"];
export const MAX_POCKETS = 12;
export const TEXT_MAX = 300;   // two segments is fine (the method's own texts run long)

const DAY_MS = 86400000;
const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const slug = (s) => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const int = (v, d, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const digits = (s) => String(s || "").replace(/\D/g, "").slice(-10);
export const e164 = (p) => (digits(p).length === 10 ? `+1${digits(p)}` : "");

export const POCKET_DEFAULTS = Object.freeze({
  id: "", name: "", address: "", lat: 0, lng: 0, radiusMiles: 1,
  // 10,000 sqft is a starting point for Seattle-side pockets (Medina runs
  // 15–40k, Mercer Island 10–20k, Laurelhurst 7–15k; Scottsdale's ¾-acre
  // lots were 30k+). Suggest from Zillow sets the real band off the lots the
  // builders bought here.
  lotSqftMin: 10000, yearBuiltMax: 1980, yearsOwnedMin: 5,
  bandLo: 0, bandHi: 0,          // the lot value band the first text names, in dollars
  // County-source cuts (shared/county-parcels.js): the assessor's land value at
  // least this (0 = no cut), and only these towns (empty = every town in the
  // circle; "Woodway town only", "Mercer Island, not Renton").
  landValueMin: 0,
  towns: [],
  enabled: true,
});

export const LOT_FINDER_FOCUS = Object.freeze(["builders", "both"]);
// The flag a scheduled owner text wears once the lane is builders-only, and
// the reason on its row. Its own words, not the lane breaker's (whose flag
// says to let them send again).
export const OWNERS_PAUSED_FLAG = "owner texts are paused: the lane is building its builder list first (Luxury → Lot finder → Focus)";

export const LOT_FINDER_DEFAULTS = Object.freeze({
  enabled: false,
  // "builders": reverse wholesale — the builders who buy here, nothing to an
  // owner (Matt, 2026-12-01). "both": owners too, the lane as it ran before.
  focus: "builders",
  dryRun: true,                  // says what it would do; spends and writes nothing
  autoSend: false,               // off: every text waits in the outbox for Matt
  dailyNew: 0,                   // owners texted per day; 0 = no cap (Matt, 2026-11-23)
  traceDailyCap: 0,              // skip-trace lookups per day (money); 0 = no cap
  // How owners are traced: "batch" (Tracerfy's batch trace + DNC scrub, ~4 credits an
  // owner, the owner's own record by name; Matt, 2026-11-29) or "lookup" (the
  // one-at-a-time instant lookup, 5 credits a hit).
  traceVia: "batch",
  // Text an owner whose own top cell is on the do-not-call list (Matt,
  // 2026-12-09: "we're soliciting to buy the property"). Off: such an owner is
  // no_phone, as before. On: that cell is textable, and the owners dropped
  // earlier for the list come back on the next run (dncRequalify). A litigator
  // and a landline on top stay out either way.
  textDncCells: false,
  // Quote Zillow's Zestimate in an owner's follow-up ("we can likely pay close
  // to 1.5M"; Matt, 2026-12-10), only when it sits at or under 90% of the
  // county's land value (zestimateQuote): a Zestimate over the land is a house
  // price, and a number we couldn't pay. Off: the follow-up has no number.
  quoteZestimate: false,
  // Where the parcels come from: "county" (King County's free parcel map and
  // assessor files; Matt, 2026-11-30: the property-data API "is too expensive,
  // $1,500 a month") or "realestateapi" (the paid PropertySearch, the comps key).
  parcelSource: "county",
  // The builders off the county's deeds too (shared/county-builders.js): the
  // companies that bought a lot here, before Zillow can see the finished
  // house. Free, discovery only; off until Matt turns it on (2026-12-03).
  countyBuilders: false,
  // County pockets read a run (the files are big, and each pocket's owners
  // become first texts from one number the same day).
  countyPocketsPerRun: 2,
  followUpDays: 1,
  // Days the lot lane doesn't text (YYYY-MM-DD), on top of Conversation AI's own off days:
  // a new batch of pockets can start on a chosen day without pausing every lane.
  offDays: [],
  // The bot's part once an owner writes back: "draft" writes the reply for Matt
  // to send; "send" lets the agent-side auto-send rules apply; "off" leaves
  // the thread to Matt with no draft at all.
  bot: "draft",
  ownerPlaybook: "",     // empty = OWNER_PLAYBOOK
  builderPlaybook: "",   // empty = BUILDER_PLAYBOOK
  pockets: [],
});

export function normalizePocket(raw = {}, i = 0) {
  const r = raw && typeof raw === "object" ? raw : {};
  const D = POCKET_DEFAULTS;
  const name = clean(r.name).slice(0, 60) || clean(r.address).split(",")[0].slice(0, 60) || `Pocket ${i + 1}`;
  return {
    id: slug(r.id) || slug(name) || `pocket-${i + 1}`,
    name,
    address: clean(r.address).slice(0, 160),
    lat: num(r.lat), lng: num(r.lng),
    radiusMiles: Math.min(5, Math.max(0.25, num(r.radiusMiles, D.radiusMiles))),
    lotSqftMin: int(r.lotSqftMin, D.lotSqftMin, 3000, 200000),
    yearBuiltMax: int(r.yearBuiltMax, D.yearBuiltMax, 1850, 2100),
    yearsOwnedMin: int(r.yearsOwnedMin, D.yearsOwnedMin, 0, 60),
    bandLo: Math.max(0, Math.round(num(r.bandLo))),
    bandHi: Math.max(0, Math.round(num(r.bandHi))),
    landValueMin: Math.max(0, Math.round(num(r.landValueMin))),
    towns: [...new Set((Array.isArray(r.towns) ? r.towns : String(r.towns || "").split(","))
      .map((t) => clean(t).slice(0, 40)).filter(Boolean))].slice(0, 12),
    enabled: r.enabled !== false,
  };
}

/** normalizeLotFinder(raw) → every switch and pocket in shape; idempotent. */
export function normalizeLotFinder(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const D = LOT_FINDER_DEFAULTS;
  const seen = new Set();
  const pockets = (Array.isArray(r.pockets) ? r.pockets : []).slice(0, MAX_POCKETS).map((p, i) => normalizePocket(p, i))
    .filter((p) => { if (seen.has(p.id)) return false; seen.add(p.id); return true; });
  return {
    enabled: r.enabled === true,
    focus: r.focus === "both" ? "both" : "builders",
    dryRun: r.dryRun !== false,
    autoSend: r.autoSend === true,
    dailyNew: int(r.dailyNew, D.dailyNew, 0, 100000),
    traceDailyCap: int(r.traceDailyCap, D.traceDailyCap, 0, 100000),
    traceVia: r.traceVia === "lookup" ? "lookup" : "batch",
    textDncCells: r.textDncCells === true,
    quoteZestimate: r.quoteZestimate === true,
    parcelSource: r.parcelSource === "realestateapi" ? "realestateapi" : "county",
    countyBuilders: r.countyBuilders === true,
    countyPocketsPerRun: int(r.countyPocketsPerRun, D.countyPocketsPerRun, 1, MAX_POCKETS),
    followUpDays: int(r.followUpDays, D.followUpDays, 0, 14),
    offDays: Array.isArray(r.offDays) ? [...new Set(r.offDays.filter((x) => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.trim())).map((x) => x.trim()))].sort().slice(-60) : [],
    bot: ["draft", "send", "off"].includes(r.bot) ? r.bot : D.bot,
    ownerPlaybook: String(r.ownerPlaybook || "").trim().slice(0, 4000),
    builderPlaybook: String(r.builderPlaybook || "").trim().slice(0, 4000),
    pockets,
  };
}

/** ownersPaused(f) → true while the lane is builders-only: no owner is pulled, traced, imported or texted. */
export function ownersPaused(f) {
  return normalizeLotFinder(f).focus !== "both";
}

/**
 * ownerHolds(f, now) → Map(kind → { at, why, flag }) the send loop holds while
 * the lane is builders-only: an owner text still scheduled goes back to a
 * draft wearing OWNERS_PAUSED_FLAG (shared/lane-breaker.js heldDraft). Empty
 * when owners are on.
 */
export function ownerHolds(f, now = Date.now()) {
  const out = new Map();
  if (!ownersPaused(f)) return out;
  const at = new Date(now).toISOString();
  for (const kind of LOT_OWNER_OUT_KINDS) out.set(kind, { at, rule: "owners paused", why: "builders first", flag: OWNERS_PAUSED_FLAG });
  return out;
}

/** A pocket is ready when it has a center and a name to say (the price band is Matt's own reference, never said). */
export function pocketReady(p) {
  return Boolean(p && p.enabled !== false && p.lat && p.lng && (p.name || p.address));
}

/* ---------- the parcels ---------- */

/**
 * propertySearchBody(pocket, { size, resultIndex, today }) → the property-data
 * API's PropertySearch request: single-family, inside the circle, old enough,
 * lot big enough, owned long enough. Corporate owners are left in: a trust
 * or an LLC is still a seller, the trace just has nobody to look up.
 */
export function propertySearchBody(p, { size = 250, resultIndex = 0 } = {}) {
  return {
    latitude: p.lat, longitude: p.lng, radius: p.radiusMiles,
    property_type: "SFR",
    year_built_max: p.yearBuiltMax,
    lot_size_min: p.lotSqftMin,
    ...(p.yearsOwnedMin > 0 ? { years_owned_min: p.yearsOwnedMin } : {}),
    size, resultIndex,
  };
}

// "2219 95th Ave Ne" reads like a machine: a directional is upper case.
const fixDirectionals = (s) => String(s).replace(/\b(Ne|Nw|Se|Sw)\b/g, (m) => m.toUpperCase());
const addr = (a = {}) => ({
  street: fixDirectionals(clean(a?.street || a?.address || "")).slice(0, 120), city: clean(a?.city).slice(0, 60),
  state: clean(a?.state).slice(0, 2).toUpperCase(), zip: clean(a?.zip).slice(0, 10),
});

/**
 * ownerFromProperty(record, pocket) → { ownerKey, pocketId, doc } | null
 *
 * The owner row the finder keeps, off one PropertySearch record. Kept small:
 * the house, the owner of record and where their mail goes, the facts the
 * teardown test wants. No phone yet — that's the trace's.
 */
export function ownerFromProperty(r = {}, pocket = {}) {
  const id = String(r?.id ?? r?.propertyId ?? "").trim();
  const house = addr(r?.address);
  if (!id || !house.street) return null;
  const mail = addr(r?.mailAddress);
  const first = clean(r?.owner1FirstName), last = clean(r?.owner1LastName);
  const company = clean(r?.companyName || r?.owner2Company);
  return {
    ownerKey: `rapi:${id}`, pocketId: pocket.id || "",
    doc: {
      house, mail: mail.street ? mail : null,
      first, last, company,
      // A person we can look up by name; a trust or an LLC is traced by the
      // address alone, which costs the same and hits less.
      person: Boolean(first && last && !company),
      yearBuilt: int(r?.yearBuilt, 0, 0, 2100) || null,
      lotSqft: int(r?.lotSquareFeet, 0, 0, 10000000) || null,
      sqft: int(r?.squareFeet, 0, 0, 100000) || null,
      lastSaleDate: clean(r?.lastSaleDate).slice(0, 10) || null,
      lastSaleAmount: Math.round(num(r?.lastSaleAmount)) || null,
      estimatedValue: Math.round(num(r?.estimatedValue)) || null,
      ownerOccupied: typeof r?.ownerOccupied === "boolean" ? r.ownerOccupied : null,
      lat: num(r?.latitude) || null, lng: num(r?.longitude) || null,
    },
  };
}

/** pickToTrace(rows, { cap }) → the new rows worth a lookup, oldest first, people before entities. */
export function pickToTrace(rows = [], { cap = 25 } = {}) {
  return rows.filter((r) => r.status === "new" && r.doc?.house?.street)
    .sort((a, b) => Number(Boolean(b.doc?.person)) - Number(Boolean(a.doc?.person)) || String(a.firstSeen || "").localeCompare(String(b.firstSeen || "")))
    .slice(0, Math.max(0, cap));
}

/** traceLookupBody(row) → one entry for the skip trace's instant lookup (owner name when we have one). */
export function traceLookupBody(row) {
  const d = row.doc || {};
  const h = d.house || {};
  const base = { address: h.street, city: h.city, state: h.state, ...(h.zip ? { zip: h.zip } : {}) };
  return d.person ? { ...base, find_owner: false, first_name: d.first, last_name: d.last } : { ...base, find_owner: true };
}

/* ---------- the batch trace (ghl-broker/tracerfy-batch.js) ---------- */

const tidy = (s) => clean(s).toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
/** batchKey(street, city) → the key a batch result row is matched back on. */
export const batchKey = (street, city) => `${tidy(String(street || "").split(",")[0])}|${tidy(city)}`;

/**
 * batchRow(row) → { traceType, data } — one owner as a batch-trace row. A
 * person goes "normal" (1 credit: name and mailing address, so the result is
 * the person on title); a trust or an LLC goes "advanced" (2 credits: by
 * address). A person with no mailing address on file uses the house's.
 */
export function batchRow(row = {}) {
  const d = row.doc || {};
  const h = d.house || {};
  const m = d.mail?.street ? d.mail : h;
  const data = { address: h.street || "", city: h.city || "", state: h.state || "WA", zip: h.zip || "",
    mail_address: m.street || "", mail_city: m.city || "", mail_state: m.state || "WA", mail_zip: m.zip || "" };
  if (d.person && d.first && d.last) return { traceType: "normal", data: { ...data, first_name: d.first, last_name: d.last } };
  return { traceType: "advanced", data };
}

/**
 * batchPick(item, owner) → { pick, phones, why }
 *
 * The owner's own top number from a batch result row, the same rule as
 * ownerPhone: `primary_phone` is the best number Tracerfy has for the person;
 * texted only if it's a cell. A landline on top means no text, never a lower
 * cell. A "normal" row is matched on the owner's name, so a row whose last name
 * isn't the owner's is a different person: no text. DNC is checked after
 * (the scrub), so `pick` here is a candidate, not yet textable.
 */
export function batchPick(item = {}, owner = {}) {
  if (!item) return { pick: null, phones: [], why: "no match" };
  const last = String(owner.last || "").toLowerCase().replace(/[^a-z]/g, "");
  const got = String(item.last_name || "").toLowerCase().replace(/[^a-z]/g, "");
  if (owner.person && last && got && got !== last) return { pick: null, phones: [], why: "the trace found someone other than the owner of record" };
  const mobiles = [1, 2, 3, 4, 5].map((i) => e164(item[`mobile_${i}`])).filter(Boolean);
  const phones = mobiles.map((number, i) => ({ number, type: "mobile", dnc: false, litigator: false, rank: i + 1 }));
  const primary = e164(item.primary_phone);
  if (!primary) return { pick: null, phones, why: "the owner has no phone on file" };
  if (!/mobile|wireless|cell/i.test(String(item.primary_phone_type || ""))) return { pick: null, phones, why: "the owner's top number is a landline" };
  return { pick: primary, phones, why: "" };
}

/**
 * phonesFromTrace(result) → [{ number, type, dnc, litigator, rank }] — every
 * phone the trace found, cells first, the person's DNC and litigator flags on
 * each. `reachable` below is the subset we may text.
 */
export function phonesFromTrace(result = {}) {
  const out = [];
  for (const p of Array.isArray(result?.persons) ? result.persons : []) {
    if (p?.deceased === true) continue;
    for (const ph of Array.isArray(p?.phones) ? p.phones : []) {
      const number = e164(ph?.number);
      if (!number) continue;
      out.push({ number, type: String(ph?.type || "").toLowerCase(), dnc: ph?.dnc === true || ph?.tcpa === true, litigator: p?.litigator === true, rank: num(ph?.rank, 99) });
    }
  }
  const seen = new Set();
  const ok = (p) => Number(p.type === "mobile" && !p.dnc && !p.litigator);
  return out.sort((a, b) => ok(b) - ok(a) || Number(b.type === "mobile") - Number(a.type === "mobile") || a.rank - b.rank)
    .filter((p) => { if (seen.has(p.number)) return false; seen.add(p.number); return true; });
}

/**
 * reachable(phones, { dncOk }) → the cells we may text: mobile, not a
 * litigator, and not on a do-not-call list unless `dncOk` (lotFinder.textDncCells).
 */
export const reachable = (phones = [], { dncOk = false } = {}) => phones.filter((p) => p.type === "mobile" && (dncOk || !p.dnc) && !p.litigator);

// The reasons an owner was dropped for the do-not-call list alone: the batch
// scrub's, the instant lookup's, and the older lookup's (which named a
// litigator too, so its phones are checked again).
const DNC_ONLY_WHY = /do-not-call/;

/**
 * dncRequalify(row) → [phone] | null
 *
 * A `no_phone` owner dropped only because their own top cell is on the
 * do-not-call list, as the one phone to text once `textDncCells` is on; null
 * for anyone else. The batch kept the scrubbed candidate (its scrub named a
 * litigator separately); the lookup kept the owner's phones, and the top one
 * must still be a cell from someone who isn't a litigator.
 */
export function dncRequalify(row = {}) {
  const d = row?.doc || {};
  if (row?.status !== "no_phone" || !DNC_ONLY_WHY.test(String(d.whyNoPhone || ""))) return null;
  if (d.candidate) return [{ number: d.candidate, type: "mobile", dnc: true, litigator: false, rank: 1 }];
  const top = (Array.isArray(d.ownerPhones) ? d.ownerPhones : []).slice().sort((a, b) => num(a?.rank, 99) - num(b?.rank, 99))[0];
  if (!top?.number || top.type !== "mobile" || top.litigator) return null;
  return [{ ...top, dnc: true }];
}

// A trace that matched this many phones matched several people: a guess, not an owner.
export const AMBIGUOUS_PHONES = 9;
const nameKey = (s) => clean(s).toLowerCase().replace(/[^a-z]/g, "");

/**
 * ownerPhone(result, owner) → { phones, pick, why }
 *
 * The one number worth texting: the owner's own top-ranked phone, or none.
 * Clyde Hill, 2026-11-23: every owner who turned out to be the right person
 * was texted at Tracerfy's rank-1 number out of a short list (2 to 7 phones);
 * every wrong person ("I'm not George", "not my property") was texted at a
 * number ranked 2 to 4 because the top one was a landline, or came from a
 * result of 10 to 30 phones. 217 of 532 owners got a rank-2+ number.
 *
 *   - the person: the one Tracerfy marks as the property owner; failing that,
 *     the one whose last (then first) name matches the owner of record;
 *   - more than one candidate left, or a result of AMBIGUOUS_PHONES phones
 *     with no owner flag: no text (a guess);
 *   - their top-ranked phone only: texted if it's a clean cell (mobile, not
 *     on a do-not-call list unless `dncOk`, not a litigator); a landline or
 *     a DNC on top
 *     means no text, never a lower-ranked number.
 *
 * `phones` keeps that person's numbers (for the record); `pick` is the one to
 * text, or null with `why`.
 */
export function ownerPhone(result = {}, owner = {}, { dncOk = false } = {}) {
  const persons = (Array.isArray(result?.persons) ? result.persons : []).filter((p) => p && p.deceased !== true);
  if (!persons.length) return { phones: [], pick: null, why: "no match" };
  const last = nameKey(owner.last), first = nameKey(owner.first);
  let who = persons.filter((p) => p.property_owner === true);
  const flagged = who.length > 0;
  if (!who.length && last) who = persons.filter((p) => nameKey(p.last_name) === last);
  if (who.length > 1 && first) { const exact = who.filter((p) => nameKey(p.first_name) === first); if (exact.length) who = exact; }
  if (!who.length) return { phones: [], pick: null, why: "no one in the trace is the owner of record" };
  if (who.length > 1) return { phones: phonesFromTrace({ persons: who }), pick: null, why: "more than one person matched the owner" };
  const all = persons.reduce((n, p) => n + (Array.isArray(p.phones) ? p.phones.length : 0), 0);
  if (!flagged && all >= AMBIGUOUS_PHONES) return { phones: phonesFromTrace({ persons: who }), pick: null, why: `the trace matched ${all} phones: a guess, not the owner` };
  const p = who[0];
  const own = (Array.isArray(p.phones) ? p.phones : []).map((ph) => ({ number: e164(ph?.number), type: String(ph?.type || "").toLowerCase(), dnc: ph?.dnc === true || ph?.tcpa === true, litigator: p.litigator === true, rank: num(ph?.rank, 99) }))
    .filter((ph) => ph.number).sort((a, b) => a.rank - b.rank);
  const top = own[0];
  if (!top) return { phones: [], pick: null, why: "the owner has no phone on file" };
  if (top.type !== "mobile") return { phones: own, pick: null, why: "the owner's top number is a landline" };
  if (top.litigator) return { phones: own, pick: null, why: "a litigator" };
  if (top.dnc && !dncOk) return { phones: own, pick: null, why: "the owner's top number is on a do-not-call list" };
  return { phones: own, pick: top.number, why: "" };
}

/* ---------- the words ---------- */

// The method's first text, in eight shapes: a greeting, who we are, the
// address, respect for their time, THE PRICE BAND IN THE FIRST TEXT, cash and
// no agent fees, a soft ask. Blanks: {first} {street} {lo} {hi}. A blank
// nobody filled never sends (shared/voice.js LEFTOVER_RX), and the house rules
// hold: no dollar sign, one question, no "following up" (voiceFlags).
// NEVER "local investor", and no "investor" at all (shared/carrier-words.js):
// the first 49 went out in eight variants on 2026-11-23 and every text with
// "local investor" was carrier-blocked (15 of 16, error 30007); every text
// without it delivered (31 of 31). Matt prices every luxury lot himself, so
// there is no number in a first text (a follow-up may quote Zillow's:
// FOLLOW_QUOTE_TEXTS, quoteZestimate).
export const OPEN_TEXTS = [
  "Hey {first}, Matt Shepherd here. I work with builders building new construction homes in {pocket}. Wanted to ask whether you'd ever consider selling {street}. Open to a quick conversation about what we might be able to offer?",
  "Hi {first}, this is Matt Shepherd. I work with builders putting up new homes in {pocket} and {street} is the kind of lot they look for. Would you ever consider selling it?",
  "{first}, Matt Shepherd here. I work with the builders doing the new construction around {pocket}. Not here to waste your time: is selling {street} something you'd ever think about?",
  "Hey {first}, Matt here. I work with the builders putting up new homes in {pocket}. If you've ever thought about selling {street}, I'd like a quick conversation about what we could offer. Worth a chat?",
  "Hi {first}, Matt Shepherd, I work with new construction builders in {pocket}. About {street}: would you consider selling, now or down the road?",
  "{first}, this is Matt. I work with builders building new homes in {pocket} and I'm looking for a lot nearby. Any chance you'd consider selling {street}?",
  "Hi {first}, Matt Shepherd here. I work with the builders behind the new construction in {pocket}. Would you be open to a conversation about selling {street}?",
  "Hey {first}, Matt here. I work with builders doing new construction in {pocket} and {street} caught my eye. Would you ever consider selling, and if so could we talk about what we might offer?",
];

export const FOLLOW_TEXTS = [
  "Hi {first}, Matt again about {street}. Any interest in talking, or should I leave it there?",
  "{first}, Matt here on {street}. Even a not now helps me, no pressure either way.",
  // Not "one more note on…": an owner read it as a note to look for (2026-11-30, "What is the note?").
  "Hi {first}, Matt Shepherd again about {street}. This is my last text on it. If it's a no, just say so.",
];

// The follow-up with Zillow's number in it (quoteZestimate). No "$": carriers
// read money as an ad (shared/voice.js). Each stays inside the 160 characters
// a text to someone who hasn't written back gets, or the plain one goes.
export const FOLLOW_QUOTE_TEXTS = [
  "Hi {first}, Matt again about {street}. Zillow has it around {quote}, and we can likely pay close to that. Worth a quick talk?",
  "{first}, Matt here on {street}. Zillow puts it near {quote} and we can likely pay close to that. Any interest?",
  "Hi {first}, Matt Shepherd again about {street}. Zillow says about {quote}, and we can likely pay close to it. Open to talking?",
];

/** The share of the county's land value a Zestimate may be and still be quoted. */
export const ZESTIMATE_LAND_SHARE = 0.9;

/**
 * zestimateQuote({ zestimate, landValue }) → the number to quote, rounded to
 * the nearest 10k, or null. Only when the Zestimate is at or under 90% of the
 * county's assessed land value: there the house adds nothing and we can likely
 * pay it. No land value (the RealEstateAPI rows) or no Zestimate: no number.
 */
export function zestimateQuote({ zestimate = 0, landValue = 0 } = {}) {
  const z = num(zestimate), land = num(landValue);
  if (!(z > 0) || !(land > 0)) return null;
  if (z > land * ZESTIMATE_LAND_SHARE) return null;
  return Math.round(z / 10000) * 10000;
}

const kWords = (n) => {
  const v = Math.round(num(n));
  if (v >= 1000000) return `${(v / 1000000).toFixed(v % 1000000 === 0 ? 0 : v % 100000 === 0 ? 1 : 2).replace(/\.0$/, "")}M`;
  return `${Math.round(v / 1000)}k`;
};

/**
 * lotOwnerText({ step, variant, first, street, bandLo, bandHi, quote }) → the
 * text, or "" when a blank has nothing to fill it (no street, no band). A
 * missing first name drops the greeting rather than leaving a hole. A
 * follow-up given a quote (zestimateQuote) says the number.
 */
/**
 * placeName(pocket, house) → the place an owner's first text names.
 *
 * The pocket's name, unless the house sits in another town: a circle drawn
 * around Yarrow Point takes in Kirkland, and one around Enatai takes in
 * Mercer Island, and an owner told we build "in Yarrow Point" about a
 * Kirkland house knows we didn't look (Matt, 2026-11-29: "make sure these
 * are the right high-end neighborhoods"). A pocket named for a neighborhood
 * (Enatai, Laurelhurst, Magnolia) belongs to its city, so a house in that
 * city keeps the neighborhood's name.
 */
const NEIGHBORHOOD_TOWN = { enatai: "bellevue", "beaux arts": "beaux arts", laurelhurst: "seattle", magnolia: "seattle", windermere: "seattle", houghton: "kirkland" };
const townKey = (s) => clean(s).toLowerCase().replace(/\s+/g, " ");
export function placeName(pocket = {}, house = {}) {
  const name = clean(pocket?.name).replace(/\s+pocket$/i, "");
  const city = clean(house?.city);
  if (!name || !city) return name;
  const pocketTown = NEIGHBORHOOD_TOWN[townKey(name)] || townKey(name);
  if (townKey(city) === pocketTown) return name;
  return city.toLowerCase() === city || city.toUpperCase() === city ? city.toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase()) : city;
}

export function lotOwnerText(
{ step = "open", variant = 0, first = "", street = "", pocket = "", bandLo = 0, bandHi = 0, quote = null, template = "" } = {}) {
  // A follow-up with a quote carries the number, if it still fits in 160.
  if (step === "follow" && num(quote) > 0) {
    const t = FOLLOW_QUOTE_TEXTS[Math.abs(Math.round(variant)) % FOLLOW_QUOTE_TEXTS.length];
    const quoted = lotOwnerText({ step, variant, first, street, pocket, bandLo, bandHi, template: t }).replace(/\{quote\}/g, kWords(quote));
    if (quoted && quoted.length <= 160) return quoted;
  }
  const pool = step === "follow" ? FOLLOW_TEXTS : OPEN_TEXTS;
  const t = template || pool[Math.abs(Math.round(variant)) % pool.length];
  const st = clean(street).split(",")[0];
  if (!st) return "";
  // The pocket's name is the neighborhood in the text; no name, no text.
  const pk = clean(pocket).replace(/\s+pocket$/i, "");
  if (step !== "follow" && !pk) return "";
  const f = clean(first).split(" ")[0];
  let out = t.replace(/\{street\}/g, st).replace(/\{pocket\}/g, pk).replace(/\{lo\}/g, kWords(bandLo)).replace(/\{hi\}/g, kWords(bandHi));
  // No first name (a trust, an LLC): no greeting at all. "Hi, Matt Shepherd…"
  // is a bare greeting the voice check holds as reading like a machine
  // (2026-12-10: every no-name first text waited for Matt instead of going).
  out = f ? out.replace(/\{first\}/g, f) : out.replace(/^(?:(?:Hi|Hey) )?\{first\},\s*/, "").replace(/\{first\}/g, "");
  out = out.replace(/^([a-z])/, (m) => m.toUpperCase());
  return out.slice(0, TEXT_MAX);
}

/* ---------- what's due ---------- */

const at = (e) => Date.parse(e?.at || "") || 0;

/**
 * nextOwnerStep({ events, followUpDays, now }) →
 *   { step: "open" | "follow", why } | { step: null, why } | { stop: why }
 *
 * The first text once imported; one follow-up `followUpDays` after the first
 * actually went (the sent event, never the draft); then nothing. Any reply,
 * call, opt-out or hand text stops it for good. So does a place on Luxury →
 * Sellers, even from before the import: a seller Matt added by hand must not
 * get a cold "would you sell" when the finder reaches their house later.
 */
export function nextOwnerStep({ events = [], followUpDays = 1, now = Date.now() } = {}) {
  const evs = [...events].sort((a, b) => at(a) - at(b));
  const imported = evs.find((e) => e.type === "import");
  if (!imported) return { step: null, why: "not imported yet" };
  const stop = evs.find((e) => STOP_TYPES.includes(e.type) && at(e) >= at(imported));
  if (stop) return { stop: stop.type === "unsubscribed" ? "they opted out" : stop.type === "drive_stopped" ? "you stopped the bot on them" : "they answered — yours to call" };
  if (evs.some((e) => e.type === TRACKED_TYPE)) return { stop: "on your Sellers list — yours to call" };
  const queued = (step) => evs.filter((e) => e.type === LOT_OWNER_EVENTS.queued && e.data?.step === step);
  const failed = new Set(evs.filter((e) => e.type === SEND_FAILED_TYPE).map((e) => e.data?.draftId).filter(Boolean));
  const sent = (step) => evs.filter((e) => e.type === LOT_OWNER_EVENTS.sent && e.data?.step === step && !failed.has(e.data?.draftId));
  if (!queued("open").length) return { step: "open", why: "first text" };
  const opened = sent("open")[0];
  if (!opened) return { step: null, why: "the first text hasn't gone yet" };
  if (queued("follow").length) return { step: null, why: "done: two texts, no answer" };
  if (now - at(opened) < followUpDays * DAY_MS) return { step: null, why: `follow-up in ${followUpDays} day${followUpDays === 1 ? "" : "s"}` };
  return { step: "follow", why: "no answer to the first text" };
}

/** lotOwnerTags(pocket) → the GHL tags on an owner contact. */
export const lotOwnerTags = (pocket = {}) => [LOT_OWNER_TAG, ...(pocket?.id ? [`lot-pocket-${slug(pocket.id)}`] : [])];

/* ---------- the pocket's numbers, off Zillow (the method's §1A–1C) ---------- */

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return 0;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * suggestPocket({ newBuilds, teardowns, lotSqftMin }) → { yearBuiltMax,
 *   lotSqftMin, lotSqftMax, bandLo, bandHi, lotValue, exits }
 *
 * `newBuilds`: sold houses built in the last few years (price, lotSqft, sqft,
 * yearBuilt). `teardowns`: sold older houses in the same box (price, lotSqft,
 * yearBuilt, sqft). The lot band is the new builds' lots; the cutoff is the
 * newest teardown that sold inside that band, rounded up to the decade; the
 * price band is the middle half of what those teardowns sold for.
 */
// The newest a house can be and still read as a teardown (the method's own
// cutoff was 1980; nothing after it came down), and how small it has to be
// against the new builds (a 3,000 sqft house beside 5,000–7,000 sqft exits).
export const TEARDOWN_YEAR_MAX = 1990;
export const TEARDOWN_HOUSE_RATIO_SUGGEST = 0.65;

export function suggestPocket({ newBuilds = [], teardowns = [], lotSqftMin = 0 } = {}) {
  // Houses only: a condo or a townhome in the results (1,100 sqft "lots",
  // 650 sqft units) is not a builder's exit and would drag the band down.
  const houses = newBuilds.filter((b) => num(b.lotSqft) >= 3000 && (!num(b.sqft) || num(b.sqft) >= 1500));
  const nbLots = houses.map((b) => num(b.lotSqft)).sort((a, b) => a - b);
  const p10 = nbLots.length ? nbLots[Math.floor(0.1 * (nbLots.length - 1))] : 0;
  const lo = nbLots.length ? Math.round(p10 * 0.9) : lotSqftMin || 0;
  const hi = nbLots.length ? Math.round(Math.max(...nbLots) * 1.1) : 0;
  // A teardown is an OLD house, small against the new builds, on a lot in the
  // band, with no unit number (a condo is never a teardown). Clyde Hill's first
  // scan (2026-11-23) counted 1990s and 2000s houses and a condo with a
  // 267,000 sqft "lot" until this said so.
  const nbSqft = houses.map((b) => num(b.sqft)).filter((s) => s > 0).sort((a, b) => a - b);
  const typicalNew = nbSqft.length ? nbSqft[Math.floor(nbSqft.length / 2)] : 0;
  const inBand = teardowns.filter((t) => num(t.price) > 0
    && !/#/.test(String(t.address || ""))
    && num(t.yearBuilt) > 1800 && num(t.yearBuilt) <= TEARDOWN_YEAR_MAX
    && (!typicalNew || !num(t.sqft) || num(t.sqft) <= typicalNew * TEARDOWN_HOUSE_RATIO_SUGGEST)
    && (!lo || !num(t.lotSqft) || (num(t.lotSqft) >= lo && (!hi || num(t.lotSqft) <= hi))));
  const years = inBand.map((t) => num(t.yearBuilt)).filter((y) => y > 1800);
  const cutoff = years.length ? Math.min(TEARDOWN_YEAR_MAX, Math.ceil(Math.max(...years) / 10) * 10) : 0;
  const prices = inBand.map((t) => num(t.price)).filter((p) => p > 0).sort((a, b) => a - b);
  // The middle half of what the teardowns sold for; with only a few sales,
  // the whole range (a middle half of two numbers is one number).
  const q = (f) => (!prices.length ? 0 : prices.length < 4 ? (f < 0.5 ? prices[0] : prices[prices.length - 1]) : prices[Math.min(prices.length - 1, Math.floor(f * (prices.length - 1)))]);
  const round25 = (n) => Math.round(n / 25000) * 25000;
  return {
    yearBuiltMax: cutoff || null,
    lotSqftMin: lo || null, lotSqftMax: hi || null,
    lotValue: Math.round(median(prices)) || null,
    bandLo: round25(q(0.25)) || null, bandHi: round25(q(0.75)) || null,
    teardowns: inBand.length, exits: houses.length,
    exitLo: Math.round(Math.min(...houses.map((b) => num(b.price)).filter((p) => p > 0))) || null,
    exitHi: Math.round(Math.max(...houses.map((b) => num(b.price)).filter((p) => p > 0))) || null,
  };
}

/* ---------- the disposition side: the builders who buy here (the method's §6) ---------- */

export const BUILDER_STATUSES = ["new", "imported", "skipped", "no_phone"];
export const BUILDER_SOURCE_TAG = "dispo-source-builder-exits";

// "Built by Acme Homes", "another Acme Homes masterpiece", "presented by Acme
// Construction LLC": the builder's name as a listing description says it.
// A name stops at a sentence ("Thomas James Homes. Nestled…" is Thomas James Homes).
const BUILDER_RX = /\b(?:built|constructed|crafted|presented|brought to you|developed|designed and built)\s+by\s+([A-Z][\w&'-]*(?:\s+[A-Z][\w&'-]*){0,4})/;
const BUILDER_WORD_RX = /\b([A-Z][\w&'-]*(?:\s+[A-Z][\w&'-]*){0,3}\s+(?:Homes|Home Builders|Builders|Construction|Development|Developments|Custom Homes|Design Build|Residential))\b/;
const NOT_A_BUILDER = /\b(?:New|This|The|Stunning|Luxury|Modern|Custom|Beautiful|Gorgeous|Welcome)\b$|^(?:New|Brand New|Quality|Luxury|Custom|Modern) (?:Construction|Homes?|Build)$/i;

/** builderName(description) → "Acme Homes" | "" — the builder a listing names, if it does. */
export function builderName(description = "") {
  const text = clean(description);
  const m = text.match(BUILDER_RX) || text.match(BUILDER_WORD_RX);
  if (!m) return "";
  const name = clean(m[1]).replace(/[.,;:]+$/, "");
  if (!name || NOT_A_BUILDER.test(name) || name.split(" ").length > 6) return "";
  return name.slice(0, 80);
}

/**
 * builderFromNewBuild({ row, facts, pocket, now }) → { builderKey, pocketId, doc } | null
 *
 * One new build that sold (a Zillow sold row with its detail facts) read as a
 * builder lead: the exit (price and date), the lot it sits on, and the lot
 * buy before it in the page's sale history — the method's "you got the lot
 * for $1.2M" line. The builder's name off the description when it's there;
 * the listing agent otherwise, who has a reason to help (the builder gives
 * them the finished house to list). Nothing is skip-traced here.
 */
export function builderFromNewBuild({ row = {}, facts = null, pocket = {}, now = Date.now() } = {}) {
  const address = clean(row.address);
  const price = Math.round(num(row.price));
  if (!address || price <= 0) return null;
  const sales = Array.isArray(facts?.sales) ? facts.sales : [];
  const exitDate = clean(row.saleDate || sales[0]?.date).slice(0, 10);
  // The lot buy: the sale before the exit, a year or more earlier and well under it.
  const prior = sales.find((s) => s.date && exitDate && s.date < exitDate && s.price < price * 0.7
    && (Date.parse(exitDate) - Date.parse(s.date)) >= 300 * DAY_MS) || null;
  const agent = facts?.agent || {};
  const builder = builderName(facts?.description || "");
  const name = builder || (agent.name ? `${agent.name} (listing agent)` : "");
  return {
    builderKey: `nb:${address.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 80)}`,
    pocketId: pocket.id || "",
    doc: {
      address, exitPrice: price, exitDate: exitDate || null,
      lotSqft: int(row.lotSqft ?? facts?.lotSqft, 0, 0, 10000000) || null,
      sqft: int(row.sqft ?? facts?.sqft, 0, 0, 100000) || null,
      yearBuilt: int(row.yearBuilt ?? facts?.yearBuilt, 0, 0, 2100) || null,
      priorLotPrice: prior?.price || null, priorLotDate: prior?.date || null,
      builder, name,
      agent: { name: clean(agent.name).slice(0, 80), phone: e164(agent.phone), email: clean(agent.email).slice(0, 120), brokerage: clean(facts?.brokerage).slice(0, 80) },
      // Who we reach: the builder, by their own number, once builder-contacts.js
      // has found it (the registry, the county's entity, a skip trace on the
      // LLC). Never the listing agent (Matt, 2026-11-23): the agent is kept here
      // as a reference only.
      reach: "none",
      seenAt: iso(now),
    },
  };
}

const iso = (t) => new Date(t).toISOString();

/** builderTags(pocket) → the buyer-book tags on a builder contact: a buyer who builds, found here. */
export const builderTags = (pocket = {}) => ["investor", "builder", "dispo-type-new-construction", BUILDER_SOURCE_TAG, ...(pocket?.id ? [`lot-pocket-${slug(pocket.id)}`] : [])];

/**
 * builderOpener({ first, exit, lotStreet, assignAt }) → the method's buyer line:
 * "saw you sold X for Y, looks like the lot ran Z — similar lot nearby at W,
 * want the package?" One question, no dollar signs (the house rules).
 */
export function builderOpener({ first = "", exit = {}, lotStreet = "", assignAt = 0 } = {}) {
  const f = clean(first).split(" ")[0];
  const sold = clean(exit.address).split(",")[0];
  if (!sold || !(num(exit.exitPrice) > 0) || !lotStreet) return "";
  const lot = exit.priorLotPrice > 0 ? `, looks like the lot ran ${kWords(exit.priorLotPrice)}` : "";
  const at = assignAt > 0 ? ` at ${kWords(assignAt)}` : "";
  const size = exit.lotSqft > 0 ? " of similar size" : "";
  return `${f ? `${f}, ` : ""}Matt Shepherd here. Saw you sold ${sold} for ${kWords(exit.exitPrice)}${lot}, congrats. I've got an off-market lot${size} a few blocks away at ${clean(lotStreet).split(",")[0]}${at}, fits the building envelope of the one you just did. Any interest?`.slice(0, TEXT_MAX);
}

/* ---------- a house that belongs to the lane (the Luxury page gets every one) ---------- */

// Every hold reason for a luxury lot starts with this (held-underwrites.js
// keys on it): never passed by the machine, never flip math — a person prices
// it by the lot, on the Luxury page.
export const LOT_HOLD_PREFIX = "luxury lot";
export const LOT_HOLD = /^luxury lot\b/i;

const toRad = (d) => (d * Math.PI) / 180;
/** milesApart(a, b) → great-circle miles between two { lat, lng } points. */
export function milesApart(a, b) {
  const R = 3958.8;
  const dLat = toRad(num(b.lat) - num(a.lat));
  const dLng = toRad(num(b.lng) - num(a.lng));
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(num(a.lat))) * Math.cos(toRad(num(b.lat))) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * pocketFor({ lat, lng, lotSqft, yearBuilt }, pockets) → the enabled pocket the
 * house falls in, or null: inside the circle, lot at least the pocket's
 * minimum, built no later than its cutoff. A house with no lot or no year on
 * record doesn't qualify — the lane is for the houses we're sure about.
 */
export function pocketFor({ lat, lng, lotSqft = 0, yearBuilt = 0 } = {}, pockets = []) {
  if (!(num(lat) && num(lng) && num(lotSqft) > 0 && num(yearBuilt) > 0)) return null;
  for (const p of pockets || []) {
    if (!p?.enabled || !p.lat || !p.lng) continue;
    if (num(lotSqft) < p.lotSqftMin || num(yearBuilt) > p.yearBuiltMax) continue;
    if (milesApart({ lat, lng }, p) <= p.radiusMiles) return p;
  }
  return null;
}

/** lotHold(pocket, { lotSqft, yearBuilt, why }) → the hold reason, in the words the Desk shows. */
export function lotHold(pocket = null, { lotSqft = 0, yearBuilt = 0, why = "" } = {}) {
  const facts = [lotSqft > 0 ? `${Math.round(lotSqft).toLocaleString("en-US")} sqft lot` : "", yearBuilt > 0 ? `built ${yearBuilt}` : ""].filter(Boolean).join(", ");
  const where = why || (pocket?.name ? `inside the ${pocket.name} pocket` : "a homeowner the lot finder texted");
  return `${LOT_HOLD_PREFIX} — ${where}${facts ? ` (${facts})` : ""}: a lot for a builder, priced by the lot on the Luxury page, never flip math`;
}

/* ---------- how the bot talks in this lane ---------- */

// The owner-side playbook, in the method's words. The agent-side bot wears
// this instead of the listing-agent one when the contact is a homeowner the
// lot finder texted (reply-agent.js: party agent, lane owner). Editable in
// Luxury → Lot finder; this is the default.
export const OWNER_PLAYBOOK =
  "WHO YOU ARE TALKING TO: a HOMEOWNER, not an agent. They own an older house on a large lot in a neighborhood where builders tear down and build new. " +
  "We texted them first. They may be curious, wary, or offended; they are never a lead to be worked. Warm, plain, short.\n" +
  "WHAT WE ARE: investors who work with home builders. Be transparent: we buy the lot for the land, a builder we work with builds on it, and we make money on the deal. Never pretend to be the builder, a neighbor, or a buyer who will live there.\n" +
  "WHAT MATTERS: only two things — the lot (size, where it sits, interior street or main road, corner) and what the seller needs (timing, where they are going next, whether they need the money from this house for the next one). " +
  "NEVER ask about the roof, the furnace, the kitchen, the condition, repairs, or photos of the inside. The house is coming down; its condition is worth nothing to us and asking reads as a flipper.\n" +
  "WHAT WE OFFER THEM: privacy (no listing, no sign, no showings, the neighbors never know), speed and certainty (a clean sale with no financing contingency, a date they choose), and staying put after closing for a couple of months if they need it to buy their next house — builders need that time for survey, permits and plans anyway.\n" +
  "PRICE: Matt prices every luxury lot himself. NEVER give a number, a range, a band or a per-square-foot figure, and never say what a builder pays. If OUR OFFERS already has a number for their house, that is our number and you may repeat it, never above it. When they ask what we'd pay, say Matt puts a number together once he's looked at the lot, and ask what they'd need to see and when they'd want to move. " +
  "You may say what a sale costs them the other way: listing with an agent runs about eight percent in commissions and closing, and we take that out of the equation. If they say the Zestimate says X, say it prices the house, not the lot, and in a neighborhood like theirs the lot is the value. " +
  "If OUR earlier text to them already quoted Zillow's number and said we can likely pay close to it, you may stand by that: close to that number, never above it, and Matt confirms it once he's looked at the lot. " +
  "If they say it's worth way more, don't argue: ask what number they have in mind, and let Matt decide. A number from them is a counter, not a no.\n" +
  "THE GOAL: a short phone call with a person on our side about the lot and what they need. Ask for it once, lightly; never promise a call at a time.\n" +
  "NEVER: say cash or all cash (we fund with a hard money loan), say assign, wholesale, spread, fee or end buyer, ask for a listing agreement, offer to walk the house, or send a link. One question per text. No dollar signs; money in k or M.";

// The builder-side playbook. The investor-side bot adds this when the deal in
// front of them is a lot (reply-agent.js: party investor, lane builder).
export const BUILDER_PLAYBOOK =
  "THIS DEAL IS A LOT, NOT A HOUSE. The buyer is a BUILDER who tears down and builds new. Talk like a land seller: lot size, zoning, what it backs onto and fronts, interior street or main road, utilities, whether the house is occupied and when it will be empty, our price. " +
  "NEVER say ARV, rehab, fixer, cosmetic, gut, scope of work, or anything about the condition of the house: the house is coming down.\n" +
  "THE PITCH: it fits the building envelope of what they just built nearby — say so when the record shows a recent build of theirs with a similar lot. Our price is the price; a builder pays about what the lot is worth and there is no fee talk from us. " +
  "If they ask whether it's a vacant lot, say there is an older house on it that comes down. If they ask what it backs to or about the street, answer from the record if it's there; otherwise say you'll find out, with needsHuman set.\n" +
  "VERIFY THEY BUILD: if their last deal nearby reads like a remodel rather than a ground-up build, ask lightly whether they built new on it. A builder who only remodels is not this deal's buyer.\n" +
  "ASSIGNMENT, AGENT FEES, EARNEST, CLOSING DATE: a person's call — say you'll confirm today and set needsHuman. Never promise a timeline the deal record doesn't show.";

const MAX_PLAYBOOK = 4000;

/* ---------- owners who answered (the Luxury page) ---------- */

/**
 * repliesByOwner(events) → [{ contactId, at, street, replies, call }], newest answer first.
 * One row a person from their lot_owner_replied events: the newest answer,
 * the street it carries (the newest one that has one), how many, and
 * whether the newest was a call.
 */
export function repliesByOwner(events = []) {
  const by = new Map();
  for (const e of events || []) {
    if (e?.type !== LOT_OWNER_EVENTS.replied || !e.contactId) continue;
    const r = by.get(e.contactId) || { contactId: e.contactId, at: "", street: "", streetAt: "", replies: 0, call: false };
    r.replies++;
    if (String(e.at || "") > r.at) { r.at = String(e.at || ""); r.call = Boolean(e.data?.call); }
    const street = String(e.address || "").split(",")[0].trim();
    if (street && String(e.at || "") >= r.streetAt) { r.street = street; r.streetAt = String(e.at || ""); }
    by.set(e.contactId, r);
  }
  return [...by.values()].map(({ streetAt, ...r }) => r).sort((a, b) => b.at.localeCompare(a.at));
}

// The statuses only an offer Matt sent reaches.
const MATT_SENT = new Set(["sent", "accepted"]);

/**
 * hasLotOffer(offers, { events }) → true when Matt has made the owner a
 * luxury-lot offer: one with a number on it, one he sent (sent, accepted, a
 * deal), or a pass he made himself. A draft the machine held with no number
 * is still his to price, and so is one the conversation moved (2026-12-05:
 * an owner's own number, filed "countered" by the bot with no number of
 * ours, and an owner's "no", filed "passed", took them off the list Matt
 * calls from). `events` are the owner's offer_passed / offer_we_passed rows:
 * a pass the conversation wrote (source "conversation") isn't his, nor is a
 * we_passed the machine closed out (`retired`). A pass with no writer on
 * record counts as his, as before.
 */
export function hasLotOffer(offers = [], { events = [] } = {}) {
  // Who wrote each offer's pass: the newest offer_<status> event on it.
  const passBy = (o, status) => {
    let best = null;
    for (const e of events || []) {
      if (e?.offerId !== o.id || e.type !== `offer_${status}`) continue;
      if (!best || String(e.at || "") > String(best.at || "")) best = e;
    }
    return best?.source || "";
  };
  return (offers || []).some((o) => {
    if (!o || !isLuxuryLot(o)) return false;
    if (Number(o.cashAmount) > 0 || o.deal) return true;
    const status = effectiveStatus(o);
    if (MATT_SENT.has(status)) return true;
    if (status === "we_passed") return !o.retired && passBy(o, status) !== "conversation";
    if (status === "passed") return passBy(o, status) !== "conversation";
    return false;
  });
}

// When the record last filed the offer's status: statusAt, else its ledger's newest row, else its making.
const ownerMs = (o) => Date.parse(o?.statusAt || (o?.statusHistory || []).at(-1)?.ts || o?.createdAt || "") || 0;

/**
 * ownerSaid(offers, { call, at }) → { kind: "no" } | { kind: "number", amount } | { kind: "call" } | null
 *
 * The gist of what an owner on Owners who answered said, from what the
 * record already holds and never their words (2026-12-10): the conversation
 * filed their "no" as a pass on the lot offer, or their own number as a
 * counter (amount 0 when it filed no figure); else their newest answer was a
 * call. The newest lot offer that says either wins. A pass filed before
 * their newest answer (`at`) is stale and skipped: an owner who said no
 * weeks ago and wrote back since is live. A counter counts whenever it was
 * filed, since the number they named still stands; one from before their
 * newest answer carries `earlier: true`, and `call: true` when that newest
 * answer was a call (review 2026-12-10). Null: read the thread. Run it on an
 * owner still on the list, where a pass is the conversation's.
 */
export function ownerSaid(offers = [], { call = false, at = null } = {}) {
  const since = Date.parse(at || "") || 0;
  const lots = (offers || []).filter((o) => o && isLuxuryLot(o)).sort((a, b) => ownerMs(b) - ownerMs(a));
  for (const o of lots) {
    const status = effectiveStatus(o);
    const earlier = ownerMs(o) < since;
    if (status === "passed" && !earlier) return { kind: "no" };
    if (status === "countered") {
      const amount = Math.round(Number(o.counter?.amount) || Number((o.statusHistory || []).filter((h) => h?.status === "countered" && h.amount).at(-1)?.amount) || 0);
      if (!earlier) return { kind: "number", amount };
      return call ? { kind: "number", amount, earlier: true, call: true } : { kind: "number", amount, earlier: true };
    }
  }
  return call ? { kind: "call" } : null;
}
