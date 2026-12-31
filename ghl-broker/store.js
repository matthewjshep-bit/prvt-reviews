// store.js — data access for the offer generator, with two interchangeable
// backends:
//   • Postgres (used when DATABASE_URL is set) — the production backend.
//   • JSON file (fallback) — so the broker boots and offers persist in dev
//     without a database. Ephemeral on Render, fine for local development.
//
// Both backends expose the SAME async API. Callers never branch on backend.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { laneOfDraft } from "./shared/draft-lane.js";
import { dbEnabled, query, migrate } from "./db.js";
import { DEAL_SENT_TYPES as DEAL_SEND_EVENT_TYPES } from "./shared/buyer-score.js";
import { OFFER_LIST_FIELDS, LEAN_CALC_SETTINGS, LEAN_CASH_FIELDS, LEAN_DEAL_DROPS, toListOffer, leanOfferDoc, effectiveStatus, OPEN_STATUSES } from "./shared/offer-status.js";
import { SELLER_EVENT_TYPES, SELLER_PARTY, SELLER_TAGS_DEFAULT, sellerTagLikes, tagMatches } from "./shared/offer-type.js";

// pg hands bigint back as a string and real as a float; the API speaks numbers.
const videoRow = (r) => ({
  ...r,
  sizeBytes: r.sizeBytes == null ? null : Number(r.sizeBytes),
  durationS: r.durationS == null ? null : Number(r.durationS),
});

const nowIso = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
// An app error that comes back after this many quiet days is reopened (both backends).
export const APP_ERROR_REOPEN_DAYS = 3;

// listReplyDraftLedger's trim, both backends: the outbound fields that name
// the mechanism and its subject. Change the SQL and this together.
// `standard` and `detailKind`: which fixed text went and what a check-in
// named, for the text scoreboard (ghl-broker/outreach-scorecard.js).
// `promptVersion`: which prompt wrote it, for what-happened-next
// (ghl-broker/reply-outcomes.js).
const DRAFT_LEDGER_OUTBOUND = ["kind", "offerId", "address", "forMatt", "step", "label", "segment", "reason", "standard", "detailKind"];
export function draftLedgerRow(d = {}) {
  const keep = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
  return {
    ...keep(d, ["id", "locationId", "contactId", "status", "createdAt", "contactName", "sendAt", "sentAt", "autoSent", "intent", "party", "channel", "promptVersion"]),
    hasInbound: Boolean(String(d.inbound || "").trim()),
    ...(d.outbound && typeof d.outbound === "object" ? { outbound: keep(d.outbound, DRAFT_LEDGER_OUTBOUND) } : {}),
  };
}

// listReplyDraftActivity, both backends: the Offers table's read (GET
// /api/offers?activity=1&next=1, ghl-broker/offers-list.js). Exactly the
// fields its consumers touch — mergeDraftActivity and floatSentIndex
// (shared/last-activity.js, shared/paper-follows.js), and nextFollowUp's
// threadTimes, nudgeTimes and threadHealth (shared/follow-up.js,
// shared/thread-health.js). `inbound` stays whole: threadHealth reads its
// words (pending/sold, annoyed), and it is a text, not the ~10KB of prompt
// context a whole draft carries. Every value comes off the doc, as the whole
// draft would give it. Change draftActivityQuery and this together.
export const DRAFT_ACTIVITY_FIELDS = ["id", "jobId", "locationId", "contactId", "status", "createdAt", "updatedAt", "sendAt", "sentAt", "autoSent", "intent", "answeredBy", "inbound"];
export const DRAFT_ACTIVITY_OUTBOUND = ["kind", "offerId", "step"];
export function draftActivityRow(d = {}) {
  const keep = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
  return {
    ...keep(d, DRAFT_ACTIVITY_FIELDS),
    ...(d.delivery?.status ? { delivery: { status: d.delivery.status } } : {}),
    ...(d.outbound && typeof d.outbound === "object" && !Array.isArray(d.outbound) ? { outbound: keep(d.outbound, DRAFT_ACTIVITY_OUTBOUND) } : {}),
  };
}
export function draftActivityQuery({ locationId, since = null, limit = 4000 }) {
  const params = [locationId];
  let where = "";
  if (since) { params.push(since); where += ` and created_at >= $${params.length}`; }
  params.push(Math.max(1, Math.round(Number(limit) || 0)));
  const field = (k) => `'${k}', doc->'${k}'`;
  const out = (k) => `'${k}', doc #> '{outbound,${k}}'`;
  return {
    text: `select jsonb_strip_nulls(jsonb_build_object(
         ${DRAFT_ACTIVITY_FIELDS.map(field).join(", ")},
         'delivery', case when doc #>> '{delivery,status}' <> '' then jsonb_build_object('status',doc #> '{delivery,status}') end,
         'outbound', case when jsonb_typeof(doc->'outbound') = 'object' then jsonb_build_object(${DRAFT_ACTIVITY_OUTBOUND.map(out).join(", ")}) end
       )) as doc
       from reply_drafts where location_id = $1${where}
       order by created_at desc limit $${params.length}`,
    params,
  };
}

// listSentDraftsBetween, both backends: the delivery check's read
// (delivery-watch.js). Sent drafts with a GHL message id, sent in
// [fromIso, toIso), not yet given a delivery verdict, oldest first. sentAt is
// an ISO string on the doc, so the window compares as text in both. Change
// the SQL and sentDraftInWindow together.
export function sentDraftsBetweenQuery({ locationId, fromIso, toIso, limit = 100 }) {
  return {
    text: `select doc from reply_drafts
       where location_id = $1 and status = 'sent'
         and (doc->>'sentAt') >= $2 and (doc->>'sentAt') < $3
         and coalesce(doc->>'ghlMessageId', '') <> ''
         and coalesce(jsonb_typeof(doc->'delivery'), 'null') = 'null'
       order by (doc->>'sentAt') asc limit $4`,
    params: [locationId, fromIso, toIso, Math.max(1, Math.round(Number(limit) || 0))],
  };
}
export function sentDraftInWindow(d, { locationId, fromIso, toIso }) {
  const at = String(d?.sentAt || "");
  return d?.locationId === locationId && d.status === "sent" && Boolean(at) && at >= fromIso && at < toIso
    && Boolean(String(d.ghlMessageId || "")) && d.delivery == null;
}

// listLaneSends, both backends: the lane breaker's read (lane-breaker.js).
// One kind's sent texts since `sinceIso` that answer nothing of theirs (no
// inbound) and aren't emails, trimmed to what says how each went: newest
// first ("desc", the rolling window) or oldest first ("asc", today's first
// sends), and up to `untilIso` when given (the STOP window: sends old enough
// for a STOP to have come). Change the SQL and laneSendRow/laneSendInWindow
// together. reply_drafts_lane_sends_idx (schema.pg.sql) is this query's index.
const LANE_SEND_FIELDS = ["id", "contactId", "sentAt", "ghlMessageId", "channel", "delivery", "laneRead", "autoSent"];
export function laneSendsQuery({ locationId, kind, sinceIso, untilIso = null, order = "desc", limit = 50 }) {
  const until = untilIso ? `\n         and (doc->>'sentAt') <= $5` : "";
  return {
    text: `select jsonb_build_object(${LANE_SEND_FIELDS.map((k) => `'${k}', doc->'${k}'`).join(", ")}, 'kind', doc #> '{outbound,kind}') as doc
       from reply_drafts
       where location_id = $1 and status = 'sent'
         and (doc #>> '{outbound,kind}') = $2
         and (doc->>'sentAt') >= $3${until}
         and coalesce(length(btrim(doc->>'inbound')), 0) = 0
         and coalesce(doc->>'channel', 'sms') <> 'email'
       order by (doc->>'sentAt') ${order === "asc" ? "asc" : "desc"} limit $4`,
    params: [locationId, kind, sinceIso, Math.max(1, Math.round(Number(limit) || 0)), ...(untilIso ? [untilIso] : [])],
  };
}
export function laneSendInWindow(d, { locationId, kind, sinceIso, untilIso = null }) {
  return d?.locationId === locationId && d.status === "sent" && d.outbound?.kind === kind
    && Boolean(d.sentAt) && String(d.sentAt) >= sinceIso && (!untilIso || String(d.sentAt) <= untilIso)
    && !String(d.inbound || "").trim() && (d.channel || "sms") !== "email";
}

// setLaneReadQuery, both backends: the breaker's verdict merged onto a sent
// draft in one statement, only while neither verdict is on it, so it never
// writes back a copy that loses the delivery check's own (delivery-watch.js
// writes the whole draft on its own tick).
export function setLaneReadQuery({ id, verdict }) {
  return {
    text: `update reply_drafts set doc = doc || jsonb_build_object('laneRead', $2::jsonb)
     where id = $1 and status = 'sent'
       and coalesce(jsonb_typeof(doc->'delivery'), 'null') = 'null'
       and coalesce(jsonb_typeof(doc->'laneRead'), 'null') = 'null'
     returning id`,
    params: [id, JSON.stringify(verdict)],
  };
}
export function laneSendRow(d = {}) {
  return { ...Object.fromEntries(LANE_SEND_FIELDS.map((k) => [k, d[k] === undefined ? null : d[k]])), kind: d.outbound?.kind ?? null };
}

// updateReplyDraftIf, both backends: write the draft only while it is still
// in `from` (the lane breaker turning a scheduled text back into a draft must
// never land on one the send loop has just claimed or sent).
export function updateReplyDraftIfQuery({ id, from, doc, at }) {
  return {
    text: `update reply_drafts set doc = $3, status = $4, updated_at = $5
     where id = $1 and status = $2
     returning doc`,
    params: [id, from, doc, doc?.status || "draft", at],
  };
}

/* ============================================================= *
 * Offer list query
 * ============================================================= */

// The offers list, built as { text, params } in one place so it can be
// exercised without a database (see offer-list-query.test.mjs).
//
// `lean` trims each doc to the table's fields (OFFER_LIST_FIELDS) in SQL, so
// the weight never leaves Postgres: ~1KB a row instead of ~9KB. That trim is
// what makes "load every offer for the location" affordable, which is the
// difference between the history page showing your book and showing the newest
// hundred rows of it.
// An offer's id in Postgres. Anything else can't be a row there, and binding
// it as a uuid would fail the whole query.
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The lean projection itself, shared by every lean read. Its JS twin is
// leanOfferDoc (shared/offer-status.js), which the file backend runs, so the
// two backends trim alike — change one, change the other.
//
// A deal rides along without its buyer feedback package and post-mortem
// (LEAN_DEAL_DROPS): hundreds of KB on a worked deal that no row is read for.
//
// `subjectHomeType` rides along so a row with no kind stored can still say
// what Zillow called it (shared/asset-type.js) — the snapshot it lives in
// is the weight this trim exists to drop.
//
// `calc` is a slice: the inputs, an allowlist of the frozen settings
// (LEAN_CALC_SETTINGS — the settings hold API keys, so never a denylist) and
// a few cash scalars. Without it every lean row lost its ARV, repairs, list
// price and terms, and the bot's "show our work" never had a figure to show.
// `draftInputs` is a held draft's figures (its own key: `draft` means draft).
// `soldAfter` and `engineWalkAway` are the price watch's sale and the
// engine's walk-away, for Lessons' "Houses we lost" (shared/lost-by.js), only
// when there is one; never `priceWatch` or `pricing`, which machines read.
function leanDocSql(ph) {
  const only = (path, keys) => `coalesce((select jsonb_object_agg(k, v)
             from jsonb_each(case when jsonb_typeof(doc #> '${path}') = 'object' then doc #> '${path}' end) as x(k, v)
             where k = any(${ph(keys)}::text[])), '{}'::jsonb)`;
  return `(coalesce((select jsonb_object_agg(k, v) from jsonb_each(doc) as e(k, v)
                  where k = any(${ph(OFFER_LIST_FIELDS)}::text[])), '{}'::jsonb)
        || case when jsonb_typeof(doc->'deal') = 'object'
             then jsonb_build_object('deal', (doc->'deal') - ${ph(LEAN_DEAL_DROPS)}::text[]) else '{}'::jsonb end
        || jsonb_build_object('subjectHomeType', coalesce(doc #>> '{snapshot,subjectInfo,homeType}',
             doc #>> '{snapshot,comps,result,info,homeType}', doc #>> '{draft,subjectInfo,homeType}'))
        || jsonb_build_object('subjectLotSqft', (select case when v ~ '^[0-9]+([.][0-9]+)?$' then nullif(v::numeric, 0) end
             from (select coalesce(doc #>> '{snapshot,subjectInfo,lotSqft}', doc #>> '{draft,subjectInfo,lotSqft}') as v) lot))
        || jsonb_strip_nulls(jsonb_build_object('soldAfter', doc #> '{priceWatch,sold}', 'engineWalkAway', doc #> '{pricing,walkAway}'))
        || jsonb_build_object('calc', jsonb_build_object(
             'inputs', doc #> '{calc,inputs}',
             'settings', ${only("{calc,settings}", LEAN_CALC_SETTINGS)}
               || jsonb_build_object('psa', jsonb_build_object('closingDays', doc #> '{calc,settings,psa,closingDays}')),
             'offers', jsonb_build_object('cash', ${only("{calc,offers,cash}", LEAN_CASH_FIELDS)})),
           'draftInputs', doc #> '{draft,inputs}')) as doc`;
}

export function offerListQuery({ locationId, contactId = null, ids = null, limit = 50, lean = false }) {
  const params = [locationId];
  const ph = (v) => `$${params.push(v)}`; // bind v, return its placeholder
  const col = lean ? leanDocSql(ph) : "doc";
  // `ids`: these offers only (listOffersByIds: the rows written since the
  // Offers page's book was last read, ghl-broker/offers-list.js createLeanBook).
  const where = (contactId ? ` and contact_id = ${ph(contactId)}` : "") + (ids ? ` and id = any(${ph(ids)}::uuid[])` : "");
  return {
    text: `select ${col} from offers
            where location_id = $1${where}
            order by created_at desc limit ${ph(limit)}`,
    params,
  };
}

// Every contact the app knows to be a homeowner (shared/offer-type.js: an
// offer to one is "Direct to seller"): the lot finder's owners, anyone with
// one of its events, a profile filed as an owner, and a profile whose stored
// GHL tags fit the seller patterns. One read for the location, ids only,
// never a GHL call. Stored tags are as last seen in GHL, so a contact tagged
// there since its profile was last read is missed until it is read again.
export function sellerContactIdsQuery({ locationId, tagPatterns = SELLER_TAGS_DEFAULT }) {
  const params = [locationId];
  const ph = (v) => `$${params.push(v)}`;
  return {
    text: `select contact_id as "contactId" from lot_owners where location_id = $1 and contact_id is not null
           union
           select contact_id from contact_events where location_id = $1 and type = any(${ph(SELLER_EVENT_TYPES)}::text[])
           union
           select contact_id from contact_profiles p
            where location_id = $1 and (party = ${ph(SELLER_PARTY)} or exists (
              select 1 from jsonb_array_elements_text(case when jsonb_typeof(p.tags) = 'array' then p.tags else '[]'::jsonb end) as t(tag)
               where lower(t.tag) like any(${ph(sellerTagLikes(tagPatterns))}::text[])))`,
    params,
  };
}

// Offers waiting on a send, among the location's newest `limit` (2026-11-09).
// The tick's two send retries used to read the newest 300 FULL documents,
// about 9KB each, every fifteen minutes, to find the few that matter:
//   autoSendPending   a clean offer that couldn't send itself yet
//                     (routes/offers.js retryPendingOfferSends)
//   floatedSince      also a float sent since then with no paper tried
//                     (sendPaperAfterSilence)
// Never a deal. The callers re-check every condition on the row; this only
// narrows, in SQL, so the documents that don't matter never leave Postgres.
// Built as { text, params } here so it gets a unit test without a database.
export function pendingSendsQuery({ locationId, limit = 300, floatedSince = null }) {
  const params = [locationId];
  const ph = (v) => `$${params.push(v)}`;
  const empty = (k) => `coalesce(doc->'${k}', 'null'::jsonb) in ('null'::jsonb, 'false'::jsonb)`;
  const newest = `select id from offers where location_id = $1 order by created_at desc limit ${ph(limit)}`;
  const waiting = [`jsonb_typeof(doc->'autoSendPending') = 'object'`];
  if (floatedSince) waiting.push(`(doc #>> '{proactive,realmCheckAt}' >= ${ph(floatedSince)} and ${empty("paperAfterFloat")})`);
  return {
    text: `select doc from offers
            where id in (${newest})
              and ${empty("deal")}
              and (${waiting.join(" or ")})
            order by created_at desc`,
    params,
  };
}

// Names for a handful of contacts (2026-11-09): the investor book's, then the
// contact record's. Flow read the whole investor book (about 3.5MB) on every
// thirty-second poll for the few names its feed was missing.
export function contactNamesQuery({ locationId, ids = [] }) {
  return {
    text: `select contact_id as "contactId", name, 0 as pri from investors
            where location_id = $1 and contact_id = any($2::text[]) and coalesce(name, '') <> ''
           union all
           select contact_id as "contactId", name, 1 as pri from contact_profiles
            where location_id = $1 and contact_id = any($2::text[]) and coalesce(name, '') <> ''
           order by pri`,
    params: [locationId, ids],
  };
}
const nameIds = (ids) => [...new Set((ids || []).filter((x) => x != null && String(x).trim()).map(String))].slice(0, 5000);
// One name a contact: the first row wins (the investor book before the record).
const firstNames = (rows) => {
  const out = {};
  for (const r of rows) if (r?.contactId && r.name && !(r.contactId in out)) out[r.contactId] = String(r.name);
  return out;
};

// The last thing anyone said to each contact, one row per contact.
//
// Deliberately NOT windowed. The offers table's whole question is how cold an
// agent has gone, and a bounded scan answers "nothing in 90 days" with the
// same blank as "we have never spoken" — the ambiguity routes/dispo.js warns
// about. Unbounded, `never` is the truth. It is also the cheaper read: the
// (location_id, contact_id, at desc) index makes `distinct on` walk one row
// per contact instead of every event in the window.
export function lastActivityQuery({ locationId, types = null, limit = 5000, inboundOnly = false }) {
  const params = [locationId];
  const ph = (v) => `$${params.push(v)}`; // bind v, return its placeholder
  // `inboundOnly`: a text summary counts only when it summarises THEIR text —
  // the contact-record backfill writes one for our own machine drafts too.
  const where = (Array.isArray(types) && types.length ? ` and type = any(${ph(types)}::text[])` : "")
    + (inboundOnly ? ` and (type <> 'text_summary' or coalesce(data->>'inbound', '') <> '')` : "");
  return {
    text: `select distinct on (contact_id)
                  contact_id as "contactId", party, type, at, source, data
             from contact_events
            where location_id = $1 and contact_id is not null${where}
            order by contact_id, at desc
            limit ${ph(limit)}`,
    params,
  };
}

// Candidates for a time-based nudge: the location's open offers whose status
// has not moved since `before`, oldest first — the most neglected offer is the
// one to look at first. Built as { text, params } here for the same reason
// offerListQuery is: it gets a unit test without a database.
//
// The status/status_at columns this reads are a mirror of `doc`, kept for the
// index. The sweep re-checks effectiveStatus on the full row before it acts,
// so a stale mirror costs a missed nudge and never a wrong send.
export function followUpQuery({ locationId, statuses = [...OPEN_STATUSES], before, since = null, limit = 200, offset = 0 }) {
  const params = [locationId];
  const ph = (v) => `$${params.push(v)}`;
  const lean = leanDocSql(ph);
  const where = [`location_id = $1`, `status = any(${ph(statuses)}::text[])`];
  // A row whose status_at never got written (an offer that predates the
  // column and has no statusAt in its doc either) is a candidate, not a
  // silent omission — the sweep will read it properly and decide.
  if (before) where.push(`(status_at is null or status_at <= ${ph(before)})`);
  if (since) where.push(`(status_at is null or status_at >= ${ph(since)})`);
  // `id` breaks ties so a page edge never repeats or drops a row: the sweep
  // pages through the whole book (follow-up-sweep.js followUpRows).
  const page = Math.max(0, Math.round(Number(offset) || 0));
  return {
    text: `select ${lean} from offers
            where ${where.join(" and ")}
            order by status_at asc nulls first, id asc limit ${ph(limit)}${page ? ` offset ${ph(page)}` : ""}`,
    params,
  };
}

// The window read, newest first so a limit cuts the OLDEST rows; one extra
// row tells keepNewest whether anything was cut. Exported so the SQL gets a
// unit test without a database, like offerListQuery.
const EVENT_COLUMNS = `id, contact_id as "contactId", party, type, at, address, offer_id as "offerId", deal_id as "dealId", source, ref,
              dedupe_key as "dedupeKey", data, created_at as "createdAt"`;
function eventWindowWhere({ locationId, sinceIso, types, notParty }) {
  const params = [locationId, sinceIso];
  let where = "";
  if (Array.isArray(types) && types.length) { params.push(types); where = ` and type = any($${params.length}::text[])`; }
  if (notParty) { params.push(notParty); where += ` and (party is null or party <> $${params.length})`; }
  return { params, where };
}
export function eventsSinceQuery({ locationId, sinceIso, types = null, notParty = null, limit = 5000 }) {
  const { params, where } = eventWindowWhere({ locationId, sinceIso, types, notParty });
  params.push(Math.max(1, Math.round(Number(limit) || 0)) + 1);
  return {
    text: `select ${EVENT_COLUMNS}
         from contact_events where location_id = $1 and at >= $2${where}
         order by at desc, id desc limit $${params.length}`,
    params,
  };
}
export function eventsPageQuery({ locationId, sinceIso, types = null, notParty = null, after = null, limit = 2000 }) {
  const { params, where } = eventWindowWhere({ locationId, sinceIso, types, notParty });
  let keyset = "";
  if (after?.at && after?.id) {
    params.push(after.at); const a = params.length;
    params.push(after.id); const b = params.length;
    keyset = ` and (at, id) > ($${a}::timestamptz, $${b}::uuid)`;
  }
  params.push(Math.max(1, Math.round(Number(limit) || 0)));
  return {
    text: `select ${EVENT_COLUMNS}
         from contact_events where location_id = $1 and at >= $2${where}${keyset}
         order by at asc, id asc limit $${params.length}`,
    params,
  };
}
// Newest-first rows (limit + 1 of them) → oldest first, trimmed to `limit`
// from the old end, with `truncated` set (not enumerable, so it never leaks
// into JSON) when a row had to go.
export function keepNewest(newestFirst = [], limit = 5000) {
  const cap = Math.max(1, Math.round(Number(limit) || 0));
  const cut = newestFirst.length > cap;
  const out = newestFirst.slice(0, cap).reverse();
  Object.defineProperty(out, "truncated", { value: cut, enumerable: false });
  return out;
}

