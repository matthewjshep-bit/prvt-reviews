// ghl-dial.js — Call on Today rings you through GHL.
//
// Matt, 2026-09-28: "Call in GHL" opened the contact in GoHighLevel, where he
// had to find the dialer and press it again. GHL has no API that places a
// call, but a workflow's Call action does: it rings the user first and, once
// answered, connects them to the contact from the GHL number, recorded. So
// the button puts the contact in that workflow (settings.conversationAi
// .dialer.workflowId). Out first, then in: GHL won't enter a contact who is
// already in the workflow, and a second call to the same person is normal.
//
// A person pressed the button, so this isn't automation, but it does ring a
// real agent: like a hand-typed text it only goes out when CARD_SENDS_ENABLED.
// The number and the name are never logged.

import { addContactToWorkflow, removeContactFromWorkflow } from "./ghl.js";

const err = (http, message) => Object.assign(new Error(message), { http });

/**
 * dialThroughGhl({ client, locationId, contactId, dialer, live, deps })
 *   → { ok, live, workflowName }
 * deps.enroll / deps.leave replace the GHL calls in tests.
 */
export async function dialThroughGhl({ client, contactId, dialer = null, live = false, deps = {} }) {
  if (!contactId) throw err(400, "contact id required");
  const workflowId = String(dialer?.workflowId || "").trim();
  if (!workflowId) throw err(409, "Pick the click-to-call workflow in Conversation AI → Calls first");
  const workflowName = dialer?.workflowName || "";
  if (!live) return { ok: true, live: false, workflowName };
  const leave = deps.leave || ((id) => removeContactFromWorkflow(client, id, workflowId));
  const enroll = deps.enroll || ((id) => addContactToWorkflow(client, id, workflowId));
  // Not being in it yet is the usual case; GHL answers that with an error.
  await Promise.resolve(leave(contactId)).catch(() => {});
  await enroll(contactId);
  return { ok: true, live: true, workflowName };
}
