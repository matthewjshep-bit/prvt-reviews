// OfferTypePick.jsx — an offer's type, in the editor's header: Agent, Direct
// to seller or Luxury (shared/offer-type.js). The app works it out from the
// contact; this is where you say otherwise. It is a label for the Offers
// page's filter: choosing one changes no price, text or lane.

import React, { useEffect, useState } from "react";
import { OFFER_TYPES, OFFER_TYPE_LABEL } from "@shared/offer-type.js";
import { getOfferType, setOfferType } from "./api.js";
import { announceOffer } from "./offer-sync.js";

export const AUTO = "auto";

/** typeOptions(answer) → [{ value, label }]: "Automatic" names what it works out to. */
export function typeOptions(answer = null) {
  const auto = answer?.auto && OFFER_TYPE_LABEL[answer.auto] ? `Automatic (${OFFER_TYPE_LABEL[answer.auto]})` : "Automatic";
  return [{ value: AUTO, label: auto }, ...OFFER_TYPES.map((value) => ({ value, label: OFFER_TYPE_LABEL[value] }))];
}
/** What the picker shows as chosen: the hand mark, or Automatic. */
export const pickedType = (answer = null) => (answer?.set?.value && OFFER_TYPES.includes(answer.set.value) ? answer.set.value : AUTO);

/** The picker from its read (exported for the test). */
export function TypeSelect({ answer = null, busy = false, error = "", onPick }) {
  return (
    <label className="inline-flex shrink-0 items-center gap-1.5 text-xs text-slate-600" title={answer?.why ? `Type: ${answer.why}` : undefined}>
      Type
      <select className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-900" value={pickedType(answer)}
        disabled={busy || !answer} onChange={(e) => onPick?.(e.target.value)} aria-label="Offer type">
        {typeOptions(answer).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {error && <span role="alert" className="text-red-700">{error}</span>}
    </label>
  );
}

/** <OfferTypePick offerId onUpdated /> — reads the type and saves a pick. */
export default function OfferTypePick({ offerId, onUpdated = null }) {
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setAnswer(null);
    if (offerId) getOfferType(offerId).then((r) => { if (live) setAnswer(r); }).catch(() => { if (live) setError("Couldn't read the type"); });
    return () => { live = false; };
  }, [offerId]);
  if (!offerId) return null;
  async function pick(value) {
    setBusy(true); setError("");
    try {
      const r = await setOfferType(offerId, value);
      setAnswer(r);
      if (r?.offer) { onUpdated?.(r.offer); announceOffer(r.offer); }
    } catch (e) { setError(e.message || "Couldn't save"); } finally { setBusy(false); }
  }
  return <TypeSelect answer={answer} busy={busy} error={error} onPick={pick} />;
}
