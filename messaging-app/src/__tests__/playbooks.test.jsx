import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PartyPlaybooks, BootPassCard, HeldToNeedsMattCard, AutoSendCard, StandingAnswersCard, readOffDays, CheckInComposerFields } from "../ConversationPlaybooks.jsx";
import { STANDING_LINES, STANDING_LINE_LABEL, STANDING_LINE_DEFAULTS } from "@shared/standing-lines.js";
import { normalizeConversationAi, NEVER_AUTO, INTENT_LABEL } from "@shared/conversation-ai.js";

test("the playbook grid offers every eligible intent as a box and every locked one as a lock", () => {
  const config = normalizeConversationAi({ parties: { agent: { autoSend: { enabled: true, intents: ["question"] } } } });
  const html = renderToStaticMarkup(<PartyPlaybooks config={config} patch={() => {}} workflows={{ list: [], loading: false }} />);
  expect(html).toContain("First text to new agents");
  expect(html).toContain("Send the written offer right away");
  expect(html).toContain(INTENT_LABEL.agent.outreach_open);
  for (const intent of NEVER_AUTO.agent) expect(html).toContain(INTENT_LABEL.agent[intent]);
  expect(html).toContain("Never on its own");
  expect(html).toContain(">Buyers</button>");
});

// Matt, 2026-11-10: the bot never books or promises a call. Nothing on the
// page offers a calendar (its card went 2026-12-16), even on a config saved
// with booking on.
test("a config saved with booking on still reads off, and the sending card offers no calendar", () => {
  const config = normalizeConversationAi({ booking: { enabled: true, calendarId: "c1", calendarName: "Afternoons" } });
  expect(config.booking.enabled).toBe(false);
  const auto = renderToStaticMarkup(<AutoSendCard config={config} patch={() => {}} />);
  expect(auto).toContain("Quick replies");
  expect(auto).toContain("Weekends");
  expect(auto).not.toMatch(/calendar/i);
});

test("the days-off box saves a list of dates and drops a typo", () => {
  const read = readOffDays("2026-12-25\n 2026-11-26 \n\n11/27/2026\nThanksgivng\n2026-02-30\n2026-11-26");
  expect(read.days).toEqual(["2026-11-26", "2026-11-27", "2026-12-25"]);
  expect(read.dropped).toEqual(["Thanksgivng", "2026-02-30"]);
  // What the box saves is what the settings keep.
  expect(normalizeConversationAi({ autoSend: { offDays: read.days } }).autoSend.offDays).toEqual(read.days);
  const config = normalizeConversationAi({ autoSend: { offDays: ["2026-11-26", "2026-12-25"] } });
  const html = renderToStaticMarkup(<AutoSendCard config={config} patch={() => {}} />);
  expect(html).toContain("Days off (no automatic texts; replies still go)");
  expect(html).toContain("2026-11-26\n2026-12-25");
});

test("the realm check's float switches show under it, off until ticked", () => {
  const config = normalizeConversationAi({ parties: { agent: { realmCheck: { enabled: true } } } });
  const html = renderToStaticMarkup(<PartyPlaybooks config={config} patch={() => {}} workflows={{ list: [], loading: false }} />);
  expect(html).toContain("Say how we got there first");
  expect(html).toContain("Float a range topped by our number");
  expect(html).toContain("End with one setup question");
  const on = normalizeConversationAi({ parties: { agent: { realmCheck: { enabled: true, range: { enabled: true, pct: 5 }, setupQuestion: { enabled: true } } } } });
  const html2 = renderToStaticMarkup(<PartyPlaybooks config={on} patch={() => {}} workflows={{ list: [], loading: false }} />);
  expect(html2).toContain("% under our number");
  expect(html2).toContain("anything I won&#x27;t see in the photos");
  const off = normalizeConversationAi({ parties: { agent: { realmCheck: { enabled: false } } } });
  expect(renderToStaticMarkup(<PartyPlaybooks config={off} patch={() => {}} workflows={{ list: [], loading: false }} />)).not.toContain("Float a range topped by our number");
});

