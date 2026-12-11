// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// flow.js — the river: how work moved from stage to stage in a window, and
// how much of each hop the machine did on its own.
//
// The Pipeline tab says where every card sits right now. The Funnel says what
// became of the offers we sent. Neither answers "how is the automated system
// flowing today" — agents found, first texts, replies, underwrites, offers,
// floats, counters, contracts, blasts, packages opened, buyers, closes — with
// the machine's share of each. This does, from the same rows those two read:
// contact_events (the timeline), lean offers, and the reply drafts.
//
// Pure. `now`, the window and every row are passed in.

import { effectiveStatus, isAiGenerated, needsAiReview, priceAgreed } from "./offer-status.js";
import { floatedAt } from "./offer-stage.js";
import { EVENT_LABEL, AI_SOURCES } from "./contact-record.js";
import { paperWent } from "./paper-follows.js";
import { addressKey } from "./us-address.js";
import { realCall } from "./talked-to.js";
import { isAutoReply } from "./brush-offs.js";
import { IRRITATED_RX } from "./thread-health.js";

// A deal_promoted that is really a loss: the house went to someone else
// (2026-10-08: 4 of 11 in two weeks). Read off the note, never the phrase —
// our own promotion's ledger phrase is "under contract".
const LOST_HOUSE_RX = /\bno longer available\b|\bnot available\b|\bunder contract (?:with|to) (?:someone|somebody|another|other|a different)\b|\b(?:already|went) (?:pending|under contract)\b|\bsold\b/i;
export const promotedButLost = (e) => {
  const d = e?.data || {};
  return LOST_HOUSE_RX.test([d.note, d.reason, d.summary, e?.note, e?.detail].filter(Boolean).join(" "));
};

const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };
const inWin = (t, a, b) => t != null && t >= a && t < b;

// The thirteen stages, in river order. `side` groups the two rows.
export const FLOW_STAGES = [
  { key: "found",      side: "agent", label: "Found",          hint: "listing agents imported from a pull" },
  { key: "first_text", side: "agent", label: "First text",     hint: "the cold open went out" },
  { key: "replied",    side: "agent", label: "Replied",        hint: "an agent answered, by text or call — the machine's when the bot answered on its own" },
  // 2026-10-15: of every step, a real phone call best predicts a contract.
  { key: "talked",     side: "agent", label: "Talked",         hint: "a phone call with an agent: 45 seconds or more, or one you logged" },
  { key: "underwritten", side: "agent", label: "Underwritten", hint: "an auto-underwrite finished" },
  // The float comes before the paper (2026-10-02): a number goes by text,
  // the written offer follows it. Offered's arrow is the share of the
  // window's floats that are on paper now.
  { key: "floated",    side: "agent", label: "Floated",        hint: "our number went out by text (counted when it went, not when it was queued)" },
  { key: "offered",    side: "agent", label: "Offered",        hint: "the written offer went to the agent" },
  { key: "countered",  side: "agent", label: "Countered",      hint: "they came back with a number — the machine's when the counter band answered it" },
  { key: "contract",   side: "agent", label: "Under contract", hint: "promoted to a deal; the arrow is of the prices agreed in the window" },
  { key: "blasted",    side: "dispo", label: "Blasted",        hint: "deals put in front of buyers" },
  { key: "opened",     side: "dispo", label: "Opened",         hint: "a buyer opened the package" },
  { key: "buyer",      side: "dispo", label: "Buyer",          hint: "a committed buyer" },
  { key: "closed",     side: "dispo", label: "Assigned / closed", hint: "assigned, or closed: once a deal" },
];

// Which side of the river an event belongs to, for the feed's filter.
const DISPO_EVENTS = new Set(["blast_sent", "dataroom_sent", "dataroom_viewed", "investor_evaluating", "investor_committed", "investor_passed", "deal_stage", "feedback"]);
// Stages whose acts are other people's: an agent answering or countering, a
// buyer opening the package or committing. Not yours (2026-11-09).
const THEIR_STAGES = new Set(["replied", "countered", "opened", "buyer"]);

