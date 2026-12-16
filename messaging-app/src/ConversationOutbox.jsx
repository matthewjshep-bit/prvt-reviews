// ConversationOutbox.jsx — the rows of the Conversation AI's outbox: what it
// is drafting right now, what it couldn't draft, and every reply waiting on a
// person or counting down to sending itself.
//
// One row component for both places it shows — the strip at the top of
// History and the "Waiting on you" card on the Conversation AI tab — so a
// draft looks and behaves the same wherever you meet it.

import React, { useEffect, useState } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Clock, ExternalLink, Loader2, MessageSquare, Pause, Play, Send } from "lucide-react";
import { ACTION_LABEL, DRAFT_FEEDBACK, DRAFT_FEEDBACK_LABEL, INTENT_LABEL, PARTY_LABEL, PASS_REASON_LABEL } from "@shared/conversation-ai.js";
import { PROPERTY_DETAIL_FIELDS } from "@shared/contact-record.js";
import { applyDraftAction, dismissReplyDraft, getContactThread, offerEditorUrl, holdReplyDraft, resumeConversationBot, sendReplyDraft } from "./api.js";
import ContactLink from "./ContactLink.jsx";
import { BTN, BTN_PRIMARY, Pill } from "./ui.jsx";
import RowFeedback from "./RowFeedback.jsx";
import ThreadView from "./ThreadView.jsx";

export const LIVE = new Set(["queued", "running"]);

const INTENT_CLS = {
  realm_check: "bg-violet-100 text-violet-800", take_check: "bg-violet-100 text-violet-800", realm_yes: "bg-emerald-100 text-emerald-800",
  counter: "bg-violet-100 text-violet-800", acceptance: "bg-emerald-100 text-emerald-800",
  rejection: "bg-rose-100 text-rose-700", passing: "bg-rose-100 text-rose-700",
  wants_call: "bg-amber-100 text-amber-800", scheduling: "bg-amber-100 text-amber-800",
  wants_walkthrough: "bg-amber-100 text-amber-800", proof_of_funds: "bg-amber-100 text-amber-800",
  price_pushback: "bg-violet-100 text-violet-800", wants_to_buy: "bg-emerald-100 text-emerald-800",
  new_property: "bg-sky-100 text-sky-800", interested: "bg-sky-100 text-sky-800",
  looking_for_deals: "bg-sky-100 text-sky-800", buybox_update: "bg-sky-100 text-sky-800",
  offer_nudge: "bg-indigo-100 text-indigo-800", blast_nudge: "bg-indigo-100 text-indigo-800",
  dataroom_nudge: "bg-indigo-100 text-indigo-800", deal_followup: "bg-indigo-100 text-indigo-800", buyer_pulse: "bg-indigo-100 text-indigo-800",
  showing_ask: "bg-amber-100 text-amber-800",
};
const PARTY_CLS = { agent: "bg-slate-200 text-slate-700", investor: "bg-sky-100 text-sky-800", unknown: "bg-amber-100 text-amber-800" };

// Why the clock woke this one up. Said in the operator's terms, not the
// kind's — "we sent them an offer and they went quiet" beats "offer_nudge".
export const money = (n) => `$${Math.round(Number(n) || 0).toLocaleString()}`;

const NUDGE_KINDS = {
  offer_nudge: (a) => `we sent an offer on ${a || "a property"} and heard nothing back`,
  blast_nudge: (a) => `we sent them ${a || "a deal"} and heard nothing back`,
  dataroom_nudge: (a) => `they opened the package on ${a || "a deal"} and went quiet`,
  deal_followup: (a) => `they said something about ${a || "a deal"} and went quiet`,
};

const PHASE = {
  queued: "Queued", waiting: "Waiting for follow-up texts", reading: "Reading the thread", drafting: "Drafting",
  saving: "Saving", filing: "Filing what it learned", acting: "Running actions", scheduling: "Scheduling",
};

export const intentLabel = (party, intent) =>
  INTENT_LABEL[party]?.[intent] || INTENT_LABEL.agent[intent] || String(intent || "").replace(/_/g, " ");

