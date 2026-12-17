// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// our-word.js — a reply that commits us, takes on a job, or answers a house
// nobody can price because we don't know where it is.
//
// The 2026-12-12 audit, reading what the bot sent by itself:
//
//   "lock it up for us with an inspection period", about a
//     house with no address and no number. The paper gate reads documents and
//     signatures; nothing read a plain yes.
//   "we'll get our highest and best in by Thursday", on a house
//     Matt hadn't priced.
//   "I'll call the alarm company this afternoon and have the service cancelled." The
//     bot can't call anyone, and nothing tracks that it said so.
//   "Great, let's jump on that one. What number does he want?" to an
//     agent with a house coming up, who was never asked the address. A
//     number was promised on it four days later.
//
// A commitment or a job is Matt's: held, never rewritten (reply-agent.js
// redraftOnGate), because a rewrite that drops the words only hides the ask
// from him. Both say "yours to", so a held one reaches Needs Matt by the rule
// that is already there (needs-matt.js PERSON_FLAG_RX). A missing address is
// the bot's to fix: the rewrite asks for it.
//
// Pure. Every check only adds a hold.

import { detectPromise } from "./follow-up.js";
import { hasHouseNumber, asksForAddress, streetMentions } from "./mentioned-houses.js";
import { saysWePass } from "./promise-owed.js";

const sentences = (t) => String(t || "").split(/(?<=[.!?\n])\s+/).map((s) => s.trim()).filter(Boolean);

/* ---------- a yes that buys the house ---------- */

