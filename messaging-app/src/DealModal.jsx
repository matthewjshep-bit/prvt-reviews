// DealModal.jsx — one deal, opened from the Deals list. Its stage and what to
// do next on top, then two tabs: Buyers (who it's going to) and Closing (the
// numbers, the to-do list, people and paper). Stage and buyer changes save at
// once; a field saves when you leave it. Out of DealsView.jsx (2026-12-16).

import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Ban, ClipboardCheck, Loader2, MoreHorizontal, Pencil, Play, Undo2, X } from "lucide-react";
import { fmtMoney } from "@shared/offer-calc.js";
import { parseMoney } from "@shared/money.js";
import { dealIsOver, dealOutreachStopped } from "@shared/offer-status.js";
import { summarizeFeedback } from "@shared/conversation-ai.js";
import { FELL_THROUGH_CODES, FELL_THROUGH_LABEL, buyerCeiling, codeFromPassReasons } from "@shared/post-mortem.js";
import { assetLabel, normalizeAsset, isLuxuryLot } from "@shared/asset-type.js";
import { inspectionDecision, resolveChecklist } from "@shared/deal-checklist.js";
import { resolveParties } from "@shared/deal-parties.js";
import { accessFor } from "@shared/deal-access.js";
import { inspectionCall } from "@shared/deal-pulse.js";
import { dealNextStep } from "@shared/needs-where.js";
import { dealFeedbackUrl, getReplyDrafts, removeDeal, setDealOutreachStopped, updateDeal, updateDealChecklist, zillowUrl } from "./api.js";
import { termsFrom, termsChanges, settleTerms, revertTerms, savedLine } from "./deal-autosave.js";
import { DEAL_OVER, datesNote, feeMonthMove, noSalePrice, outcomeLine, promoteTexts, promoteWarnings, resumedLine, saleForm, shortDate, stageAt } from "./deal-words.js";
import ContactLink from "./ContactLink.jsx";
import DealAccess from "./DealAccess.jsx";
import DealBuyers, { sortInvestors } from "./DealBuyers.jsx";
import DealDocuments from "./DealDocuments.jsx";
import DealKind from "./DealKind.jsx";
import DealParties from "./DealParties.jsx";
import DealTimeline from "./DealTimeline.jsx";
import PostMortemModal from "./PostMortemView.jsx";
import { BTN, BTN_ICON, BTN_PRIMARY, DEAL_STAGES, Menu, STAGE } from "./ui.jsx";

const TABS = [
  { key: "buyers", label: "Buyers" },
  { key: "closing", label: "Closing" },
];
// Links and bookmarks from when there were three tabs.
const OLD_TABS = { overview: "closing", paper: "closing" };
const QUERY_KEYS = ["tab", "postmortem", "deal_id", "confirm"];
const queryOf = (k) => { try { return new URLSearchParams(window.location.search).get(k) || ""; } catch { return ""; } };

const inputCls = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none";
const checkCls = "w-full rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none";
const labelCls = "mb-1 block text-xs font-semibold text-slate-600";
const LINK = "font-semibold text-blue-700 underline decoration-blue-200 underline-offset-2 hover:text-blue-900";
const num = (v) => parseMoney(v) || 0;

/* ---------- the inspection box ---------- */

/**
 * The decision before (and after) the inspection ends: the date, what buyers
 * have said, and the three answers as buttons. An extension's new date is
 * typed right here. Nothing here sends anything.
 */
