// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// graduation.js — is an intent ready to send itself, and what is the
// autopilot actually doing right now.
//
// The rule Matt set when the Conversation AI shipped: when "sent as written"
// matches "auto-sendable" for a couple of weeks, tick that intent on the
// allowlist. Nobody was measuring it, so nothing ever graduated. This turns
// draftStats() into a verdict per intent, and the config into a plain list of
// switches with a state each, so the state of the machine is one glance.
//
// Pure. Takes the stats the history endpoint already computes and the
// normalized config; returns plain objects. No clock, no I/O.

import {
  INTENTS, OUTBOUND_INTENTS, NEVER_AUTO, INTENT_LABEL, PARTY_LABEL, PARTIES, autoEligible,
} from "./conversation-ai.js";
import { FOLLOW_UP_KINDS, kindsFor } from "./follow-up.js";

// A person has to have judged this many drafts, and sent this share of them
// untouched, before the intent is called ready. Twenty is small on purpose:
// at ten offers a day the common intents clear it in a week, and the rare
// ones (proof of funds, scheduling) never will — which is the right answer
// for a rare intent.
export const GRADUATION = Object.freeze({ minVerdicts: 20, minAsWrittenPct: 90, windowDays: 14 });

export const VERDICT_STATES = ["on", "ready", "not_yet", "not_enough", "locked"];
export const VERDICT_LABEL = {
  on: "sends itself",
  ready: "ready",
  not_yet: "not yet",
  not_enough: "not enough yet",
  locked: "never",
};

/**
 * verdictsIn(cell) → number
 *
 * How many times a person actually judged a draft: sent it as written, sent
 * it edited, or dismissed it. A draft that sent itself is not a verdict, and
 * a draft still waiting is not one either.
 */
export function verdictsIn(cell = {}) {
  return (cell.humanSentUnedited || 0) + (cell.sentEdited || 0) + (cell.dismissed || 0);
}

/**
 * intentVerdict({ party, intent, cell, playbook }) → verdict
 *
 *   { party, intent, label, state, verdicts, asWritten, pct, needed }
 *
 * `needed` is how many more verdicts before the rule can decide — 0 when it
 * already has enough. `pct` is null until there is at least one verdict.
 */
export function intentVerdict({ party, intent, cell = {}, playbook = {}, rule = GRADUATION }) {
  const label = INTENT_LABEL[party]?.[intent] || intent;
  const base = { party, intent, label, verdicts: 0, asWritten: 0, pct: null, needed: rule.minVerdicts };
  if ((NEVER_AUTO[party] || []).includes(intent)) return { ...base, state: "locked" };
  const verdicts = verdictsIn(cell);
  const asWritten = cell.humanSentUnedited || 0;
  const pct = verdicts ? Math.round((asWritten / verdicts) * 100) : null;
  const needed = Math.max(0, rule.minVerdicts - verdicts);
  const on = Boolean(playbook.autoSend?.enabled) && (playbook.autoSend?.intents || []).includes(intent);
  let state;
  if (on) state = "on";
  else if (needed > 0) state = "not_enough";
  else if (pct >= rule.minAsWrittenPct) state = "ready";
  else state = "not_yet";
  return { ...base, state, verdicts, asWritten, pct, needed };
}

const STATE_ORDER = { ready: 0, not_yet: 1, not_enough: 2, on: 3, locked: 4 };

/**
 * readSpan(rows, { since, limit, now }) → { n, limit, capped, from, days }
 *
 * What a capped read of drafts really covers. The store returns the newest
 * first with the limit in SQL, so a read that came back full covers its
 * oldest row to now, not the window it asked for (2026-12-05: at about 310
 * drafts a day the "30-day" and "365-day" history held 12-02 to 12-06, and
 * the 14-day graduation about three days). `from` is where the rows start,
 * `days` how long that is, to a tenth. Display only: it raises no cap.
 */
