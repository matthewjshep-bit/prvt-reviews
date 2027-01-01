// AUTO-GENERATED COPY of /shared — do NOT edit here.
// Edit /shared/<file> then run: node scripts/sync-shared.mjs

// lane-breaker.js — a send lane whose texts get blocked or STOPped pauses
// itself (2026-11-23 audit, AH-4).
//
// Every machine lane texts from the one business number: lot owners, agent
// first texts and nudges, the agent and buyer check-ins, deal texts. On
// 11-23 the first 49 lot-owner texts had 15 carrier blocks (Error 30007)
// before the wording changed, and nothing stopped the lane: the delivery
// check (delivery.js) reads sends 2 to 26 hours old, so on a 6-hour spread
// most of the day had gone before anyone saw it. A carrier that keeps
// blocking a number's texts, or a STOP rate that jumps, is what puts every
// lane on that number at risk, agents' answers included.
//
// The breaker looks at one kind of text at a time:
//
//   - early: the first `earlySends` (20) sent today. `earlyBlocked` (4) of
//     them carrier-blocked, or `earlyStops` (4) STOPs, trips it — as soon as
//     the count is reached, so a bad morning trips by the fourth block, not
//     after the twentieth send;
//   - rolling: the last `rollingSends` (50), once `rollingMin` (20) have a
//     verdict, 30007 on `rollingBlockedPct` (10%) of those read trips it;
//     and of the last `rollingSends` sent at least `stopSettleHours` (3) ago
//     (a STOP takes a while to come, and on a 469-text day the newest fifty
//     are the last hour's), a STOP within `stopHours` (72) after
//     `rollingStopPct` (8%) of them trips it. Never on fewer than `minCount`
//     (4) of either.
//
// Only sends since the breaker went live count (`since` on the cursor,
// written on its first run: 2026-11-23's blocks under wording since fixed
// must not stop a lane on deploy day), and since Matt last cleared the kind.
//
// A STOP counts against the newest text of a guarded kind we sent them in
// the `stopHours` before it: a STOP the day after a nudge is the nudge's,
// not the first text's. An answer to their own text is never a lane send.
// Only 30007 counts as a block: a dead number or a landline is the list,
// not the carrier's view of us, and the delivery check already stops those.
//
// A tripped kind's queued texts go back to drafts with the reason on them,
// and none of that kind goes by itself until Matt clears it. The breaker only
// stops sends; it never starts one. It ships ON (Matt can switch it off:
// conversationAi.laneBreaker.enabled). Counts, kinds and ids here; never a
// name, a number or what was said.
//
// Pure. The runner is ghl-broker/lane-breaker.js.

const MIN_MS = 60000;
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;

export const LANE_BREAKER_CURSOR = "laneBreaker";

// The kinds the breaker watches, in the words Matt reads them.
export const LANE_LABEL = Object.freeze({
  lot_owner_open: "lot owner first texts",
  lot_owner_follow: "lot owner follow-ups",
  outreach_open: "agent first texts",
  outreach_nudge: "follow-ups to new agents",
  agent_pulse: "agent check-ins",
  buyer_pulse: "buyer check-ins",
  blast_open: "deal texts",
  blast_nudge: "deal follow-up texts",
  gatekeeper_text: "gatekeeper texts",
});
export const LANE_KINDS = Object.freeze(Object.keys(LANE_LABEL));
export const laneLabel = (kind) => LANE_LABEL[kind] || String(kind || "texts").replace(/_/g, " ");

const LANE_PAGE = { lot_owner_open: "luxury", lot_owner_follow: "luxury", buyer_pulse: "deals", blast_open: "deals", blast_nudge: "deals" };
/** lanePage(kind) → the page whose work a stopped kind holds up. Offers for any kind not listed, so a new one is never silent. */
export const lanePage = (kind) => LANE_PAGE[kind] || "offers";

