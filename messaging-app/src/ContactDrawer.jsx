// ContactDrawer.jsx — everything the app knows about one person, in a
// slide-over. Opened from any contact name (ContactLink.jsx); mounted once at
// the app root so both hosts have it.
//
// The record is the app's own (contact_profiles + contact_events); the GHL
// contact is a digest of it. So: facts carry where they came from — violet
// when the AI inferred them from a text, a call or the sweep, slate when a
// person stated them or a record produced them — and removing one here is
// the one place a fact is genuinely forgotten (the sweep can't put it back)
// and the GHL field is re-rendered without it.

import React, { useEffect, useMemo, useState } from "react";
import {
  X, ExternalLink, RefreshCw, Loader2, Plus, Send, RefreshCw as Revise, ArrowLeftRight, XCircle, Clock, CheckCircle2,
  ThumbsUp, ThumbsDown, FileSignature, Milestone, Eye, Handshake, MessageSquareQuote, Megaphone, FolderOpen, Phone,
  MessageSquare, StickyNote, Sparkles, Tag, Crosshair, Lightbulb, Eraser, Download, Circle, Trash2, Calculator, ClipboardList, Mail,
} from "lucide-react";
import { EVENT_LABEL, FACT_KEYS, factKeysFor, AI_SOURCES, SOURCE_LABEL, groupByDay } from "@shared/contact-record.js";
import { EventDayGroups, when, dayLabel } from "./EventFeed.jsx";
import { PASS_REASON_LABEL } from "@shared/conversation-ai.js";
import { summarizeFeedback } from "@shared/conversation-ai.js";
import { fmtMoney } from "@shared/offer-calc.js";
import { getContactProfile, saveContactFacts, addContactEvent, checkContactGmail, ghlContactUrl, setContactEmail, setContactDealsBy, offerEditorUrl } from "./api.js";
import { dealsByOf } from "@shared/contact-email.js";
import { BTN, BTN_PRIMARY, CurrentPill, Pill, StatusPill, StagePill } from "./ui.jsx";
import { PartyPill } from "./ConversationOutbox.jsx";
import { StandingPill } from "./CompanionDeals.jsx";
import { ROLE_LABEL } from "@shared/contact-deals.js";
import { HandReply } from "./ConversationPanel.jsx";
import { DraftComposer } from "./Composer.jsx";
import { draftsKey, loadDrafts } from "./OfferPane.jsx";
import { forget, useLoad } from "./work-data.js";
import { rowTargets } from "./work-queue.js";

export const DRAWER_REPLY_ID = "drawer-reply";

/**
 * <DrawerReplyBody contactId name data error onDone /> — the reply box at the
 * top of the record (2026-12-10 audit, UX10-F5): the drawer is the only
 * place in the app for a lot owner, a Needs Matt item with no offer, or a
 * buyer outside a deal, and it could read but not answer. The same box as the
 * work pane: the bot's one open draft when it has one (DraftComposer, through
 * the outbox's send), else a plain box that goes out as you (HandReply,
 * POST /api/contacts/:id/reply). Same sends switch, same dry-run preview.
 * It doesn't take a Hold's words (COMPOSE_EVENT): those are for the work
 * pane's person, and the drawer may show someone else (2026-12-10 review).
 *   data  GET /automations/conversation?contact_id= (their open drafts, sendsEnabled, now)
 */
export function DrawerReplyBody({ contactId, name = "", data = null, error = "", onDone }) {
  if (!data) {
    return <div className="px-3 py-2.5 text-xs text-slate-500">{error ? `Couldn't read their open draft — ${error}` : "Loading the reply box…"}</div>;
  }
  const targets = rowTargets({ contactId }, data.drafts || []);
  const sendsEnabled = Boolean(data.sendsEnabled);
  const serverOffsetMs = data.now ? Date.now() - Date.parse(data.now) : 0;
  return targets.draft
    ? <DraftComposer key={targets.draft.id} draft={targets.draft} sendsEnabled={sendsEnabled} serverOffsetMs={serverOffsetMs} onDone={onDone} textareaId={DRAWER_REPLY_ID} takesCompose={false} />
    : <HandReply key={contactId} contactId={contactId} offerId={null} name={name} sendsEnabled={sendsEnabled} onSent={onDone} textareaId={DRAWER_REPLY_ID} takesCompose={false} />;
}

function DrawerReply({ contactId, name, onSent }) {
  const dl = useLoad(draftsKey(contactId), loadDrafts(contactId), { maxAgeMs: 30000 });
  const done = () => { forget(draftsKey(contactId)); dl.reload(); onSent?.(); };
  return (
    <section className="rounded-xl border border-slate-200 bg-white" aria-label="Text them">
      <DrawerReplyBody contactId={contactId} name={name} data={dl.data} error={dl.error} onDone={done} />
    </section>
  );
}

