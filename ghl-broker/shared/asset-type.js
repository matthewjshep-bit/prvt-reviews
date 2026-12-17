// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// asset-type.js — what kind of house this is, and which buyers want that kind.
//
// 1510 Maple Lane, Kent (2026-10-01) was a 1978 mobile home in a park. The
// offer had no type on it, so the deal had none, so the blast on promote went
// to twenty-five Kent flippers as a "3bd 2ba" house — and none of the twenty
// buyers who had told us they buy mobile homes. Zillow had said MANUFACTURED
// the whole time, on the underwrite's subject record, where nothing read it.
//
// One vocabulary: single family, multi-family, manufactured, and (2026-10-18)
// commercial and land — kinds Matt underwrites by hand, by income or by the
// acre (shared/underwrite-model.js). A manufactured home also says whether the
// land comes with it, because that is the first thing a mobile home buyer asks
// ("no park homes"). Zillow's and RentCast's types never map to commercial or
// land: those are only ever picked by a person.
//
// Pure. The offer editor, the Deals modal, the blast text, the ranking and the
// reply bot all read the kind from here.

export const ASSET_TYPES = ["sfr", "multi_family", "manufactured", "commercial", "land"];

export const ASSET_TYPE_LABELS = {
  sfr: "Single family",
  multi_family: "Multi-family",
  manufactured: "Manufactured / mobile",
  commercial: "Commercial",
  land: "Land",
};

// The luxury teardown lane (Matt, 2026-11-23, the "Lux Blueprint" method): an
// old single-family house on a big lot in a pocket where builders tear down
// and build $3M+ homes. Still an SFR to every feed, so it is a lane on the
// asset, not a type of its own: priced by the lot (shared/lot-underwrite.js)
// and sold to the buyers who build, like land.
export const LUXURY_LANE = "luxury";
export const LANES = [LUXURY_LANE];

export const MH_LAND = ["park", "own_lot"];

export const MH_LAND_LABELS = {
  park: "In a park (lot rent)",
  own_lot: "On its own lot",
};

// Zillow's homeType (SINGLE_FAMILY…) and RentCast's propertyType ("Single
// Family"…) both land here. Townhouses and condos are left unknown rather
// than guessed into a kind a buyer may refuse.
const HOME_TYPE_TO_ASSET = {
  single_family: "sfr",
  multi_family: "multi_family",
  manufactured: "manufactured",
  mobile: "manufactured",
  mobile_home: "manufactured",
};