export function InspectionBox({ deal, onFeedback, onExtend, onFellThrough, onGo, busy = false, now = Date.now() }) {
  const [extending, setExtending] = useState(false);
  const [date, setDate] = useState("");
  const c = inspectionCall(deal, { now });
  if (!c) return null;
  const tone = c.tone === "soon" ? "border-amber-300 bg-amber-50 text-amber-950" : "border-rose-300 bg-rose-50 text-rose-950";
  return (
    <section aria-label="Inspection decision" className={`mb-4 rounded-lg border px-3 py-2.5 ${tone}`}>
      <div className="text-sm font-semibold">{c.headline}</div>
      <p className="mt-1 text-xs">{c.lines.join(" ")}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {onExtend && !extending && <button type="button" className={BTN} disabled={busy} onClick={() => setExtending(true)}>We got an extension</button>}
        {onExtend && extending && (
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (date > c.dueYmd) { setExtending(false); onExtend(date); } }}>
            <label className="text-xs font-semibold" htmlFor="extend-to">New inspection end</label>
            <input id="extend-to" type="date" autoFocus min={c.dueYmd} value={date} onChange={(e) => setDate(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900" />
            <button type="submit" className={BTN} disabled={busy || !(date > c.dueYmd)}>Save the new date</button>
            <button type="button" className="text-xs underline" onClick={() => setExtending(false)}>Cancel</button>
          </form>
        )}
        {onGo && <button type="button" className={BTN} disabled={busy} onClick={onGo} title="Ticks the inspection off the to-do list">Going ahead</button>}
        {onFellThrough && <button type="button" className={BTN} disabled={busy} onClick={onFellThrough}>It fell through</button>}
        {onFeedback && <a className="text-xs font-semibold underline underline-offset-2" href={onFeedback} target="_blank" rel="noreferrer" title="Every buyer's words on one page: the case for a lower price">What buyers said</a>}
      </div>
    </section>
  );
}

/* ---------- checking a new deal ---------- */

const LOOK_EVERY_MS = 3000;
const LOOK_FOR_MS = 90000;

/**
 * What the buyers' texts about this house are doing, read off the open drafts:
 * looked for until they show or a minute and a half has gone, since the pick
 * runs after the deal is saved.
 */
function usePromoteTexts({ offer, on, stopped }) {
  const [drafts, setDrafts] = useState(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!on || stopped) return undefined;
    let live = true, timer = null, seen = -1;
    const until = Date.now() + LOOK_FOR_MS;
    const look = async () => {
      const r = await getReplyDrafts({ party: "investor" }).catch(() => null);
      if (!live) return;
      const mine = (r?.drafts || []).filter((d) => d?.outbound?.offerId === offer.id);
      if (r) setDrafts(mine);
      // Two looks with the same count and it's the whole list.
      if ((mine.length && mine.length === seen) || Date.now() > until) { setDone(true); return; }
      seen = mine.length;
      timer = setTimeout(look, LOOK_EVERY_MS);
    };
    look();
    return () => { live = false; clearTimeout(timer); };
  }, [offer.id, on, stopped]);
  return promoteTexts({ offerId: offer.id, drafts, on, stopped, done, luxury: isLuxuryLot(offer) });
}

/**
 * The deal promote just made, to check before buyers are texted (2026-11-23).
 * It sits on the price and date fields it's about, which are marked amber. It
 * says what the buyer texts are really doing, with one button to hold them.
 */
export function ConfirmDealCard({ offer, settings, warnings = [], onDone, onHold, busy = false }) {
  const deal = offer.deal || {};
  const on = settings?.dispoAutopilot?.autoBlastOnPromote === true;
  const stopped = Boolean(dealOutreachStopped(deal));
  const texts = usePromoteTexts({ offer, on, stopped });
  const lines = promoteWarnings(warnings.length ? warnings : (offer.warnings || []).filter((w) => /^(buyer ceiling|before signing|pre-sell buyers)/i.test(String(w))));
  return (
    <section aria-label="Check the new deal" className="mb-5 rounded-xl border border-blue-200 bg-blue-50/60 p-3 sm:p-4">
      <h3 className="text-sm font-semibold text-slate-900">{on && !stopped ? "Check these before buyers are texted" : "Check the new deal"}</h3>
      <p className="text-xs text-slate-700">The price, our fee and the dates below go into every buyer's text. The amber ones are guesses: check them against the signed paper.</p>
      {texts && <p role="status" className="mt-2 text-sm font-medium text-slate-900">{texts.text}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={BTN_PRIMARY} onClick={onDone}>Looks right</button>
        {on && !stopped && texts?.going && <button type="button" className={BTN} disabled={busy} onClick={onHold} title="No deal texts go out about this house until you resume them"><Ban size={13} /> Hold the texts</button>}
      </div>
      {lines.length > 0 && (
        <div className="mt-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {lines.map((w) => (w.items ? (
            <details key={w.text}>
              <summary className="font-semibold">{w.text}</summary>
              <ul className="mt-1 list-outside list-disc space-y-0.5 pl-4">{w.items.map((i) => <li key={i}>{i}</li>)}</ul>
            </details>
          ) : <p key={w.text}>{w.text}</p>))}
        </div>
      )}
    </section>
  );
}

