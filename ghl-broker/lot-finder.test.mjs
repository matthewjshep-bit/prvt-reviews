// lot-finder.test.mjs — the luxury teardown lane's day: off until switched
// on, a dry run that spends and writes nothing, the parcels pulled and the
// owners traced through stubbed APIs, imports dry until the broker allows
// them, the first text a draft until every switch is on, and a homeowner's
// reply held for Matt. Names, addresses and phones are made up.
//
//   node --test lot-finder.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lot-finder-test-"));
process.env.DATA_DIR = DIR;
delete process.env.DATABASE_URL;
delete process.env.OWNER_SMS_ENABLED;
delete process.env.OUTREACH_IMPORTS_ENABLED;

const { store } = await import("./store.js");
const { recordEvent } = await import("./contact-record.js");
const { runLotFinder, maybeRunLotFinder, getLotFinderJob, _resetJobs, CURSOR_NAME } = await import("./lot-finder.js");
const { handsOffReason } = await import("./reply-agent.js");
await store.init();
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

// Tuesday 2026-11-24, 10:05am Pacific.
const T0 = Date.parse("2026-11-24T18:05:00Z");
const pocket = { id: "clyde-hill", name: "Clyde Hill", address: "1 Lake Washington Blvd, Clyde Hill, WA", lat: 47.63, lng: -122.21, radiusMiles: 1, lotSqftMin: 30000, yearBuiltMax: 1980, yearsOwnedMin: 5, bandLo: 1900000, bandHi: 2300000, enabled: true };
const ON = (over = {}) => ({ compsApiKey: "rapi-key", tracerfyApiKey: "trace-key", conversationAi: { enabled: true },
  // The one-at-a-time lookup for these tests (fetchStub answers it); the batch
  // trace has its own test below.
  // The paid PropertySearch for these tests (fetchStub answers it); the county
  // source has its own tests below.
  // Owners on for these tests: the lane ships builders-only since 2026-12-01 (its own test below).
  lotFinder: { enabled: true, focus: "both", dryRun: false, traceVia: "lookup", parcelSource: "realestateapi", pockets: [pocket], ...over } });

const parcels = [
  { id: 1001, address: { street: "9 Lakeview Ln", city: "Clyde Hill", state: "WA", zip: "98004" }, owner1FirstName: "Pat", owner1LastName: "Example", yearBuilt: 1962, lotSquareFeet: 34000, squareFeet: 2300, lastSaleDate: "2009-05-01", lastSaleAmount: "900000" },
  { id: 1002, address: { street: "11 Lakeview Ln", city: "Clyde Hill", state: "WA", zip: "98004" }, companyName: "Lakeview Holdings LLC", yearBuilt: 1971, lotSquareFeet: 36000 },
  { id: 1003, address: { street: "4 Ridge Rd", city: "Clyde Hill", state: "WA", zip: "98004" }, owner1FirstName: "Sam", owner1LastName: "Sample", yearBuilt: 1968, lotSquareFeet: 31000 },
];
const calls = [];
const fetchStub = (phones) => async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ url, body });
  if (/PropertySearch/.test(url)) {
    if (body.count) return { ok: true, status: 200, json: async () => ({ resultCount: parcels.length }) };
    return { ok: true, status: 200, json: async () => ({ resultCount: parcels.length, data: parcels }) };
  }
  if (/trace\/lookup/.test(url)) {
    const hit = phones[body.address];
    return { ok: true, status: 200, json: async () => (hit ? { hit: true, credits_deducted: 5, persons: [{ first_name: body.first_name || "Owner", last_name: body.last_name || "", property_owner: true, litigator: false, phones: hit }] } : { hit: false, credits_deducted: 0, persons: [] }) };
  }
  throw new Error(`unexpected fetch ${url}`);
};
const PHONES = {
  "9 Lakeview Ln": [{ number: "2065550142", type: "Mobile", dnc: false, rank: 1 }],
  "4 Ridge Rd": [{ number: "4255550199", type: "Mobile", dnc: true, rank: 1 }, { number: "4255550100", type: "Landline", dnc: false, rank: 2 }],
};
const ghl = () => {
  const created = [];
  const tagged = [];
  return { created, tagged,
    deps: { getContact: async (id) => ({ id, phone: "+12065550142", tags: ["lot-owner"] }), findDuplicateContact: async () => null,
      createContact: async (body) => { created.push(body); return `c-${created.length}`; }, addContactTags: async (id, tags) => { tagged.push({ id, tags }); } } };
};

test("the finder is off until switched on, and off on a weekend", async () => {
  assert.equal(await maybeRunLotFinder({ client: {}, locationId: "L1", saved: {}, store, now: T0 }), false);
  assert.equal(await maybeRunLotFinder({ client: {}, locationId: "L1", saved: ON(), store, now: Date.parse("2026-11-28T18:05:00Z") }), false, "a Saturday");
  assert.equal(await maybeRunLotFinder({ client: {}, locationId: "L1", saved: ON({ pockets: [] }), store, now: T0 }), false, "no pockets, nothing to do");
});

test("a dry run counts the parcels, says who it would trace and text, and spends and writes nothing", async () => {
  calls.length = 0;
  const out = await runLotFinder({ client: {}, locationId: "L2", saved: ON({ dryRun: true }), store, deps: { fetch: fetchStub(PHONES) }, now: T0, dryRun: null });
  assert.equal(out.dryRun, true);
  assert.equal(out.pockets[0].parcels, 3);
  assert.ok(calls.every((c) => /PropertySearch/.test(c.url) && c.body.count === true), "only a count was asked for");
  assert.equal(out.traced.looked, 0);
  assert.deepEqual(await store.listLotOwners("L2"), []);
});

