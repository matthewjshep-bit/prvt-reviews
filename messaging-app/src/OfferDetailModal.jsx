// OfferDetailModal.jsx — one offer, opened over whatever you were doing. The
// same window from the Offers table and from the editor, so "what did we send
// this agent, and what came back" is one thing you learn once.
//
// Three things it owes the operator, and the layout follows from them:
//   • the document as sent — big enough to read, not a thumbnail
//   • the numbers behind it — the three options, and what the rehab assumed
//   • what to do next — send it, paper it, or record what the agent said
// So the header (identity + verbs) and the agent's other offers (the rail at
// the bottom) are pinned, and only the middle scrolls. A modal whose actions
// scroll off the top makes you hunt for the button you opened it for.
//
// It owns no state that matters: every action is a callback, so the parent
// keeps being the one place an offer is mutated. The one thing it asks first
// is "Mark under contract": UnderContract.jsx says what that starts.

import React, { useEffect, useRef, useState } from "react";
import {
  Briefcase, ChevronLeft, ChevronRight, ExternalLink, FileSignature, FileText, Link2, Pencil, Send, X,
} from "lucide-react";
import { fmtMoney, UNDERWRITE_MODES } from "@shared/offer-calc.js";
import { OFFER_STATUS, aiHoldReasons, isDraftOnly } from "@shared/offer-status.js";
import { PROPERTY_DETAIL_FIELDS, propertyDossier, addressKey } from "@shared/contact-record.js";
import { getContactProfile, ghlContactUrl, zillowUrl } from "./api.js";
import { CHANNEL_LABELS } from "./SendModal.jsx";
import { AttachWarning, ChecksLine, CurrentPill, PaperHeldBanner, StagePill, StatusMenu, StatusPill } from "./ui.jsx";
import LuxuryLotToggle from "./LuxuryLotToggle.jsx";
import StarButton from "./StarButton.jsx";
import { UnderContractConfirm } from "./UnderContract.jsx";
import { annotateCurrent } from "@shared/current-offer.js";
import { modeWords } from "./page-words.js";

const CARD = "rounded-xl border border-slate-200 bg-white p-3.5";
const CARD_LABEL = "text-[11px] font-bold uppercase tracking-wider text-slate-500";
const DOC_LINK =
  "flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50";

const stamp = (ts) => (ts || "").slice(0, 16).replace("T", " ");
// "14416 369th Avenue SE, Sultan, WA" → "14416 369th Avenue SE": the rail is
// narrow and the city repeats on every card anyway.
const street = (address) => String(address || "").split(",")[0] || "Untitled";

function Row({ label, value }) {
  return (
    <div className="flex justify-between gap-4 text-sm">
      <span className="text-slate-500">{label}</span>
      <span className="min-w-0 break-words text-right font-medium">{value}</span>
    </div>
  );
}

// pricedBy(offer) → "app" | "person" | "nobody": who put the number on it
// (2026-12-16, review W2). A row the app only found — the agent, the address,
// "ready for your comps" — never carries the app's number (its drafts are
// made with none), so a number on it is a person's. Only a run that priced
// the house is "priced automatically".
export function pricedBy(offer) {
  if (!offer?.autoUnderwrite || !isDraftOnly(offer)) return offer?.autoUnderwrite ? "app" : "person";
  return Number(offer.cashAmount) > 0 || Number(offer.draft?.cashPreview) > 0 ? "person" : "nobody";
}

