// offer-keys.test.mjs — API keys never leave the broker inside an offer
// (audit DM-7, 2026-12-05).
//
// An offer's calc.settings is a copy of the settings it was priced with, and
// until now that copy held every live API key. GET /api/offers/:id handed the
// whole document to the browser on every offer open, around the masking
// GET /settings does on purpose. A re-price also merged the offer's stale
// copy over today's saved settings.
//
// Stored documents are never rewritten here: reads take the keys off, new
// writes never put them on. Every key value below is made up.
//
// JSON file backend in a throwaway temp directory; cardgen and GHL stubbed.
//   node --test offer-keys.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "offer-keys-test-"));
delete process.env.DATABASE_URL;
process.env.CARD_SENDS_ENABLED = "false";

const { default: express } = await import("express");

// --- stub cardgen: a real 1x1 JPEG, because jpegToPdf parses the header ---
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a" +
  "HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA" +
  "AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
  "base64"
);
const cardgen = express();
cardgen.use(express.json({ limit: "30mb" }));
cardgen.post("/render", (_req, res) => { res.type("image/jpeg").send(JPEG); });
const cardServer = cardgen.listen(0);
process.env.CARD_SERVICE_URL = `http://127.0.0.1:${cardServer.address().port}`;

const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
// The keys the audit found on stored offers, plus the rest Settings masks.
const SECRET_SETTINGS_FIELDS = ["aiApiKey", "apifyToken", "brickedApiKey", "compsApiKey", "rentcastApiKey", "googleApiKey", "captureToken", "githubToken", "slackBotToken", "tracerfyApiKey"];

const LOC = "loc-offer-keys-test";
const client = {
  call: async (p, opts = {}) => {
    const method = opts.method || "GET";
    if (p.includes("/customFields") && method === "GET") return { customFields: [] };
    if (p.includes("/customFields") && method === "POST") return { customField: { id: `cf-${Math.random().toString(36).slice(2, 8)}` } };
    if (/^\/contacts\/[^/]+$/.test(p) && method === "GET") return { contact: { id: "contact-1", firstName: "Pat", lastName: "Example", customFields: [] } };
    return {};
  },
};
const app = express();
app.use(express.json({ limit: "30mb" }));
app.use("/api/offers", createOffersRouter({
  resolveLocation: () => ({ locationId: LOC, client }),
  uploadDir: process.env.DATA_DIR,
  publicBaseUrl: "http://127.0.0.1:4871",
}));
const server = app.listen(0);
const B = `http://127.0.0.1:${server.address().port}`;
await store.init();
test.after(() => { server.close(); cardServer.close(); });

const req = async (method, p, body) => {
  const r = await fetch(B + p, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, json, text };
};

// Today's keys, saved in Settings, and the stale ones an old offer carries.
const TODAY = Object.fromEntries(SECRET_SETTINGS_FIELDS.map((k) => [k, `made-up-today-${k}`]));
const STALE = Object.fromEntries(SECRET_SETTINGS_FIELDS.map((k) => [k, `made-up-stale-${k}`]));
const ALL_VALUES = [...Object.values(TODAY), ...Object.values(STALE)];
const keyIn = (text) => ALL_VALUES.find((v) => text.includes(v)) || null;
const noKeyIn = (r, what) => {
  assert.ok(r.status < 500, `${what}: ${r.status} ${r.text.slice(0, 200)}`);
  assert.equal(keyIn(r.text), null, `${what} carried an API key`);
};

await store.saveOfferSettings(LOC, { ...TODAY, wholesaleFee: 15000, validityDays: 7, company: { name: "Test Offers LLC" } });

const INPUTS = { address: "100 Example Ave, Testville, WA 98000", arv: 520000, repairs: 60000, askingPrice: 480000 };
const SETTINGS = { wholesaleFee: 15000, validityDays: 7, company: { name: "Test Offers LLC" } };

// An offer the way the app makes one, then aged into an old document: its
// calc.settings carries the stale keys every offer written before this fix has.
async function oldOffer(over = {}) {
  const r = await req("POST", "/api/offers", { contactId: "contact-1", inputs: INPUTS, settings: SETTINGS, scope: [{ label: "Roof", cost: 12000 }] });
  assert.equal(r.status, 200, r.text.slice(0, 300));
  const offer = await store.getOffer(r.json.offer.id);
  offer.calc = { ...offer.calc, settings: { ...offer.calc.settings, ...STALE } };
  Object.assign(offer, over);
  await store.updateOffer(offer.id, offer);
  return store.getOffer(offer.id);
}

test("an offer opened in the app never carries an API key", async () => {
  const o = await oldOffer();
  const r = await req("GET", `/api/offers/${o.id}`);
  assert.equal(r.status, 200);
  noKeyIn(r, "GET /:id");
  for (const k of SECRET_SETTINGS_FIELDS) assert.ok(!(k in r.json.offer.calc.settings), `${k} on the opened offer`);
  assert.equal(r.json.offer.calc.settings.wholesaleFee, 15000, "the price settings it was priced at still come through");
  // A read never rewrites the record: the stored document is as it was.
  assert.equal((await store.getOffer(o.id)).calc.settings.compsApiKey, STALE.compsApiKey);
});

