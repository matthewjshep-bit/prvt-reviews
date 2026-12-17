// offer-place.js — what the Offers page says about an offer: which tab it is
// in, its one status word, its one next step, and who needs a person.
//
// The page had three overlapping filter systems and six different counts of
// "what needs me" (2026-12-16 audit). It has five tabs now, and this module is
// the only thing that decides:
//
//   Needs you     a person must act: GHL's Needs Matt list, a reply the bot is
//                 holding, a yes with no deal, a live offer that is stuck, a
//                 house an agent sent that waits for its price
//   Negotiating   hot or countered: the deals we're talking price on (Matt,
//                 2026-12-17). One that also needs you is on Needs you too,
//                 the only row on two tabs, so every hot deal is in one place
//   Not sent yet  our number hasn't gone out
//   Active        our number is out and the follow-up is automatic
//   Done          passed, gone, or nobody answered
//
// Every current offer that isn't a deal is in exactly one, Negotiating's
// overlap with Needs you aside. A row a newer offer
// on its house replaced is in none, and neither is a deal (it is on Deals);
// search finds both. Read only: nothing here changes a status, a GHL card, a
// follow-up or a send.
//
// `ctx` is { now, settings }. Pure, so the rules are tested without the page.

import { floatedAt, offerStage, offerStageAt, sendWorked, wasSent } from "@shared/offer-stage.js";
import { agreedAboveOurNumber, effectiveStatus, isAiGenerated, isDraftOnly, isHot, isSkeleton, numberApproved, offerHeat, priceAgreed, startedByPerson, waitsForPerson, wePassReasonOf } from "@shared/offer-status.js";
import { annotateCurrent, houseKey, paperHeldNow, pricedAt } from "@shared/current-offer.js";
import { letterStatus } from "@shared/letter-status.js";
import { heldLine, needLabel, needWhy, passesLine } from "./needs-view.js";

const DAY_MS = 86400000;
const TZ = "America/Los_Angeles";
const ms = (t) => (t == null ? null : typeof t === "number" ? t : Date.parse(t) || null);
const clock = (ctx) => ctx?.now ?? Date.now();

/* ---------- when ---------- */

const pacificDay = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });

/**
 * whenText(at, now) → "Today" | "Tomorrow" | "Thu" | "Oct 12" | "Overdue 3d"
 *
 * Days, in Pacific time: the sweep that sends a rung runs once each morning,
 * so the hour would be false precision. A queued draft has a real send time
 * and shows it (`withTime`).
 */
export function whenText(at, now = Date.now(), { withTime = false } = {}) {
  const t = Date.parse(at || "");
  if (!Number.isFinite(t)) return "";
  if (t < now - 3600000) {
    const days = Math.floor((now - t) / DAY_MS);
    return days >= 1 ? `Overdue ${days}d` : "Overdue";
  }
  const time = withTime ? ` ${new Date(t).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(" ", "").toLowerCase()}` : "";
  const day = pacificDay(t);
  if (day === pacificDay(now)) return `Today${time}`;
  if (day === pacificDay(now + DAY_MS)) return `Tomorrow${time}`;
  if (t - now < 6 * DAY_MS) return `${new Date(t).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short" })}${time}`;
  return `${new Date(t).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" })}${time}`;
}

const daysText = (from, now) => {
  const d = Math.floor((now - from) / DAY_MS);
  return d < 1 ? "since today" : `${d} day${d === 1 ? "" : "s"}`;
};

/* ---------- facts about one offer ---------- */

const over = (o) => offerStage(o).sub === "passed";
/** Our number is in front of them (a letter, a text, or they countered it). */
export const numberOut = (o) => !over(o) && o.status !== "draft" && (wasSent(o) || effectiveStatus(o) === "countered");
const hasNumber = (o) => Number(o?.cashAmount) > 0;
// Written paper to send: a draft has none yet, so Send has nothing to attach.
const hasPaper = (o) => o.status !== "draft" && Boolean(o.pdfUrl || o.imageUrl);

