// routes/dispo.js — Dispositions: the cash-buyer side of the business. Mirror
// the investor contacts out of GHL into a local index, search that index in
// plain English, edit a buy box back into GHL, match an under-contract deal to
// a ranked shortlist, and tag the shortlist so a GHL workflow blasts it.
//
//   GET    /api/dispo/investors                     the local book + sync status (kept a minute)
//   POST   /api/dispo/sync                          re-pull tagged contacts from GHL
//   GET    /api/dispo/investors/:contactId          one investor + their deal history
//   PUT    /api/dispo/investors/:contactId/buybox   write changed buy-box fields to GHL
//   POST   /api/dispo/investors/:contactId/status   archive / unarchive (local only)
//   POST   /api/dispo/search                        plain-English buy-box search
//   POST   /api/dispo/match                         rank investors against one deal
//   POST   /api/dispo/blast                         bulk-tag a shortlist (dry-run by default)
//   POST   /api/dispo/presell                       a house not yet signed, drafted to the top 3 buyers
//
// GHL stays the source of truth for contacts; the `investors` table is a
// rebuildable search cache. Sync is read-only against GHL and therefore has no
// dry-run gate — the two endpoints that WRITE (buybox, blast) are the guarded
// ones, and blast carries the same double gate as the agent-outreach import.

import { siteFlagsOf } from "../shared/site-check.js";
import { FERRY_ONLY_ZIPS } from "../shared/underwrite-checks.js";
import express from "express";
import { recordEvent, recordEvents, learnFacts, forgetFact, reconcileFromGhl, ensureProfile } from "../contact-record.js";
import { marketsFromTags, regionFor, citySlug, AGENT_BUYER_TAG } from "../shared/dispo-regions.js";
import { resolveParty, matchTagPatterns } from "../conversation-party.js";
import { normalizeConversationAi } from "../shared/conversation-ai.js";
import { scoreBuyer, rankForDeal, dealTarget, engagementFromEvents, ENGAGEMENT_TYPES, pickDealBuyers, leftOffDealBuyers, blastedTo, isManufacturedTarget, isLandTarget, isLuxuryTarget, DEAL_SENT_TYPES, sentTo } from "../shared/buyer-score.js";
import { parseUsAddress } from "../shared/us-address.js";
import { relationshipOf, TALK_EVENT_TYPES } from "../shared/talked-to.js";
import { buyersInPlay } from "../shared/offer-status.js";
import { WA_CITY_COORDS } from "../shared/wa-city-coords.js";
import { purchaseEvents } from "../buyer-import.js";
import { DISPO_IMPORTS_ENABLED, previewCsv, startImport, getImportJob, publicImportJob, cancelImport } from "../dispo-import.js";
import { FACT_KEYS, factsAsCustom, factsEmpty } from "../shared/contact-record.js";
import { buyboxCustom, investorProfileText, refreshInvestorRow, bookVersion, bookChanged } from "../investor-row.js";
import { CURSOR_NAME as BOOK_SYNC_CURSOR } from "../investor-sync.js";
import { cleanRead, fieldsEmpty, lastSaidAt, readSearchText, readsCsv } from "../shared/investor-read.js";
import { startInvestorReads, getReadJob, publicReadJob, planReads, investorReadSettings, CURSOR_NAME as READS_CURSOR } from "../investor-read.js";
import { store } from "../store.js";
import { createMemo, heavyGate, settingsSig } from "../read-memo.js";
import { mapPool } from "../map-pool.js";
import { queueBlastDrafts, dealTextMode, normalizeDispoAutopilot, catchUpDue, blastChannel, blastChannels, resumePulledBack, sampleBlastTexts } from "../dispo-autopilot.js";
import { planBuyerPulse, startBuyerPulse, previewBuyerPulse, getBuyerPulseJob, CURSOR_NAME as PULSE_CURSOR } from "../buyer-pulse.js";
import { runShowingSweep } from "../showing-sweep.js";
import { startLedgerBackfill, getLedgerJob } from "../deal-ledger.js";
import { dealOutreachPaused, outreachPausedReason, spokenForSomeoneElse } from "../shared/offer-status.js";
import {
  searchAllContactsByTags, getContact, updateContact, listLocationTags,
  findOrCreateCustomFieldByKey, customFieldIdKeyMapForDefs, contactCustomRecord,
  addContactTags, scanConversationsByContact, lastInboundByContact,
} from "../ghl.js";
import { bookDnd, optedOutContactIds } from "../opt-out.js";
import { isBlockedBuyer } from "../shared/buyer-pulse.js";
import { callOnlyBuyer, laneBuilder } from "../shared/luxury-buyers.js";
import { allEventsSince } from "../contact-events.js";
import { anthropicErrorToHttp } from "../rehab-scan.js";
import { dealsByOf } from "../shared/contact-email.js";
import { effectiveSettings } from "../shared/offer-calc.js";
import { PRESELL_MIN_BUYERS } from "../shared/pre-contract.js";
import {
  BUYBOX_FIELDS, INVESTOR_FIELD_DEFS, RANK_LIMIT, dealToQuery, addressAreas,
  parseBuyboxQuery, rankInvestors,
} from "../dispo.js";
import {
  applyBuyboxFilters, buyboxIsEmpty, normalizeBuybox, normalizeQuery, queryIsEmpty,
} from "../shared/buybox.js";

const DISPO_BLASTS_ENABLED = process.env.DISPO_BLASTS_ENABLED === "true";
const CARD_SENDS_ENABLED = process.env.CARD_SENDS_ENABLED === "true";
const DISPO_TAG = process.env.DISPO_TAG || "dispo-blast";

// Contacts carrying any of these tags are investors. Overridable per location
// in Settings (dispoTags) — some locations tag their buyers differently.
// dispo-agent-buyer (2026-11-09) is an agent Matt added with Add to buyers:
// in the book, still an agent in their own thread.
const DEFAULT_DISPO_TAGS = ["investor", "investor-active", "investor-stale", "on-deal", AGENT_BUYER_TAG];
// The most buyer records one deal's money lines read (GET /buyers/funding).
const FUNDING_READ_MAX = 60;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Same bands the ranker is told to use, applied to a filter-only score.
const fitFor = (score) => (score >= 70 ? "strong" : score >= 40 ? "possible" : "weak");

// Where a contact stands:
//   replied  — they have answered us at least once (lastRepliedAt holds when)
//   awaiting — we have messaged them and they have never answered
//   never    — no conversation on record at all
//
// Keyed on EVER having replied, not on who sent the last message. The first
// version used last-message direction and it was wrong in the way that matters:
// one bulk send re-stamps every contact as "we spoke last", so 1,267 investors
// read "No reply" on the same day — including people whose buy box exists only
// because they told us what they buy. Who spoke last is still worth showing
// (lastMessageAt / lastMessageDirection), it just isn't the state.
const replyState = (i) => {
  if (i.lastRepliedAt) return "replied";
  return i.lastMessageAt ? "awaiting" : "never";
};

const contactName = (c) =>
  [c?.firstName, c?.lastName].filter(Boolean).join(" ").trim() ||
  c?.name || c?.contactName || c?.email || "";

// GHL tags are lowercase, hyphenated, and punctuation-free. Anything else
// silently becomes a DIFFERENT tag on their side, which would strand the blast.
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const sanitizeTag = (s) =>
  String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

