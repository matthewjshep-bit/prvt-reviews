import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HistorySection } from "../ConversationAi.jsx";

// 2026-12-05: the history read is the newest 1,000 drafts of the window, so
// "the last 30 days" was about three and a half, and nothing said so.
test("the Conversation AI history says when its drafts cover only the last few days", () => {
  const base = { drafts: [], stats: { byParty: {}, totals: {} }, graduation: null };
  const capped = renderToStaticMarkup(<HistorySection days={30} setDays={() => {}} onRefresh={() => {}}
    history={{ ...base, span: { n: 1000, limit: 1000, capped: true, from: "2026-12-02T12:00:00.000Z", days: 3.5 } }} />);
  expect(capped).toContain("Showing the last 3.5 days only: capped at 1,000 drafts. The drafts, counts and verdicts below cover those days, not the 30 you picked.");
  const whole = renderToStaticMarkup(<HistorySection days={30} setDays={() => {}} onRefresh={() => {}}
    history={{ ...base, span: { n: 40, limit: 1000, capped: false, from: "2026-11-06T00:00:00.000Z", days: 30 } }} />);
  expect(whole).not.toContain("capped at");
});
