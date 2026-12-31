// AutopilotCard.jsx — the three parts of Automation → On & off that are drawn
// from the switchboard (shared/graduation.js): the bar with the one stop
// button, the list of what runs by itself, and the presets.

import React, { useState } from "react";
import { AUTONOMY_MODES, AUTONOMY_LABEL, AUTONOMY_GLOSS, AUTONOMY_DOES } from "@shared/autonomy.js";
import { SWITCH_GROUPS, SWITCH_LABEL, RUNS_LABEL, readSpanNote } from "@shared/graduation.js";
import { BTN, BTN_PRIMARY, Pill } from "./ui.jsx";
import { setAutonomy, setConversationEnabled } from "./api.js";
import { PageLink } from "./AppLinks.jsx";

const STATE_CLS = {
  on: "bg-emerald-100 text-emerald-800",
  drafting: "bg-amber-100 text-amber-800",
  off: "bg-slate-100 text-slate-600",
  stopped: "bg-red-100 text-red-800",
};

// Where each row is changed. Lot owner texts have no link on purpose: they
// are paused, and bringing them back is a decision made on their own page.
const REPLIES = "bot", AGENT_TEXTS = "agents", BUYER_TEXTS = "investors", SETTINGS = "settings";
const CHANGED_ON = {
  outreach_pull: AGENT_TEXTS, outreach_open: AGENT_TEXTS, "ladder:outreach_nudge": AGENT_TEXTS, agent_checkin: AGENT_TEXTS,
  deal_texts: BUYER_TEXTS, deal_emails: BUYER_TEXTS, buyer_checkin: BUYER_TEXTS, showings: BUYER_TEXTS, auto_invite: BUYER_TEXTS, paperwork: BUYER_TEXTS,
  underwrite: SETTINGS, mirror: SETTINGS, owner_texts: null,
};

const n = (x) => Number(x || 0).toLocaleString("en-US");
const texts = (x) => `${n(x)} scheduled text${x === 1 ? "" : "s"}`;

/** What the pause asks first. A scheduled text goes back to a draft and stays one, so it says so. */
export function pauseWords(scheduled) {
  const what = scheduled > 1 ? `All ${n(scheduled)} scheduled texts go back to drafts. Turning this back on does not schedule them again.`
    : scheduled === 1 ? "The 1 scheduled text goes back to a draft. Turning this back on does not schedule it again."
      : "Any scheduled text goes back to a draft. Turning this back on does not schedule it again.";
  return `Pause all automatic texts?\n\n${what} No replies will be drafted.\n\nTexts sent by GoHighLevel workflows keep going. You can still text anyone yourself.`;
}

// A held reply to somebody who wrote to us is one the nightly check may send
// (shared/conversation-audit.js releasableHeld), and it can't tell a reply the
// pause held from any other: said here, or "stay drafts" isn't true. Held by
// ghl-broker/pause-button.test.mjs.
export const resumeWords = (ownersOff) =>
  `Turn automatic texts back on?\n\nThe bot starts drafting and sending again, within the limits you set. Texts that went back to drafts stay drafts, except that the nightly check may send a safe reply to someone who wrote to us in the last 3 days.${ownersOff ? " Texts to lot owners stay off." : ""}`;

const ask = (words) => typeof window === "undefined" || window.confirm(words);

