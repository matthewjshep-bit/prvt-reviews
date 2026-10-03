import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTONOMY_MODES, autonomyPlan, applyAutonomy, detectAutonomy, autonomyFingerprint, autonomyDiff, autonomyTurnsDown, dialHeldReleasable,
} from "./autonomy.js";
import { starterConfig, autoEligible, normalizeConversationAi } from "./conversation-ai.js";
import { kindsFor } from "./follow-up.js";

const starter = () => ({
  conversationAi: starterConfig({ signer: "Matt", workflows: [] }),
  outreachAutopilot: { enabled: false, dailyCap: 7, firstTouch: "app" },
  dispoAutopilot: { sendWith: "app", spreadSec: 90, autoBlastCount: 10 },
  apifyToken: "keep-me",
});

test("every mode round-trips: apply it, and the detector names it", () => {
  for (const mode of AUTONOMY_MODES) {
    const out = applyAutonomy(starter(), mode);
    assert.equal(detectAutonomy(out), mode, mode);
  }
});

test("applying a mode keeps everything that is not a switch", () => {
  const before = starter();
  const out = applyAutonomy(before, "normal");
  assert.equal(out.apifyToken, "keep-me");
  assert.equal(out.outreachAutopilot.dailyCap, 7);
  assert.equal(out.dispoAutopilot.spreadSec, 90);
  assert.equal(out.dispoAutopilot.autoBlastCount, 10);
  const a = out.conversationAi.parties.agent;
  assert.equal(a.instructions, before.conversationAi.parties.agent.instructions);
  assert.deepEqual(Object.keys(a.intentRules), Object.keys(before.conversationAi.parties.agent.intentRules));
  // Ladder days survive; only the enabled bit moves.
  assert.deepEqual(a.followUp.ladders.offer_nudge.steps, [3, 7, 14]);
  assert.equal(a.followUp.ladders.offer_nudge.enabled, true);
});

test("off switches the bot off and stops the sweeps and waves", () => {
  const out = applyAutonomy(applyAutonomy(starter(), "full"), "off");
  assert.equal(out.conversationAi.enabled, false);
  assert.equal(out.outreachAutopilot.enabled, false);
  assert.equal(out.dispoAutopilot.autoBlastOnPromote, false);
  assert.equal(out.dispoAutopilot.autoInvite, false);
  assert.equal(out.dispoAutopilot.paperworkOnCommit, false);
  assert.equal(detectAutonomy(out), "off");
});

test("cautious: conversational replies only, floats and nudges draft, holds on needs-human", () => {
  const out = applyAutonomy(starter(), "cautious");
  const c = out.conversationAi;
  assert.equal(c.enabled, true);
  assert.equal(c.autoSend.holdOnNeedsHuman, true);
  assert.equal(c.autoSend.minConfidence, "high");
  const agent = c.parties.agent.autoSend.intents;
  assert.ok(agent.includes("question"));
  assert.ok(agent.includes("deal_available"));
  for (const i of ["realm_check", "take_check", "offer_nudge", "outreach_nudge", "outreach_open", "realm_yes"]) {
    assert.ok(!agent.includes(i), `${i} must draft in cautious`);
  }
  assert.ok(!c.parties.investor.autoSend.intents.includes("blast_open"));
  // The floats are on (so they draft) but the ladders are not.
  assert.equal(c.parties.agent.realmCheck.enabled, true);
  assert.equal(c.parties.agent.followUp.enabled, false);
  assert.equal(c.parties.agent.sendOffer.onClearUnderwrite, false);
  assert.equal(c.parties.agent.counterBand.enabled, false);
  assert.equal(out.outreachAutopilot.enabled, false);
});