// The scheduler's claim on a due draft (2026-11-09): one conditional update,
// so of two senders (a deploy runs the old broker and the new one side by
// side for a minute) only the first gets the row back. The other gets
// nothing and sends nothing. `dueBy` keeps a draft whose send time moved
// later since it was listed. Two time parameters on purpose: one bound to
// the timestamptz column, one to the text inside the doc.
export function claimReplyDraftQuery({ id, from = "scheduled", at, dueBy = null }) {
  const params = [id, from, at, String(at)];
  let due = "";
  if (dueBy) { params.push(String(dueBy)); due = ` and (doc->>'sendAt') <= $5`; }
  return {
    text: `update reply_drafts
       set status = 'sending', updated_at = $3,
           doc = doc || jsonb_build_object('status', 'sending', 'sendingAt', $4::text, 'updatedAt', $4::text)
     where id = $1 and status = $2${due}
     returning doc`,
    params,
  };
}

/* ============================================================= *
 * Postgres backend
 * ============================================================= */

// Scope by message provenance. A single GHL contact can participate in both businesses.
const ownerKinds = ["lot_owner_open","lot_owner_follow"];
const luxurySql = `(coalesce(doc->>'lane','') in ('owner','builder','luxury')
  or coalesce(doc->>'partySource','') in ('lot_owner','lot-finder')
  or coalesce(doc->>'party','')='owner'
  or coalesce(doc#>>'{autoSend,code}','')='owner_lane'
  or coalesce(doc#>>'{outbound,kind}','') in ('lot_owner_open','lot_owner_follow'))`;
const laneSql = lane => lane==="luxury" ? " and "+luxurySql : lane==="agents" ? " and not "+luxurySql : "";
function inMessageLane(d,lane) {
  const luxury = laneOfDraft(d)==="owner" || ["owner","builder","luxury"].includes(d.lane) || ownerKinds.includes(d.outbound?.kind);
  return lane==="luxury" ? luxury : lane==="agents" ? !luxury : true;
}

const VISUAL_LIVE = ["queued", "running", "checking"];
const VISUAL_COLS = "id, location_id, address, address_key, contact_id, offer_id, status, doc, claimed_at, created_at, updated_at";
const visualRow = (r) => ({
  id: r.id, locationId: r.location_id, address: r.address, addressKey: r.address_key, contactId: r.contact_id, offerId: r.offer_id, status: r.status, doc: r.doc || {},
  claimedAt: r.claimed_at ? new Date(r.claimed_at).toISOString() : null, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
});