test("a live run pulls the parcels, traces the owners up to the cap, keeps only a cell that may be texted, and imports dry until the broker allows it", async () => {
  calls.length = 0;
  const g = ghl();
  const out = await runLotFinder({ client: {}, locationId: "L3", saved: ON({ traceDailyCap: 2 }), store, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
  assert.equal(out.pockets[0].pulled, true);
  assert.equal(out.pockets[0].created, 3);
  assert.equal(out.traced.looked, 2, "the day's cap");
  assert.equal(out.traced.credits, 10, "two hits at five credits each");
  const rows = await store.listLotOwners("L3");
  const pat = rows.find((r) => r.ownerKey === "rapi:1001");
  const sam = rows.find((r) => r.ownerKey === "rapi:1003");
  const llc = rows.find((r) => r.ownerKey === "rapi:1002");
  assert.equal(pat.status, "traced");
  assert.equal(pat.doc.phones[0].number, "+12065550142");
  assert.equal(sam.status, "no_phone", "a cell on the do-not-call list and a landline aren't reachable");
  assert.match(sam.doc.whyNoPhone, /do-not-call/);
  assert.equal(llc.status, "new", "the entity waits for tomorrow's cap: people first");
  assert.ok(calls.filter((c) => /trace/.test(c.url)).every((c) => c.body.find_owner === false && c.body.last_name), "people are looked up by name");
  assert.equal(out.imported.dry, true, "OUTREACH_IMPORTS_ENABLED is off");
  assert.equal(out.imported.would, 1);
  assert.equal(g.created.length, 0);
  const ownerDoc = JSON.stringify(out);
  assert.ok(!/Example|Lakeview|2065550142/.test(ownerDoc), "the summary carries keys and counts, never a name, an address or a phone");
});

test("with imports live, the owner goes into GHL tagged apart from agents and gets a first text that waits for Matt until every switch is on", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  try {
    const g = ghl();
    const saved = ON({ traceDailyCap: 5, autoSend: true });
    const out = await runLotFinder({ client: {}, locationId: "L4", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
    assert.equal(out.imported.created, 1);
    assert.equal(g.created[0].phone, "+12065550142");
    assert.equal(g.created[0].source, "lot-finder");
    assert.deepEqual(g.tagged[0].tags, ["lot-owner", "lot-pocket-clyde-hill"]);
    assert.equal(out.texts.drafted, 1, "autoSend is on and sends are live, but OWNER_SMS_ENABLED isn't");
    assert.equal(out.texts.scheduled, 0);
    const drafts = await store.listReplyDrafts("L4", { limit: 10 });
    const d = drafts.find((x) => x.outbound?.kind === "lot_owner_open");
    assert.ok(d, "the first text is a draft");
    assert.equal(d.status, "draft");
    assert.match(d.autoSend.reason, /OWNER_SMS_ENABLED/);
    assert.ok(d.reply.includes("9 Lakeview Ln") && d.reply.includes("Clyde Hill") && !/\d\.\dM/.test(d.reply), d.reply);
    assert.doesNotMatch(d.reply, /[{}]/);
    assert.equal(d.party, "owner");
    // The next day, nothing more: the first text hasn't gone yet.
    const again = await runLotFinder({ client: {}, locationId: "L4", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 86400000 });
    assert.equal(again.texts.drafted, 0);
    assert.ok(again.rows.some((r) => /hasn't gone yet/.test(r.waiting || "")));
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; }
});

test("with OWNER_SMS_ENABLED on too, the first text schedules itself, and a reply from the owner is held for Matt", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  process.env.OWNER_SMS_ENABLED = "true";
  try {
    const g = ghl();
    const out = await runLotFinder({ client: {}, locationId: "L5", saved: ON({ traceDailyCap: 5, autoSend: true }), store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
    assert.equal(out.texts.scheduled, 1);
    const d = (await store.listReplyDrafts("L5", { limit: 10 })).find((x) => x.outbound?.kind === "lot_owner_open");
    assert.equal(d.status, "scheduled");
    assert.ok(d.sendAt);
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; delete process.env.OWNER_SMS_ENABLED; }
  // The bot answers an owner with the owner playbook (reply-agent.js); it only
  // hands the thread off when Luxury → Lot finder has the bot off for owners.
  assert.equal(handsOffReason({ lotOwner: true, laneBotOff: false }), "");
  assert.match(handsOffReason({ lotOwner: true, laneBotOff: true }), /the bot is off for owners/);
  assert.equal(handsOffReason({ lotOwner: false, gatekeeper: false }), "");
  const { decideAutoSend } = await import("./reply-agent.js");
  const ok = { ok: true, flags: [] };
  const cfg = { enabled: true, parties: { agent: { autoSend: { enabled: true, intents: ["question"] } } }, autoSend: { channels: ["sms"] } };
  assert.equal(decideAutoSend({ gate: ok, party: "agent", intent: "question", config: cfg, sendsEnabled: true, lane: "owner", laneBot: "draft" }).code, "owner_lane");
  assert.equal(decideAutoSend({ gate: ok, party: "agent", intent: "question", config: cfg, sendsEnabled: true, lane: "owner", laneBot: "send" }).send, true);
  assert.equal(decideAutoSend({ gate: ok, party: "agent", intent: "question", config: cfg, sendsEnabled: true }).send, true);
});

test("switched on, it runs once a weekday morning and writes the cursor before it runs", async () => {
  _resetJobs();
  const saved = ON({ dryRun: true });
  assert.equal(await maybeRunLotFinder({ client: {}, locationId: "L6", saved, store, deps: { fetch: fetchStub(PHONES) }, now: T0 }), true);
  const cur = await store.getJobCursor("L6", CURSOR_NAME);
  assert.equal(cur.doc.tries, 1);
  assert.ok(cur.doc.lastDaily);
  await getLotFinderJob("L6").done;
  assert.equal(await maybeRunLotFinder({ client: {}, locationId: "L6", saved, store, now: T0 + 3600000 }), false, "once a day");
  assert.equal(await maybeRunLotFinder({ client: {}, locationId: "L6", saved, store, now: Date.parse("2026-11-24T22:05:00Z") }), false, "not at 2pm either");
});

test("a reply event from an owner stops the follow-up", async () => {
  const at = new Date(T0).toISOString();
  await recordEvent({ store, locationId: "L7", contactId: "c-owner", party: "owner", type: "import", at, source: "lot-finder" });
  await recordEvent({ store, locationId: "L7", contactId: "c-owner", party: "owner", type: "lot_owner_queued", at, source: "lot-finder", data: { step: "open" } });
  await recordEvent({ store, locationId: "L7", contactId: "c-owner", party: "owner", type: "lot_owner_sent", at, source: "conversation", data: { step: "open" } });
  await recordEvent({ store, locationId: "L7", contactId: "c-owner", party: "owner", type: "lot_owner_replied", at: new Date(T0 + 3600000).toISOString(), source: "conversation" });
  const events = await store.listContactEvents("L7", "c-owner", { limit: 50 });
  const { nextOwnerStep } = await import("./shared/lot-finder.js");
  assert.match(nextOwnerStep({ events, now: T0 + 3 * 86400000 }).stop, /yours to call/);
});

test("the weekly pass reads the new builds that sold in the pocket and puts their builders into the buyer book through the listing agent, tagged for the pocket's city", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  try {
    const g = ghl();
    const scan = async () => ({ suggest: {}, teardowns: [], newBuilds: [
      { address: "12 Summit Dr, Clyde Hill, WA 98004", price: 4600000, saleDate: "2026-06-10", lotSqft: 32670, sqft: 6500, yearBuilt: 2026,
        facts: { description: "Built by Mystery Homes, an estate…", sales: [{ date: "2026-06-10", price: 4600000 }, { date: "2023-09-01", price: 1100000 }], agent: { name: "Ann Agent", phone: "4255550177", email: "" }, brokerage: "Example Realty" } },
      { address: "14 Summit Dr, Clyde Hill, WA 98004", price: 4100000, saleDate: "2026-02-01", lotSqft: 43560, sqft: 6000, yearBuilt: 2025, facts: { description: "", sales: [], agent: { name: "", phone: "" } } },
    ] });
    const saved = { ...ON({ traceDailyCap: 0, dailyNew: 0 }), apifyToken: "apify" };
    // The builder's own contact: the registry knows Mystery Homes; nobody knows the other build.
    const resolveBuilderContact = async ({ builderName }) => (builderName ? { entity: "Mystery Homes LLC", phone: "+14255550100", principal: "Sam Sample", source: "lni" } : null);
    const out = await runLotFinder({ client: {}, locationId: "L8", saved, store, deps: { fetch: fetchStub(PHONES), scanPocketZillow: scan, resolveBuilderContact, ...g.deps }, now: T0 });
    assert.equal(out.pockets[0].builders, 2);
    assert.equal(out.builderLookups.looked, 2);
    assert.equal(out.builders.created, 1, "the builder the registry knows");
    assert.equal(out.builderLookups.looked - out.builderLookups.found, 1, "the other build has no builder number, and the listing agent's is never used");
    assert.equal((await store.listLotBuilders("L8")).filter((x) => x.status === "no_phone").length, 1);
    const b = g.created.find((c) => c.companyName);
    assert.equal(b.companyName, "Mystery Homes LLC");
    assert.equal(b.firstName, "Sam");
    assert.equal(b.phone, "+14255550100", "the registry's number, not the agent's");
    assert.ok(!g.created.some((c) => c.phone === "+14255550177"), "the listing agent's number is never used");
    assert.deepEqual(g.tagged.find((t) => t.tags.includes("builder")).tags, ["investor", "builder", "dispo-type-new-construction", "dispo-source-builder-exits", "lot-pocket-clyde-hill", "dispo-source-lni", "dispo-city-clyde-hill"]);
    const rows = await store.listLotBuilders("L8");
    assert.equal(rows.find((r) => r.builderKey === "nb:12-summit-dr-clyde-hill-wa-98004").doc.priorLotPrice, 1100000);
    // A week later the same pocket isn't scanned again.
    const again = await runLotFinder({ client: {}, locationId: "L8", saved, store, deps: { fetch: fetchStub(PHONES), scanPocketZillow: async () => { throw new Error("scanned twice"); }, resolveBuilderContact, ...g.deps }, now: T0 + 86400000 });
    assert.equal(again.pockets[0].builders, undefined);
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; }
});

// 2026-12-10 audit CG-4: on 12-09 every pocket's builder scan said only
// "Apify 403", while the same key pulled comps that night. Apify's own words
// (a usage limit? a bad key?) came back on the error and were thrown away.
test("the lot finder keeps the reason Apify gave when it refuses a builder scan", async () => {
  const saved = { ...ON({ traceDailyCap: 0, dailyNew: 0 }), apifyToken: "apify" };
  const refused = async () => { throw Object.assign(new Error("Zillow new-build lookup failed (Apify 403)"), { http: 400, detail: '{"error":{"type":"platform-feature-disabled","message":"Monthly usage hard limit exceeded"}}' }); };
  const out = await runLotFinder({ client: {}, locationId: "L-403", saved, store, deps: { fetch: fetchStub(PHONES), scanPocketZillow: refused }, now: T0 });
  assert.equal(out.pockets[0].builders, "scan failed: Zillow new-build lookup failed (Apify 403) — Apify said: platform-feature-disabled: Monthly usage hard limit exceeded");
  const errs = await store.listAppErrorsSince("L-403", new Date(T0 - 60000).toISOString());
  assert.equal(errs.length, 1, "kept where the strip and #machine read errors");
  assert.equal(errs[0].area, "lot-finder");
  assert.match(errs[0].message, /Apify 403.*Monthly usage hard limit exceeded/);
});

test("a house from a lot owner, or inside a pocket, belongs to the luxury lane; any other house doesn't", async () => {
  const { luxuryLaneFor } = await import("./auto-underwrite.js");
  const saved = ON();
  assert.match(luxuryLaneFor({ saved, contact: { tags: ["lot-owner", "lot-pocket-clyde-hill"] } }).why, /homeowner the lot finder texted, inside the Clyde Hill pocket/);
  assert.match(luxuryLaneFor({ saved, contact: { tags: ["lot-owner"] } }).why, /homeowner the lot finder texted/);
  assert.equal(luxuryLaneFor({ saved, contact: { tags: ["agent-outreach"] }, lat: 47.635, lng: -122.212, lotSqft: 34000, yearBuilt: 1962 }).pocket.id, "clyde-hill");
  assert.equal(luxuryLaneFor({ saved, contact: { tags: ["agent-outreach"] }, lat: 47.635, lng: -122.212, lotSqft: 7000, yearBuilt: 1962 }), null, "too small a lot");
  assert.equal(luxuryLaneFor({ saved: {}, contact: { tags: ["agent-outreach"] }, lat: 47.635, lng: -122.212, lotSqft: 34000, yearBuilt: 1962 }), null, "no pockets");
});

test("a listing agent imported as a builder on the first pass is retired: builder tags off, a lot-listing-agent tag on, and the row waits for the builder's own number", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  try {
    const g = ghl();
    const untagged = [];
    await store.upsertLotBuilders("L9", [{ builderKey: "nb:old", pocketId: "clyde-hill", doc: { address: "14 Summit Dr, Clyde Hill, WA 98004", exitPrice: 4100000, agent: { name: "Ann Agent", phone: "+14255550177" }, reach: "agent" } }]);
    await store.setLotBuilder("L9", "nb:old", { status: "imported", contactId: "c-agent", importedAt: new Date(T0).toISOString() });
    const saved = { ...ON({ traceDailyCap: 0, dailyNew: 0 }), apifyToken: "apify" };
    const out = await runLotFinder({ client: {}, locationId: "L9", saved, store, deps: { fetch: fetchStub(PHONES), scanPocketZillow: async () => ({ suggest: {}, teardowns: [], newBuilds: [] }), resolveBuilderContact: async () => ({ entity: "Summit 14 LLC", phone: "", principal: "", source: "county" }), removeContactTags: async (id, tags) => { untagged.push({ id, tags }); }, ...g.deps }, now: T0 });
    assert.equal(out.agentsRetired, 1);
    assert.equal(untagged[0].id, "c-agent");
    assert.ok(untagged[0].tags.includes("builder") && untagged[0].tags.includes("investor") && untagged[0].tags.includes("lot-pocket-clyde-hill"));
    assert.deepEqual(g.tagged.find((t) => t.id === "c-agent").tags, ["lot-listing-agent"]);
    const row = (await store.listLotBuilders("L9"))[0];
    assert.equal(row.status, "new", "waits for the builder's own number");
    assert.equal(row.doc.reach, "agent_retired");
    assert.ok(!g.created.some((c) => c.phone === "+14255550177"), "nobody imported off the agent's number");
    // The next run looks the builder up; nothing found, so the row is no_phone, still not in the book.
    await runLotFinder({ client: {}, locationId: "L9", saved, store, deps: { fetch: fetchStub(PHONES), scanPocketZillow: async () => ({ suggest: {}, teardowns: [], newBuilds: [] }), resolveBuilderContact: async () => ({ entity: "Summit 14 LLC", phone: "", principal: "", source: "county" }), removeContactTags: async () => {}, ...g.deps }, now: T0 + 86400000 });
    const later = (await store.listLotBuilders("L9"))[0];
    assert.equal(later.status, "no_phone");
    assert.equal(later.doc.reach, "none");
    assert.ok(!g.created.some((c) => c.phone === "+14255550177"));
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; }
});

test("a first text still unsent is rewritten with the current words on the next run", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  try {
    const g = ghl();
    const saved = ON({ traceDailyCap: 5, autoSend: false });
    await runLotFinder({ client: {}, locationId: "L10", saved, store, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
    const d = (await store.listReplyDrafts("L10", { limit: 10 })).find((x) => x.outbound?.kind === "lot_owner_open");
    assert.ok(d && d.status === "draft");
    await store.updateReplyDraft(d.id, { ...d, reply: "old words with a 1.9M to 2.3M band" });
    const again = await runLotFinder({ client: {}, locationId: "L10", saved, store, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 3600000 });
    assert.equal(again.texts.refreshed, 1);
    const fresh = (await store.listReplyDrafts("L10", { limit: 10 })).find((x) => x.id === d.id);
    assert.ok(fresh.reply.includes("Clyde Hill") && !/1\.9M/.test(fresh.reply), fresh.reply);
    assert.equal(fresh.status, "draft");
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; }
});

test("a first text drafted while the switches were off schedules itself once they're all on", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  try {
    const g = ghl();
    await runLotFinder({ client: {}, locationId: "L11", saved: ON({ traceDailyCap: 5, autoSend: false }), store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
    const d = (await store.listReplyDrafts("L11", { limit: 10 })).find((x) => x.outbound?.kind === "lot_owner_open");
    assert.equal(d.status, "draft");
    process.env.OWNER_SMS_ENABLED = "true";
    const again = await runLotFinder({ client: {}, locationId: "L11", saved: ON({ traceDailyCap: 5, autoSend: true }), store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 3600000 });
    assert.equal(again.texts.scheduled, 1);
    const s = (await store.listReplyDrafts("L11", { limit: 10 })).find((x) => x.id === d.id);
    assert.equal(s.status, "scheduled");
    assert.ok(s.sendAt);
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; delete process.env.OWNER_SMS_ENABLED; }
});

test("a lot owner's first text the carrier blocked goes once more in another clean variant, and never a third time", async () => {
  const { queueLotOwnerRetry } = await import("./delivery-watch.js");
  await store.upsertLotOwners("L12", [{ ownerKey: "rapi:9", pocketId: "clyde-hill", doc: { first: "Pat", last: "Example", house: { street: "9 Lakeview Ln", city: "Clyde Hill", state: "WA" }, person: true } }]);
  await store.setLotOwner("L12", "rapi:9", { status: "imported", contactId: "c-9" });
  const first = await store.createReplyDraft({ locationId: "L12", contactId: "c-9", contactName: "Pat Example", status: "sent", channel: "sms", jobId: null, inbound: "",
    outbound: { kind: "lot_owner_open", step: "open", ownerKey: "rapi:9", pocketId: "clyde-hill", address: "9 Lakeview Ln" }, reply: "the text that bounced", sentText: "the text that bounced", intent: "lot_owner_open",
    confidence: "high", needsHuman: false, humanReason: "", summary: "", propertyAddress: "9 Lakeview Ln", counterAmount: null, autoSendable: true, flags: [], party: "owner", partySource: "lot-finder",
    matchedTags: { agent: [], investor: [] }, contextSummary: {}, offersInContext: 0, autoSend: { decided: false, reason: "" }, humanActive: null, actions: [], supersededIds: [], warnings: [], noteOnAutoSend: false, promptVersion: 1, autoSent: false, updatedAt: new Date(T0).toISOString() });
  const saved = ON({ traceDailyCap: 0, dailyNew: 0, autoSend: true });
  const r = await queueLotOwnerRetry({ store, locationId: "L12", saved, draft: first, now: T0 + 7200000, sendsEnabled: true });
  assert.equal(r.queued, true);
  assert.equal(r.scheduled, false, "the first waited for Matt's Send, so this one does");
  const d = await store.getReplyDraft(r.draftId);
  assert.equal(d.outbound.kind, "lot_owner_open");
  assert.equal(d.outbound.retryOf, first.id);
  assert.ok(d.reply.includes("9 Lakeview Ln") && d.reply.includes("Clyde Hill") && d.reply !== "the text that bounced", d.reply);
  assert.doesNotMatch(d.reply, /investor/i);
  const again = await queueLotOwnerRetry({ store, locationId: "L12", saved, draft: first, now: T0 + 9000000, sendsEnabled: true });
  assert.match(again.skipped, /already retried once/);
});

// The Luxury page's "Owners who answered" strip (2026-11-24): a homeowner
// who answered and has no luxury offer from Matt yet, newest first. A held
// draft with no number on it is not an offer; a priced or passed one is.
test("an owner who answered and has no lot offer yet is on the Luxury page's list, newest first", async () => {
  const { ownersWhoAnswered } = await import("./lot-finder.js");
  const L = "L13";
  const replied = (contactId, minutes, address) => recordEvent({ store, locationId: L, contactId, party: "owner", type: "lot_owner_replied",
    at: new Date(T0 - minutes * 60000).toISOString(), address, source: "conversation", ref: `ra-${contactId}-${minutes}`, dedupeKey: `lot_owner_replied:ra-${contactId}-${minutes}` });
  await store.upsertContactProfile(L, "c-a", { party: "owner", name: "Pat Example" });
  await store.upsertContactProfile(L, "c-b", { party: "owner", name: "Sam Sample" });
  await replied("c-a", 300, "9 Lakeview Ln");
  await replied("c-a", 30, "9 Lakeview Ln");
  await replied("c-b", 60, "4 Ridge Rd");
  await replied("c-c", 90, "11 Lakeview Ln");   // priced by Matt
  await replied("c-d", 120, "2 Summit Dr");     // a draft the machine held, no number
  await replied("c-old", 60 * 24 * 90, "8 Old Rd");
  await store.createOffer({ locationId: L, contactId: "c-c", address: "11 Lakeview Ln, Clyde Hill, WA 98004", status: "sent", cashAmount: 2100000, asset: { type: "sfr", lane: "luxury", by: "you" } });
  await store.createOffer({ locationId: L, contactId: "c-d", address: "2 Summit Dr, Clyde Hill, WA 98004", status: "draft", cashAmount: 0, asset: { type: "sfr", lane: "luxury", by: "underwrite" } });
  const rows = await ownersWhoAnswered({ store, locationId: L, now: T0 });
  assert.deepEqual(rows.map((r) => [r.contactId, r.street, r.name, r.replies]), [
    ["c-a", "9 Lakeview Ln", "Pat Example", 2],
    ["c-b", "4 Ridge Rd", "Sam Sample", 1],
    ["c-d", "2 Summit Dr", "", 1],
  ]);
  assert.equal(rows[0].at, new Date(T0 - 30 * 60000).toISOString(), "their newest answer");
});

// The Lots tab polls a light read while a run goes, and the Luxury page reads
// the owners who answered; neither lists every owner row (GET / does).
test("the lot finder's light reads answer without listing every owner", async () => {
  const { default: createLotFinderRouter } = await import("./routes/lot-finder.js");
  await recordEvent({ store, locationId: "L14", contactId: "c-z", party: "owner", type: "lot_owner_replied", at: new Date().toISOString(),
    address: "3 Cedar Ct", source: "conversation", ref: "ra-z", dedupeKey: "lot_owner_replied:ra-z" });
  const router = createLotFinderRouter({ resolveLocation: () => ({ locationId: "L14" }), getSettings: async () => ({}) });
  const call = async (p) => {
    const layer = router.stack.find((l) => l.route?.path === p && l.route.methods.get);
    let body = null;
    const res = { status() { return this; }, json(b) { body = b; return this; } };
    const listed = store.listLotOwners;
    store.listLotOwners = async () => { throw new Error("listed every owner"); };
    try { await layer.route.stack[0].handle({ query: {}, body: {} }, res, () => {}); } finally { store.listLotOwners = listed; }
    return body;
  };
  const job = await call("/job");
  assert.deepEqual(Object.keys(job).sort(), ["job", "last"]);
  const answered = await call("/answered");
  assert.ok(Array.isArray(answered.owners), JSON.stringify(answered));
  assert.deepEqual(answered.owners.map((o) => [o.contactId, o.street]), [["c-z", "3 Cedar Ct"]]);
  assert.equal(answered.more, 0);
});

// The weekly scan's sold teardowns were computed and thrown away (2026-11-24
// audit). They're kept per pocket, apart from the scan time, so the lot
// analyzer can offer them to Matt as comps to add; nothing prices with them.
test("the weekly scan keeps the pocket's sold teardowns, and the analyzer can ask for the ones around a house", async () => {
  const g = ghl();
  const teardowns = [
    { address: "20 Summit Dr, Clyde Hill, WA 98004", price: 2100000, saleDate: "2026-03-10", lotSqft: 33000, sqft: 2100, yearBuilt: 1966 },
    { address: "22 Summit Dr, Clyde Hill, WA 98004", price: 2350000, saleDate: "2026-08-02", lotSqft: 36000, sqft: 2600, yearBuilt: 1959 },
  ];
  const saved = { ...ON({ traceDailyCap: 0, dailyNew: 0 }), apifyToken: "apify" };
  await runLotFinder({ client: {}, locationId: "L15", saved, store, deps: { fetch: fetchStub(PHONES), scanPocketZillow: async () => ({ suggest: {}, teardowns, newBuilds: [] }), resolveBuilderContact: async () => null, ...g.deps }, now: T0 });
  const cur = (await store.getJobCursor("L15", `${CURSOR_NAME}Pulls`)).doc;
  assert.equal(typeof cur.scans["clyde-hill"], "string", "the scan time stays a timestamp");
  assert.equal(cur.teardowns["clyde-hill"].rows.length, 2);
  const { default: createLotFinderRouter } = await import("./routes/lot-finder.js");
  const router = createLotFinderRouter({ resolveLocation: () => ({ locationId: "L15" }), getSettings: async () => saved });
  const layer = router.stack.find((l) => l.route?.path === "/teardowns" && l.route.methods.get);
  const ask = async (query) => { let body = null; await layer.route.stack[0].handle({ query, body: {} }, { status() { return this; }, json(b) { body = b; return this; } }, () => {}); return body; };
  const near = await ask({ lat: "47.635", lng: "-122.212" });
  assert.equal(near.pocket.id, "clyde-hill");
  assert.deepEqual(near.comps.map((c) => [c.label, c.price]), [["22 Summit Dr", 2350000], ["20 Summit Dr", 2100000]]);
  const far = await ask({ lat: "47.1", lng: "-122.9" });
  assert.deepEqual([far.pocket, far.comps], [null, []], "a house outside every pocket gets none");
});

// Matt, 2026-11-29: "it's really expensive and it's not giving the best results".
test("the batch trace sends persons by name and trusts by address, keeps the owner's own top cell, and texts it only after a clean DNC scrub", async () => {
  const calls = { submit: [], dnc: [] };
  const tracerfy = {
    submitTrace: async ({ rows, traceType }) => { calls.submit.push({ traceType, rows }); return { queueId: traceType === "normal" ? 501 : 502, rows: rows.length }; },
    queueStates: async () => new Map([[501, { pending: false, credits: 3 }], [502, { pending: false, credits: 2 }]]),
    queueRows: async ({ queueId }) => queueId === 501 ? [
      // Pat: the owner, primary a cell → candidate.
      { address: "9 Lakeview Ln", city: "Clyde Hill", state: "WA", first_name: "Pat", last_name: "Example", primary_phone: "2065550142", primary_phone_type: "Mobile", mobile_1: "2065550142", mobile_2: "2065550143" },
      // Sam: top number a landline → no text, never the cell under it.
      { address: "4 Ridge Rd", city: "Clyde Hill", state: "WA", first_name: "Sam", last_name: "Sample", primary_phone: "4255550100", primary_phone_type: "Landline", mobile_1: "4255550199" },
    ] : [
      // The LLC: someone at the address, cell on top → candidate, then DNC.
      { address: "11 Lakeview Ln", city: "Clyde Hill", state: "WA", first_name: "Lee", last_name: "Holder", primary_phone: "2065550177", primary_phone_type: "Mobile" },
    ],
    submitDnc: async ({ phones }) => { calls.dnc.push(phones); return { queueId: 901 }; },
    dncResult: async () => ({ pending: false, credits: 2, byPhone: new Map([["2065550142", { clean: true, dnc: false, litigator: false }], ["2065550177", { clean: false, dnc: true, litigator: false }]]) }),
  };
  const g = ghl();
  const out = await runLotFinder({ client: {}, locationId: "LB1", saved: ON({ traceVia: "batch", dailyNew: 0 }), store, deps: { fetch: fetchStub(PHONES), tracerfy, sleep: async () => {}, batchPollMs: 0, ...g.deps }, now: T0 });
  assert.deepEqual(calls.submit.map((c) => [c.traceType, c.rows.length]), [["normal", 2], ["advanced", 1]], "two people by name, the LLC by address");
  assert.ok(calls.submit[0].rows.every((r) => r.first_name && r.last_name && r.mail_address), "a person goes with name and mailing address");
  assert.deepEqual(calls.dnc, [["2065550142", "2065550177"]], "only the two candidates are scrubbed, not the landline owner's cell");
  assert.equal(out.traced.looked, 3);
  assert.equal(out.traced.reachable, 1);
  assert.equal(out.traced.credits, 7, "3 + 2 for the traces, 2 for the scrub");
  const rows = await store.listLotOwners("LB1");
  const by = Object.fromEntries(rows.map((r) => [r.ownerKey, r]));
  assert.equal(by["rapi:1001"].status, "traced");
  assert.equal(by["rapi:1001"].doc.phones[0].number, "+12065550142");
  assert.equal(by["rapi:1003"].status, "no_phone");
  assert.match(by["rapi:1003"].doc.whyNoPhone, /landline/);
  assert.equal(by["rapi:1002"].status, "no_phone");
  assert.match(by["rapi:1002"].doc.whyNoPhone, /do-not-call/);
});

test("a batch that isn't back yet waits as tracing and is read on the next run", async () => {
  let pending = true;
  const tracerfy = {
    submitTrace: async ({ rows, traceType }) => ({ queueId: traceType === "normal" ? 601 : 602, rows: rows.length }),
    queueStates: async () => new Map([[601, { pending, credits: 2 }], [602, { pending, credits: 2 }]]),
    queueRows: async () => [{ address: "9 Lakeview Ln", city: "Clyde Hill", last_name: "Example", primary_phone: "2065550142", primary_phone_type: "Mobile" }],
    submitDnc: async () => ({ queueId: 902 }),
    dncResult: async () => ({ pending: false, credits: 1, byPhone: new Map([["2065550142", { clean: true }]]) }),
  };
  const g = ghl();
  const deps = { fetch: fetchStub(PHONES), tracerfy, sleep: async () => {}, batchPollMs: 0, batchWaitMs: 0, ...g.deps };
  await runLotFinder({ client: {}, locationId: "LB2", saved: ON({ traceVia: "batch", dailyNew: 0 }), store, deps, now: T0 });
  assert.equal((await store.listLotOwners("LB2", { status: "tracing" })).length, 3, "all three wait in Tracerfy's queue");
  pending = false;
  const next = await runLotFinder({ client: {}, locationId: "LB2", saved: ON({ traceVia: "batch", dailyNew: 0 }), store, deps, now: T0 + 86400000 });
  assert.equal(next.traced.looked, 3);
  assert.equal((await store.listLotOwners("LB2", { status: "traced" })).length, 1);
  assert.equal((await store.listLotOwners("LB2", { status: "tracing" })).length, 0);
});

test("a day on the lot lane's own off days moves its first texts to the next working day and leaves the other lanes alone", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  process.env.OWNER_SMS_ENABLED = "true";
  try {
    const g = ghl();
    const out = await runLotFinder({ client: {}, locationId: "L-off", saved: ON({ traceDailyCap: 5, autoSend: true, offDays: ["2026-11-24", "not a day"] }), store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
    assert.equal(out.texts.scheduled, 1);
    const d = (await store.listReplyDrafts("L-off", { limit: 10 })).find((x) => x.outbound?.kind === "lot_owner_open");
    assert.ok(Date.parse(d.sendAt) > Date.parse("2026-11-25T08:00:00Z"), `sent ${d.sendAt}, on the off day`);
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; delete process.env.OWNER_SMS_ENABLED; }
  const { normalizeLotFinder } = await import("./shared/lot-finder.js");
  assert.deepEqual(normalizeLotFinder({ offDays: ["2026-12-01", "x", "2026-11-30", "2026-12-01"] }).offDays, ["2026-11-30", "2026-12-01"]);
  assert.deepEqual(normalizeLotFinder({}).offDays, []);
});

test("a first text already scheduled but not yet sent is rewritten too, and keeps its send time", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  process.env.OWNER_SMS_ENABLED = "true";
  try {
    const g = ghl();
    const saved = ON({ traceDailyCap: 5, autoSend: true });
    await runLotFinder({ client: {}, locationId: "L-sched", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
    const d = (await store.listReplyDrafts("L-sched", { limit: 10 })).find((x) => x.outbound?.kind === "lot_owner_open");
    assert.equal(d.status, "scheduled");
    await store.updateReplyDraft(d.id, { ...d, reply: "Hey, Matt here. I work with builders in Somewhere Else. Ever sell?" });
    const again = await runLotFinder({ client: {}, locationId: "L-sched", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 600000 });
    assert.equal(again.texts.refreshed, 1);
    const fresh = (await store.listReplyDrafts("L-sched", { limit: 10 })).find((x) => x.id === d.id);
    assert.doesNotMatch(fresh.reply, /Somewhere Else/);
    assert.equal(fresh.status, "scheduled");
    assert.equal(fresh.sendAt, d.sendAt);
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; delete process.env.OWNER_SMS_ENABLED; }
});

/* ---------- the county source (shared/county-parcels.js; Matt, 2026-11-30) ---------- */

const COUNTY = (over = {}) => ({ tracerfyApiKey: "trace-key", conversationAi: { enabled: true },
  lotFinder: { enabled: true, focus: "both", dryRun: false, traceVia: "lookup", traceDailyCap: 0, parcelSource: "county", pockets: [pocket], ...over } });
const kcRow = (pin, street, extra = {}) => ({ ownerKey: `kc:${pin}`, pocketId: "clyde-hill",
  doc: { house: { street, city: "Clyde Hill", state: "WA", zip: "98004" }, mail: null, first: "Robin", last: "Example", company: "", person: true, yearBuilt: 1960, lotSqft: 32000, source: "king-county", pin, ...extra } });
const noTrace = async (url) => { throw new Error(`no network in this test: ${url}`); };

test("the county finds a pocket's owners with no property-data key, and an owner the paid API already found isn't added a second time", async () => {
  await store.upsertLotOwners("LC1", [{ ownerKey: "rapi:1001", pocketId: "clyde-hill", doc: { house: { street: "9 Lakeview Ln", city: "Clyde Hill", state: "WA", zip: "98004" }, first: "Pat", last: "Example", person: true } }]);
  let asked = null;
  const pullCountyPockets = async ({ pockets }) => { asked = pockets.map((p) => p.id);
    return { lines: [{ id: "clyde-hill", inKing: true, parcels: 40, owners: 2, why: { "built too late": 9 } }], rows: [kcRow("1111110010", "9 Lakeview Lane"), kcRow("1111110020", "15 Ridge Rd")] }; };
  const out = await runLotFinder({ client: {}, locationId: "LC1", saved: COUNTY(), store, deps: { fetch: noTrace, pullCountyPockets, traceOwner: null, ...ghl().deps }, now: T0, dryRun: false });
  assert.deepEqual(asked, ["clyde-hill"]);
  const line = out.pockets[0];
  assert.equal(line.source, "county");
  assert.equal(line.pulled, true);
  assert.equal(line.created, 1);
  assert.equal(line.alreadyHave, 1);
  const owners = await store.listLotOwners("LC1", {});
  assert.deepEqual(owners.map((o) => o.ownerKey).sort(), ["kc:1111110020", "rapi:1001"]);
  // Pulled today: tomorrow's run doesn't read the county again.
  const again = await runLotFinder({ client: {}, locationId: "LC1", saved: COUNTY(), store, deps: { fetch: noTrace, pullCountyPockets: async () => { throw new Error("pulled twice in a week"); }, ...ghl().deps }, now: T0 + 86400000, dryRun: false });
  assert.match(again.pockets[0].skipped, /pulled 1 days ago/);
});

test("a county dry run reads the parcels and says how many it would add, and writes nothing", async () => {
  const pullCountyPockets = async () => ({ lines: [{ id: "clyde-hill", inKing: true, parcels: 12, owners: 1, why: {} }], rows: [kcRow("2222220010", "21 Hill Ct")] });
  const out = await runLotFinder({ client: {}, locationId: "LC2", saved: COUNTY({ dryRun: true }), store, deps: { fetch: noTrace, pullCountyPockets }, now: T0, dryRun: null });
  assert.equal(out.pockets[0].would, 1);
  assert.equal(out.pockets[0].pulled, false);
  assert.equal((await store.listLotOwners("LC2", {})).length, 0);
});

test("a pocket outside King County is skipped with the reason, and a county that won't answer is an error on the pocket", async () => {
  const outside = async () => ({ lines: [{ id: "clyde-hill", inKing: false, parcels: 0, owners: 0, why: {} }], rows: [] });
  const out = await runLotFinder({ client: {}, locationId: "LC3", saved: COUNTY(), store, deps: { fetch: noTrace, pullCountyPockets: outside }, now: T0, dryRun: false });
  assert.match(out.pockets[0].skipped, /outside King County/);
  const down = await runLotFinder({ client: {}, locationId: "LC4", saved: COUNTY(), store, deps: { fetch: noTrace, pullCountyPockets: async () => { throw new Error("county file failed (503)"); } }, now: T0, dryRun: false });
  assert.match(down.pockets[0].error, /county parcels: county file failed \(503\)/);
});

test("only two pockets are read from the county a run, the ones waiting longest first, so a run can't swallow the broker or flood one number", async () => {
  const ps = ["a", "b", "c", "d"].map((id, i) => ({ ...pocket, id, name: `Pocket ${id}`, lat: 47.6 + i / 100 }));
  const read = [];
  const pullCountyPockets = async ({ pockets }) => { read.push(pockets.map((p) => p.id)); return { lines: pockets.map((p) => ({ id: p.id, inKing: true, parcels: 0, owners: 0, why: {} })), rows: [] }; };
  await store.setJobCursor?.("LC5", "lotFinderPulls", { doc: { pulls: { c: new Date(T0 - 30 * 86400000).toISOString(), d: new Date(T0 - 9 * 86400000).toISOString() } } });
  const out = await runLotFinder({ client: {}, locationId: "LC5", saved: COUNTY({ pockets: ps }), store, deps: { fetch: noTrace, pullCountyPockets }, now: T0, dryRun: false });
  assert.deepEqual(read, [["a", "b"]], "never-read pockets first");
  assert.match(out.pockets.find((p) => p.id === "c").skipped, /waiting its turn/);
});

test("builders first: the lane ships builders-only, reads and imports the builders, pulls, traces, imports and texts no owner, and puts a scheduled owner text back to waiting", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  process.env.OWNER_SMS_ENABLED = "true";
  try {
    const { normalizeLotFinder, OWNERS_PAUSED_FLAG } = await import("./shared/lot-finder.js");
    const { heldDraft } = await import("./shared/lane-breaker.js");
    const { ownerHoldsFor } = await import("./lot-finder.js");
    const { queueLotOwnerRetry } = await import("./delivery-watch.js");
    assert.equal(normalizeLotFinder({}).focus, "builders", "the default since 2026-12-01");
    assert.equal(normalizeLotFinder({ focus: "owners" }).focus, "builders", "only 'both' brings owners back");
    const g = ghl();
    // Yesterday, with owners on: an owner's first text scheduled itself.
    const before = await runLotFinder({ client: {}, locationId: "L30", saved: ON({ traceDailyCap: 5, autoSend: true }), store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
    assert.equal(before.texts.scheduled, 1);
    const sched = (await store.listReplyDrafts("L30", { limit: 10 })).find((x) => x.outbound?.kind === "lot_owner_open");
    assert.equal(sched.status, "scheduled");

    // Today, builders first (the saved settings have no focus key at all).
    const scan = async () => ({ suggest: {}, teardowns: [], newBuilds: [
      { address: "12 Summit Dr, Clyde Hill, WA 98004", price: 4600000, saleDate: "2026-06-10", lotSqft: 32670, sqft: 6500, yearBuilt: 2026,
        facts: { description: "Built by Mystery Homes, an estate…", sales: [{ date: "2026-06-10", price: 4600000 }, { date: "2023-09-01", price: 1100000 }], agent: { name: "Ann Agent", phone: "4255550177" }, brokerage: "Example Realty" } },
    ] });
    const resolveBuilderContact = async () => ({ entity: "Mystery Homes LLC", phone: "+14255550100", principal: "Sam Sample", source: "lni" });
    const saved = ON({ traceDailyCap: 5, autoSend: true, focus: undefined });
    delete saved.lotFinder.focus;
    saved.apifyToken = "apify";
    const n0 = calls.length;
    const later = T0 + 8 * 86400000;   // the weekly parcel pull would be due again
    const out = await runLotFinder({ client: {}, locationId: "L30", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), scanPocketZillow: scan, resolveBuilderContact, ...g.deps }, now: later });
    assert.equal(out.focus, "builders");
    assert.equal(out.pockets[0].skipped, "owners paused: builders first");
    assert.equal(out.pockets[0].parcels, null, "no parcel pull");
    assert.ok(!calls.slice(n0).some((c) => /PropertySearch|trace\/lookup/.test(c.url)), "nothing bought for an owner");
    assert.equal(out.traced.looked, 0);
    assert.equal(out.traced.stopped, "owners paused: builders first");
    assert.equal(out.imported.created + out.imported.updated, 0, "no owner into GHL");
    assert.equal(out.texts.drafted + out.texts.scheduled, 0, "no owner text written");
    assert.equal(out.texts.paused, 1, "the scheduled first text went back to waiting");
    const held = (await store.listReplyDrafts("L30", { limit: 10 })).find((x) => x.id === sched.id);
    assert.equal(held.status, "draft");
    assert.equal(held.sendAt, null);
    assert.ok(held.flags.includes(OWNERS_PAUSED_FLAG));
    assert.ok(!held.flags.some((f) => /Offers page/.test(f)), "its own words, not the lane breaker's");
    // The builders still come in, by their own number.
    assert.equal(out.pockets[0].builders, 1);
    assert.equal(out.builders.created, 1);
    assert.equal(g.created.find((c) => c.companyName)?.phone, "+14255550100");
    // Between runs the send loop holds the kind too, and the carrier retry never goes.
    const holds = ownerHoldsFor({ saved, now: later });
    assert.deepEqual([...holds.keys()], ["lot_owner_open", "lot_owner_follow"]);
    assert.ok(heldDraft({ ...sched, status: "scheduled" }, "lot_owner_open", holds.get("lot_owner_open"), later).flags.includes(OWNERS_PAUSED_FLAG));
    assert.equal(ownerHoldsFor({ saved: ON() }).size, 0, "owners on: nothing held");
    assert.deepEqual(await queueLotOwnerRetry({ store, locationId: "L30", saved, draft: held, now: later, sendsEnabled: true }), { skipped: "owner texts are paused: builders first" });
    // A dry run says how many it would put back, and writes nothing.
    await store.updateReplyDraft(sched.id, { ...held, status: "scheduled", sendAt: new Date(later).toISOString() });
    const dry = await runLotFinder({ client: {}, locationId: "L30", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: later, dryRun: true });
    assert.equal(dry.texts.paused, 1);
    assert.equal((await store.listReplyDrafts("L30", { limit: 10 })).find((x) => x.id === sched.id).status, "scheduled");
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; delete process.env.OWNER_SMS_ENABLED; }
});

test("the builders off the county's deeds are off until switched on; on, a dry run only counts, and a real run adds the lots a Zillow row doesn't already have", async () => {
  const g = ghl();
  const zillow = async () => ({ suggest: {}, teardowns: [], newBuilds: [
    { address: "12 Summit Dr, Clyde Hill, WA 98004", price: 4600000, saleDate: "2026-06-10", lotSqft: 32670, sqft: 6500, yearBuilt: 2026, facts: { description: "", sales: [], agent: {} } },
  ] });
  let county = 0;
  const scanPocketCounty = async ({ pocket: p }) => { county++; return { rows: [
    { builderKey: "kc:1000000001", pocketId: p.id, doc: { address: "1 ELM ST, CLYDE HILL, WA", kind: "lot_buy", via: "county", priorLotPrice: 2500000, priorLotDate: "2026-04-01", builder: "SAMPLE 1 LLC", name: "SAMPLE 1 LLC", reach: "none" } },
    { builderKey: "kc:1000000012", pocketId: p.id, doc: { address: "12 SUMMIT DR, CLYDE HILL, WA", kind: "new_build", via: "county", exitPrice: 4600000, builder: "SUMMIT 12 LLC", name: "SUMMIT 12 LLC", reach: "none" } },
  ] }; };
  const resolveBuilderContact = async () => null;
  const deps = { fetch: fetchStub(PHONES), scanPocketZillow: zillow, scanPocketCounty, resolveBuilderContact, ...g.deps };
  const saved = (over) => ({ ...ON({ focus: "builders", traceDailyCap: 0, ...over }), apifyToken: "apify" });

  const off = await runLotFinder({ client: {}, locationId: "L31", saved: saved({}), store, deps, now: T0 });
  assert.equal(county, 0, "off by default");
  assert.equal(off.countyBuilders.on, false);

  const dry = await runLotFinder({ client: {}, locationId: "L32", saved: saved({ countyBuilders: true, dryRun: true }), store, deps, now: T0 });
  assert.equal(dry.countyBuilders.would, 2);
  assert.equal((await store.listLotBuilders("L32")).length, 0, "a dry run writes nothing");

  const on = await runLotFinder({ client: {}, locationId: "L33", saved: saved({ countyBuilders: true }), store, deps, now: T0 });
  const keys = (await store.listLotBuilders("L33")).map((r) => r.builderKey).sort();
  assert.deepEqual(keys, ["kc:1000000001", "nb:12-summit-dr-clyde-hill-wa-98004"], "the house the Zillow row has stays the Zillow row's");
  assert.equal(on.countyBuilders.skipped, 1);
  assert.equal(g.created.length, 0, "found, not imported: nobody has a number, and imports are off");
  // A week inside, the pocket isn't read again.
  county = 0;
  await runLotFinder({ client: {}, locationId: "L33", saved: saved({ countyBuilders: true }), store, deps, now: T0 + 86400000 });
  assert.equal(county, 0);
});

test("a builder found with no number gets one more look through the building permit, never a paid trace, and keeps what it had when that finds nothing", async () => {
  const g = ghl();
  await store.upsertLotBuilders("L34", [
    { builderKey: "nb:1", pocketId: "clyde-hill", doc: { address: "1 Elm St, Clyde Hill, WA", exitPrice: 4000000, reach: "none", builderContact: { entity: "Elm 1 LLC", phone: "", principal: "", source: "county" } } },
    { builderKey: "nb:2", pocketId: "clyde-hill", doc: { address: "2 Oak St, Bellevue, WA", exitPrice: 4200000, reach: "none", builderContact: { entity: "Oak 2 LLC", phone: "", principal: "", source: "county" } } },
  ]);
  for (const k of ["nb:1", "nb:2"]) await store.setLotBuilder("L34", k, { status: "no_phone" });
  const asked = [];
  const resolveBuilderContact = async ({ address, allowTrace }) => {
    asked.push({ address, allowTrace });
    return /Oak/.test(address) ? { entity: "Mystery Homes LLC", phone: "+14255550100", principal: "Sam Sample", source: "permit" } : { entity: "", phone: "", principal: "", source: "none" };
  };
  const saved = { ...ON({ focus: "builders", traceDailyCap: 0 }), apifyToken: "" };
  const out = await runLotFinder({ client: {}, locationId: "L34", saved, store, deps: { fetch: fetchStub(PHONES), resolveBuilderContact, ...g.deps }, now: T0 });
  assert.equal(out.builderLookups.again, 2);
  assert.ok(asked.every((a) => a.allowTrace === false), "a second look never spends");
  const rows = new Map((await store.listLotBuilders("L34")).map((r) => [r.builderKey, r]));
  assert.equal(rows.get("nb:2").status, "new");
  assert.equal(rows.get("nb:2").doc.builderContact.source, "permit");
  assert.equal(rows.get("nb:1").status, "no_phone");
  assert.equal(rows.get("nb:1").doc.builderContact.entity, "Elm 1 LLC", "nothing new: the first look's company stays");
  // Once is enough.
  asked.length = 0;
  await runLotFinder({ client: {}, locationId: "L34", saved, store, deps: { fetch: fetchStub(PHONES), resolveBuilderContact, ...g.deps }, now: T0 + 86400000 });
  assert.equal(asked.length, 0);
});

/* ---------- the 2026-12-05 audit: builder imports and builder traces ---------- */

// Owner imports skip a contact GHL already has as an agent or a buyer; the
// builder import tagged whatever contact matched the number, so a listing
// agent (an agent-outreach tag, a brokerage email) could go into the buyer
// book as a builder.
test("a listing agent found in builder lookups is not tagged as a builder", async () => {
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  try {
    const g = ghl();
    const book = {
      "+14255550101": { id: "c-outreach", tags: ["agent-outreach-test-batch"] },
      "+14255550102": { id: "c-brokerage", tags: [], email: "someone@example-realty.test" },
      "+14255550103": { id: "c-retired", tags: ["lot-listing-agent"] },
      "+14255550104": { id: "c-buyer", tags: ["investor", "builder"] },
    };
    const byId = Object.fromEntries(Object.values(book).map((c) => [c.id, c]));
    g.deps.findDuplicateContact = async ({ phone }) => (book[phone] ? { id: book[phone].id } : null);
    g.deps.getContact = async (id) => byId[id] || null;
    const row = (n) => ({ builderKey: `nb:${n}`, pocketId: "clyde-hill",
      doc: { address: `${n} Summit Dr, Clyde Hill, WA 98004`, exitPrice: 4000000, reach: "builder", builderContact: { entity: `Summit ${n} LLC`, phone: `+1425555010${n}`, principal: "", source: "lni" } } });
    await store.upsertLotBuilders("L40", [1, 2, 3, 4, 5].map(row));
    for (const n of [1, 2, 3, 4, 5]) await store.setLotBuilder("L40", `nb:${n}`, { status: "new" });
    const saved = { ...ON({ focus: "builders", traceDailyCap: 0 }), apifyToken: "" };
    const out = await runLotFinder({ client: {}, locationId: "L40", saved, store, deps: { fetch: fetchStub(PHONES), resolveBuilderContact: async () => null, ...g.deps }, now: T0 });
    const builderTagged = g.tagged.filter((t) => t.tags.includes("builder")).map((t) => t.id).sort();
    assert.deepEqual(builderTagged, ["c-1", "c-buyer"], "a buyer already in the book, and a new contact; never an agent");
    assert.equal(out.builders.skipped, 3);
    assert.equal(out.builders.updated, 1);
    assert.equal(out.builders.created, 1);
    const rows = new Map((await store.listLotBuilders("L40")).map((r) => [r.builderKey, r]));
    for (const n of [1, 2, 3]) {
      assert.equal(rows.get(`nb:${n}`).status, "skipped", `nb:${n}`);
      assert.match(rows.get(`nb:${n}`).doc.why, /^already in GHL as an agent/, `nb:${n}`);
    }
    assert.equal(rows.get("nb:4").status, "imported");
    assert.equal(rows.get("nb:5").status, "imported");
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; }
});

// The day's trace cap was worked out per run, and with no owner trace the
// cursor kept the old count: a second run the same day traced builders again.
test("builder skip traces count toward the daily trace cap", async () => {
  const g = ghl();
  const asked = [];
  let n = 0;
  const resolveBuilderContact = async ({ address, allowTrace }) => {
    asked.push({ address, allowTrace });
    return allowTrace ? { entity: "", phone: `+1206555${String(++n).padStart(4, "0")}`, principal: "Pat Example", source: "trace", credits: 2 } : { entity: "", phone: "", principal: "", source: "none" };
  };
  const row = (k) => ({ builderKey: `nb:${k}`, pocketId: "clyde-hill", doc: { address: `${k} Birch Ln, Clyde Hill, WA 98004`, exitPrice: 4000000, builder: "", reach: "none" } });
  const saved = { ...ON({ focus: "builders", traceDailyCap: 2 }), apifyToken: "" };
  await store.upsertLotBuilders("L41", ["a1", "a2", "a3"].map(row));
  const first = await runLotFinder({ client: {}, locationId: "L41", saved, store, deps: { fetch: fetchStub(PHONES), resolveBuilderContact, ...g.deps }, now: T0 });
  assert.equal(first.builderLookups.traced, 2, "the day's cap");
  assert.equal(asked.filter((a) => a.allowTrace).length, 2);
  // Run now again, the same day, with new builders to look up.
  asked.length = 0;
  await store.upsertLotBuilders("L41", ["b1", "b2"].map(row));
  const second = await runLotFinder({ client: {}, locationId: "L41", saved, store, deps: { fetch: fetchStub(PHONES), resolveBuilderContact, ...g.deps }, now: T0 + 3600000 });
  assert.equal(second.builderLookups.traced, 0, "the cap is spent for today");
  assert.ok(asked.length > 0 && asked.every((a) => a.allowTrace === false), JSON.stringify(asked));
  // Tomorrow the cap is fresh.
  asked.length = 0;
  await store.upsertLotBuilders("L41", ["c1"].map(row));
  const third = await runLotFinder({ client: {}, locationId: "L41", saved, store, deps: { fetch: fetchStub(PHONES), resolveBuilderContact, ...g.deps }, now: T0 + 86400000 });
  assert.equal(third.builderLookups.traced, 1);
});

// The 2026-12-05 audit: the bot filed an owner's own number as "countered"
// on the machine's unpriced lot offer, and an owner's "no" as "passed", and
// either one read as Matt's lot offer, so the owner dropped off the list Matt
// calls from. Only what Matt drove counts: a number of his, an offer he
// sent, or a pass he made himself.
test("an owner who names their price stays on Owners who answered", async () => {
  const { ownersWhoAnswered } = await import("./lot-finder.js");
  const L = "L42";
  const LOT = { type: "sfr", lane: "luxury", by: "underwrite" };
  const at = (minutes) => new Date(T0 - minutes * 60000).toISOString();
  const replied = (contactId, minutes) => recordEvent({ store, locationId: L, contactId, party: "owner", type: "lot_owner_replied",
    at: at(minutes), address: `${minutes} Cedar Ct`, source: "conversation", ref: `ra-${contactId}`, dedupeKey: `lot_owner_replied:ra-${contactId}` });
  const lotOffer = (contactId, minutes, over = {}) => store.createOffer({ locationId: L, contactId, address: `${minutes} Cedar Ct, Clyde Hill, WA 98004`, cashAmount: 0, asset: LOT, ...over });
  const statusEvent = (contactId, offer, type, source, minutes) => recordEvent({ store, locationId: L, contactId, party: "agent", type, at: at(minutes),
    address: offer.address, offerId: offer.id, source, ref: offer.id, dedupeKey: `${type}:${offer.id}:${source}` });

  // Named their price: the bot filed it as their counter, with no number of ours.
  await replied("c-named", 10);
  await lotOffer("c-named", 10, { status: "countered", statusHistory: [{ status: "countered", ts: at(9), amount: 2400000 }], counter: { amount: 2400000, at: at(9), source: "conversation" } });
  // Said no: the bot filed it as their pass.
  await replied("c-no", 20);
  const no = await lotOffer("c-no", 20, { status: "passed", statusHistory: [{ status: "passed", ts: at(19) }] });
  await statusEvent("c-no", no, "offer_passed", "conversation", 19);
  // The nightly sweep closed the machine's unpriced offer.
  await replied("c-swept", 30);
  await lotOffer("c-swept", 30, { status: "we_passed", retired: { at: at(29), by: "conversation", reason: "our reply passed on the house" } });
  // Matt's own: their no marked by him, his own pass, a number he sent.
  await replied("c-matt-they", 40);
  const theirs = await lotOffer("c-matt-they", 40, { status: "passed", statusHistory: [{ status: "passed", ts: at(39) }] });
  await statusEvent("c-matt-they", theirs, "offer_passed", "operator", 39);
  await replied("c-matt-we", 50);
  const ours = await lotOffer("c-matt-we", 50, { status: "we_passed", statusHistory: [{ status: "we_passed", ts: at(49) }] });
  await statusEvent("c-matt-we", ours, "offer_we_passed", "operator", 49);
  await replied("c-priced", 60);
  await lotOffer("c-priced", 60, { status: "sent", cashAmount: 2100000 });

  const rows = await ownersWhoAnswered({ store, locationId: L, now: T0 });
  assert.deepEqual(rows.map((r) => r.contactId), ["c-named", "c-no", "c-swept"]);
});

// Audit 2026-12-10 (UX10-F4): the list gave no hint of what each owner said,
// so a "no" read the same as "what's your number?", and past 50 the rest
// fell off with no word. The gist comes off what the record already holds
// (the conversation's filing on their lot offer, a call), never their words.
test("Owners who answered says what each owner said and how many more answered past the cap", async () => {
  const { answeredOwners, ownersWhoAnswered } = await import("./lot-finder.js");
  const L = "L43";
  const LOT = { type: "sfr", lane: "luxury", by: "underwrite" };
  const at = (minutes) => new Date(T0 - minutes * 60000).toISOString();
  const replied = (contactId, minutes, data = {}) => recordEvent({ store, locationId: L, contactId, party: "owner", type: "lot_owner_replied",
    at: at(minutes), address: `${minutes} Fern Way`, source: "conversation", ref: `ra-${contactId}-${minutes}`, dedupeKey: `lot_owner_replied:ra-${contactId}-${minutes}`,
    data: { channel: "sms", call: false, ...data } });
  const lotOffer = (contactId, minutes, over = {}) => store.createOffer({ locationId: L, contactId, address: `${minutes} Fern Way, Clyde Hill, WA 98004`, cashAmount: 0, asset: LOT, ...over });

  await replied("c-no", 10);
  const no = await lotOffer("c-no", 10, { status: "passed", statusHistory: [{ status: "passed", ts: at(9) }] });
  await recordEvent({ store, locationId: L, contactId: "c-no", party: "agent", type: "offer_passed", at: at(9), address: no.address, offerId: no.id,
    source: "conversation", ref: no.id, dedupeKey: `offer_passed:${no.id}:conversation` });
  await replied("c-named", 20);
  await lotOffer("c-named", 20, { status: "countered", statusHistory: [{ status: "countered", ts: at(19), amount: 2400000 }], counter: { amount: 2400000, at: at(19), source: "conversation" } });
  await replied("c-called", 30, { channel: "call", call: true });
  await replied("c-quiet", 40);

  const all = await answeredOwners({ store, locationId: L, now: T0 });
  assert.deepEqual(all.owners.map((r) => [r.contactId, r.said]), [
    ["c-no", { kind: "no" }],
    ["c-named", { kind: "number", amount: 2400000 }],
    ["c-called", { kind: "call" }],
    ["c-quiet", null],
  ]);
  assert.equal(all.more, 0);

  const capped = await answeredOwners({ store, locationId: L, now: T0, limit: 2 });
  assert.deepEqual(capped.owners.map((r) => r.contactId), ["c-no", "c-named"]);
  assert.equal(capped.more, 2, "two more answered past the two shown");
  // The old call still answers the rows alone.
  assert.deepEqual((await ownersWhoAnswered({ store, locationId: L, now: T0, limit: 2 })).map((r) => r.contactId), ["c-no", "c-named"]);
});

// Review 2026-12-10: the newest lot offer's filing won over the owner's
// newest answer, so an owner filed as a "no" weeks ago who wrote back (or
// called) still read "said no", and Matt would skip a live owner.
test("an owner filed as a no who answered again since doesn't read 'said no'", async () => {
  const { answeredOwners } = await import("./lot-finder.js");
  const L = "L44";
  const LOT = { type: "sfr", lane: "luxury", by: "underwrite" };
  const at = (minutes) => new Date(T0 - minutes * 60000).toISOString();
  const replied = (contactId, minutes, data = {}) => recordEvent({ store, locationId: L, contactId, party: "owner", type: "lot_owner_replied",
    at: at(minutes), address: `${minutes} Alder Way`, source: "conversation", ref: `ra-${contactId}-${minutes}`, dedupeKey: `lot_owner_replied:ra-${contactId}-${minutes}`,
    data: { channel: "sms", call: false, ...data } });
  const passedOffer = async (contactId, minutes) => {
    const o = await store.createOffer({ locationId: L, contactId, address: `${minutes} Alder Way, Clyde Hill, WA 98004`, cashAmount: 0, asset: LOT,
      status: "passed", statusAt: at(minutes), statusHistory: [{ status: "passed", ts: at(minutes) }] });
    await recordEvent({ store, locationId: L, contactId, party: "agent", type: "offer_passed", at: at(minutes), address: o.address, offerId: o.id,
      source: "conversation", ref: o.id, dedupeKey: `offer_passed:${o.id}:conversation` });
  };
  // Said no three weeks ago, then wrote back today.
  await replied("c-again", 30000);
  await passedOffer("c-again", 29990);
  await replied("c-again", 10);
  // Said no three weeks ago, then called today.
  await replied("c-rang", 30000);
  await passedOffer("c-rang", 29990);
  await replied("c-rang", 20, { channel: "call", call: true });
  // Said no today: that is still the gist.
  await replied("c-no", 30);
  await passedOffer("c-no", 29);

  const { owners } = await answeredOwners({ store, locationId: L, now: T0 });
  assert.deepEqual(owners.map((r) => [r.contactId, r.said]), [
    ["c-again", null],
    ["c-rang", { kind: "call" }],
    ["c-no", { kind: "no" }],
  ]);
});

// Review 2026-12-10: the "filed before their newest answer" cut dropped a
// counter's number too. On real data the one owner with a figure on file
// ($2.4M, filed 12-04) wrote again 12-07 and showed nothing. A stale "no" is
// dropped; a number they named stays, marked as named earlier.
test("an owner who named a number and texted again still shows the number", async () => {
  const { answeredOwners } = await import("./lot-finder.js");
  const L = "L46";
  const LOT = { type: "sfr", lane: "luxury", by: "underwrite" };
  const at = (minutes) => new Date(T0 - minutes * 60000).toISOString();
  const replied = (contactId, minutes, data = {}) => recordEvent({ store, locationId: L, contactId, party: "owner", type: "lot_owner_replied",
    at: at(minutes), address: `${minutes} Spruce Way`, source: "conversation", ref: `ra-${contactId}-${minutes}`, dedupeKey: `lot_owner_replied:ra-${contactId}-${minutes}`,
    data: { channel: "sms", call: false, ...data } });
  const countered = (contactId, minutes) => store.createOffer({ locationId: L, contactId, address: `${minutes} Spruce Way, Clyde Hill, WA 98004`, cashAmount: 0, asset: LOT,
    status: "countered", statusAt: at(minutes), statusHistory: [{ status: "countered", ts: at(minutes), amount: 2400000 }], counter: { amount: 2400000, at: at(minutes), source: "conversation" } });
  // Named $2.4M three days ago, texted again today.
  await replied("c-texted", 4400);
  await countered("c-texted", 4390);
  await replied("c-texted", 10);
  // Named $2.4M three days ago, called today.
  await replied("c-rang", 4400);
  await countered("c-rang", 4390);
  await replied("c-rang", 20, { channel: "call", call: true });
  // Named it today: no "earlier".
  await replied("c-now", 30);
  await countered("c-now", 29);

  const { owners } = await answeredOwners({ store, locationId: L, now: T0 });
  assert.deepEqual(owners.map((r) => [r.contactId, r.said]), [
    ["c-texted", { kind: "number", amount: 2400000, earlier: true }],
    ["c-rang", { kind: "number", amount: 2400000, earlier: true, call: true }],
    ["c-now", { kind: "number", amount: 2400000 }],
  ]);
});

// Review 2026-12-10: the shell reads Owners who answered on every app load for
// the Luxury pill. Measured at 3.9 s, one owner after another; heavy reads
// were the 12-01 outage. A few-minute copy per location answers the pill, the
// owners are read a few at a time, and Luxury asks for a fresh read.
test("the Luxury pill's owner count doesn't redo the heavy read on every app load", async () => {
  const { cachedAnsweredOwners, _resetAnsweredCache } = await import("./lot-finder.js");
  const L = "L45";
  _resetAnsweredCache();
  for (let i = 0; i < 12; i++) {
    await recordEvent({ store, locationId: L, contactId: `c-${i}`, party: "owner", type: "lot_owner_replied", at: new Date(T0 - (i + 1) * 60000).toISOString(),
      address: `${i} Birch Ln`, source: "conversation", ref: `ra-c-${i}`, dedupeKey: `lot_owner_replied:ra-c-${i}` });
  }
  const real = { since: store.listContactEventsSince, offers: store.listOffers };
  let eventReads = 0, inFlight = 0, most = 0;
  store.listContactEventsSince = async (...a) => { eventReads++; return real.since.apply(store, a); };
  store.listOffers = async (...a) => {
    inFlight++; most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    try { return await real.offers.apply(store, a); } finally { inFlight--; }
  };
  try {
    const first = await cachedAnsweredOwners({ store, locationId: L, now: T0 });
    assert.equal(first.owners.length, 12);
    assert.deepEqual(first.owners.map((r) => r.contactId), Array.from({ length: 12 }, (_, i) => `c-${i}`), "newest first, as before");
    assert.ok(most > 1 && most <= 8, `a few owners at a time, not one by one nor all at once (${most})`);
    // Two concurrent loads and one a minute later share the one read.
    await Promise.all([cachedAnsweredOwners({ store, locationId: L, now: T0 + 1000 }), cachedAnsweredOwners({ store, locationId: L, now: T0 + 1000 })]);
    await cachedAnsweredOwners({ store, locationId: L, now: T0 + 60000 });
    assert.equal(eventReads, 1, "one heavy read for the pill, however many loads");
    // Fresh (coming into Luxury) reads again; so does a copy past its minutes.
    await cachedAnsweredOwners({ store, locationId: L, now: T0 + 61000, fresh: true });
    assert.equal(eventReads, 2);
    await cachedAnsweredOwners({ store, locationId: L, now: T0 + 61000 + 10 * 60000 });
    assert.equal(eventReads, 3);
  } finally {
    store.listContactEventsSince = real.since;
    store.listOffers = real.offers;
    _resetAnsweredCache();
  }
});

test("with Text cells on the do-not-call list on, the batch keeps an owner's own listed cell, never a litigator's, and owners dropped earlier for the list come back on the next run", async () => {
  const tracerfy = {
    submitTrace: async ({ traceType }) => ({ queueId: traceType === "normal" ? 701 : 702 }),
    queueStates: async () => new Map([[701, { pending: false, credits: 2 }], [702, { pending: false, credits: 2 }]]),
    queueRows: async ({ queueId }) => queueId === 701 ? [
      { address: "9 Lakeview Ln", city: "Clyde Hill", first_name: "Pat", last_name: "Example", primary_phone: "2065550142", primary_phone_type: "Mobile" },
      { address: "4 Ridge Rd", city: "Clyde Hill", first_name: "Sam", last_name: "Sample", primary_phone: "4255550199", primary_phone_type: "Mobile" },
    ] : [
      { address: "11 Lakeview Ln", city: "Clyde Hill", first_name: "Lee", last_name: "Holder", primary_phone: "2065550177", primary_phone_type: "Mobile" },
    ],
    submitDnc: async () => ({ queueId: 903 }),
    // Pat: on the list. Lee: on the list and a litigator. Sam: clean.
    dncResult: async () => ({ pending: false, credits: 3, byPhone: new Map([
      ["2065550142", { clean: false, dnc: true, litigator: false }],
      ["2065550177", { clean: false, dnc: true, litigator: true }],
      ["4255550199", { clean: true, dnc: false, litigator: false }],
    ]) }),
  };
  const g = ghl();
  const deps = { fetch: fetchStub(PHONES), tracerfy, sleep: async () => {}, batchPollMs: 0, ...g.deps };
  // Off (the default): Pat is dropped for the list, as before.
  await runLotFinder({ client: {}, locationId: "LB3", saved: ON({ traceVia: "batch", dailyNew: 0 }), store, deps, now: T0 });
  let by = Object.fromEntries((await store.listLotOwners("LB3")).map((r) => [r.ownerKey, r]));
  assert.equal(by["rapi:1001"].status, "no_phone");
  assert.match(by["rapi:1001"].doc.whyNoPhone, /do-not-call/);
  // On: the next run brings Pat back; Lee, a litigator, stays out.
  const out = await runLotFinder({ client: {}, locationId: "LB3", saved: ON({ traceVia: "batch", dailyNew: 0, textDncCells: true }), store, deps, now: T0 + 86400000 });
  by = Object.fromEntries((await store.listLotOwners("LB3")).map((r) => [r.ownerKey, r]));
  assert.equal(out.traced.requalified, 1);
  assert.equal(by["rapi:1001"].status, "traced", "imports stay dry in this test, so Pat waits as traced");
  assert.equal(by["rapi:1001"].doc.phones[0].number, "+12065550142");
  assert.equal(by["rapi:1001"].doc.phones[0].dnc, true, "the row says the number is on the list");
  assert.equal(by["rapi:1002"].status, "no_phone");
  assert.match(by["rapi:1002"].doc.whyNoPhone, /litigator/);
  assert.ok(out.rows.some((r) => r.ownerKey === "rapi:1001" && r.would === "import"), "Pat is in the day's import");

  // A fresh batch with the switch on keeps the listed cell straight away.
  const fresh = await runLotFinder({ client: {}, locationId: "LB4", saved: ON({ traceVia: "batch", dailyNew: 0, textDncCells: true }), store, deps, now: T0 });
  by = Object.fromEntries((await store.listLotOwners("LB4")).map((r) => [r.ownerKey, r]));
  assert.equal(by["rapi:1001"].status, "traced");
  assert.equal(by["rapi:1003"].status, "traced");
  assert.equal(by["rapi:1002"].status, "no_phone");
  assert.equal(fresh.traced.reachable, 2);
});

test("with Text cells on the do-not-call list on, a dry run only counts the owners it would bring back", async () => {
  const g = ghl();
  // The instant lookup: 4 Ridge Rd's own top cell is on the list.
  await runLotFinder({ client: {}, locationId: "LB5", saved: ON({ dailyNew: 0 }), store, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
  const before = Object.fromEntries((await store.listLotOwners("LB5")).map((r) => [r.ownerKey, r]));
  assert.equal(before["rapi:1003"].status, "no_phone");
  const dry = await runLotFinder({ client: {}, locationId: "LB5", saved: ON({ dailyNew: 0, textDncCells: true }), store, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 86400000, dryRun: true });
  assert.equal(dry.traced.wouldRequalify, 1);
  assert.equal((await store.listLotOwners("LB5")).find((r) => r.ownerKey === "rapi:1003").status, "no_phone", "nothing written");
  const live = await runLotFinder({ client: {}, locationId: "LB5", saved: ON({ dailyNew: 0, textDncCells: true }), store, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 86400000 });
  assert.equal(live.traced.requalified, 1);
  const row = (await store.listLotOwners("LB5")).find((r) => r.ownerKey === "rapi:1003");
  assert.equal(row.status, "traced");
  assert.equal(row.doc.phones[0].number, "+14255550199", "the owner's own top cell, never the landline under it");
});

test("an owner's follow-up says Zillow's number only when it's under 90% of the land value, and Zillow is asked only about owners whose follow-up is due", async () => {
  const { streetKey } = await import("./comps-zillow.js");
  const seed = async (loc) => {
    const owners = [
      { key: "under", street: "21 Cedar Ln", land: 2_000_000 },    // Zestimate 1.5M: quoted
      { key: "over", street: "23 Cedar Ln", land: 2_000_000 },     // Zestimate 2.5M: no number
      { key: "noland", street: "25 Cedar Ln", land: null },         // no county land value: never asked
      { key: "notdue", street: "27 Cedar Ln", land: 2_000_000, fresh: true }, // first text went an hour ago
    ];
    for (const o of owners) {
      await store.upsertLotOwners(loc, [{ ownerKey: o.key, pocketId: pocket.id, doc: { first: "Robin", last: "Example", house: { street: o.street, city: "Clyde Hill", state: "WA", zip: "98004" }, landValue: o.land } }]);
      await store.setLotOwner(loc, o.key, { status: "imported", contactId: `c-${o.key}`, importedAt: new Date(T0 - 3 * 86400000).toISOString() });
      const ev = (type, at, data) => recordEvent({ store, locationId: loc, contactId: `c-${o.key}`, party: "owner", type, at: new Date(at).toISOString(), source: "lot-finder", data });
      await ev("import", T0 - 3 * 86400000);
      await ev("lot_owner_queued", T0 - 3 * 86400000, { step: "open" });
      await ev("lot_owner_sent", o.fresh ? T0 - 3600000 : T0 - 2 * 86400000, { step: "open" });
    }
  };
  const asked = [];
  const zest = { "21 Cedar Ln": 1_496_000, "23 Cedar Ln": 2_500_000, "25 Cedar Ln": 900_000, "27 Cedar Ln": 1_000_000 };
  const fetchZestimates = async (addresses, token) => {
    assert.equal(token, "apify-key");
    asked.push(...addresses);
    return new Map(addresses.map((a) => [streetKey(a.split(",")[0]), zest[a.split(",")[0]]]));
  };
  const g = ghl();
  const follows = async (loc) => Object.fromEntries((await store.listReplyDrafts(loc, { limit: 50 })).filter((x) => x.outbound?.kind === "lot_owner_follow").map((x) => [x.outbound.ownerKey, x.reply]));

  // Off (the default): Zillow isn't asked, and no follow-up has a number.
  await seed("LZ1");
  await runLotFinder({ client: {}, locationId: "LZ1", saved: { ...ON({ traceDailyCap: 0, pockets: [{ ...pocket, enabled: true }] }), apifyToken: "apify-key" }, store, deps: { fetch: fetchStub({}), fetchZestimates, ...g.deps }, now: T0 });
  assert.deepEqual(asked, []);
  const off = await follows("LZ1");
  assert.ok(off.under && !/1\.5M|pay close/.test(off.under), off.under);

  // On: only the due owners with a land value are asked; only the one under 90% is quoted.
  await seed("LZ2");
  const out = await runLotFinder({ client: {}, locationId: "LZ2", saved: { ...ON({ traceDailyCap: 0, quoteZestimate: true }), apifyToken: "apify-key" }, store, deps: { fetch: fetchStub({}), fetchZestimates, ...g.deps }, now: T0 });
  assert.deepEqual(asked.map((a) => a.split(",")[0]).sort(), ["21 Cedar Ln", "23 Cedar Ln"]);
  assert.equal(out.zestimates.asked, 2);
  assert.equal(out.zestimates.quoted, 1);
  const on = await follows("LZ2");
  assert.match(on.under, /1\.5M/);
  assert.match(on.under, /pay close to/);
  assert.doesNotMatch(on.under, /\$/);
  assert.ok(on.over && !/2\.5M|pay close/.test(on.over), on.over);
  assert.ok(on.noland && !/pay close/.test(on.noland), on.noland);
  assert.equal(on.notdue, undefined, "not due yet: no follow-up");
  const row = await store.getLotOwner("LZ2", "under");
  assert.equal(row.doc.zestimate, 1_496_000, "kept on the owner, so a second run doesn't pay to ask again");
  assert.ok(row.doc.zestimateAt);
});

test("the Zestimate lookup asks Zillow in runs of 40, keeps each house's Zestimate, and leaves out a house Zillow can't read", async () => {
  const { fetchZestimates } = await import("./rehab-scan.js");
  const { streetKey } = await import("./comps-zillow.js");
  const real = globalThis.fetch;
  const runs = [];
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /zillow-detail-scraper/);
    const { addresses } = JSON.parse(init.body);
    runs.push(addresses.length);
    return { ok: true, status: 200, json: async () => addresses.map((a, i) => (i === 0 ? { isValid: false } : { address: { streetAddress: a.split(",")[0] }, zestimate: 1_000_000 + i })) };
  };
  try {
    const addrs = Array.from({ length: 85 }, (_, i) => `${i + 1} Test Way, Bellevue, WA 98004`);
    const got = await fetchZestimates(addrs, "apify-key");
    assert.deepEqual(runs.sort((a, b) => b - a), [40, 40, 5]);
    assert.equal(got.size, 82, "the first house of each run couldn't be read");
    assert.equal(got.get(streetKey("2 Test Way")), 1_000_001);
    assert.equal(got.has(streetKey("1 Test Way")), false);
    assert.equal((await fetchZestimates(addrs, "")).size, 0, "no token: nothing asked");
  } finally { globalThis.fetch = real; }
});

test("a first text held for reading like a machine goes out once the rewrite reads clean, instead of staying held for the old words", async () => {
  // 2026-12-10: 113 no-name first texts were held for a bare "Hi,". The fix
  // rewrote them, but each kept its old flag and stayed a draft.
  process.env.OUTREACH_IMPORTS_ENABLED = "true";
  process.env.OWNER_SMS_ENABLED = "true";
  try {
    const g = ghl();
    const saved = ON({ traceDailyCap: 5, autoSend: true });
    await runLotFinder({ client: {}, locationId: "L-held", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 });
    const d = (await store.listReplyDrafts("L-held", { limit: 10 })).find((x) => x.outbound?.kind === "lot_owner_open");
    const flag = "reads like a machine: a greeting with no name";
    await store.updateReplyDraft(d.id, { ...d, status: "draft", sendAt: null, reply: "Hi, Matt Shepherd here. I work with builders in Clyde Hill. Would you ever consider selling 9 Lakeview Ln?",
      flags: [flag], needsHuman: true, humanReason: "reads like a machine: a greeting with no name", autoSendable: false, autoSend: { decided: false, reason: "it waits for you: it reads like a machine" } });
    const again = await runLotFinder({ client: {}, locationId: "L-held", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 600000 });
    assert.equal(again.texts.refreshed, 1);
    const fresh = (await store.listReplyDrafts("L-held", { limit: 10 })).find((x) => x.id === d.id);
    assert.doesNotMatch(fresh.reply, /^Hi,/);
    assert.deepEqual(fresh.flags, []);
    assert.equal(fresh.needsHuman, false);
    assert.equal(fresh.status, "scheduled");
    assert.ok(fresh.sendAt);

    // Already in the new words but still held (rewritten before this fix): the hold goes too.
    const clean = fresh.reply;
    await store.updateReplyDraft(d.id, { ...fresh, status: "draft", sendAt: null, flags: [flag], needsHuman: true, humanReason: flag, autoSendable: false });
    const third = await runLotFinder({ client: {}, locationId: "L-held", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 900000 });
    assert.equal(third.texts.refreshed, 0);
    const same = (await store.listReplyDrafts("L-held", { limit: 10 })).find((x) => x.id === d.id);
    assert.equal(same.reply, clean);
    assert.equal(same.status, "scheduled");
    assert.deepEqual(same.flags, []);

    // A flag that isn't about the words (a hold someone else put on it) stays, and so does the draft.
    await store.updateReplyDraft(d.id, { ...fresh, status: "draft", sendAt: null, reply: "Hi, old words", flags: ["Matt is handling this one"] });
    await runLotFinder({ client: {}, locationId: "L-held", saved, store, sendsEnabled: true, deps: { fetch: fetchStub(PHONES), ...g.deps }, now: T0 + 1200000 });
    const kept = (await store.listReplyDrafts("L-held", { limit: 10 })).find((x) => x.id === d.id);
    assert.equal(kept.status, "draft");
    assert.deepEqual(kept.flags, ["Matt is handling this one"]);
  } finally { delete process.env.OUTREACH_IMPORTS_ENABLED; delete process.env.OWNER_SMS_ENABLED; }
});

// Matt, 2026-12-14: 1,104 owners texted, 34 answers, and the three who asked
// for a number sat in one list with the noes, with no address and nowhere to
// write what he told them.
test("an owner who asked for a price is on the seller board with Matt's number, not lost among the noes", async () => {
  const { answeredOwners, markSeller, _resetAnsweredCache } = await import("./lot-finder.js");
  _resetAnsweredCache();
  const L = "L-sellers";
  const at = (minutes) => new Date(T0 - minutes * 60000).toISOString();
  const replied = (contactId, minutes, read) => recordEvent({ store, locationId: L, contactId, party: "owner", type: "lot_owner_replied", at: at(minutes),
    address: `${minutes} Alder St`, source: "conversation", ref: `s-${contactId}-${minutes}`, dedupeKey: `lot_owner_replied:s-${contactId}-${minutes}`, data: { channel: "sms", call: false, read } });
  await store.upsertContactProfile(L, "s-ask", { party: "owner", name: "Robin Sample" });
  await replied("s-ask", 30, "price");
  await replied("s-ask", 20, "unclear");
  await replied("s-no", 25, "no");
  await replied("s-gone", 24, "interested");
  await recordEvent({ store, locationId: L, contactId: "s-gone", party: "owner", type: "unsubscribed", at: at(5), source: "conversation", ref: "x" });
  await replied("s-priced", 23, "price");
  await store.createOffer({ locationId: L, contactId: "s-priced", address: "23 Alder St, Bellevue, WA 98008", status: "sent", cashAmount: 1200000, asset: { type: "sfr", lane: "luxury", by: "you" } });

  const first = await answeredOwners({ store, locationId: L, now: T0 });
  assert.deepEqual(first.leads.map((l) => [l.contactId, l.name, l.read, l.stage, l.price]), [
    ["s-ask", "Robin Sample", "price", "new", null],
    ["s-priced", "", "price", "offered", 1200000],
  ]);
  assert.deepEqual(first.owners.map((o) => [o.contactId, o.said]), [["s-no", { kind: "no" }]], "a lead isn't listed twice, and a no says so");
  // 2026-12-15: our offer is tied to the seller, off every offer on the contact, with the day it went.
  const priced = first.leads.find((x) => x.contactId === "s-priced");
  assert.deepEqual([priced.offer.status, priced.offer.cashAmount, typeof priced.offer.id, Boolean(priced.priceAt)], ["sent", 1200000, "string", true]);
  assert.equal(first.leads.find((x) => x.contactId === "s-ask").offer, null);

  assert.equal((await markSeller({ store, locationId: L, contactId: "s-ask", patch: { stage: "offered", price: "$1,150,000" }, now: T0 })).ok, true);
  assert.equal((await markSeller({ store, locationId: L, contactId: "s-ask", patch: { followUpOn: "2026-12-18", note: "wants a fast close" }, now: T0 + 1000 })).ok, true);
  assert.equal((await markSeller({ store, locationId: L, contactId: "s-ask", patch: { stage: "won" }, now: T0 })).ok, false);
  const l = (await answeredOwners({ store, locationId: L, now: T0 + 2000 })).leads.find((x) => x.contactId === "s-ask");
  assert.deepEqual([l.stage, l.price, l.followUpOn, l.note, l.street], ["offered", 1150000, "2026-12-18", "wants a fast close", "20 Alder St"]);

  await markSeller({ store, locationId: L, contactId: "s-no", patch: { stage: "new" }, street: "25 Alder St", now: T0 });
  await markSeller({ store, locationId: L, contactId: "s-ask", patch: { stage: "closed" }, now: T0 + 3000 });
  const last = await answeredOwners({ store, locationId: L, now: T0 + 4000 });
  assert.deepEqual(last.leads.map((x) => x.contactId).sort(), ["s-no", "s-priced"], "Matt can put anyone on the board, and take anyone off");
  assert.deepEqual(last.owners, []);
});

// Matt, 2026-12-15: "need a way to manually add sellers in the luxury lane to keep track of".
test("a seller Matt adds by hand is on the list under their GHL contact, once, and nothing is texted", async () => {
  const { answeredOwners, markSeller, _resetAnsweredCache } = await import("./lot-finder.js");
  const { default: createLotFinderRouter } = await import("./routes/lot-finder.js");
  _resetAnsweredCache();
  const L = "L-add";
  const book = { "g-old": { id: "g-old", firstName: "Lee", lastName: "Sample", phone: "+12065550111", tags: [] }, "g-agent": { id: "g-agent", firstName: "Jo", lastName: "Broker", tags: ["agent"] }, "g-out": { id: "g-out", firstName: "Sam", tags: [] } };
  const created = [], tagged = [];
  const deps = {
    findDuplicateContact: async ({ phone }) => Object.values(book).find((c) => c.phone === phone) || null,
    getContact: async (id) => book[id],
    createContact: async (b) => { created.push(b); const id = `g-new-${created.length}`; book[id] = { id, ...b }; return id; },
    addContactTags: async (id, tags) => { tagged.push([id, tags]); },
  };
  const router = createLotFinderRouter({ resolveLocation: () => ({ locationId: L, client: null }), getSettings: async () => ({ conversationAi: { routing: { agentTags: ["agent"] } } }), deps });
  const add = async (body) => {
    const layer = router.stack.find((l) => l.route?.path === "/sellers" && l.route.methods.post);
    const out = { code: 200 };
    const res = { status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } };
    await layer.route.stack[0].handle({ query: {}, body }, res, () => {});
    return out;
  };
  const leads = async () => (await answeredOwners({ store, locationId: L })).leads;

  const made = await add({ name: "Robin Sample", phone: "206-555-0142", address: "4 Fern Way, Medina, WA", stage: "talk", note: "met at the open house" });
  assert.equal(made.code, 200, JSON.stringify(made.body));
  assert.deepEqual([created[0].firstName, created[0].lastName, created[0].phone, created[0].address1, created[0].tags], ["Robin", "Sample", "+12065550142", "4 Fern Way", ["lot-owner"]]);
  assert.deepEqual((await leads()).map((l) => [l.contactId, l.name, l.street, l.stage, l.note]), [["g-new-1", "Robin Sample", "4 Fern Way", "talk", "met at the open house"]]);

  // Added again: refused, and what he saved since stands.
  await markSeller({ store, locationId: L, contactId: "g-new-1", patch: { stage: "offered", price: 2000000 }, now: Date.now() + 1000 });   // later than the add, never the same millisecond
  const again = await add({ name: "Robin S", phone: "2065550142" });
  assert.deepEqual([again.code, created.length], [409, 1]);
  assert.match(again.body.error, /already on the list, under Offer out/);
  assert.equal((await leads())[0].price, 2000000);

  // A phone GHL already has is that contact, and the answer says whose it is.
  const old = await add({ name: "L Sample", phone: "2065550111" });
  assert.deepEqual([old.body.contactId, old.body.name, old.body.matched, created.length], ["g-old", "Lee Sample", true, 1]);
  assert.deepEqual(tagged, [["g-old", ["lot-owner"]]]);

  // An agent who is selling keeps their tags; someone who opted out is refused, not silently left off.
  assert.equal((await add({ contactId: "g-agent" })).code, 200);
  assert.equal(tagged.length, 1);
  await recordEvent({ store, locationId: L, contactId: "g-out", type: "unsubscribed", source: "conversation", ref: "x" });
  const out = await add({ contactId: "g-out" });
  assert.deepEqual([out.code, /opted out/.test(out.body.error)], [409, true]);
  assert.equal((await add({ note: "no one" })).code, 400);

  assert.deepEqual((await leads()).map((l) => l.contactId).sort(), ["g-agent", "g-new-1", "g-old"]);
  assert.deepEqual([...(await store.listReplyDrafts(L, { limit: 50 }))], [], "no text was written");
});
