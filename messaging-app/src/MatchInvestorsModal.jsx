// MatchInvestorsModal.jsx — Find buyers: "who could buy this?" for one deal.
// Derives a query from the deal (area from the address, the price the buyer
// would actually pay, rehab level from the repair estimate against ARV), filters
// the buyers by what they say they buy, and ranks the survivors.
//
// "Already talking about this house" is a different question on the same
// screen: the ranking finds people who have never heard of it, the
// conversations find who has.

import React, { useEffect, useState } from "react";
import { Loader2, MessageSquare, X } from "lucide-react";
import { PROPERTY_TYPE_LABELS, REHAB_APPETITE_LABELS, priceBandText } from "@shared/buybox.js";
import { isLuxuryLot } from "@shared/asset-type.js";
import { INVESTOR_STATUS_LABEL } from "@shared/offer-status.js";
import { blastInvestors, getWavesPreview, ghlContactUrl, matchInvestorsToDeal, suggestInvestors } from "./api.js";
import ContactLink from "./ContactLink.jsx";
import { BTN, BTN_PRIMARY } from "./ui.jsx";

const FIT = {
  strong: { label: "Strong fit", cls: "bg-emerald-100 text-emerald-800" },
  possible: { label: "Possible fit", cls: "bg-slate-100 text-slate-700" },
  weak: { label: "Weak fit", cls: "bg-slate-100 text-slate-600" },
};
const s = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// A reason from the broker, without its env var or its own name for itself.
const plainReason = (why) => String(why || "").replace(/ \([A-Z_]+\)/g, "").replace("on the broker", "on the server")
  .replace(/^no phone, and email.*/, "no phone number on file");

// Why the buyers who were left out were: "they opted out (text or email)", or
// each reason with its count.
function leftOutWhy(rows = []) {
  const by = new Map();
  for (const r of rows) if (r?.status === "skipped") by.set(plainReason(r.reason), (by.get(plainReason(r.reason)) || 0) + 1);
  const list = [...by];
  return list.length > 1 ? list.map(([why, n]) => `${n} ${why}`).join(", ") : list[0]?.[0] || "";
}

/**
 * blastResultLine(r) → { text, tone: "ok" | "warn" | "error" }
 *
 * What a Find buyers send did, in words: queued, drafted and waiting counts,
 * and a reason when nothing went (a stopped or spoken-for deal).
 */
export function blastResultLine(r) {
  if (!r) return null;
  if (r.error) return { text: String(r.error), tone: "error" };
  if (r.dryRun) return { text: "Deal texts are off on the server, so nothing was queued.", tone: "warn" };
  const queued = Number(r.queued) || 0, drafted = Number(r.drafted) || 0, waiting = Number(r.waiting) || 0;
  const left = (r.rows || []).filter((x) => x?.status === "skipped").length;
  const why = left ? leftOutWhy(r.rows) : plainReason(r.reason);
  if (!queued && !drafted) return { text: `Nothing went out${why ? `: ${why}` : ", every buyer picked already has it or can't be texted"}.`, tone: "warn" };
  const parts = [
    queued && `${s(queued, "deal text", "deal texts")} queued, going out over the sending hours`,
    drafted && `${drafted} waiting for your Send in the side window for GoHighLevel${r.reason ? ` (${plainReason(r.reason)})` : ""}`,
    waiting && `${waiting} of them held for a buyer's weekly limit`,
    left && `${left} left out: ${why}`,
  ].filter(Boolean);
  return { text: `${parts.join("; ")}.`, tone: "ok" };
}

/**
 * pickFits(results, { fit, existingIds, sentIds }) → Set(contactId)
 * Every row (or every `fit` row) not on the deal and not already sent it.
 */
export function pickFits(results = [], { fit = null, existingIds = null, sentIds = null } = {}) {
  return new Set((results || [])
    .filter((r) => r?.contactId && (!fit || r.fit === fit) && !existingIds?.has(r.contactId) && !sentIds?.has(r.contactId))
    .map((r) => r.contactId));
}

/**
 * textConfirm({ address, n, again, texts }) → the question before buyers are
 * texted: how many, and whether the texts go by themselves or wait for you.
 * `texts` is the broker's own answer ({ sendThemselves, reason }, GET
 * /api/dispo/waves/preview); unread, it says both.
 */
