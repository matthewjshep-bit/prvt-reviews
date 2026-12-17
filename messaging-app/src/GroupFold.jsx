// GroupFold.jsx — one closed group on a long settings page. Folded parts stay
// mounted, so a box half typed in survives folding it away.
import React from "react";

export default function GroupFold({ id, title, hint, open, onOpen, children }) {
  return (
    <details id={id} open={open} onToggle={(e) => { if (e.target === e.currentTarget) onOpen(e.currentTarget.open); }}
      className="scroll-mt-28 rounded-xl border border-slate-200 bg-white sm:scroll-mt-16">
      <summary className="cursor-pointer select-none px-4 py-3 text-sm font-bold text-slate-900 hover:bg-slate-50">
        {title}<span className="ml-2 font-normal text-slate-600">{hint}</span>
      </summary>
      <div className="space-y-5 border-t border-slate-200 p-3 sm:p-4">{children}</div>
    </details>
  );
}
