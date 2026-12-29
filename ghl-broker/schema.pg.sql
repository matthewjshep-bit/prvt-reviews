-- schema.pg.sql — Offer Generator tables (Render-managed Postgres).
-- Apply with:  psql "$DATABASE_URL" -f schema.pg.sql
-- Safe to re-run (idempotent). UUIDs are generated in Node (crypto.randomUUID)
-- so no pgcrypto/uuid-ossp extension is required.

-- One row per generated offer. `doc` is the full offer record: inputs,
-- effective settings, calculated options, document URLs, GHL association.
create table if not exists offers (
  id           uuid primary key,
  location_id  text not null,
  contact_id   text,
  address      text,
  cash_amount  numeric,
  doc          jsonb not null,
  created_at   timestamptz not null default now()
);
create index if not exists offers_location_idx on offers (location_id, created_at desc);
create index if not exists offers_contact_idx on offers (location_id, contact_id);

-- The offer's lifecycle, mirrored out of `doc` the way reply_drafts mirrors
-- its own status: the follow-up sweep's question is "every open offer in this
-- location whose status hasn't moved in N days", and inside jsonb that is a
-- scan of the whole book on every tick.
--
-- These columns are an INDEX, NOT A TRUTH. The sweep uses them only to narrow
-- candidates; it then loads the full row and re-checks effectiveStatus(doc)
-- before it acts on one. A stale mirror can cost a missed nudge. It can never
-- cause a wrong send.
alter table offers add column if not exists status     text;
alter table offers add column if not exists status_at  timestamptz;
alter table offers add column if not exists updated_at timestamptz;
create index if not exists offers_status_idx on offers (location_id, status, status_at);

-- Per-location calculation defaults (percentages, terms, company info printed
-- on the document). One row per location.
create table if not exists offer_settings (
  location_id  text primary key,
  doc          jsonb not null,
  updated_at   timestamptz not null default now()
);

-- Generated offer documents (PDF + JPEG bytes), served by the broker at
-- /api/offers/:id/doc.(pdf|jpg). Kept in Postgres so links survive deploys
-- with zero storage configuration; R2 is used instead when configured.
create table if not exists offer_documents (
  offer_id      uuid not null,
  kind          text not null,          -- 'pdf' | 'image'
  content_type  text not null,
  bytes         bytea not null,
  created_at    timestamptz not null default now(),
  primary key (offer_id, kind)
);

-- Property photos the operator uploaded, shown in the investor dataroom. Split
-- metadata from bytes so listing photos for a page never drags megabytes into
-- Node — `select * from offer_photos` is safe by construction.
--
-- Hero is simply sort = 0; there is deliberately no is_hero flag, because two
-- sources of truth for "which comes first" drift apart. `sort` is a plain int
-- with NO unique constraint: uniqueness would turn every reorder into a
-- constraint-violation shuffle through temporary values. Reads must always
-- `order by sort, created_at, id` so ties can't flip between page loads.
create table if not exists offer_photos (
  id            uuid primary key,
  offer_id      uuid not null,
  location_id   text not null,
  source        text not null default 'upload',
  caption       text,
  sort          int not null default 0,
  width         int,
  height        int,
  created_at    timestamptz not null default now()
);
create index if not exists offer_photos_offer_idx on offer_photos (offer_id, sort);

-- One row per (photo, size). `variant` is 'full' | 'thumb'; adding a card size
-- later is an insert, not a migration. storage_key is the seam for moving bytes
-- to R2 without changing any URL the investor sees.
create table if not exists offer_photo_bytes (
  photo_id      uuid not null references offer_photos (id) on delete cascade,
  variant       text not null,
  content_type  text not null,
  bytes         bytea,
  storage_key   text,
  primary key (photo_id, variant)
);

