// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// county-builders.js — the builders who buy in a pocket, off King County's
// own deed records (2026-12-03). The Zillow scan (lot-finder.js
// scanPocketZillow) sees a builder only once the finished house sells; the
// county sees the lot buy, a year or two sooner, and names the entity. On the
// first read of the ten King County pockets the deeds named 255 builder
// groups the Zillow rows never had.
//
// Pure rules. The broker's county-builders.js reads the sales layer and the
// parcels and hands them here; the rows go into `lot_builders` beside the
// Zillow rows, keyed `kc:<pin>`, and the contact chain (builder-contacts.js)
// looks the entity up like any other builder. Discovery only: nothing here
// imports or texts.

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const up = (s) => clean(s).toUpperCase();
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// A company on a deed, and the companies that buy houses but don't build:
// trusts, banks, relocation and title firms, public bodies, clubs.
const ENTITY = /\b(LLC|L L C|INC|CORP|CORPORATION|CO|LP|LLP|LTD|HOMES?|BUILDERS?|BUILDING|CONSTRUCTION|CONSTR|DEVELOPMENTS?|DEV|PROPERTIES|PROPERTY|GROUP|PARTNERS|VENTURES|ENTERPRISES|INVESTMENTS?|HOLDINGS|CAPITAL|DESIGN|CUSTOM|RESIDENTIAL|COMPANY)\b/;
const NOT_BUILDER = /\b(TRUST|TRUSTEES?|TTEE|LIVING|REVOCABLE|ESTATE OF|RELOCATION|RELO|CARTUS|SIRVA|BGRS|OPENDOOR|OFFERPAD|BANK|MORTGAGE|FEDERAL|NATIONAL ASSOC|SECRETARY|HOUSING AND URBAN|HUD|FANNIE|FREDDIE|CITY OF|STATE OF|COUNTY|SCHOOL|CHURCH|PARISH|DIOCESE|ARCHBISHOP|TEMPLE|SYNAGOGUE|MOSQUE|SOUND TRANSIT|PORT OF|UNIVERSITY|HOMEOWNERS|ASSOCIATION|CONDOMINIUM|FAMILY|IRA|401K|PENSION|TITLE|ESCROW|INSURANCE|HOSPITAL|FOUNDATION|CONSERVANCY|LOAN SERVICE|NOMINEE|CLOSING SERVICES|QUALITY LOAN|SERVICING|CREDIT UNION|CLEAR RECON|DEFAULT|ASSET MANAGEMENT|REO|CLUB|YACHT|GOLF|TRANSFER SERVICES|STORAGE|EXTRA SPACE)\b/;
const BUILDER_WORD = /\b(HOMES?|BUILDERS?|BUILDING|CONSTRUCTION|CONSTR|DEVELOPMENTS?|DEV|CUSTOM|DESIGN BUILD|RESIDENTIAL|INFILL)\b/;

/** builderEntity(name) → true for a company on a deed that could be a builder. */
export const builderEntity = (name) => { const n = up(name); return ENTITY.test(n) && !NOT_BUILDER.test(n); };

export const COUNTY_BUILDER_RULES = Object.freeze({
  lotBuyMin: 700000,      // a lot buy at least this
  exitMin: 1200000,       // a new-build sale at least this
  resaleX: 1.5,           // the parcel sold again for this times the buy: built and sold
  houseGone: 0.35,        // improvements under this share of land value: the house is gone
  nearLand: 1.6,          // a buy at most this times the land's value: bought for the land
  exitOverLand: 1.8,      // a sale at least this times the land's value: a finished house
});

const slugKey = (pin) => `kc:${clean(pin)}`;
const dateOf = (s) => clean(s.date || (s.SaleDate ? new Date(Number(s.SaleDate)).toISOString().slice(0, 10) : "")).slice(0, 10);

