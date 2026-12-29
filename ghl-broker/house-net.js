// house-net.js — a house an agent named in a text always has a row (2026-12-28).
//
// Matt: "we havent been flagging every property and some of them have not been
// getting an offer page or logged in offers even as drafts". The reply agent
// logs what it reads (housesToLog). This is the check behind it, for a text it
// never got to: the webhook missed it, a deploy killed the job, a hold ended it.
//
// Every tick, the conversations that moved since the last look (the way
// hand-reply-sweep.js reads them). For each text from an agent, the houses with
// a number in their words or behind a listing link; one with no row is logged
// (offers.js logHouse): a draft for Matt, marked logOnly, so nobody is texted
// about it. Sends nothing. Their words stay in GHL, never in a log or an event.
//
// Only while pricing is by hand; with it on, a run costs money and the
// conversation decides.

import { store as defaultStore } from "./store.js";
import { searchConversations, listConversationMessages, emailReplyText, getContact as ghlGetContact } from "./ghl.js";
import { expandListingLinks } from "./listing-links.js";
import { matchTagPatterns, resolveParty } from "./conversation-party.js";
import { conversationConfig, firstTextHouse } from "./reply-agent.js";
import { recordEvent } from "./contact-record.js";
import { recordError } from "./app-errors.js";
import { GATEKEEPER_TAG_PATTERNS } from "./shared/gatekeeper.js";
import { LOT_OWNER_TAG_PATTERNS } from "./shared/lot-finder.js";
import { aboveSignature, numberedHouses } from "./shared/mentioned-houses.js";
import { saysTurnkey } from "./shared/flip-read.js";
import { addressKey, oneAgentsHouse } from "./shared/us-address.js";
import { underwriteMode } from "./shared/offer-calc.js";

export const HOUSE_NET_CURSOR = "houseNet";
// The reply agent and the run it starts get this long before the net looks.
export const SETTLE_MS = 20 * 60000;
const FIRST_LOOKBACK_MS = 24 * 3600000;
const OVERLAP_MS = 5 * 60000;
const MAX_PAGES = 6;
const ROW_WAIT_MS = 60000;
const iso = (ms) => new Date(ms).toISOString();
const stamp = (c) => Number(c?.lastMessageDate) || Date.parse(c?.lastMessageDate || c?.dateUpdated || "") || 0;
const LINK_RX = /https?:\/\/|\b(?:redf\.in|zillow\.com|redfin\.com|realtor\.com|trulia\.com|homes\.com)\//i;

/** Texts and emails they sent between the two times, oldest first. */
export async function inboundSince({ client, locationId, sinceMs, untilMs, maxPages = MAX_PAGES }) {
  const convos = [];
  let startAfterDate, complete = false;
  for (let page = 0; page < maxPages; page++) {
    const { conversations: list } = await searchConversations(client, locationId, { limit: 50, ...(startAfterDate ? { startAfterDate } : {}) });
    if (!list.length) { complete = true; break; }
    for (const c of list) if (stamp(c) > sinceMs && !convos.some((x) => x.id === c.id)) convos.push(c);
    const oldest = Math.min(...list.map(stamp));
    if (!(oldest > sinceMs)) { complete = true; break; }
    startAfterDate = oldest;
  }
  const out = [];
  for (const convo of convos) {
    const { messages } = await listConversationMessages(client, convo.id, { limit: 30, emails: true }).catch(() => { complete = false; return { messages: [] }; });
    for (const m of messages || []) {
      const at = Date.parse(m?.dateAdded || "") || 0;
      const type = String(m?.messageType || m?.type || "").toUpperCase();
      if (String(m?.direction || "").toLowerCase() !== "inbound" || at <= sinceMs || at > untilMs) continue;
      if (!/SMS|EMAIL|WHATSAPP/.test(type) || /ACTIVITY|CALL|REACTION/.test(type)) continue;
      const contactId = convo.contactId || m.contactId;
      const words = /EMAIL/.test(type) ? aboveSignature(emailReplyText(m.body)) : String(m.body || "");
      if (contactId && words.trim()) out.push({ contactId, at, words });
    }
  }
  return { texts: out.sort((a, b) => a.at - b.at), complete };
}

/**
 * maybeSweepHouses({ client, locationId, saved, store, deps, now }) → { texts, houses, logged, failed } | null
 *
 * deps.logHouse({ contactId, address, message, at }) makes the row.
 */
