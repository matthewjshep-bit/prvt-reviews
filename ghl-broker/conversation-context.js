// conversation-context.js — what we know about the person texting us, in the
// terms the model needs and nothing else.
//
// Two record books, one per party. An agent's is the offer book: what we
// offered, on which house, at what price, and what happened. An investor's is
// the deal book: their buy box, the deals they're already on, the live deals
// that fit them, and whether they've opened the dataroom links we sent. Each
// builder returns the text block for the prompt PLUS two lists of numbers —
// the ones the reply may quote, and the ones it must never say. The money
// guard in reply-agent.js is only as good as those lists.
//
// The loaders do I/O; the builders are pure and tested.

import { fmtMoney } from "./shared/offer-calc.js";
import { offerMath, compactMath, mathAllowedAmounts } from "./shared/offer-breakdown.js";
import { isOffMarket, offMarketAskDaysAgo, OFF_MARKET_ASK_EVERY_DAYS } from "./shared/off-market.js";
import { OPEN_STATUSES, effectiveStatus, offerHeat, agreedAboveOurNumber, investorStatus, WORKING_INVESTOR_STATUSES, dealSpokenFor, dealOutreachPaused, priceAgreed, numberApproved, isDraftOnly, isLogOnly, wePassReasonOf } from "./shared/offer-status.js";
import { normalizeBuybox, buildBuyboxProfile, matchBuybox } from "./shared/buybox.js";
import { dealToQuery } from "./dispo.js";
import { dealNumbers } from "./dataroom.js";
import { enrichFieldDefs } from "./enrich.js";
import { OUTREACH_FIELDS } from "./field-registry.js";
import { PASS_REASON_LABEL } from "./shared/conversation-ai.js";
import { offerForms } from "./shared/us-address.js";
import { passWordsFor } from "./shared/offer-status.js";
import { broughtBy } from "./shared/pass-note.js";
import { ourComeDown, ourMoveUp, resolveHouse, groupHouses, pricedAt, isDraftOffer, currentOfferFor, walkedAwayFrom, liveRange, rangeWords, awaitingReprice, lastQuoteOnHouse, numberGiven, oursOnFile, weSaidFigure, personSettledAt } from "./shared/current-offer.js";
import { ledgerEvents, eventToHistoryLine, factsAsCustom, factsEmpty, addressKey, propertyDossier, PROPERTY_DETAIL_FIELDS, CORE_DETAIL_FIELDS } from "./shared/contact-record.js";
import { emailContextText } from "./shared/gmail.js";
import { housesAwaitingAddress } from "./shared/mentioned-houses.js";
import { showingContextLines, upcomingWindows } from "./shared/showing.js";
import { accessFor, accessLines } from "./shared/deal-access.js";
import { assetOf, assetPhrase, isRuralLot, kindHold, normalizeAsset, isLuxuryLot } from "./shared/asset-type.js";
import { pricedByHand } from "./shared/underwrite-model.js";
import { buyerFacts } from "./shared/underwrite-checks.js";
import { blastNote, pickedRehabLevel, dealFacts } from "./shared/blast-text.js";
import { reopensOnTheirNumbers } from "./shared/held-underwrites.js";
import { numberStance, stanceWaitingFor, sellerOwnNumber } from "./shared/number-stance.js";
import { floatSentAt } from "./shared/paper-follows.js";
import { claimFacts } from "./shared/reply-claims.js";
import { customFieldIdKeyMapForDefs, contactCustomRecord } from "./ghl.js";

export const RA_OFFERS_IN_CONTEXT = 8;    // the agent's most recent offers, newest first
export const MATCHING_DEALS_MAX = 5;
export const INVESTOR_DEAL_STAGES = new Set(["under_contract", "buyer_found"]);
// Deals that are over. An investor who asks about one gets told, not ignored.
export const GONE_DEAL_STAGES = new Set(["assigned", "closed", "fell_through"]);
const GONE_WORD = { assigned: "assigned to another buyer", closed: "closed", fell_through: "fell through", spoken_for: "committed to another buyer, don't pitch it or send the package" };
export const HISTORY_LINES_IN_CONTEXT = 6;

const daysAgo = (iso, now) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 86400000)) : null;
};
const agoWord = (d) => (d == null ? "" : d === 0 ? "today" : `${d} day${d === 1 ? "" : "s"} ago`);
const dateWord = (iso) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "";
};

/* ---------- the contact's own fields ---------- */

// The enrichment fields both parties share, plus each party's own. Read by
// OUR key names through customFieldIdKeyMapForDefs — GHL derives its own key
// from the display name and they drift.
const AGENT_FIELD_KEYS = ["subject_property", "agent_market_area", "personal_details", "last_convo_summary", "suggested_next_action"];
const INVESTOR_FIELD_KEYS = ["personal_details", "last_convo_summary", "suggested_next_action"];

export async function loadContactContext({ client, locationId, contact }) {
  let custom = {};
  try {
    const defs = [...enrichFieldDefs("agent"), ...enrichFieldDefs("investor"), ...OUTREACH_FIELDS];
    const idKeyMap = await customFieldIdKeyMapForDefs(client, locationId, defs);
    custom = contactCustomRecord(contact, idKeyMap);
  } catch { /* no custom-field scope, or an offline test client — the thread still carries the conversation */ }
  return custom;
}

const FIELD_LABEL = {
  subject_property: "the property they're currently discussing with us",
  agent_market_area: "areas they work",
  personal_details: "personal details they've shared",
  last_convo_summary: "our last conversation, summarised",
  suggested_next_action: "the next step we had planned",
};

export function fieldLines(custom = {}, keys = []) {
  const out = [];
  for (const k of keys) {
    const v = String(custom?.[k] ?? "").trim();
    if (v) out.push(`- ${FIELD_LABEL[k] || k}: ${v.slice(0, 400)}`);
  }
  return out;
}

/* ---------- the agent's book ---------- */

// "around 450ish" on a 447,300 offer: the rough figure is ours too. The exact
// number, the nearest thousand, and round numbers at or BELOW the offer —
// never a rounding that lands above what we underwrote.
export function roughAmounts(amount) {
  const a = Math.round(Number(amount) || 0);
  if (!(a > 0)) return [];
  const out = new Set([a, Math.round(a / 1000) * 1000]);
  // Down to the thousand too: a hold text says "412,000" for 412,863 (2026-11-09).
  for (const step of [1000, 5000, 10000, 25000]) out.add(Math.floor(a / step) * step);
  const near5 = Math.round(a / 5000) * 5000;
  if (near5 <= a + 1000) out.add(near5);
  return [...out].filter((n) => n > 0);
}

const statusWord = (s) => ({
  draft: "draft (not sent)", new: "not sent yet", sent: "sent, waiting on the agent",
  countered: "agent countered", no_response: "no response", passed: "agent passed", we_passed: "we passed on it (withdrawn)", unavailable: "no longer available (sold or off the market, per the agent)", accepted: "accepted",
}[s] || s || "unknown");

// The offer book, newest first, capped, and every number here is a number the
// reply is ALLOWED to say. Unchanged from the first version except that the
// asking price now actually arrives (see toListOffer in shared/offer-status.js).
// The come-down reader lives with the current-offer rule (shared/
// current-offer.js), where the paper check reads it too.
export { ourComeDown };

const theirs = (note) => note.replace(/^countered at\b/i, "they countered at");

