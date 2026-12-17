import React, { useEffect, useRef, useState } from "react";
import { FileText, Loader2, Upload, X } from "lucide-react";
import { dealDocUrl, deleteDealDoc, listDealDocs, uploadDealDoc } from "./api.js";
import { shortDate } from "./deal-words.js";
import { BTN } from "./ui.jsx";

const DOC_KINDS = [
  "Purchase & sale", "Assignment", "Addendum", "Inspection", "Title", "Photos / other", "Other",
];

const fileSize = (n) =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

const readAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("could not be read"));
    r.readAsDataURL(file);
  });

/**
 * Files that live with the deal rather than with the offer: the signed
 * purchase & sale, addenda, title work, inspection reports. Fetched on open
 * instead of riding along on the deals list — most deals are never opened, and
 * the list endpoint is deliberately lean.
 *
 * `made`: the PDFs the app wrote for this deal ([{ label, href }]), above the
 * uploaded ones. `pickRef.current(kind)` opens the file picker with that kind
 * already chosen (the closing list's "Attach the signed contract").
 */
export default function DealDocuments({ offerId, made = [], pickRef = null, children = null, onUpdated }) {
  const [docs, setDocs] = useState(null);
  const [kind, setKind] = useState(DOC_KINDS[0]);
  const [uploading, setUploading] = useState(null); // null | { done, total }
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => {
    let live = true;
    listDealDocs(offerId)
      .then((d) => { if (live) setDocs(d); })
      .catch((e) => { if (live) { setError(e.message); setDocs([]); } });
    return () => { live = false; };
  }, [offerId]);
  useEffect(() => {
    if (!pickRef) return undefined;
    pickRef.current = (k) => { if (DOC_KINDS.includes(k)) setKind(k); fileRef.current?.click(); };
    return () => { pickRef.current = null; };
  }, [pickRef]);

  // One file per request, and each result replaces the whole list — so a
  // failure halfway through a batch still leaves what did land on screen.
  async function addFiles(list) {
    const files = [...(list || [])];
    if (!files.length) return;
    setError("");
    setUploading({ done: 0, total: files.length });
    const failed = [];
    for (const [i, file] of files.entries()) {
      try {
        const r = await uploadDealDoc(offerId, { name: file.name, kind, data: await readAsDataUrl(file) });
        setDocs(r.documents);
        if (r.offer) onUpdated?.(r.offer);
      } catch (e) {
        failed.push(`${file.name} — ${e.message}`);
      }
      setUploading({ done: i + 1, total: files.length });
    }
    setUploading(null);
    if (failed.length) setError(failed.join(" · "));
  }

  async function remove(doc) {
    if (!window.confirm(`Delete "${doc.name}"? This can't be undone.`)) return;
    setError("");
    try {
      setDocs(await deleteDealDoc(offerId, doc.id));
    } catch (e) {
      setError(e.message);
    }
  }

  const busy = Boolean(uploading);
  const row = "flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5";
  const open = "inline-flex min-w-0 items-center gap-1.5";
  const name = "block truncate text-sm font-medium underline decoration-slate-300 underline-offset-2";

  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">Documents</h3>
        {uploading && <span className="text-xs text-slate-600">Uploading {uploading.done}/{uploading.total}…</span>}
      </div>
      <div className="space-y-1.5">
        {made.map((m) => (
          <div key={m.label} className={row}>
            <a href={m.href} target="_blank" rel="noreferrer" className={open} title={`Open the ${m.label.toLowerCase()}`}>
              <FileText size={13} className="shrink-0 text-slate-500" />
              <span className="min-w-0"><span className={name}>{m.label}</span><span className="block text-xs text-slate-500">made here</span></span>
            </a>
          </div>
        ))}
        {docs === null && <div className="flex justify-center py-3"><Loader2 size={16} className="animate-spin text-slate-500" /></div>}
        {(docs || []).map((d) => (
          <div key={d.id} className={row}>
            <a href={dealDocUrl(offerId, d.id)} target="_blank" rel="noreferrer" className={open} title={`Open ${d.name}`}>
              <FileText size={13} className="shrink-0 text-slate-500" />
              <span className="min-w-0">
                <span className={name}>{d.name}</span>
                <span className="block text-xs text-slate-500">{d.kind} · {fileSize(d.size)} · {shortDate(d.createdAt)}</span>
              </span>
            </a>
            <button type="button" title="Delete this document" aria-label={`Delete ${d.name}`} onClick={() => remove(d)}
              className="shrink-0 rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700">
              <X size={14} />
            </button>
          </div>
        ))}

        {/* The kind is stamped at upload time — pick it first, then drop the
            files in. Re-labelling later is delete + re-upload, on purpose:
            these are signed originals, not a filing cabinet to reorganize. */}
        <div
          onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!busy) addFiles(e.dataTransfer?.files);
          }}
          className={`rounded-lg border border-dashed p-2.5 transition-colors ${dragging ? "border-blue-500 bg-blue-50" : "border-slate-300"}`}>
          <div className="flex flex-wrap items-center gap-2">
            <select value={kind} onChange={(e) => setKind(e.target.value)} disabled={busy}
              aria-label="Document type"
              className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs focus:border-blue-500 focus:outline-none">
              {DOC_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
            <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className={BTN}>
              {uploading ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />} Attach files
            </button>
            <input ref={fileRef} type="file" multiple className="hidden" aria-label="Attach files"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.doc,.docx,.xls,.xlsx"
              onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
            <span className="text-xs text-slate-500">{dragging ? "Drop them here" : "or drag them in. Up to 15 MB each."}</span>
          </div>
        </div>
      </div>
      {error && <div className="mt-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs text-red-700">{error}</div>}
      {children}
    </div>
  );
}
