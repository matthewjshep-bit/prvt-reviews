// OfferList.jsx — the Offers page's list: one row per offer, or per person
// when what they need isn't about one house. A row says the house and the
// person, our number, one status word and one next step (offer-place.js), and
// under them why it needs you. A click anywhere on the row opens it (it bubbles
// from the name, which is the button a keyboard reaches); the button does the
// one thing, and Edit offer beside it opens the editor. Nothing here sends anything.

import React, { useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { fmtMoney } from "@shared/offer-calc.js";
import { shortMoney } from "@shared/deal-pulse.js";
import { agreedNumber, nextStep, statusWord, theirNumber } from "./offer-place.js";
import { passWhen } from "./needs-view.js";
import NextStep, { StatusWord } from "./NextFollowUp.jsx";
import { searchContacts } from "./api.js";
import StarButton from "./StarButton.jsx";

const day = (iso) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles", ...(Date.now() - t > 300 * 86400000 ? { year: "numeric" } : {}) }) : "";
};
const own = (e) => e.stopPropagation();   // the button's press isn't the row's

/** What the agent gave us to price from: their words, and the figures on the draft. */
function Given({ offer }) {
  const facts = [["Asking", offer.askingPrice], ["ARV", offer.arv], ["Repairs", offer.repairs]]
    .filter(([, n]) => Number(n) > 0).map(([k, n]) => `${k} ${shortMoney(n)}`);
  // Their words, not the link they pasted or our own [note] on it.
  const words = String(offer.autoUnderwrite?.message || "").replace(/https?:\/\/\S+|\[[^\]]*(?:\]|$)/g, "").trim();
  if (!facts.length && !words) return null;
  return <span className="sf-given">{facts.join(" · ")}{facts.length && words ? " · " : ""}{words && `They said: “${words}”`}</span>;
}

/**
 * <OfferRow offer ctx onOpen onAct onStar busy starBusy /> — onAct(action, offer) is the button's
 * press, and onAct("edit", offer) Edit offer's; onStar(offer, HOT_ON | HOT_OFF) the ★'s
 * (StarButton.jsx: a star is Hot). Edit offer is on every row but a deal's and
 * one whose button already opens the editor (Price it, Check the price, Review and send).
 */
export function OfferRow({ offer: o, ctx, onOpen, onAct, onStar = null, busy = false, starBusy = false }) {
  const [street, ...city] = String(o.address || "No address yet").split(",");
  const step = nextStep(o, ctx);
  const ask = step?.who === "you" && step.why ? step : null;
  const theirs = theirNumber(o);
  const agreed = agreedNumber(o);
  const pricing = step?.action === "price" && !(Number(o.cashAmount) > 0);
  const editable = onAct && !o.deal && step?.action !== "price";
  return (
    <li className="sf-row" onClick={onOpen}>
      {/* The ★ beside the house; the spot is kept on a row that can't take one, so the streets line up. */}
      <span className="sf-lead">
        <span className="sf-star-spot">{onStar && <StarButton offer={o} onToggle={onStar} busy={starBusy} />}</span>
        <button type="button" className="sf-open" data-offer-row={o.id} aria-busy={busy || undefined}>
          <strong>{street}</strong> <span className="sf-locality">{city.join(",").trim()}</span>
          <small>{[o.contactName || "No contact", day(o.createdAt)].filter(Boolean).join(" · ")}</small>
        </button>
      </span>
      <span className="sf-money">
        <strong>{Number(o.cashAmount) > 0 ? fmtMoney(Math.round(o.cashAmount)) : "—"}</strong>
        {theirs > 0 && <small>They want {fmtMoney(theirs)}</small>}
        {agreed > 0 && <small>Agreed {fmtMoney(agreed)}</small>}
      </span>
      <span className="sf-word"><StatusWord word={statusWord(o, ctx)} /></span>
      {(ask || pricing) && (
        <span className="sf-why">
          {ask && <span title={ask.title || undefined}>{ask.why}</span>}
          {ask?.note && <span className="sf-given">{ask.note}</span>}
          {pricing && <Given offer={o} />}
        </span>
      )}
      <span className="sf-next" onClick={step?.who === "you" ? own : undefined}>
        {step && <NextStep step={step} onAct={onAct ? () => onAct(step.action, o) : null} subject={street} busy={busy} />}
        {editable && (
          <button type="button" className="sf-edit" aria-label={`Edit offer: ${street}`} title="Open the full offer to change it"
            disabled={busy} onClick={(e) => { own(e); onAct("edit", o); }}>
            <Pencil size={12} aria-hidden="true" /> Edit offer
          </button>
        )}
      </span>
    </li>
  );
}

