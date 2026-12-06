// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// desk.js — Today as the Desk: one row per person, in three sections.
//
// Matt, 2026-10-02: his day ran across three places — Today, GHL's Tier 1
// stage and the Offers tab — and Today itself listed the same person up to
// three times (an owed number, the underwrite it waits on, and last night's
// "still owed a number", all about one house). He wants one screen: the people
// worth a phone call, the decisions only he makes, and the machine's work
// folded away.
//
//   Call     a conversation only a person can have: a hot offer to get written
//            up, a counter above our number, somebody who asked for a call, a
//            buyer the bot stays out of.
//   Decide   a decision the machine may not make: a draft it couldn't place, a
//            hand-off, a held underwrite nobody's numbers clear, a deal step.
//   Machine  already moving, with what happens next (folded).
//
// Every row the pipeline and last night's audit produce is a REASON. Reasons
// about one person fold into one row led by the strongest; the rest ride
// along (`also`) with their own buttons. A reason that only repeats a
// stronger one (`quiet`) is not shown but is dismissed with the row, so it
// can't resurface on its own the moment the lead clears.
//
// Pure. The route (ghl-broker/routes/dashboard.js) builds the reasons and
// applies dismissals first; this decides sections, folds and counts.

import { SEVERITY_RANK } from "./pipeline.js";
import { callEventConnected } from "./talked-to.js";
import { DESK_DEFAULTS } from "./call-list.js";

export const DESK_SECTIONS = [
  { key: "call", label: "Call", hint: "Worth a phone call today: the conversations only you can have." },
  { key: "decide", label: "Decide", hint: "Decisions only you make." },
  { key: "machine", label: "The machine is on it", hint: "Already moving.", folds: true },
];
const SECTION_RANK = Object.fromEntries(DESK_SECTIONS.map((s, i) => [s.key, i]));

// A draft about one of these is a phone call, not a text to approve.
// A buyer who wants to buy it is one too (the 2026-11-23 buyer audit, dispo-4).
export const CALL_INTENTS = new Set(["wants_call", "scheduling", "wants_walkthrough", "wants_to_buy"]);

// The lead of a person's row: the strongest reason, in this order. Call rows
// first (the call list builds the call_* kinds), then the hand-offs and the
// drafts, then the house-level and deal-level work. Anything unlisted sorts
// after these, by severity.
export const KIND_STRENGTH = [
  "call_owed", "call_hot", "call_brought", "call_lot_owner_replied", "call_gatekeeper_replied", "hot_stalled", "call_counter", "call_gap", "call_missed", "call_wants", "call_buyer", "call_buyer_live_deal", "deal_interest_stalled",
  // An agent's partner terms lead their held reply: the row says what they offered.
  "call_partner_terms",
  "paper_to_sign", "pre_contract", "handoff", "investor_price_agreed", "draft_waiting", "promise_owed", "number_owed", "audit_owed", "referral", "email_check",
  // Their yes on a house our row says is closed (shared/pipeline.js, 2026-11-09).
  "their_yes",
  // A listed house too far under the seller to text (shared/number-stance.js): his price.
  "no_fit", "approve_number",
  // A house an agent named, drafted for him to price (draft only, 2026-10-16).
  "price_it",
  "call_first_reply", "call_gatekeeper", "call_quiet", "call_turnkey_week", "ladder_exhausted",
  // An inspection period about to end (shared/deal-checklist.js): the deal's own decision leads its row.
  "inspection_deadline",
  "underwrite_held", "offer_ready", "closing_soon", "closing_date_missing", "closing_task_due", "texts_elsewhere", "stage_lag",
  "deal_no_buyers", "deal_no_dataroom", "showing_no_window", "underwrite_dropped",
  "call_phone_only", "call_investor", "call_partner",
  "gone_quiet", "showing_soon", "blast_no_opens", "underwrite_failed", "draft_scheduled",
  // What the machine is driving that used to be a call (2026-10-04).
  "hot_machine", "counter_held",
];
const STRENGTH = Object.fromEntries(KIND_STRENGTH.map((k, i) => [k, i]));