export function readSpan(rows = [], { since, limit = 0, now = Date.now() } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const asked = Date.parse(since || "");
  const capped = limit > 0 && list.length >= limit;
  let from = Number.isFinite(asked) ? asked : now;
  if (capped) {
    const oldest = Math.min(...list.map((r) => Date.parse(r?.createdAt || "")).filter(Number.isFinite));
    if (Number.isFinite(oldest) && oldest > from) from = oldest;
  }
  return { n: list.length, limit, capped, from: new Date(from).toISOString(), days: Math.round(((now - from) / 86400000) * 10) / 10 };
}

/** readSpanNote(span) → "last 3.5 days only: capped at 1,000 drafts", or "" when the whole window was read. */
export function readSpanNote(span) {
  if (!span?.capped) return "";
  return `last ${span.days} day${span.days === 1 ? "" : "s"} only: capped at ${Number(span.limit).toLocaleString("en-US")} drafts`;
}

/**
 * graduationReport({ stats, config }) → { byParty: { agent: [verdict], investor: [verdict] }, ready: number }
 *
 * Every intent that could ever auto-send, whether or not it has been seen in
 * the window, so the list is stable and an operator learns the vocabulary.
 * Ready ones first.
 */
export function graduationReport({ stats = {}, config = {}, rule = GRADUATION } = {}) {
  const byParty = {};
  let ready = 0;
  for (const party of PARTIES) {
    const cells = stats.byParty?.[party]?.byIntent || {};
    const playbook = config.parties?.[party] || {};
    const intents = [...(INTENTS[party] || []), ...(OUTBOUND_INTENTS[party] || [])];
    const rows = intents.map((intent) => intentVerdict({ party, intent, cell: cells[intent], playbook, rule }));
    rows.sort((a, b) => (STATE_ORDER[a.state] - STATE_ORDER[b.state]) || (b.verdicts - a.verdicts) || a.label.localeCompare(b.label));
    byParty[party] = rows;
    ready += rows.filter((r) => r.state === "ready").length;
  }
  return { byParty, ready, rule };
}

/* ---------- the switchboard ---------- */

// Three states, in the order an operator cares: is it doing the thing on
// its own, is it only drafting for me, or is it off. "drafting" is the
// shakedown mode every automation ships in — the ladder is on but the nudge
// intent isn't on the allowlist yet, so the queue fills and nothing leaves.
export const SWITCH_STATES = ["on", "drafting", "off"];

const sw = (key, label, state, note = "", group = "conversation") => ({ key, label, state, note, group });

/**
 * autopilotSummary({ config, sendsEnabled, underwriteLive, underwriteWired }) → { switches, counts }
 *
 * `config` is the normalized Conversation AI blob. The env facts come from the
 * caller because a pure module cannot read process.env.
 */