// Did the machine do this? The timeline's own source tells most of it; a
// few events carry an explicit flag.
export function machineDid(ev) {
  const d = ev?.data || {};
  if (d.auto === true) return true;
  if (d.auto === false) return false;
  if (ev.type === "offer_sent") return ["conversation", "underwrite", "after_float", "after_answer", "for_record", "promise"].includes(d.by);
  // The daily outreach autopilot imports into its own batch, "Autopilot ·
  // King, WA", and stamps nothing else — so every agent it found read as
  // found by hand (Matt, 2026-09-14: "why does it say 0 by machine").
  if (ev.type === "import") return d.trigger === "daily" || d.auto === true || /^autopilot\b/i.test(String(d.batchName || ""));
  return AI_SOURCES.has(ev?.source);
}

/**
 * buildFlow({ offers, events, drafts, jobs, now, windowStartMs, windowEndMs })
 *   → { stages, feed, totals, items, itemsTotal, itemsTruncated }
 *
 *   stages  [{ key, side, label, hint, count, machine, person, sub, conversion }]
 *           conversion = share of the previous stage in the same row that
 *           reached this one (null on a row's first stage or when the
 *           previous is 0)
 *   feed    newest first, capped: [{ id, at, type, label, address, contactId,
 *           contactName, offerId, machine, side, detail }]
 *   totals  { machine, person, events }
 *   items   the records behind ONE stage — the drill-down. Empty unless
 *           `itemsFor` names a stage key.
 *
 * `itemsFor` is how a tile explains itself: the count alone says twelve
 * agents replied, and the only useful next question is WHICH twelve. It is
 * opt-in because /flow is polled every thirty seconds — collecting all twelve
 * stages' rows on every poll would multiply the payload to say nothing new,
 * since most of them are already in the feed. With itemsFor null the output
 * is what it always was, byte for byte.
 *
 * The invariant that matters: one bump is one item. The tile's count and the
 * drill-down's length are incremented by the same call, so they cannot drift.
 */
