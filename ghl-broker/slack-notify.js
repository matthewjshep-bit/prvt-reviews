// slack-notify.js — the app's news, told to Slack.
//
// Matt, 2026-10-24: one place he (and later a VA) can watch the app work —
// Tier 1 houses, underwrites, offers, deals, the machine. The app is the
// source; shared/slack-notify.js has which event goes to which channel and
// the words. This reads, claims, and posts.
//
//   - Events: every minute, the contact_events of the last few hours that a
//     stream hears about. A house keeps one thread per channel; an underwrite
//     run keeps one message, edited as it goes.
//   - Needs Matt: every tick, what's on GHL's Needs Matt list (needs-matt.js
//     keeps it on its cursor, stage or no stage), once each. With the stage
//     rule off, the rows the GHL pings read (pingReasons) instead.
//   - Machine: every tick, a new kind of app error, or a job whose last run
//     failed, once each.
//   - Daily: the morning numbers and the evening loose ends, once a day each
//     (daily-gate.js).
//
// One post per thing: the claim is written to the job cursor BEFORE the post,
// so a second loop, a hand run or a restart finds it taken. A post that fails
// keeps its claim (a message is a nicety, not a duty) and is a durable error;
// Slack's rate limit gives the claim back and stops the run.
//
// Never texts anyone. Off unless saved.slack is on with a bot token and the
// stream has a channel. Ids, house and first name only — never a phone, an
// email or what anyone wrote.

import { store as defaultStore } from "./store.js";
import { recordError, scrubMessage } from "./app-errors.js";
import { claimDailyRun, closeDailyRun, pacificDay } from "./daily-gate.js";
import { CURSOR_NAME as OUTREACH_CURSOR, missedDayFor } from "./outreach-sweep.js";
import { pingReasons } from "./shared/hand-off.js";
import { pingClaimKey } from "./shared/ghl-pings.js";
import { buildDigest } from "./shared/digest.js";
import { lineJobs, errorsByArea, passedUnpriced } from "./shared/line.js";
import { waitsOnRetry, retryHoldFrom } from "./shared/underwrite-retry.js";
import { errorIsStopper, stopperKindOfError, jobIsStopper, stopperText, keyTroubles, normalizeKeyHealth, KEY_HEALTH_CURSOR, KEY_HEALTH_HOUR, MACHINE_TROUBLE_CURSOR } from "./shared/machine-health.js";
import { jobSwitches } from "./job-switches.js";
import { readYesterdaySpend } from "./ai-spend.js";
import { addressKey, sameStreetLoose, parseUsAddress } from "./shared/us-address.js";
import { houseKey, houseRowFor } from "./shared/current-offer.js";
import { passedOnHouse, TIER_ONE_OUT_EVENTS } from "./shared/tier-one.js";
import { raisedHouses, sameRaisedHouse, HOUSE_EVENT_TYPES } from "./shared/ghl-stages.js";
import { getContact } from "./ghl.js";
import { contactName } from "./contact-record.js";
import { normalizeGhlStages } from "./shared/ghl-stages.js";
import { offerStageAt } from "./shared/offer-stage.js";
import { NEEDS_MATT_CURSOR, engineKeeps, engineNumber } from "./shared/needs-matt.js";
import { engineNumberFor } from "./price-v2.js";
import { normalizeConversationAi } from "./shared/conversation-ai.js";
import { effectiveStatus } from "./shared/offer-status.js";
import {
  acquisitionStatus, dispositionStatus, houseStatus, withStatus, legacyThreadKey, fullName, normalizeSlack, slackOn, streamOn, routeEvent, threadKeyFor, foldBlasts, renderEvent, renderBlasts, renderPing, renderNeed,
  renderError, renderJobFailed, renderJobLate, renderKeyTrouble, renderMorning, renderEvening, morningCounts, slackClaimKey, firstName, passesToday,
  SLACK_EVENT_TYPES, MORNING_EVENT_TYPES, SLACK_STREAMS, SLACK_STREAM_LABEL,
} from "./shared/slack-notify.js";

export const CURSOR_NAME = "slack";
export const PINGS_CURSOR = "slackPings";
export const MORNING_CURSOR = "slackMorning";
export const EVENING_CURSOR = "slackEvening";
export const MAX_PER_RUN = 30;
export const STALE_RUN_MS = 10 * 60 * 1000;
// How far back the event sweep reads. A claim is kept a while past it, so an
// event can't come round again as the window slides.
const LOOKBACK_MS = 6 * 3600 * 1000;
// A backfill (by hand, POST /slack/run { since }) reads at most this far back.
const BACKFILL_MAX_MS = 48 * 3600 * 1000;
const CLAIM_KEEP_MS = 2 * 86400000;
const THREAD_KEEP_MS = 90 * 86400000;
const PING_KEEP_MS = 60 * 86400000;
const SUMMARY_MAX_AGE_MS = 3 * 86400000;
const iso = (ms) => new Date(ms).toISOString();
const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };
// pacificDay, the Pacific calendar date ("2026-11-09"), is daily-gate.js's, imported above.
// The nightly audit's cursor (conversation-audit.js CURSOR_NAME): its last run
// carries the night's leak count. Named here, not imported, to keep the audit's
// whole import tree out of the Slack runner.
const AUDIT_CURSOR = "conversationAudit";

/* ---------- Slack's Web API ---------- */

/**
 * slackApi(token, method, body, { timeoutMs }) → Slack's reply. Throws on !ok
 * with err.slack (Slack's error code) and err.retryAfter on a rate limit.
 *
 * Gives up after SLACK_TIMEOUT_MS (2026-11-09): a Slack that hangs held the
 * tick's slack job, and the jobs after it, for as long as it hung.
 */
export const SLACK_TIMEOUT_MS = 15000;
export async function slackApi(token, method, body = {}, { timeoutMs = SLACK_TIMEOUT_MS } = {}) {
  const r = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 429 || !r.ok || !j?.ok) {
    const code = r.status === 429 ? "rate_limited" : j?.error || `http_${r.status}`;
    const err = new Error(`slack ${method}: ${code}`);
    err.slack = code;
    if (code === "rate_limited") err.retryAfter = Number(r.headers?.get?.("retry-after")) || 30;
    throw err;
  }
  return j;
}

const post = (token, channel, msg, extra = {}) => slackApi(token, "chat.postMessage", { channel, text: msg.text, blocks: msg.blocks, unfurl_links: false, unfurl_media: false, ...extra });
const edit = (token, channel, ts, msg) => slackApi(token, "chat.update", { channel, ts, text: msg.text, blocks: msg.blocks });

/* ---------- cursors ---------- */

async function readDoc(store, locationId, name) {
  const cur = await store.getJobCursor?.(locationId, name).catch(() => null);
  return cur?.doc || {};
}
async function patchCursor(store, locationId, name, patch) {
  const doc = await readDoc(store, locationId, name);
  await store.setJobCursor?.(locationId, name, { at: iso(Date.now()), doc: { ...doc, ...patch } }).catch(() => {});
}
const prune = (map = {}, keepMs, now, at = (v) => v) => Object.fromEntries(Object.entries(map || {}).filter(([, v]) => { const t = ms(at(v)); return t != null && now - t < keepMs; }));

/* ---------- who and which house, for the words ---------- */

