// ui.jsx — the primitives every table view in this app shares.
//
// Why this file exists: History, Deals, Agent Outreach and Dispositions each
// grew their own copy of the same search box, filter chips, KPI tiles, empty
// state and pill markup. Four copies means four slightly different paddings
// and, worse, four places to forget an aria-label. This is the one place those
// live now — the views compose, they don't re-draw.
//
// House style is unchanged: Tailwind class strings, no CSS files, dense
// spacing (design-system/offer-generator/MASTER.md, density 8/10) because
// these tables render inside a GHL iframe where vertical room is the scarce
// resource. Blue-600 is the action color.

import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, ChevronDown, ChevronUp, ChevronsUpDown, Copy, Flame, Loader2, Pin, Search, X } from "lucide-react";
import { HOT_ON, HOT_OFF, MAKE_CURRENT, UNPIN_CURRENT, OFF_MARKET_ON, OFF_MARKET_OFF, counteredKey } from "./api.js";
import { parseMoney } from "@shared/money.js";
import { offMarketOf } from "@shared/off-market.js";
import { paperHeldNow } from "@shared/current-offer.js";
import { PASS_NOTE_WAIT_MIN } from "@shared/pass-note.js";
import {
  OFFER_STATUS, OFFER_STATUS_KEYS, SETTABLE_STATUSES, DEAD_STATUSES, effectiveStatus, offerHeat,
  WE_PASS_REASONS, wePassedKey, wePassReasonOf,
} from "@shared/offer-status.js";
import { EVENT_LABEL } from "@shared/contact-record.js";
import { needLabel, needTitle, passWhen } from "./needs-view.js";
import { letterHeldLine } from "./pane-model.js";

/* ---------- button class strings ---------- */
// Hoisted rather than repeated inline, the same way SendModal.jsx does it.
export const BTN = "inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40";
export const BTN_PRIMARY = "inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-40";
export const BTN_DANGER = "inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:opacity-40";
// Icon-only buttons: 28px minimum box so the tap target stays usable at this
// density. Short of the 44px guideline — a deliberate trade for a dense table
// inside an iframe, not an oversight.
export const BTN_ICON = "inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700";

/* ---------- pills ---------- */