// `stanceOf(offer)`: the house's number stance (shared/number-stance.js), when
// the playbook has the high-stakes switch on.
// `engineMode` (autoUnderwriteMode "engine", 2026-11-09): a row the old
// machine priced that nobody stood behind and nothing of ours carried
// (awaitingReprice, and no quote of it in the thread) is being re-priced —
// the bot is told there is no number yet, and its number is not one it may say.
// `waits(offer)` (2026-12-16, manual pricing): the app made the number on it,
// nobody approved it and nothing that carries it went out (shared/
// offer-status.js appNumberUnchecked). See unsaidNumber below.
// `sellerOf(offer)`: the seller's own number on the house, for the gate.
export function summarizeOffers(offers = [], { now = Date.now(), showMath = false, transcript = "", stanceOf = null, engineMode = false, waits = null, onFile = "", sellerOf = null, events = [] } = {}) {
  const unsaid = (o) => unsaidNumber(o, { waits, transcript, onFile, offers, events });
  const stale = new Set();
  // One line per house: its current offer (shared/current-offer.js), or its
  // newest draft when nothing on it is priced yet. The rows it superseded are
  // never quoted — their numbers are stale, so a draft that says one is held.
  // Before this the book listed every row on a house, each with its own
  // number, and all of them were allowed (13041 SE 208th St: five rows, and
  // the bot sent paper at a July number the thread had long left behind).
  const houses = [...groupHouses(offers.filter((o) => o && o.address)).values()].map((list) => {
    let { current, superseded } = resolveHouse(list);
    // A number the app made since, that they were never given, doesn't stand
    // in front of one they were.
    if (current && !heldBackAlready(current, { engineMode, transcript, offers }) && unsaid(current)) {
      const theirs = resolveHouse(list.filter((o) => !unsaid(o))).current;
      if (theirs && OPEN_STATUSES.has(effectiveStatus(theirs))) {
        superseded = [current, ...superseded].filter((o) => o !== theirs);
        current = theirs;
      }
    }
    const draft = list.filter(isDraftOffer).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
    return { row: current || draft, superseded };
  }).filter((h) => h.row)
    .sort((a, b) => pricedAt(b.row) - pricedAt(a.row))
    .slice(0, RA_OFFERS_IN_CONTEXT);
  const rows = houses.map((h) => h.row);
  const older = new Set();
  const lines = [];
  const amounts = new Set();
  // Figures the bot must never say: profit and risk, when we show our work.
  const hidden = new Set();
  // Ranges we floated (2026-10-07): the gate holds a bottom said on its own.
  const ranges = [];
  // Our number on each house — the come-down when there is one — for the
  // reply gate's "never more than ours" check.
  const numbers = [];
  for (const { row: o, superseded } of houses) {
    for (const s of superseded) if (Number(s.cashAmount) > 0) older.add(Math.round(Number(s.cashAmount)));
    const status = effectiveStatus(o);
    const lastQuote = Number(o.cashAmount) > 0 ? lastQuoteOnHouse(o, transcript, { offers }) : null;
    const stalePrice = heldBackAlready(o, { engineMode, transcript, offers });
    // What the book says is ours here, and `amount`: that, unless it is a
    // number of the app's they were never given (the line reads as a house
    // priced by hand, and everything else on it stays).
    const booked = stalePrice ? 0 : Number(o.cashAmount) || 0;
    const nobodys = !stalePrice && unsaid(o);
    const repricing = stalePrice || nobodys;
    const amount = nobodys ? 0 : booked;
    const down = amount && !["passed", "expired", "withdrawn", "accepted", "agreed"].includes(status) ? ourComeDown(o, transcript) : null;
    // Read, but not to be said: such a number on a house that's closed, or on
    // one where the price they have from us is another.
    const sayable = Boolean(down || priceAgreed(o)) || !(amount && waits?.(o) && !numberGiven(o, `${onFile}\n${transcript}`, { offers, events, exact: true }));
    if (down) {
      for (const n of roughAmounts(down.amount)) amounts.add(n);
      stale.add(Math.round(amount));
    } else if (amount && sayable) for (const n of roughAmounts(amount)) amounts.add(n);
    // `approved`: Matt stands behind the number (2026-10-15) — the gate holds
    // a write-up ask at one he hasn't.
    // `arv`: our value on it, for the gate that never argues a value up past theirs.
    // `lastQuote`, `personBehind`, `sellerNumber` (2026-11-09): the gate holds
    // a price off the last one we texted on the house when no person stood
    // behind the book since, and any price above the seller's own number.
    // A house being re-priced has no number of ours (amount 0).
    const sellerNumber = typeof sellerOf === "function" ? Math.round(Number(sellerOf(o)) || 0) : 0;
    if (amount || repricing) numbers.push({ address: o.address, amount: Math.round(down ? down.amount : amount), approved: !repricing && !down && numberApproved(o),
      arv: repricing ? 0 : Math.round(Number(o.arv ?? o.calc?.inputs?.arv) || 0),
      lastQuote: lastQuote ? { amount: lastQuote.amount, ts: lastQuote.ts, ...(lastQuote.low ? { low: lastQuote.low } : {}) } : null,
      personBehind: Boolean(lastQuote) && personSettledAt(o) > lastQuote.ts, sellerNumber,
      ...(repricing ? { repricing: true } : {}) });
    // A higher number we texted that the offer never moved to (Jesse,
    // 2026-09-25: "workable for us at 650" on a 550K offer). Not allowed, and
    // the model is told plainly so it neither repeats nor confirms it.
    const up = !down && booked && !["passed", "expired", "withdrawn", "we_passed", "unavailable"].includes(status) ? ourMoveUp(o, transcript) : null;
    const asking = Number(o.askingPrice ?? o.inputs?.askingPrice ?? o.calc?.inputs?.askingPrice) || 0;
    if (asking) amounts.add(asking);
    const lastSend = (o.sends || []).filter((s) => s && s.ts).sort((a, b) => String(b.ts).localeCompare(String(a.ts)))[0];
    const age = daysAgo(lastSend?.ts || o.createdAt, now);
    // The letter's terms are things the bot may confirm; the math behind the
    // number is leverage, shown only when the playbook says so.
    const t = o.terms || {};
    const terms = [
      t.closingDays ? `${t.closingDays}-day close` : "",
      t.earnestMoney ? `${fmtMoney(t.earnestMoney)} earnest money` : "",
      t.inspectionDays ? `${t.inspectionDaysMin ? `${t.inspectionDaysMin} to ` : ""}${t.inspectionDays}-day inspection` : "",
      t.condition ? "as-is" : "",
    ].filter(Boolean).join(", ");
    if (t.earnestMoney) amounts.add(Math.round(t.earnestMoney));
    const arv = Number(o.arv ?? o.calc?.inputs?.arv) || 0;
    const repairs = Number(o.repairs ?? o.calc?.inputs?.repairs) || 0;
    // Showing our work (shared/offer-breakdown.js): what it's worth fixed up,
    // less closing, holding and the work, and profit and risk is what's left.
    // The walk only ties to the number in play when that number is the
    // book's own — not after we came down by text, and not a price set above
    // what the costs leave room for. Then the method is described, not added up.
    // A range we floated on the book's number: its top is our number, and
    // the bottom may be said again only as the bottom of that range.
    const range = amount && !down ? liveRange(o) : null;
    if (range) { if (sayable) amounts.add(Math.round(range.low)); ranges.push({ low: range.low, high: range.high }); }
    const math = showMath && amount ? (o.math || compactMath(offerMath(o))) : null;
    const ties = Boolean(math) && !down && !(math.premium > 0) && Math.abs(math.total - amount) < 1000;
    // The value and the work behind such a number go with it, unless we've
    // already told them.
    if (showMath && !stalePrice && (nobodys || !sayable)) for (const n of [arv, repairs]) if (weSaidFigure(n, `${onFile}\n${transcript}`)) amounts.add(n);
    if (showMath && !repricing) {
      if (sayable) for (const n of [arv, repairs]) if (n > 0) amounts.add(n);
      if (ties) {
        if (sayable) for (const n of mathAllowedAmounts(math)) amounts.add(n);
        // Profit and risk is never given a figure; the gate holds a text that does.
        if (math.residual > 0) hidden.add(math.residual);
      }
    }
    // A counter on the book is always THEIRS. "countered at $650,000" read
    // as ours once — say whose it is.
    const counters = (o.statusHistory || []).filter((h) => h?.status === "countered").slice(-2)
      .map((h) => (Number(h.amount) > 0
        ? `they countered at ${fmtMoney(h.amount)} ${dateWord(h.ts)}`
        : `they countered${h.note ? ` (${theirs(String(h.note).slice(0, 60))})` : ""} ${dateWord(h.ts)}`));
    const heat = offerHeat(o);
    // A yes to a higher number than ours now is not a yes to ours (3418
    // Wetmore Ave, 2026-10-03): say whose number it was, so the bot asks
    // instead of telling them they agreed.
    const above = agreedAboveOurNumber(o);
    const realm = above
      ? `the agent said ${fmtMoney(above.amount)} was in the realm; we have since come down to ${fmtMoney(above.book)}, and they have NOT agreed to ${fmtMoney(above.book)} — ` +
        `don't call it agreed or ask them to write it up "at" it as if it were, and never say ${fmtMoney(above.amount)} again; find out plainly whether the seller would take ${fmtMoney(above.book)}`
      : o.realm?.answer === "yes" ? "agent said the number is in the realm" : "";
    const parts = [
      `${o.address}:`,
      stalePrice
        ? "not sent: being re-priced (no number yet) — we never sent or texted a number on it, so never give one, never say \"the number we sent\", and never promise a time for it"
        : down
        ? `our cash offer was ${fmtMoney(amount)}, then WE CAME DOWN TO ${fmtMoney(down.amount)} ${dateWord(down.ts)} ("${down.text}") and the seller is deciding on that — ` +
          `${fmtMoney(down.amount)} is our number on this house. Never say ${fmtMoney(amount)} again, and never say the offer is "still good" at it`
        : amount ? `our cash offer ${fmtMoney(amount)}`
        // A held run is finished, not in progress: someone on the team is
        // checking the numbers, and "coming shortly" would be a promise.
        // Draft only (2026-10-16): Matt prices it himself. No figure and no
        // time: 71 "I'll have your number today" promises went unkept. And no
        // "get back to them" (2026-11-09 audit: the line said it, and the bot
        // said "today"); the bot is Matt, so it's "you", and no team.
        // And no "you are looking at it yourself" (2026-12-10 audit, BOT-3):
        // nobody is, while the price card waits, so the bot said it was.
        : nobodys || (status === "draft" && isDraftOnly(o)) ? "NO NUMBER YET (priced by hand): never a figure, a range, a time or a day, and never say you're working on it, looking at it, running numbers or getting back to them. Say there's no number on it yet only if they ask. If the seller's number is unknown, ask it once; otherwise ask about their timing"
        : status === "draft" ? `${o.autoUnderwrite?.held?.length ? "numbers held for a second look on our side" : "still being underwritten"} (no number yet): never a figure, a range, a time or a day for it, and never say you'll get back to them with it`
        : "no amount recorded",
      range ? `— we floated "${rangeWords(range)}" by text ${dateWord(range.at)}: our number is ${fmtMoney(amount)}, the top of it; the bottom was never an offer on its own (never say ${Math.round(range.low / 1000)} by itself), and if they name a number inside it, a person decides` : "",
      // A high-stakes house (2026-10-15): the number isn't firm yet.
      (() => {
        const st = amount && !down && typeof stanceOf === "function" ? stanceOf(o) : null;
        return st?.mode === "range"
          ? `— RANGE ONLY until we have ${stanceWaitingFor(st)} (${st.why}): talk about it as a rough range topped by ${fmtMoney(amount)}, never as a firm number, "our offer" or a written offer, and don't ask them to write it up yet`
          : "";
      })(),
      asking ? `(asking ${fmtMoney(asking)})` : "",
      terms ? `terms: ${terms}` : "",
      showMath && ties
        ? `[our math: we base it on about ${math.pctOfArv}% of what it's worth fixed up, less the work — ARV ${fmtMoney(math.arv)}; ` +
          `closing to buy and resell about ${fmtMoney(math.closing)} (agents' commissions and closing); ` +
          `holding about ${fmtMoney(math.holding)} for ${math.months} months (loan interest and points, taxes, insurance, utilities); ` +
          `rehab ${math.repairs ? fmtMoney(math.repairs) : "none"}; what's left is our profit and risk (never give it a figure) = the offer]`
        : showMath && !repricing && (arv || repairs)
          ? `[our math: ARV ${arv ? fmtMoney(arv) : "n/a"}; rehab ${repairs ? fmtMoney(repairs) : "n/a"}; less closing, holding and our profit and risk = the offer` +
            ` — the figures don't tie to the number in play (it was capped, set by hand, or we came down since): describe the method, don't do the arithmetic out loud]`
          : "",
      up
        ? `— WE TEXTED ${fmtMoney(up.amount)} ${dateWord(up.ts)} ("${up.text}"), but the offer was never revised to it. ` +
          `It is NOT our number: never repeat it, confirm it, or treat a yes as agreement to it. A person is settling the price — never promise a call; say they can call you whenever`
        : "",
      `— status: ${statusWord(status)}`,
      status === "we_passed" && reopensOnTheirNumbers(o)
        ? "— we passed on it before we ever priced it, and it is OPEN TO THEIR NUMBERS: don't chase it, but if they give their value, " +
          "the work, or a price on it, thank them and say you'll run it on their numbers and come back with ours — never say we've moved on " +
          "from it, and name no number yet"
        : status === "we_passed" ? "WE WALKED AWAY from this house: closed on our side, do not chase it or name its number; " +
          "if they say yes to our number on it, never say we've moved on: thank them and say you'll confirm it with them today (a person reopens it)" +
          // Why, when Matt said (WE_PASS_REASONS): the one reason the bot may give.
          (wePassReasonOf(o) ? `. WHY WE PASSED (${wePassReasonOf(o).label.toLowerCase()}): ${passWordsFor(o)}` : "") : "",
      status === "unavailable" ? "THE HOUSE IS GONE (sold or off the market, per the agent): do not chase it or name its number; if it comes back, a person re-offers" : "",
      lastSend ? `sent ${agoWord(age)} by ${(lastSend.channels || []).join("+") || "message"}` : status === "draft" || stalePrice ? "" : "not sent yet",
      // No expiry date: the offer stands until they answer, and a date here
      // is what had the bot telling agents an offer had lapsed.
      counters.length ? `history: ${counters.join("; ")}` : "",
      realm,
      // Step 4 of the goal is reached: what's left is getting it written up.
      // Only an agreed number ends the price talk. Warm words ("the number
      // might work", "taking it to the seller") are not a yes: on 1010
      // Bellevue (2026-10-04) this line told the bot price was done while
      // the agent was asking us to come up, and it asked him for a number
      // he'd already given.
      heat && !up ? (priceAgreed(o)
        ? (numberApproved(o)
          ? `HOT (${heat.reason}) — the price conversation is done; the next step is asking them to write it up on ${offerForms(o.address)} forms for us to sign`
          // Agreed, but not a number Matt has approved (2026-10-15).
          : `AGREED (${heat.reason}) at ${fmtMoney(amount)}, but the number is NOT APPROVED on our side yet — don't ask them to write it up, ` +
            `use ${offerForms(o.address)} forms or represent us on it yet; say you'll confirm the number on our side today and come right back`)
        : `warm (${heat.reason}) — they're weighing our number, nothing is agreed; answer what they last said before asking anything new`) : "",
      o.statusNote ? `note: ${theirs(String(o.statusNote).slice(0, 120))}` : "",
      superseded.length ? `(${superseded.length} older offer${superseded.length === 1 ? "" : "s"} on this house superseded — this is the only number on it; never quote an older one)` : "",
    ].filter(Boolean);
    lines.push(`- ${parts.join(" ")}`);
  }
  // An older row's number is stale unless the live book says it too.
  for (const n of older) if (!amounts.has(n)) stale.add(n);
  for (const n of stale) amounts.delete(n);
  // A hidden figure that is also a figure we may say (profit and risk equal
  // to the work, say) can't be told apart in a text, so it isn't hidden.
  for (const n of hidden) if ([...amounts].some((a) => Math.abs(a - n) < 1000)) hidden.delete(n);
  return { text: lines.join("\n"), amounts: [...amounts], stale: [...stale], hidden: [...hidden], ranges, count: rows.length, numbers };
}

