// LessonsView.jsx — what the deals that died have to teach the next offer.
//
// The dashboard's Lessons block. Everything here is a READ of the deals on
// the location; the only writes are the two buttons a person presses: Apply
// (a settings delta, confirmed first) and Save digest (the lines the
// Conversation AI may carry, once its own switch is on). Nothing moves on
// its own — that is the deal the funnel made and this keeps.

import React, { useEffect, useState } from "react";
import { Check, Loader2, Wand2 } from "lucide-react";
import { fmtMoney } from "@shared/offer-calc.js";
import { getDashboardLessons, getPricingScorecard, getSettings, saveSettings, offerEditorUrl } from "./api.js";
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
  if (!switches?.shadow && !records) {
    return (
      <div className="mb-4 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600" data-testid="engine-scorecard">
        <div className="mb-1 font-semibold text-slate-800">Underwriting accuracy</div>
        Off. Turn it on in Settings → Auto-underwrite → "Price every named house in the shadow" and it starts measuring itself against your numbers.
      </div>
    );
  }
  const row = (g) => card.byGrade?.[g] || {};
  const ready = card.ready?.A || {};
  const kept = card.total?.engineKept || 0;
  const numOnly = card.total?.numberOnly || {};
  return (
    <div className="mb-4 rounded-xl border border-slate-200 bg-white p-4" data-testid="engine-scorecard">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <div className="font-semibold text-slate-800">Underwriting accuracy</div>
        <div className="text-xs text-slate-500">{card.total?.n || 0} houses priced · {card.total?.withMatt || 0} with your own number{kept ? ` · ${kept} kept at the engine's own figures` : ""}{numOnly.n ? ` · ${numOnly.n} where you changed only the number` : ""} · {card.total?.withTheir || 0} with their number · last {card.days} days</div>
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
      <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
        {data.stored ? `From the evening run, ${keptAt(data.at)}.` : "Worked out just now."}
        {onFresh ? <button type="button" className="text-blue-700 hover:underline disabled:opacity-40" disabled={busy} onClick={onFresh}>{busy ? "Working it out…" : "Work it out now"}</button> : null}
      </p>
    </div>
  );
}

/**
 * Why buyers passed in the last 30 days, every deal, by the reason their own
 * words name (shared/funnel.js passThemes). The running version of reading
 * every thread: what to fix in the underwriting comes first. Exported for tests.
 */
