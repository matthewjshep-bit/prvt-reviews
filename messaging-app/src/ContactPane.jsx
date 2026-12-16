// ContactPane.jsx — one person, worked in one pane, the same wherever you open
// them: the Desk, the Offers split, Tier 1 and the companion window (Matt,
// 2026-10-18: "it should be a simple, really good, easy UI that's all the
// same across the board").
//
//   ┌ Bill Sauneuf · 5426 S Lawrence St  [GHL: Offer Out ▾]     1 of 59 ‹ › ┐
//   │ Needs you: why, in one line                                          │
//   │ [what to do next]     Status ▾ · Edit offer · Call · Coach · ⋯       │
//   ├ the offer                  │ the conversation + the reply box        ┤
//   └                            │                                         ┘
//
// A page says only what is its own, through slots: `nav` (n of N ‹ › ✕),
// `need` (why the row needs him), `why` (anything else under the name),
// `lead` (its button), `moreItems` (anything else, in ⋯) and `panel` (a
// question one of those asks). A draft always leads with the editor, and a
// yes with "Mark under contract" (pane-model.js). The parts are PaneParts.jsx.

import React, { useState } from "react";
import { ChevronLeft, ChevronRight, FileSignature, Loader2, Pencil, UserPlus, X } from "lucide-react";
import { PaneActions, PaneBody, PaneHeading, UnderContractConfirm, useStatusChange } from "./PaneParts.jsx";
import { addToBuyers } from "./api.js";
import { draftButton, saidYes } from "./pane-model.js";
import { BTN, BTN_PRIMARY } from "./ui.jsx";

const NAV = "rounded-lg border border-slate-300 bg-white p-1.5 text-slate-600 hover:bg-slate-50 disabled:cursor-default disabled:opacity-40";

/**
 * <AddToBuyersForm contactId onClose /> — an agent who buys, into the buyer
 * book with one press (Matt, 10/09: never automatic). The areas they buy in
 * are optional; their own thread stays an agent's.
 */