// Engine mode (2026-11-09) already keeps this row's number from the bot, with
// its own line. Manual pricing has nothing to take out of it, so the line and
// the claims check stay as they were.
const heldBackAlready = (o, { engineMode, transcript, offers }) => engineMode && awaitingReprice(o) && !lastQuoteOnHouse(o, transcript, { offers });

/**
 * unsaidNumber(offer, { waits, transcript, onFile, offers, events }) → boolean
 *
 * The one thing manual pricing takes out of the bot's book (2026-12-16): a
 * number the app made, that nobody approved and the agent was never given, on
 * a house still open. One they have, in a letter, a float, a text, an email,
 * on a call, or as a lower number typed by hand, stays as it was; so does a
 * house we passed on, lost or closed.
 */
export function unsaidNumber(o, { waits = null, transcript = "", onFile = "", offers = null, events = [] } = {}) {
  if (typeof waits !== "function" || !waits(o)) return false;
  const status = effectiveStatus(o);
  return (status === "draft" || OPEN_STATUSES.has(status)) && !priceAgreed(o)
    && !ourComeDown(o, transcript) && !numberGiven(o, `${onFile}\n${transcript}`, { offers, events });
}

// The tail of a history ledger — the properties they've sent or discussed
// with us before. This is what "thanks again for the Tacoma addresses" is
// built on.
const historyTail = (v, n = HISTORY_LINES_IN_CONTEXT) =>
  String(v || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-n);

