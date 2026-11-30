// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// county-parcels.js — the lot finder's free parcel source (Matt, 2026-11-30:
// "RealEstateAPI is too expensive. It is at $1,500 a month. I need to find
// something else.").
//
// King County publishes everything the property-data API was selling us for
// a pocket: the parcel map (address, lot size, land value, present use), and
// the assessor's weekly files — Residential Building (year built), Real
// Property Sales (every recorded deed, buyer and seller by name) and Real
// Property Account (where the tax bill goes: the owner's mailing address).
// ghl-broker/county-parcels.js reads them; this file decides, per parcel,
// whether it's a pocket's teardown and who owns it.
//
// Checked against the property-data API's own Medina pull (2026-11-30): the
// county found 317 of its 321 owners plus about a hundred more, and the owner
// agreed on 296 of the 317 (about half the rest were the API's typos).
//
// Two rules the API got wrong, kept here:
//   - The ownership clock starts at the last real purchase. A quit claim into
//     their own trust or LLC isn't a sale, so it doesn't make a 30-year owner
//     look like a new one.
//   - Who to trace: the owner on the last deed, unless that's a trust or an
//     LLC the person deeded it into — then the person who signed it over (a
//     name traces for 1 credit and hits; an entity is 2 and often misses).
//
// Pure: no I/O. Rows come out in ownerFromProperty's shape (shared/lot-finder.js),
// so the trace, the import and the texts don't know which source found them.

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export const KC_PARCELS_URL = "https://gismaps.kingcounty.gov/arcgis/rest/services/Property/KingCo_PropertyInfo/MapServer/2/query";
export const KC_FILES_BASE = "https://aqua.kingcounty.gov/extranet/assessor/";
export const KC_FILES = Object.freeze({
  buildings: "Residential%20Building.zip",   // EXTR_ResBldg.csv
  sales: "Real%20Property%20Sales.zip",      // EXTR_RPSale.csv
  accounts: "Real%20Property%20Account.zip", // EXTR_RPAcct_NoName.csv (mailing address, no names)
});
export const PARCEL_SOURCES = ["county", "realestateapi"];

// Sale instruments (Lookup LUType 6) that move title without a purchase:
// none, quit claim, executor's, fiduciary, personal rep, other.
export const PAPER_INSTRUMENTS = new Set(["1", "15", "19", "20", "24", "26"]);
export const ENTITY_RX = /\b(LLC|L L C|INC|CORP|CORPORATION|CO|COMPANY|LP|LLP|LTD|TRUST|TRUSTS|TRUSTEE|TRUSTEES|TRS|TR|TTEE|ESTATE|LIVING|REVOCABLE|IRREVOCABLE|FAMILY|PROPERTIES|PROPERTY|HOLDINGS|INVESTMENT|INVESTMENTS|PARTNERS|PARTNERSHIP|FOUNDATION|VENTURES|GROUP|BANK|ASSOCIATES)\b/i;
// Not sellers: the city, the county, a school, a club, a church, an association.
export const PUBLIC_OWNER_RX = /\b(CITY OF|TOWN OF|COUNTY|STATE OF|UNITED STATES|SCHOOL|DISTRICT|CLUB|CHURCH|PARISH|DIOCESE|ASSOCIATION|ASSN|HOA|HOMEOWNERS|COMMUNITY COUNCIL|PORT OF|UNIVERSITY)\b/i;

/** kcPin(major, minor) → the ten-digit parcel number the map and the files share. */
export const kcPin = (major, minor) => `${String(major || "").trim().padStart(6, "0")}${String(minor || "").trim().padStart(4, "0")}`;

/** csvLine(line) → the fields of one quoted CSV line (the assessor's files quote every field). */
export function csvLine(line = "") {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur.trim()); cur = ""; } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** "02/22/2017" → epoch ms (0 when it isn't a date). */
export function kcDate(s = "") {
  const m = String(s).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])) : 0;
}

const titleCase = (s) => clean(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bMc([a-z])/g, (_, c) => `Mc${c.toUpperCase()}`)
  .replace(/\b(Llc|Lp|Llp|Inc)\b/g, (m) => (m === "Inc" ? "Inc" : m.toUpperCase()));