/** tripReason(trip) → why a kind stopped, in plain words, off the trip's own counts (its `why` line when they're missing). */
export function tripReason(t = {}) {
  const early = t.counts?.early || {};
  const rolling = t.counts?.rolling || {};
  const said = {
    early_blocked: [early.blocked, early.sent, "of today's first", "were blocked by the phone carrier"],
    early_stops: [early.stops, early.sent, "of today's first", "got a STOP back"],
    rolling_blocked: [rolling.blocked, rolling.read, "of the last", "were blocked by the phone carrier"],
    rolling_stops: [rolling.stops, rolling.stopSent, "of the last", "got a STOP back"],
  }[t.rule];
  return said && said[0] && said[1] ? `${said[0]} ${said[2]} ${said[1]} ${said[3]}` : String(t.why || "").trim();
}

// Why these numbers (RUNBOOK "A lane that gets blocked pauses itself"):
// healthy agent texts run ~0.6% 30007 and ~2.3% STOP; the bad days ran 30%
// (lot owners 11-23) and 11% STOP (recent listers). By chance, a healthy
// lane shows 4 blocks in 20 under 1 time in 100,000, 4 STOPs in 20 about 1
// in 1,000 and 4 STOPs in 50 about 1 in 35; a lane blocking 30% shows 4 in
// its first 20 nine times in ten, and an 11% STOP lane 4 in 50 eight in ten.
// The floor of 4 keeps an unlucky day from pausing a lane that is fine.
export const LANE_BREAKER_DEFAULTS = Object.freeze({
  enabled: true,
  kinds: LANE_KINDS,
  earlySends: 20,
  earlyBlocked: 4,
  earlyStops: 4,
  rollingSends: 50,
  rollingMin: 20,
  rollingBlockedPct: 10,
  rollingStopPct: 8,
  minCount: 4,
  stopHours: 72,
  // A send is judged for STOPs once it is this old.
  stopSettleHours: 3,
  // How far back the rolling window reaches.
  rollingDays: 14,
  // A lane that stopped on STOPs goes again by itself after a rest (selfResumePlan). Ships off.
  selfResume: false,
});

const int = (v, def, lo, hi) => {
  const n = Math.round(Number(v));
  return v == null || v === "" || !Number.isFinite(n) ? def : Math.min(hi, Math.max(lo, n));
};

/**
 * normalizeLaneBreaker(v) → { enabled, kinds, earlySends, earlyBlocked, earlyStops,
 *   rollingSends, rollingMin, rollingBlockedPct, rollingStopPct, minCount, stopHours, stopSettleHours, rollingDays, selfResume }
 *
 * On unless it says `enabled: false`. A threshold can be made stricter or
 * looser by a save, but never off: each has a floor.
 */
export function normalizeLaneBreaker(v = {}) {
  const o = v && typeof v === "object" ? v : {};
  const D = LANE_BREAKER_DEFAULTS;
  const kinds = Array.isArray(o.kinds)
    ? [...new Set(o.kinds.map((k) => String(k || "").trim()).filter((k) => LANE_KINDS.includes(k)))]
    : [...D.kinds];
  const earlySends = int(o.earlySends, D.earlySends, 5, 100);
  const rollingSends = int(o.rollingSends, D.rollingSends, 10, 500);
  return {
    enabled: o.enabled !== false,
    kinds,
    earlySends,
    earlyBlocked: int(o.earlyBlocked, D.earlyBlocked, 1, earlySends),
    earlyStops: int(o.earlyStops, D.earlyStops, 1, earlySends),
    rollingSends,
    rollingMin: int(o.rollingMin, D.rollingMin, 5, rollingSends),
    rollingBlockedPct: int(o.rollingBlockedPct, D.rollingBlockedPct, 1, 100),
    rollingStopPct: int(o.rollingStopPct, D.rollingStopPct, 1, 100),
    minCount: int(o.minCount, D.minCount, 1, 50),
    stopHours: int(o.stopHours, D.stopHours, 1, 24 * 14),
    stopSettleHours: int(o.stopSettleHours, D.stopSettleHours, 0, 72),
    rollingDays: int(o.rollingDays, D.rollingDays, 1, 60),
    selfResume: o.selfResume === true,
  };
}

