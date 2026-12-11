import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeConversationAi, CONVERSATION_AI_DEFAULTS, INTENTS, NEVER_AUTO, autoEligible, OUTBOUND_INTENTS, SETUP_QUESTIONS, setupQuestionFor,
  draftStats, substituteTokens, actionAllowedFor, isValidTimeZone,
  normalizePassReason, summarizeFeedback, ASK_ONLY_ACTIONS, HUMAN_ACTIVE_MIN_FLOOR, writeUpTermsText,
  recodePassReason, doesntKnowUs,
} from "./conversation-ai.js";

test("an empty doc is the defaults, and normalizing twice changes nothing", () => {
  const a = normalizeConversationAi(null);
  assert.deepEqual(a, normalizeConversationAi({}));
  assert.deepEqual(normalizeConversationAi(a), a);
  assert.equal(a.enabled, true);
  assert.equal(a.dailyCap, 60);
  assert.deepEqual(a.routing.agentTags, CONVERSATION_AI_DEFAULTS.routing.agentTags);
  assert.equal(a.parties.agent.autoSend.enabled, false);
  assert.deepEqual(a.parties.agent.intentRules, {});
});

test("the first-version reply agent's settings seed a fresh config — and only a fresh one", () => {
  const seed = { instructions: "Sign as Matt.", dailyCap: "25", signer: "Matt" };
  const fresh = normalizeConversationAi(undefined, seed);
  assert.equal(fresh.parties.agent.instructions, "Sign as Matt.");
  assert.equal(fresh.dailyCap, 25);
  assert.equal(fresh.persona.name, "Matt");
  const saved = normalizeConversationAi({ dailyCap: 10 }, seed);
  assert.equal(saved.dailyCap, 10);
  assert.equal(saved.parties.agent.instructions, "", "a saved doc is never re-seeded");
  assert.equal(saved.persona.name, "");
});

test("numbers, enums and strings are coerced rather than trusted", () => {
  const c = normalizeConversationAi({
    dailyCap: "1,000,000", enabled: "false",
    persona: { name: "  Matt ", length: "epic", useFirstName: "false" },
    autoSend: { delayMinSec: "300", delayMaxSec: "60", quietHours: { start: "25:00", end: "20:30", timeZone: "Mars/Olympus" }, channels: ["sms", "fax", "email"] },
    routing: { priority: "nobody", unknown: "panic", agentTags: "Agent, AGENT-*,, agent" },
  });
  assert.equal(c.dailyCap, 100000, "clamped to the ceiling, which is generous rather than opinionated");
  // 0 is a real value on both caps, not a fall-through to the default: it
  // means no cap, and an operator is allowed to choose that.
  const uncapped = normalizeConversationAi({ dailyCap: 0, dailyCapPerContact: 0 });
  assert.equal(uncapped.dailyCap, 0);
  assert.equal(uncapped.dailyCapPerContact, 0);
  assert.equal(normalizeConversationAi({ dailyCap: -5 }).dailyCap, 0, "negative is not a cap either");
  assert.equal(c.enabled, false);
  assert.equal(c.persona.name, "Matt");
  assert.equal(c.persona.length, "short");
  assert.equal(c.persona.useFirstName, false);
  assert.equal(c.autoSend.delayMinSec, 300);
  assert.equal(c.autoSend.delayMaxSec, 300, "max is never below min");
  assert.equal(c.autoSend.quietHours.start, "08:00", "a bad time falls back");
  assert.equal(c.autoSend.quietHours.end, "20:30");
  assert.equal(c.autoSend.quietHours.timeZone, "America/Los_Angeles", "a bad zone falls back");
  assert.deepEqual(c.autoSend.channels, ["sms", "email"]);
  assert.equal(c.routing.priority, "agent");
  assert.equal(c.routing.unknown, "hold");
  assert.deepEqual(c.routing.agentTags, ["agent", "agent-*"], "lowercased, deduped, blanks dropped");
});

test("an allowlist can never contain a never-auto intent, and unknown intents are dropped", () => {
  const c = normalizeConversationAi({
    parties: {
      agent: { autoSend: { enabled: true, intents: ["question", "counter", "acceptance", "made_up"] } },
      investor: { autoSend: { enabled: true, intents: ["interested", "wants_to_buy", "price_pushback"] } },
    },
  });
  assert.deepEqual(c.parties.agent.autoSend.intents, ["question"]);
  assert.deepEqual(c.parties.investor.autoSend.intents, ["interested"]);
  for (const p of ["agent", "investor"]) {
    for (const i of NEVER_AUTO[p]) assert.equal(autoEligible(p).includes(i), false, `${p}:${i}`);
    assert.ok(autoEligible(p).every((i) => INTENTS[p].includes(i) || (OUTBOUND_INTENTS[p] || []).includes(i)));
  }
});

test("intent rules keep only real actions; a dataroom invite rides along without dragging the rule to ask", () => {
  const c = normalizeConversationAi({
    parties: {
      investor: {
        intentRules: {
          interested: { mode: "auto", actions: [
            { type: "add_tags", tags: ["Hot-Investor", ""] },
            { type: "suggest_dataroom_invite" },
            { type: "start_underwrite" },              // agent-only, dropped
            { type: "set_field", key: "Last Intent!", value: "{{intent}}" },
            { type: "add_to_workflow", workflowId: "" }, // no id, dropped
            { type: "teleport" },
          ] },
          made_up: { mode: "auto", actions: [{ type: "add_tags", tags: ["x"] }] },
          passing: { mode: "auto", actions: [] },
        },
      },
      agent: { intentRules: { new_property: { mode: "auto", actions: [{ type: "start_underwrite" }, { type: "link_deal_evaluating" }] } } },
    },
  });
  const r = c.parties.investor.intentRules.interested;
  assert.equal(r.mode, "auto", "the tags still fire; planActions keeps the invite itself a suggestion");
  assert.deepEqual(r.actions, [
    { type: "add_tags", tags: ["hot-investor"] },
    { type: "suggest_dataroom_invite" },
    { type: "set_field", key: "last_intent", value: "{{intent}}" },
  ]);
  assert.equal(c.parties.investor.intentRules.made_up, undefined);
  assert.equal(c.parties.investor.intentRules.passing, undefined, "a rule with no actions is no rule");
  assert.deepEqual(c.parties.agent.intentRules.new_property, { mode: "auto", actions: [{ type: "start_underwrite" }] });
  assert.equal(actionAllowedFor("agent", "suggest_dataroom_invite"), false);
  assert.equal(actionAllowedFor("investor", "add_to_workflow"), true);
});

test("examples get ids and a party, and blanks are dropped", () => {
  const c = normalizeConversationAi({ examples: [
    { theySaid: "still buying?", weSay: "Yes — send it over.", party: "agent" },
    { theySaid: "", weSay: "" },
    { id: "keep", theySaid: "what's your fee", weSay: "We just quote the price.", party: "martian" },
  ] });
  assert.equal(c.examples.length, 2);
  assert.equal(c.examples[0].id, "ex-1");
  assert.equal(c.examples[0].party, "agent");
  assert.equal(c.examples[1].id, "keep");
  assert.equal(c.examples[1].party, "any");
});

test("time zones are checked the way the runtime will use them", () => {
  assert.equal(isValidTimeZone("America/Los_Angeles"), true);
  assert.equal(isValidTimeZone("UTC"), true);
  assert.equal(isValidTimeZone("Nowhere/Nope"), false);
  assert.equal(isValidTimeZone(""), false);
});

test("tokens in a field value are filled from the draft; unknown ones are left alone", () => {
  const out = substituteTokens("{{intent}} on {{propertyAddress}} ({{date}}) {{nope}}", {
    intent: "interested", propertyAddress: "12 Elm St", now: Date.parse("2026-09-04T12:00:00Z"),
  });
  assert.equal(out, "interested on 12 Elm St (2026-09-04) {{nope}}");
});

test("draftStats counts the graduation evidence per party and intent", () => {
  const s = draftStats([
    { party: "agent", intent: "question", status: "sent", autoSendable: true, edited: false },
    { party: "agent", intent: "question", status: "sent", autoSendable: true, edited: true },
    { party: "agent", intent: "question", status: "sent", autoSendable: true, edited: false, autoSent: true },
    { party: "agent", intent: "counter", status: "dismissed", autoSendable: false },
    { party: "investor", intent: "interested", status: "draft", autoSendable: true, heldAt: "2026-09-04T00:00:00Z" },
    { intent: "status_check", status: "superseded" },   // no party → agent, the first version's rows
  ]);
  const q = s.byParty.agent.byIntent.question;
  assert.equal(q.total, 3);
  assert.equal(q.autoSendable, 3);
  assert.equal(q.sent, 3);
  assert.equal(q.sentUnedited, 2);
  assert.equal(q.sentEdited, 1);
  assert.equal(q.autoSent, 1);
  assert.equal(q.humanSentUnedited, 1, "the auto-sent one doesn't count as a person's verdict");
  assert.equal(s.byParty.agent.byIntent.counter.dismissed, 1);
  assert.equal(s.byParty.investor.byIntent.interested.held, 1);
  assert.equal(s.byParty.investor.byIntent.interested.pending, 1);
  assert.equal(s.byParty.agent.byIntent.status_check.superseded, 1);
  assert.equal(s.totals.total, 6);
});

/* ---------- the consolidated GHL bots ---------- */

