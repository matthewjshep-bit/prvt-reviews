import React, { useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import { GATES, resolveChecklist, dueWords, plainItem } from "@shared/deal-checklist.js";
import { OWNER_KEYS, OWNER_LABEL, partyName } from "@shared/deal-parties.js";
import { updateDealChecklist } from "./api.js";
import { DEAL_OVER } from "./deal-words.js";
import { BTN } from "./ui.jsx";

const DUE_CLS = {
  overdue: "bg-rose-100 text-rose-800",
  due_soon: "bg-amber-100 text-amber-900",
  open: "bg-slate-100 text-slate-700",
  later: "bg-slate-100 text-slate-700",
  done: "bg-emerald-50 text-emerald-800",
};
const ownerLabel = (k) => plainItem(OWNER_LABEL[k] || k);

/**
 * The closing to-do list (shared/deal-checklist.js): what's open now, soonest
 * first, with what comes at a later stage and what's done folded under it.
 * Who owes it, by when. `actions` puts the thing that finishes an item on its
 * own line: { [item id]: { label, onClick } | { label, href } }.
 */
export default function DealTimeline({ offer, parties = {}, actions = {}, onUpdated }) {
  const deal = offer.deal;
  const c = resolveChecklist(deal);
  const [adding, setAdding] = useState(null); // null | { label, owner, due }
  const [editDate, setEditDate] = useState(null); // item id
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function edit(body) {
    setError(""); setBusy(true);
    try {
      const r = await updateDealChecklist(offer.id, body);
      if (r?.offer) onUpdated(r.offer);
      return r;
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  const ownerName = (k) => (k === "us" ? "Us" : partyName(parties[k]) || ownerLabel(k));
  const open = c.items.filter((i) => !i.done && i.state !== "later")
    .sort((a, b) => (a.dueDays ?? 9999) - (b.dueDays ?? 9999));
  const later = c.items.filter((i) => i.state === "later");
  const done = c.items.filter((i) => i.done);
  // Once the deal has closed or fallen through nothing on the list is owed, so
  // nothing on it is late.
  const ended = DEAL_OVER.has(deal.stage);

  const line = (it) => {
    const label = plainItem(it.label);
    const act = it.done || ended ? null : actions[it.id];
    return (
      <li key={it.id} className="group flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2">
        <button type="button" disabled={busy} aria-label={it.done ? `Mark "${label}" not done` : `Mark "${label}" done`}
          onClick={() => edit({ id: it.id, done: !it.done })}
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border-2 transition-colors
            ${it.done ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-400 hover:border-blue-500"}`}>
          {it.done && <Check size={12} strokeWidth={3} />}
        </button>
        <span className={`min-w-[8rem] flex-1 text-sm ${it.done ? "text-slate-500 line-through" : "text-slate-800"}`}>
          {label}
          <span className="block text-xs text-slate-500">{ownerName(it.owner)}{it.note ? ` · ${it.note}` : ""}</span>
        </span>
        {act && (act.href
          ? <a className={BTN} href={act.href} target="_blank" rel="noreferrer">{act.label}</a>
          : <button type="button" className={BTN} onClick={act.onClick}>{act.label}</button>)}
        {editDate === it.id ? (
          <input type="date" autoFocus defaultValue={it.dueYmd} disabled={busy} aria-label={`Due date for ${label}`}
            onBlur={(e) => { setEditDate(null); if (e.target.value !== it.dueYmd) edit({ id: it.id, due: e.target.value }); }}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setEditDate(null); }}
            className="w-36 shrink-0 rounded-md border border-slate-300 px-1.5 py-0.5 text-xs" />
        ) : it.done || ended ? null : (
          <button type="button" onClick={() => setEditDate(it.id)} title="Change the date"
            className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ${DUE_CLS[it.state]}`}>
            {dueWords(it) || "set a date"}
          </button>
        )}
        <button type="button" disabled={busy} title="Remove from this deal" aria-label={`Remove "${label}" from this deal`}
          onClick={() => window.confirm(`Remove "${label}" from this deal's list?`) && edit({ id: it.id, remove: true })}
          className="shrink-0 rounded p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-700 lg:opacity-0 lg:focus:opacity-100 lg:group-hover:opacity-100">
          <Trash2 size={13} />
        </button>
      </li>
    );
  };
  const folded = (title, items) => items.length > 0 && (
    <details className="border-t border-slate-100 first:border-t-0">
      <summary className="px-3 py-2 text-xs font-semibold text-slate-600">{title} {items.length}</summary>
      <ul className="divide-y divide-slate-100 border-t border-slate-100">{items.map(line)}</ul>
    </details>
  );

  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold text-slate-900">{ended ? "The to-do list" : "To do before closing"}</h3>
      <div className="rounded-lg border border-slate-200">
        {ended ? null : open.length ? <ul className="divide-y divide-slate-100">{open.map(line)}</ul>
          : <p className="px-3 py-2 text-sm text-slate-600">{later.length ? "Nothing to do at this stage." : "All done."}</p>}
        {ended ? null : adding ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-3 py-2">
            <input autoFocus value={adding.label} placeholder="What has to happen" aria-label="What has to happen" disabled={busy}
              onChange={(e) => setAdding((a) => ({ ...a, label: e.target.value }))}
              onKeyDown={(e) => { if (e.key === "Escape") setAdding(null); }}
              className="min-w-[10rem] flex-1 rounded-md border border-slate-300 px-2 py-1 text-sm focus:border-blue-500 focus:outline-none" />
            <select value={adding.owner} aria-label="Who owes it" onChange={(e) => setAdding((a) => ({ ...a, owner: e.target.value }))}
              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs">
              {OWNER_KEYS.map((k) => <option key={k} value={k}>{ownerName(k)}</option>)}
            </select>
            <input type="date" value={adding.due} aria-label="Due date" onChange={(e) => setAdding((a) => ({ ...a, due: e.target.value }))}
              className="w-36 rounded-md border border-slate-300 px-1.5 py-1 text-xs" />
            <button type="button" className={BTN} disabled={busy || !adding.label.trim()}
              onClick={async () => { const r = await edit({ add: { gate: c.currentGate || GATES[GATES.length - 1], ...adding } }); if (r?.ok) setAdding(null); }}>Add</button>
          </div>
        ) : (
          <button type="button" onClick={() => setAdding({ label: "", owner: "us", due: "" })}
            className="flex w-full items-center gap-1.5 border-t border-slate-100 px-3 py-2 text-left text-xs font-semibold text-blue-700 hover:bg-slate-50">
            <Plus size={13} /> Add a to-do
          </button>
        )}
        {ended ? folded("Not ticked off", [...open, ...later]) : folded("Later", later)}
        {folded("Done", done)}
      </div>
      {error && <p className="mt-1 text-xs text-rose-700">{error}</p>}
    </div>
  );
}