const INPUT = "rounded-lg border border-slate-300 px-2 py-1 text-sm focus:border-blue-500 focus:outline-none";
const money = (v) => (Number(v) > 0 ? fmtMoney(Number(v)) : String(v));
const fmtFact = (key, v) => (FACT_KEYS[key]?.number ? money(v) : FACT_KEYS[key]?.values ? String(v).replace(/_/g, " ") : v);

function SourceChip({ entry }) {
  const ai = AI_SOURCES.has(entry.source);
  return (
    <span title={`${SOURCE_LABEL[entry.source] || entry.source}${entry.at ? ` · ${when(entry.at)}` : ""}${entry.ref ? ` · ${entry.ref}` : ""}`}
      className={`rounded px-1 text-[10px] font-semibold uppercase tracking-wide ${ai ? "bg-violet-100 text-violet-700" : "bg-slate-200 text-slate-600"}`}>
      {ai ? "AI" : entry.source === "operator" ? "you" : entry.source}
    </span>
  );
}

function Section({ title, children, aside }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function FactsSection({ title, keys, record, busy, onRemove, onAdd }) {
  const [key, setKey] = useState(keys[0]);
  const [value, setValue] = useState("");
  const any = keys.some((k) => (record.entries[k] || []).length);
  useEffect(() => { if (!keys.includes(key)) setKey(keys[0]); }, [keys, key]);
  return (
    <Section title={title}>
      {!any && <div className="text-xs text-slate-400">Nothing on record yet.</div>}
      <div className="space-y-1.5">
        {keys.map((k) => {
          const entries = record.entries[k] || [];
          if (!entries.length) return null;
          const show = FACT_KEYS[k].kind === "list" ? entries : entries.slice(-1);
          return (
            <div key={k} className="flex flex-wrap items-start gap-1.5 text-sm">
              <span className="w-28 shrink-0 pt-0.5 text-xs text-slate-500">{FACT_KEYS[k].label}</span>
              <span className="flex min-w-0 flex-1 flex-wrap gap-1">
                {show.map((e) => (
                  <span key={`${k}:${e.value}`} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pl-2 pr-1 text-xs text-slate-800">
                    {fmtFact(k, e.value)} <SourceChip entry={e} />
                    <button type="button" disabled={busy} title="Forget this" onClick={() => onRemove(k, e.value)} className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><X size={11} /></button>
                  </span>
                ))}
                {FACT_KEYS[k].kind === "scalar" && entries.length > 1 && (
                  <span className="text-[11px] text-slate-400" title={entries.slice(0, -1).map((e) => `${fmtFact(k, e.value)} · ${when(e.at)}`).join("\n")}>was {fmtFact(k, entries[entries.length - 2].value)}</span>
                )}
              </span>
            </div>
          );
        })}
      </div>
      <form className="mt-2 flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (value.trim()) { onAdd(key, value.trim()); setValue(""); } }}>
        <select value={key} onChange={(e) => setKey(e.target.value)} className={INPUT}>
          {keys.map((k) => <option key={k} value={k}>{FACT_KEYS[k].label}</option>)}
        </select>
        {FACT_KEYS[key]?.values
          ? <select value={value} onChange={(e) => setValue(e.target.value)} className={INPUT}><option value="">choose…</option>{FACT_KEYS[key].values.map((v) => <option key={v} value={v}>{v.replace(/_/g, " ")}</option>)}</select>
          : <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={FACT_KEYS[key]?.number ? "e.g. 450000" : "add…"} className={`${INPUT} min-w-[10rem] flex-1`} />}
        <button type="submit" disabled={busy || !value.trim()} className={BTN}><Plus size={12} /> Add</button>
      </form>
    </Section>
  );
}


/**
 * <ContactRecordBody contactId party onClose />
 * The record itself, inside the slide-over (every page's, the companion
 * window's too).
 *   onClose  the header's ✕; none, no ✕
 */
export function ContactRecordBody({ contactId, party: hint = null, onClose = null }) {
  const [rec, setRec] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [gmailNote, setGmailNote] = useState("");
  // The email being typed, or null when not editing it.
  const [emailEdit, setEmailEdit] = useState(null);

  const load = async (pull = false) => {
    setError("");
    try { setRec(await getContactProfile(contactId, { pull, party: hint || "" })); }
    catch (e) { setError(e.message); }
  };
  useEffect(() => { setRec(null); if (contactId) load(false); }, [contactId]); // eslint-disable-line react-hooks/exhaustive-deps
  const party = rec?.party || hint || null;
  const groups = useMemo(() => groupByDay(rec?.events || []), [rec]);
  const shown = showAll ? groups : groups.slice(0, 8);

  const run = async (fn) => { setBusy(true); setError(""); try { const r = await fn(); if (r?.events) setRec(r); else await load(false); } catch (e) { setError(e.message); } finally { setBusy(false); } };
  const removeFact = (key, value) => run(() => saveContactFacts(contactId, { party, remove: [{ key, value }] }));
  const addFact = (key, value) => run(() => saveContactFacts(contactId, { party, add: [{ key, value }] }));
  const checkGmail = () => run(async () => {
    setGmailNote("");
    const r = await checkContactGmail(contactId);
    setGmailNote(r.skipped ? r.skipped : r.recorded ? `${r.recorded} new email${r.recorded === 1 ? "" : "s"} added` : r.found ? "nothing new in Gmail" : "no email with them in Gmail");
  });
  const saveEmail = () => run(async () => { await setContactEmail(contactId, emailEdit.trim(), party); setEmailEdit(null); });
  const addNote = () => { const text = note.trim(); if (!text) return; setNote(""); run(() => addContactEvent(contactId, { type: "note", text, party })); };

  if (!contactId) return null;
  const p = rec?.profile;
  const buyKeys = factKeysFor("investor").filter((k) => k.startsWith("buybox") || k === "rehab_appetite");
  // deals_by has its own switch in the header (it also moves a GHL tag).
  const aboutKeys = (party === "investor" ? factKeysFor("investor") : factKeysFor("agent")).filter((k) => !buyKeys.includes(k) && k !== "deals_by");
  const dealsBy = dealsByOf({ record: { deals_by: rec?.facts?.deals_by }, tags: p?.tags || [] });
  const toggleDealsBy = () => run(() => setContactDealsBy(contactId, dealsBy === "email" ? "text" : "email"));

  return (
    <>
        <header className={`sticky top-0 z-10 flex items-start gap-3 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur`}>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-base font-bold text-slate-900">{p?.name || rec?.drafts?.[0]?.contactName || rec?.investor?.name || "Contact"}</span>
              {party && <PartyPill party={party} />}
              {(p?.tags || []).slice(0, 6).map((t) => <Pill key={t} label={t} small />)}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-slate-500">
              {p?.phone && <span>{p.phone}</span>}
              {emailEdit === null
                ? <button type="button" disabled={busy || !rec} onClick={() => setEmailEdit(p?.email || "")} className="hover:text-slate-800" title="Change the email on their GHL contact">{p?.email || "Add email"}</button>
                : (
                  <form className="inline-flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); saveEmail(); }}>
                    <input type="email" autoFocus value={emailEdit} onChange={(e) => setEmailEdit(e.target.value)} aria-label="Email" className={`${INPUT} py-0.5 text-xs`} />
                    <button type="submit" disabled={busy || !emailEdit.trim()} className="font-semibold text-blue-600 hover:text-blue-700">Save</button>
                    <button type="button" onClick={() => setEmailEdit(null)} className="hover:text-slate-800">Cancel</button>
                  </form>
                )}
              {party === "investor" && rec && (
                <label className="inline-flex items-center gap-1" title={p?.email ? "Every deal is texted and emailed to them" : "Add an email first"}>
                  <input type="checkbox" checked={dealsBy === "email"} disabled={busy || (!p?.email && dealsBy !== "email")} onChange={toggleDealsBy} /> Deals by email
                </label>
              )}
              <a href={ghlContactUrl(contactId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:text-blue-700">Open in GoHighLevel <ExternalLink size={11} /></a>
              <button type="button" disabled={busy} onClick={() => load(true)} className="inline-flex items-center gap-1 hover:text-slate-800" title="Read the GHL contact again and fill any gaps"><RefreshCw size={11} /> Pull from GHL</button>
              <button type="button" disabled={busy || !p?.email} onClick={checkGmail} className="inline-flex items-center gap-1 hover:text-slate-800 disabled:opacity-50" title={p?.email ? "Read the email with them from Gmail onto their timeline" : "No email address on this contact"}><Mail size={11} /> Check Gmail</button>
              {gmailNote && <span className="text-slate-600">{gmailNote}</span>}
            </div>
          </div>
          {onClose && <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close"><X size={18} /></button>}
        </header>

        <div className="space-y-3 p-4">
          {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
          {!rec && !error && <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={14} className="animate-spin" /> Loading their record…</div>}
          {rec && (<>
            <DrawerReply contactId={contactId} name={String(p?.name || "").split(" ")[0]} onSent={() => load(false)} />
            {party === "investor" && <FactsSection title="What they buy" keys={buyKeys} record={rec} busy={busy} onRemove={removeFact} onAdd={addFact} />}
            <FactsSection title={party === "investor" ? "About them" : "About them and where they work"} keys={aboutKeys} record={rec} busy={busy} onRemove={removeFact} onAdd={addFact} />

            {(rec.offers.length > 0 || rec.deals.length > 0 || party !== "investor") && (
              <Section title={party === "investor" ? "Deals they've been on" : "Offers and deals"}
                aside={party !== "investor" && (
                  <a href={`${offerEditorUrl(null, { view: "new" })}&contact_id=${encodeURIComponent(contactId)}`} target="_blank" rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline" title="Start another offer for them">
                    <Plus size={12} /> New offer
                  </a>
                )}>
                {rec.offers.length === 0 && rec.deals.length === 0 && <div className="text-sm text-slate-500">No offers yet.</div>}
                <ul className="space-y-1">
                  {rec.offers.map((o) => (
                    <li key={o.id} className={`flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-sm ${o.supersededBy ? "opacity-60" : ""}`}>
                      <span className="min-w-0 truncate">{o.address}</span>
                      <span className="flex shrink-0 items-center gap-2 text-xs text-slate-500">{o.cashAmount ? fmtMoney(o.cashAmount) : ""}<StatusPill offer={o} small /><CurrentPill offer={o} /></span>
                    </li>
                  ))}
                  {rec.deals.map((d) => (
                    <li key={d.offer.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-sm">
                      <span className="min-w-0 truncate">{d.offer.address}</span>
                      <span className="flex shrink-0 items-center gap-2 text-xs">
                        {(d.roles || []).filter((k) => k !== "buyer").map((k) => <span key={k} className="text-slate-500">{ROLE_LABEL[k] || k}</span>)}
                        <StandingPill standing={d.standing} />
                        {d.standing?.reason?.code && <span className="text-slate-500" title={d.standing.reason.note || ""}>{PASS_REASON_LABEL[d.standing.reason.code]}</span>}
                        <StagePill stage={d.offer.deal?.stage} small />
                      </span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            {rec.feedback.length > 0 && (
              <Section title="What they said about our deals">
                <div className="mb-1.5 flex flex-wrap gap-1">
                  {summarizeFeedback(rec.feedback).byCode.map((c) => <Pill key={c.code} small label={`${c.label}${c.count > 1 ? ` ×${c.count}` : ""}`} cls="bg-amber-50 text-amber-900" />)}
                </div>
                <ul className="space-y-0.5 text-xs text-slate-600">
                  {rec.feedback.slice(0, 8).map((f, i) => <li key={i}><span className="text-slate-400">{f.address}:</span> {f.note ? `“${f.note}”` : PASS_REASON_LABEL[f.code]}</li>)}
                </ul>
              </Section>
            )}

            <Section title="Timeline" aside={<span className="text-[11px] text-slate-400">{rec.events.length} events</span>}>
              <form className="mb-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); addNote(); }}>
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note to their record…" className={`${INPUT} flex-1`} />
                <button type="submit" disabled={busy || !note.trim()} className={BTN}><StickyNote size={12} /> Note</button>
              </form>
              {!rec.events.length && <div className="text-xs text-slate-400">Nothing yet. Fill the record from Settings, or pull from GHL above.</div>}
              <EventDayGroups groups={shown} />
              {groups.length > 8 && !showAll && <button type="button" className={`${BTN} mt-2`} onClick={() => setShowAll(true)}>Show all {groups.length} days</button>}
            </Section>

            {/* No list of drafts here (Matt, 2026-10-18: "I never use them"):
                it showed every draft ever made — sent, replaced, dismissed.
                The one still open is the reply box at the top. */}

            {rec.invites.length > 0 && (
              <Section title="Dataroom links">
                <ul className="space-y-0.5 text-xs text-slate-600">
                  {rec.invites.map((i) => (
                    <li key={i.id} className="flex items-center justify-between gap-2">
                      <span>{i.sentAt ? `sent ${when(i.sentAt)}` : "issued, not sent"}{i.status && i.status !== "active" ? ` · ${i.status}` : ""}</span>
                      <span className="text-slate-400">{i.viewCount ? `opened ${i.viewCount}× · last ${when(i.lastViewedAt)}` : "not opened"}</span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
          </>)}
        </div>
    </>
  );
}

export default function ContactDrawer({ contactId, party = null, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!contactId) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Contact record" className="flex h-full w-[600px] max-w-full flex-col overflow-y-auto bg-slate-50 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <ContactRecordBody contactId={contactId} party={party} onClose={onClose} />
      </div>
    </div>
  );
}
