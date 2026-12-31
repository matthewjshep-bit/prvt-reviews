// offer-type.test.mjs — the type on every Offers row, and setting it by hand.
//
// Matt, 2026-12-30: filter offers by type (Agent, Direct to seller, Luxury).
// No offer said which. The rules are shared/offer-type.js; this is the read
// of who is a homeowner and the routes.
//
//   node --test offer-type.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "offer-type-test-"));
delete process.env.DATABASE_URL;

const { store, sellerContactIdsQuery } = await import("./store.js");
const { SELLER_EVENT_TYPES, SELLER_TAGS_DEFAULT } = await import("./shared/offer-type.js");

const LOC = "loc-offer-type";
const at = () => new Date().toISOString();

async function seed() {
  await store.upsertContactProfile(LOC, "c-agent", { party: "agent", name: "Test Agent", tags: ["agent", "agent-king"] });
  await store.upsertContactProfile(LOC, "c-party-owner", { party: "owner", name: "Test Owner" });
  await store.upsertContactProfile(LOC, "c-tagged", { party: "agent", name: "Test Trustee Seller", tags: ["SRC-Trustee-Sale"] });
  await store.upsertContactProfile(LOC, "c-pocket", { name: "Test Pocket Owner", tags: ["lot-pocket-test-hill"] });
  await store.upsertContactProfile("another-location", "c-elsewhere", { party: "owner", name: "Test Elsewhere" });
  await store.appendContactEvents(LOC, "c-heard", [{ type: "lot_owner_replied", at: at(), source: "conversation", party: "agent" }]);
  await store.appendContactEvents(LOC, "c-agent", [{ type: "offer_sent", at: at(), source: "offer", party: "agent" }]);
}

test("the homeowners are whoever the lot finder knows, a profile filed as an owner, or one tagged as a seller", async () => {
  await seed();
  const ids = (await store.listSellerContactIds(LOC)).sort();
  assert.deepEqual(ids, ["c-heard", "c-party-owner", "c-pocket", "c-tagged"]);
  // Another list of tags: only those mark one.
  assert.deepEqual((await store.listSellerContactIds(LOC, { tagPatterns: ["agent-*"] })).sort(), ["c-agent", "c-heard", "c-party-owner"]);
});

