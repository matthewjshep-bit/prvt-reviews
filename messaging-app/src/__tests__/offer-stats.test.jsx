// offer-stats.test.jsx — the reply rate counts what it says (audit 2026-12-05,
// UX-4). It read 35% where the house rule (wasSent) gives 64%: it counted
// every house we passed on before our number went as "sent".
import { test, expect } from "vitest";
import { offerStats } from "../offer-stats.js";

const NOW = Date.parse("2026-12-05T18:00:00Z");
const ago = (d) => new Date(NOW - d * 86400000).toISOString();
const sentOk = () => [{ ts: ago(9), channels: ["sms"], docs: ["pdf"], results: { sms: { ok: true } } }];
const row = (id, over = {}) => ({ id, contactId: `agent-${id}`, address: "100 Sample Ln, Testville, WA", cashAmount: 300000, createdAt: ago(10), statusAt: ago(9), ...over });

test("the reply rate counts only offers whose number went out, not houses we passed on before it did", () => {
  const s = offerStats([
    row("went-quiet", { status: "sent", sends: sentOk() }),
    row("countered", { status: "countered", sends: sentOk() }),
    row("they-passed", { status: "passed", sends: sentOk() }),
    // Passed on before our number ever went: never in front of the agent.
    row("passed-unsent-1", { status: "we_passed" }),
    row("passed-unsent-2", { status: "we_passed" }),
    row("passed-unsent-3", { status: "we_passed" }),
  ], { now: NOW });
  expect(s).toEqual({ recent: 6, sent: 3, replied: 2, replyRate: 67 });
});

test("drafts and replaced offers are in neither number, and the 30-day count is by when the offer was made", () => {
  const s = offerStats([
    row("draft", { status: "draft" }),
    row("replaced", { status: "sent", sends: sentOk(), supersededBy: { id: "new" } }),
    row("last-season", { status: "sent", sends: sentOk(), createdAt: ago(90) }),
  ], { now: NOW });
  expect(s).toEqual({ recent: 0, sent: 1, replied: 0, replyRate: 0 });
  expect(offerStats([], { now: NOW }).replyRate).toBe(null);
});
