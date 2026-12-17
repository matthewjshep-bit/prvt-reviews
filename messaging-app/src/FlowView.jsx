// FlowView.jsx — Reports → Activity: how much reached each step of a deal in
// the period, how much of it was automatic, and the feed of everything that
// happened. One endpoint, polled every thirty seconds while the tab is
// visible, except on a past day: that day is over, so it loads once
// (2026-11-09; each poll is a heavy read on the broker that takes GHL's
// webhooks).

import React, { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, ArrowRight } from "lucide-react";
import { getDashboardFlow } from "./api.js";
import { groupByDay } from "@shared/contact-record.js";
import { BTN, ErrorBar, FilterChips, SkeletonRows } from "./ui.jsx";
import { EventDayGroups } from "./EventFeed.jsx";
import FlowStagePopout from "./FlowStagePopout.jsx";
import { stageHint, stageLabel } from "./flow-words.js";

const POLL_MS = 30000;
const RANGES = [{ days: 1, label: "Today" }, { days: 7, label: "Last 7 days" }, { days: 30, label: "Last 30 days" }];
const FEED_FILTERS = [
  { key: "all", label: "Everything" }, { key: "machine", label: "Automatic" }, { key: "person", label: "By a person" },
  { key: "agent", label: "Agents" }, { key: "dispo", label: "Buyers" },
];
const localDayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// How often to ask again: every thirty seconds, or never for a day that's over.
export function flowPollMs(endDate = "", today = localDayKey()) {
  return endDate && endDate < today ? null : POLL_MS;
}

/* ---------- the river ---------- */

// Every tile is clickable, zeros included: a dead tile reads as broken, and
// "nothing reached this stage" is an answer worth being able to ask for.
function Stage({ s, max, onPick }) {
  const h = max > 0 ? Math.max(s.count > 0 ? 6 : 0, Math.round((s.count / max) * 56)) : 0;
  const mh = s.count > 0 ? Math.round((s.machine / s.count) * h) : 0;
  return (
    <button type="button" onClick={() => onPick(s)} aria-haspopup="dialog"
      className="flex min-w-0 flex-1 flex-col items-center rounded-lg px-1 py-1 text-inherit transition-colors hover:bg-slate-50 hover:ring-1 hover:ring-slate-200"
      title={stageHint(s)}>
      <div className="text-2xl font-bold tabular-nums text-slate-900">{s.count}</div>
      <div className="flex h-14 w-full items-end justify-center">
        <div className="w-8 overflow-hidden rounded-t bg-slate-200" style={{ height: `${h}px` }}>
          <div className="w-full bg-violet-500" style={{ height: `${mh}px`, marginTop: `${h - mh}px` }} />
        </div>
      </div>
      <div className="mt-1 text-center text-xs font-semibold text-slate-700">{stageLabel(s)}</div>
      <div className="text-center text-xs text-slate-500">
        {/* Automatic, you, and them: an agent's reply or a buyer's commit is theirs, not yours (2026-11-09). */}
        {s.count > 0 ? <><span className="text-violet-700">{s.machine} automatic</span>{(s.you ?? s.person) ? ` · ${s.you ?? s.person} you` : ""}{s.them ? ` · ${s.them} them` : ""}</> : "—"}
      </div>
      {s.sub && <div className="text-center text-xs text-slate-500">{s.sub}</div>}
    </button>
  );
}

function Arrow({ pct }) {
  return (
    <div className="flex w-10 shrink-0 flex-col items-center justify-center pt-2 text-slate-300">
      <ArrowRight size={14} />
      {pct != null && <div className="text-xs tabular-nums text-slate-500">{pct}%</div>}
    </div>
  );
}

function River({ stages, onPick }) {
  const rows = [["agent", "Agents"], ["dispo", "Buyers"]].map(([side, title]) => ({ side, title, stages: stages.filter((s) => s.side === side) }));
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      {rows.map((r) => {
        const max = Math.max(1, ...r.stages.map((s) => s.count));
        return (
          <div key={r.side}>
            <div className="mb-1 text-xs font-bold text-slate-600">{r.title}</div>
            <div className="flex items-start overflow-x-auto">
              {r.stages.map((s, i) => (
                <React.Fragment key={s.key}>
                  {i > 0 && <Arrow pct={s.conversion} />}
                  <Stage s={s} max={max} onPick={onPick} />
                </React.Fragment>
              ))}
            </div>
          </div>
        );
      })}
      <div className="flex items-center gap-3 text-xs text-slate-500">
        <span className="inline-block h-2.5 w-2.5 rounded-sm bg-violet-500" /> automatic
        <span className="ml-2 inline-block h-2.5 w-2.5 rounded-sm bg-slate-200" /> by a person
        <span>Arrows: the share that went on to the next step</span>
      </div>
    </div>
  );
}

/* ---------- the page ---------- */