const pgStore = {
  // `onSchema(result)` hears how the migration went as soon as it is known,
  // before the slower backfills below: the broker records a failure under
  // db:migrate (broker.js), which #machine hears.
  async init({ onSchema = null } = {}) {
    const schema = await migrate();
    if (typeof onSchema === "function") await Promise.resolve(onSchema(schema)).catch(() => {});
    // Adopt pre-batch outreach rows (batch_id null) into one "Earlier pulls"
    // batch per location. Idempotent: after the first run no null rows remain.
    try {
      const { rows } = await query(
        `select distinct location_id as "locationId" from outreach_agents where batch_id is null
         union
         select distinct location_id from outreach_listings where batch_id is null`
      );
      for (const { locationId } of rows) {
        const batch = await this.createOutreachBatch(locationId, { name: "Earlier pulls", autoNamed: false });
        await query(`update outreach_agents set batch_id = $2 where location_id = $1 and batch_id is null`, [locationId, batch.id]);
        await query(`update outreach_listings set batch_id = $2 where location_id = $1 and batch_id is null`, [locationId, batch.id]);
      }
    } catch (e) {
      console.error("store: legacy outreach batch adoption failed:", e.message);
    }
    await this.backfillOfferStatusColumns().catch((e) =>
      console.error("store: offer status backfill failed:", e.message));
  },

  // Fill the mirrored status columns on offers written before they existed.
  // Idempotent: after the first run no null-status rows remain, so a redeploy
  // pages once, finds nothing and stops.
  //
  // Derived in JS through the shared effectiveStatus, never in SQL. The rule
  // ("no status? then a send makes it sent, a deal makes it accepted, else
  // new") already exists in one place, and a second copy written in SQL is a
  // copy that drifts.
  async backfillOfferStatusColumns({ pageSize = 500 } = {}) {
    let filled = 0;
    for (;;) {
      const { rows } = await query(
        `select id, doc, created_at as "createdAt" from offers where status is null limit $1`, [pageSize]);
      if (!rows.length) break;
      for (const r of rows) {
        const doc = r.doc || {};
        await query(`update offers set status = $2, status_at = $3 where id = $1`,
          [r.id, effectiveStatus(doc), doc.statusAt || doc.createdAt || r.createdAt || null]);
        filled++;
      }
      if (rows.length < pageSize) break;
    }
    if (filled) console.log(`store: backfilled status on ${filled} offer(s)`);
    return filled;
  },

  /* ---- offers ---- */
  async createOffer(doc) {
    const id = doc.id || uuid();
    const ts = nowIso();
    const full = { ...doc, id, createdAt: ts };
    await query(
      `insert into offers (id, location_id, contact_id, address, cash_amount, doc, created_at, status, status_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
      [id, full.locationId, full.contactId || null, full.address || null, full.cashAmount || null, full, ts,
       full.status || effectiveStatus(full), full.statusAt || ts]
    );
    return full;
  },
  // `lean` trims each doc to the table's fields (see OFFER_LIST_FIELDS) in SQL,
  // so the weight never leaves Postgres: ~1KB a row instead of ~9KB. That trim
  // is what makes "load every offer for the location" affordable, which is the
  // difference between the history page showing your book and showing the
  // newest hundred rows of it.
  async listOffers(locationId, { contactId = null, limit = 50, lean = false } = {}) {
    const { text, params } = offerListQuery({ locationId, contactId, limit, lean });
    const { rows } = await query(text, params);
    return lean ? rows.map((r) => toListOffer(r.doc)) : rows.map((r) => r.doc);
  },
  // The same rows as listOffers, for these ids only: an id that isn't the
  // location's, or is gone, is simply not in the answer.
  async listOffersByIds(locationId, ids = [], { lean = false } = {}) {
    const wanted = [...new Set(ids || [])].filter((id) => UUID_RX.test(String(id)));
    if (!wanted.length) return [];
    const { text, params } = offerListQuery({ locationId, ids: wanted, limit: wanted.length, lean });
    const { rows } = await query(text, params);
    return lean ? rows.map((r) => toListOffer(r.doc)) : rows.map((r) => r.doc);
  },
  // See pendingSendsQuery. Full documents, but only the few waiting on a send.
  async countPendingLetters(locationId) {
    const {rows} = await query(
      `select count(*)::int as n from offers where location_id=$1
       and jsonb_typeof(doc->'autoSendPending')='object'
       and coalesce(doc->'deal','null'::jsonb) in ('null'::jsonb,'false'::jsonb)`, [locationId]);
    return rows[0].n;
  },
  async listPendingOfferSends(locationId, { limit = 300, floatedSince = null } = {}) {
    const { text, params } = pendingSendsQuery({ locationId, limit, floatedSince });
    const { rows } = await query(text, params);
    return rows.map((r) => r.doc);
  },
  // Offers promoted to deals (doc has a `deal` key), newest deal first.
  async listDeals(locationId, { limit = 200 } = {}) {
    const { rows } = await query(
      `select doc from offers where location_id = $1 and doc ? 'deal'
       order by doc->'deal'->>'createdAt' desc limit $2`,
      [locationId, limit]
    );
    return rows.map((r) => r.doc);
  },
  // Lean offer rows since a timestamp for dashboard aggregation — enough for
  // daily buckets without the fat doc (snapshot etc.). Ascending by creation.
  async listOffersSince(locationId, sinceIso) {
    const { rows } = await query(
      `select id, created_at as "createdAt", cash_amount as "cashAmount",
              doc->>'status' as status, coalesce(doc->'sends', '[]'::jsonb) as sends
       from offers where location_id = $1 and created_at >= $2
       order by created_at`,
      [locationId, sinceIso]
    );
    return rows;
  },
  async getOffer(id) {
    const { rows } = await query(`select doc from offers where id = $1`, [id]);
    return rows[0]?.doc || null;
  },
  // The three columns beside `doc` are a mirror of it, and until an offer could
  // be revised in place nothing ever made them disagree. listOffersSince reads
  // cash_amount from the COLUMN (it feeds the dashboard's daily cash buckets),
  // so a doc-only write would leave the table showing one number and the chart
  // another, permanently. Every caller passes a whole doc, so mirror all three.
  async replaceReviewDraft(original,doc) {
    const {rowCount}=await query(
      "update offers set doc=$2, updated_at=now() where id=$1 and doc=$3::jsonb and status='draft'",
      [original.id,doc,original]);
    return rowCount===1;
  },
  async updateOffer(id, doc) {
    const { rowCount } = await query(
      `update offers set doc = $2, contact_id = $3, address = $4, cash_amount = $5,
                         status = $6, status_at = $7, updated_at = now() where id = $1`,
      [id, doc, doc.contactId || null, doc.address || null, doc.cashAmount || null,
       doc.status || effectiveStatus(doc), doc.statusAt || doc.createdAt || null]
    );
    return rowCount > 0;
  },
  // See followUpQuery. Lean rows, oldest-first; the caller re-reads the full
  // doc before acting on any of them.
  async listOffersForFollowUp(locationId, { statuses, before = null, since = null, limit = 200, offset = 0 } = {}) {
    const { text, params } = followUpQuery({ locationId, statuses, before, since, limit, offset });
    const { rows } = await query(text, params);
    return rows.map((r) => toListOffer(r.doc));
  },
  async deleteOffer(id) {
    await query(`delete from offer_documents where offer_id = $1`, [id]).catch(() => {});
    // offer_photo_bytes / deal_document_bytes cascade from their parent rows.
    await query(`delete from offer_photos where offer_id = $1`, [id]).catch(() => {});
    // Video BYTES are the route's job (routes/offers.js deletes the R2 objects
    // before calling this); posters cascade from the rows.
    await query(`delete from offer_videos where offer_id = $1`, [id]).catch(() => {});
    await query(`delete from deal_documents where offer_id = $1`, [id]).catch(() => {});
    const { rowCount } = await query(`delete from offers where id = $1`, [id]);
    return rowCount > 0;
  },

  /* ---- offer documents (bytes in Postgres; used when R2 isn't configured) ---- */
  async saveOfferDoc(offerId, kind, bytes, contentType) {
    await query(
      `insert into offer_documents (offer_id, kind, content_type, bytes) values ($1,$2,$3,$4)
       on conflict (offer_id, kind) do update set content_type = $3, bytes = $4`,
      [offerId, kind, contentType, bytes]
    );
    return true;
  },
  async getOfferDoc(offerId, kind) {
    const { rows } = await query(
      `select content_type as "contentType", bytes from offer_documents where offer_id = $1 and kind = $2`,
      [offerId, kind]
    );
    return rows[0] || null;
  },

  /* ---- deal attachments (operator-uploaded files: signed P&S, addenda…) ---- */

  // Metadata only — never `select *`, or every list drags the file bytes along.
  async listDealDocs(offerId) {
    const { rows } = await query(
      `select id, offer_id as "offerId", location_id as "locationId", kind, name,
              content_type as "contentType", size_bytes as "size", created_at as "createdAt"
         from deal_documents where offer_id = $1
        order by created_at, id`,
      [offerId]
    );
    return rows;
  },
  async saveDealDoc(offerId, locationId, { kind, name, contentType, bytes }) {
    const id = crypto.randomUUID();
    await query(
      `insert into deal_documents (id, offer_id, location_id, kind, name, content_type, size_bytes)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [id, offerId, locationId, kind, name, contentType, bytes.length]
    );
    await query(`insert into deal_document_bytes (document_id, bytes) values ($1,$2)`, [id, bytes]);
    const { rows } = await query(
      `select id, offer_id as "offerId", location_id as "locationId", kind, name,
              content_type as "contentType", size_bytes as "size", created_at as "createdAt"
         from deal_documents where id = $1`,
      [id]
    );
    return rows[0];
  },
  async readDealDocBytes(docId) {
    const { rows } = await query(
      `select d.name, d.content_type as "contentType", b.bytes, b.storage_key as "storageKey"
         from deal_documents d join deal_document_bytes b on b.document_id = d.id
        where d.id = $1`,
      [docId]
    );
    return rows[0] || null;
  },
  // offer_id in the WHERE: a caller can't delete someone else's attachment by
  // id-stuffing, same rule as the photos.
  async deleteDealDoc(offerId, docId) {
    const { rowCount } = await query(
      `delete from deal_documents where id = $1 and offer_id = $2`, [docId, offerId]
    );
    return rowCount > 0;
  },

  /* ---- property photos ---- */

  // Metadata only, never bytes — this is called on every dataroom render.
  async listOfferPhotos(offerId) {
    const { rows } = await query(
      `select id, offer_id as "offerId", location_id as "locationId", source, caption,
              sort, width, height, created_at as "createdAt"
         from offer_photos where offer_id = $1
        order by sort, created_at, id`,
      [offerId]
    );
    return rows;
  },
  async saveOfferPhoto(offerId, locationId, { variants, width, height, caption = null, source = "upload" }) {
    const id = crypto.randomUUID();
    // Sort is computed server-side; two parallel uploads racing on max()+1 land
    // on the same slot, which the created_at/id tiebreaker resolves cosmetically.
    // Not worth a lock.
    await query(
      `insert into offer_photos (id, offer_id, location_id, source, caption, sort, width, height)
       values ($1,$2,$3,$4,$5,(select coalesce(max(sort),-1)+1 from offer_photos where offer_id = $2),$6,$7)`,
      [id, offerId, locationId, source, caption, width || null, height || null]
    );
    for (const [variant, v] of Object.entries(variants)) {
      await query(
        `insert into offer_photo_bytes (photo_id, variant, content_type, bytes) values ($1,$2,$3,$4)`,
        [id, variant, v.contentType, v.bytes]
      );
    }
    const { rows } = await query(
      `select id, offer_id as "offerId", location_id as "locationId", source, caption,
              sort, width, height, created_at as "createdAt" from offer_photos where id = $1`,
      [id]
    );
    return rows[0];
  },
  // The single chokepoint for photo bytes — swapping to R2 means branching on
  // storage_key here and nowhere else.
  async readPhotoBytes(photoId, variant) {
    const { rows } = await query(
      `select content_type as "contentType", bytes, storage_key as "storageKey"
         from offer_photo_bytes where photo_id = $1 and variant = $2`,
      [photoId, variant]
    );
    return rows[0] || null;
  },
  // Rewrites the whole order in one statement. offer_id in the WHERE means a
  // caller can't reorder photos belonging to someone else's deal by id-stuffing.
  async reorderOfferPhotos(offerId, ids) {
    if (!ids.length) return true;
    await query(
      `update offer_photos p set sort = d.ord
         from (select * from unnest($2::uuid[]) with ordinality as t(id, ord)) d
        where p.id = d.id and p.offer_id = $1`,
      [offerId, ids]
    );
    return true;
  },
  async deleteOfferPhoto(offerId, photoId) {
    const { rowCount } = await query(
      `delete from offer_photos where id = $1 and offer_id = $2`, [photoId, offerId]
    );
    return rowCount > 0;
  },

  /* ---- property videos ---- */
  // Metadata only. Bytes live in R2 under storageKey (video.js) and never pass
  // through here; posters are small and stored like photo variants. `id` is
  // minted by the caller because the storage key is built from it before the
  // row exists. Rows are 'uploading' until finishOfferVideo flips them.
  async listOfferVideos(offerId) {
    const { rows } = await query(
      `select id, offer_id as "offerId", location_id as "locationId", status, name,
              content_type as "contentType", size_bytes as "sizeBytes", storage_key as "storageKey",
              upload_id as "uploadId", caption, sort, width, height, duration_s as "durationS",
              created_at as "createdAt"
         from offer_videos where offer_id = $1
        order by sort, created_at, id`,
      [offerId]
    );
    return rows.map(videoRow);
  },
  async getOfferVideo(offerId, videoId) {
    const { rows } = await query(
      `select id, offer_id as "offerId", location_id as "locationId", status, name,
              content_type as "contentType", size_bytes as "sizeBytes", storage_key as "storageKey",
              upload_id as "uploadId", caption, sort, width, height, duration_s as "durationS",
              created_at as "createdAt"
         from offer_videos where id = $1 and offer_id = $2`,
      [videoId, offerId]
    );
    return rows[0] ? videoRow(rows[0]) : null;
  },
  async createOfferVideo(offerId, locationId, { id, name, contentType, sizeBytes, storageKey, uploadId }) {
    await query(
      `insert into offer_videos (id, offer_id, location_id, status, name, content_type, size_bytes, storage_key, upload_id, sort)
       values ($1,$2,$3,'uploading',$4,$5,$6,$7,$8,(select coalesce(max(sort),-1)+1 from offer_videos where offer_id = $2))`,
      [id, offerId, locationId, name || null, contentType, sizeBytes || null, storageKey, uploadId || null]
    );
    return pgStore.getOfferVideo(offerId, id);
  },
  async finishOfferVideo(offerId, videoId, { sizeBytes, width, height, durationS, posters = {} }) {
    const { rowCount } = await query(
      `update offer_videos set status = 'ready', size_bytes = $3, width = $4, height = $5, duration_s = $6, upload_id = null
        where id = $1 and offer_id = $2`,
      [videoId, offerId, sizeBytes || null, width || null, height || null, durationS || null]
    );
    if (!rowCount) return null;
    for (const [variant, v] of Object.entries(posters)) {
      await query(
        `insert into offer_video_posters (video_id, variant, content_type, bytes) values ($1,$2,$3,$4)
         on conflict (video_id, variant) do update set content_type = excluded.content_type, bytes = excluded.bytes`,
        [videoId, variant, v.contentType, v.bytes]
      );
    }
    return pgStore.getOfferVideo(offerId, videoId);
  },
  async readVideoPoster(videoId, variant) {
    const { rows } = await query(
      `select content_type as "contentType", bytes from offer_video_posters where video_id = $1 and variant = $2`,
      [videoId, variant]
    );
    return rows[0] || null;
  },
  // Answers the row it removed (the caller still has to delete the bytes in R2,
  // which the store knows nothing about), or null if it wasn't this offer's.
  async deleteOfferVideo(offerId, videoId) {
    const row = await pgStore.getOfferVideo(offerId, videoId);
    if (!row) return null;
    await query(`delete from offer_videos where id = $1 and offer_id = $2`, [videoId, offerId]);
    return row;
  },

  /* ---- offer settings (one row per location) ---- */
  async getOfferSettings(locationId) {
    const { rows } = await query(`select doc from offer_settings where location_id = $1`, [locationId]);
    return rows[0]?.doc || null;
  },
  async saveOfferSettings(locationId, doc) {
    await query(
      `insert into offer_settings (location_id, doc, updated_at) values ($1,$2,$3)
       on conflict (location_id) do update set doc = $2, updated_at = $3`,
      [locationId, doc, nowIso()]
    );
    return doc;
  },

  /* ---- reply drafts (the reply agent's outbox, awaiting a human) ---- */
  async createReplyDraft(doc) {
    const id = doc.id || uuid();
    const ts = nowIso();
    const full = { ...doc, id, createdAt: ts, updatedAt: doc.updatedAt || ts };
    await query(
      `insert into reply_drafts (id, location_id, contact_id, status, doc, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [id, full.locationId, full.contactId || null, full.status || "draft", full, ts, full.updatedAt]
    );
    return full;
  },
  // Newest first. `since` bounds by creation (the daily cap), `status` and
  // `contactId` narrow — both optional so the outbox and the cap share a query.
  // `dueBy` (ISO): only rows whose sendAt has come, the longest-due first —
  // the scheduler's read. Deal texts can now wait days for a buyer's week
  // (shared/buyer-touch.js); newest-created-first would let fifty of those
  // hide a reply that is due now.
  // `intent` narrows to one intent ("opt_out": every opt-out the reply agent
  // handled, ghl-broker/opt-out.js), so an old one isn't lost behind newer rows.
  // `party` narrows to one side ("investor": the buyers), and `answersOnly`
  // to drafts answering something they wrote: none the machine started (an
  // `outbound` object, such as a blast it couldn't schedule). Deals reads the
  // buyers' held replies this way (2026-12-05), so fifty newer agents' drafts
  // can't hide one.
  async listReplyDrafts(locationId, { messageLane = null, status = null, contactId = null, since = null, dueBy = null, intent = null, party = null, answersOnly = false, offset = null, limit = 100 } = {}) {
    const params = [locationId];
    let where = "";
    if (Array.isArray(status) && status.length) { params.push(status); where += ` and status = any($${params.length}::text[])`; }
    else if (status && !Array.isArray(status)) { params.push(status); where += ` and status = $${params.length}`; }
    if (contactId) { params.push(contactId); where += ` and contact_id = $${params.length}`; }
    if (since) { params.push(since); where += ` and created_at >= $${params.length}`; }
    if (dueBy) { params.push(dueBy); where += ` and (doc->>'sendAt') <= $${params.length}`; }
    if (intent) { params.push(intent); where += ` and (doc->>'intent') = $${params.length}`; }
    if (party) { params.push(party); where += ` and (doc->>'party') = $${params.length}`; }
    if (answersOnly) where += ` and jsonb_typeof(doc->'outbound') is distinct from 'object'`;
    const size = params.push(limit);
    const page = offset == null ? "" : ` offset $${params.push(offset)}`;
    const { rows } = await query(
      `select doc from reply_drafts where location_id = $1${where}${laneSql(messageLane)}
       order by ${dueBy ? "(doc->>'sendAt') asc" : "created_at desc"}${page ? ", id" : ""} limit $${size}${page}`,
      params
    );
    return rows.map((r) => r.doc);
  },
  // The drafts a person corrected: sent with other words than the bot's, or
  // marked with what was wrong (ghl-broker/reviewed-lessons.js, 2026-12-12).
  async listReviewedDrafts(locationId, { since = null, limit = 300 } = {}) {
    const { rows } = await query(
      `select doc from reply_drafts
        where location_id = $1 and status = any($2::text[]) and ($3::text is null or created_at >= $3::timestamptz)
          and ((doc->>'edited') = 'true' or jsonb_typeof(doc->'feedback') = 'object')
        order by created_at desc limit $4`,
      [locationId, ["sent", "dismissed"], since, limit]
    );
    return rows.map((r) => r.doc);
  },
  // How many, with no limit: the held-replies count (audit 2026-12-05: the
  // outbox list stops at 50 a status, and the count read off it stopped
  // there too). `status` and `contactId` narrow as in listReplyDrafts.
  // Archive only explicit IDs that are still unsent owner outreach. Never teach
  // the reply coach from a campaign reset or touch a shared contact's GHL tags.
  async archiveOwnerDrafts(locationId, ids) {
    const at = nowIso();
    const {rows} = await query(
      `update reply_drafts set status='dismissed', updated_at=$3,
        doc=doc || jsonb_build_object('status','dismissed','dismissedBy','luxury_reset',
          'sendAt',null,'dismissedAt',$4::text,'updatedAt',$4::text)
       where location_id=$1 and id=any($2::uuid[]) and status='draft'
         and doc->>'status'='draft' and doc#>>'{outbound,kind}'=any($5::text[])
         and coalesce(doc->>'inbound','')='' and doc->>'sentAt' is null
         and doc->>'sendingAt' is null returning id`, [locationId,ids,at,at,ownerKinds]);
    return rows.length;
  },
  // `party` counts one side only, `exceptParty` every side but one, and
  // `answersOnly` drafts answering something they wrote (as listReplyDrafts).
  async countReplyDrafts(locationId, { messageLane = null, status = null, contactId = null, party = null, exceptParty = null, answersOnly = false } = {}) {
    const params = [locationId];
    let where = "";
    if (Array.isArray(status) && status.length) { params.push(status); where += ` and status = any($${params.length}::text[])`; }
    else if (status && !Array.isArray(status)) { params.push(status); where += ` and status = $${params.length}`; }
    if (contactId) { params.push(contactId); where += ` and contact_id = $${params.length}`; }
    if (party) { params.push(party); where += ` and (doc->>'party') = $${params.length}`; }
    if (exceptParty) { params.push(exceptParty); where += ` and coalesce(doc->>'party', '') <> $${params.length}`; }
    if (answersOnly) where += ` and jsonb_typeof(doc->'outbound') is distinct from 'object'`;
    const { rows } = await query(`select count(*)::int as n from reply_drafts where location_id = $1${where}${laneSql(messageLane)}`, params);
    return Number(rows[0]?.n) || 0;
  },
  // The held drafts added up (2026-12-10 audit UX10-F2): by who started them
  // (a machine-started draft carries an `outbound` object) and, for those,
  // by kind and the hold's words, with how many were held before
  // `staleBefore`. Counts and short reasons only; a person's reply is one
  // count with no reason (its words can be theirs).
  async heldDraftGroups(locationId, { messageLane = null, staleBefore = null } = {}) {
    const { rows } = await query(
      `select kind, machine, "humanReason", "autoReason", count(*)::int as n,
              count(*) filter (where $2::text is not null and held < $2)::int as stale
         from (select case when jsonb_typeof(doc->'outbound') = 'object' then doc #>> '{outbound,kind}' end as kind,
                      coalesce(jsonb_typeof(doc->'outbound') = 'object', false) as machine,
                      case when jsonb_typeof(doc->'outbound') = 'object' then left(coalesce(doc->>'humanReason', ''), 160) else '' end as "humanReason",
                      case when jsonb_typeof(doc->'outbound') = 'object' then left(coalesce(doc #>> '{autoSend,reason}', ''), 160) else '' end as "autoReason",
                      coalesce(doc->>'heldAt', doc->>'createdAt') as held
                 from reply_drafts where location_id = $1 and status = 'draft'${laneSql(messageLane)}) d
        group by 1, 2, 3, 4 order by n desc limit 1000`,
      [locationId, staleBefore]
    );
    return rows.map((r) => ({ kind: r.kind || null, machine: Boolean(r.machine), humanReason: r.humanReason || "", autoReason: r.autoReason || "", n: Number(r.n) || 0, stale: Number(r.stale) || 0 }));
  },
  // The send ledger: each row trimmed in SQL to what says what went, when, to
  // whom and by which mechanism (draftLedgerRow is the file backend's twin).
  // Reports → Follow-up reads a year of these; whole drafts carry the prompt
  // context and run ~10KB each. Newest first, by creation.
  async listReplyDraftLedger(locationId, { status = null, since = null, limit = 20000 } = {}) {
    const params = [locationId];
    let where = "";
    if (Array.isArray(status) && status.length) { params.push(status); where += ` and status = any($${params.length}::text[])`; }
    else if (status && !Array.isArray(status)) { params.push(status); where += ` and status = $${params.length}`; }
    if (since) { params.push(since); where += ` and created_at >= $${params.length}`; }
    params.push(limit);
    const out = (k) => `'${k}', doc #> '{outbound,${k}}'`;
    const { rows } = await query(
      `select jsonb_strip_nulls(jsonb_build_object(
         'id', id, 'locationId', location_id, 'contactId', contact_id, 'status', status,
         'createdAt', doc->'createdAt', 'contactName', doc->'contactName', 'sendAt', doc->'sendAt', 'sentAt', doc->'sentAt',
         'autoSent', doc->'autoSent', 'intent', doc->'intent', 'party', doc->'party', 'channel', doc->'channel',
         'promptVersion', doc->'promptVersion',
         'hasInbound', coalesce(length(btrim(doc->>'inbound')), 0) > 0,
         'outbound', case when jsonb_typeof(doc->'outbound') = 'object' then jsonb_build_object(${DRAFT_LEDGER_OUTBOUND.map(out).join(", ")}) end
       )) as doc
       from reply_drafts where location_id = $1${where}
       order by created_at desc limit $${params.length}`,
      params
    );
    return rows.map((r) => r.doc);
  },
  // The Offers table's draft read, trimmed in SQL (draftActivityRow is the
  // file backend's twin). Newest first, by creation.
  async listReplyDraftActivity(locationId, { since = null, limit = 4000 } = {}) {
    const { text, params } = draftActivityQuery({ locationId, since, limit });
    const { rows } = await query(text, params);
    return rows.map((r) => r.doc);
  },
  // The delivery check's read (sentDraftsBetweenQuery).
  async listSentDraftsBetween(locationId, fromIso, toIso, { limit = 100 } = {}) {
    const { text, params } = sentDraftsBetweenQuery({ locationId, fromIso, toIso, limit });
    const { rows } = await query(text, params);
    return rows.map((r) => r.doc);
  },
  // The lane breaker's read (laneSendsQuery).
  async listLaneSends(locationId, kind, { sinceIso, untilIso = null, order = "desc", limit = 50 } = {}) {
    const { text, params } = laneSendsQuery({ locationId, kind, sinceIso, untilIso, order, limit });
    const { rows } = await query(text, params);
    return rows.map((r) => r.doc);
  },
  // The breaker's verdict, merged (setLaneReadQuery): true when written.
  async setLaneRead(id, verdict) {
    const { text, params } = setLaneReadQuery({ id, verdict });
    const { rows } = await query(text, params);
    return rows.length > 0;
  },
  // Only while it is still `from` (updateReplyDraftIfQuery): true when written.
  async updateReplyDraftIf(id, from, doc) {
    const { text, params } = updateReplyDraftIfQuery({ id, from, doc, at: doc?.updatedAt || nowIso() });
    const { rows } = await query(text, params);
    return rows.length > 0;
  },
  async getReplyDraft(id) {
    const { rows } = await query(`select doc from reply_drafts where id = $1`, [id]);
    return rows[0]?.doc || null;
  },
  async updateReplyDraft(id, doc) {
    const { rowCount } = await query(
      `update reply_drafts set doc = $2, status = $3, updated_at = $4 where id = $1`,
      [id, doc, doc.status || "draft", doc.updatedAt || nowIso()]
    );
    return rowCount > 0;
  },
  // scheduled → sending, for the first caller only (claimReplyDraftQuery).
  // The claimed doc, or null when someone else has it or it isn't due.
  async claimReplyDraft(id, from = "scheduled", { at = nowIso(), dueBy = null } = {}) {
    const { text, params } = claimReplyDraftQuery({ id, from, at, dueBy });
    const { rows } = await query(text, params);
    return rows[0]?.doc || null;
  },
  // Retention: settled rows older than the cutoff go. Open, scheduled and
  // in-flight rows never do — a draft nobody answered is still a draft.
  async pruneReplyDrafts(locationId, beforeIso) {
    const { rowCount } = await query(
      `delete from reply_drafts where location_id = $1 and created_at < $2
         and status in ('sent', 'dismissed', 'superseded', 'handled')`,
      [locationId, beforeIso]
    );
    return rowCount;
  },

  /* ---- agent outreach batches ---- */
  async createOutreachBatch(locationId, { name, autoNamed = true } = {}) {
    const id = uuid();
    const ts = nowIso();
    await query(
      `insert into outreach_batches (id, location_id, name, auto_named, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$5)`,
      [id, locationId, name, autoNamed, ts]
    );
    return { id, name, autoNamed, createdAt: ts };
  },
  async listOutreachBatches(locationId) {
    const { rows } = await query(
      `select b.id, b.name, b.auto_named as "autoNamed", b.created_at as "createdAt",
              count(a.id)::int as "agentCount",
              (count(a.id) filter (where a.status = 'imported'))::int as "importedCount"
       from outreach_batches b
       left join outreach_agents a on a.location_id = b.location_id and a.batch_id = b.id
       where b.location_id = $1
       group by b.id
       order by b.created_at desc`,
      [locationId]
    );
    return rows;
  },
  async getOutreachBatch(locationId, batchId) {
    const { rows } = await query(
      `select id, name, auto_named as "autoNamed", created_at as "createdAt"
       from outreach_batches where location_id = $1 and id = $2`,
      [locationId, batchId]
    );
    return rows[0] || null;
  },
  async renameOutreachBatch(locationId, batchId, name, { autoNamed = false } = {}) {
    const { rowCount } = await query(
      `update outreach_batches set name = $3, auto_named = $4, updated_at = now()
       where location_id = $1 and id = $2`,
      [locationId, batchId, name, autoNamed]
    );
    return rowCount > 0;
  },
  async deleteOutreachBatch(locationId, batchId) {
    await query(`delete from outreach_listings where location_id = $1 and batch_id = $2`, [locationId, batchId]);
    const { rowCount } = await query(
      `delete from outreach_agents where location_id = $1 and batch_id = $2`,
      [locationId, batchId]
    );
    await query(`delete from outreach_batches where location_id = $1 and id = $2`, [locationId, batchId]);
    return { removedAgents: rowCount };
  },

  /* ---- agent outreach (all rows scoped to a batch) ---- */
  // Upserts replace doc + bump last_seen but never touch the lifecycle
  // columns (status, contact_id, imported_at, first_seen).
  async upsertOutreachAgents(locationId, batchId, agents) {
    for (const a of agents) {
      await query(
        `insert into outreach_agents (id, location_id, batch_id, agent_key, doc)
         values ($1,$2,$3,$4,$5)
         on conflict (location_id, batch_id, agent_key)
         do update set doc = excluded.doc, last_seen = now()`,
        [uuid(), locationId, batchId, a.agentKey, a.doc]
      );
    }
  },
  async listOutreachAgents(locationId, { batchId, status = null, limit = 1000 } = {}) {
    const { rows } = status
      ? await query(
          `select agent_key as "agentKey", status, contact_id as "contactId",
                  imported_at as "importedAt", first_seen as "firstSeen", last_seen as "lastSeen", doc
           from outreach_agents where location_id = $1 and batch_id = $2 and status = $3
           order by last_seen desc limit $4`,
          [locationId, batchId, status, limit]
        )
      : await query(
          `select agent_key as "agentKey", status, contact_id as "contactId",
                  imported_at as "importedAt", first_seen as "firstSeen", last_seen as "lastSeen", doc
           from outreach_agents where location_id = $1 and batch_id = $2
           order by last_seen desc limit $3`,
          [locationId, batchId, limit]
        );
    return rows;
  },
  // The rows the daily pick can actually reach: new, not in GHL (on the row
  // or by a match), with a phone, and not imported, skipped or matched in any
  // other batch. Most distressed first. Reading "new" rows newest-first let
  // a county full of people we can't text crowd out the ones we can.
  async listOutreachPickable(locationId, { batchId, limit = 1000 } = {}) {
    const { rows } = await query(
      `select a.agent_key as "agentKey", a.status, a.contact_id as "contactId",
              a.imported_at as "importedAt", a.first_seen as "firstSeen", a.last_seen as "lastSeen", a.doc
         from outreach_agents a
        where a.location_id = $1 and a.batch_id = $2 and a.status = 'new' and a.contact_id is null
          and coalesce(a.doc->'ghl'->>'contactId', '') = ''
          and coalesce(a.doc->>'phone', '') <> ''
          and not exists (
            select 1 from outreach_agents o
             where o.location_id = a.location_id and o.agent_key = a.agent_key and o.batch_id <> a.batch_id
               and (o.status <> 'new' or o.contact_id is not null or coalesce(o.doc->'ghl'->>'contactId', '') <> ''))
        order by case when a.doc->>'distressedCount' ~ '^[0-9]+$' then (a.doc->>'distressedCount')::int else 0 end desc,
                 case when a.doc->'hook'->>'score' ~ '^-?[0-9.]+$' then (a.doc->'hook'->>'score')::numeric else 0 end desc,
                 a.last_seen desc
        limit $3`,
      [locationId, batchId, limit]
    );
    return rows;
  },
  // Phones we already hold for agents a pull has none for: rows with the same
  // agent key, or the same name at the same office, whose phone came from a
  // listing (never one filled in from another row). Lower-cased name|office.
  async findOutreachPhones(locationId, { agentKeys = [], nameOffices = [] } = {}) {
    if (!agentKeys.length && !nameOffices.length) return [];
    const { rows } = await query(
      `select agent_key as "agentKey", doc->>'phone' as phone,
              lower(trim(coalesce(doc->>'name', ''))) || '|' || lower(trim(coalesce(doc->>'brokerage', ''))) as "nameOffice"
         from outreach_agents
        where location_id = $1 and coalesce(doc->>'phone', '') <> '' and coalesce(doc->>'phoneFrom', '') = ''
          and (agent_key = any($2::text[])
               or lower(trim(coalesce(doc->>'name', ''))) || '|' || lower(trim(coalesce(doc->>'brokerage', ''))) = any($3::text[]))`,
      [locationId, agentKeys, nameOffices]
    );
    return rows;
  },
  // The listing each imported agent was first texted about, oldest import
  // first — what shared/lead-source.js reads to tell "the house we opened
  // with" from "a house the agent brought us".
  async listOutreachHooks(locationId, { contactId = null } = {}) {
    const { rows } = await query(
      `select contact_id as "contactId", doc->'hook'->>'address' as address, imported_at as "importedAt"
         from outreach_agents
        where location_id = $1 and contact_id is not null and coalesce(doc->'hook'->>'address', '') <> ''
          and ($2::text is null or contact_id = $2)
        order by imported_at asc nulls last`,
      [locationId, contactId]
    );
    return rows.map((r) => ({ ...r, importedAt: r.importedAt ? new Date(r.importedAt).toISOString() : null }));
  },
  // Imported agents a pull saw again since `seenSince` whose GHL thread has
  // no message at all (doc.ghl.lastMessageAt unset): the never-texted pass
  // (routes/outreach.js retryFirstTexts). Newest seen first; one contact may
  // have a row in several batches.
  async listNeverTextedOutreach(locationId, { seenSince, limit = 500 } = {}) {
    const { rows } = await query(
      `select agent_key as "agentKey", batch_id as "batchId", status, contact_id as "contactId",
              imported_at as "importedAt", first_seen as "firstSeen", last_seen as "lastSeen", doc
         from outreach_agents
        where location_id = $1 and status = 'imported' and contact_id is not null
          and last_seen >= $2
          and coalesce(doc->'ghl'->>'lastMessageAt', '') = ''
        order by last_seen desc
        limit $3`,
      [locationId, seenSince, limit]
    );
    return rows;
  },
  async getOutreachAgent(locationId, batchId, agentKey) {
    const { rows } = await query(
      `select agent_key as "agentKey", status, contact_id as "contactId",
              imported_at as "importedAt", first_seen as "firstSeen", last_seen as "lastSeen", doc
       from outreach_agents where location_id = $1 and batch_id = $2 and agent_key = $3`,
      [locationId, batchId, agentKey]
    );
    return rows[0] || null;
  },
  async setOutreachAgentStatus(locationId, batchId, agentKey, { status, contactId, importedAt } = {}) {
    const { rowCount } = await query(
      `update outreach_agents
       set status = coalesce($4, status),
           contact_id = coalesce($5, contact_id),
           imported_at = coalesce($6, imported_at)
       where location_id = $1 and batch_id = $2 and agent_key = $3`,
      [locationId, batchId, agentKey, status || null, contactId || null, importedAt || null]
    );
    return rowCount > 0;
  },
  async upsertOutreachListings(locationId, batchId, listings) {
    for (const l of listings) {
      await query(
        `insert into outreach_listings (id, location_id, batch_id, listing_key, agent_key, doc)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (location_id, batch_id, listing_key)
         do update set doc = excluded.doc, agent_key = excluded.agent_key, last_seen = now()`,
        [uuid(), locationId, batchId, l.listingKey, l.agentKey, l.doc]
      );
    }
  },
  async listOutreachListings(locationId, { batchId, agentKey } = {}) {
    const { rows } = await query(
      `select listing_key as "listingKey", agent_key as "agentKey",
              first_seen as "firstSeen", last_seen as "lastSeen", doc
       from outreach_listings where location_id = $1 and batch_id = $2 and agent_key = $3`,
      [locationId, batchId, agentKey]
    );
    return rows;
  },
  async listAllOutreachListings(locationId, { batchId } = {}) {
    const { rows } = await query(
      `select listing_key as "listingKey", agent_key as "agentKey", doc
       from outreach_listings where location_id = $1 and batch_id = $2`,
      [locationId, batchId]
    );
    return rows;
  },
  // Every listing address we pulled for this agent (any batch, newest first):
  // the full line RentCast gave us, so a street they or we texted ("5413
  // Welfare Ave NE") can be finished before an underwrite looks it up.
  async listContactListingAddresses(locationId, contactId, { limit = 200 } = {}) {
    if (!contactId) return [];
    const { rows } = await query(
      `select distinct on (l.doc->>'address') l.doc->>'address' as address, l.last_seen as "lastSeen"
         from outreach_listings l
         join outreach_agents a on a.location_id = l.location_id and a.batch_id = l.batch_id and a.agent_key = l.agent_key
        where l.location_id = $1 and coalesce(a.contact_id, a.doc->'ghl'->>'contactId') = $2
          and coalesce(l.doc->>'address', '') <> ''
        order by l.doc->>'address', l.last_seen desc
        limit $3`,
      [locationId, contactId, limit]
    );
    return rows.sort((x, y) => String(y.lastSeen).localeCompare(String(x.lastSeen))).map((r) => r.address);
  },
  // Listings of agents already in GHL, first seen since `since` and seen on a
  // pull since `seenSince` (still listed) — what the agent pulse raises by
  // name (agent-pulse.js). The contact comes off the agent row: the import's
  // own contact_id, or the GHL match a pull saved on it.
  async listFreshAgentListings(locationId, { since, seenSince, limit = 20000 } = {}) {
    const { rows } = await query(
      `select l.listing_key as "listingKey", l.agent_key as "agentKey", l.batch_id as "batchId",
              l.first_seen as "firstSeen", l.last_seen as "lastSeen", l.doc,
              coalesce(a.contact_id, a.doc->'ghl'->>'contactId') as "contactId", a.doc->>'distressRule' as "distressRule"
         from outreach_listings l
         join outreach_agents a on a.location_id = l.location_id and a.batch_id = l.batch_id and a.agent_key = l.agent_key
        where l.location_id = $1 and l.first_seen >= $2 and l.last_seen >= $3
          and coalesce(a.contact_id, a.doc->'ghl'->>'contactId') is not null
        order by l.first_seen desc limit $4`,
      [locationId, since, seenSince, limit]
    );
    return rows.map((r) => ({ ...r, firstSeen: r.firstSeen instanceof Date ? r.firstSeen.toISOString() : r.firstSeen,
      lastSeen: r.lastSeen instanceof Date ? r.lastSeen.toISOString() : r.lastSeen }));
  },
  // Delete the batch's non-imported agents + their listings. Returns the
  // number of agents removed.
  async clearOutreachAgents(locationId, batchId) {
    await query(
      `delete from outreach_listings where location_id = $1 and batch_id = $2 and agent_key in
         (select agent_key from outreach_agents where location_id = $1 and batch_id = $2 and status <> 'imported')`,
      [locationId, batchId]
    );
    const { rowCount } = await query(
      `delete from outreach_agents where location_id = $1 and batch_id = $2 and status <> 'imported'`,
      [locationId, batchId]
    );
    return rowCount;
  },
  // Cross-batch agent lifecycle rows for the dashboard funnel: every agent
  // first seen OR imported since the timestamp.
  async listOutreachActivity(locationId, sinceIso) {
    const { rows } = await query(
      `select first_seen as "firstSeen", imported_at as "importedAt", status
       from outreach_agents
       where location_id = $1 and (first_seen >= $2 or imported_at >= $2)`,
      [locationId, sinceIso]
    );
    return rows;
  },
  async recordOutreachPull(locationId, doc) {
    await query(`insert into outreach_pulls (id, location_id, doc) values ($1,$2,$3)`, [
      uuid(),
      locationId,
      doc,
    ]);
  },
  async listOutreachPulls(locationId, { limit = 50 } = {}) {
    const { rows } = await query(
      `select doc, created_at as "createdAt" from outreach_pulls
       where location_id = $1 order by created_at desc limit $2`,
      [locationId, limit]
    );
    return rows;
  },
  // RentCast requests spent since a date — every pull, not a page of them.
  async sumOutreachRequests(locationId, sinceIso) {
    const { rows } = await query(
      `select coalesce(sum(case when doc->>'requestsUsed' ~ '^[0-9]+$' then (doc->>'requestsUsed')::int else 0 end), 0)::int as n
         from outreach_pulls where location_id = $1 and created_at >= $2`,
      [locationId, sinceIso]
    );
    return Number(rows[0]?.n) || 0;
  },

  /* ---- dispositions (investor book) ---- */
  // Sync-time upsert: replaces the mirrored GHL data but never the local
  // lifecycle (status, last_blast_at) — same discipline as outreach agents.
  async upsertInvestors(locationId, rows) {
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      // `xmax = 0` distinguishes an INSERT from a DO UPDATE in one round trip:
      // a freshly inserted tuple has no updating transaction stamped on it.
      // The alternative is a select-then-write per row, which doubles the
      // query count on a sync that already walks the whole book.
      const { rows: out } = await query(
        `insert into investors (id, location_id, contact_id, name, doc, buybox_text)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (location_id, contact_id)
         do update set name = excluded.name, doc = excluded.doc,
                       buybox_text = excluded.buybox_text, synced_at = now()
         returning (xmax = 0) as created`,
        [uuid(), locationId, r.contactId, r.name || null, r.doc, r.buyboxText || null]
      );
      if (out[0]?.created) created++;
      else updated++;
    }
    return { created, updated };
  },
  async listInvestors(locationId, { status = null, limit = 50000 } = {}) {
    const { rows } = status
      ? await query(
          `select contact_id as "contactId", name, status, buybox_text as "buyboxText",
                  doc, synced_at as "syncedAt", last_blast_at as "lastBlastAt"
           from investors where location_id = $1 and status = $2
           order by name nulls last limit $3`,
          [locationId, status, limit]
        )
      : await query(
          `select contact_id as "contactId", name, status, buybox_text as "buyboxText",
                  doc, synced_at as "syncedAt", last_blast_at as "lastBlastAt"
           from investors where location_id = $1
           order by name nulls last limit $2`,
          [locationId, limit]
        );
    return rows;
  },
  // See contactNamesQuery: { contactId: name } for the ids that have one.
  async contactNamesByIds(locationId, ids = []) {
    const want = nameIds(ids);
    if (!want.length) return {};
    const { text, params } = contactNamesQuery({ locationId, ids: want });
    const { rows } = await query(text, params);
    return firstNames(rows);
  },
  async getInvestor(locationId, contactId) {
    const { rows } = await query(
      `select contact_id as "contactId", name, status, buybox_text as "buyboxText",
              doc, synced_at as "syncedAt", last_blast_at as "lastBlastAt"
       from investors where location_id = $1 and contact_id = $2`,
      [locationId, contactId]
    );
    return rows[0] || null;
  },
  async setInvestorStatus(locationId, contactId, { status, lastBlastAt } = {}) {
    const { rowCount } = await query(
      `update investors set status = coalesce($3, status), last_blast_at = coalesce($4, last_blast_at)
       where location_id = $1 and contact_id = $2`,
      [locationId, contactId, status || null, lastBlastAt || null]
    );
    return rowCount > 0;
  },
  // Write back a locally-edited buy box (the GHL write already succeeded).
  // `synced: false` is a re-render from the record (investor-row.js): it
  // leaves synced_at alone, so "last synced" still means the last GHL read.
  async updateInvestorDoc(locationId, contactId, doc, buyboxText, { synced = true } = {}) {
    const { rowCount } = await query(
      synced
        ? `update investors set doc = $3, buybox_text = $4, synced_at = now()
           where location_id = $1 and contact_id = $2`
        : `update investors set doc = $3, buybox_text = $4
           where location_id = $1 and contact_id = $2`,
      [locationId, contactId, doc, buyboxText || null]
    );
    return rowCount > 0;
  },
  // Drop investors who no longer carry any of the configured tags in GHL.
  // Called only after a FULL, untruncated sync — a partial page would delete
  // the tail of the book, so routes/dispo.js gates this on `truncated`.
  async deleteMissingInvestors(locationId, keepContactIds) {
    const keep = [...new Set(keepContactIds || [])];
    // Explicit ::text[] cast — without it Postgres has to infer the array
    // element type from an untyped parameter, which fails on an all-numeric
    // set of contact ids.
    const { rowCount } = keep.length
      ? await query(`delete from investors where location_id = $1 and not (contact_id = any($2::text[]))`, [locationId, keep])
      : await query(`delete from investors where location_id = $1`, [locationId]);
    return rowCount;
  },

  /* ---- house pricing (the offer engine v2, shared/price-engine.js) ---- */
  // One record per house: the engine's reads and answer, its history, what
  // happened next (outcome) and what the conversations said (evidence). A
  // write replaces the doc whole; callers merge.
  async upsertHousePricing(locationId, houseKey, doc) {
    await query(
      `insert into house_pricing (location_id, house_key, doc, priced_at, updated_at)
       values ($1,$2,$3,coalesce($4::timestamptz, now()), now())
       on conflict (location_id, house_key)
       do update set doc = excluded.doc, priced_at = coalesce($4::timestamptz, house_pricing.priced_at), updated_at = now()`,
      [locationId, houseKey, doc, doc?.v2?.at || null]
    );
    return true;
  },
  async getHousePricing(locationId, houseKey) {
    const { rows } = await query(
      `select house_key as "houseKey", doc, priced_at as "pricedAt", updated_at as "updatedAt"
       from house_pricing where location_id = $1 and house_key = $2`,
      [locationId, houseKey]
    );
    return rows[0] || null;
  },
  async listHousePricing(locationId, { since = null, limit = 2000 } = {}) {
    const { rows } = await query(
      `select house_key as "houseKey", doc, priced_at as "pricedAt", updated_at as "updatedAt"
       from house_pricing where location_id = $1 and ($2::timestamptz is null or updated_at >= $2::timestamptz)
       order by updated_at desc limit $3`,
      [locationId, since, Math.max(1, Math.min(5000, Number(limit) || 2000))]
    );
    return rows;
  },

  /* ---- thread reads (every conversation, read for pricing evidence) ---- */
  async upsertThreadRead(locationId, contactId, doc) {
    await query(
      `insert into thread_reads (location_id, contact_id, doc, read_at, through_at)
       values ($1,$2,$3,coalesce($4::timestamptz, now()),$5)
       on conflict (location_id, contact_id)
       do update set doc = excluded.doc, read_at = excluded.read_at, through_at = excluded.through_at`,
      [locationId, contactId, doc, doc?.readAt || null, doc?.through || null]
    );
    return true;
  },
  async getThreadRead(locationId, contactId) {
    const { rows } = await query(
      `select contact_id as "contactId", doc, read_at as "readAt", through_at as "throughAt"
       from thread_reads where location_id = $1 and contact_id = $2`,
      [locationId, contactId]
    );
    return rows[0] || null;
  },
  async listThreadReads(locationId) {
    const { rows } = await query(
      `select contact_id as "contactId", doc, read_at as "readAt", through_at as "throughAt"
       from thread_reads where location_id = $1`,
      [locationId]
    );
    return rows;
  },

  /* ---- investor reads (what they told us, in their words) ---- */
  // A read replaces the last one whole: it is made from the whole thread.
  async upsertInvestorRead(locationId, contactId, doc) {
    await query(
      `insert into investor_reads (location_id, contact_id, doc, read_at, through_at)
       values ($1,$2,$3,coalesce($4::timestamptz, now()),$5)
       on conflict (location_id, contact_id)
       do update set doc = excluded.doc, read_at = excluded.read_at, through_at = excluded.through_at`,
      [locationId, contactId, doc, doc?.readAt || null, doc?.through || null]
    );
    return true;
  },
  async getInvestorRead(locationId, contactId) {
    const { rows } = await query(
      `select contact_id as "contactId", doc, read_at as "readAt", through_at as "throughAt"
       from investor_reads where location_id = $1 and contact_id = $2`,
      [locationId, contactId]
    );
    return rows[0] || null;
  },
  async listInvestorReads(locationId) {
    const { rows } = await query(
      `select contact_id as "contactId", doc, read_at as "readAt", through_at as "throughAt"
       from investor_reads where location_id = $1`,
      [locationId]
    );
    return rows;
  },

  /* ---- gatekeepers (attorneys on estates, title, escrow) ---- */
  // Same discipline as outreach agents and investors: a re-read replaces
  // doc and last_seen, never status, contact_id or imported_at.
  async upsertGatekeepers(locationId, rows) {
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const { rows: out } = await query(
        `insert into gatekeepers (id, location_id, gk_key, kind, doc)
         values ($1,$2,$3,$4,$5)
         on conflict (location_id, gk_key)
         do update set kind = excluded.kind, doc = excluded.doc, last_seen = now()
         returning (xmax = 0) as created`,
        [uuid(), locationId, r.gkKey, r.kind, r.doc]
      );
      if (out[0]?.created) created++;
      else updated++;
    }
    return { created, updated };
  },
  async listGatekeepers(locationId, { kind = null, status = null, limit = 5000 } = {}) {
    const { rows } = await query(
      `select gk_key as "gkKey", kind, status, contact_id as "contactId", imported_at as "importedAt",
              first_seen as "firstSeen", last_seen as "lastSeen", doc
       from gatekeepers
       where location_id = $1 and ($2::text is null or kind = $2) and ($3::text is null or status = $3)
       order by last_seen desc limit $4`,
      [locationId, kind, status, limit]
    );
    return rows;
  },
  async getGatekeeper(locationId, gkKey) {
    const { rows } = await query(
      `select gk_key as "gkKey", kind, status, contact_id as "contactId", imported_at as "importedAt",
              first_seen as "firstSeen", last_seen as "lastSeen", doc
       from gatekeepers where location_id = $1 and gk_key = $2`,
      [locationId, gkKey]
    );
    return rows[0] || null;
  },
  async setGatekeeperStatus(locationId, gkKey, { status, contactId, importedAt } = {}) {
    const { rowCount } = await query(
      `update gatekeepers set status = coalesce($3, status), contact_id = coalesce($4, contact_id),
              imported_at = coalesce($5, imported_at)
       where location_id = $1 and gk_key = $2`,
      [locationId, gkKey, status || null, contactId || null, importedAt || null]
    );
    return rowCount > 0;
  },
  async upsertGatekeeperHooks(locationId, rows) {
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const { rows: out } = await query(
        `insert into gatekeeper_hooks (id, location_id, hook_key, gk_key, kind, doc)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (location_id, hook_key)
         do update set gk_key = excluded.gk_key, kind = excluded.kind, doc = excluded.doc, last_seen = now()
         returning (xmax = 0) as created`,
        [uuid(), locationId, r.hookKey, r.gkKey, r.kind, r.doc]
      );
      if (out[0]?.created) created++;
      else updated++;
    }
    return { created, updated };
  },
  async listGatekeeperHooks(locationId, { gkKey = null, limit = 20000 } = {}) {
    const { rows } = await query(
      `select hook_key as "hookKey", gk_key as "gkKey", kind, first_seen as "firstSeen", last_seen as "lastSeen", doc
       from gatekeeper_hooks
       where location_id = $1 and ($2::text is null or gk_key = $2)
       order by first_seen desc limit $3`,
      [locationId, gkKey, limit]
    );
    return rows;
  },

  /* ---- visual comps (ghl-broker/visual-underwrite.js) ---- */
  async createVisualJob({ locationId, address, addressKey, contactId = null, offerId = null, doc = {} }) {
    const { rows } = await query(
      `insert into visual_jobs (id, location_id, address, address_key, contact_id, offer_id, doc)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (location_id, address_key) where status in ('queued', 'running', 'checking') do nothing
       returning ${VISUAL_COLS}`,
      [uuid(), locationId, address, addressKey, contactId, offerId, doc]
    );
    if (rows[0]) return { job: visualRow(rows[0]), created: true };
    return { job: (await this.listVisualJobs(locationId, { addressKey }))[0] || null, created: false };
  },
  async getVisualJob(id) {
    const { rows } = await query(`select ${VISUAL_COLS} from visual_jobs where id = $1`, [id]);
    return rows[0] ? visualRow(rows[0]) : null;
  },
  async listVisualJobs(locationId, { since = null, addressKey = null, active = false } = {}) {
    const { rows } = await query(
      `select ${VISUAL_COLS} from visual_jobs
       where location_id = $1 and ($2::timestamptz is null or created_at >= $2) and ($3::text is null or address_key = $3)
         and (not $4::boolean or status in ('queued', 'running', 'checking'))
       order by created_at desc limit 5000`,
      [locationId, since, addressKey, active]
    );
    return rows.map(visualRow);
  },
  // Appended in one statement, so two comps sent at once both land. Null when
  // the job isn't running or is full.
  async addVisualComp(id, comp, max) {
    const { rows } = await query(
      `update visual_jobs set updated_at = now(),
         doc = jsonb_set(doc, '{comps}', coalesce(doc->'comps', '[]'::jsonb) || jsonb_build_array($2::jsonb))
       where id = $1 and status = 'running' and jsonb_array_length(coalesce(doc->'comps', '[]'::jsonb)) < $3
       returning jsonb_array_length(doc->'comps') as n`,
      [id, JSON.stringify(comp), max]
    );
    return rows[0] ? Number(rows[0].n) : null;
  },
  async moveVisualJob(id, from, to, patch = {}) {
    const { rows } = await query(
      `update visual_jobs set status = $3, doc = doc || $4::jsonb, updated_at = now()
       where id = $1 and status = any($2::text[]) returning ${VISUAL_COLS}`,
      [id, from, to, JSON.stringify(patch)]
    );
    return rows[0] ? visualRow(rows[0]) : null;
  },
  // The Comps pane takes a finished job's comps once.
  async claimVisualJobs(locationId, addressKey) {
    const { rows } = await query(
      `update visual_jobs set claimed_at = now()
       where location_id = $1 and address_key = $2 and status in ('done', 'review') and claimed_at is null returning ${VISUAL_COLS}`,
      [locationId, addressKey]
    );
    return rows.map(visualRow);
  },

  /* ---- lot owners (the luxury teardown lane, ghl-broker/lot-finder.js) ---- */
  // Lifecycle in columns, the parcel and the phones in doc; a weekly re-pull
  // never undoes a trace or an import.
  async upsertLotOwners(locationId, rows) {
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const { rows: out } = await query(
        `insert into lot_owners (id, location_id, owner_key, pocket_id, doc)
         values ($1,$2,$3,$4,$5)
         on conflict (location_id, owner_key)
         do update set pocket_id = excluded.pocket_id, doc = lot_owners.doc || excluded.doc, last_seen = now()
         returning (xmax = 0) as created`,
        [uuid(), locationId, r.ownerKey, r.pocketId, r.doc]
      );
      if (out[0]?.created) created++;
      else updated++;
    }
    return { created, updated };
  },
  async listLotOwners(locationId, { pocketId = null, status = null, limit = 5000 } = {}) {
    const { rows } = await query(
      `select owner_key as "ownerKey", pocket_id as "pocketId", status, contact_id as "contactId", imported_at as "importedAt",
              first_seen as "firstSeen", last_seen as "lastSeen", doc
       from lot_owners
       where location_id = $1 and ($2::text is null or pocket_id = $2) and ($3::text is null or status = $3)
       order by first_seen asc limit $4`,
      [locationId, pocketId, status, limit]
    );
    return rows;
  },
  // Just the contact ids on the owner list, no docs: the agent roster only
  // needs to know who is an owner (audit 2026-12-10 LX-7).
  async listLotOwnerContactIds(locationId) {
    const { rows } = await query(
      `select distinct contact_id as "contactId" from lot_owners where location_id = $1 and contact_id is not null`,
      [locationId]
    );
    return rows.map((r) => r.contactId);
  },
  // See sellerContactIdsQuery.
  async listSellerContactIds(locationId, { tagPatterns = SELLER_TAGS_DEFAULT } = {}) {
    const { text, params } = sellerContactIdsQuery({ locationId, tagPatterns });
    const { rows } = await query(text, params);
    return rows.map((r) => r.contactId).filter(Boolean);
  },
  async getLotOwner(locationId, ownerKey) {
    const { rows } = await query(
      `select owner_key as "ownerKey", pocket_id as "pocketId", status, contact_id as "contactId", imported_at as "importedAt",
              first_seen as "firstSeen", last_seen as "lastSeen", doc
       from lot_owners where location_id = $1 and owner_key = $2`,
      [locationId, ownerKey]
    );
    return rows[0] || null;
  },
  async setLotOwner(locationId, ownerKey, { status, contactId, importedAt, doc } = {}) {
    const { rowCount } = await query(
      `update lot_owners set status = coalesce($3, status), contact_id = coalesce($4, contact_id),
              imported_at = coalesce($5, imported_at), doc = coalesce($6, doc)
       where location_id = $1 and owner_key = $2`,
      [locationId, ownerKey, status || null, contactId || null, importedAt || null, doc || null]
    );
    return rowCount > 0;
  },
  // The builders who buy in a pocket, read off the new builds that sold there.
  async upsertLotBuilders(locationId, rows) {
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const { rows: out } = await query(
        `insert into lot_builders (id, location_id, builder_key, pocket_id, doc)
         values ($1,$2,$3,$4,$5)
         on conflict (location_id, builder_key)
         do update set pocket_id = excluded.pocket_id, doc = lot_builders.doc ||
           (case when excluded.doc->>'reach'='none' and lot_builders.doc ? 'reach'
             then excluded.doc - 'reach' else excluded.doc end), last_seen = now()
         returning (xmax = 0) as created`,
        [uuid(), locationId, r.builderKey, r.pocketId, r.doc]
      );
      if (out[0]?.created) created++;
      else updated++;
    }
    return { created, updated };
  },
  /* ---- luxury tracker (the Luxury page's hand-picked stages) ---- */
  async listLuxuryTracker(locationId, side = null) {
    const { rows } = await query(
      `select side, key, stage, note, label, updated_at as "updatedAt"
       from luxury_tracker where location_id = $1 and ($2::text is null or side = $2)`,
      [locationId, side]
    );
    return rows.map((r) => ({ ...r, updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : r.updatedAt }));
  },
  async setLuxuryTracker(locationId, { side, key, stage, note = "", label = {} }) {
    // Only the parts of the label we have: an empty name never wipes a saved one.
    const kept = Object.fromEntries(Object.entries(label || {}).filter(([, v]) => v));
    const { rows } = await query(
      `insert into luxury_tracker (location_id, side, key, stage, note, label, updated_at)
       values ($1,$2,$3,$4,$5,$6,now())
       on conflict (location_id, side, key)
       do update set stage = excluded.stage, note = excluded.note,
         label = case when excluded.label = '{}'::jsonb then luxury_tracker.label else luxury_tracker.label || excluded.label end,
         updated_at = now()
       returning side, key, stage, note, label, updated_at as "updatedAt"`,
      [locationId, side, key, stage, note, kept]
    );
    const r = rows[0];
    return { ...r, updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : r.updatedAt };
  },
  async listLotBuilders(locationId, { pocketId = null, status = null, limit = 5000 } = {}) {
    const { rows } = await query(
      `select builder_key as "builderKey", pocket_id as "pocketId", status, contact_id as "contactId", imported_at as "importedAt",
              first_seen as "firstSeen", last_seen as "lastSeen", doc
       from lot_builders
       where location_id = $1 and ($2::text is null or pocket_id = $2) and ($3::text is null or status = $3)
       order by first_seen asc limit $4`,
      [locationId, pocketId, status, limit]
    );
    return rows;
  },
  async setLotBuilder(locationId, builderKey, { status, contactId, importedAt, doc } = {}) {
    const { rowCount } = await query(
      `update lot_builders set status = coalesce($3, status), contact_id = coalesce($4, contact_id),
              imported_at = coalesce($5, imported_at), doc = coalesce($6, doc)
       where location_id = $1 and builder_key = $2`,
      [locationId, builderKey, status || null, contactId || null, importedAt || null, doc || null]
    );
    return rowCount > 0;
  },

  /* ---- contact record (the app's own memory of a person) ---- */
  // Person-scoped and permanent: nothing re-syncs over these rows and the
  // investor prune never sees them. See schema.pg.sql for the shapes.
  async getContactProfile(locationId, contactId) {
    const { rows } = await query(
      `select id, location_id as "locationId", contact_id as "contactId", party, name, email, phone, tags, facts,
              ghl_seen_at as "ghlSeenAt", projected_at as "projectedAt", created_at as "createdAt", updated_at as "updatedAt"
         from contact_profiles where location_id = $1 and contact_id = $2`,
      [locationId, contactId]
    );
    return rows[0] || null;
  },
  // Merge patch: only the keys given change. `facts` is replaced whole — the
  // caller computed the merge with addFact/removeFact and hands back the doc.
  async upsertContactProfile(locationId, contactId, patch = {}) {
    const { rows } = await query(
      `insert into contact_profiles (id, location_id, contact_id, party, name, email, phone, tags, facts, ghl_seen_at, projected_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (location_id, contact_id) do update set
         party = coalesce(excluded.party, contact_profiles.party),
         name = coalesce(excluded.name, contact_profiles.name),
         email = coalesce(excluded.email, contact_profiles.email),
         phone = coalesce(excluded.phone, contact_profiles.phone),
         tags = case when $12::boolean then excluded.tags else contact_profiles.tags end,
         facts = case when $13::boolean then excluded.facts else contact_profiles.facts end,
         ghl_seen_at = coalesce(excluded.ghl_seen_at, contact_profiles.ghl_seen_at),
         projected_at = coalesce(excluded.projected_at, contact_profiles.projected_at),
         updated_at = now()
       returning id, location_id as "locationId", contact_id as "contactId", party, name, email, phone, tags, facts,
                 ghl_seen_at as "ghlSeenAt", projected_at as "projectedAt", created_at as "createdAt", updated_at as "updatedAt"`,
      [uuid(), locationId, contactId, patch.party ?? null, patch.name ?? null, patch.email ?? null, patch.phone ?? null,
       JSON.stringify(patch.tags ?? []), JSON.stringify(patch.facts ?? {}), patch.ghlSeenAt ?? null, patch.projectedAt ?? null,
       patch.tags !== undefined, patch.facts !== undefined]
    );
    return rows[0];
  },
  async listContactProfiles(locationId, { party = null, limit = 20000 } = {}) {
    const params = [locationId];
    let where = "";
    if (party) { params.push(party); where = ` and party = $${params.length}`; }
    params.push(limit);
    const { rows } = await query(
      `select id, location_id as "locationId", contact_id as "contactId", party, name, email, phone, tags, facts,
              ghl_seen_at as "ghlSeenAt", projected_at as "projectedAt", created_at as "createdAt", updated_at as "updatedAt"
         from contact_profiles where location_id = $1${where} order by updated_at desc limit $${params.length}`,
      params
    );
    return rows;
  },
  // Append-only. A row whose dedupe key already exists is skipped, not an
  // error — that is the whole point of the key.
  async appendContactEvents(locationId, contactId, events = []) {
    let inserted = 0;
    let skipped = 0;
    for (const e of events) {
      if (!e?.type || !e.at) { skipped++; continue; }
      const { rowCount } = await query(
        `insert into contact_events (id, location_id, contact_id, party, type, at, address, offer_id, deal_id, source, ref, dedupe_key, data)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         on conflict (location_id, contact_id, dedupe_key) where dedupe_key is not null do nothing`,
        [e.id || uuid(), locationId, contactId, e.party || null, e.type, e.at, e.address || null, e.offerId || null, e.dealId || null,
         e.source || "operator", e.ref || null, e.dedupeKey || null, JSON.stringify(e.data || {})]
      );
      if (rowCount) inserted++;
      else skipped++;
    }
    return { inserted, skipped };
  },
  async listContactEvents(locationId, contactId, { limit = 500, since = null, types = null } = {}) {
    const params = [locationId, contactId];
    let where = "";
    if (since) { params.push(since); where += ` and at >= $${params.length}`; }
    if (Array.isArray(types) && types.length) { params.push(types); where += ` and type = any($${params.length}::text[])`; }
    params.push(limit);
    const { rows } = await query(
      `select id, contact_id as "contactId", party, type, at, address, offer_id as "offerId", deal_id as "dealId", source, ref,
              dedupe_key as "dedupeKey", data, created_at as "createdAt"
         from contact_events where location_id = $1 and contact_id = $2${where}
         order by at desc, created_at desc limit $${params.length}`,
      params
    );
    return rows.map((r) => ({ ...r, at: r.at instanceof Date ? r.at.toISOString() : r.at }));
  },
  // How many buyers each deal actually went to (2026-11-23, the Deals list):
  // distinct contacts with a blast_sent or deal_hand_sent on the offer, and
  // the newest. One grouped read on contact_events_offer_idx for the whole
  // list. { [offerId]: { sent, lastAt } }; a deal with none is left out.
  async dealSendCounts(locationId, offerIds = [], { types = DEAL_SEND_EVENT_TYPES } = {}) {
    const ids = [...new Set((offerIds || []).filter(Boolean).map(String))];
    if (!ids.length) return {};
    const { rows } = await query(
      `select offer_id as "offerId", count(distinct contact_id)::int as sent, max(at) as "lastAt"
         from contact_events where location_id = $1 and offer_id = any($2::text[]) and type = any($3::text[])
        group by offer_id`,
      [locationId, ids, types]
    );
    return Object.fromEntries(rows.map((r) => [r.offerId, { sent: Number(r.sent) || 0, lastAt: r.lastAt instanceof Date ? r.lastAt.toISOString() : r.lastAt || null }]));
  },
  async listContactEventsByOffer(locationId, offerId, { limit = 200 } = {}) {
    const { rows } = await query(
      `select id, contact_id as "contactId", party, type, at, address, offer_id as "offerId", deal_id as "dealId", source, ref,
              dedupe_key as "dedupeKey", data, created_at as "createdAt"
         from contact_events where location_id = $1 and offer_id = $2 order by at desc limit $3`,
      [locationId, offerId, limit]
    );
    return rows.map((r) => ({ ...r, at: r.at instanceof Date ? r.at.toISOString() : r.at }));
  },
  // Everything that happened in this location since `since`, oldest first.
  // The per-contact index cannot serve this; contact_events_loc_at_idx can.
  // The investor follow-up ladder and the funnel report are both built on it.
  // `notParty` drops one side's events (a null party is kept) — the buyer
  // book reads talk events with notParty "agent", so the agents' far larger
  // share can't fill the limit.
  //
  // Past `limit`, the NEWEST rows are kept and the array says so
  // (`rows.truncated`). Until 2026-09-29 it kept the oldest: a busy window
  // cut exactly the week every clock was asking about.
  async listContactEventsSince(locationId, sinceIso, { types = null, limit = 5000, notParty = null } = {}) {
    const { text, params } = eventsSinceQuery({ locationId, sinceIso, types, notParty, limit });
    const { rows } = await query(text, params);
    return keepNewest(rows.map((r) => ({ ...r, at: r.at instanceof Date ? r.at.toISOString() : r.at })), limit);
  },
  // One page of the same window, oldest first, after the (at, id) of the last
  // row of the page before. `next` is null on the last page. What
  // contact-events.js allEventsSince walks when a caller needs all of it.
  async listContactEventsPage(locationId, sinceIso, { types = null, notParty = null, after = null, limit = 2000 } = {}) {
    const { text, params } = eventsPageQuery({ locationId, sinceIso, types, notParty, after, limit });
    const { rows } = await query(text, params);
    const out = rows.map((r) => ({ ...r, at: r.at instanceof Date ? r.at.toISOString() : r.at }));
    const last = out.at(-1);
    return { rows: out, next: out.length >= limit && last ? { at: last.at, id: last.id } : null };
  },
  // The newest communication per contact — see lastActivityQuery for why it
  // has no window.
  async lastContactActivity(locationId, { types = null, limit = 5000, inboundOnly = false } = {}) {
    const { text, params } = lastActivityQuery({ locationId, types, limit, inboundOnly });
    const { rows } = await query(text, params);
    return rows.map((r) => ({ ...r, at: r.at instanceof Date ? r.at.toISOString() : r.at }));
  },
  // The outcome projection the funnel report reads: enough of each offer to
  // count a status transition, a counter spread and a pass reason, and nothing
  // else. Note the window is on created_at — a status can land on an offer
  // created long before it, so callers widen the horizon themselves.
  async listOfferOutcomesSince(locationId, sinceIso, { limit = 5000 } = {}) {
    const { rows } = await query(
      `select id, contact_id as "contactId", address, created_at as "createdAt",
              cash_amount as "cashAmount", status, status_at as "statusAt",
              coalesce(doc->'statusHistory', '[]'::jsonb) as "statusHistory",
              doc->'counter' as counter, doc->'deal' as deal,
              doc->'arv' as arv, doc->'repairs' as repairs,
              doc->>'floatSentAt' as "floatSentAt", coalesce(doc->'sends', '[]'::jsonb) as sends
         from offers where location_id = $1 and created_at >= $2
         order by created_at asc limit $3`,
      [locationId, sinceIso, limit]
    );
    return rows.map((r) => ({
      ...r,
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
      statusAt: r.statusAt instanceof Date ? r.statusAt.toISOString() : r.statusAt,
      cashAmount: r.cashAmount == null ? null : Number(r.cashAmount),
    }));
  },

  /* ---- job cursors ---- */
  // Reserve a paid read in one statement across overlapping workers.
  async reserveDailyCredit(locationId, name, { day, cap, at }) {
    if (!Number.isSafeInteger(cap) || cap < 1 || !day) return false;
    const { rows } = await query(
      `insert into job_cursors (location_id, name, at, doc)
       values ($1,$2,$3,jsonb_build_object('day',$4::text,'cap',$5::int,'used',1))
       on conflict (location_id,name) do update set at = excluded.at,
         doc = jsonb_set(excluded.doc, '{used}', to_jsonb(case
           when job_cursors.doc->>'day' = $4 then (job_cursors.doc->>'used')::int + 1 else 1 end))
       where (job_cursors.doc->>'day') < $4 or
          ((job_cursors.doc->>'day') = $4 and (job_cursors.doc->>'used')::int between 0 and ($5::int - 1))
       returning name`, [locationId, name, at, day, cap]);
    return rows.length === 1;
  },
  // Only one broker can acquire a sweep during a rolling deployment.
  async compareJobCursor(locationId, name, prior, next) {
    const result = prior ? await query(
      `update job_cursors set at=$3, doc=$4 where location_id=$1 and name=$2
       and at=$5 and doc=$6::jsonb returning name`,
      [locationId,name,next.at,next.doc,prior.at,prior.doc]
    ) : await query(
      `insert into job_cursors (location_id,name,at,doc) values ($1,$2,$3,$4)
       on conflict (location_id,name) do nothing returning name`,
      [locationId,name,next.at,next.doc]
    );
    return result.rows.length === 1;
  },
  async getJobCursor(locationId, name) {
    const { rows } = await query(
      `select at, doc from job_cursors where location_id = $1 and name = $2`, [locationId, name]);
    if (!rows[0]) return null;
    const at = rows[0].at;
    return { at: at instanceof Date ? at.toISOString() : at, doc: rows[0].doc || {} };
  },
  async setJobCursor(locationId, name, { at = nowIso(), doc = {} } = {}) {
    await query(
      `insert into job_cursors (location_id, name, at, doc) values ($1,$2,$3,$4)
       on conflict (location_id, name) do update set at = excluded.at, doc = excluded.doc`,
      [locationId, name, at, doc]
    );
    return { at, doc };
  },
  // Every job's cursor for the switchboard (shared/line.js lineJobs): when it
  // last ran and whether it failed. Only those fields — the audit keeps its
  // whole night's findings on its cursor.
  async listJobCursors(locationId) {
    const { rows } = await query(
      `select name, at, jsonb_build_object(
          'failed', doc->'failed', 'tries', doc->'tries', 'lastDaily', doc->'lastDaily', 'error', doc->'error',
          'run', jsonb_build_object('startedAt', doc->'run'->'startedAt'),
          'last', case when jsonb_typeof(doc->'last') = 'object' then jsonb_build_object(
            'at', doc->'last'->'at', 'finishedAt', doc->'last'->'finishedAt', 'status', doc->'last'->'status', 'error', doc->'last'->'error') end
        ) as doc
         from job_cursors where location_id = $1 order by name`,
      [locationId]
    );
    return rows.map((r) => ({ name: r.name, at: r.at instanceof Date ? r.at.toISOString() : r.at, doc: r.doc || {} }));
  },

  /* ---- app errors (durable, deduped by fingerprint) ---- */
  // An error back after APP_ERROR_REOPEN_DAYS quiet days gets reopened_at, so
  // Slack's #machine tells it again (the SET reads the row as it was).
  async recordAppError(locationId, { fingerprint, area, message, context = {}, at = nowIso() }) {
    await query(
      `insert into app_errors (location_id, fingerprint, area, message, context, count, first_at, last_at)
       values ($1,$2,$3,$4,$5,1,$6,$6)
       on conflict (location_id, fingerprint) do update
         set count = app_errors.count + 1,
             reopened_at = case when excluded.last_at - app_errors.last_at >= make_interval(days => $7::int) then excluded.last_at else app_errors.reopened_at end,
             last_at = excluded.last_at, message = excluded.message, context = excluded.context`,
      [locationId, fingerprint, area, message, context, at, APP_ERROR_REOPEN_DAYS]
    );
  },
  async listAppErrorsSince(locationId, sinceIso, { limit = 100 } = {}) {
    const { rows } = await query(
      `select fingerprint, area, message, context, count, first_at as "firstAt", last_at as "lastAt", reopened_at as "reopenedAt"
         from app_errors where location_id = $1 and last_at >= $2 order by last_at desc limit $3`,
      [locationId, sinceIso, limit]);
    const iso = (v) => (v instanceof Date ? v.toISOString() : v);
    return rows.map((r) => ({ ...r, firstAt: iso(r.firstAt), lastAt: iso(r.lastAt), reopenedAt: r.reopenedAt ? iso(r.reopenedAt) : null }));
  },

  /* ---- coach proposals ---- */
  async createCoachProposal(doc) {
    const id = doc.id || uuid();
    const ts = nowIso();
    const full = { ...doc, id, status: doc.status || "open", createdAt: doc.createdAt || ts, updatedAt: ts };
    await query(
      `insert into coach_proposals (id, location_id, kind, status, dedupe_key, doc, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, full.locationId, full.kind, full.status, full.dedupeKey || null, full, full.createdAt, ts]
    );
    return full;
  },
  async listCoachProposals(locationId, { status = null, since = null, limit = 200 } = {}) {
    const params = [locationId];
    let where = "";
    if (Array.isArray(status) && status.length) { params.push(status); where += ` and status = any($${params.length}::text[])`; }
    else if (status && !Array.isArray(status)) { params.push(status); where += ` and status = $${params.length}`; }
    if (since) { params.push(since); where += ` and created_at >= $${params.length}`; }
    params.push(limit);
    const { rows } = await query(
      `select doc from coach_proposals where location_id = $1${where} order by created_at desc limit $${params.length}`, params);
    return rows.map((r) => r.doc);
  },
  async getCoachProposal(id) {
    const { rows } = await query(`select doc from coach_proposals where id = $1`, [id]);
    return rows[0]?.doc || null;
  },
  async updateCoachProposal(id, doc) {
    const ts = nowIso();
    const full = { ...doc, updatedAt: ts };
    const { rowCount } = await query(
      `update coach_proposals set doc = $2, status = $3, updated_at = $4 where id = $1`, [id, full, full.status || "open", ts]);
    return rowCount > 0 ? full : null;
  },

  async contactRecordStats(locationId) {
    const { rows } = await query(
      `select (select count(*) from contact_profiles where location_id = $1)::int as profiles,
              (select count(*) from contact_events where location_id = $1)::int as events,
              (select count(*) from contact_events where location_id = $1 and source = 'import')::int as "importedEvents",
              (select max(created_at) from contact_events where location_id = $1 and source = 'import') as "lastImportAt"`,
      [locationId]
    );
    return rows[0];
  },

  /* ---- Zillow comp inbox ---- */
  // Resolve a location from a capture token. The bookmarklet has no
  // location_id — the token IS the credential, so this is the one lookup that
  // maps an opaque string back to a tenant. Kept to an exact match on the
  // settings blob so a malformed token can't pattern-match its way in.
  async findLocationByCaptureToken(token) {
    const { rows } = await query(
      `select location_id as "locationId" from offer_settings
       where doc->>'captureToken' = $1 limit 1`,
      [token]
    );
    return rows[0]?.locationId || null;
  },
  async addCompCaptures(locationId, items) {
    const saved = [];
    for (const item of items) {
      const id = uuid();
      const doc = { ...item, id, locationId, createdAt: nowIso() };
      // Re-grabbing the same house refreshes it rather than stacking
      // duplicates — you often revisit a comp after looking at more photos.
      const { rows } = await query(
        `insert into comp_captures (id, location_id, zpid, address, doc)
         values ($1,$2,$3,$4,$5)
         on conflict (location_id, zpid) where zpid is not null
         do update set doc = $5, address = $4, created_at = now()
         returning doc`,
        [id, locationId, item.zpid || null, item.address || null, doc]
      );
      if (rows[0]) saved.push(rows[0].doc);
    }
    // Housekeeping on write: a stale comp is worse than no comp, and nobody
    // will ever come here to clean up by hand.
    await query(`delete from comp_captures where location_id = $1 and created_at < now() - interval '30 days'`, [locationId]);
    return saved;
  },
  async listCompCaptures(locationId, { limit = 200 } = {}) {
    const { rows } = await query(
      `select doc from comp_captures where location_id = $1 order by created_at desc limit $2`,
      [locationId, limit]
    );
    return rows.map((r) => r.doc);
  },
  async deleteCompCaptures(locationId, ids = null) {
    const { rowCount } = ids?.length
      ? await query(`delete from comp_captures where location_id = $1 and id = any($2::uuid[])`, [locationId, ids])
      : await query(`delete from comp_captures where location_id = $1`, [locationId]);
    return rowCount;
  },

  /* ---- investor datarooms ---- */
  async createDataroom(doc) {
    const id = doc.id || uuid();
    const ts = nowIso();
    const full = { ...doc, id, createdAt: ts, updatedAt: ts, status: doc.status || "active" };
    await query(
      `insert into datarooms (id, location_id, offer_id, address, status, doc, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$7)`,
      [id, full.locationId, full.offerId || null, full.address || null, full.status, full, ts]
    );
    return full;
  },
  async getDataroom(id) {
    const { rows } = await query(`select doc from datarooms where id = $1`, [id]);
    return rows[0]?.doc || null;
  },
  async listDatarooms(locationId, { offerId = null, limit = 200 } = {}) {
    const { rows } = offerId
      ? await query(
          `select doc from datarooms where location_id = $1 and offer_id = $2 order by created_at desc limit $3`,
          [locationId, offerId, limit]
        )
      : await query(
          `select doc from datarooms where location_id = $1 order by created_at desc limit $2`,
          [locationId, limit]
        );
    return rows.map((r) => r.doc);
  },
  async updateDataroom(id, doc) {
    const full = { ...doc, updatedAt: nowIso() };
    const { rowCount } = await query(
      `update datarooms set doc = $2, status = $3, updated_at = $4 where id = $1`,
      [id, full, full.status || "active", full.updatedAt]
    );
    return rowCount > 0 ? full : null;
  },
  async deleteDataroom(id) {
    await query(`delete from dataroom_events where dataroom_id = $1`, [id]).catch(() => {});
    await query(`delete from dataroom_invites where dataroom_id = $1`, [id]).catch(() => {});
    const { rowCount } = await query(`delete from datarooms where id = $1`, [id]);
    return rowCount > 0;
  },

  // Invites. Columns (not doc) carry everything the token lookup and the
  // lockout counter touch, so a hot path is one indexed read/write.
  async createDataroomInvite(row) {
    const id = row.id || uuid();
    await query(
      `insert into dataroom_invites
         (id, dataroom_id, location_id, token_hash, contact_id, name, phone, status, expires_at, doc)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, row.dataroomId, row.locationId, row.tokenHash,
       row.contactId || null, row.name || null, row.phone || null, row.status || "active",
       row.expiresAt || null, row.doc || {}]
    );
    return this.getDataroomInvite(id);
  },
  async getDataroomInvite(id) {
    const { rows } = await query(`${INVITE_SELECT} where id = $1`, [id]);
    return rows[0] || null;
  },
  async getDataroomInviteByTokenHash(tokenHash) {
    const { rows } = await query(`${INVITE_SELECT} where token_hash = $1`, [tokenHash]);
    return rows[0] || null;
  },
  async listDataroomInvites(dataroomId) {
    const { rows } = await query(`${INVITE_SELECT} where dataroom_id = $1 order by created_at`, [dataroomId]);
    return rows;
  },
  // Every link ever issued to one contact, newest first — the Conversation
  // AI reads it to tell an investor "you opened it twice" from "not yet".
  async listDataroomInvitesByContact(locationId, contactId, { limit = 50 } = {}) {
    const { rows } = await query(
      `${INVITE_SELECT} where location_id = $1 and contact_id = $2 order by created_at desc limit $3`,
      [locationId, contactId, limit]
    );
    return rows;
  },
  // Partial update by column name (camelCase keys map to the snake_case
  // columns in INVITE_COLUMNS). Unknown keys are ignored.
  async updateDataroomInvite(id, patch) {
    const sets = [];
    const vals = [id];
    for (const [k, v] of Object.entries(patch || {})) {
      const col = INVITE_COLUMNS[k];
      if (!col) continue;
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    }
    if (!sets.length) return this.getDataroomInvite(id);
    await query(`update dataroom_invites set ${sets.join(", ")} where id = $1`, vals);
    return this.getDataroomInvite(id);
  },

  async logDataroomEvent(dataroomId, inviteId, kind, detail = {}) {
    await query(
      `insert into dataroom_events (id, dataroom_id, invite_id, kind, detail) values ($1,$2,$3,$4,$5)`,
      [uuid(), dataroomId, inviteId || null, kind, detail]
    );
  },
  async listDataroomEvents(dataroomId, { limit = 200 } = {}) {
    const { rows } = await query(
      `select id, invite_id as "inviteId", kind, detail, created_at as "createdAt"
       from dataroom_events where dataroom_id = $1 order by created_at desc limit $2`,
      [dataroomId, limit]
    );
    return rows;
  },
};

