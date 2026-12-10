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
// Proof of funds, a signature, disclosures, the PSA, an addendum and an
// agreement are Matt's: what he signs, sends or commits to. A reply to an
// agent whose text, or whose own words, is about one of them waits for him,
// whatever the intent. evaluateReplyGates (ghl-broker/reply-agent.js) reads
// paperHoldFlags; the hold is never rewritten (redraftOnGate) and no guard or
// audit releases it. It only ever adds a hold.
//
// Pure.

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
  },
  {
    topic: "an addendum",
    rx: [/\baddend(?:um|a|ums)\b/i],
  },
  {
    topic: "an agreement",
    rx: [/\bagreements?\b/i],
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
const NOT_OUR_PAPER = [
  /\b(?:tenants?'?|lease|leasing|rental|rent|listing|management)\s+(?:agreements?|contracts?)(?:\s+(?:is|was|were|are|has\s+been|have\s+been))?(?:\s+(?:already|just))?(?:\s+signed)?/gi,
  /\b(?:signed|signing)\s+(?:a\s+new\s+|a\s+|the\s+|their\s+)?(?:lease|tenant\s+agreement|rental\s+agreement|listing\s+agreement)s?\b/gi,
  /\blease\s+(?:is\s+|was\s+)?signed\b/gi,
];

/** paperTopicsIn(text, { ours }) → the kinds of paper the text is about, in PAPER_TOPICS order. */
export function paperTopicsIn(text = "", { ours = false } = {}) {
  let t = String(text || "");
  if (ours) t = t.replace(OUR_WRITE_UP_ASK, " ");
  for (const rx of NOT_OUR_PAPER) t = t.replace(rx, " ");
  if (!t.trim()) return [];
  return PAPER_TOPICS.filter(({ rx }) => rx.some((re) => re.test(t))).map(({ topic }) => topic);
}

export const PAPER_HOLD_PREFIX = "paper is yours to answer";
export const PAPER_HOLD_RX = /^paper is yours to answer\b/;
const andList = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * paperHoldFlags({ reply, inbound }) → [flag] | []
 *
 * Their newest text, or our reply, is about proof of funds, a signature,
 * disclosures, the PSA, an addendum or an agreement. An empty reply sends
 * nothing, so it holds nothing.
 */
export function paperHoldFlags({ reply = "", inbound = "" } = {}) {
  if (!String(reply || "").trim()) return [];
  const theirs = paperTopicsIn(inbound);
  const ours = paperTopicsIn(reply, { ours: true });
  if (!theirs.length && !ours.length) return [];
  const said = [
    theirs.length ? `their text is about ${andList(theirs)}` : "",
    ours.length ? `the draft talks about ${andList(ours)}` : "",
  ].filter(Boolean).join("; ");
  return [`${PAPER_HOLD_PREFIX}: ${said} — proof of funds, signing, disclosures, the PSA, an addendum or an agreement never go on their own`];
}