/** assetFromHomeType("MANUFACTURED") → "manufactured"; anything else not ours → "" */
export function assetFromHomeType(v) {
  const k = String(v || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return HOME_TYPE_TO_ASSET[k] || "";
}

const asType = (v) => {
  const k = String(v || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (ASSET_TYPES.includes(k)) return k;
  if (k === "single_family" || k === "sfh") return "sfr";
  if (k === "mobile" || k === "mobile_home") return "manufactured";
  return "";
};

/**
 * normalizeAsset(v) → { type, land, by, at, lane? } | null
 *
 * `land` is kept only for a manufactured home. `by` says who decided: "you"
 * (picked on the offer or the deal) or "underwrite" (read off Zillow). `lane`
 * is kept only when it's a lane we run ("luxury"), and only on a house.
 */
export function normalizeAsset(v) {
  if (!v || typeof v !== "object") return null;
  const type = asType(v.type);
  if (!type) return null;
  const land = type === "manufactured" && MH_LAND.includes(v.land) ? v.land : "";
  const by = v.by === "underwrite" ? "underwrite" : "you";
  const lane = type === "sfr" && LANES.includes(v.lane) ? v.lane : "";
  return { type, land, by, ...(v.at ? { at: String(v.at) } : {}), ...(lane ? { lane } : {}) };
}

// The subject record the underwrite saved — the same place the blast and the
// dataroom read beds and baths from.
const subjectHomeType = (offer = {}) => {
  // A held draft keeps its workspace under `draft`, a priced offer under `snapshot`.
  const snap = offer?.snapshot || offer?.draft || {};
  return snap.subjectInfo?.homeType || snap.comps?.result?.info?.homeType || "";
};

/** assetFromSnapshot(offer) → { type, land: "", by: "underwrite" } | null */
export function assetFromSnapshot(offer = {}) {
  const type = assetFromHomeType(subjectHomeType(offer));
  return type ? { type, land: "", by: "underwrite" } : null;
}

/**
 * assetOf(offer) → { type, land, by } | null
 *
 * What the offer says it is; failing that, what Zillow said on its underwrite.
 * The deal lives on the offer, so this is the deal's kind too.
 */
export function assetOf(offer = {}) {
  return normalizeAsset(offer?.asset) || assetFromSnapshot(offer);
}

/** isLuxuryLot(offer) → true when the offer's asset carries the luxury lane. */
export const isLuxuryLot = (offer = {}) => assetOf(offer)?.lane === LUXURY_LANE;

/**
 * goesToBuilders(asset) → true for land and for a luxury lot: the deal is a
 * lot to build on, so it goes to the buyers who build, never to flippers
 * (1538 NW 61st St, 2026-10-20; 4334 130th Pl SE, 2026-11-09).
 */
export function goesToBuilders(asset) {
  const a = normalizeAsset(asset);
  return Boolean(a && (a.type === "land" || a.lane === LUXURY_LANE));
}

/** assetLabel(asset) → "Manufactured / mobile · in a park" | "" */
export function assetLabel(asset) {
  const a = normalizeAsset(asset);
  if (!a) return "";
  const land = a.land === "park" ? "in a park" : a.land === "own_lot" ? "own lot" : "";
  const lane = a.lane === LUXURY_LANE ? "luxury lot" : "";
  return [ASSET_TYPE_LABELS[a.type], land, lane].filter(Boolean).join(" · ");
}

/**
 * assetPhrase(asset) → the words a buyer reads: "mobile home in a park",
 * "mobile home on its own lot", "mobile home", "multi-family". Single family
 * says nothing, so every house blast reads exactly as it always has. A luxury
 * lot is "teardown lot": a builder reads the lot, not the house.
 */
export function assetPhrase(asset) {
  const a = normalizeAsset(asset);
  if (!a) return "";
  if (a.lane === LUXURY_LANE) return "teardown lot";
  if (a.type === "manufactured") {
    return a.land === "park" ? "mobile home in a park" : a.land === "own_lot" ? "mobile home on its own lot" : "mobile home";
  }
  return { multi_family: "multi-family", commercial: "commercial property", land: "land" }[a.type] || "";
}

/* ---------- which buyers want it ---------- */

// A buy box's exclusions are one line of what they said, comma-joined
// ("no manufactured homes in parks, multi-family up to fourplex only"). Read
// clause by clause so "only" in one clause never leaks into another.
const clauses = (s) => String(s || "").toLowerCase().split(/[,;.\n]+/).map((c) => c.trim()).filter(Boolean);
const MOBILE_RE = /\b(manufactured|mobile|trailer|single[- ]wide|double[- ]wide)\b/;
const PARK_RE = /\b(park|parks|lot rent)\b/;
const NO_RE = /\b(no|not|never|won'?t|don'?t)\b/;
const ONLY_RE = /\bonly\b/;

/** exclusionsSay("…") → { noMobile, noPark, mobileOnly } */
export function exclusionsSay(text = "") {
  const out = { noMobile: false, noPark: false, mobileOnly: false };
  for (const c of clauses(text)) {
    if (/\bno\s+site[- ]built\b/.test(c)) { out.mobileOnly = true; continue; }
    const mobile = MOBILE_RE.test(c);
    if (NO_RE.test(c) && PARK_RE.test(c)) { out.noPark = true; continue; }   // "no manufactured homes in parks"
    if (mobile && NO_RE.test(c)) { out.noMobile = true; continue; }          // "no mobile homes"
    if (mobile && ONLY_RE.test(c)) out.mobileOnly = true;                    // "manufactured homes only"
  }
  return out;
}

const boxTypes = (b = {}) => (b.propertyTypes || []).map(asType).filter(Boolean);

/**
 * buyerTypeFit(buyer, asset) → { wants, refuses, reason }
 *
 * `buyer` carries `markets.types` (the dispo-type-* tags) and `buybox`
 * ({ propertyTypes, exclusions }). `wants` is something they told us; a buyer
 * nobody has asked is neither. `refuses` is a stated no:
 *   - "no mobile homes", or "no park homes" on a park deal;
 *   - on a mobile home, a documented list of kinds that leaves it out, from
 *     someone who hasn't otherwise said they want one. A tag beats a stale
 *     list: a buyer tagged mobile-home whose list says sfr and multi-family
 *     still wants one;
 *   - "mobile homes only" / "no site-built" on anything else. A house deal
 *     whose kind a buyer's list leaves out is NOT a refusal here — that stays
 *     the buy box's own -20 in rankForDeal, as it was before there was a kind.
 */
export function buyerTypeFit(buyer = {}, asset = null) {
  const a = normalizeAsset(asset);
  if (!a) return { wants: false, refuses: false, reason: "" };
  const b = buyer?.buybox || {};
  const said = exclusionsSay(b.exclusions);
  const types = boxTypes(b);
  if (a.type === "manufactured") {
    const wants = (buyer?.markets?.types || []).includes("mobile-home") || types.includes("manufactured") || said.mobileOnly;
    if (said.noMobile) return { wants, refuses: true, reason: "said no mobile homes" };
    if (a.land === "park" && said.noPark) return { wants, refuses: true, reason: "said no park homes" };
    if (!wants && types.length) return { wants, refuses: true, reason: "buys other kinds of houses" };
    return { wants, refuses: false, reason: wants ? "buys mobile homes" : "" };
  }
  // Land goes to whoever builds (1538 NW 61st St, 2026-10-20: wave 1 went to
  // twenty-five flippers — "I'm not a land guy"). A luxury lot is land to a
  // buyer: the house on it is coming down.
  const dirt = goesToBuilders(a);
  const wants = (dirt ? types.includes("land") : types.includes(a.type)) || (dirt && (buyer?.markets?.types || []).includes("new-construction"));
  if (said.mobileOnly) return { wants: false, refuses: true, reason: "buys mobile homes only" };
  return { wants, refuses: false, reason: wants && dirt ? "builds" : "" };
}

/* ---------- what we're buying right now ---------- */

// Matt, 2026-10-01: "focus on Single Family Residences." Multi-family stays
// a kind an offer can carry — it will be expanded into later — but it is not
// underwritten on its own yet, and neither is a townhouse, a condo, a mobile
// home or land. `settings.focusKinds` lists what the auto-underwrite prices;
// anything else is held for a person ("not our kind of house").
export const FOCUS_KINDS_DEFAULT = ["sfr"];

// What we buy, in the words the bot says it to an agent (Matt, 2026-10-09:
// single-family only). About 15 houses agents brought us died on kind or
// area — park homes, condos, 10–21 acres, $4M luxury — after a round-trip
// nobody needed. Said once, early: the pass after "it's turnkey" and the
// first check-in.
export const OUR_BOX_WORDS = "single-family houses that need work, under about a million";

// Matt, 2026-10-13: "can we not do manufactured homes as a rule now, lets
// decline if someone asks if we do them." Not a focus Settings can tick back
// on: a mobile home is held whatever focusKinds says, passed at the next
// check like rural, kept out of outreach, and the bot says no when asked.
// Selling one we already hold (the dispo side) is untouched.
export const NEVER_BUY_KINDS = ["manufactured"];

/** normalizeFocusKinds(v) → the kinds the machine underwrites; never empty, never a mobile home. */
export function normalizeFocusKinds(v) {
  const out = (Array.isArray(v) ? v : []).map(asType).filter((k) => k && !NEVER_BUY_KINDS.includes(k));
  return out.length ? [...new Set(out)] : [...FOCUS_KINDS_DEFAULT];
}

// Zillow's word for a house we don't have a kind for, in plain English.
const OTHER_HOME_WORDS = { TOWNHOUSE: "a townhouse", CONDO: "a condo", LOT: "land", APARTMENT: "an apartment", COOPERATIVE: "a co-op" };
const KIND_WORDS = { sfr: "a single-family house", multi_family: "a multi-family", manufactured: "a mobile home" };

// What every not-our-kind hold reason starts with (held-underwrites.js keys on it).
export const KIND_HOLD_PREFIX = "not our kind of house";
export const KIND_HOLD = /^not our kind of house\b/i;
// The mobile-home hold, which passes at the next check instead of after a day.
// Holds written before 2026-10-13 say "(single-family only right now)"; same house.
export const MOBILE_HOLD = /^not our kind of house — a mobile home\b/i;

/**
 * kindHold(homeType, focusKinds) → the hold reason, or "" to go ahead.
 *
 * Unknown (Zillow didn't say) goes ahead: a house we can't type is more
 * likely a house than not, and holding every untyped listing would hold most
 * of what comes in by text.
 */
export function kindHold(homeType, focusKinds = FOCUS_KINDS_DEFAULT) {
  const raw = String(homeType || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (!raw) return "";
  const kind = assetFromHomeType(raw);
  const focus = normalizeFocusKinds(focusKinds);
  if (kind && focus.includes(kind)) return "";
  if (kind === "manufactured") return `${KIND_HOLD_PREFIX} — ${KIND_WORDS.manufactured} (we don't buy mobile or manufactured homes)`;
  const word = kind ? KIND_WORDS[kind] : OTHER_HOME_WORDS[raw] || `a ${raw.toLowerCase().replace(/_/g, " ")}`;
  const want = focus.length === 1 && focus[0] === "sfr" ? "single-family only right now" : `buying ${focus.map((k) => ASSET_TYPE_LABELS[k].toLowerCase()).join(", ")} right now`;
  return `${KIND_HOLD_PREFIX} — ${word} (${want})`;
}

/* ---------- rural ---------- */

// Matt, 2026-10-08: "filter out rural properties… these are harder to comp
// and thus investors won't want them. We need to do under 2 acres." A house
// on two acres or more is rural: kept out of outreach, held by the
// underwriter before comps are bought, and passed with a note to the agent.
// No lot on record goes ahead, the same way an untyped house does.
export const RURAL_LOT_ACRES = 2;
export const SQFT_PER_ACRE = 43560;
export const RURAL_LOT_SQFT = RURAL_LOT_ACRES * SQFT_PER_ACRE;

// What every rural hold reason starts with (held-underwrites.js keys on it).
export const RURAL_HOLD_PREFIX = "rural";
export const RURAL_HOLD = /^rural\b/i;

/** isRuralLot(lotSqft) → true when the lot is two acres or more. */
export function isRuralLot(lotSqft) {
  const n = Number(lotSqft);
  return Number.isFinite(n) && n >= RURAL_LOT_SQFT;
}

/** acresText(lotSqft) → "5.2" (one decimal, trailing .0 dropped). */
export function acresText(lotSqft) {
  const a = Math.round((Number(lotSqft) / SQFT_PER_ACRE) * 10) / 10;
  return String(a);
}

/** ruralHold(lotSqft) → the hold reason, or "" to go ahead. */
export function ruralHold(lotSqft) {
  if (!isRuralLot(lotSqft)) return "";
  return `${RURAL_HOLD_PREFIX} — it sits on ${acresText(lotSqft)} acres (we buy houses on under ${RURAL_LOT_ACRES} acres)`;
}

/**
 * agentFocusRule(focusKinds) → the line the agent-side bot reads about what
 * we buy. Single-family only (the default): a condo, a townhouse, a mobile
 * home or a multi-family is said no to plainly, and the agent is asked
 * for single-family fixers instead — never strung along with "let me run
 * numbers" on a house the underwrite will hold.
 *
 * `pricedAnyway`: this agent's houses outside the focus that we priced on
 * purpose ("Underwrite anyway" on Today, or an offer built by hand). Named, so
 * the bot talks numbers on them instead of turning them down (Matt,
 * 2026-10-02). See pricedOutsideFocus in ghl-broker/conversation-context.js.
 *
 * Land is not on the turn-away list (2026-12-10): it is a kind Matt prices by
 * hand and sells to the builders (goesToBuilders above), shared/lane-holds.js
 * holds any reply that turns it down, and the buy box tells the model to ask
 * the lot size instead. Until then this rule was cut before it reached the
 * model, so the contradiction never showed.
 */
export function agentFocusRule(focusKinds = FOCUS_KINDS_DEFAULT, { pricedAnyway = [] } = {}) {
  const focus = normalizeFocusKinds(focusKinds);
  const buy = focus.map((k) => ({ sfr: "single-family houses", multi_family: "multi-family (2-4 units)" }[k])).join(" and ");
  const skip = ["condos", "townhouses", "mobile or manufactured homes",
    ...(focus.includes("multi_family") ? [] : ["multi-family"])].join(", ");
  return `WHAT WE BUY RIGHT NOW: ${buy} only. If the agent's house is plainly one of these — ${skip} — don't promise numbers on it: ` +
    `say kindly that we're only buying ${buy} right now and ask if they have any ${focus.includes("sfr") ? "single-family fixers" : buy} coming up. ` +
    "If you can't tell what kind of house it is, treat it as a house. " +
    "MOBILE HOMES: we don't buy mobile or manufactured homes — not in a park, not on their own land, not a single- or double-wide. " +
    "If the agent asks whether we buy them, or brings one, say no plainly and kindly (\"we don't do mobile or manufactured homes\"), " +
    "never \"maybe\" or \"send it over and we'll look\", and ask if they have any single-family fixers instead. " +
    `RURAL: we don't buy rural houses — anything on ${RURAL_LOT_ACRES} acres or more, acreage, a farm or a ranch. Our buyers want houses ` +
    `on under ${RURAL_LOT_ACRES} acres where there are sales nearby to compare them to. If the agent says the house sits on ${RURAL_LOT_ACRES}+ acres ` +
    "or is plainly rural, don't promise numbers on it: say kindly that we can't do rural properties and ask if they have any fixers in town. " +
    "If you can't tell the lot size, treat it as a normal lot. " +
    "SHORT SALES AND BANK-OWNED: we don't buy short sales or bank-owned houses (REO, foreclosed, HUD). If the agent says the house is one, " +
    "don't promise numbers on it: say \"Hey, yeah, we don't like to touch those. We're going to pass on it.\" If they ask whether we buy them, " +
    "say no plainly and kindly and ask if they have any single-family fixers instead." +
    (pricedAnyway.length
      ? ` EXCEPT: we chose to price ${pricedAnyway.slice(0, 3).map((a) => String(a).split(",")[0]).join(", ")} anyway — ` +
        `${pricedAnyway.length === 1 ? "talk numbers on it" : "talk numbers on those"} like any other house.`
      : "");
}
