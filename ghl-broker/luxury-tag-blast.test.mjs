// luxury-tag-blast.test.mjs — the Tag & blast route keeps the luxury lane a
// phone call (Matt, 2026-12-03: "All of our Luxury Lane dispositions, we need
// to call individually. We can't have mass texts or check-ins going out").
//
// What went wrong (audit, 2026-12-05): the app-side blast skipped the lot
// finder's builders and every buyer on a luxury lot, but POST /api/dispo/blast
// without sendWith "app" (the tag-and-workflow blast, the bar under a ticked
// row on Luxury → Buyers) skipped only opt-outs, so a GHL workflow could text
// them the deal. Real file store, no GHL (blasts stay dry runs). Every name
// and street here is invented.
//
//   node --test luxury-tag-blast.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import express from "express";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "luxury-tag-blast-test-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;
delete process.env.DISPO_BLASTS_ENABLED;

const { store } = await import("./store.js");
const { default: createDispoRouter } = await import("./routes/dispo.js");
await store.init();

const LOC = "LOC-luxury-blast";
const app = express();
app.use(express.json());
app.use("/api/dispo", createDispoRouter({ resolveLocation: () => ({ locationId: LOC, client: null }) }));
const server = app.listen(0);
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}/api/dispo`;
test.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const row = (contactId, tags) => ({ contactId, name: `Buyer ${contactId}`,
  doc: { name: `Buyer ${contactId}`, phone: "+12065550142", tags: ["investor", ...tags] }, buyboxText: "" });

await store.upsertInvestors(LOC, [
  row("b-pocket", ["builder", "lot-pocket-test-hill"]),           // the lot finder's builder, off a pocket
  row("b-deeds", ["builder", "dispo-source-county-deeds"]),       // the lot finder's builder, off the deeds
  row("b-ordinary", ["builder"]),                                 // a builder who came in the ordinary way
  row("b-flipper", ["dispo-type-flip"]),                          // a flipper
  row("b-said-land", []),                                         // said land, in their own words
]);
await store.upsertInvestorRead(LOC, "b-said-land", { summary: "Buys land to build on.", fields: { strategies: ["land_development"] }, quotes: [], readAt: new Date().toISOString() });

const blast = (body) => fetch(`${base}/blast`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
const everyone = ["b-pocket", "b-deeds", "b-ordinary", "b-flipper", "b-said-land"];
const byId = (r) => Object.fromEntries(r.results.map((x) => [x.contactId, x]));

const deal = async (asset) => store.createOffer({
  id: crypto.randomUUID(), locationId: LOC, contactId: "agent-1", address: "1 Example Way, Kent, WA 98031", cashAmount: 300000, status: "accepted",
  statusHistory: [], ...(asset ? { asset } : {}),
  deal: { stage: "under_contract", investors: [], stageHistory: [], createdAt: new Date().toISOString() },
});

test("a luxury builder is never tagged into a blast", async () => {
  const r = await blast({ contactIds: everyone, label: "1-example-way" });
  assert.equal(r.ok, true, r.error);
  const by = byId(r);
  for (const id of ["b-pocket", "b-deeds"]) {
    assert.equal(by[id].ok, false, id);
    assert.equal(by[id].skipped, true, id);
    assert.equal(by[id].error, "a luxury-lane call", id);
  }
  // A builder who came in the ordinary way still gets land and teardowns.
  for (const id of ["b-ordinary", "b-flipper", "b-said-land"]) assert.equal(by[id].ok, true, `${id}: ${JSON.stringify(by[id])}`);

  // The same on an ordinary deal.
  const house = await deal(null);
  const r2 = await blast({ contactIds: everyone, label: "1-example-way", offerId: house.id });
  const by2 = byId(r2);
  assert.equal(by2["b-pocket"].error, "a luxury-lane call");
  assert.equal(by2["b-deeds"].error, "a luxury-lane call");
  assert.equal(by2["b-ordinary"].ok, true);
});

test("a luxury lot's tag blast leaves off every luxury buyer", async () => {
  const lot = await deal({ type: "sfr", lane: "luxury" });
  const r = await blast({ contactIds: everyone, label: "1-example-way", offerId: lot.id });
  assert.equal(r.ok, true, r.error);
  const by = byId(r);
  for (const id of ["b-pocket", "b-deeds", "b-ordinary", "b-said-land"]) {
    assert.equal(by[id].ok, false, id);
    assert.equal(by[id].skipped, true, id);
    assert.equal(by[id].error, "a luxury-lane call", id);
  }
  assert.equal(by["b-flipper"].ok, true);
});
