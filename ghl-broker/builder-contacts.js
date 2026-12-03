// builder-contacts.js — the builder's own number, not the agent's (Matt,
// 2026-11-23: "we want the builder who bought it, not the agent who helped
// them"). The method's P1 and P3, automated:
//
//   1. the listing names the builder → the WA contractor registry (L&I, free)
//      has the company's phone and its principal;
//   2. no name → the county's sale record names the entity that sold the new
//      build (or bought the lot): a real builder company is in the registry;
//      a one-off LLC ("8458 DEV LLC") isn't, so its mailing address goes to the
//      skip trace, which finds the person behind it (5 credits).
//
// Pure over `fetch`: every call is injectable, and nothing here writes.

import { phonesFromTrace, reachable, e164 } from "./shared/lot-finder.js";

const LNI_URL = "https://data.wa.gov/resource/m8qx-ubtq.json";
const KC_SALES_URL = "https://gismaps.kingcounty.gov/arcgis/rest/services/Property/KingCo_PropertyInfo/MapServer/3/query";
const TRACE_URL = "https://tracerfy.com/v1/api/trace/lookup/";
export const ENTITY_RX = /\b(?:LLC|L\.L\.C|INC|CORP|CO|LP|LLP|HOMES|HOME|BUILDERS?|CONSTRUCTION|CONSTR|DEVELOPMENT|DEVELOPMENTS|DEV|PROPERTIES|GROUP|PARTNERS|VENTURES|ENTERPRISES|TRUST)\b/i;

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const titleCase = (s) => clean(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bLlc\b/g, "LLC").replace(/\bInc\b/g, "Inc");
// The name the registry would know: no suffix, no punctuation.
export const registryName = (s) => clean(s).toUpperCase().replace(/[.,'"]/g, "").replace(/\b(?:LLC|L L C|INC|CORP|CO|LP|LLP)\b/g, "").replace(/\s+/g, " ").trim();
// The street as the county writes it: "8458 NE 9th Street" → "8458 NE 9TH".
export const countyStreetPrefix = (address = "") => {
  const st = clean(String(address).split(",")[0]).toUpperCase().replace(/[.#]/g, "");
  const m = st.match(/^(\d+[A-Z]?)\s+([A-Z]{1,2}\s+)?(\d+(?:ST|ND|RD|TH)?|[A-Z]+)/);
  return m ? m[0] : st;
};
const isEntity = (s) => ENTITY_RX.test(clean(s));
// The registry writes a principal "LAST, FIRST MIDDLE"; a text greets them by
// first name, so it is kept "FIRST MIDDLE LAST" (2026-11-29: the first builder
// texts opened "Hey Lastname,,").
export const principalName = (s) => { const t = clean(s); const i = t.indexOf(","); return i < 0 ? t : clean(`${t.slice(i + 1)} ${t.slice(0, i)}`); };

/** lniLookup(name, fetchFn) → { entity, phone, principal, city } | null — the registry's best row for a company name. */
export async function lniLookup(name, fetchFn = fetch) {
  const want = registryName(name);
  if (want.length < 4) return null;
  const where = `upper(businessname) like '%${want.replace(/'/g, "''")}%'`;
  const r = await fetchFn(`${LNI_URL}?$where=${encodeURIComponent(where)}&$limit=10`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) return null;
  const rows = await r.json().catch(() => []);
  const scored = (Array.isArray(rows) ? rows : [])
    .filter((x) => e164(x.phonenumber))
    .map((x) => ({ x, score: (/active/i.test(String(x.contractorlicensestatus || x.statuscode || "")) ? 2 : 0) + (registryName(x.businessname) === want ? 1 : 0) }))
    .sort((a, b) => b.score - a.score);
  const best = scored[0]?.x;
  if (!best) return null;
  return { entity: titleCase(best.businessname), phone: e164(best.phonenumber), principal: titleCase(principalName(best.primaryprincipalname)), city: titleCase(best.city), source: "lni" };
}

/**
 * countyEntities(address, fetchFn) → [{ name, mail, role: "seller" | "buyer", price, date }]
 * The entities on the house's sales in the county's last-3-years layer:
 * the one that sold the new build, the one that bought the lot.
 */
export async function countyEntities(address, fetchFn = fetch) {
  const prefix = countyStreetPrefix(address);
  if (!/^\d/.test(prefix)) return [];
  const where = `upper(address) LIKE '${prefix.replace(/'/g, "''")}%'`;
  const url = `${KC_SALES_URL}?where=${encodeURIComponent(where)}&outFields=address,SaleDate,SalePrice,Sellername,selleradd1,selleradd2,buyername,buyeradd1,buyeradd2&returnGeometry=false&f=json`;
  const r = await fetchFn(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) return [];
  const j = await r.json().catch(() => ({}));
  const out = [];
  for (const f of j.features || []) {
    const a = f.attributes || {};
    const date = a.SaleDate ? new Date(Number(a.SaleDate)).toISOString().slice(0, 10) : "";
    if (isEntity(a.Sellername)) out.push({ name: clean(a.Sellername), mail: clean(`${a.selleradd1 || ""} ${a.selleradd2 || ""}`), role: "seller", price: Number(a.SalePrice) || 0, date });
    if (isEntity(a.buyername)) out.push({ name: clean(a.buyername), mail: clean(`${a.buyeradd1 || ""} ${a.buyeradd2 || ""}`), role: "buyer", price: Number(a.SalePrice) || 0, date });
  }
  // The seller of the biggest sale first: that's the builder's exit.
  return out.sort((a, b) => (b.role === "seller") - (a.role === "seller") || b.price - a.price);
}

/* ---------- the permit's contractor (MyBuildingPermit; 2026-12-03) ---------- */

// The towns on MyBuildingPermit, by the number its search takes. Kirkland is
// listed but answered no permits for its new builds on 2026-12-03; Seattle,
// Medina, Clyde Hill, Hunts Point and Yarrow Point run their own portals.
export const PERMIT_TOWNS = Object.freeze({
  BELLEVUE: 1, BOTHELL: 2, ISSAQUAH: 3, KENMORE: 4, KIRKLAND: 5, "MERCER ISLAND": 6,
  SAMMAMISH: 7, SNOQUALMIE: 9, BURIEN: 11, "KING COUNTY": 20, AUBURN: 24, "FEDERAL WAY": 25,
});
const PERMIT_URL = "https://permitsearch.mybuildingpermit.com/PermitDetails/";
const KC_PARCELS_URL = "https://gismaps.kingcounty.gov/arcgis/rest/services/Property/KingCo_PropertyInfo/MapServer/2/query";
// The house permit, not the trades on it: Bellevue's BF/BK/TJ/UA/EA are
// electrical, mechanical and utility; Mercer Island writes the kind out.
const TRADE_TYPE = /^(BF|BK|TJ|UA|EA|BE|BM|BP|BW|BG|BD|FJ|TG)$|ELECTRIC|PLUMB|MECHAN|FIRE|SEWER|RIGHT ?OF ?WAY|TREE|STORM|WATER|ADU|APPEAL|PRE APP|CRITICAL|FUEL|DEMO|SIGN/i;
const NEW_HOUSE = /\b(new\s+(single[- ]?family|sfr|residence|home|house|construction)|rebuild|nsfr|build\s+(a\s+)?new|new\s+\d[\d,]*\s*(sq|sf))/i;
const TRADE_NAME = /electric|plumb|heat(ing)?\b|htg|a\/c|hvac|aire?\b|mechanical|sprinkler|fire|roof|solar|insulation|glass|garage door|gutter|paving|excavat|excvtng|trucking|environmental|abatement|demolition|septic|elevator|alarm|low voltage|energy|irrigation|landscap|sewer|drain|gas\b|comfort|cooling/i;

/** newHousePermit(permits) → the newest permit that builds the house, or null. Pure. */
// Bellevue's two-letter types: only the building permits (BS single-family,
// BB/BR/BN building) build a house; UC, DC, FR, BL… are utility, demolition,
// fire and the like, and name a trade as their contractor (2026-12-03).
const BUILDING_CODE = /^(BS|BB|BR|BN)$/;
export function newHousePermit(permits = []) {
  return (Array.isArray(permits) ? permits : []).find((p) => NEW_HOUSE.test(String(p?.PermitDescription || ""))
    && !TRADE_TYPE.test(String(p?.PermitType || ""))
    && (!/^[A-Z]{2}$/.test(String(p?.PermitType || "")) || BUILDING_CODE.test(String(p.PermitType)))
    && !/\b(adu|addition|remodel|alteration|solar)\b/i.test(String(p?.PermitDescription || "").replace(/rebuild/ig, ""))) || null;
}

/**
 * generalContractor(people) → { company, person, license } | null. Pure.
 * The builder among a permit's people: a contractor that isn't a trade.
 * Bellevue writes "MN CUSTOM HOMES LLC - MCFADDEN SHAUN GORDON"; the part
 * after the dash is the person.
 */
export function generalContractor(people = []) {
  const list = (Array.isArray(people) ? people : []).filter((p) => /contractor/i.test(String(p?.Type || "")) && clean(p?.Name));
  const applicant = clean((people || []).find((p) => /applicant/i.test(String(p?.Type || "")))?.Name).toUpperCase();
  const split = (p) => { const [company, ...rest] = clean(p.Name).split(/\s+-\s+/); return { company: clean(company), person: clean(rest.join(" ")), license: clean(p.ContractorLicNum) }; };
  const gcs = list.map(split).filter((x) => !TRADE_NAME.test(x.company));
  if (!gcs.length) return null;
  const word = (s) => registryName(s).split(" ")[0] || "";
  return gcs.find((x) => word(x.company).length >= 3 && applicant.includes(word(x.company))) || gcs[0];
}

/** parcelOf(address, fetchFn) → { pin, town } | null — the county parcel at a street address, and its town. */
export async function parcelOf(address, fetchFn = fetch) {
  const prefix = countyStreetPrefix(address);
  if (!/^\d/.test(prefix)) return null;
  const where = `upper(ADDR_FULL) LIKE '${prefix.replace(/'/g, "''")}%'`;
  const r = await fetchFn(`${KC_PARCELS_URL}?where=${encodeURIComponent(where)}&outFields=PIN,ADDR_FULL,CTYNAME&returnGeometry=false&f=json`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) return null;
  const rows = ((await r.json().catch(() => ({}))).features || []).map((f) => f.attributes || {});
  if (!rows.length) return null;
  // The same number on the same street can sit in two towns: the address's town decides.
  const town = (x) => clean(x.CTYNAME).toUpperCase() || "KING COUNTY";
  const said = String(address).toUpperCase();
  const pick = rows.length === 1 ? rows[0] : rows.find((x) => said.includes(town(x))) || null;
  return pick?.PIN ? { pin: String(pick.PIN), town: town(pick) } : null;
}

/** lniByLicense(license, fetchFn) → the registry row for a WA contractor license, as lniLookup returns it, or null. */
export async function lniByLicense(license, fetchFn = fetch) {
  const lic = clean(license).toUpperCase();
  if (!/^[A-Z0-9*]{6,14}$/.test(lic)) return null;   // "OL:AM_…" is a city business license, not L&I's
  const r = await fetchFn(`${LNI_URL}?$where=${encodeURIComponent(`contractorlicensenumber='${lic.replace(/'/g, "''")}'`)}&$limit=5`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) return null;
  const best = (await r.json().catch(() => [])).find?.((x) => e164(x.phonenumber));
  return best ? { entity: titleCase(best.businessname), phone: e164(best.phonenumber), principal: titleCase(principalName(best.primaryprincipalname)), city: titleCase(best.city), source: "permit" } : null;
}

/**
 * permitContractor({ address, fetchFn }) → { entity, phone, principal, source: "permit", permit, town } | null
 *
 * The builder on the house's building permit: the parcel, its town's permits
 * on MyBuildingPermit, the newest one that builds a house, its general
 * contractor, then that contractor's phone in the L&I registry (by license,
 * else by name). Free. A town not on the portal is null.
 */
export async function permitContractor({ address, fetchFn = fetch } = {}) {
  const parcel = await parcelOf(address, fetchFn).catch(() => null);
  const jur = parcel && PERMIT_TOWNS[parcel.town];
  if (!jur) return null;
  const get = async (path) => { const r = await fetchFn(`${PERMIT_URL}${path}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20000) }); return r.ok ? r.json().catch(() => []) : []; };
  const permit = newHousePermit(await get(`PermitsForParcelData/${jur}/${parcel.pin}`));
  if (!permit) return null;
  const gc = generalContractor(await get(`PeopleData/${encodeURIComponent(permit.PermitNumber)}/${jur}`));
  if (!gc) return null;
  // The registry spells initials apart: "RKK CONSTRUCTION" is "R K K CONSTRUCTION".
  const spaced = registryName(gc.company).replace(/^([A-Z]{2,4})\b/, (w) => w.split("").join(" "));
  const hit = (await lniByLicense(gc.license, fetchFn).catch(() => null)) || (await lniLookup(gc.company, fetchFn).catch(() => null))
    || (spaced !== registryName(gc.company) ? await lniLookup(spaced, fetchFn).catch(() => null) : null);
  const base = { permit: clean(permit.PermitNumber), town: titleCase(parcel.town) };
  if (hit) return { ...hit, principal: hit.principal || titleCase(principalName(gc.person)), source: "permit", ...base };
  return { entity: titleCase(gc.company), phone: "", principal: titleCase(principalName(gc.person)), source: "permit", ...base };
}

/** traceEntity({ name, mail }, apiKey, fetchFn) → { entity, phone, principal } | null — the person behind a one-off LLC, by its mailing address. */
export async function traceEntity({ name, mail }, apiKey, fetchFn = fetch) {
  const m = clean(mail).match(/^(.+?)\s+([A-Z][A-Za-z .]+?)\s+([A-Z]{2})\s+(\d{5})/);
  if (!m || !apiKey) return null;
  const body = { address: m[1], city: m[2], state: m[3], zip: m[4], find_owner: true };
  const r = await fetchFn(TRACE_URL, { method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json", "User-Agent": "shep-flips-lot-finder" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  if (!r.ok) return null;
  const j = await r.json().catch(() => ({}));
  const result = Array.isArray(j) ? j[0] || {} : j || {};
  const phone = reachable(phonesFromTrace(result))[0]?.number || "";
  if (!phone) return { entity: titleCase(name), phone: "", principal: "", source: "trace", credits: Number(result.credits_deducted) || 0 };
  const p = (result.persons || []).find((x) => (x.phones || []).some((ph) => e164(ph?.number) === phone)) || result.persons?.[0] || {};
  return { entity: titleCase(name), phone, principal: titleCase(`${p.first_name || ""} ${p.last_name || ""}`), source: "trace", credits: Number(result.credits_deducted) || 0 };
}

/**
 * resolveBuilderContact({ address, builderName, traceKey, allowTrace, fetchFn }) →
 *   { entity, phone, principal, source, exit? } | null
 *
 * By name first (free), then by the county's entity (free when the registry
 * knows it), then the general contractor on the house's building permit
 * (free; `usePermits`), then the skip trace on the entity's mailing address
 * when `allowTrace` (money). `exit` is the county's own record of the builder's
 * sale when it has one: the real exit, not a homeowner's later resale.
 */
export async function resolveBuilderContact({ address, builderName = "", traceKey = "", allowTrace = false, usePermits = true, fetchFn = fetch } = {}) {
  let out = null;
  if (builderName) out = await lniLookup(builderName, fetchFn).catch(() => null);
  const entities = await countyEntities(address, fetchFn).catch(() => []);
  const exit = entities.find((e) => e.role === "seller" && e.price > 0) || null;
  if (!out) {
    for (const e of entities) {
      out = await lniLookup(e.name, fetchFn).catch(() => null);
      if (out) break;
    }
  }
  // The building permit's general contractor (free), before any money.
  let permit = null;
  if (!out && usePermits) {
    permit = await permitContractor({ address, fetchFn }).catch(() => null);
    if (permit?.phone) out = permit;
  }
  if (!out && allowTrace && entities.length) {
    const e = entities.find((x) => x.mail) || null;
    if (e) out = await traceEntity(e, traceKey, fetchFn).catch(() => null);
  }
  if (!out?.phone && permit) out = { ...permit, ...(out?.credits ? { credits: out.credits } : {}) };
  if (!out && entities.length) out = { entity: titleCase(entities[0].name), phone: "", principal: "", source: "county", mail: entities[0].mail };
  if (!out) return null;
  return { ...out, ...(exit ? { exit: { price: exit.price, date: exit.date } } : {}) };
}
