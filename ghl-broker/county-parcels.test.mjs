// county-parcels.test.mjs — reading King County's free parcel data: a zip
// streamed a line at a time, only a pocket's parcels kept, the files read
// once for every pocket, and a pocket outside the county skipped. Names and
// addresses are made up; no network.
//
//   node --test county-parcels.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanZipCsv, kingParcelsInCircle, pullCountyPockets, pullCountyPocketsIsolated, WORKER_PATH } from "./county-parcels.js";

// A one-file zip the way the assessor ships them: local header, deflated data, no central directory needed to stream.
function zipOf(name, text) {
  const data = zlib.deflateRawSync(Buffer.from(text));
  const nameBuf = Buffer.from(name);
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(8, 8);
  h.writeUInt32LE(data.length, 18); h.writeUInt32LE(Buffer.byteLength(text), 22); h.writeUInt16LE(nameBuf.length, 26); h.writeUInt16LE(0, 28);
  const central = Buffer.from("PK\u0001\u0002 trailing directory bytes the reader must ignore");
  return Buffer.concat([h, nameBuf, data, central]);
}
const q = (...f) => f.map((x) => `"${x}"`).join(",");

const BUILDINGS = [q("Major", "Minor", "BldgNbr", "YrBuilt", "SqFtTotLiving"),
  q("123456", "0010", "1", "1958", "2200"), q("123456", "0020", "1", "2004", "5200"), q("999999", "0001", "1", "1950", "1000")].join("\r\n");
const ACCOUNTS = [q("AcctNbr", "Major", "Minor", "AttnLine", "AddrLine", "CityState", "ZipCode"),
  q("1234560010", "123456", "0010", "", "9100 NE 40TH ST", "BELLEVUE WA", "98004"), q("9999990001", "999999", "0001", "", "1 ELSEWHERE", "TACOMA WA", "98402")].join("\n");
const SALES = [q("ExciseTaxNbr", "Major", "Minor", "DocumentDate", "SalePrice", "SellerName", "BuyerName", "SaleInstrument"),
  q("1", "123456", "0010", "06/14/1994", "410000", "OLDER OWNER", "EXAMPLE DANA R+LEE", "3"),
  q("2", "123456", "0020", "09/01/2010", "1800000", "SOMEONE", "SAMPLE JORDAN", "3"),
  q("3", "999999", "0001", "01/01/2001", "200000", "X", "NOT IN ANY POCKET", "3")].join("\n");
const FILES = { "Residential%20Building.zip": zipOf("EXTR_ResBldg.csv", BUILDINGS), "Real%20Property%20Account.zip": zipOf("EXTR_RPAcct_NoName.csv", ACCOUNTS), "Real%20Property%20Sales.zip": zipOf("EXTR_RPSale.csv", SALES) };
const fetched = [];
const fileFetch = async (url) => {
  fetched.push(url);
  const k = Object.keys(FILES).find((f) => url.endsWith(f));
  if (!k) return new Response("nope", { status: 404 });
  return new Response(FILES[k]);
};

test("a zipped county file is read a line at a time, and only the kept lines are parsed", async () => {
  const seen = [];
  const r = await scanZipCsv({ url: "https://example.test/Real%20Property%20Sales.zip", fetchFn: fileFetch, keep: (l) => l.includes('"123456"'), onRow: (x) => seen.push(x) });
  assert.equal(r.lines, 3);
  assert.equal(r.kept, 2);
  assert.equal(seen[0].BuyerName, "EXAMPLE DANA R+LEE");
  assert.equal(seen[1].Minor, "0020");
});

test("a county file that won't download is an error, not an empty pocket", async () => {
  await assert.rejects(scanZipCsv({ url: "https://example.test/missing.zip", fetchFn: fileFetch, onRow: () => {} }), /county file failed \(404\)/);
});

