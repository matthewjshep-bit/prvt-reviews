// bot-save.test.jsx — Bot replies saves its whole form as one blob. A tab left
// open used to write its old copy back over what was set since, the on/off
// switch and what may send itself included (2026-12-16).
import { test, expect } from "vitest";
import { normalizeConversationAi } from "@shared/conversation-ai.js";
import { botToSave, dailyLimitWords } from "../ConversationAi.jsx";

const loaded = normalizeConversationAi({ enabled: true, dailyCap: 80, persona: { name: "Pat" }, autoSend: { machineDailyMax: 200 },
  parties: { agent: { autoSend: { enabled: true, intents: ["question", "outreach_open"] } } } });

test("a bot page left open can't turn the bot back on, or a reply that was stopped from sending itself", () => {
  const stored = normalizeConversationAi({ ...loaded, enabled: false, autoSend: { ...loaded.autoSend, machineDailyMax: 50 },
    parties: { ...loaded.parties, agent: { ...loaded.parties.agent, autoSend: { enabled: true, intents: ["question"] } } } });
  const sent = botToSave({ loaded, form: { ...loaded, rules: ["Never say who the end buyer is."] }, stored });
  expect(sent).toEqual({ ...stored, rules: ["Never say who the end buyer is."] });
  expect(sent.enabled).toBe(false);
  expect(sent.autoSend.machineDailyMax).toBe(50);
  expect(sent.parties.agent.autoSend.intents).toEqual(["question"]);
});

test("a save with nothing edited sends back exactly what is stored", () => {
  expect(botToSave({ loaded, form: loaded, stored: loaded })).toEqual(loaded);
});

test("the status bar says how many automatic texts may leave in a day, or that nothing limits them", () => {
  expect(dailyLimitWords(loaded)).toBe("At most 200 automatic texts a day");
  expect(dailyLimitWords(normalizeConversationAi({ autoSend: { machineDailyMax: 0 } }))).toBe("No daily limit on automatic texts");
});
