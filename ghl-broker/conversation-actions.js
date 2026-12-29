// conversation-actions.js — what an intent triggers, in GHL or here.
//
// The operator wires "when an investor says they're interested, tag them and
// drop them into my follow-up workflow" on the Conversation AI page. This
// runs it. Two modes per rule: "auto" fires as soon as the intent is read
// with high confidence; "ask" shows the action on the draft row and a person
// applies it. A dataroom invite is ask-only whatever the row says.
//
// Every executor records its outcome on the action and never throws: a tag
// that fails to apply must not lose the draft, and the row shows what did and
// didn't happen.

import { ASK_ONLY_ACTIONS, substituteTokens } from "./shared/conversation-ai.js";
import {
  addContactTags, removeContactTags, addContactToWorkflow, removeContactFromWorkflow, findOrCreateCustomFieldByKey, updateContact,
} from "./ghl.js";
import { fmtMoney } from "./shared/offer-calc.js";
import { parseUsAddress } from "./shared/us-address.js";
import { recordEvent, learnFacts } from "./contact-record.js";
import { recordOptOut } from "./opt-out.js";
import { ALREADY_LISTED } from "./auto-underwrite.js";
import { FACT_KEYS } from "./shared/contact-record.js";

let seq = 0;
const newActionId = () => `a-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/**
 * planActions({ party, intent, confidence, playbook }) → { auto, suggested }
 *
 * Pure. Each returned action is { id, type, mode, status: "pending", ...params }.
 * A rule in auto mode still waits for a person when the model was not sure:
 * a wrongly-tagged contact starts a GHL workflow that texts people.
 */
const RANK = { low: 0, medium: 1, high: 2 };

export function planActions({ party, intent, confidence = "low", playbook = {}, minConfidence = "high" }) {
  const rule = playbook?.intentRules?.[intent];
  if (!rule || !Array.isArray(rule.actions) || !rule.actions.length) return { auto: [], suggested: [] };
  const auto = [];
  const suggested = [];
  // The same bar the reply uses to send itself: if the page says a medium
  // read may go, the tier move and the underwrite go with it. A reply that
  // sends while its actions sit as suggestions is the worst of both.
  const sure = (RANK[confidence] ?? 0) >= (RANK[minConfidence] ?? 2);
  for (const a of rule.actions) {
    const askOnly = ASK_ONLY_ACTIONS.has(a.type);
    // The rule's mode is a ceiling: an action can ask inside an auto rule
    // (send_offer ships that way) but can never run inside an ask rule.
    const mode = askOnly || a.mode === "ask" ? "ask" : rule.mode === "auto" ? "auto" : "ask";
    const action = { ...a, id: newActionId(), mode, status: "pending", party };
    if (mode === "auto" && sure) auto.push(action);
    else suggested.push(action);
  }
  return { auto, suggested };
}

// A tag or a field an intent rule sets is on the timeline too, with the
// draft that caused it as the source. Best-effort, after the GHL write.
const tagEvents = ({ store, locationId, contactId, draft, type, tags }) =>
  Promise.all((tags || []).map((tag) => recordEvent({
    store, locationId, contactId, party: draft?.party || null, type, source: "conversation", ref: draft?.id || null, data: { tag },
  })));

// Which GHL drip the app put someone in, on their timeline (2026-09-29). GHL
// has no API to read a contact's workflows, so this is how the agent pulse
// knows a workflow may be texting them (shared/agent-pulse.js agentOwner).
async function noteWorkflowMove({ store, locationId, contactId, action, type }) {
  if (!store || !locationId || !contactId || !action?.workflowId) return;
  const day = new Date().toISOString().slice(0, 10);
  await recordEvent({
    store, locationId, contactId, type, source: "conversation", ref: String(action.workflowId),
    dedupeKey: `${type}:${contactId}:${action.workflowId}:${day}`,
    data: { workflowId: String(action.workflowId), workflowName: String(action.workflowName || "").slice(0, 80) },
  }).catch(() => {});
}

// A street line with a house number on it: "3 Horizon Hill Ln", "N 1234
// Division St", "Lot 27, 1510 Maple Ln" — not "Finn Hill" or "62nd St NW",
// where the only number is the street's own.
export function hasHouseNumber(address = "") {
  const a = String(address || "");
  if (parseUsAddress(a).houseNo) return true;
  return /\b\d+[a-z]?\b/i.test(a.split(",").slice(0, 2).join(" ").replace(/\b\d+(?:st|nd|rd|th)\b/gi, ""));
}

const EXECUTORS = {
  async add_tags({ client, contactId, action, store, locationId, draft, deps }) {
    await addContactTags(client, contactId, action.tags);
    await tagEvents({ store, locationId, contactId, draft, type: "tag_added", tags: action.tags });
    // A tier moved: the GHL pipeline mirror hears about it now, not at the
    // next quarter hour. Best effort.
    if (typeof deps?.onTagsChanged === "function") await deps.onTagsChanged({ contactId, tags: action.tags, party: draft?.party || null, change: "added" }).catch(() => {});
    return `tagged ${action.tags.join(", ")}`;
  },
  async remove_tags({ client, contactId, action, store, locationId, draft, deps }) {
    await removeContactTags(client, contactId, action.tags);
    await tagEvents({ store, locationId, contactId, draft, type: "tag_removed", tags: action.tags });
    if (typeof deps?.onTagsChanged === "function") await deps.onTagsChanged({ contactId, tags: action.tags, party: draft?.party || null, change: "removed" }).catch(() => {});
    return `removed ${action.tags.join(", ")}`;
  },
  async set_field({ client, locationId, contactId, action, draft, store }) {
    const value = substituteTokens(action.value, draft).trim();
    // A template whose tokens all came up empty ({{propertyAddress}} on a
    // message that named no property) must not blank a field that had a
    // value — the Subject Property field aims the underwriter.
    if (!value && /\{\{/.test(action.value || "")) return `${action.key}: nothing to write`;
    const id = await findOrCreateCustomFieldByKey(client, locationId, action.key, action.key, "TEXT");
    if (!id) throw new Error(`could not find or create the field ${action.key}`);
    await updateContact(client, contactId, { customFields: [{ id, value }] });
    if (FACT_KEYS[action.key]) {
      await learnFacts({ store, locationId, contactId, party: draft?.party || null,
        facts: [{ key: action.key, value, source: "conversation", ref: draft?.id || null }] });
    }
    return `${action.key} = ${value.slice(0, 80)}`;
  },
  async add_to_workflow({ client, locationId, contactId, action, store, deps }) {
    // A drip the agent check-in replaces (the TIER 2/3 check-ins, while the
    // check-in is on — shared/agent-pulse.js tierDrips): the tier tag still
    // goes on and the stage still follows it, but nobody is put in the drip.
    if ((deps?.replacedWorkflowIds || []).includes(String(action.workflowId))) {
      return `kept out of ${action.workflowName || action.workflowId}: the agent check-in keeps in touch with them now`;
    }
    await addContactToWorkflow(client, contactId, action.workflowId);
    await noteWorkflowMove({ store, locationId, contactId, action, type: "workflow_enrolled" });
    return `added to ${action.workflowName || action.workflowId}`;
  },
  // Leaving a workflow they were never in is a 4xx from GHL and not a
  // failure of ours — a tier move must not read as broken because the drip
  // had already finished.
  async remove_from_workflow({ client, locationId, contactId, action, store }) {
    try {
      await removeContactFromWorkflow(client, contactId, action.workflowId);
      await noteWorkflowMove({ store, locationId, contactId, action, type: "workflow_left" });
      return `removed from ${action.workflowName || action.workflowId}`;
    } catch (e) {
      if (e?.status && e.status >= 400 && e.status < 500) {
        await noteWorkflowMove({ store, locationId, contactId, action, type: "workflow_left" });
        return `not in ${action.workflowName || action.workflowId}`;
      }
      throw e;
    }
  },
  async mark_offer_countered({ deps, contactId, draft }) {
    if (typeof deps?.setOfferStatus !== "function") throw new Error("offer status is not wired on this broker");
    const note = draft?.counterAmount ? `countered at ${fmtMoney(draft.counterAmount)}` : String(draft?.summary || "").slice(0, 200);
    // The number the model read goes through as a NUMBER. It used to survive
    // only inside that sentence, which meant "what is the spread between our
    // offers and their counters" could not be answered without regexing notes.
    const r = await deps.setOfferStatus({
      contactId, addressHint: draft?.propertyAddress || "", status: "countered", note,
      amount: draft?.counterAmount || 0,
    });
    if (!r?.ok) return r?.reason || "no open offer to mark";
    return r.unchanged ? `offer on ${r.address} was already countered` : `offer on ${r.address} marked countered`;
  },
  async mark_offer_passed({ deps, contactId, draft }) {
    if (typeof deps?.setOfferStatus !== "function") throw new Error("offer status is not wired on this broker");
    const r = await deps.setOfferStatus({ contactId, addressHint: draft?.propertyAddress || "", status: "passed", note: String(draft?.summary || "").slice(0, 200) });
    if (!r?.ok) return r?.reason || "no open offer to mark";
    return r.unchanged ? `offer on ${r.address} was already passed` : `offer on ${r.address} marked passed`;
  },
  // The agent said the house sold or came off the market (reply-agent.js,
  // houseGone). Nobody passed: it is no longer available, and whatever the
  // machine had queued about it is stopped. Injected only, never on a rule.
  async mark_offer_unavailable({ deps, contactId, draft }) {
    if (typeof deps?.setOfferStatus !== "function") throw new Error("offer status is not wired on this broker");
    const r = await deps.setOfferStatus({ contactId, addressHint: draft?.propertyAddress || "", status: "unavailable", note: String(draft?.summary || "").slice(0, 200) });
    if (!r?.ok) return r?.reason || "no offer to mark";
    if (r.unchanged) return `${r.address} was already marked no longer available`;
    return `${r.address} marked no longer available${r.stopped ? ` — ${r.stopped} queued text${r.stopped === 1 ? "" : "s"} about it stopped` : ""}`;
  },
  // Opt out (2026-11-09): your word that a held text was an opt-out. The
  // `unsubscribed` record every machine text and email reads (opt-out.js),
  // and the opt-out tags the row carries. Injected only, never on a rule, and
  // always an ask: a person presses it.
  async mark_opted_out({ client, locationId, contactId, action, store, draft }) {
    const tags = (action.tags || []).map((t) => String(t || "").trim()).filter(Boolean);
    if (tags.length) {
      await addContactTags(client, contactId, tags);
      await tagEvents({ store, locationId, contactId, draft, type: "tag_added", tags });
    }
    await recordOptOut({ store, locationId, contactId, party: draft?.party || null, via: action.via || "you", channel: draft?.channel, confidence: draft?.confidence || null });
    return `opted out${tags.length ? `, tagged ${tags.join(", ")}` : ""}: no machine text or email goes to them again`;
  },
  // Our reply passed on the house (reply-agent.js, ourReplyPasses): a number
  // we priced on it and never sent closes as we_passed. Never an offer that
  // went out. Injected only, never on a rule.
  async retire_unsent_offer({ deps, contactId, draft }) {
    if (typeof deps?.retireUnsentOffers !== "function") throw new Error("closing unsent offers is not wired on this broker");
    const r = await deps.retireUnsentOffers({ contactId, addressHint: draft?.propertyAddress || "", note: String(draft?.summary || "").slice(0, 200) });
    if (!r?.ok) return r?.reason || "no unsent offer on that house";
    return `${r.retired} unsent offer${r.retired === 1 ? "" : "s"} on ${r.address} closed — we passed`;
  },
  async mark_offer_realm_yes({ deps, contactId, draft, action }) {
    if (typeof deps?.setOfferRealm !== "function") throw new Error("offer realm is not wired on this broker");
    const r = await deps.setOfferRealm({ contactId, addressHint: draft?.propertyAddress || "", answer: "yes", note: String(draft?.summary || "").slice(0, 200),
      ...(action?.mode === "auto" && !deps?.byPerson ? {} : { byPerson: true }) });
    if (!r?.ok) return r?.reason || "no open offer to note";
    return `${r.address}: in the realm — send the formal offer`;
  },
  // "The seller accepted": a yes to our number, recorded as the agreed price
  // (routes/offers.js markOfferAgreed). Injected by the reply agent after its
  // own check (shared/auto-accept.js acceptanceAtOurNumber), never on a rule.
  async mark_offer_agreed({ deps, contactId, draft, action }) {
    if (typeof deps?.markOfferAgreed !== "function") throw new Error("agreed prices are not wired on this broker");
    const r = await deps.markOfferAgreed({ contactId, offerId: action?.offerId, draftId: draft?.id || null, note: String(draft?.summary || "").slice(0, 200),
      ...(action?.mode === "auto" && !deps?.byPerson ? {} : { byPerson: true }) });
    if (!r?.ok) return r?.reason || "no offer to note";
    if (r.unchanged) return `${r.address}: already agreed at ${fmtMoney(r.amount)}`;
    return `${r.address}: the seller accepted ${fmtMoney(r.amount)}${r.revived ? " (brought back from their pass)" : ""} — pushing it to paper`;
  },
  // The first no on a live offer: remembered on the offer, so the second
  // one closes it. Injected by the reply agent, never wired on a rule.
  async note_first_decline({ deps, draft, action }) {
    if (typeof deps?.noteFirstDecline !== "function") throw new Error("first-decline notes are not wired on this broker");
    const r = await deps.noteFirstDecline({ offerId: action?.offerId, draftId: draft?.id || null, note: String(draft?.summary || "").slice(0, 200) });
    if (!r?.ok) return r?.reason || "no offer to note";
    return `first no on ${r.address} — asked for their number; a second no closes it`;
  },
  // A pass is only half the value; the reason is the other half. It goes on
  // the deal (so the next blast is priced or aimed differently) and on the
  // buyer (so we stop sending them the same thing).
  async mark_investor_passed({ deps, contactId, draft }) {
    if (typeof deps?.setInvestorStatus !== "function") throw new Error("investor status is not wired on this broker");
    const r = await deps.setInvestorStatus({
      contactId, addressHint: draft?.propertyAddress || "", status: "passed", reason: draft?.passReason || null, said: draft?.inbound || "",
    });
    if (!r?.ok) return r?.reason || "no deal to mark";
    return `passed on ${r.address}${r.reasonLabel ? ` — ${r.reasonLabel}` : ""}${r.warning ? ` (${r.warning})` : ""}`;
  },
  // Short of a pass: they pushed on price or told us why it doesn't work,
  // but they're still on the deal. Files the feedback and leaves them be.
  async record_deal_feedback({ deps, contactId, draft }) {
    if (typeof deps?.recordDealFeedback !== "function") throw new Error("deal feedback is not wired on this broker");
    if (!draft?.passReason) return "nothing they said reads as a reason";
    const r = await deps.recordDealFeedback({
      contactId, addressHint: draft?.propertyAddress || "", reason: draft.passReason, said: draft?.inbound || "",
    });
    if (!r?.ok) return r?.reason || "no deal to file it against";
    return `filed on ${r.address} — ${r.reasonLabel}`;
  },
  async mark_investor_committed({ deps, contactId, draft }) {
    if (typeof deps?.setInvestorStatus !== "function") throw new Error("investor status is not wired on this broker");
    const r = await deps.setInvestorStatus({ contactId, addressHint: draft?.propertyAddress || "", status: "committed", said: draft?.inbound || "" });
    if (!r?.ok) throw new Error(r?.reason || "no deal to mark");
    return `committed buyer on ${r.address}`;
  },
  async link_deal_evaluating({ deps, contactId, draft }) {
    if (typeof deps?.linkDealInterest !== "function") throw new Error("deal linking is not wired on this broker");
    const r = await deps.linkDealInterest({ contactId, addressHint: draft?.propertyAddress || "", said: draft?.inbound || "" });
    if (!r?.linked) throw new Error(r?.reason || "no deal to link");
    return r.unchanged ? `already ${r.status} on ${r.address}` : `evaluating ${r.address}`;
  },
  async start_underwrite({ deps, contactId, draft, action }) {
    if (typeof deps?.startUnderwrite !== "function") throw new Error("auto-underwrite is not wired on this broker");
    // A new property with no address is a house we don't know yet. Without
    // this the underwriter fell back to the contact's Subject Property. For
    // Alexandria Goforth (2026-09-15) that was the turnkey listing she had just
    // declined, and a 375k float on it replaced the reply asking for the
    // Spanaway address. Wait for the address; the address chase asks for it.
    // A second house named in the same text carries its own address and ask
    // on the action (reply-agent.js, 2026-10-13); the draft's are the first.
    const address = String(action?.address || draft?.propertyAddress || "").trim();
    if (draft?.intent === "new_property" && !address && !action?.replaceOfferId) {
      return "waiting for the address: a new property with no address isn't underwritten";
    }
    // "Horizon Hill", "Finn Hill", "62nd St NW" (2026-10-16): a neighbourhood
    // or a street with no house number can't be placed, and 27 of 337 runs in
    // the review were spent trying. The address chase asks for it.
    if (address && !hasHouseNumber(address) && !action?.replaceOfferId) {
      return `waiting for the address: "${address.slice(0, 60)}" has no house number`;
    }
    // A number the agent named ("not less than 450k") rides along as the
    // asking price, so the offer is priced against the seller's floor.
    const r = await deps.startUnderwrite({
      contactId, message: draft?.inbound || "", address,
      askingPrice: Math.max(0, Number(action?.address ? action.askingPrice : draft?.counterAmount) || 0),
      // Set when a held underwrite is being re-run on new information: the new
      // run replaces that draft instead of standing down behind it.
      ...(action?.replaceOfferId ? { replaceOfferId: action.replaceOfferId } : {}),
      ...(action?.logOnly ? { logOnly: true } : {}),
    });
    if (r?.skipped === ALREADY_LISTED) return r.skipped;
    if (r?.skipped) throw new Error(r.skipped);
    if (r?.deduped) return "already being added";
    if (r?.job?.manual) return action?.logOnly ? "logged for you to look at" : "added to your list to price";
    if (r?.queued) return `underwrite queued (#${r.position}) — ${r.reason}; it starts when the cap resets`;
    return `underwrite started${r?.job?.dryRun ? " (dry run)" : ""}`;
  },
  // "That's way too low." Rather than conceding, re-run our own arithmetic on
  // the ARV and rehab THEY gave us and float what falls out. The reply itself
  // still parks for a person when the intent is a counter — this action sends
  // no text and moves no price of its own; it produces a revised offer, and
  // the revised number goes out as a fresh realm check.
  async requote_from_agent_numbers({ deps, contactId, draft }) {
    if (typeof deps?.requoteFromAgentNumbers !== "function") throw new Error("re-quoting is not wired on this broker");
    const r = await deps.requoteFromAgentNumbers({
      contactId, addressHint: draft?.propertyAddress || "", draftId: draft?.id || null,
      ...(deps?.byPerson ? { byPerson: true } : {}),
    });
    if (!r?.ok) return r?.reason || "nothing to re-quote";
    return `re-ran ${r.address} on their numbers: ${fmtMoney(r.from)} → ${fmtMoney(r.to)}` +
      `${r.clamped ? ` (${r.basis})` : ""}${r.floated ? " — floating it now" : ""}`;
  },
  // The band said yes; this is the paper. Ask-only on any rule. It runs
  // unattended only when the reply agent injects it after the counter band
  // passed on this very message (their typed number, at or under the ceiling,
  // once per offer, capped per day).
  async revise_offer_to_counter({ deps, contactId, draft, action }) {
    if (typeof deps?.reviseOfferToCounter !== "function") throw new Error("re-issuing an offer is not wired on this broker");
    const amount = Math.round(Number(action?.amount ?? draft?.counterAmount) || 0);
    if (!amount) return "no number to re-issue at";
    const r = await deps.reviseOfferToCounter({ contactId, addressHint: draft?.propertyAddress || "", amount, draftId: draft?.id || null,
      // The band ran it by itself (or the walk-away did), or a person applied it from the row.
      by: action?.mode === "auto" && !deps?.byPerson ? (action?.via === "walkaway" ? "walkaway" : "counter_band") : "you",
      // A walk-away move is our number going up, not their number taken: nothing is agreed yet.
      move: Boolean(action?.move) });
    if (!r?.ok) return r?.reason || "no offer to re-issue";
    return `re-issued ${r.address} at ${fmtMoney(amount)}`;
  },
  // The investor band said yes to a buyer's own number; this writes it down
  // so the next message quotes it and the assignment drafts at it. No rule may
  // carry it (absent from INTERNAL_ACTIONS_FOR): only the reply agent injects
  // it, after evaluateInvestorBand passed on this very message.
  async agree_investor_price({ deps, contactId, draft, action }) {
    if (typeof deps?.agreeInvestorPrice !== "function") throw new Error("agreeing a buyer's price is not wired on this broker");
    const amount = Math.round(Number(action?.amount) || 0);
    if (!amount || !action?.offerId) return "no price or deal to agree";
    const r = await deps.agreeInvestorPrice({ contactId, offerId: action.offerId, amount, draftId: draft?.id || null });
    if (!r?.ok) throw new Error(r?.reason || "the price could not be recorded");
    return `agreed ${fmtMoney(amount)} with them on ${r.address}`;
  },
  // Minting the deal sets a contract price and an assignment fee, fires GHL
  // writes and re-prices every dataroom built off the offer — on the evidence
  // of one sentence. A person confirms it.
  async promote_to_deal({ deps, contactId, draft, action }) {
    if (typeof deps?.promoteToDeal !== "function") throw new Error("promoting a deal is not wired on this broker");
    // A closing date they named when they said it was signed (shared/contract-signed.js).
    const r = await deps.promoteToDeal({ contactId, addressHint: draft?.propertyAddress || "", draftId: draft?.id || null, closingDate: action?.closingDate || "" });
    if (!r?.ok) return r?.reason || "no offer to promote";
    return `${r.address} is a deal`;
  },
  // The paper. Picks the agent's open offer (by the address the message
  // named, else the only one), and sends it the way the Send button would —
  // same documents, same channels, same double gate. Idempotent: an offer
  // that already went out is reported, not re-sent.
  async send_offer({ deps, contactId, draft, action }) {
    if (typeof deps?.sendOfferDocs !== "function") throw new Error("sending offers is not wired on this broker");
    // "Email me the offer": the PDFs only travel by email, so a message that
    // asks for email gets email as well as the text.
    const wantsEmail = /\be-?mail\b/i.test(String(draft?.inbound || ""));
    const r = await deps.sendOfferDocs({
      contactId, addressHint: draft?.propertyAddress || "", channels: action?.channels || (wantsEmail ? ["email", "sms"] : undefined),
      docs: action?.docs, draftId: draft?.id || null,
      ...(action?.afterCounter === true ? { afterCounter: true } : {}),
      ...(action?.emailTo ? { emailTo: action.emailTo, emailCc: action.emailCc || [] } : {}),
      // The written offer with the reply to a no (reply-agent.js): pinned to
      // the offer it was decided on, in its "for your records" words.
      ...(action?.forRecord === true ? { forRecord: true, by: "for_record", ...(action.offerId ? { offerId: action.offerId } : {}) } : {}),
      // Nobody pressed it: an auto rule ran it (a person applying it from the
      // row comes through applyDraftAction with deps.byPerson).
      ...(action?.mode === "auto" && !deps?.byPerson ? { machine: true } : {}),
    });
    if (!r?.ok) return r?.reason || "no open offer to send";
    if (r.unchanged) return `offer on ${r.address} already went out ${r.sentAt ? `on ${String(r.sentAt).slice(0, 10)}` : ""}`.trim();
    if (r.dryRun) return `would send ${r.address} by ${(r.channels || []).join(" + ")} — sends are off on the broker`;
    return `sent the offer on ${r.address} by ${(r.channels || []).join(" + ")}${r.emailTo ? ` (email to ${r.emailTo})` : ""}`;
  },
  // The calendar. Runs unattended only when the booking guard passed on this
  // very message (the time was one we offered and is still free); a person
  // may also apply it from the row.
  async book_call({ deps, contactId, draft, action }) {
    if (typeof deps?.bookAppointment !== "function") throw new Error("booking is not wired on this broker");
    const startTime = String(action?.startTime || draft?.booking?.chosen?.iso || "").trim();
    if (!startTime) return "no time to book";
    const r = await deps.bookAppointment({ contactId, startTime, label: action?.label || draft?.booking?.chosen?.label || "", draftId: draft?.id || null, party: draft?.party || null });
    if (!r?.ok) throw new Error(r?.reason || "the calendar refused it");
    return `booked ${r.label || startTime}${r.calendarName ? ` on ${r.calendarName}` : ""}`;
  },
  // The same write as suggest_dataroom_invite, reached only through the
  // broker's guard (reply-agent.js) — it is not on any party's action list,
  // so a rule can never wire it.
  async send_dataroom_invite({ deps, contactId, draft, action }) {
    if (typeof deps?.issueDataroomInvite !== "function") throw new Error("dataroom invites are not wired on this broker");
    // A link owed for a deal text names that deal, whether or not their reply did.
    const r = await deps.issueDataroomInvite({ contactId, addressHint: action?.addressHint || draft?.propertyAddress || "" });
    return r?.sent ? `dataroom link texted for ${r.address}` : `dataroom link issued for ${r.address}${r?.reason ? ` — ${r.reason}` : ""}`;
  },
  async suggest_dataroom_invite({ deps, contactId, draft }) {
    if (typeof deps?.issueDataroomInvite !== "function") throw new Error("dataroom invites are not wired on this broker");
    const r = await deps.issueDataroomInvite({ contactId, addressHint: draft?.propertyAddress || "" });
    return r?.sent ? `dataroom link texted for ${r.address}` : `dataroom link issued for ${r.address}${r?.reason ? ` — ${r.reason}` : ""}`;
  },
};

/**
 * runActions({ client, locationId, contactId, draft, actions, deps }) → actions
 *
 * Runs each action in order and returns them with status "done" | "failed",
 * a `detail` line for the row, and `at`. Never throws.
 */
export async function runActions({ client, locationId, contactId, draft, actions = [], deps = {}, store = null }) {
  const out = [];
  for (const a of actions) {
    const exec = EXECUTORS[a.type];
    const at = new Date().toISOString();
    if (!exec) { out.push({ ...a, status: "failed", error: `unknown action ${a.type}`, at }); continue; }
    try {
      const detail = await exec({ client, locationId, contactId, draft, action: a, deps, store });
      out.push({ ...a, status: "done", detail: String(detail || "").slice(0, 200), at });
    } catch (e) {
      out.push({ ...a, status: "failed", error: String(e?.message || e).slice(0, 200), at });
    }
  }
  return out;
}
