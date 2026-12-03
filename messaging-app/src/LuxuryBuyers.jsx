// LuxuryBuyers.jsx — the Luxury page's Buyers tab, the parts of its own
// (2026-12-01; Dispositions.jsx lane="luxury" is the table). Kept apart from
// Dispositions so they render without the map (leaflet needs a window).
//
//   LuxuryBuyBoxCell   why a buyer is on the lot list, then their buy box as
//                      a lot buyer reads it (shared/luxury-buyers.js).
//   BuildersFoundTable the builders the lot finder found off the new builds
//                      that sold in a pocket, who aren't in the buyer book
//                      yet (the table lived on the Lots tab from 2026-11-23).
//                      Luxury → Buyers shows them under the book, so the
//                      whole list of who we could sell a lot to is on one
//                      page: the buyers we have, then the builders still
//                      being looked up.
//
// A builder with their own number is imported into the book by the daily run
// (ghl-broker/lot-finder.js, dry until OUTREACH_IMPORTS_ENABLED) and shows in
// the table with what they built; here are the rest, with why.

import React from "react";
import { AGENT_NOT_BUYER, LUXURY_WHY, buildersNotInBook, luxuryBuyBox, luxuryBuyerFit } from "@shared/luxury-buyers.js";

const money = (n) => (n > 0 ? (n >= 1000000 ? `$${(n / 1000000).toFixed(2).replace(/\.?0+$/, "")}M` : `$${Math.round(n / 1000)}k`) : "—");
const SOURCE = { lni: "contractor registry", trace: "skip trace", county: "county record", permit: "building permit" };

/** builderStatus(row) → one phrase on where the lookup stands. */
export function builderStatus(b = {}) {
  const d = b.doc || {};
  if (b.status === "imported") return "In the buyer book";
  if (b.status === "skipped") return "Skipped";
  if (d.reach === "agent_retired") return "Listing agent retired; builder's own number still to find";
  if (b.status === "no_phone") return d.builderContact?.entity ? "Found the company, no number yet" : "No builder number yet";
  if (!d.builderContact) return "Looking up the builder";
  return "Found";
}

export function BuildersFoundTable({ builders = [] }) {
  const rows = buildersNotInBook(builders);
  if (!rows.length) return null;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <h3 className="mb-1 text-sm font-bold text-slate-800">Builders found in the pockets, not in the book yet ({rows.length})</h3>
      <p className="mb-2 text-[11px] text-slate-500">
        Off the new builds that sold in each pocket, and (with Builders from county deeds on) the companies that bought a lot there. Only the builder, by their own number, goes into the buyer book: the contractor registry when the listing names them, the county's sale record for the company behind an unnamed build, the general contractor on the house's building permit, a skip trace on a one-off LLC's mailing address. The listing agent is kept as a reference and never texted as a buyer.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[40rem] text-sm">
          <thead><tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <th className="pb-1 pr-2">New build</th><th className="pb-1 pr-2">Sold for</th><th className="pb-1 pr-2">Lot</th><th className="pb-1 pr-2">Lot bought</th><th className="pb-1 pr-2">Builder</th><th className="pb-1 pr-2">Where it stands</th>
          </tr></thead>
          <tbody>
            {rows.map((b) => {
              const d = b.doc || {};
              const who = d.builderContact?.entity || d.builder || "";
              return (
                <tr key={b.builderKey} className="border-t border-slate-100">
                  <td className="py-1 pr-2">{String(d.address || "").split(",")[0]}{d.exitDate ? ` · ${d.exitDate.slice(0, 7)}` : ""}{b.pocketId ? <span className="text-slate-500"> · {b.pocketId}</span> : null}</td>
                  <td className="py-1 pr-2 tabular-nums">{d.kind === "lot_buy" ? <span className="text-slate-500">building now</span> : money(d.builderExit?.price || d.exitPrice)}</td>
                  <td className="py-1 pr-2 tabular-nums">{d.lotSqft ? d.lotSqft.toLocaleString("en-US") : "—"}</td>
                  <td className="py-1 pr-2 tabular-nums">{d.priorLotPrice ? `${money(d.priorLotPrice)}${d.priorLotDate ? ` (${d.priorLotDate.slice(0, 7)})` : ""}` : "—"}</td>
                  <td className="py-1 pr-2">{who ? <><span className="font-semibold">{who}</span>{d.builderContact?.principal ? ` · ${d.builderContact.principal}` : ""}{SOURCE[d.builderContact?.source] ? <span className="text-slate-500"> ({SOURCE[d.builderContact.source]})</span> : null}</> : <span className="text-slate-400">unnamed build</span>}</td>
                  <td className="py-1 pr-2 text-slate-700">{builderStatus(b)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------- luxury: the buy box as a lot buyer reads it ---------------- */

const WHY_CLS = { sold_build: "bg-violet-100 text-violet-800", builds: "bg-emerald-100 text-emerald-800", land_box: "bg-sky-100 text-sky-800", said_builds: "bg-emerald-50 text-emerald-700", said_land: "bg-sky-50 text-sky-700", said_builder: "bg-emerald-50 text-emerald-700" };

/**
 * Why they're on the lot list (shared/luxury-buyers.js luxuryBuyerFit), then
 * the buy box as a lot buyer reads it: the lot they need, the band, the kinds,
 * what rules a lot out. "Whole book" rows with no evidence show the plain box.
 */
export function LuxuryBuyBoxCell({ inv = {} }) {
  const lux = inv.lux || luxuryBuyerFit(inv);
  const box = luxuryBuyBox(inv);
  return (
    <>
      {(lux.why.length > 0 || lux.agent) && (
        <div className="mb-0.5 flex flex-wrap gap-1">
          {lux.why.map((k) => <span key={k} className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${WHY_CLS[k] || "bg-slate-100 text-slate-600"}`}>{LUXURY_WHY[k]}</span>)}
          {lux.refuses && <span className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-700" title="They said mobile homes only">won't take a lot</span>}
          {lux.agent && <span className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-700" title={lux.agent}>{AGENT_NOT_BUYER}</span>}
        </div>
      )}
      {box.length > 0
        ? <div className="truncate text-slate-900" title={box.join(" · ")}>{box.join(" · ")}</div>
        : <div className="text-xs text-amber-700">no buy box yet: what lot, where, what band</div>}
    </>
  );
}
