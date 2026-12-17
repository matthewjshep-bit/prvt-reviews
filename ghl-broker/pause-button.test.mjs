// pause-button.test.mjs — what "Pause all automatic texts" (Automation → On &
// off) holds, and what turning it back on does (2026-12-16). The words beside
// the button say the same things (messaging-app/src/AutopilotCard.jsx), so a
// rule that changes here changes them too.
//
// The router, the outbox scheduler, the nightly check and the JSON store are
// the real ones. Nothing is sent and no request leaves. Invented people.
//
//   node --test pause-button.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pause-button-test-"));
delete process.env.DATABASE_URL;
process.env.CARD_SENDS_ENABLED = "true";

const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
const { sendDueDrafts } = await import("./conversation-scheduler.js");
const { runConversationAudit } = await import("./conversation-audit.js");
const { ownerHoldsFor } = await import("./lot-finder.js");
const { conversationConfig } = await import("./reply-agent.js");
await store.init();

let LOC = "";
const client = { call: async () => ({}) };
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (String(input?.url || input).startsWith("http://127.0.0.1:")) return realFetch(input, init);
  throw new Error("no outside request in this test");
};
const app = express();
app.use(express.json());
app.use("/offers", createOffersRouter({ resolveLocation: () => ({ locationId: LOC, client }), uploadDir: process.env.DATA_DIR, publicBaseUrl: "http://broker.test" }));
const server = app.listen(0);
test.after(() => { globalThis.fetch = realFetch; server.closeAllConnections(); server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const press = async (enabled) => (await realFetch(`http://127.0.0.1:${server.address().port}/offers/automations/conversation/enabled`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }) })).json();

// A Tuesday evening, 7:20pm Pacific: the nightly check's hour.
const NOW = Date.parse("2026-10-07T02:20:00Z");
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const SETTINGS = {
  aiApiKey: "sk-ant-x",
  conversationAi: { version: 2, enabled: true, parties: { agent: { passNote: { enabled: false }, followUp: { enabled: true } } } },
  // Lot owners paused on Matt's word; some of the rest on, some off.
  lotFinder: { focus: "builders", autoSend: true },
  outreachAutopilot: { enabled: false, followUpEnabled: false },
  dispoAutopilot: { enabled: false, autoInvite: false },
};
// Every sort of text that can be counting down.
const KINDS = {
  "a follow-up on an offer": "offer_nudge", "an agent check-in": "agent_pulse", "a first text": "outreach_open",
  "a second first text": "outreach_nudge", "a deal text to a buyer": "blast_open", "a buyer check-in": "buyer_pulse",
  "a promise coming due": "promise_due", "a check-in we promised": "checkin_due", "a pass note": "pass_note",
  "a walkthrough ask": "showing_ask", "a walkthrough reminder": "showing_reminder", "a price-drop text": "price_drop",
  "an ask for their number": "take_check", "a soft number": "realm_check", "a lot owner's first text": "lot_owner_open",
  "a note to an attorney or title office": "gatekeeper_open",
};
const started = (kind, i) => store.createReplyDraft({ locationId: LOC, contactId: `c${i}`, party: /blast|buyer|showing_rem/.test(kind) ? "investor" : "agent",
  status: "scheduled", channel: "sms", inbound: "", reply: "Hi", intent: kind, outbound: { kind }, autoSendable: true, gateClean: true, sendAt: ago(0), createdAt: ago(5) });
const reply = () => store.createReplyDraft({ locationId: LOC, contactId: "r1", party: "agent", status: "scheduled", channel: "sms",
  inbound: "Any update?", reply: "Checking, back to you today.", intent: "question", autoSendable: true, gateClean: true, needsHuman: false, sendAt: ago(0), createdAt: ago(5) });
const tick = async (sent) => sendDueDrafts({
  store, locations: [{ locationId: LOC, client }], live: true, now: NOW, paceMs: 0,
  send: async ({ draftId }) => { sent.push(draftId); await store.updateReplyDraft(draftId, { ...(await store.getReplyDraft(draftId)), status: "sent" }); },
  enabledFor: async () => conversationConfig(await store.getOfferSettings(LOC)).enabled,
  heldKindsFor: async () => ownerHoldsFor({ saved: await store.getOfferSettings(LOC) }),
});
const scheduled = () => store.listReplyDrafts(LOC, { status: "scheduled", limit: 500 });

