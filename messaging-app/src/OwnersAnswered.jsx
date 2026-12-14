// OwnersAnswered.jsx — the Luxury page's "Owners who answered" strip
// (2026-11-24). A homeowner who answers a lot text is Matt's call: he prices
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
import { PhoneCall } from "lucide-react";
import { shortMoney } from "@shared/deal-pulse.js";
import { SELLER_READS } from "@shared/seller-leads.js";
import { getAnsweredLotOwners } from "./api.js";
import ContactLink from "./ContactLink.jsx";
import { ago } from "./ui.jsx";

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

/** The strip itself, from the rows (exported for the test). Nothing when no one is waiting. */
export function OwnersAnsweredStrip({ owners = [], more = 0, onTrack = null }) {
  const [filter,setFilter] = useState("all");
  const groups = [["all","All replies",()=>true],["number","Named a price",o=>o.said?.kind==="number"],["call","Calls",o=>o.said?.kind==="call" || o.said?.call],["read","Worth a read",o=>!o.said],["no","Declined",o=>o.said?.kind==="no"]];
  const visible=owners.filter(groups.find(([key])=>key===filter)[2]);
  if (!owners.length) return null;
  return (
    <details aria-label="Owners who answered" className="mb-4 rounded-xl border border-slate-200 bg-white px-4 py-3">
      <summary>
      <div className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-amber-900">
        <PhoneCall size={15} aria-hidden="true" />
        <span>Owners who answered · {owners.length}{more > 0 ? "+" : ""}</span>
        <span className="font-normal text-amber-800">review replies</span>
        {more > 0 && (
          <span className="font-normal text-amber-800" title="The list shows the newest 50 answers from the last 60 days">
            · showing the newest {owners.length}; up to {more} more answered earlier
          </span>
        )}
      </div>
      </summary>
      <div className="sf-tabs mt-3">{groups.map(([key,label,test])=><button key={key} type="button" aria-pressed={key===filter} onClick={()=>setFilter(key)}>{label} · {owners.filter(test).length}</button>)}</div>
      <ul className="mt-2 flex max-h-64 flex-wrap gap-2 overflow-auto">
        {visible.map((o) => {
          const said = saidLabel(o.said);
          return (
            <li key={o.contactId} className="flex min-w-0 items-center gap-1.5 rounded-full border border-amber-200 bg-white px-3 py-1 text-sm text-slate-700">
              <ContactLink contactId={o.contactId} name={o.name || o.street || "Lot owner"} party="owner" className="font-medium text-slate-900" />
              {o.name && o.street && <span className="truncate text-slate-500">{o.street}</span>}
              {said && <span className="whitespace-nowrap text-xs font-medium text-amber-900">{said}</span>}
              <span className="whitespace-nowrap text-xs text-slate-400">{ago(o.at)}{o.replies > 1 ? ` · ${o.replies} texts` : ""}</span>
              {onTrack && (
                <button type="button" onClick={() => onTrack(o)} aria-label={`Track ${o.name || o.street || "this owner"} as an interested seller`}
                  className="whitespace-nowrap rounded-full border border-teal-700 px-2 text-xs font-medium text-teal-800 hover:bg-teal-50">Track</button>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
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
