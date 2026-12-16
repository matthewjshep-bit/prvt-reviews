// ConversationAi.jsx — the bot's half of Autopilot → Advanced settings: where
// it is tuned.
//
// Top to bottom: the switches that matter most (on/off, the daily cap, whether
// the broker can send at all), what is waiting right now, who the bot is and
// how it writes; then More settings, folded: the rest of the editors, how it has
// been doing, and the history that says which intents are ready to send on
// their own. Config edits are local until Save;
// the page owns only its own blob, and Settings never writes it.

import React, { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Power } from "lucide-react";
import { INTENT_LABEL, PARTY_LABEL, normalizeConversationAi, starterConfig } from "@shared/conversation-ai.js";
import { VERDICT_LABEL, readSpanNote } from "@shared/graduation.js";
import { outcomeRows, promptLine } from "@shared/reply-outcomes.js";
import { getConversationAi, getConversationHistory, getReplyDrafts, getSettings, listOffers, listWorkflows, saveConversationAi, setConversationEnabled } from "./api.js";
import { autoAcceptCeiling } from "@shared/auto-accept.js";
import { fmtMoney } from "@shared/offer-calc.js";
import { BTN, BTN_PRIMARY, ErrorBar, FilterChips, KpiRow, Pill, SkeletonRows, TableCard } from "./ui.jsx";
import {
  AnswersEditor, WriteUpTermsEditor, AutoSendCard, BookingCard, CounterBandCard, ExamplesEditor, FollowUpCard, INPUT_CLS, InvestorBandCard, MediaCard, ContactCardCard, OptOutCard, PartyPlaybooks,
  CoachSettingsCard, LearnFromReviewsCard, GmailCard, DeliveryWatchCard, HeldToNeedsMattCard, LaneBreakerCard, BootPassCard, ReplyOutcomesCard, PersonaCard, ProfileCard, RequoteCard, RoutingCard, RulesEditor, Section, StyleCard,
} from "./ConversationPlaybooks.jsx";
import { IntentPill, PartyPill, ago, intentLabel } from "./ConversationOutbox.jsx";

/**
 * heldReplies(outbox) → { held, scheduled, replies?, machine?, top? } — from
 * the outbox's `counts` (every row; audit 2026-12-05: the list stops at 50 a
 * status, and this line counted the list), else from the list as before.
 * With the outbox's `held` (2026-12-10 audit UX10-F2): how many are a
 * person's replies and how many texts the machine started, and the reason
 * most of the machine's wait on.
 */
export function heldReplies(r = {}) {
  const c = r?.counts;
  const list = r?.drafts || [];
  const base = c && Number.isFinite(c.draft) && Number.isFinite(c.scheduled)
    ? { held: c.draft, scheduled: c.scheduled }
    : { held: list.filter((d) => d?.status === "draft").length, scheduled: list.filter((d) => d?.status === "scheduled").length };
  const h = r?.held;
  if (!h || !Number.isFinite(h.replies) || !Number.isFinite(h.machine)) return base;
  const top = (h.groups || [])[0];
  return { ...base, replies: h.replies, machine: h.machine, ...(top ? { top: { label: top.label, reason: top.reason, n: top.n } } : {}) };
}

/**
 * historyKpis({ totals, days, graduation, span }) → the history tiles. `pending`
 * counts draft, scheduled and sending (draftStats), so its tile is
 * "Not sent yet", not "held": the line above calls only drafts held.
 */
export function historyKpis({ totals, days, graduation, span } = {}) {
  const t = totals || {};
  // A capped read covers its newest days only: both dated tiles say which,
  // since both count the same rows (2026-12-05).
  const shown = span?.capped ? span.days : days;
  return [
    { label: `Drafts · ${shown}d`, value: t.total ?? "—", hint: readSpanNote(span) || undefined },
    { label: "Sent itself", value: t.autoSent ?? "—", hint: "Replies that went out with nobody reading them" },
    { label: "Sent as written", value: t.sent ? `${Math.round(((t.sentUnedited || 0) / t.sent) * 100)}%` : "—", hint: "Of the replies a person sent, how many they didn't edit" },
    { label: `Not sent yet · ${shown}d`, value: t.pending ?? "—", hint: "Replies drafted in the period not yet sent, dismissed or closed: held for you, or counting down to send" },
    { label: "Ready to promote", value: graduation ? graduation.ready : "—", hint: "Intents a person has sent as written often enough to send themselves" },
  ];
}

