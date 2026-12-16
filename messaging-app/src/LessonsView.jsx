// LessonsView.jsx — the folds at the bottom of Reports → Results: the houses
// we lost, the pricing changes the deals that died suggest, and how close
// automatic pricing comes. A read; the only writes are two buttons a person
// presses: Apply (a settings change, confirmed first) and Save digest (the
// lines the bot may carry, once its own switch is on).

import React, { useEffect, useRef, useState } from "react";
import { Check, Loader2, Wand2 } from "lucide-react";
import { fmtMoney } from "@shared/offer-calc.js";
import { getDashboardLessons, getPricingScorecard, getSettings, saveSettings } from "./api.js";
import { OfferLink } from "./AppLinks.jsx";
import LazyFold from "./LazyFold.jsx";
import { BTN, BTN_PRIMARY, ErrorBar, KpiRow, SkeletonRows } from "./ui.jsx";

const pctText = (n) => (n == null ? "—" : `${Math.round(n * 10) / 10}%`);
const CONF = { high: "bg-emerald-100 text-emerald-800", medium: "bg-amber-100 text-amber-800", low: "bg-slate-100 text-slate-600" };
const KIND = { negotiation: "At the table", settings: "Settings", process: "Process" };
// Which pricing a settings change moves (audit 2026-12-10): in engine mode the calculator's dials
// move hand pricing only.
const AFFECTS = { hand: ["Hand pricing only", "bg-amber-50 text-amber-800 ring-1 ring-amber-200"], all: ["Every offer", "bg-slate-100 text-slate-600"] };
const SETTING_LABEL = { underwriteMode: "Underwrite mode", maoPctOfArv: "Buyer line (% of ARV)", wholesaleFee: "Assignment fee in the model", cashPctOfArv: "Cash % of ARV", repairBuffer: "Repair buffer", underwriteChecks: "Buyer view checks",
  underwriteCalibration: "Calibration from your revisions" };
