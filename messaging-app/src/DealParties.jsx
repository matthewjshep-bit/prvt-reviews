import React, { useState } from "react";
import { Mail, MessageSquare, Pencil, Phone, Plus } from "lucide-react";
import { PARTY_ROLES, PARTY_LABEL, resolveParties, partyName } from "@shared/deal-parties.js";
import { plainItem } from "@shared/deal-checklist.js";
import { updateDeal } from "./api.js";
import { BTN } from "./ui.jsx";
import ContactLink from "./ContactLink.jsx";
import ContactSearch from "./ContactSearch.jsx";

const inputCls = "w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm focus:border-blue-500 focus:outline-none";
// The one buying it is the Assignee on the paper and the Buyer here.
const roleLabel = (role) => plainItem(PARTY_LABEL[role]);
const SOURCE_WORDS = { offer: "from the offer", "committed buyer": "buying it", "PSA settings": "from your contract settings", "the offer's PSA": "from the offer's contract" };
const EMPTY = { contactId: "", name: "", company: "", phone: "", email: "", note: "" };
const orList = (a) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} or ${a[a.length - 1]}` : a[0] || "");
const digits = (p) => String(p || "").replace(/[^\d+]/g, "");

/**
 * Who else is on the deal (shared/deal-parties.js): title, the seller's
 * agent, a buyer's agent, the lender, the buyer. One row each; a row
 * filled in from what the app already knows says where from, and editing it
 * stores the deal's own copy. The ones nobody has named are behind one link.
 */
export default function DealParties({ offer, settings, onUpdated }) {
  const parties = resolveParties(offer, settings || {});
  const [editing, setEditing] = useState(null); // null | { role, fields }
  const [showEmpty, setShowEmpty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [saved, setSaved] = useState(false);
  // Saves as you go (2026-11-23, no Save button): a contact picked from GHL at
  // once, a typed field when you leave it. Done closes the row; Clear takes
  // the deal's own copy off.
  async function save(role, value, { close = false } = {}) {
    setError(""); setBusy(true); setSaved(false);
    try {
      const r = await updateDeal(offer.id, { parties: { [role]: value } });
      if (r?.offer) onUpdated(r.offer);
      setSaved(true);
      if (close) setEditing(null);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  // Against what the row last held (opened with, or last saved), so leaving
  // a field untouched never stores a copy of a party the app only inferred.
  const changed = (role, fields) => Object.keys(EMPTY).some((k) => String(fields[k] || "") !== String(editing?.last?.[k] || ""));
  const hasAny = (fields) => Object.keys(EMPTY).some((k) => String(fields[k] || "").trim());
  const commit = (role, fields) => {
    if (!hasAny(fields) || !changed(role, fields)) return;
    setEditing((e) => (e && e.role === role ? { ...e, last: fields } : e));
    save(role, fields);
  };

  const named = PARTY_ROLES.filter((r) => parties[r] || editing?.role === r);
  const empty = PARTY_ROLES.filter((r) => !named.includes(r));
  const emptyWords = empty.map((r) => (r === "title" ? "title" : `${r === "lender" ? "a " : "the "}${roleLabel(r).toLowerCase()}`));

  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold text-slate-900">People</h3>
      <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
        {(showEmpty ? PARTY_ROLES : named).map((role) => {
          const p = parties[role];
          const open = editing?.role === role;
          return (
            <div key={role} className="px-3 py-2">
              <div className="flex items-center gap-3">
                <span className="w-24 shrink-0 text-xs font-semibold text-slate-600">{roleLabel(role)}</span>
                <span className="min-w-0 flex-1 truncate text-sm">
                  {p ? (
                    <>
                      {p.contactId
                        ? <ContactLink contactId={p.contactId} name={p.name || p.company} party={role === "assignee" ? "investor" : "agent"} className="font-medium" />
                        : <span className="font-medium">{p.name || p.company}</span>}
                      {p.name && p.company && <span className="text-slate-500"> · {p.company}</span>}
                      {!p.stored && SOURCE_WORDS[p.source] && <span className="ml-1.5 text-xs text-slate-500">{SOURCE_WORDS[p.source]}</span>}
                    </>
                  ) : <span className="text-slate-500">not set</span>}
                </span>
                <span className="flex shrink-0 items-center gap-0.5 text-slate-500">
                  {p?.phone && <a href={`tel:${digits(p.phone)}`} title={`Call ${partyName(p)}`} className="rounded p-1 hover:bg-slate-100 hover:text-slate-800"><Phone size={14} /></a>}
                  {p?.phone && <a href={`sms:${digits(p.phone)}`} title={`Text ${partyName(p)}`} className="rounded p-1 hover:bg-slate-100 hover:text-slate-800"><MessageSquare size={14} /></a>}
                  {p?.email && <a href={`mailto:${p.email}`} title={`Email ${partyName(p)}`} className="rounded p-1 hover:bg-slate-100 hover:text-slate-800"><Mail size={14} /></a>}
                  {!open && (
                    <button type="button" title={p ? "Edit" : "Add"} aria-label={`${p ? "Edit" : "Add"} ${roleLabel(role).toLowerCase()}`} className="rounded p-1 hover:bg-slate-100 hover:text-slate-800"
                      onClick={() => { const fields = { ...EMPTY, ...(p || {}) }; setSaved(false); setEditing({ role, fields, last: fields }); }}>
                      {p ? <Pencil size={14} /> : <span className="px-1 text-xs font-semibold text-blue-700">Add</span>}
                    </button>
                  )}
                </span>
              </div>
              {open && (
                <div className="mt-2 space-y-2">
                  <ContactSearch busy={busy} autoFocus placeholder={`Find the ${roleLabel(role).toLowerCase()} in your contacts, or type below`}
                    onPick={(c) => {
                      const fields = { ...editing.fields, contactId: c.id, name: c.name || "", phone: c.phone || "", email: c.email || "" };
                      setEditing((e) => ({ ...e, fields }));
                      commit(role, fields);
                    }} />
                  <div className="grid grid-cols-2 gap-2">
                    {[["name", "Name"], ["company", "Company"], ["phone", "Phone"], ["email", "Email"]].map(([k, label]) => (
                      <input key={k} className={inputCls} placeholder={label} aria-label={label} value={editing.fields[k]}
                        onChange={(e) => setEditing((x) => ({ ...x, fields: { ...x.fields, [k]: e.target.value } }))}
                        onBlur={() => commit(role, editing.fields)} />
                    ))}
                  </div>
                  <input className={inputCls} placeholder="Note (file number, officer's assistant…)" aria-label="Note" value={editing.fields.note}
                    onChange={(e) => setEditing((x) => ({ ...x, fields: { ...x.fields, note: e.target.value } }))}
                    onBlur={() => commit(role, editing.fields)} />
                  {editing.fields.contactId && (
                    <p className="text-xs text-slate-500">Linked to a contact. <button type="button" className="underline" onClick={() => { const fields = { ...editing.fields, contactId: "" }; setEditing((x) => ({ ...x, fields })); commit(role, fields); }}>Unlink</button></p>
                  )}
                  <div className="flex items-center gap-1.5">
                    <button type="button" className={BTN} disabled={busy}
                      onClick={() => { if (hasAny(editing.fields) && changed(role, editing.fields)) save(role, editing.fields, { close: true }); else setEditing(null); }}>Done</button>
                    <span className="text-xs text-slate-500" aria-live="polite">{busy ? "Saving…" : saved ? "Saved" : "Saves when you leave a field."}</span>
                    {p?.stored && <button type="button" className={`${BTN} ml-auto`} disabled={busy} onClick={() => save(role, null, { close: true })}>Clear</button>}
                  </div>
                </div>
              )}
              {p?.note && !open && <p className="mt-0.5 pl-[6.75rem] text-xs text-slate-500">{p.note}</p>}
            </div>
          );
        })}
        {!showEmpty && empty.length > 0 && (
          <button type="button" onClick={() => setShowEmpty(true)}
            className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs font-semibold text-blue-700 hover:bg-slate-50">
            <Plus size={13} className="shrink-0" /> Add {orList(emptyWords)}
          </button>
        )}
      </div>
      {error && <p className="text-xs text-rose-700">{error}</p>}
    </div>
  );
}
