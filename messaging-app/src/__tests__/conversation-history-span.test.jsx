import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HistorySection, historyKpis } from "../ConversationAi.jsx";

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

// 2026-12-05: Drafts and Not sent yet count the same capped rows, so a capped
// read put "Drafts · 3.5d" beside "Not sent yet · 30d" for one set of drafts.
test("the Drafts and Not sent yet tiles name the same days when the read is capped", () => {
  const totals = { total: 1000, pending: 12 };
  const capped = historyKpis({ totals, days: 30, span: { n: 1000, limit: 1000, capped: true, from: "2026-12-02T12:00:00.000Z", days: 3.5 } });
  expect(capped.find((k) => k.label.startsWith("Drafts")).label).toBe("Drafts · 3.5d");
  expect(capped.find((k) => k.label.startsWith("Not sent yet")).label).toBe("Not sent yet · 3.5d");
  const whole = historyKpis({ totals, days: 30, span: { n: 40, limit: 1000, capped: false, from: "2026-11-06T00:00:00.000Z", days: 30 } });
  expect(whole.find((k) => k.label.startsWith("Drafts")).label).toBe("Drafts · 30d");
  expect(whole.find((k) => k.label.startsWith("Not sent yet")).label).toBe("Not sent yet · 30d");
});

// 2026-12-10 (audit L1): graduation counts Matt's verdicts and he sends no
// drafts from the app, so nothing beside it said whether a reply that sent
// itself worked. The table now carries what came of each one.
test("the graduation table shows what came of each intent's texts, and the days that covers", () => {
  const graduation = { ready: 0, rule: { minAsWrittenPct: 90, minVerdicts: 20 }, byParty: { agent: [
    { party: "agent", intent: "question", label: "asked a question", state: "on", verdicts: 0, asWritten: 0, pct: null, needed: 20 },
  ] } };
  const card = { n: 40, byPrompt: [], byParty: { agent: { question: { n: 40, useful: 8, stop: 1, no: 4, chased: 6, override: 3,
    rates: { useful: 20, stop: 2.5, no: 10, chased: 15, override: 7.5 }, small: false } } } };
  const html = renderToStaticMarkup(<HistorySection days={30} setDays={() => {}} onRefresh={() => {}}
    history={{ drafts: [], stats: { byParty: { agent: { total: 0, byIntent: {} } }, totals: {} }, graduation,
      outcomes: { on: true, card, note: "texts sent Nov 12 to Dec 7, each given 72 hours: 40 scored", trend: { line: "4 weeks to Dec 6, oldest first: useful answer 12% → 20%" } } }} />);
  expect(html).toContain(">useful</th>");
  expect(html).toContain(">20%</td>");
  expect(html).toContain(">2.5%</td>");
  expect(html).toContain(">7.5%</td>");
  // Review, 2026-12-10: a "no thanks" and an agent asking where we are both
  // counted as useful answers. They have columns of their own.
  expect(html).toContain(">said no</th>");
  expect(html).toContain(">chased</th>");
  expect(html).toContain(">10%</td>");
  expect(html).toContain(">15%</td>");
  expect(html).toContain("Useful, said no, chased, STOP and you: texts sent Nov 12 to Dec 7, each given 72 hours: 40 scored");
  expect(html).toContain("4 weeks to Dec 6, oldest first: useful answer 12% → 20%");
  const off = renderToStaticMarkup(<HistorySection days={30} setDays={() => {}} onRefresh={() => {}}
    history={{ drafts: [], stats: { byParty: {}, totals: {} }, graduation, outcomes: { on: false } }} />);
  expect(off).toContain("is read once a night when What happened next is switched on");
});

// Review, 2026-12-10: the outcome columns hung off graduation's rows, which
// list agents and investors and the intents it can promote, so a lot owner's
// texts and the check-ins (the largest kind that sends itself) were scored
// and never shown, and no rate said how many texts it stood on.
test("a lot owner's texts and the check-ins show what came of them, with the count behind each rate", () => {
  const graduation = { ready: 0, rule: { minAsWrittenPct: 90, minVerdicts: 20 }, byParty: {
    agent: [{ party: "agent", intent: "question", label: "asked a question", state: "on", verdicts: 0, asWritten: 0, pct: null, needed: 20 }],
    investor: [],
  } };
  const cell = (n, useful, stop, override) => ({ n, auto: n, useful, stop, override, replied: 0, silence: n - useful - stop - override,
    rates: { useful: Math.round((useful / n) * 1000) / 10, stop: Math.round((stop / n) * 1000) / 10, override: Math.round((override / n) * 1000) / 10 }, small: n < 20 });
  const card = { n: 130, minN: 20, byPrompt: [], byParty: {
    agent: { question: cell(40, 8, 1, 3), agent_pulse: cell(60, 6, 3, 0) },
    owner: { lot_owner_open: cell(30, 3, 2, 0) },
  } };
  const history = { drafts: [], stats: { byParty: { agent: { total: 0, byIntent: {} } }, totals: {} }, graduation, outcomes: { on: true, card, note: "x" } };
  const html = renderToStaticMarkup(<HistorySection days={30} setDays={() => {}} onRefresh={() => {}} history={history} />);
  expect(html).toContain(">scored</th>");
  expect(html).toContain(">40</td>");
  expect(html).toContain("Other texts the bot sent");
  expect(html).toContain("checked in on the relationship");
  expect(html).toContain(">60</td><td");
  expect(html).toContain(">10%</td>");
  expect(html).toContain("Lot owner · ");
  expect(html).toContain(">30</td>");
  expect(html).toContain(">6.7%</td>");
});
