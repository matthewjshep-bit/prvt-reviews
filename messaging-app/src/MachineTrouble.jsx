// MachineTrouble.jsx — one red line at the top of Offers and Deals when the
// machine has stopped something that brings in business (2026-11-23 audit,
// AH-1 and AH-6), and an amber one under it when something is degraded but
// not stopped (2026-12-10 audit R3). The Apify key was rejected for a week
// before anyone saw it: the warning was on Reports → Line and in #machine,
// which Matt doesn't open day to day.
//
// Reads GET /api/dashboard/machine (two small cursors, and the warnings the
// broker keeps five minutes) on open and every ten minutes while the page is
// up. Renders nothing when all is well, or when the
// read fails: this line never gets in the way of the page.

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

export default function MachineTrouble() {
  const [lines, setLines] = useState([]);
  useEffect(() => {
    let alive = true;
    const read = () => getMachineTrouble().then((r) => { if (alive) setLines(troubleLines(r)); }).catch(() => {});
    read();
    const t = setInterval(read, TROUBLE_POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return <TroubleLines lines={lines} />;
}