import { starterConfig, detectOptOut, optOutActions, DEFAULT_OPT_OUT_KEYWORDS } from "./conversation-ai.js";

test("style, opt-out and media sections coerce and default", () => {
  const c = normalizeConversationAi({
    style: { noDollarSigns: "false", maxSmsChars: "5000" },
    optOut: { keywords: "STOP, Wrong Number", tags: ["Stop Bot"], workflowId: " wf9 " },
    media: { reply: "" },
    routing: { unknown: "classify", tagOnClassify: "false" },
    persona: { ifAskedIfBot: "  I'm an assistant.  " },
  });
  assert.equal(c.style.noDollarSigns, false);
  assert.equal(c.style.noLinks, true);
  assert.equal(c.style.maxSmsChars, 1600, "clamped");
  assert.deepEqual(c.optOut.keywords, ["stop", "wrong number"]);
  assert.deepEqual(c.optOut.tags, ["stop bot"]);
  assert.equal(c.optOut.workflowId, "wf9");
  assert.equal(c.media.reply, "Thanks for the pics.", "an empty reply falls back");
  // 2026-11-09: the old line ("…taking a look!") had the exclamation mark and
  // a promise with nothing behind it; a stored copy reads as never changed.
  assert.equal(normalizeConversationAi({ media: { reply: "Thanks for the images, taking a look!" } }).media.reply, "Thanks for the pics.");
  assert.equal(normalizeConversationAi({ media: { reply: "Got the photos, thank you" } }).media.reply, "Got the photos, thank you", "his own line stays");
  assert.equal(c.routing.unknown, "classify");
  assert.equal(c.routing.tagOnClassify, false);
  assert.equal(c.persona.ifAskedIfBot, "I'm an assistant.");
  const d = normalizeConversationAi({});
  assert.deepEqual(d.optOut.keywords, DEFAULT_OPT_OUT_KEYWORDS);
  assert.deepEqual(optOutActions(d.optOut), [{ type: "add_tags", tags: ["dnc"] }]);
  assert.deepEqual(optOutActions({ tags: ["a"], removeTags: ["b"], workflowId: "w" }).map((a) => a.type), ["add_tags", "remove_tags", "add_to_workflow"]);
});

test("a dataroom invite inside an auto rule no longer drags the tags down to ask", () => {
  const c = normalizeConversationAi({ parties: { investor: { intentRules: {
    interested: { mode: "auto", actions: [{ type: "add_tags", tags: ["hot"] }, { type: "suggest_dataroom_invite" }] },
  } } } });
  assert.equal(c.parties.investor.intentRules.interested.mode, "auto");
});

test("the starter playbook is a valid config with the real tags, and sends what the gates allow", () => {
  const c = starterConfig({ signer: "Matt Shepherd" });
  assert.deepEqual(normalizeConversationAi(c), c, "idempotent");
  assert.equal(c.persona.name, "Matt");
  // The bot is Matt (2026-10-22): no "assistant on Matt's team" line.
  assert.equal(c.persona.ifAskedIfBot, "");
  assert.equal(c.routing.unknown, "classify");
  assert.ok(c.routing.investorTags.includes("dispo-*"));
  // On out of the box: reviewing every text is the thing that stops a bot
  // being used. The allowlist is exactly what the gates would let through
  // anyway — everything that commits us is locked out of it, not merely
  // unticked, so "on" can never mean a counter or a showing time.
  assert.equal(c.parties.agent.autoSend.enabled, true);
  assert.equal(c.parties.investor.autoSend.enabled, true);
  for (const party of ["agent", "investor"]) {
    assert.deepEqual(c.parties[party].autoSend.intents, autoEligible(party));
    for (const never of NEVER_AUTO[party]) {
      assert.equal(c.parties[party].autoSend.intents.includes(never), false, `${party}/${never} must never be on the list`);
    }
  }
  const a = c.parties.agent.intentRules;
  assert.deepEqual(a.deal_available.actions[0], { type: "add_tags", tags: ["tier-1"] });
  assert.deepEqual(a.investor_open.actions[0], { type: "add_tags", tags: ["tier-2"] });
  assert.deepEqual(a.rejection.actions[0], { type: "add_tags", tags: ["tier-3"] });
  assert.deepEqual(a.counter.actions.map((x) => x.type), ["mark_offer_countered"], "a counter is a person's call to answer, but the offer is marked");
  const i = c.parties.investor.intentRules;
  assert.equal(i.interested.mode, "auto");
  assert.ok(i.interested.actions.some((x) => x.type === "suggest_dataroom_invite"));
  assert.equal(i.wants_to_buy.mode, "ask");
  assert.deepEqual(c.optOut.tags, ["stop bot", "dnc"]);
  assert.equal(c.style.noDollarSigns, true);
  assert.ok(c.rules.some((r) => /off-market/.test(r)));
  assert.equal(detectOptOut("Unsubscribe", c.optOut), true);
});

import { matchStarterWorkflows } from "./conversation-ai.js";

test("the starter wires the five GHL workflows by name when it can see them, and not otherwise", () => {
  const list = [
    { id: "w1", name: "TIER 1" }, { id: "w2", name: "TIER 2" }, { id: "w3", name: "TIER 3" },
    { id: "d1", name: "Tier 1 Disposition" }, { id: "d2", name: "Tier 2 Disposition" },
    { id: "x", name: "AGENT - SMS blast campaign" }, { id: "y", name: "Tier 1 something else" },
  ];
  const m = matchStarterWorkflows(list);
  assert.deepEqual(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.id])), { tier1: "w1", tier2: "w2", tier3: "w3", dispoTier1: "d1", dispoTier2: "d2" });
  const c = starterConfig({ signer: "Matt", workflows: list });
  const wfIn = (party, intent) => c.parties[party].intentRules[intent].actions.filter((a) => a.type === "add_to_workflow").map((a) => a.workflowId);
  assert.deepEqual(wfIn("agent", "deal_available"), ["w1"]);
  assert.deepEqual(wfIn("agent", "new_property"), ["w1"]);
  assert.deepEqual(wfIn("agent", "investor_open"), ["w2"]);
  assert.deepEqual(wfIn("agent", "rejection"), ["w3"]);
  assert.deepEqual(wfIn("investor", "interested"), ["d1"]);
  assert.deepEqual(wfIn("investor", "wants_to_buy"), ["d1"]);
  assert.deepEqual(wfIn("investor", "looking_for_deals"), ["d2"]);
  assert.deepEqual(wfIn("investor", "buybox_update"), ["d2"]);
  assert.equal(c.parties.agent.intentRules.deal_available.actions[0].type, "add_tags", "the tags still come first");
  const bare = starterConfig({ signer: "Matt" });
  assert.deepEqual(bare.parties.agent.intentRules.deal_available.actions.map((a) => a.type), ["add_tags", "remove_tags", "start_underwrite"], "no workflows visible, no workflow actions — the underwrite still starts");
});

test("fallback rules, bot-off tags, debounce, human-active, profile and notes all normalize", () => {
  const c = normalizeConversationAi({
    routing: { botOffTags: "Stop Bot, bot-off" },
    autoSend: { debounceSec: "45", humanActiveMin: "-5" },
    profile: { enabled: "false", callTranscripts: 99 },
    notes: { onDraft: false },
    dailyCapPerContact: "3",
    retentionDays: "0",
    parties: { agent: { fallback: { mode: "auto", actions: [{ type: "add_tags", tags: ["tier-3"] }, { type: "mark_investor_passed" }], unlessTags: ["Tier-1"] } } },
  });
  assert.deepEqual(c.routing.botOffTags, ["stop bot", "bot-off"]);
  assert.equal(c.autoSend.debounceSec, 45);
  assert.equal(c.autoSend.humanActiveMin, HUMAN_ACTIVE_MIN_FLOOR, "a negative window clamps to the floor, not to off");
  assert.equal(c.profile.enabled, false);
  assert.equal(c.profile.callTranscripts, 10);
  assert.equal(c.notes.onDraft, false);
  assert.equal(c.notes.onAutoSend, true);
  assert.equal(c.dailyCapPerContact, 3);
  assert.equal(c.retentionDays, 0);
  assert.deepEqual(c.parties.agent.fallback, { mode: "auto", actions: [{ type: "add_tags", tags: ["tier-3"] }], unlessTags: ["tier-1"] });
  assert.deepEqual(c.parties.investor.fallback, { mode: "ask", actions: [], unlessTags: [] });
  const st = starterConfig({ signer: "Matt", workflows: [{ id: "w2", name: "TIER 2" }, { id: "w3", name: "TIER 3" }] });
  assert.deepEqual(st.parties.agent.intentRules.deal_available.actions.map((a) => a.type), ["add_tags", "remove_tags", "remove_from_workflow", "remove_from_workflow", "start_underwrite"]);
  // Subject Property is no longer a per-intent rule — the pipeline files it on
  // every agent message that names a property, not only on a tier-1 read.
  assert.equal(st.parties.agent.intentRules.deal_available.actions.some((a) => a.type === "set_field"), false);
  assert.equal(st.parties.agent.intentRules.counter.actions[0].type, "mark_offer_countered");
  assert.equal(st.parties.investor.intentRules.passing.actions[0].type, "mark_investor_passed");
  assert.equal(st.parties.investor.intentRules.wants_to_buy.actions.some((a) => a.type === "mark_investor_committed"), true);
  assert.equal(st.autoSend.debounceSec, 45);
});