export function autopilotSummary({ config = {}, sendsEnabled = false, underwriteLive = false, underwriteWired = true, outreach = null, importsEnabled = false, dispo = null, blastsEnabled = false, mirror = null } = {}) {
  const out = [];
  const parties = config.parties || {};

  out.push(sw("sends", "Broker can send", sendsEnabled ? "on" : "off",
    sendsEnabled ? "" : "CARD_SENDS_ENABLED is not set — nothing leaves, by you or by itself", "broker"));
  out.push(sw("conversation", "Conversation AI", config.enabled ? (sendsEnabled ? "on" : "drafting") : "off",
    config.enabled ? "" : "no drafts, no actions", "broker"));
  // A clean underwrite goes to the agent when Conversation AI is on and the
  // playbook sends it (Playbooks: send the offer after a clean underwrite);
  // otherwise it waits on Offers.
  const sendsClean = sendsEnabled && Boolean(config.enabled) && Boolean(parties.agent?.sendOffer?.onClearUnderwrite);
  out.push(sw("underwrite", "Auto-underwrite", !underwriteWired ? "off" : underwriteLive ? "on" : "drafting",
    !underwriteWired ? "no webhook secret configured"
      : underwriteLive ? (sendsClean ? "makes offers; a clean one goes to the agent (Playbooks: send the offer after a clean underwrite)" : "makes offers; each waits for you on Offers")
        : "AUTO_UNDERWRITE_ENABLED is not set — every run is a dry run", "broker"));

  const mr = mirror || {};
  out.push(sw("mirror", "GHL Opportunities mirror", mr.enabled && (mr.acquisitions?.pipelineId || mr.dispositions?.pipelineId) ? "on" : "off",
    mr.enabled ? `${[mr.acquisitions?.pipelineName || (mr.acquisitions?.pipelineId ? "acquisitions" : ""), mr.dispositions?.pipelineName || (mr.dispositions?.pipelineId ? "dispositions" : "")].filter(Boolean).join(" + ") || "no pipeline mapped"}` : "GHL's pipeline board stays blank", "broker"));
  // The driver (2026-09-17): what the machine does about a promise itself
  // instead of putting a row on Today.
  const dr = config.driver?.promises?.enabled;
  out.push(sw("driver:promises", "Keeping promised numbers", dr && config.enabled && sendsEnabled ? "on" : dr ? "drafting" : "off",
    dr ? "floats a number that is ready, asks for the numbers that clear a hold, re-runs on the ones they gave" : "an owed number waits for you", "broker"));
  const dt = config.driver?.daytime || {};
  out.push(sw("driver:daytime", "Daytime pass", dt.enabled && config.enabled && sendsEnabled ? "on" : dt.enabled ? "drafting" : "off",
    dt.enabled ? `the audit's fixes every ${dt.everyHours}h, ${dt.startHour}:00 to ${dt.endHour}:00 Pacific; never a person's call, never a reply held under ${dt.releaseMinAgeMin} min` : "a stalled thread waits for the 7pm audit", "broker"));
  const tm = config.driver?.timers || {};
  out.push(sw("driver:timers", "Row timers", tm.enabled && dt.enabled && config.enabled && sendsEnabled ? "on" : tm.enabled ? "drafting" : "off",
    tm.enabled ? (dt.enabled ? `floats a priced offer after ${tm.floatAfterHours}h, marks no response after ${tm.goneQuietDays} quiet days, retries a failed underwrite once` : "on, but they ride the daytime pass, which is off") : "those rows wait for you", "broker"));
  // Retired (Matt, 2026-11-10, shared/call-words.js): never on, whatever is saved.
  out.push(sw("booking", "Booking calls on the calendar", "off",
    "retired: the bot never books or promises a call; a call ask is pinged to you", "broker"));

  for (const party of PARTIES) {
    const pb = parties[party] || {};
    const allow = pb.autoSend?.enabled ? (pb.autoSend.intents || []) : [];
    const eligible = autoEligible(party);
    const canSend = config.enabled && sendsEnabled;
    const plural = `${PARTY_LABEL[party] || party}s`.toLowerCase();

    out.push(sw(`autosend:${party}`, `Replies to ${plural}`,
      !config.enabled ? "off" : allow.length && canSend ? "on" : "drafting",
      !config.enabled ? "" : allow.length ? `${allow.length} of ${eligible.length} intents send themselves` : "every reply waits for you", party));

    if (party === "agent") {
      // The top of the funnel: a daily pull and a capped import, then the
      // first text. `outreach` is the location's outreachAutopilot settings.
      const oa = outreach || {};
      out.push(sw("outreach_pull", "Daily listing pull + import",
        !oa.enabled ? "off" : importsEnabled ? "on" : "drafting",
        !oa.enabled ? "new agents are pulled and imported by hand"
          : importsEnabled ? `up to ${oa.dailyCap || 12} new agents a day` : "OUTREACH_IMPORTS_ENABLED is not set — pulls run, imports are dry runs", party));
      const fo = pb.outreach?.enabled;
      out.push(sw("outreach_open", "First text to a new agent", !fo ? "off" : allow.includes("outreach_open") && canSend ? "on" : "drafting",
        fo ? "" : "the first text is a GHL workflow template, not the bot", party));
      const rc = pb.realmCheck?.enabled, tc = pb.takeCheck?.enabled;
      out.push(sw("take_check", "Float our read", !tc ? "off" : allow.includes("take_check") && canSend ? "on" : "drafting",
        tc ? "" : "floats our read and asks what the seller is hoping to get", party));
      out.push(sw("realm_check", "Realm check", !rc ? "off" : allow.includes("realm_check") && canSend ? "on" : "drafting",
        rc ? "" : "floats the cash number before the formal offer", party));
      const band = pb.counterBand || {};
      out.push(sw("counter_band", "Counter band", band.enabled && canSend ? "on" : "off",
        band.enabled ? `says yes to counters under the ceiling, ${band.dailyCap}/day` : "counters always wait for you", party));
      const rq = pb.requote || {};
      out.push(sw("requote", "Re-quote on their numbers", rq.enabled ? "on" : "off",
        rq.enabled ? "" : "'too low' is answered by you", party));
      // The documents. "on" when any agent rule may send them unasked or a
      // clean underwrite sends them; "drafting" when the rule exists but asks.
      const rules = Object.values(pb.intentRules || {});
      const sendRules = rules.flatMap((r) => (r.actions || []).filter((a) => a.type === "send_offer").map((a) => ({ rule: r, a })));
      const sendsUnasked = sendRules.some(({ rule, a }) => rule.mode === "auto" && a.mode === "auto");
      const clear = pb.sendOffer?.onClearUnderwrite;
      out.push(sw("send_offer", "The offer itself",
        (sendsUnasked || clear) && canSend ? "on" : sendRules.length ? "drafting" : "off",
        clear ? "goes out after a clean underwrite" : sendsUnasked ? "goes out when they say the number works" : sendRules.length ? "offered as a one-click action on the reply" : "every offer is sent by you", party));
    }

    if (party === "investor") {
      const da = dispo || {};
      const viaApp = da.sendWith !== "ghl";
      const ib = pb.priceBand || {};
      out.push(sw("investor_band", "Investor price band", ib.enabled && canSend ? "on" : "off",
        ib.enabled ? `says yes to a buyer's own number, never under contract plus ${Math.round((ib.minFee || 0) / 1000)}k or ${ib.maxDropPct}% off asking, ${ib.dailyCap}/day` : "a price pushback always waits for you", party));
      out.push(sw("blast", "Deal blasts", !viaApp ? "off" : allow.includes("blast_open") && canSend && blastsEnabled ? "on" : "drafting",
        !viaApp ? "a GHL workflow sends them — the app only tags" : !blastsEnabled ? "DISPO_BLASTS_ENABLED is not set" : allow.includes("blast_open") ? "staggered texts from the app" : "queued as drafts until 'sent them a deal' is ticked", party));
      out.push(sw("auto_blast", "Blast on promote", da.autoBlastOnPromote ? "on" : "off",
        da.autoBlastOnPromote ? "everyone who buys in the area, at once; new fits each morning" : "you pick the shortlist", party));
      out.push(sw("auto_invite", "Dataroom invite", da.autoInvite ? "on" : "off",
        da.autoInvite ? "sent itself to an evaluating buyer whose buy box fits" : "always a click", party));
      out.push(sw("paperwork", "Assignment on commit", da.paperworkOnCommit ? "on" : "off",
        da.paperworkOnCommit ? "the assignment PDF drafts itself" : "you generate the assignment", party));
    }
    const fu = pb.followUp || {};
    for (const kind of kindsFor(party)) {
      const ladder = fu.ladders?.[kind] || {};
      const live = fu.enabled && ladder.enabled;
      const state = !live ? "off" : allow.includes(kind) && canSend ? "on" : "drafting";
      out.push(sw(`ladder:${kind}`, FOLLOW_UP_KINDS[kind]?.label || kind, state,
        live ? `day ${(ladder.steps || []).join(", ")}` : "nobody is nudged", party));
    }
  }

  const counts = { on: 0, drafting: 0, off: 0 };
  for (const s of out) counts[s.state]++;
  return { switches: out, counts };
}
