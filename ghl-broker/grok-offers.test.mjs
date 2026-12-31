// grok-offers.test.mjs: offers on Grok Bot's numbers, sent by themselves (grok-offers.js).
// The router and the JSON store are the real ones; GHL is a recorder. Invented people and houses.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "grok-offers-test-"));
delete process.env.DATABASE_URL;
process.env.AUTO_UNDERWRITE_ENABLED = "true";
process.env.CARD_SENDS_ENABLED = "true";
process.env.CARD_SERVICE_URL = "http://cardgen.test";

// A Tuesday, 11am Pacific: inside the machine's hours whatever day this runs.
const START = Date.parse("2026-10-06T18:00:00Z");
const HOUR = 3600000, DAY = 24 * HOUR;
mock.timers.enable({ apis: ["Date"], now: START });

const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
const { recordEvent } = await import("./contact-record.js");
await store.init();

const realFetch = globalThis.fetch;
test.after(() => { globalThis.fetch = realFetch; mock.timers.reset(); server.closeAllConnections(); server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bought = [];          // every paid request: Apify, the model, Bricked, RentCast
let modelSays = "Sounds good.";
const asked = [];           // what the model was shown
let modelReads = {};        // what the model made of their text, over the plain answer
globalThis.fetch = async (input, init = {}) => {
  const u = String(input?.url || input);
  if (u.startsWith("http://127.0.0.1:")) return realFetch(input, init);
  if (u.includes("geocoding.geo.census.gov")) return json({ result: { addressMatches: [] } });
  if (u.startsWith("http://cardgen.test")) return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { status: 200, headers: { "content-type": "image/jpeg", "x-image-width": "1080", "x-image-height": "1400" } });
  if (/anthropic|apify|bricked|rentcast|realestateapi/i.test(u)) bought.push(new URL(u).host);
  if (u.includes("anthropic")) asked.push(String(init.body || ""));
  if (u.includes("anthropic")) return json({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: "text", text: JSON.stringify({ intent: "realm_check", confidence: "high", needsHuman: false, humanReason: "", reply: modelSays, summary: "", propertyAddress: "", counterAmount: 0, turnedDown: false, by: "nobody", why: "", mobileHome: false, missedRepairs: "", ...modelReads }) }] });
  return json({ features: [], elements: [] });
};

