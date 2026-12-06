// held-buyer-replies.test.mjs — a buyer's held reply stays on its deal when
// the outbox fills up (2026-12-05 review of the UX-2 fix).
//
// Deals marks a live deal "Buyer replied: held" from the open drafts. It read
// the location's outbox list, which stops at the newest 50 drafts a status.
// Agents' drafts arrive every day (the 2026-12-05 snapshot held 50, all from
// the last day and a half), so a buyer's held counter dropped out of the read
// while it was still held, and the pill and the reply box went with it. The
// buyers' held replies are read on their own now: `party` and `answersOnly`
// (no draft the machine started, such as a blast it couldn't schedule).
//
// Real file store and the offers router's own read. Names, streets and words
// are invented.
//
//   node --test held-buyer-replies.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "held-buyer-replies-test-"));
process.env.DATA_DIR = DIR;
delete process.env.DATABASE_URL;
delete process.env.CARD_SENDS_ENABLED;

const { default: express } = await import("express");
const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
await store.init();
test.after(async () => { await new Promise((r) => setTimeout(r, 120)); fs.rmSync(DIR, { recursive: true, force: true }); });

const DAY = 86400000;
const draft = (over) => ({
  status: "draft", channel: "sms", jobId: null, inbound: "", reply: "", intent: "question", confidence: "high",
  needsHuman: false, humanReason: "", summary: "", propertyAddress: "", counterAmount: null, autoSendable: false,
  flags: [], party: "agent", partySource: "offer", matchedTags: { agent: [], investor: [] }, autoSend: { decided: false, reason: "" },
  actions: [], supersededIds: [], warnings: [], promptVersion: 3, ...over,
});

// The buyer's counter, held two days ago; a blast to them the machine
// couldn't schedule; then sixty agents' drafts, all newer.
async function seed(LOC) {
  const held = await store.createReplyDraft(draft({
    locationId: LOC, contactId: "buyer-1", contactName: "Rowan Buyer", party: "investor", partySource: "deal",
    inbound: "Would you take 380?", intent: "price_pushback", needsHuman: true, humanReason: "a price pushback is a person's call",
    reply: "Let me check with the seller.", propertyAddress: "12 Alder Ln, Kent, WA 98030",
    autoSend: { decided: false, reason: "needs a person: a price pushback is a person's call" },
  }));
  await store.updateReplyDraft(held.id, { ...held, createdAt: new Date(Date.now() - 2 * DAY).toISOString() });
  const blast = await store.createReplyDraft(draft({
    locationId: LOC, contactId: "buyer-2", contactName: "Ellis Buyer", party: "investor", partySource: "deal", intent: "blast_open",
    outbound: { kind: "blast_open", offerId: "o1", address: "12 Alder Ln, Kent, WA 98030" }, reply: "New one in Kent: 12 Alder Ln.",
    autoSend: { decided: false, reason: "dispo blasts are off" },
  }));
  await store.updateReplyDraft(blast.id, { ...blast, createdAt: new Date(Date.now() - 2 * DAY).toISOString() });
  for (let i = 0; i < 60; i++) {
    await store.createReplyDraft(draft({ locationId: LOC, contactId: `agent-${i}`, inbound: "Still interested?", intent: "investor_open" }));
  }
  return { held, blast };
}

test("sixty newer agent drafts don't push a buyer's held reply off the deal", async () => {
  const LOC = "loc-held-buyer";
  const { held } = await seed(LOC);
  // What went wrong: the location's list stops at the newest 50.
  const capped = await store.listReplyDrafts(LOC, { status: "draft", limit: 50 });
  assert.equal(capped.some((d) => d.id === held.id), false, "the location-wide list has lost it");

  const app = express();
  app.use(express.json());
  app.use("/api/offers", createOffersRouter({ resolveLocation: () => ({ locationId: LOC, client: { call: async () => ({}) } }), uploadDir: DIR }));
  const server = app.listen(0);
  const B = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = await (await fetch(`${B}/api/offers/automations/conversation?party=investor&answers=1`)).json();
    assert.equal(r.ok, true);
    assert.deepEqual(r.drafts.map((d) => d.id), [held.id], "the buyer's held reply, and nobody's draft the machine started");
    assert.equal(r.sendsEnabled, false, "Send still says whether it would send");
    // The plain outbox read is unchanged.
    const all = await (await fetch(`${B}/api/offers/automations/conversation`)).json();
    assert.equal(all.drafts.filter((d) => d.status === "draft").length, 50);
  } finally {
    server.close();
  }
});

test("the file store narrows the drafts to one party, and to answers to something they wrote", async () => {
  const LOC = "loc-held-buyer-store";
  const { held, blast } = await seed(LOC);
  const buyers = await store.listReplyDrafts(LOC, { status: "draft", party: "investor", limit: 5 });
  assert.deepEqual(new Set(buyers.map((d) => d.id)), new Set([held.id, blast.id]));
  const answers = await store.listReplyDrafts(LOC, { status: "draft", party: "investor", answersOnly: true, limit: 5 });
  assert.deepEqual(answers.map((d) => d.id), [held.id]);
  assert.equal((await store.listReplyDrafts(LOC, { status: "draft", party: "agent", limit: 100 })).length, 60);
});