/**
 * heldWords(n) → the line's words: a person's held replies apart from the
 * texts the machine started (2026-12-10 audit UX10-F2: 930 held drafts, most
 * of them the machine's own first texts, read as "held replies" the nightly
 * check handles), and what happens to each kind. Held replies: the nightly
 * check closes a quiet one (quietHolds) and, loose, may send a holding reply;
 * the rest wait. Machine texts: their own run may rewrite or schedule one
 * (the lot finder lifts a "reads like a machine" hold once the words read
 * clean); the rest wait for a Send.
 */
export function heldWords(n = {}) {
  const later = n.scheduled ? ` · ${n.scheduled} set to send themselves` : "";
  const pl = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const nightly = "the nightly check closes ones with nothing to answer and may send a holding reply; the rest wait for you";
  const ownRun = (k) => (k === 1 ? "it waits for your Send unless its own run rewrites or reschedules it"
    : "they wait for your Send unless their own run rewrites or reschedules them");
  if (!n.held) return `No held drafts: every inbound text has been answered or is being drafted${later}.`;
  if (!Number.isFinite(n.replies) || !Number.isFinite(n.machine)) {
    return `${pl(n.held, "held draft", "held drafts")}: the nightly check closes held replies with nothing to answer and may send a holding reply, and a machine text's own run may reschedule it; the rest wait for you${later}.`;
  }
  const parts = [];
  if (n.replies) parts.push(`${pl(n.replies, "held reply", "held replies")} to something they wrote: ${nightly}`);
  if (n.machine) parts.push(`${pl(n.machine, "held text", "held texts")} the machine started${n.top ? ` (${n.top.n} ${n.top.label}: ${n.top.reason})` : ""}: ${ownRun(n.machine)}`);
  return `${parts.join(" · ")}${later}.`;
}

// How many drafts are held, and whose. There is no Today to open (2026-10-20).
function DraftsWaiting({ refreshKey }) {
  const [n, setN] = useState(null);
  useEffect(() => {
    let live = true;
    getReplyDrafts().then((r) => { if (live) setN(heldReplies(r)); }).catch(() => {});
    return () => { live = false; };
  }, [refreshKey]);
  if (n == null) return null;
  return (
    <div className="flex items-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm">
      <span className={n.held ? "" : "text-slate-500"}>{heldWords(n)}</span>
    </div>
  );
}