const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };

/** The verdict a send carries: the delivery check's (`delivery`) or the breaker's own early read (`laneRead`). */
export const sendVerdict = (s) => (s?.delivery && typeof s.delivery === "object" ? s.delivery : s?.laneRead && typeof s.laneRead === "object" ? s.laneRead : null);
const FAILED = new Set(["failed", "undelivered", "error", "bounced", "rejected"]);
/** Whether we know how the send went: delivered or failed (one GHL has no record of is not read). */
export const sendRead = (s) => { const st = String(sendVerdict(s)?.status || "").toLowerCase(); return Boolean(st) && st !== "unknown"; };
/** The carrier blocked it (Error 30007). */
export const carrierBlocked = (s) => {
  const v = sendVerdict(s);
  return Boolean(v) && String(v.code || "") === "30007" && (FAILED.has(String(v.status || "").toLowerCase()) || !v.status);
};

/**
 * stoppedSends(sends, stops, { stopHours }) → Set of send ids a STOP counts against
 *
 * `sends`: guarded sends of every kind ({ id, contactId, sentAt }). `stops`:
 * their `unsubscribed` events ({ contactId, at, data }). Each STOP goes to the
 * newest send to that contact at or before it, within `stopHours`. A STOP a
 * backfill wrote (its time is the backfill's, not theirs) and an email
 * unsubscribe count against nothing.
 */
export function stoppedSends(sends = [], stops = [], { stopHours = LANE_BREAKER_DEFAULTS.stopHours } = {}) {
  const byContact = new Map();
  for (const s of sends || []) {
    if (!s?.contactId || ms(s.sentAt) == null) continue;
    if (!byContact.has(s.contactId)) byContact.set(s.contactId, []);
    byContact.get(s.contactId).push(s);
  }
  const out = new Set();
  for (const e of stops || []) {
    const at = ms(e?.at);
    if (!e?.contactId || at == null) continue;
    // A "no" to "should I take you off my list" (via "last_word_no",
    // 2026-12-11) is their opt-out, not the carrier's view of us: it stood
    // the day-2 lane for ten days in December.
    if (e.data?.via === "backfill" || e.data?.via === "last_word_no" || e.data?.channel === "email") continue;
    const mine = (byContact.get(e.contactId) || []).filter((s) => ms(s.sentAt) <= at && at - ms(s.sentAt) <= stopHours * HOUR_MS);
    if (!mine.length) continue;
    const newest = mine.reduce((a, b) => (ms(b.sentAt) > ms(a.sentAt) ? b : a));
    out.add(newest.id);
  }
  return out;
}

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);

/**
 * laneVerdict({ kind, early, recent, settled, stopped, cfg }) → { trip, rule, why, counts }
 *
 * `early`: today's first sends of the kind, oldest first (only the first
 * `earlySends` are read). `recent`: its last sends, newest first (only the
 * first `rollingSends`), for blocks. `settled`: its last sends at least
 * `stopSettleHours` old, newest first, for STOPs (`recent` when not given).
 * All only since the breaker went live and since Matt last cleared the kind.
 * `stopped`: stoppedSends' Set. `rule` is early_blocked | early_stops |
 * rolling_blocked | rolling_stops, or "" with no trip.
 */
