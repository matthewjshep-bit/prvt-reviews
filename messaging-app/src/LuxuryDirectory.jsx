// LuxuryDirectory.jsx — Luxury → Sellers, where the Luxury page opens.
//
// One list (Matt, 2026-12-15: "efficient, effective, and minimal… a great way
// to keep track of sellers"). Every seller worth tracking is a row, grouped by
// stage: who they are and what they said, the stage, our offer, the day to go
// back, and a note. A change saves itself. Rules: shared/seller-leads.js.
//
// Our offer is tied to the seller on the row: the number, the day it went,
// and the written offer when there is one (Open offer), or Write offer to
// start one for them. A seller who only has a written offer out is listed too.
//
// Add seller (AddSeller.jsx) puts anyone else on it by hand.
//
// Everyone else who answered (a no, a wrong person, nothing clear) is folded
// away at the bottom; Track brings one up. Nothing here texts anyone.

import React, { useEffect, useRef, useState } from "react";
import { SELLER_READS, SELLER_STAGES, followUpDue, sellerBook, sellersByStage } from "@shared/seller-leads.js";
import { fmtMoney } from "@shared/offer-calc.js";
import { effectiveStatus, OFFER_STATUS } from "@shared/offer-status.js";
import { markSeller } from "./api.js";
import AddSeller from "./AddSeller.jsx";
import ContactLink from "./ContactLink.jsx";
import { saidLabel, worthARead } from "./OwnersAnswered.jsx";
import { ago } from "./ui.jsx";
import "./lux-directory.css";

const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const shortDay = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
};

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
function DayField({ value, onSave, ...rest }) {
  const [day, setDay] = useState(value);
  useEffect(() => setDay(value), [value]);
  const save = (v, opts) => { if (v !== value && dayToSave(v, opts)) onSave(v); };
  return <input type="date" {...rest} className={day ? "" : "lx-empty"} value={day}
    onChange={(e) => { setDay(e.target.value); save(e.target.value); }} onBlur={(e) => save(e.target.value, { leaving: true })} />;
}

