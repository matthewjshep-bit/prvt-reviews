// deal-words.js — what the Deals page and a deal say: dates, the recorded
// sale, where the dates came from, and what the buyer texts are doing. Pure,
// so the words are tested without the page (2026-12-16; these were inside
// DealsView.jsx).

import { fmtMoney } from "@shared/offer-calc.js";
import { investorStatus } from "@shared/offer-status.js";
import { pacificYmd, ymdLabel } from "@shared/deal-checklist.js";

export const DEAL_OVER = new Set(["closed", "fell_through"]);

// yyyy-mm-dd parsed as a LOCAL date (same convention as the contract PDFs) so
// the countdown never drifts a day across timezones.
export function dateInfo(ymdStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymdStr || "").trim());
  if (!m) return null;
  const target = new Date(+m[1], +m[2] - 1, +m[3]);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((target - today) / 86400000);
  const label = target.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return { label, days };
}

export const shortDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";

export const localYmd = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** stageAt(deal, stage) → when the deal last reached that stage (ISO), or "". */
export function stageAt(deal = {}, stage) {
  const hit = [...(deal.stageHistory || [])].reverse().find((h) => h?.stage === stage && h.ts);
  return hit?.ts || (stage === "under_contract" ? deal.createdAt || "" : "");
}

/* ---------- the recorded sale ---------- */

// What the sale form starts from when a deal is assigned or closed: the
// committed buyer and the price they agreed. Nobody agreed one, it stays blank
// rather than contract plus the fee from the setting, which is a guess.
// Else the assignment's total (2026-12-05 audit, F7: on every closed deal,
// while no buyer row had an agreed price), and our fee as that total less the
// contract, for a person to check and save. Not when the total is only the
// contract plus the Settings default fee: that is the setting again.
// `from` says which, so the form can say so.
export function outcomeDraft(deal = {}, offer = {}) {
  const committed = (deal.investors || []).find((i) => investorStatus(i.status) === "committed");
  const agreed = Math.round(Number(committed?.agreedPrice?.amount) || 0);
  const total = Math.round(Number(offer?.assignment?.fields?.totalPrice) || 0);
  const contract = Math.round(Number(deal.contractPrice) || 0);
  const settingOnly = deal.assignmentFeeSource === "setting" && total === contract + Math.round(Number(deal.assignmentFee) || 0);
  const signed = !agreed && total > 0 && !settingOnly;
  return {
    buyerContactId: committed?.contactId || "", buyerName: committed?.name || "",
    price: agreed ? String(agreed) : signed ? String(total) : "",
    fee: signed && contract > 0 && total >= contract ? String(total - contract) : "",
    closedAt: localYmd(),
    from: agreed ? "agreed" : signed ? "assignment" : "",
  };
}

/**
 * saleForm(deal, offer, { stage }) → the sale form's starting fields
 *
 * `stage` is the move it rides on, null when editing. A sale already recorded
 * starts from what's stored; on the move to Closed its date is today's, since
 * the stored one is the day it was assigned (DEAL-14, 2026-12-16). One
 * recorded with no price starts from the assignment (outcomeDraft).
 */
export function saleForm(deal = {}, offer = {}, { stage = null } = {}) {
  const o = deal.outcome;
  if (!o) return { stage, ...outcomeDraft(deal, offer) };
  const d = o.price == null ? outcomeDraft(deal, offer) : null;
  return {
    stage, buyerContactId: o.buyerContactId || "", buyerName: o.buyerName || "",
    price: o.price != null ? String(o.price) : d.price, fee: o.fee != null ? String(o.fee) : d?.fee || "",
    closedAt: stage === "closed" ? localYmd() : o.closedAt || "", from: d?.from || "",
  };
}

// The day the sale closed, when the stored date is only the day it was
// assigned: the sale was recorded before the deal moved to Closed and never
// since ("Skip for now", and every deal closed before 2026-12-16).
function closedLater(deal = {}) {
  const o = deal.outcome;
  const ts = Date.parse(stageAt(deal, "closed"));
  const at = Date.parse(o?.at || "");
  if (deal.stage !== "closed" || !o?.closedAt || !Number.isFinite(ts) || !Number.isFinite(at)) return "";
  const day = pacificYmd(ts);
  return pacificYmd(at) < day && o.closedAt < day ? day : "";
}

