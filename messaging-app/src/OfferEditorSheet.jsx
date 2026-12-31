// OfferEditorSheet.jsx — the full offer, opened over Today instead of in a
// new tab: the same editor as the Offers app (NewOffer), in a wide sheet.
// It saves as you type, and the row underneath re-reads the numbers as it
// does (offer-sync.js); close it and you are back on the row you were working.
//
// The editor is imported on first open: it pulls in the map library, which
// needs a browser, so Today's server-rendered tests never load it.
// The sheet sits under the editor's own windows (Send, PSA, …: z-40/50).

import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, MessageSquare, X } from "lucide-react";
import { offerEditorUrl } from "./api.js";
import { dealHref } from "./links.js";
import { DeleteOfferConfirm } from "./DeleteOffer.jsx";
import { isBareDraft } from "./pane-model.js";
import OfferTypePick from "./OfferTypePick.jsx";

const NewOffer = lazy(() => import("./NewOffer.jsx"));

/**
 * <OfferEditorSheet offer settings contactId onClose onSaved onOpenOffer onDeal? onConversation? />
 *   onConversation  (contactId, name) → open that person's record with the
 *           thread and a reply box, over this sheet. The Offers list passes
 *           it; a host that already shows the thread beside the offer doesn't
 *   onDeal  go to the deal once it's one: the Offers app passes its own view
 *           switch; elsewhere (Today) it is the Deals page
 *   offer     the offer to edit; null starts a new one for contactId
 *   address   a new one's house, when the row knows it in full
 *   settings  the app's saved settings (OfferApp); null while they load
 */
export default function OfferEditorSheet({ offer, settings, contactId = null, address = "", onClose, onSaved, onOpenOffer, onDeal = null, onConversation = null }) {
  const panel = useRef(null);
  const [deleting, setDeleting] = useState(false);
  // The row the editor is on, as it is now: Send turns the draft into the
  // offer on the same row, and the delete has to follow (review #6).
  const [row, setRow] = useState(offer || null);
  const opener = useRef(typeof document !== "undefined" ? document.activeElement : null);
  useEffect(() => {
    panel.current?.focus();
    const back = opener.current;
    const onKey = (e) => {
      // A window the editor opened owns Escape.
      if (e.key !== "Escape" || document.querySelectorAll('[aria-modal="true"]').length > 1 || document.querySelector('[role="menu"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); back?.focus?.(); };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const tabHref = offer ? offerEditorUrl(offer.id) : `${offerEditorUrl(null, { view: "new" })}${contactId ? `&contact_id=${encodeURIComponent(contactId)}` : ""}`;
  return (
    <div className="fixed inset-0 z-30 flex justify-end bg-black/30" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={offer ? `Offer on ${offer.address || "this house"}` : "New offer"}
        className="flex h-full w-full max-w-[1400px] flex-col bg-slate-50 shadow-2xl outline-none sm:w-[92vw]">
        <SheetHeader opened={offer} row={row} tabHref={tabHref} onDelete={() => setDeleting(true)} onClose={onClose}
          onConversation={onConversation && (row?.contactId || contactId) ? () => onConversation(row?.contactId || contactId, row?.contactName || offer?.contactName || "") : null} />
        {deleting && isBareDraft(row) && <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-2.5"><DeleteOfferConfirm offer={row} onClose={() => setDeleting(false)} onDeleted={onClose} /></div>}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 sm:px-6">
          {!settings ? (
            <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={14} className="animate-spin" /> Loading your settings…</div>
          ) : (
            <Suspense fallback={<div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={14} className="animate-spin" /> Opening the offer…</div>}>
              <NewOffer key={offer?.id || "new"} settings={settings} restore={offer} initialContactId={offer ? undefined : contactId || undefined}
                initialAddress={offer ? undefined : address || undefined} onSettingsSaved={() => {}} onOpenOffer={onOpenOffer} onOfferSaved={onSaved}
                onRowChange={setRow}
                onDeal={onDeal || ((x, extra) => { window.location.href = dealHref(x, extra); })} />
            </Suspense>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * <SheetHeader opened row tabHref onDelete onClose onConversation? />
 *   onConversation  opens the person's thread; no button without it
 *   opened  the offer the sheet was opened on (null: a new one)
 *   row     the editor's row as it is now. "Delete this draft…" shows only
 *           while that is still a bare draft: never once Send has made it the
 *           offer, with its letter and sends.
 */
export function SheetHeader({ opened, row, tabHref = "", onDelete, onClose, onConversation = null }) {
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
      <h2 className="min-w-0 flex-1 truncate text-sm font-bold text-slate-900">{opened ? opened.address || "Offer" : "New offer"}</h2>
      {/* Agent, Direct to seller or Luxury: on an offer that is saved (a new one has no row yet). */}
      {(row?.id || opened?.id) && <OfferTypePick offerId={row?.id || opened.id} />}
      {onConversation && (
        <button type="button" onClick={onConversation} title="Read the conversation and reply"
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50">
          <MessageSquare size={12} aria-hidden="true" /> Conversation
        </button>
      )}
      {opened && isBareDraft(row) && <button type="button" onClick={onDelete} className="text-xs text-slate-500 hover:text-red-700">Delete this draft…</button>}
      <a href={tabHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800">
        Open in a tab <ExternalLink size={11} />
      </a>
      <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label="Close the offer" title="Close (Esc)">
        <X size={16} />
      </button>
    </div>
  );
}
