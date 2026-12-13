// MachineTrouble.jsx — one red line at the top of Offers and Deals when the
// machine has stopped something that brings in business (2026-11-23 audit,
// AH-1 and AH-6), and an amber one under it when something is degraded but
// not stopped (2026-12-10 audit R3). The Apify key was rejected for a week
// before anyone saw it: the warning was on Reports → Line and in #machine,
// which Matt doesn't open day to day.
//
// Reads GET /api/dashboard/machine (two small cursors, and the warnings the
// broker keeps five minutes) on open and every ten minutes while the page is
// up. Keep the rolling week collapsed until someone asks for detail.

import React, { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { getMachineTrouble } from "./api.js";
import { MAX_WARNINGS } from "@shared/machine-health.js";

export const TROUBLE_POLL_MS = 10 * 60000;

// Up to four red lines (a rejected key, a stopper), then the amber ones, as
// many as the broker sends (MAX_WARNINGS, one limit on both sides): degraded,
// not stopped (2026-12-10 audit R3: a provider refusing underwrites,
// stopped-early underwrites no retry is coming for, a pulse that drafted
// nothing). The broker sends the warnings last, marked level "warn".
export function troubleLines(r) {
  const all = (Array.isArray(r?.trouble) ? r.trouble : []).filter((t) => t && t.text);
  return [...all.filter((t) => t.level !== "warn").slice(0, 4), ...all.filter((t) => t.level === "warn").slice(0, MAX_WARNINGS)];
}

const Line = ({ l }) => (
  <div className="flex items-start gap-2">
    <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
    <span>{l.text}</span>
  </div>
);

/** TroubleLines({ lines }) → the red line(s) and the amber one(s), or nothing. */
export function TroubleLines({ lines = [] }) {
  const red = lines.filter((l) => l.level !== "warn");
  const amber = lines.filter((l) => l.level === "warn");
  if (!red.length && !amber.length) return null;
  return (
    <>
      {red.length > 0 && (
        <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {red.map((l) => <Line key={l.id || l.text} l={l} />)}
        </div>
      )}
      {amber.length > 0 && (
        <div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <details><summary className="font-semibold">{amber.length} automation {amber.length===1?"warning":"warnings"} · {amber.map(l=>l.text.split(":")[0].slice(0,80)).join(" · ")}</summary>
            {amber.map((l) => <Line key={l.id || l.text} l={l} />)}
          </details>
        </div>
      )}
    </>
  );
}

const clock = new Intl.DateTimeFormat("en-US",{timeZone:"America/Los_Angeles",hour:"numeric",minute:"2-digit"});
const date = new Intl.DateTimeFormat("en-US",{timeZone:"UTC",weekday:"short",day:"numeric",month:"short"});
export function OperationsWeek({data}) {
  if (data === undefined) return null;
  if (!data) return <p className="text-xs text-amber-800">Automation status unavailable · Waiting for a fresh check</p>;
  const today = data.history.at(-1);
  const warnings = [
    data.stale && "Checks overdue",
    data.queueStale && "Outbox check overdue",
    !data.live && "Automatic messages off",
    data.failed.length > 0 && "Job errors · "+data.failed.join(", "),
    data.late>0 && (data.late>100?"100+":data.late)+" over 30 min late",
  ].filter(Boolean);
  const state = today?.state || "unknown";
  const warn = warnings.length || !["waiting","running","done"].includes(state);
  return <details className={`my-2 rounded-lg border px-3 py-2 text-xs ${warn?"border-amber-300 bg-amber-50 text-amber-900":"border-slate-200 text-slate-700"}`}>
    <summary className="cursor-pointer leading-5">
      <strong>Automation · All lanes · {clock.format(new Date(data.at))} PT</strong>
      {" · Follow-up "+state}{warnings.map(w=><span key={w}> · {w}</span>)}
      <span className="ml-2 underline">Last 7 days</span>
    </summary>
    <p className="my-2">{data.scheduled} scheduled · {data.replies} reply drafts · {data.drafts-data.replies} outreach drafts · {data.pending} letters pending · {data.reviews} Tier 1 slots used today</p>
    <div className="overflow-x-auto">
      <table className="w-full text-left tabular-nums">
        <thead><tr>{["Pacific date","Follow-up","Started","Checks","Flagged","Peak late"].map(h=><th className="pr-3" key={h}>{h}</th>)}</tr></thead>
        <tbody>{[...data.history].reverse().map(r=><tr key={r.date} className="border-t">
          <th className="py-1 pr-3 font-medium">{date.format(r.date*86400000)}</th>
          <td>{r.state}</td><td>{r.started??"–"}</td><td>{r.checks}</td><td>{r.flagged}</td><td>{r.peakLate>100?"100+":r.peakLate}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="mt-2">Only observed days appear. Flagged checks include delays, pauses and errors. Started counts follow-up jobs. Check Offer letters for send results.</p>
  </details>;
}

export default function MachineTrouble() {
  const [operations, setOperations] = useState();
  const [lines, setLines] = useState([]);
  useEffect(() => {
    let alive = true;
    const read = () => getMachineTrouble().then((r) => { if (alive) { setLines(troubleLines(r)); setOperations(r?.operations ?? null); } }).catch(() => { if (alive) setOperations(null); });
    read();
    const t = setInterval(read, TROUBLE_POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return <><TroubleLines lines={lines} /><OperationsWeek data={operations} /></>;
}
