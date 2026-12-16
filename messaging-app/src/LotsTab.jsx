// LotsTab.jsx — Luxury → Lot finder (2026-11-23; rebuilt 2026-12-16). A
// neighborhood (`pocket` in the settings) is a circle around an address. Each
// weekday the finder reads the new builds that sold in it and finds the
// builders behind them; with owner texts on it also pulls the old houses on
// big lots, looks up the owners' cell numbers, and writes each one a first
// text and a follow-up that never name a price.
//
// Setup, not daily work: what's on, the neighborhoods, then everything else
// folded. Owner texts are paused on Matt's word (2026-12-10). Save never
// carries that switch; only Turn on, answered, does (lotFinderChanges).

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { normalizeLotFinder, normalizePocket, OWNER_PLAYBOOK, BUILDER_PLAYBOOK } from "@shared/lot-finder.js";
import { getLotFinder, getLotFinderJob, getLotOwners, setLotOwnerStatus, suggestLotPocket, runLotFinder, patchSettings } from "./api.js";
import { changedKeys } from "./settings-changes.js";
import { BTN, ErrorBar } from "./ui.jsx";
import AskFirst from "./AskFirst.jsx";
import SaveBar from "./SaveBar.jsx";

const INPUT = "w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-normal text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100";
const LABEL = "text-xs font-semibold text-slate-600";
const STATUS_LABEL = { new: "Found", tracing: "Looking up", dnc_check: "Checking the do-not-call list", traced: "Has a cell", no_phone: "No cell", imported: "In GoHighLevel", skipped: "Skipped", do_not_contact: "Do not contact" };

/**
 * lotFinderChanges(loaded, edited) → what Save sends: only what changed on
 * this page, and never `focus` (whether owners are texted), which has its own
 * button and question. A changed neighborhood sends the whole list, since the
 * broker replaces lists.
 */
export function lotFinderChanges(loaded, edited) {
  const now = normalizeLotFinder(edited);
  return Object.fromEntries(changedKeys(normalizeLotFinder(loaded), now).filter((k) => k !== "focus").map((k) => [k, now[k]]));
}

const n_ = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/**
 * lotRunMessage(r, nameOf) → one line on a run, from the run's result or the
 * saved `last` (GET /api/lot-finder), which carry the same counts. While
 * owners are paused it says so once instead of once a neighborhood.
 */
export function lotRunMessage(r = {}, nameOf = (id) => id) {
  const t = r.traced || {}, im = r.imported || {}, b = r.builders || {}, tx = r.texts || {};
  const paused = r.focus === "builders" || /owners paused/.test(t.stopped || "");
  const errors = (r.pockets || []).filter((p) => p.error).map((p) => `${nameOf(p.id)}: ${p.error}`);
  const lots = (r.pockets || []).filter((p) => p.parcels != null || (p.skipped && !/owners paused/.test(p.skipped)))
    .map((p) => `${nameOf(p.id)} ${p.parcels != null ? n_(p.parcels, "lot") : `(${p.skipped})`}`);
  const back = tx.paused ? `${n_(tx.paused, "scheduled owner text")} went back to a draft.` : "";
  const parts = paused
    ? [r.dryRun ? "Would look for builders in each neighborhood." : `Added ${n_(b.created || 0, "builder")} to GoHighLevel${b.would ? ` (${b.would} more waiting: adding people is off on the server)` : ""}.`,
      "Owners are paused, so nobody was looked up or texted.", back]
    : r.dryRun
      ? [`Found ${lots.join(", ") || "no neighborhoods"}.`, `Would look up ${n_(t.would || 0, "owner")}, add ${im.would || 0} to GoHighLevel and write ${n_(tx.would || 0, "text")}.`]
      : [`Read ${lots.join(", ") || "no neighborhoods"}.`,
        `Looked up ${n_(t.looked || 0, "owner")} (${t.reachable || 0} with a cell${t.credits ? `, ${t.credits} credits` : ""}${t.stopped ? `; ${t.stopped}` : ""}).`,
        `Added ${n_(im.created || 0, "owner")}${im.dry ? ` (${im.would || 0} more waiting: adding people is off on the server)` : ""} and ${n_(b.created || 0, "builder")} to GoHighLevel.`,
        `${n_(tx.scheduled || 0, "text")} scheduled, ${tx.drafted || 0} waiting for your Send.`, back];
  return [r.dryRun ? "Test run." : "", ...parts, errors.length ? `Trouble: ${errors.join("; ")}.` : ""].filter(Boolean).join(" ");
}