// Moved to ui.jsx with the other table primitives. Imported (not just
// re-exported) because this file uses it too — a bare `export … from` would
// forward the binding without putting it in scope here. Re-exported so the
// views that already import it from this page keep working.
import { ago } from "./ui.jsx";
export { ago };

export const countdown = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

export function PartyPill({ party, small = true }) {
  const p = party || "agent";
  return <Pill label={PARTY_LABEL[p] || p} cls={PARTY_CLS[p] || PARTY_CLS.agent} small={small} />;
}

export function IntentPill({ party, intent, small = true }) {
  return <Pill label={intentLabel(party, intent)} cls={INTENT_CLS[intent] || "bg-slate-100 text-slate-600"} small={small} />;
}

/**
 * OutboxList — the <li> rows. `jobs` and `drafts` come straight from the
 * outbox endpoint; `serverOffsetMs` is (browser clock − broker clock) at fetch
 * time so the countdown reads the broker's "now", not the laptop's.
 */
export function OutboxList({ jobs = [], drafts = [], sendsEnabled, serverOffsetMs = 0, onDone }) {
  const liveJobs = jobs.filter((j) => LIVE.has(j.status));
  const failed = jobs.filter((j) => (j.status === "error" || j.status === "held") && Date.now() - Date.parse(j.finishedAt || 0) < 3600_000);
  return (
    <ul className="divide-y divide-slate-200">
      {liveJobs.map((job) => (
        <li key={job.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
          <Loader2 size={14} className="shrink-0 animate-spin text-blue-600" />
          <span className="font-semibold text-slate-900">{job.contactName || "a contact"}</span>
          {job.party && <PartyPill party={job.party} />}
          <span className="text-xs text-slate-600">{PHASE[job.phase] || "Working"}</span>
          <span className="truncate text-xs text-slate-500">“{job.message}”</span>
        </li>
      ))}
      {failed.map((job) => (
        <li key={job.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
          <AlertTriangle size={14} className={`shrink-0 ${job.status === "held" ? "text-amber-600" : "text-red-600"}`} />
          <span className="font-semibold text-slate-900">{job.contactName || "a contact"}</span>
          <span className={`text-xs ${job.status === "held" ? "text-amber-800" : "text-red-700"}`}>
            {job.status === "held" ? job.heldReason || "held" : `${job.error || "drafting failed"} — answer by hand`}
          </span>
          {/* A hands-off tag is often the OLD GHL bot's, left on a contact years
              ago. One click takes it off; the next text goes through. */}
          {job.status === "held" && job.contactId && /bot is off for this contact/.test(job.heldReason || "") && (
            <button type="button" className={`${BTN} ml-auto`} title="Remove the hands-off tag so the bot may answer them again"
              onClick={async () => { try { await resumeConversationBot(job.contactId); onDone?.(); } catch (e) { alert(e.message); } }}>
              <Play size={12} /> Resume bot
            </button>
          )}
        </li>
      ))}
      {drafts.map((d) => (
        <DraftRow key={d.id} draft={d} sendsEnabled={sendsEnabled} serverOffsetMs={serverOffsetMs} onDone={onDone} />
      ))}
    </ul>
  );
}

// The recent thread with this person, read from GHL on demand — so a draft
// can be judged against what was actually said before it's edited or sent.
function ThreadPeek({ contactId }) {
  const [state, setState] = useState({ loading: true, messages: [], error: "", more: false });
  const bottom = React.useRef(null);
  useEffect(() => {
    let live = true;
    getContactThread(contactId, 30)
      .then((r) => { if (live) setState({ loading: false, messages: r.messages || [], more: Boolean(r.more), error: "" }); })
      .catch((e) => { if (live) setState({ loading: false, messages: [], more: false, error: e.message || "couldn't load the conversation" }); });
    return () => { live = false; };
  }, [contactId]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "nearest" }); }, [state.messages.length]);

  if (state.loading) return <div className="mt-2 flex items-center gap-2 text-xs text-slate-500"><Loader2 size={12} className="animate-spin" /> Loading the conversation…</div>;
  if (state.error) return <div className="mt-2 text-xs text-red-700">{state.error}</div>;
  if (!state.messages.length) return <div className="mt-2 text-xs text-slate-500">No messages with them in GHL yet.</div>;
  return (
    <div className="mt-2 max-h-80 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2.5">
      <ThreadView messages={state.messages} more={state.more} />
      <div ref={bottom} />
    </div>
  );
}