// Rows about a deal, not about the agent who listed it: they fold by deal so
// "no buyer package" doesn't hide under the listing agent's other business.
const DEAL_KINDS = new Set(["closing_soon", "closing_task_due", "deal_no_buyers", "blast_no_opens", "deal_interest_stalled", "deal_no_dataroom", "showing_soon", "showing_no_window", "stage_lag",
  "inspection_deadline", "closing_date_missing"]);
// Already moving by themselves.
const MACHINE_KINDS = new Set(["gone_quiet", "showing_soon", "blast_no_opens", "underwrite_failed", "draft_scheduled"]);
// Last night's findings with no remedy that only report: a float nobody
// answered, an offer with no follow-up. The machine's ladders own them.
const MACHINE_FINDINGS = new Set(["float_unanswered", "offer_no_followup"]);
// The held-underwrite triage's verdicts (last night's findings) that the
// machine carries out itself: it asks for their numbers, re-runs on them,
// drops junk or retires a dead house, or passes a week after an ask.
const MACHINE_HELD = new Set(["held_ask", "held_rerun", "held_junk", "held_over", "held_waiting"]);
const BOT_STAYS_OUT = /bot stays out|on your live deal/i;

/** A draft that is a counter above our number (the band's refusal, or the intent). */
export function isCounterDraft(d) {
  if (!d) return false;
  const x = d.exception;
  return d.intent === "counter" || Boolean(x && !x.passed && Number(x.theirAmount) > 0);
}

/**
 * sectionFor(reason, { draftsById, heldByOffer }) → "call" | "decide" | "machine"
 *
 *   draftsById   open drafts by id (a draft row's intent decides it)
 *   heldByOffer  offerId → last night's held-underwrite finding kind
 */
export function sectionFor(a, { draftsById = new Map(), heldByOffer = new Map() } = {}) {
  if (!a) return "decide";
  if (a.section && SECTION_RANK[a.section] != null) return a.section;
  const kind = String(a.kind || "");
  if (kind.startsWith("call_")) return "call";
  // The pipeline already put it with the machine: a timer, a promise the
  // driver keeps, a draft that sends itself.
  if (a.group === "machine") return "machine";
  if (MACHINE_KINDS.has(kind)) return "machine";
  switch (kind) {
    case "hot_stalled":
    case "deal_interest_stalled":
      return "call";
    case "draft_waiting": {
      const d = draftsById.get(a.draftId);
      return d && (CALL_INTENTS.has(d.intent) || isCounterDraft(d)) ? "call" : "decide";
    }
    case "audit_owed":
      if (a.findingKind === "counter_stalled") return "call";
      if (CALL_INTENTS.has(a.intent) || BOT_STAYS_OUT.test(String(a.detail || ""))) return "call";
      if (MACHINE_FINDINGS.has(a.findingKind)) return "machine";
      return "decide";
    case "underwrite_held": {
      // Asked for their numbers and they wrote back without one: a call.
      const verdict = heldByOffer.get(a.offerId);
      if (verdict === "held_call") return "call";
      return MACHINE_HELD.has(verdict) ? "machine" : "decide";
    }
    case "closing_soon":
      // Overdue is a decision (Mark closed / Fell through); next week is not.
      return a.severity === "now" ? "decide" : "machine";
    default:
      return "decide";
  }
}

/* ---------- Today: only what needs you (Matt, 2026-10-13) ---------- */

