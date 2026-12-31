// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// standing-lines.js — Matt's own answer to a question the bot never answers for him.
//
// Matt, 2026-12-30: "i want the app and system to run by itself". Some texts stay his whatever the
// bot drafts: proof of funds, paper to sign, a commission, a list-back, "do you wholesale", a yes
// on a house we passed on. Each held reply waited for him to type much the same thing. A standing
// line is that answer, written once by him and sent by the machine in place of the bot's draft:
// once a person, only when that question is the one thing holding the reply, and then he is told.
//
// Every line ships off, and the words here are a first draft for him to edit before he turns one
// on (settings.conversationAi.standingLines). A counter above our number has no line: the machine
// already answers it with our number, held (counterHold, reply-agent.js).
//
// Pure. reply-agent.js decides whether one goes; this says which question it is and whose flag it answers.

// No imports: conversation-ai.js reads this for its defaults, and paper-topics.js reads
// conversation-ai.js. The two flags below are copies; standing-lines.test.mjs holds them to the originals.
const PAPER_HOLD_RX = /^paper is yours to answer\b/;                    // shared/paper-topics.js
const WHOLESALE_ASK_FLAG = "they asked if we wholesale: your answer";   // shared/partner-terms.js

export const STANDING_LINES = Object.freeze(["proofOfFunds", "paper", "commission", "listBack", "wholesale", "afterPass"]);
export const STANDING_LINE_MAX = 320;
export const STANDING_EVENT = "standing_line_sent";

// What the settings page calls each one, and what Slack says went.
export const STANDING_LINE_LABEL = Object.freeze({
  proofOfFunds: "They ask for proof of funds",
  paper: "They send paper to sign, or ask about it",
  commission: "They ask about a commission or a referral fee",
  listBack: "They ask to list it back",
  wholesale: "They ask if we wholesale",
  afterPass: "They say yes, or answer our ask, on a house we passed on",
});
export const STANDING_LINE_ABOUT = Object.freeze({
  proofOfFunds: "proof of funds", paper: "paper to sign", commission: "a commission", listBack: "a list-back",
  wholesale: "whether we wholesale", afterPass: "a house we passed on",
});

// First drafts, for Matt to rewrite. None is sent until he switches its line on.
export const STANDING_LINE_DEFAULTS = Object.freeze({
  proofOfFunds: { enabled: false, text: "Sure. Proof of funds goes out with our written offer once we have a number that works for the seller." },
  paper: { enabled: false, text: "Thanks, I have it. I'll read through it and come back to you on it." },
  commission: { enabled: false, text: "If you write it up and represent us on it, the buyer side is yours." },
  listBack: { enabled: false, text: "Open to it. Let's get this one tied up first and then sort out the listing side." },
  wholesale: { enabled: false, text: "" },
  afterPass: { enabled: false, text: "Good to hear. Let me make sure that number still works on our side and I'll come right back to you." },
});

/** normalizeStandingLines(raw) → every key, { enabled, text }. A line with no words is off. */
export function normalizeStandingLines(raw) {
  const out = {};
  for (const key of STANDING_LINES) {
    const v = raw && typeof raw === "object" ? raw[key] : null;
    const text = String(typeof v?.text === "string" ? v.text : STANDING_LINE_DEFAULTS[key].text).replace(/\s+/g, " ").trim().slice(0, STANDING_LINE_MAX);
    out[key] = { enabled: v?.enabled === true && text !== "", text };
  }
  return out;
}

/**
 * standingKeysFor({ draft, afterPass, paperTopics }) → the standing questions their text raises.
 *
 * `draft.asksWholesale` and `draft.partnerTerms` are the reads reply-agent.js already made;
 * `afterPass` is a yes, or an answer to our own ask, on a house we passed on; `paperTopics` is
 * theirPaperTopics over what they wrote. More than one key is more than one question: Matt's.
 * "other" is a partner offer no line answers.
 */
// An offer to represent us sits beside a commission ask without being a second question.
const PARTNER_KINDS_ANSWERED = new Set(["list_back", "referral_fee", "buyer_agent"]);

export function standingKeysFor({ draft = null, afterPass = false, paperTopics = [] } = {}) {
  const keys = [];
  if (afterPass) keys.push("afterPass");
  if (draft?.asksWholesale) keys.push("wholesale");
  const terms = draft?.partnerTerms;
  const kinds = Array.isArray(terms?.kinds) && terms.kinds.length ? terms.kinds : terms?.kind ? [terms.kind] : [];
  if (kinds.includes("list_back")) keys.push("listBack");
  if (kinds.includes("referral_fee")) keys.push("commission");
  // Their deal list, or buying themselves: no line answers that, so it counts as a second question.
  if (kinds.some((k) => !PARTNER_KINDS_ANSWERED.has(k))) keys.push("other");
  const topics = (paperTopics || []).filter(Boolean);
  if (topics.length) keys.push(topics.every((t) => t === "proof of funds") ? "proofOfFunds" : "paper");
  return keys;
}

const PARTNER_TERMS_FLAG_RX = /partner terms are yours to answer$/;
const WHOLESALE_WORDS_RX = /whether we wholesale or assign is yours to answer|how we exit and what we make never goes to an agent/;

/**
 * answeredBy(key, flag) → whether this hold is the question the line answers.
 * His answer to "do you wholesale" may use the words the bot never may.
 */
export function answeredBy(key, flag = "") {
  const f = String(flag || "");
  if (key === "proofOfFunds" || key === "paper") return PAPER_HOLD_RX.test(f);
  if (key === "commission" || key === "listBack") return PARTNER_TERMS_FLAG_RX.test(f);
  if (key === "wholesale") return f === WHOLESALE_ASK_FLAG || WHOLESALE_WORDS_RX.test(f);
  return false;
}

/** standingLineFor(lines, key) → { key, text } when that line is on and has words, else null. */
export function standingLineFor(lines, key) {
  const line = normalizeStandingLines(lines)[key];
  return line?.enabled ? { key, text: line.text } : null;
}