/** closedOn(deal) → the day a closed deal closed (yyyy-mm-dd), or "". */
export function closedOn(deal = {}) {
  const ts = Date.parse(stageAt(deal, "closed"));
  return closedLater(deal) || deal.outcome?.closedAt || (Number.isFinite(ts) ? pacificYmd(ts) : "");
}

// The recorded sale, in one line: "Sold to Oak Tran for $312,000 · our fee $12,000 · closed Nov 5".
export function outcomeLine(deal = {}) {
  const o = deal.outcome;
  if (!o) return "";
  const who = buyerOf(deal);
  const parts = [`${who ? `Sold to ${who}` : "Sold"}${o.price ? ` for ${fmtMoney(o.price)}` : ""}`];
  if (o.fee != null) parts.push(`our fee ${fmtMoney(o.fee)}`);
  const later = closedLater(deal);
  if (later) parts.push(`assigned ${ymdLabel(o.closedAt)}, closed ${ymdLabel(later)}`);
  else if (o.closedAt) parts.push(`${deal.stage === "assigned" ? "assigned" : "closed"} ${ymdLabel(o.closedAt)}`);
  return parts.join(" · ");
}

/** buyerOf(deal) → who bought it: the recorded sale's buyer, else the one marked buying it. */
export function buyerOf(deal = {}) {
  const o = deal.outcome;
  return o?.buyerName || (deal.investors || []).find((i) => o?.buyerContactId && i.contactId === o.buyerContactId)?.name
    || (deal.investors || []).find((i) => investorStatus(i.status) === "committed")?.name || "";
}

// Audit 2026-12-10 CG-3: an assigned or closed deal whose sale has no price
// (or no outcome at all) read as finished, so nothing asked for the number.
export function noSalePrice(deal = {}) {
  return (deal.stage === "assigned" || deal.stage === "closed") && !(Number(deal.outcome?.price) > 0);
}

const monthName = (ymd) => {
  const [y, m] = String(ymd).split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long" });
};

/**
 * feeMonthMove(deal, closedAt) → "Reports counts this fee in November. Saving
 * moves it to December." | ""
 *
 * The fee's month in Reports is the sale's date (shared/line.js realizedFees),
 * so the date typed at closing can take a fee out of a month already counted.
 */
export function feeMonthMove(deal = {}, closedAt = "") {
  const was = deal.outcome?.closedAt || "";
  if (!was || !closedAt || was.slice(0, 7) === closedAt.slice(0, 7)) return "";
  if (!(Number(deal.outcome.fee) > 0) && !(Number(deal.outcome.price) > 0)) return "";
  return `Reports counts this fee in ${monthName(was)}. Saving moves it to ${monthName(closedAt)}.`;
}

/* ---------- where the dates came from ---------- */

// Where promote took the deal's dates from (shared/deal-checklist.js
// promoteDates), so a date from our standard terms gets checked against the
// signed paper.
const DATES_FROM = {
  you: "what you typed", psa: "the contract we wrote", contract: "the contract we wrote", letter: "the offer letter's terms",
  terms: "our standard terms", default: "a 10 day default",
};
export function datesNote(deal = {}) {
  const f = deal.datesFrom;
  if (!f) return "";
  const out = [];
  if (f.inspection === "psa_short_sale") out.push("Inspection end not set: a short sale's starts at the lienholder's approval.");
  else if (DATES_FROM[f.inspection]) out.push(`Inspection end from ${DATES_FROM[f.inspection]}.`);
  if (DATES_FROM[f.closing]) out.push(`Closing from ${DATES_FROM[f.closing]}.`);
  if (deal.earnestMoney) out.push(`Earnest ${fmtMoney(deal.earnestMoney)}, due ${deal.earnestDue === "feasibility" ? "after the inspection" : "after mutual acceptance"}.`);
  return out.length ? `${out.join(" ")} Check them against the signed paper.` : "";
}

/* ---------- the buyer texts ---------- */