// 2026-11-09: check-ins that name one real thing. The composer is new
// automation: it shows Off until Matt sets it, and its samples sit side by side.
test("the check-in composer shows off by default, with its share, wait and personal switches", () => {
  const html = renderToStaticMarkup(<CheckInComposerFields config={normalizeConversationAi({})} patch={() => {}} />);
  expect(html).toContain("Check-ins: one real thing");
  expect(html).toContain("Never a past house, street or address");
  expect(html).toMatch(/<option value="off" selected="">Off<\/option>/);
  expect(html).toContain("Shadow (write beside, send the fixed one)");
  expect(html).toContain("Share written by the model (%)");
  expect(html).toContain("Wait when there&#x27;s nothing to say (days)");
  expect(html).toContain("A detail they shared may be the one thing");
  expect(html).toContain("Read 3 side by side");
  const on = renderToStaticMarkup(<CheckInComposerFields config={normalizeConversationAi({ checkIns: { composer: "shadow", composerShare: 50 } })} patch={() => {}} />);
  expect(on).toMatch(/<option value="shadow" selected="">/);
  expect(on).toContain('value="50"');
});

// 2026-12-11: the buyer pulse claimed 30 buyers a day and drafted none, all
// waiting on "nothing real to say". The switch ships unticked.
test("the buyers' standard check-in switch starts unticked and keeps a tick through a save", () => {
  const box = (html) => /<input type="checkbox"([^>]*)\/>Buyers with nothing new still get the standard check-in/.exec(html);
  const config = normalizeConversationAi({});
  const off = box(renderToStaticMarkup(<CheckInComposerFields config={config} patch={() => {}} />));
  expect(off).toBeTruthy();
  expect(off[1]).not.toContain("checked");
  const saved = normalizeConversationAi({ ...config, checkIns: { ...config.checkIns, buyerFallback: true } });
  expect(saved.checkIns.buyerFallback).toBe(true);
  expect(box(renderToStaticMarkup(<CheckInComposerFields config={saved} patch={() => {}} />))[1]).toContain("checked");
});

// The boot pass (2026-11-09) had no switch on the page: turning it on meant
// a GET and a PUT of the whole blob by hand. Off by default; the switch keeps
// the rest of the nightly audit as it was.
test("the boot pass has a switch on the page, off by default, and turning it on keeps the rest of the nightly audit", () => {
  const config = normalizeConversationAi({ nightlyAudit: { hour: 21, loose: false, heldSweep: false } });
  expect(config.nightlyAudit.bootPass).toBe(false);
  const html = renderToStaticMarkup(<BootPassCard config={config} patch={() => {}} />);
  expect(html).toContain("After a restart, answer texts from the last hour that got no reply");
  expect(html).not.toContain("checked=\"\"");
  const patched = [];
  const el = BootPassCard({ config, patch: (p) => patched.push(p) });
  const toggle = [].concat(el.props.children).find((c) => typeof c?.props?.onChange === "function");
  toggle.props.onChange(true);
  expect(patched[0]).toEqual({ nightlyAudit: { ...config.nightlyAudit, bootPass: true } });
  const saved = normalizeConversationAi({ ...config, ...patched[0] });
  expect(saved.nightlyAudit).toEqual({ ...config.nightlyAudit, bootPass: true });
  expect(renderToStaticMarkup(<BootPassCard config={saved} patch={() => {}} />)).toContain("checked=\"\"");
});

// The 2026-12-10 audit (BOTOUT-2): held replies to agents reached no one. The
// switch ships off, says what lands and that it never sends.
test("the held replies to Needs Matt box starts unticked and keeps a tick through a save", () => {
  const config = normalizeConversationAi({});
  const off = renderToStaticMarkup(<HeldToNeedsMattCard config={config} patch={() => {}} />);
  expect(off).toContain("Put held replies to agents on the Needs you list");
  expect(off).toContain("never sends or holds anything");
  expect(off).not.toContain("checked=\"\"");
  const saved = normalizeConversationAi({ ...config, heldToNeedsMatt: { enabled: true } });
  expect(renderToStaticMarkup(<HeldToNeedsMattCard config={saved} patch={() => {}} />)).toContain("checked=\"\"");
});