export function buildFlow({ offers = [], events = [], drafts = [], jobs = [], now = Date.now(), windowStartMs, windowEndMs, feedLimit = 200, itemsFor = null, itemsLimit = 300 } = {}) {
  const a = windowStartMs ?? now - 7 * 86400000;
  const b = windowEndMs ?? now;
  // `person` is everything the machine didn't do: `you` (Matt) and `them`
  // (an agent replying or countering, a buyer opening or committing). Until
  // 2026-11-09 all of it read as "by you".
  const counts = Object.fromEntries(FLOW_STAGES.map((s) => [s.key, { count: 0, machine: 0, person: 0, you: 0, them: 0, sub: "" }]));
  const items = [];
  const bump = (key, machine, item = null) => {
    const c = counts[key];
    c.count += 1;
    if (machine) c.machine += 1;
    else { c.person += 1; if (THEIR_STAGES.has(key)) c.them += 1; else c.you += 1; }
    // The stage's verdict wins over the row's own source. A reply is a
    // person's act whoever wrote it down — a text_summary row carries source
    // "conversation" because the BOT summarised the text, not because the
    // agent's text was automated. Stamping the item from the same argument
    // that moved the counter is what makes the two unable to drift.
    if (item && key === itemsFor) items.push(item.machine === machine ? item : { ...item, machine });
  };

  const names = new Map();
  for (const o of offers) if (o?.contactId && o.contactName) names.set(o.contactId, o.contactName);
  for (const d of drafts) if (d?.contactId && d.contactName) names.set(d.contactId, d.contactName);
  for (const e of events) if (e?.contactId && e.data?.contactName) names.set(e.contactId, e.data.contactName);

  /* --- events-driven stages --- */
  const replied = new Set();
  // Agents we spoke with on the phone (talked-to.js realCall), and the ones
  // whose reply said something we can use.
  const talked = new Set(); const useful = new Set(); const usefulFacts = new Set();
  // deal key → the blast event that first put it in front of a buyer. A Map,
  // not a Set, because the machine/person split has to be answerable PER DEAL
  // (see below) and the drill-down needs the row itself.
  const blastedDeals = new Map(); const keylessBlasts = []; let blastedBuyers = 0;
  const openedBuyers = new Set();
  const outreachOpen = new Map(); // contactId → first outreach_sent ms
  // Every time an agent answered, for the reply rate of the agents we first
  // texted in the window (Replied itself counts anyone who said anything).
  const replyTimes = new Map();   // contactId → [ms]
  let listingPings = 0;           // known agents texted about a new listing
  // The first text of an autopilot import is a workflow enrollment written by
  // the same import, carrying its batch — the machine's, like the import.
  const autopilotBatches = new Set(events.filter((e) => e?.type === "import" && e.data?.batchId && machineDid(e)).map((e) => e.data.batchId));
  // A reply is the agent's act; the machine's share of the stage is whether
  // the bot answered it on its own.
  const botAnswered = new Set(drafts.filter((d) => d?.status === "sent" && d.autoSent && d.contactId && inWin(ms(d.sentAt || d.updatedAt), a, b)).map((d) => d.contactId));
  const isRealSend = (e) => Array.isArray(e?.data?.channels) ? e.data.channels.length > 0 : Boolean(e?.data?.by);
  const sentByEvent = new Set(); // offers whose send is already counted from the timeline
  // Under contract: once per offer (or contact + house without one); a stage
  // change back into under_contract writes another deal_promoted. An offer
  // that now reads "no longer available" isn't ours either.
  const contracted = new Set();
  const goneOffers = new Set(offers.filter((o) => o?.id && effectiveStatus(o) === "unavailable").map((o) => o.id));
  // Once per offer (Offered), per deal (Assigned / closed) and per deal and
  // buyer (Buyer) in the window (2026-11-09: an offer sent after its float
  // and again "as promised" counted twice; a deal assigned then closed, twice).
  const offeredKeys = new Set(); const closedDeals = new Set(); const committed = new Set();
  const dealKey = (e) => e.offerId || addressKey(e.address || "") || String(e.address || "").trim().toLowerCase() || e.contactId || "";
  // Assigned / closed reads the deal itself: the first assigned or closed in
  // its stageHistory, once per deal. Its timeline rows came in several
  // copies (the live write, and the contact's ledger read back with no offer
  // on it), and a deal assigned one week and closed the next counted in
  // both (2026-12-10 audit, FUN-08: 29 over twelve weeks against 6 real
  // closes). A row counts only for an offer whose deal has no dated history.
  const SOLD = new Set(["assigned", "closed"]);
  const dealDocs = new Set();
  for (const o of offers) {
    const hist = Array.isArray(o?.deal?.stageHistory) ? o.deal.stageHistory : [];
    if (!o?.id || !hist.some((s) => ms(s?.ts) != null)) continue;
    dealDocs.add(o.id);
    const first = hist.filter((s) => SOLD.has(s?.stage) && ms(s.ts) != null).sort((x, y) => ms(x.ts) - ms(y.ts))[0];
    if (first && inWin(ms(first.ts), a, b)) { closedDeals.add(o.id); bump("closed", false, offerItem(o, first.ts, false)); }
  }
  let handTexts = 0;              // texts you typed in GHL or on the work pane
  for (const e of events) {
    const t = ms(e.at);
    if (!inWin(t, a, b)) continue;
    const m = machineDid(e);
    switch (e.type) {
      case "import": bump("found", m, feedRow(e, names)); break;
      case "outreach_enrolled": if (e.data?.kind === "followup") break; // a second text, not a first
      // falls through — a workflow enrollment is the first text, sent by GHL
      case "outreach_sent": bump("first_text", m || (e.type === "outreach_enrolled" && autopilotBatches.has(e.data?.batchId)), feedRow(e, names)); if (!outreachOpen.has(e.contactId) || t < outreachOpen.get(e.contactId)) outreachOpen.set(e.contactId, t); break;
      // The agent check-in about a fresh listing: a text to an agent we
      // already know, so not a first text — said beside it.
      case "agent_pulse_texted": if (e.data?.reason === "fresh_listing" || e.data?.listingKey) listingPings++; break;
      // A text you typed (hand-reply.js, hand-reply-sweep.js): yours, beside
      // the outbox's own split.
      case "hand_reply": handTexts++; break;
      // Their text as it arrived (inbound_received, written on every inbound
      // once the restart branch lands), else the drafter's summary of it.
      // Either way an agent is counted once.
      case "inbound_received":
      case "text_summary":
      case "call_summary": {
        // An AGENT answering us: never an investor (this is the acquisition
        // row), and a text summary only when it summarises their text — the
        // contact-record backfill writes one for our own machine drafts too.
        // Counted once per contact; the machine's when the bot answered it.
        const theirs = e.type !== "text_summary" || Boolean(String(e.data?.inbound || "").trim());
        if (e.party === "investor" || !theirs) break;
        if (e.contactId) replyTimes.set(e.contactId, [...(replyTimes.get(e.contactId) || []), t]);
        if (e.contactId && !replied.has(e.contactId)) { replied.add(e.contactId); bump("replied", botAnswered.has(e.contactId), feedRow(e, names)); }
        if (e.contactId && usefulReply(e)) useful.add(e.contactId);
        // A real call, once per agent: a person's act.
        if (e.type === "call_summary" && e.contactId && !talked.has(e.contactId) && realCall(e)) { talked.add(e.contactId); bump("talked", false, feedRow(e, names)); }
        break;
      }
      // What they told us that moves a house: one they named, someone else
      // with one, its details, their read on value or work.
      case "house_mentioned": case "referral_mentioned": case "property_details": case "agent_estimate":
        if (e.contactId && e.party !== "investor") usefulFacts.add(e.contactId);
        break;
      // Only a real send: the row the send itself writes carries its channels
      // (and who sent it). The "we offered $X" ledger line is written when an
      // offer is CREATED — counting it made every offer the machine priced and
      // floated read as "you offered" (2026-09-17: 37 of 69 had never been sent).
      case "offer_sent": {
        if (!isRealSend(e)) break;
        const k = e.offerId || `${e.contactId || ""}|${addressKey(e.address || "")}`;
        if (e.offerId) sentByEvent.add(e.offerId);
        if (offeredKeys.has(k)) break;
        offeredKeys.add(k);
        bump("offered", m, feedRow(e, names));
        break;
      }
      case "realm_yes": break; // shown on the float's sub-line
      case "deal_promoted": {
        if (promotedButLost(e) || (e.offerId && goneOffers.has(e.offerId))) break;
        const key = e.offerId || `${e.contactId || ""}|${addressKey(e.address || "") || String(e.address || "").trim().toLowerCase()}`;
        if (contracted.has(key)) break;
        contracted.add(key);
        bump("contract", false, feedRow(e, names));
        break;
      }
      case "blast_sent": {
        blastedBuyers++;
        const key = e.offerId || e.address;
        if (key) { if (!blastedDeals.has(key)) blastedDeals.set(key, e); } else keylessBlasts.push(e);
        break;
      }
      case "dataroom_viewed": if (e.contactId && !openedBuyers.has(`${e.contactId}|${e.offerId || e.address}`)) { openedBuyers.add(`${e.contactId}|${e.offerId || e.address}`); bump("opened", false, feedRow(e, names)); } break;
      case "investor_committed": {
        const k = `${dealKey(e)}|${e.contactId || ""}`;
        if (committed.has(k)) break;
        committed.add(k);
        bump("buyer", false, feedRow(e, names));
        break;
      }
      case "deal_stage": {
        // A row with no offer on it is a ledger line read back: a copy.
        if (!SOLD.has(e.data?.stage) || !e.offerId) break;
        const k = dealKey(e);
        if (closedDeals.has(k) || dealDocs.has(e.offerId)) break;
        closedDeals.add(k);
        bump("closed", false, feedRow(e, names));
        break;
      }
      default: break;
    }
  }
  // Blasted counts DEALS, not buyers — one house in front of four hundred
  // people is one blast — so the buyers ride on the sub-line. The split is
  // per deal: it used to ask "was ANY blast in this window automatic?" and
  // then mark every deal that way, which meant one hand-sent blast among ten
  // automatic ones coloured the whole tile by hand. One bump per deal fixes
  // that and is what lets the drill-down agree with the number above it.
  for (const e of blastedDeals.values()) bump("blasted", machineDid(e), feedRow(e, names));
  // A blast that named neither an offer nor an address can't be folded into a
  // deal; counted on its own only when nothing else claimed the stage.
  if (!blastedDeals.size) for (const e of keylessBlasts) bump("blasted", machineDid(e), feedRow(e, names));
  if (counts.blasted.count) counts.blasted.sub = `${blastedBuyers} buyer${blastedBuyers === 1 ? "" : "s"}`;

  if (listingPings) counts.first_text.sub = `+${listingPings} known agent${listingPings === 1 ? "" : "s"} texted about a new listing`;
  // Of the agents first texted in the window, how many answered after it.
  let cohortReplied = 0;
  for (const [c, t0] of outreachOpen) if ((replyTimes.get(c) || []).some((t) => t >= t0)) cohortReplied++;
  if (outreachOpen.size) counts.replied.sub = `${cohortReplied} of ${outreachOpen.size} first-texted agent${outreachOpen.size === 1 ? "" : "s"} replied`;
  // Useful: a reply about a house or their business, not "who is this", a
  // phone answering for them, or "stop texting me" — or a fact that moves a
  // house. Only agents who replied in the window.
  const usefulN = [...replied].filter((c) => useful.has(c) || usefulFacts.has(c)).length;
  if (replied.size) counts.replied.sub = `${counts.replied.sub ? `${counts.replied.sub} · ` : ""}${usefulN} useful`;

  /* --- offer-driven stages --- */
  let held = 0, clear = 0, realmYes = 0, floats = 0, floatsOnPaper = 0, agreedN = 0;
  const counteredInWin = (o) => (o.statusHistory || []).some((h) => h.status === "countered" && inWin(ms(h.ts), a, b))
    || (o.counter?.at && inWin(ms(o.counter.at), a, b));
  // A send that worked, on the offer's own ledger.
  const sentInWin = (o) => (o.sends || []).some((s) => inWin(ms(s.ts), a, b) && (!s.results || Object.values(s.results).some((r) => r?.ok)));
  for (const o of offers) {
    if (!o?.id) continue;
    const created = ms(o.createdAt);
    // Every offer item is stamped with the timestamp that QUALIFIED it for
    // the stage — not createdAt — or the drill-down's day grouping would file
    // a Tuesday underwrite of a Friday offer under Friday.
    const uwAt = o.autoUnderwrite?.finishedAt || o.createdAt;
    if (isAiGenerated(o) && inWin(ms(uwAt), a, b)) {
      bump("underwritten", true, offerItem(o, uwAt, true));
      if (needsAiReview(o) && effectiveStatus(o) === "draft") held++; else clear++;
    }
    // Sends: the offer's own send ledger, when the timeline has no offer_sent
    // rows (sends from the button write the ledger; the automation writes both).
    if (!sentByEvent.has(o.id) && !offeredKeys.has(o.id) && sentInWin(o)) {
      const sentAt = (o.sends || []).filter((s) => inWin(ms(s.ts), a, b)).map((s) => s.ts).sort().at(-1);
      offeredKeys.add(o.id);
      bump("offered", false, offerItem(o, sentAt, false));
    }
    // The float that went (floatSentAt), never the queue stamp: until
    // 2026-11-09 a float queued and superseded before it went counted
    // (shared/offer-stage.js floatedAt has always had the right rule).
    const floatAt = floatedAt(o);
    if (inWin(ms(floatAt), a, b)) {
      bump("floated", true, offerItem(o, floatAt, true));
      floats++;
      if (paperWent(o)) floatsOnPaper++;
    }
    // A price agreed in the window: what Under contract's arrow is measured
    // against (a counter isn't an agreement, and many contracts never countered).
    if (inWin(ms(priceAgreed(o)?.at), a, b)) agreedN++;
    if (o.realm?.answer === "yes" && inWin(ms(o.realm?.at), a, b)) realmYes++;
    if (counteredInWin(o)) {
      const cAt = (o.statusHistory || []).filter((h) => h.status === "countered" && inWin(ms(h.ts), a, b)).map((h) => h.ts).sort().at(-1) || o.counter?.at;
      // Their number is their act; the machine's share is the counter band
      // answering it (taking it, or countering back at our max) on its own.
      const band = inWin(ms(o.counterBand?.acceptedAt), a, b) || inWin(ms(o.counterBand?.movedAt), a, b);
      bump("countered", band, offerItem(o, cAt, band));
    }
    void created;
  }
  if (counts.underwritten.count) counts.underwritten.sub = `${clear} clear · ${held} held`;
  if (realmYes) counts.floated.sub = `${realmYes} said the number works`;
  if (floats) counts.offered.sub = `${floatsOnPaper} of ${floats} float${floats === 1 ? "" : "s"} on paper`;
  const running = jobs.filter((j) => j?.status === "running" || j?.status === "queued").length;
  if (running) counts.underwritten.sub = `${counts.underwritten.sub ? `${counts.underwritten.sub} · ` : ""}${running} running now`;

  /* --- the messaging half's machine share, from drafts --- */
  let autoSent = 0, personSent = 0;
  for (const d of drafts) {
    if (d?.status !== "sent" || !inWin(ms(d.sentAt || d.updatedAt), a, b)) continue;
    if (d.autoSent) autoSent++; else personSent++;
  }

  if (agreedN) counts.contract.sub = `${counts.contract.sub ? `${counts.contract.sub} · ` : ""}of ${agreedN} price${agreedN === 1 ? "" : "s"} agreed`;

  /* --- conversion, per row --- */
  const stages = FLOW_STAGES.map((s, i) => {
    const c = counts[s.key];
    const prev = i > 0 && FLOW_STAGES[i - 1].side === s.side ? counts[FLOW_STAGES[i - 1].key] : null;
    // Opened counts buyer–deal pairs and Blasted counts deals, so the share
    // is measured against the buyers blasted — it can't pass 100%.
    // Underwritten stays measured against Replied: Talked sits between them
    // and isn't the way most houses reach an underwrite.
    const base = s.key === "opened" ? { count: blastedBuyers } : s.key === "underwritten" ? counts.replied : prev;
    // Two arrows are cohorts, not tile over tile: Replied is the share of the
    // agents first texted in the window who answered after it, and Offered is
    // the share of the window's floats that are on paper.
    const pct = (n, d) => (d > 0 ? Math.min(100, Math.round((n / d) * 100)) : null);
    const conversion = s.key === "replied" && outreachOpen.size ? pct(cohortReplied, outreachOpen.size)
      : s.key === "offered" && floats ? pct(floatsOnPaper, floats)
        // Contracts over the prices agreed in the window, not over counters.
        : s.key === "contract" ? (agreedN > 0 ? pct(c.count, agreedN) : null)
          : base && base.count > 0 ? pct(c.count, base.count) : null;
    return { ...s, ...c, conversion };
  });

  /* --- the feed --- */
  const feed = events
    .filter((e) => inWin(ms(e.at), a, b) && !["tag_added", "tag_removed", "fact_learned", "fact_removed", "enrich_run", "note", "subject_property_set", "property_details", "house_mentioned", "referral_mentioned"].includes(e.type))
    .map((e) => feedRow(e, names))
    .sort((x, y) => String(y.at).localeCompare(String(x.at)))
    .slice(0, feedLimit);

  /* --- the drill-down --- */
  // Newest first BEFORE the cap: the store hands events back oldest-first, so
  // capping during collection would keep the stalest rows and call them the
  // top of the list.
  const itemsTotal = items.length;
  items.sort((x, y) => String(y.at).localeCompare(String(x.at)));
  const capped = items.slice(0, itemsLimit);

  // Moves by the machine, by you (what you did, the texts you sent from the
  // outbox and the ones you typed yourself) and by them (agents and buyers).
  const you = stages.reduce((n, s) => n + s.you, 0) + personSent + handTexts;
  const them = stages.reduce((n, s) => n + s.them, 0);
  const totals = {
    machine: stages.reduce((n, s) => n + s.machine, 0) + autoSent,
    you, them, person: you + them,
    events: feed.length,
    messages: { autoSent, personSent, handTexts },
  };
  // The Replied sub-line's two numbers, for pages that show them as tiles
  // (Reports → Follow-up): agents first texted in the window, and how many
  // of them answered after it.
  const cohort = { firstTexted: outreachOpen.size, replied: cohortReplied };
  return { stages, feed, totals, cohort, items: capped, itemsTotal, itemsTruncated: itemsTotal > capped.length };
}