test("the realm check and the math switch normalize, and realm_check is an outbound intent on the agent allowlist", () => {
  const c = normalizeConversationAi({ parties: { agent: { showMath: "true", realmCheck: { enabled: "true" }, autoSend: { enabled: true, intents: ["realm_check", "realm_yes", "counter"] } } } });
  assert.equal(c.parties.agent.showMath, true);
  assert.equal(c.parties.agent.realmCheck.enabled, true);
  assert.deepEqual(c.parties.agent.autoSend.intents, ["realm_check", "realm_yes"]);
  assert.equal(INTENTS.agent.includes("realm_check"), false, "the classifier never reads an inbound text as one");
  const st = starterConfig({ signer: "Matt" });
  assert.equal(st.parties.agent.realmCheck.enabled, true);
  assert.equal(st.parties.agent.showMath, false);
  assert.deepEqual(st.parties.agent.intentRules.realm_yes.actions.map((a) => a.type), ["add_tags", "mark_offer_realm_yes", "send_offer"]);
  // The paper ships as ask inside an auto rule: the tag and the note run, the documents wait for a click.
  const send = st.parties.agent.intentRules.realm_yes.actions.find((a) => a.type === "send_offer");
  assert.equal(send.mode, "ask");
  assert.deepEqual(send.channels, ["sms"]);
  assert.deepEqual(send.docs, ["image", "pdf"]);
  assert.match(st.parties.agent.instructions, /REALM CHECK/);
});

test("the starter teaches the bot to pick a dead offer back up rather than start cold", () => {
  const c = starterConfig({ signer: "Matt" });
  assert.match(c.parties.agent.instructions, /PICK BACK UP/);
  assert.match(c.parties.agent.instructions, /anything else you've got that needs work/);
  const agentEx = c.examples.filter((e) => e.party === "agent");
  assert.ok(agentEx.some((e) => /the last one didn't work out\. Anything else/.test(e.weSay)), "an example of the move itself");
  assert.ok(c.examples.some((e) => e.party === "investor" && /another buyer/.test(e.weSay)));
});

test("a pass reason normalizes to a code we recognise, and keeps their own words", () => {
  assert.deepEqual(normalizePassReason({ code: "price", note: "needs to be under 400 for me" }),
    { code: "price", note: "needs to be under 400 for me" });
  // The model reaching for a near-miss spelling still lands somewhere useful.
  assert.deepEqual(normalizePassReason({ code: "Rehab-Scope", note: "" }), { code: "rehab_scope", note: "" });
  // A reason we can't code is still a reason: "other" is honest, silence is not.
  assert.deepEqual(normalizePassReason({ code: "vibes", note: "wife hated it" }), { code: "other", note: "wife hated it" });
  assert.equal(normalizePassReason({ code: "", note: "" }), null, "no code and no words is not feedback");
  assert.equal(normalizePassReason(null), null);
  assert.equal(normalizePassReason({ code: "price", note: "x".repeat(400) }).note.length, 200);
});

test("deal feedback rolls up to the thing to fix, commonest first", () => {
  const r = summarizeFeedback([
    { code: "price" }, { code: "area" }, { code: "price" }, { code: "price" }, { code: "nonsense" },
  ]);
  assert.equal(r.total, 5);
  assert.deepEqual(r.byCode.map((c) => [c.code, c.count]), [["price", 3], ["area", 1], ["other", 1]]);
  assert.equal(r.byCode[0].label, "Price too high");
  assert.deepEqual(summarizeFeedback([]), { total: 0, byCode: [] });
});

// The 2026-10-02 read of every buyer thread: the old broad codes hid five
// different underwriting fixes. Old reasons are recoded when read, never
// rewritten, and only from the buyer's own words.
test("a busy-road note filed as area or condition reads as the street", () => {
  assert.equal(recodePassReason({ code: "area", note: "busy rd" }).code, "location");
  assert.equal(recodePassReason({ code: "condition", note: "Busy rd" }).code, "location");
  assert.equal(recodePassReason({ code: "other", note: "Double yellow is busy street" }).code, "location");
  assert.equal(recodePassReason({ code: "area", note: "Nope too close to Aurora" }).code, "location");
  assert.equal(recodePassReason({ code: "other", note: "proximity to the commercial district" }).code, "location");
});

test("a commute complaint, a kind of builder or an address with Hwy in it is not a street complaint", () => {
  assert.equal(recodePassReason({ code: "area", note: "an hour and a half in traffic to get up to Edmonds" }).code, "area");
  assert.equal(recodePassReason({ code: "other", note: "I'm a commercial builder" }).code, "other");
  assert.equal(recodePassReason({ code: "area", note: "21904 Vashon Hwy SW is too far for my crew" }).code, "area");
});

test("a price pass that talks about comps or resale reads as an ARV objection; a plain price pass stays price", () => {
  assert.equal(recodePassReason({ code: "price", note: "Most recent comps sold for 620 and 630" }).code, "arv");
  assert.equal(recodePassReason({ code: "price", note: "aggressive on the resale price" }).code, "arv");
  assert.equal(recodePassReason({ code: "price", note: "needs to be under 400 for me" }).code, "price");
});

test("size, title and seen-it-elsewhere passes land on their own codes", () => {
  assert.equal(recodePassReason({ code: "property_type", note: "too small, needs 1800+ sq.ft." }).code, "layout");
  assert.equal(recodePassReason({ code: "condition", note: "driveway isn't part of the parcel" }).code, "legal");
  assert.equal(recodePassReason({ code: "already_bought", note: "I saw it on the market last week" }).code, "exposure");
  assert.equal(recodePassReason({ code: "rehab_scope", note: "busy road and 30k rehab" }).code, "rehab_scope", "a specific code is left alone");
  assert.equal(normalizePassReason({ code: "condition", note: "Busy rd" }).code, "location", "normalizing recodes too");
});

test("deal feedback counts a recoded reason under its real cause", () => {
  const r = summarizeFeedback([{ code: "area", note: "busy rd" }, { code: "condition", note: "yellow lines" }, { code: "area", note: "too far" }]);
  assert.deepEqual(r.byCode.map((c) => [c.code, c.count]), [["location", 2], ["area", 1]]);
});

test("a buyer's no is wired to be filed, and a price gripe short of a no is filed too", () => {
  const st = starterConfig({ signer: "Matt" });
  assert.deepEqual(st.parties.investor.intentRules.passing.actions.map((a) => a.type), ["mark_investor_passed"]);
  assert.deepEqual(st.parties.investor.intentRules.price_pushback.actions.map((a) => a.type), ["record_deal_feedback"]);
  // Feedback is a broker-side write about a buyer; an agent has no deal to give it to.
  assert.equal(actionAllowedFor("investor", "record_deal_feedback"), true);
  assert.equal(actionAllowedFor("agent", "record_deal_feedback"), false);
  // It changes nothing outward, so it may run on its own.
  assert.equal(ASK_ONLY_ACTIONS.has("record_deal_feedback"), false);
});

test("a buyer who passes is taken out of the deal's drips, not left in them", () => {
  const wf = [{ id: "d1", name: "Tier 1 Disposition" }, { id: "d2", name: "Tier 2 Disposition" }];
  const inv = starterConfig({ signer: "Matt", workflows: wf }).parties.investor.intentRules;
  assert.deepEqual(inv.passing.actions.map((a) => a.type),
    ["mark_investor_passed", "remove_from_workflow", "remove_from_workflow"]);
  assert.deepEqual(inv.passing.actions.filter((a) => a.type === "remove_from_workflow").map((a) => a.workflowName),
    ["Tier 1 Disposition", "Tier 2 Disposition"], "a nurture drip must not keep texting someone who said no");
  // Both dispositions tiers are wired on the way in, too.
  assert.equal(inv.interested.actions.some((a) => a.type === "add_to_workflow" && a.workflowName === "Tier 1 Disposition"), true);
  assert.equal(inv.looking_for_deals.actions.some((a) => a.type === "add_to_workflow" && a.workflowName === "Tier 2 Disposition"), true);
  // A location that can't see its workflows gets the rest of the rule, not a crash.
  const blind = starterConfig({ signer: "Matt" }).parties.investor.intentRules;
  assert.deepEqual(blind.passing.actions.map((a) => a.type), ["mark_investor_passed"]);
});

test("a version-1 config is brought up to 'everything on' once; version 2 is left as the page says", () => {
  const v1 = normalizeConversationAi({
    version: 1,
    parties: { agent: { autoSend: { enabled: false, intents: [] }, realmCheck: { enabled: false } }, investor: { autoSend: { enabled: false, intents: ["question"] } } },
    autoSend: { humanActiveMin: 30 },
  });
  assert.equal(v1.version, 2);
  assert.equal(v1.parties.agent.autoSend.enabled, true);
  assert.deepEqual(v1.parties.agent.autoSend.intents, autoEligible("agent"));
  assert.equal(v1.parties.investor.autoSend.enabled, true);
  assert.deepEqual(v1.parties.investor.autoSend.intents, autoEligible("investor"));
  assert.equal(v1.parties.agent.realmCheck.enabled, true);
  assert.equal(v1.parties.agent.takeCheck.enabled, true);
  assert.equal(v1.autoSend.humanActiveMin, HUMAN_ACTIVE_MIN_FLOOR, "the 2026-09-07 'no stand-down' migration now lands on the floor");
  // Once saved as version 2, the operator's choices stand.
  const v2 = normalizeConversationAi({ ...v1, parties: { ...v1.parties, agent: { ...v1.parties.agent, autoSend: { enabled: false, intents: [] } } }, autoSend: { ...v1.autoSend, humanActiveMin: 30 } });
  assert.equal(v2.parties.agent.autoSend.enabled, false);
  assert.equal(v2.autoSend.humanActiveMin, 30);
  assert.deepEqual(normalizeConversationAi(v2), v2, "idempotent at version 2");
  // A doc with no version at all (a test fixture, a hand-written blob) is not migrated.
  assert.equal(normalizeConversationAi({ parties: { agent: { autoSend: { enabled: false, intents: [] } } } }).parties.agent.autoSend.enabled, false);
});

/* ---------- the follow-up ladder ---------- */

test("normalizing a config twice leaves the follow-up ladder unchanged", () => {
  const once = normalizeConversationAi({});
  const twice = normalizeConversationAi(once);
  assert.deepEqual(twice.parties.agent.followUp, once.parties.agent.followUp);
  assert.deepEqual(twice.parties.investor.followUp, once.parties.investor.followUp);
});

test("the follow-up ladders ship switched off on both parties", () => {
  const c = normalizeConversationAi({});
  for (const party of ["agent", "investor"]) {
    assert.equal(c.parties[party].followUp.enabled, false);
    for (const l of Object.values(c.parties[party].followUp.ladders)) assert.equal(l.enabled, false);
  }
});

test("a party never carries the other party's ladder", () => {
  const c = normalizeConversationAi({
    parties: { agent: { followUp: { ladders: { dataroom_nudge: { enabled: true } } } } },
  });
  assert.deepEqual(Object.keys(c.parties.agent.followUp.ladders), ["outreach_nudge", "offer_nudge", "passed_checkin", "hot_push"]);
});

test("a ladder saved with every day deleted falls back to the default rather than reading as on but silent", () => {
  const c = normalizeConversationAi({
    parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true, steps: [] } } } } },
  });
  assert.deepEqual(c.parties.agent.followUp.ladders.offer_nudge.steps, [3, 7, 14]);
});