let LOC = "";
let who = { tags: ["agent"] };
const left = [];            // everything that reached the agent
const thread = [];
const client = {
  call: async (p, o = {}) => {
    const method = o.method || "GET";
    const body = typeof o.body === "string" ? JSON.parse(o.body || "{}") : o.body || {};
    if (method === "POST" && p.startsWith("/conversations/messages")) { left.push(body); return { messageId: `m${left.length}` }; }
    if (method === "GET" && /^\/contacts\/[^/?]+$/.test(p)) return { contact: { id: p.split("/").pop(), firstName: "Dana", phone: "+12065550100", email: "dana@example.com", ...who } };
    if (p.startsWith("/conversations/search")) return { conversations: [{ id: "v1", lastMessageDate: Date.now() }] };
    if (/^\/conversations\/[^/]+\/messages/.test(p)) return { messages: { messages: thread } };
    if (p.endsWith("/customFields")) return { customFields: [] };
    return {};
  },
};
const router = createOffersRouter({ resolveLocation: () => ({ locationId: LOC, client }), uploadDir: process.env.DATA_DIR, publicBaseUrl: "http://broker.test" });
const app = express();
app.use(express.json());
app.use("/offers", router);
const server = app.listen(0);
const api = async (method, p, body) => {
  const r = await realFetch(`http://127.0.0.1:${server.address().port}/offers${p}`, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
};

// Production, 2026-12-16: the engine live, Bricked on and sending, every
// follow-through on, and no autoPricing key at all.
const PROD = {
  aiApiKey: "sk-ant-x", apifyToken: "apify-x", brickedApiKey: "bk", autoUnderwriteMode: "engine",
  // The walk-away answers the engine's own counters by itself (pricingV2.walkaway).
  pricingV2: { liveA: true, liveB: "live", walkaway: true }, brickedOnDrafts: true, brickedSendsConfident: true,
  conversationAi: {
    enabled: true, ai: { batchMachineDrafts: false }, autoSend: { channels: ["sms"], minConfidence: "medium", quietHours: { start: "08:00", end: "21:00", timeZone: "America/Los_Angeles" } },
    driver: { timers: { enabled: true }, promises: { enabled: true } },
    parties: { agent: {
      autoSend: { enabled: true, intents: ["realm_check", "take_check"] }, takeCheck: { enabled: true }, realmCheck: { enabled: true, leadWhenConfident: true },
      followUp: { enabled: true }, passNote: { enabled: true },
      requote: { enabled: true, maxPerOffer: 1, maxArvLiftPct: 10, maxRepairCutPct: 25 },
      sendOffer: { onClearUnderwrite: true, channels: ["sms"], docs: ["image", "pdf"], afterFloat: { enabled: true, silenceHours: 24 } },
      counterBand: { enabled: true, dailyCap: 2, acceptance: true, maxAmount: 0 }, counterHold: { enabled: true, checkIns: 2, callWithinPct: 10 },
    } },
  },
};
const { sendGrokOffers, threadHold } = await import("./grok-offers.js");
const ON = { ...PROD, maoPctOfArv: 75, underwriteMode: "mao", wholesaleFee: 15000, grokOffers: { enabled: true, since: new Date(START - DAY).toISOString() } };

let n = 0;
async function fresh(settings = PROD) {
  LOC = `loc-ap-${++n}`; who = { tags: ["agent"] };
  left.length = 0; thread.length = 0; bought.length = 0; modelReads = {};
  mock.timers.setTime(START);
  await store.saveOfferSettings(LOC, settings);
  return LOC;
}
const saved = () => store.getOfferSettings(LOC);
const rows = () => store.listOffers(LOC, { limit: 50 });
const said = (inbound, over = {}) => (thread.push({ id: `s${thread.length}`, direction: "inbound", messageType: "TYPE_SMS", body: inbound, dateAdded: over.createdAt || new Date(START - 2 * HOUR).toISOString() }), store.createReplyDraft({ locationId: LOC, contactId: "a1", party: "agent", status: "sent", channel: "sms", inbound, reply: "Thanks, let me look.",
  createdAt: new Date(START - 2 * HOUR).toISOString(), sentAt: new Date(START - 2 * HOUR).toISOString(), ...over }));
const ADDRESS = "2210 Quarry Ave N, Shoreline, WA 98133";


let k = 0;
const drafted = (over = {}) => store.createOffer({ locationId: LOC, contactId: "a1", contactName: "Dana Invented", address: ADDRESS, status: "draft", cashAmount: null, createdAt: new Date(START - HOUR).toISOString(),
  autoUnderwrite: { jobId: `g-${++k}`, held: ["ready for your comps — you price it"], draftOnly: true, message: "2210 Quarry Ave N needs a roof", startedAt: new Date(START - HOUR).toISOString() },
  draft: { inputs: { address: ADDRESS, askingPrice: 0 }, grok: { jobId: "v1", arv: 500000, rehab: 60000, offer: 300000, listPrice: 0 } }, ...over });
const grok = (over) => ({ inputs: { address: ADDRESS }, grok: { jobId: "v1", arv: 500000, rehab: 60000, offer: 300000, listPrice: 0, ...over } });
const go = (over = {}) => router.sendGrokOffers({ client, locationId: LOC, now: Date.now(), ...over });
const texts = () => left.filter((m) => m.type === "SMS"), emails = () => left.filter((m) => m.type === "Email");

test("Grok's numbers sat on the draft; now the offer goes by text and email with the image, once", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted();
  const r = await go();
  assert.equal(r.sent, 1, JSON.stringify(r));
  const o = await store.getOffer(d.id);
  assert.deepEqual([o.status, o.cashAmount], ["sent", 300000]); // 75% of 500k, less 60k and the 15k fee
  assert.deepEqual([texts().length, emails().length], [1, 1]);
  assert.deepEqual(texts()[0].attachments, [o.imageUrl]);
  assert.ok(emails()[0].attachments.includes(o.imageUrl) && emails()[0].attachments.includes(o.pdfUrl));
  assert.equal(o.approved, undefined, "a machine's send isn't your approval");
  await go();
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.now() });
  assert.equal(left.length, 2, "and not again");
});

test("off, which is how it ships, nothing is priced or sent, and a page can't backdate it", async () => {
  await fresh(PROD);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted();
  assert.equal((await go()).off, true);
  assert.equal((await go({ ids: [d.id] })).off, true);
  assert.equal((await store.getOffer(d.id)).status, "draft");
  mock.timers.setTime(START + HOUR);
  await api("PATCH", "/settings", { grokOffers: { enabled: true, since: "2020-01-01T00:00:00Z" } });
  assert.deepEqual((await saved()).grokOffers, { enabled: true, since: new Date(START + HOUR).toISOString() });
  assert.deepEqual((await go()).rows, [], "a draft from before it went on waits");
  assert.equal(left.length, 0);
  assert.equal((await go({ ids: [d.id] })).sent, 1, "until you name it");
});

