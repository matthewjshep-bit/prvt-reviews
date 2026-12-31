// AnotherLook.jsx: houses we told an agent we're passing on that Grok Bot has since priced
// (ghl-broker/another-look.js). You read the number and the text, change the words if you like,
// and press Send. Nothing on it sends by itself. On Automation → Scheduled & sent (it was on the
// Offers page until 2026-12-31).
import React, { useCallback, useEffect, useState } from "react";
import { fmtMoney } from "@shared/offer-calc.js";
import Fold from "./Fold.jsx";
import { getAnotherLook, leaveAnotherLook, sendAnotherLook } from "./api.js";
import { BTN, BTN_PRIMARY } from "./ui.jsx";
import { useLightPoll } from "./light-poll.js";

const when = (at) => (at ? new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
const figures = (r) => [r.arv > 0 && `ARV ${fmtMoney(r.arv)}`, r.rehab != null && `Repairs ${fmtMoney(r.rehab)}${r.rehabFrom === "size" ? " (our guess from the size)" : ""}`].filter(Boolean).join(" · ");
const CHANNEL = { sms: "text", email: "email" };

/** lookNote(data) → the line under the heading. `auto`: the broker sends the ready ones itself (settings.grokOffers.anotherLook). */
export const lookNote = (data) => `Houses we told the agent we're passing on, now priced from Grok's comps. ${data.auto
  ? "The ready ones go by themselves, one an agent at a time, in the sending hours. Send sends one now."
  : "Nothing sends until you press Send."}${data.waiting ? ` ${data.waiting} still being looked at.` : ""}`;

/** sentLine(answer) → what went and what didn't, in words. */
export function sentLine(r) {
  const all = Object.entries(r?.results || {});
  const went = all.filter(([, x]) => x?.ok).map(([c]) => CHANNEL[c] || c);
  const not = all.filter(([, x]) => !x?.ok).map(([c, x]) => `the ${CHANNEL[c] || c} didn't go${x?.error ? ` (${x.error})` : ""}`);
  return [went.length ? `Sent by ${went.join(" and ")}` : "", ...not].filter(Boolean).join("; ");
}

export function AnotherLookRow({ row, onSend, onLeave, onPerson, state = {} }) {
  const [text, setText] = useState(row.message);
  const street = row.address.split(",")[0];
  return (
    <li className="border-t border-slate-100 py-4 first:border-t-0 first:pt-0" data-look-row={row.id}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <strong className="text-sm text-slate-900">{row.address}</strong>
        <strong className="text-sm tabular-nums text-slate-900">{fmtMoney(row.amount)}</strong>
      </div>
      <p className="text-xs text-slate-600">
        <button type="button" className="font-semibold underline-offset-2 hover:underline" onClick={() => onPerson?.(row.contactId, row.contactName)}>{row.contactName || "The agent"}</button>
        {row.toldAt && ` · told we're passing ${when(row.toldAt)}`} · {figures(row)}
      </p>
      {row.notes && <p className="mt-1 text-xs text-slate-600">{row.notes}</p>}
      {state.done ? <p className="mt-2 text-sm font-semibold text-emerald-800" role="status">{state.done}</p> : (
        <>
          <textarea className="mt-2 w-full rounded-lg border border-slate-300 p-2 text-sm" rows={3} aria-label={`The text for ${street}`} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className={BTN_PRIMARY} disabled={state.busy || !text.trim()} aria-label={`Send by text and email: ${street}`} onClick={() => onSend(row, text)}>{state.busy ? "Sending…" : "Send by text and email"}</button>
            <button type="button" className={BTN} disabled={state.busy} aria-label={`Leave it closed: ${street}`} onClick={() => onLeave(row)}>Leave it closed</button>
          </div>
        </>
      )}
      {state.error && <p className="mt-2 text-sm text-rose-800" role="alert">{state.error}</p>}
    </li>
  );
}

export function AnotherLookList({ data, states = {}, ...act }) {
  return (
    <>
      {data.ready.length > 0 ? <ul>{data.ready.map((r) => <AnotherLookRow key={`${r.id}-${r.amount}`} row={r} state={states[r.id]} {...act} />)}</ul>
        : <p className="text-sm text-slate-600">None are ready to send yet.</p>}
      {data.held.length > 0 && (
        <details className="mt-3 border-t border-slate-100 pt-3">
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">{data.held.length} we'd leave alone</summary>
          <ul className="mt-2 space-y-2">
            {data.held.map((r) => (
              <li key={r.id} className="text-sm text-slate-700" data-look-held={r.id}>
                <span className="font-semibold">{r.address}</span>{r.amount > 0 && ` · ${fmtMoney(r.amount)}`}
                <span className="block text-xs text-slate-600">{r.why}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

export default function AnotherLook({ onPerson }) {
  const [data, setData] = useState(null);
  const [states, setStates] = useState({});
  const load = useCallback(() => getAnotherLook().then((d) => setData((was) => {
    // A row you just sent stays, saying so, until the page is opened again.
    const kept = (was?.ready || []).filter((r) => states[r.id] && !d.ready.some((x) => x.id === r.id));
    return { ...d, ready: [...kept, ...d.ready] };
  })).catch(() => {}), [states]);
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLightPoll(load, { everyMs: 10 * 60 * 1000 });
  const mark = (id, s) => setStates((was) => ({ ...was, [id]: s }));
  const send = async (row, message) => {
    mark(row.id, { busy: true });
    try { mark(row.id, { done: sentLine(await sendAnotherLook(row.id, { amount: row.amount, message })) }); }
    catch (e) { mark(row.id, { error: e.message }); }
  };
  const leave = async (row) => {
    mark(row.id, { busy: true });
    try { await leaveAnotherLook(row.id); setData((d) => ({ ...d, ready: d.ready.filter((r) => r.id !== row.id) })); mark(row.id, undefined); }
    catch (e) { mark(row.id, { error: e.message }); }
  };
  if (!data || !(data.ready.length + data.held.length + data.waiting)) return null;
  const left = data.ready.filter((r) => !states[r.id]?.done).length;
  return (
    <div className="mb-3">
      <Fold title={`We took another look · ${left} ready to send`} note={lookNote(data)}>
        <AnotherLookList data={data} states={states} onSend={send} onLeave={leave} onPerson={onPerson} />
      </Fold>
    </div>
  );
}