test("the nudge intents are auto-sendable so the allowlist can offer them as checkboxes", () => {
  assert.ok(autoEligible("agent").includes("offer_nudge"));
  assert.ok(autoEligible("investor").includes("blast_nudge"));
  assert.ok(autoEligible("investor").includes("dataroom_nudge"));
});

test("a nudge intent an operator ticked survives a save", () => {
  const c = normalizeConversationAi({
    parties: { agent: { autoSend: { enabled: true, intents: ["offer_nudge"] } } },
  });
  assert.deepEqual(c.parties.agent.autoSend.intents, ["offer_nudge"]);
});

test("send_offer keeps its own mode and options through a save, and the clean-underwrite switch ships off", () => {
  const c = normalizeConversationAi({ parties: { agent: {
    intentRules: { realm_yes: { mode: "auto", actions: [{ type: "send_offer", mode: "auto", channels: ["email", "fax"], docs: ["pdf", "bogus"] }, { type: "send_offer" }] } },
    sendOffer: { onClearUnderwrite: "true", channels: [], docs: ["scope"] },
  } } });
  const [a, b] = c.parties.agent.intentRules.realm_yes.actions;
  assert.deepEqual(a, { type: "send_offer", mode: "auto", channels: ["email"], docs: ["pdf"] });
  assert.deepEqual(b, { type: "send_offer", mode: "ask", channels: ["sms"], docs: ["image", "pdf"] });
  assert.deepEqual(c.parties.agent.sendOffer, { onClearUnderwrite: true, channels: ["sms"], docs: ["scope"],
    afterFloat: { enabled: false, silenceHours: 24, withFloat: false, onPushback: false, onNeutral: false, dailyCap: 20 } });
  assert.equal(normalizeConversationAi({}).parties.agent.sendOffer.onClearUnderwrite, false);
  // an investor playbook never carries it
  const inv = normalizeConversationAi({ parties: { investor: { intentRules: { interested: { mode: "auto", actions: [{ type: "send_offer" }] } } } } });
  assert.deepEqual(inv.parties.investor.intentRules.interested?.actions || [], []);
});


test("sending the written offer with the float survives a save, ships off, and never rides an investor playbook", () => {
  const on = normalizeConversationAi({ parties: { agent: { sendOffer: { afterFloat: { enabled: true, withFloat: true } } }, investor: { sendOffer: { afterFloat: { enabled: true, withFloat: true } } } } });
  assert.equal(on.parties.agent.sendOffer.afterFloat.withFloat, true);
  assert.equal(on.parties.investor.sendOffer.afterFloat.withFloat, false);
  assert.equal(normalizeConversationAi({}).parties.agent.sendOffer.afterFloat.withFloat, false);
});

// Angela Jaeger, 2026-09-16: Matt texted her at 11:00, the bot answered over
// the top of him at 11:03 ("I'm an assistant on Matt's team keeping up with
// texts!"), and she closed the thread as "Totally AI". The window was 0.
test("once a person has jumped into a thread the bot stays out for at least half an hour", () => {
  assert.equal(HUMAN_ACTIVE_MIN_FLOOR, 30);
  assert.equal(normalizeConversationAi({ version: 2, autoSend: { humanActiveMin: 0 } }).autoSend.humanActiveMin, 30, "0 no longer means off");
  assert.equal(normalizeConversationAi({ version: 2, autoSend: { humanActiveMin: 10 } }).autoSend.humanActiveMin, 30, "and it can't be shortened below the floor");
  assert.equal(normalizeConversationAi({ version: 2, autoSend: { humanActiveMin: 90 } }).autoSend.humanActiveMin, 90, "longer is the page's call");
  assert.equal(CONVERSATION_AI_DEFAULTS.autoSend.humanActiveMin, 45);
});

/* ---------- answers the owner gave once ---------- */

test("a saved answer survives a save, and normalizing twice changes nothing", () => {
  const once = normalizeConversationAi({ answers: [
    { id: "ans-1", party: "agent", question: "What's your inspection window?", answer: "Ten days, and we can shorten it for a clean house.", at: "2026-09-17T20:00:00.000Z", draftId: "d1" },
    { question: "no answer given", answer: "   " },
    { party: "martian", question: "Do you pay referrals?", answer: "Yes, at closing." },
    "junk",
  ] });
  assert.equal(once.answers.length, 2, "an entry with no answer is dropped");
  assert.equal(once.answers[0].id, "ans-1");
  assert.equal(once.answers[1].party, "any", "an unknown party means everyone");
  assert.ok(once.answers[1].id, "an id is given when there is none");
  assert.deepEqual(normalizeConversationAi(once).answers, once.answers);
  assert.deepEqual(normalizeConversationAi({}).answers, []);
});

test("standing answers are capped at forty, newest kept", () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ id: `a${i}`, question: `q${i}`, answer: `a${i}`, at: new Date(Date.UTC(2026, 8, 1) + i * 86400000).toISOString() }));
  const n = normalizeConversationAi({ answers: many });
  assert.equal(n.answers.length, 40);
  assert.equal(n.answers.some((a) => a.id === "a44"), true);
  assert.equal(n.answers.some((a) => a.id === "a0"), false);
});

test("the driver's switches default off, survive a save, and normalizing twice changes nothing", () => {
  const OFF = { promises: { enabled: false }, daytime: { enabled: false, startHour: 9, endHour: 18, everyHours: 2, releaseMinAgeMin: 120, heldSweep: false, releaseOther: false }, timers: { enabled: false, floatAfterHours: 4, goneQuietDays: 14 } };
  assert.deepEqual(normalizeConversationAi({}).driver, OFF);
  const on = normalizeConversationAi({ driver: { promises: { enabled: true }, daytime: { enabled: true, everyHours: 99, releaseMinAgeMin: 1, startHour: 3 }, nonsense: 1 } });
  assert.deepEqual(on.driver, { promises: { enabled: true }, daytime: { enabled: true, startHour: 7, endHour: 18, everyHours: 6, releaseMinAgeMin: 30, heldSweep: false, releaseOther: false }, timers: OFF.timers }, "numbers are bounded, never trusted");
  assert.deepEqual(normalizeConversationAi(on).driver, on.driver);
  assert.deepEqual(normalizeConversationAi({ driver: "yes" }).driver, OFF);
});

/* ---------- the terms we always write ---------- */

