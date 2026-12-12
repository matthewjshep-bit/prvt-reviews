// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// reviewed-lessons.js — what Matt already corrected, in front of the bot the
// next time someone writes the same kind of text.
//
// The 2026-12-12 audit: the bot had no memory of a review. An edit he sent, a
// note on why a draft was wrong, an example he applied past the twelfth: none
// of it reached a later draft. The only road was the nightly coach (a model
// call, off, never run), and it couldn't see the words he answered with.
//
// A lesson is something a person REVIEWED, and nothing else:
//   edit      he rewrote the bot's draft and pressed Send
//   note      he said what was wrong with a draft's words (Dismiss, or the
//             Feedback control on Today), in his own words
//   example   a saved example past the ones every prompt already carries
// A text he typed himself in GHL is not one: most are about that one house
// ("Paperwork's back to you"). Those go to the coach, which proposes, and he
// applies (shared/coach.js `yours`).
//
// Four lanes that never mix: agents, investors, homeowners on a luxury lot,
// and the builders who buy those lots. A draft whose lane can't be told
// teaches nobody.
//
// It shows the bot how he said it, never what to offer: anything with an
// amount, a fee, a commitment, an errand, a link, a phone, an email or a
// street is left out, and the gates read the new draft exactly as before.
// Pure.

import { hasContactDetails, touchesMoneyOrLimits } from "./coach.js";
import { DRAFT_FEEDBACK_LABEL } from "./conversation-ai.js";
import { ROW_FEEDBACK_EVENT, ROW_FEEDBACK_WORDS, ROW_FEEDBACK_LABEL } from "./row-feedback.js";
import { streetMentions } from "./mentioned-houses.js";
import { commitFlags, errandFlags } from "./our-word.js";
import { timeOnANumber, claimsWorkingOnIt } from "./reply-claims.js";
import { voiceFlags, hardVoiceKeys } from "./voice.js";
import { laneOfDraft } from "./draft-lane.js";

export const LESSON_DAYS = 180;
export const LESSONS_SHOWN = 3;
// The examples every prompt already carries (conversation-prompt.js).
export const EXAMPLES_IN_PROMPT = 12;

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const ms = (v) => Date.parse(v || "") || 0;
const LINK = /https?:|www\.|\b[\w-]+\.(?:com|net|org|io)\b/i;
// "460 or so" is a price in a text, and "1pm" is a time on one day.
const BARE_NUMBER = /\d{3,}|\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/i;
// What he will do is his word on that day. Copied, it's an empty promise.
const HIS_WORD = /\b(?:i|we)(?:'?ll|\s+will|\s+can|'?m\s+(?:going\s+to|gonna))\s+(?:\w+\s+){0,2}?(?:have|get|give|send|call|check|provide|let|ask|look|run|text|email|come|be|sign|draft|put|talk|reach|follow)\b|(?:^|[.!,]\s*|\bok(?:ay)?\s+)will\s+(?:\w+\s+)?(?:have|get|give|send|call|check|provide|let|ask|look|run|text|email|do)\b/i;

