import { test, expect } from "vitest";
import { offerFunnel } from "@shared/funnel.js";
import { funnelKpis } from "../FunnelView.jsx";

const D = (n) => `2026-11-${String(n).padStart(2, "0")}T12:00:00.000Z`;
const h = (status, ts) => ({ status, ts });

// 2026-12-05: the tab read accepted 5 of 14 sent (35.7%) while 3 of those 5
// were sent before the window, and accepted of countered read 166.7%.
test("the funnel's countered and accepted shares are of the offers sent in this window, and say so", () => {
  const f = offerFunnel([
    { id: "old1", createdAt: D(1), statusHistory: [h("sent", D(2)), h("accepted", D(12))] },
    { id: "old2", createdAt: D(1), statusHistory: [h("sent", D(3)), h("accepted", D(13))] },
    { id: "new1", createdAt: D(11), statusHistory: [h("sent", D(11)), h("countered", D(12))] },
    { id: "new2", createdAt: D(11), statusHistory: [h("sent", D(11)), h("passed", D(14))] },
  ], { since: Date.parse(D(10)) });
  const k = Object.fromEntries(funnelKpis(f).map((x) => [x.label, x]));
  expect(k["Offers sent"].value).toBe(2);
  expect(k["Countered"].value).toBe("1 · 50%");
  expect(k["Accepted"].value).toBe("0 · 0%");
  expect(k["Accepted"].hint).toBe("of the offers sent in this window");
});