// The contact's name, the house's live offer, the latest summary. One read
// per contact per run; any of it may be missing. A name the record doesn't
// have is read from GHL, when there's a client to read it with.
function contextReader({ store, locationId, cfg, now, client = null }) {
  const cache = new Map();
  return async (ev) => {
    const id = ev?.contactId;
    if (!id) return { appUrl: cfg.appUrl, appLink: cfg.appLink, locationId, mattUserId: cfg.mattUserId };
    if (!cache.has(id)) {
      cache.set(id, (async () => {
        const [profile, offers, summaries] = await Promise.all([
          store.getContactProfile?.(locationId, id).catch(() => null),
          store.listOffers?.(locationId, { contactId: id, limit: 20, lean: true }).catch(() => []),
          store.listContactEvents?.(locationId, id, { types: ["text_summary"], limit: 5 }).catch(() => []),
        ]);
        const latest = (summaries || []).filter((e) => e?.data?.summary).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
        const fresh = latest && now - (ms(latest.at) ?? 0) < SUMMARY_MAX_AGE_MS ? latest.data.summary : "";
        let name = profile?.name || "";
        if (!name && client) name = contactName(await getContact(client, id).catch(() => null));
        return { name: firstName(name), full: fullName(name), offers: offers || [], summary: fresh };
      })());
    }
    const c = await cache.get(id);
    const house = addressKey(ev.address || "");
    const offer = (ev.offerId && c.offers.find((o) => o.id === ev.offerId))
      || (house && c.offers.find((o) => addressKey(o.address || "") === house))
      || (!ev.address ? c.offers.slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0] : null)
      || null;
    return {
      appUrl: cfg.appUrl, appLink: cfg.appLink, locationId, mattUserId: cfg.mattUserId, firstName: c.name, fullName: c.full, summary: c.summary,
      address: ev.address || offer?.address || "", offerId: ev.offerId || offer?.id || null,
      ours: Number(offer?.cashAmount) > 0 ? Number(offer.cashAmount) : null,
    };
  };
}

/* ---------- events: every minute ---------- */

/**
 * runSlackEvents({ store, locationId, saved, now, dryRun, since, max, paceMs }) → { posted, skipped, failed, error }
 *
 * The first run after Slack is switched on only marks where it starts: no
 * history is posted. A backfill passes `since` (at most 48 hours back) to
 * post what happened before that; the claims keep it from posting anything
 * twice. `max` posts a run, `paceMs` between posts (Slack's rate limit).
 */
export async function runSlackEvents({ store = defaultStore, locationId, client = null, saved = {}, now = Date.now(), dryRun = false, since = null, max = MAX_PER_RUN, paceMs = 0, refresh = false } = {}) {
  const cfg = normalizeSlack(saved?.slack);
  const token = String(saved?.slackBotToken || "").trim();
  const out = { dryRun, startedAt: iso(now), finishedAt: null, read: 0, posted: [], skipped: 0, failed: [], statuses: [], error: null };
  const done = () => { out.finishedAt = iso(Date.now()); return out; };
  if (!slackOn(cfg, token)) { out.error = "off: switch Slack on and paste the bot token in Settings"; return done(); }

  const doc = await readDoc(store, locationId, CURSOR_NAME);
  const backfillFrom = ms(since);
  if (!doc.since && backfillFrom == null) {
    if (!dryRun) await patchCursor(store, locationId, CURSOR_NAME, { since: iso(now), posted: {}, threads: {} });
    out.error = "started: events from now on";
    return done();
  }
  const from = backfillFrom != null
    ? iso(Math.max(backfillFrom, now - BACKFILL_MAX_MS))
    : iso(Math.max(ms(doc.since) ?? 0, now - LOOKBACK_MS));
  const events = (await store.listContactEventsSince(locationId, from, { types: SLACK_EVENT_TYPES, limit: 3000 }).catch(() => []))
    .slice().sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  out.read = events.length;
  let posted = prune(doc.posted, CLAIM_KEEP_MS, now);
  let threads = prune(doc.threads, THREAD_KEEP_MS, now, (v) => v?.at);

  // What's owed, oldest first: one item per event per stream, and one per
  // deal for the buyer texts of a wave.
  const items = [];
  // A route with its own claim (an owner's texts in one day) is one post: the
  // first event this run carries the others' keys, so all are claimed together.
  const byClaim = new Map();
  for (const e of events) {
    if (e.type === "blast_sent") continue;
    for (const route of routeEvent(e)) {
      if (!streamOn(cfg, route.stream)) continue;
      const key = slackClaimKey("ev", `${e.id}:${route.stream}`);
      if (route.claim) {
        const shared = slackClaimKey("ev", `${route.claim}:${route.stream}`);
        if (posted[key] || posted[shared]) continue;
        const it = byClaim.get(shared);
        if (it) { it.keys.push(key); continue; }
        const fresh = { keys: [shared, key], ev: e, route };
        byClaim.set(shared, fresh);
        items.push(fresh);
        continue;
      }
      if (!posted[key]) items.push({ keys: [key], ev: e, route });
      // A backfill with `refresh` re-renders the posts that opened a thread
      // (a new format, 2026-10-25), editing them in place.
      else if (refresh && route.opensOnly) items.push({ keys: [key], ev: e, route, refresh: true });
    }
  }
  if (streamOn(cfg, "dispositions")) {
    const unclaimed = events.filter((e) => e.type === "blast_sent" && !posted[slackClaimKey("ev", `${e.id}:dispositions`)]);
    for (const g of foldBlasts(unclaimed)) {
      items.push({ keys: g.ids.map((id) => slackClaimKey("ev", `${id}:dispositions`)), blasts: g,
        ev: { type: "blast_sent", offerId: g.offerId, address: g.address, at: g.at }, route: { stream: "dispositions", kind: "waves", thread: "deal" } });
    }
    items.sort((a, b) => String(a.ev.at).localeCompare(String(b.ev.at)));
  }

  const ctxFor = contextReader({ store, locationId, cfg, now, client });
  const refreshed = new Set();
  // Threads whose house or deal may have changed status this run.
  const dirty = new Set();
  const touch = (it, tk) => { if (tk && STATUS_STREAMS.has(it.route.stream) && threads[tk]) dirty.add(tk); };
  // What a new thread remembers, so its status can be kept on it later.
  const opener = (it, tk, ctx, msg) => ({
    stream: it.route.stream, contactId: it.ev.contactId || null, text: msg.text, blocks: msg.blocks,
    address: it.ev.address || ctx.address || "",
    offerId: String(tk).startsWith("deal:") ? String(tk).slice(5) : it.ev.offerId || ctx.offerId || null,
  });
  // A house's thread: its key now, else the key it had before (the whole
  // address), else a thread on the same house spelled loosely.
  const threadFor = (route, ev, ctx) => {
    const tk = threadKeyFor(route, ev, ctx);
    if (!tk || route.thread !== "house" || threads[tk]) return tk;
    const legacy = legacyThreadKey(route, ev, ctx);
    if (legacy && threads[legacy]) return legacy;
    const addr = ev.address || ctx.address || "";
    const prefix = `house:${route.stream}:`;
    const hit = addr && Object.entries(threads).find(([k, v]) => k.startsWith(prefix) && v?.address && sameStreetLoose(v.address, addr));
    return hit ? hit[0] : tk;
  };
  for (const it of items) {
    if (out.posted.length >= max) { out.skipped++; out.more = true; continue; }
    const ctx = await ctxFor(it.ev);
    const channel = cfg.channels[it.route.stream];
    const tk = threadFor(it.route, it.ev, ctx);
    const th = tk && threads[tk]?.channel === channel ? threads[tk] : null;
    // Another agent raising a house already in the channel: one line in its
    // thread, once per agent, not a second post.
    if (it.route.opensOnly && th && it.ev.contactId && th.contactId && it.ev.contactId !== th.contactId && !(th.also || []).includes(it.ev.contactId) && !it.refresh) {
      it.route = { ...it.route, kind: "tier1_also", opensOnly: false };
      it.also = true;
    }
    const msg = it.blasts ? renderBlasts(it.blasts, ctx) : renderEvent(it.route, it.ev, ctx);
    const row = { stream: it.route.stream, kind: it.route.kind, contactId: it.ev.contactId || null, type: it.ev.type };
    if (it.refresh) {
      if (!th || th.ts === "dry-run" || refreshed.has(tk)) { out.skipped++; continue; }
      refreshed.add(tk);
      if (dryRun) { out.posted.push({ ...row, status: "would refresh", house: String(ctx.address || it.ev.address || "").split(",")[0] }); continue; }
      if (paceMs > 0 && out.posted.length) await new Promise((r) => setTimeout(r, paceMs));
      try {
        await edit(token, channel, th.ts, msg);
        // The edit took the Status line off: the status pass puts it back.
        const o = opener(it, tk, ctx, msg);
        threads = { ...threads, [tk]: { ...th, ...o, offerId: th.offerId || o.offerId, statusLabel: null } };
        touch(it, tk);
        out.posted.push({ ...row, status: "refreshed" });
      } catch (e) {
        if (e?.slack === "rate_limited") { out.error = "rate limited: the rest next run"; break; }
        out.failed.push({ ...row, error: scrubMessage(e).slice(0, 160) });
      }
      continue;
    }
    // Nothing to reply to, or a house already open, or only its status to
    // look at: claimed and let go, so it isn't weighed again.
    if ((it.route.replyOnly && !th) || (it.route.opensOnly && th) || it.route.statusOnly) {
      out.skipped++;
      if (!dryRun) { for (const k of it.keys) posted[k] = iso(now); if (th) touch(it, tk); }
      continue;
    }
    if (dryRun) {
      // What this run would open, so the preview threads like the real one.
      if (tk && !th) threads = { ...threads, [tk]: { ts: "dry-run", channel, at: iso(now) } };
      out.posted.push({ ...row, status: th ? (it.route.update ? "would edit" : "would reply") : "would post", house: String(ctx.address || it.ev.address || "").split(",")[0] });
      continue;
    }
    if (paceMs > 0 && out.posted.length) await new Promise((r) => setTimeout(r, paceMs));

    // Claim first.
    const at = iso(now);
    for (const k of it.keys) posted[k] = at;
    await patchCursor(store, locationId, CURSOR_NAME, { posted });
    try {
      let ts = th?.ts || null;
      if (it.route.update && th) await edit(token, channel, th.ts, msg);
      else if (th && it.route.thread !== "run") await post(token, channel, msg, { thread_ts: th.ts, ...(it.route.broadcast ? { reply_broadcast: true } : {}) });
      else ts = (await post(token, channel, msg))?.ts || null;
      if (tk && ts) {
        const base = th || opener(it, tk, ctx, msg);
        threads = { ...threads, [tk]: { ...base, ts, channel, at, ...(it.also ? { also: [...(base.also || []), it.ev.contactId] } : {}) } };
        await patchCursor(store, locationId, CURSOR_NAME, { threads });
      }
      touch(it, tk);
      out.posted.push({ ...row, status: th ? (it.route.update ? "edited" : "replied") : "posted" });
    } catch (e) {
      if (e?.slack === "rate_limited") {
        for (const k of it.keys) delete posted[k];
        await patchCursor(store, locationId, CURSOR_NAME, { posted });
        out.error = `rate limited: the rest next run`;
        break;
      }
      const error = scrubMessage(e).slice(0, 160);
      await recordError(store, { locationId, area: "slack", err: e, context: { contactId: row.contactId, stage: `${row.stream}:${row.kind}` } });
      out.failed.push({ ...row, error });
    }
  }
  if (!dryRun) await patchCursor(store, locationId, CURSOR_NAME, { posted });
  if (!dryRun && dirty.size) {
    threads = await syncStatuses({ store, locationId, token, threads, keys: [...dirty], out, paceMs, now });
    await patchCursor(store, locationId, CURSOR_NAME, { threads });
  }
  return done();
}