export function laneVerdict({ kind, early = [], recent = [], settled = null, stopped = new Set(), cfg = LANE_BREAKER_DEFAULTS } = {}) {
  const c = normalizeLaneBreaker(cfg);
  const e = (early || []).slice(0, c.earlySends);
  const r = (recent || []).slice(0, c.rollingSends);
  const st = (settled || recent || []).slice(0, c.rollingSends);
  const eRead = e.filter(sendRead).length;
  const eBlocked = e.filter(carrierBlocked).length;
  const eStops = e.filter((s) => stopped.has(s.id)).length;
  const rRead = r.filter(sendRead).length;
  const rBlocked = r.filter(carrierBlocked).length;
  const rStops = st.filter((s) => stopped.has(s.id)).length;
  const counts = {
    early: { sent: e.length, read: eRead, blocked: eBlocked, stops: eStops },
    rolling: { sent: r.length, read: rRead, blocked: rBlocked, stopSent: st.length, stops: rStops, blockedPct: pct(rBlocked, rRead), stopPct: pct(rStops, st.length) },
  };
  const label = laneLabel(kind);
  const trip = (rule, why) => ({ trip: true, rule, why, counts });
  if (eBlocked >= c.earlyBlocked) return trip("early_blocked", `${eBlocked} of the first ${e.length} ${label} today were blocked by the carrier (30007)`);
  if (eStops >= c.earlyStops) return trip("early_stops", `${eStops} of the first ${e.length} ${label} today got a STOP`);
  const needBlocked = Math.max(c.minCount, Math.ceil((c.rollingBlockedPct * rRead) / 100));
  if (rRead >= c.rollingMin && rBlocked >= needBlocked) return trip("rolling_blocked", `${rBlocked} of the last ${rRead} ${label} we could read were blocked by the carrier (30007)`);
  const needStops = Math.max(c.minCount, Math.ceil((c.rollingStopPct * st.length) / 100));
  if (st.length >= c.rollingMin && rStops >= needStops) return trip("rolling_stops", `${rStops} of the last ${st.length} ${label} got a STOP within ${c.stopHours} hours`);
  return { trip: false, rule: "", why: "", counts };
}

/* ---------- the hold ---------- */

export const HOLD_PREFIX = "held: the lane breaker stopped";
/** holdFlag(kind, why) → the flag a held draft wears. */
export const holdFlag = (kind, why = "") => `${HOLD_PREFIX} ${laneLabel(kind)}${why ? ` — ${why}` : ""}. Nothing sent; let them send again on the Automation page`;
export const isHoldFlag = (f) => String(f || "").startsWith(HOLD_PREFIX);

/**
 * heldDraft(draft, kind, trip, now) → the draft turned back into a draft:
 * status "draft", no send time, the breaker's flag (one, the newest), the
 * reason where the outbox shows why it waits, and `laneHold` so clearing the
 * lane finds it again. Nothing else on it changes; nothing is deleted.
 */
export function heldDraft(d = {}, kind, trip = {}, now = Date.now()) {
  const ts = new Date(now).toISOString();
  // A hold with its own words (the lot lane's owner pause, shared/lot-finder.js
  // ownerHolds) wears them; the breaker's trips wear the breaker's flag.
  const flag = trip.flag || holdFlag(kind, trip.why || "");
  return {
    ...d, status: "draft", sendAt: null, sendingAt: null, heldAt: ts,
    laneHold: { kind, at: trip.at || ts, rule: trip.rule || "" },
    autoSend: { ...(d.autoSend || {}), decided: false, reason: flag },
    flags: [...(d.flags || []).filter((f) => !isHoldFlag(f) && f !== flag), flag],
    updatedAt: ts,
  };
}

/**
 * releasedDraft(draft, now) → the held draft once Matt clears its lane: the
 * breaker's flag and marker come off and it stays a draft. Nothing is
 * scheduled: a lane that redrafts its own unsent texts (the lot finder's
 * first text) picks it up again on its next run; any other waits for Send.
 */
export function releasedDraft(d = {}, now = Date.now()) {
  const ts = new Date(now).toISOString();
  const { laneHold, ...rest } = d;
  return {
    ...rest,
    laneCleared: { kind: laneHold?.kind || "", heldAt: laneHold?.at || null, clearedAt: ts },
    autoSend: { ...(d.autoSend || {}), decided: false, reason: "the lane breaker held it and the lane was cleared: send it or let it go" },
    flags: (d.flags || []).filter((f) => !isHoldFlag(f)),
    updatedAt: ts,
  };
}

// How long a held text may wait and still go back on its clock when Matt
// lets its lane send again: a long weekend. Older ones stay drafts for him.
export const LANE_BACK_ON_CLOCK_MS = 4 * DAY_MS;
export const BACK_ON_CLOCK_FLAG = "back on its clock: you let the lane send again";

