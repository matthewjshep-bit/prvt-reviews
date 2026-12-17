// AskFirst.jsx — a question before a switch that starts something on its own.
// The safe answer has the focus, so Enter and Esc both leave things as they are
// (window.confirm puts it on OK).
import React from "react";
import { BTN, BTN_PRIMARY } from "./ui.jsx";

export default function AskFirst({ title, children, no, yes, onNo, onYes, busy = false }) {
  const id = React.useId();
  return (
    <div role="alertdialog" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onNo(); } }}
      className="rounded-lg border border-amber-300 bg-amber-50 p-3">
      <h3 id={`${id}-t`} className="text-sm font-bold text-slate-900">{title}</h3>
      <div id={`${id}-d`} className="mt-1 text-sm text-slate-700">{children}</div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" autoFocus className={BTN_PRIMARY} disabled={busy} onClick={onNo}>{no}</button>
        <button type="button" className={BTN} disabled={busy} onClick={onYes}>{busy ? "Saving…" : yes}</button>
      </div>
    </div>
  );
}