/* ---------- status: one emoji per house and per deal ---------- */

const STATUS_STREAMS = new Set(["acquisitions", "dispositions"]);
const SCOPE_ERRORS = new Set(["missing_scope", "not_allowed_token_type"]);

// A house's offers across every agent (house number + street, give or take
// the suffix), in full: resolveHouse reads sends, pins and deals. A thread
// that never stored its address is matched on its key. One book read a run.
function houseReader({ store, locationId }) {
  let book = null;
  return async (addr, keyPart = "") => {
    if (!addr && !keyPart) return [];
    book = book || await store.listOffers(locationId, { limit: 3000, lean: true }).catch(() => []);
    const key = addr ? houseKey(addr) : keyPart;
    const on = (o) => o?.address && (houseKey(o.address) === key || addressKey(o.address) === key || (addr && sameStreetLoose(o.address, addr)));
    const ids = (book || []).filter(on).map((o) => o.id).slice(0, 20);
    return (await Promise.all(ids.map((id) => store.getOffer?.(id).catch(() => null)))).filter((o) => o && (!o.locationId || o.locationId === locationId));
  };
}

// A Tier 1 house with no offer row of ours (2026-10-26: seven posts said
// nothing because nothing priced them). In turn:
//   1. the agent's own raise of it (shared/ghl-stages.js raisedHouses): still
//      open, or closed and why — turnkey, they passed, gone, a Tier 1 pass;
//   2. the Tier 1 list's record (passed, taken off, added back);
//   3. the agent's one house in the app — only for a post that can't name its
//      house (no house number) or whose draft is gone: a draft renamed or
//      replaced since. A numbered house never borrows another's status.
// One location-wide read of the house events a run.
const DAY = 86400000;
const firstUp = (t) => String(t || "").replace(/^./, (c) => c.toUpperCase());
function raisedReader({ store, locationId, now = Date.now() }) {
  let events = null;
  let book = null;
  const load = async () => {
    events = events || await store.listContactEventsSince(locationId, iso(now - 60 * DAY), { types: [...HOUSE_EVENT_TYPES, "tier1_added", "ghl_stage_moved"], limit: 10000 }).catch(() => []);
    return events || [];
  };
  const onHouse = (a, addr, keyPart) => Boolean(a) && (addr
    ? sameRaisedHouse(a, addr) || houseKey(a) === houseKey(addr)
    : houseKey(a) === keyPart || addressKey(a) === keyPart);
  return async ({ addr = "", keyPart = "", contacts = [], lostOffer = false } = {}) => {
    if (!addr && !keyPart) return null;
    const evs = await load();
    const mine = evs.filter((e) => onHouse(e.address, addr, keyPart));
    const who = [...new Set([...contacts, ...mine.map((e) => e.contactId)].filter(Boolean))];
    let open = false;
    let closed = null;
    for (const c of who) {
      const theirs = evs.filter((e) => e.contactId === c && HOUSE_EVENT_TYPES.includes(e.type));
      const h = raisedHouses({ events: theirs, offers: [], now, staleDays: 3650 }).find((x) => onHouse(x.address, addr, keyPart));
      if (!h) continue;
      if (h.open) open = true;
      else if (!closed || String(h.at) > String(closed.at)) closed = h;
    }
    if (open) return { status: null, via: "raised, still open" };
    if (closed) return { status: { key: "passed", emoji: "x", label: firstUp(String(closed.why || "closed").replace(/^[^:]*:\s*/, "")), at: closed.at }, via: "raised, closed" };
    const list = mine.filter((e) => TIER_ONE_OUT_EVENTS.includes(e.type) || e.type === "tier1_added");
    const out = list.length ? passedOnHouse({ offers: [], events: list, address: addr || list[0].address }) : null;
    if (out) return { status: { key: "passed", emoji: "x", label: "Passed from Tier 1", at: out.at }, via: "tier 1 list" };
    const noNumber = addr ? !parseUsAddress(addr).houseNo : !/^\d/.test(keyPart);
    if (who.length === 1 && (noNumber || lostOffer)) {
      book = book || await store.listOffers(locationId, { limit: 3000, lean: true }).catch(() => []);
      const ids = (book || []).filter((o) => o?.contactId === who[0]).map((o) => o.id).slice(0, 20);
      const full = (await Promise.all(ids.map((id) => store.getOffer?.(id).catch(() => null)))).filter((o) => o && (!o.locationId || o.locationId === locationId));
      const row = houseRowFor(full, { contactId: who[0] });
      if (row) return { status: acquisitionStatus(row) && { ...acquisitionStatus(row), offer: row }, via: "the agent's one house" };
    }
    return list.length ? { status: null, via: "tier 1 list" } : null;
  };
}