// `rowKind` / `feedback`: the Today row this draft sits in and what you have
// already taught it about this row (shared/row-feedback.js). The control
// renders on every draft, here and in the outbox.
// `embedded`: the draft is the reply box of Today's work pane, which already
// shows who, the whole thread and the Teach control — so the row leaves out
// its own copies of those, its textarea answers to the pane's R key
// (`textareaId`), and ⌘/Ctrl+Enter sends.
export function DraftRow({ draft: d, sendsEnabled, serverOffsetMs = 0, onDone, offerId = null, rowKind = "draft", feedback = null, embedded = false, textareaId }) {
  // The offer this draft is about, when the caller knows it (Today's queue does).
  const offerHref = (offerId || d.outbound?.offerId) ? offerEditorUrl(offerId || d.outbound.offerId) : null;
  const [showThread, setShowThread] = useState(false);
  const [text, setText] = useState(d.reply || "");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(false);
  // Why it was changed or binned — optional, for the nightly coach. An edit
  // picks one and sends as usual; Dismiss asks once and a chip is the answer.
  const [why, setWhy] = useState("");
  const [askWhy, setAskWhy] = useState(false);
  const [, tick] = useState(0);
  const scheduled = d.status === "scheduled" && d.sendAt;

  // The countdown re-renders once a second only while there is one.
  useEffect(() => {
    if (!scheduled) return undefined;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [scheduled]);

  const run = async (label, fn) => {
    setBusy(label); setError("");
    try { await fn(); onDone?.(); }
    catch (e) { setError(e.message); }
    setBusy("");
  };
  const dismiss = (code = "") => run("dismiss", () => dismissReplyDraft(d.id, code ? { code } : null));
  const send = async () => {
    setBusy("send"); setError("");
    try {
      const r = await sendReplyDraft(d.id, text, edited && why ? { code: why } : null);
      if (r.dryRun) { setPreview(true); setBusy(""); return; }
      onDone?.();
    } catch (e) { setError(e.message); setBusy(""); }
  };

  const edited = text.trim() !== String(d.reply || "").trim();
  const chars = text.length;
  const remaining = scheduled ? Date.parse(d.sendAt) - (Date.now() - serverOffsetMs) : 0;
  const actions = d.actions || [];
  const pending = actions.filter((a) => a.status === "pending");
  const settled = actions.filter((a) => a.status !== "pending");

  return (
    <li className="px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {scheduled
          ? <Clock size={14} className="shrink-0 text-amber-600" />
          : d.autoSendable
          ? <Check size={14} className="shrink-0 text-emerald-600" />
          : <AlertTriangle size={14} className="shrink-0 text-amber-600" />}
        {embedded && <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">The bot's draft</span>}
        {/* Straight through to the contact in GHL: the row tells you what was
            said, the record tells you everything else. */}
        {embedded ? null : d.contactId ? (
          <ContactLink contactId={d.contactId} name={d.contactName || "Unknown contact"} party={d.party} className="font-semibold text-slate-900" />
        ) : (
          <span className="font-semibold text-slate-900">{d.contactName || "Unknown contact"}</span>
        )}
        {!embedded && <PartyPill party={d.party} />}
        {!embedded && d.propertyAddress && !offerHref && <span className="text-xs text-slate-500">{d.propertyAddress}</span>}
        {!embedded && offerHref && (
          <a href={offerHref} target="_blank" rel="noreferrer" title="Open the offer"
            className="inline-flex items-center gap-1 text-xs text-blue-700 hover:underline">
            {d.propertyAddress || "Open the offer"} <ExternalLink size={11} />
          </a>
        )}
        <IntentPill party={d.party} intent={d.intent} />
        {d.channel === "email" && <Pill label="email" small />}
        <span className="ml-auto text-xs text-slate-500">{ago(d.createdAt)}</span>
      </div>

      {d.outbound?.kind === "take_check" ? (
        <div className="mt-1 text-xs text-slate-600">
          <span className="text-slate-400">Numbers came back:</span> our read on {d.outbound.address} is
          {d.outbound.arv ? ` ARV $${Number(d.outbound.arv).toLocaleString()}` : ""}{d.outbound.arv && d.outbound.rehab ? "," : ""}
          {d.outbound.rehab ? ` rehab about $${Number(d.outbound.rehab).toLocaleString()}` : ""} — this floats it to get theirs before the price is said.
        </div>
      ) : d.outbound?.kind === "realm_check" ? (
        <div className="mt-1 text-xs text-slate-600">
          <span className="text-slate-400">Numbers came back:</span> our offer on {d.outbound.address} is {d.outbound.amount ? `$${Number(d.outbound.amount).toLocaleString()}` : "set"} —
          {d.outbound.requote
            ? " re-run on their numbers, so this one goes out as a real underwrite."
            : " this floats it as a rough first pass, before the formal offer goes."}
        </div>
      ) : d.outbound?.kind === "blast_open" ? (
        <p className="text-xs text-slate-600">
          <span className="text-slate-400">Deal blast:</span> puts {d.outbound.address} in front of them — one of a staggered set to the shortlist.
        </p>
      ) : d.outbound?.kind === "check_in" ? (
        <p className="text-xs text-slate-600">
          <span className="text-slate-400">Check-in:</span> they passed on {d.outbound.address}{d.outbound.amount ? ` at $${Number(d.outbound.amount).toLocaleString()}` : ""} — asks whether the seller has come around.
        </p>
      ) : d.outbound?.kind === "showing_ask" ? (
        <p className="text-xs text-slate-600">
          <span className="text-slate-400">Walkthrough:</span> asks the listing agent for a window to bring buyers through {d.outbound.address}.
        </p>
      ) : d.outbound?.kind === "buyer_pulse" ? (
        <p className="text-xs text-slate-600">
          <span className="text-slate-400">Pulse check:</span> no deal in it — asks whether they're buying right now and what their buy box is.
        </p>
      ) : NUDGE_KINDS[d.outbound?.kind] ? (
        <div className="mt-1 text-xs text-slate-600">
          <span className="text-slate-400">Nobody answered:</span> {NUDGE_KINDS[d.outbound.kind](d.outbound.address)}
          {d.outbound.stepLabel ? ` — ${d.outbound.stepLabel}.` : "."}
        </div>
      ) : (
        <div className="mt-1 text-xs text-slate-600">
          <span className="text-slate-400">{d.inboundKind === "call" ? "On the call:" : "They said:"}</span> “{d.inbound}”
        </div>
      )}
      {d.summary && <div className="mt-0.5 text-xs text-slate-500">{d.summary}</div>}
      {/* What the bot heard as the reason. Shown whether or not the action
          that files it ran, so a rule you haven't wired yet still tells you
          something. */}
      {/* The agent's own numbers, beside nothing of ours — the point is to
          eyeball whether their expectations and ours are in the same zip code. */}
      {d.agentTake && (d.agentTake.arv || d.agentTake.rehab) && (
        <div className="mt-1 text-xs text-slate-700">
          <span className="text-slate-400">Their take:</span>
          {d.agentTake.arv ? ` worth $${Number(d.agentTake.arv).toLocaleString()} done` : ""}
          {d.agentTake.arv && d.agentTake.rehab ? " ·" : ""}
          {d.agentTake.rehab ? ` about $${Number(d.agentTake.rehab).toLocaleString()} of work` : ""}
          {d.agentTake.note ? <span className="text-slate-500"> — “{d.agentTake.note}”</span> : null}
        </div>
      )}
      {d.propertyDetails && Object.keys(d.propertyDetails).length > 0 && (
        <div className="mt-1 text-xs text-slate-700">
          <span className="text-slate-400">Details:</span>{" "}
          {PROPERTY_DETAIL_FIELDS.filter((f) => d.propertyDetails[f.key] != null).map((f) => {
            const v = d.propertyDetails[f.key];
            return `${f.label.toLowerCase()} ${f.number ? `$${Number(v).toLocaleString()}` : f.values ? String(v).replace(/_/g, " ") : v}`;
          }).join(" · ")}
        </div>
      )}
      {d.passReason?.code && (
        <div className="mt-1 text-xs text-amber-800">
          <span className="text-slate-400">Read as:</span> {PASS_REASON_LABEL[d.passReason.code] || d.passReason.code}
          {d.passReason.note ? ` — “${d.passReason.note}”` : ""}
        </div>
      )}

      {scheduled ? (
        <div className="mt-1 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
          <Clock size={12} />
          {remaining > 0 ? <>Sending itself in <span className="tabular-nums font-semibold">{countdown(remaining)}</span></> : "Sending now…"}
          <button type="button" className={`${BTN} ml-auto`} disabled={Boolean(busy)}
            onClick={() => run("hold", () => holdReplyDraft(d.id))}>
            <Pause size={12} /> {busy === "hold" ? "Holding…" : "Hold"}
          </button>
        </div>
      ) : d.flags?.length > 0 ? (
        <div className="mt-0.5 text-xs text-amber-800">Needs you: {d.flags.join(" · ")}</div>
      ) : (
        <div className="mt-0.5 text-xs text-emerald-700">
          Would have been safe to send on its own.
          {d.autoSend && !d.autoSend.decided && d.autoSend.reason ? <span className="text-slate-500"> Didn’t, because {d.autoSend.reason}.</span> : null}
        </div>
      )}

      {/* The counter band's verdict, on every draft it could have applied to.
          A FAILED one is the row worth reading: it says how far over the
          ceiling they came and which model set it, which is the only way to
          judge whether the ceiling is in the right place. */}
      {d.exception && (
        <div className={`mt-1 rounded-md px-2 py-1 text-[11px] ${d.exception.passed ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900"}`}>
          <span className="font-medium">{d.exception.passed ? "Inside the band" : "Outside the band"}</span>
          {d.exception.passed
            ? d.exception.ceiling
              ? ` — ${money(d.exception.theirAmount)} against a ${money(d.exception.ceiling)} ceiling${d.exception.basis ? ` (${d.exception.basis})` : ""}.`
              : "."
            : d.exception.reason ? ` — ${d.exception.reason}.` : "."}
          {d.exception.checks?.length > 0 && (
            <details className="mt-0.5">
              <summary className="cursor-pointer text-[11px] opacity-70">what it checked</summary>
              <ul className="mt-1 space-y-0.5">
                {d.exception.checks.map((c) => (
                  <li key={c.name} className={c.ok ? "opacity-60" : "font-medium"}>
                    {c.ok ? "✓" : "✗"} {c.name.replace(/_/g, " ")}{c.detail ? ` — ${c.detail}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {d.profileUpdates?.learned?.length > 0 && (
        <div className="mt-1 text-[11px] text-slate-500">
          <span className="text-slate-400">Filed to their profile:</span> {d.profileUpdates.learned.join(" · ")}
        </div>
      )}
      {d.humanActive && !scheduled && (
        <div className="mt-0.5 text-[11px] text-slate-500">You replied to them {d.humanActive.minutesAgo}m ago, so this waits for you.</div>
      )}
      {(settled.length > 0 || pending.length > 0) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {settled.map((a) => (
            <span key={a.id} title={a.error || a.detail || ""}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                a.status === "failed" ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"}`}>
              {a.status === "failed" ? <AlertTriangle size={11} /> : <Check size={11} />}
              {a.status === "failed"
                ? `${a.type.replace(/_/g, " ")} failed${a.error ? `: ${a.error}` : ""}`
                : a.detail || a.type.replace(/_/g, " ")}
            </span>
          ))}
          {pending.map((a) => (
            <button key={a.id} type="button" disabled={Boolean(busy)}
              onClick={() => run(a.id, () => applyDraftAction(d.id, a.id))}
              className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700 transition-colors hover:bg-violet-100 disabled:opacity-40"
              title="Suggested by the AI — click to apply">
              <Play size={11} /> {busy === a.id ? "Applying…" : actionLabel(a)}
            </button>
          ))}
        </div>
      )}

      {d.contactId && !embedded && (
        <button type="button" onClick={() => setShowThread((v) => !v)} aria-expanded={showThread}
          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline">
          {showThread ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <MessageSquare size={12} /> {showThread ? "Hide conversation" : "Show conversation"}
        </button>
      )}
      {showThread && d.contactId && !embedded && <ThreadPeek contactId={d.contactId} />}

      <textarea
        id={textareaId}
        onKeyDown={embedded ? (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !busy && text.trim()) { e.preventDefault(); send(); } } : undefined}
        className="mt-2 w-full resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
        rows={Math.min(6, Math.max(2, Math.ceil(text.length / 90)))}
        value={text}
        onChange={(e) => { setText(e.target.value); setPreview(false); }}
        placeholder="Nothing drafted — write the reply here"
        aria-label={`Reply to ${d.contactName || "contact"}`}
      />

      {(askWhy || edited) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5" role="group" aria-label={askWhy ? "Why dismiss it" : "Why the change"}>
          <span className="text-xs text-slate-500">{askWhy ? "What was wrong with it?" : "Why the change? (optional)"}</span>
          {DRAFT_FEEDBACK.map((code) => (
            <button key={code} type="button" disabled={Boolean(busy)} aria-pressed={!askWhy && why === code}
              onClick={() => (askWhy ? dismiss(code) : setWhy((w) => (w === code ? "" : code)))}
              className={`rounded-full border px-2 py-0.5 text-xs ${!askWhy && why === code ? "border-blue-600 bg-blue-50 text-blue-800" : "border-slate-300 text-slate-600 hover:bg-slate-50"}`}>
              {DRAFT_FEEDBACK_LABEL[code]}
            </button>
          ))}
        </div>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <span className="text-xs tabular-nums text-slate-400">
          {chars} chars{d.channel !== "email" && chars > 160 ? ` · ${Math.ceil(chars / 153)} texts` : ""}{edited ? " · edited" : ""}
        </span>
        {error && <span className="text-xs text-red-700">{error}</span>}
        {preview && !error && (
          <span className="text-xs text-amber-700">
            Previewed only — {sendsEnabled ? "try again" : "set CARD_SENDS_ENABLED=true on the broker to send"}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className={BTN} disabled={Boolean(busy)} onClick={() => (askWhy ? dismiss() : setAskWhy(true))}>
            {busy === "dismiss" ? "Dismissing…" : askWhy ? "Just dismiss" : "Dismiss"}
          </button>
          <button type="button" className={BTN_PRIMARY} disabled={Boolean(busy) || !text.trim()} onClick={send}>
            <Send size={13} /> {busy === "send" ? "Sending…" : scheduled ? "Send now" : "Send"}
          </button>
        </div>
      </div>
      {!embedded && <div className="mt-1.5">
        <RowFeedback rowId={`draft:${d.id}`} rowKind={rowKind} feedback={feedback}
          item={{ contactId: d.contactId, draftId: d.id, offerId: offerId || d.outbound?.offerId || null, address: d.propertyAddress || "", detail: d.autoSend?.reason || (d.flags || [])[0] || "" }} />
      </div>}
    </li>
  );
}

export function actionLabel(a) {
  switch (a.type) {
    case "add_tags": return `Tag ${a.tags?.join(", ")}`;
    case "remove_tags": return `Untag ${a.tags?.join(", ")}`;
    case "set_field": return `Set ${a.key}`;
    case "add_to_workflow": return `Add to ${a.workflowName || "workflow"}`;
    case "link_deal_evaluating": return "Link to the deal";
    case "start_underwrite": return "Add to price list";
    case "suggest_dataroom_invite": return "Text a dataroom link";
    case "revise_offer_to_counter": return "Re-issue at their number";
    case "promote_to_deal": return "Promote to a deal";
    case "mark_investor_committed": return "Mark them the committed buyer";
    case "requote_from_agent_numbers": return "Re-run on their numbers";
    default: return ACTION_LABEL[a.type] || String(a.type || "").replace(/_/g, " ");
  }
}