// Their name, taken out of both sides: "Hi Dana, ..." → "Hi, ...".
const without = (text, name) => {
  let t = clip(text, 600);
  for (const part of String(name || "").split(/[^A-Za-z'-]+/).filter((w) => w.length > 2)) t = t.replace(new RegExp(`(?:,\\s*)?\\b${part.replace(/[-']/g, "\\$&")}\\b`, "gi"), "");
  // The name after a greeting, which is often not the one on the contact.
  t = t.replace(/^((?:hi|hey|hello|thanks|thank\s+you|ok|okay|sure|got\s+it|yes|no|sorry),?)\s+[A-Z][a-z]+(?=\s*(?:[,.!?]|$|[a-z]))/i, (m, g) => (/\s[A-Z][a-z]+$/.test(m) && !/\s(?:I|It|We|The|That|This|What|Is|Any|Would|Can|Do|Got|Probably|Not|Yes|No|How|Where|When|If|In|On|So|For)$/.test(m) ? g : m));
  return t.replace(/\s+([,.!?])/g, "$1").replace(/\s+/g, " ").trim();
};

/** Words safe to show on somebody else's thread: no contact details, house, amount, link or promise. */
export function teachable(text = "", { ours = false } = {}) {
  const t = String(text || "").trim();
  if (t.length < 4 || hasContactDetails(t) || touchesMoneyOrLimits(t) || LINK.test(t) || BARE_NUMBER.test(t) || streetMentions(t).length) return false;
  if (!ours) return true;
  return !HIS_WORD.test(t) && !commitFlags(t).length && !errandFlags(t).length && !timeOnANumber(t) && !claimsWorkingOnIt(t)
    && !hardVoiceKeys(voiceFlags({ text: t, kind: "reply" })).length;
}

/* ---------- what kind of text it is ---------- */

const TOPICS = {
  our_price: /\bwhat\s+(?:would|could|can|do)\s+you\b[^?]{0,30}\b(?:pay|offer|do|give)\b|\b(?:your|an?)\s+(?:offer|number)\b|\bhow\s+much\s+(?:would|could|can)\s+you\b|\bin\s+writing\b|\bloi\b/i,
  their_price: /\b(?:seller|they|owner)s?\b[^.?!]{0,30}\b(?:want|take|accept|firm|asking|need)\b|\btoo\s+low\b|\bcounter\b|\bcome\s+up\b|\binsult/i,
  condition: /\b(?:roof|foundation|kitchen|bath\w*|cosmetic|dated|original|needs?\s+(?:work|updat\w+|a\s+lot|everything)|tlc|mold|fire\s+damage|as[\s-]is)\b/i,
  turnkey: /\b(?:turn[\s-]?key|move[\s-]in\s+ready|(?:fully|completely|recently|newly)\s+(?:remodel\w*|renovat\w*|updated)|great\s+(?:shape|condition)|not\s+(?:a\s+)?(?:fixer|distressed))\b/i,
  gone: /\b(?:pending|under\s+contract|sold|off\s+(?:the\s+)?market|went\s+with\s+another|accepted\s+(?:an(?:other)?\s+)?offer|no\s+longer\s+available)\b/i,
  funds: /\bproof\s+of\s+funds\b|\bpof\b|\b(?:cash|hard\s+money|financ\w+)\b[^.?!]{0,20}\?/i,
  visit: /\b(?:see|show(?:ing)?|walk(?:through)?|tour|view|access|lockbox|open\s+house)\b/i,
  call: /\b(?:call|phone|talk|chat)\b/i,
  who: /\bwho\s+(?:is|are|'s)\b|\bhow\s+did\s+you\s+get\b|\bare\s+you\s+(?:an?\s+)?(?:agent|investor|wholesaler|broker|realtor|builder|developer|real|bot)\b|\bwhat\s+company\b/i,
  what_we_buy: /\bwhat\s+(?:are|kind|type|area|price|do)\b[^?]{0,40}\b(?:look\w*|buy\w*|want|invest\w*)\b|\bcriteria\b|\bbuy\s*box\b/i,
  more_houses: /\b(?:keep\s+you\s+in\s+mind|let\s+you\s+know|if\s+(?:i|anything)\s+(?:hear|come|get|see)|have\s+(?:another|a\s+few|some)|off[\s-]market|pocket\s+listing|coming\s+soon)\b/i,
  no: /\b(?:not\s+interested|no\s+thanks?|not\s+selling|pass\s+on|won'?t\s+work|not\s+for\s+(?:me|us))\b/i,
  timing: /\b(?:how\s+(?:soon|fast|quick\w*)|clos(?:e|ing)\s+(?:date|in|by)|timeline|rush|deadline)\b/i,
  represent: /\b(?:represent|buyer'?s?\s+agent|commission|list\s+it\s+(?:back|after)|write\s+(?:it|the\s+offer)\s+up)\b/i,
  thanks: /^\s*(?:ok(?:ay)?|thanks?|thank\s+you|sounds\s+good|got\s+it|great|will\s+do|you(?:'re|\s+are)?\s+welcome)\b[^?]{0,40}$/i,
};
/** topicsOf(text) → the kinds of thing their text is about. */
export const topicsOf = (text = "") => Object.keys(TOPICS).filter((k) => TOPICS[k].test(String(text || "")));

const STOP = new Set("the and for you your are that this with have has was but not its it's can will would they them their our from just what when how who about any some been there were into out get got one all".split(" "));
const wordsOf = (t) => new Set(String(t || "").toLowerCase().match(/[a-z']{3,}/g)?.filter((w) => !STOP.has(w)) || []);
const overlap = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n ? n / Math.sqrt(a.size * b.size) : 0; };

/* ---------- gather ---------- */

/**
 * lessonsFrom({ drafts, events, examples, now }) → { lessons, skipped }
 *
 * A lesson: { id, lane, from: "edit"|"note"|"example", at, theySaid, weSaid, note, notThis, topics }.
 * `skipped` counts what was reviewed and left out, by why, so a report can say
 * "you edited 12, 5 named an amount" instead of showing nothing.
 */
export function lessonsFrom({ drafts = [], events = [], examples = [], now = Date.now(), days = LESSON_DAYS } = {}) {
  const from = now - days * 86400000;
  const lessons = [];
  const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  const byId = new Map(drafts.filter((d) => d?.id).map((d) => [d.id, d]));
  const add = (d, l) => {
    if (d.outbound) return skip("a text we started");
    const lane = laneOfDraft(d);
    if (!lane) return skip("can't tell whose lane it was");
    const theySaid = without(d.inbound, d.contactName);
    if (!teachable(theySaid)) return skip("their text names a house, an amount or a contact");
    const topics = topicsOf(d.inbound);
    if (!topics.length) return skip("nothing to match it on");
    lessons.push({ lane, at: l.at || "", theySaid: clip(theySaid, 240), topics, weSaid: "", note: "", notThis: "", ...l });
  };
  const noted = new Set();
  const note = (d, { id, at, category, text }) => {
    if (!ROW_FEEDBACK_WORDS.includes(category) && category !== "wrong_read") return;
    if (noted.has(d.id)) return;
    noted.add(d.id);
    const own = without(text, d.contactName);
    // "Too long" on its own is a verdict; anything it says has to be teachable.
    if (own && !teachable(own)) return skip("the note names a house, an amount or a contact");
    const label = ROW_FEEDBACK_LABEL[category] || DRAFT_FEEDBACK_LABEL[category] || category;
    const was = without(d.reply, d.contactName);
    if (!own && !teachable(was)) return skip("a verdict with no words to learn from");
    add(d, { id, from: "note", at, note: clip(own ? `${label}: ${own}` : label, 300), notThis: teachable(was) ? clip(was, 240) : "" });
  };
  // Newest word on a draft first, so the one kept is the last thing he said.
  for (const e of [...events].filter((x) => x?.type === ROW_FEEDBACK_EVENT && x.data?.draftId && ms(x.at) >= from && ms(x.at) <= now).sort((a, b) => ms(b.at) - ms(a.at))) {
    const d = byId.get(e.data.draftId);
    if (d) note(d, { id: `fb:${e.id}`, at: e.at, category: e.data.category, text: e.data.note });
  }
  for (const d of byId.values()) {
    const at = d.sentAt || d.dismissedAt || d.updatedAt || d.createdAt;
    if (ms(at) < from || ms(at) > now) continue;
    if (d.status === "sent" && d.edited && !d.autoSent) {
      const weSaid = without(d.sentText, d.contactName);
      if (!teachable(weSaid, { ours: true })) skip("your words name a house or an amount, or promise something");
      else { add(d, { id: d.id, from: "edit", at, weSaid: clip(weSaid, 320) }); continue; }
    }
    if (d.feedback?.code) note(d, { id: d.id, at, category: d.feedback.code, text: d.feedback.note });
  }
  for (const e of examples) {
    const theySaid = clip(e?.theySaid, 240), weSaid = clip(e?.weSay, 320);
    const topics = topicsOf(theySaid);
    if (!weSaid || !topics.length) continue;
    // A lane on the example is its own; none is the party's ("any" is both plain lanes).
    for (const lane of e.lane ? [e.lane] : e.party === "any" ? ["agent", "investor"] : [e.party]) {
      lessons.push({ id: `${e.id}:${lane}`, lane, from: "example", at: "", theySaid, weSaid, note: "", notThis: "", topics });
    }
  }
  return { lessons, skipped };
}

/* ---------- pick ---------- */

/**
 * pickLessons({ lessons, lane, message, max }) → the few that fit this text, best first.
 *
 * Same lane, at least one topic in common. Nothing that fits is nothing: a
 * lesson about another kind of text is worse than none.
 */
export function pickLessons({ lessons = [], lane = "", message = "", max = LESSONS_SHOWN } = {}) {
  const topics = topicsOf(message);
  if (!lane || !topics.length) return [];
  const words = wordsOf(message);
  const scored = [];
  for (const l of lessons) {
    if (l.lane !== lane) continue;
    const common = l.topics.filter((t) => topics.includes(t)).length;
    if (!common) continue;
    scored.push({ l, s: common / new Set([...topics, ...l.topics]).size + overlap(words, wordsOf(l.theySaid)) });
  }
  scored.sort((a, b) => b.s - a.s || ms(b.l.at) - ms(a.l.at));
  const out = [];
  const seen = new Set();
  for (const { l } of scored) {
    const key = (l.weSaid || l.note).toLowerCase().replace(/[^a-z]+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(l);
    if (out.length >= max) break;
  }
  return out;
}

/** lessonsText(picked) → the block for the prompt, or "". */
export function lessonsText(picked = []) {
  if (!picked.length) return "";
  return "HOW THE OWNER CORRECTED REPLIES TO TEXTS LIKE THIS ONE (other people, other houses: take the manner, never a fact, " +
    "and every rule above still wins):\n" +
    picked.map((l) => [
      `They said: "${l.theySaid}"`,
      l.notThis ? `A draft he turned down: "${l.notThis}"` : "",
      l.weSaid ? `He sent: "${l.weSaid}"` : "",
      l.note ? `His note: ${l.note}` : "",
    ].filter(Boolean).join("\n")).join("\n\n");
}
