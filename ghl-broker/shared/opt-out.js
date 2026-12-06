// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// opt-out.js — who the machine never texts or emails again.
//
// Matt, 2026-11-09: "anyone who opts out by text or email never gets another
// machine text or email, and I can still text them by hand." Until then each
// channel heard only itself: an agent who texted STOP still got the day-2
// intro email and the check-in emails (48 emails to 35 opted-out agents in
// three weeks), and a buyer who unsubscribed from email still got deal texts.
//
// One read, every machine send asks it: a STOP in GHL (SMS DND), an email
// unsubscribe (Email DND), a do-not-text tag, an `unsubscribed` event on the
// timeline, or an opt-out the reply agent handled. It decides only what the
// machine starts and what goes by itself. A person pressing Send is never
// stopped by it, and nothing here sets DND in GHL: that would block Matt's
// own texts too. Pure.

export const OPT_OUT_EVENT = "unsubscribed";
export const OPT_OUT_INTENT = "opt_out";
// The button on a held row: Matt's own word that it was an opt-out
// (ghl-broker/conversation-actions.js writes the event).
export const OPT_OUT_ACTION = "mark_opted_out";

const DND_STATUSES = new Set(["active", "permanent"]);

/**
 * dndOn(contact, channel) → true when GHL won't send on that channel
 *
 * A STOP keyword lands as `dndSettings.SMS.status: "permanent"` ("active" for
 * a manual DND) while the top-level `dnd` stays false (2026-09-16). The
 * top-level flag, when set, is every channel.
 */
export function dndOn(contact, channel = "sms") {
  if (!contact) return false;
  if (contact.dnd === true) return true;
  const key = channel === "email" ? "Email" : "SMS";
  return DND_STATUSES.has(String(contact.dndSettings?.[key]?.status || "").toLowerCase());
}

// Tags that mean "do not text", however they were spelled. A dead number
// (phone-dead) is out of every machine text too.
export const BLOCK_TAG_RX = /^(?:dnc|dnd|do[-\s]?not[-\s]?(?:contact|text|call)|opt(?:ed)?[-\s]?out|unsubscribed?|stop|wrong[-\s]?number|phone[-\s]?dead)$/i;

const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A tag pattern as the routing page writes them: exact, or with a `*`.
const tagMatches = (pattern, tag) => {
  const p = String(pattern || "").trim().toLowerCase();
  const t = String(tag || "").trim().toLowerCase();
  if (!p || !t) return false;
  return p.includes("*") ? new RegExp(`^${p.split("*").map(escapeRx).join(".*")}$`).test(t) : p === t;
};

/**
 * optOutTagsOf(conversationConfig) → the page's opt-out tags that mean an opt-out
 *
 * The opt-out writes its tags (`stop bot`, `dnc` on the starter), but a
 * bot-off tag is also yours to put on and take off by hand: it holds the
 * bot (and a queued deal text waits for your Send), it isn't a permanent
 * opt-out. Those stay with the bot-off rule.
 */
export function optOutTagsOf(config) {
  const off = config?.routing?.botOffTags || [];
  return (config?.optOut?.tags || []).map((t) => String(t || "").trim().toLowerCase())
    .filter((t) => t && !off.some((p) => tagMatches(p, t)));
}

/** The first tag that says do not text them: BLOCK_TAG_RX or one of `optOutTags`. */
export function optOutTag(tags = [], optOutTags = []) {
  for (const raw of tags || []) {
    const t = String(raw || "").trim();
    if (!t) continue;
    if (BLOCK_TAG_RX.test(t) || (optOutTags || []).some((p) => tagMatches(p, t))) return t;
  }
  return null;
}

const OPEN = new Set(["draft", "scheduled"]);
const stamp = (v) => (v ? String(v) : null);

/**
 * optedOut({ contact, tags, events, drafts, optOutTags }) → { via, at, tag? } | null
 *
 *   via  "sms_dnd" | "email_dnd" | "tag" | "event" | "draft" | "maybe"
 *
 * `contact` is the GHL contact (its dndSettings and tags), `tags` overrides
 * its tags, `events` the contact's timeline (any types; only `unsubscribed`
 * is read), `drafts` their reply drafts (any statuses). "draft" is an opt-out
 * the reply agent handled; "maybe" is a reply held for Matt because it may be
 * one ("Stop, not interested") — nothing the machine makes goes while it
 * waits, and it stops counting once he sends or dismisses it.
 */