test("normal: everything the gates allow, but the offer, counters and invites still ask", () => {
  const out = applyAutonomy(starter(), "normal");
  const c = out.conversationAi;
  assert.deepEqual([...c.parties.agent.autoSend.intents].sort(), [...autoEligible("agent")].sort());
  assert.deepEqual([...c.parties.investor.autoSend.intents].sort(), [...autoEligible("investor")].sort());
  for (const party of ["agent", "investor"]) {
    assert.equal(c.parties[party].followUp.enabled, true);
    for (const k of kindsFor(party)) assert.equal(c.parties[party].followUp.ladders[k].enabled, true, k);
  }
  assert.equal(c.parties.agent.requote.enabled, true);
  assert.equal(c.parties.agent.outreach.enabled, true);
  assert.equal(c.parties.agent.counterBand.enabled, false);
  assert.equal(c.parties.agent.sendOffer.onClearUnderwrite, false);
  const so = c.parties.agent.intentRules.realm_yes.actions.find((a) => a.type === "send_offer");
  assert.equal(so.mode, "ask");
  assert.equal(c.booking.enabled, false);
  assert.equal(out.outreachAutopilot.enabled, true);
  assert.equal(out.dispoAutopilot.autoBlastOnPromote, true);
  assert.equal(out.dispoAutopilot.paperworkOnCommit, true);
  assert.equal(out.dispoAutopilot.autoInvite, false);
});

test("full: the offer sends itself, the band is on, invites go, booking only with a calendar", () => {
  const out = applyAutonomy(starter(), "full");
  const c = out.conversationAi;
  assert.equal(c.parties.agent.sendOffer.onClearUnderwrite, true);
  assert.equal(c.parties.agent.counterBand.enabled, true);
  assert.equal(c.parties.agent.counterBand.acceptance, true);
  const rule = c.parties.agent.intentRules.realm_yes;
  assert.equal(rule.mode, "auto");
  assert.equal(rule.actions.find((a) => a.type === "send_offer").mode, "auto");
  assert.equal(out.dispoAutopilot.autoInvite, true);
  assert.equal(c.booking.enabled, false, "no calendar picked → booking stays off");
  assert.equal(detectAutonomy(out), "full");

  const withCal = starter();
  withCal.conversationAi.booking = { enabled: false, calendarId: "cal-1", calendarName: "Matt" };
  const on = applyAutonomy(withCal, "full");
  assert.equal(on.conversationAi.booking.enabled, true);
  assert.equal(on.conversationAi.booking.calendarId, "cal-1");
  assert.equal(detectAutonomy(on), "full");
});

test("full adds a send_offer action to realm_yes when the rule has none", () => {
  const s = starter();
  s.conversationAi.parties.agent.intentRules.realm_yes = { mode: "ask", actions: [{ type: "add_tags", tags: ["realm-yes"] }] };
  const out = applyAutonomy(s, "full");
  const rule = out.conversationAi.parties.agent.intentRules.realm_yes;
  assert.ok(rule.actions.some((a) => a.type === "send_offer" && a.mode === "auto"));
  assert.ok(rule.actions.some((a) => a.type === "add_tags"), "existing actions kept");
});

test("a hand-set blob is custom, and the diff names what differs", () => {
  const out = applyAutonomy(starter(), "normal");
  out.conversationAi.parties.agent.requote.enabled = false;
  assert.equal(detectAutonomy(out), "custom");
  assert.deepEqual(autonomyDiff(out, "normal"), ["parties.agent.requote"]);
});

test("a half-on ladder set matches no mode", () => {
  const out = applyAutonomy(starter(), "normal");
  out.conversationAi.parties.agent.followUp.ladders.offer_nudge.enabled = false;
  assert.equal(autonomyFingerprint(out).parties.agent.followUp, null);
  assert.equal(detectAutonomy(out), "custom");
});

test("the live prod shape from 2026-09-10 reads as custom, not as a mode", () => {
  // Auto-send on for every eligible intent, floats on, ladders off, no
  // outreach sweep — what the location actually had when the dial was built.
  const s = { conversationAi: normalizeConversationAi({
    enabled: true,
    parties: {
      agent: { autoSend: { enabled: true, intents: autoEligible("agent") }, realmCheck: { enabled: true }, takeCheck: { enabled: true } },
      investor: { autoSend: { enabled: true, intents: autoEligible("investor") } },
    },
  }) };
  assert.equal(detectAutonomy(s), "custom");
});

test("a fresh settings document is custom (bot on, everything drafts), and every mode can be applied to it", () => {
  assert.equal(detectAutonomy({}), "custom");
  assert.equal(detectAutonomy(null), "custom");
  for (const mode of AUTONOMY_MODES) assert.equal(detectAutonomy(applyAutonomy(undefined, mode)), mode);
});

