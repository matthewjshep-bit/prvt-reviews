// county-builders.js — the builders who bought in a pocket, off King County's
// last-3-years sales layer (shared/county-builders.js has the rules). Free,
// read-only, a few hundred sales a pocket: small enough to read in the broker.
// Discovery only: the rows go to `lot_builders`, and the contact chain
// (builder-contacts.js) finds each builder's own number like any other row.

import { countyBuilderRows } from "./shared/county-builders.js";

const SALES_URL = "https://gismaps.kingcounty.gov/arcgis/rest/services/Property/KingCo_PropertyInfo/MapServer/3/query";
const PARCELS_URL = "https://gismaps.kingcounty.gov/arcgis/rest/services/Property/KingCo_PropertyInfo/MapServer/2/query";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function query(url, params, fetchFn, tries = 4) {
  const body = new URLSearchParams({ f: "json", ...params });
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchFn(url, { method: "POST", body, signal: AbortSignal.timeout(60000) });
      const j = await r.json();
      if (j?.error) throw new Error(`county map: ${String(j.error.message || "error").slice(0, 120)}`);
      return j;
    } catch (e) { last = e; if (i < tries - 1) await sleep(1500 * (i + 1)); }
  }
  throw last || new Error("county map: no answer");
}

/**
 * scanPocketCounty({ pocket, now, fetchFn }) → { rows, sales, parcels }
 *
 * Every recorded sale in the pocket's circle (the layer keeps three years),
 * read by object ID 500 at a time (the map's own paging came back short on
 * 2026-11-30), joined to the parcel's lot, land and improvement values, then
 * the rules. A pocket outside King County reads no sales and finds nobody.
 */
export async function scanPocketCounty({ pocket, now = Date.now(), fetchFn = fetch } = {}) {
  const circle = {
    geometry: JSON.stringify({ x: pocket.lng, y: pocket.lat, spatialReference: { wkid: 4326 } }),
    geometryType: "esriGeometryPoint", inSR: "4326", spatialRel: "esriSpatialRelIntersects",
    distance: String((Number(pocket.radiusMiles) || 1) * 1609.344), units: "esriSRUnit_Meter",
  };
  const ids = (await query(SALES_URL, { ...circle, where: "1=1", returnIdsOnly: "true" }, fetchFn)).objectIds || [];
  const sales = [];
  for (let i = 0; i < ids.length; i += 500) {
    const j = await query(SALES_URL, { objectIds: ids.slice(i, i + 500).join(","), outFields: "PIN,address,SaleDate,SalePrice,Sellername,buyername", returnGeometry: "false" }, fetchFn);
    for (const f of j.features || []) sales.push(f.attributes || {});
  }
  const pins = [...new Set(sales.map((s) => String(s.PIN || "")).filter(Boolean))];
  const parcels = new Map();
  for (let i = 0; i < pins.length; i += 200) {
    const where = `PIN IN (${pins.slice(i, i + 200).map((x) => `'${x.replace(/'/g, "")}'`).join(",")})`;
    const j = await query(PARCELS_URL, { where, outFields: "PIN,ADDR_FULL,CTYNAME,LOTSQFT,APPRLNDVAL,APPR_IMPR", returnGeometry: "false" }, fetchFn);
    for (const f of j.features || []) parcels.set(String(f.attributes?.PIN), f.attributes);
  }
  return { rows: countyBuilderRows({ sales, parcels, pocket, now }), sales: sales.length, parcels: parcels.size };
}
