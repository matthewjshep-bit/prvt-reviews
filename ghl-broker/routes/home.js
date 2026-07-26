// routes/home.js — the consolidated Home page backend. Four contact-driven
// queues (quotes / reviews / winback / offers), a per-contact card preview, and
// send actions that fire GHL workflows by applying a trigger tag.
//
//   GET  /api/home/config                 → resolved config + config-error report
//   GET  /api/home/:section               → the queue (rows + badges + warnings)
//   POST /api/home/preview  {section,contactId}        → { url, message, ... }
//   POST /api/home/send     {section,contactId,dryRun,mode}
//   POST /api/home/send-batch {section,contactIds?,dryRun,mode}
//
// Hard rules (see the brief): all state is tags + custom fields (no pipelines);
// compliance is server-side (DND excluded, 24h per-queue dedupe, hard cap);
// a missing required field/tag is a reported config error, never a crash.

import express from "express";
import { store } from "../store.js";
import {
  listCustomValues, searchContactsByTag, searchContacts, getContact, updateContact, listTags,
  customFieldIdKeyMap, contactCustomRecord, setCustomValue,
  addContactTags, removeContactTag, findOrCreateCustomFieldByKey, updateContactCustomField, sendSms,
  getConversationByContact, getMessages,
} from "../ghl.js";
import { resolveBindings } from "../shared/bindings.js";
import { TemplateInputSchema } from "../shared/template-schema.js";
import * as starters from "../shared/starters.js";
import {
  SECTIONS, SECTION_KEYS, FIELD_KEYS, TAGS, CV_OVERRIDES, SECTION_STARTERS,
  effectiveSection, effectiveTiers, resolveTier,
} from "../home-config.js";

const CARD_SENDS_ENABLED = process.env.CARD_SENDS_ENABLED === "true";
const CAMPAIGN_CAP = parseInt(process.env.CAMPAIGN_CAP || "200", 10);
const DEDUPE_MS = 24 * 60 * 60 * 1000; // no repeat within 24h per queue per contact
const CARD_FIELD_KEY = process.env.CARD_FIELD_KEY || "card_image_url";
const SEND_THROTTLE_MS = 150; // ~6-7/sec, under GHL's 100/10s burst limit

/* ------------------------------------------------------------------ *
 * small helpers
 * ------------------------------------------------------------------ */
const idOf = (c) => c?.id || c?.contact?.id;
const isDnd = (c) => Boolean(c?.dnd ?? c?.contact?.dnd);
const firstNameOf = (c) => c?.firstName || c?.contact?.firstName || "";
const lowerTags = (c) => (c?.tags || []).map((t) => String(t).toLowerCase());
const hasTag = (c, tag) => lowerTags(c).includes(String(tag).toLowerCase());

const num = (v) => {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};
const parseDate = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
};
const daysBetween = (a, b) => Math.round((a.getTime() - b.getTime()) / 86400000);
const monthsSince = (d) => {
  if (!d) return null;
  const now = new Date();
  return (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth());
};
// $1.2M / $640k / $2,850
function money(v) {
  const n = num(v);
  if (!n) return "$0";
  if (n >= 1e6) return `$${(n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 1)}M`;
  if (n >= 1e4) return `$${Math.round(n / 1e3)}k`;
  return `$${n.toLocaleString("en-US")}`;
}
const shortDate = (d) => (d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

// Per-location caches (60s) for custom values, custom-field key map, templates.
const cache = new Map();
async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < ttl) return hit.val;
  const val = await fn();
  cache.set(key, { ts: Date.now(), val });
  return val;
}
const cvMap = (client, locationId) =>
  cached(`cv:${locationId}`, 60_000, async () => {
    const cvs = await listCustomValues(client, locationId);
    const byName = {};
    for (const cv of cvs) byName[cv.name] = cv.value;
    return byName;
  });
const cfKeyMap = (client, locationId) =>
  cached(`cf:${locationId}`, 60_000, () => customFieldIdKeyMap(client, locationId));
const tagLibrary = (client, locationId) =>
  cached(`tags:${locationId}`, 60_000, async () => {
    try {
      const tags = await listTags(client, locationId);
      return new Set(tags.map((t) => t.name.toLowerCase()));
    } catch {
      return null; // couldn't read the library — don't block queries on it
    }
  });

const templateList = (locationId) =>
  cached(`tpl:${locationId}`, 60_000, () => store.listTemplates(locationId));

// Picker options for the UIs (Home section settings + Card Studio "Used for").
async function templateOptions(locationId) {
  const list = await templateList(locationId);
  return (list || []).map((t) => ({ id: t.id, name: t.name, updatedAt: t.updatedAt }));
}

// Resolve a section's card template. Order:
//   1. explicit assignment (rh_home_<section>_template_id custom value)
//   2. legacy name match against cfg.templateName (back-compat)
//   3. unassigned → null (UI shows the setup CTA)
// Returns { templateId, templateName, templateSource } where templateSource is
// "assigned" | "name" | null.
async function resolveTemplate(locationId, section, cfg, cvByName) {
  const list = (await templateList(locationId)) || [];
  const assignedId = String(cvByName[CV_OVERRIDES.templateId(section)] || "").trim();
  if (assignedId) {
    const hit = list.find((t) => t.id === assignedId);
    // A stale id (template deleted) falls through to the name match.
    if (hit) return { templateId: hit.id, templateName: hit.name, templateSource: "assigned" };
  }
  const want = String(cfg.templateName || "").trim().toLowerCase();
  const byName = list.find((t) => (t.name || "").toLowerCase() === want);
  if (byName) return { templateId: byName.id, templateName: byName.name, templateSource: "name" };
  return { templateId: null, templateName: cfg.templateName, templateSource: null };
}