test("the older houses you asked for sat there because they came in before the switch", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  const before = async () => { mock.timers.setTime(START - 20 * DAY); const o = await drafted(); mock.timers.setTime(START); return o; };
  const d = await before();
  assert.equal((await go()).sent, 0);
  await api("PATCH", "/settings", { grokOffers: { older: true } });
  assert.deepEqual((await saved()).grokOffers, { ...ON.grokOffers, older: true }, "the start date stays");
  assert.equal((await go()).sent, 1);
  assert.equal((await store.getOffer(d.id)).status, "sent");
  // The same checks hold an older one: no reply from them, no offer.
  await fresh({ ...ON, grokOffers: { ...ON.grokOffers, older: true } });
  await before();
  assert.match((await go()).rows[0].why, /never replied/);
  assert.equal(left.length, 0);
});

test("a house closed only for going quiet reopens as its offer goes; one we passed on stays closed", async () => {
  await fresh({ ...ON, grokOffers: { ...ON.grokOffers, older: true } });
  await said("2210 Quarry Ave N needs a roof");
  const retired = { by: "held-sweep", reason: "held 14 days and nothing since", at: new Date(START - DAY).toISOString() };
  const quiet = { passReason: { code: "quiet", by: "held-sweep" }, passNote: { status: "off" } };
  const d = await drafted({ status: "we_passed", retired, ...quiet, statusNote: "closed out", statusHistory: [{ status: "we_passed", ts: retired.at }] });
  mock.timers.tick(60000);
  const twin = await drafted({ status: "we_passed", retired, address: "2210 Quarry Ave N, Shoreline, WA", draft: { inputs: {} } });
  mock.timers.tick(60000);
  const no = await drafted({ status: "we_passed", retired: { ...retired, reason: "we passed on this house" }, address: "10 Quarry Ave N, Shoreline, WA 98133" });
  const told = await drafted({ status: "we_passed", retired, passReason: quiet.passReason, passNote: { status: "sent" }, address: "12 Quarry Ave N, Shoreline, WA 98133" });
  const r = await go();
  assert.equal(r.sent, 1, JSON.stringify(r));
  const o = await store.getOffer(d.id);
  assert.deepEqual([o.status, o.cashAmount, o.retired, o.passReason, o.statusNote || ""], ["sent", 300000, undefined, undefined, ""]);
  assert.equal(o.statusHistory[0].status, "we_passed", "the history keeps the close");
  for (const x of [twin, no, told]) assert.equal((await store.getOffer(x.id)).status, "we_passed");
  await go();
  assert.equal(texts().length, 1);
});

test("an agent we told we're passing gets an offer only when a person presses Send on it", async () => {
  await fresh({ ...ON, grokOffers: { ...ON.grokOffers, older: true } });
  await said("2210 Quarry Ave N needs a roof");
  const told = { status: "we_passed", retired: { by: "held-sweep", reason: "held 14 days and nothing since", at: new Date(START - DAY).toISOString() },
    passReason: { code: "quiet", by: "held-sweep" }, passNote: { status: "sent", sentAt: new Date(START - DAY).toISOString() } };
  const d = await drafted(told);
  const bare = await drafted({ ...told, address: "12 Quarry Ave N, Shoreline, WA 98133", draft: { inputs: {} } });
  const list = async () => (await api("GET", "/automations/another-look")).body;
  assert.equal((await list()).waiting, 2, "not until its thread is read");
  assert.equal((await go()).sent, 0);

  modelReads = { turnedDown: true, by: "them", why: "it sold" };
  assert.equal((await router.readAnotherLooks({ client, locationId: LOC })).read, 1);
  assert.match((await list()).held[0].why, /agent already said no: it sold/);
  assert.match(asked.at(-1), /That one note is not a no/);
  assert.equal((await router.readAnotherLooks({ client, locationId: LOC })).read, 0, "once, until they write again");

  modelReads = {};
  mock.timers.tick(60000);
  await said("2210 Quarry Ave N is still available", { createdAt: new Date().toISOString() });
  await router.readAnotherLooks({ client, locationId: LOC });
  const l = await list();
  assert.deepEqual([l.ready.length, l.held.length, l.waiting], [1, 0, 1]);
  assert.equal(l.ready[0].amount, 300000);
  assert.match(l.ready[0].message, /^Hi Dana, we took another look at 2210 Quarry Ave N .*300k/);
  assert.equal(left.length, 0, "nothing has left");

  const send = (body) => api("POST", `/automations/another-look/${d.id}/send`, body);
  assert.equal((await send({ amount: 310000, message: "x" })).status, 409, "only the number they saw");
  assert.equal(left.length, 0);
  const [a, b] = await Promise.all([send({ amount: 300000, message: "my own words" }), send({ amount: 300000, message: "my own words" })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409], JSON.stringify([a.body, b.body]));
  assert.deepEqual([texts().length, emails().length], [1, 1]);
  assert.match(texts()[0].message, /^my own words/);
  const o = await store.getOffer(d.id);
  assert.deepEqual([o.status, o.cashAmount, o.approved?.amount, o.passNote, o.retired], ["sent", 300000, 300000, undefined, undefined]);
  assert.equal((await list()).ready.length, 0);

  await api("POST", `/automations/another-look/${bare.id}/leave`);
  assert.equal((await list()).waiting, 0);
  assert.equal((await store.getOffer(bare.id)).status, "we_passed");
});

