// LuxuryLotToggle.jsx — put an offer in the luxury teardown lane, or take it
// out, without opening the editor (Matt, 2026-12-08: "a way to tag or
// indicate an offer as luxury … dont see this the companion or app").
//
// The lane is `asset.lane = "luxury"` on the offer (shared/asset-type.js), the
// same thing the editor's Luxury lot button and the Deals modal's checkbox
// set, saved through PATCH /api/offers/:id/asset. Once on, the offer leaves the
// agent book for the Luxury page (Offers, Deals), goes to the buyers who build,
// and opens in the lot analyzer. Nothing is sent and nothing is re-priced.
//
// Only for a house: land already goes to builders, and the other kinds never
// carry the lane (normalizeAsset drops it).

import React, { useState } from "react";
import { assetOf, LUXURY_LANE } from "@shared/asset-type.js";
import { setOfferAsset } from "./api.js";
import { announceOffer } from "./offer-sync.js";
import { repickLine } from "./DealKind.jsx";

/**
 * luxuryToggle(offer) → { on, next } | null
 *   `on` is whether it's in the lane now; `next` is the body that flips it.
 *   null when the offer is a kind the lane can't go on.
 */
export function luxuryToggle(offer = {}) {
  const a = assetOf(offer);
  if (a && a.type !== "sfr") return null;
  const on = a?.lane === LUXURY_LANE;
  return { on, next: { type: "sfr", land: "", lane: on ? "" : LUXURY_LANE } };
}

export default function LuxuryLotToggle({ offer, onUpdated = null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const t = offer?.id ? luxuryToggle(offer) : null;
  if (!t) return null;

  async function flip() {
    setError(""); setNote(""); setBusy(true);
    try {
      const r = await setOfferAsset(offer.id, t.next);
      if (r?.offer) { onUpdated?.(r.offer); announceOffer(r.offer); }
      setNote(repickLine(r?.repick));
    } catch (e) { setError(e.message || "Couldn't save"); } finally { setBusy(false); }
  }

  const cls = t.on
    ? "border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100"
    : "border-dashed border-slate-300 text-slate-600 hover:border-slate-400 hover:text-slate-900";
  return (
    <>
      <button type="button" aria-pressed={t.on} disabled={busy} onClick={flip}
        title={t.on
          ? "In the luxury lane: listed on the Luxury page and sold to the buyers who build. Click to take it out."
          : "Put it in the luxury lane: a teardown lot, priced by the lot and sold to the buyers who build. Nothing sends."}
        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold disabled:opacity-60 ${cls}`}>
        {busy ? "Saving…" : t.on ? "Luxury lot ✓" : "+ Luxury lot"}
      </button>
      {error && <span role="alert" className="text-xs text-rose-700">{error}</span>}
      {note && <span role="status" className="text-xs font-medium text-amber-800">{note}</span>}
    </>
  );
}