// Bust the per-location caches after a config write so the next read is fresh.
function bustCaches(locationId) {
  cache.delete(`cv:${locationId}`);
  cache.delete(`tpl:${locationId}`);
  cache.delete(`camp:${locationId}`);
}

/* ------------------------------------------------------------------ *
 * Campaigns — user-defined queue sections. The old fixed sections are
 * seeded as four editable campaigns (rowPreset preserves their rich row
 * rendering); new campaigns use the generic configurable display.
 * ------------------------------------------------------------------ */

const PRESET_NOTES = {
  quotes: "Sends as MMS through your quote follow-up workflow",
  reviews: "Sends 24h after the job is marked complete",
  winback: "Reply STOP to opt out · sends 1/day per customer max",
  offers: "Terms pulled per contact from data.tier",
};

// Normalize a campaign doc from the client.
function cleanCampaign(body, locationId) {
  const d = body.display || {};
  const fmt = (v) => (["money", "date", "number", "text"].includes(v) ? v : "text");
  return {
    locationId,
    name: String(body.name || "").trim().slice(0, 80) || "Untitled campaign",
    subtitle: String(body.subtitle || "").slice(0, 140),
    queueTag: String(body.queueTag || "").trim().slice(0, 80),
    templateId: body.templateId || "",
    message: typeof body.message === "string" ? body.message.slice(0, 1000) : "",
    rowPreset: SECTIONS[body.rowPreset] ? body.rowPreset : "",
    display: {
      fields: (Array.isArray(d.fields) ? d.fields : []).slice(0, 3)
        .map((f) => ({ key: String(f.key || "").slice(0, 60), format: fmt(f.format) }))
        .filter((f) => f.key),
      sortBy: d.sortBy?.key ? { key: String(d.sortBy.key).slice(0, 60), format: fmt(d.sortBy.format), dir: d.sortBy.dir === "asc" ? "asc" : "desc" } : null,
      badge: d.badge?.key ? { key: String(d.badge.key).slice(0, 60), format: fmt(d.badge.format) } : null,
    },
    batch: body.batch !== false,
    note: String(body.note || "").slice(0, 140),
    seedKey: body.seedKey && SECTIONS[body.seedKey] ? body.seedKey : "",
    order: Number.isFinite(body.order) ? body.order : 99,
  };
}

// First load: create the four classic campaigns from the current config so
// nothing regresses (template assignment + message pulled from live CVs).
async function ensureCampaigns(locationId, cvByName) {
  return cached(`camp:${locationId}`, 60_000, async () => {
    let list = await store.listCampaigns(locationId);
    if (list.length) return list;
    let order = 0;
    for (const key of SECTION_KEYS) {
      const cfg = effectiveSection(key, cvByName);
      const resolved = await resolveTemplate(locationId, key, cfg, cvByName);
      await store.createCampaign({
        locationId,
        name: cfg.label,
        subtitle: cfg.subtitle,
        queueTag: cfg.tags.queue,
        templateId: resolved.templateId || "",
        message: cfg.message,
        rowPreset: key,
        display: { fields: [], sortBy: null, badge: null },
        batch: cfg.batch,
        note: PRESET_NOTES[key] || "",
        seedKey: key,
        order: order++,
      });
    }
    list = await store.listCampaigns(locationId);
    return list;
  });
}

// Resolve a campaign by id OR legacy section key (quotes/reviews/…).
async function campaignFor(locationId, idOrKey, cvByName) {
  const list = await ensureCampaigns(locationId, cvByName);
  if (SECTIONS[idOrKey]) return list.find((c) => c.seedKey === idOrKey) || null;
  return list.find((c) => c.id === idOrKey) || null;
}

const fmtField = (v, format) => {
  if (v == null || v === "") return "";
  if (format === "money") return money(v);
  if (format === "date") { const d = parseDate(v); return d ? shortDate(d) : String(v); }
  return String(v);
};
const sortVal = (v, format) => {
  if (format === "money" || format === "number") return num(v);
  if (format === "date") { const d = parseDate(v); return d ? d.getTime() : 0; }
  return String(v ?? "").toLowerCase();
};

// Generic row for campaigns without a preset: subtitle from display fields,
// optional field badge, sort by the configured key.
function buildGenericRow(campaign, contact, rec) {
  const d = campaign.display || {};
  const parts = (d.fields || []).map((f) => fmtField(rec[f.key], f.format)).filter(Boolean);
  const badgeVal = d.badge ? fmtField(rec[d.badge.key], d.badge.format) : "";
  const base = {
    id: idOf(contact),
    firstName: firstNameOf(contact),
    lastName: contact.lastName || "",
    name: [firstNameOf(contact), contact.lastName].filter(Boolean).join(" ") || contact.phone || "Contact",
    phone: contact.phone || "",
    dnd: isDnd(contact),
    warnings: [],
    subtitle: parts.join(" · ") || contact.phone || "",
    status: badgeVal ? { kind: "neutral", label: badgeVal } : null,
  };
  let sort = [0];
  if (d.sortBy?.key) {
    const v = sortVal(rec[d.sortBy.key], d.sortBy.format);
    sort = [d.sortBy.dir === "asc" ? v : typeof v === "number" ? -v : v];
  }
  return { row: base, sort };
}

// Hydrate contacts so each carries a customFields array. Advanced search usually
// includes them; if not, fetch per contact (bounded by cap).
async function hydrate(client, contacts, cap) {
  const out = [];
  for (const c of contacts.slice(0, cap)) {
    if (Array.isArray(c.customFields) || Array.isArray(c.customField)) { out.push(c); continue; }
    try { out.push(await getContact(client, idOf(c))); } catch { out.push(c); }
  }
  return out;
}