// Matt, 2026-12-30: "the conversational ai should just send these". settings.grokOffers.anotherLook.
const LOOK = { ...ON, grokOffers: { ...ON.grokOffers, older: true, anotherLook: true } };
const TOLD = { status: "we_passed", retired: { by: "held-sweep", reason: "held 14 days and nothing since", at: new Date(START - DAY).toISOString() },
  passReason: { code: "quiet", by: "held-sweep" }, passNote: { status: "sent", sentAt: new Date(START - DAY).toISOString() } };
const readLooks = () => router.readAnotherLooks({ client, locationId: LOC });
const sendLooks = () => router.sendAnotherLooks({ client, locationId: LOC, now: Date.now() });
const looks = async () => (await api("GET", "/automations/another-look")).body;

test("another-look text is the one sent, and it is sent once", async () => {
  await fresh(LOOK);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted(TOLD);
  assert.equal((await sendLooks()).sent, 0, "not before its thread is read");
  await readLooks();
  const r = await sendLooks();
  assert.equal(r.sent, 1, JSON.stringify(r));
  assert.deepEqual([texts().length, emails().length], [1, 1]);
  assert.equal(texts()[0].message, "Hi Dana, we took another look at 2210 Quarry Ave N and can make an offer after all. Here's our letter of intent on it: 300k, close on your timeline. Letter's attached. Let me know what the seller thinks.");
  assert.match(emails()[0].html, /we took another look at 2210 Quarry Ave N/);
  const o = await store.getOffer(d.id);
  assert.deepEqual([o.status, o.cashAmount, o.passNote, o.retired], ["sent", 300000, undefined, undefined]);
  assert.deepEqual(texts()[0].attachments, [o.imageUrl]);
  assert.ok(emails()[0].attachments.includes(o.pdfUrl));
  assert.equal(o.approved, undefined, "a machine's send isn't your approval");
  assert.ok(o.grokOffer.anotherLook && o.grokOffer.sentAt);
  await readLooks();
  await sendLooks();
  await go();
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.now() });
  assert.equal(left.length, 2, "and not again");
  assert.deepEqual([(await looks()).ready.length, (await looks()).auto], [0, true]);
});

test("with the switch off an agent we told we're passing still gets nothing by itself", async () => {
  await fresh({ ...ON, grokOffers: { ...ON.grokOffers, older: true } });
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted(TOLD);
  await readLooks();
  assert.deepEqual([(await looks()).ready.length, (await looks()).auto], [1, false]);
  assert.equal((await sendLooks()).off, true);
  assert.equal(left.length, 0);
  assert.equal((await store.getOffer(d.id)).status, "we_passed");
  // The switch is saved like the others.
  await api("PATCH", "/settings", { grokOffers: { anotherLook: true } });
  assert.deepEqual((await saved()).grokOffers, { ...ON.grokOffers, older: true, anotherLook: true });
  await api("PATCH", "/settings", { grokOffers: { older: true, anotherLook: false } });
  assert.equal((await sendLooks()).off, true);
  assert.equal(left.length, 0);
});