/**
 * statusOf({ tk, th, store, locationId, offersOnHouse, raised }) → { stream, offerId, offer, status, rows, known, via }
 *
 * What the app says a thread's house or deal is now. A house with no offer
 * row is read from the agent's raise of it (raisedReader). `known` is false
 * when the app has nothing to say it from.
 */
async function statusOf({ tk, th, store, locationId, offersOnHouse, raised = null }) {
  const isDeal = String(tk).startsWith("deal:");
  const stream = th.stream || (isDeal ? "dispositions" : "acquisitions");
  const offerId = th.offerId || (isDeal ? String(tk).slice(5) : null);
  const own = offerId ? await store.getOffer?.(offerId).catch(() => null) : null;
  const offer = own && (!own.locationId || own.locationId === locationId) ? own : null;
  if (stream === "dispositions") return { stream, offerId, offer, status: offer ? dispositionStatus(offer) : null, rows: offer ? [offer] : [], known: Boolean(offer), via: "the deal" };
  const keyPart = String(tk).startsWith(`house:${stream}:`) ? String(tk).slice(`house:${stream}:`.length) : "";
  const rows = await offersOnHouse(th.address || offer?.address || "", keyPart);
  if (rows.length || offer) return { stream, offerId, offer, status: rows.length ? houseStatus(rows) : acquisitionStatus(offer), rows, known: true, via: "offers on the house" };
  const r = raised ? await raised({ addr: th.address || "", keyPart, contacts: [th.contactId, ...(th.also || [])].filter(Boolean), lostOffer: Boolean(offerId && !offer) }) : null;
  return { stream, offerId, offer: null, status: r?.status || null, rows, known: Boolean(r), via: r?.via || null };
}

/**
 * syncStatuses({ store, locationId, token, threads, keys, out, paceMs, force }) → threads
 *
 * For each thread, the offer's status now (shared/slack-notify.js
 * acquisitionStatus / dispositionStatus): the bot's one reaction on the
 * opening post is swapped to match, and the post's Status line rewritten.
 * Nothing changes when the status hasn't, unless `force` (the reconcile by
 * hand), which puts the reaction and the line back whatever was remembered.
 * Without reactions:write the Status line still moves and out.statusError
 * says what to add.
 */
async function syncStatuses({ store, locationId, token, threads, keys, out, paceMs = 0, force = false, now = Date.now() }) {
  let next = { ...threads };
  let reactions = true;
  const offersOnHouse = houseReader({ store, locationId });
  const raised = raisedReader({ store, locationId, now });
  for (const tk of keys) {
    const th = next[tk];
    if (!th?.ts || th.ts === "dry-run") continue;
    const { stream, offerId, offer, status, known } = await statusOf({ tk, th, store, locationId, offersOnHouse, raised });
    if (!known) continue;
    const emoji = status?.emoji || null;
    const label = status?.label || null;
    if (!force && emoji === (th.statusEmoji ?? null) && label === (th.statusLabel ?? null)) continue;
    if (paceMs > 0 && out.statuses.length) await new Promise((r) => setTimeout(r, paceMs));
    const upd = { ...th, stream, offerId };
    try {
      if (reactions && (force || emoji !== (th.statusEmoji ?? null))) {
        if (th.statusEmoji && th.statusEmoji !== emoji) {
          await slackApi(token, "reactions.remove", { channel: th.channel, timestamp: th.ts, name: th.statusEmoji })
            .catch((e) => { if (!["no_reaction", "message_not_found"].includes(e?.slack)) throw e; });
        }
        if (emoji) {
          await slackApi(token, "reactions.add", { channel: th.channel, timestamp: th.ts, name: emoji })
            .catch((e) => { if (e?.slack !== "already_reacted") throw e; });
        }
        upd.statusEmoji = emoji;
      }
    } catch (e) {
      if (SCOPE_ERRORS.has(e?.slack)) { reactions = false; out.statusError = "add the reactions:write scope to the Slack app and reinstall it"; }
      else if (e?.slack === "rate_limited") break;
      else out.failed.push({ stream, kind: "status", error: scrubMessage(e).slice(0, 160) });
    }
    if (th.blocks) {
      try {
        await edit(token, th.channel, th.ts, { text: th.text, blocks: withStatus(th.blocks, status, status?.at || offerStageAt(status?.offer || offer)) });
        upd.statusLabel = label;
      } catch (e) {
        if (e?.slack === "rate_limited") { next = { ...next, [tk]: upd }; break; }
        out.failed.push({ stream, kind: "status", error: scrubMessage(e).slice(0, 160) });
      }
    } else upd.statusLabel = label;
    next = { ...next, [tk]: upd };
    out.statuses.push({ stream, status: status?.key || "none", reacted: upd.statusEmoji === emoji });
  }
  return next;
}

/* ---------- the reconcile: every post against the app ---------- */

/**
 * reconcileSlack({ store, locationId, saved, dryRun, force, paceMs }) → { checked, rows, statuses, failed, statusError }
 *
 * Matt, 2026-10-26: "some of my Slack conversations aren't getting tagged
 * … go through all of our Slack messages and make sure they're reconciled
 * with the application." The minute loop moves a status when an event about
 * the house reaches it; a status that moved with no event it could tie to
 * the thread stayed wrong. This reads every remembered house and deal post,
 * asks the app, and fixes what differs. It runs every tick; by hand,
 * `dryRun` (the default) lists each post with what Slack shows and what the
 * app says, and `force` puts every reaction and Status line back.
 */
export async function reconcileSlack({ store = defaultStore, locationId, saved = {}, dryRun = true, force = false, paceMs = 0, now = Date.now() } = {}) {
  const cfg = normalizeSlack(saved?.slack);
  const token = String(saved?.slackBotToken || "").trim();
  const out = { dryRun, startedAt: iso(now), finishedAt: null, checked: 0, rows: [], posted: [], statuses: [], failed: [], error: null };
  const done = () => { out.finishedAt = iso(Date.now()); return out; };
  if (!slackOn(cfg, token)) { out.error = "off"; return done(); }
  const doc = await readDoc(store, locationId, CURSOR_NAME);
  const threads = doc.threads || {};
  const keys = Object.keys(threads).filter((k) => k.startsWith("house:acquisitions:") || k.startsWith("deal:"))
    .filter((k) => threads[k]?.ts && threads[k].ts !== "dry-run" && (!threads[k].channel || threads[k].channel === cfg.channels[threads[k].stream || (k.startsWith("deal:") ? "dispositions" : "acquisitions")]));
  out.checked = keys.length;
  if (dryRun) {
    const offersOnHouse = houseReader({ store, locationId });
    const raised = raisedReader({ store, locationId, now });
    for (const tk of keys) {
      const th = threads[tk];
      const { stream, status, rows, known, via } = await statusOf({ tk, th, store, locationId, offersOnHouse, raised });
      const shows = { emoji: th.statusEmoji || null, label: th.statusLabel || null };
      const app = { emoji: status?.emoji || null, label: status?.label || null };
      out.rows.push({
        stream, house: String(th.address || "").split(",")[0] || tk.split(":").pop(),
        shows, app, change: known && (shows.emoji !== app.emoji || shows.label !== app.label),
        offers: rows.map((o) => `${o.status || "?"}${o.hot && !o.hot.off ? "+hot" : ""}${o.deal ? `+deal:${o.deal.stage}` : ""}`),
        via, ...(known ? {} : { note: "nothing in the app on this house" }),
        ...(th.blocks ? {} : { noStatusLine: true }),
      });
    }
    return done();
  }
  const next = await syncStatuses({ store, locationId, token, threads, keys, out, paceMs, force, now });
  await patchCursor(store, locationId, CURSOR_NAME, { threads: next });
  return done();
}