// A reply that says something: not an opt-out, small talk or a reply the bot
// couldn't place; not their phone answering for them; not "stop texting me".
const NOT_USEFUL_INTENTS = new Set(["opt_out", "other", "small_talk"]);
export function usefulReply(e) {
  if (e.type === "call_summary") return realCall(e);
  const inbound = String(e.data?.inbound || "").trim();
  if (!inbound || NOT_USEFUL_INTENTS.has(e.data?.intent)) return false;
  return !isAutoReply(inbound) && !IRRITATED_RX.test(inbound);
}

// One timeline row, in the shape both the feed and the drill-down render.
// Built in exactly one place so a row means the same thing wherever it is
// shown — the contact link, the offer link, the machine tint and the detail
// line all key off these fields.
export function feedRow(e, names) {
  return {
    kind: "event",
    id: e.id || e.dedupeKey || `${e.type}:${e.contactId}:${e.at}`,
    at: e.at, type: e.type, label: EVENT_LABEL[e.type] || e.type, address: e.address || "",
    contactId: e.contactId || null, contactName: names.get(e.contactId) || e.data?.contactName || "",
    offerId: e.offerId || null, machine: machineDid(e), side: DISPO_EVENTS.has(e.type) ? "dispo" : "agent",
    detail: feedDetail(e),
    source: e.source || "",
  };
}

