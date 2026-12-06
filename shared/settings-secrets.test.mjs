// settings-secrets.test.mjs — API keys never leave the broker inside an offer
// (audit DM-7, 2026-12-05). Every value below is made up.

import test from "node:test";
import assert from "node:assert/strict";
import { SECRET_SETTINGS_FIELDS, withoutSecrets, pricingSettings, scrubOfferSecrets } from "./settings-secrets.js";

const KEYS = Object.fromEntries(SECRET_SETTINGS_FIELDS.map((k) => [k, `made-up-${k}-0000`]));

test("the list is the one Settings masks: every key the settings hold, and nothing that sets a price", () => {
  for (const k of ["aiApiKey", "apifyToken", "brickedApiKey", "compsApiKey", "rentcastApiKey", "googleApiKey", "captureToken", "githubToken", "slackBotToken", "tracerfyApiKey"]) {
    assert.ok(SECRET_SETTINGS_FIELDS.includes(k), k);
  }
  for (const k of ["wholesaleFee", "underwriteMode", "maoPctOfArv", "company", "psa", "conversationAi"]) {
    assert.ok(!SECRET_SETTINGS_FIELDS.includes(k), k);
  }
});

test("a settings copy without its keys keeps everything else, and the original is untouched", () => {
  const s = { ...KEYS, wholesaleFee: 15000, underwriteMode: "backstack", company: { name: "Test Co" } };
  const out = withoutSecrets(s);
  for (const k of SECRET_SETTINGS_FIELDS) assert.ok(!(k in out), `${k} is gone`);
  assert.equal(out.wholesaleFee, 15000);
  assert.equal(out.underwriteMode, "backstack");
  assert.deepEqual(out.company, { name: "Test Co" });
  assert.equal(s.compsApiKey, KEYS.compsApiKey, "the caller's object is not changed");
  assert.equal(withoutSecrets(null), null);
  assert.equal(withoutSecrets(undefined), undefined);
});

test("re-pricing settings take every key from the saved settings, never from the offer", () => {
  const saved = { compsApiKey: "made-up-today", aiApiKey: "made-up-ai-today", wholesaleFee: 30000 };
  const fromOffer = { compsApiKey: "made-up-stale", aiApiKey: "", apifyToken: "made-up-stale-apify", wholesaleFee: 15000 };
  const s = pricingSettings(saved, fromOffer);
  assert.equal(s.compsApiKey, "made-up-today", "a stale key stored on the offer never overrides today's");
  assert.equal(s.aiApiKey, "made-up-ai-today", "a blank one never wipes it");
  assert.ok(!("apifyToken" in s), "a key the saved settings don't have doesn't come from the offer either");
  assert.equal(s.wholesaleFee, 15000, "the offer's own price settings still win, as before");
  assert.deepEqual(pricingSettings(null, null), {});
});

test("an answer that carries offers has the keys taken off every calc.settings in it, wherever it sits", () => {
  const doc = (id) => ({ id, address: "1 Test St", calc: { inputs: { arv: 500000 }, settings: { ...KEYS, wholesaleFee: 15000 }, offers: { cash: { amount: 300000 } } } });
  const body = { ok: true, offer: doc("a"), houseRow: doc("b"), offers: [doc("c"), { id: "lean", calc: { settings: { wholesaleFee: 1 } } }], results: [{ offer: doc("d") }] };
  const out = scrubOfferSecrets(body);
  const text = JSON.stringify(out);
  for (const v of Object.values(KEYS)) assert.ok(!text.includes(v), `${v} left in the answer`);
  assert.equal(out.offer.calc.settings.wholesaleFee, 15000, "the price settings stay");
  assert.equal(out.offers[0].calc.offers.cash.amount, 300000);
  assert.equal(out.offers[1], body.offers[1], "a row with no key is passed through as is");
  assert.equal(body.offer.calc.settings.compsApiKey, KEYS.compsApiKey, "the stored object is never rewritten");
});

test("an answer with nothing to take off is the same object, and odd shapes pass", () => {
  const body = { ok: true, settings: { compsApiKey: "" }, list: [1, "x", null], buf: Buffer.from("x") };
  assert.equal(scrubOfferSecrets(body), body);
  for (const v of [null, undefined, 0, "text", true]) assert.equal(scrubOfferSecrets(v), v);
});