-- Property videos: the walkthrough the operator shot on their phone. The BYTES
-- are deliberately not here — a two-minute clip is a few hundred MB — they
-- live in R2 under storage_key (video.js) and stream to investors through the
-- token-gated dataroom routes with Range support. status is 'uploading' while
-- the browser is still sending parts and 'ready' once the object is complete;
-- investor pages list ready rows only. Posters are the small JPEGs the browser
-- grabbed from the first second, kept like photo variants so a gallery tile
-- costs a thumbnail, not a video.
create table if not exists offer_videos (
  id            uuid primary key,
  offer_id      uuid not null,
  location_id   text not null,
  status        text not null default 'uploading',
  name          text,
  content_type  text not null,
  size_bytes    bigint,
  storage_key   text not null,
  upload_id     text,
  caption       text,
  sort          int not null default 0,
  width         int,
  height        int,
  duration_s    real,
  created_at    timestamptz not null default now()
);
create index if not exists offer_videos_offer_idx on offer_videos (offer_id, sort);

create table if not exists offer_video_posters (
  video_id      uuid not null references offer_videos (id) on delete cascade,
  variant       text not null,
  content_type  text not null,
  bytes         bytea not null,
  primary key (video_id, variant)
);

-- Deal attachments: files the operator uploads against a deal (signed purchase
-- & sale, addenda, title work, inspection reports). Distinct from
-- offer_documents, which holds the ONE generated PDF/JPEG per kind — these are
-- many arbitrary files per offer, named by the operator.
--
-- Same metadata/bytes split as the photos, for the same reason: listing a
-- deal's attachments must never drag their bytes into Node.
create table if not exists deal_documents (
  id            uuid primary key,
  offer_id      uuid not null,
  location_id   text not null,
  kind          text not null default 'Other',  -- operator label, e.g. 'Purchase & sale'
  name          text not null,                  -- original filename
  content_type  text not null,
  size_bytes    int not null,
  created_at    timestamptz not null default now()
);
create index if not exists deal_documents_offer_idx on deal_documents (offer_id, created_at);

create table if not exists deal_document_bytes (
  document_id   uuid primary key references deal_documents (id) on delete cascade,
  bytes         bytea,
  storage_key   text
);

-- Agent Outreach: listing agents discovered from RentCast pulls.
-- agent_key encodes the dedupe identity: "e:<email>" else "p:<10-digit phone>"
-- else "n:<name-slug>|<office-slug>". Lifecycle lives in columns (not doc) so
-- pull-time upserts can replace doc without clobbering import status.
create table if not exists outreach_agents (
  id           uuid primary key,
  location_id  text not null,
  agent_key    text not null,
  status       text not null default 'new',   -- 'new' | 'skipped' | 'imported'
  contact_id   text,
  imported_at  timestamptz,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  doc          jsonb not null,
  unique (location_id, agent_key)
);
create index if not exists outreach_agents_loc_idx on outreach_agents (location_id, last_seen desc);
create index if not exists outreach_agents_status_idx on outreach_agents (location_id, status);

-- Listings backing the outreach agents. listing_key = "<mlsName>:<mlsNumber>"
-- (fallback: normalized address) so re-pulls upsert instead of duplicating.
create table if not exists outreach_listings (
  id           uuid primary key,
  location_id  text not null,
  listing_key  text not null,
  agent_key    text not null,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  doc          jsonb not null,
  unique (location_id, listing_key)
);
create index if not exists outreach_listings_agent_idx on outreach_listings (location_id, agent_key);

-- One row per RentCast pull (params, requestsUsed, counts) — powers the
-- month-to-date request meter in the UI (free tier = 50 requests/month).
create table if not exists outreach_pulls (
  id           uuid primary key,
  location_id  text not null,
  doc          jsonb not null,
  created_at   timestamptz not null default now()
);
create index if not exists outreach_pulls_loc_idx on outreach_pulls (location_id, created_at desc);