// The record first, GHL second. Where the app has a fact it wins; where it
// has none the GHL field fills the gap — so a contact with an empty record
// reads exactly as it did before the record existed, and one with a full
// record reads from the source of truth. Same 400-char slices either way.
const EVENTS_IN_CONTEXT = 12;
export const recordOverCustom = (custom = {}, facts = null) =>
  facts && !factsEmpty(facts) ? { ...custom, ...factsAsCustom(facts) } : custom;
// The ledger the prompt shows: the newest EVENTS_IN_CONTEXT ledger events,
// oldest first, in the same line format the GHL field carries — or the tail
// of the GHL field when the record has nothing.
export function historyFromRecord(events = [], party, fallbackField) {
  const ledger = ledgerEvents(events, party).slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (ledger.length) return ledger.slice(-EVENTS_IN_CONTEXT).map(eventToHistoryLine);
  return historyTail(fallbackField);
}

// Off-market (shared/off-market.js): whether it's been a month since we last
// asked them for houses before they hit the market, and whether they've
// brought us one — a proven source is treated like one.
function offMarketLines({ offers = [], events = [], now = Date.now() }) {
  const days = offMarketAskDaysAgo(events, now);
  const ask = days == null || days >= OFF_MARKET_ASK_EVERY_DAYS
    ? `OFF-MARKET ASK: not asked in the last ${OFF_MARKET_ASK_EVERY_DAYS} days — you may ask once, lightly, at a natural close.`
    : `OFF-MARKET ASK: we asked ${days <= 1 ? "a day" : `${days} days`} ago — don't ask again yet.`;
  const theirs = (offers || []).filter((o) => isOffMarket(o)).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
  return [ask, theirs ? `They have brought us an off-market house before (${String(theirs.address || "").split(",")[0]}) — a proven source; thank them like one.` : ""].filter(Boolean).join("\n");
}

// Matt prices every house himself (autoUnderwriteMode draft or skeleton):
// said on every reply, the first one too. The house's own "NO NUMBER YET"
// line only reaches the model once its draft exists, and the first reply was
// written before that — "let me run the numbers and text you where we'd
// land", a promise nobody kept (2026-10-22 audit: 27 of 100 unkept).
// Scoped to houses with no number yet (2026-11-04): a confident Bricked read
// sends a number by itself, and the line had read "every house is priced by
// hand… never give a figure", against our own offer on the book.
// "Say you'll take a look at it" went (2026-12-10 audit, BOT-3): a promise of
// work nobody is doing until the price card reaches Matt.
export const MATT_PRICES_LINE = "PRICING A NEW HOUSE: a house with no number in OUR OFFERS yet is priced by hand. When they name one, never say you'll run the numbers or text them where we'd land, and never give a figure, a range or a time for it. Don't say what you'll do with it. Ask what the seller would take and how soon they need to move. A house already in OUR OFFERS is not new: follow the book for it.";

