// OwnersAnswered.jsx — the read of the owners who answered a lot text, the
// Luxury pill's count and the gist of what each said. The list itself is
// Luxury → Sellers (LuxuryDirectory.jsx). One read (GET
// /api/lot-finder/answered), made by the shell so the pill can count: on app
// load it takes the broker's few-minute copy, coming into Luxury a fresh one.
// Nothing here sends anything.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { shortMoney } from "@shared/deal-pulse.js";
import { SELLER_READS, sellersWaiting } from "@shared/seller-leads.js";
import { getAnsweredLotOwners } from "./api.js";

/**
 * saidLabel(said) → the gist as a word or two ("said no", "named $2.4M",
 * "called"), or "" when unknown. A number named before their newest answer
 * reads "named $2.4M earlier" ("called; named $2.4M earlier" after a call).
 */
export function saidLabel(said) {
  if (!said) return "";
  if (said.kind === "no") return "said no";
  if (said.kind === "number") {
    const named = Number(said.amount) > 0 ? `named ${shortMoney(said.amount)}` : "named a number";
    if (!said.earlier) return named;
    return `${said.call ? "called; " : ""}${named} earlier`;
  }
  if (said.kind === "call") return "called";
  if (SELLER_READS[said.kind]) return SELLER_READS[said.kind];
  return "";
}

/** Someone whose answer nobody could place: not a no, not a number, not a call. */
export const worthARead = (owner) => !saidLabel(owner?.said);

/** What the count on the Luxury pill is, on hover. */
export const sellersChipTitle = (n) => `${n} seller${n === 1 ? "" : "s"} to talk to, make an offer to or follow up with today: show them`;

const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, his day

/**
 * useAnsweredOwners(enabled, lane) → { owners, more, leads, waiting, reload } — read once
 * when the shell mounts (the broker's few-minute copy, unless it opens on
 * Luxury) and fresh each time Matt comes into Luxury, never on a timer.
 * `waiting` is the sellers who need something from us (sellersWaiting).
 */
export function useAnsweredOwners(enabled, lane) {
  const [state, setState] = useState({ owners: [], more: 0, leads: [] });
  const load = useCallback((fresh) => getAnsweredLotOwners({ fresh })
    .then((r) => setState({ owners: Array.isArray(r?.owners) ? r.owners : [], more: Math.max(0, Number(r?.more) || 0), leads: Array.isArray(r?.leads) ? r.leads : [] }))
    .catch(() => {}), []);
  const inLuxury = lane === "luxury";
  const first = useRef(true);
  useEffect(() => {
    if (!enabled) return;
    if (first.current || inLuxury) load(inLuxury);
    first.current = false;
  }, [enabled, inLuxury]);   // eslint-disable-line react-hooks/exhaustive-deps
  const reload = useCallback(() => load(true), [load]);
  return { ...state, reload, waiting: sellersWaiting(state.leads, today()) };
}
