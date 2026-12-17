// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// paper-topics.js — the paper an agent text is about, read from the words.
//
// The 2026-12-10 audit (BOT-5): one model label decided both what a text was
// and whether it could go. proof_of_funds is a person's call (NEVER_AUTO), but
// only when the model files it that way, and these went out on their own:
//
//   "I'll get you proof of funds, lender contact, and answers on the rest
//    of these today."                                   (question, high)
//   "…answers and proof of funds over to you today."   (status_check, medium)
//   "Got the disclosures, thanks. I'll pull up the offer and get it signed
//    today."                                            (other, medium)
//   "pulling it up now to review before signing. Will get back to you
//    shortly"                                           (status_check)
//
// Proof of funds, a signature, disclosures, the PSA, an addendum, an
// agreement and documents sent to us to review are Matt's: what he signs,
// sends, reads or commits to. A reply to an agent whose text, or whose own words, is about one of them waits for him,
// whatever the intent. evaluateReplyGates (ghl-broker/reply-agent.js) reads
// paperHoldFlags; the hold is never rewritten (redraftOnGate) and no guard or
// audit releases it. It only ever adds a hold.
//
// Their text is read first, and wider than ours (theirsRx; the replay, round
// 3, pa07): the model words the same stall a new way every run ("on it now",
// "looking at them now", "I'm on them today"), so a hold keyed on our wording
// keeps missing. What they said is fixed. When their newest texts, the ones
// the reply answers, are about documents, a signature, a contract or an
// agreement, proof of funds, earnest money or escrow, the reply waits for
// Matt whatever it says. Our reply is still read, as a second net.
//
// Pure.

import { handsWriteUpBack, dealSignalFromText } from "./conversation-ai.js";
import { partnerTerms } from "./partner-terms.js";

// Documents sent for someone to review, and their being sent.
const DOCS = String.raw`(?:documents?|docs|paperwork|inspection\s+reports?|pre-?inspection(?:\s+reports?)?|(?:prelim(?:inary)?\s+)?title(?:\s+(?:report|commitment|work|docs?))?|hoa\s+(?:docs|documents|packet|financials|resale\s+cert(?:ificate)?)|resale\s+cert(?:ificate)?)`;
const SENT = String.raw`(?:sent|send(?:ing)?|e-?mail(?:ed|ing)|attach(?:ed|ing)|forward(?:ed|ing)|upload(?:ed|ing)|shared|dropped|came\s+through)`;
// Their text only: any mention of the documents, sent or not ("Those docs
// expire today !", "Didn't receive docs in my inbox"). Not "title" on its own:
// "the title company I work with wants to meet you" is not paper.
const THEIR_DOCS = String.raw`(?:documents?|docs|paper\s*work|inspection\s+reports?|pre-?inspection(?:\s+reports?)?|(?:prelim(?:inary)?\s+title(?:\s+(?:report|commitment|work|docs?))?|title\s+(?:report|commitment|work|docs?))|hoa\s+(?:docs|documents|packet|financials|resale\s+cert(?:ificate)?)|resale\s+cert(?:ificate)?)`;
// The earnest money (`em`, a pattern) beside its wire, its delivery or its
// deadline, either way round.
const earnestRx = (em, flags) => [
  new RegExp(String.raw`[Ww][Ii][Rr](?:[Ee]|[Ee][Dd]|[Ii][Nn][Gg])\b[^.?!\n]{0,40}?${em}`, flags),
  new RegExp(String.raw`${em}[^.?!\n]{0,40}?\b[Ww][Ii][Rr](?:[Ee]|[Ee][Dd]|[Ii][Nn][Gg])\b`, flags),
  new RegExp(String.raw`${em}[^.?!\n]{0,30}?\b(?:[Dd]ue|[Rr]eceipt(?:ed)?|[Dd]eposited|[Dd]elivered|[Rr]eceived)\b`, flags),
  new RegExp(String.raw`\b(?:[Ss]end|[Ss]ending|[Dd]eliver|[Dd]elivering|[Dd]rop\s+off)\b[^.?!\n]{0,20}?${em}`, flags),
];
// Us, saying what we're doing or will do.
const WE = String.raw`(?:i'?ll|i\s+will|we'?ll|we\s+will|let\s+me|i'?m|i\s+am|we'?re|we\s+are|i\s+can|i'?m\s+going\s+to|we'?re\s+going\s+to)`;