// Where an auto-underwritten number came from.
//
// This is the whole reason a robot is allowed to build an offer at all: every
// input it chose is shown, so the review is "do I agree with these four comps"
// rather than "do I trust the machine". A held run leads with why it stopped —
// that's the sentence the operator actually needs. A house the app only found
// says so, and who priced it.
export function AiProvenance({ offer }) {
  const uw = offer.autoUnderwrite;
  if (!uw) return null;
  const who = pricedBy(offer);
  const found = who !== "app";
  // Once a person priced a found house, the hold it came in on is done with.
  const held = who === "person" ? [] : aiHoldReasons(offer);
  const looked = !found || Number(uw.compsUsedCount) > 0;
  const box = held.length ? "rounded-xl border border-amber-300 bg-amber-50 p-3.5"
    : found ? "rounded-xl border border-slate-200 bg-slate-50 p-3.5" : "rounded-xl border border-violet-200 bg-violet-50 p-3.5";
  const tone = held.length ? "text-amber-700" : found ? "text-slate-600" : "text-violet-700";
  return (
    <div className={box}>
      <div className={`mb-1.5 ${CARD_LABEL} ${tone}`}>
        {who === "person" ? "Found automatically, priced by hand"
          : who === "nobody" ? "Found automatically, not priced yet"
          : held.length ? "Priced automatically, held for you" : "Priced automatically"}
      </div>

      {held.length > 0 && (
        <ul className="mb-2 list-inside list-disc text-xs text-amber-900">
          {held.map((h, i) => <li key={i}>{h}</li>)}
        </ul>
      )}

      <Row label="Property" value={uw.address || "—"} />
      <Row
        label="Address from"
        value={uw.addressSource === "workflow" ? "the GHL workflow"
          : uw.addressSource === "operator" ? "the offer form"
          : uw.addressSource === "subject_property" ? "the Subject Property field"
          : uw.addressSource === "listing_link" ? "a listing link the agent texted"
          : uw.addressSource === "anyway" ? "the house on the row you pressed Underwrite anyway on"
          : `the conversation (${uw.confidence || "?"} confidence)`}
      />
      {looked && <>
        <Row label="Comps used" value={uw.compsUsedCount != null ? `${uw.compsUsedCount} renovated` : "—"} />
        <Row
          label="Comps from"
          value={`${uw.compsSource === "realestateapi" ? "RealEstateAPI" : "Zillow"}, condition by ${
            uw.conditionSource === "ai" ? "photo scan" : "$/sqft"}`}
        />
        <Row label="Photos scanned" value={uw.photosAnalyzed ?? 0} />
      </>}
      {!found && uw.mode && <Row label="Priced by" value={modeWords(UNDERWRITE_MODES.find((m) => m.key === uw.mode) || { label: uw.mode }).label} />}
      {!found && uw.dryRun && <Row label="Test run" value="yes, it sent nothing by itself" />}

      {(uw.brickedArv || uw.brickedAsIs) && (
        <Row label="Bricked.ai" value={<>
          {[uw.brickedArv ? `ARV ${fmtMoney(uw.brickedArv)}` : "", uw.brickedAsIs ? `as-is ${fmtMoney(uw.brickedAsIs)}` : "",
            uw.brickedRepairs != null ? `repairs ${fmtMoney(uw.brickedRepairs)}` : ""].filter(Boolean).join(" · ")}
          {uw.brickedLink && <> · <a href={uw.brickedLink} target="_blank" rel="noreferrer" className="underline">report</a></>}
        </>} />
      )}
      {uw.basis === "bricked" && <Row label="Sent by itself" value={`${uw.sentPct || 70}% of Bricked's ARV${uw.repairsSource === "size" ? ", repairs by the house's size" : ""}`} />}
      {uw.brickedHeld && <Row label="Didn't send itself" value={uw.brickedHeld} />}
      {uw.arvBasis && (
        <p className="mt-2 border-t border-black/5 pt-2 text-xs text-slate-600">ARV from {uw.arvBasis}</p>
      )}
      {uw.message && (
        <p className="mt-2 text-xs italic text-slate-500">The text this came from: "{uw.message}"</p>
      )}
    </div>
  );
}

// What the agent told us about this property, beside what we assumed.
//
// Read from the contact record, not stored on the offer: the reply agent
// files an agent_estimate event when the agent states a value or a repair
// figure, and property_details when they describe the condition. This card
// is the newest answer per field for THIS address, so the agent revising
// their number in a later text shows up here without anyone copying it.
// The thing you actually want is the gap — "she says 630, we said 598" —
// so their number and ours sit on one line.
const shortWhen = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

