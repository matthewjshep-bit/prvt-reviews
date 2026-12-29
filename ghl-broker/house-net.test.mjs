// house-net.test.mjs — the check behind the reply agent: an agent's house with
// no row gets one, once, and nobody else's does. Invented people and houses.
//
//   node --test house-net.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-net-"));
delete process.env.DATABASE_URL;
const { store } = await import("./store.js");
const { maybeSweepHouses, inboundSince, HOUSE_NET_CURSOR } = await import("./house-net.js");
await store.init();
test.after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

const NOW = Date.now();
const MIN = 60000;
const saved = { conversationAi: { enabled: true } };
let n = 0;
function net({ texts, tags = ["agent"], over = {} }) {
  const locationId = `LOC-net-${++n}`;
  const logged = [];
  const deps = {
    inboundSince: async () => ({ complete: true, texts: texts.map((words, i) => ({ contactId: "c1", at: NOW - 60 * MIN + i, words })) }),
    getContact: async () => ({ id: "c1", tags }),
    expandLinks: async (t) => ({ text: t.replace("https://redf.in/x", "https://redf.in/x [listing link → 540 Birch St, Sumas, WA 98295]") }),
    logHouse: async ({ contactId, address }) => { logged.push(address); const o = await store.createOffer({ locationId, contactId, address, status: "draft" }); return { job: { offerId: o.id, finishedAt: "x" } }; },
    ...over,
  };
  return { locationId, logged, deps, go: (s = saved, now = NOW) => maybeSweepHouses({ client: {}, locationId, saved: s, store, deps, now }) };
}

test("an agent's houses the bot never got to are logged, from their words and behind a link, and only once", async () => {
  const x = net({ texts: ["what about 612 and 628 s alder st", "and this https://redf.in/x"] });
  assert.equal((await x.go()).logged, 3);
  assert.deepEqual(x.logged, ["612 S Alder St", "628 S Alder St", "540 Birch St, Sumas, WA 98295"]);
  for (const o of await store.listOffers(x.locationId, {})) await store.deleteOffer(o.id);
  assert.equal((await x.go()).logged, 0, "a row you deleted doesn't come back");
  assert.ok((await store.getJobCursor(x.locationId, HOUSE_NET_CURSOR)).at);
});

test("a house that has its row, a turnkey one our own text named, and a house from a buyer or an owner are left alone", async () => {
  const has = net({ texts: ["612 S Alder St needs a roof"] });
  await store.createOffer({ locationId: has.locationId, contactId: "c1", address: "612 S Alder St, Kent, WA 98031", status: "passed" });
  assert.equal((await has.go()).logged, 0);
  const ours = net({ texts: ["612 S Alder St is fully remodeled, turnkey"] });
  await store.appendContactEvents(ours.locationId, "c1", [{ type: "outreach_sent", party: "agent", at: new Date(NOW - 86400000).toISOString(), address: "612 S Alder St, Kent, WA 98031", source: "conversation" }]);
  assert.equal((await ours.go()).logged, 0);
  for (const tags of [["investor"], []]) assert.equal((await net({ texts: ["612 S Alder St needs a roof"], tags }).go()).logged, 0, tags.join());
});

test("with automatic pricing or the conversation off it does nothing, and a failed row is tried again", async () => {
  const x = net({ texts: ["612 S Alder St needs a roof"] });
  assert.equal(await x.go({ ...saved, autoPricing: { enabled: true }, autoUnderwriteMode: "engine" }), null);
  assert.equal(await x.go({ conversationAi: { enabled: false } }), null);
  const good = x.deps.logHouse;
  x.deps.logHouse = async () => { throw new Error("down"); };
  assert.equal((await x.go()).failed, 1);
  assert.equal(await store.getJobCursor(x.locationId, HOUSE_NET_CURSOR), null, "the cursor waits");
  x.deps.logHouse = good;
  assert.equal((await x.go()).logged, 1);
});

test("only their own texts since the last look are read", async () => {
  const m = (id, direction, minutes, body, messageType = "TYPE_SMS") => ({ id, direction, messageType, body, dateAdded: new Date(NOW - minutes * MIN).toISOString() });
  const client = { call: async (p) => (p.startsWith("/conversations/search")
    ? { conversations: p.includes("startAfterDate") ? [] : [{ id: "v1", contactId: "c1", lastMessageDate: NOW }] }
    : { messages: { messages: [m("1", "inbound", 5, "too new"), m("2", "inbound", 40, "theirs"), m("3", "outbound", 41, "ours"), m("4", "inbound", 42, "a call", "TYPE_CALL"), m("5", "inbound", 400, "old")] } }) };
  const r = await inboundSince({ client, locationId: "L", sinceMs: NOW - 100 * MIN, untilMs: NOW - 20 * MIN });
  assert.deepEqual([r.complete, r.texts.map((t) => t.words)], [true, ["theirs"]]);
});
