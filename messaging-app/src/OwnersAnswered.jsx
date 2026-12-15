// OwnersAnswered.jsx — the read of the owners who answered a lot text, the
// Luxury pill's count and the gist of what each said. The list itself is on
// Luxury → Sellers (LuxuryDirectory.jsx) since 2026-12-15; the strip that
// stood here (2026-11-24) is gone. A homeowner who answers a lot text is Matt's call: he prices
// every lot himself, and the Desk row that used to say "call now" is gone.
// This lists each owner who answered with no lot offer from him yet, newest
// first; a name opens their record. One read (GET /api/lot-finder/answered),
// made by the shell so the Luxury pill can count them: on app load it takes
// the broker's few-minute copy, coming into Luxury a fresh one. Nothing here
// sends anything.
//
// 2026-12-10 (audit UX10-F4): on Luxury's landing tab (Buyers) too, a count
// on the Luxury pill, the gist of what each owner said when the record holds
// it (the conversation's filing, a call; never their words), and past the
// route's 50, that more answered (50+: past the cap it is a ceiling).

import React, { useCallback, useEffect, useRef, useState } from "react";
import { shortMoney } from "@shared/deal-pulse.js";
import { SELLER_READS } from "@shared/seller-leads.js";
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

/**
 * <OwnersChip count plus onClick /> — beside the Luxury pill: how many owners
 * answered and wait on Matt (`plus`: more past the list's cap, so "50+"). A
 * click opens Luxury, where the strip is. Nothing when no one does.
 */
export function OwnersChip({ count, plus = false, onClick }) {
  if (!(count > 0)) return null;
  const n = `${count}${plus ? "+" : ""}`;
  return (
    <button type="button" onClick={onClick}
      title={`${n} owner${count === 1 && !plus ? "" : "s"} answered a lot text for review: show them`}
      aria-label={`Owners who answered: ${n}`}
      className="-ml-1 whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-200">
      <span className="hidden sm:inline">Owners · </span>{n}
    </button>
  );
}

/**
 * useAnsweredOwners(enabled, lane) → { owners, more, leads, total, plus, reload } — read once
 * when the shell mounts (the broker's few-minute copy, unless it opens on
 * Luxury) and fresh each time Matt comes into Luxury, never on a timer.
 * `total` counts the leads still waiting on his number with the rest.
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
  return { ...state, reload, total: state.owners.length + state.leads.filter((l) => l.stage === "new").length, plus: state.more > 0 };
}