-- Agent Outreach batches: a saved, named cohort of agents. Pulls land in a
-- batch; the GHL import tag derives from the batch name.
create table if not exists outreach_batches (
  id           uuid primary key,
  location_id  text not null,
  name         text not null,
  auto_named   boolean not null default true,  -- false once the user renames
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists outreach_batches_loc_idx on outreach_batches (location_id, created_at desc);

-- Batch-scope agents + listings (each batch is an independent snapshot).
-- Legacy rows (batch_id null) are adopted into an "Earlier pulls" batch by
-- store init right after this file runs, so app code always has a batch_id.
alter table outreach_agents   add column if not exists batch_id uuid;
alter table outreach_listings add column if not exists batch_id uuid;
alter table outreach_agents   drop constraint if exists outreach_agents_location_id_agent_key_key;
alter table outreach_listings drop constraint if exists outreach_listings_location_id_listing_key_key;
create unique index if not exists outreach_agents_batch_agent_uniq
  on outreach_agents (location_id, batch_id, agent_key);
create unique index if not exists outreach_listings_batch_listing_uniq
  on outreach_listings (location_id, batch_id, listing_key);
create index if not exists outreach_agents_batch_idx on outreach_agents (location_id, batch_id, last_seen desc);
-- The daily pick's "not already taken in another batch" check, and the phone
-- cross-fill, look agents up by key across batches (2026-10-02).
create index if not exists outreach_agents_key_idx on outreach_agents (location_id, agent_key);
create index if not exists outreach_listings_batch_idx2 on outreach_listings (location_id, batch_id, agent_key);

-- Dispositions: the cash-buyer list, mirrored out of GHL so the whole book can
-- be filtered and ranked at once. GHL contacts stay the source of truth — this
-- is a rebuildable search cache (drop it and the next Sync restores it), the
-- same relationship outreach_agents has to RentCast.
--
-- Lifecycle columns (status, last_blast_at) live OUTSIDE `doc` for the same
-- reason they do on outreach_agents: a re-sync replaces doc wholesale, and
-- burying "we already blasted this buyer" in there would erase it every time
-- someone clicks Sync.
--
-- buybox_text is the flattened profile paragraph (shared/buybox.js
-- buildBuyboxProfile). It is denormalized out of doc deliberately: it's what
-- the ranker reads and what a future keyword index would cover, and computing
-- it per request for a few hundred investors is pure waste.
create table if not exists investors (
  id            uuid primary key,
  location_id   text not null,
  contact_id    text not null,
  name          text,
  status        text not null default 'active',   -- 'active' | 'archived'
  buybox_text   text,
  doc           jsonb not null,                   -- { name, email, phone, tags, buybox, lastConvoSummary, ... }
  synced_at     timestamptz not null default now(),
  last_blast_at timestamptz,
  created_at    timestamptz not null default now()
);
create unique index if not exists investors_contact_uniq on investors (location_id, contact_id);
create index if not exists investors_loc_idx on investors (location_id, synced_at desc);
create index if not exists investors_status_idx on investors (location_id, status);

-- What each investor has told us about how they buy, in their own words, and
-- the columns read from those words (shared/investor-read.js). One row per
-- investor, replaced whole by the next read of their thread
-- (ghl-broker/investor-read.js). Its own table, not a key in investors.doc:
-- the book sync replaces doc wholesale and prunes contacts that lose their
-- tag, and a read costs a model call to make. Evidence, not the buy box: the
-- contact record's facts stay what deals go out on.
--
-- doc: { summary, fields: {areas, property_types, …}, quotes: [{text, at,
--        channel, messageId, about}], through, readAt, by, stats }
-- through_at: the newest message the read covered — a thread that moved
-- past it is due a re-read.
-- The offer engine v2 (shared/price-engine.js, 2026-11-04): one record per
-- house — the engine's reads and answer, what happened next, and what the
-- conversations said about it. Keyed by house (shared/current-offer.js
-- houseKey), so every spelling of an address is one row.
-- Every agent and investor conversation, read for pricing evidence (shared/thread-read.js,
-- 2026-11-04): one read per contact, replaced whole when their thread moves.
create table if not exists thread_reads (
  location_id  text not null,
  contact_id   text not null,
  doc          jsonb not null,
  read_at      timestamptz not null default now(),
  through_at   timestamptz,
  primary key (location_id, contact_id)
);

create table if not exists house_pricing (
  location_id  text not null,
  house_key    text not null,
  doc          jsonb not null,
  priced_at    timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (location_id, house_key)
);
create index if not exists house_pricing_updated on house_pricing (location_id, updated_at desc);

create table if not exists investor_reads (
  location_id  text not null,
  contact_id   text not null,
  doc          jsonb not null,
  read_at      timestamptz not null default now(),
  through_at   timestamptz,
  primary key (location_id, contact_id)
);

-- Zillow comp inbox. The bookmarklet POSTs comps here from a Zillow tab; the
-- Comps & ARV pane pulls them into an offer later. This table exists because
-- the app runs in a GHL iframe on a different origin from zillow.com, so there
-- is no localStorage or postMessage channel between the two tabs — the server
-- is the only path between "I found a good comp" and "it's in my offer".
--
-- zpid is Zillow's own property id and is what dedupes a comp grabbed twice.
-- It can be null (a search-result card without one), so uniqueness is a
-- partial index rather than a column constraint.
create table if not exists comp_captures (
  id           uuid primary key,
  location_id  text not null,
  zpid         text,
  address      text,
  doc          jsonb not null,
  created_at   timestamptz not null default now()
);
create index if not exists comp_captures_loc_idx on comp_captures (location_id, created_at desc);
create unique index if not exists comp_captures_zpid_uniq
  on comp_captures (location_id, zpid) where zpid is not null;

-- Investor datarooms: a curated, investor-facing package for one deal
-- (address, numbers, comps, scope, documents). `doc` holds the snapshot taken
-- at build time plus the section toggles, so editing the offer afterwards
-- never silently changes what an investor already opened.
create table if not exists datarooms (
  id           uuid primary key,
  location_id  text not null,
  offer_id     uuid,
  address      text,
  status       text not null default 'active',   -- 'active' | 'revoked'
  doc          jsonb not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists datarooms_loc_idx on datarooms (location_id, created_at desc);
create index if not exists datarooms_offer_idx on datarooms (location_id, offer_id);

-- One invite per investor. The link token is NEVER stored — only its SHA-256,
-- so a database leak yields no working links. The token alone opens the room;
-- expiry and revocation are what bound it.
create table if not exists dataroom_invites (
  id              uuid primary key,
  dataroom_id     uuid not null,
  location_id     text not null,
  token_hash      text not null unique,
  contact_id      text,
  name            text,
  phone           text,
  status          text not null default 'active',   -- 'active' | 'revoked'
  expires_at      timestamptz,
  first_viewed_at timestamptz,
  last_viewed_at  timestamptz,
  view_count      int not null default 0,
  sent_at         timestamptz,
  created_at      timestamptz not null default now(),
  doc             jsonb not null default '{}'::jsonb
);
create index if not exists dataroom_invites_room_idx on dataroom_invites (dataroom_id, created_at);
create index if not exists dataroom_invites_loc_idx on dataroom_invites (location_id, created_at desc);

-- Access log: who opened what, when. Powers the "who's actually looking"
-- column the operator sees next to each investor.
create table if not exists dataroom_events (
  id           uuid primary key,
  dataroom_id  uuid not null,
  invite_id    uuid,
  kind         text not null,   -- 'view' | 'download' | 'sent' | 'reissued' | 'revoked'
  detail       jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);
create index if not exists dataroom_events_room_idx on dataroom_events (dataroom_id, created_at desc);

-- The pre-overhaul Card Studio / Home tables (templates, template_versions,
-- renders, assets, connections, home_sends, campaigns, journeys,
-- journey_enrollments, data_source_tests) are no longer used. They are left
-- in place so historical data survives; drop them manually when ready:
--   drop table if exists template_versions, templates, renders, assets,
--     connections, home_sends, campaigns, journey_enrollments, journeys,
--     data_source_tests cascade;

-- The Conversation AI's outbox. One row per drafted reply to an inbound text
-- from a listing agent or an investor (see ghl-broker/reply-agent.js). `doc`
-- carries the inbound message, the party, the draft, the model's read of the
-- intent, the gate result, the actions it triggered and the auto-send
-- decision; `status` is mirrored out of it so the open outbox, the scheduler's
-- due scan and the daily cap are one indexed query rather than a scan:
-- 'draft' | 'scheduled' | 'sending' | 'sent' | 'dismissed' | 'superseded'.
-- A 'scheduled' row carries doc.sendAt; the 30s ticker in broker.js sends it.
-- Drafts live here rather than in memory because a draft that vanishes on a
-- redeploy is a text somebody sent that nobody answers — and a scheduled one
-- still goes out on time after a restart.
create table if not exists reply_drafts (
  id           uuid primary key,
  location_id  text not null,
  contact_id   text,
  status       text not null default 'draft',
  doc          jsonb not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists reply_drafts_loc_idx on reply_drafts (location_id, status, created_at desc);
create index if not exists reply_drafts_contact_idx on reply_drafts (location_id, contact_id, created_at desc);
-- The delivery check's read (store.js sentDraftsBetweenQuery, 2026-11-09):
-- sent drafts by when they went, so its two-hourly window doesn't open every
-- sent draft's doc to find the last day's.
create index if not exists reply_drafts_sent_at_idx on reply_drafts (location_id, (doc->>'sentAt')) where status = 'sent';
-- The lane breaker's read (store.js laneSendsQuery, 2026-11-23): one kind's
-- sent texts by when they went, every tick, so a rare kind's "last fifty"
-- doesn't walk two weeks of every sent draft to find its own.
create index if not exists reply_drafts_lane_sends_idx on reply_drafts (location_id, (doc #>> '{outbound,kind}'), (doc->>'sentAt')) where status = 'sent';

-- Contact record: the app's own memory of every agent and investor — what
-- they like, what they buy, every deal and offer worked, why they said no.
-- NOT a cache. Nothing re-syncs over it and the dispo `investors` prune never
-- touches it; the GHL custom fields become a digest rendered FROM this.
--
-- facts:  { key: [ {value, source, at, ref} ], _removed: { key: [values] } }
--         — the newest entry is the current value of a scalar key, the whole
--         list is the value of a list key; _removed is the tombstone set an
--         operator's deletion leaves so a sweep cannot resurrect a fact.
create table if not exists contact_profiles (
  id            uuid primary key,
  location_id   text not null,
  contact_id    text not null,
  party         text,                                  -- 'agent' | 'investor' | null
  name          text,
  email         text,
  phone         text,
  tags          jsonb not null default '[]'::jsonb,    -- as last seen in GHL; display only
  facts         jsonb not null default '{}'::jsonb,
  ghl_seen_at   timestamptz,
  projected_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists contact_profiles_contact_uniq on contact_profiles (location_id, contact_id);
create index if not exists contact_profiles_party_idx on contact_profiles (location_id, party, updated_at desc);

-- Append-only timeline. dedupe_key makes a replay a no-op — a backfill, a
-- webhook that fired twice, a ledger line and a direct record of the same
-- action all land on one row. A manual note has no key: each one is real.
create table if not exists contact_events (
  id            uuid primary key,
  location_id   text not null,
  contact_id    text not null,
  party         text,
  type          text not null,                         -- shared/contact-record.js EVENT_TYPES
  at            timestamptz not null,
  address       text,
  offer_id      text,
  deal_id       text,
  source        text not null,                         -- conversation|call|sweep|operator|import|offer|deal|dataroom|blast
  ref           text,
  dedupe_key    text,
  data          jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);
create index if not exists contact_events_contact_idx on contact_events (location_id, contact_id, at desc);
-- Location-wide, time-ordered. The per-contact index above cannot serve
-- "everything that happened here in the last N days" — which is what the
-- investor follow-up ladder and the funnel report both ask.
create index if not exists contact_events_loc_at_idx on contact_events (location_id, at desc);
-- Typed, location-wide reads (2026-11-09): every stop and pause since 1970
-- (Today's read, each tick), a year of lead events (Line), the dispo reads.
-- With only the index above, each read walked every event the location ever
-- had to keep the few types it asked for. Additive; built once, at the boot
-- that first applies it.
create index if not exists contact_events_loc_type_at_idx on contact_events (location_id, type, at desc);
create index if not exists contact_events_offer_idx on contact_events (location_id, offer_id) where offer_id is not null;
create unique index if not exists contact_events_dedupe_uniq
  on contact_events (location_id, contact_id, dedupe_key) where dedupe_key is not null;

-- Where a recurring sweep remembers it already ran. The nightly enrichment
-- sweep keeps this in memory, so a redeploy inside its trigger hour can run it
-- twice; for enrichment that costs money, and for follow-ups it would text
-- people twice. Its own table rather than a key in offer_settings, because
-- that blob is read-modify-written by two routes and a sweep writing into it
-- would race an operator pressing Save.
create table if not exists job_cursors (
  location_id  text not null,
  name         text not null,
  at           timestamptz not null,
  doc          jsonb not null default '{}'::jsonb,
  primary key (location_id, name)
);

-- Runtime errors that used to live only in Render's log, or on an in-memory
-- job that a redeploy forgets. One row per distinct failure (fingerprint),
-- counted, so the nightly coach can say "this broke nine times" and a person
-- can see it the next morning. Context is ids only — never a message body,
-- a phone number or a name.
create table if not exists app_errors (
  location_id  text not null,
  fingerprint  text not null,
  area         text not null,
  message      text not null,
  context      jsonb not null default '{}'::jsonb,
  count        integer not null default 1,
  first_at     timestamptz not null,
  last_at      timestamptz not null,
  primary key (location_id, fingerprint)
);
create index if not exists app_errors_loc_last_idx on app_errors (location_id, last_at desc);
-- When an error came back after three or more quiet days (store.js
-- recordAppError), so Slack's #machine tells it again (2026-11-09).
alter table app_errors add column if not exists reopened_at timestamptz;

-- What the nightly coach thinks should change: a new voice example, a house
-- rule, a standing instruction, or a gap only code can close. Nothing here
-- touches the bot until a person presses Apply.
create table if not exists coach_proposals (
  id           text primary key,
  location_id  text not null,
  kind         text not null,
  status       text not null default 'open',
  dedupe_key   text,
  doc          jsonb not null,
  created_at   timestamptz not null,
  updated_at   timestamptz not null
);
create index if not exists coach_proposals_loc_idx on coach_proposals (location_id, created_at desc);

-- Gatekeepers (2026-10-26): the people other than listing agents who see a
-- house before it's listed — the attorney on an estate (from the probate
-- Notice to Creditors), title and escrow officers. gk_key is who they are
-- ("wsba:<bar no>" for a lawyer, else e:/p:/n: like outreach_agents).
-- Lifecycle in columns, the rest in doc, so a re-read never undoes an import.
create table if not exists gatekeepers (
  id           uuid primary key,
  location_id  text not null,
  gk_key       text not null,
  kind         text not null,                 -- 'probate_attorney' | 'title' | 'escrow'
  status       text not null default 'new',   -- 'new' | 'skipped' | 'imported' | 'do_not_contact'
  contact_id   text,
  imported_at  timestamptz,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  doc          jsonb not null,
  unique (location_id, gk_key)
);
create index if not exists gatekeepers_loc_idx on gatekeepers (location_id, kind, last_seen desc);
create index if not exists gatekeepers_contact_idx on gatekeepers (location_id, contact_id);

-- What opens the door with each gatekeeper: an estate (hook_key
-- "probate:<county>:<cause no>", the three weekly runs are one row), a
-- closing we shared, a file they told us about.
create table if not exists gatekeeper_hooks (
  id           uuid primary key,
  location_id  text not null,
  hook_key     text not null,
  gk_key       text not null,
  kind         text not null,                 -- 'estate' | 'closing' | 'file'
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  doc          jsonb not null,
  unique (location_id, hook_key)
);
create index if not exists gatekeeper_hooks_gk_idx on gatekeeper_hooks (location_id, gk_key);

-- Lot owners (2026-11-23): the luxury teardown lane's front end
-- (ghl-broker/lot-finder.js). One row per parcel the finder pulled for a
-- pocket: the owner of record and the house in doc, then the phones the
-- skip trace found. owner_key is the property-data API's id ("rapi:<id>").
-- Lifecycle in columns, so a weekly re-pull never undoes a trace or an import.
create table if not exists lot_owners (
  id           uuid primary key,
  location_id  text not null,
  owner_key    text not null,
  pocket_id    text not null,
  status       text not null default 'new',   -- 'new' | 'tracing' | 'traced' | 'no_phone' | 'imported' | 'skipped' | 'do_not_contact'
  contact_id   text,
  imported_at  timestamptz,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  doc          jsonb not null,
  unique (location_id, owner_key)
);
create index if not exists lot_owners_loc_idx on lot_owners (location_id, pocket_id, status);
create index if not exists lot_owners_contact_idx on lot_owners (location_id, contact_id);

-- The builders who buy in a pocket (2026-11-23), read off the new builds
-- that sold there: the exit, the lot, the lot buy before it, the builder the
-- listing names or its agent. builder_key is the new build's address.
create table if not exists lot_builders (
  id           uuid primary key,
  location_id  text not null,
  builder_key  text not null,
  pocket_id    text not null,
  status       text not null default 'new',   -- 'new' | 'imported' | 'skipped' | 'no_phone'
  contact_id   text,
  imported_at  timestamptz,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  doc          jsonb not null,
  unique (location_id, builder_key)
);
create index if not exists lot_builders_loc_idx on lot_builders (location_id, pocket_id, status);

-- The Luxury page's light tracker (Matt, 2026-12-14): one hand-picked stage
-- per seller ("Talk to them", "Interested"…) and per builder ("Sent a lot",
-- "Working a deal"…), from a dropdown. side is 'seller' | 'builder'; key is
-- the contact id, or "entity:<name>" for a builder known only from records.
-- label keeps the name and street the page showed when the stage was set.
-- Stages and rules in shared/luxury-tracker.js. Bookkeeping only: nothing
-- sends, schedules or prices off it.
create table if not exists luxury_tracker (
  location_id  text not null,
  side         text not null,
  key          text not null,
  stage        text not null,
  note         text not null default '',
  label        jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now(),
  primary key (location_id, side, key)
);

-- Visual comps (2026-12-28): one row per house sent to Grok Bot
-- (ghl-broker/visual-underwrite.js). `doc` holds the comps it sent, our check
-- of each, and the counts. At most one live job per house.
create table if not exists visual_jobs (
  id           uuid primary key,
  location_id  text not null,
  address      text not null,
  address_key  text not null,
  contact_id   text,
  offer_id     text,
  status       text not null default 'queued',  -- queued | running | checking | done | review | blocked | failed | timed_out
  doc          jsonb not null default '{}'::jsonb,
  claimed_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists visual_jobs_loc_idx on visual_jobs (location_id, created_at desc);
create unique index if not exists visual_jobs_live_uniq
  on visual_jobs (location_id, address_key) where status in ('queued', 'running', 'checking');
