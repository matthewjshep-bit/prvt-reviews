import React, { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { MapContainer, TileLayer, CircleMarker, Tooltip } from "react-leaflet";
import { fmtMoney } from "@shared/offer-calc.js";
import { directory, pretty, projectDate, selectBuilders } from "./builder-directory.js";
import ContactLink from "./ContactLink.jsx";
import { filterByStage, orderBuilders, stageCounts } from "@shared/luxury-tracker.js";
import { StageChips, StageNote, StagePicker, useLuxuryTracker } from "./LuxuryTracker.jsx";
import "./lux-directory.css";

function AreaMap({ areas, area, choose }) {
  const pins = areas.filter((p) => Number(p.lat) && Number(p.lng));
  if (!pins.length) return <p>No mapped neighborhoods in these results.</p>;
  return (
    <div className="lx-map">
      <MapContainer
        key={pins.map((p) => p.id).join("|")}
        bounds={pins.map((p) => [+p.lat, +p.lng])}
        boundsOptions={{ padding: [32, 32], maxZoom: 14 }}
        scrollWheelZoom={false}
        doubleClickZoom={false}
        style={{ height: 300, width: "100%" }}
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {pins.map((p) => (
          <CircleMarker
            key={p.id + String(p.id === area)}
            center={[+p.lat, +p.lng]}
            radius={area === p.id ? 14 : 10}
            pathOptions={{
              color: "white",
              weight: 2,
              fillColor: area === p.id ? "#bc5018" : "#08766c",
              fillOpacity: 1,
            }}
            eventHandlers={{ click: () => choose(p.id), dblclick: () => choose(p.id) }}
          >
            <Tooltip direction="top" permanent={area === p.id}>
              {p.name} · {p.count}
            </Tooltip>
          </CircleMarker>
        ))}
      </MapContainer>
      <small>
        Select a neighborhood to see its builders below. Pins mark area centers. Project addresses appear
        under each builder.
      </small>
    </div>
  );
}

// Luxury → Builders (Matt, 2026-12-14): builders by neighborhood, each with a
// disposition stage ("Reach out", "Sent a lot", "Working a deal"…) and a note.
// The stage is keyed by the row id: a contact id, or "entity:<name>" for a
// builder known only from public records.
export default function BuilderDirectory({ investors, projects, pockets, issue, onAdvanced, profile, tracker = null }) {
  const [stage, setStage] = useState("");
  const { entries, save, error } = useLuxuryTracker("builder", tracker);
  const [area, setArea] = useState("");
  const [q, search] = useState("");
  const [recorded, setRecorded] = useState(projects.length > 0 && investors.length > 0);
  const [map, setMap] = useState(false);
  const [open, expand] = useState("");
  const rows = useMemo(() => directory(investors, projects, pockets), [investors, projects, pockets]);
  const areas = useMemo(
    () =>
      [...new Set(rows.flatMap((r) => r.areas))]
        .map((id) => {
          const p = pockets.find((x) => x.id === id);
          return {
            ...p,
            id,
            name: p?.name || pretty(id),
            count: selectBuilders(rows, id, q, recorded).length,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    [rows, pockets, q, recorded],
  );
  const picked = selectBuilders(rows, area, q, recorded).map((r) => {
    const e = entries.get(r.id);
    return { ...r, stage: e?.stage || "new", note: e?.note || "" };
  });
  const counts = stageCounts("builder", picked);
  const shown = orderBuilders(filterByStage("builder", picked, stage));
  const keep = (r, patch) =>
    save(r.id, { stage: r.stage, note: r.note, label: { name: r.name, street: r.labels[0] || r.cities[0] || "" }, ...patch });
  const total = shown.reduce((n, r) => n + r.sites.length, 0);
  const choose = (id) => {
    setArea(id);
    expand("");
  };
  const reset = () => {
    choose("");
    search("");
  };
  return (
    <section className="lx" aria-label="Builders by area">
      <div className="lx-tools">
        <input
          type="search"
          placeholder="Search builder or project address"
          aria-label="Search builders"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="Neighborhood" value={area} onChange={(e) => choose(e.target.value)}>
          <option value="">All neighborhoods</option>
          {areas.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.count})
            </option>
          ))}
        </select>
        <button aria-pressed={map} onClick={() => setMap(!map)}>
          {map ? "Hide map" : "Map"}
        </button>
      </div>
      <StageChips side="builder" counts={counts} value={stage} onChange={setStage}
        extra={[{ key: "inplay", label: "Working with us", count: counts.inplay }]} />
      {error && <p role="alert" className="text-amber-800">{error}</p>}
      {issue && (
        <p role="alert" className="text-amber-800">
          {issue}
        </p>
      )}
      {map && <AreaMap areas={areas} area={area} choose={choose} />}
      <div className="lx-count">
        <span aria-live="polite">
          {shown.length} {recorded ? (shown.length === 1 ? "builder" : "builders") : "builders & buyers"} ·{" "}
          {total} project record{total === 1 ? "" : "s"}
        </span>
        <label>
          <input type="checkbox" checked={recorded} onChange={(e) => setRecorded(e.target.checked)} /> With
          projects only
        </label>
        {(area || q || stage) && <button onClick={() => { reset(); setStage(""); }}>Clear filters</button>}
      </div>
      <div className="sf-list">
        {!shown.length && <p className="p-5">No builders match this view.</p>}
        {shown.map((r) => {
          const first = r.sites[0],
            active = open === r.id;
          const places = area
            ? [areas.find((p) => p.id === area)?.name]
            : r.labels.length
              ? r.labels
              : r.cities;
          return (
            <article key={r.id} className="lx-brow">
              <button
                className="lx-builder sf-item"
                aria-expanded={active}
                onClick={() => expand(active ? "" : r.id)}
              >
                <span>
                  <strong>{r.name}</strong>
                  <small>{r.inv ? r.inv.phone || r.inv.email || "View contact" : "Research only"}</small>
                </span>
                <span>
                  {places.slice(0, 2).join(", ") || "Area unknown"}
                  {places.length > 2 && " +" + (places.length - 2)}
                </span>
                <span>
                  {first ? (
                    <>
                      <strong>
                        {r.sites.length} project{r.sites.length === 1 ? "" : "s"}
                      </strong>
                      <small>{first.address?.split(",")[0]}</small>
                    </>
                  ) : (
                    "No linked projects"
                  )}
                </span>
                <ChevronDown size={16} aria-hidden="true" className={active ? "lx-open" : ""} />
              </button>
              <div className="lx-track">
                <StagePicker side="builder" value={r.stage} label={`Stage for ${r.name}`} onChange={(v) => keep(r, { stage: v })} />
                <StageNote value={r.note} label={`Note for ${r.name}`} onSave={(note) => keep(r, { note })} />
              </div>
              {active && (
                <div className="lx-detail">
                  {r.inv && (
                    <ContactLink contactId={r.id} party="investor" name="Open contact" className="lx-name" />
                  )}
                  {!!r.criteria.length && <p>Buying criteria · {r.criteria.join(" · ")}</p>}
                  {!!r.cities.length && <p>Markets on file · {r.cities.join(", ")}</p>}
                  {r.sites.map((s) => {
                    const lot = s.kind === "lot_buy",
                      price = s.builderExit?.price || s.exitPrice;
                    return (
                      <div className="lx-site" key={s.key}>
                        <span>
                          <strong>{s.address || s.label}</strong>
                          <small>
                            {[
                              s.label,
                              s.builderContact?.entity || s.builder,
                              s.lotSqft && Number(s.lotSqft).toLocaleString("en-US") + " sq ft lot",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        </span>
                        <span>
                          {lot ? "Lot purchase" : "New build sold"} {projectDate(s).slice(0, 7)}
                          <small>
                            {[
                              !lot && price && fmtMoney(price) + " sale",
                              s.priorLotPrice && fmtMoney(s.priorLotPrice) + " lot",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        </span>
                      </div>
                    );
                  })}
                  {r.inv && (
                    <details>
                      <summary>Profile &amp; buying criteria</summary>
                      {profile(r.inv)}
                    </details>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
      {onAdvanced && <button type="button" className="lx-quiet" onClick={onAdvanced}>Full buyer book</button>}
    </section>
  );
}
