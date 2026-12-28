// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// voice-score.js — how human the bot's replies read, as a few counts.
//
// Matt, 2026-12-28: "make sure it keeps getting better". The audit counted
// these by hand once; History now counts them on every load, so a slide back
// to the script shows as a number before an agent says it. Counts only: no
// names, no words of theirs or ours. Pure, and it changes nothing that sends.

import { voiceFlags, hardVoiceKeys } from "./voice.js";
import { asksFor } from "./asked-already.js";

const PITCH_RX = /\b(?:anything|any(?:\s+other)?\s+fixers|got\s+any|have\s+any)\b[^?]{0,90}\?|\b(?:on|listed)\s+or\s+off[\s-]?(?:the[\s-])?market\b/i;
const WORN_RX = /^(?:no worries|makes sense|appreciate|all good|fair enough|no problem|thanks for)\b/i;
// Words a light line of ours tends to carry. A floor, not a judge of jokes.
const TOUCH_RX = /\b(?:ha|haha|lol|guilty|music to my|too (?:pretty|nice|clean)|ugl(?:y|ier|iest)|favorite kind|weird thing|my mistake|oops|jealous|surface)\b/i;

const PARTIES = ["agent", "investor"];

/**
 * voiceScore(drafts) → { agent, investor }, each { n, tells, seller, pitch, worn, touch }
 *
 * Replies the bot wrote to something they sent, and that went as written.
 *   tells   trip the voice check as it stands today
 *   seller  ask what the seller wants or how soon
 *   pitch   ask for another house
 *   worn    open on a worn acknowledgement
 *   touch   carry a light line
 */
export function voiceScore(drafts = []) {
  const out = Object.fromEntries(PARTIES.map((p) => [p, { n: 0, tells: 0, seller: 0, pitch: 0, worn: 0, touch: 0 }]));
  for (const d of drafts || []) {
    const row = out[d?.party];
    const t = String(d?.reply || "").trim();
    if (!row || d.status !== "sent" || !String(d.inbound || "").trim() || !t) continue;
    if (d.sentText && d.sentText !== d.reply) continue;
    row.n += 1;
    if (hardVoiceKeys(voiceFlags({ text: t, kind: "reply", channel: d.channel === "email" ? "email" : "sms" })).length) row.tells += 1;
    if (asksFor(t).some((k) => k === "price" || k === "timing")) row.seller += 1;
    if (PITCH_RX.test(t)) row.pitch += 1;
    if (WORN_RX.test(t)) row.worn += 1;
    if (TOUCH_RX.test(t)) row.touch += 1;
  }
  return out;
}

const pct = (a, n) => `${Math.round((100 * a) / n)}%`;
/** voiceScoreLine(row, label) → one plain sentence, or "" under 20 replies. */
export function voiceScoreLine(row, label = "Agents") {
  if (!row || row.n < 20) return "";
  return `${label}, ${row.n} replies: ${pct(row.touch, row.n)} had a light touch, ${pct(row.worn, row.n)} opened on a worn line, ` +
    `${pct(row.seller, row.n)} asked the seller's price or timing, ${pct(row.pitch, row.n)} asked for another house, ${pct(row.tells, row.n)} read like a machine.`;
}