export function StatusBar({ status, go, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const { conversationEnabled: on, sendsEnabled = true, scheduled, replies, repliesElsewhere: elsewhere, dailyMax } = status;
  const ownersOff = status.autopilot?.switches?.find((s) => s.key === "owner_texts")?.state === "off";

  const press = async () => {
    if (!ask(on ? pauseWords(scheduled) : resumeWords(ownersOff))) return;
    setBusy(true); setError(""); setDone("");
    try {
      const r = await setConversationEnabled(!on);
      setDone(!on ? "Automatic texts are back on." : r?.held ? `Paused. ${texts(r.held)} went back to drafts.` : "Paused. Nothing was scheduled.");
      await onDone?.();
    } catch (e) { setError(e?.message || "That didn't work. Try again."); }
    setBusy(false);
  };

  return (
    <section aria-label="Automatic texts" className={`rounded-xl border px-4 py-3.5 ${on ? "border-slate-200 bg-white" : "border-amber-300 bg-amber-50"}`}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-base font-bold text-slate-900">Automatic texts are {on ? "on" : "paused"}</h2>
          <p className="mt-0.5 flex flex-wrap gap-x-1.5 text-sm text-slate-600">
            {scheduled != null && <><PageLink go={go} view="followup">{n(scheduled)} scheduled</PageLink><span aria-hidden="true">·</span></>}
            {/* Each kind links to the page it is on: an agent's held reply under Scheduled & sent, a buyer's on its deal, a lot owner's on Sellers. */}
            {replies != null && <><PageLink go={go} view="followup">{n(replies)} {replies === 1 ? "reply" : "replies"} waiting for you</PageLink><span aria-hidden="true">·</span></>}
            {elsewhere?.deals > 0 && <><PageLink go={go} lane="all" view="deals">{n(elsewhere.deals)} from {elsewhere.deals === 1 ? "a buyer" : "buyers"} on Deals</PageLink><span aria-hidden="true">·</span></>}
            {elsewhere?.luxury > 0 && <><PageLink go={go} lane="luxury" view="sellers">{n(elsewhere.luxury)} from {elsewhere.luxury === 1 ? "a lot owner" : "lot owners"} on Sellers</PageLink><span aria-hidden="true">·</span></>}
            <span>{dailyMax ? `at most ${n(dailyMax)} automatic texts a day` : "no daily limit on automatic texts"}</span>
          </p>
        </div>
        <button type="button" onClick={press} disabled={busy}
          className={on ? "min-h-10 rounded-lg bg-red-600 px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-50" : `${BTN_PRIMARY} min-h-10`}>
          {busy ? (on ? "Pausing…" : "Turning on…") : on ? "Pause all automatic texts" : "Turn automatic texts back on"}
        </button>
      </div>
      {!sendsEnabled && <p className="mt-2 text-sm text-amber-800">Sending is switched off on the server, so no text leaves, yours or the bot's.</p>}
      {done && !error && <p role="status" className="mt-2 text-sm text-slate-700">{done}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </section>
  );
}

function Row({ s, go }) {
  const view = s.key in CHANGED_ON ? CHANGED_ON[s.key] : REPLIES;
  const label = (s.runs ? RUNS_LABEL : SWITCH_LABEL)[s.state];
  return (
    <li className="flex items-start gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className={`text-sm font-medium ${s.state === "off" ? "text-slate-600" : "text-slate-900"}`}>{s.label}</div>
        {(s.note || (s.typed && s.state === "on")) && (
          <div className="mt-0.5 text-xs leading-5 text-slate-500">
            {s.note}{s.typed && s.state === "on" && <>{s.note && !/[.!?]$/.test(s.note) ? ". " : " "}Can send a price you typed.</>}
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row-reverse sm:items-center sm:gap-3">
        <Pill label={label} cls={`${STATE_CLS[s.state]} justify-center sm:w-32`} />
        {view && <PageLink go={go} view={view} className="text-xs" aria-label={`Change: ${s.label}`}>Change</PageLink>}
      </div>
    </li>
  );
}

export default function AutopilotCard({ autopilot, go }) {
  if (!autopilot) return null;
  const { switches = [], counts = {}, readyToGraduate: ready = 0, graduationSpan } = autopilot;
  // Counted on the newest 1,000 drafts: say so when that is fewer days than
  // the rule's window (2026-12-05).
  const span = readSpanNote(graduationSpan);
  const summary = [[counts.on, "run by themselves"], [counts.drafting, "wait for you"], [counts.off, "off"], [counts.stopped, "stopped"]].filter(([c]) => c);
  return (
    <section aria-label="What runs by itself" className="rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
        <h2 className="text-sm font-bold text-slate-900">What runs by itself</h2>
        <p className="text-xs text-slate-600">{summary.map(([c, w]) => `${c} ${w}`).join(" · ")}</p>
      </div>
      {ready > 0 && (
        <p className="border-t border-slate-100 bg-slate-50 px-4 py-2 text-sm text-slate-700">
          You send {ready} kind{ready === 1 ? "" : "s"} of reply almost always as written, so {ready === 1 ? "it is" : "they are"} ready to go by {ready === 1 ? "itself" : "themselves"}{span ? ` (${span})` : ""}.{" "}
          <PageLink go={go} view={REPLIES}>See which</PageLink>
        </p>
      )}
      {SWITCH_GROUPS.map(([group, title]) => {
        const rows = switches.filter((s) => s.group === group && !s.part);
        if (!rows.length) return null;
        return (
          <div key={group} className="border-t border-slate-200">
            <h3 className="px-4 pb-1 pt-3 text-xs font-bold text-slate-600">{title}</h3>
            <ul className="divide-y divide-slate-100">{rows.map((s) => <Row key={s.key} s={s} go={go} />)}</ul>
          </div>
        );
      })}
    </section>
  );
}

// Four positions that set every switch at once. Picking one asks first, with
// the list of what it does, then saves at once.
export function AutonomyDial({ mode, onChange, busy }) {
  const current = AUTONOMY_MODES.includes(mode) ? mode : "custom";
  return (
    <div>
      <p className="mb-2 text-sm text-slate-600">One click sets every switch on this page at once and replaces what you set by hand. Automatic pricing and lot owner texts are not changed.</p>
      <div className="flex flex-wrap gap-2">
        {AUTONOMY_MODES.map((m) => (
          <button key={m} type="button" disabled={busy || m === current} aria-pressed={m === current} onClick={() => onChange?.(m)}
            className={m === current ? "inline-flex items-center rounded-lg border border-slate-700 bg-slate-700 px-2.5 py-1.5 text-xs font-semibold text-white" : BTN}>
            {AUTONOMY_LABEL[m]}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-slate-600">{current === "custom" ? "Now: your own mix. " : `Now: ${AUTONOMY_LABEL[current]}. `}{AUTONOMY_GLOSS[current]}{busy ? " Saving…" : ""}</p>
    </div>
  );
}

export function Presets({ mode, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const pick = async (m) => {
    const does = (AUTONOMY_DOES[m] || []).map((l) => `• ${l}`).join("\n");
    if (!ask(`Set the autopilot to ${AUTONOMY_LABEL[m]}?\n\n${does}\n\nEvery self-driving switch moves to this position. Playbooks, ladders and caps stay as they are. Automatic pricing is not changed by this.`)) return;
    setBusy(true); setError(""); setNote("");
    try {
      const r = await setAutonomy(m);
      setNote(`${AUTONOMY_LABEL[m]}.${r.held ? ` ${texts(r.held)} went back to drafts.` : ""}`);
      await onDone?.();
    } catch (e) { setError(e?.message || "That didn't work. Try again."); }
    setBusy(false);
  };
  return (
    <>
      <AutonomyDial mode={mode} onChange={pick} busy={busy} />
      {note && !error && <p role="status" className="mt-2 text-sm text-slate-700">{note}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </>
  );
}
