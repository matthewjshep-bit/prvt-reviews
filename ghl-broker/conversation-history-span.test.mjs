// conversation-history-span.test.mjs — the Conversation AI history and the
// graduation say how many days their drafts really cover.
//
// 2026-12-05 audit: both read the newest 1,000 drafts of their window
// (newest first, the limit in SQL). At about 310 drafts a day the "30-day"
// and "365-day" history covered 12-02 to 12-06, the 14-day graduation about
// three days, and nothing on the page said so. Display only: no cap moves.
//
//   node --test conversation-history-span.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "conversation-history-span-test-"));
delete process.env.DATABASE_URL;
delete process.env.CARD_SENDS_ENABLED;

const { default: express } = await import("express");
const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
const { default: createDashboardRouter } = await import("./routes/dashboard.js");

const LOC = "loc-history-span";
const resolveLocation = () => ({ locationId: LOC, client: { call: async () => ({}) } });
const app = express();
app.use(express.json());
app.use("/api/offers", createOffersRouter({ resolveLocation, uploadDir: process.env.DATA_DIR }));
app.use("/api/dashboard", createDashboardRouter({ resolveLocation }));
const server = app.listen(0);
const B = `http://127.0.0.1:${server.address().port}`;
await store.init();
test.after(() => server.close());

const DAY = 86400000;
const get = async (p) => { const r = await fetch(`${B}${p}`); const j = await r.json(); assert.equal(r.status, 200, j.error); return j; };

// The store as Postgres answers: newest first, `since` and `limit` applied.
// `perDay` drafts a day, back `days` days.
async function withDrafts({ perDay, days }, fn) {
  const real = store.listReplyDrafts;
  const now = Date.now();
  const all = Array.from({ length: perDay * days }, (_, i) => ({
    id: `d${i}`, locationId: LOC, contactId: `c${i % 50}`, party: "agent", intent: "question", status: "sent", autoSendable: true,
    createdAt: new Date(now - 60000 - i * (DAY / perDay)).toISOString(),
  }));
  store.listReplyDrafts = async (loc, { since = null, status = null, limit = 100 } = {}) =>
    status ? [] : all.filter((d) => !since || d.createdAt >= since).slice(0, limit);
  try { return await fn(); } finally { store.listReplyDrafts = real; }
}

test("the Conversation AI history says when 1,000 drafts covered only the last few days", async () => {
  await withDrafts({ perDay: 300, days: 10 }, async () => {
    const h = await get("/api/offers/automations/conversation/history?days=30");
    assert.equal(h.drafts.length, 1000, "the cap is where it was");
    assert.equal(h.span.capped, true);
    assert.equal(h.span.limit, 1000);
    assert.ok(h.span.days > 3.2 && h.span.days < 3.5, `about 3.3 days, got ${h.span.days}`);
  });
  await withDrafts({ perDay: 20, days: 10 }, async () => {
    const h = await get("/api/offers/automations/conversation/history?days=30");
    assert.equal(h.span.capped, false);
    assert.equal(h.span.days, 30, "under the cap, the whole window");
  });
});

// 2026-12-10 audit (L1, ARC-10): graduation counts Matt's verdicts and he
// sends no drafts from the app, so the table beside it said nothing about
// whether a reply that sent itself worked. The history now carries the
// nightly read of what came of each one, and the days that read covers.
test("the Conversation AI history shows what came of the bot's texts beside the graduation, and which days that covers", async () => {
  await store.saveOfferSettings(LOC, { conversationAi: { enabled: true } });
  const off = await withDrafts({ perDay: 20, days: 2 }, () => get("/api/offers/automations/conversation/history?days=30"));
  assert.equal(off.outcomes.on, false, "it ships off");
  assert.equal(off.outcomes.card, undefined);

  await store.saveOfferSettings(LOC, { conversationAi: { enabled: true, outcomes: { enabled: true } } });
  const card = { n: 40, from: "2026-11-12T13:00:00.000Z", through: "2026-12-07T13:00:00.000Z", windowHours: 72, days: 28, capped: false,
    totals: { n: 40 }, byParty: { agent: { question: { n: 40, useful: 8, stop: 1, override: 3, replied: 2, silence: 26, rates: { useful: 20, stop: 2.5, override: 7.5, silence: 65 }, small: false } } }, byPrompt: [] };
  const history = Array.from({ length: 28 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, out: { all: [10, 2, 0, 1, 0], byIntent: {} }, machine: 9, person: 0, hand: 1, numbersOut: 1, held: 5 }));
  await store.setJobCursor(LOC, "replyOutcomes", { doc: { history, last: { at: "2026-12-10T13:00:00.000Z", finishedAt: "2026-12-10T13:01:00.000Z", status: "done", card } } });
  const h = await withDrafts({ perDay: 20, days: 2 }, () => get("/api/offers/automations/conversation/history?days=30"));
  assert.equal(h.outcomes.on, true);
  assert.equal(h.outcomes.card.byParty.agent.question.rates.useful, 20);
  assert.equal(h.outcomes.note, "texts sent Nov 12 to Dec 7, each given 72 hours: 40 scored");
  assert.match(h.outcomes.trend.line, /^4 weeks to Nov 28, oldest first: useful answer 20% → 20% → 20% → 20%/);
  assert.equal(h.drafts.length, 40, "the drafts read is the same as before");
});

test("the autopilot card's ready count says when its 14 days were really a few", async () => {
  await store.saveOfferSettings(LOC, { conversationAi: { enabled: true } });
  await withDrafts({ perDay: 300, days: 20 }, async () => {
    const { autopilot } = await get("/api/dashboard/autopilot");
    assert.equal(autopilot.windowDays, 14);
    assert.equal(autopilot.graduationSpan.capped, true);
    assert.ok(autopilot.graduationSpan.days < 4, `${autopilot.graduationSpan.days}`);
  });
});
