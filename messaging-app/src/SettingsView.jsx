// SettingsView.jsx — location-wide calculation defaults and the company info
// printed on every offer document. Saved server-side per location.

import React, { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronUp, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { DEFAULT_OFFER_SETTINGS, effectiveSettings } from "@shared/offer-calc.js";
import {
  CONTRACT_TOKENS, DEFAULT_CONTRACT_CLAUSES,
  ASSIGNMENT_TOKENS, DEFAULT_ASSIGNMENT_CLAUSES,
} from "@shared/contract-template.js";
import { getBuyerPulse, runBuyerPulse, sampleBuyerPulse, getAgentPulse, sampleAgentPulse, sampleFirstTexts, leaveTierDrips, getLeaveTierDrips, getCompBookmarklet, getUnderwrites, listPipelines, listWorkflows, migratePipeline, regenerateCompToken, runGhlMirror, saveSettings, testSlack, uploadPsaExhibit } from "./api.js";
import { ACQ_LANES, ACQ_TERMINAL, DISPO_STAGES, TIER_KEYS } from "@shared/ghl-mirror.js";
import { LINE_TARGET_DEFAULTS, normalizeLineTargets } from "@shared/line.js";
import { normalizeDesk } from "@shared/call-list.js";
import { workflowIdFrom } from "@shared/ghl-calls.js";
import { normalizeSlack, slackChannelId, slackUserId, SLACK_STREAMS, SLACK_STREAM_LABEL, SLACK_CHANNEL_HINT } from "@shared/slack-notify.js";
import { UNDERWRITE_CHECKS_DEFAULTS, normalizeUnderwriteChecks } from "@shared/underwrite-checks.js";
import { normalizeTierOne } from "@shared/tier-one.js";
import { normalizeGhlStages } from "@shared/ghl-stages.js";
import { normalizeOpener } from "@shared/outreach-opener.js";
import { tierDrips } from "@shared/agent-pulse.js";
import FieldsManager from "./FieldsManager.jsx";
import EnrichSweep from "./EnrichSweep.jsx";
import ContactBackfill from "./ContactBackfill.jsx";

const INPUT_CLS =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none";

// Thousands separators as you type (dollar fields only — save() strips them).
const fmtTyped = (v) => {
  const d = String(v).replace(/[^\d]/g, "");
  return d ? Number(d).toLocaleString("en-US") : "";
};

// RentCast's property types (mirrors PROPERTY_TYPES in ghl-broker/outreach-sweep.js),
// less Manufactured: we don't buy mobile homes (Matt, 2026-10-13).
const OUTREACH_PROPERTY_TYPES = ["Single Family", "Multi-Family", "Townhouse", "Condo", "Apartment", "Land"];
const OUTREACH_DEFAULT_TYPES = ["Single Family"];

// A GHL workflow by name, or a pasted id/builder URL when the list can't load
// (the token lacks workflows.readonly).
function WorkflowPick({ label, value, onChange, workflows, hint, className = "" }) {
  const list = workflows?.list || [];
  const known = !value || list.some((w) => w.id === value);
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      {list.length ? (
        <select className={INPUT_CLS} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">— pick a workflow —</option>
          {!known && <option value={value}>{value}</option>}
          {list.map((w) => <option key={w.id} value={w.id}>{w.name}{w.status && w.status !== "published" ? ` (${w.status})` : ""}</option>)}
        </select>
      ) : (
        <input className={INPUT_CLS} value={value} onChange={(e) => onChange(e.target.value)} placeholder="paste the workflow's URL or id" />
      )}
      {(hint || workflows?.error) && <span className="mt-1 block text-xs text-slate-500">{workflows?.error || hint}</span>}
    </label>
  );
}

