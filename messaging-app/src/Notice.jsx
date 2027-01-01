// Notice.jsx — the one notice at the top of Offers, Deals and Luxury, there
// only when a person has something to fix (2026-12-16; up to five lines used
// to stack above the first offer).
//
//   red     every stop that costs business on any page: a rejected key, a
//           revenue job that stopped. Never cut: the Apify key was refused for
//           a week before anyone saw it.
//   amber   this page's own automatic texts stopped themselves (the lane
//           breaker), with the way to Automation, where they are started again.
//           Not on Offers (Matt, 2026-12-31: Offers is for looking at offers;
//           the follow-ups are the machine's to handle). A stopped agent text
//           is said in Slack (Needs Matt) and on Automation.
//
// Warnings that stop nothing, the week's job table and "Let it send again"
// are on Automation. Reads two light cursors on open and every ten minutes.

import React, { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { lanePage, laneLabel, tripReason } from "@shared/lane-breaker.js";
import { getLaneBreaker, getMachineTrouble } from "./api.js";
import { TROUBLE_POLL_MS, troubleLines } from "./MachineTrouble.jsx";
import { ago } from "./ui.jsx";

/**
 * stoppedLine(page, breaker) → the amber line, or "". The newest stop first,
 * the rest counted. While homeowners' texts are paused by hand, their own
 * stop is nothing to act on, so Luxury says nothing about it.
 */
export function stoppedLine(page, breaker = null) {
  const trips = (breaker?.trips || []).filter((t) => lanePage(t.kind) === page && !(page === "luxury" && breaker.ownersPaused))
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  if (!trips.length) return "";
  const t = trips[0];
  const why = tripReason(t);
  const more = trips.length > 1 ? ` ${trips.length - 1} more kind${trips.length > 2 ? "s" : ""} of text stopped too.` : "";
  return `Automatic ${laneLabel(t.kind)} stopped themselves${t.at ? ` ${ago(t.at)}` : ""}${why ? `: ${why}` : ""}.${more}`;
}

const Line = ({ children }) => (
  <p className="flex items-start gap-2">
    <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
    <span>{children}</span>
  </p>
);

// Pages that never carry the amber line.
const QUIET = new Set(["offers"]);

/** The notice from its reads (exported for the test). */
export function NoticeLines({ page, trouble = null, breaker = null, onAutomation }) {
  const red = troubleLines(trouble).filter((l) => l.level !== "warn");
  const stopped = QUIET.has(page) ? "" : stoppedLine(page, breaker);
  return (
    <>
      {red.length > 0 && (
        <div role="alert" className="mb-3 space-y-1 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {red.map((l) => <Line key={l.id || l.text}>{l.text}</Line>)}
        </div>
      )}
      {stopped && (
        <div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <Line>
            {stopped}{" "}
            <button type="button" onClick={onAutomation} className="font-semibold underline underline-offset-2">Open Automation</button>
          </Line>
        </div>
      )}
    </>
  );
}

/** <Notice page go /> — `page`: "offers" | "deals" | "luxury". */
export default function Notice({ page, go }) {
  const [trouble, setTrouble] = useState(null);
  const [breaker, setBreaker] = useState(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      getMachineTrouble().then((r) => { if (live) setTrouble(r); }).catch(() => {});
      if (!QUIET.has(page)) getLaneBreaker().then((r) => { if (live) setBreaker(r); }).catch(() => {});
    };
    read();
    const t = setInterval(read, TROUBLE_POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, []);
  return <NoticeLines page={page} trouble={trouble} breaker={breaker} onAutomation={() => go({ lane: "agents", view: "advanced" })} />;
}
