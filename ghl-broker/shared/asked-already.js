// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// asked-already.js — a question they've already answered.
//
// The 2026-12-12 audit: an agent listed the rooms that needed redoing and
// the price the seller would take, and the reply was "What's it actually need, the big stuff like roof or
// foundation, or mostly cosmetic?" It is the clearest tell that nobody read
// the text, and 8 of the 51 replies the bot sent that week were the canned
// line that asks it.
//
// One rule: a kind of question (the price, the work, the timing, whether it's
// empty, the address) isn't asked when their own words already answer it,
// either in what they've said since our last text, or in what they said after
// the last time we asked. Their answer on one house is not an answer on
// another, so talk of a second house switches the older half off.
//
// Pure. It only adds a hold, and the one redraft (reply-agent.js
// redraftOnGate) is told which question to drop.

import { flipRead, saysTurnkey } from "./flip-read.js";
import { asksForAddress, streetMentions } from "./mentioned-houses.js";

const splitSentences = (t) => String(t || "").split(/(?<=[.!?\n])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

// What each kind of question looks like in our words. Asking whether there's
// room under their number, or what they'd take below it, is a different
// question from what the number is (NOT_THE_PRICE).
const ASKS = {
  price: /\bhoping\s+(?:to\s+(?:get|net|see|walk\s+away)|for)\b|\b(?:what|how\s+much)\b(?:(?!\bhow\s+(?:soon|fast)\b)[^?]){0,45}\b(?:seller|owner|they|she|he)(?:'s|'d|\s+would|\s+is|\s+are)?\b[^?]{0,15}\b(?:want|wants|asking|looking\s+(?:for|to\s+get)|take|need\s+to\s+(?:get|net))\b|\bwhat(?:'s|\s+is|\s+are)\s+(?:the|their|his|her|your)\s+(?:seller'?s?\s+)?(?:asking\s+price|price(?:\s+expectations?)?|number|ask)\b/i,
  work: /\bwhat(?:'s|\s+does|\s+do|\s+would|\s+kind\s+of|\s+all)?\s+(?:it|the\s+(?:house|place|property|home)|that\s+one|this\s+one|work\s+does\s+it)\b[^?]{0,25}\bneeds?\b(?!\s+to\s+(?:get|net|see|be|sell|close))|\bwhat\s+(?:kind\s+of\s+)?work\s+does\b|\b(?:big[\s-]ticket|big\s+(?:stuff|repairs|items)|real\s+repairs|cosmetic|refresh|roof|foundation)\b[^?]{0,60}\bor\b|\bwhat\s+(?:shape|condition)\b|\bhow(?:'s|\s+is)\s+the\s+condition\b/i,
  timing: /\bhow\s+(?:soon|fast|quick(?:ly)?)\b|\btime\s*(?:line|frame)\b|\bwhen\s+(?:do|does|would|are|is)\s+(?:the\s+)?(?:seller|owner|they|she|he)\b/i,
  occupancy: /\b(?:is|are)\s+(?:it|the\s+(?:house|place|property)|they|anyone)\b[^?]{0,25}\b(?:vacant|empty|occupied|living|lived\s+in|rented)\b|\b(?:vacant|empty)\s+or\b/i,
};
const NOT_THE_PRICE = /\b(?:any\s+room|flexib\w*|come\s+down|lower|below|under\s+(?:that|the|their|ask|list)|less\s+than|firm|wiggle|counter|quick\s+(?:sale|close)|as-?is|instead|actually\s+(?:take|accept|net)|lowest|bottom)\b/i;

// What answers it, in theirs. A sentence that is itself a question answers
// nothing ("what would you pay, 400?").
const MONEY = String.raw`(?:\$\s?\d[\d,.]*\s?[kKmM]?|\b\d{3}\s?[kK]\b|\b\d{1,3},\d{3}\b|\b\d\.\d{1,2}\s?(?:m|mil|million)\b|\b(?:low|mid|high|upper)[\s-]+\d{3}s?\b|\b[1-9]\d{2}\b(?!\s+\d|\s*(?:sq|sf|feet|ft|units?|acres?|days?|houses?|miles?|\w+\s+(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|way|pl|place|ct|court)\b)))`;
// Their number, not the list price: "listed at 525" is where they started, and
// what the seller is hoping for is still worth asking.
const WANTS = String.raw`(?:wants?|wanting|hoping|hopes?|takes?|accept|gets?|needs?|looking\s+(?:for|to\s+(?:get|net))|bottom(?:\s+line)?|firm\s+at|at\s+least|minimum|nets?|happy\s+with|go\s+for|sell\s+(?:for|at|it\s+for|(?:it|the\s+\w+)\s+for)|let\s+it\s+go\s+for|price\s+(?:around|of|is))`;
const PRICE_SAID = new RegExp(String.raw`\b${WANTS}\s+(?:[\w'-]+\s+){0,5}?${MONEY}|${MONEY}\s*(?:is\s+)?(?:firm|minimum|or\s+better|(?:is\s+)?(?:the|their|his|her)\s+(?:number|bottom|floor)|would\s+(?:do|get)\s+it)\b|\bpurchase(?:\s+price)?\s+(?:is\s+)?(?:set\s+)?(?:at\s+)?${MONEY}|${MONEY}\s+purchase\b|^\s*(?:probably\s+|maybe\s+|i'?d\s+say\s+)?(?:around|about|roughly|somewhere|in\s+the)\s+(?:the\s+|around\s+)?${MONEY}`, "i");
const NOT_THEIR_PRICE = /\b(?:won'?t|wouldn'?t|never|can'?t|could\s+(?:go|sell|get|be)|you(?:'d|\s+could|\s+can)|list(?:ed|ing)?|arv|value[ds]?|comps?|sold|appraised?|zestimate|owe[sd]?|payoff|mortgage|repairs?|rehab|worth|fixed\s+up|bought|paid|purchased|rent(?:s|ed)?|roof|budget|remodel|april|may|on\s+paper|more\s+than)\b/i;
// A time beside what the seller does with it: "needs to close by the end of
// January", "no rush". A time on its own is usually about something else.
const A_TIME = String.raw`(?:asap|right\s+away|immediately|quick(?:ly)?|fast|(?:this|next)\s+(?:coming\s+)?(?:week|month|year)|(?:by|before|after|until|in|within|early|late|mid|end\s+of|beginning\s+of)\s+(?:the\s+)?(?:(?:end|middle|first)\s+of\s+(?:the\s+)?)?(?:next\s+(?:week|month|year)|week|month|year|spring|summer|fall|winter|holidays|new\s+year|january|february|march|april|may|june|july|august|september|october|november|december)|\d+[\s-]+(?:to\s+\d+\s+)?(?:day|week|month)s?)`;
const SELLERS_MOVE = String.raw`(?:(?:needs?|wants?|has|have|hoping|looking|would\s+like|prefers?)\s+(?:it\s+)?(?:to\s+)?(?:be\s+)?(?:close[ds]?|closing|move|moved|be\s+out|out|sell|sold|gone|done))`;
const TIMING_SAID = new RegExp(String.raw`\b${SELLERS_MOVE}\b[^.?!\n]{0,30}?\b${A_TIME}\b|\b(?:seller|owner|they|she|he)\b[^.?!\n]{0,30}\b(?:no|not\s+in\s+(?:a|any))\s+(?:rush|hurry)\b|^\s*no\s+(?:rush|hurry)\b[^.?!\n]{0,20}\b(?:on\s+their|seller|for\s+them)\b|\bflexible\s+on\s+(?:timing|close|closing|the\s+close|time)\b`, "i");
const OCCUPANCY_SAID = /\b(?:it'?s|it\s+is|house\s+is|home\s+is|place\s+is|property\s+is|currently|sitting)\s+(?:\w+\s+){0,2}(?:vacant|empty|occupied|rented|tenant)\b|^\s*(?:vacant|empty|occupied)\b|\b(?:tenants?|seller|owner|family)\s+(?:is\s+|are\s+)?(?:still\s+|currently\s+)?(?:living|lives?)\s+(?:there|in\s+it)\b|\bnot\s+living\s+there\b|\bnobody\s+(?:lives|living)\b|\btenant[\s-]occupied\b/i;
// The work, said plainly enough that the canned question adds nothing: two
// items named, "it's all cosmetic", or turnkey. One trouble on its own ("it's
// an estate", "flooding downstairs") still leaves something to ask. "It could use
// some updating" is the vague answer that question exists for (flip-read.js).
const WORK_ITEMS = [/\broof\w*\b/i, /\bfloor\w*\b|\bcarpets?\b/i, /\bpaint\w*\b/i, /\bkitchens?\b/i, /\bbath\w*\b|\btub\b|\bshower\b/i, /\bwindows?\b/i, /\bsiding\b|\bfascia\b/i,
  /\bplumbing\b|\bpipes?\b|\bsewer\b|\bseptic\b/i, /\belectric\w*\b|\bwiring\b|\bpanel\b/i, /\bfurnace\b|\bhvac\b|\bboiler\b|\bheat(?:ing|er)?\b/i, /\bfoundation\b|\bstructur\w+\b/i, /\bdecks?\b/i, /\blaundry\b/i, /\bdrywall\b|\binsulation\b/i];
const WORK_WORD = /\bneeds?\b|\bremodel\b|\breplac\w+\b|\bredo(?:ne)?\b|\bgut\w*\b|\boriginal\b|\bdated\b|\bminimum\b|\bwork\b|\bpull(?:ed)?\s+out\b|\btook\s+out\b|\bupdat(?:es|ing)\b/i;
const ALL_COSMETIC = /\b(?:all|mostly|just|only|purely|strictly|it'?s)\s+(?:really\s+)?cosmetics?\b/i;
// "A brand new septic and a newer roof" names what's done, not what's left.
const DONE_SENTENCE = /\b(?:brand\s+new|newer|just\s+(?:had|been)|(?:was|were|been|had\s+the\s+\w+)\s+(?:just\s+)?(?:replaced|painted|updated|redone|upgraded)|could\s+be|if\s+(?:it|you))\b/i;
const workSaid = (text) => {
  const all = splitSentences(text).filter((s) => !s.endsWith("?"));
  const firm = all.filter((s) => !/\bif\b/i.test(s)).join("\n");
  if (saysTurnkey(firm) || ALL_COSMETIC.test(firm)) return true;
  const left = all.filter((s) => WORK_WORD.test(s) && !DONE_SENTENCE.test(s)).join("\n");
  return WORK_ITEMS.filter((re) => re.test(left)).length >= 2;
};

const said = {
  price: (s) => PRICE_SAID.test(s) && !NOT_THEIR_PRICE.test(s),
  timing: (s) => TIMING_SAID.test(s) && !/\byou(?:'d|'ll|\s+(?:would|will|need|have))\b/i.test(s),
  occupancy: (s) => OCCUPANCY_SAID.test(s),
};

/** asksFor(reply) → the kinds of question a text of ours asks: "price", "work", "timing", "occupancy". */
export function asksFor(reply = "") {
  const out = new Set();
  for (const s of splitSentences(reply)) {
    if (!s.includes("?")) continue;
    for (const [kind, re] of Object.entries(ASKS)) {
      if (!re.test(s)) continue;
      if (kind === "price" && NOT_THE_PRICE.test(s)) continue;
      // What it would cost is its own question, and its own gate.
      if (kind === "work" && !/\bcosmetic|\bbig/i.test(s) && /\b(?:run|budget|cost|worth|value)\b/i.test(s)) continue;
      // "Anything else that needs work?" asks for another house.
      if (kind === "work" && /\b(?:anything|any\s+(?:other|more)|something|got\s+any|have\s+any|what\s+else|else)\b/i.test(s)) continue;
      out.add(kind);
    }
  }
  return [...out];
}

/** answersIn(text) → the kinds their words answer. */
export function answersIn(text = "") {
  const out = new Set();
  // The work is read off everything they said: a list runs over texts.
  if (workSaid(text)) out.add("work");
  for (const s of splitSentences(text)) {
    if (s.endsWith("?")) continue;
    for (const [kind, fn] of Object.entries(said)) if (fn(s)) out.add(kind);
  }
  return [...out];
}

const LINE_RX = /^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\]\s+(US|THEM)\s+(\w+)\b[^:]*:\s?(.*)$/;
/** turnsIn(transcript) → [{ at, who: "us" | "them", text }], oldest first, texts and emails only. */
export function turnsIn(transcript = "") {
  const out = [];
  for (const line of String(transcript || "").split("\n")) {
    const m = LINE_RX.exec(line);
    if (!m) { if (out.length && line.trim() && !line.startsWith("[")) out.at(-1).text += `\n${line.trim()}`; continue; }
    if (/^call/i.test(m[4]) || !m[5].trim()) continue;
    out.push({ at: `${m[1]}T${m[2]}:00Z`, who: m[3] === "US" ? "us" : "them", text: m[5].trim() });
  }
  return out;
}

// How far back an answer still counts as the last word on it.
export const ANSWER_DAYS = 21;
// Told us before we ever asked: a short window, since nothing ties it to our question.
const UNASKED_DAYS = 3;
const WORDS = { price: "what the seller wants", work: "what it needs", timing: "the seller's timing", occupancy: "whether it's empty" };
const newHouse = (t) => streetMentions(t).length > 0 || /https?:\/\/|\banother\s+(?:one|house|property|listing)\b|\b(?:new|different)\s+(?:one|house|property|listing)\b/i.test(t);

/**
 * askedAlready({ reply, transcript, inbound, now }) → [kind]
 *
 * The kinds our reply asks that they've already answered: in everything since
 * our last text (`inbound`), or after the last time we asked it, at most
 * ANSWER_DAYS ago with no new house named by either side since. Two or more
 * houses in their newest words: nothing is said, since the answer may be
 * about the other one.
 */
export function askedAlready({ reply = "", transcript = "", inbound = "", now = Date.now() } = {}) {
  const asks = asksFor(reply);
  if (!asks.length) return [];
  const theirs = String(inbound || "");
  if (streetMentions(theirs).length + (theirs.match(/https?:\/\//g) || []).length > 1) return [];
  const fresh = new Set(answersIn(theirs));
  const out = new Set(asks.filter((k) => fresh.has(k)));
  // Asking where a house is means it's a new one: the older answers were about another.
  if (newHouse(theirs) || asksForAddress(reply)) return [...out];
  const turns = turnsIn(transcript).filter((t) => now - Date.parse(t.at) <= ANSWER_DAYS * 86400000);
  for (const kind of asks) {
    if (out.has(kind)) continue;
    let asked = -1;
    turns.forEach((t, i) => { if (t.who === "us" && asksFor(t.text).includes(kind)) asked = i; });
    const after = asked >= 0 ? turns.slice(asked + 1) : turns.filter((t) => now - Date.parse(t.at) <= UNASKED_DAYS * 86400000);
    const answeredAt = after.findIndex((t) => t.who === "them" && answersIn(t.text).includes(kind));
    if (answeredAt < 0) continue;
    if (after.slice(answeredAt).some((t) => newHouse(t.text))) continue;
    out.add(kind);
  }
  return [...out];
}

export const ASKED_ALREADY_RX = /^the draft asks .+ they already told us\b/;
/** askedAlreadyFlags(args) → [flag] | [], the correction the redraft reads (under its 200-character clip). */
export function askedAlreadyFlags(args = {}) {
  const kinds = askedAlready(args);
  if (FLEX_ASK.test(args.reply || "") && String(args.reply || "").includes("?") && firmPriceKnown(args))
    return ["the draft asks about flexibility, and they already told us the price is firm — acknowledge it and answer the latest request"];
  if (!kinds.length) return [];
  const what = kinds.map((k) => WORDS[k]).join(" and ");
  return [`the draft asks ${what}, and they already told us — use what they said, and ask only for something still missing, or ask nothing`];
}


// Send only fixed, property-scoped cues to the prompt. Never promote incoming
// message text into instructions. Keep asking price and flexibility distinct.
const FIRM = /\b(?:no (?:more |real )?(?:wiggle room|room to (?:move|negotiate)|flexibility)|(?:price|seller|owner|they|we)(?:'s| is| are|'re)? (?:pretty |very )?firm|(?:won't|will not|can't|cannot) (?:budge|come down|go (?:any )?lower))\b/i;
const FLEX_ASK = /\b(?:wiggle room|flexib(?:le|ility)|room (?:to|on)|move on (?:the )?price|come down|negotiable|how firm|is (?:that|the price|it) firm)\b/i;
export function firmPriceKnown({ transcript = "", inbound = "", now = Date.now() } = {}) {
  const texts = [String(inbound || ""), ...turnsIn(transcript)
    .filter(t => t.who === "them" || newHouse(t.text))
    .filter(t => Date.parse(t.at) <= now && now - Date.parse(t.at) <= ANSWER_DAYS*86400000)
    .reverse().map(t => t.text)];
  for (const text of texts) {
    if (newHouse(text) || /\b(?:open to|flexible|changed|reduced|price drop|will consider|may consider|might consider|not firm|now willing)\b/i.test(text)) return false;
    if (!text.includes("?") && FIRM.test(text)) return true;
  }
  return false;
}

export function agentAnswerCue(input = {}) {
  const text = String(input.inbound || "");
  if (streetMentions(text).length + (text.match(/https?:\/\//g) || []).length > 1)
    return "Several properties may be involved. Match each answer to its address. Clarify only the ambiguous property before quoting.";
  const facts = answersIn(text).map(k => WORDS[k]).filter(Boolean);
  if (firmPriceKnown(input)) facts.push("their firm position on price");
  if (!facts.length) return "";
  return "Use what the agent already gave you about " + facts.join(", ") +
    ". Answer their latest request first. Ask only for missing information that changes the decision. Do not promise a price or timing without a confirmed task.";
}
