// machine-trouble.test.jsx — a rejected key or a stopped revenue job shows
// on Offers and Deals (2026-11-23 audit, AH-1 and AH-6). The Apify key was
// rejected for a week and the only warnings were on pages Matt doesn't open.
import { test, expect, vi, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { TroubleLines, troubleLines } from "../MachineTrouble.jsx";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

test("a rejected key is a red line on the page; all well, the line takes no room", () => {
  const lines = troubleLines({ ok: true, trouble: [{ id: "key:apify", text: "Zillow comps key (Apify) rejected since Tue (HTTP 401): auto-underwrite … are stopped." }] });
  const html = renderToStaticMarkup(<TroubleLines lines={lines} />);
  expect(html).toContain('role="alert"');
  expect(html).toContain("rejected since Tue");
  expect(renderToStaticMarkup(<TroubleLines lines={troubleLines({ ok: true, trouble: [] })} />)).toBe("");
  expect(troubleLines(null)).toEqual([]);
});

test("the line reads the one light endpoint, and both pages show it", async () => {
  const urls = [];
  globalThis.fetch = vi.fn(async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ ok: true, trouble: [] }) }; });
  const { getMachineTrouble } = await import("../api.js");
  await getMachineTrouble();
  expect(urls).toHaveLength(1);
  expect(urls[0]).toMatch(/\/api\/dashboard\/machine\?/);
  for (const file of ["OffersHistory.jsx", "DealsView.jsx"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    expect(src, file).toContain("<MachineTrouble />");
  }
});

// 2026-12-10 audit R3: Bricked refusing every call, underwrites no retry was
// coming for, a pulse that drafted nothing: degraded, not stopped. Amber,
// under the red lines, so a standing warning never pushes a stopper off.
test("a degraded provider is an amber line under the red ones, not mixed in with them", () => {
  const warn = (i) => ({ id: `w${i}`, level: "warn", text: `Bricked refused ${i + 2} underwrites since Tue (402: An active subscription is required.)` });
  const lines = troubleLines({ ok: true, trouble: [warn(0), { id: "key:apify", text: "Zillow comps key (Apify) rejected since today (HTTP 401)." }, warn(1), warn(2), warn(3)] });
  expect(lines.map((l) => l.id)).toEqual(["key:apify", "w0", "w1", "w2", "w3"]);
  const html = renderToStaticMarkup(<TroubleLines lines={lines} />);
  expect(html.indexOf("bg-red-50")).toBeLessThan(html.indexOf("bg-amber-50"));
  expect(html.split("bg-red-50")[1].split("bg-amber-50")[0]).not.toContain("Bricked");
  // Only warnings: amber alone, no red alert.
  const quiet = renderToStaticMarkup(<TroubleLines lines={troubleLines({ trouble: [warn(0)] })} />);
  expect(quiet).toContain("bg-amber-50");
  expect(quiet).not.toContain('role="alert"');
});

// The broker sends up to MAX_WARNINGS; the page showed three of them, so the
// fourth (a pulse that drafted nothing, say) was sent and never seen.
test("the page shows as many amber lines as the broker sends", async () => {
  const { MAX_WARNINGS } = await import("@shared/machine-health.js");
  const warn = (i) => ({ id: `w${i}`, level: "warn", text: `warning ${i}` });
  const lines = troubleLines({ trouble: Array.from({ length: MAX_WARNINGS + 2 }, (_, i) => warn(i)) });
  expect(lines).toHaveLength(MAX_WARNINGS);
});

test("a stopped queue stays visible even if the last sweep finished", async () => {
  const {OperationsWeek}=await import("../MachineTrouble.jsx");
  const html=renderToStaticMarkup(<OperationsWeek data={{at:"2026-12-12T23:00:00Z",live:true,
    queueStale:true,failed:[],late:101,scheduled:105,drafts:4,replies:1,reviews:0,pending:3,
    history:[{date:20500,checks:6,flagged:2,state:"done",started:5,peakLate:101}]}}/>);
  expect(html).toContain("Outbox check overdue");
  expect(html).toContain("100+ over 30 min late");
  expect(html).toContain("3 letters pending");
  expect(renderToStaticMarkup(<OperationsWeek data={null}/>)).toContain("unavailable");
});
