// next-follow-up.test.jsx — how a row's next step and status are drawn. What
// they say is offer-place.test.jsx's.
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import NextStep, { StatusWord, whenText } from "../NextFollowUp.jsx";

const html = (el) => renderToStaticMarkup(el);

test("a step that is yours is a button naming the house; an automatic one is words, and a finished offer has neither", () => {
  const yours = html(<NextStep step={{ who: "you", label: "Price it", action: "price", passes: "Passes automatically Thu 12am" }} subject="12 Elm St" onAct={() => {}} />);
  expect(yours).toContain('aria-label="Price it: 12 Elm St"');
  expect(yours).toContain("Passes automatically Thu 12am");
  const auto = html(<NextStep step={{ who: "auto", text: "Automatic · follow-up text Thu", title: "Nudge · step 2 of 3" }} onAct={() => {}} />);
  expect(auto).toContain("Automatic · follow-up text Thu");
  expect(auto).toContain('title="Nudge · step 2 of 3"');
  expect(auto).not.toContain("<button");
  expect(html(<NextStep step={null} />)).toBe("");
});

test("in the rail, where the row is the button, the step is words", () => {
  expect(html(<NextStep step={{ who: "you", label: "Reply" }} />)).not.toContain("<button");
});

test("the status word carries its reason on hover", () => {
  expect(html(<StatusWord word={{ key: "hot", label: "Hot", title: "agent is writing it up" }} />)).toContain('title="agent is writing it up"');
});

// The Automation page reads the same dates (FollowUpView.jsx).
test("the follow-up page still gets its dates from here", () => {
  expect(whenText(new Date(Date.parse("2026-09-29T17:00:00Z") + 2 * 86400000).toISOString(), Date.parse("2026-09-29T17:00:00Z"))).toBe("Thu");
});