/** goesBackOnClock(draft, now) → whether a held draft is young enough to be scheduled again on the clear. */
export const goesBackOnClock = (d = {}, now = Date.now()) => {
  const held = ms(d.heldAt) ?? ms(d.laneHold?.at);
  return held != null && now - held <= LANE_BACK_ON_CLOCK_MS;
};

/**
 * backOnClockDraft(draft, sendAt, now) → the held draft put back to go by
 * itself at `sendAt` (spread across the machine's day by the runner, the way
 * the dial's undo does), once Matt lets its lane send again. The send loop
 * still runs every check of its own when it comes due (a live thread, the
 * kill switch, the machine's hours, a stood-aside); nothing is sent here.
 */
export function backOnClockDraft(d = {}, sendAt, now = Date.now()) {
  const ts = new Date(now).toISOString();
  const { laneHold, ...rest } = d;
  return {
    ...rest,
    status: "scheduled", sendAt, scheduledAt: ts, heldAt: null,
    laneCleared: { kind: laneHold?.kind || "", heldAt: laneHold?.at || null, clearedAt: ts, backOnClock: true },
    autoSend: { ...(d.autoSend || {}), decided: true, reason: BACK_ON_CLOCK_FLAG },
    flags: (d.flags || []).filter((f) => !isHoldFlag(f)),
    updatedAt: ts,
  };
}

/**
 * baselineDoc(doc, kinds, now) → the cursor with `since.<kind>` stamped for
 * every watched kind that has none (and no clear), so the breaker judges only
 * what went after it started watching. The first run after the deploy, a kind
 * added to `laneBreaker.kinds` later, and the first run after it was switched
 * back on (`offAt`, written by the tick while it is off: every kind starts
 * again) all start from `now`. Returns null when nothing changes.
 */
export function baselineDoc(doc = {}, kinds = LANE_KINDS, now = Date.now()) {
  const d = doc && typeof doc === "object" ? doc : {};
  const ts = new Date(now).toISOString();
  const since = { ...(d.since || {}) };
  let changed = false;
  for (const k of kinds || []) {
    if (d.offAt || (!since[k] && !d.cleared?.[k]?.at)) { since[k] = ts; changed = true; }
  }
  if (!changed && !d.offAt) return null;
  const { offAt, ...rest } = d;
  return { ...rest, since };
}

/**
 * heldKinds(doc, cfg) → Map(kind → trip) of the kinds the breaker has
 * stopped. Empty while the breaker is switched off: off, it holds nothing.
 */
export function heldKinds(doc = {}, cfg = LANE_BREAKER_DEFAULTS) {
  const c = normalizeLaneBreaker(cfg);
  const out = new Map();
  if (!c.enabled) return out;
  for (const [kind, t] of Object.entries(doc?.trips || {})) if (t && typeof t === "object" && t.at) out.set(kind, t);
  return out;
}

/* ---------- a stopped lane that goes again by itself (2026-12-31) ---------- */
//
// Matt, 2026-12-31: "I really want you to take care of all of these in the background". On 12-01
// follow-ups to new agents stopped and sat ten days with 469 texts held before anyone cleared them.
// With `selfResume` on, a lane that stopped on STOPs rests SELF_RESUME_REST_MS and is then let back
// on the way Matt's "Let it send again" does it (the runner: ghl-broker/lane-breaker.js), judged
// afresh from then. What never goes again by itself:
//   - a carrier block (30007): the carrier is filtering those words, and the same words are blocked again;
//   - a homeowner's lane or a gatekeeper's (Matt paused owners by hand after 2026-12-10);
//   - a lane that stopped again within SELF_RESUME_AGAIN_MS of being let back on, by a person or
//     by itself: twice running is the text or who gets it, and that is a person's to change.
// Off, which is how it ships, every stopped lane waits for Matt as before.
export const SELF_RESUME_REST_MS = 72 * HOUR_MS;
export const SELF_RESUME_AGAIN_MS = 14 * DAY_MS;
export const SELF_RESUME_KINDS = Object.freeze(["outreach_open", "outreach_nudge", "agent_pulse", "buyer_pulse", "blast_open", "blast_nudge"]);
const STOP_RULES = new Set(["early_stops", "rolling_stops"]);