// A number nobody has approved. On an offer the broker's own gate decides
// (shared/offer-status.js waitsForPerson). That gate leaves drafts out, so a
// draft goes by where its comps and repairs came from: an automatic run's, and
// the price on it needs a look, however it was saved. A bare row (isSkeleton)
// had nothing looked up, so a price on one is a person's.
const unseenNumber = (o, settings) => (o.status === "draft"
  ? isAiGenerated(o) && !isSkeleton(o) && !numberApproved(o)
  : Boolean(waitsForPerson(o, settings)));

// When a draft last moved: priced, re-priced, published, approved or texted.
function draftedAt(o) {
  const published = (o.statusHistory || []).filter((h) => h?.status === "new").map((h) => ms(h.ts));
  const t = [ms(floatedAt(o)), pricedAt(o) || null, ...published, ms(o.approved?.at), ms(o.updatedAt)].filter((x) => x != null);
  return t.length ? Math.max(...t) : null;
}

/** Not sent yet shows the last 14 days; the rest fold away (nothing is deleted). */
export const FRESH_DAYS = 14;
export function isRecent(o, { now = Date.now() } = {}) {
  // One with an automatic step still coming is never folded out of sight.
  const n = o.nextFollowUp;
  if (n?.who === "machine" && !n.stale && ms(n.at) > now) return true;
  const at = draftedAt(o);
  return at != null && now - at <= FRESH_DAYS * DAY_MS;
}

// A number that hasn't gone out: look it over, or send it. The same button on
// the row, in the rail and in the open offer (pane-model.js draftButton).
function sendStep(o, ctx) {
  if (unseenNumber(o, ctx?.settings)) return { label: "Check the price", action: "price" };
  return hasPaper(o) ? { label: "Send", action: "send" } : { label: "Review and send", action: "price" };
}

/** The price agreed on this house, or 0. A deal's is on Deals. */
export const agreedNumber = (o) => (o.deal ? 0 : Math.round(Number(priceAgreed(o)?.amount) || 0));
/** Their number on a countered offer, or 0. Once a price is agreed, that is what counts. */
export const theirNumber = (o) => (effectiveStatus(o) === "countered" && !agreedNumber(o) ? Math.round(Number(o.counter?.amount) || 0) : 0);

/* ---------- what a person must do ---------- */

/**
 * passesBySelf(o) → whether the Needs Matt clock can pass this house: a draft
 * nothing went out on, that nobody has started pricing. The runner re-reads
 * the offer and checks the same (ghl-broker/needs-matt.js passUnpriced); the
 * list's passAt is worked out from the item alone and doesn't know.
 */
export const passesBySelf = (o) => Boolean(o) && !o.deal && effectiveStatus(o) === "draft"
  && !(o.sends || []).length && !floatedAt(o) && !startedByPerson(o);
/** passAtOf(need, o) → the item's pass time when this house can pass by itself, else null. */
export const passAtOf = (n, o) => (n?.passAt && passesBySelf(o) ? n.passAt : null);

const RANK = { yes: 0, passing: 1, waiting: 2, ours: 3 };   // the order itself is byNeed, below

// A house an agent sent us that the app wrote up bare for a person to price
// (automatic pricing off, draft-only, or the address alone), with no price on
// it yet. Only a person can price it, so it is on Needs you from the moment
// it lands: the Needs Matt list names it only at its next read, and never
// while the agent has another item on it. One untouched for two weeks has
// folded away under Not sent yet (isRecent), and stays there.
const sentToPrice = (o, now) => effectiveStatus(o) === "draft" && !hasNumber(o) && !floatedAt(o)
  && (isDraftOnly(o) || isSkeleton(o)) && isRecent(o, { now });