export default function FlowView() {
  const [days, setDays] = useState(7);
  const [endDate, setEndDate] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [filter, setFilter] = useState("all");
  // The open drill-down, mirrored into ?stage= so a tile can be linked to and
  // survives a reload. Held here rather than at the app root because a stage
  // popout means nothing outside this view.
  const [stage, setStage] = useState(() => {
    try { const s = new URL(window.location.href).searchParams.get("stage"); return s ? { key: s, label: "" } : null; } catch { return null; }
  });
  const gen = useRef(0);
  const viewDays = endDate ? 1 : days;

  function pickStage(s) {
    setStage(s ? { key: s.key, label: s.label } : null);
    try {
      const u = new URL(window.location.href);
      if (s) u.searchParams.set("stage", s.key); else u.searchParams.delete("stage");
      window.history.replaceState({}, "", u.pathname + u.search);
    } catch { /* the popout still works without the URL */ }
  }

  useEffect(() => {
    let live = true; let timer = null; const g = ++gen.current;
    const every = flowPollMs(endDate);
    async function tick() {
      // A past day loads once, even from a hidden tab: nothing asks again.
      if (!document.hidden || !every) {
        setLoading(true);
        try { const r = await getDashboardFlow(viewDays, endDate); if (!live || g !== gen.current) return; setData(r); setError(""); }
        catch (e) { if (live) setError(e.message || "Couldn't load the activity."); }
        finally { if (live) setLoading(false); }
      }
      if (live && every) timer = setTimeout(tick, every);
    }
    tick();
    return () => { live = false; clearTimeout(timer); };
  }, [viewDays, endDate, refreshKey]);

  const feed = useMemo(() => {
    const rows = (data?.feed || []).filter((f) =>
      filter === "all" ? true : filter === "machine" ? f.machine : filter === "person" ? !f.machine : f.side === filter);
    return groupByDay(rows);
  }, [data, filter]);

  if (!data && !error) return <SkeletonRows rows={5} />;
  const t = data?.totals || {};

  return (
    <div className="space-y-4">
      {error && <ErrorBar>{error}{data ? " Showing what loaded last." : ""}</ErrorBar>}
      {data && !data.conversationEnabled && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">Automatic texts are paused, so nothing here moves by itself. Turn them back on in Automation.</div>
      )}
      {data?.eventsTruncated && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          More happened in this period than one read holds, so the counts below are low. Pick a shorter period for exact numbers.
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <FilterChips value={endDate ? 0 : days} onChange={(d) => { setEndDate(""); setDays(d); }} label="Period"
          options={RANGES.map((r) => ({ key: r.days, label: r.label }))} />
        <input type="date" value={endDate} max={localDayKey()} onChange={(e) => setEndDate(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" aria-label="One past day" title="One past day" />
        <span className="ml-auto text-xs text-slate-500">
          <b className="text-violet-700">{t.machine ?? 0}</b> automatic · <b>{t.you ?? t.person ?? 0}</b> by you
          {t.them ? <> · <b>{t.them}</b> by agents and buyers</> : null}
          {t.messages ? ` · texts: ${t.messages.autoSent} automatic, ${t.messages.personSent + (t.messages.handTexts || 0)} by you` : ""}
          {data?.coldNoReply ? <span title="Their outreach follow-ups ran out with nothing back. They leave this count the moment they answer."> · {data.coldNoReply} cold agent{data.coldNoReply === 1 ? "" : "s"} never answered</span> : null}
        </span>
        <button type="button" className={BTN} onClick={() => setRefreshKey((k) => k + 1)} aria-label="Refresh" title="Refresh">
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      <div className="sf-queues" role="group" aria-label="The steps of a deal">
        {["found","replied","offered","contract","closed"].map(key=>{
          const s = data?.stages?.find(row=>row.key===key);
          if (!s) return null;
          return <button key={key} type="button" aria-haspopup="dialog" onClick={()=>pickStage(s)} title={stageHint(s)}>
            <span>{stageLabel(s)}</span>
            <b>{s.count}</b><small>{s.machine || 0} automatic</small>
          </button>;
        })}
      </div>
      <details className="rounded-xl border bg-white p-4">
        <summary className="text-sm font-semibold">Every step, from the first text to closing</summary>
        <River stages={data?.stages || []} onPick={pickStage} />
      </details>
      {stage && (
        <FlowStagePopout stageKey={stage.key} days={viewDays} end={endDate}
          label={stageLabel(stage) || "Step"}
          onClose={() => pickStage(null)} />
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-bold">What happened</h2>
          <FilterChips value={filter} onChange={setFilter} label="Show" options={FEED_FILTERS} />
          <span className="ml-auto text-xs text-slate-500">{(data?.feed || []).length} in this period{(data?.feed || []).length >= 200 ? " (newest 200)" : ""}</span>
        </div>
        {feed.length
          ? <EventDayGroups groups={feed} withLinks />
          : <div className="rounded-lg border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-500">Nothing happened in this period{filter !== "all" ? " with that filter" : ""}.</div>}
      </div>
    </div>
  );
}