/* ---------- needs Matt and the machine: every tick ---------- */

/**
 * runSlackPings({ store, locationId, saved, deps, now, dryRun }) → { posted, skipped, failed }
 *
 * Needs Matt is the list needs-matt.js keeps (it runs first on the tick):
 * the same things GHL's Needs Matt stage holds, said the same way.
 *
 *   deps.pipelineFor  routes/dashboard.js router.pipelineFor — only with the
 *                     stage rule off, for the rows the GHL pings read
 */
export async function runSlackPings({ store = defaultStore, locationId, saved = {}, deps = {}, now = Date.now(), dryRun = false } = {}) {
  const cfg = normalizeSlack(saved?.slack);
  const token = String(saved?.slackBotToken || "").trim();
  const out = { dryRun, startedAt: iso(now), finishedAt: null, posted: [], skipped: 0, failed: [], error: null };
  const done = () => { out.finishedAt = iso(Date.now()); return out; };
  if (!slackOn(cfg, token)) { out.error = "off"; return done(); }
  const doc = await readDoc(store, locationId, PINGS_CURSOR);
  let claimed = prune(doc.claimed, PING_KEEP_MS, now);

  const owed = [];
  if (streamOn(cfg, "needsMatt") && normalizeGhlStages(saved?.ghlStages).mode === "on") {
    const list = await readDoc(store, locationId, NEEDS_MATT_CURSOR);
    for (const [contactId, v] of Object.entries(list.needs || {})) {
      if (!v?.key) continue;
      const key = slackClaimKey("need", v.key);
      if (!claimed[key]) owed.push({ key, stream: "needsMatt", contactId, kind: v.kind, msg: renderNeed({ ...v, contactId }, { ...cfg, locationId }) });
    }
  } else if (streamOn(cfg, "needsMatt") && typeof deps.pipelineFor === "function") {
    const read = await deps.pipelineFor({ locationId, client: deps.client, now });
    for (const r of pingReasons(read.deskAll?.rows || read.desk?.rows || [], { drafts: read.drafts || [], offers: read.offers || [] })) {
      const key = slackClaimKey("ping", pingClaimKey(r));
      if (!claimed[key]) owed.push({ key, stream: "needsMatt", contactId: r.contactId || null, kind: r.kind, msg: renderPing(r, { ...cfg, locationId }) });
    }
  }
  if (streamOn(cfg, "machine")) {
    const today = pacificDay(now);
    // Business-stopping failures (shared/machine-health.js, 2026-11-23 audit
    // AH-6) @mention Matt, once a Pacific day while they last; the strip on
    // Offers and Deals reads the same list off its own small cursor.
    const mention = { mention: true, mattUserId: cfg.mattUserId };
    // The @Matt lines wait for his morning (the key check's first hour): one
    // that turns up overnight is posted at 7, not at 2am. The strip has it now.
    const mattAwake = pacificHour(now) >= KEY_HEALTH_HOUR;
    const stoppers = [];
    const errors = await store.listAppErrorsSince?.(locationId, iso(now - 86400000), { limit: 100 }).catch(() => []) || [];
    for (const e of errors) {
      // A Slack error told to Slack goes nowhere useful; it's on the switchboard.
      if (e?.area === "slack" || !e?.fingerprint) continue;
      if (errorIsStopper(e, { now })) {
        stoppers.push({ id: `err:${e.fingerprint}`, text: stopperText("error", e), since: e.firstAt || e.lastAt || null });
        const key = slackClaimKey("stop", `err:${e.fingerprint}:${today}`);
        const isNew = (ms(e.firstAt) ?? 0) >= now - 86400000;
        if (mattAwake && !claimed[key]) owed.push({ key, stream: "machine", kind: "error", msg: renderError({ ...e, reopenedAt: null }, { ...mention, stillFailing: !isNew }) });
        continue;
      }
      // A stopper's kind that didn't happen today was told on its day: not again as a plain error.
      if (stopperKindOfError(e)) continue;
      // New today, or back today after three quiet days (store.js reopened_at):
      // the comeback is its own claim, so it is told once more.
      const isNew = (ms(e.firstAt) ?? 0) >= now - 86400000;
      const back = !isNew && (ms(e.reopenedAt) ?? 0) >= now - 86400000;
      if (!isNew && !back) continue;
      const key = slackClaimKey("err", back ? `${e.fingerprint}:${e.reopenedAt}` : e.fingerprint);
      if (!claimed[key]) owed.push({ key, stream: "machine", kind: "error", msg: renderError(back ? e : { ...e, reopenedAt: null }) });
    }
    const cursors = await store.listJobCursors?.(locationId).catch(() => []) || [];
    const switches = jobSwitches(saved);
    for (const j of lineJobs(cursors, { now, switches })) {
      // Slack's own job told to Slack goes nowhere useful; the evening post and the Line list it.
      if (j.name === "slack" || !j.lastRunAt) continue;
      if (jobIsStopper(j, switches, { now })) {
        stoppers.push({ id: `job:${j.name}`, text: stopperText("job", j, { now }), since: j.lastRunAt });
        const key = slackClaimKey("stop", `job:${j.name}:${today}`);
        if (mattAwake && !claimed[key]) owed.push({ key, stream: "machine", kind: j.late ? "late" : "job", msg: j.late ? renderJobLate(j, mention) : renderJobFailed(j, mention) });
        continue;
      }
      if (j.failed) {
        // A job that runs every tick says so once a day, not every 15 minutes:
        // the day of the failed run, so a failure that stays on a cursor that
        // stopped moving (its hours ended, or it was switched off) isn't told
        // again each day.
        const key = slackClaimKey("job", j.every === "tick" ? `${j.name}:${pacificDay(ms(j.lastRunAt) ?? now)}` : `${j.name}:${j.lastRunAt}`);
        if (!claimed[key]) owed.push({ key, stream: "machine", kind: "job", msg: renderJobFailed(j) });
      } else if (j.late) {
        // Switched on and stopped: once per stall (its last run is the stall's name).
        const key = slackClaimKey("late", `${j.name}:${j.lastRunAt}`);
        if (!claimed[key]) owed.push({ key, stream: "machine", kind: "late", msg: renderJobLate(j) });
      }
    }
    // A paid key its provider rejects, or Apify's month near its limit
    // (key-health.js, AH-1): @Matt the first day and every day it lasts.
    // Only while the check is on, and from a read in the last day: a key
    // fixed after the check was switched off never @s him again.
    const keys = await store.getJobCursor?.(locationId, KEY_HEALTH_CURSOR).catch(() => null);
    for (const t of keyTroubles(keys?.doc || {}, { now, enabled: normalizeKeyHealth(saved?.keyHealth).enabled })) {
      const key = slackClaimKey("key", `${t.id}:${today}`);
      if (mattAwake && !claimed[key]) owed.push({ key, stream: "machine", kind: t.kind === "usage" ? "key_usage" : "key", msg: renderKeyTrouble(t, cfg) });
    }
    if (!dryRun) await writeTrouble(store, locationId, stoppers, now);
    // A sending day whose outreach sweep opened fewer new agents than
    // outreachAutopilot.minNewAgentsPerDay (outreach-sweep.js emptyDayFor),
    // once a Pacific day, marked on the sweep's cursor as told.
    const sweep = await store.getJobCursor?.(locationId, OUTREACH_CURSOR).catch(() => null);
    // Or no finished run at all by 1pm on a day it's switched on for
    // (outreach-sweep.js missedDayFor, 2026-11-23): the same line, once a day.
    const empty = sweep?.doc?.emptyDay?.day === today ? sweep.doc.emptyDay : missedDayFor(sweep, saved, now);
    if (empty?.day === today && empty.text && sweep?.doc?.lastEmptyAlertDay !== today) {
      const key = slackClaimKey("empty", `${OUTREACH_CURSOR}:${today}`);
      if (!claimed[key]) owed.push({ key, stream: "machine", kind: "empty_day", msg: renderEmptyDay(empty, empty.missed ? cfg.mattUserId : ""), after: () => markEmptyDayTold(store, locationId, today) });
    }
  }

  for (const o of owed) {
    if (out.posted.length >= MAX_PER_RUN) { out.skipped++; continue; }
    const row = { stream: o.stream, kind: o.kind, contactId: o.contactId || null };
    if (dryRun) { out.posted.push({ ...row, status: "would post" }); continue; }
    claimed = { ...claimed, [o.key]: iso(now) };
    await patchCursor(store, locationId, PINGS_CURSOR, { claimed });
    try {
      await post(token, cfg.channels[o.stream], o.msg);
      out.posted.push({ ...row, status: "posted" });
    } catch (e) {
      if (e?.slack === "rate_limited") {
        const { [o.key]: _gone, ...rest } = claimed;
        claimed = rest;
        await patchCursor(store, locationId, PINGS_CURSOR, { claimed });
        out.error = "rate limited: the rest next run";
        break;
      }
      await recordError(store, { locationId, area: "slack", err: e, context: { contactId: row.contactId, stage: `${row.stream}:${row.kind}` } });
      out.failed.push({ ...row, error: scrubMessage(e).slice(0, 160) });
    }
    if (o.after) await o.after();
  }
  return done();
}