export function Pill({ label, cls = "bg-slate-100 text-slate-600", small, title, children }) {
  return (
    <span title={title}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full font-semibold ${cls} text-xs ${small ? "px-2 py-0.5" : "px-2.5 py-1"}`}>
      {children}
      {label}
    </span>
  );
}

// Provenance badge for an offer the auto-underwrite pipeline built.
//
// It is a separate mark from the status pill on purpose — those two answer
// different questions, and merging them would mean an AI offer stopped being
// one the moment it was sent. Amber when the run held for review, violet when
// it cleared its gates: at a glance, amber is "this one wants you".
//
// The title carries the whole audit trail, because "why should I trust this
// number?" is the only question that matters about a robot's offer, and the
// answer should be one hover away rather than three clicks.
export function AiPill({ offer, small = true }) {
  const uw = offer?.autoUnderwrite;
  if (!uw) return null;
  const held = uw.held || [];
  // A rough first pass (2026-10-08): priced past a hold, floated as rough.
  const rough = uw.basis === "rough" && !uw.publishedAt;
  const lines = [
    `Auto-underwritten${uw.startedAt ? ` ${String(uw.startedAt).slice(0, 10)}` : ""}${uw.dryRun ? " (dry run)" : ""}`,
    uw.address
      ? `${uw.address} — ${
          uw.addressSource === "workflow" ? "address from the GHL workflow"
          : uw.addressSource === "operator" ? "address typed into the offer form"
          : uw.addressSource === "subject_property" ? "address from the Subject Property field"
          : uw.addressSource === "listing_link" ? "address from a listing link the agent texted"
          : uw.addressSource === "anyway" ? "the house on the row you pressed Underwrite anyway on"
          : `read from the conversation (${uw.confidence || "?"} confidence)`}`
      : "",
    uw.extractionNote || "",
    uw.arvBasis ? `ARV from ${uw.arvBasis}` : "",
    uw.compsUsedCount != null
      ? `${uw.compsUsedCount} renovated comps (${uw.compsSource === "realestateapi" ? "RealEstateAPI" : "Zillow"}, condition by ${uw.conditionSource === "ai" ? "photo scan" : "$/sqft"}) · ${uw.photosAnalyzed ?? 0} photos scanned`
      : "",
    held.length ? `\nHeld for review:\n${held.map((h) => `• ${h}`).join("\n")}` : "",
    rough ? `\nRough first pass — priced past:\n${(uw.rough || []).map((h) => `• ${h}`).join("\n")}` : "",
  ].filter(Boolean);
  return (
    <Pill
      label={held.length ? "Automatic · check" : rough ? "Automatic · rough" : "Automatic"}
      small={small}
      title={lines.join("\n")}
      cls={held.length ? "bg-amber-100 text-amber-800" : "bg-violet-100 text-violet-800"}
    />
  );
}

// Deal stage. Lives here rather than in DealsView so History can show a stage
// without importing from a sibling view.
export const DEAL_STAGES = [
  { key: "under_contract", label: "Under contract", cls: "bg-amber-100 text-amber-800" },
  { key: "buyer_found", label: "Buyer found", cls: "bg-blue-100 text-blue-800" },
  { key: "assigned", label: "Assigned", cls: "bg-violet-100 text-violet-800" },
  { key: "closed", label: "Closed", cls: "bg-emerald-100 text-emerald-800" },
  { key: "fell_through", label: "Fell through", cls: "bg-slate-200 text-slate-600" },
];
export const STAGE = Object.fromEntries(DEAL_STAGES.map((s) => [s.key, s]));

export function StagePill({ stage, small }) {
  const s = STAGE[stage] || { label: stage, cls: "bg-slate-100 text-slate-600" };
  return <Pill label={s.label} cls={s.cls} small={small} />;
}

// Offer outcome. When the offer is a deal the deal stage is the truer label —
// "Accepted" and "Under contract" are the same fact, and the stage says more.
export function StatusPill({ offer, small }) {
  if (offer.deal) return <StagePill stage={offer.deal.stage} small={small} />;
  const key = effectiveStatus(offer);
  const s = OFFER_STATUS[key] || { label: key, cls: "bg-slate-100 text-slate-600" };
  // Why we passed, when he said: "We passed · Rural".
  const why = key === "we_passed" ? wePassReasonOf(offer) : null;
  // No expiry marker: an offer stands until the agent answers.
  return <Pill label={why ? `${s.label} · ${why.short}` : s.label} cls={s.cls} small={small} />;
}

// The CRM write can partially fail (fields saved, tag didn't). That's rare and
// not part of the daily read, so it shrinks to a warning glyph beside the
// status rather than owning a column of its own. Shared by the history table
// and the offer popout, which show the same fact in the same place.
export function AttachWarning({ offer }) {
  if (offer.status === "draft" || !offer.ghl) return null;
  if (offer.ghl.fields && offer.ghl.note && offer.ghl.tag) return null;
  return (
    <span className="ml-1 inline-flex cursor-help align-middle text-amber-600" role="img"
      aria-label="Some CRM fields did not save"
      title={`Partially attached to the contact:\n${(offer.warnings || []).join("\n")}`}>
      <AlertTriangle size={12} aria-hidden="true" />
    </span>
  );
}

// The status pill as a control: click it, pick an outcome. This is the primary
// verb of the history table, so it sits in the row itself rather than behind an
// overflow menu — at ten offers a day, an extra click per row is the whole job.
// The flame beside a status: this offer is close to a contract, and why, and
// for how long.
export function HotPill({ heat }) {
  if (!heat) return null;
  const age = heatAge(heat.at);
  return (
    <span title={`Hot — ${heat.reason}${heat.by === "auto" ? " (set by the conversation)" : ""}${heat.at ? ` · since ${String(heat.at).slice(0, 10)}` : ""}`}
      className="inline-flex items-center gap-0.5 rounded-full bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-800">
      <Flame size={11} aria-hidden="true" /> {age ? `hot ${age}` : "hot"}
    </span>
  );
}

// How long an offer has been hot, in a few characters: "today", "3d", "6w"
// (audit 2026-12-05: most of the Hot tab was flags weeks old, and nothing
// on the row said so).
export function heatAge(at, now = Date.now()) {
  const t = typeof at === "number" ? at : Date.parse(at || "");
  if (!Number.isFinite(t)) return "";
  const days = Math.max(0, Math.floor((now - t) / 86400000));
  return days < 1 ? "today" : days < 14 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

// Off-market (shared/off-market.js): a house an agent brought us before (or
// without) the market seeing it — our best deals. Says who marked it and why.
export function OffMarketPill({ offer }) {
  const m = offMarketOf(offer);
  if (!m?.value) return null;
  return (
    <span title={`Off-market — ${m.why || "an agent brought it to us"}${m.by === "machine" ? " (marked by the machine)" : ""}`}
      className="inline-flex items-center rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800">
      off-market
    </span>
  );
}

// What the buyer-view checks did to an offer (shared/underwrite-checks.js
// summarizeChecks, carried on every row): "street −5%, held to listings,
// +$14,800 scope" with the full lines on hover — and the lines themselves
// when `full`. Nothing when the checks didn't run for this offer.
export function ChecksLine({ checks, full = false }) {
  if (!checks || checks.v !== 1) return null;
  const bits = [
    checks.arvCutPct ? `ARV ${checks.arvCutPct > 0 ? "+" : "−"}${Math.abs(Math.round(checks.arvCutPct * 10) / 10)}%` : "",
    checks.capped ? "held to listings" : "",
    checks.rehabAdded ? `+${money0(checks.rehabAdded)} scope` : "",
    (checks.flags || []).length ? `${checks.flags.length} flag${checks.flags.length === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  if (!bits.length && !full) return null;
  if (full) {
    return (
      <div className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2 text-xs text-sky-900" data-testid="checks-line">
        <div className="mb-0.5 text-xs font-semibold">Buyer view</div>
        {(checks.lines || []).length ? <ul className="list-inside list-disc">{checks.lines.map((l, i) => <li key={i}>{l}</li>)}</ul> : <div>Nothing to adjust.</div>}
      </div>
    );
  }
  return (
    <span title={(checks.lines || []).join("\n")} data-testid="checks-line"
      className="inline-flex items-center rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-800">
      buyer view: {bits.join(" · ")}
    </span>
  );
}

// Which row on a house is the number we're working from (shared/
// current-offer.js). Said only when the house has more than one row: an
// agent's only offer is current by definition, and a pill on every row is
// noise. A superseded row says what replaced it.
const money0 = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
export function CurrentPill({ offer }) {
  if (!offer || offer.status === "draft" || offer.deal) return null;
  if (offer.isCurrent && (offer.houseOffers || 1) > 1) {
    return (
      <span title={offer.currentPinned ? "The current offer on this house — you chose it" : "The current offer on this house — the one whose number moved last"}
        className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
        {offer.currentPinned && <Pin size={10} aria-hidden="true" />} current
      </span>
    );
  }
  if (offer.supersededBy) {
    return (
      <span title={`Replaced: the current offer on this house is ${money0(offer.supersededBy.cashAmount)}. Nothing automatic acts on this one.`}
        className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
        replaced
      </span>
    );
  }
  return null;
}

// This offer's letter is on hold: what we texted and what the offer says
// disagree (paperHeldNow decides when). When we have the number, one press
// puts it on the offer; nothing is sent, and the person sends it from there.
export function PaperHeldBanner({ offer, onRequote, busy = false }) {
  const h = paperHeldNow(offer);
  if (!h) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <span className="min-w-0 flex-1" title={h.reason}><strong>Letter on hold:</strong> {letterHeldLine(offer, h)}</span>
      {h.amount > 0 && onRequote && (
        <button type="button" disabled={busy} onClick={() => onRequote(h.amount)} title="Changes our offer to this number. Nothing is sent."
          className="rounded-md bg-amber-700 px-2.5 py-1 font-semibold text-white hover:bg-amber-800 disabled:opacity-60">
          {busy ? "Changing it…" : `Use ${money0(h.amount)}`}
        </button>
      )}
    </div>
  );
}

/**
 * statusItems(offer, onSelect) → the status menu's outcome items.
 * "We passed" is picked with its reason (Matt, 2026-10-17): one item per
 * bucket (WE_PASS_REASONS), so every pass says why and the bot can tell the
 * agent. On a house already passed, another bucket corrects the reason.
 */
/**
 * askTheirNumber() → "countered:430000" | "countered" | null
 *
 * "Countered" from the menu asks for their number (2026-11-09: a counter
 * marked by hand had none, so no call row, no hold clock and no seller's
 * number). Optional, typed the way a person types it ("430k"). Empty is a
 * counter with no number; Cancel, or a number that doesn't read, changes
 * nothing.
 */
export function askTheirNumber() {
  const typed = window.prompt("Their number? Like 430k. Leave it empty if they didn't say one.", "");
  if (typed === null || typed === undefined) return null;
  if (!String(typed).trim()) return "countered";
  const n = parseMoney(typed);
  if (!n) { window.alert(`Couldn't read "${String(typed).slice(0, 40)}" as their number. Type it like 430000 or 430k.`); return null; }
  return counteredKey(n);
}

export function statusItems(offer, onSelect) {
  const current = effectiveStatus(offer);
  const why = wePassReasonOf(offer);
  // A draft has no documents yet, so it can't become a deal from here.
  return SETTABLE_STATUSES.filter((key) => !(offer.status === "draft" && key === "accepted")).flatMap((key) => (key === "we_passed"
    ? WE_PASS_REASONS.filter((r) => r.menu !== false).map((r) => ({
      key: wePassedKey(r.code),
      label: `We passed: ${r.label.toLowerCase()}${r.hint ? ` (${r.hint})` : ""}`,
      selected: current === "we_passed" && why?.code === r.code,
      onSelect: () => onSelect?.(wePassedKey(r.code)),
    }))
    : [{
      key,
      label: key === "accepted" ? "Mark under contract" : OFFER_STATUS[key].label,
      selected: key === current,
      onSelect: () => {
        if (key !== "countered") { onSelect?.(key); return; }
        const picked = askTheirNumber();
        if (picked) onSelect?.(picked);
      },
    }]));
}

// What a "We passed" mark on a house nothing went out on set going: the
// bot's note to them (shared/pass-note.js), or why there isn't one.
export function passNoteLine(r) {
  if (r?.passNote?.started) return `The bot tells them in ${PASS_NOTE_WAIT_MIN} minutes unless you text them first.`;
  if (r?.passNote?.skipped) return `No note to them: ${r.passNote.skipped}.`;
  return "";
}

export function StatusMenu({ offer, onSelect, busy, onDealNav }) {
  // A promoted offer's outcome is settled; the pill becomes a link to the deal.
  if (offer.deal) {
    return (
      <button type="button" onClick={(e) => { e.stopPropagation(); onDealNav?.(offer); }}
        aria-label={`Under contract — open the Deals tab`}>
        <StagePill stage={offer.deal.stage} small />
      </button>
    );
  }
  const current = effectiveStatus(offer);
  const items = statusItems(offer, onSelect);
  // Heat is a flag beside the status, not one of them: a hot offer is still
  // sent or countered. Dead offers and deals can't be hot, so no item there.
  const heat = offerHeat(offer);
  if (!DEAD_STATUSES.has(current) && current !== "accepted") {
    items.push(heat
      ? { key: HOT_OFF, label: "Not hot anymore", onSelect: () => onSelect?.(HOT_OFF) }
      : { key: HOT_ON, label: "Hot: close to a contract", icon: <Flame size={13} />, onSelect: () => onSelect?.(HOT_ON) });
  }
  // Off-market: how the house came to us, on any offer (a deal's is set from
  // the offer before it was promoted).
  items.push(offMarketOf(offer)?.value
    ? { key: OFF_MARKET_OFF, label: "Not off-market: it's listed", onSelect: () => onSelect?.(OFF_MARKET_OFF) }
    : { key: OFF_MARKET_ON, label: "Off-market: an agent brought it to us", onSelect: () => onSelect?.(OFF_MARKET_ON) });
  // Current: the row automation works from on this house. Only offered when
  // there's a choice to make (another row on the house), and never on a draft.
  if (offer.status !== "draft" && (offer.houseOffers || 1) > 1) {
    if (offer.supersededBy) items.push({ key: MAKE_CURRENT, label: "Make this the current offer", onSelect: () => onSelect?.(MAKE_CURRENT) });
    else if (offer.currentPinned) items.push({ key: UNPIN_CURRENT, label: "Unpin: current goes back to the latest sent", onSelect: () => onSelect?.(UNPIN_CURRENT) });
  }
  return (
    <Menu align="left" label={`Change status (currently ${OFFER_STATUS[current]?.label || current})`}
      items={items}
      trigger={
        <span className="inline-flex items-center gap-0.5">
          {busy ? <Pill label="…" small /> : <StatusPill offer={offer} small />}
          {heat && !busy && <HotPill heat={heat} />}
          {!busy && <OffMarketPill offer={offer} />}
          {!busy && <CurrentPill offer={offer} />}
          <ChevronDown size={12} className="text-slate-500" aria-hidden="true" />
        </span>
      } />
  );
}

// A collapsed agent row still has to show whether anything under it is alive —
// one dot per offer, in funnel order, so eight offers read at a glance.
export function StatusDots({ offers }) {
  const counts = new Map();
  for (const o of offers) {
    const key = o.deal ? "accepted" : effectiveStatus(o);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const parts = OFFER_STATUS_KEYS.filter((k) => counts.has(k));
  if (!parts.length) return null;
  return (
    <span className="inline-flex items-center gap-1" aria-label={parts.map((k) => `${counts.get(k)} ${OFFER_STATUS[k].label}`).join(", ")}>
      {parts.map((k) => (
        <span key={k} className="inline-flex items-center gap-0.5" title={`${counts.get(k)} ${OFFER_STATUS[k].label}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${OFFER_STATUS[k].dot}`} aria-hidden="true" />
          {counts.get(k) > 1 && <span className="text-xs font-semibold text-slate-500">{counts.get(k)}</span>}
        </span>
      ))}
    </span>
  );
}

// Why this agent is on GHL's Needs Matt stage, on the row it is about
// (needs-view.js): the kind, and when the bot passes an unpriced house. The
// runner's whole why line is the hover.
export function NeedsPill({ need, now = Date.now() }) {
  if (!need) return null;
  const pass = need.passAt ? passWhen(need.passAt, now) : "";
  return (
    <span className="shrink-0 whitespace-nowrap rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-800" title={needTitle(need, now)}>
      Needs you: {needLabel(need).toLowerCase()}{pass ? ` · passes ${pass}` : ""}
    </span>
  );
}

/**
 * <HeldBuyerPill drafts /> — a buyer's reply the bot is holding for you, on a
 * live deal (needs-view.js heldBuyerDrafts, 2026-12-05). Needs Matt leaves
 * buyers out, so this is where it shows. NeedsPill's look; nothing when none.
 */
export function HeldBuyerPill({ drafts = [] }) {
  if (!drafts?.length) return null;
  return (
    <span className="shrink-0 whitespace-nowrap rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-800"
      title="The bot is holding a buyer's reply for you: open the deal's Buyers tab to answer it">
      Buyer replied: held{drafts.length > 1 ? ` ×${drafts.length}` : ""}
    </span>
  );
}

/**
 * <NeedsChip count page onClick /> — "Needs you · 3" beside the Offers or
 * Deals pill: who on GHL's Needs Matt stage has a row on that page. A click
 * opens the page filtered to them. Nothing when nobody does.
 */
export function NeedsChip({ count, page, onClick, title = "" }) {
  if (!(count > 0)) return null;
  return (
    <button type="button" onClick={onClick}
      title={title || `${count} on GHL's Needs Matt stage with a row on ${page}: show just them`}
      aria-label={`Needs you: ${count} waiting on you on ${page}`}
      className="-ml-1 whitespace-nowrap rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-800 hover:bg-rose-200">
      <span className="hidden sm:inline">Needs you · </span>{count}
    </button>
  );
}

/**
 * useMediaQuery(query) → whether the window matches it now, kept current.
 * False where there is no window (the server-rendered tests).
 */
export function useMediaQuery(query) {
  const read = () => { try { return typeof window !== "undefined" && Boolean(window.matchMedia?.(query).matches); } catch { return false; } };
  const [on, setOn] = useState(read);
  useEffect(() => {
    let mq;
    try { mq = window.matchMedia?.(query); } catch { return undefined; }
    if (!mq) return undefined;
    const fn = () => setOn(mq.matches);
    fn();
    mq.addEventListener?.("change", fn);
    return () => mq.removeEventListener?.("change", fn);
  }, [query]);
  return on;
}

/* ---------- time ---------- */

// "3h ago". Lived in ConversationOutbox.jsx, which meant other views imported
// a helper out of a sibling page to get it; it belongs here with the rest of
// the table primitives.
export const ago = (iso) => {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
};

const absTime = (iso) => {
  try { return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); }
  catch { return String(iso || ""); }
};

// How warm someone is, in a few characters.
//
// Three labels, not two. Most of our outbound is the bot, so calling an
// auto-sent follow-up "you" would hide the one thing worth knowing about a
// cold agent: whether a person has ever actually spoken to them. Their own
// message reads strongest, because that is the one owed an answer.
//
// `enriched` separates "we didn't ask for activity" (—) from "we asked and
// there has never been any" (never). Blank would say both at once.
export function ActivityStamp({ activity, enriched = true, muted = false }) {
  if (!enriched) return <span className="text-slate-300">—</span>;
  if (!activity?.at) return <span className="text-slate-500" title="No text, call or send on record for this agent">never</span>;
  const theirs = activity.dir === "in";
  // machine === null: a message only GHL saw (its inbox, a workflow), which
  // can't say whether a person or the bot sent it.
  const who = theirs ? "them" : activity.machine ? "auto" : activity.machine === null ? "us" : "you";
  const label = activity.type === "ghl_message" ? "message in GHL" : EVENT_LABEL[activity.type] || activity.type;
  return (
    <span className={`whitespace-nowrap ${muted ? "text-slate-500" : theirs ? "text-slate-700" : "text-slate-500"}`}
      title={`${label} · ${absTime(activity.at)}`}>
      {ago(activity.at)} <span className={theirs ? "font-semibold" : ""}>· {who}</span>
    </span>
  );
}

/* ---------- dropdown menu ---------- */

// One menu primitive for the whole app: closes on outside click and on Escape,
// moves focus with the arrow keys, and reports its state to screen readers.
// Written once here because every hand-rolled version forgets at least one of
// those four.
//
// The panel renders through a portal with fixed coordinates rather than as an
// absolutely-positioned child. It has to: these menus open inside TableCard,
// whose `overflow-x-auto` makes a scroll container on BOTH axes, so a normal
// absolute dropdown would be clipped by the table edge instead of overflowing
// it. Fixed + portal escapes that; the trade is repositioning on scroll/resize.
export function Menu({ trigger, items, align = "right", label = "Options" }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const [active, setActive] = useState(0);
  const wrapRef = useRef(null);
  const panelRef = useRef(null);
  const itemRefs = useRef([]);
  const menuId = useId();

  const place = () => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return;
    const W = 176; // min-w-[11rem]
    const H = Math.min(items.length * 32 + 8, 420);
    // Flip up when there isn't room below, and never run off the right edge.
    const below = window.innerHeight - r.bottom;
    setPos({
      top: below < H + 8 && r.top > H ? r.top - H - 4 : r.bottom + 4,
      left: Math.max(8, Math.min(
        align === "right" ? r.right - W : r.left,
        window.innerWidth - W - 8,
      )),
    });
  };

  useEffect(() => {
    if (!open) return;
    place();
    const onDown = (e) => {
      if (wrapRef.current?.contains(e.target) || panelRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => { if (e.key === "Escape") { setOpen(false); wrapRef.current?.querySelector("button")?.focus(); } };
    // Capture phase: an ancestor that scrolls (the table) doesn't bubble scroll.
    const onScroll = () => place();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  useEffect(() => { if (open && pos) itemRefs.current[active]?.focus(); }, [open, pos, active]);

  // A divider ({ divider: true }) is a line between groups: never focused,
  // never chosen, and the arrow keys step over it.
  const step = (from, dir) => {
    for (let n = 1; n <= items.length; n++) {
      const i = (from + dir * n + items.length * n) % items.length;
      if (!items[i]?.divider && !items[i]?.heading) return i;
    }
    return from;
  };
  const onKeyDown = (e) => {
    if (!open) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => step(i, 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => step(i, -1)); }
  };

  return (
    <span ref={wrapRef} className="inline-flex" onKeyDown={onKeyDown}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} aria-label={label}
        onClick={(e) => { e.stopPropagation(); setActive(items[0]?.divider || items[0]?.heading ? step(0, 1) : 0); setOpen((v) => !v); }}>
        {trigger}
      </button>
      {open && pos && createPortal(
        <div ref={panelRef} id={menuId} role="menu" style={{ top: pos.top, left: pos.left }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 max-h-[80vh] min-w-[11rem] overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
          {items.map((it, i) => (it.divider
            ? <div key={it.key ?? `divider-${i}`} role="separator" className="my-1 border-t border-slate-100" />
            : it.heading
            ? <div key={it.key ?? `heading-${i}`} role="presentation" className={`px-3 pb-0.5 text-xs font-semibold text-slate-500 ${i ? "mt-1 border-t border-slate-100 pt-2" : "pt-1"}`}>{it.heading}</div>
            : <button key={it.key ?? i} type="button" role="menuitem" disabled={it.disabled} title={it.title}
              ref={(el) => { itemRefs.current[i] = el; }}
              onClick={(e) => { e.stopPropagation(); setOpen(false); it.onSelect?.(); }}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors disabled:opacity-40 ${
                it.danger ? "text-red-700 hover:bg-red-50" : "text-slate-700 hover:bg-slate-50"}`}>
              <span className="flex w-4 justify-center">{it.selected ? <Check size={13} /> : it.icon || null}</span>
              {it.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </span>
  );
}

/* ---------- copy to clipboard ---------- */

// A link the operator has to be able to hand off. The confirmation matters more
// than it looks: without it there's no way to tell a successful copy from a
// clipboard permission that silently failed.
export function CopyButton({ value, label = "Copy link", className = BTN }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={className}
      onClick={() => {
        navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }).catch(() => {});
      }}>
      {done ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} aria-hidden="true" />}
      {done ? "Copied" : label}
    </button>
  );
}

/* ---------- search ---------- */

export function SearchInput({ value, onChange, placeholder = "Search…", className = "", label }) {
  return (
    <div className={`flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 ${className}`}>
      <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        aria-label={label || placeholder} type="search"
        className="w-full bg-transparent text-sm focus:outline-none" />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Clear search"
          className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

/* ---------- filter chips ---------- */

// options: [{ key, label, count? }]. Counts are what make these worth the
// space — "Passed 41" tells you something "Passed" alone doesn't.
// A chip may carry `tone: "ai"` when it asks a different KIND of question from
// its neighbours. The status chips are one axis (where is this in the funnel);
// an AI chip is another (who made it), and a row of identical chips invites you
// to read the second as more of the first.
const CHIP_TONES = {
  default: { on: "bg-blue-600 text-white", off: "bg-white text-slate-600 hover:bg-slate-100", count: "text-blue-100" },
  ai: { on: "bg-violet-600 text-white", off: "bg-violet-50 text-violet-700 hover:bg-violet-100", count: "text-violet-200" },
};

export function FilterChips({ value, onChange, options, label = "Filter" }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      {options.map(({ key, label: text, count, tone, title }) => {
        const on = value === key;
        const t = CHIP_TONES[tone] || CHIP_TONES.default;
        return (
          <button key={key} type="button" onClick={() => onChange(key)} aria-pressed={on} title={title}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${on ? t.on : t.off}`}>
            {text}
            {count != null && (
              <span className={`ml-1.5 tabular-nums ${on ? t.count : "text-slate-500"}`}>{count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ---------- KPI tiles ---------- */

// items: [{ label, value, hint? }]
export function KpiRow({ items, cols = "sm:grid-cols-4" }) {
  return (
    <div className={`grid grid-cols-2 gap-2 ${cols}`}>
      {items.map((k) => (
        <div key={k.label} className="rounded-xl border border-slate-200 bg-white px-3 py-2" title={k.hint}>
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{k.label}</div>
          <div className="text-lg font-bold tabular-nums">{k.value}</div>
        </div>
      ))}
    </div>
  );
}

/* ---------- sortable column headers ---------- */

// useSort — the state behind a sortable table. Clicking the column you are
// already sorting by flips the direction; clicking a new one starts at that
// column's own natural direction, because "sort by date" means newest first
// and "sort by agent" means A first, and making the operator click twice to
// get the obvious one is the kind of small tax that adds up at 10 offers a day.
export function useSort(initial) {
  const [sort, setSort] = useState(initial);
  const toggle = (key, naturalDir = "asc") =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: naturalDir }));
  return [sort, toggle];
}

// A <th> you can click. The whole cell is the button — a 13px chevron is not a
// tap target — and every sortable column carries a faint double chevron so it
// reads as sortable before you hover it.
export function SortHeader({ label, sortKey, sort, onSort, naturalDir = "asc", align = "left", className = "" }) {
  const active = sort?.key === sortKey;
  const Icon = !active ? ChevronsUpDown : sort.dir === "asc" ? ChevronUp : ChevronDown;
  return (
    <th scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`px-4 py-2.5 ${align === "right" ? "text-right" : ""} ${className}`}>
      <button type="button" onClick={() => onSort(sortKey, naturalDir)}
        title={`Sort by ${label.toLowerCase()}`}
        className={`inline-flex items-center gap-1 whitespace-nowrap uppercase tracking-wide transition-colors hover:text-slate-800 ${
          align === "right" ? "flex-row-reverse" : ""} ${active ? "text-slate-800" : ""}`}>
        {label}
        <Icon size={13} aria-hidden="true" className={active ? "text-slate-500" : "text-slate-300"} />
      </button>
    </th>
  );
}

// Comparators for the values these tables actually hold. Every one puts
// missing values LAST in both directions: a row with no amount is not the
// cheapest offer you have, it is a row with no amount.
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function compareBy(key, dir, pick) {
  const sign = dir === "asc" ? 1 : -1;
  return (a, b) => {
    const av = pick(a, key);
    const bv = pick(b, key);
    const aEmpty = av == null || av === "";
    const bEmpty = bv == null || bv === "";
    if (aEmpty || bEmpty) return aEmpty && bEmpty ? 0 : aEmpty ? 1 : -1;
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * sign;
    return collator.compare(String(av), String(bv)) * sign;
  };
}

/* ---------- containers & states ---------- */

export function TableCard({ children }) {
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">{children}</div>;
}

// An empty state that only says "nothing here" wastes the moment — pass an
// action whenever there is a sensible next move.
export function EmptyState({ children, action }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500">
      <div>{children}</div>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

// Skeleton rows beat a lone spinner: the table's shape appears immediately, so
// nothing jumps when the data lands.
export function SkeletonRows({ cols = 6, rows = 6 }) {
  return (
    <TableCard>
      <table className="w-full text-sm">
        <tbody aria-busy="true" aria-label="Loading">
          {Array.from({ length: rows }).map((_, r) => (
            <tr key={r} className="border-b border-slate-100 last:border-0">
              {Array.from({ length: cols }).map((__, c) => (
                <td key={c} className="px-4 py-3">
                  <div className="h-3 animate-pulse rounded bg-slate-100" style={{ width: `${c === 0 ? 70 : 40 + ((r + c) % 3) * 15}%` }} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableCard>
  );
}

export function Spinner({ className = "" }) {
  return (
    <div className={`flex justify-center p-10 ${className}`} role="status" aria-label="Loading">
      <Loader2 className="animate-spin text-slate-400" />
    </div>
  );
}

export function ErrorBar({ children }) {
  return <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{children}</div>;
}

/* ---------- keyboard-operable table rows ---------- */

// A <tr> with an onClick is invisible to the keyboard. This gives it a role,
// a tab stop, and Enter/Space activation — the same affordances a button has.
export function rowActivation(onActivate) {
  return {
    role: "button",
    tabIndex: 0,
    onClick: onActivate,
    onKeyDown: (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      // Let the real control handle it when focus is on a nested button/link.
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      onActivate?.(e);
    },
  };
}

/* ---------- a titled card ---------- */
// The Overview page's section shell, lifted so other views can share it.
export function Card({ title, children, right, className = "" }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white p-4 ${className}`}>
      {(title || right) && (
        <div className="mb-3 flex items-start justify-between gap-3">
          {title && <h2 className="text-sm font-bold">{title}</h2>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}
