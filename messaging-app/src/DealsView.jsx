// DealsView.jsx — every deal, from under contract to closed: agent and luxury
// deals on one list (2026-12-16). A row says the one next thing to do
// (shared/needs-where.js dealNextStep, which the header's count uses too) and
// opens the deal (DealModal.jsx).

import React, { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { fmtMoney } from "@shared/offer-calc.js";
import { INVESTOR_STATUS_LABEL, dealOutreachStopped, investorStatus } from "@shared/offer-status.js";
import { FELL_THROUGH_LABEL } from "@shared/post-mortem.js";
import { assetLabel, normalizeAsset, isLuxuryLot } from "@shared/asset-type.js";
import { ymdLabel } from "@shared/deal-checklist.js";
import { dispoPulse, bestWords, moneyLine } from "@shared/deal-pulse.js";
import { getOffer, getReplyDrafts, listDeals } from "./api.js";
import { DEAL_OVER, buyerOf, closedOn, dateInfo, noSalePrice, shortDate, stageAt } from "./deal-words.js";
import AssignmentModal from "./AssignmentModal.jsx";
import ContactLink from "./ContactLink.jsx";
import DataroomModal from "./DataroomModal.jsx";
import DealModal from "./DealModal.jsx";
import EnrichModal from "./EnrichModal.jsx";
import { sortInvestors } from "./DealBuyers.jsx";
import { dealSteps } from "@shared/needs-where.js";
import { HELD_BUYER_READ } from "./needs-view.js";
import { EmptyState, ErrorBar, SkeletonRows, StagePill, TableCard } from "./ui.jsx";

const closingSub = (days) => (days > 0 ? `in ${days}d` : days === 0 ? "today" : `${-days}d ago`);

// How the dispo is going, on the list (2026-11-23): buyers it went to, who is
// still on it, who passed and who is walking it, and the best number a buyer
// put on it. Only what the row already carries, plus the broker's count of
// buyers it actually reached (deal.sends). A buyer who is buying it, or says
// yes, comes first: that's why nothing new is going out.
export function DispoCell({ deal, now = Date.now() }) {
  const p = dispoPulse(deal, { now });
  const lead = (deal.investors || []).find((i) => investorStatus(i?.status) === "committed")
    || (deal.investors || []).find((i) => investorStatus(i?.status) === "soft_commit");
  const status = investorStatus(lead?.status);
  const sentTitle = p.sent == null
    ? "How many buyers it went to isn't known right now"
    : `${p.sent} buyer${p.sent === 1 ? "" : "s"} got this deal, by the app or by hand${p.sentAt ? ` (last ${shortDate(p.sentAt)})` : ""}. Texts you stopped before they went don't count.`;
  const names = sortInvestors(deal.investors).map((i) => `${i.name}: ${INVESTOR_STATUS_LABEL[investorStatus(i.status)]}`).join("\n");
  return (
    <div className="min-w-0 text-xs">
      {lead && <div className={`font-semibold ${status === "committed" ? "text-emerald-800" : "text-amber-800"}`}>{lead.name || "A buyer"}: {INVESTOR_STATUS_LABEL[status].toLowerCase()}</div>}
      <div className={`tabular-nums ${p.stalled && p.lastBuyerDays == null ? "font-medium text-amber-800" : "text-slate-700"}`} title={[sentTitle, names].filter(Boolean).join("\n")}>
        {p.parts.map((part, i) => (
          <React.Fragment key={part}>
            {i > 0 && " "}
            {part.startsWith("best ") && p.best
              ? <span className="font-semibold text-emerald-800" title={bestWords(p.best)}>{part}{i < p.parts.length - 1 && " ·"}</span>
              : <span className="whitespace-nowrap">{part}{i < p.parts.length - 1 && " ·"}</span>}
          </React.Fragment>
        ))}
      </div>
      {p.lastBuyerDays != null && (
        <div className={p.stalled ? "font-medium text-amber-800" : "text-slate-500"}
          title="A buyer added to the deal, a change in where a buyer stands, or a walkthrough answer">
          last move {p.lastBuyerDays === 0 ? "today" : `${p.lastBuyerDays}d ago`}
        </div>
      )}
      {dealOutreachStopped(deal) && <div className="text-slate-600">Texts stopped</div>}
    </div>
  );
}

// Contract → what the buyer pays · our fee, in one cell, measured against the
// most a flipper would pay, recorded when it went under contract.
export function MoneyCell({ deal }) {
  const m = moneyLine(deal);
  if (!m) return <span className="text-slate-500">not set</span>;
  const [price, fee] = m.line.split(" · ");
  return (
    <div className="min-w-0 tabular-nums" title={m.ceiling ? `Most a flipper would pay, when it went under contract: ${fmtMoney(m.ceiling)}` : undefined}>
      <div className="whitespace-nowrap text-sm font-semibold text-slate-800">{price}</div>
      {fee && <div className="text-xs text-slate-600">{fee}</div>}
      {m.over > 0 && <div className="text-xs text-amber-800">{fmtMoney(m.over)} more than a flipper would pay</div>}
    </div>
  );
}

// A live deal's two dates. No closing date says so (2026-12-05 audit, F1: a
// $4M deal had none and nothing asked for one); a closing in the past is a
// problem, an inspection in the past just means the period ended.
export function DatesCell({ deal: d }) {
  const inspection = dateInfo(d.inspectionDate);
  const closing = dateInfo(d.closingDate);
  return (
    <div className="text-xs tabular-nums text-slate-700">
      {inspection && (
        <div className="whitespace-nowrap">Inspection {inspection.label} <span className="text-slate-500">· {inspection.days < 0 ? "ended" : closingSub(inspection.days)}</span></div>
      )}
      <div className="whitespace-nowrap">
        {closing
          ? <span className={closing.days < 0 ? "font-semibold text-red-700" : ""}>Closing {closing.label} <span className={closing.days < 0 ? "" : "text-slate-500"}>· {closingSub(closing.days)}</span></span>
          : <span className="text-amber-800">Closing not set</span>}
      </div>
    </div>
  );
}

// Only what's out of the ordinary: a plain agent's house has no tag. A land
// deal isn't a luxury one, though both go to builders.
export function DealTags({ offer }) {
  const a = normalizeAsset(offer.asset);
  const tag = isLuxuryLot(offer) ? "Luxury" : a && a.type !== "sfr" ? assetLabel(a) : "";
  return tag ? <span className="whitespace-nowrap rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-900">{tag}</span> : null;
}

const STEP_CLS = {
  late: "font-semibold text-rose-800",
  you: "font-semibold text-amber-800",
  todo: "font-semibold text-slate-900",
  wait: "text-slate-600",
};

const withSends = (updated, old) =>
  (updated?.deal && !updated.deal.sends && old?.deal?.sends ? { ...updated, deal: { ...updated.deal, sends: old.deal.sends } } : updated);

/**
 * dealsBook(deals, { only }) → { book, active, closed, fell, potentialFees }
 *
 * The lane (`only`) narrows the book once, before anything is counted.
 * Closed and fell through come newest first, by the day they ended.
 */
export function dealsBook(deals = [], { only = null } = {}) {
  const book = typeof only === "function" ? deals.filter(only) : deals;
  const newest = (day) => (a, b) => String(day(b)).localeCompare(String(day(a)));
  const active = book.filter((o) => !DEAL_OVER.has(o.deal.stage));
  const closed = book.filter((o) => o.deal.stage === "closed").sort(newest((o) => closedOn(o.deal)));
  const fell = book.filter((o) => o.deal.stage === "fell_through").sort(newest((o) => stageAt(o.deal, "fell_through")));
  const potentialFees = active.reduce((s, o) => s + (Number(o.deal.assignmentFee) || 0), 0);
  return { book, active, closed, fell, potentialFees };
}

const RANK = { late: 0, you: 1, todo: 2, wait: 3 };
/** byStep(rows, steps) → the live deals, what waits on you first, then what's yours to do, then what's waiting. */
export function byStep(rows = [], steps = new Map()) {
  const rank = (o) => RANK[steps.get(o.id)?.tone] ?? 4;
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

const street = (address) => {
  const [line, ...rest] = String(address || "").split(",").map((p) => p.trim()).filter(Boolean);
  return { line: line || "No address", city: rest[0] || "" };
};

const TD = "block px-4 py-1 first:pt-3 last:pb-3 lg:table-cell lg:py-3 lg:align-top lg:first:pt-3 lg:last:pb-3";
const WIDE = "hidden px-4 py-3 align-top lg:table-cell";

// A row of any tab: its address opens the deal, and so does a click anywhere
// else on it. On a phone the cells stack; what isn't needed there is left out.
function Row({ offer, onOpen, children }) {
  return (
    <tr onClick={(e) => { if (!e.target.closest("a,button")) onOpen(); }}
      className="flex cursor-pointer flex-col border-b border-slate-100 last:border-0 hover:bg-slate-50 lg:table-row">
      <td className={TD}>
        <button type="button" onClick={() => onOpen()} title={offer.address || undefined}
          className="text-left text-sm font-semibold text-slate-900 underline decoration-transparent underline-offset-2 hover:decoration-slate-400">
          {street(offer.address).line}
        </button>
        {street(offer.address).city && <span className="text-sm text-slate-600">, {street(offer.address).city}</span>}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
          {offer.contactId
            ? <ContactLink contactId={offer.contactId} name={offer.contactName || offer.contactId} party="agent" stopPropagation />
            : offer.contactName}
          <DealTags offer={offer} />
        </div>
      </td>
      {children}
    </tr>
  );
}

function Table({ heads, label, children }) {
  return (
    <TableCard>
      <table aria-label={label} className="w-full text-sm">
        <thead className="hidden lg:table-header-group">
          <tr className="border-b border-slate-200 text-left text-xs text-slate-600">
            {heads.map((h) => <th key={h} scope="col" className="px-4 py-2.5 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody className="block lg:table-row-group">{children}</tbody>
      </table>
    </TableCard>
  );
}

const TEXT_BTN = "text-left font-semibold text-blue-700 underline decoration-blue-200 underline-offset-2 hover:text-blue-900";

export function ActiveDeals({ rows, steps, onOpen }) {
  return (
    <Table label="Active deals" heads={["Property", "Next step", "Stage", "Buyers", "Price", "Dates"]}>
      {rows.map((o) => {
        const step = steps.get(o.id);
        return (
          <Row key={o.id} offer={o} onOpen={() => onOpen(o)}>
            <td className={`${TD} lg:w-[26%]`}>
              {step && (
                <button type="button" title={step.title || undefined} onClick={() => onOpen(o, { tab: step.tab, sale: step.key === "sale_price" })}
                  className={`text-left text-sm underline decoration-transparent underline-offset-2 hover:decoration-current ${STEP_CLS[step.tone]}`}>
                  {step.text}
                </button>
              )}
            </td>
            <td className={`${TD} whitespace-nowrap`}><StagePill stage={o.deal.stage} /></td>
            <td className={`${WIDE} min-w-[10rem]`}><DispoCell deal={o.deal} /></td>
            <td className={WIDE}><MoneyCell deal={o.deal} /></td>
            <td className={WIDE}><DatesCell deal={o.deal} /></td>
          </Row>
        );
      })}
    </Table>
  );
}

export function ClosedDeals({ rows, onOpen }) {
  return (
    <Table label="Closed deals" heads={["Property", "Buyer", "Buyer paid", "Our fee", "Closed"]}>
      {rows.map((o) => {
        const out = o.deal.outcome;
        return (
          <Row key={o.id} offer={o} onOpen={() => onOpen(o)}>
            <td className={TD}>{buyerOf(o.deal) || <span className="text-slate-500">not recorded</span>}</td>
            <td className={`${TD} tabular-nums`}>
              {noSalePrice(o.deal)
                ? <button type="button" className={TEXT_BTN} onClick={() => onOpen(o, { tab: "closing", sale: true })}>Add what the buyer paid</button>
                : <><span className="text-slate-500 lg:hidden">Buyer paid </span>{fmtMoney(out.price)}</>}
            </td>
            <td className={`${TD} tabular-nums`}>{out?.fee != null ? <><span className="text-slate-500 lg:hidden">Our fee </span>{fmtMoney(out.fee)}</> : <span className="hidden text-slate-500 lg:inline">—</span>}</td>
            <td className={`${TD} whitespace-nowrap tabular-nums text-slate-700`}><span className="lg:hidden">Closed </span>{ymdLabel(closedOn(o.deal)) || "—"}</td>
          </Row>
        );
      })}
    </Table>
  );
}

export function FellThroughDeals({ rows, onOpen }) {
  return (
    <Table label="Deals that fell through" heads={["Property", "Why", "Contract price", "Date", ""]}>
      {rows.map((o) => {
        const d = o.deal;
        return (
          <Row key={o.id} offer={o} onOpen={() => onOpen(o)}>
            <td className={`${TD} lg:w-[36%]`}>
              {d.fellThroughCode && <div className="font-medium text-slate-800">{FELL_THROUGH_LABEL[d.fellThroughCode] || d.fellThroughCode}</div>}
              {d.fellThroughReason && <div className="text-xs text-slate-600">{d.fellThroughReason}</div>}
              {!d.fellThroughCode && !d.fellThroughReason && <span className="text-slate-500">not recorded</span>}
            </td>
            <td className={`${WIDE} tabular-nums`}>{Number(d.contractPrice) ? fmtMoney(d.contractPrice) : "—"}</td>
            <td className={`${TD} whitespace-nowrap tabular-nums text-slate-700`}>{shortDate(stageAt(d, "fell_through")) || "—"}</td>
            <td className={`${TD} whitespace-nowrap`}>
              <button type="button" className={TEXT_BTN} onClick={() => onOpen(o, { postMortem: true })}>Why it died</button>
            </td>
          </Row>
        );
      })}
    </Table>
  );
}

// `only`: a predicate that narrows the deals to one lane; the Deals page has none.
// `focus`: { id, fresh, warnings } — open this deal on mount; `fresh` (promote
// just made it) opens it to check its terms. The standalone page reads the
// same from ?deal_id= and ?confirm=1.
// `needs`: GHL's Needs Matt list (OfferApp; needs-view.js). `onNeedsCount`
// hears how many deals wait on you, and `focusNeeds` asks once for just those
// (the header's Deals count). `onDealChanged` hears that a deal changed here,
// so the header re-reads the list when you leave.
export default function DealsView({ settings, onEdit, only = null, focus = null, onFocused = null, needs = [], onNeedsCount = null, onDealChanged = null, focusNeeds = false, onNeedsFocused = null }) {
  const [deals, setDeals] = useState(null);
  const [tab, setTab] = useState("active");
  const [lane, setLane] = useState("all"); // all | agent | luxury
  const [needsOnly, setNeedsOnly] = useState(false);
  const [error, setError] = useState("");
  // The open deal, and where in it: { id, tab, sale, postMortem }.
  const [open, setOpen] = useState(() => {
    if (focus?.id) return { id: focus.id };
    try { const id = new URLSearchParams(window.location.search).get("deal_id"); return id ? { id } : null; } catch { return null; }
  });
  const [confirmNew, setConfirmNew] = useState(() => {
    if (focus?.id) return focus.fresh ? { id: focus.id, warnings: focus.warnings || [] } : null;
    try {
      const q = new URLSearchParams(window.location.search);
      return q.get("confirm") === "1" && q.get("deal_id") ? { id: q.get("deal_id"), warnings: [] } : null;
    } catch { return null; }
  });
  // Used once: coming back to Deals later opens the list.
  useEffect(() => { if (focus) onFocused?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [assigning, setAssigning] = useState(null);
  const [dataroom, setDataroom] = useState(null); // offer whose buyer page is open
  const [enriching, setEnriching] = useState(null); // { contactId, name } buyer in EnrichModal
  useEffect(() => {
    listDeals().then(setDeals).catch((e) => setError(e.message));
  }, []);
  // Buyers' replies held for you (2026-12-05): one read of the buyers' open
  // answers on their own, not the outbox's capped list, put on the deals
  // they're about (shared/needs-where.js heldBuyerDrafts). A failed read shows
  // nothing extra; Send reads it again.
  const [openDrafts, setOpenDrafts] = useState(null);
  const loadDrafts = () => getReplyDrafts(HELD_BUYER_READ).then(setOpenDrafts).catch(() => {});
  useEffect(() => { loadDrafts(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!focusNeeds) return;
    setNeedsOnly(true);
    setTab("active");
    setLane("all");
    onNeedsFocused?.();
  }, [focusNeeds]);   // eslint-disable-line react-hooks/exhaustive-deps

  const mine = useMemo(() => dealsBook(deals || [], { only }), [deals, only]);
  const steps = useMemo(() => dealSteps(mine.active, { needs, drafts: openDrafts?.drafts || [] }), [mine, needs, openDrafts]);
  const waiting = mine.active.filter((o) => steps.get(o.id)?.you).length;
  useEffect(() => { if (deals) onNeedsCount?.(waiting); }, [deals, waiting]);   // eslint-disable-line react-hooks/exhaustive-deps

  // A route answers with the offer as stored; the list's own count of buyers
  // reached (deal.sends) rides along until the next load.
  const patchDeal = (updated) => {
    onDealChanged?.();
    setDeals((list) => (list || []).map((o) => (o.id === updated.id ? withSends(updated, o) : o)));
    setAssigning((o) => (o && o.id === updated.id ? updated : o));
  };
  const dropDeal = (id) => {
    onDealChanged?.();
    setDeals((list) => (list || []).filter((o) => o.id !== id));
    setOpen(null);
  };
  // The deals list is served without the fat calc/snapshot blobs — fetch the
  // full offer before handing it to the editor (rehab scope, comps, form state).
  const openOffer = (o) => {
    getOffer(o.id)
      .then((full) => onEdit?.(full || o))
      .catch(() => onEdit?.(o));
  };

  if (error) return <ErrorBar>{error}</ErrorBar>;
  if (!deals) return <SkeletonRows cols={6} rows={4} />;

  const tabs = [
    { key: "active", label: "Active", rows: mine.active, empty: "No active deals. When an agent accepts, open the offer and press Mark under contract." },
    { key: "closed", label: "Closed", rows: mine.closed, empty: "No closed deals yet." },
    { key: "fell", label: "Fell through", rows: mine.fell, empty: "Nothing has fallen through." },
  ];
  const here = tabs.find((t) => t.key === tab);
  const bothKinds = here.rows.some(isLuxuryLot) && here.rows.some((o) => !isLuxuryLot(o));
  const laneOn = bothKinds ? lane : "all";
  let rows = here.rows.filter((o) => laneOn === "all" || isLuxuryLot(o) === (laneOn === "luxury"));
  if (tab === "active") {
    rows = byStep(rows, steps);
    if (needsOnly) rows = rows.filter((o) => steps.get(o.id)?.you);
  }
  const selected = open ? deals.find((o) => o.id === open.id) : null;
  const serverOffsetMs = openDrafts?.now ? Date.now() - Date.parse(openDrafts.now) : 0;
  const openDeal = (o, at = {}) => setOpen({ id: o.id, ...at });
  const List = { active: ActiveDeals, closed: ClosedDeals, fell: FellThroughDeals }[tab];

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="sf-tabs" role="group" aria-label="Which deals">
          {tabs.map((t) => (
            <button key={t.key} type="button" aria-pressed={tab === t.key} onClick={() => setTab(t.key)}>
              {t.label} <span className="tabular-nums">{t.rows.length}</span>
            </button>
          ))}
        </div>
        {bothKinds && (
          <div role="group" aria-label="Agent or luxury" className="flex gap-3 text-sm">
            {[["all", "All"], ["agent", "Agent"], ["luxury", "Luxury"]].map(([k, label]) => (
              <button key={k} type="button" aria-pressed={laneOn === k} onClick={() => setLane(k)}
                className={laneOn === k ? "font-semibold text-slate-900 underline underline-offset-4" : "text-slate-600 hover:text-slate-900"}>{label}</button>
            ))}
          </div>
        )}
        {needsOnly && tab === "active" && (
          <button type="button" onClick={() => setNeedsOnly(false)} title="Show every active deal"
            className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-3 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-200">
            Needs you {waiting} <X size={13} aria-hidden="true" /><span className="sr-only">: show every active deal</span>
          </button>
        )}
        {mine.potentialFees > 0 && <span className="text-sm tabular-nums text-slate-600 sm:ml-auto">{fmtMoney(mine.potentialFees)} in fees on active deals</span>}
      </div>

      {rows.length ? <List rows={rows} steps={steps} onOpen={openDeal} />
        : <EmptyState><span className="text-slate-600">{needsOnly && tab === "active" && mine.active.length ? "No deal is waiting on you." : here.empty}</span></EmptyState>}

      {selected && (
        <DealModal key={selected.id} offer={selected} settings={settings}
          confirmNew={confirmNew?.id === selected.id ? confirmNew : null}
          step={steps.get(selected.id) || null} openAt={open}
          onClose={() => { setOpen(null); setConfirmNew(null); }}
          onUpdated={patchDeal}
          onRemoved={dropDeal}
          onAssignment={(o) => setAssigning(o)}
          onDataroom={(o) => setDataroom(o)}
          onEdit={openOffer}
          onEnrich={(inv) => setEnriching(inv)}
          heldDrafts={steps.get(selected.id)?.held || []}
          sendsEnabled={Boolean(openDrafts?.sendsEnabled)}
          serverOffsetMs={serverOffsetMs}
          onDraftDone={() => { onDealChanged?.(); loadDrafts(); }} />
      )}
      {dataroom && <DataroomModal offer={dataroom} onClose={() => setDataroom(null)} />}
      {enriching && (
        <EnrichModal contactId={enriching.contactId} contactName={enriching.name}
          defaultType="investor" onClose={() => setEnriching(null)} />
      )}
      {assigning && (
        <AssignmentModal offer={assigning} settings={settings}
          onClose={() => setAssigning(null)}
          onGenerated={patchDeal} />
      )}
    </>
  );
}
