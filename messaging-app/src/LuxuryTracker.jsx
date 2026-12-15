// LuxuryTracker.jsx — the stage dropdown, the stage chips and the read/save
// hook the Luxury Sellers and Builders pages share (Matt, 2026-12-14: "a
// lightweight way to track the potential sellers… a separate page for
// builders… similar but around the disposition channel"). Stages and rules in
// shared/luxury-tracker.js; saved through POST /api/luxury/tracker. Nothing
// here sends anything.

import React, { useCallback, useEffect, useState } from "react";
import { stagesFor } from "@shared/luxury-tracker.js";
import { getLuxuryTracker, setLuxuryStage } from "./api.js";

/**
 * useLuxuryTracker(side, initial) → { entries: Map key → entry, save, error }.
 * `save(key, { stage, note, label })` shows the change at once and puts it
 * back if the broker refuses it. `initial` (tests) skips the read.
 */
export function useLuxuryTracker(side, initial = null) {
  const [entries, setEntries] = useState(() => new Map((initial || []).map((e) => [e.key, e])));
  const [error, setError] = useState("");
  useEffect(() => {
    if (initial) return undefined;
    let live = true;
    getLuxuryTracker(side)
      .then((r) => live && setEntries(new Map((r.entries || []).map((e) => [e.key, e]))))
      .catch(() => live && setError("Couldn't load saved stages. Changes may not stick."));
    return () => { live = false; };
  }, [side, initial]);
  const save = useCallback(async (key, { stage, note = "", label = {} }) => {
    let before;
    setEntries((m) => {
      before = m.get(key);
      const next = new Map(m);
      next.set(key, { ...(before || {}), key, side, stage, note, label: { ...(before?.label || {}), ...label } });
      return next;
    });
    try {
      const { entry } = await setLuxuryStage({ side, key, stage, note, label });
      setError("");
      if (entry) setEntries((m) => new Map(m).set(key, entry));
    } catch (err) {
      setError(`Couldn't save that stage: ${err?.message || err}`);
      setEntries((m) => {
        const next = new Map(m);
        if (before) next.set(key, before);
        else next.delete(key);
        return next;
      });
    }
  }, [side]);
  return { entries, save, error };
}

/** The stage dropdown on a row. */
export function StagePicker({ side, value, onChange, label = "Stage" }) {
  return (
    <select className={`lx-stage lx-stage-${side}-${value}`} aria-label={label} value={value}
      onChange={(e) => onChange(e.target.value)} onClick={(e) => e.stopPropagation()}>
      {stagesFor(side).map((s) => (
        <option key={s.key} value={s.key} title={s.hint || undefined}>{s.label}</option>
      ))}
    </select>
  );
}

/** A note beside the stage: saved when it loses focus or on Enter. */
export function StageNote({ value = "", onSave, label = "Note" }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => { if (text.trim() !== value.trim()) onSave(text.trim()); };
  return (
    <input className="lx-tnote" type="text" aria-label={label} placeholder="Add a note" maxLength={500}
      value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
  );
}

/**
 * The filter chips: Open (the default: everything but the closed-out stage),
 * any `extra` chips ({ key, label, count }), one per stage, then All.
 */
export function StageChips({ side, counts, value, onChange, extra = [] }) {
  const chips = [
    { key: "", label: "Open", count: counts.open },
    ...extra,
    ...stagesFor(side).map((s) => ({ key: s.key, label: s.label, count: counts[s.key] || 0 })),
    { key: "all", label: "All", count: counts.all },
  ];
  return (
    <div className="lx-chips" role="group" aria-label="Filter by stage">
      {chips.map((c) => (
        <button key={c.key || "open"} type="button" aria-pressed={value === c.key} onClick={() => onChange(c.key)}
          disabled={!c.count && value !== c.key && c.key !== "" && c.key !== "all"}>
          {c.label} <b>{c.count}</b>
        </button>
      ))}
    </div>
  );
}
