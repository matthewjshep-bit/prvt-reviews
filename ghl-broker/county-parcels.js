// county-parcels.js — read King County's free parcel data for the lot finder
// (shared/county-parcels.js says why and what counts).
//
// One run reads, for every pocket that's due:
//   1. the parcel map, inside the pocket's circle (its parcel IDs, then the
//      parcels by ID, 500 at a time);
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
import https from "node:https";
import { spawn } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { KC_PARCELS_URL, KC_FILES_BASE, KC_FILES, kcPin, csvLine, countyOwner } from "./shared/county-parcels.js";

const ID_BATCH = 500;                      // parcels read by ID a request
const MAX_BATCHES = 40;                    // 20,000 parcels: more than any 1-mile circle
const CENTER_MILES = 0.05;                 // about 260 ft: is the center itself in King County?
const FILE_TIMEOUT_MS = 15 * 60000;
const PARCEL_FIELDS = "PIN,ADDR_FULL,ZIP5,CTYNAME,POSTALCTYNAME,LOTSQFT,APPRLNDVAL,PREUSE_DESC";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The map's own paging isn't reliable on a circle (2026-11-30: a page of
// 1,000 came back with 914 while more were left; one record came back as
// none, so whole pockets read as "outside King County"). So the circle is
// asked for its parcel IDs, then the parcels are read by ID in batches,
// and every batch must come back whole.
async function mapQuery(params, fetchFn) {
  const body = new URLSearchParams({ f: "json", returnGeometry: "false", ...params });
  const r = await fetchFn(KC_PARCELS_URL, { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`county parcel map failed (${r.status})`);
  const j = await r.json();
  if (j?.error) throw new Error(`county parcel map: ${String(j.error.message || "error").slice(0, 80)}`);
  return j || {};
}
const circleOf = (lat, lng, miles) => ({
  where: "1=1", geometry: JSON.stringify({ x: lng, y: lat, spatialReference: { wkid: 4326 } }), geometryType: "esriGeometryPoint", inSR: "4326",
  spatialRel: "esriSpatialRelIntersects", distance: String(miles), units: "esriSRUnit_StatuteMile",
});

// An empty or short answer is asked again before it's believed.
const TRIES = 4;
async function untilGood(ask, good, pauseMs) {
  let last;
  for (let i = 0; i < TRIES; i++) {
    last = await ask();
    if (good(last)) return { ok: true, value: last };
    if (i < TRIES - 1) await sleep(pauseMs * (i + 1));
  }
  return { ok: false, value: last };
}

/**
 * kingParcelsInCircle({ lat, lng, miles, fetchFn, pauseMs }) → { inKing, parcels }
 * Every parcel inside the circle, deduped by PIN. `inKing` false: no parcel
 * at the center, asked several times (the center isn't in King County), and
 * nothing was pulled. A batch that keeps coming back short is an error, never
 * a smaller pocket.
 */
export async function kingParcelsInCircle({ lat, lng, miles = 1, fetchFn = fetch, pauseMs = 2000 }) {
  const center = await untilGood(async () => Number((await mapQuery({ ...circleOf(lat, lng, CENTER_MILES), returnCountOnly: "true" }, fetchFn)).count) || 0, (n) => n > 0, pauseMs);
  if (!center.ok) return { inKing: false, parcels: [] };
  const idsOf = async () => [...new Set((await mapQuery({ ...circleOf(lat, lng, miles), returnIdsOnly: "true" }, fetchFn)).objectIds || [])];
  const ids = await untilGood(idsOf, (x) => x.length > 0, pauseMs);
  if (!ids.ok) throw new Error("county parcel map came back short: no parcels listed around a center that has one");
  const all = ids.value.slice(0, ID_BATCH * MAX_BATCHES).sort((a, b) => a - b);
  const byPin = new Map();
  for (let i = 0; i < all.length; i += ID_BATCH) {
    const want = all.slice(i, i + ID_BATCH);
    const got = await untilGood(async () => (await mapQuery({ objectIds: want.join(","), outFields: PARCEL_FIELDS }, fetchFn)).features || [], (x) => x.length >= want.length, pauseMs);
    if (!got.ok) throw new Error(`county parcel map came back short (${got.value.length} of ${want.length} parcels)`);
    for (const f of got.value) { const p = f.attributes || {}; if (p.PIN && !byPin.has(String(p.PIN))) byPin.set(String(p.PIN), p); }
    if (pauseMs) await sleep(Math.min(pauseMs, 300));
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
/**
 * httpsOpen(url) → a Readable of the response body. Node's own https, not
 * fetch: it reads only as fast as we parse (2026-11-30, the 150 MB deeds file:
 * fetch peaked at 121 MB of memory, https at 82 MB).
 */
export function httpsOpen(url, { redirects = 2 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "lot-finder" }, timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(httpsOpen(new URL(res.headers.location, url).toString(), { redirects: redirects - 1 }));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`county file failed (${res.statusCode})`)); }
      res.setTimeout(FILE_TIMEOUT_MS, () => res.destroy(new Error("county file stalled")));
      resolve(res);
    });
    req.on("timeout", () => req.destroy(new Error("county file didn't answer")));
    req.on("error", reject);
  });
}

