// NextFollowUp.jsx — the Offers page's "Next step" and its status pill. What
// they say is decided in offer-place.js; these only draw it.

import React from "react";
import { Pill } from "./ui.jsx";

export { whenText } from "./offer-place.js";

const WORD_CLS = {
  needs_price: "bg-blue-100 text-blue-800",
  check: "bg-amber-100 text-amber-800",
  sent: "bg-sky-100 text-sky-800",
  countered: "bg-violet-100 text-violet-800",
  hot: "bg-orange-100 text-orange-800",
  yes: "bg-emerald-100 text-emerald-800",
  deal: "bg-emerald-100 text-emerald-800",
  accepted: "bg-emerald-100 text-emerald-800",
  passed: "bg-rose-100 text-rose-800",
};

/** <StatusWord word /> — the row's one status (offer-place.js statusWord). */
export function StatusWord({ word }) {
  return <Pill label={word.label} title={word.title || undefined} cls={WORD_CLS[word.key] || "bg-slate-100 text-slate-700"} />;
}

/**
 * <NextStep step onAct subject /> — a button when a person acts (with the day
 * it passes by itself, if it will), plain words when it's automatic, nothing
 * when it's over.
 *   onAct    null draws the step as words (the Offers list, where the row is the button)
 *   subject  who or which house, for a screen reader: "Price it: 12 Elm St"
 */
export default function NextStep({ step, onAct = null, subject = "", busy = false }) {
  if (!step) return null;
  if (step.who === "auto") return step.text ? <span className="sf-auto" title={step.title || undefined}>{step.text}</span> : null;
  return (
    <>
      {onAct ? (
        <button type="button" className="sf-act" onClick={onAct} disabled={busy} aria-label={subject ? `${step.label}: ${subject}` : undefined}>{step.label}</button>
      ) : <span className="sf-yours">{step.label}</span>}
      {step.passes && <small className="sf-passes">{step.passes}</small>}
    </>
  );
}
