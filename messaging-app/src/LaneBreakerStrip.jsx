// LaneBreakerStrip — on Automation: the kinds of automatic text that stopped
// themselves (ghl-broker/lane-breaker.js, 2026-11-23). Their texts came back
// carrier-blocked (30007) or STOPped, so the queued ones went back to drafts
// and nothing more of that kind sends by itself. "Let it send again" is
// Matt's one click: the kind is judged afresh from then, and texts it held in
// the last four days go back on the schedule across the machine's day (older
// ones stay drafts for a hand Send). The click itself sends nothing. The page
// a stop holds up says so in one line and links here (Notice.jsx).
//
// With "Start again by itself after three days" ticked (Bot replies, off
// unless saved; 2026-12-31) a lane that stopped on STOPs goes again without
// the click, and each stopped lane says the day it will, or why it waits for
// Matt instead (carrier block, a homeowner's lane, stopped again within two
// weeks). The button stays either way.
//
// A homeowner's texts are paused by hand (lotFinder.focus), and this isn't
// where that is undone: a stopped owner kind shows no button meanwhile.
//
// Ten or more automatic texts held for one reason are one line here too
// (2026-12-10 audit UX10-F2, ARC-04). Counts only; nothing to click. Shows
// nothing while no kind is stopped and nothing is held in bulk.

import React, { useEffect, useState } from "react";
import { getLaneBreaker, clearLaneBreaker, getHeldDrafts } from "./api.js";
import { BTN, ago } from "./ui.jsx";
import { heldLines, heldLine, heldStaleNote, laneLabel, lanePage, pacificWhen, tripReason } from "@shared/lane-breaker.js";

/** selfLine(trip) → when a stopped lane goes again by itself, or why it waits for Matt; "" with the switch off. */
export function selfLine(t = {}) {
  if (t.resumesAt) return ` Starts again by itself on ${pacificWhen(t.resumesAt)}.`;
  return t.stays ? ` Waits for you: ${t.stays}.` : "";
}

/** tripLine(trip) → the strip's words for one stopped lane. Counts only. */
export function tripLine(t = {}) {
  const why = tripReason(t);
  const held = Number(t.held) || 0;
  const queued = held ? ` ${held === 1 ? "1 queued text" : `${held} queued texts`} went back to drafts.` : "";
  const name = t.kind ? laneLabel(t.kind) : t.label || "a kind of text";
  return `${name[0].toUpperCase()}${name.slice(1)} stopped${why ? `: ${why}` : ""}.${queued}`;
}

const texts = (n) => (n === 1 ? "1 text" : `${n} texts`);

/** clearedLine({ released, rescheduled }) → what one click did, in counts. */
export function clearedLine(r = {}) {
  const released = Number(r.released) || 0;
  const back = Math.min(Number(r.rescheduled) || 0, released);
  const waiting = released - back;
  const parts = [];
  if (back) parts.push(`${texts(back)} ${back === 1 ? "is" : "are"} back on the schedule`);
  if (waiting) parts.push(`${texts(waiting)} ${waiting === 1 ? "stays a draft until you send it" : "stay drafts until you send them"}`);
  return parts.length ? `${parts.join("; ")}.` : "Cleared.";
}

/** laneStaleNote(held, kind) → for a stopped lane: how many of its held texts stay drafts when it goes again. */
export function laneStaleNote(held, kind) {
  const g = (held?.groups || []).find((x) => x.lane && x.kind === kind);
  return g ? heldStaleNote(g) : "";
}

/** HeldLines({ groups }) → one amber row per reason many machine texts wait on, at most three. */
export function HeldLines({ groups = [] }) {
  return groups.slice(0, 3).map((g) => (
    <div key={`${g.kind}:${g.reason}`} className="flex flex-wrap items-center gap-2">
      <span className="font-semibold">Held</span>
      <span className="min-w-0 flex-1">{heldLine(g)}</span>
    </div>
  ));
}

/** <StoppedLane trip held ownersPaused busy onClear /> — one stopped kind: why, when, and the button that lets it go. */
export function StoppedLane({ trip: t, held = null, ownersPaused = false, busy = false, onClear }) {
  const paused = ownersPaused && lanePage(t.kind) === "luxury";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="min-w-0 flex-1 basis-64">
        {tripLine(t)} {laneStaleNote(held, t.kind)}{t.at ? ` Stopped ${ago(t.at)}.` : ""}
        {paused ? " Texts to homeowners are paused, so this stays stopped." : selfLine(t)}
      </span>
      {!paused && (
        <button type="button" className={BTN} disabled={busy} onClick={() => onClear(t.kind)}>
          {busy ? "Starting…" : "Let it send again"}
        </button>
      )}
    </div>
  );
}

export default function LaneBreakerStrip() {
  const [trips, setTrips] = useState([]);
  const [held, setHeld] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [ownersPaused, setOwnersPaused] = useState(false);
  const [done, setDone] = useState("");

  useEffect(() => {
    let live = true;
    getLaneBreaker().then((r) => {
      if (!live) return;
      setTrips(Array.isArray(r?.trips) ? r.trips : []);
      setEnabled(r?.enabled !== false);
      setOwnersPaused(Boolean(r?.ownersPaused));
    }).catch(() => {});
    getHeldDrafts().then((r) => { if (live) setHeld(r?.held || null); }).catch(() => {});
    return () => { live = false; };
  }, []);

  const bulk = heldLines(held, { tripped: trips.map((t) => t.kind) });
  if (!trips.length && !bulk.length && !done) return null;

  const clear = async (kind) => {
    setBusy(kind);
    setError("");
    try {
      const r = await clearLaneBreaker(kind, { backOnClock: true });
      setTrips((ts) => ts.filter((t) => t.kind !== kind));
      setDone(clearedLine(r));
    } catch (e) {
      setError(e.message || "couldn't start it again");
    } finally {
      setBusy("");
    }
  };

  return (
    <section aria-label="Stopped itself" className="mb-3 space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
      {trips.length > 0 && <>
        <h2 className="font-semibold">Stopped itself</h2>
        {trips.map((t) => <StoppedLane key={t.kind} trip={t} held={held} ownersPaused={ownersPaused} busy={busy === t.kind} onClear={clear} />)}
        <p className="text-xs text-amber-800">
          Letting one send again puts the texts held in the last 4 days back on the schedule. Older ones stay drafts. Nothing goes out the moment you press it.
          {!enabled && " The check that stops them is switched off, so nothing new will be stopped."}
        </p>
      </>}
      <HeldLines groups={bulk} />
      {done && <p role="status" className="text-xs">{done}</p>}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </section>
  );
}
