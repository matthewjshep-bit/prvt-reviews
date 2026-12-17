// AddSeller.jsx — Luxury → Sellers: put someone on the list by hand (Matt,
// 2026-12-15: "need a way to manually add sellers in the luxury lane to keep
// track of"). Pick a contact already in GHL, or type a new person and the
// broker finds them by phone or makes the contact (ghl-broker/lot-finder.js
// addSeller). Nothing here texts anyone.

import React, { useState } from "react";
import { SELLER_STAGES } from "@shared/seller-leads.js";
import { addSeller } from "./api.js";
import AddressInput from "./AddressInput.jsx";
import ContactSearch from "./ContactSearch.jsx";

const EMPTY = { contactId: "", name: "", phone: "", address: "", stage: "new", note: "" };

/** What to say once they're on: names the GHL contact when the phone matched one. */
export const addedLine = ({ name = "", matched = false } = {}, address = "") => {
  const who = name || address.split(",")[0].trim() || "Seller";
  return matched ? `That phone was already in GHL as ${who}, so ${who} is on the list.` : `${who} is on the list.`;
};

/** The form (its own export for the test). `listed`: contact ids already on the list. */
export function AddSellerForm({ listed = new Set(), onAdded, onCancel }) {
  const [f, setF] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await addSeller(f);
      await onAdded?.(addedLine(r, f.address));
    } catch (err) {
      setError(err?.message || "That didn't save, try again");
      setBusy(false);
    }
  };
  const ready = Boolean(f.contactId || f.name.trim() || f.phone.trim() || f.address.trim());
  return (
    <form className="lx-add" aria-label="Add a seller" onSubmit={submit} onKeyDown={(e) => { if (e.key === "Escape" && !busy) onCancel?.(); }}>
      {f.contactId ? (
        <p className="lx-picked">
          <b>{f.name || "GHL contact"}</b> {f.phone}
          <button type="button" disabled={busy} onClick={() => setF((x) => ({ ...x, contactId: "", name: "", phone: "" }))}>Change</button>
        </p>
      ) : (
        <>
          <ContactSearch autoFocus busy={busy} placeholder="Find them in GHL, or type below"
            isTaken={(c) => listed.has(c.id)} takenLabel="on the list"
            onPick={(c) => setF((x) => ({ ...x, contactId: c.id, name: c.name || "", phone: c.phone || "" }))} />
          <div className="lx-addgrid">
            <label>Name<input value={f.name} onChange={set("name")} maxLength={120} autoComplete="off" /></label>
            <label>Phone<input type="tel" value={f.phone} onChange={set("phone")} maxLength={40} autoComplete="off" /></label>
          </div>
        </>
      )}
      <div className="lx-addgrid">
        <label>Property address<AddressInput className="" value={f.address} onChange={(address) => setF((x) => ({ ...x, address }))} /></label>
        <label>Stage
          <select value={f.stage} onChange={set("stage")}>
            {SELLER_STAGES.filter((s) => s.key !== "closed").map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
      </div>
      <label>Note<input value={f.note} onChange={set("note")} maxLength={500} autoComplete="off" /></label>
      {error && <p role="alert" className="lx-error">{error}</p>}
      <div className="lx-addgo">
        <button type="submit" className="lx-primary" disabled={busy || !ready}>{busy ? "Adding…" : "Add seller"}</button>
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        <small>Saves them as a contact in GHL. Nothing is texted.</small>
      </div>
    </form>
  );
}

/** The button, and the form it opens. */
export default function AddSeller({ listed, onAdded }) {
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState("");
  if (open) return <AddSellerForm listed={listed} onCancel={() => setOpen(false)} onAdded={async (line) => { await onAdded?.(); setSaid(line); setOpen(false); }} />;
  return (
    <div className="lx-addbar">
      <span role="status">{said}</span>
      <button type="button" className="lx-primary" onClick={() => { setSaid(""); setOpen(true); }}>+ Add seller</button>
    </div>
  );
}