// The stoppers this run saw, for the strip on Offers and Deals
// (routes/dashboard.js /machine): written only when the list changed, and
// re-stamped hourly so the strip can tell a fresh read from a stopped one.
async function writeTrouble(store, locationId, stoppers, now) {
  const cur = await store.getJobCursor?.(locationId, MACHINE_TROUBLE_CURSOR).catch(() => null);
  const same = JSON.stringify((cur?.doc?.stoppers || []).map((x) => x.id)) === JSON.stringify(stoppers.map((x) => x.id));
  const age = now - (ms(cur?.doc?.at) ?? 0);
  if (same && age < 30 * 60000) return;
  await store.setJobCursor?.(locationId, MACHINE_TROUBLE_CURSOR, { at: iso(now), doc: { at: iso(now), stoppers: stoppers.slice(0, 10) } }).catch(() => {});
}

// The outreach sweep's short day: its own line of counts and reason words
// (outreach-sweep.js emptyDayFor), which never names a contact.
// A day with no finished run at all stops new-agent outreach: @Matt (2026-11-23).
function renderEmptyDay(e = {}, mattUserId = "") {
  const text = `:warning: ${mattUserId ? `<@${mattUserId}> ` : ""}${String(e.text || "").slice(0, 400)}`;
  return { text: text.slice(0, 150), blocks: [{ type: "section", text: { type: "mrkdwn", text } }] };
}

// Told: the day goes on the sweep's cursor, beside the claim on ours. Its
// `at` is when the day's run was claimed, which the sweep's gate reads, so
// it is left as it was. Not while a sweep (a Run now) is going: its own
// stamps write the same cursor, and writing back a `run` it has since
// cleared would read as a hung run and start the day again. The claim on
// ours still keeps the line to once.
async function markEmptyDayTold(store, locationId, day) {
  const cur = await store.getJobCursor?.(locationId, OUTREACH_CURSOR).catch(() => null);
  if (!cur || cur.doc?.run) return;
  await store.setJobCursor?.(locationId, OUTREACH_CURSOR, { at: cur.at, doc: { ...(cur.doc || {}), lastEmptyAlertDay: day } }).catch(() => {});
}

/* ---------- the day: morning numbers, evening loose ends ---------- */

/**
 * postMorning({ store, locationId, saved, now, client, deps }) → { posted, counts }
 *
 *   deps.pipelineFor  routes/dashboard.js router.pipelineFor: the calls we
 *                     owe are its call_owed rows, one per person (2026-11-09).
 *                     Without it, or when the read fails, the line is left out.
 */
export async function postMorning({ store = defaultStore, locationId, saved = {}, now = Date.now(), client = null, deps = {} } = {}) {
  const cfg = normalizeSlack(saved?.slack);
  const token = String(saved?.slackBotToken || "").trim();
  const since = iso(now - 86400000);
  const events = await store.listContactEventsSince(locationId, since, { types: MORNING_EVENT_TYPES, limit: 20000 }).catch(() => []);
  const counts = morningCounts(events, { since, until: iso(now) });
  const passes = await passesTodayFor({ store, locationId, saved, now });
  if (passes) counts.passesToday = passes;
  if (typeof deps?.pipelineFor === "function") {
    const read = await deps.pipelineFor({ locationId, client, now }).catch(() => null);
    if (read) counts.callsOwed = new Set((read.shownActions || []).filter((a) => a?.kind === "call_owed" && a.contactId).map((a) => a.contactId)).size;
  }
  // Yesterday's AI spend, from the ledger (ai-spend.js); none, no line.
  const aiSpend = await readYesterdaySpend(store, { now }).catch(() => null);
  await post(token, cfg.channels.daily, renderMorning({ ...counts, aiSpend }, { ...cfg, locationId, dayLabel: "the last 24 hours" }));
  return { posted: true, counts };
}

// The most due cards read back per post: a cursor left over from a runner
// that's since been switched off is not walked in full.
const PASSES_READ_MAX = 40;

/**
 * passesTodayFor({ store, locationId, saved, now }) → { count, houses: [{ street, engine?, grade? }] } | null
 *
 * The houses the Needs Matt runner passes in the next 24 hours unless Matt
 * prices them (shared/slack-notify.js passesToday, off its cursor): three
 * working days on the stage (weekdays, not the conversationAi offDays) with
 * no number of his. Streets only; the five soonest are named, a grade-C one
 * with the engine's number and grade.
 *
 * Only what the runner will really pass: nothing when it's off (ghlStages
 * mode, or no Needs Matt stage on its last run; the cursor stays behind), and
 * each house re-read the way the runner re-reads it before a pass (a draft
 * nothing went out on, and no grade-A or -B engine number on it: since
 * 2026-11-10 the clock never passes those), so one priced since its last read
 * isn't listed.
 */
export async function passesTodayFor({ store = defaultStore, locationId, saved = {}, now = Date.now() } = {}) {
  if (normalizeGhlStages(saved?.ghlStages).mode !== "on") return null;
  const doc = await readDoc(store, locationId, NEEDS_MATT_CURSOR);
  if (doc.last?.stage === false) return null;
  const offDays = normalizeConversationAi(saved?.conversationAi).autoSend?.offDays || [];
  const due = passesToday(doc.needs, { now, offDays });
  if (!due.length) return null;
  const read = async (f) => { try { return await f(); } catch { return null; } };
  // The runner's own retry hold (needs-matt.js): the same switches, so a
  // card it will pass is listed and one it holds isn't.
  const hold = { ...retryHoldFrom(saved), now };
  const still = [];
  for (const d of due.slice(0, PASSES_READ_MAX)) {
    const offer = await read(() => store.getOffer?.(d.offerId));
    if (!offer || offer.locationId !== locationId || offer.deal || effectiveStatus(offer) !== "draft") continue;
    if ((offer.sends || []).length || offer.floatSentAt) continue;
    const engine = await read(() => engineNumberFor({ store, locationId, offer }));
    if (engineKeeps(engine)) continue;
    // Its underwrite died on a provider's error and waits for its retry (2026-11-23).
    if (waitsOnRetry(offer, hold)) continue;
    still.push({ offer, engine });
  }
  if (!still.length) return null;
  const houses = still.slice(0, 5).map(({ offer, engine }) => ({ street: String(offer.address || "").split(",")[0].trim(),
    ...(engineNumber(engine) ? { engine: engineNumber(engine), grade: engine.grade || "C" } : {}) }));
  return { count: still.length + Math.max(0, due.length - PASSES_READ_MAX), houses };
}