export default function createDispoRouter({ resolveLocation }) {
  const router = express.Router();

  const fail = (res, err) => {
    const code = err.http || err.status || 500;
    if (code >= 500) console.error("dispo error:", code, err.message, err.detail || "");
    res.status(code).json({ error: err.message, detail: err.detail });
  };

  const getSettings = async (locationId) => (await store.getOfferSettings(locationId)) || {};

  // A write that changes what Buyers shows (GET /investors). As it answers,
  // after its writes, the kept page starts over (investor-row.js
  // bookChanged), so Matt's own change is on the next open. Reads that
  // happen to be POSTs (search, match, rank, the previews) leave it kept.
  const bookWrite = (req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body) => {
      try { bookChanged(resolveLocation(req).locationId); } catch { /* no location, nothing kept */ }
      return json(body);
    };
    next();
  };

  // The tag patterns as configured — may contain wildcards.
  const dispoTagPatterns = (saved) => {
    const configured = String(saved?.dispoTags || "")
      .split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
    return configured.length ? configured : DEFAULT_DISPO_TAGS;
  };

  // Expand those patterns into concrete tag names GHL will actually match.
  //
  // GHL's contact search compares tags EXACTLY — filtering on "disposition"
  // returns nothing even though "disposition-seatac" exists — so a wildcard
  // has to be resolved against the location's real tag list before the search.
  // That also means a new market ("disposition-vashon") is picked up the next
  // time you sync, without anyone editing Settings.
  async function resolveTags(client, locationId, saved) {
    const patterns = dispoTagPatterns(saved);
    const wildcards = patterns.filter((p) => p.includes("*"));
    if (!wildcards.length) return { tags: patterns, patterns, expanded: {} };

    let all = [];
    try {
      all = await listLocationTags(client, locationId);
    } catch (e) {
      // No tag-list scope: fall back to the literal patterns minus the
      // wildcards, so a sync still runs rather than failing outright.
      return {
        tags: patterns.filter((p) => !p.includes("*")),
        patterns,
        expanded: {},
        warning: `Couldn't read the location's tag list (${e.message}) — wildcard tags were skipped.`,
      };
    }

    const expanded = {};
    const out = new Set();
    for (const p of patterns) {
      if (!p.includes("*")) { out.add(p); continue; }
      // Only `*` is special, and only as a simple glob — these are tag names,
      // not a place anyone should be writing regular expressions.
      const rx = new RegExp(`^${p.split("*").map(escapeRx).join(".*")}$`);
      const hits = all.filter((t) => rx.test(t));
      expanded[p] = hits;
      for (const h of hits) out.add(h);
    }
    return { tags: [...out], patterns, expanded };
  }

  // The Anthropic key lives in per-location settings, not env — same message
  // as the deal investor suggestions so the operator learns one fix.
  const requireAiKey = (saved) => {
    const key = String(saved?.aiApiKey || "").trim();
    if (!key) {
      throw Object.assign(
        new Error("Anthropic API key required — add it in Settings → Connections"),
        { http: 400 }
      );
    }
    return key;
  };

  // Rehydrate a stored row into the shape buybox.js and the ranker expect.
  const hydrate = (row) => ({
    contactId: row.contactId,
    name: row.name || row.doc?.name || "",
    status: row.status,
    buyboxText: row.buyboxText,
    syncedAt: row.syncedAt,
    lastBlastAt: row.lastBlastAt,
    ...row.doc,
    // The record first, GHL's fields under it: what they told us last week
    // beats a field written last month (investor-row.js).
    buybox: normalizeBuybox(buyboxCustom(row.doc)),
  });

  // What the table needs, and nothing else. The full doc carries the flattened
  // custom-field record, the ranking profile, the conversation summary and the
  // whole property-history ledger — fine for one investor, several megabytes
  // across a book of a few thousand. The expanded row fetches the full record
  // for the one investor it opens.
  const slim = (i) => ({
    contactId: i.contactId,
    name: i.name,
    status: i.status,
    buybox: i.buybox,
    onLiveDeal: i.onLiveDeal,
    lastBlastAt: i.lastBlastAt,
    syncedAt: i.syncedAt,
    tags: i.tags || [],
    email: i.email || "",
    phone: i.phone || "",
    lastConvoDate: i.lastConvoDate || "",
    enrichLastRun: i.enrichLastRun || "",
    lastMessageAt: i.lastMessageAt || "",
    lastMessageDirection: i.lastMessageDirection || "",
    lastRepliedAt: i.lastRepliedAt || "",
    // Where they buy and how — read off the dispo-city/region/type tags.
    markets: i.markets || marketsFromTags(i.tags),
    flips: i.flips || null,
    score: i.score ?? null,
    tier: i.tier || null,
    scoreParts: i.scoreParts || null,
    scoreReasons: i.scoreReasons || [],
    engagement: i.engagement || null,
    talk: i.talk || null,
    relationship: i.relationship || relationshipOf(i),
  });

  // What they told us, as the table shows it: the columns and the count of
  // quotes, and one lower-cased blob the page's plain search looks through
  // (their words included, so "ADU" finds the people who said it). The quotes
  // themselves come with GET /investors/:contactId.
  async function readsByContact(locationId) {
    const rows = await store.listInvestorReads?.(locationId).catch(() => []) || [];
    return new Map(rows.map((r) => [r.contactId, cleanRead(r.doc)]));
  }
  const readHasWords = (read) => Boolean(read && (read.quotes.length || read.summary || !fieldsEmpty(read.fields)));
  const readSlim = (read) => {
    if (!read) return { read: null };
    const words = readHasWords(read);
    return {
      read: {
        summary: read.summary, fields: read.fields, quotes: read.quotes.length, lastSaid: lastSaidAt(read),
        readAt: read.readAt, through: read.through, by: read.by, empty: !words,
      },
      ...(words ? { readText: readSearchText(read) } : {}),
    };
  };

  // The whole book with what the page ranks on: markets, flips, engagement off
  // the timeline, and the buyer score + tier. One read per event family.
  async function scoredBook(locationId, { status = null } = {}) {
    const since = new Date(Date.now() - 2 * 365 * 86400000).toISOString();
    const [rows, roles, flips, engEvents, talkEvents, unsubEvents] = await Promise.all([
      store.listInvestors(locationId, { status }),
      liveDealRoles(locationId),
      flipsByContact(locationId),
      store.listContactEventsSince(locationId, since, { types: ENGAGEMENT_TYPES, limit: 20000 }).catch(() => []),
      // Evidence of a conversation (a logged call, a fact learned from them).
      // Its own read: the agents' share would otherwise crowd out the blasts.
      store.listContactEventsSince(locationId, since, { types: TALK_EVENT_TYPES, notParty: "agent", limit: 20000 }).catch(() => []),
      // Opted out since the last sync, on any channel (the bot marks it when
      // GHL refuses, or when they opt out by text or email). All of it, paged.
      allEventsSince(store, locationId, "1970-01-01T00:00:00.000Z", { types: ["unsubscribed"] }).then((r) => r.events).catch(() => []),
    ]);
    const eng = engagementFromEvents([...engEvents, ...talkEvents]);
    const unsub = new Set(unsubEvents.map((e) => e.contactId));
    return rows.map((r) => {
      const i = hydrate(r);
      const role = roles.get(i.contactId) || null;
      const base = {
        ...i,
        // On a live deal at all (the pulse leaves them to that conversation),
        // and spoken for — committed or soft-committed — which is the only
        // thing that keeps a buyer out of ANOTHER deal's sends.
        onLiveDeal: Boolean(role), spokenFor: role === "committed",
        dnd: Boolean(i.dnd) || unsub.has(i.contactId),
        markets: marketsFromTags(i.tags),
        flips: flips.get(i.contactId) || null, engagement: eng.get(i.contactId) || null,
      };
      const s = scoreBuyer(base);
      return { ...base, relationship: relationshipOf(base), score: s.score, tier: s.tier, scoreParts: s.parts, scoreReasons: s.reasons };
    });
  }

  // Every property_financed event in the location, folded per contact into
  // what the table shows. Built at read time: the investors doc is replaced
  // wholesale on every sync, the timeline is not.
  async function flipsByContact(locationId) {
    const events = await store.listContactEventsSince(locationId, "1970-01-01T00:00:00.000Z", { types: ["property_financed"], limit: 50000 }).catch(() => []);
    const out = new Map();
    for (const e of events) {
      if (!e?.contactId) continue;
      const f = out.get(e.contactId) || { count: 0, lastAt: "", largest: 0, lastAddress: "", lenders: [], cities: [] };
      f.count++;
      // Where they bought: a deal there goes to them (buyer-score.js areaFit).
      const city = citySlug(e.data?.city || "");
      if (city && !f.cities.includes(city)) f.cities.push(city);
      const amount = Number(e.data?.amount) || 0;
      if (amount > f.largest) f.largest = amount;
      if (String(e.at) > f.lastAt) { f.lastAt = e.at; f.lastAddress = e.address || ""; }
      const lender = e.data?.lender;
      if (lender && !f.lenders.includes(lender) && f.lenders.length < 5) f.lenders.push(lender);
      out.set(e.contactId, f);
    }
    return out;
  }

  // Market filters, shared by browse (client) and search (here).
  const matchesMarket = (i, { region, city, type }) => {
    const m = i.markets || marketsFromTags(i.tags);
    if (region && !m.regions.includes(region)) return false;
    if (city && !m.cities.includes(city)) return false;
    if (type && !m.types.includes(type)) return false;
    return true;
  };

  // Every deal this contact is linked to, newest first — the join the UI
  // shows under an expanded investor row.
  async function dealsFor(locationId, contactId) {
    const out = [];
    for (const offer of await store.listDeals(locationId)) {
      const link = (offer.deal?.investors || []).find((i) => i.contactId === contactId);
      if (!link) continue;
      out.push({
        offerId: offer.id,
        address: offer.address,
        stage: offer.deal.stage,
        status: link.status,
        assignmentFee: offer.deal.assignmentFee ?? null,
        createdAt: offer.deal.createdAt || offer.createdAt,
      });
    }
    return out.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  }

  // Contacts linked to a deal that is still live (not closed or dead). The
  // point of excluding them is "who ELSE can buy something" — a buyer already
  // working one of your contracts is not available for the next one.
  // contactId → "committed" (committed or soft-committed on a live deal) |
  // "evaluating" (weighing a live deal nobody has committed on).
  async function liveDealRoles(locationId) {
    const LIVE = new Set(["under_contract", "buyer_found", "assigned"]);
    const roles = new Map();
    for (const offer of await store.listDeals(locationId)) {
      if (!LIVE.has(offer.deal?.stage)) continue;
      const list = offer.deal.investors || [];
      for (const id of buyersInPlay(list)) {
        const me = list.find((x) => x?.contactId === id);
        const committed = me?.status === "committed" || me?.status === "soft_commit";
        if (committed) roles.set(id, "committed");
        else if (!roles.has(id)) roles.set(id, "evaluating");
      }
    }
    return roles;
  }

  async function liveDealContactIds(locationId) {
    const LIVE = new Set(["under_contract", "buyer_found", "assigned"]);
    const ids = new Set();
    for (const offer of await store.listDeals(locationId)) {
      if (!LIVE.has(offer.deal?.stage)) continue;
      // Committed, or evaluating while the deal still needs a buyer. A pass,
      // a bare pitch or a backup is free for the next deal.
      for (const id of buyersInPlay(offer.deal.investors)) ids.add(id);
    }
    return ids;
  }

  // Book-level filter params, shared by /search and /match.
  const readFilters = (body = {}) => ({
    excludeOnDeal: body.excludeOnDeal === true,
    buyboxStatus: ["documented", "missing"].includes(body.buyboxStatus) ? body.buyboxStatus : "all",
    replyStatus: ["replied", "awaiting", "never"].includes(body.replyStatus) ? body.replyStatus : "all",
    notBlastedDays: Number(body.notBlastedDays) > 0 ? Number(body.notBlastedDays) : 0,
    region: sanitizeTag(body.region || ""),
    city: sanitizeTag(body.city || ""),
    type: sanitizeTag(body.type || ""),
  });

  /* ---------- read ---------- */

  // Buyers (this page, and Luxury's landing) since 2026-12-05: kept a minute
  // a location and filter, one compute at a time with Line, Follow-up and
  // Flow (read-memo.js heavyGate). Every open read the whole book, two
  // 20,000-event reads, every unsubscribe and a 50,000-event purchase read,
  // and answered about 4MB: the class of read behind the 11-17 to 12-01
  // outage. A settings save, a write on this page (bookWrite), a row
  // re-rendered from the record (a fact added on a buyer's row), and an
  // import or a read of threads moving on start it over. Anything else (a
  // buyer's status on a deal, the bot's texts) shows within the minute.
  // ?fresh=1 takes only a page made after it asked.
  const buyersMemo = createMemo({ ttlMs: 60000, gate: heavyGate });
  const jobPrint = (job, ...counts) => (job ? [job.id, job.status, ...counts.map((k) => job[k] ?? "")].join(":") : "");
  router.get("/investors", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const status = req.query.status || null;
      const saved = await getSettings(locationId);
      const sig = [settingsSig(saved), bookVersion(locationId),
        jobPrint(getImportJob(locationId), "done"), jobPrint(getReadJob(locationId), "read", "empty")].join("|");
      const body = await buyersMemo.get(`${locationId}|${status ?? ""}`, () => buyersPage(locationId, { status, saved }),
        { sig, fresh: req.query.fresh === "1" });
      res.json(body);
    } catch (err) { fail(res, err); }
  });
  async function buyersPage(locationId, { status, saved }) {
    // Stamped per investor rather than left to the client: only the server
    // can see the deals and the timeline, and the browse table filters and
    // sorts on them without a second round trip.
    const investors = await scoredBook(locationId, { status });
    const reads = await readsByContact(locationId);
    const tally = (pick) => investors.filter((i) => i.status !== "archived")
      .reduce((a, i) => { for (const k of pick(i)) a[k] = (a[k] || 0) + 1; return a; }, {});
    return {
      ok: true,
      investors: investors.map((i) => ({ ...slim(i), ...readSlim(reads.get(i.contactId)) })),
      counts: {
        total: investors.length,
        // Investors with something on file in their own words.
        withWords: investors.filter((i) => readHasWords(reads.get(i.contactId))).length,
        active: investors.filter((i) => i.status !== "archived").length,
        documented: investors.filter((i) => !buyboxIsEmpty(i.buybox)).length,
        needsBuybox: investors.filter((i) => buyboxIsEmpty(i.buybox)).length,
        onLiveDeal: investors.filter((i) => i.onLiveDeal).length,
        replied: investors.filter((i) => replyState(i) === "replied").length,
        awaiting: investors.filter((i) => replyState(i) === "awaiting").length,
        neverContacted: investors.filter((i) => replyState(i) === "never").length,
        relationships: tally((i) => [i.relationship]),
        regions: tally((i) => i.markets.regions),
        cities: tally((i) => i.markets.cities),
        types: tally((i) => i.markets.types),
        withFlips: investors.filter((i) => i.flips).length,
        tiers: tally((i) => [i.tier]),
      },
      syncedAt: investors.reduce(
        (max, i) => (String(i.syncedAt || "") > String(max || "") ? i.syncedAt : max),
        null
      ),
      tags: dispoTagPatterns(saved),
      // The nightly re-read (investor-sync.js): when it last ran and what it found.
      nightlySync: (await store.getJobCursor?.(locationId, BOOK_SYNC_CURSOR).catch(() => null))?.doc?.last || null,
    };
  }

  router.get("/investors/:contactId", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const row = await store.getInvestor(locationId, req.params.contactId);
      if (!row) return res.status(404).json({ error: "investor not found — run a sync first" });
      const purchases = await store.listContactEvents(locationId, req.params.contactId, { types: ["property_financed"], limit: 100 }).catch(() => []);
      const readRow = await store.getInvestorRead?.(locationId, req.params.contactId).catch(() => null);
      res.json({
        ok: true,
        investor: hydrate(row),
        read: readRow ? cleanRead(readRow.doc) : null,
        deals: await dealsFor(locationId, req.params.contactId),
        purchases: purchases.map((e) => ({ at: e.at, address: e.address, ...(e.data || {}) })),
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- sync ---------- */

  // Pull every contact carrying one of the configured tags and rebuild the
  // local index. Read-only against GHL, so no dry-run gate. The Sync button
  // and the nightly run (investor-sync.js) both come through here.
  async function syncBook({ locationId, client }) {
    const saved = await getSettings(locationId);
    const { tags, patterns, expanded, warning } = await resolveTags(client, locationId, saved);
    const warnings = warning ? [warning] : [];
    if (!tags.length) {
      throw Object.assign(
        new Error(`No investor tags matched. Configured: ${patterns.join(", ")}. Check Automation → Buyer texts → Setup → Buyer tags.`),
        { http: 400 }
      );
    }

    const { contacts, truncated } = await searchAllContactsByTags(client, locationId, tags);

    // Resolved before the conversation scans on purpose: those issue
    // thousands of requests, and when GHL throttles, whatever runs after
    // them pays for it. The field map is load-bearing for every row.
    const idKeyMap = await customFieldIdKeyMapForDefs(client, locationId, INVESTOR_FIELD_DEFS);

    // Reply state we already know. Scanning a contact's messages is the most
    // expensive thing this endpoint does, so it is only done for contacts
    // whose conversation actually moved since the last sync.
    const known = new Map(
      (await store.listInvestors(locationId)).map((r) => [
        r.contactId,
        {
          lastMessageAt: r.doc?.lastMessageAt || "",
          lastRepliedAt: r.doc?.lastRepliedAt || "",
          // When we last established the answer. Without this an empty
          // lastRepliedAt is ambiguous — "we looked and they never replied"
          // and "we have never looked" are the same blank — and reusing it
          // means the cache can never warm up.
          scannedAt: r.doc?.inboundScannedAt || "",
          // Replies and connected calls, counted on the same read. Absent on
          // rows synced before it existed, which forces one re-read.
          talk: r.doc?.talk || null,
        },
      ])
    );

    // Who has actually answered us. Best-effort: without the
    // conversations.readonly scope the book still syncs, it just can't tell
    // "replied" from "we spoke last".
    let replies = new Map();
    let inbound = new Map();
    const talk = new Map();
    let scannedConversations = 0;
    // Contacts whose reply state is authoritative after this run.
    const settled = new Set();
    try {
      const scan = await scanConversationsByContact(client, locationId);
      replies = scan.byContact;

      // Who has ever ANSWERED, which is the question people actually ask of
      // a buyer list. Scoped to the investors being synced — scanning every
      // conversation in the location would multiply the cost for contacts
      // this page will never show.
      const mine = new Map();
      for (const c of contacts) {
        const hit = replies.get(c.id);
        if (!hit) continue;
        const prev = known.get(c.id);
        // Established before, and nothing has happened since — the stored
        // answer still stands, including a stored "no, never replied".
        if (prev?.scannedAt && prev.talk && prev.lastMessageAt === hit.at) {
          if (prev.lastRepliedAt) inbound.set(c.id, prev.lastRepliedAt);
          talk.set(c.id, prev.talk);
          settled.add(c.id);
          continue;
        }
        // Their last message is inbound — they replied, and we know exactly
        // when. The thread is still read, for how much they've said.
        if (String(hit.direction || "").toLowerCase() === "inbound") {
          inbound.set(c.id, hit.at);
          settled.add(c.id);
        }
        mine.set(c.id, hit);
      }
      const inb = await lastInboundByContact(client, mine);
      for (const [cid, at] of inb.lastInbound) if (!inbound.has(cid) || at > inbound.get(cid)) inbound.set(cid, at);
      for (const [cid, t] of inb.talk || []) talk.set(cid, t);
      for (const cid of mine.keys()) settled.add(cid);
      scannedConversations = inb.scanned;
      if (inb.failures) {
        warnings.push(`${inb.failures} conversation${inb.failures === 1 ? "" : "s"} couldn't be read — a few reply dates may be missing.`);
      }

      if (scan.truncated) {
        warnings.push(
          `Only the ${scan.scanned.toLocaleString()} most recent conversations of ${scan.total.toLocaleString()} ` +
          `were scanned — "never contacted" may include people whose last message is older than that.`
        );
      }
    } catch (e) {
      warnings.push(
        e.status === 401 || e.status === 403
          ? "Reply status needs the conversations.readonly scope on the GHL private integration."
          : `Couldn't read conversation history (${e.message}) — reply status not updated.`
      );
    }
    // Everyone on the record as opted out, read once for the whole sync.
    const unsubscribed = new Set(((await allEventsSince(store, locationId, "1970-01-01T00:00:00.000Z", { types: ["unsubscribed"] }).catch(() => null))?.events || [])
      .filter((e) => e?.type === "unsubscribed").map((e) => e.contactId).filter(Boolean));
    const rows = contacts.map((c) => {
      const custom = contactCustomRecord(c, idKeyMap);
      const reply = replies.get(c.id) || null;
      const repliedAt = inbound.get(c.id) || "";
      const doc = {
        name: contactName(c),
        email: c.email || "",
        phone: c.phone || "",
        tags: Array.isArray(c.tags) ? c.tags : [],
        // Unsubscribed in GHL (a STOP): the pulse and the deal sends skip them
        // rather than burn a seat on a text that can never go (2026-09-29).
        // Since 2026-11-09 an opt-out on any channel counts: Email DND, or an
        // `unsubscribed` event ("wrong number", "take me off your list").
        dnd: bookDnd(c, unsubscribed),
        custom,
        lastMessageAt: reply?.at || "",
        lastMessageDirection: reply?.direction || "",
        lastMessageType: reply?.type || "",
        lastRepliedAt: repliedAt,
        talk: talk.get(c.id) || known.get(c.id)?.talk || (settled.has(c.id) ? { replies: 0, calls: 0 } : null),
        inboundScannedAt: settled.has(c.id) ? new Date().toISOString() : "",
        lastConvoSummary: custom.last_convo_summary || "",
        lastConvoDate: custom.last_convo_date || "",
        dealHistory: custom.investor_deal_history || "",
        enrichLastRun: custom.enrich_last_run || "",
      };
      return {
        contactId: c.id,
        name: doc.name,
        doc,
        buyboxText: investorProfileText(doc),
      };
    });

    // The record: every synced contact's fields fill whatever the record
    // lacks (zero extra GHL calls — the contact is in hand), and the row
    // then carries the record beside GHL's fields, so search and ranking
    // both read it record-first: a fact filed from a conversation an hour
    // ago outranks a GHL field written last month.
    const byId = new Map(contacts.map((c) => [c.id, c]));
    for (const r of rows) {
      try {
        await reconcileFromGhl({ store, locationId, contactId: r.contactId, party: "investor", contact: byId.get(r.contactId), custom: r.doc.custom });
        const facts = (await store.getContactProfile(locationId, r.contactId))?.facts || null;
        if (facts && !factsEmpty(facts)) {
          r.doc.record = factsAsCustom(facts);
          r.buyboxText = investorProfileText(r.doc);
        }
      } catch (e) { console.error(`dispo: record reconcile failed contact=${r.contactId}:`, e?.message); }
    }

    const { created, updated } = await store.upsertInvestors(locationId, rows);

    // Prune only after a COMPLETE walk. On a truncated sync the contacts we
    // never saw are indistinguishable from the ones who lost their tag, and
    // pruning would delete the tail of the book.
    let removed = 0;
    if (truncated) {
      warnings.push(
        `Only the first ${rows.length} investors were read — untagged contacts were not pruned. ` +
        `Narrow the tag list in Settings if this repeats.`
      );
    } else {
      removed = await store.deleteMissingInvestors(locationId, rows.map((r) => r.contactId));
    }
    bookChanged(locationId);

    return {
      synced: rows.length, created, updated, removed, truncated,
      tags, patterns, expanded, scannedConversations, warnings,
    };
  }
  router.syncBook = syncBook;

  router.post("/sync", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      res.json({ ok: true, ...(await syncBook({ locationId, client })) });
    } catch (err) { fail(res, err); }
  });

  /* ---------- in their words (investor-read.js) ---------- */

  // The whole database as a spreadsheet: one row per investor who has told us
  // anything, every column, every quote. ?all=1 adds the rest of the book.
  router.get("/reads/export.csv", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const [investors, reads] = await Promise.all([scoredBook(locationId), readsByContact(locationId)]);
      const all = req.query.all === "1";
      const rows = investors
        .filter((i) => all || readHasWords(reads.get(i.contactId)))
        .map((i) => ({ contactId: i.contactId, name: i.name, relationship: i.relationship || relationshipOf(i), tier: i.tier, read: reads.get(i.contactId) || null }))
        // Whoever spoke to us most recently first.
        .sort((a, b) => String(lastSaidAt(b.read) || "").localeCompare(String(lastSaidAt(a.read) || "")));
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="investors-in-their-words-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send(`\uFEFF${readsCsv(rows)}`);
    } catch (err) { fail(res, err); }
  });

  // Reads made elsewhere (the 2026-11-02 backfill of every thread since June),
  // loaded as they are. Each is cleaned to the read's shape; only contacts in
  // the book are taken. A dry run counts.
  router.post("/reads/import", bookWrite, async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const list = Array.isArray(req.body?.reads) ? req.body.reads : [];
      if (!list.length) throw Object.assign(new Error("reads: [] is empty"), { http: 400 });
      if (list.length > 2000) throw Object.assign(new Error("at most 2,000 reads a call"), { http: 400 });
      const book = new Set((await store.listInvestors(locationId)).map((r) => r.contactId));
      const dryRun = req.body?.dryRun !== false;
      const by = String(req.body?.by || "import").slice(0, 60);
      let saved = 0, notInBook = 0, withWords = 0;
      for (const r of list) {
        const contactId = String(r?.contactId || "");
        if (!book.has(contactId)) { notInBook++; continue; }
        const read = cleanRead({ ...(r.read || {}), by: r.read?.by || by });
        if (readHasWords(read)) withWords++;
        if (!dryRun) await store.upsertInvestorRead(locationId, contactId, read);
        saved++;
      }
      res.json({ ok: true, dryRun, received: list.length, saved, withWords, notInBook });
    } catch (err) { fail(res, err); }
  });

  // Read threads now: contactIds (re-read those) or the investors whose thread
  // moved past their read. A model call each; a dry run (the default) only
  // plans. The job runs in the background — GET /reads/status.
  router.post("/reads/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = await getSettings(locationId);
      const contactIds = Array.isArray(req.body?.contactIds) ? req.body.contactIds.map(String).slice(0, 500) : null;
      const limit = Math.max(0, Math.min(1000, Math.round(Number(req.body?.limit) || 0)));
      const dryRun = req.body?.dryRun !== false;
      if (!dryRun && !String(saved.aiApiKey || "").trim()) throw Object.assign(new Error("Add the Anthropic key in Settings → Connections first"), { http: 400 });
      const job = startInvestorReads({ client, locationId, store, saved, contactIds, limit, dryRun, trigger: "manual" });
      res.json({ ok: true, job: publicReadJob(job) });
    } catch (err) { fail(res, err); }
  });

  router.get("/reads/status", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = await getSettings(locationId);
      const cursor = await store.getJobCursor?.(locationId, READS_CURSOR).catch(() => null);
      const due = await planReads({ store, locationId });
      const reads = await store.listInvestorReads?.(locationId).catch(() => []) || [];
      res.json({
        ok: true, settings: investorReadSettings(saved), job: publicReadJob(getReadJob(locationId)),
        reads: reads.length, due: due.length, dueWhy: due.reduce((a, d) => ({ ...a, [d.why]: (a[d.why] || 0) + 1 }), {}),
        lastRunAt: cursor?.doc?.lastDaily || null, last: cursor?.doc?.last || null,
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- buy box write-back ---------- */

  const FIELD_BY_KEY = new Map(BUYBOX_FIELDS.map((f) => [f.key, f]));

  // Validate one submitted buy-box value against the registry's own vocabulary.
  // Returns the string to store, or throws with the offending key.
  function validateField(key, value) {
    const def = FIELD_BY_KEY.get(key);
    if (!def) throw Object.assign(new Error(`unknown buy box field: ${key}`), { http: 400 });
    const raw = value == null ? "" : String(value).trim();
    if (!raw) return "";
    if (def.dataType === "NUMERICAL") {
      const n = Number(raw.replace(/[$,\s]/g, ""));
      if (!Number.isFinite(n) || n < 0) {
        throw Object.assign(new Error(`${def.name} must be a positive number`), { http: 400 });
      }
      return String(Math.round(n));
    }
    if (def.values) {
      // multi-value fields (property types) are comma-joined in GHL.
      const parts = def.multi ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [raw];
      for (const p of parts) {
        if (!def.values.includes(p)) {
          throw Object.assign(
            new Error(`${def.name}: "${p}" is not one of ${def.values.join(", ")}`),
            { http: 400 }
          );
        }
      }
      return parts.join(", ");
    }
    return raw;
  }

  router.put("/investors/:contactId/buybox", bookWrite, async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = req.params.contactId;
      const row = await store.getInvestor(locationId, contactId);
      if (!row) return res.status(404).json({ error: "investor not found — run a sync first" });

      const submitted = req.body?.buybox || {};
      // What the editor showed: the record first, GHL under it.
      const existing = buyboxCustom(row.doc);

      // Only fields the operator actually CHANGED are written. A blind write
      // of the whole buy box would stamp the AI's last extraction back over
      // anything the enrichment sweep refined since this row was synced.
      const changed = {};
      for (const [key, value] of Object.entries(submitted)) {
        if (!FIELD_BY_KEY.has(key)) continue;
        const next = validateField(key, value);
        if (next !== String(existing[key] ?? "").trim()) changed[key] = next;
      }
      if (!Object.keys(changed).length) {
        return res.json({ ok: true, changed: [], investor: hydrate(row) });
      }

      const customFields = [];
      for (const [key, value] of Object.entries(changed)) {
        const def = FIELD_BY_KEY.get(key);
        const id = await findOrCreateCustomFieldByKey(client, locationId, def.key, def.name, def.dataType);
        customFields.push({ id, value });
      }
      await updateContact(client, contactId, { customFields });

      // Mirror the write locally so the UI and the next search see it without
      // waiting for a full re-sync. The record half is re-rendered below,
      // once the edit has been filed on it.
      const custom = { ...(row.doc?.custom || {}), ...changed };
      const doc = {
        ...row.doc,
        custom,
        dealHistory: custom.investor_deal_history || row.doc?.dealHistory || "",
      };
      await store.updateInvestorDoc(locationId, contactId, doc, investorProfileText(doc));

      // The record: an operator's edit. A list value that was there and is
      // gone from what they submitted is forgotten with a tombstone, so the
      // next sweep can't put it back; anything new is a fact they stated.
      try {
        const split = (v) => String(v || "").split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
        const facts = [];
        for (const [key, next] of Object.entries(changed)) {
          if (!FACT_KEYS[key]) continue;
          if (FACT_KEYS[key].kind === "list") {
            const was = new Set(split(existing[key]).map((x) => x.toLowerCase()));
            const now = split(next);
            for (const v of split(existing[key])) if (!now.some((n) => n.toLowerCase() === v.toLowerCase())) {
              await forgetFact({ store, locationId, contactId, party: "investor", key, value: v, ref: "dispo-buybox" });
            }
            for (const v of now) if (!was.has(v.toLowerCase())) facts.push({ key, value: v, source: "operator", ref: "dispo-buybox" });
          } else if (next !== "") {
            facts.push({ key, value: next, source: "operator", ref: "dispo-buybox" });
          }
        }
        if (facts.length) await learnFacts({ store, locationId, contactId, party: "investor", facts });
      } catch (e) { console.error(`dispo: buy-box record failed contact=${contactId}:`, e?.message); }
      // learnFacts and forgetFact re-render the row as they go; this covers an
      // edit that only confirmed what the record already held.
      await refreshInvestorRow({ store, locationId, contactId });

      const fresh = await store.getInvestor(locationId, contactId);
      res.json({ ok: true, changed: Object.keys(changed), investor: hydrate(fresh) });
    } catch (err) { fail(res, err); }
  });

  /* ---------- an agent who buys, into the book (2026-11-09) ---------- */

  // POST /investors/:contactId/add-to-buyers { areas } — Matt's one press on
  // an agent who said they buy or asked for our deals (his call on 10/09:
  // never automatic). Tags them dispo-agent-buyer, which is in the book's
  // default tags and joins his saved Investor tags when he has set them;
  // files the areas they named as their buy box; and puts their row in the
  // book now, not at the next sync. Their own thread stays an agent's: the
  // tag isn't a routing investor tag, and when his routing would read it as
  // one (a "dispo-*" pattern), they're tagged agent as well. The record's
  // party stays "agent" (contact-record.js staysAgent). Pressing it twice
  // writes nothing new.
  router.post("/investors/:contactId/add-to-buyers", bookWrite, async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = String(req.params.contactId || "").trim().slice(0, 64);
      if (!contactId) return res.status(400).json({ error: "contact id is required" });
      const saved = await getSettings(locationId);
      let contact;
      try { contact = await getContact(client, contactId); }
      catch (e) {
        if (e.status === 404 || e.status === 400) return res.status(404).json({ error: "GHL has no contact by that id" });
        throw e;
      }
      const had = (Array.isArray(contact?.tags) ? contact.tags : []).map((t) => String(t || "").trim().toLowerCase()).filter(Boolean);
      const routing = normalizeConversationAi(saved?.conversationAi).routing;
      const before = resolveParty({ tags: had, routing }).party;
      const after = resolveParty({ tags: [...had, AGENT_BUYER_TAG], routing }).party;
      const add = [AGENT_BUYER_TAG, ...(after === "investor" && before !== "investor" ? ["agent"] : [])].filter((t) => !had.includes(t));
      if (add.length) await addContactTags(client, contactId, add);
      const tags = [...had, ...add];

      // Saved Investor tags replace the defaults, so the tag joins them.
      const configured = String(saved?.dispoTags || "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
      let dispoTags = "default";
      if (configured.length) {
        if (matchTagPatterns([AGENT_BUYER_TAG], configured).length) dispoTags = "already";
        else {
          await store.saveOfferSettings(locationId, { ...((await store.getOfferSettings(locationId)) || {}), dispoTags: [...configured, AGENT_BUYER_TAG].join(", ") });
          dispoTags = "added";
        }
      }

      // Their record stays an agent's; the areas they buy in are their buy box.
      const prev = await store.getContactProfile(locationId, contactId).catch(() => null);
      const name = contactName(contact);
      await ensureProfile({ store, locationId, contactId, party: prev?.party || "agent", name: name || null, email: contact?.email || null, phone: contact?.phone || null, tags });
      const rawAreas = Array.isArray(req.body?.areas) ? req.body.areas : String(req.body?.areas || "").split(/[,;\n]/);
      const areas = rawAreas.map((a) => String(a || "").trim().slice(0, 80)).filter(Boolean).slice(0, 20);
      // No party: the facts are filed without moving the record off "agent".
      if (areas.length) await learnFacts({ store, locationId, contactId, party: null, facts: areas.map((value) => ({ key: "buybox_areas", value, source: "operator", ref: "add-to-buyers" })) });
      const facts = (await store.getContactProfile(locationId, contactId))?.facts || {};

      // Their row in the book, now. A row already there keeps what the sync read.
      const existing = await store.getInvestor(locationId, contactId);
      // An opt-out on any channel counts, as the sync reads it (bookDnd): GHL's
      // SMS or Email DND, or an `unsubscribed` event on their record.
      const unsub = (await store.listContactEvents(locationId, contactId, { types: ["unsubscribed"], limit: 1 }).catch(() => null)) || [];
      const doc = {
        ...(existing?.doc || {}),
        name, email: contact?.email || "", phone: contact?.phone || "", tags,
        dnd: bookDnd({ ...(contact || {}), id: contactId }, new Set(unsub.length ? [contactId] : [])), custom: existing?.doc?.custom || {}, record: factsAsCustom(facts),
      };
      await store.upsertInvestors(locationId, [{ contactId, name, doc, buyboxText: investorProfileText(doc) }]);
      const row = await store.getInvestor(locationId, contactId);
      res.json({ ok: true, contactId, tagged: add, dispoTags, areas, party: (await store.getContactProfile(locationId, contactId))?.party || null, investor: slim(hydrate(row)) });
    } catch (err) { fail(res, err); }
  });

  // GET /buyers/funding?ids=a,b — how each buyer said they pay (the
  // `buyer_funding` fact: its newest value, when and where we heard it), for
  // the deal's buyer rows (2026-11-09). One record read per id, at most
  // FUNDING_READ_MAX, never the whole book. A buyer who never said is absent.
  router.get("/buyers/funding", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const ids = [...new Set(String(req.query.ids || "").split(",").map((s) => s.trim().slice(0, 64)).filter(Boolean))].slice(0, FUNDING_READ_MAX);
      const funding = {};
      await mapPool(ids, 6, async (contactId) => {
        const said = (await store.getContactProfile(locationId, contactId).catch(() => null))?.facts?.buyer_funding;
        const last = Array.isArray(said) && said.length ? said[said.length - 1] : null;
        if (last?.value) funding[contactId] = { value: last.value, at: last.at || null, source: last.source || null };
      });
      res.json({ ok: true, read: ids.length, funding });
    } catch (err) { fail(res, err); }
  });

  router.post("/investors/:contactId/status", bookWrite, async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const status = String(req.body?.status || "").trim();
      if (!["active", "archived"].includes(status)) {
        return res.status(400).json({ error: "status must be active or archived" });
      }
      const ok = await store.setInvestorStatus(locationId, req.params.contactId, { status });
      if (!ok) return res.status(404).json({ error: "investor not found" });
      res.json({ ok: true, status });
    } catch (err) { fail(res, err); }
  });

  /* ---------- ranked buyers for a deal ---------- */

  // POST /rank { offerId, limit } — every active buyer scored against one deal
  // (where it is, its buyer price, the work), weighted by tier. No AI: this is
  // arithmetic on the book, instant and free, with the parts shown.
  router.post("/rank", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(String(req.body?.offerId || ""));
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "deal not found" });
      const limit = Math.min(1000, Math.max(10, Number(req.body?.limit) || 300));
      const { target, linked, ranked, considered } = await rankedForDeal(locationId, offer);
      const results = ranked.slice(0, limit).map((i) => ({
        contactId: i.contactId, rank: i.rank, rankParts: i.rankParts, rankReasons: i.rankReasons, alreadyBlasted: i.alreadyBlasted,
      }));
      const coords = WA_CITY_COORDS[target.city] || null;
      res.json({
        ok: true,
        deal: { offerId: offer.id, address: offer.address, stage: offer.deal?.stage || null, ...target, lat: coords?.[0] ?? null, lng: coords?.[1] ?? null },
        linked: [...linked], results, considered,
      });
    } catch (err) { fail(res, err); }
  });

  // GET /waves/preview?offerId= — who the deal has gone to, whether the
  // morning catch-up still looks at it (or why not), and who it would go to
  // now: everyone who fits and hasn't had it. `leftOff` (2026-11-09) is who
  // buys there and still won't get it, and why: their own words, a STOP, no
  // phone. Reads only.
  router.get("/waves/preview", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(String(req.query?.offerId || ""));
      if (!offer?.deal || offer.locationId !== locationId) return res.status(404).json({ error: "deal not found" });
      const saved = await getSettings(locationId);
      const da = normalizeDispoAutopilot(saved.dispoAutopilot);
      const catchUp = catchUpDue(offer.deal);
      const { ranked, target } = await rankedForDeal(locationId, offer);
      const wouldGet = pickDealBuyers(ranked, { exclude: "blasted", ...dealOptions(target, da) })
        .map((i) => ({ contactId: i.contactId, name: i.name, tier: i.tier, rank: i.rank, areaFit: i.rankParts?.areaFit || null, reasons: i.rankReasons, channel: blastChannel(i, da), channels: blastChannels(i, da) }));
      const leftOff = leftOffDealBuyers(ranked, { exclude: "blasted", ...dealOptions(target, da) });
      res.json({
        ok: true, offerId: offer.id, address: offer.address, city: target.city || "", stage: offer.deal.stage || null, asset: target.asset || null,
        autoBlastOnPromote: da.autoBlastOnPromote,
        sends: (offer.deal.blasts || []).map((b, i) => ({ send: b.wave || i + 1, at: b.at, ...(b.resumedAt ? { resumedAt: b.resumedAt } : {}), count: b.count ?? (b.contactIds || []).length, via: b.via || "app" })),
        ghlTags: offer.deal.blastTags || [],
        alreadySent: ranked.filter((i) => i.alreadyBlasted).length,
        // Who those are, and whether a text queued now goes by itself: what
        // Find buyers marks and says before the press (2026-12-16).
        alreadyIds: ranked.filter((i) => i.alreadyBlasted).map((i) => i.contactId),
        texts: dealTextMode(saved, { sendsEnabled: CARD_SENDS_ENABLED, blastsEnabled: DISPO_BLASTS_ENABLED }),
        catchUp, wouldGet, leftOff,
        // The deal text as it would read now, each phrasing, and what it was
        // built from (Autopilot → Investors).
        ...(await sampleBlastTexts({ store, locationId, offer, saved }).catch(() => ({ samples: [], input: null }))),
      });
    } catch (err) { fail(res, err); }
  });

  // POST /ledger/backfill { offerId, dryRun = true } — who already has this
  // deal, read back from the threads since it was made (deal-ledger.js): a
  // deal_hand_sent for each buyer we texted it to by hand, so a Resume or the
  // morning catch-up doesn't text them again. Dry unless dryRun is false.
  // Answers with the job: counts only. GET ?offerId= reads the job back.
  router.post("/ledger/backfill", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const offer = await store.getOffer(String(req.body?.offerId || "").slice(0, 64));
      if (!offer?.deal || offer.locationId !== locationId) return res.status(404).json({ error: "deal not found" });
      const job = startLedgerBackfill({ client, store, locationId, offer, dryRun: req.body?.dryRun !== false });
      res.json({ ok: true, job });
    } catch (err) { fail(res, err); }
  });
  router.get("/ledger/backfill", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offer = await store.getOffer(String(req.query?.offerId || "").slice(0, 64));
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "deal not found" });
      res.json({ ok: true, job: getLedgerJob(offer.id) });
    } catch (err) { fail(res, err); }
  });

  /* ---------- map + charts ---------- */

  // GET /insights?region=&city=&type=&tier= — where the (filtered) book has
  // bought, and when, at what price. Read off property_financed events.
  router.get("/insights", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const f = { region: sanitizeTag(req.query.region || ""), city: sanitizeTag(req.query.city || ""), type: sanitizeTag(req.query.type || ""), tier: sanitizeTag(req.query.tier || "") };
      const book = (await scoredBook(locationId, { status: "active" }))
        .filter((i) => matchesMarket(i, f) && (!f.tier || i.tier === f.tier));
      const ids = new Set(book.map((i) => i.contactId));
      const events = (await store.listContactEventsSince(locationId, "1970-01-01T00:00:00.000Z", { types: ["property_financed"], limit: 50000 }).catch(() => []))
        .filter((e) => ids.has(e.contactId));

      const months = [];
      const now = new Date();
      for (let k = 23; k >= 0; k--) { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1)); months.push(d.toISOString().slice(0, 7)); }
      const byMonth = Object.fromEntries(months.map((m) => [m, 0]));
      const BANDS = [[0, 300e3, "Under $300k"], [300e3, 500e3, "$300–500k"], [500e3, 750e3, "$500–750k"], [750e3, 1e6, "$750k–1M"], [1e6, 2e6, "$1–2M"], [2e6, Infinity, "$2M+"]];
      const byPrice = BANDS.map(([, , label]) => ({ label, count: 0 }));
      const byRegion = {}, byType = {};
      const cities = new Map();
      for (const e of events) {
        const m = String(e.at || "").slice(0, 7);
        if (m in byMonth) byMonth[m]++;
        const amt = Number(e.data?.amount) || 0;
        if (amt > 0) { const idx = BANDS.findIndex(([lo, hi]) => amt >= lo && amt < hi); if (idx >= 0) byPrice[idx].count++; }
        const st = String(e.data?.strategy || ""); if (st) byType[st] = (byType[st] || 0) + 1;
        const cityName = e.data?.city || "";
        if (cityName && String(e.data?.state || "WA").toUpperCase() === "WA") {
          const slug = citySlug(cityName);
          const reg = regionFor(cityName);
          if (reg) byRegion[reg] = (byRegion[reg] || 0) + 1;
          const c = cities.get(slug) || { city: slug, region: reg, purchases: 0, investors: new Set() };
          c.purchases++; c.investors.add(e.contactId);
          cities.set(slug, c);
        }
      }
      const cityPoints = [...cities.values()]
        .filter((c) => WA_CITY_COORDS[c.city])
        .map((c) => ({ city: c.city, region: c.region, lat: WA_CITY_COORDS[c.city][0], lng: WA_CITY_COORDS[c.city][1], purchases: c.purchases, investors: c.investors.size }))
        .sort((a, b) => b.investors - a.investors);
      res.json({
        ok: true, filters: f, investors: book.length, purchases: events.length,
        byMonth: months.map((m) => ({ month: m, count: byMonth[m] })), byPrice, byRegion, byType, cityPoints,
        tiers: book.reduce((a, i) => ((a[i.tier] = (a[i.tier] || 0) + 1), a), {}),
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- buyer import (borrower list CSV) ---------- */

  router.post("/import/preview", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, importsEnabled: DISPO_IMPORTS_ENABLED, ...previewCsv({ locationId, csv: req.body?.csv, fileName: String(req.body?.fileName || "").slice(0, 120) }) });
    } catch (err) { fail(res, err); }
  });

  router.post("/import", bookWrite, async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const job = startImport({
        client, store, locationId,
        previewId: String(req.body?.previewId || ""),
        keys: Array.isArray(req.body?.keys) ? req.body.keys.map(String) : [],
        batch: String(req.body?.batch || "").slice(0, 60),
        dryRun: req.body?.dryRun !== false,
      });
      res.json({ ok: true, job: publicImportJob(job) });
    } catch (err) { fail(res, err); }
  });

  router.get("/import/status", (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, importsEnabled: DISPO_IMPORTS_ENABLED, job: publicImportJob(getImportJob(locationId)) });
    } catch (err) { fail(res, err); }
  });

  router.post("/import/cancel", (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      res.json({ ok: true, stopping: cancelImport(locationId) });
    } catch (err) { fail(res, err); }
  });

  /* ---------- purchase history ---------- */

  // POST /purchases { buyers: [{ contactId, purchases: [...] }] }
  // Records each financed property on the contact's timeline. Dedupe-keyed
  // per property + recording date, so re-posting a list adds nothing. The
  // retag script posts here because only the broker can reach the database.
  router.post("/purchases", bookWrite, async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const buyers = (Array.isArray(req.body?.buyers) ? req.body.buyers : []).slice(0, 500);
      let inserted = 0, skipped = 0;
      for (const b of buyers) {
        const contactId = String(b?.contactId || "").slice(0, 64);
        const events = purchaseEvents(Array.isArray(b?.purchases) ? b.purchases.slice(0, 100) : []);
        if (!contactId || !events.length) continue;
        const r = await recordEvents({ store, locationId, contactId, party: "investor", events });
        inserted += r.inserted || 0; skipped += r.skipped || 0;
      }
      res.json({ ok: true, buyers: buyers.length, inserted, skipped });
    } catch (err) { fail(res, err); }
  });

  /* ---------- search + match ---------- */

  // Shared tail of both search paths: filter locally, rank what survives.
  // `parsed` is an already-normalized query; `target` is what the ranker is
  // told we're placing.
  async function shortlist({
    locationId, parsed, target, aiApiKey, extraInstructions, strict, excludeIds, filters = {}, deal = null,
  }) {
    const rows = await store.listInvestors(locationId, { status: "active" });
    let pool = rows.map(hydrate).filter((i) => !excludeIds?.has(i.contactId));

    // Book-level filters, applied before the buy-box match. These are about
    // WHO to consider at all (already working this deal, never documented,
    // just blasted) rather than whether their buy box fits.
    // Computed either way: when excluding it does the filtering, and when not
    // it still stamps each result so the UI can flag "already on a live deal"
    // rather than letting you blast someone mid-deal by accident.
    const onDeal = await liveDealContactIds(locationId);
    pool = pool.map((i) => ({ ...i, onLiveDeal: onDeal.has(i.contactId) }));
    if (filters.excludeOnDeal) pool = pool.filter((i) => !i.onLiveDeal);
    if (filters.buyboxStatus === "documented") pool = pool.filter((i) => !buyboxIsEmpty(i.buybox));
    if (filters.buyboxStatus === "missing") pool = pool.filter((i) => buyboxIsEmpty(i.buybox));
    if (filters.replyStatus !== "all") pool = pool.filter((i) => replyState(i) === filters.replyStatus);
    if (filters.notBlastedDays > 0) {
      const cutoff = Date.now() - filters.notBlastedDays * 86400000;
      pool = pool.filter((i) => !i.lastBlastAt || new Date(i.lastBlastAt).getTime() < cutoff);
    }
    if (filters.region || filters.city || filters.type) pool = pool.filter((i) => matchesMarket(i, filters));
    // The cities they've financed in stand in for a missing buy-box area list,
    // so a Kirkland deal finds Kirkland flippers who never filled one in.
    pool = pool.map((i) => ({ ...i, fallbackAreas: marketsFromTags(i.tags).cities.map((c) => c.replace(/-/g, " ")) }));

    // Against a deal, areas and their own words are read the way the deal's
    // sends read them (shared/buybox.js matchBuybox `deal`).
    const survivors = applyBuyboxFilters(pool, parsed, { strict, deal });

    // Only investors with something on file are worth paying to rank. Sending
    // the blanks too costs real money to be told "no buy box" once per row,
    // and buries the documented fits under a wall of identical weak reasons.
    const rankable = survivors.filter((i) => !buyboxIsEmpty(i.buybox));
    const undocumented = survivors.filter((i) => buyboxIsEmpty(i.buybox));
    const candidates = rankable.slice(0, RANK_LIMIT);
    let rankings = [];
    let rankWarning = null;
    // No key means filter-only: the structured filters still work, they just
    // come back in the deterministic order with no reasons attached.
    if (candidates.length && aiApiKey) {
      try {
        rankings = await rankInvestors({ target, candidates, aiApiKey, extraInstructions });
      } catch (e) {
        // A ranking failure must not lose the search: the filter already did
        // the honest structural work, so fall back to its scores and say so.
        if (e.http === 502) rankWarning = e.message;
        else throw anthropicErrorToHttp(e);
      }
    }

    const byId = new Map(rankings.map((r) => [r.contactId, r]));
    // Ranked (or at least documented) fits first; the undocumented tail keeps
    // its place at the bottom so the book stays complete without pretending
    // a blank buy box is a match.
    const results = [...candidates, ...undocumented]
      .map((c) => {
        const r = byId.get(c.contactId);
        const score = r?.score ?? c.match.score;
        return {
          contactId: c.contactId,
          name: c.name,
          buybox: c.buybox,
          lastBlastAt: c.lastBlastAt,
          onLiveDeal: c.onLiveDeal,
          match: c.match,
          // No ranking (no key, or the call failed) → fall back to the
          // filter's own score, banded the same way the ranker bands its
          // own, so an undocumented buy box reads as the long shot it is
          // rather than being flattered to "possible".
          score,
          fit: r?.fit || fitFor(score),
          reason: r?.reason || "",
          ranked: Boolean(r),
        };
      })
      .sort((a, b) => b.score - a.score);

    return {
      results,
      scanned: pool.length,
      filtered: survivors.length,
      documented: rankable.length,
      undocumented: undocumented.length,
      shortlisted: candidates.length,
      rankedByAi: rankings.length,
      truncated: rankable.length > candidates.length,
      warnings: rankWarning ? [rankWarning] : [],
    };
  }

  router.post("/search", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = await getSettings(locationId);
      const question = String(req.body?.query || "").trim();
      const strict = req.body?.strict === true;
      const extraInstructions = String(saved?.enrichExtraInstructions || "").trim();

      // A chip edit (or the plain structured filters) re-runs against a query
      // the UI already holds — no parse call, so it's instant, free, and works
      // without an Anthropic key at all. Only free text needs the model.
      const aiApiKey = String(saved?.aiApiKey || "").trim();
      let parsed;
      if (req.body?.parsed) {
        parsed = normalizeQuery(req.body.parsed);
      } else {
        if (!question) return res.status(400).json({ error: "query required" });
        requireAiKey(saved);
        try {
          parsed = await parseBuyboxQuery({ query: question, aiApiKey, extraInstructions });
        } catch (e) { throw anthropicErrorToHttp(e); }
      }

      if (queryIsEmpty(parsed)) {
        return res.json({
          ok: true, parsed, results: [], scanned: 0, filtered: 0, ranked: 0, truncated: false,
          empty: true,
          reason: "Nothing to filter on — name an area, a price, a property type, or a rehab level.",
        });
      }

      const out = await shortlist({
        locationId, parsed,
        target: { question: question || null, query: parsed },
        aiApiKey, extraInstructions, strict,
        filters: readFilters(req.body),
      });
      res.json({ ok: true, parsed, ...out });
    } catch (err) { fail(res, err); }
  });

  router.post("/match", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offerId = String(req.body?.offerId || "").trim();
      if (!offerId) return res.status(400).json({ error: "offerId required" });
      const offer = await store.getOffer(offerId);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "offer not found" });
      if (!offer.deal) return res.status(400).json({ error: "this offer is not tracked as a deal" });

      const saved = await getSettings(locationId);
      // The query comes from the deal's own numbers, so no parse call and no
      // key needed — the key only buys AI ranking and the per-investor reason.
      const aiApiKey = String(saved?.aiApiKey || "").trim();
      const target = dealToQuery(offer);
      // Investors already on the deal are ranked out, not greyed out — the
      // question this answers is "who else", and the linked ones come back
      // separately so the UI can show them as already-linked.
      const linked = (offer.deal.investors || []).map((i) => ({ contactId: i.contactId, name: i.name, status: i.status }));
      // The deal as the deal sends read it: "Eastside" holds a Bellevue deal,
      // "West Seattle" doesn't hold Green Lake (2026-11-09).
      const areas = addressAreas(offer.address);
      const deal = dealTarget({
        city: areas.find((a) => !/^\d{5}$/.test(a)) || "", zip: areas.find((a) => /^\d{5}$/.test(a)) || "",
        state: parseUsAddress(offer.address).state, rehabAppetite: target.query.rehabAppetite, asset: target.asset,
      });

      const out = await shortlist({
        locationId,
        parsed: target.query,
        target,
        aiApiKey,
        extraInstructions: String(saved?.enrichExtraInstructions || "").trim(),
        strict: req.body?.strict === true,
        excludeIds: new Set(linked.map((i) => i.contactId)),
        filters: readFilters(req.body),
        deal,
      });

      res.json({
        ok: true,
        offer: { id: offer.id, address: offer.address, stage: offer.deal.stage },
        parsed: target.query,
        linked,
        ...out,
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- blast ---------- */

  // Bulk-apply a GHL tag to a shortlist so a workflow can text/email them the
  // deal. Same double gate as the agent-outreach import: live only when the
  // caller explicitly asks AND the server allows it.
  router.post("/blast", bookWrite, async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactIds = Array.isArray(req.body?.contactIds) ? req.body.contactIds.slice(0, 200) : [];
      if (!contactIds.length) return res.status(400).json({ error: "contactIds required" });

      const saved = await getSettings(locationId);
      const prefix = sanitizeTag(saved?.dispoBlastTagPrefix || "dispo") || "dispo";
      // Deal-scoped tag (e.g. "dispo-2010-ne-54th-st") so the GHL workflow can
      // target this blast alone; falls back to the bare prefix when no label
      // was supplied. The trigger tag fires the workflow.
      const label = sanitizeTag(req.body?.label);
      const blastTag = label ? sanitizeTag(`${prefix}-${label}`) : prefix;
      const applyTag = req.body?.applyTag !== false;
      const dryRun = req.body?.dryRun !== false || !DISPO_BLASTS_ENABLED;

      // The app-side blast: the deal in one text per buyer, staggered, sent
      // by the scheduler. Needs the deal (offerId). Tags the deal's own blast
      // tag for GHL filtering but never the trigger tag — the workflow must
      // not text them as well.
      if (req.body?.sendWith === "app") {
        const offerId = String(req.body?.offerId || "").slice(0, 64);
        if (!offerId) return res.status(400).json({ error: "sendWith app needs offerId — blast from the deal" });
        const offer = await store.getOffer(offerId);
        if (!offer || offer.locationId !== locationId || !offer.deal) return res.status(404).json({ error: "deal not found" });
        const investors = [];
        for (const contactId of contactIds) {
          const row = await store.getInvestor(locationId, contactId);
          // How to reach them (a text, or an email when there's no phone)
          // and whether they've ever written back (the how-we-found-you line).
          if (row) { const i = hydrate(row); investors.push({ contactId, name: i.name, ...reachOf(i) }); }
        }
        // `note`: the operator's one line about the deal for this blast, in
        // place of the package headline. `wave`: which send of the deal this
        // is, for the record — the next one unless the caller says.
        const note = String(req.body?.note || "").slice(0, 200);
        const wave = Math.max(1, Math.round(Number(req.body?.wave) || (offer.deal?.blasts?.length || 0) + 1));
        const r = await blastFromApp({ locationId, client, offer, investors, saved, dryRun: req.body?.dryRun !== false, label: label || slugStreet(offer.address), wave, note });
        return res.json({ ok: true, sendWith: "app", blastTag: r.blastTag, ...r });
      }

      // The tag-and-workflow blast doesn't go through blastFromApp, so it asks
      // here. Only when it names a deal — a bare prefix blast isn't one deal's.
      const taggedOfferId = String(req.body?.offerId || "").slice(0, 64);
      let luxuryLot = false;
      if (taggedOfferId) {
        const dealOffer = await store.getOffer(taggedOfferId).catch(() => null);
        const paused = dealOffer?.locationId === locationId ? dealOutreachPaused(dealOffer.deal) : null;
        if (paused) return res.status(409).json({ error: outreachPausedReason(paused, dealOffer.address), paused });
        luxuryLot = dealOffer?.locationId === locationId && isLuxuryTarget({ asset: dealToQuery(dealOffer).asset });
      }

      const warnings = [];
      // An opt-out on any channel (Matt, 2026-11-09): the workflow would text
      // or email them the deal, so they're left off, as a wave leaves them
      // off. The book row carries GHL's DND and the tags; the record (one
      // read for the list) carries "wrong number" and "take me off".
      const optedOutIds = await optedOutContactIds({ store, locationId }).catch(() => null);
      const OPTED_OUT = "they opted out (text or email)";
      // The luxury lane is called, one at a time (Matt, 2026-12-03), as the
      // app-side blast already has it (dispo-autopilot.js queueBlastDrafts):
      // a builder the lot finder brought in is never tagged into a blast, and
      // a luxury lot's blast leaves off everyone on the Luxury → Buyers list
      // (shared/luxury-buyers.js). A builder who came in the ordinary way
      // still gets the land and teardown deals they buy.
      const LUXURY_CALL = "a luxury-lane call";
      const results = await mapPool(contactIds, 2, async (contactId) => {
        try {
          const row = await store.getInvestor(locationId, contactId);
          if (!row) return { contactId, ok: false, error: "unknown investor" };
          if (isBlockedBuyer({ dnd: row.doc?.dnd, tags: row.doc?.tags || [] }) || optedOutIds?.has(contactId)) {
            return { contactId, ok: false, skipped: true, error: OPTED_OUT };
          }
          const inv = hydrate(row);
          if (laneBuilder(inv)) return { contactId, ok: false, skipped: true, error: LUXURY_CALL };
          if (luxuryLot) {
            const readRow = await store.getInvestorRead?.(locationId, contactId).catch(() => null);
            const read = readRow ? cleanRead(readRow.doc) : null;
            if (callOnlyBuyer({ ...inv, markets: marketsFromTags(inv.tags), read })) return { contactId, ok: false, skipped: true, error: LUXURY_CALL };
          }
          if (dryRun) {
            return { contactId, ok: true, dryRun: true, name: row.name, lastBlastAt: row.lastBlastAt };
          }
          await sleep(150);
          // Confirm the contact still exists before tagging — an investor
          // deleted in GHL since the last sync would otherwise 404 mid-batch.
          // An opt-out in GHL since the last sync counts too. The GHL client
          // retries a 429 or a blip itself (ghl.js makeClient), so no wrapper.
          const live = await getContact(client, contactId);
          if (bookDnd(live)) return { contactId, ok: false, skipped: true, error: OPTED_OUT };
          await addContactTags(client, contactId, [blastTag, ...(applyTag ? [DISPO_TAG] : [])]);
          const at = new Date().toISOString();
          await store.setInvestorStatus(locationId, contactId, { lastBlastAt: at });
          // The record: this deal went out to them. The blast knows its
          // label, not its deal; the label is the street line by convention
          // and blastTagged() matches it back to the deal on read.
          await recordEvent({ store, locationId, contactId, party: "investor", type: "blast_sent", at, address: label || "",
            source: "blast", ref: blastTag, data: { tag: blastTag, label: label || "" } });
          return { contactId, ok: true, name: row.name, tagged: true, blastedAt: at };
        } catch (e) {
          warnings.push(`${contactId}: ${e.message}`);
          return { contactId, ok: false, error: e.message };
        }
      });

      // The deal remembers what it was blasted under, so the feedback package
      // can find every recipient later without guessing from the label.
      const offerId = String(req.body?.offerId || "").slice(0, 64);
      if (offerId && !dryRun) {
        try {
          const full = await store.getOffer(offerId);
          if (full?.deal && full.locationId === locationId) {
            full.deal.blastTags = [...new Set([...(full.deal.blastTags || []), blastTag])];
            await store.updateOffer(full.id, full);
          }
        } catch (e) { warnings.push(`deal tag record: ${e.message}`); }
      }
      res.json({
        ok: true, dryRun, blastsEnabled: DISPO_BLASTS_ENABLED,
        blastTag, triggerTag: applyTag ? DISPO_TAG : null,
        results,
        blasted: results.filter((r) => r.ok && r.tagged).length,
        warnings,
      });
    } catch (err) { fail(res, err); }
  });

  const slugStreet = (address) => sanitizeTag(String(address || "").split(",")[0]);

  /* ---------- pre-sell (shared/pre-contract.js, 2026-10-15) ---------- */

  // A listed house we're about to sign, put to the best few buyers first:
  // of eight listed-house contracts seven fell through, one signed with no
  // buyer at all. Body: { offerId, count = 3, dryRun }. Drafts only — each
  // waits in the outbox for your Send and nothing is scheduled. The text never
  // says "under contract" and carries no link (blast-text.js presellMessage).
  // Who it went to is saved on the offer (offer.presell); the ones you sent
  // join the deal when it's promoted.
  router.post("/presell", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const offerId = String(req.body?.offerId || "").slice(0, 64);
      if (!offerId) return res.status(400).json({ error: "offerId required" });
      const offer = await store.getOffer(offerId);
      if (!offer || offer.locationId !== locationId) return res.status(404).json({ error: "offer not found" });
      if (offer.deal) return res.status(409).json({ error: "already a deal — send it from the deal" });
      const count = Math.max(1, Math.min(10, Math.round(Number(req.body?.count) || PRESELL_MIN_BUYERS)));
      const dryRun = req.body?.dryRun === true;
      // The best fits of everyone who buys where it is. Never one it already went to.
      const had = new Set(offer.presell?.contactIds || []);
      const picks = (await matchForDeal(locationId, offer, { exclude: "blasted" })).results
        .filter((r) => !had.has(r.contactId)).slice(0, count);
      if (!picks.length) return res.json({ ok: true, dryRun, drafted: 0, rows: [], reason: "no buyers fit this house yet" });
      // Not a deal yet, so the buyer price is our number plus the default fee.
      const saved = await getSettings(locationId);
      const r = await queueBlastDrafts({ store, locationId, offer, investors: picks, saved: { ...saved, wholesaleFee: effectiveSettings(saved).wholesaleFee },
        now: Date.now(), dryRun, presell: true, label: "presell" });
      let presell = offer.presell || null;
      const ids = (r.rows || []).filter((x) => x.draftId).map((x) => x.contactId);
      if (!dryRun && ids.length) {
        const full = await store.getOffer(offer.id);
        presell = { at: new Date().toISOString(), contactIds: [...new Set([...(full.presell?.contactIds || []), ...ids])] };
        full.presell = presell;
        await store.updateOffer(full.id, full);
      }
      res.json({ ok: true, dryRun, drafted: r.drafted, rows: r.rows, price: r.price, presell });
    } catch (err) { fail(res, err); }
  });

  /**
   * blastFromApp({ locationId, client, offer, investors, saved, dryRun, label, wave })
   *
   * The deal as staggered outbound drafts (dispo-autopilot.js), plus the
   * deal's own blast tag on each contact and a `blasts` entry on the deal so
   * the morning catch-up and the feedback package know. Never the trigger tag.
   */
  async function blastFromApp({ locationId, client, offer, investors = [], saved = null, dryRun = false, label = "", wave = 1, now = Date.now(), startAfterMs = 0, note = "" }) {
    // Somebody is probably taking this one. Every app blast comes through
    // here — the button, the blast on promote, the morning catch-up — so this is
    // the one place that has to ask.
    const paused = dealOutreachPaused(offer?.deal);
    if (paused) {
      return { queued: 0, drafted: 0, dryRun: Boolean(dryRun), scheduled: false, paused,
               reason: outreachPausedReason(paused, offer?.address), rows: [], price: 0, blastTag: "" };
    }
    const settings = saved || await getSettings(locationId);
    const prefix = sanitizeTag(settings?.dispoBlastTagPrefix || "dispo") || "dispo";
    const blastTag = sanitizeTag(`${prefix}-${label || slugStreet(offer.address) || "deal"}`);
    const r = await queueBlastDrafts({ store, locationId, offer, investors, saved: settings, now, dryRun, sendsEnabled: CARD_SENDS_ENABLED, blastsEnabled: DISPO_BLASTS_ENABLED, label: blastTag, startAfterMs, note });
    if (!dryRun && (r.queued || r.drafted)) {
      const warnings = [];
      await mapPool(investors, 2, async (inv) => {
        try { await sleep(120); await addContactTags(client, inv.contactId, [blastTag]); }
        catch (e) { warnings.push(`${inv.contactId}: tag: ${e.message}`); }
      });
      const full = await store.getOffer(offer.id);
      if (full?.deal) {
        full.deal.blastTags = [...new Set([...(full.deal.blastTags || []), blastTag])];
        // Who this send went to, so the next never picks them again, sent
        // or not (shared/buyer-score.js blastedTo).
        const contactIds = [...new Set((r.rows || []).filter((x) => x.draftId).map((x) => x.contactId))];
        full.deal.blasts = [...(full.deal.blasts || []), { at: new Date(now).toISOString(), count: investors.length, queued: r.queued, drafted: r.drafted, via: "app", wave, tag: blastTag, contactIds }];
        await store.updateOffer(full.id, full);
      }
      r.warnings = warnings;
    }
    return { ...r, blastTag };
  }

  /**
   * resumeWave({ locationId, offer, saved, now, startAfterMs }) → resumePulledBack's result
   *
   * Resume after Stop (the offers router's POST /:id/deal/outreach): the deal
   * texts Stop pulled back go again (dispo-autopilot.js resumePulledBack), to
   * the buyers who still fit it. The resume is stamped on the last send.
   */
  async function resumeWave({ locationId, offer, saved = null, now = Date.now(), startAfterMs = 0 }) {
    const paused = dealOutreachPaused(offer?.deal);
    if (paused) return { pulledBack: 0, dropped: 0, queued: 0, drafted: 0, rows: [], paused, reason: outreachPausedReason(paused, offer?.address) };
    const settings = saved || await getSettings(locationId);
    // Not a buyer who has had it since by another way: texted by hand while it
    // was stopped (2026-11-09: 4334's builders), or by a send the app recorded.
    const eligible = async () => {
      const had = sentTo(offer, await store.listContactEventsSince(locationId, offer?.deal?.createdAt || new Date(now - 365 * 86400000).toISOString(), { types: DEAL_SENT_TYPES, limit: 20000 }).catch(() => []));
      return (await matchForDeal(locationId, offer, { exclude: "none" })).results.filter((r) => !had.has(r.contactId));
    };
    const r = await resumePulledBack({ store, locationId, offer, saved: settings, now, startAfterMs, sendsEnabled: CARD_SENDS_ENABLED, blastsEnabled: DISPO_BLASTS_ENABLED,
      deps: { eligible } });
    if (r.queued || r.drafted) {
      const full = await store.getOffer(offer.id);
      const last = full?.deal?.blasts?.at(-1);
      if (last) { last.resumedAt = new Date(now).toISOString(); await store.updateOffer(full.id, full); }
    }
    return r;
  }

  /**
   * emailDealToBuyer({ locationId, offer, contactId, now }) → { ok, status, draftId, address, reason? }
   *
   * One buyer asked for this deal by email (reply-agent.js, 2026-10-15): the
   * same deal a wave writes, as an email to them alone. It waits in the
   * outbox unless emailed deals send themselves (dispoAutopilot.email
   * .autoSend). Not a wave: the deal's blasts list is left alone, so the wave
   * clock and counts don't move. A text of it still queued for them stays
   * queued: they get both.
   */
  async function emailDealToBuyer({ locationId, offer, contactId, now = Date.now() }) {
    if (!offer?.deal) return { ok: false, reason: "not a deal" };
    // They asked for it: a stop or a soft commit doesn't hold an answer
    // (2026-10-28), only the deal going to someone else.
    if (spokenForSomeoneElse(offer.deal, contactId)) return { ok: false, reason: outreachPausedReason(dealOutreachPaused(offer.deal), offer.address), address: offer.address };
    const row = await store.getInvestor(locationId, contactId).catch(() => null);
    const doc = row?.doc || {};
    if (!doc.email) return { ok: false, reason: "no email on file for them", address: offer.address };
    const settings = await getSettings(locationId);
    const r = await queueBlastDrafts({
      store, locationId, offer, saved: settings, now, sendsEnabled: CARD_SENDS_ENABLED, blastsEnabled: DISPO_BLASTS_ENABLED,
      label: (offer.deal.blastTags || []).at(-1) || "",
      // They just wrote to us: no how-we-found-you line.
      // The email only: the text of it already went, or goes on its own.
      investors: [{ contactId, name: row?.name || doc.name || "", email: doc.email, phone: doc.phone || "", tags: doc.tags || [], channel: "email", lastRepliedAt: new Date(now).toISOString(), asked: true }],
    });
    const one = r.rows?.[0];
    if (!one?.draftId) return { ok: false, reason: one?.reason || r.reason || "nothing drafted", address: offer.address };
    return { ok: true, status: one.status, draftId: one.draftId, address: offer.address };
  }

  /**
   * rankedForDeal(locationId, offer) → { target, linked, ranked, considered }
   *
   * Every active buyer scored against this deal (buyer-score.js), highest
   * first, with their tier and whether they've already been sent it. The one
   * ranking the page, the autopilot's deal sends and the dataroom guard all read.
   */
  async function rankedForDeal(locationId, offer) {
    const dq = dealToQuery(offer);
    const q = dq.query;
    const areas = addressAreas(offer.address);
    const city = areas.find((a) => !/^\d{5}$/.test(a)) || "";
    const zip = areas.find((a) => /^\d{5}$/.test(a)) || "";
    // The house's own facts a buyer's dealbreakers can refuse: its street
    // (the buyer-view checks or a hand-ticked chip), a ferry-only island, a
    // house buyers can already see on the MLS.
    const checkFlags = (offer.snapshot?.checks?.flags || []).map((f) => f?.key);
    const target = dealTarget({ city, zip, state: parseUsAddress(offer.address).state, priceMin: q.priceMin, priceMax: q.priceMax, rehabAppetite: q.rehabAppetite,
      propertyTypes: q.propertyTypes || [], lotMin: q.lotMin ?? null, asset: dq.asset,
      site: siteFlagsOf(offer), island: FERRY_ONLY_ZIPS.has(zip) || checkFlags.includes("thin_island"), onMarket: checkFlags.includes("exposure") });
    const linked = new Set((offer.deal?.investors || []).map((i) => i.contactId));
    // A deal texted by hand (deal_hand_sent) is a deal they have, like one the app sent.
    const blasted = blastedTo(offer, {
      events: await store.listContactEventsSince(locationId, new Date(Date.now() - 365 * 86400000).toISOString(), { types: DEAL_SENT_TYPES, limit: 20000 }).catch(() => []),
      drafts: await store.listReplyDrafts(locationId, { status: ["draft", "scheduled", "sending"], limit: 5000 }).catch(() => []),
    });
    // A buyer carrying one of the deal's blast tags has had it, whether or not
    // anything else recorded it — 1510 Maple Lane's eighteen mobile home
    // buyers were emailed by a script on 9/28 that left the tag and nothing else.
    const dealTags = new Set((offer.deal?.blastTags || []).map((t) => String(t || "").toLowerCase()).filter(Boolean));
    const tagged = (i) => dealTags.size > 0 && (i.tags || []).some((t) => dealTags.has(String(t || "").toLowerCase()));
    const book = (await scoredBook(locationId, { status: "active" })).filter((i) => !linked.has(i.contactId));
    const ranked = book
      .map((i) => { const r = rankForDeal(i, target); return { ...i, rank: r.score, rankParts: r.parts, rankReasons: r.reasons, alreadyBlasted: blasted.has(i.contactId) || tagged(i) }; })
      .sort((a, b) => b.rank - a.rank);
    return { target, linked, ranked, considered: book.length };
  }

  /**
   * matchForDeal(locationId, offer, { exclude }) → { results, target }
   *
   * Who the autopilot sends a deal to (Matt, 2026-10-21): everyone who
   * bought in its city or told us they buy in its city, zip or region, best
   * fit first, whatever their tier, with no cap. Not anyone whose own buy box
   * or dealbreakers rule it out, on a live deal elsewhere, unreachable, or
   * already sent it (shared/buyer-score.js pickDealBuyers).
   */
  async function matchForDeal(locationId, offer, { exclude = "blasted" } = {}) {
    const saved = await getSettings(locationId);
    const da = normalizeDispoAutopilot(saved.dispoAutopilot);
    const { target, ranked } = await rankedForDeal(locationId, offer);
    const results = pickDealBuyers(ranked, { exclude, ...dealOptions(target, da) })
      .map((i) => ({ contactId: i.contactId, name: i.name, tier: i.tier, rank: i.rank, areaFit: i.rankParts?.areaFit || null, reasons: i.rankReasons, ...reachOf(i) }));
    return { results, target };
  }

  // What the pick needs to know beyond the area: a mobile home goes by who
  // buys them, land by who builds (shared/buyer-score.js pickDealBuyers), and
  // a buyer with no phone may come in to be emailed when email drafting is on.
  function dealOptions(target, da) {
    return { manufactured: isManufacturedTarget(target), land: isLandTarget(target), luxuryLot: isLuxuryTarget(target), email: da.email.draft };
  }

  // How to reach a buyer, carried onto a deal's send list so the queue can
  // pick the channel and the how-we-found-you line (dispo-autopilot.js), and
  // whether they opted out (`dnd`, 2026-11-09), so the Find buyers blast
  // skips them like a wave does.
  function reachOf(i = {}) {
    return { phone: i.phone || "", email: i.email || "", tags: i.tags || [], lastRepliedAt: i.lastRepliedAt || "", dealsBy: dealsByOf(i), dnd: Boolean(i.dnd) };
  }

  /** rankBuyerForDeal(locationId, offer, contactId) → { rank, tier } | null — for the dataroom guard. */
  async function rankBuyerForDeal(locationId, offer, contactId) {
    const { ranked } = await rankedForDeal(locationId, offer);
    const i = ranked.find((x) => x.contactId === contactId);
    return i ? { rank: i.rank, tier: i.tier, reasons: i.rankReasons } : null;
  }

  /* ---------- the check-in between deals ---------- */

  // Status: the switches, what the broker allows, the last run, and who
  // today's run would pick (counts only — a dry run lists them).
  router.get("/pulse", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const saved = await getSettings(locationId);
      const cursor = await store.getJobCursor?.(locationId, PULSE_CURSOR).catch(() => null);
      const plan = await planBuyerPulse({ locationId, saved, store, deps: { book: (loc) => scoredBook(loc, { status: "active" }) } });
      res.json({
        ok: true, settings: plan.settings, sendsEnabled: CARD_SENDS_ENABLED, blastsEnabled: DISPO_BLASTS_ENABLED,
        counts: plan.counts, wouldPick: plan.picks.length,
        lastRunAt: cursor?.doc?.lastDaily || null, last: cursor?.doc?.last || null, run: cursor?.doc?.run || null,
        tries: cursor?.doc?.tries || 0, failed: Boolean(cursor?.doc?.failed), job: getBuyerPulseJob(locationId),
      });
    } catch (err) { fail(res, err); }
  });

  // Run now. A dry run (the default) picks and reports and touches nothing.
  router.post("/pulse/run", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = await getSettings(locationId);
      const dryRun = req.body?.dryRun !== false;
      const limit = req.body?.limit != null ? Number(req.body.limit) : null;
      const job = startBuyerPulse({
        client, locationId, saved, store, sendsEnabled: CARD_SENDS_ENABLED, blastsEnabled: DISPO_BLASTS_ENABLED,
        deps: { ...(router.conversationDepsFor?.({ locationId, client, saved }) || {}), book: (loc) => scoredBook(loc, { status: "active" }) },
        trigger: "manual", dryRun, limit,
      });
      res.json({ ok: true, job });
    } catch (err) { fail(res, err); }
  });

  // A few sample pulse checks, written as they would be today and never
  // sent (2026-10-05) — the agent check-in's "write 3 samples", for buyers.
  router.post("/pulse/preview", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = await getSettings(locationId);
      const out = await previewBuyerPulse({ client, locationId, saved, store, limit: req.body?.limit ?? 3,
        deps: { book: (loc) => scoredBook(loc, { status: "active" }) } });
      res.json({ ok: true, ...out });
    } catch (err) { fail(res, err); }
  });

  /* ---------- the walkthrough texts ---------- */

  // Who is owed a walkthrough text right now (the reminder the afternoon
  // before, the follow-up after), as the tick would see it. Reads only.
  router.get("/showings/preview", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const saved = await getSettings(locationId);
      const r = await runShowingSweep({ client, locationId, saved, store, dryRun: true });
      res.json({ ok: true, settings: normalizeDispoAutopilot(saved.dispoAutopilot).showings, sendsEnabled: CARD_SENDS_ENABLED, blastsEnabled: DISPO_BLASTS_ENABLED, ...r });
    } catch (err) { fail(res, err); }
  });

  router.scoredBook = scoredBook;
  router.matchForDeal = matchForDeal;
  router.rankBuyerForDeal = rankBuyerForDeal;
  router.blastFromApp = blastFromApp;
  router.resumeWave = resumeWave;
  router.emailDealToBuyer = emailDealToBuyer;

  return router;
}