function Gap({ theirs, ours }) {
  if (!theirs || !ours) return null;
  const d = theirs - ours;
  if (!d) return <span className="text-slate-400">same as ours</span>;
  return (
    <span className={d > 0 ? "text-rose-600" : "text-emerald-700"}>
      {d > 0 ? "+" : "−"}{fmtMoney(Math.abs(d))} vs our {fmtMoney(ours)}
    </span>
  );
}

function AgentTake({ offer }) {
  const [rec, setRec] = useState(null);
  const contactId = offer.contactId;
  const address = offer.address;
  useEffect(() => {
    let live = true;
    setRec(null);
    if (!contactId || !address) return undefined;
    getContactProfile(contactId, { party: "agent" })
      .then((r) => { if (live) setRec(r || { events: [] }); })
      .catch(() => { if (live) setRec({ events: [] }); });
    return () => { live = false; };
  }, [contactId, address]);

  if (!contactId || !address) return null;
  const dossier = rec ? propertyDossier(rec.events || [], address) : null;
  const have = dossier?.have || {};
  const keys = PROPERTY_DETAIL_FIELDS.filter((f) => have[f.key]);
  // A luxury offer is usually with the owner: no agent, so nothing to wait for.
  if (offer.asset?.lane === "luxury" && !keys.length) return null;
  const ourArv = Number(offer.arv ?? offer.calc?.inputs?.arv) || 0;
  const ourRehab = Number(offer.repairs ?? offer.calc?.inputs?.repairs) || 0;
  // The agent's own words, from the newest estimate on this address.
  const note = (rec?.events || [])
    .filter((e) => e?.type === "agent_estimate" && e.address && addressKey(e.address) === addressKey(address) && e.data?.note)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0]?.data?.note;
  const latestAt = keys.map((f) => have[f.key].at).sort().at(-1);

  return (
    <div className={keys.length ? "rounded-xl border border-sky-200 bg-sky-50/60 p-3.5" : CARD}>
      <div className={`mb-1 flex items-center justify-between ${CARD_LABEL} ${keys.length ? "text-sky-800" : ""}`}>
        <span>Agent's take</span>
        {latestAt && <span className="font-medium normal-case tracking-normal text-slate-400">{shortWhen(latestAt)}</span>}
      </div>
      {!rec && <div className="text-xs text-slate-400">Loading…</div>}
      {rec && !keys.length && (
        <div className="text-xs text-slate-400">Nothing from the agent on this one yet. Their ARV, rehab budget and condition notes land here from the conversation.</div>
      )}
      {keys.map((f) => {
        const v = have[f.key].value;
        const value = f.key === "arv" ? <>{fmtMoney(v)} <span className="ml-1 text-xs font-normal"><Gap theirs={v} ours={ourArv} /></span></>
          : f.key === "rehab" ? <>{fmtMoney(v)} <span className="ml-1 text-xs font-normal"><Gap theirs={v} ours={ourRehab} /></span></>
          : f.number ? fmtMoney(v)
          : f.values ? String(v).replace(/_/g, " ")
          : v;
        return <Row key={f.key} label={f.label.replace(/^Their /, "")} value={value} />;
      })}
      {note && <p className="mt-2 border-t border-black/5 pt-2 text-xs italic text-slate-600">“{note}”</p>}
    </div>
  );
}

