// UnderContract.jsx — the question every "Mark under contract" asks first: the
// open offer, its Details window, the offer form, and the bot's suggestion
// above the reply box. Its own file because all four draw it.

import React from "react";
import { BTN, BTN_PRIMARY } from "./ui.jsx";
import { underContractLines } from "./pane-model.js";

/**
 * <UnderContractConfirm offer settings busy onYes onClose /> — what marking
 * it under contract starts, said before it does (2026-12-16: one menu pick
 * queued texts to every buyer, and nothing on screen said so).
 */
export function UnderContractConfirm({ offer, settings = null, busy = false, onYes, onClose }) {
  const where = String(offer.address || "").split(",")[0] || "this house";
  return (
    <div role="group" aria-label={`Mark ${where} under contract`} className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2.5 text-sm text-slate-800">
      <div className="font-semibold text-slate-900">Is {where} under contract, signed by both sides?</div>
      <ul className="mt-1 list-inside list-disc space-y-0.5">{underContractLines(offer, settings).map((l) => <li key={l}>{l}</li>)}</ul>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={onYes}>{busy ? "Marking it…" : "Yes, mark under contract"}</button>
        <button type="button" className={BTN} disabled={busy} onClick={onClose}>Not yet</button>
      </div>
    </div>
  );
}
