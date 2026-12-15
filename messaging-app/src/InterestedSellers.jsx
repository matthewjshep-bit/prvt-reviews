// InterestedSellers.jsx — the Luxury page's board of owners who said something
// other than no (Matt, 2026-12-14: "a better way to keep track of these people
// who replied affirmatively in our luxury tab"). Rules: shared/seller-leads.js.
//
// Three groups: needs your number, number given, follow up later. Each owner
// carries the house, the gist of their answer, and what Matt sets: the stage,
// his number, the day to go back and a note. A change saves itself; nothing
// here texts anyone. Everyone else who answered stays in the strip under it,
// where Track puts a misread one on the board.

import React, { useEffect, useRef, useState } from "react";
import { SELLER_READS, SELLER_STAGES, followUpDue, sellersByStage } from "@shared/seller-leads.js";
import { fmtMoney } from "@shared/offer-calc.js";
import { markSeller } from "./api.js";
import ContactLink from "./ContactLink.jsx";
import { OwnersAnsweredStrip } from "./OwnersAnswered.jsx";
import { ago } from "./ui.jsx";
import "./lux-directory.css";

const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// A box that saves when Matt leaves it or presses Enter, and follows the saved value otherwise.
function SaveField({ value, onSave, ...rest }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => { if (text.trim() !== value) onSave(text.trim()); };
  return <input {...rest} value={text} onChange={(e) => setText(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />;
}

// The day, saved once it is whole: typing a year passes through 0002 and 0020,
// and a half-typed date reads as empty, so a clear waits until he leaves the box.
export const dayToSave = (v, { leaving = false } = {}) => (v ? Number(v.slice(0, 4)) >= 2020 : leaving);
function DayField({ value, onSave }) {
  const [day, setDay] = useState(value);
  useEffect(() => setDay(value), [value]);
  const save = (v, opts) => { if (v !== value && dayToSave(v, opts)) onSave(v); };
  return <input type="date" value={day} onChange={(e) => { setDay(e.target.value); save(e.target.value); }} onBlur={(e) => save(e.target.value, { leaving: true })} />;
}

export function SellerLead({ lead, today, busy = false, onSave }) {
  const who = lead.name || lead.street || "Lot owner";
  const due = followUpDue(lead, today);
  return (
    <article className="lx-lead" aria-label={who} aria-busy={busy}>
      <div className="lx-name">
        <ContactLink contactId={lead.contactId} name={who} party="owner" />
        <small>
          {lead.name && lead.street ? `${lead.street} · ` : ""}
          {SELLER_READS[lead.read] || "added by you"}
          {lead.at ? ` · ${ago(lead.at)}` : ""}
        </small>
      </div>
      <label>Stage
        <select value={lead.stage} onChange={(e) => onSave({ stage: e.target.value })}>
          {SELLER_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
      </label>
      <label>Your number
        <SaveField inputMode="numeric" placeholder="$" value={lead.price ? fmtMoney(lead.price) : ""}
          // A number typed on someone still waiting for one means it's been given.
          onSave={(v) => onSave({ price: v, ...(v && lead.stage === "new" ? { stage: "offered" } : {}) })} />
      </label>
      <label className={due ? "lx-due" : ""}>{due ? "Follow up now" : "Follow up"}
        <DayField value={lead.followUpOn || ""} onSave={(v) => onSave({ followUpOn: v })} />
      </label>
      <label className="lx-note">Note
        <SaveField placeholder="What they said, what's next" maxLength={500} value={lead.note || ""} onSave={(v) => onSave({ note: v })} />
      </label>
    </article>
  );
}

/** The board from its rows (exported for the test). Nothing when no one is on it. */
export function SellerBoard({ leads = [], today = localDay(), busyId = "", error = "", onSave = () => {} }) {
  if (!leads.length && !error) return null;
  return (
    <section className="lx lx-board" aria-label="Interested sellers">
      <h2>Interested sellers · {leads.length}</h2>
      {error && <p role="alert" className="lx-error">{error}</p>}
      {sellersByStage(leads, today).filter((g) => g.rows.length).map((g) => (
        <div key={g.key}>
          <h3>{g.label} · {g.rows.length}</h3>
          {g.rows.map((l) => <SellerLead key={l.contactId} lead={l} today={today} busy={busyId === l.contactId} onSave={(patch) => onSave(l, patch)} />)}
        </div>
      ))}
    </section>
  );
}

// `strip={false}` on Luxury → Sellers: the seller list under the board holds
// everyone else who answered, each with a Track button (LuxuryDirectory.jsx).
export function InterestedSellers({ leads = [], owners = [], more = 0, reload, strip = true }) {
  const [busyId, setBusy] = useState("");
  const [error, setError] = useState("");
  // One save at a time: each is laid over the last one saved, so two at once would lose one.
  const queue = useRef(Promise.resolve());
  const save = (person, patch) => { queue.current = queue.current.then(() => saveOne(person, patch)); };
  const saveOne = async (person, patch) => {
    setBusy(person.contactId);
    setError("");
    try {
      await markSeller(person.contactId, { ...patch, street: person.street || "" });
      await reload?.();
    } catch (e) {
      setError(`${person.name || person.street || "That owner"} didn't save: ${e?.message || "try again"}`);
    } finally { setBusy(""); }
  };
  return (
    <>
      <SellerBoard leads={leads} busyId={busyId} error={error} onSave={save} />
      {strip && <OwnersAnsweredStrip owners={owners} more={more} onTrack={(o) => save(o, { stage: "new" })} />}
    </>
  );
}