// The calibration block (shared/calibration.js): the rehab floors by era and the ARV haircut.
const ERA_WORD = { 1950: "pre-1950", 1980: "1950–79", 10000: "1980 on" };
const fmtCalibration = (v) => {
  const floors = (v?.rehabFloorPsf || []).map((x) => `${ERA_WORD[x.beforeYear] || x.beforeYear} $${x.psf}/sqft`);
  const parts = [floors.length ? `rehab floor ${floors.join(", ")}` : "", Number(v?.arvHaircutPct) > 0 ? `ARV −${v.arvHaircutPct}%` : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : "off";
};
// The buyer-view checks block is a whole object; say the part that moves.
const fmtChecks = (v) => (!v?.enabled ? "off" : `on (busy road ${v.site?.busyRoadPct}%, distressed rehab ≥ ${v.rehab?.distressedMinPctOfArv}% of ARV)`);
const fmtSetting = (k, v) => (k === "underwriteCalibration" ? fmtCalibration(v) : k === "underwriteChecks" ? fmtChecks(v) : k === "wholesaleFee" || k === "repairBuffer" ? fmtMoney(v) : k === "maoPctOfArv" || k === "cashPctOfArv" ? `${v}%` : String(v));

/**
 * The offer engine v2 in the shadow (shared/price-scorecard.js): per grade, how far its answers sit
 * from Matt's own numbers and from what the houses sold for, and whether a grade has cleared the
 * bars he switches it live on. A read; the switch is his (Settings → Auto-underwrite). Exported for tests.
 */
const pct1 = (x) => (x == null ? "—" : `${Math.round(x * 1000) / 10}%`);
// A ratio (1.1) as how far over or under (+10%).
const offBy = (x) => (x == null ? "—" : `${x >= 1 ? "+" : "−"}${Math.round(Math.abs(x - 1) * 1000) / 10}%`);
const keptAt = (iso) => (iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
// Grade B's lower open (2026-11-10): a week in the shadow, then live. How many it priced, would
// have sent, sent, and where it opened against the number you stood behind.
function gradeBLine(b) {
  if (!b?.priced) return null;
  const vs = b.openVsMatt == null ? "" : `, opening at ${Math.round(b.openVsMatt * 100)}% of your number (${b.withMatt} with yours)`;
  return (
    <p className="mt-1 text-sm text-slate-600">
      {`Grade B at the lower open: ${b.priced} priced, ${b.wouldSend} would have gone out, ${b.sent} went${vs}.`}
    </p>
  );
}

export function EngineScorecard({ data, onFresh = null, busy = false }) {
  if (!data) return null;
  const { card, switches, records } = data;
  if ((!switches?.shadow && !records) || !card?.total?.n) {
    return (
      <p className="text-sm text-slate-600" data-testid="engine-scorecard">Nothing measured yet. It compares the prices automatic pricing works out with your own numbers, once it has priced some houses.</p>
    );
  }
  const row = (g) => card.byGrade?.[g] || {};
  const ready = card.ready?.A || {};
  const kept = card.total?.engineKept || 0;
  const numOnly = card.total?.numberOnly || {};
  return (
    <div data-testid="engine-scorecard">
      <div className="mb-1">
        <div className="text-xs text-slate-600">{card.total?.n || 0} houses priced · {card.total?.withMatt || 0} with your own number{kept ? ` · ${kept} kept at the engine's own figures` : ""}{numOnly.n ? ` · ${numOnly.n} where you changed only the number` : ""} · {card.total?.withTheir || 0} with their number · last {card.days} days</div>
      </div>
      <p className="mb-3 text-xs text-slate-500">
        Only independent edits count toward accuracy. The comparison uses the original ARV rate when recorded or recoverable. Unrecorded rates use current settings.
      </p>
      {card.resales && <p className="mb-3 text-xs text-slate-600">
        <strong>Renovated resales</strong> · {card.resales.n ?
          `${card.resales.n} matched · median absolute ARV error ${card.resales.medianErrorPct}% · ${card.resales.over10} over by more than 10%`
          : "Waiting for a matching purchase and renovated resale"}.
        {" "}Uses the first estimate before purchase and later sales found in comp searches.
      </p>}
      {card.byRate && <div className="mb-3 flex flex-wrap gap-2">
        {Object.entries(card.byRate).map(([rate,x])=><div key={rate} className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
          <strong className="text-slate-900">{rate} ARV · {x.n} priced</strong>
          <p>{x.withMatt} independent comparisons · {x.sent} sent · {x.agreedSent} agreed</p>
          <p>{x.arvGap == null ? "No independent ARV yet" : "Median ARV difference "+Math.round(x.arvGap*100)+"%"}</p>
        </div>)}
      </div>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-slate-500">
            <tr><th className="py-1">Grade</th><th>Houses</th><th>ARV off yours</th><th>Rehab under yours</th><th>Walk-away vs yours</th><th>Over their number</th><th>ARV vs the agent&apos;s</th><th>Over what it sold for</th></tr>
          </thead>
          <tbody>
            {["A", "B", "C"].map((g) => (
              <tr key={g} className="border-t border-slate-100">
                <td className="py-1 font-semibold">{g}</td>
                <td>{row(g).n || 0}</td>
                <td>{pct1(row(g).arvGap)}</td>
                <td>{pct1(row(g).rehabBelowShare)}</td>
                <td>{row(g).walkVsMatt == null ? "—" : `${Math.round(row(g).walkVsMatt * 100)}%`}</td>
                <td className={row(g).overTheir ? "font-semibold text-red-700" : ""}>{row(g).withTheir ? `${row(g).overTheir || 0} of ${row(g).withTheir}` : "—"}</td>
                <td>{offBy(row(g).arvVsTheir)}</td>
                <td>{row(g).sold ? `${row(g).overSold} of ${row(g).sold}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`mt-3 text-sm ${ready.ready ? "text-emerald-700" : "text-slate-600"}`}>
        {ready.ready ? "Grade A has cleared the bars: ready for your switch." : `Grade A isn't ready: ${(ready.missing || []).join("; ") || "—"}.`}
      </p>
      {["A", "B"].map((g) => (card.ready?.[g]?.underPricing?.line ? (
        <p key={g} className="mt-1 text-sm text-slate-600">{`Under-pricing, grade ${g} (a read, not a bar): ${card.ready[g].underPricing.line}.`}</p>
      ) : null))}
      {numOnly.n && numOnly.vsOpen != null ? (
        <p className="mt-1 text-sm text-slate-600">{`Where you changed only the number (${numOnly.n}), yours sat at ${Math.round(numOnly.vsOpen * 100)}% of the engine's open at the median${numOnly.overWalk ? `, over its walk-away on ${numOnly.overWalk}` : ""}.`}</p>
      ) : null}
      {gradeBLine(row("B").gradeB)}
      {card.trend?.prior30?.n ? (
        <p className="mt-1 text-xs text-slate-500">ARV off yours: {pct1(card.trend.last30.arvGap)} the last 30 days, {pct1(card.trend.prior30.arvGap)} the 30 before.</p>
      ) : null}
      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
        {data.stored ? `From the evening run, ${keptAt(data.at)}.` : "Worked out just now."}
        {onFresh ? <button type="button" className="text-blue-700 hover:underline disabled:opacity-40" disabled={busy} onClick={onFresh}>{busy ? "Working it out…" : "Work it out now"}</button> : null}
      </p>
    </div>
  );
}

/**
 * Houses we lost and what they went for (shared/lost-by.js): what each sold for after we offered,
 * else the agent's own number, against ours, so a loss reads as price (theirs over ours by 5–10%
 * or less) or supply (far past it). A house that went at or under ours is in neither band. What the
 * offer engine would have paid shows only while automatic pricing is on. Exported for tests.
 */
const LOST_SOURCE = { sold: "Sold for", counter: "Their counter", pass_note: "Their number, from the pass note" };
const gapText = (n) => (n == null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n)}%`);
const monthText = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const lostLine = (s) => `${s.n} · ${s.within10Pct ?? 0}% lost by 10% or less · median ${gapText(s.medianGapPct)}`;
const houses = (n) => `${n} house${n === 1 ? "" : "s"}`;
// The engine era (audit 2026-12-10): its walk-away beside theirs, the houses it priced that never
// went out, and the "counters" at or under our offer set aside as misreads.
function lostEngineLines(data) {
  const e = data.engine;
  const u = data.engineUnsent;
  const lines = [
    e?.n ? `The engine priced ${e.n} of these: ${e.within10} lost by 10% or less of its walk-away (${e.within10Pct}%), median gap ${gapText(e.medianGapPct)}.` : "",
    u?.n ? `It also priced ${houses(u.n)} whose number never went out and the house was lost or passed: theirs ${gapText(u.medianGapPct)} against its walk-away at the median (${u.within10} within 10%).` : "",
    data.counterAtOrUnder ? `${houses(data.counterAtOrUnder)} left out: the only number of theirs was a counter at or under our offer (a misread, or an agreed price that fell through).` : "",
  ].filter(Boolean);
  return lines.length ? <p className="mt-1 text-xs text-slate-500" data-testid="lost-by-engine">{lines.join(" ")}</p> : null;
}

export function LostBy({ data, autoPricing = false }) {
  if (!data) return null;
  return (
    <div data-testid="lost-by">
      <p className="mb-2 text-xs text-slate-500">
        Our number is the most we would have paid. Theirs is what the house sold for after our offer, or the agent&apos;s own number when no sale is on record.
      </p>
      {!data.n ? (
        <>
          <p className="text-sm text-slate-500">No house we lost has a sale or a number of theirs on record yet.</p>
          {autoPricing && lostEngineLines(data)}
        </>
      ) : (
        <>
          <p className="text-sm text-slate-700">
            {`${data.n} house${data.n === 1 ? "" : "s"} · ${data.within5} lost by 5% or less (${data.within5Pct}%) · ${data.within10} by 10% or less (${data.within10Pct}%) · median gap ${gapText(data.medianGapPct)}`}
            {data.atOrUnder ? ` · ${data.atOrUnder} went at or under our number` : ""}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            By the month we sent our number: {data.byMonth.map((m) => `${monthText(m.month)} ${lostLine(m)}`).join("; ")}.
          </p>
          {autoPricing && data.byGrade?.length ? (
            <p className="mt-0.5 text-xs text-slate-500">By engine grade: {data.byGrade.map((g) => `${g.grade} ${lostLine(g)}`).join("; ")}.</p>
          ) : null}
          {autoPricing && lostEngineLines(data)}
          <div className="mt-3 max-h-96 overflow-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead className="text-xs text-slate-600">
                <tr><th className="py-1">House</th><th>Our number</th><th>Theirs</th><th>Gap</th><th>Where theirs is from</th>{autoPricing && <th>Automatic price&apos;s limit</th>}</tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className="border-t border-slate-100">
                    <td className="py-1 pr-3"><OfferLink offerId={r.id}>{String(r.address || "").split(",")[0] || "Open the offer"}</OfferLink></td>
                    <td className="tabular-nums">{fmtMoney(r.ours)}</td>
                    <td className="tabular-nums">{fmtMoney(r.theirs)}</td>
                    <td className={`tabular-nums ${r.gapPct > 0 && r.gapPct <= 10 ? "font-semibold text-slate-900" : ""}`}>{gapText(r.gapPct)}</td>
                    <td className="text-xs text-slate-600">{LOST_SOURCE[r.source] || r.source}</td>
                    {autoPricing && <td className="tabular-nums text-xs text-slate-600">{r.engine ? `${r.engine.grade || "?"} ${fmtMoney(r.engine.walkAway)} (${gapText(r.engine.gapPct)})` : "—"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

const AUTO_ONLY = ["underwriteChecks", "underwriteCalibration"];
const onlyAutomatic = (r) => { const keys = Object.keys(r.suggestedSettings || {}); return keys.length > 0 && keys.every((k) => AUTO_ONLY.includes(k)); };

/**
 * The recommendation cards. Exported so a test can render them from a
 * fixture; `onApply` / `onDigest` are the two writes.
 */
export function LessonsBody({ data, onApply, onDigest, applying = "", digestBusy = false }) {
  const sep = data.metrics.filter((m) => m.separates);
  // With automatic pricing off, advice on settings only it reads would change nothing.
  const auto = Boolean(data.autoPricing);
  const recs = auto ? data.recommendations : data.recommendations.filter((r) => !onlyAutomatic(r));
  return (
    <div className="space-y-4">
      {auto && data.engineLine?.text && (
        <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700" data-testid="engine-line">
          <span className="font-semibold text-slate-800">Automatic pricing is on. </span>{data.engineLine.text}
        </p>
      )}
      <div className="text-xs text-slate-500">
        From {data.sample.failed} deal{data.sample.failed === 1 ? "" : "s"} that fell through and {data.sample.controls} that sold or found a buyer.
      </div>
      {sep.length > 0 && (
        <KpiRow cols="sm:grid-cols-3 lg:grid-cols-4" items={sep.slice(0, 8).map((m) => ({
          label: m.label,
          value: `${m.unit === "%" ? pctText(m.failed.median) : m.failed.median ?? "—"} vs ${m.unit === "%" ? pctText(m.controls.median) : m.controls.median ?? "—"}`,
          hint: `Fell through vs sold (medians). ${m.failed.n} / ${m.controls.n} deals.`,
        }))} />
      )}
      {recs.length === 0 && <p className="text-sm text-slate-500">Nothing to suggest yet.</p>}
      {auto && data.calibration?.note && <p className="text-xs text-slate-500" data-testid="calibration-note">{data.calibration.note}</p>}
      <ul className="space-y-3">
        {recs.map((r) => (
          <li key={r.id} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs font-semibold text-white">{KIND[r.kind] || r.kind}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${CONF[r.confidence] || CONF.low}`}>{r.confidence} confidence</span>
                  {auto && AFFECTS[r.affects] && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${AFFECTS[r.affects][1]}`}>{AFFECTS[r.affects][0]}</span>}
                </div>
                <h3 className="mt-1 text-sm font-bold">{r.title}</h3>
              </div>
              {r.suggestedSettings && (
                <button type="button" className={BTN_PRIMARY} disabled={Boolean(applying)} onClick={() => onApply?.(r)}
                  title="Change these settings — confirmed first, nothing else moves">
                  {applying === r.id ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}
                  Apply {Object.entries(r.suggestedSettings).map(([k, v]) => `${SETTING_LABEL[k] || k} → ${fmtSetting(k, v)}`).join(", ")}
                </button>
              )}
            </div>
            {r.negotiationRule && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm font-medium text-slate-800">{r.negotiationRule}</p>}
            <ul className="mt-2 space-y-0.5 text-xs text-slate-600">
              {r.evidence.map((e, i) => <li key={i}>· {e}</li>)}
            </ul>
            {r.suggestedSettings && (
              <div className="mt-2 text-xs text-slate-500">
                Now: {Object.keys(r.suggestedSettings).map((k) => `${SETTING_LABEL[k] || k} ${fmtSetting(k, data.current[k])}`).join(" · ")}
              </div>
            )}
            {auto && r.affectsNote && <div className="mt-1 text-xs text-slate-500">{r.affectsNote}</div>}
          </li>
        ))}
      </ul>
      {data.digest && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">What the bot may say about it</h3>
              <p className="text-xs text-slate-500">Percentages only, no dollar figures. Save it here; it is switched on for each playbook under Automation → Bot replies → Playbooks → "Carry the lessons".</p>
            </div>
            <button type="button" className={BTN} disabled={digestBusy || data.digestSaved === data.digest} onClick={() => onDigest?.(data.digest)}>
              {digestBusy ? <Loader2 size={13} className="animate-spin" /> : data.digestSaved === data.digest ? <Check size={13} /> : null}
              {data.digestSaved === data.digest ? "Saved" : data.digestSaved ? "Update saved digest" : "Save digest"}
            </button>
          </div>
          <p className="mt-2 text-sm text-slate-700">{data.digest}</p>
        </div>
      )}
    </div>
  );
}

function Accuracy() {
  const [engine, setEngine] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The evening run's card; "Work it out now" reads every priced house's offers, so only on a press.
  const read = (opts) => { setBusy(true); getPricingScorecard(opts).then((r) => { setEngine(r); setError(""); }).catch((e) => setError(e.message)).finally(() => setBusy(false)); };
  useEffect(() => { read(); }, []);
  return (
    <>
      {error && <ErrorBar>{error}</ErrorBar>}
      {engine ? <EngineScorecard data={engine} onFresh={() => read({ fresh: true })} busy={busy} /> : !error && <SkeletonRows rows={3} />}
    </>
  );
}

// Mounted when a fold opens: asks for the shared read once.
function Needs({ load, children }) {
  useEffect(() => { load(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return children;
}

export default function LessonsFolds({ onSettingsSaved }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [applying, setApplying] = useState("");
  const [digestBusy, setDigestBusy] = useState(false);
  const asked = useRef(false);
  const load = () => getDashboardLessons().then((r) => { setData(r); setError(""); }).catch((e) => { asked.current = false; setError(e.message); });
  // Two folds, one read: whichever opens first makes it.
  const loadOnce = () => { if (!asked.current) { asked.current = true; load(); } };

  async function apply(r) {
    const lines = Object.entries(r.suggestedSettings).map(([k, v]) => `${SETTING_LABEL[k] || k}: ${fmtSetting(k, data.current[k])} → ${fmtSetting(k, v)}`).join("\n");
    const reach = !data.autoPricing ? "Every offer you price from now on uses them."
      : r.affects === "hand" ? "Every new offer you price by hand uses them from now on; automatic pricing doesn't read them." : "Every new offer uses them from now on.";
    if (!window.confirm(`Change these settings?\n\n${lines}\n\n${reach} Offers you already have keep the numbers they were priced with.`)) return;
    setApplying(r.id); setError("");
    try {
      const cur = await getSettings();
      const saved = await saveSettings({ ...cur, ...r.suggestedSettings });
      onSettingsSaved?.(saved.settings || saved);
      await load();
    } catch (e) { setError(e.message); }
    setApplying("");
  }
  async function saveDigest(digest) {
    setDigestBusy(true); setError("");
    try {
      const cur = await getSettings();
      const saved = await saveSettings({ ...cur, postMortem: { ...(cur.postMortem || {}), digest, digestSavedAt: new Date().toISOString() } });
      onSettingsSaved?.(saved.settings || saved);
      await load();
    } catch (e) { setError(e.message); }
    setDigestBusy(false);
  }

  const fold = (body) => (
    <Needs load={loadOnce}>
      {error && <ErrorBar>{error}</ErrorBar>}
      {data ? body() : !error && <SkeletonRows rows={3} />}
    </Needs>
  );
  return (
    <>
      <LazyFold title="Houses we lost and what they sold for" note="How close our number was to the one that won.">
        {fold(() => <LostBy data={data.lostBy} autoPricing={data.autoPricing} />)}
      </LazyFold>
      <LazyFold title="Suggested pricing changes" note="From the deals that fell through. Nothing changes until you press Apply.">
        {fold(() => <LessonsBody data={data} onApply={apply} onDigest={saveDigest} applying={applying} digestBusy={digestBusy} />)}
      </LazyFold>
      <LazyFold title="Automatic pricing accuracy" note="How close the app's own prices come to yours."><Accuracy /></LazyFold>
    </>
  );
}