test("the offer list and every answer that echoes an offer never carry an API key", async () => {
  const o = await oldOffer();
  noKeyIn(await req("GET", "/api/offers?limit=200"), "GET / (whole documents)");
  noKeyIn(await req("GET", "/api/offers?lean=1&limit=2000"), "GET /?lean=1");
  noKeyIn(await req("GET", `/api/offers?contact_id=contact-1&activity=1&next=1`), "GET /?activity&next");
  noKeyIn(await req("PATCH", `/api/offers/${o.id}/hot`, { hot: true }), "PATCH /:id/hot");
  noKeyIn(await req("PATCH", `/api/offers/${o.id}/current`, { pin: true }), "PATCH /:id/current");
  noKeyIn(await req("PATCH", `/api/offers/${o.id}/status`, { status: "sent" }), "PATCH /:id/status");
  noKeyIn(await req("PATCH", "/api/offers/status", { ids: [o.id], status: "sent" }), "PATCH /status");
  const pub = await req("POST", `/api/offers/${o.id}/publish`, { form: { inputs: INPUTS } });
  assert.equal(pub.status, 409, "it is already an offer, and the answer carries it");
  noKeyIn(pub, "POST /:id/publish (already an offer)");
  const draft = await req("POST", "/api/offers/draft", { id: o.id, draft: { inputs: INPUTS, contact: { id: "contact-1" } } });
  assert.equal(draft.json?.stale, true, "the form's row already has paper, and the answer hands it back");
  noKeyIn(draft, "POST /draft (stale)");
});

test("a new offer keeps its settings snapshot but no keys", async () => {
  // The auto-underwrite hands the whole saved settings in, keys and all.
  const r = await req("POST", "/api/offers", { contactId: "contact-1", inputs: INPUTS, settings: { ...TODAY, ...SETTINGS }, scope: [] });
  assert.equal(r.status, 200, r.text.slice(0, 300));
  noKeyIn(r, "POST / (create)");
  const stored = await store.getOffer(r.json.offer.id);
  for (const k of SECRET_SETTINGS_FIELDS) assert.ok(!(k in stored.calc.settings), `${k} written into the new offer`);
  assert.equal(stored.calc.settings.wholesaleFee, 15000);
  assert.equal(stored.calc.settings.validityDays, 7);
  assert.equal(stored.calc.settings.company.name, "Test Offers LLC");
  assert.ok(stored.cashAmount > 0);
});

// Which key a re-price takes (today's saved one, never the offer's) is
// shared/settings-secrets.test.mjs; here, that none is written back.
test("re-pricing an old offer never writes a key back, the stale one stored on it included", async () => {
  const o = await oldOffer();
  const q = await req("POST", `/api/offers/${o.id}/requote`, { amount: 300000 });
  assert.equal(q.status, 200, q.text.slice(0, 300));
  noKeyIn(q, "POST /:id/requote");
  const after = await store.getOffer(o.id);
  assert.equal(after.cashAmount, 300000, "the re-quote went through at its number");
  for (const k of SECRET_SETTINGS_FIELDS) assert.ok(!(k in after.calc.settings), `${k} left on the re-priced offer`);
  assert.equal(after.calc.settings.wholesaleFee, 15000, "its own price settings carried across");

  // A hand save from the editor re-prices the same way.
  const o2 = await oldOffer();
  const s = await req("PUT", `/api/offers/${o2.id}`, { inputs: { ...INPUTS, arv: 540000 }, settings: { ...o2.calc.settings }, scope: [] });
  assert.equal(s.status, 200, s.text.slice(0, 300));
  noKeyIn(s, "PUT /:id");
  const saved2 = await store.getOffer(o2.id);
  for (const k of SECRET_SETTINGS_FIELDS) assert.ok(!(k in saved2.calc.settings), `${k} left on the hand-saved offer`);
  const savedNow = await store.getOfferSettings(LOC);
  assert.deepEqual(Object.fromEntries(SECRET_SETTINGS_FIELDS.map((k) => [k, savedNow[k]])), TODAY, "today's saved keys are as they were");
});

test("an offer the browser sends back without its keys never wipes or changes a saved key", async () => {
  const o = await oldOffer();
  const opened = (await req("GET", `/api/offers/${o.id}`)).json.offer;
  // Back as the editor's settings on a save, with the keys missing and blank.
  const blanks = Object.fromEntries(SECRET_SETTINGS_FIELDS.map((k) => [k, ""]));
  const s = await req("PUT", `/api/offers/${o.id}`, { inputs: INPUTS, settings: { ...opened.calc.settings, ...blanks }, scope: [] });
  assert.equal(s.status, 200, s.text.slice(0, 300));
  // And back through Settings itself, the way a form built from it would save.
  const p = await req("PUT", "/api/offers/settings", { settings: opened.calc.settings });
  assert.equal(p.status, 200, p.text.slice(0, 300));
  noKeyIn(p, "PUT /settings");
  const saved = await store.getOfferSettings(LOC);
  for (const k of SECRET_SETTINGS_FIELDS) assert.equal(saved[k], TODAY[k], `${k} changed by a document without keys`);
});

test("the live calculation and the letter preview never hand a key back", async () => {
  noKeyIn(await req("POST", "/api/offers/calculate", { inputs: INPUTS, settings: STALE }), "POST /calculate");
  const pv = await req("POST", "/api/offers/preview", { inputs: INPUTS, settings: STALE, contactName: "Pat Example" });
  assert.equal(pv.status, 200, pv.text.slice(0, 300));
  noKeyIn(pv, "POST /preview");
  assert.equal(pv.json.calc.settings.wholesaleFee, 15000);
});