// The scope is the longest thing in here by far — 30+ lines on a full gut,
// which used to push the offer numbers and every action off the screen. Show
// the top of it (sorted by cost, so the top IS the story) and let it open.
export function RehabScope({ scope }) {
  const [open, setOpen] = useState(false);
  const lines = [...scope].sort((a, b) => (Number(b.cost) || 0) - (Number(a.cost) || 0));
  const total = lines.reduce((s, l) => s + (Number(l.cost) || 0), 0);
  const shown = open ? lines : lines.slice(0, 8);
  return (
    <div className={CARD}>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className={CARD_LABEL}>Rehab scope</span>
        <span className="text-sm font-bold tabular-nums">{fmtMoney(total)}</span>
      </div>
      <div className="space-y-0.5">
        {shown.map((s, i) => (
          <div key={i} className="flex justify-between gap-4 text-sm">
            <span className="text-slate-600">{s.label}</span>
            <span className="font-medium tabular-nums">{fmtMoney(s.cost)}</span>
          </div>
        ))}
      </div>
      {lines.length > shown.length && (
        <button type="button" onClick={() => setOpen(true)}
          className="mt-1.5 text-xs font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-900">
          Show all {lines.length} line items
        </button>
      )}
      {open && lines.length > 8 && (
        <button type="button" onClick={() => setOpen(false)}
          className="mt-1.5 text-xs font-semibold text-slate-500 underline underline-offset-2 hover:text-slate-800">
          Show less
        </button>
      )}
    </div>
  );
}

