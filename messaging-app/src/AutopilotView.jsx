// AutopilotView.jsx — Automation → On & off: is anything going out by itself,
// the one button that stops it, what stopped itself, and the list of jobs
// with the state each is in. Every read on open is a light one; the folds at
// the bottom read when they open.

import React, { useCallback, useEffect, useState } from "react";
import { getBackgroundJobs, getDashboardAutopilot, getMachineTrouble } from "./api.js";
import { ErrorBar, SkeletonRows } from "./ui.jsx";
import AutopilotCard, { Presets, StatusBar } from "./AutopilotCard.jsx";
import LaneBreakerStrip from "./LaneBreakerStrip.jsx";
import LazyFold from "./LazyFold.jsx";
import LastNightPanel from "./LastNightCard.jsx";
import CoachCard from "./CoachCard.jsx";
import { OperationsWeek, TroubleLines, troubleLines } from "./MachineTrouble.jsx";

const ranAt = (h) => (h == null ? "" : h < 1.5 ? "in the last hour" : h < 48 ? `${Math.round(h)} hours ago` : `${Math.round(h / 24)} days ago`);
const jobState = (j) => (j.failed ? `Failed ${ranAt(j.hoursAgo)}${j.error ? `: ${j.error}` : ""}` : j.never ? "Never ran" : `Ran ${ranAt(j.hoursAgo)}${j.late ? ", late" : ""}`);

/** The scheduled jobs: the ones in trouble first, then the week's errors. */
export function JobList({ jobs = [], errors = [] }) {
  const bad = (j) => j.failed || j.late;
  return (
    <div className="space-y-4">
      <ul className="grid gap-x-8 text-sm sm:grid-cols-2">
        {[...jobs].sort((a, b) => Number(Boolean(bad(b))) - Number(Boolean(bad(a)))).map((j) => (
          <li key={j.name} className="flex items-baseline justify-between gap-3 border-b border-slate-100 py-1.5">
            <span className="text-slate-700">{j.label}</span>
            <span className={`text-right text-xs ${bad(j) ? "font-semibold text-red-700" : "text-slate-500"}`}>{jobState(j)}</span>
          </li>
        ))}
      </ul>
      <div>
        <h3 className="text-sm font-semibold text-slate-800">Errors in the last 7 days</h3>
        {errors.length ? (
          <ul className="mt-1 space-y-1 text-sm text-slate-700">
            {errors.slice(0, 8).map((e) => <li key={e.area} className="break-words"><span className="font-medium">{e.area}</span> <span className="text-slate-500">{e.count === 1 ? "once" : `${e.count} times`}: {e.message}</span></li>)}
          </ul>
        ) : <p className="mt-1 text-sm text-slate-500">None.</p>}
      </div>
    </div>
  );
}

function BackgroundJobs() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    getBackgroundJobs().then((r) => live && setData(r)).catch((e) => live && setError(e.message || "Couldn't load the jobs."));
    return () => { live = false; };
  }, []);
  if (error) return <ErrorBar>{error}</ErrorBar>;
  return data ? <JobList jobs={data.jobs} errors={data.errors} /> : <SkeletonRows rows={3} />;
}

export default function AutopilotView({ go }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [machine, setMachine] = useState({});

  const load = useCallback(() => getDashboardAutopilot()
    .then((r) => { setStatus(r); setError(""); })
    .catch((e) => setError(e.message || "Couldn't load what is on.")), []);
  useEffect(() => {
    load();
    getMachineTrouble().then((r) => setMachine({ lines: troubleLines(r), operations: r?.operations ?? null })).catch(() => setMachine({ operations: null }));
  }, [load]);

  if (!status && !error) return <SkeletonRows rows={5} />;
  return (
    <div className="space-y-4">
      {error && <ErrorBar>{error}</ErrorBar>}
      {status && <StatusBar status={status} go={go} onDone={load} />}
      <div className="empty:hidden">
        <TroubleLines lines={machine.lines} />
        <LaneBreakerStrip />
      </div>
      {status && <AutopilotCard autopilot={status.autopilot} go={go} />}
      {machine.operations && <OperationsWeek data={machine.operations} />}
      <LazyFold title="What automation did last night" note="The nightly check of every conversation, and what it learned from your edits.">
        <div className="space-y-4"><LastNightPanel /><CoachCard /></div>
      </LazyFold>
      <LazyFold title="Background jobs" note="When each scheduled job last ran, and this week's errors.">
        {machine.operations === null && <OperationsWeek data={null} />}
        <BackgroundJobs />
      </LazyFold>
      {status && <LazyFold title="Presets" note="Set every switch at once: Off, Cautious, Normal or Fully autonomous."><Presets mode={status.autopilot?.mode} onDone={load} /></LazyFold>}
    </div>
  );
}