// Columns the invite row exposes to callers, and the camelCase→column map
// updateDataroomInvite patches through.
const INVITE_COLUMNS = {
  status: "status", expiresAt: "expires_at",
  firstViewedAt: "first_viewed_at", lastViewedAt: "last_viewed_at", viewCount: "view_count",
  sentAt: "sent_at", name: "name", phone: "phone", contactId: "contact_id",
  tokenHash: "token_hash", doc: "doc",
};
const INVITE_SELECT = `select id, dataroom_id as "dataroomId", location_id as "locationId",
    token_hash as "tokenHash", contact_id as "contactId", name, phone, status,
    expires_at as "expiresAt", first_viewed_at as "firstViewedAt",
    last_viewed_at as "lastViewedAt", view_count as "viewCount", sent_at as "sentAt",
    created_at as "createdAt", doc
  from dataroom_invites`;

/* ============================================================= *
 * JSON-file fallback backend
 * ============================================================= */

const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
const STORE_FILE = path.join(DATA_DIR, "store.json");

function loadFile() {
  try {
    return JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
  } catch {
    return { offers: {}, offerSettings: {} };
  }
}

const fileStore = (() => {
  let data = null;
  let writeTimer = null;
  const ensure = () => {
    if (!data) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      data = loadFile();
      data.offers = data.offers || {};
      data.offerSettings = data.offerSettings || {};
      data.outreachAgents = data.outreachAgents || {};
      data.outreachListings = data.outreachListings || {};
      data.outreachPulls = data.outreachPulls || [];
      data.outreachBatches = data.outreachBatches || {};
      data.datarooms = data.datarooms || {};
      data.dataroomInvites = data.dataroomInvites || {};
      data.dataroomEvents = data.dataroomEvents || [];
      data.offerPhotos = data.offerPhotos || {};
      data.offerVideos = data.offerVideos || {};
      data.dealDocs = data.dealDocs || {};
      data.compCaptures = data.compCaptures || {};
      data.investors = data.investors || {};
      data.investorReads = data.investorReads || {};
      data.housePricing = data.housePricing || {};
      data.threadReads = data.threadReads || {};
      data.gatekeepers = data.gatekeepers || {};
      data.gatekeeperHooks = data.gatekeeperHooks || {};
      data.lotOwners = data.lotOwners || {};
      data.visualJobs = data.visualJobs || {};
      data.lotBuilders = data.lotBuilders || {};
      data.luxuryTracker = data.luxuryTracker || {};
      data.jobCursors = data.jobCursors || {};
      data.replyDrafts = data.replyDrafts || {};
      data.appErrors = data.appErrors || {};
      data.coachProposals = data.coachProposals || {};
      data.contactProfiles = data.contactProfiles || {};
      data.contactEvents = data.contactEvents || {};   // "<loc>|<contact>" → [events]; never pruned (dev backend)
      adoptLegacyOutreachRows();
    }
    return data;
  };
  // One location's events in a window, unordered: listContactEventsSince and
  // listContactEventsPage sort and cut it their own ways.
  const jsonEventWindow = (locationId, sinceIso, { types = null, notParty = null } = {}) =>
    Object.entries(data.contactEvents)
      .filter(([k]) => k.startsWith(`${locationId}|`))
      .flatMap(([, list]) => list)
      .filter((e) => e.at >= sinceIso && (!types?.length || types.includes(e.type)) && (!notParty || !e.party || e.party !== notParty));
  // Adopt pre-batch rows (no batchId) into one "Earlier pulls" batch per
  // location, re-keying "<loc>|<key>" entries to "<loc>|<batchId>|<key>".
  const adoptLegacyOutreachRows = () => {
    const legacyBatchByLoc = {};
    const batchFor = (locationId) => {
      if (!legacyBatchByLoc[locationId]) {
        const id = uuid();
        data.outreachBatches[id] = {
          id, locationId, name: "Earlier pulls", autoNamed: false,
          createdAt: nowIso(), updatedAt: nowIso(),
        };
        legacyBatchByLoc[locationId] = id;
      }
      return legacyBatchByLoc[locationId];
    };
    let touched = false;
    for (const bucket of ["outreachAgents", "outreachListings"]) {
      for (const [k, row] of Object.entries(data[bucket])) {
        if (row.batchId) continue;
        row.batchId = batchFor(row.locationId);
        delete data[bucket][k];
        const key = bucket === "outreachAgents" ? row.agentKey : row.listingKey;
        data[bucket][`${row.locationId}|${row.batchId}|${key}`] = row;
        touched = true;
      }
    }
    if (touched) persist();
  };
  const persist = () => {
    clearTimeout(writeTimer);
    writeTimer = setTimeout(() => {
      try {
        fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2));
      } catch (e) {
        console.error("store: file persist failed:", e.message);
      }
    }, 50);
  };

  return {
    async init() {
      ensure();
      console.warn(`store: DATABASE_URL not set — using JSON file fallback at ${STORE_FILE}`);
    },

    async createOffer(doc) {
      ensure();
      const id = doc.id || uuid();
      const full = { ...doc, id, createdAt: nowIso() };
      data.offers[id] = full;
      persist();
      return full;
    },
    async listOffers(locationId, { contactId = null, limit = 50, lean = false } = {}) {
      ensure();
      const rows = Object.values(data.offers)
        .filter((o) => o.locationId === locationId && (!contactId || o.contactId === contactId))
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit);
      // Trimmed the way Postgres trims (leanOfferDoc), so a test here sees
      // the row production sees.
      return lean ? rows.map((o) => toListOffer(leanOfferDoc(o))) : rows;
    },
    async listOffersByIds(locationId, ids = [], { lean = false } = {}) {
      ensure();
      const rows = [...new Set(ids || [])].map((id) => data.offers[id]).filter((o) => o && o.locationId === locationId)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
      return lean ? rows.map((o) => toListOffer(leanOfferDoc(o))) : rows;
    },
    async countPendingLetters(locationId) {
      return (await this.listPendingOfferSends(locationId,{limit:Number.MAX_SAFE_INTEGER})).length;
    },
    // Same answer as pendingSendsQuery: among the newest `limit`, never a deal.
    async listPendingOfferSends(locationId, { limit = 300, floatedSince = null } = {}) {
      ensure();
      const empty = (v) => v == null || v === false;
      const pending = (o) => Boolean(o.autoSendPending) && typeof o.autoSendPending === "object" && !Array.isArray(o.autoSendPending);
      const floated = (o) => Boolean(floatedSince) && o.proactive?.realmCheckAt != null
        && String(o.proactive.realmCheckAt) >= floatedSince && empty(o.paperAfterFloat);
      return Object.values(data.offers)
        .filter((o) => o.locationId === locationId)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit)
        .filter((o) => empty(o.deal) && (pending(o) || floated(o)));
    },
    async listDeals(locationId, { limit = 200 } = {}) {
      ensure();
      return Object.values(data.offers)
        .filter((o) => o.locationId === locationId && o.deal)
        .sort((a, b) => (b.deal.createdAt || "").localeCompare(a.deal.createdAt || ""))
        .slice(0, limit);
    },
    // The file backend has no columns to mirror, so it filters the docs the
    // Postgres index exists to avoid scanning. Same answer, same order.
    async listOffersForFollowUp(locationId, { statuses = [...OPEN_STATUSES], before = null, since = null, limit = 200, offset = 0 } = {}) {
      ensure();
      const want = new Set(statuses);
      const at = (o) => o.statusAt || o.createdAt || "";
      return Object.values(data.offers)
        .filter((o) => o.locationId === locationId && want.has(effectiveStatus(o)))
        .filter((o) => !before || !at(o) || at(o) <= before)
        .filter((o) => !since || !at(o) || at(o) >= since)
        .sort((a, b) => String(at(a)).localeCompare(String(at(b))) || String(a.id || "").localeCompare(String(b.id || "")))
        .slice(Math.max(0, offset), Math.max(0, offset) + limit)
        .map((o) => toListOffer(leanOfferDoc(o)));
    },
    // Nothing to fill: the file backend reads status off the doc every time.
    async backfillOfferStatusColumns() { return 0; },
    async listOffersSince(locationId, sinceIso) {
      ensure();
      return Object.values(data.offers)
        .filter((o) => o.locationId === locationId && (o.createdAt || "") >= sinceIso)
        .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""))
        .map((o) => ({
          id: o.id,
          createdAt: o.createdAt,
          cashAmount: o.cashAmount ?? null,
          status: o.status || null,
          sends: o.sends || [],
        }));
    },
    async getOffer(id) {
      ensure();
      return data.offers[id] || null;
    },
    async replaceReviewDraft(original,doc) {
      ensure();
      if(original.status!=="draft" || JSON.stringify(data.offers[original.id])!==JSON.stringify(original))return false;
      data.offers[original.id]=doc;
      persist();
      return true;
    },
    async updateOffer(id, doc) {
      ensure();
      if (!data.offers[id]) return false;
      data.offers[id] = doc;
      persist();
      return true;
    },
    async deleteOffer(id) {
      ensure();
      if (!data.offers[id]) return false;
      delete data.offers[id];
      for (const kind of ["pdf", "image", "scopepdf", "compspdf", "contractpdf", "assignmentpdf", "netsheetpdf"]) {
        fs.rmSync(path.join(DATA_DIR, "docs", `${id}.${kind}`), { force: true });
        fs.rmSync(path.join(DATA_DIR, "docs", `${id}.${kind}.meta`), { force: true });
      }
      for (const p of Object.values(data.offerPhotos)) if (p.offerId === id) delete data.offerPhotos[p.id];
      fs.rmSync(path.join(DATA_DIR, "photos", id), { recursive: true, force: true });
      for (const v of Object.values(data.offerVideos)) if (v.offerId === id) delete data.offerVideos[v.id];
      fs.rmSync(path.join(DATA_DIR, "video-posters", id), { recursive: true, force: true });
      for (const d of Object.values(data.dealDocs)) if (d.offerId === id) delete data.dealDocs[d.id];
      fs.rmSync(path.join(DATA_DIR, "deal-docs", id), { recursive: true, force: true });
      persist();
      return true;
    },

    // Documents live as files under DATA_DIR/docs (dev only).
    async saveOfferDoc(offerId, kind, bytes, contentType) {
      ensure();
      const dir = path.join(DATA_DIR, "docs");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${offerId}.${kind}`), bytes);
      fs.writeFileSync(path.join(dir, `${offerId}.${kind}.meta`), contentType);
      return true;
    },
    async getOfferDoc(offerId, kind) {
      ensure();
      try {
        const dir = path.join(DATA_DIR, "docs");
        return {
          bytes: fs.readFileSync(path.join(dir, `${offerId}.${kind}`)),
          contentType: fs.readFileSync(path.join(dir, `${offerId}.${kind}.meta`), "utf8"),
        };
      } catch {
        return null;
      }
    },

    /* ---- deal attachments ---- */
    // Same split as the photos: metadata in store.json, bytes on disk under
    // DATA_DIR/deal-docs/<offerId>/ (dev only — production runs Postgres).
    async listDealDocs(offerId) {
      ensure();
      return Object.values(data.dealDocs)
        .filter((d) => d.offerId === offerId)
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id));
    },
    async saveDealDoc(offerId, locationId, { kind, name, contentType, bytes }) {
      ensure();
      const id = crypto.randomUUID();
      const dir = path.join(DATA_DIR, "deal-docs", offerId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, id), bytes);
      const row = {
        id, offerId, locationId, kind, name, contentType,
        size: bytes.length,
        createdAt: new Date().toISOString(),
      };
      data.dealDocs[id] = row;
      persist();
      return row;
    },
    async readDealDocBytes(docId) {
      ensure();
      const row = data.dealDocs[docId];
      if (!row) return null;
      try {
        return {
          name: row.name,
          contentType: row.contentType,
          bytes: fs.readFileSync(path.join(DATA_DIR, "deal-docs", row.offerId, docId)),
        };
      } catch {
        return null;
      }
    },
    async deleteDealDoc(offerId, docId) {
      ensure();
      const row = data.dealDocs[docId];
      if (!row || row.offerId !== offerId) return false;
      delete data.dealDocs[docId];
      fs.rmSync(path.join(DATA_DIR, "deal-docs", offerId, docId), { force: true });
      persist();
      return true;
    },

    /* ---- property photos ---- */
    // Metadata lives in store.json; BYTES DO NOT. persist() rewrites the whole
    // JSON file on every write, so a single photo in there would re-serialize
    // megabytes on every subsequent dataroom event.
    async listOfferPhotos(offerId) {
      ensure();
      return Object.values(data.offerPhotos)
        .filter((p) => p.offerId === offerId)
        .sort((a, b) =>
          a.sort - b.sort ||
          String(a.createdAt).localeCompare(String(b.createdAt)) ||
          a.id.localeCompare(b.id));
    },
    async saveOfferPhoto(offerId, locationId, { variants, width, height, caption = null, source = "upload" }) {
      ensure();
      const id = crypto.randomUUID();
      const dir = path.join(DATA_DIR, "photos", offerId);
      fs.mkdirSync(dir, { recursive: true });
      for (const [variant, v] of Object.entries(variants)) {
        fs.writeFileSync(path.join(dir, `${id}.${variant}`), v.bytes);
        fs.writeFileSync(path.join(dir, `${id}.${variant}.meta`), v.contentType);
      }
      const maxSort = Object.values(data.offerPhotos)
        .filter((p) => p.offerId === offerId)
        .reduce((m, p) => Math.max(m, p.sort), -1);
      const row = {
        id, offerId, locationId, source, caption,
        sort: maxSort + 1,
        width: width || null, height: height || null,
        createdAt: new Date().toISOString(),
      };
      data.offerPhotos[id] = row;
      persist();
      return row;
    },
    async readPhotoBytes(photoId, variant) {
      ensure();
      const row = data.offerPhotos[photoId];
      if (!row) return null;
      try {
        const dir = path.join(DATA_DIR, "photos", row.offerId);
        return {
          bytes: fs.readFileSync(path.join(dir, `${photoId}.${variant}`)),
          contentType: fs.readFileSync(path.join(dir, `${photoId}.${variant}.meta`), "utf8"),
        };
      } catch {
        return null;
      }
    },
    async reorderOfferPhotos(offerId, ids) {
      ensure();
      ids.forEach((id, i) => {
        const row = data.offerPhotos[id];
        if (row && row.offerId === offerId) row.sort = i;
      });
      persist();
      return true;
    },
    async deleteOfferPhoto(offerId, photoId) {
      ensure();
      const row = data.offerPhotos[photoId];
      if (!row || row.offerId !== offerId) return false;
      delete data.offerPhotos[photoId];
      const dir = path.join(DATA_DIR, "photos", offerId);
      for (const variant of ["full", "thumb"]) {
        fs.rmSync(path.join(dir, `${photoId}.${variant}`), { force: true });
        fs.rmSync(path.join(dir, `${photoId}.${variant}.meta`), { force: true });
      }
      persist();
      return true;
    },

    /* ---- property videos ---- */
    // Rows in store.json; bytes under DATA_DIR/videos via the r2.js local
    // fallback (video.js); posters as files like photo variants.
    async listOfferVideos(offerId) {
      ensure();
      return Object.values(data.offerVideos)
        .filter((v) => v.offerId === offerId)
        .sort((a, b) =>
          a.sort - b.sort ||
          String(a.createdAt).localeCompare(String(b.createdAt)) ||
          a.id.localeCompare(b.id));
    },
    async getOfferVideo(offerId, videoId) {
      ensure();
      const row = data.offerVideos[videoId];
      return row && row.offerId === offerId ? row : null;
    },
    async createOfferVideo(offerId, locationId, { id, name, contentType, sizeBytes, storageKey, uploadId }) {
      ensure();
      const maxSort = Object.values(data.offerVideos)
        .filter((v) => v.offerId === offerId)
        .reduce((m, v) => Math.max(m, v.sort), -1);
      const row = {
        id, offerId, locationId, status: "uploading", name: name || null, contentType,
        sizeBytes: sizeBytes || null, storageKey, uploadId: uploadId || null, caption: null,
        sort: maxSort + 1, width: null, height: null, durationS: null,
        createdAt: new Date().toISOString(),
      };
      data.offerVideos[id] = row;
      persist();
      return row;
    },
    async finishOfferVideo(offerId, videoId, { sizeBytes, width, height, durationS, posters = {} }) {
      ensure();
      const row = data.offerVideos[videoId];
      if (!row || row.offerId !== offerId) return null;
      const dir = path.join(DATA_DIR, "video-posters", offerId);
      fs.mkdirSync(dir, { recursive: true });
      for (const [variant, v] of Object.entries(posters)) {
        fs.writeFileSync(path.join(dir, `${videoId}.${variant}`), v.bytes);
        fs.writeFileSync(path.join(dir, `${videoId}.${variant}.meta`), v.contentType);
      }
      Object.assign(row, {
        status: "ready", sizeBytes: sizeBytes || null, width: width || null, height: height || null,
        durationS: durationS || null, uploadId: null,
      });
      persist();
      return row;
    },
    async readVideoPoster(videoId, variant) {
      ensure();
      const row = data.offerVideos[videoId];
      if (!row) return null;
      try {
        const dir = path.join(DATA_DIR, "video-posters", row.offerId);
        return {
          bytes: fs.readFileSync(path.join(dir, `${videoId}.${variant}`)),
          contentType: fs.readFileSync(path.join(dir, `${videoId}.${variant}.meta`), "utf8"),
        };
      } catch {
        return null;
      }
    },
    async deleteOfferVideo(offerId, videoId) {
      ensure();
      const row = data.offerVideos[videoId];
      if (!row || row.offerId !== offerId) return null;
      delete data.offerVideos[videoId];
      const dir = path.join(DATA_DIR, "video-posters", offerId);
      for (const variant of ["full", "thumb"]) {
        fs.rmSync(path.join(dir, `${videoId}.${variant}`), { force: true });
        fs.rmSync(path.join(dir, `${videoId}.${variant}.meta`), { force: true });
      }
      persist();
      return row;
    },

    async createReplyDraft(doc) {
      ensure();
      const id = doc.id || uuid();
      const ts = nowIso();
      const full = { ...doc, id, createdAt: ts, updatedAt: doc.updatedAt || ts };
      data.replyDrafts[id] = full;
      persist();
      return full;
    },
    async listReplyDrafts(locationId, { messageLane = null, status = null, contactId = null, since = null, dueBy = null, intent = null, party = null, answersOnly = false, offset = null, limit = 100 } = {}) {
      ensure();
      return Object.values(data.replyDrafts)
        .filter((d) => d.locationId === locationId && inMessageLane(d,messageLane))
        .filter((d) => !status || (Array.isArray(status) ? status.includes(d.status) : d.status === status))
        .filter((d) => !contactId || d.contactId === contactId)
        .filter((d) => !since || (d.createdAt || "") >= since)
        .filter((d) => !dueBy || (d.sendAt && String(d.sendAt) <= dueBy))
        .filter((d) => !intent || d.intent === intent)
        .filter((d) => !party || d.party === party)
        .filter((d) => !answersOnly || !(d.outbound && typeof d.outbound === "object" && !Array.isArray(d.outbound)))
        .sort((a,b) => (dueBy ? String(a.sendAt).localeCompare(String(b.sendAt)) : (b.createdAt || "").localeCompare(a.createdAt || ""))
          || (offset == null ? 0 : String(a.id).localeCompare(String(b.id))))
        .slice(offset ?? 0, (offset ?? 0) + limit);
    },
    async listReviewedDrafts(locationId, { since = null, limit = 300 } = {}) {
      ensure();
      return Object.values(data.replyDrafts)
        .filter((d) => d.locationId === locationId && ["sent", "dismissed"].includes(d.status) && (!since || (d.createdAt || "") >= since))
        .filter((d) => d.edited === true || (d.feedback && typeof d.feedback === "object" && !Array.isArray(d.feedback)))
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || "")).slice(0, limit);
    },
    async archiveOwnerDrafts(locationId, ids) {
      ensure();
      let changed=0;
      const at=nowIso();
      for (const id of ids) {
        const d=data.replyDrafts[id];
        if (d?.locationId!==locationId || d.status!=="draft" || d.inbound || d.sentAt || d.sendingAt ||
          !ownerKinds.includes(d.outbound?.kind)) continue;
        Object.assign(d,{status:"dismissed",dismissedBy:"luxury_reset",sendAt:null,dismissedAt:at,updatedAt:at});
        changed++;
      }
      if(changed) persist();
      return changed;
    },
    async countReplyDrafts(locationId, { messageLane = null, status = null, contactId = null, party = null, exceptParty = null, answersOnly = false } = {}) {
      ensure();
      return Object.values(data.replyDrafts)
        .filter((d) => d.locationId === locationId && inMessageLane(d,messageLane))
        .filter((d) => !status || (Array.isArray(status) ? !status.length || status.includes(d.status) : d.status === status))
        .filter((d) => !contactId || d.contactId === contactId)
        .filter((d) => (!party || d.party === party) && (!exceptParty || (d.party || "") !== exceptParty))
        .filter((d) => !answersOnly || !(d.outbound && typeof d.outbound === "object" && !Array.isArray(d.outbound)))
        .length;
    },
    async heldDraftGroups(locationId, { messageLane = null, staleBefore = null } = {}) {
      ensure();
      const groups = new Map();
      for (const d of Object.values(data.replyDrafts)) {
        if (d.locationId !== locationId || d.status !== "draft" || !inMessageLane(d,messageLane)) continue;
        const machine = Boolean(d.outbound && typeof d.outbound === "object" && !Array.isArray(d.outbound));
        const row = { kind: machine ? d.outbound.kind || null : null, machine,
          humanReason: machine ? String(d.humanReason || "").slice(0, 160) : "", autoReason: machine ? String(d.autoSend?.reason || "").slice(0, 160) : "" };
        const k = JSON.stringify(row);
        const g = groups.get(k) || { ...row, n: 0, stale: 0 };
        g.n++;
        const held = d.heldAt || d.createdAt || "";
        if (staleBefore && held && held < staleBefore) g.stale++;
        groups.set(k, g);
      }
      return [...groups.values()].sort((a, b) => b.n - a.n).slice(0, 1000);
    },
    async listReplyDraftLedger(locationId, { status = null, since = null, limit = 20000 } = {}) {
      ensure();
      return Object.values(data.replyDrafts)
        .filter((d) => d.locationId === locationId)
        .filter((d) => !status || (Array.isArray(status) ? status.includes(d.status) : d.status === status))
        .filter((d) => !since || (d.createdAt || "") >= since)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit)
        .map(draftLedgerRow);
    },
    async listReplyDraftActivity(locationId, { since = null, limit = 4000 } = {}) {
      ensure();
      return Object.values(data.replyDrafts)
        .filter((d) => d.locationId === locationId)
        .filter((d) => !since || (d.createdAt || "") >= since)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, Math.max(1, Math.round(Number(limit) || 0)))
        .map(draftActivityRow);
    },
    async listSentDraftsBetween(locationId, fromIso, toIso, { limit = 100 } = {}) {
      ensure();
      return Object.values(data.replyDrafts)
        .filter((d) => sentDraftInWindow(d, { locationId, fromIso, toIso }))
        .sort((a, b) => String(a.sentAt).localeCompare(String(b.sentAt)))
        .slice(0, Math.max(1, Math.round(Number(limit) || 0)));
    },
    async listLaneSends(locationId, kind, { sinceIso, untilIso = null, order = "desc", limit = 50 } = {}) {
      ensure();
      const asc = order === "asc";
      return Object.values(data.replyDrafts)
        .filter((d) => laneSendInWindow(d, { locationId, kind, sinceIso, untilIso }))
        .sort((a, b) => (asc ? 1 : -1) * String(a.sentAt).localeCompare(String(b.sentAt)))
        .slice(0, Math.max(1, Math.round(Number(limit) || 0)))
        .map(laneSendRow);
    },
    // The same check-and-merge as Postgres, with no await between them.
    async setLaneRead(id, verdict) {
      ensure();
      const cur = data.replyDrafts[id];
      if (!cur || cur.status !== "sent" || cur.delivery != null || cur.laneRead != null) return false;
      data.replyDrafts[id] = { ...cur, laneRead: verdict };
      persist();
      return true;
    },
    // The same check-and-write as Postgres, with no await between them.
    async updateReplyDraftIf(id, from, doc) {
      ensure();
      const cur = data.replyDrafts[id];
      if (!cur || cur.status !== from) return false;
      data.replyDrafts[id] = doc;
      persist();
      return true;
    },
    async getReplyDraft(id) {
      ensure();
      return data.replyDrafts[id] || null;
    },
    async updateReplyDraft(id, doc) {
      ensure();
      if (!data.replyDrafts[id]) return false;
      data.replyDrafts[id] = doc;
      persist();
      return true;
    },
    // The same claim as Postgres: the check and the write happen with no
    // await between them, so a second caller sees "sending" and gets null.
    async claimReplyDraft(id, from = "scheduled", { at = nowIso(), dueBy = null } = {}) {
      ensure();
      const d = data.replyDrafts[id];
      if (!d || d.status !== from) return null;
      if (dueBy && !(String(d.sendAt || "") <= String(dueBy))) return null;
      const next = { ...d, status: "sending", sendingAt: at, updatedAt: at };
      data.replyDrafts[id] = next;
      persist();
      return next;
    },
    async pruneReplyDrafts(locationId, beforeIso) {
      ensure();
      let n = 0;
      for (const [id, d] of Object.entries(data.replyDrafts)) {
        if (d.locationId === locationId && (d.createdAt || "") < beforeIso && ["sent", "dismissed", "superseded", "handled"].includes(d.status)) {
          delete data.replyDrafts[id];
          n++;
        }
      }
      if (n) persist();
      return n;
    },

    async getOfferSettings(locationId) {
      ensure();
      return data.offerSettings[locationId] || null;
    },
    async saveOfferSettings(locationId, doc) {
      ensure();
      data.offerSettings[locationId] = doc;
      persist();
      return doc;
    },

    /* ---- agent outreach batches ---- */
    async createOutreachBatch(locationId, { name, autoNamed = true } = {}) {
      ensure();
      const id = uuid();
      const ts = nowIso();
      data.outreachBatches[id] = { id, locationId, name, autoNamed, createdAt: ts, updatedAt: ts };
      persist();
      return { id, name, autoNamed, createdAt: ts };
    },
    async listOutreachBatches(locationId) {
      ensure();
      const agents = Object.values(data.outreachAgents);
      return Object.values(data.outreachBatches)
        .filter((b) => b.locationId === locationId)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .map((b) => {
          const mine = agents.filter((a) => a.locationId === locationId && a.batchId === b.id);
          return {
            id: b.id, name: b.name, autoNamed: b.autoNamed, createdAt: b.createdAt,
            agentCount: mine.length,
            importedCount: mine.filter((a) => a.status === "imported").length,
          };
        });
    },
    async getOutreachBatch(locationId, batchId) {
      ensure();
      const b = data.outreachBatches[batchId];
      return b && b.locationId === locationId
        ? { id: b.id, name: b.name, autoNamed: b.autoNamed, createdAt: b.createdAt }
        : null;
    },
    async renameOutreachBatch(locationId, batchId, name, { autoNamed = false } = {}) {
      ensure();
      const b = data.outreachBatches[batchId];
      if (!b || b.locationId !== locationId) return false;
      b.name = name;
      b.autoNamed = autoNamed;
      b.updatedAt = nowIso();
      persist();
      return true;
    },
    async deleteOutreachBatch(locationId, batchId) {
      ensure();
      let removedAgents = 0;
      for (const bucket of ["outreachListings", "outreachAgents"]) {
        for (const [k, row] of Object.entries(data[bucket])) {
          if (row.locationId === locationId && row.batchId === batchId) {
            delete data[bucket][k];
            if (bucket === "outreachAgents") removedAgents++;
          }
        }
      }
      delete data.outreachBatches[batchId];
      persist();
      return { removedAgents };
    },

    /* ---- agent outreach (rows keyed "<locationId>|<batchId>|<key>") ---- */
    async upsertOutreachAgents(locationId, batchId, agents) {
      ensure();
      for (const a of agents) {
        const k = `${locationId}|${batchId}|${a.agentKey}`;
        const prev = data.outreachAgents[k];
        data.outreachAgents[k] = prev
          ? { ...prev, doc: a.doc, lastSeen: nowIso() }
          : {
              agentKey: a.agentKey,
              locationId,
              batchId,
              status: "new",
              contactId: null,
              importedAt: null,
              firstSeen: nowIso(),
              lastSeen: nowIso(),
              doc: a.doc,
            };
      }
      persist();
    },
    async listOutreachAgents(locationId, { batchId, status = null, limit = 1000 } = {}) {
      ensure();
      return Object.values(data.outreachAgents)
        .filter((a) => a.locationId === locationId && a.batchId === batchId && (!status || a.status === status))
        .sort((a, b) => (b.lastSeen || "").localeCompare(a.lastSeen || ""))
        .slice(0, limit);
    },
    async listOutreachPickable(locationId, { batchId, limit = 1000 } = {}) {
      ensure();
      const all = Object.values(data.outreachAgents).filter((a) => a.locationId === locationId);
      const elsewhere = new Set(all
        .filter((o) => o.batchId !== batchId && (o.status !== "new" || o.contactId || o.doc?.ghl?.contactId))
        .map((o) => o.agentKey));
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      return all
        .filter((a) => a.batchId === batchId && a.status === "new" && !a.contactId && !a.doc?.ghl?.contactId
          && String(a.doc?.phone || "") !== "" && !elsewhere.has(a.agentKey))
        .sort((a, b) => num(b.doc?.distressedCount) - num(a.doc?.distressedCount)
          || num(b.doc?.hook?.score) - num(a.doc?.hook?.score)
          || (b.lastSeen || "").localeCompare(a.lastSeen || ""))
        .slice(0, limit);
    },
    async findOutreachPhones(locationId, { agentKeys = [], nameOffices = [] } = {}) {
      ensure();
      const keys = new Set(agentKeys);
      const names = new Set(nameOffices);
      const nameOffice = (d) => `${String(d?.name || "").trim().toLowerCase()}|${String(d?.brokerage || "").trim().toLowerCase()}`;
      return Object.values(data.outreachAgents)
        .filter((a) => a.locationId === locationId && a.doc?.phone && !a.doc?.phoneFrom
          && (keys.has(a.agentKey) || names.has(nameOffice(a.doc))))
        .map((a) => ({ agentKey: a.agentKey, phone: a.doc.phone, nameOffice: nameOffice(a.doc) }));
    },
    async listOutreachHooks(locationId, { contactId = null } = {}) {
      ensure();
      return Object.values(data.outreachAgents)
        .filter((a) => a.locationId === locationId && a.contactId && a.doc?.hook?.address && (!contactId || a.contactId === contactId))
        .map((a) => ({ contactId: a.contactId, address: a.doc.hook.address, importedAt: a.importedAt || null }))
        .sort((a, b) => String(a.importedAt || "~").localeCompare(String(b.importedAt || "~")));
    },
    async listNeverTextedOutreach(locationId, { seenSince, limit = 500 } = {}) {
      ensure();
      return Object.values(data.outreachAgents)
        .filter((a) => a.locationId === locationId && a.status === "imported" && a.contactId
          && String(a.lastSeen || "") >= String(seenSince || "") && !a.doc?.ghl?.lastMessageAt)
        .sort((a, b) => (b.lastSeen || "").localeCompare(a.lastSeen || ""))
        .slice(0, limit);
    },
    async getOutreachAgent(locationId, batchId, agentKey) {
      ensure();
      return data.outreachAgents[`${locationId}|${batchId}|${agentKey}`] || null;
    },
    async setOutreachAgentStatus(locationId, batchId, agentKey, { status, contactId, importedAt } = {}) {
      ensure();
      const row = data.outreachAgents[`${locationId}|${batchId}|${agentKey}`];
      if (!row) return false;
      if (status) row.status = status;
      if (contactId) row.contactId = contactId;
      if (importedAt) row.importedAt = importedAt;
      persist();
      return true;
    },
    async upsertOutreachListings(locationId, batchId, listings) {
      ensure();
      for (const l of listings) {
        const k = `${locationId}|${batchId}|${l.listingKey}`;
        const prev = data.outreachListings[k];
        data.outreachListings[k] = {
          listingKey: l.listingKey,
          locationId,
          batchId,
          agentKey: l.agentKey,
          firstSeen: prev?.firstSeen || nowIso(),
          lastSeen: nowIso(),
          doc: l.doc,
        };
      }
      persist();
    },
    async listOutreachListings(locationId, { batchId, agentKey } = {}) {
      ensure();
      return Object.values(data.outreachListings).filter(
        (l) => l.locationId === locationId && l.batchId === batchId && l.agentKey === agentKey
      );
    },
    async listContactListingAddresses(locationId, contactId, { limit = 200 } = {}) {
      ensure();
      if (!contactId) return [];
      const rows = [];
      for (const l of Object.values(data.outreachListings)) {
        if (l.locationId !== locationId || !l.doc?.address) continue;
        const a = data.outreachAgents[`${locationId}|${l.batchId}|${l.agentKey}`];
        if ((a?.contactId || a?.doc?.ghl?.contactId || null) !== contactId) continue;
        rows.push(l);
      }
      rows.sort((x, y) => String(y.lastSeen).localeCompare(String(x.lastSeen)));
      return [...new Set(rows.map((l) => String(l.doc.address)))].slice(0, limit);
    },
    async listFreshAgentListings(locationId, { since, seenSince, limit = 20000 } = {}) {
      ensure();
      const out = [];
      for (const l of Object.values(data.outreachListings)) {
        if (l.locationId !== locationId || String(l.firstSeen) < String(since) || String(l.lastSeen) < String(seenSince)) continue;
        const a = data.outreachAgents[`${locationId}|${l.batchId}|${l.agentKey}`];
        const contactId = a?.contactId || a?.doc?.ghl?.contactId || null;
        if (!contactId) continue;
        out.push({ listingKey: l.listingKey, agentKey: l.agentKey, batchId: l.batchId, firstSeen: l.firstSeen, lastSeen: l.lastSeen,
          doc: l.doc, contactId, distressRule: a?.doc?.distressRule || null });
      }
      return out.sort((x, y) => String(y.firstSeen).localeCompare(String(x.firstSeen))).slice(0, limit);
    },
    async listAllOutreachListings(locationId, { batchId } = {}) {
      ensure();
      return Object.values(data.outreachListings).filter(
        (l) => l.locationId === locationId && l.batchId === batchId
      );
    },
    async clearOutreachAgents(locationId, batchId) {
      ensure();
      let removed = 0;
      for (const [k, a] of Object.entries(data.outreachAgents)) {
        if (a.locationId !== locationId || a.batchId !== batchId || a.status === "imported") continue;
        for (const [lk, l] of Object.entries(data.outreachListings)) {
          if (l.locationId === locationId && l.batchId === batchId && l.agentKey === a.agentKey)
            delete data.outreachListings[lk];
        }
        delete data.outreachAgents[k];
        removed++;
      }
      persist();
      return removed;
    },
    async listOutreachActivity(locationId, sinceIso) {
      ensure();
      return Object.values(data.outreachAgents)
        .filter((a) => a.locationId === locationId &&
          ((a.firstSeen || "") >= sinceIso || (a.importedAt || "") >= sinceIso))
        .map((a) => ({ firstSeen: a.firstSeen, importedAt: a.importedAt, status: a.status }));
    },
    async recordOutreachPull(locationId, doc) {
      ensure();
      data.outreachPulls.push({ locationId, doc, createdAt: nowIso() });
      // Enough to cover a paid plan's month of pulls, so the meter adds them all.
      if (data.outreachPulls.length > 5000) data.outreachPulls = data.outreachPulls.slice(-5000);
      persist();
    },
    async listOutreachPulls(locationId, { limit = 50 } = {}) {
      ensure();
      return data.outreachPulls
        .filter((p) => p.locationId === locationId)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit);
    },
    async sumOutreachRequests(locationId, sinceIso) {
      ensure();
      return data.outreachPulls
        .filter((p) => p.locationId === locationId && (p.createdAt || "") >= sinceIso)
        .reduce((s, p) => s + (Number(p.doc?.requestsUsed) || 0), 0);
    },

    /* ---- dispositions (investor book) ---- */
    async upsertInvestors(locationId, rows) {
      ensure();
      let created = 0;
      let updated = 0;
      for (const r of rows) {
        const k = `${locationId}|${r.contactId}`;
        const prev = data.investors[k];
        data.investors[k] = {
          // Lifecycle survives the sync; everything else is replaced.
          status: prev?.status || "active",
          lastBlastAt: prev?.lastBlastAt || null,
          createdAt: prev?.createdAt || nowIso(),
          locationId,
          contactId: r.contactId,
          name: r.name || null,
          doc: r.doc,
          buyboxText: r.buyboxText || null,
          syncedAt: nowIso(),
        };
        if (prev) updated++;
        else created++;
      }
      persist();
      return { created, updated };
    },
    async listInvestors(locationId, { status = null, limit = 50000 } = {}) {
      ensure();
      return Object.values(data.investors)
        .filter((i) => i.locationId === locationId && (!status || i.status === status))
        .sort((a, b) => String(a.name || "￿").localeCompare(String(b.name || "￿")))
        .slice(0, limit);
    },
    async contactNamesByIds(locationId, ids = []) {
      ensure();
      const want = nameIds(ids);
      const rows = [];
      for (const id of want) { const i = data.investors[`${locationId}|${id}`]; if (i?.name) rows.push({ contactId: id, name: i.name }); }
      for (const id of want) { const p = data.contactProfiles[`${locationId}|${id}`]; if (p?.name) rows.push({ contactId: id, name: p.name }); }
      return firstNames(rows);
    },
    async getInvestor(locationId, contactId) {
      ensure();
      return data.investors[`${locationId}|${contactId}`] || null;
    },
    async setInvestorStatus(locationId, contactId, { status, lastBlastAt } = {}) {
      ensure();
      const row = data.investors[`${locationId}|${contactId}`];
      if (!row) return false;
      if (status) row.status = status;
      if (lastBlastAt) row.lastBlastAt = lastBlastAt;
      persist();
      return true;
    },
    async updateInvestorDoc(locationId, contactId, doc, buyboxText, { synced = true } = {}) {
      ensure();
      const row = data.investors[`${locationId}|${contactId}`];
      if (!row) return false;
      row.doc = doc;
      row.buyboxText = buyboxText || null;
      if (synced) row.syncedAt = nowIso();
      persist();
      return true;
    },
    async deleteMissingInvestors(locationId, keepContactIds) {
      ensure();
      const keep = new Set(keepContactIds || []);
      let removed = 0;
      for (const [k, i] of Object.entries(data.investors)) {
        if (i.locationId !== locationId || keep.has(i.contactId)) continue;
        delete data.investors[k];
        removed++;
      }
      if (removed) persist();
      return removed;
    },

    /* ---- thread reads ---- */
    async upsertThreadRead(locationId, contactId, doc) {
      ensure();
      data.threadReads[`${locationId}|${contactId}`] = { locationId, contactId, doc, readAt: doc?.readAt || nowIso(), throughAt: doc?.through || null };
      persist();
      return true;
    },
    async getThreadRead(locationId, contactId) {
      ensure();
      const r = data.threadReads[`${locationId}|${contactId}`];
      return r ? { contactId: r.contactId, doc: r.doc, readAt: r.readAt, throughAt: r.throughAt } : null;
    },
    async listThreadReads(locationId) {
      ensure();
      return Object.values(data.threadReads).filter((r) => r.locationId === locationId)
        .map((r) => ({ contactId: r.contactId, doc: r.doc, readAt: r.readAt, throughAt: r.throughAt }));
    },

    /* ---- house pricing ---- */
    async upsertHousePricing(locationId, houseKey, doc) {
      ensure();
      const k = `${locationId}|${houseKey}`;
      const prev = data.housePricing[k];
      data.housePricing[k] = { locationId, houseKey, doc, pricedAt: doc?.v2?.at || prev?.pricedAt || nowIso(), updatedAt: nowIso() };
      persist();
      return true;
    },
    async getHousePricing(locationId, houseKey) {
      ensure();
      const r = data.housePricing[`${locationId}|${houseKey}`];
      return r ? { houseKey: r.houseKey, doc: r.doc, pricedAt: r.pricedAt, updatedAt: r.updatedAt } : null;
    },
    async listHousePricing(locationId, { since = null, limit = 2000 } = {}) {
      ensure();
      const from = since ? Date.parse(since) : -Infinity;
      return Object.values(data.housePricing)
        .filter((r) => r.locationId === locationId && Date.parse(r.updatedAt) >= from)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .slice(0, Math.max(1, Math.min(5000, Number(limit) || 2000)))
        .map((r) => ({ houseKey: r.houseKey, doc: r.doc, pricedAt: r.pricedAt, updatedAt: r.updatedAt }));
    },

    /* ---- investor reads ---- */
    async upsertInvestorRead(locationId, contactId, doc) {
      ensure();
      data.investorReads[`${locationId}|${contactId}`] = {
        locationId, contactId, doc,
        readAt: doc?.readAt || nowIso(),
        throughAt: doc?.through || null,
      };
      persist();
      return true;
    },
    async getInvestorRead(locationId, contactId) {
      ensure();
      const r = data.investorReads[`${locationId}|${contactId}`];
      return r ? { contactId: r.contactId, doc: r.doc, readAt: r.readAt, throughAt: r.throughAt } : null;
    },
    async listInvestorReads(locationId) {
      ensure();
      return Object.values(data.investorReads)
        .filter((r) => r.locationId === locationId)
        .map((r) => ({ contactId: r.contactId, doc: r.doc, readAt: r.readAt, throughAt: r.throughAt }));
    },

    /* ---- gatekeepers ---- */
    async upsertGatekeepers(locationId, rows) {
      ensure();
      let created = 0;
      let updated = 0;
      for (const r of rows) {
        const k = `${locationId}|${r.gkKey}`;
        const prev = data.gatekeepers[k];
        data.gatekeepers[k] = {
          // Lifecycle survives the re-read; everything else is replaced.
          status: prev?.status || "new",
          contactId: prev?.contactId || null,
          importedAt: prev?.importedAt || null,
          firstSeen: prev?.firstSeen || nowIso(),
          lastSeen: nowIso(),
          locationId, gkKey: r.gkKey, kind: r.kind, doc: r.doc,
        };
        if (prev) updated++;
        else created++;
      }
      persist();
      return { created, updated };
    },
    async listGatekeepers(locationId, { kind = null, status = null, limit = 5000 } = {}) {
      ensure();
      return Object.values(data.gatekeepers)
        .filter((g) => g.locationId === locationId && (!kind || g.kind === kind) && (!status || g.status === status))
        .sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)))
        .slice(0, limit);
    },
    async getGatekeeper(locationId, gkKey) {
      ensure();
      return data.gatekeepers[`${locationId}|${gkKey}`] || null;
    },
    async setGatekeeperStatus(locationId, gkKey, { status, contactId, importedAt } = {}) {
      ensure();
      const row = data.gatekeepers[`${locationId}|${gkKey}`];
      if (!row) return false;
      if (status) row.status = status;
      if (contactId) row.contactId = contactId;
      if (importedAt) row.importedAt = importedAt;
      persist();
      return true;
    },
    async upsertGatekeeperHooks(locationId, rows) {
      ensure();
      let created = 0;
      let updated = 0;
      for (const r of rows) {
        const k = `${locationId}|${r.hookKey}`;
        const prev = data.gatekeeperHooks[k];
        data.gatekeeperHooks[k] = {
          firstSeen: prev?.firstSeen || nowIso(),
          lastSeen: nowIso(),
          locationId, hookKey: r.hookKey, gkKey: r.gkKey, kind: r.kind, doc: r.doc,
        };
        if (prev) updated++;
        else created++;
      }
      persist();
      return { created, updated };
    },
    async listGatekeeperHooks(locationId, { gkKey = null, limit = 20000 } = {}) {
      ensure();
      return Object.values(data.gatekeeperHooks)
        .filter((h) => h.locationId === locationId && (!gkKey || h.gkKey === gkKey))
        .sort((a, b) => String(b.firstSeen).localeCompare(String(a.firstSeen)))
        .slice(0, limit);
    },

    /* ---- visual comps ---- */
    async createVisualJob({ locationId, address, addressKey, contactId = null, offerId = null, doc = {} }) {
      ensure();
      const live = Object.values(data.visualJobs).find((j) => j.locationId === locationId && j.addressKey === addressKey && VISUAL_LIVE.includes(j.status));
      if (live) return { job: structuredClone(live), created: false };
      const at = nowIso();
      const job = { id: uuid(), locationId, address, addressKey, contactId, offerId, status: "queued", doc: structuredClone(doc), claimedAt: null, createdAt: at, updatedAt: at };
      data.visualJobs[job.id] = job;
      persist();
      return { job: structuredClone(job), created: true };
    },
    async getVisualJob(id) {
      ensure();
      return data.visualJobs[id] ? structuredClone(data.visualJobs[id]) : null;
    },
    async listVisualJobs(locationId, { since = null, addressKey = null, active = false } = {}) {
      ensure();
      return Object.values(data.visualJobs)
        .filter((j) => j.locationId === locationId && (!since || j.createdAt >= since) && (!addressKey || j.addressKey === addressKey) && (!active || VISUAL_LIVE.includes(j.status)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((j) => structuredClone(j));
    },
    async addVisualComp(id, comp, max) {
      ensure();
      const j = data.visualJobs[id];
      if (j?.status !== "running" || (j.doc.comps || []).length >= max) return null;
      j.doc.comps = [...(j.doc.comps || []), structuredClone(comp)];
      j.updatedAt = nowIso();
      persist();
      return j.doc.comps.length;
    },
    async moveVisualJob(id, from, to, patch = {}) {
      ensure();
      const j = data.visualJobs[id];
      if (!j || !from.includes(j.status)) return null;
      Object.assign(j, { status: to, doc: { ...j.doc, ...structuredClone(patch) }, updatedAt: nowIso() });
      persist();
      return structuredClone(j);
    },
    async claimVisualJobs(locationId, addressKey) {
      ensure();
      const mine = Object.values(data.visualJobs).filter((j) => j.locationId === locationId && j.addressKey === addressKey && ["done", "review"].includes(j.status) && !j.claimedAt);
      for (const j of mine) j.claimedAt = nowIso();
      if (mine.length) persist();
      return mine.map((j) => structuredClone(j));
    },

    /* ---- lot owners ---- */
    async upsertLotOwners(locationId, rows) {
      ensure();
      let created = 0;
      let updated = 0;
      for (const r of rows) {
        const k = `${locationId}|${r.ownerKey}`;
        const prev = data.lotOwners[k];
        data.lotOwners[k] = {
          status: prev?.status || "new",
          contactId: prev?.contactId || null,
          importedAt: prev?.importedAt || null,
          firstSeen: prev?.firstSeen || nowIso(),
          lastSeen: nowIso(),
          locationId, ownerKey: r.ownerKey, pocketId: r.pocketId, doc: { ...(prev?.doc || {}), ...r.doc },
        };
        if (prev) updated++;
        else created++;
      }
      persist();
      return { created, updated };
    },
    async listLotOwners(locationId, { pocketId = null, status = null, limit = 5000 } = {}) {
      ensure();
      return Object.values(data.lotOwners)
        .filter((o) => o.locationId === locationId && (!pocketId || o.pocketId === pocketId) && (!status || o.status === status))
        .sort((a, b) => String(a.firstSeen).localeCompare(String(b.firstSeen)))
        .slice(0, limit);
    },
    async listLotOwnerContactIds(locationId) {
      ensure();
      return [...new Set(Object.values(data.lotOwners).filter((o) => o.locationId === locationId && o.contactId).map((o) => o.contactId))];
    },
    async listSellerContactIds(locationId, { tagPatterns = SELLER_TAGS_DEFAULT } = {}) {
      ensure();
      const ids = new Set(Object.values(data.lotOwners).filter((o) => o.locationId === locationId && o.contactId).map((o) => o.contactId));
      for (const [k, list] of Object.entries(data.contactEvents)) {
        if (k.startsWith(`${locationId}|`) && (list || []).some((e) => SELLER_EVENT_TYPES.includes(e.type))) ids.add(k.slice(locationId.length + 1));
      }
      for (const p of Object.values(data.contactProfiles)) {
        if (p.locationId === locationId && p.contactId && (p.party === SELLER_PARTY || (Array.isArray(p.tags) && p.tags.some((t) => tagMatches(t, tagPatterns))))) ids.add(p.contactId);
      }
      return [...ids];
    },
    async getLotOwner(locationId, ownerKey) {
      ensure();
      return data.lotOwners[`${locationId}|${ownerKey}`] || null;
    },
    async setLotOwner(locationId, ownerKey, { status, contactId, importedAt, doc } = {}) {
      ensure();
      const row = data.lotOwners[`${locationId}|${ownerKey}`];
      if (!row) return false;
      if (status) row.status = status;
      if (contactId) row.contactId = contactId;
      if (importedAt) row.importedAt = importedAt;
      if (doc) row.doc = doc;
      persist();
      return true;
    },
    async upsertLotBuilders(locationId, rows) {
      ensure();
      let created = 0;
      let updated = 0;
      for (const r of rows) {
        const k = `${locationId}|${r.builderKey}`;
        const prev = data.lotBuilders[k];
        const incoming = {...r.doc};
        if(incoming.reach==="none" && prev?.doc?.reach) delete incoming.reach;
        data.lotBuilders[k] = {
          status: prev?.status || "new", contactId: prev?.contactId || null, importedAt: prev?.importedAt || null,
          firstSeen: prev?.firstSeen || nowIso(), lastSeen: nowIso(),
          locationId, builderKey: r.builderKey, pocketId: r.pocketId, doc: { ...(prev?.doc || {}), ...incoming },
        };
        if (prev) updated++;
        else created++;
      }
      persist();
      return { created, updated };
    },
    /* ---- luxury tracker ---- */
    async listLuxuryTracker(locationId, side = null) {
      ensure();
      return Object.values(data.luxuryTracker)
        .filter((r) => r.locationId === locationId && (!side || r.side === side))
        .map(({ locationId: _l, ...r }) => ({ ...r }));
    },
    async setLuxuryTracker(locationId, { side, key, stage, note = "", label = {} }) {
      ensure();
      const k = `${locationId}|${side}|${key}`;
      const prev = data.luxuryTracker[k];
      const kept = Object.fromEntries(Object.entries(label || {}).filter(([, v]) => v));
      data.luxuryTracker[k] = { locationId, side, key, stage, note, label: { ...(prev?.label || {}), ...kept }, updatedAt: nowIso() };
      persist();
      const { locationId: _l, ...row } = data.luxuryTracker[k];
      return { ...row };
    },
    async listLotBuilders(locationId, { pocketId = null, status = null, limit = 5000 } = {}) {
      ensure();
      return Object.values(data.lotBuilders)
        .filter((o) => o.locationId === locationId && (!pocketId || o.pocketId === pocketId) && (!status || o.status === status))
        .sort((a, b) => String(a.firstSeen).localeCompare(String(b.firstSeen)))
        .slice(0, limit);
    },
    async setLotBuilder(locationId, builderKey, { status, contactId, importedAt, doc } = {}) {
      ensure();
      const row = data.lotBuilders[`${locationId}|${builderKey}`];
      if (!row) return false;
      if (status) row.status = status;
      if (contactId) row.contactId = contactId;
      if (importedAt) row.importedAt = importedAt;
      if (doc) row.doc = doc;
      persist();
      return true;
    },

    /* ---- contact record ---- */
    async getContactProfile(locationId, contactId) {
      ensure();
      return data.contactProfiles[`${locationId}|${contactId}`] || null;
    },
    async upsertContactProfile(locationId, contactId, patch = {}) {
      ensure();
      const k = `${locationId}|${contactId}`;
      const prev = data.contactProfiles[k];
      const row = {
        id: prev?.id || uuid(), locationId, contactId,
        party: patch.party ?? prev?.party ?? null,
        name: patch.name ?? prev?.name ?? null,
        email: patch.email ?? prev?.email ?? null,
        phone: patch.phone ?? prev?.phone ?? null,
        tags: patch.tags !== undefined ? patch.tags : (prev?.tags || []),
        facts: patch.facts !== undefined ? patch.facts : (prev?.facts || {}),
        ghlSeenAt: patch.ghlSeenAt ?? prev?.ghlSeenAt ?? null,
        projectedAt: patch.projectedAt ?? prev?.projectedAt ?? null,
        createdAt: prev?.createdAt || nowIso(),
        updatedAt: nowIso(),
      };
      data.contactProfiles[k] = row;
      persist();
      return row;
    },
    async listContactProfiles(locationId, { party = null, limit = 20000 } = {}) {
      ensure();
      return Object.values(data.contactProfiles)
        .filter((p) => p.locationId === locationId && (!party || p.party === party))
        .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
        .slice(0, limit);
    },
    async appendContactEvents(locationId, contactId, events = []) {
      ensure();
      const k = `${locationId}|${contactId}`;
      const list = (data.contactEvents[k] = data.contactEvents[k] || []);
      const keys = new Set(list.map((e) => e.dedupeKey).filter(Boolean));
      let inserted = 0;
      let skipped = 0;
      for (const e of events) {
        if (!e?.type || !e.at || (e.dedupeKey && keys.has(e.dedupeKey))) { skipped++; continue; }
        const row = {
          id: e.id || uuid(), contactId, party: e.party || null, type: e.type, at: e.at, address: e.address || null,
          offerId: e.offerId || null, dealId: e.dealId || null, source: e.source || "operator", ref: e.ref || null,
          dedupeKey: e.dedupeKey || null, data: e.data || {}, createdAt: nowIso(),
        };
        list.push(row);
        if (row.dedupeKey) keys.add(row.dedupeKey);
        inserted++;
      }
      if (inserted) persist();
      return { inserted, skipped };
    },
    async listContactEvents(locationId, contactId, { limit = 500, since = null, types = null } = {}) {
      ensure();
      return (data.contactEvents[`${locationId}|${contactId}`] || [])
        .filter((e) => (!since || e.at >= since) && (!types?.length || types.includes(e.type)))
        .sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, limit);
    },
    async listContactEventsSince(locationId, sinceIso, { types = null, limit = 5000, notParty = null } = {}) {
      ensure();
      const newestFirst = jsonEventWindow(locationId, sinceIso, { types, notParty })
        .sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(b.id || "").localeCompare(String(a.id || "")));
      return keepNewest(newestFirst.slice(0, Math.max(1, Math.round(Number(limit) || 0)) + 1), limit);
    },
    async listContactEventsPage(locationId, sinceIso, { types = null, notParty = null, after = null, limit = 2000 } = {}) {
      ensure();
      const key = (e) => [String(e.at), String(e.id || "")];
      const rows = jsonEventWindow(locationId, sinceIso, { types, notParty })
        .sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id || "").localeCompare(String(b.id || "")))
        .filter((e) => {
          if (!after?.at) return true;
          const [at, id] = key(e);
          return at > String(after.at) || (at === String(after.at) && id > String(after.id || ""));
        })
        .slice(0, limit);
      const last = rows.at(-1);
      return { rows, next: rows.length >= limit && last ? { at: last.at, id: last.id } : null };
    },
    async lastContactActivity(locationId, { types = null, limit = 5000, inboundOnly = false } = {}) {
      ensure();
      const newest = new Map();
      for (const [k, list] of Object.entries(data.contactEvents)) {
        if (!k.startsWith(`${locationId}|`)) continue;
        for (const e of list) {
          if (!e?.contactId || (types?.length && !types.includes(e.type))) continue;
          if (inboundOnly && e.type === "text_summary" && !String(e.data?.inbound || "").trim()) continue;
          const prev = newest.get(e.contactId);
          if (!prev || String(e.at || "").localeCompare(String(prev.at || "")) > 0) newest.set(e.contactId, e);
        }
      }
      return [...newest.values()]
        .map((e) => ({ contactId: e.contactId, party: e.party || null, type: e.type, at: e.at, source: e.source || "", data: e.data || {} }))
        .slice(0, limit);
    },
    async listOfferOutcomesSince(locationId, sinceIso, { limit = 5000 } = {}) {
      ensure();
      return Object.values(data.offers)
        .filter((o) => o.locationId === locationId && (o.createdAt || "") >= sinceIso)
        .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
        .slice(0, limit)
        .map((o) => ({
          id: o.id, contactId: o.contactId || null, address: o.address || null,
          createdAt: o.createdAt, cashAmount: o.cashAmount ?? null,
          status: o.status || effectiveStatus(o), statusAt: o.statusAt || o.createdAt || null,
          statusHistory: o.statusHistory || [], counter: o.counter || null, deal: o.deal || null,
          arv: o.arv ?? null, repairs: o.repairs ?? null,
          // Whether our number really went (shared/offer-stage.js wasSent): the float and the sends.
          floatSentAt: o.floatSentAt || null, sends: o.sends || [],
        }));
    },
    async reserveDailyCredit(locationId, name, { day, cap, at }) {
      ensure();
      const key = `${locationId}|${name}`;
      const prev = data.jobCursors[key]?.doc;
      if (!Number.isSafeInteger(cap) || cap < 1 || !day || (prev && (!prev.day || prev.day > day))) return false;
      const used = prev?.day === day ? Number(prev.used) : 0;
      if (!Number.isSafeInteger(used) || used < 0 || used >= cap) return false;
      data.jobCursors[key] = { at, doc: { day, cap, used: used + 1 } };
      persist();
      return true;
    },
    async getJobCursor(locationId, name) {
      ensure();
      return data.jobCursors[`${locationId}|${name}`] || null;
    },
    async setJobCursor(locationId, name, { at = nowIso(), doc = {} } = {}) {
      ensure();
      data.jobCursors[`${locationId}|${name}`] = { at, doc };
      persist();
      return { at, doc };
    },
    async listJobCursors(locationId) {
      ensure();
      const pick = (d = {}) => ({
        failed: d.failed, tries: d.tries, lastDaily: d.lastDaily, error: d.error, run: { startedAt: d.run?.startedAt },
        last: d.last && typeof d.last === "object" ? { at: d.last.at, finishedAt: d.last.finishedAt, status: d.last.status, error: d.last.error } : null,
      });
      return Object.entries(data.jobCursors)
        .filter(([k]) => k.startsWith(`${locationId}|`))
        .map(([k, c]) => ({ name: k.slice(locationId.length + 1), at: c.at, doc: pick(c.doc) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async recordAppError(locationId, { fingerprint, area, message, context = {}, at = nowIso() }) {
      ensure();
      const k = `${locationId}|${fingerprint}`;
      const prev = data.appErrors[k];
      const back = prev && Date.parse(at) - Date.parse(prev.lastAt) >= APP_ERROR_REOPEN_DAYS * 86400000;
      data.appErrors[k] = prev
        ? { ...prev, message, context, count: prev.count + 1, lastAt: at, reopenedAt: back ? at : prev.reopenedAt ?? null }
        : { locationId, fingerprint, area, message, context, count: 1, firstAt: at, lastAt: at, reopenedAt: null };
      persist();
    },
    async listAppErrorsSince(locationId, sinceIso, { limit = 100 } = {}) {
      ensure();
      return Object.values(data.appErrors)
        .filter((e) => e.locationId === locationId && e.lastAt >= sinceIso)
        .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
        .slice(0, limit)
        .map(({ locationId: _l, ...e }) => e);
    },

    async createCoachProposal(doc) {
      ensure();
      const id = doc.id || uuid();
      const ts = nowIso();
      const full = { ...doc, id, status: doc.status || "open", createdAt: doc.createdAt || ts, updatedAt: ts };
      data.coachProposals[id] = full;
      persist();
      return full;
    },
    async listCoachProposals(locationId, { status = null, since = null, limit = 200 } = {}) {
      ensure();
      return Object.values(data.coachProposals)
        .filter((p) => p.locationId === locationId)
        .filter((p) => !status || (Array.isArray(status) ? status.includes(p.status) : p.status === status))
        .filter((p) => !since || (p.createdAt || "") >= since)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit);
    },
    async getCoachProposal(id) {
      ensure();
      return data.coachProposals[id] || null;
    },
    async updateCoachProposal(id, doc) {
      ensure();
      if (!data.coachProposals[id]) return null;
      const full = { ...doc, updatedAt: nowIso() };
      data.coachProposals[id] = full;
      persist();
      return full;
    },
    async dealSendCounts(locationId, offerIds = [], { types = DEAL_SEND_EVENT_TYPES } = {}) {
      ensure();
      const want = new Set((offerIds || []).filter(Boolean).map(String));
      if (!want.size) return {};
      const by = new Map();
      for (const [k, list] of Object.entries(data.contactEvents)) {
        if (!k.startsWith(`${locationId}|`)) continue;
        for (const e of list) {
          if (!e?.offerId || !want.has(String(e.offerId)) || !types.includes(e.type)) continue;
          const g = by.get(e.offerId) || { contacts: new Set(), lastAt: null };
          g.contacts.add(e.contactId);
          if (!g.lastAt || String(e.at) > g.lastAt) g.lastAt = String(e.at);
          by.set(e.offerId, g);
        }
      }
      return Object.fromEntries([...by].map(([id, g]) => [id, { sent: g.contacts.size, lastAt: g.lastAt }]));
    },
    async listContactEventsByOffer(locationId, offerId, { limit = 200 } = {}) {
      ensure();
      return Object.entries(data.contactEvents)
        .filter(([k]) => k.startsWith(`${locationId}|`))
        .flatMap(([, list]) => list.filter((e) => e.offerId === offerId))
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .slice(0, limit);
    },
    async contactRecordStats(locationId) {
      ensure();
      const events = Object.entries(data.contactEvents).filter(([k]) => k.startsWith(`${locationId}|`)).flatMap(([, l]) => l);
      const imported = events.filter((e) => e.source === "import");
      return {
        profiles: Object.values(data.contactProfiles).filter((p) => p.locationId === locationId).length,
        events: events.length,
        importedEvents: imported.length,
        lastImportAt: imported.map((e) => e.createdAt).sort().pop() || null,
      };
    },

  /* ---- Zillow comp inbox ---- */
    async findLocationByCaptureToken(token) {
      ensure();
      for (const [locationId, doc] of Object.entries(data.offerSettings)) {
        if (doc && doc.captureToken && doc.captureToken === token) return locationId;
      }
      return null;
    },
    async addCompCaptures(locationId, items) {
      ensure();
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      const saved = [];
      for (const item of items) {
        // Same dedupe rule as Postgres: a repeat grab of a known zpid updates
        // in place instead of stacking a duplicate.
        const existing = item.zpid
          ? Object.values(data.compCaptures).find((c) => c.locationId === locationId && c.zpid === item.zpid)
          : null;
        const id = existing?.id || uuid();
        const full = { ...item, id, locationId, createdAt: nowIso() };
        data.compCaptures[id] = full;
        saved.push(full);
      }
      for (const [id, c] of Object.entries(data.compCaptures)) {
        if (c.locationId === locationId && Date.parse(c.createdAt || "") < cutoff) delete data.compCaptures[id];
      }
      persist();
      return saved;
    },
    async listCompCaptures(locationId, { limit = 200 } = {}) {
      ensure();
      return Object.values(data.compCaptures)
        .filter((c) => c.locationId === locationId)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit);
    },
    async deleteCompCaptures(locationId, ids = null) {
      ensure();
      const drop = ids?.length ? new Set(ids) : null;
      let n = 0;
      for (const [id, c] of Object.entries(data.compCaptures)) {
        if (c.locationId !== locationId) continue;
        if (drop && !drop.has(id)) continue;
        delete data.compCaptures[id];
        n++;
      }
      persist();
      return n;
    },

    /* ---- investor datarooms ---- */
    async createDataroom(doc) {
      ensure();
      const id = doc.id || uuid();
      const ts = nowIso();
      const full = { ...doc, id, createdAt: ts, updatedAt: ts, status: doc.status || "active" };
      data.datarooms[id] = full;
      persist();
      return full;
    },
    async getDataroom(id) {
      ensure();
      return data.datarooms[id] || null;
    },
    async listDatarooms(locationId, { offerId = null, limit = 200 } = {}) {
      ensure();
      return Object.values(data.datarooms)
        .filter((d) => d.locationId === locationId && (!offerId || d.offerId === offerId))
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit);
    },
    async updateDataroom(id, doc) {
      ensure();
      if (!data.datarooms[id]) return null;
      const full = { ...doc, updatedAt: nowIso() };
      data.datarooms[id] = full;
      persist();
      return full;
    },
    async deleteDataroom(id) {
      ensure();
      if (!data.datarooms[id]) return false;
      delete data.datarooms[id];
      for (const [k, v] of Object.entries(data.dataroomInvites)) {
        if (v.dataroomId === id) delete data.dataroomInvites[k];
      }
      data.dataroomEvents = data.dataroomEvents.filter((e) => e.dataroomId !== id);
      persist();
      return true;
    },

    async createDataroomInvite(row) {
      ensure();
      const id = row.id || uuid();
      const full = {
        id,
        dataroomId: row.dataroomId,
        locationId: row.locationId,
        tokenHash: row.tokenHash,
        contactId: row.contactId || null,
        name: row.name || null,
        phone: row.phone || null,
        status: row.status || "active",
        expiresAt: row.expiresAt || null,
        firstViewedAt: null,
        lastViewedAt: null,
        viewCount: 0,
        sentAt: null,
        createdAt: nowIso(),
        doc: row.doc || {},
      };
      data.dataroomInvites[id] = full;
      persist();
      return full;
    },
    async getDataroomInvite(id) {
      ensure();
      return data.dataroomInvites[id] || null;
    },
    async getDataroomInviteByTokenHash(tokenHash) {
      ensure();
      return Object.values(data.dataroomInvites).find((i) => i.tokenHash === tokenHash) || null;
    },
    async listDataroomInvites(dataroomId) {
      ensure();
      return Object.values(data.dataroomInvites)
        .filter((i) => i.dataroomId === dataroomId)
        .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
    },
    async listDataroomInvitesByContact(locationId, contactId, { limit = 50 } = {}) {
      ensure();
      return Object.values(data.dataroomInvites)
        .filter((i) => i.locationId === locationId && i.contactId === contactId)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit);
    },
    async updateDataroomInvite(id, patch) {
      ensure();
      const row = data.dataroomInvites[id];
      if (!row) return null;
      Object.assign(row, patch);
      persist();
      return row;
    },

    async logDataroomEvent(dataroomId, inviteId, kind, detail = {}) {
      ensure();
      data.dataroomEvents.push({ id: uuid(), dataroomId, inviteId: inviteId || null, kind, detail, createdAt: nowIso() });
      if (data.dataroomEvents.length > 5000) data.dataroomEvents = data.dataroomEvents.slice(-5000);
      persist();
    },
    async listDataroomEvents(dataroomId, { limit = 200 } = {}) {
      ensure();
      return data.dataroomEvents
        .filter((e) => e.dataroomId === dataroomId)
        .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
        .slice(0, limit);
    },
  };
})();

/* ============================================================= *
 * Chosen backend
 * ============================================================= */

// Every write to an offer row, in either backend, moves this number on. A
// cache of something read off the offers (the Offers table's whole response,
// ghl-broker/offers-list.js) is good only while it hasn't moved. Counted
// after the write settles, so a read that began before it is already stale.
//
// replaceReviewDraft writes a doc too (a review draft swapped in place); it
// was not counted until 2026-12-31, so a kept answer never heard of it.
export const OFFER_WRITE_METHODS = ["createOffer", "updateOffer", "deleteOffer", "replaceReviewDraft"];
let offerWrites = 0;
export const offerWriteGeneration = () => offerWrites;
// Which offer each of the last writes touched, so the Offers page's kept book
// (offers-list.js createLeanBook) re-reads those rows and not the location's
// whole book. `id` null: a write we couldn't name.
export const OFFER_WRITE_LOG_MAX = 2000;
const writeLog = []; // { gen, id }, oldest first; gen is the count once that write was in
let writesForgotten = 0; // the newest gen dropped off the front of the log
const writtenId = {
  createOffer: (args, result) => result?.id || args[0]?.id || null,
  updateOffer: (args) => args[0] || null,
  deleteOffer: (args) => args[0] || null,
  replaceReviewDraft: (args) => args[0]?.id || null,
};
/**
 * offerWritesSince(gen) → { ids, complete }
 * The offers written after the count stood at `gen`, each once. `complete`
 * is false when the log no longer reaches back that far or holds a write it
 * couldn't name: the caller reads everything again.
 */
export function offerWritesSince(gen = 0) {
  const ids = new Set();
  let complete = gen >= writesForgotten;
  for (let i = writeLog.length - 1; i >= 0 && writeLog[i].gen > gen; i--) {
    if (writeLog[i].id) ids.add(String(writeLog[i].id)); else complete = false;
  }
  return { ids: [...ids], complete };
}
function countOfferWrites(backend) {
  for (const name of OFFER_WRITE_METHODS) {
    const write = backend[name];
    if (typeof write !== "function") continue;
    backend[name] = async function countedOfferWrite(...args) {
      let result;
      try { result = await write.apply(this, args); return result; } finally {
        offerWrites++;
        writeLog.push({ gen: offerWrites, id: writtenId[name]?.(args, result) ?? null });
        if (writeLog.length > OFFER_WRITE_LOG_MAX) writesForgotten = writeLog.shift().gen;
      }
    };
  }
  return backend;
}

export const store = countOfferWrites(dbEnabled ? pgStore : fileStore);
export { dbEnabled };