// Build the per-row record { logicalKey: value } + note which required keys are missing.
function recordFor(section, contact, idKeyMap) {
  const rec = contactCustomRecord(contact, idKeyMap);
  const warnings = [];
  for (const [key, def] of Object.entries(FIELD_KEYS[section])) {
    if (def.required && !(rec[key] && String(rec[key]).trim())) warnings.push(`missing ${def.label}`);
  }
  return { rec, warnings };
}

/* ------------------------------------------------------------------ *
 * per-section row builders → { row, sort }
 * ------------------------------------------------------------------ */
function buildRow(section, contact, rec, warnings) {
  const base = {
    id: idOf(contact),
    firstName: firstNameOf(contact),
    lastName: contact.lastName || "",
    name: [firstNameOf(contact), contact.lastName].filter(Boolean).join(" ") || contact.phone || "Contact",
    phone: contact.phone || "",
    dnd: isDnd(contact),
    warnings,
  };
  const tags = TAGS[section];

  if (section === "quotes") {
    const amount = num(rec.quote_amount);
    const quoted = parseDate(rec.quote_date);
    const expiry = parseDate(rec.quote_expiry);
    let status;
    if (hasTag(contact, tags.status.replied)) status = { kind: "replied", label: "Replied" };
    else {
      const days = quoted ? daysBetween(new Date(), quoted) : null;
      status = { kind: "no-reply", label: days != null ? `No reply ${days}d` : "Awaiting reply" };
    }
    return {
      row: {
        ...base, amount, amountLabel: money(amount),
        address: rec.property_address || "",
        quotedLabel: quoted ? `quoted ${shortDate(quoted)}` : "",
        expiryLabel: expiry ? `expires ${shortDate(expiry)}` : "",
        subtitle: `${money(amount)}${expiry ? ` · expires ${shortDate(expiry)}` : quoted ? ` · quoted ${shortDate(quoted)}` : ""}`,
        status,
      },
      // Soonest expiry first; unknown expiry sinks to the bottom, then by amount desc.
      sort: [expiry ? expiry.getTime() : Number.MAX_SAFE_INTEGER, -amount],
    };
  }

  if (section === "reviews") {
    const done = parseDate(rec.job_completed_date);
    let status;
    if (hasTag(contact, tags.status.left)) status = { kind: "left", label: "Review left", rating: num(rec.review_rating) || 5 };
    else if (hasTag(contact, tags.status.scheduled)) status = { kind: "scheduled", label: "Reminder scheduled" };
    else status = { kind: "due", label: "Ask due" };
    return {
      row: {
        ...base, jobType: rec.job_type || "",
        completedLabel: done ? finishedLabel(done) : "",
        subtitle: `${rec.job_type || "Job"}${done ? ` · ${finishedLabel(done)}` : ""}`,
        status,
      },
      // Freshest completion first.
      sort: [-(done ? done.getTime() : 0)],
    };
  }

  if (section === "winback") {
    const last = parseDate(rec.last_service_date);
    const months = monthsSince(last);
    const ltv = num(rec.lifetime_value);
    return {
      row: {
        ...base, ltv, ltvLabel: money(ltv),
        lastServiceType: rec.last_service_type || "",
        monthsAgo: months, monthsLabel: months != null ? `${months} mo` : "",
        subtitle: `${rec.last_service_type || "Service"}${months != null ? ` · ${months} months ago` : ""} · ${money(ltv)} LTV`,
        status: months != null ? { kind: "aged", label: `${months} mo` } : null,
      },
      // Highest lifetime value first.
      sort: [-ltv],
    };
  }

  // offers — tier resolved by caller (needs location tiers); placeholder here.
  const deals = num(rec.deal_count);
  const volume = num(rec.deal_volume);
  const late = num(rec.late_payment_count);
  return {
    row: {
      ...base, deals, volume, late,
      volumeLabel: money(volume),
      trackLine: `${deals} deal${deals === 1 ? "" : "s"}${volume ? ` · ${money(volume)} volume` : ""}${rec.late_payment_count != null && rec.late_payment_count !== "" ? ` · ${late} late` : ""}`,
      _record: rec, // used by the caller to assign a tier
    },
    sort: [-deals, -volume],
  };
}

function finishedLabel(done) {
  const d = daysBetween(new Date(), done);
  if (d <= 0) return "finished today";
  if (d === 1) return "finished yesterday";
  return `finished ${shortDate(done)}`;
}

/* ------------------------------------------------------------------ *
 * router
 * ------------------------------------------------------------------ */
