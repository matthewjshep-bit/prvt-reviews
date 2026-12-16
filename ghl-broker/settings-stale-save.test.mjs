// settings-stale-save.test.mjs — a Settings save made from an old copy can't
// undo what Lots or Gatekeepers saved since (2026-12-05 audit, UX-1).
//
// Lots and Gatekeepers save their part through PATCH. More → Settings and New
// Offer's "Save as default template" PUT the whole blob they loaded when the
// app opened. With nothing to say what they loaded, the PUT wrote the old
// lotFinder back, and could turn owner texting back on without anyone seeing.
// Now the form sends `loaded`, the copy it was built from, and in the
// sections other pages patch only what the form changed is written.
//
//   node --test settings-stale-save.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "settings-stale-save-test-"));
delete process.env.DATABASE_URL;
delete process.env.CARD_SENDS_ENABLED;

const { default: express } = await import("express");
const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");

const LOC = "loc-settings-stale";
const app = express();
app.use(express.json());
app.use("/api/offers", createOffersRouter({ resolveLocation: () => ({ locationId: LOC, client: { call: async () => ({}) } }), uploadDir: process.env.DATA_DIR }));
const server = app.listen(0);
const B = `http://127.0.0.1:${server.address().port}`;
await store.init();
test.after(() => server.close());

