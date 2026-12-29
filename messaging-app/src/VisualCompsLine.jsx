// VisualCompsLine.jsx — where the visual comp run on this house stands
// (Grok Bot, ghl-broker/visual-underwrite.js). Shows nothing while it's off.
import React, { useEffect, useRef, useState } from "react";
import { fmtMoney } from "@shared/offer-calc.js";
import { getVisualComps, startVisualComps } from "./api.js";

const POLL_MS = 30000;
const LIVE = ["queued", "running", "checking"];
const dollars = (v) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;

export default function VisualCompsLine({ address, lat, lng, onArrived, figures = null, onNumbers = null }) {
  const [data, setData] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const a = String(address || "").trim();
  const current = useRef(a);
  current.current = a;

  useEffect(() => {
    setData(null);
    setNote("");
    if (!a) return undefined;
    let on = true;
    const load = () => getVisualComps(a).then((d) => { if (on) setData(d); }).catch(() => {});
    const first = setTimeout(load, 600); // the address changes on every keystroke
    const poll = setInterval(() => { if (document.visibilityState === "visible") load(); }, POLL_MS);
    return () => { on = false; clearTimeout(first); clearInterval(poll); };
  }, [a]);

  // Its passed comps are waiting to be collected: once per finished run.
  const arrived = ["done", "review"].includes(data?.job?.status) && data.job.counts?.passed > 0 ? data.job.id : null;
  useEffect(() => { if (arrived) onArrived?.(); }, [arrived]); // eslint-disable-line react-hooks/exhaustive-deps

  // Numbers from a run that finished while this was open fill the form's blanks,
  // once. An older run's wait for a click: a field you cleared stays cleared.
  const sawLive = useRef(null);
  const id = data?.job?.id;
  const numbers = data?.job?.numbers || null;
  useEffect(() => {
    if (!id) return;
    if (["queued", "running"].includes(data.job.status)) sawLive.current = id;
    else if (numbers && sawLive.current === id) { sawLive.current = null; onNumbers?.(numbers, { blanksOnly: true }); }
  }, [id, data?.job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data || (!data.ready && !data.job)) return null;
  const live = LIVE.includes(data.job?.status);
  const start = async () => {
    setBusy(true);
    setNote("");
    try {
      const r = await startVisualComps(a, lat, lng);
      if (current.current !== a) return;
      if (r.job) setData((d) => ({ ...d, job: r.job }));
      if (r.skipped) setNote(r.skipped);
    } catch (e) { if (current.current === a) setNote(e.message); } finally { setBusy(false); }
  };
  const toLook = (data.job?.comps || []).filter((c) => c.verdict === "review");
  const same = !numbers || ((!numbers.arv || dollars(figures?.arv) === numbers.arv)
    && (numbers.rehab == null || (String(figures?.repairs ?? "").trim() !== "" && dollars(figures?.repairs) === numbers.rehab)));
  return (
    <div className="mb-2 rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-700">
      <div className="flex items-center justify-between gap-2">
        <span>{data.job?.line || "Visual comps: not run on this house"}</span>
        {data.ready && !live && (
          <button type="button" onClick={start} disabled={busy} className="shrink-0 font-semibold text-blue-700 underline hover:text-blue-900 disabled:opacity-50">
            {busy ? "Starting…" : data.job ? "Run again" : "Run"}
          </button>
        )}
      </div>
      {numbers && (
        <div className="mt-1 flex items-start justify-between gap-2">
          <span>
            Grok's numbers: ARV {numbers.arv ? fmtMoney(numbers.arv) : "not given"}, repairs {numbers.rehab == null ? "not given" : fmtMoney(numbers.rehab)}{numbers.said != null && numbers.said !== numbers.rehab ? ` (Grok said ${fmtMoney(numbers.said)})` : ""}
            {numbers.offer != null && <>. Your formula gave <b>{fmtMoney(numbers.offer)}</b></>}
            {numbers.listPrice > 0 && <>. Listed at {fmtMoney(numbers.listPrice)}</>}
            {numbers.notes && <span className="block text-slate-500">Repairs: {numbers.notes}</span>}
          </span>
          {onNumbers && !same && (
            <button type="button" onClick={() => onNumbers(numbers)} className="shrink-0 font-semibold text-blue-700 underline hover:text-blue-900">Use these numbers</button>
          )}
        </div>
      )}
      {note && <div className="mt-1 text-amber-800">{note}</div>}
      {toLook.map((c) => (
        <div key={c.address} className="mt-1">
          {c.url ? <a href={c.url} target="_blank" rel="noreferrer" className="font-semibold underline">{c.address}</a> : <b>{c.address}</b>}
          {" "}{c.failed.join("; ") || c.reason}{c.noted?.length ? ` (different siding: ${c.noted.join("; ")})` : ""}
        </div>
      ))}
    </div>
  );
}