export function optedOut({ contact = null, tags = null, events = [], drafts = [], optOutTags = [] } = {}) {
  if (dndOn(contact, "sms")) return { via: "sms_dnd", at: null };
  if (dndOn(contact, "email")) return { via: "email_dnd", at: null };
  const tag = optOutTag(tags ?? contact?.tags ?? [], optOutTags);
  if (tag) return { via: "tag", at: null, tag };
  const ev = (events || []).filter((e) => e?.type === OPT_OUT_EVENT)
    .sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")))[0];
  if (ev) return { via: "event", at: stamp(ev.at) };
  const handled = (drafts || []).find((d) => d?.intent === OPT_OUT_INTENT && d.status === "handled");
  if (handled) return { via: "draft", at: stamp(handled.createdAt || handled.updatedAt) };
  const maybe = (drafts || []).find((d) => d?.optOutMaybe === true && OPEN.has(d.status));
  if (maybe) return { via: "maybe", at: stamp(maybe.createdAt || maybe.updatedAt) };
  return null;
}

const VIA_WORDS = {
  sms_dnd: "texted STOP",
  email_dnd: "unsubscribed from email",
  event: "asked to be left alone",
  draft: "asked to be left alone",
};

/** How they opted out, in a few words: "texted STOP", "tagged dnc". */
export function optOutVia(o) {
  if (!o) return "";
  if (o.via === "tag") return `tagged ${o.tag || "do not text"}`;
  return VIA_WORDS[o.via] || "opted out";
}

/**
 * optedOutReason(o) → the short reason on a skipped row (an email, a
 * gatekeeper step): "they opted out (text or email)", or, while a text of
 * theirs that may be one waits for you, "they may have opted out (a reply
 * waits for you)".
 */
export function optedOutReason(o) {
  if (!o) return "";
  return o.via === "maybe" ? "they may have opted out (a reply waits for you)" : "they opted out (text or email)";
}

/**
 * optedOutLine(o) → the reason a machine text or email stood down
 *
 * "they opted out (texted STOP): the machine starts nothing; your own texts still go"
 */
export function optedOutLine(o) {
  if (o?.via === "maybe") return "they may have opted out (a reply waits for you): the machine starts nothing; your own texts still go";
  return `they opted out (${optOutVia(o)}): the machine starts nothing; your own texts still go`;
}

// Our own reply that promised to leave them alone ("I won't text you
// again", "I'll take you off"): once it has gone, that is their opt-out.
// "until it's back on", "about this one" and the like are not, and nor is
// one area's list or one house ("I'll take you off the Tacoma list", "off
// for that one"): the buyer still wants the rest. Off the list means our
// whole list: "off", "off our list", "from our texting list", and then the
// sentence ends.
const OFF_OUR_LIST = String.raw`(?:\s+(?:from\s+)?(?:(?:my|our|the|this)\s+)?(?:(?:contact|text|texting|mailing|call|email)\s+)?(?:list|texts?|messages?))?`;
const AND_THAT_IS_ALL = String.raw`(?=\s*(?:[.!?,;:)\n-]|$)|\s+(?:now|right\s+away|today|for\s+good|permanently|and\s+(?:won'?t|will\s+not)|sorry|thanks)\b)`;
const PROMISE_TO_STOP_RX = new RegExp([
  String.raw`\b(?:won'?t|will not|wont)\s+(?:text|message|contact|bother|email|reach out to)\s+you\s+(?:again|anymore|any more)\b(?![^.!?\n]{0,12}\b(?:until|unless|till|til|about|on|re|regarding|if|before|after)\b)`,
  String.raw`\bI'?ll\s+(?:take|remove)\s+you\s+off${OFF_OUR_LIST}${AND_THAT_IS_ALL}`,
  String.raw`\bI'?ll\s+remove\s+you${OFF_OUR_LIST}${AND_THAT_IS_ALL}`,
  String.raw`\b(?:took|taken|removed)\s+you\s+off${OFF_OUR_LIST}${AND_THAT_IS_ALL}`,
].join("|"), "i");
export function promisesToStop(text = "") {
  return PROMISE_TO_STOP_RX.test(String(text || "").replace(/[‘’]/g, "'"));
}

// Our cold ladder's last text asks "do you work with buyers who fix houses
// up? If not, happy to take you off my list" (shared/outreach-opener.js
// COLD_LAST_RUNG_TEXTS, Matt 2026-11-24). A plain no to it, or "please do",
// is them taking that offer: off the list, like STOP. Only a short answer
// that is nothing but the no; "no, but I have one coming" is a conversation.
const NO_TO_LAST_WORD_RX = /^\s*(?:no(?:pe|t really|t at (?:this|the) (?:time|moment)|t interested|t for me)?|nah|no thanks?|no thank you|no sir|no ma'?am|we (?:do not|don'?t)|i (?:do not|don'?t)(?: really)?|not (?:anymore|any more)|please do|go ahead|you can|sure,? (?:take me off|go ahead)|(?:yes,?\s*)?(?:please\s+)?(?:take|remove) me off(?: (?:your|the) list)?|pass)(?:[\s,.!]*(?:thanks?|thank you|thx|sorry|i'?m (?:good|all set)|all set|good luck|take care))*[\s.!]*$/i;
export const LAST_WORD_TEXT_RX = /\btake you off my list\b/i;
export function noToTakingYouOff(text = "") {
  return NO_TO_LAST_WORD_RX.test(String(text || "").replace(/[\u2018\u2019]/g, "'"));
}