const send = (method, body) => fetch(`${B}/api/offers/settings`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const read = async () => (await (await fetch(`${B}/api/offers/settings`)).json()).settings;

// What the app holds when it opens: owners texting on in Lots, the gatekeeper
// sequence off, the agent sweep on.
const start = () => store.saveOfferSettings(LOC, {
  rentcastApiKey: "rc-secret",
  company: { name: "Example Homes LLC" },
  lotFinder: { enabled: true, focus: "both", autoSend: true, pockets: [{ id: "pocket-a", lat: 47.1, lng: -122.1, radiusMi: 1 }] },
  outreachAutopilot: { enabled: true, dailyCap: 40, gatekeepers: { enabled: false, dailyNew: 5 } },
  dispoAutopilot: { spreadSec: 120 },
  keyHealth: { enabled: false },
  conversationAi: { enabled: true, persona: { name: "Matt" } },
});

test("a Lots change survives a later Settings save made from an old copy", async () => {
  await start();
  const old = await read(); // More → Settings builds its form from this
  // Luxury → Lots: owners paused, nothing sends itself.
  assert.equal((await send("PATCH", { settings: { lotFinder: { focus: "builders", autoSend: false } } })).status, 200);
  // Settings saved untouched, from the copy it loaded before Lots saved.
  const r = await send("PUT", { settings: old, loaded: old });
  assert.equal(r.status, 200);
  const saved = await store.getOfferSettings(LOC);
  assert.equal(saved.lotFinder.focus, "builders", "the old copy put owner texting back on");
  assert.equal(saved.lotFinder.autoSend, false);
  assert.equal(saved.lotFinder.enabled, true);
  assert.deepEqual(saved.lotFinder.pockets.map((p) => p.id), ["pocket-a"]);
  assert.equal(saved.rentcastApiKey, "rc-secret");
  assert.equal(saved.conversationAi.persona.name, "Matt");
});

test("a Gatekeepers change survives a Settings save that changed the agent sweep beside it", async () => {
  await start();
  const old = await read();
  // Gatekeepers saves its sequence inside outreachAutopilot.
  await send("PATCH", { settings: { outreachAutopilot: { gatekeepers: { dailyNew: 2 } } } });
  // Settings, from the old copy, lowers the agent sweep's daily cap.
  const form = { ...old, outreachAutopilot: { ...old.outreachAutopilot, dailyCap: 10 } };
  assert.equal((await send("PUT", { settings: form, loaded: old })).status, 200);
  const saved = await store.getOfferSettings(LOC);
  assert.equal(saved.outreachAutopilot.dailyCap, 10, "the Settings edit is written");
  assert.equal(saved.outreachAutopilot.gatekeepers.dailyNew, 2, "the old copy put the gatekeeper sequence back");
  assert.equal(saved.outreachAutopilot.enabled, true);
});

test("a real Settings edit still saves: switches turned off, a number changed, a field cleared", async () => {
  await start();
  const old = await read();
  await send("PATCH", { settings: { lotFinder: { focus: "builders" } } });
  const form = {
    ...old,
    company: { ...old.company, name: "Example Homes Two LLC" },
    outreachAutopilot: { ...old.outreachAutopilot, enabled: false },
    dispoAutopilot: { ...old.dispoAutopilot, spreadSec: 90 },
    keyHealth: {},
  };
  assert.equal((await send("PUT", { settings: form, loaded: old })).status, 200);
  const saved = await store.getOfferSettings(LOC);
  assert.equal(saved.company.name, "Example Homes Two LLC");
  assert.equal(saved.outreachAutopilot.enabled, false);
  assert.equal(saved.outreachAutopilot.dailyCap, 40);
  assert.equal(saved.dispoAutopilot.spreadSec, 90);
  assert.equal("enabled" in saved.keyHealth, false, "a key the form took out stays out");
  assert.equal(saved.lotFinder.focus, "builders", "and Lots still keeps its own change");
});

test("New Offer's template save leaves what Lots and Gatekeepers saved", async () => {
  await start();
  const old = await read();
  await send("PATCH", { settings: { lotFinder: { autoSend: false }, outreachAutopilot: { gatekeepers: { enabled: true } } } });
  const template = [{ label: "Earnest money", value: "$1,000" }];
  assert.equal((await send("PUT", { settings: { ...old, letterTermsTemplate: template }, loaded: old })).status, 200);
  const saved = await store.getOfferSettings(LOC);
  assert.deepEqual(saved.letterTermsTemplate, template);
  assert.equal(saved.lotFinder.autoSend, false);
  assert.equal(saved.outreachAutopilot.gatekeepers.enabled, true);
});

test("the copy the form loaded is never saved into the settings, whichever way the body is shaped", async () => {
  await start();
  const old = await read();
  await send("PUT", { settings: old, loaded: old });
  assert.equal("loaded" in (await store.getOfferSettings(LOC)), false);
  await send("PUT", { ...old, loaded: old });
  assert.equal("loaded" in (await store.getOfferSettings(LOC)), false);
});

test("a lot finder tab left open since before the pause can't turn owner texts back on", async () => {
  await start();
  await send("PATCH", { settings: { lotFinder: { focus: "builders", autoSend: false } } });
  // The old page saves everything it loaded, to fix one neighborhood.
  const old = { enabled: true, focus: "both", autoSend: true, pockets: [{ id: "pocket-a", lat: 47.1, lng: -122.1, radiusMi: 2 }] };
  const r = await send("PATCH", { settings: { lotFinder: old } });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /owner texts are paused/i);
  let saved = await store.getOfferSettings(LOC);
  assert.equal(saved.lotFinder.focus, "builders");
  assert.equal(saved.lotFinder.autoSend, false);
  // Only the page's own Turn on, confirmed, says so in as many words.
  assert.equal((await send("PATCH", { settings: { lotFinder: { focus: "both" } }, ownersOn: true })).status, 200);
  saved = await store.getOfferSettings(LOC);
  assert.equal(saved.lotFinder.focus, "both");
  // Pausing needs no such word, and neither does a save while owners are on.
  assert.equal((await send("PATCH", { settings: { lotFinder: { focus: "both", dailyNew: 3 } } })).status, 200);
  assert.equal((await send("PATCH", { settings: { lotFinder: { focus: "builders" } } })).status, 200);
});

test("a Settings page on an old build, sending no copy of what it loaded, can't turn owner texts back on", async () => {
  await start();
  const old = await read();
  await send("PATCH", { settings: { lotFinder: { focus: "builders" } } });
  assert.equal((await send("PUT", { settings: { ...old, wholesaleFee: 21000 } })).status, 200);
  const saved = await store.getOfferSettings(LOC);
  assert.equal(saved.lotFinder.focus, "builders");
  assert.equal(saved.wholesaleFee, 21000, "the rest of the old page's save still lands");
});
