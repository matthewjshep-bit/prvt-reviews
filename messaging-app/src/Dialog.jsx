// Dialog.jsx — the shell every window over the offer uses (Send, the contracts, the net sheet).
// It takes the focus and gives it back, keeps Tab inside, and Escape closes the window on top and
// nothing under it: Escape in the send window used to close the editor behind it and take the
// message along (2026-12-16). Escape and a click outside ask first once you've typed in it; the
// window's own Close doesn't.

import React, { useEffect, useRef } from "react";

const STOPS = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
let windows = [];   // the windows on screen, the top one last

/** <Dialog label onClose width?>: `label` names the window for a screen reader. */
export default function Dialog({ label, onClose, width = "max-w-2xl", children }) {
  const panel = useRef(null);
  const typed = useRef(false);
  const slip = useRef(null);   // Escape, or a click outside: easy to do by accident
  slip.current = () => { if (!typed.current || window.confirm("Close this window? What you typed in it isn't kept.")) onClose?.(); };
  useEffect(() => {
    const me = panel.current;
    const opener = document.activeElement;
    windows = [...windows, me];
    if (!me.contains(opener)) me.focus();
    const onKey = (e) => {
      if (windows.at(-1) !== me) return;
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        slip.current();
      } else if (e.key === "Tab") {
        const stops = [...me.querySelectorAll(STOPS)].filter((x) => x.offsetParent);
        const at = document.activeElement;
        const edge = e.shiftKey ? stops[0] : stops.at(-1);
        if (stops.length && (at === edge || !me.contains(at) || (e.shiftKey && at === me))) {
          e.preventDefault();
          (e.shiftKey ? stops.at(-1) : stops[0]).focus();
        }
      }
    };
    // Capture: ahead of the page's own Escape (the editor sheet, the offer popout).
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      windows = windows.filter((w) => w !== me);
      opener?.focus?.();
    };
  }, []);
  return (
    // Mouse down, not click: dragging a selection out of the message box isn't a close.
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-2 sm:p-8"
      onMouseDown={(e) => { if (e.target === e.currentTarget) slip.current(); }}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label} onInput={() => { typed.current = true; }}
        className={`w-full ${width} rounded-2xl bg-white p-4 shadow-xl outline-none sm:p-5`}>
        {children}
      </div>
    </div>
  );
}