export function AddToBuyersForm({ contactId, onClose }) {
  const [areas, setAreas] = useState("");
  const [state, setState] = useState(null);   // null | "busy" | { ok } | { error }
  async function add() {
    setState("busy");
    try {
      const r = await addToBuyers(contactId, { areas });
      setState({ ok: r.areas?.length ? `In the buyer book, buying in ${r.areas.join(", ")}.` : "In the buyer book." });
    } catch (e) {
      setState({ error: e.message || "That didn't save." });
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700" role="group" aria-label="Add to buyers">
      {state?.ok ? (
        <span className="text-emerald-800">{state.ok} Their own thread stays an agent's.</span>
      ) : (
        <>
          <label className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 font-semibold">Areas they buy</span>
            <input className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs focus:border-blue-500 focus:outline-none"
              value={areas} onChange={(e) => setAreas(e.target.value)} placeholder="optional, e.g. Tacoma, Puyallup" />
          </label>
          <button type="button" className={BTN} disabled={state === "busy"} onClick={add}>
            {state === "busy" ? <Loader2 size={12} className="animate-spin" /> : <UserPlus size={12} />} Add to buyers
          </button>
          {state?.error && <span className="text-red-700">{state.error}</span>}
        </>
      )}
      <button type="button" className="rounded p-1 text-slate-500 hover:bg-slate-100" onClick={onClose} aria-label="Close"><X size={12} /></button>
    </div>
  );
}

/**
 * <PaneNav index total onPrev onNext onClose noun picker>{children}</PaneNav>
 * "3 of 12" ‹ › and, on a page with a table behind it, ✕.
 *   noun      what J/K step through: "row" (the Desk) or "offer"
 *   children  anything that hangs off the nav (the Desk's key help)
 */
export function PaneNav({ index, total, onPrev, onNext, onClose = null, noun = "row", picker = null, children = null }) {
  return (
    <div className="relative flex shrink-0 items-center gap-1.5">
      {picker && <span className="hidden md:contents">{picker}</span>}
      {total > 0 && index >= 0 && <span className="mr-auto text-xs tabular-nums text-slate-600 md:mr-0">{index + 1} of {total}</span>}
      <button type="button" className={NAV} onClick={onPrev} disabled={!onPrev} title={`Previous ${noun} (K)`} aria-label={`Previous ${noun}`}><ChevronLeft size={16} /></button>
      <button type="button" className={NAV} onClick={onNext} disabled={!onNext} title={`Next ${noun} (J)`} aria-label={`Next ${noun}`}><ChevronRight size={16} /></button>
      {onClose && <button type="button" className={NAV} onClick={onClose} title="Back to the list (Esc)" aria-label="Back to the list"><X size={16} /></button>}
      {children}
    </div>
  );
}

/**
 * <ContactPane … />
 *   pane, item, targets, convo   usePane's answer and what it read (PaneParts.jsx)
 *   label                        the section's aria-label
 *   nav, need, why, lead, moreItems, panel   the page's own slots (above)
 *   rowOfferId, onStatusChanged, onDeal   PaneActions' and the editor's
 *   defaultTab                   below laptop width: "conversation" or "offer"
 *   className                    the box's height, where the page sets one
 */
export default function ContactPane({
  pane, item, targets, convo, label = "Their offer and conversation", nav = null, need = null, why = null, lead = null, moreItems = [], panel = null,
  rowOfferId = null, onStatusChanged, onDeal = null, defaultTab = "conversation", settings = null, bodies = null, onDone, className = "flex-1",
}) {
  // An agent who buys goes into the buyer book on a press (2026-11-09): a
  // button when their held reply said they buy or asked for our deals, and
  // in ⋯ for any agent.
  const [adding, setAdding] = useState(false);
  const agent = Boolean(targets?.contactId) && targets?.party !== "investor";
  const saidTheyBuy = agent && Boolean(targets?.draft?.partnerTerms?.addToBuyers);
  const more = agent
    ? [...moreItems, { key: "add-to-buyers", label: "Add to buyers", icon: <UserPlus size={13} />, onSelect: () => setAdding(true) }]
    : moreItems;
  const status = useStatusChange({ pane, onStatusChanged });
  const shown = pane.side.offer;
  // "Mark under contract" was pressed on this offer: say what starts first.
  const [signingId, setSigningId] = useState(null);
  const signing = Boolean(shown) && !shown.deal && signingId === shown.id;
  const price = draftButton(shown);
  return (
    <section aria-label={label} className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white ${className}`}>
      <div className="shrink-0 space-y-2 border-b border-slate-200 px-4 py-3">
        {/* On a phone the arrows sit above the name, so it gets the full width. */}
        <div className="flex flex-col-reverse gap-x-3 gap-y-1.5 md:flex-row md:items-start">
          <div className="min-w-0 flex-1">
            <PaneHeading item={item} targets={targets} pane={pane} need={need} fallback={String(item.address || item.title || "")} />
            {why}
          </div>
          {nav}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {price && <button type="button" className={BTN_PRIMARY} onClick={() => pane.edit(shown)} title={price.title}><Pencil size={13} /> {price.label}</button>}
          {lead}
          {saidYes(shown, need) && !signing && (
            <button type="button" className={BTN} onClick={() => setSigningId(shown.id)} title="Both sides signed: make it a deal. It says what starts first."><FileSignature size={13} /> Mark under contract</button>
          )}
          {saidTheyBuy && !adding && (
            <button type="button" className={BTN} onClick={() => setAdding(true)} title="They said they buy: put them in the buyer book. Their thread stays an agent's.">
              <UserPlus size={12} /> Add to buyers
            </button>
          )}
          <PaneActions pane={pane} item={item} targets={targets} rowOfferId={rowOfferId} status={status} onUnderContract={() => setSigningId(shown?.id || null)} onDealNav={onDeal} moreItems={more} />
        </div>
        {signing && (
          <UnderContractConfirm offer={shown} settings={settings} busy={status.busy} onClose={() => setSigningId(null)}
            onYes={async () => { await status.change("accepted"); setSigningId(null); }} />
        )}
        {panel}
        {adding && agent && <AddToBuyersForm contactId={targets.contactId} onClose={() => setAdding(false)} />}
      </div>
      <PaneBody pane={pane} item={item} targets={targets} convo={convo} settings={settings} bodies={bodies} onDone={onDone} onDeal={onDeal} defaultTab={defaultTab} />
    </section>
  );
}
