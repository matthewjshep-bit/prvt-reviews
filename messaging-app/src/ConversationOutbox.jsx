// ConversationOutbox.jsx — the words and pills the reply box, the contact
// pane and the bot's History share: who someone is, what they wrote about,
// what a suggested action does, and the countdown.

import React from "react";
import { ACTION_LABEL, INTENT_LABEL, PARTY_LABEL } from "@shared/conversation-ai.js";
import { Pill, ago } from "./ui.jsx";
export { ago };

const INTENT_CLS = {
  realm_check: "bg-violet-100 text-violet-800", take_check: "bg-violet-100 text-violet-800", realm_yes: "bg-emerald-100 text-emerald-800",
  counter: "bg-violet-100 text-violet-800", acceptance: "bg-emerald-100 text-emerald-800",
  rejection: "bg-rose-100 text-rose-700", passing: "bg-rose-100 text-rose-700",
  wants_call: "bg-amber-100 text-amber-800", scheduling: "bg-amber-100 text-amber-800",
  wants_walkthrough: "bg-amber-100 text-amber-800", proof_of_funds: "bg-amber-100 text-amber-800",
  price_pushback: "bg-violet-100 text-violet-800", wants_to_buy: "bg-emerald-100 text-emerald-800",
  new_property: "bg-sky-100 text-sky-800", interested: "bg-sky-100 text-sky-800",
  looking_for_deals: "bg-sky-100 text-sky-800", buybox_update: "bg-sky-100 text-sky-800",
  offer_nudge: "bg-indigo-100 text-indigo-800", blast_nudge: "bg-indigo-100 text-indigo-800",
  dataroom_nudge: "bg-indigo-100 text-indigo-800", deal_followup: "bg-indigo-100 text-indigo-800", buyer_pulse: "bg-indigo-100 text-indigo-800",
  showing_ask: "bg-amber-100 text-amber-800",
};
const PARTY_CLS = { agent: "bg-slate-200 text-slate-700", investor: "bg-sky-100 text-sky-800", unknown: "bg-amber-100 text-amber-800" };

export const money = (n) => `$${Math.round(Number(n) || 0).toLocaleString()}`;

export const intentLabel = (party, intent) =>
  INTENT_LABEL[party]?.[intent] || INTENT_LABEL.agent[intent] || String(intent || "").replace(/_/g, " ");

export const countdown = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

export function PartyPill({ party, small = true }) {
  const p = party || "agent";
  return <Pill label={p === "investor" ? "Buyer" : PARTY_LABEL[p] || p} cls={PARTY_CLS[p] || PARTY_CLS.agent} small={small} />;
}

export function IntentPill({ party, intent, small = true }) {
  return <Pill label={intentLabel(party, intent)} cls={INTENT_CLS[intent] || "bg-slate-100 text-slate-600"} small={small} />;
}

export function actionLabel(a) {
  switch (a.type) {
    case "add_tags": return `Tag ${a.tags?.join(", ")}`;
    case "remove_tags": return `Untag ${a.tags?.join(", ")}`;
    case "set_field": return `Set ${a.key}`;
    case "add_to_workflow": return `Add to ${a.workflowName || "workflow"}`;
    case "link_deal_evaluating": return "Link to the deal";
    case "start_underwrite": return "Add to price list";
    case "suggest_dataroom_invite": return "Text the buyer page link";
    case "revise_offer_to_counter": return "Re-issue at their number";
    case "promote_to_deal": return "Mark under contract";
    case "mark_investor_committed": return "Mark them the committed buyer";
    case "requote_from_agent_numbers": return "Re-run on their numbers";
    default: return ACTION_LABEL[a.type] || String(a.type || "").replace(/_/g, " ");
  }
}
