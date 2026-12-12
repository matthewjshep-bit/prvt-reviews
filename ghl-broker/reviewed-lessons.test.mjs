// reviewed-lessons.test.mjs — a correction Matt made on one thread, in the
// prompt for the next one like it. The real store, the real hand-reply path,
// the real assembly; only GHL and the model are stubs.
// Run: node --test reviewed-lessons.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "reviewed-lessons-test-"));
delete process.env.DATABASE_URL;
const { store } = await import("./store.js");
const { previewConversation } = await import("./reply-agent.js");
const { _resetLessons, reviewedLessonsFor } = await import("./reviewed-lessons.js");
const { sendHandReply } = await import("./hand-reply.js");
const { recordHandText } = await import("./hand-reply-sweep.js");
const { buildSystemPrompt } = await import("./conversation-prompt.js");
const { normalizeConversationAi } = await import("./shared/conversation-ai.js");
await store.init();

const iso = (h = 0) => new Date(Date.now() - h * 3600000).toISOString();
const THEIRS = "It's fully remodeled, totally turnkey";
const HIS = "Probably not one for us then. Got anything rougher?";
const corrected = (locationId, o = {}) => store.createReplyDraft({ id: crypto.randomUUID(), locationId, contactId: "other-agent", contactName: "Robin Vale", party: "agent", partySource: "tags", lane: "", channel: "sms",
  status: "sent", edited: true, autoSent: false, inbound: THEIRS, reply: "I completely understand!", sentText: HIS, createdAt: iso(30), sentAt: iso(29), ...o });
const client = { call: async (p) => (/^\/contacts\/[^/]+$/.test(p) ? { contact: { id: "c1", firstName: "Sam", tags: ["agent"] } } : p.startsWith("/conversations/search") ? { conversations: [] } : {}) };
const savedWith = (on) => ({ aiApiKey: "k", conversationAi: normalizeConversationAi({ enabled: true, learnFromReviews: { enabled: on } }) });
async function promptFor(locationId, { on = true, message = "This one's turnkey, seller just redid it", fakeParty = "agent" } = {}) {
  _resetLessons();
  let seen = null;
  await previewConversation({ client, locationId, saved: savedWith(on), store, contactId: "", message, fakeParty,
    deps: { draft: async (args) => { seen = args; return { intent: "other", confidence: "high", needsHuman: false, humanReason: "", reply: "ok", summary: "", propertyAddress: "", counterAmount: 0 }; } } });
  return seen.context.text;
}

test("a reply Matt rewrote for one agent is in front of the bot when another writes the same kind of text", async () => {
  await corrected("L1");
  const text = await promptFor("L1");
  assert.match(text, /HOW THE OWNER CORRECTED REPLIES TO TEXTS LIKE THIS ONE/);
  assert.ok(text.includes(HIS));
  assert.doesNotMatch(text, /Robin|Vale/);
});

test("with the switch off the prompt is what it was", async () => {
  assert.doesNotMatch(await promptFor("L1", { on: false }), /CORRECTED/);
});

test("a text of another kind, or a buyer, isn't shown an agent's correction", async () => {
  assert.doesNotMatch(await promptFor("L1", { message: "Can you send proof of funds?" }), /CORRECTED/);
  assert.doesNotMatch(await promptFor("L1", { fakeParty: "investor" }), /CORRECTED/);
});

test("a homeowner's and a builder's corrections reach only their own lane", async () => {
  await corrected("L2", { partySource: "lot_owner", lane: "owner" });
  await corrected("L2", { party: "investor", lane: "builder", sentText: "Fair. Is there a street you'd rather be on?" });
  assert.doesNotMatch(await promptFor("L2"), /CORRECTED/);
  const config = savedWith(true).conversationAi;
  const ask = (party, lane) => reviewedLessonsFor({ store, locationId: "L2", config, party, lane, message: THEIRS });
  assert.ok((await ask("agent", "owner")).text.includes(HIS));
  assert.ok((await ask("investor", "builder")).text.includes("a street you'd rather be on"));
  assert.equal((await ask("investor", "")).text, "");
});

test("a store that can't be read costs the lessons, never the reply", async () => {
  _resetLessons();
  const broken = { ...store, listReviewedDrafts: async () => { throw new Error("down"); } };
  const r = await reviewedLessonsFor({ store: broken, locationId: "L3", config: savedWith(true).conversationAi, party: "agent", message: THEIRS });
  assert.deepEqual(r, { text: "", ids: [] });
});

test("what you type yourself is kept on the draft it answered, and only that one", async () => {
  const open = (o) => store.createReplyDraft({ id: crypto.randomUUID(), locationId: "L4", contactId: "c1", party: "agent", status: "draft", channel: "sms", inbound: "is this a bot?", reply: "Hi!", createdAt: iso(1), ...o });
  const older = await open({ inbound: "hello?" });
  await store.updateReplyDraft(older.id, { ...older, createdAt: iso(5) });   // the store stamps a new draft now
  const newest = await open({});
  const ours = await open({ createdAt: iso(0.5), inbound: "", outbound: { kind: "checkin_due" } });
  await sendHandReply({ client, store, locationId: "L4", contactId: "c1", text: "No, it's me. What's the house like?", live: true, deps: { sendSms: async () => ({ messageId: "m1" }), removeContactTags: async () => {} } });
  assert.equal((await store.getReplyDraft(newest.id)).answeredWith, "No, it's me. What's the house like?");
  for (const d of [older, ours]) assert.equal((await store.getReplyDraft(d.id)).answeredWith, undefined);

  const held = await open({ contactId: "c2" });
  await recordHandText({ store, locationId: "L4", text: { contactId: "c2", id: "m2", at: iso(-0.001), channel: "sms", body: "Ha, it's me" }, deps: { removeContactTags: async () => {} } });
  assert.equal((await store.getReplyDraft(held.id)).answeredWith, "Ha, it's me");
  const events = await store.listContactEvents("L4", "c2", { limit: 10 });
  assert.equal(JSON.stringify(events).includes("it's me"), false, "the timeline still carries no words");
});

test("an example saved past the twelfth reaches the bot when it fits, and a homeowner isn't shown an agent's", async () => {
  const filler = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, party: "agent", theySaid: `hello ${i}`, weSay: `Hey ${i}` }));
  const config = normalizeConversationAi({ enabled: true, learnFromReviews: { enabled: true }, examples: [...filler, { id: "late", party: "agent", theySaid: THEIRS, weSay: HIS }, { id: "o1", party: "agent", lane: "owner", theySaid: "who is this", weSay: "Matt, I build around there" }] });
  assert.equal(buildSystemPrompt({ config, party: "agent" }).includes(HIS), false, "the twelve every prompt carries");
  _resetLessons();
  const r = await reviewedLessonsFor({ store, locationId: "L5", config, party: "agent", message: "honestly it's turnkey" });
  assert.ok(r.text.includes(HIS));
  const owner = buildSystemPrompt({ config, party: "agent", lane: "owner" });
  assert.ok(owner.includes("Matt, I build around there"));
  assert.equal(owner.includes("Hey 1"), false);
});