test("the write-up terms default to 1k earnest after inspection, a 10 to 14 day inspection, a hard money loan, roughly 10 to 21 days to close, Matthew Shepherd and/or assigns, and survive a save", () => {
  const a = normalizeConversationAi(null);
  assert.deepEqual(a.writeUp, {
    earnestMoney: 1000, earnestDue: "after inspection", inspectionDaysMin: 10, inspectionDays: 14,
    funding: "a hard money loan", closeDaysMin: 10, closeDays: 21, buyer: "Matthew Shepherd and/or assigns",
  });
  const b = normalizeConversationAi({ writeUp: { earnestMoney: "2500", earnestDue: "mutual acceptance", inspectionDaysMin: 5, inspectionDays: 10, funding: " cash ", closeDaysMin: 14, closeDays: "30", buyer: " Shep Flips LLC " } });
  assert.deepEqual(b.writeUp, { earnestMoney: 2500, earnestDue: "mutual acceptance", inspectionDaysMin: 5, inspectionDays: 10, funding: "cash", closeDaysMin: 14, closeDays: 30, buyer: "Shep Flips LLC" });
  const c = normalizeConversationAi({ writeUp: { earnestMoney: "abc", inspectionDays: 90, buyer: "" } });
  assert.deepEqual(c.writeUp, { ...a.writeUp, inspectionDays: 45 });
  // A saved window from before the range (14 alone) still reads 10 to 14.
  const d = normalizeConversationAi({ writeUp: { earnestMoney: 1000, earnestDue: "after inspection", inspectionDays: 14, buyer: "Matthew Shepherd and/or assigns" } });
  assert.deepEqual(d.writeUp, a.writeUp);
  // A minimum above the maximum is dropped to it.
  assert.equal(normalizeConversationAi({ writeUp: { inspectionDaysMin: 20, inspectionDays: 10 } }).writeUp.inspectionDaysMin, 10);
  assert.equal(
    writeUpTermsText(a.writeUp),
    "$1,000 earnest money, preferably due after the inspection period; 10 to 14 day inspection; funded with a hard money loan; " +
      "close in roughly 10 to 21 days from mutual acceptance, inspection included, depending on the lender; buyer written as Matthew Shepherd and/or assigns"
  );
  assert.match(writeUpTermsText({ ...a.writeUp, inspectionDaysMin: 14 }), /; 14-day inspection;/);
  assert.match(writeUpTermsText({ ...a.writeUp, closeDaysMin: 21 }), /close in about 21 days/);
});

test("an opt-out they sent before is found in the thread, with its date, and only in their own words", async () => {
  const { optOutInTranscript } = await import("./conversation-ai.js");
  const t = ["[2026-08-18 17:02] US sms: Any fixers coming up?", "[2026-08-18 17:05] THEM sms: Please take me off your list", "[2026-08-18 17:06] US sms: Done."].join("\n");
  assert.deepEqual(optOutInTranscript(t), { at: "2026-08-18", text: "Please take me off your list" });
  assert.equal(optOutInTranscript("[2026-08-18 17:02] US sms: reply STOP to unsubscribe"), null, "our own words are not theirs");
  assert.equal(optOutInTranscript("[2026-08-18 17:05] THEM sms: Stop by the open house Sunday"), null, "a word at the start is not enough in an old thread");
  assert.deepEqual(optOutInTranscript("[2026-08-18 17:05] THEM sms: STOP"), { at: "2026-08-18", text: "STOP" });
  assert.equal(optOutInTranscript("[2026-08-18 17:05] THEM sms: remove me", { enabled: false, keywords: ["remove"] }), null);
});

test("the ai block survives a save: shadow model and end date, and the batch switch", async () => {
  const { normalizeConversationAi, shadowModelFor } = await import("./conversation-ai.js");
  const d = normalizeConversationAi({});
  assert.deepEqual(d.ai, { shadowModel: "claude-sonnet-5", shadowUntil: "2026-09-30", batchMachineDrafts: true });
  const off = normalizeConversationAi({ ai: { shadowModel: "", batchMachineDrafts: false } });
  assert.equal(off.ai.shadowModel, "");
  assert.equal(off.ai.batchMachineDrafts, false);
  assert.equal(normalizeConversationAi({ ai: { shadowModel: "gpt-9" } }).ai.shadowModel, "claude-sonnet-5", "only a listed model");
  assert.equal(normalizeConversationAi({ ai: { shadowUntil: "soon" } }).ai.shadowUntil, "");
  assert.equal(shadowModelFor(d.ai, Date.parse("2026-09-30T23:00:00Z")), "claude-sonnet-5", "the last day counts");
  assert.equal(shadowModelFor(d.ai, Date.parse("2026-10-01T00:00:01Z")), "");
  assert.equal(shadowModelFor(off.ai), "");
});

// 2026-10-04: 1010 Bellevue's "make an offer closer to where they are" read
// as warm; 831 NW 52nd's "second thoughts" kept the push to paper going.
test("an ask for us to come up, and a seller's cold feet, are read as what they are", async () => {
  const { asksUsToComeUp, soundsLikeSecondThoughts } = await import("./conversation-ai.js");
  for (const t of ["unless you want to come closer to where they are", "If you would like to make an offer closer to where they are at, that may get them to move on it.", "Would you be able to do better than that?", "Can you bump it a little?"]) assert.equal(asksUsToComeUp(t), true, t);
  for (const t of ["I think we're getting closer", "That might work", "Sounds good, talk Monday"]) assert.equal(asksUsToComeUp(t), false, t);
  for (const t of ["seller is having second thoughts and may just want to hold tight. Too low a margin.", "They got cold feet", "He's on the fence now"]) assert.equal(soundsLikeSecondThoughts(t), true, t);
  for (const t of ["Seller is good with it", "writing it up tonight", "Sorry, seller says 400 is too low, they pass", "They'll keep it as a rental", "He might just rent it"]) assert.equal(soundsLikeSecondThoughts(t), false, t);
});

// The first no stays open only while we ask for their number. 1638 119th St
// S (2026-10-13): the reply said goodbye, and the offer sat "sent" for good.
test("a reply that asks for the seller's number is told from one that says goodbye", async () => {
  const { asksForTheirNumber } = await import("./conversation-ai.js");
  for (const t of [
    "Understood. Any chance they'd counter?",
    "Got it. What would the seller actually take?",
    "No worries. Is there a number that would work for them?",
    "Fair enough, would they put a number in front of us?",
  ]) assert.equal(asksForTheirNumber(t), true, t);
  for (const t of [
    "Got it, sounds like that one's locked up already. If it falls through keep us in mind. Anything else sitting on your desk, on or off market?",
    "Understood, thanks for the look.",
    "Sorry this one didn't work out. Keep us in mind for the next one?",
    "Counter offers are welcome anytime. Anything else that needs work?",
    "",
  ]) assert.equal(asksForTheirNumber(t), false, t);
});

test("texts the machine starts stop at 5pm Pacific unless the page says otherwise", () => {
  assert.equal(normalizeConversationAi({}).autoSend.machineUntil, "17:00");
  assert.equal(normalizeConversationAi({ autoSend: { machineUntil: "16:30" } }).autoSend.machineUntil, "16:30");
  assert.equal(normalizeConversationAi({ autoSend: { machineUntil: "5pm" } }).autoSend.machineUntil, "17:00", "a bad time falls back");
});

// Days off (2026-11): no machine texts on a day Matt lists.
test("with no days off saved, nothing changes", () => {
  assert.deepEqual(CONVERSATION_AI_DEFAULTS.autoSend.offDays, []);
  assert.deepEqual(normalizeConversationAi({}).autoSend.offDays, []);
  assert.deepEqual(normalizeConversationAi({ autoSend: { offDays: "2026-11-26" } }).autoSend.offDays, [], "a lone string isn't a list");
});