const s = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// What Resume put back (POST /deal/outreach → resumed), in one line. Empty
// when the press wasn't a resume.
export function resumedLine(r) {
  if (!r) return "";
  if (r.error) return `Texts are back on, but ${r.error}.`;
  if (!r.queued && !r.drafted) {
    if (r.reason) return `Texts are back on, but nothing went back out: ${r.reason}.`;
    return r.firstWave ? "Texts are back on. No buyer fits this house yet."
      : "Texts are back on. Nothing was waiting to go back out; buyers who newly fit get it in the morning.";
  }
  const parts = [
    r.queued && `${s(r.queued, "deal text", "deal texts")} queued, starting about 10 minutes from now (sending hours only)`,
    r.drafted && `${s(r.drafted, "is", "are")} waiting for your Send in the side window for GoHighLevel${r.reason ? ` (${r.reason})` : ""}`,
    r.dropped && `${s(r.dropped, "buyer", "buyers")} left out: passed, unsubscribed or no longer a fit`,
  ].filter(Boolean);
  return `${r.firstWave ? "Buyers picked" : "Texts are back on"}: ${parts.join("; ")}.`;
}

const clock = (ms) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase();

/**
 * promoteTexts({ offerId, drafts, on, stopped, luxury, done, now }) → { text, going } | null
 *
 * What the buyers' texts about a house just put under contract are really
 * doing, read off what was queued, never assumed from the switch: the same
 * press can queue 40 texts, 40 drafts, or none. `drafts` are the buyers' open
 * drafts (null until read), `on` the "text buyers on a new deal" setting,
 * `done` that we've stopped looking. `going`: something will send by itself.
 */
export function promoteTexts({ offerId, drafts = null, on = false, stopped = false, luxury = false, done = false, now = Date.now() } = {}) {
  if (stopped) return { text: "Texts are held. None go to buyers until you press Resume texts.", going: false };
  if (!on) return { text: "No texts go out on their own. Use Find buyers when you're ready.", going: false };
  const mine = (drafts || []).filter((d) => d?.outbound?.kind === "blast_open" && d.outbound.offerId === offerId);
  const queued = mine.filter((d) => d.status === "scheduled");
  const waiting = mine.length - queued.length;
  if (!mine.length) {
    if (!done) return { text: "Picking the buyers to text. Any texts start about 10 minutes after you marked it under contract.", going: true };
    return { text: luxury ? "No texts are queued: you call the buyers on a luxury lot." : "No texts are queued: no buyer fits yet. Find buyers shows who's close.", going: false };
  }
  const first = Math.min(...queued.map((d) => Date.parse(d.sendAt)).filter(Number.isFinite));
  const today = Number.isFinite(first) && localYmd(new Date(first)) === localYmd(new Date(now));
  const from = Number.isFinite(first) ? ` from ${today ? "" : `${new Date(first).toLocaleDateString("en-US", { weekday: "short" })} `}${clock(first)}` : "";
  const parts = [
    queued.length && `${s(queued.length, "text goes", "texts go")} out to buyers${from}`,
    waiting && `${s(waiting, "waits as a draft", "wait as drafts")} for your Send`,
  ].filter(Boolean);
  return { text: `${parts.join("; ")}.`, going: queued.length > 0 };
}

/**
 * promoteWarnings(lines) → [{ text, items? }]
 *
 * What promote warned about, to read on the new deal. The "before signing"
 * line packs every unchecked thing into one sentence (shared/before-sign.js);
 * here it is a count over a list.
 */
export function promoteWarnings(lines = []) {
  return (lines || []).map((w) => String(w || "").trim()).filter(Boolean).map((w) => {
    const m = /^before signing, not checked:\s*(.+)$/i.exec(w);
    if (!m) return { text: w.replace(/^buyer ceiling:/i, "Most a flipper would pay:").replace(/^[a-z]/, (c) => c.toUpperCase()) };
    const items = m[1].split(/;\s+/).map((i) => i.replace(/\s+—\s+/g, ": ").replace(/^[a-z]/, (c) => c.toUpperCase()));
    return { text: `${s(items.length, "thing wasn't", "things weren't")} checked before signing`, items };
  });
}

/**
 * commitWarning({ name, stage, paperwork }) → what marking a buyer "Buying it"
 * does, to confirm first (it stops texts, can move the deal, and can draft a
 * contract). Only what it will really do: the deal moves from Under contract
 * only, and the assignment is drafted only with that setting on.
 */
export function commitWarning({ name = "", stage = "under_contract", paperwork = false } = {}) {
  const does = ["stops new deal texts", stage === "under_contract" && "moves the deal to Buyer found", paperwork && "drafts the assignment"].filter(Boolean);
  const list = does.length > 1 ? `${does.slice(0, -1).join(", ")} and ${does[does.length - 1]}` : does[0];
  return `Make ${name || "this buyer"} the buyer?\n\nThis ${list}.`;
}
