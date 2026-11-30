// county-parcels.js — read King County's free parcel data for the lot finder
// (shared/county-parcels.js says why and what counts).
//
// One run reads, for every pocket that's due:
//   1. the parcel map, inside the pocket's circle (paged, 1,000 at a time);
//   2. the assessor's three weekly files — year built, every deed, the
//      mailing address — once each for all the pockets together.
//
// The files are big (the deeds are 150 MB zipped, 650 MB of text), and the
// broker is one small instance that also takes the GHL webhooks (a memory
// spike knocked it over on 2026-11-09). So nothing is held whole: each file
// is unzipped as it downloads and read a line at a time, and only the lines
// for a pocket's parcels are kept. The rest go by.
//
// A pocket whose center isn't in King County (Woodway is Snohomish) is
// skipped with a reason, not pulled: the circle would only find its King
// neighbours.

import { Readable, Transform, PassThrough, pipeline } from "node:stream";
import zlib from "node:zlib";
import readline from "node:readline";
import { KC_PARCELS_URL, KC_FILES_BASE, KC_FILES, kcPin, csvLine, countyOwner } from "./shared/county-parcels.js";

const PAGE = 1000;
const MAX_PAGES = 20;                      // 20,000 parcels: more than any 1-mile circle
const CENTER_MILES = 0.05;                 // about 260 ft: is the center itself in King County?
const FILE_TIMEOUT_MS = 15 * 60000;
const PARCEL_FIELDS = "PIN,ADDR_FULL,ZIP5,CTYNAME,POSTALCTYNAME,LOTSQFT,APPRLNDVAL,PREUSE_DESC";

async function parcelQuery({ lat, lng, miles, offset = 0, count = PAGE, fetchFn }) {
  const body = new URLSearchParams({
    f: "json", where: "1=1", outFields: PARCEL_FIELDS, returnGeometry: "false",
    geometry: JSON.stringify({ x: lng, y: lat, spatialReference: { wkid: 4326 } }), geometryType: "esriGeometryPoint", inSR: "4326",
    spatialRel: "esriSpatialRelIntersects", distance: String(miles), units: "esriSRUnit_StatuteMile",
    orderByFields: "OBJECTID", resultOffset: String(offset), resultRecordCount: String(count),
  });
  const r = await fetchFn(KC_PARCELS_URL, { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`county parcel map failed (${r.status})`);
  const j = await r.json();
  if (j?.error) throw new Error(`county parcel map: ${String(j.error.message || "error").slice(0, 80)}`);
  return { rows: (j?.features || []).map((f) => f.attributes || {}), more: Boolean(j?.exceededTransferLimit) };
}

/**
 * kingParcelsInCircle({ lat, lng, miles, fetchFn }) → { inKing, parcels }
 * Every parcel inside the circle, deduped by PIN. `inKing` false: the center
 * isn't in King County, and nothing was pulled.
 */
export async function kingParcelsInCircle({ lat, lng, miles = 1, fetchFn = fetch }) {
  const center = await parcelQuery({ lat, lng, miles: CENTER_MILES, count: 1, fetchFn });
  if (!center.rows.length) return { inKing: false, parcels: [] };
  const byPin = new Map();
  for (let page = 0; page < MAX_PAGES; page++) {
    const { rows, more } = await parcelQuery({ lat, lng, miles, offset: page * PAGE, fetchFn });
    for (const p of rows) if (p.PIN && !byPin.has(String(p.PIN))) byPin.set(String(p.PIN), p);
    if (!more && rows.length < PAGE) break;
  }
  return { inKing: true, parcels: [...byPin.values()] };
}

/** A Transform that drops a zip's local header and passes the one entry's deflated bytes. */
function zipEntry() {
  let head = Buffer.alloc(0);
  let left = null;
  return new Transform({
    transform(chunk, _enc, cb) {
      if (left === null) {
        head = Buffer.concat([head, chunk]);
        if (head.length < 30) return cb();
        if (head.readUInt32LE(0) !== 0x04034b50) return cb(new Error("county file isn't a zip"));
        if (head.readUInt16LE(8) !== 8) return cb(new Error("county file isn't deflated"));
        const skip = 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
        if (head.length < skip) return cb();
        const sized = (head.readUInt16LE(6) & 8) === 0;
        left = sized ? head.readUInt32LE(18) : Infinity;
        chunk = head.subarray(skip);
        head = null;
      }
      if (left <= 0) return cb();
      const part = chunk.length > left ? chunk.subarray(0, left) : chunk;
      left -= part.length;
      cb(null, part);
    },
  });
}

/**
 * scanZipCsv({ url, fetchFn, keep, onRow }) → { lines, kept }
 *
 * Streams a one-file zip of a quoted CSV. `keep(raw)` sees each raw line and
 * says whether to parse it (cheap: the parcel number is near the front);
 * `onRow(record)` gets the kept ones as { column: value }.
 */
export async function scanZipCsv({ url, fetchFn = fetch, keep = () => true, onRow }) {
  const r = await fetchFn(url, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS) });
  if (!r.ok || !r.body) throw new Error(`county file failed (${r.status})`);
  const src = typeof r.body.getReader === "function" ? Readable.fromWeb(r.body) : Readable.from(r.body);
  const text = new PassThrough();
  let failed = null;
  pipeline(src, zipEntry(), zlib.createInflateRaw(), text, (e) => { if (e) { failed = e; text.destroy(e); } });
  const rl = readline.createInterface({ input: text, crlfDelay: Infinity });
  let head = null, lines = 0, kept = 0;
  try {
    for await (const line of rl) {
      if (!head) { head = csvLine(line.replace(/^﻿/, "")); continue; }
      lines++;
      if (!keep(line)) continue;
      const f = csvLine(line);
      const rec = {};
      for (let i = 0; i < head.length; i++) rec[head[i]] = f[i] ?? "";
      kept++;
      onRow(rec);
    }
  } finally {
    rl.close();
    src.destroy();
  }
  if (failed && failed.code !== "ERR_STREAM_PREMATURE_CLOSE") throw failed;
  return { lines, kept };
}