export function buildAgentContext({ offers, custom: rawCustom = {}, now = Date.now(), showMath = false, events = [], facts = null, transcript = "", highStakes = null, mattPrices = false,
  engineMode = false, waits = null, onFile = "" }) {
  const custom = recordOverCustom(rawCustom, facts);
  const stanceOf = highStakes?.enabled ? (o) => numberStance({ offer: o, dossier: propertyDossier(events, o.address), highStakes }) : null;
  const sellerOf = (o) => sellerOwnNumber({ offer: o, dossier: propertyDossier(events, o.address), events })?.amount || 0;
  const book = summarizeOffers(offers, { now, showMath, transcript, stanceOf, engineMode, waits, onFile, sellerOf, events });
  const amounts = new Set(book.amounts);

  // The listing that made us reach out in the first place. Its list price
  // is a number the reply may say; its days on market is the opener.
  const hookAddress = String(custom.hook_address || "").trim();
  const hookPrice = Number(String(custom.hook_price ?? "").replace(/[$,\s]/g, "")) || 0;
  const hookDom = Number(String(custom.hook_dom ?? "").replace(/[^\d]/g, "")) || 0;
  if (hookPrice) amounts.add(Math.round(hookPrice));
  const hook = hookAddress
    ? `THE LISTING WE FIRST REACHED OUT ABOUT: ${hookAddress}` +
      (hookPrice ? ` — listed at ${fmtMoney(hookPrice)}` : "") + (hookDom ? `, ${hookDom} days on market` : "")
    : "";
  const history = historyFromRecord(events, "agent", custom.agent_deal_history);
  // What the agent said a property is worth and costs — newest per address.
  // Shown so the reply doesn't ask twice and can hold their number next to
  // ours; their figures are allowed in a reply (they said them) but are
  // never ours to quote as an offer.
  const takes = new Map();
  for (const e of [...events].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    if (e?.type === "agent_estimate" && e.address) takes.set(addressKey(e.address), e);
  }
  const takeLines = [...takes.values()].slice(-4).map((e) => {
    const d = e.data || {};
    if (d.arv) amounts.add(Math.round(d.arv));
    if (d.rehab) amounts.add(Math.round(d.rehab));
    return `- ${e.address}: ${[d.arv ? `worth ${fmtMoney(d.arv)} done` : "", d.rehab ? `about ${fmtMoney(d.rehab)} of work` : ""].filter(Boolean).join(", ")}${d.note ? ` — "${d.note}"` : ""}`;
  });

  // The dossier on the property they're on about — what we have, and the
  // next thing to ask. The subject property is the one the underwriter
  // will read, so it is the one the checklist is for.
  const subject = String(custom.subject_property || "").trim();
  // A subject we walked away from (1921 Lopez Way, 2026-10-20): its
  // checklist and the step planned before the pass had the bot asking the
  // agent what a house we'd passed on was worth fixed up, twice. Not one
  // the sweep passed on unpriced: that one is open to their numbers.
  const left = subject ? walkedAwayFrom(offers || [], { address: subject }) : null;
  const passedSubject = left && !reopensOnTheirNumbers(left) ? left : null;
  const fields = fieldLines(custom, passedSubject ? AGENT_FIELD_KEYS.filter((k) => k !== "suggested_next_action") : AGENT_FIELD_KEYS);
  const dossier = subject && !passedSubject ? propertyDossier(events, subject) : null;
  let dossierText = "";
  if (passedSubject) {
    const why = wePassReasonOf(passedSubject);
    // Its words only say "we couldn't get it to a number" when one was made
    // (passWordsFor), and a house our own text asked about was never theirs
    // to send (broughtBy): the 2026-11-09 audit.
    const whyWords = why ? passWordsFor(passedSubject) : "";
    const ours = broughtBy({ address: passedSubject.address || subject, events, before: passedSubject.createdAt || null }) === "us";
    dossierText = passedSubject.status === "unavailable"
      ? `${subject} IS GONE (sold or off the market, per the agent): ask nothing more about it, and ask whether they have anything else that needs work.`
      : `WE PASSED ON ${subject}${why ? ` (why: ${whyWords})` : ""} — the house they're on about is closed on our side. ` +
        "Ask nothing more about it (what it's worth, the work, the seller, the timing) and never say you'll run numbers on it. " +
        "If we haven't told them since we passed — nothing in the thread after the pass says so — tell them in this reply: " +
        (ours ? "thank them for getting back to us on it (our own text asked them about it; never say they sent it)" : "thank them for sending it") +
        `, say plainly we're going to pass${why ? " and why, in those few words" : ""}, and ask whether they have anything else that needs work. ` +
        "Once they've been told, don't say it again: answer what they write and turn to the next house. A yes to a number we gave or a new price on it follows WE PASSED.";
  } else if (dossier && (Object.keys(dossier.have).length || dossier.missing.length < PROPERTY_DETAIL_FIELDS.length)) {
    const haveLines = PROPERTY_DETAIL_FIELDS.filter((f) => dossier.have[f.key]).map((f) => {
      const v = dossier.have[f.key].value;
      if (f.number) amounts.add(Math.round(Number(v)));
      return `- ${f.label}: ${f.number ? fmtMoney(v) : f.values ? String(v).replace(/_/g, " ") : v}`;
    });
    const core = dossier.asks.filter((f) => f.priority === "core");
    const nice = dossier.missing.filter((f) => f.priority !== "core");
    dossierText = `WHAT WE HAVE ON ${subject}:\n${haveLines.join("\n")}` +
      (core.length ? `\nSTILL MISSING (ask for ONE of these, the most useful next): ${core.map((f) => f.ask).join("; ")}` : "\nNothing we need is missing — it's ready for our numbers.") +
      (nice.length ? `\nDON'T ASK, BUT FILE IF THEY SAY IT: ${nice.map((f) => f.ask).join("; ")}` : "");
  } else if (subject) {
    const seen = new Set();
    const coreAsks = CORE_DETAIL_FIELDS.filter((f) => { const g = f.askGroup || f.key; if (seen.has(g)) return false; seen.add(g); return true; });
    dossierText = `WHAT WE HAVE ON ${subject}: nothing yet.\nSTILL MISSING (ask for ONE of these, the most useful next): ${coreAsks.map((f) => f.ask).join("; ")}` +
      `\nDON'T ASK, BUT FILE IF THEY SAY IT: ${PROPERTY_DETAIL_FIELDS.filter((f) => f.priority !== "core").map((f) => f.ask).join("; ")}`;
  }
  // We run our own numbers (Matt, 2026-10-21). Until then this block also
  // handed the model our ARV and rehab to float — "I'm thinking 850K ARV and
  // 200K+ of rehab. What do you think?" — to draw out theirs.
  if (subject) {
    dossierText += `\nNEVER ASK THEM what it's worth fixed up, what the work would run, or what work it needs: we run our own numbers ` +
      `(agents push back, "you're the flipper"). The one gut check, big-ticket work or a refresh, is all we ask about the work.`;
  }

  // Houses they named with no number yet (2026-10-13: a street name and a
  // triplex, no numbers). Each is a lead; the address is the next ask,
  // and a bare "it's 1412" is about one of these.
  const awaiting = housesAwaitingAddress({ events, offers, now });
  const awaitingLines = awaiting.map((h) => {
    if (h.sellerAsk) amounts.add(Math.round(h.sellerAsk));
    return `- ${h.address || `${h.label} (no street yet)`}${h.sellerAsk ? `, asking ${fmtMoney(h.sellerAsk)}` : ""}${h.note ? ` — ${h.note}` : ""} (named ${String(h.at || "").slice(0, 10)})`;
  });

  const text = [
    book.count
      ? `OUR OFFERS TO THIS AGENT (newest first — the only numbers you may quote):\n${book.text}\n` +
        // The operator's "never quote a number" rules are about numbers we
        // haven't committed to. A sent offer is in their inbox already.
        // The underwrite's number is the number we're going to stand behind.
        // Asked "what can you do?", the bot gives it — roughly, without the
        // math — and the agent's answer (yes / tight / no) drives the rest.
        "An offer WITH a number that hasn't been sent yet is our underwritten number: when they ask what we can do, " +
        "give it as a rough figure — \"based on our analysis we can likely do around 450ish\" — rounded to the " +
        "nearest thousand or down to a round number (never up), with no dollar sign, and ask whether that works " +
        "for the seller. A yes means our letter of intent goes over and we ask them to write the official offer on NWMLS forms (OREF for an Oregon house) for us to sign. " +
        (showMath
          ? "If they ask how we got there or push on the number, follow the MATH rule: walk them through the [our math] line beside it (never a figure on profit and risk, never how we exit). "
          : "Don't explain how we got there (ARV, repairs, fees). ") +
        "Don't volunteer it unless they ask: the float brings it up on its own. " +
        "An offer marked SENT is on paper: if they ask for the number or the terms, restate it " +
        "from this list. It stands until they answer: never say it expired or lapsed, and if they ask whether it's " +
        "still good, it is. Rules against quoting numbers are about numbers we don't have; these we do. Never promise " +
        "an offer on an address that already has one sent; refer to the one they have. An offer with no number " +
        "yet is still being worked: never make up timing or a figure for it."
      : "OUR OFFERS TO THIS AGENT: none on record.",
    dossierText,
    awaitingLines.length
      ? `HOUSES THEY NAMED THAT WE DON'T HAVE AN ADDRESS FOR YET (their leads — get the exact address of each; a house number they send now is one of these):\n${awaitingLines.join("\n")}`
      : "",
    takeLines.length ? `THE AGENT'S OWN TAKE (their numbers, not ours — don't ask again, don't adopt them):\n${takeLines.join("\n")}` : "",
    hook,
    history.length ? `PROPERTIES THEY'VE SENT OR DISCUSSED WITH US BEFORE (oldest first):\n${history.map((l) => `- ${l}`).join("\n")}` : "",
    emailContextText(events),
    fields.length ? `WHAT WE KNOW ABOUT THEM:\n${fields.join("\n")}` : "",
    offMarketLines({ offers, events, now }),
    mattPrices ? MATT_PRICES_LINE : "",
  ].filter(Boolean).join("\n\n");
  return {
    text, amounts: [...amounts].filter((n) => !book.stale.includes(n)), forbiddenAmounts: [], staleAmounts: book.stale, hiddenAmounts: book.hidden, ranges: book.ranges, offers: book,
    summary: { offers: book.count, fields: fields.length, hook: Boolean(hookAddress), history: history.length },
  };
}

// The contact's record, when the store has one. A store without the
// tables (a test double, a first boot) answers empty and the GHL fields
// carry the prompt as they always did.
async function loadRecord(store, locationId, contactId) {
  let facts = null;
  let events = [];
  try { facts = (await store.getContactProfile?.(locationId, contactId))?.facts || null; } catch { facts = null; }
  try { events = (await store.listContactEvents?.(locationId, contactId, { limit: 200 })) || []; } catch { events = []; }
  return { facts, events };
}

// The lessons digest, as a context block. It carries no dollar figures by
// construction (post-mortem.js strips them), so the money guard's allowance
// is untouched: these are lines to hold, not numbers to quote.
export function lessonsContextText(digest = "") {
  const d = String(digest || "").trim();
  if (!d) return "";
  return "NEGOTIATION LESSONS FROM OUR OWN FELL-THROUGH DEALS (hold these lines; they are not numbers to quote and not a script to recite):\n" +
    d.split(/(?<=[.!?])\s+/).filter(Boolean).map((l) => `- ${l.trim()}`).join("\n");
}

// What went out before the part of the thread we read: a float is a number they
// have, even one from before the offer was stamped with it (floatSentAt), and
// so is one in an older text of ours (`onFile`): off the drafts, and, while a
// number still looks unsaid, off the older thread (`readOlder`), where a text
// typed straight into GHL is.
async function whatWentBefore({ store, locationId, contactId, rows, waits, transcript = "", events = [], readOlder = null }) {
  if (!rows.some((o) => waits(o))) return { waits, onFile: "" };
  const [sent, dismissed] = await Promise.all(["sent", "dismissed"].map((status) =>
    Promise.resolve(store.listReplyDrafts?.(locationId, { contactId, status, limit: 200 })).catch(() => []).then((d) => d || [])));
  const still = (o) => waits(o) && !floatSentAt(sent, o.id);
  let onFile = oursOnFile([...sent, ...dismissed]);
  if (typeof readOlder === "function" && rows.some((o) => still(o) && !numberGiven(o, `${onFile}\n${transcript}`, { offers: rows, events, exact: true }))) {
    const older = await Promise.resolve().then(readOlder).catch(() => "");
    if (older) onFile = `${onFile}\n${older}`;
  }
  return { waits: still, onFile };
}

