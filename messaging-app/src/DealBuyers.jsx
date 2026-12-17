// DealBuyers.jsx — the Buyers tab of a deal: find buyers and the page they're
// sent, who is on it and who passed, and what they said it's worth. Out of
// DealsView.jsx (2026-12-16).

import React, { useEffect, useState } from "react";
import { Lock, MoreHorizontal, Plus, Sparkles, Target, X } from "lucide-react";
import { INVESTOR_STATUSES, INVESTOR_STATUS_LABEL, investorStatus, dealIsOver, dealOutreachPaused } from "@shared/offer-status.js";
import { summarizeFeedback, PASS_REASONS, PASS_REASON_LABEL } from "@shared/conversation-ai.js";
import { resolveChecklist } from "@shared/deal-checklist.js";
import { buyerMoneyLine } from "@shared/buybox.js";
import { buyerFacts } from "@shared/deal-pulse.js";
import {
  addDealInvestor, dealFeedbackUrl, getBuyerFunding, getDataroom, listDatarooms, removeDealInvestor,
  setShowingRsvp, updateDeal, updateDealFeedback, updateDealInvestor,
} from "./api.js";
import { commitWarning } from "./deal-words.js";
import ContactLink from "./ContactLink.jsx";
import ContactSearch from "./ContactSearch.jsx";
import DealAccess from "./DealAccess.jsx";
import MatchInvestorsModal from "./MatchInvestorsModal.jsx";
import WalkthroughCard, { RsvpMenu } from "./WalkthroughCard.jsx";
import { DraftComposer } from "./Composer.jsx";
import { BTN, BTN_ICON, BTN_PRIMARY, HeldBuyerPill, Menu } from "./ui.jsx";
import { pageWords } from "./page-words.js";

const STATUS_DOT = {
  evaluating: "bg-blue-500",
  passed: "bg-red-400",
  soft_commit: "bg-amber-500",
  committed: "bg-emerald-500",
};

// Display order everywhere investors are listed: hottest first, passed last,
// alphabetical within a status so the list is stable as statuses change.
const STATUS_ORDER = { committed: 0, soft_commit: 1, evaluating: 2, passed: 3 };
export const sortInvestors = (list) =>
  [...(list || [])].sort((a, b) =>
    (STATUS_ORDER[investorStatus(a.status)] ?? 9) - (STATUS_ORDER[investorStatus(b.status)] ?? 9) ||
    String(a.name || "").localeCompare(String(b.name || "")));

/**
 * splitBuyers(deal, heldDrafts) → { on, passed }
 *
 * Who is still on it, a buyer whose reply waits for you first, and who has
 * passed. Somebody who passed and then wrote back is back at the top: there is
 * a person to answer.
 */
export function splitBuyers(deal = {}, heldDrafts = []) {
  const waits = new Set((heldDrafts || []).map((d) => d?.contactId));
  const all = sortInvestors(deal.investors);
  const on = all.filter((i) => waits.has(i.contactId) || investorStatus(i.status) !== "passed")
    .sort((a, b) => Number(waits.has(b.contactId)) - Number(waits.has(a.contactId)));
  return { on, passed: all.filter((i) => !on.includes(i)) };
}

/**
 * <BuyerMoney fact committed proofOnFile /> — how a buyer said they pay, under
 * their name on the deal (2026-11-09): "Pays hard money (said 10/30)", nothing
 * when nobody knows, and for the buyer who committed, "No proof of funds on
 * file" until the checklist's proof of funds item is ticked.
 */
export function BuyerMoney({ fact = null, committed = false, proofOnFile = false }) {
  const line = buyerMoneyLine(fact, { committed, proofOnFile });
  if (!line) return null;
  return <div className={`text-xs ${committed && !proofOnFile ? "text-amber-800" : "text-slate-600"}`}>{line}</div>;
}