export function PassThemes({ themes = [] }) {
  if (!themes.length) return null;
  const total = themes.reduce((t, g) => t + g.count, 0);
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4" data-testid="pass-themes">
      <h3 className="mb-2 text-sm font-bold">Why buyers passed — last 30 days</h3>
      <ul className="space-y-1.5 text-xs">
        {themes.map((g) => (
          <li key={g.code} className="flex flex-wrap items-baseline gap-x-2">
            <span className="w-40 shrink-0 font-semibold text-slate-800">{g.label}</span>
            <span className="tabular-nums text-slate-700">{g.count} of {total}</span>
            <span className="text-slate-600">{g.deals.slice(0, 3).join(", ")}{g.deals.length > 3 ? ` +${g.deals.length - 3}` : ""}</span>
            {g.notes[0] && <span className="italic text-slate-600">“{g.notes[0]}”</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Houses we lost and what they went for (shared/lost-by.js): what each sold for after we offered,
 * else the agent's own number, against ours, so a loss reads as price (theirs over ours by 5–10%
 * or less) or supply (far past it). A house that went at or under ours is in neither band. A read:
 * it moves no price, counter band or setting. Exported for tests.
 */
const LOST_SOURCE = { sold: "Sold for", counter: "Their counter", pass_note: "Their number (pass note)" };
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

export function LostBy({ data }) {
  if (!data) return null;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4" data-testid="lost-by">
      <h3 className="mb-1 text-sm font-bold">Houses we lost and what they went for</h3>
      <p className="mb-2 text-xs text-slate-500">
        Ours is the higher of the engine&apos;s walk-away and the offer. Theirs is what the house sold for after we offered, else the agent&apos;s own number. Lost by 5% or 10% or less counts only houses that went over ours; one that went at or under ours is counted on its own. Read only: nothing here moves a price, the counter band or a setting.
      </p>
      {!data.n ? (
        <>
          <p className="text-sm text-slate-500">No house we lost has a sale or a number of theirs on record yet.</p>
          {lostEngineLines(data)}
        </>
      ) : (
        <>
          <p className="text-sm text-slate-700">
            {`${data.n} house${data.n === 1 ? "" : "s"} · ${data.within5} lost by 5% or less (${data.within5Pct}%) · ${data.within10} by 10% or less (${data.within10Pct}%) · median gap ${gapText(data.medianGapPct)}`}
            {data.atOrUnder ? ` · ${data.atOrUnder} went at or under our number` : ""}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            By the month our number went out: {data.byMonth.map((m) => `${monthText(m.month)} ${lostLine(m)}`).join("; ")}.
          </p>
          {data.byGrade?.length ? (
            <p className="mt-0.5 text-xs text-slate-500">By engine grade: {data.byGrade.map((g) => `${g.grade} ${lostLine(g)}`).join("; ")}.</p>
          ) : null}
          {lostEngineLines(data)}
          <div className="mt-3 max-h-96 overflow-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="py-1">Offer</th><th>Our number</th><th>Theirs</th><th>Gap</th><th>Source</th><th>Engine walk-away</th></tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className="border-t border-slate-100">
                    <td className="py-1">
                      <a href={offerEditorUrl(r.id)} target="_blank" rel="noreferrer" title={r.id} className="font-mono text-xs text-blue-700 hover:underline">{String(r.id).slice(0, 8)}</a>
                    </td>
                    <td className="tabular-nums">{fmtMoney(r.ours)}{r.oursIs === "walk_away" ? <span className="text-xs text-slate-500"> walk-away</span> : null}</td>
                    <td className="tabular-nums">{fmtMoney(r.theirs)}</td>
                    <td className={`tabular-nums ${r.gapPct > 0 && r.gapPct <= 10 ? "font-semibold text-slate-900" : ""}`}>{gapText(r.gapPct)}</td>
                    <td className="text-xs text-slate-600">{LOST_SOURCE[r.source] || r.source}</td>
                    <td className="tabular-nums text-xs text-slate-600">{r.engine ? `${r.engine.grade || "?"} ${fmtMoney(r.engine.walkAway)} (${gapText(r.engine.gapPct)})` : "—"}</td>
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

/**
 * The recommendation cards. Exported so a test can render them from a
 * fixture; `onApply` / `onDigest` are the two writes.
 */
export function LessonsBody({ data, onApply, onDigest, applying = "", digestBusy = false }) {
  const sep = data.metrics.filter((m) => m.separates);
  return (
    <div className="space-y-4">
      {data.engineLine?.text && (
        <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700" data-testid="engine-line">
          <span className="font-semibold text-slate-800">The offer engine prices every house now. </span>{data.engineLine.text}
        </p>
      )}
      <PassThemes themes={data.passThemes || []} />
      <LostBy data={data.lostBy} />
      <div className="text-xs text-slate-500">
        {data.sample.failed} fell through ({data.sample.failedDeals.join(", ") || "none"}) · {data.sample.controls} sold or found a buyer ({data.sample.controlDeals.join(", ") || "none"})
      </div>
      {sep.length > 0 && (
        <KpiRow cols="sm:grid-cols-3 lg:grid-cols-4" items={sep.slice(0, 8).map((m) => ({
          label: m.label,
          value: `${m.unit === "%" ? pctText(m.failed.median) : m.failed.median ?? "—"} vs ${m.unit === "%" ? pctText(m.controls.median) : m.controls.median ?? "—"}`,
          hint: `Fell through vs sold (medians). ${m.failed.n} / ${m.controls.n} deals.`,
        }))} />
      )}
      {data.recommendations.length === 0 && <p className="text-sm text-slate-500">Nothing to learn yet — no deal has fallen through, or none has a post-mortem.</p>}
      {data.calibration?.note && <p className="text-xs text-slate-500" data-testid="calibration-note">{data.calibration.note}</p>}
      <ul className="space-y-3">
        {data.recommendations.map((r) => (
          <li key={r.id} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">{KIND[r.kind] || r.kind}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${CONF[r.confidence] || CONF.low}`}>{r.confidence} confidence</span>
                  {AFFECTS[r.affects] && <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${AFFECTS[r.affects][1]}`}>{AFFECTS[r.affects][0]}</span>}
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
              <div className="mt-2 text-[11px] text-slate-400">
                Now: {Object.keys(r.suggestedSettings).map((k) => `${SETTING_LABEL[k] || k} ${fmtSetting(k, data.current[k])}`).join(" · ")}
              </div>
            )}
            {r.affectsNote && <div className="mt-1 text-[11px] text-slate-500">{r.affectsNote}</div>}
          </li>
        ))}
      </ul>
      {data.digest && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">The digest the bot may carry</h3>
              <p className="text-xs text-slate-500">Percentages only, no dollar figures. Saved here, then switched on per playbook under More → Autopilot settings → Playbooks → "Carry the lessons".</p>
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

export default function LessonsView({ onSettingsSaved }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [applying, setApplying] = useState("");
  const [digestBusy, setDigestBusy] = useState(false);

  const [engine, setEngine] = useState(null);
  const [engineBusy, setEngineBusy] = useState(false);
  const load = () => getDashboardLessons().then(setData).catch((e) => setError(e.message));
  // The evening run's card; "Work it out now" reads every priced house's offers, so only on a press.
  useEffect(() => { load(); getPricingScorecard().then(setEngine).catch(() => setEngine(null)); }, []);
  const freshEngine = () => { setEngineBusy(true); getPricingScorecard({ fresh: true }).then(setEngine).catch((e) => setError(e.message)).finally(() => setEngineBusy(false)); };

  async function apply(r) {
    const lines = Object.entries(r.suggestedSettings).map(([k, v]) => `${SETTING_LABEL[k] || k}: ${fmtSetting(k, data.current[k])} → ${fmtSetting(k, v)}`).join("\n");
    const reach = r.affects === "hand" ? "Every new offer you price by hand underwrites with them from now on; the offer engine doesn't read them." : "Every new offer underwrites with them from now on.";
    if (!window.confirm(`Change these settings?\n\n${lines}\n\n${reach} Existing offers keep their snapshot.`)) return;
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

  if (error && !data) return <ErrorBar>{error}</ErrorBar>;
  if (!data) return <SkeletonRows cols={3} rows={3} />;
  return (
    <div>
      {error && <div className="mb-2"><ErrorBar>{error}</ErrorBar></div>}
      <EngineScorecard data={engine} onFresh={freshEngine} busy={engineBusy} />
      <LessonsBody data={data} onApply={apply} onDigest={saveDigest} applying={applying} digestBusy={digestBusy} />
    </div>
  );
}