// `numberByHand` (default: mattPrices) feeds only the reply gate's "no number
// yet" check, so a lane with its own prompt (a lot owner) can be priced by hand
// without the agent-worded MATT_PRICES_LINE landing in that prompt.
export async function loadAgentContext({ store, locationId, contactId, custom = {}, now = Date.now(), showMath = false, transcript = "", focusKinds = undefined, highStakes = null, mattPrices = false,
  engineMode = false, waits = null, numberByHand = mattPrices, readOlder = null }) {
  // A house logged for Matt and not pursued isn't in the bot's book.
  const rows = (await store.listOffers(locationId, { contactId, limit: 25, lean: true }).catch(() => [])).filter((o) => !isLogOnly(o));
  const { facts, events } = await loadRecord(store, locationId, contactId);
  let onFile = "";
  if (waits) ({ waits, onFile } = await whatWentBefore({ store, locationId, contactId, rows, waits, transcript, events, readOlder }));
  return { ...buildAgentContext({ offers: rows, custom, now, showMath, facts, events, transcript, highStakes, mattPrices, engineMode, waits, onFile }), pricedOutsideFocus: pricedOutsideFocus(rows, focusKinds),
    // What went out and which calls happened, for the reply gates (shared/reply-claims.js).
    // A house whose number is left out of the book has no number here either.
    claims: claimFacts({ offers: rows.map((o) => (!heldBackAlready(o, { engineMode, transcript, offers: rows }) && unsaidNumber(o, { waits, transcript, onFile, offers: rows, events }) ? { ...o, cashAmount: null } : o)), events, mattPrices: numberByHand, now }) };
}

// Zillow's word for the house: the kind a person set on the offer first, then
// what the underwrite read (a lean row carries it as subjectHomeType).
const RAW_HOME_TYPE = { sfr: "SINGLE_FAMILY", multi_family: "MULTI_FAMILY", manufactured: "MANUFACTURED", commercial: "COMMERCIAL", land: "LOT" };
const homeTypeOf = (o = {}) => {
  const set = normalizeAsset(o.asset);
  if (set?.by === "you") return RAW_HOME_TYPE[set.type];
  const snap = o.snapshot || o.draft || {};
  return snap.subjectInfo?.homeType || snap.comps?.result?.info?.homeType || o.subjectHomeType || (set ? RAW_HOME_TYPE[set.type] : "");
};
// The lot the underwrite read (a lean row carries it as subjectLotSqft).
const lotOf = (o = {}) => (o.snapshot || o.draft || {}).subjectInfo?.lotSqft ?? o.subjectLotSqft ?? null;
const CLOSED_HOUSE = new Set(["passed", "expired", "withdrawn", "we_passed", "unavailable"]);

/**
 * pricedOutsideFocus(offers, focusKinds) → addresses
 *
 * This agent's houses outside what we buy (shared/asset-type.js kindHold,
 * or rural: ruralHold)
 * that we priced anyway — "Underwrite anyway" on Today, or an offer built by
 * hand: the house's current offer has a number and the house isn't closed.
 * The agent-side focus rule names them so the bot talks numbers on them
 * instead of saying we only buy single-family (Matt, 2026-10-02).
 */
export function pricedOutsideFocus(offers = [], focusKinds = undefined) {
  const out = [];
  for (const list of groupHouses((offers || []).filter((o) => o && o.address)).values()) {
    const { current } = resolveHouse(list);
    if (!current || !(Number(current.cashAmount) > 0) || CLOSED_HOUSE.has(effectiveStatus(current))) continue;
    if (kindHold(homeTypeOf(current), focusKinds) || isRuralLot(lotOf(current)) || pricedByHand(current)) out.push(current.address);
  }
  return out;
}

/* ---------- is this a deal you are working yourself? ---------- */

// A deal that is still ours to close. "assigned" counts: the paperwork is
// signed but the file isn't closed, and a stray bot text into that window is
// the worst kind.
export const WORKING_DEAL_STAGES = new Set(["under_contract", "buyer_found", "assigned"]);

/**
 * liveDealHold({ store, locationId, contactId, mode }) → { address, role, stage, status? } | null
 *
 * Whether the bot should keep its hands off this contact because a person is
 * in the middle of a deal with them.
 *
 * Two sides, and they hold for different reasons:
 *
 * ACQUISITION — the listing agent or seller on a property we have under
 * contract. An accepted offer turns cold outreach into a live negotiation,
 * and none of that should be answered by a bot.
 *
 * BUYERS — only the one who is "committed", the buyer signing the assignment.
 * Past that point the deal is paperwork and a bot has nothing to add.
 * "evaluating" is not a handoff: it is every buyer actively weighing the
 * deal, a dozen of them on a good blast, and working them toward a
 * walkthrough is the whole job. A buyer who passed is free for the next one.
 *
 * `mode`: "working" (both sides, the default) | "acquisition" (that side
 * only, so the bot keeps talking to buyers mid-deal) | "off".
 */
export async function liveDealHold({ store, locationId, contactId, mode = "working" }) {
  if (!contactId || mode === "off") return null;
  const theirs = await store.listOffers(locationId, { contactId, limit: 25, lean: true }).catch(() => []);
  const mine = theirs.find((o) => o?.deal && WORKING_DEAL_STAGES.has(o.deal.stage));
  if (mine) return { address: mine.address || "a property", role: "acquisition", stage: mine.deal.stage };
  if (mode !== "working") return null;
  const deals = await store.listDeals(locationId).catch(() => []);
  let found = null;
  for (const o of deals) {
    if (!WORKING_DEAL_STAGES.has(o?.deal?.stage)) continue;
    const link = (o.deal.investors || []).find((i) => i.contactId === contactId);
    if (!link) continue;
    const status = investorStatus(link.status);
    if (!WORKING_INVESTOR_STATUSES.has(status)) continue;
    found = { address: o.address || "a property", role: "buyer", stage: o.deal.stage, status };
    break;
  }
  return found;
}

/* ---------- the investor's book ---------- */

// The price an investor may be quoted on a deal, and the two figures behind
// it that they must never hear. A dataroom's own headline wins when one
// exists — that is the number the investor has already seen — otherwise the
// deal's arithmetic. Both come from the same place the dataroom prints from.
export function investorFacingPrice({ offer, room = null, settings = {} }) {
  const base = dealNumbers({ offer, settings });
  const snap = room?.snapshot?.numbers || null;
  const price = Number(snap?.investorPrice) > 0 ? Number(snap.investorPrice) : base.investorPrice;
  const arv = Number(snap?.arv) > 0 ? Number(snap.arv) : base.arv;
  const repairs = Number(snap?.repairs) > 0 ? Number(snap.repairs) : base.repairs;
  const forbidden = [base.contractPrice, base.assignmentFee, Number(snap?.contractPrice) || 0, Number(snap?.assignmentFee) || 0, Number(offer?.cashAmount) || 0]
    .map((n) => Math.round(n)).filter((n) => n > 0);
  return { price: Math.round(price) || 0, arv: Math.round(arv) || 0, repairs: Math.round(repairs) || 0, forbidden };
}

// A recorded pass reason, in words the model can use. Their own note first —
// "needs to be under 400 for me" says more than "Price too high".
const reasonWords = (r) =>
  r?.code ? (r.note ? `${PASS_REASON_LABEL[r.code]} — "${String(r.note).slice(0, 140)}"` : PASS_REASON_LABEL[r.code]) : "";

// The lot a builder asks about (shared/lot-finder.js BUILDER_PLAYBOOK): size,
// zoning, year built, whether it's a teardown. From the offer's subject record.
function lotFactsOf(offer = {}) {
  const s = offer?.snapshot?.subjectInfo || offer?.draft?.subjectInfo || {};
  const lot = Number(s.lotSqft) || Number(offer?.subjectLotSqft) || 0;
  const parts = [
    lot > 0 ? `${lot.toLocaleString("en-US")} sqft lot` : "",
    s.zoning ? `zoned ${s.zoning}` : "",
    Number(s.yearBuilt) > 0 ? `house built ${s.yearBuilt}, coming down` : "an older house on it, coming down",
    offer?.calc?.underwrite?.assignAt > 0 ? `our price is the price (${fmtMoney(offer.calc.underwrite.assignAt)} to a builder)` : "",
  ].filter(Boolean);
  return parts.join(", ");
}