// 2026-12-31: the box only worked with "Older houses too" ticked, and that one also sends every
// draft from before the switch (91 that day, a builder's permitted site among them). So the 3
// another-look offers that were ready could not go without the other 91 coming along.
test("another-look offers go with only their own box ticked, and an older draft and a house that went quiet stay where they are", async () => {
  await fresh({ ...ON, grokOffers: { ...ON.grokOffers, anotherLook: true } });
  await said("2210 Quarry Ave N needs a roof");
  mock.timers.setTime(START - 20 * DAY);
  const old = await drafted({ address: "856 Quarry Ave N, Shoreline, WA 98133", draft: grok() });
  mock.timers.setTime(START);
  const quiet = await drafted({ status: "we_passed", address: "10 Quarry Ave N, Shoreline, WA 98133", retired: TOLD.retired, passReason: TOLD.passReason, passNote: { status: "off" } });
  const d = await drafted(TOLD);
  await readLooks();
  assert.deepEqual([(await looks()).ready.length, (await looks()).auto], [1, true]);
  const r = await sendLooks();
  assert.equal(r.sent, 1, JSON.stringify(r));
  assert.match(texts()[0].message, /we took another look at 2210 Quarry Ave N/);
  assert.equal((await store.getOffer(d.id)).status, "sent");
  // The ordinary pass, which is what "Older houses too" widens: neither house is even looked at.
  const pass = await go();
  assert.equal(pass.sent, 0, JSON.stringify(pass));
  for (const x of [old, quiet]) assert.ok(!pass.rows.some((row) => row.id === x.id), "not in line");
  assert.deepEqual([(await store.getOffer(old.id)).status, (await store.getOffer(quiet.id)).status], ["draft", "we_passed"]);
  assert.deepEqual([texts().length, emails().length], [1, 1]);
  // Unticked again, nothing more goes by itself.
  await api("PATCH", "/settings", { grokOffers: { anotherLook: false } });
  assert.equal((await sendLooks()).off, true);
});

test("they wrote since the thread was read: nothing goes until it is read again", async () => {
  await fresh(LOOK);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted(TOLD);
  await readLooks();
  mock.timers.tick(60000);
  await said("2210 Quarry Ave N went pending yesterday", { createdAt: new Date().toISOString() });
  const r = await sendLooks();
  assert.deepEqual([r.sent, left.length], [0, 0], JSON.stringify(r));
  assert.equal((await store.getOffer(d.id)).status, "we_passed");
  modelReads = { turnedDown: true, by: "them", why: "it went pending" };
  await readLooks();
  assert.equal((await sendLooks()).sent, 0);
  assert.equal((await looks()).held.length, 1);
  assert.equal(left.length, 0, "their no keeps the close");
});

test("an offer that was made but didn't send is tried again with the another-look words, never the ordinary text", async () => {
  await fresh(LOOK);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted(TOLD);
  await readLooks();
  const call = client.call;
  client.call = async (p, o) => { if (p.startsWith("/conversations/search")) throw new Error("ghl is down"); return call(p, o); };
  try {
    assert.equal((await sendLooks()).sent, 0);
    const made = await store.getOffer(d.id);
    assert.deepEqual([made.status, made.cashAmount, made.grokOffer.stopped, left.length], ["new", 300000, undefined, 0]);
    const g = await go();
    assert.match(g.rows.find((x) => x.id === d.id).why, /another-look text/);
    assert.equal((await sendLooks()).sent, 0, "still unread");
    assert.equal((await store.getOffer(d.id)).grokOffer.stopped, undefined);
  } finally { client.call = call; }
  assert.equal((await go()).sent, 0);
  assert.equal(left.length, 0, "the ordinary sender leaves it alone");
  assert.equal((await sendLooks()).sent, 1);
  assert.match(texts()[0].message, /^Hi Dana, we took another look at 2210 Quarry Ave N/);
  await sendLooks();
  assert.equal(left.length, 2);

  // A week of that, and it stops trying: "not sent" on Offers, with the reason.
  await fresh(LOOK);
  await said("2210 Quarry Ave N needs a roof");
  const w = await drafted(TOLD);
  await readLooks();
  client.call = async (p, o) => { if (p.startsWith("/conversations/search")) throw new Error("ghl is down"); return call(p, o); };
  try { await sendLooks(); } finally { client.call = call; }
  mock.timers.setTime(START + 8 * DAY);
  assert.equal((await sendLooks()).sent, 0);
  assert.match((await store.getOffer(w.id)).grokOffer.stopped, /a week went by/);
  assert.deepEqual((await sendLooks()).rows, []);
  assert.equal(left.length, 0);
});

