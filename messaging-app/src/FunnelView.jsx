// FunnelView.jsx — what happened to the offers we sent, and why buyers said
// no. Reports → Results, inside the fold of that name. Read only.

import React, { useEffect, useState } from "react";
import { PASS_REASON_LABEL } from "@shared/conversation-ai.js";
import { getDashboardFunnel } from "./api.js";
import { OfferLink } from "./AppLinks.jsx";
import { ErrorBar, FilterChips, KpiRow, SkeletonRows, TableCard } from "./ui.jsx";

const money = (n) => `$${Math.round(Number(n) || 0).toLocaleString()}`;
const pctText = (n) => `${Number(n) || 0}%`;

const GROUPS = [
  { key: "area", label: "By area" },
  { key: "priceBand", label: "By price" },
  { key: "deal", label: "By deal" },
  { key: "buyer", label: "By buyer" },
];

// One bar per stage, each as a share of the widest one, so the drop-off is
// the thing you see rather than a column of numbers you have to divide.
function FunnelBars({ f }) {
  const rows = [
    { label: "Sent", n: f.sent, cls: "bg-slate-400" },
    { label: "Countered", n: f.countered, cls: "bg-violet-400" },
    { label: "Accepted", n: f.accepted, cls: "bg-emerald-500" },
    { label: "They passed", n: f.passed, cls: "bg-rose-400" },
    { label: "We passed", n: f.wePassed || 0, cls: "bg-stone-400" },
    { label: "No longer available", n: f.unavailable || 0, cls: "bg-zinc-300" },
    { label: "No response", n: f.noResponse, cls: "bg-amber-400" },
  ];
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <div className="space-y-1.5">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2 text-xs">
          <span className="w-24 shrink-0 text-slate-500">{r.label}</span>
          <div className="h-4 flex-1 overflow-hidden rounded bg-slate-100">
            <div className={`h-full rounded ${r.cls}`} style={{ width: `${(r.n / max) * 100}%` }} />
          </div>
          <span className="w-8 shrink-0 text-right font-semibold tabular-nums">{r.n}</span>
        </div>
      ))}
    </div>
  );
}

// The KPI row. Countered and Accepted are the offers SENT in this period and
// what became of them (shared/funnel.js cohort), so the share can't pass 100%
// (2026-12-05: it read 167% accepted of countered on stage counts). The bars
// below still count each stage on its own date.
export function funnelKpis(f) {
  const k = f.cohort || f;
  return [
    { label: "Offers sent", value: f.sent, hint: "the written offer or a number we texted" },
    { label: "Countered", value: `${k.countered} · ${pctText(f.rates.counteredOfSent)}`, hint: "of the offers sent in this period" },
    { label: "Accepted", value: `${k.accepted} · ${pctText(f.rates.acceptedOfSent)}`, hint: "of the offers sent in this period" },
    { label: "Still working", value: f.open, hint: "sent, and not yet passed, dead or accepted" },
  ];
}

export default function FunnelView({ days = 30, end = "" }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [group, setGroup] = useState("area");

  useEffect(() => {
    let live = true;
    setData(null);
    getDashboardFunnel(days, end)
      .then((r) => { if (live) setData(r); })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [days, end]);

  if (error) return <ErrorBar>{error}</ErrorBar>;
  if (!data) return <SkeletonRows rows={4} />;

  const { funnel: f, counters: c, passReasons: pr } = data;
  const groups = pr?.[group] || [];

  return (
    <div className="space-y-4">
      {data.eventsTruncated ? <ErrorBar>There was more activity in this period than one read holds, so some counts are low. Pick a shorter period.</ErrorBar> : null}
      <KpiRow items={funnelKpis(f)} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-1 text-sm font-bold">Where they go</h3>
          <p className="mb-3 text-xs text-slate-500">
            Each offer counts once a step, on the day it got there. An offer sent before this period can be in here, so
            these can be more than the shares above.
          </p>
          <FunnelBars f={f} />
        </section>

        <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-1 text-sm font-bold">How far apart we are</h3>
          <p className="mb-3 text-xs text-slate-500">
            When an agent counters: how much over our number, and what happened next.
          </p>
          {c.n === 0 ? (
            <p className="text-sm text-slate-500">No counters with a number on them yet.</p>
          ) : (
            <>
              <div className="mb-3 flex gap-4 text-sm">
                <div><div className="text-xs text-slate-600">Typical gap</div>
                  <div className="text-lg font-bold tabular-nums">{pctText(c.medianLiftPct)}</div></div>
                <div><div className="text-xs text-slate-600">In dollars</div>
                  <div className="text-lg font-bold tabular-nums">{money(c.medianLiftDollars)}</div></div>
                <div><div className="text-xs text-slate-600">Counters</div>
                  <div className="text-lg font-bold tabular-nums">{c.n}</div></div>
              </div>
              <TableCard>
                <table className="w-full text-xs">
                  <thead className="text-left text-slate-500">
                    <tr><th className="py-1 font-medium">Property</th><th className="font-medium">Ours</th>
                      <th className="font-medium">Theirs</th><th className="font-medium">Over</th><th className="font-medium">Then</th></tr>
                  </thead>
                  <tbody>
                    {c.items.slice(0, 12).map((i) => (
                      <tr key={i.offerId} className="border-t border-slate-100">
                        <td className="py-1 pr-2"><OfferLink offerId={i.offerId}>{String(i.address || "").split(",")[0] || "An offer"}</OfferLink></td>
                        <td className="tabular-nums">{money(i.ours)}</td>
                        <td className="tabular-nums">{money(i.theirs)}</td>
                        <td className="tabular-nums font-medium">{pctText(i.liftPct)}</td>
                        <td className={i.outcome === "accepted" ? "text-emerald-700" : i.outcome === "open" ? "text-slate-500" : "text-rose-600"}>
                          {i.outcome.replace(/_/g, " ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableCard>
            </>
          )}
        </section>
      </div>

      <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">Why buyers said no</h3>
            <p className="text-xs text-slate-500">Each buyer counts once a deal.</p>
          </div>
          <FilterChips value={group} onChange={setGroup} options={GROUPS} label="Group by" />
        </div>
        {groups.length === 0 ? (
          <p className="text-sm text-slate-500">No buyer has said why yet.</p>
        ) : (
          <div className="space-y-2">
            {groups.slice(0, 10).map((g) => (
              <div key={g.key} className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2 text-xs first:border-0 first:pt-0">
                <span className="w-40 shrink-0 font-medium">{g.label}</span>
                <span className="w-10 shrink-0 tabular-nums text-slate-500">{g.total}</span>
                {g.byCode.map((b) => (
                  <span key={b.code} className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">
                    {PASS_REASON_LABEL[b.code] || b.code} · {b.count}
                  </span>
                ))}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