// beds, baths, sqft, year, lot and zoning off the underwrite's subject
// record (the same one the blast text reads, shared/blast-text.js dealFacts).
function houseSize(offer = {}) {
  const f = dealFacts(offer);
  const subj = offer?.snapshot?.comps?.result?.info || offer?.snapshot?.subjectInfo || {};
  return {
    beds: Number(f.beds) || 0, baths: Number(f.baths) || 0, sqft: Number(f.sqft) || 0, year: Number(f.yearBuilt) || 0,
    lotSqft: Number(f.lotSqft) || Number(subj.lotSqft || subj.lotSize) || 0,
    zoning: String(f.zoning || subj.zoning || "").trim().slice(0, 24),
  };
}
const sizeWords = (z = {}) => [
  [z.beds ? `${z.beds}bd` : "", z.baths ? `${z.baths}ba` : "", z.sqft ? `${Math.round(z.sqft).toLocaleString("en-US")} sqft` : ""].filter(Boolean).join(" "),
  z.year > 1500 ? `built ${Math.round(z.year)}` : "",
  z.lotSqft ? `${Math.round(z.lotSqft).toLocaleString("en-US")} sqft lot` : "",
  z.zoning ? `zoned ${z.zoning}` : "",
].filter(Boolean).join(", ");

const dealLine = (d) => {
  const money = d.lot
    ? [d.price ? `price ${fmtMoney(d.price)}${d.agreed ? " (agreed with them; hold it, do not reopen it)" : ""}` : "price not set yet", `a teardown lot: ${d.lot}`].join(", ")
    : [
    d.price ? `buyer price ${fmtMoney(d.price)}${d.agreed ? " (agreed with them; hold it, do not reopen it)" : ""}` : "price not set yet",
    d.arv ? `ARV ${fmtMoney(d.arv)}` : "",
    d.repairs ? `est. repairs ${fmtMoney(d.repairs)}` : "",
  ].filter(Boolean).join(", ");
  // "blasted" is not a status on the deal — it means the dispo tag says the
  // deal went out to them and nothing has come back.
  const status = d.linkStatus
    ? ` — ${d.linkStatus === "blasted" ? "we sent them this one, no answer yet" : `they are ${d.linkStatus}`}`
    : "";
  // Why they said no last time. The point of carrying it: don't re-pitch the
  // same objection back at them as if they never raised it.
  const said = d.reason ? ` — their reason: ${d.reason}` : "";
  const stage = d.stage === "buyer_found" ? " — a buyer is already lined up" : "";
  const invite = d.invite
    ? ` — dataroom link sent ${dateWord(d.invite.sentAt || d.invite.createdAt)}${d.invite.viewCount ? `, opened ${d.invite.viewCount}× (last ${dateWord(d.invite.lastViewedAt)})` : ", not opened yet"}`
    : "";
  // The walkthrough (shared/showing.js): the window buyers are invited to,
  // how they get in, and where this buyer stands on it.
  const walk = (d.showing || []).length ? `\n    ${d.showing.join("\n    ")}` : "";
  // The kind of house, first: a mobile home in a park is not a house, and a
  // buyer who asks "what is it?" gets the truth (shared/asset-type.js).
  const kind = d.kind ? `${d.kind} — ` : "";
  // The record's answers to what buyers ask ("is it septic?"); say only these.
  const about = (d.facts || []).length ? ` — about the house: ${d.facts.join(", ")}` : "";
  const sized = d.lot ? "" : sizeWords(d.size);
  const size = sized ? ` — size: ${sized}` : "";
  // How WE describe it: the rehab level Matt picked and the package headline.
  // These are the only words for the house's condition the bot may use — a
  // deal without them is described by its numbers (3511 NE 153rd St,
  // 2026-09-29: "heavy rehab" was nobody's word).
  const ours = [d.rehabLevel ? `${d.rehabLevel} rehab` : "", d.ownWords ? `"${d.ownWords}"` : ""].filter(Boolean);
  const words = ours.length ? ` — in our words: ${ours.join(", ")}` : "";
  return `- ${d.address}: ${kind}${money}${size}${about}${words}${status}${said}${stage}${invite}${walk}`;
};

/**
 * buildInvestorContext({ investor, deals, invites, custom, now })
 *
 * `deals` — [{ offer, room }] for every live deal; `invites` — the investor's
 * dataroom invites. Pure. Returns { text, amounts, forbiddenAmounts, summary }.
 */