/**
 * selfResumePlan(doc, cfg, now) → { <kind>: { resumesAt, due, stays } } for each stopped kind.
 *
 * `resumesAt` is when it goes again by itself (null when it won't), `due` that the time has come,
 * `stays` why it waits for a person instead, in plain words. Empty while the breaker or the
 * switch is off. Pure.
 */
export function selfResumePlan(doc = {}, cfg = LANE_BREAKER_DEFAULTS, now = Date.now()) {
  const c = normalizeLaneBreaker(cfg);
  const out = {};
  if (!c.enabled || !c.selfResume) return out;
  for (const [kind, t] of Object.entries(doc?.trips || {})) {
    const at = parseMs(t?.at);
    if (at == null) continue;
    const letBackOn = parseMs(doc?.cleared?.[kind]?.at);
    const stays = !SELF_RESUME_KINDS.includes(kind) ? "this kind of text only starts again on your say-so"
      : !STOP_RULES.has(t.rule) ? "the phone carrier blocked these, so the wording has to change before they go again"
      : letBackOn != null && at - letBackOn < SELF_RESUME_AGAIN_MS ? "it stopped again within two weeks of being let back on, so the text or who gets it needs a look"
      : "";
    out[kind] = stays ? { resumesAt: null, due: false, stays }
      : { resumesAt: new Date(at + SELF_RESUME_REST_MS).toISOString(), due: now >= at + SELF_RESUME_REST_MS, stays: "" };
  }
  return out;
}
function parseMs(v) { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; }

const PT_WHEN = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric" });
/** pacificWhen(iso) → "Fri, Nov 27", Pacific. */
export const pacificWhen = (v) => (parseMs(v) == null ? "" : PT_WHEN.format(new Date(parseMs(v))));

/** slackResumeLine({ kind, released, rescheduled }) → the line that says a lane went again by itself. Counts, never a person, never @Matt. */
export function slackResumeLine({ kind, released = 0, rescheduled = 0 } = {}) {
  const name = laneLabel(kind);
  const back = Math.min(Number(rescheduled) || 0, Number(released) || 0);
  const older = (Number(released) || 0) - back;
  const texts = [back ? `${back} held text${back === 1 ? " is" : "s are"} back on the schedule` : "", older ? `${older} older one${older === 1 ? " stays a draft" : "s stay drafts"}` : ""].filter(Boolean).join("; ");
  return `${name[0].toUpperCase()}${name.slice(1)} are sending again after a three-day rest.${texts ? ` ${texts}.` : ""} Nothing was sent just now. If they stop again within two weeks they stay stopped until you look.`;
}

/**
 * slackTripLine({ kind, why, held, mattUserId, resumesAt }) → the one line a stop posts. Counts, never a person.
 * With `resumesAt` (the lane goes again by itself) it says when and doesn't call Matt.
 */
export function slackTripLine({ kind, why = "", held = 0, mattUserId = "", resumesAt = "" } = {}) {
  const queued = held === 1 ? "1 queued text went" : `${held} queued texts went`;
  if (resumesAt) return `Automatic texts stopped themselves: ${laneLabel(kind)}. ${why ? `${why[0].toUpperCase()}${why.slice(1)}. ` : ""}${queued} back to drafts. Nothing was sent. They start again by themselves on ${pacificWhen(resumesAt)}; if they stop again within two weeks they stay stopped until you look.`;
  const at = mattUserId ? `<@${mattUserId}> ` : "";
  return `${at}Automatic texts stopped themselves: ${laneLabel(kind)}. ${why ? `${why[0].toUpperCase()}${why.slice(1)}. ` : ""}${queued} back to drafts and nothing more of that kind sends by itself. Nothing was sent. Press "Let it send again" on the Automation page when you want them back.`;
}

