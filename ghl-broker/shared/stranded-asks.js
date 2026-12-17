// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// stranded-asks.js — an agent asked us for something, the reply is held, and
// the reason it's held isn't one anybody is told about.
//
// The 2026-12-12 audit: 60 agent replies were held and about 46 of them
// reached nobody. Most deserve that ("nothing right now", a thanks). These
// don't:
//
//   offer_stuck    they asked for our offer in writing and it never went,
//                  because there was no open offer to send. The hold reads
//                  like a send error, so no rule called it a person's.
//   your_thread    Matt texted them by hand, they answered with a number or a
//                  question, and the bot stood aside because he had the
//                  thread. He was never told: a price sat nine days.
//   held_question  they asked us something plain ("who is this?", "are you a
//                  broker?") and our answer is held only for its wording.
//   held_house     they told us about a house that needs work and our answer
//                  is held only for its wording.
//
// A fifth, counter_call, has no held draft: they countered our offer, called,
// and nobody called back (counterCallRows in needs-matt.js).
//
// What it leaves alone: homeowners on luxury lots (their replies are drafts
// Matt works from Luxury → Lot finder), buyers, calls they asked for (GHL's
// dialer), small talk and opt-outs.
//
// Pure: what a draft is, never when. The waits, the age limit and "he answered
// since" are needs-matt.js's, the same as for every other held reply.

import { asksForPaper } from "./conversation-ai.js";
import { isCloser } from "./conversation-audit.js";
import { bringsAHouse } from "./our-word.js";
import { CALL_INTENTS } from "./desk.js";

export const STRANDED_REASONS = Object.freeze(["offer_stuck", "your_thread", "held_question", "held_house", "counter_call"]);

const QUIET_INTENTS = new Set(["opt_out", "small_talk", "media"]);
const NO_OFFER_RX = /\bdidn't go(?: out)?: no open offer to send\b/i;
const HIS_THREAD_RX = /\byou have the thread\b/i;
// A hold the next draft could clear, not a decision: the wording checks, a
// figure we can't source, a send with nothing to send.
const WORDING_RX = /^(?:reads like a machine\b|the draft (?:names|came back empty|puts off|talks about Matt)|the (?:offer|email)\b.*\bdidn't go\b)/i;

const LINKS_RX = /https?:\/\/\S+/gi;
// A tapback quotes our own text back, question mark and all.
const TAPBACK_RX = /^\s*(?:liked|loved|disliked|laughed at|emphasi[sz]ed|questioned|le encantó)\s+[“"]/i;
const WHO_RX = /\bwho\s+(?:is\s+this|are\s+you|this\s+is|you\s+are)\b|\bhave\s+we\s+(?:met|spoken|talked)\b|\bnot\s+sure\s+(?:who|what)\s+you\b/i;
// "625k?", "$640,000", "we'd have to be at 525".
const NUMBER_RX = /\$\s?\d[\d,.]*|\b\d{2,4}(?:\.\d+)?\s?k\b|\b\d{3},\d{3}\b|\b\d(?:\.\d+)?\s?(?:mil|million|m)\b/i;
// "send me something in writing", "put your offer on paper".
const WRITTEN_RX = /\b(?:in\s+writing|on\s+paper)\b/i;
const NEEDS_WORK_RX = /\b(?:needs?\s+(?:\w+\s+){0,3}(?:work|updat\w+|rehab|tlc|love|renovat\w+)|fixer|potential\s+flip|good\s+flip|short\s+sale|tear\s?down|estate\s+sale|as[\s-]is)\b/i;
const NO_HOUSE_RX = /\b(?:no|not|nothing|none|don'?t|haven'?t|sold|pending|under\s+contract)\b/i;

const words = (d) => String(d?.inbound || "").replace(LINKS_RX, " ").replace(/\s+/g, " ").trim();

/** asksUs(text) → true when their text wants an answer: a question, who we are, or our paper. */
export function asksUs(text = "") {
  const t = String(text || "").replace(LINKS_RX, " ").trim();
  if (!t || TAPBACK_RX.test(t) || isCloser(t)) return false;
  return /\?/.test(t) || WHO_RX.test(t) || asksForPaper(t);
}

/** tellsOfAHouse(text) → true when a sentence of theirs describes a house that needs work, not the lack of one. */
export function tellsOfAHouse(text = "") {
  const t = String(text || "");
  return bringsAHouse(t) || t.split(/(?<=[.!?\n])\s+/).some((s) => NEEDS_WORK_RX.test(s) && !NO_HOUSE_RX.test(s) && !/\?/.test(s));
}

/**
 * strandedAskOf(draft, { walkedAway }) → { reason, waits } | null
 *
 * `draft` is a held reply (status "draft") to an agent's own text. `waits` is
 * false when it is owed at once (they asked for the paper). `walkedAway`: we
 * passed on the house it's about, so a plain question there was answered by
 * our pass; their answer to Matt's own text still counts.
 */
export function strandedAskOf(d, { walkedAway = false } = {}) {
  if (d?.status !== "draft" || d.party !== "agent" || d.inboundKind === "call") return null;
  if (d.partySource === "lot_owner" || d.autoSend?.code === "owner_lane") return null;
  if (QUIET_INTENTS.has(d.intent) || CALL_INTENTS.has(d.intent)) return null;
  const said = words(d);
  if (!said || TAPBACK_RX.test(said) || isCloser(said)) return null;
  const flags = (d.flags || []).map(String);
  const why = [...flags, String(d.autoSend?.reason || "")];
  if (why.some((f) => NO_OFFER_RX.test(f)) && (d.intent === "realm_yes" || asksForPaper(said) || WRITTEN_RX.test(said))) return { reason: "offer_stuck", waits: false };
  if (why.some((f) => HIS_THREAD_RX.test(f)) && (asksUs(said) || NUMBER_RX.test(said))) return { reason: "your_thread", waits: true };
  if (walkedAway || d.intent === "counter" || !flags.length || !flags.every((f) => WORDING_RX.test(f))) return null;
  if (asksUs(said)) return { reason: "held_question", waits: true };
  if (tellsOfAHouse(said)) return { reason: "held_house", waits: true };
  return null;
}
