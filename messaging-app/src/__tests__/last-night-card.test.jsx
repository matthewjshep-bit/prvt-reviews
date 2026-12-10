import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LastNightCard } from "../LastNightCard.jsx";

test("last night's card lists the new findings first and dates the ones an earlier night already reported", () => {
  const run = "2026-12-10T03:10:00.000Z";
  const last = {
    trigger: "daily", status: "done", startedAt: run, finishedAt: "2026-12-10T03:20:00.000Z",
    counts: { touched: 3, answered: 1, queued: 0, clocked: 0, owed: 2, carried: 1 },
    findings: [
      { kind: "held_aging", severity: "soon", contactName: "Old Thread", anchorAt: "2026-12-03T18:00:00.000Z", firstSeenAt: "2026-12-04T20:00:00.000Z", why: "held" },
      { kind: "unanswered_inbound", severity: "now", contactName: "New Thread", anchorAt: "2026-12-09T22:00:00.000Z", firstSeenAt: run, why: "nobody answered" },
    ],
    acted: [],
  };
  const html = renderToStaticMarkup(<LastNightCard audit={{ last, hour: 19 }} onRun={() => {}} />);
  expect(html).toContain("need you (1 from earlier nights)");
  expect(html.indexOf("New Thread")).toBeLessThan(html.indexOf("Old Thread"));
  expect(html).toContain("on the list since Dec 4");
  expect(html).toContain("· 1 new");
});