/** postEvening({ store, locationId, saved, now }) → { posted, open } */
export async function postEvening({ store = defaultStore, locationId, saved = {}, now = Date.now() } = {}) {
  const cfg = normalizeSlack(saved?.slack);
  const token = String(saved?.slackBotToken || "").trim();
  const since = iso(now - 86400000);
  // The digest route's own reads (routes/dashboard.js GET /digest).
  const [drafts, events, offers, cursors, errors, audit] = await Promise.all([
    store.listReplyDrafts?.(locationId, { since, limit: 1000 }).catch(() => []),
    store.listContactEventsSince(locationId, since, { types: ["promise_owed", "promise_kept"], limit: 2000 }).catch(() => []),
    store.listOffers(locationId, { limit: 1000, lean: true }).catch(() => []),
    store.listJobCursors?.(locationId).catch(() => []),
    store.listAppErrorsSince?.(locationId, since, { limit: 100 }).catch(() => []),
    store.getJobCursor?.(locationId, AUDIT_CURSOR).catch(() => null),
  ]);
  const digest = buildDigest({ drafts: drafts || [], events: events || [], offers: offers || [], now, hours: 24 });
  // The nightly audit's leak count, as it stood when the audit finished.
  const lastAudit = audit?.doc?.last;
  const leaks = lastAudit?.leaks ? { ...lastAudit.leaks, finishedAt: lastAudit.finishedAt || null } : null;
  const msg = renderEvening(digest, {
    jobs: lineJobs(cursors || [], { now, switches: jobSwitches(saved) }),
    errors: errorsByArea((errors || []).filter((e) => e?.area !== "slack")),
    leaks,
    passedUnpriced: passedUnpriced(offers || [], { since }),
  }, { ...cfg, locationId, now });
  await post(token, cfg.channels.daily, msg);
  return { posted: true, open: (digest.sections || []).reduce((a, s) => a + (s.items?.length || 0), 0) };
}

/* ---------- a line before it happens: what a deal is about to send ---------- */

// Matt stopped four of four promote blasts by hand (2026-10/11), two of them
// on wrong data: nothing said how many texts were queued, when the first one
// went, or at what price. The deal's own events reach Slack a minute later
// through the sweep above; this one line goes at once, while Stop still
// holds everything, and is claimed on its own cursor first.
export const HEADS_UP_CURSOR = "slackHeadsUp";

const usd = (v) => {
  const x = Number(v);
  if (!Number.isFinite(x) || x <= 0) return "";
  const cents = Math.round(x * 100) % 100 !== 0;
  return `$${x.toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 })}`;
};
// pacificDay (the Pacific calendar date, "2026-11-09") is daily-gate.js's, imported above.
/** whenText(iso | ms, now) → "1:23pm", or "Tue 8:00am" when it isn't today in Pacific time. */
export function whenText(at, now = Date.now()) {
  const t = typeof at === "number" ? (Number.isFinite(at) ? at : null) : ms(at);
  if (t == null) return "";
  const clock = new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }).replace(/\s*([AP])M$/i, (_, p) => `${p.toLowerCase()}m`);
  if (pacificDay(t) === pacificDay(now)) return clock;
  const day = new Date(t).toLocaleDateString("en-US", { weekday: "short", timeZone: "America/Los_Angeles" });
  return `${day} ${clock}`;
}
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * promoteHeadsUp({ address, where, rows, scheduled, reason, price, contractPrice,
 *   assignmentFee, feeSource, kindSet, now }) → one line for #dispositions
 *
 * Pure. `rows` are queueBlastDrafts' rows. Says how many texts, when the
 * first goes, to whom and at what buyer price, and flags what was wrong on
 * the deals Matt stopped: a fee filled from the setting, a contract price
 * with cents, no kind of house. Ids and the street only, never a name.
 */
export function promoteHeadsUp({ address = "", where = "who buy in the area", rows = [], scheduled = false, reason = "", price = 0, contractPrice = 0, assignmentFee = 0, feeSource = "", kindSet = true, now = Date.now() } = {}) {
  const made = (rows || []).filter((r) => r?.draftId);
  const going = made.filter((r) => r.status === "scheduled" && r.sendAt);
  const goingTexts = going.filter((r) => r.channel !== "email");
  const waiting = made.filter((r) => r.status !== "scheduled");
  const waitTexts = waiting.filter((r) => r.channel !== "email").length;
  const waitEmails = waiting.length - waitTexts;
  const first = going.map((r) => ms(r.sendAt)).filter((t) => t != null).sort((a, b) => a - b)[0];
  const house = `*${String(address || "").split(",")[0].trim() || "A deal"}*`;

  const contract = Number(contractPrice) > 0 ? `contract ${usd(contractPrice)}` : "no contract price";
  const cents = Number(contractPrice) > 0 && Math.round(Number(contractPrice) * 100) % 100 !== 0;
  const fee = Number(assignmentFee) > 0 ? `${feeSource === "setting" ? "default " : ""}${usd(assignmentFee)} fee` : "no fee";
  const flags = [`${contract} + ${fee}`, ...(cents ? ["the contract price has cents"] : []), ...(kindSet ? [] : ["kind of house not set"])].join("; ");
  const at = usd(price) ? ` at ${usd(price)}` : "";

  const parts = [];
  if (goingTexts.length || going.length) {
    const n = goingTexts.length || going.length;
    parts.push(`${house}: ${plural(n, goingTexts.length ? "text" : "email")} start at ${whenText(first, now)} to buyers ${where}${at} (${flags}). Stop on the deal to hold them.`);
    const held = [waitTexts ? plural(waitTexts, "text") : "", waitEmails ? plural(waitEmails, "email") : ""].filter(Boolean).join(" and ");
    if (held) parts.push(`${held} more wait for you in the outbox.`);
  } else if (waiting.length) {
    const held = [waitTexts ? plural(waitTexts, "text") : "", waitEmails ? plural(waitEmails, "email") : ""].filter(Boolean).join(" and ");
    parts.push(`${house}: ${held} wait in the outbox as drafts for buyers ${where}${at} (${flags})${scheduled || !reason ? "" : `: ${reason}`}.`);
  } else {
    parts.push(`${house}: nothing queued for buyers ${where}${at} (${flags}).`);
  }
  return `:mega: ${parts.join(" ")}`;
}

/**
 * postDispoLine({ store, locationId, saved, key, text, now }) → { posted, why? }
 *
 * One line to the dispositions stream, now (promoteHeadsUp, a re-pick).
 * Claimed under `key` before the post, so the same key never posts twice.
 * Off unless Slack and the dispositions stream are on. Never throws; a post
 * that fails is an app error, without the words.
 */
