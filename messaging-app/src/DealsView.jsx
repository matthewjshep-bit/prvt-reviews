// DealsView.jsx — active deals: offers under signed contract, tracked through
// disposition. Acquisition side = the agent contact already on the offer;
// disposition side = one or more investor contacts (existing GHL contacts)
// evaluating the property until one commits. Stage and investor changes save
// immediately; terms (price / fee / inspection / closing / notes) save via the modal.

import React, { useEffect, useRef, useState } from "react";
import {
  Ban, ExternalLink, FileText, Loader2, Lock, Paperclip, Pencil, Play, Sparkles, Target, Trash2, Upload, X, MessageSquare } from "lucide-react";
import { fmtMoney } from "@shared/offer-calc.js";
import { parseMoney } from "@shared/money.js";
import { INVESTOR_STATUSES, INVESTOR_STATUS_LABEL, investorStatus, dealOutreachPaused, dealOutreachStopped, dealIsOver } from "@shared/offer-status.js";
import { summarizeFeedback } from "@shared/conversation-ai.js";
import { FELL_THROUGH_CODES, FELL_THROUGH_LABEL, buyerCeiling, codeFromPassReasons } from "@shared/post-mortem.js";
import { ClipboardCheck } from "lucide-react";
import PostMortemModal from "./PostMortemView.jsx";
import MachineTrouble from "./MachineTrouble.jsx";
import {
  addDealInvestor, dealDocUrl, deleteDealDoc, getOffer, ghlContactUrl, listDealDocs, listDeals,
  removeDeal, removeDealInvestor, setDealOutreachStopped, suggestInvestors, updateDeal, updateDealInvestor,
  uploadDealDoc, zillowUrl, dealFeedbackUrl, getBuyerFunding, updateDealChecklist, listDatarooms, getDataroom, getReplyDrafts } from "./api.js";
import AssignmentModal from "./AssignmentModal.jsx";
import ContactLink from "./ContactLink.jsx";
import DataroomModal from "./DataroomModal.jsx";
import EnrichModal from "./EnrichModal.jsx";
import MatchInvestorsModal from "./MatchInvestorsModal.jsx";
import WalkthroughCard from "./WalkthroughCard.jsx";
import ContactSearch from "./ContactSearch.jsx";
import DealTimeline from "./DealTimeline.jsx";
import DealParties from "./DealParties.jsx";
import DealAccess from "./DealAccess.jsx";
import { attachNeeds, needsCounts, heldBuyerDrafts, HELD_BUYER_READ } from "./needs-view.js";
import { DraftComposer } from "./Composer.jsx";
import DealKind from "./DealKind.jsx";
import { assetLabel, normalizeAsset, isLuxuryLot } from "@shared/asset-type.js";
import { resolveChecklist, dueWords } from "@shared/deal-checklist.js";
// A deal keeps its deadlines and records who bought it (2026-11-09).
import { ymdLabel } from "@shared/deal-checklist.js";
import { PASS_REASONS, PASS_REASON_LABEL } from "@shared/conversation-ai.js";
import { updateDealFeedback } from "./api.js";
import { termsFrom, termsChanges, settleTerms, revertTerms, savedLine } from "./deal-autosave.js";
import { resolveParties } from "@shared/deal-parties.js";
import { buyerMoneyLine } from "@shared/buybox.js";
import { dispoPulse, bestWords, moneyLine, inspectionCall, buyerFacts } from "@shared/deal-pulse.js";
import {
  BTN, DEAL_STAGES, EmptyState, ErrorBar, HeldBuyerPill, KpiRow, NeedsPill, STAGE, SkeletonRows, StagePill, TableCard,
  rowActivation,
} from "./ui.jsx";

// Stage vocabulary and the pill live in ui.jsx so History can render a stage
// without importing from a sibling view. Re-exported here for the modules that
// already reach for them through DealsView.
export { DEAL_STAGES, STAGE, StagePill, DealModal, InvestorSummary, DispoCell, MoneyCell, InspectionCallStrip, ConfirmDealCard, ClosingCell };
const TERMINAL = new Set(["closed", "fell_through"]);

const STATUS_DOT = {
  evaluating: "bg-blue-500",
  passed: "bg-red-400",
  soft_commit: "bg-amber-500",
  committed: "bg-emerald-500",
};

// Display order everywhere investors are listed: hottest first, passed last,
// alphabetical within a status so the list is stable as statuses change.
const STATUS_ORDER = { committed: 0, soft_commit: 1, evaluating: 2, passed: 3 };
const sortInvestors = (list) =>
  [...(list || [])].sort((a, b) =>
    (STATUS_ORDER[investorStatus(a.status)] ?? 9) - (STATUS_ORDER[investorStatus(b.status)] ?? 9) ||
    String(a.name || "").localeCompare(String(b.name || "")));

/**
 * <BuyerMoney fact committed proofOnFile /> — how a buyer said they pay, under
 * their name on the deal (2026-11-09): "pays: hard money (said 10/30)" or
 * "pays: unknown", and for the buyer who committed, "no proof of funds on
 * file" until the checklist's proof of funds item is ticked.
 */
export function BuyerMoney({ fact = null, committed = false, proofOnFile = false }) {
  const warn = committed && !proofOnFile;
  return (
    <div className={`pl-3 text-[11px] leading-tight ${warn ? "text-amber-800" : "text-slate-500"}`}>
      {buyerMoneyLine(fact, { committed, proofOnFile })}
    </div>
  );
}

// yyyy-mm-dd parsed as a LOCAL date (same convention as the contract PDFs) so
// the countdown never drifts a day across timezones.
function dateInfo(ymdStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymdStr || "").trim());
  if (!m) return null;
  const target = new Date(+m[1], +m[2] - 1, +m[3]);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((target - today) / 86400000);
  const label = target.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return { label, days };
}

// A closing date in the past is a problem; an inspection date in the past just
// means the contingency has expired.
const closingSub = (days) => (days > 0 ? `in ${days}d` : days === 0 ? "today" : `${-days}d overdue`);
const inspectionSub = (days) => (days > 0 ? `in ${days}d` : days === 0 ? "today" : "ended");

// The list's Closing cell. A live deal with no closing date says "not set",
// the Confirm card's words (2026-12-05 audit, F1: a $4M deal had none and
// nothing asked for one).
function ClosingCell({ deal: d }) {
  const closing = dateInfo(d.closingDate);
  const over = TERMINAL.has(d.stage);
  if (!closing) {
    return over ? <span className="text-slate-400">—</span>
      : <span className="text-amber-800" title="No closing date: set it from the signed paper on Terms & paperwork">not set</span>;
  }
  return (
    <span className={closing.days < 0 && !over ? "font-semibold text-red-600" : ""}>
      {closing.label}
      <span className="ml-1 text-xs text-slate-400">{over ? "" : closingSub(closing.days)}</span>
    </span>
  );
}

// "15k" is 15,000 here as it is on the broker (shared/money.js).
const num = (v) => parseMoney(v) || 0;
const assignmentTotal = (contractPrice, assignmentFee) => num(contractPrice) + num(assignmentFee);

const shortDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";

const localYmd = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// What the outcome form starts from when a deal is assigned or closed: the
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

// The recorded sale, in one line: "Sold to Oak Tran for $312,000 · our fee $12,000 · closed Nov 5".
export function outcomeLine(deal = {}) {
  const o = deal.outcome;
  if (!o) return "";
  const who = o.buyerName || (deal.investors || []).find((i) => i.contactId === o.buyerContactId)?.name || "";
  const parts = [`${who ? `Sold to ${who}` : "Sold"}${o.price ? ` for ${fmtMoney(o.price)}` : ""}`];
  if (o.fee != null) parts.push(`our fee ${fmtMoney(o.fee)}`);
  if (o.closedAt) parts.push(`${deal.stage === "assigned" ? "assigned" : "closed"} ${ymdLabel(o.closedAt)}`);
  return parts.join(" · ");
}

