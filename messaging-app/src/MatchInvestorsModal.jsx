// MatchInvestorsModal.jsx — "who could buy this?" for one under-contract deal.
// Derives a query from the deal (area from the address, the price the investor
// would actually pay, rehab level from the repair estimate against ARV), filters
// the investor book by buy box, and ranks the survivors.
//
// Deliberately a different question from the "Suggest from conversations"
// button next to it: that one asks who is ALREADY talking about this property;
// this one asks whose stated buy box FITS it, including buyers who have never
// heard of it. Both are surfaced, because a good dispo list needs both.

import React, { useEffect, useState } from "react";
import { ExternalLink, Loader2, Megaphone, X } from "lucide-react";
import { PROPERTY_TYPE_LABELS, REHAB_APPETITE_LABELS, priceBandText } from "@shared/buybox.js";
import { blastInvestors, getWavesPreview, ghlContactUrl, matchInvestorsToDeal } from "./api.js";

const FIT_CLS = {
  strong: "bg-emerald-100 text-emerald-800",
  possible: "bg-slate-100 text-slate-700",
  weak: "bg-slate-50 text-slate-500",
};

/**
 * blastResultLine(r) → { text, tone: "ok" | "warn" | "error" }
 *
 * What a Find buyers send did, in words. The app path answers with queued,
 * drafted and waiting counts (and a reason when nothing went: a stopped or
 * soft-committed deal); only the GHL tag path has `blasted`. Before
 * 2026-11-23 both read `blasted`, so an app send said 'Tagged undefined'.
 */
export function blastResultLine(r) {
  if (!r) return null;
  if (r.error) return { text: String(r.error), tone: "error" };
  const s = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  if (r.sendWith === "app") {
    if (r.dryRun) return { text: `Dry run on the server (deal texts are off there): nothing was queued.${r.reason ? ` ${r.reason}.` : ""}`, tone: "warn" };
    const queued = Number(r.queued) || 0, drafted = Number(r.drafted) || 0, waiting = Number(r.waiting) || 0;
    if (!queued && !drafted) return { text: `Nothing went out${r.reason ? `: ${r.reason}` : ", every buyer picked already has it or can't be texted"}.`, tone: "warn" };
    const parts = [
      queued && `${s(queued, "deal text", "deal texts")} queued, going out over the sending hours`,
      drafted && `${drafted} waiting for your Send in the Companion window${r.reason ? ` (${r.reason})` : ""}`,
      waiting && `${waiting} of them held for a buyer's weekly limit`,
    ].filter(Boolean);
    return { text: `${parts.join("; ")}.`, tone: "ok" };
  }
  if (r.dryRun) return { text: "Server ran a dry run (DISPO_BLASTS_ENABLED is off) — nothing was tagged.", tone: "warn" };
  const n = Number(r.blasted) || 0;
  return { text: `Tagged ${s(n, "investor", "investors")} with "${r.blastTag || ""}".`, tone: n ? "ok" : "warn" };
}

/** pickFits(results, { fit, existingIds }) → Set(contactId): every row (or every `fit` row) not already on the deal. */
export function pickFits(results = [], { fit = null, existingIds = null } = {}) {
  return new Set((results || [])
    .filter((r) => r?.contactId && (!fit || r.fit === fit) && !existingIds?.has(r.contactId))
    .map((r) => r.contactId));
}

