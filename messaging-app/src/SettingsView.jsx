// SettingsView.jsx — everything set once for the whole location: one form in
// closed groups and one Save (2026-12-16; it was 30 sections in a column).
//
// What it hides it keeps. Every value stays in the form, and a save writes
// only what was changed here over what is stored now (settingsToSave), so a
// folded switch, or one changed on another page since this one opened, can't
// be put back by it.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { DEFAULT_OFFER_SETTINGS, autoPricingOn, effectiveSettings } from "@shared/offer-calc.js";
import {
  CONTRACT_TOKENS, DEFAULT_CONTRACT_CLAUSES,
  ASSIGNMENT_TOKENS, DEFAULT_ASSIGNMENT_CLAUSES,
} from "@shared/contract-template.js";
import { getBuyerPulse, runBuyerPulse, sampleBuyerPulse, getAgentPulse, sampleAgentPulse, sampleFirstTexts, leaveTierDrips, getLeaveTierDrips, getCompBookmarklet, getSettings, getUnderwrites, listPipelines, listWorkflows, migratePipeline, regenerateCompToken, runGhlMirror, saveSettings, testSlack, uploadPsaExhibit } from "./api.js";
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
import AskFirst from "./AskFirst.jsx";
import Fold from "./GroupFold.jsx";
import SaveBar from "./SaveBar.jsx";
import { appHref } from "./links.js";
import { applyEdits, same } from "./settings-changes.js";
import { BTN } from "./ui.jsx";
import { pageWords } from "./page-words.js";

// A single-product deploy (VITE_APP_MODE) has no Settings page of its own, so
// its one page carries the keys it needs.
const STANDALONE = (() => { try { return ["outreach", "dispo"].includes(import.meta.env.VITE_APP_MODE); } catch { return false; } })();
const BLOCK = "border-t border-slate-200 pt-5 first:border-t-0 first:pt-0";
const HEAD = "mb-1 text-sm font-bold text-slate-900";
const HINT = "mb-3 text-xs text-slate-600";
const LABEL = "mb-1 block text-xs font-semibold text-slate-600";
const GOOGLE_DOES = "Imports a deal's photos from a shared Drive folder. From console.cloud.google.com → Credentials, with the Drive API enabled and no referrer restriction.";

/**
 * SETTINGS_SECTIONS: what ?section= may name, and the groups each opens.
 * settingsHref(section) links to one from another page.
 */