// "Get rid of the call section … Today should ONLY be for urgent, crucial
// tasks only I should do." One list, "Needs you". A reason is on it when a
// person is waiting on us (a reply the bot couldn't place or may not send, a
// text nobody answered), we owe someone a number or an answer, or it's a
// price, paper or deal step only Matt decides. Not on it: the call list
// (except a counter above our number — a price decision), the machine's own
// work, held underwrites and priced-not-sent offers (the Offers page's Draft
// tab holds those), a text the machine started itself (a check-in, a first
// text, a buyer pulse, a float — the Conversation outbox has them), and deal
// housekeeping that isn't due. A deal blast Settings holds for him stays:
// selling a house under contract is his.
// Today's calls (2026-10-15): the funnel review found every contract from an
// outreach agent came from a phone call, and only 15% of the agents who
// answered us ever talked to Matt. The call list's best `desk.dailyCalls`
// (10) are back on Today, under the decisions; the rest stay off it.
export const TODAY_SECTIONS = [
  { key: "decide", label: "Needs you", hint: "Urgent, and only you can do it." },
  { key: "call", label: "Today's calls", hint: "The calls most likely to become a deal, best first.", empty: "No calls today." },
];
// The kinds a call list row can be, apart from the two that are decisions
// (a counter above ours, partner terms) and stay under Needs you.
const DAILY_CALL_EXCLUDED = new Set(["call_counter", "call_partner_terms", "call_owed"]);
const DAILY_CALLS_DEFAULT = DESK_DEFAULTS.dailyCalls;
const NOT_URGENT_OUTBOUND = new Set(["agent_pulse", "outreach_open", "buyer_pulse", "realm_check", "take_check"]);
// An agent's partner terms (shared/partner-terms.js) are someone waiting on an
// answer only Matt gives.
const URGENT_KINDS = new Set([
  "call_counter", "call_partner_terms", "paper_to_sign", "handoff", "investor_price_agreed", "draft_waiting",
  "promise_owed", "number_owed", "audit_owed", "closing_soon", "closing_task_due",
  // Nothing we text them arrives until their number changes (2026-10-14).
  "texts_elsewhere",
  // Someone else an agent says has a house (shared/call-list.js): reach out or not is his.
  "referral",
  // An email they texted that GHL couldn't simply take (shared/contact-email.js).
  "email_check",
  // A call we said we'd make (2026-10-15): always on Today, under Today's calls.
  "call_owed",
  // An offer about to be signed with things nobody has checked (shared/pre-contract.js).
  "pre_contract",
  // A listed house too far under the seller to text a number (shared/number-stance.js): his to price.
  "no_fit",
  // An agreed number he hasn't approved (shared/offer-status.js numberApproved).
  "approve_number",
  // A house an agent named, drafted for him to price (draft only, 2026-10-16):
  // the machine isn't pricing it, so nothing happens unless he does.
  "price_it",
  // Their yes on a house our row says is closed (shared/pipeline.js, 2026-11-09).
  "their_yes",
  // An inspection period ending in three days or less (shared/deal-checklist.js): go, re-trade or cancel.
  "inspection_deadline",
]);
// Urgent rows that sit under Today's calls rather than Needs you.
const URGENT_CALLS = new Set(["call_owed"]);

/**
 * urgentReasons(reasons, { drafts, heldByOffer, dailyCalls }) → the reasons that belong on Today:
 * the decisions placed in "decide", and the day's best `dailyCalls` call
 * list rows in "call"
 *
 * Runs before foldDesk, so a person whose strongest reason was a call still
 * shows for the decision folded under it.
 */
export function urgentReasons(reasons = [], { drafts = [], heldByOffer = new Map(), dailyCalls = DAILY_CALLS_DEFAULT } = {}) {
  const draftsById = new Map((drafts || []).filter((d) => d?.id).map((d) => [d.id, d]));
  const held = heldByOffer instanceof Map ? heldByOffer : new Map(Object.entries(heldByOffer || {}));
  const out = [];
  // Today's calls: the call list's own rows still in "call" (not handed back
  // to the machine), best score first, `dailyCalls` of them. A missed call
  // only when it's about a live house — a ring from someone with nothing
  // open is not one of the day's best.
  const calls = (reasons || []).filter((a) => a && String(a.kind || "").startsWith("call_") && !DAILY_CALL_EXCLUDED.has(a.kind)
    && sectionFor(a, { draftsById, heldByOffer: held }) === "call" && !(a.kind === "call_missed" && !a.offerId))
    .sort((x, y) => callScore(y) - callScore(x))
    .slice(0, Math.max(0, Math.round(Number(dailyCalls) || 0)));
  for (const a of calls) out.push({ ...a, section: "call" });
  for (const a of reasons || []) {
    if (!a || !URGENT_KINDS.has(a.kind)) continue;
    if (a.kind !== "call_counter" && sectionFor(a, { draftsById, heldByOffer: held }) === "machine") continue;
    if (a.kind === "closing_soon" && a.severity !== "now") continue;
    if (a.kind === "draft_waiting") {
      const d = draftsById.get(a.draftId);
      // A text the machine started (a check-in, a first text, a float): nobody is waiting on it.
      // Matt's 15 are drafted for him to send (2026-10-15), so they stay.
      if (NOT_URGENT_OUTBOUND.has(d?.outbound?.kind) && !isCounterDraft(d) && !d?.outbound?.forMatt) continue;
    }
    out.push({ ...a, section: URGENT_CALLS.has(a.kind) ? "call" : "decide" });
  }
  return out;
}