export function textConfirm({ address = "", n = 0, again = 0, texts = null } = {}) {
  const how = !texts ? "One text each. They go out over the sending hours, or wait as drafts for your Send if deal texts aren't set to send themselves."
    : texts.sendThemselves ? "One text each, spread over the sending hours."
      : `${n === 1 ? "It waits as a draft" : "These will wait as drafts"} for your Send: ${plainReason(texts.reason) || "deal texts don't send themselves"}.`;
  return [`Text ${String(address || "this house").split(",")[0]} to ${s(n, "buyer", "buyers")}?`, how,
    again ? `${n === 1 ? "They" : `${again === n ? "All" : again} of them`} already got this house and would get it again.` : ""].filter(Boolean).join("\n\n");
}

/**
 * `onAdd(buyer)` puts somebody on the deal without texting them;
 * `onAddTalking(buyer)` does the same for one the conversations found, with
 * the standing read from what they wrote. `paused` is why no deal text can go
 * out (shared/offer-status.js dealOutreachPaused).
 */
export default function MatchInvestorsModal({ offer, existingIds, paused = null, onClose, onAdd, onAddTalking }) {
  const [data, setData] = useState(null); // null | {error} | match response
  const [strict, setStrict] = useState(false);
  const [adding, setAdding] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [sent, setSent] = useState(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let live = true;
    setData(null);
    matchInvestorsToDeal(offer.id, { strict })
      .then((r) => { if (live) setData(r); })
      .catch((e) => { if (live) setData({ error: e.message }); });
    return () => { live = false; };
  }, [offer.id, strict]);
  // Who already has this house, whether a text goes by itself, and who buys
  // there and won't get it, and why (`leftOff`: their own words, a STOP, no
  // phone), so an out-of-date buy box can be fixed before the deal goes.
  const [preview, setPreview] = useState(null); // null | { sentIds, texts, leftOff }
  const loadPreview = () => getWavesPreview(offer.id)
    .then((r) => setPreview({ sentIds: new Set(r.alreadyIds || []), texts: r.texts || null, leftOff: r.leftOff || [] }))
    .catch(() => setPreview((p) => p || { sentIds: new Set(), texts: null, leftOff: [] }));
  useEffect(() => { loadPreview(); }, [offer.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const sentIds = preview?.sentIds || new Set();

  const add = async (r) => {
    setAdding(r.contactId);
    try { await onAdd({ contactId: r.contactId, name: r.name }); } finally { setAdding(""); }
  };
  const toggle = (id) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const doText = async () => {
    const n = selected.size;
    const again = [...selected].filter((id) => sentIds.has(id)).length;
    if (!window.confirm(textConfirm({ address: offer.address, n, again, texts: preview?.texts }))) return;
    setSending(true);
    try {
      const r = await blastInvestors({ sendWith: "app", contactIds: [...selected], offerId: offer.id, label: offer.address, dryRun: false });
      setSent(r);
      if (!r.dryRun) { setSelected(new Set()); loadPreview(); }
    } catch (e) {
      setSent({ error: e.message });
    } finally {
      setSending(false);
    }
  };

  const q = data?.parsed;
  const line = blastResultLine(sent);
  const cant = isLuxuryLot(offer) ? "You call the buyers on a luxury lot: nothing texts them." : paused && (paused.status === "stopped" ? "Texts are stopped on this deal. Resume them to text anyone new."
    : `${paused.name || "A buyer"} ${paused.status === "committed" ? "is buying it" : "says yes"}, so nobody new is texted.`);
  const strong = pickFits(data?.results, { fit: "strong", existingIds, sentIds });
  const all = pickFits(data?.results, { existingIds, sentIds });
  const LINK = "font-semibold text-blue-700 underline decoration-blue-200 underline-offset-2 hover:text-blue-900";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-3 sm:p-8"
      onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Find buyers" className="w-full max-w-3xl rounded-2xl bg-white p-4 shadow-xl sm:p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-slate-900">Find buyers</h2>
            <p className="text-xs text-slate-600">
              Who buys houses like {String(offer.address || "this one").split(",")[0]}, best fit first.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-500 hover:bg-slate-100">
            <X size={16} />
          </button>
        </div>

        <AlreadyTalking offer={offer} existingIds={existingIds} onAdd={onAddTalking} />

        {/* what the deal was read as — so a bad match is explainable */}
        {q && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-50 px-3 py-2">
            <span className="text-xs text-slate-600">Looking for</span>
            {q.areas.map((a) => <Chip key={a}>{a}</Chip>)}
            {priceBandText(q) && <Chip>{priceBandText(q)} to the buyer</Chip>}
            {q.propertyTypes.map((t) => <Chip key={t}>{PROPERTY_TYPE_LABELS[t]}</Chip>)}
            {q.rehabAppetite && <Chip>{REHAB_APPETITE_LABELS[q.rehabAppetite]} rehab</Chip>}
            <label className="flex items-center gap-1.5 text-xs text-slate-700 sm:ml-auto"
              title="Leaves out buyers who haven't told us something this house needs, like their areas or price">
              <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
              Only buyers with a saved buy box
            </label>
          </div>
        )}

        {!data && (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-slate-600">
            <Loader2 className="animate-spin text-slate-500" /> Ranking your buyers…
          </div>
        )}
        {data?.error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{data.error}</div>}
        {data?.results && data.results.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-600">
            {data.scanned === 0
              ? "You have no buyers saved yet. Open Buyers and sync them from GoHighLevel first."
              : strict
                ? `None of your ${data.scanned} buyers have a saved buy box that covers this. Untick "Only buyers with a saved buy box" to see who might.`
                : `None of your ${data.scanned} buyers fit this house.`}
          </div>
        )}

        {data?.results?.length > 0 && (
          <>
            <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <button type="button" className={LINK} onClick={() => setSelected(strong)}>Select strong fits ({strong.size})</button>
              <button type="button" className={LINK} onClick={() => setSelected(all)}>Select all ({all.size})</button>
              {selected.size > 0 && (
                <button type="button" className="text-slate-600 underline decoration-slate-300 underline-offset-2 hover:text-slate-800" onClick={() => setSelected(new Set())}>Clear</button>
              )}
              <span className="text-slate-500">Leaves out buyers on the deal or already sent it.</span>
            </div>
            <div className="max-h-[26rem] space-y-1.5 overflow-y-auto">
              {data.results.map((r) => {
                const already = existingIds?.has(r.contactId);
                const fit = FIT[r.fit] || FIT.possible;
                return (
                  <div key={r.contactId} className="rounded-lg border border-slate-200 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <input type="checkbox" checked={selected.has(r.contactId)} aria-label={`Text ${r.name || "this buyer"}`}
                          onChange={() => toggle(r.contactId)} />
                        <a href={ghlContactUrl(r.contactId)} target="_blank" rel="noreferrer"
                          className="min-w-0 truncate text-sm font-semibold text-slate-900 hover:text-blue-700">
                          {r.name || "Unnamed"}
                        </a>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${fit.cls}`} title={`Match score ${r.score}/100`}>{fit.label}</span>
                        {sentIds.has(r.contactId) && <span className="shrink-0 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-800">Already sent</span>}
                      </span>
                      {already ? <span className="shrink-0 text-xs font-semibold text-slate-600">On the deal</span> : (
                        <button type="button" disabled={adding === r.contactId} onClick={() => add(r)}
                          className="shrink-0 text-xs font-semibold text-slate-600 underline decoration-slate-300 underline-offset-2 hover:text-slate-900 disabled:opacity-40">
                          {adding === r.contactId ? "Adding…" : "Add without texting"}
                        </button>
                      )}
                    </div>
                    {r.reason && <div className="mt-1 text-xs leading-tight text-slate-700">{r.reason}</div>}
                    <div className="mt-1 text-xs text-slate-500">
                      {[r.buybox?.areasRaw, priceBandText(r.buybox), r.buybox?.rehabAppetite &&
                        REHAB_APPETITE_LABELS[r.buybox.rehabAppetite]].filter(Boolean).join(" · ") || "No buy box saved"}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
              <span className="text-xs text-slate-600">{data.filtered} of {data.scanned} buyers fit</span>
              {cant && <span className="text-xs font-medium text-amber-800">{cant}</span>}
              <button type="button" onClick={doText} disabled={!selected.size || sending || Boolean(cant)} className={`${BTN_PRIMARY} ml-auto`}>
                {sending ? <Loader2 size={14} className="animate-spin" /> : <MessageSquare size={14} />}
                {selected.size ? `Text ${s(selected.size, "buyer", "buyers")}` : "Text buyers"}
              </button>
            </div>
            {line && (
              <div role="status" className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <span className={line.tone === "error" ? "text-red-700" : line.tone === "warn" ? "text-amber-800" : "text-emerald-800"}>{line.text}</span>
              </div>
            )}
          </>
        )}
        <LeftOffList leftOff={preview?.leftOff} />
      </div>
    </div>
  );
}

/**
 * Buyers whose own texts are about this house already (POST /:id/deal/
 * suggest-investors). Read only when pressed: it goes through the
 * conversations and takes up to a minute and a half. Adding one texts nobody.
 */
function AlreadyTalking({ offer, existingIds, onAdd }) {
  const [found, setFound] = useState(null); // null | {busy} | response | {error}
  const [adding, setAdding] = useState("");
  const check = async () => {
    setFound({ busy: true });
    try { setFound(await suggestInvestors(offer.id)); } catch (e) { setFound({ error: e.message }); }
  };
  const add = async (p) => {
    setAdding(p.contactId);
    try { await onAdd(p); } finally { setAdding(""); }
  };
  const list = (found?.suggestions || []).filter((p) => !existingIds?.has(p.contactId));
  return (
    <section aria-label="Already talking about this house" className="mb-3 rounded-lg border border-slate-200 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">Already talking about this house</h3>
        <button type="button" className={BTN} disabled={Boolean(found?.busy)} onClick={check}>
          {found?.busy && <Loader2 size={13} className="animate-spin" />} Check conversations
        </button>
      </div>
      <div role="status" className="text-xs text-slate-600">
        {found?.busy && "Reading your buyers' texts. This takes 30 to 90 seconds."}
        {found?.error && <span className="text-red-700">{found.error}</span>}
        {found?.scopeMissing && <span className="text-amber-800">GoHighLevel won't let the app read conversations: turn on conversations.readonly for its private integration.</span>}
        {found?.empty && found.reason}
        {found?.ok && !list.length && `Read ${s(found.scanned, "conversation", "conversations")}. Nobody else is talking about it yet.`}
      </div>
      {list.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {list.map((p) => (
            <li key={p.contactId} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-1.5">
              <span className="min-w-0 flex-1">
                <ContactLink contactId={p.contactId} name={p.name} party="investor" className="text-sm font-semibold" />
                <span className="ml-2 text-xs text-slate-600">{INVESTOR_STATUS_LABEL[p.status] || p.status}</span>
                {p.reason && <span className="block text-xs text-slate-600">{p.reason}</span>}
              </span>
              <button type="button" className={BTN} disabled={adding === p.contactId} onClick={() => add(p)}>Add to the deal</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * <LeftOffList leftOff /> — the buyers who buy where the deal is and won't
 * get its text, each with the one reason (GET /api/dispo/waves/preview).
 */
export function LeftOffList({ leftOff }) {
  if (!leftOff?.length) return null;
  const n = leftOff.length;
  return (
    <details className="mt-3 rounded-lg border border-slate-200 px-3 py-2">
      <summary className="cursor-pointer select-none text-xs font-semibold text-slate-700">
        Left off the deal text: {n} buyer{n === 1 ? "" : "s"} who buy there
        <span className="ml-1 font-normal text-slate-500">· their own words, a STOP or no phone. Fix a buy box that's out of date.</span>
      </summary>
      <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
        {leftOff.map((i) => (
          <li key={i.contactId} className="flex flex-wrap items-baseline gap-x-2 text-xs">
            <a href={ghlContactUrl(i.contactId)} target="_blank" rel="noreferrer" className="font-semibold text-slate-800 hover:text-blue-700">{i.name || "Unnamed"}</a>
            <span className="text-slate-500">{i.why}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

const Chip = ({ children }) => (
  <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200">
    {children}
  </span>
);