export default function ConversationAi({ settings, onDirty = null }) {
  const [config, setConfig] = useState(null);
  const [form, setForm] = useState(null);
  const [version, setVersion] = useState(0);
  const [sendsEnabled, setSendsEnabled] = useState(true);
  const [seeded, setSeeded] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [workflows, setWorkflows] = useState({ list: [], loading: true, scopeMissing: false, error: "" });
  // The counter band's worked example. An operator shouldn't have to trust a
  // description of the ceiling — they should see it in dollars on a house they
  // recognise. Computed from the newest offer that has numbers on it, through
  // the same pure function the broker gates on.
  const [bandExample, setBandExample] = useState(null);
  const [history, setHistory] = useState(null);
  const [days, setDays] = useState(30);
  const [refreshKey, setRefreshKey] = useState(0);
  const [toggling, setToggling] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    getConversationAi()
      .then((r) => { setConfig(r.config); setForm(r.config); setSendsEnabled(Boolean(r.sendsEnabled)); setSeeded(Boolean(r.seeded)); setVersion((v) => v + 1); })
      .catch((e) => setError(e.message));
    listWorkflows()
      .then((r) => setWorkflows({ list: r.workflows || [], loading: false, scopeMissing: Boolean(r.scopeMissing), error: r.error || "" }))
      .catch((e) => setWorkflows({ list: [], loading: false, scopeMissing: false, error: e.message }));
    Promise.all([listOffers({ limit: 25, lean: true }), getSettings()])
      .then(([offers, settings]) => {
        // listOffers and getSettings both unwrap their envelope already.
        const offer = (offers || []).find((x) => x.arv > 0 && x.repairs > 0 && x.cashAmount > 0);
        if (!offer) return setBandExample(null);
        const c = autoAcceptCeiling({ offer, settings: settings || {} });
        setBandExample({ ...c, address: offer.address,
          oursText: fmtMoney(offer.cashAmount), ceilingText: fmtMoney(c.ceiling) });
      })
      .catch(() => setBandExample(null));
  }, []);

  useEffect(() => {
    getConversationHistory(days).then(setHistory).catch(() => setHistory({ drafts: [], stats: { byParty: {}, totals: {} } }));
  }, [days, refreshKey]);

  const dirty = useMemo(() => form && config && JSON.stringify(normalizeConversationAi(form)) !== JSON.stringify(config), [form, config]);
  useEffect(() => { onDirty?.(Boolean(dirty)); }, [dirty, onDirty]);   // the shell asks before a tab switch drops them
  const patch = (partial) => { setSaved(false); setForm((f) => ({ ...f, ...partial })); };

  // On and off take effect the moment they're clicked — no Save, because the
  // moment you reach for this is the moment you don't want to think. Off also
  // holds every reply already counting down to send itself.
  async function setEnabled(next) {
    if (!next && !window.confirm("Turn the Conversation AI off?\n\nNo new drafts are written, and anything counting down to send itself is held for you.")) return;
    setToggling(true); setError(""); setNotice("");
    try {
      const r = await setConversationEnabled(next);
      setConfig(r.config);
      setForm((f) => ({ ...f, enabled: r.config.enabled }));
      setNotice(next
        ? "Conversation AI is back on."
        : `Conversation AI is off.${r.held ? ` ${r.held} repl${r.held === 1 ? "y that was" : "ies that were"} counting down ${r.held === 1 ? "was" : "were"} held.` : ""}`);
    } catch (e) { setError(e.message); }
    setToggling(false);
  }

  async function save() {
    setSaving(true); setError("");
    try {
      const next = await saveConversationAi(form);
      setConfig(next); setForm(next); setSeeded(false); setVersion((v) => v + 1); setSaved(true);
    } catch (e) { setError(e.message); }
    setSaving(false);
  }

  // Promote: tick one intent on its party's allowlist. Saves on the spot when
  // nothing else is pending, so the click is the decision; with other edits
  // open it only ticks, and the Save button carries them all together.
  async function promote(party, intent) {
    const pb = form.parties[party];
    const label = INTENT_LABEL[party]?.[intent] || intent;
    if (!window.confirm(`Let "${label}" replies to ${PARTY_LABEL[party].toLowerCase()}s send themselves?\n\nEvery other gate still applies: quiet hours, the delay, the money guard, the daily cap.`)) return;
    const next = { ...form, parties: { ...form.parties, [party]: { ...pb, autoSend: { enabled: true, intents: [...new Set([...(pb.autoSend?.intents || []), intent])] } } } };
    if (dirty) { patch(next); setNotice(`"${label}" is ticked — press Save to keep it with your other changes.`); return; }
    setSaving(true); setError("");
    try {
      const savedConfig = await saveConversationAi(next);
      setConfig(savedConfig); setForm(savedConfig); setSaved(true);
      setNotice(`"${label}" replies to ${PARTY_LABEL[party].toLowerCase()}s now send themselves.`);
      setRefreshKey((k) => k + 1);
    } catch (e) { setError(e.message); }
    setSaving(false);
  }

  if (error && !form) return <ErrorBar>{error}</ErrorBar>;
  if (!form) return <SkeletonRows cols={4} rows={4} />;

  const kpis = historyKpis({ totals: history?.stats?.totals, days, graduation: history?.graduation, span: history?.span });

  return (
    <div className="space-y-4">
      {!form.enabled && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3">
          <Power size={16} className="shrink-0 text-red-700" />
          <span className="text-sm font-bold text-red-800">Conversation AI is off</span>
          <span className="text-xs text-red-700">
            Nothing is being drafted and nothing can send itself. Inbound texts are waiting on you until it's back on.
          </span>
          <button type="button" disabled={toggling} onClick={() => setEnabled(true)}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-40">
            {toggling ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />} Turn it back on
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <button type="button" disabled={toggling} onClick={() => setEnabled(!form.enabled)}
          title={form.enabled ? "Stop it drafting, and hold anything counting down to send" : "Start drafting again"}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors disabled:opacity-40 ${
            form.enabled
              ? "border border-red-300 bg-white text-red-700 hover:bg-red-50"
              : "bg-emerald-600 text-white hover:bg-emerald-700"}`}>
          {toggling ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
          {form.enabled ? "Turn off" : "Turn on"}
        </button>
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800">
          <span className={`h-2 w-2 rounded-full ${form.enabled ? "bg-emerald-500" : "bg-red-500"}`} aria-hidden="true" />
          {form.enabled ? "On" : "Off"}
        </span>
        {/* 0 on either box means no cap. The caps are there to bound a
            runaway loop, not to ration a busy day — a blast to a big buyer
            list is a real day's traffic. */}
        <label className="flex items-center gap-2 text-sm text-slate-600" title="0 means no cap">
          Daily cap
          <input type="number" min="0" className="w-20 rounded-lg border border-slate-300 px-2 py-1 text-sm" value={form.dailyCap}
            onChange={(e) => patch({ dailyCap: Number(e.target.value) })} />
          drafts, and
          <input type="number" min="0" className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-sm" value={form.dailyCapPerContact}
            onChange={(e) => patch({ dailyCapPerContact: Number(e.target.value) })} />
          per contact
          <span className="text-xs text-slate-400">
            {form.dailyCap === 0 && form.dailyCapPerContact === 0 ? "no caps" : "0 = no cap"}
          </span>
        </label>
        {!sendsEnabled && (
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800" title="Set CARD_SENDS_ENABLED=true on the broker">
            Sends are off on the broker — nothing can go out, by you or by itself
          </span>
        )}
        {seeded && <span className="text-xs text-slate-500">Carried over from the old Reply agent settings — save once to keep it.</span>}
        {workflows.scopeMissing && (
          <span className="text-xs text-amber-700" title={workflows.error}>
            Add the workflows.readonly scope to your Private Integration so the starter can wire your TIER workflows by name.
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className={BTN}
            title="Replace the persona, rules, examples, routing, texting rules, opt-outs and both playbooks with the Shep Flips starter (your three GHL bots, consolidated). The on/off switch, the cap and the auto-send timing stay as they are; every auto-send stays off until you tick it."
            onClick={() => {
              if (!window.confirm("Load the Shep Flips starter playbook? It replaces the persona, rules, examples, routing, texting rules, opt-outs and both playbooks. Nothing is saved until you press Save.")) return;
              const st = starterConfig({
                signer: settings?.company?.signer || settings?.company?.name || "",
                company: settings?.company?.name || "Shep Flips",
                workflows: workflows.list,   // TIER 1/2/3 and Tier 1/2 Disposition are wired by name when the list is visible
              });
              patch({ ...st, enabled: form.enabled, dailyCap: form.dailyCap, dailyCapPerContact: form.dailyCapPerContact,
                autoSend: { ...st.autoSend, delayMinSec: form.autoSend.delayMinSec, delayMaxSec: form.autoSend.delayMaxSec, quietHours: form.autoSend.quietHours, machineUntil: form.autoSend.machineUntil, channels: form.autoSend.channels, offDays: form.autoSend.offDays || [] } });
            }}>
            Load starter playbook
          </button>
          {saved && !dirty && <span className="inline-flex items-center gap-1 text-xs text-emerald-700"><Check size={13} /> Saved</span>}
          {dirty && <span className="text-xs text-amber-700">Unsaved changes</span>}
          <button type="button" className={BTN_PRIMARY} disabled={saving || (!dirty && !seeded)} onClick={save}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : null} Save
          </button>
        </div>
      </div>
      {error && <ErrorBar>{error}</ErrorBar>}
      {notice && <div className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">{notice}</div>}

      <DraftsWaiting refreshKey={refreshKey} />

      {/* Who the bot is and how it writes: the cards Matt works in
          (2026-10-20). What it texts agents and buyers unprompted is on the
          Agents and Investors tabs. */}
      <PersonaCard config={form} patch={patch} />
      <StyleCard config={form} patch={patch} />
      <RulesEditor config={form} patch={patch} />
      <ExamplesEditor config={form} patch={patch} />
      <AnswersEditor config={form} patch={patch} />

      {/* Everything else, folded away again. Same Save; nothing here changes
          by being folded. */}
      <details className="group rounded-xl border border-slate-200 bg-white">
        <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
          More settings
          <span className="ml-2 font-normal text-slate-500">routing, playbooks, follow-up ladders, auto-send timing, bands, coach, opt-outs and history</span>
        </summary>
        <div className="space-y-4 border-t border-slate-200 p-4">
          <KpiRow cols="sm:grid-cols-5" items={kpis} />
          <RoutingCard config={form} patch={patch} version={version} />
          <PartyPlaybooks config={form} patch={patch} workflows={workflows} />
          <FollowUpCard config={form} patch={patch} />
          <AutoSendCard config={form} patch={patch} version={version} />
          <CounterBandCard config={form} patch={patch} example={bandExample} />
          <InvestorBandCard config={form} patch={patch} />
          <BookingCard />
          <RequoteCard config={form} patch={patch} />
          <ProfileCard config={form} patch={patch} />
          <CoachSettingsCard config={form} patch={patch} />
          <LearnFromReviewsCard config={form} patch={patch} />
          <GmailCard config={form} patch={patch} />
          <DeliveryWatchCard config={form} patch={patch} />
          <HeldToNeedsMattCard config={form} patch={patch} />
          <LaneBreakerCard config={form} patch={patch} />
          <BootPassCard config={form} patch={patch} />
          <ReplyOutcomesCard config={form} patch={patch} />
          <OptOutCard config={form} patch={patch} version={version} workflows={workflows} />
          <MediaCard config={form} patch={patch} />
          <ContactCardCard config={form} patch={patch} />
          <WriteUpTermsEditor config={form} patch={patch} />
          <HistorySection history={history} days={days} setDays={setDays} onRefresh={() => setRefreshKey((k) => k + 1)} onPromote={promote} saving={saving} />
        </div>
      </details>
    </div>
  );
}

/* ---------- history + graduation stats ---------- */

const VERDICT_STYLE = {
  on: "bg-emerald-100 text-emerald-800",
  ready: "bg-blue-600 text-white",
  not_yet: "bg-amber-100 text-amber-800",
  not_enough: "bg-slate-100 text-slate-500",
  locked: "bg-slate-100 text-slate-400",
};

const outcomeOf = (d) => {
  if (d.status === "sent") return d.autoSent ? ["sent itself", "text-emerald-700"] : d.edited ? ["sent, edited", "text-slate-700"] : ["sent as written", "text-emerald-700"];
  if (d.status === "dismissed") return d.answeredBy === "you" ? ["you answered it", "text-slate-500"] : ["dismissed", "text-slate-500"];
  if (d.status === "superseded") return ["superseded", "text-slate-400"];
  if (d.status === "handled") return [d.intent === "opt_out" ? "opted out, no reply" : "handled", "text-slate-500"];
  if (d.status === "scheduled") return ["sending soon", "text-amber-700"];
  if (d.status === "sending") return ["sending", "text-amber-700"];
  return [d.heldAt ? "held, waiting" : "waiting", "text-amber-700"];
};

// One outcome rate in the graduation table: the share, greyed under the
// minimum, with the count behind it on hover.
function OutcomeRate({ cell, k, cls }) {
  if (!cell?.n) return <td className="px-2 py-1.5 text-right text-slate-300">—</td>;
  const rate = cell.rates?.[k];
  return (
    <td className={`px-2 py-1.5 text-right tabular-nums ${cell.small ? "text-slate-400" : cls}`} title={`${cell[k] || 0} of ${cell.n} texts scored${cell.small ? " (too few to call)" : ""}`}>
      {rate == null ? "—" : `${rate}%`}
    </td>
  );
}

// How many texts the rates stand on: the outcome read's own window (its
// note says which days), not the drafts columns' window.
const SCORED_TITLE = "Texts the bot sent that have had their 72 hours, in the window the note above names (not the drafts columns' window)";
const NO_TITLE = "Of the texts sent, how many got a no within 72 hours (a pass, \"no thanks\", \"not interested\") and nothing useful after it";
const CHASED_TITLE = "Of the texts sent, how many an agent answered by asking where things stand (\"any update?\") and nothing useful after it: what a stall gets back";
const OutcomeCount =({ cell }) => <td className={`px-2 py-1.5 text-right tabular-nums ${cell?.n ? "" : "text-slate-300"}`}>{cell?.n || "—"}</td>;
const OUTCOME_PARTY_LABEL = { ...PARTY_LABEL, owner: "Lot owner" };
// The party chip a scored party sits under: a lot owner is an agent, as in the drafts counts.
const chipOf = (p) => (p === "investor" || p === "unknown" ? p : "agent");

/**
 * OutcomesNote({ outcomes }) — what the outcome columns cover, the four-week
 * line and the prompt line, or how to switch the read on.
 */
export function OutcomesNote({ outcomes }) {
  if (!outcomes) return null;
  if (!outcomes.card) {
    return (
      <p className="mb-3 text-xs text-slate-500">
        {outcomes.on
          ? "What came of each text the bot sent is read once a night at 5am; the first read fills the useful, said no, chased, STOP and you columns."
          : "What came of each text the bot sent (a useful answer, a STOP, you stepping in) is read once a night when What happened next is switched on, above."}
      </p>
    );
  }
  const prompts = promptLine(outcomes.card.byPrompt, { partyLabel: PARTY_LABEL });
  return (
    <div className="mb-3 space-y-1 text-xs">
      {outcomes.status === "error" && <p className="text-amber-700">Last night's read failed ({outcomes.error}); showing the one before.</p>}
      <p className="text-slate-500">
        Useful, said no, chased, STOP and you: {outcomes.note}{outcomes.at ? `, read ${ago(outcomes.at)}` : ""}. Useful is an answer with something in it (a house, a number, a call, the answer); said no is a pass or a plain "no thanks"; chased is an agent asking us where things stand ("any update?"); STOP is a request to stop; you is you texting them yourself before they answered. Greyed under 20 texts.
      </p>
      {outcomes.trend?.line && <p className="text-slate-600">{outcomes.trend.line}</p>}
      {prompts && <p className="text-slate-500">By prompt: {prompts}</p>}
    </div>
  );
}

export function HistorySection({ history, days, setDays, onRefresh, onPromote, saving }) {
  const [party, setParty] = useState("all");
  if (!history) return <Section title="History"><SkeletonRows cols={5} rows={3} /></Section>;
  const rows = (history.drafts || []).filter((d) => party === "all" || (d.party || "agent") === party);
  const byParty = history.stats?.byParty || {};
  const graduation = history.graduation;
  // What came of the texts, per graduation row (lot owners folded into
  // agents, as the drafts columns fold them) and for every intent no row lists.
  const outcomes = history.outcomes?.card ? outcomeRows(history.outcomes.card, graduation) : null;
  const restRows = (outcomes?.rest || []).filter((r) => party === "all" || chipOf(r.party) === party);
  return (
    <Section title="History"
      intro={`Every draft in the window, and per intent, how often a person sent the AI's draft as written. An intent is ready to send itself once you've sent ${graduation?.rule?.minAsWrittenPct ?? 90}% of at least ${graduation?.rule?.minVerdicts ?? 20} of them untouched — press Promote and it goes on the allowlist.`}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <FilterChips value={party} onChange={setParty} label="Party"
          options={[["all", "All"], ["agent", "Agents"], ["investor", "Investors"], ["unknown", "Unknown"]].map(([key, label]) => ({ key, label, count: key === "all" ? history.drafts?.length : (byParty[key]?.total || 0) }))} />
        <select className={`${INPUT_CLS} ml-auto w-auto`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
        </select>
      </div>
      {history.span?.capped && (
        <p className="mb-3 text-xs text-amber-700">
          Showing the {readSpanNote(history.span)}. The drafts, counts and verdicts below cover those days, not the {days} you picked.
        </p>
      )}

      <OutcomesNote outcomes={history.outcomes} />

      {graduation && (
        <div className="mb-4 grid gap-3 lg:grid-cols-2">
          {Object.entries(graduation.byParty).filter(([p]) => party === "all" || p === party).map(([p, verdicts]) => (
            <TableCard key={p}>
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">{PARTY_LABEL[p] || p}s · intent</th>
                    <th className="px-2 py-2 text-right">drafts</th>
                    <th className="px-2 py-2 text-right" title="A person sent the AI's draft without editing it">as written</th>
                    <th className="px-2 py-2 text-right">edited</th>
                    <th className="px-2 py-2 text-right">dismissed</th>
                    <th className="px-2 py-2 text-right">sent itself</th>
                    <th className="px-2 py-2 text-right" title={SCORED_TITLE}>scored</th>
                    <th className="px-2 py-2 text-right" title="Of the texts sent, how many got an answer with something in it within 72 hours">useful</th>
                    <th className="px-2 py-2 text-right" title={NO_TITLE}>said no</th>
                    <th className="px-2 py-2 text-right" title={CHASED_TITLE}>chased</th>
                    <th className="px-2 py-2 text-right" title="Of the texts sent, how many got a STOP within 72 hours">STOP</th>
                    <th className="px-2 py-2 text-right" title="Of the texts sent, how many you followed with a text of your own before they answered">you</th>
                    <th className="px-2 py-2" title={`${graduation.rule.minAsWrittenPct}% as written over at least ${graduation.rule.minVerdicts} of your verdicts`}>verdict</th>
                    <th className="px-2 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {verdicts.filter((v) => v.verdicts > 0 || v.state === "ready" || v.state === "on" || (byParty[p]?.byIntent?.[v.intent]?.total || 0) > 0
                    || (outcomes?.cell(p, v.intent)?.n || 0) > 0).map((v) => {
                    const c = byParty[p]?.byIntent?.[v.intent] || {};
                    const oc = outcomes?.cell(p, v.intent);
                    const st = VERDICT_STYLE[v.state] || VERDICT_STYLE.not_enough;
                    return (
                      <tr key={v.intent} className="border-t border-slate-100">
                        <td className="px-3 py-1.5">{v.label}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{c.total || 0}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums font-semibold text-emerald-700">{v.asWritten}{v.pct != null && <span className="ml-1 font-normal text-slate-400">{v.pct}%</span>}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{c.sentEdited || 0}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{c.dismissed || 0}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{c.autoSent || 0}</td>
                        <OutcomeCount cell={oc} />
                        <OutcomeRate cell={oc} k="useful" cls="font-semibold text-emerald-700" />
                        <OutcomeRate cell={oc} k="no" cls="text-slate-700" />
                        <OutcomeRate cell={oc} k="chased" cls="text-amber-700" />
                        <OutcomeRate cell={oc} k="stop" cls="text-rose-700" />
                        <OutcomeRate cell={oc} k="override" cls="text-slate-700" />
                        <td className="px-2 py-1.5">
                          <Pill small label={VERDICT_LABEL[v.state]} cls={st}
                            title={v.state === "not_enough" ? `${v.needed} more verdict${v.needed === 1 ? "" : "s"} needed` : v.state === "not_yet" ? `${v.pct}% as written, needs ${graduation.rule.minAsWrittenPct}%` : ""} />
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {v.state === "ready" && onPromote && (
                            <button type="button" className={BTN_PRIMARY + " !px-2.5 !py-1 !text-xs"} disabled={saving} onClick={() => onPromote(p, v.intent)}>Promote</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableCard>
          ))}
        </div>
      )}

      {restRows.length > 0 && (
        <div className="mb-4"><TableCard>
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2" title="Texts the bot sent that no row above lists: lot owners, check-ins, the nightly audit's own texts">Other texts the bot sent · intent</th>
                <th className="px-2 py-2 text-right" title={SCORED_TITLE}>scored</th>
                <th className="px-2 py-2 text-right" title="Of the texts sent, how many got an answer with something in it within 72 hours">useful</th>
                <th className="px-2 py-2 text-right" title={NO_TITLE}>said no</th>
                <th className="px-2 py-2 text-right" title={CHASED_TITLE}>chased</th>
                <th className="px-2 py-2 text-right" title="Of the texts sent, how many got a STOP within 72 hours">STOP</th>
                <th className="px-2 py-2 text-right" title="Of the texts sent, how many you followed with a text of your own before they answered">you</th>
              </tr>
            </thead>
            <tbody>
              {restRows.map((r) => (
                <tr key={`${r.party}:${r.intent}`} className="border-t border-slate-100">
                  <td className="px-3 py-1.5"><span className="text-slate-500">{OUTCOME_PARTY_LABEL[r.party] || r.party} · </span>{intentLabel(r.party, r.intent)}</td>
                  <OutcomeCount cell={r.cell} />
                  <OutcomeRate cell={r.cell} k="useful" cls="font-semibold text-emerald-700" />
                  <OutcomeRate cell={r.cell} k="no" cls="text-slate-700" />
                  <OutcomeRate cell={r.cell} k="chased" cls="text-amber-700" />
                  <OutcomeRate cell={r.cell} k="stop" cls="text-rose-700" />
                  <OutcomeRate cell={r.cell} k="override" cls="text-slate-700" />
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard></div>
      )}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-400">No drafts in this window.</div>
      ) : (
        <TableCard>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
              <tr><th className="px-3 py-2">When</th><th className="px-3 py-2">Contact</th><th className="px-3 py-2">Intent</th><th className="px-3 py-2">They said</th><th className="px-3 py-2">Outcome</th><th className="px-3 py-2">Actions</th></tr>
            </thead>
            <tbody>
              {rows.slice(0, 200).map((d) => {
                const [label, cls] = outcomeOf(d);
                const acts = (d.actions || []).filter((a) => a.status === "done" || a.status === "applied");
                return (
                  <tr key={d.id} className="border-t border-slate-100 align-top">
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500" title={d.createdAt}>{ago(d.createdAt)}</td>
                    <td className="px-3 py-2"><div className="font-medium">{d.contactName || "—"}</div><PartyPill party={d.party} /></td>
                    <td className="px-3 py-2"><IntentPill party={d.party} intent={d.intent} /></td>
                    <td className="max-w-md px-3 py-2 text-xs text-slate-600" title={d.reply}>“{d.inbound}”</td>
                    <td className={`whitespace-nowrap px-3 py-2 text-xs ${cls}`}>{label}</td>
                    <td className="px-3 py-2 text-xs text-slate-500">{acts.map((a) => a.detail || a.type).join(", ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableCard>
      )}
      <button type="button" className="mt-2 text-xs text-slate-400 hover:text-slate-700" onClick={onRefresh}>Refresh</button>
    </Section>
  );
}