/* ---------- held drafts, added up (2026-12-10 audit UX10-F2, ARC-04) ---------- */
//
// On 12-10, 930 drafts were held and the one line about them called them
// replies the nightly check handles. 48 of the 50 newest were lot owner
// first texts held for one reason (a greeting with no name), and 458 agent
// nudges sat held behind a nine-day-old trip, most too old to go back on the
// clock. Nothing here sends, closes or deletes a draft: it says what's held.

// Machine-started drafts sharing one reason make a line from this many.
export const HELD_LINE_MIN = 10;

/** holdReasonKey(reason) → the hold's reason in a few words, its counts and tail cut off, so one reason groups. */
export function holdReasonKey(reason = "") {
  const s = String(reason || "").replace(/\s+/g, " ").trim()
    .replace(/^needs a person:\s*/i, "").replace(/^held:\s*/i, "")
    .split(/\s[—–]\s/)[0].split(/\.\s/)[0].replace(/\.$/, "").trim();
  return s.slice(0, 100) || "no reason given";
}

/**
 * heldSummary(rows) → { replies, machine, groups: [{ kind, label, reason, n, stale, lane }] }
 *
 * rows: store.heldDraftGroups. A person's reply is counted, never grouped;
 * a machine-started draft is grouped by kind and reason: the lane breaker's
 * hold first (it is the newest word on the draft), else why the draft waits
 * for a person, else the send decision. `stale`: held more than
 * LANE_BACK_ON_CLOCK_MS, so it stays a draft even when its lane is let go.
 */
export function heldSummary(rows = []) {
  let replies = 0;
  let machine = 0;
  const groups = new Map();
  for (const r of rows || []) {
    const n = Number(r?.n) || 0;
    if (!n) continue;
    if (!r.machine) { replies += n; continue; }
    machine += n;
    const lane = isHoldFlag(r.autoReason);
    const reason = holdReasonKey(lane ? r.autoReason : r.humanReason || r.autoReason);
    const kind = String(r.kind || "") || "machine_text";
    const key = `${kind}|${reason}`;
    const g = groups.get(key) || { kind, label: laneLabel(kind), reason, n: 0, stale: 0, lane };
    g.n += n;
    g.stale += Number(r.stale) || 0;
    groups.set(key, g);
  }
  return { replies, machine, groups: [...groups.values()].sort((a, b) => b.n - a.n) };
}

const staleWords = (g) => {
  if (!g?.stale) return "";
  const days = Math.round(LANE_BACK_ON_CLOCK_MS / DAY_MS);
  const them = g.stale >= g.n ? (g.n === 1 ? "It is" : "All are") : `${g.stale} ${g.stale === 1 ? "is" : "are"}`;
  return ` ${them} over ${days} days old.`;
};

/** plainHold(reason) → a stored hold reason in the words the screens use. What is stored stays: other code matches on it. */
export const plainHold = (reason = "") => String(reason || "")
  .replace(/\breads like a machine\b/g, "sounds automated")
  .replace(/\bthe lane breaker stopped (.+?)(?= —|\.|$)/, "$1 stopped themselves")
  .replace("clear it on the Offers page to let the lane go again", "let them send again on the Automation page");

/** heldLine(group) → the strip's words for one reason many machine texts wait on. Counts only. */
export function heldLine(g = {}) {
  return `${g.n} ${g.label} held: ${plainHold(g.reason)}.${staleWords(g)}`;
}

/** heldStaleNote(group) → for a stopped lane's line: how many of its held texts are too old to go back on the clock. */
export function heldStaleNote(g = {}) {
  if (!g?.stale) return "";
  const days = Math.round(LANE_BACK_ON_CLOCK_MS / DAY_MS);
  return `${g.stale} of the held ${g.stale === 1 ? "text is" : "texts are"} over ${days} days old and stay${g.stale === 1 ? "s" : ""} a draft when you let it go.`;
}

