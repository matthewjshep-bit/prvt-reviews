import React, { useState } from "react";

/**
 * <Fold title hint open>children</Fold> — a closed section that reads nothing
 * until it is first opened. A plain <details> mounts its children shut, so
 * every visit paid for lists nobody looked at. Once opened they stay mounted:
 * closing the fold keeps what was typed in it.
 */
export default function Fold({ title, hint = "", open = false, children }) {
  const [opened, setOpened] = useState(open);
  return (
    <details className="rounded-xl border border-slate-200 bg-white" open={open} onToggle={(e) => { if (e.currentTarget.open) setOpened(true); }}>
      <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
        {title}
        {hint && <span className="ml-2 font-normal text-slate-500">{hint}</span>}
      </summary>
      {opened && <div className="border-t border-slate-200 p-4">{children}</div>}
    </details>
  );
}