/**
 * countyBuilderRows({ sales, parcels, pocket, now }) → [lot_builders row]
 *
 * `sales`: the county sales layer's rows ({ PIN, SaleDate|date, SalePrice,
 * Sellername, buyername }); `parcels`: Map(PIN → { ADDR_FULL, CTYNAME,
 * LOTSQFT, APPRLNDVAL, APPR_IMPR }). One row per parcel, its newest builder
 * event:
 *   - a **lot buy**: a company buys at about the land's value (the house is
 *     gone now, or the price is near the land and the name says builder), or
 *     the parcel sold again later for 1.5× — doc.kind "lot_buy", the buy in
 *     priorLotPrice/priorLotDate, no exit yet;
 *   - a **new-build sale**: a company sells well over the land's value after
 *     buying it cheaper, or with a builder's name — doc.kind "new_build",
 *     exitPrice/exitDate, the lot buy before it when the county has it.
 * The entity is the row's `builder`, so the contact chain starts with it.
 */
export function countyBuilderRows({ sales = [], parcels = new Map(), pocket = {}, now = Date.now(), rules = COUNTY_BUILDER_RULES } = {}) {
  const R = { ...COUNTY_BUILDER_RULES, ...rules };
  const byPin = new Map();
  for (const s of sales) {
    const pin = clean(s?.PIN);
    if (!pin || !(num(s.SalePrice) > 0)) continue;
    (byPin.get(pin) || byPin.set(pin, []).get(pin)).push({ ...s, date: dateOf(s), price: num(s.SalePrice), buyer: up(s.buyername), seller: up(s.Sellername) });
  }
  const out = [];
  for (const [pin, list] of byPin) {
    const p = parcels.get(pin) || parcels.get(Number(pin)) || {};
    const land = num(p.APPRLNDVAL), impr = num(p.APPR_IMPR);
    list.sort((a, b) => a.date.localeCompare(b.date));
    let best = null;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const later = list.slice(i + 1), earlier = list.slice(0, i);
      if (builderEntity(s.buyer) && s.price >= R.lotBuyMin) {
        const resale = later.find((x) => x.price >= s.price * R.resaleX);
        const gone = land > 0 && impr / land < R.houseGone;
        const near = land > 0 && s.price <= land * R.nearLand;
        if (resale || (gone && near) || (BUILDER_WORD.test(s.buyer) && near)) {
          const sold = resale && resale.seller === s.buyer ? resale : null;
          best = sold
            ? { kind: "new_build", entity: s.buyer, exit: sold, lot: s }
            : { kind: "lot_buy", entity: s.buyer, exit: null, lot: s };
        }
      }
      if (builderEntity(s.seller) && s.price >= R.exitMin) {
        const bought = earlier.find((x) => x.buyer === s.seller);
        const big = land > 0 && s.price >= land * R.exitOverLand;
        if ((bought && s.price >= bought.price * 1.4) || (big && (BUILDER_WORD.test(s.seller) || bought || impr / Math.max(land, 1) > 0.8))) {
          best = { kind: "new_build", entity: s.seller, exit: s, lot: bought || null };
        }
      }
    }
    if (!best) continue;
    const address = clean(p.ADDR_FULL || list[0].address);
    const city = clean(p.CTYNAME);
    out.push({
      builderKey: slugKey(pin),
      pocketId: pocket.id || "",
      doc: {
        address: city ? `${address}, ${city}, WA` : address,
        pin, kind: best.kind, via: "county",
        exitPrice: best.exit?.price || null, exitDate: best.exit?.date || null,
        priorLotPrice: best.lot?.price || null, priorLotDate: best.lot?.date || null,
        lotSqft: num(p.LOTSQFT) || null, landValue: land || null,
        builder: best.entity, name: best.entity,
        // Who we reach: the builder's own number once builder-contacts.js has
        // it. Nothing here imports or texts.
        reach: "none",
        seenAt: new Date(now).toISOString(),
      },
    });
  }
  return out;
}

/** countyStreet(address) → "10217 NE 14TH" — the street a Zillow row and a county row share. */
export const countyStreet = (address = "") => {
  const st = up(String(address).split(",")[0]).replace(/[.#]/g, "")
    .replace(/\bSTREET\b/g, "ST").replace(/\bAVENUE\b/g, "AVE").replace(/\bPLACE\b/g, "PL").replace(/\bROAD\b/g, "RD").replace(/\bLANE\b/g, "LN").replace(/\bDRIVE\b/g, "DR").replace(/\bCOURT\b/g, "CT");
  const m = st.match(/^(\d+[A-Z]?)\s+([NSEW]{1,2}\s+)?(\d+(?:ST|ND|RD|TH)?|[A-Z]+)/);
  return m ? m[0] : st;
};
