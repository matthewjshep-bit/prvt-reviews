// offer-send-page.test.mjs — the agent page rides along with the offer.
// Run with:  npm run test:send-page
//
// An offer that sends itself has no operator to tick "include the link", and a
// text carrying only a number is the one an agent bins. So the send builds the
// agent page if it isn't there and puts its link in both channels — while
// leaving an operator's own message exactly as they wrote it, because
// unticking that box is a decision the server must not undo.
//
// Runs against the JSON file backend in a throwaway temp directory, with GHL
// stubbed to a no-op client.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "offer-send-page-test-"));
process.env.DATAROOM_SECRET = "test-secret-send";
process.env.CARD_SENDS_ENABLED = "false";

const { default: express } = await import("express");
const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
const { ensureOfferPage } = await import("./offer-page.js");

const LOC = "loc-send-page-test";
const BASE = "http://127.0.0.1:4996";
const app = express();
app.use(express.json({ limit: "5mb" }));
app.use("/api/offers", createOffersRouter({
  resolveLocation: () => ({ locationId: LOC, client: { call: async () => ({}) } }),
  uploadDir: process.env.DATA_DIR,
  publicBaseUrl: BASE,
}));
const server = app.listen(4996);
await store.init();

const req = async (method, p, body) => {
  const r = await fetch(BASE + p, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const mkOffer = (over = {}) => store.createOffer({
  id: crypto.randomUUID(),
  locationId: LOC,
  contactId: "contact-1",
  contactName: "Dana Reeves",
  address: "14 Cedar Ave, Renton, WA 98055",
  cashAmount: 412000,
  imageUrl: `${BASE}/uploads/offer.jpg`,
  calc: { settings: {}, inputs: {}, offers: {} },
  createdAt: new Date().toISOString(),
  status: "new",
  statusHistory: [],
  ...over,
});

const pageFor = (offerId) =>
  store.listDatarooms(LOC, { offerId }).then((rooms) => rooms.find((r) => r.kind === "offer") || null);

test("a page is built for an offer that has none, with one share link", async () => {
  const o = await mkOffer();
  const room = await ensureOfferPage({ store, locationId: LOC, offer: o });
  assert.ok(room?.shareToken, "the page comes with the link that makes it forwardable");
  assert.equal(room.kind, "offer");
  assert.match(room.snapshot.note, /^Dana,/, "prefilled the way the modal would have");

  // Idempotent: a second send must reuse the link the agent already has.
  const again = await ensureOfferPage({ store, locationId: LOC, offer: o });
  assert.equal(again.shareToken, room.shareToken);
  assert.equal((await store.listDatarooms(LOC, { offerId: o.id })).length, 1);
});

test("a revoked page is left switched off, and a draft offer has nothing to publish", async () => {
  const o = await mkOffer();
  const room = await ensureOfferPage({ store, locationId: LOC, offer: o });
  room.status = "revoked";
  await store.updateDataroom(room.id, room);
  assert.equal(await ensureOfferPage({ store, locationId: LOC, offer: o }), null,
    "the operator switched that link off — a send must not rebuild around them");

  const draft = await mkOffer({ status: "draft" });
  assert.equal(await ensureOfferPage({ store, locationId: LOC, offer: draft }), null);
  assert.equal(await pageFor(draft.id), null, "and nothing was written");
});

test("a lookup never writes: create:false finds no page and builds none", async () => {
  const o = await mkOffer();
  assert.equal(await ensureOfferPage({ store, locationId: LOC, offer: o, create: false }), null);
  assert.equal(await pageFor(o.id), null);
});

test("an unattended send carries the page link on both channels", async () => {
  const o = await mkOffer();
  const room = await ensureOfferPage({ store, locationId: LOC, offer: o });
  const link = `${BASE}/o/${room.shareToken}`;

  const r = await req("POST", `/api/offers/${o.id}/send`, { channels: ["sms", "email"], docs: ["image"] });
  assert.equal(r.status, 200);
  assert.ok(r.json.previews.sms.message.endsWith(link), r.json.previews.sms.message);
  assert.match(r.json.previews.sms.message, /letter of intent on 14 Cedar Ave/);
  assert.ok(r.json.previews.email.html.includes(`<a href="${link}">`), r.json.previews.email.html);
});

// 2026-12-16: the itemized rehab list left Create Offer, and the email still promised "the rehab
// scope" at the link. It's named only when the offer carries one.
test("the offer email promises a rehab scope only when the offer has one", async () => {
  const bare = await mkOffer();
  await ensureOfferPage({ store, locationId: LOC, offer: bare });
  const without = await req("POST", `/api/offers/${bare.id}/send`, { channels: ["email"], docs: ["image"] });
  assert.match(without.json.previews.email.html, /the comps and what your seller nets: </i);
  assert.doesNotMatch(without.json.previews.email.html, /scope/i);

  const itemized = await mkOffer({ scope: [{ label: "Roof replacement", cost: 12000 }] });
  await ensureOfferPage({ store, locationId: LOC, offer: itemized });
  const withOne = await req("POST", `/api/offers/${itemized.id}/send`, { channels: ["email"], docs: ["image"] });
  assert.match(withOne.json.previews.email.html, /the comps, the rehab scope and what your seller nets: </i);
});

test("an operator's own message goes out as written — the link is theirs to leave out", async () => {
  const o = await mkOffer();
  const room = await ensureOfferPage({ store, locationId: LOC, offer: o });
  const link = `${BASE}/o/${room.shareToken}`;

  const r = await req("POST", `/api/offers/${o.id}/send`, {
    channels: ["sms", "email"], docs: ["image"], message: "Dana — offer attached, call me.",
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.previews.sms.message, "Dana — offer attached, call me.");
  assert.ok(!r.json.previews.email.html.includes(link), "no link the operator didn't put there");
});

// 2026-11-09: the app's Send box still said "$412,000 cash, as-is" with an em dash after the server
// dropped it (carriers blocked 13 of 67). Both now come from shared/offer-send-text.js.
test("the app's send box and the server fall back to the same words", async () => {
  const { offerSendText } = await import("./shared/offer-send-text.js");
  const { OUR_OFFER_TEXT_RX } = await import("./reply-agent.js");
  const o = await mkOffer({ address: "27 Wrenfield Ct, Renton, WA 98055" });
  const r = await req("POST", `/api/offers/${o.id}/send`, { channels: ["sms"], docs: ["image"] });
  assert.equal(r.status, 200);
  const sms = r.json.previews.sms.message;
  assert.equal(sms, offerSendText({ first: "Dana", address: o.address, amount: 412000 }));
  assert.equal(sms, "Hi Dana, here's our letter of intent on 27 Wrenfield Ct: 412k, close on your timeline. Letter's attached. If the seller's open to it, could you write it up on NWMLS forms and represent us?");
  assert.doesNotMatch(sms, /\bcash\b|as-is|\$|—/i);
  assert.match(sms, OUR_OFFER_TEXT_RX, "the bot still knows it for our own letter");
});

test("no page, no link — the send still goes", async () => {
  const o = await mkOffer();
  const r = await req("POST", `/api/offers/${o.id}/send`, { channels: ["sms"], docs: ["image"] });
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.json.previews.sms.message, /\/o\//);
  assert.equal(await pageFor(o.id), null, "a preview writes nothing");
});

// One set of terms (2026-10-15): the email says what the bot tells an agent
// who writes it up; the text stays short and carrier-safe.
test("the offer email carries our standard terms, and the text doesn't", async () => {
  const o = await mkOffer();
  const r = await req("POST", `/api/offers/${o.id}/send`, { channels: ["sms", "email"], docs: ["image"] });
  assert.equal(r.status, 200);
  const html = r.json.previews.email.html;
  assert.match(html, /<strong>Our terms:<\/strong> \$1,000 earnest money, preferably due after the inspection period; 10 to 14 day inspection; funded with a hard money loan; close in roughly 10 to 21 days from mutual acceptance/);
  assert.doesNotMatch(r.json.previews.sms.message, /earnest|hard money|inspection/i);
  // An operator's own message is theirs: no paragraph added under it.
  const own = await req("POST", `/api/offers/${o.id}/send`, { channels: ["email"], docs: ["image"], message: "Offer attached." });
  assert.doesNotMatch(own.json.previews.email.html, /Our terms/);
});

test.after(() => server.close());

/* ---------- how we got our number (2026-10-07) ---------- */

const { calculateOffers } = await import("./shared/offer-calc.js");
const priced = () => {
  const calc = calculateOffers({ address: "14 Cedar Ave, Renton, WA 98055", arv: 500000, repairs: 50000 }, { underwriteMode: "mao", maoPctOfArv: 75, wholesaleFee: 30000 });
  return mkOffer({ cashAmount: calc.offers.cash.amount, calc });
};

test("the letter's text says how we got the number, in thousands, with no figure on profit and risk", async () => {
  const o = await priced();
  const r = await req("POST", `/api/offers/${o.id}/send`, { channels: ["sms", "email"], docs: ["image"] });
  assert.equal(r.status, 200);
  const sms = r.json.previews.sms.message;
  assert.match(sms, /letter of intent on 14 Cedar Ave/);
  assert.match(sms, /We base it on about 69% of the 500 it's worth fixed up, less the 50 of work; the rest covers about 38 to buy and resell, 26 to hold it 5 months and our profit and risk\./);
  assert.doesNotMatch(sms.split("We base it on")[1], /\$|\b91\b/, "thousands, no dollar signs, no profit figure");
  // The email carries every line, tied out, and never the fee.
  const html = r.json.previews.email.html;
  assert.match(html, /How we got to the number/);
  for (const s of ["After-repair value", "Closing costs, buying and reselling", "Holding, 5 months", "Renovation budget", "Profit &amp; risk", "$91,217", "$295,000"]) {
    assert.ok(html.includes(s), s);
  }
  assert.doesNotMatch(html, /\$30,000|assignment|wholesale/i);
});

test("with the pricing math switched off, the letter's text and email are what they were", async () => {
  await store.saveOfferSettings(LOC, { showPricingMath: false });
  try {
    const o = await priced();
    const r = await req("POST", `/api/offers/${o.id}/send`, { channels: ["sms", "email"], docs: ["image"] });
    assert.doesNotMatch(r.json.previews.sms.message, /We base it on/);
    assert.doesNotMatch(r.json.previews.email.html, /Profit &amp; risk/);
  } finally {
    await store.saveOfferSettings(LOC, {});
  }
});