/* ---------- the recorded sale ---------- */

/** The sale: who bought it, what they paid, our fee and the day (deal-words.js saleForm). */
function SaleForm({ deal, form, setForm, busy, onSave, onSkip, onCancel }) {
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const assigned = (form.stage || deal.stage) === "assigned";
  const move = feeMonthMove(deal, form.closedAt);
  const box = "w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none";
  return (
    <section aria-label="The sale" className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <h3 className="mb-2 text-sm font-semibold text-slate-900">Who bought it, and for how much?</h3>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block">
          <span className={labelCls}>Buyer</span>
          <select className={box} value={form.buyerContactId}
            onChange={(e) => set({ buyerContactId: e.target.value, buyerName: (deal.investors || []).find((i) => i.contactId === e.target.value)?.name || "" })}>
            <option value="">{form.buyerName && !form.buyerContactId ? form.buyerName : "Pick the buyer"}</option>
            {sortInvestors(deal.investors).map((i) => <option key={i.contactId} value={i.contactId}>{i.name}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={labelCls}>Buyer paid</span>
          <input className={box} value={form.price} placeholder="$" inputMode="decimal" onChange={(e) => set({ price: e.target.value })} />
        </label>
        <label className="block">
          <span className={labelCls}>Our fee</span>
          <input className={box} value={form.fee} placeholder="$" inputMode="decimal" onChange={(e) => set({ fee: e.target.value })} />
        </label>
        <label className="block">
          <span className={labelCls}>{assigned ? "Assigned on" : "Closed on"}</span>
          <input type="date" className={box} value={form.closedAt} onChange={(e) => set({ closedAt: e.target.value })} />
        </label>
      </div>
      <p className="mt-1.5 text-xs text-slate-600">
        {form.from === "assignment" && <span className="font-medium text-amber-800">Price and fee are from the assignment: check them against the signed paper. </span>}
        {form.from === "agreed" && "The price is the one they agreed by text. "}
        Leave our fee blank to use the difference{deal.contractPrice ? ` over our ${fmtMoney(deal.contractPrice)} contract` : ""}.
      </p>
      {move && <p className="mt-1 text-xs font-medium text-amber-800">{move}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={BTN_PRIMARY} disabled={busy || (!form.buyerContactId && !form.price && !form.fee)} onClick={onSave}>
          {form.stage ? `Save and mark ${STAGE[form.stage]?.label?.toLowerCase() || form.stage}` : "Save"}
        </button>
        {form.stage && <button type="button" className={BTN} disabled={busy} onClick={onSkip} title="Moves the deal and leaves the sale as it is">Skip for now</button>}
        <button type="button" className={BTN} onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}

/* ---------- the deal ---------- */

/**
 * `heldDrafts`: buyers' replies held for you on this deal (needs-where.js
 * heldBuyerDrafts), each answered from the Buyers tab with the draft's own
 * Send; `sendsEnabled`, `serverOffsetMs` and `onDraftDone` come with that
 * read. `step` is the list's next step for it, `openAt` where the list wants
 * it opened: { tab, sale, postMortem }.
 */
export default function DealModal({ offer, settings, onClose, onUpdated, onRemoved, onAssignment, onDataroom, onEdit, onEnrich, confirmNew = null,
  step = null, openAt = null, heldDrafts = [], sendsEnabled = false, serverOffsetMs = 0, onDraftDone = null }) {
  const deal = offer.deal;
  // Closed or fell through. An assigned deal still has a closing to get to,
  // but no buyer is texted about it (dealIsOver).
  const over = DEAL_OVER.has(deal.stage);
  const selling = !dealIsOver(deal);
  // Yours, stored: Stop texts in the header (shared/offer-status.js).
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
  const [confirming, setConfirming] = useState(Boolean(confirmNew));
  // What a new deal is missing is asked first, only when nobody has said, and
  // picked once on open: a picker that vanished as you used it would be worse.
  const [ask] = useState(() => {
    const a = accessFor(deal);
    return { kind: Boolean(confirmNew) && !normalizeAsset(offer.asset), access: Boolean(confirmNew) && !a.occupancy && !a.method };
  });
  const pickDoc = useRef(null);
  const [tab, setTab] = useState(() => {
    // A deal promote just made opens on its numbers, to be checked.
    if (confirmNew) return "closing";
    if (openAt?.tab) return openAt.tab;
    // While it's being shopped it opens on its buyers; once a buyer is found,
    // on the closing, unless a buyer's reply is held for you (2026-12-05).
    // A ?tab= link still wins.
    const asked = queryOf("tab");
    const t = OLD_TABS[asked] || asked;
    if (TABS.some((x) => x.key === t)) return t;
    return deal.stage === "under_contract" || heldDrafts.length ? "buyers" : "closing";
  });
  const pickTab = (t) => {
    setTab(t);
    try { const u = new URL(window.location.href); u.searchParams.set("tab", t); window.history.replaceState(null, "", u); } catch { /* the tab still switches */ }
  };
  const checklist = resolveChecklist(deal);
  const parties = resolveParties(offer, settings || {});
  // The fell-through form: a coded reason (the post-mortem counts it) and a
  // line in your own words. A stage change to fell_through goes through here
  // and nowhere else.
  const [fellForm, setFellForm] = useState(null); // null | { code, reason }
  // Who bought it and for how much, asked when the deal is assigned and again
  // when it closes. `stage` is the move it rides on; null when editing.
  const [sale, setSale] = useState(() => (openAt?.sale ? saleForm(deal, offer) : null));
  const [postMortemOpen, setPostMortemOpen] = useState(() => Boolean(openAt?.postMortem) || queryOf("postmortem") === "1");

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
      setSale(null);
      setFellForm({ code: deal.fellThroughCode || suggested, reason: deal.fellThroughReason || "" });
      return;
    }
    const unsigned = checklist.items.some((i) => i.id === "assignment_signed" && !i.done);
    if (stage === "assigned" && deal.stage !== "closed" && unsigned
      && !window.confirm("The assignment isn't marked signed. Move it to Assigned anyway?")) return;
    // Nothing recorded yet, or the deal is closing on a later day than it was
    // assigned (DEAL-14, 2026-12-16): ask. The fee lesson and Reports only
    // count what somebody recorded.
    if (stage === "closed" || (stage === "assigned" && !deal.outcome)) {
      setFellForm(null);
      setSale(saleForm(deal, offer, { stage }));
      return;
    }
    run(() => updateDeal(offer.id, { stage }));
  };
  // The form stays open on a save that fails, with what was typed.
  const saveSale = async ({ skip = false } = {}) => {
    const body = sale.stage ? { stage: sale.stage } : {};
    if (!skip) body.outcome = { buyerContactId: sale.buyerContactId, buyerName: sale.buyerName, price: sale.price, fee: sale.fee, closedAt: sale.closedAt };
    const r = await run(() => updateDeal(offer.id, body));
    if (r?.offer) setSale(null);
  };
  const saveFellThrough = async () => {
    const r = await run(() => updateDeal(offer.id, { stage: "fell_through", fellThroughCode: fellForm.code, fellThroughReason: fellForm.reason }));
    if (r?.offer) setFellForm(null);
  };

  // What a flipper's rule says the house is worth to them, against what the
  // terms below ask. A readout, not a clamp — the number is still yours.
  const ceiling = buyerCeiling({ offer, settings: settings || {}, fee: num(terms.assignmentFee) });
  const asking = num(terms.contractPrice) + num(terms.assignmentFee);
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
    if (clearing.length && !window.confirm(`Clear the ${clearing.map((k) => (k === "contractPrice" ? "contract price" : "fee")).join(" and ")}? Buyers are priced off ${clearing.length > 1 ? "them" : "it"}.`)) {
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
  // A date commits on change: the form state lands first, then the save reads it.
  const setTermAndSave = (k, v) => {
    termsRef.current = { ...termsRef.current, [k]: v };
    setTerms((t) => ({ ...t, [k]: v }));
    return commitTerms();
  };
  // The inspection's date on the to-do list follows the deal's, unless
  // somebody typed one on the list: that one has to let go, or the box would
  // go on asking about the old day.
  const extend = async (date) => {
    await setTermAndSave("inspectionDate", date);
    if (checklist.items.find((i) => i.id === "inspection")?.due) run(() => updateDealChecklist(offer.id, { id: "inspection", due: "" }));
  };
  // Closing saves what's still being typed; the modal goes at once. The link
  // that opened this deal goes with it, so a reload shows the list and the
  // next deal opens on its own tab.
  const close = () => {
    commitTerms();
    try {
      const u = new URL(window.location.href);
      if (QUERY_KEYS.some((k) => u.searchParams.has(k))) { QUERY_KEYS.forEach((k) => u.searchParams.delete(k)); window.history.replaceState(null, "", u); }
    } catch { /* fine */ }
    onClose();
  };

  // Stop or resume the deal texts. Stopping pulls back what was already
  // queued, and resuming puts it back; the banner says how much either way.
  async function toggleTexts() {
    if (stopped && !window.confirm("Resume texts about this house? The deal texts that were pulled back go out to those buyers again.")) return;
    const r = await run(() => setDealOutreachStopped(offer.id, !stopped));
    if (!r?.ok) return;
    const n = r.pulled?.dismissed || 0;
    setPulledNote(n ? `${n} queued deal text${n === 1 ? "" : "s"} pulled back.` : "");
    setResumedNote(resumedLine(r.resumed));
  }

  const removeThisDeal = async () => {
    if (!window.confirm("Undo \"under contract\" on this house? The offer is kept, and deal texts still waiting to go to buyers are pulled back.")) return;
    const r = await run(() => removeDeal(offer.id));
    if (r?.ok) onRemoved(offer.id);
  };

  const next = over ? null : step || dealNextStep(offer, { held: heldDrafts });
  // The inspection box below says its own step, with its own buttons.
  const showNext = next && !confirming && next.tone !== "wait" && !(next.key === "inspection" && inspectionDecision(deal));
  const doNext = () => {
    if (next.key === "sale_price") setSale(saleForm(deal, offer));
    else pickTab(next.tab);
  };

  const canAssign = ["buyer_found", "assigned", "closed"].includes(deal.stage);
  const made = [
    offer.contractPdfUrl && { label: "Contract", href: offer.contractPdfUrl },
    offer.assignmentPdfUrl && { label: "Assignment", href: offer.assignmentPdfUrl },
  ].filter(Boolean);
  const actions = {
    open_escrow: { label: "Attach the signed contract", onClick: () => pickDoc.current?.("Purchase & sale") },
    ...(canAssign ? { assignment_signed: offer.assignmentPdfUrl ? { label: "Open PDF", href: offer.assignmentPdfUrl } : { label: "Make the assignment", onClick: () => onAssignment(offer) } } : {}),
  };
  const kind = normalizeAsset(offer.asset);
  // Amber while checking a new deal: what promote guessed or left empty.
  const guess = (k) => confirming && (!terms[k] || (k === "assignmentFee" ? deal.assignmentFeeSource === "setting"
    : k === "inspectionDate" ? ["terms", "default"].includes(deal.datesFrom?.inspection) : k === "closingDate" ? ["terms", "default"].includes(deal.datesFrom?.closing) : false));
  const cls = (k) => (guess(k) ? checkCls : inputCls);

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/40 p-2 sm:p-8" onClick={close}>
      <div role="dialog" aria-modal="true" aria-label={offer.address || "Deal"} className="w-full max-w-6xl rounded-2xl bg-white p-4 shadow-xl sm:p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="text-lg font-bold leading-snug">
              {offer.address || "Deal"}
              {offer.address && (
                <a href={zillowUrl(offer.address)} target="_blank" rel="noreferrer"
                  className="ml-2 whitespace-nowrap align-middle text-xs font-medium text-blue-700 underline hover:text-blue-900">
                  Zillow ↗
                </a>
              )}
            </h2>
            <div className="text-sm text-slate-600">
              Agent:{" "}
              {offer.contactId ? (
                <ContactLink contactId={offer.contactId} name={offer.contactName || offer.contactId} party="agent" className="text-slate-700" />
              ) : (
                offer.contactName || "—"
              )}
              {isLuxuryLot(offer) ? <>{" · "}<span className="font-semibold text-slate-700">Luxury lot</span></>
                : kind && kind.type !== "sfr" && <>{" · "}<span className="font-semibold text-slate-700">{assetLabel(offer.asset)}</span></>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {busy && <Loader2 size={16} className="animate-spin text-slate-500" aria-label="Saving" />}
            {selling && (
              <button type="button" disabled={busy} onClick={toggleTexts}
                className={`${BTN} text-sm`}
                title={stopped ? "The deal texts Stop pulled back go out again" : "No new deal texts go to buyers about this house until you resume. Buyers who write in are still answered"}>
                {stopped ? <><Play size={14} /> Resume texts</> : <><Ban size={14} /> Stop texts</>}
              </button>
            )}
            <button type="button" onClick={() => onEdit?.(offer)} className={`${BTN} text-sm`}
              title="Open this offer in the editor: rehab, comps, the letter">
              <Pencil size={14} /> Open offer
            </button>
            <Menu label="More for this deal" trigger={<span className={BTN_ICON}><MoreHorizontal size={17} /></span>}
              items={[{ label: "Undo: not under contract", icon: <Undo2 size={13} />, danger: true, disabled: busy, title: "Takes the deal off this offer. The offer is kept", onSelect: removeThisDeal }]} />
            <button type="button" onClick={close} aria-label="Close" className="rounded p-1.5 text-slate-500 hover:bg-slate-100">
              <X size={18} />
            </button>
          </div>
        </div>

        {error && <div role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
        {stopped && selling && (
          <p role="status" className="mb-4 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-900"
            title="No new deal texts go out on this house: nothing to buyers who never answered, and nobody new hears about it. Buyers already talking about it are still answered: access, walkthrough times, the page they ask for, their follow-up and walkthrough reminder.">
            <span className="font-semibold">Texts stopped {shortDate(stopped.at)}.</span>{" "}
            Buyers already talking still get answers.{pulledNote && ` ${pulledNote}`} Resume sends the deal texts it pulled back.
          </p>
        )}
        {!stopped && resumedNote && (
          <p role="status" className="mb-4 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">{resumedNote}</p>
        )}
        <InspectionBox deal={deal} busy={busy}
          onFeedback={dealFeedbackUrl(offer.id)}
          onExtend={extend}
          onFellThrough={() => setStage("fell_through")}
          onGo={() => run(() => updateDealChecklist(offer.id, { id: "inspection", done: true }))} />
        {showNext && (
          <div className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${next.tone === "late" ? "border-rose-200 bg-rose-50 text-rose-900" : next.tone === "you" ? "border-amber-200 bg-amber-50 text-amber-950" : "border-slate-200 bg-slate-50 text-slate-900"}`}>
            <span><span className="font-semibold">Next:</span> {next.key === "agent" && next.title ? `Answer the agent: ${next.title}` : next.text}</span>
            {next.key === "agent" && offer.contactId
              ? <ContactLink contactId={offer.contactId} party="agent" className="text-xs font-semibold">Open their texts</ContactLink>
              : (next.tab !== tab || next.key === "sale_price") && <button type="button" className={BTN} onClick={doNext}>{next.key === "sale_price" ? "Add it" : `Go to ${TABS.find((t) => t.key === next.tab)?.label}`} <ArrowRight size={13} /></button>}
          </div>
        )}

        {/* The stage: the one control for it, with the day the deal got there. */}
        <div className="mb-4">
          <div role="group" aria-label="Stage" className="flex flex-wrap gap-x-2 gap-y-2">
            {DEAL_STAGES.map((s) => {
              const at = stageAt(deal, s.key);
              const here = deal.stage === s.key;
              return (
                <div key={s.key} className="text-center">
                  <button type="button" disabled={busy} aria-pressed={here} onClick={() => setStage(s.key)}
                    title={here ? "Where it is now" : `Move it to ${s.label}`}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${here ? `${s.cls} ring-2 ring-blue-600/25` : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
                    {s.label}
                  </button>
                  <div className="mt-0.5 h-4 text-xs tabular-nums text-slate-500">{shortDate(at)}</div>
                </div>
              );
            })}
          </div>
          {fellForm && (
            <section aria-label="Why it fell through" className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <h3 className="mb-2 text-sm font-semibold text-slate-900">Why did it fall through?</h3>
              <div className="flex flex-wrap items-end gap-2">
                <label className="block">
                  <span className={labelCls}>Reason</span>
                  <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" value={fellForm.code}
                    onChange={(e) => setFellForm((f) => ({ ...f, code: e.target.value }))}>
                    {FELL_THROUGH_CODES.map((c) => <option key={c} value={c}>{FELL_THROUGH_LABEL[c]}</option>)}
                  </select>
                </label>
                <label className="block min-w-[14rem] flex-1">
                  <span className={labelCls}>In a line (optional)</span>
                  <input className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm"
                    value={fellForm.reason} onChange={(e) => setFellForm((f) => ({ ...f, reason: e.target.value }))} />
                </label>
                <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={saveFellThrough}>{deal.stage === "fell_through" ? "Save" : "Mark fell through"}</button>
                <button type="button" className={BTN} onClick={() => setFellForm(null)}>Cancel</button>
              </div>
            </section>
          )}
          {deal.stage === "fell_through" && !fellForm && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
              {deal.fellThroughCode && <span className="rounded-full bg-slate-200 px-2 py-0.5 font-semibold text-slate-700">{FELL_THROUGH_LABEL[deal.fellThroughCode] || deal.fellThroughCode}</span>}
              {deal.fellThroughReason && <span>“{deal.fellThroughReason}”</span>}
              <button type="button" className={LINK} onClick={() => setFellForm({ code: deal.fellThroughCode || "other", reason: deal.fellThroughReason || "" })}>{deal.fellThroughCode || deal.fellThroughReason ? "Edit" : "Say why"}</button>
            </div>
          )}
          {sale && <SaleForm deal={deal} form={sale} setForm={setSale} busy={busy} onSave={() => saveSale()} onSkip={() => saveSale({ skip: true })} onCancel={() => setSale(null)} />}
          {!sale && (deal.outcome || noSalePrice(deal)) && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-700">
              {deal.outcome && <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-900">{outcomeLine(deal)}</span>}
              <button type="button" className={LINK} onClick={() => setSale(saleForm(deal, offer))}>{noSalePrice(deal) ? "Add what the buyer paid" : "Edit"}</button>
            </div>
          )}
          {(over || deal.postMortem) && (
            <button type="button" onClick={() => setPostMortemOpen(true)} className={`${BTN} mt-2`}
              title="The numbers, what every buyer and the agent said, and what to do differently">
              <ClipboardCheck size={13} /> {deal.stage === "closed" ? "How it went" : deal.stage === "fell_through" ? "Why it died" : "The last write-up"}
            </button>
          )}
        </div>

        <div role="tablist" aria-label="Deal" className="mb-5 flex gap-1 border-b border-slate-200">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => pickTab(t.key)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold transition-colors ${tab === t.key ? "border-blue-600 text-slate-900" : "border-transparent text-slate-600 hover:text-slate-900"}`}>
              {t.label}
              {t.key === "closing" && !over && checklist.open.length > 0 && (
                <span title={`${checklist.open.length} still to do`} className={`ml-1.5 rounded-full px-1.5 py-0.5 text-xs tabular-nums ${checklist.urgent?.state === "overdue" ? "bg-rose-100 text-rose-800" : "bg-slate-100 text-slate-700"}`}>{checklist.open.length}</span>
              )}
              {t.key === "buyers" && (deal.investors || []).length > 0 && (
                <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs tabular-nums text-slate-700">{deal.investors.length}</span>
              )}
            </button>
          ))}
        </div>

        {tab === "buyers" && (
          <DealBuyers offer={offer} settings={settings} busy={busy} run={run} onUpdated={onUpdated} onDataroom={onDataroom} onEnrich={onEnrich}
            heldDrafts={heldDrafts} sendsEnabled={sendsEnabled} serverOffsetMs={serverOffsetMs} onDraftDone={onDraftDone} />
        )}

        {tab === "closing" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="space-y-6">
              <div>
                {confirming && (
                  <ConfirmDealCard offer={offer} settings={settings} warnings={confirmNew?.warnings || []} busy={busy}
                    onDone={() => setConfirming(false)} onHold={toggleTexts} />
                )}
                <h3 className="mb-2 text-sm font-semibold text-slate-900">Price and dates</h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <label className="block">
                    <span className={labelCls}>Contract price</span>
                    <input className={cls("contractPrice")} value={terms.contractPrice} placeholder="$" inputMode="decimal"
                      onChange={(e) => setTerms((t) => ({ ...t, contractPrice: e.target.value }))} onBlur={commitTerms} />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Our fee</span>
                    <input className={cls("assignmentFee")} value={terms.assignmentFee} placeholder={`$, usually ${fmtMoney(settings?.wholesaleFee || 15000)}`} inputMode="decimal"
                      onChange={(e) => setTerms((t) => ({ ...t, assignmentFee: e.target.value }))} onBlur={commitTerms} />
                  </label>
                  <div className="col-span-2 sm:col-span-1">
                    <span className={labelCls}>Buyer pays</span>
                    <div className="py-2 text-sm font-semibold tabular-nums">{asking ? fmtMoney(asking) : "—"}</div>
                  </div>
                  <label className="block">
                    <span className={labelCls}>Inspection ends</span>
                    <input type="date" className={cls("inspectionDate")} value={terms.inspectionDate}
                      onChange={(e) => setTermAndSave("inspectionDate", e.target.value)} />
                  </label>
                  <label className="block">
                    <span className={labelCls}>Closing date</span>
                    <input type="date" className={cls("closingDate")} value={terms.closingDate}
                      onChange={(e) => setTermAndSave("closingDate", e.target.value)} />
                  </label>
                </div>
                {/* The setting's default filled it at promote: say so, since buyers are priced off it. */}
                {deal.assignmentFeeSource === "setting" && String(terms.assignmentFee) === String(deal.assignmentFee ?? "") && (
                  <p className="mt-1.5 text-xs font-medium text-amber-800">Our fee is the usual one from Settings. Type the real one if it's different.</p>
                )}
                {ceiling.computable && (
                  <p className={`mt-1.5 text-xs ${overBy > 0 ? "font-medium text-amber-800" : "text-slate-600"}`}
                    title={`${ceiling.pct}% of the ${fmtMoney(ceiling.arv)} it's worth fixed up, less ${fmtMoney(ceiling.repairs)} of repairs. Every deal that fell through asked more than this; every one that sold asked about this.`}>
                    Most a flipper would pay: {fmtMoney(ceiling.noFee)}.
                    {asking ? (overBy > 0 ? ` You're asking ${fmtMoney(overBy)} more.` : overBy < 0 ? ` That leaves ${fmtMoney(-overBy)} of room.` : " You're asking exactly that.") : ""}
                    {ceiling.typed ? " Off the value you typed, not an underwrite." : ""}
                  </p>
                )}
                {datesNote(deal) && !over && <p className="mt-1.5 text-xs text-slate-600">{datesNote(deal)}</p>}
                <p className={`mt-1.5 text-xs ${termsSave.phase === "error" ? "text-rose-700" : "text-slate-500"}`} aria-live="polite">
                  {savedLine(termsSave) || "Saves as you go."}
                </p>
              </div>
              <DealTimeline key={offer.id} offer={offer} parties={parties} actions={actions} onUpdated={onUpdated} />
            </div>
            <div className="space-y-6">
              {ask.kind && <DealKind offer={offer} onUpdated={onUpdated} />}
              {ask.access && <DealAccess offer={offer} onUpdated={onUpdated} />}
              <DealParties offer={offer} settings={settings} onUpdated={onUpdated} />
              <DealDocuments offerId={offer.id} made={made} pickRef={pickDoc} onUpdated={onUpdated}>
                {canAssign && (
                  <button type="button" onClick={() => onAssignment(offer)} className={`${BTN} mt-2`}>
                    {offer.assignmentPdfUrl ? "Change the assignment" : "Make the assignment"}
                  </button>
                )}
              </DealDocuments>
              <label className="block">
                <span className="mb-1 block text-sm font-semibold text-slate-900">Notes</span>
                <textarea rows={3} className={inputCls} value={terms.notes} placeholder="Anything worth remembering about this deal"
                  onChange={(e) => setTerms((t) => ({ ...t, notes: e.target.value }))} onBlur={commitTerms} />
              </label>
              {selling && !ask.kind && <DealKind offer={offer} onUpdated={onUpdated} />}
            </div>
          </div>
        )}
      </div>

      {postMortemOpen && (
        <PostMortemModal offer={offer} onClose={() => setPostMortemOpen(false)} onUpdated={onUpdated} />
      )}
    </div>
  );
}