/** <PersonRow person onOpen onAct /> — something a person needs that isn't about one offer. */
export function PersonRow({ person: p, onOpen, onAct }) {
  const name = p.name || "No name on file";
  const street = String(p.address || "").split(",")[0].trim();
  // Several houses, or none named: the conversation says which.
  const toForm = p.ask.action === "price" && Boolean(street);
  const label = p.ask.action === "price" && !toForm ? "Open conversation" : p.ask.label;
  const passes = p.ask.passAt ? `Passes automatically ${passWhen(p.ask.passAt)}` : "";
  return (
    <li className="sf-row" onClick={onOpen}>
      <span className="sf-lead">
        <span className="sf-star-spot" />
        <button type="button" className="sf-open" data-person-row={p.contactId}>
          <strong>{name}</strong>
          <small>{[street || (p.houses > 1 ? `${p.houses} open offers` : p.houses === 1 ? "1 open offer" : "No open offer")].filter(Boolean).join(" · ")}</small>
        </button>
      </span>
      <span className="sf-why"><span title={p.ask.title || undefined}>{p.ask.why}</span>{p.ask.note && <span className="sf-given">{p.ask.note}</span>}</span>
      <span className="sf-next" onClick={own}><NextStep step={{ ...p.ask, who: "you", label, passes }} onAct={() => (toForm ? onAct(p) : onOpen())} subject={name} /></span>
    </li>
  );
}

const HEADINGS = [["property", "Property"], ["cash", "Our offer"], ["status", "Status"], ["next", "Next step"]];

/** The column names; a press sorts by one, and a third press goes back to the tab's own order. */
export function ListHead({ sort, onSort }) {
  return (
    <div className="sf-row sf-head">
      {HEADINGS.map(([key, label]) => (
        <button type="button" key={key} onClick={() => onSort(key)} title={`Sort by ${label.toLowerCase()}`}>
          {label}{sort?.key === key ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}
        </button>
      ))}
    </div>
  );
}

const PEOPLE_WAIT_MS = 400;
/**
 * <PeopleFound q onOpen /> — people in GoHighLevel who match the
 * search, offer or not. One read per pause in typing, two characters on.
 */
export function PeopleFound({ q, onOpen, initial = null }) {
  const [found, setFound] = useState({ q: initial ? q : "", people: initial || [], failed: false });
  useEffect(() => {
    if (initial) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      searchContacts(q).then((people) => live && setFound({ q, people: people || [], failed: false }))
        .catch(() => live && setFound({ q, people: [], failed: true }));
    }, PEOPLE_WAIT_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);   // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = found.q !== q;
  return (
    <section className="sf-people" aria-label="People">
      <h2>People</h2>
      {waiting ? <p role="status">Looking for people…</p>
        : found.failed ? <p role="alert">Couldn't search people just now. Try again in a minute.</p>
        : !found.people.length ? <p>No person in GoHighLevel matches “{q}”.</p>
        : (
          <ul>
            {found.people.slice(0, 8).map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => onOpen(c)}>
                  <strong>{c.name || "No name on file"}</strong>
                  <small>{[c.phone, c.email].filter(Boolean).join(" · ")}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