// A dispo blast tags the investor "<prefix>-<label>", the label typed by the
// operator (usually the street line). Match either way round — a tag that is
// a prefix of the address slug, or the street slug that is a prefix of the
// tag — so "dispo-2010-ne-54th-st" finds 2010 NE 54th St, Seattle.
const slug = (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
export function blastTagged(tags = [], address = "", prefix = "dispo") {
  const p = slug(prefix) || "dispo";
  const full = slug(`${p}-${address}`);
  const street = slug(`${p}-${String(address || "").split(",")[0]}`);
  if (street === p || street.length <= p.length + 1) return false;
  return (tags || []).some((raw) => {
    const t = String(raw || "").trim().toLowerCase();
    if (!t.startsWith(`${p}-`) || t === `${p}-blast`) return false;
    return t === street || t === full || full.startsWith(`${t}-`) || t.startsWith(`${street}-`);
  });
}

export function buildInvestorContext({ investor = {}, deals = [], invites = [], custom: rawCustom = {}, contactId = "", tags = [], blastPrefix = "dispo", now = Date.now(), events = [], facts = null }) {
  const custom = recordOverCustom(rawCustom, facts);
  // A record with facts outranks the dispo cache's buy box: the cache is a
  // copy of GHL, and the record is what GHL is a copy of.
  const buybox = facts && !factsEmpty(facts) ? normalizeBuybox(custom) : (investor.buybox || normalizeBuybox(custom));
  const profile = buildBuyboxProfile({ ...investor, buybox }, { maxChars: 900 });
  const inviteByRoom = new Map();
  // The newest invite per room: every link sent is its own row, and the
  // "no second link inside a day" rule reads this one's sentAt.
  const inviteAt = (i) => Date.parse(i?.sentAt || i?.createdAt || "") || 0;
  for (const i of invites) {
    if (!i?.dataroomId) continue;
    const had = inviteByRoom.get(i.dataroomId);
    if (!had || inviteAt(i) > inviteAt(had)) inviteByRoom.set(i.dataroomId, i);
  }

  const amounts = new Set();
  const forbidden = new Set();
  if (buybox.priceMin) amounts.add(Math.round(buybox.priceMin));
  if (buybox.priceMax) amounts.add(Math.round(buybox.priceMax));

  const linked = [];
  const candidates = [];
  const gone = [];
  for (const { offer, room = null, settings = {} } of deals) {
    if (!offer?.deal) continue;
    const link = (offer.deal.investors || []).find((i) => i.contactId === contactId) || null;
    const blasted = blastTagged(tags, offer.address, blastPrefix);
    if (GONE_DEAL_STAGES.has(offer.deal.stage)) {
      if (link || blasted) gone.push({ address: offer.address || "a property", stage: offer.deal.stage, at: offer.deal.updatedAt || "", theirs: link?.status || null, reason: reasonWords(link?.reason) });
      continue;
    }
    if (!INVESTOR_DEAL_STAGES.has(offer.deal.stage)) continue;
    // Committed to someone else: never a candidate, and to a buyer who already
    // knows it, only "spoken for" — no numbers to quote.
    if (dealSpokenFor(offer.deal) && link?.status !== "committed") {
      if (link || blasted) gone.push({ address: offer.address || "a property", stage: "spoken_for", at: offer.deal.updatedAt || "", theirs: link?.status || null, reason: reasonWords(link?.reason) });
      continue;
    }
    // Soft-committed to someone else: outreach on it is paused, and the bot
    // offering it in a reply IS outreach. Gunnar Eklund (2026-09-21) asked for
    // anything near Lake Stevens and was pitched 23706 138th Dr SE, numbers
    // and all, with a soft commit on it. A buyer already on the deal keeps it
    // — a soft commit is a maybe, and nobody looking is told it's gone — but
    // it is never brought up to anyone new, and its numbers stay out of what
    // the bot may say.
    if (!link && !blasted && dealOutreachPaused(offer.deal)) continue;
    const n = investorFacingPrice({ offer, room, settings });
    // A price the investor band agreed with THIS buyer is their price from
    // here on. What they must never hear grows with it: the fee they are
    // actually paying, and how far we came down.
    const agreed = Math.round(Number(link?.agreedPrice?.amount) || 0);
    if (agreed > 0 && agreed < n.price) {
      const contract = Math.round(Number(offer.deal.contractPrice) || Number(offer.cashAmount) || 0);
      n.forbidden.push(...[agreed - contract, n.price - agreed].filter((x) => x > 0));
      n.price = agreed;
      n.agreed = true;
    }
    const row = {
      address: offer.address || "a property", stage: offer.deal.stage,
      linkStatus: link ? investorStatus(link.status) : (blasted ? "blasted" : null), blasted,
      price: n.price, agreed: Boolean(n.agreed), arv: n.arv, repairs: n.repairs, invite: room ? inviteByRoom.get(room.id) || null : null,
      offerId: offer.id, reason: reasonWords(link?.reason), kind: assetPhrase(assetOf(offer)),
      // A luxury lot (shared/asset-type.js): the builder reads the lot, never a rehab level.
      lot: isLuxuryLot(offer) ? lotFactsOf(offer) : null,
      rehabLevel: isLuxuryLot(offer) ? "" : pickedRehabLevel(offer), ownWords: blastNote(room?.snapshot?.headline || "", 140),
      // What buyers ask before they decide — septic, garage, the street, an
      // easement — from the record, so the bot answers instead of guessing.
      facts: buyerFacts(offer).facts,
      // Only a deal we hold the house on has a walkthrough to invite them to.
      showing: [
        ...(offer.deal.stage === "under_contract" ? showingContextLines(offer.deal.showing, { contactId, now }) : []),
        // Occupancy and how buyers get in (shared/deal-access.js): what the
        // bot may say about the house itself, and nothing past it.
        ...accessLines(accessFor(offer.deal)),
      ],
      occupancy: accessFor(offer.deal).occupancy,
      // The house's size from the underwrite's subject record, so "how many
      // beds?" or "how big is the lot?" is answered from the record (the
      // 2026-11-23 buyer audit, dispo-8), and the reply gate knows what is
      // and isn't on file (shared/buyer-reply.js factOnFile).
      size: houseSize(offer),
      // A package link the reply can carry (an active room), and a window or
      // an access method a "when can I see it?" can be answered with.
      packageReady: Boolean(room),
      walkOnFile: Boolean((offer.deal.stage === "under_contract" && upcomingWindows(offer.deal.showing, now).length) || accessFor(offer.deal).method),
    };
    if (link || blasted) linked.push(row);
    else {
      const m = matchBuybox(buybox, dealToQuery(offer).query);
      if (m.pass) candidates.push({ ...row, score: m.score, matched: m.matched.length });
    }
    for (const x of [n.price, n.arv, n.repairs]) if (x) amounts.add(x);
    for (const f of n.forbidden) forbidden.add(f);
  }
  gone.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  candidates.sort((a, b) => b.score - a.score || b.matched - a.matched || String(a.address).localeCompare(String(b.address)));
  const matching = candidates.slice(0, MATCHING_DEALS_MAX);

  // A figure that is both allowed and forbidden (a deal with no fee, where the
  // contract price IS the buyer price) is allowed — the guard must not flag
  // the one number we told the model to quote.
  const allowed = [...amounts];
  const forbiddenAmounts = [...forbidden].filter((n) => !amounts.has(n));

  const fields = fieldLines(custom, INVESTOR_FIELD_KEYS);
  const history = historyFromRecord(events, "investor", investor.dealHistory || custom.investor_deal_history);
  const standing = { committed: "they were the buyer", passed: "they passed on it", evaluating: "they were looking at it" };
  const goneLines = gone.slice(0, 3).map((g) => `- ${g.address}: ${GONE_WORD[g.stage] || g.stage}${g.theirs && standing[g.theirs] ? ` — ${standing[g.theirs]}` : ""}${g.reason ? ` (${g.reason})` : ""}`);
  const text = [
    `INVESTOR PROFILE (their buy box, as we understand it):\n${profile}`,
    linked.length ? `DEALS THEY ARE ALREADY ON (sent to them, or they asked):\n${linked.map(dealLine).join("\n")}` : "DEALS THEY ARE ALREADY ON: none.",
    matching.length
      ? `LIVE DEALS THAT FIT THEIR BUY BOX (you may bring these up; quote ONLY the buyer price):\n${matching.map(dealLine).join("\n")}`
      : "LIVE DEALS THAT FIT THEIR BUY BOX: none right now — say we'll reach out when something fits, and ask what they're after.",
    goneLines.length ? `NO LONGER AVAILABLE (if they ask about one of these, say so and offer what fits):\n${goneLines.join("\n")}` : "",
    history.length ? `PROPERTIES THEY'VE LOOKED AT WITH US BEFORE (oldest first):\n${history.map((l) => `- ${l}`).join("\n")}` : "",
    emailContextText(events),
    fields.length ? `WHAT WE KNOW ABOUT THEM:\n${fields.join("\n")}` : "",
  ].filter(Boolean).join("\n\n");

  return {
    text, amounts: allowed, forbiddenAmounts,
    // A builder in front of a lot: the investor-side bot wears the builder playbook.
    lane: [...linked, ...matching].some((d) => d.lot) ? "builder" : "",
    summary: {
      linkedDeals: linked.length, matchingDeals: matching.length, goneDeals: gone.length, invites: invites.length,
      fields: fields.length, history: history.length, buyboxEmpty: !profile.includes("\n"),
    },
    deals: { linked, matching, gone },
  };
}

export async function loadInvestorContext({ store, locationId, contactId, contactName = "", custom = {}, settings = {}, tags = [], now = Date.now() }) {
  let investor = { name: contactName, tags: [], buybox: null };
  try {
    const row = await store.getInvestor(locationId, contactId);
    if (row) {
      investor = {
        name: row.name || row.doc?.name || contactName,
        tags: row.doc?.tags || [],
        buybox: normalizeBuybox(row.doc?.custom || {}),
        lastConvoSummary: row.doc?.lastConvoSummary || custom.last_convo_summary || "",
        lastConvoDate: row.doc?.lastConvoDate || "",
        dealHistory: row.doc?.dealHistory || custom.investor_deal_history || "",
      };
    }
  } catch { /* no investors table yet, or a test store — the live fields below still describe them */ }
  if (!investor.buybox) {
    investor.buybox = normalizeBuybox(custom);
    investor.lastConvoSummary = investor.lastConvoSummary || custom.last_convo_summary || "";
    investor.dealHistory = investor.dealHistory || custom.investor_deal_history || "";
  }

  const offers = await (store.listDeals ? store.listDeals(locationId, { limit: 100 }) : Promise.resolve([])).catch(() => []);
  const deals = [];
  for (const offer of offers) {
    if (!INVESTOR_DEAL_STAGES.has(offer?.deal?.stage) && !GONE_DEAL_STAGES.has(offer?.deal?.stage)) continue;
    if (GONE_DEAL_STAGES.has(offer.deal.stage)) { deals.push({ offer, room: null, settings }); continue; }
    let room = null;
    try {
      const rooms = await store.listDatarooms(locationId, { offerId: offer.id, limit: 5 });
      room = rooms.find((r) => r.status === "active" && r.kind !== "portfolio" && r.kind !== "offer") || null;
    } catch { /* rooms are decoration on the price; dealNumbers still answers */ }
    deals.push({ offer, room, settings });
  }
  let invites = [];
  try {
    if (store.listDataroomInvitesByContact) invites = await store.listDataroomInvitesByContact(locationId, contactId);
  } catch { /* the invite line is decoration */ }

  const { facts, events } = await loadRecord(store, locationId, contactId);
  return {
    ...buildInvestorContext({
      investor, deals, invites, custom, contactId, tags, now, facts, events,
      blastPrefix: String(settings?.dispoBlastTagPrefix || "dispo"),
    }),
    // Which calls happened, for the reply gates (shared/reply-claims.js).
    claims: claimFacts({ events, now }),
  };
}