// "Wrong person" (2026-12-05 audit): agents who told us we had the wrong
// person were drafted small talk, and stayed in the machine's
// follow-up and check-in pool. It gets what "wrong number" gets: silence,
// the opt-out tags, the opt-out record. Only when it is all they said: the
// statement ("Wrong person", "Wrong Matt", "I think you have the wrong
// person", "you texted the wrong guy") with nothing around it but a sorry,
// lol, my bad, thanks or who is this. Never "not the wrong person", a
// question ("do you have the wrong person?"), or their own slip ("I sent
// that to the wrong person").
//
// With more said it is a maybe, like "Stop, not interested" (review,
// 2026-12-05): "Wrong guy for that one, call Jim", "Wrong person, it's my
// partner's listing", "you have the wrong guy for that one but I can help"
// are working agents pointing us somewhere. The model drafts it and it waits
// for Matt with the Opt out button; no tag, no silence.
const WRONG_WHO = String.raw`wrong\s+(?:person|guy|gal|lady|matt|matthew)\b`;
// What may sit around it and still be all they said.
const COURTESY = String.raw`(?:(?:so\s+|very\s+)?sorry(?:\s+about\s+that)?|my\s+bad|my\s+apologies|apologies|oops|whoops|oh|ah|(?:hi|hey|hello)(?:\s+(?:there|matt|matthew))?|um+|uh+|lol|lmao|ha(?:ha)*|hah|thanks?(?:\s+though)?|thank\s+you|thx|ty|no\s+worries|good\s+luck|take\s+care|who\s+is\s+this\s*\?|who'?s\s+this\s*\?|who\s+are\s+you\s*\?|who\s+is\s+this|who'?s\s+this)`;
// Said to us, somewhere in a sentence: one that opens with it ("Sorry wrong
// guy, ..."), or that says we have, texted or reached the wrong person.
const WRONG_PERSON_RX = new RegExp([
  String.raw`^\W*(?:(?:${COURTESY}|i\s+think|pretty\s+sure|this\s+is|you'?ve\s+got|you\s+have|you\s+got)[\s,.!-]+)*(?:the\s+|a\s+)?${WRONG_WHO}`,
  String.raw`\b(?:you|u)(?:'ve|\s+have)?\s+(?:got|reached|texted|contacted|messaged|emailed|called)\s+(?:the\s+|a\s+)?${WRONG_WHO}`,
  String.raw`\b(?:you|u)(?:'re|\s+are)\s+(?:texting|messaging|contacting|emailing)\s+(?:the\s+|a\s+)?${WRONG_WHO}`,
  String.raw`\b(?:you|u)\s+(?:have|got)\s+(?:the\s+|a\s+)?${WRONG_WHO}`,
].join("|"), "i");
// The statement on its own: an optional "I think" / "pretty sure", then
// "you have / you've got / you texted / you're texting / this is", then the
// wrong person.
const WRONG_PERSON_ALONE = String.raw`(?:(?:i\s+think|i\s+believe|pretty\s+sure)\s+)?(?:(?:(?:you|u)(?:'ve|\s+have)?\s+(?:got|reached|texted|contacted|messaged|emailed|called)|(?:you|u)(?:'re|\s+are)\s+(?:texting|messaging|contacting|emailing)|(?:you|u)\s+(?:have|got)|this\s+is)\s+)?(?:the\s+|a\s+)?${WRONG_WHO}`;
// Between the pieces, anything but a letter, a digit or a question mark:
// commas, stops, line breaks, emoji. "Wrong person?" asks, it doesn't say.
const GAP = String.raw`[^\p{L}\p{N}?]*`;
const WRONG_PERSON_ONLY_RX = new RegExp(String.raw`^${GAP}(?:(?:${COURTESY}|${WRONG_PERSON_ALONE})(?![\p{L}\p{N}'])${GAP})+$`, "iu");
const WRONG_PERSON_IN_RX = new RegExp(WRONG_PERSON_ALONE, "i");
const plain = (text) => String(text || "").replace(/[\u2018\u2019]/g, "'").trim();

/** True when "wrong person" (or wrong guy, wrong Matt) is all they said: silence, as for "wrong number". */
export function saysWrongPerson(text = "") {
  const t = plain(text);
  return t.length <= 160 && WRONG_PERSON_IN_RX.test(t) && WRONG_PERSON_ONLY_RX.test(t);
}

/** True when they say we have the wrong person and say more ("Wrong guy for that one, call Jim"): held for Matt, never silenced. */
export function wrongPersonMaybe(text = "") {
  const t = plain(text);
  return !saysWrongPerson(t) && t.split(/(?<=[.!?\n])\s*/).some((s) => WRONG_PERSON_RX.test(s.trim()) && !/\?\s*$/.test(s.trim()));
}