/**
 * heldLines(summary, { min, tripped }) → the groups worth a line: HELD_LINE_MIN
 * or more machine texts sharing one reason. A stopped lane's own hold is left
 * to its lane line (`tripped`: the kinds stopped now), which carries its count.
 */
export function heldLines(summary = {}, { min = HELD_LINE_MIN, tripped = [] } = {}) {
  const stopped = new Set(tripped || []);
  return (summary?.groups || []).filter((g) => g.n >= min && !(g.lane && stopped.has(g.kind)));
}

/* ---------- the tick's gate ---------- */

export const LANE_EVERY_MS = 14 * MIN_MS;
export const LANE_STALE_RUN_MS = 10 * MIN_MS;
export const LANE_RETRY_GAP_MS = 5 * MIN_MS;
export const LANE_MAX_DAILY_TRIES = 110;
// What one run reads from GHL, and how young a send may be before it is read
// (the carrier answers within a minute or two; a pending one is read again).
export const LANE_MAX_READS = 60;
export const LANE_MIN_AGE_MS = 5 * MIN_MS;
export const LANE_MAX_AGE_MS = 26 * HOUR_MS;

const PT_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" });
const PT_HOUR = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" });
export const pacificDay = (t) => PT_DAY.format(new Date(t));

/** pacificDayStart(now) → the ms of midnight Pacific that began `now`'s day. */
export function pacificDayStart(now = Date.now()) {
  const day = pacificDay(now);
  for (const off of [7, 8]) {
    const t = Date.parse(`${day}T0${off}:00:00Z`);
    if (pacificDay(t) === day && Number(PT_HOUR.format(new Date(t))) % 24 === 0) return t;
  }
  return Date.parse(`${day}T08:00:00Z`);
}

/**
 * laneRunGate(doc, now) → { go, why, day, tries, stale }
 *
 * Every tick (the gating of conversation-audit.js and delivery.js): a run
 * still on the cursor waits until it is stale, then it is retried; a failed
 * run after LANE_RETRY_GAP_MS; never more than LANE_MAX_DAILY_TRIES a
 * Pacific day.
 */
export function laneRunGate(doc = {}, now = Date.now()) {
  const d = doc && typeof doc === "object" ? doc : {};
  const day = pacificDay(now);
  const triesToday = d.day === day ? Number(d.tries) || 0 : 0;
  const no = (why) => ({ go: false, why, day, tries: triesToday, stale: false });
  if (triesToday >= LANE_MAX_DAILY_TRIES) return no(`${LANE_MAX_DAILY_TRIES} tries today`);
  const started = ms(d.run?.startedAt);
  const stale = started != null && now - started >= LANE_STALE_RUN_MS;
  if (started != null && !stale) return no("a run is going");
  const last = ms(d.lastRun);
  const due = last == null || now - last >= LANE_EVERY_MS;
  if (!due && !(stale || d.failed)) return no("not due");
  if (!due && now - last < LANE_RETRY_GAP_MS) return no("retried too recently");
  return { go: true, why: "", day, tries: triesToday + 1, stale };
}

/**
 * laneSince(doc, kind, { now, cfg }) → { rollingFrom, earlyFrom, settledBefore }
 *
 * The window a kind is judged on: since the breaker started watching it
 * (`since`, baselineDoc), since Matt last cleared it, and no further back
 * than `rollingDays`. `settledBefore`: the STOP window takes sends up to
 * `stopSettleHours` ago.
 */
export function laneSince(doc = {}, kind, { now = Date.now(), cfg = LANE_BREAKER_DEFAULTS } = {}) {
  const c = normalizeLaneBreaker(cfg);
  const from = Math.max(ms(doc?.cleared?.[kind]?.at) ?? 0, ms(doc?.since?.[kind]) ?? 0);
  const rolling = now - c.rollingDays * DAY_MS;
  const early = pacificDayStart(now);
  return {
    rollingFrom: new Date(Math.max(rolling, from)).toISOString(),
    earlyFrom: new Date(Math.max(early, from)).toISOString(),
    settledBefore: new Date(now - c.stopSettleHours * HOUR_MS).toISOString(),
  };
}