// The house number a hold names, in words: "we texted 500K on 2026-11-24 after
// this offer's $567,480.72 — re-quote it…" is the broker's own sentence.
function letterWhy(reason = "") {
  const m = /we (?:last )?texted (\S+) on \S+ (?:after this offer's|and this offer came in above it at) \$([\d,]+)/i.exec(reason);
  if (m) return `Letter on hold: we texted $${m[1]}, but this offer says $${m[2]}`;
  const plain = String(reason).trim();
  return plain ? `Letter on hold: ${plain}` : "The letter is on hold";
}

// The letter needs a person: held because our own numbers disagree, or the
// last send reached them on no channel. "Letter pending" is the app waiting on
// its own checks, and one channel failing while another worked is fine.
function letterAsk(o) {
  const last = o.sends?.at(-1);
  const results = Object.values(last?.results || {});
  if (results.length && !sendWorked(last)) {
    return { label: "Send", action: hasPaper(o) ? "send" : "price", why: "The offer didn't go out: the last send failed", since: ms(last.ts) };
  }
  if (!numberOut(o) || letterStatus(o)?.label !== "Letter held") return null;
  const held = paperHeldNow(o);
  if (held) return { label: "Fix price", action: "open", why: letterWhy(held.reason), since: ms(held.at) };
  const gave = o.autoSendGaveUp;
  // Priced again since: that hold is over.
  if (!gave || ms(gave.at) < pricedAt(o)) return null;
  return { label: "Send", action: hasPaper(o) ? "send" : "price", why: `The letter didn't go by itself: ${gave.reason || "it needs a look"}`, since: ms(gave.at) };
}

const OWED = {
  promise: ["Reply", "We said we'd get back to them"],
  checkin_due: ["Follow up", "They asked us to check back"],
};

// Our number is out and nothing is going to happen by itself.
function followUpAsk(o, now) {
  const n = o.nextFollowUp;
  // A reply held on their thread is placed once per person (needsYou below).
  if (!numberOut(o) || !n || n.stale || n.kind === "reply_owed") return null;
  const at = ms(n.at);
  const follow = (why, label = "Follow up") => ({ label, action: "reply", why, since: at });
  if (n.kind === "verify_nudge") return follow("We can't tell if the last text reached them");
  if (n.kind === "none") return follow(n.reason ? `Nothing is scheduled: ${n.reason}` : "Nothing is scheduled to follow up");
  if (n.who === "you" && (at == null || pacificDay(at) <= pacificDay(now))) {
    const [label, why] = OWED[n.kind] || ["Follow up", "The next text is yours to send"];
    return follow(why, label);
  }
  if (n.who === "machine" && at != null && at < now - DAY_MS) return follow(`Stuck: the automatic text is ${daysText(at, now)} late`);
  return null;
}

/**
 * askOf(o, ctx) → { label, action, why, since, passAt, rank } | null
 *
 * What a person must do on this offer. `action` is what the button opens:
 * "price" the editor, "send" the Send window, "reply" the conversation with
 * the cursor in the box, "open" the offer beside it, "deal" the under-contract
 * step. None of them sends or approves by itself. First match wins.
 *   o.needsMatt, o.heldReply   put there by needsYou()
 *   rank                       where it reads in Needs you (byNeed)
 */
export function askOf(o, ctx = {}) {
  const now = clock(ctx);
  if (o.needsMatt) return needAsk(o.needsMatt, o, ctx);
  if (o.heldReply) return { ...replyAsk(o.heldReply), ...(yesOn(o) ? { rank: RANK.yes } : {}) };
  if (effectiveStatus(o) === "accepted") return { label: "Mark under contract", action: "deal", why: "They accepted and it isn't a deal yet", since: ms(o.statusAt), rank: RANK.yes };
  if (over(o)) return null;
  if (sentToPrice(o, now)) return { label: "Price it", action: "price", why: "They sent us this house, and it waits for your price", since: ms(o.createdAt), rank: RANK.waiting };
  const letter = letterAsk(o);
  if (letter) return { ...letter, rank: RANK.ours };
  if (!numberOut(o) && effectiveStatus(o) === "new" && isHot(o)) {
    return { ...sendStep(o, ctx), why: `Hot, and our number hasn't gone out: ${offerHeat(o)?.reason || "they're close to a yes"}`, since: ms(offerHeat(o)?.at), rank: yesOn(o) ? RANK.yes : RANK.waiting };
  }
  const follow = followUpAsk(o, now);
  return follow && { ...follow, rank: OWED[o.nextFollowUp.kind] ? RANK.waiting : RANK.ours };
}

// They've said yes on this house: a price is agreed, or they're writing it up.
const yesOn = (o) => !over(o) && ((Boolean(priceAgreed(o)) && !agreedAboveOurNumber(o)) || offerHeat(o)?.signal === "writing_up");

const NEED_ACTION = { "Price it": "price", "Approve price": "open", "Send terms": "open" };
const needAsk = (n, o = null, ctx = {}) => {
  let label = needLabel(n);
  let action = NEED_ACTION[label] || "reply";
  // They have our number already: what they're waiting for is an answer.
  if (n.kind === "price" && o && numberOut(o)) [label, action] = ["Reply", "reply"];
  // There is a price on it, and it hasn't gone out: not "Price it" again, and
  // no terms on a number nobody has checked.
  else if (o && !numberOut(o) && hasNumber(o) && (n.kind === "price" || (label === "Send terms" && unseenNumber(o, ctx.settings)))) ({ label, action } = sendStep(o, ctx));
  // Only a house the clock can pass says so, or ranks as passing.
  const passAt = passAtOf(n, o);
  const passSoon = passAt && ms(passAt) - clock(ctx) < DAY_MS;
  // The row names the house, so its reason doesn't have to.
  const street = String(o?.address || "").split(",")[0].trim();
  return { label, action, why: street ? needWhy(n).replace(` on ${street}`, "") : needWhy(n), since: ms(n.at) ?? ms(n.landedAt), passAt,
    rank: n.kind === "yes" || (o && yesOn(o)) ? RANK.yes : passSoon ? RANK.passing : RANK.waiting };
};
// Their words, then why ours didn't go (`note`); with no words, just the why.
const replyAsk = (h) => ({ label: "Reply", action: "reply", why: h.text ? `They wrote: “${h.text}”` : heldLine(h), note: h.text ? heldLine(h) : "", title: h.reason || "", since: ms(h.at), rank: RANK.waiting });

/* ---------- the tabs ---------- */

/**
 * negotiating(o) → whether we're talking price on it: hot or countered (the
 * old page's Hot and Countered chips, its Negotiating view), not a deal, not
 * replaced, not over. Whether it also needs you doesn't matter here.
 */
export function negotiating(o) {
  if (!o || o.supersededBy || o.deal) return false;
  const sub = offerStage(o).sub;
  return sub === "hot" || sub === "countered";
}

export const TABS = [
  { key: "needs", label: "Needs you", hint: "Only a person can do these. Anyone who said yes is first, then a house about to pass by itself, then whoever has waited longest." },
  { key: "negotiating", label: "Negotiating", hint: "Hot or countered: the deals we're talking price on. Hot first, newest news first. One that needs you is on Needs you too, with the same button." },
  { key: "notsent", label: "Not sent yet", hint: "Our number hasn't gone out. Newest first." },
  { key: "active", label: "Active", hint: "They have our number. Follow-up goes by itself. A counter or a hot one moves to Negotiating, and anything that needs you moves to Needs you." },
  { key: "done", label: "Done", hint: "Passed, gone, or no answer. Newest first." },
];
/** Every offer, replaced ones and deals too: what search and old links read. Not a tab. */
export const ALL = { key: "all", label: "All offers", hint: "Every offer on file, finished and replaced ones too." };

/**
 * placeOf(o, ctx) → "needs" | "negotiating" | "notsent" | "active" | "done" | null (a deal, or a replaced row)
 * The row's own tab. Negotiating also lists the ones placed on Needs you (negotiating()).
 */
export function placeOf(o, ctx = {}) {
  if (!o || o.supersededBy || o.deal) return null;
  if (askOf(o, ctx)) return "needs";
  if (over(o)) return "done";
  if (negotiating(o)) return "negotiating";
  return numberOut(o) ? "active" : "notsent";
}

// The page's old ?filter= keys (2026-12-16: 20 of them). Links already sent
// keep landing; `older` opens the fold the row is in.
const ALIASES = {
  needs: ["needs-price", "needs-paper", "needs-yes", "focus", "nofollow", "letters"],
  notsent: ["draft", "ai", "olddraft", "filed", "duplicates"],
  negotiating: ["hot", "countered", "negotiating"],
  active: ["sent", "automatic", "accepted"],
  done: ["responded", "passed", "offmarket"],
};
const OLDER_KEYS = new Set(["olddraft", "filed", "duplicates"]);
/** tabFromKey(key) → { tab, older } for a ?filter= value, new or old; tab null when it's neither. */
export function tabFromKey(key) {
  if (key === ALL.key || TABS.some((t) => t.key === key)) return { tab: key, older: false };
  const tab = Object.keys(ALIASES).find((k) => ALIASES[k].includes(key)) || null;
  return { tab, older: OLDER_KEYS.has(key) };
}

/* ---------- the status word ---------- */

const DEAL_WORD = { closed: "Deal closed", fell_through: "Deal fell through" };
const ENDED = { passed: "They passed", we_passed: "We passed", unavailable: "No longer available", no_response: "No reply", accepted: "Accepted" };

/** statusWord(o, ctx) → { key, label, title } — the row's one status. */
export function statusWord(o, { settings = null } = {}) {
  const is = (key, label, title = "") => ({ key, label, title });
  if (o.supersededBy) return is("replaced", "Replaced", "A newer offer on this house took its place");
  if (o.deal) return is("deal", DEAL_WORD[o.deal.stage] || "Under contract");
  const status = effectiveStatus(o);
  if (ENDED[status]) return is(status, ENDED[status], status === "we_passed" ? wePassReasonOf(o)?.label || "" : "");
  if (numberOut(o)) {
    if (isHot(o)) return is("hot", "Hot", offerHeat(o)?.reason || "");
    return status === "countered" ? is("countered", "Countered") : is("sent", "Sent");
  }
  if (!hasNumber(o)) return is("needs_price", "Needs a price");
  if (unseenNumber(o, settings)) return is("check", "Check the price", "The app worked on this price by itself, and nobody has approved it yet");
  return is("priced", "Priced");
}

/* ---------- the next step ---------- */

const AUTO_WORDS = {
  offer_nudge: "follow-up text",
  hot_push: "asks for the write-up",
  float: "texts our number",
  promise: "gets back to them",
  checkin_due: "checks back with them",
  passed_checkin: "checks back with them",
};

function automaticText(o, now) {
  const n = o.nextFollowUp;
  if (!n) return null;
  const title = [n.label, n.reason].filter(Boolean).join(" · ");
  if (n.stale) return { text: "Updating…", title: "" };
  if (n.kind === "reply_owed") return { text: "Waiting on your reply to them", title };
  if (n.kind === "stopped") {
    if (n.until) return { text: `Paused by you until ${whenText(n.until, now)}`, title };
    return { text: /opted out/i.test(n.label) ? "They asked us to stop texting" : "Stopped by you", title };
  }
  const at = ms(n.at);
  if (n.kind === "queued") return { text: at == null ? "Automatic · the letter goes after its checks" : `Automatic · sending ${lower(whenText(n.at, now, { withTime: true }))}`, title };
  if (at == null) return null;
  const when = lower(whenText(n.at, now));
  if (n.who === "you") return { text: `You · follow up ${when}`, title };
  if (floatWaits(n)) return { text: floatWaitsLine(n, now), title: [title, n.waitsWhy].filter(Boolean).join(" · ") };
  return { text: `Automatic · ${AUTO_WORDS[n.kind] || "follow-up"} ${at < now ? "today" : when}`, title };
}

// The float's text can't go by itself (sending is off, or our number isn't on
// the list that sends itself): the server says so (offers-list.js
// markFloatWaits). The bot writes it and it waits for you, so the row says
// that, keeps its button, and never says Automatic (2026-12-16 walks W5, N2).
const floatWaits = (n) => n?.kind === "float" && n.who === "machine" && n.waits === "drafts" && !n.stale && ms(n.at) != null;
function floatWaitsLine(n, now) {
  const at = ms(n.at);
  const day = at < now ? "today" : lower(whenText(n.at, now));
  return `Not sent. The bot writes our number in a text ${/^(today|tomorrow)$/.test(day) ? day : `on ${day}`}, and that text waits for you to send it.`;
}
// "Today" mid-sentence; a weekday or a month keeps its capital.
const lower = (s) => s.replace(/^(Today|Tomorrow|Overdue)/, (w) => w.toLowerCase());

/**
 * nextStep(o, ctx) → { who: "you", label, action, why, title, passes }
 *                  | { who: "auto", text, title } | null
 *
 * One per row: a button when a person acts, words when it goes by itself,
 * nothing when it's over.
 */
export function nextStep(o, ctx = {}) {
  const now = clock(ctx);
  if (o.supersededBy) return null;
  if (o.deal) return { who: "you", label: "Open deal", action: "deal-open", why: "", title: "", passes: "" };
  const place = placeOf(o, ctx);
  if (place === "needs") {
    const ask = askOf(o, ctx);
    return { who: "you", title: "", ...ask, passes: passesLine(ask.passAt, now) };
  }
  if (place === "done") return null;
  if (place === "active" || place === "negotiating") return { who: "auto", ...(automaticText(o, now) || { text: "", title: "" }) };
  const step = (label, action) => ({ who: "you", label, action, why: "", title: "", passes: "" });
  const word = statusWord(o, ctx).key;
  if (word === "needs_price") return step("Price it", "price");
  const { label, action } = sendStep(o, ctx);
  if (word === "check") return step(label, action);
  const n = o.nextFollowUp;
  // A float that waits for you once written: Send is still yours, and the row
  // says what happens if you don't.
  if (floatWaits(n)) return { ...step(label, action), why: floatWaitsLine(n, now), title: n.waitsWhy || "" };
  // A float nothing will write (offers-list.js markFloatWaits): Send is yours.
  const writes = !(n?.kind === "float" && n.waits === "off");
  if (n?.who === "machine" && writes && (n.stale || ms(n.at) > now || n.kind === "queued")) return { who: "auto", ...automaticText(o, now) };
  return step(label, action);
}

/* ---------- who needs you ---------- */

const LIVE_DEAL = new Set(["under_contract", "buyer_found", "assigned"]);

/**
 * needsYou(rows, needs, heldReplies, { replied, now }) → { rows, people }
 *
 * Puts each thing waiting on a person in one place, once.
 *   rows         the book, annotated by current-offer.js
 *   needs        GHL's Needs Matt list (one item per agent)
 *   heldReplies  agents' texts whose drafted answer is held for a person
 *   replied      who you answered just now (offer-sync.js repliesHere): what
 *                that settled is left out at once (doneSince, heldDone)
 *
 *   rows    → the same rows; the one an item is about carries `needsMatt` or
 *             `heldReply`
 *   people  → the items about no single offer, one line per person:
 *             { contactId, name, address, houses, ask }
 *
 * The house is the one the item names. With none named, it goes on the agent's
 * only open offer, and an agent with several gets a line of their own: guessing
 * a house would put their words on the wrong one. Nor does it go on a house
 * that waits on something of its own (a held reply, a yes, a letter, a follow-up
 * that's late): that house keeps its own line and the item gets a line of its
 * own (2026-12-16 walk, N1). An item on a live deal is the Deals page's.
 */
export function needsYou(rows = [], needs = [], heldReplies = [], { replied = new Map(), now = Date.now() } = {}) {
  const mine = new Map();
  const byId = new Map();
  for (const o of rows) {
    byId.set(o.id, o);
    if (!o.contactId || o.supersededBy) continue;
    if (!mine.has(o.contactId)) mine.set(o.contactId, []);
    mine.get(o.contactId).push(o);
  }
  const marks = new Map();
  const people = [];
  const listed = new Set();
  const list = (contactId) => mine.get(contactId) || [];
  const at = (contactId, address) => {
    const key = address ? houseKey(address) : "";
    return key ? list(contactId).find((o) => houseKey(o.address || "") === key) || null : null;
  };
  const person = (contactId, name, address, ask) => {
    const open = list(contactId).filter((o) => !o.deal && !over(o));
    people.push({ contactId, name: name || list(contactId).find((o) => o.contactName)?.contactName || "", address: address || "", houses: open.length, ask });
  };

  // Their replies the bot is holding. A row can say one is held when the list
  // hasn't caught up.
  const told = new Set((heldReplies || []).map((h) => h?.contactId));
  const fromRows = rows.filter((o) => o.contactId && !o.supersededBy && !o.deal && o.nextFollowUp?.kind === "reply_owed" && !o.nextFollowUp.stale && !told.has(o.contactId))
    .map((o) => ({ contactId: o.contactId, name: o.contactName, address: null, at: o.nextFollowUp.at, text: "", reason: "" }));
  const held = [...(heldReplies || []), ...fromRows].filter((h) => h?.contactId && !heldDone(h, replied.get(h.contactId), now));
  // The house a held reply is about: the one it names, else their only open one.
  const heldHouse = (h) => {
    const here = at(h.contactId, h.address);
    if (here || h.address) return here;
    const open = list(h.contactId).filter((o) => !o.deal && !over(o));
    return open.length === 1 ? open[0] : null;
  };
  const heldOn = new Set(held.map(heldHouse).filter((o) => o && !o.deal).map((o) => o.id));
  // Whether a house waits on something of its own that an item naming no house
  // would hide: a reply of theirs held on it, or its own ask. Not when the item
  // is the same thing: a price on a house waiting for its price, a yes on a yes,
  // or the held reply itself (an item made from a held draft).
  const waitsOnItsOwn = (o, n) => {
    if (n.kind !== "price" && n.rowKind !== "draft_waiting" && heldOn.has(o.id)) return true;
    const own = askOf({ ...o, needsMatt: null, heldReply: null }, { now });
    if (!own) return false;
    if (n.kind === "price") return own.action !== "price" && own.action !== "send";
    return !(n.kind === "yes" && own.rank === RANK.yes);
  };
  // People whose line came from an item naming no house: it never hides a
  // reply held on a house of theirs.
  const noHouse = new Set();

  for (const n of needs || []) {
    if (!n?.contactId || !n.kind || listed.has(n.contactId)) continue;
    let row = n.offerId ? byId.get(n.offerId) || null : null;
    if (row?.supersededBy) row = byId.get(row.supersededBy.id) || null;
    row = row || at(n.contactId, n.address);
    if (!row && !n.address) {
      // A price they're waiting on is about a house our number hasn't gone
      // out on. Anything else (a yes, the terms, an answer that didn't reach
      // them) is about a house we've priced: never one still waiting for its
      // price, which may have come in after the item (2026-12-16 walk).
      const open = list(n.contactId).filter((o) => !o.deal && !over(o) && (n.kind === "price" ? !numberOut(o) : numberOut(o) || hasNumber(o)));
      if (open.length === 1 && !waitsOnItsOwn(open[0], n)) row = open[0];
      else if (!open.length && list(n.contactId).some((o) => LIVE_DEAL.has(o.deal?.stage))) continue;
    }
    if (LIVE_DEAL.has(row?.deal?.stage)) continue;
    if (doneSince(n, row, replied.get(n.contactId), now)) continue;
    listed.add(n.contactId);
    if (row && !row.deal) marks.set(row.id, { needsMatt: n });
    else {
      if (!row && !n.address) noHouse.add(n.contactId);
      person(n.contactId, n.name, n.address, needAsk(n));
    }
  }

  for (const h of held) {
    const house = heldHouse(h);
    if (house && !house.deal) {
      // The same house as their Needs Matt item: one line says both.
      if (marks.has(house.id)) continue;
      // Their own line says it, unless that line is about no house.
      if (listed.has(h.contactId) && (!h.address || people.some((p) => p.contactId === h.contactId)) && !noHouse.has(h.contactId)) continue;
      marks.set(house.id, { heldReply: h });
      listed.add(h.contactId);
      continue;
    }
    if (listed.has(h.contactId)) continue;
    listed.add(h.contactId);
    person(h.contactId, h.name, h.address, replyAsk(h));
  }
  return { rows: marks.size ? rows.map((o) => (marks.has(o.id) ? { ...o, ...marks.get(o.id) } : o)) : rows, people };
}

/**
 * offersNeedCount(offers, needs, heldReplies, { only, replied, now, settings }) → number | null
 *
 * How many lines Offers → Needs you has: the header's Offers chip. `offers` is
 * the book as the Offers page last read it (null until it has); the two lists
 * and `replied` are the shell's live ones, so the chip moves with every read
 * of them on any page, not just while Offers is open. `only` narrows the book
 * to the page's lane, as the page does.
 */
export function offersNeedCount(offers, needs = [], heldReplies = [], { only = null, replied = new Map(), now = Date.now(), settings = null } = {}) {
  if (!Array.isArray(offers)) return null;
  const scoped = annotateCurrent(typeof only === "function" ? offers.filter(only) : offers);
  const { rows, people } = needsYou(scoped, needs, heldReplies, { replied, now });
  const ctx = { now, settings };
  return rows.filter((o) => placeOf(o, ctx) === "needs").length + people.length;
}

/* ---------- what you just did ---------- */

// The two lists lag what you press: the broker re-reads Needs Matt every 15
// minutes and the page re-reads both every three. So a thing done after the
// list was read is taken off here, and the next read is believed over this.
// Nothing is stored, and a list that still has it after that puts it back.
const NEED_CATCHES_UP_MS = 30 * 60000;   // for a broker that doesn't say when it read the list
const HELD_CATCHES_UP_MS = 5 * 60000;

/**
 * doneSince(need, row, reply, now) → whether you dealt with this item after the
 * list was read (`need.readAt`): you approved the number, closed the house,
 * sent our number, or texted them. A text doesn't price a house they're still
 * waiting on a number for, and doesn't approve one.
 */
export function doneSince(n, o, reply = null, now = Date.now()) {
  const read = ms(n.readAt) ?? now - NEED_CATCHES_UP_MS;
  const since = (t) => t != null && t > read;
  if (o && (over(o) || o.deal) && since(ms(o.statusAt))) return true;
  const label = needLabel(n);
  if (label === "Approve price") return Boolean(o) && numberApproved(o) && since(ms(o.approved?.at));
  const sentNow = Boolean(o) && [...(o.sends || []).filter(sendWorked).map((s) => ms(s.ts)), ms(floatedAt(o))].some(since);
  if (sentNow && (n.kind === "price" || label === "Send terms")) return true;
  if (n.kind === "price" && !(o && numberOut(o))) return false;
  return Boolean(reply?.sent) && since(reply.at);
}
// A held reply you sent or dismissed. A text of theirs that came after has its own.
const heldDone = (h, reply, now) => Boolean(reply) && now - reply.at < HELD_CATCHES_UP_MS && !((ms(h.at) ?? 0) > reply.at);

/* ---------- the order ---------- */

const asc = (a, b) => (a ?? Infinity) - (b ?? Infinity) || 0;
/**
 * The order Needs you reads in:
 *   1. anyone who said yes: accepted, agreed our price, or writing it up
 *   2. a house that passes by itself within a day, soonest first
 *   3. everyone else waiting on us, whoever has waited longest first
 *   4. our own loose ends: a letter that didn't go, nothing scheduled
 * Within 1 and 4, longest waiting first too.
 */
export const byNeed = (a, b) => a.rank - b.rank || (a.rank === RANK.passing ? asc(ms(a.passAt), ms(b.passAt)) : asc(a.since, b.since));

const WORD_ORDER = { hot: 0, countered: 1, sent: 2 };
/** orderOf(tab, ctx) → the comparator a tab's offers read in until a heading is clicked. */
export function orderOf(tab, ctx = {}) {
  if (tab === "needs") return (a, b) => byNeed(askOf(a, ctx), askOf(b, ctx));
  if (tab === "notsent") return (a, b) => (draftedAt(b) || 0) - (draftedAt(a) || 0);
  if (tab === "negotiating") {
    const news = (o) => Math.max(ms(o.hot?.at) || 0, offerStageAt(o) || 0);
    return (a, b) => (WORD_ORDER[statusWord(a, ctx).key] ?? 3) - (WORD_ORDER[statusWord(b, ctx).key] ?? 3) || news(b) - news(a);
  }
  if (tab === "active") {
    return (a, b) => (WORD_ORDER[statusWord(a, ctx).key] ?? 3) - (WORD_ORDER[statusWord(b, ctx).key] ?? 3)
      || asc(ms(a.nextFollowUp?.at), ms(b.nextFollowUp?.at));
  }
  const ended = (o) => ms(o.statusAt) || ms(o.createdAt) || 0;
  return (a, b) => ended(b) - ended(a);
}

/* ---------- search ---------- */

/** matches(o, q) → whether the search box finds this offer: house, person, date or price. */
export function matches(o, q) {
  const needle = String(q || "").trim().toLowerCase();
  if (!needle) return true;
  const cash = o.cashAmount != null ? String(Math.round(Number(o.cashAmount))) : "";
  const digits = needle.replace(/[$,\s]/g, "");
  return [o.address, o.contactName, (o.createdAt || "").slice(0, 10)].some((v) => (v || "").toLowerCase().includes(needle))
    || (/^\d{3,}$/.test(digits) && cash.includes(digits));
}