test("the Postgres read binds the event types, the party and the tag patterns, in one statement", () => {
  const { text, params } = sellerContactIdsQuery({ locationId: LOC });
  assert.equal(params[0], LOC);
  assert.deepEqual(params[1], SELLER_EVENT_TYPES);
  assert.equal(params[2], "owner");
  assert.deepEqual(params[3], ["lot-owner", "lot-pocket-%", "src-trustee-sale", "seller", "seller-%"]);
  assert.equal(SELLER_TAGS_DEFAULT.length, params[3].length);
  const seen = [...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual([...new Set(seen)].sort(), [1, 2, 3, 4], "every value bound, none written into the statement");
  assert.equal((text.match(/\bunion\b/g) || []).length, 2);
});

test("every Offers row says its type, and a type set by hand moves it", async () => {
  const { default: express } = await import("express");
  const { default: createOffersRouter } = await import("./routes/offers.js");
  const app = express();
  app.use(express.json());
  const router = createOffersRouter({
    resolveLocation: () => ({ locationId: LOC, client: { call: async () => { throw new Error("GHL is not read for the type"); } } }),
    uploadDir: process.env.DATA_DIR,
    publicBaseUrl: "http://127.0.0.1:1",
  });
  app.use("/api/offers", router);
  const server = app.listen(0);
  try {
    const B = `http://127.0.0.1:${server.address().port}`;
    const rows = async (q = "lean=1&limit=2000") => (await (await fetch(`${B}/api/offers?${q}`)).json()).offers;
    const send = async (method, url, body) => {
      const r = await fetch(`${B}${url}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json() };
    };
    const house = await store.createOffer({ locationId: LOC, contactId: "c-agent", address: "1 Agent St, Testville, WA 98000", status: "sent" });
    const direct = await store.createOffer({ locationId: LOC, contactId: "c-tagged", address: "2 Seller St, Testville, WA 98000", status: "sent" });
    const lot = await store.createOffer({ locationId: LOC, contactId: "c-pocket", address: "3 Lot St, Testville, WA 98000", status: "sent", asset: { type: "sfr", lane: "luxury", by: "you" } });
    const typeOf = async (id, q) => (await rows(q)).find((o) => o.id === id).type;

    assert.equal(await typeOf(house.id), "agent");
    assert.equal(await typeOf(direct.id), "seller");
    assert.equal(await typeOf(lot.id), "luxury");
    // The answer with next steps carries it too: the page fills from either.
    assert.equal(await typeOf(direct.id, "lean=1&limit=2000&next=1"), "seller");

    const read = await send("GET", `/api/offers/${house.id}/type`);
    assert.equal(read.body.type, "agent");
    assert.equal(read.body.set, null);
    assert.equal(read.body.why, "the default");
    assert.deepEqual(read.body.types.map((t) => t.label), ["Agent", "Direct to seller", "Luxury"]);

    // Set by hand: it shows on the row at once, and the offer keeps who set it.
    const set = await send("PATCH", `/api/offers/${house.id}/type`, { type: "seller" });
    assert.equal(set.status, 200);
    assert.equal(set.body.type, "seller");
    assert.equal(set.body.auto, "agent", "and what it would be without the mark");
    assert.equal(set.body.offer.offerType.by, "you");
    assert.equal(await typeOf(house.id), "seller");
    assert.equal((await store.getOffer(house.id)).status, "sent", "nothing else on the offer moved");
    // By hand over a luxury lot too; its lane is not touched.
    assert.equal((await send("PATCH", `/api/offers/${lot.id}/type`, { type: "agent" })).body.type, "agent");
    assert.equal((await store.getOffer(lot.id)).asset.lane, "luxury");

    // "auto" takes the mark off: worked out again.
    const cleared = await send("PATCH", `/api/offers/${house.id}/type`, { type: "auto" });
    assert.equal(cleared.body.type, "agent");
    assert.equal(cleared.body.set, null);
    assert.ok(!("offerType" in (await store.getOffer(house.id))));
    assert.equal(await typeOf(house.id), "agent");

    assert.equal((await send("PATCH", `/api/offers/${house.id}/type`, { type: "wholesale" })).status, 400);
    assert.equal((await send("PATCH", `/api/offers/3f0c1b1e-0000-4000-8000-0000000000ff/type`, { type: "agent" })).status, 404);

    // A contact who becomes a homeowner later: filed right after the broker's own read.
    await store.upsertContactProfile(LOC, "c-agent", { tags: ["seller"] });
    assert.equal(await typeOf(house.id), "agent", "who is a homeowner is kept fifteen minutes");
    await router.warmOfferBook({ locationId: LOC });
    assert.equal(await typeOf(house.id), "seller");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("the tags that mark a homeowner can be saved, cleaned, and take effect at once", async () => {
  const { default: express } = await import("express");
  const { default: createOffersRouter } = await import("./routes/offers.js");
  const TAG_LOC = "loc-offer-type-tags";
  const app = express();
  app.use(express.json());
  app.use("/api/offers", createOffersRouter({ resolveLocation: () => ({ locationId: TAG_LOC, client: { call: async () => ({}) } }), uploadDir: process.env.DATA_DIR, publicBaseUrl: "http://127.0.0.1:1" }));
  const server = app.listen(0);
  try {
    const B = `http://127.0.0.1:${server.address().port}`;
    await store.upsertContactProfile(TAG_LOC, "c-probate", { name: "Test Probate Seller", tags: ["probate"] });
    const made = await store.createOffer({ locationId: TAG_LOC, contactId: "c-probate", address: "9 Probate St, Testville, WA 98000", status: "sent" });
    const typeNow = async () => (await (await fetch(`${B}/api/offers?lean=1&limit=2000`)).json()).offers.find((o) => o.id === made.id).type;
    assert.equal(await typeNow(), "agent");
    const r = await fetch(`${B}/api/offers/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ offerTypes: { sellerTags: [" Probate ", "probate", "lot-owner"] } }) });
    assert.equal(r.status, 200);
    assert.deepEqual((await store.getOfferSettings(TAG_LOC)).offerTypes, { sellerTags: ["probate", "lot-owner"] });
    assert.equal(await typeNow(), "seller");
  } finally {
    await new Promise((r) => server.close(r));
  }
});