/* ---------- Today's calls in GHL's Manual Actions (2026-10-15) ---------- */

// Matt dials from GHL's Manual Actions queue (shared/ghl-calls.js). The day's
// list goes in at 8:30; these go in as they turn up until 5pm: a call we
// promised, a counter above ours, partner terms, a missed call on a live
// house — and a held reply asking to talk (CALL_INTENTS). A buyer on a live
// deal waiting on us (2026-11-09) is only ever a row while desk.buyerCalls is on.
export const GHL_URGENT_CALLS = new Set(["call_owed", "call_counter", "call_partner_terms", "call_missed", "call_buyer_live_deal"]);

/**
 * ghlCallKind(reason, { draftsById }) → "urgent" | "daily" | null
 *
 * Whether a reason is a call for GHL: one of the urgent kinds, a held reply
 * whose intent is a call, or one of the call list's own rows still in Call.
 * A missed call only with a live house on it, as on Today.
 */
export function ghlCallKind(a, { draftsById = new Map() } = {}) {
  if (!a?.contactId) return null;
  const kind = String(a.kind || "");
  if (kind === "draft_waiting") return CALL_INTENTS.has(draftsById.get(a.draftId)?.intent) ? "urgent" : null;
  // Last night's audit: they asked to talk, or for a time (2026-10-20).
  if (kind === "audit_owed") return CALL_INTENTS.has(a.intent) ? "urgent" : null;
  if (kind === "call_missed" && !a.offerId) return null;
  if (GHL_URGENT_CALLS.has(kind)) return "urgent";
  return kind.startsWith("call_") && a.section === "call" ? "daily" : null;
}

/**
 * ghlCallRows(rows, { mode, drafts }) → [{ contactId, urgent, reason }]
 *
 * The Desk's rows (foldDesk, before anything is hidden for GHL) that go to
 * GHL now, one per person:
 *   morning  Today's calls not waiting behind "N more to call", and every
 *            row with an urgent reason (its own or one folded under it)
 *   urgent   only the rows with an urgent reason
 * `reason` is what the call is about: the row itself for one of Today's
 * calls, else its first urgent reason.
 */
export function ghlCallRows(rows = [], { mode = "morning", drafts = [] } = {}) {
  const draftsById = new Map((drafts || []).filter((d) => d?.id).map((d) => [d.id, d]));
  const out = [];
  const seen = new Set();
  for (const row of rows || []) {
    const c = row?.contactId;
    if (!c || seen.has(c)) continue;
    const urgent = [row, ...(row.also || [])].find((r) => ghlCallKind({ ...r, contactId: c }, { draftsById }) === "urgent") || null;
    const daily = mode === "morning" && row.section === "call" && !row.later && ghlCallKind(row, { draftsById }) ? row : null;
    const reason = daily || urgent;
    if (!reason) continue;
    seen.add(c);
    out.push({ contactId: c, urgent: Boolean(urgent), reason: { ...reason, contactId: c, contactName: reason.contactName || row.contactName || "" } });
  }
  return out;
}

/**
 * ghlCallsDue(reasons, { drafts, heldByOffer }) → Set of contactIds
 *
 * Everyone with a call still standing — any rank, not only the day's ten — so
 * a call in GHL is taken back out only when its reason is really gone, never
 * because a better call pushed it down the list. A row the call list handed
 * back to the machine (the tries ran out) isn't one.
 */
export function ghlCallsDue(reasons = [], { drafts = [], heldByOffer = new Map() } = {}) {
  const draftsById = new Map((drafts || []).filter((d) => d?.id).map((d) => [d.id, d]));
  const held = heldByOffer instanceof Map ? heldByOffer : new Map(Object.entries(heldByOffer || {}));
  const due = new Set();
  for (const a of reasons || []) {
    if (!ghlCallKind(a, { draftsById })) continue;
    if (sectionFor(a, { draftsById, heldByOffer: held }) === "machine") continue;
    due.add(a.contactId);
  }
  return due;
}