// The four offer-driven stages have no timeline row to show — the record IS
// the offer — so they carry the house, the number and where it stands.
export function offerItem(o, at, machine) {
  return {
    kind: "offer",
    id: o.id, at: at || o.createdAt || null, offerId: o.id,
    contactId: o.contactId || null, contactName: o.contactName || "",
    address: o.address || "", cashAmount: o.cashAmount ?? null,
    status: effectiveStatus(o), machine: Boolean(machine),
  };
}

// The one line under a feed row.
export function feedDetail(e) {
  const d = e?.data || {};
  switch (e?.type) {
    case "call_summary": return d.summary || (d.transcribed === false ? "no transcript" : "");
    case "text_summary": return d.summary || "";
    case "follow_up_sent": return `${String(d.kind || "").replace(/_/g, " ")}${d.step ? ` · day ${d.step}` : ""}`;
    case "blast_sent": return d.label ? String(d.label).replace(/^dispo-/, "") : "";
    case "offer_countered": return d.amount ? `at $${Number(d.amount).toLocaleString("en-US")}` : "";
    case "offer_sent": return [d.channels?.join(" + "),
      d.by === "underwrite" ? "after a clean underwrite" : d.by === "conversation" ? "from a reply"
        : d.by === "after_float" ? "for their records, a working day after the number" : d.by === "for_record" ? "for their records, with the reply to a no"
        : d.by === "after_answer" ? "for their records, after they answered the number" : d.by === "promise" ? "for their records, as we said we would" : ""].filter(Boolean).join(" · ");
    case "deal_stage": return String(d.stage || "").replace(/_/g, " ");
    case "call_booked": return d.label || "";
    case "dataroom_viewed": return d.viewCount > 1 ? `view ${d.viewCount}` : "first view";
    case "import": return d.batchName ? `from ${d.batchName}` : "";
    case "investor_passed":
    case "feedback": return d.reasonNote || d.code || "";
    default: return d.note || "";
  }
}