const running = new Set();
export async function maybeSweepHouses({ client, locationId, saved = {}, store = defaultStore, deps = {}, now = Date.now(), log = () => {} }) {
  if (typeof deps.logHouse !== "function" || saved?.conversationAi?.enabled === false || underwriteMode(saved) !== "manual" || running.has(locationId)) return null;
  running.add(locationId);
  try {
    const cursor = await store.getJobCursor(locationId, HOUSE_NET_CURSOR).catch(() => null);
    const untilMs = now - SETTLE_MS;
    const sinceMs = cursor?.at ? Date.parse(cursor.at) - OVERLAP_MS : untilMs - FIRST_LOOKBACK_MS;
    if (untilMs <= sinceMs) return null;
    const read = await (deps.inboundSince || inboundSince)({ client, locationId, sinceMs, untilMs });
    const byContact = new Map();
    for (const t of read.texts) byContact.set(t.contactId, [...(byContact.get(t.contactId) || []), t]);
    const out = { texts: read.texts.length, houses: 0, logged: 0, failed: 0 };
    for (const [contactId, texts] of byContact) {
      try { await houseNetFor({ client, locationId, saved, store, deps, contactId, texts, out }); }
      catch (err) { out.failed++; await recordError(store, { locationId, area: "house-net", err, context: { contactId } }); }
    }
    // Moved on only when everything was read; a house already logged is skipped next time.
    if (read.complete && !out.failed) await store.setJobCursor(locationId, HOUSE_NET_CURSOR, { at: iso(untilMs), doc: out });
    if (out.logged) log(`house net ${locationId}: ${out.logged} house(s) had no row`);
    return out;
  } finally { running.delete(locationId); }
}

async function houseNetFor({ client, locationId, saved, store, deps, contactId, texts, out }) {
  const found = [];
  for (const t of texts) {
    const words = LINK_RX.test(t.words) ? (await (deps.expandLinks || expandListingLinks)(t.words).catch(() => null))?.text || t.words : t.words;
    for (const h of numberedHouses(words)) if (!found.some((f) => oneAgentsHouse(f.address, h.address))) found.push({ ...h, words, at: t.at });
  }
  if (!found.length) return;
  const rows = await store.listOffers(locationId, { contactId, limit: 200, lean: true });
  const fresh = found.filter((h) => !rows.some((o) => o?.address && oneAgentsHouse(o.address, h.address)));
  if (!fresh.length || !(await isAgent({ client, locationId, saved, store, deps, contactId, rows }))) return;
  const ice = await firstTextHouse(store, locationId, contactId);
  const before = await store.listContactEvents(locationId, contactId, { types: ["house_logged"], limit: 200 });
  for (const h of fresh) {
    if (ice?.address && oneAgentsHouse(ice.address, h.address) && saysTurnkey(h.words)) continue; // our own first text's house, and not a project
    out.houses++;
    if (before.some((e) => oneAgentsHouse(e.address, h.address))) continue; // a row someone deleted doesn't come back
    const r = await deps.logHouse({ contactId, address: h.address, message: h.words.slice(0, 500), at: iso(h.at) });
    if (!r?.job) continue;
    // Written down once the row is there: a deploy in the middle leaves the cursor back, and the next tick does it again.
    for (const t0 = Date.now(); !r.job.finishedAt && Date.now() - t0 < ROW_WAIT_MS;) await new Promise((ok) => setTimeout(ok, 100));
    if (!r.job.offerId) throw new Error("the run left no row");
    out.logged++;
    await recordEvent({ store, locationId, contactId, party: "agent", type: "house_logged", at: iso(h.at), address: h.address, offerId: r.job.offerId, source: "sweep",
      dedupeKey: `house_logged:${contactId}:${addressKey(h.address)}`, data: {} });
  }
}

// An agent by their tags; untagged, by an offer of ours or how the bot last read them.
async function isAgent({ client, locationId, saved, store, deps, contactId, rows }) {
  const contact = await (deps.getContact || ((id) => ghlGetContact(client, id)))(contactId);
  const tags = Array.isArray(contact?.tags) ? contact.tags : [];
  if (matchTagPatterns(tags, GATEKEEPER_TAG_PATTERNS).length || matchTagPatterns(tags, LOT_OWNER_TAG_PATTERNS).length) return false;
  const { party } = resolveParty({ tags, routing: conversationConfig(saved).routing });
  if (party !== "unknown") return party === "agent";
  if (rows.length) return true;
  const [last] = await store.listReplyDrafts(locationId, { contactId, limit: 1 }).catch(() => []);
  return last?.party === "agent";
}
