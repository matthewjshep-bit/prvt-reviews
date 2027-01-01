// notice.test.jsx — the one notice at the top of Offers, Deals and Luxury
// (2026-12-16: up to five lines used to stack above the first offer).
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NoticeLines, stoppedLine } from "../Notice.jsx";

const at = new Date(Date.now() - 26 * 3600000).toISOString();
const agents = { kind: "outreach_nudge", why: "2 of 12 that day were answered STOP", at };
const owners = { kind: "lot_owner_open", why: "4 were blocked by the carrier", at };
const buyers = { kind: "buyer_pulse", why: "3 were blocked by the carrier", at };
const render = (props) => renderToStaticMarkup(<NoticeLines page="offers" onAutomation={() => {}} {...props} />);

test("nothing wrong takes no room on the page", () => {
  expect(render({})).toBe("");
  expect(render({ trouble: { trouble: [] }, breaker: { trips: [] } })).toBe("");
});

test("a stopped kind of text shows on the page whose work it holds up, with the way to Automation", () => {
  const breaker = { trips: [agents, owners, buyers] };
  expect(stoppedLine("offers", breaker)).toContain("follow-ups to new agents stopped themselves");
  expect(stoppedLine("offers", breaker)).not.toContain("more kind");
  expect(stoppedLine("luxury", breaker)).toContain("lot owner first texts");
  expect(stoppedLine("deals", breaker)).toContain("3 were blocked by the carrier");
  const html = render({ page: "deals", breaker });
  expect(html).toContain("Open Automation");
  expect(html).not.toContain("Let it send again");
});

// Matt, 2026-12-31: "what is this flag … The main focus of the offers should be to easily go through,
// visualize, and view all the offers. All of this follow-up set of things should just be handled …
// in the background." A stopped agent text is Slack's (Needs Matt) and Automation's to say.
test("Offers says nothing about automatic texts that stopped themselves; a rejected key still shows there", () => {
  expect(render({ breaker: { trips: [agents, owners, buyers] } })).toBe("");
  const trouble = { trouble: [{ id: "key:apify", text: "Zillow comps key (Apify) rejected since Tue." }] };
  const html = render({ trouble, breaker: { trips: [agents] } });
  expect(html).toContain("rejected since Tue");
  expect(html).not.toContain("stopped themselves");
  expect(html).not.toContain("Open Automation");
});

test("two stopped kinds on a page are one line that counts the second", () => {
  expect(stoppedLine("offers", { trips: [agents, { ...agents, kind: "agent_pulse", at: new Date().toISOString() }] })).toContain("1 more kind of text stopped too.");
});

// Owner outreach is paused on Matt's word; a nudge to look at a stopped owner
// text would invite someone to start it.
test("Luxury says nothing about a stopped owner text while homeowners are paused", () => {
  expect(stoppedLine("luxury", { trips: [owners], ownersPaused: true })).toBe("");
  expect(stoppedLine("offers", { trips: [agents], ownersPaused: true })).not.toBe("");
});

test("a rejected key is red on every page and never hides a stopped text; a warning that stops nothing is left to Automation", () => {
  const trouble = { trouble: [{ id: "key:apify", text: "Zillow comps key (Apify) rejected since Tue." }, { id: "w", level: "warn", text: "Bricked refused 3 underwrites." }] };
  for (const page of ["offers", "deals", "luxury"]) expect(render({ page, trouble })).toContain("rejected since Tue");
  const both = render({ page: "deals", trouble, breaker: { trips: [buyers] } });
  expect(both).toContain('role="alert"');
  expect(both).toContain("stopped themselves");
  expect(both).not.toContain("Bricked");
});
