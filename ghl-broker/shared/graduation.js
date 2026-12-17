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
  INTENTS, OUTBOUND_INTENTS, NEVER_AUTO, INTENT_LABEL, PARTIES, autoEligible,
} from "./conversation-ai.js";
import { FOLLOW_UP_KINDS } from "./follow-up.js";
import { normalizeAgentPulse } from "./agent-pulse.js";
import { normalizeBuyerPulse } from "./buyer-pulse.js";
import { normalizeLotFinder, ownersPaused } from "./lot-finder.js";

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

// "on" sends by itself, "drafting" writes it and waits for you, "off", and
// "stopped": the lane breaker stopped that kind of text (shared/lane-breaker.js)
// and it stays stopped until a person clears it.
export const SWITCH_STATES = ["on", "drafting", "off", "stopped"];
export const SWITCH_LABEL = { on: "Sends by itself", drafting: "Waits for you", off: "Off", stopped: "Stopped itself" };
// A row that texts nobody (`runs`) runs; with its server switch off it only tests.
export const RUNS_LABEL = { on: "Runs by itself", drafting: "Test run only", off: "Off", stopped: "Stopped itself" };

// The list's headings, in order.
export const SWITCH_GROUPS = [["agent", "Agents"], ["luxury", "Luxury"], ["buyer", "Buyers"], ["behind", "Behind the scenes"]];

// Which row a stopped kind of text belongs to.
const LANE_ROW = {
  outreach_open: "outreach_open", outreach_nudge: "ladder:outreach_nudge", agent_pulse: "agent_checkin",
  lot_owner_open: "owner_texts", lot_owner_follow: "owner_texts",
  blast_open: "blast", blast_nudge: "ladder:deal_followup", buyer_pulse: "buyer_checkin",
};

const list = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const dayList = (ladder) => {
  const days = ladder?.steps || [];
  return `day ${days.length > 5 ? `${days[0]} through ${days.at(-1)}` : list(days.map(String))}`;
};
const best = (...states) => ["stopped", "on", "drafting"].find((s) => states.includes(s)) || "off";

/**
 * autopilotSummary({ config, sendsEnabled, … }) → { switches, counts }
 *
 * A switch is { key, label, state, note, group }, and:
 *   part   counted inside another row, so the list leaves it out
 *          (shared/autopilot-flows.js still reads it by key)
 *   runs   texts nobody: RUNS_LABEL says its state
 *   typed  may send a price a person typed, whatever automatic pricing is set to
 *
 * `config` is the normalized Conversation AI blob, `trips` the stopped kinds
 * (kind → { why, at }). The server's flags come from the caller because a
 * pure module cannot read process.env.
 */