// "If she gets there, we'll take it", "once we're under contract": not now.
const NOT_NOW = /\b(?:if|once|when|whenever|unless|until|before\s+we|after\s+we)\b/i;
const THE_HOUSE = String.raw`(?:it|this|that|them|both|this\s+one|that\s+one|the\s+(?:house|place|property|deal))`;
const COMMITS = [
  // "secure that one for us", "lock it up for us", "tie it up", "hold it for us"
  new RegExp(String.raw`\b(?:go\s+ahead\s+and|please|let'?s|you\s+can|can\s+you|feel\s+free\s+to)\s+(?:secure|lock|tie|hold|reserve|grab)\s+${THE_HOUSE}\b`, "i"),
  new RegExp(String.raw`\b(?:secure|lock|tie|hold|reserve)\s+${THE_HOUSE}\s+(?:up\s+|down\s+)?for\s+(?:us|me)\b`, "i"),
  new RegExp(String.raw`\b(?:put|get)\s+${THE_HOUSE}\s+under\s+contract\b`, "i"),
  // "we'll take it", "I'll buy it"
  new RegExp(String.raw`\b(?:i'?ll|i\s+will|we'?ll|we\s+will)\s+(?:take|buy|purchase)\s+${THE_HOUSE}(?!\s+(?:from\s+(?:there|here)|off|out|down|up|over|on\s+board|into|to\s+(?:the|my|our)))\b`, "i"),
  /\b(?:we|you|you'?ve)\s+(?:have|got|have\s+got)\s+(?:yourself\s+)?a\s+deal\b|\bit'?s\s+a\s+deal\b|(?:^|[.!]\s+)deal[.!]/i,
  /\b(?:we|i)\s+accept\b|\bconsider\s+it\s+sold\b|\bcount\s+(?:us|me)\s+in\b/i,
  // "get our highest and best in by Thursday", "we'll submit our best and final"
  /\b(?:i'?ll|i\s+will|i\s+can|we'?ll|we\s+will|we\s+can)\s+(?:\w+\s+){0,2}?(?:get|have|put|submit|send|bring)\s+(?:in\s+)?(?:our|a|the|my)\s+(?:highest\s+and\s+best|best\s+and\s+final)\b/i,
];

/** commitsUs(reply) → the words, when a reply of ours says yes to the house (now, not "if"); else "". */
export function commitsUs(reply = "") {
  for (const s of sentences(reply)) {
    // A condition before the words makes it a maybe; one after it ("we'll take
    // it if…") does too.
    if (NOT_NOW.test(s)) continue;
    for (const re of COMMITS) {
      const m = s.match(re);
      if (m) return m[0].replace(/^[\s.!]+/, "").trim();
    }
  }
  return "";
}

export const COMMIT_FLAG_PREFIX = "the draft commits us to the house";
/** commitFlags(reply) → [flag] | [] */
export function commitFlags(reply = "") {
  const said = commitsUs(reply);
  return said ? [`${COMMIT_FLAG_PREFIX} ("${said}") — buying it, securing it or a final offer is yours to say`] : [];
}

/* ---------- a job the bot can't do ---------- */

const I_WILL = String.raw`(?:i'?ll|i\s+will|we'?ll|we\s+will|let\s+me|i'?m\s+going\s+to|we'?re\s+going\s+to)\s+(?:also\s+|just\s+|go\s+ahead\s+and\s+)?`;
// "you", "you guys", "back", "out when something fits" is the thread itself.
const NOT_THEM = String.raw`(?!(?:you|u|ya|back|when|whenever|if|once|again|down|next|soon|later|tomorrow|today|first|the\s+(?:number|shots?))\b)`;
// A name, a role or a company: someone who isn't in the thread.
const SOMEONE = String.raw`${NOT_THEM}(?:him|her|them|(?:the|your|his|their|that|my)\s+(?:\w+\s+){0,2}(?:seller|owner|agent|broker|company|lender|bank|office|city|county|utility|inspector|contractor|attorney|lawyer|tenant|neighbou?r|buyer|hoa|title|escrow|family|son|daughter|brother|sister|wife|husband)\w*|escrow|title|[A-Z][\w&.'-]+)`;
// The name after the verb must be a capital, so these read case as written and
// the openers spell both ("I'll", "i'll").
const I_WILL_AS_WRITTEN = String.raw`(?:[Ii]'?ll|[Ii]\s+will|[Ww]e'?ll|[Ww]e\s+will|[Ll]et\s+me|[Ii]'?m\s+going\s+to|[Ww]e'?re\s+going\s+to)\s+(?:also\s+|just\s+|go\s+ahead\s+and\s+)?`;
const ERRANDS = [
  new RegExp(String.raw`\b${I_WILL_AS_WRITTEN}(?:call|phone|ring|contact|email|text|message)\s+(?:up\s+)?${SOMEONE}`),
  new RegExp(String.raw`\b${I_WILL_AS_WRITTEN}(?:reach\s+out\s+to|get\s+(?:on|with|in\s+touch\s+with|a\s*hold\s+of)|follow\s+up\s+with|talk\s+(?:to|with)|speak\s+(?:to|with)|touch\s+base\s+with)\s+${SOMEONE}`),
  // "have the service cancelled", "have the utilities turned off"
  new RegExp(String.raw`\b${I_WILL}(?:\w+\s+){0,6}?(?:get|have)\s+(?:the|that|his|her|their)\s+(?:account|service|utilit(?:y|ies)|power|water|gas|alarm|permit|insurance|title)\b[^.?!\n]{0,20}\b(?:closed|cancell?ed|shut|turned|transferred|pulled|sorted|fixed|switched)\b`, "i"),
];

/** takesAnErrand(reply) → the words, when a reply says we'll call, write to or sort something with somebody outside the thread; else "". */
export function takesAnErrand(reply = "") {
  for (const s of sentences(reply)) {
    if (/\b(?:if|once|when|whenever)\b/i.test(s)) continue;
    for (const re of ERRANDS) {
      const m = s.match(re);
      if (m) return m[0].trim();
    }
  }
  return "";
}

export const ERRAND_FLAG_PREFIX = "the draft takes on a job";
/** errandFlags(reply) → [flag] | [] */
export function errandFlags(reply = "") {
  const said = takesAnErrand(reply);
  return said ? [`${ERRAND_FLAG_PREFIX} ("${said}") — the bot can't call or write to anyone, so it's yours to do or turn down`] : [];
}

/** A hold a rewrite must never clear (reply-agent.js redraftOnGate). */
export const OUR_WORD_HOLD_RX = new RegExp(`^(?:${COMMIT_FLAG_PREFIX}|${ERRAND_FLAG_PREFIX})\\b`);

/* ---------- a house we can't price because we don't know where it is ---------- */

// They have a house: "I have a lake property available", "got one in Yelm
// that needs work", "my own house is going on the market". Not one they don't
// have, sold, or are only looking for.
const HAVE = String.raw`(?:i|we)(?:'ve|\s+(?:do\s+|actually\s+|also\s+|just\s+|may\s+|might\s+|will\s+)*have)(?:\s+got)?|(?:^|[.!?,]\s*)(?:got|have)`;
const A_HOUSE = String.raw`(?:(?:a|an|one|another|my|this)\s+)(?:[\w'-]+\s+){0,4}?(?:house|home|property|place|rambler|fixer(?:[\s-]upper)?|listing|duplex|triplex|cabin|cottage|split[\s-]level|estate|teardown|pocket\s+listing|one)`;
const HAS_A_HOUSE = new RegExp(String.raw`(?:${HAVE})\s+${A_HOUSE}\b|\b(?:i'?m|we'?re)\s+(?:about\s+to\s+|going\s+to\s+)?(?:list|listing|sell|selling)\s+(?:my|our|a|an)\b|\bmy\s+(?:own\s+|lake\s+|personal\s+)*(?:house|home|place|property)\b`, "i");
const NO_HOUSE = /\b(?:don'?t|do\s+not|doesn'?t|didn'?t|haven'?t|hasn'?t|no\s+longer|not|never|nothing|no)\s+(?:\w+\s+){0,3}(?:have|got|own|any(?:thing)?|right\s+now|at\s+the\s+moment)\b|\b(?:sold|pending|under\s+contract|off\s+the\s+market|looking\s+for|buyers?\s+(?:for|who))\b/i;
const LINK_RX = /https?:\/\/|\bwww\.|\b(?:zillow|redfin|realtor|homes)\.com\b/i;

/** bringsAHouse(text) → true when their text says they have a house for us. */
export function bringsAHouse(text = "") {
  return String(text || "").split(/(?<=[.!?\n])\s+/).some((s) => HAS_A_HOUSE.test(s) && !NO_HOUSE.test(s));
}

// Fed back to the model as the one correction (redraftOnGate), under the
// prompt's 200-character clip.
export const NEED_ADDRESS_FLAG = "we don't have the address of the house they're talking about, so nobody can price it — ask for the full address, and promise no number or timing";

// A number in front of a name or a numbered street ("7112 Alder", "412 5th"),
// once money and sizes are out of the way; a full numbered street; or a link.
const SIZES_RX = /\$?\d[\d,.]*\s*(?:k|m|mil|million|sq\w*|sf|beds?|bd|baths?|ba|percent|%|acres?|days?|weeks?|months?|years?|units?|doors?)(?![a-z])/gi;
const saysWhere = (t) => LINK_RX.test(t) || streetMentions(t).some((h) => hasHouseNumber(h.address))
  || /\b\d{2,6}\s+(?:[NSEW]{1,2}\.?\s+)?(?:[A-Z][\w'-]+|\d+(?:st|nd|rd|th)\b)/.test(t.replace(SIZES_RX, " "));

const DEAL_INTENTS = new Set(["deal_available", "new_property"]);
// Nothing to price: they asked us off, or it's chat.
const QUIET = new Set(["opt_out", "small_talk", "media", "rejection"]);

/**
 * needAddressFlags({ reply, intent, address, inbound, known, offerBook }) → [NEED_ADDRESS_FLAG] | []
 *
 * Their newest words hand us a house, or our reply promises a number, and
 * nobody has said where it is: no numbered address on the draft, in their words
 * (`inbound`, everything since our last text), or a listing link. A reply that
 * already asks for it passes. `known` is the numbered houses we have with them
 * (the offer book, the first text): with any on file, a bare promise is most
 * likely about that one, so it takes their own words about a house of theirs
 * (bringsAHouse), or a draft that names a place none of those is in.
 */
export function needAddressFlags({ reply = "", intent = "", address = "", inbound = "", known = [] } = {}) {
  const t = String(reply || "").trim();
  // Our pass on it needs no address.
  if (!t || QUIET.has(intent) || asksForAddress(t) || saysWePass(t)) return [];
  if (hasHouseNumber(address)) return [];
  const theirs = String(inbound || "");
  if (saysWhere(theirs)) return [];
  const onFile = (known || []).some((a) => hasHouseNumber(a));
  const brings = bringsAHouse(theirs);
  const promised = detectPromise(t) === "number";
  // The draft's own read of which house is a place with no number on it, and
  // none of the houses on file is there ("Alder Lake", "Pine Ranch").
  const place = String(address || "").split(",")[0].trim().toLowerCase();
  const elsewhere = Boolean(place) && !(known || []).some((a) => String(a || "").toLowerCase().includes(place));
  if (onFile) return (brings && (promised || DEAL_INTENTS.has(intent))) || (promised && elsewhere) ? [NEED_ADDRESS_FLAG] : [];
  return promised || (brings && DEAL_INTENTS.has(intent)) ? [NEED_ADDRESS_FLAG] : [];
}