/**
 * waitForLotRun(runId, { get, sleep, everyMs, maxMs, now }) → the lot finder's info once the run is over
 *
 * Polls GET /api/lot-finder/job (the light read) until the run is no longer running and its result
 * is saved (last.id is this run's), or it errored, or the broker no longer
 * knows the run (a restart). A failed poll is tried again. Past `maxMs` it
 * returns with the run still going.
 */
export async function waitForLotRun(runId, { get = getLotFinderJob, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), everyMs = 5000, maxMs = 20 * 60000, now = Date.now } = {}) {
  const t0 = now();
  let info = null;
  for (;;) {
    info = await get().catch(() => null) || info;
    const j = info?.job;
    if (info && (!j || (j.status !== "running" && (j.status === "error" || !runId || info.last?.id === runId)))) return info;
    if (now() - t0 >= maxMs) return info;
    await sleep(everyMs);
  }
}

const money = (n) => (n > 0 ? (n >= 1000000 ? `$${(n / 1000000).toFixed(2).replace(/\.?0+$/, "")}M` : `$${Math.round(n / 1000)}k`) : "—");

// One neighborhood, opened from its line.
function PocketCard({ p, onChange, onRemove, counts, canSuggest }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const set = (patch) => onChange({ ...p, ...patch });
  const suggest = async () => {
    setBusy(true); setErr(""); setNote("");
    try {
      const r = await suggestLotPocket(p.address, p.radiusMiles);
      const s = r.suggest || {};
      set({ lat: r.center?.lat || p.lat, lng: r.center?.lng || p.lng,
        ...(s.yearBuiltMax ? { yearBuiltMax: s.yearBuiltMax } : {}), ...(s.lotSqftMin ? { lotSqftMin: s.lotSqftMin } : {}),
        ...(s.bandLo ? { bandLo: s.bandLo } : {}), ...(s.bandHi ? { bandHi: s.bandHi } : {}) });
      setNote(`${s.exits || 0} new build${s.exits === 1 ? "" : "s"} sold nearby${s.exitLo ? ` (${money(s.exitLo)}–${money(s.exitHi)})` : ""}; ${s.teardowns || 0} teardown${s.teardowns === 1 ? "" : "s"} sold in the lot band${s.lotValue ? `, lot value about ${money(s.lotValue)}` : ""}. Check the numbers before you turn it on.`);
    } catch (e) { setErr(e.message || "Couldn't read Zillow for that address."); } finally { setBusy(false); }
  };
  const c = counts || {};
  return (
    <div className="space-y-2 bg-slate-50 p-3">
      <label className={`${LABEL} block max-w-xs`}>Name
        <input className={INPUT} value={p.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <div className="grid gap-2 sm:grid-cols-[1fr_6rem_auto]">
        <label className={LABEL}>Center address
          <input className={INPUT} value={p.address} placeholder="An address in the middle of it" onChange={(e) => set({ address: e.target.value })} />
        </label>
        <label className={LABEL}>Miles around it
          <input type="number" step="0.25" min="0.25" max="5" className={INPUT} value={p.radiusMiles} onChange={(e) => set({ radiusMiles: Number(e.target.value) })} />
        </label>
        <button type="button" className={`${BTN} self-end`} disabled={busy || !canSuggest || !p.address.trim()} onClick={suggest}
          title={canSuggest ? "Two Zillow searches: the new builds that sold nearby, and the old houses that sold in the same lot band" : "Needs the Apify key (Settings → Connections)"}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Suggest from Zillow
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <label className={LABEL}>Lot at least, sqft<input type="number" className={INPUT} value={p.lotSqftMin} onChange={(e) => set({ lotSqftMin: Number(e.target.value) })} /></label>
        <label className={LABEL}>Built before<input type="number" className={INPUT} value={p.yearBuiltMax} onChange={(e) => set({ yearBuiltMax: Number(e.target.value) })} /></label>
        <label className={LABEL}>Owned at least, years<input type="number" className={INPUT} value={p.yearsOwnedMin} onChange={(e) => set({ yearsOwnedMin: Number(e.target.value) })} /></label>
        <label className={LABEL}>Price band from, $<input type="number" className={INPUT} value={p.bandLo} onChange={(e) => set({ bandLo: Number(e.target.value) })} /></label>
        <label className={LABEL}>to, $<input type="number" className={INPUT} value={p.bandHi} onChange={(e) => set({ bandHi: Number(e.target.value) })} /></label>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className={LABEL} title="The county assessor's land value. 0 keeps every lot in the circle.">Land value at least, $ (0 = no cut)
          <input type="number" className={INPUT} value={p.landValueMin || 0} onChange={(e) => set({ landValueMin: Number(e.target.value) })} />
        </label>
        <label className={LABEL} title="Comma-separated. Blank keeps every town the circle touches.">Only these towns (blank = all)
          <input type="text" className={INPUT} placeholder="Yarrow Point, Hunts Point" value={(p.towns || []).join(",")} onChange={(e) => set({ towns: e.target.value.split(",") })} />
        </label>
      </div>
      <p className="text-xs text-slate-600">
        {!(p.lat && p.lng) && "Not on the map yet: press Suggest from Zillow, or save and the next run places it. "}
        The price band is for your own pricing. It is never texted to anyone.
        {c.total ? ` ${c.total} owners found: ${c.traced || 0} with a cell, ${c.no_phone || 0} without, ${c.imported || 0} in GoHighLevel.` : ""}
      </p>
      {note && <p className="text-xs text-blue-800" role="status">{note}</p>}
      {err && <ErrorBar>{err}</ErrorBar>}
      <button type="button" className={BTN} onClick={onRemove}><Trash2 className="h-3.5 w-3.5" /> Remove this neighborhood</button>
    </div>
  );
}

// A day and time for the last run, short.
const when = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * lotFinderTrouble(f, sw) → what is stopping part of it, in plain words. Empty
 * when nothing is: a switch that's on and a key that's set are not news.
 */
export function lotFinderTrouble(f, sw = {}) {
  const owners = f.focus === "both";
  return [
    !sw.apifyToken && "There is no Apify key, so the builder search can't read Zillow. Add it in Settings → Connections.",
    !sw.traceKey && "There is no skip-trace key on the server, so nobody's cell number can be looked up.",
    !sw.imports && "Adding people to GoHighLevel is off on the server, so what's found is only listed here.",
    f.parcelSource === "realestateapi" && !sw.propertyKey && "Lots are set to come from RealEstateAPI and there is no key for it. Add it in Settings → Connections.",
    owners && !(sw.ownerSms && sw.sends) && "Sending owner texts is off on the server: every one waits for your Send.",
  ].filter(Boolean);
}

export default function LotsTab({ onSettingsSaved } = {}) {
  const [loaded, setLoaded] = useState(null); // the settings as they came: Save sends what differs from this
  const [f, setF] = useState(null);
  const [info, setInfo] = useState(null);
  const [owners, setOwners] = useState([]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [saveErr, setSaveErr] = useState("");
  const [saved, setSaved] = useState(false);
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState(""); // the neighborhood being edited

  const read = useCallback(() => Promise.all([getLotFinder(), getLotOwners({ limit: 300 }).catch(() => ({ owners: [] }))])
    .then(([r, o]) => { setInfo(r); setOwners(o.owners || []); setErr(""); return r; }), []);
  useEffect(() => {
    read().then((r) => { const s = normalizeLotFinder(r.settings); setLoaded(s); setF(s); })
      .catch((e) => setErr(e.message || "Couldn't load the lot finder."));
  }, [read]);
  const changes = useMemo(() => (f ? lotFinderChanges(loaded, f) : {}), [loaded, f]);
  if (!f) return err ? <ErrorBar>{err}</ErrorBar> : <p className="p-4 text-sm text-slate-500">Loading…</p>;

  const dirty = Object.keys(changes).length > 0;
  const set = (patch) => { setSaved(false); setF({ ...f, ...patch }); };
  const setPocket = (i, next) => set({ pockets: f.pockets.map((x, j) => (j === i ? next : x)) });
  const check = (key, label, hint) => (
    <label className="flex items-start gap-2 text-sm text-slate-700">
      <input type="checkbox" className="mt-1" checked={Boolean(f[key])} onChange={(e) => set({ [key]: e.target.checked })} />
      <span>{label}{hint && <span className="block text-xs text-slate-500">{hint}</span>}</span>
    </label>
  );
  const num = (key, label, min, max) => (
    <label className={LABEL}>{label}
      <input type="number" min={min} max={max} className={INPUT} value={f[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} />
    </label>
  );
  const save = async () => {
    setBusy("save"); setSaveErr("");
    try {
      const r = await patchSettings({ lotFinder: changes });
      const s = normalizeLotFinder(r.settings?.lotFinder);
      setLoaded(s); setF(s); setSaved(true);
      onSettingsSaved?.(r.settings); // the app's copy too, so Settings opens on the new one
    } catch (e) { setSaveErr(e.message || "Not saved."); } finally { setBusy(""); }
  };
  // Owner texts on or off: its own save, at once, and nothing else with it.
  const setOwnerTexts = async (on) => {
    setBusy("owners"); setErr("");
    try {
      const r = await patchSettings({ lotFinder: { focus: on ? "both" : "builders" } }, { ownersOn: on });
      const { focus } = normalizeLotFinder(r.settings?.lotFinder);
      setLoaded((x) => ({ ...x, focus })); setF((x) => ({ ...x, focus }));
      onSettingsSaved?.(r.settings);
      setAsking(false);
    } catch (e) { setErr(e.message || "Not saved."); } finally { setBusy(""); }
  };
  // Starts the run and polls for it (a real run takes minutes; Render's proxy
  // cuts a waiting request off and the run goes on regardless). A run already
  // going (409) is waited on the same way.
  const run = async (dryRun) => {
    setBusy("run"); setErr("");
    setMsg(dryRun ? "Test run going…" : "Running. This can take a few minutes; you can leave the page.");
    try {
      let runId = "";
      try {
        const r = await runLotFinder({ dryRun });
        if (r.job?.error) throw new Error(r.job.error);
        runId = r.job?.id || "";
      } catch (e) { if (e?.status !== 409) throw e; }
      const done = await waitForLotRun(runId);
      if (done?.job?.status !== "running" && (done?.last?.error || done?.job?.error)) throw new Error(done.last?.error || done.job.error);
      setMsg(done?.job?.status === "running" ? "Still running. Reload the page in a while to see how it went." : "");
      await read();
    } catch (e) { setMsg(""); setErr(e.message || "The run failed."); } finally { setBusy(""); }
  };
  const mark = async (ownerKey, status) => {
    try { await setLotOwnerStatus(ownerKey, status); await read(); } catch (e) { setErr(e.message); }
  };
  const sw = info?.switches || {};
  const last = info?.last;
  const nameOf = (id) => f.pockets.find((p) => p.id === id)?.name || id;
  // A run already going (the 10am one, or a press from another tab): the buttons wait.
  const running = info?.job?.status === "running";
  // What is saved and running now, not what's typed and not saved yet.
  const ownersOn = loaded.focus === "both";
  const textsGo = loaded.autoSend && sw.ownerSms && sw.sends;
  const trouble = lotFinderTrouble(loaded, sw);

  return (
    <div className="max-w-5xl space-y-4">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Lot finder</h2>
        <p className="text-sm text-slate-600">Finds the builders who buy lots in your neighborhoods, and the owners of old houses on big lots there. Builders it finds are listed under Builders.</p>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
          <span>Builder search: <strong>{!loaded.enabled ? "Off" : loaded.dryRun ? "Test runs only" : "On"}</strong>{loaded.enabled && ", weekdays at 10am"}</span>
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>Owner texts: <strong>{!ownersOn ? "Paused" : textsGo ? "On, they send themselves" : "On, each waits for your Send"}</strong></span>
            {ownersOn
              ? <button type="button" className={BTN} disabled={busy === "owners"} onClick={() => setOwnerTexts(false)}>Pause</button>
              : !asking && <button type="button" className="text-sm text-slate-600 underline hover:text-slate-900" onClick={() => setAsking(true)}>Turn on…</button>}
          </span>
          <span className="flex flex-wrap gap-2 sm:ml-auto">
            <button type="button" className={BTN} disabled={Boolean(busy) || running} title={running ? "A run is going" : "Says what a run would do. Spends nothing, adds nobody, texts nobody"} onClick={() => run(true)}>{busy === "run" || running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Test run</button>
            <button type="button" className={BTN} disabled={Boolean(busy) || running || loaded.dryRun || !loaded.enabled} title={running ? "A run is going" : loaded.dryRun || !loaded.enabled ? "Turn it on under Advanced first" : "Do today's run now"} onClick={() => run(false)}>Run now</button>
          </span>
        </div>
        {asking && <div className="mt-3">
          <AskFirst title="Start texting homeowners again?" no="Keep paused" yes="Turn owner texts on"
            busy={busy === "owners"} onNo={() => setAsking(false)} onYes={() => setOwnerTexts(true)}>
            Each weekday it will find homeowners in your neighborhoods, look up their cell numbers and write each one a first text
            and a follow-up. {textsGo ? <strong>The texts send themselves.</strong> : "Each text waits for your Send."} Texts held since the pause stay as drafts.
          </AskFirst>
        </div>}
        {trouble.map((t) => <p key={t} className="mt-2 text-sm text-amber-800">{t}</p>)}
        {err && <div className="mt-2"><ErrorBar>{err}</ErrorBar></div>}
        {msg && <p className="mt-2 text-sm text-slate-700" role="status">{msg}</p>}
        {last && !msg && <p className="mt-2 text-sm text-slate-600">Last run {when(last.finishedAt || last.startedAt)}: {last.error ? `it failed (${last.error}).` : lotRunMessage(last, nameOf)}</p>}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <h3 className="text-sm font-bold text-slate-900">Neighborhoods</h3>
          <button type="button" className={BTN} onClick={() => {
            const p = normalizePocket({ id: `n-${Date.now().toString(36)}`, name: `Neighborhood ${f.pockets.length + 1}` }, f.pockets.length);
            set({ pockets: [...f.pockets, p] }); setOpen(p.id);
          }}><Plus className="h-3.5 w-3.5" /> Add a neighborhood</button>
        </div>
        {f.pockets.length === 0 && <p className="px-4 pb-4 text-sm text-slate-600">None yet. Add one around a street where new $3M+ houses have sold on big lots, then press Suggest from Zillow to fill in its numbers.</p>}
        <ul className="divide-y divide-slate-200 border-t border-slate-200">
          {f.pockets.map((p, i) => {
            const found = info?.counts?.[p.id]?.total || 0;
            const editing = open === p.id;
            return (
              <li key={p.id}>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
                  <label className="inline-flex items-center gap-1.5 text-slate-700"><input type="checkbox" checked={p.enabled} aria-label={`${p.name}: on`} onChange={(e) => setPocket(i, { ...p, enabled: e.target.checked })} /> On</label>
                  <span className="flex-1 font-semibold text-slate-900 sm:w-36 sm:flex-none">{p.name}</span>
                  <span className="order-2 basis-full text-slate-600 sm:order-none sm:min-w-0 sm:flex-1 sm:basis-48">{p.address || "No address yet"}</span>
                  <span className="order-3 tabular-nums text-slate-600 sm:order-none sm:w-36">{p.bandLo > 0 ? `${money(p.bandLo)} to ${money(p.bandHi)}` : "No price band"}</span>
                  <span className="order-4 tabular-nums text-slate-600 sm:order-none sm:w-32">{n_(found, "owner")} found</span>
                  <button type="button" className={`${BTN} order-1 sm:order-none`} aria-expanded={editing} aria-label={`${editing ? "Close" : "Edit"} ${p.name}`} onClick={() => setOpen(editing ? "" : p.id)}>{editing ? "Close" : "Edit"}</button>
                </div>
                {editing && <PocketCard p={p} counts={info?.counts?.[p.id]} canSuggest={Boolean(sw.apifyToken)} onChange={(next) => setPocket(i, next)}
                  onRemove={() => { set({ pockets: f.pockets.filter((_, j) => j !== i) }); setOpen(""); }} />}
              </li>
            );
          })}
        </ul>
      </section>

      <details className="rounded-xl border border-slate-200 bg-white">
        <summary className="cursor-pointer select-none px-4 py-3 text-sm font-bold text-slate-900 hover:bg-slate-50">Advanced
          <span className="ml-2 font-normal text-slate-600">when it runs, what owners and builders are told, daily limits</span></summary>
        <div className="space-y-5 border-t border-slate-200 p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {check("enabled", "Run every weekday at 10am")}
            {check("dryRun", "Test runs only", "Says who it would look up and text. Spends nothing, adds nobody, texts nobody.")}
            {check("countyBuilders", "Also find builders in King County deeds", "The companies that bought a lot here, before the finished house sells. Free.")}
            <label className={LABEL}>Where the lots come from
              <select className={INPUT} value={f.parcelSource || "county"} onChange={(e) => set({ parcelSource: e.target.value })}>
                <option value="county">King County records (free, King County only)</option>
                <option value="realestateapi">RealEstateAPI (paid)</option>
              </select>
            </label>
            <label className={LABEL}>When an owner writes back
              <select className={INPUT} value={f.bot} onChange={(e) => set({ bot: e.target.value })}>
                <option value="draft">The bot drafts a reply, you send it</option>
                <option value="send">The bot answers by itself, under the rules for agents</option>
                <option value="off">No draft: you write it</option>
              </select>
            </label>
          </div>

          <fieldset className="space-y-3 border-t border-slate-200 pt-4">
            <legend className="float-left mb-1 w-full text-sm font-bold text-slate-900">Owner texts</legend>
            {!ownersOn && <p className="clear-both text-sm text-slate-600">Owner texts are paused. These apply only once they are on again; saving here doesn't turn them on.</p>}
            <div className="clear-both grid gap-3 sm:grid-cols-2">
              {check("autoSend", "Owner texts send themselves", "Off: each one waits for your Send.")}
              {check("textDncCells", "Text owners on the do-not-call list", "Never a litigator, a landline or someone who said stop.")}
              {check("quoteZestimate", "Quote the Zestimate in the follow-up", "Only when it is at or under 90% of the county's land value. Never in the first text.")}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {num("dailyNew", "Owners texted a day (0 = no limit)", 0, 100000)}
              {num("traceDailyCap", "Cell lookups a day, about 10¢ each (0 = no limit)", 0, 100000)}
              {num("followUpDays", "Follow-up, days after the first text", 0, 14)}
            </div>
          </fieldset>

          <div className="grid gap-3 border-t border-slate-200 pt-4 sm:grid-cols-2">
            <p className="text-xs text-slate-600 sm:col-span-2">What the bot knows when it writes to them. Blank uses the built-in words. It never names a price either way.</p>
            <label className={LABEL}>Your words for owners
              <textarea className={INPUT} rows={4} value={f.ownerPlaybook} placeholder={OWNER_PLAYBOOK.slice(0, 220) + "…"} onChange={(e) => set({ ownerPlaybook: e.target.value })} />
            </label>
            <label className={LABEL}>Your words for builders
              <textarea className={INPUT} rows={4} value={f.builderPlaybook} placeholder={BUILDER_PLAYBOOK.slice(0, 220) + "…"} onChange={(e) => set({ builderPlaybook: e.target.value })} />
            </label>
          </div>
        </div>
      </details>

      {owners.length > 0 && (
        <details className="rounded-xl border border-slate-200 bg-white">
          <summary className="cursor-pointer select-none px-4 py-3 text-sm font-bold text-slate-900 hover:bg-slate-50">Owners found
            <span className="ml-2 font-normal text-slate-600">{owners.length >= 300 ? "the latest 300" : owners.length}</span></summary>
          <div className="overflow-x-auto border-t border-slate-200 p-4">
            <table className="w-full min-w-[44rem] text-sm">
              <thead><tr className="text-left text-xs font-semibold text-slate-600">
                <th className="pb-1 pr-2">House</th><th className="pb-1 pr-2">Built</th><th className="pb-1 pr-2">Lot, sqft</th><th className="pb-1 pr-2">Owner</th><th className="pb-1 pr-2">Cell</th><th className="pb-1 pr-2">Status</th><th><span className="sr-only">Action</span></th>
              </tr></thead>
              <tbody>
                {owners.map((o) => {
                  const d = o.doc || {};
                  const cell = (d.phones || []).find((p) => p.type === "mobile" && !p.dnc && !p.litigator);
                  return (
                    <tr key={o.ownerKey} className="border-t border-slate-100">
                      <td className="py-1 pr-2">{d.house?.street}{d.house?.city ? `, ${d.house.city}` : ""}</td>
                      <td className="py-1 pr-2 tabular-nums">{d.yearBuilt || "—"}</td>
                      <td className="py-1 pr-2 tabular-nums">{d.lotSqft ? d.lotSqft.toLocaleString("en-US") : "—"}</td>
                      <td className="py-1 pr-2">{d.company || [d.first, d.last].filter(Boolean).join(" ") || "—"}</td>
                      <td className="py-1 pr-2 tabular-nums">{cell ? cell.number : d.whyNoPhone || "—"}</td>
                      <td className="py-1 pr-2">{STATUS_LABEL[o.status] || o.status}</td>
                      <td className="py-1 text-right">
                        {o.status !== "do_not_contact" && o.status !== "imported" && (
                          <button type="button" className="text-xs text-slate-600 underline hover:text-red-700" onClick={() => mark(o.ownerKey, "do_not_contact")}>Do not contact</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}

      <SaveBar dirty={dirty} saving={busy === "save"} saved={saved} error={saveErr} onSave={save} />
    </div>
  );
}
