// OfferList.jsx — the Offers page's list: one row per offer. A row says the
// house and the person, its type, the day it went out (or was made), our
// number, one status word and one next step (offer-place.js), and under them
// what its agent is waiting for, when they are. A click anywhere on the row opens the offer (it bubbles from the
// name, which is the button a keyboard reaches). The ★ is the row's only
// other control. Nothing here sends anything.

import React, { useEffect, useState } from "react";
import { fmtMoney } from "@shared/offer-calc.js";
import { shortMoney } from "@shared/deal-pulse.js";
import { OFFER_TYPE_LABEL } from "@shared/offer-type.js";
import { agreedNumber, nextStep, offerDates, statusWord, theirNumber } from "./offer-place.js";
import NextStep, { StatusWord } from "./NextFollowUp.jsx";
import { searchContacts } from "./api.js";
import StarButton from "./StarButton.jsx";

const day = (iso) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles", ...(Date.now() - t > 300 * 86400000 ? { year: "numeric" } : {}) }) : "";
};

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
 * <OfferRow offer type ctx onOpen onStar busy starBusy />
 *   type     "agent" | "seller" | "luxury": a small word beside the person (none on a list that is all one type)
 *   onOpen   the row's click: the offer's editor
 *   onStar   onStar(offer, HOT_ON | HOT_OFF), the ★'s press (StarButton.jsx: a star is Hot)
 * The next step is words, never a button: what a person does is done in the open offer.
 */
export function OfferRow({ offer: o, type = null, ctx, onOpen, onStar = null, busy = false, starBusy = false }) {
  const [street, ...city] = String(o.address || "No address yet").split(",");
  const step = nextStep(o, ctx);
  const ask = step?.who === "you" && step.why ? step : null;
  const theirs = theirNumber(o);
  const agreed = agreedNumber(o);
  const pricing = step?.action === "price" && !(Number(o.cashAmount) > 0);
  const dates = offerDates(o);
  const made = day(dates.made), sent = day(dates.sent);
  return (
    <li className="sf-row" onClick={onOpen}>
      {/* The ★ beside the house; the spot is kept on a row that can't take one, so the streets line up. */}
      <span className="sf-lead">
        <span className="sf-star-spot">{onStar && <StarButton offer={o} onToggle={onStar} busy={starBusy} />}</span>
        <button type="button" className="sf-open" data-offer-row={o.id} aria-busy={busy || undefined}>
          <strong>{street}</strong> <span className="sf-locality">{city.join(",").trim()}</span>
          <small>
            {o.contactName || "No contact"}
            {OFFER_TYPE_LABEL[type] && <span className="sf-type" data-type={type}>{OFFER_TYPE_LABEL[type]}</span>}
          </small>
        </button>
      </span>
      {/* The day it went out, in bold, with the day it was made; or the day it was made while it hasn't gone. */}
      <span className="sf-date">
        <strong>{sent || made || "—"}</strong>
        <small>{sent ? (made && made !== sent ? `Sent · made ${made}` : "Sent") : "Made, not sent"}</small>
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
      <span className="sf-next">{step && <NextStep step={step} subject={street} />}</span>
    </li>
  );
}

// Each column, and what its two ways round are called.
const HEADINGS = [
  ["property", "Property", "A to Z", "Z to A"], ["date", "Date", "oldest first", "newest first"], ["cash", "Our offer", "smallest first", "biggest first"],
  ["status", "Status", "earliest stage first", "furthest along first"], ["next", "Next step", "soonest first", "latest first"],
];

/**
 * The column names. Each one sorts: a press sorts by it, a second turns it round, a third goes
 * back to the tab's own order. The arrow on every name says so; the one in use points the way.
 */
export function ListHead({ sort, onSort }) {
  return (
    <div className="sf-row sf-head">
      {HEADINGS.map(([key, label, up, down]) => {
        const on = sort?.key === key;
        return (
          <button type="button" key={key} onClick={() => onSort(key)} aria-pressed={on}
            title={on ? `Sorted by ${label.toLowerCase()}, ${sort.dir === "asc" ? up : down}` : `Sort by ${label.toLowerCase()}`}>
            {label}<span className={`sf-sort${on ? " sf-sort-on" : ""}`} aria-hidden="true">{on ? (sort.dir === "asc" ? "↑" : "↓") : "↕"}</span>
          </button>
        );
      })}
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
