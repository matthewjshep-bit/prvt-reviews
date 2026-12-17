// OfferPane.jsx — one offer, worked in the Offers split and on Tier 1 in the
// same pane as a Desk row (ContactPane.jsx).
//
// What's the Offers page's own: the row's reason sits under the name, and
// Send texts or emails the offer. The way back and to the next offer is the
// page's one row above this (OffersHistory.jsx). In ⋯: Details (the full offer window:
// documents, PSA, contract, assignment, net sheet), AI enrichment (their GHL
// fields, from the conversation) and Delete this offer. Their open draft
// comes from GET /automations/conversation?contact_id= — the box is that
// draft when the bot has one, a plain reply box otherwise.

import React, { useMemo, useState } from "react";
import { FileText, Send, Sparkles, Trash2 } from "lucide-react";
import { getReplyDrafts } from "./api.js";
import { BTN, BTN_PRIMARY } from "./ui.jsx";
import EnrichModal from "./EnrichModal.jsx";
import { DeleteOfferConfirm } from "./DeleteOffer.jsx";
import { draftButton, saidYes, sendLabel } from "./pane-model.js";
import { usePane } from "./PaneParts.jsx";
import ContactPane from "./ContactPane.jsx";
import { forget, useLoad } from "./work-data.js";
import { rowTargets } from "./work-queue.js";
import { offerPaneItem } from "./offers-split.js";
import { passAtOf } from "./offer-place.js";

export const draftsKey = (contactId) => (contactId ? `drafts-of:${contactId}` : null);
export const loadDrafts = (contactId) => () => getReplyDrafts({ contactId });

/**
 * <OfferPane offer need onDetails onSend onDeleted onChanged onStatusChanged onDeal settings bodies />
 *   offer            the lean list row (the full document is read by the pane)
 *   need             why it needs him: the row's own needsMatt unless the page passes another
 *   onDeleted(offer) it was deleted: back to the list
 *   onChanged()      something about this person moved (a send, the Bot menu): re-read their rows
 *   onStatusChanged(r) the status menu's answer, to patch the table's copy
 *   bodies           tests only: { offer, siblings, thread, coach, timeline, drafts }
 */
export default function OfferPane({ offer, need = offer.needsMatt || null, onDetails, onSend, onDeleted = null, onChanged, onStatusChanged, onDeal = null, settings = null, bodies = null }) {
  const item = useMemo(() => offerPaneItem(offer), [offer.id, offer.contactId, offer.contactName, offer.address]);   // eslint-disable-line react-hooks/exhaustive-deps
  const dl = useLoad(bodies ? null : draftsKey(offer.contactId), loadDrafts(offer.contactId), { maxAgeMs: 30000 });
  const data = bodies ? { drafts: bodies.drafts || [], sendsEnabled: Boolean(bodies.sendsEnabled), now: null } : dl.data;
  const targets = useMemo(() => rowTargets(item, data?.drafts || []), [item, data]);
  const serverOffsetMs = data?.now ? Date.now() - Date.parse(data.now) : 0;
  const done = () => { forget(draftsKey(offer.contactId)); dl.reload(); onChanged?.(offer); };
  const pane = usePane({ item, targets, bodies, onDone: done });
  const convo = { item, targets, sendsEnabled: Boolean(data?.sendsEnabled), serverOffsetMs, onDone: done, fb: pane.fb, taught: pane.coach?.taught || [], bot: pane.timeline?.bot || null };
  const shown = pane.side.offer || offer;
  // The row's item is about the row's house: its pass time only when that
  // house can pass by itself, and its yes and "Send terms" only while that
  // house is the one open (another of theirs can be picked beside it).
  const rowNeed = need?.passAt && !passAtOf(need, offer) ? { ...need, passAt: null } : need;
  const ownNeed = shown.id === offer.id ? rowNeed : null;
  const yes = saidYes(shown, ownNeed);
  const [enriching, setEnriching] = useState(false);
  const [deletingId, setDeletingId] = useState(null);   // the offer "Delete this offer…" asked about
  const deleted = (o) => {
    setDeletingId(null);
    // Another of their offers went: back to the row's own.
    if (o.id !== offer.id) pane.setOfferId(offer.id);
    else onDeleted?.(o);
  };
  return (
    <>
      <ContactPane pane={pane} item={item} targets={targets} convo={convo} label="The offer you're working" rowOfferId={offer.id}
        // Below laptop width the page around it may not set a height: never taller than the screen, so the thread scrolls and the reply box stays.
        className="flex-1 max-lg:max-h-[calc(100dvh-8rem)]"
        onStatusChanged={onStatusChanged} onDeal={onDeal} settings={settings} bodies={bodies} onDone={done}
        need={rowNeed} held={offer.heldReply || null}
        // Not beside "Check the price" or "Price this house": Send is in the form they open.
        lead={offer.contactId && !draftButton(shown, settings) && (
          <button type="button" className={yes ? BTN_PRIMARY : BTN} onClick={() => onSend?.(shown)} title="Text or email the offer documents">
            <Send size={13} /> {sendLabel(ownNeed)}
          </button>
        )}
        moreItems={[
          ...(onDetails ? [{ key: "details", label: "Details: documents, PSA, contract", icon: <FileText size={13} />, onSelect: () => onDetails(offer) }] : []),
          ...(offer.contactId ? [{ key: "enrich", label: "AI enrichment: fill in their GHL fields", icon: <Sparkles size={13} />, onSelect: () => setEnriching(true) }] : []),
          { key: "delete", label: shown.status === "draft" ? "Delete this draft…" : "Delete this offer…", icon: <Trash2 size={13} />, danger: true, onSelect: () => setDeletingId(shown.id) },
        ]}
        panel={deletingId === shown.id && <DeleteOfferConfirm offer={shown} onClose={() => setDeletingId(null)} onDeleted={deleted} />} />
      {enriching && <EnrichModal contactId={offer.contactId} contactName={offer.contactName} defaultType="agent" onClose={() => setEnriching(false)} />}
    </>
  );
}