test("pausing holds every kind of scheduled text, a reply and an email too, and nothing leaves while it is paused", async () => {
  LOC = "loc-pause-1";
  await store.saveOfferSettings(LOC, SETTINGS);
  const made = {};
  let i = 0;
  for (const [name, kind] of Object.entries(KINDS)) made[name] = (await started(kind, ++i)).id;
  made["a reply to their text"] = (await reply()).id;
  made["an email"] = (await store.createReplyDraft({ locationId: LOC, contactId: "e1", party: "agent", status: "scheduled", channel: "email", inbound: "", reply: "Hi", outbound: { kind: "offer_nudge" }, sendAt: ago(0) })).id;

  const r = await press(false);
  assert.equal(r.held, Object.keys(made).length);
  for (const [name, id] of Object.entries(made)) {
    const d = await store.getReplyDraft(id);
    assert.equal(d.status, "draft", `${name} waits as a draft`);
    assert.equal(d.sendAt, null, name);
  }
  // One that was still being written when the button was pressed.
  const late = await started("agent_pulse", 99);
  const sent = [];
  await tick(sent);
  assert.deepEqual(sent, [], "nothing went out");
  assert.equal((await store.getReplyDraft(late.id)).status, "draft", "the late one was handed back, not sent");
});

test("turning automatic texts back on changes that one switch and nothing else: what was off stays off, lot owners above all", async () => {
  LOC = "loc-pause-2";
  await store.saveOfferSettings(LOC, SETTINGS);
  await press(true);                       // the stored shape, once normalised
  const before = await store.getOfferSettings(LOC);
  const owner = await started("lot_owner_open", 1);
  const checkIn = await started("agent_pulse", 2);
  await press(false);
  const paused = await store.getOfferSettings(LOC);
  assert.equal(paused.conversationAi.enabled, false);
  await press(true);
  const after = await store.getOfferSettings(LOC);
  assert.deepEqual(after, before, "every other setting is as it was");
  assert.equal(after.lotFinder.focus, "builders");
  assert.equal(after.conversationAi.parties.agent.passNote.enabled, false);
  assert.equal(after.outreachAutopilot.enabled, false);

  assert.deepEqual(await scheduled(), [], "turning it on schedules nothing");
  const sent = [];
  await tick(sent);
  assert.deepEqual(sent, []);
  for (const d of [owner, checkIn]) assert.equal((await store.getReplyDraft(d.id)).status, "draft");
  // Even an owner text somebody managed to schedule is handed back.
  const again = await started("lot_owner_open", 3);
  await tick(sent);
  assert.deepEqual(sent, []);
  assert.equal((await store.getReplyDraft(again.id)).status, "draft");
});

// What the screen must own up to: the nightly check sends a held reply the
// guard passed, and one the pause held is a held reply like any other.
test("after it is back on, the nightly check can still send a held reply to someone waiting on us, and no other held text", async () => {
  LOC = "loc-pause-3";
  await store.saveOfferSettings(LOC, SETTINGS);
  const answer = await reply();
  const others = [];
  let i = 0;
  for (const kind of Object.values(KINDS)) others.push(await started(kind, ++i));
  await press(false);
  const check = async () => runConversationAudit({ client, locationId: LOC, saved: await store.getOfferSettings(LOC), store, sendsEnabled: true, now: NOW, pace: 0, deps: {
    startReply: async () => ({ job: null }), startProactive: async () => ({ skipped: "test" }), startFollowUpSweep: () => null } });
  await check();
  assert.deepEqual(await scheduled(), [], "paused, the check puts nothing back");
  await press(true);
  assert.deepEqual(await scheduled(), []);
  await check();
  assert.deepEqual((await scheduled()).map((d) => d.id), [answer.id]);
  for (const d of others) assert.equal((await store.getReplyDraft(d.id)).status, "draft", d.outbound.kind);
});