export default function MatchInvestorsModal({ offer, existingIds, onClose, onLink }) {
  const [data, setData] = useState(null); // null | {error} | match response
  const [strict, setStrict] = useState(false);
  const [linking, setLinking] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [blast, setBlast] = useState(null);
  const [blasting, setBlasting] = useState(false);
  // "app": the deal goes as staggered texts from the app (drafts unless
  // "sent them a deal" is on the investor auto-send list); off: the GHL tag
  // and the workflow template, as before.
  const [viaApp, setViaApp] = useState(true);

  const load = async (opts = {}) => {
    setData(null);
    try {
      setData(await matchInvestorsToDeal(offer.id, opts));
    } catch (e) {
      setData({ error: e.message });
    }
  };
  useEffect(() => { load({ strict }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [strict]);
  // Who buys there and won't get the deal text, and why (the wave preview's
  // leftOff): their own words, a STOP, no phone. Shown so an out-of-date buy
  // box can be fixed before the deal goes.
  const [leftOff, setLeftOff] = useState(null);
  useEffect(() => {
    let live = true;
    getWavesPreview(offer.id).then((r) => { if (live) setLeftOff(r.leftOff || []); }).catch(() => { if (live) setLeftOff([]); });
    return () => { live = false; };
  }, [offer.id]);

  const link = async (r) => {
    setLinking(r.contactId);
    try {
      await onLink({ contactId: r.contactId, name: r.name });
    } finally {
      setLinking("");
    }
  };

  const toggle = (id) =>
    setSelected((s) => {
      const next = new Set(s);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const doBlast = async () => {
    const n = selected.size;
    if (!window.confirm(viaApp
      ? `Blast ${offer.address} to ${n} investor${n === 1 ? "" : "s"} from the app? One text each, staggered over the auto-send hours (drafts only until "sent them a deal" is ticked on the investor auto-send list).`
      : `Tag ${n} investor${n === 1 ? "" : "s"} in GoHighLevel so the blast workflow sends them ${offer.address}?`)) return;
    setBlasting(true);
    try {
      const r = await blastInvestors({ sendWith: viaApp ? "app" : null,
        contactIds: [...selected],
        offerId: offer.id,
        label: offer.address,
        applyTag: true,
        dryRun: false,
      });
      setBlast(r);
      if (!r.dryRun) setSelected(new Set());
    } catch (e) {
      setBlast({ error: e.message });
    } finally {
      setBlasting(false);
    }
  };

  const q = data?.parsed;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8"
      onClick={onClose}>
      <div className="w-full max-w-3xl rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-slate-900">Find buyers</h2>
            <p className="text-xs text-slate-500">
              Investors whose buy box fits {offer.address || "this deal"}.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100">
            <X size={16} />
          </button>
        </div>

        {/* what the deal was read as — so a bad match is explainable */}
        {q && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-50 px-3 py-2">
            <span className="text-xs text-slate-500">Matching on</span>
            {q.areas.map((a) => <Chip key={a}>{a}</Chip>)}
            {priceBandText(q) && <Chip>{priceBandText(q)} to the buyer</Chip>}
            {q.propertyTypes.map((t) => <Chip key={t}>{PROPERTY_TYPE_LABELS[t]}</Chip>)}
            {q.rehabAppetite && <Chip>{REHAB_APPETITE_LABELS[q.rehabAppetite]} rehab</Chip>}
            <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-600"
              title="Strict drops investors whose buy box is silent on something this deal needs.">
              <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
              Only documented fits
            </label>
          </div>
        )}

        {!data && (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-slate-500">
            <Loader2 className="animate-spin text-slate-400" /> Ranking your buyer list…
          </div>
        )}

        {data?.error && (
          <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{data.error}</div>
        )}

        {data?.results && data.results.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-400">
            {data.scanned === 0
              ? "Your investor book is empty — open Investors and sync from GoHighLevel first."
              : strict
                ? `None of your ${data.scanned} investors have a documented buy box covering this. Turn off "only documented fits" to see the plausible ones.`
                : `None of your ${data.scanned} investors fit this deal.`}
          </div>
        )}

        {data?.results?.length > 0 && (
          <>
            <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
              <button type="button" className="font-semibold text-blue-700 underline decoration-blue-200 underline-offset-2 hover:text-blue-900"
                onClick={() => setSelected(pickFits(data.results, { fit: "strong", existingIds }))}>
                Select strong fits ({pickFits(data.results, { fit: "strong", existingIds }).size})
              </button>
              <button type="button" className="font-semibold text-blue-700 underline decoration-blue-200 underline-offset-2 hover:text-blue-900"
                onClick={() => setSelected(pickFits(data.results, { existingIds }))}>
                Select all ({pickFits(data.results, { existingIds }).size})
              </button>
              {selected.size > 0 && (
                <button type="button" className="text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-800"
                  onClick={() => setSelected(new Set())}>
                  Clear
                </button>
              )}
              <span className="text-slate-400">Buyers already on the deal are left out.</span>
            </div>
            <div className="max-h-[26rem] space-y-1.5 overflow-y-auto">
              {data.results.map((r) => {
                const already = existingIds?.has(r.contactId);
                return (
                  <div key={r.contactId} className="rounded-lg border border-slate-200 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <input type="checkbox" checked={selected.has(r.contactId)}
                          onChange={() => toggle(r.contactId)} />
                        <a href={ghlContactUrl(r.contactId)} target="_blank" rel="noreferrer"
                          className="inline-flex min-w-0 items-center gap-1 text-sm font-semibold text-slate-900 hover:text-blue-700">
                          <span className="truncate">{r.name || "Unnamed"}</span>
                          <ExternalLink size={11} className="shrink-0 text-slate-400" />
                        </a>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${FIT_CLS[r.fit] || FIT_CLS.possible}`}
                          title={`Match score ${r.score}/100`}>
                          {r.fit}
                        </span>
                      </span>
                      <button type="button" disabled={already || linking === r.contactId}
                        onClick={() => link(r)}
                        className="shrink-0 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40">
                        {already ? "On deal" : linking === r.contactId ? "Linking…" : "Link to deal"}
                      </button>
                    </div>
                    {r.reason && <div className="mt-1 text-xs leading-tight text-slate-600">{r.reason}</div>}
                    <div className="mt-1 text-[11px] text-slate-500">
                      {[r.buybox?.areasRaw, priceBandText(r.buybox), r.buybox?.rehabAppetite &&
                        REHAB_APPETITE_LABELS[r.buybox.rehabAppetite]].filter(Boolean).join(" · ") || "No buy box on file"}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
              <span className="text-xs text-slate-500">
                {data.filtered} of {data.scanned} fit
                {data.rankedByAi > 0 ? " · ranked by AI" : " · ordered by criteria matched"}
                {data.linked?.length > 0 && ` · ${data.linked.length} already on the deal`}
              </span>
              <label className="mr-2 flex items-center gap-1.5 text-xs text-slate-600" title="Staggered texts from the app, recorded on every buyer. Untick to use the GHL trigger tag and workflow instead.">
                <input type="checkbox" checked={viaApp} onChange={(e) => setViaApp(e.target.checked)} />
                Send from the app
              </label>
              <button type="button" onClick={doBlast} disabled={!selected.size || blasting}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                {blasting ? <Loader2 size={14} className="animate-spin" /> : <Megaphone size={14} />}
                {viaApp ? "Blast" : "Tag & blast"} {selected.size || ""}
              </button>
            </div>

            {blast && (() => {
              const line = blastResultLine(blast);
              return (
                <div role="status" className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span className={line.tone === "error" ? "text-red-700" : line.tone === "warn" ? "text-amber-800" : "text-emerald-800"}>{line.text}</span>
                </div>
              );
            })()}
          </>
        )}
        <LeftOffList leftOff={leftOff} />
      </div>
    </div>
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
  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200">
    {children}
  </span>
);