// "9020 NE 15TH ST" → "9020 NE 15th St"
export function kcStreet(s = "") {
  return titleCase(s).replace(/\b(Ne|Nw|Se|Sw|N|S|E|W)\b/g, (m) => m.toUpperCase()).replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, sfx) => `${n}${sfx.toLowerCase()}`);
}

export const isEntity = (name = "") => ENTITY_RX.test(String(name));
export const isPublicOwner = (name = "") => PUBLIC_OWNER_RX.test(String(name));

/**
 * kcName(raw) → { first, last, company, person }
 *
 * The deeds write people "LAST FIRST M+FIRST2" ("PARK ALBERT+ANGELA",
 * "HODGE ALLEN F+HODGE KRISTEN"): the first owner is the one we trace. A
 * trust or a company stays whole as the company.
 */
export function kcName(raw = "") {
  const s = clean(raw).replace(/\s*&\s*/g, "+");
  if (!s) return { first: "", last: "", company: "", person: false };
  if (isEntity(s) || isPublicOwner(s)) return { first: "", last: "", company: titleCase(s).slice(0, 80), person: false };
  const one = s.split("+")[0].trim();
  const parts = one.split(" ").filter(Boolean);
  if (parts.length < 2) return { first: "", last: "", company: titleCase(s).slice(0, 80), person: false };
  const last = titleCase(parts[0]);
  const first = titleCase(parts[1].replace(/[^A-Za-z'-]/g, ""));
  return first && last ? { first, last, company: "", person: true } : { first: "", last: "", company: titleCase(s).slice(0, 80), person: false };
}

/**
 * ownerOfRecord(sales) → { owner, traceName, via, boughtAt, boughtFor, lastDeedAt }
 *
 * `sales`: every deed on the parcel, { date, price, buyer, seller, instrument }.
 * The owner is the buyer on the newest deed. The clock starts at the newest
 * real purchase (not a quit claim or an executor's deed). The name to trace
 * is the owner's, or — when the owner is a trust or an LLC — the person who
 * deeded it in, or the person who bought it just before it went into one.
 */
export function ownerOfRecord(sales = []) {
  const list = (Array.isArray(sales) ? sales : []).filter((x) => x && clean(x.buyer) && kcDate(x.date))
    .sort((a, b) => kcDate(b.date) - kcDate(a.date));
  if (!list.length) return { owner: "", traceName: "", via: "no deed", boughtAt: 0, boughtFor: 0, lastDeedAt: 0 };
  const last = list[0];
  const paper = (x) => PAPER_INSTRUMENTS.has(String(x.instrument || "").trim());
  const buy = list.find((x) => num(x.price) > 0 && !paper(x)) || list.find((x) => !paper(x)) || null;
  let traceName = clean(last.buyer), via = "owner";
  if (isEntity(last.buyer)) {
    const signer = paper(last) && clean(last.seller) && !isEntity(last.seller) && !isPublicOwner(last.seller) ? clean(last.seller) : "";
    const before = list.find((x) => kcDate(x.date) <= kcDate(last.date) && x !== last && !isEntity(x.buyer));
    if (signer) { traceName = signer; via = "deeded into their trust"; }
    else if (before && buy && before === buy) { traceName = clean(before.buyer); via = "bought it before the trust"; }
    else via = "entity";
  }
  return { owner: clean(last.buyer), traceName, via, boughtAt: buy ? kcDate(buy.date) : 0, boughtFor: buy ? num(buy.price) : 0, lastDeedAt: kcDate(last.date) };
}

/** kcMail(account) → { street, city, state, zip } | null — where the tax bill goes. */
export function kcMail(acct = null) {
  if (!acct) return null;
  const street = clean(acct.line);
  const cs = clean(acct.cityState);
  const m = cs.match(/^(.*?)[\s,]+([A-Z]{2})$/i);
  const city = m ? m[1] : cs;
  const state = m ? m[2].toUpperCase() : "";
  if (!street || !city) return null;
  return { street: kcStreet(street).slice(0, 120), city: titleCase(city).slice(0, 60), state: state || "WA", zip: clean(acct.zip).slice(0, 5) };
}

const townKey = (s) => clean(s).toLowerCase().replace(/[^a-z]/g, "");

/**
 * countyOwner({ parcel, buildings, sales, account, pocket, now }) → { row, why }
 *
 * `parcel`: the map's attributes (PIN, ADDR_FULL, CTYNAME, POSTALCTYNAME, ZIP5,
 * LOTSQFT, APPRLNDVAL, PREUSE_DESC). `row` is the lot finder's owner row, or
 * null with `why` it isn't one: not a house, the lot's too small, built too
 * late, bought too recently, under the pocket's land value, outside its towns,
 * or owned by the city or a club.
 */
export function countyOwner({ parcel = {}, buildings = [], sales = [], account = null, pocket = {}, now = Date.now() } = {}) {
  const pin = String(parcel.PIN || "").trim();
  const street = kcStreet(parcel.ADDR_FULL);
  if (!pin || !street) return { row: null, why: "no address" };
  if (!/single family/i.test(String(parcel.PREUSE_DESC || ""))) return { row: null, why: "not a house" };
  const lot = num(parcel.LOTSQFT);
  if (lot < num(pocket.lotSqftMin)) return { row: null, why: "lot too small" };
  const land = num(parcel.APPRLNDVAL);
  if (num(pocket.landValueMin) > 0 && land < num(pocket.landValueMin)) return { row: null, why: "land value under the pocket's" };
  const towns = (pocket.towns || []).map(townKey).filter(Boolean);
  const town = clean(parcel.CTYNAME), postal = clean(parcel.POSTALCTYNAME);
  if (towns.length && !towns.includes(townKey(town)) && !towns.includes(townKey(postal))) return { row: null, why: "outside the pocket's towns" };
  const years = (buildings || []).map((b) => num(b.yearBuilt)).filter((y) => y > 1800);
  if (!years.length) return { row: null, why: "no house on file" };
  const built = Math.min(...years);
  if (built > num(pocket.yearBuiltMax || 9999)) return { row: null, why: "built too late" };
  const rec = ownerOfRecord(sales);
  const ownedYears = rec.boughtAt ? (now - rec.boughtAt) / (365.25 * 86400000) : 99;
  if (ownedYears < num(pocket.yearsOwnedMin)) return { row: null, why: "bought too recently" };
  if (isPublicOwner(rec.owner)) return { row: null, why: "a public or club owner" };
  const name = kcName(rec.traceName || rec.owner);
  const mail = kcMail(account);
  const sqft = Math.max(0, ...(buildings || []).map((b) => num(b.sqft)));
  return {
    why: "",
    row: {
      ownerKey: `kc:${pin}`, pocketId: pocket.id || "",
      doc: {
        house: { street: street.slice(0, 120), city: titleCase(postal || town).slice(0, 60), state: "WA", zip: clean(parcel.ZIP5).slice(0, 5) },
        mail,
        first: name.first, last: name.last, company: name.company,
        person: name.person,
        yearBuilt: built, lotSqft: Math.round(lot) || null, sqft: sqft || null,
        lastSaleDate: rec.boughtAt ? new Date(rec.boughtAt).toISOString().slice(0, 10) : null,
        lastSaleAmount: rec.boughtFor || null,
        landValue: land || null,
        ownerOfRecord: titleCase(rec.owner).slice(0, 80), traceVia: rec.via,
        town: titleCase(town).slice(0, 60),
        source: "king-county", pin,
      },
    },
  };
}

/** streetKey(street) → the key an owner already in the lot finder is matched on, whichever source found them. */
export const ownerStreetKey = (street = "") => clean(String(street).split(",")[0]).toLowerCase()
  .replace(/\b(northeast)\b/g, "ne").replace(/\b(northwest)\b/g, "nw").replace(/\b(southeast)\b/g, "se").replace(/\b(southwest)\b/g, "sw")
  .replace(/\bavenue\b/g, "ave").replace(/\bstreet\b/g, "st").replace(/\bplace\b/g, "pl").replace(/\broad\b/g, "rd").replace(/\bdrive\b/g, "dr").replace(/\blane\b/g, "ln").replace(/\bcourt\b/g, "ct")
  .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