// Review of PR #39: replies the bot sent flagged for a person were never
// counted, and could put dozens of agents on Needs Matt at once. They get a
// box of their own, unticked when the held replies box is ticked.
test("replies the bot sent flagged have their own box, unticked under a ticked held replies box", () => {
  const off = renderToStaticMarkup(<HeldToNeedsMattCard config={normalizeConversationAi({})} patch={() => {}} />);
  expect(off).not.toContain("replies the bot sent but flagged");
  const held = renderToStaticMarkup(<HeldToNeedsMattCard config={normalizeConversationAi({ heldToNeedsMatt: { enabled: true } })} patch={() => {}} />);
  expect(held).toContain("Also put replies the bot sent but flagged for you on the list");
  expect(held.match(/checked=""/g)).toHaveLength(1);
  const both = renderToStaticMarkup(<HeldToNeedsMattCard config={normalizeConversationAi({ heldToNeedsMatt: { enabled: true, sentFlagged: true } })} patch={() => {}} />);
  expect(both.match(/checked=""/g)).toHaveLength(2);
});

// 2026-12-16, automatic pricing ships off: the playbook still said "when an
// auto-underwrite creates an offer", which nothing does now.
test("with automatic pricing off the playbook says you price the house, and a saved direct-letter switch is kept and said to be waiting", () => {
  const config = normalizeConversationAi({ driver: { timers: { enabled: true, floatAfterHours: 4 } }, parties: { agent: { realmCheck: { enabled: true }, qualifyFirst: { enabled: true }, sendOffer: { onClearUnderwrite: true, directGradeAFrom: "2026-11-01T00:00:00.000Z" } } } });
  const patches = [];
  const page = (pricingOn) => renderToStaticMarkup(<PartyPlaybooks config={config} patch={(p) => patches.push(p)} pricingOn={pricingOn} workflows={{ list: [], loading: false }} />);
  const off = page(false);
  expect(off).not.toMatch(/underwrite (creates|lands|is confident)|auto-underwrite|clean underwrite/i);
  expect(off).toContain("About 4 hours after you price a house");
  expect(off).toContain("instead of going on your price list");
  expect(off).toContain("automatic pricing is off");
  expect(off).toContain("section=auto-pricing");
  expect(off).not.toContain("Send new hot or workable Grade A offers immediately");
  const on = page(true);
  expect(on).toContain("When the app prices a house");
  expect(on).toContain("Send new hot or workable Grade A offers immediately");
  expect(on).not.toContain("automatic pricing is off");
  // Words only: drawing the page either way changes no setting.
  expect(patches).toEqual([]);
});

test("each standing answer is a tick box and a text box, off until ticked, and one with no words can't be ticked", () => {
  const stock = normalizeConversationAi({});
  const html = renderToStaticMarkup(<StandingAnswersCard config={stock} patch={() => {}} />);
  for (const key of STANDING_LINES) expect(html).toContain(STANDING_LINE_LABEL[key]);
  expect(html).toContain(STANDING_LINE_DEFAULTS.proofOfFunds.text);
  expect(html).not.toContain("checked=");
  expect(html.match(/disabled=""/g)).toHaveLength(1);                       // "do you wholesale" ships with no words
  expect(html).toContain("No answer written, so this one stays yours.");

  const on = normalizeConversationAi({ standingLines: { commission: { enabled: true, text: "The buyer side is yours." } } });
  const html2 = renderToStaticMarkup(<StandingAnswersCard config={on} patch={() => {}} />);
  expect(html2.match(/checked=""/g)).toHaveLength(1);
  expect(html2).toContain("The buyer side is yours.");

  // Typing keeps a trailing space in the box; clearing the box unticks it; the save trims.
  const sent = [];
  const typing = { ...on, standingLines: { ...on.standingLines, commission: { enabled: true, text: "The buyer side " } } };
  expect(renderToStaticMarkup(<StandingAnswersCard config={typing} patch={(p) => sent.push(p)} />)).toContain("The buyer side </textarea>");
  expect(normalizeConversationAi(typing).standingLines.commission).toEqual({ enabled: true, text: "The buyer side" });
  expect(normalizeConversationAi({ standingLines: { commission: { enabled: true, text: "" } } }).standingLines.commission.enabled).toBe(false);
});
