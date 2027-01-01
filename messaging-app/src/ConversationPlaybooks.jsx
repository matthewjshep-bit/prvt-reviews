// ConversationPlaybooks.jsx — the editors: who the bot is, how it tells an
// agent from an investor, what it may do for each, and when it may send on
// its own. Pure editing of a config object; the tab owns loading and saving.

import React, { useEffect, useState } from "react";
import { Lock, Plus, Trash2, X } from "lucide-react";
import {
  INTENTS, INTENT_LABEL, INTENT_GLOSS, NEVER_AUTO, PARTY_LABEL, ACTION_LABEL, ACTION_TYPES, OFFER_DOC_KEYS, OFFER_DOC_LABEL,
  INTERNAL_ACTIONS, INTERNAL_ACTIONS_FOR, ASK_ONLY_ACTIONS, TOKENS, OUTBOUND_INTENTS, autoEligible,
  SETUP_QUESTIONS, SETUP_QUESTION_KEYS,
} from "@shared/conversation-ai.js";
import { isIsoDate, normalizeOffDays } from "@shared/conversation-ai.js";
import { FOLLOW_UP_KINDS, kindsFor } from "@shared/follow-up.js";
import { STANDING_LINES, STANDING_LINE_LABEL, STANDING_LINE_MAX, normalizeStandingLines } from "@shared/standing-lines.js";
import { BTN } from "./ui.jsx";
import { isVcard } from "@shared/contact-card.js";
import { contactCardUrl, sampleComposedCheckIns, getCheckInReport } from "./api.js";
import VoiceNote from "./VoiceNote.jsx";
import { appHref } from "./links.js";
import { pageWords } from "./page-words.js";

// What the pages call each kind of person. PARTY_LABEL stays "Investor": the
// bot's prompts and the broker's reasons use it.
export const WHO = { ...PARTY_LABEL, investor: "Buyer" };

export const INPUT_CLS =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none";
const LABEL_CLS = "mb-1 block text-xs font-semibold text-slate-600";
const CARD = "rounded-xl border border-slate-200 bg-white p-4";
const HINT = "mt-1 text-xs text-slate-500";

export function Section({ title, intro, children }) {
  return (
    <section className={CARD}>
      <h2 className="mb-1 text-sm font-bold">{title}</h2>
      {intro && <p className="mb-3 text-xs text-slate-500">{intro}</p>}
      {children}
    </section>
  );
}

function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className={LABEL_CLS}>{label}</span>
      {children}
      {hint && <p className={HINT}>{hint}</p>}
    </label>
  );
}

function Text({ value, onChange, placeholder, type = "text" }) {
  return <input type={type} className={INPUT_CLS} value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

function Area({ value, onChange, placeholder, rows = 3 }) {
  return <textarea className={`${INPUT_CLS} resize-y`} rows={rows} value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

function Select({ value, onChange, options }) {
  return (
    <select className={INPUT_CLS} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select>
  );
}

function Toggle({ checked, onChange, children }) {
  return (
    <label className="flex items-center gap-2 text-sm text-slate-700">
      <input type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}

// A comma list typed as text. The text is local so a trailing comma survives
// the keystroke; `version` bumps when the config is replaced from the server.
function TagList({ value = [], onChange, placeholder, version }) {
  const [text, setText] = useState(value.join(", "));
  useEffect(() => { setText((value || []).join(", ")); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input className={INPUT_CLS} value={text} placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split(",").map((t) => t.trim()).filter(Boolean));
      }} />
  );
}

/* ---------- the follow-up clock ---------- */

// Days are edited as chips rather than a text field because the thing an
// operator wants to see at a glance is the SHAPE of the ladder — three touches
// over two weeks — not a comma list they have to parse.
function DayChips({ steps = [], onChange }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const n = Math.round(Number(draft));
    if (!Number.isFinite(n) || n < 1 || n > 120 || steps.includes(n)) { setDraft(""); return; }
    onChange([...steps, n].sort((a, b) => a - b));
    setDraft("");
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {steps.map((d, i) => (
        <span key={d} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
          <span className="text-slate-500">{i + 1}.</span> day {d}
          <button type="button" aria-label={`Remove day ${d}`} className="text-slate-500 hover:text-slate-700"
            onClick={() => onChange(steps.filter((x) => x !== d))}>
            <X size={11} />
          </button>
        </span>
      ))}
      <input className="w-20 rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-xs focus:border-blue-500 focus:outline-none"
        value={draft} placeholder="+ day" inputMode="numeric"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        onBlur={add} />
    </div>
  );
}

