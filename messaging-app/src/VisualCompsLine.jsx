// VisualCompsLine.jsx — where the visual comp run on this house stands
// (Grok Bot, ghl-broker/visual-underwrite.js). Shows nothing while it's off.
import React, { useEffect, useRef, useState } from "react";
import { getVisualComps, startVisualComps } from "./api.js";

const POLL_MS = 30000;
const LIVE = ["queued", "running", "checking"];

export default function VisualCompsLine({ address, lat, lng, onArrived }) {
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
      {note && <div className="mt-1 text-amber-800">{note}</div>}
      {toLook.map((c) => (
        <div key={c.address} className="mt-1">
          {c.url ? <a href={c.url} target="_blank" rel="noreferrer" className="font-semibold underline">{c.address}</a> : <b>{c.address}</b>}
          {" "}{c.failed.join("; ") || c.reason}
        </div>
      ))}
    </div>
  );
}
