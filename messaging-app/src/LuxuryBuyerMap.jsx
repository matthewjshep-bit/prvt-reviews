// LuxuryBuyerMap.jsx — where each luxury buyer's focus is (Matt, 2026-12-03:
// "a map view… plot all of the different dispositions for luxury… so that I
// can easily click and see where their focus is"). One circle per place
// (shared/luxury-buyers.js buyerPlaces): a lot-finder pocket in violet, a
// city they buy in in blue, sized by how many of the buyers shown focus
// there. Clicking a place lists its buyers beside the map and narrows the
// table to it; clicking a name opens that buyer in the table.

import React, { useMemo } from "react";
import { MapContainer, TileLayer, CircleMarker, Tooltip } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { buyerPlaces, builtLine } from "@shared/luxury-buyers.js";

// Who to call first in a place: a builder who has built there, then the
// hottest tier, then the score.
const TIER_RANK = { vip: 0, active: 1, cold: 2 };
const strongest = (a, b) => (Boolean(b.built) - Boolean(a.built))
  || ((TIER_RANK[a.tier] ?? 3) - (TIER_RANK[b.tier] ?? 3))
  || ((Number(b.score) || 0) - (Number(a.score) || 0));

const COLORS = { pocket: { stroke: "#6d28d9", fill: "#8b5cf6" }, city: { stroke: "#1d4ed8", fill: "#3b82f6" } };

export default function LuxuryBuyerMap({ investors = [], pockets = [], picked = "", onPick, onOpenBuyer, height = 460 }) {
  const places = useMemo(() => buyerPlaces(investors, pockets), [investors, pockets]);
  const byId = useMemo(() => new Map(investors.map((i) => [i.contactId, i])), [investors]);
  const max = Math.max(1, ...places.map((p) => p.buyers.length));
  const on = places.find((p) => p.key === picked) || null;
  const unplaced = investors.filter((i) => !places.some((p) => p.buyers.includes(i.contactId))).length;
  return (
    <div className="grid gap-3 lg:grid-cols-[3fr_2fr]">
      <div className="overflow-hidden rounded-lg border border-slate-200">
        <MapContainer center={[47.62, -122.22]} zoom={11} scrollWheelZoom style={{ height, width: "100%" }}>
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {places.map((p) => {
            const sel = p.key === picked;
            const c = COLORS[p.kind];
            return (
              <CircleMarker key={p.key} center={[p.lat, p.lng]} radius={6 + Math.sqrt(p.buyers.length / max) * 20}
                eventHandlers={{ click: () => onPick?.(sel ? "" : p.key) }}
                pathOptions={{ color: c.stroke, weight: sel ? 3 : 1.5, fillColor: c.fill, fillOpacity: sel ? 0.7 : 0.35 }}>
                <Tooltip direction="top">
                  <b>{p.label}</b> {p.kind === "pocket" ? "(lot-finder pocket)" : ""}<br />
                  {p.buyers.length} buyer{p.buyers.length === 1 ? "" : "s"} focus here
                </Tooltip>
              </CircleMarker>
            );
          })}
        </MapContainer>
      </div>
      <div className="max-h-[460px] overflow-y-auto rounded-lg border border-slate-200 bg-white p-3">
        <div className="mb-2 flex flex-wrap gap-3 text-[11px] text-slate-500">
          <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-violet-500 align-middle" />lot-finder pocket</span>
          <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-blue-500 align-middle" />city they buy in</span>
        </div>
        {!on ? (
          <>
            <p className="text-sm text-slate-600">Click a circle to see who focuses there.</p>
            <ul className="mt-2 space-y-1 text-sm">
              {places.slice(0, 20).map((p) => (
                <li key={p.key}>
                  <button type="button" onClick={() => onPick?.(p.key)} className="text-left text-blue-700 hover:underline">
                    {p.label}{p.kind === "pocket" ? " (pocket)" : ""}
                  </button>
                  <span className="text-slate-500"> · {p.buyers.length}</span>
                </li>
              ))}
            </ul>
            {unplaced > 0 && <p className="mt-2 text-xs text-slate-500">{unplaced} buyer{unplaced === 1 ? " has" : "s have"} no pocket or city on record yet, so they aren't on the map.</p>}
          </>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-800">{on.label}{on.kind === "pocket" ? " pocket" : ""} · {on.buyers.length}</h4>
              <button type="button" onClick={() => onPick?.("")} className="text-xs text-slate-500 hover:underline">Show all places</button>
            </div>
            <ul className="mt-2 divide-y divide-slate-100">
              {on.buyers.map((id) => byId.get(id)).filter(Boolean).sort(strongest).map((i) => (
                <li key={i.contactId} className="py-1.5">
                  <button type="button" onClick={() => onOpenBuyer?.(i.contactId)} className="text-left text-sm font-semibold text-blue-700 hover:underline">
                    {i.name || "(no name)"}
                  </button>
                  {i.read?.fields?.company ? <span className="text-xs text-slate-500"> · {i.read.fields.company}</span> : null}
                  {i.tier ? <span className="ml-1 rounded bg-slate-100 px-1 text-[11px] text-slate-600">{i.tier}</span> : null}
                  {i.relationship === "opted_out" ? <span className="ml-1 rounded bg-red-50 px-1 text-[11px] text-red-700">opted out of texts</span> : null}
                  {i.built ? <div className="text-xs text-slate-600">{builtLine(i.built)}</div> : null}
                  <div className="text-xs text-slate-500">{[...new Set((i.markets?.cities || []).map((c) => c.replace(/-/g, " ")))].slice(0, 6).join(", ")}</div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