export function autopilotSummary({
  config = {}, sendsEnabled = false, underwriteLive = false, underwriteWired = true, outreach = null, importsEnabled = false,
  dispo = null, blastsEnabled = false, mirror = null, autoPricing = false, lotFinder = null, ownerSms = false, trips = null,
} = {}) {
  const out = [];
  const agent = config.parties?.agent || {}, buyer = config.parties?.investor || {};
  const ai = Boolean(config.enabled);
  const canSend = ai && sendsEnabled;
  const allowed = (pb) => (pb.autoSend?.enabled ? pb.autoSend.intents || [] : []);
  const agentSends = (intent) => canSend && allowed(agent).includes(intent);
  const buyerSends = (intent) => canSend && allowed(buyer).includes(intent);
  const tripOf = (key) => Object.entries(LANE_ROW).filter(([, row]) => row === key)
    .map(([kind]) => (trips instanceof Map ? trips.get(kind) : trips?.[kind])).find(Boolean);
  // Every row the bot writes is off while automatic texts are paused.
  const PAUSED = "Starts again when you turn automatic texts back on.";
  const add = (group, key, label, state, note = "", { needsAi = true, ...extra } = {}) => {
    const paused = needsAi && !ai && state !== "off";
    const trip = paused || state === "off" ? null : tripOf(key);
    const row = { key, label, group, ...extra, state: paused ? "off" : trip ? "stopped" : state, note: paused ? PAUSED : trip ? trip.why || "" : note };
    if (trip?.at) row.stoppedAt = trip.at;
    out.push(row);
    return row.state;
  };
  const sendsIf = (on, sends) => (!on ? "off" : sends ? "on" : "drafting");

  // What the status bar says, so neither is a row.
  add("behind", "sends", "Texts can leave the server", sendsEnabled ? "on" : "off", "", { needsAi: false, part: true });
  add("behind", "conversation", "Automatic texts", sendsIf(ai, sendsEnabled), "", { needsAi: false, part: true });

  /* Agents */
  const intents = (party, pb) => {
    const n = allowed(pb).filter((i) => autoEligible(party).includes(i)).length;
    const of = autoEligible(party).length;
    return !n ? "Every reply waits for you." : n < of ? `${n} of ${of} kinds of reply; the rest wait for you` : "Counters, prices and yeses still wait for you.";
  };
  add("agent", "autosend:agent", "Answers agents' texts", sendsIf(true, canSend && allowed(agent).length > 0), intents("agent", agent));
  const oa = outreach || {};
  add("agent", "outreach_pull", "Finds new agents each day", sendsIf(oa.enabled, importsEnabled),
    !oa.enabled ? "You add new agents yourself." : importsEnabled ? `Up to ${oa.dailyCap || 12} a day` : "Adding contacts is switched off on the server.", { needsAi: false, runs: true });
  add("agent", "outreach_open", "Sends the first text to a new agent", sendsIf(agent.outreach?.enabled, agentSends("outreach_open")),
    agent.outreach?.enabled ? "" : "GoHighLevel sends the first text.");
  const ladders = (pb) => (pb.followUp?.enabled ? pb.followUp.ladders || {} : {});
  const ladderState = (pb, kind, sends) => sendsIf(ladders(pb)[kind]?.enabled, sends(kind));
  add("agent", "ladder:outreach_nudge", "Follows up new agents who never answered", ladderState(agent, "outreach_nudge", agentSends),
    ladders(agent).outreach_nudge?.enabled ? dayList(ladders(agent).outreach_nudge) : "");
  const ap = normalizeAgentPulse(oa.pulse);
  add("agent", "agent_checkin", "Checks in with agents we've talked to", sendsIf(ap.enabled, ap.autoSend && canSend), ap.enabled ? `Every ${ap.everyDays} days` : "");

  const take = add("agent", "take_check", "Texts our estimate", sendsIf(agent.takeCheck?.enabled, agentSends("take_check")), "", { part: true });
  const realm = add("agent", "realm_check", "Texts our number", sendsIf(agent.realmCheck?.enabled, agentSends("realm_check")), "", { part: true });
  const before = best(take, realm);
  add("agent", "number_first", "Texts our number before the written offer", before, before === "off" ? "" : "Asks if the number works before any paper goes out.", { typed: true });

  // Unasked when a rule says so, after a clean automatic price, or after the
  // number we texted got no answer.
  const rules = Object.values(agent.intentRules || {});
  const sendRules = rules.flatMap((r) => (r.actions || []).filter((a) => a.type === "send_offer").map((a) => r.mode === "auto" && a.mode === "auto"));
  const after = agent.sendOffer?.afterFloat || {};
  const when = [
    ...(sendRules.some(Boolean) ? ["when they say the number works"] : []),
    ...(after.enabled ? [after.withFloat ? "right after our number" : `${after.silenceHours} hours after our number, if they don't answer`] : []),
    ...(autoPricing && agent.sendOffer?.onClearUnderwrite ? ["after a clean automatic price"] : []),
  ];
  add("agent", "send_offer", "Sends the written offer", when.length ? sendsIf(true, canSend) : sendRules.length ? "drafting" : "off",
    when.length ? `Goes ${list(when)}` : sendRules.length ? "One click on their reply" : "You send every offer.", { typed: true });
  const driver = config.driver || {};
  add("agent", "driver:promises", "Follows through when we promised a number", sendsIf(driver.promises?.enabled, canSend),
    driver.promises?.enabled ? "Texts the number once it's ready, and asks for what's missing." : "", { typed: true });
  const timers = driver.timers || {}, daytime = driver.daytime || {};
  // Its text is our number (the float), so it goes by itself only when that
  // row's does (2026-12-16, review W5: the Offers row reads the same rule).
  add("agent", "driver:timers", "Texts a price that has sat unsent", sendsIf(timers.enabled && daytime.enabled, canSend && before === "on"),
    timers.enabled && daytime.enabled ? `After ${timers.floatAfterHours} hours; marks an offer "no response" after ${timers.goneQuietDays} quiet days` : "", { typed: true });

  const offerLadders = [["offer_nudge", "an open offer"], ["passed_checkin", "one they passed on"], ["hot_push", "an agreed price"]]
    .map(([kind, word]) => ({ kind, word, state: add("agent", `ladder:${kind}`, FOLLOW_UP_KINDS[kind].label, ladderState(agent, kind, agentSends),
      ladders(agent)[kind]?.enabled ? dayList(ladders(agent)[kind]) : "", { part: true }) }));
  const followed = offerLadders.filter((l) => l.state !== "off");
  add("agent", "offer_followups", "Follows up offers nobody answered", best(...offerLadders.map((l) => l.state)),
    followed.map((l) => `${l.word}: ${dayList(ladders(agent)[l.kind])}${l.state === "drafting" && followed.some((x) => x.state === "on") ? " (waits for you)" : ""}`).join("; ").replace(/^./, (c) => c.toUpperCase()));
  const band = agent.counterBand || {};
  add("agent", "counter_band", "Says yes to counters within your limit", sendsIf(band.enabled, canSend),
    band.enabled ? `At most ${band.dailyCap} a day` : "Every counter waits for you.");
  const rq = Boolean(agent.requote?.enabled);
  add("agent", "requote", "Re-prices when they say it's too low", sendsIf(rq, autoPricing && canSend),
    !rq ? "You answer \"too low\" yourself." : autoPricing ? "Works the price again on their numbers." : "Suggests a price. You send it.");

  /* Luxury */
  const lots = normalizeLotFinder(lotFinder || {});
  const ownersOn = lots.enabled && !lots.dryRun && !ownersPaused(lots);
  add("luxury", "owner_texts", "Texts lot owners", sendsIf(ownersOn, lots.autoSend && ownerSms && canSend),
    ownersOn ? "" : ownersPaused(lots) ? "Paused. Builders only for now." : lots.enabled ? "The lot finder is on a test run." : "The lot finder is off.", { needsAi: false });

  /* Buyers */
  const da = dispo || {};
  add("buyer", "autosend:investor", "Answers buyers' texts", sendsIf(true, canSend && allowed(buyer).length > 0), intents("investor", buyer));
  const viaGhl = da.sendWith === "ghl";
  const blast = add("buyer", "blast", "Deal text", sendsIf(!viaGhl, buyerSends("blast_open") && blastsEnabled), "", { part: true });
  add("buyer", "auto_blast", "Picks the buyers when a deal is signed", sendsIf(da.autoBlastOnPromote, true), "", { needsAi: false, part: true });
  add("buyer", "deal_texts", "Texts buyers when a deal is signed", !da.autoBlastOnPromote ? "off" : blast,
    viaGhl ? "GoHighLevel sends them." : !da.autoBlastOnPromote ? "You pick the buyers." : "Everyone who buys in the area, then new fits each morning");
  const emails = da.email || {};
  add("buyer", "deal_emails", "Emails the deal to buyers with no phone", sendsIf(da.autoBlastOnPromote && !viaGhl && emails.draft !== false, emails.autoSend && buyerSends("blast_open") && blastsEnabled));
  add("buyer", "ladder:deal_followup", "Follows up buyers who went quiet on a deal", ladderState(buyer, "deal_followup", buyerSends),
    ladders(buyer).deal_followup?.enabled ? `${dayList(ladders(buyer).deal_followup).replace("day", "Day")} after their last word` : "");
  const bp = normalizeBuyerPulse(da.pulse);
  add("buyer", "buyer_checkin", "Checks in with buyers between deals", sendsIf(bp.enabled, bp.autoSend && canSend && blastsEnabled), bp.enabled ? `Every ${bp.everyDays} days, up to ${bp.dailyCap} a day` : "");
  const sh = da.showings || {};
  add("buyer", "showings", "Reminds buyers about a walkthrough", sendsIf(sh.remindDayBefore || sh.followUpAfter, sh.autoSend && canSend && blastsEnabled));
  const pb = buyer.priceBand || {};
  add("buyer", "investor_band", "Says yes to buyer prices within your limit", sendsIf(pb.enabled, canSend),
    pb.enabled ? `Never under our contract price plus $${Number(pb.minFee || 0).toLocaleString("en-US")}, or ${pb.maxDropPct}% off asking; at most ${pb.dailyCap} a day` : "Every buyer's price waits for you.");
  add("buyer", "auto_invite", "Sends the deal package link", sendsIf(da.autoInvite, canSend), da.autoInvite ? "To a buyer who asks and whose buy box fits" : "You send the link.");
  add("buyer", "paperwork", "Drafts the assignment when a buyer commits", da.paperworkOnCommit ? "drafting" : "off", da.paperworkOnCommit ? "You check it and send it." : "", { needsAi: false });

  /* Behind the scenes */
  add("behind", "underwrite", "Automatic pricing", !autoPricing || !underwriteWired ? "off" : underwriteLive ? "on" : "drafting",
    !autoPricing ? "You price every house." : !underwriteWired ? "No webhook secret on the server."
      : !underwriteLive ? "AUTO_UNDERWRITE_ENABLED is not set on the server."
        : agent.sendOffer?.onClearUnderwrite && canSend ? "A clean price goes to the agent." : "Each price waits for you on Offers.", { needsAi: false, runs: true });
  add("behind", "driver:daytime", "Catches stalled conversations during the day", sendsIf(daytime.enabled, canSend),
    daytime.enabled ? `Every ${daytime.everyHours} hours, ${daytime.startHour}:00 to ${daytime.endHour}:00 Pacific` : "", { runs: true });
  const mr = mirror || {};
  const boards = [mr.acquisitions, mr.dispositions].filter((p) => p?.pipelineId);
  add("behind", "mirror", "Keeps the GoHighLevel board up to date", sendsIf(mr.enabled && boards.length, true),
    mr.enabled && boards.length ? list(boards.map((p) => p.pipelineName).filter(Boolean)) : "", { needsAi: false, runs: true });

  const counts = Object.fromEntries(SWITCH_STATES.map((s) => [s, 0]));
  for (const s of out) if (!s.part) counts[s.state]++;
  return { switches: out, counts };
}