async function fetchOpen(url, fetchFn) {
  const r = await fetchFn(url, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS) });
  if (!r.ok || !r.body) throw new Error(`county file failed (${r.status})`);
  return typeof r.body.getReader === "function" ? Readable.fromWeb(r.body) : Readable.from(r.body);
}

export async function scanZipCsv({ url, fetchFn = null, keep = () => true, onRow }) {
  const src = fetchFn ? await fetchOpen(url, fetchFn) : await httpsOpen(url);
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
export async function pullCountyPockets({ pockets = [], fetchFn = null, now = Date.now(), deps = {} }) {
  const circle = deps.kingParcelsInCircle || kingParcelsInCircle;
  const scan = deps.scanZipCsv || scanZipCsv;
  const lines = [];
  const byPin = new Map();     // pin → { parcel, pocketId, buildings, sales, account }
  for (const p of pockets) {
    const line = { id: p.id, inKing: true, parcels: 0, owners: 0, why: {} };
    lines.push(line);
    const { inKing, parcels } = await circle({ lat: p.lat, lng: p.lng, miles: p.radiusMiles, fetchFn: fetchFn || fetch });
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

/* ---------- in its own process ---------- */

export const WORKER_PATH = fileURLToPath(new URL("./county-parcels-worker.mjs", import.meta.url));
const WORKER_HEAP_MB = 192;
const WORKER_TIMEOUT_MS = 25 * 60000;

/**
 * pullCountyPocketsIsolated({ pockets, now, workerPath, heapMb, timeoutMs }) → { lines, rows }
 *
 * pullCountyPockets in a child process with its own capped heap, at the
 * lowest CPU priority (2026-11-30: the first dry run on the live broker was
 * followed by 90 seconds of 502s — inside the broker, the read added ~140 MB
 * and held the CPU for most of a minute).
 * If the read runs out of room, stalls or throws, the child dies and this
 * rejects; the broker, and the webhooks it takes, keep going. Its memory goes
 * back when it exits.
 */
export function pullCountyPocketsIsolated({ pockets = [], now = Date.now(), workerPath = WORKER_PATH, heapMb = WORKER_HEAP_MB, timeoutMs = WORKER_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, workerPath], { stdio: ["pipe", "pipe", "pipe"] });
    // Parsing 930 MB of text keeps a CPU busy for most of a minute; at the
    // lowest priority the broker's own requests and health check go first.
    try { os.setPriority(child.pid, 19); } catch { /* not allowed here: it still runs apart */ }
    const out = [], err = [];
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const timer = setTimeout(() => { child.kill("SIGKILL"); done(reject, new Error("county read took too long and was stopped")); }, timeoutMs);
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => { err.push(c); if (err.length > 50) err.shift(); });
    child.on("error", (e) => done(reject, e));
    child.on("close", (code, signal) => {
      if (code !== 0) {
        const tail = Buffer.concat(err).toString().trim().split("\n").filter(Boolean).pop() || "";
        return done(reject, new Error(`county read stopped (${signal || `exit ${code}`})${tail ? `: ${tail.slice(0, 160)}` : ""}`));
      }
      try { done(resolve, JSON.parse(Buffer.concat(out).toString())); } catch { done(reject, new Error("county read gave back something unreadable")); }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ pockets, now }));
  });
}
