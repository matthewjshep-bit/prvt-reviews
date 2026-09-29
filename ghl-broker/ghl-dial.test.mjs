import test from "node:test";
import assert from "node:assert/strict";
import { dialThroughGhl } from "./ghl-dial.js";

const dialer = { workflowId: "wf-call", workflowName: "Click to call" };

// 2026-09-28: Call opened GHL and made Matt press the dialer again there.
test("Call rings you through GHL by putting them in the click-to-call workflow", async () => {
  const seen = [];
  const r = await dialThroughGhl({ contactId: "c1", dialer, live: true,
    deps: { leave: async (id) => { seen.push(["leave", id]); throw new Error("not in workflow"); }, enroll: async (id) => seen.push(["enroll", id]) } });
  assert.deepEqual(r, { ok: true, live: true, workflowName: "Click to call" });
  assert.deepEqual(seen, [["leave", "c1"], ["enroll", "c1"]], "out first, so a second call to the same person still rings");
});

test("with sends off nothing rings", async () => {
  let called = false;
  const r = await dialThroughGhl({ contactId: "c1", dialer, live: false, deps: { leave: () => { called = true; }, enroll: () => { called = true; } } });
  assert.equal(r.live, false);
  assert.equal(called, false);
});

test("with no workflow picked it says where to pick one", async () => {
  await assert.rejects(dialThroughGhl({ contactId: "c1", dialer: { workflowId: "" }, live: true }), (e) => e.http === 409 && /Conversation AI/.test(e.message));
});

test("a failed enroll is an error, not a silent success", async () => {
  await assert.rejects(dialThroughGhl({ contactId: "c1", dialer, live: true, deps: { leave: async () => {}, enroll: async () => { throw new Error("GHL 422"); } } }), /422/);
});

test("the picked workflow survives a settings save", async () => {
  const { normalizeConversationAi } = await import("./shared/conversation-ai.js");
  assert.deepEqual(normalizeConversationAi({ dialer: dialer }).dialer, dialer);
  assert.deepEqual(normalizeConversationAi({}).dialer, { workflowId: "", workflowName: "" });
});