export default function createHomeRouter({ resolveLocation, renderRouter }) {
  const router = express.Router();
  const fail = (res, err) => {
    const code = err.http || err.status || 500;
    if (code >= 500) console.error("home error:", code, err.message, err.data || "");
    res.status(code).json({ error: err.message, detail: err.detail || err.data });
  };
  const batchCap = (cvByName) => {
    const o = parseInt(cvByName[CV_OVERRIDES.batchCap] || "", 10);
    return Number.isFinite(o) && o > 0 ? Math.min(o, CAMPAIGN_CAP) : CAMPAIGN_CAP;
  };

  // Resolve a contact's Offers tier data (record → tier → data.tier scope).
  function tierDataFor(rec, tiers) {
    const tier = resolveTier(rec, tiers);
    const proof = `${num(rec.deal_count)} deals · ${money(rec.deal_volume)} · ${num(rec.late_payment_count)} late payments`;
    return {
      tier,
      data: { tier: { id: tier.id, label: tier.label, rate: tier.terms?.rate || "", down: tier.terms?.down || "", proof } },
    };
  }

  // Build outgoing message text for a contact against a render context.
  // Campaign message wins; else the card's saved message.
  function renderCampaignMessage(campaign, tpl, context, cvByName) {
    const link = cvByName["rh_review_link"] || "";
    const raw = campaign.message || tpl?.message || "";
    return resolveBindings(String(raw).replace(/\[Review Link\]/g, link), context).value;
  }

  /* ---------- GET /api/home/config ---------- */
  router.get("/config", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const tiers = effectiveTiers(cvByName);

      // Which queue tags actually exist (config-error surfacing).
      let existing = new Set();
      try { existing = new Set((await listTags(client, locationId)).map((t) => t.name.toLowerCase())); } catch { /* non-fatal */ }

      // Campaigns are the source of truth now. `assignments` keeps BOTH
      // campaign-id and legacy seed-key entries so older studio code paths
      // keep working; `sections` mirrors seeded campaigns for compat.
      const campaigns = await ensureCampaigns(locationId, cvByName);
      const sections = {};
      const assignments = {};
      for (const c of campaigns) {
        if (c.templateId) {
          assignments[c.id] = c.templateId;
          if (c.seedKey) assignments[c.seedKey] = c.templateId;
        }
        if (c.seedKey) {
          const errors = [];
          if (!existing.size) errors.push("could not read tag library");
          else if (c.queueTag && !existing.has(c.queueTag.toLowerCase())) errors.push(`queue tag "${c.queueTag}" not found`);
          if (!c.templateId) errors.push("no card assigned — pick a template or use the preset");
          sections[c.seedKey] = {
            label: c.name, subtitle: c.subtitle, batch: c.batch !== false,
            templateId: c.templateId || null, message: c.message,
            tags: { queue: c.queueTag }, errors,
          };
        }
      }
      res.json({
        ok: true,
        campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, templateId: c.templateId || null, seedKey: c.seedKey || "", queueTag: c.queueTag, message: c.message })),
        sections, assignments, templates: await templateOptions(locationId),
        tiers, sendsEnabled: CARD_SENDS_ENABLED, cap: batchCap(cvByName),
      });
    } catch (err) { fail(res, err); }
  });

  /* ---------- POST /api/home/setup-fields ---------- */
  // One-click: create every missing custom-field DEFINITION this app uses
  // (FIELD_KEYS). Field names are derived from keys ("quote_amount" → "Quote
  // Amount") so GHL's name→fieldKey derivation lands back on the exact key.
  const GHL_TYPE = { number: "NUMERICAL", date: "DATE", text: "TEXT" };
  router.post("/setup-fields", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const idKeyMap = await cfKeyMap(client, locationId);
      const defined = new Set([...idKeyMap.values()]);

      const created = [];
      const existing = [];
      for (const section of SECTION_KEYS) {
        for (const [key, def] of Object.entries(FIELD_KEYS[section])) {
          if (defined.has(key)) { existing.push(key); continue; }
          const name = key.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
          await findOrCreateCustomFieldByKey(client, locationId, key, name, GHL_TYPE[def.type] || "TEXT");
          defined.add(key); // keys shared across sections only create once
          created.push(key);
          await new Promise((r) => setTimeout(r, 120)); // stay under the burst limit
        }
      }
      cache.delete(`cf:${locationId}`); // next detail read sees the new defs
      res.json({ ok: true, created, existing });
    } catch (err) { fail(res, err); }
  });

  /* ==================================================================
     Contacts — the app-specific contact list + detail + manage surface.
     Registered BEFORE /:section so "contacts" isn't read as a section.
     ================================================================== */

  // Map a raw GHL contact to a list row (queues derived from queue tags).
  const queueTagBySection = Object.fromEntries(SECTION_KEYS.map((k) => [k, TAGS[k].queue.toLowerCase()]));
  function contactRow(c) {
    const tags = lowerTags(c);
    return {
      id: idOf(c),
      firstName: c.firstName || "",
      name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.contactName || c.phone || "Contact",
      phone: c.phone || "",
      email: c.email || "",
      dnd: isDnd(c),
      addedAt: c.dateAdded || c.createdAt || null,
      queues: SECTION_KEYS.filter((k) => tags.includes(queueTagBySection[k])),
    };
  }

  // Full drawer payload for one contact.
  async function contactDetail(client, locationId, contactId) {
    const contact = await getContact(client, contactId);
    const idKeyMap = await cfKeyMap(client, locationId);
    const rec = contactCustomRecord(contact, idKeyMap);

    // Our fields, grouped per section, with definition presence flagged.
    const definedKeys = new Set([...idKeyMap.values()]);
    const fields = {};
    for (const section of SECTION_KEYS) {
      fields[section] = Object.entries(FIELD_KEYS[section]).map(([key, def]) => ({
        key,
        label: def.label,
        type: def.type,
        required: Boolean(def.required),
        value: rec[key] ?? "",
        defined: definedKeys.has(key), // false = field doesn't exist in GHL yet
      }));
    }

    let sends = [];
    try { sends = await store.homeSendsForContact(locationId, contactId, 20); } catch { /* ignore */ }

    let messages = [];
    try {
      const convo = await getConversationByContact(client, contactId, locationId);
      if (convo?.id) {
        const raw = await getMessages(client, convo.id);
        messages = (raw || []).slice(0, 20).map((m) => ({
          id: m.id,
          body: m.body || "",
          direction: m.direction || (m.type === "outbound" ? "outbound" : "inbound"),
          dateAdded: m.dateAdded || m.dateUpdated || null,
          attachments: m.attachments || [],
        }));
      }
    } catch { /* messages are best-effort */ }

    return {
      ok: true,
      contact: contactRow(contact),
      tags: contact.tags || [],
      fields,
      sends,
      messages,
      sendsEnabled: CARD_SENDS_ENABLED,
    };
  }

  /* ---------- GET /api/home/contacts ---------- */
  // ?query= text search · ?filter= quotes|reviews|winback|offers|dnd ·
  // ?startAfter/&startAfterId= cursor for the plain paged list.
  router.get("/contacts", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const query = String(req.query.query || "").trim();
      const filter = String(req.query.filter || "").trim();

      if (query) {
        const results = await searchContacts(client, locationId, query);
        return res.json({ ok: true, contacts: (results || []).slice(0, 50).map(contactRow), cursor: null, mode: "search" });
      }

      if (SECTIONS[filter]) {
        const { contacts } = await searchContactsByTag(client, locationId, TAGS[filter].queue, { max: 200 });
        return res.json({ ok: true, contacts: contacts.map(contactRow), cursor: null, mode: "filter" });
      }

      // Default: cursor-paged full list (GHL meta.startAfter/startAfterId).
      let path = `/contacts/?locationId=${encodeURIComponent(locationId)}&limit=50`;
      const { startAfter, startAfterId } = req.query;
      if (startAfter && startAfterId) {
        path += `&startAfter=${encodeURIComponent(startAfter)}&startAfterId=${encodeURIComponent(startAfterId)}`;
      }
      const data = await client.call(path);
      const batch = data.contacts || [];
      const meta = data.meta || {};
      const cursor = batch.length === 50 && meta.startAfterId
        ? { startAfter: meta.startAfter, startAfterId: meta.startAfterId }
        : null;
      let rows = batch.map(contactRow);
      if (filter === "dnd") rows = rows.filter((r) => r.dnd);
      res.json({ ok: true, contacts: rows, cursor, total: meta.total });
    } catch (err) { fail(res, err); }
  });

  /* ---------- GET /api/home/contacts/:id ---------- */
  router.get("/contacts/:id", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      res.json(await contactDetail(client, locationId, req.params.id));
    } catch (err) { fail(res, err); }
  });

  /* ---------- PATCH /api/home/contacts/:id ---------- */
  // body: { fields?: {key: value}, queues?: {section: bool}, dnd?: bool }
  // Applies our custom-field edits, queue-tag membership, and DND, then
  // returns the refreshed detail payload.
  router.patch("/contacts/:id", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const contactId = req.params.id;
      const { fields, queues, dnd } = req.body || {};

      if (fields && typeof fields === "object" && Object.keys(fields).length) {
        const idKeyMap = await cfKeyMap(client, locationId);
        const keyToId = new Map([...idKeyMap].map(([id, key]) => [key, id]));
        const customFields = [];
        const missing = [];
        for (const [key, value] of Object.entries(fields)) {
          const fid = keyToId.get(key);
          if (fid) customFields.push({ id: fid, value: String(value ?? "") });
          else missing.push(key);
        }
        if (missing.length) {
          return res.status(422).json({
            error: `no custom-field definition for: ${missing.join(", ")} — create them in GHL (Settings → Custom Fields) first`,
          });
        }
        if (customFields.length) await updateContact(client, contactId, { customFields });
      }

      if (queues && typeof queues === "object") {
        const add = [];
        const remove = [];
        for (const [section, on] of Object.entries(queues)) {
          if (!SECTIONS[section]) return res.status(400).json({ error: `unknown section "${section}"` });
          (on ? add : remove).push(TAGS[section].queue);
        }
        if (add.length) await addContactTags(client, contactId, add);
        if (remove.length) await removeContactTag(client, contactId, remove);
      }

      if (dnd !== undefined) {
        await updateContact(client, contactId, { dnd: Boolean(dnd) });
      }

      res.json(await contactDetail(client, locationId, contactId));
    } catch (err) { fail(res, err); }
  });

  /* ---------- GET /api/home/:section ---------- */
  // Build the full queue payload for one campaign (preset OR generic rows).
  async function queuePayload(client, locationId, campaign, cvByName) {
    const tiers = effectiveTiers(cvByName);
    const cap = batchCap(cvByName);
    const templates = await templateOptions(locationId);
    const tpl = campaign.templateId ? ((await templateList(locationId)) || []).find((t) => t.id === campaign.templateId) : null;
    const preset = campaign.rowPreset && SECTIONS[campaign.rowPreset] ? campaign.rowPreset : null;

    const common = {
      ok: true,
      section: campaign.id, // the send/queue key the frontend passes back
      campaign,             // full doc — drives the settings modal
      label: campaign.name,
      subtitle: campaign.subtitle || "",
      batch: campaign.batch !== false,
      templateId: tpl ? tpl.id : null,
      templateName: tpl ? tpl.name : "",
      templates,
      message: campaign.message || tpl?.message || "",
      queueTag: campaign.queueTag || "",
      note: campaign.note || "",
      sendsEnabled: CARD_SENDS_ENABLED,
      cap,
    };
    const empty = (configError) => ({ ...common, rows: [], summary: { count: 0, headline: "0 in queue" }, configError });

    if (!campaign.queueTag) return empty("no audience tag set — open this campaign's settings (⋯) and pick a tag");
    const library = await tagLibrary(client, locationId);
    if (library && !library.has(campaign.queueTag.toLowerCase())) {
      return empty(`queue tag "${campaign.queueTag}" doesn't exist yet — create it in GHL (Settings → Tags) and add it to contacts`);
    }

    const { contacts } = await searchContactsByTag(client, locationId, campaign.queueTag, { max: cap });
    const idKeyMap = await cfKeyMap(client, locationId);
    const hydrated = await hydrate(client, contacts, cap);

    const built = hydrated.map((c) => {
      if (preset) {
        const { rec, warnings } = recordFor(preset, c, idKeyMap);
        const b = buildRow(preset, c, rec, warnings);
        if (preset === "offers") {
          const { tier } = tierDataFor(rec, tiers);
          b.row.tier = { id: tier.id, label: tier.label, terms: tier.terms };
          const rank = tiers.findIndex((t) => t.id === tier.id);
          b.sort = [rank, -b.row.volume];
        }
        return b;
      }
      return buildGenericRow(campaign, c, contactCustomRecord(c, idKeyMap));
    });
    built.sort((a, b) => {
      for (let i = 0; i < Math.max(a.sort.length, b.sort.length); i++) {
        const av = a.sort[i] ?? 0;
        const bv = b.sort[i] ?? 0;
        if (av < bv) return -1;
        if (av > bv) return 1;
      }
      return 0;
    });
    const rows = built.map((b) => b.row);

    let summary;
    if (preset) summary = summarize(preset, rows, cap);
    else {
      const moneyField = (campaign.display?.fields || []).find((f) => f.format === "money")?.key
        || (campaign.display?.sortBy?.format === "money" ? campaign.display.sortBy.key : null);
      let headline = `${rows.length} in queue`;
      if (moneyField) {
        // Re-sum from raw records isn't available here; approximate from rows'
        // subtitle isn't reliable — recompute cheaply:
        const idKeyMap2 = idKeyMap;
        const total = hydrated.reduce((s, c) => s + num(contactCustomRecord(c, idKeyMap2)[moneyField]), 0);
        headline += ` · ${money(total)}`;
      }
      summary = { count: rows.length, headline };
    }

    return {
      ...common,
      ...(preset === "offers" ? { tiers } : {}),
      rows,
      summary,
      configError: !common.templateId ? "no card assigned to this campaign yet" : null,
    };
  }

  /* ---------- campaigns CRUD (registered before /:section) ---------- */
  router.get("/campaigns", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const campaigns = await ensureCampaigns(locationId, cvByName);
      res.json({ ok: true, campaigns, templates: await templateOptions(locationId), sendsEnabled: CARD_SENDS_ENABLED, cap: batchCap(cvByName) });
    } catch (err) { fail(res, err); }
  });

  router.post("/campaigns", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const existing = await ensureCampaigns(locationId, cvByName);
      const doc = cleanCampaign(req.body || {}, locationId);
      doc.order = existing.length;
      const campaign = await store.createCampaign(doc);
      bustCaches(locationId);
      res.status(201).json({ ok: true, campaign });
    } catch (err) { fail(res, err); }
  });

  router.put("/campaigns/:id", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const prev = await store.getCampaign(req.params.id);
      if (!prev || prev.locationId !== locationId) return res.status(404).json({ error: "campaign not found" });
      // Merge over the previous doc so partial updates (templateId/message
      // from the studio) don't wipe display settings.
      const doc = cleanCampaign({ ...prev, ...req.body }, locationId);
      doc.seedKey = prev.seedKey || "";       // seed identity is immutable
      doc.rowPreset = SECTIONS[req.body.rowPreset] ? req.body.rowPreset : prev.rowPreset || "";
      doc.order = Number.isFinite(req.body.order) ? req.body.order : prev.order ?? 99;
      const campaign = await store.updateCampaign(req.params.id, doc);
      bustCaches(locationId);
      res.json({ ok: true, campaign });
    } catch (err) { fail(res, err); }
  });

  router.delete("/campaigns/:id", async (req, res) => {
    try {
      const { locationId } = resolveLocation(req);
      const prev = await store.getCampaign(req.params.id);
      if (!prev || prev.locationId !== locationId) return res.status(404).json({ error: "campaign not found" });
      await store.deleteCampaign(req.params.id);
      bustCaches(locationId);
      res.json({ ok: true });
    } catch (err) { fail(res, err); }
  });

  /* ---------- GET /api/home/:section — campaign id or legacy key ---------- */
  router.get("/:section", async (req, res) => {
    try {
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const campaign = await campaignFor(locationId, req.params.section, cvByName);
      if (!campaign) return res.status(404).json({ error: `no campaign "${req.params.section}"` });
      res.json(await queuePayload(client, locationId, campaign, cvByName));
    } catch (err) { fail(res, err); }
  });

  /* ---------- POST /api/home/preview ---------- */
  router.post("/preview", async (req, res) => {
    try {
      const { section, contactId } = req.body || {};
      if (!contactId) return res.status(400).json({ error: "contactId required" });
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const campaign = await campaignFor(locationId, section, cvByName);
      if (!campaign) return res.status(404).json({ error: "campaign not found" });
      if (!campaign.templateId) return res.status(422).json({ error: "no card assigned to this campaign — pick a template or use the preset" });

      const dataOverrides = await offersOverrides(campaign.rowPreset, client, locationId, contactId, cvByName);
      const gen = await renderRouter.generate({ client, locationId, templateId: campaign.templateId, contactId, force: false, dataOverrides });
      const tpl = await store.getTemplate(campaign.templateId);
      const message = renderCampaignMessage(campaign, tpl, gen.context, cvByName);
      res.json({ ok: true, url: gen.url, message, missingBindings: gen.missingBindings, cached: gen.cached });
    } catch (err) { fail(res, err); }
  });

  /* ---------- POST /api/home/section-config ---------- */
  // Set a campaign's card template and/or outgoing message (by campaign id or
  // legacy section key — the studio's "Used for…" and auto-assign use this).
  router.post("/section-config", async (req, res) => {
    try {
      const { section, templateId, message } = req.body || {};
      if (templateId === undefined && message === undefined) {
        return res.status(400).json({ error: "templateId or message required" });
      }
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const campaign = await campaignFor(locationId, section, cvByName);
      if (!campaign) return res.status(404).json({ error: "campaign not found" });

      const patch = {};
      if (templateId !== undefined) {
        if (templateId) {
          const t = await store.getTemplate(templateId);
          if (!t || t.locationId !== locationId) return res.status(404).json({ error: "template not found" });
        }
        patch.templateId = templateId || "";
      }
      if (message !== undefined) patch.message = String(message);

      const updated = await store.updateCampaign(campaign.id, { ...campaign, ...patch });
      bustCaches(locationId);
      res.json({ ok: true, section: updated.id, templateId: updated.templateId || null, message: updated.message });
    } catch (err) { fail(res, err); }
  });

  /* ---------- POST /api/home/create-from-preset ---------- */
  // One-click setup: create the campaign's preset template (or adopt an
  // existing same-named one) and assign it. Preset comes from the campaign's
  // rowPreset/seedKey; campaigns without one get the review-request starter.
  router.post("/create-from-preset", async (req, res) => {
    try {
      const { section } = req.body || {};
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const campaign = await campaignFor(locationId, section, cvByName);
      if (!campaign) return res.status(404).json({ error: "campaign not found" });

      const starterName = SECTION_STARTERS[campaign.seedKey || campaign.rowPreset] || "reviewRequestStarter";
      const build = starters[starterName];
      if (typeof build !== "function") return res.status(500).json({ error: "no preset available for this campaign" });
      const doc = build({ locationId });

      // Adopt an existing template with the preset's name instead of duplicating.
      const list = (await templateList(locationId)) || [];
      let template = list.find((t) => (t.name || "").toLowerCase() === String(doc.name).toLowerCase());
      let created = false;
      if (!template) {
        const parsed = TemplateInputSchema.safeParse(doc);
        if (!parsed.success) {
          return res.status(500).json({
            error: "preset failed validation",
            detail: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
          });
        }
        template = await store.createTemplate(parsed.data);
        created = true;
      }

      await store.updateCampaign(campaign.id, { ...campaign, templateId: template.id });
      bustCaches(locationId);
      res.json({ ok: true, template: { id: template.id, name: template.name }, created, assigned: true });
    } catch (err) { fail(res, err); }
  });

  /* ---------- POST /api/home/send ---------- */
  router.post("/send", async (req, res) => {
    try {
      const { section, contactId, dryRun = true, mode: reqMode } = req.body || {};
      if (!contactId) return res.status(400).json({ error: "contactId required" });
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const campaign = await campaignFor(locationId, section, cvByName);
      if (!campaign) return res.status(404).json({ error: "campaign not found" });
      // "direct" = broker sends the MMS itself; "tag" = fire the GHL workflow.
      const mode = reqMode || cvByName[CV_OVERRIDES.sendMode] || "direct";
      const trigger = triggerTagFor(campaign);

      const contact = await getContact(client, contactId);
      if (isDnd(contact)) return res.json({ ok: true, skipped: "dnd", contactId }); // never overridable
      // 24h per-campaign dedupe. `force` (explicit, single-send only) overrides
      // it — batches always dedupe.
      const force = req.body?.force === true;
      if (!force) {
        const recent = await store.recentHomeSendIds(locationId, campaign.id, DEDUPE_MS);
        if (recent.has(contactId)) return res.json({ ok: true, skipped: "recent", contactId, canForce: true });
      }

      const live = dryRun === false && CARD_SENDS_ENABLED;
      if (!live) {
        // Dry run: prove the card + message without sending.
        const preview = await safePreview(campaign, client, locationId, contactId, cvByName);
        return res.json({
          ok: true, dryRun: true, sendsEnabled: CARD_SENDS_ENABLED,
          wouldSendTo: { id: contactId, firstName: firstNameOf(contact) },
          mode, trigger, ...preview,
        });
      }

      const result = await deliver({ campaign, client, locationId, contactId, cvByName, mode });
      await store.logHomeSend({ locationId, section: campaign.id, contactId, triggerTag: trigger, cardUrl: result.cardUrl });
      res.json({ ok: true, sent: true, contactId, mode, ...result });
    } catch (err) { fail(res, err); }
  });

  /* ---------- POST /api/home/send-batch ---------- */
  router.post("/send-batch", async (req, res) => {
    try {
      const { section, contactIds = null, dryRun = true, mode: reqMode } = req.body || {};
      const { locationId, client } = resolveLocation(req);
      const cvByName = await cvMap(client, locationId);
      const campaign = await campaignFor(locationId, section, cvByName);
      if (!campaign) return res.status(404).json({ error: "campaign not found" });
      if (!campaign.queueTag) return res.status(422).json({ error: "no audience tag set on this campaign" });
      const mode = reqMode || cvByName[CV_OVERRIDES.sendMode] || "direct";
      const tiers = effectiveTiers(cvByName);
      const cap = batchCap(cvByName);
      const trigger = triggerTagFor(campaign);
      const preset = campaign.rowPreset;

      // Audience = queue-tag members, optionally intersected with an explicit pick.
      const { contacts } = await searchContactsByTag(client, locationId, campaign.queueTag, { max: cap });
      const idKeyMap = await cfKeyMap(client, locationId);
      const hydrated = await hydrate(client, contacts, cap);
      let audience = hydrated;
      if (Array.isArray(contactIds) && contactIds.length) {
        const want = new Set(contactIds);
        audience = audience.filter((c) => want.has(idOf(c)));
      }

      const withId = audience.filter((c) => idOf(c));
      const eligible = withId.filter((c) => !isDnd(c));
      const skippedDnd = withId.length - eligible.length;
      const recent = await store.recentHomeSendIds(locationId, campaign.id, DEDUPE_MS);
      const fresh = eligible.filter((c) => !recent.has(idOf(c)));
      const skippedRecent = eligible.length - fresh.length;
      const capped = fresh.slice(0, cap);

      // Metrics for the batch strip (LTV total for winback preset, tier split
      // for offers preset).
      const totalLtv = preset === "winback" ? withId.reduce((s, c) => s + num(contactCustomRecord(c, idKeyMap).lifetime_value), 0) : undefined;
      const tierSplit = preset === "offers"
        ? capped.reduce((m, c) => { const t = tierDataFor(contactCustomRecord(c, idKeyMap), tiers).tier; m[t.id] = (m[t.id] || 0) + 1; return m; }, {})
        : undefined;

      const live = dryRun === false && CARD_SENDS_ENABLED;
      if (!live) {
        return res.json({
          ok: true, dryRun: true, sendsEnabled: CARD_SENDS_ENABLED, section: campaign.id, mode,
          matched: withId.length, eligible: eligible.length, skippedDnd, skippedRecent,
          willSend: capped.length, cap, trigger,
          ...(totalLtv != null ? { totalLtv, totalLtvLabel: money(totalLtv) } : {}),
          ...(tierSplit ? { tierSplit } : {}),
          sample: capped.slice(0, 5).map((c) => ({ id: idOf(c), firstName: firstNameOf(c) })),
        });
      }

      const batchId = `${campaign.id}-${Date.now()}`;
      let sent = 0, failed = 0;
      const errors = [];
      for (const c of capped) {
        const cid = idOf(c);
        try {
          const result = await deliver({ campaign, client, locationId, contactId: cid, cvByName, mode, contact: c, idKeyMap });
          await store.logHomeSend({ locationId, section: campaign.id, contactId: cid, triggerTag: trigger, cardUrl: result.cardUrl, batchId });
          sent++;
        } catch (e) {
          failed++;
          if (errors.length < 5) errors.push({ who: firstNameOf(c) || cid, error: e?.message || "error" });
        }
        await new Promise((r) => setTimeout(r, SEND_THROTTLE_MS));
      }
      res.json({ ok: true, sent, failed, skippedDnd, skippedRecent, willSend: capped.length, cap, batchId, errors });
    } catch (err) { fail(res, err); }
  });

  /* ------------------------------------------------------------------ *
   * send internals
   * ------------------------------------------------------------------ */

  // Compute the contact's data.tier scope. Injected into EVERY section's
  // render (not just Offers) so any template can bind {{data.tier.*}} without
  // silently rendering blank when used cross-section.
  async function offersOverrides(section, client, locationId, contactId, cvByName, preContact, idKeyMap) {
    const tiers = effectiveTiers(cvByName);
    let rec;
    if (preContact && idKeyMap) rec = contactCustomRecord(preContact, idKeyMap);
    else {
      const c = await getContact(client, contactId);
      rec = contactCustomRecord(c, await cfKeyMap(client, locationId));
    }
    return tierDataFor(rec, tiers).data;
  }

  // Tag applied in tag-mode sends: seeded campaigns keep their classic trigger
  // tags; custom campaigns get a stable slug from their name.
  function triggerTagFor(campaign) {
    if (campaign.seedKey && TAGS[campaign.seedKey]) return TAGS[campaign.seedKey].trigger;
    const slug = String(campaign.name || "campaign").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    return `send-${slug || campaign.id.slice(0, 8)}`;
  }

  async function safePreview(campaign, client, locationId, contactId, cvByName) {
    if (!campaign.templateId) return { cardUrl: null, message: null, configError: "no card assigned to this campaign" };
    try {
      const dataOverrides = await offersOverrides(campaign.rowPreset, client, locationId, contactId, cvByName);
      const gen = await renderRouter.generate({ client, locationId, templateId: campaign.templateId, contactId, force: false, dataOverrides });
      const tpl = await store.getTemplate(campaign.templateId);
      return { cardUrl: gen.url, message: renderCampaignMessage(campaign, tpl, gen.context, cvByName) };
    } catch (e) {
      return { cardUrl: null, message: null, renderError: e?.message || "render failed" };
    }
  }

  // Deliver a send. Mode "direct": broker sends the MMS itself. Mode "tag":
  // pre-render the card, write its URL into the contact's card field, then
  // apply the campaign's trigger tag so a GHL workflow sends + follows up.
  async function deliver({ campaign, client, locationId, contactId, cvByName, mode, contact, idKeyMap }) {
    if (!campaign.templateId) throw Object.assign(new Error("no card assigned to this campaign"), { http: 422 });
    const dataOverrides = await offersOverrides(campaign.rowPreset, client, locationId, contactId, cvByName, contact, idKeyMap);
    const gen = await renderRouter.generate({ client, locationId, templateId: campaign.templateId, contactId, force: false, dataOverrides });
    const tpl = await store.getTemplate(campaign.templateId);
    const message = renderCampaignMessage(campaign, tpl, gen.context, cvByName);

    if (mode === "direct") {
      await sendSms(client, { contactId, message, attachments: [gen.url] });
      return { cardUrl: gen.url, message, delivered: "mms" };
    }
    const trigger = triggerTagFor(campaign);
    const fieldId = await findOrCreateCustomFieldByKey(client, locationId, CARD_FIELD_KEY, "Card Image URL");
    await updateContactCustomField(client, contactId, fieldId, gen.url);
    await addContactTags(client, contactId, [trigger]);
    return { cardUrl: gen.url, message, delivered: "tag", trigger };
  }

  return router;
}

/* ------------------------------------------------------------------ *
 * section summary (header stat + batch strip)
 * ------------------------------------------------------------------ */
// One headline shape for every section — "N in queue · <metric>" — so the
// header pills read uniformly across the page.
function summarize(section, rows, cap) {
  const base = `${rows.length} in queue`;
  if (section === "quotes") {
    const total = rows.reduce((s, r) => s + (r.amount || 0), 0);
    return { count: rows.length, headline: `${base} · ${money(total)}`, totalAmount: total };
  }
  if (section === "reviews") {
    const due = rows.filter((r) => r.status?.kind === "due").length;
    return { count: rows.length, due, headline: `${base} · ${due} due` };
  }
  if (section === "winback") {
    const ltv = rows.reduce((s, r) => s + (r.ltv || 0), 0);
    return { count: rows.length, headline: `${base} · ${money(ltv)} LTV`, totalLtv: ltv, totalLtvLabel: money(ltv) };
  }
  // offers
  return { count: rows.length, headline: base };
}