// Every offer this agent has, as a rail along the bottom. Pinned rather than
// in the scroll, because "what else did we send them" is a question you ask
// while looking at something else — and it's how you move between offers
// without closing the window and finding the next row.
function AgentRail({ offers, currentId, contactName, onSelect }) {
  const stripRef = useRef(null);
  // Keep the open offer visible when you arrow past the edge of the rail.
  useEffect(() => {
    const el = stripRef.current?.querySelector('[data-current="true"]');
    el?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [currentId]);

  return (
    <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-2.5 sm:px-5">
      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {contactName ? `${contactName} — ` : ""}{offers.length} offer{offers.length === 1 ? "" : "s"}
      </div>
      <div ref={stripRef} className="flex gap-2 overflow-x-auto pb-1">
        {offers.map((o) => {
          const current = o.id === currentId;
          return (
            <button key={o.id} type="button" data-current={current || undefined}
              onClick={() => !current && onSelect?.(o)}
              aria-current={current ? "true" : undefined}
              title={`${o.address || "Offer"} — ${(o.createdAt || "").slice(0, 10)}`}
              className={`w-52 shrink-0 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                current
                  ? "border-blue-500 bg-white ring-1 ring-blue-500"
                  : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
              }`}>
              <span className="block truncate text-xs font-semibold text-slate-800">{street(o.address)}</span>
              <span className="mt-0.5 flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">{(o.createdAt || "").slice(0, 10)}</span>
                <span className="text-[11px] font-semibold tabular-nums text-slate-700">
                  {o.cashAmount != null ? fmtMoney(o.cashAmount) : "—"}
                </span>
              </span>
              <span className="mt-1 flex items-center gap-1"><StatusPill offer={o} small /><CurrentPill offer={o} /></span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function OfferDetailModal({
  offer, siblings = [], contactName, queue = null, queueLabel = "",
  onClose, onSelect, onEdit, onSend, onPsa, onContract, onAssignment, onNetSheet,
  onPromote, onDealNav, onOfferPage, onStatus, statusBusy = false,
  onRequote = null, requoting = false, settings = null,
  // Set where the caller keeps the open copy in step (the Offers page): the
  // Luxury lot button shows only then, so a peek inside the editor never
  // changes the kind under the editor's own pick.
  onUpdated = null,
}) {
  // What a yes does once he's read what it starts: { id, run }, or null.
  const [signing, setSigning] = useState(null);
  const asking = signing?.id === offer.id && !offer.deal;
  const { cash, sellerFinance: sf, leaseOption: lo } = offer.calc?.offers || {};
  const history = offer.statusHistory || [];
  const sends = offer.sends || [];
  const scope = offer.scope || [];
  const draft = offer.status === "draft";

  // The agent's offers, newest first, with this one guaranteed present even if
  // the caller's list hasn't caught up with a just-created offer.
  // Each told whether it's its house's current offer (shared/current-offer.js);
  // `me` is the open offer's verdict, carried onto the full document so the
  // status menu can offer "make this the current offer".
  const rail = annotateCurrent(siblings.some((o) => o.id === offer.id) ? siblings : [offer, ...siblings]);
  const me = rail.find((o) => o.id === offer.id) || {};
  const menuOffer = { ...offer, isCurrent: me.isCurrent, supersededBy: me.supersededBy, currentPinned: me.currentPinned, houseOffers: me.houseOffers };

  // What the arrows walk. The QUEUE — the rows of the list you opened this
  // from, in the order that list shows them — when the open offer is in it,
  // because working a filter is walking a list: 37 awaiting reply is 37
  // arrow presses, not 37 rounds of close-the-window-find-the-next-row.
  // Otherwise the agent's own offers, which is what the rail below shows and
  // what the editor's peek passes.
  const inQueue = Boolean(queue?.some((o) => o.id === offer.id));
  const walk = inQueue ? queue : rail;
  const index = walk.findIndex((o) => o.id === offer.id);
  const prev = index > 0 ? walk[index - 1] : null;
  const next = index >= 0 && index < walk.length - 1 ? walk[index + 1] : null;
  const canNavigate = Boolean(onSelect) && walk.length > 1;
  const walkLabel = inQueue ? (queueLabel || "this list").toLowerCase() : "";

  // Esc closes; ←/→ walk the list. A modal you can only leave by aiming at a
  // 32px × is a modal that feels like a trap.
  useEffect(() => {
    const onKey = (e) => {
      // A dropdown open inside the window (the status menu) owns the keyboard
      // while it's up: Escape closes the menu, not the window behind it.
      if (document.querySelector('[role="menu"]')) return;
      // The question under the header closes first, then the window.
      if (e.key === "Escape") { if (asking) setSigning(null); else onClose?.(); return; }
      if (!canNavigate || e.target.closest?.("input, textarea, select")) return;
      if (e.key === "ArrowLeft" && prev) onSelect(prev);
      if (e.key === "ArrowRight" && next) onSelect(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onSelect, canNavigate, prev, next, asking]);

  const navBtn = "rounded-lg border border-slate-300 bg-white p-1.5 text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-30";

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-2 sm:p-6"
      onClick={onClose}>
      {/* Height-capped with its own scroll region: the header verbs and the
          agent rail stay put no matter how long the scope runs. */}
      <div role="dialog" aria-modal="true" aria-label={offer.address || "Offer"}
        className="flex max-h-[95vh] w-full max-w-7xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}>

        <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-start gap-2">
            {canNavigate && (
              <span className="mt-0.5 flex items-center gap-1">
                <button type="button" className={navBtn} disabled={!prev} onClick={() => prev && onSelect(prev)}
                  aria-label={`Previous offer${walkLabel ? ` in ${walkLabel}` : ""}`}
                  title={prev ? `← ${prev.address || "Previous offer"}` : "No earlier offer in this list"}>
                  <ChevronLeft size={16} />
                </button>
                <button type="button" className={navBtn} disabled={!next} onClick={() => next && onSelect(next)}
                  aria-label={`Next offer${walkLabel ? ` in ${walkLabel}` : ""}`}
                  title={next ? `→ ${next.address || "Next offer"}` : "No later offer in this list"}>
                  <ChevronRight size={16} />
                </button>
              </span>
            )}
            <div className="min-w-0">
              <div className="text-lg font-bold leading-tight">
                {offer.address || "Offer"}
                {offer.address && (
                  <a href={zillowUrl(offer.address)} target="_blank" rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="ml-2 align-middle text-xs font-medium text-blue-700 underline hover:text-blue-900">
                    Zillow ↗
                  </a>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-sm text-slate-500">
                <span>{offer.dateLabel || (offer.createdAt || "").slice(0, 10)}</span>
                {offer.contactId && <span aria-hidden="true">·</span>}
                {offer.contactId && (
                  <a href={ghlContactUrl(offer.contactId)} target="_blank" rel="noreferrer"
                    className="inline-flex items-center gap-1 text-slate-700 underline hover:text-slate-900">
                    {offer.contactName || offer.contactId} <ExternalLink size={12} />
                  </a>
                )}
                <span aria-hidden="true">·</span>
                {/* The outcome is a control here, exactly as it is in the
                    Offers table: the window is where you read what came back,
                    so it's where you should be able to record it. A draft has
                    no outcome to set (the server rejects one), so it stays a
                    label until the offer is created. */}
                {onStatus && !draft && <StarButton offer={menuOffer} busy={Boolean(statusBusy)} onToggle={(o, key) => onStatus(offer, key)} />}
                {onStatus && !draft
                  ? <StatusMenu offer={menuOffer} busy={statusBusy} onDealNav={onDealNav} settings={settings}
                      onSelect={(status) => (status === "accepted" ? setSigning({ id: offer.id, run: () => onStatus(offer, status) }) : onStatus(offer, status))} />
                  : <StatusPill offer={offer} settings={settings} small />}
                <AttachWarning offer={offer} />
                {onUpdated && <LuxuryLotToggle offer={offer} onUpdated={onUpdated} />}
                {canNavigate && index >= 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-xs">
                      {index + 1} of {walk.length}{walkLabel ? ` in ${walkLabel}` : " for this agent"}
                    </span>
                  </>
                )}
              </div>
              {me.supersededBy && (
                <p className="mt-1.5 text-xs text-slate-500">
                  Superseded — the current offer on this house is {fmtMoney(me.supersededBy.cashAmount)}.
                  Nothing automatic acts on this one.
                  {onSelect && rail.find((o) => o.id === me.supersededBy.id) && (
                    <button type="button" onClick={() => onSelect(rail.find((o) => o.id === me.supersededBy.id))}
                      className="ml-1 font-semibold text-blue-700 underline">Open the current one</button>
                  )}
                </p>
              )}
              {onRequote && (
                <div className="mt-2"><PaperHeldBanner offer={offer} busy={requoting} onRequote={(amount) => onRequote(offer, amount)} /></div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {!draft && !offer.deal && onPromote && (
              <button type="button" onClick={() => setSigning({ id: offer.id, run: () => onPromote(offer) })}
                className="flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-semibold text-amber-800 hover:bg-amber-100"
                title="Both sides signed: make it a deal. It says what starts first.">
                <Briefcase size={14} /> Mark under contract
              </button>
            )}
            {offer.deal && onDealNav && (
              <button type="button" onClick={() => onDealNav(offer)} title="Open the Deals tab">
                <StagePill stage={offer.deal.stage} />
              </button>
            )}
            {offer.contactId && onSend && (
              <button type="button" onClick={() => onSend(offer)}
                className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-700">
                <Send size={14} /> Send
              </button>
            )}
            {onEdit && (
              <button type="button" onClick={() => onEdit(offer)}
                className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold hover:bg-slate-50">
                <Pencil size={14} /> Edit offer
              </button>
            )}
            <button type="button" onClick={onClose} aria-label="Close"
              className="rounded p-1.5 text-slate-400 hover:bg-slate-100">
              <X size={18} />
            </button>
          </div>
          {asking && (
            <div className="w-full">
              <UnderContractConfirm offer={offer} settings={settings} busy={statusBusy} onClose={() => setSigning(null)}
                onYes={() => { setSigning(null); signing.run(); }} />
            </div>
          )}
        </div>

        {/* Three lanes: the document, the numbers, the paperwork. Below xl they
            stack in that same order of importance. */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)_minmax(0,1fr)]">
            {/* Sticky and height-capped: the document is the thing you read
                back to the agent, so it stays put while the history scrolls,
                and a full letter page can't push everything else off screen.
                Click for the real thing. */}
            <div className="lg:sticky lg:top-0 lg:self-start">
              {offer.imageUrl ? (
                <a href={offer.imageUrl} target="_blank" rel="noreferrer" title="Open the full-size document"
                  className="block">
                  <img src={offer.imageUrl} alt="Offer document"
                    className="max-h-[70vh] w-full rounded-xl border border-slate-200 object-contain object-top shadow-sm transition-shadow hover:shadow-md" />
                </a>
              ) : (
                <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-slate-300 text-sm text-slate-400">
                  {draft ? "Draft — no document generated yet" : "No document image"}
                </div>
              )}
            </div>

            <div className="min-w-0 space-y-3">
              {cash && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5">
                  <div className={CARD_LABEL}>Option A — Cash</div>
                  <div className="text-2xl font-black">{fmtMoney(cash.amount)}</div>
                </div>
              )}
              {sf && (
                <div className={CARD}>
                  <div className={`mb-1 ${CARD_LABEL}`}>Option B — Seller finance</div>
                  <Row label="Price" value={fmtMoney(sf.price)} />
                  <Row label="Down" value={fmtMoney(sf.down)} />
                  <Row label="Monthly" value={`${fmtMoney(sf.monthly)} × ${sf.termYears} yrs${sf.annualRatePct ? ` @ ${sf.annualRatePct}%` : " @ 0%"}`} />
                  {sf.balloon > 0 && <Row label="Balloon" value={`${fmtMoney(sf.balloon)} @ yr ${sf.balloonYears}`} />}
                </div>
              )}
              {lo && (
                <div className={CARD}>
                  <div className={`mb-1 ${CARD_LABEL}`}>Option C — Lease option</div>
                  <Row label="Price" value={fmtMoney(lo.price)} />
                  <Row label="Option fee" value={fmtMoney(lo.optionFee)} />
                  <Row label="Monthly" value={`${fmtMoney(lo.monthly)} × ${lo.termMonths} mo`} />
                </div>
              )}
              <AgentTake offer={offer} />
              <AiProvenance offer={offer} />
              {offer.checks && <ChecksLine checks={offer.checks} full />}
              {scope.length > 0 && <RehabScope scope={scope} />}
              {(offer.warnings || []).length > 0 && (
                <ul className="list-inside list-disc rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                  {offer.warnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              )}
            </div>

            <div className="min-w-0 space-y-3">
              <div className={CARD}>
                <div className={`mb-2 ${CARD_LABEL}`}>Documents</div>
                <div className="flex flex-wrap gap-2">
                  {offer.pdfUrl && (
                    <a href={offer.pdfUrl} target="_blank" rel="noreferrer"
                      className="flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-700">
                      <FileText size={15} /> Offer PDF
                    </a>
                  )}
                  {offer.scopePdfUrl && (
                    <a href={offer.scopePdfUrl} target="_blank" rel="noreferrer" className={DOC_LINK}>
                      <FileText size={15} /> Rehab SOW
                    </a>
                  )}
                  {offer.compsPdfUrl && (
                    <a href={offer.compsPdfUrl} target="_blank" rel="noreferrer" className={DOC_LINK}>
                      <FileText size={15} /> Comps PDF
                    </a>
                  )}
                  {offer.imageUrl && (
                    <a href={offer.imageUrl} target="_blank" rel="noreferrer" className={DOC_LINK}>
                      <FileText size={15} /> Image
                    </a>
                  )}
                  {offer.psaPdfUrl && (
                    <a href={offer.psaPdfUrl} target="_blank" rel="noreferrer" className={DOC_LINK}>
                      <FileSignature size={15} /> Offer PSA
                    </a>
                  )}
                  {offer.contractPdfUrl && (
                    <a href={offer.contractPdfUrl} target="_blank" rel="noreferrer" className={DOC_LINK}>
                      <FileText size={15} /> Contract PDF
                    </a>
                  )}
                </div>
                {!draft && (onOfferPage || onPsa || onContract || onNetSheet) && (
                  <div className="mt-2.5 flex flex-wrap gap-2 border-t border-slate-100 pt-2.5">
                    {onOfferPage && (
                      <button type="button" onClick={() => onOfferPage(offer)} className={DOC_LINK}
                        title="One web page to share with the agent: the offer, the comps and what the seller nets">
                        <Link2 size={15} /> Agent offer page
                      </button>
                    )}
                    {onPsa && (
                      <button type="button" onClick={() => onPsa(offer)}
                        className="flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-800"
                        title="The signable Washington purchase & sale agreement — the official offer, not a letter of intent">
                        <FileSignature size={15} /> {offer.psaPdfUrl ? "Update purchase & sale (Washington)" : "Purchase & sale (Washington)"}
                      </button>
                    )}
                    {onContract && (
                      <button type="button" onClick={() => onContract(offer)} className={DOC_LINK}
                        title="A generic purchase & sale contract, for a house outside Washington">
                        <FileText size={15} /> {offer.contractPdfUrl ? "Update contract for another state" : "Contract for another state"}
                      </button>
                    )}
                    {onNetSheet && (
                      <button type="button" onClick={() => onNetSheet(offer)} className={DOC_LINK}
                        title="One-pager: our offer with no buyer's commission vs. the list price needed to net the same">
                        <FileText size={15} /> Net comparison
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* The assignment is the buyer's paper: it belongs to a deal. One made before shows wherever it is. */}
              {!draft && onAssignment && (offer.deal || offer.assignmentPdfUrl) && (
                <div className={CARD}>
                  <div className={`mb-2 ${CARD_LABEL}`}>For the buyer, not the seller</div>
                  <div className="flex flex-wrap gap-2">
                    {offer.assignmentPdfUrl && (
                      <a href={offer.assignmentPdfUrl} target="_blank" rel="noreferrer" className={DOC_LINK}>
                        <FileText size={15} /> Assignment PDF
                      </a>
                    )}
                    <button type="button" onClick={() => onAssignment(offer)} className={DOC_LINK}
                      title="Generate or update the assignment of contract for the end buyer">
                      <FileText size={15} /> {offer.assignmentPdfUrl ? "Update assignment" : "Generate assignment"}
                    </button>
                  </div>
                </div>
              )}

              {history.length > 0 && (
                <div className={CARD}>
                  <div className={`mb-1 ${CARD_LABEL}`}>Status history</div>
                  {history.map((h, i) => (
                    <div key={i} className="flex items-start justify-between gap-3 py-0.5 text-xs">
                      <span className="whitespace-nowrap text-slate-500">{stamp(h.ts)}</span>
                      <span className="text-right">
                        <span className="font-medium text-slate-700">{OFFER_STATUS[h.status]?.label || h.status}</span>
                        {h.note && <span className="text-slate-500"> · {h.note}</span>}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {sends.length > 0 && (
                <div className={CARD}>
                  <div className={`mb-1 ${CARD_LABEL}`}>Send history</div>
                  {sends.map((s, i) => (
                    <div key={i} className="flex items-start justify-between gap-3 py-0.5 text-xs">
                      <span className="whitespace-nowrap text-slate-500">{stamp(s.ts)}</span>
                      <span className="text-right">
                        {s.channels.map((c) => (
                          <span key={c} className={s.results?.[c]?.ok === false ? "text-red-600" : "text-emerald-700"}
                            title={s.results?.[c]?.error || ""}>
                            {CHANNEL_LABELS[c] || c}{s.results?.[c]?.ok === false ? " ✗" : " ✓"}{" "}
                          </span>
                        ))}
                        <span className="text-slate-500">· {(s.docs || []).join(", ")}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {canNavigate && (
          <AgentRail offers={rail} currentId={offer.id} onSelect={onSelect}
            contactName={contactName || offer.contactName} />
        )}
      </div>
    </div>
  );
}