const T = Date.parse("2026-11-30T18:00:00Z");
const pocket = { id: "yarrow", name: "Yarrow Point", lat: 47.64, lng: -122.21, radiusMiles: 1, lotSqftMin: 7217, yearBuiltMax: 1980, yearsOwnedMin: 5, landValueMin: 0, towns: [] };
const PARCELS = [
  { PIN: "1234560010", ADDR_FULL: "9100 NE 40TH ST", CTYNAME: "YARROW POINT", POSTALCTYNAME: "BELLEVUE", ZIP5: "98004", LOTSQFT: 15000, APPRLNDVAL: 2400000, PREUSE_DESC: "Single Family(Res Use/Zone)" },
  { PIN: "1234560020", ADDR_FULL: "9110 NE 40TH ST", CTYNAME: "YARROW POINT", POSTALCTYNAME: "BELLEVUE", ZIP5: "98004", LOTSQFT: 16000, APPRLNDVAL: 2500000, PREUSE_DESC: "Single Family(Res Use/Zone)" },
  { PIN: "1234560030", ADDR_FULL: "9120 NE 40TH ST", CTYNAME: "YARROW POINT", POSTALCTYNAME: "BELLEVUE", ZIP5: "98004", LOTSQFT: 4000, APPRLNDVAL: 900000, PREUSE_DESC: "Single Family(Res Use/Zone)" },
  { PIN: "1234560040", ADDR_FULL: "9130 NE 40TH ST", CTYNAME: "YARROW POINT", POSTALCTYNAME: "BELLEVUE", ZIP5: "98004", LOTSQFT: 20000, APPRLNDVAL: 0, PREUSE_DESC: "Office Building" },
];

test("every due pocket reads the files once, and a parcel gets the pocket's rules: the 1958 house is kept, the 2004 one isn't", async () => {
  fetched.length = 0;
  const circles = [];
  const deps = { kingParcelsInCircle: async (a) => { circles.push(a); return a.lat === 47.64 ? { inKing: true, parcels: PARCELS } : { inKing: false, parcels: [] }; } };
  const res = await pullCountyPockets({ pockets: [pocket, { ...pocket, id: "woodway", lat: 47.79 }], fetchFn: fileFetch, now: T, deps });
  assert.equal(circles.length, 2);
  assert.equal(fetched.length, 3, "three files, once each, for both pockets");
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].ownerKey, "kc:1234560010");
  assert.equal(res.rows[0].doc.last, "Example");
  assert.deepEqual(res.rows[0].doc.mail, { street: "9100 NE 40th St", city: "Bellevue", state: "WA", zip: "98004" });
  const y = res.lines.find((l) => l.id === "yarrow");
  assert.equal(y.parcels, 4);
  assert.equal(y.owners, 1);
  assert.equal(y.why["built too late"], 1);
  assert.equal(res.lines.find((l) => l.id === "woodway").inKing, false);
});

test("no pocket in King County means no file is downloaded", async () => {
  fetched.length = 0;
  const res = await pullCountyPockets({ pockets: [pocket], fetchFn: fileFetch, now: T, deps: { kingParcelsInCircle: async () => ({ inKing: false, parcels: [] }) } });
  assert.equal(res.rows.length, 0);
  assert.equal(fetched.length, 0);
});

/* ---------- 2026-11-30: a dry run on the live broker, and what it showed ---------- */

