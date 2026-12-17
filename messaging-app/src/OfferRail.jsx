// OfferRail.jsx — the Offers list, narrowed to a column down the left while an
// offer is open in the split: the rows the list was showing, in its order.
// Street, agent, our number, its status and its next step (offer-place.js).

import React, { useEffect, useRef } from "react";
import { fmtMoney } from "@shared/offer-calc.js";
import { nextStep, statusWord } from "./offer-place.js";
import NextStep, { StatusWord } from "./NextFollowUp.jsx";
import { Star } from "lucide-react";
import { starOf } from "./StarButton.jsx";

const street = (o) => String(o?.address || "No address yet").split(",")[0];

/** <OfferRail rows selectedId onSelect ctx /> — ctx: { now, settings } */
export default function OfferRail({ rows = [], selectedId = null, onSelect, ctx = {} }) {
  const box = useRef(null);
  // Keep the open row in view as J/K walk the list.
  useEffect(() => {
    const el = box.current?.querySelector?.('[aria-current="true"]');
    el?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);
  return (
    <nav aria-label="Offers" className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
      <ul ref={box} className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto">
        {rows.map((o) => {
          const on = o.id === selectedId;
          return (
            <li key={o.id}>
              <button type="button" onClick={() => onSelect?.(o.id)} aria-current={on ? "true" : undefined}
                className={`block w-full px-3 py-2.5 text-left ${on ? "bg-blue-50" : "hover:bg-slate-50"}`}>
                <span className="flex items-baseline justify-between gap-2">
                  <span className={`min-w-0 truncate text-sm ${on ? "font-semibold text-slate-900" : "font-medium text-slate-800"}`} title={o.address || undefined}>
                    {starOf(o)?.on && <Star size={12} fill="currentColor" className="mr-1 inline align-[-1px] text-amber-600" aria-label="Starred" />}{street(o)}
                  </span>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-700">{Number(o.cashAmount) > 0 ? fmtMoney(Math.round(o.cashAmount)) : "—"}</span>
                </span>
                <span className="mt-1 flex items-center gap-2 text-xs text-slate-600">
                  <span className="min-w-0 truncate">{o.contactName || "No contact"}</span>
                  <span className="ml-auto shrink-0"><StatusWord word={statusWord(o, ctx)} /></span>
                </span>
                <span className="mt-1 flex flex-wrap gap-x-2 text-xs [&_.sf-auto]:text-xs"><NextStep step={nextStep(o, ctx)} /></span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