test("the house was closed twice for the same agent, and the second close gets no second offer", async () => {
  await fresh(LOOK);
  await said("2210 Quarry Ave N needs a roof");
  const a = await drafted(TOLD);
  mock.timers.tick(60000);
  const b = await drafted({ ...TOLD, address: "2210 Quarry Ave N, Shoreline, WA", autoUnderwrite: { jobId: "g-twin", held: [], draftOnly: true, message: "2210 Quarry Ave N needs a roof", startedAt: new Date(START - HOUR).toISOString() } });
  await readLooks();
  assert.equal((await sendLooks()).sent, 1);
  await readLooks();
  assert.equal((await sendLooks()).sent, 0);
  assert.equal(left.length, 2, "one text and one email");
  const after = await Promise.all([a, b].map((x) => store.getOffer(x.id)));
  assert.deepEqual(after.map((o) => o.status).sort(), ["sent", "we_passed"]);
  assert.equal((await looks()).ready.length, 0);
});

test("someone who opted out, or who you stopped the bot on, keeps the close", async () => {
  await fresh(LOOK);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted(TOLD);
  await readLooks();
  who = { tags: ["agent"], dnd: true };
  assert.equal((await sendLooks()).sent, 0);
  assert.equal((await store.getOffer(d.id)).status, "we_passed");
  assert.match((await looks()).held[0].why, /asked us to stop/);

  await fresh(LOOK);
  await said("2210 Quarry Ave N needs a roof");
  const s = await drafted(TOLD);
  await readLooks();
  await recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "drive_stopped", at: new Date().toISOString(), source: "app" });
  assert.match((await sendLooks()).rows[0].why, /stopped the bot/);
  assert.equal((await store.getOffer(s.id)).status, "we_passed");
  assert.equal(left.length, 0);
  await recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "drive_resumed", at: new Date(Date.now() + 1000).toISOString(), source: "app" });
  mock.timers.tick(2000);
  assert.equal((await sendLooks()).sent, 1, "Resume lets it go");
});

test("after hours an another-look offer waits for the morning", async () => {
  await fresh(LOOK);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted(TOLD);
  await readLooks();
  mock.timers.setTime(START + 13 * HOUR); // midnight
  assert.match((await sendLooks()).closed, /hours/);
  assert.equal((await store.getOffer(d.id)).status, "we_passed");
  mock.timers.setTime(START + 24 * HOUR);
  assert.equal((await sendLooks()).sent, 1);
});

test("a reply on its way held an another-look row for good; now it is looked at again once the reply has gone", async () => {
  await fresh(LOOK);
  const waiting = await said("2210 Quarry Ave N needs a roof", { status: "scheduled", sentAt: null });
  await drafted(TOLD);
  await readLooks();
  assert.deepEqual([(await looks()).held.length, (await sendLooks()).sent], [0, 0]);
  await store.updateReplyDraft(waiting.id, { ...waiting, status: "sent", sentAt: new Date().toISOString() });
  await readLooks();
  assert.equal((await sendLooks()).sent, 1);
});

test("a bot reply nobody sent held the offer for days; only one about to leave holds it now", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof", { status: "scheduled", sentAt: null });
  await drafted();
  assert.match((await go()).rows[0].why, /on its way/);
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof", { status: "draft", sentAt: null });
  await drafted();
  assert.equal((await go()).sent, 1);
});

test("an offer that was stopped goes when a person names it, once, and never by itself", async () => {
  await fresh(ON);
  who = { tags: ["agent"], dnd: true };
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted();
  await go();
  assert.ok((await store.getOffer(d.id)).grokOffer.stopped);
  mock.timers.tick(HOUR);
  assert.equal((await go({ ids: [d.id] })).sent, 0, "still opted out");
  assert.ok((await store.getOffer(d.id)).grokOffer.stopped);
  who = { tags: ["agent"] };
  assert.equal((await go()).sent, 0);
  assert.equal((await go({ ids: [d.id] })).sent, 1);
  const o = await store.getOffer(d.id);
  assert.deepEqual([o.status, o.grokOffer.stopped], ["sent", undefined]);
  await go({ ids: [d.id] });
  assert.equal(texts().length, 1);
});

test("a dry run lists what would go and sends nothing", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted();
  const r = await api("POST", "/automations/grok-offers", { ids: [d.id] });
  assert.deepEqual([r.body.dryRun, r.body.rows[0].go, r.body.rows[0].amount], [true, true, 300000]);
  assert.equal((await api("POST", "/automations/grok-offers", { dryRun: false })).status, 400);
  assert.equal(left.length, 0);
  assert.equal((await store.getOffer(d.id)).status, "draft");
});