// Calls in GHL leave Today, except these: their buttons are decisions.
const GHL_KEEP_ON_TODAY = new Set(["call_counter", "call_partner_terms"]);
// What Today's calls says when they're all in GHL.
export const GHL_CALLS_EMPTY = "Today's calls are in GHL's Manual Actions.";

/**
 * withoutQueuedCalls(reasons, { queued, enabled, drafts, now }) → reasons
 *
 * Matt, 2026-10-15: calls live in GHL only. With calls going to GHL, a call
 * that is in GHL's Manual Actions — queued today, or queued since its reason
 * began — leaves Today. A counter above ours and partner terms stay (their
 * buttons are decisions), marked `ghlQueued: { at }` so the row says the call
 * is in GHL too. A call that failed to go or was taken back isn't queued
 * (shared/ghl-calls.js liveGhlQueues). Runs before foldDesk, so the counts
 * and who leads a person's row follow.
 *
 *   queued  Map contactId → { at } — each person's live call in GHL
 */
export function withoutQueuedCalls(reasons = [], { queued = new Map(), enabled = false, drafts = [], now = Date.now() } = {}) {
  if (!enabled || !queued?.size) return reasons;
  const draftsById = new Map((drafts || []).filter((d) => d?.id).map((d) => [d.id, d]));
  const today = pacificStart(now);
  const out = [];
  for (const a of reasons || []) {
    const q = a?.contactId ? queued.get(a.contactId) : null;
    if (!q || !ghlCallKind(a, { draftsById })) { out.push(a); continue; }
    const at = ms(q.at);
    const began = ms(a.call?.since ?? a.since ?? draftsById.get(a.draftId)?.createdAt);
    if (at == null || !(at >= today || (began != null && at >= began))) { out.push(a); continue; }
    if (GHL_KEEP_ON_TODAY.has(a.kind)) out.push({ ...a, ghlQueued: { at: q.at } });
  }
  return out;
}

/** foldKey(reason) → the row it belongs to: a person, a deal, an offer, or itself. */
export function foldKey(a) {
  if (DEAL_KINDS.has(a?.kind) && a.offerId) return `deal:${a.offerId}`;
  if (a?.kind === "draft_scheduled" && a.count) return `row:${a.id}`;   // a blast is one decision about a deal
  if (a?.contactId) return `person:${a.contactId}`;
  if (a?.offerId) return `offer:${a.offerId}`;
  return `row:${a?.id}`;
}

// Weaker reasons that only repeat a stronger one in the same row.
function redundant(r, siblings) {
  const has = (pred) => siblings.some((s) => s !== r && pred(s));
  if (r.kind === "audit_owed" && r.findingKind === "promise_open_overdue") return has((s) => s.kind === "promise_owed" || s.kind === "number_owed");
  // Only a live call row stands in for these: one the tries ran out on has
  // gone back to the machine, and the row it replaced is the decision again.
  const calling = (s, kind) => s.kind === kind && s.section === "call";
  if (r.kind === "audit_owed" && r.findingKind === "counter_stalled") return has((s) => (calling(s, "call_counter") || s.isCounter) && (!r.offerId || s.offerId === r.offerId));
  if (r.kind === "hot_stalled") return has((s) => calling(s, "call_hot") && s.offerId === r.offerId);
  if (r.kind === "draft_waiting" && r.isCounter) return has((s) => calling(s, "call_counter") && s.offerId === r.offerId);
  return false;
}

// How much a call is worth, for Call rows the call list didn't build and so
// carry no score of their own (shared/call-list.js scores the rest).
const CALL_FALLBACK = { hot_stalled: 98, draft_waiting: 88, audit_owed: 82, deal_interest_stalled: 80 };
export const callScore = (a) => (a?.score != null && Number.isFinite(Number(a.score)) ? Number(a.score) : CALL_FALLBACK[a?.kind] ?? 50);
// Call is worked by what a call is worth; the other sections by what the row is.
const rankOf = (a) => (a.section === "call"
  ? [SECTION_RANK.call, -callScore(a), STRENGTH[a.kind] ?? 99, SEVERITY_RANK[a.severity] ?? 3]
  : [SECTION_RANK[a.section] ?? 9, STRENGTH[a.kind] ?? 99, 0, SEVERITY_RANK[a.severity] ?? 3]);