export async function postDispoLine({ store = defaultStore, locationId, saved = {}, key, text, now = Date.now() } = {}) {
  try {
    const cfg = normalizeSlack(saved?.slack);
    const token = String(saved?.slackBotToken || "").trim();
    if (!slackOn(cfg, token) || !streamOn(cfg, "dispositions")) return { posted: false, why: "off" };
    if (!key || !String(text || "").trim()) return { posted: false, why: "nothing to say" };
    const doc = await readDoc(store, locationId, HEADS_UP_CURSOR);
    const posted = prune(doc.posted, CLAIM_KEEP_MS, now);
    if (posted[key]) return { posted: false, why: "already posted" };
    posted[key] = iso(now);
    await store.setJobCursor?.(locationId, HEADS_UP_CURSOR, { at: iso(now), doc: { ...doc, posted } });
    const mrkdwn = String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    await post(token, cfg.channels.dispositions, { text: String(text).replace(/\*/g, "").slice(0, 300), blocks: [{ type: "section", text: { type: "mrkdwn", text: mrkdwn } }] });
    return { posted: true };
  } catch (e) {
    await recordError(store, { locationId, area: "slack", err: e, context: { stage: "dispositions:heads_up" } }).catch(() => {});
    return { posted: false, why: scrubMessage(e).slice(0, 160) };
  }
}

/* ---------- the test button ---------- */

/** testSlack({ saved }) → { results: [{ stream, channel, ok, error }] } — one hello per channel set, on or off. */
export async function testSlack({ saved = {} } = {}) {
  const cfg = normalizeSlack(saved?.slack);
  const token = String(saved?.slackBotToken || "").trim();
  if (!token) return { results: [], error: "paste the bot token first" };
  const results = [];
  for (const s of SLACK_STREAMS) {
    const channel = cfg.channels[s];
    if (!channel) continue;
    try {
      await post(token, channel, { text: `Shep Flips is connected — this channel gets ${SLACK_STREAM_LABEL[s]}.`, blocks: undefined });
      results.push({ stream: s, channel, ok: true });
    } catch (e) {
      results.push({ stream: s, channel, ok: false, error: e?.slack || scrubMessage(e).slice(0, 120) });
    }
  }
  return { results };
}

/* ---------- the loops ---------- */

const pacificHour = (t) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(new Date(t))) % 24;
const running = new Set();
export function _resetSlack() { running.clear(); }

// What a run did, for the cursor: kinds and ids, not words.
export const summarizeSlack = (r) => ({
  startedAt: r?.startedAt || null, finishedAt: r?.finishedAt || null, error: r?.error || null, read: r?.read ?? null,
  posted: (r?.posted || []).length, skipped: r?.skipped || 0, statuses: (r?.statuses || []).length, statusError: r?.statusError || null,
  failed: (r?.failed || []).map((p) => ({ stream: p.stream, kind: p.kind, error: p.error })),
});

// The audit's gating (conversation-audit.js maybeRunConversationAudit): the
// cursor is stamped before the run, a run that died under a deploy is
// retried once it's stale, one at a time in this broker.
async function gated({ store, locationId, cursorName, now, run, lastKey = "last" }) {
  const key = `${locationId}:${cursorName}`;
  if (running.has(key)) return null;
  const doc = await readDoc(store, locationId, cursorName);
  const started = ms(doc.run?.startedAt);
  if (started != null && now - started < STALE_RUN_MS) return null;
  await patchCursor(store, locationId, cursorName, { run: { startedAt: iso(now) } });
  running.add(key);
  try {
    const r = await run();
    await patchCursor(store, locationId, cursorName, { run: null, [lastKey]: summarizeSlack(r) });
    return r;
  } catch (e) {
    await recordError(store, { locationId, area: "slack", err: e, context: { stage: cursorName } });
    await patchCursor(store, locationId, cursorName, { run: null, [lastKey]: { error: scrubMessage(e).slice(0, 200), finishedAt: iso(Date.now()) } });
    return null;
  } finally {
    running.delete(key);
  }
}

/**
 * runSlackEventsNow(opts) → the run, or { busy: true } — a hand run (a
 * backfill) under the minute loop's own lock, so the two never write the
 * thread map over each other.
 */
export async function runSlackEventsNow({ store = defaultStore, locationId, now = Date.now(), ...opts } = {}) {
  if (opts.dryRun) return runSlackEvents({ store, locationId, now, ...opts });
  const r = await gated({ store, locationId, cursorName: CURSOR_NAME, now, run: () => runSlackEvents({ store, locationId, now, ...opts }) });
  return r || { busy: true, error: "the minute loop is posting: try again in a minute" };
}

/** reconcileSlackNow(opts) → the run, or { busy: true } — a hand reconcile under the minute loop's lock. */
export async function reconcileSlackNow({ store = defaultStore, locationId, now = Date.now(), ...opts } = {}) {
  if (opts.dryRun !== false) return reconcileSlack({ store, locationId, now, ...opts, dryRun: true });
  const r = await gated({ store, locationId, cursorName: CURSOR_NAME, now, lastKey: "reconcile", run: () => reconcileSlack({ store, locationId, now, ...opts, dryRun: false }) });
  return r || { busy: true, error: "the minute loop is posting: try again in a minute" };
}

/** maybeRunSlackEvents({ locationId, client, saved, store, now }) → the run, or null — the minute loop. */
export async function maybeRunSlackEvents({ locationId, client = null, saved = {}, store = defaultStore, now = Date.now() }) {
  if (!slackOn(normalizeSlack(saved?.slack), saved?.slackBotToken)) return null;
  return gated({ store, locationId, cursorName: CURSOR_NAME, now, run: () => runSlackEvents({ store, locationId, client, saved, now }) });
}

/**
 * maybeRunSlack({ client, locationId, saved, store, deps, now }) → { pings, morning, evening } | null
 *
 * Off the 15-minute tick: needs-Matt rows and the machine every tick, the
 * morning numbers from morningHour and the evening loose ends from
 * eveningHour (Pacific), once a day each.
 */
export async function maybeRunSlack({ client, locationId, saved = {}, store = defaultStore, deps = {}, now = Date.now() }) {
  const cfg = normalizeSlack(saved?.slack);
  if (!slackOn(cfg, saved?.slackBotToken)) return null;
  const out = { pings: null, morning: null, evening: null, reconcile: null };
  // Every post against the app, every tick, under the minute loop's lock: a
  // status the minute loop missed is right within 15 minutes.
  if (streamOn(cfg, "acquisitions") || streamOn(cfg, "dispositions")) {
    out.reconcile = await gated({ store, locationId, cursorName: CURSOR_NAME, now, lastKey: "reconcile", run: () => reconcileSlack({ store, locationId, saved, dryRun: false, now }) });
  }
  if (streamOn(cfg, "needsMatt") || streamOn(cfg, "machine")) {
    out.pings = await gated({ store, locationId, cursorName: PINGS_CURSOR, now, run: () => runSlackPings({ store, locationId, saved, deps: { ...deps, client }, now }) });
  }
  if (streamOn(cfg, "daily")) {
    const hourNow = pacificHour(now);
    for (const [name, startHour, fn] of [[MORNING_CURSOR, cfg.morningHour, postMorning], [EVENING_CURSOR, cfg.eveningHour, postEvening]]) {
      const gate = await claimDailyRun({ store, locationId, cursorName: name, now, hourNow, startHour, windowHours: 2, running: running.has(`${locationId}:${name}`) });
      if (!gate.go) continue;
      running.add(`${locationId}:${name}`);
      try {
        const r = await fn({ store, locationId, saved, now, client, deps });
        await closeDailyRun({ store, locationId, cursorName: name, last: { ...r, finishedAt: iso(Date.now()) } });
        out[name === MORNING_CURSOR ? "morning" : "evening"] = r;
      } catch (e) {
        await recordError(store, { locationId, area: "slack", err: e, context: { stage: name } });
        await closeDailyRun({ store, locationId, cursorName: name, failed: true, error: scrubMessage(e) });
      } finally {
        running.delete(`${locationId}:${name}`);
      }
    }
  }
  return out;
}