test("the days-off list keeps real dates, once each, in order, and drops the rest", () => {
  const out = normalizeConversationAi({ autoSend: { offDays: ["2026-12-25", " 2026-11-26 ", "2026-11-26", "2026-02-30", "Thanksgivng", "11/27/2026", 20261127, null, "2027-01-01"] } });
  assert.deepEqual(out.autoSend.offDays, ["2026-11-26", "2026-12-25", "2027-01-01"]);
  assert.deepEqual(normalizeConversationAi(out).autoSend.offDays, out.autoSend.offDays, "normalizing twice changes nothing");
  // At most 60: the newest are kept, a past holiday is the one to let go.
  const many = Array.from({ length: 70 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
  const kept = normalizeConversationAi({ autoSend: { offDays: many } }).autoSend.offDays;
  assert.equal(kept.length, 60);
  assert.equal(kept.at(-1), many.at(-1));
});

// reply-agent reads realmCheck.leadWhenConfident === false, but the normaliser
// only kept `enabled`, so switching it off never survived a save.
test("turning off 'lead with our number' survives a save", () => {
  const off = normalizeConversationAi({ parties: { agent: { realmCheck: { enabled: true, leadWhenConfident: false } } } });
  assert.equal(off.parties.agent.realmCheck.leadWhenConfident, false);
  assert.equal(off.parties.agent.realmCheck.enabled, true);
  // Absent means today's behaviour: a confident underwrite leads with the number.
  const on = normalizeConversationAi({ parties: { agent: { realmCheck: { enabled: true } } } });
  assert.equal(on.parties.agent.realmCheck.leadWhenConfident, true);
});

test("the float's new switches default off and survive a save", () => {
  const d = normalizeConversationAi(null).parties.agent.realmCheck;
  assert.equal(d.withMath, false);
  assert.deepEqual(d.range, { enabled: false, pct: 5 });
  assert.equal(d.setupQuestion.enabled, false);
  assert.deepEqual(d.setupQuestion.ask, ["other_offers", "hidden_issues"]);
  const on = normalizeConversationAi({ parties: { agent: { realmCheck: { enabled: true, withMath: true, range: { enabled: true, pct: 40 }, setupQuestion: { enabled: true, ask: ["hidden_issues", "bogus"] } } } } }).parties.agent.realmCheck;
  assert.equal(on.withMath, true);
  assert.deepEqual(on.range, { enabled: true, pct: 15 }, "a range is never wider than 15%");
  assert.deepEqual(on.setupQuestion, { enabled: true, ask: ["hidden_issues"] });
});

test("one setup question per float, never one they've answered", () => {
  const q = setupQuestionFor({ offerId: "o1" });
  assert.ok(SETUP_QUESTIONS[q.key]);
  assert.equal(setupQuestionFor({ offerId: "o1" }).key, q.key, "the same offer always asks the same one");
  const askedAll = new Set(["o1", "o2", "o3", "o4", "o5", "o6", "o7", "o8"].map((id) => setupQuestionFor({ offerId: id }).key));
  assert.ok(askedAll.size > 1, "different houses get different questions");
  assert.equal(setupQuestionFor({ offerId: "o1", dossier: { have: { condition: { value: "rough" } } }, ask: ["hidden_issues", "other_offers"] }).key, "other_offers");
  assert.equal(setupQuestionFor({ offerId: "o1", dossier: { have: { condition: { value: "rough" }, timeline: { value: "asap" } } }, ask: ["hidden_issues", "other_offers"] }), null);
});

// Matt, 2026-10-21: "we keep asking the agents how much rehab it needs" —
// agents push back, "you're the flipper, do the analysis yourself".
test("a float never asks the agent for their read on the work, even from a saved list that names it", () => {
  assert.equal(Object.values(SETUP_QUESTIONS).some((q) => /work it needs|where it sells/.test(q)), false);
  const saved = normalizeConversationAi({ parties: { agent: { realmCheck: { enabled: true, setupQuestion: { enabled: true, ask: ["other_offers", "hidden_issues", "their_read"] } } } } });
  assert.deepEqual(saved.parties.agent.realmCheck.setupQuestion.ask, ["other_offers", "hidden_issues"]);
  for (const id of ["o1", "o2", "o3", "o4", "o5"]) assert.notEqual(setupQuestionFor({ offerId: id, ask: ["their_read", "other_offers"] })?.key, "their_read");
});

// 2026-10-14: the pass on a house we promised a number on ships off.
test("the pass on a house we promised a number on is off until switched on, and the switch survives a save", () => {
  assert.equal(normalizeConversationAi({}).heldTriage.passOnRetire, false);
  assert.equal(normalizeConversationAi({ heldTriage: { passOnRetire: true } }).heldTriage.passOnRetire, true);
  assert.equal(normalizeConversationAi({ heldTriage: { passOnRetire: "yes" } }).heldTriage.passOnRetire, false);
  assert.equal(normalizeConversationAi(normalizeConversationAi({ heldTriage: { passOnRetire: true } })).heldTriage.passOnRetire, true);
});

// 2026-10-15: a counter within this percent of our number is a call, not the hold text.
test("a close counter's percent defaults to 10, stays in 0–30, and survives a save", () => {
  assert.equal(normalizeConversationAi({}).parties.agent.counterHold.callWithinPct, 10);
  assert.equal(normalizeConversationAi({ parties: { agent: { counterHold: { callWithinPct: 0 } } } }).parties.agent.counterHold.callWithinPct, 0);
  assert.equal(normalizeConversationAi({ parties: { agent: { counterHold: { callWithinPct: 80 } } } }).parties.agent.counterHold.callWithinPct, 30);
  const saved = normalizeConversationAi({ parties: { agent: { counterHold: { enabled: true, callWithinPct: 7 } } } });
  assert.equal(normalizeConversationAi(saved).parties.agent.counterHold.callWithinPct, 7);
});

// 2026-10-15: the call ask on an agent's first answer shipped off. Retired
// 2026-11-10 (Matt: whether and when to call is his): a saved `true` from
// before can't bring it back, now or after another save.
test("a saved call-ask switch can't bring the call ask back", () => {
  assert.equal(normalizeConversationAi({}).parties.agent.callAsk.enabled, false);
  const saved = normalizeConversationAi({ parties: { agent: { callAsk: { enabled: true } }, investor: { callAsk: { enabled: true } } } });
  assert.equal(saved.parties.agent.callAsk.enabled, false);
  assert.equal(saved.parties.investor.callAsk.enabled, false);
  assert.equal(normalizeConversationAi({ ...saved, parties: { agent: { callAsk: { enabled: true } } } }).parties.agent.callAsk.enabled, false);
});

// Matt, 2026-11-10: "I think the bot actually booking calls has not been
// helpful." Prod may have the calendar saved on; that saved switch can't
// bring booking back, and the calendar it named is kept as it was.
test("a saved calendar booking switch can't bring booking back", () => {
  const saved = normalizeConversationAi({ booking: { enabled: true, calendarId: "cal-4471", calendarName: "Afternoons", slotsToOffer: 2 } });
  assert.equal(saved.booking.enabled, false);
  assert.equal(saved.booking.calendarId, "cal-4471", "the calendar is kept");
  assert.equal(saved.booking.calendarName, "Afternoons");
  assert.equal(saved.booking.slotsToOffer, 2);
  assert.equal(normalizeConversationAi({ ...saved, booking: { ...saved.booking, enabled: "true" } }).booking.enabled, false);
  assert.equal(normalizeConversationAi({ ...saved, booking: { ...saved.booking, enabled: true } }).booking.enabled, false);
});

// 2026-10-15: in 37 of 58 dropped negotiations we'd promised something
// nobody delivered, often from an "underwriting team" or a "partner".
import { AGENT_PAPER_RULE, AGENT_GOAL_RULE, PROMISE_RULE } from "./conversation-ai.js";
// 2026-11-09 audit: "say when" for a number taught the stall ("should have
// something for you today") on houses nobody had priced. A time only for what
// the app does by itself; never one for a number we don't have.
test("the agent defaults never invent an underwriting team or a partner to check with, and never give a time for a number we don't have", () => {
  const agent = starterConfig({ signer: "Matt Shepherd" }).parties.agent;
  const words = JSON.stringify({ i: agent.instructions, m: agent.mayCommit, rules: starterConfig({ signer: "Matt Shepherd" }).rules,
    ex: starterConfig({ signer: "Matt Shepherd" }).examples.filter((e) => e.party === "agent") }) + AGENT_PAPER_RULE + AGENT_GOAL_RULE;
  assert.doesNotMatch(words, /underwriting team|my partner|your partner|back to you (?:today|this afternoon)|by underwriting/i);
  assert.doesNotMatch(PROMISE_RULE, /say when|I'll text you the number by 3/);
  assert.match(PROMISE_RULE, /a time only for something the app does on its own/);
  assert.match(PROMISE_RULE, /never a time or a day for a number we don't have/);
  assert.match(PROMISE_RULE, /Never invent someone to check with/);
  assert.match(PROMISE_RULE, /never promise a call or name a time to talk/);
  assert.match(PROMISE_RULE, /Call me whenever, or text here\./);
});

// Matt, 2026-11-10: the rules fixed beside the playbook and the starter a
// fresh account gets say "call me whenever" where they used to promise a
// call. A saved playbook is never rewritten; only the shipped words change.
import { promisesACall } from "./call-words.js";
test("no rule or starter text the app ships tells the bot to promise a call or offer a time", () => {
  const starter = starterConfig({ signer: "Matt" });
  const shipped = [AGENT_PAPER_RULE, AGENT_GOAL_RULE, PROMISE_RULE, ...starter.rules,
    starter.parties.agent.instructions, starter.parties.agent.mayCommit, starter.parties.investor.instructions,
    ...starter.examples.map((e) => e.weSay)].join("\n");
  assert.doesNotMatch(shipped, /quick call|give you a (?:quick )?call|call you on that|time slots|hop on|what time works/i);
  for (const e of starter.examples) assert.equal(promisesACall(e.weSay), "", e.weSay);
});

// Price once (2026-10-15): two new agent switches, both off until Matt flips them.
test("the high-stakes range and the listed-house seller number default off and survive a save", () => {
  const d = normalizeConversationAi(null).parties.agent;
  assert.deepEqual(d.realmCheck.highStakes, { enabled: false, overAmount: 500000 });
  assert.deepEqual(d.listedFirst, { enabled: false, minPctOfTheirs: 75 });
  const on = normalizeConversationAi({ parties: { agent: {
    realmCheck: { enabled: true, highStakes: { enabled: true, overAmount: 650000 } }, listedFirst: { enabled: "true", minPctOfTheirs: 80 } } } }).parties.agent;
  assert.deepEqual(on.realmCheck.highStakes, { enabled: true, overAmount: 650000 });
  assert.deepEqual(on.listedFirst, { enabled: true, minPctOfTheirs: 80 });
  assert.equal(normalizeConversationAi({ parties: { agent: { listedFirst: { enabled: true, minPctOfTheirs: 5 } } } }).parties.agent.listedFirst.minPctOfTheirs, 40, "never a floor under 40%");
  const inv = normalizeConversationAi({ parties: { investor: { listedFirst: { enabled: true }, realmCheck: { highStakes: { enabled: true } } } } }).parties.investor;
  assert.equal(inv.listedFirst.enabled, false, "agents only");
  assert.equal(inv.realmCheck.highStakes.enabled, false, "agents only");
});

test("the screen for houses the agent brings (qualifyFirst.brought) is kept on save, off by default, agents only", () => {
  const off = normalizeConversationAi({});
  assert.equal(off.parties.agent.qualifyFirst.brought, false);
  const on = normalizeConversationAi({ parties: { agent: { qualifyFirst: { enabled: true, brought: true } }, investor: { qualifyFirst: { brought: true } } } });
  assert.equal(on.parties.agent.qualifyFirst.brought, true);
  assert.equal(on.parties.agent.qualifyFirst.enabled, true);
  assert.equal(on.parties.investor.qualifyFirst.brought, false);
  // A round trip through the normaliser keeps it (a dropped key is a switch that turns itself off on save).
  assert.equal(normalizeConversationAi(on).parties.agent.qualifyFirst.brought, true);
});

test("sending an agent's couldn't-place reply at once ships off and survives a save", () => {
  assert.equal(normalizeConversationAi({ version: 2 }).autoSend.otherNow, false, "ships off");
  assert.equal(normalizeConversationAi({ version: 2, autoSend: { otherNow: true } }).autoSend.otherNow, true, "kept on save");
  assert.equal(normalizeConversationAi({ version: 2, autoSend: { otherNow: "yes" } }).autoSend.otherNow, false, "only a real true");
});

test("a buyer asking who we are or why we texted reads as not knowing us; a question about the house doesn't", () => {
  for (const t of ["What? Why are you sending this to us?", "who is this", "Who’s this?", "who are you", "How did you get my number?",
    "where did you get my info", "wrong number", "Do I know you?", "I don't know who you are", "never signed up for this",
    "What is this about?", "What?", "why r u texting me"]) {
    assert.equal(doesntKnowUs(t), true, t);
  }
  for (const t of ["What's the ARV based on?", "Who did the rehab number?", "Why are you selling it so low?", "Who is the listing agent?",
    "What is this one zoned?", "what's the lot size", "Is it vacant?", "Who is this deal for, flippers or landlords?", ""]) {
    assert.equal(doesntKnowUs(t), false, t);
  }
});

/* ---------- opt-outs: what counts, read the same way everywhere (2026-11-09) ---------- */

test("please remove me is an opt-out without the model", async () => {
  const { detectOptOut, starterConfig: starter } = await import("./conversation-ai.js");
  const o = starter().optOut;
  for (const t of ["Please remove me from your list", "please stop", "Do not contact me again", "Take me off your mailing list", "opt me out", "I revoke consent to texts", "Revoke"]) {
    assert.equal(detectOptOut(t, o), true, t);
  }
});

test("an agent who says stop by anytime it's vacant gets an answer, not an opt-out", async () => {
  const { detectOptOut, optOutMaybe, optOutInTranscript, starterConfig: starter } = await import("./conversation-ai.js");
  const o = starter().optOut;
  for (const t of ["Stop by anytime, it's vacant and on a lockbox", "Stop by tomorrow", "End of the month works for the seller", "End of month",
    "Remove the carpet and it's fine", "Cancel that, they want 450 now", "Cancel the showing please", "Quit claim deed, estate sale", "Please stop in after 3"]) {
    assert.equal(detectOptOut(t, o), false, t);
    assert.equal(optOutMaybe(t, o), false, t);
    assert.equal(optOutInTranscript(`[2026-11-02 17:05] THEM sms: ${t}`, o), null, t);
  }
});

test("an agent who says stop, not interested is a maybe, held for Matt, not an opt-out", async () => {
  const { detectOptOut, optOutMaybe, optOutInTranscript, starterConfig: starter } = await import("./conversation-ai.js");
  const o = starter().optOut;
  for (const t of ["Stop, not interested", "Stop! That's a great number for my seller, send it over", "End, we're done here for now"]) {
    assert.equal(detectOptOut(t, o), false, t);
    assert.equal(optOutMaybe(t, o), true, t);
  }
  assert.equal(optOutMaybe("STOP", o), false, "an opt-out is not a maybe");
  assert.equal(optOutMaybe("Is it still available?", o), false);
  // An old thread holds a short one as before: three words or fewer.
  assert.deepEqual(optOutInTranscript("[2026-11-02 17:05] THEM sms: Stop, not interested", o), { at: "2026-11-02", text: "Stop, not interested" });
});

test("a reply STOP to opt out footer pasted from a flyer isn't an opt-out", async () => {
  const { detectOptOut, optOutMaybe, starterConfig: starter } = await import("./conversation-ai.js");
  const o = starter().optOut;
  for (const t of ["Open house Saturday 1 to 3 at 41 Lantern Way. Reply STOP to opt out.", "New price on Quarry Rd. Msg and data rates may apply. STOP to end.",
    "Here's the flyer. To unsubscribe, click here.", "Text STOP to 55501 to unsubscribe"]) {
    assert.equal(detectOptOut(t, o), false, t);
    assert.equal(optOutMaybe(t, o), false, t);
  }
  assert.equal(detectOptOut("Reply STOP to opt out. Also please stop texting me", o), true, "their own words after a footer still count");
});

test("STOP on its own is still an opt-out", async () => {
  const { detectOptOut, starterConfig: starter } = await import("./conversation-ai.js");
  const o = starter().optOut;
  for (const t of ["STOP", "stop.", "Stop texting me", "Unsubscribe", "END", "quit it", "Wrong number", "this is the wrong number", "STOPALL"]) {
    assert.equal(detectOptOut(t, o), true, t);
  }
  assert.equal(detectOptOut("STOP", { ...o, enabled: false }), false);
});

test("an agent's listing email with an unsubscribe footer isn't an opt-out", async () => {
  const { detectOptOut, optOutMaybe, optOutInTranscript, starterConfig: starter } = await import("./conversation-ai.js");
  const o = starter().optOut;
  for (const t of [
    "Just listed: 12 Wicket Ln, 3 bd 2 ba, open Sunday 1 to 3.\nYou are receiving this email because you signed up on our site.\nUnsubscribe | Update preferences",
    "Price improvement on 9 Quarry Rd. If you no longer wish to receive these emails, unsubscribe here.",
    "View this email in your browser. Coming soon on Fennel Ct. Unsubscribe",
    "Back on market, 41 Lantern Way. Click here to unsubscribe.",
    "New listing alert. Reply REMOVE to stop getting these.",
  ]) {
    assert.equal(detectOptOut(t, o), false, t);
    assert.equal(optOutMaybe(t, o), false, t);
  }
  assert.equal(optOutInTranscript("[2026-11-02 17:05] THEM email: Coming soon on Fennel Ct. Manage your email preferences. Unsubscribe", o), null);
  assert.equal(detectOptOut("Please unsubscribe me from everything", o), true, "their own words still count");
  assert.equal(detectOptOut("Unsubscribe", o), true);
});

test("an agent who says don't call, just text me is asking for texts, not opting out", async () => {
  const { detectOptOut, starterConfig: starter } = await import("./conversation-ai.js");
  const o = starter().optOut;
  for (const t of ["Don't call, just text me", "Text me, don't call", "Please don't call me, text me only", "Don't email me, text", "Can you stop sending the photos one at a time"]) {
    assert.equal(detectOptOut(t, o), false, t);
  }
  for (const t of ["Don't call or text me", "Do not call me", "don't text, call me", "Stop sending me these", "Please do not email me again"]) {
    assert.equal(detectOptOut(t, o), true, t);
  }
});

test("an agent's note about the tenants, a time to call, a house off the list or a contract term isn't an opt-out", async () => {
  // Each of these read as a silent opt-out for good, every channel, once the
  // reader was widened; none is them asking us to stop.
  const { detectOptOut, optOutMaybe, optOutInTranscript, starterConfig: starter } = await import("./conversation-ai.js");
  const o = starter().optOut;
  for (const t of [
    "Tenant occupied, 24 hour notice. Do not contact the tenants directly",
    "Do not contact tenants, go through me",
    "Please don't call the seller, I'll get you an answer",
    "Don't email the listing office, text me instead",
    "Don't call me before 10, I'm at a showing",
    "That one sold, take 12 Wicket Ln off the list",
    "Take the house off the list, it went pending",
    "Can you please stop sending the photos one at a time",
    "I'm going to revoke my offer on the other one",
    "Seller may opt out of the inspection contingency",
  ]) {
    assert.equal(detectOptOut(t, o), false, t);
    assert.equal(optOutMaybe(t, o), false, t);
    assert.equal(optOutInTranscript(`[2026-11-02 17:05] THEM sms: ${t}`, o), null, t);
  }
  // Said about us, each one still counts.
  for (const t of ["Do not contact me again", "Don't call me, don't text me", "Please get me off the list", "Take my number off your list",
    "I revoke my consent to these texts", "please stop texting this number", "Opt me out", "Do not contact me or my tenants", "Do not text the tenants"]) {
    assert.equal(detectOptOut(t, o), true, t);
  }
});

// The 2026-11-09 audit: a seller at our number quoting our terms back was
// read as a plain reply. Made-up numbers and words.
import { quotesOurTerms, theirYesIn, asksForPaper } from "./conversation-ai.js";

test("our terms quoted back at our number, however they write the number", () => {
  const ours = { cashAmount: 683750 };
  for (const t of ["683,750 cash, 10 day inspection", "$683,750 and/or assigns", "683.75k with 5k EMD", "684k, close in 21 days", "Buyer name for the 683750 one?"]) {
    assert.equal(quotesOurTerms(t, ours), true, t);
  }
  assert.equal(quotesOurTerms("Seller wants 720k with a 10 day inspection", ours), false, "their number, not ours");
  assert.equal(quotesOurTerms("683,750 works, let me check with the seller", ours), false, "our number, no terms");
  assert.equal(quotesOurTerms("Seller won't do 683,750 even with a short inspection", ours), false, "a no");
  assert.equal(quotesOurTerms("683,750 cash, 10 day inspection", null), false, "nothing of ours to match");
  assert.equal(theirYesIn("Let me know what you want me to write up", [ours]), "writing_up");
  assert.equal(theirYesIn("I'll present it to the seller tonight", [ours]), "");
  assert.equal(asksForPaper("Can you send proof of funds and the LLC name?"), true);
  assert.equal(asksForPaper("Send me a copy of your ID"), true);
  assert.equal(asksForPaper("I'd love to see it Tuesday"), false);
});

test("an ask for the paper is an ask: the house's inspection report, a brokerage LLC or an MLS ID isn't one", () => {
  for (const t of ["What earnest amount and how many inspection days?", "What LLC name goes on it?", "Send it signed and I'll take it from there",
    "I need a buyer agency form before I write anything", "Who should the contract be made out to?", "Need your ID and the POF"]) {
    assert.equal(asksForPaper(t), true, t);
  }
  for (const t of ["Pre-inspection report is attached, roof is about 12 years old.", "Updates were made to the kitchen in 2019.",
    "MLS ID 4417203 if you want the photos", "Thanks! Northbay Realty Group LLC", "I'll send the inspection report over tonight",
    "The house will need an inspection before anyone lends on it"]) {
    assert.equal(asksForPaper(t), false, t);
  }
  // A counter at their own number isn't our terms quoted back.
  const ours = { cashAmount: 683750 };
  assert.equal(theirYesIn("Got your 683,750. Seller would do 720,000 with a 10 day inspection", [ours], { counter: 720000 }), "");
  assert.equal(theirYesIn("683,750 cash, 10 day inspection, and/or assigns", [ours], { counter: 683750 }), "quotes_terms");
  assert.equal(theirYesIn("683,750 cash, 10 day inspection, and/or assigns", [ours]), "quotes_terms");
});

// 2026-11-09: the bot promised a 10 to 14 day close "with cash" against our 10 to 21 day hard
// money terms (10-27). "With cash" beside a close window is the same all-cash claim, and so is a
// close faster than the write-up terms' soonest (writeUp.closeDaysMin), which only a cash buyer makes.
import { claimsAllCash as claimsCash } from "./conversation-ai.js";
test("a reply that says we close in 10 to 14 days with cash is caught", () => {
  for (const m of ["We can close in 10 to 14 days with cash", "We buy with cash, 10-14 day closes", "With cash we can do a 10 to 14 day close",
    "We can close in 7 days", "we could close within a week if that helps", "I can do a 5 day close on it"]) {
    assert.ok(claimsCash(m), m);
  }
  for (const m of ["Funded with a hard money loan, we close in roughly 10 to 21 days from acceptance", "We can close in 10 days",
    "We buy houses as-is for cash and close fast.", "Can the seller close in 7 days?", "They want to close in 5 days, is that firm?",
    "My buyers come with cash and want to see it Tuesday", "10 to 14 day inspection, then we close"]) {
    assert.equal(claimsCash(m), null, m);
  }
  // The soonest close is Matt's setting: at 7, a 7 day close is ours to promise.
  assert.equal(claimsCash("We can close in 7 days", { closeDaysMin: 7 }), null);
  assert.ok(claimsCash("We can close in 5 days", { closeDaysMin: 7 }));
});


// The 2026-11-09 audit: 50 threads got a buy box made up on the spot.
test("the buy box is said one fixed way, in the counties we work and nowhere else", async () => {
  const { buyBoxRule, buyBoxMarkets, BUY_BOX_RULE } = await import("./conversation-ai.js");
  assert.match(BUY_BOX_RULE, /^WHAT WE BUY: single-family houses that need work, under about a million\. The work has to be real/);
  assert.doesNotMatch(BUY_BOX_RULE, /, in /, "no counties set: no area named");
  assert.match(BUY_BOX_RULE, /mobile homes, short sales, bank-owned, wholesaler deals and condos/);
  assert.doesNotMatch(BUY_BOX_RULE, /\bMatt\b/, "the bot is Matt; no rule names him");
  assert.equal(buyBoxMarkets({ outreachAutopilot: { counties: [{ county: "Pierce", state: "WA" }, "Pierce, WA", "Kitsap County"] } }), "Pierce and Kitsap counties in Washington");
  assert.equal(buyBoxMarkets({ outreachAutopilot: { counties: ["King, WA"], markets: { "Deschutes, OR": {}, "Crook, OR": {} } } }),
    "King County in Washington and around Bend (Deschutes and Crook counties) in Oregon");
  assert.equal(buyBoxMarkets({ outreachAutopilot: { counties: "Snohomish, WA\nNowhere, ZZZ" } }), "Snohomish County in Washington");
  assert.equal(buyBoxMarkets({}), "");
  assert.match(buyBoxRule({ outreachAutopilot: { counties: ["King, WA"] } }), /never name an area that isn't on that list/);
  // Multi-family ticked on the focus: the buy box says it too, never less than the focus rule.
  assert.match(buyBoxRule({ focusKinds: ["sfr", "multi_family"] }), /^WHAT WE BUY: single-family houses and small multi-family \(2-4 units\) that need work/);
  assert.equal(buyBoxRule({ focusKinds: ["sfr"] }), BUY_BOX_RULE);
});

test("machine texts a day: off by default, kept on save, clamped to a day's worth", () => {
  assert.equal(normalizeConversationAi({}).autoSend.machineDailyMax, 0);
  assert.equal(normalizeConversationAi({ autoSend: { machineDailyMax: 150 } }).autoSend.machineDailyMax, 150);
  assert.equal(normalizeConversationAi({ autoSend: { machineDailyMax: 99999 } }).autoSend.machineDailyMax, 5000);
  assert.equal(normalizeConversationAi({ autoSend: { machineDailyMax: -4 } }).autoSend.machineDailyMax, 0);
});

// The replay (2026-12-10): with the fixed rules reaching the model, the bot
// offered "we'd love to have you represent us, so you'd earn the buyer side
// too" in 9 takes where the agent hadn't asked: a buy-box answer, a backup
// offer, a seller's asking price, a house and lot they brought, and three
// times to an agent whose seller's price assumed no buyer-side commission.
// The old rule told it to, "when it fits — your reply to their first answer,
// a check-in, a house they bring us". Representing us is the write-up step.
test("the bot never offers the buyer side before the agent has agreed to our number", async () => {
  const { AGENT_GOAL_RULE: goal, AGENT_PAPER_RULE: paper, BUY_BOX_RULE: box, buyBoxRule } = await import("./conversation-ai.js");
  const rules = goal + paper + box;
  assert.doesNotMatch(rules, /when it fits/i);
  assert.doesNotMatch(rules, /your reply to their first answer, a check-in, a house they bring us/);
  assert.match(goal, /REPRESENTING US IS THE WRITE-UP STEP/);
  assert.match(goal, /only once the agent has agreed to our number on a house the offer book doesn't mark NOT APPROVED, or asks how we'd go ahead/);
  assert.match(goal, /Never before that step: not in a reply to their first answer, a check-in, an answer about what we buy, a house they bring us, a price or a counter they give, a backup offer, or a status reply\./);
  assert.match(goal, /never when the thread says the seller won't pay a buyer-side commission \(or their price assumes none\), or the agent says they can't or won't represent us/i);
  assert.match(goal, /we don't have an agent on this one, so there's no buyer-side commission/);
  // Step 5 is still there, and still asks them to write it up and represent us.
  assert.match(goal, /\(5\) once the agent has agreed to our number on an approved house, or asks how we'd go ahead, get the AGENT to write it up — ask them to represent us and put it on NWMLS forms for us to sign\./);
  assert.match(paper, /When they say the number works, ask for a formal offer/);
  // The buy box answers what we buy, and nothing else.
  assert.match(box, /An answer about what we buy never asks them to represent us or offers the buyer side\./);
  assert.match(buyBoxRule({ outreachAutopilot: { counties: ["King, WA"] } }), /never asks them to represent us or offers the buyer side\./);
});

// The replay (2026-12-10, st04): a seller's counter sat unanswered, and the
// reply to "let me know if you're still interested" said "I'm confirming the
// number on our side today and will come right back".
test("the promise rule says an open counter gets no time either", async () => {
  const { PROMISE_RULE: rule } = await import("./conversation-ai.js");
  assert.match(rule, /An open counter of theirs, a number or terms we haven't answered, is a number we don't have: never say you'll confirm, answer or come back on it today, or by any time; say you have it, and set needsHuman\./);
});

// 2026-12-10 (audit L1): the nightly "what happened next" read is new
// automation, so it ships off, and a Save must not drop it once it is on.
test("the nightly read of what happened after each reply ships off and survives a save once switched on", () => {
  assert.deepEqual(normalizeConversationAi(null).outcomes, { enabled: false });
  const on = normalizeConversationAi({ outcomes: { enabled: true } });
  assert.deepEqual(on.outcomes, { enabled: true });
  assert.deepEqual(normalizeConversationAi(on).outcomes, { enabled: true });
  assert.deepEqual(normalizeConversationAi({ outcomes: { enabled: "yes" } }).outcomes, { enabled: false }, "only a real true turns it on");
});