// Who today's pulse check would go to, without touching anybody: a dry run.
function BuyerPulsePreview() {
  const [state, setState] = useState({ busy: false, error: "", status: null, job: null });
  const preview = async () => {
    setState((s) => ({ ...s, busy: true, error: "" }));
    try {
      await runBuyerPulse({ dryRun: true });
      let status = null;
      for (let i = 0; i < 20; i++) {
        status = await getBuyerPulse();
        if (status?.job && status.job.status !== "running") break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      setState({ busy: false, error: status?.job?.error || "", status, job: status?.job || null });
    } catch (e) { setState((s) => ({ ...s, busy: false, error: e.message || "preview failed" })); }
  };
  const c = state.status?.counts;
  const clue = (k) => [k.dealsSent ? `${k.dealsSent} deal${k.dealsSent === 1 ? "" : "s"} sent` : "no deals sent",
    k.lastHouse?.street ? `last house ${k.lastHouse.street} (${k.lastHouse.how})` : "",
    k.lastBuyCity ? `bought in ${k.lastBuyCity}${k.lastBuyYear ? ` ${k.lastBuyYear}` : ""}` : "",
    k.buyBox ? "buy box on file" : "", k.missing?.length && k.missing.length < 4 ? `asks for ${k.missing[0]}` : ""].filter(Boolean).join(" · ");
  const groupWord = { conversed: "talked before", after_deal: "never answered a deal", friend: "bought from us", quiet: "never replied" };
  return (
    <div>
      <button type="button" onClick={preview} disabled={state.busy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50">
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Preview who today's would go to
      </button>
      <span className="ml-2 text-xs text-slate-500">Uses the saved settings. Nothing is drafted or sent.</span>
      {state.error ? <p className="mt-2 text-xs text-red-600">{state.error}</p> : null}
      {c ? (
        <p className="mt-2 text-xs text-slate-600">
          {c.eligible.toLocaleString()} of {c.pool.toLocaleString()} buyers are eligible today — {(c.afterDeal || 0).toLocaleString()} never answered a deal we sent, {c.quiet.toLocaleString()} never wrote back, {c.conversed.toLocaleString()} you've talked with.
          Left out: {c.recentlyTexted} texted recently, {c.pulsedRecently} already checked in with, {c.onDeal} on a live deal, {c.noPhone} no phone, {c.blocked} opted out.
        </p>
      ) : null}
      {state.job?.results?.length ? (
        <ul className="mt-2 space-y-0.5 text-xs text-slate-600">
          {state.job.results.map((r) => (
            <li key={r.contactId}><span className="font-medium text-slate-800">{r.name || r.contactId}</span> · {groupWord[r.group] || "never replied"} · {clue(r.clues || {})}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// The agent check-in's plan for today, straight from the broker: who, why,
// and who it left alone. Nothing is drafted or sent.
const PULSE_REASON_WORDS = { fresh_listing: "their new listing", our_house: "the house they had with us", general: "anything coming up" };
function AgentPulsePreview() {
  const [state, setState] = useState({ busy: false, error: "", plan: null });
  const preview = async () => {
    setState((s) => ({ ...s, busy: true, error: "" }));
    try { setState({ busy: false, error: "", plan: await getAgentPulse() }); }
    catch (e) { setState((s) => ({ ...s, busy: false, error: e.message || "preview failed" })); }
  };
  const c = state.plan?.counts;
  const owned = c ? Object.values(c.owned || {}).reduce((a, b) => a + b, 0) : 0;
  const stopped = c ? Object.values(c.stopped || {}).reduce((a, b) => a + b, 0) : 0;
  return (
    <div>
      <button type="button" onClick={preview} disabled={state.busy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50">
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Preview today's check-ins
      </button>
      <span className="ml-2 text-xs text-slate-500">Uses the saved settings. Nothing is drafted or sent.</span>
      {state.error ? <p className="mt-2 text-xs text-red-600">{state.error}</p> : null}
      {c ? (
        <p className="mt-2 text-xs text-slate-600">
          {c.pool.toLocaleString()} agents: {c.bySegment.partner} you've done business with, {(c.bySegment.source || 0).toLocaleString()} who've brought us a house, {c.bySegment.engaged.toLocaleString()} who've written back, {c.bySegment.cold.toLocaleString()} who never have.
          {" "}Due today: {c.due.fresh_listing} about a new listing, {c.due.our_house} about a house they had with us, {c.due.general} just checking in{c.dueNoSeat ? ` (${c.dueNoSeat} wait for a seat)` : ""}.
          {" "}Left alone: {owned.toLocaleString()} another clock has, {c.notDue.toLocaleString()} not due, {stopped} stopped, {c.coldDropped} gone quiet for good.
          {c.coverage?.pool ? ` ${Math.round((c.coverage.touched / c.coverage.pool) * 100)}% of the agents who've written back heard from us in the window.` : ""}
        </p>
      ) : null}
      {state.plan?.picks?.length ? (
        <ul className="mt-2 space-y-0.5 text-xs text-slate-600">
          {state.plan.picks.map((p) => (
            <li key={p.contactId}><span className="font-medium text-slate-800">{p.name || p.contactId}</span> · {p.segment} · {PULSE_REASON_WORDS[p.reason] || p.reason}{p.address ? ` (${p.address})` : ""}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// A few check-ins drafted from real threads with the saved settings, so the
// voice can be read before anything is switched on. Nothing saved or sent.
// A few pulse checks written now from real threads, never sent (2026-10-05).
function BuyerPulseSamples() {
  const [state, setState] = useState({ busy: false, error: "", previews: null });
  const run = async () => {
    setState({ busy: true, error: "", previews: null });
    try { const r = await sampleBuyerPulse(3); setState({ busy: false, error: "", previews: r.previews || [] }); }
    catch (e) { setState({ busy: false, error: e.message || "couldn't write samples", previews: null }); }
  };
  const groupWord = { conversed: "talked before", after_deal: "never answered a deal", friend: "bought from us", quiet: "never replied" };
  return (
    <div>
      <button type="button" onClick={run} disabled={state.busy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50">
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Write 3 sample pulse checks
      </button>
      <span className="ml-2 text-xs text-slate-500">From the next buyers' real threads, with the saved settings. Nothing is saved or sent; a few cents of AI.</span>
      {state.error ? <p className="mt-2 text-xs text-red-600">{state.error}</p> : null}
      {state.previews && !state.previews.length ? <p className="mt-2 text-xs text-slate-500">Nobody is due a pulse check right now.</p> : null}
      {state.previews?.length ? (
        <ul className="mt-2 space-y-2">
          {state.previews.map((p) => (
            <li key={p.contactId} className="rounded-lg border border-slate-200 p-2 text-sm">
              <div className="text-xs text-slate-500">{p.name || p.contactId} · {groupWord[p.group] || p.group}{p.clues?.lastHouse?.street ? ` · last house ${p.clues.lastHouse.street}` : ""}</div>
              {p.skipped ? <div className="text-xs text-amber-700">Wouldn't be drafted: {p.skipped}</div>
                : <div className="mt-1 whitespace-pre-wrap text-slate-800">{p.reply}</div>}
              {p.held ? <div className="mt-1 text-xs text-amber-700">Would wait for you: {(p.flags || []).join("; ")}</div> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function AgentPulseSamples() {
  const [state, setState] = useState({ busy: false, error: "", previews: null });
  const run = async () => {
    setState({ busy: true, error: "", previews: null });
    try { const r = await sampleAgentPulse(3); setState({ busy: false, error: "", previews: r.previews || [] }); }
    catch (e) { setState({ busy: false, error: e.message || "couldn't write samples", previews: null }); }
  };
  return (
    <div>
      <button type="button" onClick={run} disabled={state.busy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50">
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Write 3 sample check-ins
      </button>
      <span className="ml-2 text-xs text-slate-500">From the next agents' real threads, with the saved settings. Nothing is saved or sent; a few cents of AI.</span>
      {state.error ? <p className="mt-2 text-xs text-red-600">{state.error}</p> : null}
      {state.previews && !state.previews.length ? <p className="mt-2 text-xs text-slate-500">Nobody is due a check-in right now.</p> : null}
      {state.previews?.length ? (
        <ul className="mt-2 space-y-2">
          {state.previews.map((p) => (
            <li key={p.contactId} className="rounded-lg border border-slate-200 p-2 text-sm">
              <div className="text-xs text-slate-500">{p.name || p.contactId} · {p.segment} · {PULSE_REASON_WORDS[p.reason] || p.reason}{p.street ? ` (${p.street})` : ""}</div>
              {p.skipped ? <div className="text-xs text-amber-700">Wouldn't be drafted: {p.skipped}</div>
                : <div className="mt-1 whitespace-pre-wrap text-slate-800">{p.reply}</div>}
              {p.held ? <div className="mt-1 text-xs text-amber-700">Would wait for you: {(p.flags || []).join("; ")}</div> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// The first text to new agents, drafted for the next few the sweep could pick
// with the saved examples — read before the morning run. Nothing saved or sent.
function FirstTextSamples() {
  const [state, setState] = useState({ busy: false, error: "", previews: null });
  const run = async () => {
    setState({ busy: true, error: "", previews: null });
    try { const r = await sampleFirstTexts(3); setState({ busy: false, error: "", previews: r.previews || [] }); }
    catch (e) { setState({ busy: false, error: e.message || "couldn't write samples", previews: null }); }
  };
  return (
    <div className="mt-2">
      <button type="button" onClick={run} disabled={state.busy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50">
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Write 3 sample first texts
      </button>
      <span className="ml-2 text-xs text-slate-500">For agents the next run could pick, with the saved examples (save first). Nothing is saved or sent.</span>
      {state.error ? <p className="mt-2 text-xs text-red-600">{state.error}</p> : null}
      {state.previews && !state.previews.length ? <p className="mt-2 text-xs text-slate-500">No new agents waiting in the autopilot batches. Run a sweep preview first.</p> : null}
      {state.previews?.length ? (
        <ul className="mt-2 space-y-2">
          {state.previews.map((p) => (
            <li key={p.agentKey} className="rounded-lg border border-slate-200 p-2 text-sm">
              <div className="text-xs text-slate-500">{p.name || p.agentKey}{p.street ? ` · ${p.street}` : ""}{p.county ? ` · ${p.county} County` : ""}{p.chars ? ` · ${p.chars} chars + GHL's two lines` : ""}</div>
              {p.skipped ? <div className="text-xs text-amber-700">Wouldn't be drafted: {p.skipped}</div>
                : <div className="mt-1 whitespace-pre-wrap text-slate-800">{p.reply}<span className="text-slate-400">{"\n"}Thanks, Matt{"\n"}No worries if not can stop</span></div>}
              {p.held ? <div className="mt-1 text-xs text-amber-700">Would wait for you: {(p.flags || []).join("; ")}</div> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// The GHL drips the check-in replaces. By default the published "tier …
// nurture" workflow GHL starts by itself when an agent's card moves to Tier 2
// or 3 (shared/agent-pulse.js tierDrips) — never TIER 1/2/3, which move the
// card. While it's on, anyone it checks in with is taken out of these first;
// the button takes everyone tagged tier-2/tier-3 out at once.
function TierDripsCleanup({ pulseOn, pulse = {}, onPick }) {
  const [wf, setWf] = useState({ list: null, error: "" });
  useEffect(() => {
    listWorkflows().then((r) => setWf({ list: r.workflows || [], error: r.error || "" }))
      .catch((e) => setWf({ list: [], error: e.message || "couldn't read GHL's workflows" }));
  }, []);
  const [state, setState] = useState({ busy: false, error: "", job: null });
  const chosen = new Set(wf.list ? tierDrips({ pulse, workflows: wf.list }).map((d) => d.id) : []);
  const candidates = (wf.list || []).filter((w) => chosen.has(w.id) || (/nurture/i.test(w.name) && !/dispo/i.test(w.name) && String(w.status).toLowerCase() !== "draft"));
  const toggle = (id) => { const next = new Set(chosen); if (next.has(id)) next.delete(id); else next.add(id); onPick?.([...next]); };
  const poll = async (job) => {
    let j = job;
    for (let i = 0; i < 400 && j?.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      j = (await getLeaveTierDrips()).job || j;
      setState((s) => ({ ...s, job: j }));
    }
    setState((s) => ({ ...s, busy: false }));
  };
  const start = async (dryRun) => {
    if (!dryRun && !window.confirm(`Take all ${state.job?.tagged ?? ""} agents tagged tier-2/tier-3 out of ${(state.job?.drips || []).map((d) => d.name || d.id).join(" and ")}? The check-in keeps in touch with them from here.`)) return;
    setState({ busy: true, error: "", job: null });
    try { const r = await leaveTierDrips({ dryRun }); setState((s) => ({ ...s, job: r.job })); await poll(r.job); }
    catch (e) { setState({ busy: false, error: e.message || "failed", job: null }); }
  };
  const j = state.job;
  return (
    <div className="rounded-lg bg-slate-50 p-2">
      <div className="text-xs font-semibold text-slate-700">Replaces these GHL check-in drips</div>
      <p className="mt-0.5 text-xs text-slate-500">
        GHL starts them by itself when an agent's card moves to Tier 2 or 3, so switch them to Draft in GHL the same day you turn this on.
        While this is on, anyone it checks in with is taken out of them first. TIER 1/2/3 keep running — they move the card.
      </p>
      {wf.list === null ? <p className="mt-1 text-xs text-slate-400">Reading GHL's workflows…</p>
        : wf.error ? <p className="mt-1 text-xs text-amber-700">Couldn't read GHL's workflows: {wf.error}</p>
        : candidates.length ? (
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {candidates.map((w) => (
              <label key={w.id} className="flex items-center gap-1.5 text-xs text-slate-700">
                <input type="checkbox" checked={chosen.has(w.id)} onChange={() => toggle(w.id)} /> {w.name}
              </label>
            ))}
          </div>
        ) : <p className="mt-1 text-xs text-slate-500">No nurture workflow found in GHL.</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => start(true)} disabled={state.busy || !chosen.size}
          className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-white disabled:opacity-50">Count who's in them</button>
        <button type="button" onClick={() => start(false)} disabled={state.busy || !pulseOn || !(j?.dryRun && j?.status === "done")}
          title={!pulseOn ? "Turn the check-in on and save first, so nobody is left without one" : "Count first"}
          className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-white disabled:opacity-50">Take everyone out now</button>
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" /> : null}
      </div>
      <p className="mt-1 text-xs text-slate-400">Save your picks first; the buttons use the saved settings.</p>
      {state.error ? <p className="mt-1 text-xs text-red-600">{state.error}</p> : null}
      {j ? (
        <p className="mt-1 text-xs text-slate-600">
          {(j.drips || []).map((d) => d.name || d.id).join(" and ")}{j.drips?.length ? ": " : ""}{j.tagged.toLocaleString()} agents tagged tier-2/tier-3{j.truncated ? " (the GHL search was cut off; run it again after)" : ""}.
          {!j.dryRun ? ` ${j.status === "running" ? `Taking them out… ${j.done} of ${j.tagged}` : `Done: ${j.removed} taken out, ${j.notIn} weren't in one${j.failed ? `, ${j.failed} failed` : ""}.`}` : ""}
          {j.error ? <span className="text-red-600"> {j.error}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

function Num({ label, value, onChange, suffix, money }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
        {label}{suffix ? ` (${suffix})` : ""}
      </span>
      <input className={INPUT_CLS} inputMode={money ? "numeric" : "decimal"}
        value={money ? fmtTyped(value) : value}
        onChange={(e) => onChange(money ? fmtTyped(e.target.value) : e.target.value)} />
    </label>
  );
}

// A key field: blank on load, "set · ends abcd" as the placeholder when one
// is stored, and a blank on save means "keep what's there".
function Secret({ label, value, onChange, placeholder, secret }) {
  return <Txt label={label} value={value} onChange={onChange} placeholder={secret?.set ? `set · ends ${secret.last4} — leave blank to keep, paste to replace` : placeholder} />;
}

function Txt({ label, value, onChange, placeholder }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <input className={INPUT_CLS} value={value} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

// One standing PSA exhibit — the earnest money check copy or the proof-of-funds
// letter. Either upload a file (stored server-side, content-addressed, and the
// URL comes back) or paste a URL you already host. Blank is a valid answer: the
// agreement then drops both the exhibit page AND every reference to it, so it
// never cites something that isn't in the envelope.
function ExhibitField({ label, kind, value, onChange, hint }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = ""; // let the same file be re-picked after a failure
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      const dataUri = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result));
        fr.onerror = () => reject(new Error("couldn't read that file"));
        fr.readAsDataURL(file);
      });
      const r = await uploadPsaExhibit(kind, dataUri);
      onChange(r.url);
    } catch (err) { setError(err.message); }
    setBusy(false);
  }

  return (
    <div>
      <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <div className="flex gap-2">
        <input className={INPUT_CLS} value={value || ""} placeholder="https://… or upload a file"
          onChange={(e) => onChange(e.target.value)} />
        <label className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-sm font-semibold ${
          busy ? "opacity-60" : "hover:bg-slate-50"}`}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} File
          <input type="file" className="hidden" accept="application/pdf,image/jpeg,image/png"
            disabled={busy} onChange={pick} />
        </label>
      </div>
      {error && <div className="mt-1 text-xs text-red-600">{error}</div>}
      {hint && !error && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

// Hex color with a live swatch. The broker's brandFrom() validates against this
// same pattern and falls back to the system default, so a malformed value
// degrades the header rather than breaking it — the swatch just goes blank.
const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;

function Hex({ label, value, onChange, placeholder }) {
  const v = String(value || "");
  const ok = HEX_RE.test(v);
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <div className="flex items-center gap-2">
        <span className="h-[38px] w-[38px] shrink-0 rounded-lg border border-slate-300"
          style={ok ? { background: v } : undefined}
          title={ok ? v : `Not a hex color — investor pages fall back to ${placeholder}`} />
        <input className={INPUT_CLS} value={v} placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)} />
      </div>
    </label>
  );
}

// Nav links across the top of every investor page. The first one is the
// wordmark's home link; the rest render as nav, and any marked CTA becomes a
// filled button that survives on phones (the plain links hide under 640px).
// The broker keeps the first 6 that have both a label and an http(s) URL.
const MAX_BRAND_LINKS = 6;

function BrandLinksEditor({ value, onChange }) {
  const list = Array.isArray(value) ? value : [];
  const mutate = (fn) => onChange(fn(list.map((l) => ({ ...l }))));
  const patch = (i, k) => (e) => mutate((l) => { l[i] = { ...l[i], [k]: e.target.value }; return l; });
  const toggleCta = (i) => mutate((l) => { l[i] = { ...l[i], cta: !l[i].cta }; return l; });
  const remove = (i) => mutate((l) => l.filter((_, x) => x !== i));
  const add = () => mutate((l) => [...l, { label: "", url: "", cta: false }]);
  return (
    <>
      {list.map((l, i) => (
        <div key={i} className="mb-2 flex items-center gap-2">
          <span className="w-14 shrink-0 text-right text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            {i === 0 ? "Home" : `Link ${i}`}
          </span>
          <input className={INPUT_CLS} value={l.label || ""} onChange={patch(i, "label")} placeholder="Label" />
          <input className={INPUT_CLS} value={l.url || ""} onChange={patch(i, "url")}
            placeholder="https://shepflips.com" />
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-semibold text-slate-600"
            title="Render as a filled button. Stays visible on phones when the other nav links hide.">
            <input type="checkbox" className="cursor-pointer" checked={Boolean(l.cta)}
              onChange={() => toggleCta(i)} disabled={i === 0} />
            CTA
          </label>
          <button type="button" onClick={() => remove(i)}
            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Remove link">
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      <button type="button" onClick={add} disabled={list.length >= MAX_BRAND_LINKS}
        className="mt-1 flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold hover:bg-slate-50 disabled:opacity-40"
        title={list.length >= MAX_BRAND_LINKS ? `${MAX_BRAND_LINKS} links is the maximum` : ""}>
        <Plus size={14} /> Add link
      </button>
    </>
  );
}

// Clause-template editor shared by the Purchase & Sale and Assignment contract
// sections. `value` is the saved override ([{id, title, body}] or null/empty
// for the built-in defaults); the first edit materializes a copy via onChange;
// Reset passes null back.
function ClauseEditor({ value, defaults, tokens, onChange }) {
  const list = Array.isArray(value) && value.length ? value : defaults;
  const isDefault = !Array.isArray(value) || !value.length;
  const mutate = (fn) => onChange(fn(list.map((c) => ({ ...c }))));
  const patchClause = (i, k) => (e) => mutate((l) => { l[i] = { ...l[i], [k]: e.target.value }; return l; });
  const moveClause = (i, dir) => mutate((l) => {
    const j = i + dir;
    if (j < 0 || j >= l.length) return l;
    [l[i], l[j]] = [l[j], l[i]];
    return l;
  });
  const removeClause = (i) => mutate((l) => l.filter((_, x) => x !== i));
  const addClause = () => mutate((l) => [...l, { id: `c-${Date.now()}`, title: "", body: "" }]);
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {tokens.map((t) => (
          <span key={t.key} className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-600"
            title={`${t.label} — filled from the contract form; empty prints a blank line`}>
            {`{{${t.key}}}`}
          </span>
        ))}
      </div>
      {list.map((c, i) => (
        <div key={c.id || i} className="mb-2 rounded-lg border border-slate-200 p-2.5">
          <div className="mb-2 flex items-center gap-2">
            <span className="w-6 shrink-0 text-right text-xs font-bold text-slate-400">{i + 1}.</span>
            <input className={INPUT_CLS} value={c.title} onChange={patchClause(i, "title")} placeholder="Clause title" />
            <button type="button" onClick={() => moveClause(i, -1)} disabled={i === 0}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 disabled:opacity-30" title="Move up">
              <ChevronUp size={15} />
            </button>
            <button type="button" onClick={() => moveClause(i, 1)} disabled={i === list.length - 1}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 disabled:opacity-30" title="Move down">
              <ChevronDown size={15} />
            </button>
            <button type="button" onClick={() => removeClause(i)}
              className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Remove clause">
              <Trash2 size={15} />
            </button>
          </div>
          <textarea rows={3} className={INPUT_CLS} value={c.body} onChange={patchClause(i, "body")}
            placeholder="Clause text — use {{tokens}} for the fill-in fields" />
        </div>
      ))}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={addClause}
          className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold hover:bg-slate-50">
          <Plus size={14} /> Add clause
        </button>
        <button type="button" onClick={() => onChange(null)} disabled={isDefault}
          className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold hover:bg-slate-50 disabled:opacity-40"
          title="Discard edits and go back to the built-in wholesale-friendly language">
          <RotateCcw size={14} /> Reset to default language
        </button>
      </div>
    </>
  );
}

// The form as it is saved: numbers typed with commas read as numbers, and the
// nested sections through their own normalizers. Pure, so the copy the form
// loaded can be cleaned the same way and the broker sees only real edits.
export function cleanSettingsForm(form) {
  // Coerce numerics (stripping comma formatting); anything unparseable
  // falls back to the default.
  const coerce = (obj, defaults) => {
    const out = { ...obj };
    for (const k of Object.keys(defaults)) {
      if (typeof defaults[k] === "number") {
        const n = Number(String(out[k]).replace(/[$,\s]/g, ""));
        out[k] = Number.isFinite(n) ? n : defaults[k];
      }
    }
    return out;
  };
  const clean = coerce(form, DEFAULT_OFFER_SETTINGS);
  // settings.psa is a nested blob with its own day counts — the top-level
  // walk above never reaches them, and a string "10" would come back from
  // the server as a string forever.
  clean.psa = coerce(form.psa || {}, DEFAULT_OFFER_SETTINGS.psa);
  if (form.outreachAutopilot) {
    const pulse = form.outreachAutopilot.pulse;
    clean.outreachAutopilot = { ...form.outreachAutopilot, dailyCap: String(form.outreachAutopilot.dailyCap).trim() === "0" ? 0 : Number(form.outreachAutopilot.dailyCap) || 12, followUpDays: Number(form.outreachAutopilot.followUpDays) || 14,
      turnkeyShare: Math.min(100, Math.max(0, Number(form.outreachAutopilot.turnkeyShare) || 0)),
      ...(form.outreachAutopilot.opener ? { opener: normalizeOpener(form.outreachAutopilot.opener) } : {}),
      ...(pulse ? { pulse: { ...pulse, dailyCap: pulse.dailyCap === "" || pulse.dailyCap == null || !Number.isFinite(Number(pulse.dailyCap)) ? 20 : Number(pulse.dailyCap), everyDays: Number(pulse.everyDays) || 21, coldEveryDays: Number(pulse.coldEveryDays) || 60,
        coldMaxUnanswered: Number(pulse.coldMaxUnanswered) || 3, engagedMaxUnanswered: pulse.engagedMaxUnanswered === "" || pulse.engagedMaxUnanswered == null ? 6 : Number(pulse.engagedMaxUnanswered) } } : {}) };
  }
  if (form.dispoAutopilot) clean.dispoAutopilot = { ...form.dispoAutopilot, ...Object.fromEntries(["spreadSec"].filter((k) => form.dispoAutopilot[k] != null).map((k) => [k, Number(form.dispoAutopilot[k])])) };
  if (form.underwriteChecks) clean.underwriteChecks = normalizeUnderwriteChecks(form.underwriteChecks);
  if (form.lineTargets) clean.lineTargets = normalizeLineTargets(Object.fromEntries(Object.entries(form.lineTargets).map(([k, v]) => [k, typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : v])));
  if (form.desk) clean.desk = normalizeDesk(form.desk);
  if (form.tierOne) clean.tierOne = normalizeTierOne(form.tierOne);
  if (form.ghlStages) clean.ghlStages = normalizeGhlStages(form.ghlStages);
  if (clean.dispoAutopilot?.touchBudget) clean.dispoAutopilot.touchBudget = { ...clean.dispoAutopilot.touchBudget, ...Object.fromEntries(["quietPerWeek", "talkingPerWeek", "talkingDays", "bundleMax"].filter((k) => clean.dispoAutopilot.touchBudget[k] != null).map((k) => [k, Number(clean.dispoAutopilot.touchBudget[k])])) };
  if (clean.dispoAutopilot?.pulse) clean.dispoAutopilot.pulse = { ...clean.dispoAutopilot.pulse, ...Object.fromEntries(["dailyCap", "everyDays", "quietDays", "conversedShare", "quietEveryDays", "afterDealDays"].filter((k) => clean.dispoAutopilot.pulse[k] != null && clean.dispoAutopilot.pulse[k] !== "").map((k) => [k, Number(clean.dispoAutopilot.pulse[k])])) };
  return clean;
}

// mode: "offers" shows everything; "outreach" (the standalone Agent Outreach
// site) shows only the RentCast section — same per-location settings blob
// underneath, so saves from either site merge safely via the full form state.
// Whether the app prices houses by itself (shared/offer-calc.js autoPricingOn).
// The broker stamps when it was turned on; older houses keep waiting for a person.
export function AutoPricingRow({ value, saved, onChange }) {
  const on = value?.enabled === true;
  const unsaved = on !== (saved?.enabled === true);
  const flip = () => {
    if (!on && !window.confirm("Turn automatic pricing on?\n\nHouses agents name from now on are priced by the app, and a number it is sure of can be texted to the agent before you see it. Each house costs about $0.43 to $3 in lookups. Houses already on your list still wait for you.")) return;
    onChange({ ...(value || {}), enabled: !on });
  };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-slate-200 p-3 text-sm">
      <p className="min-w-0 flex-1 basis-64">
        <b>Automatic pricing: {on ? "On." : "Off."}</b> {on ? "The app prices houses that came in after you turned it on." : "You price every house."}
        {unsaved && <span className="block text-xs text-slate-600">Not saved yet. Press Save settings to {on ? "turn it on" : "turn it off"}.</span>}
        {!on && !unsaved && <span className="block text-xs text-slate-600">A house an agent names goes on your list to price. The choices below apply only when this is on.</span>}
      </p>
      <button type="button" onClick={flip} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold hover:bg-slate-50">
        {on ? "Turn off" : "Turn on"}
      </button>
    </div>
  );
}

export default function SettingsView({ settings, onSaved, mode = "offers" }) {
  const [form, setForm] = useState(effectiveSettings(settings || {}));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showFields, setShowFields] = useState(false); // FieldsManager modal (own lifecycle, not part of the settings blob)
  const [error, setError] = useState("");

  useEffect(() => {
    if (settings) setForm(effectiveSettings(settings));
  }, [settings]);

  // Whether the broker will actually publish an auto-underwrite. This is env
  // (AUTO_UNDERWRITE_ENABLED), not a setting, so it can only be reported — and
  // it matters enough to report, because without it every run silently ends as
  // a draft and the operator has no way to tell that from a quality hold.
  const [underwriteEnabled, setUnderwriteEnabled] = useState(false);
  useEffect(() => {
    if (mode !== "offers") return;
    getUnderwrites().then((r) => setUnderwriteEnabled(Boolean(r.enabled))).catch(() => {});
  }, [mode]);

  // Zillow capture bookmarklet. The href is built server-side (one definition
  // of the loader URL) and fetched rather than derived from the settings blob.
  const [bookmarklet, setBookmarklet] = useState("");
  const [bmBusy, setBmBusy] = useState(false);
  const [bmError, setBmError] = useState("");
  const [bmHint, setBmHint] = useState(false);
  useEffect(() => {
    if (mode !== "offers") return;
    getCompBookmarklet().then((r) => setBookmarklet(r.bookmarklet || "")).catch(() => {});
  }, [mode]);
  async function makeBookmarklet() {
    setBmBusy(true); setBmError("");
    try {
      const r = await regenerateCompToken();
      setBookmarklet(r.bookmarklet || "");
      // Fold the new token into the form so a Save built from a pre-token load
      // can't write the old (empty) value straight back over it.
      setForm((f) => ({ ...f, captureToken: r.captureToken }));
      setBmHint(false);
    } catch (e) { setBmError(e.message); }
    setBmBusy(false);
  }

  const set = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, [k]: v })); };
  const setCo = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, company: { ...f.company, [k]: v } })); };
  const setPsa = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, psa: { ...f.psa, [k]: v } })); };
  const [pipelines, setPipelines] = useState(null); // null | { list, scopeMissing, error, lastRun }
  const [mirrorRun, setMirrorRun] = useState(null);
  const [slackTest, setSlackTest] = useState(null);
  useEffect(() => {
    if (mode !== "offers") return;
    listPipelines().then((r) => setPipelines({ list: r.pipelines || [], scopeMissing: Boolean(r.scopeMissing), error: r.error || "", lastRun: r.lastRun || null }))
      .catch((e) => setPipelines({ list: [], scopeMissing: false, error: e.message, lastRun: null }));
  }, [mode]);
  const setMirror = (patch) => { setSaved(false); setForm((f) => ({ ...f, ghlMirror: { ...(f.ghlMirror || {}), ...patch } })); };
  const setMirrorSide = (side, patch) => setMirror({ [side]: { ...((form.ghlMirror || {})[side] || {}), ...patch } });
  const setMirrorStage = (side, key, stageId) => setMirrorSide(side, { stages: { ...(((form.ghlMirror || {})[side] || {}).stages || {}), [key]: stageId } });
  const setDispoAuto = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, dispoAutopilot: { ...(f.dispoAutopilot || {}), [k]: v } })); };
  const setLine = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, lineTargets: { ...(f.lineTargets || {}), [k]: v } })); };
  // The buyer-view checks: raw while typing, normalized (and clamped) on save.
  const uwcRaw = form.underwriteChecks || {};
  const uwcVal = (sec, k) => (sec ? (uwcRaw[sec]?.[k] ?? UNDERWRITE_CHECKS_DEFAULTS[sec][k]) : (uwcRaw[k] ?? UNDERWRITE_CHECKS_DEFAULTS[k]));
  const setUwc = (sec, k) => (v) => {
    setSaved(false);
    setForm((f) => {
      const cur = f.underwriteChecks || {};
      return { ...f, underwriteChecks: sec ? { ...cur, [sec]: { ...(cur[sec] || {}), [k]: v } } : { ...cur, [k]: v } };
    });
  };
  const lineTargets = { ...LINE_TARGET_DEFAULTS, ...(form.lineTargets || {}) };
  // Raw while typing (the number box can be empty), normalized on save.
  const tierOne = { ...normalizeTierOne(form.tierOne), autoKickMax: form.tierOne?.autoKickMax ?? normalizeTierOne().autoKickMax,
    underwriteMax: form.tierOne?.underwriteMax ?? normalizeTierOne().underwriteMax };
  const setTierOne = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, tierOne: { ...(f.tierOne || {}), [k]: v } })); };
  const ghlStages = normalizeGhlStages(form.ghlStages);
  const setGhlStages = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, ghlStages: { ...(f.ghlStages || {}), [k]: v } })); };
  // Today's calls in GHL's Manual Actions (saved.desk.ghlCalls). The link is
  // kept as typed and read down to the workflow id on save (normalizeDesk).
  const ghlCalls = { ...normalizeDesk(form.desk).ghlCalls, workflowId: form.desk?.ghlCalls?.workflowId ?? "" };
  const setGhlCalls = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, desk: { ...(f.desk || {}), ghlCalls: { ...(f.desk?.ghlCalls || {}), [k]: v } } })); };
  // A buyer on a live deal waiting on us is a call (saved.desk.buyerCalls, 2026-11-09). Off by default.
  const buyerCalls = normalizeDesk(form.desk).buyerCalls;
  const setBuyerCalls = (v) => { setSaved(false); setForm((f) => ({ ...f, desk: { ...(f.desk || {}), buyerCalls: v } })); };
  // The few things only Matt can do, pinged through GHL (saved.desk.ghlPings, 2026-10-20).
  const ghlPings = { ...normalizeDesk(form.desk).ghlPings, workflowId: form.desk?.ghlPings?.workflowId ?? "" };
  const setGhlPings = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, desk: { ...(f.desk || {}), ghlPings: { ...(f.desk?.ghlPings || {}), [k]: v } } })); };
  // Slack (saved.slack, 2026-10-24). Channel ids and the member id are kept as
  // typed (a pasted channel link works) and read down on the broker.
  const slack = normalizeSlack(form.slack);
  const setSlack = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, slack: { ...(f.slack || {}), [k]: v } })); };
  const setSlackIn = (group, s) => (v) => { setSaved(false); setForm((f) => ({ ...f, slack: { ...(f.slack || {}), [group]: { ...(f.slack?.[group] || {}), [s]: v } } })); };
  const setTouch = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, dispoAutopilot: { ...(f.dispoAutopilot || {}), touchBudget: { ...(f.dispoAutopilot?.touchBudget || {}), [k]: v } } })); };
  const setPulse = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, dispoAutopilot: { ...(f.dispoAutopilot || {}), pulse: { ...(f.dispoAutopilot?.pulse || {}), [k]: v } } })); };
  const setOutreachAuto = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, outreachAutopilot: { ...(f.outreachAutopilot || {}), [k]: v } })); };
  const setAgentPulse = (k) => (v) => { setSaved(false); setForm((f) => ({ ...f, outreachAutopilot: { ...(f.outreachAutopilot || {}), pulse: { ...(f.outreachAutopilot?.pulse || {}), [k]: v } } })); };
  // GHL workflows for the outreach pickers — only once the sweep is on.
  const [outreachWorkflows, setOutreachWorkflows] = useState(null);
  const outreachAutoOn = Boolean(form.outreachAutopilot?.enabled);
  useEffect(() => {
    if (!outreachAutoOn || outreachWorkflows) return;
    listWorkflows().then((r) => setOutreachWorkflows({ list: r.workflows || [], error: r.error || "" }))
      .catch((e) => setOutreachWorkflows({ list: [], error: e.message }));
  }, [outreachAutoOn, outreachWorkflows]);

  // Contract clause templates (Purchase & Sale + Assignment). null/empty → the
  // built-in default language; the first edit materializes a copy into the form
  // (same pattern as the letter-terms template on the New Offer page).
  const setTemplate = (key) => (v) => { setSaved(false); setForm((f) => ({ ...f, [key]: v })); };

  async function save() {
    setSaving(true); setError("");
    try {
      const clean = cleanSettingsForm(form);
      // The copy this form was built from, cleaned the same way, so the broker
      // writes only what changed here in the sections other pages save on
      // their own (Lots, Gatekeepers, the Autopilot charts). The effect above
      // rebuilds the form whenever `settings` changes, so that is the copy.
      const r = await saveSettings(clean, { loaded: cleanSettingsForm(effectiveSettings(settings || {})) });
      onSaved?.(r.settings);
      setForm(effectiveSettings(r.settings));
      setSaved(true);
    } catch (e) { setError(e.message); }
    setSaving(false);
  }

  return (
    <div className="max-w-2xl space-y-5">
      {mode === "offers" && (<>
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Underwriting — back-stack from ARV</h2>
        <p className="mb-3 text-xs text-slate-500">
          The default model, and the one that survives scrutiny: every cost between the ARV and your
          offer, stacked backwards. <b>MAO = ARV − selling costs − flip profit − repairs − holding − assignment
          fee.</b> Each figure is overridable per offer from the New Offer page.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Num label="Selling costs" suffix="% of ARV" value={form.sellingCostPct} onChange={set("sellingCostPct")} />
          <Num label="Flipper profit" suffix="% of ARV" value={form.flipProfitPct} onChange={set("flipProfitPct")} />
          <Num label="Holding period" suffix="months" value={form.holdMonths} onChange={set("holdMonths")} />
          <Num label="Assignment fee / spread" suffix="$" money value={form.wholesaleFee} onChange={set("wholesaleFee")} />
          <Num label="Maximum allowable offer" suffix="% of ARV" value={form.maoPctOfArv} onChange={set("maoPctOfArv")} />
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Selling costs default to 7% — 3% listing + 3% buyer agent + ~1% closing. Holding is sized off the
          deal below. "Maximum allowable offer" only applies to the MAO mode. The <b>Blended</b> mode averages
          the back-stack, the 90%-ARV anchor and the MAO rule, so these figures reach it too.
        </p>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" data-testid="tier-one-settings">
        <h2 className="mb-1 text-sm font-bold">Tier 1 (GHL)</h2>
        <p className="mb-3 text-xs text-slate-500">
          The 7am tier check reads GHL's Tier 1 stage and flags cards that probably aren't a live flip. A written offer
          you send moves the GHL card already. These let the machine do it too. All off by default.
        </p>
        <label className="mb-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={tierOne.autoKick} onChange={(e) => setTierOne("autoKick")(e.target.checked)} />
          <span><span className="font-semibold">Clear sure misses every morning</span> — sold, not a flip in their words, not single-family, already
            passed, or no house after a week. The card goes to Not a Good Deal. Never a card you added this week.</span>
        </label>
        <div className="mb-3 ml-6 w-48">
          <Num label="At most a morning" value={tierOne.autoKickMax} onChange={setTierOne("autoKickMax")} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={tierOne.followMachineSends} onChange={(e) => setTierOne("followMachineSends")(e.target.checked)} />
          <span><span className="font-semibold">The machine's written offers move the card to Offer Out</span> — as yours already do.</span>
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={tierOne.autoUnderwrite} onChange={(e) => setTierOne("autoUnderwrite")(e.target.checked)} />
          <span><span className="font-semibold">Price Tier 1 houses by themselves</span> — a clean Tier 1 card with an address and nothing priced starts its
            own review draft. Also retry eligible failed lookups once. Runs hourly from 8 a.m. to 5 p.m. Pacific. This catch-up never sends an offer.</span>
        </label>
        <label className="mt-2 ml-6 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={tierOne.underwriteUnlimited===true} onChange={e=>setTierOne("underwriteUnlimited")(e.target.checked)} />
          No daily limit on paid Tier 1 reviews (up to 10 per hourly run)
        </label>
        {!tierOne.underwriteUnlimited && <div className="mt-2 ml-6 w-48">
          <Num label="At most a day" value={tierOne.underwriteMax} onChange={setTierOne("underwriteMax")} />
        </div>}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" data-testid="ghl-stages-settings">
        <h2 className="mb-1 text-sm font-bold">GHL pipeline follows the offers</h2>
        <p className="mb-3 text-xs text-slate-500">
          Four stages: Tier 2 (replied, nothing live) → Tier 1 (a house they gave us; drafts don't count) → Offer Out (our number is out, they
          countered, or it's hot) → Contract (under contract; a closed deal marks the card won). Each agent's card moves when
          their offers do. A card you drag in GHL after that stays where you put it. Read the Offers page's pipeline report
          and finish the move off the old stages before switching this on.
        </p>
        <label className="mb-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlStages.mode === "on"} onChange={(e) => setGhlStages("mode")(e.target.checked ? "on" : "off")} />
          <span><span className="font-semibold">Move each agent's GHL card with their offers</span> — and make a card for an agent with a live offer and none.</span>
        </label>
        <label className="mb-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlStages.tier2Repliers} onChange={(e) => setGhlStages("tier2Repliers")(e.target.checked)} />
          <span><span className="font-semibold">Give every agent we've talked with a Tier 2 card</span>, offer or not, so you can see who to follow up with. A lost card or one you deleted stays that way.</span>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlStages.allowNurtureTrigger} onChange={(e) => setGhlStages("allowNurtureTrigger")(e.target.checked)} />
          <span>Move into Tier 2 even while a "nurture" workflow is published in GHL — <span className="font-semibold">it will text them</span>.</span>
        </label>
        <OldStagesMove />
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" data-testid="ghl-calls-settings">
        <h2 className="mb-1 text-sm font-bold">Today's calls in GHL</h2>
        <p className="mb-3 text-xs text-slate-500">
          At 8:30am Pacific on workdays the day's calls go to GHL's Manual Actions, and the urgent ones (a call we promised, an
          agent asking to talk, a counter, partner terms, a missed call on a live house) follow as they come in until 5pm. You dial
          them there; a counter also keeps Hold ours / Meet / Walk in the offer pane. Nothing is texted.
        </p>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlCalls.enabled} onChange={(e) => setGhlCalls("enabled")(e.target.checked)} />
          <span className="font-semibold">Calls go to GHL Manual Actions</span>
        </label>
        <Txt label="GHL workflow link" value={ghlCalls.workflowId} onChange={setGhlCalls("workflowId")}
          placeholder="https://app.gohighlevel.com/location/…/workflow/…" />
        <p className="mt-1 text-xs text-slate-500">
          Build a GHL workflow with one Manual call step (re-entry on), publish it, and paste its link here. Each call also gets a contact note saying why and what to say.
        </p>
        {ghlCalls.workflowId && !workflowIdFrom(ghlCalls.workflowId)
          ? <p className="mt-1 text-xs text-red-600">That doesn't look like a GHL workflow link.</p>
          : ghlCalls.enabled && !ghlCalls.workflowId
          ? <p className="mt-1 text-xs text-amber-700">Nothing goes to GHL until the workflow link is here.</p>
          : null}
        <label className="mt-3 flex items-center gap-2 text-sm" data-testid="buyer-calls-setting">
          <input type="checkbox" checked={buyerCalls} onChange={(e) => setBuyerCalls(e.target.checked)} />
          <span><span className="font-semibold">Buyers on a live deal are calls too</span>: a buyer on a deal under contract who named a number, walked it, or is checking with a lender, and heard nothing from us for a workday. The call is to them, never the listing agent.</span>
        </label>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" data-testid="ghl-pings-settings">
        <h2 className="mb-1 text-sm font-bold">Ping me in GHL</h2>
        <p className="mb-3 text-xs text-slate-500">
          The few things only you can do — paperwork to sign, an agreed number to approve, a closing task, a buyer's agreed
          price, a question only you can answer — ping you once each through a GHL workflow, between {ghlPings.from}:00 and {ghlPings.until}:00 Pacific.
          Each lives on its own page (Offers → Hot, Deals). Nothing is texted to anyone else.
        </p>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlPings.enabled} onChange={(e) => setGhlPings("enabled")(e.target.checked)} />
          <span className="font-semibold">Ping me in GHL</span>
        </label>
        <Txt label="GHL workflow link" value={ghlPings.workflowId} onChange={setGhlPings("workflowId")}
          placeholder="https://app.gohighlevel.com/location/…/workflow/…" />
        <p className="mt-1 text-xs text-slate-500">
          Build a GHL workflow with one Internal notification step to you (re-entry on), publish it, and paste its link here. The why is on the contact as App ping why, and on a note.
        </p>
        {ghlPings.workflowId && !workflowIdFrom(ghlPings.workflowId)
          ? <p className="mt-1 text-xs text-red-600">That doesn't look like a GHL workflow link.</p>
          : ghlPings.enabled && !ghlPings.workflowId
          ? <p className="mt-1 text-xs text-amber-700">Nothing pings until the workflow link is here.</p>
          : null}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" data-testid="slack-settings">
        <h2 className="mb-1 text-sm font-bold">Slack</h2>
        <p className="mb-3 text-xs text-slate-500">
          What the app is doing, in your Slack: a house that reaches Tier 1 (one thread per house — its underwrite, offer,
          counter and contract), every underwrite as it runs, what only you can do, buyers on a deal, the machine's errors,
          and a morning and evening read. A message has the house, the numbers, a first name and a one-line summary — never
          a phone, an email or what anyone wrote. Nothing is texted to anyone.
        </p>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={slack.enabled} onChange={(e) => setSlack("enabled")(e.target.checked)} />
          <span className="font-semibold">Send to Slack</span>
        </label>
        <Secret label="Bot token" value={form.slackBotToken || ""} onChange={set("slackBotToken")} placeholder="xoxb-..." secret={form.__secrets?.slackBotToken} />
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {SLACK_STREAMS.map((s) => {
            const typed = form.slack?.channels?.[s] ?? "";
            return (
              <div key={s} className="rounded-lg border border-slate-200 p-2">
                <label className="mb-2 flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={slack.streams[s]} onChange={(e) => setSlackIn("streams", s)(e.target.checked)} />
                  <span className="font-semibold">{SLACK_STREAM_LABEL[s]}</span>
                  <span className="text-xs text-slate-400">{SLACK_CHANNEL_HINT[s]}</span>
                </label>
                <Txt label="Channel ID" value={typed} onChange={setSlackIn("channels", s)} placeholder="C0…" />
                {typed && !slackChannelId(typed)
                  ? <p className="mt-1 text-xs text-red-600">That doesn't look like a channel ID — it starts with C.</p>
                  : slack.streams[s] && !typed
                  ? <p className="mt-1 text-xs text-amber-700">Nothing goes here until the channel ID is set.</p>
                  : null}
              </div>
            );
          })}
        </div>
        <div className="mt-3">
          <Txt label="The app inside GHL (for the daily reads)" value={form.slack?.appLink ?? ""} onChange={setSlack("appLink")}
            placeholder="https://app.gohighlevel.com/v2/location/…/custom-menu-link/…" />
          <p className="mt-1 text-xs text-slate-500">
            A post about a person opens Offers on that person ("Open in app") and their GHL contact ("Contact in GHL").
            GHL can't open its menu page on one person, so this link is only for the morning and evening reads.
          </p>
          {form.slack?.appLink && !/^https:\/\/\S+$/.test(form.slack.appLink.trim()) && <p className="mt-1 text-xs text-red-600">That doesn't look like a link — it starts with https://.</p>}
        </div>
        <div className="mt-3">
          <Txt label="Your Slack member ID (for @-mentions in Needs Matt)" value={form.slack?.mattUserId ?? ""} onChange={setSlack("mattUserId")} placeholder="U0…" />
          {form.slack?.mattUserId && !slackUserId(form.slack.mattUserId) && <p className="mt-1 text-xs text-red-600">That doesn't look like a member ID — it starts with U.</p>}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-slate-500">
          <button type="button" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            disabled={slackTest === "running"} title="Save first: this uses the saved token and channels"
            onClick={async () => { setSlackTest("running"); try { setSlackTest(await testSlack()); } catch (e) { setSlackTest({ error: e.message }); } }}>
            Send test
          </button>
          {slackTest && slackTest !== "running" && (
            <span className={slackTest.error || slackTest.results?.some((r) => !r.ok) ? "text-red-700" : "text-emerald-700"}>
              {slackTest.error || (slackTest.results?.length
                ? slackTest.results.map((r) => `${SLACK_STREAM_LABEL[r.stream]} ${r.ok ? "✓" : `✗ ${r.error}`}`).join(" · ")
                : "no channels set yet")}
            </span>
          )}
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Save, then Send test: each channel that's set gets a hello. Invite the bot to each channel first (/invite @Shep Flips).
          The morning read goes at {slack.morningHour}:00 and the evening one at {slack.eveningHour}:00 Pacific.
        </p>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" data-testid="buyer-view-settings">
        <h2 className="mb-1 text-sm font-bold">Buyer view checks</h2>
        <p className="mb-3 text-xs text-slate-500">
          Price a house the way buyers do: the street it sits on, its size on the record, what the comps have that
          it doesn't, what similar houses are listed for today, and the work a buyer will budget that the scope left
          out. Every line shows on the offer and can be removed by hand. Nothing sends, and nothing holds a run.
          Off until you've seen the backtest.
        </p>
        <label className="mb-3 flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={uwcVal(null, "enabled") === true} onChange={(e) => setUwc(null, "enabled")(e.target.checked)} />
          Run the buyer view checks on every underwrite
        </label>
        <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
          {[["site", "The street (OpenStreetMap)"], ["layout", "Size, garage, lot, baths"], ["actives", "Today's listings (~$0.15 a run)"], ["rehab", "Buyer allowance lines"], ["flags", "Flags (exposure, septic, thin pool)"]].map(([sec, label]) => (
            <label key={sec} className="flex items-center gap-1.5">
              <input type="checkbox" checked={uwcVal(sec, "enabled") !== false} onChange={(e) => setUwc(sec, "enabled")(e.target.checked)} /> {label}
            </label>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Num label="Busy road" suffix="% of ARV" value={uwcVal("site", "busyRoadPct")} onChange={setUwc("site", "busyRoadPct")} />
          <Num label="Backs commercial" suffix="% of ARV" value={uwcVal("site", "commercialPct")} onChange={setUwc("site", "commercialPct")} />
          <Num label="Rail line" suffix="% of ARV" value={uwcVal("site", "railroadPct")} onChange={setUwc("site", "railroadPct")} />
          <Num label="Arterial counts within" suffix="metres" value={uwcVal("site", "nearPrimaryMeters")} onChange={setUwc("site", "nearPrimaryMeters")} />
          <Num label="No garage" suffix="% of ARV" value={uwcVal("layout", "garagePct")} onChange={setUwc("layout", "garagePct")} />
          <Num label="Add a bath" suffix="$" value={uwcVal("layout", "addBathCost")} onChange={setUwc("layout", "addBathCost")} />
          <Num label="Listings cap, cut at most" suffix="%" value={uwcVal("actives", "maxCutPct")} onChange={setUwc("actives", "maxCutPct")} />
          <Num label="Distressed rehab at least" suffix="% of ARV" value={uwcVal("rehab", "distressedMinPctOfArv")} onChange={setUwc("rehab", "distressedMinPctOfArv")} />
          <Num label="Systems allowance before" suffix="year built" value={uwcVal("rehab", "systemsBeforeYear")} onChange={setUwc("rehab", "systemsBeforeYear")} />
          <Num label="Auto ARV cuts, at most" suffix="%" value={uwcVal("limits", "maxArvCutPct")} onChange={setUwc("limits", "maxArvCutPct")} />
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Cuts are scaled by how many of the ARV comps share the trait — a busy-road house comped against busy-road
          sales isn't cut twice, and a quieter one gets up to 3% back.
        </p>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-1 text-sm font-bold">Line targets</h2>
        <p className="mb-3 text-xs text-slate-500">
          What More → Line measures each station against. Targets only: nothing here sends, spends or changes an offer.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Num label="New agents texted" suffix="a day" value={lineTargets.newAgentsPerDay} onChange={setLine("newAgentsPerDay")} />
          <Num label="Warn below (new agents)" suffix="a day" value={lineTargets.minNewAgentsPerDay} onChange={setLine("minNewAgentsPerDay")} />
          <Num label="Offers out" suffix="a day" value={lineTargets.offersPerDay} onChange={setLine("offersPerDay")} />
          <Num label="Offers to one contract" value={lineTargets.offersPerContract} onChange={setLine("offersPerContract")} />
          <Num label="Deals" suffix="a month" value={lineTargets.dealsPerMonth} onChange={setLine("dealsPerMonth")} />
          <Num label="Fee per deal" suffix="$" money value={lineTargets.feePerDeal} onChange={setLine("feePerDeal")} />
          <Num label="Touch every agent who's replied" suffix="days" value={lineTargets.agentTouchDays} onChange={setLine("agentTouchDays")} />
          <Num label="Touch every buyer" suffix="days" value={lineTargets.buyerTouchDays} onChange={setLine("buyerTouchDays")} />
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Holding costs</h2>
        <p className="mb-3 text-xs text-slate-500">
          One flat $/month can't be right across a $180k cosmetic and a $900k gut — the loan carry alone moves
          by an order of magnitude, and it's the biggest line. So the carry is estimated from the deal itself:
          <b> points + months × (loan interest + taxes + insurance + utilities)</b>, with the loan sized off the
          purchase price plus the rehab. Nothing extra to enter per deal — set the hold length on the New Offer
          page and everything else follows.
        </p>
        <label className="mb-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={form.holdingModel !== "flat"}
            onChange={(e) => { setSaved(false); setForm((f) => ({ ...f, holdingModel: e.target.checked ? "scaled" : "flat" })); }} />
          Size the carry off the deal (uncheck for a flat monthly figure)
        </label>
        {form.holdingModel === "flat" ? (
          <div className="grid grid-cols-2 gap-3">
            <Num label="Holding cost" suffix="$ / month" money value={form.holdMonthlyCost} onChange={set("holdMonthlyCost")} />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Num label="Loan to cost" suffix="% of purchase + rehab" value={form.loanToCostPct} onChange={set("loanToCostPct")} />
              <Num label="Loan rate" suffix="% / year, interest-only" value={form.loanRatePct} onChange={set("loanRatePct")} />
              <Num label="Origination points" suffix="% of loan, once" value={form.loanPointsPct} onChange={set("loanPointsPct")} />
              <Num label="Property tax" suffix="% of ARV / year" value={form.taxRatePct} onChange={set("taxRatePct")} />
              <Num label="Insurance" suffix="% of ARV / year" value={form.insuranceRatePct} onChange={set("insuranceRatePct")} />
              <Num label="Utilities & upkeep" suffix="$ / month" money value={form.utilitiesMonthly} onChange={set("utilitiesMonthly")} />
            </div>
            <p className="mt-3 text-xs text-slate-500">
              Defaults are typical hard-money terms — 85% LTC at 11% with 2 points. Set loan to cost to <b>0</b>
              {" "}for an all-cash buyer and only taxes, insurance and utilities carry. Insurance assumes a vacant
              or builder's-risk policy, which runs well above an owner-occupied one.
            </p>
          </>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" data-testid="pricing-math-settings">
        <h2 className="mb-1 text-sm font-bold">How we got our number</h2>
        <p className="mb-3 text-xs text-slate-500">
          What the agent sees behind our price: what it's worth fixed up, less closing to buy and resell, holding it
          while the work gets done (the costs above), the work, and a <b>profit &amp; risk</b> line that makes it add
          up exactly to the number we sent. The price itself doesn't change, and our fee is never its own line.
          Texts name the costs and never put a figure on profit &amp; risk; the agent page, the letter and the
          offer email show every line.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Num label="Purchase closing" suffix="% of the price (explanation only)" value={form.buyClosingPct} onChange={set("buyClosingPct")} />
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={form.showPricingMath !== false}
            onChange={(e) => { setSaved(false); setForm((f) => ({ ...f, showPricingMath: e.target.checked })); }} />
          Show how we priced it on the letter, the offer text and email, and the agent page
        </label>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Lowball anchoring model</h2>
        <p className="mb-3 text-xs text-slate-500">
          The aggressive alternative mode: offer = %ARV − repair adjustment − fee. Repairs under the buffer
          cost repairs+buffer; normal repairs are multiplied; the portion above the heavy threshold uses the
          heavy multiplier. Not used by the back-stack model.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Num label="Percent of ARV" suffix="%" value={form.cashPctOfArv} onChange={set("cashPctOfArv")} />
          <Num label="Small-repair buffer" suffix="$" money value={form.repairBuffer} onChange={set("repairBuffer")} />
          <Num label="Repair multiplier" suffix="×" value={form.repairBaseMult} onChange={set("repairBaseMult")} />
          <Num label="Heavy-repair threshold" suffix="% of ARV" value={form.repairHeavyPctOfArv} onChange={set("repairHeavyPctOfArv")} />
          <Num label="Heavy-repair multiplier" suffix="×" value={form.repairHeavyMult} onChange={set("repairHeavyMult")} />
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={Boolean(form.precisionJitter)}
            onChange={(e) => { setSaved(false); setForm((f) => ({ ...f, precisionJitter: e.target.checked })); }} />
          Precision jitter — non-round offer amounts (e.g. $161,847.23) for lowball anchoring
        </label>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Letter &amp; seller net</h2>
        <div className="grid grid-cols-2 gap-3">
          <Num label="Offer valid for" suffix="days" value={form.validityDays} onChange={set("validityDays")} />
          <Num label="Earnest money" suffix="$" money value={form.earnestMoney} onChange={set("earnestMoney")} />
          <Num label="Seller's agent commission" suffix="%" value={form.sellerAgentPct} onChange={set("sellerAgentPct")} />
          <Num label="Buyer's agent commission" suffix="%" value={form.buyerAgentPct} onChange={set("buyerAgentPct")} />
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Comps map (RealEstateAPI.com)</h2>
        <p className="mb-3 text-xs text-slate-500">
          Powers the sold-comps map on the New Offer page (closed sales, same beds/baths/county, similar
          sqft). Sign up at realestateapi.com for a trial key. Leave blank to use manual comps only.
        </p>
        <Secret label="RealEstateAPI key" value={form.compsApiKey || ""} onChange={set("compsApiKey")} placeholder="APIKEY-..." secret={form.__secrets?.compsApiKey} />
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Zillow comp capture</h2>
        <p className="mb-3 text-xs text-slate-500">
          For the comps you find by eye. Drag the button below to your bookmarks bar, then on any Zillow page
          click it: on a property page it grabs that one comp, on a search-results page it offers to grab every
          result. They land in the <b>Zillow inbox</b> on the Comps &amp; ARV step, with photos, year built,
          stories, construction and subdivision attached — the facts the match score needs and the comps API
          often doesn't have. Because the photos come along, AI condition grading costs no Apify credits.
        </p>
        {bmError && <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{bmError}</div>}
        {bookmarklet ? (
          <div className="flex flex-wrap items-center gap-3">
            {/* eslint-disable-next-line jsx-a11y/anchor-is-valid */}
            <a href={bookmarklet}
              onClick={(e) => { e.preventDefault(); setBmHint(true); }}
              title="Drag me to your bookmarks bar"
              className="cursor-grab rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
              📍 Grab comp
            </a>
            <button type="button" onClick={makeBookmarklet} disabled={bmBusy}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">
              {bmBusy ? <Loader2 size={13} className="inline animate-spin" /> : null} Regenerate
            </button>
            {bmHint && (
              <span className="text-xs text-amber-700">
                Don't click it here — <b>drag</b> it onto your bookmarks bar, then click it while you're on Zillow.
              </span>
            )}
          </div>
        ) : (
          <button type="button" onClick={makeBookmarklet} disabled={bmBusy}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
            {bmBusy ? <Loader2 size={14} className="animate-spin" /> : null} Create the bookmarklet
          </button>
        )}
        <p className="mt-3 text-xs text-slate-500">
          The bookmarklet carries a capture key that can only add comps to your inbox — nothing else, and it
          can't read anything back out. <b>Regenerate</b> revokes it: the old bookmark stops working and you
          drag the new one over.
        </p>
      </section>

      </>)}

      {(mode === "offers" || mode === "dispo") && (
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">AI features (Anthropic)</h2>
        <p className="mb-3 text-xs text-slate-500">
          Powers "AI scan listing photos" in the rehab estimator, the ✨ contact enrichment
          (conversation summary → CRM fields), and plain-English buy-box search on the Investors
          page. Get a key at console.anthropic.com → API Keys. Photo scans cost roughly $0.15–0.50
          each; enrichments and buy-box searches roughly $0.02–0.05.
        </p>
        <Secret label="Anthropic API key" value={form.aiApiKey || ""} onChange={set("aiApiKey")} placeholder="sk-ant-..." secret={form.__secrets?.aiApiKey} />
        {mode === "offers" && (<>
        <div className="mt-3">
          <p className="mb-2 text-xs text-slate-500">
            Automatic listing photos for the scan via Apify's Zillow scraper (~$0.002 per lookup,
            $5/month free credits): apify.com → sign up → Settings → API tokens → copy. Unofficial
            scraper — can break if Zillow changes defenses; uploading photos always works as the fallback.
          </p>
          <Secret label="Apify API token" value={form.apifyToken || ""} onChange={set("apifyToken")} placeholder="apify_api_..." secret={form.__secrets?.apifyToken} />
        </div>
        <div className="mt-3">
          <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
            Extra enrichment instructions (optional)
          </label>
          <textarea rows={3} value={form.enrichExtraInstructions || ""}
            onChange={(e) => set("enrichExtraInstructions")(e.target.value)}
            placeholder="e.g. local market vocabulary, what 'hot' means for our team, agents to treat differently…"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none" />
          <p className="mt-1 text-xs text-slate-400">
            Appended to the AI's instructions when it analyzes a contact's conversation history,
            and when it reads a buy-box search.
          </p>
        </div>
        </>)}
      </section>
      )}

      {mode === "offers" && (<>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Auto-underwrite</h2>
        <AutoPricingRow value={form.autoPricing} saved={settings?.autoPricing} onChange={set("autoPricing")} />
        <p className="mb-3 text-xs text-slate-500">
          A GoHighLevel workflow can webhook an inbound agent text straight into a finished offer:
          it reads the address, pulls comps within half a mile, has the AI grade each comp's
          renovation condition from its sold photos, derives the ARV from the renovated ones only,
          scans the subject's listing photos into a scope of work, and creates an offer at the <strong>maximum-offer rule</strong> (the % of ARV below, minus repairs, minus the fee).
          The offer lands on Offers. It goes to the agent by itself only when More → Autopilot settings → Playbooks says to
          send the offer after a clean underwrite (and, with "Price it ourselves", when grade A is live below); otherwise it waits for you.
          A run that can't find three renovated comps nearby, or enough photos to scan, stops and
          saves a draft instead. Each run costs roughly $1–3 in Apify and Anthropic usage.
        </p>
        <div className="mb-3 flex items-center gap-2 text-xs">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-semibold ${
            underwriteEnabled ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"}`}>
            {underwriteEnabled ? "Live on the broker" : "Dry run only"}
          </span>
          <span className="text-slate-500">
            {underwriteEnabled
              ? "AUTO_UNDERWRITE_ENABLED is set — runs publish real offers."
              : "Set AUTO_UNDERWRITE_ENABLED=true on the broker to let runs publish. Until then every run saves a draft."}
          </span>
        </div>
        <label className="mb-1 block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">When an agent names a house</span>
          <select value={["skeleton", "draft", "engine"].includes(form.autoUnderwriteMode) ? form.autoUnderwriteMode : "full"} onChange={(e) => set("autoUnderwriteMode")(e.target.value)}
            className={INPUT_CLS}>
            <option value="engine">Price it ourselves — our comps and photo scope, the offer engine's number</option>
            <option value="skeleton">Make a skeleton — just the agent and the address, nothing looked up</option>
            <option value="draft">Make a draft — I price it (no comps, no photo scan)</option>
            <option value="full">Underwrite it — comps, photo scan and a priced offer</option>
          </select>
        </label>
        {form.autoUnderwriteMode === "engine" && (
          <p className="mb-3 mt-1 text-xs text-slate-500">
            Every named house gets our own Zillow comps (the ones whose own listings say remodeled carry the ARV) and a photo scope
            of the rehab (about $0.43 a house). The offer engine prices it and it waits as "Price it" with our ARV and rehab on it,
            unless a live grade and all delivery checks allow sending.
          </p>
        )}
        <details className="mb-3 rounded-lg border border-slate-200 p-3">
          <summary className="mb-2 text-sm font-semibold">Optional valuation provider · {form.brickedOnDrafts ? "Bricked enabled" : "Off"}</summary>
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={Boolean(form.brickedOnDrafts)} onChange={(e) => set("brickedOnDrafts")(e.target.checked)} />
            Price drafts with Bricked.ai
          </label>
          <p className="mb-2 mt-1 text-xs text-slate-500">
            A draft or skeleton the conversation makes gets one Bricked lookup: its ARV and repairs go into the draft, so it
            opens priced by the rule below, with the as-is value and Bricked's report beside them. It stays a draft. Nothing is
            texted until you save a number. Each house uses one lookup on your Bricked plan.
          </p>
          <Secret label="Bricked API key" value={form.brickedApiKey || ""} onChange={set("brickedApiKey")} placeholder="bricked.ai → Settings → API" secret={form.__secrets?.brickedApiKey} />
          <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={Boolean(form.brickedSendsConfident)} disabled={!form.brickedOnDrafts}
              onChange={(e) => set("brickedSendsConfident")(e.target.checked)} />
            Send the confident ones by themselves
          </label>
          <p className="mb-2 mt-1 text-xs text-slate-500">
            When Bricked is sure of its ARV, priced the repairs from what the agent said, and the number is under the list cap, the
            draft becomes an offer and goes out the way a clean underwrite does (More → Autopilot settings → Playbooks: send the offer after a clean underwrite). It's priced at the
            share of ARV below, not your own rule. Anything else stays a draft for you, with the reason on it.
          </p>
          {(() => {
            const mode = ["skeleton", "draft", "engine"].includes(form.autoUnderwriteMode) ? form.autoUnderwriteMode : "full";
            const why = mode === "engine" ? "with \"Price it ourselves\" the offer engine prices every house and Bricked never sends"
              : mode === "full" ? "with \"Underwrite it\" our own comps and photo scan price the offer and Bricked never sends"
                : form.pricingV2?.liveA ? "with grade A live, the offer engine's number replaces Bricked's send" : "";
            return why ? (
              <p className="mb-2 rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-600">
                Not used now: {why}, so
                this switch, the rehab-by-size box and the two send numbers under it do nothing.{mode === "full" ? "" : " The lookups a day still count."}
              </p>
            ) : null;
          })()}
          <label className="mb-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(form.brickedRepairsBySize)} disabled={!form.brickedSendsConfident}
              onChange={(e) => set("brickedRepairsBySize")(e.target.checked)} />
            When Bricked has no repair estimate, use the medium rehab for the house's size
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">% of ARV when it sends itself</span>
              <input type="number" min={50} max={90} value={form.brickedSendPct ?? 70} onChange={(e) => set("brickedSendPct")(e.target.value === "" ? "" : Number(e.target.value))} className={INPUT_CLS} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Sends at Bricked confidence of at least (%)</span>
              <input type="number" min={50} max={100} value={form.brickedSendMinConfidence ?? 80} onChange={(e) => set("brickedSendMinConfidence")(e.target.value === "" ? "" : Number(e.target.value))} className={INPUT_CLS} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Bricked lookups a day when we price it ourselves</span>
              <input type="number" min={0} max={50} value={form.pricingV2?.brickedPerDay ?? 3}
                onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), brickedPerDay: e.target.value === "" ? 3 : Number(e.target.value) })} className={INPUT_CLS} />
            </label>
          </div>
        </details>
        <div className="mb-3 rounded-lg border border-slate-200 p-3">
          <div className="mb-1 text-sm font-semibold">The offer engine (v2)</div>
          <p className="mb-2 text-xs text-slate-500">
            {form.pricingV2?.maoPct ?? 70}% of ARV less repairs and a ${Number(form.pricingV2?.targetFee ?? 30000).toLocaleString("en-US")} target fee.
            Minimum fee ${Number(form.pricingV2?.minFee ?? 15000).toLocaleString("en-US")}.
            {form.pricingV2?.targetFee === form.pricingV2?.minFee && " Grade A opens at the ceiling."}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(form.pricingV2?.shadow)} onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), shadow: e.target.checked })} />
            Price every named house in the shadow (never sent — the scorecard on Lessons measures it against you)
          </label>
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(form.pricingV2?.reads)} onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), reads: e.target.checked })} />
            Read every agent and investor conversation that moved, each night (texts, emails and call transcripts; uses model calls)
          </label>
          <p className="mb-1 mt-3 text-xs text-slate-500">
            When the scorecard on Lessons says grade A is ready (two weeks in the shadow, measured against your own numbers):
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(form.pricingV2?.liveA)} onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), liveA: e.target.checked })} />
            Send grade-A numbers by themselves — floated with the math, the letter of intent on their yes, the NWMLS write-up ask at or under the walk-away
          </label>
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(form.pricingV2?.walkaway)} disabled={!form.pricingV2?.liveA}
              onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), walkaway: e.target.checked })} />
            Negotiate grade-A counters up to the walk-away — at most two moves, never past it; anything higher comes to you as a call
          </label>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Grade B: Off / Shadow / Live</span>
              <select value={form.pricingV2?.liveB || "off"} className={INPUT_CLS}
                onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), liveB: e.target.value })}>
                <option value="off">Off</option>
                <option value="shadow">Shadow — write the number it would send beside each house, send nothing</option>
                <option value="live" disabled={!form.pricingV2?.liveA}>Live — send grade-B numbers at the lower open</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Grade B opens this % lower</span>
              <input type="number" min={0} max={25} value={form.pricingV2?.gradeBOpenPct ?? 10}
                onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), gradeBOpenPct: e.target.value === "" ? 10 : Number(e.target.value) })} className={INPUT_CLS} />
            </label>
          </div>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={form.pricingV2?.requireVerifiedValue === true}
              onChange={e => set("pricingV2")({ ...(form.pricingV2 || {}), requireVerifiedValue: e.target.checked })} />
            <span>Require verified value and property type for Grade B
              <small className="block text-slate-500">Only a repair uncertainty can qualify for the discounted opening. Other cases stay in review.</small>
            </span>
          </label>
          <p className="mt-1 text-xs text-slate-500">
            A grade-B house is one the engine is less sure of. In the shadow it writes the number it would have sent on the house's
            draft, its timeline and the scorecard, and sends nothing. Live, it goes out the way grade A does and under every same
            guard, opening this much under the engine's number. It never comes up on a counter by itself, and a yes on it waits
            for your approval. Live needs grade A live too.
          </p>
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Hold for me when the walk-away is this % over the seller's number</span>
            <input type="number" min={0} max={50} value={form.pricingV2?.overSellerPct ?? 10}
              onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), overSellerPct: e.target.value === "" ? 10 : Number(e.target.value) })} className={INPUT_CLS} />
          </label>
          <p className="mt-1 text-xs text-slate-500">
            The engine never opens or walks away above the number the seller said they'd take. A walk-away further over it than
            this is likely a wrong ARV, so the house waits for you to price. 0 holds any amount over.
          </p>
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Still send a low number down to this % of their number or the list</span>
            <input type="number" min={30} max={70} value={form.pricingV2?.sendFloorPct ?? 70}
              onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), sendFloorPct: e.target.value === "" ? 70 : Number(e.target.value) })} className={INPUT_CLS} />
          </label>
          <p className="mt-1 text-xs text-slate-500">
            A grade A or B number under 70% of the seller's number (or the list price) is a "no fit". At 70 it is held for you,
            as before. Lower this and the number goes out anyway when what it opens at is at least this share, as what we can
            do as-is. Every other hold stands.
          </p>
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(form.pricingV2?.passSaysNumber)} onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), passSaysNumber: e.target.checked })} />
            When we pass on a house for want of a number, the pass note says the number we had (grade A or B, nothing of ours sent yet)
          </label>
        </div>
        <p className="mb-3 text-xs text-slate-400">
          A draft carries the agent, the address and the listing's facts, and waits in Offers → Draft (a day on, on GHL's
          Needs Matt stage as "Price it"); a skeleton carries only the agent and the address. Mark either one "We passed"
          from its row and the bot tells them why (More → Autopilot settings → Playbooks, agents). Nothing else is texted until you save a number. Re-run, Retry and the editor's Auto-underwrite still run the full machine.
        </p>
        <div className="mb-3 grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Comps from</span>
            <select value={form.compsSource || "zillow"} onChange={(e) => set("compsSource")(e.target.value)}
              className={INPUT_CLS}>
              <option value="zillow">Zillow sold map (Apify)</option>
              <option value="realestateapi">RealEstateAPI (county + MLS records)</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Renovated comps decided by</span>
            <select value={form.compsCondition || "price"} onChange={(e) => set("compsCondition")(e.target.value)}
              className={INPUT_CLS}>
              <option value="price">Top of the $/sqft spread (free)</option>
              <option value="ai">Reading each comp's sold photos (slow, ~$1)</option>
            </select>
          </label>
        </div>
        <p className="mb-3 text-xs text-slate-400">
          Zillow needs only the Apify token above — no RealEstateAPI account. Because Zillow's sold map has
          no subject record, the Comps pane won't auto-fill beds/baths/sqft for you; type them and the search
          uses them. The price proxy takes the top of the $/sqft spread inside an already-tight comp set
          (same beds/baths, ±20% size, half a mile) as a stand-in for renovated — it refuses when there
          aren't at least 6 nearby sales to rank, rather than calling the best 3 of 3 "renovated".
        </p>
        <Txt label="Daily cap (runs per day)"
          value={String(form.autoUnderwriteDailyCap ?? "")}
          onChange={(v) => set("autoUnderwriteDailyCap")(v.replace(/[^\d]/g, ""))}
          placeholder="25" />
        <p className="mt-1 text-xs text-slate-400">
          The spend ceiling. A misconfigured workflow that fires on every inbound text stops here
          rather than at your Apify balance. Blank uses the default of 25; 0 means no cap.
        </p>
        {/* What we're buying right now (shared/asset-type.js). Single family
            since 2026-10-01; multi-family is a kind an offer can carry and
            will be switched on here when it's time. */}
        <div className="mt-4">
          <span className="block text-xs font-medium text-slate-600">Houses the auto-underwrite prices on its own</span>
          <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
            {[["sfr", "Single family"], ["multi_family", "Multi-family (2-4 units)"]].map(([k, label]) => {
              const on = (form.focusKinds?.length ? form.focusKinds : ["sfr"]).includes(k);
              return (
                <label key={k} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={on} onChange={(e) => {
                    const cur = form.focusKinds?.length ? form.focusKinds : ["sfr"];
                    const next = e.target.checked ? [...new Set([...cur, k])] : cur.filter((x) => x !== k);
                    set("focusKinds")(next.length ? next : ["sfr"]);
                  }} />
                  {label}
                </label>
              );
            })}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Anything else an agent texts (a townhouse, a condo, land, or a kind not ticked here) is held before
            comps are bought and waits in Offers → Draft; the editor's Auto-underwrite prices it anyway, else it is
            passed after a day. The bot tells agents what we buy. A house Zillow can't type goes ahead. Mobile and manufactured homes
            are never bought: they're passed at the next check and the bot says no when an agent asks.
          </p>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Conversation AI</h2>
        <p className="text-xs text-slate-500">
          The bot that answers inbound agent and investor texts lives on <strong>More → Autopilot settings</strong>: its voice,
          its rules, what it may send on its own and the off switch. What it texts agents and buyers unprompted is on
          More → Agent texts and Investor texts. It still uses the Anthropic key above, saved here.
        </p>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Contact record</h2>
        <p className="mb-3 text-xs text-slate-500">
          The app keeps its own complete record of every agent and investor — what they buy, what they've told
          us, every offer, deal, pass and dataroom view, with where each fact came from. The GoHighLevel contact
          fields stay as they are; they are now a summary of this. Fill it once from what already exists; running
          it again is harmless.
        </p>
        <ContactBackfill />
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">AI conversation sweep</h2>
        <p className="mb-3 text-xs text-slate-500">
          Scans every agent/investor contact with conversation activity in the window and auto-fills
          their CRM fields from what was said — buy box for investors, areas served for agents,
          personal details for both — leaving an audit note on each updated contact. Skips contacts
          already enriched since their last message, DND
          contacts and (by default) anyone who didn't reply in the window. Uses the Anthropic key
          above (~$0.02–0.05 per contact scanned).
        </p>
        <EnrichSweep />
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={Boolean(form.enrichSweepNightly)}
            onChange={(e) => { setSaved(false); setForm((f) => ({ ...f, enrichSweepNightly: e.target.checked })); }} />
          Nightly sweep — automatically scan the last 24h of conversations every night (~2–3am Pacific)
        </label>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">CRM fields</h2>
        <p className="mb-3 text-xs text-slate-500">
          Every contact custom field in one place — the fields this app manages (offers, outreach, AI
          enrichment), anything else in your GHL location, and a live contact preview where you can
          see and edit all of a contact's values.
        </p>
        <button type="button" onClick={() => setShowFields(true)}
          className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-semibold hover:bg-slate-50">
          Open fields manager
        </button>
      </section>
      </>)}

      {(mode === "offers" || mode === "outreach") && (<>
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Nightly coach → GitHub</h2>
        <p className="mb-3 text-xs text-slate-500">
          When the coach finds something only a code change can fix, "File for a fix" on More → Autopilot settings opens a GitHub issue
          labelled <code>coach</code>, which the scheduled coding agent picks up. Use a fine-grained token limited to
          this one repository with Issues read/write and nothing else. Names are cut to first names, and phone numbers,
          emails and street addresses are removed before anything is sent.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Txt label="Repository" value={form.githubRepo || ""} onChange={set("githubRepo")} placeholder="owner/repo" />
          <Secret label="Issues-only token" value={form.githubToken || ""} onChange={set("githubToken")} placeholder="github_pat_..." secret={form.__secrets?.githubToken} />
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Agent Outreach (RentCast)</h2>
        <p className="mb-3 text-xs text-slate-500">
          Powers the Agent Outreach page — active MLS listings with listing-agent contact info.
          Sign up at rentcast.io/api (free Developer tier: 50 requests/month, each returns up to
          500 listings). The zips/city here prefill the pull form.
        </p>
        <Secret label="RentCast API key" value={form.rentcastApiKey || ""} onChange={set("rentcastApiKey")} placeholder="..." secret={form.__secrets?.rentcastApiKey} />
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Txt label="Default zip codes" value={form.outreachZips || ""} onChange={set("outreachZips")} placeholder="98092, 98002" />
          <div className="grid grid-cols-2 gap-3">
            <Txt label="City" value={form.outreachCity || ""} onChange={set("outreachCity")} placeholder="Auburn" />
            <Txt label="State" value={form.outreachState || ""} onChange={set("outreachState")} placeholder="WA" />
          </div>
          <Num label="Max listing age" suffix="days" value={form.outreachDaysOld} onChange={set("outreachDaysOld")} />
        </div>

        {/* The daily sweep. Pull on the defaults above, import the most
            distressed new agents under the cap, and have the Conversation AI
            say hello. The import needs OUTREACH_IMPORTS_ENABLED on the broker;
            the hello needs "First text to new agents" on the agent playbook. */}
        <div className="mt-4 rounded-lg border border-slate-200 p-3">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.outreachAutopilot?.enabled)}
              onChange={(e) => setOutreachAuto("enabled")(e.target.checked)} />
            <span>
              <span className="font-semibold">Run outreach every day on its own</span>
              <span className="block text-xs text-slate-500">
                Each morning: pull the defaults above, pick the most distressed agents nobody has talked to, import them, and draft the first text.
                Nothing sends unless "first text about their listing" is ticked on the agent auto-send list.
              </span>
            </span>
          </label>
          {form.outreachAutopilot?.enabled && (
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Num label="New agents a day" suffix="0 = no cap" value={form.outreachAutopilot?.dailyCap ?? 12} onChange={setOutreachAuto("dailyCap")} />
              <label className="block">
                <span className="text-xs font-medium text-slate-600">Who says hello</span>
                <select className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  value={form.outreachAutopilot?.firstTouch || "app"} onChange={(e) => setOutreachAuto("firstTouch")(e.target.value)}>
                  <option value="app">The app writes it, in your voice (no GHL workflow)</option>
                  <option value="ghl">The GHL workflow template (trigger tag, as before)</option>
                  <option value="workflow">Enroll them in a GHL workflow I pick</option>
                </select>
              </label>
              {(form.outreachAutopilot?.firstTouch || "app") === "app" && (
                <p className="col-span-2 text-xs text-slate-500">
                  The first texts and the follow-ups are written on the chart at the top of More → Agent texts.
                </p>
              )}
              {(form.outreachAutopilot?.firstTouch || "app") === "app" && <div className="col-span-2"><FirstTextSamples /></div>}
              {form.outreachAutopilot?.firstTouch === "workflow" && (
                <WorkflowPick className="col-span-2" label="First-text workflow" workflows={outreachWorkflows}
                  value={form.outreachAutopilot?.workflowId || ""} onChange={setOutreachAuto("workflowId")}
                  hint="Only contacts the import creates are enrolled — anyone already in GHL is left alone." />
              )}
              <label className="col-span-2 block">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Counties, read in turn</span>
                <textarea className={INPUT_CLS} rows={3} placeholder={"King, WA\nPierce, WA\nSnohomish, WA"}
                  value={Array.isArray(form.outreachAutopilot?.counties) ? form.outreachAutopilot.counties.map((c) => `${c.county}, ${c.state}`).join("\n") : form.outreachAutopilot?.counties || ""}
                  onChange={(e) => setOutreachAuto("counties")(e.target.value)} />
                <span className="mt-1 block text-xs text-slate-500">
                  One "County, ST" per line (no state = WA). Each run reads the counties in turn from where the last run stopped, and keeps going to the next county until it has the day's number or its requests for the day are spent.
                  Requests are spread over the billing month and stop at your plan's number (RentCast bills every request past it). Blank = the zips/city defaults above.
                </span>
              </label>
              <label className="col-span-2 block">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">How to read them</span>
                <select className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  value={form.outreachAutopilot?.coverage || "counties"} onChange={(e) => setOutreachAuto("coverage")(e.target.value)}>
                  <option value="counties">One county at a time (a circle around each)</option>
                  <option value="statewide">The whole state in one read, kept to these counties (best on a paid plan); a county in another state is read on its own</option>
                </select>
                <span className="mt-1 block text-xs text-slate-500">
                  The whole-state read asks RentCast for every listing in the state and files each one under its county, so neighbouring counties don't overlap and rural edges aren't missed. Each county's agents still land in their own batch.
                </span>
              </label>
              <label className="col-span-2 flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" className="mt-1" checked={Boolean(form.outreachAutopilot?.zillowLookup?.enabled)}
                  onChange={(e) => setOutreachAuto("zillowLookup")({ ...(form.outreachAutopilot?.zillowLookup || {}), enabled: e.target.checked })} />
                <span>
                  Find a phone on Zillow for agents RentCast has none for
                  <span className="block text-xs text-slate-500">
                    Reads the agent's own listing on Zillow (about a fifth of a cent each, up to {form.outreachAutopilot?.zillowLookup?.perRun || 25} a pull) and keeps the phone only when Zillow's agent has the same last name. Never the office line.
                  </span>
                </span>
              </label>
              <Num label="Listed at least" suffix="days ago" value={form.outreachAutopilot?.minDaysOnMarket ?? 45} onChange={setOutreachAuto("minDaysOnMarket")} />
              <Num label="Max list price, $ (0 = any)" value={form.outreachAutopilot?.maxListPrice ?? 1500000} onChange={setOutreachAuto("maxListPrice")} />
              <Num label="Built in or before (0 = any)" value={form.outreachAutopilot?.maxYearBuilt ?? 0} onChange={setOutreachAuto("maxYearBuilt")} />
              <Num label="Requests kept for the Pull button" value={form.outreachAutopilot?.reserveRequests ?? 2} onChange={setOutreachAuto("reserveRequests")} />
              <Num label="RentCast requests a month (your plan; blank = 48)" value={form.outreachAutopilot?.monthlyRequests || ""} onChange={setOutreachAuto("monthlyRequests")} />
              <Num label="Plan renews on day (1–28)" value={form.outreachAutopilot?.cycleDay ?? 1} onChange={setOutreachAuto("cycleDay")} />
              <div className="col-span-2">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Property types</span>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {OUTREACH_PROPERTY_TYPES.map((t) => {
                    const on = (form.outreachAutopilot?.propertyTypes ?? OUTREACH_DEFAULT_TYPES).includes(t);
                    return (
                      <label key={t} className="flex items-center gap-1.5 text-sm text-slate-700">
                        <input type="checkbox" checked={on} onChange={(e) => {
                          const cur = form.outreachAutopilot?.propertyTypes ?? OUTREACH_DEFAULT_TYPES;
                          setOutreachAuto("propertyTypes")(e.target.checked ? [...cur, t] : cur.filter((x) => x !== t));
                        }} />
                        {t}
                      </label>
                    );
                  })}
                </div>
              </div>
              <label className="block">
                <span className="text-xs font-medium text-slate-600">Daily pull starts at (Pacific)</span>
                <select className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  value={form.outreachAutopilot?.hour ?? 10} onChange={(e) => setOutreachAuto("hour")(Number(e.target.value))}>
                  {[7, 8, 9, 10, 11, 12, 13, 14, 15].map((h) => <option key={h} value={h}>{h === 12 ? "12pm" : h > 12 ? `${h - 12}pm` : `${h}am`}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-600">Days it runs (Pacific) — the pull, the import, and the follow-ups</span>
                <select className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  value={form.outreachAutopilot?.days || (form.outreachAutopilot?.weekdaysOnly === false ? "all" : "mon_fri")}
                  onChange={(e) => { setOutreachAuto("days")(e.target.value); setOutreachAuto("weekdaysOnly")(e.target.value !== "all"); }}>
                  <option value="mon_fri">Monday to Friday</option>
                  <option value="sun_fri">Sunday to Friday</option>
                  <option value="all">Every day</option>
                </select>
              </label>
              <label className="col-span-2 flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={form.outreachAutopilot?.requireDistress !== false}
                  onChange={(e) => setOutreachAuto("requireDistress")(e.target.checked)} />
                <span>
                  Only agents with a distressed listing
                  <span className="block text-xs text-slate-500">
                    A price cut, or a house built before 1980. A cheap $/sqft alone doesn't count (that finds finished houses in slow towns), and neither does days on market — every listing the sweep pulls is already that old.
                  </span>
                </span>
              </label>
              {form.outreachAutopilot?.requireDistress !== false && (
                <label className="col-span-2 block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Share of first texts to agents with turnkey listings</span>
                  <span className="flex items-center gap-2">
                    <input type="number" min={0} max={100} className={`${INPUT_CLS} w-24`} value={form.outreachAutopilot?.turnkeyShare ?? 0}
                      onChange={(e) => setOutreachAuto("turnkeyShare")(e.target.value === "" ? 0 : Math.min(100, Math.max(0, Number(e.target.value) || 0)))} />
                    <span className="text-sm text-slate-500">%</span>
                  </span>
                  <span className="mt-1 block text-xs text-slate-500">
                    The off-market deals with committed buyers started on turnkey listings: the agent said "it's turnkey", we asked about their other fixers, and they brought us their next house. This share of the day goes to those agents, and their first text leans on that ask. 0 = distressed listings only.
                  </span>
                </label>
              )}
              <label className="col-span-2 flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" className="mt-1" checked={Boolean(form.outreachAutopilot?.followUpEnabled)}
                  onChange={(e) => setOutreachAuto("followUpEnabled")(e.target.checked)} />
                <span>
                  Follow up with agents who never answered
                  <span className="block text-xs text-slate-500">
                    Agents enrolled by this sweep with no reply (no text or call back, nothing inbound in GHL) go into a second workflow.
                  </span>
                </span>
              </label>
              {form.outreachAutopilot?.followUpEnabled && (
                <>
                  <Num label="Follow up after" suffix="days" value={form.outreachAutopilot?.followUpDays ?? 14} onChange={setOutreachAuto("followUpDays")} />
                  <WorkflowPick label="Follow-up workflow" workflows={outreachWorkflows}
                    value={form.outreachAutopilot?.followUpWorkflowId || ""} onChange={setOutreachAuto("followUpWorkflowId")} />
                </>
              )}
            </div>
          )}
          <div className="mt-4 border-t border-slate-100 pt-4">
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-1" checked={Boolean(form.outreachAutopilot?.pulse?.enabled)}
                onChange={(e) => setAgentPulse("enabled")(e.target.checked)} />
              <span>
                <span className="font-semibold">Check in with every agent</span>
                <span className="block text-xs text-slate-500">
                  Agents who have written back hear from us every few weeks — about a new distressed listing of theirs when there is one, the house
                  they had with us once its follow-ups end, or what's coming up. Agents who never answered hear only about a new listing of theirs,
                  and stop after a few with nothing back. Anyone another follow-up, a live offer, a deal or a waiting reply already has is left to it.
                  Drafts wait in their reply box (the offer pane or the Companion window) until you let them send themselves.
                </span>
              </span>
            </label>
            <div className="mt-3 space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">How the check-ins should sound (optional)</span>
                <textarea className={`${INPUT_CLS} h-20`} maxLength={600} value={form.outreachAutopilot?.pulse?.voice || ""}
                  placeholder="e.g. Two sentences at most. If we talked about a house, mention it by street. Friendly, never salesy."
                  onChange={(e) => setAgentPulse("voice")(e.target.value)} />
                <span className="mt-1 block text-xs text-slate-500">
                  Each check-in opens on one real thing from your history with that agent (something they told you, the last house, their market) and
                  asks what's coming up. Your notes here steer the rest. Save, then write samples to hear it.
                </span>
              </label>
              <AgentPulseSamples />
              <TierDripsCleanup pulseOn={Boolean(form.outreachAutopilot?.pulse?.enabled)} pulse={form.outreachAutopilot?.pulse || {}}
                onPick={setAgentPulse("replacesWorkflowIds")} />
            </div>
            {form.outreachAutopilot?.pulse?.enabled && (
              <div className="mt-3 grid grid-cols-2 gap-3">
                <Num label="Check-ins a day" suffix="0 = no cap" value={form.outreachAutopilot?.pulse?.dailyCap ?? 20} onChange={setAgentPulse("dailyCap")} />
                <Num label="Every" suffix="days" value={form.outreachAutopilot?.pulse?.everyDays ?? 21} onChange={setAgentPulse("everyDays")} />
                <Num label="Never-answered agents, at most every" suffix="days" value={form.outreachAutopilot?.pulse?.coldEveryDays ?? 60} onChange={setAgentPulse("coldEveryDays")} />
                <Num label="Stop never-answered agents after" suffix="texts" value={form.outreachAutopilot?.pulse?.coldMaxUnanswered ?? 3} onChange={setAgentPulse("coldMaxUnanswered")} />
                <Num label="Agents gone quiet: listings only after" suffix="unanswered, 0 = never" value={form.outreachAutopilot?.pulse?.engagedMaxUnanswered ?? 6} onChange={setAgentPulse("engagedMaxUnanswered")} />
                <label className="col-span-2 flex items-start gap-2 text-sm text-slate-700">
                  <input type="checkbox" className="mt-1" checked={Boolean(form.outreachAutopilot?.pulse?.autoSend)}
                    onChange={(e) => setAgentPulse("autoSend")(e.target.checked)} />
                  <span>
                    Let them send themselves
                    <span className="block text-xs text-slate-500">
                      A check-in that names no number and passes every check goes on its own, spread across the afternoon. Off: each waits for your Send in the offer pane or the Companion window.
                    </span>
                  </span>
                </label>
                <label className="col-span-2 flex items-start gap-2 text-sm text-slate-700">
                  <input type="checkbox" className="mt-1" checked={Boolean(form.outreachAutopilot?.pulse?.thanksAutoSend)}
                    onChange={(e) => setAgentPulse("thanksAutoSend")(e.target.checked)} />
                  <span>
                    Let the thank-you after a close send itself
                    <span className="block text-xs text-slate-500">
                      A few days after a deal of theirs closes, the agent is thanked and asked whether anything else like it has crossed their desk. Skipped when you already texted them since the close. Off: it waits for your Send in the offer pane or the Companion window.
                    </span>
                  </span>
                </label>
                <div className="col-span-2"><AgentPulsePreview /></div>
              </div>
            )}
          </div>
        </div>
      </section>
      </>)}

      {mode === "offers" && (
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-1 text-sm font-bold">GHL pipeline mirror</h2>
        <p className="mb-3 text-xs text-slate-500">
          The app is the truth. This writes it onto GHL's Opportunities board — one opportunity per property per side, in the
          pipeline and stage you map each lane to — every fifteen minutes, one way. A stage dragged in GHL is overwritten next pass.
          Needs opportunities.readonly and opportunities.write on the Private Integration.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={Boolean(form.ghlMirror?.enabled)} onChange={(e) => setMirror({ enabled: e.target.checked })} />
          <span className="font-semibold">Mirror the board onto GHL Opportunities</span>
        </label>
        {form.ghlMirror?.enabled && (
          <div className="mt-3 space-y-4">
            {pipelines?.scopeMissing && <p className="text-xs text-amber-700">{pipelines.error}</p>}
            {[["acquisitions", "Acquisitions", null, null],
              ["dispositions", "Dispositions (deals to buyers)", DISPO_STAGES, { under_contract: "Under contract", buyer_found: "Buyer found", assigned: "Assigned", closed: "Closed (won)", fell_through: "Fell through (lost)" }]].map(([side, title, keysIn, labelsIn]) => {
              const cfg = (form.ghlMirror || {})[side] || {};
              const pl = (pipelines?.list || []).find((p) => p.id === cfg.pipelineId);
              const tiers = side === "acquisitions" && (cfg.mode || "tiers") === "tiers";
              const keys = keysIn || (tiers ? TIER_KEYS : [...ACQ_LANES, ...ACQ_TERMINAL]);
              const labels = labelsIn || (tiers
                ? { "tier-1": "Tier 1 — has a deal / new property", "tier-2": "Tier 2 — open to investors", "tier-3": "Tier 3 — passed / no fit", none: "No tier yet (optional)" }
                : { ready: "Not sent", floated: "Floated", sent: "Sent", countered: "Countered", needs_review: "Needs review", dead: "Passed / no response (marked lost)", won: "Under contract (marked won)" });
              return (
                <div key={side} className="rounded-lg border border-slate-200 p-3">
                  <div className="mb-2 flex flex-wrap items-center gap-3">
                    <span className="text-sm font-semibold">{title}</span>
                    {side === "acquisitions" && (
                      <select className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={cfg.mode || "tiers"}
                        onChange={(e) => setMirrorSide(side, { mode: e.target.value, stages: {} })}
                        title="Tiers: one opportunity per agent, in the stage their tier tag maps to — the way your Acquisitions pipeline reads. Lanes: one per property, by where the offer sits on the board.">
                        <option value="tiers">one per agent, by tier (tier-1 / tier-2 / tier-3)</option>
                        <option value="lanes">one per property, by offer lane</option>
                      </select>
                    )}
                  </div>
                  {tiers && cfg.pipelineId && (
                    <p className="mb-2 text-xs text-slate-500">
                      An agent's tier is their tier tag — the one the Conversation AI's rules set and your workflows read — with a live deal counting as Tier 1.
                      Tag snapshots older than a day are re-read from GHL, and a tier the bot moves is written to the pipeline at once.
                    </p>
                  )}
                  <label className="block">
                    <span className="text-xs font-medium text-slate-600">GHL pipeline</span>
                    {pipelines?.list?.length ? (
                      <select className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" value={cfg.pipelineId || ""}
                        onChange={(e) => { const p = pipelines.list.find((x) => x.id === e.target.value); setMirrorSide(side, { pipelineId: e.target.value, pipelineName: p?.name || "", stages: {} }); }}>
                        <option value="">Not mirrored</option>
                        {pipelines.list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    ) : (
                      <input className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" placeholder={pipelines ? "pipeline id" : "loading pipelines…"}
                        value={cfg.pipelineId || ""} onChange={(e) => setMirrorSide(side, { pipelineId: e.target.value })} />
                    )}
                  </label>
                  {cfg.pipelineId && (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {keys.map((k) => (
                        <label key={k} className="block">
                          <span className="text-xs text-slate-600">{labels[k]}</span>
                          {pl ? (
                            <select className="mt-0.5 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" value={cfg.stages?.[k] || ""} onChange={(e) => setMirrorStage(side, k, e.target.value)}>
                              <option value="">— leave the stage alone —</option>
                              {pl.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </select>
                          ) : (
                            <input className="mt-0.5 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" placeholder="stage id" value={cfg.stages?.[k] || ""} onChange={(e) => setMirrorStage(side, k, e.target.value)} />
                          )}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
              <button type="button" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                disabled={mirrorRun === "running"} title="Save your mapping first if you changed it, then write every offer whose GHL opportunity is behind"
                onClick={async () => { setMirrorRun("running"); try { setMirrorRun(await runGhlMirror()); } catch (e) { setMirrorRun({ error: e.message }); } }}>
                Sync now
              </button>
              {mirrorRun && mirrorRun !== "running" && (
                <span className={mirrorRun.error ? "text-red-700" : ""}>{mirrorRun.error || `wrote ${mirrorRun.wrote} of ${mirrorRun.considered}${mirrorRun.errors?.length ? ` · ${mirrorRun.errors[0]}` : ""}`}</span>
              )}
              {pipelines?.lastRun?.at && !mirrorRun && <span>last pass {new Date(pipelines.lastRun.at).toLocaleString()} · wrote {pipelines.lastRun.doc?.wrote ?? 0}</span>}
            </div>
          </div>
        )}
      </section>
      )}

      {(mode === "offers" || mode === "dispo") && (
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Dispositions (investor book)</h2>
        <p className="mb-3 text-xs text-slate-500">
          Which GHL contacts count as cash buyers, and how a blast is tagged. Syncing pulls every
          contact carrying one of these tags into the Investors page. Buy-box search uses the
          Anthropic key above; without one the structured filters still work, just without AI
          ranking and reasons.
        </p>
        <Txt label="Investor tags" value={form.dispoTags || ""} onChange={set("dispoTags")}
          placeholder="investor, investor-active, investor-stale, on-deal, disposition-*" />
        <p className="mt-1 text-xs text-slate-500">
          Comma separated. A trailing <span className="font-mono">*</span> matches a family of tags —
          <span className="font-mono"> disposition-*</span> picks up every market you blast to, including
          ones you add later, without editing this again. Leave blank for the defaults
          (<span className="font-mono">investor, investor-active, investor-stale, on-deal</span>).
        </p>
        <div className="mt-3">
          <Txt label="Blast tag prefix" value={form.dispoBlastTagPrefix || ""} onChange={set("dispoBlastTagPrefix")}
            placeholder="dispo" />
          <p className="mt-1 text-xs text-slate-500">
            Each blast gets its own "&lt;prefix&gt;-&lt;deal&gt;" tag so you can target one blast in GHL later.
            Live sends also need DISPO_BLASTS_ENABLED=true on the broker.
          </p>
        </div>

        {/* The selling side on its own. Blasts from the app are outbound
            drafts the scheduler sends, staggered; the rest are guarded. */}
        <div className="mt-4 space-y-3 rounded-lg border border-slate-200 p-3">
          <div className="text-sm font-semibold">Dispositions autopilot</div>
          {/* One buyer, one week (shared/buyer-touch.js, 2026-10-05). */}
          <div className="rounded-md bg-slate-50 p-2.5">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={form.dispoAutopilot?.touchBudget?.enabled !== false} onChange={(e) => setTouch("enabled")(e.target.checked)} />
              <span>
                <span className="font-medium">A buyer hears from the machine at most so often</span>
                <span className="mt-1 block text-xs text-slate-500">
                  Deal texts, follow-ups, pulse checks and walkthrough texts all count; answers to their texts and anything you send don't.
                  A deal text goes the day the deal is signed and counts as their text that week, unless you tick the box below.
                  Walkthrough reminders still go to buyers who booked a time.
                </span>
              </span>
            </label>
            {form.dispoAutopilot?.touchBudget?.enabled !== false && (
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <Num label="A week, to a buyer who never wrote back" value={form.dispoAutopilot?.touchBudget?.quietPerWeek ?? 1} onChange={setTouch("quietPerWeek")} />
                <Num label="A week, to a buyer we're talking to" value={form.dispoAutopilot?.touchBudget?.talkingPerWeek ?? 2} onChange={setTouch("talkingPerWeek")} />
                <Num label="Talking = wrote back within" suffix="days" value={form.dispoAutopilot?.touchBudget?.talkingDays ?? 30} onChange={setTouch("talkingDays")} />
                <Num label="Most deals in one text" value={form.dispoAutopilot?.touchBudget?.bundleMax ?? 3} onChange={setTouch("bundleMax")} />
                <label className="flex items-start gap-2 text-sm sm:col-span-2">
                  <input type="checkbox" className="mt-1" checked={form.dispoAutopilot?.touchBudget?.holdDealTexts === true} onChange={(e) => setTouch("holdDealTexts")(e.target.checked)} />
                  <span>Deal texts wait for the weekly limit too<span className="block text-xs text-slate-500">Off: everyone who fits gets the deal the day it's signed. On: a buyer over their week gets it when their week opens, in one text with anything else new for them.</span></span>
                </label>
              </div>
            )}
          </div>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">How a blast goes out</span>
            <select className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
              value={form.dispoAutopilot?.sendWith || "app"} onChange={(e) => setDispoAuto("sendWith")(e.target.value)}>
              <option value="app">From the app — one text per buyer, staggered, recorded (drafts until "sent them a deal" is ticked)</option>
              <option value="ghl">The GHL workflow — the app only applies the trigger tag</option>
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="col-span-2 block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">The package link in a deal text</span>
              <select className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                value={form.dispoAutopilot?.blastLink || "always"} onChange={(e) => setDispoAuto("blastLink")(e.target.value)}>
                <option value="on_reply">Send it when they answer (the text offers photos and numbers)</option>
                <option value="always">In the first text</option>
              </select>
              <span className="mt-1 block text-xs text-slate-500">
                Carriers block texts with links far more often: deal texts with the link were blocked about a third of the time to buyers who'd never written back, the same texts without it almost never. Emailed deals always carry the link.
              </span>
            </label>
            <Num label="Seconds between texts" value={form.dispoAutopilot?.spreadSec ?? 60} onChange={setDispoAuto("spreadSec")} />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.autoBlastOnPromote)} onChange={(e) => setDispoAuto("autoBlastOnPromote")(e.target.checked)} />
            <span><span className="font-semibold">Blast on promote</span><span className="block text-xs text-slate-500">When an offer becomes a deal, send it to everyone who bought in its city or told us they buy in its city, ZIP or region, whatever their tier, best fit first. Each morning after, anyone new who fits and hasn't had it, until a buyer commits. A borrower-list region tag alone isn't enough. Never to a buyer whose own buy box rules it out, or who is on another live deal. A mobile home goes only to buyers who said they buy them, wherever they are on file.</span></span>
          </label>
          {/* A buyer with no phone (2026-10-01: fourteen of the twenty mobile
              home buyers had only an email). Drafting is on; sending is yours. */}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={form.dispoAutopilot?.email?.draft !== false}
              onChange={(e) => setDispoAuto("email")({ ...(form.dispoAutopilot?.email || {}), draft: e.target.checked })} />
            <span><span className="font-semibold">Email the deal to buyers with no phone</span><span className="block text-xs text-slate-500">A buyer who fits a wave but has only an email gets the deal by email: a subject line with what it is and the price, the same facts as the text, their package link. A buyer who asked for deals by email (Deals by email on their record) gets each deal by email as well as the text. They wait for your Send in the Companion window.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm pl-6">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.email?.autoSend)}
              onChange={(e) => setDispoAuto("email")({ ...(form.dispoAutopilot?.email || {}), autoSend: e.target.checked })} />
            <span><span className="font-semibold">Emailed deals send themselves</span><span className="block text-xs text-slate-500">Off: each one waits for you to press Send. On: they go out staggered like the texts, under the same switches.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.dataroomOnPromote)} onChange={(e) => setDispoAuto("dataroomOnPromote")(e.target.checked)} />
            <span><span className="font-semibold">Build the buyer package on promote</span><span className="block text-xs text-slate-500">When an offer becomes a deal, build its dataroom straight away, before any wave, so every "want the details?" has a package behind it. A deal still without one a day after contract shows as a deal leak on More → Line either way.</span></span>
          </label>
          {/* The buyer walkthrough (shared/showing.js). Asking isn't committing:
              a blast may ask on its own; confirming a buyer's time stays yours. */}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={form.dispoAutopilot?.showings?.askInBlast !== false}
              onChange={(e) => setDispoAuto("showings")({ ...(form.dispoAutopilot?.showings || {}), askInBlast: e.target.checked })} />
            <span><span className="font-semibold">Blasts ask buyers to walk it</span><span className="block text-xs text-slate-500">A blast ends on the walkthrough: the deal's window ("Walkthrough is Sat Oct 3, 10am-12pm. Can you make it?") or, with none set, when they could get out to see it. Replies that say yes are drafts for you to confirm.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.showings?.askAgentOnPromote)}
              onChange={(e) => setDispoAuto("showings")({ ...(form.dispoAutopilot?.showings || {}), askAgentOnPromote: e.target.checked })} />
            <span><span className="font-semibold">Ask the listing agent for a walkthrough window on promote</span><span className="block text-xs text-slate-500">When an offer becomes a deal, text the listing agent asking for a day and an hour window for buyers, and whether they let them in or there's a lockbox. You set the window on the deal when they answer.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.showings?.remindDayBefore)}
              onChange={(e) => setDispoAuto("showings")({ ...(form.dispoAutopilot?.showings || {}), remindDayBefore: e.target.checked })} />
            <span><span className="font-semibold">Remind buyers the afternoon before a walkthrough</span><span className="block text-xs text-slate-500">Between 3 and 6pm Pacific the day before a window, one text to each buyer who said they're coming: see you tomorrow, the time, how they get in (only what the deal's access says). Once per buyer per window.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.showings?.followUpAfter)}
              onChange={(e) => setDispoAuto("showings")({ ...(form.dispoAutopilot?.showings || {}), followUpAfter: e.target.checked })} />
            <span><span className="font-semibold">Follow up after a walkthrough</span><span className="block text-xs text-slate-500">Two hours to two days after a window, one text to each buyer who came or said they would: how did it look, do they want it. Never to a no-show, a buyer who said they couldn't make it, or one who already answered.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm pl-6">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.showings?.autoSend)}
              onChange={(e) => setDispoAuto("showings")({ ...(form.dispoAutopilot?.showings || {}), autoSend: e.target.checked })} />
            <span><span className="font-semibold">Walkthrough texts send themselves</span><span className="block text-xs text-slate-500">Off: they wait for your Send in the Companion window. Confirming a buyer's time is always yours.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.autoInvite)} onChange={(e) => setDispoAuto("autoInvite")(e.target.checked)} />
            <span><span className="font-semibold">Dataroom link on its own</span><span className="block text-xs text-slate-500">When a buyer already evaluating a deal asks for details and their buy box fits it — or they rank 60+ for the deal and aren't Cold — the tracked link is texted without a click. A cold "send me details" still asks you.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.paperworkOnCommit)} onChange={(e) => setDispoAuto("paperworkOnCommit")(e.target.checked)} />
            <span><span className="font-semibold">Draft the assignment when a buyer commits</span><span className="block text-xs text-slate-500">The assignment PDF is generated from the deal and the buyer for you to review. Nothing is sent.</span></span>
          </label>
          {/* The delivery check's one retry (delivery-watch.js, 2026-11-09). */}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.retryBlocked)} onChange={(e) => setDispoAuto("retryBlocked")(e.target.checked)} />
            <span><span className="font-semibold">Send a blocked deal text once more without the link</span><span className="block text-xs text-slate-500">When the carrier blocks a deal text, the same text goes once more with no link, to that buyer for that deal, never a third time. It goes by itself only if the first one did. Needs the delivery check on (Conversation AI).</span></span>
          </label>
        </div>

        {/* Between deals. The pool only ever hears from us when we're selling;
            this asks a few of them a day whether they're buying and what. */}
        <label className="mt-4 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.bookSync?.enabled)} onChange={(e) => setDispoAuto("bookSync")({ ...(form.dispoAutopilot?.bookSync || {}), enabled: e.target.checked })} />
          <span><span className="font-semibold">Sync the investor list from GHL every night at 4am</span><span className="block text-xs text-slate-500">Brings in new buyers, tag changes and fields edited in GHL, the same as pressing Sync on Dispositions. What investors text us reaches the list straight away either way. Reads GHL only; nothing is sent.</span></span>
        </label>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.reads?.enabled)} onChange={(e) => setDispoAuto("reads")({ ...(form.dispoAutopilot?.reads || {}), enabled: e.target.checked })} />
          <span><span className="font-semibold">Keep "In their words" current every night at 5am</span><span className="block text-xs text-slate-500">Re-reads each investor's texts, emails and calls once their thread has moved, and keeps what they said about how they buy, word for word, on Dispositions. One AI call per thread that moved (up to {form.dispoAutopilot?.reads?.maxPerRun || 150} a night). Nothing is sent, and their buy box only changes when you press Add to buy box.</span></span>
        </label>
        <div className="mt-4 space-y-3 rounded-lg border border-slate-200 p-3">
          <div className="text-sm font-semibold">Pulse check between deals</div>
          <p className="text-xs text-slate-500">
            A few buyers each workday get one personal text with no deal in it: are you buying right now, and what's your
            buy box. The bot writes each one from their thread and record (deals we've sent, the city they last bought in,
            what they buy). Buyers who never wrote back go first; buyers you've talked with keep a share of every day.
            Nobody mid-conversation, just blasted, on a live deal, or opted out.
          </p>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.pulse?.enabled)} onChange={(e) => setPulse("enabled")(e.target.checked)} />
            <span><span className="font-semibold">Draft pulse checks every workday at 11am</span><span className="block text-xs text-slate-500">They wait in the Companion window for you to read, edit and send.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.pulse?.autoSend)} onChange={(e) => setPulse("autoSend")(e.target.checked)} />
            <span><span className="font-semibold">Let them send themselves</span><span className="block text-xs text-slate-500">Spread across the day. A draft that names any number, or that the bot flagged, still waits for you. Needs DISPO_BLASTS_ENABLED=true on the broker.</span></span>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <Num label="Buyers a day" value={form.dispoAutopilot?.pulse?.dailyCap ?? 10} onChange={setPulse("dailyCap")} />
            <Num label="Same buyer again after" suffix="days" value={form.dispoAutopilot?.pulse?.everyDays ?? 90} onChange={setPulse("everyDays")} />
            <Num label="Skip anyone texted in the last" suffix="days" value={form.dispoAutopilot?.pulse?.quietDays ?? 7} onChange={setPulse("quietDays")} />
            <Num label="Share for buyers we've talked with" suffix="%" value={form.dispoAutopilot?.pulse?.conversedShare ?? 20} onChange={setPulse("conversedShare")} />
            <Num label="Same buyer again, if they never wrote back" suffix="days" value={form.dispoAutopilot?.pulse?.quietEveryDays ?? form.dispoAutopilot?.pulse?.everyDays ?? 90} onChange={setPulse("quietEveryDays")} />
            <Num label="After a deal they never answered, ask what fits" suffix="days later" value={form.dispoAutopilot?.pulse?.afterDealDays ?? 10} onChange={setPulse("afterDealDays")} />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={form.dispoAutopilot?.pulse?.afterDeal !== false} onChange={(e) => setPulse("afterDeal")(e.target.checked)} />
            <span><span className="font-semibold">Ask buyers who never answered a deal what fits them</span><span className="block text-xs text-slate-500">Instead of nudging them about that house, they go first in line for a pulse check that uses it as the way in ("guessing Lake Forest Park wasn't your kind of house — what is?"). Two pulses in a row with no answer and they're asked again in 90 days, not sooner.</span></span>
          </label>
          <label className="block text-sm">
            <span className="font-semibold">How you want these to sound</span>
            <textarea rows={3} className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              placeholder="e.g. short, like a friend who flips too, never a pitch; I'm Matt and I pass along what I can't take on"
              value={form.dispoAutopilot?.pulse?.voice || ""} onChange={(e) => setPulse("voice")(e.target.value)} />
          </label>
          <BuyerPulsePreview />
          <BuyerPulseSamples />
        </div>
      </section>
      )}

      {(mode === "offers" || mode === "dispo") && (
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Property photos from Google Drive</h2>
        <p className="mb-3 text-xs text-slate-500">
          Lets the dataroom photo box take a Drive <em>folder</em> link and import everything in it,
          instead of one photo at a time. A plain API key is all it needs — no Google sign-in — because
          it only ever reads folders you've shared "Anyone with the link".
        </p>
        <Secret label="Google API key" value={form.googleApiKey || ""} onChange={set("googleApiKey")} placeholder="AIza..." secret={form.__secrets?.googleApiKey} />
        <p className="mt-1 text-xs text-slate-500">
          console.cloud.google.com → APIs &amp; Services → <span className="font-mono">Enable APIs</span> →
          Google Drive API, then Credentials → Create credentials → API key. Restrict it to the Drive API.
          Leave any HTTP-referrer restriction off — the broker calls from a server, not a browser.
        </p>
      </section>
      )}

      {mode === "offers" && (<>
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Company (printed on the document)</h2>
        <div className="grid grid-cols-2 gap-3">
          <Txt label="Company name" value={form.company.name} onChange={setCo("name")} placeholder="Shep Flips" />
          <Txt label="Tagline" value={form.company.tagline} onChange={setCo("tagline")} placeholder="Cash offers on listed property" />
          <Txt label="Signer" value={form.company.signer} onChange={setCo("signer")} placeholder="Matt Shepherd" />
          <Txt label="Phone" value={form.company.phone} onChange={setCo("phone")} placeholder="(206) 555-0142" />
          <Txt label="Email" value={form.company.email} onChange={setCo("email")} placeholder="matt@shepflips.com" />
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-1 text-sm font-bold">Investor page header</h2>
        <p className="mb-3 text-xs text-slate-500">
          The wordmark across the top of every investor-facing page — deal packages, teasers, and the
          portfolio. These are read live, so editing them here rebrands links you have already sent.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Txt label="Wordmark" value={form.company.wordmark || ""} onChange={setCo("wordmark")}
            placeholder="Shep·Flips" />
          <Txt label="Logo image URL (optional)" value={form.company.logoUrl || ""} onChange={setCo("logoUrl")}
            placeholder="https://shepflips.com/logo.png" />
          <Hex label="Wordmark color" value={form.company.brandPrimary || ""} onChange={setCo("brandPrimary")}
            placeholder="#0F172A" />
          <Hex label="Accent color" value={form.company.brandAccent || ""} onChange={setCo("brandAccent")}
            placeholder="#2563EB" />
        </div>
        <p className="mt-1 text-xs text-slate-500">
          A middle dot (·) in the wordmark renders in the accent color — "Shep·Flips" reads as SHEP·FLIPS
          with a colored dot. Blank falls back to the company name, and the tagline above prints beneath it.
          Leave the logo URL blank to use the built-in house mark, drawn in the two colors above; point it
          at your own image (https only) to use that instead.
        </p>
        <div className="mt-4">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Header links</h3>
          <p className="mb-3 text-xs text-slate-500">
            The first link is where the wordmark points; the rest become nav. Mark one as CTA to render it
            as a button — on phones the plain links hide and only the CTA survives.
          </p>
          <BrandLinksEditor value={form.company.brandLinks} onChange={setCo("brandLinks")} />
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-1 text-sm font-bold">Purchase &amp; sale agreement (the official offer)</h2>
        <p className="mb-3 text-xs text-slate-500">
          Standing values for the Washington PSA — the signable agreement generated from an offer
          (New Offer → result → <b>Generate Offer PSA</b>). These are the parts that are the same on
          every deal; price, dates and the legal description are filled in per offer. The clause
          language itself is fixed: its section numbers are cross-referenced inside the document, so
          it isn't edited here. Not legal advice — have a Washington real estate attorney read the
          document once before you send it.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Txt label="Buyer entity" value={form.psa.buyerEntity} onChange={setPsa("buyerEntity")}
            placeholder="Shep Flips Holdings LLC" />
          <Txt label="Entity formed in" value={form.psa.buyerEntityState} onChange={setPsa("buyerEntityState")}
            placeholder="Washington" />
          <Txt label="Title / escrow company" value={form.psa.titleCompany} onChange={setPsa("titleCompany")}
            placeholder="Rainier Title" />
          <Txt label="Escrow officer" value={form.psa.titleOfficer} onChange={setPsa("titleOfficer")} />
          <Txt label="Escrow phone" value={form.psa.titlePhone} onChange={setPsa("titlePhone")} />
          <Txt label="Hard money lender" value={form.psa.lenderName} onChange={setPsa("lenderName")}
            placeholder="Named on the proof-of-funds letter" />
          <Num label="Feasibility period" suffix="days" value={form.psa.feasibilityDays} onChange={setPsa("feasibilityDays")} />
          <Num label="Closing after approval" suffix="days" value={form.psa.closingDays} onChange={setPsa("closingDays")} />
          <Num label="Accept changed terms within" suffix="business days" value={form.psa.counterDays} onChange={setPsa("counterDays")} />
        </div>
        <div className="mt-4 grid grid-cols-1 gap-3">
          <ExhibitField label="Exhibit — earnest money check" kind="emdCheck"
            value={form.psa.emdCheckUrl} onChange={setPsa("emdCheckUrl")}
            hint="A scan or photo of the check made out to the closing agent. PDF, JPEG or PNG, up to 8MB." />
          <ExhibitField label="Exhibit — proof of funds letter" kind="proofOfFunds"
            value={form.psa.proofOfFundsUrl} onChange={setPsa("proofOfFundsUrl")}
            hint="Your lender's POF letter. Attached and cited only when a lender is named above." />
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Exhibits are read fresh each time an agreement is generated, so replacing a file here updates
          every agreement you produce afterwards. Leave one blank and the agreement quietly drops both
          its page and the sentence that cites it.
        </p>

        <div className="mt-4 border-t border-slate-100 pt-4">
          <label className="flex cursor-pointer items-start gap-2.5">
            <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300"
              checked={Boolean(form.psa.autoSign)}
              onChange={(e) => setPsa("autoSign")(e.target.checked)} />
            <span>
              <span className="block text-sm font-semibold">Pre-sign every agreement</span>
              <span className="block text-xs text-slate-500">
                Signs the buyer line on the agreement and both addenda in script, dated to the
                agreement's effective date, so ten offers a day isn't ten signatures a day. The
                seller's line is always left blank.
              </span>
            </span>
          </label>
          {form.psa.autoSign && (
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Txt label="Signature" value={form.psa.signatureName} onChange={setPsa("signatureName")}
                placeholder={form.company.signer || "Matthew Shepherd"} />
              <Txt label="Title / capacity" value={form.psa.signatureCapacity} onChange={setPsa("signatureCapacity")}
                placeholder="Manager" />
              <p className="col-span-2 text-xs text-amber-700">
                A pre-signed offer is binding the moment the seller signs it. Your exits are the
                feasibility period (§ 6) and the expiry date on each offer — check both are set the way
                you want before turning this on. Blank falls back to the signer name above.
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-1 text-sm font-bold">Generic purchase contract (non-WA)</h2>
        <p className="mb-3 text-xs text-slate-500">
          Clause language for the generic, multi-state contract (New Offer → result → Generate purchase
          contract). The Washington agreement above is the one to send on a WA listing; this is the
          fallback for everything else.
          Clauses are numbered by their position here, so reference other clauses by name ("under the
          Inspection Period paragraph"), never by number. Not legal advice — have your attorney review
          your template.
        </p>
        <ClauseEditor value={form.contractTemplate} defaults={DEFAULT_CONTRACT_CLAUSES}
          tokens={CONTRACT_TOKENS} onChange={setTemplate("contractTemplate")} />
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-1 text-sm font-bold">Assignment contract (dispositions)</h2>
        <p className="mb-3 text-xs text-slate-500">
          Clause language for the Assignment of Contract agreement — the document your dispositions
          side sends to the END BUYER (assignee), never the seller. Generated from an offer's result
          page or History → Generate assignment. Clauses are numbered by their position here, so
          reference other clauses by name, never by number. Not legal advice — have your attorney
          review your template.
        </p>
        <ClauseEditor value={form.assignmentTemplate} defaults={DEFAULT_ASSIGNMENT_CLAUSES}
          tokens={ASSIGNMENT_TOKENS} onChange={setTemplate("assignmentTemplate")} />
      </section>
      </>)}

      <div className="flex items-center gap-3">
        <button type="button" disabled={saving} onClick={save}
          className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40 hover:bg-blue-700">
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
          Save settings
        </button>
        {saved && <span className="text-sm font-medium text-emerald-700">Saved ✓</span>}
        {error && <span className="text-sm text-red-700">{error}</span>}
      </div>
      {showFields && <FieldsManager onClose={() => setShowFields(false)} />}
    </div>
  );
}

// The one-time move off GHL's old stages (New Lead, Contacted, Tier 3,
// Negotiations, Passed on Offer, Not a Good Deal, Contract Sent, Lost). Check
// first; Move takes up to 300 a press. Then delete the empty stages in GHL.
function OldStagesMove() {
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const run = (apply) => { setBusy(apply ? "move" : "check"); setErr(""); migratePipeline(apply).then(setR).catch((e) => setErr(e.message)).finally(() => setBusy("")); };
  const c = r?.counts || {};
  return (
    <div className="mt-4 border-t border-slate-100 pt-3" data-testid="old-stages-move">
      <div className="mb-2 text-xs text-slate-500">
        <span className="font-semibold text-slate-700">Move off the old stages, once.</span> Live offers go where they put the agent, replied
        agents to Tier 2, never-replied agents' cards are closed (they stay in outreach). Then delete the empty stages in GHL.
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium hover:bg-slate-50" disabled={Boolean(busy)} onClick={() => run(false)}>
          {busy === "check" ? "Checking…" : "Check"}
        </button>
        {r && c.planned > 0 && (
          <button type="button" className="rounded-lg bg-slate-800 px-3 py-1 text-xs font-medium text-white hover:bg-slate-700" disabled={Boolean(busy)} onClick={() => run(true)}>
            {busy === "move" ? "Moving…" : `Move ${Math.min(300, c.planned)} now`}
          </button>
        )}
        {err && <span className="text-xs text-red-700">{err}</span>}
      </div>
      {r && (
        <div className="mt-2 text-xs text-slate-600">
          <div>{c.old || 0} cards in old stages · {c.planned || 0} to move · {c.blocked || 0} held back by a nurture workflow · {c.manual || 0} with two open cards{r.apply ? ` · ${r.applied} moved, ${r.left} left` : ""}</div>
          <ul className="mt-1 list-disc pl-5">
            {Object.entries(c.byMove || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => <li key={k}>{k}: {n}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