test("the drafts that aren't Grok's to price stay drafts", async () => {
  const cases = {
    "no rehab": { draft: grok({ rehab: null }) },
    "no ARV": { draft: grok({ arv: null }) },
    "nothing to offer": { draft: grok({ arv: 90000 }) },
    "over their asking price": { draft: { ...grok(), inputs: { address: ADDRESS, askingPrice: 290000 } } },
    "you've started": { draft: { ...grok(), letterTerms: [], inputs: { address: ADDRESS, arv: "480,000" } } },
    "luxury": { asset: { type: "sfr", lane: "luxury" } },
    "no town": { address: "2210 Quarry Ave N" },
    "land": { autoUnderwrite: { jobId: "x", message: "both are development sites" } },
  };
  for (const [name, over] of Object.entries(cases)) {
    await fresh(ON);
    await said("2210 Quarry Ave N needs a roof");
    const d = await drafted(over);
    const r = await go();
    assert.equal(r.sent, 0, name);
    assert.ok(r.rows[0].why, name);
    assert.equal((await store.getOffer(d.id)).status, "draft", name);
    assert.equal(left.length, 0, name);
  }
});

test("an agent who never wrote back, opted out, or called the house done gets no offer", async () => {
  await fresh(ON);
  await drafted();
  assert.match((await go()).rows[0].why, /never replied/);
  await fresh(ON);
  await said("2210 Quarry Ave N is turnkey, fully remodeled");
  await drafted();
  assert.equal((await go()).sent, 0);
  await fresh(ON);
  who = { tags: ["agent"], dnd: true };
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted();
  assert.equal((await go()).sent, 0);
  assert.equal(left.length, 0);
  assert.ok((await store.getOffer(d.id)).grokOffer.stopped, "and it says why");
});

test("we had told the agent no in a text typed by hand, and the offer was ready to go anyway", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted();
  const at = (h) => new Date(START - h * HOUR).toISOString();
  thread.push({ id: "t1", direction: "inbound", messageType: "TYPE_SMS", body: "2210 Quarry Ave N needs a roof, bank says a short sale is fine", dateAdded: at(3) },
    { id: "t2", direction: "outbound", messageType: "TYPE_SMS", body: "We leave short sales alone", dateAdded: at(2) });
  modelReads = { turnedDown: true, by: "us", why: "we don't do short sales" };
  const r = await go();
  assert.equal(r.sent, 0, JSON.stringify(r));
  assert.match(r.rows[0].why, /we already said no/);
  assert.equal((await store.getOffer(d.id)).status, "draft");
  assert.match(asked.at(-1), /leave short sales alone/, "it read what was typed, not only the bot's drafts");
  assert.match(asked.at(-1), /2210 Quarry Ave N/);
  // The answer is kept: the next tick doesn't pay to read the same thread.
  const paid = bought.length;
  assert.equal((await go()).sent, 0);
  assert.equal(bought.length, paid);
  // They write again, so it is read again.
  mock.timers.setTime(START + HOUR);
  await said("2210 Quarry Ave N: the short sale is off, still want it?", { createdAt: new Date(START + HOUR / 2).toISOString() });
  modelReads = {};
  assert.equal((await go()).sent, 1);
});

test("Grok priced a single-wide, and we don't buy mobile homes", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  await drafted({ draft: grok({ notes: "Cosmetic refresh of a 1975 single-wide: paneling, kitchen, bath." }) });
  assert.match((await go()).rows[0].why, /mobile home/);
  // Only the thread says so.
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  await drafted();
  modelReads = { mobileHome: true };
  assert.match((await go()).rows[0].why, /mobile home/);
  assert.equal(left.length, 0);
});

test("the agent said it needs a roof and electrical, and Grok's rehab was for paint", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a new roof and electrical");
  const d = await drafted({ draft: grok({ rehab: 15000, notes: "Cosmetic paint and touch-ups; the roof looks fine." }) });
  modelReads = { missedRepairs: "new roof and electrical" };
  const r = await go();
  assert.equal(r.sent, 0);
  assert.match(r.rows[0].why, /repairs Grok didn't count: new roof and electrical/);
  assert.match(asked.at(-1), /the roof looks fine/, "it read what Grok's number covers");
  assert.equal((await store.getOffer(d.id)).status, "draft");
});

test("a thread nobody could read sends nothing, and it goes once it can be", async () => {
  for (const broken of [{ turnedDown: null }, { by: "someone" }, { mobileHome: null }, { missedRepairs: null }]) {
    await fresh(ON);
    await said("2210 Quarry Ave N needs a roof");
    const d = await drafted();
    modelReads = broken;
    assert.equal((await go()).sent, 0);
    assert.equal((await store.getOffer(d.id)).status, "draft");
    assert.equal(left.length, 0);
    modelReads = {};
    assert.equal((await go()).sent, 1);
  }
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  await drafted();
  thread.length = 0;
  assert.equal((await go()).sent, 0, "an empty thread is a failed read");
  await fresh({ ...ON, aiApiKey: "" });
  await said("2210 Quarry Ave N needs a roof");
  await drafted();
  assert.equal((await go()).sent, 0, "no key, no reading, no offer");
});