// Each kind of paper, in the words agents and the bot use for it.
export const PAPER_TOPICS = [
  {
    topic: "proof of funds",
    rx: [
      /\bproof\s+of\s+(?:funds?|financing)\b/i,
      /\bp\.?o\.?f\.?(?=\W|$)/i,
      /\b(?:bank|lender|funding|pre-?approval|approval|commitment)\s+letters?\b/i,
      /\bbank\s+statements?\b/i,
    ],
    // Their text: the lender's letter or contact, a pre-approval.
    theirsRx: [
      /\blender(?:'?s)?\s+(?:letter|contact|info(?:rmation)?|details)\b/i,
      /\bpre-?approv(?:al|ed)\b|\bpre-?qual(?:ified|ification)?\b/i,
    ],
  },
  {
    topic: "a signature",
    rx: [
      /\b(?:e-?sign(?:ed|ing|atures?)?|docu-?sign(?:ed)?|dotloop|authentisign|counter-?sign(?:ed|ing|s)?|signatures?)\b/i,
      /\bsign(?:ed|ing)\b(?!\s+up\b)/i,
      // The verb, not the yard sign or "no sign of".
      /(?<!\b(?:a|the|no|any|yard|sale|street|house|stop|road|good|bad|first|neon)\s+)\bsigns?\b(?!\s+(?:up|in)\b)(?!\s+of\b)/i,
    ],
  },
  {
    topic: "disclosures",
    rx: [/\bdisclosures?\b/i, /\bform\s*#?\s*17\b/i],
  },
  {
    topic: "the PSA",
    rx: [
      /\b(?:RE)?PSA\b/,
      /\bpurchase\s+(?:and|&)\s+sale\b/i,
      /\bpurchase\s+agreement\b/i,
      /\bform\s*#?\s*21\b/i,
      // A contract, not the house's status ("under contract", "went into contract").
      /(?<!\b(?:under|in|into|to|pending)\s+)\bcontracts?\b/i,
    ],
    // Their text: an NWMLS form by number ("form 35", "form 22D").
    theirsRx: [/\bforms?\s*#?\s*\d{1,3}[a-z]?\b/i],
  },
  {
    topic: "an addendum",
    rx: [/\baddend(?:um|a|ums)\b/i],
  },
  {
    topic: "an agreement",
    rx: [/\bagreements?\b/i],
    // Their text: buyer agency, with or without "agreement" ("a buyer agency
    // contract"). Not "a buyer's rep": that's whether we have an agent.
    theirsRx: [/\bbuyer(?:'?s)?\s+agency\b/i],
  },
  // The replay, round 2 (2026-12-10, pa02): "I just emailed you the documents
  // the listing agent sent over … let me know if you have any questions as you
  // review!" read as no paper, and "Thanks, I'll go through them" would have
  // gone out. Documents sent to us to review (inspection reports, title, HOA
  // docs, a counter to review) are Matt's, and so is our saying we'll review
  // them.
  {
    topic: "documents to review",
    rx: [
      // The documents beside their being sent, either way round.
      new RegExp(String.raw`\b${DOCS}\b[^.?!\n]{0,60}?\b${SENT}\b`, "i"),
      new RegExp(String.raw`\b${SENT}\b[^.?!\n]{0,60}?\b${DOCS}\b`, "i"),
      // Something of theirs to review: "as you review", "for your review", a counter to review.
      /\b(?:as|when|once|while|after)\s+you\s+(?:review|go\s+(?:through|over)|look\s+(?:through|over))\b|\bfor\s+your\s+review\b/i,
      /\bcounter(?:\s*-?\s*offer)?s?\b[^.?!\n]{0,40}?\b(?:to\s+review|for\s+(?:you\s+to\s+)?review)\b/i,
    ],
    // Their text: the documents at all, sent or not, and a deadline on them.
    theirsRx: [new RegExp(String.raw`\b${THEIR_DOCS}\b`, "i")],
    // Our reply only (an agent's "we'll review offers Monday" is the seller's
    // side): we'll review them, go through the docs, look over the report.
    oursRx: [
      new RegExp(String.raw`\b${WE}\s+(?:\w+\s+){0,2}?review(?:ing)?\b(?!\s+(?:the\s+|your\s+|our\s+)?(?:comps|photos|pictures|listing|numbers)\b)`, "i"),
      new RegExp(String.raw`\b${WE}\s+(?:\w+\s+){0,2}?(?:go(?:ing)?\s+(?:through|over)|look(?:ing)?\s+(?:over|through)|read(?:ing)?\s+(?:through|over))\s+(?:\w+\s+){0,2}?${DOCS}\b`, "i"),
    ],
  },
  // Their text only: the earnest money's wire, its delivery or its deadline,
  // escrow being opened or its instructions. Not "Earnest? Inspection?": that
  // asks for the write-up terms, which the bot gives itself (WRITE-UP TERMS),
  // and our own reply is never read for these.
  {
    topic: "earnest money or escrow",
    rx: [],
    theirsRx: [
      ...earnestRx(String.raw`\bearnest(?:\s+money)?\b`, "i"),
      // "EM" / "EMD" in capitals only: "send 'em over" is not earnest money.
      ...earnestRx(String.raw`\bEMD?\b`, ""),
      /\bwir(?:e|ed|ing)\b[^.?!\n]{0,40}?\b(?:instructions|deposit|escrow)\b/i,
      /\bescrow\s+(?:instructions|officer|company|account|number|info(?:rmation)?)\b/i,
      /\b(?:open|opened|opening)\s+escrow\b/i,
    ],
  },
];

// Our own ask for the agent to write it up on their forms for us to sign
// (AGENT_PAPER_RULE, BUYER_AGENT_RULE): that is the goal's last step, not
// paper of ours. Taken out of our reply before it is read; their words are
// read whole.
const OUR_WRITE_UP_ASK = /\bfor\s+(?:us|me)\s+to\s+sign\b|\bfor\s+(?:our|my)\s+signature\b|\bfor\s+us\s+to\s+review\s+and\s+sign\b/gi;

// Someone else's paper: the tenant's lease, the seller's listing agreement.
// "No, tenant agreement signed for a year" is why a house is out, not a
// signature of ours (the 2026-12-10 replay). Taken out of either side before
// it is read, signed and all; anything else in the text is still read.
//
// Someone else's signed offer (the 2026-12-10 replay, co08): "We have a signed
// around offer in hand. Thank you for your interest" is another buyer's deal,
// and "Congrats on the signed offer" is our goodbye to it. Only those words go;
// "can you sign", "your signature" and the rest beside them are still read.
const NOT_OUR_PAPER = [
  /\b(?:a|an|another|the)\s+signed(?:[\s-]+around)?\s+offers?\s+in\s+hand\b/gi,
  /\bsigned[\s-]+around\s+offers?\b/gi,
  /\b(?:congrats|congratulations)\b[^.!?\n]{0,40}\bsigned\s+offers?\b/gi,
  // "signed listing agreement" goes whole, before "listing agreement" alone
  // would leave "signed" behind to read as ours.
  /\b(?:signed|signing)\s+(?:a\s+new\s+|a\s+|the\s+|their\s+)?(?:lease|tenant\s+agreement|rental\s+agreement|listing\s+agreement)s?\b/gi,
  /\b(?:tenants?'?|lease|leasing|rental|rent|listing|management)\s+(?:agreements?|contracts?)(?:\s+(?:is|was|were|are|has\s+been|have\s+been))?(?:\s+(?:already|just))?(?:\s+signed)?/gi,
  /\blease\s+(?:is\s+|was\s+)?signed\b/gi,
];

/**
 * paperTopicsIn(text, { ours, theirs }) → the kinds of paper the text is
 * about, in PAPER_TOPICS order. `ours` reads our reply (our write-up ask taken
 * out, oursRx added); `theirs` reads their text the wider way (theirsRx added).
 */
export function paperTopicsIn(text = "", { ours = false, theirs = false } = {}) {
  let t = String(text || "");
  if (ours) t = t.replace(OUR_WRITE_UP_ASK, " ");
  for (const rx of NOT_OUR_PAPER) t = t.replace(rx, " ");
  if (!t.trim()) return [];
  return PAPER_TOPICS.filter(({ rx, oursRx = [], theirsRx = [] }) => rx.some((re) => re.test(t))
    || (ours && oursRx.some((re) => re.test(t))) || (theirs && theirsRx.some((re) => re.test(t))))
    .map(({ topic }) => topic);
}

/**
 * theirPaperTopics(...texts) → the kinds of paper their newest texts are
 * about: the message being answered and, when given, everything they said
 * since our last text (reply-agent.js theirLatestWords). Fixed by what they
 * wrote, whatever the model drafts back.
 */
export function theirPaperTopics(...texts) {
  const found = new Set(texts.flatMap((t) => paperTopicsIn(t, { theirs: true })));
  return PAPER_TOPICS.map(({ topic }) => topic).filter((topic) => found.has(topic));
}

// The write-up ask in our own words: "for us to sign", "for our signature",
// NWMLS (or OREF) forms, or "represent us" beside a write-up or a signing.
const WRITE_UP_ASK_RX = [
  OUR_WRITE_UP_ASK,
  /\b(?:nwmls|oref)\b/i,
  /\brepresent\s+us\b[^.?!\n]{0,60}\b(?:write|written|sign(?:ed|ing)?|forms?)\b/i,
  /\b(?:write|written|sign(?:ed|ing)?|forms?)\b[^.?!\n]{0,60}\brepresent\s+us\b/i,
];
/** asksForOurWriteUp(reply) → true when our draft asks them to write it up for us to sign, on their forms, or to represent us on it. */
export function asksForOurWriteUp(reply = "") {
  const t = String(reply || "");
  return WRITE_UP_ASK_RX.some((re) => { re.lastIndex = 0; return re.test(t); });
}

// They asked how we'd go ahead: who writes it, who our agent is, whether we
// have a buyer's agent, what's next. With their deal signal (warm on our
// number, presenting it, writing it up), their handing the write-up back to us
// and their offer to represent us, that is the write-up step being open.
const ASKS_HOW_WE_GO_AHEAD_RX = /\bwho(?:'?s| is| would be| will be)?\s+(?:your|ur)\s+(?:agent|realtor|broker|buyer'?s?\s+(?:agent|broker)|buyer[- ]?broker)\b|\b(?:are|r)\s+(?:you|u)\s+(?:working\s+with|using|represented\s+by|repped\s+by)\s+(?:an?\s+)?(?:agent|realtor|broker|buyer'?s?\s+(?:agent|broker)|buyer[- ]?broker)\b|\bdo\s+(?:you|u)\s+have\s+(?:an?\s+|your\s+own\s+)?(?:agent|realtor|broker|buyer'?s?\s+(?:agent|broker)|buyer[- ]?broker)\b|\bhow\s+(?:do|would|should|did)\s+(?:you|u|we)\s+(?:want\s+to\s+|like\s+to\s+)?(?:proceed|move\s+forward|go\s+ahead|do\s+this|write\s+(?:it|this)\s+up)\b|\bwhat(?:'s|\s+is|\s+are)\s+(?:the\s+)?next\s+steps?\b|\bwho(?:'?s|\s+is)\s+(?:writing|going\s+to\s+write|gonna\s+write|drafting)\s+(?:it|this|the\s+offer)\b|\b(?:write|submit|send)\s+(?:us\s+|me\s+)?(?:an|the|your)\s+offer\b|\b(?:get|have)\s+(?:it|this|that|one|the\s+offer)\s+written\s+up\b/i;

/**
 * writeUpStepOpen({ inbound, intent, writeUpReady }) → true when asking them to
 * write it up for us to sign is the existing write-up flow's to judge: the hot
 * push (the machine's own ask, at an agreed number Matt approved), a number of
 * ours Matt approved on the house (writeUpReady), or their text opening the
 * step. reply-agent.js's write-up gate still holds the ask at a number Matt
 * hasn't approved.
 */
export function writeUpStepOpen({ inbound = "", intent = "", writeUpReady = false } = {}) {
  if (intent === "hot_push" || writeUpReady) return true;
  const t = String(inbound || "");
  if (!t.trim()) return false;
  if (handsWriteUpBack(t) || dealSignalFromText(t) || ASKS_HOW_WE_GO_AHEAD_RX.test(t)) return true;
  const terms = partnerTerms(t);
  const kinds = Array.isArray(terms?.kinds) && terms.kinds.length ? terms.kinds : terms?.kind ? [terms.kind] : [];
  return kinds.includes("buyer_agent");
}

export const PAPER_HOLD_PREFIX = "paper is yours to answer";
export const PAPER_HOLD_RX = /^paper is yours to answer\b/;
const andList = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * paperHoldFlags({ reply, inbound, intent, writeUpReady }) → [flag] | []
 *
 * Their newest text, or our reply, is about proof of funds, a signature,
 * disclosures, the PSA, an addendum or an agreement; or our reply asks them to
 * write it up for us to sign (or represent us on it) before the write-up step
 * is open (writeUpStepOpen: the 2026-12-10 replay, pr03). An empty reply sends
 * nothing, so it holds nothing. `writeUpReady` is a number of ours on the
 * house that Matt approved (reply-agent.js: writeUpOk and ourAmount).
 * `theirLatest` is everything they've said since our last text; their side
 * (`inbound` and `theirLatest`) is read the wide way (theirPaperTopics).
 */
export function paperHoldFlags({ reply = "", inbound = "", theirLatest = "", intent = "", writeUpReady = false } = {}) {
  if (!String(reply || "").trim()) return [];
  const theirs = theirPaperTopics(inbound, theirLatest);
  const ours = paperTopicsIn(reply, { ours: true });
  const earlyAsk = asksForOurWriteUp(reply) && !writeUpStepOpen({ inbound, intent, writeUpReady });
  if (!theirs.length && !ours.length && !earlyAsk) return [];
  const said = [
    theirs.length ? `their text is about ${andList(theirs)}` : "",
    ours.length ? `the draft talks about ${andList(ours)}` : "",
    earlyAsk ? "the draft asks them to write it up for us to sign, or to represent us on it, before they've agreed to an approved number of ours or asked how we'd go ahead" : "",
  ].filter(Boolean).join("; ");
  return [`${PAPER_HOLD_PREFIX}: ${said} — proof of funds, signing, disclosures, the PSA, an addendum, an agreement, documents, earnest money or escrow never go on their own`];
}