// A buyer's reply held for you (2026-12-05 audit, UX-2), under their name:
// what they wrote and why it waits, over the draft's own reply box
// (Composer.jsx DraftComposer). Nothing goes until you press Send, and Send is
// the outbox's, gates and all.
function HeldBuyerReply({ draft: d, sendsEnabled, serverOffsetMs, onDone }) {
  const said = String(d.inbound || "").replace(/\s+/g, " ").trim();
  const why = pageWords(d.autoSend?.reason).replace(/^needs a person:\s*/i, "").trim();
  return (
    <div className="mt-2 rounded-lg border border-rose-200 bg-white">
      {(said || why) && (
        <div className="space-y-0.5 px-3 pt-2 text-xs text-slate-700">
          {said && <div>They wrote: “{said.length > 280 ? `${said.slice(0, 280)}…` : said}”</div>}
          {why && <div className="text-rose-800">Held: {why}</div>}
        </div>
      )}
      <DraftComposer draft={d} sendsEnabled={sendsEnabled} serverOffsetMs={serverOffsetMs} onDone={onDone} textareaId={`held-reply-${d.id}`} />
    </div>
  );
}

// Why buyers said no. The rollup is the point: one buyer calling a deal
// expensive is an opinion, four of them is a price. The Conversation AI files
// these from replies to a deal text; the status menu doesn't, so a deal can
// show plenty of passes and no feedback at all.
// A reason filed under the wrong code can be put right (2026-11-09): the
// post-mortem and the lessons count these.
export function BuyerFeedback({ deal, page = "", onFix, busy }) {
  const [fixing, setFixing] = useState(false);
  const rows = deal.feedback || [];
  if (!rows.length) return null;
  const { total, byCode } = summarizeFeedback(rows);
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="mr-1 text-sm font-semibold text-slate-900">What buyers said ({total})</h3>
        {byCode.map((c) => (
          <span key={c.code} className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
            {c.label}{c.count > 1 ? ` ×${c.count}` : ""}
          </span>
        ))}
        <span className="ml-auto flex gap-3 text-xs font-semibold">
          {page && <a href={page} target="_blank" rel="noreferrer" className="text-blue-700 underline decoration-blue-200 underline-offset-2 hover:text-blue-900"
            title="Every buyer's words about this house on one page, to show the listing agent">Show the agent</a>}
          {onFix && (
            <button type="button" onClick={() => setFixing((v) => !v)} className="text-slate-600 underline decoration-slate-300 underline-offset-2 hover:text-slate-900">
              {fixing ? "Done" : "Fix a reason"}
            </button>
          )}
        </span>
      </div>
      {fixing && (
        <ul className="mt-2 space-y-1">
          {rows.map((r) => (
            <li key={`fix-${r.contactId}-${r.code}`} className="flex flex-wrap items-center gap-1.5 text-xs text-slate-800">
              <span className="font-medium">{r.name || "a buyer"}</span>
              <select value={r.code} disabled={busy} aria-label={`Reason for ${r.name || "this buyer"}`}
                onChange={(e) => onFix({ contactId: r.contactId, code: r.code, to: e.target.value })}
                className="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-xs focus:border-blue-500 focus:outline-none">
                {PASS_REASONS.map((c) => <option key={c} value={c}>{PASS_REASON_LABEL[c] || c}</option>)}
              </select>
              <button type="button" disabled={busy} title="Take this reason off the deal" aria-label={`Take ${r.name || "this buyer"}'s reason off the deal`}
                onClick={() => onFix({ contactId: r.contactId, code: r.code, remove: true })}
                className="rounded p-0.5 text-slate-500 hover:bg-slate-100">
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <ul className="mt-1.5 space-y-0.5">
        {rows.filter((r) => r.note).slice(-6).reverse().map((r, n) => (
          <li key={`${r.contactId}-${r.code}-${n}`} className="text-xs leading-snug text-slate-600">
            <span className="font-medium text-slate-800">{r.name || "a buyer"}:</span> “{r.note}”
          </li>
        ))}
      </ul>
    </div>
  );
}

// What buyers said the house is worth, needs and would pay, typed in from the
// walkthrough or their texts (2026-11-09). The post-mortem sets it beside our
// own ARV and rehab, where the dead deals' misses were. One link until
// there's a number to show.
export function BuyerRead({ deal, busy, onSave }) {
  const saved = deal.buyerRead || {};
  const start = { arv: saved.arv ?? "", rehab: saved.rehab ?? "", price: saved.price ?? "", note: saved.note || "" };
  const [read, setRead] = useState(start);
  const [open, setOpen] = useState(() => ["arv", "rehab", "price", "note"].some((k) => start[k] !== ""));
  // A save comes back as whole numbers ("95k" → 95000): show what was kept.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setRead(start); }, [saved.at]);
  const dirty = ["arv", "rehab", "price", "note"].some((k) => String(read[k]) !== String(start[k]));
  if (!open) {
    return <button type="button" className={LINK} onClick={() => setOpen(true)}><Plus size={13} /> Add a buyer's number</button>;
  }
  const field = (k, label, placeholder) => (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
      <input className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm focus:border-blue-500 focus:outline-none" value={read[k]} placeholder={placeholder}
        onChange={(e) => setRead((r) => ({ ...r, [k]: e.target.value }))}
        onBlur={() => { if (dirty) onSave(read); }} />
    </label>
  );
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <h3 className="mb-2 text-sm font-semibold text-slate-900">What buyers said it's worth</h3>
      <div className="grid grid-cols-3 gap-2">
        {field("price", "They'd pay", "$")}
        {field("arv", "Worth fixed up", "$")}
        {field("rehab", "Repairs", "$")}
      </div>
      <div className="mt-2">{field("note", "Who said it", "a name, the walkthrough, a call")}</div>
      <p className="mt-1.5 text-xs text-slate-500">{busy && dirty ? "Saving…" : "Saves when you leave a field."}</p>
    </div>
  );
}

const LINK = "inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-900";

/** The buyer page in a few words: who has their own link and who opened it. */
export function pageLine(room) {
  if (!room) return "";
  if (room.none) return room.failed ? "Couldn't read the buyer page." : "";
  const parts = [
    room.total && `${room.total} buyer${room.total === 1 ? " has their" : "s have their"} own link, ${room.opened} opened it`,
    room.views && `the shared link was opened ${room.views}×`,
  ].filter(Boolean);
  const line = parts.join(" · ");
  return line ? line[0].toUpperCase() + line.slice(1) : "Nobody has opened it yet.";
}

/**
 * The Buyers tab. `run` is the deal's own save-and-patch (DealModal.jsx); a
 * status change to "Buying it" asks first, since it stops texts, can move the
 * deal and can draft the assignment.
 */
export default function DealBuyers({ offer, settings, busy, run, onUpdated, onDataroom, onEnrich, heldDrafts = [], sendsEnabled = false, serverOffsetMs = 0, onDraftDone }) {
  const deal = offer.deal;
  // Assigned counts as over here: it has its buyer.
  const over = dealIsOver(deal);
  const paused = dealOutreachPaused(deal);
  const [matching, setMatching] = useState(false);
  const investorIds = new Set((deal.investors || []).map((i) => i.contactId));
  const { on, passed } = splitBuyers(deal, heldDrafts);

  // How each buyer said they pay (GET /api/dispo/buyers/funding), for the
  // buyers still in it. A slow or failed read says nothing.
  const [funding, setFunding] = useState({});
  const buyerKey = on.filter((i) => i.contactId).slice(0, 60).map((i) => i.contactId).join(",");
  useEffect(() => {
    if (!buyerKey) return undefined;
    let live = true;
    getBuyerFunding(buyerKey.split(",")).then((r) => { if (live) setFunding(r.funding || {}); }).catch(() => {});
    return () => { live = false; };
  }, [buyerKey]);
  const proofOnFile = resolveChecklist(deal).items.some((it) => it.id === "assignee_funds" && it.done);

  // Who opened their own link to the buyer page: the deal's page, then its
  // links, read once when the tab opens.
  const [room, setRoom] = useState(null); // null | { invites: Map, opened, total, views } | { none: true }
  useEffect(() => {
    let live = true;
    listDatarooms(offer.id)
      .then(async (rooms) => {
        const first = (rooms || [])[0];
        if (!first) { if (live) setRoom({ none: true }); return; }
        const full = await getDataroom(first.id);
        const invites = new Map();
        for (const i of full?.dataroom?.invites || []) if (i?.contactId && i.status !== "revoked") invites.set(i.contactId, i);
        if (live) setRoom({ invites, total: invites.size, opened: [...invites.values()].filter((i) => Number(i.viewCount) > 0).length, views: Number(full?.dataroom?.shareViews) || 0 });
      })
      .catch(() => { if (live) setRoom({ none: true, failed: true }); });
    return () => { live = false; };
  }, [offer.id]);

  const setStatus = (i, status) => {
    if (status === "committed" && !window.confirm(commitWarning({ name: i.name, stage: deal.stage, paperwork: settings?.dispoAutopilot?.paperworkOnCommit === true }))) return null;
    return run(() => updateDealInvestor(offer.id, i.contactId, status));
  };
  const setRsvp = (i, status) => run(async () => {
    const r = await setShowingRsvp(offer.id, { contactId: i.contactId, name: i.name, status });
    if (r?.showing) onUpdated({ ...offer, deal: { ...deal, showing: r.showing } });
    return r;
  });
  // Somebody the conversations already show on this house: add them, then the
  // standing read from what they wrote.
  const addTalking = async (p) => {
    const r = await run(() => addDealInvestor(offer.id, { contactId: p.contactId, name: p.name }));
    if (!r?.ok) return false;
    if (p.status && p.status !== "evaluating") await setStatus(p, p.status);
    return true;
  };

  const rsvps = deal.showing?.rsvps || [];
  const buyerRow = (i) => {
    const status = investorStatus(i.status);
    const held = heldDrafts.filter((d) => d?.contactId === i.contactId);
    const facts = buyerFacts(i, { invite: room?.invites?.get(i.contactId) || null });
    const rsvp = rsvps.find((r) => r.contactId === i.contactId)?.status || "";
    const why = status === "passed" && i.reason?.code ? [PASS_REASON_LABEL[i.reason.code] || i.reason.code, i.reason.note && `“${i.reason.note}”`].filter(Boolean).join(" · ") : "";
    return (
      <li key={i.contactId} className="px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <div className="min-w-[11rem] flex-1">
            <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
              <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status] || "bg-slate-400"}`} />
              <ContactLink contactId={i.contactId} name={i.name} party="investor" className="min-w-0" />
              <HeldBuyerPill drafts={held} />
            </div>
            <div className="pl-3.5">
              {status !== "passed" && <BuyerMoney fact={funding[i.contactId]} committed={status === "committed"} proofOnFile={proofOnFile} />}
              {why && <div className="text-xs text-slate-700">{why}</div>}
              {facts.length > 0 && <div className="text-xs text-slate-500">{facts.join(" · ")}</div>}
            </div>
          </div>
          <div className="flex w-full items-center gap-1.5 sm:w-auto">
            {(rsvp || (deal.stage === "under_contract" && status !== "passed")) && (
              <RsvpMenu name={i.name} status={rsvp} disabled={busy} onPick={(v) => setRsvp(i, v)} />
            )}
            <select value={status} disabled={busy} aria-label={`Where ${i.name || "this buyer"} stands`}
              onChange={(e) => setStatus(i, e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs focus:border-blue-500 focus:outline-none sm:flex-none">
              {INVESTOR_STATUSES.map((k) => <option key={k} value={k}>{INVESTOR_STATUS_LABEL[k] || k}</option>)}
            </select>
            <Menu label={`More for ${i.name || "this buyer"}`} trigger={<span className={BTN_ICON}><MoreHorizontal size={15} /></span>}
              items={[
                { label: "Read their conversation", icon: <Sparkles size={13} />, title: "Summarize their texts and fill in their record", onSelect: () => onEnrich?.(i) },
                { label: "Take off this deal", icon: <X size={13} />, danger: true, onSelect: () => run(() => removeDealInvestor(offer.id, i.contactId)) },
              ]} />
          </div>
        </div>
        {held.map((d) => (
          <HeldBuyerReply key={d.id} draft={d} sendsEnabled={sendsEnabled} serverOffsetMs={serverOffsetMs} onDone={onDraftDone} />
        ))}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {!over && (
          <button type="button" onClick={() => setMatching(true)} className={paused ? BTN : BTN_PRIMARY}
            title="Your buyers, ranked by who buys houses like this one">
            <Target size={14} /> Find buyers
          </button>
        )}
        {!(over && room?.none && !room.failed) && (
          <button type="button" onClick={() => onDataroom(offer)} className={BTN}
            title="Photos, video and numbers for buyers, at a link you can send">
            <Lock size={13} /> {room?.none && !room.failed ? "Make the buyer page" : "Buyer page"}
          </button>
        )}
        {pageLine(room) && <span className="text-xs text-slate-600">{pageLine(room)}</span>}
      </div>

      {/* Why nothing is going out, said rather than left to be guessed from a
          quiet deal. Stopped by you is the banner over the tabs. */}
      {!over && paused && paused.status !== "stopped" && (
        <p className={`rounded-lg px-3 py-2 text-xs ${paused.status === "committed" ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
          {paused.status === "committed"
            ? `${paused.name || "A buyer"} is buying it, so no new deal texts go out.`
            : `${paused.name || "A buyer"} says yes but hasn't signed, so no new deal texts go out. Buyers already talking are still answered. Put them back to Deciding to start the texts again.`}
        </p>
      )}

      <div className={over ? "" : "grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"}>
        <div className="space-y-4">
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900">{!over ? "On it" : deal.stage === "fell_through" ? "Still on it when it ended" : "Was on it"} {on.length}</h3>
            <div className="rounded-lg border border-slate-200">
              {on.length ? <ul className="divide-y divide-slate-100">{on.map(buyerRow)}</ul>
                : <p className="px-3 py-3 text-sm text-slate-600">{over ? "Nobody." : passed.length ? "Nobody is on it now: everyone has passed." : "Nobody is on it yet. A buyer who answers about this house is added here."}</p>}
              {passed.length > 0 && (
                <details className="border-t border-slate-100">
                  <summary className="px-3 py-2 text-xs font-semibold text-slate-600">Passed {passed.length}</summary>
                  <ul className="divide-y divide-slate-100 border-t border-slate-100">{passed.map(buyerRow)}</ul>
                </details>
              )}
            </div>
          </div>
          {!over && (
            <ContactSearch busy={busy} placeholder="Add a buyer: search your contacts" isTaken={(c) => investorIds.has(c.id)}
              onPick={(c) => run(() => addDealInvestor(offer.id, { contactId: c.id, name: c.name }))} />
          )}
          <BuyerFeedback deal={deal} page={dealFeedbackUrl(offer.id)} busy={busy} onFix={(body) => run(() => updateDealFeedback(offer.id, body))} />
          <BuyerRead key={`read-${offer.id}`} deal={deal} busy={busy} onSave={(buyerRead) => run(() => updateDeal(offer.id, { buyerRead }))} />
        </div>
        {!over && (
          <div className="space-y-5">
            {deal.stage === "under_contract" && <WalkthroughCard key={offer.id} offer={offer} onUpdated={onUpdated} />}
            <DealAccess key={`access-${offer.id}`} offer={offer} onUpdated={onUpdated} />
          </div>
        )}
      </div>

      {matching && (
        <MatchInvestorsModal offer={offer} existingIds={investorIds} paused={paused}
          onClose={() => setMatching(false)}
          onAdd={(p) => run(() => addDealInvestor(offer.id, p))}
          onAddTalking={addTalking} />
      )}
    </div>
  );
}
