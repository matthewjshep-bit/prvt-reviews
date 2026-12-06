import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AutopilotCard from "../AutopilotCard.jsx";
import { autopilotSummary } from "@shared/graduation.js";
import { normalizeConversationAi } from "@shared/conversation-ai.js";

test("the autopilot card renders every switch the broker sends, grouped, with its state", () => {
  const config = normalizeConversationAi({ enabled: true, parties: { investor: { autoSend: { enabled: true, intents: ["blast_open"] } } } });
  const autopilot = { ...autopilotSummary({ config, sendsEnabled: true, underwriteLive: false, outreach: { enabled: true, dailyCap: 12 }, importsEnabled: true, dispo: { sendWith: "app" }, blastsEnabled: true }), readyToGraduate: 2, windowDays: 14 };
  const html = renderToStaticMarkup(<AutopilotCard autopilot={autopilot} />);
  expect(html).toContain("Autopilot");
  expect(html).toContain("Daily listing pull + import");
  expect(html).toContain("Deal blasts");
  expect(html).toContain("2 intents are ready to send on their own");
  for (const s of autopilot.switches) expect(html).toContain(s.label);
});

test("the dial shows all four modes, fills the current one, and says Custom when none match", () => {
  const config = normalizeConversationAi({ enabled: true });
  const base = autopilotSummary({ config, sendsEnabled: true });
  let html = renderToStaticMarkup(<AutopilotCard autopilot={{ ...base, mode: "normal" }} />);
  for (const label of ["Off", "Cautious", "Normal", "Fully autonomous"]) expect(html).toContain(label);
  expect(html).toMatch(/aria-checked="true"[^>]*>Normal</);
  expect(html).not.toContain(">Custom<");

  html = renderToStaticMarkup(<AutopilotCard autopilot={{ ...base, mode: "custom" }} />);
  expect(html).toContain("Custom");
  expect(html).not.toMatch(/aria-checked="true"/);
});

test("with nothing to show it renders nothing rather than throwing", () => {
  expect(renderToStaticMarkup(<AutopilotCard autopilot={null} />)).toBe("");
});

// 2026-12-05: the graduation read is the newest 1,000 drafts of its 14 days,
// about three days at 310 a day, and the card said "the last 14 days".
test("the card says when its graduation read covered only the last few days", () => {
  const config = normalizeConversationAi({ enabled: true });
  const base = { ...autopilotSummary({ config, sendsEnabled: true }), readyToGraduate: 0, windowDays: 14 };
  const capped = renderToStaticMarkup(<AutopilotCard autopilot={{ ...base, graduationSpan: { n: 1000, limit: 1000, capped: true, from: "2026-12-02T19:34:00.000Z", days: 3.2 } }} />);
  expect(capped).toContain("nothing new to promote in the last 3.2 days only: capped at 1,000 drafts");
  const whole = renderToStaticMarkup(<AutopilotCard autopilot={{ ...base, graduationSpan: { n: 40, limit: 1000, capped: false, from: "2026-11-21T00:00:00.000Z", days: 14 } }} />);
  expect(whole).toContain("nothing new to promote in the last 14 days");
});