test("autonomyPlan rejects an unknown mode", () => {
  assert.throws(() => autonomyPlan("yolo"), /unknown autonomy mode/);
});

/* ---------- the driver (2026-09-17) ---------- */

test("the promise driver is off until Normal, and the dial turns it on and off", () => {
  assert.equal(normalizeConversationAi({}).driver.promises.enabled, false, "new automation ships off");
  for (const [mode, want] of [["off", false], ["cautious", false], ["normal", true], ["full", true]]) {
    assert.equal(applyAutonomy(starter(), mode).conversationAi.driver.promises.enabled, want, mode);
    assert.equal(applyAutonomy(starter(), mode).conversationAi.driver.daytime.enabled, want, `daytime at ${mode}`);
    assert.equal(applyAutonomy(starter(), mode).conversationAi.driver.timers.enabled, want, `timers at ${mode}`);
  }
});

test("a location at Normal before the driver shipped reads Custom until Normal is pressed again, and the driver is off", () => {
  const before = applyAutonomy(starter(), "normal");
  delete before.conversationAi.driver;                     // the blob as it was saved last week
  assert.equal(normalizeConversationAi(before.conversationAi).driver.promises.enabled, false);
  assert.equal(detectAutonomy(before), "custom");
  assert.deepEqual(autonomyDiff(before, "normal"), ["driver.promises", "driver.daytime", "driver.timers"]);
  assert.equal(detectAutonomy(applyAutonomy(before, "normal")), "normal");
  const tuned = applyAutonomy(before, "normal");
  tuned.conversationAi.driver.daytime.everyHours = 3;
  assert.equal(applyAutonomy(tuned, "full").conversationAi.driver.daytime.everyHours, 3, "the dial moves the switch and leaves the hours alone");
});

test("only Full turns the investor band on, and it is never on an agent's playbook", () => {
  for (const [mode, want] of [["off", false], ["cautious", false], ["normal", false], ["full", true]]) {
    const cfg = applyAutonomy(starter(), mode).conversationAi;
    assert.equal(cfg.parties.investor.priceBand.enabled, want, mode);
    assert.equal(cfg.parties.agent.priceBand.enabled, false, `agent at ${mode}`);
  }
  const forced = normalizeConversationAi({ parties: { agent: { priceBand: { enabled: true } }, investor: { priceBand: { enabled: true, minFee: 100, maxDropPct: 60, dailyCap: 99 } } } });
  assert.equal(forced.parties.agent.priceBand.enabled, false);
  assert.deepEqual(forced.parties.investor.priceBand, { enabled: true, dailyCap: 10, minFee: 5000, maxDropPct: 15 }, "the minimum fee has a floor and the drop a ceiling, whatever is typed");
  const tuned = applyAutonomy(starter(), "normal");
  tuned.conversationAi.parties.investor.priceBand.minFee = 15000;
  assert.equal(applyAutonomy(tuned, "full").conversationAi.parties.investor.priceBand.minFee, 15000, "the dial moves the switch and leaves the numbers alone");
});

test("pressing Full again after new switches shipped pulled back every reply that was about to send, though nothing was being turned off", () => {
  const before = applyAutonomy(starter(), "full");
  delete before.conversationAi.driver;                     // Full as it was saved before the drivers shipped
  assert.equal(detectAutonomy(before), "custom");
  assert.equal(autonomyTurnsDown(before, "full"), false, "Full only adds to it: nothing counting down needs holding");
  assert.equal(autonomyTurnsDown(before, "normal"), true, "Normal takes the counter band and the offer away");
  assert.equal(autonomyTurnsDown(before, "off"), true);
});

test("a move between named modes is down only when it goes down, and an intent leaving the list is down", () => {
  assert.equal(autonomyTurnsDown(applyAutonomy(starter(), "cautious"), "normal"), false);
  assert.equal(autonomyTurnsDown(applyAutonomy(starter(), "normal"), "cautious"), true);
  assert.equal(autonomyTurnsDown(applyAutonomy(starter(), "full"), "full"), false);
  const extra = applyAutonomy(starter(), "cautious");
  extra.conversationAi.parties.agent.autoSend.intents.push("realm_check");
  assert.equal(autonomyTurnsDown(extra, "cautious"), true, "a hand-added intent comes off the list");
  const half = applyAutonomy(starter(), "normal");
  half.conversationAi.parties.agent.followUp.ladders.offer_nudge.enabled = false;
  assert.equal(autonomyTurnsDown(half, "cautious"), true, "a half-on ladder set going off is down");
});