// Where promote took the deal's dates from (shared/deal-checklist.js
// promoteDates), so a date from our standard terms gets checked against the
// signed paper.
const DATES_FROM = {
  you: "what you typed", psa: "the PSA we wrote", contract: "the contract we wrote", letter: "the offer letter's terms",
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

// What Resume put back (POST /deal/outreach → resumed), in one line. Empty
// when the press wasn't a resume.
export function resumedLine(r) {
  if (!r) return "";
  if (r.error) return `Outreach is back on, but ${r.error}.`;
  const s = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  if (!r.queued && !r.drafted) {
    if (r.reason) return `Outreach is back on, but nothing went back out: ${r.reason}.`;
    return r.firstWave ? "Outreach is back on. No buyer fits this deal's first wave yet."
      : "Outreach is back on. Nothing was waiting to go back out; the next wave goes when it's due.";
  }
  const parts = [
    r.queued && `${s(r.queued, "deal text", "deal texts")} queued, starting about 10 minutes from now (sending hours only)`,
    r.drafted && `${s(r.drafted, "is", "are")} waiting for your Send in the Companion window${r.reason ? ` (${r.reason})` : ""}`,
    r.dropped && `${s(r.dropped, "buyer", "buyers")} left out: passed, unsubscribed or no longer a fit`,
  ].filter(Boolean);
  return `${r.firstWave ? "First wave picked" : "Outreach is back on"}: ${parts.join("; ")}. The next wave counts from now.`;
}

// Deliberately NOT a list of names: on a deal that's been blasted to twenty
// buyers the chips were taller than the row itself. The overview answers "how
// far along is disposition", the modal answers "who, exactly".
function InvestorSummary({ deal }) {
  const inv = deal.investors || [];
  // Stopped by you says why the deal is quiet before anything about buyers.
  if (dealOutreachStopped(deal)) {
    return (
      <span title="You stopped outreach on this deal — open it to resume"
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-medium text-rose-900">
        <Ban size={11} aria-hidden="true" /> outreach stopped
      </span>
    );
  }
  if (!inv.length) return <span className="text-xs text-slate-400">none yet</span>;
  const live = inv.filter((i) => investorStatus(i.status) !== "passed").length;
  const committed = inv.some((i) => investorStatus(i.status) === "committed");
  // A soft commit is the state the board most needs to show: the deal looks
  // idle (nothing is going out) and the reason is a buyer, not a stall.
  const soft = !committed && inv.some((i) => investorStatus(i.status) === "soft_commit");
  return (
    <span title={sortInvestors(inv).map((i) => `${i.name} — ${INVESTOR_STATUS_LABEL[investorStatus(i.status)] || investorStatus(i.status)}`).join("\n")}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${
        committed ? "bg-emerald-100 text-emerald-900" : soft ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"
      }`}>
      <span className={`h-1.5 w-1.5 rounded-full ${committed ? STATUS_DOT.committed : soft ? STATUS_DOT.soft_commit : STATUS_DOT.evaluating}`} />
      {committed ? "buyer committed" : soft ? "soft commit — outreach paused" : `${live} of ${inv.length} live`}
    </span>
  );
}

// How the dispo is going, on the list (2026-11-23): buyers it went to, who is
// on it, interested, passed and walking it, the best number a buyer put on
// it, and how long since a buyer moved. Only what the row already carries,
// plus the broker's count of buyers it actually reached (deal.sends); never a
// feedback rebuild from the list.
function DispoCell({ deal, now = Date.now() }) {
  const p = dispoPulse(deal, { now });
  const over = TERMINAL.has(deal.stage);
  // The pill only when it says something the counts don't: stopped by you, or
  // a buyer committed or soft-committed (that is why nothing new goes out).
  const pill = dealOutreachStopped(deal) || p.committed || p.softCommit;
  const sentTitle = p.sent == null
    ? "How many buyers it went to isn't known right now"
    : `${p.sent} buyer${p.sent === 1 ? "" : "s"} got this deal, by the app or by hand${p.sentAt ? ` (last ${shortDate(p.sentAt)})` : ""}. A blast you stopped doesn't count.`;
  return (
    <div className="min-w-0 space-y-0.5">
      {pill ? <div><InvestorSummary deal={deal} /></div> : null}
      <div className="text-xs tabular-nums text-slate-700" title={sentTitle}>
        {p.parts.map((part, i) => (
          <React.Fragment key={part}>
            {i > 0 && <span className="text-slate-300"> · </span>}
            {part.startsWith("best ") && p.best
              ? <span className="font-semibold text-emerald-800" title={bestWords(p.best)}>{part}</span>
              : <span>{part}</span>}
          </React.Fragment>
        ))}
      </div>
      {!over && (
        <div className={`text-[11px] ${p.stalled ? "font-medium text-amber-800" : "text-slate-500"}`}
          title="A buyer added to the deal, a buyer's standing changed, or a walkthrough answer">
          {p.lastBuyerDays == null ? "no buyer on it yet" : `last buyer move ${p.lastBuyerDays === 0 ? "today" : `${p.lastBuyerDays}d ago`}`}
        </div>
      )}
    </div>
  );
}

// Audit 2026-12-10 CG-3: an assigned or closed deal whose sale has no price
// (or no outcome at all) read as finished, so nothing asked for the number.
export function noSalePrice(deal = {}) {
  return (deal.stage === "assigned" || deal.stage === "closed") && !(Number(deal.outcome?.price) > 0);
}

const NoSalePriceChip = () => <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">No sale price yet</span>;

// Contract → what the buyer pays · our fee, in one cell, measured against the
// buyer ceiling recorded at promote: amber over it, green with room.
function MoneyCell({ deal }) {
  const m = moneyLine(deal);
  const chip = noSalePrice(deal) ? <div className="mt-0.5"><NoSalePriceChip /></div> : null;
  if (!m) return <>{chip || <span className="text-slate-400">—</span>}</>;
  const overCls = m.over > 0 ? "text-amber-800" : m.over === 0 ? "text-emerald-800" : "text-slate-800";
  return (
    <div className="min-w-0 tabular-nums" title={m.ceiling ? `Buyer ceiling at contract: ${fmtMoney(m.ceiling)}` : "No buyer ceiling recorded at contract"}>
      <div className={`text-sm font-semibold ${overCls}`}>{m.line}</div>
      {m.over > 0 && <div className="text-[11px] text-amber-800">{fmtMoney(m.over)} over the buyer ceiling</div>}
      {m.over === 0 && <div className="text-[11px] text-emerald-800">at or under the buyer ceiling</div>}
      {chip}
    </div>
  );
}

// The go / re-trade / cancel call before the inspection ends (2026-11-23,
// display only): the date, and what buyers have said so far. Its buttons only
// move you to where each answer is made; nothing here sends anything.
function InspectionCallStrip({ deal, compact = false, onFeedback, onDates, onFellThrough, onGo, busy = false, now = Date.now() }) {
  const c = inspectionCall(deal, { now });
  if (!c) return null;
  if (compact) {
    return (
      <span title={[c.headline, ...c.lines].join("\n")}
        className={`mt-0.5 inline-block rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${c.tone === "soon" ? "bg-amber-100 text-amber-900" : "bg-rose-100 text-rose-800"}`}>
        go / re-trade / cancel
      </span>
    );
  }
  const tone = c.tone === "soon" ? "border-amber-300 bg-amber-50 text-amber-950" : "border-rose-300 bg-rose-50 text-rose-950";
  const btn = "rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold hover:bg-white/70 disabled:opacity-60";
  return (
    <div role="status" className={`mb-4 rounded-lg border px-3 py-2 ${tone}`}>
      <div className="text-sm font-semibold">{c.headline}</div>
      <ul className="mt-1 space-y-0.5 text-xs">
        {c.lines.map((l) => <li key={l}>{l}</li>)}
      </ul>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {onGo && <button type="button" className={btn} disabled={busy} onClick={onGo} title="Tick the inspection item: we're going ahead">Go: inspection done</button>}
        {onFeedback && <a className={btn} href={onFeedback} target="_blank" rel="noreferrer" title="What every buyer said, as a page for the listing agent: the re-trade case">Buyer feedback page</a>}
        {onDates && <button type="button" className={btn} onClick={onDates} title="Extended? Change the inspection date on Terms & paperwork">Change the date</button>}
        {onFellThrough && <button type="button" className={btn} disabled={busy} onClick={onFellThrough}>Cancel: fell through</button>}
      </div>
    </div>
  );
}

// A buyer's reply the bot is holding (2026-12-05 audit, UX-2), under their
// name on the Buyers tab: what they wrote and why it waits, over the draft's
// own reply box (Composer.jsx DraftComposer). Nothing goes until you press
// Send, and Send is the outbox's, gates and all.
function HeldBuyerReply({ draft: d, sendsEnabled, serverOffsetMs, onDone }) {
  const said = String(d.inbound || "").replace(/\s+/g, " ").trim();
  const why = String(d.autoSend?.reason || "").replace(/^needs a person:\s*/i, "").trim();
  return (
    <div className="ml-3 rounded-lg border border-rose-200 bg-white">
      {(said || why) && (
        <div className="space-y-0.5 px-3 pt-2 text-xs text-slate-600">
          {said && <div>They wrote: “{said.length > 280 ? `${said.slice(0, 280)}…` : said}”</div>}
          {why && <div className="text-rose-800">Held: {why}</div>}
        </div>
      )}
      <DraftComposer draft={d} sendsEnabled={sendsEnabled} serverOffsetMs={serverOffsetMs} onDone={onDone} textareaId={`held-reply-${d.id}`} />
    </div>
  );
}

// Why buyers said no. The rollup is the point: one buyer calling a deal
// expensive is an opinion, four of them is a price. The Conversation AI files
// these from replies to a dispo blast; the picker's status menu doesn't, so a
// deal can show plenty of passes and no feedback at all.
// A reason filed under the wrong code can be put right (2026-11-09): the
// post-mortem and the lessons count these.
export function BuyerFeedback({ deal, onFix, busy }) {
  const [fixing, setFixing] = useState(false);
  const rows = deal.feedback || [];
  if (!rows.length) return null;
  const { total, byCode } = summarizeFeedback(rows);
  return (
    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">
          What buyers said ({total})
        </span>
        {byCode.map((c) => (
          <span key={c.code} className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-amber-900 ring-1 ring-amber-200">
            {c.label}{c.count > 1 ? ` ×${c.count}` : ""}
          </span>
        ))}
        {onFix && (
          <button type="button" onClick={() => setFixing((v) => !v)}
            className="ml-auto text-[11px] font-medium text-amber-900 underline decoration-amber-300 underline-offset-2 hover:text-amber-950">
            {fixing ? "Done" : "Fix a reason"}
          </button>
        )}
      </div>
      {fixing && (
        <ul className="mt-1.5 space-y-1">
          {rows.map((r) => (
            <li key={`fix-${r.contactId}-${r.code}`} className="flex flex-wrap items-center gap-1.5 text-[11px] text-amber-950">
              <span className="font-medium">{r.name || "a buyer"}</span>
              <select value={r.code} disabled={busy} aria-label={`Reason for ${r.name || "this buyer"}`}
                onChange={(e) => onFix({ contactId: r.contactId, code: r.code, to: e.target.value })}
                className="rounded-md border border-amber-300 bg-white px-1.5 py-0.5 text-[11px] focus:border-blue-500 focus:outline-none">
                {PASS_REASONS.map((c) => <option key={c} value={c}>{PASS_REASON_LABEL[c] || c}</option>)}
              </select>
              <button type="button" disabled={busy} title="Take this reason off the deal"
                onClick={() => onFix({ contactId: r.contactId, code: r.code, remove: true })}
                className="rounded p-0.5 text-amber-800 hover:bg-amber-100">
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <ul className="mt-1.5 space-y-0.5">
        {rows.filter((r) => r.note).slice(-6).reverse().map((r, n) => (
          <li key={`${r.contactId}-${r.code}-${n}`} className="text-[11px] leading-snug text-slate-600">
            <span className="font-medium text-slate-700">{r.name || "a buyer"}:</span> “{r.note}”
          </li>
        ))}
      </ul>
    </div>
  );
}

const DOC_KINDS = [
  "Purchase & sale", "Assignment", "Addendum", "Inspection", "Title", "Photos / other", "Other",
];

const fileSize = (n) =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

const readAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("could not be read"));
    r.readAsDataURL(file);
  });

// Files that live with the deal rather than with the offer: the signed purchase
// & sale, addenda, title work, inspection reports. Fetched on open instead of
// riding along on the deals list — most deals are never opened, and the list
// endpoint is deliberately lean.
function DealDocuments({ offerId, onUpdated }) {
  const [docs, setDocs] = useState(null);
  const [kind, setKind] = useState(DOC_KINDS[0]);
  const [uploading, setUploading] = useState(null); // null | { done, total }
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => {
    let live = true;
    listDealDocs(offerId)
      .then((d) => { if (live) setDocs(d); })
      .catch((e) => { if (live) { setError(e.message); setDocs([]); } });
    return () => { live = false; };
  }, [offerId]);

  // One file per request, and each result replaces the whole list — so a
  // failure halfway through a batch still leaves what did land on screen.
  async function addFiles(list) {
    const files = [...(list || [])];
    if (!files.length) return;
    setError("");
    setUploading({ done: 0, total: files.length });
    const failed = [];
    for (const [i, file] of files.entries()) {
      try {
        const r = await uploadDealDoc(offerId, { name: file.name, kind, data: await readAsDataUrl(file) });
        setDocs(r.documents);
        if (r.offer) onUpdated?.(r.offer);
      } catch (e) {
        failed.push(`${file.name} — ${e.message}`);
      }
      setUploading({ done: i + 1, total: files.length });
    }
    setUploading(null);
    if (failed.length) setError(failed.join(" · "));
  }

  async function remove(doc) {
    if (!window.confirm(`Delete "${doc.name}"? This can't be undone.`)) return;
    setError("");
    try {
      setDocs(await deleteDealDoc(offerId, doc.id));
    } catch (e) {
      setError(e.message);
    }
  }

  const busy = Boolean(uploading);

  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Documents</span>
        {uploading && (
          <span className="text-[11px] text-slate-500">Uploading {uploading.done}/{uploading.total}…</span>
        )}
      </div>

      {docs === null ? (
        <div className="flex justify-center py-3"><Loader2 size={16} className="animate-spin text-slate-400" /></div>
      ) : (
        <>
          {docs.length > 0 && (
            <div className="mb-2 space-y-1.5">
              {docs.map((d) => (
                <div key={d.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5">
                  <a href={dealDocUrl(offerId, d.id)} target="_blank" rel="noreferrer"
                    className="inline-flex min-w-0 items-center gap-1.5" title={`Open ${d.name}`}>
                    <FileText size={13} className="shrink-0 text-slate-400" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium underline decoration-slate-300 underline-offset-2">
                        {d.name}
                      </span>
                      <span className="block text-[11px] text-slate-500">
                        {d.kind} · {fileSize(d.size)} · {shortDate(d.createdAt)}
                      </span>
                    </span>
                  </a>
                  <button type="button" title="Delete this document" onClick={() => remove(d)}
                    className="shrink-0 rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600">
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* The kind is stamped at upload time — pick it first, then drop the
              files in. Re-labelling later is delete + re-upload, on purpose:
              these are signed originals, not a filing cabinet to reorganize. */}
          <div
            onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (!busy) addFiles(e.dataTransfer?.files);
            }}
            className={`rounded-lg border border-dashed p-2.5 transition-colors ${
              dragging ? "border-blue-500 bg-blue-50" : "border-slate-300"
            }`}>
            <div className="flex flex-wrap items-center gap-2">
              <select value={kind} onChange={(e) => setKind(e.target.value)} disabled={busy}
                aria-label="Document type"
                className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs focus:border-blue-500 focus:outline-none">
                {DOC_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
              <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}
                className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-60">
                {uploading ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                {docs.length ? "Attach more" : "Attach files"}
              </button>
              <input ref={fileRef} type="file" multiple className="hidden"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.doc,.docx,.xls,.xlsx"
                onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
              <span className="text-[11px] text-slate-500">
                {dragging ? "Drop them here" : "or drag them in"}
              </span>
            </div>
          </div>

          {error && <div className="mt-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs text-red-700">{error}</div>}
          {docs.length === 0 && !error && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-tight text-slate-400">
              <Paperclip size={12} className="mt-px shrink-0" />
              The signed purchase &amp; sale, addenda, title and inspection paperwork. PDF, image or
              Office file, up to 15MB each.
            </p>
          )}
        </>
      )}
    </div>
  );
}

// What buyers said the house is worth, needs and would pay, typed in from the
// walkthrough or their texts (2026-11-09). The post-mortem sets it beside our
// own ARV and rehab, where the dead deals' misses were.
function BuyerRead({ deal, busy, onSave, labelCls, inputCls }) {
  const saved = deal.buyerRead || {};
  const start = { arv: saved.arv ?? "", rehab: saved.rehab ?? "", price: saved.price ?? "", note: saved.note || "" };
  const [read, setRead] = useState(start);
  // A save comes back as whole numbers ("95k" → 95000): show what was kept.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setRead(start); }, [saved.at]);
  const dirty =["arv", "rehab", "price", "note"].some((k) => String(read[k]) !== String(start[k]));
  const field = (k, label, placeholder) => (
    <div>
      <span className={labelCls}>{label}</span>
      <input className={inputCls} value={read[k]} placeholder={placeholder} aria-label={label}
        onChange={(e) => setRead((r) => ({ ...r, [k]: e.target.value }))}
        onBlur={() => { if (dirty) onSave(read); }} />
    </div>
  );
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <div className="mb-2 text-xs font-semibold text-slate-700">What buyers said it's worth</div>
      <div className="grid grid-cols-3 gap-2">
        {field("arv", "Their ARV", "$")}
        {field("rehab", "Their rehab", "$")}
        {field("price", "They'd pay", "$")}
      </div>
      <div className="mt-2">{field("note", "From", "the walkthrough, a text, a call")}</div>
      <p className="mt-1.5 text-[11px] text-slate-500">{busy && dirty ? "Saving…" : "Saves when you leave a field."}</p>
    </div>
  );
}

// Add-investor: the shared GHL contact typeahead, with contacts already on
// the deal greyed out.
function InvestorPicker({ existingIds, onPick, busy }) {
  return <ContactSearch onPick={onPick} busy={busy} placeholder="Add investor — search your GHL contacts…" isTaken={(c) => existingIds.has(c.id)} />;
}

const DEAL_TABS = [
  { key: "overview", label: "Overview" },
  { key: "buyers", label: "Buyers" },
  { key: "paper", label: "Terms & paperwork" },
];
const STAGE_ORDER = ["under_contract", "buyer_found", "assigned", "closed"];

// A house that isn't single family says so on its row: a mobile home in a
// park sells to a different list (shared/asset-type.js).
function KindBadge({ asset }) {
  const a = normalizeAsset(asset);
  if (!a || a.type === "sfr") return null;
  return <span className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 align-middle text-[11px] font-semibold text-violet-900">{assetLabel(a)}</span>;
}

// The deal promote just made, to confirm before buyers are priced off it
// (2026-11-23): the contract price, the fee (amber when it's the Settings
// default), the dates and where they came from, the kind, and what promote
// warned about. The fields themselves are on Terms & paperwork, which the
// modal opens on; the kind and access pickers sit right here.
function ConfirmDealCard({ offer, warnings = [], onUpdated, onDone }) {
  const deal = offer.deal || {};
  const fromSetting = deal.assignmentFeeSource === "setting";
  const lines = (warnings.length ? warnings : (offer.warnings || []).filter((w) => /^(buyer ceiling|before signing|pre-sell buyers)/i.test(String(w))))
    .map(String).filter(Boolean);
  const row = (label, value, cls = "") => (
    <div className="flex items-baseline justify-between gap-3 border-b border-blue-100 py-1 last:border-0">
      <span className="text-xs text-slate-600">{label}</span>
      <span className={`text-sm font-semibold tabular-nums ${cls}`}>{value}</span>
    </div>
  );
  return (
    <section aria-label="Confirm the deal" className="mb-4 rounded-xl border border-blue-200 bg-blue-50/60 p-3">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-slate-900">Confirm the deal</div>
          <div className="text-xs text-slate-600">Buyers are priced off these. Anything off, fix it on Terms &amp; paperwork below; it saves as you go.</div>
        </div>
        <button type="button" className={BTN} onClick={onDone}>Looks right</button>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          {row("Contract price", deal.contractPrice ? fmtMoney(deal.contractPrice) : "not set", deal.contractPrice ? "" : "text-amber-800")}
          {row("Our fee", deal.assignmentFee ? `${fmtMoney(deal.assignmentFee)}${fromSetting ? " (Settings default)" : ""}` : "not set", fromSetting || !deal.assignmentFee ? "text-amber-800" : "")}
          {row("Inspection ends", deal.inspectionDate ? ymdLabel(deal.inspectionDate) : "not set", deal.inspectionDate ? "" : "text-amber-800")}
          {row("Closing", deal.closingDate ? ymdLabel(deal.closingDate) : "not set", deal.closingDate ? "" : "text-amber-800")}
          {row("Kind", `${assetLabel(offer.asset) || "not set"}${isLuxuryLot(offer) ? " · luxury lot" : ""}`)}
          {datesNote(deal) && <p className="mt-1 text-[11px] leading-snug text-slate-600">{datesNote(deal)}</p>}
        </div>
        <div className="space-y-3">
          <DealKind offer={offer} onUpdated={onUpdated} />
          <DealAccess key={`confirm-access-${offer.id}`} offer={offer} onUpdated={onUpdated} />
        </div>
      </div>
      {lines.length > 0 && (
        <ul className="mt-2 list-inside list-disc space-y-0.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {lines.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
    </section>
  );
}

// `heldDrafts`: buyers' replies the bot is holding on this deal
// (needs-view.js heldBuyerDrafts), each answered from the Buyers tab with the
// draft's own Send; `sendsEnabled`, `serverOffsetMs` and `onDraftDone` come
// with the drafts read.
function DealModal({ offer, settings, onClose, onUpdated, onRemoved, onAssignment, onDataroom, onEdit, onEnrich, confirmNew = null,
  heldDrafts = [], sendsEnabled = false, serverOffsetMs = 0, onDraftDone = null }) {
  const deal = offer.deal;
  // Derived, never stored: change a buyer's standing and the banner and the
  // broker's own gates agree without a second switch to keep in step.
  const paused = dealOutreachPaused(deal);
  // Yours, stored: Stop outreach in the header (shared/offer-status.js).
  const stopped = dealOutreachStopped(deal);
  const [pulledNote, setPulledNote] = useState("");
  const [resumedNote, setResumedNote] = useState("");
  const [terms, setTerms] = useState(() => termsFrom(deal));
  // Saves as you go (2026-11-23, no Save terms button): a field when you
  // leave it, a date when it changes, and what's still open when the modal
  // closes. One save at a time, in order, each reading the latest form.
  const termsRef = useRef(terms);
  termsRef.current = terms;
  const dealRef = useRef(deal);
  dealRef.current = deal;
  const termsChain = useRef(Promise.resolve());
  const [termsSave, setTermsSave] = useState({ phase: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Which tab: kept in ?tab= so a link from Today can open the right one.
  const [confirming, setConfirming] = useState(Boolean(confirmNew));
  const [tab, setTab] = useState(() => {
    // A deal promote just made opens on its terms, to be confirmed.
    if (confirmNew) return "paper";
    // While the deal is being shopped it opens on its buyers; once a buyer is
    // found, on the checklist (2026-11-23), unless a buyer's reply is held
    // for you (2026-12-05). A ?tab= link still wins.
    const byStage = deal.stage === "under_contract" || heldDrafts.length ? "buyers" : "overview";
    try { const t = new URLSearchParams(window.location.search).get("tab"); return DEAL_TABS.some((x) => x.key === t) ? t : byStage; } catch { return byStage; }
  });
  const pickTab = (t) => {
    setTab(t);
    try { const u = new URL(window.location.href); u.searchParams.set("tab", t); window.history.replaceState(null, "", u); } catch { /* the tab still switches */ }
  };
  const checklist = resolveChecklist(deal);
  const parties = resolveParties(offer, settings || {});
  const [suggest, setSuggest] = useState(null); // null | {busy} | suggest-investors response | {error}
  const [matching, setMatching] = useState(false); // buy-box match modal open
  // The fell-through form: a coded reason (the post-mortem counts it) and a
  // line in your own words. Open when the pill is pressed; a stage change
  // to fell_through goes through here and nowhere else.
  const [fellForm, setFellForm] = useState(null); // null | { code, reason }
  // Who bought it and for how much, asked when the deal is assigned or closed
  // (2026-11-09). `stage` is the move it rides on; null when editing.
  const [outcomeForm, setOutcomeForm] = useState(null); // null | { stage, buyerContactId, buyerName, price, fee, closedAt }
  const [postMortemOpen, setPostMortemOpen] = useState(() => {
    try { return new URLSearchParams(window.location.search).get("postmortem") === "1"; } catch { return false; }
  });

  async function run(fn) {
    setError("");
    setBusy(true);
    try {
      const r = await fn();
      if (r?.offer) onUpdated(r.offer);
      return r;
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const setStage = (stage) => {
    if (stage === deal.stage) return;
    if (stage === "fell_through") {
      const suggested = codeFromPassReasons(summarizeFeedback([...(deal.feedback || []), ...(deal.investors || []).filter((i) => i.reason?.code).map((i) => i.reason)]).byCode);
      setFellForm({ code: deal.fellThroughCode || suggested, reason: deal.fellThroughReason || "" });
      return;
    }
    // The soft gate (shared/deal-checklist.js): moving on with work still
    // open asks first. It never blocks — the list doesn't know everything.
    const ahead = STAGE_ORDER.indexOf(stage) > STAGE_ORDER.indexOf(deal.stage);
    if (ahead) {
      const open = checklist.items.filter((i) => !i.done && STAGE_ORDER.indexOf(i.gate) < STAGE_ORDER.indexOf(stage));
      if (open.length && !window.confirm(`${open.length} item${open.length === 1 ? "" : "s"} still open before ${STAGE[stage]?.label || stage}:\n\n${open.slice(0, 6).map((i) => `• ${i.label}`).join("\n")}${open.length > 6 ? "\n…" : ""}\n\nMove it anyway?`)) return;
    }
    // Assigned or closed with no sale recorded: ask who bought it and for how
    // much. The fee lesson only counts what somebody recorded.
    if ((stage === "assigned" || stage === "closed") && !deal.outcome) {
      setOutcomeForm({ stage, ...outcomeDraft(deal, offer) });
      return;
    }
    run(() => updateDeal(offer.id, { stage }));
  };
  const saveOutcome = ({ skip = false } = {}) => {
    const f = outcomeForm;
    setOutcomeForm(null);
    const body = f.stage ? { stage: f.stage } : {};
    if (!skip) body.outcome = { buyerContactId: f.buyerContactId, buyerName: f.buyerName, price: f.price, fee: f.fee, closedAt: f.closedAt };
    if (Object.keys(body).length) run(() => updateDeal(offer.id, body));
  };
  const saveFellThrough = () => {
    const f = fellForm;
    setFellForm(null);
    run(() => updateDeal(offer.id, { stage: "fell_through", fellThroughCode: f.code, fellThroughReason: f.reason }));
  };
  // What a flipper's rule says the house is worth to them, against what the
  // terms below ask. A readout, not a clamp — the number is still yours.
  const ceiling = buyerCeiling({ offer, settings: settings || {}, fee: num(terms.assignmentFee) });
  const asking = assignmentTotal(terms.contractPrice, terms.assignmentFee);
  const overBy = ceiling.computable && asking ? asking - ceiling.noFee : 0;

  // The broker reads "15k" as 15,000 and refuses what it can't read (400,
  // shown in the bar). An emptied price or fee is cleared only when you say
  // so, and a contract price under 10k or far off our number asks first (409).
  // The form and the ref move together, so a save queued behind this one (or
  // the one closing the modal runs) reads what's on screen now.
  const putTerms = (next) => { termsRef.current = next; setTerms(next); };
  const saveTerms = async () => {
    const t = termsRef.current;
    const { body, clearing } = termsChanges(t, dealRef.current, { parse: parseMoney });
    if (!body) return;
    if (clearing.length && !window.confirm(`Clear the ${clearing.map((k) => (k === "contractPrice" ? "contract price" : "assignment fee")).join(" and ")}? Buyers are priced off ${clearing.length > 1 ? "them" : "it"}.`)) {
      putTerms(revertTerms(termsRef.current, clearing, dealRef.current));
      return;
    }
    const sent = { ...body };
    if (clearing.length) body.clear = true;
    setError("");
    setTermsSave({ phase: "saving" });
    try {
      let r;
      try { r = await updateDeal(offer.id, body); }
      catch (e) {
        if (e.status !== 409) throw e;
        if (!window.confirm(e.message)) {
          // Not this number: the field goes back to what the deal holds.
          putTerms(revertTerms(termsRef.current, Object.keys(sent), dealRef.current));
          setTermsSave({ phase: "" });
          return;
        }
        r = await updateDeal(offer.id, { ...body, confirm: true });
      }
      if (r?.offer) {
        onUpdated(r.offer);
        dealRef.current = r.offer.deal;
        putTerms(settleTerms(termsRef.current, sent, r.offer.deal));
      }
      setTermsSave({ phase: "saved" });
    } catch (e) { setError(e.message); setTermsSave({ phase: "error", error: e.message }); }
  };
  const commitTerms = () => {
    termsChain.current = termsChain.current.then(saveTerms, saveTerms);
    return termsChain.current;
  };
  // A date or anything else that commits on change: the form state lands
  // first, then the save reads it.
  const setTermAndSave = (k, v) => {
    termsRef.current = { ...termsRef.current, [k]: v };
    setTerms((t) => ({ ...t, [k]: v }));
    commitTerms();
  };
  // Closing saves what's still being typed; the modal goes at once.
  const close = () => {
    commitTerms();
    // The tab was this deal's; the next one opens on its own default.
    try { const u = new URL(window.location.href); if (u.searchParams.has("tab")) { u.searchParams.delete("tab"); window.history.replaceState(null, "", u); } } catch { /* fine */ }
    onClose();
  };

  // Stop or resume outreach. Stopping pulls back what was already queued,
  // and resuming puts it back; the banner says how much either way, so
  // neither is a guess.
  async function toggleOutreach() {
    const r = await run(() => setDealOutreachStopped(offer.id, !stopped));
    if (!r?.ok) return;
    const n = r.pulled?.dismissed || 0;
    setPulledNote(n ? `${n} queued deal text${n === 1 ? "" : "s"} pulled back` : "");
    setResumedNote(resumedLine(r.resumed));
  }

  const removeThisDeal = async () => {
    if (!window.confirm("Remove deal tracking from this offer? The offer itself is kept, and deal texts still waiting to go to buyers are pulled back.")) return;
    const r = await run(() => removeDeal(offer.id));
    if (r?.ok) onRemoved(offer.id);
  };

  const investorIds = new Set((deal.investors || []).map((i) => i.contactId));
  // How each buyer said they pay (GET /api/dispo/buyers/funding), for the
  // buyers still in it, committed first. Only a buyer who was asked about
  // gets a line, so a slow or failed read never shows "unknown" for someone
  // who said.
  const [funding, setFunding] = useState({});
  const buyerKey = sortInvestors(deal.investors).filter((i) => i.contactId && investorStatus(i.status) !== "passed")
    .slice(0, 60).map((i) => i.contactId).join(",");
  useEffect(() => {
    if (!buyerKey) return undefined;
    let live = true;
    const asked = buyerKey.split(",");
    getBuyerFunding(asked)
      .then((r) => { if (live) setFunding({ ...Object.fromEntries(asked.map((id) => [id, null])), ...(r.funding || {}) }); })
      .catch(() => {});
    return () => { live = false; };
  }, [buyerKey]);
  const proofOnFile = checklist.items.some((it) => it.id === "assignee_funds" && it.done);
  // Who opened their own package link (the dataroom's per-buyer invites),
  // read once when the Buyers tab opens: the deal's room, then its invites.
  const [packageRoom, setPackageRoom] = useState(null); // null | { invites: Map, opened, total } | { none: true }
  useEffect(() => {
    if (tab !== "buyers" || packageRoom) return undefined;
    let live = true;
    listDatarooms(offer.id)
      .then(async (rooms) => {
        const room = (rooms || [])[0];
        if (!room) { if (live) setPackageRoom({ none: true }); return; }
        const full = await getDataroom(room.id);
        const invites = new Map();
        for (const i of full?.dataroom?.invites || []) if (i?.contactId && i.status !== "revoked") invites.set(i.contactId, i);
        const views = Number(full?.dataroom?.shareViews) || 0;
        if (live) setPackageRoom({ invites, total: invites.size, opened: [...invites.values()].filter((i) => Number(i.viewCount) > 0).length, views });
      })
      .catch(() => { if (live) setPackageRoom({ none: true, failed: true }); });
    return () => { live = false; };
  }, [tab, offer.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function runSuggest() {
    setSuggest({ busy: true });
    try {
      setSuggest(await suggestInvestors(offer.id));
    } catch (e) {
      setSuggest({ error: e.message });
    }
  }

  // Link a suggested investor, then set their AI-suggested status ("committed"
  // auto-advances the stage server-side, same as a manual status change).
  async function addSuggested(s) {
    const r = await run(() => addDealInvestor(offer.id, { contactId: s.contactId, name: s.name }));
    if (!r?.ok) return;
    if (s.status && s.status !== "evaluating") await run(() => updateDealInvestor(offer.id, s.contactId, s.status));
    setSuggest((v) => (v?.suggestions ? { ...v, suggestions: v.suggestions.filter((x) => x.contactId !== s.contactId) } : v));
  }
  const inputCls = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none";
  const labelCls = "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500";

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8" onClick={close}>
      <div className="w-full max-w-7xl rounded-2xl bg-white p-5 sm:p-7 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <div className="text-lg font-bold">
              {offer.address || "Deal"}
              {offer.address && (
                <a href={zillowUrl(offer.address)} target="_blank" rel="noreferrer"
                  className="ml-2 align-middle text-xs font-medium text-blue-700 underline hover:text-blue-900">
                  Zillow ↗
                </a>
              )}
            </div>
            <div className="text-sm text-slate-500">
              Agent:{" "}
              {offer.contactId ? (
                <ContactLink contactId={offer.contactId} name={offer.contactName || offer.contactId} party="agent" className="text-slate-700" />
              ) : (
                offer.contactName || "—"
              )}
              {" · "}under contract since {shortDate(deal.createdAt)}
              {normalizeAsset(offer.asset) && normalizeAsset(offer.asset).type !== "sfr" && <>{" · "}<span className="font-semibold text-slate-700">{assetLabel(offer.asset)}</span></>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {busy && <Loader2 size={16} className="animate-spin text-slate-400" />}
            {(stopped || !dealIsOver(deal)) && (
              <button type="button" disabled={busy} onClick={toggleOutreach}
                className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-semibold ${stopped ? "border-slate-300 hover:bg-slate-50" : "border-rose-300 text-rose-800 hover:bg-rose-50"}`}
                title={stopped ? "The deal texts Stop pulled back go out again, and the next wave counts from now" : "No new deal texts go to buyers about this house until you resume. Buyers who write in are still answered"}>
                {stopped ? <><Play size={14} /> Resume outreach</> : <><Ban size={14} /> Stop outreach</>}
              </button>
            )}
            <button type="button" onClick={() => onEdit?.(offer)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold hover:bg-slate-50"
              title="Open this offer in the editor — rehab scope, comps, document">
              <Pencil size={14} /> Open offer
            </button>
            <button type="button" onClick={close} aria-label="Close" className="rounded p-1.5 text-slate-400 hover:bg-slate-100">
              <X size={18} />
            </button>
          </div>
        </div>

        {error && <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
        {stopped && (
          <p role="status" className="mb-4 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-900">
            <span className="font-semibold">Outreach stopped {shortDate(stopped.at)}.</span>{" "}
            No new deal texts go out on this house: no waves, blasts or nudges to buyers who never answered, and the bot won't bring it up to anyone new. Buyers already talking about it are still answered: access, walkthrough times, the package they ask for, their follow-up and walkthrough reminder.
            {pulledNote && <> {pulledNote}.</>}
            {" "}Resume sends the deal texts it pulled back.
          </p>
        )}
        {!stopped && resumedNote && (
          <p role="status" className="mb-4 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">{resumedNote}</p>
        )}
        {/* Overview has its own kind and access pickers; two of each would disagree. */}
        {confirming && tab !== "overview" && (
          <ConfirmDealCard offer={offer} warnings={confirmNew?.warnings || []} onUpdated={onUpdated} onDone={() => setConfirming(false)} />
        )}
        <InspectionCallStrip deal={deal} busy={busy}
          onFeedback={dealFeedbackUrl(offer.id)}
          onDates={() => pickTab("paper")}
          onFellThrough={() => setStage("fell_through")}
          onGo={() => run(() => updateDealChecklist(offer.id, { id: "inspection", done: true }))} />

        {/* Stage */}
        <div className="mb-4">
          <span className={labelCls}>Stage</span>
          <div className="flex flex-wrap gap-1.5">
            {DEAL_STAGES.map((s) => (
              <button key={s.key} type="button" disabled={busy} onClick={() => setStage(s.key)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  deal.stage === s.key ? s.cls + " ring-2 ring-blue-600/25" : "bg-slate-50 text-slate-500 hover:bg-slate-100"
                }`}>
                {s.label}
              </button>
            ))}
          </div>
          {fellForm && (
            <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="mb-1.5 text-xs font-semibold text-slate-700">Why did it fall through?</div>
              <div className="flex flex-wrap gap-2">
                <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" value={fellForm.code}
                  onChange={(e) => setFellForm((f) => ({ ...f, code: e.target.value }))}>
                  {FELL_THROUGH_CODES.map((c) => <option key={c} value={c}>{FELL_THROUGH_LABEL[c]}</option>)}
                </select>
                <input className="min-w-[16rem] flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" placeholder="In a line, for the post-mortem (optional)"
                  value={fellForm.reason} onChange={(e) => setFellForm((f) => ({ ...f, reason: e.target.value }))} />
                <button type="button" className={BTN} onClick={() => setFellForm(null)}>Cancel</button>
                <button type="button" className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900" disabled={busy} onClick={saveFellThrough}>Mark fell through</button>
              </div>
            </div>
          )}
          {deal.stage === "fell_through" && !fellForm && (deal.fellThroughReason || deal.fellThroughCode) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              {deal.fellThroughCode && <span className="rounded-full bg-slate-200 px-2 py-0.5 font-semibold text-slate-700">{FELL_THROUGH_LABEL[deal.fellThroughCode] || deal.fellThroughCode}</span>}
              {deal.fellThroughReason && <span>“{deal.fellThroughReason}”</span>}
              <button type="button" className="underline decoration-slate-300 underline-offset-2 hover:text-slate-900" onClick={() => setFellForm({ code: deal.fellThroughCode || "other", reason: deal.fellThroughReason || "" })}>edit</button>
            </div>
          )}
          {outcomeForm && (
            <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="mb-1.5 text-xs font-semibold text-slate-700">Who bought it, and for how much?</div>
              <div className="flex flex-wrap gap-2">
                <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" value={outcomeForm.buyerContactId} aria-label="Buyer"
                  onChange={(e) => {
                    const id = e.target.value;
                    const name = (deal.investors || []).find((i) => i.contactId === id)?.name || "";
                    setOutcomeForm((f) => ({ ...f, buyerContactId: id, buyerName: name }));
                  }}>
                  <option value="">Pick the buyer</option>
                  {sortInvestors(deal.investors).map((i) => <option key={i.contactId} value={i.contactId}>{i.name}</option>)}
                </select>
                <input className="w-40 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" placeholder="They paid, in all" aria-label="What the buyer paid"
                  value={outcomeForm.price} onChange={(e) => setOutcomeForm((f) => ({ ...f, price: e.target.value }))} />
                <input className="w-36 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" placeholder="Our fee" aria-label="Our fee"
                  value={outcomeForm.fee} onChange={(e) => setOutcomeForm((f) => ({ ...f, fee: e.target.value }))} />
                <input type="date" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" aria-label="Closed on"
                  value={outcomeForm.closedAt} onChange={(e) => setOutcomeForm((f) => ({ ...f, closedAt: e.target.value }))} />
                <button type="button" className={BTN} onClick={() => setOutcomeForm(null)}>Cancel</button>
                {outcomeForm.stage && (
                  <button type="button" className={BTN} disabled={busy} onClick={() => saveOutcome({ skip: true })}>Move it, fill this in later</button>
                )}
                <button type="button" className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900" disabled={busy || (!outcomeForm.buyerContactId && !outcomeForm.price && !outcomeForm.fee)}
                  onClick={() => saveOutcome()}>{outcomeForm.stage ? `Save and mark ${STAGE[outcomeForm.stage]?.label?.toLowerCase() || outcomeForm.stage}` : "Save"}</button>
              </div>
              {outcomeForm.from === "assignment" && (
                <div className="mt-1 text-[11px] font-medium text-amber-800">Price and fee from the assignment of contract: check them against the signed paper before you save.</div>
              )}
              <div className="mt-1 text-[11px] text-slate-600">
                The price is contract plus our fee.{deal.contractPrice ? ` Contract ${fmtMoney(deal.contractPrice)}.` : ""} Leave the fee blank and it's the difference.
                The fee lesson in Lessons only counts sales recorded here, a buyer's agreed price or a fee you typed.
              </div>
            </div>
          )}
          {deal.outcome && !outcomeForm && (() => {
            const o = deal.outcome;
            const edit = () => {
              // A sale recorded with no price starts from the assignment (outcomeDraft).
              const d = o.price == null ? outcomeDraft(deal, offer) : null;
              setOutcomeForm({ stage: null, buyerContactId: o.buyerContactId || "", buyerName: o.buyerName || "",
                price: o.price != null ? String(o.price) : d.price, fee: o.fee != null ? String(o.fee) : d?.fee || "",
                closedAt: o.closedAt || "", from: d?.from || "" });
            };
            const noPrice = noSalePrice(deal);
            return (
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-900">{outcomeLine(deal)}</span>
                {noPrice && <NoSalePriceChip />}
                <button type="button" className="underline decoration-slate-300 underline-offset-2 hover:text-slate-900" onClick={edit}>
                  {noPrice ? "Add what the buyer paid" : "edit"}
                </button>
              </div>
            );
          })()}
          {/* Assigned or closed with nothing recorded (moved before the form
              asked, or "fill this in later"): record it, from the assignment. */}
          {!deal.outcome && !outcomeForm && (deal.stage === "assigned" || deal.stage === "closed") && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <NoSalePriceChip />
              <button type="button" className="underline decoration-slate-300 underline-offset-2 hover:text-slate-900"
                onClick={() => setOutcomeForm({ ...outcomeDraft(deal, offer), stage: null })}>
                Record who bought it
              </button>
            </div>
          )}
        </div>

        {/* Three tabs (Matt, 2026-09-29): what has to happen next and who's
            on it first; the buyers; the numbers and the paper. */}
        <div role="tablist" className="mb-5 flex gap-1 border-b border-slate-200">
          {DEAL_TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => pickTab(t.key)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold transition-colors ${tab === t.key ? "border-blue-600 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
              {t.label}
              {t.key === "overview" && checklist.open.length > 0 && (
                <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${checklist.urgent?.state === "overdue" ? "bg-rose-100 text-rose-800" : "bg-slate-100 text-slate-700"}`}>{checklist.open.length}</span>
              )}
              {t.key === "buyers" && (deal.investors || []).length > 0 && (
                <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] tabular-nums text-slate-700">{deal.investors.length}</span>
              )}
            </button>
          ))}
        </div>

        {tab === "overview" && (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <DealTimeline key={offer.id} offer={offer} parties={parties} onUpdated={onUpdated} />
            <div className="space-y-6">
              <DealKind offer={offer} onUpdated={onUpdated} />
              <DealAccess key={`access-${offer.id}`} offer={offer} onUpdated={onUpdated} />
              <DealParties offer={offer} settings={settings} onUpdated={onUpdated} />
            </div>
          </div>
        )}

        {tab === "buyers" && (
          <div className="max-w-3xl">
          {/* Disposition — who the deal is being shopped to */}
          <div className="space-y-4">
            {/* Why nothing is going out. Said here rather than left to be
                inferred from a quiet deal: a paused deal and a stalled one
                look identical from the board. */}
            {paused && paused.status !== "stopped" && (
              <p className={`rounded-lg px-3 py-2 text-xs ${paused.status === "committed" ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
                <span className="font-semibold">Outreach paused.</span>{" "}
                {paused.status === "committed"
                  ? `${paused.name || "A buyer"} is committed — nothing new goes out on this one.`
                  : `${paused.name || "A buyer"} is a soft commit, so no new blasts, second wave or nudges go to anyone new. Buyers already talking about it are still answered. Put them back to Evaluating and it picks up where it left off.`}
              </p>
            )}
            {/* The buyer package and what buyers said, beside the buyers
                (2026-11-23; these were on Terms & paperwork). */}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => onDataroom(offer)} className={BTN}
                title="Build a secure investor package and text personal links to your buyers">
                <Lock size={13} /> Investor dataroom
              </button>
              <a href={dealFeedbackUrl(offer.id)} target="_blank" rel="noreferrer" className={BTN}
                title="What every buyer said about this one, in their words, as a page for the listing agent">
                <MessageSquare size={13} /> Buyer feedback page
              </a>
              <span className="text-[11px] text-slate-500">
                {!packageRoom ? "" : packageRoom.none ? (packageRoom.failed ? "Couldn't read the package." : "No buyer package yet.")
                  : `Package: ${packageRoom.total} buyer link${packageRoom.total === 1 ? "" : "s"}, ${packageRoom.opened} opened${packageRoom.views ? ` · deal link viewed ${packageRoom.views}×` : ""}`}
              </span>
            </div>
            {deal.stage === "under_contract" && <WalkthroughCard key={offer.id} offer={offer} onUpdated={onUpdated} />}
            <div>
              <span className={labelCls}>Disposition investors</span>
              <div className="space-y-1.5">
                {sortInvestors(deal.investors).map((i) => {
                  const held = heldDrafts.filter((d) => d?.contactId === i.contactId);
                  return (
                  <React.Fragment key={i.contactId}>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5">
                    <span className="min-w-0">
                      <span className="inline-flex min-w-0 items-center gap-1 text-sm font-medium">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[investorStatus(i.status)] || "bg-slate-400"}`} />
                        <ContactLink contactId={i.contactId} name={i.name} party="investor" className="min-w-0" />
                        <HeldBuyerPill drafts={held} />
                      </span>
                      {i.contactId in funding && investorStatus(i.status) !== "passed" && (
                        <BuyerMoney fact={funding[i.contactId]} committed={investorStatus(i.status) === "committed"} proofOnFile={proofOnFile} />
                      )}
                      {buyerFacts(i, { rsvps: deal.showing?.rsvps || [], invite: packageRoom?.invites?.get(i.contactId) || null }).length > 0 && (
                        <span className="block pl-3 text-[11px] leading-tight text-slate-500">
                          {buyerFacts(i, { rsvps: deal.showing?.rsvps || [], invite: packageRoom?.invites?.get(i.contactId) || null }).join(" · ")}
                        </span>
                      )}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <select value={investorStatus(i.status)} disabled={busy}
                        onChange={(e) => run(() => updateDealInvestor(offer.id, i.contactId, e.target.value))}
                        className="rounded-md border border-slate-300 px-1.5 py-1 text-xs focus:border-blue-500 focus:outline-none">
                        {INVESTOR_STATUSES.map((s) => <option key={s} value={s}>{INVESTOR_STATUS_LABEL[s] || s}</option>)}
                      </select>
                      <button type="button" disabled={busy}
                        title="AI enrichment — summarize the conversation and fill CRM fields"
                        onClick={() => onEnrich?.(i)}
                        className="rounded p-1 text-amber-500 hover:bg-amber-50">
                        <Sparkles size={14} />
                      </button>
                      <button type="button" disabled={busy} title="Unlink investor"
                        onClick={() => run(() => removeDealInvestor(offer.id, i.contactId))}
                        className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600">
                        <X size={14} />
                      </button>
                    </span>
                  </div>
                  {held.map((d) => (
                    <HeldBuyerReply key={d.id} draft={d} sendsEnabled={sendsEnabled} serverOffsetMs={serverOffsetMs} onDone={onDraftDone} />
                  ))}
                  </React.Fragment>
                  );
                })}
              </div>
              <BuyerFeedback deal={deal} busy={busy} onFix={(body) => run(() => updateDealFeedback(offer.id, body))} />
              <div className="mt-2">
                <BuyerRead key={`read-${offer.id}`} deal={deal} busy={busy} labelCls={labelCls} inputCls={inputCls}
                  onSave={(buyerRead) => run(() => updateDeal(offer.id, { buyerRead }))} />
              </div>
              <div className="mt-2">
                <InvestorPicker existingIds={investorIds} busy={busy}
                  onPick={(c) => run(() => addDealInvestor(offer.id, { contactId: c.id, name: c.name }))} />
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                <span className="font-semibold">Evaluating</span> is everyone actively weighing the deal — the
                Conversation AI keeps working them toward a walkthrough. <span className="font-semibold">Committed</span>
                is the one buyer signing the assignment: it advances the stage to Buyer found and the bot stops
                texting them.
              </div>

              {/* Two different questions, deliberately kept apart: whose buy
                  box FITS this deal (including buyers who've never heard of
                  it), and who is ALREADY talking about it. */}
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => setMatching(true)}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  title="Rank your investor book by how well each buy box fits this property">
                  <Target size={13} /> Find buyers
                </button>
                <button type="button" disabled={busy || suggest?.busy} onClick={runSuggest}
                  className="flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-60"
                  title="Scan investor conversations for interest in this property">
                  {suggest?.busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                  Suggest from conversations
                </button>
              </div>
              <div className="mt-2">
                {suggest?.busy && (
                  <div className="mt-1.5 text-[11px] text-slate-400">
                    Scanning investor conversations for this property — 30–90 seconds…
                  </div>
                )}
                {suggest?.error && (
                  <div className="mt-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs text-red-700">{suggest.error}</div>
                )}
                {suggest?.scopeMissing && (
                  <div className="mt-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
                    Needs the <span className="font-semibold">conversations.readonly</span> scope on the GHL private integration.
                  </div>
                )}
                {suggest?.empty && (
                  <div className="mt-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">{suggest.reason}</div>
                )}
                {suggest?.ok && suggest.suggestions.length === 0 && (
                  <div className="mt-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                    Scanned {suggest.scanned} investor conversation{suggest.scanned === 1 ? "" : "s"} — no one is talking about this property yet.
                  </div>
                )}
                {suggest?.ok && suggest.suggestions.length > 0 && (
                  <div className="mt-1.5 space-y-1.5">
                    {suggest.suggestions.map((s) => (
                      <div key={s.contactId} className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <ContactLink contactId={s.contactId} name={s.name} party="investor" className="text-sm font-semibold" />
                          <span className="flex items-center gap-1.5">
                            <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600">{s.status}</span>
                            <button type="button" disabled={busy} onClick={() => addSuggested(s)}
                              className="rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                              Add
                            </button>
                          </span>
                        </div>
                        {s.reason && <div className="mt-1 text-[11px] leading-tight text-slate-500">{s.reason}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
          </div>
        )}

        {tab === "paper" && (
          <div className="grid gap-8 lg:grid-cols-2">
          {/* Terms */}
          <div className="space-y-3">
            <div>
              <span className={labelCls}>Contract price</span>
              <input className={inputCls} value={terms.contractPrice} placeholder="$"
                onChange={(e) => setTerms((t) => ({ ...t, contractPrice: e.target.value }))} onBlur={commitTerms} />
            </div>
            <div>
              <span className={labelCls}>Assignment fee</span>
              <input className={inputCls} value={terms.assignmentFee} placeholder={`$ — e.g. ${fmtMoney(settings?.wholesaleFee || 15000)}`}
                onChange={(e) => setTerms((t) => ({ ...t, assignmentFee: e.target.value }))} onBlur={commitTerms} />
              {/* The setting's default filled it at promote: say so, since buyers are priced off it. */}
              {deal.assignmentFeeSource === "setting" && String(terms.assignmentFee) === String(deal.assignmentFee ?? "") && (
                <div className="mt-1 text-xs font-medium text-amber-800">The default fee from Settings. Type the real one if it's different.</div>
              )}
            </div>
            <div className="rounded-lg bg-slate-50 px-3 py-2">
              <span className={labelCls}>Assignment contract</span>
              <div className="font-semibold tabular-nums">
                {assignmentTotal(terms.contractPrice, terms.assignmentFee)
                  ? fmtMoney(assignmentTotal(terms.contractPrice, terms.assignmentFee))
                  : "—"}
              </div>
              <div className="text-xs text-slate-500">Contract price + fee — what the end buyer pays.</div>
              {ceiling.computable && (
                <div className={`mt-1.5 rounded-md px-2 py-1 text-xs ${overBy > 0 ? "bg-amber-100 text-amber-900" : "bg-emerald-50 text-emerald-800"}`}
                  title={`${ceiling.pct}% × ARV ${fmtMoney(ceiling.arv)} − repairs ${fmtMoney(ceiling.repairs)}. Every deal that fell through sat above this line; every one that sold sat at it.`}>
                  Buyer ceiling ({ceiling.pct}% rule): <b>{fmtMoney(ceiling.noFee)}</b>
                  {asking ? (overBy > 0 ? <> — this asks <b>{fmtMoney(overBy)}</b> more</> : <> — <b>{fmtMoney(-overBy)}</b> of room</>) : null}
                  {ceiling.typed ? <> · off the ARV you typed, not an underwrite</> : null}
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className={labelCls}>Inspection ends</span>
                <input type="date" className={inputCls} value={terms.inspectionDate}
                  onChange={(e) => setTermAndSave("inspectionDate", e.target.value)} />
              </div>
              <div>
                <span className={labelCls}>Closing date</span>
                <input type="date" className={inputCls} value={terms.closingDate}
                  onChange={(e) => setTermAndSave("closingDate", e.target.value)} />
              </div>
            </div>
            {datesNote(deal) && <p className="text-[11px] leading-snug text-slate-600">{datesNote(deal)}</p>}
            <div>
              <span className={labelCls}>Notes</span>
              <textarea rows={3} className={inputCls} value={terms.notes} placeholder="Deal notes…"
                onChange={(e) => setTerms((t) => ({ ...t, notes: e.target.value }))} onBlur={commitTerms} />
            </div>
            <p className={`text-[11px] ${termsSave.phase === "error" ? "text-rose-700" : "text-slate-500"}`} aria-live="polite">
              {savedLine(termsSave) || "Saves as you go: a field when you leave it, a date when you pick it."}
            </p>
          </div>
          {/* Paperwork — generated documents, uploaded originals, stage history */}
          <div className="space-y-4">
            <DealDocuments offerId={offer.id} onUpdated={onUpdated} />

            <div>
              <span className={labelCls}>Stage history</span>
              <div className="space-y-0.5 text-xs text-slate-600">
                {(deal.stageHistory || []).map((h, idx) => (
                  <div key={idx} className="flex justify-between gap-3">
                    <span>{STAGE[h.stage]?.label || h.stage}</span>
                    <span className="text-slate-400">{shortDate(h.ts)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {offer.contractPdfUrl && (
                <a href={offer.contractPdfUrl} target="_blank" rel="noreferrer"
                  className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">
                  <FileText size={13} /> Contract PDF
                </a>
              )}
              {offer.assignmentPdfUrl && (
                <a href={offer.assignmentPdfUrl} target="_blank" rel="noreferrer"
                  className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">
                  <FileText size={13} /> Assignment PDF
                </a>
              )}
              <button type="button" onClick={() => onAssignment(offer)}
                className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50"
                title="Generate or update the assignment of contract for the committed buyer">
                <FileText size={13} /> {offer.assignmentPdfUrl ? "Update assignment" : "Generate assignment"}
              </button>
              <button type="button" onClick={() => setPostMortemOpen(true)} className={BTN}
                title={deal.stage === "fell_through" ? "Why it died: the numbers against the buyer ceiling, what every buyer and the agent said, and what to do differently" : "The scorecard against the buyer ceiling, and the threads' reading"}>
                <ClipboardCheck size={13} /> {deal.postMortem ? "Post-mortem" : "Write post-mortem"}
              </button>
            </div>
            <p className="text-[11px] text-slate-500">The investor dataroom, the buyer feedback page and what buyers said it's worth are on the Buyers tab.</p>

            <button type="button" onClick={removeThisDeal} disabled={busy}
              className="flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-red-600">
              <Trash2 size={13} /> Remove deal tracking (keeps the offer)
            </button>
          </div>
          </div>
        )}
      </div>

      {postMortemOpen && (
        <PostMortemModal offer={offer} onClose={() => setPostMortemOpen(false)} onUpdated={onUpdated} />
      )}
      {matching && (
        <MatchInvestorsModal
          offer={offer}
          existingIds={investorIds}
          onClose={() => setMatching(false)}
          onLink={(investor) => run(() => addDealInvestor(offer.id, investor))}
        />
      )}
    </div>
  );
}

const isSfr = (o) => normalizeAsset(o.asset)?.type === "sfr";
const withSends = (updated, old) =>
  (updated?.deal && !updated.deal.sends && old?.deal?.sends ? { ...updated, deal: { ...updated.deal, sends: old.deal.sends } } : updated);

/**
 * dealsBook(deals, { only, showTerminal, sfrOnly }) → { book, active, closed, fell, potentialFees, shown }
 *
 * The lane (`only`) narrows the book once, before anything is counted, so the
 * tiles on Luxury → Deals count luxury deals and the Offers page's count flip
 * deals (2026-11-23; they used to count every deal whatever the lane).
 */
export function dealsBook(deals = [], { only = null, showTerminal = false, sfrOnly = false } = {}) {
  const book = typeof only === "function" ? deals.filter(only) : deals;
  const active = book.filter((o) => !TERMINAL.has(o.deal.stage));
  const closed = book.filter((o) => o.deal.stage === "closed");
  const fell = book.filter((o) => o.deal.stage === "fell_through");
  const potentialFees = active.reduce((s, o) => s + (Number(o.deal.assignmentFee) || 0), 0);
  const shown = (showTerminal ? book : active).filter((o) => !sfrOnly || isSfr(o));
  return { book, active, closed, fell, potentialFees, shown };
}

// `only`: a predicate that narrows the deals to one lane (the Luxury page).
// `focus`: { id, fresh, warnings } — open this deal on mount; `fresh` (promote
// just made it) opens it to confirm its terms. The standalone page reads the
// same from ?deal_id= and ?confirm=1.
// `needs`: GHL's Needs Matt list (OfferApp; needs-view.js): a deal it names
// carries the reason, `onNeedsCount` hears how many, and `focusNeeds` asks
// once for just those deals (the Deals pill's "Needs you").
export default function DealsView({ settings, onEdit, only = null, focus = null, onFocused = null, needs = [], onNeedsCount = null, focusNeeds = false, onNeedsFocused = null }) {
  const [deals, setDeals] = useState(null);
  const [needsOnly, setNeedsOnly] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState(() => {
    if (focus?.id) return focus.id;
    try { return new URLSearchParams(window.location.search).get("deal_id") || null; } catch { return null; }
  });
  const [confirmNew, setConfirmNew] = useState(() => {
    if (focus?.id) return focus.fresh ? { id: focus.id, warnings: focus.warnings || [] } : null;
    try {
      const q = new URLSearchParams(window.location.search);
      return q.get("confirm") === "1" && q.get("deal_id") ? { id: q.get("deal_id"), warnings: [] } : null;
    } catch { return null; }
  });
  // Used once: coming back to Deals later opens the list.
  useEffect(() => { if (focus) onFocused?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [showTerminal, setShowTerminal] = useState(false);
  // Single family only (Matt, 2026-10-01: focus on SFR). Off by default so a
  // deal of another kind already under contract never drops out of sight.
  const [sfrOnly, setSfrOnly] = useState(false);
  const [assigning, setAssigning] = useState(null);
  const [dataroom, setDataroom] = useState(null); // offer whose investor dataroom is open
  const [enriching, setEnriching] = useState(null); // { contactId, name } investor in EnrichModal

  useEffect(() => {
    listDeals().then(setDeals).catch((e) => setError(e.message));
  }, []);
  // Buyers' replies the bot is holding (2026-12-05): one read of the buyers'
  // open answers on their own, not the outbox's capped list, put on the deals
  // they're about (needs-view.js heldBuyerDrafts). A failed read shows
  // nothing extra; Send reads it again.
  const [openDrafts, setOpenDrafts] = useState(null);
  const loadDrafts = () => getReplyDrafts(HELD_BUYER_READ).then(setOpenDrafts).catch(() => {});
  useEffect(() => { loadDrafts(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!focusNeeds) return;
    setNeedsOnly(true);
    onNeedsFocused?.();
  }, [focusNeeds]);   // eslint-disable-line react-hooks/exhaustive-deps
  const needDeals = deals ? needsCounts(attachNeeds(typeof only === "function" ? deals.filter(only) : deals, needs)).deals : null;
  useEffect(() => { if (needDeals != null) onNeedsCount?.(needDeals); }, [needDeals]);   // eslint-disable-line react-hooks/exhaustive-deps

  // A route answers with the offer as stored; the list's own count of buyers
  // reached (deal.sends) rides along until the next load.
  const patchDeal = (updated) => {
    setDeals((list) => (list || []).map((o) => (o.id === updated.id ? withSends(updated, o) : o)));
    setAssigning((o) => (o && o.id === updated.id ? updated : o));
  };
  const dropDeal = (id) => {
    setDeals((list) => (list || []).filter((o) => o.id !== id));
    setSelectedId(null);
  };

  // The deals list is served without the fat calc/snapshot blobs — fetch the
  // full offer before handing it to the editor (rehab scope, comps, form state).
  const openOffer = (o) => {
    getOffer(o.id)
      .then((full) => onEdit?.(full || o))
      .catch(() => onEdit?.(o));
  };

  if (error) return <ErrorBar>{error}</ErrorBar>;
  if (!deals) return <SkeletonRows cols={8} rows={5} />;

  const { book, active, closed, fell, potentialFees, shown: inLane } = dealsBook(deals, { only, showTerminal, sfrOnly });
  const heldBuyers = heldBuyerDrafts(deals, openDrafts?.drafts || []);
  // The header's Deals chip counts buyers' held replies too (2026-12-10), so
  // its filter keeps those deals.
  const marked = attachNeeds(inLane, needs);
  const waitingOnYou = marked.filter((o) => o.needsMatt || heldBuyers.has(o.id));
  const shown = needsOnly ? waitingOnYou : marked;
  const selected = selectedId ? deals.find((o) => o.id === selectedId) : null;
  const serverOffsetMs = openDrafts?.now ? Date.now() - Date.parse(openDrafts.now) : 0;

  const dates = marked.filter(o=>!TERMINAL.has(o.deal.stage)).flatMap(o=>{
    const closing = dateInfo(o.deal.closingDate);
    const inspection = dateInfo(o.deal.inspectionDate);
    return [
      {o, label:closing ? "Closing" : "Set closing date", event:closing},
      ...(inspection && inspection.days>=0 ? [{o,label:"Inspection",event:inspection}] : []),
    ];
  }).sort((a,b)=>(a.event?.days ?? 0)-(b.event?.days ?? 0));
  const kpis = [
    { label: "Active deals", value: active.length },
    { label: "Potential assignment fees", value: potentialFees ? fmtMoney(potentialFees) : "—" },
    { label: "Closed", value: closed.length },
    { label: "Fell through", value: fell.length, hint: "Each one has a post-mortem — open the deal" },
  ];

  return (
    <>
      <MachineTrouble />
      <div className="mb-3">
        <KpiRow items={kpis} cols="sm:grid-cols-4" />
      </div>

      {deals.length === 0 ? (
        <EmptyState>
          No deals yet — when an agent accepts, set that offer's status to
          <span className="mx-1 font-semibold text-slate-500">Accepted</span> on the Offers tab.
        </EmptyState>
      ) : (
        <>
          {dates.length>0 && <section aria-label="Deal deadlines" className="sf-deadlines">
            {dates.map(({o,label,event})=><button key={o.id+label} className="sf-deadline" type="button" onClick={()=>setSelectedId(o.id)}>
              <span><small>{label} {event && "· "+event.label+" · "+closingSub(event.days)}</small>{o.address || "Open deal"}</span>
            </button>)}
          </section>}
          <div className="mb-3 flex flex-wrap items-center gap-2">
          {(needsOnly || waitingOnYou.length > 0) && (
            <button type="button" onClick={() => setNeedsOnly((v) => !v)} aria-pressed={needsOnly}
              className="mr-4 mt-2 text-xs font-medium text-rose-700 underline decoration-rose-300 underline-offset-2 hover:text-rose-900">
              {needsOnly ? "Show every deal" : `Only the ones waiting on you: Needs Matt or a buyer's held reply (${waitingOnYou.length})`}
            </button>
          )}
          {(closed.length > 0 || fell.length > 0) && (
            <button type="button" onClick={() => setShowTerminal((v) => !v)}
              className="mt-2 text-xs font-medium text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-900">
              {showTerminal ? "Hide" : "Show"} closed & fell-through ({closed.length + fell.length})
            </button>
          )}
          {book.some((o) => !isSfr(o)) && (
            <button type="button" onClick={() => setSfrOnly((v) => !v)} aria-pressed={sfrOnly}
              className="ml-4 mt-2 text-xs font-medium text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-900">
              {sfrOnly ? "Show every kind of house" : `Single family only (${(showTerminal ? book : active).filter(isSfr).length})`}
            </button>
          )}
          </div>
          <TableCard>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2.5">Property</th>
                  <th className="px-4 py-2.5">Agent</th>
                  <th className="px-4 py-2.5">Stage</th>
                  <th className="px-4 py-2.5">Buyers</th>
                  <th className="px-4 py-2.5" title="Contract price → what the buyer pays · our fee">Contract → buyer · fee</th>
                  <th className="px-4 py-2.5">Inspection</th>
                  <th className="px-4 py-2.5">Closing</th>
                  <th className="px-4 py-2.5">Next</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {shown.map((o) => {
                  const d = o.deal;
                  const inspection = dateInfo(d.inspectionDate);
                  const cl = TERMINAL.has(d.stage) ? null : resolveChecklist(d);
                  const clDone = cl ? cl.items.filter((i) => i.done).length : 0;
                  return (
                    <tr key={o.id} {...rowActivation(() => setSelectedId(o.id))}
                      aria-label={`${o.address || "Deal"} — ${STAGE[d.stage]?.label || d.stage}`}
                      className="group cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50">
                      <td className="max-w-[24rem] truncate px-4 py-2.5 font-medium" title={o.address || undefined}>
                        {o.address || "—"}
                        <KindBadge asset={o.asset} />
                        {o.needsMatt && <span className="ml-1.5 align-middle"><NeedsPill need={o.needsMatt} /></span>}
                        {heldBuyers.has(o.id) && <span className="ml-1.5 align-middle"><HeldBuyerPill drafts={heldBuyers.get(o.id)} /></span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        {o.contactId ? (
                          <ContactLink contactId={o.contactId} name={o.contactName || o.contactId} party="agent" stopPropagation>
                            {o.contactName || o.contactId}
                          </ContactLink>
                        ) : (o.contactName || "—")}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5"><StagePill stage={d.stage} /></td>
                      <td className="min-w-[14rem] max-w-[22rem] px-4 py-2.5"><DispoCell deal={d} /></td>
                      <td className="whitespace-nowrap px-4 py-2.5"><MoneyCell deal={d} /></td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        {inspection ? (
                          <span className={inspection.days < 0 ? "text-slate-400" : ""}>
                            {inspection.label}
                            <span className="ml-1 text-xs text-slate-400">{TERMINAL.has(d.stage) ? "" : inspectionSub(inspection.days)}</span>
                          </span>
                        ) : <span className="text-slate-400">—</span>}
                        {!TERMINAL.has(d.stage) && <div><InspectionCallStrip deal={d} compact /></div>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5"><ClosingCell deal={d} /></td>
                      <td className="max-w-[18rem] px-4 py-2.5">
                        {/* The closing checklist's next thing to chase (shared/deal-checklist.js). */}
                        {cl?.next ? (
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="truncate" title={cl.next.label}>{cl.next.label}</span>
                            {dueWords(cl.next) && (
                              <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-medium ${cl.next.state === "overdue" ? "bg-rose-100 text-rose-800" : cl.next.state === "due_soon" ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"}`}>{dueWords(cl.next)}</span>
                            )}
                            <span className="shrink-0 text-xs tabular-nums text-slate-400">{clDone}/{cl.items.length}</span>
                          </span>
                        ) : <span className="text-slate-400">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                        {/* Revealed on hover, but never hidden from the keyboard:
                            focus-within brings it back for tab users. */}
                        <button type="button" onClick={() => setSelectedId(o.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 opacity-0 hover:bg-slate-50 focus:opacity-100 group-hover:opacity-100">
                          <Pencil size={13} aria-hidden="true" /> Manage
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableCard>
        </>
      )}

      {selected && (
        <DealModal key={selected.id} offer={selected} settings={settings}
          confirmNew={confirmNew?.id === selected.id ? confirmNew : null}
          onClose={() => { setSelectedId(null); setConfirmNew(null); }}
          onUpdated={patchDeal}
          onRemoved={dropDeal}
          onAssignment={(o) => setAssigning(o)}
          onDataroom={(o) => setDataroom(o)}
          onEdit={openOffer}
          onEnrich={(inv) => setEnriching(inv)}
          heldDrafts={heldBuyers.get(selected.id) || []}
          sendsEnabled={Boolean(openDrafts?.sendsEnabled)}
          serverOffsetMs={serverOffsetMs}
          onDraftDone={loadDrafts} />
      )}
      {dataroom && (
        <DataroomModal offer={dataroom}
          deals={(deals || []).filter((d) => !TERMINAL.has(d.deal?.stage))}
          onSwitch={(d) => { setDataroom(d); setSelectedId(d.id); }}
          onBackToDeals={() => { setDataroom(null); setSelectedId(null); }}
          onClose={() => setDataroom(null)} />
      )}
      {enriching && (
        <EnrichModal contactId={enriching.contactId} contactName={enriching.name}
          defaultType="investor" onClose={() => setEnriching(null)} />
      )}
      {assigning && (
        <AssignmentModal offer={assigning} settings={settings}
          onClose={() => setAssigning(null)}
          onGenerated={patchDeal} />
      )}
    </>
  );
}
