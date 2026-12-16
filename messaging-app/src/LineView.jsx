// LineView.jsx — Reports → Results: the fees we made, how the deals came to
// us, what buyers paid, and what the offers we lost have to teach. It opens
// on one read (/dashboard/line, which waits its turn behind the other heavy
// reads); every fold makes its own read the first time it opens.

import React, { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { annotateCurrent } from "@shared/current-offer.js";
import { getDashboardLine, listOffers } from "./api.js";
import { BTN, Card, ErrorBar, FilterChips, SkeletonRows } from "./ui.jsx";
import FunnelView from "./FunnelView.jsx";
import Fold from "./Fold.jsx";
import LessonsFolds from "./LessonsView.jsx";
import { PageLink } from "./AppLinks.jsx";
import { offerStats } from "./offer-stats.js";

const n = (v) => (v == null ? "—" : Number(v).toLocaleString("en-US"));
const pctText = (v) => (v == null ? "—" : `${v}%`);
const money = (v) => (v == null ? "—" : `$${Math.round(Number(v)).toLocaleString("en-US")}`);
const plural = (c, one, many = `${one}s`) => `${n(c)} ${c === 1 ? one : many}`;

// New agents coming in (shared/line.js supplyCheck, 2026-10-15): said only
// when they fall under the day's minimum, and why. Nothing else in the app
// carries this warning.
function Supply({ supply, go }) {
  if (!supply?.low) return null;
  const last = supply.last;
  return (
    <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p><b>New agents are drying up.</b> {supply.perDay} a day got a first text over the last 7 days, under the {n(supply.target)} a day you set. <PageLink go={go} view="agents">Open Agent texts</PageLink></p>
      {supply.why?.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5">{supply.why.map((w) => <li key={w.key}>{w.text}</li>)}</ul>}
      {last && <p className="mt-1 text-xs">Last search{last.county ? ` (${last.county})` : ""}: {n(last.candidates)} found, {n(last.imported)} added, {n(last.skippedExisting)} already in GoHighLevel.</p>}
    </div>
  );
}

// The fee in hand (shared/line.js realizedFees): from what the buyer paid,
// or a fee a person typed, never the setting filled in at promote.
function Fees({ fees, method }) {
  if (!fees) return null;
  const target = method?.feeAtTarget ?? null;
  return (
    <Card title="Fees we made" right={target ? <span className="text-xs text-slate-500">target {money(target)} a month</span> : null}>
      <div className="grid grid-cols-2 gap-4 text-sm text-slate-700">
        {[[fees.month, "this month"], [fees.ytd, "this year"]].map(([f, when]) => (
          <div key={when}>
            <div className="text-2xl font-bold tabular-nums text-slate-900">{money(f?.fee)}</div>
            <div className="text-xs text-slate-500">{when} · {plural(f?.deals ?? 0, "deal")}</div>
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Counted when a deal is assigned or closed, from what the buyer paid over our contract price, or a fee you typed.
        {fees.unknown ? ` ${plural(fees.unknown, "deal")} closed this year with no fee on record, so ${fees.unknown === 1 ? "it isn't" : "they aren't"} counted.` : ""}
      </p>
    </Card>
  );
}

const STEPS = [["offers", "Offers"], ["sent", "Sent"], ["countered", "Countered"], ["agreed", "Price agreed"], ["contract", "Under contract"], ["buyer", "Buyer committed"], ["closed", "Closed"]];
const SPANS = [{ key: "days90", label: "Last 90 days" }, { key: "allTime", label: "All time" }];

// Offers step by step, one column for each way they came to us.
function StepTable({ title, note, report, columns, steps = STEPS, children }) {
  const [span, setSpan] = useState("days90");
  const d = report?.[span];
  if (!d) return null;
  const cols = columns(d);
  return (
    <Card title={title} right={<FilterChips value={span} onChange={setSpan} label="Period" options={SPANS} />}>
      {note && <p className="mb-2 text-xs text-slate-500">{note}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="align-bottom text-xs text-slate-600">
              <td className="py-1 pr-3" />
              {cols.map(([k, label]) => <th key={k} scope="col" className="py-1 pl-3 text-right font-semibold">{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {steps.map(([k, label]) => (
              <tr key={k} className="border-t border-slate-100">
                <th scope="row" className="py-1.5 pr-3 text-left font-normal text-slate-700">{label}</th>
                {cols.map(([c]) => <td key={c} className="py-1.5 pl-3 text-right tabular-nums text-slate-900">{n(d[c]?.[k])}</td>)}
              </tr>
            ))}
            <tr className="border-t border-slate-200">
              <th scope="row" className="py-1.5 pr-3 text-left font-semibold text-slate-700">Offers that became contracts</th>
              {cols.map(([c]) => <td key={c} className="py-1.5 pl-3 text-right font-semibold tabular-nums text-slate-900">{pctText(d[c]?.contractRate)}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
      {children?.(d)}
    </Card>
  );
}

function People({ title, rows = [], empty, line }) {
  return (
    <div className="mt-3">
      <h3 className="text-xs font-semibold text-slate-600">{title}</h3>
      {rows.length ? (
        <ul className="mt-1 space-y-0.5 text-sm text-slate-700">
          {rows.map((a) => <li key={a.contactId}><span className="font-medium">{a.name || "An agent"}</span> <span className="text-slate-500">· {line(a)}</span></li>)}
        </ul>
      ) : <p className="mt-1 text-sm text-slate-500">{empty}</p>}
    </div>
  );
}

// How each house came to us (shared/lead-source.js). Matt, 2026-10-09: the
// deals with committed buyers were the agents' next houses, not the listing
// we texted them about.
const PATH_COLS = [["agent_brought", "An agent brought it"], ["gatekeeper_brought", "An attorney or title officer brought it"], ["hook", "The listing we texted about"], ["direct", "We went after it"], ["unknown", "No agent"]];
const Paths = ({ paths }) => (
  <StepTable title="How deals came to us" report={paths} steps={STEPS.filter(([k]) => k !== "countered")}
    columns={(d) => PATH_COLS.filter(([k]) => d[k]?.offers || !["gatekeeper_brought", "unknown"].includes(k))}>
    {() => <People title="Agents who bring us houses" rows={paths.agents} empty="No agent has brought us a house yet."
      line={(a) => [plural(a.houses, "house"), a.contracts && `${n(a.contracts)} under contract`, a.buyers && `${n(a.buyers)} with a buyer`,
        a.firstHouseDays != null && `first house ${a.firstHouseDays === 0 ? "the same day as" : `${plural(a.firstHouseDays, "day")} after`} our first text`].filter(Boolean).join(" · ")} />}
  </StepTable>
);

// Off-market vs listed (shared/off-market.js): our best deals are houses an
// agent brought us before the market saw them.
const Sources = ({ sources }) => (
  <StepTable title="Off-market vs listed" report={sources} columns={() => [["offMarket", "Off-market"], ["listed", "Listed"]]}>
    {(d) => <People title="Agents who bring us off-market houses" rows={d.agents} empty="None marked yet. Mark one from its status menu on Offers."
      line={(a) => [plural(a.offers, "house"), a.contracts && `${n(a.contracts)} under contract`].filter(Boolean).join(" · ")} />}
  </StepTable>
);

function Pricing({ pricing }) {
  if (!pricing) return null;
  const { sold, died, rows = [] } = pricing;
  return (
    <Card title="What buyers paid">
      <p className="mb-2 text-xs text-slate-500">Price, fee and repairs together, as a share of what the house is worth fixed up (ARV).</p>
      <dl className="grid grid-cols-3 gap-4">
        {[["Deals that sold", sold?.medianPct, `median of ${n(sold?.n)}`], ["Deals that died", died?.medianPct, `median of ${n(died?.n)}`], ["Your setting", pricing.setting, "what offers aim for"]].map(([label, v, sub]) => (
          <div key={label}><dt className="text-xs text-slate-600">{label}</dt><dd className="text-lg font-bold tabular-nums text-slate-900">{pctText(v)}</dd><dd className="text-xs text-slate-500">{sub}</dd></div>
        ))}
      </dl>
      {rows.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2 text-xs">
          {rows.map((r) => (
            <li key={r.offerId || r.street} className={`rounded-md px-2 py-0.5 ${r.outcome === "fell_through" ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"}`}>
              {r.street} · {r.allInPct}%{r.outcome === "fell_through" ? " · died" : ""}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const RANGES = [{ key: 7, label: "Last 7 days" }, { key: 30, label: "Last 30 days" }, { key: 90, label: "Last 90 days" }];
// Every offer we ever sent, counted from the same book as the Offers page.
export function EverSent({ stats }) {
  if (!stats?.sent) return null;
  return <p className="text-sm text-slate-700">Since we started: <b className="tabular-nums">{n(stats.sent)}</b> {stats.sent === 1 ? "offer" : "offers"} sent, <b className="tabular-nums">{n(stats.replied)}</b> answered ({pctText(stats.replyRate)}).</p>;
}

function Outcomes() {
  const [days, setDays] = useState(30);
  const [ever, setEver] = useState(null);
  useEffect(() => {
    let live = true;
    listOffers({ limit: 2000, lean: true }).then((book) => { if (live) setEver(offerStats(annotateCurrent(book))); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return (
    <div className="space-y-4">
      <EverSent stats={ever} />
      <FilterChips value={days} onChange={setDays} label="Period" options={RANGES} />
      <FunnelView days={days} />
    </div>
  );
}

// The page under the toolbar, from one /line response. Its own export so it
// renders without a fetch (the test renders it from buildLine's output).
export function LineBody({ data, go, onSettingsSaved }) {
  if (!data) return null;
  return (
    <>
      <Fees fees={data.fees} method={data.method} />
      <Supply supply={data.supply} go={go} />
      <Fold title="What happened to our offers" note="Sent, countered, accepted or passed, and why buyers said no."><Outcomes /></Fold>
      <Paths paths={data.paths} />
      <Sources sources={data.sources} />
      <Pricing pricing={data.pricing} />
      <LessonsFolds onSettingsSaved={onSettingsSaved} />
    </>
  );
}

export default function LineView({ go, onSettingsSaved }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = (fresh = false) => {
    setLoading(true);
    setError("");
    getDashboardLine({ fresh })
      .then(setData)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(false); }, []);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="text-xs text-slate-500">
          {data ? `As of ${new Date(data.generatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}
          {data?.eventsTruncated ? <span className="text-amber-700"> · This month had more activity than one read holds, so some counts are low.</span> : null}
        </div>
        <button type="button" className={BTN} disabled={loading} onClick={() => load(true)}>
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" /> Refresh
        </button>
      </div>
      {error && <ErrorBar>{error}</ErrorBar>}
      {data ? <LineBody data={data} go={go} onSettingsSaved={onSettingsSaved} /> : loading ? <SkeletonRows rows={5} /> : null}
    </div>
  );
}
