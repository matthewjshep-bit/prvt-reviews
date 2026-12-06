// held-replies-count.test.mjs — GET /api/offers/automations/conversation
// says how many replies are held, not how many fit in the list.
//
// Audit 2026-12-05 (UX-12): the outbox reads at most 50 drafts and 50
// scheduled, and Autopilot's "N replies held" counted that list, so it
// stopped near fifty whatever was really waiting. The route now carries
// `counts` ({ draft, scheduled }, store.countReplyDrafts); the list is
// unchanged. Read-only: nothing is sent.
//
//   node --test held-replies-count.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "held-replies-count-test-"));
delete process.env.DATABASE_URL;
delete process.env.CARD_SENDS_ENABLED;

const { default: express } = await import("express");
const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");

const LOC = "loc-held-count";
const app = express();
app.use(express.json());
app.use("/api/offers", createOffersRouter({ resolveLocation: () => ({ locationId: LOC, client: { call: async () => ({}) } }), uploadDir: process.env.DATA_DIR }));
const server = app.listen(0);
const B = `http://127.0.0.1:${server.address().port}`;
await store.init();
test.after(() => server.close());

const draft = (i, status) => store.createReplyDraft({ locationId: LOC, contactId: `c-${status}-${i}`, status, channel: "sms", party: "agent", intent: "other", reply: "made-up words" });

test("the held-replies count says how many are held, not the fifty the list carries", async () => {
  for (let i = 0; i < 57; i++) await draft(i, "draft");
  for (let i = 0; i < 3; i++) await draft(i, "scheduled");
  for (let i = 0; i < 4; i++) await draft(i, "sent");
  await store.createReplyDraft({ locationId: "loc-someone-else", contactId: "c-x", status: "draft", reply: "made-up words" });

  const r = await (await fetch(`${B}/api/offers/automations/conversation`)).json();
  assert.equal(r.ok, true, r.error);
  assert.equal(r.drafts.length, 53, "the list still stops at 50 a status");
  assert.deepEqual(r.counts, { draft: 57, scheduled: 3 });

  // One person's: theirs alone.
  const one = await (await fetch(`${B}/api/offers/automations/conversation?contact_id=c-draft-4`)).json();
  assert.deepEqual(one.counts, { draft: 1, scheduled: 0 });
});
