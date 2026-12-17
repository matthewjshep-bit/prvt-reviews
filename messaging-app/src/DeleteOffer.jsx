// DeleteOffer.jsx — "Delete this offer…" from the open offer's ⋯ menu and
// from a draft's editor sheet. It asks in the page, says what goes with it,
// and tells every open list (offer-sync.js), so the row leaves them and an
// open editor doesn't save the draft back.

import React, { useState } from "react";
import { Trash2 } from "lucide-react";
import { deleteOffer } from "./api.js";
import { announceOffer } from "./offer-sync.js";
import { deleteLines, isBareDraft } from "./pane-model.js";
import { BTN, BTN_DANGER } from "./ui.jsx";

/** <DeleteOfferConfirm offer onDeleted onClose /> */
export function DeleteOfferConfirm({ offer, onDeleted, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { title, text } = deleteLines(offer);
  async function remove() {
    setBusy(true); setError("");
    try {
      // What the confirm said is what it asks for: a draft's delete can't
      // take an offer the row has become since (the broker refuses it).
      await deleteOffer(offer.id, { offer: !isBareDraft(offer) });
      announceOffer({ id: offer.id, contactId: offer.contactId, deleted: true });
      onDeleted?.(offer);
    } catch (e) { setError(e.message || "It wasn't deleted."); setBusy(false); }
  }
  return (
    <div role="group" aria-label={title} className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-slate-800">
      <div className="font-semibold text-slate-900">{title}</div>
      <p className="mt-0.5">{text}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={BTN_DANGER} disabled={busy} onClick={remove}><Trash2 size={12} /> {busy ? "Deleting…" : "Delete it"}</button>
        <button type="button" className={BTN} disabled={busy} onClick={onClose}>Keep it</button>
        {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
      </div>
    </div>
  );
}
