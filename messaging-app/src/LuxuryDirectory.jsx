import React, { useState } from "react";
import ContactLink from "./ContactLink.jsx";
import { fmtMoney } from "@shared/offer-calc.js";
import { effectiveStatus, OFFER_STATUS } from "@shared/offer-status.js";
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

export function SellerDirectory({ offers, onOpen, opening, onAdvanced }) {
  const [q, search] = useState("");
  const [status, filter] = useState("");
  const groups = sellerGroups(offers, q, status);
  const statuses = [...new Set(offers.map(effectiveStatus))];
  return (
    <section className="lx" aria-label="Sellers with offers">
      <div className="lx-tools">
        <input
          type="search"
          placeholder="Search seller, address or amount"
          aria-label="Search sellers"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="Offer status" value={status} onChange={(e) => filter(e.target.value)}>
          <option value="">All statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {OFFER_STATUS[s]?.label || s}
            </option>
          ))}
        </select>
        <button onClick={onAdvanced}>All tools</button>
      </div>
      <p className="lx-count" aria-live="polite">
        {groups.length} seller{groups.length === 1 ? "" : "s"} · {groups.flat().length} offer
        {groups.flat().length === 1 ? "" : "s"}
      </p>
      <div className="sf-list">
        {!groups.length && (
          <p className="p-5">
            {offers.length
              ? "No matches. Try another name or status."
              : "Luxury offers will appear here by seller."}
          </p>
        )}
        {groups.map((rows) => {
          const first = rows[0];
          return (
            <article className="lx-seller" key={first.contactId || first.id}>
              <div className="lx-name">
                <ContactLink contactId={first.contactId} name={first.contactName || "Unknown seller"} />
                {rows.length > 1 && <small>{rows.length} offers</small>}
              </div>
              <div>
                {rows.map((o) => {
                  const s = OFFER_STATUS[effectiveStatus(o)];
                  return (
                    <button
                      className="lx-offer sf-item"
                      key={o.id}
                      data-offer-row={o.id}
                      onClick={() => onOpen(o)}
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
            </article>
          );
        })}
      </div>
    </section>
  );
}