function SellerRow({ row, today, busy, opening, onSave, onOpen, onNew }) {
  const who = row.name || row.street || "Lot owner";
  const due = followUpDue(row, today);
  const o = row.offer;
  const unsent = o && ["draft", "new"].includes(effectiveStatus(o));
  return (
    <article className="lx-row" aria-label={who} aria-busy={busy}>
      <div className="lx-who">
        <ContactLink contactId={row.contactId} name={who} party="owner" className="lx-name" />
        <small>
          {[row.name && row.street, SELLER_READS[row.read], row.at && ago(row.at)].filter(Boolean).join(" · ")}
        </small>
      </div>
      <select aria-label={`Stage for ${who}`} value={row.stage} onChange={(e) => onSave({ stage: e.target.value })}>
        {SELLER_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
      </select>
      <div className="lx-offercell">
        <SaveField inputMode="numeric" placeholder="$" aria-label={`Our offer to ${who}`} value={row.price ? fmtMoney(row.price) : ""}
          // A number typed on someone still waiting for one means the offer is out.
          onSave={(v) => onSave({ price: v, ...(v && (row.stage === "new" || row.stage === "talk") ? { stage: "offered" } : {}) })} />
        <small>
          {row.price && row.priceAt ? `${shortDay(row.priceAt)} · ` : ""}
          {o ? (
            <button type="button" onClick={() => onOpen?.(o)} aria-busy={opening === o.id}>
              {unsent ? "Finish draft offer" : `Open offer · ${OFFER_STATUS[effectiveStatus(o)]?.label || "offer"}`}
            </button>
          ) : (
            <button type="button" onClick={() => onNew?.(row.contactId, row.name || "")}>Write offer</button>
          )}
        </small>
      </div>
      <div className={due ? "lx-due" : ""}>
        <DayField aria-label={`Follow up with ${who}`} value={row.followUpOn || ""} onSave={(v) => onSave({ followUpOn: v })} />
        {due && <small>Follow up now</small>}
      </div>
      <SaveField aria-label={`Note on ${who}`} placeholder="Note" maxLength={500} value={row.note || ""} onSave={(v) => onSave({ note: v })} />
    </article>
  );
}

/** The page from its rows (exported for the test). */
export function SellerList({ leads = [], offers = [], owners = [], more = 0, today = localDay(), busyId = "", error = "", opening = "",
  onSave = () => {}, onTrack = null, onAdded = null, onOpen, onNew, onAdvanced }) {
  const rows = sellerBook({ leads, offers });
  const groups = sellersByStage(rows, today).filter((g) => g.rows.length);
  // The pill doesn't count these, so the ones nobody could place come first and say so.
  const unread = owners.filter(worthARead);
  const rest = [...unread, ...owners.filter((o) => !worthARead(o))];
  return (
    <section className="lx" aria-label="Sellers">
      {error && <p role="alert" className="lx-error">{error}</p>}
      {onAdded && <AddSeller listed={new Set(rows.map((r) => r.contactId))} onAdded={onAdded} />}
      {groups.length ? (
        <div className="lx-table">
          <div className="lx-head" aria-hidden="true">
            <span>Seller</span><span>Stage</span><span>Our offer</span><span>Follow up</span><span>Note</span>
          </div>
          {groups.map((g) => (
            <div key={g.key} role="group" aria-label={g.label}>
              <h2>{g.label} <b>{g.rows.length}</b></h2>
              {g.rows.map((r) => (
                <SellerRow key={r.contactId} row={r} today={today} busy={busyId === r.contactId} opening={opening}
                  onSave={(patch) => onSave(r, patch)} onOpen={onOpen} onNew={onNew} />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <p className="lx-none">No sellers yet. An owner who answers with interest shows here, and so does anyone you add or send an offer.</p>
      )}
      {!!owners.length && (
        <details className="lx-rest">
          <summary>
            Answered, not a lead <b>{owners.length}{more > 0 ? "+" : ""}</b>{unread.length > 0 && ` · ${unread.length} worth a read`}
          </summary>
          <ul>
            {rest.map((o) => (
              <li key={o.contactId}>
                <ContactLink contactId={o.contactId} name={o.name || o.street || "Lot owner"} party="owner" className="lx-name" />
                <span>{[o.name && o.street, saidLabel(o.said) || "worth a read", ago(o.at)].filter(Boolean).join(" · ")}</span>
                {onTrack && (
                  <button type="button" onClick={() => onTrack(o)} aria-label={`Track ${o.name || o.street || "this owner"} as a seller`}>Track</button>
                )}
              </li>
            ))}
          </ul>
          {more > 0 && <p>Showing the newest {owners.length}; up to {more} more answered earlier.</p>}
        </details>
      )}
      {onAdvanced && <button type="button" className="lx-quiet" onClick={onAdvanced}>All luxury offers</button>}
    </section>
  );
}

/** The page: the list, and its saves (one at a time, each laid over the last). */
export function SellerDirectory({ leads = [], offers = [], owners = [], more = 0, reload, onOpen, onNew, opening, onAdvanced }) {
  const [busyId, setBusy] = useState("");
  const [error, setError] = useState("");
  const queue = useRef(Promise.resolve());
  const save = (person, patch) => { queue.current = queue.current.then(() => saveOne(person, patch)); };
  const saveOne = async (person, patch) => {
    setBusy(person.contactId);
    setError("");
    try {
      // A seller listed off a written offer alone has no mark yet: the first save keeps their stage.
      const first = person.offerOnly ? { stage: person.stage } : {};
      await markSeller(person.contactId, { ...first, ...patch, street: person.street || "" });
      await reload?.();
    } catch (e) {
      setError(`${person.name || person.street || "That seller"} didn't save: ${e?.message || "try again"}`);
    } finally { setBusy(""); }
  };
  return (
    <SellerList leads={leads} offers={offers} owners={owners} more={more} busyId={busyId} error={error} opening={opening}
      onSave={save} onTrack={(o) => save(o, { stage: "new" })} onAdded={() => reload?.()} onOpen={onOpen} onNew={onNew} onAdvanced={onAdvanced} />
  );
}