// A map that answers like the real one: a count, the circle's IDs, parcels by
// ID — and, the way it did on 2026-11-30, a blank or short answer now and then.
function flakyMap({ parcels, blanks = 0, shortBatches = 0, inKing = true }) {
  let blank = blanks, short = shortBatches;
  const asked = [];
  const ids = parcels.map((_, i) => i + 1);
  const fn = async (url, init) => {
    const b = new URLSearchParams(init.body);
    const kind = b.get("returnCountOnly") ? "count" : b.get("returnIdsOnly") ? "ids" : "byIds";
    asked.push(kind);
    if (!inKing) return Response.json(kind === "count" ? { count: 0 } : kind === "ids" ? { objectIds: [] } : { features: [] });
    if (blank > 0) { blank--; return Response.json(kind === "count" ? { count: 0 } : kind === "ids" ? { objectIds: null } : { features: [] }); }
    if (kind === "count") return Response.json({ count: 12 });
    if (kind === "ids") return Response.json({ objectIds: ids });
    const want = b.get("objectIds").split(",").map(Number);
    let feats = want.map((id) => ({ attributes: parcels[id - 1] }));
    if (short > 0) { short--; feats = feats.slice(1); }
    return Response.json({ features: feats });
  };
  return { fn, asked };
}
const many = Array.from({ length: 2500 }, (_, i) => ({ ...PARCELS[0], PIN: String(1000000000 + i) }));

test("a blank answer from the county map is asked again, not read as the pocket being outside King County", async () => {
  const map = flakyMap({ parcels: many, blanks: 2 });
  const r = await kingParcelsInCircle({ lat: 47.6, lng: -122.2, miles: 1, fetchFn: map.fn, pauseMs: 0 });
  assert.equal(r.inKing, true);
  assert.equal(r.parcels.length, 2500);
});

test("the circle is read by parcel ID, and a batch that comes back short is asked again; a map that stays short is an error, not a smaller pocket", async () => {
  const once = flakyMap({ parcels: many, shortBatches: 1 });
  assert.equal((await kingParcelsInCircle({ lat: 47.6, lng: -122.2, miles: 1, fetchFn: once.fn, pauseMs: 0 })).parcels.length, 2500);
  assert.equal(once.asked.filter((a) => a === "byIds").length, 6, "five batches of 500, one asked twice");
  const always = flakyMap({ parcels: many, shortBatches: 99 });
  await assert.rejects(kingParcelsInCircle({ lat: 47.6, lng: -122.2, miles: 1, fetchFn: always.fn, pauseMs: 0 }), /came back short/);
});

test("a pocket really outside King County is still skipped after the map is asked a few times", async () => {
  const map = flakyMap({ parcels: [], inKing: false });
  const r = await kingParcelsInCircle({ lat: 47.78, lng: -122.38, miles: 1, fetchFn: map.fn, pauseMs: 0 });
  assert.deepEqual(r, { inKing: false, parcels: [] });
  assert.ok(map.asked.filter((a) => a === "count").length >= 3, "asked more than once before giving up");
});

test("the county files are read in a process of their own, so when that read crashes or runs out of room the broker carries on", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "county-worker-"));
  const worker = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
  const echo = worker("echo.mjs", 'let s="";for await (const c of process.stdin) s+=c;const {pockets}=JSON.parse(s);process.stdout.write(JSON.stringify({lines:pockets.map((p)=>({id:p.id})),rows:[]}));');
  const crash = worker("crash.mjs", 'process.stderr.write("county file failed (503)\\n");process.exit(3);');
  const hog = worker("hog.mjs", 'const keep=[];for(;;)keep.push(new Array(1e6).fill(Math.random()));');
  const hang = worker("hang.mjs", "setInterval(()=>{},1000);");
  try {
    assert.deepEqual(await pullCountyPocketsIsolated({ pockets: [{ id: "yarrow" }], workerPath: echo }), { lines: [{ id: "yarrow" }], rows: [] });
    await assert.rejects(pullCountyPocketsIsolated({ pockets: [], workerPath: crash }), /county read stopped \(exit 3\): county file failed \(503\)/);
    await assert.rejects(pullCountyPocketsIsolated({ pockets: [], workerPath: hog, heapMb: 32 }), /county read stopped/);
    await assert.rejects(pullCountyPocketsIsolated({ pockets: [], workerPath: hang, timeoutMs: 300 }), /took too long/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the real worker answers an empty list without touching the network", async () => {
  assert.deepEqual(await pullCountyPocketsIsolated({ pockets: [], workerPath: WORKER_PATH }), { lines: [], rows: [] });
});
