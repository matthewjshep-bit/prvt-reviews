import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AutopilotCard, { AutonomyDial, StatusBar, pauseWords, resumeWords } from "../AutopilotCard.jsx";
import Fold from "../Fold.jsx";
import { JobList } from "../AutopilotView.jsx";
import { autopilotSummary } from "@shared/graduation.js";
import { normalizeConversationAi } from "@shared/conversation-ai.js";

const summary = (raw = {}, rest = {}) => autopilotSummary({ config: normalizeConversationAi({ enabled: true, ...raw }), sendsEnabled: true, ...rest });
const status = (extra = {}) => ({ autopilot: { ...summary(), mode: "custom" }, conversationEnabled: true, sendsEnabled: true, scheduled: 432, replies: 18, dailyMax: 200, ...extra });

test("the list shows each job once, under Agents, Luxury, Buyers and Behind the scenes, with its state in words", () => {
  const autopilot = { ...summary({ parties: { investor: { autoSend: { enabled: true, intents: ["blast_open"] } } } },
    { outreach: { enabled: true, dailyCap: 12 }, importsEnabled: true, dispo: { autoBlastOnPromote: true }, blastsEnabled: true }), readyToGraduate: 2 };
  const html = renderToStaticMarkup(<AutopilotCard autopilot={autopilot} />);
  for (const s of autopilot.switches.filter((x) => !x.part)) expect(html).toContain(s.label.replace(/'/g, "&#x27;"));
  for (const t of ["Agents", "Luxury", "Buyers", "Behind the scenes"]) expect(html).toContain(`>${t}</h3>`);
  expect(html).toContain("Sends by itself");
  expect(html).toContain("Waits for you");
  expect(html).toContain("Runs by itself");
  expect(html).toContain("2 kinds of reply");
  expect(html).not.toMatch(/drafting|intents|Realm check|Counter band|Broker/);
});

test("lot owner texts show as off, with no link to turn them back on", () => {
  const html = renderToStaticMarkup(<AutopilotCard autopilot={summary({}, { lotFinder: { enabled: true, dryRun: false, autoSend: true, focus: "builders" }, ownerSms: true })} />);
  const row = html.split("<li").find((x) => x.includes("Texts lot owners"));
  expect(row).toContain("Paused. Builders only for now.");
  expect(row).toContain(">Off<");
  expect(row).not.toContain("Change");
});

test("with nothing to show it renders nothing rather than throwing", () => {
  expect(renderToStaticMarkup(<AutopilotCard autopilot={null} />)).toBe("");
});

// 2026-12-05: the read behind "ready" is the newest 1,000 drafts of its 14
// days, about three days at 310 a day, and the card said "the last 14 days".
test("the card says when what it calls ready was counted over only a few days", () => {
  const base = { ...summary(), readyToGraduate: 1, windowDays: 14 };
  const capped = renderToStaticMarkup(<AutopilotCard autopilot={{ ...base, graduationSpan: { n: 1000, limit: 1000, capped: true, days: 3.2 } }} />);
  expect(capped).toContain("last 3.2 days only: capped at 1,000 drafts");
  const whole = renderToStaticMarkup(<AutopilotCard autopilot={{ ...base, graduationSpan: { n: 40, limit: 1000, capped: false, days: 14 } }} />);
  expect(whole).not.toContain("capped");
});

// 2026-12-16 review: "19 replies waiting for you" linked to Offers, which
// lists agents only; a lot owner's reply is on Luxury, a buyer's on its deal.
test("the replies waiting for you link to the page each one is on", () => {
  const links = (html) => [...html.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => [m[2], m[1].split("?")[0]]);
  const html = renderToStaticMarkup(<StatusBar status={status({ replies: 18, repliesElsewhere: { deals: 2, luxury: 1 } })} />);
  expect(links(html)).toEqual(expect.arrayContaining([["18 replies waiting for you", "/"], ["2 from buyers on Deals", "/deals"], ["1 from a lot owner on Sellers", "/luxury"]]));
  // The held replies are under Automation → Scheduled & sent now, not on Offers.
  expect(html).toMatch(/href="\/\?[^"]*view=followup"[^>]*>18 replies waiting for you/);
  const none = renderToStaticMarkup(<StatusBar status={status({ replies: 18, repliesElsewhere: { deals: 0, luxury: 0 } })} />);
  expect(none).not.toMatch(/on Deals|on Sellers/);
  expect(renderToStaticMarkup(<StatusBar status={status({ replies: 1, repliesElsewhere: { deals: 1, luxury: 3 } })} />)).toMatch(/1 reply waiting for you.*1 from a buyer on Deals.*3 from lot owners on Sellers/s);
});

test("the bar says whether automatic texts are on, what is scheduled and waiting, and the day's limit", () => {
  const on = renderToStaticMarkup(<StatusBar status={status()} />);
  expect(on).toContain("Automatic texts are on");
  expect(on).toContain("432 scheduled");
  expect(on).toContain("18 replies waiting for you");
  expect(on).toContain("at most 200 automatic texts a day");
  expect(on).toContain("Pause all automatic texts");
  expect(on).not.toContain("switched off on the server");
  const paused = renderToStaticMarkup(<StatusBar status={status({ conversationEnabled: false, dailyMax: 0, scheduled: 0 })} />);
  expect(paused).toContain("Automatic texts are paused");
  expect(paused).toContain("Turn automatic texts back on");
  expect(paused).toContain("no daily limit");
  expect(renderToStaticMarkup(<StatusBar status={status({ sendsEnabled: false })} />)).toContain("switched off on the server");
});

// Audit 2026-12-16 AUTO-2: "held for you" would have had someone drop 432
// texts from the queue thinking they would come back.
test("pausing says first that scheduled texts become drafts and don't come back", () => {
  expect(pauseWords(432)).toContain("All 432 scheduled texts go back to drafts. Turning this back on does not schedule them again. No replies will be drafted.");
  expect(pauseWords(432)).toContain("GoHighLevel workflows keep going");
  expect(pauseWords(1)).toContain("The 1 scheduled text goes back to a draft");
  expect(pauseWords(null)).toContain("Any scheduled text goes back to a draft");
  // ghl-broker/pause-button.test.mjs shows the nightly check doing it.
  expect(resumeWords(true)).toContain("stay drafts, except that the nightly check may send a safe reply");
  expect(resumeWords(true)).toContain("Texts to lot owners stay off.");
  expect(resumeWords(false)).not.toContain("lot owners");
});

test("the presets show all four, mark the current one, and say when the mix is your own", () => {
  const normal = renderToStaticMarkup(<AutonomyDial mode="normal" />);
  for (const label of ["Off", "Cautious", "Normal", "Fully autonomous"]) expect(normal).toContain(label);
  expect(normal).toMatch(/aria-pressed="true"[^>]*>Normal</);
  const custom = renderToStaticMarkup(<AutonomyDial mode="custom" />);
  expect(custom).toContain("your own mix");
  expect(custom).not.toMatch(/aria-pressed="true"/);
  expect(custom).toContain("Automatic pricing and lot owner texts are not changed");
});

test("a closed fold mounts nothing, so it reads nothing", () => {
  let mounted = 0;
  const Inside = () => { mounted++; return <p>inside</p>; };
  const html = renderToStaticMarkup(<Fold title="Background jobs"><Inside /></Fold>);
  expect(mounted).toBe(0);
  expect(html).toContain('aria-expanded="false"');
  renderToStaticMarkup(<Fold title="Background jobs" defaultOpen><Inside /></Fold>);
  expect(mounted).toBe(1);
});

test("a job that failed leads the background jobs and says why", () => {
  const html = renderToStaticMarkup(<JobList jobs={[{ name: "a", label: "Price watch", hoursAgo: 2 }, { name: "b", label: "Follow-up texts", hoursAgo: 5, failed: true, error: "timed out" }]} errors={[{ area: "audit", count: 2, message: "no key" }]} />);
  expect(html.indexOf("Follow-up texts")).toBeLessThan(html.indexOf("Price watch"));
  expect(html).toContain("Failed 5 hours ago: timed out");
  expect(html).toContain("2 times: no key");
});