export function FollowUpCard({ config, patch }) {
  const [party, setParty] = useState("agent");
  const pb = config.parties[party];
  const fu = pb.followUp;
  const kinds = kindsFor(party);
  const allow = pb.autoSend?.intents || [];
  const setFu = (next) => patch({ parties: { ...config.parties, [party]: { ...pb, followUp: { ...fu, ...next } } } });
  const setLadder = (kind, next) => setFu({ ladders: { ...fu.ladders, [kind]: { ...fu.ladders[kind], ...next } } });

  return (
    <Section title="Following up"
      intro="Nobody answered. These are the days it says something — counted from when we last put it in front of them, not from the last nudge. Anything they say ends the ladder.">
      <div className="mb-3 inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
        {["agent", "investor"].map((p) => (
          <button key={p} type="button" onClick={() => setParty(p)} aria-pressed={party === p}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${party === p ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
            {WHO[p]}s
          </button>
        ))}
      </div>

      <Toggle checked={fu.enabled} onChange={(v) => setFu({ enabled: v })}>
        Follow up with {WHO[party].toLowerCase()}s who go quiet
      </Toggle>

      {fu.enabled && (
        <div className="mt-3 space-y-3">
          {kinds.map((kind) => {
            const l = fu.ladders[kind];
            const sending = allow.includes(kind);
            return (
              <div key={kind} className="rounded-lg border border-slate-200 p-3">
                <div className="flex items-center justify-between gap-2">
                  <Toggle checked={l.enabled} onChange={(v) => setLadder(kind, { enabled: v })}>
                    <span className="font-medium">{FOLLOW_UP_KINDS[kind].label}</span>
                  </Toggle>
                  {/* Two switches is the guard, and the operator has to know
                      it is two: with the ladder on and the intent off, nudges
                      are drafted and never send. That is the
                      shakedown mode, and it is worth saying so here. */}
                  {l.enabled && (
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${sending ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
                      {sending ? "sends itself" : "drafts only"}
                    </span>
                  )}
                </div>
                {l.enabled && (
                  <div className="mt-2 space-y-2 pl-6">
                    {kind === "deal_followup" ? (
                      <Field label="Days after their last word"
                        hint="One follow-up, once — never a second ask or a “last check”. A buyer who never answered a deal, or only opened the package, isn't followed up about it; the pulse asks them what fits instead.">
                        <Text type="number" value={l.steps?.[0] ?? 3} onChange={(v) => setLadder(kind, { steps: [Math.max(1, Math.round(Number(v) || 3))] })} />
                      </Field>
                    ) : (
                      <DayChips steps={l.steps} onChange={(steps) => setLadder(kind, { steps })} />
                    )}
                    {!sending && (
                      <p className="text-xs text-amber-700">
                        These will wait for your Send in the offer pane or the side window for GoHighLevel. To let them go on their own, tick
                        {" "}<span className="font-medium">{INTENT_LABEL[party]?.[kind] || kind}</span> under Playbooks, in what it may send on its own.
                      </p>
                    )}
                    {kind === "offer_nudge" && (
                      <Field label="After the last day, keep asking every (days)"
                        hint="Keeps following up until they answer — the offer's expiry date doesn't stop it. 0 stops at the last day.">
                        <Text type="number" value={l.repeatEvery ?? 0} onChange={(v) => setLadder(kind, { repeatEvery: Number(v) })} />
                      </Field>
                    )}
                    {kind === "offer_nudge" && !(Number(l.repeatEvery) > 0) && (
                      <Field label="When the ladder runs out">
                        <Select value={l.onExhausted} onChange={(v) => setLadder(kind, { onExhausted: v })}
                          options={[["mark_no_response", "Mark the offer no response"], ["stop", "Just stop"]]} />
                      </Field>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Most nudges in a week" hint="Across every ladder. One person working three of your properties still hears from you twice.">
              <Text type="number" value={fu.maxPerContactPerWeek} onChange={(v) => setFu({ maxPerContactPerWeek: Number(v) })} />
            </Field>
            <Field label="Hours between nudges" hint="Two overdue rungs never land the same day.">
              <Text type="number" value={fu.minHoursBetween} onChange={(v) => setFu({ minHoursBetween: Number(v) })} />
            </Field>
          </div>
          <Toggle checked={fu.stopOnAnyInbound} onChange={(v) => setFu({ stopOnAnyInbound: v })}>
            Anything they say ends the ladder
          </Toggle>
        </div>
      )}
    </Section>
  );
}

/* ---------- the counter band ---------- */

export function CounterBandCard({ config, patch, example = null }) {
  const pb = config.parties.agent;
  const band = pb.counterBand;
  const set = (next) => patch({ parties: { ...config.parties, agent: { ...pb, counterBand: { ...band, ...next } } } });
  const hold = pb.counterHold || { enabled: false, checkIns: 2 };
  const setHold = (next) => patch({ parties: { ...config.parties, agent: { ...pb, counterHold: { ...hold, ...next } } } });
  return (
    <Section title="Counters"
      intro="The bot never goes above the number we sent (since Woodcrest, 2026-10-02). Hold, then pass: a counter above our number gets our number back once, held, and the house is passed if they don't move.">
      <Toggle checked={Boolean(hold.enabled)} onChange={(v) => setHold({ enabled: v })}>
        Hold our number on a counter, check in, then pass
      </Toggle>
      {hold.enabled && (
        <div className="mt-2 mb-3 space-y-2">
          <ul className="space-y-1 text-xs text-slate-500">
            <li>· A counter above ours, or “come closer to where they are”, gets our number once — the lowest we've put to them, never more.</li>
            <li>· Then a light check-in on the normal spacing. After the check-ins below with no movement, the house is marked We passed.</li>
            <li>· A counter with no number that asks nothing of us (“I'll ask what they'd take”) is answered like any status reply.</li>
          </ul>
          <Field label="Check-ins before passing" hint="Texts after the hold, at least the follow-up spacing apart. A reply that doesn't move counts as one.">
            <Text type="number" value={hold.checkIns} onChange={(v) => setHold({ checkIns: Number(v) })} />
          </Field>
        </div>
      )}
      <Toggle checked={band.enabled} onChange={(v) => set({ enabled: v })}>
        Show the ceiling on every counter
      </Toggle>

      {band.enabled && (
        <div className="mt-3 space-y-3">
          {/* The worked example is the whole card. An operator should not have
              to trust a description of the ceiling — they should see it, in
              dollars, on a house they recognise. */}
          {example?.computable ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <div className="font-medium text-slate-800">{example.address}</div>
              <div className="mt-1 text-slate-600">
                We offered <span className="font-semibold">{example.oursText}</span>. At a $10k assignment our models top out
                at <span className="font-semibold text-emerald-700">{example.ceilingText}</span> ({example.basis}).
              </div>
              <div className="mt-1 text-slate-600">A counter up to {example.ceilingText} is inside it — still yours to answer.</div>
            </div>
          ) : (
            <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
              {example?.reason ? `Your most recent offer has no band: ${example.reason}.` : "Send an offer and this will show you the ceiling on it."}
            </p>
          )}

          <ul className="space-y-1 text-xs text-slate-500">
            <li>· The number has to appear in their own message — not just be something the model read into it.</li>
            <li>· It never re-issues the paper or texts a number above the one we sent. Going up is always you.</li>
          </ul>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Most per day" hint="Counted from what actually went out, so a restart never resets it.">
              <Text type="number" value={band.dailyCap} onChange={(v) => set({ dailyCap: Number(v) })} />
            </Field>
            <Field label="Never above" hint="An optional hard cap in dollars. 0 leaves the calculated ceiling alone.">
              <Text type="number" value={band.maxAmount} onChange={(v) => set({ maxAmount: Number(v) })} />
            </Field>
          </div>

          <Toggle checked={band.acceptance} onChange={(v) => set({ acceptance: v })}>
            Also confirm when they say the seller accepted our number
          </Toggle>
          {band.acceptance && (
            <p className={HINT}>
              It replies about next steps only — no date, no document, no price — and puts the deal on your desk with one
              button. It never mints the deal itself.
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

/* ---------- re-quoting ---------- */

// The investor's side of the same idea: a buyer who pushes back with a number
// of their own. The rails are the card: a floor, a second rail off asking,
// once per deal, a daily cap.
export function InvestorBandCard({ config, patch }) {
  const pb = config.parties.investor;
  const band = pb.priceBand || { enabled: false, dailyCap: 1, minFee: 10000, maxDropPct: 5 };
  const set = (next) => patch({ parties: { ...config.parties, investor: { ...pb, priceBand: { ...band, ...next } } } });
  return (
    <Section title="Buyers who push back on price"
      intro="A price pushback is normally yours to answer. This lets the bot say yes to a buyer's own number, inside the rails below, and then hand off to you.">
      <Toggle checked={band.enabled} onChange={(v) => set({ enabled: v })}>
        Let it come down for a buyer, inside the band
      </Toggle>
      {band.enabled && (
        <div className="mt-3 space-y-3">
          <ul className="space-y-1 text-xs text-slate-500">
            <li>· The number has to be theirs, typed in their own message. It never offers a number they did not say.</li>
            <li>· Never under your contract price plus the minimum fee below.</li>
            <li>· Never further off the asking price than the limit below, whatever the fee. That second rail is there in case the contract price on the deal is wrong.</li>
            <li>· One concession per deal, ever, to anyone. A second pushback waits for you.</li>
            <li>· It says yes in words and writes the price on that buyer. Marking them committed is still one click, by you, and the dataroom keeps showing the asking price.</li>
          </ul>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Minimum fee" hint="Dollars. It will never agree a price under contract plus this. Cannot go under 5,000.">
              <Text type="number" value={band.minFee} onChange={(v) => set({ minFee: Number(v) })} />
            </Field>
            <Field label="Most off asking" hint="Percent, 1 to 15.">
              <Text type="number" value={band.maxDropPct} onChange={(v) => set({ maxDropPct: Number(v) })} />
            </Field>
            <Field label="Most per day" hint="Counted from what actually went out.">
              <Text type="number" value={band.dailyCap} onChange={(v) => set({ dailyCap: Number(v) })} />
            </Field>
          </div>
        </div>
      )}
    </Section>
  );
}

export function RequoteCard({ config, patch }) {
  const pb = config.parties.agent;
  const rq = pb.requote;
  const set = (next) => patch({ parties: { ...config.parties, agent: { ...pb, requote: { ...rq, ...next } } } });
  return (
    <Section title="When they say it's too low"
      intro="Instead of paying more, re-run your own numbers on the ARV and rehab they just gave you, and float what comes out. It concedes nothing — if their figures are real the offer moves, and if they are wishful it barely does.">
      <Toggle checked={rq.enabled} onChange={(v) => set({ enabled: v })}>
        Re-quote on their numbers
      </Toggle>
      {rq.enabled && (
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Re-quotes per offer" hint="A second one is a ratchet.">
              <Text type="number" value={rq.maxPerOffer} onChange={(v) => set({ maxPerOffer: Number(v) })} />
            </Field>
            <Field label="Most they can raise the ARV" hint="Percent above yours.">
              <Text type="number" value={rq.maxArvLiftPct} onChange={(v) => set({ maxArvLiftPct: Number(v) })} />
            </Field>
            <Field label="Most they can cut the rehab" hint="Percent below yours.">
              <Text type="number" value={rq.maxRepairCutPct} onChange={(v) => set({ maxRepairCutPct: Number(v) })} />
            </Field>
          </div>
          <p className={HINT}>
            Their numbers are read from what they actually told you about the property, never from prose and never from the
            price they asked for. The result can't land above the counter ceiling either — so it can't talk itself past the
            point where it would have agreed with them outright.
          </p>
        </div>
      )}
    </Section>
  );
}

/* ---------- persona ---------- */

export function PersonaCard({ config, patch }) {
  const p = config.persona;
  const set = (k) => (v) => patch({ persona: { ...p, [k]: v } });
  return (
    <Section title="Who the bot is"
      intro="It answers in the first person as this person. The other side is talking to a human and is never told otherwise.">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" hint="How it signs and who it is. Defaults to the signer on your letterhead.">
          <Text value={p.name} onChange={set("name")} placeholder="Matt" />
        </Field>
        <Field label="Role, in a phrase" hint="What it tells people it does, if asked.">
          <Text value={p.role} onChange={set("role")} placeholder="a local cash buyer who closes fast and sells deals to a small list of investors" />
        </Field>
      </div>
      <div className="mt-3">
        <Field label="Voice" hint="Describe it the way you'd brief a new assistant. Plain words beat adjectives: 'texts like a busy person who is easy to work with'.">
          <Area value={p.voice} onChange={set("voice")} rows={3}
            placeholder="Short, plain, warm. Sounds like a busy investor who respects the agent's time. Never salesy. Says 'we' about the company and 'I' about myself." />
        </Field>
      </div>
      <div className="mt-3">
        <Field label="If they ask whether it's a bot" hint="The bot never answers this itself: a text asking whether it's a bot or AI waits for you in their reply box (the offer pane or the side window for GoHighLevel), and no automatic check-in goes to them for 30 days. Anything saved here is for you to send by hand.">
          <Text value={p.ifAskedIfBot} onChange={set("ifAskedIfBot")} placeholder="Your own answer, sent by you" />
        </Field>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <Field label="Length">
          <Select value={p.length} onChange={set("length")} options={[["short", "Short (1–3 sentences)"], ["medium", "Medium (2–5)"], ["long", "As long as it needs"]]} />
        </Field>
        <Field label="Sign-off" hint="Blank means none — most texts don't have one.">
          <Text value={p.signOff} onChange={set("signOff")} placeholder="— Matt" />
        </Field>
        <div className="flex items-end pb-2">
          <Toggle checked={p.useFirstName} onChange={set("useFirstName")}>Use their first name (once at most)</Toggle>
        </div>
      </div>
      <div className="mt-3">
        <Field label="Personality" hint="Light lets a short, dry line into a reply now and then. More lets a dry or warm touch into any easy reply. Either way: never about a price or an offer, never two in a row. Automatic texts keep their own tone.">
          <Select value={p.personality || "off"} onChange={set("personality")} options={[["off", "Off (plain)"], ["light", "Light (a dry line now and then)"], ["more", "More (a touch in any easy reply)"]]} />
        </Field>
      </div>
    </Section>
  );
}

/* ---------- rules + examples ---------- */

export function RulesEditor({ config, patch }) {
  const rules = config.rules || [];
  const update = (i, v) => patch({ rules: rules.map((r, j) => (j === i ? v : r)) });
  return (
    <Section title="House rules — never"
      intro="Lines it may not cross, whoever is texting. One per row. These sit above everything else in the prompt.">
      <div className="space-y-2">
        {rules.map((r, i) => (
          <div key={i} className="space-y-1">
            <div className="flex items-center gap-2">
              <input className={INPUT_CLS} value={r} onChange={(e) => update(i, e.target.value)} placeholder="Never say who the end buyer is." />
              <button type="button" className={BTN} aria-label="Remove rule" onClick={() => patch({ rules: rules.filter((_, j) => j !== i) })}><Trash2 size={13} /></button>
            </div>
            <VoiceNote text={r} saved />
          </div>
        ))}
        <button type="button" className={BTN} onClick={() => patch({ rules: [...rules, ""] })}><Plus size={13} /> Add a rule</button>
      </div>
    </Section>
  );
}

export function ExamplesEditor({ config, patch }) {
  const ex = config.examples || [];
  const update = (i, k, v) => patch({ examples: ex.map((e, j) => (j === i ? { ...e, [k]: v } : e)) });
  return (
    <Section title="Examples of our voice"
      intro="A few real exchanges teach tone better than any description. The model matches the tone, not the facts — numbers still come only from the records.">
      <div className="space-y-3">
        {ex.map((e, i) => (
          <div key={e.id || i} className="rounded-lg border border-slate-200 p-3">
            <div className="mb-2 flex items-center gap-2">
              <select className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={e.party} onChange={(ev) => update(i, "party", ev.target.value)}>
                <option value="any">Either party</option>
                <option value="agent">Agents</option>
                <option value="investor">Buyers</option>
              </select>
              <button type="button" className={`${BTN} ml-auto`} aria-label="Remove example" onClick={() => patch({ examples: ex.filter((_, j) => j !== i) })}><Trash2 size={13} /></button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="They said"><Area rows={2} value={e.theySaid} onChange={(v) => update(i, "theySaid", v)} placeholder="you guys still buying?" /></Field>
              <Field label="We'd say"><Area rows={2} value={e.weSay} onChange={(v) => update(i, "weSay", v)} placeholder="Always. Send me the address and I'll have a number back today." /></Field>
            </div>
            <VoiceNote text={e.weSay} kind="reply" className="mt-1" />
          </div>
        ))}
        <button type="button" className={BTN} onClick={() => patch({ examples: [...ex, { id: `ex-${Date.now().toString(36)}`, party: "any", theySaid: "", weSay: "" }] })}>
          <Plus size={13} /> Add an example
        </button>
      </div>
    </Section>
  );
}

// What we always write when the listing agent drafts the offer. The bot
// gives these the moment they ask, in the same message, instead of "let me
// confirm with my partner" (Kimberly Pettie, 1510 Maple Lane, 2026-09-18).
export function WriteUpTermsEditor({ config, patch }) {
  const w = config.writeUp || {};
  const set = (k) => (v) => patch({ writeUp: { ...w, [k]: v } });
  return (
    <Section title="Write-up terms"
      intro="What the bot tells a listing agent who asks how to write it up. Earnest, the inspection range, how we pay and the target close it may say on its own; picking a window, a closing date and commission still wait for you.">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Earnest money ($)" hint="Said as text, e.g. 1k."><Text type="number" value={w.earnestMoney} onChange={(v) => set("earnestMoney")(Number(v))} /></Field>
        <Field label="Earnest due" hint='"after inspection" reads as "preferably due after the inspection period".'><Text value={w.earnestDue} onChange={set("earnestDue")} placeholder="after inspection" /></Field>
        <Field label="Inspection window, shortest (days)"><Text type="number" value={w.inspectionDaysMin} onChange={(v) => set("inspectionDaysMin")(Number(v))} /></Field>
        <Field label="Inspection window, longest (days)"><Text type="number" value={w.inspectionDays} onChange={(v) => set("inspectionDays")(Number(v))} /></Field>
        <Field label="How we pay" hint='Said as "funded with …". Never "cash, no lender".'><Text value={w.funding} onChange={set("funding")} placeholder="a hard money loan" /></Field>
        <Field label="Close, soonest (days from mutual acceptance)" hint="Inspection included."><Text type="number" value={w.closeDaysMin} onChange={(v) => set("closeDaysMin")(Number(v))} /></Field>
        <Field label="Close, latest (days from mutual acceptance)" hint="Inspection included."><Text type="number" value={w.closeDays} onChange={(v) => set("closeDays")(Number(v))} /></Field>
        <Field label="Buyer on the contract"><Text value={w.buyer} onChange={set("buyer")} placeholder="Matthew Shepherd and/or assigns" /></Field>
      </div>
    </Section>
  );
}

// What you answered from Today when the bot didn't know (the answer box).
// Facts, where the examples above are tone: the bot is told to answer these
// itself rather than say it will check with a partner.
export function AnswersEditor({ config, patch }) {
  const list = config.answers || [];
  const update = (i, k, v) => patch({ answers: list.map((a, j) => (j === i ? { ...a, [k]: v } : a)) });
  return (
    <Section title="Answers you've given"
      intro="Questions the bot couldn't answer, with the answer you gave. It answers these itself now. Add the ones you already know are coming: inspection window, earnest money, closing timeline, referrals. A dollar amount here still waits for you each time it is said.">
      <div className="space-y-3">
        {list.map((a, i) => (
          <div key={a.id || i} className="rounded-lg border border-slate-200 p-3">
            <div className="mb-2 flex items-center gap-2">
              <select className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={a.party} onChange={(ev) => update(i, "party", ev.target.value)}>
                <option value="any">Either party</option>
                <option value="agent">Agents</option>
                <option value="investor">Buyers</option>
              </select>
              <button type="button" className={`${BTN} ml-auto`} aria-label="Remove answer" onClick={() => patch({ answers: list.filter((_, j) => j !== i) })}><Trash2 size={13} /></button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="They ask"><Area rows={2} value={a.question} onChange={(v) => update(i, "question", v)} placeholder="What's your inspection window?" /></Field>
              <Field label="The answer"><Area rows={2} value={a.answer} onChange={(v) => update(i, "answer", v)} placeholder="Ten days, and we can shorten it for a clean house." /></Field>
            </div>
          </div>
        ))}
        <button type="button" className={BTN} onClick={() => patch({ answers: [...list, { id: `ans-${Date.now().toString(36)}`, party: "agent", question: "", answer: "", at: new Date().toISOString() }] })}>
          <Plus size={13} /> Add an answer
        </button>
      </div>
    </Section>
  );
}

/* ---------- routing ---------- */

export function RoutingCard({ config, patch, version }) {
  const r = config.routing;
  const set = (k) => (v) => patch({ routing: { ...r, [k]: v } });
  return (
    <Section title="Who is an agent, who is a buyer"
      intro="An inbound text is sorted by the contact's GoHighLevel tags. Comma-separated; * matches anything, so agent-* covers agent-hot, agent-warm and agent-cold.">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Listing-agent tags">
          <TagList value={r.agentTags} onChange={set("agentTags")} placeholder="agent, agent-*" version={version} />
        </Field>
        <Field label="Buyer tags">
          <TagList value={r.investorTags} onChange={set("investorTags")} placeholder="investor, investor-*, on-deal" version={version} />
        </Field>
        <Field label="Hands-off tags" hint="A contact carrying one is yours: no draft, no send, nothing. Tag them in GoHighLevel when you take a thread over.">
          <TagList value={r.botOffTags} onChange={set("botOffTags")} placeholder="stop bot, bot-off" version={version} />
        </Field>
        <Field label="People you're already working" hint="The bot stands down for the agent or seller on a property under contract, and for the one buyer marked committed. Buyers who are evaluating stay its job — working them toward a walkthrough is the point.">
          <Select value={r.holdOnLiveDeal} onChange={set("holdOnLiveDeal")} options={[
            ["working", "Hands off the agent or seller, and the committed buyer"],
            ["acquisition", "Only the agent or seller — keep talking to every buyer"],
            ["off", "Keep replying to everyone"],
          ]} />
        </Field>
        <Field label="If a contact carries both" hint="A buyer who is also an agent gets the playbook you pick here.">
          <Select value={r.priority} onChange={set("priority")} options={[["agent", "Treat as a listing agent"], ["investor", "Treat as a buyer"]]} />
        </Field>
        <Field label="If a contact carries neither" hint="Hold leaves a note and writes no draft. Classify reads the message the way your old master bot did, then answers from that playbook; when the words don't settle it, it drafts the generic reply below. Generic skips the read.">
          <Select value={r.unknown} onChange={set("unknown")} options={[["classify", "Work it out from the message"], ["hold", "Hold — a person answers"], ["generic", "Draft a generic reply"]]} />
        </Field>
      </div>
      {r.unknown === "classify" && (
        <div className="mt-3">
          <Toggle checked={r.tagOnClassify} onChange={set("tagOnClassify")}>
            When the message settles it, tag the contact ({(r.agentTags || []).find((t) => !t.includes("*")) || "agent"} / {(r.investorTags || []).find((t) => !t.includes("*")) || "investor"}) so the tags decide next time
          </Toggle>
        </div>
      )}
      {(r.unknown === "generic" || r.unknown === "classify") && (
        <div className="mt-3">
          <Field label={r.unknown === "classify" ? "When the message doesn't settle it, reply with" : "Instructions for an unknown contact"}
            hint="One natural question a rep would ask. Never a number, never a department. This reply never auto-sends.">
            <Area value={r.genericInstructions} onChange={set("genericInstructions")} rows={2} placeholder="Ask one natural question that tells you which side they're on. Commit to nothing." />
          </Field>
        </div>
      )}
    </Section>
  );
}

/* ---------- auto-send timing ---------- */

/**
 * readOffDays(text) → { days, dropped }
 *
 * The days-off box: one date per line, 2026-11-26 or 11/26/2026. `days` is
 * what gets saved (real dates, once each, in order); `dropped` is every line
 * that isn't a date, shown under the box so a typo doesn't vanish quietly.
 */
export function readOffDays(text = "") {
  const days = [];
  const dropped = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(line);
    const iso = us ? `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}` : line;
    if (isIsoDate(iso)) days.push(iso);
    else dropped.push(line);
  }
  return { days: normalizeOffDays(days), dropped };
}

// The text is local so a half-typed date survives the keystroke; `version`
// bumps when the config is replaced from the server.
function OffDaysBox({ value = [], onChange, version }) {
  const [text, setText] = useState((value || []).join("\n"));
  useEffect(() => { setText((value || []).join("\n")); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const { dropped } = readOffDays(text);
  return (
    <>
      <textarea className={`${INPUT_CLS} resize-y`} rows={4} value={text} placeholder={"2026-11-26\n2026-12-25"}
        onChange={(e) => { setText(e.target.value); onChange(readOffDays(e.target.value).days); }} />
      {dropped.length > 0 && (
        <p className="mt-1 text-xs text-amber-700">Not a date, so it won't be saved: {dropped.join(", ")}</p>
      )}
    </>
  );
}

export function AutoSendCard({ config, patch, version }) {
  const a = config.autoSend;
  const set = (k) => (v) => patch({ autoSend: { ...a, [k]: v } });
  const setQh = (k) => (v) => patch({ autoSend: { ...a, quietHours: { ...a.quietHours, [k]: v } } });
  const toggleChannel = (c) => (on) => set("channels")(on ? [...new Set([...a.channels, c])] : a.channels.filter((x) => x !== c));
  return (
    <Section title="When it sends on its own"
      intro="A reply that lands two seconds after the text reads as a bot. Approved replies wait a few human minutes — your window to Hold them in their reply box — and only inside the hours a person would be at their phone.">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Delay, at least (seconds)"><Text type="number" value={a.delayMinSec} onChange={(v) => set("delayMinSec")(Number(v))} /></Field>
        <Field label="Delay, at most (seconds)"><Text type="number" value={a.delayMaxSec} onChange={(v) => set("delayMaxSec")(Number(v))} /></Field>
        <Field label="Sends from"><Text type="time" value={a.quietHours.start} onChange={setQh("start")} /></Field>
        <Field label="Until"><Text type="time" value={a.quietHours.end} onChange={setQh("end")} /></Field>
        <Field label="Automatic texts stop at" hint="First texts, check-ins, follow-ups, deal texts and written offers go out before this. Replies to their texts keep the whole window.">
          <Text type="time" value={a.machineUntil || "17:00"} onChange={set("machineUntil")} />
        </Field>
        <Field label="Time zone" hint="An IANA name. Outside the window a reply waits for the next opening.">
          <Text value={a.quietHours.timeZone} onChange={setQh("timeZone")} placeholder="America/Los_Angeles" />
        </Field>
        <Field label="Quick replies (seconds, min–max)" hint="Questions, check-ins, small talk, 'send me details' — a person answers these fast.">
          <div className="flex gap-2">
            <Text type="number" value={a.quick?.minSec ?? 45} onChange={(v) => set("quick")({ ...(a.quick || {}), minSec: Number(v) })} />
            <Text type="number" value={a.quick?.maxSec ?? 180} onChange={(v) => set("quick")({ ...(a.quick || {}), maxSec: Number(v) })} />
          </div>
        </Field>
        <Field label="Slow replies (seconds, min–max)" hint="A new deal, a counter, a pass, 'we want to buy' — the things a person sits with before answering. Never faster than the reply takes to type, whatever the band.">
          <div className="flex gap-2">
            <Text type="number" value={a.slow?.minSec ?? 600} onChange={(v) => set("slow")({ ...(a.slow || {}), minSec: Number(v) })} />
            <Text type="number" value={a.slow?.maxSec ?? 2400} onChange={(v) => set("slow")({ ...(a.slow || {}), maxSec: Number(v) })} />
          </div>
        </Field>
        <Field label="Weekends" hint="Automatic texts (follow-ups, first texts, deal texts) wait for Monday unless you allow it — or for Sunday, on Sunday to Friday.">
          <Select value={a.weekends || "replies_only"} onChange={set("weekends")}
            options={[["replies_only", "answer what comes in, start nothing"], ["sun_to_fri", "Sunday like a weekday, Saturday answers only"], ["all", "like a weekday"], ["none", "send nothing until Monday"]]} />
        </Field>
        <Field label="Days off (no automatic texts; replies still go)" hint="One date per line, like 2026-11-26, Pacific time. No automatic text goes out that day (first texts, check-ins, nudges, pass notes, deal texts); it waits for the next working morning, and the check-ins don't run. Replies to their texts and a buyer's showing texts still go. Saved with the page.">
          <OffDaysBox value={a.offDays || []} onChange={set("offDays")} version={version} />
        </Field>
        <Field label="Spread automatic texts over (hours)" hint="Follow-ups, first texts and deal texts land somewhere in the first N hours of the day, not all at the opening bell.">
          <Text type="number" value={a.nudgeSpreadHours ?? 8} onChange={(v) => set("nudgeSpreadHours")(Number(v))} />
        </Field>
        <Field label="Automatic texts a day (0 = no limit)" hint="At most this many automatic texts leave in one working day: first texts, check-ins, nudges, pass notes, deal texts. What today has no room for moves to the following working days, this many a day, spread over the hours above. Replies to their texts never count or wait.">
          <input id="daily-limit" type="number" min="0" className={INPUT_CLS} value={a.machineDailyMax ?? 0} onChange={(e) => set("machineDailyMax")(Number(e.target.value))} />
        </Field>
        <Field label="Wait for follow-up texts (seconds)" hint="Three texts in a row get one reply to all three. 0 drafts at once.">
          <Text type="number" value={a.debounceSec} onChange={(v) => set("debounceSec")(Number(v))} />
        </Field>
        <Field label="Send when the bot is" hint="Every draft still goes through the money check and the list of replies that never send themselves.">
          <Select value={a.minConfidence} onChange={set("minConfidence")} options={[["medium", "fairly sure"], ["high", "certain"]]} />
        </Field>
        <Field label="If the bot says a person is needed" hint="It usually means an action beside the reply — 'someone has to send the package' — not the reply itself. The note stays on the row either way.">
          <Select value={a.holdOnNeedsHuman ? "hold" : "send"} onChange={(v) => set("holdOnNeedsHuman")(v === "hold")} options={[["send", "send the reply anyway; show the note"], ["hold", "hold the reply for a person"]]} />
        </Field>
        <Field label="Agent replies the bot couldn't place" hint="An agent's text that fits nothing on the list — pitching their own buyer, a side question. With every check clean (no number, no link, the bot sure enough, nothing for a person), the reply goes at once like any other. Otherwise it waits for the daytime pass or for you. Buyers' never do.">
          <Select value={a.otherNow ? "now" : "wait"} onChange={(v) => set("otherNow")(v === "now")} options={[["wait", "hold for the daytime pass or a person"], ["now", "send right away when every check passes"]]} />
        </Field>
        <Field label="A reply the wording check caught" hint="The check that a reply reads like a machine: a stock opener, 'happy to', a sentence we already sent. It is rewritten once either way. Two things always wait for you: a blank nobody filled in, and the same text we already sent, word for word. Every money check still holds it.">
          <Select value={config.release?.wording ? "send" : "hold"} onChange={(v) => patch({ release: { ...(config.release || {}), wording: v === "send" } })} options={[["hold", "hold for a person if the rewrite is caught too"], ["send", "rewrite once, then send"]]} />
        </Field>
        <Field label="The bot's own no to a house" hint="A reply that turns down land, a lot, a teardown or a multi-unit, or brushes off a house they handed us ('keep me in mind'). Held, you decide and the house stays open. Sent, the agent hears no from the bot and the house files as passed.">
          <Select value={config.release?.turnDowns ? "send" : "hold"} onChange={(v) => patch({ release: { ...(config.release || {}), turnDowns: v === "send" } })} options={[["hold", "hold for a person"], ["send", "send it"]]} />
        </Field>
        <Field label="Stand down after you reply (minutes)" hint="If you replied to them this recently, the bot writes nothing at all. The thread is yours. Never less than 30: once you've jumped in, the bot stays out for at least half an hour.">
          <Text type="number" value={a.humanActiveMin} onChange={(v) => set("humanActiveMin")(Number(v))} />
        </Field>
        <Field label="Tell me instead of drafting" hint="These never send themselves. Ticked, you get the fact — 'the agent wants to walk 12 Elm' — and no draft to read and bin.">
          <div className="flex flex-wrap gap-3 pt-1">
            {["wants_walkthrough", "wants_call", "scheduling"].map((intent) => (
              <label key={intent} className="flex items-center gap-1 text-sm">
                <input type="checkbox" checked={(config.notifyOnly || []).includes(intent)}
                  onChange={(e) => patch({ notifyOnly: e.target.checked
                    ? [...(config.notifyOnly || []), intent]
                    : (config.notifyOnly || []).filter((x) => x !== intent) })} />
                {intent.replace(/_/g, " ")}
              </label>
            ))}
          </div>
        </Field>
        <div className="flex flex-col justify-end gap-1 pb-1">
          <Toggle checked={a.channels.includes("sms")} onChange={toggleChannel("sms")}>Texts may send themselves</Toggle>
          <Toggle checked={a.channels.includes("email")} onChange={toggleChannel("email")}>Emails may send themselves</Toggle>
        </div>
      </div>
    </Section>
  );
}

/* ---------- Matt's standing answers ---------- */

// conversationAi.standingLines (shared/standing-lines.js). Six questions that are always his:
// each gets one answer in his words, sent once a person in place of the bot's draft, and then
// he is told. Every line is off until he ticks it; one with no words can't be ticked.
export function StandingAnswersCard({ config, patch }) {
  const lines = normalizeStandingLines(config.standingLines);
  // The box keeps what he typed, spaces and all; the save trims it.
  const typed = (key) => (typeof config.standingLines?.[key]?.text === "string" ? config.standingLines[key].text : lines[key].text);
  const set = (key, part) => patch({ standingLines: { ...lines, ...(config.standingLines || {}), [key]: { enabled: lines[key].enabled, text: typed(key), ...part } } });
  return (
    <Section title="Your standing answers"
      intro="Six things the bot never answers for you. Write your answer once and tick it: when that question is the only thing holding a reply to an agent, your words go in place of the bot's draft, once a person, and Slack tells you. Anything more they ask after that waits for you. It never goes to a homeowner, on a counter, with a second question in the same text, or when your words name a number that isn't ours.">
      <div className="space-y-3">
        {STANDING_LINES.map((key) => {
          const text = typed(key);
          const blank = !text.trim();
          return (
            <div key={key} className="rounded-lg border border-slate-200 px-3 py-2">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                <input type="checkbox" checked={lines[key].enabled && !blank} disabled={blank} onChange={(e) => set(key, { enabled: e.target.checked })} />
                {STANDING_LINE_LABEL[key]}
              </label>
              <textarea className={`${INPUT_CLS} mt-2 resize-y`} rows={2} maxLength={STANDING_LINE_MAX} value={text} aria-label={`Your answer: ${STANDING_LINE_LABEL[key]}`}
                placeholder="Your answer, in your words" onChange={(e) => set(key, { text: e.target.value, ...(e.target.value.trim() ? {} : { enabled: false }) })} />
              {blank && <p className={HINT}>No answer written, so this one stays yours.</p>}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/* ---------- texting rules, opt-outs, photos ---------- */

export function StyleCard({ config, patch }) {
  const st = config.style;
  const set = (k) => (v) => patch({ style: { ...st, [k]: v } });
  return (
    <Section title="Texting rules"
      intro="Carrier spam filters key on dollar signs and links; an em dash is what a bot sounds like. The first two hold a draft that breaks them, the third is scrubbed from the draft. Emails are exempt.">
      <div className="grid gap-2 sm:grid-cols-2">
        <Toggle checked={st.noDollarSigns} onChange={set("noDollarSigns")}>No dollar signs in texts — write 525k, not $525,000</Toggle>
        <Toggle checked={st.noLinks} onChange={set("noLinks")}>No links in texts</Toggle>
        <Toggle checked={st.noEmDashes} onChange={set("noEmDashes")}>No em dashes</Toggle>
        <Field label="Longest text it may send (characters)" hint="A draft over this holds. The voice above sets the target; this is the ceiling.">
          <Text type="number" value={st.maxSmsChars} onChange={(v) => set("maxSmsChars")(Number(v))} />
        </Field>
      </div>
      <VoiceCheckFields config={config} patch={patch} />
      <CheckInComposerFields config={config} patch={patch} />
      <div className="mt-3 grid gap-2 sm:grid-cols-2 border-t border-slate-100 pt-3">
        <Toggle checked={config.notes.onDraft} onChange={(v) => patch({ notes: { ...config.notes, onDraft: v } })}>Leave a GoHighLevel note on every draft</Toggle>
        <Toggle checked={config.notes.onAutoSend} onChange={(v) => patch({ notes: { ...config.notes, onAutoSend: v } })}>Leave a GoHighLevel note when it sends itself</Toggle>
      </div>
    </Section>
  );
}

// The one voice check (shared/voice.js, 2026-11-09): every text and email
// the machine starts, at draft, at queue and as it leaves by itself. A
// machine text with a tell (a dash, "just checking in", a repeat of our
// last text) gets one rewrite, then waits for you. Your own saved wording
// and your Send are never held. `pools` puts the Oct 17 check-ins back.
function VoiceCheckFields({ config, patch }) {
  const ci = config.checkIns || { lint: true, pools: "v2" };
  const set = (k) => (v) => patch({ checkIns: { ...ci, [k]: v } });
  return (
    <div className="mt-3 grid gap-2 border-t border-slate-100 pt-3 sm:grid-cols-2">
      <div className="flex items-end pb-2">
        <Toggle checked={ci.lint} onChange={set("lint")}>Hold an automatic text that sounds automated</Toggle>
      </div>
      <Field label="Fixed check-ins, follow-ups and emails" hint="The Nov 9 rewrite, or the Oct 17 texts back in one switch.">
        <Select value={ci.pools} onChange={set("pools")} options={[["v2", "Rewritten (Nov 9)"], ["v1", "The Oct 17 texts"]]} />
      </Field>
    </div>
  );
}

// Check-ins that name one real thing (shared/check-in.js, 2026-11-09): their
// own words about their market or plans, a detail they shared, a question
// they asked, a call's topic, a lead they said is coming. Never a house from
// before. Off until you set it: Shadow writes the model's check-in beside
// the fixed one and sends only the fixed one; On lets it send for the share
// below (by contact, so each agent stays in one arm), the rest the control.
const COMPOSER_LABEL = { off: "Off", shadow: "Shadow (write beside, send the fixed one)", on: "On" };
export function CheckInComposerFields({ config, patch }) {
  const ci = { composer: "off", composerShare: 100, skipEmpty: true, skipDays: 14, personal: true, buyerFallback: false, ...(config.checkIns || {}) };
  const set = (k) => (v) => patch({ checkIns: { ...(config.checkIns || {}), ...ci, [k]: v } });
  const [samples, setSamples] = useState({ loading: false, list: null, error: "" });
  const [report, setReport] = useState({ loading: false, data: null, error: "" });
  const loadSamples = async () => {
    setSamples({ loading: true, list: null, error: "" });
    try { const r = await sampleComposedCheckIns(3); setSamples({ loading: false, list: r.previews || [], error: "" }); }
    catch (e) { setSamples({ loading: false, list: null, error: String(e?.message || e) }); }
  };
  const loadReport = async () => {
    setReport({ loading: true, data: null, error: "" });
    try { setReport({ loading: false, data: await getCheckInReport(30), error: "" }); }
    catch (e) { setReport({ loading: false, data: null, error: String(e?.message || e) }); }
  };
  return (
    <div className="mt-3 border-t border-slate-100 pt-3">
      <h3 className="mb-1 text-xs font-bold text-slate-600">Check-ins: one real thing</h3>
      <p className={HINT}>
        A check-in written around one thing they gave us: their words about their market, a detail they shared, a question they asked, a call, a lead they said was coming. Never a past house, street or address. With nothing real to say, it waits.
      </p>
      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <Field label="Composer" hint="Shadow for a week first: nothing extra is sent.">
          <Select value={ci.composer} onChange={set("composer")} options={Object.entries(COMPOSER_LABEL)} />
        </Field>
        <Field label="Share written by the model (%)" hint="With On: the rest get the fixed text, so the two can be compared.">
          <Text type="number" value={ci.composerShare} onChange={(v) => set("composerShare")(Number(v))} />
        </Field>
        <Field label="Wait when there's nothing to say (days)" hint="7 to 60. With On only.">
          <Text type="number" value={ci.skipDays} onChange={(v) => set("skipDays")(Number(v))} />
        </Field>
        <div className="flex items-end pb-2"><Toggle checked={ci.skipEmpty} onChange={set("skipEmpty")}>Wait instead of a general check-in</Toggle></div>
        <div className="flex items-end pb-2"><Toggle checked={ci.buyerFallback} onChange={set("buyerFallback")}>Buyers with nothing new still get the standard check-in</Toggle></div>
        <div className="flex items-end pb-2"><Toggle checked={ci.personal} onChange={set("personal")}>A detail they shared may be the one thing</Toggle></div>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={BTN} onClick={loadSamples} disabled={samples.loading}>
          {samples.loading ? "Writing samples…" : "Read 3 side by side"}
        </button>
        <button type="button" className={BTN} onClick={loadReport} disabled={report.loading}>
          {report.loading ? "Reading…" : "What they did (30 days)"}
        </button>
      </div>
      {samples.error && <p className="mt-2 text-xs text-red-600">{samples.error}</p>}
      {samples.list && (
        <div className="mt-2 grid gap-2">
          {samples.list.length === 0 && <p className={HINT}>Nobody is due a check-in right now.</p>}
          {samples.list.map((p) => (
            <div key={p.contactId} className="grid gap-2 rounded-lg border border-slate-200 p-2 text-sm sm:grid-cols-2">
              <div>
                <div className={LABEL_CLS}>Today's text</div>
                <p>{p.skipped ? <span className="text-slate-500">{pageWords(p.skipped)}</span> : p.reply}</p>
              </div>
              <div>
                <div className={LABEL_CLS}>The composer's{p.composed?.hook ? ` (${p.composed.hook.replace(/_/g, " ")})` : ""}</div>
                <p>{p.composed ? (p.composed.reply || <span className="text-slate-500">{pageWords(p.composed.skipped) || "nothing"}</span>) : <span className="text-slate-500">not one it writes</span>}</p>
                {p.composed?.held && <p className="mt-1 text-xs text-amber-700">Would wait: {pageWords((p.composed.flags || []).slice(0, 2).join("; "))}</p>}
              </div>
            </div>
          ))}
        </div>
      )}
      {report.error && <p className="mt-2 text-xs text-red-600">{report.error}</p>}
      {report.data?.agentResults && <section className="mt-4 overflow-x-auto">
        <h4 className="font-semibold text-slate-900">Agent texts and deal activity</h4>
        <p className={HINT}>Each column counts check-ins followed by that activity within seven days. Only complete weeks count. Fresh counts texts followed by a street address absent from the previous seven days of property mentions across contacts. It can include older leads.</p>
        {report.data.truncated && <p className="text-xs text-amber-800">Partial history. The report reached the event limit.</p>}
        <table className="mt-2 w-full text-xs tabular-nums">
          <thead><tr className="text-left text-slate-500"><th>Topic</th><th>Sent</th><th>Reply</th><th>Address</th><th>Fresh</th><th>Offer</th><th>Opt-out</th></tr></thead>
          <tbody>{Object.entries(report.data.agentResults).sort((a,b)=>b[1].sent-a[1].sent).map(([key,r])=>
            <tr className="border-t border-slate-100" key={key}><td className="py-2 capitalize">{key==="their_words"?"Agent’s own words":key.replace(/_/g," ")}</td>
              <td>{r.sent}</td><td>{r.replies}</td><td>{r.properties}</td><td>{r.fresh ?? "—"}</td><td>{r.offers}</td><td>{r.stops}</td></tr>)}</tbody>
        </table>
        <h4 className="mt-4 font-semibold">All check-ins, including buyers and recent sends</h4>
      </section>}
      {report.data && (
        <table className="mt-2 w-full text-xs">
          <thead><tr className="text-left text-slate-500"><th>Arm</th><th>Sent</th><th>Replied</th><th>Reply %</th><th>Opt-outs</th></tr></thead>
          <tbody>
            {Object.entries(report.data.arms || {}).map(([arm, v]) => (
              <tr key={arm}><td>{arm === "none" ? "before the composer" : arm}</td><td>{v.sent}</td><td>{v.replied}</td><td>{v.replyRate}</td><td>{v.stops}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function ProfileCard({ config, patch }) {
  const pr = config.profile;
  const set = (k) => (v) => patch({ profile: { ...pr, [k]: v } });
  return (
    <Section title="Memory"
      intro="It reads the texts and the recent call transcripts, files what is new about the person into their CRM fields (personal details, areas, the properties they've sent, a buyer's buy box) through the same merge rules the nightly sweep uses, and leans on it in the reply — once, lightly, the way a colleague who remembers would.">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex items-end pb-2"><Toggle checked={pr.enabled} onChange={set("enabled")}>Build their profile as we talk</Toggle></div>
        <Field label="Call transcripts to read" hint="The most recent recorded calls, when GoHighLevel has transcribed them.">
          <Text type="number" value={pr.callTranscripts} onChange={(v) => set("callTranscripts")(Number(v))} />
        </Field>
        <div className="flex items-end pb-2"><Toggle checked={pr.writeSummary} onChange={set("writeSummary")}>Keep "last conversation" current</Toggle></div>
      </div>
    </Section>
  );
}

// The nightly coach (shared/coach.js). It proposes; Today is where you answer.
export function CoachSettingsCard({ config, patch }) {
  const c = config.coach || { enabled: false, hour: 20 };
  const set = (k) => (v) => patch({ coach: { ...c, [k]: v } });
  return (
    <Section title="Nightly coach"
      intro="Each evening it reads the drafts you edited, dismissed or answered yourself, and suggests what the bot should learn: a voice example in your words, a house rule, a line of standing instruction, or a bug to file. Suggestions wait on Automation → On & off. Nothing changes until you press Apply, and it never touches amounts, fees, what the bot may commit to, or what sends itself.">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex items-end pb-2"><Toggle checked={c.enabled} onChange={set("enabled")}>Run it every night</Toggle></div>
        <Field label="Hour (Pacific)" hint="After the 7pm audit. One model call a night, none on a quiet day.">
          <Text type="number" value={c.hour} onChange={(v) => set("hour")(Number(v))} />
        </Field>
      </div>
    </Section>
  );
}

// What you corrected, shown to the bot next time (shared/reviewed-lessons.js).
// Off by default; no model call of its own.
export function LearnFromReviewsCard({ config, patch }) {
  const l = config.learnFromReviews || { enabled: false };
  return (
    <Section title="Learn from your corrections"
      intro="When someone writes the same kind of text as one you've already corrected, the bot sees up to three of those corrections before it drafts: how you rewrote its reply, or the note you left on one. Agents, buyers, luxury homeowners and lot builders are kept apart. Anything naming a price, a fee, a house or a contact is left out, and every reply still goes through the same checks. Texts you type in GoHighLevel aren't used here; the nightly coach reads those and suggests.">
      <Toggle checked={l.enabled === true} onChange={(v) => patch({ learnFromReviews: { enabled: v } })}>Show the bot my corrections on similar texts</Toggle>
    </Section>
  );
}

// Matt's Gmail, read onto each contact's timeline (ghl-broker/gmail-sync.js).
export function GmailCard({ config, patch }) {
  const g = config.gmail || { enabled: false, lookbackDays: 60 };
  const set = (k) => (v) => patch({ gmail: { ...g, [k]: v } });
  return (
    <Section title="Gmail"
      intro="Before the bot drafts a reply, it searches the Gmail inbox for email from or to that person and puts it on their timeline, so it knows what already went by email (the Form 21, the disclosures) and doesn't ask for it again. Only that person's email is searched, never the rest of the inbox. The Check Gmail button in a contact's drawer does the same by hand. It only reads: it never sends, labels or deletes. Gmail has to be connected on the server first.">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex items-end pb-2"><Toggle checked={g.enabled} onChange={set("enabled")}>Check their email before a draft</Toggle></div>
        <Field label="Days of email to look at" hint="1 to 365.">
          <Text type="number" value={g.lookbackDays} onChange={(v) => set("lookbackDays")(Number(v))} />
        </Field>
      </div>
    </Section>
  );
}

// The delivery check (ghl-broker/delivery-watch.js, 2026-11-09). Reads GHL,
// sends nothing.
export function DeliveryWatchCard({ config, patch }) {
  const w = config.deliveryWatch || { enabled: false };
  return (
    <Section title="Delivery check"
      intro="Every two hours it asks GoHighLevel whether the texts the app sent in the last day arrived. An answer to someone's text that the carrier blocked goes on the Needs you list and Slack #machine for a call or an email; it is never resent by itself. A number that came back dead or a landline (or unreachable twice) gets no more automatic texts; email and answers to their own texts still go. A buyer's dead number is tagged phone-dead in GoHighLevel.">
      <Toggle checked={w.enabled} onChange={(v) => patch({ deliveryWatch: { ...w, enabled: v } })}>Check that our texts arrived</Toggle>
    </Section>
  );
}

// Held replies to Needs Matt (shared/needs-matt.js heldReplyReason,
// flaggedSentRows; the 2026-12-10 audit). Off by default; sends nothing.
export function HeldToNeedsMattCard({ config, patch }) {
  const h = config.heldToNeedsMatt || { enabled: false, sentFlagged: false, stranded: false };
  return (
    <Section title="Held replies on the Needs you list"
      intro="A reply to an agent's text that the bot held for a person (the bot asked for one, or a check said it's your call) and still sits after 4 working hours puts their card on Offers → Needs you (the Needs Matt stage in GoHighLevel), as long as their text is under two weeks old. The card says why it was held, never what they wrote. It leaves once you text, email or talk to them, send or dismiss the reply, or they text again. Unanswered, it drops off the list when their text turns two weeks old; the reply stays in their reply box. Replies held only for their wording, counters, calls they asked for and buyers stay where they are. It never sends or holds anything.">
      <Toggle checked={h.enabled === true} onChange={(v) => patch({ heldToNeedsMatt: { ...h, enabled: v } })}>Put held replies to agents on the Needs you list</Toggle>
      {h.enabled === true && (
        <div className="mt-2 pl-6">
          <Toggle checked={h.sentFlagged === true} onChange={(v) => patch({ heldToNeedsMatt: { ...h, sentFlagged: v } })}>Also put replies the bot sent but flagged for you on the list</Toggle>
          <p className="mt-1 text-xs text-slate-500">A reply that went out while the bot asked for a person, in the last week, until you text, email or talk to them or they text again. Nobody has counted these yet and it could be dozens of agents at once.</p>
          <div className="mt-2">
            <Toggle checked={h.stranded === true} onChange={(v) => patch({ heldToNeedsMatt: { ...h, stranded: v } })}>Also put asks nobody is told about on the list</Toggle>
          </div>
          <p className="mt-1 text-xs text-slate-500">They asked for our offer in writing and there was none to send, they answered a text you typed yourself, or they asked a question or told us about a fixer and the bot's answer is held only for its wording. Also an agent who countered, called, and got no call back. Same wait and same two-week limit. These never start the pass clock.</p>
        </div>
      )}
    </Section>
  );
}

// The lane breaker (ghl-broker/lane-breaker.js, 2026-11-23). On by default:
// it only ever stops sends. A stopped lane shows on Automation. The second
// switch (selfResume, 2026-12-31, off unless saved) lets a lane that stopped
// on STOPs start again by itself after three days.
export function LaneBreakerCard({ config, patch }) {
  const b = config.laneBreaker || { enabled: true };
  return (
    <Section title="Stop texts that get blocked"
      intro="Every 15 minutes it reads how each kind of automatic text went: lot owner texts, agent first texts and nudges, agent and buyer check-ins, deal texts, gatekeeper texts. It counts only texts sent since it started watching. If 4 of the first 20 of a kind today come back blocked by the carrier (30007) or get a STOP, or 10% of the last 50 are blocked, or 8% of the last 50 sent at least 3 hours ago get a STOP within 3 days, that kind stops. Its queued texts go back to drafts, you get one Slack line, and it stays stopped until you clear it on Automation. Let it send again puts texts held in the last 4 days back on their clock, and Keep them as drafts leaves them for you. It never sends anything by itself. Answers to people's own texts are never held. Switched off, a kind it already stopped still shows on Automation for you to clear.">
      <Toggle checked={b.enabled !== false} onChange={(v) => patch({ laneBreaker: { ...b, enabled: v } })}>Stop a kind of text that gets blocked or STOPped</Toggle>
      {b.enabled !== false && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <Toggle checked={b.selfResume === true} onChange={(v) => patch({ laneBreaker: { ...b, selfResume: v } })}>Start again by itself after three days</Toggle>
          <p className="mt-1 text-xs text-slate-500">Only for texts to agents and investors that stopped because of STOPs. After three days its held texts go back on their clock and it is counted afresh; you get one Slack line in the machine channel and no @. It still waits for you when the carrier blocked the texts, when it is a homeowner or gatekeeper text, or when it stops again within two weeks of being let back on. Off, every stopped kind waits for your click.</p>
        </div>
      )}
    </Section>
  );
}

// The boot pass (conversationAi.nightlyAudit.bootPass, ghl-broker/
// conversation-audit.js maybeRunBootPass, 2026-11-09). It rides on the
// nightly audit's settings, so the rest of nightlyAudit is kept as it is.
export function BootPassCard({ config, patch }) {
  const a = config.nightlyAudit || {};
  return (
    <Section title="After a restart"
      intro="About five minutes after the server starts, a text from the last hour that a restart left with no reply goes back through the normal reply, with every check and limit in force. At most 30 a day. Off, a reply lost to a restart waits for the daytime pass or the 7pm audit.">
      <Toggle checked={a.bootPass === true} onChange={(v) => patch({ nightlyAudit: { ...a, bootPass: v } })}>After a restart, answer texts from the last hour that got no reply</Toggle>
    </Section>
  );
}

// What happened next (conversationAi.outcomes, ghl-broker/reply-outcomes.js,
// 2026-12-10). Reads only; the numbers show in History below.
export function ReplyOutcomesCard({ config, patch }) {
  const o = config.outcomes || { enabled: false };
  return (
    <Section title="What happened next"
      intro="Once a night at 5am it reads what came of each text the bot sent in the last four weeks, each given 72 hours: a useful answer (a house, a number, a call, the answer to the question), a no, an agent chasing us for an update, a STOP, you texting them yourself first, or nothing. History, below, shows it for each kind of reply, with a line for the last four weeks. It keeps 90 days. It reads the outbox and the timeline only: it sends nothing, costs nothing, and changes no switch.">
      <Toggle checked={o.enabled === true} onChange={(v) => patch({ outcomes: { ...o, enabled: v } })}>Read what came of each text the bot sent</Toggle>
    </Section>
  );
}

export function OptOutCard({ config, patch, version, workflows }) {
  const o = config.optOut;
  const set = (k) => (v) => patch({ optOut: { ...o, [k]: v } });
  return (
    <Section title="Opt-outs"
      intro="A text that starts with one of these words, or contains one of these phrases, gets silence — no goodbye, no confirmation — plus the tags below. Any reply counting down to that contact is cancelled. The model can also read an opt-out the words didn't catch ('lose my number', plain anger); it ends the same way.">
      <Toggle checked={o.enabled} onChange={set("enabled")}>Handle opt-outs before anything else</Toggle>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="Words and phrases" hint="Comma-separated. A single word must start the message; a phrase may appear anywhere.">
          <TagList value={o.keywords} onChange={set("keywords")} version={version} placeholder="stop, unsubscribe, wrong number" />
        </Field>
        <Field label="Tags to add" hint="Point a GoHighLevel workflow at one of these to set DND.">
          <TagList value={o.tags} onChange={set("tags")} version={version} placeholder="stop bot, dnc" />
        </Field>
        <Field label="Tags to remove">
          <TagList value={o.removeTags} onChange={set("removeTags")} version={version} placeholder="tier-1, tier-2" />
        </Field>
        <Field label="Workflow to add them to" hint="Optional.">
          {workflows?.list?.length ? (
            <Select value={o.workflowId} onChange={set("workflowId")} options={[["", "None"], ...workflows.list.map((w) => [w.id, w.name])]} />
          ) : (
            <Text value={o.workflowId} onChange={set("workflowId")} placeholder="workflow id (optional)" />
          )}
        </Field>
      </div>
    </Section>
  );
}

export function MediaCard({ config, patch }) {
  return (
    <Section title="Photos and attachments"
      intro="A message that is only a photo gets this line back and nothing else. The reply never describes what's in a picture.">
      <Toggle checked={Boolean(config.media.readAddresses)} onChange={(v) => patch({ media: { ...config.media, readAddresses: v } })}>
        Read the address off flyers and screenshots they send
      </Toggle>
      <p className="mb-3 mt-1 text-xs text-slate-500">
        Texts and emails. Pictures and PDFs they send are read for the printed street address only, a few cents a message.
        An address found counts as if they had typed it, so each house becomes a draft for that contact.
      </p>
      <Field label="Reply to a bare photo">
        <Text value={config.media.reply} onChange={(v) => patch({ media: { ...config.media, reply: v } })} placeholder="Thanks for the pics." />
      </Field>
      <VoiceNote text={config.media.reply} kind="reply" className="mt-1" />
    </Section>
  );
}

// Matt's contact card (shared/contact-card.js): its own text, right after a
// reply to someone who asked who we are, or to an agent whose house didn't
// work. Never on a cold first text.
export function ContactCardCard({ config, patch }) {
  const c = config.contactCard;
  const set = (k) => (v) => patch({ contactCard: { ...c, [k]: v } });
  const [err, setErr] = useState("");
  const load = async (file) => {
    setErr("");
    if (!file) return;
    const text = await file.text();
    if (!isVcard(text)) { setErr("That file isn't a contact card (.vcf)."); return; }
    patch({ contactCard: { ...c, vcard: text.trim(), fileName: c.fileName === "contact.vcf" ? file.name : c.fileName } });
  };
  const link = contactCardUrl(c.token);
  return (
    <Section title="Contact card"
      intro="Your .vcf goes in its own text right behind the bot's reply, so they can save you in one tap. Two moments only: they asked who you are or how to reach you, or an agent's house didn't work (they said no, or we passed), once per agent, with the save-me line. Never on a first cold text.">
      <Toggle checked={c.enabled} onChange={set("enabled")}>Send my contact card when it makes sense</Toggle>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="The card" hint={c.vcard ? "A card is loaded. Choose another file to replace it." : "Export it from your phone (Contacts → Share Contact) and choose the .vcf here."}>
          <input type="file" accept=".vcf,text/vcard,text/x-vcard" className="block text-sm" onChange={(e) => load(e.target.files?.[0])} />
          {err && <p className="mt-1 text-xs text-rose-600">{err}</p>}
        </Field>
        <Field label="File name on their phone">
          <Text value={c.fileName} onChange={set("fileName")} placeholder="Matt Shepherd.vcf" />
        </Field>
        <Field label="Text with the card when they ask">
          <Text value={c.askText} onChange={set("askText")} />
        </Field>
        <Field label="Text with the card when a house didn't work">
          <Text value={c.passText} onChange={set("passText")} />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-4">
        <Toggle checked={c.onAsk} onChange={set("onAsk")}>When they ask who we are or how to reach us</Toggle>
        <Toggle checked={c.onPass} onChange={set("onPass")}>When an agent's house didn't work</Toggle>
      </div>
      {c.vcard && (
        <p className={HINT}>
          {link ? <>Served at <a className="text-blue-600 underline" href={link} target="_blank" rel="noreferrer">{link}</a>.</> : "Save to get the card's link."}
        </p>
      )}
    </Section>
  );
}

/* ---------- per-party playbooks ---------- */

// `pricingOn` is autoPricingOn(settings): with automatic pricing off a person
// prices every house, and the words say who does what.
export function PartyPlaybooks({ config, patch, workflows, pricingOn = false }) {
  const [party, setParty] = useState("agent");
  const pb = config.parties[party];
  const setPb = (next) => patch({ parties: { ...config.parties, [party]: { ...pb, ...next } } });
  // Matches the boxes actually drawn below, outbound intents included, so
  // "tick everything allowed" and the count never disagree with the list.
  const eligible = autoEligible(party);
  const timers = config.driver?.timers || {};
  const floatWhen = pricingOn ? "When the app prices a house, or some hours after you price one"
    : timers.enabled ? `About ${timers.floatAfterHours ?? 4} hours after you price a house, or a day after for an offer you started yourself`
      : "Once a house has a price";
  return (
    <Section title="Playbooks"
      intro="What it knows to do for each kind of contact. An agent is answered about your offers; a buyer about your deals and their buy box.">
      <div className="mb-3 inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
        {["agent", "investor"].map((p) => (
          <button key={p} type="button" onClick={() => setParty(p)} aria-pressed={party === p}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${party === p ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
            {WHO[p]}s
          </button>
        ))}
      </div>

      <div className="space-y-3">
        <Field label="Standing instructions" hint="Your rules for this party, in plain English. Add a line each time a draft gets something wrong.">
          <Area rows={4} value={pb.instructions} onChange={(v) => setPb({ instructions: v })}
            placeholder={party === "agent"
              ? "We buy as-is with a hard money loan, 10–14 day inspection, close in roughly 10–21 days. If they ask for proof of funds, say we'll send it with the contract. Never discuss our assignment fee or who the end buyer is."
              : "We assign contracts; the buyer price is the price. Deals go out with a dataroom link, never photos by text. If they want to walk it, say we'll set a time today."} />
        </Field>
        <VoiceNote text={pb.instructions} saved />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="It may, on its own" hint="Things it can say yes to without asking you.">
            <Area rows={2} value={pb.mayCommit} onChange={(v) => setPb({ mayCommit: v })}
              placeholder={party === "agent" ? "Confirm an offer is still open. Say we close in roughly 10–21 days." : "Say a deal is still available. Offer to send the buyer page link."} />
          </Field>
          <Field label="It may not, ever" hint="On top of the built-in rule that it never commits to a number, a time or a document.">
            <Area rows={2} value={pb.mayNotCommit} onChange={(v) => setPb({ mayNotCommit: v })}
              placeholder={party === "agent" ? "Name the end buyer. Waive earnest money." : "Quote our fee. Promise a deal to one buyer."} />
          </Field>
        </div>

        {party === "agent" && (
          <div className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-2">
            <div>
              <Toggle checked={pb.outreach?.enabled} onChange={(v) => setPb({ outreach: { enabled: v } })}>
                <span className="font-semibold">First text to new agents</span>
              </Toggle>
              <p className={HINT}>When a new agent is added on Agent texts, by you or by the daily sweep, draft the first text from their listing: saw it, we buy as-is for cash, got anything that needs work? Replaces the GoHighLevel workflow template. Tick "first text about their listing" below to let it go by itself.</p>
            </div>
            <div>
              <Toggle checked={pb.realmCheck?.enabled} onChange={(v) => setPb({ realmCheck: { ...(pb.realmCheck || {}), enabled: v } })}>
                <span className="font-semibold">Text our number before the written offer</span>
              </Toggle>
              <p className={HINT}>{floatWhen}, draft a text that gives our number as a soft one and asks if it's in the realm, before the formal offer goes. Not if you have texted or talked to them since. It waits in their reply box like any reply; tick "floated our number" on the auto-send list to let it go by itself.</p>
              {pb.realmCheck?.enabled && (() => {
                const rc = pb.realmCheck || {};
                const setRc = (next) => setPb({ realmCheck: { ...rc, ...next } });
                const sq = rc.setupQuestion || { enabled: false, ask: SETUP_QUESTION_KEYS };
                const asks = new Set(sq.ask || []);
                return (
                  <div className="mt-2 grid gap-1.5 border-l-2 border-slate-200 pl-3" data-testid="realm-check-float">
                    <Toggle checked={rc.leadWhenConfident !== false} onChange={(v) => setRc({ leadWhenConfident: v })}>
                      Lead with our number when the price is a confident one
                    </Toggle>
                    <Toggle checked={rc.withMath} onChange={(v) => setRc({ withMath: v })}>
                      Say how we got there first
                    </Toggle>
                    <p className={HINT}>"We base it on 69% of the 500k it's worth fixed up, less 50k of rehab work; the rest is 38k to buy and resell, 26k of lender holding costs, and our profit and risk margin." Never a figure on profit &amp; risk, never the fee. Not when they've given us their own read, or when the offer is far under our formula. A float with the math may run to 340 characters.</p>
                    <Toggle checked={rc.range?.enabled} onChange={(v) => setRc({ range: { ...(rc.range || { pct: 5 }), enabled: v } })}>
                      Float a range topped by our number
                    </Toggle>
                    {rc.range?.enabled && (
                      <label className="flex items-center gap-2 text-xs text-slate-500">
                        Bottom of the range
                        <span className="w-16"><Text type="number" value={rc.range?.pct ?? 5} onChange={(v) => setRc({ range: { ...(rc.range || {}), pct: Number(v) } })} /></span>
                        % under our number
                      </label>
                    )}
                    <p className={HINT}>"The 280s to 295" instead of "295ish". The top is always our number and the letter only ever goes at the top; the bottom is never said on its own. A number they name inside the range waits for you.</p>
                    <Toggle checked={sq.enabled} onChange={(v) => setRc({ setupQuestion: { ...sq, enabled: v } })}>
                      End with one setup question
                    </Toggle>
                    {sq.enabled && SETUP_QUESTION_KEYS.map((k) => (
                      <label key={k} className="ml-5 flex items-center gap-2 text-xs text-slate-600">
                        <input type="checkbox" checked={asks.has(k)} onChange={(e) => {
                          const next = SETUP_QUESTION_KEYS.filter((x) => (x === k ? e.target.checked : asks.has(x)));
                          setRc({ setupQuestion: { ...sq, ask: next } });
                        }} />
                        {SETUP_QUESTIONS[k]}
                      </label>
                    ))}
                    {party === "agent" && (
                      <>
                        <Toggle checked={rc.highStakes?.enabled} onChange={(v) => setRc({ highStakes: { ...(rc.highStakes || { overAmount: 500000 }), enabled: v } })}>
                          High-stakes houses: a range until we have their read and eyes on it
                        </Toggle>
                        {rc.highStakes?.enabled && (
                          <label className="flex items-center gap-2 text-xs text-slate-500">
                            Over $
                            <span className="w-28"><Text type="number" value={rc.highStakes?.overAmount ?? 500000} onChange={(v) => setRc({ highStakes: { ...(rc.highStakes || {}), overAmount: Number(v) } })} /></span>
                            , off-market, or a house the agent brought us
                          </label>
                        )}
                        <p className={HINT}>Floats a range topped by our number and asks for their read (then for photos or a walkthrough video), and no written offer sends itself, until we have their read and 8+ photos, a video, or someone has been. Your Approve on the offer, or a number you send or pin yourself, lifts it.</p>
                      </>
                    )}
                  </div>
                );
              })()}
            </div>
            {party === "agent" && (
              <div>
                <Toggle checked={pb.listedFirst?.enabled} onChange={(v) => setPb({ listedFirst: { ...(pb.listedFirst || { minPctOfTheirs: 75 }), enabled: v } })}>
                  <span className="font-semibold">Listed houses: the seller's number first</span>
                </Toggle>
                {pb.listedFirst?.enabled && (
                  <label className="mt-1 flex items-center gap-2 text-xs text-slate-500">
                    No number when ours is under
                    <span className="w-16"><Text type="number" value={pb.listedFirst?.minPctOfTheirs ?? 75} onChange={(v) => setPb({ listedFirst: { ...(pb.listedFirst || {}), minPctOfTheirs: Number(v) } })} /></span>
                    % of theirs
                  </label>
                )}
                <p className={HINT}>On a listed house the first text floats our read and asks what the seller is hoping to get. When ours is far under their number (or the list price), no number goes: a polite "doesn't fit, send me other fixers", and the offer stays in Offers → Not sent yet so you can price it by hand. Never marked passed.</p>
              </div>
            )}
            {party === "agent" && (
              <div>
                <Toggle checked={pb.qualifyFirst?.enabled} onChange={(v) => setPb({ qualifyFirst: { enabled: v } })}>
                  <span className="font-semibold">Ask about the first-text house before pricing it</span>
                </Toggle>
                <p className={HINT}>The house our first text names is an icebreaker. "It's a project" or "cosmetic fixer" about it gets one short question (big repairs or a refresh, and why the seller's selling) {pricingOn ? "instead of a price" : "instead of going on your price list"}. A vague answer gets a polite pass and an ask for anything distressed, on market or off. Specific trouble (foundation, hoarder, estate, two big repairs) {pricingOn ? "is priced right away" : "goes on your price list right away"}, and so does any house they bring up themselves.</p>
              </div>
            )}
            {party === "agent" && (
              <div>
                <Toggle checked={pb.passNote?.enabled} onChange={(v) => setPb({ passNote: { enabled: v } })}>
                  <span className="font-semibold">Tell them when you pass on a house they sent</span>
                </Toggle>
                <p className={HINT}>Mark a draft "We passed: &lt;reason&gt;" and the bot thanks them, says we're passing and why, and asks for rougher ones. It sends 10 minutes after your last mark, so several of their houses go in one text, and a text of your own in those minutes stops it. Automatic-text hours apply: marked after 5pm, it goes at 8am. Sends by itself; it needs no box ticked below.</p>
              </div>
            )}
            <div>
              <Toggle checked={pb.takeCheck?.enabled} onChange={(v) => setPb({ takeCheck: { enabled: v } })}>
                <span className="font-semibold">Float our read first</span>
              </Toggle>
              <p className={HINT}>When a house has a price and the agent hasn't given their own ARV and rehab yet, draft "just did a quick underwrite, I'm thinking $850K ARV and $200K+ of rehab, what do you think?" — their read before our price. Our number follows once they answer. Tick "floated our read" on the auto-send list to let it go by itself.</p>
            </div>
            <div>
              <Toggle checked={pb.sendOffer?.onClearUnderwrite} onChange={(v) => setPb({ sendOffer: { ...(pb.sendOffer || {}), onClearUnderwrite: v } })}>
                <span className="font-semibold">Send the written offer right away</span>
              </Toggle>
              <p className={HINT}>{pricingOn ? <>When the app prices a house and every check passes, or you press "Let the bot send it" on one you priced</> : <>When you price a house from your price list and press "Let the bot send it"</>}: it goes during working hours, to agents who have replied. If the bot is set to text our number first, the number still goes first{pricingOn ? ", unless the direct option below is on" : ""}.</p>
              {/* Only a house the app priced itself can go this way
                  (ghl-broker/direct-letter.js). A saved choice is kept and said. */}
              {party === "agent" && pb.sendOffer?.onClearUnderwrite && !pricingOn && pb.sendOffer.directGradeAFrom && (
                <p className={HINT} data-testid="direct-letters-wait">
                  "Send new Grade A offers immediately" is on{pb.sendOffer.directGradeBFrom ? ", Grade B too" : ""}, but it only works on houses the app prices by itself, and automatic pricing is off.
                  While it is set, the bot texts our number on a house you priced instead of sending the written offer. <a className="font-semibold text-blue-700 hover:underline" href={`${appHref("/", "settings")}&section=auto-pricing`}>Automatic pricing</a>
                </p>
              )}
              {party === "agent" && pb.sendOffer?.onClearUnderwrite && pricingOn && <>
                <Toggle checked={Boolean(pb.sendOffer.directGradeAFrom)}
                  onChange={(v) => setPb({ sendOffer: { ...pb.sendOffer, directGradeBFrom: null, directGradeAFrom: v ? new Date().toISOString() : null } })}>
                  <span className="font-semibold">Send new hot or workable Grade A offers immediately</span>
                </Toggle>
                <p className={HINT}>Email the nonbinding PDF and page, and text the letter image. Use the offer engine’s pricing, capped at the seller’s price and 90% of list. Require 3–4 similar renovated sales within one mile and one year, and check the buyer’s margin before sending.</p>
                {pb.sendOffer.directGradeAFrom && <>
                  <Toggle checked={Boolean(pb.sendOffer.directGradeBFrom)}
                    onChange={(v) => setPb({ sendOffer: { ...pb.sendOffer, directGradeBFrom: v ? new Date().toISOString() : null } })}>
                    <span className="font-semibold">Include qualified Grade B offers</span>
                  </Toggle>
                  <p className={HINT}>New hot or workable houses only. Require at least three nearby renovated sales within a year, exclude new construction and open 10% lower. Other B deals start with a conversation.</p>
                </>}
              </>}
            </div>
            {party === "agent" && (
              <div>
                <Toggle checked={pb.sendOffer?.afterFloat?.enabled}
                  onChange={(v) => setPb({ sendOffer: { ...(pb.sendOffer || {}), afterFloat: { ...(pb.sendOffer?.afterFloat || {}), enabled: v } } })}>
                  <span className="font-semibold">Send the written offer after a quiet float</span>
                </Toggle>
                <p className={HINT}>When we've floated our number by text and the agent hasn't answered for {pb.sendOffer?.afterFloat?.silenceHours || 24} working hours (weekends don't count), the letter goes by text and email "so you have it on file". Once per offer, only a number we'd put in writing {pricingOn ? "(a price the app was sure of, or one you approved)" : "(one you priced or approved)"}, never to someone who answered, unsubscribed or that you stopped the bot on. At most {pb.sendOffer?.afterFloat?.dailyCap || 20} a day.</p>
              </div>
            )}
            {party === "agent" && (
              <div>
                <Toggle checked={pb.sendOffer?.afterFloat?.withFloat}
                  onChange={(v) => setPb({ sendOffer: { ...(pb.sendOffer || {}), afterFloat: { ...(pb.sendOffer?.afterFloat || {}), withFloat: v } } })}>
                  <span className="font-semibold">Send the written offer with the float — don't wait</span>
                </Toggle>
                <p className={HINT}>The letter follows our number within about 15 minutes instead of a working day later, so the agent has it in front of them. Same rules otherwise: once per offer, only a number we'd put in writing, inside the auto-send hours, the daily limit above. If they answer first, the reply path decides. Needs "Send the written offer after a quiet float" on too.</p>
              </div>
            )}
            {party === "agent" && (
              <div>
                <Toggle checked={pb.sendOffer?.afterFloat?.onPushback}
                  onChange={(v) => setPb({ sendOffer: { ...(pb.sendOffer || {}), afterFloat: { ...(pb.sendOffer?.afterFloat || {}), onPushback: v } } })}>
                  <span className="font-semibold">Send the written offer with the reply to a no</span>
                </Toggle>
                <p className={HINT}>When an agent pushes back on a number we floated — a no, "too low", a number far over ours — the reply adds "I'll send our written offer over anyway so you have it on file" and the letter goes by text and email before anything files the offer dead. Never on a counter you're deciding, a house that sold, or a number we never floated. If the reply waits for you, the letter waits with it as one click. Needs "Send the written offer after a quiet float" on too.</p>
              </div>
            )}
            {party === "agent" && (
              <div>
                <Toggle checked={pb.sendOffer?.afterFloat?.onNeutral}
                  onChange={(v) => setPb({ sendOffer: { ...(pb.sendOffer || {}), afterFloat: { ...(pb.sendOffer?.afterFloat || {}), onNeutral: v } } })}>
                  <span className="font-semibold">Send the written offer after any other answer</span>
                </Toggle>
                <p className={HINT}>When an agent answers a number we floated with anything that isn't a pass — "I can't speak for the seller", "let me check", a yes — the letter goes by text and email "so you have it on file" once our reply to them has gone. Never after a no, a counter, a house that sold or went pending, an opt-out, do-not-disturb or a bot-off tag. A number built on the agent's own figures goes only after they said yes to it. Same once-per-offer rule and daily limit as the quiet float, which needs to be on too.</p>
              </div>
            )}
            <div>
              <Toggle checked={pb.showMath} onChange={(v) => setPb({ showMath: v })}>
                <span className="font-semibold">Show the math</span>
              </Toggle>
              <p className={HINT}>Let it explain a number with our ARV and repair estimate when an agent pushes back. Off keeps that leverage until you decide.</p>
            </div>
            <div>
              <Toggle checked={pb.lessons?.enabled} onChange={(v) => setPb({ lessons: { ...(pb.lessons || {}), enabled: v } })}>
                <span className="font-semibold">Carry the lessons</span>
              </Toggle>
              <p className={HINT}>Put the post-mortem digest from our own fell-through deals in front of it during a negotiation — the buyer line, "never past the ceiling", "a seller's break-even is not our number". Percentages only, never a dollar figure. The digest is the one saved under Reports → Results → Suggested pricing changes; nothing here until a person saves one.</p>
            </div>
          </div>
        )}
        <div className="rounded-lg border border-slate-200 p-3">
          {/* Turning this on with nothing ticked used to change nothing, which
              read as the switch being broken. On means on: everything the
              gates allow, and you untick what you'd rather see first. */}
          <Toggle checked={pb.autoSend.enabled}
            onChange={(v) => setPb({ autoSend: {
              ...pb.autoSend, enabled: v,
              intents: v && !pb.autoSend.intents.length ? eligible : pb.autoSend.intents,
            } })}>
            <span className="font-semibold">Let it send on its own to {WHO[party].toLowerCase()}s</span>
          </Toggle>
          <p className={HINT}>Only the kinds ticked below, only when every check passes, and only after the delay under "When it sends on its own". Everything else still waits for you.</p>
          {pb.autoSend.enabled && (
            <div className="mt-1.5 flex items-center gap-2 text-xs">
              <button type="button" className="font-semibold text-blue-700 hover:underline"
                onClick={() => setPb({ autoSend: { ...pb.autoSend, intents: eligible } })}>Tick everything allowed</button>
              <span className="text-slate-300">·</span>
              <button type="button" className="font-semibold text-slate-500 hover:underline"
                onClick={() => setPb({ autoSend: { ...pb.autoSend, intents: [] } })}>Untick all</button>
              <span className="text-slate-500">{pb.autoSend.intents.length} of {eligible.length} on</span>
            </div>
          )}
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {[...INTENTS[party], ...(OUTBOUND_INTENTS[party] || [])].map((intent) => {
              const locked = NEVER_AUTO[party].includes(intent);
              const on = pb.autoSend.intents.includes(intent);
              return (
                <label key={intent} className={`flex items-start gap-2 text-sm ${locked ? "text-slate-500" : "text-slate-700"}`}
                  title={locked ? "Never on its own — this commits you to something" : INTENT_GLOSS[party][intent]}>
                  {locked
                    ? <Lock size={13} className="mt-1 shrink-0" />
                    : <input type="checkbox" className="mt-1" checked={on} disabled={!pb.autoSend.enabled}
                        onChange={(e) => setPb({ autoSend: { ...pb.autoSend, intents: e.target.checked ? [...pb.autoSend.intents, intent] : pb.autoSend.intents.filter((x) => x !== intent) } })} />}
                  <span>
                    <span className="font-medium">{INTENT_LABEL[party][intent] || intent}</span>
                    <span className="block text-xs text-slate-500">{INTENT_GLOSS[party][intent] || (intent === "realm_check" ? "the text that gives our number once a house has a price, and asks if it's in the realm" : "")}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {eligible.length > 0 && <p className={HINT}>The locked ones never send themselves.</p>}
        </div>

        <IntentRulesTable party={party} pb={pb} setPb={setPb} workflows={workflows} />
        <FallbackEditor party={party} pb={pb} setPb={setPb} workflows={workflows} />
      </div>
    </Section>
  );
}

// The catch-all: what happens when no rule above matched. The old GHL bot
// put every agent reply with no fit into Tier 3 this way.
function FallbackEditor({ party, pb, setPb, workflows }) {
  const fb = pb.fallback || { mode: "ask", actions: [], unlessTags: [] };
  const set = (next) => setPb({ fallback: { ...fb, ...next } });
  const allowedTypes = ACTION_TYPES.filter((t) => !INTERNAL_ACTIONS.has(t) || (INTERNAL_ACTIONS_FOR[party] || []).includes(t));
  return (
    <div className="rounded-lg border border-dashed border-slate-300 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">When no rule above matched</span>
        <select className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={fb.mode} onChange={(e) => set({ mode: e.target.value })}>
          <option value="auto">automatically</option>
          <option value="ask">ask me first</option>
        </select>
        <span className="text-xs text-slate-500">unless they already carry</span>
        <input className="w-56 rounded-lg border border-slate-300 px-2 py-1 text-xs" placeholder="tier-1, tier-2, tier-3"
          defaultValue={(fb.unlessTags || []).join(", ")}
          onChange={(e) => set({ unlessTags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })} />
      </div>
      <div className="mt-2 space-y-2">
        {(fb.actions || []).map((a, i) => (
          <ActionEditor key={i} action={a} party={party} allowedTypes={allowedTypes} workflows={workflows}
            onChange={(next) => set({ actions: fb.actions.map((x, j) => (j === i ? next : x)) })}
            onRemove={() => set({ actions: fb.actions.filter((_, j) => j !== i) })} />
        ))}
        {(fb.actions || []).length < 8 && (
          <button type="button" className={BTN} onClick={() => set({ actions: [...(fb.actions || []), { type: "add_tags", tags: [] }] })}>
            <Plus size={13} /> Add a catch-all action
          </button>
        )}
      </div>
    </div>
  );
}

/* ---------- intent → actions ---------- */

function IntentRulesTable({ party, pb, setPb, workflows }) {
  const rules = pb.intentRules || {};
  const setRule = (intent, next) => {
    const all = { ...rules };
    if (!next) delete all[intent]; else all[intent] = next;
    setPb({ intentRules: all });
  };
  const allowedTypes = ACTION_TYPES.filter((t) => !INTERNAL_ACTIONS.has(t) || (INTERNAL_ACTIONS_FOR[party] || []).includes(t));
  return (
    <div>
      <div className={LABEL_CLS}>When it hears… do…</div>
      <p className="mb-2 text-xs text-slate-500">
        Each kind of message can add or remove tags, set a field, put the contact in a GoHighLevel workflow, or run one of the app's own steps.
        <strong> Automatically</strong> fires the moment the bot is sure; <strong>ask me first</strong> shows it on the draft row for one click.
        A dataroom link is always ask-first.
      </p>
      {workflows?.scopeMissing && (
        <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{workflows.error}</p>
      )}
      <div className="space-y-2">
        {INTENTS[party].map((intent) => {
          const rule = rules[intent] || null;
          return (
            <div key={intent} className="rounded-lg border border-slate-200 p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium" title={INTENT_GLOSS[party][intent]}>{INTENT_LABEL[party][intent]}</span>
                {rule ? (
                  <>
                    <select className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={rule.mode}
                      disabled={rule.actions.some((a) => ASK_ONLY_ACTIONS.has(a.type))}
                      onChange={(e) => setRule(intent, { ...rule, mode: e.target.value })}>
                      <option value="auto">automatically</option>
                      <option value="ask">ask me first</option>
                    </select>
                    <button type="button" className={`${BTN} ml-auto`} onClick={() => setRule(intent, null)}><Trash2 size={13} /> Clear</button>
                  </>
                ) : (
                  <button type="button" className={`${BTN} ml-auto`} onClick={() => setRule(intent, { mode: "ask", actions: [{ type: "add_tags", tags: [] }] })}>
                    <Plus size={13} /> Add actions
                  </button>
                )}
              </div>
              {rule && (
                <div className="mt-2 space-y-2">
                  {rule.actions.map((a, i) => (
                    <ActionEditor key={i} action={a} party={party} allowedTypes={allowedTypes} workflows={workflows}
                      onChange={(next) => setRule(intent, { ...rule, actions: rule.actions.map((x, j) => (j === i ? next : x)) })}
                      onRemove={() => setRule(intent, rule.actions.length > 1 ? { ...rule, actions: rule.actions.filter((_, j) => j !== i) } : null)} />
                  ))}
                  {rule.actions.length < 8 && (
                    <button type="button" className={BTN} onClick={() => setRule(intent, { ...rule, actions: [...rule.actions, { type: "add_tags", tags: [] }] })}>
                      <Plus size={13} /> Another action
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ActionEditor({ action: a, allowedTypes, workflows, onChange, onRemove }) {
  const setType = (type) => onChange({ type, ...(type === "add_tags" || type === "remove_tags" ? { tags: [] } : {}), ...(type === "set_field" ? { key: "", value: "" } : {}), ...(type === "add_to_workflow" || type === "remove_from_workflow" ? { workflowId: "", workflowName: "" } : {}) });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={a.type} onChange={(e) => setType(e.target.value)}>
        {allowedTypes.map((t) => <option key={t} value={t}>{ACTION_LABEL[t]}</option>)}
      </select>
      {(a.type === "add_tags" || a.type === "remove_tags") && (
        <input className="min-w-[14rem] flex-1 rounded-lg border border-slate-300 px-2 py-1 text-xs" placeholder="tags, comma-separated"
          defaultValue={(a.tags || []).join(", ")}
          onChange={(e) => onChange({ ...a, tags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })} />
      )}
      {a.type === "set_field" && (
        <>
          <input className="w-40 rounded-lg border border-slate-300 px-2 py-1 text-xs" placeholder="field key" value={a.key || ""}
            onChange={(e) => onChange({ ...a, key: e.target.value })} />
          <input className="min-w-[12rem] flex-1 rounded-lg border border-slate-300 px-2 py-1 text-xs" placeholder={`value — tokens: ${TOKENS.map((t) => `{{${t}}}`).join(" ")}`}
            value={a.value || ""} onChange={(e) => onChange({ ...a, value: e.target.value })} />
        </>
      )}
      {(a.type === "add_to_workflow" || a.type === "remove_from_workflow") && (
        workflows?.list?.length ? (
          <select className="min-w-[14rem] flex-1 rounded-lg border border-slate-300 px-2 py-1 text-xs" value={a.workflowId || ""}
            onChange={(e) => { const w = workflows.list.find((x) => x.id === e.target.value); onChange({ ...a, workflowId: e.target.value, workflowName: w?.name || "" }); }}>
            <option value="">Pick a workflow…</option>
            {workflows.list.map((w) => <option key={w.id} value={w.id}>{w.name}{w.status && w.status !== "published" ? ` (${w.status})` : ""}</option>)}
          </select>
        ) : (
          <input className="min-w-[14rem] flex-1 rounded-lg border border-slate-300 px-2 py-1 text-xs"
            placeholder={workflows?.loading ? "loading workflows…" : "workflow id (GoHighLevel won't list them)"}
            value={a.workflowId || ""} onChange={(e) => onChange({ ...a, workflowId: e.target.value })} />
        )
      )}
      {a.type === "send_offer" && (
        <>
          <select className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={a.mode || "ask"} onChange={(e) => onChange({ ...a, mode: e.target.value })}
            title="Its own switch, inside the rule: the tag and the note can run while the documents still wait for you">
            <option value="ask">ask me first</option>
            <option value="auto">send it on its own</option>
          </select>
          {["sms", "email"].map((ch) => (
            <label key={ch} className="flex items-center gap-1 text-xs text-slate-600">
              <input type="checkbox" checked={(a.channels || ["sms"]).includes(ch)}
                onChange={(e) => { const cur = new Set(a.channels || ["sms"]); e.target.checked ? cur.add(ch) : cur.delete(ch); onChange({ ...a, channels: [...cur] }); }} />
              {ch === "sms" ? "text" : "email"}
            </label>
          ))}
          <select className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={(a.docs || ["image", "pdf"]).join(",")}
            onChange={(e) => onChange({ ...a, docs: e.target.value.split(",") })} title="Which documents go">
            <option value="image,pdf">letter (image + PDF)</option>
            <option value="image">letter image only</option>
            <option value="image,pdf,psa">letter + purchase agreement</option>
            <option value={OFFER_DOC_KEYS.join(",")}>everything the offer has</option>
          </select>
        </>
      )}
      {INTERNAL_ACTIONS.has(a.type) && <span className="text-xs text-slate-500">done by the app</span>}
      <button type="button" className={BTN} aria-label="Remove action" onClick={onRemove}><Trash2 size={13} /></button>
    </div>
  );
}
