// SaveBar.jsx — the one Save on a long settings page. It stays on screen
// while the page scrolls and says whether there is anything to save.
import React from "react";
import { Check, Loader2 } from "lucide-react";
import { BTN_PRIMARY } from "./ui.jsx";

export default function SaveBar({ dirty, saving = false, saved = false, error = "", onSave }) {
  return (
    <div className="sticky bottom-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-t-xl border border-slate-200 bg-white px-4 py-3 shadow-[0_-4px_12px_rgba(15,23,42,0.08)]">
      <button type="button" className={BTN_PRIMARY} disabled={saving || !dirty} onClick={onSave}>
        {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} {saving ? "Saving…" : "Save"}
      </button>
      <span role="status" className={`text-sm ${dirty ? "font-semibold text-amber-800" : saved ? "font-semibold text-emerald-700" : "text-slate-500"}`}>
        {dirty ? "Unsaved changes" : saved ? "Saved" : "No changes"}
      </span>
      {error && <span role="alert" className="text-sm text-red-700">{error}</span>}
    </div>
  );
}
