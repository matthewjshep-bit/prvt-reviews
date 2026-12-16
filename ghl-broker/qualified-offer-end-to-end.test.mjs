// qualified-offer-end-to-end.test.mjs — one house, from the agent naming it to
// our number and our letter leaving, through the code that sends them live
// (2026-12-12). The router, the underwriter, the offer engine, the float, the
// outbox scheduler, the letter and the JSON store are all the real ones. Only
// the outside world is made up: GHL is a recorder, and every web request
// (Zillow through Apify, the geocoder, the model, the page renderer) is
// answered here. A request to anywhere else fails the test.
//
// The other half is the same house with something that doesn't add up: nothing
// leaves, at all.
//
//   node --test qualified-offer-end-to-end.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qualified-offer-test-"));
delete process.env.DATABASE_URL;
process.env.AUTO_UNDERWRITE_ENABLED = "true";
process.env.CARD_SENDS_ENABLED = "true";
process.env.CARD_SERVICE_URL = "http://cardgen.test";

// A Tuesday, 11am Pacific: inside the machine's hours whatever day this runs.
const START = Date.parse("2026-10-06T18:00:00Z");
mock.timers.enable({ apis: ["Date"], now: START });

const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
const { QUEUE_CURSOR, _resetJobs } = await import("./auto-underwrite.js");
const { sendReplyDraft } = await import("./reply-agent.js");
const { sendDueDrafts } = await import("./conversation-scheduler.js");
const { _resetCompsCache } = await import("./comps-zillow.js");
const { _resetFactsCache } = await import("./rehab-scan.js");
const { _resetSiteCache } = await import("./site-context.js");
const { isDraftOnly } = await import("./shared/offer-status.js");
await store.init();
const realFetch = globalThis.fetch;
test.after(() => { globalThis.fetch = realFetch; mock.timers.reset(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const ADDRESS = "2210 Quarry Ave N, Shoreline, WA 98133";
const LAT = 47.7409, LNG = -122.3426;
const DAY = 86400000;
const near = [["2202 Quarry Ave N", 120, 60, 330], ["2220 Basalt St", -150, 90, 325], ["2301 Cobble Ave N", 200, -140, 335], ["2118 Dolomite Ct", -220, -180, 328], ["2511 Flint St", -320, 260, 240]]
  .map(([street, n, e, ppsf]) => ({ street, ppsf, lat: LAT + n / 111320, lng: LNG + e / (111320 * Math.cos((LAT * Math.PI) / 180)) }));
const addr = (street) => ({ streetAddress: street, city: "Shoreline", state: "WA", zipcode: "98133" });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const FLOAT = "Hi Dana, on 2210 Quarry Ave N based on our analysis we can likely do around AMOUNT. Is that in the realm for the seller?";
const SCAN = { summary: "Dated throughout.", items: [{ id: "paint-int", note: "scuffed walls" }], bathrooms: [{ tier: "mid", note: "original" }, { tier: "mid", note: "" }], bedrooms: [],
  areas: [{ area: "kitchen", grade: "dated", note: "" }], contents: "none", custom: [] };
const usage = { input_tokens: 10, output_tokens: 10 };

// Everything outside this process. `photosOf` is the street Zillow's listing comes back on.
function world({ photosOf = "2210 Quarry Ave N" } = {}) {
  const asked = { model: [], apify: 0, strangers: [] };
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input?.url || input);
    const body = String(init.body || "");
    if (u.includes("geocoding.geo.census.gov")) return json({ result: { addressMatches: [{ coordinates: { x: LNG, y: LAT }, matchedAddress: ADDRESS.toUpperCase() }] } });
    if (u.startsWith("http://cardgen.test")) return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { status: 200, headers: { "content-type": "image/jpeg", "x-image-width": "1080", "x-image-height": "1400" } });
    // Distinct listing photos must survive the duplicate-image check.
    if (u.includes("photos.zillowstatic.com")) return new Response(Buffer.from([0xff, 0xd8, ...Buffer.from(u), 0xff, 0xd9]), { status: 200, headers: { "content-type": "image/jpeg" } });
    if (u.includes("apify")) {
      asked.apify++;
      if (body.includes("searchUrls")) return json(body.includes("for_sale") ? [] : near.map((c, i) => ({ zpid: `z${i}`, address: `${c.street}, Shoreline, WA 98133`, livingArea: 1500,
        latLong: { latitude: c.lat, longitude: c.lng }, hdpData: { homeInfo: { zpid: `z${i}`, price: 1500 * c.ppsf, dateSold: Date.now() - (20 + i * 10) * DAY,
          livingArea: 1500, bedrooms: 3, bathrooms: 2, homeType: "SINGLE_FAMILY", latitude: c.lat, longitude: c.lng } } })));
      const wants = JSON.parse(body || "{}").addresses || [];
      const about = (street) => wants.some((a) => String(a).startsWith(street));
      return json([
        ...(about("2210 Quarry Ave N") ? [{ address: addr(photosOf), homeType: "SINGLE_FAMILY", bedrooms: 3, bathrooms: 2, livingArea: 1500, yearBuilt: 1955, lotSize: 7200,
          price: 270000, homeStatus: "FOR_SALE", description: "Original kitchen, roof near the end of its life.",
          listingPhotos: Array.from({ length: 12 }, (_, i) => ({ url: `https://photos.zillowstatic.com/fp/${i}abc-p_f.jpg` })) }] : []),
        ...near.filter((c) => about(c.street)).map((c) => ({ address: addr(c.street), yearBuilt: 1955, livingArea: 1500, bedrooms: 3, bathrooms: 2, homeType: "SINGLE_FAMILY",
          description: c.ppsf > 300 ? "Fully remodeled with a new kitchen and quartz counters. Move-in ready." : "" })),
      ]);
    }
    if (u.includes("api.anthropic.com")) {
      const p = JSON.parse(body);
      asked.model.push(p);
      if (p.stream) {
        const text = JSON.stringify(SCAN);
        const ev = (o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
        return new Response([
          ev({ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: p.model, content: [], stop_reason: null, stop_sequence: null, usage } }),
          ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
          ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
          ev({ type: "content_block_stop", index: 0 }),
          ev({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage }),
          ev({ type: "message_stop" }),
        ].join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      const offer = (await store.listOffers(LOC, { limit: 5 }))[0];
      const reply = FLOAT.replace("AMOUNT", `${Math.round((offer?.cashAmount || 0) / 1000)}k`);
      return json({ id: "m", type: "message", role: "assistant", model: p.model, stop_reason: "end_turn", usage,
        content: [{ type: "text", text: JSON.stringify({ intent: "realm_check", confidence: "high", needsHuman: false, humanReason: "", reply, summary: "Floats our number.", propertyAddress: ADDRESS, counterAmount: 0 }) }] });
    }
    if (u.includes("overpass")) return json({ elements: [] });
    if (/arcgis|fema|usgs|kingcounty|nominatim|photon|openstreetmap|census/.test(u)) return json({ features: [] });
    asked.strangers.push(new URL(u).host);
    return json({}, 404);
  };
  return asked;
}

let LOC = "";
const left = [];
const thread = [];
const client = {
  call: async (p, o = {}) => {
    const method = o.method || "GET";
    const body = typeof o.body === "string" ? JSON.parse(o.body || "{}") : o.body || {};
    if (method === "POST" && p.startsWith("/conversations/messages")) { left.push(body); return { messageId: `m${left.length}` }; }
    if (method === "GET" && /^\/contacts\/[^/?]+$/.test(p)) return { contact: { id: p.split("/").pop(), firstName: "Dana", phone: "+12065550100", email: "dana@example.com", tags: ["agent"] } };
    if (p.startsWith("/conversations/search")) return { conversations: [{ id: "v1", lastMessageDate: Date.now() }] };
    if (/^\/conversations\/[^/]+\/messages/.test(p)) return { messages: { messages: thread } };
    if (p.endsWith("/customFields")) return { customFields: [] };
    return {};
  },
};
const router = createOffersRouter({ resolveLocation: () => ({ locationId: LOC, client }), uploadDir: process.env.DATA_DIR, publicBaseUrl: "http://broker.test" });

// The switches as they are on the live account, for this path.
const SETTINGS = {
  autoPricing: { enabled: true }, aiApiKey: "sk-ant-x", apifyToken: "apify-x", autoUnderwriteMode: "engine", brickedOnDrafts: false, pricingV2: { liveA: true },
  conversationAi: {
    enabled: true, autoSend: { channels: ["sms"], minConfidence: "medium", quietHours: { start: "08:00", end: "21:00", timeZone: "America/Los_Angeles" } },
    parties: { agent: {
      autoSend: { enabled: true, intents: ["realm_check", "take_check"] }, takeCheck: { enabled: true }, realmCheck: { enabled: true, leadWhenConfident: true },
      sendOffer: { onClearUnderwrite: true, channels: ["sms"], docs: ["image", "pdf"], afterFloat: { enabled: true, silenceHours: 24 } },
    } },
  },
};
const until = async (fn, ms = 8000) => { const t0 = performance.now(); while (!(await fn())) { if (performance.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 15)); } return true; };
const tick = () => sendDueDrafts({ store, locations: [{ locationId: LOC, client }], live: true, send: sendReplyDraft, paceMs: 0, now: Date.now() });

// The agent names a house; it waits in the underwriting line, as it does past
// the day's cap, and the 15-minute tick starts it.
async function named(loc, { message = "2210 Quarry Ave N needs a roof", ...w } = {}) {
  LOC = loc; left.length = 0; thread.length = 0;
  mock.timers.setTime(START);
  _resetJobs(); _resetCompsCache(); _resetFactsCache(); _resetSiteCache();
  const asked = world(w);
  thread.push({ id: "i1", direction: "inbound", messageType: "TYPE_SMS", body: message, dateAdded: new Date(START - 3600000).toISOString() });
  await store.saveOfferSettings(LOC, SETTINGS);
  await store.createReplyDraft({ locationId: LOC, contactId: "agent-1", status: "sent", channel: "sms", inbound: message, reply: "Thanks, let me look.", createdAt: new Date(START - 3500000).toISOString(), sentAt: new Date(START - 3500000).toISOString() });
  await store.setJobCursor(LOC, QUEUE_CURSOR, { at: new Date(START).toISOString(), doc: { items: [{ contactId: "agent-1", address: ADDRESS, message, at: new Date(START - 3600000).toISOString() }] } });
  const r = await router.drainUnderwriteQueue({ client, locationId: LOC, now: START });
  assert.equal(r.started, 1, JSON.stringify(r));
  const ended = async () => (await store.listOffers(LOC, { limit: 10 })).some((o) => o.autoUnderwrite);
  assert.ok(await until(ended), "the run never finished");
  return asked;
}

test("a qualified house goes from the agent's text to our number, then our letter, through the live senders", async () => {
  const asked = await named("loc-qualified");
  const floats = async () => (await store.listReplyDrafts(LOC, { contactId: "agent-1", limit: 20 })).filter((d) => d.outbound);
  assert.ok(await until(async () => (await floats()).some((d) => d.status !== "drafting")), "no float was written");

  const [offer] = await store.listOffers(LOC, { limit: 5 });
  assert.equal(offer.status, "new");
  assert.equal(offer.autoUnderwrite.basis, "engine");
  const full = await store.getOffer(offer.id);
  assert.equal(full.pricing.grade, "A");
  assert.equal(full.cashAmount, full.pricing.open);
  assert.ok(full.cashAmount <= full.pricing.walkAway);

  const [float] = await floats();
  assert.equal(float.status, "scheduled", `${float.status}: ${float.autoSend?.reason || ""} ${(float.flags || []).join("; ")}`);
  assert.equal(left.length, 0, "nothing leaves before its time");

  mock.timers.setTime(Date.parse(float.sendAt) + 1000);
  await tick();
  assert.equal(left.length, 1, "one text");
  assert.equal(left[0].type, "SMS");
  assert.match(left[0].message, new RegExp(`${Math.round(full.cashAmount / 1000)}k`), "at the engine's opening number");
  await tick();
  assert.equal(left.length, 1, "and only once");

  // Nobody answers. A day later the written offer follows, once.
  thread.push({ id: "o1", direction: "outbound", messageType: "TYPE_SMS", body: left[0].message, dateAdded: new Date().toISOString() });
  mock.timers.setTime(Date.now() + 25 * 3600000);
  const paper = await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.now() });
  assert.equal(paper.sent, 1, JSON.stringify(paper));
  assert.equal(left.filter((m) => m.type === "SMS").length, 2);
  assert.ok(((await store.getOffer(offer.id)).sends || []).length, "the offer's own record has the send");
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.now() + 3600000 });
  assert.equal(left.filter((m) => m.type === "SMS").length, 2, "the letter goes once");
  assert.deepEqual(asked.strangers, [], "no request went anywhere this test doesn't answer");
});

test("the same house with another house's photos leaves nothing: no text, no letter, no float", async () => {
  await named("loc-conflict", { photosOf: "2212 Quarry Ave N" });
  const [offer] = await store.listOffers(LOC, { limit: 5 });
  assert.equal(isDraftOnly(await store.getOffer(offer.id)), true, "a draft for Matt");
  mock.timers.setTime(START + 2 * 3600000);
  await tick();
  mock.timers.setTime(START + 26 * 3600000);
  await tick();
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.now() });
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.now() });
  assert.deepEqual(left, [], "nothing went to the agent");
  assert.equal((await store.listReplyDrafts(LOC, { contactId: "agent-1", limit: 20 })).filter((d) => d.outbound).length, 0, "and nothing is waiting to");
});

test("the same house when the agent corrected its number leaves nothing", async () => {
  await named("loc-corrected", { message: "Sorry, 2216 not 2210 Quarry Ave N. Needs a roof" });
  mock.timers.setTime(START + 26 * 3600000);
  await tick();
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.now() });
  assert.deepEqual(left, []);
});
