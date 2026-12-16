// LazyFold.jsx — a closed section that mounts what's inside the first time
// it opens, so a page never makes a read nobody asked to see. It stays
// mounted after that: closing it and opening it again reads nothing new.

import React, { useId, useState } from "react";
import { ChevronDown } from "lucide-react";

export default function LazyFold({ title, note = "", defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  const [opened, setOpened] = useState(defaultOpen);
  const id = useId();
  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <h2>
        <button type="button" aria-expanded={open} aria-controls={id}
          onClick={() => { setOpen(!open); setOpened(true); }}
          className="flex min-h-11 w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left hover:bg-slate-50">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-slate-800">{title}</span>
            {note && <span className="block text-xs text-slate-500">{note}</span>}
          </span>
          <ChevronDown size={16} aria-hidden="true" className={`shrink-0 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </h2>
      <div id={id} hidden={!open} className="border-t border-slate-100 px-4 py-4">{opened && children}</div>
    </section>
  );
}
