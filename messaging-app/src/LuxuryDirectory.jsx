// LuxuryDirectory.jsx — Luxury → Sellers, where the Luxury page opens (Matt,
// 2026-12-14: "Let's just open up Luxury and default to sellers… keep track of
// the sellers who have responded to us"). One row per seller: the owners who
// answered a lot text (GET /api/lot-finder/answered), the sellers with a
// luxury offer, and anyone Matt gave a stage, each with a stage dropdown
// ("Talk to them", "Interested"…) and a note. Rules in shared/luxury-tracker.js.

import React, { useState } from "react";
import ContactLink from "./ContactLink.jsx";
import { fmtMoney } from "@shared/offer-calc.js";
import { effectiveStatus, OFFER_STATUS } from "@shared/offer-status.js";
import { sellerRows, filterByStage, orderSellers, stageCounts } from "@shared/luxury-tracker.js";
import { StageChips, StageNote, StagePicker, useLuxuryTracker } from "./LuxuryTracker.jsx";
import { saidLabel } from "./OwnersAnswered.jsx";
import { ago } from "./ui.jsx";
import "./lux-directory.css";

const matches = (q, ...fields) => fields.join(" ").toLowerCase().includes(q.trim().toLowerCase());
const date = (o) => o.statusAt || o.updatedAt || o.createdAt || "";
const priority = (o) =>
  o.isCurrent === false || o.retired
    ? 3
    : ({ countered: 0, accepted: 0, sent: 1, no_response: 1, draft: 2, new: 2 }[effectiveStatus(o)] ?? 3);

export function sellerGroups(offers, query, status) {
  const groups = new Map();
  for (const o of offers) {
    const id = o.contactId || "unknown-" + o.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(o);
  }
  const order = (a, b) => priority(a) - priority(b) || date(b).localeCompare(date(a));
  return [...groups.values()]
    .map((rows) =>
      rows
        .filter(
          (o) =>
            (!status || effectiveStatus(o) === status) &&
            matches(query, o.address, o.contactName, o.cashAmount),
        )
        .sort(order),
    )
    .filter((rows) => rows.length)
    .sort((a, b) => order(a[0], b[0]));
}

// `onBoard`: the Interested sellers board's leads (InterestedSellers.jsx, atop
// this list), left out here so nobody shows twice. `onTrack(owner)` puts an
// owner who answered on that board, like the strip's Track button.
export function SellerDirectory({ offers = [], owners = [], more = 0, onBoard = [], onTrack = null, onOpen, opening, onAdvanced, tracker = null }) {
  const [q, search] = useState("");
  const [stage, setStage] = useState("");
  const [tracking, setTracking] = useState("");
  const { entries, save, error } = useLuxuryTracker("seller", tracker);
  const boarded = new Set(onBoard.map((l) => l.contactId).filter(Boolean));
  const track = async (r) => {
    setTracking(r.contactId);
    try { await onTrack({ contactId: r.contactId, street: r.street, name: r.name }); } finally { setTracking(""); }
  };
  const rows = sellerRows({ owners, offers, tracker: [...entries.values()] }).filter((r) => !boarded.has(r.contactId)).filter((r) =>
    !q.trim() || matches(q, r.name, r.street, ...r.offers.flatMap((o) => [o.address, o.contactName, o.cashAmount])));
  const counts = stageCounts("seller", rows);
  const shown = orderSellers(filterByStage("seller", rows, stage));
  const order = (a, b) => priority(a) - priority(b) || date(b).localeCompare(date(a));
  const keep = (r, patch) => save(r.key, { stage: r.stage, note: r.note, label: { name: r.name, street: r.street }, ...patch });
  return (
    <section className="lx" aria-label="Sellers">
      {!!boarded.size && <h2 className="lx-listhead">Everyone else</h2>}
      <div className="lx-tools">
        <input
          type="search"
          placeholder="Search seller, address or amount"
          aria-label="Search sellers"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        <button onClick={onAdvanced}>All offer tools</button>
      </div>
      <StageChips side="seller" counts={counts} value={stage} onChange={setStage} />
      {error && <p role="alert" className="text-amber-800">{error}</p>}
      <p className="lx-count" aria-live="polite">
        {shown.length} seller{shown.length === 1 ? "" : "s"}
        {more > 0 && <span title="The answered list holds the newest 50 from the last 60 days"> · up to {more} more answered earlier</span>}
      </p>
      <div className="sf-list">
        {!shown.length && (
          <p className="p-5">
            {rows.length || q ? "No sellers here. Try another stage or search." : "Owners who answer and sellers with a luxury offer will appear here."}
          </p>
        )}
        {shown.map((r) => {
          const said = saidLabel(r.said);
          const list = [...r.offers].sort(order);
          return (
            <article className="lx-seller lx-tracked" key={r.key}>
              <div className="lx-who">
                {r.contactId ? (
                  <ContactLink contactId={r.contactId} party="owner" name={r.name || r.street || "Unknown seller"} className="lx-name" />
                ) : (
                  <strong>{r.name || "Unknown seller"}</strong>
                )}
                <small>
                  {[r.name && r.street, r.answeredAt && `answered ${ago(r.answeredAt)}${r.replies > 1 ? ` · ${r.replies} texts` : ""}`, said]
                    .filter(Boolean).join(" · ") || (r.at ? `updated ${ago(r.at)}` : "")}
                </small>
              </div>
              <div className="lx-track">
                {onTrack && r.answeredAt && r.contactId && (
                  <button type="button" className="lx-trackbtn" onClick={() => track(r)} aria-busy={tracking === r.contactId}
                    aria-label={`Track ${r.name || r.street || "this owner"} as an interested seller`}>
                    {tracking === r.contactId ? "…" : "Track"}
                  </button>
                )}
                <StagePicker side="seller" value={r.stage} label={`Stage for ${r.name || r.street || "seller"}`}
                  onChange={(v) => keep(r, { stage: v })} />
                <StageNote value={r.note} label={`Note for ${r.name || r.street || "seller"}`} onSave={(note) => keep(r, { note })} />
              </div>
              {!!list.length && (
                <div className="lx-offers">
                  {list.map((o) => {
                    const s = OFFER_STATUS[effectiveStatus(o)];
                    return (
                      <button
                        className="lx-offer sf-item"
                        key={o.id}
                        data-offer-row={o.id}
                        onClick={() => onOpen?.(o)}
                        aria-busy={opening === o.id}
                      >
                        <span>
                          <strong>{o.address || "Address missing"}</strong>
                          <small>
                            {o.retired ? "Retired · " : o.supersededBy ? "Replaced · " : ""}
                            {date(o).slice(0, 10)}
                          </small>
                        </span>
                        <strong>{Number(o.cashAmount) > 0 ? fmtMoney(o.cashAmount) : "Unpriced"}</strong>
                        <span className={"lx-badge " + (s?.cls || "")}>{s?.label || effectiveStatus(o)}</span>
                        <span aria-hidden="true">{opening === o.id ? "…" : "›"}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