// The parcel number's two halves sit in the first few quoted fields; pull
// them without parsing the whole line. `at` is the Major column's index.
const pinNear = (line, at) => {
  const f = line.split('","', at + 3);
  const major = String(f[at] || "").replace(/^"/, "");
  const minor = String(f[at + 1] || "").replace(/"$/, "");
  return kcPin(major, minor);
};

/**
 * pullCountyPockets({ pockets, fetchFn, now, deps }) → { lines, rows }
 *
 * `lines`: one per pocket { id, inKing, parcels, owners, why } — counts only.
 * `rows`: the owner rows (shared/county-parcels.js countyOwner), each parcel
 * in the first pocket that holds it.
 */
export async function pullCountyPockets({ pockets = [], fetchFn = fetch, now = Date.now(), deps = {} }) {
  const circle = deps.kingParcelsInCircle || kingParcelsInCircle;
  const scan = deps.scanZipCsv || scanZipCsv;
  const lines = [];
  const byPin = new Map();     // pin → { parcel, pocketId, buildings, sales, account }
  for (const p of pockets) {
    const line = { id: p.id, inKing: true, parcels: 0, owners: 0, why: {} };
    lines.push(line);
    const { inKing, parcels } = await circle({ lat: p.lat, lng: p.lng, miles: p.radiusMiles, fetchFn });
    line.inKing = inKing;
    line.parcels = parcels.length;
    if (!inKing) continue;
    for (const parcel of parcels) {
      const pin = String(parcel.PIN);
      if (byPin.has(pin)) continue;
      // Cheap cuts before the files: only houses on lots big enough.
      if (!/single family/i.test(String(parcel.PREUSE_DESC || ""))) continue;
      if (Number(parcel.LOTSQFT) < Number(p.lotSqftMin || 0)) continue;
      byPin.set(pin, { parcel, pocketId: p.id, buildings: [], sales: [], account: null });
    }
  }
  if (!byPin.size) return { lines, rows: [] };

  const url = (k) => `${KC_FILES_BASE}${KC_FILES[k]}`;
  // EXTR_ResBldg: Major is column 0. EXTR_RPSale and EXTR_RPAcct_NoName: column 1.
  await scan({ url: url("buildings"), fetchFn, keep: (l) => byPin.has(pinNear(l, 0)),
    onRow: (r) => byPin.get(kcPin(r.Major, r.Minor))?.buildings.push({ yearBuilt: Number(r.YrBuilt) || 0, sqft: Number(r.SqFtTotLiving) || 0 }) });
  await scan({ url: url("accounts"), fetchFn, keep: (l) => byPin.has(pinNear(l, 1)),
    onRow: (r) => { const h = byPin.get(kcPin(r.Major, r.Minor)); if (h) h.account = { line: r.AddrLine, cityState: r.CityState, zip: r.ZipCode }; } });
  await scan({ url: url("sales"), fetchFn, keep: (l) => byPin.has(pinNear(l, 1)),
    onRow: (r) => byPin.get(kcPin(r.Major, r.Minor))?.sales.push({ date: r.DocumentDate, price: Number(r.SalePrice) || 0, buyer: r.BuyerName, seller: r.SellerName, instrument: r.SaleInstrument }) });

  const pocketOf = new Map(pockets.map((p) => [p.id, p]));
  const rows = [];
  for (const h of byPin.values()) {
    const line = lines.find((l) => l.id === h.pocketId);
    const { row, why } = countyOwner({ parcel: h.parcel, buildings: h.buildings, sales: h.sales, account: h.account, pocket: pocketOf.get(h.pocketId), now });
    if (row) { rows.push(row); line.owners++; } else line.why[why] = (line.why[why] || 0) + 1;
  }
  return { lines, rows };
}
