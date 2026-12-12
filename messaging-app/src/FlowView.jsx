// FlowView.jsx — the river: how work moved from stage to stage in the
// window, and how much of each hop the machine did on its own.
//
// Two rows of stages (acquisition, then disposition), each a column with
// its count, a bar, and the machine/person split; arrows carry the share
// of the previous stage that reached this one. Under it: the feed of
// everything that moved. The Flow tab of /reports. One endpoint, polled
// every thirty seconds while the tab is visible, except on a past day: that
// day is over, so it loads once (2026-11-09; each poll is a heavy read on the
// broker that takes GHL's webhooks).

import React, { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, ArrowRight } from "lucide-react";
import { getDashboardFlow } from "./api.js";
import { groupByDay } from "@shared/contact-record.js";
import { BTN, ErrorBar, FilterChips, SkeletonRows } from "./ui.jsx";
import { EventDayGroups } from "./EventFeed.jsx";
import FlowStagePopout from "./FlowStagePopout.jsx";

const POLL_MS = 30000;
const RANGES = [{ days: 1, label: "Today" }, { days: 7, label: "Last 7 days" }, { days: 30, label: "Last 30 days" }];
const FEED_FILTERS = [
  { key: "all", label: "Everything" }, { key: "machine", label: "The machine" }, { key: "person", label: "People" },
  { key: "agent", label: "Acquisition" }, { key: "dispo", label: "Disposition" },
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
      title={`${s.hint} — click to see which`}>
      <div className="text-2xl font-bold tabular-nums text-slate-900">{s.count}</div>
      <div className="flex h-14 w-full items-end justify-center">
        <div className="w-8 overflow-hidden rounded-t bg-slate-200" style={{ height: `${h}px` }}>
          <div className="w-full bg-violet-500" style={{ height: `${mh}px`, marginTop: `${h - mh}px` }} />
        </div>
      </div>
      <div className="mt-1 text-center text-xs font-semibold text-slate-700">{s.label}</div>
      <div className="text-center text-[11px] text-slate-400">
        {/* Machine, you, and them: an agent's reply or a buyer's commit is theirs, not yours (2026-11-09). */}
        {s.count > 0 ? <><span className="text-violet-600">{s.machine} machine</span>{(s.you ?? s.person) ? ` · ${s.you ?? s.person} you` : ""}{s.them ? ` · ${s.them} them` : ""}</> : "—"}
      </div>
      {s.sub && <div className="text-center text-[11px] text-slate-500">{s.sub}</div>}
    </button>
  );
}

function Arrow({ pct }) {
  return (
    <div className="flex w-10 shrink-0 flex-col items-center justify-center pt-2 text-slate-300">
      <ArrowRight size={14} />
      {pct != null && <div className="text-[10px] tabular-nums text-slate-500">{pct}%</div>}
    </div>
  );
}

function River({ stages, onPick }) {
  const rows = [["agent", "Acquisition"], ["dispo", "Disposition"]].map(([side, title]) => ({ side, title, stages: stages.filter((s) => s.side === side) }));
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      {rows.map((r) => {
        const max = Math.max(1, ...r.stages.map((s) => s.count));
        return (
          <div key={r.side}>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{r.title}</div>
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
      <div className="flex items-center gap-3 text-[11px] text-slate-400">
        <span className="inline-block h-2.5 w-2.5 rounded-sm bg-violet-500" /> the machine on its own
        <span className="ml-2 inline-block h-2.5 w-2.5 rounded-sm bg-slate-200" /> a person
        <span className="ml-auto">arrows: share of the previous stage that reached this one</span>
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
        catch (e) { if (live) setError(e.message || "Couldn't load the flow."); }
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
      {error && <ErrorBar>{error}{data ? " — showing what loaded last." : ""}</ErrorBar>}
      {data && !data.conversationEnabled && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">The Conversation AI is switched off, so nothing here is moving on its own.</div>
      )}
      {data?.countingChanged && (
        <p className="text-[11px] text-slate-500">Counting changed on {data.countingChanged}: Floated counts a float when it went, Offered and Assigned count once each, and an agent's reply is theirs, not yours.</p>
      )}
      {data?.eventsTruncated && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          More happened in this window than one read holds — the counts below are low. Pick a shorter window for exact numbers.
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <FilterChips value={endDate ? 0 : days} onChange={(d) => { setEndDate(""); setDays(d); }} label="Window"
          options={RANGES.map((r) => ({ key: r.days, label: r.label }))} />
        <input type="date" value={endDate} max={localDayKey()} onChange={(e) => setEndDate(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" title="A single past day" />
        <span className="ml-auto text-xs text-slate-500">
          <b className="text-violet-600">{t.machine ?? 0}</b> moves by the machine · <b>{t.you ?? t.person ?? 0}</b> by you
          {t.them ? <> · <b>{t.them}</b> by agents and buyers</> : null}
          {t.messages ? ` · texts: ${t.messages.autoSent} sent itself, ${t.messages.personSent + (t.messages.handTexts || 0)} by you` : ""}
          {data?.coldNoReply ? <span title="Their outreach follow-ups ran out with nothing back. They leave this count the moment they answer."> · {data.coldNoReply} cold agent{data.coldNoReply === 1 ? "" : "s"} never answered</span> : null}
        </span>
        <button type="button" className={BTN} onClick={() => setRefreshKey((k) => k + 1)} title="Refresh now">
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      <div className="sf-queues" role="group" aria-label="Acquisitions and closings">
        {["found","underwritten","offered","contract","closed"].map(key=>{
          const s = data?.stages?.find(row=>row.key===key);
          if (!s) return null;
          return <button key={key} type="button" aria-haspopup="dialog" onClick={()=>pickStage(s)} title={s.hint}>
            <span>{key==="found" ? "Agents found" : key==="offered" ? "Written offers" : s.label}</span>
            <b>{s.count}</b><small>{s.machine || 0} automated</small>
          </button>;
        })}
      </div>
      <details className="rounded-xl border bg-white p-4">
        <summary className="text-sm font-semibold">All stages · agent outreach to closing</summary>
        <River stages={data?.stages || []} onPick={pickStage} />
      </details>
      {stage && (
        <FlowStagePopout stageKey={stage.key} days={viewDays} end={endDate}
          label={stage.label || (data?.stages || []).find((s) => s.key === stage.key)?.label || "Stage"}
          onClose={() => pickStage(null)} />
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-bold">What moved</h2>
          <FilterChips value={filter} onChange={setFilter} label="Show" options={FEED_FILTERS} />
          <span className="ml-auto text-xs text-slate-400">{(data?.feed || []).length} movements in the window{(data?.feed || []).length >= 200 ? " (newest 200)" : ""}</span>
        </div>
        {feed.length
          ? <EventDayGroups groups={feed} withLinks />
          : <div className="rounded-lg border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-400">Nothing moved in this window{filter !== "all" ? " with that filter" : ""}.</div>}
      </div>
    </div>
  );
}