test("after hours nothing is published, and it goes in the morning", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted();
  mock.timers.setTime(START + 13 * HOUR); // midnight
  assert.match((await go()).closed, /hours/);
  assert.equal((await store.getOffer(d.id)).status, "draft");
  mock.timers.setTime(START + 24 * HOUR);
  assert.equal((await go()).sent, 1);
});

test("a daily limit held ready offers back; now one goes to an agent each pass until all have gone", async () => {
  await fresh({ ...ON, grokOffers: { ...ON.grokOffers, dailyCap: 1 } }); // a limit saved before does nothing
  await said("four houses for you");
  for (const n of [10, 20, 30, 40]) await drafted({ address: `${n} Quarry Ave N, Shoreline, WA 98133` });
  assert.deepEqual([(await go()).sent, (await go()).sent, (await go()).sent, (await go()).sent, (await go()).sent], [1, 1, 1, 1, 0]);
});

test("a house that already has an offer, or one we passed on, is left alone", () => {
  const offer = { id: "d", address: ADDRESS };
  const drafts = [{ inbound: "needs a roof", party: "agent", status: "sent", createdAt: "2026-10-06T10:00:00Z" }];
  for (const status of ["sent", "we_passed", "unavailable", "new"]) assert.match(threadHold({ drafts, offer, book: [{ id: "o", address: "2210 Quarry Ave N, Shoreline", status }] }).why, /already/);
  assert.equal(threadHold({ drafts, offer, book: [{ id: "o", address: "99 Quarry Ave N, Shoreline, WA", status: "sent" }] }), null);
  assert.match(threadHold({ drafts: [{ ...drafts[0], inbound: "2210 is a tear down, sell to a builder" }], offer }).why, /land/);
  assert.equal(threadHold({ drafts: [{ ...drafts[0], status: "scheduled" }], offer }).wait, true);
});

test("an offer went out over the Zillow asking price because nobody had told the app what it was", async () => {
  // 300,000 by the formula each time.
  const one = async (over, settings = ON) => {
    await fresh(settings);
    await said("2210 Quarry Ave N needs a roof");
    const d = await drafted({ draft: grok(over) });
    const r = await go();
    return { r, why: r.rows[0].why, o: await store.getOffer(d.id) };
  };
  const over = await one({ listPrice: 280000 });
  assert.match(over.why, /above the \$280,000 list price/);
  const inNotes = await one({ listPrice: undefined, notes: "Rough 1918 home (listed $280K, 14 photos)." });
  assert.match(inNotes.why, /above the \$280,000 list price/);
  const unknown = await one({ listPrice: undefined, notes: "Dated kitchen." });
  assert.match(unknown.why, /asking price/);
  assert.equal(left.length, 0);

  const near = await one({ listPrice: 310900 });
  assert.equal(near.r.sent, 1, near.why);
  assert.equal(near.o.cashAmount, 279500, "90% of their price, not our 300,000");
  assert.match(texts()[0].message, /279[,.]?5/);
  const far = await one({ listPrice: 450000 });
  assert.equal(far.o.cashAmount, 300000);
});

test("the agent's ask and Zillow's price differ; the offer stays under the lower one", async () => {
  await fresh(ON);
  await said("2210 Quarry Ave N needs a roof");
  await drafted({ draft: { ...grok({ listPrice: 320000 }), inputs: { address: ADDRESS, askingPrice: 400000 } } });
  assert.equal((await go()).sent, 1);
  assert.equal((await rows())[0].cashAmount, 288000);
});

test("an offer made before the rule and stopped on its way is checked against the asking price too", async () => {
  await fresh(ON);
  who = { tags: ["agent"], dnd: true };
  await said("2210 Quarry Ave N needs a roof");
  const d = await drafted();
  await go();
  who = { tags: ["agent"] };
  const o = await store.getOffer(d.id);
  await store.updateOffer(d.id, { ...o, snapshot: { ...o.snapshot, grok: { ...o.snapshot.grok, listPrice: 280000 } } });
  const r = await go({ ids: [d.id] });
  assert.equal(r.sent, 0);
  assert.match(r.rows[0].why, /list price/);
  assert.equal(left.length, 0);
});