export const SETTINGS_SECTIONS = {
  company: ["company"], pricing: ["pricing"], contracts: ["contracts"], alerts: ["alerts"], connections: ["connections"],
  advanced: ["advanced"], "auto-pricing": ["advanced", "auto-pricing"],
};
export const settingsHref = (section) => `${appHref("/", "settings")}&section=${section}`;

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
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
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
              {p.skipped ? <div className="text-xs text-amber-700">Wouldn't be drafted: {pageWords(p.skipped)}</div>
                : <div className="mt-1 whitespace-pre-wrap text-slate-800">{p.reply}</div>}
              {p.held ? <div className="mt-1 text-xs text-amber-700">Would wait for you: {pageWords((p.flags || []).join("; "))}</div> : null}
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
              {p.skipped ? <div className="text-xs text-amber-700">Wouldn't be drafted: {pageWords(p.skipped)}</div>
                : <div className="mt-1 whitespace-pre-wrap text-slate-800">{p.reply}</div>}
              {p.held ? <div className="mt-1 text-xs text-amber-700">Would wait for you: {pageWords((p.flags || []).join("; "))}</div> : null}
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
              <div className="text-xs text-slate-500">{p.name || p.agentKey}{p.street ? ` · ${p.street}` : ""}{p.county ? ` · ${p.county} County` : ""}{p.chars ? ` · ${p.chars} chars + GoHighLevel's two lines` : ""}</div>
              {p.skipped ? <div className="text-xs text-amber-700">Wouldn't be drafted: {pageWords(p.skipped)}</div>
                : <div className="mt-1 whitespace-pre-wrap text-slate-800">{p.reply}<span className="text-slate-400">{"\n"}Thanks, Matt{"\n"}No worries if not can stop</span></div>}
              {p.held ? <div className="mt-1 text-xs text-amber-700">Would wait for you: {pageWords((p.flags || []).join("; "))}</div> : null}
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
      .catch((e) => setWf({ list: [], error: e.message || "couldn't read GoHighLevel's workflows" }));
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
      <div className="text-xs font-semibold text-slate-700">Replaces these GoHighLevel check-in drips</div>
      <p className="mt-0.5 text-xs text-slate-500">
        GoHighLevel starts them by itself when an agent's card moves to Tier 2 or 3, so switch them to Draft in GoHighLevel the same day you turn this on.
        While this is on, anyone it checks in with is taken out of them first. TIER 1/2/3 keep running — they move the card.
      </p>
      {wf.list === null ? <p className="mt-1 text-xs text-slate-500">Reading GoHighLevel's workflows…</p>
        : wf.error ? <p className="mt-1 text-xs text-amber-700">Couldn't read GoHighLevel's workflows: {wf.error}</p>
        : candidates.length ? (
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {candidates.map((w) => (
              <label key={w.id} className="flex items-center gap-1.5 text-xs text-slate-700">
                <input type="checkbox" checked={chosen.has(w.id)} onChange={() => toggle(w.id)} /> {w.name}
              </label>
            ))}
          </div>
        ) : <p className="mt-1 text-xs text-slate-500">No nurture workflow found in GoHighLevel.</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => start(true)} disabled={state.busy || !chosen.size}
          className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-white disabled:opacity-50">Count who's in them</button>
        <button type="button" onClick={() => start(false)} disabled={state.busy || !pulseOn || !(j?.dryRun && j?.status === "done")}
          title={!pulseOn ? "Turn the check-in on and save first, so nobody is left without one" : "Count first"}
          className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-white disabled:opacity-50">Take everyone out now</button>
        {state.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" /> : null}
      </div>
      <p className="mt-1 text-xs text-slate-500">Save your picks first; the buttons use the saved settings.</p>
      {state.error ? <p className="mt-1 text-xs text-red-600">{state.error}</p> : null}
      {j ? (
        <p className="mt-1 text-xs text-slate-600">
          {(j.drips || []).map((d) => d.name || d.id).join(" and ")}{j.drips?.length ? ": " : ""}{j.tagged.toLocaleString()} agents tagged tier-2/tier-3{j.truncated ? " (the GoHighLevel search was cut off; run it again after)" : ""}.
          {!j.dryRun ? ` ${j.status === "running" ? `Taking them out… ${j.done} of ${j.tagged}` : `Done: ${j.removed} taken out, ${j.notIn} weren't in one${j.failed ? `, ${j.failed} failed` : ""}.`}` : ""}
          {j.error ? <span className="text-red-600"> {j.error}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

// A key with what it powers, on the Connections list.
function KeyField({ does, ...props }) {
  return <div><Secret {...props} /><p className="mt-1 text-xs text-slate-600">{does}</p></div>;
}

function Num({ label, value, onChange, suffix, money }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-slate-600">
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
  return <Txt label={label} value={value} onChange={onChange} placeholder={secret?.set ? `Saved, ends ${secret.last4}. Paste a new one to replace it` : placeholder} />;
}

function Txt({ label, value, onChange, placeholder }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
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
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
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
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
      <div className="flex items-center gap-2">
        <span className="h-[38px] w-[38px] shrink-0 rounded-lg border border-slate-300"
          style={ok ? { background: v } : undefined}
          title={ok ? v : `Not a hex color — buyer pages use ${placeholder}`} />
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
          <span className="w-14 shrink-0 text-right text-xs font-semibold text-slate-600">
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
          <span key={t.key} className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600"
            title={`${t.label} — filled from the contract form; empty prints a blank line`}>
            {`{{${t.key}}}`}
          </span>
        ))}
      </div>
      {list.map((c, i) => (
        <div key={c.id || i} className="mb-2 rounded-lg border border-slate-200 p-2.5">
          <div className="mb-2 flex items-center gap-2">
            <span className="w-6 shrink-0 text-right text-xs font-bold text-slate-500">{i + 1}.</span>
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
  // Coerce numerics (stripping comma formatting); anything blank or
  // unparseable falls back to the default.
  const coerce = (obj, defaults) => {
    const out = { ...obj };
    for (const k of Object.keys(defaults)) {
      if (typeof defaults[k] === "number") {
        const typed = String(out[k]).replace(/[$,\s]/g, "");
        const n = Number(typed);
        out[k] = typed && Number.isFinite(n) ? n : defaults[k];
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

/**
 * settingsToSave({ loaded, form, stored }) → the settings to write: what is
 * stored now, with only what this form changed since it loaded. `loaded` and
 * `form` are cleaned the same way, so "30,000" and 30000 are not a change.
 */
export const settingsToSave = ({ loaded, form, stored }) =>
  applyEdits(cleanSettingsForm(effectiveSettings(loaded || {})), cleanSettingsForm(form), stored);

// mode: "offers" is the Settings page; "outreach" and "dispo" are the setup
// parts of Automation's Agent texts and Buyer texts (and of the old
// single-product deploys). The same settings underneath, saved the same way.
export default function SettingsView({ settings, onSaved, mode = "offers" }) {
  const [loaded, setLoaded] = useState(settings || {}); // the copy the form was built from
  const [form, setForm] = useState(effectiveSettings(settings || {}));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showFields, setShowFields] = useState(false); // FieldsManager modal (own lifecycle, not part of the settings blob)
  const [error, setError] = useState("");

  useEffect(() => {
    if (settings) { setLoaded(settings); setForm(effectiveSettings(settings)); }
  }, [settings]);

  // ?section= opens that group once; then it leaves the URL, so the next page
  // and a reload don't carry it.
  const [opened, setOpened] = useState(() => {
    try { return new Set(SETTINGS_SECTIONS[new URLSearchParams(window.location.search).get("section")] || []); } catch { return new Set(); }
  });
  const first = useRef([...opened].pop());
  useEffect(() => {
    if (mode !== "offers" || !first.current) return;
    document.getElementById(`settings-${first.current}`)?.scrollIntoView?.({ block: "start" });
    try {
      const p = new URLSearchParams(window.location.search);
      p.delete("section");
      window.history.replaceState(window.history.state, "", `${window.location.pathname}?${p}`);
    } catch { /* the GHL iframe can refuse history calls */ }
  }, [mode]);

  // Automatic pricing (settings.autoPricing, off unless saved on): the broker
  // stamps when it was turned on and prices only houses named after that.
  const [asking, setAsking] = useState(false);
  const pricingOn = autoPricingOn(form);
  const setAutoPricing = (enabled) => set("autoPricing")({ ...(form.autoPricing || {}), enabled });
  const grokOn = form.grokOffers?.enabled === true;
  const focusKinds = form.focusKinds?.length ? form.focusKinds : ["sfr"];
  const secretProps = (k) => ({ value: form[k] || "", onChange: set(k), secret: form.__secrets?.[k] });

  // Whether the broker will actually publish an auto-underwrite. This is env
  // (AUTO_UNDERWRITE_ENABLED), not a setting, so it can only be reported; with
  // it off every run ends as a draft, which otherwise looks like a quality
  // hold. null until we know.
  const [underwriteEnabled, setUnderwriteEnabled] = useState(null);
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
      setLoaded((l) => ({ ...l, captureToken: r.captureToken }));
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

  const dirty = useMemo(() => !same(cleanSettingsForm(form), cleanSettingsForm(effectiveSettings(loaded))), [form, loaded]);

  async function save() {
    setSaving(true); setError("");
    try {
      // What is stored now, not when this page opened: another page or tab may
      // have saved since. A read that fails saves nothing.
      const stored = await getSettings();
      const r = await saveSettings(settingsToSave({ loaded, form, stored }), { loaded: stored });
      onSaved?.(r.settings);
      setLoaded(r.settings); setForm(effectiveSettings(r.settings));
      setSaved(true);
    } catch (e) { setError(e.message); }
    setSaving(false);
  }

  // One group. Closed ones stay mounted, and every value lives in `form`, so
  // folding a setting away never drops it from a save.
  const isOpen = (id) => opened.has(id);
  const setOpen = (id) => (on) => setOpened((cur) => { const next = new Set(cur); if (on) next.add(id); else next.delete(id); return next; });

  return (
    <div className="max-w-3xl space-y-3">
      {mode === "offers" && (<>
      <Fold id="settings-company" open={isOpen("company")} onOpen={setOpen("company")} title="Company" hint="name on the letter, the header buyers see">
      <section className={BLOCK}>
        <h3 className={HEAD}>Company</h3>
        <p className={HINT}>Printed on every offer letter and contract.</p>
        <div className="grid grid-cols-2 gap-3">
          <Txt label="Company name" value={form.company.name} onChange={setCo("name")} placeholder="Shep Flips" />
          <Txt label="Tagline" value={form.company.tagline} onChange={setCo("tagline")} placeholder="Cash offers on listed property" />
          <Txt label="Signer" value={form.company.signer} onChange={setCo("signer")} placeholder="Matt Shepherd" />
          <Txt label="Phone" value={form.company.phone} onChange={setCo("phone")} placeholder="(206) 555-0142" />
          <Txt label="Email" value={form.company.email} onChange={setCo("email")} placeholder="matt@shepflips.com" />
        </div>
      </section>

      <section className={BLOCK}>
        <h3 className={HEAD}>Buyer page header</h3>
        <p className="mb-3 text-xs text-slate-500">
          The wordmark across the top of every page a buyer sees. A change here also changes links you already sent.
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
          <h3 className="mb-1 text-xs font-semibold text-slate-600">Header links</h3>
          <p className="mb-3 text-xs text-slate-500">
            The first link is where the wordmark points; the rest become nav. Mark one as CTA to render it
            as a button — on phones the plain links hide and only the CTA survives.
          </p>
          <BrandLinksEditor value={form.company.brandLinks} onChange={setCo("brandLinks")} />
        </div>
      </section>
      </Fold>

      <Fold id="settings-pricing" open={isOpen("pricing")} onOpen={setOpen("pricing")} title="Pricing" hint="costs, profit and fee behind every offer, the letter">
      <section className={BLOCK}>
        <h3 className={HEAD}>How offers are priced</h3>
        <p className={HINT}>
          <b>Our offer = ARV − selling costs − flip profit − repairs − holding − our fee.</b> Any of these can be changed on one offer, on its New offer page.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Num label="Selling costs" suffix="% of ARV" value={form.sellingCostPct} onChange={set("sellingCostPct")} />
          <Num label="Flip profit" suffix="% of ARV" value={form.flipProfitPct} onChange={set("flipProfitPct")} />
          <Num label="Holding period" suffix="months" value={form.holdMonths} onChange={set("holdMonths")} />
          <Num label="Our fee" suffix="$" money value={form.wholesaleFee} onChange={set("wholesaleFee")} />
          <Num label="Maximum offer (MAO)" suffix="% of ARV" value={form.maoPctOfArv} onChange={set("maoPctOfArv")} />
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Selling costs of 7% are 3% to the listing agent, 3% to the buyer's agent and about 1% closing. The maximum offer is used by
          the MAO and Blended ways of pricing.
        </p>
      </section>

      <section className={BLOCK}>
        <h3 className={HEAD}>Comps and what we buy</h3>
        <label className="block max-w-sm">
          <span className={LABEL}>Sold comps on New offer come from</span>
          <select value={form.compsSource || "zillow"} onChange={(e) => set("compsSource")(e.target.value)} className={INPUT_CLS}>
            <option value="zillow">Zillow (the Apify key)</option>
            <option value="realestateapi">County and MLS records (the RealEstateAPI key)</option>
          </select>
        </label>
        <fieldset className="mt-4">
          <legend className={LABEL}>Houses we buy</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {[["sfr", "Single family"], ["multi_family", "Multi-family (2-4 units)"]].map(([k, label]) => (
              <label key={k} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" checked={focusKinds.includes(k)} onChange={(e) => {
                  const next = e.target.checked ? [...new Set([...focusKinds, k])] : focusKinds.filter((x) => x !== k);
                  set("focusKinds")(next.length ? next : ["sfr"]);
                }} />
                {label}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            The bot tells agents this is what we're buying. Condos, townhouses, mobile homes and rural land are a no either way.
          </p>
        </fieldset>
      </section>

      <section className={BLOCK}>
        <h3 className={HEAD}>The letter and the seller's net</h3>
        <div className="grid grid-cols-2 gap-3">
          <Num label="Offer valid for" suffix="days" value={form.validityDays} onChange={set("validityDays")} />
          <Num label="Earnest money" suffix="$" money value={form.earnestMoney} onChange={set("earnestMoney")} />
          <Num label="Seller's agent commission" suffix="%" value={form.sellerAgentPct} onChange={set("sellerAgentPct")} />
          <Num label="Buyer's agent commission" suffix="%" value={form.buyerAgentPct} onChange={set("buyerAgentPct")} />
        </div>
      </section>

      <section className={BLOCK} data-testid="pricing-math-settings">
        <h3 className={HEAD}>How we got our number</h3>
        <p className={HINT}>
          What the agent sees behind our price: what it's worth fixed up, less buying, selling and holding costs, the work, and a
          <b> profit &amp; risk</b> line that makes it add up to the number we sent. Our fee is never its own line, and a text never puts a figure on profit &amp; risk.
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
      </Fold>

      <Fold id="settings-contracts" open={isOpen("contracts")} onOpen={setOpen("contracts")} title="Contracts" hint="purchase agreements and the assignment">
      <section className={BLOCK}>
        <h3 className={HEAD}>Washington purchase agreement</h3>
        <p className={HINT}>
          What is the same on every agreement; price, dates and the legal description come from the offer. The clauses are fixed. Not legal
          advice: have a Washington real estate attorney read one before you send it.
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

      <section className={BLOCK}>
        <h3 className={HEAD}>Purchase contract for other states</h3>
        <p className={HINT}>
          For a house outside Washington. Clauses are numbered by their place here, so refer to another one by name, never by number. Not
          legal advice: have your attorney read it.
        </p>
        <ClauseEditor value={form.contractTemplate} defaults={DEFAULT_CONTRACT_CLAUSES}
          tokens={CONTRACT_TOKENS} onChange={setTemplate("contractTemplate")} />
      </section>

      <section className={BLOCK}>
        <h3 className={HEAD}>Assignment contract</h3>
        <p className={HINT}>
          Goes to the buyer who takes over our contract, never the seller. Refer to another clause by name, never by number. Not legal
          advice: have your attorney read it.
        </p>
        <ClauseEditor value={form.assignmentTemplate} defaults={DEFAULT_ASSIGNMENT_CLAUSES}
          tokens={ASSIGNMENT_TOKENS} onChange={setTemplate("assignmentTemplate")} />
      </section>
      </Fold>

      <Fold id="settings-alerts" open={isOpen("alerts")} onOpen={setOpen("alerts")} title="Alerts" hint="Slack, today's calls, the GoHighLevel pipeline">
      <section className={BLOCK} data-testid="slack-settings">
        <h3 className={HEAD}>Slack</h3>
        <p className={HINT}>
          Houses that reach Tier 1, what only you can do, buyers on a deal, errors, and a morning and evening summary. A message has the
          house, the numbers and a first name, never a phone, an email or what anyone wrote.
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
                  <span className="text-xs text-slate-500">{SLACK_CHANNEL_HINT[s]}</span>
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
          <Txt label="Link to this app inside GoHighLevel" value={form.slack?.appLink ?? ""} onChange={setSlack("appLink")}
            placeholder="https://app.gohighlevel.com/v2/location/…/custom-menu-link/…" />
          <p className="mt-1 text-xs text-slate-500">Used by the morning and evening summaries.</p>
          {form.slack?.appLink && !/^https:\/\/\S+$/.test(form.slack.appLink.trim()) && <p className="mt-1 text-xs text-red-600">That doesn't look like a link — it starts with https://.</p>}
        </div>
        <div className="mt-3">
          <Txt label="Your Slack member ID (so it can @-mention you)" value={form.slack?.mattUserId ?? ""} onChange={setSlack("mattUserId")} placeholder="U0…" />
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
          The morning summary goes at {slack.morningHour}:00 and the evening one at {slack.eveningHour}:00 Pacific.
        </p>
      </section>

      <section className={BLOCK} data-testid="ghl-calls-settings">
        <h3 className={HEAD}>Today's calls in GoHighLevel</h3>
        <p className={HINT}>
          At 8:30am on workdays the day's calls go to GoHighLevel's Manual Actions. Urgent ones (a call we promised, a counter, a missed
          call on a live house) follow as they come in until 5pm. Nothing is texted.
        </p>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlCalls.enabled} onChange={(e) => setGhlCalls("enabled")(e.target.checked)} />
          <span className="font-semibold">Send calls to GoHighLevel</span>
        </label>
        <Txt label="GoHighLevel workflow link" value={ghlCalls.workflowId} onChange={setGhlCalls("workflowId")}
          placeholder="https://app.gohighlevel.com/location/…/workflow/…" />
        <p className="mt-1 text-xs text-slate-500">
          Build a workflow with one Manual call step (re-entry on), publish it, and paste its link here. Each call also gets a contact note saying why and what to say.
        </p>
        {ghlCalls.workflowId && !workflowIdFrom(ghlCalls.workflowId)
          ? <p className="mt-1 text-xs text-red-600">That doesn't look like a GoHighLevel workflow link.</p>
          : ghlCalls.enabled && !ghlCalls.workflowId
          ? <p className="mt-1 text-xs text-amber-700">Nothing goes over until the workflow link is here.</p>
          : null}
        <label className="mt-3 flex items-center gap-2 text-sm" data-testid="buyer-calls-setting">
          <input type="checkbox" checked={buyerCalls} onChange={(e) => setBuyerCalls(e.target.checked)} />
          <span><span className="font-semibold">Buyers on a live deal are calls too</span>: a buyer on a deal under contract who named a number, walked it, or is checking with a lender, and heard nothing from us for a workday. The call is to them, never the listing agent.</span>
        </label>
      </section>

      <section className={BLOCK} data-testid="ghl-stages-settings">
        <h3 className={HEAD}>GoHighLevel pipeline follows the offers</h3>
        <p className={HINT}>
          Each agent's card in GoHighLevel moves when their offers do: Tier 2 (replied, nothing live), Tier 1 (gave us a house), Offer Out, Contract.
          A card you drag yourself stays where you put it.
        </p>
        <label className="mb-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlStages.mode === "on"} onChange={(e) => setGhlStages("mode")(e.target.checked ? "on" : "off")} />
          <span><span className="font-semibold">Move each agent's card with their offers</span> — and make a card for an agent with a live offer and none.</span>
        </label>
        <label className="mb-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlStages.tier2Repliers} onChange={(e) => setGhlStages("tier2Repliers")(e.target.checked)} />
          <span><span className="font-semibold">Give every agent we've talked with a Tier 2 card</span>, offer or not, so you can see who to follow up with. A lost card or one you deleted stays that way.</span>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlStages.allowNurtureTrigger} onChange={(e) => setGhlStages("allowNurtureTrigger")(e.target.checked)} />
          <span>Move into Tier 2 even while a "nurture" workflow is published in GoHighLevel — <span className="font-semibold">it will text them</span>.</span>
        </label>
        <OldStagesMove />
      </section>
      </Fold>

      <Fold id="settings-connections" open={isOpen("connections")} onOpen={setOpen("connections")} title="Connections" hint="keys for the services the app uses, the Zillow button">
      <section className={BLOCK}>
        <h3 className={HEAD}>Keys</h3>
        <p className={HINT}>A saved key is never shown again, only its last four characters. Leave a box blank to keep the key it has.</p>
        <div className="space-y-4">
          <KeyField {...secretProps("aiApiKey")} label="Anthropic" placeholder="sk-ant-..."
            does="Writes replies, reads conversations and searches buyers in plain English. From console.anthropic.com → API Keys." />
          <KeyField {...secretProps("apifyToken")} label="Apify" placeholder="apify_api_..."
            does="Reads Zillow: sold comps on New offer, the lot finder, listing photos and agents' phone numbers. From apify.com → Settings → API tokens." />
          <KeyField {...secretProps("rentcastApiKey")} label="RentCast" placeholder="..."
            does="Finds new listing agents to text. From rentcast.io/api." />
          <KeyField {...secretProps("compsApiKey")} label="RealEstateAPI" placeholder="APIKEY-..."
            does="County and MLS sold comps, if you use those instead of Zillow. From realestateapi.com." />
          <KeyField {...secretProps("brickedApiKey")} label="Bricked" placeholder="bricked.ai → Settings → API"
            does="A second opinion on a house's ARV and repairs, on New offer. Each lookup uses one on your Bricked plan." />
          <KeyField {...secretProps("googleApiKey")} label="Google Drive" placeholder="AIza..."
            does={GOOGLE_DOES} />
          <div>
            <KeyField {...secretProps("githubToken")} label="GitHub" placeholder="github_pat_..."
              does="Files a code fix the nightly coach suggests as an issue. Use a token limited to one repository, with Issues read and write. Names are cut to first names, and phones, emails and addresses are taken out first." />
            <div className="mt-2 max-w-sm"><Txt label="GitHub repository" value={form.githubRepo || ""} onChange={set("githubRepo")} placeholder="owner/repo" /></div>
          </div>
        </div>
      </section>

      <section className={BLOCK}>
        <h3 className={HEAD}>Grab comps from Zillow</h3>
        <p className={HINT}>
          For comps you find by eye. Drag the button to your bookmarks bar, then click it on a Zillow house or a page of results. The
          comps land in the <b>Zillow inbox</b> in the comps step of New offer, photos included.
        </p>
        {bmError && <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{bmError}</div>}
        {bookmarklet ? (
          <div className="flex flex-wrap items-center gap-3">
            {/* eslint-disable-next-line jsx-a11y/anchor-is-valid */}
            <a href={bookmarklet}
              onClick={(e) => { e.preventDefault(); setBmHint(true); }}
              title="Drag this to your bookmarks bar"
              className={`${BTN} cursor-grab`}>
              Grab comp
            </a>
            <button type="button" onClick={makeBookmarklet} disabled={bmBusy}
              className={BTN}>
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
            className={BTN}>
            {bmBusy ? <Loader2 size={14} className="animate-spin" /> : null} Make the button
          </button>
        )}
        <p className="mt-3 text-xs text-slate-500">
          The button can only add comps to your inbox. <b>Regenerate</b> makes a new one and stops the old one working.
        </p>
      </section>
      </Fold>

      <Fold id="settings-advanced" open={isOpen("advanced")} onOpen={setOpen("advanced")} title="Advanced" hint={`automatic pricing (${pricingOn ? "on" : "off"}), holding costs, targets, contact upkeep`}>
        <Fold id="settings-auto-pricing" open={isOpen("auto-pricing")} onOpen={setOpen("auto-pricing")} title={`Automatic pricing: ${pricingOn ? "On" : "Off"}`}
          hint={pricingOn ? "the app prices houses agents name" : "you price every house"}>
          <section className={BLOCK} data-testid="auto-pricing-settings">
            {pricingOn ? (<>
              <p className="text-sm text-slate-700">
                <b>On.</b> When an agent names a house, the app looks up comps and photos and works out a number. It sends one by itself only
                where a switch here, or on Automation → Bot replies → Playbooks, says so.
              </p>
              {underwriteEnabled === false && <p className="mt-1 text-sm text-amber-800">Sending priced offers is off on the server, so every price waits for you.</p>}
              <button type="button" className={`${BTN} mt-2`} onClick={() => setAutoPricing(false)}>Turn off</button>
            </>) : asking ? (
              <AskFirst title="Let the app price houses by itself?" no="Keep pricing by hand" yes="Turn it on"
                onNo={() => setAsking(false)} onYes={() => { setAutoPricing(true); setAsking(false); }}>
                Each house an agent names costs about 50 cents to look up, and the app can text its own number where the switches below say
                so. Only houses named after you turn it on are priced. It starts when you press Save.
              </AskFirst>
            ) : (<>
              <p className="text-sm text-slate-700"><b>Off.</b> You price every house. One an agent names waits for you on Offers.</p>
              <p className="mt-1 text-xs text-slate-500">The choices below are kept and do nothing while this is off. Changing one doesn't turn it on.</p>
              <button type="button" className={`${BTN} mt-2`} onClick={() => setAsking(true)}>Turn on…</button>
            </>)}
          </section>
          <section className={BLOCK} data-testid="grok-offers-settings">
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-1" checked={grokOn} onChange={(e) => set("grokOffers")({ ...(form.grokOffers || {}), enabled: e.target.checked })} />
              <span><b>Send offers on Grok's numbers.</b> When Grok finishes a house an agent named, your formula prices it and the offer goes by text and email
                with the offer image. Works on its own, whatever the switch above says.</span>
            </label>
            {grokOn && <label className="mt-2 flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-1" checked={form.grokOffers?.older === true} onChange={(e) => set("grokOffers")({ ...form.grokOffers, older: e.target.checked })} />
              <span><b>Older houses too.</b> Drafts from before you turned it on go as Grok finishes them, with the same checks.</span>
            </label>}
            {grokOn && form.grokOffers?.older === true && <label className="mt-2 flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-1" checked={form.grokOffers?.anotherLook === true} onChange={(e) => set("grokOffers")({ ...form.grokOffers, anotherLook: e.target.checked })} />
              <span><b>Houses we said we were passing on, too.</b> When Grok can price one, the "we took another look" offer goes by itself once the agent's thread
                has been read, with the same checks. Off, each one waits for you to press Send on the "We took another look" list.</span>
            </label>}
            {grokOn && <label className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-700">
              <b>Raise Grok's repairs by</b>
              <input type="number" min="0" max="100" step="5" className="w-20 rounded-lg border border-slate-300 px-2 py-1 text-sm" value={form.grokOffers?.rehabPlus ?? 0}
                onChange={(e) => set("grokOffers")({ ...form.grokOffers, rehabPlus: Number(e.target.value) || 0 })} />
              <span>%, and never less than $60,000. Grok only counts what the photos show. 0 uses its number as it is. Offers already sent don't change.</span>
            </label>}
          </section>
          <section className={BLOCK}>
            <h4 className={HEAD}>When an agent names a house</h4>
        <label className="mb-1 block">
          <span className="sr-only">When an agent names a house</span>
          <select value={["skeleton", "draft", "engine"].includes(form.autoUnderwriteMode) ? form.autoUnderwriteMode : "full"} onChange={(e) => set("autoUnderwriteMode")(e.target.value)}
            className={INPUT_CLS}>
            <option value="engine">Price it — our own comps, a photo read of the repairs, the offer engine's number</option>
            <option value="skeleton">Just start it — the agent and the address, nothing looked up</option>
            <option value="draft">Look up the house — you price it</option>
            <option value="full">Price it the old way — comps, a photo scan and a finished offer</option>
          </select>
        </label>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">Renovated comps decided by</span>
            <select value={form.compsCondition || "price"} onChange={(e) => set("compsCondition")(e.target.value)}
              className={INPUT_CLS}>
              <option value="price">Top of the $/sqft spread (free)</option>
              <option value="ai">Reading each comp's sold photos (slow, ~$1)</option>
            </select>
          </label>
              <div>
                <Txt label="Houses a day" value={String(form.autoUnderwriteDailyCap ?? "")}
                  onChange={(v) => set("autoUnderwriteDailyCap")(v.replace(/[^\d]/g, ""))} placeholder="25" />
                <p className="mt-1 text-xs text-slate-500">Each one costs money to look up. Blank is 25; 0 means no limit.</p>
              </div>
            </div>
          </section>
          <section className={BLOCK}>
            <h4 className={HEAD}>The offer engine</h4>
          <p className="mb-2 text-xs text-slate-500">
            {form.pricingV2?.maoPct ?? 70}% of ARV less repairs and a ${Number(form.pricingV2?.targetFee ?? 30000).toLocaleString("en-US")} target fee.
            Minimum fee ${Number(form.pricingV2?.minFee ?? 15000).toLocaleString("en-US")}.
            {form.pricingV2?.targetFee === form.pricingV2?.minFee && " Grade A opens at the ceiling."}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(form.pricingV2?.shadow)} onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), shadow: e.target.checked })} />
            Price every house in the background and compare it with yours (never sent; the scorecard is on Reports → Results)
          </label>
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(form.pricingV2?.reads)} onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), reads: e.target.checked })} />
            Read every agent and buyer conversation that moved, each night (texts, emails and call transcripts; uses model calls)
          </label>
          <p className="mb-1 mt-3 text-xs text-slate-500">
            When the scorecard on Reports → Results says grade A is ready (two weeks compared with your own numbers):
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
              <span className="mb-1 block text-xs font-semibold text-slate-600">Grade B numbers</span>
              <select value={form.pricingV2?.liveB || "off"} className={INPUT_CLS}
                onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), liveB: e.target.value })}>
                <option value="off">Off</option>
                <option value="shadow">Trial: write the number it would send, send nothing</option>
                <option value="live" disabled={!form.pricingV2?.liveA}>Live: send them, at the lower opening</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-600">Grade B opens this % lower</span>
              <input type="number" min={0} max={25} value={form.pricingV2?.gradeBOpenPct ?? 10}
                onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), gradeBOpenPct: e.target.value === "" ? 10 : Number(e.target.value) })} className={INPUT_CLS} />
            </label>
          </div>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={form.pricingV2?.requireVerifiedValue === true}
              onChange={e => set("pricingV2")({ ...(form.pricingV2 || {}), requireVerifiedValue: e.target.checked })} />
            <span>Require verified value and property type for Grade B
              <span className="block text-xs text-slate-500">Only a repair uncertainty can qualify for the discounted opening. Other cases stay in review.</span>
            </span>
          </label>
          <p className="mt-1 text-xs text-slate-500">
            A grade-B house is one the engine is less sure of. On trial it writes the number it would have sent on the house's
            draft, its timeline and the scorecard, and sends nothing. Live, it goes out the way grade A does and under every same
            guard, opening this much under the engine's number. It never comes up on a counter by itself, and a yes on it waits
            for your approval. Live needs grade A live too.
          </p>
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">Hold for me when the walk-away is this % over the seller's number</span>
            <input type="number" min={0} max={50} value={form.pricingV2?.overSellerPct ?? 10}
              onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), overSellerPct: e.target.value === "" ? 10 : Number(e.target.value) })} className={INPUT_CLS} />
          </label>
          <p className="mt-1 text-xs text-slate-500">
            The engine never opens or walks away above the number the seller said they'd take. A walk-away further over it than
            this is likely a wrong ARV, so the house waits for you to price. 0 holds any amount over.
          </p>
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-semibold text-slate-600">Still send a low number down to this % of their number or the list</span>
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
          </section>
          <section className={BLOCK}>
            <h4 className={HEAD}>Tier 1 houses</h4>
        <label className="mt-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={tierOne.autoUnderwrite} onChange={(e) => setTierOne("autoUnderwrite")(e.target.checked)} />
          <span><span className="font-semibold">Price Tier 1 houses too</span>: a Tier 1 card with an address and no price gets a draft for you to check. Hourly, 8am to 5pm Pacific. It never sends one.</span>
        </label>
        <label className="mt-2 ml-6 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={tierOne.underwriteUnlimited===true} onChange={e=>setTierOne("underwriteUnlimited")(e.target.checked)} />
          No daily limit (up to 10 an hour)
        </label>
        {!tierOne.underwriteUnlimited && <div className="mt-2 ml-6 w-48">
          <Num label="At most a day" value={tierOne.underwriteMax} onChange={setTierOne("underwriteMax")} />
        </div>}
          </section>
          <section className={BLOCK} data-testid="buyer-view-settings">
            <h4 className={HEAD}>Buyer view checks</h4>
            <p className={HINT}>
              Takes off what a buyer would: a busy street, no garage, what similar houses are listed for today, work the repairs left
              out. Every line shows on the offer and can be removed.
            </p>
        <label className="mb-3 flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={uwcVal(null, "enabled") === true} onChange={(e) => setUwc(null, "enabled")(e.target.checked)} />
          Check each price the way a buyer would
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
          <section className={BLOCK}>
            <h4 className={HEAD}>Bricked</h4>
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={Boolean(form.brickedOnDrafts)} onChange={(e) => set("brickedOnDrafts")(e.target.checked)} />
            Look up every new draft on Bricked
          </label>
          <p className="mb-2 mt-1 text-xs text-slate-500">
            Its ARV and repairs go on the draft for you to check. One lookup a house, on your Bricked plan. The key is under Connections.
          </p>
          <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={Boolean(form.brickedSendsConfident)} disabled={!form.brickedOnDrafts}
              onChange={(e) => set("brickedSendsConfident")(e.target.checked)} />
            Send the confident ones by themselves
          </label>
          <p className="mb-2 mt-1 text-xs text-slate-500">
            When Bricked is sure of its ARV, priced the repairs from what the agent said, and the number is under the list cap, the
            draft becomes an offer. It goes out by itself when "Send the written offer right away" is on (Automation → Bot replies → What it may send → Playbooks). It's priced at the
            share of ARV below, not your own rule. Anything else stays a draft for you, with the reason on it.
          </p>
          {(() => {
            const mode = ["skeleton", "draft", "engine"].includes(form.autoUnderwriteMode) ? form.autoUnderwriteMode : "full";
            const why = mode === "engine" ? "with \"Price it\" the offer engine prices every house and Bricked never sends"
              : mode === "full" ? "with \"Price it the old way\" our own comps and photo scan price the offer and Bricked never sends"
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
              <span className="mb-1 block text-xs font-semibold text-slate-600">% of ARV when it sends itself</span>
              <input type="number" min={50} max={90} value={form.brickedSendPct ?? 70} onChange={(e) => set("brickedSendPct")(e.target.value === "" ? "" : Number(e.target.value))} className={INPUT_CLS} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-600">Sends at Bricked confidence of at least (%)</span>
              <input type="number" min={50} max={100} value={form.brickedSendMinConfidence ?? 80} onChange={(e) => set("brickedSendMinConfidence")(e.target.value === "" ? "" : Number(e.target.value))} className={INPUT_CLS} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-600">Bricked lookups a day when we price it ourselves</span>
              <input type="number" min={0} max={50} value={form.pricingV2?.brickedPerDay ?? 3}
                onChange={(e) => set("pricingV2")({ ...(form.pricingV2 || {}), brickedPerDay: e.target.value === "" ? 3 : Number(e.target.value) })} className={INPUT_CLS} />
            </label>
          </div>
          </section>
        </Fold>

      <section className={BLOCK}>
        <h3 className={HEAD}>Holding costs</h3>
        <p className={HINT}>
          What it costs to hold a house while the work gets done: loan points, then interest, taxes, insurance and utilities each month.
          The loan is sized off the purchase price plus the rehab, so nothing extra is entered per offer.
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

      <section className={BLOCK}>
        <h3 className={HEAD}>Lowball pricing</h3>
        <p className={HINT}>
          A second, more aggressive way to price an offer: a share of ARV, less repairs multiplied up, less our fee. The usual way of pricing doesn't use it.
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
          Offer odd amounts, like $161,847.23, instead of round ones
        </label>
      </section>

      <section className={BLOCK} data-testid="tier-one-settings">
        <h3 className={HEAD}>Tier 1 cards in GoHighLevel</h3>
        <p className={HINT}>
          Every morning at 7am the app reads the Tier 1 stage in GoHighLevel and flags cards that probably aren't a live house. These let it tidy up too.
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
          <span><span className="font-semibold">Written offers it sends by itself move the card to Offer Out</span> — as yours already do.</span>
        </label>
      </section>

      <section className={BLOCK} data-testid="ghl-pings-settings">
        <h3 className={HEAD}>Alert me in GoHighLevel</h3>
        <p className={HINT}>
          One alert each for the things only you can do: paperwork to sign, a number to approve, a closing task, a question only you can
          answer. Between {ghlPings.from}:00 and {ghlPings.until}:00 Pacific. Nobody else is texted.
        </p>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ghlPings.enabled} onChange={(e) => setGhlPings("enabled")(e.target.checked)} />
          <span className="font-semibold">Alert me in GoHighLevel</span>
        </label>
        <Txt label="GoHighLevel workflow link" value={ghlPings.workflowId} onChange={setGhlPings("workflowId")}
          placeholder="https://app.gohighlevel.com/location/…/workflow/…" />
        <p className="mt-1 text-xs text-slate-500">
          Build a workflow with one Internal notification step to you (re-entry on), publish it, and paste its link here. The why is on the contact as App ping why, and on a note.
        </p>
        {ghlPings.workflowId && !workflowIdFrom(ghlPings.workflowId)
          ? <p className="mt-1 text-xs text-red-600">That doesn't look like a GoHighLevel workflow link.</p>
          : ghlPings.enabled && !ghlPings.workflowId
          ? <p className="mt-1 text-xs text-amber-700">Nothing is sent until the workflow link is here.</p>
          : null}
      </section>

      <section className={BLOCK}>
        <h3 className={HEAD}>GoHighLevel opportunities copy</h3>
        <p className={HINT}>
          Copies every offer and deal onto GoHighLevel's Opportunities board every fifteen minutes, one way. A stage dragged there is overwritten.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={Boolean(form.ghlMirror?.enabled)} onChange={(e) => setMirror({ enabled: e.target.checked })} />
          <span className="font-semibold">Copy offers and deals to Opportunities</span>
        </label>
        {form.ghlMirror?.enabled && (
          <div className="mt-3 space-y-4">
            {pipelines?.scopeMissing && <p className="text-xs text-amber-700">{pipelines.error}</p>}
            {[["acquisitions", "Acquisitions", null, null],
              ["dispositions", "Deals to buyers", DISPO_STAGES, { under_contract: "Under contract", buyer_found: "Buyer found", assigned: "Assigned", closed: "Closed (won)", fell_through: "Fell through (lost)" }]].map(([side, title, keysIn, labelsIn]) => {
              const cfg = (form.ghlMirror || {})[side] || {};
              const pl = (pipelines?.list || []).find((p) => p.id === cfg.pipelineId);
              const tiers = side === "acquisitions" && (cfg.mode || "tiers") === "tiers";
              const keys = keysIn || (tiers ? TIER_KEYS : [...ACQ_LANES, ...ACQ_TERMINAL]);
              const labels = labelsIn || (tiers
                ? { "tier-1": "Tier 1 — has a deal / new property", "tier-2": "Tier 2 — open to working with us", "tier-3": "Tier 3 — passed / no fit", none: "No tier yet (optional)" }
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
                      An agent's tier is their tier tag — the one the bot's rules set and your workflows read — with a live deal counting as Tier 1.
                      Tag snapshots older than a day are re-read from GoHighLevel, and a tier the bot moves is written to the pipeline at once.
                    </p>
                  )}
                  <label className="block">
                    <span className="text-xs font-medium text-slate-600">Pipeline</span>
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
                disabled={mirrorRun === "running"} title="Save your mapping first if you changed it, then write every offer whose copy is behind"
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

      <section className={BLOCK}>
        <h3 className={HEAD}>Targets</h3>
        <p className="mb-3 text-xs text-slate-500">
          What Reports → Results measures against. Nothing here sends, spends or changes an offer.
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

      <section className={BLOCK}>
        <h3 className={HEAD}>Contact record</h3>
        <p className={HINT}>
          The app keeps its own record of every agent and buyer: what they buy, what they told us, every offer and deal. Fill it once
          from what already exists; running it again is harmless.
        </p>
        <ContactBackfill />
      </section>

      <section className={BLOCK}>
        <h3 className={HEAD}>Fill in contacts from their conversations</h3>
        <p className={HINT}>
          Reads recent conversations and fills in the contact's fields in GoHighLevel: what a buyer buys, where an agent works. Leaves a
          note on each one it changes. Skips anyone who didn't reply. About 2 to 5 cents a contact.
        </p>
        <EnrichSweep />
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={Boolean(form.enrichSweepNightly)}
            onChange={(e) => { setSaved(false); setForm((f) => ({ ...f, enrichSweepNightly: e.target.checked })); }} />
          Do this every night for the last day's conversations
        </label>
        <label className="mt-3 block">
          <span className={LABEL}>Extra instructions (optional)</span>
          <textarea rows={3} value={form.enrichExtraInstructions || ""} onChange={(e) => set("enrichExtraInstructions")(e.target.value)}
            placeholder="e.g. what 'hot' means for our team" className={INPUT_CLS} />
          <span className="mt-1 block text-xs text-slate-500">Also used when the app reads a plain-English buyer search.</span>
        </label>
      </section>

      <section className={BLOCK}>
        <h3 className={HEAD}>Contact fields</h3>
        <p className={HINT}>Every custom field on a GoHighLevel contact, with a preview where you can see and edit one person's values.</p>
        <button type="button" onClick={() => setShowFields(true)}
          className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-semibold hover:bg-slate-50">
          Open fields manager
        </button>
      </section>
      </Fold>

      <p className="px-1 text-sm text-slate-600">
        Texts are set up on Automation: <a className="font-semibold underline" href={appHref("/", "agents")}>Agent texts</a>, <a className="font-semibold underline" href={appHref("/", "investors")}>Buyer texts</a> and <a className="font-semibold underline" href={appHref("/", "bot")}>Bot replies</a>.
      </p>
      </>)}

      {mode === "outreach" && (
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Finding agents</h2>
        <p className={HINT}>Pulls active listings and their agents from RentCast. The zips or city here are where a pull looks first.</p>
        {STANDALONE
          ? <Secret label="RentCast API key" value={form.rentcastApiKey || ""} onChange={set("rentcastApiKey")} placeholder="..." secret={form.__secrets?.rentcastApiKey} />
          : form.__secrets && !form.__secrets.rentcastApiKey?.set && (
            <p className="text-sm text-amber-800">There is no RentCast key, so no listings can be pulled. <a className="font-semibold underline" href={settingsHref("connections")}>Add it in Settings</a>.</p>)}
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
                Nothing sends unless "first text about their listing" is ticked on Automation → Bot replies.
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
                  <option value="app">The app writes it, in your voice (no GoHighLevel workflow)</option>
                  <option value="ghl">The GoHighLevel workflow template (trigger tag, as before)</option>
                  <option value="workflow">Enroll them in a GoHighLevel workflow I pick</option>
                </select>
              </label>
              {(form.outreachAutopilot?.firstTouch || "app") === "app" && (
                <p className="col-span-2 text-xs text-slate-500">
                  The first texts and the follow-ups are written on the chart at the top of this page.
                </p>
              )}
              {(form.outreachAutopilot?.firstTouch || "app") === "app" && <div className="col-span-2"><FirstTextSamples /></div>}
              {form.outreachAutopilot?.firstTouch === "workflow" && (
                <WorkflowPick className="col-span-2" label="First-text workflow" workflows={outreachWorkflows}
                  value={form.outreachAutopilot?.workflowId || ""} onChange={setOutreachAuto("workflowId")}
                  hint="Only contacts the import creates are enrolled — anyone already in GoHighLevel is left alone." />
              )}
              <label className="col-span-2 block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Counties, read in turn</span>
                <textarea className={INPUT_CLS} rows={3} placeholder={"King, WA\nPierce, WA\nSnohomish, WA"}
                  value={Array.isArray(form.outreachAutopilot?.counties) ? form.outreachAutopilot.counties.map((c) => `${c.county}, ${c.state}`).join("\n") : form.outreachAutopilot?.counties || ""}
                  onChange={(e) => setOutreachAuto("counties")(e.target.value)} />
                <span className="mt-1 block text-xs text-slate-500">
                  One "County, ST" per line (no state = WA). Each run reads the counties in turn from where the last run stopped, and keeps going to the next county until it has the day's number or its requests for the day are spent.
                  Requests are spread over the billing month and stop at your plan's number (RentCast bills every request past it). Blank = the zips/city defaults above.
                </span>
              </label>
              <label className="col-span-2 block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">How to read them</span>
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
                <span className="mb-1 block text-xs font-semibold text-slate-600">Property types</span>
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
                  <span className="mb-1 block text-xs font-semibold text-slate-600">Share of new agents whose listings are already finished</span>
                  <span className="flex items-center gap-2">
                    <input type="number" min={0} max={100} className={`${INPUT_CLS} w-24`} value={form.outreachAutopilot?.turnkeyShare ?? 0}
                      onChange={(e) => setOutreachAuto("turnkeyShare")(e.target.value === "" ? 0 : Math.min(100, Math.max(0, Number(e.target.value) || 0)))} />
                    <span className="text-sm text-slate-500">%</span>
                  </span>
                  <span className="mt-1 block text-xs text-slate-500">
                    The off-market deals with committed buyers started on turnkey listings: the agent said "it's turnkey", we asked about their other fixers, and they brought us their next house. At most this share of the day's new agents. They get their own first text (Agent texts → First text → Edit), and none are texted until one is saved there. 0 = distressed listings only.
                  </span>
                </label>
              )}
              <label className="col-span-2 flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" className="mt-1" checked={Boolean(form.outreachAutopilot?.followUpEnabled)}
                  onChange={(e) => setOutreachAuto("followUpEnabled")(e.target.checked)} />
                <span>
                  Follow up with agents who never answered
                  <span className="block text-xs text-slate-500">
                    Agents enrolled by this sweep with no reply (no text or call back, nothing inbound in GoHighLevel) go into a second workflow.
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
                  Drafts wait in their reply box (the offer pane or the side window for GoHighLevel) until you let them send themselves.
                </span>
              </span>
            </label>
            <div className="mt-3 space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">How the check-ins should sound (optional)</span>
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
                      A check-in that names no number and passes every check goes on its own, spread across the afternoon. Off: each waits for your Send in the offer pane or the side window for GoHighLevel.
                    </span>
                  </span>
                </label>
                <label className="col-span-2 flex items-start gap-2 text-sm text-slate-700">
                  <input type="checkbox" className="mt-1" checked={Boolean(form.outreachAutopilot?.pulse?.thanksAutoSend)}
                    onChange={(e) => setAgentPulse("thanksAutoSend")(e.target.checked)} />
                  <span>
                    Let the thank-you after a close send itself
                    <span className="block text-xs text-slate-500">
                      A few days after a deal of theirs closes, the agent is thanked and asked whether anything else like it has crossed their desk. Skipped when you already texted them since the close. Off: it waits for your Send in the offer pane or the side window for GoHighLevel.
                    </span>
                  </span>
                </label>
                <div className="col-span-2"><AgentPulsePreview /></div>
              </div>
            )}
          </div>
        </div>
      </section>
      )}

      {mode === "dispo" && (<>
      {STANDALONE && (
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Keys</h2>
        <div className="space-y-4">
          <KeyField {...secretProps("aiApiKey")} label="Anthropic" placeholder="sk-ant-..." does="Searches buyers in plain English." />
          <KeyField {...secretProps("googleApiKey")} label="Google Drive" placeholder="AIza..." does={GOOGLE_DOES} />
        </div>
      </section>
      )}
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">Buyers and deal texts</h2>
        <p className={HINT}>Which GoHighLevel contacts count as buyers, and how a deal reaches them.</p>
        <Txt label="Buyer tags" value={form.dispoTags || ""} onChange={set("dispoTags")}
          placeholder="investor, investor-active, investor-stale, on-deal, disposition-*" />
        <p className="mt-1 text-xs text-slate-500">
          Comma separated. A trailing <span className="font-mono">*</span> matches a family of tags —
          <span className="font-mono"> disposition-*</span> picks up every market you text deals to, including
          ones you add later, without editing this again. Leave blank for the defaults
          (<span className="font-mono">investor, investor-active, investor-stale, on-deal</span>).
        </p>
        <div className="mt-3">
          <Txt label="Deal tag prefix" value={form.dispoBlastTagPrefix || ""} onChange={set("dispoBlastTagPrefix")}
            placeholder="dispo" />
          <p className="mt-1 text-xs text-slate-500">
            Buyers texted a deal get its own "&lt;prefix&gt;-&lt;deal&gt;" tag, so you can find them in GoHighLevel later.
            Nothing sends by itself unless deal texts are also allowed on the server.
          </p>
        </div>

        {/* The selling side on its own. Blasts from the app are outbound
            drafts the scheduler sends, staggered; the rest are guarded. */}
        <div className="mt-4 space-y-3 rounded-lg border border-slate-200 p-3">
          <div className="text-sm font-semibold">Deal texts</div>
          {/* One buyer, one week (shared/buyer-touch.js, 2026-10-05). */}
          <div className="rounded-md bg-slate-50 p-2.5">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={form.dispoAutopilot?.touchBudget?.enabled !== false} onChange={(e) => setTouch("enabled")(e.target.checked)} />
              <span>
                <span className="font-medium">Limit how often a buyer is texted automatically</span>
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
            <span className="text-xs font-medium text-slate-600">How a deal text goes out</span>
            <select className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
              value={form.dispoAutopilot?.sendWith || "app"} onChange={(e) => setDispoAuto("sendWith")(e.target.value)}>
              <option value="app">From the app — one text per buyer, staggered, recorded (drafts until "sent them a deal" is ticked)</option>
              <option value="ghl">The GoHighLevel workflow — the app only applies the trigger tag</option>
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="col-span-2 block">
              <span className="mb-1 block text-xs font-semibold text-slate-600">The package link in a deal text</span>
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
            <span><span className="font-semibold">Text buyers when an offer becomes a deal</span><span className="block text-xs text-slate-500">It goes to everyone who bought in its city or told us they buy in its city, ZIP or region, whatever their tier, best fit first. Each morning after, anyone new who fits and hasn't had it, until a buyer commits. A borrower-list region tag alone isn't enough. Never to a buyer whose own buy box rules it out, or who is on another live deal. A mobile home goes only to buyers who said they buy them, wherever they are on file.</span></span>
          </label>
          {/* A buyer with no phone (2026-10-01: fourteen of the twenty mobile
              home buyers had only an email). Drafting is on; sending is yours. */}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={form.dispoAutopilot?.email?.draft !== false}
              onChange={(e) => setDispoAuto("email")({ ...(form.dispoAutopilot?.email || {}), draft: e.target.checked })} />
            <span><span className="font-semibold">Email the deal to buyers with no phone</span><span className="block text-xs text-slate-500">A buyer who fits but has only an email gets the deal by email: a subject line with what it is and the price, the same facts as the text, their package link. A buyer who asked for deals by email (Deals by email on their record) gets each deal by email as well as the text. They wait for your Send in the side window for GoHighLevel.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm pl-6">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.email?.autoSend)}
              onChange={(e) => setDispoAuto("email")({ ...(form.dispoAutopilot?.email || {}), autoSend: e.target.checked })} />
            <span><span className="font-semibold">Emailed deals send themselves</span><span className="block text-xs text-slate-500">Off: each one waits for you to press Send. On: they go out staggered like the texts, under the same switches.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.dataroomOnPromote)} onChange={(e) => setDispoAuto("dataroomOnPromote")(e.target.checked)} />
            <span><span className="font-semibold">Build the buyer page when an offer becomes a deal</span><span className="block text-xs text-slate-500">Built straight away, before anyone is texted, so every "want the details?" has a page behind it.</span></span>
          </label>
          {/* The buyer walkthrough (shared/showing.js). Asking isn't committing:
              a blast may ask on its own; confirming a buyer's time stays yours. */}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={form.dispoAutopilot?.showings?.askInBlast !== false}
              onChange={(e) => setDispoAuto("showings")({ ...(form.dispoAutopilot?.showings || {}), askInBlast: e.target.checked })} />
            <span><span className="font-semibold">Deal texts ask buyers to walk it</span><span className="block text-xs text-slate-500">The text ends on the walkthrough: the deal's window ("Walkthrough is Sat Oct 3, 10am-12pm. Can you make it?") or, with none set, when they could get out to see it. Replies that say yes are drafts for you to confirm.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.showings?.askAgentOnPromote)}
              onChange={(e) => setDispoAuto("showings")({ ...(form.dispoAutopilot?.showings || {}), askAgentOnPromote: e.target.checked })} />
            <span><span className="font-semibold">Ask the listing agent for a walkthrough window</span><span className="block text-xs text-slate-500">When an offer becomes a deal, text the listing agent asking for a day and an hour window for buyers, and whether they let them in or there's a lockbox. You set the window on the deal when they answer.</span></span>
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
            <span><span className="font-semibold">Walkthrough texts send themselves</span><span className="block text-xs text-slate-500">Off: they wait for your Send in the side window for GoHighLevel. Confirming a buyer's time is always yours.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.autoInvite)} onChange={(e) => setDispoAuto("autoInvite")(e.target.checked)} />
            <span><span className="font-semibold">Send the buyer page link by itself</span><span className="block text-xs text-slate-500">When a buyer already evaluating a deal asks for details and their buy box fits it — or they rank 60+ for the deal and aren't Cold — the tracked link is texted without a click. A cold "send me details" still asks you.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.paperworkOnCommit)} onChange={(e) => setDispoAuto("paperworkOnCommit")(e.target.checked)} />
            <span><span className="font-semibold">Draft the assignment when a buyer commits</span><span className="block text-xs text-slate-500">The assignment PDF is generated from the deal and the buyer for you to review. Nothing is sent.</span></span>
          </label>
          {/* The delivery check's one retry (delivery-watch.js, 2026-11-09). */}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.retryBlocked)} onChange={(e) => setDispoAuto("retryBlocked")(e.target.checked)} />
            <span><span className="font-semibold">Send a blocked deal text once more without the link</span><span className="block text-xs text-slate-500">When the carrier blocks a deal text, the same text goes once more with no link, to that buyer for that deal, never a third time. It goes by itself only if the first one did. Needs the delivery check on (Automation → Bot replies).</span></span>
          </label>
        </div>

        {/* Between deals. The pool only ever hears from us when we're selling;
            this asks a few of them a day whether they're buying and what. */}
        <label className="mt-4 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.bookSync?.enabled)} onChange={(e) => setDispoAuto("bookSync")({ ...(form.dispoAutopilot?.bookSync || {}), enabled: e.target.checked })} />
          <span><span className="font-semibold">Sync the buyer list from GoHighLevel every night at 4am</span><span className="block text-xs text-slate-500">Brings in new buyers, tag changes and fields edited in GoHighLevel, the same as pressing Sync on Buyers. What buyers text us reaches the list straight away either way. Reads GoHighLevel only; nothing is sent.</span></span>
        </label>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.reads?.enabled)} onChange={(e) => setDispoAuto("reads")({ ...(form.dispoAutopilot?.reads || {}), enabled: e.target.checked })} />
          <span><span className="font-semibold">Keep "In their words" current every night at 5am</span><span className="block text-xs text-slate-500">Re-reads each buyer's texts, emails and calls once their thread has moved, and keeps what they said about how they buy, word for word, on Buyers. One AI call per thread that moved (up to {form.dispoAutopilot?.reads?.maxPerRun || 150} a night). Nothing is sent, and their buy box only changes when you press Add to buy box.</span></span>
        </label>
        <div className="mt-4 space-y-3 rounded-lg border border-slate-200 p-3">
          <div className="text-sm font-semibold">Pulse check between deals</div>
          <p className="text-xs text-slate-500">
            A few buyers each workday get one personal text with no deal in it: are you buying right now, and what's your
            buy box. The bot writes each one from their thread and record (deals we've sent, the city they last bought in,
            what they buy). Buyers who never wrote back go first; buyers you've talked with keep a share of every day.
            Nobody mid-conversation, just sent a deal, on a live deal, or opted out.
          </p>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.pulse?.enabled)} onChange={(e) => setPulse("enabled")(e.target.checked)} />
            <span><span className="font-semibold">Draft pulse checks every workday at 11am</span><span className="block text-xs text-slate-500">They wait in the side window for GoHighLevel for you to read, edit and send.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={Boolean(form.dispoAutopilot?.pulse?.autoSend)} onChange={(e) => setPulse("autoSend")(e.target.checked)} />
            <span><span className="font-semibold">Let them send themselves</span><span className="block text-xs text-slate-500">Spread across the day. A draft that names any number, or that the bot flagged, still waits for you. Deal texts must also be allowed on the server.</span></span>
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
      </>)}

      <SaveBar dirty={dirty} saving={saving} saved={saved} error={error} onSave={save} />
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
        agents to Tier 2, never-replied agents' cards are closed (they stay in outreach). Then delete the empty stages in GoHighLevel.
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