test("Full saved before the hot push ladder shipped has every ladder on but the new one, and pressing Full again held ten replies that were about to send", () => {
  const before = applyAutonomy(starter(), "full");
  before.conversationAi.parties.agent.followUp.ladders.hot_push.enabled = false;   // prod, 2026-09-18
  assert.equal(autonomyFingerprint(before).parties.agent.followUp, null, "a half-on ladder set");
  assert.equal(autonomyTurnsDown(before, "full"), false, "the last ladder coming on takes nothing away");
  assert.equal(autonomyTurnsDown(before, "cautious"), true, "the ladders going off does");
});

test("a reply the dial pulled back can go back on its clock, but only one the dial held, that was clean, and that today's dial would still send", () => {
  const NOW = Date.parse("2026-09-18T18:00:00Z");
  const saved = applyAutonomy(starter(), "full");
  const held = { id: "d1", status: "draft", party: "agent", intent: "passed_checkin", gateClean: true, needsHuman: false,
    heldAt: "2026-09-18T17:40:00Z", flags: ["held: the autopilot was set to Fully autonomous"] };
  assert.deepEqual(dialHeldReleasable(held, saved, NOW), { ok: true, reason: "" });
  const no = (d, s = saved) => dialHeldReleasable({ ...held, ...d }, s, NOW).reason;
  assert.match(no({ flags: ["held: the Conversation AI was switched off"] }), /not held by the dial/);
  assert.match(no({ flags: [] }), /not held by the dial/);
  assert.match(no({ status: "sent" }), /is sent/);
  assert.match(no({ gateClean: false }), /gates/);
  assert.match(no({ needsHuman: true }), /person/);
  assert.match(no({ heldAt: "2026-09-16T17:40:00Z" }), /a day/);
  assert.match(no({ intent: "counter" }), /not on the agent auto-send list/);
  assert.match(no({}, applyAutonomy(starter(), "cautious")), /not on the agent auto-send list/, "Cautious drafts nudges; an undo never outruns the dial");
  assert.match(no({}, applyAutonomy(starter(), "off")), /off/);
});

// 2026-10-02: every new deal sat on "no buyer package" and "no walkthrough
// window yet" until someone did both by hand. At Normal they happen on
// promote. A location set to Normal before this shipped reads Custom until
// the mode is pressed again — nothing turns on without that press.
test("Normal builds the buyer package and asks for the walkthrough on promote; a location set before reads Custom", async () => {
  const { applyAutonomy, detectAutonomy, autonomyPlan } = await import("./autonomy.js");
  assert.equal(autonomyPlan("normal").dispoAutopilot.dataroomOnPromote, true);
  assert.equal(autonomyPlan("normal").dispoAutopilot.showings.askAgentOnPromote, true);
  assert.equal(autonomyPlan("cautious").dispoAutopilot.dataroomOnPromote, false);
  const before = { conversationAi: { version: 2 }, dispoAutopilot: { showings: { askInBlast: false, remindDayBefore: true } } };
  const normal = applyAutonomy(before, "normal");
  assert.equal(normal.dispoAutopilot.dataroomOnPromote, true);
  assert.deepEqual(normal.dispoAutopilot.showings, { askInBlast: false, remindDayBefore: true, askAgentOnPromote: true }, "the walkthrough's other settings are kept");
  assert.equal(detectAutonomy(normal), "normal");
  // Saved at Normal by the dial as it was: the new switches are off, so it's Custom.
  const old = { ...normal, dispoAutopilot: { ...normal.dispoAutopilot, dataroomOnPromote: undefined, showings: { askInBlast: false } } };
  assert.equal(detectAutonomy(old), "custom");
  assert.equal(applyAutonomy(old, "off").dispoAutopilot.showings.askAgentOnPromote, false, "Off turns it off");
});