function compare(x, y) {
  const a = rankOf(x), b = rankOf(y);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * foldDesk(reasons, { drafts, heldByOffer, callCap }) → { rows, counts }
 *
 * rows: one per person (or deal, or lone row), the lead reason's fields plus
 *   section   where it sits
 *   also      the other reasons, strongest first, each with its own ops
 *   quiet     reasons that only repeat a stronger one (dismissed with it)
 *   reasonIds every reason's id, so an old ?row= link finds its person
 * Sections in order. Call by what the call is worth (the call list's
 * score), the rest by the lead's strength, then severity, then the order the
 * reasons came in. Call rows past `callCap` carry `later: true` — the rail
 * keeps them behind "N more to call".
 *
 * A person the call list already tried `triesBeforeMachine` times (its row
 * went to the machine) is not a call again through another reason: those
 * reasons become decisions — mark them, or keep trying.
 */
export function foldDesk(reasons = [], { drafts = [], heldByOffer = new Map(), callCap = Infinity } = {}) {
  const draftsById = new Map((drafts || []).filter((d) => d?.id).map((d) => [d.id, d]));
  const held = heldByOffer instanceof Map ? heldByOffer : new Map(Object.entries(heldByOffer || {}));
  const placed = (reasons || []).filter(Boolean).map((a, i) => {
    const d = a.kind === "draft_waiting" ? draftsById.get(a.draftId) : null;
    return { ...a, section: sectionFor(a, { draftsById, heldByOffer: held }), ...(d && isCounterDraft(d) ? { isCounter: true } : {}), _i: i };
  });
  const spent = new Set(placed.filter((r) => String(r.kind).startsWith("call_") && r.section === "machine").map(foldKey));
  for (const r of placed) if (r.section === "call" && !String(r.kind).startsWith("call_") && spent.has(foldKey(r))) r.section = "decide";
  const byKey = new Map();
  for (const r of placed) {
    const k = foldKey(r);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(r);
  }
  const rows = [];
  for (const [key, list] of byKey) {
    const sorted = [...list].sort((x, y) => compare(x, y) || x._i - y._i);
    const shown = sorted.filter((r) => !redundant(r, sorted));
    const lead = shown[0] || sorted[0];
    const strip = ({ _i, ...rest }) => rest;
    rows.push({
      ...strip(lead),
      foldKey: key,
      section: lead.section,
      also: shown.filter((r) => r !== lead).map(strip),
      quiet: sorted.filter((r) => !shown.includes(r)).map(strip),
      reasonIds: sorted.map((r) => r.id),
      _i: lead._i,
    });
  }
  rows.sort((x, y) => compare(x, y) || x._i - y._i);
  let calls = 0;
  for (const r of rows) if (r.section === "call" && ++calls > callCap) r.later = true;
  const counts = Object.fromEntries(DESK_SECTIONS.map((s) => [s.key, 0]));
  for (const r of rows) counts[r.section] = (counts[r.section] || 0) + 1;
  return { rows: rows.map(({ _i, ...r }) => r), counts };
}

/**
 * nameRows(reasons, names) → reasons, each with the person's name where it was missing
 *
 * A promise the bot made to an agent with no offer and no draft in reach read
 * "An agent: we owe them an answer" (two such rows on 2026-10-02). `names` is
 * { contactId: name } off the contact record and GHL. The old title rides
 * along as `dismissedAs`, so a row dismissed while it said "An agent" stays
 * dismissed now that it has a name (shared/today-dismiss.js).
 */
export function nameRows(reasons = [], names = {}) {
  return (reasons || []).map((a) => {
    const name = a?.contactId && !a.contactName ? String(names[a.contactId] || "").trim() : "";
    if (!name) return a;
    const title = String(a.title || "");
    const renamed = /^An agent\b/.test(title) ? title.replace(/^An agent/, name)
      // "Owed: a number to an agent on 12 Elm St" (pipeline.js number_owed): the first name.
      : /^Owed: .+? to an agent\b/.test(title) ? title.replace(/ to an agent\b/, ` to ${name.split(/\s+/)[0]}`) : title;
    return { ...a, contactName: name, title: renamed, ...(renamed !== title && !a.dismissedAs ? { dismissedAs: title } : {}) };
  });
}

/**
 * machineDrives(config) → the `machine` argument of callList: what the
 * machine keeps moving by itself, from the conversation settings.
 *
 * Matt, 2026-10-04: "today should only be for urgent things only a human
 * should do and i expect the app to do everything else". A hot offer is
 * the machine's while the push-to-paper ladder is on; a counter we held our
 * number on while the hold is on; a quiet offer while the offer ladder
 * repeats. Each switch off puts its rows back on the call list.
 */
export function machineDrives(config) {
  const pb = config?.parties?.agent;
  const fu = pb?.followUp;
  const on = Boolean(config?.enabled && fu?.enabled);
  return {
    hotPush: on && Boolean(fu?.ladders?.hot_push?.enabled),
    offerNudge: on && Boolean(fu?.ladders?.offer_nudge?.enabled),
    // The hold's check-ins ride the follow-up clock (counter-hold.js).
    counterHold: on && pb?.counterHold?.enabled
      ? { enabled: true, checkIns: Number(pb.counterHold.checkIns) || 2, gapHours: Number(fu?.minHoursBetween) || 72, callWithinPct: pb.counterHold.callWithinPct ?? 10 } : null,
    nudges: on && Boolean(fu?.ladders?.offer_nudge?.enabled) && Number(fu?.ladders?.offer_nudge?.repeatEvery) > 0,
  };
}

/** heldVerdicts(audit) → Map offerId → the held-underwrite finding kind from last night. */
export function heldVerdicts(audit) {
  const out = new Map();
  for (const f of audit?.findings || []) {
    if (f?.offerId && /^held_/.test(String(f.kind || ""))) out.set(f.offerId, f.kind);
  }
  return out;
}

/* ---------- the strip: today against the line's targets ---------- */

const TZ = "America/Los_Angeles";
const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };

/** pacificStart(now, { month }) → epoch ms of midnight Pacific today (or on the 1st). */
export function pacificStart(now = Date.now(), { month = false } = {}) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  const offset = wall - Math.floor(now / 1000) * 1000;   // Pacific minus UTC
  return Date.UTC(+parts.year, +parts.month - 1, month ? 1 : +parts.day) - offset;
}

/**
 * deskKpis({ offers, cards, events, targets, now }) → { calls, offers, hot, contracts }
 *
 *   calls      today: { talked, tried } — calls that were a conversation
 *              (talked-to.js callEventConnected) and every call placed,
 *              including the ones nobody picked up (call_attempt)
 *   offers     today: { sent, floated, target } — the send ledger and the
 *              floats (our read or a number), against offersPerDay
 *   hot        the board's Hot lane: current offers, price agreed or flagged,
 *              not yet a deal
 *   contracts  this month: { count, target } — deals whose first stage
 *              landed this month (a deal that later fell through still was
 *              one), against dealsPerMonth
 */
export function deskKpis({ offers = [], cards = [], events = [], targets = {}, now = Date.now() } = {}) {
  const day = pacificStart(now);
  const month = pacificStart(now, { month: true });
  const within = (t, from) => t != null && t >= from && t <= now;
  let talked = 0, tried = 0;
  for (const e of events || []) {
    if (!within(ms(e?.at), day)) continue;
    if (e.type === "call_attempt") tried++;
    else if (e.type === "call_summary") { tried++; if (callEventConnected(e)) talked++; }
  }
  let sent = 0, floated = 0, contracts = 0;
  for (const o of offers || []) {
    if (!o) continue;
    // A send that went through (Reports' rule, flow.js): a failed attempt isn't an offer out.
    if ((o.sends || []).some((x) => within(ms(x?.ts), day) && (!x.results || Object.values(x.results).some((r) => r?.ok)))) sent++;
    if (within(ms(o.proactive?.takeCheckAt), day) || within(ms(o.proactive?.realmCheckAt), day)) floated++;
    if (o.deal) {
      const first = (o.deal.stageHistory || []).map((h) => ms(h?.ts)).filter((t) => t != null).sort((a, b) => a - b)[0] ?? ms(o.deal.createdAt);
      if (within(first, month)) contracts++;
    }
  }
  return {
    calls: { talked, tried },
    offers: { sent, floated, target: Number(targets.offersPerDay) || 0 },
    hot: (cards || []).filter((c) => c?.lane === "hot").length,
    contracts: { count: contracts, target: Number(targets.dealsPerMonth) || 0 },
  };
}
